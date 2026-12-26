import crypto from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { AnyDrizzleDb } from '../../../../packages/db/src/infra/transaction-context.ts';
import type { VerifiedSupabaseJwt } from '../infra/jwt-verifier.ts';
import { withOnboardingTransaction } from '../infra/onboarding-db.ts';
import { DomainError } from '../plugins/error-handler.ts';
import { provisionDefaultFinanceRolePermissions } from './rbac-service.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type OnboardingMode = 'manual_platform' | 'self_service';

export interface InitialOwnerInput {
  supabaseUserId: string;
  email: string;
  name: string;
  phone?: string | null | undefined;
  emailVerified: boolean;
}

export interface ProvisionTenantInput {
  tenantId?: string | undefined;
  tenantName: string;
  tenantSlug: string;
  outletName: string;
  timezone?: string | undefined;
  currency?: string | undefined;
  mode: OnboardingMode;
  actorId: string;
  initialOwner: InitialOwnerInput;
  targetStatus?: 'PendingApproval' | 'Active' | undefined;
}

export interface ProvisionTenantResult {
  tenantId: string;
  tenantSlug: string;
  tenantStatus: string;
  outletId: string;
  staffUserId: string;
  businessOwnerRoleTemplateId: string;
  templatesEnsured: number;
  grantsInserted: number;
  idempotentReplay: boolean;
}

/**
 * Shared atomic tenant provisioning transaction used by both manual platform
 * onboarding and verified self-service onboarding.
 *
 * Execution order:
 * 1. Validate inputs & security preconditions (verified identity, B-03/DEC-029 status gate).
 * 2. Check existing tenant by slug for idempotent replay vs 409 conflict.
 * 3. Insert tenant & bind transaction-local `app.current_tenant_id`.
 * 4. Insert initial outlet.
 * 5. Provision canonical default role templates & finance permissions via `provisionDefaultFinanceRolePermissions`.
 * 6. Insert initial BusinessOwner staff identity (preserving `staff_users.role = 'Manager'` and trigger invariants).
 * 7. Insert `staff_outlet_assignments` + tenant-wide (`outlet_id = NULL`) `staff_role_assignments` to system `BusinessOwner`.
 * 8. Insert immutable `role_audit_logs` record.
 */
