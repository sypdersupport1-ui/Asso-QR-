import { sql } from 'drizzle-orm';
import crypto from 'node:crypto';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { PgliteDatabase } from 'drizzle-orm/pglite';

/**
 * ASSO QR ORDER — Fastify Database Access & Tenant Context Foundation
 *
 * ARCHITECTURAL BOUNDARIES & TRUST MODEL:
 * 1. The client (browser/mobile) is untrusted.
 * 2. Fastify (services/api) is the authoritative business backend.
 * 3. Fastify authenticates staff principals (via verified JWT claims) and customer QR tokens
 *    (via exact database lookup).
 * 4. All queries accessing tenant-owned tables MUST execute within a transaction that
 *    first invokes:
 *      SELECT set_config('app.current_tenant_id', $1, true);
 *    or for anonymous QR bootstrap lookup:
 *      SELECT set_config('app.current_qr_token', $1, true);
 * 5. Parameterized SQL prevents SQL injection.
 * 6. The 3rd parameter `true` (is_local) ensures automatic cleanup on transaction COMMIT or ROLLBACK.
 * 7. Row-Level Security (RLS) is an in-depth defensive safeguard that fails closed if the application
 *    fails to set a tenant context or attempts cross-tenant access. RLS does NOT replace application
 *    authentication, authorization, or secret management.
 */

export interface DynamicRoleAssignment {
  roleTemplateId: string;
  roleName: string;
  roleType: string;
  isSystemTemplate: boolean;
  outletId: string | null;
}

export interface StaffPrincipal {
  userId: string;
  tenantId: string;
  role: string;
  name: string;
  email: string;
  supabaseUserId?: string;
  sessionId?: string;
  roles?: string[];
  dynamicRoleAssignments?: DynamicRoleAssignment[];
}

/**
 * Loads active, non-revoked, enabled dynamic role assignments for an authenticated staff user
 * within their verified tenant.
 */
async function loadActiveDynamicRoleAssignments(
  tx: any,
  tenantId: string,
  staffUserId: string,
): Promise<{ roles: string[]; dynamicRoleAssignments: DynamicRoleAssignment[] }> {
  const regRes: any = await tx.execute(sql`SELECT to_regclass('staff_role_assignments') AS reg`);
  if (!Boolean((regRes.rows || regRes)[0]?.reg)) {
    return { roles: [], dynamicRoleAssignments: [] };
  }

  const res: any = await tx.execute(sql`
    SELECT
      sra."role_template_id",
      sra."outlet_id",
      rt."role_name",
      rt."role_type",
      rt."is_system_template"
    FROM "staff_role_assignments" sra
    INNER JOIN "role_templates" rt
      ON rt."tenant_id" = sra."tenant_id"
     AND rt."id" = sra."role_template_id"
    WHERE sra."tenant_id" = ${tenantId}::uuid
      AND sra."staff_user_id" = ${staffUserId}::uuid
      AND sra."status" = 'active'
      AND sra."revoked_at" IS NULL
      AND rt."is_enabled" = true
    ORDER BY rt."role_name" ASC
  `);

  const rows = res.rows || res;
  const dynamicRoleAssignments: DynamicRoleAssignment[] = rows.map((r: any) => ({
    roleTemplateId: r.role_template_id,
    roleName: r.role_name,
    roleType: r.role_type,
    isSystemTemplate: Boolean(r.is_system_template),
    outletId: r.outlet_id ?? null,
  }));

  // Only tenant-wide assignments (outletId === null) populate principal.roles;
  // BusinessOwner additionally requires isSystemTemplate === true.
  const roles = Array.from(
    new Set(
      dynamicRoleAssignments
        .filter((a) => {
          if (a.outletId !== null) return false;
          if (a.roleName === 'BusinessOwner' || a.roleName === 'Business Owner') {
            return a.isSystemTemplate === true;
          }
          return true;
        })
        .map((a) => a.roleName),
    ),
  );

  return { roles, dynamicRoleAssignments };
}

export interface QrBootstrapResult {
  id: string;
  tenantId: string;
  outletId: string;
  contextId: string;
}

/**
 * Union type for Drizzle database instance (NodePgDatabase or PgliteDatabase)
 */
export type AnyDrizzleDb = NodePgDatabase<any> | PgliteDatabase<any>;

export class OutletAuthorizationError extends Error {
  readonly code = 'outlet_access_denied';
  readonly statusCode = 403;

  constructor(userId?: string, outletId?: string) {
    super(
      `OutletAuthorizationError: Staff user ${userId || 'unknown'} is not assigned to outlet ${outletId || 'unknown'}`,
    );
    this.name = 'OutletAuthorizationError';
  }
}

/**
 * Executes a callback within a transaction scoped to a verified staff tenant principal.
 *
 * Invariants:
 * - The tenantId is sourced exclusively from the verified StaffPrincipal.
 * - Missing or invalid principal immediately fails closed before opening a transaction.
 * - If targetOutletId is specified, verifies that the staff member is actively assigned to that outlet.
 * - All queries inside the callback run on the same transaction connection.
 * - Automatic cleanup of `app.current_tenant_id` on transaction completion.
 */
export async function withStaffTenantTransaction<T>(
  db: AnyDrizzleDb,
  principal: StaffPrincipal,
  callback: (tx: any) => Promise<T>,
  options?: { targetOutletId?: string },
): Promise<T> {
  if (!principal || !principal.tenantId || typeof principal.tenantId !== 'string') {
    throw new Error('TenantContextError: Missing or invalid staff tenant context');
  }

  // UUID validation to prevent malformed tenant ID submission
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidRegex.test(principal.tenantId)) {
    throw new Error('TenantContextError: Malformed staff tenant UUID');
  }

  return await db.transaction(async (tx) => {
    // 1. Establish transaction-local tenant context using parameterized set_config
    await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${principal.tenantId}, true)`);

    // 2. If an outlet scope is requested, verify staff outlet assignment (SP-01A)
    if (options?.targetOutletId) {
      if (!uuidRegex.test(options.targetOutletId)) {
        throw new Error('OutletContextError: Malformed target outlet UUID');
      }

      const assignmentRes: any = await tx.execute(sql`
        SELECT 1
        FROM "staff_outlet_assignments"
        WHERE "tenant_id" = ${principal.tenantId}::uuid
          AND "staff_user_id" = ${principal.userId}::uuid
          AND "outlet_id" = ${options.targetOutletId}::uuid
        LIMIT 1
      `);
      const rows = assignmentRes.rows || assignmentRes;
      if (!rows || rows.length === 0) {
        throw new OutletAuthorizationError(principal.userId, options.targetOutletId);
      }
    }

    // 3. Execute protected business operations
    return await callback(tx);
  });
}

/**
 * Executes a callback within a transaction scoped to a verified tenant ID.
 * Useful for customer operations, webhooks, and worker tasks.
 */
export async function withTenantTransaction<T>(
  db: AnyDrizzleDb,
  tenantId: string,
  callback: (tx: any) => Promise<T>,
): Promise<T> {
  if (!tenantId || typeof tenantId !== 'string') {
    throw new Error('TenantContextError: Missing or invalid tenant context');
  }

  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidRegex.test(tenantId)) {
    throw new Error('TenantContextError: Malformed tenant UUID');
  }

  return await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`);
    return await callback(tx);
  });
}

/**
 * Executes an anonymous QR bootstrap lookup within a transaction.
 *
 * Invariants:
 * 1. Begins WITHOUT a tenant context.
 * 2. Sets transaction-local `app.current_qr_token` using the exact submitted opaque token.
 * 3. Queries ONLY the matching active, non-revoked row in `qr_contexts`.
 * 4. If not found or revoked, returns null (or throws NotFound) and rolls back.
 * 5. If found, sets verified `app.current_tenant_id` from the resolved record.
 * 6. Executes optional post-resolution callback (e.g. metadata lookup or guest session creation).
 * 7. Transaction terminates and automatically clears all transaction-local variables.
 */
