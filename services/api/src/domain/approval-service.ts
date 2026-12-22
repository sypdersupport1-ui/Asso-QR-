import { sql } from 'drizzle-orm';
import { DomainError } from '../plugins/error-handler.ts';
import type { StaffPrincipal } from '../../../../packages/db/src/infra/transaction-context.ts';
import { authorize, assertAuthorized } from './rbac-service.ts';
import { cancelStaffOrderOperation } from './staff-order-service.ts';
import {
  updateMasterMenuItemPriceOperation,
  overrideOutletMenuItemPriceOperation,
} from './menu-service.ts';

/**
 * ASSO QR ORDER — Approval Workflow Engine (Phase 2C Foundation)
 *
 * GOVERNING INVARIANTS:
 * 1. Explicit States: Pending, Approved, Rejected, Expired, Withdrawn. No transitions out of terminal states.
 * 2. Finalized Immutability: Once Approved, Rejected, Expired, or Withdrawn, decisions cannot be altered.
 * 3. Self-Approval Strictly Forbidden: Initiator cannot approve their own request under any circumstance.
 * 4. Expiry Invariant: Expired requests cannot be approved or executed (enforced via database time).
 * 5. Initiator Withdrawal: Only the original initiator can withdraw their Pending request.
 * 6. Delegated Approvers:
 *    - Delegator must possess underlying authority.
 *    - Delegate must already possess required approval permission.
 *    - Time and scope bounded; immediate loss of authority upon revocation.
 *    - No onward delegation.
 * 7. Fail-Closed on No Approvers: If no eligible approver exists, request stays Pending; no automatic approval.
 * 8. Atomic Execution: Approved requests execute typed actions atomically within a transaction; duplicate execution blocked.
 * 9. Append-Only Audit Trail: approval_audit_logs cannot be updated, deleted, or truncated by runtime role asso_app_user.
 *    (Security Architecture Note: Database triggers enforce integrity against ordinary roles and runtime role asso_app_user.
 *     However, PostgreSQL database superusers inherently have authority to alter or bypass triggers. Triggers do NOT provide
 *     tamper-proofing against superusers or compromised infrastructure credentials; true superuser audit protection requires external WORM sinks).
 */

export class ApprovalError extends DomainError {
  constructor(
    code: string,
    message: string,
    statusCode: number = 403,
    details?: Record<string, any>,
  ) {
    super(code, message, statusCode, details);
    this.name = 'ApprovalError';
  }
}

/**
 * Deterministic semantic deep equality checker for request payloads and snapshot objects.
 * Compares nested structures, ignoring object key ordering, and asserting strict values.
 * Note: JSONB semantic equality compares structured data values, not raw serialized byte-for-byte strings.
 */
export function isSemanticallyEqual(a: any, b: any): boolean {
  if (a === b) return true;
  if (a === null || b === null || a === undefined || b === undefined) return a === b;
  if (typeof a !== typeof b) return false;

  if (typeof a === 'number') {
    return Object.is(a, b);
  }

  if (typeof a !== 'object') {
    return a === b;
  }

  if (Array.isArray(a) !== Array.isArray(b)) return false;

  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!isSemanticallyEqual(a[i], b[i])) return false;
    }
    return true;
  }

  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }

  const keysA = Object.keys(a).sort();
  const keysB = Object.keys(b).sort();

  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const key = keysA[i];
    if (key === undefined || key !== keysB[i]) return false;
    if (!isSemanticallyEqual(a[key], b[key])) return false;
  }

  return true;
}

/**
 * Validates whether an existing approval request matches a new request using the same idempotency key.
 * If all security-relevant fields match (actionType, outletId, targetType, targetId, amount, currency, payload),
 * it returns successfully. If any field differs, it throws an idempotency conflict error (409).
 */
