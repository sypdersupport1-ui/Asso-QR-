/**
 * services/api/src/domain/context-service.ts
 *
 * ASSO QR ORDER — Service Context & QR Token Administration Domain Service
 * Authority: Task 1.4, ADM-003, KG-03 (Option C Hybrid Protected), DEC-024, DEC-044, DEC-045
 *
 * Governing Invariants:
 * 1. Server-Authoritative: Every mutation is authorized server-side with strict tenant RLS.
 * 2. 128-Bit Opaque Tokens: Tokens are cryptographically generated via node:crypto.randomBytes(16).toString('hex').
 * 3. Ordinary List Protection: Raw tokens are omitted from ordinary list responses unless explicitly requested
 *    for bulk printing with verified settings:write permission.
 * 4. KG-03 Option C Governance:
 *    - Standard reprint recovers active token without rotating or invalidating customer sessions.
 *    - Revoke & Rotate requires manager role, explicit confirmation, revokes old token, generates new token,
 *      and atomically increments context_generation.
 * 5. Audit Logging: Creation, updates, and rotations are immutably logged to role_audit_logs.
 */

import crypto from 'node:crypto';
import { sql } from 'drizzle-orm';
import { DomainError } from '../plugins/error-handler.ts';
import type { StaffPrincipal } from '../../../../packages/db/src/infra/transaction-context.ts';
import { assertAuthorized, hasBusinessOwnerAuthority } from './rbac-service.ts';
import {
  generateRawQrToken,
  encryptQrToken,
  decryptQrToken,
} from './qr-crypto.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validateUuid(val: string, fieldName: string): void {
  if (!val || typeof val !== 'string' || !UUID_REGEX.test(val)) {
    throw new DomainError('invalid_parameter', `${fieldName} must be a valid UUID`, 400);
  }
}

function getActorUserId(principal: StaffPrincipal): string {
  const id = principal.userId || (principal as any).staffUserId;
  if (!id || typeof id !== 'string' || !UUID_REGEX.test(id)) {
    throw new DomainError('unauthorized', 'Invalid or missing actor user ID', 401);
  }
  return id;
}

function isManagerPrincipal(principal: StaffPrincipal): boolean {
  if (
    principal.role === 'BusinessOwner' ||
    (principal as any).roles?.includes('BusinessOwner') ||
    principal.role === 'RestaurantManager' ||
    (principal as any).roles?.includes('RestaurantManager') ||
    principal.role === 'OutletManager' ||
    (principal as any).roles?.includes('OutletManager') ||
    principal.role === 'GeneralManager' ||
    (principal as any).roles?.includes('GeneralManager')
  ) {
    return true;
  }
  return false;
}

async function assertAdminPermission(
  tx: any,
  params: {
    principal: StaffPrincipal;
    permission: string;
    tenantId: string;
    outletId?: string | undefined;
  },
): Promise<void> {
  // BusinessOwner has root administrative authority over their tenant
  if (hasBusinessOwnerAuthority(params.principal, params.tenantId, params.outletId)) {
    return;
  }

  await assertAuthorized(tx, {
    principal: params.principal,
    permission: params.permission,
    tenantId: params.tenantId,
    outletId: params.outletId,
  });
}

export interface ServiceContextView {
  id: string;
  tenant_id: string;
  tenantId: string;
  outlet_id: string;
  outletId: string;
  label: string;
  context_type: 'DineIn' | 'Counter' | 'Takeaway';
  contextType: 'DineIn' | 'Counter' | 'Takeaway';
  uses_table_session: boolean;
  usesTableSession: boolean;
  context_generation: number;
  contextGeneration: number;
  is_active: boolean;
  isActive: boolean;
  has_active_qr: boolean;
  hasActiveQr: boolean;
  qr_status: 'Active' | 'Revoked' | 'None';
  qrStatus: 'Active' | 'Revoked' | 'None';
  qr_token?: string | null;
  qrToken?: string | null;
  qr_url?: string | null;
  qrUrl?: string | null;
  created_at: string;
  createdAt: string;
}

export interface RotateQrResult {
  context_id: string;
  contextId: string;
  previous_token_revoked: boolean;
  previousTokenRevoked?: boolean;
  new_token: string;
  newToken: string;
  raw_token?: string;
  rawToken?: string;
  token?: string;
  new_context_generation: number;
  newContextGeneration: number;
  generation?: number;
  qr_payload_url?: string;
  qrPayloadUrl?: string;
  qr_url: string;
  qrUrl: string;
  rotated_at: string;
  rotatedAt?: string;
}

