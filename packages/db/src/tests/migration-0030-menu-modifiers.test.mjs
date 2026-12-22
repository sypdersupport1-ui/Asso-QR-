/**
 * packages/db/src/tests/migration-0030-menu-modifiers.test.mjs
 *
 * Isolated transient PGlite verification suite for WS-MOD-01 Stage 1
 * (Migration 0030: SP-21 Relational Menu Modifier Engine, Design v1.3.2).
 *
 * Covers:
 * - Clean sequential migration 0000-0030 + strict anti-drift failure on replay
 * - All CHECK constraints, DEC-MOD-CEIL-01 (qty <= 20), DEC-MOD-CEIL-02 (price <= 1,000,000)
 * - Integer overflow boundary (1,980,000,000 valid; 2,147,483,648 rejected)
 * - Composite tenant-safe & group-safe FKs (23503)
 * - JSONB defaults & array type checks on order_lines & kitchen_ticket_items
 * - FORCE RLS on all 4 new tables + order_lines
 * - Append-only trigger (55000) on order_line_modifiers
 * - Hard-DELETE & TRUNCATE prevention triggers (55000) on modifier_groups & modifier_options
 * - Soft-deactivation & M:N detachment preserving pending/released integrity
 * - Effective privileges, pg_roles, pg_auth_members, and KDS 6-column UPDATE lock-down
 */

import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const MIGRATIONS_DIR = path.resolve('packages/db/migrations');
const JOURNAL_PATH = path.join(MIGRATIONS_DIR, 'meta', '_journal.json');

const T_A = 'a0000000-0000-4000-8000-000000000030';
const T_B = 'b0000000-0000-4000-8000-000000000030';
const O_A = 'a0100000-0000-4000-8000-000000000030';
const O_B = 'b0100000-0000-4000-8000-000000000030';
const CTX_A = 'a0200000-0000-4000-8000-000000000030';
const CTX_B = 'b0200000-0000-4000-8000-000000000030';
const CAT_A = 'a0300000-0000-4000-8000-000000000030';
const CAT_B = 'b0300000-0000-4000-8000-000000000030';
const ITEM_A = 'a0400000-0000-4000-8000-000000000030';
const ITEM_B = 'b0400000-0000-4000-8000-000000000030';
const GRP_A1 = 'a0500000-0000-4000-8000-000000000001';
const GRP_A2 = 'a0500000-0000-4000-8000-000000000002';
const GRP_B1 = 'b0500000-0000-4000-8000-000000000001';
const OPT_A1 = 'a0600000-0000-4000-8000-000000000001';
const OPT_A2 = 'a0600000-0000-4000-8000-000000000002';
const OPT_B1 = 'b0600000-0000-4000-8000-000000000001';
const ORD_A = 'a0700000-0000-4000-8000-000000000030';
const ORD_B = 'b0700000-0000-4000-8000-000000000030';
const OL_A = 'a0800000-0000-4000-8000-000000000030';
const OL_B = 'b0800000-0000-4000-8000-000000000030';
const STN_A = 'a0900000-0000-4000-8000-000000000030';
const TKT_A = 'a0a00000-0000-4000-8000-000000000030';
const TI_A = 'a0b00000-0000-4000-8000-000000000030';
const MOD_LEDGER_A = 'a0c00000-0000-4000-8000-000000000030';
const MOD_LEDGER_B = 'b0c00000-0000-4000-8000-000000000030';