export function verifyIdempotencyMatch(existing: any, params: CreateApprovalRequestParams): void {
  const {
    actionType,
    outletId,
    targetType,
    targetId,
    amountPaise,
    currency = 'INR',
    payload,
  } = params;

  const outletMatches = (existing.outlet_id || null) === (outletId || null);
  const actionMatches = existing.action_type === actionType;
  const targetTypeMatches = existing.target_type === targetType;
  const targetIdMatches = existing.target_id === targetId;

  const existingAmount =
    existing.amount_paise === null || existing.amount_paise === undefined
      ? null
      : Number(existing.amount_paise);
  const requestedAmount =
    amountPaise === null || amountPaise === undefined ? null : Number(amountPaise);
  const amountMatches = existingAmount === requestedAmount;

  const currencyMatches =
    (existing.currency || 'INR').toUpperCase() === (currency || 'INR').toUpperCase();

  let payloadMatches = false;
  try {
    const recordedPayload =
      typeof existing.payload_snapshot === 'string'
        ? JSON.parse(existing.payload_snapshot)
        : existing.payload_snapshot;
    payloadMatches = isSemanticallyEqual(recordedPayload, payload);
  } catch {
    payloadMatches = false;
  }

  if (
    !outletMatches ||
    !actionMatches ||
    !targetTypeMatches ||
    !targetIdMatches ||
    !amountMatches ||
    !currencyMatches ||
    !payloadMatches
  ) {
    throw new ApprovalError(
      'idempotency_conflict',
      'Idempotency key already used for a different approval request',
      409,
      {
        existingId: existing.id,
        mismatches: {
          outletMatches,
          actionMatches,
          targetTypeMatches,
          targetIdMatches,
          amountMatches,
          currencyMatches,
          payloadMatches,
        },
      },
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// NOTIFICATIONS ABSTRACT BOUNDARY (§14)
// ─────────────────────────────────────────────────────────────────────────────

export interface ApprovalNotificationEvent {
  eventType:
  | 'approval_requested'
  | 'approver_notified'
  | 'no_eligible_approver'
  | 'approved'
  | 'rejected'
  | 'expired'
  | 'withdrawn'
  | 'executed';
  tenantId: string;
  approvalRequestId: string;
  actionType: string;
  initiatorStaffId: string;
  outletId?: string | null | undefined;
  targetType: string;
  targetId: string;
  amountPaise?: number | null | undefined;
  notifiedStaffIds?: string[];
  metadata?: Record<string, any>;
  timestamp: string;
}

export interface ApprovalNotificationService {
  notify(event: ApprovalNotificationEvent): Promise<void>;
}

export class InMemoryApprovalNotificationService implements ApprovalNotificationService {
  public events: ApprovalNotificationEvent[] = [];

  async notify(event: ApprovalNotificationEvent): Promise<void> {
    this.events.push(event);
  }

  clear(): void {
    this.events = [];
  }
}

/**
 * Transaction-safe notification buffer that delays event emission until after transaction commit.
 * If the transaction aborts, notifications are discarded, preventing premature side effects.
 * (Note: Q-084 remains open for durable transactional outbox guarantees).
 */
export class TransactionalNotificationCollector implements ApprovalNotificationService {
  private buffer: ApprovalNotificationEvent[] = [];
  private delegate: ApprovalNotificationService;

  constructor(delegate: ApprovalNotificationService = defaultNotificationService) {
    this.delegate = delegate;
  }

  async notify(event: ApprovalNotificationEvent): Promise<void> {
    this.buffer.push(event);
  }

  async flush(): Promise<void> {
    for (const event of this.buffer) {
      await this.delegate.notify(event);
    }
    this.buffer = [];
  }

  discard(): void {
    this.buffer = [];
  }

  get bufferedEvents(): ApprovalNotificationEvent[] {
    return [...this.buffer];
  }
}

export const defaultNotificationService = new InMemoryApprovalNotificationService();

// ─────────────────────────────────────────────────────────────────────────────
// TYPED ACTION HANDLER REGISTRY (§11)
// ─────────────────────────────────────────────────────────────────────────────

export type TypedActionHandler = (
  tx: any,
  context: {
    tenantId: string;
    outletId: string | null;
    request: any;
    payload: any;
    actorPrincipal: StaffPrincipal;
  },
) => Promise<{ result?: any; details?: string }>;

export class ActionHandlerRegistry {
  private handlers = new Map<string, TypedActionHandler>();

  register(actionType: string, handler: TypedActionHandler): void {
    this.handlers.set(actionType, handler);
  }

  get(actionType: string): TypedActionHandler | undefined {
    return this.handlers.get(actionType);
  }

  has(actionType: string): boolean {
    return this.handlers.has(actionType);
  }
}

export const defaultActionHandlerRegistry = new ActionHandlerRegistry();

// Built-in Handler 1: 'orders.cancel' (Phase 2D.1 Shared Cancellation Integration)
defaultActionHandlerRegistry.register(
  'orders.cancel',
  async (tx, { tenantId, outletId, request, payload, actorPrincipal }) => {
    const targetOrderId = request?.target_id || payload?.orderId;
    if (!targetOrderId) {
      throw new ApprovalError('invalid_payload', 'Payload missing required orderId', 400);
    }

    // Never cancel a different order from the one originally approved
    if (request?.target_id && payload?.orderId && request.target_id !== payload.orderId) {
      throw new ApprovalError(
        'target_mismatch',
        'Payload orderId does not match approved request targetId',
        400,
      );
    }

    if (request?.target_type && request.target_type !== 'order') {
      throw new ApprovalError(
        'target_type_mismatch',
        `Expected targetType 'order', received '${request.target_type}'`,
        400,
      );
    }

    // Call shared cancellation operation
    try {
      const cancelRes = await cancelStaffOrderOperation(tx, {
        orderId: targetOrderId,
        tenantId,
        outletId: request?.outlet_id || outletId,
        actorUserId: actorPrincipal?.userId || request?.initiator_staff_id,
        reason: payload?.reason || 'Approved cancellation',
        source: 'approval',
      });

      return {
        result: {
          orderId: cancelRes.orderId,
          status: cancelRes.newStatus,
          reason: cancelRes.reason,
          cancelledAt: cancelRes.cancelledAt,
        },
        details: `Order #${cancelRes.dailyOrderNumber || cancelRes.orderId} cancelled upon approved request`,
      };
    } catch (err: any) {
      if (err.code === 'order_not_found') {
        throw new ApprovalError(
          'order_cancellation_failed',
          'Order not found or not in cancellable state',
          400,
        );
      }
      throw err;
    }
  },
);

// Built-in Handler 2: 'menu.price.update' (Phase 2D.2 Master Price Modification Integration)
defaultActionHandlerRegistry.register(
  'menu.price.update',
  async (tx, { tenantId, request, payload, actorPrincipal }) => {
    const targetItemId = request?.target_id || payload?.menuItemId;
    if (!targetItemId) {
      throw new ApprovalError('invalid_payload', 'Payload missing required menuItemId', 400);
    }

    if (request?.target_id && payload?.menuItemId && request.target_id !== payload.menuItemId) {
      throw new ApprovalError(
        'target_mismatch',
        'Payload menuItemId does not match approved request targetId',
        400,
      );
    }

    if (request?.target_type && request.target_type !== 'menu_item') {
      throw new ApprovalError(
        'target_type_mismatch',
        `Expected targetType 'menu_item', received '${request.target_type}'`,
        400,
      );
    }

    const { newPricePaise } = payload || {};
    if (
      typeof newPricePaise !== 'number' ||
      !Number.isInteger(newPricePaise) ||
      newPricePaise < 0 ||
      !Number.isFinite(newPricePaise)
    ) {
      throw new ApprovalError(
        'invalid_payload',
        'Payload missing valid non-negative integer newPricePaise',
        400,
      );
    }

    // Snapshot state-drift protection:
    // Lock current item and compare current master price with approved previousMasterPricePaise snapshot.
    const itemRes: any = await tx.execute(sql`
      SELECT "id", "master_price_paise", "name", "is_active"
      FROM "menu_items"
      WHERE "id" = ${targetItemId}::uuid
        AND "tenant_id" = ${tenantId}::uuid
      FOR UPDATE
    `);
    const itemRows = itemRes.rows || itemRes;
    if (!itemRows || itemRows.length === 0) {
      throw new ApprovalError('menu_item_not_found', 'Menu item not found in tenant', 404);
    }
    const currentItem = itemRows[0];

    const rawSnapshot = request?.payload_snapshot;
    const snapshot =
      typeof rawSnapshot === 'string' ? JSON.parse(rawSnapshot) : rawSnapshot;
    if (
      snapshot &&
      typeof snapshot.previousMasterPricePaise === 'number' &&
      Number(currentItem.master_price_paise) !== snapshot.previousMasterPricePaise
    ) {
      throw new ApprovalError(
        'price_state_drift',
        `Menu item master price has drifted from approved snapshot (snapshot: ${snapshot.previousMasterPricePaise}, current: ${currentItem.master_price_paise})`,
        409,
      );
    }

    const actorId = actorPrincipal?.userId || request?.initiator_staff_id;

    const updateRes = await updateMasterMenuItemPriceOperation(tx, {
      menuItemId: targetItemId,
      tenantId,
      newPricePaise,
      actorUserId: actorId,
      source: 'approval',
      approvalRequestId: request?.id || null,
    });

    return {
      result: updateRes,
      details: `Menu item ${updateRes.name} master price updated from ${updateRes.previousMasterPricePaise} to ${updateRes.newMasterPricePaise} paise via approved request`,
    };
  },
);

// Built-in Handler 3: 'menu.price.override' (Phase 2D.2 Outlet Override Modification Integration)
defaultActionHandlerRegistry.register(
  'menu.price.override',
  async (tx, { tenantId, outletId, request, payload, actorPrincipal }) => {
    const targetItemId = request?.target_id || payload?.menuItemId;
    if (!targetItemId) {
      throw new ApprovalError('invalid_payload', 'Payload missing required menuItemId', 400);
    }

    if (request?.target_id && payload?.menuItemId && request.target_id !== payload.menuItemId) {
      throw new ApprovalError(
        'target_mismatch',
        'Payload menuItemId does not match approved request targetId',
        400,
      );
    }

    if (request?.target_type && request.target_type !== 'menu_item') {
      throw new ApprovalError(
        'target_type_mismatch',
        `Expected targetType 'menu_item', received '${request.target_type}'`,
        400,
      );
    }

    const targetOutletId = request?.outlet_id || outletId || payload?.outletId;
    if (!targetOutletId) {
      throw new ApprovalError('invalid_payload', 'Missing target outletId for outlet price override', 400);
    }

    if (request?.outlet_id && payload?.outletId && request.outlet_id !== payload.outletId) {
      throw new ApprovalError(
        'outlet_mismatch',
        'Payload outletId does not match approved request outletId',
        400,
      );
    }

    const { operation, overridePricePaise } = payload || {};
    if (!['create', 'update', 'remove'].includes(operation)) {
      throw new ApprovalError(
        'invalid_payload',
        `Invalid operation '${operation}'. Must be 'create', 'update', or 'remove'`,
        400,
      );
    }

    if (operation === 'remove') {
      if (overridePricePaise !== undefined && overridePricePaise !== null) {
        throw new ApprovalError(
          'invalid_payload',
          'overridePricePaise must not be provided when operation is remove',
          400,
        );
      }
    } else {
      if (
        typeof overridePricePaise !== 'number' ||
        !Number.isInteger(overridePricePaise) ||
        overridePricePaise < 0 ||
        !Number.isFinite(overridePricePaise)
      ) {
        throw new ApprovalError(
          'invalid_payload',
          'overridePricePaise must be a non-negative integer in paise',
          400,
        );
      }
    }

    // Snapshot state-drift protection:
    // Lock current override row and compare current override price with approved snapshot.
    const overrideRes: any = await tx.execute(sql`
      SELECT "override_price_paise"
      FROM "menu_item_outlet_overrides"
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "outlet_id" = ${targetOutletId}::uuid
        AND "menu_item_id" = ${targetItemId}::uuid
      FOR UPDATE
    `);
    const overrideRows = overrideRes.rows || overrideRes;
    const currentOverride = overrideRows && overrideRows.length > 0 ? overrideRows[0] : null;
    const currentOverridePrice =
      currentOverride && currentOverride.override_price_paise !== null
        ? Number(currentOverride.override_price_paise)
        : null;

    const rawSnapshot = request?.payload_snapshot;
    const snapshot =
      typeof rawSnapshot === 'string' ? JSON.parse(rawSnapshot) : rawSnapshot;
    if (snapshot && snapshot.previousOverridePricePaise !== undefined) {
      if (currentOverridePrice !== snapshot.previousOverridePricePaise) {
        throw new ApprovalError(
          'price_state_drift',
          `Outlet menu item price override has drifted from approved snapshot (snapshot: ${snapshot.previousOverridePricePaise}, current: ${currentOverridePrice})`,
          409,
        );
      }
    }

    const actorId = actorPrincipal?.userId || request?.initiator_staff_id;

    const overrideResult = await overrideOutletMenuItemPriceOperation(tx, {
      menuItemId: targetItemId,
      outletId: targetOutletId,
      tenantId,
      operation,
      overridePricePaise: operation === 'remove' ? null : overridePricePaise,
      actorUserId: actorId,
      source: 'approval',
      approvalRequestId: request?.id || null,
    });

    return {
      result: overrideResult,
      details: `Outlet ${targetOutletId} menu item ${overrideResult.name} price override ${operation}d (effective price: ${overrideResult.effectivePricePaise} paise) via approved request`,
    };
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// APPROVAL POLICY SERVICES (§3)
// ─────────────────────────────────────────────────────────────────────────────

export interface CreateApprovalPolicyParams {
  actorPrincipal: StaffPrincipal;
  tenantId: string;
  actionType: string;
  requiredPermission: string;
  thresholdAmountPaise?: number | null;
  currency?: string;
  expiryMinutes?: number;
  outletId?: string | null;
  isEnabled?: boolean;
}

export async function createApprovalPolicy(
  tx: any,
  params: CreateApprovalPolicyParams,
): Promise<any> {
  const {
    actorPrincipal,
    actionType,
    requiredPermission,
    thresholdAmountPaise,
    currency = 'INR',
    expiryMinutes = 15,
    outletId,
    isEnabled = true,
  } = params;
  const tenantId = params.tenantId || actorPrincipal?.tenantId;

  // Authorization check: must have 'approvals.policy.manage' or be Business Owner
  await assertAuthorized(tx, {
    principal: actorPrincipal,
    permission: 'approvals.policy.manage',
    tenantId,
  });

  if (!actionType || actionType.trim() === '') {
    throw new ApprovalError('invalid_action_type', 'Action type cannot be empty', 400);
  }

  if (expiryMinutes < 5 || expiryMinutes > 1440) {
    throw new ApprovalError(
      'invalid_expiry_minutes',
      'Policy expiry must be between 5 minutes and 24 hours (1440 minutes)',
      400,
    );
  }

  if (thresholdAmountPaise !== undefined && thresholdAmountPaise !== null) {
    if (!Number.isInteger(thresholdAmountPaise) || thresholdAmountPaise < 0) {
      throw new ApprovalError(
        'invalid_amount_paise',
        'Threshold amount must be an integer paise amount >= 0',
        400,
      );
    }
  }

  // Verify permission exists in permissions catalog
  const permRes: any = await tx.execute(sql`
    SELECT "id" FROM "permissions" WHERE "id" = ${requiredPermission}
  `);
  if ((permRes.rows || permRes).length === 0) {
    throw new ApprovalError(
      'permission_not_found',
      `Required permission '${requiredPermission}' not found in catalog`,
      404,
    );
  }

  const res: any = await tx.execute(sql`
    INSERT INTO "approval_policies" (
      "tenant_id", "action_type", "is_enabled", "threshold_amount_paise",
      "currency", "expiry_minutes", "outlet_id", "required_permission",
      "created_by", "updated_by"
    ) VALUES (
      ${tenantId}::uuid,
      ${actionType.trim()},
      ${isEnabled},
      ${thresholdAmountPaise ?? null},
      ${currency},
      ${expiryMinutes},
      ${outletId ? sql`${outletId}::uuid` : sql`NULL`},
      ${requiredPermission},
      ${actorPrincipal.userId}::uuid,
      ${actorPrincipal.userId}::uuid
    )
    RETURNING *
  `);

  const createdPolicy = (res.rows || res)[0];

  // Audit log
  await tx.execute(sql`
    INSERT INTO "role_audit_logs" ("tenant_id", "action", "actor_id", "target_id", "details")
    VALUES (
      ${tenantId}::uuid,
      'approval_policy_created',
      ${actorPrincipal.userId}::uuid,
      ${createdPolicy.id}::uuid,
      ${JSON.stringify({ actionType, expiryMinutes, thresholdAmountPaise, requiredPermission })}
    )
  `);

  return createdPolicy;
}

export async function resolveApprovalPolicy(
  tx: any,
  tenantId: string,
  actionType: string,
  outletId?: string | null,
): Promise<any | null> {
  // First attempt: outlet-specific policy
  if (outletId) {
    const res: any = await tx.execute(sql`
      SELECT * FROM "approval_policies"
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "action_type" = ${actionType}
        AND "outlet_id" = ${outletId}::uuid
        AND "is_enabled" = true
      LIMIT 1
    `);
    const rows = res.rows || res;
    if (rows && rows.length > 0) {
      return rows[0];
    }
  }

  // Second attempt: tenant-wide default policy
  const res: any = await tx.execute(sql`
    SELECT * FROM "approval_policies"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "action_type" = ${actionType}
      AND "outlet_id" IS NULL
      AND "is_enabled" = true
    LIMIT 1
  `);
  const rows = res.rows || res;
  return rows && rows.length > 0 ? rows[0] : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// APPROVAL DELEGATION SERVICES (§10)
// ─────────────────────────────────────────────────────────────────────────────

export interface CreateApprovalDelegationParams {
  actorPrincipal: StaffPrincipal;
  tenantId: string;
  delegatorStaffId: string;
  delegateStaffId: string;
  actionType?: string | null;
  outletId?: string | null;
  startsAt: Date;
  endsAt: Date;
}

export async function createApprovalDelegation(
  tx: any,
  params: CreateApprovalDelegationParams,
): Promise<any> {
  const {
    actorPrincipal,
    tenantId,
    delegatorStaffId,
    delegateStaffId,
    actionType,
    outletId,
    startsAt,
    endsAt,
  } = params;

  // Authorization: must have 'approvals.delegate' or be Business Owner
  await assertAuthorized(tx, {
    principal: actorPrincipal,
    permission: 'approvals.delegate',
    tenantId,
    outletId: outletId || undefined,
  });

  if (delegatorStaffId === delegateStaffId) {
    throw new ApprovalError(
      'self_delegation_denied',
      'Staff member cannot delegate to themselves',
      400,
    );
  }

  if (startsAt >= endsAt) {
    throw new ApprovalError(
      'invalid_time_range',
      'Delegation starts_at must be earlier than ends_at',
      400,
    );
  }

  // Verify delegator exists and is active
  const delegatorRes: any = await tx.execute(sql`
    SELECT "id", "role", "is_active" FROM "staff_users"
    WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${delegatorStaffId}::uuid
  `);
  const delegatorRows = delegatorRes.rows || delegatorRes;
  if (!delegatorRows || delegatorRows.length === 0 || !delegatorRows[0].is_active) {
    throw new ApprovalError(
      'delegator_not_found',
      'Delegator staff member not found or inactive',
      404,
    );
  }

  // Verify delegate exists and is active
  const delegateRes: any = await tx.execute(sql`
    SELECT "id", "role", "is_active" FROM "staff_users"
    WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${delegateStaffId}::uuid
  `);
  const delegateRows = delegateRes.rows || delegateRes;
  if (!delegateRows || delegateRows.length === 0 || !delegateRows[0].is_active) {
    throw new ApprovalError(
      'delegate_not_found',
      'Delegate staff member not found or inactive',
      404,
    );
  }

  // Delegator Authority Invariant:
  // Delegator must possess underlying approval authority.
  // Delegate Authority Invariant (Phase 2C.1 Hardening):
  // Delegate must ALREADY possess the required approval permissions in the target outlet scope (or tenant-wide).
  // Delegation cannot expand the delegate's existing authority to outlets where they lack permissions!
  if (actionType) {
    const policy = await resolveApprovalPolicy(tx, tenantId, actionType, outletId);
    if (policy) {
      const delegatePermRes: any = await tx.execute(sql`
        SELECT rp."permission_id"
        FROM "staff_role_assignments" sra
        JOIN "role_templates" rt 
          ON rt."tenant_id" = sra."tenant_id" 
         AND rt."id" = sra."role_template_id"
        JOIN "role_permissions" rp 
          ON rp."tenant_id" = rt."tenant_id" 
         AND rp."role_template_id" = rt."id" 
         AND rp."permission_id" = ${policy.required_permission}
        WHERE sra."tenant_id" = ${tenantId}::uuid
          AND sra."staff_user_id" = ${delegateStaffId}::uuid
          AND sra."status" = 'active'
          AND sra."revoked_at" IS NULL
          AND rt."is_enabled" = true
          AND (sra."outlet_id" = ${outletId ? sql`${outletId}::uuid` : sql`NULL`} OR sra."outlet_id" IS NULL)
      `);
      const delegatePermRows = delegatePermRes.rows || delegatePermRes;
      if (!delegatePermRows || delegatePermRows.length === 0) {
        throw new ApprovalError(
          'delegate_lacks_permission',
          `Delegate does not possess required permission '${policy.required_permission}' in target scope; delegation cannot expand authority`,
          400,
        );
      }
    }
  }

  const res: any = await tx.execute(sql`
    INSERT INTO "approval_delegations" (
      "tenant_id", "delegator_staff_id", "delegate_staff_id", "action_type",
      "outlet_id", "starts_at", "ends_at", "created_by"
    ) VALUES (
      ${tenantId}::uuid,
      ${delegatorStaffId}::uuid,
      ${delegateStaffId}::uuid,
      ${actionType ? actionType.trim() : null},
      ${outletId ? sql`${outletId}::uuid` : sql`NULL`},
      ${startsAt.toISOString()}::timestamptz,
      ${endsAt.toISOString()}::timestamptz,
      ${actorPrincipal.userId}::uuid
    )
    RETURNING *
  `);

  const createdDelegation = (res.rows || res)[0];

  await tx.execute(sql`
    INSERT INTO "role_audit_logs" ("tenant_id", "action", "actor_id", "target_id", "details")
    VALUES (
      ${tenantId}::uuid,
      'approval_delegation_created',
      ${actorPrincipal.userId}::uuid,
      ${createdDelegation.id}::uuid,
      ${JSON.stringify({ delegatorStaffId, delegateStaffId, actionType, startsAt, endsAt })}
    )
  `);

  return createdDelegation;
}

export async function revokeApprovalDelegation(
  tx: any,
  actorPrincipal: StaffPrincipal,
  tenantId: string,
  delegationId: string,
): Promise<any> {
  const findRes: any = await tx.execute(sql`
    SELECT "id", "outlet_id", "delegator_staff_id", "delegate_staff_id", "revoked_at"
    FROM "approval_delegations"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "id" = ${delegationId}::uuid
  `);
  const findRows = findRes.rows || findRes;
  if (!findRows || findRows.length === 0) {
    throw new ApprovalError('delegation_not_found', 'Delegation not found', 404);
  }
  const delegation = findRows[0];
  if (delegation.revoked_at) {
    return delegation;
  }

  await assertAuthorized(tx, {
    principal: actorPrincipal,
    permission: 'approvals.delegate',
    tenantId,
    outletId: delegation.outlet_id || undefined,
  });

  const res: any = await tx.execute(sql`
    UPDATE "approval_delegations"
    SET 
      "revoked_at" = now(),
      "revoked_by" = ${actorPrincipal.userId}::uuid
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "id" = ${delegationId}::uuid
      AND "revoked_at" IS NULL
    RETURNING *
  `);

  const rows = res.rows || res;
  if (!rows || rows.length === 0) {
    throw new ApprovalError('delegation_not_found', 'Delegation not found or already revoked', 404);
  }

  const revokedDelegation = rows[0];

  await tx.execute(sql`
    INSERT INTO "role_audit_logs" ("tenant_id", "action", "actor_id", "target_id", "details")
    VALUES (
      ${tenantId}::uuid,
      'approval_delegation_revoked',
      ${actorPrincipal.userId}::uuid,
      ${delegationId}::uuid,
      ${JSON.stringify({ delegatorStaffId: revokedDelegation.delegator_staff_id, delegateStaffId: revokedDelegation.delegate_staff_id })}
    )
  `);

  return revokedDelegation;
}

// ─────────────────────────────────────────────────────────────────────────────
// APPROVAL REQUEST CREATION (§6)
// ─────────────────────────────────────────────────────────────────────────────

export interface CreateApprovalRequestParams {
  actorPrincipal: StaffPrincipal;
  tenantId: string;
  outletId?: string | null;
  actionType: string;
  targetType: string;
  targetId: string;
  amountPaise?: number | null;
  currency?: string;
  payload: any;
  idempotencyKey: string;
}

export async function createApprovalRequest(
  tx: any,
  params: CreateApprovalRequestParams,
  notificationService: ApprovalNotificationService = defaultNotificationService,
): Promise<{ request: any; approvalRequired: boolean; eligibleApproversFound: boolean }> {
  const {
    actorPrincipal,
    tenantId,
    outletId,
    actionType,
    targetType,
    targetId,
    amountPaise,
    currency = 'INR',
    payload,
    idempotencyKey,
  } = params;

  if (!actorPrincipal || !actorPrincipal.userId || !actorPrincipal.sessionId) {
    throw new ApprovalError('missing_auth_context', 'Missing mandatory staff session context', 401);
  }

  if (actorPrincipal.tenantId !== tenantId) {
    throw new ApprovalError('tenant_mismatch', 'Actor tenant does not match request tenant', 403);
  }

  if (!idempotencyKey || idempotencyKey.trim() === '') {
    throw new ApprovalError('missing_idempotency_key', 'Idempotency key is required', 400);
  }

  if (amountPaise !== undefined && amountPaise !== null) {
    if (!Number.isInteger(amountPaise) || amountPaise < 0) {
      throw new ApprovalError(
        'invalid_amount_paise',
        'Amount must be an integer paise value >= 0',
        400,
      );
    }
  }

  // Idempotency check: if request with this idempotency key already exists for tenant:
  // - If materially identical: return existing
  // - If materially different: reject with 409 idempotency_conflict
  const existingRes: any = await tx.execute(sql`
    SELECT * FROM "approval_requests"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "idempotency_key" = ${idempotencyKey}
  `);
  const existingRows = existingRes.rows || existingRes;
  if (existingRows && existingRows.length > 0) {
    const existing = existingRows[0];
    verifyIdempotencyMatch(existing, params);
    return {
      request: existing,
      approvalRequired: true,
      eligibleApproversFound: true,
    };
  }

  // 1. Resolve applicable approval policy
  const policy = await resolveApprovalPolicy(tx, tenantId, actionType, outletId);
  if (!policy || !policy.is_enabled) {
    // Missing policy -> Fail closed!
    throw new ApprovalError(
      'approval_policy_not_found',
      `No enabled approval policy configured for sensitive action '${actionType}'`,
      403,
    );
  }

  // 2. Monetary threshold check (if policy specifies a threshold, only requests at or above it require approval)
  if (policy.threshold_amount_paise !== null && policy.threshold_amount_paise !== undefined) {
    if (amountPaise !== null && amountPaise !== undefined) {
      if (amountPaise < Number(policy.threshold_amount_paise)) {
        // Below threshold: approval not required by policy
        return {
          request: null,
          approvalRequired: false,
          eligibleApproversFound: true,
        };
      }
    }
  }

  // 3. Calculate immutable expiry timestamp
  const expiryMinutes = policy.expiry_minutes || 15;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + expiryMinutes * 60 * 1000);

  // 4. Snapshots
  const policySnapshot = JSON.stringify({
    policyId: policy.id,
    actionType: policy.action_type,
    requiredPermission: policy.required_permission,
    expiryMinutes: policy.expiry_minutes,
    thresholdAmountPaise: policy.threshold_amount_paise,
    currency: policy.currency,
  });

  const payloadSnapshot = JSON.stringify(payload || {});

  // 5. Query eligible approvers (fail closed if none exist)
  // Eligible approver:
  // - Belongs to tenant
  // - Is active, verified
  // - NOT the initiator (no self-approval)
  // - Has BusinessOwner role OR has active assignment granting policy.required_permission in this outlet scope
  const approversRes: any = await tx.execute(sql`
    SELECT DISTINCT u."id"
    FROM "staff_users" u
    LEFT JOIN "staff_role_assignments" sra 
      ON sra."tenant_id" = u."tenant_id" 
     AND sra."staff_user_id" = u."id"
     AND sra."status" = 'active'
     AND sra."revoked_at" IS NULL
     AND (sra."outlet_id" = ${outletId ? sql`${outletId}::uuid` : sql`NULL`} OR sra."outlet_id" IS NULL)
    LEFT JOIN "role_templates" rt 
      ON rt."tenant_id" = sra."tenant_id" 
     AND rt."id" = sra."role_template_id"
     AND rt."is_enabled" = true
    LEFT JOIN "role_permissions" rp 
      ON rp."tenant_id" = rt."tenant_id" 
     AND rp."role_template_id" = rt."id"
     AND rp."permission_id" = ${policy.required_permission}
    WHERE u."tenant_id" = ${tenantId}::uuid
      AND u."id" <> ${actorPrincipal.userId}::uuid
      AND u."is_active" = true
      AND (u."is_email_verified" = true OR u."is_phone_verified" = true)
      AND (u."role" = 'BusinessOwner' OR rp."permission_id" IS NOT NULL)
  `);

  const approverRows = approversRes.rows || approversRes;
  const eligibleApproverIds = (approverRows || []).map((r: any) => r.id);
  const eligibleApproversFound = eligibleApproverIds.length > 0;

  // 6. Insert approval request (with race condition handling for concurrent idempotency)
  let createdRequest: any;
  try {
    const insertRes: any = await tx.execute(sql`
      INSERT INTO "approval_requests" (
        "tenant_id", "outlet_id", "action_type", "initiator_staff_id",
        "target_type", "target_id", "amount_paise", "currency",
        "status", "policy_snapshot", "payload_snapshot", "idempotency_key",
        "expires_at"
      ) VALUES (
        ${tenantId}::uuid,
        ${outletId ? sql`${outletId}::uuid` : sql`NULL`},
        ${actionType},
        ${actorPrincipal.userId}::uuid,
        ${targetType},
        ${targetId},
        ${amountPaise ?? null},
        ${currency},
        'Pending',
        ${policySnapshot},
        ${payloadSnapshot},
        ${idempotencyKey},
        ${expiresAt.toISOString()}::timestamptz
      )
      RETURNING *
    `);

    createdRequest = (insertRes.rows || insertRes)[0];
  } catch (err: any) {
    if (
      err.code === '23505' &&
      (err.constraint === 'uq_approval_requests_tenant_idempotency' ||
        String(err.message).includes('idempotency'))
    ) {
      const raceExistingRes: any = await tx.execute(sql`
        SELECT * FROM "approval_requests"
        WHERE "tenant_id" = ${tenantId}::uuid
          AND "idempotency_key" = ${idempotencyKey}
      `);
      const raceExisting = (raceExistingRes.rows || raceExistingRes)[0];
      if (raceExisting) {
        verifyIdempotencyMatch(raceExisting, params);
        return {
          request: raceExisting,
          approvalRequired: true,
          eligibleApproversFound: true,
        };
      }
    }
    throw err;
  }

  // 7. Write audit log entry
  const eventType = eligibleApproversFound ? 'request_created' : 'no_eligible_approver';
  await tx.execute(sql`
    INSERT INTO "approval_audit_logs" (
      "tenant_id", "approval_request_id", "actor_staff_id",
      "event_type", "previous_state", "new_state", "metadata"
    ) VALUES (
      ${tenantId}::uuid,
      ${createdRequest.id}::uuid,
      ${actorPrincipal.userId}::uuid,
      ${eventType},
      NULL,
      'Pending',
      ${JSON.stringify({
    actionType,
    targetType,
    targetId,
    amountPaise,
    eligibleApproverCount: eligibleApproverIds.length,
  })}
    )
  `);

  // 8. Trigger notification boundary
  if (eligibleApproversFound) {
    await notificationService.notify({
      eventType: 'approval_requested',
      tenantId,
      approvalRequestId: createdRequest.id,
      actionType,
      initiatorStaffId: actorPrincipal.userId,
      outletId: outletId || null,
      targetType,
      targetId,
      amountPaise,
      notifiedStaffIds: eligibleApproverIds,
      timestamp: now.toISOString(),
    });
  } else {
    // Notify Business Owner that request is pending but no eligible approvers exist
    await notificationService.notify({
      eventType: 'no_eligible_approver',
      tenantId,
      approvalRequestId: createdRequest.id,
      actionType,
      initiatorStaffId: actorPrincipal.userId,
      outletId: outletId || null,
      targetType,
      targetId,
      amountPaise,
      timestamp: now.toISOString(),
    });
  }

  return {
    request: createdRequest,
    approvalRequired: true,
    eligibleApproversFound,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// APPROVE AND REJECT (§7)
// ─────────────────────────────────────────────────────────────────────────────

export interface DecisionParams {
  actorPrincipal: StaffPrincipal;
  tenantId: string;
  approvalRequestId: string;
  reason?: string;
}

export async function approveRequest(
  tx: any,
  params: DecisionParams,
  notificationService: ApprovalNotificationService = defaultNotificationService,
): Promise<any> {
  const { actorPrincipal, tenantId, approvalRequestId, reason } = params;

  // Row-level lock to prevent concurrent duplicate decisions
  const findRes: any = await tx.execute(sql`
    SELECT * FROM "approval_requests"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "id" = ${approvalRequestId}::uuid
    FOR UPDATE
  `);
  const rows = findRes.rows || findRes;
  if (!rows || rows.length === 0) {
    throw new ApprovalError('request_not_found', 'Approval request not found', 404);
  }

  const request = rows[0];

  // 1. Verify status is Pending (terminal states are immutable)
  if (request.status !== 'Pending') {
    throw new ApprovalError(
      'request_already_finalized',
      `Cannot approve request in terminal status '${request.status}'`,
      409,
    );
  }

  // 2. Database-time expiry check (race-safe against background worker)
  const currentDbTimeRes: any = await tx.execute(sql`SELECT now() as db_now`);
  const dbNow = new Date((currentDbTimeRes.rows || currentDbTimeRes)[0].db_now);

  if (dbNow >= new Date(request.expires_at)) {
    // Expire request immediately
    await tx.execute(sql`
      UPDATE "approval_requests"
      SET "status" = 'Expired', "finalized_at" = now()
      WHERE "id" = ${approvalRequestId}::uuid
    `);
    await tx.execute(sql`
      INSERT INTO "approval_audit_logs" (
        "tenant_id", "approval_request_id", "actor_staff_id",
        "event_type", "previous_state", "new_state", "metadata"
      ) VALUES (
        ${tenantId}::uuid,
        ${approvalRequestId}::uuid,
        ${actorPrincipal.userId}::uuid,
        'expired',
        'Pending',
        'Expired',
        ${JSON.stringify({ reason: 'Auto-expired during approval attempt' })}
      )
    `);
    throw new ApprovalError(
      'request_expired',
      'Approval request has expired and cannot be approved',
      400,
    );
  }

  // 3. Self-Approval Invariant: Initiator cannot approve their own request
  if (actorPrincipal.userId === request.initiator_staff_id) {
    throw new ApprovalError(
      'self_approval_denied',
      'Initiator cannot approve their own request',
      403,
    );
  }

  // 4. Verify approver authority (direct role grant or active non-revoked delegation)
  const policySnapshot = JSON.parse(request.policy_snapshot);
  const requiredPermission = policySnapshot.requiredPermission;

  const authorityDecision = await verifyApproverAuthority(
    tx,
    actorPrincipal,
    tenantId,
    request.action_type,
    request.outlet_id,
    requiredPermission,
  );

  if (!authorityDecision.authorized) {
    throw new ApprovalError(
      authorityDecision.code || 'unauthorized_approver',
      authorityDecision.reason || 'Staff member is not authorized to approve this request',
      403,
    );
  }

  // 5. Transition to Approved
  const updateRes: any = await tx.execute(sql`
    UPDATE "approval_requests"
    SET 
      "status" = 'Approved',
      "finalized_at" = now(),
      "decision_actor_id" = ${actorPrincipal.userId}::uuid,
      "decision_reason" = ${reason || null}
    WHERE "id" = ${approvalRequestId}::uuid
    RETURNING *
  `);

  const approvedRequest = (updateRes.rows || updateRes)[0];

  // 6. Write immutable audit log
  await tx.execute(sql`
    INSERT INTO "approval_audit_logs" (
      "tenant_id", "approval_request_id", "actor_staff_id",
      "event_type", "previous_state", "new_state", "metadata"
    ) VALUES (
      ${tenantId}::uuid,
      ${approvalRequestId}::uuid,
      ${actorPrincipal.userId}::uuid,
      'approved',
      'Pending',
      'Approved',
      ${JSON.stringify({
    reason: reason || null,
    isDelegated: authorityDecision.isDelegated,
    delegatorId: authorityDecision.delegatorId || null,
    delegationId: authorityDecision.delegationId || null,
  })}
    )
  `);

  // 7. Notify initiator
  await notificationService.notify({
    eventType: 'approved',
    tenantId,
    approvalRequestId,
    actionType: approvedRequest.action_type,
    initiatorStaffId: approvedRequest.initiator_staff_id,
    outletId: approvedRequest.outlet_id,
    targetType: approvedRequest.target_type,
    targetId: approvedRequest.target_id,
    amountPaise: approvedRequest.amount_paise,
    timestamp: dbNow.toISOString(),
  });

  return approvedRequest;
}

export async function rejectRequest(
  tx: any,
  params: DecisionParams,
  notificationService: ApprovalNotificationService = defaultNotificationService,
): Promise<any> {
  const { actorPrincipal, tenantId, approvalRequestId, reason } = params;

  const findRes: any = await tx.execute(sql`
    SELECT * FROM "approval_requests"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "id" = ${approvalRequestId}::uuid
    FOR UPDATE
  `);
  const rows = findRes.rows || findRes;
  if (!rows || rows.length === 0) {
    throw new ApprovalError('request_not_found', 'Approval request not found', 404);
  }

  const request = rows[0];

  if (request.status !== 'Pending') {
    throw new ApprovalError(
      'request_already_finalized',
      `Cannot reject request in terminal status '${request.status}'`,
      409,
    );
  }

  // Initiator must withdraw, not reject
  if (actorPrincipal.userId === request.initiator_staff_id) {
    throw new ApprovalError(
      'initiator_cannot_reject',
      'Initiators must withdraw their request, not reject it',
      400,
    );
  }

  // Check database expiry
  const currentDbTimeRes: any = await tx.execute(sql`SELECT now() as db_now`);
  const dbNow = new Date((currentDbTimeRes.rows || currentDbTimeRes)[0].db_now);
  if (dbNow >= new Date(request.expires_at)) {
    await tx.execute(sql`
      UPDATE "approval_requests"
      SET "status" = 'Expired', "finalized_at" = now()
      WHERE "id" = ${approvalRequestId}::uuid
    `);
    throw new ApprovalError(
      'request_expired',
      'Approval request has expired and cannot be rejected',
      400,
    );
  }

  // Verify rejector authority (same authority required as approver)
  const policySnapshot = JSON.parse(request.policy_snapshot);
  const requiredPermission = policySnapshot.requiredPermission;

  const authorityDecision = await verifyApproverAuthority(
    tx,
    actorPrincipal,
    tenantId,
    request.action_type,
    request.outlet_id,
    requiredPermission,
  );

  if (!authorityDecision.authorized) {
    throw new ApprovalError(
      authorityDecision.code || 'unauthorized_approver',
      authorityDecision.reason || 'Staff member is not authorized to reject this request',
      403,
    );
  }

  const updateRes: any = await tx.execute(sql`
    UPDATE "approval_requests"
    SET 
      "status" = 'Rejected',
      "finalized_at" = now(),
      "decision_actor_id" = ${actorPrincipal.userId}::uuid,
      "decision_reason" = ${reason || null}
    WHERE "id" = ${approvalRequestId}::uuid
    RETURNING *
  `);

  const rejectedRequest = (updateRes.rows || updateRes)[0];

  await tx.execute(sql`
    INSERT INTO "approval_audit_logs" (
      "tenant_id", "approval_request_id", "actor_staff_id",
      "event_type", "previous_state", "new_state", "metadata"
    ) VALUES (
      ${tenantId}::uuid,
      ${approvalRequestId}::uuid,
      ${actorPrincipal.userId}::uuid,
      'rejected',
      'Pending',
      'Rejected',
      ${JSON.stringify({
    reason: reason || null,
    isDelegated: authorityDecision.isDelegated,
    delegatorId: authorityDecision.delegatorId || null,
    delegationId: authorityDecision.delegationId || null,
  })}
    )
  `);

  await notificationService.notify({
    eventType: 'rejected',
    tenantId,
    approvalRequestId,
    actionType: rejectedRequest.action_type,
    initiatorStaffId: rejectedRequest.initiator_staff_id,
    outletId: rejectedRequest.outlet_id,
    targetType: rejectedRequest.target_type,
    targetId: rejectedRequest.target_id,
    amountPaise: rejectedRequest.amount_paise,
    timestamp: dbNow.toISOString(),
  });

  return rejectedRequest;
}

// ─────────────────────────────────────────────────────────────────────────────
// WITHDRAWAL SERVICE (§8)
// ─────────────────────────────────────────────────────────────────────────────

export interface WithdrawParams {
  actorPrincipal: StaffPrincipal;
  tenantId: string;
  approvalRequestId: string;
  reason?: string;
}

export async function withdrawRequest(
  tx: any,
  params: WithdrawParams,
  notificationService: ApprovalNotificationService = defaultNotificationService,
): Promise<any> {
  const { actorPrincipal, tenantId, approvalRequestId, reason } = params;

  const findRes: any = await tx.execute(sql`
    SELECT * FROM "approval_requests"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "id" = ${approvalRequestId}::uuid
    FOR UPDATE
  `);
  const rows = findRes.rows || findRes;
  if (!rows || rows.length === 0) {
    throw new ApprovalError('request_not_found', 'Approval request not found', 404);
  }

  const request = rows[0];

  if (request.status !== 'Pending') {
    throw new ApprovalError(
      'request_already_finalized',
      `Cannot withdraw request in terminal status '${request.status}'`,
      409,
    );
  }

  // Withdrawal Invariant: Only the original initiator can withdraw their request
  if (actorPrincipal.userId !== request.initiator_staff_id) {
    throw new ApprovalError(
      'only_initiator_can_withdraw',
      'Only the original initiator may withdraw their own request',
      403,
    );
  }

  const currentDbTimeRes: any = await tx.execute(sql`SELECT now() as db_now`);
  const dbNow = new Date((currentDbTimeRes.rows || currentDbTimeRes)[0].db_now);

  const updateRes: any = await tx.execute(sql`
    UPDATE "approval_requests"
    SET 
      "status" = 'Withdrawn',
      "finalized_at" = now(),
      "decision_actor_id" = ${actorPrincipal.userId}::uuid,
      "decision_reason" = ${reason || 'Withdrawn by initiator'}
    WHERE "id" = ${approvalRequestId}::uuid
    RETURNING *
  `);

  const withdrawnRequest = (updateRes.rows || updateRes)[0];

  await tx.execute(sql`
    INSERT INTO "approval_audit_logs" (
      "tenant_id", "approval_request_id", "actor_staff_id",
      "event_type", "previous_state", "new_state", "metadata"
    ) VALUES (
      ${tenantId}::uuid,
      ${approvalRequestId}::uuid,
      ${actorPrincipal.userId}::uuid,
      'withdrawn',
      'Pending',
      'Withdrawn',
      ${JSON.stringify({ reason: reason || null })}
    )
  `);

  await notificationService.notify({
    eventType: 'withdrawn',
    tenantId,
    approvalRequestId,
    actionType: withdrawnRequest.action_type,
    initiatorStaffId: withdrawnRequest.initiator_staff_id,
    outletId: withdrawnRequest.outlet_id,
    targetType: withdrawnRequest.target_type,
    targetId: withdrawnRequest.target_id,
    amountPaise: withdrawnRequest.amount_paise,
    timestamp: dbNow.toISOString(),
  });

  return withdrawnRequest;
}

// ─────────────────────────────────────────────────────────────────────────────
// EXPIRY PROCESSOR (§9)
// ─────────────────────────────────────────────────────────────────────────────

export async function processExpiredRequests(
  tx: any,
  tenantId: string,
  notificationService: ApprovalNotificationService = defaultNotificationService,
): Promise<string[]> {
  // Query pending requests that have expired under database time
  const findRes: any = await tx.execute(sql`
    SELECT "id", "initiator_staff_id", "action_type", "outlet_id", "target_type", "target_id", "amount_paise"
    FROM "approval_requests"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "status" = 'Pending'
      AND "expires_at" <= now()
    FOR UPDATE SKIP LOCKED
  `);

  const expiredRows = findRes.rows || findRes;
  if (!expiredRows || expiredRows.length === 0) {
    return [];
  }

  const expiredIds: string[] = [];

  for (const r of expiredRows) {
    await tx.execute(sql`
      UPDATE "approval_requests"
      SET 
        "status" = 'Expired',
        "finalized_at" = now()
      WHERE "id" = ${r.id}::uuid
    `);

    await tx.execute(sql`
      INSERT INTO "approval_audit_logs" (
        "tenant_id", "approval_request_id", "actor_staff_id",
        "event_type", "previous_state", "new_state", "metadata"
      ) VALUES (
        ${tenantId}::uuid,
        ${r.id}::uuid,
        NULL,
        'expired',
        'Pending',
        'Expired',
        ${JSON.stringify({ reason: 'Automatic background expiration' })}
      )
    `);

    await notificationService.notify({
      eventType: 'expired',
      tenantId,
      approvalRequestId: r.id,
      actionType: r.action_type,
      initiatorStaffId: r.initiator_staff_id,
      outletId: r.outlet_id,
      targetType: r.target_type,
      targetId: r.target_id,
      amountPaise: r.amount_paise,
      timestamp: new Date().toISOString(),
    });

    expiredIds.push(r.id);
  }

  return expiredIds;
}

// ─────────────────────────────────────────────────────────────────────────────
// ATOMIC EXECUTION BOUNDARY (§11)
// ─────────────────────────────────────────────────────────────────────────────

export interface ExecuteApprovedActionParams {
  actorPrincipal: StaffPrincipal;
  tenantId: string;
  approvalRequestId: string;
  payload: any;
  registry?: ActionHandlerRegistry;
}

export async function executeApprovedAction(
  tx: any,
  params: ExecuteApprovedActionParams,
  notificationService: ApprovalNotificationService = defaultNotificationService,
): Promise<{ executionStatus: string; result: any; details?: string }> {
  const {
    actorPrincipal,
    tenantId,
    approvalRequestId,
    payload,
    registry = defaultActionHandlerRegistry,
  } = params;

  // Row-lock approval request
  const findRes: any = await tx.execute(sql`
    SELECT * FROM "approval_requests"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "id" = ${approvalRequestId}::uuid
    FOR UPDATE
  `);
  const rows = findRes.rows || findRes;
  if (!rows || rows.length === 0) {
    throw new ApprovalError('request_not_found', 'Approval request not found', 404);
  }

  const request = rows[0];

  // 1. Verify status is Approved
  if (request.status !== 'Approved') {
    throw new ApprovalError(
      'action_not_approved',
      `Cannot execute action for request with status '${request.status}'; must be 'Approved'`,
      400,
    );
  }

  // 2. Prevent duplicate execution
  if (request.execution_status === 'executed') {
    throw new ApprovalError(
      'action_already_executed',
      'The approved action has already been executed',
      409,
    );
  }

  // 3. Expiry check: cannot execute expired requests
  const currentDbTimeRes: any = await tx.execute(sql`SELECT now() as db_now`);
  const dbNow = new Date((currentDbTimeRes.rows || currentDbTimeRes)[0].db_now);
  if (dbNow >= new Date(request.expires_at)) {
    throw new ApprovalError(
      'request_expired',
      'Cannot execute action: approval request has expired',
      400,
    );
  }

  // 4. Verify payload matches stored snapshot semantically
  // Note: JSONB semantic equality compares structured data values, not raw serialized byte-for-byte strings.
  let recordedPayload: any;
  try {
    recordedPayload =
      typeof request.payload_snapshot === 'string'
        ? JSON.parse(request.payload_snapshot)
        : request.payload_snapshot;
  } catch {
    throw new ApprovalError(
      'invalid_snapshot_data',
      'Corrupted payload snapshot in approval request',
      500,
    );
  }

  if (!isSemanticallyEqual(recordedPayload, payload)) {
    throw new ApprovalError(
      'payload_mismatch',
      'Execution payload does not semantically match the immutable snapshot created at request time',
      400,
    );
  }

  // 5. Resolve typed action handler
  const handler = registry.get(request.action_type);
  if (!handler) {
    throw new ApprovalError(
      'execution_handler_not_found',
      `No typed execution handler registered for action type '${request.action_type}'`,
      400,
    );
  }

  // 6. Execute business handler atomically
  const executionOutput = await handler(tx, {
    tenantId,
    outletId: request.outlet_id,
    request,
    payload,
    actorPrincipal,
  });

  // 7. Update approval request execution status
  await tx.execute(sql`
    UPDATE "approval_requests"
    SET 
      "execution_status" = 'executed',
      "executed_at" = now(),
      "execution_details" = ${executionOutput.details || null}
    WHERE "id" = ${approvalRequestId}::uuid
  `);

  // 8. Record audit log
  await tx.execute(sql`
    INSERT INTO "approval_audit_logs" (
      "tenant_id", "approval_request_id", "actor_staff_id",
      "event_type", "previous_state", "new_state", "metadata"
    ) VALUES (
      ${tenantId}::uuid,
      ${approvalRequestId}::uuid,
      ${actorPrincipal.userId}::uuid,
      'executed',
      'Approved',
      'Approved',
      ${JSON.stringify({
    actionType: request.action_type,
    details: executionOutput.details || null,
    result: executionOutput.result || null,
  })}
    )
  `);

  // 9. Dispatch execution notification
  await notificationService.notify({
    eventType: 'executed',
    tenantId,
    approvalRequestId,
    actionType: request.action_type,
    initiatorStaffId: request.initiator_staff_id,
    outletId: request.outlet_id,
    targetType: request.target_type,
    targetId: request.target_id,
    amountPaise: request.amount_paise,
    timestamp: new Date().toISOString(),
  });

  return {
    executionStatus: 'executed',
    result: executionOutput.result,
    ...(executionOutput.details !== undefined ? { details: executionOutput.details } : {}),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// INTERNAL HELPERS
// ─────────────────────────────────────────────────────────────────────────────

interface ApproverAuthorityResult {
  authorized: boolean;
  code?: string;
  reason?: string;
  isDelegated?: boolean;
  delegatorId?: string;
  delegationId?: string;
}

async function verifyApproverAuthority(
  tx: any,
  principal: StaffPrincipal,
  tenantId: string,
  actionType: string,
  outletId: string | null,
  requiredPermission: string,
): Promise<ApproverAuthorityResult> {
  // 1. Direct authorization check: Business Owner or Manager with 'approvals.delegate' authority
  const managerDecision = await authorize(tx, {
    principal,
    permission: 'approvals.delegate',
    tenantId,
    outletId: outletId || undefined,
  });

  const directDecision = await authorize(tx, {
    principal,
    permission: requiredPermission,
    tenantId,
    outletId: outletId || undefined,
  });

  if (managerDecision.allowed && directDecision.allowed) {
    return { authorized: true, isDelegated: false };
  }

  // 2. Check Delegated Authority
  // Look for any delegation matching delegate, action, and outlet
  const delegRes: any = await tx.execute(sql`
    SELECT "id", "delegator_staff_id", "starts_at", "ends_at", "revoked_at"
    FROM "approval_delegations"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "delegate_staff_id" = ${principal.userId}::uuid
      AND ("action_type" = ${actionType} OR "action_type" IS NULL)
      AND ("outlet_id" = ${outletId ? sql`${outletId}::uuid` : sql`NULL`} OR "outlet_id" IS NULL)
    ORDER BY "created_at" DESC
  `);

  const delegRows = delegRes.rows || delegRes;
  if (!delegRows || delegRows.length === 0) {
    return {
      authorized: false,
      code: 'unauthorized_approver',
      reason: `Staff member does not possess permission '${requiredPermission}' and has no delegation`,
    };
  }

  // Find if there is an active valid delegation
  const now = new Date();
  const validDelegation = delegRows.find(
    (d: any) => !d.revoked_at && new Date(d.starts_at) <= now && new Date(d.ends_at) > now,
  );

  if (!validDelegation) {
    return {
      authorized: false,
      code: 'delegation_revoked_or_expired',
      reason: 'Approval delegation is expired or revoked',
    };
  }

  // Verify delegate has an active role granting the required permission in the target scope (outlet or tenant-wide)
  // Delegation CANNOT expand the delegate's authority to an outlet where they lack the permission!
  const delegatePermRes: any = await tx.execute(sql`
    SELECT rp."permission_id"
    FROM "staff_role_assignments" sra
    JOIN "role_templates" rt 
      ON rt."tenant_id" = sra."tenant_id" 
     AND rt."id" = sra."role_template_id"
    JOIN "role_permissions" rp 
      ON rp."tenant_id" = rt."tenant_id" 
     AND rp."role_template_id" = rt."id"
     AND rp."permission_id" = ${requiredPermission}
    WHERE sra."tenant_id" = ${tenantId}::uuid
      AND sra."staff_user_id" = ${principal.userId}::uuid
      AND sra."status" = 'active'
      AND sra."revoked_at" IS NULL
      AND rt."is_enabled" = true
      AND (sra."outlet_id" = ${outletId ? sql`${outletId}::uuid` : sql`NULL`} OR sra."outlet_id" IS NULL)
  `);
  const delegatePermRows = delegatePermRes.rows || delegatePermRes;
  if (!delegatePermRows || delegatePermRows.length === 0) {
    return {
      authorized: false,
      code: 'delegate_lacks_permission',
      reason: `Delegate does not possess required permission '${requiredPermission}' in target scope; delegation cannot expand authority`,
    };
  }

  // Verify delegator personally possesses the required permission at this outlet
  const delegatorUserRes: any = await tx.execute(sql`
    SELECT "id", "role", "is_active"
    FROM "staff_users"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "id" = ${validDelegation.delegator_staff_id}::uuid
  `);
  const delegatorUser = (delegatorUserRes.rows || delegatorUserRes)[0];
  if (!delegatorUser || !delegatorUser.is_active) {
    return {
      authorized: false,
      code: 'delegator_inactive',
      reason: 'Delegator staff member is inactive or not found',
    };
  }

  if (delegatorUser.role !== 'BusinessOwner') {
    const delegatorPermRes: any = await tx.execute(sql`
      SELECT rp."permission_id"
      FROM "staff_role_assignments" sra
      JOIN "role_templates" rt 
        ON rt."tenant_id" = sra."tenant_id" 
       AND rt."id" = sra."role_template_id"
      JOIN "role_permissions" rp 
        ON rp."tenant_id" = rt."tenant_id" 
       AND rp."role_template_id" = rt."id"
       AND rp."permission_id" = ${requiredPermission}
      WHERE sra."tenant_id" = ${tenantId}::uuid
        AND sra."staff_user_id" = ${validDelegation.delegator_staff_id}::uuid
        AND sra."status" = 'active'
        AND sra."revoked_at" IS NULL
        AND rt."is_enabled" = true
        AND (sra."outlet_id" = ${outletId ? sql`${outletId}::uuid` : sql`NULL`} OR sra."outlet_id" IS NULL)
    `);
    const delegatorPermRows = delegatorPermRes.rows || delegatorPermRes;
    if (!delegatorPermRows || delegatorPermRows.length === 0) {
      return {
        authorized: false,
        code: 'delegator_lacks_authority',
        reason: 'Delegator does not possess the required approval permission in this scope',
      };
    }
  }

  return {
    authorized: true,
    isDelegated: true,
    delegatorId: validDelegation.delegator_staff_id,
    delegationId: validDelegation.id,
  };
}
