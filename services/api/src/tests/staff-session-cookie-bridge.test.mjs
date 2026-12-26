/**
 * services/api/src/tests/staff-session-cookie-bridge.test.mjs
 *
 * End-to-end Fastify HTTP integration tests for P0-03 Option A:
 * Supabase JWT exchange -> Opaque HttpOnly staff session cookie -> /auth/me -> /auth/logout.
 * Runs strictly against an isolated transient PGlite instance (migrations 0000-0028).
 */

import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { buildServer } from '../server.ts';

const MIGRATIONS_DIR = path.resolve('packages/db/migrations');
const JOURNAL_PATH = path.join(MIGRATIONS_DIR, 'meta', '_journal.json');

const JWT_SECRET = 'test-p0-03-hs256-signing-secret-min-32-chars!!';
const JWT_ISSUER = 'https://dev-test-ref.supabase.co/auth/v1';
const ALLOWED_ORIGIN = 'http://localhost:3000';

const TENANT_A = '10000000-0000-4000-8000-000000000301';
const OUTLET_A1 = '10100000-0000-4000-8000-000000000301';
const OUTLET_A2 = '10200000-0000-4000-8000-000000000301';
const STAFF_ACTIVE = '11000000-0000-4000-8000-000000000301';
const STAFF_INACTIVE = '11000000-0000-4000-8000-000000000302';
const STAFF_UNVERIFIED = '11000000-0000-4000-8000-000000000303';
const SUPA_ACTIVE = '12000000-0000-4000-8000-000000000301';
const SUPA_INACTIVE = '12000000-0000-4000-8000-000000000302';
const SUPA_UNVERIFIED = '12000000-0000-4000-8000-000000000303';
const SUPA_UNKNOWN = '12000000-0000-4000-8000-000000000999';
const ROLE_MANAGER_ID = '13000000-0000-4000-8000-000000000301';

function signTestJwt(claims, options = {}) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(
    JSON.stringify({
      iss: options.iss ?? JWT_ISSUER,
      aud: options.aud ?? 'authenticated',
      iat: nowSec,
      auth_time: nowSec,
      exp: options.exp ?? nowSec + 3600,
      ...claims,
    }),
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', options.secret ?? JWT_SECRET)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${sig}`;
}

function extractSetCookie(res, name) {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.find((c) => c.startsWith(`${name}=`));
}

function extractCookiePair(setCookieHeader) {
  return setCookieHeader.split(';')[0];
}

