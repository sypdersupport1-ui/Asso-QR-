import { pgTable, uuid, text, timestamp, boolean, unique } from 'drizzle-orm/pg-core';

/**
 * Tenants table (Brand / Business entity)
 */
export const tenants = pgTable('tenants', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  status: text('status').notNull().default('Active'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Outlets table (Physical restaurant venue locations)
 * Carries configured IANA timezone (SP-04 / Dev Fallback) and CRM tax toggle (Decision A).
 */
export const outlets = pgTable(
  'outlets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    timezone: text('timezone').notNull(), // Configured IANA timezone (e.g. 'Asia/Kolkata')
    currency: text('currency').notNull().default('INR'),
    taxEnabled: boolean('tax_enabled').notNull().default(false), // CRM tax toggle; false for initial dev slice
    businessDayCutoffTime: text('business_day_cutoff_time').notNull().default('04:00'), // Format 'HH:MM' (24-hr local time, SP-17 / DEC-038)
    primaryKitchenStationId: uuid('primary_kitchen_station_id'), // SP-20.1 Option A primary fallback station
    kdsHandoverMode: text('kds_handover_mode').notNull().default('EXPEDITER_CONTROLLED'), // SP-20.2 Option C ('EXPEDITER_CONTROLLED' | 'STATION_DIRECT')
    universalCinemaEnabled: boolean('universal_cinema_enabled').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique('uq_outlets_tenant_id').on(table.tenantId, table.id)],
);
