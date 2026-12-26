import { sql } from 'drizzle-orm';
import { DomainError } from '../plugins/error-handler.ts';
import type { StaffPrincipal } from '../../../../packages/db/src/infra/transaction-context.ts';

/**
 * ASSO QR ORDER — RBAC & Permission Delegation Engine (SP-18 Approved)
 *
 * GOVERNING INVARIANTS:
 * 1. Server-Authoritative: Next.js and clients are untrusted. Every business check is performed in Fastify.
 * 2. Fail-Closed: Any missing identity, deactivated user, revoked session, disabled role,
 *    unassigned permission, or tenant/outlet mismatch immediately denies authorization.
 * 3. Orthogonal Scope: Role assignment and outlet scope are independent. Staff may hold
 *    different roles at different outlets within the same tenant.
 * 4. Least-Privilege Delegation:
 *    - Managers cannot grant permissions they do not personally possess.
 *    - Managers cannot assign roles outside their own assigned outlet scope.
 *    - Self-grant of roles or permissions is strictly forbidden.
 * 5. Lifecycle Preservation: Disabling a role or revoking an assignment preserves historical
 *    audit records and assignment rows; zero deletions of audit records.
 * 6. Business Owner Protection: Business Owner authority is derived from trusted database records,
 *    never from client-supplied role claims. Business Owner has full authority within their tenant,
 *    but zero authority across other tenants.
 */

export class RbacError extends DomainError {
  constructor(
    code: string,
    message: string,
    statusCode: number = 403,
    details?: Record<string, any>,
  ) {
    super(code, message, statusCode, details);
    this.name = 'RbacError';
  }
}

/**
 * Standard Permission Catalog (SP-18 Approved)
 */
export const PERMISSION_CATALOG = [
  'orders.create',
  'orders.accept',
  'orders.cancel',
  'pos.collect_payment',
  'pos.discount.apply',
  'pos.refund',
  'menu.price.update',
  'menu.price.override',
  'kds.ticket.update',
  'staff.manage',
  'roles.manage',
  'reports.view',
  'pos.cash_drawer.open',
  'pos.cash_drawer.move',
  'pos.cash_drawer.payout',
  'pos.cash_drawer.close',
  'pos.cash_drawer.escalation_review',
  'pos.cash_drawer.escalation_approve',
  'pos.day_close.execute',
  'pos.day_close.escalation_approve',
  'pos.reports.view',
  'pos.notifications.manage',
  'pos.notifications.acknowledge',
] as const;

/**
 * Approved P0-06 default finance role-to-permission matrix for canonical system templates.
 * KitchenStaff, Waiter, and custom role templates receive ZERO finance permissions by default.
 */
export const DEFAULT_FINANCE_ROLE_PERMISSIONS: Readonly<
  Record<'Cashier' | 'ShiftSupervisor' | 'RestaurantManager' | 'BusinessOwner', readonly string[]>
> = {
  Cashier: [
    'pos.cash_drawer.open',
    'pos.cash_drawer.move',
    'pos.cash_drawer.close',
  ],
  ShiftSupervisor: [
    'pos.cash_drawer.open',
    'pos.cash_drawer.move',
    'pos.cash_drawer.payout',
    'pos.cash_drawer.close',
    'pos.day_close.execute',
  ],
  RestaurantManager: [
    'pos.cash_drawer.open',
    'pos.cash_drawer.move',
    'pos.cash_drawer.payout',
    'pos.cash_drawer.close',
    'pos.cash_drawer.escalation_review',
    'pos.cash_drawer.escalation_approve',
    'pos.day_close.execute',
    'pos.day_close.escalation_approve',
    'pos.reports.view',
    'pos.notifications.manage',
  ],
  BusinessOwner: [
    'pos.cash_drawer.open',
    'pos.cash_drawer.move',
    'pos.cash_drawer.payout',
    'pos.cash_drawer.close',
    'pos.cash_drawer.escalation_review',
    'pos.cash_drawer.escalation_approve',
    'pos.day_close.execute',
    'pos.day_close.escalation_approve',
    'pos.reports.view',
    'pos.notifications.manage',
    'pos.notifications.acknowledge',
  ],
};

const CANONICAL_FINANCE_ROLE_DESCRIPTIONS: Record<
  keyof typeof DEFAULT_FINANCE_ROLE_PERMISSIONS,
  string
> = {
  Cashier: 'Front-line POS cashier with own-shift cash drawer operations',
  ShiftSupervisor: 'Shift supervisor with cash payout and business-day close authority',
  RestaurantManager: 'Restaurant manager with financial reports, escalations, and alert retry authority',
  BusinessOwner: 'Business owner with full tenant finance oversight and alert acknowledgment authority',
};

/**
 * Idempotently provisions canonical system role templates and approved P0-06 finance
 * permissions for a newly onboarded tenant (or repairs missing defaults without
 * touching custom role templates, KitchenStaff, or Waiter).
 *
 * Must be executed inside a transaction with `app.current_tenant_id` bound to `tenantId`.
 */
