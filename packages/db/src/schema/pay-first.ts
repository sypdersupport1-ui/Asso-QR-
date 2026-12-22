import {
  pgTable,
  uuid,
  text,
  integer,
  timestamp,
  unique,
  foreignKey,
  check,
  index,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { tenants, outlets } from './tenants';
import { orders } from './orders';
import { staffUsers } from './staff';
import { externalMoneyReceipts, payments } from './financial';
import { bills } from './bills';

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * Phase 2E.4B — Pay-First Order Holds, Payment Intents & Webhook Recovery Schema
 * ─────────────────────────────────────────────────────────────────────────────
 * Invariants:
 * 1. Q-020 Option 1: Strict automated 3-minute payment hold on backend intent creation.
 * 2. Q-020 Option 1: Database time authoritative: clock_timestamp() >= COALESCE(hold_until, expires_at).
 * 3. Q-020: Exactly one 3-minute extension permitted upon verified provider processing heartbeat.
 * 4. Q-020: Absolute cumulative cap of 10 minutes beyond baseline order expiry (max 25m from creation).
 * 5. Q-021: Manager resolution triggered if 0 < N < T at expiry boundary.
 * 6. Q-090: Table sessions and bills created only upon exact confirmed payment N = T.
 * 7. Append-only ledgers: order_hold_events and order_payment_captures never permit UPDATE or DELETE.
 * 8. Pre-bill refunds: tracked in order_payment_refunds with terminal immutable state.
 * 9. Capture routing: order_capture_external_receipt_allocations ensures single routing per capture.
 * ─────────────────────────────────────────────────────────────────────────────
 */

/**
 * Table 1: payment_intents (Customer-Facing Pay-First Payment Intents & UPI QR)
 */
export const paymentIntents = pgTable(
  'payment_intents',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    orderId: uuid('order_id').notNull(),
    provider: text('provider').notNull(), // 'mock_upi', 'razorpay', 'upi_qr'
    providerIntentId: text('provider_intent_id').notNull(),
    paymentMethod: text('payment_method').notNull().default('UPI'), // 'UPI', 'Card'
    amountPaise: integer('amount_paise').notNull(), // Payable liability T requested
    amountReceivedPaise: integer('amount_received_paise').notNull().default(0), // Captured amount N
    currency: text('currency').notNull().default('INR'),
    status: text('status').notNull().default('Created'), // 'Created', 'Processing', 'RequiresAction', 'Succeeded', 'PartiallyFunded', 'Failed', 'Cancelled', 'Expired'
    qrData: text('qr_data'), // Formatted UPI URI string e.g. upi://pay?...
    providerReference: text('provider_reference'), // Gateway order reference or UTR
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_payment_intents_tenant_outlet_id').on(table.tenantId, table.outletId, table.id),
    unique('uq_payment_intents_order_idempotency').on(
      table.tenantId,
      table.outletId,
      table.orderId,
      table.idempotencyKey,
    ),
    index('idx_payment_intents_order').on(table.tenantId, table.outletId, table.orderId),
    index('idx_payment_intents_provider_intent').on(
      table.tenantId,
      table.provider,
      table.providerIntentId,
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId],
      foreignColumns: [outlets.tenantId, outlets.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.orderId],
      foreignColumns: [orders.tenantId, orders.outletId, orders.id],
    }).onDelete('restrict'),
    check('chk_payment_intents_amount_positive', sql`amount_paise > 0`),
    check(
      'chk_payment_intents_amount_received_non_negative',
      sql`amount_received_paise >= 0`,
    ),
    check(
      'chk_payment_intents_status',
      sql`status IN ('Created', 'Processing', 'RequiresAction', 'Succeeded', 'PartiallyFunded', 'Failed', 'Cancelled', 'Expired')`,
    ),
  ],
);

/**
 * Table 2: order_hold_events (Append-Only Payment Hold Lifecycle Audit Ledger)
 */
