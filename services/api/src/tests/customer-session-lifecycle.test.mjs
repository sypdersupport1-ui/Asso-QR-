import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { sql } from 'drizzle-orm';
import { buildServer } from '../server.ts';
import {
  createGuestSessionTransaction,
  withGuestSessionTransaction,
  GuestSessionAuthenticationError,
} from '../../../../packages/db/src/infra/transaction-context.ts';
import { submitCustomerOrder } from '../domain/order-service.ts';

/**
 * ASSO QR ORDER — Task 1.5 Fastify Customer API & SP-11 Guest Session Lifecycle Suite
 *
 * Verifies:
 * 1. Customer order tracking GET /customer/v1/orders/:id with unguessable capability tokens
 * 2. Sequential order number rejection (#005, 005) with HTTP 400 invalid_order_id_format
 * 3. Prohibited query parameter tracking token transport with HTTP 400 url_token_transport_prohibited
 * 4. Tracking token header authentication (x-tracking-token & Bearer)
 * 5. createGuestSessionTransaction: 256-bit CSPRNG token, SHA-256 hash storage, 2h/6h lifecycle
 * 6. withGuestSessionTransaction: tenant binding, idle expiry, table turnover generational invalidation
 * 7. Fastify HTTP customer endpoints under SP-11 unlocked mode:
 *    - GET /customer/v1/qr/:token -> guest session token + HttpOnly cookie
 *    - GET /customer/v1/menu -> published categories and integer paise pricing
 *    - POST /customer/v1/orders -> standard Dine-In order submission with AwaitingStaffAcceptance
 *    - GET /customer/v1/orders/:id -> order live tracking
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

test('Task 1.5 — Fastify Customer API & SP-11 Guest Session Lifecycle Suite', async (t) => {
  const { db, drizzleDb } = await setupTestDb();

  // Seed fixture data
  const tenantId = '11111111-1111-4111-a111-111111111111';
  const outletId = '22222222-2222-4222-a222-222222222222';
  const contextId = '33333333-3333-4333-a333-333333333333';
  const staffUserId = '44444444-4444-4444-a444-444444444444';
  const categoryId = '55555555-5555-4555-a555-555555555555';
  const itemA = '66666666-6666-4666-a666-666666666666';
  const qrToken = 'test-customer-qr-token-12345';
  const qrTokenHash = crypto.createHash('sha256').update(qrToken).digest('hex');

  await db.exec(`
    INSERT INTO "tenants" ("id", "name", "slug") VALUES ('${tenantId}', 'Test Bistro', 'test-bistro');
    INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone", "currency", "tax_enabled", "is_active")
      VALUES ('${outletId}', '${tenantId}', 'Downtown', 'Asia/Kolkata', 'INR', false, true);
    INSERT INTO "staff_users" ("id", "tenant_id", "email", "name", "role", "is_active", "is_email_verified", "requires_verification")
      VALUES ('${staffUserId}', '${tenantId}', 'manager@bistro.local', 'Test Manager', 'Manager', true, true, false);
    INSERT INTO "service_contexts" ("id", "tenant_id", "outlet_id", "label", "context_type", "context_generation", "is_active")
      VALUES ('${contextId}', '${tenantId}', '${outletId}', 'Table 16', 'DineIn', 1, true);
    INSERT INTO "qr_contexts" ("id", "tenant_id", "outlet_id", "context_id", "token", "token_hash", "is_revoked")
      VALUES (gen_random_uuid(), '${tenantId}', '${outletId}', '${contextId}', '${qrToken}', '${qrTokenHash}', false);
    INSERT INTO "menu_categories" ("id", "tenant_id", "name", "display_order", "is_active")
      VALUES ('${categoryId}', '${tenantId}', 'Starters', 1, true);
    INSERT INTO "menu_items" ("id", "tenant_id", "category_id", "name", "description", "master_price_paise", "is_active")
      VALUES ('${itemA}', '${tenantId}', '${categoryId}', 'Crispy Paneer Bites', 'Spiced cottage cheese', 28000, true);
  `);

  // Build Fastify server instance
  const server = await buildServer({
    databaseOptions: { db: drizzleDb },
    fastifyOptions: { logger: false },
  });

  t.after(async () => {
    await server.close();
  });

  // ── Section 1: GET /customer/v1/orders/:id Security & Tracking ────────────

  await t.test('1.1 GET /customer/v1/orders/:id rejects sequential number #005 with 400', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/customer/v1/orders/%23005',
    });
    assert.equal(res.statusCode, 400);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'invalid_order_id_format');
  });

  await t.test('1.2 GET /customer/v1/orders/:id rejects numeric-only order ID 005 with 400', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/customer/v1/orders/005',
    });
    assert.equal(res.statusCode, 400);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'invalid_order_id_format');
  });

  await t.test('1.3 GET /customer/v1/orders/:id rejects tracking_token query parameter with 400', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/customer/v1/orders/${crypto.randomUUID()}?tracking_token=leak_token`,
    });
    assert.equal(res.statusCode, 400);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'url_token_transport_prohibited');
  });

  await t.test('1.3b GET /customer/v1/orders/:id rejects ?token= query parameter with 400', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/customer/v1/orders/${crypto.randomUUID()}?token=leak_token`,
    });
    assert.equal(res.statusCode, 400);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'url_token_transport_prohibited');
  });

  await t.test('1.4 GET /customer/v1/orders/:id without credentials returns 401; with token for unknown UUID returns 404', async () => {
    const unauthRes = await server.inject({
      method: 'GET',
      url: `/customer/v1/orders/${crypto.randomUUID()}`,
    });
    assert.equal(unauthRes.statusCode, 401);

    const res = await server.inject({
      method: 'GET',
      url: `/customer/v1/orders/${crypto.randomUUID()}`,
      headers: { 'x-tracking-token': 'trk_unknown_order_token' },
    });
    assert.equal(res.statusCode, 404);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'order_not_found');
  });

  // Seed an existing order in database for capability token testing
  let seededOrderId;
  let seededTrackingToken;

  await t.test('1.5 Seed pending order, reject unauthenticated UUID lookup (401), and verify live tracking with x-tracking-token', async () => {
    await drizzleDb.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`);
      const submitted = await submitCustomerOrder(tx, {
        tenantId,
        outletId,
        contextId,
        customerNotes: 'Extra mint chutney please',
        items: [{ itemId: itemA, quantity: 2, notes: 'Crispy' }],
        idempotencyKey: 'idem-test-order-tracking-1',
      });
      seededOrderId = submitted.id;
      seededTrackingToken = submitted.trackingToken;
    });

    assert.ok(seededOrderId);
    assert.ok(seededTrackingToken);

    // Unauthenticated lookup by UUID alone must fail closed with 401
    const unauthRes = await server.inject({
      method: 'GET',
      url: `/customer/v1/orders/${seededOrderId}`,
    });
    assert.equal(unauthRes.statusCode, 401);

    // Track with valid x-tracking-token header
    const res = await server.inject({
      method: 'GET',
      url: `/customer/v1/orders/${seededOrderId}`,
      headers: { 'x-tracking-token': seededTrackingToken },
    });
    assert.equal(res.statusCode, 200);
    assert.match(String(res.headers['cache-control'] || ''), /no-store/);
    assert.equal(res.headers['referrer-policy'], 'no-referrer');
    const body = JSON.parse(res.body);
    assert.ok(body.order);
    assert.equal(body.order.id, seededOrderId);
    assert.equal(body.order.tracking_token, undefined);
    assert.equal(body.order.guest_session_id, undefined);
    assert.equal(body.order.status, 'AwaitingStaffAcceptance');
    assert.equal(body.order.daily_order_number, null);
    assert.equal(body.order.subtotal_paise, 56000); // 2 * 28000
    assert.equal(body.order.total_paise, 56000);
    assert.equal(body.order.currency, 'INR');
    assert.equal(body.order.customer_notes, 'Extra mint chutney please');
    assert.equal(body.order.items.length, 1);
    assert.equal(body.order.items[0].item_id, itemA);
    assert.equal(body.order.items[0].name, 'Crispy Paneer Bites');
    assert.equal(body.order.items[0].quantity, 2);
    assert.equal(body.order.items[0].base_price_paise, 28000);
    assert.equal(body.order.items[0].line_subtotal_paise, 56000);
  });

  await t.test('1.6 GET /customer/v1/orders/:id accepts ord-UUID with valid x-tracking-token', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/customer/v1/orders/ord-${seededOrderId}`,
      headers: { 'x-tracking-token': seededTrackingToken },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.order.id, seededOrderId);
    assert.equal(body.order.tracking_token, undefined);
  });

  await t.test('1.7 GET /customer/v1/orders/:id accepts valid Authorization Bearer tracking capability', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/customer/v1/orders/${seededOrderId}`,
      headers: {
        Authorization: `Bearer ${seededTrackingToken}`,
      },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.order.id, seededOrderId);
    assert.equal(body.order.tracking_token, undefined);
  });

  await t.test('1.8 GET /customer/v1/orders/:id rejects mismatched token and order UUID credentials with 401', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/customer/v1/orders/${seededOrderId}`,
      headers: {
        'x-tracking-token': 'trk_bogus_mismatched_token',
      },
    });
    assert.equal(res.statusCode, 401);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'invalid_tracking_token');

    const uuidHeaderRes = await server.inject({
      method: 'GET',
      url: `/customer/v1/orders/${seededOrderId}`,
      headers: { 'x-tracking-token': seededOrderId },
    });
    assert.equal(uuidHeaderRes.statusCode, 401);

    const uuidBearerRes = await server.inject({
      method: 'GET',
      url: `/customer/v1/orders/${seededOrderId}`,
      headers: { Authorization: `Bearer ${seededOrderId}` },
    });
    assert.equal(uuidBearerRes.statusCode, 401);
  });

  // ── Section 2: Guest Session Transaction Utilities ────────────────────────

  let generatedGuestToken;
  let generatedSessionId;

  await t.test('2.1 createGuestSessionTransaction creates 256-bit token & stores SHA-256 hash', async () => {
    const result = await createGuestSessionTransaction(drizzleDb, {
      tenantId,
      outletId,
      contextId,
      contextGeneration: 1,
    });

    assert.ok(result.token);
    assert.equal(result.token.length, 64); // 256 bits = 32 bytes = 64 hex chars
    assert.ok(result.session.id);
    assert.equal(result.session.tenantId, tenantId);
    assert.equal(result.session.outletId, outletId);
    assert.equal(result.session.contextId, contextId);
    assert.equal(result.session.contextGeneration, 1);

    // Verify hash matches
    const expectedHash = crypto.createHash('sha256').update(result.token).digest('hex');
    assert.equal(result.session.tokenHash, expectedHash);

    // Verify raw token is NOT in database, only token_hash is stored
    const checkDb = await db.query(`SELECT "token_hash", "context_generation" FROM "guest_sessions" WHERE "id" = '${result.session.id}'`);
    assert.equal(checkDb.rows.length, 1);
    assert.equal(checkDb.rows[0].token_hash, expectedHash);
    assert.equal(checkDb.rows[0].context_generation, 1);

    generatedGuestToken = result.token;
    generatedSessionId = result.session.id;
  });

  await t.test('2.2 withGuestSessionTransaction authenticates valid guest session & binds tenant', async () => {
    const outcome = await withGuestSessionTransaction(drizzleDb, generatedGuestToken, async (tx, session) => {
      assert.equal(session.id, generatedSessionId);
      assert.equal(session.tenantId, tenantId);
      assert.equal(session.outletId, outletId);
      assert.equal(session.contextId, contextId);
      assert.equal(session.contextLabel, 'Table 16');
      assert.equal(session.contextType, 'DineIn');

      // Verify app.current_tenant_id is bound
      const configRes = await tx.execute(sql`SELECT current_setting('app.current_tenant_id', true) AS "current_tenant"`);
      const rows = configRes.rows || configRes;
      return rows[0].current_tenant;
    });

    assert.equal(outcome, tenantId);
  });

  await t.test('2.3 withGuestSessionTransaction rejects unknown token with 401', async () => {
    await assert.rejects(
      async () => {
        await withGuestSessionTransaction(drizzleDb, 'bogus_token_1234567890abcdef', async () => {});
      },
      (err) => {
        assert.ok(err instanceof GuestSessionAuthenticationError);
        assert.equal(err.code, 'guest_session_unauthorized');
        assert.equal(err.statusCode, 401);
        return true;
      },
    );
  });

  await t.test('2.4 withGuestSessionTransaction rejects expired guest session with 401', async () => {
    // Create an expired session in DB
    const expiredToken = crypto.randomBytes(32).toString('hex');
    const expiredHash = crypto.createHash('sha256').update(expiredToken).digest('hex');
    await db.query(`
      INSERT INTO "guest_sessions" ("id", "tenant_id", "outlet_id", "context_id", "context_generation", "token_hash", "expires_at", "last_activity_at", "absolute_expires_at", "created_at")
      VALUES (gen_random_uuid(), '${tenantId}', '${outletId}', '${contextId}', 1, '${expiredHash}', NOW() - INTERVAL '1 hour', NOW() - INTERVAL '3 hours', NOW() + INTERVAL '3 hours', NOW() - INTERVAL '3 hours');
    `);

    await assert.rejects(
      async () => {
        await withGuestSessionTransaction(drizzleDb, expiredToken, async () => {});
      },
      (err) => {
        assert.ok(err instanceof GuestSessionAuthenticationError);
        assert.equal(err.code, 'guest_session_unauthorized');
        assert.match(err.message, /expired/i);
        return true;
      },
    );
  });

  await t.test('2.5 withGuestSessionTransaction enforces table turnover generational invalidation (SP-11/DEC-045)', async () => {
    // Create session bound to generation 1
    const turnoverToken = crypto.randomBytes(32).toString('hex');
    const turnoverHash = crypto.createHash('sha256').update(turnoverToken).digest('hex');
    await db.query(`
      INSERT INTO "guest_sessions" ("id", "tenant_id", "outlet_id", "context_id", "context_generation", "token_hash", "expires_at", "last_activity_at", "absolute_expires_at", "created_at")
      VALUES (gen_random_uuid(), '${tenantId}', '${outletId}', '${contextId}', 1, '${turnoverHash}', NOW() + INTERVAL '2 hours', NOW(), NOW() + INTERVAL '6 hours', NOW());
    `);

    // Increment table generation to 2 (simulating table turnover marking Ready)
    await db.query(`UPDATE "service_contexts" SET "context_generation" = 2 WHERE "id" = '${contextId}'`);

    await assert.rejects(
      async () => {
        await withGuestSessionTransaction(drizzleDb, turnoverToken, async () => {});
      },
      (err) => {
        assert.ok(err instanceof GuestSessionAuthenticationError);
        assert.equal(err.code, 'guest_session_unauthorized');
        assert.match(err.message, /turnover/i);
        return true;
      },
    );

    // Reset table generation back to 1 for remaining tests
    await db.query(`UPDATE "service_contexts" SET "context_generation" = 1 WHERE "id" = '${contextId}'`);
  });

  await t.test('2.6 withGuestSessionTransaction rejects inactive service context with 404', async () => {
    // Create session on Table 16
    const inactiveCtxToken = crypto.randomBytes(32).toString('hex');
    const inactiveCtxHash = crypto.createHash('sha256').update(inactiveCtxToken).digest('hex');
    await db.query(`
      INSERT INTO "guest_sessions" ("id", "tenant_id", "outlet_id", "context_id", "context_generation", "token_hash", "expires_at", "last_activity_at", "absolute_expires_at", "created_at")
      VALUES (gen_random_uuid(), '${tenantId}', '${outletId}', '${contextId}', 1, '${inactiveCtxHash}', NOW() + INTERVAL '2 hours', NOW(), NOW() + INTERVAL '6 hours', NOW());
    `);

    // Deactivate service context
    await db.query(`UPDATE "service_contexts" SET "is_active" = false WHERE "id" = '${contextId}'`);

    await assert.rejects(
      async () => {
        await withGuestSessionTransaction(drizzleDb, inactiveCtxToken, async () => {});
      },
      (err) => {
        assert.equal(err.code, 'service_context_inactive');
        assert.equal(err.statusCode, 404);
        return true;
      },
    );

    // Reactivate service context
    await db.query(`UPDATE "service_contexts" SET "is_active" = true WHERE "id" = '${contextId}'`);
  });

  await t.test('2.7 withGuestSessionTransaction atomic refresh consistency & boundary invariants (Task 1.6.4)', async () => {
    // 1. Session created and refreshed repeatedly
    const refreshResult = await createGuestSessionTransaction(drizzleDb, {
      tenantId,
      outletId,
      contextId,
      contextGeneration: 1,
    });
    const sessionToken = refreshResult.token;
    const sessionId = refreshResult.session.id;

    for (let i = 0; i < 5; i++) {
      await withGuestSessionTransaction(drizzleDb, sessionToken, async (tx, s) => {
        assert.equal(s.id, sessionId);
      });
    }

    // Inspect persisted database timestamps directly from SQL
    const checkRow = await db.query(`
      SELECT id, created_at, last_activity_at, expires_at, absolute_expires_at
      FROM guest_sessions WHERE id = '${sessionId}';
    `);
    assert.equal(checkRow.rows.length, 1);
    const row = checkRow.rows[0];

    const actMs = new Date(row.last_activity_at).getTime();
    const expMs = new Date(row.expires_at).getTime();
    const absMs = new Date(row.absolute_expires_at).getTime();
    const createdMs = new Date(row.created_at).getTime();

    // 2. Both timestamps derive from same database timestamp: exact 2h delta (7,200,000 ms)
    assert.equal(expMs - actMs, 2 * 3600 * 1000, 'expires_at must equal last_activity_at + 2 hours down to the millisecond');
    // 3. expires_at never exceeds last_activity_at + 2 hours
    assert.ok(expMs <= actMs + 2 * 3600 * 1000);
    // 4. expires_at never exceeds absolute_expires_at
    assert.ok(expMs <= absMs);
    assert.ok(absMs <= createdMs + 6 * 3600 * 1000);

    // 5. Refreshing a session at the 6-hour boundary cannot extend its lifetime
    const boundToken = crypto.randomBytes(32).toString('hex');
    const boundHash = crypto.createHash('sha256').update(boundToken).digest('hex');
    const boundId = crypto.randomUUID();
    await db.query(`
      INSERT INTO guest_sessions (id, tenant_id, outlet_id, context_id, context_generation, token_hash,
                                  created_at, last_activity_at, expires_at, absolute_expires_at)
      VALUES ('${boundId}', '${tenantId}', '${outletId}', '${contextId}', 1, '${boundHash}',
              NOW() - INTERVAL '5 hours 50 minutes',
              NOW() - INTERVAL '10 minutes',
              NOW() + INTERVAL '10 minutes',
              NOW() + INTERVAL '10 minutes');
    `);

    await withGuestSessionTransaction(drizzleDb, boundToken, async () => {});

    const boundCheck = await db.query(`
      SELECT expires_at, absolute_expires_at, last_activity_at
      FROM guest_sessions WHERE id = '${boundId}';
    `);
    const bRow = boundCheck.rows[0];
    const bExpMs = new Date(bRow.expires_at).getTime();
    const bAbsMs = new Date(bRow.absolute_expires_at).getTime();
    const bActMs = new Date(bRow.last_activity_at).getTime();
    assert.equal(bExpMs, bAbsMs, 'Boundary session expires_at must be capped at absolute_expires_at (cannot extend)');
    assert.ok(bExpMs <= bActMs + 2 * 3600 * 1000);

    // 6. An already-expired or absolutely expired session cannot be revived
    const absExpiredToken = crypto.randomBytes(32).toString('hex');
    const absExpiredHash = crypto.createHash('sha256').update(absExpiredToken).digest('hex');
    await db.query(`
      INSERT INTO guest_sessions (id, tenant_id, outlet_id, context_id, context_generation, token_hash,
                                  created_at, last_activity_at, expires_at, absolute_expires_at)
      VALUES (gen_random_uuid(), '${tenantId}', '${outletId}', '${contextId}', 1, '${absExpiredHash}',
              NOW() - INTERVAL '7 hours',
              NOW() - INTERVAL '2 hours',
              NOW() - INTERVAL '1 hour',
              NOW() - INTERVAL '1 hour');
    `);

    await assert.rejects(
      async () => {
        await withGuestSessionTransaction(drizzleDb, absExpiredToken, async () => {});
      },
      (err) => {
        assert.ok(err instanceof GuestSessionAuthenticationError);
        assert.equal(err.code, 'guest_session_unauthorized');
        return true;
      },
    );

    // 7. Concurrent refresh attempts do not extend idle or absolute lifetime beyond limits
    await Promise.all([
      withGuestSessionTransaction(drizzleDb, sessionToken, async () => {}),
      withGuestSessionTransaction(drizzleDb, sessionToken, async () => {}),
      withGuestSessionTransaction(drizzleDb, sessionToken, async () => {}),
    ]);

    const concCheck = await db.query(`
      SELECT last_activity_at, expires_at, absolute_expires_at
      FROM guest_sessions WHERE id = '${sessionId}';
    `);
    const cRow = concCheck.rows[0];
    const cActMs = new Date(cRow.last_activity_at).getTime();
    const cExpMs = new Date(cRow.expires_at).getTime();
    const cAbsMs = new Date(cRow.absolute_expires_at).getTime();
    assert.equal(cExpMs - cActMs, 2 * 3600 * 1000);
    assert.ok(cExpMs <= cAbsMs);
  });

  // ── Section 3: Fastify End-to-End Customer Flow under SP-11 Unlocked Mode ──

  await t.test('3.1 Full customer journey with SP11_GUEST_SESSION_ENABLED=true', async () => {
    process.env.SP11_GUEST_SESSION_ENABLED = 'true';

    try {
      // Step A: Customer scans Table 16 QR code (Browser client)
      const scanRes = await server.inject({
        method: 'GET',
        url: `/customer/v1/qr/${qrToken}`,
      });
      assert.equal(scanRes.statusCode, 200);

      // Verify DECISION Q-SP11A mandatory security headers
      assert.equal(scanRes.headers['cache-control'], 'no-store, no-cache, must-revalidate, private');
      assert.equal(scanRes.headers['pragma'], 'no-cache');
      assert.equal(scanRes.headers['referrer-policy'], 'no-referrer');

      const scanBody = JSON.parse(scanRes.body);
      // Raw token MUST NOT be returned in browser JSON responses!
      assert.equal(scanBody.guest_session_token, undefined);
      assert.equal(scanBody.business.name, 'Test Bistro');
      assert.equal(scanBody.outlet.name, 'Downtown');
      assert.equal(scanBody.service_context.label, 'Table 16');

      // Check HttpOnly cookie set
      const cookieHeader = scanRes.headers['set-cookie'];
      assert.ok(cookieHeader);
      assert.match(cookieHeader, /asso_guest_session=/);
      assert.match(cookieHeader, /HttpOnly/i);
      assert.match(cookieHeader, /SameSite=Lax/i);
      assert.match(cookieHeader, /Max-Age=7200/);

      const cookieMatch = cookieHeader.match(/asso_guest_session=([^;]+)/);
      assert.ok(cookieMatch);
      const issuedGuestToken = cookieMatch[1];
      assert.equal(issuedGuestToken.length, 64);

      // Step A.1: Regression Test (Task 1.6.1): x-asso-client: mobile-native CANNOT expose raw token in JSON
      const nativeScanRes = await server.inject({
        method: 'GET',
        url: `/customer/v1/qr/${qrToken}`,
        headers: {
          'x-asso-client': 'mobile-native',
        },
      });
      assert.equal(nativeScanRes.statusCode, 200);
      const nativeScanBody = JSON.parse(nativeScanRes.body);
      assert.equal(
        nativeScanBody.guest_session_token,
        undefined,
        'Raw guest session token must not be exposed in JSON response under any client header',
      );
      assert.ok(nativeScanBody.business);
      assert.ok(nativeScanBody.outlet);
      assert.ok(nativeScanBody.service_context);

      // Step A.2: Prefetch Defense: Purpose: prefetch does NOT issue session or cookie
      const prefetchRes = await server.inject({
        method: 'GET',
        url: `/customer/v1/qr/${qrToken}`,
        headers: {
          purpose: 'prefetch',
        },
      });
      assert.equal(prefetchRes.statusCode, 200);
      assert.equal(prefetchRes.headers['set-cookie'], undefined);

      // Step A.3: Session Reuse on repeated scan
      const countBeforeRes = await db.query(`SELECT count(*)::int as count FROM guest_sessions`);
      const countBefore = countBeforeRes.rows[0].count;

      const repeatScanRes = await server.inject({
        method: 'GET',
        url: `/customer/v1/qr/${qrToken}`,
        headers: {
          cookie: `asso_guest_session=${issuedGuestToken}`,
        },
      });
      assert.equal(repeatScanRes.statusCode, 200);
      const repeatCookie = repeatScanRes.headers['set-cookie'];
      assert.ok(repeatCookie);
      assert.match(repeatCookie, new RegExp(`asso_guest_session=${issuedGuestToken}`));

      const countAfterRes = await db.query(`SELECT count(*)::int as count FROM guest_sessions`);
      const countAfter = countAfterRes.rows[0].count;
      assert.equal(countAfter, countBefore, 'Repeated scan must reuse active session without inserting new row');

      // Step B: Customer fetches published menu using HttpOnly COOKIE (no Bearer header)
      const menuRes = await server.inject({
        method: 'GET',
        url: '/customer/v1/menu',
        headers: {
          cookie: `asso_guest_session=${issuedGuestToken}`,
        },
      });
      assert.equal(menuRes.statusCode, 200);
      const menuBody = JSON.parse(menuRes.body);
      assert.equal(menuBody.currency, 'INR');
      assert.equal(menuBody.tax_enabled, false);
      assert.equal(menuBody.categories.length, 1);
      assert.equal(menuBody.categories[0].name, 'Starters');
      assert.equal(menuBody.categories[0].items[0].name, 'Crispy Paneer Bites');
      assert.equal(menuBody.categories[0].items[0].base_price_paise, 28000);
      assert.equal(menuBody.categories[0].items[0].is_available, true);

      // Step C: Customer submits standard Dine-In order using HttpOnly cookie
      const orderRes = await server.inject({
        method: 'POST',
        url: '/customer/v1/orders',
        headers: {
          cookie: `asso_guest_session=${issuedGuestToken}`,
          'Idempotency-Key': 'idem-e2e-order-1',
        },
        payload: {
          customer_notes: 'Table 16 order from guest session',
          items: [{ item_id: itemA, quantity: 3, notes: 'Well done' }],
        },
      });
      assert.equal(orderRes.statusCode, 201);
      const orderBody = JSON.parse(orderRes.body);
      assert.ok(orderBody.id);
      assert.equal(orderBody.status, 'AwaitingStaffAcceptance');
      assert.equal(orderBody.daily_order_number, null);
      assert.equal(orderBody.bill_id, null);
      assert.equal(orderBody.session_id, null);
      assert.equal(orderBody.subtotal_paise, 84000); // 3 * 28000
      assert.equal(orderBody.total_paise, 84000);
      assert.equal(orderBody.currency, 'INR');
      assert.ok(orderBody.tracking_token);

      // Step D: Customer tracks the order via GET /customer/v1/orders/:id
      const trackRes = await server.inject({
        method: 'GET',
        url: `/customer/v1/orders/${orderBody.id}`,
        headers: {
          'x-tracking-token': orderBody.tracking_token,
        },
      });
      assert.equal(trackRes.statusCode, 200);
      const trackBody = JSON.parse(trackRes.body);
      assert.equal(trackBody.order.id, orderBody.id);
      assert.equal(trackBody.order.status, 'AwaitingStaffAcceptance');
      assert.equal(trackBody.order.total_paise, 84000);
      assert.equal(trackBody.order.items[0].quantity, 3);
      assert.equal(trackBody.order.items[0].name, 'Crispy Paneer Bites');
      assert.equal(trackBody.order.tracking_token, undefined);

      // Step D2: Valid asso_guest_session cookie for its own order -> 200; other guest -> 401; cross-tenant -> denied; invalid explicit token + valid cookie -> 401
      const cookieTrackRes = await server.inject({
        method: 'GET',
        url: `/customer/v1/orders/${orderBody.id}`,
        headers: { cookie: `asso_guest_session=${issuedGuestToken}` },
      });
      assert.equal(cookieTrackRes.statusCode, 200);
      assert.equal(JSON.parse(cookieTrackRes.body).order.tracking_token, undefined);

      const otherGuest = await createGuestSessionTransaction(drizzleDb, {
        tenantId,
        outletId,
        contextId,
        contextGeneration: 1,
      });
      const otherCookieTrackRes = await server.inject({
        method: 'GET',
        url: `/customer/v1/orders/${orderBody.id}`,
        headers: { cookie: `asso_guest_session=${otherGuest.rawToken}` },
      });
      assert.equal(otherCookieTrackRes.statusCode, 401);

      const failClosedMixedRes = await server.inject({
        method: 'GET',
        url: `/customer/v1/orders/${orderBody.id}`,
        headers: {
          cookie: `asso_guest_session=${issuedGuestToken}`,
          'x-tracking-token': orderBody.id,
        },
      });
      assert.equal(failClosedMixedRes.statusCode, 401);

      // Step D2b: Valid x-tracking-token succeeds (200) even alongside an EXPIRED asso_guest_session cookie;
      // expired cookie alone or with invalid tracking token fails closed (401).
      const expiredGuest = await createGuestSessionTransaction(drizzleDb, {
        tenantId,
        outletId,
        contextId,
        contextGeneration: 1,
      });
      await drizzleDb.execute(sql`
        UPDATE "guest_sessions"
        SET "created_at" = NOW() - INTERVAL '7 hours',
            "last_activity_at" = NOW() - INTERVAL '4 hours',
            "expires_at" = NOW() - INTERVAL '2 hours',
            "absolute_expires_at" = NOW() - INTERVAL '1 hour'
        WHERE "id" = ${expiredGuest.session.id}::uuid
      `);

      const validTokenExpiredCookie = await server.inject({
        method: 'GET',
        url: `/customer/v1/orders/${orderBody.id}`,
        headers: {
          cookie: `asso_guest_session=${expiredGuest.rawToken}`,
          'x-tracking-token': orderBody.tracking_token,
        },
      });
      assert.equal(validTokenExpiredCookie.statusCode, 200);
      assert.equal(JSON.parse(validTokenExpiredCookie.body).order.tracking_token, undefined);

      const invalidTokenExpiredCookie = await server.inject({
        method: 'GET',
        url: `/customer/v1/orders/${orderBody.id}`,
        headers: {
          cookie: `asso_guest_session=${expiredGuest.rawToken}`,
          'x-tracking-token': 'trk_invalid_token_value',
        },
      });
      assert.equal(invalidTokenExpiredCookie.statusCode, 401);

      const expiredCookieOnly = await server.inject({
        method: 'GET',
        url: `/customer/v1/orders/${orderBody.id}`,
        headers: { cookie: `asso_guest_session=${expiredGuest.rawToken}` },
      });
      assert.equal(expiredCookieOnly.statusCode, 401);

      // Step D3: Cross-tenant guest-session isolation on GET /customer/v1/orders/:id
      const tenantBId = crypto.randomUUID();
      const outletBId = crypto.randomUUID();
      const contextBId = crypto.randomUUID();
      await drizzleDb.transaction(async (tx) => {
        await tx.execute(sql`
          INSERT INTO "tenants" ("id", "name", "slug", "status")
          VALUES (${tenantBId}::uuid, 'Cross Tenant B', ${`cross-tenant-b-${tenantBId.slice(0, 8)}`}, 'Active')
        `);
        await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${tenantBId}, true)`);
        await tx.execute(sql`
          INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone", "currency")
          VALUES (${outletBId}::uuid, ${tenantBId}::uuid, 'Outlet B', 'Asia/Kolkata', 'INR')
        `);
        await tx.execute(sql`
          INSERT INTO "service_contexts" ("id", "tenant_id", "outlet_id", "label", "context_type", "uses_table_session", "is_active")
          VALUES (${contextBId}::uuid, ${tenantBId}::uuid, ${outletBId}::uuid, 'Table B1', 'DineIn', true, true)
        `);
      });
      const tenantBGuest = await createGuestSessionTransaction(drizzleDb, {
        tenantId: tenantBId,
        outletId: outletBId,
        contextId: contextBId,
        contextGeneration: 1,
      });
      const crossTenantRes = await server.inject({
        method: 'GET',
        url: `/customer/v1/orders/${orderBody.id}`,
        headers: { cookie: `asso_guest_session=${tenantBGuest.rawToken}` },
      });
      assert.ok(crossTenantRes.statusCode === 401 || crossTenantRes.statusCode === 404);

      // Step E: Cookie Clearing on Invalid/Revoked Guest Session
      const invalidMenuRes = await server.inject({
        method: 'GET',
        url: '/customer/v1/menu',
        headers: {
          cookie: 'asso_guest_session=bogus_invalid_token_999999999999999999999999',
        },
      });
      assert.equal(invalidMenuRes.statusCode, 401);
      const clearCookieHeader = invalidMenuRes.headers['set-cookie'];
      assert.ok(clearCookieHeader);
      assert.match(clearCookieHeader, /Max-Age=0/);
    } finally {
      delete process.env.SP11_GUEST_SESSION_ENABLED;
    }
  });
});
