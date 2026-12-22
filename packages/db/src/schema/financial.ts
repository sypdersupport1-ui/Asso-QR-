import {
  pgTable,
  uuid,
  text,
  integer,
  timestamp,
  unique,
  foreignKey,
  check,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { tenants, outlets } from './tenants';
import { staffUsers } from './staff';
import { bills } from './bills';
import { orders } from './orders';
import { approvalRequests } from './approvals';

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * Phase 2E.1 — Core Financial Ledgers & Resolution Schema
 * ─────────────────────────────────────────────────────────────────────────────
 * Invariants:
 * 1. Append-only ledger immutability: payments, payment_void_events, refund_records,
 *    bill_adjustments, and external_receipt_resolution_events never permit UPDATE or DELETE.
 * 2. All amounts in integer paise (INR x 100); no floating point.
 * 3. Payment status is derived dynamically in memory (T vs N), never stored on bills or payments.
 * 4. Option 4A: A payment with completed refunds cannot be voided; a voided payment cannot receive refunds.
 * 5. Option 3B: Aggregate external receipt refunds cannot exceed the original receipt amount.
 * 6. Policy A.1: External receipt partial refunds (Path A) and replacement orders (Path B) are mutually exclusive.
 * 7. Alternative 1A: Multi-event allocation ledger for external receipt resolutions.
 * ─────────────────────────────────────────────────────────────────────────────
 */

/**
 * Table 1: payments (Append-Only Financial Tender Records)
 */
export const payments = pgTable(
  'payments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    billId: uuid('bill_id').notNull(),
    paymentMethod: text('payment_method').notNull(), // 'Cash', 'Card', 'UPI'
    amountPaise: integer('amount_paise').notNull(),
    referenceId: text('reference_id'), // EDC slip, UPI UTR (NULL for cash)
    drawerId: text('drawer_id').notNull().default('DRAWER-01'), // PO-DIR-2E.5-CASH-DRAWER-MODEL-01
    recordedByStaffId: uuid('recorded_by_staff_id').notNull(),
    verifiedByStaffId: uuid('verified_by_staff_id'),
    idempotencyKey: text('idempotency_key').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_payments_tenant_outlet_id').on(table.tenantId, table.outletId, table.id),
    unique('uq_payments_tenant_outlet_idempotency').on(
      table.tenantId,
      table.outletId,
      table.idempotencyKey,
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
      columns: [table.tenantId, table.outletId, table.billId],
      foreignColumns: [bills.tenantId, bills.outletId, bills.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.recordedByStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.verifiedByStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict'),
    check('chk_payments_payment_method', sql`payment_method IN ('Cash', 'Card', 'UPI', 'ExternalReceipt')`),
    check('chk_payments_amount_paise_positive', sql`amount_paise > 0`),
  ],
);

/**
 * Table 2: payment_void_events (Append-Only Void Event Ledger)
 */
export const paymentVoidEvents = pgTable(
  'payment_void_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    paymentId: uuid('payment_id').notNull(),
    billId: uuid('bill_id').notNull(),
    voidReason: text('void_reason').notNull(),
    voidedByStaffId: uuid('voided_by_staff_id').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    voidedAt: timestamp('voided_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_payment_void_events_payment').on(table.tenantId, table.outletId, table.paymentId),
    unique('uq_payment_void_events_idempotency').on(
      table.tenantId,
      table.outletId,
      table.idempotencyKey,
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
      columns: [table.tenantId, table.outletId, table.paymentId],
      foreignColumns: [payments.tenantId, payments.outletId, payments.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.billId],
      foreignColumns: [bills.tenantId, bills.outletId, bills.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.voidedByStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict'),
    check(
      'chk_payment_void_events_reason_non_empty',
      sql`length(btrim(void_reason)) > 0`,
    ),
  ],
);

/**
 * Table 3: external_money_receipts (Unallocated Customer Money Receipts)
 */
export const externalMoneyReceipts = pgTable(
  'external_money_receipts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    paymentMethod: text('payment_method').notNull(), // 'Cash', 'Card', 'UPI'
    amountPaise: integer('amount_paise').notNull(),
    referenceId: text('reference_id'),
    reportedByStaffId: uuid('reported_by_staff_id').notNull(),
    status: text('status').notNull().default('Unresolved'), // 'Unresolved', 'Resolved'
    resolutionKind: text('resolution_kind'), // 'Refunded', 'OrderReplacement'
    resolvedByStaffId: uuid('resolved_by_staff_id'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    notes: text('notes'),
    reconciledAt: timestamp('reconciled_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_external_money_receipts_tenant_outlet_id').on(
      table.tenantId,
      table.outletId,
      table.id,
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
      columns: [table.tenantId, table.reportedByStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.resolvedByStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict'),
    check('chk_ext_receipts_method', sql`payment_method IN ('Cash', 'Card', 'UPI')`),
    check('chk_ext_receipts_amount_positive', sql`amount_paise > 0`),
    check('chk_ext_receipts_status', sql`status IN ('Unresolved', 'Resolved')`),
    check(
      'chk_ext_receipts_resolution_kind',
      sql`resolution_kind IS NULL OR resolution_kind IN ('Refunded', 'OrderReplacement')`,
    ),
    check(
      'chk_ext_receipts_coherence',
      sql`(status = 'Unresolved' AND resolution_kind IS NULL AND resolved_at IS NULL AND resolved_by_staff_id IS NULL)
          OR
          (status = 'Resolved' AND resolution_kind IS NOT NULL AND resolved_at IS NOT NULL AND resolved_by_staff_id IS NOT NULL)`,
    ),
  ],
);

/**
 * Table 4: refund_records (Append-Only Customer Refund Ledger)
 */
export const refundRecords = pgTable(
  'refund_records',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    billId: uuid('bill_id'), // NOT NULL for bill payment refund; NULL for external receipt refund
    paymentId: uuid('payment_id'), // NOT NULL for bill payment refund; NULL for external receipt refund
    externalReceiptId: uuid('external_receipt_id'), // NOT NULL for external receipt refund; NULL for bill payment refund
    amountPaise: integer('amount_paise').notNull(),
    reason: text('reason').notNull(),
    authorizedByStaffId: uuid('authorized_by_staff_id').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_refund_records_tenant_outlet_id').on(table.tenantId, table.outletId, table.id),
    unique('uq_refund_records_idempotency').on(
      table.tenantId,
      table.outletId,
      table.idempotencyKey,
    ),
    check(
      'chk_refund_records_source_integrity',
      sql`(payment_id IS NOT NULL AND external_receipt_id IS NULL AND bill_id IS NOT NULL)
          OR
          (payment_id IS NULL AND external_receipt_id IS NOT NULL AND bill_id IS NULL)`,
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
      columns: [table.tenantId, table.outletId, table.billId],
      foreignColumns: [bills.tenantId, bills.outletId, bills.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.paymentId],
      foreignColumns: [payments.tenantId, payments.outletId, payments.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.externalReceiptId],
      foreignColumns: [
        externalMoneyReceipts.tenantId,
        externalMoneyReceipts.outletId,
        externalMoneyReceipts.id,
      ],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.authorizedByStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict'),
    check('chk_refund_records_amount_paise_positive', sql`amount_paise > 0`),
    check(
      'chk_refund_records_reason_non_empty',
      sql`length(btrim(reason)) > 0`,
    ),
  ],
);

/**
 * Table 5: bill_adjustments (Append-Only Bill Adjustment Ledger)
 */
export const billAdjustments = pgTable(
  'bill_adjustments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    billId: uuid('bill_id').notNull(),
    adjustmentType: text('adjustment_type').notNull(), // 'SystemRoundOff', 'DiscretionaryDiscount', 'GoodwillCorrection'
    amountPaise: integer('amount_paise').notNull(), // Signed integer paise: negative reduces T, positive increases T
    reason: text('reason'),
    authorizedByStaffId: uuid('authorized_by_staff_id'),
    approvalRequestId: uuid('approval_request_id'),
    targetOrderLineId: uuid('target_order_line_id'), // Q-091 Option B typed unserved line reference
    unservedQuantity: integer('unserved_quantity'), // Q-091 Option B unserved quantity (positive integer)
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_bill_adjustments_tenant_outlet_id').on(table.tenantId, table.outletId, table.id),
    unique('uq_bill_adjustments_idempotency').on(
      table.tenantId,
      table.outletId,
      table.idempotencyKey,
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
      columns: [table.tenantId, table.outletId, table.billId],
      foreignColumns: [bills.tenantId, bills.outletId, bills.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.authorizedByStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.approvalRequestId],
      foreignColumns: [approvalRequests.tenantId, approvalRequests.id],
    }).onDelete('restrict'),
    check(
      'chk_bill_adjustments_type',
      sql`adjustment_type IN ('SystemRoundOff', 'DiscretionaryDiscount', 'GoodwillCorrection')`,
    ),
    check('chk_bill_adjustments_amount_non_zero', sql`amount_paise != 0`),
    check(
      'chk_bill_adjustments_auth_coherence',
      sql`(adjustment_type = 'SystemRoundOff' AND authorized_by_staff_id IS NULL AND (reason IS NULL OR reason = ''))
          OR
          (adjustment_type IN ('DiscretionaryDiscount', 'GoodwillCorrection') AND authorized_by_staff_id IS NOT NULL AND reason IS NOT NULL AND length(btrim(reason)) > 0)`,
    ),
  ],
);

/**
 * Table 6: external_receipt_resolution_events (Alternative 1A Multi-Event Allocation Ledger)
 */
export const externalReceiptResolutionEvents = pgTable(
  'external_receipt_resolution_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    externalReceiptId: uuid('external_receipt_id').notNull(),
    resolutionKind: text('resolution_kind').notNull(), // 'Refunded', 'OrderReplacement'
    refundRecordId: uuid('refund_record_id'),
    replacementOrderId: uuid('replacement_order_id'),
    resolvedByStaffId: uuid('resolved_by_staff_id').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_ext_res_refund').on(table.tenantId, table.outletId, table.refundRecordId),
    unique('uq_ext_res_replacement').on(
      table.tenantId,
      table.outletId,
      table.replacementOrderId,
    ),
    unique('uq_ext_res_idempotency').on(
      table.tenantId,
      table.outletId,
      table.idempotencyKey,
    ),
    uniqueIndex('uq_ext_receipt_replacement_order')
      .on(table.tenantId, table.outletId, table.externalReceiptId)
      .where(sql`resolution_kind = 'OrderReplacement'`),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId],
      foreignColumns: [outlets.tenantId, outlets.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.externalReceiptId],
      foreignColumns: [
        externalMoneyReceipts.tenantId,
        externalMoneyReceipts.outletId,
        externalMoneyReceipts.id,
      ],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.refundRecordId],
      foreignColumns: [refundRecords.tenantId, refundRecords.outletId, refundRecords.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.replacementOrderId],
      foreignColumns: [orders.tenantId, orders.outletId, orders.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.resolvedByStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict'),
    check(
      'chk_ext_res_kind',
      sql`resolution_kind IN ('Refunded', 'OrderReplacement')`,
    ),
    check(
      'chk_ext_res_target_populated',
      sql`(refund_record_id IS NOT NULL AND replacement_order_id IS NULL)
          OR
          (refund_record_id IS NULL AND replacement_order_id IS NOT NULL)`,
    ),
    check(
      'chk_ext_res_kind_match',
      sql`(resolution_kind = 'Refunded' AND refund_record_id IS NOT NULL AND replacement_order_id IS NULL)
          OR
          (resolution_kind = 'OrderReplacement' AND replacement_order_id IS NOT NULL AND refund_record_id IS NULL)`,
    ),
  ],
);

// ── Inferred Types ──────────────────────────────────────────────────────────

export type Payment = typeof payments.$inferSelect;
export type NewPayment = typeof payments.$inferInsert;

export type PaymentVoidEvent = typeof paymentVoidEvents.$inferSelect;
export type NewPaymentVoidEvent = typeof paymentVoidEvents.$inferInsert;

export type ExternalMoneyReceipt = typeof externalMoneyReceipts.$inferSelect;
export type NewExternalMoneyReceipt = typeof externalMoneyReceipts.$inferInsert;

export type RefundRecord = typeof refundRecords.$inferSelect;
export type NewRefundRecord = typeof refundRecords.$inferInsert;

export type BillAdjustment = typeof billAdjustments.$inferSelect;
export type NewBillAdjustment = typeof billAdjustments.$inferInsert;

export type ExternalReceiptResolutionEvent =
  typeof externalReceiptResolutionEvents.$inferSelect;
export type NewExternalReceiptResolutionEvent =
  typeof externalReceiptResolutionEvents.$inferInsert;

/**
 * Table 7: payment_reference_registry (Q-023 Option 3 Scope-Bounded Reference Registry)
 */
export const paymentReferenceRegistry = pgTable(
  'payment_reference_registry',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    paymentMethod: text('payment_method').notNull(), // 'Card', 'UPI'
    normalizedReference: text('normalized_reference').notNull(),
    firstBillId: uuid('first_bill_id').notNull(),
    currentPaymentId: uuid('current_payment_id'),
    status: text('status').notNull().default('Active'), // 'Active', 'VoidedReleased'
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_payment_reference_registry').on(
      table.tenantId,
      table.outletId,
      table.paymentMethod,
      table.normalizedReference,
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
      columns: [table.tenantId, table.outletId, table.firstBillId],
      foreignColumns: [bills.tenantId, bills.outletId, bills.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.currentPaymentId],
      foreignColumns: [payments.tenantId, payments.outletId, payments.id],
    }).onDelete('restrict'),
    check('chk_pay_ref_reg_method', sql`payment_method IN ('Card', 'UPI')`),
    check('chk_pay_ref_reg_status', sql`status IN ('Active', 'VoidedReleased')`),
  ],
);