export async function provisionDefaultFinanceRolePermissions(
  tx: any,
  tenantId: string,
): Promise<{ templatesEnsured: number; grantsInserted: number }> {
  if (!UUID_REGEX.test(tenantId)) {
    throw new RbacError('invalid_tenant_id', 'Invalid tenant UUID for role provisioning', 400);
  }

  let templatesEnsured = 0;
  let grantsInserted = 0;

  for (const roleName of Object.keys(DEFAULT_FINANCE_ROLE_PERMISSIONS) as Array<
    keyof typeof DEFAULT_FINANCE_ROLE_PERMISSIONS
  >) {
    const desc = CANONICAL_FINANCE_ROLE_DESCRIPTIONS[roleName];
    const tplRes: any = await tx.execute(sql`
      INSERT INTO "role_templates" (
        "tenant_id", "role_name", "description", "role_type", "is_system_template", "is_enabled"
      ) VALUES (
        ${tenantId}::uuid, ${roleName}, ${desc}, 'system', true, true
      )
      ON CONFLICT ("tenant_id", "role_name") DO NOTHING
      RETURNING "id"
    `);
    templatesEnsured += (tplRes.rows || tplRes).length;

    const lookupRes: any = await tx.execute(sql`
      SELECT "id"
      FROM "role_templates"
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "role_name" = ${roleName}
        AND "role_type" = 'system'
        AND "is_system_template" = true
      LIMIT 1
    `);
    const tplRow = (lookupRes.rows || lookupRes)[0];
    if (!tplRow) {
      // A custom template shares the canonical name; never escalate it automatically.
      continue;
    }

    for (const permissionId of DEFAULT_FINANCE_ROLE_PERMISSIONS[roleName]) {
      const grantRes: any = await tx.execute(sql`
        INSERT INTO "role_permissions" ("tenant_id", "role_template_id", "permission_id")
        SELECT ${tenantId}::uuid, ${tplRow.id}::uuid, p."id"
        FROM "permissions" p
        WHERE p."id" = ${permissionId}
        ON CONFLICT ("tenant_id", "role_template_id", "permission_id") DO NOTHING
        RETURNING "permission_id"
      `);
      grantsInserted += (grantRes.rows || grantRes).length;
    }
  }

  return { templatesEnsured, grantsInserted };
}

export type PermissionKey = (typeof PERMISSION_CATALOG)[number] | (string & {});

export interface AuthorizeParams {
  principal: StaffPrincipal;
  permission: string;
  tenantId: string;
  outletId?: string | null | undefined;
}

