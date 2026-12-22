CREATE TABLE "approval_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"action_type" text NOT NULL,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"threshold_amount_paise" bigint,
	"currency" text DEFAULT 'INR' NOT NULL,
	"expiry_minutes" integer DEFAULT 15 NOT NULL,
	"outlet_id" uuid,
	"required_permission" text NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_approval_policies_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "chk_approval_policies_expiry" CHECK (expiry_minutes >= 5 AND expiry_minutes <= 1440),
	CONSTRAINT "chk_approval_policies_threshold" CHECK (threshold_amount_paise IS NULL OR threshold_amount_paise >= 0)
);
--> statement-breakpoint
CREATE TABLE "approval_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid,
	"action_type" text NOT NULL,
	"initiator_staff_id" uuid NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text NOT NULL,
	"amount_paise" bigint,
	"currency" text DEFAULT 'INR' NOT NULL,
	"status" text DEFAULT 'Pending' NOT NULL,
	"policy_snapshot" text NOT NULL,
	"payload_snapshot" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"finalized_at" timestamp with time zone,
	"decision_actor_id" uuid,
	"decision_reason" text,
	"execution_status" text DEFAULT 'not_executed' NOT NULL,
	"executed_at" timestamp with time zone,
	"execution_details" text,
	CONSTRAINT "uq_approval_requests_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "uq_approval_requests_tenant_idempotency" UNIQUE("tenant_id","idempotency_key"),
	CONSTRAINT "chk_approval_requests_status" CHECK (status IN ('Pending', 'Approved', 'Rejected', 'Expired', 'Withdrawn')),
	CONSTRAINT "chk_approval_requests_execution_status" CHECK (execution_status IN ('not_executed', 'executed', 'failed')),
	CONSTRAINT "chk_approval_requests_amount" CHECK (amount_paise IS NULL OR amount_paise >= 0)
);
--> statement-breakpoint
CREATE TABLE "approval_delegations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"delegator_staff_id" uuid NOT NULL,
	"delegate_staff_id" uuid NOT NULL,
	"action_type" text,
	"outlet_id" uuid,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_approval_delegations_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "chk_approval_delegations_time_range" CHECK (starts_at < ends_at),
	CONSTRAINT "chk_approval_delegations_no_self_delegation" CHECK (delegator_staff_id <> delegate_staff_id)
);
--> statement-breakpoint
CREATE TABLE "approval_audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"approval_request_id" uuid NOT NULL,
	"actor_staff_id" uuid,
	"event_type" text NOT NULL,
	"previous_state" text,
	"new_state" text,
	"metadata" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Foreign Key Constraints
