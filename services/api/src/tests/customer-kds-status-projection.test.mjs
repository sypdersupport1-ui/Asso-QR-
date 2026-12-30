/**
 * services/api/src/tests/customer-kds-status-projection.test.mjs
 *
 * PO-DIR-CUSTOMER-KDS-STATUS-PROJECTION-FIX-01
 * Verifies read-time customer tracking status projection on GET /customer/v1/orders/:id
 * from kitchen_tickets & kitchen_ticket_items without mutating orders.status in PostgreSQL.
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
import {
  bumpKitchenTicketItemOperation,
  handoverKitchenTicketOperation,
} from '../domain/kitchen-service.ts';

const MIGRATIONS_DIR = path.resolve('packages/db/migrations');
const JOURNAL_PATH = path.join(MIGRATIONS_DIR, 'meta', '_journal.json');

const TENANT_A = '96000000-0000-4000-8000-000000000001';
const TENANT_B = '96000000-0000-4000-8000-000000000002';
const OUTLET_CINEMA = '96100000-0000-4000-8000-000000000001';
const OUTLET_DINEIN = '96100000-0000-4000-8000-000000000002';
const OUTLET_B1 = '96100000-0000-4000-8000-000000000003';

const STATION_HOT = '96150000-0000-4000-8000-000000000001';
const STATION_COLD = '96150000-0000-4000-8000-000000000002';
const STATION_DINEIN = '96150000-0000-4000-8000-000000000003';

const SCREEN_1 = '96160000-0000-4000-8000-000000000001';
const CTX_CINEMA = '96180000-0000-4000-8000-000000000001';
const CTX_DINEIN = '96180000-0000-4000-8000-000000000002';
const CTX_B1 = '96180000-0000-4000-8000-000000000003';

const MENU_CAT = '96170000-0000-4000-8000-000000000001';
const MENU_ITEM_1 = '96170000-0000-4000-8000-000000000002';
const MENU_ITEM_2 = '96170000-0000-4000-8000-000000000003';

const STAFF_ALICE_ID = '96200000-0000-4000-8000-000000000001';
const STAFF_ALICE_AUTH = '96300000-0000-4000-8000-000000000001';

const GUEST_A_ID = '96400000-0000-4000-8000-000000000001';
const GUEST_B_ID = '96400000-0000-4000-8000-000000000002';
const GUEST_A_TOKEN = 'gst_kds_proj_a_001';
const GUEST_B_TOKEN = 'gst_kds_proj_b_002';

describe('Customer KDS Status Projection (GET /customer/v1/orders/:id)', () => {
  let pg;
  let db;
  let server;
  let alicePrincipal;
  let seq = 1;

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
      for (const stmt of sqlContent.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean)) {
        await pg.exec(stmt);
      }
    }

    await db.execute(sql`
      INSERT INTO "tenants" ("id", "name", "slug") VALUES
        (${TENANT_A}::uuid, 'The Grand Bistro', 'grand-bistro'),
        (${TENANT_B}::uuid, 'Other Bistro', 'other-bistro')
    `);

    await db.execute(sql`
      INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone", "currency", "kds_handover_mode", "universal_cinema_enabled") VALUES
        (${OUTLET_CINEMA}::uuid, ${TENANT_A}::uuid, 'Uptown Express', 'Asia/Kolkata', 'INR', 'STATION_DIRECT', true),
        (${OUTLET_DINEIN}::uuid, ${TENANT_A}::uuid, 'Downtown DineIn', 'Asia/Kolkata', 'INR', 'STATION_DIRECT', false),
        (${OUTLET_B1}::uuid, ${TENANT_B}::uuid, 'Other Outlet', 'Asia/Kolkata', 'INR', 'STATION_DIRECT', false)
    `);

    await db.execute(sql`
      INSERT INTO "kitchen_stations" ("id", "tenant_id", "outlet_id", "station_code", "station_name", "station_type", "is_active") VALUES
        (${STATION_HOT}::uuid, ${TENANT_A}::uuid, ${OUTLET_CINEMA}::uuid, 'HOT', 'Hot Kitchen', 'PREPARATION', true),
        (${STATION_COLD}::uuid, ${TENANT_A}::uuid, ${OUTLET_CINEMA}::uuid, 'COLD', 'Cold Bar', 'PREPARATION', true),
        (${STATION_DINEIN}::uuid, ${TENANT_A}::uuid, ${OUTLET_DINEIN}::uuid, 'MAIN', 'Main Kitchen', 'PREPARATION', true)
    `);

    await db.execute(sql`
      INSERT INTO "cinema_screens" ("id", "tenant_id", "outlet_id", "screen_code", "screen_label", "is_active")
      VALUES (${SCREEN_1}::uuid, ${TENANT_A}::uuid, ${OUTLET_CINEMA}::uuid, 'SCR-1', 'Screen 1', true)
    `);

    await db.execute(sql`
      INSERT INTO "service_contexts" ("id", "tenant_id", "outlet_id", "label", "context_type", "uses_table_session", "is_active") VALUES
        (${CTX_CINEMA}::uuid, ${TENANT_A}::uuid, ${OUTLET_CINEMA}::uuid, 'Cinema Universal', 'Takeaway', false, true),
        (${CTX_DINEIN}::uuid, ${TENANT_A}::uuid, ${OUTLET_DINEIN}::uuid, 'Table 4', 'DineIn', true, true),
        (${CTX_B1}::uuid, ${TENANT_B}::uuid, ${OUTLET_B1}::uuid, 'Table B1', 'DineIn', true, true)
    `);

    await db.execute(sql`
      INSERT INTO "menu_categories" ("id", "tenant_id", "name", "display_order", "is_active")
      VALUES (${MENU_CAT}::uuid, ${TENANT_A}::uuid, 'Mains', 1, true)
    `);

    await db.execute(sql`
      INSERT INTO "menu_items" ("id", "tenant_id", "category_id", "name", "master_price_paise", "is_active") VALUES
        (${MENU_ITEM_1}::uuid, ${TENANT_A}::uuid, ${MENU_CAT}::uuid, 'Paneer Tikka', 32000, true),
        (${MENU_ITEM_2}::uuid, ${TENANT_A}::uuid, ${MENU_CAT}::uuid, 'Butter Chicken', 42000, true)
    `);

    await db.execute(sql`
      INSERT INTO "staff_users" ("id", "tenant_id", "supabase_user_id", "email", "name", "role", "is_active", "is_email_verified", "requires_verification")
      VALUES (${STAFF_ALICE_ID}::uuid, ${TENANT_A}::uuid, ${STAFF_ALICE_AUTH}::uuid, 'alice@grand.local', 'Alice', 'Manager', true, true, false)
    `);
    await db.execute(sql`
      INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id") VALUES
        (${TENANT_A}::uuid, ${STAFF_ALICE_ID}::uuid, ${OUTLET_CINEMA}::uuid),
        (${TENANT_A}::uuid, ${STAFF_ALICE_ID}::uuid, ${OUTLET_DINEIN}::uuid)
    `);
    const alicePinSalt = 'kds-proj-salt';
    const alicePinHash = crypto.scryptSync('1234', alicePinSalt, 64).toString('hex');
    await db.execute(sql`
      INSERT INTO "staff_operator_credentials" ("tenant_id", "staff_user_id", "pin_hash", "pin_salt")
      VALUES (${TENANT_A}::uuid, ${STAFF_ALICE_ID}::uuid, ${alicePinHash}, ${alicePinSalt})
    `);
    await db.execute(sql`
      INSERT INTO "permissions" ("id", "name", "category", "description")
      VALUES ('seat_delivery.receive', 'Receive Seat Delivery', 'cinema', 'Receive cinema SeatDelivery handovers and confirm seat delivery')
      ON CONFLICT ("id") DO NOTHING
    `);
    await db.execute(sql`
      INSERT INTO "role_templates" ("tenant_id", "role_name", "is_system_template")
      VALUES (${TENANT_A}::uuid, 'BusinessOwner', true)
      ON CONFLICT DO NOTHING
    `);
    await db.execute(sql`
      INSERT INTO "role_permissions" ("tenant_id", "role_template_id", "permission_id")
      SELECT ${TENANT_A}::uuid, id, 'seat_delivery.receive'
      FROM "role_templates" WHERE "tenant_id" = ${TENANT_A}::uuid AND "role_name" = 'BusinessOwner' LIMIT 1
    `);
    await db.execute(sql`
      INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status")
      SELECT ${TENANT_A}::uuid, ${STAFF_ALICE_ID}::uuid, id, NULL, 'active'
      FROM "role_templates" WHERE "tenant_id" = ${TENANT_A}::uuid AND "role_name" = 'BusinessOwner' LIMIT 1
    `);

    const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
    await db.execute(sql`
      INSERT INTO "guest_sessions" ("id", "tenant_id", "outlet_id", "context_id", "token_hash", "context_generation", "expires_at", "last_activity_at", "absolute_expires_at", "created_at") VALUES
        (${GUEST_A_ID}::uuid, ${TENANT_A}::uuid, ${OUTLET_CINEMA}::uuid, ${CTX_CINEMA}::uuid, ${sha256(GUEST_A_TOKEN)}, 1, NOW() + INTERVAL '2 hours', NOW(), NOW() + INTERVAL '6 hours', NOW()),
        (${GUEST_B_ID}::uuid, ${TENANT_B}::uuid, ${OUTLET_B1}::uuid, ${CTX_B1}::uuid, ${sha256(GUEST_B_TOKEN)}, 1, NOW() + INTERVAL '2 hours', NOW(), NOW() + INTERVAL '6 hours', NOW())
    `);

    alicePrincipal = {
      userId: STAFF_ALICE_ID,
      tenantId: TENANT_A,
      supabaseUserId: STAFF_ALICE_AUTH,
      role: 'Manager',
      roles: ['BusinessOwner'],
      roleAssignments: [{ roleTemplateId: crypto.randomUUID(), roleName: 'BusinessOwner', outletId: null }],
      assignedOutletIds: [OUTLET_CINEMA, OUTLET_DINEIN],
    };
    server = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: alicePrincipal });
  });

  after(async () => {
    await server?.close();
    await pg?.close();
  });

  async function seedOrderWithTickets({
    outletId = OUTLET_CINEMA,
    contextId = CTX_CINEMA,
    fulfillmentMode = 'SeatDelivery',
    orderStatus = 'Released',
    guestSessionId = GUEST_A_ID,
    tickets = [{ stationId: STATION_HOT, items: ['Paneer Tikka', 'Butter Chicken'] }],
  } = {}) {
    const orderId = crypto.randomUUID();
    const trackingToken = `trk_${crypto.randomBytes(12).toString('hex')}`;
    const orderNum = seq++;
    const hasBill = orderStatus === 'Released' || orderStatus === 'Completed';
    const billId = hasBill ? crypto.randomUUID() : null;
    const sessionId = fulfillmentMode === 'DineIn' ? crypto.randomUUID() : null;

    if (sessionId) {
      await db.execute(sql`
        INSERT INTO "table_sessions" ("id", "tenant_id", "outlet_id", "context_id", "status")
        VALUES (${sessionId}::uuid, ${TENANT_A}::uuid, ${outletId}::uuid, ${contextId}::uuid, 'Open')
      `);
    }

    if (billId) {
      await db.execute(sql`
        INSERT INTO "bills" ("id", "tenant_id", "outlet_id", "session_id", "subtotal_paise", "tax_paise", "round_off_paise", "total_payable_paise", "status")
        VALUES (${billId}::uuid, ${TENANT_A}::uuid, ${outletId}::uuid, ${sessionId ? sql`${sessionId}::uuid` : null}, 74000, 0, 0, 74000, 'Open')
      `);
    }

    await db.execute(sql`
      INSERT INTO "orders" (
        "id", "tenant_id", "outlet_id", "context_id", "session_id", "bill_id", "guest_session_id",
        "status", "business_date", "daily_order_number", "released_at",
        "subtotal_paise", "tax_paise", "total_paise", "tracking_token",
        "screen_id", "screen_label", "seat_number", "fulfillment_mode"
      ) VALUES (
        ${orderId}::uuid, ${TENANT_A}::uuid, ${outletId}::uuid, ${contextId}::uuid,
        ${sessionId ? sql`${sessionId}::uuid` : null}, ${billId ? sql`${billId}::uuid` : null}, ${guestSessionId ? sql`${guestSessionId}::uuid` : null},
        ${orderStatus},
        ${orderStatus === 'Released' || orderStatus === 'Completed' ? '2026-12-29' : null},
        ${orderStatus === 'Released' || orderStatus === 'Completed' ? orderNum : null},
        ${orderStatus === 'Released' || orderStatus === 'Completed' ? sql`NOW()` : null},
        74000, 0, 74000, ${trackingToken},
        ${fulfillmentMode === 'SeatDelivery' ? sql`${SCREEN_1}::uuid` : null},
        ${fulfillmentMode === 'SeatDelivery' ? 'Screen 1' : null},
        ${fulfillmentMode === 'SeatDelivery' ? 'Z80' : null},
        ${fulfillmentMode}
      )
    `);

    const line1Id = crypto.randomUUID();
    const line2Id = crypto.randomUUID();
    await db.execute(sql`
      INSERT INTO "order_lines" ("id", "tenant_id", "order_id", "menu_item_id", "snapshot_item_name", "snapshot_base_price_paise", "quantity", "line_subtotal_paise", "tax_paise") VALUES
        (${line1Id}::uuid, ${TENANT_A}::uuid, ${orderId}::uuid, ${MENU_ITEM_1}::uuid, 'Paneer Tikka', 32000, 1, 32000, 0),
        (${line2Id}::uuid, ${TENANT_A}::uuid, ${orderId}::uuid, ${MENU_ITEM_2}::uuid, 'Butter Chicken', 42000, 1, 42000, 0)
    `);

    const createdTickets = [];
    for (const tSpec of tickets) {
      const ticketId = crypto.randomUUID();
      const ticketSeq = seq++;
      await db.execute(sql`
        INSERT INTO "kitchen_tickets" ("id", "tenant_id", "outlet_id", "order_id", "station_id", "business_date", "ticket_sequence", "status")
        VALUES (${ticketId}::uuid, ${TENANT_A}::uuid, ${outletId}::uuid, ${orderId}::uuid, ${tSpec.stationId}::uuid, '2026-12-29', ${ticketSeq}, 'New')
      `);
      const itemIds = [];
      for (let idx = 0; idx < tSpec.items.length; idx++) {
        const ktiId = crypto.randomUUID();
        const lineRef = idx === 0 ? line1Id : line2Id;
        await db.execute(sql`
          INSERT INTO "kitchen_ticket_items" (
            "id", "tenant_id", "ticket_id", "order_line_id", "item_name",
            "ordered_quantity", "prepared_quantity", "handed_over_quantity", "cancelled_quantity", "awaiting_fulfillment_quantity",
            "status"
          ) VALUES (
            ${ktiId}::uuid, ${TENANT_A}::uuid, ${ticketId}::uuid, ${lineRef}::uuid, ${tSpec.items[idx]},
            1, 0, 0, 0, 1, 'New'
          )
        `);
        itemIds.push(ktiId);
      }
      createdTickets.push({ ticketId, itemIds });
    }

    return { orderId, trackingToken, createdTickets };
  }

  async function fetchCustomerOrder(orderId, headers) {
    const res = await server.inject({
      method: 'GET',
      url: `/customer/v1/orders/${orderId}`,
      headers,
    });
    return { status: res.statusCode, headers: res.headers, body: JSON.parse(res.body) };
  }

  it('1-6, 9-11. Single-ticket item progression: Released (New) -> Preparing (partial & full) -> Ready -> HandedOver (Released + handover) -> Completed', async () => {
    const fx = await seedOrderWithTickets();
    const t0 = fx.createdTickets[0];

    // 1. All kitchen items New -> customer sees Released
    const r1 = await fetchCustomerOrder(fx.orderId, { 'x-tracking-token': fx.trackingToken });
    assert.equal(r1.status, 200);
    assert.equal(r1.body.order.status, 'Released');
    assert.equal(r1.body.order.session_id, null);
    assert.equal(r1.body.order.screen_label, 'Screen 1');
    assert.equal(r1.body.order.seat_number, 'Z80');
    assert.equal(r1.body.order.kitchen_handover_completed, false);

    // 2 & 4. One item enters Preparing, second still New -> Preparing
    await db.transaction(async (tx) => {
      await bumpKitchenTicketItemOperation(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_CINEMA,
        ticketId: t0.ticketId,
        ticketItemId: t0.itemIds[0],
        toStatus: 'Preparing',
        actorStaffId: STAFF_ALICE_ID,
      });
    });
    const r2 = await fetchCustomerOrder(fx.orderId, { 'x-tracking-token': fx.trackingToken });
    assert.equal(r2.body.order.status, 'Preparing');

    // 3. Both items Preparing -> Preparing
    await db.transaction(async (tx) => {
      await bumpKitchenTicketItemOperation(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_CINEMA,
        ticketId: t0.ticketId,
        ticketItemId: t0.itemIds[1],
        toStatus: 'Preparing',
        actorStaffId: STAFF_ALICE_ID,
      });
    });
    const r3 = await fetchCustomerOrder(fx.orderId, { 'x-tracking-token': fx.trackingToken });
    assert.equal(r3.body.order.status, 'Preparing');

    // 5. One item Ready, second still Preparing -> Preparing
    await db.transaction(async (tx) => {
      await bumpKitchenTicketItemOperation(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_CINEMA,
        ticketId: t0.ticketId,
        ticketItemId: t0.itemIds[0],
        toStatus: 'Ready',
        actorStaffId: STAFF_ALICE_ID,
      });
    });
    const r5 = await fetchCustomerOrder(fx.orderId, { 'x-tracking-token': fx.trackingToken });
    assert.equal(r5.body.order.status, 'Preparing');

    // 6. All active items Ready -> Ready
    await db.transaction(async (tx) => {
      await bumpKitchenTicketItemOperation(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_CINEMA,
        ticketId: t0.ticketId,
        ticketItemId: t0.itemIds[1],
        toStatus: 'Ready',
        actorStaffId: STAFF_ALICE_ID,
      });
    });
    const r6 = await fetchCustomerOrder(fx.orderId, { 'x-tracking-token': fx.trackingToken });
    assert.equal(r6.body.order.status, 'Ready');
    assert.equal(r6.body.order.kitchen_handover_completed, false);

    // Confirm underlying DB orders.status remained 'Released' throughout
    const dbStatusRes = await db.execute(sql`SELECT status FROM orders WHERE id = ${fx.orderId}::uuid`);
    assert.equal((dbStatusRes.rows || dbStatusRes)[0].status, 'Released');

    // 10. Cinema HandedOver -> Released with kitchen_handover_completed=true
    await db.transaction(async (tx) => {
      await handoverKitchenTicketOperation(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_CINEMA,
        ticketId: t0.ticketId,
        actorStaffId: STAFF_ALICE_ID,
        receivingStaffId: STAFF_ALICE_ID,
        receivingStaffPin: '1234',
        actorRole: 'BusinessOwner',
      });
    });
    const r10 = await fetchCustomerOrder(fx.orderId, { 'x-tracking-token': fx.trackingToken });
    assert.equal(r10.body.order.status, 'Released');
    assert.equal(r10.body.order.kitchen_handover_completed, true);

    // 11. Assigned delivery employee accepts handover, then completes cinema final delivery -> Completed
    const acceptRes = await server.inject({
      method: 'POST',
      url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx.orderId}/accept-delivery`,
    });
    assert.equal(acceptRes.statusCode, 200, acceptRes.body);
    const delRes = await server.inject({
      method: 'POST',
      url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx.orderId}/deliver`,
    });
    assert.equal(delRes.statusCode, 200, delRes.body);
    const r11 = await fetchCustomerOrder(fx.orderId, { 'x-tracking-token': fx.trackingToken });
    assert.equal(r11.body.order.status, 'Completed');
    assert.ok(r11.body.order.delivered_at);
  });

  it('7. Cancelled items are excluded from readiness aggregation and all-cancelled never marks Ready', async () => {
    const fx = await seedOrderWithTickets();
    const t0 = fx.createdTickets[0];

    // Item 1 Ready, Item 2 Cancelled -> Ready
    await db.execute(sql`UPDATE kitchen_ticket_items SET status = 'Ready', prepared_quantity = 1 WHERE id = ${t0.itemIds[0]}::uuid`);
    await db.execute(sql`UPDATE kitchen_ticket_items SET status = 'Cancelled', cancelled_quantity = 1, awaiting_fulfillment_quantity = 0 WHERE id = ${t0.itemIds[1]}::uuid`);

    const resReady = await fetchCustomerOrder(fx.orderId, { 'x-tracking-token': fx.trackingToken });
    assert.equal(resReady.body.order.status, 'Ready');

    // All items Cancelled -> never Ready
    await db.execute(sql`UPDATE kitchen_ticket_items SET status = 'Cancelled', prepared_quantity = 0, cancelled_quantity = 1, awaiting_fulfillment_quantity = 0 WHERE id = ${t0.itemIds[0]}::uuid`);
    const resAllCancelled = await fetchCustomerOrder(fx.orderId, { 'x-tracking-token': fx.trackingToken });
    assert.notEqual(resAllCancelled.body.order.status, 'Ready');
  });

  it('8. Multiple kitchen tickets aggregate accurately (Ready + New -> Preparing; Ready + Ready -> Ready)', async () => {
    const fx = await seedOrderWithTickets({
      tickets: [
        { stationId: STATION_HOT, items: ['Paneer Tikka'] },
        { stationId: STATION_COLD, items: ['Butter Chicken'] },
      ],
    });
    const [tHot, tCold] = fx.createdTickets;

    // Hot ticket Ready, Cold ticket still New -> Preparing
    await db.transaction(async (tx) => {
      await bumpKitchenTicketItemOperation(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_CINEMA,
        ticketId: tHot.ticketId,
        ticketItemId: tHot.itemIds[0],
        toStatus: 'Preparing',
        actorStaffId: STAFF_ALICE_ID,
      });
      await bumpKitchenTicketItemOperation(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_CINEMA,
        ticketId: tHot.ticketId,
        ticketItemId: tHot.itemIds[0],
        toStatus: 'Ready',
        actorStaffId: STAFF_ALICE_ID,
      });
    });
    const rPartial = await fetchCustomerOrder(fx.orderId, { 'x-tracking-token': fx.trackingToken });
    assert.equal(rPartial.body.order.status, 'Preparing');

    // Cold ticket also Ready -> Ready
    await db.transaction(async (tx) => {
      await bumpKitchenTicketItemOperation(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_CINEMA,
        ticketId: tCold.ticketId,
        ticketItemId: tCold.itemIds[0],
        toStatus: 'Preparing',
        actorStaffId: STAFF_ALICE_ID,
      });
      await bumpKitchenTicketItemOperation(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_CINEMA,
        ticketId: tCold.ticketId,
        ticketItemId: tCold.itemIds[0],
        toStatus: 'Ready',
        actorStaffId: STAFF_ALICE_ID,
      });
    });
    const rReady = await fetchCustomerOrder(fx.orderId, { 'x-tracking-token': fx.trackingToken });
    assert.equal(rReady.body.order.status, 'Ready');
  });

  it('12. Restaurant DineIn handover still completes order automatically', async () => {
    const fx = await seedOrderWithTickets({
      outletId: OUTLET_DINEIN,
      contextId: CTX_DINEIN,
      fulfillmentMode: 'DineIn',
      tickets: [{ stationId: STATION_DINEIN, items: ['Paneer Tikka'] }],
    });
    const t0 = fx.createdTickets[0];
    await db.transaction(async (tx) => {
      await bumpKitchenTicketItemOperation(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_DINEIN,
        ticketId: t0.ticketId,
        ticketItemId: t0.itemIds[0],
        toStatus: 'Preparing',
        actorStaffId: STAFF_ALICE_ID,
      });
      await bumpKitchenTicketItemOperation(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_DINEIN,
        ticketId: t0.ticketId,
        ticketItemId: t0.itemIds[0],
        toStatus: 'Ready',
        actorStaffId: STAFF_ALICE_ID,
      });
      await handoverKitchenTicketOperation(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_DINEIN,
        ticketId: t0.ticketId,
        actorStaffId: STAFF_ALICE_ID,
        actorRole: 'BusinessOwner',
      });
    });

    const res = await fetchCustomerOrder(fx.orderId, { 'x-tracking-token': fx.trackingToken });
    assert.equal(res.status, 200);
    assert.equal(res.body.order.status, 'Completed');
  });

  it('13 & 14. Non-Released statuses never overwritten; no-ticket orders stay Released; auth & cross-tenant protections intact', async () => {
    const pendingFx = await seedOrderWithTickets({ orderStatus: 'AwaitingStaffAcceptance', tickets: [] });
    const cancelledFx = await seedOrderWithTickets({ orderStatus: 'Cancelled', tickets: [] });
    const noTicketReleased = await seedOrderWithTickets({ orderStatus: 'Released', tickets: [] });

    assert.equal((await fetchCustomerOrder(pendingFx.orderId, { 'x-tracking-token': pendingFx.trackingToken })).body.order.status, 'AwaitingStaffAcceptance');
    assert.equal((await fetchCustomerOrder(cancelledFx.orderId, { 'x-tracking-token': cancelledFx.trackingToken })).body.order.status, 'Cancelled');
    assert.equal((await fetchCustomerOrder(noTicketReleased.orderId, { 'x-tracking-token': noTicketReleased.trackingToken })).body.order.status, 'Released');

    // Invalid tracking token -> 401
    const badTok = await fetchCustomerOrder(noTicketReleased.orderId, { 'x-tracking-token': 'wrong-token' });
    assert.equal(badTok.status, 401);

    // Cross-tenant guest cookie -> 401/404
    const crossTenant = await fetchCustomerOrder(noTicketReleased.orderId, { cookie: `asso_guest_session=${GUEST_B_TOKEN}` });
    assert.ok(crossTenant.status === 401 || crossTenant.status === 404);
  });
});
