-- ─── ASSO QR Order — Migration 0022: Financial Escalation Notifications & Reviews ─────────────
--
-- Authority: Product Owner Directive PO-DIR-2E.5-REMAINING-IMPLEMENTATION-01
-- Scope:
--   1. Create financial_escalation_notifications durable ledger (GAP-2E.5-02).
--   2. Create cash_drawer_escalation_reviews immutable audit ledger (DEF-2E.5-01).
--   3. Seed RBAC permissions for escalation review and notification management.
--   4. Enable and FORCE Row Level Security with restrictive tenant isolation.
--   5. Grant least-privilege permissions to asso_app_user.
-- ─────────────────────────────────────────────────────────────────────────────

-- 1. Create financial_escalation_notifications table
CREATE TABLE IF NOT EXISTS "financial_escalation_notifications" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL,
  "outlet_id" uuid NOT NULL,
  "shift_id" uuid NOT NULL,
  "drawer_id" text NOT NULL,
  "alert_type" text NOT NULL DEFAULT 'BUSINESS_OWNER_HIGH_CASH_VARIANCE_ALERT',
  "severity" text NOT NULL DEFAULT 'CRITICAL',
  "variance_paise" integer NOT NULL,
  "incident_notes" text,
  "recipient_role" text NOT NULL DEFAULT 'BusinessOwner',
  "recipient_identity" text NOT NULL DEFAULT 'business-owner-distribution',
  "status" text NOT NULL DEFAULT 'Pending',
  "attempt_count" integer NOT NULL DEFAULT 0,
  "last_attempted_at" timestamp with time zone,
  "failure_reason" text,
  "acknowledged_by_staff_id" uuid,
  "acknowledged_at" timestamp with time zone,
  "resolution_notes" text,
  "idempotency_key" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "financial_escalation_notifications" ADD CONSTRAINT "uq_fin_notif_tenant_outlet_id"
    UNIQUE ("tenant_id", "outlet_id", "id");
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "financial_escalation_notifications" ADD CONSTRAINT "uq_fin_notif_idempotency"
    UNIQUE ("tenant_id", "outlet_id", "idempotency_key");
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "financial_escalation_notifications" ADD CONSTRAINT "uq_fin_notif_shift_alert"
    UNIQUE ("tenant_id", "outlet_id", "shift_id", "alert_type");
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "financial_escalation_notifications" ADD CONSTRAINT "chk_fin_notif_severity"
    CHECK ("severity" IN ('INFO', 'WARNING', 'CRITICAL'));
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "financial_escalation_notifications" ADD CONSTRAINT "chk_fin_notif_status"
    CHECK ("status" IN ('Pending', 'Sent', 'Delivered', 'Failed', 'Acknowledged'));
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "financial_escalation_notifications" ADD CONSTRAINT "fk_fin_notif_outlet"
    FOREIGN KEY ("tenant_id", "outlet_id") REFERENCES "outlets"("tenant_id", "id")
    ON DELETE restrict ON UPDATE cascade;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "financial_escalation_notifications" ADD CONSTRAINT "fk_fin_notif_shift"
    FOREIGN KEY ("tenant_id", "outlet_id", "shift_id") REFERENCES "cash_drawer_shifts"("tenant_id", "outlet_id", "id")
    ON DELETE restrict ON UPDATE cascade;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "financial_escalation_notifications" ADD CONSTRAINT "fk_fin_notif_acknowledged_by"
    FOREIGN KEY ("tenant_id", "acknowledged_by_staff_id") REFERENCES "staff_users"("tenant_id", "id")
    ON DELETE restrict ON UPDATE cascade;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "idx_fin_notif_outlet_status"
  ON "financial_escalation_notifications" ("tenant_id", "outlet_id", "status");--> statement-breakpoint