export async function provisionTenantAtomic(
  tx: any,
  input: ProvisionTenantInput,
): Promise<ProvisionTenantResult> {
  const tenantName = (input.tenantName || '').trim();
  const tenantSlug = (input.tenantSlug || '').trim().toLowerCase();
  const outletName = (input.outletName || '').trim();
  const timezone = (input.timezone || 'Asia/Kolkata').trim();
  const currency = (input.currency || 'INR').trim().toUpperCase();
  const ownerName = (input.initialOwner?.name || '').trim();
  const ownerEmail = (input.initialOwner?.email || '').trim().toLowerCase();
  const ownerSupabaseId = (input.initialOwner?.supabaseUserId || '').trim();

  if (tenantName.length < 2 || tenantName.length > 120) {
    throw new DomainError('invalid_tenant_name', 'Tenant name must be between 2 and 120 characters', 400);
  }
  if (tenantSlug.length < 3 || tenantSlug.length > 64 || !SLUG_REGEX.test(tenantSlug)) {
    throw new DomainError('invalid_tenant_slug', 'Tenant slug must be 3-64 lowercase alphanumeric/hyphen characters', 400);
  }
  if (outletName.length < 2 || outletName.length > 120) {
    throw new DomainError('invalid_outlet_name', 'Initial outlet name must be between 2 and 120 characters', 400);
  }
  if (!UUID_REGEX.test(ownerSupabaseId)) {
    throw new DomainError('invalid_owner_identity', 'Initial owner Supabase user ID must be a valid UUID', 400);
  }
  if (!EMAIL_REGEX.test(ownerEmail)) {
    throw new DomainError('invalid_owner_email', 'Initial owner email is invalid', 400);
  }
  if (ownerName.length < 2 || ownerName.length > 120) {
    throw new DomainError('invalid_owner_name', 'Initial owner name must be between 2 and 120 characters', 400);
  }
  if (!input.initialOwner.emailVerified) {
    throw new DomainError(
      'unverified_identity',
      'Initial BusinessOwner identity must have a server-verified email before tenant provisioning',
      403,
    );
  }

  // B-03 / DEC-029 / Q-040: Self-service onboarding cannot auto-activate tenants
  const desiredStatus = input.targetStatus ?? 'PendingApproval';
  if (input.mode === 'self_service' && desiredStatus === 'Active') {
    throw new DomainError(
      'tenant_activation_blocked',
      'Self-service onboarding cannot activate tenants automatically while B-03 / DEC-029 approval rules remain unresolved',
      403,
    );
  }

  // Check if tenant slug already exists (idempotent replay vs conflict)
  const existingTenantRes: any = await tx.execute(sql`
    SELECT "id", "name", "slug", "status"
    FROM "tenants"
    WHERE "slug" = ${tenantSlug}
    LIMIT 1
  `);
  const existingTenantRows = existingTenantRes.rows || existingTenantRes;

  if (existingTenantRows && existingTenantRows.length > 0) {
    const existing = existingTenantRows[0];
    if (existing.name !== tenantName) {
      throw new DomainError(
        'duplicate_tenant_slug',
        `Tenant slug '${tenantSlug}' is already registered`,
        409,
      );
    }

    await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${existing.id}, true)`);

    const existingStaffRes: any = await tx.execute(sql`
      SELECT "id", "supabase_user_id"
      FROM "staff_users"
      WHERE "tenant_id" = ${existing.id}::uuid
        AND "supabase_user_id" = ${ownerSupabaseId}::uuid
      LIMIT 1
    `);
    const existingStaff = (existingStaffRes.rows || existingStaffRes)[0];
    if (!existingStaff) {
      throw new DomainError(
        'duplicate_tenant_slug',
        `Tenant slug '${tenantSlug}' is already owned by another identity`,
        409,
      );
    }

    const existingOutletRes: any = await tx.execute(sql`
      SELECT "id" FROM "outlets"
      WHERE "tenant_id" = ${existing.id}::uuid
      ORDER BY "created_at" ASC
      LIMIT 1
    `);
    const existingOutlet = (existingOutletRes.rows || existingOutletRes)[0];
    const rbacRes = await provisionDefaultFinanceRolePermissions(tx, existing.id);

    const boTplRes: any = await tx.execute(sql`
      SELECT "id" FROM "role_templates"
      WHERE "tenant_id" = ${existing.id}::uuid
        AND "role_name" = 'BusinessOwner'
        AND "role_type" = 'system'
        AND "is_system_template" = true
      LIMIT 1
    `);
    const boTpl = (boTplRes.rows || boTplRes)[0];

    return {
      tenantId: existing.id,
      tenantSlug: existing.slug,
      tenantStatus: existing.status,
      outletId: existingOutlet.id,
      staffUserId: existingStaff.id,
      businessOwnerRoleTemplateId: boTpl.id,
      templatesEnsured: rbacRes.templatesEnsured,
      grantsInserted: rbacRes.grantsInserted,
      idempotentReplay: true,
    };
  }

  // Prevent conflicting Supabase identity reuse across tenants
  const conflictStaffRes: any = await tx.execute(sql`
    SELECT "id", "tenant_id"
    FROM "staff_users"
    WHERE "supabase_user_id" = ${ownerSupabaseId}::uuid
    LIMIT 1
  `);
  if ((conflictStaffRes.rows || conflictStaffRes).length > 0) {
    throw new DomainError(
      'identity_already_onboarded',
      'Authenticated identity is already associated with an existing tenant',
      409,
    );
  }

  const tenantId = input.tenantId && UUID_REGEX.test(input.tenantId)
    ? input.tenantId
    : crypto.randomUUID();
  const outletId = crypto.randomUUID();
  const staffUserId = crypto.randomUUID();

  // 1. Create tenant
  await tx.execute(sql`
    INSERT INTO "tenants" ("id", "name", "slug", "status")
    VALUES (${tenantId}::uuid, ${tenantName}, ${tenantSlug}, ${desiredStatus})
  `);

  // 2. Bind transaction-local tenant context for subsequent tenant-scoped RLS writes
  await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`);

  // 3. Create initial outlet with approved non-tax-enabled defaults
  await tx.execute(sql`
    INSERT INTO "outlets" (
      "id", "tenant_id", "name", "timezone", "currency", "tax_enabled", "is_active"
    ) VALUES (
      ${outletId}::uuid, ${tenantId}::uuid, ${outletName}, ${timezone}, ${currency}, false, true
    )
  `);

  // 4. Provision canonical default role templates and finance permissions
  const rbacRes = await provisionDefaultFinanceRolePermissions(tx, tenantId);

  const boTplRes: any = await tx.execute(sql`
    SELECT "id" FROM "role_templates"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "role_name" = 'BusinessOwner'
      AND "role_type" = 'system'
      AND "is_system_template" = true
    LIMIT 1
  `);
  const boTpl = (boTplRes.rows || boTplRes)[0];
  if (!boTpl) {
    throw new DomainError(
      'role_provisioning_failed',
      'System BusinessOwner role template was not created during provisioning',
      500,
    );
  }

  // 5. Create initial verified staff identity (legacy role remains 'Manager'; authority via dynamic BusinessOwner)
  await tx.execute(sql`
    INSERT INTO "staff_users" (
      "id", "tenant_id", "name", "email", "phone", "role", "is_active",
      "supabase_user_id", "is_email_verified", "is_phone_verified", "requires_verification"
    ) VALUES (
      ${staffUserId}::uuid,
      ${tenantId}::uuid,
      ${ownerName},
      ${ownerEmail},
      ${input.initialOwner.phone ?? null},
      'Manager',
      true,
      ${ownerSupabaseId}::uuid,
      true,
      false,
      false
    )
  `);

  // 6. Assign initial owner to initial outlet
  await tx.execute(sql`
    INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id")
    VALUES (${tenantId}::uuid, ${staffUserId}::uuid, ${outletId}::uuid)
    ON CONFLICT DO NOTHING
  `);

  // 7. Grant tenant-wide (outlet_id = NULL) active dynamic BusinessOwner role assignment
  await tx.execute(sql`
    INSERT INTO "staff_role_assignments" (
      "tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status", "assigned_by"
    ) VALUES (
      ${tenantId}::uuid, ${staffUserId}::uuid, ${boTpl.id}::uuid, NULL, 'active', ${staffUserId}::uuid
    )
  `);

  // 8. Record immutable audit entry
  await tx.execute(sql`
    INSERT INTO "role_audit_logs" (
      "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
    ) VALUES (
      ${tenantId}::uuid,
      ${outletId}::uuid,
      'tenant_onboarded',
      ${staffUserId}::uuid,
      ${tenantId}::uuid,
      ${JSON.stringify({
        mode: input.mode,
        initiating_actor_id: input.actorId,
        tenant_slug: tenantSlug,
        tenant_status: desiredStatus,
        business_owner_role_template_id: boTpl.id,
        templates_ensured: rbacRes.templatesEnsured,
        grants_inserted: rbacRes.grantsInserted,
      })}
    )
  `);

  return {
    tenantId,
    tenantSlug,
    tenantStatus: desiredStatus,
    outletId,
    staffUserId,
    businessOwnerRoleTemplateId: boTpl.id,
    templatesEnsured: rbacRes.templatesEnsured,
    grantsInserted: rbacRes.grantsInserted,
    idempotentReplay: false,
  };
}

