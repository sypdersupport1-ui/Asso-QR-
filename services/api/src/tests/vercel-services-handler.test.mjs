import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { sql } from 'drizzle-orm';
import handler, { getVercelServer, resetVercelServerForTests } from '../vercel.ts';
import { validateKeyConfig, getEncryptionKey } from '../domain/qr-crypto.ts';
import { resolveSupabaseCaCert } from '../infra/db.ts';
import { provisionDefaultFinanceRolePermissions } from '../domain/rbac-service.ts';

const MIGRATIONS_DIR = path.resolve('packages/db/migrations');
const JOURNAL_PATH = path.join(MIGRATIONS_DIR, 'meta', '_journal.json');

const TENANT_ID = '98000000-0000-4000-8000-000000000001';
const OUTLET_ID = '98100000-0000-4000-8000-000000000001';
const SCREEN_ID = '98200000-0000-4000-8000-000000000001';
const CONTEXT_ID = '98300000-0000-4000-8000-000000000001';
const CATEGORY_ID = '98400000-0000-4000-8000-000000000001';
const ITEM_ID = '98500000-0000-4000-8000-000000000001';
const STAFF_ID = '98600000-0000-4000-8000-000000000001';
const SUPABASE_USER_ID = '98700000-0000-4000-8000-000000000001';
const ROLE_TEMPLATE_ID = '98800000-0000-4000-8000-000000000001';
const JWT_SECRET = 'vercel-services-test-jwt-secret-32chars!';
const JWT_ISSUER = 'https://yznwzcouhqgnovwqcgla.supabase.co/auth/v1';

function createHs256Jwt(payload, secret) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

