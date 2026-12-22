/**
 * packages/db/src/tests/migration-0028-staff-session-cookie-bridge.test.mjs
 *
 * Isolated transient PGlite verification suite for Migration 0028 (P0-03 Option A).
 * Verifies schema constraints, FORCE RLS, anonymous SHA-256 cookie lookup policy,
 * cross-tenant isolation, idle/absolute/revocation enforcement, and least-privilege grants.
 */

import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const MIGRATIONS_DIR = path.resolve('packages/db/migrations');
const JOURNAL_PATH = path.join(MIGRATIONS_DIR, 'meta', '_journal.json');

const TENANT_A = '10000000-0000-4000-8000-000000000028';
const TENANT_B = '20000000-0000-4000-8000-000000000028';
const STAFF_A = '11000000-0000-4000-8000-000000000028';
const STAFF_B = '21000000-0000-4000-8000-000000000028';
const SUPA_A = '12000000-0000-4000-8000-000000000028';
const SUPA_B = '22000000-0000-4000-8000-000000000028';

const SESS_ACTIVE_A = '13000000-0000-4000-8000-000000000001';
const SESS_REVOKED_A = '13000000-0000-4000-8000-000000000002';
const SESS_IDLE_EXP_A = '13000000-0000-4000-8000-000000000003';
const SESS_ABS_EXP_A = '13000000-0000-4000-8000-000000000004';
const SESS_ACTIVE_B = '23000000-0000-4000-8000-000000000001';

const sha256 = (val) => crypto.createHash('sha256').update(val).digest('hex');

const TOKEN_ACTIVE_A = crypto.randomBytes(32).toString('base64url');
const TOKEN_REVOKED_A = crypto.randomBytes(32).toString('base64url');
const TOKEN_IDLE_EXP_A = crypto.randomBytes(32).toString('base64url');
const TOKEN_ABS_EXP_A = crypto.randomBytes(32).toString('base64url');
const TOKEN_ACTIVE_B = crypto.randomBytes(32).toString('base64url');

const HASH_ACTIVE_A = sha256(TOKEN_ACTIVE_A);
const HASH_REVOKED_A = sha256(TOKEN_REVOKED_A);
const HASH_IDLE_EXP_A = sha256(TOKEN_IDLE_EXP_A);
const HASH_ABS_EXP_A = sha256(TOKEN_ABS_EXP_A);
const HASH_ACTIVE_B = sha256(TOKEN_ACTIVE_B);

