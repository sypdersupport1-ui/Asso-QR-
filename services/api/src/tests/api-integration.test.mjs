import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { buildServer } from '../server.ts';
import { buildTestServer } from './test-server.ts';
import { submitCustomerOrder } from '../domain/order-service.ts';
import { withStaffTenantTransaction } from '../../../../packages/db/src/infra/transaction-context.ts';
import { createTestSupabaseJwt } from '../infra/jwt-verifier.ts';

// Helper to create and migrate in-memory PGlite database
async function setupTestDb() {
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

  const m0Path = path.resolve('packages/db/migrations/0000_clammy_sway.sql');
  const m1Path = path.resolve('packages/db/migrations/0001_tenant_isolation_rls.sql');
  const m2Path = path.resolve('packages/db/migrations/0002_oval_ghost_rider.sql');
  const m3Path = path.resolve('packages/db/migrations/0003_jazzy_ultron.sql');
  const m4Path = path.resolve('packages/db/migrations/0004_goofy_zeigeist.sql');
  const m5Path = path.resolve('packages/db/migrations/0005_staff_verified_phone_consistency.sql');
  const m6Path = path.resolve('packages/db/migrations/0006_graceful_ultimo.sql');
  const m7Path = path.resolve('packages/db/migrations/0007_audit_log_immutability.sql');
  const m8Path = path.resolve('packages/db/migrations/0008_root_authority_and_audit_hardening.sql');
  const m9Path = path.resolve('packages/db/migrations/0009_approval_workflow_foundation.sql');
  const m10Path = path.resolve('packages/db/migrations/0010_approval_snapshot_immutability.sql');
  const m11Path = path.resolve('packages/db/migrations/0011_approved_decision_immutability.sql');
  const m12Path = path.resolve('packages/db/migrations/0012_menu_price_override_permission.sql');
  const m13Path = path.resolve('packages/db/migrations/0013_revoke_menu_override_delete.sql');
  const m14Path = path.resolve('packages/db/migrations/0014_core_financial_ledgers.sql');
  const m15Path = path.resolve('packages/db/migrations/0015_payment_reference_registry.sql');
  const m16Path = path.resolve('packages/db/migrations/0016_pay_first_order_holds.sql');
  const m17Path = path.resolve('packages/db/migrations/0017_pay_first_lifecycle_remediation.sql');

  const m0 = fs.readFileSync(m0Path, 'utf8');
  const m1 = fs.readFileSync(m1Path, 'utf8');
  const m2 = fs.readFileSync(m2Path, 'utf8');
  const m3 = fs.readFileSync(m3Path, 'utf8');
  const m4 = fs.readFileSync(m4Path, 'utf8');
  const m5 = fs.readFileSync(m5Path, 'utf8');
  const m6 = fs.readFileSync(m6Path, 'utf8');
  const m7 = fs.readFileSync(m7Path, 'utf8');
  const m8 = fs.readFileSync(m8Path, 'utf8');
  const m9 = fs.readFileSync(m9Path, 'utf8');
  const m10 = fs.readFileSync(m10Path, 'utf8');
  const m11 = fs.readFileSync(m11Path, 'utf8');
  const m12 = fs.readFileSync(m12Path, 'utf8');
  const m13 = fs.readFileSync(m13Path, 'utf8');
  const m14 = fs.readFileSync(m14Path, 'utf8');
  const m15 = fs.readFileSync(m15Path, 'utf8');
  const m16 = fs.readFileSync(m16Path, 'utf8');
  const m17 = fs.readFileSync(m17Path, 'utf8');

  for (const s of m0
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean)) {
    await db.query(s);
  }
  for (const s of m1
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean)) {
    await db.query(s);
  }
  for (const s of m2
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean)) {
    await db.query(s);
  }
  for (const s of m3
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean)) {
    await db.query(s);
  }
  for (const s of m4
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean)) {
    await db.query(s);
  }
  for (const s of m5
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean)) {
    await db.query(s);
  }
  for (const s of m6
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean)) {
    await db.query(s);
  }
  for (const s of m7
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean)) {
    await db.query(s);
  }
  for (const s of m8
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean)) {
    await db.query(s);
  }
  for (const s of m9
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean)) {
    await db.query(s);
  }
  for (const s of m10
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean)) {
    await db.query(s);
  }
  for (const s of m11
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean)) {
    await db.query(s);
  }
  for (const s of m12
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean)) {
    await db.query(s);
  }
  for (const s of m13
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean)) {
    await db.query(s);
  }
  for (const s of m14
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean)) {
    await db.query(s);
  }
  for (const s of m15
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean)) {
    await db.query(s);
  }
  for (const s of m16
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean)) {
    await db.query(s);
  }
  for (const s of m17
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean)) {
    await db.query(s);
  }

  // Seed baseline fixtures
  await db.query(`
    INSERT INTO tenants (id, name, slug, status) VALUES
      ('11111111-1111-1111-1111-111111111111', 'Tenant A Brands', 'tenant-a', 'Active'),
      ('22222222-2222-2222-2222-222222222222', 'Tenant B Brands', 'tenant-b', 'Active');
  `);

  await db.query(`
    INSERT INTO outlets (id, tenant_id, name, timezone, currency, tax_enabled, is_active) VALUES
      ('a1111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111', 'Outlet A1 Indiranagar', 'Asia/Kolkata', 'INR', false, true),
      ('a2222222-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111', 'Outlet A2 Whitefield', 'Asia/Kolkata', 'INR', false, true),
      ('b1111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', 'Outlet B1 Koramangala', 'Asia/Kolkata', 'INR', false, true);
  `);

  await db.query(`
    INSERT INTO staff_users (id, tenant_id, email, name, role, is_active, supabase_user_id, is_email_verified, requires_verification) VALUES
      ('a0000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'staff@tenant-a.com', 'Staff A', 'Manager', true, 'e0000000-0000-0000-0000-000000000001', true, false),
      ('b0000000-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'staff@tenant-b.com', 'Staff B', 'Manager', true, 'e0000000-0000-0000-0000-000000000002', true, false),
      ('a0000000-0000-0000-0000-000000000009', '11111111-1111-1111-1111-111111111111', 'deactivated@tenant-a.com', 'Deactivated Staff', 'Cashier', false, 'e0000000-0000-0000-0000-000000000009', true, false);
  `);

  await db.query(`
    INSERT INTO staff_outlet_assignments (tenant_id, staff_user_id, outlet_id) VALUES
      ('11111111-1111-1111-1111-111111111111', 'a0000000-0000-0000-0000-000000000001', 'a1111111-1111-1111-1111-111111111111'),
      ('22222222-2222-2222-2222-222222222222', 'b0000000-0000-0000-0000-000000000001', 'b1111111-1111-1111-1111-111111111111');
  `);

  await db.query(`
    INSERT INTO service_contexts (id, tenant_id, outlet_id, label, context_type, uses_table_session, context_generation, is_active) VALUES
      ('c1111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111', 'a1111111-1111-1111-1111-111111111111', 'Table 1', 'DineIn', true, 1, true),
      ('c3333333-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111', 'a2222222-1111-1111-1111-111111111111', 'Table A2', 'DineIn', true, 1, true),
      ('c2222222-2222-2222-2222-222222222222', '22222222-2222-2222-2222-222222222222', 'b1111111-1111-1111-1111-111111111111', 'Table 2', 'DineIn', true, 1, true);
  `);

  await db.query(`
    INSERT INTO qr_contexts (id, tenant_id, outlet_id, context_id, token, is_revoked) VALUES
      ('01111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111', 'a1111111-1111-1111-1111-111111111111', 'c1111111-1111-1111-1111-111111111111', 'qr-token-valid-a', false),
      ('01111111-1111-1111-1111-111111111112', '11111111-1111-1111-1111-111111111111', 'a1111111-1111-1111-1111-111111111111', 'c1111111-1111-1111-1111-111111111111', 'qr-token-revoked-a', true);
  `);

  await db.query(`
    INSERT INTO menu_categories (id, tenant_id, name, display_order, is_active) VALUES
      ('0ca11111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111', 'Mains', 1, true),
      ('0cb22222-2222-2222-2222-222222222222', '22222222-2222-2222-2222-222222222222', 'B Mains', 1, true);
  `);

  await db.query(`
    INSERT INTO menu_items (id, tenant_id, category_id, name, description, master_price_paise, is_active) VALUES
      ('01a11111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111', '0ca11111-1111-1111-1111-111111111111', 'Paneer Butter Masala', 'Curry', 25000, true),
      ('01b22222-2222-2222-2222-222222222222', '22222222-2222-2222-2222-222222222222', '0cb22222-2222-2222-2222-222222222222', 'Veg Biryani', 'Rice', 30000, true);
  `);

  // Switch session to restricted application role
  await db.query('SET ROLE asso_app_user');
  return db;
}