export interface ServiceContextQrRecovery {
  id?: string;
  context_id: string;
  contextId: string;
  label: string;
  token: string;
  raw_token?: string;
  rawToken?: string;
  qr_payload_url?: string;
  qrPayloadUrl?: string;
  qr_url: string;
  qrUrl: string;
  generation?: number;
  context_generation: number;
  contextGeneration: number;
  outlet_id: string;
  outletId: string;
}

function resolveCustomerQrUrl(token: string): string {
  const baseWebUrl = process.env.CUSTOMER_WEB_BASE_URL ||
    process.env.NEXT_PUBLIC_WEB_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    'http://localhost:3000';
  return `${baseWebUrl.replace(/\/$/, '')}/customer/${encodeURIComponent(token)}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Operation 1: List Service Contexts (ADM-003)
// ─────────────────────────────────────────────────────────────────────────────

export async function listServiceContextsOperation(
  tx: any,
  params: {
    tenantId: string;
    outletId?: string | undefined;
    includeTokens?: boolean | undefined;
    actorPrincipal: StaffPrincipal;
  },
): Promise<ServiceContextView[]> {
  validateUuid(params.tenantId, 'tenantId');
  if (params.outletId) {
    validateUuid(params.outletId, 'outletId');
  }

  // If includeTokens is requested for bulk print sheets, verify settings:write
  if (params.includeTokens) {
    await assertAdminPermission(tx, {
      principal: params.actorPrincipal,
      permission: 'settings:write',
      tenantId: params.tenantId,
      outletId: params.outletId,
    });
  }

  const query = sql`
    SELECT 
      sc."id",
      sc."tenant_id",
      sc."outlet_id",
      sc."label",
      sc."context_type",
      sc."uses_table_session",
      sc."context_generation",
      sc."is_active",
      sc."created_at",
      qc."token" as "active_token",
      qc."token_hash" as "active_token_hash",
      qc."encrypted_token" as "active_encrypted_token",
      qc."is_revoked" as "active_token_revoked"
    FROM "service_contexts" sc
    LEFT JOIN "qr_contexts" qc 
      ON qc."context_id" = sc."id" 
      AND qc."tenant_id" = sc."tenant_id"
      AND qc."is_revoked" = false
    WHERE sc."tenant_id" = ${params.tenantId}::uuid
      ${params.outletId ? sql`AND sc."outlet_id" = ${params.outletId}::uuid` : sql``}
    ORDER BY sc."label" ASC
  `;

  const res: any = await tx.execute(query);
  const rows = res.rows || res;

  return rows.map((r: any) => {
    const hasActiveQr = Boolean(
      !r.active_token_revoked &&
      (r.active_token_hash || r.active_token || r.active_encrypted_token),
    );
    const qrStatus: 'Active' | 'Revoked' | 'None' = hasActiveQr ? 'Active' : 'None';
    // Ordinary listing always masks raw tokens (KG-03 Option C)
    const token = null;
    const qrUrl = null;

    return {
      id: r.id,
      tenant_id: r.tenant_id,
      tenantId: r.tenant_id,
      outlet_id: r.outlet_id,
      outletId: r.outlet_id,
      label: r.label,
      context_type: r.context_type,
      contextType: r.context_type,
      uses_table_session: r.uses_table_session,
      usesTableSession: r.uses_table_session,
      context_generation: r.context_generation,
      contextGeneration: r.context_generation,
      is_active: r.is_active,
      isActive: r.is_active,
      has_active_qr: hasActiveQr,
      hasActiveQr: hasActiveQr,
      qr_status: qrStatus,
      qrStatus: qrStatus,
      qr_token: token,
      qrToken: token,
      qr_url: qrUrl,
      qrUrl: qrUrl,
      created_at: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
      createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
    };
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Operation 2: Get Service Context (ADM-003)
// ─────────────────────────────────────────────────────────────────────────────

export async function getServiceContextOperation(
  tx: any,
  params: {
    tenantId: string;
    contextId: string;
    actorPrincipal: StaffPrincipal;
  },
): Promise<ServiceContextView> {
  validateUuid(params.tenantId, 'tenantId');
  validateUuid(params.contextId, 'contextId');

  const query = sql`
    SELECT 
      sc."id",
      sc."tenant_id",
      sc."outlet_id",
      sc."label",
      sc."context_type",
      sc."uses_table_session",
      sc."context_generation",
      sc."is_active",
      sc."created_at",
      qc."token" as "active_token",
      qc."token_hash" as "active_token_hash",
      qc."encrypted_token" as "active_encrypted_token",
      qc."is_revoked" as "active_token_revoked"
    FROM "service_contexts" sc
    LEFT JOIN "qr_contexts" qc 
      ON qc."context_id" = sc."id" 
      AND qc."tenant_id" = sc."tenant_id"
      AND qc."is_revoked" = false
    WHERE sc."id" = ${params.contextId}::uuid
      AND sc."tenant_id" = ${params.tenantId}::uuid
    LIMIT 1
  `;

  const res: any = await tx.execute(query);
  const rows = res.rows || res;
  if (!rows || rows.length === 0) {
    throw new DomainError('context_not_found', 'Service context not found', 404);
  }
  const r = rows[0];

  const hasActiveQr = Boolean(
    !r.active_token_revoked &&
    (r.active_token_hash || r.active_token || r.active_encrypted_token),
  );
  const qrStatus: 'Active' | 'Revoked' | 'None' = hasActiveQr ? 'Active' : 'None';
  // Single context ordinary view masks raw token
  const token = null;
  const qrUrl = null;

  return {
    id: r.id,
    tenant_id: r.tenant_id,
    tenantId: r.tenant_id,
    outlet_id: r.outlet_id,
    outletId: r.outlet_id,
    label: r.label,
    context_type: r.context_type,
    contextType: r.context_type,
    uses_table_session: r.uses_table_session,
    usesTableSession: r.uses_table_session,
    context_generation: r.context_generation,
    contextGeneration: r.context_generation,
    is_active: r.is_active,
    isActive: r.is_active,
    has_active_qr: hasActiveQr,
    hasActiveQr: hasActiveQr,
    qr_status: qrStatus,
    qrStatus: qrStatus,
    qr_token: token,
    qrToken: token,
    qr_url: qrUrl,
    qrUrl: qrUrl,
    created_at: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Operation 3: Create Service Context & Initial 128-bit QR Token (ADM-003 & KG-03)
// ─────────────────────────────────────────────────────────────────────────────

export async function createServiceContextOperation(
  tx: any,
  params: {
    tenantId: string;
    outletId: string;
    label: string;
    contextType?: 'DineIn' | 'Counter' | 'Takeaway' | undefined;
    usesTableSession?: boolean | undefined;
    actorPrincipal: StaffPrincipal;
  },
): Promise<ServiceContextView> {
  validateUuid(params.tenantId, 'tenantId');
  validateUuid(params.outletId, 'outletId');

  if (!params.label || typeof params.label !== 'string' || params.label.trim() === '') {
    throw new DomainError('invalid_label', 'Service context label is required', 400);
  }
  const trimmedLabel = params.label.trim();
  if (trimmedLabel.length > 50) {
    throw new DomainError('invalid_label', 'Service context label must be 50 characters or less', 400);
  }

  const validTypes = ['DineIn', 'Counter', 'Takeaway'];
  const contextType = params.contextType || 'DineIn';
  if (!validTypes.includes(contextType)) {
    throw new DomainError('invalid_context_type', `Context type must be one of: ${validTypes.join(', ')}`, 400);
  }

  // Authorization: requires settings:write
  await assertAdminPermission(tx, {
    principal: params.actorPrincipal,
    permission: 'settings:write',
    tenantId: params.tenantId,
    outletId: params.outletId,
  });

  // Verify outlet exists and belongs to tenant
  const outletRes: any = await tx.execute(sql`
    SELECT "id" FROM "outlets"
    WHERE "id" = ${params.outletId}::uuid
      AND "tenant_id" = ${params.tenantId}::uuid
    LIMIT 1
  `);
  const outletRows = outletRes.rows || outletRes;
  if (!outletRows || outletRows.length === 0) {
    throw new DomainError('outlet_not_found', 'Outlet not found in this tenant', 404);
  }

  // Enforce unique context label within outlet
  const dupRes: any = await tx.execute(sql`
    SELECT "id" FROM "service_contexts"
    WHERE "tenant_id" = ${params.tenantId}::uuid
      AND "outlet_id" = ${params.outletId}::uuid
      AND LOWER(TRIM("label")) = LOWER(TRIM(${trimmedLabel}))
    LIMIT 1
  `);
  const dupRows = dupRes.rows || dupRes;
  if (dupRows && dupRows.length > 0) {
    throw new DomainError(
      'duplicate_context_label',
      `A service context with label "${trimmedLabel}" already exists in this outlet`,
      409,
    );
  }

  const contextId = crypto.randomUUID();
  const usesTableSession = params.usesTableSession !== undefined ? params.usesTableSession : true;
  const initialGeneration = 1;

  // Insert service context
  await tx.execute(sql`
    INSERT INTO "service_contexts" (
      "id",
      "tenant_id",
      "outlet_id",
      "label",
      "context_type",
      "uses_table_session",
      "context_generation",
      "is_active",
      "created_at"
    ) VALUES (
      ${contextId}::uuid,
      ${params.tenantId}::uuid,
      ${params.outletId}::uuid,
      ${trimmedLabel},
      ${contextType},
      ${usesTableSession},
      ${initialGeneration},
      true,
      NOW()
    )
  `);

  // Generate cryptographically secure 128-bit opaque QR token (16 bytes = 32 hex chars)
  const rawToken = generateRawQrToken();
  const qrId = crypto.randomUUID();

  // Encrypt with AES-256-GCM + immutable AAD binding (tenant, outlet, context, qrId, keyVersion)
  const enc = encryptQrToken(rawToken, {
    tenantId: params.tenantId,
    outletId: params.outletId,
    contextId,
    qrId,
    keyVersion: 1,
  });

  // Insert QR context - omit 'token' (excluded from asso_app_user INSERT grant) and 'created_at' (uses DB DEFAULT)
  await tx.execute(sql`
    INSERT INTO "qr_contexts" (
      "id",
      "tenant_id",
      "outlet_id",
      "context_id",
      "token_hash",
      "encrypted_token",
      "iv",
      "auth_tag",
      "key_version",
      "is_revoked"
    ) VALUES (
      ${qrId}::uuid,
      ${params.tenantId}::uuid,
      ${params.outletId}::uuid,
      ${contextId}::uuid,
      ${enc.tokenHash},
      ${enc.encryptedToken},
      ${enc.iv},
      ${enc.authTag},
      ${enc.keyVersion},
      false
    )
  `);

  // Immutably log to dedicated service_context_audit_logs table (ADM-003, KG-03)
  await tx.execute(sql`
    INSERT INTO "service_context_audit_logs" (
      "tenant_id", "outlet_id", "context_id", "action", "actor_id", "previous_generation", "new_generation", "details"
    ) VALUES (
      ${params.tenantId}::uuid,
      ${params.outletId}::uuid,
      ${contextId}::uuid,
      'context_created',
      ${getActorUserId(params.actorPrincipal)}::uuid,
      NULL,
      1,
      ${JSON.stringify({
    label: trimmedLabel,
    contextType,
    usesTableSession,
    initialGeneration,
    hasActiveQr: true,
  })}
    )
  `);

  // Immutably log to role_audit_logs
  await tx.execute(sql`
    INSERT INTO "role_audit_logs" (
      "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
    ) VALUES (
      ${params.tenantId}::uuid,
      ${params.outletId}::uuid,
      'service_context_created',
      ${getActorUserId(params.actorPrincipal)}::uuid,
      ${contextId}::uuid,
      ${JSON.stringify({
    label: trimmedLabel,
    contextType,
    usesTableSession,
    initialGeneration,
    qrTokenCreated: true,
  })}
    )
  `);

  return {
    id: contextId,
    tenant_id: params.tenantId,
    tenantId: params.tenantId,
    outlet_id: params.outletId,
    outletId: params.outletId,
    label: trimmedLabel,
    context_type: contextType as any,
    contextType: contextType as any,
    uses_table_session: usesTableSession,
    usesTableSession,
    context_generation: initialGeneration,
    contextGeneration: initialGeneration,
    is_active: true,
    isActive: true,
    has_active_qr: true,
    hasActiveQr: true,
    qr_status: 'Active',
    qrStatus: 'Active',
    qr_token: null,
    qrToken: null,
    qr_url: null,
    qrUrl: null,
    created_at: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Operation 4: Update Service Context (ADM-003)
// ─────────────────────────────────────────────────────────────────────────────

export async function updateServiceContextOperation(
  tx: any,
  params: {
    tenantId: string;
    contextId: string;
    label?: string | undefined;
    contextType?: 'DineIn' | 'Counter' | 'Takeaway' | undefined;
    isActive?: boolean | undefined;
    usesTableSession?: boolean | undefined;
    actorPrincipal: StaffPrincipal;
  },
): Promise<ServiceContextView> {
  validateUuid(params.tenantId, 'tenantId');
  validateUuid(params.contextId, 'contextId');

  // Lock existing record
  const lockRes: any = await tx.execute(sql`
    SELECT * FROM "service_contexts"
    WHERE "id" = ${params.contextId}::uuid
      AND "tenant_id" = ${params.tenantId}::uuid
    FOR UPDATE
  `);
  const existingRows = lockRes.rows || lockRes;
  if (!existingRows || existingRows.length === 0) {
    throw new DomainError('context_not_found', 'Service context not found', 404);
  }
  const existing = existingRows[0];

  // Authorization: requires settings:write for outlet
  await assertAdminPermission(tx, {
    principal: params.actorPrincipal,
    permission: 'settings:write',
    tenantId: params.tenantId,
    outletId: existing.outlet_id,
  });

  // Reject attempts to update immutable/ungranted columns (asso_app_user UPDATE grant allows only label, is_active, context_generation)
  if (params.contextType !== undefined || params.usesTableSession !== undefined) {
    throw new DomainError(
      'unsupported_context_update_field',
      'Only label and is_active can be updated on an existing service context',
      400,
    );
  }

  if (params.label === undefined && params.isActive === undefined) {
    throw new DomainError(
      'invalid_update_payload',
      'At least one updatable field (label or is_active) must be provided',
      400,
    );
  }

  let newLabel = existing.label;
  if (params.label !== undefined) {
    if (typeof params.label !== 'string' || params.label.trim() === '') {
      throw new DomainError('invalid_label', 'Service context label cannot be empty', 400);
    }
    newLabel = params.label.trim();
    if (newLabel.length > 50) {
      throw new DomainError('invalid_label', 'Service context label must be 50 characters or less', 400);
    }

    // Check unique label within outlet
    const dupRes: any = await tx.execute(sql`
      SELECT "id" FROM "service_contexts"
      WHERE "tenant_id" = ${params.tenantId}::uuid
        AND "outlet_id" = ${existing.outlet_id}::uuid
        AND LOWER(TRIM("label")) = LOWER(TRIM(${newLabel}))
        AND "id" != ${params.contextId}::uuid
      LIMIT 1
    `);
    const dupRows = dupRes.rows || dupRes;
    if (dupRows && dupRows.length > 0) {
      throw new DomainError(
        'duplicate_context_label',
        `A service context with label "${newLabel}" already exists in this outlet`,
        409,
      );
    }
  }

  if (params.isActive !== undefined && typeof params.isActive !== 'boolean') {
    throw new DomainError('invalid_parameter', 'is_active must be a boolean', 400);
  }

  const newIsActive = params.isActive !== undefined ? params.isActive : existing.is_active;

  // Build UPDATE strictly from permitted columns (label, is_active)
  if (params.label !== undefined && params.isActive !== undefined) {
    await tx.execute(sql`
      UPDATE "service_contexts"
      SET "label" = ${newLabel},
          "is_active" = ${newIsActive}
      WHERE "id" = ${params.contextId}::uuid
        AND "tenant_id" = ${params.tenantId}::uuid
    `);
  } else if (params.label !== undefined) {
    await tx.execute(sql`
      UPDATE "service_contexts"
      SET "label" = ${newLabel}
      WHERE "id" = ${params.contextId}::uuid
        AND "tenant_id" = ${params.tenantId}::uuid
    `);
  } else {
    await tx.execute(sql`
      UPDATE "service_contexts"
      SET "is_active" = ${newIsActive}
      WHERE "id" = ${params.contextId}::uuid
        AND "tenant_id" = ${params.tenantId}::uuid
    `);
  }

  await tx.execute(sql`
    INSERT INTO "role_audit_logs" (
      "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
    ) VALUES (
      ${params.tenantId}::uuid,
      ${existing.outlet_id}::uuid,
      'service_context_updated',
      ${getActorUserId(params.actorPrincipal)}::uuid,
      ${params.contextId}::uuid,
      ${JSON.stringify({
    previous: {
      label: existing.label,
      contextType: existing.context_type,
      isActive: existing.is_active,
      usesTableSession: existing.uses_table_session,
    },
    current: {
      label: newLabel,
      contextType: existing.context_type,
      isActive: newIsActive,
      usesTableSession: existing.uses_table_session,
    },
  })}
    )
  `);

  return getServiceContextOperation(tx, {
    tenantId: params.tenantId,
    contextId: params.contextId,
    actorPrincipal: params.actorPrincipal,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Operation 5: Revoke & Rotate QR Token (KG-03 Option C)
// ─────────────────────────────────────────────────────────────────────────────

export async function rotateServiceContextQrOperation(
  tx: any,
  params: {
    tenantId: string;
    contextId: string;
    confirm: boolean;
    reason?: string | undefined;
    actorPrincipal: StaffPrincipal;
  },
): Promise<RotateQrResult> {
  validateUuid(params.tenantId, 'tenantId');
  validateUuid(params.contextId, 'contextId');

  // Must have explicit confirmation acknowledging sticker obsolescence
  if (params.confirm !== true) {
    throw new DomainError(
      'confirmation_required',
      'Explicit confirmation is required to revoke and rotate the QR token. Previous physical stickers will become invalid.',
      400,
    );
  }

  // Must be a manager (Manager role + settings:write permission)
  if (!isManagerPrincipal(params.actorPrincipal)) {
    throw new DomainError(
      'manager_authority_required',
      'Revoke and Rotate is restricted to authorized managers (BusinessOwner or RestaurantManager)',
      403,
    );
  }

  // Lock service context
  const lockRes: any = await tx.execute(sql`
    SELECT * FROM "service_contexts"
    WHERE "id" = ${params.contextId}::uuid
      AND "tenant_id" = ${params.tenantId}::uuid
    FOR UPDATE
  `);
  const existingRows = lockRes.rows || lockRes;
  if (!existingRows || existingRows.length === 0) {
    throw new DomainError('context_not_found', 'Service context not found', 404);
  }
  const existing = existingRows[0];

  // Check settings:write
  await assertAdminPermission(tx, {
    principal: params.actorPrincipal,
    permission: 'settings:write',
    tenantId: params.tenantId,
    outletId: existing.outlet_id,
  });

  // 1. Atomically revoke all existing active tokens for this context
  await tx.execute(sql`
    UPDATE "qr_contexts"
    SET "is_revoked" = true
    WHERE "tenant_id" = ${params.tenantId}::uuid
      AND "context_id" = ${params.contextId}::uuid
      AND "is_revoked" = false
  `);

  // 2. Generate new 128-bit opaque token & encrypt with AES-256-GCM
  const newToken = generateRawQrToken();
  const newQrId = crypto.randomUUID();
  const enc = encryptQrToken(newToken, {
    tenantId: params.tenantId,
    outletId: existing.outlet_id,
    contextId: params.contextId,
    qrId: newQrId,
    keyVersion: 1,
  });

  // 3. Insert new active token - omit 'token' (excluded from asso_app_user INSERT grant) and 'created_at' (uses DB DEFAULT)
  await tx.execute(sql`
    INSERT INTO "qr_contexts" (
      "id",
      "tenant_id",
      "outlet_id",
      "context_id",
      "token_hash",
      "encrypted_token",
      "iv",
      "auth_tag",
      "key_version",
      "is_revoked"
    ) VALUES (
      ${newQrId}::uuid,
      ${params.tenantId}::uuid,
      ${existing.outlet_id}::uuid,
      ${params.contextId}::uuid,
      ${enc.tokenHash},
      ${enc.encryptedToken},
      ${enc.iv},
      ${enc.authTag},
      ${enc.keyVersion},
      false
    )
  `);

  // 4. Atomically increment context_generation
  const nextGen = (existing.context_generation || 1) + 1;
  await tx.execute(sql`
    UPDATE "service_contexts"
    SET "context_generation" = ${nextGen}
    WHERE "id" = ${params.contextId}::uuid
      AND "tenant_id" = ${params.tenantId}::uuid
  `);

  // 5. Immutably record audit event in dedicated service_context_audit_logs
  await tx.execute(sql`
    INSERT INTO "service_context_audit_logs" (
      "tenant_id", "outlet_id", "context_id", "action", "actor_id", "reason", "previous_generation", "new_generation", "details"
    ) VALUES (
      ${params.tenantId}::uuid,
      ${existing.outlet_id}::uuid,
      ${params.contextId}::uuid,
      'qr_token_rotated',
      ${getActorUserId(params.actorPrincipal)}::uuid,
      ${params.reason || 'Manager explicit rotation'},
      ${existing.context_generation},
      ${nextGen},
      ${JSON.stringify({
    reason: params.reason || 'Manager explicit rotation',
    previousGeneration: existing.context_generation,
    newGeneration: nextGen,
  })}
    )
  `);

  // Also log to role_audit_logs
  await tx.execute(sql`
    INSERT INTO "role_audit_logs" (
      "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
    ) VALUES (
      ${params.tenantId}::uuid,
      ${existing.outlet_id}::uuid,
      'qr_token_rotated',
      ${getActorUserId(params.actorPrincipal)}::uuid,
      ${params.contextId}::uuid,
      ${JSON.stringify({
    previousGeneration: existing.context_generation,
    newGeneration: nextGen,
    reason: params.reason || 'Manager explicit rotation',
  })}
    )
  `);

  const qrUrl = resolveCustomerQrUrl(newToken);

  return {
    context_id: params.contextId,
    contextId: params.contextId,
    previous_token_revoked: true,
    previousTokenRevoked: true,
    new_token: newToken,
    newToken,
    raw_token: newToken,
    rawToken: newToken,
    token: newToken,
    new_context_generation: nextGen,
    newContextGeneration: nextGen,
    generation: nextGen,
    qr_payload_url: qrUrl,
    qrPayloadUrl: qrUrl,
    qr_url: qrUrl,
    qrUrl,
    rotated_at: new Date().toISOString(),
    rotatedAt: new Date().toISOString(),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Operation 6: Standard Reprint Recovery (KG-03 Option C)
// ─────────────────────────────────────────────────────────────────────────────

export async function getServiceContextQrOperation(
  tx: any,
  params: {
    tenantId: string;
    contextId: string;
    actorPrincipal: StaffPrincipal;
  },
): Promise<ServiceContextQrRecovery> {
  validateUuid(params.tenantId, 'tenantId');
  validateUuid(params.contextId, 'contextId');

  const query = sql`
    SELECT 
      sc."id",
      sc."label",
      sc."outlet_id",
      sc."context_generation",
      qc."id" as "qr_id",
      qc."token",
      qc."token_hash",
      qc."encrypted_token",
      qc."iv",
      qc."auth_tag",
      qc."key_version"
    FROM "service_contexts" sc
    JOIN "qr_contexts" qc 
      ON qc."context_id" = sc."id" 
      AND qc."tenant_id" = sc."tenant_id"
      AND qc."is_revoked" = false
    WHERE sc."id" = ${params.contextId}::uuid
      AND sc."tenant_id" = ${params.tenantId}::uuid
    LIMIT 1
  `;

  const res: any = await tx.execute(query);
  const rows = res.rows || res;
  if (!rows || rows.length === 0) {
    throw new DomainError('context_or_qr_not_found', 'Active QR token not found for this service context', 404);
  }
  const r = rows[0];

  // Requires settings:write
  await assertAdminPermission(tx, {
    principal: params.actorPrincipal,
    permission: 'settings:write',
    tenantId: params.tenantId,
    outletId: r.outlet_id,
  });

  // Decrypt authenticated token (or fallback to legacy plaintext token for backward compatibility)
  let rawToken: string;
  if (r.encrypted_token && r.iv && r.auth_tag) {
    rawToken = decryptQrToken(
      {
        encryptedToken: r.encrypted_token,
        iv: r.iv,
        authTag: r.auth_tag,
        keyVersion: r.key_version || 1,
      },
      {
        tenantId: params.tenantId,
        outletId: r.outlet_id,
        contextId: r.id,
        qrId: r.qr_id,
        keyVersion: r.key_version || 1,
      },
    );
  } else if (r.token) {
    rawToken = r.token;
  } else {
    throw new DomainError('qr_token_missing', 'Active QR record has no recoverable token', 500);
  }

  // Audit log dedicated retrieval to service_context_audit_logs
  await tx.execute(sql`
    INSERT INTO "service_context_audit_logs" (
      "tenant_id", "outlet_id", "context_id", "action", "actor_id", "previous_generation", "new_generation", "details"
    ) VALUES (
      ${params.tenantId}::uuid,
      ${r.outlet_id}::uuid,
      ${r.id}::uuid,
      'qr_token_retrieved',
      ${getActorUserId(params.actorPrincipal)}::uuid,
      ${r.context_generation},
      ${r.context_generation},
      ${JSON.stringify({ reason: 'Single QR sticker reprint recovery' })}
    )
  `);

  const qrUrl = resolveCustomerQrUrl(rawToken);

  return {
    id: r.id,
    context_id: r.id,
    contextId: r.id,
    label: r.label,
    token: rawToken,
    raw_token: rawToken,
    rawToken: rawToken,
    qr_payload_url: qrUrl,
    qrPayloadUrl: qrUrl,
    qr_url: qrUrl,
    qrUrl,
    generation: r.context_generation,
    context_generation: r.context_generation,
    contextGeneration: r.context_generation,
    outlet_id: r.outlet_id,
    outletId: r.outlet_id,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Operation 7: Bulk Export QR Recovery (ADM-003, KG-03 Option C)
// ─────────────────────────────────────────────────────────────────────────────

export async function getBulkServiceContextQrOperation(
  tx: any,
  params: {
    tenantId: string;
    outletId?: string | undefined;
    contextIds?: string[] | undefined;
    actorPrincipal: StaffPrincipal;
  },
): Promise<{
  batch_id: string;
  batchId: string;
  total_contexts: number;
  totalContexts: number;
  contexts: ServiceContextQrRecovery[];
  total: number;
}> {
  validateUuid(params.tenantId, 'tenantId');
  if (params.outletId) {
    validateUuid(params.outletId, 'outletId');
  }

  if (params.contextIds) {
    if (params.contextIds.length > 50) {
      throw new DomainError('bulk_limit_exceeded', 'Maximum 50 contexts allowed per bulk QR export batch', 400);
    }
    for (const id of params.contextIds) {
      validateUuid(id, 'contextId');
    }
  }

  // Requires settings:write
  await assertAdminPermission(tx, {
    principal: params.actorPrincipal,
    permission: 'settings:write',
    tenantId: params.tenantId,
    outletId: params.outletId,
  });

  const batchId = crypto.randomUUID();
  if (params.contextIds && params.contextIds.length === 0) {
    return {
      batch_id: batchId,
      batchId,
      total_contexts: 0,
      totalContexts: 0,
      contexts: [],
      total: 0,
    };
  }

  const query = sql`
    SELECT 
      sc."id",
      sc."label",
      sc."outlet_id",
      sc."context_generation",
      qc."id" as "qr_id",
      qc."token",
      qc."token_hash",
      qc."encrypted_token",
      qc."iv",
      qc."auth_tag",
      qc."key_version"
    FROM "service_contexts" sc
    JOIN "qr_contexts" qc 
      ON qc."context_id" = sc."id" 
      AND qc."tenant_id" = sc."tenant_id"
      AND qc."is_revoked" = false
    WHERE sc."tenant_id" = ${params.tenantId}::uuid
      ${params.outletId ? sql`AND sc."outlet_id" = ${params.outletId}::uuid` : sql``}
      ${params.contextIds && params.contextIds.length > 0 ? sql`AND sc."id" IN (${sql.join(params.contextIds.map((id: string) => sql`${id}::uuid`), sql`, `)})` : sql``}
    ORDER BY sc."label" ASC
    LIMIT 50
  `;

  const res: any = await tx.execute(query);
  const rows = res.rows || res;

  const contexts: ServiceContextQrRecovery[] = [];
  for (const r of rows) {
    let rawToken: string;
    if (r.encrypted_token && r.iv && r.auth_tag) {
      rawToken = decryptQrToken(
        {
          encryptedToken: r.encrypted_token,
          iv: r.iv,
          authTag: r.auth_tag,
          keyVersion: r.key_version || 1,
        },
        {
          tenantId: params.tenantId,
          outletId: r.outlet_id,
          contextId: r.id,
          qrId: r.qr_id,
          keyVersion: r.key_version || 1,
        },
      );
    } else if (r.token) {
      rawToken = r.token;
    } else {
      continue;
    }

    const qrUrl = resolveCustomerQrUrl(rawToken);

    // Audit log each exported item in service_context_audit_logs
    await tx.execute(sql`
      INSERT INTO "service_context_audit_logs" (
        "tenant_id", "outlet_id", "context_id", "action", "actor_id", "previous_generation", "new_generation", "details"
      ) VALUES (
        ${params.tenantId}::uuid,
        ${r.outlet_id}::uuid,
        ${r.id}::uuid,
        'qr_bulk_exported',
        ${getActorUserId(params.actorPrincipal)}::uuid,
        ${r.context_generation},
        ${r.context_generation},
        ${JSON.stringify({ batch_size: rows.length })}
      )
    `);

    contexts.push({
      id: r.id,
      context_id: r.id,
      contextId: r.id,
      label: r.label,
      token: rawToken,
      raw_token: rawToken,
      rawToken: rawToken,
      qr_payload_url: qrUrl,
      qrPayloadUrl: qrUrl,
      qr_url: qrUrl,
      qrUrl,
      generation: r.context_generation,
      context_generation: r.context_generation,
      contextGeneration: r.context_generation,
      outlet_id: r.outlet_id,
      outletId: r.outlet_id,
    });
  }

  return {
    batch_id: batchId,
    batchId,
    total_contexts: contexts.length,
    totalContexts: contexts.length,
    contexts,
    total: contexts.length,
  };
}