export async function withQrBootstrapTransaction<T>(
  db: AnyDrizzleDb,
  opaqueToken: string,
  onResolved?: (tx: any, context: QrBootstrapResult) => Promise<T>,
): Promise<{ context: QrBootstrapResult | null; result?: T | undefined }> {
  if (!opaqueToken || typeof opaqueToken !== 'string' || opaqueToken.trim() === '') {
    return { context: null };
  }

  return await db.transaction(async (tx) => {
    const tokenHash = crypto.createHash('sha256').update(opaqueToken).digest('hex');

    // 1. Set transaction-local QR token context (legacy token & modern SHA-256 hash)
    await tx.execute(sql`SELECT set_config('app.current_qr_token', ${opaqueToken}, true)`);

    // Check if token_hash column exists on qr_contexts (added in Migration 0026)
    const hasHashColRes: any = await tx.execute(
      sql`SELECT 1 FROM pg_attribute WHERE attrelid = 'qr_contexts'::regclass AND attname = 'token_hash' AND NOT attisdropped`,
    );
    const hasHashCol = (hasHashColRes.rows || hasHashColRes).length > 0;

    let queryRes: any;
    if (hasHashCol) {
      await tx.execute(sql`SELECT set_config('app.current_qr_token_hash', ${tokenHash}, true)`);
      queryRes = await tx.execute(sql`
        SELECT "id", "tenant_id", "outlet_id", "context_id"
        FROM "qr_contexts"
        WHERE ("token" = ${opaqueToken} OR "token_hash" = ${tokenHash})
          AND "is_revoked" = false
        LIMIT 1
      `);
    } else {
      queryRes = await tx.execute(sql`
        SELECT "id", "tenant_id", "outlet_id", "context_id"
        FROM "qr_contexts"
        WHERE "token" = ${opaqueToken}
          AND "is_revoked" = false
        LIMIT 1
      `);
    }

    const rows = queryRes.rows || queryRes;
    if (!rows || rows.length === 0) {
      return { context: null };
    }

    const row = rows[0];
    const context: QrBootstrapResult = {
      id: row.id,
      tenantId: row.tenant_id,
      outletId: row.outlet_id,
      contextId: row.context_id,
    };

    // 3. Set verified tenant context within the SAME transaction
    await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${context.tenantId}, true)`);

    // 4. If a post-resolution callback is provided, execute it with trusted tenant context active
    let result: T | undefined;
    if (onResolved) {
      result = await onResolved(tx, context);
    }

    return { context, result };
  });
}

export class StaffAuthenticationError extends Error {
  readonly code: string;
  readonly statusCode = 401;
  readonly details?: Record<string, unknown> | undefined;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(`StaffAuthenticationError: [${code}] ${message}`);
    this.name = 'StaffAuthenticationError';
    this.code = code;
    this.details = details;
  }
}

export type StaffSessionActivityType = 'qualifying_user_action' | 'passive_polling';

export interface StaffAuthResolutionParams {
  supabaseUserId: string;
  providerSessionId: string;
  activityType?: StaffSessionActivityType | undefined;
  deviceInfo?: string | undefined;
  ipAddress?: string | undefined;
  currentTimestamp?: Date | undefined;
  authTime?: number | undefined;
  skipActivityUpdate?: boolean | undefined; // Deprecated: preserved for backwards compatibility; only activityType === 'qualifying_user_action' updates
}

export interface StaffAuthSession {
  id: string;
  tenantId: string;
  staffUserId: string;
  providerSessionId: string;
  authenticatedAt: Date;
  lastActivityAt: Date;
  absoluteExpiresAt: Date;
  revokedAt: Date | null;
  revocationReason: string | null;
  deviceInfo: string | null;
  ipAddress: string | null;
}

export interface StaffAuthResolutionResult {
  principal: StaffPrincipal;
  session: StaffAuthSession;
}

const uuidValidationRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Executes a staff authentication resolution within a transaction.
 *
 * Sequence:
 * 1. Sourcing identity strictly from verified JWT claims (supabaseUserId, providerSessionId).
 * 2. Begins WITHOUT tenant context.
 * 3. Sets transaction-local `app.current_staff_auth_id` to the verified Supabase user UUID.
 * 4. Resolves the ASSO staff record (`staff_users`). Rejects if unknown, deactivated, or unverified.
 * 5. Sets verified `app.current_tenant_id` within the same transaction.
 * 6. Validates or registers the session in `staff_sessions`:
 *    - Enforces revocation check (immediate fail-closed).
 *    - Enforces 12-hour absolute lifetime (server-authoritative time).
 *    - Enforces 1-hour idle timeout (server-authoritative time).
 *    - Updates `last_activity_at` if valid ONLY when activityType === 'qualifying_user_action'.
 * 7. Transaction terminates and automatically clears all transaction-local variables.
 */
export async function withStaffAuthResolutionTransaction(
  db: AnyDrizzleDb,
  params: StaffAuthResolutionParams,
): Promise<StaffAuthResolutionResult> {
  const {
    supabaseUserId,
    providerSessionId,
    activityType,
    deviceInfo,
    ipAddress,
    currentTimestamp = new Date(),
    authTime,
  } = params;

  if (
    !supabaseUserId ||
    typeof supabaseUserId !== 'string' ||
    !uuidValidationRegex.test(supabaseUserId)
  ) {
    throw new StaffAuthenticationError(
      'malformed_supabase_user_id',
      'Invalid or malformed Supabase user UUID',
    );
  }

  if (
    !providerSessionId ||
    typeof providerSessionId !== 'string' ||
    providerSessionId.trim() === ''
  ) {
    throw new StaffAuthenticationError(
      'missing_provider_session_id',
      'Provider session ID is required',
    );
  }

  if (!uuidValidationRegex.test(providerSessionId)) {
    throw new StaffAuthenticationError(
      'invalid_provider_session_id',
      'Provider session ID must be a valid UUID',
    );
  }

  return await db.transaction(async (tx) => {
    // 1. Set transaction-local staff auth ID (tenant context remains unset)
    await tx.execute(sql`SELECT set_config('app.current_staff_auth_id', ${supabaseUserId}, true)`);

    // 2. Query staff_users for matching supabase_user_id
    const userRes: any = await tx.execute(sql`
      SELECT
        "id", "tenant_id", "email", "name", "role", "is_active",
        "supabase_user_id", "is_email_verified", "is_phone_verified", "requires_verification"
      FROM "staff_users"
      WHERE "supabase_user_id" = ${supabaseUserId}::uuid
      LIMIT 1
    `);

    const userRows = userRes.rows || userRes;
    if (!userRows || userRows.length === 0) {
      throw new StaffAuthenticationError(
        'staff_user_not_found',
        'No ASSO staff account mapped to this authenticated identity',
      );
    }

    const staffUser = userRows[0];

    // 3. Check account activation state
    if (!staffUser.is_active) {
      throw new StaffAuthenticationError(
        'staff_account_deactivated',
        'Staff account has been deactivated',
      );
    }

    // 3b. Enforce verified identifier requirement at authentication boundary
    if (
      staffUser.requires_verification ||
      (!staffUser.is_email_verified && !staffUser.is_phone_verified)
    ) {
      throw new StaffAuthenticationError(
        'staff_identifier_unverified',
        'Staff account requires a verified email or phone identifier before authentication',
        {
          requires_verification: Boolean(staffUser.requires_verification),
          is_email_verified: Boolean(staffUser.is_email_verified),
          is_phone_verified: Boolean(staffUser.is_phone_verified),
        },
      );
    }

    const tenantId = staffUser.tenant_id;
    const staffUserId = staffUser.id;

    // 4. Set verified tenant context within the SAME transaction
    await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`);

    // 5. Query staff_sessions for matching provider_session_id
    const sessionRes: any = await tx.execute(sql`
      SELECT
        "id", "tenant_id", "staff_user_id", "provider_session_id",
        "authenticated_at", "last_activity_at", "absolute_expires_at",
        "revoked_at", "revocation_reason", "device_info", "ip_address"
      FROM "staff_sessions"
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "staff_user_id" = ${staffUserId}::uuid
        AND "provider_session_id" = ${providerSessionId}
      LIMIT 1
    `);

    const sessionRows = sessionRes.rows || sessionRes;
    let sessionRecord: StaffAuthSession;

    if (sessionRows && sessionRows.length > 0) {
      const row = sessionRows[0];
      sessionRecord = {
        id: row.id,
        tenantId: row.tenant_id,
        staffUserId: row.staff_user_id,
        providerSessionId: row.provider_session_id,
        authenticatedAt: new Date(row.authenticated_at),
        lastActivityAt: new Date(row.last_activity_at),
        absoluteExpiresAt: new Date(row.absolute_expires_at),
        revokedAt: row.revoked_at ? new Date(row.revoked_at) : null,
        revocationReason: row.revocation_reason,
        deviceInfo: row.device_info,
        ipAddress: row.ip_address,
      };

      // 6. Enforce Revocation Check
      if (sessionRecord.revokedAt !== null) {
        throw new StaffAuthenticationError(
          'staff_session_revoked',
          `Staff session has been revoked (${sessionRecord.revocationReason || 'revoked'})`,
          {
            reason: sessionRecord.revocationReason,
            revoked_at: sessionRecord.revokedAt.toISOString(),
          },
        );
      }

      // 7. Enforce Absolute Lifetime (12 hours)
      if (currentTimestamp.getTime() >= sessionRecord.absoluteExpiresAt.getTime()) {
        await tx.execute(sql`
          UPDATE "staff_sessions"
          SET "revoked_at" = ${currentTimestamp.toISOString()}::timestamptz,
              "revocation_reason" = 'absolute_lifetime_expired'
          WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${sessionRecord.id}::uuid
        `);
        throw new StaffAuthenticationError(
          'staff_session_expired',
          'Staff session has exceeded the maximum 12-hour absolute lifetime',
          { absolute_expires_at: sessionRecord.absoluteExpiresAt.toISOString() },
        );
      }

      // 8. Enforce Idle Timeout (1 hour = 3600 seconds)
      const idleElapsedMs = currentTimestamp.getTime() - sessionRecord.lastActivityAt.getTime();
      const IDLE_TIMEOUT_MS = 60 * 60 * 1000;
      if (idleElapsedMs > IDLE_TIMEOUT_MS) {
        await tx.execute(sql`
          UPDATE "staff_sessions"
          SET "revoked_at" = ${currentTimestamp.toISOString()}::timestamptz,
              "revocation_reason" = 'idle_timeout_expired'
          WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${sessionRecord.id}::uuid
        `);
        throw new StaffAuthenticationError(
          'staff_session_idle_timeout',
          'Staff session has expired due to 1-hour idle timeout',
          { last_activity_at: sessionRecord.lastActivityAt.toISOString() },
        );
      }

      // 9. Update last qualifying activity time (fail-safe: ONLY qualifying_user_action updates)
      const isQualifyingActivity = activityType === 'qualifying_user_action';
      if (isQualifyingActivity) {
        await tx.execute(sql`
          UPDATE "staff_sessions"
          SET "last_activity_at" = ${currentTimestamp.toISOString()}::timestamptz
          WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${sessionRecord.id}::uuid
        `);
        sessionRecord.lastActivityAt = currentTimestamp;
      }
    } else {
      // First presentation of this provider session -> register it in ASSO DB
      const authenticatedAt = authTime ? new Date(authTime * 1000) : currentTimestamp;
      const absoluteExpiresAt = new Date(authenticatedAt.getTime() + 12 * 60 * 60 * 1000);

      if (currentTimestamp.getTime() >= absoluteExpiresAt.getTime()) {
        throw new StaffAuthenticationError(
          'staff_session_expired',
          'Staff session login time exceeds the 12-hour absolute lifetime',
          { absolute_expires_at: absoluteExpiresAt.toISOString() },
        );
      }

      const insertRes: any = await tx.execute(sql`
        INSERT INTO "staff_sessions" (
          "tenant_id",
          "staff_user_id",
          "provider_session_id",
          "authenticated_at",
          "last_activity_at",
          "absolute_expires_at",
          "device_info",
          "ip_address"
        ) VALUES (
          ${tenantId}::uuid,
          ${staffUserId}::uuid,
          ${providerSessionId},
          ${authenticatedAt.toISOString()}::timestamptz,
          ${currentTimestamp.toISOString()}::timestamptz,
          ${absoluteExpiresAt.toISOString()}::timestamptz,
          ${deviceInfo || null},
          ${ipAddress || null}
        )
        RETURNING "id"
      `);

      const insertedRows = insertRes.rows || insertRes;
      const newSessionId = insertedRows[0].id;

      sessionRecord = {
        id: newSessionId,
        tenantId,
        staffUserId,
        providerSessionId,
        authenticatedAt,
        lastActivityAt: currentTimestamp,
        absoluteExpiresAt,
        revokedAt: null,
        revocationReason: null,
        deviceInfo: deviceInfo || null,
        ipAddress: ipAddress || null,
      };
    }

    const { roles, dynamicRoleAssignments } = await loadActiveDynamicRoleAssignments(
      tx,
      staffUser.tenant_id,
      staffUser.id,
    );

    const principal: StaffPrincipal = {
      userId: staffUser.id,
      tenantId: staffUser.tenant_id,
      role: staffUser.role,
      name: staffUser.name,
      email: staffUser.email,
      supabaseUserId: staffUser.supabase_user_id,
      sessionId: sessionRecord.id,
      roles,
      dynamicRoleAssignments,
    };

    return { principal, session: sessionRecord };
  });
}

