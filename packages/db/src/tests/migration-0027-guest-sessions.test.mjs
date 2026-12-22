/**
 * packages/db/src/tests/migration-0027-guest-sessions.test.mjs
 *
 * Migration 0027 Guest Session Lookup Policy & Security Hardening Test Suite
 * Authority: Product Owner Authorization under Task 1.6.2, DECISION MIGRATION 0027, DEC-023, SP-11, Q-SP11A
 */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

describe('Migration 0027 Guest Session Lookup Policy & Security Suite', async () => {
  const db = new PGlite();

  // Create runtime unprivileged role
  await db.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
        CREATE ROLE asso_app_user WITH NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
      END IF;
    END $$;
  `);

  // Apply migrations 0000 through 0026
  const journal = JSON.parse(fs.readFileSync('packages/db/migrations/meta/_journal.json', 'utf8'));
  for (const entry of journal.entries) {
    if (entry.idx > 26) continue;
    const content = fs.readFileSync(`packages/db/migrations/${entry.tag}.sql`, 'utf8');
    for (const stmt of content.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean)) {
      await db.query(stmt);
    }
  }

  // Seed baseline tenants, outlets, staff, and service context
  const tenantA = '11111111-1111-1111-1111-111111111111';
  const tenantB = '99999999-9999-9999-9999-999999999999';
  const outletA = '22222222-2222-2222-2222-222222222221';
  const outletB = '88888888-8888-8888-8888-888888888888';
  const staffA = '33333333-3333-3333-3333-333333333333';
  const contextA = '44444444-4444-4444-4444-444444444444';
  const contextB = '44444444-4444-4444-4444-444444444449';

  await db.query(`INSERT INTO tenants (id, name, slug) VALUES ('${tenantA}', 'Spice Pavilion', 'spice-pavilion');`);
  await db.query(`INSERT INTO tenants (id, name, slug) VALUES ('${tenantB}', 'Other Tenant', 'other-tenant');`);
  await db.query(`INSERT INTO outlets (id, tenant_id, name, timezone) VALUES ('${outletA}', '${tenantA}', 'Main', 'Asia/Kolkata');`);
  await db.query(`INSERT INTO outlets (id, tenant_id, name, timezone) VALUES ('${outletB}', '${tenantB}', 'Other', 'Asia/Kolkata');`);
  await db.query(`INSERT INTO staff_users (id, tenant_id, name, email, role, requires_verification, is_email_verified) VALUES ('${staffA}', '${tenantA}', 'Alice', 'alice@example.com', 'RestaurantManager', false, true);`);
  await db.query(`INSERT INTO service_contexts (id, tenant_id, outlet_id, label, context_type, context_generation) VALUES ('${contextA}', '${tenantA}', '${outletA}', 'Table 4', 'DineIn', 1);`);
  await db.query(`INSERT INTO service_contexts (id, tenant_id, outlet_id, label, context_type, context_generation) VALUES ('${contextB}', '${tenantB}', '${outletB}', 'Table 99', 'DineIn', 1);`);

  // Seed pre-migration 0027 guest sessions across historical timestamps:
  // 1. Session created 1 hour ago, never refreshed
  const preMigTokenA = 'guest-session-raw-token-12345';
  const preMigHashA = crypto.createHash('sha256').update(preMigTokenA).digest('hex');
  const sessionPreA = '66666666-6666-6666-6666-666666666661';

  // 2. Already-expired legacy session (created 10 hours ago, refreshed at 8h ago, expired 6h ago)
  const expiredToken = 'guest-session-expired-legacy-token';
  const expiredHash = crypto.createHash('sha256').update(expiredToken).digest('hex');
  const sessionExpired = '66666666-6666-6666-6666-666666666662';

  // 3. Task 1.6.2 §1 Required Explicit Scenario:
  //    Session created 5 hours ago and refreshed 30 minutes ago (expires_at = NOW() + 90m)
  const created5hRefreshed30mToken = 'session-created-5h-refreshed-30m';
  const created5hRefreshed30mHash = crypto.createHash('sha256').update(created5hRefreshed30mToken).digest('hex');
  const session5hRefreshed30m = '66666666-6666-6666-6666-666666666663';

  // 4. Recently refreshed session: created 2 hours ago, refreshed 10 minutes ago (expires_at = NOW() + 110m)
  const refreshedToken = 'session-recently-refreshed-token';
  const refreshedHash = crypto.createHash('sha256').update(refreshedToken).digest('hex');
  const sessionRefreshed = '66666666-6666-6666-6666-666666666664';

  // 5. Boundary session: created 5h 50m ago, refreshed 5 minutes ago (expires_at unclamped would be NOW() + 115m)
  const boundaryToken = 'session-boundary-clamped-token';
  const boundaryHash = crypto.createHash('sha256').update(boundaryToken).digest('hex');
  const sessionBoundary = '66666666-6666-6666-6666-666666666665';

  await db.query(`
    INSERT INTO guest_sessions (id, tenant_id, outlet_id, context_id, context_generation, token_hash, expires_at, created_at)
    VALUES ('${sessionPreA}', '${tenantA}', '${outletA}', '${contextA}', 1, '${preMigHashA}', NOW() + INTERVAL '1 hour', NOW() - INTERVAL '1 hour');
  `);

  await db.query(`
    INSERT INTO guest_sessions (id, tenant_id, outlet_id, context_id, context_generation, token_hash, expires_at, created_at)
    VALUES ('${sessionExpired}', '${tenantA}', '${outletA}', '${contextA}', 1, '${expiredHash}', NOW() - INTERVAL '6 hours', NOW() - INTERVAL '10 hours');
  `);

  await db.query(`
    INSERT INTO guest_sessions (id, tenant_id, outlet_id, context_id, context_generation, token_hash, expires_at, created_at)
    VALUES ('${session5hRefreshed30m}', '${tenantA}', '${outletA}', '${contextA}', 1, '${created5hRefreshed30mHash}', NOW() + INTERVAL '90 minutes', NOW() - INTERVAL '5 hours');
  `);

  await db.query(`
    INSERT INTO guest_sessions (id, tenant_id, outlet_id, context_id, context_generation, token_hash, expires_at, created_at)
    VALUES ('${sessionRefreshed}', '${tenantA}', '${outletA}', '${contextA}', 1, '${refreshedHash}', NOW() + INTERVAL '110 minutes', NOW() - INTERVAL '2 hours');
  `);

  await db.query(`
    INSERT INTO guest_sessions (id, tenant_id, outlet_id, context_id, context_generation, token_hash, expires_at, created_at)
    VALUES ('${sessionBoundary}', '${tenantA}', '${outletA}', '${contextA}', 1, '${boundaryHash}', NOW() + INTERVAL '115 minutes', NOW() - INTERVAL '350 minutes');
  `);

  it('1. Migration 0027 applies cleanly on top of 0000-0026', async () => {
    const migration0027 = fs.readFileSync('packages/db/migrations/0027_guest_session_lookup_policy.sql', 'utf8');
    for (const stmt of migration0027.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean)) {
      await db.query(stmt);
    }
  });

  it('2. Backfills existing guest sessions accurately using backward-compatible activity derivation (Task 1.6.2 §1)', async () => {
    // 2a. Session created 5 hours ago and refreshed 30 minutes ago (Explicit Scenario)
    const res5h = await db.query(`SELECT id, created_at, expires_at, last_activity_at, absolute_expires_at FROM guest_sessions WHERE id = '${session5hRefreshed30m}';`);
    assert.equal(res5h.rows.length, 1);
    const row5h = res5h.rows[0];

    // absolute_expires_at is anchored to created_at + 6 hours (which is NOW() + 1 hour)
    const created5hMs = new Date(row5h.created_at).getTime();
    const abs5hMs = new Date(row5h.absolute_expires_at).getTime();
    assert.equal(Math.round((abs5hMs - created5hMs) / 1000), 6 * 3600);

    // Remaining lifetime must be preserved up to the 6h boundary:
    // Original expires_at was NOW() + 90m, but 6h ceiling is NOW() + 60m, so it is clamped to NOW() + 60m
    const expires5hMs = new Date(row5h.expires_at).getTime();
    assert.equal(expires5hMs, abs5hMs, 'expires_at must be capped at 6h absolute lifetime');
    assert.ok(expires5hMs > Date.now(), 'Session must retain its remaining validity (active, not expired)');
    const remainingSecs = Math.round((expires5hMs - Date.now()) / 1000);
    assert.ok(remainingSecs >= 3500 && remainingSecs <= 3700, 'Must have ~1 hour remaining lifetime');

    // last_activity_at is derived backward as ~30 minutes ago (NOW() - 30m)
    const act5hMs = new Date(row5h.last_activity_at).getTime();
    const actAgoSecs = Math.round((Date.now() - act5hMs) / 1000);
    assert.ok(actAgoSecs >= 1700 && actAgoSecs <= 1900, 'last_activity_at must reflect activity 30 minutes ago');
    assert.ok(act5hMs <= expires5hMs, 'last_activity_at must be <= expires_at');

    // 2b. Recently refreshed session (created 2h ago, refreshed 10m ago)
    const resRef = await db.query(`SELECT id, created_at, expires_at, last_activity_at, absolute_expires_at FROM guest_sessions WHERE id = '${sessionRefreshed}';`);
    assert.equal(resRef.rows.length, 1);
    const rowRef = resRef.rows[0];
    const actRefMs = new Date(rowRef.last_activity_at).getTime();
    const actRefAgoSecs = Math.round((Date.now() - actRefMs) / 1000);
    assert.ok(actRefAgoSecs >= 500 && actRefAgoSecs <= 700, 'last_activity_at must reflect activity 10 minutes ago');
    // expires_at is NOT clamped because created_at + 6h is NOW() + 4h, well past NOW() + 110m
    const expRefMs = new Date(rowRef.expires_at).getTime();
    assert.ok(expRefMs < new Date(rowRef.absolute_expires_at).getTime());

    // 2c. Already-expired legacy session (created 10h ago)
    const resExp = await db.query(`SELECT id, created_at, expires_at, last_activity_at, absolute_expires_at FROM guest_sessions WHERE id = '${sessionExpired}';`);
    assert.equal(resExp.rows.length, 1);
    const rowExp = resExp.rows[0];
    const absExpMs = new Date(rowExp.absolute_expires_at).getTime();
    assert.ok(absExpMs < Date.now(), 'Expired session absolute expiry must remain in the past');
    assert.ok(new Date(rowExp.expires_at).getTime() < Date.now(), 'Idle expiry must remain in the past');
    assert.ok(new Date(rowExp.last_activity_at).getTime() <= new Date(rowExp.expires_at).getTime(), 'last_activity_at <= expires_at');

    // 2d. Boundary session created 5h 50m ago
    const resBound = await db.query(`SELECT id, created_at, expires_at, last_activity_at, absolute_expires_at FROM guest_sessions WHERE id = '${sessionBoundary}';`);
    assert.equal(resBound.rows.length, 1);
    const rowBound = resBound.rows[0];
    const expiresBound = new Date(rowBound.expires_at).getTime();
    const absBound = new Date(rowBound.absolute_expires_at).getTime();
    assert.equal(expiresBound, absBound, 'expires_at clamped to absolute 6h ceiling');
    assert.ok(expiresBound > Date.now(), 'Valid for remaining ~10 minutes');
    assert.ok(new Date(rowBound.last_activity_at).getTime() <= expiresBound, 'last_activity_at <= expires_at');
  });

  it('3. Check constraint chk_guest_sessions_lifetime_bounds enforces all invariants (Task 1.6.2 §2)', async () => {
    // 3a. Rejects absolute_expires_at < created_at
    await assert.rejects(
      async () => {
        await db.query(`
          INSERT INTO guest_sessions (id, tenant_id, outlet_id, context_id, context_generation, token_hash, expires_at, last_activity_at, absolute_expires_at, created_at)
          VALUES (gen_random_uuid(), '${tenantA}', '${outletA}', '${contextA}', 1, 'hash_inv_1', NOW() + INTERVAL '1 hour', NOW(), NOW() - INTERVAL '1 hour', NOW());
        `);
      },
      (err) => {
        assert.match(err.message, /chk_guest_sessions_lifetime_bounds/);
        return true;
      },
    );

    // 3b. Rejects expires_at > absolute_expires_at
    await assert.rejects(
      async () => {
        await db.query(`
          INSERT INTO guest_sessions (id, tenant_id, outlet_id, context_id, context_generation, token_hash, expires_at, last_activity_at, absolute_expires_at, created_at)
          VALUES (gen_random_uuid(), '${tenantA}', '${outletA}', '${contextA}', 1, 'hash_inv_2', NOW() + INTERVAL '7 hours', NOW(), NOW() + INTERVAL '6 hours', NOW());
        `);
      },
      (err) => {
        assert.match(err.message, /chk_guest_sessions_lifetime_bounds/);
        return true;
      },
    );

    // 3c. Rejects last_activity_at > expires_at
    await assert.rejects(
      async () => {
        await db.query(`
          INSERT INTO guest_sessions (id, tenant_id, outlet_id, context_id, context_generation, token_hash, expires_at, last_activity_at, absolute_expires_at, created_at)
          VALUES (gen_random_uuid(), '${tenantA}', '${outletA}', '${contextA}', 1, 'hash_inv_3', NOW() + INTERVAL '1 hour', NOW() + INTERVAL '2 hours', NOW() + INTERVAL '6 hours', NOW());
        `);
      },
      (err) => {
        assert.match(err.message, /chk_guest_sessions_lifetime_bounds/);
        return true;
      },
    );

    // 3d. Rejects absolute_expires_at > created_at + 6 hours (Task 1.6.3 Invariant 2)
    await assert.rejects(
      async () => {
        await db.query(`
          INSERT INTO guest_sessions (id, tenant_id, outlet_id, context_id, context_generation, token_hash, expires_at, last_activity_at, absolute_expires_at, created_at)
          VALUES (gen_random_uuid(), '${tenantA}', '${outletA}', '${contextA}', 1, 'hash_inv_4', NOW() + INTERVAL '2 hours', NOW(), NOW() + INTERVAL '7 hours', NOW());
        `);
      },
      (err) => {
        assert.match(err.message, /chk_guest_sessions_lifetime_bounds/);
        return true;
      },
    );

    // 3e. Rejects expires_at > last_activity_at + 2 hours (Task 1.6.3 Invariant 5)
    await assert.rejects(
      async () => {
        await db.query(`
          INSERT INTO guest_sessions (id, tenant_id, outlet_id, context_id, context_generation, token_hash, expires_at, last_activity_at, absolute_expires_at, created_at)
          VALUES (gen_random_uuid(), '${tenantA}', '${outletA}', '${contextA}', 1, 'hash_inv_5', NOW() + INTERVAL '3 hours', NOW(), NOW() + INTERVAL '6 hours', NOW());
        `);
      },
      (err) => {
        assert.match(err.message, /chk_guest_sessions_lifetime_bounds/);
        return true;
      },
    );

    // 3f. Direct UPDATE violating 2-hour idle cap rejected
    await assert.rejects(
      async () => {
        await db.query(`
          UPDATE guest_sessions
          SET expires_at = last_activity_at + INTERVAL '3 hours'
          WHERE id = '${sessionPreA}';
        `);
      },
      (err) => {
        assert.match(err.message, /chk_guest_sessions_lifetime_bounds/);
        return true;
      },
    );

    // 3g. Direct UPDATE violating 6-hour absolute cap rejected
    await assert.rejects(
      async () => {
        await db.query(`
          UPDATE guest_sessions
          SET absolute_expires_at = created_at + INTERVAL '12 hours'
          WHERE id = '${sessionPreA}';
        `);
      },
      (err) => {
        assert.match(err.message, /chk_guest_sessions_lifetime_bounds/);
        return true;
      },
    );
  });

  it('4. Anonymous guest session lookup allows asso_app_user to resolve matching token_hash when unexpired', async () => {
    const freshTokenA = 'fresh-guest-token-tenant-a-456';
    const freshHashA = crypto.createHash('sha256').update(freshTokenA).digest('hex');
    const sessionFreshA = '77777777-7777-7777-7777-777777777771';

    await db.query(`
      INSERT INTO guest_sessions (id, tenant_id, outlet_id, context_id, context_generation, token_hash, expires_at, last_activity_at, absolute_expires_at, created_at)
      VALUES ('${sessionFreshA}', '${tenantA}', '${outletA}', '${contextA}', 1, '${freshHashA}', NOW() + INTERVAL '2 hours', NOW(), NOW() + INTERVAL '6 hours', NOW());
    `);

    await db.query(`SET ROLE asso_app_user;`);
    await db.query(`BEGIN;`);
    await db.query(`SELECT set_config('app.current_tenant_id', '', true);`);
    await db.query(`SELECT set_config('app.current_guest_session_token_hash', '${freshHashA}', true);`);

    const res = await db.query(`SELECT id, tenant_id, context_id FROM guest_sessions WHERE token_hash = current_setting('app.current_guest_session_token_hash');`);
    assert.equal(res.rows.length, 1);
    assert.equal(res.rows[0].id, sessionFreshA);
    assert.equal(res.rows[0].tenant_id, tenantA);

    await db.query(`COMMIT;`);
    await db.query(`RESET ROLE;`);
  });

  it('5. Anonymous guest session lookup returns 0 rows for mismatched token_hash', async () => {
    await db.query(`SET ROLE asso_app_user;`);
    await db.query(`BEGIN;`);
    await db.query(`SELECT set_config('app.current_tenant_id', '', true);`);
    await db.query(`SELECT set_config('app.current_guest_session_token_hash', 'unmatched_token_hash_0000000000000000000000000000000000000000000000000000000000000000', true);`);

    const res = await db.query(`SELECT id FROM guest_sessions;`);
    assert.equal(res.rows.length, 0);

    await db.query(`COMMIT;`);
    await db.query(`RESET ROLE;`);
  });

  it('6. Anonymous guest session lookup strictly rejects expired sessions (expires_at <= now())', async () => {
    await db.query(`SET ROLE asso_app_user;`);
    await db.query(`BEGIN;`);
    await db.query(`SELECT set_config('app.current_tenant_id', '', true);`);
    await db.query(`SELECT set_config('app.current_guest_session_token_hash', '${expiredHash}', true);`);

    const res = await db.query(`SELECT id FROM guest_sessions WHERE token_hash = current_setting('app.current_guest_session_token_hash');`);
    assert.equal(res.rows.length, 0, 'Expired session must return 0 rows under anonymous lookup policy');

    await db.query(`COMMIT;`);
    await db.query(`RESET ROLE;`);
  });

  it('7. Cross-tenant isolation: Tenant A cannot select Tenant B guest session even if app.current_guest_session_token_hash matches Tenant B', async () => {
    const tokenB = 'guest-session-token-tenant-b-999';
    const hashB = crypto.createHash('sha256').update(tokenB).digest('hex');
    const sessionB = '88888888-8888-8888-8888-888888888882';

    await db.query(`
      INSERT INTO guest_sessions (id, tenant_id, outlet_id, context_id, context_generation, token_hash, expires_at, last_activity_at, absolute_expires_at, created_at)
      VALUES ('${sessionB}', '${tenantB}', '${outletB}', '${contextB}', 1, '${hashB}', NOW() + INTERVAL '2 hours', NOW(), NOW() + INTERVAL '6 hours', NOW());
    `);

    await db.query(`SET ROLE asso_app_user;`);
    await db.query(`BEGIN;`);
    await db.query(`SELECT set_config('app.current_tenant_id', '${tenantA}', true);`);
    await db.query(`SELECT set_config('app.current_guest_session_token_hash', '${hashB}', true);`);

    const res = await db.query(`SELECT id FROM guest_sessions WHERE id = '${sessionB}';`);
    assert.equal(res.rows.length, 0, 'Must not be able to read Tenant B guest session from Tenant A');

    await db.query(`COMMIT;`);
    await db.query(`RESET ROLE;`);
  });

  it('8. Complete 4-step sequence verification: Anonymous lookup -> Bind tenant -> Tenant-scoped queries -> Cross-tenant rejection', async () => {
    const seqToken = 'sequence-verification-token-001';
    const seqHash = crypto.createHash('sha256').update(seqToken).digest('hex');
    const seqSessionId = '77777777-7777-7777-7777-777777777779';

    await db.query(`
      INSERT INTO guest_sessions (id, tenant_id, outlet_id, context_id, context_generation, token_hash, expires_at, last_activity_at, absolute_expires_at, created_at)
      VALUES ('${seqSessionId}', '${tenantA}', '${outletA}', '${contextA}', 1, '${seqHash}', NOW() + INTERVAL '2 hours', NOW(), NOW() + INTERVAL '6 hours', NOW());
    `);

    await db.query(`SET ROLE asso_app_user;`);
    await db.query(`BEGIN;`);

    // Step 1: Initial anonymous hash lookup (tenant context initially unset)
    await db.query(`SELECT set_config('app.current_tenant_id', '', true);`);
    await db.query(`SELECT set_config('app.current_guest_session_token_hash', '${seqHash}', true);`);

    const anonRes = await db.query(`
      SELECT id, tenant_id, outlet_id, context_id, expires_at
      FROM guest_sessions
      WHERE token_hash = current_setting('app.current_guest_session_token_hash');
    `);
    assert.equal(anonRes.rows.length, 1, 'Step 1: Anonymous lookup must resolve matching unexpired session');
    const resolvedTenantId = anonRes.rows[0].tenant_id;
    assert.equal(resolvedTenantId, tenantA);

    const contextAnonRes = await db.query(`SELECT id FROM service_contexts WHERE id = '${contextA}';`);
    assert.equal(contextAnonRes.rows.length, 0, 'Step 1b: Service contexts cannot be read without tenant context');

    // Step 2: Bind verified tenant context transaction-locally
    await db.query(`SELECT set_config('app.current_tenant_id', '${resolvedTenantId}', true);`);

    // Step 3: Execute tenant-scoped session queries
    const contextAuthRes = await db.query(`SELECT id, label, is_active FROM service_contexts WHERE id = '${contextA}';`);
    assert.equal(contextAuthRes.rows.length, 1, 'Step 3: Service context can be read once tenant context is bound');
    assert.equal(contextAuthRes.rows[0].label, 'Table 4');

    // Step 4: Reject cross-tenant attempts under the bound tenant context
    const crossContextRes = await db.query(`SELECT id FROM service_contexts WHERE id = '${contextB}';`);
    assert.equal(crossContextRes.rows.length, 0, 'Step 4: Cross-tenant context read must be denied (0 rows)');

    const crossSessionRes = await db.query(`SELECT id FROM guest_sessions WHERE id = '${sessionPreA}' AND tenant_id = '${tenantB}';`);
    assert.equal(crossSessionRes.rows.length, 0, 'Step 4b: Cross-tenant session query must return 0 rows');

    await db.query(`COMMIT;`);
    await db.query(`RESET ROLE;`);
  });

  it('9. Runtime role cannot bypass RLS (FORCE ROW LEVEL SECURITY enforced)', async () => {
    const roleCheck = await db.query(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'asso_app_user';`);
    assert.equal(roleCheck.rows.length, 1);
    assert.equal(roleCheck.rows[0].rolsuper, false, 'asso_app_user must not be superuser');
    assert.equal(roleCheck.rows[0].rolbypassrls, false, 'asso_app_user must not have BYPASSRLS');

    const tableCheck = await db.query(`
      SELECT relrowsecurity, relforcerowsecurity 
      FROM pg_class 
      WHERE relname = 'guest_sessions';
    `);
    assert.equal(tableCheck.rows.length, 1);
    assert.equal(tableCheck.rows[0].relrowsecurity, true, 'Row security must be enabled on guest_sessions');
    assert.equal(tableCheck.rows[0].relforcerowsecurity, true, 'FORCE ROW LEVEL SECURITY must be enabled on guest_sessions');
  });

  it('10. Least-privilege grant: asso_app_user can update expires_at and last_activity_at but not token_hash or tenant_id', async () => {
    await db.query(`SET ROLE asso_app_user;`);

    // 10a. Updating allowed columns (expires_at, last_activity_at) succeeds
    await db.query(`BEGIN;`);
    await db.query(`SELECT set_config('app.current_tenant_id', '${tenantA}', true);`);
    await db.query(`
      UPDATE guest_sessions
      SET expires_at = NOW() + INTERVAL '1 hour',
          last_activity_at = NOW()
      WHERE id = '${sessionPreA}';
    `);
    await db.query(`COMMIT;`);

    // 10b. Updating forbidden column (token_hash) fails permission check
    await db.query(`BEGIN;`);
    await db.query(`SELECT set_config('app.current_tenant_id', '${tenantA}', true);`);
    await assert.rejects(
      async () => {
        await db.query(`
          UPDATE guest_sessions
          SET token_hash = 'tampered_hash_value'
          WHERE id = '${sessionPreA}';
        `);
      },
      (err) => {
        assert.match(err.message, /permission denied for table guest_sessions/i);
        return true;
      },
    );
    await db.query(`ROLLBACK;`);

    // 10c. Updating forbidden column (tenant_id) fails permission check
    await db.query(`BEGIN;`);
    await db.query(`SELECT set_config('app.current_tenant_id', '${tenantA}', true);`);
    await assert.rejects(
      async () => {
        await db.query(`
          UPDATE guest_sessions
          SET tenant_id = '${tenantB}'
          WHERE id = '${sessionPreA}';
        `);
      },
      (err) => {
        assert.match(err.message, /permission denied for table guest_sessions/i);
        return true;
      },
    );
    await db.query(`ROLLBACK;`);

    await db.query(`RESET ROLE;`);
  });
});
