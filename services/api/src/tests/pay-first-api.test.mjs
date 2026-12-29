import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { buildTestServer } from './test-server.ts';

function computeWebhookSignature(payload, secret = 'dev_payment_webhook_secret_key') {
  const str = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return crypto.createHmac('sha256', secret).update(str).digest('hex');
}

// Helper to create and migrate in-memory PGlite database up to migration 0017
async function setupPayFirstTestDb() {
  const db = new PGlite();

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
  const managerId = '60200000-0000-0000-0000-000000000001';
  const managerSessionId = '60300000-0000-0000-0000-000000000001';
  const roleManager = '60400000-0000-0000-0000-000000000001';
  const contextId = '60500000-0000-0000-0000-000000000001';

  // Seed Tenant & Outlet
  await db.query(`
    INSERT INTO "tenants" ("id", "name", "slug", "status")
    VALUES ('${tenantId}', 'PayFirst Tenant', 'pay-first-tenant', 'Active');
  `);
  await db.query(`
    INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone", "currency", "tax_enabled", "is_active")
    VALUES ('${outletId}', '${tenantId}', 'PayFirst Outlet A', 'Asia/Kolkata', 'INR', false, true);
  `);
  await db.query(`
    INSERT INTO "service_contexts" ("id", "tenant_id", "outlet_id", "label", "context_type", "uses_table_session", "context_generation", "is_active")
    VALUES ('${contextId}', '${tenantId}', '${outletId}', 'Table 10', 'DineInTable', true, 1, true);
  `);

  // Seed Menu
  const categoryId = '60600000-0000-0000-0000-000000000001';
  const item1Id = '60700000-0000-0000-0000-000000000001';
  const item2Id = '60700000-0000-0000-0000-000000000002';

  await db.query(`
    INSERT INTO "menu_categories" ("id", "tenant_id", "name", "display_order", "is_active")
    VALUES ('${categoryId}', '${tenantId}', 'Main Course', 1, true);
  `);
  await db.query(`
    INSERT INTO "menu_items" ("id", "tenant_id", "category_id", "name", "master_price_paise", "is_active")
    VALUES 
      ('${item1Id}', '${tenantId}', '${categoryId}', 'Veg Biryani', 25000, true),
      ('${item2Id}', '${tenantId}', '${categoryId}', 'Paneer Tikka', 20000, true);
  `);

  // Seed Manager Staff & Permissions
  await db.query(`
    INSERT INTO "staff_users" ("id", "tenant_id", "email", "name", "role", "is_active", "supabase_user_id", "is_email_verified", "requires_verification")
    VALUES ('${managerId}', '${tenantId}', 'manager@payfirst.com', 'Manager Boss', 'Manager', true, '${managerId}', true, false);
  `);
  await db.query(`
    INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id")
    VALUES ('${tenantId}', '${managerId}', '${outletId}');
  `);
  await db.query(`
    INSERT INTO "staff_sessions" ("id", "tenant_id", "staff_user_id", "provider_session_id", "last_activity_at", "absolute_expires_at", "revoked_at")
    VALUES ('${managerSessionId}', '${tenantId}', '${managerId}', 'ps-manager', now(), now() + interval '12 hours', null);
  `);
  await db.query(`
    INSERT INTO "role_templates" ("id", "tenant_id", "role_name", "role_type", "is_enabled")
    VALUES ('${roleManager}', '${tenantId}', 'Store Manager', 'operational', true);
  `);
  await db.query(`
    INSERT INTO "role_permissions" ("tenant_id", "role_template_id", "permission_id")
    VALUES 
      ('${tenantId}', '${roleManager}', 'orders.create'),
      ('${tenantId}', '${roleManager}', 'orders.accept'),
      ('${tenantId}', '${roleManager}', 'orders.cancel'),
      ('${tenantId}', '${roleManager}', 'pos.collect_payment'),
      ('${tenantId}', '${roleManager}', 'pos.refund');
  `);
  await db.query(`
    INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status")
    VALUES ('${tenantId}', '${managerId}', '${roleManager}', '${outletId}', 'active');
  `);

  const drizzleDb = drizzle(db);

  const managerPrincipal = {
    userId: managerId,
    tenantId,
    role: 'Manager',
    name: 'Manager Boss',
    email: 'manager@payfirst.com',
    supabaseUserId: managerId,
    sessionId: managerSessionId,
  };

  return {
    rawDb: db,
    drizzleDb,
    tenantId,
    outletId,
    contextId,
    managerId,
    item1Id,
    item2Id,
    managerPrincipal,
  };
}

