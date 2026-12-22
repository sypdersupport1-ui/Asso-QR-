import {
  pgTable,
  uuid,
  text,
  timestamp,
  boolean,
  unique,
  uniqueIndex,
  foreignKey,
  primaryKey,
  index,
  check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { tenants, outlets } from './tenants';

/**
 * Staff Users table (SP-01A Confirmed: Single-business staff membership in V1; DEC-025 Supabase Auth mapping)
 */
export const staffUsers = pgTable(
  'staff_users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    supabaseUserId: uuid('supabase_user_id'),
    email: text('email').notNull(),
    phone: text('phone'),
    name: text('name').notNull(),
    role: text('role').notNull(), // 'Cashier', 'Manager', 'KitchenStaff', 'Admin', 'BusinessOwner'
    isActive: boolean('is_active').notNull().default(true),
    isEmailVerified: boolean('is_email_verified').notNull().default(false),
    isPhoneVerified: boolean('is_phone_verified').notNull().default(false),
    requiresVerification: boolean('requires_verification').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_staff_users_tenant_id').on(table.tenantId, table.id),
    unique('uq_staff_users_tenant_email').on(table.tenantId, table.email),
    unique('uq_staff_users_supabase_user_id').on(table.supabaseUserId),
    check(
      'chk_staff_users_verified_identifier',
      sql`NOT is_active OR (is_email_verified = true OR is_phone_verified = true OR requires_verification = true)`,
    ),
  ],
);

/**
 * Staff Outlet Assignments table (SP-01A: Multi-outlet assignment within single business)
 */
export const staffOutletAssignments = pgTable(
  'staff_outlet_assignments',
  {
    tenantId: uuid('tenant_id').notNull(),
    staffUserId: uuid('staff_user_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    assignedAt: timestamp('assigned_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.staffUserId, table.outletId] }),
    foreignKey({
      columns: [table.tenantId, table.staffUserId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tenantId, table.outletId],
      foreignColumns: [outlets.tenantId, outlets.id],
    }).onDelete('cascade'),
  ],
);

/**
 * Staff Sessions Registry (DEC-025 Approved: Server-side session tracking and immediate revocation)
 *
 * Rules:
 * - 1-hour idle timeout (last_activity_at)
 * - 12-hour absolute lifetime (absolute_expires_at)
 * - Multiple simultaneous device sessions allowed
 * - Immediate revocation at Fastify boundary when revoked_at IS NOT NULL or account deactivated
 */
export const staffSessions = pgTable(
  'staff_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    staffUserId: uuid('staff_user_id').notNull(),
    providerSessionId: text('provider_session_id').notNull(), // Supabase JWT claims.session_id
    sessionTokenHash: text('session_token_hash'), // SHA-256 hex hash of opaque HttpOnly cookie token (Migration 0028)
    authenticatedAt: timestamp('authenticated_at', { withTimezone: true }).notNull().defaultNow(),
    lastActivityAt: timestamp('last_activity_at', { withTimezone: true }).notNull().defaultNow(),
    absoluteExpiresAt: timestamp('absolute_expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revocationReason: text('revocation_reason'), // 'user_logout', 'staff_deactivated', 'admin_revoked', etc.
    deviceInfo: text('device_info'),
    ipAddress: text('ip_address'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_staff_sessions_tenant_id').on(table.tenantId, table.id),
    unique('uq_staff_sessions_tenant_provider').on(
      table.tenantId,
      table.staffUserId,
      table.providerSessionId,
    ),
    foreignKey({
      columns: [table.tenantId, table.staffUserId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
    }).onDelete('restrict'),
    index('idx_staff_sessions_tenant_staff').on(table.tenantId, table.staffUserId),
    index('idx_staff_sessions_provider').on(table.providerSessionId),
    uniqueIndex('uq_staff_sessions_token_hash')
      .on(table.sessionTokenHash)
      .where(sql`"session_token_hash" IS NOT NULL`),
    check(
      'chk_staff_sessions_token_hash_format',
      sql`"session_token_hash" IS NULL OR "session_token_hash" ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      'chk_staff_sessions_lifetime_bounds',
      sql`"absolute_expires_at" >= "authenticated_at" AND "absolute_expires_at" <= "authenticated_at" + INTERVAL '12 hours'`,
    ),
  ],
);
