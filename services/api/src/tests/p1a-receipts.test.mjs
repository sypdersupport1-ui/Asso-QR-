import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { sql } from 'drizzle-orm';
import { buildServer } from '../server.ts';
import { provisionDefaultFinanceRolePermissions } from '../domain/rbac-service.ts';
import { calculateBillFinancialSummary } from '../domain/payment-service.ts';
import { ApiClient } from '../../../../packages/api-client/src/index.ts';

const MIGRATIONS_DIR = path.resolve('packages/db/migrations');
const JOURNAL_PATH = path.join(MIGRATIONS_DIR, 'meta', '_journal.json');

const TENANT_A = '88000000-0000-4000-8000-000000000001';
const TENANT_B = '88000000-0000-4000-8000-000000000002';
const OUTLET_A1 = '88100000-0000-4000-8000-000000000001';
const OUTLET_A2 = '88100000-0000-4000-8000-000000000002';
const OUTLET_B1 = '88100000-0000-4000-8000-000000000003';
const STAFF_A1 = '88200000-0000-4000-8000-000000000001';
const SUPA_A1 = '88300000-0000-4000-8000-000000000001';
const TABLE_CTX = '88400000-0000-4000-8000-000000000001';
const CINEMA_CTX = '88400000-0000-4000-8000-000000000002';
const CTX_B1 = '88400000-0000-4000-8000-000000000003';
const SCREEN_1 = '88450000-0000-4000-8000-000000000001';
const TABLE_SESSION_ID = '88500000-0000-4000-8000-000000000001';
const GUEST_SESS_CINEMA = '88510000-0000-4000-8000-000000000001';
const GUEST_SESS_OTHER = '88510000-0000-4000-8000-000000000002';
const GUEST_SESS_TENANT_B = '88510000-0000-4000-8000-000000000003';
const GUEST_TOKEN_CINEMA = 'gst_p1a_cinema_valid_token_001';
const GUEST_TOKEN_OTHER = 'gst_p1a_cinema_other_token_002';
const GUEST_TOKEN_TENANT_B = 'gst_p1a_tenant_b_token_003';
const CAT_ID = '88550000-0000-4000-8000-000000000001';
const ITEM_ID = '88560000-0000-4000-8000-000000000001';

const BILL_SETTLED_DINEIN = '88600000-0000-4000-8000-000000000001';
const BILL_CINEMA_PARTIAL = '88600000-0000-4000-8000-000000000002';
const BILL_UNPAID = '88600000-0000-4000-8000-000000000003';
const BILL_TENANT_B = '88600000-0000-4000-8000-000000000004';
const BILL_OUTLET_A2 = '88600000-0000-4000-8000-000000000005';

const ORDER_DINEIN = '88700000-0000-4000-8000-000000000001';
const ORDER_CINEMA = '88700000-0000-4000-8000-000000000002';
const ORDER_UNPAID = '88700000-0000-4000-8000-000000000003';

const TRACK_DINEIN = 'trk-dinein-p1a-001';
const TRACK_CINEMA = 'trk-cinema-p1a-002';
const TRACK_UNPAID = 'trk-unpaid-p1a-003';

const JWT_SECRET = 'p1a-receipts-test-jwt-secret-32chars!';
const JWT_ISSUER = 'https://yznwzcouhqgnovwqcgla.supabase.co/auth/v1';

