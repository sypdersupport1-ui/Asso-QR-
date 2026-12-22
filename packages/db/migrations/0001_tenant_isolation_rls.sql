-- ─── ASSO QR Order — Candidate Migration 0001: Row-Level Security (RLS) & Least Privilege ───
-- Target tables: All 16 candidate business tables
-- Authority: Agent Rule §2 & §4, Decision Register v0.7 DEC-025, VG-01
-- Runtime Role: asso_app_user (rolbypassrls = false)
-- Notice: This is a candidate migration prepared for review. Hosted execution remains BLOCKED.
-- ─────────────────────────────────────────────────────────────────────────────────────────────

-- 1. Enable Row-Level Security on all 16 candidate tables
ALTER TABLE "tenants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "outlets" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "staff_users" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "staff_outlet_assignments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "menu_categories" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "menu_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "menu_item_outlet_overrides" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "service_contexts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "qr_contexts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "guest_sessions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "table_sessions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "bills" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "orders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "order_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "outlet_order_counters" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint

-- 2. Define Tenant Isolation Policies (PERMISSIVE for asso_app_user)
-- Fail-closed rule: If 'app.current_tenant_id' is NULL or empty string, NULLIF returns NULL.
-- NULL = NULL evaluates to FALSE; all cross-tenant or unauthenticated queries return 0 rows.
--
-- PARAMETERIZED RUNTIME SYNTAX GUIDANCE:
-- For application queries with bound parameters, use transaction-local set_config:
--   SELECT set_config('app.current_tenant_id', $1, true);
-- and for anonymous QR bootstrap resolution:
--   SELECT set_config('app.current_qr_token', $1, true);
-- Note: 'SET LOCAL ... = $1' is invalid in PostgreSQL prepared statements; set_config is required.
-- The third argument (is_local = true) ensures automatic cleanup on transaction COMMIT or ROLLBACK.

-- Special case: tenants table uses "id" as the tenant primary key
CREATE POLICY "tenant_isolation_policy" ON "tenants"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

-- Child tables with "tenant_id" column
CREATE POLICY "tenant_isolation_policy" ON "outlets"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

CREATE POLICY "tenant_isolation_policy" ON "staff_users"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

CREATE POLICY "tenant_isolation_policy" ON "staff_outlet_assignments"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

CREATE POLICY "tenant_isolation_policy" ON "menu_categories"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

CREATE POLICY "tenant_isolation_policy" ON "menu_items"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

CREATE POLICY "tenant_isolation_policy" ON "menu_item_outlet_overrides"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

CREATE POLICY "tenant_isolation_policy" ON "service_contexts"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

-- QR Contexts: Standard tenant isolation for authenticated staff/tenant operations
CREATE POLICY "tenant_isolation_policy" ON "qr_contexts"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

-- QR Contexts: Narrowly scoped bootstrap lookup for initial anonymous QR scanning
-- Permits SELECT ONLY when tenant context is unset, for the exact unrevoked token matching 'app.current_qr_token'
CREATE POLICY "qr_contexts_bootstrap_lookup_policy" ON "qr_contexts"
  AS PERMISSIVE
  FOR SELECT
  TO asso_app_user
  USING (
    NULLIF(current_setting('app.current_tenant_id', true), '') IS NULL
    AND "token" = NULLIF(current_setting('app.current_qr_token', true), '')
    AND "is_revoked" = false
  );--> statement-breakpoint

CREATE POLICY "tenant_isolation_policy" ON "guest_sessions"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

CREATE POLICY "tenant_isolation_policy" ON "table_sessions"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

CREATE POLICY "tenant_isolation_policy" ON "bills"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

CREATE POLICY "tenant_isolation_policy" ON "orders"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

CREATE POLICY "tenant_isolation_policy" ON "order_lines"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

CREATE POLICY "tenant_isolation_policy" ON "outlet_order_counters"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

CREATE POLICY "tenant_isolation_policy" ON "idempotency_keys"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

-- 3. Least-Privilege Table Grants for asso_app_user
-- Grants are restricted to operations required by the first vertical slice.
-- Zero DELETE permissions granted on business audit records.
GRANT SELECT ON "tenants" TO asso_app_user;--> statement-breakpoint
GRANT SELECT ON "outlets" TO asso_app_user;--> statement-breakpoint
GRANT SELECT ON "staff_users" TO asso_app_user;--> statement-breakpoint
GRANT SELECT ON "staff_outlet_assignments" TO asso_app_user;--> statement-breakpoint
GRANT SELECT ON "menu_categories" TO asso_app_user;--> statement-breakpoint
GRANT SELECT ON "menu_items" TO asso_app_user;--> statement-breakpoint
GRANT SELECT ON "menu_item_outlet_overrides" TO asso_app_user;--> statement-breakpoint
GRANT SELECT ON "service_contexts" TO asso_app_user;--> statement-breakpoint
GRANT SELECT ON "qr_contexts" TO asso_app_user;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "guest_sessions" TO asso_app_user;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "table_sessions" TO asso_app_user;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "bills" TO asso_app_user;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "orders" TO asso_app_user;--> statement-breakpoint
GRANT SELECT, INSERT ON "order_lines" TO asso_app_user;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "outlet_order_counters" TO asso_app_user;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "idempotency_keys" TO asso_app_user;
