import {
  pgTable,
  uuid,
  text,
  timestamp,
  boolean,
  unique,
  foreignKey,
  primaryKey,
  index,
} from 'drizzle-orm/pg-core';
import { tenants, outlets } from './tenants';
import { staffUsers } from './staff';

/**
 * Permissions Catalog table (SP-18 Approved: Explicit permission identifiers)
 * Represents system-defined capabilities that can be granted to role templates.
 */
export const permissions = pgTable('permissions', {
  id: text('id').primaryKey(), // e.g. 'orders.create', 'orders.accept', 'pos.collect_payment'
  name: text('name').notNull(),
  description: text('description'),
  category: text('category').notNull(), // 'orders', 'pos', 'menu', 'kds', 'staff', 'roles', 'reports'
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Role Templates table (SP-18 Approved: Customizable role templates per tenant)
 *
 * Rules:
 * - Tenant-scoped; cannot be shared across tenants.
 * - System templates (Business Owner, Cashier, etc.) can be initialized per tenant.
 * - Optional roles can be disabled or hidden (isEnabled = false).
 * - A disabled role cannot authorize new actions or be assigned to new staff.
 * - Disabling a role preserves historical records.
 */
export const roleTemplates = pgTable(
  'role_templates',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    roleName: text('role_name').notNull(),
    description: text('description'),
    roleType: text('role_type').notNull().default('custom'), // 'system' | 'custom' | 'business_owner' | 'manager' | 'operational'
    isSystemTemplate: boolean('is_system_template').notNull().default(false),
    isEnabled: boolean('is_enabled').notNull().default(true),
    createdBy: uuid('created_by'),
    updatedBy: uuid('updated_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_role_templates_tenant_id').on(table.tenantId, table.id),
    unique('uq_role_templates_tenant_name').on(table.tenantId, table.roleName),
    foreignKey({
      columns: [table.tenantId, table.createdBy],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('set null'),
    foreignKey({
      columns: [table.tenantId, table.updatedBy],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('set null'),
    index('idx_role_templates_tenant_enabled').on(table.tenantId, table.isEnabled),
  ],
);

/**
 * Role Permissions join table (SP-18: Granular capability grants per role template)
 *
 * Rules:
 * - Grants explicit permissions to a role template within a tenant.
 * - Note: Final role-to-permission mappings remain open under Q-080; permissions
 *   must be explicitly configured.
 */
export const rolePermissions = pgTable(
  'role_permissions',
  {
    tenantId: uuid('tenant_id').notNull(),
    roleTemplateId: uuid('role_template_id').notNull(),
    permissionId: text('permission_id')
      .notNull()
      .references(() => permissions.id, { onDelete: 'cascade' }),
    grantedBy: uuid('granted_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.roleTemplateId, table.permissionId] }),
    foreignKey({
      columns: [table.tenantId, table.roleTemplateId],
      foreignColumns: [roleTemplates.tenantId, roleTemplates.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tenantId, table.grantedBy],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('set null'),
  ],
);

/**
 * Staff Role Assignments table (SP-18: Orthogonal role and outlet scope)
 *
 * Rules:
 * - A staff member belongs to exactly one tenant.
 * - A staff member may have different roles at different outlets within the tenant
 *   (e.g., Cashier at Outlet A, Outlet Manager at Outlet B).
 * - outletId is nullable only for tenant-wide roles (e.g. Business Owner).
 * - Historical assignments are preserved upon revocation (revokedAt, revokedBy, status = 'revoked').
 * - Revocation is immediate: revoked assignments cannot authorize actions.
 */
export const staffRoleAssignments = pgTable(
  'staff_role_assignments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    staffUserId: uuid('staff_user_id').notNull(),
    roleTemplateId: uuid('role_template_id').notNull(),
    outletId: uuid('outlet_id'),
    assignedBy: uuid('assigned_by'),
    assignedAt: timestamp('assigned_at', { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedBy: uuid('revoked_by'),
    status: text('status').notNull().default('active'), // 'active' | 'revoked'
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_staff_role_assignments_tenant_id').on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.staffUserId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tenantId, table.roleTemplateId],
      foreignColumns: [roleTemplates.tenantId, roleTemplates.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId],
      foreignColumns: [outlets.tenantId, outlets.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tenantId, table.assignedBy],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('set null'),
    foreignKey({
      columns: [table.tenantId, table.revokedBy],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('set null'),
    index('idx_staff_role_assignments_lookup').on(table.tenantId, table.staffUserId, table.status),
    index('idx_staff_role_assignments_tenant_outlet').on(table.tenantId, table.outletId),
  ],
);

/**
 * Role Audit Logs table (SP-18: Comprehensive RBAC audit trail)
 *
 * Rules:
 * - Records all role template lifecycle events, permission changes, and staff assignments.
 * - Retains immutable historical records; deletion is forbidden.
 */
export const roleAuditLogs = pgTable(
  'role_audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id'),
    action: text('action').notNull(), // 'role_template_created' | 'role_template_updated' | 'role_template_enabled' | 'role_template_disabled' | 'permission_granted' | 'permission_revoked' | 'staff_role_assigned' | 'staff_role_revoked'
    actorId: uuid('actor_id').notNull(),
    targetId: uuid('target_id'),
    details: text('details'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.tenantId, table.actorId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId],
      foreignColumns: [outlets.tenantId, outlets.id],
    }).onDelete('set null'),
    index('idx_role_audit_logs_tenant_created').on(table.tenantId, table.createdAt),
  ],
);
