import {
  pgTable,
  uuid,
  text,
  integer,
  timestamp,
  boolean,
  unique,
  foreignKey,
  jsonb,
  check,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { outlets } from './tenants';
import { staffUsers } from './staff';

/**
 * Service Contexts table (Physical table, counter, pickup station)
 */
export const serviceContexts = pgTable(
  'service_contexts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    label: text('label').notNull(), // e.g. "Table 4", "Counter 1"
    contextType: text('context_type').notNull(), // 'DineIn', 'Counter', 'Takeaway'
    usesTableSession: boolean('uses_table_session').notNull().default(true), // DEC-044
    contextGeneration: integer('context_generation').notNull().default(1), // DEC-045: incremented on session close
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_service_contexts_tenant_outlet_id').on(table.tenantId, table.outletId, table.id),
    foreignKey({
      columns: [table.tenantId, table.outletId],
      foreignColumns: [outlets.tenantId, outlets.id],
    }).onDelete('restrict'),
    uniqueIndex('uq_service_contexts_tenant_outlet_label_lower').on(
      table.tenantId,
      table.outletId,
      sql`lower(trim(${table.label}))`,
    ),
  ],
);

/**
 * QR Contexts table (Maps customer-scanned QR token to service context)
 * ADM-003, KG-03 Option C: Hybrid Protected Token Storage
 */
export const qrContexts = pgTable(
  'qr_contexts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    contextId: uuid('context_id').notNull(),
    token: text('token').unique(), // Legacy plaintext token (nullable post-0026)
    tokenHash: text('token_hash').notNull().unique('uq_qr_contexts_token_hash'), // SHA-256 for one-way lookup
    encryptedToken: text('encrypted_token'), // AES-256-GCM ciphertext
    iv: text('iv'), // 96-bit random IV (hex)
    authTag: text('auth_tag'), // 128-bit GCM authentication tag (hex)
    keyVersion: integer('key_version').notNull().default(1), // Key versioning
    isRevoked: boolean('is_revoked').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.tenantId, table.outletId, table.contextId],
      foreignColumns: [serviceContexts.tenantId, serviceContexts.outletId, serviceContexts.id],
    }).onDelete('cascade'),
    uniqueIndex('uq_qr_contexts_single_active_per_context')
      .on(table.tenantId, table.outletId, table.contextId)
      .where(sql`${table.isRevoked} = false`),
    check(
      'chk_qr_contexts_encrypted_storage_integrity',
      sql`(${table.token} IS NOT NULL AND ${table.encryptedToken} IS NULL AND ${table.iv} IS NULL AND ${table.authTag} IS NULL) OR (${table.encryptedToken} IS NOT NULL AND ${table.iv} IS NOT NULL AND ${table.authTag} IS NOT NULL AND ${table.keyVersion} >= 1)`,
    ),
  ],
);

/**
 * Service Context Audit Logs table (Append-only administrative lifecycle logs)
 */
export const serviceContextAuditLogs = pgTable(
  'service_context_audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    contextId: uuid('context_id').notNull(),
    action: text('action').notNull(),
    actorId: uuid('actor_id').notNull(),
    reason: text('reason'),
    previousGeneration: integer('previous_generation'),
    newGeneration: integer('new_generation'),
    details: jsonb('details').notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'chk_service_context_audit_action',
      sql`${table.action} IN ('context_created', 'qr_token_retrieved', 'qr_bulk_exported', 'qr_token_rotated')`,
    ),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.contextId],
      foreignColumns: [serviceContexts.tenantId, serviceContexts.outletId, serviceContexts.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.actorId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict'),
  ],
);

/**
 * Cinema Screens table (Active screens per cinema outlet for universal QR ordering)
 */
export const cinemaScreens = pgTable(
  'cinema_screens',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    screenCode: text('screen_code').notNull(),
    screenLabel: text('screen_label').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_cinema_screens_tenant_outlet_id').on(table.tenantId, table.outletId, table.id),
    foreignKey({
      columns: [table.tenantId, table.outletId],
      foreignColumns: [outlets.tenantId, outlets.id],
    }).onDelete('restrict'),
    uniqueIndex('uq_cinema_screens_outlet_code_lower').on(
      table.tenantId,
      table.outletId,
      sql`lower(trim(${table.screenCode}))`,
    ),
  ],
);

/**
 * Guest Sessions table (Anonymous guest visit session initiated upon QR token resolution)
 */
export const guestSessions = pgTable(
  'guest_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    contextId: uuid('context_id').notNull(),
    contextGeneration: integer('context_generation').notNull(),
    screenId: uuid('screen_id'),
    screenLabel: text('screen_label'),
    seatNumber: text('seat_number'),
    fulfillmentMode: text('fulfillment_mode'),
    tokenHash: text('token_hash').notNull().unique(), // Secure SHA-256 hash of guest bearer token
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lastActivityAt: timestamp('last_activity_at', { withTimezone: true }).notNull().defaultNow(),
    absoluteExpiresAt: timestamp('absolute_expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.tenantId, table.outletId, table.contextId],
      foreignColumns: [serviceContexts.tenantId, serviceContexts.outletId, serviceContexts.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.screenId],
      foreignColumns: [cinemaScreens.tenantId, cinemaScreens.outletId, cinemaScreens.id],
    }).onDelete('restrict'),
    check(
      'chk_guest_sessions_lifetime_bounds',
      sql`${table.absoluteExpiresAt} >= ${table.createdAt} AND ${table.absoluteExpiresAt} <= ${table.createdAt} + INTERVAL '6 hours' AND ${table.expiresAt} <= ${table.absoluteExpiresAt} AND ${table.lastActivityAt} <= ${table.expiresAt} AND ${table.expiresAt} <= ${table.lastActivityAt} + INTERVAL '2 hours'`,
    ),
  ],
);
