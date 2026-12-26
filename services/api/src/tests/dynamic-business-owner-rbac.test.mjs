/**
 * services/api/src/tests/dynamic-business-owner-rbac.test.mjs
 *
 * PO-DIR-ASSO-DEV-DYNAMIC-RBAC-FIX-01
 * Verifies dynamic BusinessOwner authorization resolution without modifying
 * legacy staff_users.role or weakening tenant/outlet/revocation/template checks.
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
  withStaffAuthResolutionTransaction,
  withStaffCookieAuthResolutionTransaction,
  withStaffTenantTransaction,
} from '../../../../packages/db/src/infra/transaction-context.ts';
import { createServiceContextOperation } from '../domain/context-service.ts';
import { authorize, hasBusinessOwnerAuthority } from '../domain/rbac-service.ts';

const MIGRATIONS_DIR = path.resolve('packages/db/migrations');
const JOURNAL_PATH = path.join(MIGRATIONS_DIR, 'meta', '_journal.json');

const TENANT_A = '91000000-0000-4000-8000-000000000001';
const TENANT_B = '91000000-0000-4000-8000-000000000002';

const OUTLET_A1 = '91100000-0000-4000-8000-000000000001';
const OUTLET_A2 = '91100000-0000-4000-8000-000000000002';
const OUTLET_B1 = '91100000-0000-4000-8000-000000000003';

const ALICE_ID = '91200000-0000-4000-8000-000000000001';
const ALICE_AUTH_ID = '91300000-0000-4000-8000-000000000001';

const OUTLET_BO_ID = '91200000-0000-4000-8000-000000000002';
const OUTLET_BO_AUTH_ID = '91300000-0000-4000-8000-000000000002';

const REVOKED_BO_ID = '91200000-0000-4000-8000-000000000003';
const REVOKED_BO_AUTH_ID = '91300000-0000-4000-8000-000000000003';

const DISABLED_BO_ID = '91200000-0000-4000-8000-000000000004';
const DISABLED_BO_AUTH_ID = '91300000-0000-4000-8000-000000000004';

const PLAIN_MGR_ID = '91200000-0000-4000-8000-000000000005';
const PLAIN_MGR_AUTH_ID = '91300000-0000-4000-8000-000000000005';

const CUSTOM_BO_ID = '91200000-0000-4000-8000-000000000006';
const CUSTOM_BO_AUTH_ID = '91300000-0000-4000-8000-000000000006';

const TENANT_B_BO_ID = '91200000-0000-4000-8000-000000000007';
const TENANT_B_BO_AUTH_ID = '91300000-0000-4000-8000-000000000007';

const FINANCE_PERMS_11 = [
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
];

describe('PO-DIR-ASSO-DEV-DYNAMIC-RBAC-FIX-01: Dynamic BusinessOwner RBAC Resolution', () => {
  let pg;
  let db;

  before(async () => {
    pg = new PGlite();
    await pg.exec(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
          CREATE ROLE asso_app_user LOGIN;
        END IF;
      END $$;
    `);
    const journal = JSON.parse(fs.readFileSync(JOURNAL_PATH, 'utf8'));
    for (const entry of journal.entries) {
      const sqlText = fs.readFileSync(path.join(MIGRATIONS_DIR, `${entry.tag}.sql`), 'utf8');
      await pg.exec(sqlText);
    }
    db = drizzle(pg);

    // Seed Tenants & Outlets
    await db.execute(sql`
      INSERT INTO "tenants" ("id", "name", "slug", "status") VALUES
        (${TENANT_A}::uuid, 'Tenant A', 'tenant-a-dyn', 'active'),
        (${TENANT_B}::uuid, 'Tenant B', 'tenant-b-dyn', 'active')
    `);
    await db.execute(sql`
      INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone", "currency", "tax_enabled", "is_active") VALUES
        (${OUTLET_A1}::uuid, ${TENANT_A}::uuid, 'Outlet A1', 'Asia/Kolkata', 'INR', false, true),
        (${OUTLET_A2}::uuid, ${TENANT_A}::uuid, 'Outlet A2', 'Asia/Kolkata', 'INR', false, true),
        (${OUTLET_B1}::uuid, ${TENANT_B}::uuid, 'Outlet B1', 'Asia/Kolkata', 'INR', false, true)
    `);

    // Seed Staff Users (all legacy role = 'Manager' to prove legacy role is not elevated)
    await db.execute(sql`
      INSERT INTO "staff_users" ("id", "tenant_id", "name", "email", "role", "is_active", "supabase_user_id", "is_email_verified", "requires_verification") VALUES
        (${ALICE_ID}::uuid, ${TENANT_A}::uuid, 'Alice', 'alice@a.local', 'Manager', true, ${ALICE_AUTH_ID}::uuid, true, false),
        (${OUTLET_BO_ID}::uuid, ${TENANT_A}::uuid, 'Outlet BO', 'outletbo@a.local', 'Manager', true, ${OUTLET_BO_AUTH_ID}::uuid, true, false),
        (${REVOKED_BO_ID}::uuid, ${TENANT_A}::uuid, 'Revoked BO', 'revokedbo@a.local', 'Manager', true, ${REVOKED_BO_AUTH_ID}::uuid, true, false),
        (${DISABLED_BO_ID}::uuid, ${TENANT_A}::uuid, 'Disabled BO', 'disabledbo@a.local', 'Manager', true, ${DISABLED_BO_AUTH_ID}::uuid, true, false),
        (${PLAIN_MGR_ID}::uuid, ${TENANT_A}::uuid, 'Plain Mgr', 'plainmgr@a.local', 'Manager', true, ${PLAIN_MGR_AUTH_ID}::uuid, true, false),
        (${CUSTOM_BO_ID}::uuid, ${TENANT_A}::uuid, 'Custom BO', 'custombo@a.local', 'Manager', true, ${CUSTOM_BO_AUTH_ID}::uuid, true, false),
        (${TENANT_B_BO_ID}::uuid, ${TENANT_B}::uuid, 'Tenant B BO', 'bo@b.local', 'Manager', true, ${TENANT_B_BO_AUTH_ID}::uuid, true, false)
    `);

    for (const [sid, tid] of [
      [ALICE_ID, TENANT_A],
      [OUTLET_BO_ID, TENANT_A],
      [REVOKED_BO_ID, TENANT_A],
      [DISABLED_BO_ID, TENANT_A],
      [PLAIN_MGR_ID, TENANT_A],
      [CUSTOM_BO_ID, TENANT_A],
    ]) {
      await db.execute(sql`
        INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id")
        VALUES (${tid}::uuid, ${sid}::uuid, ${OUTLET_A1}::uuid), (${tid}::uuid, ${sid}::uuid, ${OUTLET_A2}::uuid)
      `);
    }
    await db.execute(sql`
      INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id")
      VALUES (${TENANT_B}::uuid, ${TENANT_B_BO_ID}::uuid, ${OUTLET_B1}::uuid)
    `);

    // Ensure 11 finance permissions exist in permissions catalog
    for (const permId of FINANCE_PERMS_11) {
      await db.execute(sql`
        INSERT INTO "permissions" ("id", "name", "category", "description")
        VALUES (${permId}, ${permId}, 'pos', ${permId})
        ON CONFLICT ("id") DO NOTHING
      `);
    }

    // Seed Role Templates:
    const TPL_A_BO = '91400000-0000-4000-8000-000000000001';
    const TPL_A_BO_DISABLED = '91400000-0000-4000-8000-000000000002';
    const TPL_A_CUSTOM_BO = '91400000-0000-4000-8000-000000000003';
    const TPL_B_BO = '91400000-0000-4000-8000-000000000004';

    await db.execute(sql`
      INSERT INTO "role_templates" ("id", "tenant_id", "role_name", "description", "role_type", "is_system_template", "is_enabled") VALUES
        (${TPL_A_BO}::uuid, ${TENANT_A}::uuid, 'BusinessOwner', 'System BO', 'system', true, true),
        (${TPL_A_BO_DISABLED}::uuid, ${TENANT_A}::uuid, 'Business Owner', 'Disabled BO', 'system', true, false),
        (${TPL_A_CUSTOM_BO}::uuid, ${TENANT_A}::uuid, 'BusinessOwner_Custom', 'Custom non-system', 'custom', false, true),
        (${TPL_B_BO}::uuid, ${TENANT_B}::uuid, 'BusinessOwner', 'Tenant B BO', 'system', true, true)
    `);

    for (const permId of FINANCE_PERMS_11) {
      await db.execute(sql`
        INSERT INTO "role_permissions" ("tenant_id", "role_template_id", "permission_id")
        VALUES (${TENANT_A}::uuid, ${TPL_A_BO}::uuid, ${permId})
      `);
    }

    // Seed Role Assignments:
    // 1. Alice: tenant-wide active system BusinessOwner (outlet_id IS NULL)
    await db.execute(sql`
      INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status", "assigned_by")
      VALUES (${TENANT_A}::uuid, ${ALICE_ID}::uuid, ${TPL_A_BO}::uuid, NULL, 'active', ${ALICE_ID}::uuid)
    `);
    // 2. Outlet BO: outlet-scoped system BusinessOwner (OUTLET_A1 only)
    await db.execute(sql`
      INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status", "assigned_by")
      VALUES (${TENANT_A}::uuid, ${OUTLET_BO_ID}::uuid, ${TPL_A_BO}::uuid, ${OUTLET_A1}::uuid, 'active', ${ALICE_ID}::uuid)
    `);
    // 3. Revoked BO: revoked_at set
    await db.execute(sql`
      INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status", "assigned_by", "revoked_at")
      VALUES (${TENANT_A}::uuid, ${REVOKED_BO_ID}::uuid, ${TPL_A_BO}::uuid, NULL, 'revoked', ${ALICE_ID}::uuid, NOW())
    `);
    // 4. Disabled BO: assigned to disabled system BusinessOwner template
    await db.execute(sql`
      INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status", "assigned_by")
      VALUES (${TENANT_A}::uuid, ${DISABLED_BO_ID}::uuid, ${TPL_A_BO_DISABLED}::uuid, NULL, 'active', ${ALICE_ID}::uuid)
    `);
    // 5. Custom non-system template
    await db.execute(sql`
      INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status", "assigned_by")
      VALUES (${TENANT_A}::uuid, ${CUSTOM_BO_ID}::uuid, ${TPL_A_CUSTOM_BO}::uuid, NULL, 'active', ${ALICE_ID}::uuid)
    `);
    // 6. Tenant B BO
    await db.execute(sql`
      INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status", "assigned_by")
      VALUES (${TENANT_B}::uuid, ${TENANT_B_BO_ID}::uuid, ${TPL_B_BO}::uuid, NULL, 'active', ${TENANT_B_BO_ID}::uuid)
    `);
  });

  after(async () => {
    if (pg) await pg.close();
  });

  async function resolvePrincipal(authId, suffix) {
    const providerSessionId = crypto.randomUUID();
    const { principal, session } = await withStaffAuthResolutionTransaction(db, {
      supabaseUserId: authId,
      providerSessionId,
      activityType: 'qualifying_user_action',
      authTime: Math.floor(Date.now() / 1000) - 10,
    });
    return { principal, session, suffix };
  }

  it('1. Alice with active tenant-wide dynamic BusinessOwner assignment can create service contexts across outlets', async () => {
    const { principal } = await resolvePrincipal(ALICE_AUTH_ID, '1');
    assert.equal(principal.role, 'Manager');
    assert.ok(principal.roles?.includes('BusinessOwner'));
    assert.equal(hasBusinessOwnerAuthority(principal, TENANT_A, OUTLET_A1), true);
    assert.equal(hasBusinessOwnerAuthority(principal, TENANT_A), true);

    const ctx1 = await withStaffTenantTransaction(db, principal, async (tx) => {
      return createServiceContextOperation(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_A1,
        label: 'Dyn Table 1',
        contextType: 'DineIn',
        actorPrincipal: principal,
      });
    });
    assert.equal(ctx1.label, 'Dyn Table 1');

    const ctx2 = await withStaffTenantTransaction(db, principal, async (tx) => {
      return createServiceContextOperation(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_A2,
        label: 'Dyn Table 2',
        contextType: 'DineIn',
        actorPrincipal: principal,
      });
    });
    assert.equal(ctx2.label, 'Dyn Table 2');
  });

  it('2. Outlet-scoped BusinessOwner assignment can administer its assigned outlet but NOT another outlet or tenant-wide scope', async () => {
    const { principal } = await resolvePrincipal(OUTLET_BO_AUTH_ID, '2');
    assert.ok(!principal.roles?.includes('BusinessOwner'), 'Outlet-scoped BO must not appear in tenant-wide roles[]');
    assert.equal(hasBusinessOwnerAuthority(principal, TENANT_A), false);
    assert.equal(hasBusinessOwnerAuthority(principal, TENANT_A, OUTLET_A2), false);
    assert.equal(hasBusinessOwnerAuthority(principal, TENANT_A, OUTLET_A1), true);

    // Allowed on OUTLET_A1
    const ctx = await withStaffTenantTransaction(db, principal, async (tx) => {
      return createServiceContextOperation(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_A1,
        label: 'OutletScoped OK',
        contextType: 'DineIn',
        actorPrincipal: principal,
      });
    });
    assert.equal(ctx.label, 'OutletScoped OK');

    // Denied on OUTLET_A2
    await assert.rejects(
      async () =>
        await withStaffTenantTransaction(db, principal, async (tx) => {
          return createServiceContextOperation(tx, {
            tenantId: TENANT_A,
            outletId: OUTLET_A2,
            label: 'OutletScoped Denied',
            contextType: 'DineIn',
            actorPrincipal: principal,
          });
        }),
      (err) => err?.statusCode === 403,
    );
  });

  it('3. Revoked BusinessOwner assignment does not grant authority', async () => {
    const { principal } = await resolvePrincipal(REVOKED_BO_AUTH_ID, '3');
    assert.equal(hasBusinessOwnerAuthority(principal, TENANT_A, OUTLET_A1), false);
    await assert.rejects(
      async () =>
        await withStaffTenantTransaction(db, principal, async (tx) => {
          return createServiceContextOperation(tx, {
            tenantId: TENANT_A,
            outletId: OUTLET_A1,
            label: 'Revoked Denied',
            contextType: 'DineIn',
            actorPrincipal: principal,
          });
        }),
      (err) => err?.statusCode === 403,
    );
  });

  it('4. Disabled BusinessOwner template does not grant authority', async () => {
    const { principal } = await resolvePrincipal(DISABLED_BO_AUTH_ID, '4');
    assert.equal(hasBusinessOwnerAuthority(principal, TENANT_A, OUTLET_A1), false);
    await assert.rejects(
      async () =>
        await withStaffTenantTransaction(db, principal, async (tx) => {
          return createServiceContextOperation(tx, {
            tenantId: TENANT_A,
            outletId: OUTLET_A1,
            label: 'Disabled Denied',
            contextType: 'DineIn',
            actorPrincipal: principal,
          });
        }),
      (err) => err?.statusCode === 403,
    );
  });

  it('5. Ordinary Manager without required permission is denied', async () => {
    const { principal } = await resolvePrincipal(PLAIN_MGR_AUTH_ID, '5');
    assert.equal(hasBusinessOwnerAuthority(principal, TENANT_A, OUTLET_A1), false);
    await assert.rejects(
      async () =>
        await withStaffTenantTransaction(db, principal, async (tx) => {
          return createServiceContextOperation(tx, {
            tenantId: TENANT_A,
            outletId: OUTLET_A1,
            label: 'Plain Mgr Denied',
            contextType: 'DineIn',
            actorPrincipal: principal,
          });
        }),
      (err) => err?.statusCode === 403,
    );
  });

  it('6. Cross-tenant BusinessOwner assignment cannot grant access to Tenant A', async () => {
    const { principal } = await resolvePrincipal(TENANT_B_BO_AUTH_ID, '6');
    assert.equal(hasBusinessOwnerAuthority(principal, TENANT_A, OUTLET_A1), false);
    await assert.rejects(
      async () =>
        await withStaffTenantTransaction(db, principal, async (tx) => {
          return createServiceContextOperation(tx, {
            tenantId: TENANT_A,
            outletId: OUTLET_A1,
            label: 'Cross Tenant Denied',
            contextType: 'DineIn',
            actorPrincipal: principal,
          });
        }),
      (err) => err?.statusCode === 403 || err?.code === 'outlet_access_denied',
    );
  });

  it('7. Existing 11 finance permissions remain unchanged (no settings:write added)', async () => {
    const res = await db.execute(sql`
      SELECT "permission_id"
      FROM "role_permissions"
      WHERE "role_template_id" = '91400000-0000-4000-8000-000000000001'::uuid
      ORDER BY "permission_id" ASC
    `);
    const perms = (res.rows || res).map((r) => r.permission_id);
    assert.equal(perms.length, 11);
    assert.ok(!perms.includes('settings:write'));
    assert.deepEqual(perms, [...FINANCE_PERMS_11].sort());
  });

  it('8. Legacy staff_users.role = Manager remains unchanged', async () => {
    const res = await db.execute(sql`
      SELECT "role" FROM "staff_users" WHERE "id" = ${ALICE_ID}::uuid
    `);
    assert.equal((res.rows || res)[0].role, 'Manager');
  });

  it('9. trg_staff_users_protect_role remains enabled and blocks role tampering', async () => {
    const trgRes = await db.execute(sql`
      SELECT "tgname", "tgenabled"
      FROM pg_trigger
      WHERE tgrelid = 'public.staff_users'::regclass
        AND tgname = 'trg_staff_users_protect_role'
    `);
    const trgRow = (trgRes.rows || trgRes)[0];
    assert.equal(trgRow.tgenabled, 'O');

    await assert.rejects(
      async () => {
        await db.execute(sql`
          UPDATE "staff_users" SET "role" = 'BusinessOwner' WHERE "id" = ${ALICE_ID}::uuid
        `);
      },
      (err) => /staff_users\.role/.test(err?.cause?.message || err?.message || ''),
    );
  });

  it('10. Cookie auth resolution and non-system custom template rejection behave securely', async () => {
    // Non-system template named BusinessOwner_Custom must NOT grant BusinessOwner authority
    const { principal: customPrincipal } = await resolvePrincipal(CUSTOM_BO_AUTH_ID, '10a');
    assert.equal(hasBusinessOwnerAuthority(customPrincipal, TENANT_A, OUTLET_A1), false);

    // Cookie auth resolution also populates dynamic BusinessOwner roles for Alice
    const rawCookie = 'test_opaque_cookie_' + crypto.randomBytes(16).toString('hex');
    const cookieHash = crypto.createHash('sha256').update(rawCookie).digest('hex');
    const { session } = await resolvePrincipal(ALICE_AUTH_ID, '10b');
    await db.execute(sql`
      UPDATE "staff_sessions"
      SET "session_token_hash" = ${cookieHash}
      WHERE "id" = ${session.id}::uuid
    `);

    const cookieResolved = await withStaffCookieAuthResolutionTransaction(db, {
      rawSessionToken: rawCookie,
      activityType: 'passive_polling',
    });
    assert.equal(cookieResolved.principal.role, 'Manager');
    assert.ok(cookieResolved.principal.roles?.includes('BusinessOwner'));
    assert.equal(hasBusinessOwnerAuthority(cookieResolved.principal, TENANT_A, OUTLET_A2), true);

    // Direct authorize(tx, ...) and createServiceContextOperation also honor dynamic BusinessOwner
    const decision = await withStaffTenantTransaction(db, cookieResolved.principal, async (tx) => {
      return authorize(tx, {
        principal: cookieResolved.principal,
        permission: 'pos.notifications.acknowledge',
        tenantId: TENANT_A,
        outletId: OUTLET_A2,
      });
    });
    assert.equal(decision.allowed, true, JSON.stringify(decision));

    const ctxCookie = await withStaffTenantTransaction(db, cookieResolved.principal, async (tx) => {
      return createServiceContextOperation(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_A2,
        label: 'Cookie BO Table',
        contextType: 'DineIn',
        actorPrincipal: cookieResolved.principal,
      });
    });
    assert.equal(ctxCookie.label, 'Cookie BO Table');
  });
});
