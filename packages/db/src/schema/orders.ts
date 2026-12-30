import {
  pgTable,
  uuid,
  text,
  integer,
  boolean,
  date,
  timestamp,
  jsonb,
  unique,
  foreignKey,
  primaryKey,
  uniqueIndex,
  index,
  check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { outlets } from './tenants';
import { serviceContexts, cinemaScreens } from './contexts';
import { tableSessions } from './sessions';
import { bills } from './bills';
import { staffUsers } from './staff';
import { menuItems, modifierGroups, modifierOptions } from './menu';

/**
 * Outlet Order Counters table
 * Scoped by (tenant_id, outlet_id, business_date) to allocate daily sequential numbers (#001, #002, ...)
 * atomically under staff acceptance (Decision B, SP-04A, Development Business-Date Fallback).
 */
export const outletOrderCounters = pgTable(
  'outlet_order_counters',
  {
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    businessDate: date('business_date').notNull(), // Local calendar date in outlet configured IANA timezone
    lastOrderNumber: integer('last_order_number').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.outletId, table.businessDate] }),
    foreignKey({
      columns: [table.tenantId, table.outletId],
      foreignColumns: [outlets.tenantId, outlets.id],
    }).onDelete('cascade'),
  ],
);

/**
 * Orders table (Canonical lifecycle, release-assigned numbering, atomic session/bill binding)
 */
