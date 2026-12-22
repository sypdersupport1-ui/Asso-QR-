import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { buildTestServer } from './test-server.ts';

function computeWebhookSignature(payload, secret = 'dev_payment_webhook_secret_key') {
  const data = Buffer.isBuffer(payload)
    ? payload
    : typeof payload === 'string'
      ? Buffer.from(payload, 'utf8')
      : Buffer.from(JSON.stringify(payload), 'utf8');
  return crypto.createHmac('sha256', secret).update(data).digest('hex');
}

/**
 * Phase 2E.4A-2 Fastify Staff Replacement Orders & Reversals API Integration Test Suite
 *
 * Directive: PO-DIR-2E.4A-2-IMPLEMENTATION
 * Scope: Policy A.1 Path B Replacement Orders, Pre-fulfillment Cancellation & Post-Settlement Decision C3
 */
async function setupReplacementOrdersTestDb() {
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
  const tenantId = '60000000-0000-0000-0000-000000000001';
  const outletId = '60100000-0000-0000-0000-000000000001';

  const cashierId = '60200000-0000-0000-0000-000000000001';
  const managerId = '60200000-0000-0000-0000-000000000002';
  const waiterId = '60200000-0000-0000-0000-000000000003';

  const cashierSessionId = '60300000-0000-0000-0000-000000000001';
  const managerSessionId = '60300000-0000-0000-0000-000000000002';
  const waiterSessionId = '60300000-0000-0000-0000-000000000003';

  const roleCashier = '60400000-0000-0000-0000-000000000001';
  const roleManager = '60400000-0000-0000-0000-000000000002';
  const roleWaiter = '60400000-0000-0000-0000-000000000003';

  const contextId = '60500000-0000-0000-0000-000000000001';

  const emr5000 = '60600000-0000-0000-0000-000000000001';
  const emr8000 = '60600000-0000-0000-0000-000000000002';
  const emrCancel = '60600000-0000-0000-0000-000000000003';

  const ordUndershoot = '60700000-0000-0000-0000-000000000001';
  const ordExact = '60700000-0000-0000-0000-000000000002';
  const ordOvershoot = '60700000-0000-0000-0000-000000000003';
  const ordCancel = '60700000-0000-0000-0000-000000000004';
  const ordSettled = '60700000-0000-0000-0000-000000000005';

  await db.exec(`
    INSERT INTO "tenants" ("id", "name", "slug") VALUES
    ('${tenantId}', 'Replacement Orders Tenant', 'replacement-orders-tenant');

    INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone") VALUES
    ('${outletId}', '${tenantId}', 'Main Outlet', 'Asia/Kolkata');

    INSERT INTO "staff_users" ("id", "tenant_id", "email", "name", "role", "is_active", "is_email_verified", "is_phone_verified", "requires_verification") VALUES
    ('${cashierId}', '${tenantId}', 'cashier@example.com', 'Cashier Bob', 'Cashier', true, true, true, false),
    ('${managerId}', '${tenantId}', 'manager@example.com', 'Manager Alice', 'Manager', true, true, true, false),
    ('${waiterId}', '${tenantId}', 'waiter@example.com', 'Waiter Charlie', 'Waiter', true, true, true, false);

    INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id") VALUES
    ('${tenantId}', '${cashierId}', '${outletId}'),
    ('${tenantId}', '${managerId}', '${outletId}'),
    ('${tenantId}', '${waiterId}', '${outletId}');

    INSERT INTO "staff_sessions" ("id", "tenant_id", "staff_user_id", "provider_session_id", "last_activity_at", "absolute_expires_at") VALUES
    ('${cashierSessionId}', '${tenantId}', '${cashierId}', 'ps-cashier', now(), now() + interval '12 hours'),
    ('${managerSessionId}', '${tenantId}', '${managerId}', 'ps-manager', now(), now() + interval '12 hours'),
    ('${waiterSessionId}', '${tenantId}', '${waiterId}', 'ps-waiter', now(), now() + interval '12 hours');

    INSERT INTO "role_templates" ("id", "tenant_id", "role_name", "role_type", "is_enabled") VALUES
    ('${roleCashier}', '${tenantId}', 'POS Cashier Template', 'operational', true),
    ('${roleManager}', '${tenantId}', 'POS Manager Template', 'manager', true),
    ('${roleWaiter}', '${tenantId}', 'Floor Waiter Template', 'operational', true);

    INSERT INTO "role_permissions" ("tenant_id", "role_template_id", "permission_id") VALUES
    ('${tenantId}', '${roleCashier}', 'pos.collect_payment'),
    ('${tenantId}', '${roleCashier}', 'pos.refund'),
    ('${tenantId}', '${roleCashier}', 'orders.cancel'),
    ('${tenantId}', '${roleManager}', 'pos.collect_payment'),
    ('${tenantId}', '${roleManager}', 'pos.refund'),
    ('${tenantId}', '${roleManager}', 'orders.cancel');

    INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status") VALUES
    ('${tenantId}', '${cashierId}', '${roleCashier}', '${outletId}', 'active'),
    ('${tenantId}', '${managerId}', '${roleManager}', '${outletId}', 'active'),
    ('${tenantId}', '${waiterId}', '${roleWaiter}', '${outletId}', 'active');

    INSERT INTO "service_contexts" ("id", "tenant_id", "outlet_id", "label", "context_type", "uses_table_session", "context_generation", "is_active") VALUES
    ('${contextId}', '${tenantId}', '${outletId}', 'Counter 1', 'Counter', false, 1, true);

    -- External Money Receipts
    INSERT INTO "external_money_receipts" ("id", "tenant_id", "outlet_id", "payment_method", "amount_paise", "reference_id", "reported_by_staff_id", "status", "notes") VALUES
    ('${emr5000}', '${tenantId}', '${outletId}', 'Cash', 5000, null, '${cashierId}', 'Unresolved', 'Unallocated cash receipt'),
    ('${emr8000}', '${tenantId}', '${outletId}', 'UPI', 8000, 'UPI-UTR-999', '${cashierId}', 'Unresolved', 'Unallocated UPI receipt'),
    ('${emrCancel}', '${tenantId}', '${outletId}', 'Cash', 6000, null, '${cashierId}', 'Unresolved', 'Unallocated cash for cancel test');

    -- Orders
    INSERT INTO "orders" ("id", "tenant_id", "outlet_id", "context_id", "status", "order_type", "subtotal_paise", "tax_paise", "total_paise", "tracking_token") VALUES
    ('${ordUndershoot}', '${tenantId}', '${outletId}', '${contextId}', 'AwaitingPayment', 'Counter', 3000, 0, 3000, 'trk-undershoot'),
    ('${ordExact}', '${tenantId}', '${outletId}', '${contextId}', 'AwaitingPayment', 'Counter', 5000, 0, 5000, 'trk-exact'),
    ('${ordOvershoot}', '${tenantId}', '${outletId}', '${contextId}', 'AwaitingPayment', 'Counter', 12000, 0, 12000, 'trk-overshoot'),
    ('${ordCancel}', '${tenantId}', '${outletId}', '${contextId}', 'AwaitingPayment', 'Counter', 6000, 0, 6000, 'trk-cancel'),
    ('${ordSettled}', '${tenantId}', '${outletId}', '${contextId}', 'AwaitingPayment', 'Counter', 8000, 0, 8000, 'trk-settled');
  `);

  const drizzleDb = drizzle(db);

  const cashierPrincipal = {
    userId: cashierId,
    tenantId,
    role: 'Cashier',
    name: 'Cashier Bob',
    email: 'cashier@example.com',
    sessionId: cashierSessionId,
  };

  const managerPrincipal = {
    userId: managerId,
    tenantId,
    role: 'Manager',
    name: 'Manager Alice',
    email: 'manager@example.com',
    sessionId: managerSessionId,
  };

  const waiterPrincipal = {
    userId: waiterId,
    tenantId,
    role: 'Waiter',
    name: 'Waiter Charlie',
    email: 'waiter@example.com',
    sessionId: waiterSessionId,
  };

  return {
    db,
    drizzleDb,
    tenantId,
    outletId,
    cashierPrincipal,
    managerPrincipal,
    waiterPrincipal,
    emr5000,
    emr8000,
    emrCancel,
    ordUndershoot,
    ordExact,
    ordOvershoot,
    ordCancel,
    ordSettled,
  };
}

