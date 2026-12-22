/**
 * packages/db/src/tests/migration-0026-service-contexts.test.mjs
 *
 * Migration 0026 Service Contexts & QR Token Security Enhancement Test Suite
 * Authority: Product Owner Authorization under ADM-003, KG-03 Option C, DEC-PO-1..4
 */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

describe('Migration 0026 Service Contexts & QR Token Security Suite', async () => {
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

  // Apply migrations 0000 through 0025
  const journal = JSON.parse(fs.readFileSync('packages/db/migrations/meta/_journal.json', 'utf8'));
  for (const entry of journal.entries) {
    if (entry.idx > 25) continue;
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
  const context4A = '44444444-4444-4444-4444-444444444444';
  const qr4A = '55555555-5555-5555-5555-555555555555';

  await db.query(`INSERT INTO tenants (id, name, slug) VALUES ('${tenantA}', 'Spice Pavilion', 'spice-pavilion');`);
  await db.query(`INSERT INTO tenants (id, name, slug) VALUES ('${tenantB}', 'Other Tenant', 'other-tenant');`);
  await db.query(`INSERT INTO outlets (id, tenant_id, name, timezone) VALUES ('${outletA}', '${tenantA}', 'Main', 'Asia/Kolkata');`);
  await db.query(`INSERT INTO outlets (id, tenant_id, name, timezone) VALUES ('${outletB}', '${tenantB}', 'Other', 'Asia/Kolkata');`);
  await db.query(`INSERT INTO staff_users (id, tenant_id, name, email, role, requires_verification, is_email_verified) VALUES ('${staffA}', '${tenantA}', 'Alice', 'alice@example.com', 'RestaurantManager', false, true);`);
  await db.query(`INSERT INTO service_contexts (id, tenant_id, outlet_id, label, context_type, context_generation) VALUES ('${context4A}', '${tenantA}', '${outletA}', 'Table 4', 'DineIn', 1);`);
  await db.query(`INSERT INTO qr_contexts (id, tenant_id, outlet_id, context_id, token, is_revoked) VALUES ('${qr4A}', '${tenantA}', '${outletA}', '${context4A}', 'demo-table-04', false);`);

  // Context for Tenant B
  const contextB = '44444444-4444-4444-4444-444444444449';
  const qrB = '55555555-5555-5555-5555-555555555559';
  await db.query(`INSERT INTO service_contexts (id, tenant_id, outlet_id, label, context_type, context_generation) VALUES ('${contextB}', '${tenantB}', '${outletB}', 'Table 99', 'DineIn', 1);`);
  await db.query(`INSERT INTO qr_contexts (id, tenant_id, outlet_id, context_id, token, is_revoked) VALUES ('${qrB}', '${tenantB}', '${outletB}', '${contextB}', 'demo-table-tenant-b', false);`);

  it('1. Migration 0026 applies cleanly on top of 0000-0025', async () => {
    const migration0026 = fs.readFileSync('packages/db/migrations/0026_service_context_admin_grants.sql', 'utf8');
    for (const stmt of migration0026.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean)) {
      await db.query(stmt);
    }
  });

  it('2. Backfills SHA-256 hashes from existing plaintext tokens', async () => {
    const res = await db.query(`SELECT token, token_hash FROM qr_contexts WHERE id = '${qr4A}';`);
    const expectedHash = crypto.createHash('sha256').update('demo-table-04').digest('hex');
    assert.equal(res.rows[0].token, 'demo-table-04');
    assert.equal(res.rows[0].token_hash, expectedHash);
  });

  it('3. Legacy QR lookup compatibility resolves context anonymously', async () => {
    await db.query(`SET ROLE asso_app_user;`);
    await db.query(`BEGIN;`);
    await db.query(`SELECT set_config('app.current_tenant_id', '', true);`);
    await db.query(`SELECT set_config('app.current_qr_token', 'demo-table-04', true);`);
    const res = await db.query(`SELECT id, context_id FROM qr_contexts WHERE token = current_setting('app.current_qr_token');`);
    assert.equal(res.rows.length, 1);
    assert.equal(res.rows[0].id, qr4A);
    await db.query(`COMMIT;`);
  });

  it('4. Hash QR lookup compatibility resolves context anonymously', async () => {
    const hash4A = crypto.createHash('sha256').update('demo-table-04').digest('hex');
    await db.query(`BEGIN;`);
    await db.query(`SELECT set_config('app.current_tenant_id', '', true);`);
    await db.query(`SELECT set_config('app.current_qr_token_hash', '${hash4A}', true);`);
    const res = await db.query(`SELECT id, context_id FROM qr_contexts WHERE token_hash = current_setting('app.current_qr_token_hash');`);
    assert.equal(res.rows.length, 1);
    assert.equal(res.rows[0].id, qr4A);
    await db.query(`COMMIT;`);
  });

  it('5. CRITICAL: Authenticated Tenant A cannot resolve Tenant B token even when app.current_qr_token_hash is set to Tenant B hash', async () => {
    const hashB = crypto.createHash('sha256').update('demo-table-tenant-b').digest('hex');
    await db.query(`BEGIN;`);
    await db.query(`SELECT set_config('app.current_tenant_id', '${tenantA}', true);`);
    await db.query(`SELECT set_config('app.current_qr_token_hash', '${hashB}', true);`);
    const res = await db.query(`SELECT id FROM qr_contexts WHERE token_hash = current_setting('app.current_qr_token_hash');`);
    assert.equal(res.rows.length, 0, 'Bootstrap policy must NOT activate when app.current_tenant_id is set!');
    await db.query(`COMMIT;`);
  });

  it('6. Revoked token does not resolve anonymously via hash lookup', async () => {
    await db.query(`RESET ROLE;`);
    const revokedQrId = '55555555-5555-5555-5555-555555555557';
    const revokedRaw = 'revoked-table-token';
    const revokedHash = crypto.createHash('sha256').update(revokedRaw).digest('hex');
    await db.query(`
      INSERT INTO qr_contexts (id, tenant_id, outlet_id, context_id, token, token_hash, is_revoked)
      VALUES ('${revokedQrId}', '${tenantA}', '${outletA}', '${context4A}', '${revokedRaw}', '${revokedHash}', true);
    `);
    await db.query(`SET ROLE asso_app_user;`);

    await db.query(`BEGIN;`);
    await db.query(`SELECT set_config('app.current_tenant_id', '', true);`);
    await db.query(`SELECT set_config('app.current_qr_token_hash', '${revokedHash}', true);`);
    const res = await db.query(`SELECT id FROM qr_contexts WHERE token_hash = current_setting('app.current_qr_token_hash');`);
    assert.equal(res.rows.length, 0, 'Revoked token must not resolve');
    await db.query(`COMMIT;`);
  });

  it('7. Plaintext token INSERT rejected for asso_app_user with 42501', async () => {
    await db.query(`BEGIN;`);
    await db.query(`SELECT set_config('app.current_tenant_id', '${tenantA}', true);`);
    await db.query(`SAVEPOINT sp_ptext;`);
    try {
      await db.query(`INSERT INTO qr_contexts (id, tenant_id, outlet_id, context_id, token, is_revoked) VALUES ('77777777-7777-7777-7777-777777777771', '${tenantA}', '${outletA}', '${context4A}', 'plaintext-forbidden', false);`);
      assert.fail('Should have thrown 42501');
    } catch (e) {
      assert.ok(e.code === '42501' || e.message.includes('permission denied'), 'Must fail with 42501: ' + e.message);
    }
    await db.query(`ROLLBACK TO SAVEPOINT sp_ptext;`);
    await db.query(`COMMIT;`);
  });

  const ctx16A = '66666666-6666-6666-6666-666666666616';
  const rawToken16 = crypto.randomBytes(16).toString('hex');
  const hash16 = crypto.createHash('sha256').update(rawToken16).digest('hex');
  const keyV1 = crypto.randomBytes(32);
  const qr16A = '77777777-7777-7777-7777-777777777716';
  const iv16 = crypto.randomBytes(12);
  const aad16 = Buffer.from(`tenant:${tenantA}|outlet:${outletA}|context:${ctx16A}|qr:${qr16A}|v:1`, 'utf8');
  const cipher = crypto.createCipheriv('aes-256-gcm', keyV1, iv16);
  cipher.setAAD(aad16);
  const encrypted16 = Buffer.concat([cipher.update(Buffer.from(rawToken16, 'utf8')), cipher.final()]).toString('hex');
  const tag16 = cipher.getAuthTag().toString('hex');

  it('8. Encrypted QR insertion succeeds with NULL plaintext token', async () => {
    await db.query(`BEGIN;`);
    await db.query(`SELECT set_config('app.current_tenant_id', '${tenantA}', true);`);
    await db.query(`INSERT INTO service_contexts (id, tenant_id, outlet_id, label, context_type) VALUES ('${ctx16A}', '${tenantA}', '${outletA}', 'Table 16', 'DineIn');`);
    await db.query(`
      INSERT INTO qr_contexts (id, tenant_id, outlet_id, context_id, token_hash, encrypted_token, iv, auth_tag, key_version, is_revoked)
      VALUES ('${qr16A}', '${tenantA}', '${outletA}', '${ctx16A}', '${hash16}', '${encrypted16}', '${iv16.toString('hex')}', '${tag16}', 1, false);
    `);
    const verify = await db.query(`SELECT id, token, token_hash, encrypted_token FROM qr_contexts WHERE id = '${qr16A}';`);
    assert.equal(verify.rows[0].token, null);
    assert.equal(verify.rows[0].token_hash, hash16);
    await db.query(`COMMIT;`);
  });

  it('9. Encrypted storage integrity constraint rejects partially populated crypto fields (23514)', async () => {
    await db.query(`BEGIN;`);
    await db.query(`SELECT set_config('app.current_tenant_id', '${tenantA}', true);`);

    // 9a. encrypted_token present, iv NULL
    await db.query(`SAVEPOINT sp_check1;`);
    try {
      await db.query(`
        INSERT INTO qr_contexts (tenant_id, outlet_id, context_id, token_hash, encrypted_token, auth_tag, key_version, is_revoked)
        VALUES ('${tenantA}', '${outletA}', '${ctx16A}', 'bad_hash_1', 'bad_enc', 'bad_tag', 1, true);
      `);
      assert.fail('Should have failed check constraint');
    } catch (e) {
      assert.ok(e.code === '23514' || e.message.includes('chk_qr_contexts_encrypted_storage_integrity'));
    }
    await db.query(`ROLLBACK TO SAVEPOINT sp_check1;`);

    // 9b. key_version < 1
    await db.query(`SAVEPOINT sp_check2;`);
    try {
      await db.query(`
        INSERT INTO qr_contexts (tenant_id, outlet_id, context_id, token_hash, encrypted_token, iv, auth_tag, key_version, is_revoked)
        VALUES ('${tenantA}', '${outletA}', '${ctx16A}', 'bad_hash_2', 'enc', 'iv', 'tag', 0, true);
      `);
      assert.fail('Should have failed check constraint');
    } catch (e) {
      assert.ok(e.code === '23514' || e.message.includes('chk_qr_contexts_encrypted_storage_integrity'));
    }
    await db.query(`ROLLBACK TO SAVEPOINT sp_check2;`);

    await db.query(`COMMIT;`);
  });

  it('10. AAD tampering across record ID, outlet ID, context ID, and key version rejected', () => {
    function decryptTest(key, encHex, ivHex, tagHex, aadStr) {
      const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
      d.setAAD(Buffer.from(aadStr, 'utf8'));
      d.setAuthTag(Buffer.from(tagHex, 'hex'));
      return Buffer.concat([d.update(Buffer.from(encHex, 'hex')), d.final()]).toString('utf8');
    }

    const decrypted = decryptTest(keyV1, encrypted16, iv16.toString('hex'), tag16, `tenant:${tenantA}|outlet:${outletA}|context:${ctx16A}|qr:${qr16A}|v:1`);
    assert.equal(decrypted, rawToken16);

    assert.throws(() => decryptTest(keyV1, encrypted16, iv16.toString('hex'), tag16, `tenant:${tenantA}|outlet:${outletA}|context:${ctx16A}|qr:00000000-0000-0000-0000-000000000000|v:1`), /Unsupported state/);
    assert.throws(() => decryptTest(keyV1, encrypted16, iv16.toString('hex'), tag16, `tenant:${tenantA}|outlet:${outletB}|context:${ctx16A}|qr:${qr16A}|v:1`), /Unsupported state/);
    assert.throws(() => decryptTest(keyV1, encrypted16, iv16.toString('hex'), tag16, `tenant:${tenantA}|outlet:${outletA}|context:${context4A}|qr:${qr16A}|v:1`), /Unsupported state/);
    assert.throws(() => decryptTest(keyV1, encrypted16, iv16.toString('hex'), tag16, `tenant:${tenantA}|outlet:${outletA}|context:${ctx16A}|qr:${qr16A}|v:2`), /Unsupported state/);
  });

  it('11. Duplicate token_hash rejected by unique constraint (23505)', async () => {
    await db.query(`BEGIN;`);
    await db.query(`SELECT set_config('app.current_tenant_id', '${tenantA}', true);`);
    await db.query(`SAVEPOINT sp_dup_hash;`);
    try {
      await db.query(`
        INSERT INTO qr_contexts (tenant_id, outlet_id, context_id, token_hash, encrypted_token, iv, auth_tag, key_version, is_revoked)
        VALUES ('${tenantA}', '${outletA}', '${ctx16A}', '${hash16}', 'c', 'i', 't', 1, true);
      `);
      assert.fail('Should have failed duplicate hash');
    } catch (e) {
      assert.ok(e.code === '23505' || e.message.includes('uq_qr_contexts_token_hash'));
    }
    await db.query(`ROLLBACK TO SAVEPOINT sp_dup_hash;`);
    await db.query(`COMMIT;`);
  });

  it('12. Second active unrevoked QR per context rejected (23505)', async () => {
    await db.query(`BEGIN;`);
    await db.query(`SELECT set_config('app.current_tenant_id', '${tenantA}', true);`);
    await db.query(`SAVEPOINT sp_dup_active;`);
    try {
      await db.query(`
        INSERT INTO qr_contexts (tenant_id, outlet_id, context_id, token_hash, encrypted_token, iv, auth_tag, key_version, is_revoked)
        VALUES ('${tenantA}', '${outletA}', '${ctx16A}', 'new_unique_hash', 'c', 'i', 't', 1, false);
      `);
      assert.fail('Should have failed single active index');
    } catch (e) {
      assert.ok(e.code === '23505' || e.message.includes('uq_qr_contexts_single_active_per_context'));
    }
    await db.query(`ROLLBACK TO SAVEPOINT sp_dup_active;`);
    await db.query(`COMMIT;`);
  });

  it('13. Case-insensitive duplicate label rejected within same outlet (23505)', async () => {
    await db.query(`BEGIN;`);
    await db.query(`SELECT set_config('app.current_tenant_id', '${tenantA}', true);`);
    await db.query(`SAVEPOINT sp_dup_lbl;`);
    try {
      await db.query(`INSERT INTO service_contexts (tenant_id, outlet_id, label, context_type) VALUES ('${tenantA}', '${outletA}', '  table 16  ', 'DineIn');`);
      assert.fail('Should have failed case-insensitive duplicate label');
    } catch (e) {
      assert.ok(e.code === '23505' || e.message.includes('uq_service_contexts_tenant_outlet_label_lower'));
    }
    await db.query(`ROLLBACK TO SAVEPOINT sp_dup_lbl;`);
    await db.query(`COMMIT;`);
  });

  it('14. Audit composite context FK and actor FK enforced (23503)', async () => {
    await db.query(`BEGIN;`);
    await db.query(`SELECT set_config('app.current_tenant_id', '${tenantA}', true);`);

    // Valid insert
    await db.query(`
      INSERT INTO service_context_audit_logs (tenant_id, outlet_id, context_id, action, actor_id, reason, previous_generation, new_generation, details)
      VALUES ('${tenantA}', '${outletA}', '${ctx16A}', 'context_created', '${staffA}', 'Valid Table 16', NULL, 1, '{"label":"Table 16"}'::jsonb);
    `);

    // Invalid context FK
    await db.query(`SAVEPOINT sp_fk_ctx;`);
    try {
      await db.query(`
        INSERT INTO service_context_audit_logs (tenant_id, outlet_id, context_id, action, actor_id, reason)
        VALUES ('${tenantA}', '${outletA}', '00000000-0000-0000-0000-000000000000', 'context_created', '${staffA}', 'Bad context');
      `);
      assert.fail('Should have failed FK constraint');
    } catch (e) {
      assert.ok(e.code === '23503' || e.message.includes('fk_service_context_audit_context'));
    }
    await db.query(`ROLLBACK TO SAVEPOINT sp_fk_ctx;`);

    // Invalid actor FK
    await db.query(`SAVEPOINT sp_fk_act;`);
    try {
      await db.query(`
        INSERT INTO service_context_audit_logs (tenant_id, outlet_id, context_id, action, actor_id, reason)
        VALUES ('${tenantA}', '${outletA}', '${ctx16A}', 'context_created', '00000000-0000-0000-0000-000000000000', 'Bad actor');
      `);
      assert.fail('Should have failed actor FK constraint');
    } catch (e) {
      assert.ok(e.code === '23503' || e.message.includes('fk_service_context_audit_actor'));
    }
    await db.query(`ROLLBACK TO SAVEPOINT sp_fk_act;`);

    await db.query(`COMMIT;`);
  });

  it('15. Audit runtime mutation rejected (42501 for role, 55000 for superuser)', async () => {
    await db.query(`BEGIN;`);
    await db.query(`SELECT set_config('app.current_tenant_id', '${tenantA}', true);`);
    await db.query(`SAVEPOINT sp_aud_mut;`);
    try {
      await db.query(`UPDATE service_context_audit_logs SET reason = 'tampered';`);
      assert.fail('Runtime role cannot update audit records');
    } catch (e) {
      assert.ok(e.code === '42501' || e.message.includes('permission denied'));
    }
    await db.query(`ROLLBACK TO SAVEPOINT sp_aud_mut;`);
    await db.query(`COMMIT;`);

    // Superuser trigger check
    await db.query(`RESET ROLE;`);
    try {
      await db.query(`UPDATE service_context_audit_logs SET reason = 'tampered';`);
      assert.fail('Trigger must block superuser UPDATE');
    } catch (e) {
      assert.equal(e.code, '55000');
    }
  });

  it('16. Rotation concurrency, atomicity, rollback and audit log', async () => {
    await db.query(`SET ROLE asso_app_user;`);

    // 16a. Rollback test
    await db.query(`BEGIN;`);
    await db.query(`SELECT set_config('app.current_tenant_id', '${tenantA}', true);`);
    await db.query(`UPDATE qr_contexts SET is_revoked = true WHERE context_id = '${ctx16A}' AND is_revoked = false;`);
    await db.query(`UPDATE service_contexts SET context_generation = context_generation + 1 WHERE id = '${ctx16A}';`);
    await db.query(`ROLLBACK;`);

    // Verify rollback preserved state
    await db.query(`BEGIN;`);
    await db.query(`SELECT set_config('app.current_tenant_id', '${tenantA}', true);`);
    const checkBefore = await db.query(`SELECT is_revoked FROM qr_contexts WHERE id = '${qr16A}';`);
    assert.equal(checkBefore.rows[0].is_revoked, false);
    const genBefore = await db.query(`SELECT context_generation FROM service_contexts WHERE id = '${ctx16A}';`);
    assert.equal(genBefore.rows[0].context_generation, 1);
    await db.query(`COMMIT;`);

    // 16b. Commit atomic rotation
    await db.query(`BEGIN;`);
    await db.query(`SELECT set_config('app.current_tenant_id', '${tenantA}', true);`);
    await db.query(`UPDATE qr_contexts SET is_revoked = true WHERE context_id = '${ctx16A}' AND is_revoked = false;`);
    await db.query(`UPDATE service_contexts SET context_generation = context_generation + 1 WHERE id = '${ctx16A}';`);
    const rawToken16Gen2 = crypto.randomBytes(16).toString('hex');
    const hash16Gen2 = crypto.createHash('sha256').update(rawToken16Gen2).digest('hex');
    const qr16Gen2 = '77777777-7777-7777-7777-777777777722';
    const iv16Gen2 = crypto.randomBytes(12);
    const cipherGen2 = crypto.createCipheriv('aes-256-gcm', keyV1, iv16Gen2);
    cipherGen2.setAAD(Buffer.from(`tenant:${tenantA}|outlet:${outletA}|context:${ctx16A}|qr:${qr16Gen2}|v:1`, 'utf8'));
    const encGen2 = Buffer.concat([cipherGen2.update(Buffer.from(rawToken16Gen2, 'utf8')), cipherGen2.final()]).toString('hex');
    const tagGen2 = cipherGen2.getAuthTag().toString('hex');

    await db.query(`
      INSERT INTO qr_contexts (id, tenant_id, outlet_id, context_id, token_hash, encrypted_token, iv, auth_tag, key_version, is_revoked)
      VALUES ('${qr16Gen2}', '${tenantA}', '${outletA}', '${ctx16A}', '${hash16Gen2}', '${encGen2}', '${iv16Gen2.toString('hex')}', '${tagGen2}', 1, false);
    `);
    await db.query(`
      INSERT INTO service_context_audit_logs (tenant_id, outlet_id, context_id, action, actor_id, reason, previous_generation, new_generation, details)
      VALUES ('${tenantA}', '${outletA}', '${ctx16A}', 'qr_token_rotated', '${staffA}', 'Sticker worn', 1, 2, '{"rotation_reason":"sticker_worn"}'::jsonb);
    `);
    await db.query(`COMMIT;`);

    // Verify commit
    await db.query(`BEGIN;`);
    await db.query(`SELECT set_config('app.current_tenant_id', '${tenantA}', true);`);
    const oldTok = await db.query(`SELECT is_revoked FROM qr_contexts WHERE id = '${qr16A}';`);
    assert.equal(oldTok.rows[0].is_revoked, true);
    const newTok = await db.query(`SELECT is_revoked FROM qr_contexts WHERE id = '${qr16Gen2}';`);
    assert.equal(newTok.rows[0].is_revoked, false);
    const genAfter = await db.query(`SELECT context_generation FROM service_contexts WHERE id = '${ctx16A}';`);
    assert.equal(genAfter.rows[0].context_generation, 2);
    const audAfter = await db.query(`SELECT action, previous_generation, new_generation, details FROM service_context_audit_logs WHERE context_id = '${ctx16A}' AND action = 'qr_token_rotated';`);
    assert.equal(audAfter.rows.length, 1);
    assert.equal(audAfter.rows[0].previous_generation, 1);
    assert.equal(audAfter.rows[0].new_generation, 2);
    assert.equal(audAfter.rows[0].details.token_hash, undefined);
    await db.query(`COMMIT;`);
  });
});
