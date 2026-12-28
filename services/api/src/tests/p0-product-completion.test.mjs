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
import { ApiClient } from '../../../../packages/api-client/src/index.ts';

const MIGRATIONS_DIR = path.resolve('packages/db/migrations');
const JOURNAL_PATH = path.join(MIGRATIONS_DIR, 'meta', '_journal.json');

const TENANT_ID = '99000000-0000-4000-8000-000000000001';
const OUTLET_ID = '99100000-0000-4000-8000-000000000001';
const OWNER_STAFF_ID = '99200000-0000-4000-8000-000000000001';
const TARGET_STAFF_ID = '99200000-0000-4000-8000-000000000002';
const OWNER_SUPA_ID = '99300000-0000-4000-8000-000000000001';
const TARGET_SUPA_ID = '99300000-0000-4000-8000-000000000002';
const ASSIGNMENT_ID = '99400000-0000-4000-8000-000000000001';
const JWT_SECRET = 'p0-completion-test-jwt-secret-32chars!';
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

describe('P0: ApiClient.revokeAdminStaffRole contract & RBAC verification', () => {
  let pg;
  let db;
  let server;
  let baseUrl;
  let ownerCookie;
  let cashierCookie;

  before(async () => {
    pg = new PGlite();
    await applyMigrations(pg);
    db = drizzle(pg);

    await pg.exec(`
      INSERT INTO "tenants" ("id", "name", "slug", "status") VALUES
        ('${TENANT_ID}', 'P0 Bistro', 'p0-bistro', 'Active');
      INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone", "currency", "kds_handover_mode", "is_active") VALUES
        ('${OUTLET_ID}', '${TENANT_ID}', 'Main Outlet', 'Asia/Kolkata', 'INR', 'STATION_DIRECT', true);
      INSERT INTO "staff_users" ("id", "tenant_id", "supabase_user_id", "email", "name", "role", "is_active", "is_email_verified", "requires_verification") VALUES
        ('${OWNER_STAFF_ID}', '${TENANT_ID}', '${OWNER_SUPA_ID}', 'owner@p0.local', 'Owner', 'Manager', true, true, false),
        ('${TARGET_STAFF_ID}', '${TENANT_ID}', '${TARGET_SUPA_ID}', 'cashier@p0.local', 'Cashier', 'Staff', true, true, false);
      INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id") VALUES
        ('${TENANT_ID}', '${OWNER_STAFF_ID}', '${OUTLET_ID}'),
        ('${TENANT_ID}', '${TARGET_STAFF_ID}', '${OUTLET_ID}');
    `);

    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${TENANT_ID}, true)`);
      await provisionDefaultFinanceRolePermissions(tx, TENANT_ID);
      await tx.execute(sql`
        INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status")
        SELECT ${TENANT_ID}::uuid, ${OWNER_STAFF_ID}::uuid, id, NULL, 'active'
        FROM "role_templates" WHERE "tenant_id" = ${TENANT_ID}::uuid AND "role_name" = 'BusinessOwner' LIMIT 1
      `);
      await tx.execute(sql`
        INSERT INTO "staff_role_assignments" ("id", "tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status")
        SELECT ${ASSIGNMENT_ID}::uuid, ${TENANT_ID}::uuid, ${TARGET_STAFF_ID}::uuid, id, ${OUTLET_ID}::uuid, 'active'
        FROM "role_templates" WHERE "tenant_id" = ${TENANT_ID}::uuid AND "role_name" = 'Cashier' LIMIT 1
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

    const ownerAuth = await fetch(`${baseUrl}/staff/v1/auth/session`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${signJwt(OWNER_SUPA_ID)}`, Origin: 'http://localhost:3000', 'X-ASSO-Requested-With': 'web-client' },
    });
    ownerCookie = (ownerAuth.headers.get('set-cookie') || '').split(';')[0];

    const cashierAuth = await fetch(`${baseUrl}/staff/v1/auth/session`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${signJwt(TARGET_SUPA_ID)}`, Origin: 'http://localhost:3000', 'X-ASSO-Requested-With': 'web-client' },
    });
    cashierCookie = (cashierAuth.headers.get('set-cookie') || '').split(';')[0];
  });

  after(async () => {
    await server?.close();
    await pg?.close();
  });

  it('rejects empty assignment_id client-side before sending request', async () => {
    const client = new ApiClient(baseUrl);
    await assert.rejects(() => client.revokeAdminStaffRole('', 'token'), /assignment_id is required/);
  });

  it('rejects unauthenticated and unauthorized (Cashier) revocation attempts', async () => {
    const client = new ApiClient(baseUrl);
    await assert.rejects(() => client.revokeAdminStaffRole(ASSIGNMENT_ID), /Missing or invalid staff session token|401/i);

    const origFetch = globalThis.fetch;
    globalThis.fetch = (url, init = {}) => {
      const headers = new Headers(init.headers);
      headers.set('Cookie', cashierCookie);
      headers.set('Origin', 'http://localhost:3000');
      headers.set('X-ASSO-Requested-With', 'web-client');
      return origFetch(url, { ...init, headers });
    };
    try {
      await assert.rejects(() => client.revokeAdminStaffRole(ASSIGNMENT_ID), /permission|forbidden|403/i);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('returns API error for unknown/invalid assignment_id', async () => {
    const client = new ApiClient(baseUrl);
    const origFetch = globalThis.fetch;
    globalThis.fetch = (url, init = {}) => {
      const headers = new Headers(init.headers);
      headers.set('Cookie', ownerCookie);
      headers.set('Origin', 'http://localhost:3000');
      headers.set('X-ASSO-Requested-With', 'web-client');
      return origFetch(url, { ...init, headers });
    };
    try {
      await assert.rejects(() => client.revokeAdminStaffRole('99999999-9999-4000-8000-999999999999'));
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('revokes an active role assignment using assignment_id and persists in DB', async () => {
    const client = new ApiClient(baseUrl);
    const origFetch = globalThis.fetch;
    globalThis.fetch = (url, init = {}) => {
      const headers = new Headers(init.headers);
      headers.set('Cookie', ownerCookie);
      headers.set('Origin', 'http://localhost:3000');
      headers.set('X-ASSO-Requested-With', 'web-client');
      return origFetch(url, { ...init, headers });
    };
    try {
      const res = await client.revokeAdminStaffRole(ASSIGNMENT_ID);
      assert.ok(res);
    } finally {
      globalThis.fetch = origFetch;
    }

    const check = await pg.query(`SELECT status FROM staff_role_assignments WHERE id = $1`, [ASSIGNMENT_ID]);
    assert.equal(check.rows[0].status, 'revoked');
  });
});
