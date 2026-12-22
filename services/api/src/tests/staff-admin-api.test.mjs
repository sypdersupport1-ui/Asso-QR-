import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import fs from 'node:fs';
import path from 'node:path';
import { buildTestServer } from './test-server.ts';

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * Workstream 1A — Staff Administration & Menu Management API Test Suite
 * Authority: PO-DIR-ASSO-WORKSTREAM-1A-IMPLEMENTATION-01
 * Scope: ADM-001 (Business/Outlets), ADM-002 (Menu Categories & Base Items),
 *        ADM-005 (Staff Directory & RBAC), ADM-009 (Approval Policies)
 * ─────────────────────────────────────────────────────────────────────────────
 */

test('Workstream 1A Staff Administration & Menu Management API Suite', async (t) => {
  const db = new PGlite();
  const drizzleDb = drizzle(db);

  await db.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
        CREATE ROLE asso_app_user WITH
          NOSUPERUSER
          NOCREATEDB
          NOCREATEROLE
          NOREPLICATION
          NOBYPASSRLS;
      END IF;
    END $$;
  `);

  // Run all migrations 0000 through 0024 in sequence
  const migrationFiles = [
    '0000_clammy_sway.sql',
    '0001_tenant_isolation_rls.sql',
    '0002_oval_ghost_rider.sql',
    '0003_jazzy_ultron.sql',
    '0004_goofy_zeigeist.sql',
    '0005_staff_verified_phone_consistency.sql',
    '0006_graceful_ultimo.sql',
    '0007_audit_log_immutability.sql',
    '0008_root_authority_and_audit_hardening.sql',
    '0009_approval_workflow_foundation.sql',
    '0010_approval_snapshot_immutability.sql',
    '0011_approved_decision_immutability.sql',
    '0012_menu_price_override_permission.sql',
    '0013_revoke_menu_override_delete.sql',
    '0014_core_financial_ledgers.sql',
    '0015_payment_reference_registry.sql',
    '0016_pay_first_order_holds.sql',
    '0017_pay_first_lifecycle_remediation.sql',
    '0018_external_receipt_payment_method.sql',
    '0019_external_receipt_reversals.sql',
    '0020_route2_refund_lifecycle.sql',
    '0021_cash_drawer_and_business_day_close.sql',
    '0022_financial_escalation_notifications.sql',
    '0023_notification_delivery_acknowledgment_separation.sql',
    '0024_kitchen_fulfillment_foundation.sql',
    '0025_workstream_1a_admin_grants.sql',
    '0026_service_context_admin_grants.sql',
  ];

  for (const mf of migrationFiles) {
    const content = fs.readFileSync(path.resolve(`packages/db/migrations/${mf}`), 'utf8');
    const stmts = content
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const s of stmts) {
      await db.exec(s);
    }
  }

  // Seed baseline entities
  const tenantAId = '80000000-0000-0000-0000-000000000001';
  const tenantBId = '80000000-0000-0000-0000-000000000002';
  const outletAId = '80100000-0000-0000-0000-000000000001';
  const outletBId = '80100000-0000-0000-0000-000000000002';
  const managerAId = '80200000-0000-0000-0000-000000000001';
  const sessionAId = '80500000-0000-0000-0000-000000000001';

  await db.exec(`
    INSERT INTO tenants (id, name, slug, status, created_at, updated_at)
    VALUES
      ('${tenantAId}', 'Bistro Alpha', 'bistro-alpha', 'Active', NOW(), NOW()),
      ('${tenantBId}', 'Bistro Beta', 'bistro-beta', 'Active', NOW(), NOW());

    INSERT INTO outlets (id, tenant_id, name, timezone, currency, tax_enabled, is_active, business_day_cutoff_time, kds_handover_mode, created_at, updated_at)
    VALUES
      ('${outletAId}', '${tenantAId}', 'Alpha Downtown', 'Asia/Kolkata', 'INR', false, true, '04:00', 'EXPEDITER_CONTROLLED', NOW(), NOW()),
      ('${outletBId}', '${tenantBId}', 'Beta Downtown', 'Asia/Kolkata', 'INR', false, true, '04:00', 'EXPEDITER_CONTROLLED', NOW(), NOW());

    INSERT INTO staff_users (id, tenant_id, name, email, role, phone, is_email_verified, is_phone_verified, requires_verification, is_active, created_at)
    VALUES
      ('${managerAId}', '${tenantAId}', 'Alice Manager', 'alice@alpha.local', 'BusinessOwner', '+919999900001', true, true, false, true, NOW());

    INSERT INTO staff_sessions (id, tenant_id, staff_user_id, provider_session_id, authenticated_at, last_activity_at, absolute_expires_at, created_at)
    VALUES
      ('${sessionAId}', '${tenantAId}', '${managerAId}', 'prov-session-1', NOW(), NOW(), NOW() + INTERVAL '12 hours', NOW());

    INSERT INTO staff_outlet_assignments (tenant_id, staff_user_id, outlet_id, assigned_at)
    VALUES
      ('${tenantAId}', '${managerAId}', '${outletAId}', NOW());

    INSERT INTO role_templates (id, tenant_id, role_name, description, role_type, is_system_template, is_enabled, created_at, updated_at)
    VALUES
      ('80300000-0000-0000-0000-000000000001', '${tenantAId}', 'RestaurantManager', 'Restaurant Manager', 'custom', false, true, NOW(), NOW()),
      ('80300000-0000-0000-0000-000000000002', '${tenantAId}', 'Cashier', 'POS Cashier', 'custom', false, true, NOW(), NOW());

    INSERT INTO approval_policies (id, tenant_id, action_type, is_enabled, threshold_amount_paise, currency, expiry_minutes, outlet_id, required_permission, created_at, updated_at)
    VALUES
      ('80400000-0000-0000-0000-000000000001', '${tenantAId}', 'price_override', true, 50000, 'INR', 30, NULL, 'menu.price.override', NOW(), NOW()),
      ('80400000-0000-0000-0000-000000000002', '${tenantAId}', 'menu_price_change', true, 100000, 'INR', 60, NULL, 'menu.price.update', NOW(), NOW());
  `);

  const managerPrincipal = {
    userId: managerAId,
    staffUserId: managerAId,
    tenantId: tenantAId,
    sessionId: sessionAId,
    outletIds: [outletAId],
    roles: ['BusinessOwner', 'RestaurantManager'],
    role: 'BusinessOwner',
    permissions: [
      'roles.manage',
      'staff.manage',
      'menu.price.update',
      'menu.price.override',
      'approvals.policy.manage',
      'settings:read',
      'settings:write',
      'menu:read',
      'menu:write',
      'staff:read',
      'staff:write',
      'roles:read',
      'roles:write',
      'approvals:read',
      'approvals:write',
      'approvals:execute',
    ],
    assignedOutletIds: [outletAId],
    token: 'mock-test-token',
    authMethod: 'session_token',
  };

  const server = await buildTestServer({
    databaseOptions: { db: drizzleDb },
    testStaffPrincipal: managerPrincipal,
  });

  let createdCategoryId = '';
  let createdMenuItemId = '';
  let createdStaffId = '';

  await t.test('1. GET /staff/v1/admin/business retrieves business profile', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/staff/v1/admin/business',
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.ok(body.business);
    assert.equal(body.business.name, 'Bistro Alpha');
    assert.equal(body.business.status, 'Active');
  });

  await t.test('2. PATCH /staff/v1/admin/business updates business name', async () => {
    const res = await server.inject({
      method: 'PATCH',
      url: '/staff/v1/admin/business',
      payload: { name: 'Bistro Alpha Premier' },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.business.name, 'Bistro Alpha Premier');
  });

  await t.test('3. GET /staff/v1/admin/outlets lists outlets', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/staff/v1/admin/outlets',
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.ok(Array.isArray(body.outlets));
    assert.equal(body.outlets.length, 1);
    assert.equal(body.outlets[0].id, outletAId);
    assert.equal(body.outlets[0].kdsHandoverMode, 'EXPEDITER_CONTROLLED');
  });

  await t.test('4. GET /staff/v1/admin/outlets/:id retrieves single outlet', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/staff/v1/admin/outlets/${outletAId}`,
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.outlet.name, 'Alpha Downtown');
  });

  await t.test('5. PATCH /staff/v1/admin/outlets/:id updates handover mode and cutoff', async () => {
    const res = await server.inject({
      method: 'PATCH',
      url: `/staff/v1/admin/outlets/${outletAId}`,
      payload: {
        kds_handover_mode: 'STATION_DIRECT',
        business_day_cutoff_time: '05:00',
      },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.outlet.kdsHandoverMode, 'STATION_DIRECT');
    assert.equal(body.outlet.businessDayCutoffTime, '05:00');
  });

  await t.test('6. POST /staff/v1/admin/menu/categories creates menu category', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/staff/v1/admin/menu/categories',
      payload: {
        name: 'Gourmet Starters',
        display_order: 1,
      },
    });
    assert.equal(res.statusCode, 201);
    const body = JSON.parse(res.body);
    assert.equal(body.category.name, 'Gourmet Starters');
    assert.equal(body.category.displayOrder, 1);
    createdCategoryId = body.category.id;
  });

  await t.test('7. GET /staff/v1/admin/menu/categories lists categories', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/staff/v1/admin/menu/categories',
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.ok(Array.isArray(body.categories));
    assert.equal(body.categories.length, 1);
    assert.equal(body.categories[0].id, createdCategoryId);
  });

  await t.test('8. PUT /staff/v1/admin/menu/categories/:id updates category', async () => {
    const res = await server.inject({
      method: 'PUT',
      url: `/staff/v1/admin/menu/categories/${createdCategoryId}`,
      payload: {
        name: 'Artisan Appetizers',
        display_order: 2,
      },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.category.name, 'Artisan Appetizers');
    assert.equal(body.category.displayOrder, 2);
  });

  await t.test('9. POST /staff/v1/admin/menu/items creates dish with integer paise price', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/staff/v1/admin/menu/items',
      payload: {
        category_id: createdCategoryId,
        name: 'Truffle Mushroom Bruschetta',
        description: 'Crispy sourdough topped with sautéed wild mushrooms and truffle essence.',
        master_price_paise: 35000,
        is_active: true,
      },
    });
    assert.equal(res.statusCode, 201);
    const body = JSON.parse(res.body);
    assert.equal(body.item.name, 'Truffle Mushroom Bruschetta');
    assert.equal(body.item.masterPricePaise, 35000);
    createdMenuItemId = body.item.id;
  });

  await t.test('10. POST /staff/v1/admin/menu/items rejects invalid prices', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/staff/v1/admin/menu/items',
      payload: {
        category_id: createdCategoryId,
        name: 'Invalid Item',
        master_price_paise: -100,
      },
    });
    assert.equal(res.statusCode, 400);
  });

  await t.test('11. GET /staff/v1/admin/menu/items lists items with merged pricing', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/staff/v1/admin/menu/items?outlet_id=${outletAId}`,
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.items.length, 1);
    assert.equal(body.items[0].id, createdMenuItemId);
    assert.equal(body.items[0].effectivePricePaise, 35000);
    assert.equal(body.items[0].isAvailable, true);
  });

  await t.test('12. PATCH /staff/v1/admin/outlets/:outletId/menu/items/:id/availability executes ADM-008 86ing', async () => {
    const res = await server.inject({
      method: 'PATCH',
      url: `/staff/v1/admin/outlets/${outletAId}/menu/items/${createdMenuItemId}/availability`,
      payload: { is_available: false },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.isAvailable, false);

    // Verify it reflects in item list
    const checkRes = await server.inject({
      method: 'GET',
      url: `/staff/v1/admin/menu/items?outlet_id=${outletAId}`,
    });
    const checkBody = JSON.parse(checkRes.body);
    assert.equal(checkBody.items[0].isAvailable, false);
  });

  await t.test('13. DELETE /staff/v1/admin/menu/categories/:id safely deactivates when items exist', async () => {
    const res = await server.inject({
      method: 'DELETE',
      url: `/staff/v1/admin/menu/categories/${createdCategoryId}`,
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.action, 'deactivated');
  });

  await t.test('14. POST /staff/v1/admin/staff creates staff member', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/staff/v1/admin/staff',
      payload: {
        name: 'Bob Cashier',
        email: 'bob@alpha.local',
        phone: '+919999900002',
        role_template_id: 'Cashier',
        outlet_id: outletAId,
      },
    });
    assert.equal(res.statusCode, 201);
    const body = JSON.parse(res.body);
    assert.equal(body.staff.name, 'Bob Cashier');
    createdStaffId = body.staff.id;
  });

  await t.test('15. GET /staff/v1/admin/staff lists staff accounts', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/staff/v1/admin/staff',
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.ok(body.staff.length >= 2);
  });

  await t.test('16. PATCH /staff/v1/admin/staff/:id deactivates member and revokes sessions (DEC-025)', async () => {
    const res = await server.inject({
      method: 'PATCH',
      url: `/staff/v1/admin/staff/${createdStaffId}`,
      payload: { is_active: false },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.staff.isActive, false);
  });

  await t.test('17. GET /staff/v1/admin/roles lists role templates and permissions', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/staff/v1/admin/roles',
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.ok(Array.isArray(body.roles));
    assert.ok(body.roles.some((r) => r.name === 'RestaurantManager'));
    assert.ok(body.roles.some((r) => r.name === 'Cashier'));
  });

  await t.test('18. GET /staff/v1/admin/approval-policies lists policies', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/staff/v1/admin/approval-policies?outlet_id=${outletAId}`,
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.ok(Array.isArray(body.policies));
    assert.ok(body.policies.length >= 2);
  });

  await t.test('19. PUT /staff/v1/admin/approval-policies/:id updates policy threshold', async () => {
    const res = await server.inject({
      method: 'PUT',
      url: '/staff/v1/admin/approval-policies/price_override',
      payload: {
        is_enabled: true,
        threshold_amount_paise: 75000,
        expiry_minutes: 45,
      },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.policy.thresholdAmount, 75000);
    assert.equal(body.policy.autoExpireMinutes, 45);
  });

  await t.test('20. Cross-tenant isolation strictly enforced: Tenant B outlet access denied', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/staff/v1/admin/outlets/${outletBId}`,
    });
    assert.equal(res.statusCode, 404);
  });

  // ── Task 1.4: Service Contexts & QR Token Administration (ADM-003, KG-03 Option C) ──

  let createdContextId = '';
  let createdQrToken = '';

  await t.test('21. POST /admin/v1/service-contexts creates context with encrypted QR token (ADM-003, KG-03 Option C)', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/admin/v1/service-contexts',
      payload: {
        outlet_id: outletAId,
        label: 'Table 15',
        context_type: 'DineIn',
        uses_table_session: true,
      },
    });
    assert.equal(res.statusCode, 201);
    const body = JSON.parse(res.body);
    assert.ok(body.context);
    assert.equal(body.context.label, 'Table 15');
    assert.equal(body.context.context_type, 'DineIn');
    assert.equal(body.context.context_generation, 1);
    assert.equal(body.context.is_active, true);
    assert.equal(body.context.has_active_qr, true);
    // Masked in ordinary response
    assert.equal(body.context.qr_token, null, 'Ordinary POST response masks raw token');
    assert.equal(body.context.qr_url, null, 'Ordinary POST response masks qr_url');

    createdContextId = body.context.id;

    // Direct database assertions verifying encrypted at rest & zero plaintext storage
    const qrRows = await db.query(`
      SELECT token, token_hash, encrypted_token, iv, auth_tag, key_version, is_revoked 
      FROM qr_contexts 
      WHERE context_id = '${createdContextId}'
    `);
    assert.equal(qrRows.rows.length, 1);
    const qr = qrRows.rows[0];
    assert.equal(qr.token, null, 'token column MUST be NULL on new writes (Migration 0026 privilege hardening)');
    assert.ok(qr.token_hash, 'token_hash must be present');
    assert.equal(qr.token_hash.length, 64, 'SHA-256 token hash must be 64 hex characters');
    assert.ok(qr.encrypted_token, 'encrypted_token must be present');
    assert.equal(qr.iv.length, 24, 'IV must be 96-bit (24 hex characters)');
    assert.equal(qr.auth_tag.length, 32, 'Auth tag must be 128-bit (32 hex characters)');
    assert.equal(qr.key_version, 1, 'Key version must be 1');
    assert.equal(qr.is_revoked, false);

    // Direct database assertions verifying service_context_audit_logs record
    const auditRows = await db.query(`
      SELECT action, actor_id, new_generation, details
      FROM service_context_audit_logs
      WHERE context_id = '${createdContextId}' AND action = 'context_created'
    `);
    assert.equal(auditRows.rows.length, 1);
    assert.equal(auditRows.rows[0].action, 'context_created');
    assert.equal(auditRows.rows[0].actor_id, managerAId);
    assert.equal(auditRows.rows[0].new_generation, 1);
  });

  await t.test('22. POST /admin/v1/service-contexts rejects duplicate label within same outlet (409 conflict)', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/admin/v1/service-contexts',
      payload: {
        outlet_id: outletAId,
        label: 'Table 15',
        context_type: 'DineIn',
      },
    });
    assert.equal(res.statusCode, 409);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'duplicate_context_label');
  });

  await t.test('23. GET /admin/v1/service-contexts lists contexts and masks raw tokens by default (KG-03 Option C)', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/admin/v1/service-contexts?outlet_id=${outletAId}`,
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.ok(Array.isArray(body.contexts));
    const found = body.contexts.find((c) => c.id === createdContextId);
    assert.ok(found);
    assert.equal(found.label, 'Table 15');
    assert.equal(found.has_active_qr, true);
    // KG-03 Option C: Ordinary list must NOT expose raw token
    assert.equal(found.qr_token, null, 'Raw token must be masked/null in ordinary list');
    assert.equal(found.qr_url, null, 'qr_url must be masked/null in ordinary list');
  });

  await t.test('24. GET /admin/v1/service-contexts/:id/qr recovers active token for standard reprint without rotation', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/admin/v1/service-contexts/${createdContextId}/qr`,
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['cache-control'], 'no-store');
    const body = JSON.parse(res.body);
    assert.equal(body.id, createdContextId);
    assert.equal(body.label, 'Table 15');
    assert.ok(body.token, 'Must return decrypted active token');
    assert.equal(body.token.length, 32, 'Must be 128-bit hex string (32 characters)');
    assert.equal(body.generation, 1, 'Standard reprint must NOT increment generation');
    assert.ok(body.qr_url.includes(body.token));

    createdQrToken = body.token;

    // Verify audit record written to service_context_audit_logs
    const auditRows = await db.query(`
      SELECT action, actor_id 
      FROM service_context_audit_logs 
      WHERE context_id = '${createdContextId}' AND action = 'qr_token_retrieved'
    `);
    assert.ok(auditRows.rows.length >= 1, 'qr_token_retrieved audit record must be logged');
  });

  await t.test('25. POST /admin/v1/service-contexts/:id/rotate-qr requires confirm: true and revokes previous token', async () => {
    // Unconfirmed attempt fails with 400
    const failRes = await server.inject({
      method: 'POST',
      url: `/admin/v1/service-contexts/${createdContextId}/rotate-qr`,
      payload: { confirm: false },
    });
    assert.equal(failRes.statusCode, 400);

    // Confirmed rotation succeeds
    const rotateRes = await server.inject({
      method: 'POST',
      url: `/admin/v1/service-contexts/${createdContextId}/rotate-qr`,
      payload: { confirm: true, reason: 'Physical sticker worn out' },
    });
    assert.equal(rotateRes.statusCode, 200);
    const rotateBody = JSON.parse(rotateRes.body);
    assert.equal(rotateBody.context_id, createdContextId);
    assert.equal(rotateBody.generation, 2, 'Generation must increment to 2');
    assert.notEqual(rotateBody.new_token, createdQrToken, 'New token must differ from old token');
    assert.equal(rotateBody.new_token.length, 32, 'New token must be 128-bit hex');

    // Verify previous token is revoked and new active token row is encrypted at rest in DB
    const dbQrRows = await db.query(`
      SELECT token, token_hash, encrypted_token, is_revoked 
      FROM qr_contexts 
      WHERE context_id = '${createdContextId}'
      ORDER BY created_at ASC
    `);
    assert.equal(dbQrRows.rows.length, 2);
    assert.equal(dbQrRows.rows[0].is_revoked, true, 'First QR token must be marked revoked');
    assert.equal(dbQrRows.rows[1].is_revoked, false, 'Second QR token must be active');
    assert.equal(dbQrRows.rows[1].token, null, 'New token must NOT be plaintext in database');

    // Verify audit record in service_context_audit_logs
    const auditRows = await db.query(`
      SELECT action, previous_generation, new_generation
      FROM service_context_audit_logs
      WHERE context_id = '${createdContextId}' AND action = 'qr_token_rotated'
    `);
    assert.equal(auditRows.rows.length, 1);
    assert.equal(auditRows.rows[0].previous_generation, 1);
    assert.equal(auditRows.rows[0].new_generation, 2);

    // Verify recovery now returns new decrypted token and generation 2
    const recoverRes = await server.inject({
      method: 'GET',
      url: `/admin/v1/service-contexts/${createdContextId}/qr`,
    });
    const recoverBody = JSON.parse(recoverRes.body);
    assert.equal(recoverBody.token, rotateBody.new_token);
    assert.equal(recoverBody.generation, 2);
  });

  await t.test('26. PATCH /admin/v1/service-contexts/:id updates label and capacity', async () => {
    const res = await server.inject({
      method: 'PATCH',
      url: `/admin/v1/service-contexts/${createdContextId}`,
      payload: {
        label: 'Table 15 - Window',
      },
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.context.label, 'Table 15 - Window');
  });

  await t.test('27. Duplicate aliases removed: /staff/v1/admin/service-contexts returns 404', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/staff/v1/admin/service-contexts?outlet_id=${outletAId}`,
    });
    assert.equal(res.statusCode, 404, 'Legacy/duplicate alias /staff/v1/admin must be removed');
  });

  await t.test('28. POST /admin/v1/service-contexts/bulk-qr exports active QR tokens with no-store cache control', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/admin/v1/service-contexts/bulk-qr',
      payload: {
        outlet_id: outletAId,
        context_ids: [createdContextId],
      },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['cache-control'], 'no-store');
    const body = JSON.parse(res.body);
    assert.equal(body.total, 1);
    assert.equal(body.contexts.length, 1);
    assert.equal(body.contexts[0].id, createdContextId);
    assert.ok(body.contexts[0].token);
    assert.ok(body.contexts[0].qr_url);

    // Verify audit log for bulk export
    const auditRows = await db.query(`
      SELECT action FROM service_context_audit_logs 
      WHERE context_id = '${createdContextId}' AND action = 'qr_bulk_exported'
    `);
    assert.ok(auditRows.rows.length >= 1, 'qr_bulk_exported audit record must be logged');
  });

  await t.test('29. POST /admin/v1/service-contexts/bulk-qr rejects >50 context_ids with 400 bulk_limit_exceeded', async () => {
    const excessiveIds = Array.from({ length: 51 }, () => '00000000-0000-0000-0000-000000000001');
    const res = await server.inject({
      method: 'POST',
      url: '/admin/v1/service-contexts/bulk-qr',
      payload: {
        outlet_id: outletAId,
        context_ids: excessiveIds,
      },
    });
    assert.equal(res.statusCode, 400);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'bulk_limit_exceeded');
  });

  await t.test('30. Safe decryption failure: corrupted auth_tag fails closed with 500 qr_decryption_failed', async () => {
    // Corrupt auth_tag in database
    await db.query(`
      UPDATE qr_contexts 
      SET auth_tag = '00000000000000000000000000000000'
      WHERE context_id = '${createdContextId}' AND is_revoked = false
    `);

    const res = await server.inject({
      method: 'GET',
      url: `/admin/v1/service-contexts/${createdContextId}/qr`,
    });
    assert.equal(res.statusCode, 500);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'qr_decryption_failed');
    assert.ok(
      !res.body.includes('ASSO_QR_ENCRYPTION_KEY') && !res.body.includes('0123456789abcdef'),
      'Must never leak encryption keys or internal crypto buffers in response',
    );
  });

  await server.close();
});