export interface StaffCookieAuthResolutionParams {
  rawSessionToken: string;
  activityType?: StaffSessionActivityType | undefined;
  currentTimestamp?: Date | undefined;
}

export interface StaffBootstrapProfile {
  staff_user: {
    id: string;
    tenant_id: string;
    name: string;
    email: string;
    phone: string | null;
    role: string;
    is_active: boolean;
  };
  session: {
    id: string;
    authenticated_at: string;
    last_activity_at: string;
    idle_expires_at: string;
    absolute_expires_at: string;
  };
  assigned_outlets: Array<{
    id: string;
    name: string;
    timezone: string;
    is_active: boolean;
  }>;
  role_assignments: Array<{
    role_template_id: string;
    role_name: string;
    outlet_id: string | null;
  }>;
  permissions: Array<{
    permission_id: string;
    outlet_ids: string[];
    tenant_wide: boolean;
  }>;
}

/**
 * Persists the SHA-256 hash of a newly issued opaque cookie session token
 * onto an existing, active staff_sessions row (Migration 0028 / P0-03 Option A).
 */
export async function attachStaffSessionCookieTokenTransaction(
  db: AnyDrizzleDb,
  tenantId: string,
  sessionId: string,
  tokenHash: string,
): Promise<boolean> {
  if (!uuidValidationRegex.test(tenantId) || !uuidValidationRegex.test(sessionId)) {
    throw new StaffAuthenticationError('invalid_identifier', 'Malformed tenant or session UUID');
  }
  if (!/^[0-9a-f]{64}$/.test(tokenHash)) {
    throw new StaffAuthenticationError('invalid_session_token_hash', 'Session token hash must be 64-char lowercase SHA-256 hex');
  }

  return await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`);
    const res: any = await tx.execute(sql`
      UPDATE "staff_sessions"
      SET "session_token_hash" = ${tokenHash}
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "id" = ${sessionId}::uuid
        AND "revoked_at" IS NULL
        AND "absolute_expires_at" > statement_timestamp()
      RETURNING "id"
    `);
    const rows = res.rows || res;
    return Boolean(rows && rows.length > 0);
  });
}

/**
 * Resolves an opaque HttpOnly staff session cookie via anonymous hash lookup RLS policy
 * (Migration 0028 / P0-03 Option A), then binds app.current_tenant_id transaction-locally.
 *
 * Security invariants:
 * - Raw cookie token is SHA-256 hashed before touching the DB.
 * - Step 1 executes with app.current_tenant_id unset and app.current_staff_session_token_hash set.
 * - Rejects unknown, revoked, idle-expired (>1h), and absolute-expired (>12h) sessions.
 * - Step 2 binds verified tenant context; Step 3 validates active & verified staff_users row.
 * - last_activity_at updates ONLY for qualifying_user_action (passive_polling never extends idle timeout).
 */
export async function withStaffCookieAuthResolutionTransaction(
  db: AnyDrizzleDb,
  params: StaffCookieAuthResolutionParams,
): Promise<StaffAuthResolutionResult> {
  const { rawSessionToken, activityType, currentTimestamp } = params;

  if (!rawSessionToken || typeof rawSessionToken !== 'string' || rawSessionToken.trim() === '') {
    throw new StaffAuthenticationError(
      'staff_session_invalid',
      'Missing or malformed staff session cookie',
    );
  }

  const tokenHash = crypto.createHash('sha256').update(rawSessionToken.trim()).digest('hex');

  return await db.transaction(async (tx) => {
    // 1. Anonymous lookup by exact SHA-256 hash (tenant context intentionally unset)
    await tx.execute(
      sql`SELECT set_config('app.current_staff_session_token_hash', ${tokenHash}, true)`,
    );

    const sessionRes: any = await tx.execute(sql`
      SELECT
        "id", "tenant_id", "staff_user_id", "provider_session_id",
        "authenticated_at", "last_activity_at", "absolute_expires_at",
        "revoked_at", "revocation_reason", "device_info", "ip_address",
        statement_timestamp() AS "db_now"
      FROM "staff_sessions"
      WHERE "session_token_hash" = ${tokenHash}
      LIMIT 1
    `);

    const sessionRows = sessionRes.rows || sessionRes;
    if (!sessionRows || sessionRows.length === 0) {
      throw new StaffAuthenticationError(
        'staff_session_unauthorized',
        'Invalid, expired, or revoked staff session',
      );
    }

    const row = sessionRows[0];
    const effectiveNow = currentTimestamp ?? new Date(row.db_now);

    // 2. Bind verified tenant context transaction-locally within the SAME transaction
    await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${row.tenant_id}, true)`);

    const sessionRecord: StaffAuthSession = {
      id: row.id,
      tenantId: row.tenant_id,
      staffUserId: row.staff_user_id,
      providerSessionId: row.provider_session_id,
      authenticatedAt: new Date(row.authenticated_at),
      lastActivityAt: new Date(row.last_activity_at),
      absoluteExpiresAt: new Date(row.absolute_expires_at),
      revokedAt: row.revoked_at ? new Date(row.revoked_at) : null,
      revocationReason: row.revocation_reason,
      deviceInfo: row.device_info,
      ipAddress: row.ip_address,
    };

    // 3. Enforce revocation, 12-hour absolute lifetime, and 1-hour idle timeout
    if (sessionRecord.revokedAt !== null) {
      throw new StaffAuthenticationError(
        'staff_session_revoked',
        `Staff session has been revoked (${sessionRecord.revocationReason || 'revoked'})`,
        {
          reason: sessionRecord.revocationReason,
          revoked_at: sessionRecord.revokedAt.toISOString(),
        },
      );
    }

    if (effectiveNow.getTime() >= sessionRecord.absoluteExpiresAt.getTime()) {
      await tx.execute(sql`
        UPDATE "staff_sessions"
        SET "revoked_at" = ${effectiveNow.toISOString()}::timestamptz,
            "revocation_reason" = 'absolute_lifetime_expired'
        WHERE "tenant_id" = ${sessionRecord.tenantId}::uuid
          AND "id" = ${sessionRecord.id}::uuid
      `);
      throw new StaffAuthenticationError(
        'staff_session_expired',
        'Staff session has exceeded the maximum 12-hour absolute lifetime',
        { absolute_expires_at: sessionRecord.absoluteExpiresAt.toISOString() },
      );
    }

    const IDLE_TIMEOUT_MS = 60 * 60 * 1000;
    if (effectiveNow.getTime() - sessionRecord.lastActivityAt.getTime() > IDLE_TIMEOUT_MS) {
      await tx.execute(sql`
        UPDATE "staff_sessions"
        SET "revoked_at" = ${effectiveNow.toISOString()}::timestamptz,
            "revocation_reason" = 'idle_timeout_expired'
        WHERE "tenant_id" = ${sessionRecord.tenantId}::uuid
          AND "id" = ${sessionRecord.id}::uuid
      `);
      throw new StaffAuthenticationError(
        'staff_session_idle_timeout',
        'Staff session has expired due to 1-hour idle timeout',
        { last_activity_at: sessionRecord.lastActivityAt.toISOString() },
      );
    }

    // 4. Verify mapped staff user under tenant isolation
    const userRes: any = await tx.execute(sql`
      SELECT
        "id", "tenant_id", "email", "name", "role", "is_active",
        "supabase_user_id", "is_email_verified", "is_phone_verified", "requires_verification"
      FROM "staff_users"
      WHERE "tenant_id" = ${sessionRecord.tenantId}::uuid
        AND "id" = ${sessionRecord.staffUserId}::uuid
      LIMIT 1
    `);

    const userRows = userRes.rows || userRes;
    if (!userRows || userRows.length === 0) {
      throw new StaffAuthenticationError(
        'staff_user_not_found',
        'Staff account associated with this session no longer exists',
      );
    }

    const staffUser = userRows[0];
    if (!staffUser.is_active) {
      throw new StaffAuthenticationError(
        'staff_account_deactivated',
        'Staff account has been deactivated',
      );
    }

    if (
      staffUser.requires_verification ||
      (!staffUser.is_email_verified && !staffUser.is_phone_verified)
    ) {
      throw new StaffAuthenticationError(
        'staff_identifier_unverified',
        'Staff account requires a verified email or phone identifier before authentication',
      );
    }

    // 5. Refresh idle clock strictly on qualifying_user_action (never on passive_polling)
    if (activityType === 'qualifying_user_action') {
      await tx.execute(sql`
        UPDATE "staff_sessions"
        SET "last_activity_at" = ${effectiveNow.toISOString()}::timestamptz
        WHERE "tenant_id" = ${sessionRecord.tenantId}::uuid
          AND "id" = ${sessionRecord.id}::uuid
      `);
      sessionRecord.lastActivityAt = effectiveNow;
    }

    const { roles, dynamicRoleAssignments } = await loadActiveDynamicRoleAssignments(
      tx,
      staffUser.tenant_id,
      staffUser.id,
    );

    const principal: StaffPrincipal = {
      userId: staffUser.id,
      tenantId: staffUser.tenant_id,
      role: staffUser.role,
      name: staffUser.name,
      email: staffUser.email,
      supabaseUserId: staffUser.supabase_user_id,
      sessionId: sessionRecord.id,
      roles,
      dynamicRoleAssignments,
    };

    return { principal, session: sessionRecord };
  });
}