function signJwt(sub, sessionId = crypto.randomUUID()) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = Buffer.from(
    JSON.stringify({ sub, aud: 'authenticated', iss: JWT_ISSUER, iat: now, auth_time: now, exp: now + 3600, session_id: sessionId }),
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

async function applyMigrations(pg) {
  await pg.exec(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'asso_app_user') THEN CREATE ROLE asso_app_user NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
    END $$;
  `);
  const journal = JSON.parse(fs.readFileSync(JOURNAL_PATH, 'utf8'));
  for (const entry of journal.entries) {
    await pg.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, `${entry.tag}.sql`), 'utf8'));
  }
}

describe('P1-A.1: Staff & Customer Order & Payment Receipt APIs', () => {
  let pg;
  let db;
  let server;
  let baseUrl;
  let staffCookie;

  before(async () => {
    pg = new PGlite();
    await applyMigrations(pg);
    db = drizzle(pg);

    const modifierSnapshot = JSON.stringify([
      {
        group_id: '88900000-0000-4000-8000-000000000001',
        group_name: 'Toppings',
        options: [{ option_id: '88910000-0000-4000-8000-000000000001', name: 'Extra Cheese', price_delta_paise: 5000, quantity: 1 }],
      },
    ]);

    await pg.exec(`
      INSERT INTO "tenants" ("id", "name", "slug", "status") VALUES
        ('${TENANT_A}', 'Grand Cinemas & Bistro', 'grand-cinemas', 'Active'),
        ('${TENANT_B}', 'Other Tenant', 'other-tenant', 'Active');

      INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone", "currency", "kds_handover_mode", "is_active", "universal_cinema_enabled") VALUES
        ('${OUTLET_A1}', '${TENANT_A}', 'Uptown Multiplex', 'Asia/Kolkata', 'INR', 'STATION_DIRECT', true, true),
        ('${OUTLET_A2}', '${TENANT_A}', 'Unassigned Outlet', 'Asia/Kolkata', 'INR', 'STATION_DIRECT', true, false),
        ('${OUTLET_B1}', '${TENANT_B}', 'Tenant B Outlet', 'Asia/Kolkata', 'INR', 'STATION_DIRECT', true, false);

      INSERT INTO "cinema_screens" ("id", "tenant_id", "outlet_id", "screen_code", "screen_label", "is_active") VALUES
        ('${SCREEN_1}', '${TENANT_A}', '${OUTLET_A1}', 'SCR-1', 'Screen 1', true);

      INSERT INTO "service_contexts" ("id", "tenant_id", "outlet_id", "label", "context_type", "uses_table_session", "is_active") VALUES
        ('${TABLE_CTX}', '${TENANT_A}', '${OUTLET_A1}', 'Table 7', 'DineIn', true, true),
        ('${CINEMA_CTX}', '${TENANT_A}', '${OUTLET_A1}', 'Cinema Universal', 'SeatDelivery', false, true),
        ('${CTX_B1}', '${TENANT_B}', '${OUTLET_B1}', 'Table B1', 'DineIn', true, true);

      INSERT INTO "guest_sessions" ("id", "tenant_id", "outlet_id", "context_id", "token_hash", "context_generation", "expires_at", "last_activity_at", "absolute_expires_at", "created_at") VALUES
        ('${GUEST_SESS_CINEMA}', '${TENANT_A}', '${OUTLET_A1}', '${CINEMA_CTX}', '${crypto.createHash('sha256').update(GUEST_TOKEN_CINEMA).digest('hex')}', 1, NOW() + INTERVAL '2 hours', NOW(), NOW() + INTERVAL '6 hours', NOW()),
        ('${GUEST_SESS_OTHER}', '${TENANT_A}', '${OUTLET_A1}', '${CINEMA_CTX}', '${crypto.createHash('sha256').update(GUEST_TOKEN_OTHER).digest('hex')}', 1, NOW() + INTERVAL '2 hours', NOW(), NOW() + INTERVAL '6 hours', NOW()),
        ('${GUEST_SESS_TENANT_B}', '${TENANT_B}', '${OUTLET_B1}', '${CTX_B1}', '${crypto.createHash('sha256').update(GUEST_TOKEN_TENANT_B).digest('hex')}', 1, NOW() + INTERVAL '2 hours', NOW(), NOW() + INTERVAL '6 hours', NOW());

      INSERT INTO "table_sessions" ("id", "tenant_id", "outlet_id", "context_id", "status") VALUES
        ('${TABLE_SESSION_ID}', '${TENANT_A}', '${OUTLET_A1}', '${TABLE_CTX}', 'Closed');

      INSERT INTO "staff_users" ("id", "tenant_id", "supabase_user_id", "email", "name", "role", "is_active", "is_email_verified", "requires_verification") VALUES
        ('${STAFF_A1}', '${TENANT_A}', '${SUPA_A1}', 'owner@grand.local', 'Owner', 'Manager', true, true, false);

      INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id") VALUES
        ('${TENANT_A}', '${STAFF_A1}', '${OUTLET_A1}');

      INSERT INTO "menu_categories" ("id", "tenant_id", "name", "display_order", "is_active") VALUES
        ('${CAT_ID}', '${TENANT_A}', 'Snacks', 1, true);
      INSERT INTO "menu_items" ("id", "tenant_id", "category_id", "name", "master_price_paise", "is_active") VALUES
        ('${ITEM_ID}', '${TENANT_A}', '${CAT_ID}', 'Loaded Nachos', 20000, true);

      INSERT INTO "bills" ("id", "tenant_id", "outlet_id", "session_id", "subtotal_paise", "tax_paise", "round_off_paise", "total_payable_paise", "status", "closure_kind", "closed_by_staff_id", "closure_reason", "closed_at") VALUES
        ('${BILL_SETTLED_DINEIN}', '${TENANT_A}', '${OUTLET_A1}', '${TABLE_SESSION_ID}', 25000, 0, 0, 25000, 'Closed', 'Settled', '${STAFF_A1}', 'Settled in full', NOW()),
        ('${BILL_CINEMA_PARTIAL}', '${TENANT_A}', '${OUTLET_A1}', NULL, 32000, 0, 0, 32000, 'Open', NULL, NULL, NULL, NULL),
        ('${BILL_UNPAID}', '${TENANT_A}', '${OUTLET_A1}', NULL, 18000, 0, 0, 18000, 'Open', NULL, NULL, NULL, NULL),
        ('${BILL_OUTLET_A2}', '${TENANT_A}', '${OUTLET_A2}', NULL, 10000, 0, 0, 10000, 'Open', NULL, NULL, NULL, NULL),
        ('${BILL_TENANT_B}', '${TENANT_B}', '${OUTLET_B1}', NULL, 10000, 0, 0, 10000, 'Open', NULL, NULL, NULL, NULL);

      INSERT INTO "orders" ("id", "tenant_id", "outlet_id", "context_id", "session_id", "bill_id", "guest_session_id", "released_at", "business_date", "daily_order_number", "subtotal_paise", "tax_paise", "total_paise", "status", "tracking_token", "screen_id", "screen_label", "seat_number", "fulfillment_mode") VALUES
        ('${ORDER_DINEIN}', '${TENANT_A}', '${OUTLET_A1}', '${TABLE_CTX}', '${TABLE_SESSION_ID}', '${BILL_SETTLED_DINEIN}', NULL, NOW(), '2026-12-28', 12, 25000, 0, 25000, 'Completed', '${TRACK_DINEIN}', NULL, NULL, NULL, 'DineIn'),
        ('${ORDER_CINEMA}', '${TENANT_A}', '${OUTLET_A1}', '${CINEMA_CTX}', NULL, '${BILL_CINEMA_PARTIAL}', '${GUEST_SESS_CINEMA}', NOW(), '2026-12-28', 13, 32000, 0, 32000, 'Released', '${TRACK_CINEMA}', '${SCREEN_1}', 'Screen 1', 'E4', 'SeatDelivery'),
        ('${ORDER_UNPAID}', '${TENANT_A}', '${OUTLET_A1}', '${CINEMA_CTX}', NULL, NULL, NULL, NULL, NULL, NULL, 18000, 0, 18000, 'AwaitingStaffAcceptance', '${TRACK_UNPAID}', '${SCREEN_1}', 'Screen 1', 'A5', 'SeatDelivery');

      INSERT INTO "order_lines" ("tenant_id", "order_id", "menu_item_id", "snapshot_item_name", "snapshot_base_price_paise", "quantity", "modifier_subtotal_paise", "line_subtotal_paise", "tax_paise", "modifier_selection_snapshot") VALUES
        ('${TENANT_A}', '${ORDER_DINEIN}', '${ITEM_ID}', 'Loaded Nachos', 20000, 1, 5000, 25000, 0, '${modifierSnapshot}'::jsonb),
        ('${TENANT_A}', '${ORDER_CINEMA}', '${ITEM_ID}', 'Loaded Nachos', 32000, 1, 0, 32000, 0, '[]'::jsonb),
        ('${TENANT_A}', '${ORDER_UNPAID}', '${ITEM_ID}', 'Salted Popcorn', 18000, 1, 0, 18000, 0, '[]'::jsonb);

      INSERT INTO "payments" ("tenant_id", "outlet_id", "bill_id", "payment_method", "amount_paise", "reference_id", "recorded_by_staff_id", "idempotency_key") VALUES
        ('${TENANT_A}', '${OUTLET_A1}', '${BILL_SETTLED_DINEIN}', 'UPI', 25000, 'UPI-REF-DINEIN-1', '${STAFF_A1}', 'idem-pay-dinein-1'),
        ('${TENANT_A}', '${OUTLET_A1}', '${BILL_CINEMA_PARTIAL}', 'Cash', 12000, NULL, '${STAFF_A1}', 'idem-pay-cinema-1');
    `);

    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${TENANT_A}, true)`);
      await provisionDefaultFinanceRolePermissions(tx, TENANT_A);
      await tx.execute(sql`
        INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status")
        SELECT ${TENANT_A}::uuid, ${STAFF_A1}::uuid, id, NULL, 'active'
        FROM "role_templates" WHERE "tenant_id" = ${TENANT_A}::uuid AND "role_name" = 'BusinessOwner' LIMIT 1
      `);
    });

    server = await buildServer({
      fastifyOptions: { logger: false },
      databaseOptions: { db },
      jwtVerifierOptions: { mode: 'legacy_hs256', secret: JWT_SECRET, issuer: JWT_ISSUER, audience: 'authenticated' },
    });
    await server.listen({ port: 0, host: '127.0.0.1' });
    const addr = server.server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const authRes = await fetch(`${baseUrl}/staff/v1/auth/session`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${signJwt(SUPA_A1)}`, Origin: 'http://localhost:3000', 'X-ASSO-Requested-With': 'web-client' },
    });
    staffCookie = (authRes.headers.get('set-cookie') || '').split(';')[0];
  });

  after(async () => {
    await server?.close();
    await pg?.close();
  });

  it('returns settled Dine-In receipt with SP-21 modifiers & matches calculateBillFinancialSummary', async () => {
    const res = await fetch(`${baseUrl}/staff/v1/bills/${BILL_SETTLED_DINEIN}/receipt?outlet_id=${OUTLET_A1}`, {
      headers: { Cookie: staffCookie },
    });
    assert.equal(res.status, 200);
    const body = await res.json();

    assert.equal(body.receipt_type, 'ORDER_PAYMENT_RECEIPT');
    assert.equal(body.business_name, 'Grand Cinemas & Bistro');
    assert.equal(body.outlet_name, 'Uptown Multiplex');
    assert.equal(body.daily_order_number, '#012');
    assert.equal(body.destination.context_label, 'Table 7');
    assert.equal(body.destination.fulfillment_mode, 'DineIn');
    assert.equal(body.derived_status, 'Paid');
    assert.equal(body.is_closed, true);
    assert.equal(body.closure_kind, 'Settled');
    assert.equal(body.total_payable_paise, 25000);
    assert.equal(body.net_valid_paise, 25000);
    assert.equal(body.remaining_balance_paise, 0);
    assert.equal(body.items.length, 1);
    assert.equal(body.items[0].modifier_subtotal_paise, 5000);
    assert.equal(body.items[0].modifiers[0].options[0].name, 'Extra Cheese');
    assert.equal(body.payments.length, 1);
    assert.equal(body.payments[0].payment_method, 'UPI');
    assert.equal(body.payments[0].reference_id, 'UPI-REF-DINEIN-1');

    const summary = await calculateBillFinancialSummary(db, TENANT_A, OUTLET_A1, BILL_SETTLED_DINEIN);
    assert.equal(body.total_payable_paise, summary.totalPayablePaise);
    assert.equal(body.net_valid_paise, summary.netValidPaise);
    assert.equal(body.derived_status, summary.derivedStatus);
  });

  it('returns Cinema SeatDelivery receipt with session_id NULL and partial payment status', async () => {
    const res = await fetch(`${baseUrl}/customer/v1/orders/${ORDER_CINEMA}/receipt`, {
      headers: { 'x-tracking-token': TRACK_CINEMA },
    });
    assert.equal(res.status, 200);
    const body = await res.json();

    assert.equal(body.receipt_type, 'ORDER_PAYMENT_RECEIPT');
    assert.equal(body.session_id, null);
    assert.equal(body.destination.fulfillment_mode, 'SeatDelivery');
    assert.equal(body.destination.screen_label, 'Screen 1');
    assert.equal(body.destination.seat_number, 'E4');
    assert.equal(body.derived_status, 'PartiallyPaid');
    assert.equal(body.is_closed, false);
    assert.equal(body.total_payable_paise, 32000);
    assert.equal(body.net_valid_paise, 12000);
    assert.equal(body.remaining_balance_paise, 20000);
    assert.equal(body.delivered_by_staff_id, undefined);
  });

  it('returns Unpaid receipt accurately and never marks unpaid order as settled', async () => {
    const res = await fetch(`${baseUrl}/customer/v1/orders/${ORDER_UNPAID}/receipt`, {
      headers: { 'x-tracking-token': TRACK_UNPAID },
    });
    assert.equal(res.status, 200);
    const body = await res.json();

    assert.equal(body.derived_status, 'Unpaid');
    assert.equal(body.is_closed, false);
    assert.equal(body.closure_kind, null);
    assert.equal(body.net_valid_paise, 0);
    assert.equal(body.remaining_balance_paise, 18000);
  });

  it('enforces cross-tenant isolation, outlet assignment, and customer tracking token security', async () => {
    // Cross-tenant bill read -> 404
    const crossTenant = await fetch(`${baseUrl}/staff/v1/bills/${BILL_TENANT_B}/receipt?outlet_id=${OUTLET_A1}`, {
      headers: { Cookie: staffCookie },
    });
    assert.equal(crossTenant.status, 404);

    // Unassigned outlet -> 403 outlet_access_denied
    const unauthOutlet = await fetch(`${baseUrl}/staff/v1/bills/${BILL_OUTLET_A2}/receipt?outlet_id=${OUTLET_A2}`, {
      headers: { Cookie: staffCookie },
    });
    assert.equal(unauthOutlet.status, 403);

    // Missing customer tracking token -> 401
    const noToken = await fetch(`${baseUrl}/customer/v1/orders/${ORDER_CINEMA}/receipt`);
    assert.equal(noToken.status, 401);

    // Invalid customer tracking token -> 401
    const badToken = await fetch(`${baseUrl}/customer/v1/orders/${ORDER_CINEMA}/receipt`, {
      headers: { 'x-tracking-token': 'wrong-token' },
    });
    assert.equal(badToken.status, 401);

    // Order UUID supplied as x-tracking-token -> 401 (never accepted as capability)
    const uuidAsHeader = await fetch(`${baseUrl}/customer/v1/orders/${ORDER_CINEMA}/receipt`, {
      headers: { 'x-tracking-token': ORDER_CINEMA },
    });
    assert.equal(uuidAsHeader.status, 401);

    // Order UUID supplied as Bearer credential -> 401
    const uuidAsBearer = await fetch(`${baseUrl}/customer/v1/orders/${ORDER_CINEMA}/receipt`, {
      headers: { Authorization: `Bearer ${ORDER_CINEMA}` },
    });
    assert.equal(uuidAsBearer.status, 401);

    // Valid Bearer tracking token -> 200
    const validBearer = await fetch(`${baseUrl}/customer/v1/orders/${ORDER_CINEMA}/receipt`, {
      headers: { Authorization: `Bearer ${TRACK_CINEMA}` },
    });
    assert.equal(validBearer.status, 200);

    // Valid guest-session cookie for this order -> 200 and never leaks tokens
    const validCookie = await fetch(`${baseUrl}/customer/v1/orders/${ORDER_CINEMA}/receipt`, {
      headers: { Cookie: `asso_guest_session=${GUEST_TOKEN_CINEMA}` },
    });
    assert.equal(validCookie.status, 200, await validCookie.clone().text());
    const cookieBody = await validCookie.json();
    assert.equal(cookieBody.tracking_token, undefined);
    assert.equal(cookieBody.guest_session_id, undefined);

    // Different guest-session cookie in same tenant -> 401
    const otherCookie = await fetch(`${baseUrl}/customer/v1/orders/${ORDER_CINEMA}/receipt`, {
      headers: { Cookie: `asso_guest_session=${GUEST_TOKEN_OTHER}` },
    });
    assert.equal(otherCookie.status, 401);

    // Cross-tenant guest-session cookie -> denied (401 on guest-session mismatch or 404 under RLS)
    const crossTenantCookie = await fetch(`${baseUrl}/customer/v1/orders/${ORDER_CINEMA}/receipt`, {
      headers: { Cookie: `asso_guest_session=${GUEST_TOKEN_TENANT_B}` },
    });
    assert.ok(crossTenantCookie.status === 401 || crossTenantCookie.status === 404);

    // Invalid explicit x-tracking-token combined with valid guest cookie fails closed -> 401
    const invalidTokenWithValidCookie = await fetch(`${baseUrl}/customer/v1/orders/${ORDER_CINEMA}/receipt`, {
      headers: {
        'x-tracking-token': ORDER_CINEMA,
        Cookie: `asso_guest_session=${GUEST_TOKEN_CINEMA}`,
      },
    });
    assert.equal(invalidTokenWithValidCookie.status, 401);

    // Valid x-tracking-token works even when accompanied by an expired/invalid guest cookie;
    // expired/invalid guest cookie alone returns 401.
    const validTokenExpiredCookie = await fetch(`${baseUrl}/customer/v1/orders/${ORDER_CINEMA}/receipt`, {
      headers: {
        'x-tracking-token': TRACK_CINEMA,
        Cookie: 'asso_guest_session=expired_or_invalid_guest_cookie_token',
      },
    });
    assert.equal(validTokenExpiredCookie.status, 200);

    const expiredCookieOnly = await fetch(`${baseUrl}/customer/v1/orders/${ORDER_CINEMA}/receipt`, {
      headers: {
        Cookie: 'asso_guest_session=expired_or_invalid_guest_cookie_token',
      },
    });
    assert.equal(expiredCookieOnly.status, 401);

    // Token in URL query param (?token= and ?tracking_token=) -> 400 url_token_transport_forbidden
    const urlToken = await fetch(`${baseUrl}/customer/v1/orders/${ORDER_CINEMA}/receipt?token=${TRACK_CINEMA}`);
    assert.equal(urlToken.status, 400);
    const urlTrackingToken = await fetch(`${baseUrl}/customer/v1/orders/${ORDER_CINEMA}/receipt?tracking_token=${TRACK_CINEMA}`);
    assert.equal(urlTrackingToken.status, 400);
  });

  it('ApiClient.getStaffBillReceipt and getCustomerOrderReceipt use expected paths and x-tracking-token header', async () => {
    const client = new ApiClient(baseUrl);

    const custReceipt = await client.getCustomerOrderReceipt(ORDER_CINEMA, TRACK_CINEMA);
    assert.equal(custReceipt.receipt_type, 'ORDER_PAYMENT_RECEIPT');
    assert.equal(custReceipt.order_id, ORDER_CINEMA);
    assert.equal(custReceipt.derived_status, 'PartiallyPaid');
    assert.equal(custReceipt.remaining_balance_paise, 20000);

    const origFetch = globalThis.fetch;
    globalThis.fetch = (url, init = {}) => {
      const headers = new Headers(init.headers);
      headers.set('Cookie', staffCookie);
      return origFetch(url, { ...init, headers });
    };
    try {
      const staffReceipt = await client.getStaffBillReceipt(BILL_SETTLED_DINEIN, OUTLET_A1);
      assert.equal(staffReceipt.receipt_type, 'ORDER_PAYMENT_RECEIPT');
      assert.equal(staffReceipt.bill_id, BILL_SETTLED_DINEIN);
      assert.equal(staffReceipt.is_closed, true);
      assert.equal(staffReceipt.closure_kind, 'Settled');
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
