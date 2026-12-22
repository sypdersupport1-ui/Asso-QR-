import { sql } from 'drizzle-orm';
import crypto from 'node:crypto';
import { DomainError } from '../plugins/error-handler.ts';
import { authorize, RbacError } from './rbac-service.ts';
import { calculateBillFinancialSummary } from './payment-service.ts';
import type { StaffPrincipal } from '../../../../packages/db/src/infra/transaction-context.ts';
import type {
  BillAdjustmentView,
  ApplyBillAdjustmentInput,
  ApplyBillAdjustmentResult,
  SettleBillInput,
  SettleBillResult,
  WriteOffBillInput,
  WriteOffBillResult,
  TurnoverTableInput,
  TurnoverTableResult,
} from './types.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Computes System Round-Off according to Product Owner Option A:
 * Nearest Rupee with Round Half-Up tie-breaking (Decision Register v0.7 §5.5, DEC-059).
 *
 * Rules:
 * - Operating strictly in integer paise.
 * - r = unroundedPaise % 100 (0 <= r < 100).
 * - r == 0: roundOff = 0 (exact rupee)
 * - 1 <= r < 50: roundOff = -r (round down to previous whole rupee)
 * - 50 <= r <= 99: roundOff = +(100 - r) (round up to next whole rupee)
 *
 * Examples:
 * - 10049 paise (₹100.49) -> -49 paise -> ₹100.00
 * - 10050 paise (₹100.50) -> +50 paise -> ₹101.00
 * - 10051 paise (₹100.51) -> +49 paise -> ₹101.00
 * - 10000 paise (₹100.00) -> 0 paise -> ₹100.00
 */
export function computeSystemRoundOff(unroundedPaise: number): number {
  const remainder = ((unroundedPaise % 100) + 100) % 100;
  if (remainder === 0) {
    return 0;
  }
  if (remainder < 50) {
    return -remainder;
  }
  return 100 - remainder;
}

/**
 * Validates staff outlet assignment for tenant-scoped operations.
 */
async function assertStaffOutletAssignment(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
): Promise<void> {
  const assignmentRes: any = await tx.execute(sql`
    SELECT 1
    FROM "staff_outlet_assignments"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "staff_user_id" = ${principal.userId}::uuid
      AND "outlet_id" = ${outletId}::uuid
    LIMIT 1
  `);
  const rows = assignmentRes.rows || assignmentRes;
  if (!rows || rows.length === 0) {
    throw new DomainError('outlet_access_denied', 'Staff member is not assigned to this outlet', 403);
  }
}

/**
 * Asserts manager authority for write-offs and sensitive overrides.
 * Staff member must have staff_users.role in ('Manager', 'Admin', 'BusinessOwner')
 * or an active role template assignment with role_type in ('manager', 'business_owner').
 */