/**
 * Queries server-authoritative staff profile, assigned outlets, active role assignments,
 * and effective dynamic permissions for GET /staff/v1/auth/me and POST /staff/v1/auth/session.
 */
export async function getStaffBootstrapProfileTransaction(
  db: AnyDrizzleDb,
  principal: StaffPrincipal,
  session: StaffAuthSession,
): Promise<StaffBootstrapProfile> {
  return await withStaffTenantTransaction(db, principal, async (tx) => {
    const userRes: any = await tx.execute(sql`
      SELECT "id", "tenant_id", "name", "email", "phone", "role", "is_active"
      FROM "staff_users"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "id" = ${principal.userId}::uuid
      LIMIT 1
    `);
    const userRows = userRes.rows || userRes;
    if (!userRows || userRows.length === 0) {
      throw new StaffAuthenticationError('staff_user_not_found', 'Staff account not found');
    }
    const u = userRows[0];

    const outletsRes: any = await tx.execute(sql`
      SELECT o."id", o."name", o."timezone", o."is_active"
      FROM "staff_outlet_assignments" soa
      INNER JOIN "outlets" o
        ON o."tenant_id" = soa."tenant_id"
       AND o."id" = soa."outlet_id"
      WHERE soa."tenant_id" = ${principal.tenantId}::uuid
        AND soa."staff_user_id" = ${principal.userId}::uuid
        AND o."is_active" = true
      ORDER BY o."name" ASC
    `);
    const outletsRows = outletsRes.rows || outletsRes;

    // Gracefully handle pre-SP-18 environments where RBAC tables might not be seeded
    let roleAssignments: Array<{ role_template_id: string; role_name: string; outlet_id: string | null }> = [];
    const permMap = new Map<string, { outletIds: Set<string>; tenantWide: boolean }>();

    const regRes: any = await tx.execute(sql`SELECT to_regclass('staff_role_assignments') AS reg`);
    const hasRbacTables = Boolean((regRes.rows || regRes)[0]?.reg);

    if (hasRbacTables) {
      const rolesRes: any = await tx.execute(sql`
        SELECT
          sra."role_template_id",
          rt."role_name" AS "role_name",
          sra."outlet_id"
        FROM "staff_role_assignments" sra
        INNER JOIN "role_templates" rt
          ON rt."tenant_id" = sra."tenant_id"
         AND rt."id" = sra."role_template_id"
        WHERE sra."tenant_id" = ${principal.tenantId}::uuid
          AND sra."staff_user_id" = ${principal.userId}::uuid
          AND sra."status" = 'active'
          AND rt."is_enabled" = true
        ORDER BY rt."role_name" ASC
      `);
      roleAssignments = (rolesRes.rows || rolesRes).map((r: any) => ({
        role_template_id: r.role_template_id,
        role_name: r.role_name,
        outlet_id: r.outlet_id ?? null,
      }));

      const permsRes: any = await tx.execute(sql`
        SELECT
          rp."permission_id",
          sra."outlet_id"
        FROM "staff_role_assignments" sra
        INNER JOIN "role_templates" rt
          ON rt."tenant_id" = sra."tenant_id"
         AND rt."id" = sra."role_template_id"
        INNER JOIN "role_permissions" rp
          ON rp."tenant_id" = sra."tenant_id"
         AND rp."role_template_id" = sra."role_template_id"
        WHERE sra."tenant_id" = ${principal.tenantId}::uuid
          AND sra."staff_user_id" = ${principal.userId}::uuid
          AND sra."status" = 'active'
          AND rt."is_enabled" = true
      `);
      for (const r of permsRes.rows || permsRes) {
        const entry = permMap.get(r.permission_id) ?? { outletIds: new Set<string>(), tenantWide: false };
        if (r.outlet_id === null || r.outlet_id === undefined) {
          entry.tenantWide = true;
        } else {
          entry.outletIds.add(r.outlet_id);
        }
        permMap.set(r.permission_id, entry);
      }
    }

    const idleExpiresAtMs = Math.min(
      session.lastActivityAt.getTime() + 60 * 60 * 1000,
      session.absoluteExpiresAt.getTime(),
    );

    return {
      staff_user: {
        id: u.id,
        tenant_id: u.tenant_id,
        name: u.name,
        email: u.email,
        phone: u.phone ?? null,
        role: u.role,
        is_active: Boolean(u.is_active),
      },
      session: {
        id: session.id,
        authenticated_at: session.authenticatedAt.toISOString(),
        last_activity_at: session.lastActivityAt.toISOString(),
        idle_expires_at: new Date(idleExpiresAtMs).toISOString(),
        absolute_expires_at: session.absoluteExpiresAt.toISOString(),
      },
      assigned_outlets: outletsRows.map((o: any) => ({
        id: o.id,
        name: o.name,
        timezone: o.timezone,
        is_active: Boolean(o.is_active),
      })),
      role_assignments: roleAssignments,
      permissions: Array.from(permMap.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([permissionId, scope]) => ({
          permission_id: permissionId,
          outlet_ids: Array.from(scope.outletIds).sort(),
          tenant_wide: scope.tenantWide,
        })),
    };
  });
}