test('Phase 2E.4B Fastify Customer Pay-First & Staff Manager Resolution API Suite', async (t) => {
  const fixtures = await setupPayFirstTestDb();
  const { drizzleDb, tenantId, outletId, contextId, item1Id, item2Id, managerPrincipal } = fixtures;

  // Build Fastify Server with Manager Principal hook
  const server = await buildTestServer({
    databaseOptions: { db: drizzleDb },
    fastifyOptions: { logger: false },
    testStaffPrincipal: managerPrincipal,
    rateLimitConfig: {
      payFirstOrder: { max: 100, timeWindow: 60_000 },
      global: { max: 500, timeWindow: 60_000 },
    },
  });

  t.after(async () => {
    await server.close();
  });

  let createdOrderId;
  let createdTrackingToken;
  let providerIntentId;

  // 1. POST /customer/v1/orders/pay-first without Idempotency-Key returns 400
  await t.test('1. POST /customer/v1/orders/pay-first without Idempotency-Key returns 400', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/customer/v1/orders/pay-first',
      payload: {
        tenant_id: tenantId,
        outlet_id: outletId,
        context_id: contextId,
        items: [{ item_id: item1Id, quantity: 2 }],
      },
    });

    assert.equal(res.statusCode, 400);
    const body = res.json();
    assert.equal(body.error?.code, 'idempotency_key_required');
  });

  // 2. POST /customer/v1/orders/pay-first with valid payload creates order in AwaitingPayment
  await t.test('2. POST /customer/v1/orders/pay-first with valid payload creates order in AwaitingPayment', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/customer/v1/orders/pay-first',
      headers: {
        'Idempotency-Key': 'IDEM-PF-ORDER-001',
      },
      payload: {
        tenant_id: tenantId,
        outlet_id: outletId,
        context_id: contextId,
        customer_notes: 'Spicy please',
        items: [
          { item_id: item1Id, quantity: 2 }, // 2 * 25000 = 50000
          { item_id: item2Id, quantity: 1 }, // 1 * 20000 = 20000 -> Total: 70000 paise (₹700)
        ],
      },
    });

    assert.equal(res.statusCode, 201);
    const body = res.json();
    assert.equal(body.order, undefined, 'Canonical PayFirstOrderResponse must be flat without { order } wrapper');
    assert.ok(body.id);
    assert.equal(body.tenant_id, tenantId);
    assert.equal(body.outlet_id, outletId);
    assert.equal(body.context_id, contextId);
    assert.equal(body.status, 'AwaitingPayment');
    assert.equal(body.subtotal_paise, 70000);
    assert.equal(body.tax_paise, 0);
    assert.equal(body.total_paise, 70000);
    assert.equal(body.currency, 'INR');
    assert.equal(body.needs_manager_resolution, false);
    assert.equal(body.hold_until, null);
    assert.ok(body.tracking_token);
    assert.ok(body.created_at);

    createdOrderId = body.id;
    createdTrackingToken = body.tracking_token;
  });

  // 3. POST /customer/v1/orders/pay-first idempotent replay returns identical cached order
  await t.test('3. POST /customer/v1/orders/pay-first idempotent replay returns identical cached order', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/customer/v1/orders/pay-first',
      headers: {
        'Idempotency-Key': 'IDEM-PF-ORDER-001',
      },
      payload: {
        tenant_id: tenantId,
        outlet_id: outletId,
        context_id: contextId,
        customer_notes: 'Spicy please',
        items: [
          { item_id: item1Id, quantity: 2 },
          { item_id: item2Id, quantity: 1 },
        ],
      },
    });

    assert.equal(res.statusCode, 201);
    const body = res.json();
    assert.equal(body.id, createdOrderId);
    assert.equal(body.total_paise, 70000);
  });

  // 4. POST /customer/v1/orders/:id/payment-intent generates UPI QR and starts Q-020 3-minute hold
  await t.test('4. POST /customer/v1/orders/:id/payment-intent generates UPI QR and starts Q-020 3-minute hold', async () => {
    // 4a. Reject unsupported payment_method with 400 invalid_payment_method
    const badMethodRes = await server.inject({
      method: 'POST',
      url: `/customer/v1/orders/${createdOrderId}/payment-intent`,
      headers: {
        'Idempotency-Key': 'IDEM-PI-BAD-METHOD',
        'x-tracking-token': createdTrackingToken,
      },
      payload: {
        tenant_id: tenantId,
        outlet_id: outletId,
        payment_method: 'Crypto',
      },
    });
    assert.equal(badMethodRes.statusCode, 400);
    assert.equal(badMethodRes.json().error?.code, 'invalid_payment_method');

    // 4b. Valid UPI payment intent returns canonical flat snake_case PaymentIntentResponse
    const res = await server.inject({
      method: 'POST',
      url: `/customer/v1/orders/${createdOrderId}/payment-intent`,
      headers: {
        'Idempotency-Key': 'IDEM-PI-001',
        'x-tracking-token': createdTrackingToken,
      },
      payload: {
        tenant_id: tenantId,
        outlet_id: outletId,
        payment_method: 'UPI',
        provider: 'mock_upi',
      },
    });

    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.ok(body.payment_intent_id);
    assert.equal(body.order_id, createdOrderId);
    assert.equal(body.payment_method, 'UPI');
    assert.equal(body.status, 'Created');
    assert.equal(body.amount_paise, 70000);
    assert.equal(body.amount_received_paise, 0);
    assert.ok(body.qr_data.startsWith('upi://pay?'));
    assert.ok(body.hold_until);
    assert.equal(body.hold_extension_count, 0);
    assert.ok(Number.isInteger(body.remaining_seconds) && body.remaining_seconds > 0 && body.remaining_seconds <= 180);
    assert.ok(body.created_at);

    providerIntentId = body.provider_intent_id;
  });

  // 5. POST /customer/v1/orders/:id/payment-intent idempotent retry returns cached intent
  await t.test('5. POST /customer/v1/orders/:id/payment-intent idempotent retry returns cached intent', async () => {
    const res = await server.inject({
      method: 'POST',
      url: `/customer/v1/orders/${createdOrderId}/payment-intent`,
      headers: {
        'Idempotency-Key': 'IDEM-PI-001',
        'x-tracking-token': createdTrackingToken,
      },
      payload: {
        tenant_id: tenantId,
        outlet_id: outletId,
        payment_method: 'UPI',
        provider: 'mock_upi',
      },
    });

    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.provider_intent_id, providerIntentId);
  });

  // 6. POST /customer/v1/orders/:id/processing-heartbeat enforces provider webhook authentication (DEF-2E.4B-02)
  await t.test('6. POST /customer/v1/orders/:id/processing-heartbeat rejects customer call with 403 and accepts authenticated provider webhook', async () => {
    const payload = {
      tenant_id: tenantId,
      outlet_id: outletId,
      provider_intent_id: providerIntentId,
    };

    // 6a: Unauthenticated customer call rejected with 403 customer_heartbeat_unauthorized
    const unauthRes = await server.inject({
      method: 'POST',
      url: `/customer/v1/orders/${createdOrderId}/processing-heartbeat`,
      headers: {
        'Idempotency-Key': 'IDEM-HB-UNAUTH',
      },
      payload,
    });
    assert.equal(unauthRes.statusCode, 403);
    assert.equal(unauthRes.json().error?.code, 'customer_heartbeat_unauthorized');

    // 6b: Authenticated provider webhook with valid signature succeeds and grants single 3-minute extension
    const authRes = await server.inject({
      method: 'POST',
      url: `/customer/v1/orders/${createdOrderId}/processing-heartbeat`,
      headers: {
        'Idempotency-Key': 'IDEM-HB-001',
        'x-provider-signature': computeWebhookSignature(payload),
      },
      payload,
    });

    assert.equal(authRes.statusCode, 200);
    const body = authRes.json();
    assert.equal(body.order_id, createdOrderId);
    assert.equal(body.extended, true);
    assert.equal(body.hold_extension_count, 1);
    assert.ok(body.hold_until);
  });

  // 7. Second heartbeat attempt does not extend hold further (Q-020 single extension invariant)
  await t.test('7. Second heartbeat attempt does not extend hold further (Q-020 single extension invariant)', async () => {
    const payload = {
      tenant_id: tenantId,
      outlet_id: outletId,
      provider_intent_id: providerIntentId,
    };
    const res = await server.inject({
      method: 'POST',
      url: `/customer/v1/orders/${createdOrderId}/processing-heartbeat`,
      headers: {
        'Idempotency-Key': 'IDEM-HB-002',
        'x-provider-signature': computeWebhookSignature(payload),
      },
      payload,
    });

    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.extended, false);
    assert.equal(body.hold_extension_count, 1);
  });

  // 8. GET /customer/v1/orders/:id/hold-status requires tracking_token (PO-DIR-2E.4B-REMEDIATION-01 §9)
  await t.test('8. GET /customer/v1/orders/:id/hold-status requires tracking_token and returns authoritative DB timer', async () => {
    // 8a: Missing tracking token rejected with 401 missing_tracking_token
    const noTokenRes = await server.inject({
      method: 'GET',
      url: `/customer/v1/orders/${createdOrderId}/hold-status?tenant_id=${tenantId}&outlet_id=${outletId}`,
    });
    assert.equal(noTokenRes.statusCode, 401);
    assert.equal(noTokenRes.json().error?.code, 'missing_tracking_token');

    // 8b: Invalid tracking token rejected with 401 invalid_tracking_token
    const badTokenRes = await server.inject({
      method: 'GET',
      url: `/customer/v1/orders/${createdOrderId}/hold-status?tenant_id=${tenantId}&outlet_id=${outletId}`,
      headers: {
        'x-tracking-token': 'wrong-token-abc',
      },
    });
    assert.equal(badTokenRes.statusCode, 401);
    assert.equal(badTokenRes.json().error?.code, 'invalid_tracking_token');

    // 8c: Valid tracking token returns 200 with accurate remaining timer
    const validRes = await server.inject({
      method: 'GET',
      url: `/customer/v1/orders/${createdOrderId}/hold-status?tenant_id=${tenantId}&outlet_id=${outletId}`,
      headers: {
        'x-tracking-token': createdTrackingToken,
      },
    });

    assert.equal(validRes.statusCode, 200);
    const body = validRes.json();
    assert.equal(body.order_id, createdOrderId);
    assert.equal(body.status, 'AwaitingPayment');
    assert.equal(body.total_paise, 70000);
    assert.equal(body.total_received_paise, 0);
    assert.equal(body.remaining_balance_paise, 70000);
    assert.ok(body.hold_until);
    assert.equal(body.hold_extension_count, 1);
    assert.equal(body.needs_manager_resolution, false);
    assert.equal(body.is_hold_active, true);
    assert.equal(body.is_expired, false);
    assert.ok(body.remaining_seconds > 0);

    // 8d: Security: Passing tracking_token in query parameter is rejected with 400 url_token_transport_prohibited
    const queryTokenRes = await server.inject({
      method: 'GET',
      url: `/customer/v1/orders/${createdOrderId}/hold-status?tenant_id=${tenantId}&outlet_id=${outletId}&tracking_token=${createdTrackingToken}`,
    });
    assert.equal(queryTokenRes.statusCode, 400);
    assert.equal(queryTokenRes.json().error?.code, 'url_token_transport_prohibited');
  });

  // 9. POST /customer/v1/payments/callback enforces HMAC authentication (DEF-2E.4B-04) & records partial payment
  await t.test('9. POST /customer/v1/payments/callback enforces HMAC authentication and records partial payment', async () => {
    const payload = {
      tenant_id: tenantId,
      outlet_id: outletId,
      order_id: createdOrderId,
      provider_intent_id: providerIntentId,
      provider_capture_id: 'CAP-400',
      provider_reference: 'UPI-UTR-400',
      amount_paise: 40000, // ₹400
      payment_method: 'UPI',
    };

    // 9a: Missing signature rejected with 401 unauthorized_webhook_signature
    const noSigRes = await server.inject({
      method: 'POST',
      url: '/customer/v1/payments/callback',
      headers: {
        'Idempotency-Key': 'IDEM-CB-PARTIAL-001',
      },
      payload,
    });
    assert.equal(noSigRes.statusCode, 401);
    assert.equal(noSigRes.json().error?.code, 'unauthorized_webhook_signature');

    // 9b: Invalid signature rejected with 401 unauthorized_webhook_signature
    const badSigRes = await server.inject({
      method: 'POST',
      url: '/customer/v1/payments/callback',
      headers: {
        'Idempotency-Key': 'IDEM-CB-PARTIAL-001',
        'x-provider-signature': '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      },
      payload,
    });
    assert.equal(badSigRes.statusCode, 401);
    assert.equal(badSigRes.json().error?.code, 'unauthorized_webhook_signature');

    // 9c: Valid signature accepted (200 PartiallyFunded)
    const validRes = await server.inject({
      method: 'POST',
      url: '/customer/v1/payments/callback',
      headers: {
        'Idempotency-Key': 'IDEM-CB-PARTIAL-001',
        'x-provider-signature': computeWebhookSignature(payload),
      },
      payload,
    });

    assert.equal(validRes.statusCode, 200);
    const body = validRes.json();
    assert.equal(body.outcome, 'partially_funded');
    assert.equal(body.status, 'AwaitingPayment');
    assert.equal(body.totalReceivedPaise, 40000);
    assert.equal(body.payablePaise, 70000);
  });

  // 10. POST /customer/v1/payments/callback with completing payment (₹300) achieves N = T and triggers Q-090 release
  await t.test('10. POST /customer/v1/payments/callback with completing payment achieves N = T and triggers Q-090 release', async () => {
    const payload = {
      tenant_id: tenantId,
      outlet_id: outletId,
      order_id: createdOrderId,
      provider_intent_id: providerIntentId,
      provider_capture_id: 'CAP-300',
      provider_reference: 'UPI-UTR-300',
      amount_paise: 30000, // ₹300 -> Total now 70000 (N = T)
      payment_method: 'UPI',
    };
    const res = await server.inject({
      method: 'POST',
      url: '/customer/v1/payments/callback',
      headers: {
        'Idempotency-Key': 'IDEM-CB-COMPLETE-001',
        'x-provider-signature': computeWebhookSignature(payload),
      },
      payload,
    });

    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.outcome, 'order_released');
    assert.equal(body.status, 'Released');
    assert.equal(body.totalReceivedPaise, 70000);
    assert.equal(body.payablePaise, 70000);
    assert.ok(body.releaseDetails);
    assert.equal(body.releaseDetails.status, 'Released');
    assert.ok(body.releaseDetails.dailyOrderNumber >= 1);
    assert.ok(body.releaseDetails.sessionId);
    assert.ok(body.releaseDetails.billId);
  });

  // 11. Late payment callback for already Released/Terminal order routes to external_money_receipts
  await t.test('11. Late payment callback for terminal order routes to external_money_receipts', async () => {
    // Cancel or expire a separate order
    const placeRes = await server.inject({
      method: 'POST',
      url: '/customer/v1/orders/pay-first',
      headers: { 'Idempotency-Key': 'IDEM-PF-EXPIRED-001' },
      payload: {
        tenant_id: tenantId,
        outlet_id: outletId,
        context_id: contextId,
        items: [{ item_id: item1Id, quantity: 1 }],
      },
    });
    const expOrderId = placeRes.json().id;

    // Manually mark expired in DB
    await fixtures.rawDb.query(`UPDATE "orders" SET "status" = 'Expired', "terminal_at" = now() WHERE "id" = '${expOrderId}';`);

    const payload = {
      tenant_id: tenantId,
      outlet_id: outletId,
      order_id: expOrderId,
      provider_intent_id: 'PI-LATE',
      provider_capture_id: 'CAP-LATE-100',
      provider_reference: 'UPI-LATE-100',
      amount_paise: 25000,
      payment_method: 'UPI',
    };
    const lateRes = await server.inject({
      method: 'POST',
      url: '/customer/v1/payments/callback',
      headers: {
        'Idempotency-Key': 'IDEM-LATE-CB-001',
        'x-provider-signature': computeWebhookSignature(payload),
      },
      payload,
    });

    assert.equal(lateRes.statusCode, 200);
    const body = lateRes.json();
    assert.equal(body.outcome, 'routed_to_external_receipt');
    assert.ok(body.externalReceiptId);
    assert.equal(body.status, 'Expired');
  });

  // ── Q-021 POS Manager Resolution Tests ────────────────────────────────────

  let mgrOrderId;

  // Setup order in manager resolution state (partially paid, needs_manager_resolution = TRUE)
  await t.test('Setup: Create order in manager resolution state', async () => {
    const placeRes = await server.inject({
      method: 'POST',
      url: '/customer/v1/orders/pay-first',
      headers: { 'Idempotency-Key': 'IDEM-MGR-SETUP-001' },
      payload: {
        tenant_id: tenantId,
        outlet_id: outletId,
        context_id: contextId,
        items: [{ item_id: item1Id, quantity: 2 }], // 50000 paise (₹500)
      },
    });
    mgrOrderId = placeRes.json().id;

    // Simulate partial capture of ₹200
    const cbPayload = {
      tenant_id: tenantId,
      outlet_id: outletId,
      order_id: mgrOrderId,
      provider_intent_id: 'PI-MGR-001',
      provider_capture_id: 'CAP-MGR-200',
      amount_paise: 20000,
      payment_method: 'UPI',
    };
    await server.inject({
      method: 'POST',
      url: '/customer/v1/payments/callback',
      headers: {
        'Idempotency-Key': 'IDEM-MGR-CB-001',
        'x-provider-signature': computeWebhookSignature(cbPayload),
      },
      payload: cbPayload,
    });

    // Escalate to manager resolution
    await fixtures.rawDb.query(`UPDATE "orders" SET "needs_manager_resolution" = TRUE WHERE "id" = '${mgrOrderId}';`);
  });

  // 12. GET /staff/v1/manager/inbox/partial-payments lists orders requiring manager resolution
  await t.test('12. GET /staff/v1/manager/inbox/partial-payments lists orders requiring manager resolution', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/staff/v1/manager/inbox/partial-payments?outlet_id=${outletId}`,
    });

    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.ok(Array.isArray(body));
    const found = body.find((o) => o.orderId === mgrOrderId);
    assert.ok(found);
    assert.equal(found.totalPayablePaise, 50000);
    assert.equal(found.totalReceivedPaise, 20000);
    assert.equal(found.remainingBalancePaise, 30000);
    assert.equal(found.needsManagerResolution, true);
  });

  // 13. GET /staff/v1/manager/inbox/partial-payments/:orderId returns details and captures
  await t.test('13. GET /staff/v1/manager/inbox/partial-payments/:orderId returns details and captures', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/staff/v1/manager/inbox/partial-payments/${mgrOrderId}?outlet_id=${outletId}`,
    });

    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.order.orderId, mgrOrderId);
    assert.ok(Array.isArray(body.captures));
    assert.equal(body.captures.length, 1);
    assert.equal(body.captures[0].amount_paise, 20000);
  });

  // 14. POST /staff/v1/manager/orders/:orderId/collect-balance (Action 1) collects balance & releases
  await t.test('14. Action 1: Collect remaining balance releases order into kitchen', async () => {
    const res = await server.inject({
      method: 'POST',
      url: `/staff/v1/manager/orders/${mgrOrderId}/collect-balance`,
      headers: {
        'Idempotency-Key': 'IDEM-MGR-ACT1-001',
      },
      payload: {
        outlet_id: outletId,
        payment_method: 'Cash',
      },
    });

    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.action, 'CollectRemainingBalance');
    assert.equal(body.collectedPaise, 30000); // ₹300 collected
    assert.equal(body.totalPaidPaise, 50000);
    assert.equal(body.releaseDetails.status, 'Released');
    assert.ok(body.releaseDetails.billId);
  });

  // 15. POST /staff/v1/manager/orders/:orderId/refund-partial (Action 2) disburses full refund and cancels order
  await t.test('15. Action 2: Refund received amount executes into order_payment_refunds and cancels order', async () => {
    // Setup second manager order with ₹150 partial payment
    const placeRes = await server.inject({
      method: 'POST',
      url: '/customer/v1/orders/pay-first',
      headers: { 'Idempotency-Key': 'IDEM-MGR2-001' },
      payload: {
        tenant_id: tenantId,
        outlet_id: outletId,
        context_id: contextId,
        items: [{ item_id: item2Id, quantity: 1 }], // 20000 paise
      },
    });
    const order2Id = placeRes.json().id;

    const cb2Payload = {
      tenant_id: tenantId,
      outlet_id: outletId,
      order_id: order2Id,
      provider_intent_id: 'PI-MGR2',
      provider_capture_id: 'CAP-MGR2',
      amount_paise: 15000,
      payment_method: 'UPI',
    };
    await server.inject({
      method: 'POST',
      url: '/customer/v1/payments/callback',
      headers: {
        'Idempotency-Key': 'IDEM-MGR2-CB-001',
        'x-provider-signature': computeWebhookSignature(cb2Payload),
      },
      payload: cb2Payload,
    });

    await fixtures.rawDb.query(`UPDATE "orders" SET "needs_manager_resolution" = TRUE WHERE "id" = '${order2Id}';`);

    const refundRes = await server.inject({
      method: 'POST',
      url: `/staff/v1/manager/orders/${order2Id}/refund-partial`,
      headers: { 'Idempotency-Key': 'IDEM-MGR2-REFUND-001' },
      payload: {
        outlet_id: outletId,
        reason: 'Customer walked away before completing payment',
      },
    });

    assert.equal(refundRes.statusCode, 200);
    const body = refundRes.json();
    assert.equal(body.action, 'RefundInitiated');
    assert.equal(body.status, 'AwaitingPayment');
    assert.equal(body.needsManagerResolution, true);
    assert.equal(body.refundedPaise, 15000);
    assert.ok(Array.isArray(body.refunds));
    assert.equal(body.refunds.length, 1);
    assert.equal(body.refunds[0].status, 'Pending');
    const providerRefundId = body.refunds[0].providerRefundId;

    // Verify DB ledger order_payment_refunds is in Pending status
    const dbRefRes = await fixtures.rawDb.query(`
      SELECT "id", "amount_paise", "status" FROM "order_payment_refunds" WHERE "order_id" = '${order2Id}';
    `);
    assert.equal(dbRefRes.rows.length, 1);
    assert.equal(dbRefRes.rows[0].status, 'Pending');
    assert.equal(dbRefRes.rows[0].amount_paise, 15000);

    // Duplicate refund request while Pending must be rejected with 409 duplicate_refund_in_flight
    const dupRefundRes = await server.inject({
      method: 'POST',
      url: `/staff/v1/manager/orders/${order2Id}/refund-partial`,
      headers: { 'Idempotency-Key': 'IDEM-MGR2-REFUND-002' },
      payload: {
        outlet_id: outletId,
        reason: 'Duplicate refund attempt',
      },
    });
    assert.equal(dupRefundRes.statusCode, 409);
    assert.equal(dupRefundRes.json().error?.code, 'duplicate_refund_in_flight');

    // Asynchronous provider refund webhook confirms the refund
    const refundCbPayload = {
      tenant_id: tenantId,
      outlet_id: outletId,
      order_id: order2Id,
      provider_refund_id: providerRefundId,
      status: 'Confirmed',
    };
    const refundCbRes = await server.inject({
      method: 'POST',
      url: '/customer/v1/payments/refund-callback',
      headers: {
        'x-provider-signature': computeWebhookSignature(refundCbPayload),
      },
      payload: refundCbPayload,
    });
    assert.equal(refundCbRes.statusCode, 200);
    assert.equal(refundCbRes.json().outcome, 'refund_confirmed_order_cancelled');

    // Verify DB ledger is now Confirmed and order is Cancelled
    const dbRefConfRes = await fixtures.rawDb.query(`
      SELECT "id", "amount_paise", "status", "confirmed_at" FROM "order_payment_refunds" WHERE "order_id" = '${order2Id}';
    `);
    assert.equal(dbRefConfRes.rows[0].status, 'Confirmed');
    assert.ok(dbRefConfRes.rows[0].confirmed_at);

    const order2DbRes = await fixtures.rawDb.query(`
      SELECT "status", "needs_manager_resolution" FROM "orders" WHERE "id" = '${order2Id}';
    `);
    assert.equal(order2DbRes.rows[0].status, 'Cancelled');
    assert.equal(order2DbRes.rows[0].needs_manager_resolution, false);
  });

  // 16. POST /staff/v1/manager/orders/:orderId/route-external-receipt (Action 3) routes funds to unallocated external receipt
  await t.test('16. Action 3: Route received funds to external receipt allocates in order_capture_external_receipt_allocations and cancels order', async () => {
    const placeRes = await server.inject({
      method: 'POST',
      url: '/customer/v1/orders/pay-first',
      headers: { 'Idempotency-Key': 'IDEM-MGR3-001' },
      payload: {
        tenant_id: tenantId,
        outlet_id: outletId,
        context_id: contextId,
        items: [{ item_id: item1Id, quantity: 1 }], // 25000 paise
      },
    });
    const order3Id = placeRes.json().id;

    const cb3Payload = {
      tenant_id: tenantId,
      outlet_id: outletId,
      order_id: order3Id,
      provider_intent_id: 'PI-MGR3',
      provider_capture_id: 'CAP-MGR3',
      amount_paise: 10000,
      payment_method: 'UPI',
    };
    await server.inject({
      method: 'POST',
      url: '/customer/v1/payments/callback',
      headers: {
        'Idempotency-Key': 'IDEM-MGR3-CB-001',
        'x-provider-signature': computeWebhookSignature(cb3Payload),
      },
      payload: cb3Payload,
    });

    await fixtures.rawDb.query(`UPDATE "orders" SET "needs_manager_resolution" = TRUE WHERE "id" = '${order3Id}';`);

    const routeRes = await server.inject({
      method: 'POST',
      url: `/staff/v1/manager/orders/${order3Id}/route-external-receipt`,
      headers: { 'Idempotency-Key': 'IDEM-MGR3-ROUTE-001' },
      payload: {
        outlet_id: outletId,
        notes: 'Diner device battery died; customer money held in suspense',
      },
    });

    assert.equal(routeRes.statusCode, 200);
    const body = routeRes.json();
    assert.equal(body.action, 'RouteToExternalReceipt');
    assert.equal(body.status, 'Cancelled');
    assert.equal(body.routedPaise, 10000);
    assert.ok(body.externalReceiptId);
    assert.equal(body.allocationCount, 1);

    // Verify DB ledger order_capture_external_receipt_allocations
    const dbAllocRes = await fixtures.rawDb.query(`
      SELECT "id", "allocated_amount_paise", "external_receipt_id" 
      FROM "order_capture_external_receipt_allocations" 
      WHERE "order_id" = '${order3Id}';
    `);
    assert.equal(dbAllocRes.rows.length, 1);
    assert.equal(dbAllocRes.rows[0].allocated_amount_paise, 10000);
    assert.equal(dbAllocRes.rows[0].external_receipt_id, body.externalReceiptId);
  });

  // 17. DEF-2E.4B-05: Order-scoped idempotency detects payload tampering with 409
  await t.test('17. POST /customer/v1/orders/:id/payment-intent rejects differing payload on same idempotency key with 409', async () => {
    const placeRes = await server.inject({
      method: 'POST',
      url: '/customer/v1/orders/pay-first',
      headers: { 'Idempotency-Key': 'IDEM-PF-ORD-17' },
      payload: {
        tenant_id: tenantId,
        outlet_id: outletId,
        context_id: contextId,
        items: [{ item_id: item1Id, quantity: 1 }],
      },
    });
    const order17Body = placeRes.json();
    const order17Id = order17Body.id;
    const order17TrackingToken = order17Body.tracking_token;

    // First intent call
    const firstRes = await server.inject({
      method: 'POST',
      url: `/customer/v1/orders/${order17Id}/payment-intent`,
      headers: {
        'Idempotency-Key': 'IDEM-PI-TEST17',
        'x-tracking-token': order17TrackingToken,
      },
      payload: {
        tenant_id: tenantId,
        outlet_id: outletId,
        payment_method: 'UPI',
        provider: 'mock_upi',
      },
    });
    assert.equal(firstRes.statusCode, 200);

    // Second intent call with SAME key but differing payload (Card vs UPI)
    const conflictRes = await server.inject({
      method: 'POST',
      url: `/customer/v1/orders/${order17Id}/payment-intent`,
      headers: {
        'Idempotency-Key': 'IDEM-PI-TEST17',
        'x-tracking-token': order17TrackingToken,
      },
      payload: {
        tenant_id: tenantId,
        outlet_id: outletId,
        payment_method: 'Card',
        provider: 'mock_card',
      },
    });

    assert.equal(conflictRes.statusCode, 409);
    assert.equal(conflictRes.json().error?.code, 'idempotency_conflict');
  });

  // 18. Live Payment Provider Adapter inspection & missing credentials blocker (QA-2E.4B-REFUND-WEBHOOK-FINAL §1)
  await t.test('18. Payment Provider Adapter reports missing credentials blocker without simulating success', async () => {
    const { LivePaymentProviderAdapter } = await import('../infra/payment-provider/payment-provider-factory.ts');
    const liveAdapter = new LivePaymentProviderAdapter('razorpay');

    // In baseline development/test environment, credentials are not configured
    const missing = liveAdapter.getMissingCredentials();
    assert.ok(missing.includes('PAYMENT_GATEWAY_KEY_ID'));
    assert.ok(missing.includes('PAYMENT_GATEWAY_KEY_SECRET'));
    assert.equal(liveAdapter.isLiveConfigured(), false);

    const result = await liveAdapter.initiateRefund({
      tenantId,
      outletId,
      orderId: createdOrderId,
      captureId: 'cap_123',
      providerCaptureId: 'pay_123',
      amountPaise: 10000,
      currency: 'INR',
      reason: 'Missing credentials test',
      idempotencyKey: 'IDEM-TEST-18',
    });

    assert.equal(result.status, 'Pending');
    assert.ok(result.errorMessage?.includes('Missing required environment credentials'));
    assert.ok(result.providerRefundId.startsWith('rfnd_pending_'));
  });

  // 19. Provider refund failure callback preserves order in manager resolution (QA-2E.4B-REFUND-WEBHOOK-FINAL §1)
  await t.test('19. Provider refund failure callback updates status to Failed and preserves order in manager resolution', async () => {
    const placeRes = await server.inject({
      method: 'POST',
      url: '/customer/v1/orders/pay-first',
      headers: { 'Idempotency-Key': 'IDEM-FAIL-REF-001' },
      payload: {
        tenant_id: tenantId,
        outlet_id: outletId,
        context_id: contextId,
        items: [{ item_id: item2Id, quantity: 1 }],
      },
    });
    const failOrderId = placeRes.json().id;

    const cbPayload = {
      tenant_id: tenantId,
      outlet_id: outletId,
      order_id: failOrderId,
      provider_intent_id: 'PI-FAIL-REF',
      provider_capture_id: 'CAP-FAIL-REF-1',
      amount_paise: 10000,
      payment_method: 'UPI',
    };
    await server.inject({
      method: 'POST',
      url: '/customer/v1/payments/callback',
      headers: {
        'Idempotency-Key': 'IDEM-FAIL-CB-001',
        'x-provider-signature': computeWebhookSignature(cbPayload),
      },
      payload: cbPayload,
    });

    await fixtures.rawDb.query(`UPDATE "orders" SET "needs_manager_resolution" = TRUE WHERE "id" = '${failOrderId}';`);

    const refundInitRes = await server.inject({
      method: 'POST',
      url: `/staff/v1/manager/orders/${failOrderId}/refund-partial`,
      headers: { 'Idempotency-Key': 'IDEM-FAIL-REF-INIT' },
      payload: {
        outlet_id: outletId,
        reason: 'Customer requested refund',
      },
    });
    assert.equal(refundInitRes.statusCode, 200);
    const refundId = refundInitRes.json().refunds[0].providerRefundId;

    // Provider sends failure webhook
    const failCbPayload = {
      tenant_id: tenantId,
      outlet_id: outletId,
      order_id: failOrderId,
      provider_refund_id: refundId,
      status: 'Failed',
      error_message: 'Beneficiary bank declined refund credit',
    };
    const failCbRes = await server.inject({
      method: 'POST',
      url: '/customer/v1/payments/refund-callback',
      headers: {
        'x-provider-signature': computeWebhookSignature(failCbPayload),
      },
      payload: failCbPayload,
    });

    assert.equal(failCbRes.statusCode, 200);
    const cbBody = failCbRes.json();
    assert.equal(cbBody.outcome, 'refund_failed');
    assert.equal(cbBody.needsManagerResolution, true);
    assert.equal(cbBody.errorMessage, 'Beneficiary bank declined refund credit');

    // Verify DB: refund record is Failed, but order remains AwaitingPayment and needs_manager_resolution = TRUE
    const dbRefRes = await fixtures.rawDb.query(`
      SELECT "status", "failed_at", "error_message" FROM "order_payment_refunds" WHERE "provider_refund_id" = '${refundId}';
    `);
    assert.equal(dbRefRes.rows[0].status, 'Failed');
    assert.ok(dbRefRes.rows[0].failed_at);

    const dbOrdRes = await fixtures.rawDb.query(`
      SELECT "status", "needs_manager_resolution" FROM "orders" WHERE "id" = '${failOrderId}';
    `);
    assert.equal(dbOrdRes.rows[0].status, 'AwaitingPayment');
    assert.equal(dbOrdRes.rows[0].needs_manager_resolution, true);
  });

  // 20. Multi-capture refund progression (partial confirmation vs complete confirmation)
  await t.test('20. Multi-capture refund: order remains open until ALL captured funds are confirmed refunded', async () => {
    const placeRes = await server.inject({
      method: 'POST',
      url: '/customer/v1/orders/pay-first',
      headers: { 'Idempotency-Key': 'IDEM-MULTI-001' },
      payload: {
        tenant_id: tenantId,
        outlet_id: outletId,
        context_id: contextId,
        items: [{ item_id: item1Id, quantity: 2 }], // 50000 paise total
      },
    });
    const multiOrderId = placeRes.json().id;

    // Capture 1: ₹200
    const cb1 = {
      tenant_id: tenantId,
      outlet_id: outletId,
      order_id: multiOrderId,
      provider_intent_id: 'PI-MULTI-1',
      provider_capture_id: 'CAP-MULTI-1',
      amount_paise: 20000,
      payment_method: 'UPI',
    };
    await server.inject({
      method: 'POST',
      url: '/customer/v1/payments/callback',
      headers: {
        'Idempotency-Key': 'IDEM-MULTI-CB1',
        'x-provider-signature': computeWebhookSignature(cb1),
      },
      payload: cb1,
    });

    // Capture 2: ₹100
    const cb2 = {
      tenant_id: tenantId,
      outlet_id: outletId,
      order_id: multiOrderId,
      provider_intent_id: 'PI-MULTI-2',
      provider_capture_id: 'CAP-MULTI-2',
      amount_paise: 10000,
      payment_method: 'Card',
    };
    await server.inject({
      method: 'POST',
      url: '/customer/v1/payments/callback',
      headers: {
        'Idempotency-Key': 'IDEM-MULTI-CB2',
        'x-provider-signature': computeWebhookSignature(cb2),
      },
      payload: cb2,
    });

    await fixtures.rawDb.query(`UPDATE "orders" SET "needs_manager_resolution" = TRUE WHERE "id" = '${multiOrderId}';`);

    const initRes = await server.inject({
      method: 'POST',
      url: `/staff/v1/manager/orders/${multiOrderId}/refund-partial`,
      headers: { 'Idempotency-Key': 'IDEM-MULTI-REF-INIT' },
      payload: {
        outlet_id: outletId,
        reason: 'Multi capture refund test',
      },
    });
    assert.equal(initRes.statusCode, 200);
    const refunds = initRes.json().refunds;
    assert.equal(refunds.length, 2);
    const ref1 = refunds[0];
    const ref2 = refunds[1];

    // Confirm refund 1 only
    const conf1Res = await server.inject({
      method: 'POST',
      url: '/customer/v1/payments/refund-callback',
      headers: {
        'x-provider-signature': computeWebhookSignature({
          tenant_id: tenantId,
          outlet_id: outletId,
          order_id: multiOrderId,
          provider_refund_id: ref1.providerRefundId,
          status: 'Confirmed',
        }),
      },
      payload: {
        tenant_id: tenantId,
        outlet_id: outletId,
        order_id: multiOrderId,
        provider_refund_id: ref1.providerRefundId,
        status: 'Confirmed',
      },
    });
    assert.equal(conf1Res.statusCode, 200);
    assert.equal(conf1Res.json().outcome, 'partial_refund_confirmed');
    assert.equal(conf1Res.json().needsManagerResolution, true);

    // Verify order is still AwaitingPayment and needs resolution
    const ordCheck1 = await fixtures.rawDb.query(`SELECT "status", "needs_manager_resolution" FROM "orders" WHERE "id" = '${multiOrderId}';`);
    assert.equal(ordCheck1.rows[0].status, 'AwaitingPayment');
    assert.equal(ordCheck1.rows[0].needs_manager_resolution, true);

    // Confirm refund 2 (completes full refund)
    const conf2Res = await server.inject({
      method: 'POST',
      url: '/customer/v1/payments/refund-callback',
      headers: {
        'x-provider-signature': computeWebhookSignature({
          tenant_id: tenantId,
          outlet_id: outletId,
          order_id: multiOrderId,
          provider_refund_id: ref2.providerRefundId,
          status: 'Confirmed',
        }),
      },
      payload: {
        tenant_id: tenantId,
        outlet_id: outletId,
        order_id: multiOrderId,
        provider_refund_id: ref2.providerRefundId,
        status: 'Confirmed',
      },
    });
    assert.equal(conf2Res.statusCode, 200);
    assert.equal(conf2Res.json().outcome, 'refund_confirmed_order_cancelled');
    assert.equal(conf2Res.json().needsManagerResolution, false);

    // Verify order is now Cancelled
    const ordCheck2 = await fixtures.rawDb.query(`SELECT "status", "needs_manager_resolution" FROM "orders" WHERE "id" = '${multiOrderId}';`);
    assert.equal(ordCheck2.rows[0].status, 'Cancelled');
    assert.equal(ordCheck2.rows[0].needs_manager_resolution, false);
  });

  // 21. Production webhook secret configuration defense (QA-2E.4B-REFUND-WEBHOOK-FINAL §2)
  await t.test('21. Production webhook secret security: fails closed on missing or default secret in production', async () => {
    const originalEnv = process.env.NODE_ENV;
    const originalSecret = process.env.PAYMENT_WEBHOOK_SECRET;

    try {
      process.env.NODE_ENV = 'production';

      // 21a: Missing secret in production fails closed with 500
      delete process.env.PAYMENT_WEBHOOK_SECRET;
      const missingRes = await server.inject({
        method: 'POST',
        url: '/customer/v1/payments/callback',
        headers: {
          'Idempotency-Key': 'IDEM-PROD-TEST',
          'x-provider-signature': '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        },
        payload: {
          tenant_id: tenantId,
          outlet_id: outletId,
          order_id: createdOrderId,
          provider_intent_id: 'PI-PROD',
          provider_capture_id: 'CAP-PROD',
          amount_paise: 1000,
          payment_method: 'UPI',
        },
      });
      assert.equal(missingRes.statusCode, 500);
      assert.equal(missingRes.json().error?.code, 'webhook_secret_unconfigured');

      // 21b: Insecure development default secret in production fails closed with 500
      process.env.PAYMENT_WEBHOOK_SECRET = 'dev_payment_webhook_secret_key';
      const insecureRes = await server.inject({
        method: 'POST',
        url: '/customer/v1/payments/callback',
        headers: {
          'Idempotency-Key': 'IDEM-PROD-TEST2',
          'x-provider-signature': '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        },
        payload: {
          tenant_id: tenantId,
          outlet_id: outletId,
          order_id: createdOrderId,
          provider_intent_id: 'PI-PROD',
          provider_capture_id: 'CAP-PROD',
          amount_paise: 1000,
          payment_method: 'UPI',
        },
      });
      assert.equal(insecureRes.statusCode, 500);
      assert.equal(insecureRes.json().error?.code, 'webhook_secret_insecure');
    } finally {
      process.env.NODE_ENV = originalEnv;
      if (originalSecret !== undefined) {
        process.env.PAYMENT_WEBHOOK_SECRET = originalSecret;
      } else {
        delete process.env.PAYMENT_WEBHOOK_SECRET;
      }
    }
  });

  // 22. Raw body signature verification and tampering rejection (QA-2E.4B-REFUND-WEBHOOK-FINAL §2)
  await t.test('22. Raw body tampering rejected: modifying payload bytes invalidates HMAC signature', async () => {
    const rawPayload = JSON.stringify({
      tenant_id: tenantId,
      outlet_id: outletId,
      order_id: createdOrderId,
      provider_intent_id: 'PI-RAW-1',
      provider_capture_id: 'CAP-RAW-1',
      amount_paise: 10000,
      payment_method: 'UPI',
    });
    const validSig = computeWebhookSignature(rawPayload);

    // Tampered payload (changed amount from 10000 to 20000) using the original signature
    const tamperedPayload = JSON.stringify({
      tenant_id: tenantId,
      outlet_id: outletId,
      order_id: createdOrderId,
      provider_intent_id: 'PI-RAW-1',
      provider_capture_id: 'CAP-RAW-1',
      amount_paise: 20000, // tampered!
      payment_method: 'UPI',
    });

    const tamperedRes = await server.inject({
      method: 'POST',
      url: '/customer/v1/payments/callback',
      headers: {
        'content-type': 'application/json',
        'Idempotency-Key': 'IDEM-RAW-TAMPER',
        'x-provider-signature': validSig,
      },
      payload: tamperedPayload,
    });

    assert.equal(tamperedRes.statusCode, 401);
    assert.equal(tamperedRes.json().error?.code, 'unauthorized_webhook_signature');
  });

  // 23. Replay and duplicate webhook event protection on provider_capture_id (QA-2E.4B-REFUND-WEBHOOK-FINAL §2)
  await t.test('23. Replay attack prevention: duplicate provider_capture_id with different idempotency key returns replay without double counting', async () => {
    const placeRes = await server.inject({
      method: 'POST',
      url: '/customer/v1/orders/pay-first',
      headers: { 'Idempotency-Key': 'IDEM-REPLAY-001' },
      payload: {
        tenant_id: tenantId,
        outlet_id: outletId,
        context_id: contextId,
        items: [{ item_id: item1Id, quantity: 1 }],
      },
    });
    const repOrderId = placeRes.json().id;

    const cbPayload = {
      tenant_id: tenantId,
      outlet_id: outletId,
      order_id: repOrderId,
      provider_intent_id: 'PI-REPLAY',
      provider_capture_id: 'CAP-UNIQUE-REPLAY-999',
      amount_paise: 25000,
      payment_method: 'UPI',
    };

    // First arrival
    const firstArrivalRes = await server.inject({
      method: 'POST',
      url: '/customer/v1/payments/callback',
      headers: {
        'Idempotency-Key': 'IDEM-KEY-ORIGINAL',
        'x-provider-signature': computeWebhookSignature(cbPayload),
      },
      payload: cbPayload,
    });
    assert.equal(firstArrivalRes.statusCode, 200);

    // Replay arrival with a DIFFERENT Idempotency-Key header but SAME provider_capture_id
    const replayArrivalRes = await server.inject({
      method: 'POST',
      url: '/customer/v1/payments/callback',
      headers: {
        'Idempotency-Key': 'IDEM-KEY-DIFFERENT-REPLAY',
        'x-provider-signature': computeWebhookSignature(cbPayload),
      },
      payload: cbPayload,
    });

    assert.equal(replayArrivalRes.statusCode, 200);
    assert.equal(replayArrivalRes.json().isReplay, true);

    // Verify database: exactly 1 capture record exists, never 2
    const capCheck = await fixtures.rawDb.query(`
      SELECT count(*) AS total_count FROM "order_payment_captures" WHERE "provider_capture_id" = 'CAP-UNIQUE-REPLAY-999';
    `);
    assert.equal(Number(capCheck.rows[0].total_count), 1);
  });

  // 24. Replayed refund webhook callback returns idempotent outcome (QA-2E.4B-REFUND-WEBHOOK-FINAL §2)
  await t.test('24. Replayed refund callback returns idempotent outcome without re-executing', async () => {
    // Replay confirmed refund from test 15
    const dbRefRes = await fixtures.rawDb.query(`
      SELECT "provider_refund_id", "order_id" FROM "order_payment_refunds" WHERE "status" = 'Confirmed' LIMIT 1;
    `);
    const confRef = dbRefRes.rows[0];

    const replayPayload = {
      tenant_id: tenantId,
      outlet_id: outletId,
      order_id: confRef.order_id,
      provider_refund_id: confRef.provider_refund_id,
      status: 'Confirmed',
    };

    const replayRes = await server.inject({
      method: 'POST',
      url: '/customer/v1/payments/refund-callback',
      headers: {
        'x-provider-signature': computeWebhookSignature(replayPayload),
      },
      payload: replayPayload,
    });

    assert.equal(replayRes.statusCode, 200);
    const body = replayRes.json();
    assert.equal(body.outcome, 'refund_already_terminal');
    assert.equal(body.isReplay, true);
    assert.equal(body.status, 'Confirmed');
  });

  // 25. PO-DIR-CUSTOMER-PAYMENT-INTENT-SECURITY-FIX-01: payment-intent & hold-status security hardening
  await t.test('25. Payment-intent authorization, zero-mutation on 401, idempotency preservation, and hold-status hardening', async () => {
    const cryptoMod = await import('node:crypto');
    const sha256 = (s) => cryptoMod.createHash('sha256').update(s).digest('hex');

    // Create two guest sessions in Tenant A and one in Tenant B
    const guestTokenOwn = 'gst_pf_sec_own_001';
    const guestTokenOther = 'gst_pf_sec_other_002';
    const guestTokenTenantB = 'gst_pf_sec_tenant_b_003';
    const guestOwnId = cryptoMod.randomUUID();
    const guestOtherId = cryptoMod.randomUUID();
    const guestTenantBId = cryptoMod.randomUUID();
    const tenantBId = cryptoMod.randomUUID();
    const outletBId = cryptoMod.randomUUID();
    const contextBId = cryptoMod.randomUUID();

    await fixtures.rawDb.query(`
      INSERT INTO "tenants" ("id", "name", "slug", "status")
      VALUES ('${tenantBId}', 'PayFirst Tenant B', 'pf-tenant-b-${tenantBId.slice(0, 8)}', 'Active')
    `);
    await fixtures.rawDb.query(`
      INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone", "currency")
      VALUES ('${outletBId}', '${tenantBId}', 'PF Outlet B', 'Asia/Kolkata', 'INR')
    `);
    await fixtures.rawDb.query(`
      INSERT INTO "service_contexts" ("id", "tenant_id", "outlet_id", "label", "context_type", "uses_table_session", "is_active")
      VALUES ('${contextBId}', '${tenantBId}', '${outletBId}', 'Table PF-B1', 'DineIn', true, true)
    `);
    await fixtures.rawDb.query(`
      INSERT INTO "guest_sessions" ("id", "tenant_id", "outlet_id", "context_id", "token_hash", "context_generation", "expires_at", "created_at")
      VALUES
        ('${guestOwnId}', '${tenantId}', '${outletId}', '${contextId}', '${sha256(guestTokenOwn)}', 1, NOW() + INTERVAL '2 hours', NOW()),
        ('${guestOtherId}', '${tenantId}', '${outletId}', '${contextId}', '${sha256(guestTokenOther)}', 1, NOW() + INTERVAL '2 hours', NOW()),
        ('${guestTenantBId}', '${tenantBId}', '${outletBId}', '${contextBId}', '${sha256(guestTokenTenantB)}', 1, NOW() + INTERVAL '2 hours', NOW())
    `);

    // Order A bound to guestOwnId
    const placeResA = await server.inject({
      method: 'POST',
      url: '/customer/v1/orders/pay-first',
      headers: { 'Idempotency-Key': 'IDEM-PF-SEC-ORD-A' },
      payload: {
        tenant_id: tenantId,
        outlet_id: outletId,
        context_id: contextId,
        guest_session_id: guestOwnId,
        items: [{ item_id: item1Id, quantity: 1 }],
      },
    });
    assert.equal(placeResA.statusCode, 201);
    const ordA = placeResA.json();

    // 1. Missing credentials -> 401
    const noAuth = await server.inject({
      method: 'POST',
      url: `/customer/v1/orders/${ordA.id}/payment-intent`,
      headers: { 'Idempotency-Key': 'IDEM-PI-SEC-SHARED' },
      payload: { tenant_id: tenantId, outlet_id: outletId, payment_method: 'UPI' },
    });
    assert.equal(noAuth.statusCode, 401);

    // 3. Invalid tracking token -> 401
    const badTok = await server.inject({
      method: 'POST',
      url: `/customer/v1/orders/${ordA.id}/payment-intent`,
      headers: { 'Idempotency-Key': 'IDEM-PI-SEC-SHARED', 'x-tracking-token': 'wrong-token' },
      payload: { tenant_id: tenantId, outlet_id: outletId, payment_method: 'UPI' },
    });
    assert.equal(badTok.statusCode, 401);

    // 4. Ordinary order UUID supplied as x-tracking-token -> 401
    const uuidTok = await server.inject({
      method: 'POST',
      url: `/customer/v1/orders/${ordA.id}/payment-intent`,
      headers: { 'Idempotency-Key': 'IDEM-PI-SEC-SHARED', 'x-tracking-token': ordA.id },
      payload: { tenant_id: tenantId, outlet_id: outletId, payment_method: 'UPI' },
    });
    assert.equal(uuidTok.statusCode, 401);

    // 6. Ordinary order UUID supplied as Bearer credential -> 401
    const uuidBearer = await server.inject({
      method: 'POST',
      url: `/customer/v1/orders/${ordA.id}/payment-intent`,
      headers: { 'Idempotency-Key': 'IDEM-PI-SEC-SHARED', Authorization: `Bearer ${ordA.id}` },
      payload: { tenant_id: tenantId, outlet_id: outletId, payment_method: 'UPI' },
    });
    assert.equal(uuidBearer.statusCode, 401);

    // 8. Different guest-session cookie -> 401
    const otherCookie = await server.inject({
      method: 'POST',
      url: `/customer/v1/orders/${ordA.id}/payment-intent`,
      headers: { 'Idempotency-Key': 'IDEM-PI-SEC-SHARED', Cookie: `asso_guest_session=${guestTokenOther}` },
      payload: { tenant_id: tenantId, outlet_id: outletId, payment_method: 'UPI' },
    });
    assert.equal(otherCookie.statusCode, 401);

    // 9. Cross-tenant guest-session cookie -> 401/404
    const crossTenantCookie = await server.inject({
      method: 'POST',
      url: `/customer/v1/orders/${ordA.id}/payment-intent`,
      headers: { 'Idempotency-Key': 'IDEM-PI-SEC-SHARED', Cookie: `asso_guest_session=${guestTokenTenantB}` },
      payload: { tenant_id: tenantId, outlet_id: outletId, payment_method: 'UPI' },
    });
    assert.ok(crossTenantCookie.statusCode === 401 || crossTenantCookie.statusCode === 404);

    // 10. Invalid explicit tracking token + valid guest cookie fails closed -> 401
    const mixedFailClosed = await server.inject({
      method: 'POST',
      url: `/customer/v1/orders/${ordA.id}/payment-intent`,
      headers: {
        'Idempotency-Key': 'IDEM-PI-SEC-SHARED',
        'x-tracking-token': ordA.id,
        Cookie: `asso_guest_session=${guestTokenOwn}`,
      },
      payload: { tenant_id: tenantId, outlet_id: outletId, payment_method: 'UPI' },
    });
    assert.equal(mixedFailClosed.statusCode, 401);

    // 11 & 12. Verify ZERO payment intents created and hold_until remains NULL after all unauthorized calls
    const preIntentCheck = await fixtures.rawDb.query(
      `SELECT count(*)::int AS cnt FROM "payment_intents" WHERE "order_id" = '${ordA.id}';`,
    );
    assert.equal(preIntentCheck.rows[0].cnt, 0);
    const preHoldCheck = await fixtures.rawDb.query(
      `SELECT "hold_until" FROM "orders" WHERE "id" = '${ordA.id}';`,
    );
    assert.equal(preHoldCheck.rows[0].hold_until, null);

    // 2, 13 & 14. Legitimate customer retry with SAME Idempotency-Key ('IDEM-PI-SEC-SHARED') succeeds -> 200 (was NOT consumed!)
    const validTrackingRes = await server.inject({
      method: 'POST',
      url: `/customer/v1/orders/${ordA.id}/payment-intent`,
      headers: { 'Idempotency-Key': 'IDEM-PI-SEC-SHARED', 'x-tracking-token': ordA.tracking_token },
      payload: { tenant_id: tenantId, outlet_id: outletId, payment_method: 'UPI' },
    });
    assert.equal(validTrackingRes.statusCode, 200);
    const replayValidRes = await server.inject({
      method: 'POST',
      url: `/customer/v1/orders/${ordA.id}/payment-intent`,
      headers: { 'Idempotency-Key': 'IDEM-PI-SEC-SHARED', 'x-tracking-token': ordA.tracking_token },
      payload: { tenant_id: tenantId, outlet_id: outletId, payment_method: 'UPI' },
    });
    assert.equal(replayValidRes.statusCode, 200);
    assert.equal(replayValidRes.json().provider_intent_id, validTrackingRes.json().provider_intent_id);

    // 5. Valid Bearer tracking capability on a fresh order -> 200
    const placeResB = await server.inject({
      method: 'POST',
      url: '/customer/v1/orders/pay-first',
      headers: { 'Idempotency-Key': 'IDEM-PF-SEC-ORD-B' },
      payload: { tenant_id: tenantId, outlet_id: outletId, context_id: contextId, guest_session_id: guestOwnId, items: [{ item_id: item1Id, quantity: 1 }] },
    });
    const ordB = placeResB.json();
    const validBearerRes = await server.inject({
      method: 'POST',
      url: `/customer/v1/orders/${ordB.id}/payment-intent`,
      headers: { 'Idempotency-Key': 'IDEM-PI-SEC-BEARER', Authorization: `Bearer ${ordB.tracking_token}` },
      payload: { tenant_id: tenantId, outlet_id: outletId, payment_method: 'UPI' },
    });
    assert.equal(validBearerRes.statusCode, 200);

    // 7. Valid guest-session cookie for its own order -> 200
    const placeResC = await server.inject({
      method: 'POST',
      url: '/customer/v1/orders/pay-first',
      headers: { 'Idempotency-Key': 'IDEM-PF-SEC-ORD-C' },
      payload: { tenant_id: tenantId, outlet_id: outletId, context_id: contextId, guest_session_id: guestOwnId, items: [{ item_id: item1Id, quantity: 1 }] },
    });
    const ordC = placeResC.json();
    const validCookieRes = await server.inject({
      method: 'POST',
      url: `/customer/v1/orders/${ordC.id}/payment-intent`,
      headers: { 'Idempotency-Key': 'IDEM-PI-SEC-COOKIE', Cookie: `asso_guest_session=${guestTokenOwn}` },
      payload: { tenant_id: tenantId, outlet_id: outletId, payment_method: 'UPI' },
    });
    assert.equal(validCookieRes.statusCode, 200);

    // Hold-status hardening: ?token= -> 400, ?tracking_token= -> 400, Bearer -> 200 + security headers
    const holdTokenQuery = await server.inject({
      method: 'GET',
      url: `/customer/v1/orders/${ordA.id}/hold-status?tenant_id=${tenantId}&outlet_id=${outletId}&token=${ordA.tracking_token}`,
    });
    assert.equal(holdTokenQuery.statusCode, 400);

    const holdTrackingQuery = await server.inject({
      method: 'GET',
      url: `/customer/v1/orders/${ordA.id}/hold-status?tenant_id=${tenantId}&outlet_id=${outletId}&tracking_token=${ordA.tracking_token}`,
    });
    assert.equal(holdTrackingQuery.statusCode, 400);

    const holdBearerRes = await server.inject({
      method: 'GET',
      url: `/customer/v1/orders/${ordA.id}/hold-status?tenant_id=${tenantId}&outlet_id=${outletId}`,
      headers: { Authorization: `Bearer ${ordA.tracking_token}` },
    });
    assert.equal(holdBearerRes.statusCode, 200);
    assert.match(String(holdBearerRes.headers['cache-control'] || ''), /no-store/);
    assert.equal(holdBearerRes.headers['referrer-policy'], 'no-referrer');
  });
});