export interface AuthorizationDecision {
  allowed: boolean;
  reason?: string;
  code?: string;
  matchedRoleTemplateId?: string;
  matchedRoleName?: string;
  outletScope?: string | null;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Core Authorization Engine: Evaluates whether an authenticated staff principal
 * is permitted to perform an operation with the given permission in the target tenant and outlet.
 */
export async function authorize(tx: any, params: AuthorizeParams): Promise<AuthorizationDecision> {
  const { principal, permission, tenantId, outletId } = params;

  // 1. Fail closed on missing or malformed authentication/tenant context
  if (!principal || !principal.userId || !principal.tenantId) {
    return {
      allowed: false,
      code: 'missing_auth_context',
      reason: 'Missing staff principal or tenant identity',
    };
  }

  // Mandatory Session Identity Invariant (Phase 2B.1 Hardening):
  // Every protected staff authorization request MUST contain a trusted, authenticated session ID.
  if (!principal.sessionId) {
    return {
      allowed: false,
      code: 'staff_session_missing',
      reason: 'Authorization request missing mandatory staff session identity',
    };
  }

  if (!UUID_REGEX.test(principal.sessionId)) {
    return {
      allowed: false,
      code: 'staff_session_invalid',
      reason: 'Staff session identifier is malformed or invalid',
    };
  }

  if (!UUID_REGEX.test(principal.tenantId) || !UUID_REGEX.test(tenantId)) {
    return {
      allowed: false,
      code: 'tenant_mismatch',
      reason: 'Malformed tenant identifier',
    };
  }

  // 2. Cross-tenant isolation gate: principal tenant must match target tenant
  if (principal.tenantId !== tenantId) {
    return {
      allowed: false,
      code: 'tenant_mismatch',
      reason: 'Principal tenant does not match operation tenant',
    };
  }

  if (outletId && !UUID_REGEX.test(outletId)) {
    return {
      allowed: false,
      code: 'outlet_scope_denied',
      reason: 'Malformed outlet identifier',
    };
  }

  // 3. Verify permission exists in database permissions catalog
  const permRes: any = await tx.execute(sql`
    SELECT "id" FROM "permissions" WHERE "id" = ${permission}
  `);
  const permRows = permRes.rows || permRes;
  if (!permRows || permRows.length === 0) {
    return {
      allowed: false,
      code: 'permission_not_found',
      reason: `Permission '${permission}' is not defined in the system catalog`,
    };
  }

  // 4. Verify staff user identity status in ASSO PostgreSQL
  const userRes: any = await tx.execute(sql`
    SELECT "id", "role", "is_active", "requires_verification", "is_email_verified", "is_phone_verified"
    FROM "staff_users"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "id" = ${principal.userId}::uuid
  `);
  const userRows = userRes.rows || userRes;
  if (!userRows || userRows.length === 0) {
    return {
      allowed: false,
      code: 'staff_user_not_found',
      reason: 'Staff user record not found in tenant',
    };
  }

  const staffUser = userRows[0];
  if (!staffUser.is_active) {
    return {
      allowed: false,
      code: 'staff_account_deactivated',
      reason: 'Staff account has been deactivated',
    };
  }

  if (
    staffUser.requires_verification ||
    (!staffUser.is_email_verified && !staffUser.is_phone_verified)
  ) {
    return {
      allowed: false,
      code: 'staff_identifier_unverified',
      reason: 'Staff account requires identifier verification before authorizing actions',
    };
  }

  // 5. Mandatory Session Verification Gate (Phase 2B.1 Hardening):
  // Verify session exists in PostgreSQL, belongs to this staff member and tenant,
  // is non-revoked, and is within its 1-hour idle timeout and 12-hour absolute lifetime.
  const sessionRes: any = await tx.execute(sql`
    SELECT "id", "tenant_id", "staff_user_id", "last_activity_at", "absolute_expires_at", "revoked_at"
    FROM "staff_sessions"
    WHERE "id" = ${principal.sessionId}::uuid
  `);
  const sessionRows = sessionRes.rows || sessionRes;
  if (!sessionRows || sessionRows.length === 0) {
    return {
      allowed: false,
      code: 'staff_session_not_found',
      reason: 'Staff session record not found in database',
    };
  }

  const sess = sessionRows[0];

  // Cross-tenant session check
  if (sess.tenant_id !== tenantId) {
    return {
      allowed: false,
      code: 'tenant_mismatch',
      reason: 'Staff session belongs to a different tenant',
    };
  }

  // Session ownership check
  if (sess.staff_user_id !== principal.userId) {
    return {
      allowed: false,
      code: 'staff_session_owner_mismatch',
      reason: 'Staff session does not belong to the authenticated staff member',
    };
  }

  // Revocation check
  if (sess.revoked_at) {
    return {
      allowed: false,
      code: 'staff_session_revoked',
      reason: 'Staff session has been revoked',
    };
  }

  // Expiration check (absolute lifetime and idle timeout)
  const currentTimestamp = new Date();
  if (new Date(sess.absolute_expires_at) <= currentTimestamp) {
    return {
      allowed: false,
      code: 'staff_session_expired',
      reason: 'Staff session has exceeded the maximum 12-hour absolute lifetime',
    };
  }

  const idleElapsedMs = currentTimestamp.getTime() - new Date(sess.last_activity_at).getTime();
  const IDLE_TIMEOUT_MS = 60 * 60 * 1000; // 1 hour idle limit
  if (idleElapsedMs > IDLE_TIMEOUT_MS) {
    return {
      allowed: false,
      code: 'staff_session_expired',
      reason: 'Staff session has expired due to 1-hour idle timeout',
    };
  }

  // 6. Explicit Business Owner Authority Gate:
  // Server-authoritative check on database staff_users.role. Business Owner has full authority
  // across all outlets within their own tenant, but strictly zero cross-tenant access.
  // CRITICAL: Only reached after mandatory session validation and tenant verification pass!
  if (staffUser.role === 'BusinessOwner') {
    return {
      allowed: true,
      matchedRoleName: 'Business Owner',
      outletScope: outletId || 'tenant_wide',
    };
  }

  // 7. Check if staff user has an active, enabled role granting the permission
  // Query all active role assignments for this staff user in this tenant
  const assignmentsRes: any = await tx.execute(sql`
    SELECT 
      sra."id" as assignment_id,
      sra."outlet_id",
      sra."role_template_id",
      rt."role_name",
      rt."is_enabled",
      rt."is_system_template",
      rp."permission_id"
    FROM "staff_role_assignments" sra
    JOIN "role_templates" rt 
      ON rt."tenant_id" = sra."tenant_id" 
     AND rt."id" = sra."role_template_id"
    LEFT JOIN "role_permissions" rp 
      ON rp."tenant_id" = rt."tenant_id" 
     AND rp."role_template_id" = rt."id"
     AND rp."permission_id" = ${permission}
    WHERE sra."tenant_id" = ${tenantId}::uuid
      AND sra."staff_user_id" = ${principal.userId}::uuid
      AND sra."status" = 'active'
      AND sra."revoked_at" IS NULL
  `);
  const assignmentRows = assignmentsRes.rows || assignmentsRes;

  if (!assignmentRows || assignmentRows.length === 0) {
    return {
      allowed: false,
      code: 'permission_denied',
      reason: `Staff member has no active role assignments in tenant ${tenantId}`,
    };
  }

  // 7b. Dynamic BusinessOwner Authority Gate:
  // Active, non-revoked, enabled system BusinessOwner role template in the same tenant.
  // Tenant-wide (outlet_id IS NULL) grants authority across the tenant;
  // outlet-scoped (outlet_id IS NOT NULL) grants authority ONLY for that exact outlet.
  const dynamicBoMatch = assignmentRows.find((r: any) => {
    if (r.is_enabled !== true || r.is_system_template !== true) return false;
    if (r.role_name !== 'BusinessOwner' && r.role_name !== 'Business Owner') return false;
    if (r.outlet_id === null) return true;
    return Boolean(outletId && r.outlet_id === outletId);
  });

  if (dynamicBoMatch) {
    return {
      allowed: true,
      matchedRoleTemplateId: dynamicBoMatch.role_template_id,
      matchedRoleName: dynamicBoMatch.role_name,
      outletScope: dynamicBoMatch.outlet_id || 'tenant_wide',
    };
  }

  // Check if any matching role grants the permission
  const matchingPermRows = assignmentRows.filter((r: any) => r.permission_id === permission);

  if (matchingPermRows.length === 0) {
    return {
      allowed: false,
      code: 'permission_denied',
      reason: `Permission '${permission}' is not granted to any role assigned to staff member`,
    };
  }

  // Check if role template is enabled
  const enabledRows = matchingPermRows.filter((r: any) => r.is_enabled === true);
  if (enabledRows.length === 0) {
    return {
      allowed: false,
      code: 'role_disabled',
      reason: 'The role granting this permission is currently disabled',
    };
  }

  // 8. Enforce spatial outlet scope
  if (outletId) {
    // Operation requires outlet scope:
    // Match either an explicit assignment to this outlet, or a tenant-wide assignment (outlet_id IS NULL)
    const outletMatch = enabledRows.find(
      (r: any) => r.outlet_id === outletId || r.outlet_id === null,
    );
    if (!outletMatch) {
      return {
        allowed: false,
        code: 'outlet_scope_denied',
        reason: `Staff member has role with '${permission}' but is not assigned to outlet ${outletId}`,
      };
    }
    return {
      allowed: true,
      matchedRoleTemplateId: outletMatch.role_template_id,
      matchedRoleName: outletMatch.role_name,
      outletScope: outletMatch.outlet_id || 'tenant_wide',
    };
  } else {
    // Operation is tenant-level (no outlet specified):
    // Requires a tenant-wide assignment (outlet_id IS NULL)
    const tenantWideMatch = enabledRows.find((r: any) => r.outlet_id === null);
    if (!tenantWideMatch) {
      return {
        allowed: false,
        code: 'outlet_scope_denied',
        reason:
          'Operation requires tenant-wide authority, but staff member roles are outlet-scoped',
      };
    }
    return {
      allowed: true,
      matchedRoleTemplateId: tenantWideMatch.role_template_id,
      matchedRoleName: tenantWideMatch.role_name,
      outletScope: 'tenant_wide',
    };
  }
}

/**
 * Checks whether the principal holds authoritative BusinessOwner authority
 * for the given tenant and optional outlet scope, using either legacy
 * `staff_users.role === 'BusinessOwner'` or a verified active system BusinessOwner
 * dynamic role assignment.
 */
export function hasBusinessOwnerAuthority(
  principal: StaffPrincipal,
  tenantId: string,
  outletId?: string | undefined,
): boolean {
  if (!principal || principal.tenantId !== tenantId) {
    return false;
  }
  if (principal.role === 'BusinessOwner') {
    return true;
  }
  if (Array.isArray(principal.dynamicRoleAssignments)) {
    return principal.dynamicRoleAssignments.some((a) => {
      if (!a.isSystemTemplate) return false;
      if (a.roleName !== 'BusinessOwner' && a.roleName !== 'Business Owner') return false;
      if (a.outletId === null) return true;
      return Boolean(outletId && a.outletId === outletId);
    });
  }
  return Array.isArray(principal.roles) && (
    principal.roles.includes('BusinessOwner') || principal.roles.includes('Business Owner')
  );
}

/**
 * Asserts authorization, throwing RbacError on denial.
 */
export async function assertAuthorized(
  tx: any,
  params: AuthorizeParams,
): Promise<AuthorizationDecision> {
  const decision = await authorize(tx, params);
  if (!decision.allowed) {
    throw new RbacError(
      decision.code || 'permission_denied',
      decision.reason || 'Operation not authorized',
      403,
    );
  }
  return decision;
}

// ─────────────────────────────────────────────────────────────────────────────
// ROLE TEMPLATE MANAGEMENT (SP-18)
// ─────────────────────────────────────────────────────────────────────────────

export interface CreateRoleTemplateParams {
  actorPrincipal: StaffPrincipal;
  tenantId: string;
  roleName: string;
  description?: string;
  roleType?: string;
  isSystemTemplate?: boolean;
}

export async function createRoleTemplate(tx: any, params: CreateRoleTemplateParams): Promise<any> {
  const { actorPrincipal, tenantId, roleName, description, roleType, isSystemTemplate } = params;

  // Authorization gate: must have 'roles.manage' permission
  await assertAuthorized(tx, {
    principal: actorPrincipal,
    permission: 'roles.manage',
    tenantId,
  });

  if (!roleName || roleName.trim() === '') {
    throw new RbacError('invalid_role_name', 'Role name cannot be empty', 400);
  }

  // Business Owner Protection Invariant (Phase 2B.1 Hardening):
  // Business Owner authority is root tenant authority and cannot be created or simulated as a role template.
  const normRoleName = roleName.trim().toLowerCase();
  if (
    normRoleName === 'business owner' ||
    normRoleName === 'businessowner' ||
    roleType === 'business_owner'
  ) {
    throw new RbacError(
      'business_owner_template_forbidden',
      'Business Owner authority is root tenant authority and cannot be created as a role template',
      400,
    );
  }

  const res: any = await tx.execute(sql`
    INSERT INTO "role_templates" (
      "tenant_id", "role_name", "description", "role_type", "is_system_template", "is_enabled", "created_by", "updated_by"
    ) VALUES (
      ${tenantId}::uuid,
      ${roleName.trim()},
      ${description || null},
      ${roleType || 'custom'},
      ${isSystemTemplate || false},
      true,
      ${actorPrincipal.userId}::uuid,
      ${actorPrincipal.userId}::uuid
    )
    RETURNING "id", "tenant_id", "role_name", "description", "role_type", "is_system_template", "is_enabled", "created_at", "updated_at"
  `);

  const createdRole = (res.rows || res)[0];

  // Immutable audit log
  await tx.execute(sql`
    INSERT INTO "role_audit_logs" ("tenant_id", "action", "actor_id", "target_id", "details")
    VALUES (
      ${tenantId}::uuid,
      'role_template_created',
      ${actorPrincipal.userId}::uuid,
      ${createdRole.id}::uuid,
      ${JSON.stringify({ roleName: createdRole.role_name, roleType: createdRole.role_type })}
    )
  `);

  return createdRole;
}

export interface UpdateRoleTemplateParams {
  actorPrincipal: StaffPrincipal;
  tenantId: string;
  roleTemplateId: string;
  roleName?: string;
  description?: string;
}

export async function updateRoleTemplate(tx: any, params: UpdateRoleTemplateParams): Promise<any> {
  const { actorPrincipal, tenantId, roleTemplateId, roleName, description } = params;

  await assertAuthorized(tx, {
    principal: actorPrincipal,
    permission: 'roles.manage',
    tenantId,
  });

  if (roleName) {
    const normRoleName = roleName.trim().toLowerCase();
    if (normRoleName === 'business owner' || normRoleName === 'businessowner') {
      throw new RbacError(
        'business_owner_template_forbidden',
        'Role template cannot be renamed to Business Owner',
        400,
      );
    }
  }

  const res: any = await tx.execute(sql`
    UPDATE "role_templates"
    SET 
      "role_name" = COALESCE(${roleName ? roleName.trim() : null}, "role_name"),
      "description" = COALESCE(${description}, "description"),
      "updated_by" = ${actorPrincipal.userId}::uuid,
      "updated_at" = now()
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "id" = ${roleTemplateId}::uuid
    RETURNING "id", "tenant_id", "role_name", "description", "role_type", "is_system_template", "is_enabled", "created_at", "updated_at"
  `);

  const updatedRows = res.rows || res;
  if (!updatedRows || updatedRows.length === 0) {
    throw new RbacError('role_template_not_found', 'Role template not found', 404);
  }

  const updatedRole = updatedRows[0];

  await tx.execute(sql`
    INSERT INTO "role_audit_logs" ("tenant_id", "action", "actor_id", "target_id", "details")
    VALUES (
      ${tenantId}::uuid,
      'role_template_updated',
      ${actorPrincipal.userId}::uuid,
      ${roleTemplateId}::uuid,
      ${JSON.stringify({ roleName: updatedRole.role_name })}
    )
  `);

  return updatedRole;
}

export async function setRoleTemplateEnabled(
  tx: any,
  actorPrincipal: StaffPrincipal,
  tenantId: string,
  roleTemplateId: string,
  isEnabled: boolean,
): Promise<any> {
  await assertAuthorized(tx, {
    principal: actorPrincipal,
    permission: 'roles.manage',
    tenantId,
  });

  const res: any = await tx.execute(sql`
    UPDATE "role_templates"
    SET 
      "is_enabled" = ${isEnabled},
      "updated_by" = ${actorPrincipal.userId}::uuid,
      "updated_at" = now()
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "id" = ${roleTemplateId}::uuid
    RETURNING "id", "tenant_id", "role_name", "description", "is_enabled", "updated_at"
  `);

  const rows = res.rows || res;
  if (!rows || rows.length === 0) {
    throw new RbacError('role_template_not_found', 'Role template not found', 404);
  }

  const updatedRole = rows[0];
  const actionName = isEnabled ? 'role_template_enabled' : 'role_template_disabled';

  await tx.execute(sql`
    INSERT INTO "role_audit_logs" ("tenant_id", "action", "actor_id", "target_id", "details")
    VALUES (
      ${tenantId}::uuid,
      ${actionName},
      ${actorPrincipal.userId}::uuid,
      ${roleTemplateId}::uuid,
      ${JSON.stringify({ isEnabled, roleName: updatedRole.role_name })}
    )
  `);

  return updatedRole;
}

// ─────────────────────────────────────────────────────────────────────────────
// PERMISSION DELEGATION (SP-18)
// ─────────────────────────────────────────────────────────────────────────────

export interface GrantRolePermissionParams {
  actorPrincipal: StaffPrincipal;
  tenantId: string;
  roleTemplateId: string;
  permissionId: string;
}

export async function grantRolePermission(
  tx: any,
  params: GrantRolePermissionParams,
): Promise<void> {
  const { actorPrincipal, tenantId, roleTemplateId, permissionId } = params;

  // 1. Must have 'roles.manage' permission
  await assertAuthorized(tx, {
    principal: actorPrincipal,
    permission: 'roles.manage',
    tenantId,
  });

  // 2. Least-Privilege Delegation Invariant:
  // A manager cannot grant permissions they do not personally possess!
  // (Business Owner with staff_users.role = 'BusinessOwner' possesses all tenant capabilities).
  const actorUserRes: any = await tx.execute(sql`
    SELECT "role" FROM "staff_users" WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${actorPrincipal.userId}::uuid
  `);
  const actorRole = (actorUserRes.rows || actorUserRes)[0]?.role;

  if (actorRole !== 'BusinessOwner') {
    const actorCanExecute = await authorize(tx, {
      principal: actorPrincipal,
      permission: permissionId,
      tenantId,
    });
    if (!actorCanExecute.allowed) {
      throw new RbacError(
        'privilege_escalation_denied',
        `Manager cannot grant permission '${permissionId}' because they do not personally possess it`,
        403,
      );
    }
  }

  // 3. Verify permission exists in catalog
  const permRes: any = await tx.execute(sql`
    SELECT "id" FROM "permissions" WHERE "id" = ${permissionId}
  `);
  if ((permRes.rows || permRes).length === 0) {
    throw new RbacError('permission_not_found', `Permission '${permissionId}' not found`, 404);
  }

  // 4. Verify role template exists in tenant
  const roleRes: any = await tx.execute(sql`
    SELECT "id" FROM "role_templates" WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${roleTemplateId}::uuid
  `);
  if ((roleRes.rows || roleRes).length === 0) {
    throw new RbacError('role_template_not_found', 'Role template not found', 404);
  }

  // 5. Insert grant (idempotent ON CONFLICT DO NOTHING)
  await tx.execute(sql`
    INSERT INTO "role_permissions" ("tenant_id", "role_template_id", "permission_id", "granted_by")
    VALUES (${tenantId}::uuid, ${roleTemplateId}::uuid, ${permissionId}, ${actorPrincipal.userId}::uuid)
    ON CONFLICT ("tenant_id", "role_template_id", "permission_id") DO NOTHING
  `);

  await tx.execute(sql`
    INSERT INTO "role_audit_logs" ("tenant_id", "action", "actor_id", "target_id", "details")
    VALUES (
      ${tenantId}::uuid,
      'permission_granted',
      ${actorPrincipal.userId}::uuid,
      ${roleTemplateId}::uuid,
      ${JSON.stringify({ permissionId })}
    )
  `);
}

export async function revokeRolePermission(
  tx: any,
  params: GrantRolePermissionParams,
): Promise<void> {
  const { actorPrincipal, tenantId, roleTemplateId, permissionId } = params;

  await assertAuthorized(tx, {
    principal: actorPrincipal,
    permission: 'roles.manage',
    tenantId,
  });

  await tx.execute(sql`
    DELETE FROM "role_permissions"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "role_template_id" = ${roleTemplateId}::uuid
      AND "permission_id" = ${permissionId}
  `);

  await tx.execute(sql`
    INSERT INTO "role_audit_logs" ("tenant_id", "action", "actor_id", "target_id", "details")
    VALUES (
      ${tenantId}::uuid,
      'permission_revoked',
      ${actorPrincipal.userId}::uuid,
      ${roleTemplateId}::uuid,
      ${JSON.stringify({ permissionId })}
    )
  `);
}

// ─────────────────────────────────────────────────────────────────────────────
// STAFF ROLE ASSIGNMENT & LIFECYCLE (SP-18)
// ─────────────────────────────────────────────────────────────────────────────

export interface AssignStaffRoleParams {
  actorPrincipal: StaffPrincipal;
  tenantId: string;
  targetStaffUserId: string;
  roleTemplateId: string;
  outletId?: string | null;
}

export async function assignStaffRole(tx: any, params: AssignStaffRoleParams): Promise<any> {
  const { actorPrincipal, tenantId, targetStaffUserId, roleTemplateId, outletId } = params;

  // 1. Must have 'staff.manage' permission
  await assertAuthorized(tx, {
    principal: actorPrincipal,
    permission: 'staff.manage',
    tenantId,
    outletId: outletId || undefined,
  });

  // 2. Least-Privilege Rule: Self-grant strictly denied
  if (actorPrincipal.userId === targetStaffUserId) {
    throw new RbacError('self_grant_denied', 'Staff member cannot assign roles to themselves', 403);
  }

  // 3. Verify target staff member exists within the SAME tenant (Cross-tenant assignment denied)
  const targetUserRes: any = await tx.execute(sql`
    SELECT "id", "is_active" FROM "staff_users"
    WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${targetStaffUserId}::uuid
  `);
  const targetUserRows = targetUserRes.rows || targetUserRes;
  if (!targetUserRows || targetUserRows.length === 0) {
    throw new RbacError('staff_user_not_found', 'Target staff user not found in tenant', 404);
  }

  // 4. Verify role template exists, belongs to tenant, and is ENABLED
  const roleRes: any = await tx.execute(sql`
    SELECT "id", "role_name", "role_type", "is_enabled"
    FROM "role_templates"
    WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${roleTemplateId}::uuid
  `);
  const roleRows = roleRes.rows || roleRes;
  if (!roleRows || roleRows.length === 0) {
    throw new RbacError('role_template_not_found', 'Role template not found', 404);
  }
  const roleTemplate = roleRows[0];
  if (!roleTemplate.is_enabled) {
    throw new RbacError(
      'cannot_assign_disabled_role',
      'Cannot assign a disabled role template to staff',
      400,
    );
  }

  // Business Owner Protection Invariant (Phase 2B.1 Hardening):
  // Ordinary role assignments cannot grant or simulate Business Owner root authority.
  const normRoleName = roleTemplate.role_name.trim().toLowerCase();
  if (
    roleTemplate.role_type === 'business_owner' ||
    normRoleName === 'business owner' ||
    normRoleName === 'businessowner'
  ) {
    throw new RbacError(
      'business_owner_assignment_forbidden',
      'Business Owner authority cannot be granted through ordinary role assignment',
      403,
    );
  }

  // 5. Verify outlet exists and belongs to the SAME tenant if outletId is provided
  if (outletId) {
    const outletRes: any = await tx.execute(sql`
      SELECT "id" FROM "outlets" WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${outletId}::uuid
    `);
    if ((outletRes.rows || outletRes).length === 0) {
      throw new RbacError('outlet_not_found', 'Target outlet not found in tenant', 404);
    }
  }

  // 6. Least-Privilege Delegation Invariant:
  // If the actor is not Business Owner:
  // (a) Actor must personally possess all permissions configured on this role template
  // (b) Actor cannot assign roles for an outlet they are not assigned to
  const actorUserRes: any = await tx.execute(sql`
    SELECT "role" FROM "staff_users" WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${actorPrincipal.userId}::uuid
  `);
  const actorRole = (actorUserRes.rows || actorUserRes)[0]?.role;

  if (actorRole !== 'BusinessOwner') {
    // Check spatial delegation: actor must be assigned to this outlet
    if (outletId) {
      const actorOutletRes: any = await tx.execute(sql`
        SELECT 1 FROM "staff_outlet_assignments"
        WHERE "tenant_id" = ${tenantId}::uuid
          AND "staff_user_id" = ${actorPrincipal.userId}::uuid
          AND "outlet_id" = ${outletId}::uuid
      `);
      if ((actorOutletRes.rows || actorOutletRes).length === 0) {
        throw new RbacError(
          'outlet_scope_denied',
          'Manager cannot assign roles outside their assigned outlet scope',
          403,
        );
      }
    } else {
      // Tenant-wide role assignment requires Business Owner
      throw new RbacError(
        'outlet_scope_denied',
        'Only Business Owner can grant tenant-wide role assignments',
        403,
      );
    }

    // Check capability delegation: fetch permissions granted to this role template
    const rolePermsRes: any = await tx.execute(sql`
      SELECT "permission_id" FROM "role_permissions"
      WHERE "tenant_id" = ${tenantId}::uuid AND "role_template_id" = ${roleTemplateId}::uuid
    `);
    const rolePerms = (rolePermsRes.rows || rolePermsRes).map((r: any) => r.permission_id);

    for (const permId of rolePerms) {
      const actorDecision = await authorize(tx, {
        principal: actorPrincipal,
        permission: permId,
        tenantId,
        outletId: outletId || undefined,
      });
      if (!actorDecision.allowed) {
        throw new RbacError(
          'privilege_escalation_denied',
          `Manager cannot grant role '${roleTemplate.role_name}' because it contains permission '${permId}' which the manager does not possess`,
          403,
        );
      }
    }
  }

  // 7. Sync staff_outlet_assignments to guarantee outlet access coherence
  if (outletId) {
    await tx.execute(sql`
      INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id")
      VALUES (${tenantId}::uuid, ${targetStaffUserId}::uuid, ${outletId}::uuid)
      ON CONFLICT ("tenant_id", "staff_user_id", "outlet_id") DO NOTHING
    `);
  }

  // 8. Insert new active assignment in staff_role_assignments
  const assignRes: any = await tx.execute(sql`
    INSERT INTO "staff_role_assignments" (
      "tenant_id", "staff_user_id", "role_template_id", "outlet_id", "assigned_by", "status"
    ) VALUES (
      ${tenantId}::uuid,
      ${targetStaffUserId}::uuid,
      ${roleTemplateId}::uuid,
      ${outletId ? sql`${outletId}::uuid` : sql`NULL`},
      ${actorPrincipal.userId}::uuid,
      'active'
    )
    RETURNING "id", "tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status", "assigned_at"
  `);

  const assignment = (assignRes.rows || assignRes)[0];

  // 9. Immutable audit log
  await tx.execute(sql`
    INSERT INTO "role_audit_logs" ("tenant_id", "outlet_id", "action", "actor_id", "target_id", "details")
    VALUES (
      ${tenantId}::uuid,
      ${outletId ? sql`${outletId}::uuid` : sql`NULL`},
      'staff_role_assigned',
      ${actorPrincipal.userId}::uuid,
      ${assignment.id}::uuid,
      ${JSON.stringify({
    targetStaffUserId,
    roleTemplateId,
    roleName: roleTemplate.role_name,
    outletId: outletId || null,
  })}
    )
  `);

  return assignment;
}

export interface RevokeStaffRoleParams {
  actorPrincipal: StaffPrincipal;
  tenantId: string;
  assignmentId: string;
}

export async function revokeStaffRole(tx: any, params: RevokeStaffRoleParams): Promise<any> {
  const { actorPrincipal, tenantId, assignmentId } = params;

  // 1. Fetch assignment to inspect its outlet scope
  const findRes: any = await tx.execute(sql`
    SELECT "id", "staff_user_id", "role_template_id", "outlet_id", "status"
    FROM "staff_role_assignments"
    WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${assignmentId}::uuid
  `);
  const findRows = findRes.rows || findRes;
  if (!findRows || findRows.length === 0) {
    throw new RbacError('assignment_not_found', 'Staff role assignment not found', 404);
  }
  const assignment = findRows[0];
  if (assignment.status === 'revoked') {
    return assignment; // Idempotent revocation
  }

  // 2. Authorize actor has 'staff.manage' permission in that outlet scope
  await assertAuthorized(tx, {
    principal: actorPrincipal,
    permission: 'staff.manage',
    tenantId,
    outletId: assignment.outlet_id || undefined,
  });

  // 3. Mark revoked in database — DO NOT DELETE (Historical preservation invariant)
  const res: any = await tx.execute(sql`
    UPDATE "staff_role_assignments"
    SET 
      "status" = 'revoked',
      "revoked_at" = now(),
      "revoked_by" = ${actorPrincipal.userId}::uuid
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "id" = ${assignmentId}::uuid
    RETURNING "id", "tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status", "revoked_at", "revoked_by"
  `);

  const revokedAssignment = (res.rows || res)[0];

  // 4. Audit log
  await tx.execute(sql`
    INSERT INTO "role_audit_logs" ("tenant_id", "outlet_id", "action", "actor_id", "target_id", "details")
    VALUES (
      ${tenantId}::uuid,
      ${assignment.outlet_id ? sql`${assignment.outlet_id}::uuid` : sql`NULL`},
      'staff_role_revoked',
      ${actorPrincipal.userId}::uuid,
      ${assignmentId}::uuid,
      ${JSON.stringify({
    targetStaffUserId: assignment.staff_user_id,
    roleTemplateId: assignment.role_template_id,
  })}
    )
  `);

  return revokedAssignment;
}

export async function listRoleTemplates(
  tx: any,
  tenantId: string,
  options?: { includeDisabled?: boolean },
): Promise<any[]> {
  const includeDisabled = options?.includeDisabled ?? false;

  const res: any = await tx.execute(sql`
    SELECT "id", "tenant_id", "role_name", "description", "role_type", "is_system_template", "is_enabled", "created_at", "updated_at"
    FROM "role_templates"
    WHERE "tenant_id" = ${tenantId}::uuid
      ${includeDisabled ? sql`` : sql`AND "is_enabled" = true`}
    ORDER BY "role_name" ASC
  `);

  return res.rows || res;
}

export async function getRoleTemplateWithPermissions(
  tx: any,
  tenantId: string,
  roleTemplateId: string,
): Promise<any> {
  const roleRes: any = await tx.execute(sql`
    SELECT "id", "tenant_id", "role_name", "description", "role_type", "is_system_template", "is_enabled", "created_at", "updated_at"
    FROM "role_templates"
    WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${roleTemplateId}::uuid
  `);
  const roleRows = roleRes.rows || roleRes;
  if (!roleRows || roleRows.length === 0) {
    throw new RbacError('role_template_not_found', 'Role template not found', 404);
  }
  const role = roleRows[0];

  const permRes: any = await tx.execute(sql`
    SELECT p."id", p."name", p."category", p."description"
    FROM "role_permissions" rp
    JOIN "permissions" p ON p."id" = rp."permission_id"
    WHERE rp."tenant_id" = ${tenantId}::uuid
      AND rp."role_template_id" = ${roleTemplateId}::uuid
    ORDER BY p."category", p."id" ASC
  `);

  role.permissions = permRes.rows || permRes;
  return role;
}

export async function listStaffRoleAssignments(
  tx: any,
  tenantId: string,
  options?: { staffUserId?: string; outletId?: string; status?: string },
): Promise<any[]> {
  const { staffUserId, outletId, status } = options || {};

  const res: any = await tx.execute(sql`
    SELECT 
      sra."id",
      sra."tenant_id",
      sra."staff_user_id",
      sra."role_template_id",
      rt."role_name",
      rt."is_enabled" as role_is_enabled,
      sra."outlet_id",
      o."name" as outlet_name,
      sra."assigned_by",
      sra."assigned_at",
      sra."revoked_at",
      sra."revoked_by",
      sra."status"
    FROM "staff_role_assignments" sra
    JOIN "role_templates" rt 
      ON rt."tenant_id" = sra."tenant_id" 
     AND rt."id" = sra."role_template_id"
    LEFT JOIN "outlets" o 
      ON o."tenant_id" = sra."tenant_id" 
     AND o."id" = sra."outlet_id"
    WHERE sra."tenant_id" = ${tenantId}::uuid
      ${staffUserId ? sql`AND sra."staff_user_id" = ${staffUserId}::uuid` : sql``}
      ${outletId ? sql`AND sra."outlet_id" = ${outletId}::uuid` : sql``}
      ${status ? sql`AND sra."status" = ${status}` : sql``}
    ORDER BY sra."assigned_at" DESC
  `);

  return res.rows || res;
}