export async function assertManagerAuthority(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
): Promise<void> {
  const userRes: any = await tx.execute(sql`
    SELECT "role"
    FROM "staff_users"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "id" = ${principal.userId}::uuid
  `);
  const userRows = userRes.rows || userRes;
  const staffRole = userRows[0]?.role;

  if (staffRole === 'BusinessOwner' || staffRole === 'Manager' || staffRole === 'Admin') {
    return;
  }

  // Check role template assignment with manager role_type
  const roleRes: any = await tx.execute(sql`
    SELECT rt."role_type"
    FROM "staff_role_assignments" sra
    JOIN "role_templates" rt ON rt."id" = sra."role_template_id" AND rt."tenant_id" = sra."tenant_id"
    WHERE sra."tenant_id" = ${principal.tenantId}::uuid
      AND sra."staff_user_id" = ${principal.userId}::uuid
      AND (sra."outlet_id" = ${outletId}::uuid OR sra."outlet_id" IS NULL)
      AND sra."status" = 'active'
      AND rt."is_enabled" = true
      AND rt."role_type" IN ('business_owner', 'manager')
    LIMIT 1
  `);
  const roleRows = roleRes.rows || roleRes;
  if (!roleRows || roleRows.length === 0) {
    throw new DomainError(
      'manager_authority_required',
      'Manager authorization is required to write off a bill',
      403,
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. APPLY BILL ADJUSTMENT OPERATION
// ─────────────────────────────────────────────────────────────────────────────

export async function applyBillAdjustmentOperation(
  tx: any,
  principal: StaffPrincipal,
  input: ApplyBillAdjustmentInput,
): Promise<ApplyBillAdjustmentResult> {
  const { billId, outletId, adjustmentType, amountPaise, reason, approvalRequestId, idempotencyKey } = input;

  // 1. Validation
  if (!UUID_REGEX.test(billId)) {
    throw new DomainError('invalid_bill_id', 'billId must be a valid UUID', 400);
  }
  if (!UUID_REGEX.test(outletId)) {
    throw new DomainError('invalid_outlet_id', 'outletId must be a valid UUID', 400);
  }
  if (!idempotencyKey || idempotencyKey.trim().length === 0) {
    throw new DomainError('missing_idempotency_key', 'idempotencyKey is required', 400);
  }

  // 2. Staff Outlet Assignment
  await assertStaffOutletAssignment(tx, principal, outletId);

  // 3. Lock Bill Row (Rank 3)
  const billRes: any = await tx.execute(sql`
    SELECT "id", "session_id", "subtotal_paise", "tax_paise", "round_off_paise", "total_payable_paise", "status", "closure_kind"
    FROM "bills"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${billId}::uuid
    FOR UPDATE
  `);
  const billRows = billRes.rows || billRes;
  if (!billRows || billRows.length === 0) {
    throw new DomainError('bill_not_found', 'Bill not found in this tenant and outlet', 404);
  }
  const bill = billRows[0];

  if (bill.status === 'Closed') {
    throw new DomainError('bill_already_closed', 'Cannot apply adjustment to a closed bill', 409);
  }

  // 4. Calculate current payments to verify tender intake state
  const currentSummary = await calculateBillFinancialSummary(tx, principal.tenantId, outletId, billId);

  // 5. Branch by adjustmentType
  if (adjustmentType === 'SystemRoundOff') {
    // RBAC: Requires pos.collect_payment
    const authDecision = await authorize(tx, {
      principal,
      permission: 'pos.collect_payment',
      tenantId: principal.tenantId,
      outletId,
    });
    if (!authDecision.allowed) {
      throw new RbacError(
        authDecision.code || 'permission_denied',
        authDecision.reason || 'Staff member lacks pos.collect_payment permission',
        403,
      );
    }

    // Freeze check: Cannot apply or modify system round-off after payments are accepted (N > 0)
    if (currentSummary.totalValidPaymentsPaise > 0 || currentSummary.netValidPaise > 0) {
      throw new DomainError(
        'round_off_frozen_after_payment',
        'Cannot apply or modify system round-off after payments have been accepted',
        400,
      );
    }

    // Deduplication check: Check if SystemRoundOff already exists for this bill
    const existingAdjRes: any = await tx.execute(sql`
      SELECT "id", "amount_paise", "created_at", "idempotency_key"
      FROM "bill_adjustments"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "bill_id" = ${billId}::uuid
        AND "adjustment_type" = 'SystemRoundOff'
      LIMIT 1
    `);
    const existingAdjRows = existingAdjRes.rows || existingAdjRes;
    if (existingAdjRows && existingAdjRows.length > 0) {
      const existing = existingAdjRows[0];
      return {
        adjustment: {
          id: existing.id,
          tenantId: principal.tenantId,
          outletId,
          billId,
          adjustmentType: 'SystemRoundOff',
          amountPaise: Number(existing.amount_paise),
          reason: null,
          authorizedByStaffId: null,
          approvalRequestId: null,
          idempotencyKey: existing.idempotency_key,
          createdAt: new Date(existing.created_at).toISOString(),
        },
        billSummary: currentSummary,
      };
    }

    // Fetch sum of all discretionary adjustments on this bill
    const discRes: any = await tx.execute(sql`
      SELECT COALESCE(SUM("amount_paise"), 0) AS total_discounts
      FROM "bill_adjustments"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "bill_id" = ${billId}::uuid
        AND "adjustment_type" != 'SystemRoundOff'
    `);
    const discRows = discRes.rows || discRes;
    const totalDiscounts = Number(discRows[0]?.total_discounts || 0);

    const unroundedPaise = Number(bill.subtotal_paise) + Number(bill.tax_paise) + totalDiscounts;
    const roundOffPaise = computeSystemRoundOff(unroundedPaise);
    const newTotalPayable = unroundedPaise + roundOffPaise;

    let adjustmentRecord: BillAdjustmentView | null = null;

    if (roundOffPaise !== 0) {
      const adjId = crypto.randomUUID();
      const insertRes: any = await tx.execute(sql`
        INSERT INTO "bill_adjustments" (
          "id", "tenant_id", "outlet_id", "bill_id", "adjustment_type",
          "amount_paise", "reason", "authorized_by_staff_id", "approval_request_id", "idempotency_key"
        ) VALUES (
          ${adjId}::uuid,
          ${principal.tenantId}::uuid,
          ${outletId}::uuid,
          ${billId}::uuid,
          'SystemRoundOff',
          ${roundOffPaise},
          NULL,
          NULL,
          NULL,
          ${idempotencyKey}
        )
        RETURNING "id", "amount_paise", "created_at"
      `);
      const inserted = (insertRes.rows || insertRes)[0];

      adjustmentRecord = {
        id: inserted.id,
        tenantId: principal.tenantId,
        outletId,
        billId,
        adjustmentType: 'SystemRoundOff',
        amountPaise: Number(inserted.amount_paise),
        reason: null,
        authorizedByStaffId: null,
        approvalRequestId: null,
        idempotencyKey,
        createdAt: new Date(inserted.created_at).toISOString(),
      };
    }

    // Update bill round_off_paise and total_payable_paise
    await tx.execute(sql`
      UPDATE "bills"
      SET "round_off_paise" = ${roundOffPaise},
          "total_payable_paise" = ${newTotalPayable}
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "id" = ${billId}::uuid
    `);

    const updatedSummary = await calculateBillFinancialSummary(tx, principal.tenantId, outletId, billId);

    return {
      adjustment: adjustmentRecord,
      billSummary: updatedSummary,
    };
  }

  // 6. Discretionary Discounts / Goodwill Corrections
  if (adjustmentType === 'DiscretionaryDiscount' || adjustmentType === 'GoodwillCorrection') {
    // RBAC: Requires pos.discount.apply
    const authDecision = await authorize(tx, {
      principal,
      permission: 'pos.discount.apply',
      tenantId: principal.tenantId,
      outletId,
    });
    if (!authDecision.allowed) {
      throw new RbacError(
        authDecision.code || 'permission_denied',
        authDecision.reason || 'Staff member lacks pos.discount.apply permission',
        403,
      );
    }

    if (!amountPaise || typeof amountPaise !== 'number' || amountPaise === 0) {
      throw new DomainError('invalid_amount_paise', 'amountPaise must be a non-zero integer', 400);
    }

    if (!reason || reason.trim().length === 0) {
      throw new DomainError('missing_reason', 'A valid non-empty reason is required for discretionary adjustments', 400);
    }

    // Q-083 Authorization Boundary:
    // Threshold comparison operator, scope, and configuration roles remain unresolved by the Product Owner.
    // In accordance with PO Directive PO-DIR-2E.3-IMPLEMENTATION:
    // - Do not invent a threshold value or comparison operator.
    // - Do not allow a discount to bypass approval because threshold semantics are unresolved.
    // - Defer or reject discount execution wherever an approved approval request is absent.
    if (!approvalRequestId) {
      throw new DomainError(
        'discount_approval_required',
        'Discretionary discount execution requires an approved approval request because threshold semantics remain unresolved under Q-083',
        403,
        {
          code: 'discount_approval_required',
          openQuestion: 'Q-083',
          actionType: 'pos.discount.apply',
        },
      );
    }

    if (!UUID_REGEX.test(approvalRequestId)) {
      throw new DomainError('invalid_approval_request_id', 'approvalRequestId must be a valid UUID', 400);
    }

    // Q-091: Validate unserved line adjustment if specified
    const targetOrderLineId = input.targetOrderLineId || null;
    const unservedQuantity = input.unservedQuantity || null;
    if (targetOrderLineId || unservedQuantity) {
      if (!targetOrderLineId || !unservedQuantity || unservedQuantity <= 0) {
        throw new DomainError('invalid_unserved_line_adjustment', 'targetOrderLineId and positive unservedQuantity must be specified together', 400);
      }
      const lineRes: any = await tx.execute(sql`
        SELECT ol.id, ol.order_id, ol.quantity, ol.snapshot_base_price_paise, o.bill_id
        FROM order_lines ol
        JOIN orders o ON o.id = ol.order_id AND o.tenant_id = ol.tenant_id
        WHERE ol.tenant_id = ${principal.tenantId}::uuid
          AND ol.id = ${targetOrderLineId}::uuid
      `);
      const line = (lineRes.rows || lineRes)[0];
      if (!line) {
        throw new DomainError('order_line_not_found', 'Target order line not found', 404);
      }
      if (line.bill_id !== billId) {
        throw new DomainError('order_line_bill_mismatch', 'Target order line does not belong to an order on this bill', 400);
      }
      if (unservedQuantity > Number(line.quantity)) {
        throw new DomainError('unserved_quantity_exceeds_line', `Unserved quantity (${unservedQuantity}) cannot exceed ordered quantity (${line.quantity})`, 400);
      }
    }

    // Verify and lock approval request
    const appRes: any = await tx.execute(sql`
      SELECT *
      FROM "approval_requests"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "id" = ${approvalRequestId}::uuid
      FOR UPDATE
    `);
    const appRows = appRes.rows || appRes;
    if (!appRows || appRows.length === 0) {
      throw new DomainError('approval_request_not_found', 'Approval request not found', 404);
    }
    const appReq = appRows[0];

    if (appReq.status !== 'Approved') {
      throw new DomainError(
        'approval_request_not_approved',
        `Approval request has status '${appReq.status}'; must be 'Approved'`,
        400,
      );
    }

    if (appReq.execution_status === 'executed') {
      throw new DomainError('approval_already_executed', 'Approval request has already been executed', 409);
    }

    // Database time expiry check
    const currentDbTimeRes: any = await tx.execute(sql`SELECT now() as db_now`);
    const dbNow = new Date((currentDbTimeRes.rows || currentDbTimeRes)[0].db_now);
    if (dbNow >= new Date(appReq.expires_at)) {
      throw new DomainError('approval_request_expired', 'Approval request has expired and cannot be executed', 400);
    }

    // Verify target matches this bill
    if (appReq.target_id !== billId) {
      throw new DomainError('approval_target_mismatch', 'Approval request target does not match this bill', 400);
    }
    if (appReq.outlet_id !== outletId) {
      throw new DomainError('approval_outlet_mismatch', 'Approval request was approved for a different outlet', 400);
    }
    if (appReq.action_type !== 'pos.discount.apply') {
      throw new DomainError('approval_action_mismatch', `Approval request action type '${appReq.action_type}' does not match 'pos.discount.apply'`, 400);
    }
    if (appReq.amount_paise != null && Math.abs(amountPaise) > Number(appReq.amount_paise)) {
      throw new DomainError('approval_amount_exceeded', `Requested discount (${Math.abs(amountPaise)} paise) exceeds approved amount (${appReq.amount_paise} paise)`, 400);
    }

    // Mark approval request as executed
    await tx.execute(sql`
      UPDATE "approval_requests"
      SET "execution_status" = 'executed',
          "executed_at" = now()
      WHERE "id" = ${approvalRequestId}::uuid
    `);

    // Insert adjustment
    const adjId = crypto.randomUUID();
    let insertRes: any;
    if (targetOrderLineId || unservedQuantity) {
      insertRes = await tx.execute(sql`
        INSERT INTO "bill_adjustments" (
          "id", "tenant_id", "outlet_id", "bill_id", "adjustment_type",
          "amount_paise", "reason", "authorized_by_staff_id", "approval_request_id",
          "target_order_line_id", "unserved_quantity", "idempotency_key"
        ) VALUES (
          ${adjId}::uuid,
          ${principal.tenantId}::uuid,
          ${outletId}::uuid,
          ${billId}::uuid,
          ${adjustmentType},
          ${amountPaise},
          ${reason.trim()},
          ${appReq.decision_actor_id || principal.userId}::uuid,
          ${approvalRequestId}::uuid,
          ${targetOrderLineId ? sql`${targetOrderLineId}::uuid` : null},
          ${unservedQuantity ? sql`${unservedQuantity}::integer` : null},
          ${idempotencyKey}
        )
        RETURNING "id", "amount_paise", "created_at"
      `);
    } else {
      insertRes = await tx.execute(sql`
        INSERT INTO "bill_adjustments" (
          "id", "tenant_id", "outlet_id", "bill_id", "adjustment_type",
          "amount_paise", "reason", "authorized_by_staff_id", "approval_request_id",
          "idempotency_key"
        ) VALUES (
          ${adjId}::uuid,
          ${principal.tenantId}::uuid,
          ${outletId}::uuid,
          ${billId}::uuid,
          ${adjustmentType},
          ${amountPaise},
          ${reason.trim()},
          ${appReq.decision_actor_id || principal.userId}::uuid,
          ${approvalRequestId}::uuid,
          ${idempotencyKey}
        )
        RETURNING "id", "amount_paise", "created_at"
      `);
    }
    const inserted = (insertRes.rows || insertRes)[0];

    // Recalculate bill total payable
    const newTotalPayable = Math.max(0, Number(bill.total_payable_paise) + amountPaise);
    await tx.execute(sql`
      UPDATE "bills"
      SET "total_payable_paise" = ${newTotalPayable}
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "id" = ${billId}::uuid
    `);

    const updatedSummary = await calculateBillFinancialSummary(tx, principal.tenantId, outletId, billId);

    return {
      adjustment: {
        id: inserted.id,
        tenantId: principal.tenantId,
        outletId,
        billId,
        adjustmentType,
        amountPaise: Number(inserted.amount_paise),
        reason: reason.trim(),
        authorizedByStaffId: appReq.decision_actor_id || principal.userId,
        approvalRequestId,
        targetOrderLineId: targetOrderLineId || null,
        unservedQuantity: unservedQuantity || null,
        idempotencyKey,
        createdAt: new Date(inserted.created_at).toISOString(),
      },
      billSummary: updatedSummary,
    };
  }

  throw new DomainError('unsupported_adjustment_type', `Unsupported adjustment type: ${adjustmentType}`, 400);
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. SETTLE BILL OPERATION
// ─────────────────────────────────────────────────────────────────────────────

export async function settleBillOperation(
  tx: any,
  principal: StaffPrincipal,
  input: SettleBillInput,
): Promise<SettleBillResult> {
  const { billId, outletId, idempotencyKey } = input;

  // 1. Validation
  if (!UUID_REGEX.test(billId)) {
    throw new DomainError('invalid_bill_id', 'billId must be a valid UUID', 400);
  }
  if (!UUID_REGEX.test(outletId)) {
    throw new DomainError('invalid_outlet_id', 'outletId must be a valid UUID', 400);
  }
  if (!idempotencyKey || idempotencyKey.trim().length === 0) {
    throw new DomainError('missing_idempotency_key', 'idempotencyKey is required', 400);
  }

  // 2. Staff Outlet Assignment
  await assertStaffOutletAssignment(tx, principal, outletId);

  // 3. Inspect bill without lock to resolve parent hierarchy
  const initialBillRes: any = await tx.execute(sql`
    SELECT "id", "session_id", "status", "closure_kind", "closed_at"
    FROM "bills"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${billId}::uuid
  `);
  const initialBillRows = initialBillRes.rows || initialBillRes;
  if (!initialBillRows || initialBillRows.length === 0) {
    throw new DomainError('bill_not_found', 'Bill not found in this tenant and outlet', 404);
  }
  const initialBill = initialBillRows[0];

  // Idempotent return if already Settled
  if (initialBill.status === 'Closed') {
    if (initialBill.closure_kind === 'Settled') {
      const summary = await calculateBillFinancialSummary(tx, principal.tenantId, outletId, billId);
      return {
        billSummary: summary,
        settledAt: new Date(initialBill.closed_at).toISOString(),
      };
    }
    throw new DomainError(
      'bill_already_closed',
      `Cannot settle bill: bill is already closed with closure kind '${initialBill.closure_kind}'`,
      409,
    );
  }

  // 4. Resolve Context ID from Table Session if bound
  let contextId: string | null = null;
  if (initialBill.session_id) {
    const sessionRes: any = await tx.execute(sql`
      SELECT "context_id"
      FROM "table_sessions"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "id" = ${initialBill.session_id}::uuid
    `);
    const sessionRows = sessionRes.rows || sessionRes;
    if (sessionRows && sessionRows.length > 0) {
      contextId = sessionRows[0].context_id;
    }
  }

  // 5. Acquire Locks in Strict Global Top-Down Rank Hierarchy:
  // Rank 1: service_contexts -> Rank 2: table_sessions -> Rank 3: bills -> Rank 4: orders (UUID ASC)
  if (contextId) {
    await tx.execute(sql`
      SELECT "id" FROM "service_contexts"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "id" = ${contextId}::uuid
      FOR UPDATE
    `);
  }

  if (initialBill.session_id) {
    await tx.execute(sql`
      SELECT "id" FROM "table_sessions"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "id" = ${initialBill.session_id}::uuid
      FOR UPDATE
    `);
  }

  const billLockRes: any = await tx.execute(sql`
    SELECT "id", "status", "closure_kind", "total_payable_paise", "closed_at"
    FROM "bills"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${billId}::uuid
    FOR UPDATE
  `);
  const lockedBill = (billLockRes.rows || billLockRes)[0];

  if (lockedBill.status === 'Closed') {
    if (lockedBill.closure_kind === 'Settled') {
      const summary = await calculateBillFinancialSummary(tx, principal.tenantId, outletId, billId);
      return {
        billSummary: summary,
        settledAt: new Date(lockedBill.closed_at).toISOString(),
      };
    }
    throw new DomainError(
      'bill_already_closed',
      `Cannot settle bill: bill is already closed with closure kind '${lockedBill.closure_kind}'`,
      409,
    );
  }

  // Rank 4: Lock linked orders sorted by UUID ASC
  await tx.execute(sql`
    SELECT "id", "status"
    FROM "orders"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "bill_id" = ${billId}::uuid
    ORDER BY "id" ASC
    FOR UPDATE
  `);

  // 6. RBAC Authorization: check pos.collect_payment
  const authDecision = await authorize(tx, {
    principal,
    permission: 'pos.collect_payment',
    tenantId: principal.tenantId,
    outletId,
  });
  if (!authDecision.allowed) {
    throw new RbacError(
      authDecision.code || 'permission_denied',
      authDecision.reason || 'Staff member lacks pos.collect_payment permission',
      403,
    );
  }

  // 7. Order State Gate:
  // All orders bound to this bill must be in canonical terminal states:
  // 'Completed', 'Cancelled', 'Rejected', 'Expired'
  // Note: 'Served' is not an approved order status and must not be used.
  const activeOrdersRes: any = await tx.execute(sql`
    SELECT "id", "status", "daily_order_number"
    FROM "orders"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "bill_id" = ${billId}::uuid
      AND "status" NOT IN ('Completed', 'Cancelled', 'Rejected', 'Expired')
  `);
  const activeOrders = activeOrdersRes.rows || activeOrdersRes;
  if (activeOrders && activeOrders.length > 0) {
    throw new DomainError(
      'active_orders_remain',
      'Cannot settle bill while active orders remain in non-terminal states',
      409,
      {
        activeOrders: activeOrders.map((o: any) => ({
          orderId: o.id,
          status: o.status,
          dailyOrderNumber: o.daily_order_number,
        })),
      },
    );
  }

  // 8. Financial Balance Gate (Option 2A: Strict Balance via Refund/Void)
  const summary = await calculateBillFinancialSummary(tx, principal.tenantId, outletId, billId);
  const T = summary.totalPayablePaise;
  const N = summary.netValidPaise;

  if (N < T) {
    throw new DomainError(
      'outstanding_balance',
      'Cannot settle bill: outstanding balance remains unpaid',
      409,
      {
        totalPayablePaise: T,
        netValidPaise: N,
        balanceDuePaise: T - N,
      },
    );
  }

  if (N > T) {
    throw new DomainError(
      'credit_due_unresolved',
      'Cannot settle bill: excess payment must be resolved via refund or tender void before settlement (Option 2A)',
      409,
      {
        totalPayablePaise: T,
        netValidPaise: N,
        excessPaidPaise: N - T,
      },
    );
  }

  // 9. Atomic Bill Settlement
  // Preserves SP-03 and SP-11:
  // Settling a bill does NOT close table_sessions, does NOT increment context_generation,
  // and does NOT invalidate customer guest sessions.
  const updateRes: any = await tx.execute(sql`
    UPDATE "bills"
    SET "status" = 'Closed',
        "closure_kind" = 'Settled',
        "closed_by_staff_id" = ${principal.userId}::uuid,
        "closed_at" = now()
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${billId}::uuid
      AND "status" = 'Open'
    RETURNING "closed_at"
  `);
  const closedAt = (updateRes.rows || updateRes)[0]?.closed_at;

  const finalSummary = await calculateBillFinancialSummary(tx, principal.tenantId, outletId, billId);

  return {
    billSummary: finalSummary,
    settledAt: new Date(closedAt).toISOString(),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. WRITE OFF BILL OPERATION (Walkout Closure)
// ─────────────────────────────────────────────────────────────────────────────

export async function writeOffBillOperation(
  tx: any,
  principal: StaffPrincipal,
  input: WriteOffBillInput,
): Promise<WriteOffBillResult> {
  const { billId, outletId, reason, approvalRequestId, idempotencyKey } = input;

  // 1. Validation
  if (!UUID_REGEX.test(billId)) {
    throw new DomainError('invalid_bill_id', 'billId must be a valid UUID', 400);
  }
  if (!UUID_REGEX.test(outletId)) {
    throw new DomainError('invalid_outlet_id', 'outletId must be a valid UUID', 400);
  }
  if (!reason || reason.trim().length === 0) {
    throw new DomainError('missing_reason', 'A valid non-empty reason is required for write-off', 400);
  }
  if (!idempotencyKey || idempotencyKey.trim().length === 0) {
    throw new DomainError('missing_idempotency_key', 'idempotencyKey is required', 400);
  }

  // 2. Staff Outlet Assignment & Manager Authority Check
  await assertStaffOutletAssignment(tx, principal, outletId);
  await assertManagerAuthority(tx, principal, outletId);

  // 3. Inspect bill without lock to resolve parent hierarchy
  const initialBillRes: any = await tx.execute(sql`
    SELECT "id", "session_id", "status", "closure_kind", "written_off_amount_paise", "closure_reason", "closed_at"
    FROM "bills"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${billId}::uuid
  `);
  const initialBillRows = initialBillRes.rows || initialBillRes;
  if (!initialBillRows || initialBillRows.length === 0) {
    throw new DomainError('bill_not_found', 'Bill not found in this tenant and outlet', 404);
  }
  const initialBill = initialBillRows[0];

  // Idempotent return if already WrittenOff
  if (initialBill.status === 'Closed') {
    if (initialBill.closure_kind === 'WrittenOff') {
      const summary = await calculateBillFinancialSummary(tx, principal.tenantId, outletId, billId);
      return {
        billSummary: summary,
        writtenOffAmountPaise: Number(initialBill.written_off_amount_paise),
        writtenOffAt: new Date(initialBill.closed_at).toISOString(),
        closureReason: initialBill.closure_reason || '',
      };
    }
    throw new DomainError(
      'bill_already_closed',
      `Cannot write off bill: bill is already closed with closure kind '${initialBill.closure_kind}'`,
      409,
    );
  }

  // 4. Resolve Context ID from Table Session if bound
  let contextId: string | null = null;
  if (initialBill.session_id) {
    const sessionRes: any = await tx.execute(sql`
      SELECT "context_id"
      FROM "table_sessions"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "id" = ${initialBill.session_id}::uuid
    `);
    const sessionRows = sessionRes.rows || sessionRes;
    if (sessionRows && sessionRows.length > 0) {
      contextId = sessionRows[0].context_id;
    }
  }

  // 5. Acquire Locks in Strict Global Top-Down Rank Hierarchy:
  // Rank 1: service_contexts -> Rank 2: table_sessions -> Rank 3: bills -> Rank 4: orders (UUID ASC)
  if (contextId) {
    await tx.execute(sql`
      SELECT "id" FROM "service_contexts"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "id" = ${contextId}::uuid
      FOR UPDATE
    `);
  }

  if (initialBill.session_id) {
    await tx.execute(sql`
      SELECT "id" FROM "table_sessions"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "id" = ${initialBill.session_id}::uuid
      FOR UPDATE
    `);
  }

  const billLockRes: any = await tx.execute(sql`
    SELECT "id", "status", "closure_kind", "total_payable_paise", "written_off_amount_paise", "closure_reason", "closed_at"
    FROM "bills"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${billId}::uuid
    FOR UPDATE
  `);
  const lockedBill = (billLockRes.rows || billLockRes)[0];

  if (lockedBill.status === 'Closed') {
    if (lockedBill.closure_kind === 'WrittenOff') {
      const summary = await calculateBillFinancialSummary(tx, principal.tenantId, outletId, billId);
      return {
        billSummary: summary,
        writtenOffAmountPaise: Number(lockedBill.written_off_amount_paise),
        writtenOffAt: new Date(lockedBill.closed_at).toISOString(),
        closureReason: lockedBill.closure_reason || '',
      };
    }
    throw new DomainError(
      'bill_already_closed',
      `Cannot write off bill: bill is already closed with closure kind '${lockedBill.closure_kind}'`,
      409,
    );
  }

  // Rank 4: Lock linked orders sorted by UUID ASC
  await tx.execute(sql`
    SELECT "id", "status"
    FROM "orders"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "bill_id" = ${billId}::uuid
    ORDER BY "id" ASC
    FOR UPDATE
  `);

  // 6. Order State Gate: all orders must be in terminal states
  const activeOrdersRes: any = await tx.execute(sql`
    SELECT "id", "status"
    FROM "orders"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "bill_id" = ${billId}::uuid
      AND "status" NOT IN ('Completed', 'Cancelled', 'Rejected', 'Expired')
  `);
  const activeOrders = activeOrdersRes.rows || activeOrdersRes;
  if (activeOrders && activeOrders.length > 0) {
    throw new DomainError(
      'active_orders_remain',
      'Cannot write off bill while active orders remain in non-terminal states',
      409,
    );
  }

  // 7. Write-Off Eligibility & Deficit Calculation:
  // Write-off permitted ONLY when T > N.
  const summary = await calculateBillFinancialSummary(tx, principal.tenantId, outletId, billId);
  const T = summary.totalPayablePaise;
  const N = summary.netValidPaise;

  if (N >= T) {
    throw new DomainError(
      'write_off_not_permitted',
      'Write-off is only permitted when total payable exceeds net valid payments (T > N)',
      400,
      {
        totalPayablePaise: T,
        netValidPaise: N,
      },
    );
  }

  const writtenOffAmountPaise = T - N;

  // 8. SP-18 Approval Integration if policy exists
  if (approvalRequestId) {
    if (!UUID_REGEX.test(approvalRequestId)) {
      throw new DomainError('invalid_approval_request_id', 'approvalRequestId must be a valid UUID', 400);
    }
    const appRes: any = await tx.execute(sql`
      SELECT *
      FROM "approval_requests"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "id" = ${approvalRequestId}::uuid
      FOR UPDATE
    `);
    const appRows = appRes.rows || appRes;
    if (!appRows || appRows.length === 0) {
      throw new DomainError('approval_request_not_found', 'Approval request not found', 404);
    }
    const appReq = appRows[0];
    if (appReq.outlet_id !== outletId) {
      throw new DomainError('approval_outlet_mismatch', 'Approval request was approved for a different outlet', 400);
    }
    if (appReq.target_id !== billId) {
      throw new DomainError('approval_target_mismatch', 'Approval request target does not match this bill', 400);
    }
    if (appReq.status !== 'Approved') {
      throw new DomainError(
        'approval_request_not_approved',
        `Approval request has status '${appReq.status}'; must be 'Approved'`,
        400,
      );
    }
    if (appReq.execution_status === 'executed') {
      throw new DomainError('approval_already_executed', 'Approval request has already been executed', 409);
    }
    const currentDbTimeRes: any = await tx.execute(sql`SELECT now() as db_now`);
    const dbNow = new Date((currentDbTimeRes.rows || currentDbTimeRes)[0].db_now);
    if (dbNow >= new Date(appReq.expires_at)) {
      throw new DomainError('approval_request_expired', 'Approval request has expired and cannot be executed', 400);
    }

    await tx.execute(sql`
      UPDATE "approval_requests"
      SET "execution_status" = 'executed',
          "executed_at" = now()
      WHERE "id" = ${approvalRequestId}::uuid
    `);
  }

  // 9. Atomic Bill Closure as WrittenOff
  // Invariant:
  // - closure_kind is strictly 'WrittenOff' (conforms to chk_bills_closure_kind)
  // - Walkout is recorded as reason: 'Walkout: ' || reason
  // - Gross liability T and net money N remain unaltered
  // - Deficit is isolated in written_off_amount_paise
  const closureReason = `Walkout: ${reason.trim()}`;
  const updateRes: any = await tx.execute(sql`
    UPDATE "bills"
    SET "status" = 'Closed',
        "closure_kind" = 'WrittenOff',
        "written_off_amount_paise" = ${writtenOffAmountPaise},
        "closure_reason" = ${closureReason},
        "closed_by_staff_id" = ${principal.userId}::uuid,
        "closed_at" = now()
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${billId}::uuid
      AND "status" = 'Open'
    RETURNING "closed_at"
  `);
  const closedAt = (updateRes.rows || updateRes)[0]?.closed_at;

  const finalSummary = await calculateBillFinancialSummary(tx, principal.tenantId, outletId, billId);

  return {
    billSummary: finalSummary,
    writtenOffAmountPaise,
    writtenOffAt: new Date(closedAt).toISOString(),
    closureReason,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. TURNOVER TABLE OPERATION
// ─────────────────────────────────────────────────────────────────────────────

export async function turnoverTableOperation(
  tx: any,
  principal: StaffPrincipal,
  input: TurnoverTableInput,
): Promise<TurnoverTableResult> {
  const { contextId, outletId, idempotencyKey } = input;

  // 1. Validation
  if (!UUID_REGEX.test(contextId)) {
    throw new DomainError('invalid_context_id', 'contextId must be a valid UUID', 400);
  }
  if (!UUID_REGEX.test(outletId)) {
    throw new DomainError('invalid_outlet_id', 'outletId must be a valid UUID', 400);
  }
  if (!idempotencyKey || idempotencyKey.trim().length === 0) {
    throw new DomainError('missing_idempotency_key', 'idempotencyKey is required', 400);
  }

  // 2. Staff Outlet Assignment
  await assertStaffOutletAssignment(tx, principal, outletId);

  // 3. Acquire Locks in Global Top-Down Rank Hierarchy:
  // Rank 1: service_contexts -> Rank 2: table_sessions
  const contextRes: any = await tx.execute(sql`
    SELECT "id", "label", "context_type", "uses_table_session", "context_generation", "is_active"
    FROM "service_contexts"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${contextId}::uuid
    FOR UPDATE
  `);
  const contextRows = contextRes.rows || contextRes;
  if (!contextRows || contextRows.length === 0) {
    throw new DomainError('service_context_not_found', 'Service context not found in this tenant and outlet', 404);
  }
  const context = contextRows[0];

  if (!context.is_active) {
    throw new DomainError('service_context_inactive', 'Cannot turn over an inactive service context', 400);
  }

  if (!context.uses_table_session) {
    throw new DomainError(
      'context_does_not_use_table_sessions',
      'This service context does not use dine-in table sessions',
      400,
    );
  }

  // Rank 2: Lock open table session for this context
  const sessionRes: any = await tx.execute(sql`
    SELECT "id", "status"
    FROM "table_sessions"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "context_id" = ${contextId}::uuid
      AND "status" = 'Open'
    LIMIT 1
    FOR UPDATE
  `);
  const sessionRows = sessionRes.rows || sessionRes;

  let closedSessionId: string | null = null;

  if (sessionRows && sessionRows.length > 0) {
    const activeSession = sessionRows[0];
    closedSessionId = activeSession.id;

    // Check if any bill associated with this active session remains Open
    const openBillsRes: any = await tx.execute(sql`
      SELECT "id"
      FROM "bills"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "session_id" = ${activeSession.id}::uuid
        AND "status" = 'Open'
      LIMIT 1
    `);
    const openBills = openBillsRes.rows || openBillsRes;
    if (openBills && openBills.length > 0) {
      throw new DomainError(
        'session_has_open_bills',
        'Cannot turn over table while active bills remain open. All bills must be settled or written off first.',
        409,
      );
    }

    // Close the table session
    await tx.execute(sql`
      UPDATE "table_sessions"
      SET "status" = 'Closed',
          "closed_at" = now()
      WHERE "id" = ${activeSession.id}::uuid
        AND "status" = 'Open'
    `);
  }

  // Check if any pending orders remain on this service context (DEC-045 §6.4)
  const pendingOrdersRes: any = await tx.execute(sql`
    SELECT "id", "status"
    FROM "orders"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "context_id" = ${contextId}::uuid
      AND "status" IN ('AwaitingStaffAcceptance', 'AwaitingPayment')
    LIMIT 1
  `);
  const pendingOrders = pendingOrdersRes.rows || pendingOrdersRes;
  if (pendingOrders && pendingOrders.length > 0) {
    throw new DomainError(
      'pending_orders_exist',
      'Cannot turn over service context while pending orders remain in AwaitingStaffAcceptance or AwaitingPayment',
      409,
    );
  }

  // 4. Atomically increment service_contexts.context_generation
  // This immediately invalidates all previous guest sessions for that table context (token generation mismatch),
  // and frees the partial unique index idx_table_sessions_single_open.
  const updateRes: any = await tx.execute(sql`
    UPDATE "service_contexts"
    SET "context_generation" = "context_generation" + 1
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${contextId}::uuid
    RETURNING "context_generation", "label"
  `);
  const updatedContext = (updateRes.rows || updateRes)[0];
  const newContextGeneration = Number(updatedContext.context_generation);

  return {
    contextId,
    label: updatedContext.label,
    closedSessionId,
    newContextGeneration,
    turnedOverAt: new Date().toISOString(),
  };
}

