import {
  pgTable,
  uuid,
  text,
  integer,
  bigint,
  date,
  timestamp,
  boolean,
  jsonb,
  unique,
  foreignKey,
  check,
  primaryKey,
  index,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { outlets } from './tenants';
import { staffUsers } from './staff';
import { menuItems, menuCategories } from './menu';
import { orders, orderLines } from './orders';

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * Phase 2F — Kitchen Display System (KDS), Station Routing & Fulfillment Schema
 * Authority: PO-DIR-2F-IMPLEMENTATION-01
 * ─────────────────────────────────────────────────────────────────────────────
 */

/**
 * Table 1: kitchen_stations
 * Defines physical or logical preparation areas within an outlet (Grill, Bar, Expediter, etc.)
 */
export const kitchenStations = pgTable(
  'kitchen_stations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    stationCode: text('station_code').notNull(), // 'GRILL', 'BAR', 'PANTRY', 'EXPEDITER'
    stationName: text('station_name').notNull(),
    stationType: text('station_type').notNull().default('PREPARATION'), // 'PREPARATION' | 'EXPEDITER'
    displayOrder: integer('display_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_kitchen_stations_outlet_code').on(table.tenantId, table.outletId, table.stationCode),
    unique('uq_kitchen_stations_tenant_outlet_id').on(table.tenantId, table.outletId, table.id),
    foreignKey({
      columns: [table.tenantId, table.outletId],
      foreignColumns: [outlets.tenantId, outlets.id],
    }).onDelete('restrict'),
    check('chk_kitchen_stations_type', sql`station_type IN ('PREPARATION', 'EXPEDITER')`),
  ],
);

/**
 * Table 2: menu_item_station_routes
 * Item-level routing override (SP-20.1 Option A - Priority 1)
 */
export const menuItemStationRoutes = pgTable(
  'menu_item_station_routes',
  {
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    menuItemId: uuid('menu_item_id').notNull(),
    stationId: uuid('station_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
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
    foreignKey({
      columns: [table.tenantId, table.outletId, table.stationId],
      foreignColumns: [kitchenStations.tenantId, kitchenStations.outletId, kitchenStations.id],
    }).onDelete('restrict'),
  ],
);

/**
 * Table 3: menu_category_station_routes
 * Category-level fallback routing (SP-20.1 Option A - Priority 2)
 */
export const menuCategoryStationRoutes = pgTable(
  'menu_category_station_routes',
  {
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    categoryId: uuid('category_id').notNull(),
    stationId: uuid('station_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.outletId, table.categoryId] }),
    foreignKey({
      columns: [table.tenantId, table.outletId],
      foreignColumns: [outlets.tenantId, outlets.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tenantId, table.categoryId],
      foreignColumns: [menuCategories.tenantId, menuCategories.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.stationId],
      foreignColumns: [kitchenStations.tenantId, kitchenStations.outletId, kitchenStations.id],
    }).onDelete('restrict'),
  ],
);

/**
 * Table 4: kitchen_tickets (Rank 7 Locks)
 * Generated atomically upon order release. Exactly one ticket per distinct station assigned to the order's items.
 */
export const kitchenTickets = pgTable(
  'kitchen_tickets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    orderId: uuid('order_id').notNull(),
    stationId: uuid('station_id').notNull(),
    ticketSequence: integer('ticket_sequence').notNull(),
    businessDate: date('business_date').notNull(),
    status: text('status').notNull().default('New'), // 'New', 'Preparing', 'Ready', 'HandedOver', 'Cancelled'
    prepStartedAt: timestamp('prep_started_at', { withTimezone: true }),
    readyAt: timestamp('ready_at', { withTimezone: true }),
    handedOverAt: timestamp('handed_over_at', { withTimezone: true }),
    terminalAt: timestamp('terminal_at', { withTimezone: true }),
    lastActorStaffId: uuid('last_actor_staff_id'),
    isRush: boolean('is_rush').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_kitchen_tickets_order_station').on(
      table.tenantId,
      table.outletId,
      table.orderId,
      table.stationId,
    ),
    unique('uq_kitchen_tickets_tenant_id').on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.orderId],
      foreignColumns: [orders.tenantId, orders.outletId, orders.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.stationId],
      foreignColumns: [kitchenStations.tenantId, kitchenStations.outletId, kitchenStations.id],
    }).onDelete('restrict'),
    check(
      'chk_kitchen_tickets_status',
      sql`status IN ('New', 'Preparing', 'Ready', 'HandedOver', 'Cancelled')`,
    ),
    index('idx_kitchen_tickets_outlet_status').on(table.tenantId, table.outletId, table.status),
    index('idx_kitchen_tickets_station_status').on(
      table.tenantId,
      table.outletId,
      table.stationId,
      table.status,
    ),
  ],
);