/**
 * Lists active sessions for an authenticated staff member.
 */
export async function listStaffSessionsTransaction(
  db: AnyDrizzleDb,
  principal: StaffPrincipal,
): Promise<StaffAuthSession[]> {
  return await withStaffTenantTransaction(db, principal, async (tx) => {
    const res: any = await tx.execute(sql`
      SELECT
        "id", "tenant_id", "staff_user_id", "provider_session_id",
        "authenticated_at", "last_activity_at", "absolute_expires_at",
        "revoked_at", "revocation_reason", "device_info", "ip_address"
      FROM "staff_sessions"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "staff_user_id" = ${principal.userId}::uuid
      ORDER BY "authenticated_at" DESC
    `);
    const rows = res.rows || res;
    return rows.map((r: any) => ({
      id: r.id,
      tenantId: r.tenant_id,
      staffUserId: r.staff_user_id,
      providerSessionId: r.provider_session_id,
      authenticatedAt: new Date(r.authenticated_at),
      lastActivityAt: new Date(r.last_activity_at),
      absoluteExpiresAt: new Date(r.absolute_expires_at),
      revokedAt: r.revoked_at ? new Date(r.revoked_at) : null,
      revocationReason: r.revocation_reason,
      deviceInfo: r.device_info,
      ipAddress: r.ip_address,
    }));
  });
}

/**
 * Revokes an individual device session belonging to the staff member.
 */
export async function revokeStaffSessionTransaction(
  db: AnyDrizzleDb,
  principal: StaffPrincipal,
  sessionId: string,
  reason: string = 'user_logout',
): Promise<boolean> {
  return await withStaffTenantTransaction(db, principal, async (tx) => {
    const res: any = await tx.execute(sql`
      UPDATE "staff_sessions"
      SET "revoked_at" = now(),
          "revocation_reason" = ${reason}
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "staff_user_id" = ${principal.userId}::uuid
        AND "id" = ${sessionId}::uuid
        AND "revoked_at" IS NULL
    `);
    const count = res.rowCount ?? (res.rows ? res.rows.length : 0);
    return count > 0;
  });
}

/**
 * Revokes ALL active device sessions belonging to the staff member.
 */
export async function revokeAllStaffSessionsTransaction(
  db: AnyDrizzleDb,
  principal: StaffPrincipal,
  reason: string = 'logout_all_devices',
): Promise<number> {
  return await withStaffTenantTransaction(db, principal, async (tx) => {
    const res: any = await tx.execute(sql`
      UPDATE "staff_sessions"
      SET "revoked_at" = now(),
          "revocation_reason" = ${reason}
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "staff_user_id" = ${principal.userId}::uuid
        AND "revoked_at" IS NULL
    `);
    return res.rowCount ?? (res.rows ? res.rows.length : 0);
  });
}

/**
 * Deactivates a staff member and revokes all their active sessions.
 */