describe('WS-MOD-01 Stage 1 — Migration 0030 Relational Menu Modifiers Suite', () => {
  let db;

  before(async () => {
    db = new PGlite();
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
      for (const stmt of sqlContent.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean)) {
        await db.query(stmt);
      }
    }

    await db.exec(`
      INSERT INTO "tenants" ("id", "name", "slug") VALUES
        ('${T_A}', 'Tenant A Spice', 'mod-tenant-a'),
        ('${T_B}', 'Tenant B Bistro', 'mod-tenant-b');

      INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone") VALUES
        ('${O_A}', '${T_A}', 'Main Outlet A', 'Asia/Kolkata'),
        ('${O_B}', '${T_B}', 'Main Outlet B', 'Asia/Kolkata');

      INSERT INTO "service_contexts" ("id", "tenant_id", "outlet_id", "label", "context_type", "uses_table_session") VALUES
        ('${CTX_A}', '${T_A}', '${O_A}', 'Table 01', 'DineIn', true),
        ('${CTX_B}', '${T_B}', '${O_B}', 'Table B1', 'DineIn', true);

      INSERT INTO "menu_categories" ("id", "tenant_id", "name") VALUES
        ('${CAT_A}', '${T_A}', 'Starters'),
        ('${CAT_B}', '${T_B}', 'Starters B');

      INSERT INTO "menu_items" ("id", "tenant_id", "category_id", "name", "master_price_paise") VALUES
        ('${ITEM_A}', '${T_A}', '${CAT_A}', 'Paneer Tikka', 28000),
        ('${ITEM_B}', '${T_B}', '${CAT_B}', 'Pasta B', 30000);

      INSERT INTO "modifier_groups" ("id", "tenant_id", "name", "selection_mode", "min_selections", "max_selections", "is_required") VALUES
        ('${GRP_A1}', '${T_A}', 'Extra Toppings', 'MULTIPLE', 1, 3, true),
        ('${GRP_A2}', '${T_A}', 'Spice Level', 'SINGLE', 1, 1, true),
        ('${GRP_B1}', '${T_B}', 'Sauce B', 'SINGLE', 0, 1, false);

      INSERT INTO "modifier_options" ("id", "tenant_id", "modifier_group_id", "name", "price_paise", "max_quantity_per_item") VALUES
        ('${OPT_A1}', '${T_A}', '${GRP_A1}', 'Extra Cheese', 3000, 2),
        ('${OPT_A2}', '${T_A}', '${GRP_A2}', 'Medium', 0, 1),
        ('${OPT_B1}', '${T_B}', '${GRP_B1}', 'Pesto', 5000, 1);

      INSERT INTO "menu_item_modifier_groups" ("tenant_id", "menu_item_id", "modifier_group_id", "display_order") VALUES
        ('${T_A}', '${ITEM_A}', '${GRP_A1}', 1),
        ('${T_A}', '${ITEM_A}', '${GRP_A2}', 2),
        ('${T_B}', '${ITEM_B}', '${GRP_B1}', 1);

      INSERT INTO "orders" ("id", "tenant_id", "outlet_id", "context_id", "status", "subtotal_paise", "tax_paise", "total_paise", "tracking_token") VALUES
        ('${ORD_A}', '${T_A}', '${O_A}', '${CTX_A}', 'AwaitingStaffAcceptance', 68000, 0, 68000, 'trk_mig0030_test_only'),
        ('${ORD_B}', '${T_B}', '${O_B}', '${CTX_B}', 'AwaitingStaffAcceptance', 35000, 0, 35000, 'trk_mig0030_test_b');

      INSERT INTO "order_lines" ("id", "tenant_id", "order_id", "menu_item_id", "snapshot_item_name", "snapshot_base_price_paise", "quantity", "line_subtotal_paise") VALUES
        ('${OL_A}', '${T_A}', '${ORD_A}', '${ITEM_A}', 'Paneer Tikka', 28000, 2, 56000),
        ('${OL_B}', '${T_B}', '${ORD_B}', '${ITEM_B}', 'Pasta B', 30000, 1, 30000);

      INSERT INTO "order_line_modifiers" (
        "id", "tenant_id", "order_line_id", "modifier_group_id", "modifier_option_id",
        "group_name_snapshot", "option_name_snapshot", "price_paise_snapshot",
        "selected_quantity", "line_total_paise_snapshot"
      ) VALUES
        ('${MOD_LEDGER_A}', '${T_A}', '${OL_A}', '${GRP_A1}', '${OPT_A1}',
         'Extra Toppings', 'Extra Cheese', 3000, 2, 12000),
        ('${MOD_LEDGER_B}', '${T_B}', '${OL_B}', '${GRP_B1}', '${OPT_B1}',
         'Sauce B', 'Pesto', 5000, 1, 5000);

      INSERT INTO "kitchen_stations" ("id", "tenant_id", "outlet_id", "station_code", "station_name", "station_type") VALUES
        ('${STN_A}', '${T_A}', '${O_A}', 'GRILL', 'Grill Station', 'PREPARATION');

      INSERT INTO "kitchen_tickets" ("id", "tenant_id", "outlet_id", "order_id", "station_id", "ticket_sequence", "business_date") VALUES
        ('${TKT_A}', '${T_A}', '${O_A}', '${ORD_A}', '${STN_A}', 1, '2026-12-21');

      INSERT INTO "kitchen_ticket_items" (
        "id", "tenant_id", "ticket_id", "order_line_id", "item_name",
        "ordered_quantity", "awaiting_fulfillment_quantity"
      ) VALUES (
        '${TI_A}', '${T_A}', '${TKT_A}', '${OL_A}', 'Paneer Tikka', 2, 2
      );
    `);
  });

  after(async () => {
    await db?.close();
  });

  test('1. Strict anti-drift: re-applying 0030 fails loudly (no IF NOT EXISTS suppression)', async () => {
    const migSql = fs.readFileSync(path.join(MIGRATIONS_DIR, '0030_menu_modifiers.sql'), 'utf8');
    const firstStmt = migSql.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean)[0];
    await assert.rejects(
      () => db.query(firstStmt),
      (err) => err.code === '42P07' || /already exists/i.test(err.message),
    );
  });

  test('2. Existing uq_order_lines_tenant_id constraint preserved without duplication', async () => {
    const res = await db.query(`
      SELECT conname FROM pg_constraint
      WHERE conrelid = 'order_lines'::regclass AND contype = 'u' AND conname = 'uq_order_lines_tenant_id'
    `);
    assert.equal(res.rows.length, 1);
  });

  test('3. modifier_groups CHECK constraints enforce mode, bounds, and required coherence', async () => {
    const badInserts = [
      `INSERT INTO "modifier_groups" ("tenant_id", "name", "selection_mode", "min_selections", "max_selections", "is_required") VALUES ('${T_A}', 'BadMode', 'MULTI', 0, 2, false)`,
      `INSERT INTO "modifier_groups" ("tenant_id", "name", "selection_mode", "min_selections", "max_selections", "is_required") VALUES ('${T_A}', 'NegMin', 'MULTIPLE', -1, 2, false)`,
      `INSERT INTO "modifier_groups" ("tenant_id", "name", "selection_mode", "min_selections", "max_selections", "is_required") VALUES ('${T_A}', 'ZeroMax', 'MULTIPLE', 0, 0, false)`,
      `INSERT INTO "modifier_groups" ("tenant_id", "name", "selection_mode", "min_selections", "max_selections", "is_required") VALUES ('${T_A}', 'MinGtMax', 'MULTIPLE', 3, 2, true)`,
      `INSERT INTO "modifier_groups" ("tenant_id", "name", "selection_mode", "min_selections", "max_selections", "is_required") VALUES ('${T_A}', 'SingleGt1', 'SINGLE', 1, 2, true)`,
      `INSERT INTO "modifier_groups" ("tenant_id", "name", "selection_mode", "min_selections", "max_selections", "is_required") VALUES ('${T_A}', 'ReqFalse', 'MULTIPLE', 1, 2, false)`,
      `INSERT INTO "modifier_groups" ("tenant_id", "name", "selection_mode", "min_selections", "max_selections", "is_required") VALUES ('${T_A}', 'ReqTrue', 'MULTIPLE', 0, 2, true)`,
    ];
    for (const stmt of badInserts) {
      await assert.rejects(() => db.query(stmt), (err) => err.code === '23514', `Expected 23514 for: ${stmt}`);
    }
  });

  test('4. DEC-MOD-CEIL-01 (qty 1..20) and DEC-MOD-CEIL-02 (price 0..1,000,000) enforced + overflow bounds', async () => {
    // Exact valid boundaries succeed (0, 1,000,000, 1, 20)
    await db.query(`
      INSERT INTO "modifier_options" ("tenant_id", "modifier_group_id", "name", "price_paise", "max_quantity_per_item")
      VALUES ('${T_A}', '${GRP_A1}', 'MaxBoundary', 1000000, 20)
    `);
    await db.query(`
      INSERT INTO "modifier_options" ("tenant_id", "modifier_group_id", "name", "price_paise", "max_quantity_per_item")
      VALUES ('${T_A}', '${GRP_A1}', 'MinBoundary', 0, 1)
    `);

    // Out-of-bounds rejected (23514)
    for (const [price, qty] of [[-1, 1], [1000001, 1], [100, 0], [100, 21]]) {
      await assert.rejects(
        () => db.query(
          `INSERT INTO "modifier_options" ("tenant_id", "modifier_group_id", "name", "price_paise", "max_quantity_per_item") VALUES ($1, $2, 'Bad', $3, $4)`,
          [T_A, GRP_A1, price, qty],
        ),
        (err) => err.code === '23514',
      );
    }

    // Single-row max product: 99 * 20 * 1,000,000 = 1,980,000,000 fits INTEGER cleanly
    const maxOpt = await db.query(
      `INSERT INTO "modifier_options" ("tenant_id", "modifier_group_id", "name", "price_paise", "max_quantity_per_item") VALUES ($1, $2, 'OverflowCheck', 1000000, 20) RETURNING id`,
      [T_A, GRP_A1],
    );
    await db.query(`
      INSERT INTO "order_line_modifiers" (
        "tenant_id", "order_line_id", "modifier_group_id", "modifier_option_id",
        "group_name_snapshot", "option_name_snapshot", "price_paise_snapshot",
        "selected_quantity", "line_total_paise_snapshot"
      ) VALUES ($1, $2, $3, $4, 'Extra Toppings', 'OverflowCheck', 1000000, 20, 1980000000)
    `, [T_A, OL_A, GRP_A1, maxOpt.rows[0].id]);

    // Beyond signed 32-bit INTEGER rejected (22003 numeric_value_out_of_range)
    const maxOpt2 = await db.query(
      `INSERT INTO "modifier_options" ("tenant_id", "modifier_group_id", "name", "price_paise", "max_quantity_per_item") VALUES ($1, $2, 'OverflowCheck2', 1000000, 20) RETURNING id`,
      [T_A, GRP_A1],
    );
    await assert.rejects(
      () => db.query(`
        INSERT INTO "order_line_modifiers" (
          "tenant_id", "order_line_id", "modifier_group_id", "modifier_option_id",
          "group_name_snapshot", "option_name_snapshot", "price_paise_snapshot",
          "selected_quantity", "line_total_paise_snapshot"
        ) VALUES ($1, $2, $3, $4, 'Extra Toppings', 'OverflowCheck2', 1000000, 20, 2147483648)
      `, [T_A, OL_A, GRP_A1, maxOpt2.rows[0].id]),
      (err) => err.code === '22003',
    );
    // Negative total, qty > 20, price > 1,000,000 rejected (23514)
    for (const [price, qty, total] of [[1000001, 1, 100], [100, 21, 100], [100, 1, -1]]) {
      await assert.rejects(
        () => db.query(`
          INSERT INTO "order_line_modifiers" (
            "tenant_id", "order_line_id", "modifier_group_id", "modifier_option_id",
            "group_name_snapshot", "option_name_snapshot", "price_paise_snapshot",
            "selected_quantity", "line_total_paise_snapshot"
          ) VALUES ($1, $2, $3, $4, 'Extra Toppings', 'BadLedger', $5, $6, $7)
        `, [T_A, OL_A, GRP_A1, maxOpt2.rows[0].id, price, qty, total]),
        (err) => err.code === '23514',
      );
    }
  });

  test('5. Composite tenant-safe and group-safe foreign keys reject mismatches (23503)', async () => {
    // Cross-tenant item -> group assignment
    await assert.rejects(
      () => db.query(`INSERT INTO "menu_item_modifier_groups" ("tenant_id", "menu_item_id", "modifier_group_id") VALUES ($1, $2, $3)`, [T_A, ITEM_A, GRP_B1]),
      (err) => err.code === '23503',
    );
    // Cross-group option in order_line_modifiers (OPT_A2 belongs to GRP_A2, not GRP_A1)
    await assert.rejects(
      () => db.query(`
        INSERT INTO "order_line_modifiers" (
          "tenant_id", "order_line_id", "modifier_group_id", "modifier_option_id",
          "group_name_snapshot", "option_name_snapshot", "price_paise_snapshot",
          "selected_quantity", "line_total_paise_snapshot"
        ) VALUES ($1, $2, $3, $4, 'Extra Toppings', 'Medium', 0, 1, 0)
      `, [T_A, OL_A, GRP_A1, OPT_A2]),
      (err) => err.code === '23503',
    );
  });

  test('6. JSONB defaults and array-only check constraints on order_lines & kitchen_ticket_items', async () => {
    const olRes = await db.query(`SELECT modifier_subtotal_paise, modifier_selection_snapshot FROM order_lines WHERE id = $1`, [OL_A]);
    assert.equal(olRes.rows[0].modifier_subtotal_paise, 0);
    assert.deepEqual(olRes.rows[0].modifier_selection_snapshot, []);

    const tiRes = await db.query(`SELECT modifiers_snapshot FROM kitchen_ticket_items WHERE id = $1`, [TI_A]);
    assert.deepEqual(tiRes.rows[0].modifiers_snapshot, []);

    // Object JSONB rejected on both tables (23514)
    await assert.rejects(
      () => db.query(`
        INSERT INTO "order_lines" ("tenant_id", "order_id", "menu_item_id", "snapshot_item_name", "snapshot_base_price_paise", "quantity", "line_subtotal_paise", "modifier_selection_snapshot")
        VALUES ($1, $2, $3, 'BadLine', 1000, 1, 1000, '{}'::jsonb)
      `, [T_A, ORD_A, ITEM_A]),
      (err) => err.code === '23514',
    );
    await assert.rejects(
      () => db.query(`
        INSERT INTO "kitchen_ticket_items" ("tenant_id", "ticket_id", "order_line_id", "item_name", "ordered_quantity", "awaiting_fulfillment_quantity", "modifiers_snapshot")
        VALUES ($1, $2, $3, 'BadTI', 1, 1, '{}'::jsonb)
      `, [T_A, TKT_A, OL_A]),
      (err) => err.code === '23514',
    );
  });

  test('7. FORCE RLS enabled on all 4 modifier tables AND existing order_lines', async () => {
    const res = await db.query(`
      SELECT relname, relrowsecurity, relforcerowsecurity
      FROM pg_class
      WHERE relname IN ('modifier_groups', 'modifier_options', 'menu_item_modifier_groups', 'order_line_modifiers', 'order_lines')
      ORDER BY relname
    `);
    assert.equal(res.rows.length, 5);
    for (const row of res.rows) {
      assert.equal(row.relrowsecurity, true, `${row.relname} must have RLS enabled`);
      assert.equal(row.relforcerowsecurity, true, `${row.relname} must have FORCE RLS enabled`);
    }
  });

  test('8. Triggers raise SQLSTATE 55000 on ledger mutation and catalogue DELETE/TRUNCATE (even as owner)', async () => {
    for (const stmt of [
      `UPDATE "order_line_modifiers" SET "price_paise_snapshot" = 999 WHERE "id" = '${MOD_LEDGER_A}'`,
      `DELETE FROM "order_line_modifiers" WHERE "id" = '${MOD_LEDGER_A}'`,
      `DELETE FROM "modifier_groups" WHERE "id" = '${GRP_A1}'`,
      `DELETE FROM "modifier_options" WHERE "id" = '${OPT_A1}'`,
      `TRUNCATE "modifier_groups" CASCADE`,
      `TRUNCATE "modifier_options" CASCADE`,
    ]) {
      await assert.rejects(
        () => db.query(stmt),
        (err) => err.code === '55000',
        `Expected SQLSTATE 55000 for: ${stmt}`,
      );
    }

    // Soft-deactivation succeeds
    const soft = await db.query(`UPDATE "modifier_options" SET "is_active" = false WHERE "id" = $1 RETURNING is_active`, [OPT_A2]);
    assert.equal(soft.rows[0].is_active, false);

    // M:N detachment succeeds without breaking order_line_modifiers or pending orders
    const detach = await db.query(`DELETE FROM "menu_item_modifier_groups" WHERE "tenant_id" = $1 AND "menu_item_id" = $2 AND "modifier_group_id" = $3 RETURNING modifier_group_id`, [T_A, ITEM_A, GRP_A2]);
    assert.equal(detach.rows.length, 1);
  });

  test('9. Role attributes, zero inherited privileged memberships, and effective privileges for asso_app_user', async () => {
    const roleRes = await db.query(`
      SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb
      FROM pg_roles WHERE rolname = 'asso_app_user'
    `);
    assert.deepEqual(roleRes.rows[0], {
      rolsuper: false,
      rolbypassrls: false,
      rolcreaterole: false,
      rolcreatedb: false,
    });

    const memberships = await db.query(`
      SELECT r.rolname AS parent_role
      FROM pg_auth_members m
      JOIN pg_roles member ON member.oid = m.member
      JOIN pg_roles r ON r.oid = m.roleid
      WHERE member.rolname = 'asso_app_user'
    `);
    assert.equal(memberships.rows.length, 0, 'asso_app_user must inherit zero parent roles');

    const tablePrivChecks = [
      ['modifier_groups', 'DELETE', false],
      ['modifier_groups', 'TRUNCATE', false],
      ['modifier_options', 'DELETE', false],
      ['modifier_options', 'TRUNCATE', false],
      ['menu_item_modifier_groups', 'DELETE', true],
      ['order_line_modifiers', 'UPDATE', false],
      ['order_line_modifiers', 'DELETE', false],
      ['order_lines', 'UPDATE', false],
      ['order_lines', 'DELETE', false],
      ['kitchen_ticket_items', 'DELETE', false],
    ];
    for (const [tbl, priv, expected] of tablePrivChecks) {
      const r = await db.query(`SELECT has_table_privilege('asso_app_user', $1, $2) AS ok`, [tbl, priv]);
      assert.equal(r.rows[0].ok, expected, `has_table_privilege(${tbl}, ${priv}) expected ${expected}`);
    }

    const colPrivChecks = [
      ['status', true],
      ['prepared_quantity', true],
      ['handed_over_quantity', true],
      ['cancelled_quantity', true],
      ['awaiting_fulfillment_quantity', true],
      ['updated_at', true],
      ['modifiers_snapshot', false],
      ['item_name', false],
      ['notes', false],
      ['ordered_quantity', false],
      ['order_line_id', false],
      ['ticket_id', false],
      ['tenant_id', false],
      ['id', false],
      ['created_at', false],
    ];
    for (const [col, expected] of colPrivChecks) {
      const r = await db.query(`SELECT has_column_privilege('asso_app_user', 'kitchen_ticket_items', $1, 'UPDATE') AS ok`, [col]);
      assert.equal(r.rows[0].ok, expected, `kitchen_ticket_items.${col} UPDATE expected ${expected}`);
    }
  });

  test('10. Behavioral DML & tenant isolation tests as asso_app_user', async () => {
    // Missing tenant context returns 0 rows
    await db.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE asso_app_user');
      const r = await tx.query(`SELECT id FROM "modifier_groups"`);
      assert.equal(r.rows.length, 0);
    });

    // Tenant A cannot see Tenant B rows
    await db.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE asso_app_user');
      await tx.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [T_A]);
      const r = await tx.query(`SELECT id FROM "modifier_groups" WHERE tenant_id = $1`, [T_B]);
      assert.equal(r.rows.length, 0);
    });

    // Protected column & table UPDATE/DELETE denied with SQLSTATE 42501
    for (const stmt of [
      `UPDATE "kitchen_ticket_items" SET "modifiers_snapshot" = '[]'::jsonb WHERE "id" = '${TI_A}'`,
      `UPDATE "kitchen_ticket_items" SET "item_name" = 'Hacked' WHERE "id" = '${TI_A}'`,
      `UPDATE "kitchen_ticket_items" SET "ordered_quantity" = 9 WHERE "id" = '${TI_A}'`,
      `UPDATE "order_lines" SET "modifier_selection_snapshot" = '[]'::jsonb WHERE "id" = '${OL_A}'`,
      `UPDATE "order_lines" SET "modifier_subtotal_paise" = 0 WHERE "id" = '${OL_A}'`,
      `UPDATE "order_line_modifiers" SET "price_paise_snapshot" = 0 WHERE "id" = '${MOD_LEDGER_A}'`,
      `DELETE FROM "order_line_modifiers" WHERE "id" = '${MOD_LEDGER_A}'`,
      `DELETE FROM "modifier_groups" WHERE "id" = '${GRP_A1}'`,
      `DELETE FROM "modifier_options" WHERE "id" = '${OPT_A1}'`,
    ]) {
      await assert.rejects(
        async () => {
          await db.transaction(async (tx) => {
            await tx.exec('SET LOCAL ROLE asso_app_user');
            await tx.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [T_A]);
            await tx.query(stmt);
          });
        },
        (err) => err.code === '42501',
        `Expected SQLSTATE 42501 for asso_app_user: ${stmt}`,
      );
    }

    // Permitted 6-column KDS fulfillment UPDATE succeeds as asso_app_user
    await db.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE asso_app_user');
      await tx.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [T_A]);
      const r = await tx.query(`
        UPDATE "kitchen_ticket_items"
        SET "status" = 'Preparing',
            "prepared_quantity" = 1,
            "handed_over_quantity" = 0,
            "cancelled_quantity" = 0,
            "awaiting_fulfillment_quantity" = 2,
            "updated_at" = now()
        WHERE "id" = $1
        RETURNING status
      `, [TI_A]);
      assert.equal(r.rows[0].status, 'Preparing');
    });
  });

  test('11. Effective privilege audit: direct PUBLIC, direct asso_app_user, and transitive role memberships', async () => {
    const tables = [
      'modifier_groups',
      'modifier_options',
      'menu_item_modifier_groups',
      'order_line_modifiers',
      'order_lines',
      'kitchen_ticket_items',
    ];

    // 11a. Transitive role memberships via recursive CTE over pg_auth_members
    const transitive = await db.query(`
      WITH RECURSIVE role_tree AS (
        SELECT r.oid, r.rolname
        FROM pg_roles r
        WHERE r.rolname = 'asso_app_user'
        UNION
        SELECT parent.oid, parent.rolname
        FROM role_tree rt
        JOIN pg_auth_members m ON m.member = rt.oid
        JOIN pg_roles parent ON parent.oid = m.roleid
      )
      SELECT rolname FROM role_tree WHERE rolname <> 'asso_app_user' ORDER BY rolname
    `);
    assert.deepEqual(transitive.rows, [], 'asso_app_user must have zero transitive parent roles');

    // 11b. Direct PUBLIC grants: zero SELECT/INSERT/UPDATE/DELETE/TRUNCATE on all 6 tables
    const pubDirect = await db.query(`
      SELECT table_name, privilege_type
      FROM information_schema.role_table_grants
      WHERE grantee = 'PUBLIC'
        AND table_schema = 'public'
        AND table_name = ANY($1::text[])
      ORDER BY table_name, privilege_type
    `, [tables]);
    assert.deepEqual(pubDirect.rows, [], `Unexpected direct PUBLIC grants: ${JSON.stringify(pubDirect.rows)}`);

    // Also verify via has_table_privilege('public', ...)
    for (const tbl of tables) {
      for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) {
        const r = await db.query(`SELECT has_table_privilege('public', $1, $2) AS ok`, [tbl, priv]);
        assert.equal(r.rows[0].ok, false, `PUBLIC must not have ${priv} on ${tbl}`);
      }
    }

    // 11c. Direct asso_app_user table-level grants match exact least-privilege set
    const appTableGrants = await db.query(`
      SELECT table_name, array_agg(privilege_type ORDER BY privilege_type) AS privs
      FROM information_schema.role_table_grants
      WHERE grantee = 'asso_app_user'
        AND table_schema = 'public'
        AND table_name = ANY($1::text[])
      GROUP BY table_name
      ORDER BY table_name
    `, [tables]);
    const grantMap = Object.fromEntries(appTableGrants.rows.map((r) => [r.table_name, r.privs]));
    assert.deepEqual(grantMap, {
      kitchen_ticket_items: ['INSERT', 'SELECT'],
      menu_item_modifier_groups: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'],
      modifier_groups: ['INSERT', 'SELECT', 'UPDATE'],
      modifier_options: ['INSERT', 'SELECT', 'UPDATE'],
      order_line_modifiers: ['INSERT', 'SELECT'],
      order_lines: ['INSERT', 'SELECT'],
    });

    // 11d. Direct asso_app_user column-level UPDATE grants on kitchen_ticket_items
    const kdsColGrants = await db.query(`
      SELECT column_name
      FROM information_schema.role_column_grants
      WHERE grantee = 'asso_app_user'
        AND table_schema = 'public'
        AND table_name = 'kitchen_ticket_items'
        AND privilege_type = 'UPDATE'
      ORDER BY column_name
    `);
    assert.deepEqual(
      kdsColGrants.rows.map((r) => r.column_name),
      [
        'awaiting_fulfillment_quantity',
        'cancelled_quantity',
        'handed_over_quantity',
        'prepared_quantity',
        'status',
        'updated_at',
      ],
    );
  });

  test('12. Explicit per-table Tenant A / Tenant B isolation (reads, cross-tenant writes, and FKs)', async () => {
    const tables = [
      'modifier_groups',
      'modifier_options',
      'menu_item_modifier_groups',
      'order_line_modifiers',
      'order_lines',
    ];

    for (const tbl of tables) {
      // Missing tenant context -> 0 rows
      await db.transaction(async (tx) => {
        await tx.exec('SET LOCAL ROLE asso_app_user');
        const r = await tx.query(`SELECT COUNT(*)::int AS cnt FROM "${tbl}"`);
        assert.equal(r.rows[0].cnt, 0, `${tbl} must return 0 rows without tenant context`);
      });

      // Tenant A sees own rows (> 0) and ZERO Tenant B rows
      await db.transaction(async (tx) => {
        await tx.exec('SET LOCAL ROLE asso_app_user');
        await tx.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [T_A]);
        const own = await tx.query(`SELECT COUNT(*)::int AS cnt FROM "${tbl}" WHERE tenant_id = $1`, [T_A]);
        const other = await tx.query(`SELECT COUNT(*)::int AS cnt FROM "${tbl}" WHERE tenant_id = $1`, [T_B]);
        assert.ok(own.rows[0].cnt >= 1, `${tbl} must expose Tenant A rows to Tenant A`);
        assert.equal(other.rows[0].cnt, 0, `${tbl} must hide Tenant B rows from Tenant A`);
      });
    }

    // Cross-tenant INSERTs blocked by RLS WITH CHECK (SQLSTATE 42501)
    const crossTenantInserts = [
      `INSERT INTO "modifier_groups" ("tenant_id", "name", "selection_mode", "min_selections", "max_selections", "is_required") VALUES ('${T_B}', 'CrossGrp', 'SINGLE', 0, 1, false)`,
      `INSERT INTO "modifier_options" ("tenant_id", "modifier_group_id", "name", "price_paise", "max_quantity_per_item") VALUES ('${T_B}', '${GRP_B1}', 'CrossOpt', 0, 1)`,
      `INSERT INTO "menu_item_modifier_groups" ("tenant_id", "menu_item_id", "modifier_group_id") VALUES ('${T_B}', '${ITEM_B}', '${GRP_B1}')`,
      `INSERT INTO "order_lines" ("tenant_id", "order_id", "menu_item_id", "snapshot_item_name", "snapshot_base_price_paise", "quantity", "line_subtotal_paise") VALUES ('${T_B}', '${ORD_B}', '${ITEM_B}', 'CrossLine', 1000, 1, 1000)`,
      `INSERT INTO "order_line_modifiers" ("tenant_id", "order_line_id", "modifier_group_id", "modifier_option_id", "group_name_snapshot", "option_name_snapshot", "price_paise_snapshot", "selected_quantity", "line_total_paise_snapshot") VALUES ('${T_B}', '${OL_B}', '${GRP_B1}', '${OPT_B1}', 'Sauce B', 'Pesto', 5000, 1, 5000)`,
    ];
    for (const stmt of crossTenantInserts) {
      await assert.rejects(
        async () => {
          await db.transaction(async (tx) => {
            await tx.exec('SET LOCAL ROLE asso_app_user');
            await tx.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [T_A]);
            await tx.query(stmt);
          });
        },
        (err) => err.code === '42501',
        `Expected RLS 42501 for cross-tenant INSERT: ${stmt}`,
      );
    }

    // Cross-tenant UPDATE/DELETE on mutable tables affect 0 rows under Tenant A context
    await db.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE asso_app_user');
      await tx.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [T_A]);
      const u1 = await tx.query(`UPDATE "modifier_groups" SET "name" = 'Pwn' WHERE "id" = $1`, [GRP_B1]);
      const u2 = await tx.query(`UPDATE "modifier_options" SET "name" = 'Pwn' WHERE "id" = $1`, [OPT_B1]);
      const u3 = await tx.query(`UPDATE "menu_item_modifier_groups" SET "display_order" = 99 WHERE "tenant_id" = $1 AND "menu_item_id" = $2`, [T_B, ITEM_B]);
      const d3 = await tx.query(`DELETE FROM "menu_item_modifier_groups" WHERE "tenant_id" = $1 AND "menu_item_id" = $2`, [T_B, ITEM_B]);
      assert.equal(u1.affectedRows, 0);
      assert.equal(u2.affectedRows, 0);
      assert.equal(u3.affectedRows, 0);
      assert.equal(d3.affectedRows, 0);
    });
  });

  test('13. All 5 existing kitchen-service.ts UPDATE shapes execute cleanly as asso_app_user', async () => {
    await db.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE asso_app_user');
      await tx.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [T_A]);

      // Shape 1: kitchen-service.ts:1043 (bumpKitchenTicketItemOperation)
      await tx.exec('SAVEPOINT sp1');
      await tx.query(`
        UPDATE kitchen_ticket_items
        SET status = 'Preparing',
            prepared_quantity = 0,
            updated_at = NOW()
        WHERE id = $1::uuid
      `, [TI_A]);
      await tx.exec('ROLLBACK TO SAVEPOINT sp1');

      // Shape 2: kitchen-service.ts:1182 (bumpKitchenTicketOperation)
      await tx.exec('SAVEPOINT sp2');
      await tx.query(`
        UPDATE kitchen_ticket_items
        SET status = 'Ready',
            prepared_quantity = 2,
            updated_at = NOW()
        WHERE id = $1::uuid
      `, [TI_A]);
      await tx.exec('ROLLBACK TO SAVEPOINT sp2');

      // Shape 3: kitchen-service.ts:1368 (cancelKitchenTicketItemOperation)
      await tx.exec('SAVEPOINT sp3');
      await tx.query(`
        UPDATE kitchen_ticket_items
        SET cancelled_quantity = 1,
            awaiting_fulfillment_quantity = 1,
            prepared_quantity = 1,
            status = 'Preparing',
            updated_at = NOW()
        WHERE id = $1::uuid
      `, [TI_A]);
      await tx.exec('ROLLBACK TO SAVEPOINT sp3');

      // Shape 4: kitchen-service.ts:1637 (handoverKitchenTicketItemOperation)
      await tx.exec('SAVEPOINT sp4');
      await tx.query(`
        UPDATE kitchen_ticket_items
        SET handed_over_quantity = 1,
            awaiting_fulfillment_quantity = 1,
            prepared_quantity = 1,
            status = 'Ready',
            updated_at = NOW()
        WHERE id = $1::uuid
      `, [TI_A]);
      await tx.exec('ROLLBACK TO SAVEPOINT sp4');

      // Shape 5: kitchen-service.ts:1797 (handoverKitchenTicketOperation)
      await tx.exec('SAVEPOINT sp5');
      await tx.query(`
        UPDATE kitchen_ticket_items
        SET handed_over_quantity = handed_over_quantity + 2,
            awaiting_fulfillment_quantity = 0,
            prepared_quantity = 0,
            status = 'HandedOver',
            updated_at = NOW()
        WHERE id = $1::uuid
      `, [TI_A]);
      await tx.exec('ROLLBACK TO SAVEPOINT sp5');
    });
  });
});
