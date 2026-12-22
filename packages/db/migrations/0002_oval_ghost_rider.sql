CREATE TABLE "staff_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"staff_user_id" uuid NOT NULL,
	"provider_session_id" text NOT NULL,
	"authenticated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"absolute_expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revocation_reason" text,
	"device_info" text,
	"ip_address" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_staff_sessions_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "uq_staff_sessions_tenant_provider" UNIQUE("tenant_id","staff_user_id","provider_session_id")
);
--> statement-breakpoint
ALTER TABLE "staff_users" ADD COLUMN "supabase_user_id" uuid;--> statement-breakpoint
ALTER TABLE "staff_users" ADD COLUMN "phone" text;--> statement-breakpoint
ALTER TABLE "staff_users" ADD COLUMN "is_email_verified" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "staff_users" ADD COLUMN "is_phone_verified" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "staff_users" SET "is_email_verified" = true WHERE "is_active" = true;--> statement-breakpoint
ALTER TABLE "staff_sessions" ADD CONSTRAINT "staff_sessions_tenant_id_staff_user_id_staff_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","staff_user_id") REFERENCES "public"."staff_users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_sessions" ADD CONSTRAINT "staff_sessions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_staff_sessions_tenant_staff" ON "staff_sessions" USING btree ("tenant_id","staff_user_id");--> statement-breakpoint
CREATE INDEX "idx_staff_sessions_provider" ON "staff_sessions" USING btree ("provider_session_id");--> statement-breakpoint
ALTER TABLE "staff_users" ADD CONSTRAINT "uq_staff_users_supabase_user_id" UNIQUE("supabase_user_id");--> statement-breakpoint
ALTER TABLE "staff_users" ADD CONSTRAINT "chk_staff_users_verified_identifier" CHECK (NOT is_active OR (is_email_verified = true OR is_phone_verified = true));--> statement-breakpoint

-- Enable Row-Level Security on staff_sessions
ALTER TABLE "staff_sessions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint

-- Tenant Isolation Policy for staff_sessions
CREATE POLICY "tenant_isolation_policy" ON "staff_sessions"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

-- Staff Auth Bootstrap Lookup Policy on staff_users
-- Permits SELECT ONLY when tenant context is unset, for the exact staff member matching 'app.current_staff_auth_id'
CREATE POLICY "staff_users_auth_lookup_policy" ON "staff_users"
  AS PERMISSIVE
  FOR SELECT
  TO asso_app_user
  USING (
    NULLIF(current_setting('app.current_tenant_id', true), '') IS NULL
    AND "supabase_user_id" = NULLIF(current_setting('app.current_staff_auth_id', true), '')::uuid
  );--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
    GRANT SELECT, INSERT, UPDATE ON "staff_sessions" TO asso_app_user;
  END IF;
END $$;