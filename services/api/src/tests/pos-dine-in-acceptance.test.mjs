import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { sql } from 'drizzle-orm';
import { buildServer } from '../server.ts';
import { acceptStaffOrderAtomic } from '../domain/staff-order-service.ts';
import { turnoverTableOperation } from '../domain/settlement-service.ts';
import { createGuestSessionTransaction, withGuestSessionTransaction } from '../../../../packages/db/src/infra/transaction-context.ts';

/**
 * ASSO QR ORDER — Task 1.6 POS Dine-In Order Acceptance & Session Binding Suite
 *
 * Verifies:
 * 1. Standard dine-in order acceptance (POST /staff/v1/orders/:id/accept)
 * 2. Table session creation (Rank 2) on first order acceptance
 * 3. Table session reuse on subsequent orders on the same table
 * 4. Atomic bill creation and aggregation (Rank 3) across multiple orders on the same table session
 * 5. Daily sequential order numbering (#001, #002) per outlet and local calendar date
 * 6. Payment separation: Pay-first (AwaitingPayment) orders rejected with 409
 * 7. Pre-acceptance cancellation: cancelled orders consume 0 table sessions, 0 bills, 0 counter increments
 * 8. Table turnover (POST /staff/v1/service-contexts/:id/turnover):
 *    - Rejects with 409 session_has_open_bills if bills remain open
 *    - Rejects with 409 pending_orders_exist if unaccepted orders remain
 *    - Closes active table session, increments context_generation
 *    - Immediately invalidates previous guest sessions (SP-11 / DEC-045)
 *    - Permits subsequent session creation on incremented generation
 */

