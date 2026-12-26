/**
 * services/api/src/tests/context-service-qr-permissions.test.mjs
 *
 * PO-DIR-ASSO-DEV-STAGE-6B-CREATE-CONTEXT-FIX-AND-RETRY-01
 * Verifies createServiceContextOperation and rotateServiceContextQrOperation
 * under the actual restricted runtime role `SET LOCAL ROLE asso_app_user`.
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { sql } from 'drizzle-orm';
import {
  createServiceContextOperation,
  rotateServiceContextQrOperation,
  getServiceContextOperation,
  getServiceContextQrOperation,
  updateServiceContextOperation,
} from '../domain/context-service.ts';

const MIGRATIONS_DIR = path.resolve('packages/db/migrations');
const JOURNAL_PATH = path.join(MIGRATIONS_DIR, 'meta', '_journal.json');

const TENANT_A = '92000000-0000-4000-8000-000000000001';
const TENANT_B = '92000000-0000-4000-8000-000000000002';

const OUTLET_A1 = '92100000-0000-4000-8000-000000000001';
const OUTLET_B1 = '92100000-0000-4000-8000-000000000002';

const OWNER_A_ID = '92200000-0000-4000-8000-000000000001';
const MGR_A_ID = '92200000-0000-4000-8000-000000000002';
const OWNER_B_ID = '92200000-0000-4000-8000-000000000003';

const OWNER_A_PRINCIPAL = {
  userId: OWNER_A_ID,
  tenantId: TENANT_A,
  role: 'Manager',
  name: 'Alice',
  email: 'alice@a.local',
  roles: ['BusinessOwner'],
  dynamicRoleAssignments: [
    {
      roleTemplateId: '92400000-0000-4000-8000-000000000001',
      roleName: 'BusinessOwner',
      roleType: 'system',
      isSystemTemplate: true,
      outletId: null,
    },
  ],
};

const MGR_A_PRINCIPAL = {
  userId: MGR_A_ID,
  tenantId: TENANT_A,
  role: 'Manager',
  name: 'Mgr',
  email: 'mgr@a.local',
  roles: [],
  dynamicRoleAssignments: [],
};

const OWNER_B_PRINCIPAL = {
  userId: OWNER_B_ID,
  tenantId: TENANT_B,
  role: 'Manager',
  name: 'Owner B',
  email: 'owner@b.local',
  roles: ['BusinessOwner'],
  dynamicRoleAssignments: [
    {
      roleTemplateId: '92400000-0000-4000-8000-000000000002',
      roleName: 'BusinessOwner',
      roleType: 'system',
      isSystemTemplate: true,
      outletId: null,
    },
  ],
};

describe('PO-DIR-ASSO-DEV-STAGE-6B: qr_contexts Runtime Role Permission Regression Suite', () => {
  let pg;
  let db;
  let createdContextId;

  before(async () => {
    pg = new PGlite();
    await pg.exec(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
          CREATE ROLE asso_app_user LOGIN;
        END IF;
      END $$;
    `);
    const journal = JSON.parse(fs.readFileSync(JOURNAL_PATH, 'utf8'));
    for (const entry of journal.entries) {
      const sqlText = fs.readFileSync(path.join(MIGRATIONS_DIR, `${entry.tag}.sql`), 'utf8');
      await pg.exec(sqlText);
    }
    db = drizzle(pg);

    await db.execute(sql`
      INSERT INTO "tenants" ("id", "name", "slug", "status") VALUES
        (${TENANT_A}::uuid, 'Tenant A', 'tenant-a-qrperm', 'active'),
        (${TENANT_B}::uuid, 'Tenant B', 'tenant-b-qrperm', 'active')
    `);
    await db.execute(sql`
      INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone", "currency", "tax_enabled", "is_active") VALUES
        (${OUTLET_A1}::uuid, ${TENANT_A}::uuid, 'Outlet A1', 'Asia/Kolkata', 'INR', false, true),
        (${OUTLET_B1}::uuid, ${TENANT_B}::uuid, 'Outlet B1', 'Asia/Kolkata', 'INR', false, true)
    `);
    await db.execute(sql`
      INSERT INTO "staff_users" ("id", "tenant_id", "name", "email", "role", "is_active", "is_email_verified", "requires_verification") VALUES
        (${OWNER_A_ID}::uuid, ${TENANT_A}::uuid, 'Alice', 'alice@a.local', 'Manager', true, true, false),
        (${MGR_A_ID}::uuid, ${TENANT_A}::uuid, 'Mgr', 'mgr@a.local', 'Manager', true, true, false),
        (${OWNER_B_ID}::uuid, ${TENANT_B}::uuid, 'Owner B', 'owner@b.local', 'Manager', true, true, false)
    `);
    await db.execute(sql`
      INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id") VALUES
        (${TENANT_A}::uuid, ${OWNER_A_ID}::uuid, ${OUTLET_A1}::uuid),
        (${TENANT_A}::uuid, ${MGR_A_ID}::uuid, ${OUTLET_A1}::uuid),
        (${TENANT_B}::uuid, ${OWNER_B_ID}::uuid, ${OUTLET_B1}::uuid)
    `);
  });

  after(async () => {
    if (pg) await pg.close();
  });

  async function withRestrictedAppUserTx(tenantId, fn) {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL ROLE asso_app_user`);
      await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`);
      return await fn(tx);
    });
  }

  it('1. createServiceContextOperation succeeds under restricted SET LOCAL ROLE asso_app_user', async () => {
    const view = await withRestrictedAppUserTx(TENANT_A, async (tx) => {
      return await createServiceContextOperation(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_A1,
        label: 'SP11-PERM-TEST-1',
        contextType: 'DineIn',
        usesTableSession: true,
        actorPrincipal: OWNER_A_PRINCIPAL,
      });
    });

    createdContextId = view.id;
    assert.ok(view.id);
    assert.equal(view.label, 'SP11-PERM-TEST-1');
    assert.equal(view.qr_status, 'Active');

    const qrDetail = await withRestrictedAppUserTx(TENANT_A, async (tx) => {
      return await getServiceContextQrOperation(tx, {
        tenantId: TENANT_A,
        contextId: createdContextId,
        actorPrincipal: OWNER_A_PRINCIPAL,
      });
    });
    assert.equal(qrDetail.token.length, 32);

    // Verify stored DB row: plaintext token is NULL, created_at populated, encrypted fields populated
    const qrRes = await db.execute(sql`
      SELECT "token", "token_hash", "encrypted_token", "iv", "auth_tag", "key_version", "is_revoked", "created_at"
      FROM "qr_contexts"
      WHERE "context_id" = ${createdContextId}::uuid
    `);
    const rows = qrRes.rows || qrRes;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].token, null);
    assert.ok(rows[0].created_at);
    assert.ok(rows[0].token_hash && rows[0].token_hash.length === 64);
    assert.ok(rows[0].encrypted_token);
    assert.ok(rows[0].iv);
    assert.ok(rows[0].auth_tag);
    assert.equal(rows[0].key_version, 1);
    assert.equal(rows[0].is_revoked, false);
  });

  it('2. rotateServiceContextQrOperation succeeds under restricted SET LOCAL ROLE asso_app_user', async () => {
    const rot = await withRestrictedAppUserTx(TENANT_A, async (tx) => {
      return await rotateServiceContextQrOperation(tx, {
        tenantId: TENANT_A,
        contextId: createdContextId,
        confirm: true,
        actorPrincipal: OWNER_A_PRINCIPAL,
      });
    });

    assert.equal(rot.context_id, createdContextId);
    assert.equal(rot.new_token.length, 32);
    assert.equal(rot.new_context_generation, 2);

    const qrRes = await db.execute(sql`
      SELECT "token", "is_revoked", "created_at"
      FROM "qr_contexts"
      WHERE "context_id" = ${createdContextId}::uuid
      ORDER BY "is_revoked" DESC
    `);
    const rows = qrRes.rows || qrRes;
    assert.equal(rows.length, 2);
    assert.equal(rows.filter((r) => r.is_revoked === true).length, 1);
    assert.equal(rows.filter((r) => r.is_revoked === false).length, 1);
    for (const r of rows) {
      assert.equal(r.token, null);
      assert.ok(r.created_at);
    }
  });

  it('3. Direct plaintext token INSERT under asso_app_user is still rejected (42501)', async () => {
    await assert.rejects(
      async () => {
        await withRestrictedAppUserTx(TENANT_A, async (tx) => {
          await tx.execute(sql`
            INSERT INTO "qr_contexts" ("tenant_id", "outlet_id", "context_id", "token", "token_hash", "is_revoked")
            VALUES (${TENANT_A}::uuid, ${OUTLET_A1}::uuid, ${createdContextId}::uuid, 'plaintext_forbidden', 'hash', false)
          `);
        });
      },
      (err) => (err?.cause?.code || err?.code) === '42501',
    );
  });

  it('4. Tenant isolation and unauthorized Manager denial remain enforced under asso_app_user', async () => {
    // Unauthorized Manager without settings:write denied (403)
    await assert.rejects(
      async () => {
        await withRestrictedAppUserTx(TENANT_A, async (tx) => {
          await createServiceContextOperation(tx, {
            tenantId: TENANT_A,
            outletId: OUTLET_A1,
            label: 'Denied Mgr',
            contextType: 'DineIn',
            actorPrincipal: MGR_A_PRINCIPAL,
          });
        });
      },
      (err) => err?.statusCode === 403,
    );

    // Cross-tenant read under Tenant B RLS returns 404 (0 rows visible)
    await assert.rejects(
      async () => {
        await withRestrictedAppUserTx(TENANT_B, async (tx) => {
          await getServiceContextOperation(tx, {
            tenantId: TENANT_B,
            contextId: createdContextId,
            actorPrincipal: OWNER_B_PRINCIPAL,
          });
        });
      },
      (err) => err?.statusCode === 404,
    );
  });

  it('5. updateServiceContextOperation succeeds for label/is_active under asso_app_user and rejects unsupported or empty payloads', async () => {
    // Deactivate using only is_active
    const deactivated = await withRestrictedAppUserTx(TENANT_A, async (tx) => {
      return await updateServiceContextOperation(tx, {
        tenantId: TENANT_A,
        contextId: createdContextId,
        isActive: false,
        actorPrincipal: OWNER_A_PRINCIPAL,
      });
    });
    assert.equal(deactivated.is_active, false);

    // Reactivate & rename using label + is_active
    const updated = await withRestrictedAppUserTx(TENANT_A, async (tx) => {
      return await updateServiceContextOperation(tx, {
        tenantId: TENANT_A,
        contextId: createdContextId,
        label: 'SP11-PERM-RENAMED',
        isActive: true,
        actorPrincipal: OWNER_A_PRINCIPAL,
      });
    });
    assert.equal(updated.is_active, true);
    assert.equal(updated.label, 'SP11-PERM-RENAMED');

    // Reject unsupported fields (contextType, usesTableSession)
    await assert.rejects(
      async () => {
        await withRestrictedAppUserTx(TENANT_A, async (tx) => {
          await updateServiceContextOperation(tx, {
            tenantId: TENANT_A,
            contextId: createdContextId,
            contextType: 'Counter',
            actorPrincipal: OWNER_A_PRINCIPAL,
          });
        });
      },
      (err) => err?.statusCode === 400 && err?.code === 'unsupported_context_update_field',
    );

    // Reject empty update payload
    await assert.rejects(
      async () => {
        await withRestrictedAppUserTx(TENANT_A, async (tx) => {
          await updateServiceContextOperation(tx, {
            tenantId: TENANT_A,
            contextId: createdContextId,
            actorPrincipal: OWNER_A_PRINCIPAL,
          });
        });
      },
      (err) => err?.statusCode === 400 && err?.code === 'invalid_update_payload',
    );
  });
});