ALTER TABLE "approval_policies" ADD CONSTRAINT "approval_policies_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "approval_policies" ADD CONSTRAINT "approval_policies_required_permission_permissions_id_fk" FOREIGN KEY ("required_permission") REFERENCES "public"."permissions"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "approval_policies" ADD CONSTRAINT "approval_policies_tenant_id_outlet_id_outlets_tenant_id_id_fk" FOREIGN KEY ("tenant_id","outlet_id") REFERENCES "public"."outlets"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "approval_policies" ADD CONSTRAINT "approval_policies_tenant_id_created_by_staff_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."staff_users"("tenant_id","id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "approval_policies" ADD CONSTRAINT "approval_policies_tenant_id_updated_by_staff_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","updated_by") REFERENCES "public"."staff_users"("tenant_id","id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_tenant_id_outlet_id_outlets_tenant_id_id_fk" FOREIGN KEY ("tenant_id","outlet_id") REFERENCES "public"."outlets"("tenant_id","id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_tenant_id_initiator_staff_id_staff_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","initiator_staff_id") REFERENCES "public"."staff_users"("tenant_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_tenant_id_decision_actor_id_staff_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","decision_actor_id") REFERENCES "public"."staff_users"("tenant_id","id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "approval_delegations" ADD CONSTRAINT "approval_delegations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "approval_delegations" ADD CONSTRAINT "approval_delegations_tenant_id_delegator_staff_id_staff_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","delegator_staff_id") REFERENCES "public"."staff_users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "approval_delegations" ADD CONSTRAINT "approval_delegations_tenant_id_delegate_staff_id_staff_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","delegate_staff_id") REFERENCES "public"."staff_users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "approval_delegations" ADD CONSTRAINT "approval_delegations_tenant_id_created_by_staff_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."staff_users"("tenant_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "approval_delegations" ADD CONSTRAINT "approval_delegations_tenant_id_revoked_by_staff_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","revoked_by") REFERENCES "public"."staff_users"("tenant_id","id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "approval_delegations" ADD CONSTRAINT "approval_delegations_tenant_id_outlet_id_outlets_tenant_id_id_fk" FOREIGN KEY ("tenant_id","outlet_id") REFERENCES "public"."outlets"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "approval_audit_logs" ADD CONSTRAINT "approval_audit_logs_tenant_id_approval_request_id_approval_requests_tenant_id_id_fk" FOREIGN KEY ("tenant_id","approval_request_id") REFERENCES "public"."approval_requests"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "approval_audit_logs" ADD CONSTRAINT "approval_audit_logs_tenant_id_actor_staff_id_staff_users_tenant_id_id_fk" FOREIGN KEY ("tenant_id","actor_staff_id") REFERENCES "public"."staff_users"("tenant_id","id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
-- Indexes
CREATE INDEX "idx_approval_policies_lookup" ON "approval_policies" USING btree ("tenant_id","action_type","is_enabled");
--> statement-breakpoint
CREATE INDEX "idx_approval_requests_tenant_status_expires" ON "approval_requests" USING btree ("tenant_id","status","expires_at");
--> statement-breakpoint
CREATE INDEX "idx_approval_requests_tenant_initiator" ON "approval_requests" USING btree ("tenant_id","initiator_staff_id");
--> statement-breakpoint
CREATE INDEX "idx_approval_delegations_lookup" ON "approval_delegations" USING btree ("tenant_id","delegate_staff_id","revoked_at","starts_at","ends_at");
--> statement-breakpoint
CREATE INDEX "idx_approval_audit_logs_tenant_request" ON "approval_audit_logs" USING btree ("tenant_id","approval_request_id","created_at");
--> statement-breakpoint
-- Seed initial approval permissions in permissions catalog
INSERT INTO "permissions" ("id", "name", "category", "description") VALUES
  ('approvals.policy.manage', 'Manage Approval Policies', 'approvals', 'Configure, update, enable and disable tenant approval policies for sensitive actions'),
  ('approvals.delegate', 'Delegate Approvals', 'approvals', 'Designate and revoke time/scope bounded backup approval delegations'),
  ('approvals.view', 'View Approvals', 'approvals', 'View pending, approved, and historical approval requests and audit trails')
ON CONFLICT ("id") DO NOTHING;
--> statement-breakpoint
-- Enable Row-Level Security
ALTER TABLE "approval_policies" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "approval_requests" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "approval_delegations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "approval_audit_logs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Tenant Isolation Policies
CREATE POLICY "tenant_isolation_policy" ON "approval_policies"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY "tenant_isolation_policy" ON "approval_requests"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY "tenant_isolation_policy" ON "approval_delegations"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY "tenant_isolation_policy" ON "approval_audit_logs"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
-- Trigger on approval_audit_logs to prevent mutation or deletion (immutable append-only)
DROP TRIGGER IF EXISTS trg_approval_audit_logs_immutable ON "approval_audit_logs";
--> statement-breakpoint
CREATE TRIGGER trg_approval_audit_logs_immutable
BEFORE UPDATE OR DELETE ON "approval_audit_logs"
FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_modification();
--> statement-breakpoint
-- Least-Privilege Grants & Revocations for asso_app_user
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
    GRANT SELECT, INSERT, UPDATE ON "approval_policies" TO asso_app_user;
    GRANT SELECT, INSERT, UPDATE ON "approval_requests" TO asso_app_user;
    GRANT SELECT, INSERT, UPDATE ON "approval_delegations" TO asso_app_user;
    GRANT SELECT, INSERT ON "approval_audit_logs" TO asso_app_user;
    REVOKE DELETE, TRUNCATE ON "approval_policies" FROM asso_app_user;
    REVOKE DELETE, TRUNCATE ON "approval_requests" FROM asso_app_user;
    REVOKE DELETE, TRUNCATE ON "approval_delegations" FROM asso_app_user;
    REVOKE UPDATE, DELETE, TRUNCATE ON "approval_audit_logs" FROM asso_app_user;
  END IF;
  REVOKE ALL ON "approval_audit_logs" FROM PUBLIC;
  REVOKE DELETE, TRUNCATE ON "approval_policies" FROM PUBLIC;
  REVOKE DELETE, TRUNCATE ON "approval_requests" FROM PUBLIC;
  REVOKE DELETE, TRUNCATE ON "approval_delegations" FROM PUBLIC;
END $$;