/**
 * Table 5: kitchen_ticket_items (Rank 8 Locks)
 * Line items bound to a specific station ticket with commercial quantity conservation.
 * Enforces Q_ordered = Q_handed_over + Q_cancelled + Q_awaiting_fulfillment
 */
export const kitchenTicketItems = pgTable(
  'kitchen_ticket_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    ticketId: uuid('ticket_id').notNull(),
    orderLineId: uuid('order_line_id').notNull(),
    itemName: text('item_name').notNull(),
    notes: text('notes'),
    modifiersSnapshot: jsonb('modifiers_snapshot').notNull().default(sql`'[]'::jsonb`),
    status: text('status').notNull().default('New'), // 'New', 'Preparing', 'Ready', 'HandedOver', 'Cancelled'
    orderedQuantity: integer('ordered_quantity').notNull(),
    preparedQuantity: integer('prepared_quantity').notNull().default(0),
    handedOverQuantity: integer('handed_over_quantity').notNull().default(0),
    cancelledQuantity: integer('cancelled_quantity').notNull().default(0),
    awaitingFulfillmentQuantity: integer('awaiting_fulfillment_quantity').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_kitchen_ticket_items_line').on(table.tenantId, table.ticketId, table.orderLineId),
    unique('uq_kitchen_ticket_items_tenant_id').on(table.tenantId, table.id),
    foreignKey({
      columns: [table.ticketId],
      foreignColumns: [kitchenTickets.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tenantId, table.orderLineId],
      foreignColumns: [orderLines.tenantId, orderLines.id],
    }).onDelete('restrict'),
    check(
      'chk_ticket_items_status',
      sql`status IN ('New', 'Preparing', 'Ready', 'HandedOver', 'Cancelled')`,
    ),
    check('chk_ticket_items_ordered_qty_positive', sql`ordered_quantity > 0`),
    check(
      'chk_ticket_items_quantities_non_negative',
      sql`prepared_quantity >= 0 AND handed_over_quantity >= 0 AND cancelled_quantity >= 0 AND awaiting_fulfillment_quantity >= 0`,
    ),
    check(
      'chk_ticket_items_prepared_bound',
      sql`prepared_quantity <= awaiting_fulfillment_quantity`,
    ),
    check(
      'chk_ticket_items_quantity_conservation',
      sql`ordered_quantity = (handed_over_quantity + cancelled_quantity + awaiting_fulfillment_quantity)`,
    ),
    check(
      'chk_kitchen_ticket_items_mod_snapshot_array',
      sql`jsonb_typeof(${table.modifiersSnapshot}) = 'array'`,
    ),
  ],
);

/**
 * Table 6: kitchen_station_event_cursors (Rank 9 Locks)
 * Transactional per-station cursor for strictly contiguous, commit-ordered SSE sequences.
 */
export const kitchenStationEventCursors = pgTable(
  'kitchen_station_event_cursors',
  {
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    stationId: uuid('station_id').notNull(),
    lastSequence: bigint('last_sequence', { mode: 'number' }).notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.outletId, table.stationId] }),
    foreignKey({
      columns: [table.tenantId, table.outletId],
      foreignColumns: [outlets.tenantId, outlets.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.stationId],
      foreignColumns: [kitchenStations.tenantId, kitchenStations.outletId, kitchenStations.id],
    }).onDelete('restrict'),
  ],
);

/**
 * Table 7: kitchen_ticket_events
 * Append-only immutable event stream ledger guarded by SQLSTATE 55000 trigger.
 */