describe('P0-03 Option A — Fastify Opaque Staff Session Cookie Bridge Suite', () => {
  let pg;
  let server;
  let prevOrigin;
  let prevNodeEnv;

  before(async () => {
    prevOrigin = process.env.WEB_APP_ORIGIN;
    prevNodeEnv = process.env.NODE_ENV;
    process.env.WEB_APP_ORIGIN = ALLOWED_ORIGIN;
    process.env.NODE_ENV = 'test';

    pg = new PGlite();
    await pg.exec(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
          CREATE ROLE asso_app_user NOLOGIN NOSUPERUSER NOBYPASSRLS;
        END IF;
      END $$;
    `);

    const journal = JSON.parse(fs.readFileSync(JOURNAL_PATH, 'utf8'));
    for (const entry of journal.entries) {
      const sqlContent = fs.readFileSync(path.join(MIGRATIONS_DIR, `${entry.tag}.sql`), 'utf8');
      await pg.exec(sqlContent);
    }

    await pg.exec(`
      INSERT INTO "tenants" ("id", "name", "slug") VALUES ('${TENANT_A}', 'Spice Pavilion Test', 'spice-pavilion-p003');
      INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone", "is_active") VALUES
        ('${OUTLET_A1}', '${TENANT_A}', 'Koramangala Main', 'Asia/Kolkata', true),
        ('${OUTLET_A2}', '${TENANT_A}', 'Indiranagar Branch', 'Asia/Kolkata', true);

      INSERT INTO "staff_users" ("id", "tenant_id", "supabase_user_id", "email", "name", "role", "is_active", "is_email_verified", "requires_verification") VALUES
        ('${STAFF_ACTIVE}', '${TENANT_A}', '${SUPA_ACTIVE}', 'alice@spice.local', 'Alice Manager', 'RestaurantManager', true, true, false),
        ('${STAFF_INACTIVE}', '${TENANT_A}', '${SUPA_INACTIVE}', 'inactive@spice.local', 'Inactive Staff', 'Cashier', false, true, false),
        ('${STAFF_UNVERIFIED}', '${TENANT_A}', '${SUPA_UNVERIFIED}', 'unverified@spice.local', 'Unverified Staff', 'Cashier', true, false, true);

      INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id") VALUES
        ('${TENANT_A}', '${STAFF_ACTIVE}', '${OUTLET_A1}');

      INSERT INTO "role_templates" ("id", "tenant_id", "role_name", "role_type", "is_enabled") VALUES
        ('${ROLE_MANAGER_ID}', '${TENANT_A}', 'Outlet Manager', 'custom', true);

      INSERT INTO "role_permissions" ("tenant_id", "role_template_id", "permission_id") VALUES
        ('${TENANT_A}', '${ROLE_MANAGER_ID}', 'orders.accept'),
        ('${TENANT_A}', '${ROLE_MANAGER_ID}', 'menu.price.update');

      INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status") VALUES
        ('${TENANT_A}', '${STAFF_ACTIVE}', '${ROLE_MANAGER_ID}', '${OUTLET_A1}', 'active');
    `);

    const db = drizzle(pg);
    server = await buildServer({
      fastifyOptions: { logger: false },
      databaseOptions: { db },
      rateLimitConfig: {
        staffLogin: { max: 100, timeWindow: 60_000 },
      },
      jwtVerifierOptions: {
        mode: 'legacy_hs256',
        secret: JWT_SECRET,
        issuer: JWT_ISSUER,
        audience: 'authenticated',
      },
    });
  });

  after(async () => {
    await server?.close();
    await pg?.close();
    if (prevOrigin === undefined) delete process.env.WEB_APP_ORIGIN;
    else process.env.WEB_APP_ORIGIN = prevOrigin;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
  });

  test('1. POST /staff/v1/auth/session exchanges valid JWT for opaque HttpOnly cookie & stores SHA-256 hash only', async () => {
    const providerSessId = crypto.randomUUID();
    const jwt = signTestJwt({ sub: SUPA_ACTIVE, session_id: providerSessId });

    const res = await server.inject({
      method: 'POST',
      url: '/staff/v1/auth/session',
      headers: {
        authorization: `Bearer ${jwt}`,
        origin: ALLOWED_ORIGIN,
        'x-asso-requested-with': 'web-client',
      },
    });

    assert.equal(res.statusCode, 200);
    assert.match(String(res.headers['cache-control']), /no-store/);
    assert.equal(res.headers['referrer-policy'], 'no-referrer');

    const setCookie = extractSetCookie(res, 'asso_staff_session');
    assert.ok(setCookie, 'Expected asso_staff_session Set-Cookie header');
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Lax/);
    assert.match(setCookie, /Path=\//);
    assert.doesNotMatch(setCookie, /Domain=/i);

    const maxAgeMatch = setCookie.match(/Max-Age=(\d+)/);
    assert.ok(maxAgeMatch, 'Expected Max-Age attribute');
    const maxAge = Number(maxAgeMatch[1]);
    assert.ok(maxAge > 0 && maxAge <= 43200, `Expected 0 < Max-Age <= 43200, got ${maxAge}`);

    const rawToken = decodeURIComponent(extractCookiePair(setCookie).split('=')[1]);
    const bodyText = res.body;
    assert.equal(bodyText.includes(rawToken), false, 'Raw cookie token must never appear in JSON');
    assert.equal(bodyText.includes(jwt), false, 'Raw Supabase JWT must never appear in JSON');

    const body = res.json();
    assert.equal(body.staff_user.id, STAFF_ACTIVE);
    assert.equal(body.assigned_outlets.length, 1);
    assert.equal(body.assigned_outlets[0].id, OUTLET_A1);
    assert.equal(body.role_assignments.length, 1);
    assert.equal(body.role_assignments[0].role_name, 'Outlet Manager');
    assert.deepEqual(
      body.permissions.map((p) => p.permission_id),
      ['menu.price.update', 'orders.accept'],
    );

    // Verify DB stores SHA-256 hex digest only (never raw token)
    const expectedHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const dbRow = await pg.query(
      `SELECT session_token_hash FROM staff_sessions WHERE provider_session_id = $1`,
      [providerSessId],
    );
    assert.equal(dbRow.rows[0].session_token_hash, expectedHash);
    assert.notEqual(dbRow.rows[0].session_token_hash, rawToken);
  });

  test('2. Two session exchanges generate distinct opaque random tokens', async () => {
    const jwt1 = signTestJwt({ sub: SUPA_ACTIVE, session_id: crypto.randomUUID() });
    const jwt2 = signTestJwt({ sub: SUPA_ACTIVE, session_id: crypto.randomUUID() });

    const r1 = await server.inject({
      method: 'POST',
      url: '/staff/v1/auth/session',
      headers: { authorization: `Bearer ${jwt1}` },
    });
    const r2 = await server.inject({
      method: 'POST',
      url: '/staff/v1/auth/session',
      headers: { authorization: `Bearer ${jwt2}` },
    });

    assert.equal(r1.statusCode, 200);
    assert.equal(r2.statusCode, 200);
    assert.notEqual(
      extractCookiePair(extractSetCookie(r1, 'asso_staff_session')),
      extractCookiePair(extractSetCookie(r2, 'asso_staff_session')),
    );
  });

  test('3. Rejects invalid, expired, wrong-issuer, and missing session_id JWTs on session exchange', async () => {
    const cases = [
      signTestJwt({ sub: SUPA_ACTIVE, session_id: crypto.randomUUID() }, { secret: 'wrong-secret-01234567890123456789' }),
      signTestJwt({ sub: SUPA_ACTIVE, session_id: crypto.randomUUID() }, { exp: Math.floor(Date.now() / 1000) - 60 }),
      signTestJwt({ sub: SUPA_ACTIVE, session_id: crypto.randomUUID() }, { iss: 'https://evil.supabase.co/auth/v1' }),
      signTestJwt({ sub: SUPA_ACTIVE }),
    ];

    for (const badJwt of cases) {
      const res = await server.inject({
        method: 'POST',
        url: '/staff/v1/auth/session',
        headers: { authorization: `Bearer ${badJwt}` },
      });
      assert.equal(res.statusCode, 401);
      assert.equal(extractSetCookie(res, 'asso_staff_session'), undefined);
    }
  });

  test('4. Rejects unknown, inactive, and unverified staff accounts on session exchange', async () => {
    for (const sub of [SUPA_UNKNOWN, SUPA_INACTIVE, SUPA_UNVERIFIED]) {
      const jwt = signTestJwt({ sub, session_id: crypto.randomUUID() });
      const res = await server.inject({
        method: 'POST',
        url: '/staff/v1/auth/session',
        headers: { authorization: `Bearer ${jwt}` },
      });
      assert.equal(res.statusCode, 401);
    }
  });

  test('5. GET /staff/v1/auth/me works via HttpOnly cookie and does NOT refresh idle clock (passive_polling)', async () => {
    const provId = crypto.randomUUID();
    const jwt = signTestJwt({ sub: SUPA_ACTIVE, session_id: provId });
    const loginRes = await server.inject({
      method: 'POST',
      url: '/staff/v1/auth/session',
      headers: { authorization: `Bearer ${jwt}` },
    });
    const cookiePair = extractCookiePair(extractSetCookie(loginRes, 'asso_staff_session'));

    // Backdate last_activity_at by 30 minutes
    await pg.query(
      `UPDATE staff_sessions SET last_activity_at = now() - INTERVAL '30 minutes' WHERE provider_session_id = $1`,
      [provId],
    );
    const beforeRow = await pg.query(
      `SELECT last_activity_at FROM staff_sessions WHERE provider_session_id = $1`,
      [provId],
    );

    const meRes = await server.inject({
      method: 'GET',
      url: '/staff/v1/auth/me',
      headers: { cookie: cookiePair },
    });

    assert.equal(meRes.statusCode, 200);
    assert.match(String(meRes.headers['cache-control']), /no-store/);
    assert.equal(meRes.json().staff_user.email, 'alice@spice.local');

    const afterRow = await pg.query(
      `SELECT last_activity_at FROM staff_sessions WHERE provider_session_id = $1`,
      [provId],
    );
    assert.equal(
      new Date(afterRow.rows[0].last_activity_at).getTime(),
      new Date(beforeRow.rows[0].last_activity_at).getTime(),
      'passive_polling GET /auth/me must not extend last_activity_at',
    );
  });

  test('6. Invalid cookie fails closed with 401 and clears cookie (Max-Age=0)', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/staff/v1/auth/me',
      headers: { cookie: `asso_staff_session=${crypto.randomBytes(32).toString('base64url')}` },
    });
    assert.equal(res.statusCode, 401);
    const cleared = extractSetCookie(res, 'asso_staff_session');
    assert.ok(cleared, 'Expected Set-Cookie clearing header');
    assert.match(cleared, /Max-Age=0/);
  });

  test('7. No silent fallback: invalid Bearer header with valid cookie is rejected with 401', async () => {
    const jwt = signTestJwt({ sub: SUPA_ACTIVE, session_id: crypto.randomUUID() });
    const loginRes = await server.inject({
      method: 'POST',
      url: '/staff/v1/auth/session',
      headers: { authorization: `Bearer ${jwt}` },
    });
    const cookiePair = extractCookiePair(extractSetCookie(loginRes, 'asso_staff_session'));

    const res = await server.inject({
      method: 'GET',
      url: '/staff/v1/auth/me',
      headers: {
        authorization: 'Bearer invalid.jwt.token',
        cookie: cookiePair,
      },
    });
    assert.equal(res.statusCode, 401);
  });

  test('8. CSRF protection rejects cookie mutations missing custom header or allowed Origin', async () => {
    const jwt = signTestJwt({ sub: SUPA_ACTIVE, session_id: crypto.randomUUID() });
    const loginRes = await server.inject({
      method: 'POST',
      url: '/staff/v1/auth/session',
      headers: { authorization: `Bearer ${jwt}` },
    });
    const cookiePair = extractCookiePair(extractSetCookie(loginRes, 'asso_staff_session'));

    // Missing X-ASSO-Requested-With
    const missingHeader = await server.inject({
      method: 'POST',
      url: '/staff/v1/auth/logout',
      headers: { cookie: cookiePair, origin: ALLOWED_ORIGIN },
    });
    assert.equal(missingHeader.statusCode, 403);
    assert.equal(missingHeader.json().error.code, 'csrf_header_required');

    // Wrong Origin
    const badOrigin = await server.inject({
      method: 'POST',
      url: '/staff/v1/auth/logout',
      headers: {
        cookie: cookiePair,
        origin: 'https://attacker.example',
        'x-asso-requested-with': 'web-client',
      },
    });
    assert.equal(badOrigin.statusCode, 403);
    assert.equal(badOrigin.json().error.code, 'csrf_origin_rejected');

    // Valid Origin + custom header succeeds
    const validLogout = await server.inject({
      method: 'POST',
      url: '/staff/v1/auth/logout',
      headers: {
        cookie: cookiePair,
        origin: ALLOWED_ORIGIN,
        'x-asso-requested-with': 'web-client',
      },
    });
    assert.equal(validLogout.statusCode, 200);
    assert.match(extractSetCookie(validLogout, 'asso_staff_session'), /Max-Age=0/);

    // Subsequent call with revoked cookie fails closed with 401
    const afterLogout = await server.inject({
      method: 'GET',
      url: '/staff/v1/auth/me',
      headers: { cookie: cookiePair },
    });
    assert.equal(afterLogout.statusCode, 401);
    assert.match(extractSetCookie(afterLogout, 'asso_staff_session'), /Max-Age=0/);
  });

  test('9. Idle-expired (>1h) and absolute-expired (>12h) cookies fail closed and clear cookie', async () => {
    const idleProvId = crypto.randomUUID();
    const idleJwt = signTestJwt({ sub: SUPA_ACTIVE, session_id: idleProvId });
    const idleLogin = await server.inject({
      method: 'POST',
      url: '/staff/v1/auth/session',
      headers: { authorization: `Bearer ${idleJwt}` },
    });
    const idleCookie = extractCookiePair(extractSetCookie(idleLogin, 'asso_staff_session'));
    await pg.query(
      `UPDATE staff_sessions SET last_activity_at = now() - INTERVAL '65 minutes' WHERE provider_session_id = $1`,
      [idleProvId],
    );
    const idleRes = await server.inject({
      method: 'GET',
      url: '/staff/v1/auth/me',
      headers: { cookie: idleCookie },
    });
    assert.equal(idleRes.statusCode, 401);
    assert.match(extractSetCookie(idleRes, 'asso_staff_session'), /Max-Age=0/);

    const absProvId = crypto.randomUUID();
    const absJwt = signTestJwt({ sub: SUPA_ACTIVE, session_id: absProvId });
    const absLogin = await server.inject({
      method: 'POST',
      url: '/staff/v1/auth/session',
      headers: { authorization: `Bearer ${absJwt}` },
    });
    const absCookie = extractCookiePair(extractSetCookie(absLogin, 'asso_staff_session'));
    await pg.query(
      `UPDATE staff_sessions SET authenticated_at = now() - INTERVAL '13 hours', absolute_expires_at = now() - INTERVAL '1 hour' WHERE provider_session_id = $1`,
      [absProvId],
    );
    const absRes = await server.inject({
      method: 'GET',
      url: '/staff/v1/auth/me',
      headers: { cookie: absCookie },
    });
    assert.equal(absRes.statusCode, 401);
    assert.match(extractSetCookie(absRes, 'asso_staff_session'), /Max-Age=0/);
  });

  test('10. Existing Bearer JWT API compatibility and /admin/v1 cookie compatibility work', async () => {
    const provId = crypto.randomUUID();
    const jwt = signTestJwt({ sub: SUPA_ACTIVE, session_id: provId });

    // Bearer on /staff/v1/orders
    const ordersRes = await server.inject({
      method: 'GET',
      url: `/staff/v1/orders?outlet_id=${OUTLET_A1}`,
      headers: { authorization: `Bearer ${jwt}` },
    });
    assert.equal(ordersRes.statusCode, 200);

    // Exchange for cookie, then call /admin/v1/service-contexts via cookie only
    const loginRes = await server.inject({
      method: 'POST',
      url: '/staff/v1/auth/session',
      headers: { authorization: `Bearer ${jwt}` },
    });
    const cookiePair = extractCookiePair(extractSetCookie(loginRes, 'asso_staff_session'));
    const adminRes = await server.inject({
      method: 'GET',
      url: `/admin/v1/service-contexts?outlet_id=${OUTLET_A1}`,
      headers: { cookie: cookiePair },
    });
    assert.equal(adminRes.statusCode, 200);
  });

  test('11. Production environment uses __Host-asso_staff_session cookie with Secure flag and no Domain', async () => {
    const saved = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const jwt = signTestJwt({ sub: SUPA_ACTIVE, session_id: crypto.randomUUID() });
      const res = await server.inject({
        method: 'POST',
        url: '/staff/v1/auth/session',
        headers: { authorization: `Bearer ${jwt}` },
      });
      assert.equal(res.statusCode, 200);
      const prodCookie = extractSetCookie(res, '__Host-asso_staff_session');
      assert.ok(prodCookie, 'Expected __Host-asso_staff_session in production');
      assert.match(prodCookie, /Secure/);
      assert.match(prodCookie, /HttpOnly/);
      assert.match(prodCookie, /Path=\//);
      assert.match(prodCookie, /SameSite=Lax/);
      assert.doesNotMatch(prodCookie, /Domain=/i);
    } finally {
      process.env.NODE_ENV = saved;
    }
  });
});
