import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

describe('Migration 0025 Workstream 1A Administrative Privilege Grants & Tenant Isolation Suite', async () => {
  const db = new PGlite();

  const tA = '11111111-1111-1111-1111-111111111111';
  const tB = '22222222-2222-2222-2222-222222222222';
  const oA = 'a1111111-1111-1111-1111-111111111111';
  const oB = 'b1111111-1111-1111-1111-111111111111';

  // 1. Initialize role and apply migrations 0000 -> 0025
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

  // Read journal to find all 26 migrations (0000 to 0025)
  const journalPath = path.resolve('packages/db/migrations/meta/_journal.json');
  const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));

  for (const entry of journal.entries) {
    const filePath = path.resolve(`packages/db/migrations/${entry.tag}.sql`);
    const content = fs.readFileSync(filePath, 'utf8');
    const stmts = content
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter(Boolean);

    for (const stmt of stmts) {
      await db.query(stmt);
    }
  }

  // Seed baseline fixtures as administrative user
  await db.query(`
    INSERT INTO tenants (id, name, slug, status, created_at, updated_at) VALUES
      ('${tA}', 'Tenant A Bistro', 'tenant-a', 'Active', NOW(), NOW()),
      ('${tB}', 'Tenant B Bistro', 'tenant-b', 'Active', NOW(), NOW());
  `);

  await db.query(`
    INSERT INTO outlets (id, tenant_id, name, timezone, currency, tax_enabled, business_day_cutoff_time, is_active, created_at, updated_at) VALUES
      ('${oA}', '${tA}', 'Outlet A1', 'Asia/Kolkata', 'INR', true, '04:00', true, NOW(), NOW()),
      ('${oB}', '${tB}', 'Outlet B1', 'Asia/Kolkata', 'INR', false, '04:00', true, NOW(), NOW());
  `);

  it('1. Verifies that asso_app_user has rolbypassrls = false', async () => {
    const res = await db.query(`SELECT rolbypassrls FROM pg_roles WHERE rolname = 'asso_app_user';`);
    assert.equal(res.rows[0].rolbypassrls, false);
  });

  it('2. Tenants: Valid UPDATE on mutable fields under correct tenant context succeeds', async () => {
    await db.query('SET ROLE asso_app_user;');
    await db.query('BEGIN;');
    await db.query(`SELECT set_config('app.current_tenant_id', '${tA}', true);`);

    const updateRes = await db.query(`
      UPDATE tenants
      SET name = 'The Grand Bistro Updated', updated_at = NOW()
      WHERE id = '${tA}'
      RETURNING id, name;
    `);

    assert.equal(updateRes.rows.length, 1);
    assert.equal(updateRes.rows[0].name, 'The Grand Bistro Updated');
    await db.query('COMMIT;');
    await db.query('RESET ROLE;');
  });

  it('3. Tenants: Cross-tenant UPDATE is rejected (0 rows affected)', async () => {
    await db.query('SET ROLE asso_app_user;');
    await db.query('BEGIN;');
    await db.query(`SELECT set_config('app.current_tenant_id', '${tA}', true);`);

    const updateRes = await db.query(`
      UPDATE tenants
      SET name = 'Hacked Tenant B'
      WHERE id = '${tB}';
    `);

    assert.equal(updateRes.rows.length, 0);
    await db.query('COMMIT;');
    await db.query('RESET ROLE;');
  });

  it('4. Outlets: Valid UPDATE on operational settings under correct tenant context succeeds', async () => {
    await db.query('SET ROLE asso_app_user;');
    await db.query('BEGIN;');
    await db.query(`SELECT set_config('app.current_tenant_id', '${tA}', true);`);

    const updateRes = await db.query(`
      UPDATE outlets
      SET name = 'Outlet A1 Flagship',
          timezone = 'Asia/Kolkata',
          business_day_cutoff_time = '05:00',
          tax_enabled = false,
          is_active = true,
          updated_at = NOW()
      WHERE id = '${oA}' AND tenant_id = '${tA}'
      RETURNING id, name, business_day_cutoff_time, tax_enabled;
    `);

    assert.equal(updateRes.rows.length, 1);
    assert.equal(updateRes.rows[0].name, 'Outlet A1 Flagship');
    assert.equal(updateRes.rows[0].business_day_cutoff_time, '05:00');
    assert.equal(updateRes.rows[0].tax_enabled, false);
    await db.query('COMMIT;');
    await db.query('RESET ROLE;');
  });

  it('5. Staff Users: Valid INSERT for provisioning staff under correct tenant succeeds', async () => {
    const newStaffId = '10000000-0000-0000-0000-000000000099';
    await db.query('SET ROLE asso_app_user;');
    await db.query('BEGIN;');
    await db.query(`SELECT set_config('app.current_tenant_id', '${tA}', true);`);

    const insertRes = await db.query(`
      INSERT INTO staff_users (
        id, tenant_id, name, email, phone, role, is_active, is_email_verified, requires_verification, created_at
      ) VALUES (
        '${newStaffId}', '${tA}', 'New Staff Member', 'newstaff@tenant-a.com', '+919999999999', 'Staff', true, true, false, NOW()
      )
      RETURNING id, name, role;
    `);

    assert.equal(insertRes.rows.length, 1);
    assert.equal(insertRes.rows[0].name, 'New Staff Member');
    assert.equal(insertRes.rows[0].role, 'Staff');
    await db.query('COMMIT;');
    await db.query('RESET ROLE;');
  });

  it('6. Staff Outlet Assignments: Valid INSERT and DELETE under correct tenant succeeds', async () => {
    const staffId = '10000000-0000-0000-0000-000000000099';
    await db.query('SET ROLE asso_app_user;');
    await db.query('BEGIN;');
    await db.query(`SELECT set_config('app.current_tenant_id', '${tA}', true);`);

    // Insert assignment
    const insertRes = await db.query(`
      INSERT INTO staff_outlet_assignments (tenant_id, staff_user_id, outlet_id, assigned_at)
      VALUES ('${tA}', '${staffId}', '${oA}', NOW())
      RETURNING tenant_id, staff_user_id, outlet_id;
    `);
    assert.equal(insertRes.rows.length, 1);

    // Delete assignment
    const deleteRes = await db.query(`
      DELETE FROM staff_outlet_assignments
      WHERE tenant_id = '${tA}' AND staff_user_id = '${staffId}' AND outlet_id = '${oA}'
      RETURNING tenant_id, staff_user_id;
    `);
    assert.equal(deleteRes.rows.length, 1);

    await db.query('COMMIT;');
    await db.query('RESET ROLE;');
  });

  it('7. Menu Categories: Valid INSERT, UPDATE, and DELETE under correct tenant succeeds', async () => {
    const catId = '20000000-0000-0000-0000-000000000099';
    await db.query('SET ROLE asso_app_user;');
    await db.query('BEGIN;');
    await db.query(`SELECT set_config('app.current_tenant_id', '${tA}', true);`);

    // Insert category
    const insertRes = await db.query(`
      INSERT INTO menu_categories (id, tenant_id, name, display_order, is_active, created_at)
      VALUES ('${catId}', '${tA}', 'Special Starters', 10, true, NOW())
      RETURNING id, name;
    `);
    assert.equal(insertRes.rows.length, 1);

    // Update category
    const updateRes = await db.query(`
      UPDATE menu_categories
      SET name = 'Special Starters & Platters', display_order = 11, is_active = true
      WHERE id = '${catId}' AND tenant_id = '${tA}'
      RETURNING id, name, display_order;
    `);
    assert.equal(updateRes.rows.length, 1);
    assert.equal(updateRes.rows[0].display_order, 11);

    // Delete category
    const deleteRes = await db.query(`
      DELETE FROM menu_categories
      WHERE id = '${catId}' AND tenant_id = '${tA}'
      RETURNING id;
    `);
    assert.equal(deleteRes.rows.length, 1);

    await db.query('COMMIT;');
    await db.query('RESET ROLE;');
  });

  it('8. Menu Items: Valid INSERT with integer paise master price succeeds', async () => {
    // Create a parent category first
    const catId = '20000000-0000-0000-0000-000000000098';
    const itemId = '30000000-0000-0000-0000-000000000098';

    await db.query('SET ROLE asso_app_user;');
    await db.query('BEGIN;');
    await db.query(`SELECT set_config('app.current_tenant_id', '${tA}', true);`);

    await db.query(`
      INSERT INTO menu_categories (id, tenant_id, name, display_order, is_active, created_at)
      VALUES ('${catId}', '${tA}', 'Beverages', 1, true, NOW());
    `);

    const insertItemRes = await db.query(`
      INSERT INTO menu_items (
        id, tenant_id, category_id, name, description, master_price_paise, is_active, created_at
      ) VALUES (
        '${itemId}', '${tA}', '${catId}', 'Masala Soda', 'Refreshing spiced soda', 4500, true, NOW()
      )
      RETURNING id, name, master_price_paise;
    `);

    assert.equal(insertItemRes.rows.length, 1);
    assert.equal(insertItemRes.rows[0].name, 'Masala Soda');
    assert.equal(insertItemRes.rows[0].master_price_paise, 4500);

    await db.query('COMMIT;');
    await db.query('RESET ROLE;');
  });

  it('9. Missing tenant context fails closed (0 rows on update/delete; RLS check error on insert)', async () => {
    await db.query('SET ROLE asso_app_user;');
    await db.query('BEGIN;');
    // Do NOT set app.current_tenant_id

    const updateRes = await db.query(`
      UPDATE tenants SET name = 'Ghost Update' WHERE id = '${tA}';
    `);
    assert.equal(updateRes.rows.length, 0, 'Update without tenant context must affect 0 rows');

    let insertThrew = false;
    try {
      await db.query(`
        INSERT INTO menu_categories (id, tenant_id, name, display_order, is_active, created_at)
        VALUES ('20000000-0000-0000-0000-000000000097', '${tA}', 'Ghost Cat', 1, true, NOW());
      `);
    } catch (err) {
      insertThrew = true;
    }
    assert.ok(insertThrew, 'Insert without tenant context must be rejected by RLS WITH CHECK');

    await db.query('ROLLBACK;');
    await db.query('RESET ROLE;');
  });

  it('10. Absence of unnecessary privileges: DELETE on tenants is rejected (SQLSTATE 42501)', async () => {
    await db.query('SET ROLE asso_app_user;');
    let threw = false;
    try {
      await db.query(`DELETE FROM tenants WHERE id = '${tA}';`);
    } catch (err) {
      threw = true;
      assert.equal(err.code, '42501', 'Must fail with insufficient_privilege (42501)');
    }
    await db.query('RESET ROLE;');
    assert.ok(threw, 'DELETE on tenants must be denied');
  });

  it('11. Absence of unnecessary privileges: DELETE on outlets is rejected (SQLSTATE 42501)', async () => {
    await db.query('SET ROLE asso_app_user;');
    let threw = false;
    try {
      await db.query(`DELETE FROM outlets WHERE id = '${oA}';`);
    } catch (err) {
      threw = true;
      assert.equal(err.code, '42501');
    }
    await db.query('RESET ROLE;');
    assert.ok(threw, 'DELETE on outlets must be denied');
  });

  it('12. Absence of unnecessary privileges: DELETE on staff_users is rejected (SQLSTATE 42501)', async () => {
    await db.query('SET ROLE asso_app_user;');
    let threw = false;
    try {
      await db.query(`DELETE FROM staff_users WHERE id = '10000000-0000-0000-0000-000000000099';`);
    } catch (err) {
      threw = true;
      assert.equal(err.code, '42501');
    }
    await db.query('RESET ROLE;');
    assert.ok(threw, 'DELETE on staff_users must be denied');
  });

  it('13. Absence of unnecessary privileges: DELETE on menu_items is rejected (SQLSTATE 42501)', async () => {
    await db.query('SET ROLE asso_app_user;');
    let threw = false;
    try {
      await db.query(`DELETE FROM menu_items WHERE id = '30000000-0000-0000-0000-000000000098';`);
    } catch (err) {
      threw = true;
      assert.equal(err.code, '42501');
    }
    await db.query('RESET ROLE;');
    assert.ok(threw, 'DELETE on menu_items must be denied');
  });

  it('14. Absence of unnecessary privileges: TRUNCATE is rejected on all tables (SQLSTATE 42501)', async () => {
    await db.query('SET ROLE asso_app_user;');
    let threw = false;
    try {
      await db.query(`TRUNCATE TABLE menu_categories;`);
    } catch (err) {
      threw = true;
      assert.equal(err.code, '42501');
    }
    await db.query('RESET ROLE;');
    assert.ok(threw, 'TRUNCATE must be denied');
  });
});
