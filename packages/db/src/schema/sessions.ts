import {
  pgTable,
  uuid,
  text,
  timestamp,
  unique,
  foreignKey,
  uniqueIndex,
  check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { serviceContexts } from './contexts';

/**
 * Table Sessions table (SP-03A, SP-03C Confirmed: Canonical dine-in table session lifecycle)
 * Lifecycle states: Strictly 'Open' and 'Closed' (DR v0.7 §5.4).
 * Dual enforcement: PostgreSQL partial unique index WHERE (status = 'Open') guarantees max 1 open session per context.
 */
export const tableSessions = pgTable(
  'table_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    contextId: uuid('context_id').notNull(),
    status: text('status').notNull().default('Open'), // 'Open', 'Closed'
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
  },
  (table) => [
    unique('uq_table_sessions_tenant_outlet_id').on(table.tenantId, table.outletId, table.id),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.contextId],
      foreignColumns: [serviceContexts.tenantId, serviceContexts.outletId, serviceContexts.id],
    }).onDelete('restrict'),
    check('chk_table_sessions_status', sql`status IN ('Open', 'Closed')`),
    // SP-03C: Invariant 4 partial unique index
    uniqueIndex('idx_table_sessions_single_open')
      .on(table.tenantId, table.outletId, table.contextId)
      .where(sql`status = 'Open'`),
  ],
);
