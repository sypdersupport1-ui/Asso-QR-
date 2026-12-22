/**
 * services/api/src/tests/sp21-modifier-engine.test.mjs
 *
 * WS-MOD-01 Stage 2 — SP-21 Relational Menu Modifier Engine
 * Comprehensive End-to-End Domain & Isolated PGlite (0000–0030) Test Suite
 *
 * Covers:
 * - Workstream A: Admin CRUD, soft-deactivation, hard-delete trigger protection,
 *   RBAC (Manager/Owner allowed; KitchenStaff/Waiter/Cashier denied 403), tenant isolation.
 * - Workstream B: Customer published menu loading (active groups/options only, display_order ASC).
 * - Workstream C: Validation (distinct option IDs, required/optional, SINGLE/MULTIPLE,
 *   qty stacking, DEC-MOD-CEIL-01/02, unassigned/inactive/cross-group, BigInt pricing & overflow).
 * - Workstream D: Shared canonical modifier-aware idempotency parity across Standard Dine-In & Pay-First
 *   (duplicate group/option rejected BEFORE idempotency reservation; reordered payloads replay;
 *   differing option qty conflicts with 409).
 * - Workstream E: Lock-hierarchy SQL inspection (L1->L2->L3->L4->L5 FOR SHARE, L1 FOR UPDATE on
 *   availability toggle & assignment mutations, L4 FOR UPDATE on group update, L4 FOR KEY SHARE->L5 FOR UPDATE).
 * - Workstream F: Release-time order_line_modifiers materialization & fail-closed exact reconciliation
 *   in BOTH acceptStaffOrderAtomic and releasePayFirstOrderAtomic (pending order survives
 *   price change, deactivation, and detachment; corrupted/partial ledger fails closed with 409).
 * - Workstream G: KDS ticket creation populates modifiers_snapshot; fulfillment updates leave it immutable.
 *
 * NOTE: Single-connection PGlite verifies schema, SQL, transactions, and invariants, NOT true
 * multi-connection PostgreSQL row-lock contention (9 real PG concurrency tests remain pending staging).
 */

import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import {
  createModifierGroupOperation,
  updateModifierGroupOperation,
  listModifierGroupsAdminOperation,
  getModifierGroupAdminOperation,
  createModifierOptionOperation,
  updateModifierOptionOperation,
  listModifierOptionsAdminOperation,
  replaceMenuItemModifierGroupsOperation,
  assignModifierGroupToItemOperation,
  detachModifierGroupFromItemOperation,
  listMenuItemModifierGroupsOperation,
  canonicalizeOrderSubmissionPayload,
  materializeAndVerifyOrderLineModifiers,
} from '../domain/modifier-service.ts';
import { getPublishedMenuForOutlet } from '../domain/menu-service.ts';
import { submitCustomerOrder } from '../domain/order-service.ts';
import {
  submitPayFirstOrderOperation,
  initiatePayFirstPaymentIntentOperation,
  processProviderPaymentCallbackOperation,
  releasePayFirstOrderAtomic,
} from '../domain/pay-first-service.ts';
import { acceptStaffOrderAtomic } from '../domain/staff-order-service.ts';
import { setMenuItemAvailabilityOperation } from '../domain/admin-service.ts';
import { provisionDefaultFinanceRolePermissions } from '../domain/rbac-service.ts';
import { getKitchenTicketByIdAtomic, bumpKitchenTicketItemOperation } from '../domain/kitchen-service.ts';

const MIGRATIONS_DIR = path.resolve('packages/db/migrations');
const JOURNAL_PATH = path.join(MIGRATIONS_DIR, 'meta', '_journal.json');

const TENANT_A = 'a0000000-0000-4000-8000-000000000001';
const TENANT_B = 'b0000000-0000-4000-8000-000000000002';
const OUTLET_A = 'a0100000-0000-4000-8000-000000000001';
const OUTLET_B = 'b0100000-0000-4000-8000-000000000001';
const CONTEXT_A = 'a0200000-0000-4000-8000-000000000001';
const CONTEXT_B = 'b0200000-0000-4000-8000-000000000001';
const STATION_A = 'a0300000-0000-4000-8000-000000000001';
const CAT_A = 'a0400000-0000-4000-8000-000000000001';
const CAT_B = 'b0400000-0000-4000-8000-000000000001';
const ITEM_PIZZA = 'a0500000-0000-4000-8000-000000000001';
const ITEM_TIKKA = 'a0500000-0000-4000-8000-000000000002';
const ITEM_PLAIN = 'a0500000-0000-4000-8000-000000000003';
const ITEM_B = 'b0500000-0000-4000-8000-000000000001';

const USERS = {
  ownerA: 'a0600000-0000-4000-8000-000000000001',
  managerA: 'a0600000-0000-4000-8000-000000000002',
  cashierA: 'a0600000-0000-4000-8000-000000000003',
  waiterA: 'a0600000-0000-4000-8000-000000000004',
  kitchenA: 'a0600000-0000-4000-8000-000000000005',
  ownerB: 'b0600000-0000-4000-8000-000000000001',
};

const makePrincipal = (userId, role, tenantId = TENANT_A) => ({
  tenantId,
  userId,
  role,
  name: role,
  email: `${role.toLowerCase()}@sp21.local`,
  sessionId: crypto.randomUUID(),
});