export const orders = pgTable(
  'orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    contextId: uuid('context_id').notNull(),
    sessionId: uuid('session_id'), // NULL while pending dine-in QR; bound atomically upon staff acceptance
    billId: uuid('bill_id'), // Strictly NULL while AwaitingStaffAcceptance; bound atomically at Released
    guestSessionId: uuid('guest_session_id'),
    screenId: uuid('screen_id'),
    screenLabel: text('screen_label'),
    seatNumber: text('seat_number'),
    fulfillmentMode: text('fulfillment_mode'),
    orderType: text('order_type').notNull().default('DineIn'), // 'DineIn', 'Counter', 'Takeaway'
    status: text('status').notNull().default('AwaitingStaffAcceptance'), // Canonical persisted status
    businessDate: date('business_date'), // NULL while pending; assigned local calendar date upon release
    dailyOrderNumber: integer('daily_order_number'), // NULL while pending; sequential number (#001) allocated upon release
    subtotalPaise: integer('subtotal_paise').notNull(), // Sum of lines in integer paise
    taxPaise: integer('tax_paise').notNull().default(0), // 0 in initial dev slice with tax disabled
    totalPaise: integer('total_paise').notNull(), // Final payable total in integer paise
    customerNotes: text('customer_notes'),
    trackingToken: text('tracking_token').notNull().unique(), // Scoped token for guest tracking view
    acceptedByStaffId: uuid('accepted_by_staff_id'),
    // Q-020 & Q-021 Phase 2E.4B Pay-First fields
    expiresAt: timestamp('expires_at', { withTimezone: true })
      .notNull()
      .default(sql`now() + INTERVAL '15 minutes'`),
    holdUntil: timestamp('hold_until', { withTimezone: true }),
    holdExtensionCount: integer('hold_extension_count').notNull().default(0),
    needsManagerResolution: boolean('needs_manager_resolution').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    releasedAt: timestamp('released_at', { withTimezone: true }), // Canonical lifecycle release marker
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    deliveredByStaffId: uuid('delivered_by_staff_id'),
    assignedDeliveryStaffId: uuid('assigned_delivery_staff_id'),
    deliveryAssignmentAcceptedAt: timestamp('delivery_assignment_accepted_at', { withTimezone: true }),
    terminalAt: timestamp('terminal_at', { withTimezone: true }),
  },
  (table) => [
    unique('uq_orders_tenant_id').on(table.tenantId, table.id),
    unique('uq_orders_tenant_outlet_id').on(table.tenantId, table.outletId, table.id),
    // Partial unique index preventing duplicate human-readable numbers for the same outlet & business date
    uniqueIndex('idx_orders_daily_number_unique')
      .on(table.tenantId, table.outletId, table.businessDate, table.dailyOrderNumber)
      .where(sql`daily_order_number IS NOT NULL`),
    // Partial index for POS Manager Resolution Inbox
    index('idx_orders_manager_resolution')
      .on(table.tenantId, table.outletId, table.createdAt)
      .where(sql`needs_manager_resolution = TRUE`),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.contextId],
      foreignColumns: [serviceContexts.tenantId, serviceContexts.outletId, serviceContexts.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.screenId],
      foreignColumns: [cinemaScreens.tenantId, cinemaScreens.outletId, cinemaScreens.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.sessionId],
      foreignColumns: [tableSessions.tenantId, tableSessions.outletId, tableSessions.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.billId],
      foreignColumns: [bills.tenantId, bills.outletId, bills.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.acceptedByStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.deliveredByStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.assignedDeliveryStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict'),
    index('idx_orders_assigned_delivery_staff')
      .on(table.tenantId, table.outletId, table.assignedDeliveryStaffId)
      .where(sql`assigned_delivery_staff_id IS NOT NULL`),
    index('idx_orders_delivery_assignment_pending')
      .on(table.tenantId, table.outletId, table.assignedDeliveryStaffId)
      .where(sql`assigned_delivery_staff_id IS NOT NULL AND delivery_assignment_accepted_at IS NULL`),
    check(
      'chk_orders_status_valid',
      sql`status IN ('AwaitingStaffAcceptance', 'AwaitingPayment', 'Released', 'Completed', 'Rejected', 'Expired', 'Cancelled')`,
    ),
    check(
      'chk_orders_release_numbering_coherence',
      sql`(
        status IN ('AwaitingStaffAcceptance', 'AwaitingPayment', 'Rejected', 'Expired')
        AND released_at IS NULL
        AND business_date IS NULL
        AND daily_order_number IS NULL
      )
      OR
      (
        status IN ('Released', 'Completed')
        AND released_at IS NOT NULL
        AND business_date IS NOT NULL
        AND daily_order_number IS NOT NULL
      )
      OR
      (
        status = 'Cancelled'
        AND (
          (released_at IS NULL AND business_date IS NULL AND daily_order_number IS NULL)
          OR
          (released_at IS NOT NULL AND business_date IS NOT NULL AND daily_order_number IS NOT NULL)
        )
      )`,
    ),
    check(
      'chk_orders_bill_binding_coherence',
      sql`(status IN ('AwaitingStaffAcceptance', 'AwaitingPayment') AND bill_id IS NULL)
      OR
      (status IN ('Released', 'Completed') AND bill_id IS NOT NULL)
      OR
      (status IN ('Rejected', 'Expired', 'Cancelled'))`,
    ),
  ],
);

/**
 * Order Lines table (Immutable snapshot captured at order placement time)
 */
export const orderLines = pgTable(
  'order_lines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    orderId: uuid('order_id').notNull(),
    menuItemId: uuid('menu_item_id').notNull(),
    snapshotItemName: text('snapshot_item_name').notNull(), // Immutably snapshotted at placement
    snapshotBasePricePaise: integer('snapshot_base_price_paise').notNull(), // Immutably snapshotted at placement
    quantity: integer('quantity').notNull(),
    lineSubtotalPaise: integer('line_subtotal_paise').notNull(), // (quantity * snapshotBasePricePaise) + modifierSubtotalPaise
    modifierSubtotalPaise: integer('modifier_subtotal_paise').notNull().default(0),
    modifierSelectionSnapshot: jsonb('modifier_selection_snapshot').notNull().default(sql`'[]'::jsonb`),
    taxPaise: integer('tax_paise').notNull().default(0), // 0 in initial dev slice with tax disabled
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Synced with existing SQL constraint created by Migration 0024:23 (do NOT recreate in 0030)
    unique('uq_order_lines_tenant_id').on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.orderId],
      foreignColumns: [orders.tenantId, orders.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tenantId, table.menuItemId],
      foreignColumns: [menuItems.tenantId, menuItems.id],
    }).onDelete('restrict'),
    check('chk_order_lines_quantity_positive', sql`quantity > 0`),
    check('chk_order_lines_mod_subtotal_bounds', sql`${table.modifierSubtotalPaise} >= 0`),
    check(
      'chk_order_lines_mod_snapshot_array',
      sql`jsonb_typeof(${table.modifierSelectionSnapshot}) = 'array'`,
    ),
  ],
);

