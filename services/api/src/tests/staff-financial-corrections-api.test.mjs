import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { buildTestServer } from './test-server.ts';

// Helper to create and migrate in-memory PGlite database up to migration 0015
async function setupFinancialCorrectionsTestDb() {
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
  const tenantId = '50000000-0000-0000-0000-000000000001';
  const outletId = '50100000-0000-0000-0000-000000000001';

  const cashier1Id = '50200000-0000-0000-0000-000000000001';
  const cashier2Id = '50200000-0000-0000-0000-000000000002';
  const managerId = '50200000-0000-0000-0000-000000000003';
  const waiterId = '50200000-0000-0000-0000-000000000004';

  const cashier1SessionId = '50300000-0000-0000-0000-000000000001';
  const cashier2SessionId = '50300000-0000-0000-0000-000000000002';
  const managerSessionId = '50300000-0000-0000-0000-000000000003';
  const waiterSessionId = '50300000-0000-0000-0000-000000000004';

  const roleCashier = '50400000-0000-0000-0000-000000000001';
  const roleManager = '50400000-0000-0000-0000-000000000002';
  const roleWaiter = '50400000-0000-0000-0000-000000000003';

  const contextId = '50500000-0000-0000-0000-000000000001';
  const sessionId = '50600000-0000-0000-0000-000000000001';

  const billOpen = '50700000-0000-0000-0000-000000000001';
  const billClosed = '50700000-0000-0000-0000-000000000002';

  const paymentCash = '50800000-0000-0000-0000-000000000001';
  const paymentCard = '50800000-0000-0000-0000-000000000002';
  const paymentClosed = '50800000-0000-0000-0000-000000000003';

  const extReceipt1 = '50900000-0000-0000-0000-000000000001';
  const extReceiptReplaced = '50900000-0000-0000-0000-000000000002';
  const orderReplaced = '50010000-0000-0000-0000-000000000001';

  await db.exec(`
    INSERT INTO "tenants" ("id", "name", "slug") VALUES
    ('${tenantId}', 'Corrections Fastify Org', 'corrections-fastify-org');

    INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone") VALUES
    ('${outletId}', '${tenantId}', 'Main Outlet', 'Asia/Kolkata');

    INSERT INTO "staff_users" ("id", "tenant_id", "email", "name", "role", "is_active", "is_email_verified", "is_phone_verified", "requires_verification") VALUES
    ('${cashier1Id}', '${tenantId}', 'cashier1@corrections.com', 'Cashier One', 'Cashier', true, true, true, false),
    ('${cashier2Id}', '${tenantId}', 'cashier2@corrections.com', 'Cashier Two', 'Cashier', true, true, true, false),
    ('${managerId}', '${tenantId}', 'manager@corrections.com', 'Manager User', 'Manager', true, true, true, false),
    ('${waiterId}', '${tenantId}', 'waiter@corrections.com', 'Waiter User', 'Waiter', true, true, true, false);

    INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id") VALUES
    ('${tenantId}', '${cashier1Id}', '${outletId}'),
    ('${tenantId}', '${cashier2Id}', '${outletId}'),
    ('${tenantId}', '${managerId}', '${outletId}'),
    ('${tenantId}', '${waiterId}', '${outletId}');

    INSERT INTO "staff_sessions" ("id", "tenant_id", "staff_user_id", "provider_session_id", "last_activity_at", "absolute_expires_at", "revoked_at") VALUES
    ('${cashier1SessionId}', '${tenantId}', '${cashier1Id}', 'ps-cashier1', now(), now() + interval '12 hours', null),
    ('${cashier2SessionId}', '${tenantId}', '${cashier2Id}', 'ps-cashier2', now(), now() + interval '12 hours', null),
    ('${managerSessionId}', '${tenantId}', '${managerId}', 'ps-manager', now(), now() + interval '12 hours', null),
    ('${waiterSessionId}', '${tenantId}', '${waiterId}', 'ps-waiter', now(), now() + interval '12 hours', null);

    INSERT INTO "role_templates" ("id", "tenant_id", "role_name", "role_type", "is_enabled") VALUES
    ('${roleCashier}', '${tenantId}', 'POS Cashier Template', 'operational', true),
    ('${roleManager}', '${tenantId}', 'POS Manager Template', 'manager', true),
    ('${roleWaiter}', '${tenantId}', 'Floor Waiter Template', 'operational', true);

    INSERT INTO "role_permissions" ("tenant_id", "role_template_id", "permission_id") VALUES
    ('${tenantId}', '${roleCashier}', 'pos.collect_payment'),
    ('${tenantId}', '${roleCashier}', 'pos.refund'),
    ('${tenantId}', '${roleManager}', 'pos.collect_payment'),
    ('${tenantId}', '${roleManager}', 'pos.refund'),
    ('${tenantId}', '${roleWaiter}', 'orders.create');

    INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status") VALUES
    ('${tenantId}', '${cashier1Id}', '${roleCashier}', '${outletId}', 'active'),
    ('${tenantId}', '${cashier2Id}', '${roleCashier}', '${outletId}', 'active'),
    ('${tenantId}', '${managerId}', '${roleManager}', '${outletId}', 'active'),
    ('${tenantId}', '${waiterId}', '${roleWaiter}', '${outletId}', 'active');

    INSERT INTO "service_contexts" ("id", "tenant_id", "outlet_id", "label", "context_type", "uses_table_session", "context_generation", "is_active") VALUES
    ('${contextId}', '${tenantId}', '${outletId}', 'Table 1', 'DineIn', true, 1, true);

    INSERT INTO "table_sessions" ("id", "tenant_id", "outlet_id", "context_id", "status") VALUES
    ('${sessionId}', '${tenantId}', '${outletId}', '${contextId}', 'Open');

    -- Open bill: 30000 paise liability
    INSERT INTO "bills" ("id", "tenant_id", "outlet_id", "session_id", "subtotal_paise", "total_payable_paise", "status") VALUES
    ('${billOpen}', '${tenantId}', '${outletId}', '${sessionId}', 30000, 30000, 'Open');

    -- Closed bill: 20000 paise liability (Settled)
    INSERT INTO "bills" ("id", "tenant_id", "outlet_id", "session_id", "subtotal_paise", "total_payable_paise", "status", "closure_kind", "closed_at", "closed_by_staff_id") VALUES
    ('${billClosed}', '${tenantId}', '${outletId}', '${sessionId}', 20000, 20000, 'Closed', 'Settled', now(), '${cashier1Id}');

    -- Payments on open bill
    -- paymentCash: 5000 paise recorded by Cashier1
    INSERT INTO "payments" ("id", "tenant_id", "outlet_id", "bill_id", "payment_method", "amount_paise", "reference_id", "recorded_by_staff_id", "recorded_at", "idempotency_key") VALUES
    ('${paymentCash}', '${tenantId}', '${outletId}', '${billOpen}', 'Cash', 5000, null, '${cashier1Id}', now(), 'idem-seed-pay-cash');

    -- paymentCard: 10000 paise recorded by Cashier1
    INSERT INTO "payments" ("id", "tenant_id", "outlet_id", "bill_id", "payment_method", "amount_paise", "reference_id", "recorded_by_staff_id", "recorded_at", "idempotency_key") VALUES
    ('${paymentCard}', '${tenantId}', '${outletId}', '${billOpen}', 'Card', 10000, 'REF-API-CARD-01', '${cashier1Id}', now(), 'idem-seed-pay-card');

    INSERT INTO "payment_reference_registry" ("tenant_id", "outlet_id", "payment_method", "normalized_reference", "first_bill_id", "current_payment_id", "status") VALUES
    ('${tenantId}', '${outletId}', 'Card', 'REF-API-CARD-01', '${billOpen}', '${paymentCard}', 'Active');

    -- Payment on closed bill: 20000 paise
    INSERT INTO "payments" ("id", "tenant_id", "outlet_id", "bill_id", "payment_method", "amount_paise", "reference_id", "recorded_by_staff_id", "recorded_at", "idempotency_key") VALUES
    ('${paymentClosed}', '${tenantId}', '${outletId}', '${billClosed}', 'Card', 20000, 'REF-API-CARD-CLOSED', '${cashier1Id}', now(), 'idem-seed-pay-closed');

    INSERT INTO "payment_reference_registry" ("tenant_id", "outlet_id", "payment_method", "normalized_reference", "first_bill_id", "current_payment_id", "status") VALUES
    ('${tenantId}', '${outletId}', 'Card', 'REF-API-CARD-CLOSED', '${billClosed}', '${paymentClosed}', 'Active');

    -- Replacement order for extReceiptReplaced
    INSERT INTO "orders" ("id", "tenant_id", "outlet_id", "context_id", "status", "subtotal_paise", "total_paise", "tracking_token") VALUES
    ('${orderReplaced}', '${tenantId}', '${outletId}', '${contextId}', 'AwaitingStaffAcceptance', 5000, 5000, 'trk-api-rec-replaced');

    -- External Money Receipts
    INSERT INTO "external_money_receipts" ("id", "tenant_id", "outlet_id", "payment_method", "amount_paise", "reference_id", "reported_by_staff_id", "status", "resolution_kind", "resolved_by_staff_id", "resolved_at", "created_at") VALUES
    ('${extReceipt1}', '${tenantId}', '${outletId}', 'UPI', 15000, 'EXT-API-001', '${cashier1Id}', 'Unresolved', null, null, null, now()),
    ('${extReceiptReplaced}', '${tenantId}', '${outletId}', 'UPI', 10000, 'EXT-API-REPLACED', '${cashier1Id}', 'Resolved', 'OrderReplacement', '${cashier1Id}', now(), now());

    -- External receipt resolution event for extReceiptReplaced
    INSERT INTO "external_receipt_resolution_events" ("id", "tenant_id", "outlet_id", "external_receipt_id", "resolution_kind", "refund_record_id", "replacement_order_id", "resolved_by_staff_id", "idempotency_key", "created_at") VALUES
    (gen_random_uuid(), '${tenantId}', '${outletId}', '${extReceiptReplaced}', 'OrderReplacement', null, '${orderReplaced}', '${cashier1Id}', 'idem-api-rec-replaced', now());
  `);

  const drizzleDb = drizzle(db);

  const cashier1Principal = {
    userId: cashier1Id,
    tenantId,
    role: 'Cashier',
    name: 'Cashier One',
    email: 'cashier1@corrections.com',
    sessionId: cashier1SessionId,
  };

  const cashier2Principal = {
    userId: cashier2Id,
    tenantId,
    role: 'Cashier',
    name: 'Cashier Two',
    email: 'cashier2@corrections.com',
    sessionId: cashier2SessionId,
  };

  const managerPrincipal = {
    userId: managerId,
    tenantId,
    role: 'Manager',
    name: 'Manager User',
    email: 'manager@corrections.com',
    sessionId: managerSessionId,
  };

  const waiterPrincipal = {
    userId: waiterId,
    tenantId,
    role: 'Waiter',
    name: 'Waiter User',
    email: 'waiter@corrections.com',
    sessionId: waiterSessionId,
  };

  return {
    rawDb: db,
    drizzleDb,
    tenantId,
    outletId,
    cashier1Id,
    cashier2Id,
    managerId,
    waiterId,
    cashier1Principal,
    cashier2Principal,
    managerPrincipal,
    waiterPrincipal,
    billOpen,
    billClosed,
    paymentCash,
    paymentCard,
    paymentClosed,
    extReceipt1,
    extReceiptReplaced,
  };
}

