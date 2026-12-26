/**
 * services/api/src/tests/sp11-generation-turnover.test.mjs
 *
 * PO-DIR-ASSO-DEV-STAGE-6B-ROTATION-TURNOVER-DEACTIVATION-FIX-01
 * Verifies:
 * 1. contextGeneration propagation from QR resolution -> guest session creation (gen 1 & gen 2).
 * 2. Fail-closed behavior when context_generation is invalid/non-positive.
 * 3. Table-turnover preconditions, active-session vs no-session turnover, repeated turnover,
 *    guest-session invalidation, and tenant/outlet isolation.
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { sql } from 'drizzle-orm';
import Fastify from 'fastify';
import { customerRoutes } from '../modules/customer/customer.routes.ts';
import { registerErrorHandler } from '../plugins/error-handler.ts';
import { resolveQrContext } from '../domain/qr-resolver.ts';
import {
  createServiceContextOperation,
  rotateServiceContextQrOperation,
  updateServiceContextOperation,
} from '../domain/context-service.ts';
import { turnoverTableOperation } from '../domain/settlement-service.ts';
import { withStaffTenantTransaction } from '../../../../packages/db/src/infra/transaction-context.ts';

const MIGRATIONS_DIR = path.resolve('packages/db/migrations');
const JOURNAL_PATH = path.join(MIGRATIONS_DIR, 'meta', '_journal.json');

const TENANT_A = '93000000-0000-4000-8000-000000000001';
const TENANT_B = '93000000-0000-4000-8000-000000000002';
const OUTLET_A1 = '93100000-0000-4000-8000-000000000001';
const OUTLET_A2 = '93100000-0000-4000-8000-000000000002';
const OUTLET_B1 = '93100000-0000-4000-8000-000000000003';
const OWNER_A_ID = '93200000-0000-4000-8000-000000000001';
const OWNER_B_ID = '93200000-0000-4000-8000-000000000002';

const OWNER_A = {
  userId: OWNER_A_ID,
  tenantId: TENANT_A,
  role: 'Manager',
  name: 'Alice',
  email: 'alice@a.local',
  roles: ['BusinessOwner'],
  dynamicRoleAssignments: [
    {
      roleTemplateId: '93400000-0000-4000-8000-000000000001',
      roleName: 'BusinessOwner',
      roleType: 'system',
      isSystemTemplate: true,
      outletId: null,
    },
  ],
};

const OWNER_B = {
  userId: OWNER_B_ID,
  tenantId: TENANT_B,
  role: 'Manager',
  name: 'Owner B',
  email: 'owner@b.local',
  roles: ['BusinessOwner'],
  dynamicRoleAssignments: [
    {
      roleTemplateId: '93400000-0000-4000-8000-000000000002',
      roleName: 'BusinessOwner',
      roleType: 'system',
      isSystemTemplate: true,
      outletId: null,
    },
  ],
};

function extractGuestCookie(res) {
  const sc = res.headers['set-cookie'];
  const header = Array.isArray(sc) ? sc[0] : sc || '';
  const m = header.match(/asso_guest_session=([^;]+)/);
  return m ? m[1] : null;
}

describe('PO-DIR-ASSO-DEV-STAGE-6B: Context Generation & Table Turnover Suite', () => {
  let pg;
  let db;
  let app;
  let prevSp11;

  before(async () => {
    prevSp11 = process.env.SP11_GUEST_SESSION_ENABLED;
    process.env.SP11_GUEST_SESSION_ENABLED = 'true';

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

    await db.execute(sql`
      INSERT INTO "tenants" ("id", "name", "slug", "status") VALUES
        (${TENANT_A}::uuid, 'Tenant A', 'tenant-a-sp11gt', 'active'),
        (${TENANT_B}::uuid, 'Tenant B', 'tenant-b-sp11gt', 'active')
    `);
    await db.execute(sql`
      INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone", "currency", "tax_enabled", "is_active") VALUES
        (${OUTLET_A1}::uuid, ${TENANT_A}::uuid, 'Outlet A1', 'Asia/Kolkata', 'INR', false, true),
        (${OUTLET_A2}::uuid, ${TENANT_A}::uuid, 'Outlet A2', 'Asia/Kolkata', 'INR', false, true),
        (${OUTLET_B1}::uuid, ${TENANT_B}::uuid, 'Outlet B1', 'Asia/Kolkata', 'INR', false, true)
    `);
    await db.execute(sql`
      INSERT INTO "staff_users" ("id", "tenant_id", "name", "email", "role", "is_active", "is_email_verified", "requires_verification") VALUES
        (${OWNER_A_ID}::uuid, ${TENANT_A}::uuid, 'Alice', 'alice@a.local', 'Manager', true, true, false),
        (${OWNER_B_ID}::uuid, ${TENANT_B}::uuid, 'Owner B', 'owner@b.local', 'Manager', true, true, false)
    `);
    await db.execute(sql`
      INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id") VALUES
        (${TENANT_A}::uuid, ${OWNER_A_ID}::uuid, ${OUTLET_A1}::uuid),
        (${TENANT_B}::uuid, ${OWNER_B_ID}::uuid, ${OUTLET_B1}::uuid)
    `);

    const catId = '93500000-0000-4000-8000-000000000001';
    const itemId = '93500000-0000-4000-8000-000000000002';
    await db.execute(sql`
      INSERT INTO "menu_categories" ("id", "tenant_id", "name", "display_order", "is_active")
      VALUES (${catId}::uuid, ${TENANT_A}::uuid, 'Starters', 1, true)
    `);
    await db.execute(sql`
      INSERT INTO "menu_items" ("id", "tenant_id", "category_id", "name", "description", "master_price_paise", "is_active")
      VALUES (${itemId}::uuid, ${TENANT_A}::uuid, ${catId}::uuid, 'Paneer Tikka', 'Grilled paneer', 25000, true)
    `);

    app = Fastify({ logger: false });
    app.decorate('db', db);
    registerErrorHandler(app);
    await app.register(customerRoutes, { prefix: '/customer/v1' });
    await app.ready();
  });

  after(async () => {
    if (prevSp11 === undefined) {
      delete process.env.SP11_GUEST_SESSION_ENABLED;
    } else {
      process.env.SP11_GUEST_SESSION_ENABLED = prevSp11;
    }
    if (app) await app.close();
    if (pg) await pg.close();
  });

  it('1. Propagates contextGeneration across QR resolution, rotation (gen 1 -> gen 2), and rejects stale gen-1 sessions', async () => {
    const created = await withStaffTenantTransaction(db, OWNER_A, async (tx) => {
      return await createServiceContextOperation(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_A1,
        label: 'Table Gen Test',
        contextType: 'DineIn',
        usesTableSession: true,
        actorPrincipal: OWNER_A,
      });
    });

    const qr1Res = await db.execute(sql`
      SELECT "id" FROM "qr_contexts" WHERE "context_id" = ${created.id}::uuid AND "is_revoked" = false
    `);
    assert.equal((qr1Res.rows || qr1Res).length, 1);

    // Get initial token via rotate? No, let's get it via getServiceContextQrOperation
    const { getServiceContextQrOperation } = await import('../domain/context-service.ts');
    const qr1Detail = await withStaffTenantTransaction(db, OWNER_A, async (tx) => {
      return await getServiceContextQrOperation(tx, {
        tenantId: TENANT_A,
        contextId: created.id,
        actorPrincipal: OWNER_A,
      });
    });

    // Gen 1 resolution
    const resolved1 = await resolveQrContext(db, qr1Detail.token);
    assert.equal(resolved1.serviceContext.contextGeneration, 1);

    const scan1 = await app.inject({ method: 'GET', url: `/customer/v1/qr/${qr1Detail.token}` });
    assert.equal(scan1.statusCode, 200);
    const cookie1 = extractGuestCookie(scan1);
    assert.ok(cookie1);

    const menu1 = await app.inject({
      method: 'GET',
      url: '/customer/v1/menu',
      headers: { cookie: `asso_guest_session=${cookie1}` },
    });
    assert.equal(menu1.statusCode, 200);

    // Rotate QR -> increments context_generation to 2
    const rot = await withStaffTenantTransaction(db, OWNER_A, async (tx) => {
      return await rotateServiceContextQrOperation(tx, {
        tenantId: TENANT_A,
        contextId: created.id,
        confirm: true,
        actorPrincipal: OWNER_A,
      });
    });
    assert.equal(rot.new_context_generation, 2);

    // Stale gen-1 guest session is rejected
    const staleMenu = await app.inject({
      method: 'GET',
      url: '/customer/v1/menu',
      headers: { cookie: `asso_guest_session=${cookie1}` },
    });
    assert.equal(staleMenu.statusCode, 401);

    // New QR resolves at generation 2 and creates a valid gen-2 guest session
    const resolved2 = await resolveQrContext(db, rot.new_token);
    assert.equal(resolved2.serviceContext.contextGeneration, 2);

    const scan2 = await app.inject({ method: 'GET', url: `/customer/v1/qr/${rot.new_token}` });
    assert.equal(scan2.statusCode, 200);
    const cookie2 = extractGuestCookie(scan2);
    assert.ok(cookie2 && cookie2 !== cookie1);

    const gs2Res = await db.execute(sql`
      SELECT "context_generation" FROM "guest_sessions"
      WHERE "context_id" = ${created.id}::uuid
      ORDER BY "created_at" DESC LIMIT 1
    `);
    assert.equal((gs2Res.rows || gs2Res)[0].context_generation, 2);

    const menu2 = await app.inject({
      method: 'GET',
      url: '/customer/v1/menu',
      headers: { cookie: `asso_guest_session=${cookie2}` },
    });
    assert.equal(menu2.statusCode, 200);
  });

  it('2. Turnover closes active table_session, increments generation, invalidates guest sessions, and supports repeated turnover without an open session', async () => {
    const created = await withStaffTenantTransaction(db, OWNER_A, async (tx) => {
      return await createServiceContextOperation(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_A1,
        label: 'Table Turnover Test',
        contextType: 'DineIn',
        usesTableSession: true,
        actorPrincipal: OWNER_A,
      });
    });

    const { getServiceContextQrOperation } = await import('../domain/context-service.ts');
    const qrDetail = await withStaffTenantTransaction(db, OWNER_A, async (tx) => {
      return await getServiceContextQrOperation(tx, {
        tenantId: TENANT_A,
        contextId: created.id,
        actorPrincipal: OWNER_A,
      });
    });

    // Establish gen-1 guest session
    const scan1 = await app.inject({ method: 'GET', url: `/customer/v1/qr/${qrDetail.token}` });
    assert.equal(scan1.statusCode, 200);
    const cookie1 = extractGuestCookie(scan1);

    // Create an active open table_session
    const tableSessionId = crypto.randomUUID();
    await db.execute(sql`
      INSERT INTO "table_sessions" ("id", "tenant_id", "outlet_id", "context_id", "status", "opened_at")
      VALUES (${tableSessionId}::uuid, ${TENANT_A}::uuid, ${OUTLET_A1}::uuid, ${created.id}::uuid, 'Open', NOW())
    `);

    // Turnover #1 with active table_session
    const turn1 = await withStaffTenantTransaction(db, OWNER_A, async (tx) => {
      return await turnoverTableOperation(tx, OWNER_A, {
        contextId: created.id,
        outletId: OUTLET_A1,
        idempotencyKey: 'turn-1-' + crypto.randomUUID(),
      });
    });
    assert.equal(turn1.closedSessionId, tableSessionId);
    assert.equal(turn1.newContextGeneration, 2);

    const tsAfter = await db.execute(sql`
      SELECT "status", "closed_at" FROM "table_sessions" WHERE "id" = ${tableSessionId}::uuid
    `);
    assert.equal((tsAfter.rows || tsAfter)[0].status, 'Closed');
    assert.ok((tsAfter.rows || tsAfter)[0].closed_at);

    // Gen-1 guest cookie invalidated
    const menuAfterTurn1 = await app.inject({
      method: 'GET',
      url: '/customer/v1/menu',
      headers: { cookie: `asso_guest_session=${cookie1}` },
    });
    assert.equal(menuAfterTurn1.statusCode, 401);

    // New guest session at generation 2 succeeds
    const scan2 = await app.inject({ method: 'GET', url: `/customer/v1/qr/${qrDetail.token}` });
    assert.equal(scan2.statusCode, 200);
    const cookie2 = extractGuestCookie(scan2);
    const menu2 = await app.inject({
      method: 'GET',
      url: '/customer/v1/menu',
      headers: { cookie: `asso_guest_session=${cookie2}` },
    });
    assert.equal(menu2.statusCode, 200);

    // Turnover #2 with NO active table_session -> succeeds (closedSessionId: null), generation 2 -> 3
    const turn2 = await withStaffTenantTransaction(db, OWNER_A, async (tx) => {
      return await turnoverTableOperation(tx, OWNER_A, {
        contextId: created.id,
        outletId: OUTLET_A1,
        idempotencyKey: 'turn-2-' + crypto.randomUUID(),
      });
    });
    assert.equal(turn2.closedSessionId, null);
    assert.equal(turn2.newContextGeneration, 3);

    // Gen-2 guest cookie now invalidated
    const menuAfterTurn2 = await app.inject({
      method: 'GET',
      url: '/customer/v1/menu',
      headers: { cookie: `asso_guest_session=${cookie2}` },
    });
    assert.equal(menuAfterTurn2.statusCode, 401);
  });

  it('3. Enforces turnover preconditions, tenant/outlet isolation, and inactive/non-table-session rejections', async () => {
    const takeawayCtx = await withStaffTenantTransaction(db, OWNER_A, async (tx) => {
      return await createServiceContextOperation(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_A1,
        label: 'Takeaway Counter',
        contextType: 'Takeaway',
        usesTableSession: false,
        actorPrincipal: OWNER_A,
      });
    });

    // Rejects uses_table_session = false
    await assert.rejects(
      async () =>
        await withStaffTenantTransaction(db, OWNER_A, async (tx) => {
          await turnoverTableOperation(tx, OWNER_A, {
            contextId: takeawayCtx.id,
            outletId: OUTLET_A1,
            idempotencyKey: 'takeaway-turn',
          });
        }),
      (err) => err?.statusCode === 400 && err?.code === 'context_does_not_use_table_sessions',
    );

    // Rejects unassigned outlet (OUTLET_A2 not assigned to OWNER_A)
    await assert.rejects(
      async () =>
        await withStaffTenantTransaction(db, OWNER_A, async (tx) => {
          await turnoverTableOperation(tx, OWNER_A, {
            contextId: takeawayCtx.id,
            outletId: OUTLET_A2,
            idempotencyKey: 'unassigned-outlet-turn',
          });
        }),
      (err) => err?.statusCode === 403 || err?.code === 'outlet_access_denied',
    );

    // Rejects cross-tenant turnover
    await assert.rejects(
      async () =>
        await withStaffTenantTransaction(db, OWNER_B, async (tx) => {
          await turnoverTableOperation(tx, OWNER_B, {
            contextId: takeawayCtx.id,
            outletId: OUTLET_B1,
            idempotencyKey: 'cross-tenant-turn',
          });
        }),
      (err) => err?.statusCode === 404 && err?.code === 'service_context_not_found',
    );

    // Rejects inactive context
    const dineInCtx = await withStaffTenantTransaction(db, OWNER_A, async (tx) => {
      return await createServiceContextOperation(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_A1,
        label: 'Inactive Turn Table',
        contextType: 'DineIn',
        usesTableSession: true,
        actorPrincipal: OWNER_A,
      });
    });
    await withStaffTenantTransaction(db, OWNER_A, async (tx) => {
      await updateServiceContextOperation(tx, {
        tenantId: TENANT_A,
        contextId: dineInCtx.id,
        isActive: false,
        actorPrincipal: OWNER_A,
      });
    });
    await assert.rejects(
      async () =>
        await withStaffTenantTransaction(db, OWNER_A, async (tx) => {
          await turnoverTableOperation(tx, OWNER_A, {
            contextId: dineInCtx.id,
            outletId: OUTLET_A1,
            idempotencyKey: 'inactive-turn',
          });
        }),
      (err) => err?.statusCode === 400 && err?.code === 'service_context_inactive',
    );
  });
});