describe('Migration 0028 Staff Session Opaque Cookie Bridge Suite (P0-03 Option A)', () => {
  let db;

  before(async () => {
    db = new PGlite();
    await db.exec(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
          CREATE ROLE asso_app_user NOLOGIN NOSUPERUSER NOBYPASSRLS;
        END IF;
      END $$;
    `);

    const journal = JSON.parse(fs.readFileSync(JOURNAL_PATH, 'utf8'));
    for (const entry of journal.entries) {
      const sqlContent = fs.readFileSync(path.join(MIGRATIONS_DIR, `${entry.tag}.sql`), 'utf8');
      await db.exec(sqlContent);
    }

    // Seed two isolated tenants and verified staff users
    await db.exec(`
      INSERT INTO "tenants" ("id", "name", "slug") VALUES
        ('${TENANT_A}', 'Tenant A Diner', 'tenant-a-diner-0028'),
        ('${TENANT_B}', 'Tenant B Bistro', 'tenant-b-bistro-0028');

      INSERT INTO "staff_users" ("id", "tenant_id", "supabase_user_id", "email", "name", "role", "is_active", "is_email_verified", "requires_verification") VALUES
        ('${STAFF_A}', '${TENANT_A}', '${SUPA_A}', 'a@tenanta.local', 'Alice Manager', 'RestaurantManager', true, true, false),
        ('${STAFF_B}', '${TENANT_B}', '${SUPA_B}', 'b@tenantb.local', 'Bob Manager', 'RestaurantManager', true, true, false);

      INSERT INTO "staff_sessions" (
        "id", "tenant_id", "staff_user_id", "provider_session_id", "session_token_hash",
        "authenticated_at", "last_activity_at", "absolute_expires_at", "revoked_at", "revocation_reason"
      ) VALUES
        ('${SESS_ACTIVE_A}', '${TENANT_A}', '${STAFF_A}', '14000000-0000-4000-8000-000000000001', '${HASH_ACTIVE_A}',
          now(), now(), now() + INTERVAL '12 hours', NULL, NULL),
        ('${SESS_REVOKED_A}', '${TENANT_A}', '${STAFF_A}', '14000000-0000-4000-8000-000000000002', '${HASH_REVOKED_A}',
          now(), now(), now() + INTERVAL '12 hours', now(), 'user_logout'),
        ('${SESS_IDLE_EXP_A}', '${TENANT_A}', '${STAFF_A}', '14000000-0000-4000-8000-000000000003', '${HASH_IDLE_EXP_A}',
          now() - INTERVAL '2 hours', now() - INTERVAL '65 minutes', now() + INTERVAL '10 hours', NULL, NULL),
        ('${SESS_ABS_EXP_A}', '${TENANT_A}', '${STAFF_A}', '14000000-0000-4000-8000-000000000004', '${HASH_ABS_EXP_A}',
          now() - INTERVAL '13 hours', now() - INTERVAL '10 minutes', now() - INTERVAL '1 hour', NULL, NULL),
        ('${SESS_ACTIVE_B}', '${TENANT_B}', '${STAFF_B}', '24000000-0000-4000-8000-000000000001', '${HASH_ACTIVE_B}',
          now(), now(), now() + INTERVAL '12 hours', NULL, NULL);
    `);
  });

  after(async () => {
    await db.close();
  });

  test('1. Migration 0028 enforces FORCE ROW LEVEL SECURITY on staff_sessions', async () => {
    const res = await db.query(`
      SELECT relrowsecurity, relforcerowsecurity
      FROM pg_class
      WHERE relname = 'staff_sessions'
    `);
    assert.equal(res.rows[0].relrowsecurity, true);
    assert.equal(res.rows[0].relforcerowsecurity, true);
  });

  test('2. Rejects non-SHA256 hex format in session_token_hash (chk_staff_sessions_token_hash_format)', async () => {
    await assert.rejects(
      async () => {
        await db.query(`
          INSERT INTO "staff_sessions" ("tenant_id", "staff_user_id", "provider_session_id", "session_token_hash", "authenticated_at", "last_activity_at", "absolute_expires_at")
          VALUES ('${TENANT_A}', '${STAFF_A}', '14000000-0000-4000-8000-000000000099', 'raw-plaintext-token-not-hex', now(), now(), now() + INTERVAL '12 hours')
        `);
      },
      /chk_staff_sessions_token_hash_format|check constraint/,
    );
  });

  test('3. Rejects duplicate non-null session_token_hash (partial unique index)', async () => {
    await assert.rejects(
      async () => {
        await db.query(`
          INSERT INTO "staff_sessions" ("tenant_id", "staff_user_id", "provider_session_id", "session_token_hash", "authenticated_at", "last_activity_at", "absolute_expires_at")
          VALUES ('${TENANT_A}', '${STAFF_A}', '14000000-0000-4000-8000-000000000098', '${HASH_ACTIVE_A}', now(), now(), now() + INTERVAL '12 hours')
        `);
      },
      /uq_staff_sessions_token_hash|unique constraint|duplicate key/,
    );
  });

  test('4. Rejects absolute_expires_at exceeding 12 hours or preceding authenticated_at', async () => {
    await assert.rejects(
      async () => {
        await db.query(`
          INSERT INTO "staff_sessions" ("tenant_id", "staff_user_id", "provider_session_id", "authenticated_at", "last_activity_at", "absolute_expires_at")
          VALUES ('${TENANT_A}', '${STAFF_A}', '14000000-0000-4000-8000-000000000097', now(), now(), now() + INTERVAL '13 hours')
        `);
      },
      /chk_staff_sessions_lifetime_bounds|check constraint/,
    );

    await assert.rejects(
      async () => {
        await db.query(`
          INSERT INTO "staff_sessions" ("tenant_id", "staff_user_id", "provider_session_id", "authenticated_at", "last_activity_at", "absolute_expires_at")
          VALUES ('${TENANT_A}', '${STAFF_A}', '14000000-0000-4000-8000-000000000096', now(), now(), now() - INTERVAL '1 minute')
        `);
      },
      /chk_staff_sessions_lifetime_bounds|check constraint/,
    );
  });

  test('5. Anonymous hash lookup as asso_app_user resolves ONLY active, matching session', async () => {
    await db.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE asso_app_user');
      await tx.query(`SELECT set_config('app.current_tenant_id', '', true)`);
      await tx.query(`SELECT set_config('app.current_staff_session_token_hash', $1, true)`, [HASH_ACTIVE_A]);

      const res = await tx.query(`SELECT id, tenant_id, staff_user_id FROM "staff_sessions"`);
      assert.equal(res.rows.length, 1);
      assert.equal(res.rows[0].id, SESS_ACTIVE_A);
      assert.equal(res.rows[0].tenant_id, TENANT_A);
    });
  });

  test('6. Anonymous lookup rejects unknown, revoked, idle-expired, and absolute-expired sessions', async () => {
    for (const hash of [sha256('unknown-token'), HASH_REVOKED_A, HASH_IDLE_EXP_A, HASH_ABS_EXP_A]) {
      await db.transaction(async (tx) => {
        await tx.exec('SET LOCAL ROLE asso_app_user');
        await tx.query(`SELECT set_config('app.current_tenant_id', '', true)`);
        await tx.query(`SELECT set_config('app.current_staff_session_token_hash', $1, true)`, [hash]);

        const res = await tx.query(`SELECT id FROM "staff_sessions"`);
        assert.equal(res.rows.length, 0, `Expected 0 rows for invalid/expired/revoked hash`);
      });
    }
  });

  test('7. Cross-tenant isolation: Tenant A cannot resolve Tenant B session even with Tenant B hash', async () => {
    await db.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE asso_app_user');
      await tx.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [TENANT_A]);
      await tx.query(`SELECT set_config('app.current_staff_session_token_hash', $1, true)`, [HASH_ACTIVE_B]);

      const res = await tx.query(`SELECT id FROM "staff_sessions" WHERE id = $1`, [SESS_ACTIVE_B]);
      assert.equal(res.rows.length, 0);
    });
  });

  test('8. Least-privilege column UPDATE grants deny mutating immutable identity/expiry fields', async () => {
    // Immutable columns must fail with SQLSTATE 42501
    for (const stmt of [
      `UPDATE "staff_sessions" SET "tenant_id" = '${TENANT_B}' WHERE "id" = '${SESS_ACTIVE_A}'`,
      `UPDATE "staff_sessions" SET "provider_session_id" = 'tampered' WHERE "id" = '${SESS_ACTIVE_A}'`,
      `UPDATE "staff_sessions" SET "absolute_expires_at" = now() + INTERVAL '11 hours' WHERE "id" = '${SESS_ACTIVE_A}'`,
    ]) {
      await assert.rejects(
        async () => {
          await db.transaction(async (tx) => {
            await tx.exec('SET LOCAL ROLE asso_app_user');
            await tx.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [TENANT_A]);
            await tx.query(stmt);
          });
        },
        (err) => err.code === '42501' || /permission denied/i.test(err.message),
      );
    }

    // Lifecycle columns must succeed
    await db.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE asso_app_user');
      await tx.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [TENANT_A]);
      const upd = await tx.query(`
        UPDATE "staff_sessions"
        SET "last_activity_at" = now()
        WHERE "id" = '${SESS_ACTIVE_A}'
        RETURNING "id"
      `);
      assert.equal(upd.rows.length, 1);
    });
  });
});