/**
 * Order Line Modifiers table (WS-MOD-01 SP-21, append-only release-time ledger)
 * Protected by SQLSTATE 55000 trigger and SELECT/INSERT-only runtime grants.
 */
export const orderLineModifiers = pgTable(
  'order_line_modifiers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    orderLineId: uuid('order_line_id').notNull(),
    modifierGroupId: uuid('modifier_group_id').notNull(),
    modifierOptionId: uuid('modifier_option_id').notNull(),
    groupNameSnapshot: text('group_name_snapshot').notNull(),
    optionNameSnapshot: text('option_name_snapshot').notNull(),
    pricePaiseSnapshot: integer('price_paise_snapshot').notNull(),
    selectedQuantity: integer('selected_quantity').notNull().default(1),
    lineTotalPaiseSnapshot: integer('line_total_paise_snapshot').notNull(),
    groupDisplayOrder: integer('group_display_order').notNull().default(0),
    optionDisplayOrder: integer('option_display_order').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_order_line_modifiers_line_option').on(
      table.tenantId,
      table.orderLineId,
      table.modifierOptionId,
    ),
    foreignKey({
      columns: [table.tenantId, table.orderLineId],
      foreignColumns: [orderLines.tenantId, orderLines.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.modifierGroupId],
      foreignColumns: [modifierGroups.tenantId, modifierGroups.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.modifierGroupId, table.modifierOptionId],
      foreignColumns: [
        modifierOptions.tenantId,
        modifierOptions.modifierGroupId,
        modifierOptions.id,
      ],
    }).onDelete('restrict'),
    index('idx_order_line_modifiers_tenant_line').on(table.tenantId, table.orderLineId),
    check(
      'chk_order_line_modifiers_price_bounds',
      sql`${table.pricePaiseSnapshot} >= 0 AND ${table.pricePaiseSnapshot} <= 1000000`,
    ),
    check(
      'chk_order_line_modifiers_qty_bounds',
      sql`${table.selectedQuantity} >= 1 AND ${table.selectedQuantity} <= 20`,
    ),
    check('chk_order_line_modifiers_total_bounds', sql`${table.lineTotalPaiseSnapshot} >= 0`),
  ],
);

/**
 * Order Events table (Append-only, tenant-isolated order-level audit ledger)
 * Canonical audit store for order and Cinema SeatDelivery lifecycle events.
 */
export const orderEvents = pgTable(
  'order_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    orderId: uuid('order_id').notNull(),
    actorStaffId: uuid('actor_staff_id').notNull(),
    eventType: text('event_type').notNull(),
    recipientStaffId: uuid('recipient_staff_id'),
    notes: text('notes'),
    payload: jsonb('payload').notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.tenantId, table.outletId, table.orderId],
      foreignColumns: [orders.tenantId, orders.outletId, orders.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId],
      foreignColumns: [outlets.tenantId, outlets.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.actorStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.recipientStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict'),
    index('idx_order_events_tenant_order_created').on(
      table.tenantId,
      table.orderId,
      table.createdAt,
    ),
    index('idx_order_events_tenant_outlet_created').on(
      table.tenantId,
      table.outletId,
      table.createdAt,
    ),
    check('chk_order_events_event_type_non_empty', sql`length(btrim(${table.eventType})) > 0`),
    check('chk_order_events_payload_object', sql`jsonb_typeof(${table.payload}) = 'object'`),
  ],
);