export async function deactivateStaffUserTransaction(
  db: AnyDrizzleDb,
  tenantId: string,
  staffUserId: string,
  reason: string = 'staff_deactivated',
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`);

    // Deactivate user
    await tx.execute(sql`
      UPDATE "staff_users"
      SET "is_active" = false
      WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${staffUserId}::uuid
    `);

    // Revoke all active sessions
    await tx.execute(sql`
      UPDATE "staff_sessions"
      SET "revoked_at" = now(),
          "revocation_reason" = ${reason}
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "staff_user_id" = ${staffUserId}::uuid
        AND "revoked_at" IS NULL
    `);
  });
}

/**
 * Activates a staff member after confirming they have at least one verified identifier.
 * Fails closed if neither email nor phone is verified or if requires_verification is true.
 */
export async function activateStaffUserTransaction(
  db: AnyDrizzleDb,
  tenantId: string,
  staffUserId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`);

    const res: any = await tx.execute(sql`
      SELECT "id", "is_email_verified", "is_phone_verified", "requires_verification"
      FROM "staff_users"
      WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${staffUserId}::uuid
      LIMIT 1
    `);
    const rows = res.rows || res;
    if (!rows || rows.length === 0) {
      throw new StaffAuthenticationError('staff_user_not_found', 'Staff account not found');
    }
    const user = rows[0];
    if (user.requires_verification || (!user.is_email_verified && !user.is_phone_verified)) {
      throw new StaffAuthenticationError(
        'staff_identifier_unverified',
        'Cannot activate staff account without a verified login identifier',
      );
    }

    await tx.execute(sql`
      UPDATE "staff_users"
      SET "is_active" = true
      WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${staffUserId}::uuid
    `);
  });
}

/**
 * Internal Security Boundary: Staff Identifier Verification Clearance
 *
 * ARCHITECTURAL CONSTRAINT:
 * 1. This function is strictly an internal, privileged persistence primitive.
 * 2. It MUST NEVER be wired to or callable from any ordinary staff route,
 *    customer route, or untrusted client self-service endpoint.
 * 3. The existence of this function does NOT itself establish or prove verification.
 *    Legitimate cryptographic or statutory proof of email or phone ownership
 *    must be performed and verified by an independent, trusted verification authority
 *    before this transaction function is invoked.
 * 4. Executes within a tenant-scoped transaction with strict UUID validation.
 */
export async function clearStaffVerificationRequirementTransaction(
  db: AnyDrizzleDb,
  tenantId: string,
  staffUserId: string,
  verifiedIdentifier: 'email' | 'phone',
): Promise<void> {
  const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!UUID_REGEX.test(tenantId) || !UUID_REGEX.test(staffUserId)) {
    throw new StaffAuthenticationError(
      'invalid_identifier',
      'Tenant ID and Staff User ID must be valid UUIDs',
    );
  }

  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`);

    const updateSql =
      verifiedIdentifier === 'email'
        ? sql`
            UPDATE "staff_users"
            SET "is_email_verified" = true,
                "requires_verification" = false
            WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${staffUserId}::uuid
          `
        : sql`
            UPDATE "staff_users"
            SET "is_phone_verified" = true,
                "requires_verification" = false
            WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${staffUserId}::uuid
          `;

    await tx.execute(updateSql);
    const checkUserRes: any = await tx.execute(sql`
      SELECT "id" FROM "staff_users"
      WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${staffUserId}::uuid
      LIMIT 1
    `);
    const rows = checkUserRes.rows || checkUserRes;
    if (!rows || rows.length === 0) {
      throw new StaffAuthenticationError('staff_user_not_found', 'Staff account not found');
    }
  });
}

export class GuestSessionAuthenticationError extends Error {
  readonly code: string;
  readonly statusCode = 401;
  readonly details?: Record<string, unknown> | undefined;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(`GuestSessionAuthenticationError: [${code}] ${message}`);
    this.name = 'GuestSessionAuthenticationError';
    this.code = code;
    this.details = details;
  }
}

export interface GuestSessionContext {
  id: string;
  tenantId: string;
  outletId: string;
  contextId: string;
  contextGeneration: number;
  contextLabel: string;
  contextType: string;
  screenId?: string | null | undefined;
  screenLabel?: string | null | undefined;
  seatNumber?: string | null | undefined;
  fulfillmentMode?: string | null | undefined;
  expiresAt: Date;
  lastActivityAt?: Date | undefined;
  absoluteExpiresAt?: Date | undefined;
}

export interface CreateGuestSessionParams {
  tenantId: string;
  outletId: string;
  contextId: string;
  contextGeneration: number;
  lifetimeSeconds?: number;
  screenId?: string | null | undefined;
  screenLabel?: string | null | undefined;
  seatNumber?: string | null | undefined;
  fulfillmentMode?: string | null | undefined;
}

export interface CreatedGuestSessionResult {
  token: string;
  session: {
    id: string;
    tenantId: string;
    outletId: string;
    contextId: string;
    contextGeneration: number;
    screenId?: string | null | undefined;
    screenLabel?: string | null | undefined;
    seatNumber?: string | null | undefined;
    fulfillmentMode?: string | null | undefined;
    tokenHash: string;
    expiresAt: Date;
    lastActivityAt?: Date | undefined;
    absoluteExpiresAt?: Date | undefined;
    createdAt: Date;
  };
  reused?: boolean;
}

/**
 * Creates an anonymous guest session bound to a physical service context.
 *
 * Invariants (DR v0.7 §7.3, SP-11, DEC-023, Migration 0027):
 * 1. Generates a cryptographically strong 256-bit CSPRNG token (64 hex characters).
 * 2. Computes and stores the SHA-256 hash in `guest_sessions.token_hash`. Plaintext token is never persisted.
 * 3. Binds immutable context generation from `service_contexts`.
 * 4. Default idle lifetime 2 hours (7,200s); clamped to maximum absolute lifetime 6 hours (21,600s).
 * 5. Executes within a transaction scoped to the verified tenant ID.
 */
export async function createGuestSessionTransaction(
  db: AnyDrizzleDb,
  params: CreateGuestSessionParams,
): Promise<CreatedGuestSessionResult> {
  const {
    tenantId,
    outletId,
    contextId,
    contextGeneration,
    lifetimeSeconds,
    screenId = null,
    screenLabel = null,
    seatNumber = null,
    fulfillmentMode = null,
  } = params;
  const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if (!UUID_REGEX.test(tenantId) || !UUID_REGEX.test(outletId) || !UUID_REGEX.test(contextId)) {
    throw new Error('GuestSessionError: tenantId, outletId, and contextId must be valid UUIDs');
  }
  if (screenId && !UUID_REGEX.test(screenId)) {
    throw new Error('GuestSessionError: screenId must be a valid UUID');
  }

  // 256-bit CSPRNG token (64 hex characters)
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');

  // Enforce 2h idle / 6h max absolute lifetime (DEC-023, SP-11)
  const defaultLifetimeSec = 2 * 60 * 60; // 2 hours
  const maxLifetimeSec = 6 * 60 * 60; // 6 hours
  const effectiveLifetimeSec = Math.min(
    lifetimeSeconds && lifetimeSeconds > 0 ? lifetimeSeconds : defaultLifetimeSec,
    maxLifetimeSec,
  );

  return await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`);

    // Check if migration 0027 / 0031 extended columns exist
    const hasColRes: any = await tx.execute(
      sql`SELECT attname FROM pg_attribute WHERE attrelid = 'guest_sessions'::regclass AND attname IN ('absolute_expires_at', 'screen_id') AND NOT attisdropped`,
    );
    const colNames = new Set((hasColRes.rows || hasColRes).map((r: any) => r.attname));
    const hasExtendedCols = colNames.has('absolute_expires_at');
    const hasCinemaCols = colNames.has('screen_id');

    let insertRes: any;
    if (hasExtendedCols && hasCinemaCols) {
      insertRes = await tx.execute(sql`
        WITH init_ts AS (
          SELECT statement_timestamp() AS now_ts
        )
        INSERT INTO "guest_sessions" (
          "id", "tenant_id", "outlet_id", "context_id", "context_generation",
          "screen_id", "screen_label", "seat_number", "fulfillment_mode",
          "token_hash", "expires_at", "last_activity_at", "absolute_expires_at", "created_at"
        )
        SELECT
          gen_random_uuid(),
          ${tenantId}::uuid,
          ${outletId}::uuid,
          ${contextId}::uuid,
          ${contextGeneration},
          ${screenId ? sql`${screenId}::uuid` : null},
          ${screenLabel},
          ${seatNumber},
          ${fulfillmentMode},
          ${tokenHash},
          init_ts.now_ts + (${effectiveLifetimeSec} || ' seconds')::interval,
          init_ts.now_ts,
          init_ts.now_ts + INTERVAL '6 hours',
          init_ts.now_ts
        FROM init_ts
        RETURNING "id", "created_at", "expires_at", "last_activity_at", "absolute_expires_at"
      `);
    } else if (hasExtendedCols) {
      insertRes = await tx.execute(sql`
        WITH init_ts AS (
          SELECT statement_timestamp() AS now_ts
        )
        INSERT INTO "guest_sessions" (
          "id", "tenant_id", "outlet_id", "context_id", "context_generation", "token_hash", "expires_at", "last_activity_at", "absolute_expires_at", "created_at"
        )
        SELECT
          gen_random_uuid(),
          ${tenantId}::uuid,
          ${outletId}::uuid,
          ${contextId}::uuid,
          ${contextGeneration},
          ${tokenHash},
          init_ts.now_ts + (${effectiveLifetimeSec} || ' seconds')::interval,
          init_ts.now_ts,
          init_ts.now_ts + INTERVAL '6 hours',
          init_ts.now_ts
        FROM init_ts
        RETURNING "id", "created_at", "expires_at", "last_activity_at", "absolute_expires_at"
      `);
    } else {
      insertRes = await tx.execute(sql`
        INSERT INTO "guest_sessions" (
          "id", "tenant_id", "outlet_id", "context_id", "context_generation", "token_hash", "expires_at", "created_at"
        ) VALUES (
          gen_random_uuid(),
          ${tenantId}::uuid,
          ${outletId}::uuid,
          ${contextId}::uuid,
          ${contextGeneration},
          ${tokenHash},
          NOW() + (${effectiveLifetimeSec} || ' seconds')::interval,
          NOW()
        )
        RETURNING "id", "created_at", "expires_at"
      `);
    }

    const rows = insertRes.rows || insertRes;
    const inserted = rows[0];

    return {
      token: rawToken,
      session: {
        id: inserted.id,
        tenantId,
        outletId,
        contextId,
        contextGeneration,
        screenId: hasCinemaCols ? screenId : null,
        screenLabel: hasCinemaCols ? screenLabel : null,
        seatNumber: hasCinemaCols ? seatNumber : null,
        fulfillmentMode: hasCinemaCols ? fulfillmentMode : null,
        tokenHash,
        expiresAt: new Date(inserted.expires_at),
        lastActivityAt: inserted.last_activity_at ? new Date(inserted.last_activity_at) : undefined,
        absoluteExpiresAt: inserted.absolute_expires_at ? new Date(inserted.absolute_expires_at) : undefined,
        createdAt: new Date(inserted.created_at),
      },
      reused: false,
    };
  });
}