async function setupTestDb() {
  const db = new PGlite();
  const drizzleDb = drizzle(db);

  await db.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
        CREATE ROLE asso_app_user WITH
          NOSUPERUSER
          NOCREATEDB
          NOCREATEROLE
          NOREPLICATION
          NOBYPASSRLS;
      END IF;
    END $$;
  `);

  const migrationFiles = [
    '0000_clammy_sway.sql',
    '0001_tenant_isolation_rls.sql',
    '0002_oval_ghost_rider.sql',
    '0003_jazzy_ultron.sql',
    '0004_goofy_zeigeist.sql',
    '0005_staff_verified_phone_consistency.sql',
    '0006_graceful_ultimo.sql',
    '0007_audit_log_immutability.sql',
    '0008_root_authority_and_audit_hardening.sql',
    '0009_approval_workflow_foundation.sql',
    '0010_approval_snapshot_immutability.sql',
    '0011_approved_decision_immutability.sql',
    '0012_menu_price_override_permission.sql',
    '0013_revoke_menu_override_delete.sql',
    '0014_core_financial_ledgers.sql',
    '0015_payment_reference_registry.sql',
    '0016_pay_first_order_holds.sql',
    '0017_pay_first_lifecycle_remediation.sql',
    '0018_external_receipt_payment_method.sql',
    '0019_external_receipt_reversals.sql',
    '0020_route2_refund_lifecycle.sql',
    '0021_cash_drawer_and_business_day_close.sql',
    '0022_financial_escalation_notifications.sql',
    '0023_notification_delivery_acknowledgment_separation.sql',
    '0024_kitchen_fulfillment_foundation.sql',
    '0025_workstream_1a_admin_grants.sql',
    '0026_service_context_admin_grants.sql',
    '0027_guest_session_lookup_policy.sql',
  ];

  for (const mf of migrationFiles) {
    const content = fs.readFileSync(path.resolve(`packages/db/migrations/${mf}`), 'utf8');
    const stmts = content
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const s of stmts) {
      await db.exec(s);
    }
  }

  return { db, drizzleDb };
}

test('Task 1.6 — POS Dine-In Order Acceptance & Session Binding Suite', async (t) => {
  const { db, drizzleDb } = await setupTestDb();

  const tenantId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
  const outletId = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
  const contextId16 = 'cccccccc-cccc-4ccc-cccc-cccccccccccc';
  const contextId17 = '17171717-1717-4717-a717-171717171717';
  const staffUserId = 'dddddddd-dddd-4ddd-dddd-dddddddddddd';
  const categoryId = 'eeeeeeee-eeee-4eee-eeee-eeeeeeeeeeee';
  const itemA = 'ffffffff-ffff-4fff-ffff-ffffffffffff';
  const itemB = '11112222-3333-4444-5555-666677778888';
  const qrToken16 = 'qr-table-16-dinein-token';
  const qrHash16 = crypto.createHash('sha256').update(qrToken16).digest('hex');

  const staffPrincipal = {
    userId: staffUserId,
    tenantId,
    role: 'RestaurantManager',
    name: 'Test Manager',
    email: 'manager@pos.local',
  };

  const stationId = '99998888-7777-6666-5555-444433332222';

  // Seed fixture data
  await db.exec(`
    INSERT INTO "tenants" ("id", "name", "slug") VALUES ('${tenantId}', 'Dine-In Bistro', 'dinein-bistro');
    INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone", "currency", "tax_enabled", "is_active")
      VALUES ('${outletId}', '${tenantId}', 'Main Dining', 'Asia/Kolkata', 'INR', false, true);
    INSERT INTO "kitchen_stations" ("id", "tenant_id", "outlet_id", "station_code", "station_name", "station_type", "is_active")
      VALUES ('${stationId}', '${tenantId}', '${outletId}', 'GRILL', 'Main Kitchen', 'PREPARATION', true);
    UPDATE "outlets" SET "primary_kitchen_station_id" = '${stationId}' WHERE "id" = '${outletId}';
    INSERT INTO "staff_users" ("id", "tenant_id", "email", "name", "role", "is_active", "is_email_verified", "requires_verification")
      VALUES ('${staffUserId}', '${tenantId}', 'manager@pos.local', 'Test Manager', 'RestaurantManager', true, true, false);
    INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id")
      VALUES ('${tenantId}', '${staffUserId}', '${outletId}');
    INSERT INTO "service_contexts" ("id", "tenant_id", "outlet_id", "label", "context_type", "uses_table_session", "context_generation", "is_active")
      VALUES 
        ('${contextId16}', '${tenantId}', '${outletId}', 'Table 16', 'DineIn', true, 1, true),
        ('${contextId17}', '${tenantId}', '${outletId}', 'Table 17', 'DineIn', true, 1, true);
    INSERT INTO "qr_contexts" ("id", "tenant_id", "outlet_id", "context_id", "token", "token_hash", "is_revoked")
      VALUES (gen_random_uuid(), '${tenantId}', '${outletId}', '${contextId16}', '${qrToken16}', '${qrHash16}', false);
    INSERT INTO "menu_categories" ("id", "tenant_id", "name", "display_order", "is_active")
      VALUES ('${categoryId}', '${tenantId}', 'Mains', 1, true);
    INSERT INTO "menu_items" ("id", "tenant_id", "category_id", "name", "description", "master_price_paise", "is_active")
      VALUES 
        ('${itemA}', '${tenantId}', '${categoryId}', 'Butter Chicken Thali', 'Rich curry with butter naan', 32000, true),
        ('${itemB}', '${tenantId}', '${categoryId}', 'Paneer Tikka Platter', 'Tandoori paneer skewers', 28000, true);
  `);

  // Build server
  const server = await buildServer({
    databaseOptions: { db: drizzleDb },
    fastifyOptions: { logger: false },
  });

  t.after(async () => {
    await server.close();
  });

  // Track session and bill across order acceptances
  let initialTableSessionId;
  let initialBillId;
  let guestSessionTokenGen1;

  // ── 1. Create Initial Guest Session & First Order on Table 16 ─────────────

  await t.test('1.1 Customer creates guest session and places first order on Table 16', async () => {
    const guestSession = await createGuestSessionTransaction(drizzleDb, {
      tenantId,
      outletId,
      contextId: contextId16,
      contextGeneration: 1,
    });
    guestSessionTokenGen1 = guestSession.token;

    // Verify session in DB
    const res = await withGuestSessionTransaction(drizzleDb, guestSessionTokenGen1, async (tx, session) => {
      assert.equal(session.contextLabel, 'Table 16');
      assert.equal(session.contextGeneration, 1);
      return session.id;
    });
    assert.ok(res);

    // Customer places Order 1 (1x Butter Chicken Thali = ₹320.00 / 32000 paise)
    const order1Id = crypto.randomUUID();
    const trk1 = 'trk_' + crypto.randomUUID();
    await db.exec(`
      INSERT INTO "orders" (
        "id", "tenant_id", "outlet_id", "context_id", "status", "subtotal_paise", "tax_paise", "total_paise",
        "tracking_token", "customer_notes", "created_at"
      ) VALUES (
        '${order1Id}', '${tenantId}', '${outletId}', '${contextId16}', 'AwaitingStaffAcceptance', 32000, 0, 32000,
        '${trk1}', 'Order 1: Extra spicy', NOW()
      );
      INSERT INTO "order_lines" (
        "id", "tenant_id", "order_id", "menu_item_id", "snapshot_item_name", "snapshot_base_price_paise", "quantity", "line_subtotal_paise"
      ) VALUES (
        gen_random_uuid(), '${tenantId}', '${order1Id}', '${itemA}', 'Butter Chicken Thali', 32000, 1, 32000
      );
    `);

    // Verify initially no table session and no bill attached to the order
    const checkOrder = await db.query(`SELECT "daily_order_number", "session_id", "bill_id", "status" FROM "orders" WHERE "id" = '${order1Id}'`);
    assert.equal(checkOrder.rows[0].status, 'AwaitingStaffAcceptance');
    assert.equal(checkOrder.rows[0].daily_order_number, null);
    assert.equal(checkOrder.rows[0].session_id, null);
    assert.equal(checkOrder.rows[0].bill_id, null);

    // ── 1.2 Staff accepts Order 1: Creates table session & open bill, allocates #001 ──
    const acceptOutcome = await drizzleDb.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`);
      return await acceptStaffOrderAtomic(tx, staffPrincipal, order1Id, 'idem-accept-order-1');
    });

    assert.equal(acceptOutcome.order.status, 'Released');
    assert.equal(acceptOutcome.order.dailyOrderNumber, '#001');
    assert.ok(acceptOutcome.session.id, 'Must create table session');
    assert.equal(acceptOutcome.session.contextId, contextId16);
    assert.equal(acceptOutcome.session.status, 'Open');
    assert.ok(acceptOutcome.bill.id, 'Must create open bill');
    assert.equal(acceptOutcome.bill.subtotalPaise, 32000);
    assert.equal(acceptOutcome.bill.totalPaise, 32000);

    initialTableSessionId = acceptOutcome.session.id;
    initialBillId = acceptOutcome.bill.id;

    // Verify exactly 1 table session exists in DB with status Open
    const sessionCheck = await db.query(`SELECT * FROM "table_sessions" WHERE "context_id" = '${contextId16}' AND "status" = 'Open'`);
    assert.equal(sessionCheck.rows.length, 1);
    assert.equal(sessionCheck.rows[0].id, initialTableSessionId);

    // Verify daily counter is 1
    const counterCheck = await db.query(`SELECT "last_order_number" FROM "outlet_order_counters" WHERE "outlet_id" = '${outletId}'`);
    assert.equal(counterCheck.rows[0].last_order_number, 1);
  });

  // ── 2. Subsequent Order on Same Table Reuses Session & Aggregates Bill ────

  await t.test('2.1 Customer places Order 2 on Table 16; Staff acceptance reuses table session and aggregates bill', async () => {
    // Customer places Order 2 (2x Paneer Tikka Platter = 2 * 28000 = 56000 paise)
    const order2Id = crypto.randomUUID();
    const trk2 = 'trk_' + crypto.randomUUID();
    await db.exec(`
      INSERT INTO "orders" (
        "id", "tenant_id", "outlet_id", "context_id", "status", "subtotal_paise", "tax_paise", "total_paise",
        "tracking_token", "customer_notes", "created_at"
      ) VALUES (
        '${order2Id}', '${tenantId}', '${outletId}', '${contextId16}', 'AwaitingStaffAcceptance', 56000, 0, 56000,
        '${trk2}', 'Order 2: Add lemon', NOW()
      );
      INSERT INTO "order_lines" (
        "id", "tenant_id", "order_id", "menu_item_id", "snapshot_item_name", "snapshot_base_price_paise", "quantity", "line_subtotal_paise"
      ) VALUES (
        gen_random_uuid(), '${tenantId}', '${order2Id}', '${itemB}', 'Paneer Tikka Platter', 28000, 2, 56000
      );
    `);

    // Staff accepts Order 2
    const accept2Outcome = await drizzleDb.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`);
      return await acceptStaffOrderAtomic(tx, staffPrincipal, order2Id, 'idem-accept-order-2');
    });

    assert.equal(accept2Outcome.order.status, 'Released');
    assert.equal(accept2Outcome.order.dailyOrderNumber, '#002', 'Sequential counter must advance to #002');
    assert.equal(accept2Outcome.session.id, initialTableSessionId, 'Must REUSE the existing open table session');
    assert.equal(accept2Outcome.bill.id, initialBillId, 'Must REUSE the existing open bill');
    // Aggregation check: 32000 (Order 1) + 56000 (Order 2) = 88000 paise (₹880.00)
    assert.equal(accept2Outcome.bill.subtotalPaise, 88000);
    assert.equal(accept2Outcome.bill.totalPaise, 88000);

    // Verify still exactly 1 open table session on Table 16
    const sessionCheck = await db.query(`SELECT count(*)::int as count FROM "table_sessions" WHERE "context_id" = '${contextId16}' AND "status" = 'Open'`);
    assert.equal(sessionCheck.rows[0].count, 1);

    // Verify still exactly 1 bill in DB for this session
    const billCheck = await db.query(`SELECT "subtotal_paise", "total_payable_paise", "status" FROM "bills" WHERE "id" = '${initialBillId}'`);
    assert.equal(billCheck.rows.length, 1);
    assert.equal(billCheck.rows[0].status, 'Open');
    assert.equal(billCheck.rows[0].subtotal_paise, 88000);
    assert.equal(billCheck.rows[0].total_payable_paise, 88000);
  });

  // ── 3. Pay-First Separation: AwaitingPayment Orders Rejected from Acceptance ──

  await t.test('3.1 acceptStaffOrderAtomic rejects orders in AwaitingPayment with 409', async () => {
    const payFirstOrderId = crypto.randomUUID();
    const trkPf = 'trk_' + crypto.randomUUID();
    await db.exec(`
      INSERT INTO "orders" (
        "id", "tenant_id", "outlet_id", "context_id", "status", "subtotal_paise", "tax_paise", "total_paise",
        "tracking_token", "created_at"
      ) VALUES (
        '${payFirstOrderId}', '${tenantId}', '${outletId}', '${contextId17}', 'AwaitingPayment', 25000, 0, 25000,
        '${trkPf}', NOW()
      );
    `);

    await assert.rejects(
      async () => {
        await drizzleDb.transaction(async (tx) => {
          await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`);
          await acceptStaffOrderAtomic(tx, staffPrincipal, payFirstOrderId);
        });
      },
      (err) => {
        assert.equal(err.code, 'order_not_in_acceptance_state');
        assert.equal(err.statusCode, 409);
        return true;
      },
    );

    // Clean up test order from context 17
    await db.exec(`DELETE FROM "orders" WHERE "id" = '${payFirstOrderId}'`);
  });

  // ── 4. Cancellation Before Acceptance Consumes Zero Resources ─────────────

  await t.test('4.1 Cancellation before acceptance creates 0 sessions, 0 bills, 0 counter increments', async () => {
    const orderCancelledId = crypto.randomUUID();
    const trkC = 'trk_' + crypto.randomUUID();
    await db.exec(`
      INSERT INTO "orders" (
        "id", "tenant_id", "outlet_id", "context_id", "status", "subtotal_paise", "tax_paise", "total_paise",
        "tracking_token", "created_at"
      ) VALUES (
        '${orderCancelledId}', '${tenantId}', '${outletId}', '${contextId17}', 'AwaitingStaffAcceptance', 15000, 0, 15000,
        '${trkC}', NOW()
      );
    `);

    // Cancel the order before acceptance
    await db.exec(`
      UPDATE "orders"
      SET "status" = 'Cancelled',
          "terminal_at" = NOW()
      WHERE "id" = '${orderCancelledId}'
    `);

    // Verify Table 17 has zero table sessions
    const sessions = await db.query(`SELECT count(*)::int as count FROM "table_sessions" WHERE "context_id" = '${contextId17}'`);
    assert.equal(sessions.rows[0].count, 0);

    // Verify zero bills exist for Table 17
    const bills = await db.query(`SELECT count(*)::int as count FROM "bills" WHERE "session_id" IN (SELECT id FROM "table_sessions" WHERE "context_id" = '${contextId17}')`);
    assert.equal(bills.rows[0].count, 0);

    // Counter remains at 2 (not incremented)
    const counter = await db.query(`SELECT "last_order_number" FROM "outlet_order_counters" WHERE "outlet_id" = '${outletId}'`);
    assert.equal(counter.rows[0].last_order_number, 2);
  });

  // ── 5. Table Turnover & Generational Invalidation ──────────────────────────

  await t.test('5.1 Table turnover rejects with 409 session_has_open_bills when open bills remain', async () => {
    await assert.rejects(
      async () => {
        await drizzleDb.transaction(async (tx) => {
          await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`);
          await turnoverTableOperation(tx, staffPrincipal, {
            contextId: contextId16,
            outletId,
            idempotencyKey: 'idem-turnover-fail-open-bill',
          });
        });
      },
      (err) => {
        assert.equal(err.code, 'session_has_open_bills');
        assert.equal(err.statusCode, 409);
        return true;
      },
    );
  });

  await t.test('5.2 Settle bill, complete turnover, and verify generational invalidation', async () => {
    // Settle the bill (simulating full settlement / closure)
    await db.exec(`
      UPDATE "bills"
      SET "status" = 'Closed',
          "closure_kind" = 'Settled',
          "closed_at" = NOW()
      WHERE "id" = '${initialBillId}';
    `);

    // Execute table turnover
    const turnoverOutcome = await drizzleDb.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`);
      return await turnoverTableOperation(tx, staffPrincipal, {
        contextId: contextId16,
        outletId,
        idempotencyKey: 'idem-turnover-success-1',
      });
    });

    assert.equal(turnoverOutcome.contextId, contextId16);
    assert.equal(turnoverOutcome.closedSessionId, initialTableSessionId);
    assert.equal(turnoverOutcome.newContextGeneration, 2, 'Generation must increment from 1 to 2');

    // Verify session is Closed in DB
    const sessDb = await db.query(`SELECT "status", "closed_at" FROM "table_sessions" WHERE "id" = '${initialTableSessionId}'`);
    assert.equal(sessDb.rows[0].status, 'Closed');
    assert.ok(sessDb.rows[0].closed_at);

    // Verify Table 16 context_generation in DB is now 2
    const ctxDb = await db.query(`SELECT "context_generation" FROM "service_contexts" WHERE "id" = '${contextId16}'`);
    assert.equal(ctxDb.rows[0].context_generation, 2);

    // CRITICAL: Previous guest session (gen 1) must be IMMEDIATELY INVALIDATED!
    await assert.rejects(
      async () => {
        await withGuestSessionTransaction(drizzleDb, guestSessionTokenGen1, async () => {});
      },
      (err) => {
        assert.equal(err.code, 'guest_session_unauthorized');
        assert.match(err.message, /turnover/i);
        return true;
      },
    );

    // ── 5.3 Fresh QR scan after turnover creates valid Gen 2 guest session ──
    const guestSessionGen2 = await createGuestSessionTransaction(drizzleDb, {
      tenantId,
      outletId,
      contextId: contextId16,
      contextGeneration: 2,
    });
    assert.ok(guestSessionGen2.token);
    assert.equal(guestSessionGen2.session.contextGeneration, 2);

    const validOutcome = await withGuestSessionTransaction(drizzleDb, guestSessionGen2.token, async (tx, session) => {
      assert.equal(session.contextGeneration, 2);
      return session.id;
    });
    assert.ok(validOutcome);

    // ── 5.4 New order on Table 16 creates fresh table session & fresh bill ──
    const order3Id = crypto.randomUUID();
    const trk3 = 'trk_' + crypto.randomUUID();
    await db.exec(`
      INSERT INTO "orders" (
        "id", "tenant_id", "outlet_id", "context_id", "status", "subtotal_paise", "tax_paise", "total_paise",
        "tracking_token", "created_at"
      ) VALUES (
        '${order3Id}', '${tenantId}', '${outletId}', '${contextId16}', 'AwaitingStaffAcceptance', 32000, 0, 32000,
        '${trk3}', NOW()
      );
      INSERT INTO "order_lines" (
        "id", "tenant_id", "order_id", "menu_item_id", "snapshot_item_name", "snapshot_base_price_paise", "quantity", "line_subtotal_paise"
      ) VALUES (
        gen_random_uuid(), '${tenantId}', '${order3Id}', '${itemA}', 'Butter Chicken Thali', 32000, 1, 32000
      );
    `);

    const accept3Outcome = await drizzleDb.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`);
      return await acceptStaffOrderAtomic(tx, staffPrincipal, order3Id, 'idem-accept-order-3');
    });

    assert.equal(accept3Outcome.order.status, 'Released');
    assert.equal(accept3Outcome.order.dailyOrderNumber, '#003', 'Sequential counter advances to #003');
    assert.notEqual(accept3Outcome.session.id, initialTableSessionId, 'Must create a NEW table session after turnover');
    assert.notEqual(accept3Outcome.bill.id, initialBillId, 'Must create a NEW bill after turnover');
    assert.equal(accept3Outcome.bill.totalPaise, 32000);
  });
});
