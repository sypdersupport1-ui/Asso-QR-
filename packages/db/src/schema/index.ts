// ─── ASSO QR Order — Database Schema Entry Point ──────────────────────────────
//
// PURPOSE: Primary entry point for Drizzle ORM schema definitions.
//
// FIRST VERTICAL SLICE SCOPE:
//   - Tenancy & Outlets: tenants, outlets (with configured IANA timezone & CRM tax toggle)
//   - Staff & Scope: staff_users, staff_outlet_assignments (SP-01A single-business)
//   - Menu Catalog: menu_categories, menu_items, menu_item_outlet_overrides (SP-01B, Decision A)
//   - Contexts & QR: service_contexts, qr_contexts, guest_sessions (DEC-044, DEC-045)
//   - Table Sessions: table_sessions (SP-03A, SP-03C single open session invariant)
//   - Bills: bills (SP-03A, DEC-042 derived payment status, closure coherence)
//   - Orders & Numbering: outlet_order_counters, orders, order_lines (Decision B, SP-04A, Dev Fallback)
//   - Idempotency: idempotency_keys
// ─────────────────────────────────────────────────────────────────────────────

export * from './tenants';
export * from './staff';
export * from './menu';
export * from './contexts';
export * from './sessions';
export * from './bills';
export * from './orders';
export * from './idempotency';
export * from './rbac';
export * from './approvals';
export * from './financial';
export * from './pay-first';
export * from './cash-drawer';
export * from './kitchen';
