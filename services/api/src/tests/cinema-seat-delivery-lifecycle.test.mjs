/**
 * services/api/src/tests/cinema-seat-delivery-lifecycle.test.mjs
 *
 * PO-DIR-ASSO-DEV-CINEMA-SEAT-DELIVERY-LIFECYCLE-01
 * Verifies the cinema SeatDelivery lifecycle:
 *   Accepted (Released) -> Kitchen Preparing -> Ready -> HandedOver (still Released, non-terminal)
 *   -> POST /staff/v1/outlets/:outletId/orders/:orderId/deliver -> Completed
 * while preserving existing restaurant DineIn handover-to-completion behavior.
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
import { handoverKitchenTicketOperation } from '../domain/kitchen-service.ts';

const MIGRATIONS_DIR = path.resolve('packages/db/migrations');
const JOURNAL_PATH = path.join(MIGRATIONS_DIR, 'meta', '_journal.json');

const TENANT_A = '93000000-0000-4000-8000-000000000001';
const TENANT_B = '93000000-0000-4000-8000-000000000002';

const OUTLET_CINEMA = '93100000-0000-4000-8000-000000000001';
const OUTLET_DINEIN = '93100000-0000-4000-8000-000000000002';
const OUTLET_B1 = '93100000-0000-4000-8000-000000000003';

const STATION_CINEMA = '93150000-0000-4000-8000-000000000001';
const STATION_DINEIN = '93150000-0000-4000-8000-000000000002';

const SCREEN_1 = '93160000-0000-4000-8000-000000000001';
const CTX_CINEMA = '93180000-0000-4000-8000-000000000001';
const CTX_DINEIN = '93180000-0000-4000-8000-000000000002';

const MENU_CAT = '93170000-0000-4000-8000-000000000001';
const MENU_ITEM = '93170000-0000-4000-8000-000000000002';

const STAFF = {
  ALICE_BO: { id: '93200000-0000-4000-8000-000000000001', auth: '93300000-0000-4000-8000-000000000001' },
  COOK: { id: '93200000-0000-4000-8000-000000000002', auth: '93300000-0000-4000-8000-000000000002' },
  TENANT_B_BO: { id: '93200000-0000-4000-8000-000000000003', auth: '93300000-0000-4000-8000-000000000003' },
  CASHIER_CINEMA: { id: '93200000-0000-4000-8000-000000000004', auth: '93300000-0000-4000-8000-000000000004' },
  CASHIER_UNASSIGNED: { id: '93200000-0000-4000-8000-000000000005', auth: '93300000-0000-4000-8000-000000000005' },
  CASHIER_OTHER_OUTLET: { id: '93200000-0000-4000-8000-000000000006', auth: '93300000-0000-4000-8000-000000000006' },
  CASHIER_REVOKED: { id: '93200000-0000-4000-8000-000000000007', auth: '93300000-0000-4000-8000-000000000007' },
  CASHIER_DISABLED: { id: '93200000-0000-4000-8000-000000000008', auth: '93300000-0000-4000-8000-000000000008' },
  TENANT_B_CASHIER: { id: '93200000-0000-4000-8000-000000000009', auth: '93300000-0000-4000-8000-000000000009' },
};

describe('Cinema SeatDelivery Lifecycle (Handover vs. Seat Delivery)', () => {
  let pg;
  let db;
  let nextSeq = 1;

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
        (${TENANT_A}::uuid, 'Cinema Corp', 'cinema-corp'),
        (${TENANT_B}::uuid, 'Other Corp', 'other-corp')
    `);

    await db.execute(sql`
      INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone", "currency", "tax_enabled", "is_active", "kds_handover_mode", "universal_cinema_enabled") VALUES
        (${OUTLET_CINEMA}::uuid, ${TENANT_A}::uuid, 'Uptown Cinema', 'Asia/Kolkata', 'INR', false, true, 'EXPEDITER_CONTROLLED', true),
        (${OUTLET_DINEIN}::uuid, ${TENANT_A}::uuid, 'Downtown Bistro', 'Asia/Kolkata', 'INR', false, true, 'STATION_DIRECT', false),
        (${OUTLET_B1}::uuid, ${TENANT_B}::uuid, 'Other Outlet', 'Asia/Kolkata', 'INR', false, true, 'EXPEDITER_CONTROLLED', true)
    `);

    await db.execute(sql`
      INSERT INTO "cinema_screens" ("id", "tenant_id", "outlet_id", "screen_code", "screen_label", "is_active") VALUES
        (${SCREEN_1}::uuid, ${TENANT_A}::uuid, ${OUTLET_CINEMA}::uuid, 'SCREEN-1', 'Screen 1', true)
    `);

    await db.execute(sql`
      INSERT INTO "service_contexts" ("id", "tenant_id", "outlet_id", "label", "context_type", "uses_table_session", "context_generation", "is_active") VALUES
        (${CTX_CINEMA}::uuid, ${TENANT_A}::uuid, ${OUTLET_CINEMA}::uuid, 'Universal Cinema', 'Takeaway', false, 1, true),
        (${CTX_DINEIN}::uuid, ${TENANT_A}::uuid, ${OUTLET_DINEIN}::uuid, 'Table 5', 'DineIn', true, 1, true)
    `);

    await db.execute(sql`
      INSERT INTO "kitchen_stations" ("id", "tenant_id", "outlet_id", "station_code", "station_name", "station_type", "is_active") VALUES
        (${STATION_CINEMA}::uuid, ${TENANT_A}::uuid, ${OUTLET_CINEMA}::uuid, 'CIN-KIT', 'Cinema Kitchen', 'PREPARATION', true),
        (${STATION_DINEIN}::uuid, ${TENANT_A}::uuid, ${OUTLET_DINEIN}::uuid, 'DIN-KIT', 'DineIn Kitchen', 'PREPARATION', true)
    `);

    await db.execute(sql`
      INSERT INTO "menu_categories" ("id", "tenant_id", "name", "display_order", "is_active") VALUES
        (${MENU_CAT}::uuid, ${TENANT_A}::uuid, 'Snacks', 1, true)
    `);
    await db.execute(sql`
      INSERT INTO "menu_items" ("id", "tenant_id", "category_id", "name", "master_price_paise", "is_active") VALUES
        (${MENU_ITEM}::uuid, ${TENANT_A}::uuid, ${MENU_CAT}::uuid, 'Paneer Tikka', 32000, true)
    `);

    await db.execute(sql`
      INSERT INTO "staff_users" ("id", "tenant_id", "name", "email", "role", "is_active", "supabase_user_id", "is_email_verified", "requires_verification") VALUES
        (${STAFF.ALICE_BO.id}::uuid, ${TENANT_A}::uuid, 'Alice BO', 'alice@cin.local', 'Manager', true, ${STAFF.ALICE_BO.auth}::uuid, true, false),
        (${STAFF.COOK.id}::uuid, ${TENANT_A}::uuid, 'Cook Bob', 'cook@cin.local', 'Kitchen', true, ${STAFF.COOK.auth}::uuid, true, false),
        (${STAFF.TENANT_B_BO.id}::uuid, ${TENANT_B}::uuid, 'Tenant B BO', 'bo@other.local', 'Manager', true, ${STAFF.TENANT_B_BO.auth}::uuid, true, false),
        (${STAFF.CASHIER_CINEMA.id}::uuid, ${TENANT_A}::uuid, 'Cashier Cinema', 'cashier.cin@cin.local', 'Manager', true, ${STAFF.CASHIER_CINEMA.auth}::uuid, true, false),
        (${STAFF.CASHIER_UNASSIGNED.id}::uuid, ${TENANT_A}::uuid, 'Cashier Unassigned', 'cashier.un@cin.local', 'Manager', true, ${STAFF.CASHIER_UNASSIGNED.auth}::uuid, true, false),
        (${STAFF.CASHIER_OTHER_OUTLET.id}::uuid, ${TENANT_A}::uuid, 'Cashier DineIn', 'cashier.din@cin.local', 'Manager', true, ${STAFF.CASHIER_OTHER_OUTLET.auth}::uuid, true, false),
        (${STAFF.CASHIER_REVOKED.id}::uuid, ${TENANT_A}::uuid, 'Cashier Revoked', 'cashier.rev@cin.local', 'Manager', true, ${STAFF.CASHIER_REVOKED.auth}::uuid, true, false),
        (${STAFF.CASHIER_DISABLED.id}::uuid, ${TENANT_A}::uuid, 'Cashier Disabled', 'cashier.dis@cin.local', 'Manager', true, ${STAFF.CASHIER_DISABLED.auth}::uuid, true, false),
        (${STAFF.TENANT_B_CASHIER.id}::uuid, ${TENANT_B}::uuid, 'Tenant B Cashier', 'cashier@other.local', 'Manager', true, ${STAFF.TENANT_B_CASHIER.auth}::uuid, true, false)
    `);

    await db.execute(sql`
      INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id") VALUES
        (${TENANT_A}::uuid, ${STAFF.ALICE_BO.id}::uuid, ${OUTLET_CINEMA}::uuid),
        (${TENANT_A}::uuid, ${STAFF.ALICE_BO.id}::uuid, ${OUTLET_DINEIN}::uuid),
        (${TENANT_A}::uuid, ${STAFF.COOK.id}::uuid, ${OUTLET_CINEMA}::uuid),
        (${TENANT_B}::uuid, ${STAFF.TENANT_B_BO.id}::uuid, ${OUTLET_B1}::uuid),
        (${TENANT_A}::uuid, ${STAFF.CASHIER_CINEMA.id}::uuid, ${OUTLET_CINEMA}::uuid),
        (${TENANT_A}::uuid, ${STAFF.CASHIER_OTHER_OUTLET.id}::uuid, ${OUTLET_DINEIN}::uuid),
        (${TENANT_A}::uuid, ${STAFF.CASHIER_REVOKED.id}::uuid, ${OUTLET_CINEMA}::uuid),
        (${TENANT_A}::uuid, ${STAFF.CASHIER_DISABLED.id}::uuid, ${OUTLET_CINEMA}::uuid),
        (${TENANT_B}::uuid, ${STAFF.TENANT_B_CASHIER.id}::uuid, ${OUTLET_B1}::uuid)
    `);

    const pinSalt = 'test-pin-salt-cinema';
    const pinHash = crypto.scryptSync('1234', pinSalt, 64).toString('hex');
    await db.execute(sql`
      INSERT INTO "staff_operator_credentials" ("tenant_id", "staff_user_id", "pin_hash", "pin_salt") VALUES
        (${TENANT_A}::uuid, ${STAFF.ALICE_BO.id}::uuid, ${pinHash}, ${pinSalt}),
        (${TENANT_A}::uuid, ${STAFF.CASHIER_CINEMA.id}::uuid, ${pinHash}, ${pinSalt})
    `);

    const TPL_A_BO = '93400000-0000-4000-8000-000000000001';
    const TPL_B_BO = '93400000-0000-4000-8000-000000000002';
    const TPL_A_CASHIER = '93400000-0000-4000-8000-000000000003';
    const TPL_A_CASHIER_DISABLED = '93400000-0000-4000-8000-000000000004';
    const TPL_B_CASHIER = '93400000-0000-4000-8000-000000000005';
    await db.execute(sql`
      INSERT INTO "permissions" ("id", "name", "category", "description")
      VALUES ('seat_delivery.receive', 'Receive Seat Delivery', 'cinema', 'Receive cinema SeatDelivery handovers and confirm seat delivery')
      ON CONFLICT ("id") DO NOTHING
    `);
    await db.execute(sql`
      INSERT INTO "role_templates" ("id", "tenant_id", "role_name", "description", "role_type", "is_system_template", "is_enabled") VALUES
        (${TPL_A_BO}::uuid, ${TENANT_A}::uuid, 'BusinessOwner', 'System BO', 'system', true, true),
        (${TPL_B_BO}::uuid, ${TENANT_B}::uuid, 'BusinessOwner', 'Tenant B BO', 'system', true, true),
        (${TPL_A_CASHIER}::uuid, ${TENANT_A}::uuid, 'Cashier', 'System Cashier', 'system', true, true),
        (${TPL_A_CASHIER_DISABLED}::uuid, ${TENANT_A}::uuid, 'Cashier_Disabled', 'Disabled Cashier', 'system', true, false),
        (${TPL_B_CASHIER}::uuid, ${TENANT_B}::uuid, 'Cashier', 'Tenant B Cashier', 'system', true, true)
    `);
    await db.execute(sql`
      INSERT INTO "role_permissions" ("tenant_id", "role_template_id", "permission_id") VALUES
        (${TENANT_A}::uuid, ${TPL_A_BO}::uuid, 'seat_delivery.receive'),
        (${TENANT_A}::uuid, ${TPL_A_CASHIER}::uuid, 'seat_delivery.receive'),
        (${TENANT_A}::uuid, ${TPL_A_CASHIER_DISABLED}::uuid, 'seat_delivery.receive')
    `);
    await db.execute(sql`
      UPDATE "role_templates" SET "role_name" = 'Cashier' WHERE "id" = ${TPL_A_CASHIER_DISABLED}::uuid
    `).catch(() => {});
    await db.execute(sql`
      INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status", "assigned_by") VALUES
        (${TENANT_A}::uuid, ${STAFF.ALICE_BO.id}::uuid, ${TPL_A_BO}::uuid, NULL, 'active', ${STAFF.ALICE_BO.id}::uuid),
        (${TENANT_B}::uuid, ${STAFF.TENANT_B_BO.id}::uuid, ${TPL_B_BO}::uuid, NULL, 'active', ${STAFF.TENANT_B_BO.id}::uuid),
        (${TENANT_A}::uuid, ${STAFF.CASHIER_CINEMA.id}::uuid, ${TPL_A_CASHIER}::uuid, ${OUTLET_CINEMA}::uuid, 'active', ${STAFF.ALICE_BO.id}::uuid),
        (${TENANT_A}::uuid, ${STAFF.CASHIER_UNASSIGNED.id}::uuid, ${TPL_A_CASHIER}::uuid, NULL, 'active', ${STAFF.ALICE_BO.id}::uuid),
        (${TENANT_A}::uuid, ${STAFF.CASHIER_OTHER_OUTLET.id}::uuid, ${TPL_A_CASHIER}::uuid, ${OUTLET_DINEIN}::uuid, 'active', ${STAFF.ALICE_BO.id}::uuid),
        (${TENANT_A}::uuid, ${STAFF.CASHIER_DISABLED.id}::uuid, ${TPL_A_CASHIER_DISABLED}::uuid, ${OUTLET_CINEMA}::uuid, 'active', ${STAFF.ALICE_BO.id}::uuid),
        (${TENANT_B}::uuid, ${STAFF.TENANT_B_CASHIER.id}::uuid, ${TPL_B_CASHIER}::uuid, ${OUTLET_B1}::uuid, 'active', ${STAFF.TENANT_B_BO.id}::uuid)
    `);
    await db.execute(sql`
      INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status", "assigned_by", "revoked_at")
      VALUES (${TENANT_A}::uuid, ${STAFF.CASHIER_REVOKED.id}::uuid, ${TPL_A_CASHIER}::uuid, ${OUTLET_CINEMA}::uuid, 'revoked', ${STAFF.ALICE_BO.id}::uuid, NOW())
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

  async function seedReleasedOrder({ outletId, stationId, contextId, fulfillmentMode, seatNumber = null, ticketStatus = 'Ready' }) {
    const billId = crypto.randomUUID();
    const orderId = crypto.randomUUID();
    const orderLineId = crypto.randomUUID();
    const ticketId = crypto.randomUUID();
    const ticketItemId = crypto.randomUUID();
    const seq = nextSeq++;
    const trackingToken = `trk-${crypto.randomUUID()}`;
    const isCinema = fulfillmentMode === 'SeatDelivery';

    await db.execute(sql`
      INSERT INTO "bills" ("id", "tenant_id", "outlet_id", "status", "subtotal_paise", "tax_paise", "total_payable_paise")
      VALUES (${billId}::uuid, ${TENANT_A}::uuid, ${outletId}::uuid, 'Open', 32000, 0, 32000)
    `);
    await db.execute(sql`
      INSERT INTO "orders" (
        "id", "tenant_id", "outlet_id", "context_id", "bill_id",
        "screen_id", "screen_label", "seat_number", "fulfillment_mode",
        "order_type", "status", "business_date", "daily_order_number",
        "subtotal_paise", "tax_paise", "total_paise", "tracking_token", "accepted_at", "released_at"
      )
      VALUES (
        ${orderId}::uuid, ${TENANT_A}::uuid, ${outletId}::uuid, ${contextId}::uuid, ${billId}::uuid,
        ${isCinema ? SCREEN_1 : null}, ${isCinema ? 'Screen 1' : null}, ${seatNumber}, ${fulfillmentMode},
        'DineIn', 'Released', '2026-12-26', ${seq},
        32000, 0, 32000, ${trackingToken}, NOW(), NOW()
      )
    `);
    await db.execute(sql`
      INSERT INTO "order_lines" ("id", "tenant_id", "order_id", "menu_item_id", "snapshot_item_name", "snapshot_base_price_paise", "quantity", "line_subtotal_paise")
      VALUES (${orderLineId}::uuid, ${TENANT_A}::uuid, ${orderId}::uuid, ${MENU_ITEM}::uuid, 'Paneer Tikka', 32000, 1, 32000)
    `);
    await db.execute(sql`
      INSERT INTO "kitchen_tickets" ("id", "tenant_id", "outlet_id", "order_id", "station_id", "business_date", "ticket_sequence", "status")
      VALUES (${ticketId}::uuid, ${TENANT_A}::uuid, ${outletId}::uuid, ${orderId}::uuid, ${stationId}::uuid, '2026-12-26', ${seq}, ${ticketStatus})
    `);
    await db.execute(sql`
      INSERT INTO "kitchen_ticket_items" (
        "id", "tenant_id", "ticket_id", "order_line_id", "item_name",
        "ordered_quantity", "awaiting_fulfillment_quantity", "prepared_quantity", "handed_over_quantity", "cancelled_quantity", "status"
      )
      VALUES (${ticketItemId}::uuid, ${TENANT_A}::uuid, ${ticketId}::uuid, ${orderLineId}::uuid, 'Paneer Tikka', 1, 1, 1, 0, 0, ${ticketStatus})
    `);

    return { billId, orderId, ticketId, ticketItemId, trackingToken };
  }

  it('1-3, 9. Cinema handover leaves order Released, customer tracking active with kitchen_handover_completed=true, and bill unchanged', async () => {
    const alice = await resolvePrincipal(STAFF.ALICE_BO.auth);
    const fx = await seedReleasedOrder({
      outletId: OUTLET_CINEMA,
      stationId: STATION_CINEMA,
      contextId: CTX_CINEMA,
      fulfillmentMode: 'SeatDelivery',
      seatNumber: 'C1',
    });

    const server = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: alice });
    try {
      const handoverRes = await server.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/kds/tickets/${fx.ticketId}/handover`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ receivingStaffId: STAFF.ALICE_BO.id, receivingStaffPin: '1234' }),
      });
      assert.equal(handoverRes.statusCode, 200);
      assert.equal(JSON.parse(handoverRes.body).ticket.status, 'HandedOver');

      // Order remains Released (non-terminal)
      const trackRes = await server.inject({
        method: 'GET',
        url: `/customer/v1/orders/${fx.orderId}?tenant_id=${TENANT_A}`,
        headers: { 'x-tracking-token': fx.trackingToken },
      });
      assert.equal(trackRes.statusCode, 200);
      const tracked = JSON.parse(trackRes.body).order;
      assert.equal(tracked.status, 'Released');
      assert.equal(tracked.fulfillment_mode, 'SeatDelivery');
      assert.equal(tracked.kitchen_handover_completed, true);
      assert.equal(tracked.screen_label, 'Screen 1');
      assert.equal(tracked.seat_number, 'C1');
      assert.equal(tracked.delivered_at, null);

      // Staff inbox reflects kitchenHandoverCompleted = true while status = Released
      const inboxRes = await server.inject({
        method: 'GET',
        url: `/staff/v1/orders?outlet_id=${OUTLET_CINEMA}&status=Released`,
      });
      assert.equal(inboxRes.statusCode, 200);
      const found = JSON.parse(inboxRes.body).orders.find((o) => o.id === fx.orderId);
      assert.ok(found);
      assert.equal(found.status, 'Released');
      assert.equal(found.kitchenHandoverCompleted, true);
      assert.equal(found.screenLabel, 'Screen 1');
      assert.equal(found.seatNumber, 'C1');

      // Bill remains Open and unpaid
      const billRes = await db.execute(sql`SELECT status, session_id FROM bills WHERE id = ${fx.billId}::uuid`);
      const billRow = (billRes.rows || billRes)[0];
      assert.equal(billRow.status, 'Open');
      assert.equal(billRow.session_id, null);
    } finally {
      await server.close();
    }
  });

  it('4. Premature seat delivery before kitchen handover is rejected with 409 kitchen_handover_incomplete', async () => {
    const alice = await resolvePrincipal(STAFF.ALICE_BO.auth);
    const fx = await seedReleasedOrder({
      outletId: OUTLET_CINEMA,
      stationId: STATION_CINEMA,
      contextId: CTX_CINEMA,
      fulfillmentMode: 'SeatDelivery',
      seatNumber: 'D7',
      ticketStatus: 'Preparing',
    });

    const server = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: alice });
    try {
      const deliverRes = await server.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx.orderId}/deliver`,
      });
      assert.equal(deliverRes.statusCode, 409);
      assert.equal(JSON.parse(deliverRes.body).error.code, 'kitchen_handover_incomplete');
    } finally {
      await server.close();
    }
  });

  it('5-9. Authorized delivery completes order, records timestamp & staff, replays idempotently, isolates other orders, and leaves bills untouched', async () => {
    const alice = await resolvePrincipal(STAFF.ALICE_BO.auth);
    const fxA = await seedReleasedOrder({
      outletId: OUTLET_CINEMA,
      stationId: STATION_CINEMA,
      contextId: CTX_CINEMA,
      fulfillmentMode: 'SeatDelivery',
      seatNumber: 'A5',
    });
    const fxB = await seedReleasedOrder({
      outletId: OUTLET_CINEMA,
      stationId: STATION_CINEMA,
      contextId: CTX_CINEMA,
      fulfillmentMode: 'SeatDelivery',
      seatNumber: 'B9',
    });

    const server = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: alice });
    try {
      // Handover A only -> Alice accepts delivery -> Deliver A
      const hoA = await server.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/kds/tickets/${fxA.ticketId}/handover`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ receivingStaffId: STAFF.ALICE_BO.id }),
      });
      assert.equal(hoA.statusCode, 200);

      const accA = await server.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fxA.orderId}/accept-delivery`,
      });
      assert.equal(accA.statusCode, 200);

      // Deliver A
      const delA1 = await server.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fxA.orderId}/deliver`,
      });
      assert.equal(delA1.statusCode, 200);
      const body1 = JSON.parse(delA1.body);
      assert.equal(body1.idempotentReplay, false);
      assert.equal(body1.order.status, 'Completed');
      assert.equal(body1.order.screenLabel, 'Screen 1');
      assert.equal(body1.order.seatNumber, 'A5');
      assert.ok(body1.order.deliveredAt);
      assert.equal(body1.order.deliveredByStaffId, STAFF.ALICE_BO.id);

      // Idempotent replay
      const delA2 = await server.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fxA.orderId}/deliver`,
      });
      assert.equal(delA2.statusCode, 200);
      const body2 = JSON.parse(delA2.body);
      assert.equal(body2.idempotentReplay, true);
      assert.equal(body2.order.deliveredAt, body1.order.deliveredAt);
      assert.equal(body2.order.deliveredByStaffId, STAFF.ALICE_BO.id);

      // Order B unaffected
      const ordBRes = await db.execute(sql`SELECT status, delivered_at FROM orders WHERE id = ${fxB.orderId}::uuid`);
      assert.equal((ordBRes.rows || ordBRes)[0].status, 'Released');
      assert.equal((ordBRes.rows || ordBRes)[0].delivered_at, null);

      // Bill A remains Open & unpaid
      const billARes = await db.execute(sql`SELECT status, session_id FROM bills WHERE id = ${fxA.billId}::uuid`);
      assert.equal((billARes.rows || billARes)[0].status, 'Open');
      assert.equal((billARes.rows || billARes)[0].session_id, null);
    } finally {
      await server.close();
    }
  });

  it('10. Restaurant DineIn handover still completes order automatically and rejects /deliver', async () => {
    const alice = await resolvePrincipal(STAFF.ALICE_BO.auth);
    const fx = await seedReleasedOrder({
      outletId: OUTLET_DINEIN,
      stationId: STATION_DINEIN,
      contextId: CTX_DINEIN,
      fulfillmentMode: null,
    });

    const server = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: alice });
    try {
      const hoRes = await server.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_DINEIN}/kds/tickets/${fx.ticketId}/handover`,
      });
      assert.equal(hoRes.statusCode, 200);

      const ordRes = await db.execute(sql`SELECT status FROM orders WHERE id = ${fx.orderId}::uuid`);
      assert.equal((ordRes.rows || ordRes)[0].status, 'Completed');

      const delRes = await server.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_DINEIN}/orders/${fx.orderId}/deliver`,
      });
      assert.equal(delRes.statusCode, 409);
      assert.equal(JSON.parse(delRes.body).error.code, 'invalid_fulfillment_mode');
    } finally {
      await server.close();
    }
  });

  it('11. Tenant isolation and role authorization enforced on seat delivery', async () => {
    const cook = await resolvePrincipal(STAFF.COOK.auth);
    const tenantBBo = await resolvePrincipal(STAFF.TENANT_B_BO.auth);
    const fx = await seedReleasedOrder({
      outletId: OUTLET_CINEMA,
      stationId: STATION_CINEMA,
      contextId: CTX_CINEMA,
      fulfillmentMode: 'SeatDelivery',
      seatNumber: 'E3',
    });

    const cookServer = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: cook });
    try {
      const res = await cookServer.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx.orderId}/deliver`,
      });
      assert.equal(res.statusCode, 403);
      assert.equal(JSON.parse(res.body).error.code, 'seat_delivery_unauthorized');
    } finally {
      await cookServer.close();
    }

    const crossTenantServer = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: tenantBBo });
    try {
      const res = await crossTenantServer.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx.orderId}/deliver`,
      });
      assert.equal(res.statusCode, 403);
    } finally {
      await crossTenantServer.close();
    }
  });

  it('12. Concurrent handover and delivery never produce an invalid order state', async () => {
    const alice = await resolvePrincipal(STAFF.ALICE_BO.auth);
    const fx = await seedReleasedOrder({
      outletId: OUTLET_CINEMA,
      stationId: STATION_CINEMA,
      contextId: CTX_CINEMA,
      fulfillmentMode: 'SeatDelivery',
      seatNumber: 'F2',
    });

    const server = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: alice });
    try {
      const [hoRes, delRes] = await Promise.all([
        server.inject({
          method: 'POST',
          url: `/staff/v1/outlets/${OUTLET_CINEMA}/kds/tickets/${fx.ticketId}/handover`,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ receivingStaffId: STAFF.ALICE_BO.id, receivingStaffPin: '1234' }),
        }),
        server.inject({
          method: 'POST',
          url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx.orderId}/deliver`,
        }),
      ]);

      assert.equal(hoRes.statusCode, 200);
      assert.ok([200, 409].includes(delRes.statusCode));

      const ordRes = await db.execute(sql`SELECT status, delivered_at FROM orders WHERE id = ${fx.orderId}::uuid`);
      const row = (ordRes.rows || ordRes)[0];
      if (delRes.statusCode === 200) {
        assert.equal(row.status, 'Completed');
        assert.ok(row.delivered_at);
      } else {
        assert.equal(row.status, 'Released');
        assert.equal(row.delivered_at, null);
      }
    } finally {
      await server.close();
    }
  });

  it('13. Customer API GET /customer/v1/orders/:id returns ISO delivered_at after delivery, null before, and omits delivered_by_staff_id', async () => {
    const alice = await resolvePrincipal(STAFF.ALICE_BO.auth);
    const fx = await seedReleasedOrder({
      outletId: OUTLET_CINEMA,
      stationId: STATION_CINEMA,
      contextId: CTX_CINEMA,
      fulfillmentMode: 'SeatDelivery',
      seatNumber: 'G5',
    });

    const server = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: alice });
    try {
      const hoRes = await server.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/kds/tickets/${fx.ticketId}/handover`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ receivingStaffId: STAFF.ALICE_BO.id }),
      });
      assert.equal(hoRes.statusCode, 200);

      const accRes = await server.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx.orderId}/accept-delivery`,
      });
      assert.equal(accRes.statusCode, 200);

      // Undelivered: delivered_at must be null, delivered_by_staff_id not exposed
      const preTrackRes = await server.inject({
        method: 'GET',
        url: `/customer/v1/orders/${fx.orderId}?tenant_id=${TENANT_A}`,
        headers: { 'x-tracking-token': fx.trackingToken },
      });
      assert.equal(preTrackRes.statusCode, 200);
      const preOrder = JSON.parse(preTrackRes.body).order;
      assert.equal(preOrder.status, 'Released');
      assert.equal(preOrder.delivered_at, null);
      assert.equal('delivered_by_staff_id' in preOrder, false);

      // Deliver order
      const delRes = await server.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx.orderId}/deliver`,
      });
      assert.equal(delRes.statusCode, 200);
      const delBody = JSON.parse(delRes.body).order;

      // Delivered: ISO-8601 delivered_at matches persisted timestamp, staff ID omitted
      const postTrackRes = await server.inject({
        method: 'GET',
        url: `/customer/v1/orders/${fx.orderId}?tenant_id=${TENANT_A}`,
        headers: { 'x-tracking-token': fx.trackingToken },
      });
      assert.equal(postTrackRes.statusCode, 200);
      const postOrder = JSON.parse(postTrackRes.body).order;
      assert.equal(postOrder.status, 'Completed');
      assert.ok(postOrder.delivered_at);
      assert.equal(postOrder.delivered_at, delBody.deliveredAt);
      assert.equal('delivered_by_staff_id' in postOrder, false);
    } finally {
      await server.close();
    }
  });

  it('14. Cashier dynamic RBAC authorization enforces outlet assignment, tenant isolation, and active/non-revoked state without touching bills', async () => {
    const alice = await resolvePrincipal(STAFF.ALICE_BO.auth);
    const cashierCinema = await resolvePrincipal(STAFF.CASHIER_CINEMA.auth);
    const cashierUnassigned = await resolvePrincipal(STAFF.CASHIER_UNASSIGNED.auth);
    const cashierOtherOutlet = await resolvePrincipal(STAFF.CASHIER_OTHER_OUTLET.auth);
    const cashierRevoked = await resolvePrincipal(STAFF.CASHIER_REVOKED.auth);
    const cashierDisabled = await resolvePrincipal(STAFF.CASHIER_DISABLED.auth);
    const tenantBCashier = await resolvePrincipal(STAFF.TENANT_B_CASHIER.auth);

    const fx = await seedReleasedOrder({
      outletId: OUTLET_CINEMA,
      stationId: STATION_CINEMA,
      contextId: CTX_CINEMA,
      fulfillmentMode: 'SeatDelivery',
      seatNumber: 'H1',
    });

    // Handover via Alice BO -> Cashier Cinema accepts custody
    const aliceServer = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: alice });
    try {
      const hoRes = await aliceServer.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/kds/tickets/${fx.ticketId}/handover`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ receivingStaffId: STAFF.CASHIER_CINEMA.id }),
      });
      assert.equal(hoRes.statusCode, 200);
    } finally {
      await aliceServer.close();
    }

    const cinCashierAccSrv = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: cashierCinema });
    try {
      const accRes = await cinCashierAccSrv.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx.orderId}/accept-delivery`,
      });
      assert.equal(accRes.statusCode, 200);
    } finally {
      await cinCashierAccSrv.close();
    }

    // Negative boundary checks before delivery succeeds
    for (const [label, principal] of [
      ['unassigned cashier', cashierUnassigned],
      ['other-outlet cashier', cashierOtherOutlet],
      ['revoked cashier', cashierRevoked],
      ['disabled cashier', cashierDisabled],
      ['cross-tenant cashier', tenantBCashier],
    ]) {
      const srv = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: principal });
      try {
        const res = await srv.inject({
          method: 'POST',
          url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx.orderId}/deliver`,
        });
        assert.equal(res.statusCode, 403, `Expected 403 for ${label}, got ${res.statusCode}`);
      } finally {
        await srv.close();
      }
    }

    // Active Cashier assigned to OUTLET_CINEMA succeeds
    const cashierServer = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: cashierCinema });
    try {
      const res = await cashierServer.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx.orderId}/deliver`,
      });
      assert.equal(res.statusCode, 200);
      const body = JSON.parse(res.body);
      assert.equal(body.order.status, 'Completed');
      assert.equal(body.order.deliveredByStaffId, STAFF.CASHIER_CINEMA.id);
      assert.ok(body.order.deliveredAt);

      // Bill remains Open with 0 payments
      const billRes = await db.execute(sql`
        SELECT status, session_id,
               (SELECT count(*)::int FROM payments WHERE bill_id = ${fx.billId}::uuid) AS payment_count
        FROM bills WHERE id = ${fx.billId}::uuid
      `);
      const bill = (billRes.rows || billRes)[0];
      assert.equal(bill.status, 'Open');
      assert.equal(bill.session_id, null);
      assert.equal(bill.payment_count, 0);
    } finally {
      await cashierServer.close();
    }
  });
});