export const orderHoldEvents = pgTable(
  'order_hold_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    orderId: uuid('order_id').notNull(),
    eventType: text('event_type').notNull(),
    providerIntentId: text('provider_intent_id'),
    providerReference: text('provider_reference'),
    holdUntilBefore: timestamp('hold_until_before', { withTimezone: true }),
    holdUntilAfter: timestamp('hold_until_after', { withTimezone: true }),
    extensionCountBefore: integer('extension_count_before').notNull().default(0),
    extensionCountAfter: integer('extension_count_after').notNull().default(0),
    actorType: text('actor_type').notNull(), // 'system', 'customer', 'provider', 'staff'
    actorId: uuid('actor_id'),
    payload: text('payload'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_order_hold_events_order').on(
      table.tenantId,
      table.outletId,
      table.orderId,
      table.createdAt,
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId],
      foreignColumns: [outlets.tenantId, outlets.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.orderId],
      foreignColumns: [orders.tenantId, orders.outletId, orders.id],
    }).onDelete('restrict'),
    check(
      'chk_order_hold_events_event_type',
      sql`event_type IN (
        'InitialHoldCreated',
        'IntentAssociated',
        'ProviderProcessingConfirmed',
        'HoldExtended',
        'HoldExpired',
        'ManagerResolutionEscalated',
        'LatePaymentCallbackReceived',
        'ManagerResolutionExecuted',
        'OrderReleased',
        'OrderCancelled'
      )`,
    ),
    check(
      'chk_order_hold_events_actor_type',
      sql`actor_type IN ('system', 'customer', 'provider', 'staff')`,
    ),
  ],
);

/**
 * Table 3: order_payment_captures (Append-Only Pre-Bill Payment Intake Ledger)
 */
export const orderPaymentCaptures = pgTable(
  'order_payment_captures',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    orderId: uuid('order_id').notNull(),
    paymentIntentId: uuid('payment_intent_id'),
    amountPaise: integer('amount_paise').notNull(),
    paymentMethod: text('payment_method').notNull(), // 'UPI', 'Card', 'Cash'
    provider: text('provider').notNull(),
    providerCaptureId: text('provider_capture_id').notNull(),
    providerReference: text('provider_reference'), // UTR / RRN
    idempotencyKey: text('idempotency_key').notNull(),
    capturedAt: timestamp('captured_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_order_payment_captures_tenant_outlet_id').on(
      table.tenantId,
      table.outletId,
      table.id,
    ),
    unique('uq_order_payment_captures_idempotency').on(
      table.tenantId,
      table.outletId,
      table.idempotencyKey,
    ),
    index('idx_order_payment_captures_order').on(
      table.tenantId,
      table.outletId,
      table.orderId,
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId],
      foreignColumns: [outlets.tenantId, outlets.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.orderId],
      foreignColumns: [orders.tenantId, orders.outletId, orders.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.paymentIntentId],
      foreignColumns: [paymentIntents.tenantId, paymentIntents.outletId, paymentIntents.id],
    }).onDelete('restrict'),
    check('chk_order_payment_captures_amount_positive', sql`amount_paise > 0`),
    check(
      'chk_order_payment_captures_method',
      sql`payment_method IN ('Cash', 'Card', 'UPI')`,
    ),
  ],
);

// ── Inferred Types ──────────────────────────────────────────────────────────

/**
 * Table 4: order_payment_refunds (Pre-Bill Gateway Refund Requests & Execution)
 */