test('Phase 2E.4A-1 Fastify Staff Financial Corrections & Partial Refunds API Integration Suite', async (t) => {
  const fixture = await setupFinancialCorrectionsTestDb();

  const cashier1Server = await buildTestServer({
    databaseOptions: { db: fixture.drizzleDb },
    fastifyOptions: { logger: false },
    testStaffPrincipal: fixture.cashier1Principal,
  });

  const cashier2Server = await buildTestServer({
    databaseOptions: { db: fixture.drizzleDb },
    fastifyOptions: { logger: false },
    testStaffPrincipal: fixture.cashier2Principal,
  });

  const waiterServer = await buildTestServer({
    databaseOptions: { db: fixture.drizzleDb },
    fastifyOptions: { logger: false },
    testStaffPrincipal: fixture.waiterPrincipal,
  });

  t.after(async () => {
    await cashier1Server.close();
    await cashier2Server.close();
    await waiterServer.close();
  });

  // ─── 1. VOID PAYMENT API TESTS ─────────────────────────────────────────────

  await t.test('1.1 Void payment: missing Idempotency-Key returns 400', async () => {
    const res = await cashier1Server.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billOpen}/payments/${fixture.paymentCash}/void`,
      payload: {
        outlet_id: fixture.outletId,
        reason: 'Customer cancelled cash payment',
      },
    });
    assert.equal(res.statusCode, 400);
    const body = JSON.parse(res.body);
    assert.equal(body.error?.code || body.code, 'missing_idempotency_key');
  });

  await t.test('1.2 Void payment: missing reason returns 400', async () => {
    const res = await cashier1Server.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billOpen}/payments/${fixture.paymentCash}/void`,
      headers: { 'idempotency-key': 'idem-void-fail-missing-reason' },
      payload: {
        outlet_id: fixture.outletId,
        reason: '   ',
      },
    });
    assert.equal(res.statusCode, 400);
    const body = JSON.parse(res.body);
    assert.equal(body.error?.code || body.code, 'missing_void_reason');
  });

  await t.test('1.3 Void payment: non-creator staff rejected with 403 (attribution mismatch)', async () => {
    const res = await waiterServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billOpen}/payments/${fixture.paymentCash}/void`,
      headers: { 'idempotency-key': 'idem-void-fail-unauth' },
      payload: {
        outlet_id: fixture.outletId,
        reason: 'Waiter attempting void',
      },
    });
    assert.equal(res.statusCode, 403);
    const body = JSON.parse(res.body);
    assert.equal(body.error?.code || body.code, 'cashier_void_attribution_mismatch');
  });

  await t.test('1.4 Void payment: peer cashier attempting void within 10m rejected with 403 (Case C)', async () => {
    const res = await cashier2Server.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billOpen}/payments/${fixture.paymentCash}/void`,
      headers: { 'idempotency-key': 'idem-void-fail-peer-cashier' },
      payload: {
        outlet_id: fixture.outletId,
        reason: 'Peer cashier attempting void',
      },
    });
    assert.equal(res.statusCode, 403);
    const body = JSON.parse(res.body);
    assert.equal(body.error?.code || body.code, 'cashier_void_attribution_mismatch');
  });

  await t.test('1.5 Void payment: original cashier voids Cash payment within 10m returns 200 (Case A)', async () => {
    const res = await cashier1Server.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billOpen}/payments/${fixture.paymentCash}/void`,
      headers: { 'idempotency-key': 'idem-void-cash-success' },
      payload: {
        outlet_id: fixture.outletId,
        reason: 'Customer changed mind immediately',
      },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.ok(body.void_event);
    assert.equal(body.void_event.payment_id, fixture.paymentCash);
    assert.equal(body.void_event.voided_by_staff_id, fixture.cashier1Id);
    assert.equal(body.void_event.requires_approval, false);
    assert.ok(body.bill_summary);
    assert.equal(body.bill_summary.net_valid_paise, 10000, 'Net valid is 10000 paise (Card payment remains)');
  });

  await t.test('1.6 Void payment: idempotent replay returns identical 200 response', async () => {
    const res = await cashier1Server.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billOpen}/payments/${fixture.paymentCash}/void`,
      headers: { 'idempotency-key': 'idem-void-cash-success' },
      payload: {
        outlet_id: fixture.outletId,
        reason: 'Customer changed mind immediately',
      },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.void_event.payment_id, fixture.paymentCash);
  });

  await t.test('1.7 Void payment: conflicting payload with same idempotency key returns 409', async () => {
    const res = await cashier1Server.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billOpen}/payments/${fixture.paymentCard}/void`,
      headers: { 'idempotency-key': 'idem-void-cash-success' },
      payload: {
        outlet_id: fixture.outletId,
        reason: 'Different payload same key',
      },
    });
    assert.equal(res.statusCode, 409);
    const body = JSON.parse(res.body);
    assert.equal(body.error?.code || body.code, 'idempotency_conflict');
  });

  await t.test('1.8 Void payment: void against closed/settled bill returns 409 (Case E)', async () => {
    const res = await cashier1Server.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billClosed}/payments/${fixture.paymentClosed}/void`,
      headers: { 'idempotency-key': 'idem-void-closed-bill' },
      payload: {
        outlet_id: fixture.outletId,
        reason: 'Attempting void on closed bill',
      },
    });
    assert.equal(res.statusCode, 409);
    const body = JSON.parse(res.body);
    assert.equal(body.error?.code || body.code, 'bill_already_closed');
  });

  // ─── 2. RECORD REFUND API TESTS ────────────────────────────────────────────

  await t.test('2.1 Record refund: missing Idempotency-Key returns 400', async () => {
    const res = await cashier1Server.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billOpen}/payments/${fixture.paymentCard}/refund`,
      payload: {
        outlet_id: fixture.outletId,
        amount_paise: 2000,
        reason: 'Partial return of item',
      },
    });
    assert.equal(res.statusCode, 400);
    const body = JSON.parse(res.body);
    assert.equal(body.error?.code || body.code, 'missing_idempotency_key');
  });

  await t.test('2.2 Record refund: non-positive amount returns 400', async () => {
    const res = await cashier1Server.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billOpen}/payments/${fixture.paymentCard}/refund`,
      headers: { 'idempotency-key': 'idem-ref-invalid-amt' },
      payload: {
        outlet_id: fixture.outletId,
        amount_paise: -500,
        reason: 'Negative amount',
      },
    });
    assert.equal(res.statusCode, 400);
    const body = JSON.parse(res.body);
    assert.equal(body.error?.code || body.code, 'invalid_refund_amount');
  });

  await t.test('2.3 Record refund: waiter lacking pos.refund returns 403', async () => {
    const res = await waiterServer.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billOpen}/payments/${fixture.paymentCard}/refund`,
      headers: { 'idempotency-key': 'idem-ref-waiter-unauth' },
      payload: {
        outlet_id: fixture.outletId,
        amount_paise: 2000,
        reason: 'Unauthorized staff refund',
      },
    });
    assert.equal(res.statusCode, 403);
    const body = JSON.parse(res.body);
    assert.equal(body.error?.code || body.code, 'permission_denied');
  });

  await t.test('2.4 Record refund: refund on voided payment returns 409 (Option 4A)', async () => {
    const res = await cashier1Server.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billOpen}/payments/${fixture.paymentCash}/refund`,
      headers: { 'idempotency-key': 'idem-ref-voided-pay' },
      payload: {
        outlet_id: fixture.outletId,
        amount_paise: 1000,
        reason: 'Attempt refund on voided payment',
      },
    });
    assert.equal(res.statusCode, 409);
    const body = JSON.parse(res.body);
    assert.equal(body.error?.code || body.code, 'payment_is_voided');
  });

  await t.test('2.5 Record refund: successful partial refund of Card payment returns 200', async () => {
    const res = await cashier1Server.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billOpen}/payments/${fixture.paymentCard}/refund`,
      headers: { 'idempotency-key': 'idem-ref-card-part1' },
      payload: {
        outlet_id: fixture.outletId,
        amount_paise: 3000,
        reason: 'Customer returned side dish',
      },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.ok(body.refund);
    assert.equal(body.refund.amount_paise, 3000);
    assert.equal(body.refund.payment_id, fixture.paymentCard);
    assert.equal(body.bill_summary.total_refunds_paise, 3000);
    assert.equal(body.bill_summary.net_valid_paise, 7000);
  });

  await t.test('2.6 Record refund: idempotent replay returns identical 200 response', async () => {
    const res = await cashier1Server.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billOpen}/payments/${fixture.paymentCard}/refund`,
      headers: { 'idempotency-key': 'idem-ref-card-part1' },
      payload: {
        outlet_id: fixture.outletId,
        amount_paise: 3000,
        reason: 'Customer returned side dish',
      },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.refund.amount_paise, 3000);
  });

  await t.test('2.7 Record refund: refund exceeding remaining payment balance returns 409 (Option 3B)', async () => {
    // paymentCard was 10000 paise, 3000 was refunded, remaining is 7000 paise. Requesting 8000 paise.
    const res = await cashier1Server.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billOpen}/payments/${fixture.paymentCard}/refund`,
      headers: { 'idempotency-key': 'idem-ref-exceed-balance' },
      payload: {
        outlet_id: fixture.outletId,
        amount_paise: 8000,
        reason: 'Over-refunding',
      },
    });
    assert.equal(res.statusCode, 409);
    const body = JSON.parse(res.body);
    assert.equal(body.error?.code || body.code, 'refund_exceeds_payment_balance');
  });

  await t.test('2.8 Option 4A: voiding payment with active refunds returns 409', async () => {
    const res = await cashier1Server.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billOpen}/payments/${fixture.paymentCard}/void`,
      headers: { 'idempotency-key': 'idem-void-pay-with-refunds' },
      payload: {
        outlet_id: fixture.outletId,
        reason: 'Attempting void on refunded payment',
      },
    });
    assert.equal(res.statusCode, 409);
    const body = JSON.parse(res.body);
    assert.equal(body.error?.code || body.code, 'payment_has_refunds');
  });

  await t.test('2.9 Record refund: refund on closed/settled bill succeeds (customer money return)', async () => {
    const res = await cashier1Server.inject({
      method: 'POST',
      url: `/staff/v1/bills/${fixture.billClosed}/payments/${fixture.paymentClosed}/refund`,
      headers: { 'idempotency-key': 'idem-ref-closed-bill-success' },
      payload: {
        outlet_id: fixture.outletId,
        amount_paise: 5000,
        reason: 'Customer dispute after bill settled',
      },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.ok(body.refund);
    assert.equal(body.refund.amount_paise, 5000);
    assert.equal(body.refund.bill_id, fixture.billClosed);
  });

  // ─── 3. EXTERNAL RECEIPT REFUND API TESTS ──────────────────────────────────

  await t.test('3.1 External receipt refund: missing Idempotency-Key returns 400', async () => {
    const res = await cashier1Server.inject({
      method: 'POST',
      url: `/staff/v1/external-receipts/${fixture.extReceipt1}/refund`,
      payload: {
        outlet_id: fixture.outletId,
        amount_paise: 5000,
        reason: 'Partial refund of unallocated receipt',
      },
    });
    assert.equal(res.statusCode, 400);
    const body = JSON.parse(res.body);
    assert.equal(body.error?.code || body.code, 'missing_idempotency_key');
  });

  await t.test('3.2 External receipt refund: waiter lacking pos.refund returns 403', async () => {
    const res = await waiterServer.inject({
      method: 'POST',
      url: `/staff/v1/external-receipts/${fixture.extReceipt1}/refund`,
      headers: { 'idempotency-key': 'idem-ext-ref-waiter-unauth' },
      payload: {
        outlet_id: fixture.outletId,
        amount_paise: 5000,
        reason: 'Unauthorized staff refund',
      },
    });
    assert.equal(res.statusCode, 403);
    const body = JSON.parse(res.body);
    assert.equal(body.error?.code || body.code, 'permission_denied');
  });

  await t.test('3.3 External receipt refund: successful partial refund returns 200 (Path A)', async () => {
    // extReceipt1 is 15000 paise. Refund 6000 paise.
    const res = await cashier1Server.inject({
      method: 'POST',
      url: `/staff/v1/external-receipts/${fixture.extReceipt1}/refund`,
      headers: { 'idempotency-key': 'idem-ext-ref-part1' },
      payload: {
        outlet_id: fixture.outletId,
        amount_paise: 6000,
        reason: 'Customer cancelled table before seating',
      },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.ok(body.refund);
    assert.equal(body.refund.amount_paise, 6000);
    assert.equal(body.total_refunded_paise, 6000);
    assert.equal(body.remaining_balance_paise, 9000);
    assert.equal(body.receipt_status, 'Unresolved');
  });

  await t.test('3.4 External receipt refund: idempotent replay returns identical 200 response', async () => {
    const res = await cashier1Server.inject({
      method: 'POST',
      url: `/staff/v1/external-receipts/${fixture.extReceipt1}/refund`,
      headers: { 'idempotency-key': 'idem-ext-ref-part1' },
      payload: {
        outlet_id: fixture.outletId,
        amount_paise: 6000,
        reason: 'Customer cancelled table before seating',
      },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.refund.amount_paise, 6000);
  });

  await t.test('3.5 External receipt refund: refund exceeding remaining balance returns 409', async () => {
    // Remaining balance is 9000 paise. Requesting 10000 paise.
    const res = await cashier1Server.inject({
      method: 'POST',
      url: `/staff/v1/external-receipts/${fixture.extReceipt1}/refund`,
      headers: { 'idempotency-key': 'idem-ext-ref-exceed' },
      payload: {
        outlet_id: fixture.outletId,
        amount_paise: 10000,
        reason: 'Exceeding receipt balance',
      },
    });
    assert.equal(res.statusCode, 409);
    const body = JSON.parse(res.body);
    assert.equal(body.error?.code || body.code, 'refund_exceeds_receipt_balance');
  });

  await t.test('3.6 External receipt refund: completing balance transitions status to Resolved', async () => {
    // Remaining balance is 9000 paise. Refund remaining 9000 paise.
    const res = await cashier1Server.inject({
      method: 'POST',
      url: `/staff/v1/external-receipts/${fixture.extReceipt1}/refund`,
      headers: { 'idempotency-key': 'idem-ext-ref-part2' },
      payload: {
        outlet_id: fixture.outletId,
        amount_paise: 9000,
        reason: 'Full balance refund completion',
      },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.refund.amount_paise, 9000);
    assert.equal(body.total_refunded_paise, 15000);
    assert.equal(body.remaining_balance_paise, 0);
    assert.equal(body.receipt_status, 'Resolved');
  });

  await t.test('3.7 External receipt refund: Policy A.1 strict mutual exclusivity: receipt with OrderReplacement returns 409', async () => {
    const res = await cashier1Server.inject({
      method: 'POST',
      url: `/staff/v1/external-receipts/${fixture.extReceiptReplaced}/refund`,
      headers: { 'idempotency-key': 'idem-ext-ref-replaced-reject' },
      payload: {
        outlet_id: fixture.outletId,
        amount_paise: 2000,
        reason: 'Attempt refund on replacement receipt',
      },
    });
    assert.equal(res.statusCode, 409);
    const body = JSON.parse(res.body);
    assert.equal(body.error?.code || body.code, 'receipt_already_resolved_by_replacement_order');
  });
});