/**
 * Self-service onboarding entry point using a server-verified Supabase JWT.
 * Never trusts client-submitted email_verified flags and enforces PendingApproval (B-03/DEC-029).
 */
export async function selfServiceOnboardTenantOperation(
  onboardingDb: AnyDrizzleDb | undefined,
  verifiedJwt: VerifiedSupabaseJwt,
  params: {
    tenantName: string;
    tenantSlug: string;
    outletName: string;
    ownerName: string;
    timezone?: string | undefined;
    currency?: string | undefined;
  },
): Promise<ProvisionTenantResult> {
  const emailVerified = verifiedJwt.rawClaims?.email_verified === true;
  if (!emailVerified) {
    throw new DomainError(
      'unverified_identity',
      'Self-service onboarding requires a confirmed Supabase Auth email',
      403,
    );
  }
  if (!verifiedJwt.email) {
    throw new DomainError('invalid_owner_email', 'Verified JWT is missing email claim', 400);
  }

  return await withOnboardingTransaction(onboardingDb, async (tx) => {
    return await provisionTenantAtomic(tx, {
      tenantName: params.tenantName,
      tenantSlug: params.tenantSlug,
      outletName: params.outletName,
      timezone: params.timezone,
      currency: params.currency,
      mode: 'self_service',
      actorId: verifiedJwt.sub,
      targetStatus: 'PendingApproval',
      initialOwner: {
        supabaseUserId: verifiedJwt.sub,
        email: verifiedJwt.email!,
        name: params.ownerName,
        emailVerified: true,
      },
    });
  });
}

/**
 * Fail-closed guard for manual platform onboarding until a genuine PlatformOperatorToken
 * verifier (distinct audience, issuer, signature, expiry, MFA claims, platform role)
 * is implemented and verified.
 */
export function assertPlatformOperatorAuthConfigured(): never {
  throw new DomainError(
    'platform_operator_auth_unconfigured',
    'Manual platform onboarding route cannot be exposed until PlatformOperatorToken verification (MFA + platform audience) is implemented.',
    501,
  );
}