export const orderPaymentRefunds = pgTable(
  'order_payment_refunds',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    orderId: uuid('order_id').notNull(),
    orderPaymentCaptureId: uuid('order_payment_capture_id'),
    paymentIntentId: uuid('payment_intent_id'),
    billId: uuid('bill_id'),
    paymentId: uuid('payment_id'),
    externalReceiptId: uuid('external_receipt_id'),
    amountPaise: integer('amount_paise').notNull(),
    currency: text('currency').notNull().default('INR'),
    provider: text('provider').notNull(),
    providerRefundId: text('provider_refund_id'),
    refundChannel: text('refund_channel'), // 'Cash', 'Card', 'UPI'
    status: text('status').notNull().default('Pending'),
    reason: text('reason').notNull(),
    authorizedByStaffId: uuid('authorized_by_staff_id').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    failedAt: timestamp('failed_at', { withTimezone: true }),
  },
  (table) => [
    unique('uq_order_payment_refunds_tenant_outlet_id').on(table.tenantId, table.outletId, table.id),
    unique('uq_order_payment_refunds_idempotency').on(
      table.tenantId,
      table.outletId,
      table.idempotencyKey,
    ),
    index('idx_order_payment_refunds_order').on(table.tenantId, table.outletId, table.orderId),
    index('idx_order_payment_refunds_status').on(table.tenantId, table.outletId, table.status),
    index('idx_order_payment_refunds_bill').on(table.tenantId, table.outletId, table.billId),
    index('idx_order_payment_refunds_payment').on(table.tenantId, table.outletId, table.paymentId),
    index('idx_order_payment_refunds_ext_receipt').on(table.tenantId, table.outletId, table.externalReceiptId),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId],
      foreignColumns: [outlets.tenantId, outlets.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.orderId],
      foreignColumns: [orders.tenantId, orders.outletId, orders.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.billId],
      foreignColumns: [bills.tenantId, bills.outletId, bills.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.paymentId],
      foreignColumns: [payments.tenantId, payments.outletId, payments.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.externalReceiptId],
      foreignColumns: [externalMoneyReceipts.tenantId, externalMoneyReceipts.outletId, externalMoneyReceipts.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.authorizedByStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict'),
    check('chk_order_payment_refunds_amount_positive', sql`amount_paise > 0`),
    check('chk_order_payment_refunds_status', sql`status IN ('Pending', 'Confirmed', 'Failed')`),
    check('chk_order_payment_refunds_channel', sql`refund_channel IS NULL OR refund_channel IN ('Cash', 'Card', 'UPI')`),
  ],
);

/**
 * Table 5: order_capture_external_receipt_allocations (Capture to External Receipt Allocation)
 */
export const orderCaptureExternalReceiptAllocations = pgTable(
  'order_capture_external_receipt_allocations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    orderId: uuid('order_id').notNull(),
    orderPaymentCaptureId: uuid('order_payment_capture_id').notNull(),
    externalReceiptId: uuid('external_receipt_id').notNull(),
    allocatedAmountPaise: integer('allocated_amount_paise').notNull(),
    routedByStaffId: uuid('routed_by_staff_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_order_capture_routing_single').on(table.tenantId, table.orderPaymentCaptureId),
    index('idx_capture_allocations_receipt').on(table.tenantId, table.externalReceiptId),
    index('idx_capture_allocations_order').on(table.tenantId, table.outletId, table.orderId),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.externalReceiptId],
      foreignColumns: [externalMoneyReceipts.tenantId, externalMoneyReceipts.outletId, externalMoneyReceipts.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.routedByStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict'),
    check('chk_order_capture_alloc_amount_positive', sql`allocated_amount_paise > 0`),
  ],
);

export type PaymentIntent = typeof paymentIntents.$inferSelect;
export type NewPaymentIntent = typeof paymentIntents.$inferInsert;

export type OrderHoldEvent = typeof orderHoldEvents.$inferSelect;
export type NewOrderHoldEvent = typeof orderHoldEvents.$inferInsert;

export type OrderPaymentCapture = typeof orderPaymentCaptures.$inferSelect;
export type NewOrderPaymentCapture = typeof orderPaymentCaptures.$inferInsert;

export type OrderPaymentRefund = typeof orderPaymentRefunds.$inferSelect;
export type NewOrderPaymentRefund = typeof orderPaymentRefunds.$inferInsert;

export type OrderCaptureExternalReceiptAllocation =
  typeof orderCaptureExternalReceiptAllocations.$inferSelect;
export type NewOrderCaptureExternalReceiptAllocation =
  typeof orderCaptureExternalReceiptAllocations.$inferInsert;

