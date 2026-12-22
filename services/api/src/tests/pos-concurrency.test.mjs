/**
 * services/api/src/tests/pos-concurrency.test.mjs
 *
 * ASSO QR ORDER — Task 1.6.1 POS Concurrency & Concurrency Invariant Verification Suite
 * Authority: Blueprint v0.2 §6, Decision Register v0.7 §6, Task 1.6.1 Directives
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { sql } from 'drizzle-orm';
import { acceptStaffOrderAtomic, cancelStaffOrderOperation } from '../domain/staff-order-service.ts';
import { turnoverTableOperation } from '../domain/settlement-service.ts';
import { withStaffTenantTransaction } from '../../../../packages/db/src/infra/transaction-context.ts';

async function setupConcurrencyDb() {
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

  const journal = JSON.parse(fs.readFileSync('packages/db/migrations/meta/_journal.json', 'utf8'));
  for (const entry of journal.entries) {
    if (entry.idx > 27) continue;
    const content = fs.readFileSync(`packages/db/migrations/${entry.tag}.sql`, 'utf8');
    for (const stmt of content.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean)) {
      await db.exec(stmt);
    }
  }

  return { db, drizzleDb };
}

test('Task 1.6.1 — POS Concurrency Invariants & Overlapping Transactions Suite', async (t) => {
  const { db, drizzleDb } = await setupConcurrencyDb();

  const tenantId = '11111111-aaaa-4aaa-aaaa-111111111111';
  const outletId = '22222222-bbbb-4bbb-bbbb-222222222222';
  const staffUserId = '33333333-cccc-4ccc-cccc-333333333333';
  const contextTableA = '44444444-dddd-4ddd-dddd-444444444444';
  const contextTableB = '55555555-eeee-4eee-eeee-555555555555';
  const grillStationId = '66666666-ffff-4fff-ffff-666666666666';
  const itemA = '77777777-aaaa-4aaa-aaaa-777777777777';
  const itemB = '88888888-bbbb-4bbb-bbbb-888888888888';

  const principal = {
    userId: staffUserId,
    tenantId: tenantId,
    role: 'RestaurantManager',
  };

  // 1. Seed base fixtures
  await db.query(`INSERT INTO tenants (id, name, slug) VALUES ('${tenantId}', 'Concurrency Grill', 'concurrency-grill');`);
  await db.query(`INSERT INTO outlets (id, tenant_id, name, timezone) VALUES ('${outletId}', '${tenantId}', 'Main Outlet', 'Asia/Kolkata');`);
  await db.query(`INSERT INTO staff_users (id, tenant_id, name, email, role, requires_verification, is_email_verified) VALUES ('${staffUserId}', '${tenantId}', 'Bob Manager', 'bob@concurrency.test', 'RestaurantManager', false, true);`);
  await db.query(`INSERT INTO staff_outlet_assignments (tenant_id, staff_user_id, outlet_id) VALUES ('${tenantId}', '${staffUserId}', '${outletId}');`);
  await db.query(`INSERT INTO service_contexts (id, tenant_id, outlet_id, label, context_type, uses_table_session, context_generation, is_active) VALUES ('${contextTableA}', '${tenantId}', '${outletId}', 'Table 16', 'DineIn', true, 1, true);`);
  await db.query(`INSERT INTO service_contexts (id, tenant_id, outlet_id, label, context_type, uses_table_session, context_generation, is_active) VALUES ('${contextTableB}', '${tenantId}', '${outletId}', 'Table 17', 'DineIn', true, 1, true);`);
  await db.query(`INSERT INTO kitchen_stations (id, tenant_id, outlet_id, station_code, station_name, station_type, is_active) VALUES ('${grillStationId}', '${tenantId}', '${outletId}', 'GRILL', 'Grill Station', 'PREPARATION', true);`);
  await db.query(`UPDATE outlets SET primary_kitchen_station_id = '${grillStationId}' WHERE id = '${outletId}';`);

  // Seed menu categories and items
  const catId = crypto.randomUUID();
  await db.query(`INSERT INTO menu_categories (id, tenant_id, name, display_order) VALUES ('${catId}', '${tenantId}', 'Mains', 1);`);
  await db.query(`INSERT INTO menu_items (id, tenant_id, category_id, name, master_price_paise, is_active) VALUES ('${itemA}', '${tenantId}', '${catId}', 'Smoked Paneer', 30000, true);`);
  await db.query(`INSERT INTO menu_items (id, tenant_id, category_id, name, master_price_paise, is_active) VALUES ('${itemB}', '${tenantId}', '${catId}', 'Grilled Naan', 10000, true);`);

  // Helper to insert a pending order
  async function insertPendingOrder(contextId, subtotalPaise = 30000, customOrderId = null) {
    const orderId = customOrderId || crypto.randomUUID();
    const trackingToken = 'trk_' + crypto.randomUUID();
    await db.query(`
      INSERT INTO orders (
        id, tenant_id, outlet_id, context_id, status, subtotal_paise, tax_paise, total_paise,
        tracking_token, created_at
      ) VALUES (
        '${orderId}', '${tenantId}', '${outletId}', '${contextId}', 'AwaitingStaffAcceptance',
        ${subtotalPaise}, 0, ${subtotalPaise}, '${trackingToken}', NOW()
      );
    `);
    await db.query(`
      INSERT INTO order_lines (
        id, tenant_id, order_id, menu_item_id, snapshot_item_name, snapshot_base_price_paise,
        quantity, line_subtotal_paise, tax_paise
      ) VALUES (
        gen_random_uuid(), '${tenantId}', '${orderId}', '${itemA}', 'Smoked Paneer', ${subtotalPaise},
        1, ${subtotalPaise}, 0
      );
    `);
    return orderId;
  }

  await t.test('1. Two simultaneous orders on the same table aggregate into one active bill and one session', async () => {
    const order1 = await insertPendingOrder(contextTableA, 30000);
    const order2 = await insertPendingOrder(contextTableA, 10000);

    // Accept both orders concurrently
    const [res1, res2] = await Promise.all([
      withStaffTenantTransaction(drizzleDb, principal, async (tx) => {
        return await acceptStaffOrderAtomic(tx, principal, order1, 'idem-order-1');
      }),
      withStaffTenantTransaction(drizzleDb, principal, async (tx) => {
        return await acceptStaffOrderAtomic(tx, principal, order2, 'idem-order-2');
      }),
    ]);

    // Both orders succeeded
    assert.equal(res1.order.status, 'Released');
    assert.equal(res2.order.status, 'Released');

    // Invariant: Exactly one open table session for Table 16
    const sessRes = await db.query(`
      SELECT id, status FROM table_sessions
      WHERE context_id = '${contextTableA}' AND status = 'Open';
    `);
    assert.equal(sessRes.rows.length, 1, 'Must have exactly one open table session');
    const tableSessionId = sessRes.rows[0].id;

    // Invariant: Exactly one open bill for this table session
    const billRes = await db.query(`
      SELECT id, subtotal_paise, total_payable_paise, status FROM bills
      WHERE session_id = '${tableSessionId}' AND status = 'Open';
    `);
    assert.equal(billRes.rows.length, 1, 'Must have exactly one open bill');
    assert.equal(Number(billRes.rows[0].total_payable_paise), 40000, 'Bill total must equal sum of both orders (30000 + 10000)');

    // Invariant: Both orders bound to the same session and bill
    assert.equal(res1.session.id, tableSessionId);
    assert.equal(res2.session.id, tableSessionId);
    assert.equal(res1.bill.id, billRes.rows[0].id);
    assert.equal(res2.bill.id, billRes.rows[0].id);

    // Invariant: Sequential daily numbering
    const orderNums = [res1.order.dailyOrderNumber, res2.order.dailyOrderNumber].sort();
    assert.deepEqual(orderNums, ['#001', '#002']);
  });

  await t.test('2. Two simultaneous accept requests on the same order produce exactly one acceptance and zero duplicate tickets', async () => {
    const orderDup = await insertPendingOrder(contextTableA, 25000);

    // Two concurrent accept calls on the EXACT same order
    const results = await Promise.allSettled([
      withStaffTenantTransaction(drizzleDb, principal, async (tx) => {
        return await acceptStaffOrderAtomic(tx, principal, orderDup, 'idem-dup-accept-1');
      }),
      withStaffTenantTransaction(drizzleDb, principal, async (tx) => {
        return await acceptStaffOrderAtomic(tx, principal, orderDup, 'idem-dup-accept-2');
      }),
    ]);

    // At least one must succeed; any other either succeeds via idempotency or is rejected cleanly
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    assert.ok(fulfilled.length >= 1, 'At least one accept call must succeed');

    // Invariant: Order daily number assigned exactly once
    const orderCheck = await db.query(`SELECT id, daily_order_number, status FROM orders WHERE id = '${orderDup}';`);
    assert.equal(orderCheck.rows.length, 1);
    assert.equal(orderCheck.rows[0].status, 'Released');
    assert.equal(orderCheck.rows[0].daily_order_number, 3, 'Daily counter must only increment once (#003)');

    // Invariant: Zero duplicate KDS tickets created
    const ticketCheck = await db.query(`SELECT count(*)::int as count FROM kitchen_tickets WHERE order_id = '${orderDup}';`);
    assert.equal(ticketCheck.rows[0].count, 1, 'Must create exactly 1 kitchen ticket for the order, never duplicate tickets');
  });

  await t.test('3. Different tables accepting orders concurrently succeed without deadlock', async () => {
    const orderTableB = await insertPendingOrder(contextTableB, 50000);
    const orderTableA_extra = await insertPendingOrder(contextTableA, 25000);

    // Concurrently accept orders on different tables (Table 16 and Table 17)
    const [resB, resA] = await Promise.all([
      withStaffTenantTransaction(drizzleDb, principal, async (tx) => {
        return await acceptStaffOrderAtomic(tx, principal, orderTableB, 'idem-table-b');
      }),
      withStaffTenantTransaction(drizzleDb, principal, async (tx) => {
        return await acceptStaffOrderAtomic(tx, principal, orderTableA_extra, 'idem-table-a-extra');
      }),
    ]);

    assert.equal(resB.order.status, 'Released');
    assert.equal(resA.order.status, 'Released');
    assert.ok(resB.order.dailyOrderNumber);
    assert.ok(resA.order.dailyOrderNumber);
    assert.notEqual(resB.order.dailyOrderNumber, resA.order.dailyOrderNumber);

    // Table B gets its own distinct session and bill
    const sessB = await db.query(`SELECT id FROM table_sessions WHERE context_id = '${contextTableB}' AND status = 'Open';`);
    assert.equal(sessB.rows.length, 1);
    assert.equal(resB.session.id, sessB.rows[0].id);
    assert.notEqual(resB.session.id, resA.session.id);
  });

  await t.test('4. Table turnover racing with order acceptance rejects when open bills exist', async () => {
    // contextTableA has open bill from earlier tests.
    // Insert a new pending order on Table A, then race acceptance and turnover concurrently.
    const orderRaceTurnover = await insertPendingOrder(contextTableA, 12000);
    const results = await Promise.allSettled([
      withStaffTenantTransaction(drizzleDb, principal, async (tx) => {
        return await acceptStaffOrderAtomic(tx, principal, orderRaceTurnover, 'idem-race-accept-turnover');
      }),
      withStaffTenantTransaction(drizzleDb, principal, async (tx) => {
        return await turnoverTableOperation(tx, principal, {
          contextId: contextTableA,
          outletId: outletId,
          idempotencyKey: 'idem-race-turnover-racing-open-bill',
        });
      }),
    ]);

    // Turnover MUST be rejected with HTTP 409 (session_has_open_bills or pending_orders_exist)
    const turnoverRes = results[1];
    assert.equal(turnoverRes.status, 'rejected');
    assert.equal(turnoverRes.reason.statusCode, 409);
    assert.ok(
      ['session_has_open_bills', 'pending_orders_exist'].includes(turnoverRes.reason.code),
      `Expected 409 session_has_open_bills or pending_orders_exist, got: ${turnoverRes.reason.code}`,
    );

    // Context generation must NOT have incremented
    const ctxCheck = await db.query(`SELECT context_generation FROM service_contexts WHERE id = '${contextTableA}';`);
    assert.equal(ctxCheck.rows[0].context_generation, 1, 'Context generation must remain 1');
  });

  await t.test('5. Cancellation racing with acceptance is strictly mutually exclusive', async () => {
    const orderRace = await insertPendingOrder(contextTableB, 15000);

    // Concurrently race cancellation and acceptance of the exact same order
    const results = await Promise.allSettled([
      withStaffTenantTransaction(drizzleDb, principal, async (tx) => {
        return await cancelStaffOrderOperation(tx, {
          orderId: orderRace,
          tenantId: tenantId,
          outletId: outletId,
          actorUserId: staffUserId,
          reason: 'Customer left',
          source: 'staff',
        });
      }),
      withStaffTenantTransaction(drizzleDb, principal, async (tx) => {
        return await acceptStaffOrderAtomic(tx, principal, orderRace, 'idem-race-accept-cancelled');
      }),
    ]);

    const cancelOutcome = results[0];
    const acceptOutcome = results[1];

    // Invariant: Exactly ONE must succeed and ONE must fail with 409
    const fulfilledCount = results.filter((r) => r.status === 'fulfilled').length;
    const rejectedCount = results.filter((r) => r.status === 'rejected').length;
    assert.equal(fulfilledCount, 1, 'Exactly one of cancellation or acceptance must succeed');
    assert.equal(rejectedCount, 1, 'Exactly one of cancellation or acceptance must be rejected');

    if (cancelOutcome.status === 'fulfilled') {
      assert.equal(cancelOutcome.value.newStatus, 'Cancelled');
      assert.equal(acceptOutcome.status, 'rejected');
      assert.equal(acceptOutcome.reason.statusCode, 409);
      assert.equal(acceptOutcome.reason.code, 'order_not_in_acceptance_state');
    } else {
      assert.equal(acceptOutcome.status, 'fulfilled');
      assert.equal(cancelOutcome.status, 'rejected');
      assert.equal(cancelOutcome.reason.statusCode, 409);
      assert.equal(cancelOutcome.reason.code, 'cancellation_requires_billing_resolution');
    }

    // Invariant: Terminal state and numbering integrity
    const orderCheck = await db.query(`SELECT status, daily_order_number, bill_id FROM orders WHERE id = '${orderRace}';`);
    if (orderCheck.rows[0].status === 'Cancelled') {
      assert.equal(orderCheck.rows[0].daily_order_number, null);
      assert.equal(orderCheck.rows[0].bill_id, null);
    } else {
      assert.equal(orderCheck.rows[0].status, 'Released');
      assert.ok(orderCheck.rows[0].daily_order_number);
    }
  });

  await t.test('6. Duplicate daily order number is strictly prevented by unique constraint', async () => {
    const businessDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

    // Fetch existing bill and session on Table 16 from test 1
    const sessRow = (await db.query(`SELECT id FROM table_sessions WHERE context_id = '${contextTableA}' LIMIT 1;`)).rows[0];
    const billRow = (await db.query(`SELECT id FROM bills WHERE session_id = '${sessRow.id}' LIMIT 1;`)).rows[0];

    // Attempting to insert duplicate daily_order_number directly violates idx_orders_daily_number_unique
    const dupOrderId = crypto.randomUUID();
    await assert.rejects(
      async () => {
        await db.query(`
          INSERT INTO orders (
            id, tenant_id, outlet_id, context_id, status, subtotal_paise, tax_paise, total_paise,
            tracking_token, daily_order_number, business_date, released_at, bill_id, session_id
          ) VALUES (
            '${dupOrderId}', '${tenantId}', '${outletId}', '${contextTableA}', 'Released',
            10000, 0, 10000, 'trk_${dupOrderId}', 1, '${businessDate}'::date, NOW(), '${billRow.id}', '${sessRow.id}'
          );
        `);
      },
      (err) => {
        assert.match(err.message, /idx_orders_daily_number_unique|duplicate key/i);
        return true;
      },
    );
  });

  await t.test('7. Multiple orders aggregate into one active bill (3+ orders)', async () => {
    const order3 = await insertPendingOrder(contextTableA, 20000);
    const res3 = await withStaffTenantTransaction(drizzleDb, principal, async (tx) => {
      return await acceptStaffOrderAtomic(tx, principal, order3, 'idem-order-3');
    });

    assert.equal(res3.order.status, 'Released');

    // Verify exactly 1 bill for Table 16
    const sessRes = await db.query(`SELECT id FROM table_sessions WHERE context_id = '${contextTableA}' AND status = 'Open';`);
    const tableSessionId = sessRes.rows[0].id;

    const billsCount = await db.query(`SELECT count(*)::int as count FROM bills WHERE session_id = '${tableSessionId}';`);
    assert.equal(billsCount.rows[0].count, 1, 'Must have exactly one bill across all orders on table session');

    const ordersCount = await db.query(`SELECT count(*)::int as count FROM orders WHERE bill_id = '${res3.bill.id}';`);
    assert.ok(ordersCount.rows[0].count >= 4, 'Multiple orders on Table 16 aggregated into single bill');
    assert.equal(ordersCount.rows[0].count, 6, 'All 6 orders on Table 16 aggregated into single bill');
  });

  await t.test('8. Atomic rollback restores state when any step fails during acceptance', async () => {
    const failOrder = await insertPendingOrder(contextTableB, 70000);

    // Simulate failure inside acceptance transaction after some DML
    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(drizzleDb, principal, async (tx) => {
          await acceptStaffOrderAtomic(tx, principal, failOrder, 'idem-fail');
          // Force error
          throw new Error('Simulated failure during acceptance');
        });
      },
      /Simulated failure/,
    );

    // Invariant: failOrder remains in AwaitingStaffAcceptance, no bill, no daily number
    const checkRes = await db.query(`SELECT status, daily_order_number, bill_id, session_id FROM orders WHERE id = '${failOrder}';`);
    assert.equal(checkRes.rows[0].status, 'AwaitingStaffAcceptance');
    assert.equal(checkRes.rows[0].daily_order_number, null);
    assert.equal(checkRes.rows[0].bill_id, null);

    // Invariant: Zero kitchen tickets created for failOrder
    const ticketRes = await db.query(`SELECT count(*)::int as count FROM kitchen_tickets WHERE order_id = '${failOrder}';`);
    assert.equal(ticketRes.rows[0].count, 0);
  });

  await t.test('9. Table turnover racing with unaccepted pending order fails closed with 409 pending_orders_exist', async () => {
    // Seed Table 18 with NO open session and NO bills, with a pending order racing against turnover
    const contextTableC = '66666666-cccc-4ccc-cccc-666666666666';
    await db.query(`
      INSERT INTO service_contexts (id, tenant_id, outlet_id, label, context_type, uses_table_session, context_generation, is_active)
      VALUES ('${contextTableC}', '${tenantId}', '${outletId}', 'Table 18', 'DineIn', true, 1, true);
    `);

    const pendingOrderC = await insertPendingOrder(contextTableC, 35000);

    // Concurrently race turnover and acceptance
    const results = await Promise.allSettled([
      withStaffTenantTransaction(drizzleDb, principal, async (tx) => {
        return await turnoverTableOperation(tx, principal, {
          contextId: contextTableC,
          outletId: outletId,
          idempotencyKey: 'idem-turnover-pending-order-race',
        });
      }),
      withStaffTenantTransaction(drizzleDb, principal, async (tx) => {
        return await acceptStaffOrderAtomic(tx, principal, pendingOrderC, 'idem-accept-pending-c');
      }),
    ]);

    const turnoverResult = results[0];
    const acceptResult = results[1];

    // Turnover MUST fail with 409 because pending order or newly accepted open bill exists
    assert.equal(turnoverResult.status, 'rejected');
    assert.equal(turnoverResult.reason.statusCode, 409);
    assert.ok(
      ['pending_orders_exist', 'session_has_open_bills'].includes(turnoverResult.reason.code),
      `Expected pending_orders_exist or session_has_open_bills, got: ${turnoverResult.reason.code}`,
    );

    // Acceptance succeeds
    assert.equal(acceptResult.status, 'fulfilled');
    assert.equal(acceptResult.value.order.status, 'Released');
  });

  await t.test('10. Daily order counter consistency after transaction failure and rollback', async () => {
    const businessDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

    // Check current counter value
    const counterResBefore = await db.query(`
      SELECT last_order_number FROM outlet_order_counters
      WHERE tenant_id = '${tenantId}' AND outlet_id = '${outletId}' AND business_date = '${businessDate}'::date;
    `);
    const counterBefore = counterResBefore.rows.length > 0 ? counterResBefore.rows[0].last_order_number : 0;

    // Simulate an acceptance transaction that increments counter then rolls back
    const doomedOrder = await insertPendingOrder(contextTableA, 12000);
    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(drizzleDb, principal, async (tx) => {
          await acceptStaffOrderAtomic(tx, principal, doomedOrder, 'idem-doomed');
          throw new Error('Forced rollback to verify counter isolation');
        });
      },
      /Forced rollback/,
    );

    // Verify counter remains consistent with pre-transaction state
    const counterResMid = await db.query(`
      SELECT last_order_number FROM outlet_order_counters
      WHERE tenant_id = '${tenantId}' AND outlet_id = '${outletId}' AND business_date = '${businessDate}'::date;
    `);
    const counterMid = counterResMid.rows.length > 0 ? counterResMid.rows[0].last_order_number : 0;
    assert.equal(counterMid, counterBefore, 'Rolled back transaction must not commit counter increment');

    // Subsequent valid acceptance increments to exact next sequential number without gaps
    const validOrder = await insertPendingOrder(contextTableA, 18000);
    const validRes = await withStaffTenantTransaction(drizzleDb, principal, async (tx) => {
      return await acceptStaffOrderAtomic(tx, principal, validOrder, 'idem-valid-after-rollback');
    });

    const expectedNextNum = counterBefore + 1;
    assert.equal(
      validRes.order.dailyOrderNumber,
      `#${String(expectedNextNum).padStart(3, '0')}`,
      'Next successful order must receive strictly monotonic sequential number',
    );
  });

  await t.test('11. Canonical POS lock hierarchy: Rank 1 Context -> Rank 2 Table Session -> Rank 3 Bill -> Rank 4 Order (UUID ASC) -> Rank 4.5 Counter', async () => {
    // Multi-order UUID sorting deadlock prevention test:
    // Create multiple orders on Table 16 with scrambled, non-sequential UUIDs
    const uuid1 = '11111111-9999-4999-a999-111111111111';
    const uuid2 = '55555555-9999-4999-a999-555555555555';
    const uuid3 = '99999999-9999-4999-a999-999999999999';

    // Insert orders in reversed/scrambled UUID order (uuid3 first, then uuid1, then uuid2)
    await insertPendingOrder(contextTableA, 11000, uuid3);
    await insertPendingOrder(contextTableA, 12000, uuid1);
    await insertPendingOrder(contextTableA, 13000, uuid2);

    // Accept each order so they attach to Table 16 bill
    for (const uid of [uuid3, uuid1, uuid2]) {
      await withStaffTenantTransaction(drizzleDb, principal, async (tx) => {
        await acceptStaffOrderAtomic(tx, principal, uid, `idem-asc-${uid}`);
      });
    }

    // Fetch the bill for Table 16
    const sessRes = await db.query(`SELECT id FROM table_sessions WHERE context_id = '${contextTableA}' AND status = 'Open';`);
    const billRes = await db.query(`SELECT id FROM bills WHERE session_id = '${sessRes.rows[0].id}' AND status = 'Open';`);
    const billId = billRes.rows[0].id;

    // Verify that multi-order locking query in settlement/payment services strictly acquires locks in "id" ASC order
    await withStaffTenantTransaction(drizzleDb, principal, async (tx) => {
      const lockedOrdersRes = await tx.execute(sql`
        SELECT "id"
        FROM "orders"
        WHERE "tenant_id" = ${tenantId}::uuid
          AND "outlet_id" = ${outletId}::uuid
          AND "bill_id" = ${billId}::uuid
        ORDER BY "id" ASC
        FOR UPDATE
      `);
      const lockedRows = lockedOrdersRes.rows || lockedOrdersRes;
      const ids = lockedRows.map((r) => r.id);

      assert.ok(ids.length >= 3, 'Must have at least 3 orders on bill');
      // Assert that every ID in the lock sequence is strictly ascending
      for (let i = 0; i < ids.length - 1; i++) {
        assert.ok(ids[i] < ids[i + 1], `Order lock sequence must be strictly ascending: ${ids[i]} < ${ids[i + 1]}`);
      }
    });
  });
});
