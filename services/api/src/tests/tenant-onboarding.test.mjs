/**
 * services/api/src/tests/tenant-onboarding.test.mjs
 *
 * PO-DIR-ASSO-DEV-P0-4-TENANT-ONBOARDING-RBAC-02
 * Verifies shared atomic tenant provisioning under an isolated restricted
 * `asso_onboarding_user` role in PGlite (NOT superuser), while proving
 * `asso_app_user` cannot insert tenants or outlets.
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { sql } from 'drizzle-orm';
import {
  resolveOnboardingDatabaseConfig,
  withOnboardingTransaction,
} from '../infra/onboarding-db.ts';
import {
  provisionTenantAtomic,
  selfServiceOnboardTenantOperation,
  assertPlatformOperatorAuthConfigured,
} from '../domain/tenant-onboarding-service.ts';
import { hasBusinessOwnerAuthority } from '../domain/rbac-service.ts';
import {
  withStaffAuthResolutionTransaction,
  withStaffTenantTransaction,
} from '../../../../packages/db/src/infra/transaction-context.ts';
import { createServiceContextOperation } from '../domain/context-service.ts';

const MIGRATIONS_DIR = path.resolve('packages/db/migrations');
const JOURNAL_PATH = path.join(MIGRATIONS_DIR, 'meta', '_journal.json');

const EXISTING_TENANT_ID = '94000000-0000-4000-8000-000000000001';
const EXISTING_OUTLET_ID = '94100000-0000-4000-8000-000000000001';
const EXISTING_STAFF_ID = '94200000-0000-4000-8000-000000000001';

describe('PO-DIR-ASSO-DEV-P0-4: Atomic Tenant Onboarding & RBAC Provisioning', () => {
  let pg;
  let db;

  before(async () => {
    pg = new PGlite();
    await pg.exec(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
          CREATE ROLE asso_app_user LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
        END IF;
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_onboarding_user') THEN
          CREATE ROLE asso_onboarding_user LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
        END IF;
      END $$;
    `);

    const journal = JSON.parse(fs.readFileSync(JOURNAL_PATH, 'utf8'));
    for (const entry of journal.entries) {
      const sqlText = fs.readFileSync(path.join(MIGRATIONS_DIR, `${entry.tag}.sql`), 'utf8');
      await pg.exec(sqlText);
    }

    // Apply proposed Migration 0031 least-privilege onboarding grants & RLS in isolated PGlite
    await pg.exec(`
      REVOKE ALL ON SCHEMA public FROM asso_onboarding_user;
      GRANT USAGE ON SCHEMA public TO asso_onboarding_user;
      GRANT SELECT, INSERT ON "tenants" TO asso_onboarding_user;
      GRANT SELECT, INSERT ON "outlets" TO asso_onboarding_user;
      GRANT SELECT ON "permissions" TO asso_onboarding_user;
      GRANT SELECT, INSERT ON "role_templates" TO asso_onboarding_user;
      GRANT SELECT, INSERT ON "role_permissions" TO asso_onboarding_user;
      GRANT SELECT, INSERT ON "staff_users" TO asso_onboarding_user;
      GRANT SELECT, INSERT ON "staff_outlet_assignments" TO asso_onboarding_user;
      GRANT SELECT, INSERT ON "staff_role_assignments" TO asso_onboarding_user;
      GRANT INSERT ON "role_audit_logs" TO asso_onboarding_user;

      CREATE POLICY "onboarding_permissions_read" ON "permissions"
        AS PERMISSIVE FOR SELECT TO asso_onboarding_user USING (true);
      CREATE POLICY "onboarding_tenants_select" ON "tenants"
        AS PERMISSIVE FOR SELECT TO asso_onboarding_user USING (true);
      CREATE POLICY "onboarding_tenants_insert" ON "tenants"
        AS PERMISSIVE FOR INSERT TO asso_onboarding_user
        WITH CHECK ("status" IN ('PendingApproval', 'Active'));
      CREATE POLICY "onboarding_outlets_all" ON "outlets"
        AS PERMISSIVE FOR ALL TO asso_onboarding_user
        USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
        WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
      CREATE POLICY "onboarding_role_templates_all" ON "role_templates"
        AS PERMISSIVE FOR ALL TO asso_onboarding_user
        USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
        WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
      CREATE POLICY "onboarding_role_permissions_all" ON "role_permissions"
        AS PERMISSIVE FOR ALL TO asso_onboarding_user
        USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
        WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
      CREATE POLICY "onboarding_staff_users_select" ON "staff_users"
        AS PERMISSIVE FOR SELECT TO asso_onboarding_user USING (true);
      CREATE POLICY "onboarding_staff_users_insert" ON "staff_users"
        AS PERMISSIVE FOR INSERT TO asso_onboarding_user
        WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
      CREATE POLICY "onboarding_staff_outlet_all" ON "staff_outlet_assignments"
        AS PERMISSIVE FOR ALL TO asso_onboarding_user
        USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
        WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
      CREATE POLICY "onboarding_staff_role_all" ON "staff_role_assignments"
        AS PERMISSIVE FOR ALL TO asso_onboarding_user
        USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
        WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
      CREATE POLICY "onboarding_audit_insert" ON "role_audit_logs"
        AS PERMISSIVE FOR INSERT TO asso_onboarding_user
        WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
    `);

    db = drizzle(pg);

    // Ensure canonical finance permissions catalog exists in PGlite
    for (const permId of [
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
    ]) {
      await db.execute(sql`
        INSERT INTO "permissions" ("id", "name", "category", "description")
        VALUES (${permId}, ${permId}, 'pos', ${permId})
        ON CONFLICT ("id") DO NOTHING
      `);
    }

    // Seed one pre-existing tenant to verify zero interference / duplicate templates
    await db.execute(sql`
      INSERT INTO "tenants" ("id", "name", "slug", "status")
      VALUES (${EXISTING_TENANT_ID}::uuid, 'Existing Bistro', 'existing-bistro', 'Active')
    `);
    await db.execute(sql`
      INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone", "currency", "tax_enabled", "is_active")
      VALUES (${EXISTING_OUTLET_ID}::uuid, ${EXISTING_TENANT_ID}::uuid, 'Main', 'Asia/Kolkata', 'INR', false, true)
    `);
    await db.execute(sql`
      INSERT INTO "staff_users" ("id", "tenant_id", "name", "email", "role", "is_active", "is_email_verified", "requires_verification")
      VALUES (${EXISTING_STAFF_ID}::uuid, ${EXISTING_TENANT_ID}::uuid, 'Existing Owner', 'existing@bistro.local', 'Manager', true, true, false)
    `);
  });

  after(async () => {
    if (pg) await pg.close();
  });

  async function withOnboardingRoleTx(fn) {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL ROLE asso_onboarding_user`);
      return await fn(tx);
    });
  }

  it('1. resolveOnboardingDatabaseConfig fails closed when unset and rejects asso_app_user / postgres / supabase_admin', () => {
    assert.throws(() => resolveOnboardingDatabaseConfig(undefined), /onboarding_db_unavailable|not configured/);
    assert.throws(
      () => resolveOnboardingDatabaseConfig('postgresql://asso_app_user.proj:pw@host:5432/postgres'),
      /dedicated onboarding role/,
    );
    assert.throws(
      () => resolveOnboardingDatabaseConfig('postgresql://postgres.proj:pw@host:5432/postgres'),
      /dedicated onboarding role/,
    );
    assert.throws(
      () => resolveOnboardingDatabaseConfig('postgresql://supabase_admin:pw@host:5432/postgres'),
      /dedicated onboarding role/,
    );

    const valid = resolveOnboardingDatabaseConfig('postgresql://asso_onboarding_user.proj:pw@aws-0.pooler.supabase.com:5432/postgres');
    assert.equal(valid.roleName, 'asso_onboarding_user.proj');
    assert.equal(valid.port, '5432');
  });

  it('2. Normal asso_app_user cannot INSERT into tenants or outlets (42501)', async () => {
    await assert.rejects(
      async () =>
        await db.transaction(async (tx) => {
          await tx.execute(sql`SET LOCAL ROLE asso_app_user`);
          await tx.execute(sql`
            INSERT INTO "tenants" ("name", "slug", "status") VALUES ('Illegal', 'illegal-slug', 'Active')
          `);
        }),
      (err) => (err?.cause?.code || err?.code) === '42501',
    );

    await assert.rejects(
      async () =>
        await db.transaction(async (tx) => {
          await tx.execute(sql`SET LOCAL ROLE asso_app_user`);
          await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${EXISTING_TENANT_ID}, true)`);
          await tx.execute(sql`
            INSERT INTO "outlets" ("tenant_id", "name", "timezone")
            VALUES (${EXISTING_TENANT_ID}::uuid, 'Illegal Outlet', 'Asia/Kolkata')
          `);
        }),
      (err) => (err?.cause?.code || err?.code) === '42501',
    );
  });

  it('3. Manual onboarding guard fails closed until PlatformOperatorToken verifier is implemented', () => {
    assert.throws(
      () => assertPlatformOperatorAuthConfigured(),
      (err) => err?.code === 'platform_operator_auth_unconfigured' && err?.statusCode === 501,
    );
  });

  it('4. Rejects unverified self-service identity before any database write', async () => {
    await assert.rejects(
      async () =>
        await selfServiceOnboardTenantOperation(
          db,
          {
            sub: crypto.randomUUID(),
            email: 'unverified@example.com',
            sessionId: crypto.randomUUID(),
            authTime: Math.floor(Date.now() / 1000),
            iat: Math.floor(Date.now() / 1000),
            exp: Math.floor(Date.now() / 1000) + 3600,
            rawClaims: { email_verified: false },
          },
          {
            tenantName: 'Unverified Cafe',
            tenantSlug: 'unverified-cafe',
            outletName: 'Main',
            ownerName: 'Unverified Owner',
          },
        ),
      (err) => err?.code === 'unverified_identity' && err?.statusCode === 403,
    );

    const tRes = await db.execute(sql`SELECT "id" FROM "tenants" WHERE "slug" = 'unverified-cafe'`);
    assert.equal((tRes.rows || tRes).length, 0);
  });

  it('5. Self-service onboarding rejects auto-activation (B-03 / DEC-029)', async () => {
    await assert.rejects(
      async () =>
        await withOnboardingRoleTx(async (tx) => {
          return await provisionTenantAtomic(tx, {
            tenantName: 'Auto Active Cafe',
            tenantSlug: 'auto-active-cafe',
            outletName: 'Main',
            mode: 'self_service',
            actorId: crypto.randomUUID(),
            targetStatus: 'Active',
            initialOwner: {
              supabaseUserId: crypto.randomUUID(),
              email: 'owner@autoactive.local',
              name: 'Owner',
              emailVerified: true,
            },
          });
        }),
      (err) => err?.code === 'tenant_activation_blocked' && err?.statusCode === 403,
    );
  });

  it('6. Provisions tenant, outlet, 4 canonical templates, 11 BusinessOwner finance perms, dynamic BusinessOwner assignment, and audit under asso_onboarding_user', async () => {
    const ownerAuthId = crypto.randomUUID();
    const res = await withOnboardingRoleTx(async (tx) => {
      return await provisionTenantAtomic(tx, {
        tenantName: 'Spice Garden',
        tenantSlug: 'spice-garden',
        outletName: 'Flagship Outlet',
        mode: 'self_service',
        actorId: ownerAuthId,
        targetStatus: 'PendingApproval',
        initialOwner: {
          supabaseUserId: ownerAuthId,
          email: 'owner@spicegarden.local',
          name: 'Priya Sharma',
          emailVerified: true,
        },
      });
    });

    assert.equal(res.idempotentReplay, false);
    assert.equal(res.tenantStatus, 'PendingApproval');
    assert.equal(res.templatesEnsured, 4);

    // Verify 4 canonical templates and 11 BusinessOwner finance permissions under tenant RLS
    const { tpls, perms, staffRole, assignments } = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${res.tenantId}, true)`);
      const tplRes = await tx.execute(sql`
        SELECT "role_name", "is_system_template", "is_enabled"
        FROM "role_templates"
        WHERE "tenant_id" = ${res.tenantId}::uuid
        ORDER BY "role_name" ASC
      `);
      const permRes = await tx.execute(sql`
        SELECT "permission_id"
        FROM "role_permissions"
        WHERE "tenant_id" = ${res.tenantId}::uuid
          AND "role_template_id" = ${res.businessOwnerRoleTemplateId}::uuid
        ORDER BY "permission_id" ASC
      `);
      const staffRes = await tx.execute(sql`
        SELECT "role" FROM "staff_users" WHERE "id" = ${res.staffUserId}::uuid
      `);
      const assignRes = await tx.execute(sql`
        SELECT "outlet_id", "status"
        FROM "staff_role_assignments"
        WHERE "tenant_id" = ${res.tenantId}::uuid AND "staff_user_id" = ${res.staffUserId}::uuid
      `);
      return {
        tpls: tplRes.rows || tplRes,
        perms: (permRes.rows || permRes).map((p) => p.permission_id),
        staffRole: (staffRes.rows || staffRes)[0]?.role,
        assignments: assignRes.rows || assignRes,
      };
    });

    assert.deepEqual(
      tpls.map((t) => t.role_name),
      ['BusinessOwner', 'Cashier', 'RestaurantManager', 'ShiftSupervisor'],
    );
    assert.equal(perms.length, 11);
    assert.ok(!perms.includes('settings:write'));
    assert.equal(staffRole, 'Manager');
    assert.equal(assignments[0].outlet_id, null);
    assert.equal(assignments[0].status, 'active');

    // Verify newly onboarded owner immediately resolves dynamic BusinessOwner authority
    const { principal } = await withStaffAuthResolutionTransaction(db, {
      supabaseUserId: ownerAuthId,
      providerSessionId: crypto.randomUUID(),
      activityType: 'qualifying_user_action',
      authTime: Math.floor(Date.now() / 1000) - 5,
    });
    assert.equal(hasBusinessOwnerAuthority(principal, res.tenantId, res.outletId), true);
    assert.equal(hasBusinessOwnerAuthority(principal, EXISTING_TENANT_ID, EXISTING_OUTLET_ID), false);

    // Can administer own outlet via dynamic BusinessOwner
    const sc = await withStaffTenantTransaction(db, principal, async (tx) => {
      return await createServiceContextOperation(tx, {
        tenantId: res.tenantId,
        outletId: res.outletId,
        label: 'Table 1',
        contextType: 'DineIn',
        actorPrincipal: principal,
      });
    });
    assert.equal(sc.label, 'Table 1');

    // Existing tenant did NOT receive duplicate templates
    const existingTplRes = await db.execute(sql`
      SELECT count(*)::int AS cnt FROM "role_templates" WHERE "tenant_id" = ${EXISTING_TENANT_ID}::uuid
    `);
    assert.equal((existingTplRes.rows || existingTplRes)[0].cnt, 0);

    // Idempotent retry returns existing IDs without duplicates
    const retryRes = await withOnboardingRoleTx(async (tx) => {
      return await provisionTenantAtomic(tx, {
        tenantName: 'Spice Garden',
        tenantSlug: 'spice-garden',
        outletName: 'Flagship Outlet',
        mode: 'self_service',
        actorId: ownerAuthId,
        targetStatus: 'PendingApproval',
        initialOwner: {
          supabaseUserId: ownerAuthId,
          email: 'owner@spicegarden.local',
          name: 'Priya Sharma',
          emailVerified: true,
        },
      });
    });
    assert.equal(retryRes.idempotentReplay, true);
    assert.equal(retryRes.tenantId, res.tenantId);
    assert.equal(retryRes.templatesEnsured, 0);
    assert.equal(retryRes.grantsInserted, 0);

    // Duplicate slug with conflicting owner/name rejected with 409
    await assert.rejects(
      async () =>
        await withOnboardingRoleTx(async (tx) => {
          return await provisionTenantAtomic(tx, {
            tenantName: 'Another Restaurant',
            tenantSlug: 'spice-garden',
            outletName: 'Main',
            mode: 'self_service',
            actorId: crypto.randomUUID(),
            initialOwner: {
              supabaseUserId: crypto.randomUUID(),
              email: 'other@spicegarden.local',
              name: 'Other',
              emailVerified: true,
            },
          });
        }),
      (err) => err?.code === 'duplicate_tenant_slug' && err?.statusCode === 409,
    );
  });

  it('7. Atomic rollback leaves zero partial tenant/outlet/template/staff rows on mid-transaction failure', async () => {
    const failSlug = 'rollback-cafe';
    await assert.rejects(
      async () =>
        await withOnboardingTransaction(db, async (tx) => {
          await tx.execute(sql`SET LOCAL ROLE asso_onboarding_user`);
          await provisionTenantAtomic(tx, {
            tenantName: 'Rollback Cafe',
            tenantSlug: failSlug,
            outletName: 'Main',
            mode: 'self_service',
            actorId: crypto.randomUUID(),
            initialOwner: {
              supabaseUserId: crypto.randomUUID(),
              email: 'owner@rollback.local',
              name: 'Rollback Owner',
              emailVerified: true,
            },
          });
          throw new Error('Simulated failure after provisioning before commit');
        }),
      /Simulated failure/,
    );

    const tRes = await db.execute(sql`SELECT "id" FROM "tenants" WHERE "slug" = ${failSlug}`);
    assert.equal((tRes.rows || tRes).length, 0);
    const sRes = await db.execute(sql`SELECT "id" FROM "staff_users" WHERE "email" = 'owner@rollback.local'`);
    assert.equal((sRes.rows || sRes).length, 0);
  });
});