/**
 * Reuses an existing valid guest session if candidateToken is provided and matches context/generation,
 * or safely creates a new one otherwise (DR v0.7 §7.3, Q-SP11A).
 */
export async function reuseOrCreateGuestSessionTransaction(
  db: AnyDrizzleDb,
  params: CreateGuestSessionParams,
  candidateToken?: string,
): Promise<CreatedGuestSessionResult> {
  const {
    contextId,
    contextGeneration,
    screenId = null,
    seatNumber = null,
    fulfillmentMode = null,
  } = params;

  if (candidateToken && typeof candidateToken === 'string' && candidateToken.trim().length > 0) {
    const trimmedToken = candidateToken.trim();
    const tokenHash = crypto.createHash('sha256').update(trimmedToken).digest('hex');

    const reuseOutcome = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.current_guest_session_token_hash', ${tokenHash}, true)`);

      const hasCinemaColRes: any = await tx.execute(
        sql`SELECT 1 FROM pg_attribute WHERE attrelid = 'guest_sessions'::regclass AND attname = 'screen_id' AND NOT attisdropped`,
      );
      const hasCinemaCols = (hasCinemaColRes.rows || hasCinemaColRes).length > 0;

      const sessionRes: any = hasCinemaCols
        ? await tx.execute(sql`
            SELECT 
              "id",
              "tenant_id",
              "outlet_id",
              "context_id",
              "context_generation",
              "screen_id",
              "screen_label",
              "seat_number",
              "fulfillment_mode",
              "token_hash",
              "expires_at",
              "created_at",
              clock_timestamp() AS "db_now"
            FROM "guest_sessions"
            WHERE "token_hash" = ${tokenHash}
              AND "context_id" = ${contextId}::uuid
              AND "context_generation" = ${contextGeneration}
              AND ("screen_id" IS NOT DISTINCT FROM ${screenId ? sql`${screenId}::uuid` : null})
              AND ("seat_number" IS NOT DISTINCT FROM ${seatNumber})
              AND ("fulfillment_mode" IS NOT DISTINCT FROM ${fulfillmentMode})
            LIMIT 1
          `)
        : await tx.execute(sql`
            SELECT 
              "id",
              "tenant_id",
              "outlet_id",
              "context_id",
              "context_generation",
              "token_hash",
              "expires_at",
              "created_at",
              clock_timestamp() AS "db_now"
            FROM "guest_sessions"
            WHERE "token_hash" = ${tokenHash}
              AND "context_id" = ${contextId}::uuid
              AND "context_generation" = ${contextGeneration}
            LIMIT 1
          `);
      const rows = sessionRes.rows || sessionRes;
      if (!rows || rows.length === 0) {
        return null;
      }

      const row = rows[0];
      const dbNow = new Date(row.db_now);
      const expiresAt = new Date(row.expires_at);

      if (expiresAt <= dbNow) {
        return null; // Expired, do not reuse
      }

      // Check column for absolute_expires_at
      const hasColRes: any = await tx.execute(
        sql`SELECT 1 FROM pg_attribute WHERE attrelid = 'guest_sessions'::regclass AND attname = 'absolute_expires_at' AND NOT attisdropped`,
      );
      const hasExtendedCols = (hasColRes.rows || hasColRes).length > 0;

      if (hasExtendedCols) {
        const extRes: any = await tx.execute(
          sql`SELECT "absolute_expires_at", "last_activity_at" FROM "guest_sessions" WHERE "id" = ${row.id}::uuid`,
        );
        const extRow = (extRes.rows || extRes)[0];
        const absExpires = extRow?.absolute_expires_at
          ? new Date(extRow.absolute_expires_at)
          : new Date(new Date(row.created_at).getTime() + 6 * 3600 * 1000);
        if (absExpires <= dbNow) {
          return null; // Absolute lifetime exceeded
        }

        // Refresh idle expiry (capped to absolute lifetime)
        await tx.execute(sql`
          WITH refresh_ts AS (
            SELECT statement_timestamp() AS now_ts
          )
          UPDATE "guest_sessions"
          SET "last_activity_at" = refresh_ts.now_ts,
              "expires_at" = LEAST(refresh_ts.now_ts + INTERVAL '2 hours', COALESCE("absolute_expires_at", "created_at" + INTERVAL '6 hours'))
          FROM refresh_ts
          WHERE "id" = ${row.id}::uuid
        `);
      } else {
        await tx.execute(sql`
          UPDATE "guest_sessions"
          SET "expires_at" = statement_timestamp() + INTERVAL '2 hours'
          WHERE "id" = ${row.id}::uuid
        `);
      }

      return {
        token: trimmedToken,
        session: {
          id: row.id,
          tenantId: row.tenant_id,
          outletId: row.outlet_id,
          contextId: row.context_id,
          contextGeneration: row.context_generation,
          screenId: row.screen_id ?? null,
          screenLabel: row.screen_label ?? null,
          seatNumber: row.seat_number ?? null,
          fulfillmentMode: row.fulfillment_mode ?? null,
          tokenHash: row.token_hash,
          expiresAt: new Date(Date.now() + 2 * 3600 * 1000),
          createdAt: new Date(row.created_at),
        },
        reused: true,
      };
    });

    if (reuseOutcome) {
      return reuseOutcome;
    }
  }

  // Fallback: create fresh guest session
  const fresh = await createGuestSessionTransaction(db, params);
  return { ...fresh, reused: false };
}