-- 2. Create cash_drawer_escalation_reviews table (Immutable Review Audit Ledger)
CREATE TABLE IF NOT EXISTS "cash_drawer_escalation_reviews" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL,
  "outlet_id" uuid NOT NULL,
  "shift_id" uuid NOT NULL,
  "drawer_id" text NOT NULL,
  "closing_staff_id" uuid NOT NULL,
  "cash_variance_paise" integer NOT NULL,
  "decision" text NOT NULL,
  "reviewer_staff_id" uuid NOT NULL,
  "remarks" text NOT NULL,
  "notification_id" uuid,
  "reviewed_at" timestamp with time zone NOT NULL DEFAULT now(),
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "cash_drawer_escalation_reviews" ADD CONSTRAINT "uq_drawer_reviews_tenant_outlet_id"
    UNIQUE ("tenant_id", "outlet_id", "id");
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "cash_drawer_escalation_reviews" ADD CONSTRAINT "chk_drawer_review_decision"
    CHECK ("decision" IN ('Approved', 'Rejected'));
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "cash_drawer_escalation_reviews" ADD CONSTRAINT "fk_drawer_review_outlet"
    FOREIGN KEY ("tenant_id", "outlet_id") REFERENCES "outlets"("tenant_id", "id")
    ON DELETE restrict ON UPDATE cascade;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "cash_drawer_escalation_reviews" ADD CONSTRAINT "fk_drawer_review_shift"
    FOREIGN KEY ("tenant_id", "outlet_id", "shift_id") REFERENCES "cash_drawer_shifts"("tenant_id", "outlet_id", "id")
    ON DELETE restrict ON UPDATE cascade;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "cash_drawer_escalation_reviews" ADD CONSTRAINT "fk_drawer_review_closing_staff"
    FOREIGN KEY ("tenant_id", "closing_staff_id") REFERENCES "staff_users"("tenant_id", "id")
    ON DELETE restrict ON UPDATE cascade;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "cash_drawer_escalation_reviews" ADD CONSTRAINT "fk_drawer_review_reviewer_staff"
    FOREIGN KEY ("tenant_id", "reviewer_staff_id") REFERENCES "staff_users"("tenant_id", "id")
    ON DELETE restrict ON UPDATE cascade;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "cash_drawer_escalation_reviews" ADD CONSTRAINT "fk_drawer_review_notification"
    FOREIGN KEY ("tenant_id", "outlet_id", "notification_id") REFERENCES "financial_escalation_notifications"("tenant_id", "outlet_id", "id")
    ON DELETE restrict ON UPDATE cascade;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "idx_drawer_reviews_shift"
  ON "cash_drawer_escalation_reviews" ("tenant_id", "outlet_id", "shift_id");--> statement-breakpoint

-- 3. Append-Only Immutability Trigger for cash_drawer_escalation_reviews
CREATE OR REPLACE FUNCTION fn_prevent_cash_drawer_escalation_reviews_mutation()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'cash_drawer_escalation_reviews is append-only: UPDATE and DELETE forbidden' USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_prevent_cash_drawer_escalation_reviews_mutation ON "cash_drawer_escalation_reviews";--> statement-breakpoint
CREATE TRIGGER trg_prevent_cash_drawer_escalation_reviews_mutation
BEFORE UPDATE OR DELETE ON "cash_drawer_escalation_reviews"
FOR EACH ROW EXECUTE FUNCTION fn_prevent_cash_drawer_escalation_reviews_mutation();--> statement-breakpoint

-- 4. Seed RBAC permissions
INSERT INTO "permissions" ("id", "name", "category", "description") VALUES
  ('pos.cash_drawer.escalation_review', 'Review Drawer Escalation', 'pos', 'Review, approve, or reject cash drawer variance escalations'),
  ('pos.notifications.manage', 'Manage Financial Alerts', 'reports', 'View, retry, and acknowledge durable financial escalation alerts')
ON CONFLICT ("id") DO NOTHING;--> statement-breakpoint

-- 5. Enable and FORCE Row Level Security
ALTER TABLE "financial_escalation_notifications" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "financial_escalation_notifications" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation_policy" ON "financial_escalation_notifications";--> statement-breakpoint
CREATE POLICY "tenant_isolation_policy" ON "financial_escalation_notifications"
  AS RESTRICTIVE USING ("tenant_id"::text = current_setting('app.current_tenant_id', true));--> statement-breakpoint

ALTER TABLE "cash_drawer_escalation_reviews" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cash_drawer_escalation_reviews" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation_policy" ON "cash_drawer_escalation_reviews";--> statement-breakpoint
CREATE POLICY "tenant_isolation_policy" ON "cash_drawer_escalation_reviews"
  AS RESTRICTIVE USING ("tenant_id"::text = current_setting('app.current_tenant_id', true));--> statement-breakpoint

-- 6. Grant Least-Privilege Access to asso_app_user
DO $$ BEGIN
  GRANT SELECT, INSERT, UPDATE ON "financial_escalation_notifications" TO asso_app_user;
  GRANT SELECT, INSERT ON "cash_drawer_escalation_reviews" TO asso_app_user;
EXCEPTION
  WHEN undefined_object THEN null;
END $$;

