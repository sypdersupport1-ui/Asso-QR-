import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { buildTestServer } from './test-server.ts';

// Helper to create and migrate in-memory PGlite database up to migration 0015
async function setupSettlementTestDb() {
  const db = new PGlite();

  // Create restricted application runtime role (non-superuser, no bypassrls)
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
  ];

  for (const mf of migrationFiles) {
    const content = fs.readFileSync(path.resolve(`packages/db/migrations/${mf}`), 'utf8');
    const stmts = content
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const s of stmts) {
      await db.query(s);
    }
  }

  // Baseline seed fixtures
  const tenantId = '40000000-0000-0000-0000-000000000001';
  const outletId = '40100000-0000-0000-0000-000000000001';
  const cashierId = '40200000-0000-0000-0000-000000000001';
  const managerId = '40200000-0000-0000-0000-000000000002';
  const waiterId = '40200000-0000-0000-0000-000000000003';

  const cashierSessionId = '40300000-0000-0000-0000-000000000001';
  const managerSessionId = '40300000-0000-0000-0000-000000000002';
  const waiterSessionId = '40300000-0000-0000-0000-000000000003';

  const roleCashier = '40400000-0000-0000-0000-000000000001';
  const roleManager = '40400000-0000-0000-0000-000000000002';
  const roleWaiter = '40400000-0000-0000-0000-000000000003';

  const contextId = '40500000-0000-0000-0000-000000000001';
  const sessionId = '40600000-0000-0000-0000-000000000001';

  const billRoundOff = '40700000-0000-0000-0000-000000000001'; // 10049 paise (₹100.49)
  const billExact = '40700000-0000-0000-0000-000000000002';    // 10000 paise (₹100.00)
  const billWriteOff = '40700000-0000-0000-0000-000000000003'; // 50000 paise (₹500.00)
  const billZero = '40700000-0000-0000-0000-000000000004';     // 0 paise (₹0.00)

  const orderCompleted = '40800000-0000-0000-0000-000000000001';
  const orderReleased = '40800000-0000-0000-0000-000000000002';

  await db.exec(`
    INSERT INTO "tenants" ("id", "name", "slug") VALUES
    ('${tenantId}', 'Settlement Fastify Org', 'settlement-fastify-org');

    INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone") VALUES
    ('${outletId}', '${tenantId}', 'Main Dining Outpost', 'Asia/Kolkata');

    INSERT INTO "staff_users" ("id", "tenant_id", "email", "name", "role", "is_active", "is_email_verified", "is_phone_verified", "requires_verification") VALUES
    ('${cashierId}', '${tenantId}', 'cashier@settle.com', 'Cashier User', 'Cashier', true, true, true, false),
    ('${managerId}', '${tenantId}', 'manager@settle.com', 'Manager User', 'Manager', true, true, true, false),
    ('${waiterId}', '${tenantId}', 'waiter@settle.com', 'Waiter User', 'Waiter', true, true, true, false);

    INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id") VALUES
    ('${tenantId}', '${cashierId}', '${outletId}'),
    ('${tenantId}', '${managerId}', '${outletId}'),
    ('${tenantId}', '${waiterId}', '${outletId}');

    INSERT INTO "staff_sessions" ("id", "tenant_id", "staff_user_id", "provider_session_id", "last_activity_at", "absolute_expires_at", "revoked_at") VALUES
    ('${cashierSessionId}', '${tenantId}', '${cashierId}', 'ps-cashier-settle', now(), now() + interval '12 hours', null),
    ('${managerSessionId}', '${tenantId}', '${managerId}', 'ps-manager-settle', now(), now() + interval '12 hours', null),
    ('${waiterSessionId}', '${tenantId}', '${waiterId}', 'ps-waiter-settle', now(), now() + interval '12 hours', null);

    INSERT INTO "role_templates" ("id", "tenant_id", "role_name", "role_type", "is_enabled") VALUES
    ('${roleCashier}', '${tenantId}', 'POS Cashier Template', 'operational', true),
    ('${roleManager}', '${tenantId}', 'POS Manager Template', 'manager', true),
    ('${roleWaiter}', '${tenantId}', 'Floor Waiter Template', 'operational', true);

    INSERT INTO "role_permissions" ("tenant_id", "role_template_id", "permission_id") VALUES
    ('${tenantId}', '${roleCashier}', 'pos.collect_payment'),
    ('${tenantId}', '${roleCashier}', 'pos.discount.apply'),
    ('${tenantId}', '${roleManager}', 'pos.collect_payment'),
    ('${tenantId}', '${roleManager}', 'pos.discount.apply'),
    ('${tenantId}', '${roleWaiter}', 'orders.create');

    INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status") VALUES
    ('${tenantId}', '${cashierId}', '${roleCashier}', '${outletId}', 'active'),
    ('${tenantId}', '${managerId}', '${roleManager}', '${outletId}', 'active'),
    ('${tenantId}', '${waiterId}', '${roleWaiter}', '${outletId}', 'active');

    INSERT INTO "service_contexts" ("id", "tenant_id", "outlet_id", "label", "context_type", "uses_table_session", "context_generation", "is_active") VALUES
    ('${contextId}', '${tenantId}', '${outletId}', 'Table 7', 'DineIn', true, 1, true);

    INSERT INTO "table_sessions" ("id", "tenant_id", "outlet_id", "context_id", "status") VALUES
    ('${sessionId}', '${tenantId}', '${outletId}', '${contextId}', 'Open');

    INSERT INTO "bills" ("id", "tenant_id", "outlet_id", "session_id", "subtotal_paise", "tax_paise", "round_off_paise", "total_payable_paise", "status") VALUES
    ('${billRoundOff}', '${tenantId}', '${outletId}', '${sessionId}', 10049, 0, 0, 10049, 'Open'),
    ('${billExact}', '${tenantId}', '${outletId}', '${sessionId}', 10000, 0, 0, 10000, 'Open'),
    ('${billWriteOff}', '${tenantId}', '${outletId}', '${sessionId}', 50000, 0, 0, 50000, 'Open'),
    ('${billZero}', '${tenantId}', '${outletId}', '${sessionId}', 0, 0, 0, 0, 'Open');

    INSERT INTO "orders" ("id", "tenant_id", "outlet_id", "context_id", "session_id", "bill_id", "status", "daily_order_number", "business_date", "released_at", "subtotal_paise", "total_paise", "tracking_token") VALUES
    ('${orderCompleted}', '${tenantId}', '${outletId}', '${contextId}', '${sessionId}', '${billExact}', 'Completed', 1, '2026-11-08', NOW(), 10000, 10000, 'trk-ord-comp-fastify'),
    ('${orderReleased}', '${tenantId}', '${outletId}', '${contextId}', '${sessionId}', '${billRoundOff}', 'Released', 2, '2026-11-08', NOW(), 10049, 10049, 'trk-ord-rel-fastify');
  `);

  const drizzleDb = drizzle(db);

  const cashierPrincipal = {
    userId: cashierId,
    tenantId,
    role: 'Cashier',
    name: 'Cashier User',
    email: 'cashier@settle.com',
    sessionId: cashierSessionId,
  };

  const managerPrincipal = {
    userId: managerId,
    tenantId,
    role: 'Manager',
    name: 'Manager User',
    email: 'manager@settle.com',
    sessionId: managerSessionId,
  };

  const waiterPrincipal = {
    userId: waiterId,
    tenantId,
    role: 'Waiter',
    name: 'Waiter User',
    email: 'waiter@settle.com',
    sessionId: waiterSessionId,
  };

  return {
    rawDb: db,
    drizzleDb,
    tenantId,
    outletId,
    cashierId,
    managerId,
    waiterId,
    cashierPrincipal,
    managerPrincipal,
    waiterPrincipal,
    contextId,
    sessionId,
    billRoundOff,
    billExact,
    billWriteOff,
    billZero,
    orderCompleted,
    orderReleased,
  };
}