async function applyAllMigrations(pg) {
  await pg.exec(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'asso_app_user') THEN
        CREATE ROLE asso_app_user NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated NOLOGIN;
      END IF;
    END $$;
  `);

  const journal = JSON.parse(fs.readFileSync(JOURNAL_PATH, 'utf8'));
  for (const entry of journal.entries) {
    const sqlText = fs.readFileSync(path.join(MIGRATIONS_DIR, `${entry.tag}.sql`), 'utf8');
    await pg.exec(sqlText);
  }
}

describe('Vercel Services configuration and Fastify serverless handler', () => {
  let pg;
  let httpServer;
  let baseUrl;
  let prevEnv = {};

  before(async () => {
    prevEnv = {
      ASSO_QR_ENCRYPTION_KEY_V1: process.env.ASSO_QR_ENCRYPTION_KEY_V1,
      ASSO_DEPLOY_ENV: process.env.ASSO_DEPLOY_ENV,
      CORS_ALLOWED_ORIGINS: process.env.CORS_ALLOWED_ORIGINS,
      STAFF_SESSION_COOKIE_SECURE: process.env.STAFF_SESSION_COOKIE_SECURE,
      GUEST_SESSION_COOKIE_SECURE: process.env.GUEST_SESSION_COOKIE_SECURE,
      SP11_GUEST_SESSION_ENABLED: process.env.SP11_GUEST_SESSION_ENABLED,
      TRUST_PROXY: process.env.TRUST_PROXY,
    };

    process.env.ASSO_QR_ENCRYPTION_KEY_V1 = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
    process.env.ASSO_DEPLOY_ENV = 'demo';
    process.env.CORS_ALLOWED_ORIGINS = 'https://asso-qr.vercel.app';
    process.env.STAFF_SESSION_COOKIE_SECURE = 'true';
    process.env.GUEST_SESSION_COOKIE_SECURE = 'true';
    process.env.SP11_GUEST_SESSION_ENABLED = 'true';
    process.env.TRUST_PROXY = '1';

    pg = new PGlite();
    await applyAllMigrations(pg);
    const db = drizzle(pg);

    await pg.exec(`
      INSERT INTO "tenants" ("id", "name", "slug", "status") VALUES
        ('${TENANT_ID}', 'Vercel Cinema Tenant', 'vercel-cinema', 'Active');

      INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone", "currency", "kds_handover_mode", "is_active", "universal_cinema_enabled") VALUES
        ('${OUTLET_ID}', '${TENANT_ID}', 'Uptown Demo Cinema', 'Asia/Kolkata', 'INR', 'STATION_DIRECT', true, true);

      INSERT INTO "cinema_screens" ("id", "tenant_id", "outlet_id", "screen_code", "screen_label", "is_active") VALUES
        ('${SCREEN_ID}', '${TENANT_ID}', '${OUTLET_ID}', 'SCREEN-1', 'Screen 1', true);

      INSERT INTO "service_contexts" ("id", "tenant_id", "outlet_id", "label", "context_type", "uses_table_session", "is_active", "context_generation") VALUES
        ('${CONTEXT_ID}', '${TENANT_ID}', '${OUTLET_ID}', 'Cinema Universal', 'SeatDelivery', false, true, 1);

      INSERT INTO "menu_categories" ("id", "tenant_id", "name", "display_order", "is_active") VALUES
        ('${CATEGORY_ID}', '${TENANT_ID}', 'Snacks', 1, true);

      INSERT INTO "menu_items" ("id", "tenant_id", "category_id", "name", "master_price_paise", "is_active") VALUES
        ('${ITEM_ID}', '${TENANT_ID}', '${CATEGORY_ID}', 'Salted Popcorn', 25000, true);

      INSERT INTO "staff_users" ("id", "tenant_id", "supabase_user_id", "email", "name", "role", "is_active", "is_email_verified", "requires_verification") VALUES
        ('${STAFF_ID}', '${TENANT_ID}', '${SUPABASE_USER_ID}', 'demo-owner@asso.local', 'Demo Owner', 'Manager', true, true, false);

      INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id") VALUES
        ('${TENANT_ID}', '${STAFF_ID}', '${OUTLET_ID}');
    `);

    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${TENANT_ID}, true)`);
      await provisionDefaultFinanceRolePermissions(tx, TENANT_ID);
      await tx.execute(sql`
        INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status")
        SELECT ${TENANT_ID}::uuid, ${STAFF_ID}::uuid, id, NULL, 'active'
        FROM "role_templates"
        WHERE "tenant_id" = ${TENANT_ID}::uuid AND "role_name" = 'BusinessOwner'
        LIMIT 1
      `);
    });

    await resetVercelServerForTests();

    // Verify concurrent cold-start safety & instance reuse
    const [s1, s2] = await Promise.all([
      getVercelServer({
        fastifyOptions: { logger: false },
        databaseOptions: { db },
        jwtVerifierOptions: {
          mode: 'legacy_hs256',
          secret: JWT_SECRET,
          issuer: JWT_ISSUER,
          audience: 'authenticated',
        },
      }),
      getVercelServer(),
    ]);

    assert.equal(s1, s2, 'Concurrent first requests must reuse the same Fastify instance');
    assert.equal(s1.server.listening, false, 'Serverless Fastify instance must NOT call server.listen()');

    httpServer = http.createServer((req, res) => {
      handler(req, res).catch((err) => {
        res.statusCode = 500;
        res.end(err.message);
      });
    });

    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const addr = httpServer.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    if (httpServer) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
    await resetVercelServerForTests();
    await pg?.close();

    for (const [key, val] of Object.entries(prevEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });

  it('defines valid root vercel.json Services routing without capturing Next.js pages', () => {
    assert.equal(fs.existsSync(path.resolve('services/api/vercel.json')), false, 'Nested services/api/vercel.json must not conflict with root Vercel Services');
    const config = JSON.parse(fs.readFileSync(path.resolve('vercel.json'), 'utf8'));
    assert.equal(config.services.web.root, 'apps/web');
    assert.equal(config.services.web.framework, 'nextjs');
    assert.equal(config.services.api.root, 'services/api');
    assert.equal(config.services.api.runtime, 'node');
    assert.equal(config.services.api.entrypoint, 'src/server.ts');
    assert.equal(config.services.api.devCommand, 'node src/server.ts');
    assert.deepEqual(config.regions, ['bom1']);
    assert.equal(config.services.api.functions['src/server.ts'].maxDuration, 30);
    assert.equal(config.services.api.functions['src/server.ts'].includeFiles, 'certs/**');
    const caPem = resolveSupabaseCaCert();
    assert.match(caPem, /BEGIN CERTIFICATE/);

    const sources = config.rewrites.map((r) => [r.source, r.destination.service]);
    assert.deepEqual(sources, [
      ['/health', 'api'],
      ['/healthz', 'api'],
      ['/customer/v1/(.*)', 'api'],
      ['/staff/v1/(.*)', 'api'],
      ['/admin/v1/(.*)', 'api'],
      ['/(.*)', 'web'],
    ]);
  });

  it('resets cached serverPromise if initialization fails so subsequent calls can recover', async () => {
    await resetVercelServerForTests();
    await assert.rejects(
      () =>
        getVercelServer({
          fastifyOptions: { logger: false },
          databaseOptions: { connectionString: '' },
          skipDatabase: false,
        }),
    );

    const recovered = await getVercelServer({
      fastifyOptions: { logger: false },
      skipDatabase: true,
    });
    assert.ok(recovered);
    await resetVercelServerForTests();

    // Restore PGlite-backed server for remaining HTTP tests
    const db = drizzle(pg);
    await getVercelServer({
      fastifyOptions: { logger: false },
      databaseOptions: { db },
      jwtVerifierOptions: {
        mode: 'legacy_hs256',
        secret: JWT_SECRET,
        issuer: JWT_ISSUER,
        audience: 'authenticated',
      },
    });
  });

  it('serves /health, cinema discovery, staff auth + CSRF, customer ordering, and KDS via Vercel handler', async () => {
    // 1. Health
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const healthBody = await healthRes.json();
    assert.equal(healthBody.status, 'ok');
    assert.equal(healthBody.service, 'asso-api');

    // 2. Customer cinema discovery
    const cinemasRes = await fetch(`${baseUrl}/customer/v1/universal/cinemas`, {
      headers: { Origin: 'https://asso-qr.vercel.app' },
    });
    assert.equal(cinemasRes.status, 200);
    assert.equal(cinemasRes.headers.get('access-control-allow-origin'), 'https://asso-qr.vercel.app');
    const cinemasBody = await cinemasRes.json();
    assert.equal(cinemasBody.cinemas.length, 1);
    assert.equal(cinemasBody.cinemas[0].outlet_id, OUTLET_ID);

    // 3. Staff authentication + HttpOnly/Secure/SameSite cookie + CSRF
    const nowSec = Math.floor(Date.now() / 1000);
    const jwt = createHs256Jwt(
      {
        sub: SUPABASE_USER_ID,
        aud: 'authenticated',
        iss: JWT_ISSUER,
        iat: nowSec,
        auth_time: nowSec,
        exp: nowSec + 3600,
        session_id: crypto.randomUUID(),
      },
      JWT_SECRET,
    );

    const authRes = await fetch(`${baseUrl}/staff/v1/auth/session`, {
      method: 'POST',
      headers: {
        Origin: 'https://asso-qr.vercel.app',
        Authorization: `Bearer ${jwt}`,
        'X-ASSO-Requested-With': 'web-client',
      },
    });
    assert.equal(authRes.status, 200);
    const staffSetCookie = authRes.headers.get('set-cookie') || '';
    assert.match(staffSetCookie, /HttpOnly/i);
    assert.match(staffSetCookie, /SameSite=Lax/i);
    assert.match(staffSetCookie, /Secure/i);
    const staffCookiePair = staffSetCookie.split(';')[0];

    // CSRF rejection on cookie-authenticated mutation without X-ASSO-Requested-With
    const csrfRes = await fetch(`${baseUrl}/staff/v1/admin/outlets/${OUTLET_ID}/screens`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://asso-qr.vercel.app',
        Cookie: staffCookiePair,
      },
      body: JSON.stringify({ code: 'SCREEN-2', label: 'Screen 2' }),
    });
    assert.equal(csrfRes.status, 403);
    const csrfBody = await csrfRes.json();
    assert.equal(csrfBody.error.code, 'csrf_header_required');

    // 4. Customer universal session + order placement
    const guestRes = await fetch(`${baseUrl}/customer/v1/universal/session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://asso-qr.vercel.app',
      },
      body: JSON.stringify({
        tenant_id: TENANT_ID,
        outlet_id: OUTLET_ID,
        screen_id: SCREEN_ID,
        seat_number: 'A5',
      }),
    });
    assert.equal(guestRes.status, 200);
    const guestSetCookie = guestRes.headers.get('set-cookie') || '';
    assert.match(guestSetCookie, /asso_guest_session=/);
    assert.match(guestSetCookie, /HttpOnly/i);
    assert.match(guestSetCookie, /SameSite=Lax/i);
    assert.match(guestSetCookie, /Secure/i);
    const guestCookiePair = guestSetCookie.split(';')[0];

    const orderRes = await fetch(`${baseUrl}/customer/v1/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://asso-qr.vercel.app',
        Cookie: guestCookiePair,
        'Idempotency-Key': `vercel-test-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        items: [{ item_id: ITEM_ID, quantity: 1 }],
      }),
    });
    assert.equal(orderRes.status, 201);
    const orderBody = await orderRes.json();
    assert.equal(orderBody.fulfillment_mode, 'SeatDelivery');
    assert.equal(orderBody.seat_number, 'A5');

    // 5. KDS route access with staff cookie
    const kdsRes = await fetch(`${baseUrl}/staff/v1/outlets/${OUTLET_ID}/kds/tickets`, {
      headers: {
        Origin: 'https://asso-qr.vercel.app',
        Cookie: staffCookiePair,
      },
    });
    assert.equal(kdsRes.status, 200);
    const kdsBody = await kdsRes.json();
    assert.ok(Array.isArray(kdsBody.tickets));
  });

  it('enforces NODE_ENV=production + ASSO_DEPLOY_ENV=demo key rules without weakening Production KMS', () => {
    const savedNodeEnv = process.env.NODE_ENV;
    const savedDeployEnv = process.env.ASSO_DEPLOY_ENV;
    const savedKey = process.env.ASSO_QR_ENCRYPTION_KEY_V1;
    const savedKms = process.env.ASSO_QR_KMS_PROVIDER;

    try {
      process.env.NODE_ENV = 'production';
      process.env.ASSO_DEPLOY_ENV = 'demo';
      delete process.env.ASSO_QR_KMS_PROVIDER;

      // 1. Dedicated non-fallback key in Demo with NODE_ENV=production succeeds
      process.env.ASSO_QR_ENCRYPTION_KEY_V1 = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
      validateKeyConfig();
      assert.equal(getEncryptionKey(1).toString('hex'), process.env.ASSO_QR_ENCRYPTION_KEY_V1);

      // 2. Fallback dev key is forbidden in Demo
      process.env.ASSO_QR_ENCRYPTION_KEY_V1 = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      assert.throws(() => validateKeyConfig(), /fallback encryption key is forbidden/i);

      // 3. Missing key is forbidden in Demo
      delete process.env.ASSO_QR_ENCRYPTION_KEY_V1;
      assert.throws(() => validateKeyConfig(), /demo startup halted/i);

      // 4. Production (without ASSO_DEPLOY_ENV=demo) still requires KMS even with a 64-char env key
      delete process.env.ASSO_DEPLOY_ENV;
      process.env.ASSO_QR_ENCRYPTION_KEY_V1 = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
      assert.throws(() => validateKeyConfig(), /Approved Cloud KMS provider/i);
    } finally {
      if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = savedNodeEnv;
      if (savedDeployEnv === undefined) delete process.env.ASSO_DEPLOY_ENV;
      else process.env.ASSO_DEPLOY_ENV = savedDeployEnv;
      if (savedKey === undefined) delete process.env.ASSO_QR_ENCRYPTION_KEY_V1;
      else process.env.ASSO_QR_ENCRYPTION_KEY_V1 = savedKey;
      if (savedKms === undefined) delete process.env.ASSO_QR_KMS_PROVIDER;
      else process.env.ASSO_QR_KMS_PROVIDER = savedKms;
    }
  });
});
