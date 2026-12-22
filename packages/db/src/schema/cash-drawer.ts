import {
  pgTable,
  uuid,
  text,
  integer,
  date,
  timestamp,
  jsonb,
  unique,
  foreignKey,
  check,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { outlets } from './tenants';
import { staffUsers } from './staff';

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * Phase 2E.5 — Cash Drawer & Business-Day Close Schema
 * Authority: PO-DIR-2E.5-CASH-DRAWER-MODEL-01 & PO-DIR-2E.5-IMPLEMENTATION-01
 * ─────────────────────────────────────────────────────────────────────────────
 */

/**
 * Table 1: cash_drawer_shifts
 * Strict shift lifecycle: Open -> Closed / ClosedWithException
 * Invariants:
 * 1. Single active open shift per (tenant_id, outlet_id, drawer_id).
 * 2. Closure coherence: When Open, closure fields are NULL; when Closed, closure fields are NOT NULL.
 * 3. Opening float >= 0 paise.
 */
export const cashDrawerShifts = pgTable(
  'cash_drawer_shifts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    drawerId: text('drawer_id').notNull().default('DRAWER-01'),
    businessDate: date('business_date').notNull(),
    openedByStaffId: uuid('opened_by_staff_id').notNull(),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull().defaultNow(),
    openingFloatPaise: integer('opening_float_paise').notNull(),
    status: text('status').notNull().default('Open'), // 'Open', 'Closed', 'ClosedWithException'
    physicalCashPaise: integer('physical_cash_paise'),
    expectedCashPaise: integer('expected_cash_paise'),
    cashVariancePaise: integer('cash_variance_paise'),
    closedByStaffId: uuid('closed_by_staff_id'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    escalationStatus: text('escalation_status').notNull().default('None'), // 'None', 'Pending', 'Approved', 'Rejected'
    escalationReason: text('escalation_reason'),
    approverStaffId: uuid('approver_staff_id'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    approvalNotes: text('approval_notes'),
    incidentNotes: text('incident_notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_cash_drawer_shifts_tenant_outlet_id').on(table.tenantId, table.outletId, table.id),
    check('chk_cash_drawer_shifts_opening_float', sql`${table.openingFloatPaise} >= 0`),
    check('chk_cash_drawer_shifts_status', sql`${table.status} IN ('Open', 'Closed', 'ClosedWithException')`),
    check('chk_cash_drawer_shifts_escalation_status', sql`${table.escalationStatus} IN ('None', 'Pending', 'Approved', 'Rejected')`),
    foreignKey({
      columns: [table.tenantId, table.outletId],
      foreignColumns: [outlets.tenantId, outlets.id],
    }).onDelete('restrict').onUpdate('cascade'),
    foreignKey({
      columns: [table.tenantId, table.openedByStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict').onUpdate('cascade'),
    foreignKey({
      columns: [table.tenantId, table.closedByStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict').onUpdate('cascade'),
    foreignKey({
      columns: [table.tenantId, table.approverStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict').onUpdate('cascade'),
    uniqueIndex('idx_cash_drawer_shifts_single_open')
      .on(table.tenantId, table.outletId, table.drawerId)
      .where(sql`${table.status} = 'Open'`),
    index('idx_cash_drawer_shifts_outlet_date').on(table.tenantId, table.outletId, table.businessDate),
  ],
);

/**
 * Table 2: cash_drawer_movements (Append-Only Shift Movement Ledger)
 * Movement types: 'CASH_DROP', 'CASH_PAYOUT', 'CASH_ADDITION'
 * Invariants:
 * 1. Append-only ledger enforced by SQLSTATE 55000 trigger (no UPDATE or DELETE).
 * 2. Amount > 0 paise.
 */
export const cashDrawerMovements = pgTable(
  'cash_drawer_movements',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    shiftId: uuid('shift_id').notNull(),
    movementType: text('movement_type').notNull(), // 'CASH_DROP', 'CASH_PAYOUT', 'CASH_ADDITION'
    amountPaise: integer('amount_paise').notNull(),
    staffId: uuid('staff_id').notNull(),
    reason: text('reason').notNull(),
    referenceId: text('reference_id'),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('chk_cash_drawer_movements_type', sql`${table.movementType} IN ('CASH_DROP', 'CASH_PAYOUT', 'CASH_ADDITION')`),
    check('chk_cash_drawer_movements_amount', sql`${table.amountPaise} > 0`),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.shiftId],
      foreignColumns: [cashDrawerShifts.tenantId, cashDrawerShifts.outletId, cashDrawerShifts.id],
    }).onDelete('restrict').onUpdate('cascade'),
    foreignKey({
      columns: [table.tenantId, table.staffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict').onUpdate('cascade'),
    index('idx_cash_drawer_movements_shift').on(table.tenantId, table.outletId, table.shiftId),
  ],
);

/**
 * Table 3: business_day_close_records (Immutable Business-Day Close Snapshot)
 * Invariants:
 * 1. Exactly one close snapshot per (tenant_id, outlet_id, business_date).
 * 2. Append-only snapshot enforced by SQLSTATE 55000 trigger.
 * 3. Captures tender summary, cash drawer summary, carried-forward sessions & bills, exceptions.
 */
export const businessDayCloseRecords = pgTable(
  'business_day_close_records',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    businessDate: date('business_date').notNull(),
    closedByStaffId: uuid('closed_by_staff_id').notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true }).notNull().defaultNow(),
    cutoffTime: text('cutoff_time').notNull(),
    outletTimezone: text('outlet_timezone').notNull(),
    tenderSummary: jsonb('tender_summary').notNull(),
    cashDrawerSummary: jsonb('cash_drawer_summary').notNull(),
    carriedForwardSessions: jsonb('carried_forward_sessions').notNull().default(sql`'[]'::jsonb`),
    carriedForwardBills: jsonb('carried_forward_bills').notNull().default(sql`'[]'::jsonb`),
    exceptionsSummary: jsonb('exceptions_summary').notNull().default(sql`'[]'::jsonb`),
    status: text('status').notNull().default('Closed'), // 'Closed', 'ClosedWithException'
    escalationStatus: text('escalation_status').notNull().default('None'), // 'None', 'Pending', 'Approved', 'Rejected'
    approverStaffId: uuid('approver_staff_id'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    notes: text('notes'),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_business_day_close_records_date').on(table.tenantId, table.outletId, table.businessDate),
    unique('uq_business_day_close_records_idempotency').on(table.tenantId, table.outletId, table.idempotencyKey),
    check('chk_business_day_close_status', sql`${table.status} IN ('Closed', 'ClosedWithException')`),
    foreignKey({
      columns: [table.tenantId, table.outletId],
      foreignColumns: [outlets.tenantId, outlets.id],
    }).onDelete('restrict').onUpdate('cascade'),
    foreignKey({
      columns: [table.tenantId, table.closedByStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict').onUpdate('cascade'),
    foreignKey({
      columns: [table.tenantId, table.approverStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict').onUpdate('cascade'),
    index('idx_business_day_close_outlet_date').on(table.tenantId, table.outletId, table.businessDate),
  ],
);

/**
 * Table 4: financial_escalation_notifications (Durable Business Owner Alert Ledger)
 * Authority: PO-DIR-2E.5-REMAINING-IMPLEMENTATION-01 (GAP-2E.5-02)
 * Invariants:
 * 1. Persistent lifecycle: Pending -> Sent -> Delivered / Failed -> Acknowledged
 * 2. Scoped to (tenant_id, outlet_id, shift_id, alert_type) with idempotent delivery tracking.
 */
export const financialEscalationNotifications = pgTable(
  'financial_escalation_notifications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    shiftId: uuid('shift_id').notNull(),
    drawerId: text('drawer_id').notNull(),
    alertType: text('alert_type').notNull().default('BUSINESS_OWNER_HIGH_CASH_VARIANCE_ALERT'),
    severity: text('severity').notNull().default('CRITICAL'), // 'INFO', 'WARNING', 'CRITICAL'
    variancePaise: integer('variance_paise').notNull(),
    incidentNotes: text('incident_notes'),
    recipientRole: text('recipient_role').notNull().default('BusinessOwner'),
    recipientIdentity: text('recipient_identity').notNull().default('business-owner-distribution'),
    status: text('status').notNull().default('Pending'), // legacy column preserved
    deliveryStatus: text('delivery_status').notNull().default('Pending'), // 'Pending', 'Sent', 'Delivered', 'Failed', 'InAppOnly'
    acknowledgmentStatus: text('acknowledgment_status').notNull().default('Unacknowledged'), // 'Unacknowledged', 'Acknowledged'
    attemptCount: integer('attempt_count').notNull().default(0),
    lastAttemptedAt: timestamp('last_attempted_at', { withTimezone: true }),
    failureReason: text('failure_reason'),
    acknowledgedByStaffId: uuid('acknowledged_by_staff_id'),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
    resolutionNotes: text('resolution_notes'),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_fin_notif_tenant_outlet_id').on(table.tenantId, table.outletId, table.id),
    unique('uq_fin_notif_idempotency').on(table.tenantId, table.outletId, table.idempotencyKey),
    unique('uq_fin_notif_shift_alert').on(table.tenantId, table.outletId, table.shiftId, table.alertType),
    check('chk_fin_notif_severity', sql`${table.severity} IN ('INFO', 'WARNING', 'CRITICAL')`),
    check('chk_fin_notif_status', sql`${table.status} IN ('Pending', 'Sent', 'Delivered', 'Failed', 'Acknowledged')`),
    check('chk_fin_notif_delivery_status', sql`${table.deliveryStatus} IN ('Pending', 'Sent', 'Delivered', 'Failed', 'InAppOnly')`),
    check('chk_fin_notif_acknowledgment_status', sql`${table.acknowledgmentStatus} IN ('Unacknowledged', 'Acknowledged')`),
    foreignKey({
      columns: [table.tenantId, table.outletId],
      foreignColumns: [outlets.tenantId, outlets.id],
    }).onDelete('restrict').onUpdate('cascade'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.shiftId],
      foreignColumns: [cashDrawerShifts.tenantId, cashDrawerShifts.outletId, cashDrawerShifts.id],
    }).onDelete('restrict').onUpdate('cascade'),
    foreignKey({
      columns: [table.tenantId, table.acknowledgedByStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict').onUpdate('cascade'),
    index('idx_fin_notif_outlet_status').on(table.tenantId, table.outletId, table.status),
    index('idx_fin_notif_outlet_delivery_status').on(table.tenantId, table.outletId, table.deliveryStatus),
    index('idx_fin_notif_outlet_ack_status').on(table.tenantId, table.outletId, table.acknowledgmentStatus),
  ],
);

/**
 * Table 5: cash_drawer_escalation_reviews (Immutable Review Audit Ledger)
 * Authority: PO-DIR-2E.5-REMAINING-IMPLEMENTATION-01 (DEF-2E.5-01)
 * Invariants:
 * 1. Append-only ledger enforced by SQLSTATE 55000 trigger (no UPDATE or DELETE).
 * 2. Immutable audit record of manager review decisions ('Approved' or 'Rejected').
 */
export const cashDrawerEscalationReviews = pgTable(
  'cash_drawer_escalation_reviews',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    shiftId: uuid('shift_id').notNull(),
    drawerId: text('drawer_id').notNull(),
    closingStaffId: uuid('closing_staff_id').notNull(),
    cashVariancePaise: integer('cash_variance_paise').notNull(),
    decision: text('decision').notNull(), // 'Approved', 'Rejected'
    reviewerStaffId: uuid('reviewer_staff_id').notNull(),
    remarks: text('remarks').notNull(),
    notificationId: uuid('notification_id'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_drawer_reviews_tenant_outlet_id').on(table.tenantId, table.outletId, table.id),
    check('chk_drawer_review_decision', sql`${table.decision} IN ('Approved', 'Rejected')`),
    foreignKey({
      columns: [table.tenantId, table.outletId],
      foreignColumns: [outlets.tenantId, outlets.id],
    }).onDelete('restrict').onUpdate('cascade'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.shiftId],
      foreignColumns: [cashDrawerShifts.tenantId, cashDrawerShifts.outletId, cashDrawerShifts.id],
    }).onDelete('restrict').onUpdate('cascade'),
    foreignKey({
      columns: [table.tenantId, table.closingStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict').onUpdate('cascade'),
    foreignKey({
      columns: [table.tenantId, table.reviewerStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict').onUpdate('cascade'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.notificationId],
      foreignColumns: [financialEscalationNotifications.tenantId, financialEscalationNotifications.outletId, financialEscalationNotifications.id],
    }).onDelete('restrict').onUpdate('cascade'),
    index('idx_drawer_reviews_shift').on(table.tenantId, table.outletId, table.shiftId),
  ],
);


