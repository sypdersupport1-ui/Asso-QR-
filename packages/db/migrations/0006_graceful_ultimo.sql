CREATE TABLE "permissions" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"category" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "role_audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid,
	"action" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"target_id" uuid,
	"details" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "role_permissions" (
	"tenant_id" uuid NOT NULL,
	"role_template_id" uuid NOT NULL,
	"permission_id" text NOT NULL,
	"granted_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "role_permissions_tenant_id_role_template_id_permission_id_pk" PRIMARY KEY("tenant_id","role_template_id","permission_id")
);
--> statement-breakpoint
CREATE TABLE "role_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"role_name" text NOT NULL,
	"description" text,
	"role_type" text DEFAULT 'custom' NOT NULL,
	"is_system_template" boolean DEFAULT false NOT NULL,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_role_templates_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "uq_role_templates_tenant_name" UNIQUE("tenant_id","role_name")
);
--> statement-breakpoint
CREATE TABLE "staff_role_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"staff_user_id" uuid NOT NULL,
	"role_template_id" uuid NOT NULL,
	"outlet_id" uuid,
	"assigned_by" uuid,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_staff_role_assignments_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "role_audit_logs" ADD CONSTRAINT "role_audit_logs_tenant_id_actor_id_staff_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","actor_id") REFERENCES "public"."staff_users"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_audit_logs" ADD CONSTRAINT "role_audit_logs_tenant_id_outlet_id_outlets_tenant_id_id_fk" FOREIGN KEY ("tenant_id","outlet_id") REFERENCES "public"."outlets"("tenant_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_permission_id_permissions_id_fk" FOREIGN KEY ("permission_id") REFERENCES "public"."permissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_tenant_id_role_template_id_role_templates_tenant_id_id_fk" FOREIGN KEY ("tenant_id","role_template_id") REFERENCES "public"."role_templates"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_tenant_id_granted_by_staff_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","granted_by") REFERENCES "public"."staff_users"("tenant_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_templates" ADD CONSTRAINT "role_templates_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_templates" ADD CONSTRAINT "role_templates_tenant_id_created_by_staff_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."staff_users"("tenant_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_templates" ADD CONSTRAINT "role_templates_tenant_id_updated_by_staff_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","updated_by") REFERENCES "public"."staff_users"("tenant_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_role_assignments" ADD CONSTRAINT "staff_role_assignments_tenant_id_staff_user_id_staff_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","staff_user_id") REFERENCES "public"."staff_users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_role_assignments" ADD CONSTRAINT "staff_role_assignments_tenant_id_role_template_id_role_templates_tenant_id_id_fk" FOREIGN KEY ("tenant_id","role_template_id") REFERENCES "public"."role_templates"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_role_assignments" ADD CONSTRAINT "staff_role_assignments_tenant_id_outlet_id_outlets_tenant_id_id_fk" FOREIGN KEY ("tenant_id","outlet_id") REFERENCES "public"."outlets"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_role_assignments" ADD CONSTRAINT "staff_role_assignments_tenant_id_assigned_by_staff_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","assigned_by") REFERENCES "public"."staff_users"("tenant_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_role_assignments" ADD CONSTRAINT "staff_role_assignments_tenant_id_revoked_by_staff_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","revoked_by") REFERENCES "public"."staff_users"("tenant_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_role_audit_logs_tenant_created" ON "role_audit_logs" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_role_templates_tenant_enabled" ON "role_templates" USING btree ("tenant_id","is_enabled");--> statement-breakpoint
CREATE INDEX "idx_staff_role_assignments_lookup" ON "staff_role_assignments" USING btree ("tenant_id","staff_user_id","status");--> statement-breakpoint
CREATE INDEX "idx_staff_role_assignments_tenant_outlet" ON "staff_role_assignments" USING btree ("tenant_id","outlet_id");--> statement-breakpoint

-- Partial unique indexes to prevent duplicate active role assignments
CREATE UNIQUE INDEX "uq_staff_role_assignments_active_outlet" ON "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id") WHERE "status" = 'active' AND "outlet_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_staff_role_assignments_active_tenant" ON "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id") WHERE "status" = 'active' AND "outlet_id" IS NULL;--> statement-breakpoint

-- Seed initial permissions catalog (SP-18 Approved)
INSERT INTO "permissions" ("id", "name", "category", "description") VALUES
  ('orders.create', 'Create Orders', 'orders', 'Submit and place new orders via POS or service stations'),
  ('orders.accept', 'Accept Orders', 'orders', 'Accept incoming customer QR and POS orders into kitchen workflow'),
  ('orders.cancel', 'Cancel Orders', 'orders', 'Cancel active orders before or during preparation'),
  ('pos.collect_payment', 'Collect Payment', 'pos', 'Record payment tender (cash, EDC, UPI) on customer bills'),
  ('pos.discount.apply', 'Apply Discount', 'pos', 'Apply discretionary discounts to bills'),
  ('pos.refund', 'Process Refund', 'pos', 'Initiate or record customer payment refunds'),
  ('menu.price.update', 'Update Menu Prices', 'menu', 'Update menu pricing, modifiers, and availability overrides'),
  ('kds.ticket.update', 'Update KDS Tickets', 'kds', 'Update kitchen display ticket states (Preparing, Ready, Collected)'),
  ('staff.manage', 'Manage Staff', 'staff', 'Invite, activate, deactivate, and assign staff to outlets'),
  ('roles.manage', 'Manage Roles', 'roles', 'Create, update, enable, and disable role templates and permissions'),
  ('reports.view', 'View Reports', 'reports', 'View operational, financial, and sales summary reports')
ON CONFLICT ("id") DO NOTHING;--> statement-breakpoint

-- Enable Row-Level Security on all new tables
ALTER TABLE "permissions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "role_templates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "role_permissions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "staff_role_assignments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "role_audit_logs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint

-- Permissions table is global catalog (read-only for application role)
CREATE POLICY "permissions_read_policy" ON "permissions"
  AS PERMISSIVE
  FOR SELECT
  TO asso_app_user
  USING (true);--> statement-breakpoint

-- Tenant Isolation Policies (fail-closed if app.current_tenant_id is NULL or mismatch)
CREATE POLICY "tenant_isolation_policy" ON "role_templates"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

CREATE POLICY "tenant_isolation_policy" ON "role_permissions"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

CREATE POLICY "tenant_isolation_policy" ON "staff_role_assignments"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

CREATE POLICY "tenant_isolation_policy" ON "role_audit_logs"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

-- Least-Privilege Role Grants for asso_app_user
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
    GRANT SELECT ON "permissions" TO asso_app_user;
    GRANT SELECT, INSERT, UPDATE ON "role_templates" TO asso_app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "role_permissions" TO asso_app_user;
    GRANT SELECT, INSERT, UPDATE ON "staff_role_assignments" TO asso_app_user;
    GRANT SELECT, INSERT ON "role_audit_logs" TO asso_app_user;
  END IF;
END $$;