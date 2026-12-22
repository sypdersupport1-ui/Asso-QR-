import { pgTable, uuid, text, integer, timestamp, unique, foreignKey } from 'drizzle-orm/pg-core';
import { outlets } from './tenants';

/**
 * Idempotency Keys table (Guarantees at-most-once execution for mutating order submission & staff acceptance)
 */
export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id'),
    scope: text('scope').notNull(), // 'customer_order_submission', 'staff_order_acceptance'
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    responseStatus: integer('response_status'), // Null while in-flight; populated upon completion
    responseBody: text('response_body'), // Null while in-flight; populated upon completion
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    unique('uq_idempotency_keys_scope').on(
      table.tenantId,
      table.outletId,
      table.scope,
      table.idempotencyKey,
    ),
    foreignKey({
      columns: [table.tenantId, table.outletId],
      foreignColumns: [outlets.tenantId, outlets.id],
    }).onDelete('cascade'),
  ],
);