export type PaymentReferenceRegistry = typeof paymentReferenceRegistry.$inferSelect;
export type NewPaymentReferenceRegistry = typeof paymentReferenceRegistry.$inferInsert;

/**
 * Table 8: external_receipt_reversals (Phase 2E.4A-2 Decision C3 Route 1 Allocation Reversals Ledger)
 */
export const externalReceiptReversals = pgTable(
  'external_receipt_reversals',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    originalReceiptId: uuid('original_receipt_id').notNull(),
    replacementOrderId: uuid('replacement_order_id').notNull(),
    billId: uuid('bill_id').notNull(),
    paymentId: uuid('payment_id').notNull(),
    reinstatedReceiptId: uuid('reinstated_receipt_id').notNull(),
    amountPaise: integer('amount_paise').notNull(),
    resolutionRoute: text('resolution_route').notNull().default('RestoreUnallocatedBalance'),
    reversedByStaffId: uuid('reversed_by_staff_id').notNull(),
    customerPreference: text('customer_preference').notNull(),
    reason: text('reason').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_external_receipt_reversals_tenant_outlet_id').on(
      table.tenantId,
      table.outletId,
      table.id,
    ),
    unique('uq_external_receipt_reversals_idempotency').on(
      table.tenantId,
      table.outletId,
      table.idempotencyKey,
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
      columns: [table.tenantId, table.outletId, table.originalReceiptId],
      foreignColumns: [
        externalMoneyReceipts.tenantId,
        externalMoneyReceipts.outletId,
        externalMoneyReceipts.id,
      ],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.reinstatedReceiptId],
      foreignColumns: [
        externalMoneyReceipts.tenantId,
        externalMoneyReceipts.outletId,
        externalMoneyReceipts.id,
      ],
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
      columns: [table.tenantId, table.outletId, table.replacementOrderId],
      foreignColumns: [orders.tenantId, orders.outletId, orders.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.reversedByStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict'),
    check('chk_ext_receipt_reversals_amount_positive', sql`amount_paise > 0`),
    check(
      'chk_ext_receipt_reversals_route',
      sql`resolution_route IN ('RestoreUnallocatedBalance', 'OriginalChannelRefund')`,
    ),
    check(
      'chk_ext_receipt_reversals_reason_non_empty',
      sql`length(btrim(reason)) > 0`,
    ),
    check(
      'chk_ext_receipt_reversals_pref_non_empty',
      sql`length(btrim(customer_preference)) > 0`,
    ),
  ],
);

export type ExternalReceiptReversal = typeof externalReceiptReversals.$inferSelect;
export type NewExternalReceiptReversal = typeof externalReceiptReversals.$inferInsert;