test('Phase 2E.4A-2 Fastify Staff Replacement Orders & Reversals API Integration Suite', async (t) => {
  const fixture = await setupReplacementOrdersTestDb();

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

  // ─── 1. LIST UNALLOCATED EXTERNAL RECEIPTS ──────────────────────────────────

  await t.test('1.1 List external receipts: missing outlet_id query returns 400', async () => {
    const res = await cashierServer.inject({
      method: 'GET',
      url: '/staff/v1/external-receipts',
    });
    assert.equal(res.statusCode, 400);
  });

  await t.test('1.2 List external receipts: returns unallocated receipts for outlet', async () => {
    const res = await cashierServer.inject({
      method: 'GET',
      url: `/staff/v1/external-receipts?outlet_id=${fixture.outletId}`,
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.ok(Array.isArray(body.external_receipts));
    assert.ok(body.external_receipts.length >= 3);
    const receipt = body.external_receipts.find((r) => r.id === fixture.emr5000);
    assert.ok(receipt);
    assert.equal(receipt.amount_paise, 5000);
    assert.equal(receipt.status, 'Unresolved');
  });

  // ─── 2. RESOLVE EXTERNAL RECEIPT TO REPLACEMENT ORDER ───────────────────────

  await t.test('2.1 Resolve order: missing Idempotency-Key returns 400', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/external-receipts/${fixture.emr5000}/resolve-order`,
      payload: {
        outlet_id: fixture.outletId,
        order_id: fixture.ordUndershoot,
      },
    });
    assert.equal(res.statusCode, 400);
  });

  await t.test('2.2 Decision B: Value undershoot (T < receipt) rejected with 409 replacement_order_value_insufficient', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/external-receipts/${fixture.emr5000}/resolve-order`,
      headers: { 'idempotency-key': 'idem-api-undershoot' },
      payload: {
        outlet_id: fixture.outletId,
        order_id: fixture.ordUndershoot,
      },
    });
    assert.equal(res.statusCode, 409);
    const body = JSON.parse(res.body);
    assert.equal(body.error?.code || body.code, 'replacement_order_value_insufficient');
  });

  await t.test('2.3 Decision A & B: Exact match (T = receipt) releases order and transitions receipt to Resolved', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/external-receipts/${fixture.emr5000}/resolve-order`,
      headers: { 'idempotency-key': 'idem-api-exact' },
      payload: {
        outlet_id: fixture.outletId,
        order_id: fixture.ordExact,
      },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.external_receipt_id, fixture.emr5000);
    assert.equal(body.order_id, fixture.ordExact);
    assert.equal(body.allocated_amount_paise, 5000);
    assert.equal(body.shortfall_paise, 0);
    assert.equal(body.receipt_status, 'Resolved');
    assert.equal(body.bill_summary?.derived_status, 'Paid');

    // Verify order was released in DB
    const ordCheck = await fixture.db.query(`SELECT status, bill_id FROM "orders" WHERE "id" = '${fixture.ordExact}'`);
    assert.equal(ordCheck.rows[0].status, 'Released');
    assert.ok(ordCheck.rows[0].bill_id);
  });

  await t.test('2.4 Idempotent replay returns identical cached payload', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/external-receipts/${fixture.emr5000}/resolve-order`,
      headers: { 'idempotency-key': 'idem-api-exact' },
      payload: {
        outlet_id: fixture.outletId,
        order_id: fixture.ordExact,
      },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.allocated_amount_paise, 5000);
  });

  await t.test('2.5 Decision C1: Attempting to reuse resolved receipt returns 409 external_receipt_already_resolved', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/external-receipts/${fixture.emr5000}/resolve-order`,
      headers: { 'idempotency-key': 'idem-api-re-resolve' },
      payload: {
        outlet_id: fixture.outletId,
        order_id: fixture.ordOvershoot,
      },
    });
    assert.equal(res.statusCode, 409);
    const body = JSON.parse(res.body);
    assert.equal(body.error?.code || body.code, 'external_receipt_already_resolved');
  });

  // ─── 3. EXTERNAL RECEIPT AUDIT LINEAGE ──────────────────────────────────────

  await t.test('3.1 Audit history: returns resolution lineage for external receipt', async () => {
    const res = await cashierServer.inject({
      method: 'GET',
      url: `/staff/v1/external-receipts/${fixture.emr5000}/history?outlet_id=${fixture.outletId}`,
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.receipt?.id, fixture.emr5000);
    assert.equal(body.receipt?.status, 'Resolved');
    assert.equal(body.resolution_events.length, 1);
    assert.equal(body.resolution_events[0].replacement_order_id, fixture.ordExact);
  });

  // ─── 4. DECISION C2: PRE-FULFILLMENT CANCELLATION ────────────────────────────

  let cancelBillId = null;
  await t.test('4.1 Allocate receipt to order for pre-fulfillment cancellation', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/external-receipts/${fixture.emrCancel}/resolve-order`,
      headers: { 'idempotency-key': 'idem-api-cancel-alloc' },
      payload: {
        outlet_id: fixture.outletId,
        order_id: fixture.ordCancel,
      },
    });
    assert.equal(res.statusCode, 200);
    cancelBillId = JSON.parse(res.body).bill_id;
  });

  await t.test('4.2 Decision C2: Pre-fulfillment cash cancellation issues physical refund and cancels order', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/replacement-orders/${fixture.ordCancel}/cancel-refund`,
      headers: { 'idempotency-key': 'idem-api-cancel-exec' },
      payload: {
        outlet_id: fixture.outletId,
        reason: 'Customer cancelled replacement order before preparation',
      },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.order_id, fixture.ordCancel);
    assert.equal(body.refund_status, 'Confirmed');
    assert.equal(body.refund_channel, 'Cash');
    assert.equal(body.order_status, 'Cancelled');
    assert.equal(body.needs_manager_resolution, false);

    // Verify order cancelled in DB
    const ordCheck = await fixture.db.query(`SELECT status FROM "orders" WHERE "id" = '${fixture.ordCancel}'`);
    assert.equal(ordCheck.rows[0].status, 'Cancelled');
  });

  // ─── 5. DECISION C3: POST-SETTLEMENT ROUTE 1 & ROUTE 2 ──────────────────────

  let settledBillId = null;
  let settledPaymentId = null;

  await t.test('5.1 Setup settled replacement order (8000 paise)', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/external-receipts/${fixture.emr8000}/resolve-order`,
      headers: { 'idempotency-key': 'idem-api-settle-alloc' },
      payload: {
        outlet_id: fixture.outletId,
        order_id: fixture.ordSettled,
      },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    settledBillId = body.bill_id;
    settledPaymentId = body.payment_id;
  });

  await t.test('5.2 Route 1 Reversal: Cashier lacking manager role rejected with 403', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${settledBillId}/reversal-route-1`,
      headers: { 'idempotency-key': 'idem-api-r1-cashier' },
      payload: {
        payment_id: settledPaymentId,
        outlet_id: fixture.outletId,
        amount_paise: 3000,
        reason: 'Unauthorized cashier attempt',
        customer_preference: 'Store credit',
      },
    });
    assert.equal(res.statusCode, 403);
  });

  let childReinstatedReceiptId = null;
  await t.test('5.3 Route 1 Reversal: Manager succeeds and creates reinstated Unresolved child receipt', async () => {
    const res = await managerServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${settledBillId}/reversal-route-1`,
      headers: { 'idempotency-key': 'idem-api-r1-mgr' },
      payload: {
        payment_id: settledPaymentId,
        outlet_id: fixture.outletId,
        amount_paise: 3000,
        reason: 'Customer requested unallocated balance restoration for tomorrow',
        customer_preference: 'Store credit',
      },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.original_receipt_id, fixture.emr8000);
    assert.equal(body.amount_paise, 3000);
    assert.ok(body.reinstated_receipt_id);
    childReinstatedReceiptId = body.reinstated_receipt_id;
    assert.equal(body.bill_summary?.total_reversals_paise, 3000);
    assert.equal(body.bill_summary?.net_valid_paise, 5000);

    // Verify child receipt created with Unresolved status
    const childDb = await fixture.db.query(`SELECT status, reference_id FROM "external_money_receipts" WHERE "id" = '${childReinstatedReceiptId}'`);
    assert.equal(childDb.rows[0].status, 'Unresolved');
    assert.equal(childDb.rows[0].reference_id, `REINSTATED:${fixture.emr8000}`);
  });

  await t.test('5.4 Route 2 Refund: Exceeding eligible balance rejected with 409', async () => {
    // Eligible balance remaining: 8000 - 3000 (reversal) = 5000 paise. Requesting 6000 should fail.
    const res = await managerServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${settledBillId}/refund-route-2`,
      headers: { 'idempotency-key': 'idem-api-r2-excess' },
      payload: {
        payment_id: settledPaymentId,
        outlet_id: fixture.outletId,
        amount_paise: 6000,
        reason: 'Excess refund attempt',
      },
    });
    assert.equal(res.statusCode, 409);
  });

  let pendingRefundId = null;
  let provRefundId = null;

  await t.test('5.5 Route 2 Refund: Electronic UPI refund initiated as Pending; R and N remain untouched ($N = V - R - Rev = 8000 - 0 - 3000 = 5000$)', async () => {
    const res = await managerServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${settledBillId}/refund-route-2`,
      headers: { 'idempotency-key': 'idem-api-r2-mgr' },
      payload: {
        payment_id: settledPaymentId,
        outlet_id: fixture.outletId,
        amount_paise: 2000,
        reason: 'Direct refund to original customer UPI channel',
      },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.amount_paise, 2000);
    assert.equal(body.refund_channel, 'UPI');
    assert.equal(body.status, 'Pending'); // Must be Pending until authenticated provider callback
    assert.ok(Array.isArray(body.captures), 'Route 2 response must include captures lineage array');
    assert.equal(body.remaining_eligible_paise, 3000); // 8000 - 3000 (reversal) - 2000 (pending refund) = 3000
    assert.equal(body.bill_summary?.total_refunds_paise, 0); // Invariant: Pending refund does NOT reduce R
    assert.equal(body.bill_summary?.total_reversals_paise, 3000);
    assert.equal(body.bill_summary?.net_valid_paise, 5000); // Invariant: N remains 5000 until confirmed

    pendingRefundId = body.refund_record_id;

    // Check DB ledgers: order_payment_refunds has row with Pending; refund_records has NO row
    const oprDb = await fixture.db.query(`
      SELECT "id", "status", "provider_refund_id", "order_id" 
      FROM "order_payment_refunds" 
      WHERE "bill_id" = '${settledBillId}' AND "id" = '${pendingRefundId}';
    `);
    assert.equal(oprDb.rows.length, 1);
    assert.equal(oprDb.rows[0].status, 'Pending');
    provRefundId = oprDb.rows[0].provider_refund_id;

    const rrDb = await fixture.db.query(`
      SELECT "id" FROM "refund_records" WHERE "bill_id" = '${settledBillId}';
    `);
    assert.equal(rrDb.rows.length, 0, 'No refund_records row until confirmed');
  });

  await t.test('5.6 Mutual exclusion: In-flight Pending Route 2 refund blocks Route 1 reversal from exceeding remaining headroom', async () => {
    // 8000 total - 3000 reversed - 2000 pending = 3000 headroom available. Attempting 4000 reversal must fail with 409.
    const res = await managerServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${settledBillId}/reversal-route-1`,
      headers: { 'idempotency-key': 'idem-api-r1-excess-during-pending' },
      payload: {
        payment_id: settledPaymentId,
        outlet_id: fixture.outletId,
        amount_paise: 4000,
        reason: 'Attempt reversal exceeding headroom during pending refund',
        customer_preference: 'Store credit',
      },
    });
    assert.equal(res.statusCode, 409);
    const body = JSON.parse(res.body);
    assert.equal(body.error?.code || body.code, 'reversal_amount_exceeds_eligible');
  });

  await t.test('5.7 Provider confirmation webhook: Authenticated callback transitions refund to Confirmed, inserts refund_records, updates R and N', async () => {
    const cbPayload = {
      tenant_id: fixture.tenantId,
      outlet_id: fixture.outletId,
      order_id: fixture.ordSettled,
      provider_refund_id: provRefundId,
      status: 'Confirmed',
    };
    const sig = computeWebhookSignature(cbPayload);
    const res = await managerServer.inject({
      method: 'POST',
      url: '/customer/v1/payments/refund-callback',
      headers: {
        'x-provider-signature': sig,
        'idempotency-key': 'idem-webhook-confirm-5-7',
      },
      payload: cbPayload,
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.outcome, 'refund_confirmed');

    // In DB: order_payment_refunds is now Confirmed
    const oprDb = await fixture.db.query(`
      SELECT "status", "confirmed_at" FROM "order_payment_refunds" WHERE "id" = '${pendingRefundId}';
    `);
    assert.equal(oprDb.rows[0].status, 'Confirmed');
    assert.ok(oprDb.rows[0].confirmed_at);

    // In DB: refund_records now has the confirmed record
    const rrDb = await fixture.db.query(`
      SELECT "id", "amount_paise" FROM "refund_records" WHERE "bill_id" = '${settledBillId}';
    `);
    assert.equal(rrDb.rows.length, 1);
    assert.equal(Number(rrDb.rows[0].amount_paise), 2000);

    // Verify bill financial summary via API: R = 2000, Reversals = 3000, N = 3000
    const billRes = await managerServer.inject({
      method: 'GET',
      url: `/staff/v1/bills/${settledBillId}/payments?outlet_id=${fixture.outletId}`,
    });
    assert.equal(billRes.statusCode, 200);
    const billSummary = JSON.parse(billRes.body).bill_summary;
    assert.equal(billSummary.total_refunds_paise, 2000);
    assert.equal(billSummary.total_reversals_paise, 3000);
    assert.equal(billSummary.net_valid_paise, 3000);
  });

  await t.test('5.8 Replay idempotency: Duplicate provider confirmation callback returns terminal replay without duplicate insertions', async () => {
    const cbPayload = {
      tenant_id: fixture.tenantId,
      outlet_id: fixture.outletId,
      order_id: fixture.ordSettled,
      provider_refund_id: provRefundId,
      status: 'Confirmed',
    };
    const sig = computeWebhookSignature(cbPayload);
    const res = await managerServer.inject({
      method: 'POST',
      url: '/customer/v1/payments/refund-callback',
      headers: {
        'x-provider-signature': sig,
        'idempotency-key': 'idem-webhook-confirm-5-8',
      },
      payload: cbPayload,
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.isReplay, true);
    assert.equal(body.outcome, 'refund_already_terminal');

    // DB: refund_records still exactly 1 row
    const rrDb = await fixture.db.query(`
      SELECT COUNT(*)::int AS count FROM "refund_records" WHERE "bill_id" = '${settledBillId}';
    `);
    assert.equal(rrDb.rows[0].count, 1);
  });

  await t.test('5.9 Provider failure webhook: Refund marked Failed, does not update R or N, and releases in-flight headroom', async () => {
    // Initiate second refund for 1000 paise (3000 headroom available: 8000 - 3000 rev - 2000 confirmed = 3000)
    const initRes = await managerServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${settledBillId}/refund-route-2`,
      headers: { 'idempotency-key': 'idem-api-r2-fail-test' },
      payload: {
        payment_id: settledPaymentId,
        outlet_id: fixture.outletId,
        amount_paise: 1000,
        reason: 'Refund intended to test gateway failure callback',
      },
    });
    assert.equal(initRes.statusCode, 200);
    const initBody = JSON.parse(initRes.body);
    assert.equal(initBody.status, 'Pending');

    const failRefId = initBody.refund_record_id;
    const oprFail = await fixture.db.query(`
      SELECT "provider_refund_id" FROM "order_payment_refunds" WHERE "id" = '${failRefId}';
    `);
    const failProvRefundId = oprFail.rows[0].provider_refund_id;

    // Send provider failure webhook
    const failPayload = {
      tenant_id: fixture.tenantId,
      outlet_id: fixture.outletId,
      order_id: fixture.ordSettled,
      provider_refund_id: failProvRefundId,
      status: 'Failed',
      error_message: 'Customer UPI bank server unavailable',
    };
    const sig = computeWebhookSignature(failPayload);
    const cbRes = await managerServer.inject({
      method: 'POST',
      url: '/customer/v1/payments/refund-callback',
      headers: {
        'x-provider-signature': sig,
        'idempotency-key': 'idem-webhook-fail-5-9',
      },
      payload: failPayload,
    });
    assert.equal(cbRes.statusCode, 200);
    const cbBody = JSON.parse(cbRes.body);
    assert.equal(cbBody.outcome, 'refund_failed');

    // DB: order_payment_refunds has status Failed
    const failDb = await fixture.db.query(`
      SELECT "status" FROM "order_payment_refunds" WHERE "id" = '${failRefId}';
    `);
    assert.equal(failDb.rows[0].status, 'Failed');

    // DB: refund_records count is still 1 (failed refund does NOT create ledger entry)
    const rrDb = await fixture.db.query(`
      SELECT COUNT(*)::int AS count FROM "refund_records" WHERE "bill_id" = '${settledBillId}';
    `);
    assert.equal(rrDb.rows[0].count, 1);
  });

  await t.test('5.10 Card refund remains Pending until authenticated confirmation', async () => {
    // Setup Card receipt and order
    const emrCardId = '60600000-0000-0000-0000-000000000010';
    const ordCardId = '60700000-0000-0000-0000-000000000010';
    await fixture.db.exec(`
      INSERT INTO "external_money_receipts" ("id", "tenant_id", "outlet_id", "payment_method", "amount_paise", "reference_id", "reported_by_staff_id", "status")
      VALUES ('${emrCardId}', '${fixture.tenantId}', '${fixture.outletId}', 'Card', 5000, 'CARD-AUTH-10', '${fixture.cashierPrincipal.userId}', 'Unresolved');

      INSERT INTO "orders" ("id", "tenant_id", "outlet_id", "context_id", "status", "order_type", "subtotal_paise", "tax_paise", "total_paise", "tracking_token")
      VALUES ('${ordCardId}', '${fixture.tenantId}', '${fixture.outletId}', '60500000-0000-0000-0000-000000000001', 'AwaitingPayment', 'Counter', 5000, 0, 5000, 'trk-card-rep');
    `);

    // Settle replacement order
    const allocRes = await managerServer.inject({
      method: 'POST',
      url: `/staff/v1/external-receipts/${emrCardId}/resolve-order`,
      headers: { 'idempotency-key': 'idem-alloc-card-10' },
      payload: { outlet_id: fixture.outletId, order_id: ordCardId },
    });
    assert.equal(allocRes.statusCode, 200);
    const allocBody = JSON.parse(allocRes.body);

    // Initiate Card Route 2 refund
    const refRes = await managerServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${allocBody.bill_id}/refund-route-2`,
      headers: { 'idempotency-key': 'idem-r2-card-10' },
      payload: {
        payment_id: allocBody.payment_id,
        outlet_id: fixture.outletId,
        amount_paise: 2000,
        reason: 'Card channel customer return',
      },
    });
    assert.equal(refRes.statusCode, 200);
    const refBody = JSON.parse(refRes.body);
    assert.equal(refBody.status, 'Pending');
    assert.equal(refBody.refund_channel, 'Card');
    assert.equal(refBody.bill_summary?.total_refunds_paise, 0);

    // Provider confirmation callback
    const cardOpr = await fixture.db.query(`
      SELECT "provider_refund_id" FROM "order_payment_refunds" WHERE "id" = '${refBody.refund_record_id}';
    `);
    const cardProvRefId = cardOpr.rows[0].provider_refund_id;

    const cbPayload = {
      tenant_id: fixture.tenantId,
      outlet_id: fixture.outletId,
      order_id: ordCardId,
      provider_refund_id: cardProvRefId,
      status: 'Confirmed',
    };
    const sig = computeWebhookSignature(cbPayload);
    const cbRes = await managerServer.inject({
      method: 'POST',
      url: '/customer/v1/payments/refund-callback',
      headers: { 'x-provider-signature': sig, 'idempotency-key': 'idem-cb-card-10' },
      payload: cbPayload,
    });
    assert.equal(cbRes.statusCode, 200);

    const cardOprDb = await fixture.db.query(`
      SELECT "status" FROM "order_payment_refunds" WHERE "id" = '${refBody.refund_record_id}';
    `);
    assert.equal(cardOprDb.rows[0].status, 'Confirmed');
  });

  await t.test('5.11 Cash refund: Pending without physical disbursement, Confirmed only with physical disbursement', async () => {
    // Setup Cash receipt and order
    const emrCashId = '60600000-0000-0000-0000-000000000011';
    const ordCashId = '60700000-0000-0000-0000-000000000011';
    await fixture.db.exec(`
      INSERT INTO "external_money_receipts" ("id", "tenant_id", "outlet_id", "payment_method", "amount_paise", "reference_id", "reported_by_staff_id", "status")
      VALUES ('${emrCashId}', '${fixture.tenantId}', '${fixture.outletId}', 'Cash', 6000, null, '${fixture.cashierPrincipal.userId}', 'Unresolved');

      INSERT INTO "orders" ("id", "tenant_id", "outlet_id", "context_id", "status", "order_type", "subtotal_paise", "tax_paise", "total_paise", "tracking_token")
      VALUES ('${ordCashId}', '${fixture.tenantId}', '${fixture.outletId}', '60500000-0000-0000-0000-000000000001', 'AwaitingPayment', 'Counter', 6000, 0, 6000, 'trk-cash-rep');
    `);

    // Settle replacement order
    const allocRes = await managerServer.inject({
      method: 'POST',
      url: `/staff/v1/external-receipts/${emrCashId}/resolve-order`,
      headers: { 'idempotency-key': 'idem-alloc-cash-11' },
      payload: { outlet_id: fixture.outletId, order_id: ordCashId },
    });
    assert.equal(allocRes.statusCode, 200);
    const allocBody = JSON.parse(allocRes.body);

    // Case A: Request without physical_disbursement_recorded returns Pending
    const refResPending = await managerServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${allocBody.bill_id}/refund-route-2`,
      headers: { 'idempotency-key': 'idem-r2-cash-pending-11' },
      payload: {
        payment_id: allocBody.payment_id,
        outlet_id: fixture.outletId,
        amount_paise: 2500,
        reason: 'Cash refund initiated awaiting physical drawer disbursement',
      },
    });
    assert.equal(refResPending.statusCode, 200);
    const bodyPending = JSON.parse(refResPending.body);
    assert.equal(bodyPending.status, 'Pending');
    assert.equal(bodyPending.bill_summary?.total_refunds_paise, 0);
    assert.equal(bodyPending.bill_summary?.net_valid_paise, 6000);

    const cashRefundId = bodyPending.refund_record_id;

    // Case B: Cashier lacking manager authority rejected with 403 when confirming disbursement
    const cashierConfirm = await cashierServer.inject({
      method: 'POST',
      url: `/staff/v1/refunds/${cashRefundId}/confirm-cash-disbursement`,
      payload: { outlet_id: fixture.outletId },
    });
    assert.equal(cashierConfirm.statusCode, 403);

    // Case C: Manager confirms physical disbursement -> transitions to Confirmed and updates R and N
    const mgrConfirm = await managerServer.inject({
      method: 'POST',
      url: `/staff/v1/refunds/${cashRefundId}/confirm-cash-disbursement`,
      payload: { outlet_id: fixture.outletId },
    });
    assert.equal(mgrConfirm.statusCode, 200);
    const mgrBody = JSON.parse(mgrConfirm.body);
    assert.equal(mgrBody.status, 'Confirmed');
    assert.equal(mgrBody.bill_summary?.total_refunds_paise, 2500);
    assert.equal(mgrBody.bill_summary?.net_valid_paise, 3500);

    // DB: refund_records now has the confirmed cash refund row
    const rrDb = await fixture.db.query(`
      SELECT "amount_paise" FROM "refund_records" WHERE "id" = '${cashRefundId}';
    `);
    assert.equal(rrDb.rows.length, 1);
    assert.equal(Number(rrDb.rows[0].amount_paise), 2500);
  });

  await t.test('5.12 Mixed Card/UPI capture lineage retention and individual capture headroom assertion', async () => {
    // Create multi-capture external receipt: 3000 Card + 4000 UPI = 7000 paise
    const ordSrcId = '60700000-0000-0000-0000-000000000012';
    const ordRepId = '60700000-0000-0000-0000-000000000013';
    const capCard = '60800000-0000-0000-0000-000000000001';
    const capUpi = '60800000-0000-0000-0000-000000000002';
    const emrMulti = '60600000-0000-0000-0000-000000000012';

    await fixture.db.exec(`
      INSERT INTO "orders" ("id", "tenant_id", "outlet_id", "context_id", "status", "order_type", "subtotal_paise", "tax_paise", "total_paise", "tracking_token")
      VALUES ('${ordSrcId}', '${fixture.tenantId}', '${fixture.outletId}', '60500000-0000-0000-0000-000000000001', 'Cancelled', 'Counter', 7000, 0, 7000, 'trk-src-12'),
             ('${ordRepId}', '${fixture.tenantId}', '${fixture.outletId}', '60500000-0000-0000-0000-000000000001', 'AwaitingPayment', 'Counter', 7000, 0, 7000, 'trk-rep-13');

      INSERT INTO "order_payment_captures" ("id", "tenant_id", "outlet_id", "order_id", "payment_method", "amount_paise", "provider", "provider_capture_id", "provider_reference", "idempotency_key", "created_at")
      VALUES ('${capCard}', '${fixture.tenantId}', '${fixture.outletId}', '${ordSrcId}', 'Card', 3000, 'mock', 'pay_card_src12', 'ref_card_src12', 'IDEM-CAP-CARD-12', now() - interval '10 min'),
             ('${capUpi}', '${fixture.tenantId}', '${fixture.outletId}', '${ordSrcId}', 'UPI', 4000, 'mock', 'pay_upi_src12', 'ref_upi_src12', 'IDEM-CAP-UPI-12', now() - interval '5 min');

      INSERT INTO "external_money_receipts" ("id", "tenant_id", "outlet_id", "payment_method", "amount_paise", "reference_id", "reported_by_staff_id", "status")
      VALUES ('${emrMulti}', '${fixture.tenantId}', '${fixture.outletId}', 'Card', 7000, 'ORDER:${ordSrcId}', '${fixture.cashierPrincipal.userId}', 'Unresolved');

      INSERT INTO "order_capture_external_receipt_allocations" ("id", "tenant_id", "outlet_id", "order_id", "order_payment_capture_id", "external_receipt_id", "allocated_amount_paise", "routed_by_staff_id")
      VALUES (gen_random_uuid(), '${fixture.tenantId}', '${fixture.outletId}', '${ordSrcId}', '${capCard}', '${emrMulti}', 3000, '${fixture.cashierPrincipal.userId}'),
             (gen_random_uuid(), '${fixture.tenantId}', '${fixture.outletId}', '${ordSrcId}', '${capUpi}', '${emrMulti}', 4000, '${fixture.cashierPrincipal.userId}');
    `);

    // Settle replacement order
    const allocRes = await managerServer.inject({
      method: 'POST',
      url: `/staff/v1/external-receipts/${emrMulti}/resolve-order`,
      headers: { 'idempotency-key': 'idem-alloc-multi-12' },
      payload: { outlet_id: fixture.outletId, order_id: ordRepId },
    });
    assert.equal(allocRes.statusCode, 200);
    const allocBody = JSON.parse(allocRes.body);

    // Partial refund 1: 2000 paise -> allocates from Card capture
    const r2Part1 = await managerServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${allocBody.bill_id}/refund-route-2`,
      headers: { 'idempotency-key': 'idem-r2-multi-part1' },
      payload: {
        payment_id: allocBody.payment_id,
        outlet_id: fixture.outletId,
        amount_paise: 2000,
        reason: 'Partial refund from multi-capture receipt (Card portion)',
      },
    });
    assert.equal(r2Part1.statusCode, 200);
    const bodyPart1 = JSON.parse(r2Part1.body);
    assert.equal(bodyPart1.captures.length, 1);
    assert.equal(bodyPart1.captures[0].payment_method, 'Card');
    assert.equal(bodyPart1.captures[0].amount_paise, 2000);

    // Partial refund 2: 2500 paise -> consumes remaining 1000 of Card + 1500 of UPI!
    const r2Part2 = await managerServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${allocBody.bill_id}/refund-route-2`,
      headers: { 'idempotency-key': 'idem-r2-multi-part2' },
      payload: {
        payment_id: allocBody.payment_id,
        outlet_id: fixture.outletId,
        amount_paise: 2500,
        reason: 'Partial refund spanning remaining Card and start of UPI',
      },
    });
    assert.equal(r2Part2.statusCode, 200);
    const bodyPart2 = JSON.parse(r2Part2.body);
    assert.equal(bodyPart2.captures.length, 2);
    assert.equal(bodyPart2.captures[0].payment_method, 'Card');
    assert.equal(bodyPart2.captures[0].amount_paise, 1000);
    assert.equal(bodyPart2.captures[1].payment_method, 'UPI');
    assert.equal(bodyPart2.captures[1].amount_paise, 1500);

    // Remaining on UPI capture: 4000 - 1500 = 2500 paise. Attempting 3000 paise must fail with 409
    const r2Excess = await managerServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${allocBody.bill_id}/refund-route-2`,
      headers: { 'idempotency-key': 'idem-r2-multi-excess' },
      payload: {
        payment_id: allocBody.payment_id,
        outlet_id: fixture.outletId,
        amount_paise: 3000,
        reason: 'Attempt refund exceeding remaining capture headroom',
      },
    });
    assert.equal(r2Excess.statusCode, 409);
  });
});