/**
 * Authenticates and validates a guest session token, executing the callback within verified tenant context.
 *
 * Invariants (DR v0.7 §7.3, SP-11, DEC-023, DEC-045, Migration 0027):
 * 1. Computes SHA-256 hash of raw incoming token.
 * 2. Checks token existence in `guest_sessions`.
 * 3. Enforces session expiry against database clock_timestamp() and absolute 6h limit.
 * 4. Enforces table turnover generational invalidation (SP-11 / DEC-045):
 *    If `service_contexts.context_generation !== guest_sessions.context_generation`, session is revoked.
 * 5. Refreshes idle activity (`last_activity_at = NOW()`, `expires_at = LEAST(NOW() + 2h, absolute_expires_at)`).
 * 6. Enforces service context active state.
 * 7. Sets transaction-local `app.current_tenant_id` within the SAME transaction.
 * 8. Executes callback with verified tenant context active.
 */
export async function withGuestSessionTransaction<T>(
  db: AnyDrizzleDb,
  rawToken: string,
  callback: (tx: any, session: GuestSessionContext) => Promise<T>,
): Promise<T> {
  if (!rawToken || typeof rawToken !== 'string' || rawToken.trim() === '') {
    throw new GuestSessionAuthenticationError(
      'guest_session_unauthorized',
      'Missing or malformed guest session token. Expected Authorization: Bearer <guest_session_token> or HttpOnly cookie.',
    );
  }

  const tokenHash = crypto.createHash('sha256').update(rawToken.trim()).digest('hex');

  return await db.transaction(async (tx) => {
    // Set transaction-local guest session token hash context (prepares for future RLS lookup policy)
    await tx.execute(sql`SELECT set_config('app.current_guest_session_token_hash', ${tokenHash}, true)`);

    // Check if migration 0027 / 0031 extended columns exist
    const hasColRes: any = await tx.execute(
      sql`SELECT attname FROM pg_attribute WHERE attrelid = 'guest_sessions'::regclass AND attname IN ('absolute_expires_at', 'screen_id') AND NOT attisdropped`,
    );
    const colNames = new Set((hasColRes.rows || hasColRes).map((r: any) => r.attname));
    const hasExtendedCols = colNames.has('absolute_expires_at');
    const hasCinemaCols = colNames.has('screen_id');

    // Step 1: Initial anonymous hash lookup on guest_sessions
    const selectSql = hasExtendedCols
      ? sql`
          SELECT 
            gs."id",
            gs."tenant_id",
            gs."outlet_id",
            gs."context_id",
            gs."context_generation",
            ${hasCinemaCols ? sql`gs."screen_id", gs."screen_label", gs."seat_number", gs."fulfillment_mode",` : sql``}
            gs."expires_at",
            gs."last_activity_at",
            gs."absolute_expires_at",
            gs."created_at",
            clock_timestamp() AS "db_now"
          FROM "guest_sessions" gs
          WHERE gs."token_hash" = ${tokenHash}
          LIMIT 1
        `
      : sql`
          SELECT 
            gs."id",
            gs."tenant_id",
            gs."outlet_id",
            gs."context_id",
            gs."context_generation",
            ${hasCinemaCols ? sql`gs."screen_id", gs."screen_label", gs."seat_number", gs."fulfillment_mode",` : sql``}
            gs."expires_at",
            gs."created_at",
            clock_timestamp() AS "db_now"
          FROM "guest_sessions" gs
          WHERE gs."token_hash" = ${tokenHash}
          LIMIT 1
        `;

    const sessionRes: any = await tx.execute(selectSql);
    const rows = sessionRes.rows || sessionRes;
    if (!rows || rows.length === 0) {
      throw new GuestSessionAuthenticationError(
        'guest_session_unauthorized',
        'Invalid or expired guest session token.',
      );
    }

    const row = rows[0];
    const dbNow = new Date(row.db_now);
    const expiresAt = new Date(row.expires_at);

    // Check expiration against database time
    if (expiresAt <= dbNow) {
      throw new GuestSessionAuthenticationError(
        'guest_session_unauthorized',
        'Guest session token has expired.',
      );
    }

    // Check absolute lifetime bounds (6 hours max from creation)
    if (hasExtendedCols && row.absolute_expires_at) {
      const absoluteExpiresAt = new Date(row.absolute_expires_at);
      if (absoluteExpiresAt <= dbNow) {
        throw new GuestSessionAuthenticationError(
          'guest_session_unauthorized',
          'Guest session absolute lifetime exceeded (6h limit).',
        );
      }
    }

    // Step 2: Bind verified tenant context transaction-locally
    await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${row.tenant_id}, true)`);

    // Step 3: Query tenant-scoped service context
    const scRes: any = await tx.execute(sql`
      SELECT 
        sc."is_active" AS "context_is_active",
        sc."context_generation" AS "current_generation",
        sc."label" AS "context_label",
        sc."context_type" AS "context_type"
      FROM "service_contexts" sc
      WHERE sc."id" = ${row.context_id}::uuid
        AND sc."tenant_id" = ${row.tenant_id}::uuid
        AND sc."outlet_id" = ${row.outlet_id}::uuid
      LIMIT 1
    `);
    const scRows = scRes.rows || scRes;
    const scRow = scRows && scRows.length > 0 ? scRows[0] : null;

    if (!scRow || !scRow.context_is_active) {
      const err: any = new Error('This service station or table is currently inactive');
      err.code = 'service_context_inactive';
      err.statusCode = 404;
      throw err;
    }

    // Enforce generational table turnover invalidation (SP-11 / DEC-045)
    if (scRow.current_generation !== row.context_generation) {
      throw new GuestSessionAuthenticationError(
        'guest_session_unauthorized',
        'Guest session is invalid due to table turnover.',
      );
    }

    // Refresh idle activity and extend expiry (clamped to absolute lifetime)
    if (hasExtendedCols) {
      await tx.execute(sql`
        WITH refresh_ts AS (
          SELECT statement_timestamp() AS now_ts
        )
        UPDATE "guest_sessions"
        SET 
          "last_activity_at" = refresh_ts.now_ts,
          "expires_at" = LEAST(refresh_ts.now_ts + INTERVAL '2 hours', COALESCE("absolute_expires_at", "created_at" + INTERVAL '6 hours'))
        FROM refresh_ts
        WHERE "id" = ${row.id}::uuid
      `);
    } else {
      await tx.execute(sql`
        UPDATE "guest_sessions"
        SET "expires_at" = statement_timestamp() + INTERVAL '2 hours'
        WHERE "id" = ${row.id}::uuid
      `);
    }

    const sessionContext: GuestSessionContext = {
      id: row.id,
      tenantId: row.tenant_id,
      outletId: row.outlet_id,
      contextId: row.context_id,
      contextGeneration: row.context_generation,
      contextLabel: scRow.context_label,
      contextType: scRow.context_type,
      screenId: row.screen_id ?? null,
      screenLabel: row.screen_label ?? null,
      seatNumber: row.seat_number ?? null,
      fulfillmentMode: row.fulfillment_mode ?? null,
      expiresAt: new Date(row.expires_at),
      lastActivityAt: row.last_activity_at ? new Date(row.last_activity_at) : undefined,
      absoluteExpiresAt: row.absolute_expires_at ? new Date(row.absolute_expires_at) : undefined,
    };

    return await callback(tx, sessionContext);
  });
}