export const kitchenTicketEvents = pgTable(
  'kitchen_ticket_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    stationId: uuid('station_id').notNull(),
    ticketId: uuid('ticket_id').notNull(),
    stationSequence: bigint('station_sequence', { mode: 'number' }).notNull(),
    eventType: text('event_type').notNull(), // 'TICKET_CREATED', 'STATUS_CHANGED', 'ITEM_CANCELLED', 'RUSH_TOGGLED', 'RECALL'
    fromStatus: text('from_status').notNull(),
    toStatus: text('to_status').notNull(),
    actorStaffId: uuid('actor_staff_id').notNull(),
    notes: text('notes'),
    payload: jsonb('payload'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  },
  (table) => [
    unique('uq_ticket_events_station_seq').on(
      table.tenantId,
      table.outletId,
      table.stationId,
      table.stationSequence,
    ),
    foreignKey({
      columns: [table.ticketId],
      foreignColumns: [kitchenTickets.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.stationId],
      foreignColumns: [kitchenStations.tenantId, kitchenStations.outletId, kitchenStations.id],
    }).onDelete('restrict'),
    index('idx_kitchen_ticket_events_station_stream').on(
      table.tenantId,
      table.outletId,
      table.stationId,
      table.stationSequence,
    ),
  ],
);

/**
 * Table 8: kitchen_waste_records
 * Append-only physical kitchen food shrinkage ledger guarded by SQLSTATE 55000 trigger.
 * Decoupled from commercial billing.
 */
export const kitchenWasteRecords = pgTable(
  'kitchen_waste_records',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    orderId: uuid('order_id').notNull(),
    ticketId: uuid('ticket_id').notNull(),
    orderLineId: uuid('order_line_id').notNull(),
    ticketItemId: uuid('ticket_item_id'),
    wastedQuantity: integer('wasted_quantity').notNull(),
    wasteStage: text('waste_stage').notNull(), // 'PREPARING' | 'READY'
    wasteReasonCode: text('waste_reason_code').notNull(), // 'CUSTOMER_CANCELLED', 'SPOILED', 'MISTAKE', 'ALLERGY_ALERT', 'DROPPED_FLOOR'
    reportedByStaffId: uuid('reported_by_staff_id').notNull(),
    approvedByStaffId: uuid('approved_by_staff_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_waste_quantity_positive', sql`wasted_quantity > 0`),
    check('chk_waste_stage_valid', sql`waste_stage IN ('PREPARING', 'READY')`),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.orderId],
      foreignColumns: [orders.tenantId, orders.outletId, orders.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.ticketId],
      foreignColumns: [kitchenTickets.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.orderLineId],
      foreignColumns: [orderLines.tenantId, orderLines.id],
    }).onDelete('restrict'),
    index('idx_kitchen_waste_records_order').on(table.tenantId, table.outletId, table.orderId),
  ],
);

/**
 * Table 9: kds_device_tokens
 * Registered KDS tablet/display pairing tokens (SP-20.4 Option C)
 */
export const kdsDeviceTokens = pgTable(
  'kds_device_tokens',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    stationId: uuid('station_id'), // Nullable for expediter or all-station displays
    deviceName: text('device_name').notNull(),
    deviceTokenHash: text('device_token_hash').notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_kds_device_token_hash').on(table.deviceTokenHash),
    foreignKey({
      columns: [table.tenantId, table.outletId],
      foreignColumns: [outlets.tenantId, outlets.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.stationId],
      foreignColumns: [kitchenStations.tenantId, kitchenStations.outletId, kitchenStations.id],
    }).onDelete('set null'),
    index('idx_kds_device_tokens_station').on(table.tenantId, table.outletId, table.stationId),
  ],
);

/**
 * Table 10: staff_operator_credentials
 * Fast operator switching PIN credentials with Argon2id hash (SP-20.4 Option C)
 */
export const staffOperatorCredentials = pgTable(
  'staff_operator_credentials',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    staffUserId: uuid('staff_user_id').notNull(),
    pinHash: text('pin_hash').notNull(),
    pinSalt: text('pin_salt').notNull(),
    failedAttempts: integer('failed_attempts').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_staff_operator_credentials_user').on(table.tenantId, table.staffUserId),
    foreignKey({
      columns: [table.tenantId, table.staffUserId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('cascade'),
  ],
);

