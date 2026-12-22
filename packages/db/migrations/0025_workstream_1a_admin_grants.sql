-- Migration 0025: Workstream 1A Administrative Privilege Grants
-- Authority: PO-DIR-ASSO-DEVELOPMENT-ENABLEMENT-SOURCE-ONLY-01
-- Objective: Grant least-privilege DML access on core administration tables to asso_app_user

-- 1. Business Profile (tenants)
-- Grants column-level UPDATE on mutable business profile fields
GRANT UPDATE ("name", "updated_at") ON "tenants" TO asso_app_user;--> statement-breakpoint

-- 2. Outlets (outlets)
-- Grants column-level UPDATE on general operational and configuration fields
-- (Primary kitchen station and handover mode were previously granted in 0024)
GRANT UPDATE ("name", "timezone", "business_day_cutoff_time", "tax_enabled", "is_active", "updated_at") ON "outlets" TO asso_app_user;--> statement-breakpoint

-- 3. Staff Directory (staff_users)
-- Grants column-level INSERT for provisioning new staff members
-- (Column-level UPDATE was granted in 0008; DELETE and TRUNCATE remain revoked)
GRANT INSERT (
  "id",
  "tenant_id",
  "name",
  "email",
  "phone",
  "role",
  "is_active",
  "is_email_verified",
  "requires_verification",
  "created_at"
) ON "staff_users" TO asso_app_user;--> statement-breakpoint

-- 4. Staff Outlet Assignments (staff_outlet_assignments)
-- Grants INSERT and DELETE for managing staff outlet assignments
GRANT INSERT ("tenant_id", "staff_user_id", "outlet_id", "assigned_at"), DELETE ON "staff_outlet_assignments" TO asso_app_user;--> statement-breakpoint

-- 5. Menu Categories (menu_categories)
-- Grants INSERT, UPDATE, and DELETE for managing menu category catalog
GRANT INSERT ("id", "tenant_id", "name", "display_order", "is_active", "created_at"),
      UPDATE ("name", "display_order", "is_active"),
      DELETE ON "menu_categories" TO asso_app_user;--> statement-breakpoint

-- 6. Menu Items (menu_items)
-- Grants column-level INSERT for creating new dishes
-- (UPDATE was granted in 0012; DELETE remains omitted/soft-delete via is_active)
GRANT INSERT (
  "id",
  "tenant_id",
  "category_id",
  "name",
  "description",
  "master_price_paise",
  "is_active",
  "created_at"
) ON "menu_items" TO asso_app_user;

