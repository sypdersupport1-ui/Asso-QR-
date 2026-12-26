/**
 * services/api/src/tests/kds-handover-dynamic-rbac.test.mjs
 *
 * PO-DIR-ASSO-DEV-KDS-DYNAMIC-RBAC-FIX-01
 * Verifies KDS handover authorization (full-ticket and individual-item)
 * honors active, authorized dynamic RBAC roles in EXPEDITER_CONTROLLED mode
 * without relying on legacy staff_users.role = 'Manager' or weakening
 * tenant, outlet, revocation, enabled, or Expediter-station boundaries.
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { sql } from 'drizzle-orm';
import { buildTestServer } from './test-server.ts';
import { withStaffAuthResolutionTransaction } from '../../../../packages/db/src/infra/transaction-context.ts';

const MIGRATIONS_DIR = path.resolve('packages/db/migrations');
const JOURNAL_PATH = path.join(MIGRATIONS_DIR, 'meta', '_journal.json');

const TENANT_A = '92000000-0000-4000-8000-000000000001';
const TENANT_B = '92000000-0000-4000-8000-000000000002';

const OUTLET_A1 = '92100000-0000-4000-8000-000000000001';
const OUTLET_A2 = '92100000-0000-4000-8000-000000000002';
const OUTLET_B1 = '92100000-0000-4000-8000-000000000003';

const STATION_A1_PREP = '92150000-0000-4000-8000-000000000001';
const STATION_A1_EXPO = '92150000-0000-4000-8000-000000000002';
const STATION_A2_PREP = '92150000-0000-4000-8000-000000000003';

const MENU_CAT_A1 = '92160000-0000-4000-8000-000000000001';
const MENU_ITEM_A1 = '92170000-0000-4000-8000-000000000001';
const MENU_CAT_A2 = '92160000-0000-4000-8000-000000000002';
const MENU_ITEM_A2 = '92170000-0000-4000-8000-000000000002';

const CTX_A1 = '92180000-0000-4000-8000-000000000001';
const CTX_A2 = '92180000-0000-4000-8000-000000000002';

const STAFF = {
  ALICE_BO: { id: '92200000-0000-4000-8000-000000000001', auth: '92300000-0000-4000-8000-000000000001' },
  REST_MGR: { id: '92200000-0000-4000-8000-000000000002', auth: '92300000-0000-4000-8000-000000000002' },
  SHIFT_SUP: { id: '92200000-0000-4000-8000-000000000003', auth: '92300000-0000-4000-8000-000000000003' },
  PLAIN_MGR: { id: '92200000-0000-4000-8000-000000000004', auth: '92300000-0000-4000-8000-000000000004' },
  REVOKED_BO: { id: '92200000-0000-4000-8000-000000000005', auth: '92300000-0000-4000-8000-000000000005' },
  DISABLED_BO: { id: '92200000-0000-4000-8000-000000000006', auth: '92300000-0000-4000-8000-000000000006' },
  OUTLET_MGR: { id: '92200000-0000-4000-8000-000000000007', auth: '92300000-0000-4000-8000-000000000007' },
  TENANT_B_BO: { id: '92200000-0000-4000-8000-000000000008', auth: '92300000-0000-4000-8000-000000000008' },
  COOK: { id: '92200000-0000-4000-8000-000000000009', auth: '92300000-0000-4000-8000-000000000009' },
};

describe('KDS Handover Dynamic RBAC Authorization', () => {
  let pg;
  let db;

  before(async () => {
    pg = new PGlite();
    db = drizzle(pg);

    await pg.exec(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'asso_app_user') THEN
          CREATE ROLE asso_app_user NOLOGIN;
        END IF;
      END $$;
    `);

    const journal = JSON.parse(fs.readFileSync(JOURNAL_PATH, 'utf8'));
    for (const entry of journal.entries) {
      const sqlContent = fs.readFileSync(path.join(MIGRATIONS_DIR, `${entry.tag}.sql`), 'utf8');
      const statements = sqlContent
        .split('--> statement-breakpoint')
        .map((s) => s.trim())
        .filter(Boolean);
      for (const stmt of statements) {
        await pg.exec(stmt);
      }
    }

    await db.execute(sql`
      INSERT INTO "tenants" ("id", "name", "slug") VALUES
        (${TENANT_A}::uuid, 'Cinema Tenant A', 'cinema-tenant-a'),
        (${TENANT_B}::uuid, 'Cinema Tenant B', 'cinema-tenant-b')
    `);

    await db.execute(sql`
      INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone", "currency", "tax_enabled", "is_active", "kds_handover_mode") VALUES
        (${OUTLET_A1}::uuid, ${TENANT_A}::uuid, 'Uptown A1', 'Asia/Kolkata', 'INR', false, true, 'EXPEDITER_CONTROLLED'),
        (${OUTLET_A2}::uuid, ${TENANT_A}::uuid, 'Downtown A2', 'Asia/Kolkata', 'INR', false, true, 'EXPEDITER_CONTROLLED'),
        (${OUTLET_B1}::uuid, ${TENANT_B}::uuid, 'Tenant B Outlet', 'Asia/Kolkata', 'INR', false, true, 'EXPEDITER_CONTROLLED')
    `);

    await db.execute(sql`
      INSERT INTO "service_contexts" ("id", "tenant_id", "outlet_id", "label", "context_type", "uses_table_session", "context_generation", "is_active") VALUES
        (${CTX_A1}::uuid, ${TENANT_A}::uuid, ${OUTLET_A1}::uuid, 'Cinema A1', 'Takeaway', false, 1, true),
        (${CTX_A2}::uuid, ${TENANT_A}::uuid, ${OUTLET_A2}::uuid, 'Cinema A2', 'Takeaway', false, 1, true)
    `);

    await db.execute(sql`
      INSERT INTO "kitchen_stations" ("id", "tenant_id", "outlet_id", "station_code", "station_name", "station_type", "is_active") VALUES
        (${STATION_A1_PREP}::uuid, ${TENANT_A}::uuid, ${OUTLET_A1}::uuid, 'A1-PREP', 'A1 Prep', 'PREPARATION', true),
        (${STATION_A1_EXPO}::uuid, ${TENANT_A}::uuid, ${OUTLET_A1}::uuid, 'A1-EXPO', 'A1 Expediter', 'EXPEDITER', true),
        (${STATION_A2_PREP}::uuid, ${TENANT_A}::uuid, ${OUTLET_A2}::uuid, 'A2-PREP', 'A2 Prep', 'PREPARATION', true)
    `);

    await db.execute(sql`
      INSERT INTO "menu_categories" ("id", "tenant_id", "name", "display_order", "is_active") VALUES
        (${MENU_CAT_A1}::uuid, ${TENANT_A}::uuid, 'Snacks', 1, true),
        (${MENU_CAT_A2}::uuid, ${TENANT_A}::uuid, 'Drinks', 2, true)
    `);
    await db.execute(sql`
      INSERT INTO "menu_items" ("id", "tenant_id", "category_id", "name", "master_price_paise", "is_active") VALUES
        (${MENU_ITEM_A1}::uuid, ${TENANT_A}::uuid, ${MENU_CAT_A1}::uuid, 'Paneer Tikka', 32000, true),
        (${MENU_ITEM_A2}::uuid, ${TENANT_A}::uuid, ${MENU_CAT_A2}::uuid, 'Popcorn', 25000, true)
    `);

    // Legacy roles: Manager / Kitchen (none have RestaurantManager / ShiftSupervisor / BusinessOwner in legacy column)
    const users = [
      [STAFF.ALICE_BO, TENANT_A, 'Alice BO', 'alice@a.local', 'Manager'],
      [STAFF.REST_MGR, TENANT_A, 'Rest Mgr', 'restmgr@a.local', 'Manager'],
      [STAFF.SHIFT_SUP, TENANT_A, 'Shift Sup', 'shiftsup@a.local', 'Manager'],
      [STAFF.PLAIN_MGR, TENANT_A, 'Plain Mgr', 'plainmgr@a.local', 'Manager'],
      [STAFF.REVOKED_BO, TENANT_A, 'Revoked BO', 'revokedbo@a.local', 'Manager'],
      [STAFF.DISABLED_BO, TENANT_A, 'Disabled BO', 'disabledbo@a.local', 'Manager'],
      [STAFF.OUTLET_MGR, TENANT_A, 'Outlet Mgr', 'outletmgr@a.local', 'Manager'],
      [STAFF.COOK, TENANT_A, 'Cook', 'cook@a.local', 'Kitchen'],
      [STAFF.TENANT_B_BO, TENANT_B, 'Tenant B BO', 'bo@b.local', 'Manager'],
    ];

    for (const [s, tid, name, email, legacyRole] of users) {
      await db.execute(sql`
        INSERT INTO "staff_users" ("id", "tenant_id", "name", "email", "role", "is_active", "supabase_user_id", "is_email_verified", "requires_verification")
        VALUES (${s.id}::uuid, ${tid}::uuid, ${name}, ${email}, ${legacyRole}, true, ${s.auth}::uuid, true, false)
      `);
      if (tid === TENANT_A) {
        await db.execute(sql`
          INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id")
          VALUES (${tid}::uuid, ${s.id}::uuid, ${OUTLET_A1}::uuid), (${tid}::uuid, ${s.id}::uuid, ${OUTLET_A2}::uuid)
        `);
      } else {
        await db.execute(sql`
          INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id")
          VALUES (${tid}::uuid, ${s.id}::uuid, ${OUTLET_B1}::uuid)
        `);
      }
    }

    const TPL_A_BO = '92400000-0000-4000-8000-000000000001';
    const TPL_A_RM = '92400000-0000-4000-8000-000000000002';
    const TPL_A_SS = '92400000-0000-4000-8000-000000000003';
    const TPL_A_BO_DISABLED = '92400000-0000-4000-8000-000000000004';
    const TPL_B_BO = '92400000-0000-4000-8000-000000000005';

    await db.execute(sql`
      INSERT INTO "role_templates" ("id", "tenant_id", "role_name", "description", "role_type", "is_system_template", "is_enabled") VALUES
        (${TPL_A_BO}::uuid, ${TENANT_A}::uuid, 'BusinessOwner', 'System BO', 'system', true, true),
        (${TPL_A_RM}::uuid, ${TENANT_A}::uuid, 'RestaurantManager', 'System RM', 'system', true, true),
        (${TPL_A_SS}::uuid, ${TENANT_A}::uuid, 'ShiftSupervisor', 'System SS', 'system', true, true),
        (${TPL_A_BO_DISABLED}::uuid, ${TENANT_A}::uuid, 'BusinessOwner_Disabled', 'Disabled', 'system', true, false),
        (${TPL_B_BO}::uuid, ${TENANT_B}::uuid, 'BusinessOwner', 'Tenant B BO', 'system', true, true)
    `);
    await db.execute(sql`
      UPDATE "role_templates" SET "role_name" = 'BusinessOwner' WHERE "id" = ${TPL_A_BO_DISABLED}::uuid
    `).catch(() => {});

    // Assignments
    await db.execute(sql`
      INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status", "assigned_by") VALUES
        (${TENANT_A}::uuid, ${STAFF.ALICE_BO.id}::uuid, ${TPL_A_BO}::uuid, NULL, 'active', ${STAFF.ALICE_BO.id}::uuid),
        (${TENANT_A}::uuid, ${STAFF.REST_MGR.id}::uuid, ${TPL_A_RM}::uuid, NULL, 'active', ${STAFF.ALICE_BO.id}::uuid),
        (${TENANT_A}::uuid, ${STAFF.SHIFT_SUP.id}::uuid, ${TPL_A_SS}::uuid, NULL, 'active', ${STAFF.ALICE_BO.id}::uuid),
        (${TENANT_A}::uuid, ${STAFF.DISABLED_BO.id}::uuid, ${TPL_A_BO_DISABLED}::uuid, NULL, 'active', ${STAFF.ALICE_BO.id}::uuid),
        (${TENANT_A}::uuid, ${STAFF.OUTLET_MGR.id}::uuid, ${TPL_A_RM}::uuid, ${OUTLET_A1}::uuid, 'active', ${STAFF.ALICE_BO.id}::uuid),
        (${TENANT_B}::uuid, ${STAFF.TENANT_B_BO.id}::uuid, ${TPL_B_BO}::uuid, NULL, 'active', ${STAFF.TENANT_B_BO.id}::uuid)
    `);
    await db.execute(sql`
      INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status", "assigned_by", "revoked_at")
      VALUES (${TENANT_A}::uuid, ${STAFF.REVOKED_BO.id}::uuid, ${TPL_A_BO}::uuid, NULL, 'revoked', ${STAFF.ALICE_BO.id}::uuid, NOW())
    `);
  });

  after(async () => {
    await pg?.close();
  });

  async function resolvePrincipal(authUuid) {
    const { principal } = await withStaffAuthResolutionTransaction(db, {
      supabaseUserId: authUuid,
      providerSessionId: crypto.randomUUID(),
      activityType: 'qualifying_user_action',
      authTime: Math.floor(Date.now() / 1000),
    });
    return principal;
  }

  let nextOrderNum = 1;

  async function createReadyTicket(outletId, stationId, menuItemId) {
    const billId = crypto.randomUUID();
    const orderId = crypto.randomUUID();
    const orderItemId = crypto.randomUUID();
    const ticketId = crypto.randomUUID();
    const ticketItemId = crypto.randomUUID();
    const contextId = outletId === OUTLET_A1 ? CTX_A1 : CTX_A2;
    const trackingToken = `trk-${crypto.randomUUID()}`;
    const orderNum = nextOrderNum++;

    await db.execute(sql`
      INSERT INTO "bills" ("id", "tenant_id", "outlet_id", "status", "subtotal_paise", "tax_paise", "total_payable_paise")
      VALUES (${billId}::uuid, ${TENANT_A}::uuid, ${outletId}::uuid, 'Open', 32000, 0, 32000)
    `);
    await db.execute(sql`
      INSERT INTO "orders" ("id", "tenant_id", "outlet_id", "context_id", "bill_id", "order_type", "fulfillment_mode", "status", "business_date", "daily_order_number", "subtotal_paise", "tax_paise", "total_paise", "tracking_token", "accepted_at", "released_at")
      VALUES (${orderId}::uuid, ${TENANT_A}::uuid, ${outletId}::uuid, ${contextId}::uuid, ${billId}::uuid, 'DineIn', 'SeatDelivery', 'Released', '2026-12-26', ${orderNum}, 32000, 0, 32000, ${trackingToken}, NOW(), NOW())
    `);
    await db.execute(sql`
      INSERT INTO "order_lines" ("id", "tenant_id", "order_id", "menu_item_id", "snapshot_item_name", "snapshot_base_price_paise", "quantity", "line_subtotal_paise")
      VALUES (${orderItemId}::uuid, ${TENANT_A}::uuid, ${orderId}::uuid, ${menuItemId}::uuid, 'Item', 32000, 1, 32000)
    `);
    await db.execute(sql`
      INSERT INTO "kitchen_tickets" ("id", "tenant_id", "outlet_id", "order_id", "station_id", "business_date", "ticket_sequence", "status")
      VALUES (${ticketId}::uuid, ${TENANT_A}::uuid, ${outletId}::uuid, ${orderId}::uuid, ${stationId}::uuid, '2026-12-26', ${orderNum}, 'Ready')
    `);
    await db.execute(sql`
      INSERT INTO "kitchen_ticket_items" (
        "id", "tenant_id", "ticket_id", "order_line_id", "item_name",
        "ordered_quantity", "awaiting_fulfillment_quantity", "prepared_quantity", "handed_over_quantity", "cancelled_quantity", "status"
      )
      VALUES (${ticketItemId}::uuid, ${TENANT_A}::uuid, ${ticketId}::uuid, ${orderItemId}::uuid, 'Item', 1, 1, 1, 0, 0, 'Ready')
    `);
    return { orderId, ticketId, ticketItemId };
  }

  async function injectHandover(principal, outletId, ticketId, itemId = null) {
    const server = await buildTestServer({
      databaseOptions: { db },
      fastifyOptions: { logger: false },
      testStaffPrincipal: principal,
    });
    try {
      if (itemId) {
        return await server.inject({
          method: 'POST',
          url: `/staff/v1/outlets/${outletId}/kds/tickets/${ticketId}/items/${itemId}/handover`,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ handoverQuantity: 1 }),
        });
      }
      return await server.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${outletId}/kds/tickets/${ticketId}/handover`,
      });
    } finally {
      await server.close();
    }
  }

  it('1. Active tenant-wide dynamic BusinessOwner (legacy role=Manager) authorizes full-ticket and item handover', async () => {
    const alice = await resolvePrincipal(STAFF.ALICE_BO.auth);
    assert.equal(alice.role, 'Manager');
    assert.ok(alice.roles?.includes('BusinessOwner'));

    const fullT = await createReadyTicket(OUTLET_A1, STATION_A1_PREP, MENU_ITEM_A1);
    const fullRes = await injectHandover(alice, OUTLET_A1, fullT.ticketId);
    assert.equal(fullRes.statusCode, 200);
    assert.equal(JSON.parse(fullRes.body).ticket.status, 'HandedOver');

    const itemT = await createReadyTicket(OUTLET_A2, STATION_A2_PREP, MENU_ITEM_A2);
    const itemRes = await injectHandover(alice, OUTLET_A2, itemT.ticketId, itemT.ticketItemId);
    assert.equal(itemRes.statusCode, 200);
    assert.equal(JSON.parse(itemRes.body).ticket.status, 'HandedOver');
  });

  it('2. Active dynamic RestaurantManager and ShiftSupervisor authorize full-ticket and item handover', async () => {
    const rm = await resolvePrincipal(STAFF.REST_MGR.auth);
    const ss = await resolvePrincipal(STAFF.SHIFT_SUP.auth);

    const t1 = await createReadyTicket(OUTLET_A1, STATION_A1_PREP, MENU_ITEM_A1);
    const r1 = await injectHandover(rm, OUTLET_A1, t1.ticketId);
    assert.equal(r1.statusCode, 200);

    const t2 = await createReadyTicket(OUTLET_A1, STATION_A1_PREP, MENU_ITEM_A1);
    const r2 = await injectHandover(ss, OUTLET_A1, t2.ticketId, t2.ticketItemId);
    assert.equal(r2.statusCode, 200);
  });

  it('3. Legacy Manager without dynamic role is denied with 403 expediter_handover_required', async () => {
    const plainMgr = await resolvePrincipal(STAFF.PLAIN_MGR.auth);
    assert.equal(plainMgr.role, 'Manager');
    assert.deepEqual(plainMgr.roles, []);

    const t = await createReadyTicket(OUTLET_A1, STATION_A1_PREP, MENU_ITEM_A1);
    const fullRes = await injectHandover(plainMgr, OUTLET_A1, t.ticketId);
    assert.equal(fullRes.statusCode, 403);
    assert.equal(JSON.parse(fullRes.body).error.code, 'expediter_handover_required');

    const itemRes = await injectHandover(plainMgr, OUTLET_A1, t.ticketId, t.ticketItemId);
    assert.equal(itemRes.statusCode, 403);
    assert.equal(JSON.parse(itemRes.body).error.code, 'expediter_handover_required');
  });

  it('4. Revoked, disabled, and cross-tenant dynamic roles cannot authorize handover', async () => {
    const revoked = await resolvePrincipal(STAFF.REVOKED_BO.auth);
    const disabled = await resolvePrincipal(STAFF.DISABLED_BO.auth);
    const tenantB = await resolvePrincipal(STAFF.TENANT_B_BO.auth);

    const t = await createReadyTicket(OUTLET_A1, STATION_A1_PREP, MENU_ITEM_A1);

    const rRevoked = await injectHandover(revoked, OUTLET_A1, t.ticketId);
    assert.equal(rRevoked.statusCode, 403);
    assert.equal(JSON.parse(rRevoked.body).error.code, 'expediter_handover_required');

    const rDisabled = await injectHandover(disabled, OUTLET_A1, t.ticketId, t.ticketItemId);
    assert.equal(rDisabled.statusCode, 403);
    assert.equal(JSON.parse(rDisabled.body).error.code, 'expediter_handover_required');

    const rCrossTenant = await injectHandover(tenantB, OUTLET_A1, t.ticketId);
    assert.equal(rCrossTenant.statusCode, 403);
  });

  it('5. Outlet-scoped dynamic RestaurantManager authorizes assigned outlet A1 but NOT outlet A2', async () => {
    const outletMgr = await resolvePrincipal(STAFF.OUTLET_MGR.auth);
    assert.deepEqual(outletMgr.roles, []);

    const tA1 = await createReadyTicket(OUTLET_A1, STATION_A1_PREP, MENU_ITEM_A1);
    const resA1 = await injectHandover(outletMgr, OUTLET_A1, tA1.ticketId);
    assert.equal(resA1.statusCode, 200);

    const tA2 = await createReadyTicket(OUTLET_A2, STATION_A2_PREP, MENU_ITEM_A2);
    const resA2Full = await injectHandover(outletMgr, OUTLET_A2, tA2.ticketId);
    assert.equal(resA2Full.statusCode, 403);
    assert.equal(JSON.parse(resA2Full.body).error.code, 'expediter_handover_required');

    const resA2Item = await injectHandover(outletMgr, OUTLET_A2, tA2.ticketId, tA2.ticketItemId);
    assert.equal(resA2Item.statusCode, 403);
    assert.equal(JSON.parse(resA2Item.body).error.code, 'expediter_handover_required');
  });

  it('6. Expediter station retains handover capability for Kitchen staff in EXPEDITER_CONTROLLED mode', async () => {
    const cook = await resolvePrincipal(STAFF.COOK.auth);
    assert.equal(cook.role, 'Kitchen');

    const tExpo = await createReadyTicket(OUTLET_A1, STATION_A1_EXPO, MENU_ITEM_A1);
    const resExpo = await injectHandover(cook, OUTLET_A1, tExpo.ticketId);
    assert.equal(resExpo.statusCode, 200);
    assert.equal(JSON.parse(resExpo.body).ticket.status, 'HandedOver');
  });
});
