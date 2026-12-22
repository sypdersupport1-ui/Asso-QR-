import {
  pgTable,
  uuid,
  text,
  integer,
  timestamp,
  boolean,
  unique,
  foreignKey,
  primaryKey,
  index,
  check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { tenants, outlets } from './tenants';

/**
 * Menu Categories table (SP-01B Confirmed: Shared business-level master catalog)
 */
export const menuCategories = pgTable(
  'menu_categories',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    displayOrder: integer('display_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique('uq_menu_categories_tenant_id').on(table.tenantId, table.id)],
);

/**
 * Menu Items table (Decision A Confirmed: Base price displayed; integer paise arithmetic)
 */
export const menuItems = pgTable(
  'menu_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    categoryId: uuid('category_id').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    masterPricePaise: integer('master_price_paise').notNull(), // Base price in integer paise (INR * 100)
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_menu_items_tenant_id').on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.categoryId],
      foreignColumns: [menuCategories.tenantId, menuCategories.id],
    }).onDelete('restrict'),
  ],
);

/**
 * Menu Item Outlet Overrides table (SP-01B: Outlets independently toggle availability and optionally override base price)
 */
export const menuItemOutletOverrides = pgTable(
  'menu_item_outlet_overrides',
  {
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    menuItemId: uuid('menu_item_id').notNull(),
    isAvailable: boolean('is_available').notNull().default(true),
    overridePricePaise: integer('override_price_paise'), // Optional outlet base price override in integer paise
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.outletId, table.menuItemId] }),
    foreignKey({
      columns: [table.tenantId, table.outletId],
      foreignColumns: [outlets.tenantId, outlets.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tenantId, table.menuItemId],
      foreignColumns: [menuItems.tenantId, menuItems.id],
    }).onDelete('cascade'),
  ],
);

/**
 * Modifier Groups table (WS-MOD-01 SP-21, L4 locks)
 * Reusable tenant-owned master groups; identical rules across all assigned items.
 * Hard deletion is blocked by DB triggers (SQLSTATE 55000); use is_active = false.
 */
export const modifierGroups = pgTable(
  'modifier_groups',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    description: text('description'),
    selectionMode: text('selection_mode').notNull(), // 'SINGLE' | 'MULTIPLE'
    minSelections: integer('min_selections').notNull().default(0),
    maxSelections: integer('max_selections').notNull().default(1),
    isRequired: boolean('is_required').notNull().default(false),
    displayOrder: integer('display_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_modifier_groups_tenant_id').on(table.tenantId, table.id),
    index('idx_modifier_groups_tenant_active_order').on(
      table.tenantId,
      table.isActive,
      table.displayOrder,
    ),
    check('chk_modifier_groups_selection_mode', sql`${table.selectionMode} IN ('SINGLE', 'MULTIPLE')`),
    check('chk_modifier_groups_min_non_negative', sql`${table.minSelections} >= 0`),
    check('chk_modifier_groups_max_positive', sql`${table.maxSelections} >= 1`),
    check('chk_modifier_groups_bounds_order', sql`${table.minSelections} <= ${table.maxSelections}`),
    check(
      'chk_modifier_groups_single_max',
      sql`(${table.selectionMode} = 'SINGLE' AND ${table.maxSelections} = 1) OR (${table.selectionMode} = 'MULTIPLE')`,
    ),
    check(
      'chk_modifier_groups_required_coherence',
      sql`${table.isRequired} = (${table.minSelections} >= 1)`,
    ),
  ],
);

/**
 * Modifier Options table (WS-MOD-01 SP-21, L5 locks)
 * Tenant-wide master add-on pricing (DEC-MOD-CEIL-01: qty <= 20; DEC-MOD-CEIL-02: price <= 1,000,000 paise).
 * Hard deletion is blocked by DB triggers (SQLSTATE 55000); use is_active = false.
 */
export const modifierOptions = pgTable(
  'modifier_options',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    modifierGroupId: uuid('modifier_group_id').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    pricePaise: integer('price_paise').notNull().default(0),
    maxQuantityPerItem: integer('max_quantity_per_item').notNull().default(1),
    displayOrder: integer('display_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_modifier_options_tenant_id').on(table.tenantId, table.id),
    unique('uq_modifier_options_tenant_group_id').on(
      table.tenantId,
      table.modifierGroupId,
      table.id,
    ),
    foreignKey({
      columns: [table.tenantId, table.modifierGroupId],
      foreignColumns: [modifierGroups.tenantId, modifierGroups.id],
    }).onDelete('restrict'),
    index('idx_modifier_options_tenant_group_active_order').on(
      table.tenantId,
      table.modifierGroupId,
      table.isActive,
      table.displayOrder,
    ),
    check(
      'chk_modifier_options_price_bounds',
      sql`${table.pricePaise} >= 0 AND ${table.pricePaise} <= 1000000`,
    ),
    check(
      'chk_modifier_options_max_qty_bounds',
      sql`${table.maxQuantityPerItem} >= 1 AND ${table.maxQuantityPerItem} <= 20`,
    ),
  ],
);

/**
 * Menu Item Modifier Groups M:N Assignment table (WS-MOD-01 SP-21, L3 locks)
 * No item-level selection rule overrides allowed.
 */
export const menuItemModifierGroups = pgTable(
  'menu_item_modifier_groups',
  {
    tenantId: uuid('tenant_id').notNull(),
    menuItemId: uuid('menu_item_id').notNull(),
    modifierGroupId: uuid('modifier_group_id').notNull(),
    displayOrder: integer('display_order').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: 'menu_item_modifier_groups_pk',
      columns: [table.tenantId, table.menuItemId, table.modifierGroupId],
    }),
    foreignKey({
      columns: [table.tenantId, table.menuItemId],
      foreignColumns: [menuItems.tenantId, menuItems.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.modifierGroupId],
      foreignColumns: [modifierGroups.tenantId, modifierGroups.id],
    }).onDelete('restrict'),
    index('idx_menu_item_modifier_groups_item_order').on(
      table.tenantId,
      table.menuItemId,
      table.displayOrder,
    ),
  ],
);
