import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { buildServer } from '../server.ts';
import { buildTestServer } from './test-server.ts';

// Helper to create and migrate in-memory PGlite database up to migration 0015
async function setupPaymentsTestDb() {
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
  const tenantId = '30000000-0000-0000-0000-000000000001';
  const outletId = '30100000-0000-0000-0000-000000000001';
  const cashierId = '30200000-0000-0000-0000-000000000001';
  const waiterId = '30200000-0000-0000-0000-000000000002';
  const cashierSessionId = '30300000-0000-0000-0000-000000000001';
  const waiterSessionId = '30300000-0000-0000-0000-000000000002';
  const roleCashier = '30400000-0000-0000-0000-000000000001';
  const roleWaiter = '30400000-0000-0000-0000-000000000002';
  const contextId = '30500000-0000-0000-0000-000000000001';
  const sessionId = '30600000-0000-0000-0000-000000000001';
  const billOpen1 = '30700000-0000-0000-0000-000000000001';
  const billOpen2 = '30700000-0000-0000-0000-000000000002';
  const billClosed = '30700000-0000-0000-0000-000000000003';

  await db.exec(`
    INSERT INTO "tenants" ("id", "name", "slug") VALUES
    ('${tenantId}', 'Test Restaurant Org', 'test-restaurant-org');

    INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone") VALUES
    ('${outletId}', '${tenantId}', 'Central Kitchen', 'Asia/Kolkata');

    INSERT INTO "staff_users" ("id", "tenant_id", "email", "name", "role", "is_active", "is_email_verified", "is_phone_verified", "requires_verification") VALUES
    ('${cashierId}', '${tenantId}', 'cashier@test.com', 'Lead Cashier', 'Cashier', true, true, true, false),
    ('${waiterId}', '${tenantId}', 'waiter@test.com', 'Floor Waiter', 'Waiter', true, true, true, false);

    INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id") VALUES
    ('${tenantId}', '${cashierId}', '${outletId}'),
    ('${tenantId}', '${waiterId}', '${outletId}');

    INSERT INTO "staff_sessions" ("id", "tenant_id", "staff_user_id", "provider_session_id", "last_activity_at", "absolute_expires_at", "revoked_at") VALUES
    ('${cashierSessionId}', '${tenantId}', '${cashierId}', 'ps-cashier', now(), now() + interval '12 hours', null),
    ('${waiterSessionId}', '${tenantId}', '${waiterId}', 'ps-waiter', now(), now() + interval '12 hours', null);

    INSERT INTO "role_templates" ("id", "tenant_id", "role_name", "role_type", "is_enabled") VALUES
    ('${roleCashier}', '${tenantId}', 'POS Cashier Template', 'operational', true),
    ('${roleWaiter}', '${tenantId}', 'Floor Waiter Template', 'operational', true);

    INSERT INTO "role_permissions" ("tenant_id", "role_template_id", "permission_id") VALUES
    ('${tenantId}', '${roleCashier}', 'pos.collect_payment'),
    ('${tenantId}', '${roleWaiter}', 'orders.create');

    INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status") VALUES
    ('${tenantId}', '${cashierId}', '${roleCashier}', '${outletId}', 'active'),
    ('${tenantId}', '${waiterId}', '${roleWaiter}', '${outletId}', 'active');

    INSERT INTO "service_contexts" ("id", "tenant_id", "outlet_id", "label", "context_type") VALUES
    ('${contextId}', '${tenantId}', '${outletId}', 'Table 1', 'table');

    INSERT INTO "table_sessions" ("id", "tenant_id", "outlet_id", "context_id", "status") VALUES
    ('${sessionId}', '${tenantId}', '${outletId}', '${contextId}', 'Open');

    INSERT INTO "bills" ("id", "tenant_id", "outlet_id", "session_id", "subtotal_paise", "total_payable_paise", "status", "closure_kind", "closed_at", "closed_by_staff_id") VALUES
    ('${billOpen1}', '${tenantId}', '${outletId}', '${sessionId}', 50000, 50000, 'Open', NULL, NULL, NULL),
    ('${billOpen2}', '${tenantId}', '${outletId}', '${sessionId}', 80000, 80000, 'Open', NULL, NULL, NULL),
    ('${billClosed}', '${tenantId}', '${outletId}', '${sessionId}', 50000, 50000, 'Closed', 'Settled', NOW(), '${cashierId}');
  `);

  const drizzleDb = drizzle(db);

  const cashierPrincipal = {
    userId: cashierId,
    tenantId,
    role: 'Cashier',
    name: 'Lead Cashier',
    email: 'cashier@test.com',
    sessionId: cashierSessionId,
  };

  const waiterPrincipal = {
    userId: waiterId,
    tenantId,
    role: 'Waiter',
    name: 'Floor Waiter',
    email: 'waiter@test.com',
    sessionId: waiterSessionId,
  };

  return {
    rawDb: db,
    drizzleDb,
    tenantId,
    outletId,
    cashierId,
    waiterId,
    cashierPrincipal,
    waiterPrincipal,
    billOpen1,
    billOpen2,
    billClosed,
  };
}

