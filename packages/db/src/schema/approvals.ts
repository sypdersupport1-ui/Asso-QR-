import {
  pgTable,
  uuid,
  text,
  timestamp,
  boolean,
  integer,
  bigint,
  unique,
  foreignKey,
  index,
  check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { tenants, outlets } from './tenants';
import { staffUsers } from './staff';
import { permissions } from './rbac';

/**
 * Approval Policies Table (SP-18 Approved: Tenant-scoped sensitive action approval policies)
 *
 * Rules:
 * - Configures whether an action type requires approval, monetary thresholds (in integer paise),
 *   required approval permission, and expiry duration (5m to 24h).
 * - Scoped to tenant or specific outlet.
 */
export const approvalPolicies = pgTable(
  'approval_policies',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    actionType: text('action_type').notNull(),
    isEnabled: boolean('is_enabled').notNull().default(true),
    thresholdAmountPaise: bigint('threshold_amount_paise', { mode: 'number' }),
    currency: text('currency').notNull().default('INR'),
    expiryMinutes: integer('expiry_minutes').notNull().default(15),
    outletId: uuid('outlet_id'),
    requiredPermission: text('required_permission')
      .notNull()
      .references(() => permissions.id, { onDelete: 'restrict' }),
    createdBy: uuid('created_by'),
    updatedBy: uuid('updated_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_approval_policies_tenant_id').on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.outletId],
      foreignColumns: [outlets.tenantId, outlets.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tenantId, table.createdBy],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('set null'),
    foreignKey({
      columns: [table.tenantId, table.updatedBy],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('set null'),
    check('chk_approval_policies_expiry', sql`expiry_minutes >= 5 AND expiry_minutes <= 1440`),
    check(
      'chk_approval_policies_threshold',
      sql`threshold_amount_paise IS NULL OR threshold_amount_paise >= 0`,
    ),
    index('idx_approval_policies_lookup').on(table.tenantId, table.actionType, table.isEnabled),
  ],
);

/**
 * Approval Requests Table (SP-18 Approved: Approval request lifecycle & snapshots)
 *
 * States: Pending | Approved | Rejected | Expired | Withdrawn
 * Execution: not_executed | executed | failed
 */
export const approvalRequests = pgTable(
  'approval_requests',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    outletId: uuid('outlet_id'),
    actionType: text('action_type').notNull(),
    initiatorStaffId: uuid('initiator_staff_id').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id').notNull(),
    amountPaise: bigint('amount_paise', { mode: 'number' }),
    currency: text('currency').notNull().default('INR'),
    status: text('status').notNull().default('Pending'),
    policySnapshot: text('policy_snapshot').notNull(),
    payloadSnapshot: text('payload_snapshot').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    finalizedAt: timestamp('finalized_at', { withTimezone: true }),
    decisionActorId: uuid('decision_actor_id'),
    decisionReason: text('decision_reason'),
    executionStatus: text('execution_status').notNull().default('not_executed'),
    executedAt: timestamp('executed_at', { withTimezone: true }),
    executionDetails: text('execution_details'),
  },
  (table) => [
    unique('uq_approval_requests_tenant_id').on(table.tenantId, table.id),
    unique('uq_approval_requests_tenant_idempotency').on(table.tenantId, table.idempotencyKey),
    foreignKey({
      columns: [table.tenantId, table.outletId],
      foreignColumns: [outlets.tenantId, outlets.id],
    }).onDelete('set null'),
    foreignKey({
      columns: [table.tenantId, table.initiatorStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.decisionActorId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('set null'),
    check(
      'chk_approval_requests_status',
      sql`status IN ('Pending', 'Approved', 'Rejected', 'Expired', 'Withdrawn')`,
    ),
    check(
      'chk_approval_requests_execution_status',
      sql`execution_status IN ('not_executed', 'executed', 'failed')`,
    ),
    check('chk_approval_requests_amount', sql`amount_paise IS NULL OR amount_paise >= 0`),
    index('idx_approval_requests_tenant_status_expires').on(
      table.tenantId,
      table.status,
      table.expiresAt,
    ),
    index('idx_approval_requests_tenant_initiator').on(table.tenantId, table.initiatorStaffId),
  ],
);

/**
 * Approval Delegations Table (SP-18 Approved: Time & scope bounded approval delegations)
 *
 * Rules:
 * - Delegator must have underlying approval authority.
 * - Delegate must already possess required approval permissions.
 * - Time-bounded (startsAt, endsAt).
 * - Immediate loss of authority upon revocation.
 */
export const approvalDelegations = pgTable(
  'approval_delegations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    delegatorStaffId: uuid('delegator_staff_id').notNull(),
    delegateStaffId: uuid('delegate_staff_id').notNull(),
    actionType: text('action_type'),
    outletId: uuid('outlet_id'),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedBy: uuid('revoked_by'),
    createdBy: uuid('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_approval_delegations_tenant_id').on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.delegatorStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tenantId, table.delegateStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tenantId, table.createdBy],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.revokedBy],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('set null'),
    foreignKey({
      columns: [table.tenantId, table.outletId],
      foreignColumns: [outlets.tenantId, outlets.id],
    }).onDelete('cascade'),
    check('chk_approval_delegations_time_range', sql`starts_at < ends_at`),
    check(
      'chk_approval_delegations_no_self_delegation',
      sql`delegator_staff_id <> delegate_staff_id`,
    ),
    index('idx_approval_delegations_lookup').on(
      table.tenantId,
      table.delegateStaffId,
      table.revokedAt,
      table.startsAt,
      table.endsAt,
    ),
  ],
);

/**
 * Approval Audit Logs Table (SP-18 Approved: Append-only approval audit trail)
 *
 * Rules:
 * - Append-only for application role: UPDATE, DELETE, TRUNCATE are revoked.
 * - Row-level trigger blocks UPDATE or DELETE.
 */
export const approvalAuditLogs = pgTable(
  'approval_audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    approvalRequestId: uuid('approval_request_id').notNull(),
    actorStaffId: uuid('actor_staff_id'),
    eventType: text('event_type').notNull(),
    previousState: text('previous_state'),
    newState: text('new_state'),
    metadata: text('metadata'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.tenantId, table.approvalRequestId],
      foreignColumns: [approvalRequests.tenantId, approvalRequests.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tenantId, table.actorStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('set null'),
    index('idx_approval_audit_logs_tenant_request').on(
      table.tenantId,
      table.approvalRequestId,
      table.createdAt,
    ),
  ],
);
