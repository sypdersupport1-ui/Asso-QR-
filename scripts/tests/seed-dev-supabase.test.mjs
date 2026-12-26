/**
 * scripts/tests/seed-dev-supabase.test.mjs
 *
 * Isolated local verification tests for PO-DIR-ASSO-DEV-HARDENING-02:
 * 1. Seeder transaction atomicity against transient in-memory PGlite (0000-0030)
 *    - Happy path commits all 9 fixture tables
 *    - Simulated failure in a later write rolls back all earlier writes (0 rows persisted)
 *    - Idempotent re-run preserves exact row counts
 * 2. runDevSupabaseSeed connection/BEGIN/COMMIT error & rollback guards (mock client, zero network)
 *    - Guard failures abort before clientFactory/connect() is called
 *    - Connection failure never issues ROLLBACK and still closes client
 *    - BEGIN failure never issues ROLLBACK and still closes client
 *    - COMMIT failure issues ROLLBACK, rethrows original error, and closes client
 * 3. Static contract check of scripts/sql/bootstrap-runtime-role.sql (NOT executed)
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import {
  executeDevSupabaseSeedTransaction,
  runDevSupabaseSeed,
} from '../seed-dev-supabase.ts';
import { APPROVED_DEV_PROJECT_REF } from '../../packages/db/src/infra/development-guard.ts';

const MIGRATIONS_DIR = path.resolve('packages/db/migrations');
const JOURNAL_PATH = path.join(MIGRATIONS_DIR, 'meta', '_journal.json');
const BOOTSTRAP_SQL_PATH = path.resolve('scripts/sql/bootstrap-runtime-role.sql');

const SEED_TABLES = [
  'tenants',
  'outlets',
  'kitchen_stations',
  'staff_users',
  'staff_outlet_assignments',
  'staff_operator_credentials',
  'menu_categories',
  'menu_items',
  'menu_category_station_routes',
];

async function createMigratedPGlite() {
  const db = new PGlite();
  await db.exec(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
        CREATE ROLE asso_app_user NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
      END IF;
    END $$;
  `);

  const journal = JSON.parse(fs.readFileSync(JOURNAL_PATH, 'utf8'));
  for (const entry of journal.entries) {
    const sqlContent = fs.readFileSync(path.join(MIGRATIONS_DIR, `${entry.tag}.sql`), 'utf8');
    for (const stmt of sqlContent
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter(Boolean)) {
      await db.query(stmt);
    }
  }
  return db;
}

async function getTableCounts(db) {
  const counts = {};
  for (const table of SEED_TABLES) {
    const res = await db.query(`SELECT COUNT(*)::int AS cnt FROM "${table}"`);
    counts[table] = res.rows[0].cnt;
  }
  return counts;
}

describe('PO-DIR-ASSO-DEV-HARDENING-02: Seeder Transaction Atomicity (Isolated PGlite)', () => {
  let db;

  before(async () => {
    db = await createMigratedPGlite();
  });

  after(async () => {
    if (db) await db.close();
  });

  it('1. Simulated failure on a later write rolls back all earlier seed writes', async () => {
    const recordedCommands = [];
    const failingClient = {
      async query(sql) {
        const trimmed = sql.trim();
        if (trimmed === 'BEGIN' || trimmed === 'COMMIT' || trimmed === 'ROLLBACK') {
          recordedCommands.push(trimmed);
        }
        if (trimmed.includes('INSERT INTO menu_items')) {
          recordedCommands.push('FAIL:menu_items');
          throw new Error('simulated failure on menu_items insert');
        }
        return db.query(sql);
      },
    };

    await assert.rejects(
      async () => await executeDevSupabaseSeedTransaction(failingClient),
      /simulated failure on menu_items insert/,
    );

    assert.deepEqual(recordedCommands, ['BEGIN', 'FAIL:menu_items', 'ROLLBACK']);

    const counts = await getTableCounts(db);
    for (const table of SEED_TABLES) {
      assert.equal(counts[table], 0, `Expected 0 rows in ${table} after ROLLBACK, got ${counts[table]}`);
    }
  });

  it('2. Successful run commits all 9 fixture tables and second run is idempotent', async () => {
    const commands = [];
    const trackingClient = {
      async query(sql) {
        const trimmed = sql.trim();
        if (trimmed === 'BEGIN' || trimmed === 'COMMIT' || trimmed === 'ROLLBACK') {
          commands.push(trimmed);
        }
        return db.query(sql);
      },
    };

    await executeDevSupabaseSeedTransaction(trackingClient);
    assert.deepEqual(commands, ['BEGIN', 'COMMIT']);

    const firstCounts = await getTableCounts(db);
    assert.deepEqual(firstCounts, {
      tenants: 1,
      outlets: 2,
      kitchen_stations: 3,
      staff_users: 5,
      staff_outlet_assignments: 6,
      staff_operator_credentials: 5,
      menu_categories: 5,
      menu_items: 8,
      menu_category_station_routes: 3,
    });

    // Second run must succeed idempotently without duplicating rows
    commands.length = 0;
    await executeDevSupabaseSeedTransaction(trackingClient);
    assert.deepEqual(commands, ['BEGIN', 'COMMIT']);

    const secondCounts = await getTableCounts(db);
    assert.deepEqual(secondCounts, firstCounts);
  });
});

describe('PO-DIR-ASSO-DEV-HARDENING-02: runDevSupabaseSeed Guard & Lifecycle (Mocked Client)', () => {
  const validUrl = `postgresql://postgres.${APPROVED_DEV_PROJECT_REF}:placeholder@aws-0-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require`;

  async function withSeedEnv(overrides, fn) {
    const keys = [
      'NODE_ENV',
      'SEED_DATABASE_URL',
      'SUPABASE_DEV_PROJECT_REF',
      'SUPABASE_URL',
    ];
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    try {
      for (const k of keys) delete process.env[k];
      for (const [k, v] of Object.entries(overrides)) {
        if (v !== undefined) process.env[k] = v;
      }
      await fn();
    } finally {
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  }

  it('3. Connection failure does not issue ROLLBACK and still closes client', async () => {
    const calls = [];
    await withSeedEnv(
      {
        NODE_ENV: 'test',
        SEED_DATABASE_URL: validUrl,
        SUPABASE_DEV_PROJECT_REF: APPROVED_DEV_PROJECT_REF,
      },
      async () => {
        await assert.rejects(
          async () =>
            await runDevSupabaseSeed({
              clientFactory: () => ({
                async connect() {
                  calls.push('connect');
                  throw new Error('ECONNREFUSED simulated');
                },
                async query(sql) {
                  calls.push(`query:${sql.trim()}`);
                },
                async end() {
                  calls.push('end');
                },
              }),
            }),
          /ECONNREFUSED simulated/,
        );
      },
    );

    assert.deepEqual(calls, ['connect', 'end']);
  });

  it('4. BEGIN failure does not issue ROLLBACK and still closes client', async () => {
    const calls = [];
    await withSeedEnv(
      {
        NODE_ENV: 'test',
        SEED_DATABASE_URL: validUrl,
        SUPABASE_DEV_PROJECT_REF: APPROVED_DEV_PROJECT_REF,
      },
      async () => {
        await assert.rejects(
          async () =>
            await runDevSupabaseSeed({
              clientFactory: () => ({
                async connect() {
                  calls.push('connect');
                },
                async query(sql) {
                  calls.push(`query:${sql.trim()}`);
                  if (sql.trim() === 'BEGIN') {
                    throw new Error('BEGIN failed simulated');
                  }
                },
                async end() {
                  calls.push('end');
                },
              }),
            }),
          /BEGIN failed simulated/,
        );
      },
    );

    assert.deepEqual(calls, ['connect', 'query:BEGIN', 'end']);
  });

  it('5. COMMIT failure issues ROLLBACK, rethrows original error, and closes client', async () => {
    const calls = [];
    await withSeedEnv(
      {
        NODE_ENV: 'test',
        SEED_DATABASE_URL: validUrl,
        SUPABASE_DEV_PROJECT_REF: APPROVED_DEV_PROJECT_REF,
      },
      async () => {
        await assert.rejects(
          async () =>
            await runDevSupabaseSeed({
              clientFactory: () => ({
                async connect() {
                  calls.push('connect');
                },
                async query(sql) {
                  const trimmed = sql.trim();
                  if (trimmed === 'BEGIN' || trimmed === 'COMMIT' || trimmed === 'ROLLBACK') {
                    calls.push(`query:${trimmed}`);
                  }
                  if (trimmed === 'COMMIT') {
                    throw new Error('COMMIT failed simulated');
                  }
                },
                async end() {
                  calls.push('end');
                },
              }),
            }),
          /COMMIT failed simulated/,
        );
      },
    );

    assert.deepEqual(calls, ['connect', 'query:BEGIN', 'query:COMMIT', 'query:ROLLBACK', 'end']);
  });

  it('6. Guard rejection prevents client creation or connection', async () => {
    let factoryCalled = false;
    await withSeedEnv(
      {
        NODE_ENV: 'test',
        SEED_DATABASE_URL: validUrl,
        SUPABASE_DEV_PROJECT_REF: 'wrongprojectref00000',
      },
      async () => {
        await assert.rejects(
          async () =>
            await runDevSupabaseSeed({
              clientFactory: () => {
                factoryCalled = true;
                throw new Error('must not be called');
              },
            }),
          /UNKNOWN_DEV_PROJECT_REF/,
        );
      },
    );

    assert.equal(factoryCalled, false);
  });

  it('6b. Rejects direct database hostname and transaction pooler (6543) for SEED_DATABASE_URL', async () => {
    for (const [badUrl, expectedCode] of [
      [
        `postgresql://postgres:placeholder@db.${APPROVED_DEV_PROJECT_REF}.supabase.co:5432/postgres?sslmode=require`,
        /DIRECT_CONNECTION_REJECTED/,
      ],
      [
        `postgresql://postgres.${APPROVED_DEV_PROJECT_REF}:placeholder@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?sslmode=require`,
        /TRANSACTION_POOLER_REJECTED/,
      ],
    ]) {
      let factoryCalled = false;
      await withSeedEnv(
        {
          NODE_ENV: 'test',
          SEED_DATABASE_URL: badUrl,
          SUPABASE_DEV_PROJECT_REF: APPROVED_DEV_PROJECT_REF,
        },
        async () => {
          await assert.rejects(
            async () =>
              await runDevSupabaseSeed({
                clientFactory: () => {
                  factoryCalled = true;
                  throw new Error('must not be called');
                },
              }),
            expectedCode,
          );
        },
      );
      assert.equal(factoryCalled, false);
    }
  });

  it('6c. Direct CLI execution from space-containing repo path invokes runDevSupabaseSeed() and fails closed', () => {
    const child = spawnSync(process.execPath, [path.resolve('scripts/seed-dev-supabase.ts')], {
      cwd: process.cwd(),
      env: {
        NODE_ENV: 'test',
        PATH: process.env.PATH || '',
      },
      encoding: 'utf8',
    });

    assert.notEqual(child.status, 0, 'Must not silently exit 0 when launched directly');
    assert.match(child.stderr, /MissingConfigurationError: SEED_DATABASE_URL/);
  });
});

describe('PO-DIR-ASSO-DEV-HARDENING-02: bootstrap-runtime-role.sql Static Contract (NOT Executed)', () => {
  const sql = fs.readFileSync(BOOTSTRAP_SQL_PATH, 'utf8');
  const executableSql = sql
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');

  it('7. Inspects all five privileged pg_roles flags and fails closed without unsupported DDL', () => {
    for (const flag of ['rolsuper', 'rolcreatedb', 'rolcreaterole', 'rolreplication', 'rolbypassrls']) {
      assert.match(executableSql, new RegExp(`v_role\\.${flag}`), `Missing check for ${flag}`);
    }
    assert.match(executableSql, /RAISE EXCEPTION/);
    assert.match(executableSql, /ERRCODE = '55000'/);

    // Must not issue privileged attribute DDL that triggers 42501 on managed Supabase
    assert.doesNotMatch(executableSql, /\b(NOSUPERUSER|NOBYPASSRLS|NOREPLICATION|PASSWORD)\b/i);
  });

  it('8. Grants no table/sequence DML privileges and includes role + membership verification queries', () => {
    assert.doesNotMatch(
      executableSql,
      /GRANT\s+(SELECT|INSERT|UPDATE|DELETE|TRUNCATE|ALL)\b/i,
    );
    assert.match(executableSql, /GRANT CONNECT ON DATABASE postgres TO asso_app_user;/);
    assert.match(executableSql, /GRANT USAGE ON SCHEMA public TO asso_app_user;/);
    assert.match(executableSql, /REVOKE CREATE ON SCHEMA public FROM asso_app_user;/);
    assert.match(executableSql, /FROM pg_roles\s+WHERE rolname = 'asso_app_user';/i);
    assert.match(executableSql, /FROM pg_auth_members/i);
  });
});

describe('PO-DIR-ASSO-DEV-HARDENING-03: bootstrap-runtime-role.sql Membership Enforcement (Isolated PGlite)', () => {
  const bootstrapSql = fs.readFileSync(BOOTSTRAP_SQL_PATH, 'utf8');

  it('9. Clean runtime role with no memberships passes bootstrap and receives minimal CONNECT/USAGE', async () => {
    const db = new PGlite();
    try {
      await db.exec(bootstrapSql);

      const roleRes = await db.query(
        `SELECT rolsuper, rolcreatedb, rolcreaterole, rolcanlogin, rolreplication, rolbypassrls
         FROM pg_roles WHERE rolname = 'asso_app_user'`,
      );
      assert.equal(roleRes.rows.length, 1);
      assert.deepEqual(roleRes.rows[0], {
        rolsuper: false,
        rolcreatedb: false,
        rolcreaterole: false,
        rolcanlogin: true,
        rolreplication: false,
        rolbypassrls: false,
      });

      const memberRes = await db.query(
        `SELECT parent.rolname
         FROM pg_auth_members m
         JOIN pg_roles member ON member.oid = m.member
         JOIN pg_roles parent ON parent.oid = m.roleid
         WHERE member.rolname = 'asso_app_user'`,
      );
      assert.equal(memberRes.rows.length, 0);

      const privRes = await db.query(
        `SELECT
           has_database_privilege('asso_app_user', 'postgres', 'CONNECT') AS can_connect,
           has_schema_privilege('asso_app_user', 'public', 'USAGE') AS can_use_public,
           has_schema_privilege('asso_app_user', 'public', 'CREATE') AS can_create_public`,
      );
      assert.deepEqual(privRes.rows[0], {
        can_connect: true,
        can_use_public: true,
        can_create_public: false,
      });
    } finally {
      await db.close();
    }
  });

  it('10. Rejects direct role membership with SQLSTATE 55000 before granting privileges', async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        REVOKE CONNECT ON DATABASE postgres FROM PUBLIC;
        REVOKE USAGE ON SCHEMA public FROM PUBLIC;
        CREATE ROLE asso_app_user WITH LOGIN;
        CREATE ROLE direct_parent_role;
        GRANT direct_parent_role TO asso_app_user;
      `);

      await assert.rejects(
        async () => await db.exec(bootstrapSql),
        (err) => {
          assert.equal(err.code, '55000');
          assert.match(err.message, /direct_parent_role/);
          return true;
        },
      );

      // Rejection occurred in DO block before GRANT CONNECT / GRANT USAGE executed
      const privRes = await db.query(
        `SELECT
           has_database_privilege('asso_app_user', 'postgres', 'CONNECT') AS can_connect,
           has_schema_privilege('asso_app_user', 'public', 'USAGE') AS can_use_public`,
      );
      assert.deepEqual(privRes.rows[0], {
        can_connect: false,
        can_use_public: false,
      });
    } finally {
      await db.close();
    }
  });

  it('11. Rejects indirect/nested role membership with SQLSTATE 55000 before granting privileges', async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        REVOKE CONNECT ON DATABASE postgres FROM PUBLIC;
        REVOKE USAGE ON SCHEMA public FROM PUBLIC;
        CREATE ROLE asso_app_user WITH LOGIN;
        CREATE ROLE nested_grandparent_role;
        CREATE ROLE nested_parent_role;
        GRANT nested_grandparent_role TO nested_parent_role;
        GRANT nested_parent_role TO asso_app_user;
      `);

      await assert.rejects(
        async () => await db.exec(bootstrapSql),
        (err) => {
          assert.equal(err.code, '55000');
          assert.match(err.message, /nested_grandparent_role/);
          assert.match(err.message, /nested_parent_role/);
          return true;
        },
      );

      // Rejection occurred in DO block before GRANT CONNECT / GRANT USAGE executed
      const privRes = await db.query(
        `SELECT
           has_database_privilege('asso_app_user', 'postgres', 'CONNECT') AS can_connect,
           has_schema_privilege('asso_app_user', 'public', 'USAGE') AS can_use_public`,
      );
      assert.deepEqual(privRes.rows[0], {
        can_connect: false,
        can_use_public: false,
      });
    } finally {
      await db.close();
    }
  });
});