test('Phase 2E.3 Fastify Staff Settlement, Adjustments, Write-Off & Turnover API Integration Suite', async (t) => {
  const fixture = await setupSettlementTestDb();

  const cashierServer = await buildTestServer({
    databaseOptions: { db: fixture.drizzleDb },
    fastifyOptions: { logger: false },
    testStaffPrincipal: fixture.cashierPrincipal,
  });

  const managerServer = await buildTestServer({
    databaseOptions: { db: fixture.drizzleDb },
    fastifyOptions: { logger: false },
    testStaffPrincipal: fixture.managerPrincipal,
  });

  const waiterServer = await buildTestServer({
    databaseOptions: { db: fixture.drizzleDb },
    fastifyOptions: { logger: false },
    testStaffPrincipal: fixture.waiterPrincipal,
  });

  t.after(async () => {
    await cashierServer.close();
    await managerServer.close();
    await waiterServer.close();
  });

  // -------------------------------------------------------------
  // PART A: Bill Adjustments (/staff/v1/bills/:id/adjustments)
  // -------------------------------------------------------------

  await t.test('1. POST /staff/v1/bills/:id/adjustments without Idempotency-Key returns 400', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billRoundOff}/adjustments`,
      payload: {
        outlet_id: fixture.outletId,
        adjustment_type: 'SystemRoundOff',
      },
    });
    assert.equal(res.statusCode, 400);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'missing_idempotency_key');
  });

  await t.test('2. POST /staff/v1/bills/:id/adjustments missing outlet_id or adjustment_type returns 400', async () => {
    const res1 = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billRoundOff}/adjustments`,
      headers: { 'idempotency-key': 'idem-http-adj-val-1' },
      payload: { adjustment_type: 'SystemRoundOff' },
    });
    assert.equal(res1.statusCode, 400);
    assert.equal(JSON.parse(res1.body).error.code, 'missing_outlet_id');

    const res2 = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billRoundOff}/adjustments`,
      headers: { 'idempotency-key': 'idem-http-adj-val-2' },
      payload: { outlet_id: fixture.outletId },
    });
    assert.equal(res2.statusCode, 400);
    assert.equal(JSON.parse(res2.body).error.code, 'missing_adjustment_type');
  });

  await t.test('3. POST /staff/v1/bills/:id/adjustments applies SystemRoundOff (Option A: -49 paise)', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billRoundOff}/adjustments`,
      headers: { 'idempotency-key': 'idem-http-adj-roundoff-1' },
      payload: {
        outlet_id: fixture.outletId,
        adjustment_type: 'SystemRoundOff',
      },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.ok(body.adjustment, 'Adjustment returned');
    assert.equal(body.adjustment.adjustment_type, 'SystemRoundOff');
    assert.equal(body.adjustment.amount_paise, -49);
    assert.equal(body.adjustment.authorized_by_staff_id, null);
    assert.equal(body.adjustment.reason, null);
    assert.equal(body.bill_summary.total_payable_paise, 10000);
  });

  await t.test('4. POST /staff/v1/bills/:id/adjustments SystemRoundOff deduplication replay returns existing adjustment', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billRoundOff}/adjustments`,
      headers: { 'idempotency-key': 'idem-http-adj-roundoff-replay' },
      payload: {
        outlet_id: fixture.outletId,
        adjustment_type: 'SystemRoundOff',
      },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.adjustment.amount_paise, -49);
    assert.equal(body.bill_summary.total_payable_paise, 10000);
  });

  await t.test('5. POST /staff/v1/bills/:id/adjustments DiscretionaryDiscount without approval request fails with 403', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billRoundOff}/adjustments`,
      headers: { 'idempotency-key': 'idem-http-adj-disc-unapproved' },
      payload: {
        outlet_id: fixture.outletId,
        adjustment_type: 'DiscretionaryDiscount',
        amount_paise: -1000,
        reason: 'Staff discount',
      },
    });
    assert.equal(res.statusCode, 403);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'discount_approval_required');
  });

  await t.test('6. POST /staff/v1/bills/:id/adjustments SystemRoundOff after tender intake rejected with 400', async () => {
    // Record a partial payment of 5000 paise on billRoundOff
    const payRes = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billRoundOff}/payments`,
      headers: { 'idempotency-key': 'idem-pay-before-freeze' },
      payload: {
        outlet_id: fixture.outletId,
        payment_method: 'Cash',
        amount_paise: 5000,
      },
    });
    assert.equal(payRes.statusCode, 200);

    // Attempting another round-off adjustment is rejected
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billRoundOff}/adjustments`,
      headers: { 'idempotency-key': 'idem-http-adj-freeze-fail' },
      payload: {
        outlet_id: fixture.outletId,
        adjustment_type: 'SystemRoundOff',
      },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(JSON.parse(res.body).error.code, 'round_off_frozen_after_payment');
  });

  // -------------------------------------------------------------
  // PART B: Bill Settlement (/staff/v1/bills/:id/settle)
  // -------------------------------------------------------------

  await t.test('7. POST /staff/v1/bills/:id/settle without Idempotency-Key returns 400', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billExact}/settle`,
      payload: { outlet_id: fixture.outletId },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(JSON.parse(res.body).error.code, 'missing_idempotency_key');
  });

  await t.test('8. POST /staff/v1/bills/:id/settle on unpaid bill returns 409 outstanding_balance (N < T)', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billExact}/settle`,
      headers: { 'idempotency-key': 'idem-http-settle-unpaid' },
      payload: { outlet_id: fixture.outletId },
    });
    assert.equal(res.statusCode, 409);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'outstanding_balance');
    assert.equal(body.error.details.balanceDuePaise, 10000);
  });

  await t.test('9. POST /staff/v1/bills/:id/settle on overpaid bill returns 409 credit_due_unresolved (Option 2A)', async () => {
    // Pay 12000 paise on billExact (T = 10000, overpayment 2000)
    await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billExact}/payments`,
      headers: { 'idempotency-key': 'idem-pay-overpay-exact' },
      payload: {
        outlet_id: fixture.outletId,
        payment_method: 'Cash',
        amount_paise: 12000,
      },
    });

    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billExact}/settle`,
      headers: { 'idempotency-key': 'idem-http-settle-overpaid' },
      payload: { outlet_id: fixture.outletId },
    });
    assert.equal(res.statusCode, 409);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'credit_due_unresolved');
    assert.equal(body.error.details.excessPaidPaise, 2000);
  });

  await t.test('10. POST /staff/v1/bills/:id/settle with active order returns 409 active_orders_remain', async () => {
    // billRoundOff has orderReleased in 'Released' status
    // Top up billRoundOff so N = T (paid 5000 earlier, T = 10000, pay remaining 5000)
    await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billRoundOff}/payments`,
      headers: { 'idempotency-key': 'idem-pay-roundoff-topup' },
      payload: {
        outlet_id: fixture.outletId,
        payment_method: 'Cash',
        amount_paise: 5000,
      },
    });

    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billRoundOff}/settle`,
      headers: { 'idempotency-key': 'idem-http-settle-active-ord' },
      payload: { outlet_id: fixture.outletId },
    });
    assert.equal(res.statusCode, 409);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'active_orders_remain');
  });

  await t.test('11. POST /staff/v1/bills/:id/settle on exact balance (N = T) succeeds (200 OK)', async () => {
    // Refund excess 2000 paise on billExact
    const payRows = await fixture.rawDb.query(`SELECT "id" FROM "payments" WHERE "bill_id" = '${fixture.billExact}' LIMIT 1;`);
    const paymentId = payRows.rows[0].id;

    await fixture.rawDb.query(`
      INSERT INTO "refund_records" (
        "id", "tenant_id", "outlet_id", "bill_id", "payment_id",
        "amount_paise", "reason", "authorized_by_staff_id", "idempotency_key"
      ) VALUES (
        gen_random_uuid(), '${fixture.tenantId}', '${fixture.outletId}', '${fixture.billExact}', '${paymentId}',
        2000, 'Refund overpayment', '${fixture.cashierId}', 'idem-http-ref-exact'
      );
    `);

    // Now on billExact: T = 10000, N = 12000 - 2000 = 10000. orderCompleted is in 'Completed' status.
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billExact}/settle`,
      headers: { 'idempotency-key': 'idem-http-settle-success' },
      payload: { outlet_id: fixture.outletId },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.ok(body.settled_at);
    assert.equal(body.bill_summary.is_closed, true);
    assert.equal(body.bill_summary.closure_kind, 'Settled');
    assert.equal(body.bill_summary.derived_status, 'Paid');

    // Verify idempotent replay
    const replayRes = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billExact}/settle`,
      headers: { 'idempotency-key': 'idem-http-settle-success' },
      payload: { outlet_id: fixture.outletId },
    });
    assert.equal(replayRes.statusCode, 200);
    assert.equal(JSON.parse(replayRes.body).settled_at, body.settled_at);
  });

  await t.test('12. POST /staff/v1/bills/:id/settle ZeroDue bill succeeds directly', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billZero}/settle`,
      headers: { 'idempotency-key': 'idem-http-settle-zero' },
      payload: { outlet_id: fixture.outletId },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.bill_summary.is_closed, true);
    assert.equal(body.bill_summary.closure_kind, 'Settled');
    assert.equal(body.bill_summary.derived_status, 'ZeroDue');
  });

  // -------------------------------------------------------------
  // PART C: Bill Write-Off (/staff/v1/bills/:id/write-off)
  // -------------------------------------------------------------

  await t.test('13. POST /staff/v1/bills/:id/write-off by Cashier rejected with 403 manager_authority_required', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billWriteOff}/write-off`,
      headers: { 'idempotency-key': 'idem-http-writeoff-cashier' },
      payload: {
        outlet_id: fixture.outletId,
        reason: 'Customer walked out',
      },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(JSON.parse(res.body).error.code, 'manager_authority_required');
  });

  await t.test('14. POST /staff/v1/bills/:id/write-off missing reason returns 400', async () => {
    const res = await managerServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billWriteOff}/write-off`,
      headers: { 'idempotency-key': 'idem-http-writeoff-no-reason' },
      payload: { outlet_id: fixture.outletId },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(JSON.parse(res.body).error.code, 'missing_reason');
  });

  await t.test('15. POST /staff/v1/bills/:id/write-off by Manager succeeds (WrittenOff, Walkout reason)', async () => {
    const res = await managerServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billWriteOff}/write-off`,
      headers: { 'idempotency-key': 'idem-http-writeoff-success' },
      payload: {
        outlet_id: fixture.outletId,
        reason: 'Customer left premises without payment',
      },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.bill_summary.is_closed, true);
    assert.equal(body.bill_summary.closure_kind, 'WrittenOff');
    assert.equal(body.written_off_amount_paise, 50000);
    assert.equal(body.closure_reason, 'Walkout: Customer left premises without payment');
  });

  // -------------------------------------------------------------
  // PART D: Table Turnover (/staff/v1/service-contexts/:id/turnover)
  // -------------------------------------------------------------

  await t.test('16. POST /staff/v1/service-contexts/:id/turnover with open bills returns 409 session_has_open_bills', async () => {
    // billRoundOff is still Open
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/service-contexts/${fixture.contextId}/turnover`,
      headers: { 'idempotency-key': 'idem-http-turnover-fail' },
      payload: { outlet_id: fixture.outletId },
    });
    assert.equal(res.statusCode, 409);
    assert.equal(JSON.parse(res.body).error.code, 'session_has_open_bills');
  });

  await t.test('17. POST /staff/v1/service-contexts/:id/turnover marks table Ready, closes session, increments generation', async () => {
    // Settle billRoundOff: complete orderReleased first
    await fixture.rawDb.query(`UPDATE "orders" SET "status" = 'Completed' WHERE "id" = '${fixture.orderReleased}';`);
    const settleRoundOff = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billRoundOff}/settle`,
      headers: { 'idempotency-key': 'idem-http-settle-roundoff' },
      payload: { outlet_id: fixture.outletId },
    });
    assert.equal(settleRoundOff.statusCode, 200);

    // Now all 4 bills on session are Closed!
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/service-contexts/${fixture.contextId}/turnover`,
      headers: { 'idempotency-key': 'idem-http-turnover-success' },
      payload: { outlet_id: fixture.outletId },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.context_id, fixture.contextId);
    assert.equal(body.new_context_generation, 2);
    assert.equal(body.closed_session_id, fixture.sessionId);
    assert.ok(body.turned_over_at);

    // Verify session in DB is Closed
    const sessRow = await fixture.rawDb.query(`SELECT "status" FROM "table_sessions" WHERE "id" = '${fixture.sessionId}';`);
    assert.equal(sessRow.rows[0].status, 'Closed');

    // Verify context generation in DB is 2
    const ctxRow = await fixture.rawDb.query(`SELECT "context_generation" FROM "service_contexts" WHERE "id" = '${fixture.contextId}';`);
    assert.equal(Number(ctxRow.rows[0].context_generation), 2);
  });

  await t.test('18. POST /staff/v1/service-contexts/:id/turnover with no active session increments generation (200 OK)', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/service-contexts/${fixture.contextId}/turnover`,
      headers: { 'idempotency-key': 'idem-http-turnover-no-active' },
      payload: { outlet_id: fixture.outletId },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.closed_session_id, null);
    assert.equal(body.new_context_generation, 3);
    assert.ok(body.turned_over_at);
  });
});
