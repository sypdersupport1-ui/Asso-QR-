import {
  pgTable,
  uuid,
  text,
  integer,
  timestamp,
  unique,
  foreignKey,
  check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { tableSessions } from './sessions';
import { staffUsers } from './staff';

/**
 * Bills table (SP-03A, DEC-042: Financial liability for a session or per-order context)
 * Single bill per dine-in table session; one bill per counter/takeaway order.
 * Invariant: Payment status is derived (T vs N), NEVER stored as a column.
 */
export const bills = pgTable(
  'bills',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    outletId: uuid('outlet_id').notNull(),
    sessionId: uuid('session_id'), // Bound to table_sessions for dine-in; NULL for counter/takeaway
    subtotalPaise: integer('subtotal_paise').notNull().default(0),
    taxPaise: integer('tax_paise').notNull().default(0),
    roundOffPaise: integer('round_off_paise').notNull().default(0),
    totalPayablePaise: integer('total_payable_paise').notNull().default(0), // T = adjusted bill total
    status: text('status').notNull().default('Open'), // 'Open', 'Closed'
    closureKind: text('closure_kind'), // NULL while Open; 'Settled', 'WrittenOff' when Closed
    writtenOffAmountPaise: integer('written_off_amount_paise').notNull().default(0),
    closedByStaffId: uuid('closed_by_staff_id'),
    closureReason: text('closure_reason'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_bills_tenant_outlet_id').on(table.tenantId, table.outletId, table.id),
    foreignKey({
      columns: [table.tenantId, table.outletId, table.sessionId],
      foreignColumns: [tableSessions.tenantId, tableSessions.outletId, tableSessions.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.tenantId, table.closedByStaffId],
      foreignColumns: [staffUsers.tenantId, staffUsers.id],
    }).onDelete('restrict'),
    check('chk_bills_status', sql`status IN ('Open', 'Closed')`),
    check(
      'chk_bills_closure_kind',
      sql`closure_kind IS NULL OR closure_kind IN ('Settled', 'WrittenOff')`,
    ),
    check(
      'chk_bills_status_closure_coherence',
      sql`(status = 'Open' AND closure_kind IS NULL AND closed_at IS NULL AND closed_by_staff_id IS NULL AND closure_reason IS NULL AND written_off_amount_paise = 0)
          OR
          (status = 'Closed' AND closure_kind IS NOT NULL AND closed_at IS NOT NULL)`,
    ),
  ],
);