test('Fastify HTTP Integration with Isolated PGlite Database', async (t) => {
  const db = await setupTestDb();
  const drizzleDb = drizzle(db);

  const tA = '11111111-1111-1111-1111-111111111111';
  const tB = '22222222-2222-2222-2222-222222222222';
  const outA = 'a1111111-1111-1111-1111-111111111111';
  const outA2 = 'a2222222-1111-1111-1111-111111111111';
  const outB = 'b1111111-1111-1111-1111-111111111111';
  const ctxA = 'c1111111-1111-1111-1111-111111111111';
  const ctxA2 = 'c3333333-1111-1111-1111-111111111111';
  const ctxB = 'c2222222-2222-2222-2222-222222222222';
  const itemA = '01a11111-1111-1111-1111-111111111111';
  const itemB = '01b22222-2222-2222-2222-222222222222';

  const staffPrincipalA = {
    userId: 'a0000000-0000-0000-0000-000000000001',
    tenantId: tA,
    role: 'Manager',
    name: 'Staff A',
    email: 'staff@tenant-a.com',
  };

  const staffPrincipalB = {
    userId: 'b0000000-0000-0000-0000-000000000001',
    tenantId: tB,
    role: 'Manager',
    name: 'Staff B',
    email: 'staff@tenant-b.com',
  };

  // Standard server without test principal
  const server = await buildServer({
    databaseOptions: { db: drizzleDb },
    fastifyOptions: { logger: false },
  });

  // Test-authenticated server for staff endpoints (injected test principal strictly via test harness)
  const staffServer = await buildTestServer({
    databaseOptions: { db: drizzleDb },
    fastifyOptions: { logger: false },
    testStaffPrincipal: staffPrincipalA,
  });

  t.after(async () => {
    await server.close();
    await staffServer.close();
  });

  // 1. Valid QR resolution triggers RLS lookup and reports SP-11 policy gate
  await t.test(
    '1. GET /customer/v1/qr/:token with valid token enforces SP-11 fail-closed gate',
    async () => {
      const res = await server.inject({
        method: 'GET',
        url: '/customer/v1/qr/qr-token-valid-a',
      });
      assert.equal(res.statusCode, 501);
      const body = JSON.parse(res.body);
      assert.equal(body.error.code, 'guest_session_policy_unresolved');
      assert.equal(body.error.details.policy_dependency, 'SP-11');
      assert.ok(body.trace_id);
    },
  );

  // 2. Unknown QR token returns 404
  await t.test('2. GET /customer/v1/qr/:token with unknown token returns 404', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/customer/v1/qr/unknown-token-xyz',
    });
    assert.equal(res.statusCode, 404);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'qr_token_not_found');
    assert.ok(body.trace_id);
  });

  // 3. Revoked QR token returns 404
  await t.test('3. GET /customer/v1/qr/:token with revoked token returns 404', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/customer/v1/qr/qr-token-revoked-a',
    });
    assert.equal(res.statusCode, 404);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'qr_token_not_found');
  });

  // 4. Customer menu without auth fails closed with 401
  await t.test('4. GET /customer/v1/menu without auth returns 401', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/customer/v1/menu',
    });
    assert.equal(res.statusCode, 401);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'guest_session_unauthorized');
  });

  // 5. Customer order submission without Idempotency-Key returns 400
  await t.test('5. POST /customer/v1/orders without Idempotency-Key returns 400', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/customer/v1/orders',
      payload: { items: [{ item_id: itemA, quantity: 1 }] },
    });
    assert.equal(res.statusCode, 400);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'idempotency_key_required');
  });

  // 6. Customer order submission without guest auth returns 401
  await t.test('6. POST /customer/v1/orders without guest auth returns 401', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/customer/v1/orders',
      headers: {
        'Idempotency-Key': 'key-order-123',
      },
      payload: { items: [{ item_id: itemA, quantity: 1 }] },
    });
    assert.equal(res.statusCode, 401);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'guest_session_unauthorized');
  });

  // 7. Staff inbox without auth returns 401
  await t.test('7. GET /staff/v1/orders without auth returns 401', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/staff/v1/orders',
    });
    assert.equal(res.statusCode, 401);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'staff_session_required');
  });

  // 8. Staff inbox with authorized principal queries orders for assigned outlet
  let orderIdToAccept;
  let orderIdUnassigned;
  let orderIdTenantB;
  await t.test(
    '8. GET /staff/v1/orders with authorized principal lists pending orders',
    async () => {
      // Seed orders using domain service under respective tenant transactions
      await withStaffTenantTransaction(drizzleDb, staffPrincipalA, async (tx) => {
        const order1 = await submitCustomerOrder(tx, {
          tenantId: tA,
          outletId: outA,
          contextId: ctxA,
          items: [{ itemId: itemA, quantity: 2 }],
          idempotencyKey: 'idem-http-test-001',
        });
        orderIdToAccept = order1.id;

        const order2 = await submitCustomerOrder(tx, {
          tenantId: tA,
          outletId: outA2,
          contextId: ctxA2,
          items: [{ itemId: itemA, quantity: 1 }],
          idempotencyKey: 'idem-http-test-002',
        });
        orderIdUnassigned = order2.id;
      });

      await withStaffTenantTransaction(drizzleDb, staffPrincipalB, async (tx) => {
        const orderB = await submitCustomerOrder(tx, {
          tenantId: tB,
          outletId: outB,
          contextId: ctxB,
          items: [{ itemId: itemB, quantity: 1 }],
          idempotencyKey: 'idem-http-test-003',
        });
        orderIdTenantB = orderB.id;
      });

      const res = await staffServer.inject({
        method: 'GET',
        url: `/staff/v1/orders?outlet_id=${outA}`,
      });
      assert.equal(res.statusCode, 200);
      const body = JSON.parse(res.body);
      assert.ok(Array.isArray(body.orders));
      const found = body.orders.find((o) => o.id === orderIdToAccept);
      assert.ok(found);
      assert.equal(found.status, 'AwaitingStaffAcceptance');
      assert.equal(found.subtotalPaise, 50000); // 2 * 25000
      assert.equal(found.totalPaise, 50000);
      assert.equal(found.dailyOrderNumber, null);
    },
  );

  // 9. Staff inbox rejects unassigned outlet with 403 (SP-01A enforcement)
  await t.test(
    '9. GET /staff/v1/orders rejects unassigned outlet with 403/outlet_access_denied',
    async () => {
      // Attempt access to another tenant's outlet
      const resB = await staffServer.inject({
        method: 'GET',
        url: `/staff/v1/orders?outlet_id=${outB}`,
      });
      assert.equal(resB.statusCode, 403);
      const bodyB = JSON.parse(resB.body);
      assert.equal(bodyB.error.code, 'outlet_access_denied');
      assert.equal(bodyB.error.message, 'Staff member is not authorized for this outlet');
      assert.ok(bodyB.trace_id);

      // Attempt access to unassigned outlet within the same tenant
      const resA2 = await staffServer.inject({
        method: 'GET',
        url: `/staff/v1/orders?outlet_id=${outA2}`,
      });
      assert.equal(resA2.statusCode, 403);
      const bodyA2 = JSON.parse(resA2.body);
      assert.equal(bodyA2.error.code, 'outlet_access_denied');
      assert.equal(bodyA2.error.message, 'Staff member is not authorized for this outlet');
      assert.ok(bodyA2.trace_id);
    },
  );

  // 10. Staff order acceptance rejects unassigned outlet in same tenant with 403
  await t.test(
    '10. POST /staff/v1/orders/:id/accept rejects unassigned outlet order with 403 outlet_access_denied',
    async () => {
      const res = await staffServer.inject({
        method: 'POST',
        url: `/staff/v1/orders/${orderIdUnassigned}/accept`,
      });
      assert.equal(res.statusCode, 403);
      const body = JSON.parse(res.body);
      assert.equal(body.error.code, 'outlet_access_denied');
      assert.equal(body.error.message, 'Staff member is not authorized for this outlet');
      assert.ok(body.trace_id);
    },
  );

  // 11. Staff order acceptance rejects cross-tenant order with 404 (does not leak existence)
  await t.test(
    '11. POST /staff/v1/orders/:id/accept rejects cross-tenant order with 404 order_not_found',
    async () => {
      const res = await staffServer.inject({
        method: 'POST',
        url: `/staff/v1/orders/${orderIdTenantB}/accept`,
      });
      assert.equal(res.statusCode, 404);
      const body = JSON.parse(res.body);
      assert.equal(body.error.code, 'order_not_found');
      assert.ok(body.trace_id);
    },
  );

  // 12. Staff order acceptance executes atomic release transition
  await t.test(
    '12. POST /staff/v1/orders/:id/accept atomically transitions order to Released',
    async () => {
      const res = await staffServer.inject({
        method: 'POST',
        url: `/staff/v1/orders/${orderIdToAccept}/accept`,
      });
      assert.equal(res.statusCode, 200);
      const body = JSON.parse(res.body);
      assert.equal(body.order.id, orderIdToAccept);
      assert.equal(body.order.status, 'Released');
      assert.equal(body.order.dailyOrderNumber, '#001');
      assert.ok(body.order.releasedAt);
      assert.equal(body.session.status, 'Open');
      assert.equal(body.bill.status, undefined);
      assert.equal(body.bill.subtotalPaise, 50000);
      assert.equal(body.bill.totalPaise, 50000);
    },
  );

  // 13. Staff order acceptance for non-existent order returns 404
  await t.test('13. POST /staff/v1/orders/:id/accept with unknown order returns 404', async () => {
    const res = await staffServer.inject({
      method: 'POST',
      url: '/staff/v1/orders/00000000-0000-0000-0000-000000000000/accept',
    });
    assert.equal(res.statusCode, 404);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'order_not_found');
  });

  // 14. Unexpected error formats error response and redacts database details
  await t.test(
    '14. Error formatting contains trace_id and does not leak database details',
    async () => {
      const res = await server.inject({
        method: 'GET',
        url: '/customer/v1/qr/unknown-token',
      });
      assert.equal(res.statusCode, 404);
      const body = JSON.parse(res.body);
      assert.ok(body.trace_id);
      assert.equal(body.sql, undefined);
      assert.equal(body.connectionString, undefined);
      assert.equal(body.password, undefined);
    },
  );

  // 15. Server lifecycle: closing Fastify server does not close external PGlite instance
  await t.test(
    '15. Server lifecycle: closing Fastify server does not close external PGlite instance',
    async () => {
      const tempServer = await buildServer({
        databaseOptions: { db: drizzleDb },
        fastifyOptions: { logger: false },
      });
      await tempServer.close();

      // Ensure underlying PGlite database is still open and operational
      const checkRes = await db.query('SELECT 1 as alive');
      assert.equal(checkRes.rows[0].alive, 1);
    },
  );

  // 16. Real Supabase JWT authentication over HTTP without test principal hook
  const jwtSecret = 'test_integration_supabase_jwt_secret_32_chars!';
  const authServer = await buildServer({
    databaseOptions: { db: drizzleDb },
    jwtVerifierOptions: {
      secret: jwtSecret,
      algorithm: 'HS256',
    },
    fastifyOptions: { logger: false },
  });

  t.after(async () => {
    await authServer.close();
  });

  const validStaffA_SupabaseId = 'e0000000-0000-0000-0000-000000000001';
  const providerSessionA1 = 'a1000000-0000-0000-0000-000000000001';
  const validStaffA_Token = createTestSupabaseJwt(
    {
      sub: validStaffA_SupabaseId,
      session_id: providerSessionA1,
      email: 'staff@tenant-a.com',
    },
    { secret: jwtSecret },
  );

  await t.test(
    '16. Protected staff endpoint accepts verified Supabase JWT and establishes server-side session',
    async () => {
      const res = await authServer.inject({
        method: 'GET',
        url: `/staff/v1/orders?outlet_id=${outA}`,
        headers: {
          Authorization: `Bearer ${validStaffA_Token}`,
        },
      });
      assert.equal(res.statusCode, 200);
      const body = JSON.parse(res.body);
      assert.ok(Array.isArray(body.orders));
    },
  );

  await t.test(
    '17. Protected staff endpoint rejects expired Supabase JWT with 401 jwt_expired',
    async () => {
      const expiredToken = createTestSupabaseJwt(
        {
          sub: validStaffA_SupabaseId,
          session_id: 'a1000000-0000-0000-0000-000000000002',
          exp: Math.floor(Date.now() / 1000) - 100,
        },
        { secret: jwtSecret },
      );

      const res = await authServer.inject({
        method: 'GET',
        url: `/staff/v1/orders?outlet_id=${outA}`,
        headers: {
          Authorization: `Bearer ${expiredToken}`,
        },
      });
      assert.equal(res.statusCode, 401);
      const body = JSON.parse(res.body);
      assert.equal(body.error.code, 'jwt_expired');
      assert.ok(body.trace_id);
    },
  );

  await t.test(
    '18. Protected staff endpoint rejects tampered JWT signature with 401 invalid_jwt_signature',
    async () => {
      const wrongSecretToken = createTestSupabaseJwt(
        {
          sub: validStaffA_SupabaseId,
          session_id: 'a1000000-0000-0000-0000-000000000003',
        },
        { secret: 'wrong_secret_signature_fails_here!' },
      );

      const res = await authServer.inject({
        method: 'GET',
        url: `/staff/v1/orders?outlet_id=${outA}`,
        headers: {
          Authorization: `Bearer ${wrongSecretToken}`,
        },
      });
      assert.equal(res.statusCode, 401);
      const body = JSON.parse(res.body);
      assert.equal(body.error.code, 'invalid_jwt_signature');
      assert.ok(body.trace_id);
    },
  );

  await t.test(
    '19. Protected staff endpoint rejects unknown Supabase user with 401 staff_user_not_found',
    async () => {
      const unknownToken = createTestSupabaseJwt(
        {
          sub: 'e9999999-9999-9999-9999-999999999999',
          session_id: 'a1000000-0000-0000-0000-000000000004',
        },
        { secret: jwtSecret },
      );

      const res = await authServer.inject({
        method: 'GET',
        url: `/staff/v1/orders?outlet_id=${outA}`,
        headers: {
          Authorization: `Bearer ${unknownToken}`,
        },
      });
      assert.equal(res.statusCode, 401);
      const body = JSON.parse(res.body);
      assert.equal(body.error.code, 'staff_user_not_found');
      assert.ok(body.trace_id);
    },
  );

  await t.test(
    '20. Protected staff endpoint rejects deactivated staff account with 401 staff_account_deactivated',
    async () => {
      const deactToken = createTestSupabaseJwt(
        {
          sub: 'e0000000-0000-0000-0000-000000000009',
          session_id: 'a1000000-0000-0000-0000-000000000005',
        },
        { secret: jwtSecret },
      );

      const res = await authServer.inject({
        method: 'GET',
        url: `/staff/v1/orders?outlet_id=${outA}`,
        headers: {
          Authorization: `Bearer ${deactToken}`,
        },
      });
      assert.equal(res.statusCode, 401);
      const body = JSON.parse(res.body);
      assert.equal(body.error.code, 'staff_account_deactivated');
      assert.ok(body.trace_id);
    },
  );

  let activeSessionId;
  await t.test(
    '21. GET /staff/v1/sessions lists authenticated staff member active device sessions',
    async () => {
      const res = await authServer.inject({
        method: 'GET',
        url: '/staff/v1/sessions',
        headers: {
          Authorization: `Bearer ${validStaffA_Token}`,
        },
      });
      assert.equal(res.statusCode, 200);
      const body = JSON.parse(res.body);
      assert.ok(Array.isArray(body.sessions));
      const mySession = body.sessions.find((s) => s.provider_session_id === providerSessionA1);
      assert.ok(mySession);
      assert.equal(mySession.is_current, true);
      assert.equal(mySession.is_active, true);
      assert.ok(mySession.absolute_expires_at);
      activeSessionId = mySession.id;
    },
  );

  await t.test(
    '22. POST /staff/v1/sessions/:id/revoke revokes device session and enforces immediate rejection',
    async () => {
      // 1. Revoke the session
      const revokeRes = await authServer.inject({
        method: 'POST',
        url: `/staff/v1/sessions/${activeSessionId}/revoke`,
        headers: {
          Authorization: `Bearer ${validStaffA_Token}`,
        },
        payload: {
          reason: 'user_logged_out',
        },
      });
      assert.equal(revokeRes.statusCode, 200);
      const revokeBody = JSON.parse(revokeRes.body);
      assert.equal(revokeBody.status, 'revoked');
      assert.equal(revokeBody.session_id, activeSessionId);

      // 2. Subsequent request with the same JWT is immediately rejected with 401 staff_session_revoked
      const rejectedRes = await authServer.inject({
        method: 'GET',
        url: `/staff/v1/orders?outlet_id=${outA}`,
        headers: {
          Authorization: `Bearer ${validStaffA_Token}`,
        },
      });
      assert.equal(rejectedRes.statusCode, 401);
      const rejectedBody = JSON.parse(rejectedRes.body);
      assert.equal(rejectedBody.error.code, 'staff_session_revoked');
      assert.ok(rejectedBody.trace_id);
    },
  );

  await t.test(
    '23. POST /staff/v1/sessions/revoke-all revokes all sessions for staff member',
    async () => {
      // Create new session for device 2
      const device2Token = createTestSupabaseJwt(
        {
          sub: validStaffA_SupabaseId,
          session_id: 'a1000000-0000-0000-0000-000000000006',
        },
        { secret: jwtSecret },
      );

      // Register device 2 session via API
      const req1 = await authServer.inject({
        method: 'GET',
        url: `/staff/v1/orders?outlet_id=${outA}`,
        headers: {
          Authorization: `Bearer ${device2Token}`,
        },
      });
      assert.equal(req1.statusCode, 200);

      // Call revoke-all
      const revokeAllRes = await authServer.inject({
        method: 'POST',
        url: '/staff/v1/sessions/revoke-all',
        headers: {
          Authorization: `Bearer ${device2Token}`,
        },
      });
      assert.equal(revokeAllRes.statusCode, 200);
      const revokeAllBody = JSON.parse(revokeAllRes.body);
      assert.equal(revokeAllBody.status, 'all_sessions_revoked');
      assert(revokeAllBody.revoked_count >= 1);

      // Subsequent call with device 2 token is rejected with 401 staff_session_revoked
      const req2 = await authServer.inject({
        method: 'GET',
        url: `/staff/v1/orders?outlet_id=${outA}`,
        headers: {
          Authorization: `Bearer ${device2Token}`,
        },
      });
      assert.equal(req2.statusCode, 401);
      const req2Body = JSON.parse(req2.body);
      assert.equal(req2Body.error.code, 'staff_session_revoked');
    },
  );

  await t.test(
    '24. Protected staff endpoint rejects JWT with missing session_id with 401 missing_provider_session_id',
    async () => {
      const missingSessionToken = createTestSupabaseJwt(
        {
          sub: validStaffA_SupabaseId,
          session_id: '',
        },
        { secret: jwtSecret },
      );

      const res = await authServer.inject({
        method: 'GET',
        url: `/staff/v1/orders?outlet_id=${outA}`,
        headers: {
          Authorization: `Bearer ${missingSessionToken}`,
        },
      });
      assert.equal(res.statusCode, 401);
      const body = JSON.parse(res.body);
      assert.equal(body.error.code, 'missing_provider_session_id');
      assert.ok(body.trace_id);
    },
  );

  await t.test(
    '25. Protected staff endpoint rejects JWT with non-UUID session_id with 401 invalid_provider_session_id',
    async () => {
      const invalidSessionToken = createTestSupabaseJwt(
        {
          sub: validStaffA_SupabaseId,
          session_id: 'not-a-valid-uuid-session-12345',
        },
        { secret: jwtSecret },
      );

      const res = await authServer.inject({
        method: 'GET',
        url: `/staff/v1/orders?outlet_id=${outA}`,
        headers: {
          Authorization: `Bearer ${invalidSessionToken}`,
        },
      });
      assert.equal(res.statusCode, 401);
      const body = JSON.parse(res.body);
      assert.equal(body.error.code, 'invalid_provider_session_id');
      assert.ok(body.trace_id);
    },
  );

  await t.test(
    '26. Protected staff endpoint rejects account requiring verification with 401 staff_identifier_unverified',
    async () => {
      // Seed account requiring verification
      await db.query('RESET ROLE');
      await db.query(`
        INSERT INTO staff_users (id, tenant_id, email, name, role, is_active, supabase_user_id, is_email_verified, is_phone_verified, requires_verification)
        VALUES ('a0000000-0000-0000-0000-000000000088', '11111111-1111-1111-1111-111111111111', 'unverified-staff@tenant-a.com', 'Unverified Staff', 'Cashier', true, 'e0000000-0000-0000-0000-000000000088', false, false, true);
      `);
      await db.query('SET ROLE asso_app_user');

      const unverifiedToken = createTestSupabaseJwt(
        {
          sub: 'e0000000-0000-0000-0000-000000000088',
          session_id: 'a1000000-0000-0000-0000-000000000088',
        },
        { secret: jwtSecret },
      );

      const res = await authServer.inject({
        method: 'GET',
        url: `/staff/v1/orders?outlet_id=${outA}`,
        headers: {
          Authorization: `Bearer ${unverifiedToken}`,
        },
      });
      assert.equal(res.statusCode, 401);
      const body = JSON.parse(res.body);
      assert.equal(body.error.code, 'staff_identifier_unverified');
      assert.ok(body.trace_id);
    },
  );

  await t.test(
    '27. Passive polling requests (GET /orders) cannot keep session alive past 1-hour idle timeout',
    async () => {
      const idleDeviceSessionId = 'a1000000-0000-0000-0000-000000000099';
      const idleToken = createTestSupabaseJwt(
        {
          sub: validStaffA_SupabaseId,
          session_id: idleDeviceSessionId,
        },
        { secret: jwtSecret },
      );

      // 1. Initial request to create the session
      const initRes = await authServer.inject({
        method: 'GET',
        url: `/staff/v1/orders?outlet_id=${outA}`,
        headers: {
          Authorization: `Bearer ${idleToken}`,
        },
      });
      assert.equal(initRes.statusCode, 200);

      // 2. Simulate 65 minutes of idle time elapsed on database clock
      await db.query('RESET ROLE');
      await db.query(`
        UPDATE staff_sessions
        SET last_activity_at = now() - interval '65 minutes'
        WHERE provider_session_id = '${idleDeviceSessionId}';
      `);
      await db.query('SET ROLE asso_app_user');

      // 3. Passive polling request on GET /orders must fail closed with 401 staff_session_idle_timeout
      const timeoutRes = await authServer.inject({
        method: 'GET',
        url: `/staff/v1/orders?outlet_id=${outA}`,
        headers: {
          Authorization: `Bearer ${idleToken}`,
        },
      });
      assert.equal(timeoutRes.statusCode, 401);
      const timeoutBody = JSON.parse(timeoutRes.body);
      assert.equal(timeoutBody.error.code, 'staff_session_idle_timeout');
      assert.ok(timeoutBody.trace_id);
    },
  );

  await t.test(
    '28. Protected staff endpoint rejects mapped legacy account whose email was falsely set by migration 0002',
    async () => {
      // Simulate a mapped legacy staff account affected by migration 0002 and corrected by migration 0004
      const mappedLegacyStaffId = 'a0000000-0000-0000-0000-000000000077';
      const mappedLegacySupabaseId = 'e0000000-0000-0000-0000-000000000077';
      await db.query('RESET ROLE');
      await db.query(`
        INSERT INTO staff_users (id, tenant_id, email, name, role, is_active, supabase_user_id, is_email_verified, is_phone_verified, requires_verification)
        VALUES ('${mappedLegacyStaffId}', '${tA}', 'legacy-mapped@tenant-a.com', 'Legacy Mapped', 'Cashier', true, '${mappedLegacySupabaseId}', false, false, true);
      `);
      await db.query('SET ROLE asso_app_user');

      const mappedLegacyToken = createTestSupabaseJwt(
        {
          sub: mappedLegacySupabaseId,
          session_id: 'a1000000-0000-0000-0000-000000000077',
        },
        { secret: jwtSecret },
      );

      const res = await authServer.inject({
        method: 'GET',
        url: `/staff/v1/orders?outlet_id=${outA}`,
        headers: {
          Authorization: `Bearer ${mappedLegacyToken}`,
        },
      });
      assert.equal(res.statusCode, 401);
      const body = JSON.parse(res.body);
      assert.equal(body.error.code, 'staff_identifier_unverified');
    },
  );

  await t.test(
    '29. Protected staff endpoint permits mapped legacy account with verified phone after migration 0005',
    async () => {
      // Simulate an active staff account with verified phone under migration 0005
      const phoneVerifiedStaffId = 'a0000000-0000-0000-0000-0000000000b1';
      const phoneVerifiedSupabaseId = 'e0000000-0000-0000-0000-0000000000b1';
      const phoneDeviceSessionId = 'a1000000-0000-0000-0000-0000000000b1';

      await db.query('RESET ROLE');
      await db.query(`
        INSERT INTO staff_users (id, tenant_id, email, phone, name, role, is_active, supabase_user_id, is_email_verified, is_phone_verified, requires_verification)
        VALUES ('${phoneVerifiedStaffId}', '${tA}', 'phone-verified@tenant-a.com', '+919876543288', 'Phone Verified Staff', 'Cashier', true, '${phoneVerifiedSupabaseId}', false, true, false);
      `);
      await db.query(`
        INSERT INTO staff_outlet_assignments (tenant_id, staff_user_id, outlet_id)
        VALUES ('${tA}', '${phoneVerifiedStaffId}', '${outA}');
      `);
      await db.query('SET ROLE asso_app_user');

      const phoneToken = createTestSupabaseJwt(
        {
          sub: phoneVerifiedSupabaseId,
          session_id: phoneDeviceSessionId,
        },
        { secret: jwtSecret },
      );

      const res = await authServer.inject({
        method: 'GET',
        url: `/staff/v1/orders?outlet_id=${outA}`,
        headers: {
          Authorization: `Bearer ${phoneToken}`,
        },
      });
      assert.equal(
        res.statusCode,
        200,
        'Staff member with verified phone must authenticate successfully',
      );
      const body = JSON.parse(res.body);
      assert.ok(Array.isArray(body.orders));
    },
  );

  // ---------------------------------------------------------------------------
  // Phase 2D.1: Staff Order Cancellation HTTP Integration Tests (Tests 30 - 39)
  // ---------------------------------------------------------------------------

  // Seed RBAC and approval policies for Phase 2D.1 HTTP tests
  await db.query('RESET ROLE');
  const roleTemplateId = 'd1111111-1111-1111-1111-111111111111';
  await db.query(`
    INSERT INTO role_templates (id, tenant_id, role_name, role_type, is_enabled)
    VALUES ('${roleTemplateId}', '${tA}', 'Order Cancellation Manager', 'manager', true)
    ON CONFLICT DO NOTHING;
  `);

  await db.query(`
    INSERT INTO role_permissions (tenant_id, role_template_id, permission_id) VALUES
      ('${tA}', '${roleTemplateId}', 'orders.cancel')
    ON CONFLICT DO NOTHING;
  `);

  await db.query(`
    INSERT INTO staff_role_assignments (tenant_id, staff_user_id, role_template_id, outlet_id, status)
    VALUES ('${tA}', 'a0000000-0000-0000-0000-000000000001', '${roleTemplateId}', '${outA}', 'active')
    ON CONFLICT DO NOTHING;
  `);

  // Approval Policy for 'orders.cancel' at Outlet A1: threshold = 20000 paise (200 INR)
  await db.query(`
    INSERT INTO approval_policies (id, tenant_id, outlet_id, action_type, required_permission, threshold_amount_paise, currency, expiry_minutes, is_enabled)
    VALUES ('e1111111-1111-1111-1111-111111111111', '${tA}', '${outA}', 'orders.cancel', 'orders.cancel', 20000, 'INR', 15, true)
    ON CONFLICT DO NOTHING;
  `);
  await db.query('SET ROLE asso_app_user');

  // Create an active session and JWT specifically for cancel tests (since test 23 revoked previous sessions)
  const staffSessionCancelId = crypto.randomUUID();
  const cancelStaffToken = createTestSupabaseJwt(
    {
      sub: validStaffA_SupabaseId,
      session_id: staffSessionCancelId,
      email: 'staff@tenant-a.com',
    },
    { secret: jwtSecret },
  );

  // Helper to insert test orders directly via SQL
  async function createHttpTestOrder(opts = {}) {
    await db.query('RESET ROLE');
    const orderId = opts.id || crypto.randomUUID();
    const tenantId = opts.tenantId || tA;
    const outletId = opts.outletId || outA;
    const contextId = opts.contextId || ctxA;
    const status = opts.status || 'AwaitingStaffAcceptance';
    const subtotal = opts.subtotalPaise || 10000;
    const total = opts.totalPaise || subtotal;
    const billId = opts.billId || null;
    const sessionId = opts.sessionId || null;
    const dailyNumber =
      opts.dailyNumber !== undefined ? opts.dailyNumber : status === 'Released' ? 1 : null;
    const businessDate =
      opts.businessDate !== undefined
        ? opts.businessDate
        : status === 'Released'
          ? '2026-11-03'
          : null;
    const releasedAt =
      opts.releasedAt !== undefined
        ? opts.releasedAt
        : status === 'Released'
          ? new Date().toISOString()
          : null;

    await db.query(`
      INSERT INTO orders (
        id, tenant_id, outlet_id, context_id, status, subtotal_paise, tax_paise, total_paise, tracking_token,
        bill_id, session_id, daily_order_number, business_date, released_at
      ) VALUES (
        '${orderId}', '${tenantId}', '${outletId}', '${contextId}', '${status}',
        ${subtotal}, 0, ${total}, 'track-${orderId}',
        ${billId ? `'${billId}'` : 'NULL'},
        ${sessionId ? `'${sessionId}'` : 'NULL'},
        ${dailyNumber !== null ? dailyNumber : 'NULL'},
        ${businessDate ? `'${businessDate}'` : 'NULL'},
        ${releasedAt ? `'${releasedAt}'` : 'NULL'}
      );
    `);
    await db.query('SET ROLE asso_app_user');
    return orderId;
  }

  await t.test(
    '30. POST /staff/v1/orders/:id/cancel without authentication token returns 401 staff_session_required',
    async () => {
      const orderId = await createHttpTestOrder();
      const res = await authServer.inject({
        method: 'POST',
        url: `/staff/v1/orders/${orderId}/cancel`,
        payload: { reason: 'No auth' },
      });
      assert.equal(res.statusCode, 401);
      const body = JSON.parse(res.body);
      assert.equal(body.error.code, 'staff_session_required');
    },
  );

  await t.test(
    '31. POST /staff/v1/orders/:id/cancel with staff member lacking orders.cancel permission returns 403',
    async () => {
      // Staff member with verified phone exists but has no role assignment granting orders.cancel
      const phoneToken = createTestSupabaseJwt(
        {
          sub: 'e0000000-0000-0000-0000-0000000000b1',
          session_id: 'a1000000-0000-0000-0000-0000000000b1',
        },
        { secret: jwtSecret },
      );
      const orderId = await createHttpTestOrder();
      const res = await authServer.inject({
        method: 'POST',
        url: `/staff/v1/orders/${orderId}/cancel`,
        headers: { Authorization: `Bearer ${phoneToken}` },
        payload: { reason: 'Unauthorized attempt' },
      });
      assert.equal(res.statusCode, 403);
      const body = JSON.parse(res.body);
      assert.equal(body.error.code, 'permission_denied');
    },
  );

  await t.test(
    '32. POST /staff/v1/orders/:id/cancel with staff out of outlet scope returns 403 outlet_scope_denied',
    async () => {
      // Order is at Outlet A2, but Staff A's role assignment is only for Outlet A1
      const orderIdAtA2 = await createHttpTestOrder({ outletId: outA2, contextId: ctxA2 });
      const res = await authServer.inject({
        method: 'POST',
        url: `/staff/v1/orders/${orderIdAtA2}/cancel`,
        headers: { Authorization: `Bearer ${cancelStaffToken}` },
        payload: { reason: 'Cross outlet attempt' },
      });
      assert.equal(res.statusCode, 403);
      const body = JSON.parse(res.body);
      assert.equal(body.error.code, 'outlet_scope_denied');
    },
  );

  await t.test(
    '33. POST /staff/v1/orders/:id/cancel on cross-tenant order returns 404 order_not_found',
    async () => {
      // Order belongs to Tenant B
      const orderIdTenantB = await createHttpTestOrder({
        tenantId: tB,
        outletId: outB,
        contextId: ctxB,
      });
      const res = await authServer.inject({
        method: 'POST',
        url: `/staff/v1/orders/${orderIdTenantB}/cancel`,
        headers: { Authorization: `Bearer ${cancelStaffToken}` },
        payload: { reason: 'Cross tenant attempt' },
      });
      assert.equal(res.statusCode, 404);
      const body = JSON.parse(res.body);
      assert.equal(body.error.code, 'order_not_found');
    },
  );

  await t.test(
    '34. POST /staff/v1/orders/:id/cancel on bill-linked order returns 409 cancellation_requires_billing_resolution',
    async () => {
      await db.query('RESET ROLE');
      const testCtxId = crypto.randomUUID();
      await db.query(`
        INSERT INTO service_contexts (id, tenant_id, outlet_id, label, context_type, uses_table_session, context_generation, is_active)
        VALUES ('${testCtxId}', '${tA}', '${outA}', 'Table 34', 'DineIn', true, 1, true);
      `);

      const testSessionId = crypto.randomUUID();
      const testBillId = crypto.randomUUID();
      await db.query(`
        INSERT INTO table_sessions (id, tenant_id, outlet_id, context_id, status)
        VALUES ('${testSessionId}', '${tA}', '${outA}', '${testCtxId}', 'Open');
      `);
      await db.query(`
        INSERT INTO bills (id, tenant_id, outlet_id, session_id, subtotal_paise, tax_paise, total_payable_paise, status)
        VALUES ('${testBillId}', '${tA}', '${outA}', '${testSessionId}', 15000, 0, 15000, 'Open');
      `);
      await db.query('SET ROLE asso_app_user');

      const billLinkedOrderId = await createHttpTestOrder({
        contextId: testCtxId,
        status: 'Released',
        billId: testBillId,
        sessionId: testSessionId,
        dailyNumber: 777,
      });

      const res = await authServer.inject({
        method: 'POST',
        url: `/staff/v1/orders/${billLinkedOrderId}/cancel`,
        headers: { Authorization: `Bearer ${cancelStaffToken}` },
        payload: { reason: 'Attempt bill linked cancellation' },
      });
      assert.equal(res.statusCode, 409);
      const body = JSON.parse(res.body);
      assert.equal(body.error.code, 'cancellation_requires_billing_resolution');

      // Invariant: Verify bill and session are unchanged
      await db.query('RESET ROLE');
      const billCheck = (await db.query(`SELECT status FROM bills WHERE id = '${testBillId}'`))
        .rows[0];
      assert.equal(billCheck.status, 'Open');
      await db.query('SET ROLE asso_app_user');
    },
  );

  await t.test(
    '35. POST /staff/v1/orders/:id/cancel below threshold executes direct cancellation (200 OK)',
    async () => {
      // Order amount 12000 paise (< 20000 paise policy threshold)
      const directOrderId = await createHttpTestOrder({ subtotalPaise: 12000, totalPaise: 12000 });
      const idempotencyKey = `idem-direct-http-${directOrderId}`;

      const res = await authServer.inject({
        method: 'POST',
        url: `/staff/v1/orders/${directOrderId}/cancel`,
        headers: {
          Authorization: `Bearer ${cancelStaffToken}`,
          'Idempotency-Key': idempotencyKey,
        },
        payload: { reason: 'Customer changed mind before preparation' },
      });
      assert.equal(res.statusCode, 200);
      const body = JSON.parse(res.body);
      assert.equal(body.status, 'cancelled');
      assert.equal(body.order_id, directOrderId);
      assert.ok(body.terminal_at);

      // Verify DB state
      await db.query('RESET ROLE');
      const dbRow = (
        await db.query(`SELECT status, terminal_at FROM orders WHERE id = '${directOrderId}'`)
      ).rows[0];
      assert.equal(dbRow.status, 'Cancelled');
      assert.ok(dbRow.terminal_at);

      // Verify audit trail
      const auditRes = await db.query(`
        SELECT action, target_id FROM role_audit_logs WHERE target_id = '${directOrderId}' AND action = 'order_cancelled'
      `);
      assert.equal(auditRes.rows.length, 1);
      await db.query('SET ROLE asso_app_user');
    },
  );

  await t.test(
    '36. POST /staff/v1/orders/:id/cancel identical idempotency retry returns cached 200 response',
    async () => {
      const directOrderId = await createHttpTestOrder({ subtotalPaise: 10000, totalPaise: 10000 });
      const idempotencyKey = `idem-cached-200-${directOrderId}`;

      // First call
      const res1 = await authServer.inject({
        method: 'POST',
        url: `/staff/v1/orders/${directOrderId}/cancel`,
        headers: {
          Authorization: `Bearer ${cancelStaffToken}`,
          'Idempotency-Key': idempotencyKey,
        },
        payload: { reason: 'Mistake by cashier' },
      });
      assert.equal(res1.statusCode, 200);

      // Identical retry
      const res2 = await authServer.inject({
        method: 'POST',
        url: `/staff/v1/orders/${directOrderId}/cancel`,
        headers: {
          Authorization: `Bearer ${cancelStaffToken}`,
          'Idempotency-Key': idempotencyKey,
        },
        payload: { reason: 'Mistake by cashier' },
      });
      assert.equal(res2.statusCode, 200);
      assert.deepEqual(JSON.parse(res2.body), JSON.parse(res1.body));
    },
  );

  await t.test(
    '37. POST /staff/v1/orders/:id/cancel differing payload with same idempotency key returns 409 conflict',
    async () => {
      const directOrderId = await createHttpTestOrder({ subtotalPaise: 10000, totalPaise: 10000 });
      const idempotencyKey = `idem-conflict-${directOrderId}`;

      const res1 = await authServer.inject({
        method: 'POST',
        url: `/staff/v1/orders/${directOrderId}/cancel`,
        headers: {
          Authorization: `Bearer ${cancelStaffToken}`,
          'Idempotency-Key': idempotencyKey,
        },
        payload: { reason: 'First payload' },
      });
      assert.equal(res1.statusCode, 200);

      // Differing payload with same key
      const res2 = await authServer.inject({
        method: 'POST',
        url: `/staff/v1/orders/${directOrderId}/cancel`,
        headers: {
          Authorization: `Bearer ${cancelStaffToken}`,
          'Idempotency-Key': idempotencyKey,
        },
        payload: { reason: 'Different payload with same key' },
      });
      assert.equal(res2.statusCode, 409);
      const body = JSON.parse(res2.body);
      assert.equal(body.error.code, 'idempotency_conflict');
    },
  );

  await t.test(
    '38. POST /staff/v1/orders/:id/cancel above threshold returns 202 Accepted (approval required)',
    async () => {
      // Order amount 25000 paise (>= 20000 paise policy threshold)
      const highValOrderId = await createHttpTestOrder({ subtotalPaise: 25000, totalPaise: 25000 });
      const idempotencyKey = `idem-appr-req-${highValOrderId}`;

      const res = await authServer.inject({
        method: 'POST',
        url: `/staff/v1/orders/${highValOrderId}/cancel`,
        headers: {
          Authorization: `Bearer ${cancelStaffToken}`,
          'Idempotency-Key': idempotencyKey,
        },
        payload: { reason: 'Large order entered by mistake' },
      });
      assert.equal(res.statusCode, 202);
      const body = JSON.parse(res.body);
      assert.equal(body.status, 'approval_required');
      assert.equal(body.action_type, 'orders.cancel');
      assert.ok(body.approval_request_id);

      // Verify order remains uncancelled in DB
      await db.query('RESET ROLE');
      const orderCheck = (
        await db.query(`SELECT status FROM orders WHERE id = '${highValOrderId}'`)
      ).rows[0];
      assert.equal(
        orderCheck.status,
        'AwaitingStaffAcceptance',
        'Order must remain uncancelled while approval is pending',
      );
      await db.query('SET ROLE asso_app_user');
    },
  );

  await t.test(
    '39. POST /staff/v1/orders/:id/cancel identical idempotency retry for approval returns cached 202',
    async () => {
      const highValOrderId = await createHttpTestOrder({ subtotalPaise: 30000, totalPaise: 30000 });
      const idempotencyKey = `idem-appr-cached-${highValOrderId}`;

      const res1 = await authServer.inject({
        method: 'POST',
        url: `/staff/v1/orders/${highValOrderId}/cancel`,
        headers: {
          Authorization: `Bearer ${cancelStaffToken}`,
          'Idempotency-Key': idempotencyKey,
        },
        payload: { reason: 'High value cancel' },
      });
      assert.equal(res1.statusCode, 202);

      const res2 = await authServer.inject({
        method: 'POST',
        url: `/staff/v1/orders/${highValOrderId}/cancel`,
        headers: {
          Authorization: `Bearer ${cancelStaffToken}`,
          'Idempotency-Key': idempotencyKey,
        },
        payload: { reason: 'High value cancel' },
      });
      assert.equal(res2.statusCode, 202);
      assert.deepEqual(JSON.parse(res2.body), JSON.parse(res1.body));
    },
  );

  // ---------------------------------------------------------------------------
  // Phase 2D.2: Menu Price Modification HTTP Integration Tests (Tests 40 - 48)
  // ---------------------------------------------------------------------------

  // Seed permissions and roles for menu pricing tests
  await db.query('RESET ROLE');
  const menuMasterRoleId = 'd2222222-2222-2222-2222-222222222222';
  const menuOutletRoleId = 'd3333333-3333-3333-3333-333333333333';
  await db.query(`
    INSERT INTO role_templates (id, tenant_id, role_name, role_type, is_enabled)
    VALUES 
      ('${menuMasterRoleId}', '${tA}', 'Master Pricing Admin', 'manager', true),
      ('${menuOutletRoleId}', '${tA}', 'Outlet Pricing Admin', 'manager', true)
    ON CONFLICT DO NOTHING;
  `);

  await db.query(`
    INSERT INTO role_permissions (tenant_id, role_template_id, permission_id) VALUES
      ('${tA}', '${menuMasterRoleId}', 'menu.price.update'),
      ('${tA}', '${menuOutletRoleId}', 'menu.price.override')
    ON CONFLICT DO NOTHING;
  `);

  await db.query(`
    INSERT INTO staff_role_assignments (tenant_id, staff_user_id, role_template_id, outlet_id, status)
    VALUES 
      ('${tA}', 'a0000000-0000-0000-0000-000000000001', '${menuMasterRoleId}', NULL, 'active'),
      ('${tA}', 'a0000000-0000-0000-0000-000000000001', '${menuOutletRoleId}', '${outA}', 'active')
    ON CONFLICT DO NOTHING;
  `);

  // Approval Policy for 'menu.price.update': threshold = 50000 paise
  await db.query(`
    INSERT INTO approval_policies (id, tenant_id, outlet_id, action_type, required_permission, threshold_amount_paise, currency, expiry_minutes, is_enabled)
    VALUES ('e2222222-2222-2222-2222-222222222222', '${tA}', NULL, 'menu.price.update', 'menu.price.update', 50000, 'INR', 15, true)
    ON CONFLICT DO NOTHING;
  `);

  // Approval Policy for 'menu.price.override' at Outlet A1: threshold = 60000 paise
  await db.query(`
    INSERT INTO approval_policies (id, tenant_id, outlet_id, action_type, required_permission, threshold_amount_paise, currency, expiry_minutes, is_enabled)
    VALUES ('e3333333-3333-3333-3333-333333333333', '${tA}', '${outA}', 'menu.price.override', 'menu.price.override', 60000, 'INR', 15, true)
    ON CONFLICT DO NOTHING;
  `);

  // Create an active session and token for menu admin tests
  const menuStaffSessionId = crypto.randomUUID();
  await db.query(`
    INSERT INTO staff_sessions (id, tenant_id, staff_user_id, provider_session_id, authenticated_at, last_activity_at, absolute_expires_at)
    VALUES ('${menuStaffSessionId}', '${tA}', 'a0000000-0000-0000-0000-000000000001', 'prov-menu-session', now(), now(), now() + interval '12 hours');
  `);
  await db.query('SET ROLE asso_app_user');

  const menuStaffToken = createTestSupabaseJwt(
    {
      sub: validStaffA_SupabaseId,
      session_id: menuStaffSessionId,
      email: 'staff@tenant-a.com',
    },
    { secret: jwtSecret },
  );

  await t.test(
    '40. PUT /staff/v1/menu/items/:id/price below threshold executes direct update (200 OK)',
    async () => {
      const res = await authServer.inject({
        method: 'PUT',
        url: `/staff/v1/menu/items/${itemA}/price`,
        headers: {
          Authorization: `Bearer ${menuStaffToken}`,
          'Idempotency-Key': `idem-price-direct-${itemA}`,
        },
        payload: { new_price_paise: 35000 },
      });
      assert.equal(res.statusCode, 200);
      const body = JSON.parse(res.body);
      assert.equal(body.status, 'updated');
      assert.equal(body.new_master_price_paise, 35000);
      assert.equal(body.previous_master_price_paise, 25000);

      // Verify in DB
      await db.query('RESET ROLE');
      const itemRow = (
        await db.query(`SELECT master_price_paise FROM menu_items WHERE id = '${itemA}'`)
      ).rows[0];
      assert.equal(Number(itemRow.master_price_paise), 35000);
      await db.query('SET ROLE asso_app_user');
    },
  );

  await t.test(
    '41. PUT /staff/v1/menu/items/:id/price with invalid price returns 400 invalid_price',
    async () => {
      const res = await authServer.inject({
        method: 'PUT',
        url: `/staff/v1/menu/items/${itemA}/price`,
        headers: { Authorization: `Bearer ${menuStaffToken}` },
        payload: { new_price_paise: -100 },
      });
      assert.equal(res.statusCode, 400);
      const body = JSON.parse(res.body);
      assert.equal(body.error.code, 'invalid_price');
    },
  );

  await t.test(
    '42. PUT /staff/v1/menu/items/:id/price at/above threshold creates approval request (202 Accepted)',
    async () => {
      const res = await authServer.inject({
        method: 'PUT',
        url: `/staff/v1/menu/items/${itemA}/price`,
        headers: {
          Authorization: `Bearer ${menuStaffToken}`,
          'Idempotency-Key': `idem-price-appr-${itemA}`,
        },
        payload: { new_price_paise: 55000 },
      });
      assert.equal(res.statusCode, 202);
      const body = JSON.parse(res.body);
      assert.equal(body.status, 'approval_required');
      assert.equal(body.action_type, 'menu.price.update');
      assert.ok(body.approval_request_id);

      // Verify master price in DB did not change
      await db.query('RESET ROLE');
      const itemRow = (
        await db.query(`SELECT master_price_paise FROM menu_items WHERE id = '${itemA}'`)
      ).rows[0];
      assert.equal(Number(itemRow.master_price_paise), 35000, 'Price remains 35000 pending approval');
      await db.query('SET ROLE asso_app_user');
    },
  );

  await t.test(
    '43. PUT /staff/v1/outlets/:outletId/menu/items/:id/override-price creates override (200 OK)',
    async () => {
      const res = await authServer.inject({
        method: 'PUT',
        url: `/staff/v1/outlets/${outA}/menu/items/${itemA}/override-price`,
        headers: {
          Authorization: `Bearer ${menuStaffToken}`,
          'Idempotency-Key': `idem-override-create-${itemA}`,
        },
        payload: { override_price_paise: 42000 },
      });
      assert.equal(res.statusCode, 200);
      const body = JSON.parse(res.body);
      assert.equal(body.status, 'overridden');
      assert.equal(body.operation, 'create');
      assert.equal(body.new_override_price_paise, 42000);
      assert.equal(body.effective_price_paise, 42000);

      // Check database reflects override
      await db.query('RESET ROLE');
      const overrideRow = (
        await db.query(
          `SELECT override_price_paise FROM menu_item_outlet_overrides WHERE tenant_id = '${tA}' AND outlet_id = '${outA}' AND menu_item_id = '${itemA}'`,
        )
      ).rows[0];
      assert.equal(Number(overrideRow.override_price_paise), 42000);
      await db.query('SET ROLE asso_app_user');
    },
  );

  await t.test(
    '44. PUT /staff/v1/outlets/:outletId/menu/items/:id/override-price updates override (200 OK)',
    async () => {
      const res = await authServer.inject({
        method: 'PUT',
        url: `/staff/v1/outlets/${outA}/menu/items/${itemA}/override-price`,
        headers: {
          Authorization: `Bearer ${menuStaffToken}`,
          'Idempotency-Key': `idem-override-upd-${itemA}`,
        },
        payload: { override_price_paise: 45000 },
      });
      assert.equal(res.statusCode, 200);
      const body = JSON.parse(res.body);
      assert.equal(body.status, 'overridden');
      assert.equal(body.operation, 'update');
      assert.equal(body.previous_override_price_paise, 42000);
      assert.equal(body.new_override_price_paise, 45000);
      assert.equal(body.effective_price_paise, 45000);
    },
  );

  await t.test(
    '45. DELETE /staff/v1/outlets/:outletId/menu/items/:id/override-price removes override (200 OK)',
    async () => {
      const res = await authServer.inject({
        method: 'DELETE',
        url: `/staff/v1/outlets/${outA}/menu/items/${itemA}/override-price`,
        headers: {
          Authorization: `Bearer ${menuStaffToken}`,
          'Idempotency-Key': `idem-override-rem-${itemA}`,
        },
      });
      assert.equal(res.statusCode, 200);
      const body = JSON.parse(res.body);
      assert.equal(body.status, 'override_removed');
      assert.equal(body.operation, 'remove');
      assert.equal(body.new_override_price_paise, null);
      assert.equal(body.effective_price_paise, 35000); // Restored master price

      // Check database reflects removed override (set to null)
      await db.query('RESET ROLE');
      const clearedRow = (
        await db.query(
          `SELECT override_price_paise FROM menu_item_outlet_overrides WHERE tenant_id = '${tA}' AND outlet_id = '${outA}' AND menu_item_id = '${itemA}'`,
        )
      ).rows[0];
      assert.equal(clearedRow.override_price_paise, null);
      await db.query('SET ROLE asso_app_user');
    },
  );

  await t.test(
    '46. PUT /staff/v1/outlets/:outletId/menu/items/:id/override-price cross-outlet authorization denied (403)',
    async () => {
      // Staff A is assigned to Outlet A1, not Outlet A2
      const res = await authServer.inject({
        method: 'PUT',
        url: `/staff/v1/outlets/${outA2}/menu/items/${itemA}/override-price`,
        headers: { Authorization: `Bearer ${menuStaffToken}` },
        payload: { override_price_paise: 40000 },
      });
      assert.equal(res.statusCode, 403);
    },
  );

  await t.test(
    '47. PUT /staff/v1/outlets/:outletId/menu/items/:id/override-price at/above threshold triggers 202 approval',
    async () => {
      const res = await authServer.inject({
        method: 'PUT',
        url: `/staff/v1/outlets/${outA}/menu/items/${itemA}/override-price`,
        headers: {
          Authorization: `Bearer ${menuStaffToken}`,
          'Idempotency-Key': `idem-override-appr-${itemA}`,
        },
        payload: { override_price_paise: 75000 }, // >= 60000 threshold
      });
      assert.equal(res.statusCode, 202);
      const body = JSON.parse(res.body);
      assert.equal(body.status, 'approval_required');
      assert.equal(body.action_type, 'menu.price.override');
      assert.ok(body.approval_request_id);
    },
  );

  await t.test(
    '48. PUT /staff/v1/menu/items/:id/price differing payload with same idempotency key returns 409 conflict',
    async () => {
      const key = `idem-conflict-test-${itemA}`;
      const res1 = await authServer.inject({
        method: 'PUT',
        url: `/staff/v1/menu/items/${itemA}/price`,
        headers: {
          Authorization: `Bearer ${menuStaffToken}`,
          'Idempotency-Key': key,
        },
        payload: { new_price_paise: 36000 },
      });
      assert.equal(res1.statusCode, 200);

      const res2 = await authServer.inject({
        method: 'PUT',
        url: `/staff/v1/menu/items/${itemA}/price`,
        headers: {
          Authorization: `Bearer ${menuStaffToken}`,
          'Idempotency-Key': key,
        },
        payload: { new_price_paise: 38000 },
      });
      assert.equal(res2.statusCode, 409);
      const body = JSON.parse(res2.body);
      assert.equal(body.error.code, 'idempotency_conflict');
    },
  );
});
