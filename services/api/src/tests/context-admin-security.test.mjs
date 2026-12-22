import test from 'node:test';
import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { buildServer } from '../server.ts';
import { buildTestServer } from './test-server.ts';
import { createTestSupabaseJwt } from '../infra/jwt-verifier.ts';
import { withStaffTenantTransaction } from '../../../../packages/db/src/infra/transaction-context.ts';
import { sanitizeLogUrl, sanitizeLogString } from '../infra/log-sanitizer.ts';

// Explicitly scope environment to test for test suite execution
process.env.NODE_ENV = 'test';

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * Task 1.4 Phase 1.2: Backend Security Readiness Gate Test Suite
 * Authority: ADM-003, KG-03 Option C, Project Rules §8 & §9
 * Scope:
 * 1. Complete URL & Access Log Sanitization (zero token exposure in logs & 404s)
 * 2. Pre-handler Authentication Hardening (non-test pollution prevention, 401 failure modes)
 * 3. Permission Boundaries & RBAC (Cashier vs Manager/Owner 403s)
 * 4. Multi-Tenant Isolation & Zero Cross-Tenant Disclosure
 * ─────────────────────────────────────────────────────────────────────────────
 */

test('Task 1.4 Phase 1.2: URL Logging Protection & Pre-handler Auth Hardening', async (t) => {
  // ── 1. Setup Isolated PGlite Database ──────────────────────────────────────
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

  // ── 2. Seed Baseline Entities ──────────────────────────────────────────────
  const tenantAId = '90000000-0000-0000-0000-000000000001';
  const tenantBId = '90000000-0000-0000-0000-000000000002';
  const outletAId = '90100000-0000-0000-0000-000000000001';
  const outletBId = '90100000-0000-0000-0000-000000000002';

  const ownerAId = '90200000-0000-0000-0000-000000000001';
  const cashierAId = '90200000-0000-0000-0000-000000000002';
  const deactivatedAId = '90200000-0000-0000-0000-000000000003';

  const supabaseOwnerAId = '90300000-0000-0000-0000-000000000001';
  const supabaseCashierAId = '90300000-0000-0000-0000-000000000002';
  const supabaseDeactivatedAId = '90300000-0000-0000-0000-000000000003';

  await db.exec(`
    INSERT INTO tenants (id, name, slug, status, created_at, updated_at) VALUES
      ('${tenantAId}', 'Sanitization Tenant A', 'sanitization-a', 'Active', NOW(), NOW()),
      ('${tenantBId}', 'Sanitization Tenant B', 'sanitization-b', 'Active', NOW(), NOW());

    INSERT INTO outlets (id, tenant_id, name, timezone, currency, tax_enabled, is_active, business_day_cutoff_time, kds_handover_mode, created_at, updated_at) VALUES
      ('${outletAId}', '${tenantAId}', 'Outlet A1', 'Asia/Kolkata', 'INR', false, true, '04:00', 'EXPEDITER_CONTROLLED', NOW(), NOW()),
      ('${outletBId}', '${tenantBId}', 'Outlet B1', 'Asia/Kolkata', 'INR', false, true, '04:00', 'EXPEDITER_CONTROLLED', NOW(), NOW());

    INSERT INTO staff_users (id, tenant_id, name, email, role, phone, is_email_verified, is_phone_verified, requires_verification, is_active, supabase_user_id, created_at) VALUES
      ('${ownerAId}', '${tenantAId}', 'Alice Owner', 'owner@sanitization.local', 'BusinessOwner', '+919999911111', true, true, false, true, '${supabaseOwnerAId}', NOW()),
      ('${cashierAId}', '${tenantAId}', 'Bob Cashier', 'cashier@sanitization.local', 'Cashier', '+919999911112', true, true, false, true, '${supabaseCashierAId}', NOW()),
      ('${deactivatedAId}', '${tenantAId}', 'Dave Deactivated', 'dave@sanitization.local', 'BusinessOwner', '+919999911113', true, true, false, false, '${supabaseDeactivatedAId}', NOW());

    INSERT INTO staff_outlet_assignments (tenant_id, staff_user_id, outlet_id) VALUES
      ('${tenantAId}', '${ownerAId}', '${outletAId}'),
      ('${tenantAId}', '${cashierAId}', '${outletAId}');
  `);

  // Seed sample service context with QR token for Tenant A
  const sampleContextIdA = '90400000-0000-0000-0000-000000000001';
  const sampleRawTokenA = 'd1490556f3fa23ceee401e993b05a539';
  const sampleHashA = '7b203c6218d6bfdc6ff65b058a5e95493ff93efbf964d99436d4df926c483a48';

  await db.exec(`
    INSERT INTO service_contexts (id, tenant_id, outlet_id, label, context_type, uses_table_session, context_generation, is_active, created_at) VALUES
      ('${sampleContextIdA}', '${tenantAId}', '${outletAId}', 'Table A-01', 'DineIn', true, 1, true, NOW());

    INSERT INTO qr_contexts (id, tenant_id, outlet_id, context_id, token, token_hash, is_revoked, created_at) VALUES
      ('90500000-0000-0000-0000-000000000001', '${tenantAId}', '${outletAId}', '${sampleContextIdA}', '${sampleRawTokenA}', '${sampleHashA}', false, NOW());
  `);

  // Seed sample context for Tenant B to verify isolation
  const sampleContextIdB = '90400000-0000-0000-0000-000000000002';
  await db.exec(`
    INSERT INTO service_contexts (id, tenant_id, outlet_id, label, context_type, uses_table_session, context_generation, is_active, created_at) VALUES
      ('${sampleContextIdB}', '${tenantBId}', '${outletBId}', 'Table B-01', 'DineIn', true, 1, true, NOW());
  `);

  // ── 3. Configure Logging Stream & Fastify Server ───────────────────────────
  const logChunks = [];
  const logStream = new Writable({
    write(chunk, _encoding, callback) {
      logChunks.push(chunk.toString());
      callback();
    },
  });

  const jwtSecret = 'test_security_readiness_secret_32_chars!';
  const server = await buildServer({
    databaseOptions: { db: drizzleDb },
    jwtVerifierOptions: {
      secret: jwtSecret,
      algorithm: 'HS256',
    },
    fastifyOptions: {
      logger: {
        stream: logStream,
        level: 'info',
      },
    },
  });

  t.after(async () => {
    await server.close();
  });

  // Helper to mint test JWTs
  const mintJwt = (supabaseUserId, sessionId = '90600000-0000-0000-0000-000000000001', overrides = {}) => {
    return createTestSupabaseJwt(
      {
        sub: supabaseUserId,
        session_id: sessionId,
        email: 'user@test.local',
        ...overrides,
      },
      { secret: jwtSecret },
    );
  };

  // ── 4. Test Suite ──────────────────────────────────────────────────────────

  await t.test('1. URL Logging Protection: Customer QR requests never leak raw tokens into logs', async () => {
    logChunks.length = 0; // Clear stream buffer

    const sensitiveToken = 'd1490556f3fa23ceee401e993b05a539';
    const secretQueryValue = 'secretQueryValue123';

    // Request 1: GET /customer/v1/qr/:token
    const res1 = await server.inject({
      method: 'GET',
      url: `/customer/v1/qr/${sensitiveToken}?token=${secretQueryValue}&foo=bar`,
    });
    // Expected fail-closed SP-11 gate (501)
    assert.strictEqual(res1.statusCode, 501);

    // Request 2: GET /customer/:token (unmatched route -> 404)
    const res2 = await server.inject({
      method: 'GET',
      url: `/customer/${sensitiveToken}`,
    });
    assert.strictEqual(res2.statusCode, 404);
    const body2 = JSON.parse(res2.body);
    // 404 message must redact the token!
    assert.strictEqual(body2.error.message, 'Route GET /customer/[REDACTED] not found');
    assert.ok(!body2.error.message.includes(sensitiveToken));

    // Inspect accumulated log output
    const allLogs = logChunks.join('\n');

    // ASSERTION 1: Raw token must NEVER appear anywhere in the log output
    assert.strictEqual(
      allLogs.includes(sensitiveToken),
      false,
      'Raw QR bearer token must not be logged in Fastify request or access logs',
    );

    // ASSERTION 2: Sensitive query parameter value must NEVER appear in logs
    assert.strictEqual(
      allLogs.includes(secretQueryValue),
      false,
      'Sensitive query parameter value must not be logged in Fastify request logs',
    );

    // ASSERTION 3: Sanitized URL marker must appear
    assert.strictEqual(
      allLogs.includes('/customer/v1/qr/[REDACTED]'),
      true,
      'Sanitized marker [REDACTED] must be present in req.url log serializer',
    );
  });

  await t.test('2. Log Sanitizer Unit: Tests URL & text redactor against all realistic vectors', () => {
    // Customer QR paths
    assert.strictEqual(
      sanitizeLogUrl('/customer/v1/qr/d1490556f3fa23ceee401e993b05a539'),
      '/customer/v1/qr/[REDACTED]',
    );
    assert.strictEqual(
      sanitizeLogUrl('http://example.com/customer/v1/qr/d1490556f3fa23ceee401e993b05a539'),
      'http://example.com/customer/v1/qr/[REDACTED]',
    );
    assert.strictEqual(
      sanitizeLogUrl('/customer/d1490556f3fa23ceee401e993b05a539'),
      '/customer/[REDACTED]',
    );
    // Preserved non-token customer routes
    assert.strictEqual(sanitizeLogUrl('/customer/checkout'), '/customer/checkout');
    assert.strictEqual(sanitizeLogUrl('/customer/orders/123'), '/customer/orders/123');
    assert.strictEqual(sanitizeLogUrl('/customer/track/123'), '/customer/track/123');

    // Sensitive query parameter redaction
    assert.strictEqual(
      sanitizeLogUrl('/admin/v1/service-contexts?token=supersecret&outlet_id=out1'),
      '/admin/v1/service-contexts?token=%5BREDACTED%5D&outlet_id=out1',
    );

    // 32-hex token in arbitrary path segment
    assert.strictEqual(
      sanitizeLogUrl('/api/v1/tokens/0123456789abcdef0123456789abcdef/inspect'),
      '/api/v1/tokens/[REDACTED]/inspect',
    );

    // String sanitizer for errors & stack traces
    const sampleError =
      'Connection error at postgresql://user:secretpw@localhost:5432/db with token d1490556f3fa23ceee401e993b05a539 and Bearer eyJhbGciOiJIUzI1NiJ9.test.sig';
    const sanitizedError = sanitizeLogString(sampleError);
    assert.ok(!sanitizedError.includes('secretpw'));
    assert.ok(!sanitizedError.includes('d1490556f3fa23ceee401e993b05a539'));
    assert.ok(!sanitizedError.includes('eyJhbGciOiJIUzI1NiJ9'));
  });

  await t.test('3. Auth Pre-handler: Missing or invalid Authorization header returns 401', async () => {
    // Missing header
    const res1 = await server.inject({
      method: 'GET',
      url: '/admin/v1/service-contexts',
    });
    assert.strictEqual(res1.statusCode, 401);
    const body1 = JSON.parse(res1.body);
    assert.strictEqual(body1.error.code, 'staff_session_required');

    // Empty Bearer
    const res2 = await server.inject({
      method: 'GET',
      url: '/admin/v1/service-contexts',
      headers: { authorization: 'Bearer   ' },
    });
    assert.strictEqual(res2.statusCode, 401);
    const body2 = JSON.parse(res2.body);
    assert.strictEqual(body2.error.code, 'staff_session_required');

    // Non-Bearer scheme
    const res3 = await server.inject({
      method: 'GET',
      url: '/admin/v1/service-contexts',
      headers: { authorization: 'Basic dXNlcjpwYXNz' },
    });
    assert.strictEqual(res3.statusCode, 401);
  });

  await t.test('4. Auth Pre-handler: Tampered or invalid JWT signature returns 401', async () => {
    const invalidToken = createTestSupabaseJwt(
      { sub: supabaseOwnerAId, session_id: '90600000-0000-0000-0000-000000000001' },
      { secret: 'wrong_secret_for_signature_mismatch_32' },
    );

    const res = await server.inject({
      method: 'GET',
      url: '/admin/v1/service-contexts',
      headers: { authorization: `Bearer ${invalidToken}` },
    });
    assert.strictEqual(res.statusCode, 401);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.error.code, 'invalid_jwt_signature');
  });

  await t.test('5. Auth Pre-handler: Expired JWT token returns 401 jwt_expired', async () => {
    const expiredToken = mintJwt(supabaseOwnerAId, '90600000-0000-0000-0000-000000000001', {
      exp: Math.floor(Date.now() / 1000) - 300, // Expired 5 minutes ago
    });

    const res = await server.inject({
      method: 'GET',
      url: '/admin/v1/service-contexts',
      headers: { authorization: `Bearer ${expiredToken}` },
    });
    assert.strictEqual(res.statusCode, 401);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.error.code, 'jwt_expired');
  });

  await t.test('6. Auth Pre-handler: Unknown Supabase user returns 401 staff_user_not_found', async () => {
    const unknownToken = mintJwt('90300000-0000-0000-0000-999999999999');

    const res = await server.inject({
      method: 'GET',
      url: '/admin/v1/service-contexts',
      headers: { authorization: `Bearer ${unknownToken}` },
    });
    assert.strictEqual(res.statusCode, 401);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.error.code, 'staff_user_not_found');
  });

  await t.test('7. Auth Pre-handler: Deactivated staff account returns 401 staff_account_deactivated', async () => {
    const deactivatedToken = mintJwt(supabaseDeactivatedAId);

    const res = await server.inject({
      method: 'GET',
      url: '/admin/v1/service-contexts',
      headers: { authorization: `Bearer ${deactivatedToken}` },
    });
    assert.strictEqual(res.statusCode, 401);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.error.code, 'staff_account_deactivated');
  });

  await t.test('8. Auth Pre-handler: Client request body / query cannot bypass auth', async () => {
    // Attempting to send forged staffPrincipal via request body or query params without valid Bearer
    const res = await server.inject({
      method: 'POST',
      url: '/admin/v1/service-contexts',
      payload: {
        staffPrincipal: {
          userId: ownerAId,
          tenantId: tenantAId,
          role: 'BusinessOwner',
        },
        outlet_id: outletAId,
        label: 'Injected Table',
      },
    });
    assert.strictEqual(res.statusCode, 401);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.error.code, 'staff_session_required');
  });

  await t.test('9. Permission Boundary: Cashier lacking settings:write is rejected with 403', async () => {
    const cashierToken = mintJwt(supabaseCashierAId);

    // 1. Context creation rejected for Cashier
    const resCreate = await server.inject({
      method: 'POST',
      url: '/admin/v1/service-contexts',
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        outlet_id: outletAId,
        label: 'Cashier Attempt Table',
        context_type: 'DineIn',
      },
    });
    assert.strictEqual(resCreate.statusCode, 403);
    const bodyCreate = JSON.parse(resCreate.body);
    assert.ok(
      bodyCreate.error.code === 'permission_not_found' ||
        bodyCreate.error.code === 'insufficient_role' ||
        bodyCreate.error.code === 'forbidden',
    );

    // 2. Dedicated QR retrieval rejected for Cashier
    const resQr = await server.inject({
      method: 'GET',
      url: `/admin/v1/service-contexts/${sampleContextIdA}/qr`,
      headers: { authorization: `Bearer ${cashierToken}` },
    });
    assert.strictEqual(resQr.statusCode, 403);

    // 3. QR rotation rejected for Cashier
    const resRotate = await server.inject({
      method: 'POST',
      url: `/admin/v1/service-contexts/${sampleContextIdA}/rotate-qr`,
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: { confirm: true, reason: 'Cashier unauthorized rotation' },
    });
    assert.strictEqual(resRotate.statusCode, 403);
  });

  await t.test('10. Authorized Manager: BusinessOwner successfully lists contexts and retrieves QR', async () => {
    const ownerToken = mintJwt(supabaseOwnerAId);

    // 1. List service contexts (ordinary listing returns masked token)
    const resList = await server.inject({
      method: 'GET',
      url: `/admin/v1/service-contexts?outlet_id=${outletAId}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    assert.strictEqual(resList.statusCode, 200);
    const bodyList = JSON.parse(resList.body);
    const ctx = bodyList.service_contexts.find((c) => c.id === sampleContextIdA);
    assert.ok(ctx);
    assert.strictEqual(ctx.has_active_qr, true);
    assert.strictEqual(ctx.qr_status, 'Active');
    // Masked in ordinary list!
    assert.strictEqual(ctx.qr_token, null);
    assert.strictEqual(ctx.qr_url, null);

    // 2. Dedicated single QR retrieval succeeds and returns Cache-Control: no-store
    const resQr = await server.inject({
      method: 'GET',
      url: `/admin/v1/service-contexts/${sampleContextIdA}/qr`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    assert.strictEqual(resQr.statusCode, 200);
    assert.strictEqual(resQr.headers['cache-control'], 'no-store');
    const bodyQr = JSON.parse(resQr.body);
    assert.strictEqual(bodyQr.context_id, sampleContextIdA);
    assert.strictEqual(bodyQr.token, sampleRawTokenA);
    assert.strictEqual(typeof bodyQr.qr_url, 'string');
    assert.strictEqual(bodyQr.qr_url.includes(sampleRawTokenA), true);
  });

  await t.test('11. Multi-Tenant Isolation: Tenant A owner cannot view or access Tenant B contexts', async () => {
    const ownerTokenA = mintJwt(supabaseOwnerAId);

    // Attempting to access Tenant B's context via Tenant A's token
    const res = await server.inject({
      method: 'GET',
      url: `/admin/v1/service-contexts/${sampleContextIdB}/qr`,
      headers: { authorization: `Bearer ${ownerTokenA}` },
    });
    // Must return 404 with zero disclosure of Tenant B data
    assert.strictEqual(res.statusCode, 404);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.error.code, 'context_or_qr_not_found');
  });
});