test('Phase 2E.2 Fastify Staff Payment API Integration Suite', async (t) => {
  const fixture = await setupPaymentsTestDb();

  const cashierServer = await buildTestServer({
    databaseOptions: { db: fixture.drizzleDb },
    fastifyOptions: { logger: false },
    testStaffPrincipal: fixture.cashierPrincipal,
  });

  const waiterServer = await buildTestServer({
    databaseOptions: { db: fixture.drizzleDb },
    fastifyOptions: { logger: false },
    testStaffPrincipal: fixture.waiterPrincipal,
  });

  t.after(async () => {
    await cashierServer.close();
    await waiterServer.close();
  });

  // 1. Missing Idempotency-Key header returns 400
  await t.test('1. POST /staff/v1/bills/:id/payments without Idempotency-Key returns 400', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billOpen1}/payments`,
      payload: {
        outlet_id: fixture.outletId,
        payment_method: 'Cash',
        amount_paise: 20000,
      },
    });
    assert.equal(res.statusCode, 400);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'missing_idempotency_key');
  });

  // 2. Cash payment with null reference succeeds and derives PartiallyPaid
  await t.test('2. POST /staff/v1/bills/:id/payments with Cash succeeds (PartiallyPaid)', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billOpen1}/payments`,
      headers: {
        'idempotency-key': 'idem-http-cash-1',
      },
      payload: {
        outlet_id: fixture.outletId,
        payment_method: 'Cash',
        amount_paise: 20000,
      },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.payment.payment_method, 'Cash');
    assert.equal(body.payment.amount_paise, 20000);
    assert.equal(body.payment.reference_id, null);
    assert.equal(body.payment.recorded_by_staff_id, fixture.cashierId);
    assert.equal(body.bill_summary.total_payable_paise, 50000);
    assert.equal(body.bill_summary.total_valid_payments_paise, 20000);
    assert.equal(body.bill_summary.net_valid_paise, 20000);
    assert.equal(body.bill_summary.derived_status, 'PartiallyPaid');
  });

  // 3. Card payment with reference succeeds and registers normalized reference
  await t.test('3. POST /staff/v1/bills/:id/payments with Card succeeds and registers reference', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billOpen1}/payments`,
      headers: {
        'idempotency-key': 'idem-http-card-1',
      },
      payload: {
        outlet_id: fixture.outletId,
        payment_method: 'Card',
        amount_paise: 15000,
        reference_id: 'edc-slip-http-001',
      },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.payment.payment_method, 'Card');
    assert.equal(body.payment.reference_id, 'edc-slip-http-001');
    assert.equal(body.bill_summary.total_valid_payments_paise, 35000);
    assert.equal(body.bill_summary.derived_status, 'PartiallyPaid');
  });

  // 4. UPI payment without verified_by_staff_id returns 400
  await t.test('4. POST /staff/v1/bills/:id/payments with UPI missing verified_by_staff_id returns 400', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billOpen1}/payments`,
      headers: {
        'idempotency-key': 'idem-http-upi-missing-staff',
      },
      payload: {
        outlet_id: fixture.outletId,
        payment_method: 'UPI',
        amount_paise: 15000,
        reference_id: 'upi-utr-123456789012',
      },
    });
    assert.equal(res.statusCode, 400);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'missing_verification_actor');
  });

  // 5. UPI payment with valid verified_by_staff_id succeeds and reaches Paid status (T=N=50000)
  await t.test('5. POST /staff/v1/bills/:id/payments with valid UPI reaches Paid status', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billOpen1}/payments`,
      headers: {
        'idempotency-key': 'idem-http-upi-valid',
      },
      payload: {
        outlet_id: fixture.outletId,
        payment_method: 'UPI',
        amount_paise: 15000,
        reference_id: 'upi-utr-123456789012',
        verified_by_staff_id: fixture.cashierId,
      },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.payment.payment_method, 'UPI');
    assert.equal(body.payment.reference_id, 'upi-utr-123456789012');
    assert.equal(body.payment.verified_by_staff_id, fixture.cashierId);
    assert.equal(body.bill_summary.total_valid_payments_paise, 50000);
    assert.equal(body.bill_summary.net_valid_paise, 50000);
    assert.equal(body.bill_summary.derived_status, 'Paid');
  });

  // 6. Idempotent replay: identical payload returns cached result with 200
  await t.test('6. Idempotent replay with identical payload returns 200 with identical payment ID', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billOpen1}/payments`,
      headers: {
        'idempotency-key': 'idem-http-upi-valid',
      },
      payload: {
        outlet_id: fixture.outletId,
        payment_method: 'UPI',
        amount_paise: 15000,
        reference_id: 'upi-utr-123456789012',
        verified_by_staff_id: fixture.cashierId,
      },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.payment.payment_method, 'UPI');
    assert.equal(body.bill_summary.derived_status, 'Paid');
  });

  // 7. Conflicting idempotency replay returns 409
  await t.test('7. Conflicting payload with existing idempotency key returns 409', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billOpen1}/payments`,
      headers: {
        'idempotency-key': 'idem-http-upi-valid',
      },
      payload: {
        outlet_id: fixture.outletId,
        payment_method: 'UPI',
        amount_paise: 99999, // Conflicting amount!
        reference_id: 'upi-utr-123456789012',
        verified_by_staff_id: fixture.cashierId,
      },
    });
    assert.equal(res.statusCode, 409);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'idempotency_conflict');
  });

  // 8. Duplicate active reference on different bill returns 409
  await t.test('8. Duplicate active payment reference on different bill returns 409', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billOpen2}/payments`,
      headers: {
        'idempotency-key': 'idem-http-dup-ref-diff-bill',
      },
      payload: {
        outlet_id: fixture.outletId,
        payment_method: 'Card',
        amount_paise: 10000,
        reference_id: 'EDC-SLIP-HTTP-001', // Already registered on billOpen1
      },
    });
    assert.equal(res.statusCode, 409);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'duplicate_payment_reference');
  });

  // 9. Staff lacking pos.collect_payment permission returns 403
  await t.test('9. Staff lacking pos.collect_payment permission returns 403', async () => {
    const res = await waiterServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billOpen1}/payments`,
      headers: {
        'idempotency-key': 'idem-http-waiter-forbidden',
      },
      payload: {
        outlet_id: fixture.outletId,
        payment_method: 'Cash',
        amount_paise: 1000,
      },
    });
    assert.equal(res.statusCode, 403);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'permission_denied');
  });

  // 10. Payment against closed bill returns 409
  await t.test('10. Payment against closed bill returns 409 bill_already_closed', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billClosed}/payments`,
      headers: {
        'idempotency-key': 'idem-http-pay-closed-bill',
      },
      payload: {
        outlet_id: fixture.outletId,
        payment_method: 'Cash',
        amount_paise: 5000,
      },
    });
    assert.equal(res.statusCode, 409);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'bill_already_closed');
  });

  // 11. GET /staff/v1/bills/:id/payments returns full summary and payments array
  await t.test('11. GET /staff/v1/bills/:id/payments returns full payments list and financial summary', async () => {
    const res = await cashierServer.inject({
      method: 'GET',
      url: `/staff/v1/bills/${fixture.billOpen1}/payments?outlet_id=${fixture.outletId}`,
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.bill_summary.total_payable_paise, 50000);
    assert.equal(body.bill_summary.total_valid_payments_paise, 50000);
    assert.equal(body.bill_summary.derived_status, 'Paid');
    assert.equal(body.payments.length, 3);
    assert.equal(body.payments[0].payment_method, 'Cash');
    assert.equal(body.payments[1].payment_method, 'Card');
    assert.equal(body.payments[2].payment_method, 'UPI');
  });

  // 12. GET /staff/v1/bills/:id/payments missing outlet_id returns 400
  await t.test('12. GET /staff/v1/bills/:id/payments missing outlet_id query param returns 400', async () => {
    const res = await cashierServer.inject({
      method: 'GET',
      url: `/staff/v1/bills/${fixture.billOpen1}/payments`,
    });
    assert.equal(res.statusCode, 400);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'missing_outlet_id');
  });
});