async function applyMigrations(pg) {
  await pg.exec(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
        CREATE ROLE asso_app_user NOLOGIN NOBYPASSRLS;
      END IF;
    END $$;
  `);
  const journal = JSON.parse(fs.readFileSync(JOURNAL_PATH, 'utf8'));
  for (const entry of journal.entries) {
    const sqlPath = path.join(MIGRATIONS_DIR, `${entry.tag}.sql`);
    const raw = fs.readFileSync(sqlPath, 'utf8');
    const stmts = raw
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const stmt of stmts) {
      await pg.exec(stmt);
    }
  }
}

describe('WS-MOD-01 Stage 2 — SP-21 Relational Menu Modifier Engine', () => {
  let pg;
  let db;
  let grpSpice;
  let optMild;
  let optHot;
  let grpToppings;
  let optCheese;
  let optPaneer;
  let optOlives;
  let optJalapenos;
  let grpTenantB;
  let optTenantB;
  let stdOrderId;
  let pfOrderId;

  const ownerA = makePrincipal(USERS.ownerA, 'BusinessOwner', TENANT_A);
  const managerA = makePrincipal(USERS.managerA, 'RestaurantManager', TENANT_A);
  const cashierA = makePrincipal(USERS.cashierA, 'Cashier', TENANT_A);
  const waiterA = makePrincipal(USERS.waiterA, 'Waiter', TENANT_A);
  const kitchenA = makePrincipal(USERS.kitchenA, 'KitchenStaff', TENANT_A);
  const ownerB = makePrincipal(USERS.ownerB, 'BusinessOwner', TENANT_B);

  before(async () => {
    pg = new PGlite();
    db = drizzle(pg);
    await applyMigrations(pg);

    // Ensure role templates & permissions exist for both tenants
    await db.transaction(async (tx) => {
      await tx.execute(sql`
        INSERT INTO tenants (id, name, slug, status) VALUES
          (${TENANT_A}::uuid, 'Tenant A Bistro', 'tenant-a-sp21', 'Active'),
          (${TENANT_B}::uuid, 'Tenant B Cafe', 'tenant-b-sp21', 'Active')
      `);
      await tx.execute(sql`
        INSERT INTO outlets (id, tenant_id, name, timezone, currency, tax_enabled, is_active) VALUES
          (${OUTLET_A}::uuid, ${TENANT_A}::uuid, 'A Main', 'Asia/Kolkata', 'INR', false, true),
          (${OUTLET_B}::uuid, ${TENANT_B}::uuid, 'B Main', 'Asia/Kolkata', 'INR', false, true)
      `);
      await tx.execute(sql`
        INSERT INTO kitchen_stations (id, tenant_id, outlet_id, station_code, station_name, station_type, is_active) VALUES
          (${STATION_A}::uuid, ${TENANT_A}::uuid, ${OUTLET_A}::uuid, 'MAIN', 'Main Kitchen', 'PREPARATION', true)
      `);
      await tx.execute(sql`
        UPDATE outlets SET primary_kitchen_station_id = ${STATION_A}::uuid WHERE id = ${OUTLET_A}::uuid
      `);
      await tx.execute(sql`
        INSERT INTO service_contexts (id, tenant_id, outlet_id, label, context_type, is_active, uses_table_session) VALUES
          (${CONTEXT_A}::uuid, ${TENANT_A}::uuid, ${OUTLET_A}::uuid, 'Table 1', 'DineIn', true, true),
          (${CONTEXT_B}::uuid, ${TENANT_B}::uuid, ${OUTLET_B}::uuid, 'Table 1', 'DineIn', true, true)
      `);
      await tx.execute(sql`
        INSERT INTO menu_categories (id, tenant_id, name, display_order, is_active) VALUES
          (${CAT_A}::uuid, ${TENANT_A}::uuid, 'Mains', 1, true),
          (${CAT_B}::uuid, ${TENANT_B}::uuid, 'Drinks', 1, true)
      `);
      await tx.execute(sql`
        INSERT INTO menu_items (id, tenant_id, category_id, name, description, master_price_paise, is_active) VALUES
          (${ITEM_PIZZA}::uuid, ${TENANT_A}::uuid, ${CAT_A}::uuid, 'Margherita Pizza', 'Stone baked', 30000, true),
          (${ITEM_TIKKA}::uuid, ${TENANT_A}::uuid, ${CAT_A}::uuid, 'Paneer Tikka', 'Chargrilled', 28000, true),
          (${ITEM_PLAIN}::uuid, ${TENANT_A}::uuid, ${CAT_A}::uuid, 'Steamed Rice', 'Plain rice', 12000, true),
          (${ITEM_B}::uuid, ${TENANT_B}::uuid, ${CAT_B}::uuid, 'Latte', 'Hot latte', 18000, true)
      `);

      await tx.execute(sql`
        INSERT INTO staff_users (id, tenant_id, name, email, role, is_active, is_email_verified, requires_verification) VALUES
          (${USERS.ownerA}::uuid, ${TENANT_A}::uuid, 'Owner A', 'owner@a.local', 'BusinessOwner', true, true, false),
          (${USERS.managerA}::uuid, ${TENANT_A}::uuid, 'Manager A', 'manager@a.local', 'RestaurantManager', true, true, false),
          (${USERS.cashierA}::uuid, ${TENANT_A}::uuid, 'Cashier A', 'cashier@a.local', 'Cashier', true, true, false),
          (${USERS.waiterA}::uuid, ${TENANT_A}::uuid, 'Waiter A', 'waiter@a.local', 'Waiter', true, true, false),
          (${USERS.kitchenA}::uuid, ${TENANT_A}::uuid, 'Kitchen A', 'kitchen@a.local', 'KitchenStaff', true, true, false),
          (${USERS.ownerB}::uuid, ${TENANT_B}::uuid, 'Owner B', 'owner@b.local', 'BusinessOwner', true, true, false)
      `);

      // Seed canonical role_templates & staff_outlet_assignments
      for (const [tid, oid, uids] of [
        [TENANT_A, OUTLET_A, Object.entries(USERS).filter(([k]) => k !== 'ownerB').map(([, id]) => id)],
        [TENANT_B, OUTLET_B, [USERS.ownerB]],
      ]) {
        for (const rName of ['BusinessOwner', 'RestaurantManager', 'Cashier', 'Waiter', 'KitchenStaff']) {
          await tx.execute(sql`
            INSERT INTO role_templates (tenant_id, role_name, role_type, is_system_template, is_enabled)
            VALUES (${tid}::uuid, ${rName}, 'canonical', true, true)
            ON CONFLICT DO NOTHING
          `);
        }
        for (const uid of uids) {
          await tx.execute(sql`
            INSERT INTO staff_outlet_assignments (tenant_id, staff_user_id, outlet_id)
            VALUES (${tid}::uuid, ${uid}::uuid, ${oid}::uuid)
            ON CONFLICT DO NOTHING
          `);
        }
      }

      // Seed active staff_sessions for RBAC session verification
      for (const [k, uid] of Object.entries(USERS)) {
        const tid = k === 'ownerB' ? TENANT_B : TENANT_A;
        const pObj = { ownerA, managerA, cashierA, waiterA, kitchenA, ownerB }[k];
        await tx.execute(sql`
          INSERT INTO staff_sessions (id, tenant_id, staff_user_id, provider_session_id, last_activity_at, absolute_expires_at)
          VALUES (${pObj.sessionId}::uuid, ${tid}::uuid, ${uid}::uuid, ${`ps-sp21-${k}`}, now(), now() + interval '12 hours')
        `);
      }

      await provisionDefaultFinanceRolePermissions(tx, TENANT_A);
      await provisionDefaultFinanceRolePermissions(tx, TENANT_B);

      // Ensure menu.price.update permission is granted to BusinessOwner & RestaurantManager (and NOT Kitchen/Waiter/Cashier)
      await tx.execute(sql`
        INSERT INTO permissions (id, name, description, category)
        VALUES ('menu.price.update', 'Menu Price & Modifier Management', 'Manage menu pricing and modifiers', 'menu')
        ON CONFLICT (id) DO NOTHING
      `);
      for (const [tenantId, users] of [
        [TENANT_A, [
          [USERS.ownerA, 'BusinessOwner'],
          [USERS.managerA, 'RestaurantManager'],
          [USERS.cashierA, 'Cashier'],
          [USERS.waiterA, 'Waiter'],
          [USERS.kitchenA, 'KitchenStaff'],
        ]],
        [TENANT_B, [[USERS.ownerB, 'BusinessOwner']]],
      ]) {
        const tmplRes = await tx.execute(sql`
          SELECT id, role_name FROM role_templates WHERE tenant_id = ${tenantId}::uuid
        `);
        const tmplMap = new Map((tmplRes.rows || tmplRes).map((r) => [r.role_name, r.id]));
        for (const roleName of ['BusinessOwner', 'RestaurantManager']) {
          const roleId = tmplMap.get(roleName);
          if (roleId) {
            await tx.execute(sql`
              INSERT INTO role_permissions (tenant_id, role_template_id, permission_id)
              VALUES (${tenantId}::uuid, ${roleId}::uuid, 'menu.price.update')
              ON CONFLICT DO NOTHING
            `);
          }
        }
        for (const [uid, roleName] of users) {
          const roleId = tmplMap.get(roleName);
          if (roleId) {
            await tx.execute(sql`
              INSERT INTO staff_role_assignments (tenant_id, staff_user_id, role_template_id, outlet_id, status)
              VALUES (${tenantId}::uuid, ${uid}::uuid, ${roleId}::uuid, NULL, 'active')
              ON CONFLICT DO NOTHING
            `);
          }
        }
      }
    });
  });

  after(async () => {
    await pg.close();
  });

  test('1. Admin modifier CRUD enforces group rules, DEC-MOD-CEIL-01/02, RBAC, and tenant isolation', async () => {
    // Non-managers denied 403
    for (const p of [cashierA, waiterA, kitchenA]) {
      await assert.rejects(
        () => db.transaction((tx) => createModifierGroupOperation(tx, {
          tenantId: TENANT_A,
          name: 'Denied Group',
          selectionMode: 'SINGLE',
          minSelections: 0,
          maxSelections: 1,
          actorPrincipal: p,
        })),
        (err) => err?.statusCode === 403,
      );
    }

    // Invalid group rules rejected
    await assert.rejects(
      () => db.transaction((tx) => createModifierGroupOperation(tx, {
        tenantId: TENANT_A, name: 'Bad Single', selectionMode: 'SINGLE', minSelections: 1, maxSelections: 2, actorPrincipal: managerA,
      })),
      (err) => err?.code === 'invalid_selection_bounds',
    );
    await assert.rejects(
      () => db.transaction((tx) => createModifierGroupOperation(tx, {
        tenantId: TENANT_A, name: 'Bad Bounds', selectionMode: 'MULTIPLE', minSelections: 3, maxSelections: 2, actorPrincipal: managerA,
      })),
      (err) => err?.code === 'invalid_selection_bounds',
    );

    // Create reusable groups in Tenant A & Tenant B
    await db.transaction(async (tx) => {
      grpSpice = await createModifierGroupOperation(tx, {
        tenantId: TENANT_A, name: 'Spice Level', selectionMode: 'SINGLE', minSelections: 1, maxSelections: 1, displayOrder: 1, actorPrincipal: managerA,
      });
      assert.equal(grpSpice.isRequired, true);

      grpToppings = await createModifierGroupOperation(tx, {
        tenantId: TENANT_A, name: 'Add-ons', selectionMode: 'MULTIPLE', minSelections: 0, maxSelections: 3, displayOrder: 2, actorPrincipal: ownerA,
      });
      assert.equal(grpToppings.isRequired, false);

      grpTenantB = await createModifierGroupOperation(tx, {
        tenantId: TENANT_B, name: 'Milk Choice', selectionMode: 'SINGLE', minSelections: 1, maxSelections: 1, displayOrder: 1, actorPrincipal: ownerB,
      });

      // Options with DEC-MOD-CEIL-01 (1..20) & DEC-MOD-CEIL-02 (0..1,000,000)
      optMild = await createModifierOptionOperation(tx, {
        tenantId: TENANT_A, groupId: grpSpice.id, name: 'Mild', pricePaise: 0, maxQuantityPerItem: 1, displayOrder: 1, actorPrincipal: managerA,
      });
      optHot = await createModifierOptionOperation(tx, {
        tenantId: TENANT_A, groupId: grpSpice.id, name: 'Hot', pricePaise: 0, maxQuantityPerItem: 1, displayOrder: 2, actorPrincipal: managerA,
      });
      optCheese = await createModifierOptionOperation(tx, {
        tenantId: TENANT_A, groupId: grpToppings.id, name: 'Extra Cheese', pricePaise: 4000, maxQuantityPerItem: 5, displayOrder: 1, actorPrincipal: managerA,
      });
      optPaneer = await createModifierOptionOperation(tx, {
        tenantId: TENANT_A, groupId: grpToppings.id, name: 'Paneer Cubes', pricePaise: 6000, maxQuantityPerItem: 3, displayOrder: 2, actorPrincipal: managerA,
      });
      optOlives = await createModifierOptionOperation(tx, {
        tenantId: TENANT_A, groupId: grpToppings.id, name: 'Olives', pricePaise: 2000, maxQuantityPerItem: 5, displayOrder: 3, actorPrincipal: managerA,
      });
      optJalapenos = await createModifierOptionOperation(tx, {
        tenantId: TENANT_A, groupId: grpToppings.id, name: 'Jalapenos', pricePaise: 2500, maxQuantityPerItem: 2, displayOrder: 4, actorPrincipal: managerA,
      });
      optTenantB = await createModifierOptionOperation(tx, {
        tenantId: TENANT_B, groupId: grpTenantB.id, name: 'Oat Milk', pricePaise: 5000, maxQuantityPerItem: 2, displayOrder: 1, actorPrincipal: ownerB,
      });
    });

    // Option ceiling enforcement (DEC-MOD-CEIL-01 & DEC-MOD-CEIL-02)
    await assert.rejects(
      () => db.transaction((tx) => createModifierOptionOperation(tx, {
        tenantId: TENANT_A, groupId: grpToppings.id, name: 'Too Pricey', pricePaise: 1_000_001, maxQuantityPerItem: 1, actorPrincipal: managerA,
      })),
      (err) => err?.code === 'invalid_modifier_price',
    );
    await assert.rejects(
      () => db.transaction((tx) => createModifierOptionOperation(tx, {
        tenantId: TENANT_A, groupId: grpToppings.id, name: 'Too Many', pricePaise: 1000, maxQuantityPerItem: 21, actorPrincipal: managerA,
      })),
      (err) => err?.code === 'invalid_modifier_quantity_limit',
    );

    // Hard delete blocked by trigger (SQLSTATE 55000)
    await assert.rejects(
      () => pg.exec(`DELETE FROM modifier_groups WHERE id = '${grpSpice.id}'`),
      (err) => err?.code === '55000',
    );
    await assert.rejects(
      () => pg.exec(`DELETE FROM modifier_options WHERE id = '${optCheese.id}'`),
      (err) => err?.code === '55000',
    );

    // Cross-tenant isolation: Tenant A cannot read/assign Tenant B group
    await assert.rejects(
      () => db.transaction((tx) => getModifierGroupAdminOperation(tx, { tenantId: TENANT_A, groupId: grpTenantB.id })),
      (err) => err?.statusCode === 404,
    );
    await assert.rejects(
      () => db.transaction((tx) => assignModifierGroupToItemOperation(tx, {
        tenantId: TENANT_A, menuItemId: ITEM_PIZZA, modifierGroupId: grpTenantB.id, displayOrder: 0, actorPrincipal: managerA,
      })),
      (err) => err?.statusCode === 404,
    );

    // Assign reusable Spice Level to both Pizza and Tikka; Add-ons to Pizza
    await db.transaction(async (tx) => {
      const a1 = await replaceMenuItemModifierGroupsOperation(tx, {
        tenantId: TENANT_A,
        menuItemId: ITEM_PIZZA,
        assignments: [
          { modifierGroupId: grpSpice.id, displayOrder: 0 },
          { modifierGroupId: grpToppings.id, displayOrder: 1 },
        ],
        actorPrincipal: managerA,
      });
      assert.equal(a1.length, 2);

      await assignModifierGroupToItemOperation(tx, {
        tenantId: TENANT_A,
        menuItemId: ITEM_TIKKA,
        modifierGroupId: grpSpice.id,
        displayOrder: 0,
        actorPrincipal: managerA,
      });

      const listA = await listModifierGroupsAdminOperation(tx, { tenantId: TENANT_A });
      assert.equal(listA.length, 2);
      const opts = await listModifierOptionsAdminOperation(tx, { tenantId: TENANT_A, groupId: grpToppings.id });
      assert.equal(opts.length, 4);
      assert.equal((await listMenuItemModifierGroupsOperation(tx, { tenantId: TENANT_A, menuItemId: ITEM_TIKKA })).length, 1);
    });
  });

  test('2. Published menu exposes active assigned modifier groups and active options ordered correctly', async () => {
    // Temporarily deactivate Jalapenos and verify it vanishes from customer menu
    await db.transaction(async (tx) => {
      await updateModifierOptionOperation(tx, {
        tenantId: TENANT_A, groupId: grpToppings.id, optionId: optJalapenos.id, isActive: false, actorPrincipal: managerA,
      });
    });

    const menu = await db.transaction((tx) => getPublishedMenuForOutlet(tx, TENANT_A, OUTLET_A));
    const items = menu.categories.flatMap((c) => c.items);
    const pizza = items.find((i) => i.id === ITEM_PIZZA);
    const plain = items.find((i) => i.id === ITEM_PLAIN);

    assert.equal(pizza.modifierGroups.length, 2);
    assert.equal(pizza.modifierGroups[0].name, 'Spice Level');
    assert.equal(pizza.modifierGroups[1].name, 'Add-ons');
    assert.equal(pizza.modifierGroups[1].options.length, 3, 'inactive option excluded');
    assert.deepEqual(pizza.modifierGroups[1].options.map((o) => o.name), ['Extra Cheese', 'Paneer Cubes', 'Olives']);
    assert.equal(plain.modifierGroups.length, 0);

    // Reactivate Jalapenos for later tests
    await db.transaction(async (tx) => {
      await updateModifierOptionOperation(tx, {
        tenantId: TENANT_A, groupId: grpToppings.id, optionId: optJalapenos.id, isActive: true, actorPrincipal: managerA,
      });
    });
  });

  test('3. Binding Decision #1: DISTINCT option count (Cheese x2, Paneer x1, Olives x3 => count 3, total qty 6) + exact BigInt pricing', async () => {
    const order = await db.transaction((tx) => submitCustomerOrder(tx, {
      tenantId: TENANT_A,
      outletId: OUTLET_A,
      contextId: CONTEXT_A,
      idempotencyKey: 'sp21-distinct-test-1',
      items: [
        {
          itemId: ITEM_PIZZA,
          quantity: 2, // base = 30000 * 2 = 60000
          notes: ' Crispy crust ',
          modifiers: [
            { modifierGroupId: grpSpice.id, options: [{ optionId: optHot.id, quantity: 1 }] },
            {
              modifierGroupId: grpToppings.id,
              options: [
                { optionId: optCheese.id, quantity: 2 },  // 4000 * 2 * 2 = 16000
                { optionId: optPaneer.id, quantity: 1 },  // 6000 * 1 * 2 = 12000
                { optionId: optOlives.id, quantity: 3 },  // 2000 * 3 * 2 = 12000
              ],
            },
          ],
        },
      ],
    }));

    stdOrderId = order.id;
    // modifierSubtotal = 16000 + 12000 + 12000 = 40000
    // lineSubtotal = 60000 + 40000 = 100000
    assert.equal(order.subtotalPaise, 100000);
    assert.equal(order.totalPaise, 100000);
    assert.equal(order.items[0].modifierSubtotalPaise, 40000);
    assert.equal(order.items[0].lineSubtotalPaise, 100000);
    assert.equal(order.items[0].notes, 'Crispy crust');
    assert.equal(order.items[0].modifiersSnapshot.length, 4);

    // 4th distinct option exceeds max_selections = 3 -> rejected 422
    await assert.rejects(
      () => db.transaction((tx) => submitCustomerOrder(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_A,
        contextId: CONTEXT_A,
        idempotencyKey: 'sp21-distinct-overflow',
        items: [{
          itemId: ITEM_PIZZA,
          quantity: 1,
          modifiers: [
            { modifierGroupId: grpSpice.id, options: [{ optionId: optMild.id, quantity: 1 }] },
            {
              modifierGroupId: grpToppings.id,
              options: [
                { optionId: optCheese.id, quantity: 1 },
                { optionId: optPaneer.id, quantity: 1 },
                { optionId: optOlives.id, quantity: 1 },
                { optionId: optJalapenos.id, quantity: 1 },
              ],
            },
          ],
        }],
      })),
      (err) => err?.code === 'modifier_group_selection_overflow' && err?.statusCode === 422,
    );

    // Missing required group -> 422 underflow
    await assert.rejects(
      () => db.transaction((tx) => submitCustomerOrder(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_A,
        contextId: CONTEXT_A,
        idempotencyKey: 'sp21-missing-req',
        items: [{ itemId: ITEM_PIZZA, quantity: 1, modifiers: [] }],
      })),
      (err) => err?.code === 'modifier_group_selection_underflow' && err?.statusCode === 422,
    );

    // Option qty exceeding max_quantity_per_item (Jalapenos max=2, requested 3) -> 422
    await assert.rejects(
      () => db.transaction((tx) => submitCustomerOrder(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_A,
        contextId: CONTEXT_A,
        idempotencyKey: 'sp21-opt-qty-over',
        items: [{
          itemId: ITEM_PIZZA,
          quantity: 1,
          modifiers: [
            { modifierGroupId: grpSpice.id, options: [{ optionId: optMild.id, quantity: 1 }] },
            { modifierGroupId: grpToppings.id, options: [{ optionId: optJalapenos.id, quantity: 3 }] },
          ],
        }],
      })),
      (err) => err?.code === 'modifier_option_quantity_exceeded' && err?.statusCode === 422,
    );

    // Cross-group option rejected
    await assert.rejects(
      () => db.transaction((tx) => submitCustomerOrder(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_A,
        contextId: CONTEXT_A,
        idempotencyKey: 'sp21-cross-group',
        items: [{
          itemId: ITEM_PIZZA,
          quantity: 1,
          modifiers: [{ modifierGroupId: grpSpice.id, options: [{ optionId: optCheese.id, quantity: 1 }] }],
        }],
      })),
      (err) => err?.code === 'modifier_option_not_in_group' && err?.statusCode === 422,
    );

    // Unassigned group (Tenant B group or Add-ons on Tikka) rejected
    await assert.rejects(
      () => db.transaction((tx) => submitCustomerOrder(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_A,
        contextId: CONTEXT_A,
        idempotencyKey: 'sp21-unassigned-group',
        items: [{
          itemId: ITEM_TIKKA,
          quantity: 1,
          modifiers: [
            { modifierGroupId: grpSpice.id, options: [{ optionId: optMild.id, quantity: 1 }] },
            { modifierGroupId: grpToppings.id, options: [{ optionId: optCheese.id, quantity: 1 }] },
          ],
        }],
      })),
      (err) => err?.code === 'modifier_group_not_assigned' && err?.statusCode === 422,
    );
  });

  test('4. Shared canonical idempotency rejects duplicates BEFORE reservation & has parity between Standard & Pay-First', async () => {
    // Duplicate modifierGroupId rejected BEFORE idempotency reservation
    await assert.rejects(
      () => db.transaction((tx) => submitCustomerOrder(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_A,
        contextId: CONTEXT_A,
        idempotencyKey: 'sp21-dup-group-no-reserve',
        items: [{
          itemId: ITEM_PIZZA,
          quantity: 1,
          modifiers: [
            { modifierGroupId: grpSpice.id, options: [{ optionId: optMild.id, quantity: 1 }] },
            { modifierGroupId: grpSpice.id, options: [{ optionId: optHot.id, quantity: 1 }] },
          ],
        }],
      })),
      (err) => err?.code === 'duplicate_modifier_group' && err?.statusCode === 422,
    );
    const dupGroupRes = await pg.query(`SELECT id FROM idempotency_keys WHERE idempotency_key = 'sp21-dup-group-no-reserve'`);
    assert.equal(dupGroupRes.rows.length, 0, 'duplicate group must not reserve idempotency key');

    // Duplicate optionId rejected BEFORE idempotency reservation
    await assert.rejects(
      () => db.transaction((tx) => submitPayFirstOrderOperation(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_A,
        contextId: CONTEXT_A,
        idempotencyKey: 'sp21-dup-opt-no-reserve',
        items: [{
          itemId: ITEM_PIZZA,
          quantity: 1,
          modifiers: [
            { modifierGroupId: grpToppings.id, options: [{ optionId: optCheese.id, quantity: 1 }, { optionId: optCheese.id, quantity: 2 }] },
          ],
        }],
      })),
      (err) => err?.code === 'duplicate_modifier_option' && err?.statusCode === 422,
    );
    const dupOptRes = await pg.query(`SELECT id FROM idempotency_keys WHERE idempotency_key = 'sp21-dup-opt-no-reserve'`);
    assert.equal(dupOptRes.rows.length, 0, 'duplicate option must not reserve idempotency key');

    // Parity check: same semantic payload in different order & UUID casing produces identical hash
    const h1 = canonicalizeOrderSubmissionPayload({
      outletId: OUTLET_A,
      contextId: CONTEXT_A,
      customerNotes: ' Hello ',
      items: [{
        itemId: ITEM_PIZZA.toUpperCase(),
        quantity: 1,
        notes: ' note ',
        modifiers: [
          { modifierGroupId: grpToppings.id.toUpperCase(), options: [{ optionId: optOlives.id, quantity: 1 }, { optionId: optCheese.id, quantity: 2 }] },
          { modifierGroupId: grpSpice.id, options: [{ optionId: optHot.id, quantity: 1 }] },
        ],
      }],
    });
    const h2 = canonicalizeOrderSubmissionPayload({
      outletId: OUTLET_A,
      contextId: CONTEXT_A,
      customerNotes: 'Hello',
      items: [{
        itemId: ITEM_PIZZA,
        quantity: 1,
        notes: 'note',
        modifiers: [
          { modifierGroupId: grpSpice.id, options: [{ optionId: optHot.id, quantity: 1 }] },
          { modifierGroupId: grpToppings.id, options: [{ optionId: optCheese.id, quantity: 2 }, { optionId: optOlives.id, quantity: 1 }] },
        ],
      }],
    });
    assert.equal(h1.requestHash, h2.requestHash);

    // Omitted vs [] modifiers match
    const hEmpty1 = canonicalizeOrderSubmissionPayload({
      outletId: OUTLET_A, contextId: CONTEXT_A, items: [{ itemId: ITEM_PLAIN, quantity: 1 }],
    });
    const hEmpty2 = canonicalizeOrderSubmissionPayload({
      outletId: OUTLET_A, contextId: CONTEXT_A, items: [{ itemId: ITEM_PLAIN, quantity: 1, modifiers: [] }],
    });
    assert.equal(hEmpty1.requestHash, hEmpty2.requestHash);

    // Replay reordered Standard order returns exact same order
    const replay = await db.transaction((tx) => submitCustomerOrder(tx, {
      tenantId: TENANT_A,
      outletId: OUTLET_A,
      contextId: CONTEXT_A,
      idempotencyKey: 'sp21-distinct-test-1',
      items: [{
        itemId: ITEM_PIZZA.toUpperCase(),
        quantity: 2,
        notes: 'Crispy crust',
        modifiers: [
          {
            modifierGroupId: grpToppings.id,
            options: [
              { optionId: optOlives.id, quantity: 3 },
              { optionId: optCheese.id, quantity: 2 },
              { optionId: optPaneer.id, quantity: 1 },
            ],
          },
          { modifierGroupId: grpSpice.id, options: [{ optionId: optHot.id, quantity: 1 }] },
        ],
      }],
    }));
    assert.equal(replay.id, stdOrderId);

    // Differing option quantity on same key -> 409 idempotency_conflict
    await assert.rejects(
      () => db.transaction((tx) => submitCustomerOrder(tx, {
        tenantId: TENANT_A,
        outletId: OUTLET_A,
        contextId: CONTEXT_A,
        idempotencyKey: 'sp21-distinct-test-1',
        items: [{
          itemId: ITEM_PIZZA,
          quantity: 2,
          notes: 'Crispy crust',
          modifiers: [
            { modifierGroupId: grpSpice.id, options: [{ optionId: optHot.id, quantity: 1 }] },
            { modifierGroupId: grpToppings.id, options: [{ optionId: optCheese.id, quantity: 1 }] },
          ],
        }],
      })),
      (err) => err?.code === 'idempotency_conflict' && err?.statusCode === 409,
    );
  });

  test('5. Pending order survives price change, deactivation, and detachment -> materializes frozen snapshots & populates KDS', async () => {
    // Place Pay-First order before catalogue mutation
    const pfOrder = await db.transaction((tx) => submitPayFirstOrderOperation(tx, {
      tenantId: TENANT_A,
      outletId: OUTLET_A,
      contextId: CONTEXT_A,
      idempotencyKey: 'sp21-pf-order-1',
      items: [{
        itemId: ITEM_PIZZA,
        quantity: 1, // base 30000
        modifiers: [
          { modifierGroupId: grpSpice.id, options: [{ optionId: optMild.id, quantity: 1 }] },
          { modifierGroupId: grpToppings.id, options: [{ optionId: optCheese.id, quantity: 2 }] }, // 4000 * 2 = 8000
        ],
      }],
    }));
    pfOrderId = pfOrder.orderId;
    assert.equal(pfOrder.totalPaise, 38000);

    // Now mutate live catalogue: hike Extra Cheese price 4000 -> 9900, deactivate option, detach group from Pizza!
    await db.transaction(async (tx) => {
      await updateModifierOptionOperation(tx, {
        tenantId: TENANT_A, groupId: grpToppings.id, optionId: optCheese.id, pricePaise: 9900, isActive: false, actorPrincipal: managerA,
      });
      await detachModifierGroupFromItemOperation(tx, {
        tenantId: TENANT_A, menuItemId: ITEM_PIZZA, modifierGroupId: grpToppings.id, actorPrincipal: managerA,
      });
    });

    // Release Standard Dine-In order (stdOrderId) via acceptStaffOrderAtomic
    const accepted = await db.transaction((tx) => acceptStaffOrderAtomic(tx, managerA, stdOrderId));
    assert.equal(accepted.order.status, 'Released');
    assert.equal(accepted.bill.totalPaise, 100000);

    // Verify order_line_modifiers materialized with FROZEN prices (Extra Cheese = 4000, NOT 9900!)
    const stdLedger = await pg.query(`
      SELECT olm.option_name_snapshot, olm.price_paise_snapshot, olm.selected_quantity, olm.line_total_paise_snapshot
      FROM order_line_modifiers olm
      JOIN order_lines ol ON ol.id = olm.order_line_id
      WHERE ol.order_id = '${stdOrderId}'
      ORDER BY olm.group_display_order ASC, olm.option_display_order ASC
    `);
    assert.equal(stdLedger.rows.length, 4);
    const cheeseRow = stdLedger.rows.find((r) => r.option_name_snapshot === 'Extra Cheese');
    assert.equal(Number(cheeseRow.price_paise_snapshot), 4000);
    assert.equal(Number(cheeseRow.selected_quantity), 2);
    assert.equal(Number(cheeseRow.line_total_paise_snapshot), 16000);

    // Exact retry succeeds (idempotent verification)
    const retryRes = await db.transaction((tx) => materializeAndVerifyOrderLineModifiers(tx, { tenantId: TENANT_A, orderId: stdOrderId }));
    assert.equal(retryRes.ledgerRowsInserted, 0);
    assert.equal(retryRes.ledgerRowsVerified, 4);

    // Release Pay-First order via full payment callback
    const intent = await db.transaction((tx) => initiatePayFirstPaymentIntentOperation(tx, {
      tenantId: TENANT_A, outletId: OUTLET_A, orderId: pfOrderId, paymentMethod: 'UPI', idempotencyKey: 'sp21-pf-intent-1',
    }));
    const cbRes = await db.transaction((tx) => processProviderPaymentCallbackOperation(tx, {
      tenantId: TENANT_A,
      outletId: OUTLET_A,
      orderId: pfOrderId,
      providerIntentId: intent.providerIntentId,
      providerCaptureId: 'cap-sp21-1',
      providerReference: 'UTR-SP21-001',
      amountPaise: 38000,
      paymentMethod: 'UPI',
      idempotencyKey: 'sp21-pf-cb-1',
    }));
    assert.equal(cbRes.outcome, 'order_released');

    // Verify Pay-First ledger uses frozen 4000 price (NOT 9900)
    const pfLedger = await pg.query(`
      SELECT olm.price_paise_snapshot, olm.line_total_paise_snapshot
      FROM order_line_modifiers olm
      JOIN order_lines ol ON ol.id = olm.order_line_id
      WHERE ol.order_id = '${pfOrderId}' AND olm.modifier_option_id = '${optCheese.id}'
    `);
    assert.equal(pfLedger.rows.length, 1);
    assert.equal(Number(pfLedger.rows[0].price_paise_snapshot), 4000);
    assert.equal(Number(pfLedger.rows[0].line_total_paise_snapshot), 8000);

    // Verify KDS ticket populated modifiers_snapshot & remains immutable after item bump
    const ktRes = await pg.query(`SELECT id FROM kitchen_tickets WHERE order_id = '${stdOrderId}'`);
    assert.equal(ktRes.rows.length, 1);
    const ticketId = ktRes.rows[0].id;
    const ticketBefore = await db.transaction((tx) => getKitchenTicketByIdAtomic(tx, TENANT_A, OUTLET_A, ticketId));
    assert.equal(ticketBefore.items[0].modifiersSnapshot.length, 4);
    const kdsCheese = ticketBefore.items[0].modifiersSnapshot.find((m) => m.optionNameSnapshot === 'Extra Cheese');
    assert.equal(kdsCheese.selectedQuantity, 2);

    await db.transaction((tx) => bumpKitchenTicketItemOperation(tx, {
      tenantId: TENANT_A,
      outletId: OUTLET_A,
      ticketId,
      ticketItemId: ticketBefore.items[0].id,
      toStatus: 'Preparing',
      actorStaffId: USERS.managerA,
    }));
    const ticketAfter = await db.transaction((tx) => getKitchenTicketByIdAtomic(tx, TENANT_A, OUTLET_A, ticketId));
    assert.equal(ticketAfter.items[0].status, 'Preparing');
    assert.deepEqual(ticketAfter.items[0].modifiersSnapshot, ticketBefore.items[0].modifiersSnapshot);
  });

  test('6. Lock-hierarchy audit & BigInt overflow check & tampered ledger fail-closed check', async () => {
    // Verify SQL lock statements in source code match Design v1.3.2
    const modSrc = fs.readFileSync(path.resolve('services/api/src/domain/modifier-service.ts'), 'utf8');
    const adminSrc = fs.readFileSync(path.resolve('services/api/src/domain/admin-service.ts'), 'utf8');

    const idxL1 = modSrc.indexOf('locked_l1');
    const idxL2 = modSrc.indexOf('locked_l2');
    const idxL3 = modSrc.indexOf('locked_l3');
    const idxL4 = modSrc.indexOf('locked_l4');
    const idxL5 = modSrc.indexOf('locked_l5');
    assert.ok(idxL1 > 0 && idxL1 < idxL2 && idxL2 < idxL3 && idxL3 < idxL4 && idxL4 < idxL5, 'Placement lock order must be L1->L2->L3->L4->L5');
    assert.match(adminSrc.slice(adminSrc.indexOf('setMenuItemAvailabilityOperation'), adminSrc.indexOf('setMenuItemAvailabilityOperation') + 900), /FOR UPDATE/, 'setMenuItemAvailabilityOperation must lock menu_items FOR UPDATE');

    // Verify invalid/mismatched snapshot fails closed (409 modifier_ledger_integrity_mismatch)
    const badOrderId = crypto.randomUUID();
    const badLineId = crypto.randomUUID();
    await db.transaction(async (tx) => {
      await tx.execute(sql`
        INSERT INTO orders (id, tenant_id, outlet_id, context_id, status, subtotal_paise, tax_paise, total_paise, tracking_token)
        VALUES (${badOrderId}::uuid, ${TENANT_A}::uuid, ${OUTLET_A}::uuid, ${CONTEXT_A}::uuid, 'AwaitingStaffAcceptance', 30000, 0, 30000, 'trk-bad-sp21')
      `);
      await tx.execute(sql`
        INSERT INTO order_lines (id, tenant_id, order_id, menu_item_id, snapshot_item_name, snapshot_base_price_paise, quantity, modifier_subtotal_paise, line_subtotal_paise, tax_paise, modifier_selection_snapshot)
        VALUES (
          ${badLineId}::uuid, ${TENANT_A}::uuid, ${badOrderId}::uuid, ${ITEM_PIZZA}::uuid, 'Margherita', 30000, 1, 999, 30000, 0, '[]'::jsonb
        )
      `);
    });
    await assert.rejects(
      () => db.transaction((tx) => materializeAndVerifyOrderLineModifiers(tx, { tenantId: TENANT_A, orderId: badOrderId })),
      (err) => err?.code === 'modifier_ledger_integrity_mismatch' && err?.statusCode === 409,
    );

    // Confirm availability toggle succeeds with upgraded L1 FOR UPDATE lock
    const availRes = await db.transaction((tx) => setMenuItemAvailabilityOperation(tx, {
      tenantId: TENANT_A, outletId: OUTLET_A, menuItemId: ITEM_PLAIN, isAvailable: false, actorPrincipal: managerA,
    }));
    assert.equal(availRes.isAvailable, false);
  });

  test('7. Admin assignment SQL trace enforces L1 FOR UPDATE -> L3 FOR UPDATE -> L3 DELETE/UPDATE/INSERT -> implicit L4 FK', async () => {
    const dialect = new PgDialect();
    const wrapTxSpy = (tx) => {
      const queries = [];
      const proxy = {
        execute: (q) => {
          try {
            queries.push(dialect.sqlToQuery(q).sql);
          } catch {
            queries.push(String(q));
          }
          return tx.execute(q);
        },
      };
      return { proxy, queries };
    };

    // Create 3 fresh groups for clean replace test (delete gDel, update gKeep, insert gNew)
    let gKeep;
    let gDel;
    let gNew;
    await db.transaction(async (tx) => {
      gKeep = await createModifierGroupOperation(tx, {
        tenantId: TENANT_A, name: 'Trace Keep', selectionMode: 'SINGLE', minSelections: 0, maxSelections: 1, displayOrder: 1, actorPrincipal: managerA,
      });
      gDel = await createModifierGroupOperation(tx, {
        tenantId: TENANT_A, name: 'Trace Delete', selectionMode: 'SINGLE', minSelections: 0, maxSelections: 1, displayOrder: 2, actorPrincipal: managerA,
      });
      gNew = await createModifierGroupOperation(tx, {
        tenantId: TENANT_A, name: 'Trace New', selectionMode: 'SINGLE', minSelections: 0, maxSelections: 1, displayOrder: 3, actorPrincipal: managerA,
      });
      // Pre-seed gKeep (order 0) and gDel (order 1) on ITEM_PLAIN
      await replaceMenuItemModifierGroupsOperation(tx, {
        tenantId: TENANT_A,
        menuItemId: ITEM_PLAIN,
        assignments: [
          { modifierGroupId: gKeep.id, displayOrder: 0 },
          { modifierGroupId: gDel.id, displayOrder: 1 },
        ],
        actorPrincipal: managerA,
      });
    });

    // Spy on replace: DELETE gDel, UPDATE gKeep display_order 0->5, INSERT gNew display_order 2
    const replaceTrace = [];
    await db.transaction(async (tx) => {
      const { proxy, queries } = wrapTxSpy(tx);
      await replaceMenuItemModifierGroupsOperation(proxy, {
        tenantId: TENANT_A,
        menuItemId: ITEM_PLAIN,
        assignments: [
          { modifierGroupId: gNew.id, displayOrder: 2 },
          { modifierGroupId: gKeep.id, displayOrder: 5 },
        ],
        actorPrincipal: managerA,
      });
      replaceTrace.push(...queries);
    });

    const idxL1 = replaceTrace.findIndex((s) => s.includes('"menu_items"') && s.includes('FOR UPDATE'));
    const idxL3Lock = replaceTrace.findIndex((s) => s.includes('"menu_item_modifier_groups"') && s.includes('FOR UPDATE'));
    const idxDel = replaceTrace.findIndex((s) => s.includes('DELETE FROM "menu_item_modifier_groups"'));
    const idxUpd = replaceTrace.findIndex((s) => s.includes('UPDATE "menu_item_modifier_groups"'));
    const idxIns = replaceTrace.findIndex((s) => s.includes('INSERT INTO "menu_item_modifier_groups"'));
    const manualL4 = replaceTrace.filter((s) => s.includes('FROM "modifier_groups"') && s.includes('FOR KEY SHARE'));

    assert.ok(idxL1 >= 0 && idxL3Lock > idxL1 && idxDel > idxL3Lock && idxUpd > idxDel && idxIns > idxUpd,
      `Unexpected replace lock/mutation order: L1=${idxL1}, L3=${idxL3Lock}, DEL=${idxDel}, UPD=${idxUpd}, INS=${idxIns}`);
    assert.match(replaceTrace[idxL3Lock], /ORDER BY "menu_item_id" ASC, "modifier_group_id" ASC/);
    assert.equal(manualL4.length, 0, 'Must NOT manually acquire L4 modifier_groups FOR KEY SHARE before L3 mutation');

    // Spy on attach (assignModifierGroupToItemOperation) for new row
    const assignTrace = [];
    await db.transaction(async (tx) => {
      const { proxy, queries } = wrapTxSpy(tx);
      await assignModifierGroupToItemOperation(proxy, {
        tenantId: TENANT_A, menuItemId: ITEM_PLAIN, modifierGroupId: gDel.id, displayOrder: 9, actorPrincipal: managerA,
      });
      assignTrace.push(...queries);
    });
    const aL1 = assignTrace.findIndex((s) => s.includes('"menu_items"') && s.includes('FOR UPDATE'));
    const aL3 = assignTrace.findIndex((s) => s.includes('"menu_item_modifier_groups"') && s.includes('FOR UPDATE'));
    const aIns = assignTrace.findIndex((s) => s.includes('INSERT INTO "menu_item_modifier_groups"'));
    assert.ok(aL1 >= 0 && aL3 > aL1 && aIns > aL3, 'Attach must lock L1 -> L3 -> INSERT L3');
    assert.equal(assignTrace.filter((s) => s.includes('FROM "modifier_groups"') && s.includes('FOR KEY SHARE')).length, 0);

    // Spy on detach (detachModifierGroupFromItemOperation)
    const detachTrace = [];
    await db.transaction(async (tx) => {
      const { proxy, queries } = wrapTxSpy(tx);
      const res = await detachModifierGroupFromItemOperation(proxy, {
        tenantId: TENANT_A, menuItemId: ITEM_PLAIN, modifierGroupId: gDel.id, actorPrincipal: managerA,
      });
      assert.equal(res.detached, true);
      detachTrace.push(...queries);
    });
    const dL1 = detachTrace.findIndex((s) => s.includes('"menu_items"') && s.includes('FOR UPDATE'));
    const dL3 = detachTrace.findIndex((s) => s.includes('"menu_item_modifier_groups"') && s.includes('FOR UPDATE'));
    const dDel = detachTrace.findIndex((s) => s.includes('DELETE FROM "menu_item_modifier_groups"'));
    assert.ok(dL1 >= 0 && dL3 > dL1 && dDel > dL3, 'Detach must lock L1 -> L3 -> DELETE L3');
    assert.equal(detachTrace.filter((s) => s.includes('FROM "modifier_groups"') && s.includes('FOR KEY SHARE')).length, 0);

    // Nonexistent / cross-tenant group rejected via composite FK 23503 -> 404 modifier_group_not_found
    await assert.rejects(
      () => db.transaction((tx) => replaceMenuItemModifierGroupsOperation(tx, {
        tenantId: TENANT_A,
        menuItemId: ITEM_PLAIN,
        assignments: [{ modifierGroupId: grpTenantB.id, displayOrder: 0 }],
        actorPrincipal: managerA,
      })),
      (err) => err?.code === 'modifier_group_not_found' && err?.statusCode === 404,
    );

    // Re-verify placement SQL composite ordering strings
    const modSrc = fs.readFileSync(path.resolve('services/api/src/domain/modifier-service.ts'), 'utf8');
    assert.match(modSrc, /ORDER BY "menu_item_id" ASC, "outlet_id" ASC/);
    assert.match(modSrc, /ORDER BY "menu_item_id" ASC, "modifier_group_id" ASC/);
    assert.match(modSrc, /ORDER BY "modifier_group_id" ASC, "id" ASC/);
  });

  test('8. Omitted & partially satisfied required assigned groups rejected on BOTH Standard & Pay-First (optional omitted succeeds)', async () => {
    const reqItemId = 'a0500000-0000-4000-8000-000000000099';
    let grpReq2;
    let optR1;
    let optR2;
    let grpOpt;
    await db.transaction(async (tx) => {
      await tx.execute(sql`
        INSERT INTO menu_items (id, tenant_id, category_id, name, description, master_price_paise, is_active)
        VALUES (${reqItemId}::uuid, ${TENANT_A}::uuid, ${CAT_A}::uuid, 'Combo Thali', 'Needs 2 sides', 35000, true)
      `);
      grpReq2 = await createModifierGroupOperation(tx, {
        tenantId: TENANT_A, name: 'Choose 2 Sides', selectionMode: 'MULTIPLE', minSelections: 2, maxSelections: 3, displayOrder: 1, actorPrincipal: managerA,
      });
      assert.equal(grpReq2.isRequired, true);
      optR1 = await createModifierOptionOperation(tx, {
        tenantId: TENANT_A, groupId: grpReq2.id, name: 'Dal', pricePaise: 0, maxQuantityPerItem: 3, displayOrder: 1, actorPrincipal: managerA,
      });
      optR2 = await createModifierOptionOperation(tx, {
        tenantId: TENANT_A, groupId: grpReq2.id, name: 'Raita', pricePaise: 2000, maxQuantityPerItem: 2, displayOrder: 2, actorPrincipal: managerA,
      });
      grpOpt = await createModifierGroupOperation(tx, {
        tenantId: TENANT_A, name: 'Optional Drink', selectionMode: 'SINGLE', minSelections: 0, maxSelections: 1, displayOrder: 2, actorPrincipal: managerA,
      });
      assert.equal(grpOpt.isRequired, false);
      await replaceMenuItemModifierGroupsOperation(tx, {
        tenantId: TENANT_A,
        menuItemId: reqItemId,
        assignments: [
          { modifierGroupId: grpReq2.id, displayOrder: 0 },
          { modifierGroupId: grpOpt.id, displayOrder: 1 },
        ],
        actorPrincipal: managerA,
      });
    });

    const assertNoSideEffects = async (key) => {
      const oRes = await pg.query(`SELECT COUNT(*)::int AS cnt FROM order_lines WHERE menu_item_id = '${reqItemId}'`);
      const iRes = await pg.query(`SELECT COUNT(*)::int AS cnt FROM idempotency_keys WHERE idempotency_key = '${key}'`);
      assert.equal(oRes.rows[0].cnt, 0, `Expected 0 order_lines for rejected key ${key}`);
      assert.equal(iRes.rows[0].cnt, 0, `Expected 0 idempotency_keys for rolled-back key ${key}`);
    };

    // Standard Dine-In: completely omitted required group (modifiers omitted)
    await assert.rejects(
      () => db.transaction((tx) => submitCustomerOrder(tx, {
        tenantId: TENANT_A, outletId: OUTLET_A, contextId: CONTEXT_A, idempotencyKey: 'sp21-std-omit-req',
        items: [{ itemId: reqItemId, quantity: 1 }],
      })),
      (err) => err?.code === 'modifier_group_selection_underflow' && err?.statusCode === 422,
    );
    await assertNoSideEffects('sp21-std-omit-req');

    // Pay-First: completely omitted required group (modifiers: [])
    await assert.rejects(
      () => db.transaction((tx) => submitPayFirstOrderOperation(tx, {
        tenantId: TENANT_A, outletId: OUTLET_A, contextId: CONTEXT_A, idempotencyKey: 'sp21-pf-omit-req',
        items: [{ itemId: reqItemId, quantity: 1, modifiers: [] }],
      })),
      (err) => err?.code === 'modifier_group_selection_underflow' && err?.statusCode === 422,
    );
    await assertNoSideEffects('sp21-pf-omit-req');

    // Standard Dine-In: partially satisfied required group (1 distinct option with qty 2 < min 2!)
    await assert.rejects(
      () => db.transaction((tx) => submitCustomerOrder(tx, {
        tenantId: TENANT_A, outletId: OUTLET_A, contextId: CONTEXT_A, idempotencyKey: 'sp21-std-partial-req',
        items: [{
          itemId: reqItemId, quantity: 1,
          modifiers: [{ modifierGroupId: grpReq2.id, options: [{ optionId: optR1.id, quantity: 2 }] }],
        }],
      })),
      (err) => err?.code === 'modifier_group_selection_underflow' && err?.statusCode === 422,
    );
    await assertNoSideEffects('sp21-std-partial-req');

    // Pay-First: partially satisfied required group (1 distinct option with qty 2 < min 2!)
    await assert.rejects(
      () => db.transaction((tx) => submitPayFirstOrderOperation(tx, {
        tenantId: TENANT_A, outletId: OUTLET_A, contextId: CONTEXT_A, idempotencyKey: 'sp21-pf-partial-req',
        items: [{
          itemId: reqItemId, quantity: 1,
          modifiers: [{ modifierGroupId: grpReq2.id, options: [{ optionId: optR1.id, quantity: 2 }] }],
        }],
      })),
      (err) => err?.code === 'modifier_group_selection_underflow' && err?.statusCode === 422,
    );
    await assertNoSideEffects('sp21-pf-partial-req');

    // Omitted OPTIONAL group succeeds on BOTH Standard & Pay-First when required group satisfied
    const stdOk = await db.transaction((tx) => submitCustomerOrder(tx, {
      tenantId: TENANT_A, outletId: OUTLET_A, contextId: CONTEXT_A, idempotencyKey: 'sp21-std-omit-opt-ok',
      items: [{
        itemId: reqItemId, quantity: 1,
        modifiers: [{ modifierGroupId: grpReq2.id, options: [{ optionId: optR1.id, quantity: 1 }, { optionId: optR2.id, quantity: 1 }] }],
      }],
    }));
    assert.equal(stdOk.totalPaise, 37000);

    const pfOk = await db.transaction((tx) => submitPayFirstOrderOperation(tx, {
      tenantId: TENANT_A, outletId: OUTLET_A, contextId: CONTEXT_A, idempotencyKey: 'sp21-pf-omit-opt-ok',
      items: [{
        itemId: reqItemId, quantity: 1,
        modifiers: [{ modifierGroupId: grpReq2.id, options: [{ optionId: optR1.id, quantity: 1 }, { optionId: optR2.id, quantity: 1 }] }],
      }],
    }));
    assert.equal(pfOk.totalPaise, 37000);
  });

  test('9. Canonical idempotency exact ordering (SP-21 v1.3 Issue B) & sensitivity proofs + end-to-end Standard & Pay-First checks', async () => {
    const base = {
      outletId: OUTLET_A,
      contextId: CONTEXT_A,
      customerNotes: 'Leave at counter',
      items: [
        {
          itemId: ITEM_PIZZA,
          quantity: 1,
          notes: 'Extra crisp',
          modifiers: [
            { modifierGroupId: grpSpice.id, options: [{ optionId: optMild.id, quantity: 1 }] },
            { modifierGroupId: grpToppings.id, options: [{ optionId: optCheese.id, quantity: 2 }, { optionId: optOlives.id, quantity: 1 }] },
          ],
        },
        {
          itemId: ITEM_TIKKA,
          quantity: 2,
          notes: null,
          modifiers: [{ modifierGroupId: grpSpice.id, options: [{ optionId: optHot.id, quantity: 1 }] }],
        },
      ],
    };
    const resBase = canonicalizeOrderSubmissionPayload(base);
    const hBase = resBase.requestHash;

    // Verify exact canonical property order & 'selections' key per SP-21 v1.3 Issue B
    const parsedCanonical = JSON.parse(resBase.canonicalPayloadJson);
    assert.deepEqual(Object.keys(parsedCanonical), ['outletId', 'contextId', 'customerNotes', 'items']);
    assert.deepEqual(Object.keys(parsedCanonical.items[0]), ['itemId', 'quantity', 'notes', 'modifiers']);
    assert.deepEqual(Object.keys(parsedCanonical.items[0].modifiers[0]), ['modifierGroupId', 'selections']);
    assert.deepEqual(Object.keys(parsedCanonical.items[0].modifiers[0].selections[0]), ['optionId', 'quantity']);

    // Verify exact item comparator tuple: (itemId ASC, quantity ASC, notes ?? '' ASC, JSON.stringify(modifiers) ASC)
    const itemSortRes = canonicalizeOrderSubmissionPayload({
      outletId: OUTLET_A,
      contextId: CONTEXT_A,
      items: [
        { itemId: ITEM_PIZZA, quantity: 2, notes: 'a', modifiers: [{ modifierGroupId: grpSpice.id, options: [{ optionId: optMild.id, quantity: 1 }] }] },
        { itemId: ITEM_PIZZA, quantity: 1, notes: 'z', modifiers: [{ modifierGroupId: grpToppings.id, options: [{ optionId: optCheese.id, quantity: 1 }] }] },
        { itemId: ITEM_PIZZA, quantity: 1, notes: 'a', modifiers: [{ modifierGroupId: grpToppings.id, options: [{ optionId: optOlives.id, quantity: 1 }] }] },
        { itemId: ITEM_PIZZA, quantity: 1, notes: 'a', modifiers: [{ modifierGroupId: grpSpice.id, options: [{ optionId: optHot.id, quantity: 1 }] }] },
      ],
    });
    const sortedLines = JSON.parse(itemSortRes.canonicalPayloadJson).items;
    assert.equal(sortedLines[0].quantity, 1);
    assert.equal(sortedLines[0].notes, 'a');
    assert.equal(sortedLines[1].quantity, 1);
    assert.equal(sortedLines[1].notes, 'a');
    assert.ok(JSON.stringify(sortedLines[0].modifiers) < JSON.stringify(sortedLines[1].modifiers),
      'ties on (itemId, quantity, notes) must break on JSON.stringify(modifiers) ASC');
    assert.equal(sortedLines[2].quantity, 1);
    assert.equal(sortedLines[2].notes, 'z');
    assert.equal(sortedLines[3].quantity, 2);

    // 1. Reordering equivalent item lines
    const hReorderedItems = canonicalizeOrderSubmissionPayload({
      ...base,
      items: [base.items[1], base.items[0]],
    }).requestHash;
    assert.equal(hReorderedItems, hBase);

    // 2. Reordering equivalent modifier groups
    const hReorderedGroups = canonicalizeOrderSubmissionPayload({
      ...base,
      items: [
        { ...base.items[0], modifiers: [base.items[0].modifiers[1], base.items[0].modifiers[0]] },
        base.items[1],
      ],
    }).requestHash;
    assert.equal(hReorderedGroups, hBase);

    // 3. Reordering equivalent options + different JSON object-key order + omitted qty vs explicit 1
    const hReorderedOptsAndKeys = canonicalizeOrderSubmissionPayload({
      contextId: CONTEXT_A,
      items: [
        {
          notes: '  Extra crisp  ',
          quantity: 1,
          modifiers: [
            {
              options: [{ optionId: optOlives.id }, { quantity: 2, optionId: optCheese.id }],
              modifierGroupId: grpToppings.id,
            },
            { options: [{ optionId: optMild.id }], modifierGroupId: grpSpice.id },
          ],
          itemId: ITEM_PIZZA,
        },
        base.items[1],
      ],
      customerNotes: '  Leave at counter  ',
      outletId: OUTLET_A,
    }).requestHash;
    assert.equal(hReorderedOptsAndKeys, hBase);

    // 4. Modifiers omitted vs null vs [] vs empty optional group; notes undefined/null/''/'   '
    const hNullA = canonicalizeOrderSubmissionPayload({
      outletId: OUTLET_A, contextId: CONTEXT_A, customerNotes: undefined,
      items: [{ itemId: ITEM_PLAIN, quantity: 1, notes: undefined }],
    }).requestHash;
    const hNullB = canonicalizeOrderSubmissionPayload({
      outletId: OUTLET_A, contextId: CONTEXT_A, customerNotes: '   ',
      items: [{ itemId: ITEM_PLAIN, quantity: 1, notes: '', modifiers: null }],
    }).requestHash;
    const hNullC = canonicalizeOrderSubmissionPayload({
      outletId: OUTLET_A, contextId: CONTEXT_A, customerNotes: null,
      items: [{ itemId: ITEM_PLAIN, quantity: 1, notes: null, modifiers: [] }],
    }).requestHash;
    const hNullD = canonicalizeOrderSubmissionPayload({
      outletId: OUTLET_A, contextId: CONTEXT_A, customerNotes: '',
      items: [{ itemId: ITEM_PLAIN, quantity: 1, notes: '  ', modifiers: [{ modifierGroupId: grpToppings.id, options: [] }] }],
    }).requestHash;
    assert.equal(hNullA, hNullB);
    assert.equal(hNullB, hNullC);
    assert.equal(hNullC, hNullD);

    // 5. Sensitivity checks: option qty, option ID, group ID, item qty, notes
    assert.notEqual(canonicalizeOrderSubmissionPayload({
      ...base,
      items: [{
        ...base.items[0],
        modifiers: [base.items[0].modifiers[0], { modifierGroupId: grpToppings.id, options: [{ optionId: optCheese.id, quantity: 3 }, { optionId: optOlives.id, quantity: 1 }] }],
      }, base.items[1]],
    }).requestHash, hBase);

    assert.notEqual(canonicalizeOrderSubmissionPayload({
      ...base,
      items: [{
        ...base.items[0],
        modifiers: [{ modifierGroupId: grpSpice.id, options: [{ optionId: optHot.id, quantity: 1 }] }, base.items[0].modifiers[1]],
      }, base.items[1]],
    }).requestHash, hBase);

    assert.notEqual(canonicalizeOrderSubmissionPayload({
      ...base,
      items: [{
        ...base.items[0],
        modifiers: [{ modifierGroupId: grpTenantB.id, options: [{ optionId: optMild.id, quantity: 1 }] }, base.items[0].modifiers[1]],
      }, base.items[1]],
    }).requestHash, hBase);

    assert.notEqual(canonicalizeOrderSubmissionPayload({
      ...base,
      items: [{ ...base.items[0], quantity: 2 }, base.items[1]],
    }).requestHash, hBase);

    assert.notEqual(canonicalizeOrderSubmissionPayload({
      ...base,
      items: [{ ...base.items[0], notes: 'Less salt' }, base.items[1]],
    }).requestHash, hBase);

    // 6. Standard Dine-In & Pay-First both invoke canonicalizeOrderSubmissionPayload
    const orderSrc = fs.readFileSync(path.resolve('services/api/src/domain/order-service.ts'), 'utf8');
    const pfSrc = fs.readFileSync(path.resolve('services/api/src/domain/pay-first-service.ts'), 'utf8');
    assert.match(orderSrc, /canonicalizeOrderSubmissionPayload\(/);
    assert.match(pfSrc, /canonicalizeOrderSubmissionPayload\(/);

    // 7. Live Pay-First idempotency replay & conflict check (omitted modifiers vs [], diff qty -> 409)
    await db.transaction((tx) => setMenuItemAvailabilityOperation(tx, {
      tenantId: TENANT_A, outletId: OUTLET_A, menuItemId: ITEM_PLAIN, isAvailable: true, actorPrincipal: managerA,
    }));
    const pf1 = await db.transaction((tx) => submitPayFirstOrderOperation(tx, {
      tenantId: TENANT_A, outletId: OUTLET_A, contextId: CONTEXT_A, idempotencyKey: 'sp21-pf-idem-parity',
      items: [{ itemId: ITEM_PLAIN, quantity: 1, notes: '  ' }],
    }));
    const pf2 = await db.transaction((tx) => submitPayFirstOrderOperation(tx, {
      tenantId: TENANT_A, outletId: OUTLET_A, contextId: CONTEXT_A, idempotencyKey: 'sp21-pf-idem-parity',
      items: [{ itemId: ITEM_PLAIN.toUpperCase(), quantity: 1, notes: null, modifiers: [] }],
    }));
    assert.equal(pf1.orderId, pf2.orderId);
    await assert.rejects(
      () => db.transaction((tx) => submitPayFirstOrderOperation(tx, {
        tenantId: TENANT_A, outletId: OUTLET_A, contextId: CONTEXT_A, idempotencyKey: 'sp21-pf-idem-parity',
        items: [{ itemId: ITEM_PLAIN, quantity: 2 }],
      })),
      (err) => err?.code === 'idempotency_conflict' && err?.statusCode === 409,
    );
  });

  test('10. BigInt overflow guard (422) & partial/extra/mismatched ledger reconciliation (409)', async () => {
    // BigInt overflow: 2 lines of (1,000,000 paise * 20 qty * 99 items = 1,980,000,000 each) => 3,960,000,000 > INT32_MAX
    const ovItemId = 'a0500000-0000-4000-8000-000000000088';
    let grpOv;
    let optOv;
    await db.transaction(async (tx) => {
      await tx.execute(sql`
        INSERT INTO menu_items (id, tenant_id, category_id, name, description, master_price_paise, is_active)
        VALUES (${ovItemId}::uuid, ${TENANT_A}::uuid, ${CAT_A}::uuid, 'Gold Platter', 'Overflow test', 0, true)
      `);
      grpOv = await createModifierGroupOperation(tx, {
        tenantId: TENANT_A, name: 'Luxury Add-on', selectionMode: 'SINGLE', minSelections: 1, maxSelections: 1, displayOrder: 1, actorPrincipal: managerA,
      });
      optOv = await createModifierOptionOperation(tx, {
        tenantId: TENANT_A, groupId: grpOv.id, name: 'Gold Leaf', pricePaise: 1_000_000, maxQuantityPerItem: 20, displayOrder: 1, actorPrincipal: managerA,
      });
      await assignModifierGroupToItemOperation(tx, {
        tenantId: TENANT_A, menuItemId: ovItemId, modifierGroupId: grpOv.id, displayOrder: 0, actorPrincipal: managerA,
      });
    });

    await assert.rejects(
      () => db.transaction((tx) => submitCustomerOrder(tx, {
        tenantId: TENANT_A, outletId: OUTLET_A, contextId: CONTEXT_A, idempotencyKey: 'sp21-overflow-test',
        items: [
          { itemId: ovItemId, quantity: 99, modifiers: [{ modifierGroupId: grpOv.id, options: [{ optionId: optOv.id, quantity: 20 }] }] },
          { itemId: ovItemId, quantity: 99, modifiers: [{ modifierGroupId: grpOv.id, options: [{ optionId: optOv.id, quantity: 20 }] }] },
        ],
      })),
      (err) => err?.code === 'monetary_overflow' && err?.statusCode === 422,
    );

    // Partial ledger (snapshot has 2 entries, existing ledger has 1)
    const partialOrderId = crypto.randomUUID();
    const partialLineId = crypto.randomUUID();
    const twoSnap = [
      {
        modifierGroupId: grpToppings.id, modifierOptionId: optPaneer.id,
        groupNameSnapshot: 'Add-ons', optionNameSnapshot: 'Paneer Cubes',
        pricePaiseSnapshot: 6000, selectedQuantity: 1, lineTotalPaiseSnapshot: 6000,
        groupDisplayOrder: 0, optionDisplayOrder: 0,
      },
      {
        modifierGroupId: grpToppings.id, modifierOptionId: optOlives.id,
        groupNameSnapshot: 'Add-ons', optionNameSnapshot: 'Olives',
        pricePaiseSnapshot: 2000, selectedQuantity: 1, lineTotalPaiseSnapshot: 2000,
        groupDisplayOrder: 0, optionDisplayOrder: 1,
      },
    ];
    await db.transaction(async (tx) => {
      await tx.execute(sql`
        INSERT INTO orders (id, tenant_id, outlet_id, context_id, status, subtotal_paise, tax_paise, total_paise, tracking_token)
        VALUES (${partialOrderId}::uuid, ${TENANT_A}::uuid, ${OUTLET_A}::uuid, ${CONTEXT_A}::uuid, 'AwaitingStaffAcceptance', 38000, 0, 38000, 'trk-partial-sp21')
      `);
      await tx.execute(sql`
        INSERT INTO order_lines (id, tenant_id, order_id, menu_item_id, snapshot_item_name, snapshot_base_price_paise, quantity, modifier_subtotal_paise, line_subtotal_paise, tax_paise, modifier_selection_snapshot)
        VALUES (${partialLineId}::uuid, ${TENANT_A}::uuid, ${partialOrderId}::uuid, ${ITEM_PIZZA}::uuid, 'Margherita', 30000, 1, 8000, 38000, 0, ${JSON.stringify(twoSnap)}::jsonb)
      `);
      await tx.execute(sql`
        INSERT INTO order_line_modifiers (id, tenant_id, order_line_id, modifier_group_id, modifier_option_id, group_name_snapshot, option_name_snapshot, price_paise_snapshot, selected_quantity, line_total_paise_snapshot, group_display_order, option_display_order)
        VALUES (${crypto.randomUUID()}::uuid, ${TENANT_A}::uuid, ${partialLineId}::uuid, ${grpToppings.id}::uuid, ${optPaneer.id}::uuid, 'Add-ons', 'Paneer Cubes', 6000, 1, 6000, 0, 0)
      `);
    });
    await assert.rejects(
      () => db.transaction((tx) => materializeAndVerifyOrderLineModifiers(tx, { tenantId: TENANT_A, orderId: partialOrderId })),
      (err) => err?.code === 'modifier_ledger_integrity_mismatch' && err?.statusCode === 409,
    );

    // Mismatched ledger row (wrong price_paise_snapshot)
    const mismatchOrderId = crypto.randomUUID();
    const mismatchLineId = crypto.randomUUID();
    const oneSnap = [twoSnap[0]];
    await db.transaction(async (tx) => {
      await tx.execute(sql`
        INSERT INTO orders (id, tenant_id, outlet_id, context_id, status, subtotal_paise, tax_paise, total_paise, tracking_token)
        VALUES (${mismatchOrderId}::uuid, ${TENANT_A}::uuid, ${OUTLET_A}::uuid, ${CONTEXT_A}::uuid, 'AwaitingStaffAcceptance', 36000, 0, 36000, 'trk-mismatch-sp21')
      `);
      await tx.execute(sql`
        INSERT INTO order_lines (id, tenant_id, order_id, menu_item_id, snapshot_item_name, snapshot_base_price_paise, quantity, modifier_subtotal_paise, line_subtotal_paise, tax_paise, modifier_selection_snapshot)
        VALUES (${mismatchLineId}::uuid, ${TENANT_A}::uuid, ${mismatchOrderId}::uuid, ${ITEM_PIZZA}::uuid, 'Margherita', 30000, 1, 6000, 36000, 0, ${JSON.stringify(oneSnap)}::jsonb)
      `);
      await tx.execute(sql`
        INSERT INTO order_line_modifiers (id, tenant_id, order_line_id, modifier_group_id, modifier_option_id, group_name_snapshot, option_name_snapshot, price_paise_snapshot, selected_quantity, line_total_paise_snapshot, group_display_order, option_display_order)
        VALUES (${crypto.randomUUID()}::uuid, ${TENANT_A}::uuid, ${mismatchLineId}::uuid, ${grpToppings.id}::uuid, ${optPaneer.id}::uuid, 'Add-ons', 'Paneer Cubes', 9999, 1, 9999, 0, 0)
      `);
    });
    await assert.rejects(
      () => db.transaction((tx) => materializeAndVerifyOrderLineModifiers(tx, { tenantId: TENANT_A, orderId: mismatchOrderId })),
      (err) => err?.code === 'modifier_ledger_integrity_mismatch' && err?.statusCode === 409,
    );

    // Extra unexpected ledger row (snapshot empty, ledger has 1 row)
    const extraOrderId = crypto.randomUUID();
    const extraLineId = crypto.randomUUID();
    await db.transaction(async (tx) => {
      await tx.execute(sql`
        INSERT INTO orders (id, tenant_id, outlet_id, context_id, status, subtotal_paise, tax_paise, total_paise, tracking_token)
        VALUES (${extraOrderId}::uuid, ${TENANT_A}::uuid, ${OUTLET_A}::uuid, ${CONTEXT_A}::uuid, 'AwaitingStaffAcceptance', 30000, 0, 30000, 'trk-extra-sp21')
      `);
      await tx.execute(sql`
        INSERT INTO order_lines (id, tenant_id, order_id, menu_item_id, snapshot_item_name, snapshot_base_price_paise, quantity, modifier_subtotal_paise, line_subtotal_paise, tax_paise, modifier_selection_snapshot)
        VALUES (${extraLineId}::uuid, ${TENANT_A}::uuid, ${extraOrderId}::uuid, ${ITEM_PIZZA}::uuid, 'Margherita', 30000, 1, 0, 30000, 0, '[]'::jsonb)
      `);
      await tx.execute(sql`
        INSERT INTO order_line_modifiers (id, tenant_id, order_line_id, modifier_group_id, modifier_option_id, group_name_snapshot, option_name_snapshot, price_paise_snapshot, selected_quantity, line_total_paise_snapshot, group_display_order, option_display_order)
        VALUES (${crypto.randomUUID()}::uuid, ${TENANT_A}::uuid, ${extraLineId}::uuid, ${grpToppings.id}::uuid, ${optOlives.id}::uuid, 'Add-ons', 'Olives', 2000, 1, 2000, 0, 1)
      `);
    });
    await assert.rejects(
      () => db.transaction((tx) => materializeAndVerifyOrderLineModifiers(tx, { tenantId: TENANT_A, orderId: extraOrderId })),
      (err) => err?.code === 'modifier_ledger_integrity_mismatch' && err?.statusCode === 409,
    );
  });

  test('11. Release-time Rank 5 -> Rank 6a -> Rank 6b lock sequence, group deactivation survival & asso_app_user privilege check', async () => {
    const grpDeactItem = 'a0500000-0000-4000-8000-000000000077';
    let grpDeact;
    let optDeact;
    let orderDeactId;
    await db.transaction(async (tx) => {
      await tx.execute(sql`
        INSERT INTO menu_items (id, tenant_id, category_id, name, description, master_price_paise, is_active)
        VALUES (${grpDeactItem}::uuid, ${TENANT_A}::uuid, ${CAT_A}::uuid, 'Special Thali', 'Group deact test', 25000, true)
      `);
      grpDeact = await createModifierGroupOperation(tx, {
        tenantId: TENANT_A, name: 'Seasonal Side', selectionMode: 'SINGLE', minSelections: 1, maxSelections: 1, displayOrder: 1, actorPrincipal: managerA,
      });
      optDeact = await createModifierOptionOperation(tx, {
        tenantId: TENANT_A, groupId: grpDeact.id, name: 'Aamras', pricePaise: 5000, maxQuantityPerItem: 2, displayOrder: 1, actorPrincipal: managerA,
      });
      await assignModifierGroupToItemOperation(tx, {
        tenantId: TENANT_A, menuItemId: grpDeactItem, modifierGroupId: grpDeact.id, displayOrder: 0, actorPrincipal: managerA,
      });
    });

    // Place Standard order BEFORE soft-deactivating the entire group + hiking price
    const placed = await db.transaction((tx) => submitCustomerOrder(tx, {
      tenantId: TENANT_A, outletId: OUTLET_A, contextId: CONTEXT_A, idempotencyKey: 'sp21-grp-deact-order',
      items: [{
        itemId: grpDeactItem, quantity: 1,
        modifiers: [{ modifierGroupId: grpDeact.id, options: [{ optionId: optDeact.id, quantity: 2 }] }],
      }],
    }));
    orderDeactId = placed.id;
    assert.equal(placed.totalPaise, 35000);

    // Soft-deactivate the entire modifier group & raise live option price 5000 -> 12000
    await db.transaction(async (tx) => {
      await updateModifierOptionOperation(tx, {
        tenantId: TENANT_A, groupId: grpDeact.id, optionId: optDeact.id, pricePaise: 12000, actorPrincipal: managerA,
      });
      await updateModifierGroupOperation(tx, {
        tenantId: TENANT_A, groupId: grpDeact.id, isActive: false, actorPrincipal: managerA,
      });
    });

    // Trace SQL emitted by acceptStaffOrderAtomic (Rank 1-4 -> Rank 5 -> Rank 6a -> Rank 6b -> ledger INSERT -> KDS)
    const dialect = new PgDialect();
    const trace = [];
    await db.transaction(async (tx) => {
      const spyTx = {
        execute: (q) => {
          try {
            trace.push(dialect.sqlToQuery(q).sql);
          } catch {
            trace.push(String(q));
          }
          return tx.execute(q);
        },
      };
      const accepted = await acceptStaffOrderAtomic(spyTx, managerA, orderDeactId);
      assert.equal(accepted.order.status, 'Released');
    });

    const idxOrderUpd = trace.findIndex((s) => s.includes('UPDATE "orders"') && s.includes('Released'));
    const idxRank5 = trace.findIndex((s) => s.includes('FROM "order_lines"') && s.includes('ORDER BY "id" ASC'));
    const idxRank6a = trace.findIndex((s) => s.includes('locked_rank6a_groups') && s.includes('FOR KEY SHARE'));
    const idxRank6b = trace.findIndex((s) => s.includes('locked_rank6b_options') && s.includes('FOR KEY SHARE'));
    const idxLedgerIns = trace.findIndex((s) => s.includes('INSERT INTO "order_line_modifiers"'));
    const idxKds = trace.findIndex((s) => s.includes('INSERT INTO kitchen_tickets'));

    assert.ok(
      idxOrderUpd >= 0 && idxRank5 > idxOrderUpd && idxRank6a > idxRank5 && idxRank6b > idxRank6a && idxLedgerIns > idxRank6b && idxKds > idxLedgerIns,
      `Release lock order violation: ord=${idxOrderUpd}, r5=${idxRank5}, r6a=${idxRank6a}, r6b=${idxRank6b}, ins=${idxLedgerIns}, kds=${idxKds}`,
    );
    assert.match(trace[idxRank5], /ORDER BY "id" ASC/);
    assert.doesNotMatch(trace[idxRank5], /FOR (UPDATE|SHARE)/, 'order_lines must NOT emit FOR UPDATE/FOR SHARE (SELECT/INSERT-only for asso_app_user)');
    assert.match(trace[idxRank6a], /ORDER BY "id" ASC/);
    assert.match(trace[idxRank6b], /ORDER BY "id" ASC/);

    // Verify frozen price (5000, NOT 12000) materialized despite group deactivation
    const ledRes = await pg.query(`
      SELECT olm.price_paise_snapshot, olm.selected_quantity, olm.line_total_paise_snapshot
      FROM order_line_modifiers olm
      JOIN order_lines ol ON ol.id = olm.order_line_id
      WHERE ol.order_id = '${orderDeactId}'
    `);
    assert.equal(ledRes.rows.length, 1);
    assert.equal(Number(ledRes.rows[0].price_paise_snapshot), 5000);
    assert.equal(Number(ledRes.rows[0].selected_quantity), 2);
    assert.equal(Number(ledRes.rows[0].line_total_paise_snapshot), 10000);

    // Verify materializeAndVerifyOrderLineModifiers succeeds cleanly under least-privilege asso_app_user
    // (proves Rank 5 FOR SHARE avoids 42501 permission denied on SELECT/INSERT-only order_lines)
    const appOrderId = crypto.randomUUID();
    const appLineId = crypto.randomUUID();
    const appSnap = [{
      modifierGroupId: grpDeact.id, modifierOptionId: optDeact.id,
      groupNameSnapshot: 'Seasonal Side', optionNameSnapshot: 'Aamras',
      pricePaiseSnapshot: 5000, selectedQuantity: 1, lineTotalPaiseSnapshot: 5000,
      groupDisplayOrder: 0, optionDisplayOrder: 0,
    }];
    await db.transaction(async (tx) => {
      await tx.execute(sql`
        INSERT INTO orders (id, tenant_id, outlet_id, context_id, status, subtotal_paise, tax_paise, total_paise, tracking_token)
        VALUES (${appOrderId}::uuid, ${TENANT_A}::uuid, ${OUTLET_A}::uuid, ${CONTEXT_A}::uuid, 'AwaitingStaffAcceptance', 30000, 0, 30000, 'trk-appuser-sp21')
      `);
      await tx.execute(sql`
        INSERT INTO order_lines (id, tenant_id, order_id, menu_item_id, snapshot_item_name, snapshot_base_price_paise, quantity, modifier_subtotal_paise, line_subtotal_paise, tax_paise, modifier_selection_snapshot)
        VALUES (${appLineId}::uuid, ${TENANT_A}::uuid, ${appOrderId}::uuid, ${grpDeactItem}::uuid, 'Special Thali', 25000, 1, 5000, 30000, 0, ${JSON.stringify(appSnap)}::jsonb)
      `);
    });
    const appRes = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${TENANT_A}, true)`);
      await tx.execute(sql`SET LOCAL ROLE asso_app_user`);
      return materializeAndVerifyOrderLineModifiers(tx, { tenantId: TENANT_A, orderId: appOrderId });
    });
    assert.equal(appRes.ledgerRowsInserted, 1);
    assert.equal(appRes.ledgerRowsVerified, 1);
  });

  test('12. Pay-First releasePayFirstOrderAtomic under asso_app_user SQL trace verifies orders FOR UPDATE -> Rank 5 plain SELECT -> Rank 6a -> Rank 6b -> ledger -> KDS', async () => {
    const pfTraceItem = 'a0500000-0000-4000-8000-000000000066';
    let grpPf;
    let optPf;
    let pfTraceOrderId;
    await db.transaction(async (tx) => {
      await tx.execute(sql`
        INSERT INTO menu_items (id, tenant_id, category_id, name, description, master_price_paise, is_active)
        VALUES (${pfTraceItem}::uuid, ${TENANT_A}::uuid, ${CAT_A}::uuid, 'PF Trace Dish', 'Pay-First release trace', 20000, true)
      `);
      grpPf = await createModifierGroupOperation(tx, {
        tenantId: TENANT_A, name: 'PF Trace Group', selectionMode: 'SINGLE', minSelections: 1, maxSelections: 1, displayOrder: 1, actorPrincipal: managerA,
      });
      optPf = await createModifierOptionOperation(tx, {
        tenantId: TENANT_A, groupId: grpPf.id, name: 'PF Trace Option', pricePaise: 3000, maxQuantityPerItem: 2, displayOrder: 1, actorPrincipal: managerA,
      });
      await assignModifierGroupToItemOperation(tx, {
        tenantId: TENANT_A, menuItemId: pfTraceItem, modifierGroupId: grpPf.id, displayOrder: 0, actorPrincipal: managerA,
      });
    });

    const placedPf = await db.transaction((tx) => submitPayFirstOrderOperation(tx, {
      tenantId: TENANT_A, outletId: OUTLET_A, contextId: CONTEXT_A, idempotencyKey: 'sp21-pf-trace-order',
      items: [{
        itemId: pfTraceItem, quantity: 1,
        modifiers: [{ modifierGroupId: grpPf.id, options: [{ optionId: optPf.id, quantity: 2 }] }],
      }],
    }));
    pfTraceOrderId = placedPf.orderId;
    assert.equal(placedPf.totalPaise, 26000);

    // Hike live option price & deactivate after placement to verify frozen snapshot preservation on release
    await db.transaction((tx) => updateModifierOptionOperation(tx, {
      tenantId: TENANT_A, groupId: grpPf.id, optionId: optPf.id, pricePaise: 9900, isActive: false, actorPrincipal: managerA,
    }));

    const dialect = new PgDialect();
    const pfTrace = [];
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${TENANT_A}, true)`);
      await tx.execute(sql`SET LOCAL ROLE asso_app_user`);
      const roleRes = await tx.execute(sql`SELECT current_user AS r`);
      assert.equal((roleRes.rows || roleRes)[0].r, 'asso_app_user');

      const spyTx = {
        execute: (q) => {
          try {
            pfTrace.push(dialect.sqlToQuery(q).sql);
          } catch {
            pfTrace.push(String(q));
          }
          return tx.execute(q);
        },
      };
      const released = await releasePayFirstOrderAtomic(spyTx, {
        tenantId: TENANT_A,
        outletId: OUTLET_A,
        orderId: pfTraceOrderId,
        totalPaise: 26000,
        providerReference: 'UTR-PF-TRACE-001',
      });
      assert.equal(released.status, 'Released');
    });

    const idxOrderLock = pfTrace.findIndex((s) => s.includes('FROM "orders"') && s.includes('FOR UPDATE'));
    const idxOrderUpd = pfTrace.findIndex((s) => s.includes('UPDATE "orders"') && s.includes('Released'));
    const idxRank5 = pfTrace.findIndex((s) => s.includes('FROM "order_lines"') && s.includes('ORDER BY "id" ASC'));
    const idxRank6a = pfTrace.findIndex((s) => s.includes('locked_rank6a_groups') && s.includes('FOR KEY SHARE'));
    const idxRank6b = pfTrace.findIndex((s) => s.includes('locked_rank6b_options') && s.includes('FOR KEY SHARE'));
    const idxLedgerIns = pfTrace.findIndex((s) => s.includes('INSERT INTO "order_line_modifiers"'));
    const idxKds = pfTrace.findIndex((s) => s.includes('INSERT INTO kitchen_tickets'));

    assert.ok(
      idxOrderLock >= 0 && idxOrderUpd > idxOrderLock && idxRank5 > idxOrderUpd && idxRank6a > idxRank5 && idxRank6b > idxRank6a && idxLedgerIns > idxRank6b && idxKds > idxLedgerIns,
      `Pay-First release lock order violation: lock=${idxOrderLock}, upd=${idxOrderUpd}, r5=${idxRank5}, r6a=${idxRank6a}, r6b=${idxRank6b}, ins=${idxLedgerIns}, kds=${idxKds}`,
    );
    assert.doesNotMatch(pfTrace[idxRank5], /FOR (UPDATE|SHARE)/, 'Rank 5 order_lines SELECT must not emit row lock clause');
    assert.match(pfTrace[idxRank6a], /ORDER BY "id" ASC/);
    assert.match(pfTrace[idxRank6b], /ORDER BY "id" ASC/);

    const ledRes = await pg.query(`
      SELECT olm.price_paise_snapshot, olm.selected_quantity, olm.line_total_paise_snapshot
      FROM order_line_modifiers olm
      JOIN order_lines ol ON ol.id = olm.order_line_id
      WHERE ol.order_id = '${pfTraceOrderId}'
    `);
    assert.equal(ledRes.rows.length, 1);
    assert.equal(Number(ledRes.rows[0].price_paise_snapshot), 3000);
    assert.equal(Number(ledRes.rows[0].selected_quantity), 2);
    assert.equal(Number(ledRes.rows[0].line_total_paise_snapshot), 6000);
  });
});
