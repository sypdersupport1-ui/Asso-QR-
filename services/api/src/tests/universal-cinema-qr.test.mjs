/**
 * services/api/src/tests/universal-cinema-qr.test.mjs
 *
 * PO-DIR-ASSO-DEV-DAY-1-UNIVERSAL-CINEMA-ORDERING-01
 * Verifies:
 * 1. Migration 0031_cinema_universal_qr.sql schema, constraints, grants, and fail-closed RLS under asso_app_user.
 * 2. Public universal cinema discovery (GET /customer/v1/universal/cinemas) filtering out restaurant/inactive outlets/screens.
 * 3. Strict seat normalization & validation, plus inactive/cross-outlet tampering rejection.
 * 4. Universal session issuance & reuse (POST /customer/v1/universal/session) with HttpOnly cookie.
 * 5. Mandatory 2-customer concurrent isolation (Screen 1 Seat A5 vs Screen 2 Seat D7) + body-tampering immunity.
 * 6. Staff order view & KDS ticket projection (screenLabel, seatNumber, fulfillmentMode).
 * 7. Completing Customer A's order does NOT increment context_generation or invalidate Customer B's session.
 * 8. Existing restaurant QR workflow remains unaffected (null cinema destination fields).
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { sql } from 'drizzle-orm';
import Fastify from 'fastify';
import { customerRoutes } from '../modules/customer/customer.routes.ts';
import { adminRoutes } from '../modules/staff/admin.routes.ts';
import { registerErrorHandler } from '../plugins/error-handler.ts';
import { listStaffOrders, acceptStaffOrderAtomic, acceptSeatDeliveryHandoverOperation, deliverSeatOrderOperation } from '../domain/staff-order-service.ts';
import { updateOutletOperation } from '../domain/admin-service.ts';
import { recordPaymentOperation, calculateBillFinancialSummary } from '../domain/payment-service.ts';
import { settleBillOperation } from '../domain/settlement-service.ts';
import { provisionDefaultFinanceRolePermissions } from '../domain/rbac-service.ts';
import {
  listKitchenTicketsOperation,
  getKitchenTicketByIdAtomic,
  bumpKitchenTicketOperation,
  handoverKitchenTicketOperation,
} from '../domain/kitchen-service.ts';
import { createServiceContextOperation, getServiceContextQrOperation } from '../domain/context-service.ts';
import { resolveQrContext } from '../domain/qr-resolver.ts';
import { withStaffTenantTransaction } from '../../../../packages/db/src/infra/transaction-context.ts';

const MIGRATIONS_DIR = path.resolve('packages/db/migrations');
const JOURNAL_PATH = path.join(MIGRATIONS_DIR, 'meta', '_journal.json');

const TENANT_CINEMA = '94000000-0000-4000-8000-000000000001';
const TENANT_SUSPENDED = '94000000-0000-4000-8000-000000000002';
const OUTLET_CINEMA_ACTIVE = '94100000-0000-4000-8000-000000000001';
const OUTLET_RESTAURANT = '94100000-0000-4000-8000-000000000002';
const OUTLET_CINEMA_INACTIVE = '94100000-0000-4000-8000-000000000003';
const OUTLET_SUSPENDED_TENANT = '94100000-0000-4000-8000-000000000004';

const SCREEN_1_ID = '94200000-0000-4000-8000-000000000001';
const SCREEN_2_ID = '94200000-0000-4000-8000-000000000002';
const SCREEN_INACTIVE_ID = '94200000-0000-4000-8000-000000000003';
const SCREEN_OTHER_OUTLET_ID = '94200000-0000-4000-8000-000000000004';

const STAFF_ID = '94300000-0000-4000-8000-000000000001';
const STATION_ID = '94400000-0000-4000-8000-000000000001';
const CATEGORY_ID = '94500000-0000-4000-8000-000000000001';
const ITEM_POPCORN_ID = '94600000-0000-4000-8000-000000000001';
const ITEM_COLA_ID = '94600000-0000-4000-8000-000000000002';

const STAFF_PRINCIPAL = {
  userId: STAFF_ID,
  sessionId: '94800000-0000-4000-8000-000000000001',
  tenantId: TENANT_CINEMA,
  role: 'Manager',
  name: 'Cinema Manager',
  email: 'manager@cinema.local',
  roles: ['BusinessOwner'],
  dynamicRoleAssignments: [
    {
      roleTemplateId: '94700000-0000-4000-8000-000000000001',
      roleName: 'BusinessOwner',
      roleType: 'system',
      isSystemTemplate: true,
      outletId: null,
    },
  ],
};

function extractCookieValue(setCookieHeader, name) {
  const raw = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  if (!raw) return null;
  const match = raw.match(new RegExp(`${name}=([^;]+)`));
  return match ? match[1] : null;
}

describe('Universal Cinema QR Ordering (Migration 0031 & E2E Flow)', () => {
  let pg;
  let adminDb;
  let appDb;
  let app;
  let prevSp11;
  let restaurantQrToken;

  before(async () => {
    prevSp11 = process.env.SP11_GUEST_SESSION_ENABLED;
    process.env.SP11_GUEST_SESSION_ENABLED = 'true';

    pg = new PGlite();
    adminDb = drizzle(pg);

    // Bootstrap roles needed by migrations
    await pg.exec(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
          CREATE ROLE asso_app_user NOLOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
        END IF;
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN
          CREATE ROLE authenticated NOLOGIN;
        END IF;
      END $$;
    `);

    const journal = JSON.parse(fs.readFileSync(JOURNAL_PATH, 'utf8'));
    for (const entry of journal.entries) {
      const sqlContent = fs.readFileSync(path.join(MIGRATIONS_DIR, `${entry.tag}.sql`), 'utf8');
      await pg.exec(sqlContent);
    }

    // Seed tenants, outlets, screens, staff, kitchen station, and menu items
    await pg.exec(`
      INSERT INTO tenants (id, name, slug, status) VALUES
        ('${TENANT_CINEMA}', 'Starlight Cinemas', 'starlight-cinemas', 'Active'),
        ('${TENANT_SUSPENDED}', 'Closed Cinemas', 'closed-cinemas', 'Suspended');

      INSERT INTO outlets (id, tenant_id, name, timezone, currency, kds_handover_mode, universal_cinema_enabled, is_active) VALUES
        ('${OUTLET_CINEMA_ACTIVE}', '${TENANT_CINEMA}', 'Starlight IMAX Mumbai', 'Asia/Kolkata', 'INR', 'STATION_DIRECT', true, true),
        ('${OUTLET_RESTAURANT}', '${TENANT_CINEMA}', 'Starlight Bistro Cafe', 'Asia/Kolkata', 'INR', 'STATION_DIRECT', false, true),
        ('${OUTLET_CINEMA_INACTIVE}', '${TENANT_CINEMA}', 'Starlight Old Wing', 'Asia/Kolkata', 'INR', 'STATION_DIRECT', true, false),
        ('${OUTLET_SUSPENDED_TENANT}', '${TENANT_SUSPENDED}', 'Closed Multiplex', 'Asia/Kolkata', 'INR', 'STATION_DIRECT', true, true);

      INSERT INTO cinema_screens (id, tenant_id, outlet_id, screen_code, screen_label, is_active) VALUES
        ('${SCREEN_1_ID}', '${TENANT_CINEMA}', '${OUTLET_CINEMA_ACTIVE}', 'SCR-1', 'Screen 1', true),
        ('${SCREEN_2_ID}', '${TENANT_CINEMA}', '${OUTLET_CINEMA_ACTIVE}', 'SCR-2', 'Screen 2 (IMAX)', true),
        ('${SCREEN_INACTIVE_ID}', '${TENANT_CINEMA}', '${OUTLET_CINEMA_ACTIVE}', 'SCR-3', 'Screen 3 (Maintenance)', false),
        ('${SCREEN_OTHER_OUTLET_ID}', '${TENANT_SUSPENDED}', '${OUTLET_SUSPENDED_TENANT}', 'SCR-9', 'Screen 9', true);

      INSERT INTO kitchen_stations (id, tenant_id, outlet_id, station_code, station_name, is_active) VALUES
        ('${STATION_ID}', '${TENANT_CINEMA}', '${OUTLET_CINEMA_ACTIVE}', 'SNACK', 'Snack Bar', true),
        ('94400000-0000-4000-8000-000000000002', '${TENANT_CINEMA}', '${OUTLET_RESTAURANT}', 'CAFE', 'Cafe Bar', true);

      UPDATE outlets SET primary_kitchen_station_id = '${STATION_ID}'
      WHERE id = '${OUTLET_CINEMA_ACTIVE}';
      UPDATE outlets SET primary_kitchen_station_id = '94400000-0000-4000-8000-000000000002'
      WHERE id = '${OUTLET_RESTAURANT}';

      INSERT INTO staff_users (id, tenant_id, name, email, role, is_active, is_email_verified, requires_verification) VALUES
        ('${STAFF_ID}', '${TENANT_CINEMA}', 'Cinema Manager', 'manager@cinema.local', 'Manager', true, true, false);

      INSERT INTO staff_outlet_assignments (tenant_id, staff_user_id, outlet_id) VALUES
        ('${TENANT_CINEMA}', '${STAFF_ID}', '${OUTLET_CINEMA_ACTIVE}'),
        ('${TENANT_CINEMA}', '${STAFF_ID}', '${OUTLET_RESTAURANT}');

      INSERT INTO staff_operator_credentials (tenant_id, staff_user_id, pin_hash, pin_salt) VALUES
        ('${TENANT_CINEMA}', '${STAFF_ID}', '${crypto.scryptSync('1234', 'qr-test-salt', 64).toString('hex')}', 'qr-test-salt');

      INSERT INTO staff_sessions (id, tenant_id, staff_user_id, provider_session_id, authenticated_at, last_activity_at, absolute_expires_at) VALUES
        ('94800000-0000-4000-8000-000000000001', '${TENANT_CINEMA}', '${STAFF_ID}', 'prov-sess-cinema-1', NOW(), NOW(), NOW() + INTERVAL '12 hours');

      INSERT INTO menu_categories (id, tenant_id, name, display_order, is_active) VALUES
        ('${CATEGORY_ID}', '${TENANT_CINEMA}', 'Cinema Snacks', 1, true);

      INSERT INTO menu_items (id, tenant_id, category_id, name, master_price_paise, is_active) VALUES
        ('${ITEM_POPCORN_ID}', '${TENANT_CINEMA}', '${CATEGORY_ID}', 'Large Caramel Popcorn', 35000, true),
        ('${ITEM_COLA_ID}', '${TENANT_CINEMA}', '${CATEGORY_ID}', 'Chilled Cola 500ml', 18000, true);
    `);

    await adminDb.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${TENANT_CINEMA}, true)`);
      await provisionDefaultFinanceRolePermissions(tx, TENANT_CINEMA);
      await tx.execute(sql`
        INSERT INTO permissions (id, name, category, description)
        VALUES ('seat_delivery.receive', 'Receive Seat Delivery', 'cinema', 'Receive cinema SeatDelivery handovers and confirm seat delivery')
        ON CONFLICT (id) DO NOTHING
      `);
      await tx.execute(sql`
        INSERT INTO role_permissions (tenant_id, role_template_id, permission_id)
        SELECT ${TENANT_CINEMA}::uuid, id, 'seat_delivery.receive'
        FROM role_templates
        WHERE tenant_id = ${TENANT_CINEMA}::uuid AND role_name = 'BusinessOwner'
        LIMIT 1
      `);
      await tx.execute(sql`
        INSERT INTO staff_role_assignments (tenant_id, staff_user_id, role_template_id, outlet_id, status)
        SELECT ${TENANT_CINEMA}::uuid, ${STAFF_ID}::uuid, id, NULL, 'active'
        FROM role_templates
        WHERE tenant_id = ${TENANT_CINEMA}::uuid AND role_name = 'BusinessOwner'
        LIMIT 1
      `);
    });

    // Create a traditional restaurant service context + QR for regression check
    const restaurantCatId = '94500000-0000-4000-8000-000000000099';
    const restaurantItemId = '94600000-0000-4000-8000-000000000099';
    await pg.exec(`
      INSERT INTO menu_categories (id, tenant_id, name, display_order, is_active) VALUES
        ('${restaurantCatId}', '${TENANT_CINEMA}', 'Cafe', 2, true);
      INSERT INTO menu_items (id, tenant_id, category_id, name, master_price_paise, is_active) VALUES
        ('${restaurantItemId}', '${TENANT_CINEMA}', '${restaurantCatId}', 'Espresso', 15000, true);
    `);

    const restCtx = await withStaffTenantTransaction(adminDb, STAFF_PRINCIPAL, async (tx) => {
      const created = await createServiceContextOperation(tx, {
        tenantId: TENANT_CINEMA,
        outletId: OUTLET_RESTAURANT,
        label: 'Table 7',
        contextType: 'DineIn',
        usesTableSession: true,
        actorPrincipal: STAFF_PRINCIPAL,
      });
      return await getServiceContextQrOperation(tx, {
        tenantId: TENANT_CINEMA,
        outletId: OUTLET_RESTAURANT,
        contextId: created.id,
        actorPrincipal: STAFF_PRINCIPAL,
      });
    }, { targetOutletId: OUTLET_RESTAURANT });
    restaurantQrToken = restCtx.rawToken;

    // Build appDb proxy that runs every transaction as asso_app_user to enforce real RLS & grants
    const makeAppDb = () => ({
      execute: (query) => adminDb.execute(query),
      transaction: async (fn) => {
        return await adminDb.transaction(async (tx) => {
          await tx.execute(sql`SET LOCAL ROLE asso_app_user`);
          return await fn(tx);
        });
      },
    });
    appDb = makeAppDb();

    app = Fastify({ logger: false });
    app.decorate('db', appDb);
    app.decorate('withTenantTransaction', async (tenantId, cb) => {
      return await appDb.transaction(async (tx) => {
        await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`);
        return await cb(tx);
      });
    });
    app.decorate('withStaffTenantTransaction', async (principal, cb, opts) => {
      return await withStaffTenantTransaction(appDb, principal, cb, opts);
    });
    registerErrorHandler(app);
    await app.register(customerRoutes, { prefix: '/customer/v1' });
    await app.register(async (staffScope) => {
      staffScope.addHook('preHandler', async (req) => {
        const auth = req.headers.authorization;
        if (auth === 'Bearer owner-token') {
          req.staffPrincipal = STAFF_PRINCIPAL;
        } else if (auth === 'Bearer cashier-token') {
          req.staffPrincipal = {
            userId: '94300000-0000-4000-8000-000000000099',
            tenantId: TENANT_CINEMA,
            role: 'Cashier',
            name: 'Cashier',
            email: 'cashier@cinema.local',
            roles: ['Cashier'],
            dynamicRoleAssignments: [],
          };
        }
      });
      await staffScope.register(adminRoutes);
    }, { prefix: '/staff/v1' });
    await app.ready();
  });

  after(async () => {
    if (prevSp11 === undefined) {
      delete process.env.SP11_GUEST_SESSION_ENABLED;
    } else {
      process.env.SP11_GUEST_SESSION_ENABLED = prevSp11;
    }
    if (app) await app.close();
    if (pg) await pg.close();
  });

  it('enforces fail-closed RLS on cinema_screens, tenants, and outlets under asso_app_user', async () => {
    // Without app.current_tenant_id and without app.universal_cinema_discovery, asso_app_user sees 0 rows
    const noCtx = await appDb.transaction(async (tx) => {
      const t = await tx.execute(sql`SELECT id FROM tenants`);
      const o = await tx.execute(sql`SELECT id FROM outlets`);
      const s = await tx.execute(sql`SELECT id FROM cinema_screens`);
      return {
        tenants: (t.rows || t).length,
        outlets: (o.rows || o).length,
        screens: (s.rows || s).length,
      };
    });
    assert.deepEqual(noCtx, { tenants: 0, outlets: 0, screens: 0 });

    // With app.current_tenant_id = TENANT_CINEMA, asso_app_user cannot see TENANT_SUSPENDED screens
    const scoped = await appDb.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${TENANT_CINEMA}, true)`);
      const s = await tx.execute(sql`SELECT id FROM cinema_screens`);
      return (s.rows || s).map((r) => r.id);
    });
    assert.ok(!scoped.includes(SCREEN_OTHER_OUTLET_ID));
    assert.ok(scoped.includes(SCREEN_1_ID));
  });

  it('discovers only active universal cinema outlets and active screens via GET /customer/v1/universal/cinemas', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/customer/v1/universal/cinemas',
    });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.cinemas.length, 1);
    assert.equal(body.cinemas[0].tenant_id, TENANT_CINEMA);
    assert.equal(body.cinemas[0].outlet_id, OUTLET_CINEMA_ACTIVE);
    assert.equal(body.cinemas[0].screens.length, 2);
    const screenIds = body.cinemas[0].screens.map((s) => s.id);
    assert.ok(screenIds.includes(SCREEN_1_ID));
    assert.ok(screenIds.includes(SCREEN_2_ID));
    assert.ok(!screenIds.includes(SCREEN_INACTIVE_ID));
  });

  it('rejects invalid seat numbers and inactive/cross-outlet destinations', async () => {
    const badSeats = ['', '   ', '1234', 'ABCD-12345', 'A5;DROP', 'A_5'];
    for (const badSeat of badSeats) {
      const res = await app.inject({
        method: 'POST',
        url: '/customer/v1/universal/session',
        payload: {
          tenant_id: TENANT_CINEMA,
          outlet_id: OUTLET_CINEMA_ACTIVE,
          screen_id: SCREEN_1_ID,
          seat_number: badSeat,
        },
      });
      assert.equal(res.statusCode, 400, `Expected 400 for seat "${badSeat}"`);
      assert.equal(res.json().error.code, 'invalid_seat_number');
    }

    // Restaurant outlet (universal_cinema_enabled = false)
    const restRes = await app.inject({
      method: 'POST',
      url: '/customer/v1/universal/session',
      payload: {
        tenant_id: TENANT_CINEMA,
        outlet_id: OUTLET_RESTAURANT,
        screen_id: SCREEN_1_ID,
        seat_number: 'A5',
      },
    });
    assert.equal(restRes.statusCode, 404);

    // Inactive screen
    const inactiveScreenRes = await app.inject({
      method: 'POST',
      url: '/customer/v1/universal/session',
      payload: {
        tenant_id: TENANT_CINEMA,
        outlet_id: OUTLET_CINEMA_ACTIVE,
        screen_id: SCREEN_INACTIVE_ID,
        seat_number: 'A5',
      },
    });
    assert.equal(inactiveScreenRes.statusCode, 404);

    // Cross-outlet/suspended screen
    const crossOutletRes = await app.inject({
      method: 'POST',
      url: '/customer/v1/universal/session',
      payload: {
        tenant_id: TENANT_CINEMA,
        outlet_id: OUTLET_CINEMA_ACTIVE,
        screen_id: SCREEN_OTHER_OUTLET_ID,
        seat_number: 'A5',
      },
    });
    assert.equal(crossOutletRes.statusCode, 404);
  });

  it('reuses universal session for identical destination and issues new session when seat changes', async () => {
    const first = await app.inject({
      method: 'POST',
      url: '/customer/v1/universal/session',
      payload: {
        tenant_id: TENANT_CINEMA,
        outlet_id: OUTLET_CINEMA_ACTIVE,
        screen_id: SCREEN_1_ID,
        seat_number: '  b-12 ',
      },
    });
    assert.equal(first.statusCode, 200);
    assert.equal(first.headers['cache-control'], 'no-store, no-cache, must-revalidate, private');
    assert.equal(first.headers['referrer-policy'], 'no-referrer');
    const firstBody = first.json();
    assert.equal(firstBody.destination.seat_number, 'B-12');
    assert.equal(firstBody.destination.fulfillment_mode, 'SeatDelivery');
    assert.equal(firstBody.service_context.uses_table_session, false);
    assert.equal(firstBody.session_reused, false);
    const cookie1 = extractCookieValue(first.headers['set-cookie'], 'asso_guest_session');
    assert.ok(cookie1);

    // Same destination -> reused
    const second = await app.inject({
      method: 'POST',
      url: '/customer/v1/universal/session',
      headers: { cookie: `asso_guest_session=${cookie1}` },
      payload: {
        tenant_id: TENANT_CINEMA,
        outlet_id: OUTLET_CINEMA_ACTIVE,
        screen_id: SCREEN_1_ID,
        seat_number: 'B-12',
      },
    });
    assert.equal(second.statusCode, 200);
    assert.equal(second.json().session_reused, true);
    const cookie2 = extractCookieValue(second.headers['set-cookie'], 'asso_guest_session');
    assert.equal(cookie2, cookie1);

    // Changed seat -> fresh session
    const third = await app.inject({
      method: 'POST',
      url: '/customer/v1/universal/session',
      headers: { cookie: `asso_guest_session=${cookie1}` },
      payload: {
        tenant_id: TENANT_CINEMA,
        outlet_id: OUTLET_CINEMA_ACTIVE,
        screen_id: SCREEN_1_ID,
        seat_number: 'B-13',
      },
    });
    assert.equal(third.statusCode, 200);
    assert.equal(third.json().session_reused, false);
    const cookie3 = extractCookieValue(third.headers['set-cookie'], 'asso_guest_session');
    assert.notEqual(cookie3, cookie1);
  });

  it('isolates two concurrent cinema customers (Screen 1 A5 vs Screen 2 D7), projects to KDS, and does not invalidate on completion', async () => {
    // Customer A (Screen 1, Seat A5) & Customer B (Screen 2, Seat D7) concurrently create sessions
    const [sessA, sessB] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/customer/v1/universal/session',
        payload: {
          tenant_id: TENANT_CINEMA,
          outlet_id: OUTLET_CINEMA_ACTIVE,
          screen_id: SCREEN_1_ID,
          seat_number: 'a5',
        },
      }),
      app.inject({
        method: 'POST',
        url: '/customer/v1/universal/session',
        payload: {
          tenant_id: TENANT_CINEMA,
          outlet_id: OUTLET_CINEMA_ACTIVE,
          screen_id: SCREEN_2_ID,
          seat_number: 'd7',
        },
      }),
    ]);

    assert.equal(sessA.statusCode, 200);
    assert.equal(sessB.statusCode, 200);
    const cookieA = extractCookieValue(sessA.headers['set-cookie'], 'asso_guest_session');
    const cookieB = extractCookieValue(sessB.headers['set-cookie'], 'asso_guest_session');
    assert.notEqual(cookieA, cookieB);
    assert.equal(sessA.json().service_context.id, sessB.json().service_context.id);
    const initialGen = sessA.json().service_context.context_generation;

    // Both concurrently place orders; Customer A attempts body tampering (spoofed seat Z99)
    const [orderResA, orderResB] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/customer/v1/orders',
        headers: {
          cookie: `asso_guest_session=${cookieA}`,
          'idempotency-key': `idem-a-${crypto.randomUUID()}`,
        },
        payload: {
          screen_id: SCREEN_2_ID,
          seat_number: 'Z99',
          items: [{ item_id: ITEM_POPCORN_ID, quantity: 1 }],
        },
      }),
      app.inject({
        method: 'POST',
        url: '/customer/v1/orders',
        headers: {
          cookie: `asso_guest_session=${cookieB}`,
          'idempotency-key': `idem-b-${crypto.randomUUID()}`,
        },
        payload: {
          items: [{ item_id: ITEM_COLA_ID, quantity: 2 }],
        },
      }),
    ]);

    assert.equal(orderResA.statusCode, 201);
    assert.equal(orderResB.statusCode, 201);
    const orderA = orderResA.json();
    const orderB = orderResB.json();

    // Server-side bound destination wins over any body tampering
    assert.equal(orderA.screen_id, SCREEN_1_ID);
    assert.equal(orderA.screen_label, 'Screen 1');
    assert.equal(orderA.seat_number, 'A5');
    assert.equal(orderA.fulfillment_mode, 'SeatDelivery');

    assert.equal(orderB.screen_id, SCREEN_2_ID);
    assert.equal(orderB.screen_label, 'Screen 2 (IMAX)');
    assert.equal(orderB.seat_number, 'D7');
    assert.equal(orderB.fulfillment_mode, 'SeatDelivery');

    // Customer GET /orders/:id also returns cinema destination
    const getOrderA = await app.inject({
      method: 'GET',
      url: `/customer/v1/orders/${orderA.id}`,
      headers: { 'x-tracking-token': orderA.tracking_token },
    });
    assert.equal(getOrderA.statusCode, 200);
    assert.equal(getOrderA.json().order.screen_label, 'Screen 1');
    assert.equal(getOrderA.json().order.seat_number, 'A5');

    // Staff order inbox lists both with distinct screen/seat
    const pendingOrders = await withStaffTenantTransaction(
      appDb,
      STAFF_PRINCIPAL,
      async (tx) => await listStaffOrders(tx, STAFF_PRINCIPAL, OUTLET_CINEMA_ACTIVE),
      { targetOutletId: OUTLET_CINEMA_ACTIVE },
    );
    const staffOrderA = pendingOrders.find((o) => o.id === orderA.id);
    const staffOrderB = pendingOrders.find((o) => o.id === orderB.id);
    assert.equal(staffOrderA.screenLabel, 'Screen 1');
    assert.equal(staffOrderA.seatNumber, 'A5');
    assert.equal(staffOrderB.screenLabel, 'Screen 2 (IMAX)');
    assert.equal(staffOrderB.seatNumber, 'D7');

    // Staff accepts both orders -> released & KDS tickets created
    await withStaffTenantTransaction(
      appDb,
      STAFF_PRINCIPAL,
      async (tx) => {
        await acceptStaffOrderAtomic(tx, STAFF_PRINCIPAL, orderA.id, `acc-a-${crypto.randomUUID()}`);
        await acceptStaffOrderAtomic(tx, STAFF_PRINCIPAL, orderB.id, `acc-b-${crypto.randomUUID()}`);
      },
      { targetOutletId: OUTLET_CINEMA_ACTIVE },
    );

    const kdsTickets = await withStaffTenantTransaction(
      appDb,
      STAFF_PRINCIPAL,
      async (tx) => await listKitchenTicketsOperation(tx, STAFF_PRINCIPAL, OUTLET_CINEMA_ACTIVE),
      { targetOutletId: OUTLET_CINEMA_ACTIVE },
    );
    const ticketA = kdsTickets.find((t) => t.orderId === orderA.id);
    const ticketB = kdsTickets.find((t) => t.orderId === orderB.id);
    assert.ok(ticketA);
    assert.ok(ticketB);
    assert.equal(ticketA.screenLabel, 'Screen 1');
    assert.equal(ticketA.seatNumber, 'A5');
    assert.equal(ticketA.fulfillmentMode, 'SeatDelivery');
    assert.equal(ticketB.screenLabel, 'Screen 2 (IMAX)');
    assert.equal(ticketB.seatNumber, 'D7');
    assert.equal(ticketB.fulfillmentMode, 'SeatDelivery');

    const singleTicketA = await withStaffTenantTransaction(
      appDb,
      STAFF_PRINCIPAL,
      async (tx) => await getKitchenTicketByIdAtomic(tx, TENANT_CINEMA, OUTLET_CINEMA_ACTIVE, ticketA.id),
      { targetOutletId: OUTLET_CINEMA_ACTIVE },
    );
    assert.equal(singleTicketA.seatNumber, 'A5');

    // Also verify existing cinema orders in that test had sessionId = null and distinct bills
    const orderRowsRes = await adminDb.execute(sql`
      SELECT id, session_id, bill_id FROM orders WHERE id IN (${orderA.id}::uuid, ${orderB.id}::uuid)
    `);
    const orderRows = orderRowsRes.rows || orderRowsRes;
    const rowA = orderRows.find((r) => r.id === orderA.id);
    const rowB = orderRows.find((r) => r.id === orderB.id);
    assert.equal(rowA.session_id, null);
    assert.equal(rowB.session_id, null);
    assert.notEqual(rowA.bill_id, rowB.bill_id);

    // Complete Customer A's ticket (Preparing -> Ready -> HandedOver -> Order Completed)
    await withStaffTenantTransaction(
      appDb,
      STAFF_PRINCIPAL,
      async (tx) => {
        await bumpKitchenTicketOperation(tx, {
          tenantId: TENANT_CINEMA,
          outletId: OUTLET_CINEMA_ACTIVE,
          ticketId: ticketA.id,
          toStatus: 'Preparing',
          actorStaffId: STAFF_ID,
        });
        await bumpKitchenTicketOperation(tx, {
          tenantId: TENANT_CINEMA,
          outletId: OUTLET_CINEMA_ACTIVE,
          ticketId: ticketA.id,
          toStatus: 'Ready',
          actorStaffId: STAFF_ID,
        });
        await handoverKitchenTicketOperation(tx, {
          tenantId: TENANT_CINEMA,
          outletId: OUTLET_CINEMA_ACTIVE,
          ticketId: ticketA.id,
          actorStaffId: STAFF_ID,
          receivingStaffId: STAFF_ID,
          receivingStaffPin: '1234',
          actorRole: 'Manager',
        });
      },
      { targetOutletId: OUTLET_CINEMA_ACTIVE },
    );

    // Verify context_generation did NOT increment and Customer B's session is still valid!
    const menuB = await app.inject({
      method: 'GET',
      url: '/customer/v1/menu',
      headers: { cookie: `asso_guest_session=${cookieB}` },
    });
    assert.equal(menuB.statusCode, 200);
    assert.equal(menuB.json().outlet_id, OUTLET_CINEMA_ACTIVE);

    const scGenRes = await adminDb.execute(sql`
      SELECT context_generation FROM service_contexts WHERE id = ${sessA.json().service_context.id}::uuid
    `);
    const currentGen = Number((scGenRes.rows || scGenRes)[0].context_generation);
    assert.equal(currentGen, initialGen);
  });

  it('preserves existing restaurant QR ordering with null cinema destination fields', async () => {
    const resolved = await resolveQrContext(appDb, restaurantQrToken);
    assert.equal(resolved.outlet.id, OUTLET_RESTAURANT);

    const qrRes = await app.inject({
      method: 'GET',
      url: `/customer/v1/qr/${encodeURIComponent(restaurantQrToken)}`,
    });
    assert.equal(qrRes.statusCode, 200);
    const cookie = extractCookieValue(qrRes.headers['set-cookie'], 'asso_guest_session');
    assert.ok(cookie);

    const orderRes = await app.inject({
      method: 'POST',
      url: '/customer/v1/orders',
      headers: {
        cookie: `asso_guest_session=${cookie}`,
        'idempotency-key': `idem-rest-${crypto.randomUUID()}`,
      },
      payload: {
        items: [{ item_id: '94600000-0000-4000-8000-000000000099', quantity: 1 }],
      },
    });
    assert.equal(orderRes.statusCode, 201);
    const order = orderRes.json();
    assert.equal(order.screen_id, null);
    assert.equal(order.screen_label, null);
    assert.equal(order.seat_number, null);
    assert.equal(order.fulfillment_mode, null);
  });

  it('recovers universal session via GET /customer/v1/universal/session and menu session_context, and enforces admin screen RBAC', async () => {
    // 1. Missing cookie -> 401
    const unauthSession = await app.inject({
      method: 'GET',
      url: '/customer/v1/universal/session',
    });
    assert.equal(unauthSession.statusCode, 401);

    // 2. Establish session and recover via GET /universal/session and GET /menu
    const created = await app.inject({
      method: 'POST',
      url: '/customer/v1/universal/session',
      payload: {
        tenant_id: TENANT_CINEMA,
        outlet_id: OUTLET_CINEMA_ACTIVE,
        screen_id: SCREEN_1_ID,
        seat_number: 'G14',
      },
    });
    assert.equal(created.statusCode, 200);
    const cookie = extractCookieValue(created.headers['set-cookie'], 'asso_guest_session');
    assert.ok(cookie);

    const recovered = await app.inject({
      method: 'GET',
      url: '/customer/v1/universal/session',
      headers: { cookie: `asso_guest_session=${cookie}` },
    });
    assert.equal(recovered.statusCode, 200);
    assert.equal(recovered.json().destination.screen_id, SCREEN_1_ID);
    assert.equal(recovered.json().destination.screen_label, 'Screen 1');
    assert.equal(recovered.json().destination.seat_number, 'G14');

    const menuRes = await app.inject({
      method: 'GET',
      url: '/customer/v1/menu',
      headers: { cookie: `asso_guest_session=${cookie}` },
    });
    assert.equal(menuRes.statusCode, 200);
    assert.equal(menuRes.json().session_context.seat_number, 'G14');
    assert.equal(menuRes.json().session_context.screen_label, 'Screen 1');

    // 3. Admin screen management: unauthenticated (401) & Cashier (403) rejected; BusinessOwner succeeds
    const unauthAdmin = await app.inject({
      method: 'POST',
      url: `/staff/v1/admin/outlets/${OUTLET_CINEMA_ACTIVE}/screens`,
      payload: { screen_code: 'SCR-4', screen_label: 'Screen 4' },
    });
    assert.equal(unauthAdmin.statusCode, 401);

    const cashierAdmin = await app.inject({
      method: 'POST',
      url: `/staff/v1/admin/outlets/${OUTLET_CINEMA_ACTIVE}/screens`,
      headers: { authorization: 'Bearer cashier-token' },
      payload: { screen_code: 'SCR-4', screen_label: 'Screen 4' },
    });
    assert.equal(cashierAdmin.statusCode, 403);

    const ownerCreate = await app.inject({
      method: 'POST',
      url: `/staff/v1/admin/outlets/${OUTLET_CINEMA_ACTIVE}/screens`,
      headers: { authorization: 'Bearer owner-token' },
      payload: { screen_code: 'SCR-4', screen_label: 'Screen 4' },
    });
    assert.equal(ownerCreate.statusCode, 201);
    const createdScreenId = ownerCreate.json().screen.id;

    const ownerPatch = await app.inject({
      method: 'PATCH',
      url: `/staff/v1/admin/outlets/${OUTLET_CINEMA_ACTIVE}/screens/${createdScreenId}`,
      headers: { authorization: 'Bearer owner-token' },
      payload: { screen_label: 'Screen 4 (4DX)', is_active: false },
    });
    assert.equal(ownerPatch.statusCode, 200);
    assert.equal(ownerPatch.json().screen.screenLabel, 'Screen 4 (4DX)');
    assert.equal(ownerPatch.json().screen.isActive, false);
  });

  it('enforces Migration 0032 column-level UPDATE grant on outlets.universal_cinema_enabled under asso_app_user', async () => {
    // 1. Authorized BusinessOwner can update universal_cinema_enabled and permitted outlet fields under asso_app_user
    const updated = await withStaffTenantTransaction(
      appDb,
      STAFF_PRINCIPAL,
      async (tx) => {
        return await updateOutletOperation(tx, {
          tenantId: TENANT_CINEMA,
          outletId: OUTLET_RESTAURANT,
          universalCinemaEnabled: true,
          name: 'Starlight Bistro Express',
          actorPrincipal: STAFF_PRINCIPAL,
        });
      },
      { targetOutletId: OUTLET_RESTAURANT },
    );
    assert.equal(updated.universalCinemaEnabled, true);
    assert.equal(updated.name, 'Starlight Bistro Express');

    // Revert back so other expectations remain clean
    await withStaffTenantTransaction(
      appDb,
      STAFF_PRINCIPAL,
      async (tx) => {
        return await updateOutletOperation(tx, {
          tenantId: TENANT_CINEMA,
          outletId: OUTLET_RESTAURANT,
          universalCinemaEnabled: false,
          name: 'Starlight Bistro Cafe',
          actorPrincipal: STAFF_PRINCIPAL,
        });
      },
      { targetOutletId: OUTLET_RESTAURANT },
    );

    // 2. Unrelated restricted column (currency) remains denied under asso_app_user (SQLSTATE 42501)
    await assert.rejects(
      async () => {
        await appDb.transaction(async (tx) => {
          await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${TENANT_CINEMA}, true)`);
          await tx.execute(sql`UPDATE public.outlets SET currency = 'USD' WHERE id = ${OUTLET_RESTAURANT}::uuid`);
        });
      },
      (err) => err?.cause?.code === '42501' || err?.code === '42501' || /permission denied/i.test(String(err)),
    );

    // 3. Cross-tenant update remains denied
    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(
          appDb,
          STAFF_PRINCIPAL,
          async (tx) => {
            return await updateOutletOperation(tx, {
              tenantId: TENANT_CINEMA,
              outletId: OUTLET_SUSPENDED_TENANT,
              universalCinemaEnabled: true,
              actorPrincipal: STAFF_PRINCIPAL,
            });
          },
        );
      },
      (err) => err?.code === 'outlet_not_found' && err?.statusCode === 404,
    );
  });

  it('isolates cinema bills across concurrent customers, preserves payment/settlement independence, and keeps DineIn grouping intact', async () => {
    // 1. Two cinema customers sharing one Universal Cinema context
    const [sessA, sessB] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/customer/v1/universal/session',
        payload: {
          tenant_id: TENANT_CINEMA,
          outlet_id: OUTLET_CINEMA_ACTIVE,
          screen_id: SCREEN_1_ID,
          seat_number: 'C1',
        },
      }),
      app.inject({
        method: 'POST',
        url: '/customer/v1/universal/session',
        payload: {
          tenant_id: TENANT_CINEMA,
          outlet_id: OUTLET_CINEMA_ACTIVE,
          screen_id: SCREEN_2_ID,
          seat_number: 'D7',
        },
      }),
    ]);
    const cookieA = extractCookieValue(sessA.headers['set-cookie'], 'asso_guest_session');
    const cookieB = extractCookieValue(sessB.headers['set-cookie'], 'asso_guest_session');

    const [ordResA, ordResB] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/customer/v1/orders',
        headers: { cookie: `asso_guest_session=${cookieA}`, 'idempotency-key': `bill-iso-a-${crypto.randomUUID()}` },
        payload: { items: [{ item_id: ITEM_POPCORN_ID, quantity: 1 }] }, // 35000 paise
      }),
      app.inject({
        method: 'POST',
        url: '/customer/v1/orders',
        headers: { cookie: `asso_guest_session=${cookieB}`, 'idempotency-key': `bill-iso-b-${crypto.randomUUID()}` },
        payload: { items: [{ item_id: ITEM_COLA_ID, quantity: 2 }] }, // 36000 paise
      }),
    ]);
    assert.equal(ordResA.statusCode, 201);
    assert.equal(ordResB.statusCode, 201);
    const orderAId = ordResA.json().id;
    const orderBId = ordResB.json().id;

    // 2. Concurrent acceptance of both cinema orders
    const [accA, accB] = await Promise.all([
      withStaffTenantTransaction(
        appDb,
        STAFF_PRINCIPAL,
        async (tx) => await acceptStaffOrderAtomic(tx, STAFF_PRINCIPAL, orderAId, `acc-iso-a-${crypto.randomUUID()}`),
        { targetOutletId: OUTLET_CINEMA_ACTIVE },
      ),
      withStaffTenantTransaction(
        appDb,
        STAFF_PRINCIPAL,
        async (tx) => await acceptStaffOrderAtomic(tx, STAFF_PRINCIPAL, orderBId, `acc-iso-b-${crypto.randomUUID()}`),
        { targetOutletId: OUTLET_CINEMA_ACTIVE },
      ),
    ]);

    assert.equal(accA.session, null);
    assert.equal(accB.session, null);
    assert.notEqual(accA.bill.id, accB.bill.id);
    assert.equal(accA.bill.totalPaise, 35000);
    assert.equal(accB.bill.totalPaise, 36000);

    // Zero table_sessions created for cinema outlet
    const tsCountRes = await adminDb.execute(sql`
      SELECT COUNT(*)::int AS cnt FROM table_sessions WHERE outlet_id = ${OUTLET_CINEMA_ACTIVE}::uuid
    `);
    assert.equal(Number((tsCountRes.rows || tsCountRes)[0].cnt), 0);

    // 3. Idempotent re-acceptance does not create duplicate bills
    const accAReplay = await withStaffTenantTransaction(
      appDb,
      STAFF_PRINCIPAL,
      async (tx) => await acceptStaffOrderAtomic(tx, STAFF_PRINCIPAL, orderAId, `acc-iso-a-replay-${crypto.randomUUID()}`),
      { targetOutletId: OUTLET_CINEMA_ACTIVE },
    );
    assert.equal(accAReplay.bill.id, accA.bill.id);
    assert.equal(accAReplay.session, null);

    // 4. Complete Order A's KDS ticket, pay and settle Bill A independently — Bill B remains Open and unpaid
    await withStaffTenantTransaction(
      appDb,
      STAFF_PRINCIPAL,
      async (tx) => {
        const tickets = await listKitchenTicketsOperation(tx, STAFF_PRINCIPAL, OUTLET_CINEMA_ACTIVE);
        const ticketA = tickets.find((t) => t.orderId === orderAId);
        await bumpKitchenTicketOperation(tx, { tenantId: TENANT_CINEMA, outletId: OUTLET_CINEMA_ACTIVE, ticketId: ticketA.id, toStatus: 'Preparing', actorStaffId: STAFF_ID });
        await bumpKitchenTicketOperation(tx, { tenantId: TENANT_CINEMA, outletId: OUTLET_CINEMA_ACTIVE, ticketId: ticketA.id, toStatus: 'Ready', actorStaffId: STAFF_ID });
        await handoverKitchenTicketOperation(tx, {
          tenantId: TENANT_CINEMA,
          outletId: OUTLET_CINEMA_ACTIVE,
          ticketId: ticketA.id,
          actorStaffId: STAFF_ID,
          receivingStaffId: STAFF_ID,
          receivingStaffPin: '1234',
          actorRole: 'Manager',
        });
        await acceptSeatDeliveryHandoverOperation(tx, STAFF_PRINCIPAL, OUTLET_CINEMA_ACTIVE, orderAId);
        await deliverSeatOrderOperation(tx, STAFF_PRINCIPAL, OUTLET_CINEMA_ACTIVE, orderAId);
        await recordPaymentOperation(tx, STAFF_PRINCIPAL, {
          billId: accA.bill.id,
          outletId: OUTLET_CINEMA_ACTIVE,
          paymentMethod: 'UPI',
          amountPaise: 35000,
          referenceId: 'UPI-CINEMA-A5',
          verifiedByStaffId: STAFF_ID,
          idempotencyKey: `pay-a-${crypto.randomUUID()}`,
        });
        const settled = await settleBillOperation(tx, STAFF_PRINCIPAL, {
          billId: accA.bill.id,
          outletId: OUTLET_CINEMA_ACTIVE,
          idempotencyKey: `settle-a-${crypto.randomUUID()}`,
        });
        assert.equal(settled.billSummary.isClosed, true);
        assert.equal(settled.billSummary.closureKind, 'Settled');

        const summaryB = await calculateBillFinancialSummary(tx, TENANT_CINEMA, OUTLET_CINEMA_ACTIVE, accB.bill.id);
        assert.equal(summaryB.isClosed, false);
        assert.equal(summaryB.netValidPaise, 0);
        assert.equal(summaryB.totalPayablePaise, 36000);
      },
      { targetOutletId: OUTLET_CINEMA_ACTIVE },
    );

    // 5. Restaurant DineIn (uses_table_session = true) still groups orders onto one table_session & bill
    const restQrRes = await app.inject({
      method: 'GET',
      url: `/customer/v1/qr/${encodeURIComponent(restaurantQrToken)}`,
    });
    const restCookie = extractCookieValue(restQrRes.headers['set-cookie'], 'asso_guest_session');
    const [restOrd1, restOrd2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/customer/v1/orders',
        headers: { cookie: `asso_guest_session=${restCookie}`, 'idempotency-key': `rest-1-${crypto.randomUUID()}` },
        payload: { items: [{ item_id: '94600000-0000-4000-8000-000000000099', quantity: 1 }] },
      }),
      app.inject({
        method: 'POST',
        url: '/customer/v1/orders',
        headers: { cookie: `asso_guest_session=${restCookie}`, 'idempotency-key': `rest-2-${crypto.randomUUID()}` },
        payload: { items: [{ item_id: '94600000-0000-4000-8000-000000000099', quantity: 1 }] },
      }),
    ]);
    assert.equal(restOrd1.statusCode, 201);
    assert.equal(restOrd2.statusCode, 201);

    const restAcc1 = await withStaffTenantTransaction(
      appDb,
      STAFF_PRINCIPAL,
      async (tx) => await acceptStaffOrderAtomic(tx, STAFF_PRINCIPAL, restOrd1.json().id, `rest-acc-1-${crypto.randomUUID()}`),
      { targetOutletId: OUTLET_RESTAURANT },
    );
    const restAcc2 = await withStaffTenantTransaction(
      appDb,
      STAFF_PRINCIPAL,
      async (tx) => await acceptStaffOrderAtomic(tx, STAFF_PRINCIPAL, restOrd2.json().id, `rest-acc-2-${crypto.randomUUID()}`),
      { targetOutletId: OUTLET_RESTAURANT },
    );
    assert.ok(restAcc1.session?.id);
    assert.equal(restAcc1.session?.id, restAcc2.session?.id);
    assert.equal(restAcc1.bill.id, restAcc2.bill.id);
    assert.equal(restAcc2.bill.totalPaise, 30000);

    // 6. Cross-tenant access to Bill A is rejected
    const OTHER_OWNER = { ...STAFF_PRINCIPAL, tenantId: TENANT_SUSPENDED };
    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(
          appDb,
          OTHER_OWNER,
          async (tx) => await settleBillOperation(tx, OTHER_OWNER, {
            billId: accA.bill.id,
            outletId: OUTLET_CINEMA_ACTIVE,
            idempotencyKey: `cross-settle-${crypto.randomUUID()}`,
          }),
        );
      },
      (err) => err?.statusCode === 403 || err?.statusCode === 404,
    );
  });
});
