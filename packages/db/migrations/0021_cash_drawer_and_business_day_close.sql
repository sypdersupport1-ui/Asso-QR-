-- ─── ASSO QR Order — Migration 0021: Cash Drawer & Business-Day Close ──────────────────────
--
-- Authority: Product Owner Directive PO-DIR-2E.5-CASH-DRAWER-MODEL-01 & PO-DIR-2E.5-IMPLEMENTATION-01
-- Scope:
--   1. Add business_day_cutoff_time to outlets table (default '04:00').
--   2. Add drawer_id to payments table (default 'DRAWER-01').
--   3. Create cash_drawer_shifts table with strict lifecycle, closure coherence, and forced RLS.
--   4. Create cash_drawer_movements append-only ledger (CASH_DROP, CASH_PAYOUT, CASH_ADDITION) with SQLSTATE 55000 trigger.
--   5. Create business_day_close_records immutable table with append-only SQLSTATE 55000 trigger.
--   6. Seed RBAC permissions for cash drawer, reporting, and day close.
--   7. Enable and FORCE Row Level Security on all new tables with restrictive tenant isolation.
--   8. Grant least-privilege permissions to asso_app_user.
-- ─────────────────────────────────────────────────────────────────────────────

-- 1. Add business_day_cutoff_time to outlets
ALTER TABLE "outlets" ADD COLUMN IF NOT EXISTS "business_day_cutoff_time" text NOT NULL DEFAULT '04:00';--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "outlets" ADD CONSTRAINT "chk_outlets_business_day_cutoff_time"
    CHECK ("business_day_cutoff_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

-- 2. Add drawer_id to payments
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "drawer_id" text NOT NULL DEFAULT 'DRAWER-01';--> statement-breakpoint

-- 3. Create cash_drawer_shifts table
CREATE TABLE IF NOT EXISTS "cash_drawer_shifts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL,
  "outlet_id" uuid NOT NULL,
  "drawer_id" text NOT NULL DEFAULT 'DRAWER-01',
  "business_date" date NOT NULL,
  "opened_by_staff_id" uuid NOT NULL,
  "opened_at" timestamp with time zone NOT NULL DEFAULT now(),
  "opening_float_paise" integer NOT NULL,
  "status" text NOT NULL DEFAULT 'Open',
  "physical_cash_paise" integer,
  "expected_cash_paise" integer,
  "cash_variance_paise" integer,
  "closed_by_staff_id" uuid,
  "closed_at" timestamp with time zone,
  "escalation_status" text NOT NULL DEFAULT 'None',
  "escalation_reason" text,
  "approver_staff_id" uuid,
  "approved_at" timestamp with time zone,
  "approval_notes" text,
  "incident_notes" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "cash_drawer_shifts" ADD CONSTRAINT "uq_cash_drawer_shifts_tenant_outlet_id"
    UNIQUE ("tenant_id", "outlet_id", "id");
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "cash_drawer_shifts" ADD CONSTRAINT "chk_cash_drawer_shifts_opening_float"
    CHECK ("opening_float_paise" >= 0);
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "cash_drawer_shifts" ADD CONSTRAINT "chk_cash_drawer_shifts_status"
    CHECK ("status" IN ('Open', 'Closed', 'ClosedWithException'));
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "cash_drawer_shifts" ADD CONSTRAINT "chk_cash_drawer_shifts_escalation_status"
    CHECK ("escalation_status" IN ('None', 'Pending', 'Approved', 'Rejected'));
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "cash_drawer_shifts" ADD CONSTRAINT "chk_cash_drawer_shifts_closure_coherence"
    CHECK (
      ("status" = 'Open' AND "physical_cash_paise" IS NULL AND "expected_cash_paise" IS NULL AND "cash_variance_paise" IS NULL AND "closed_by_staff_id" IS NULL AND "closed_at" IS NULL)
      OR
      ("status" IN ('Closed', 'ClosedWithException') AND "physical_cash_paise" IS NOT NULL AND "expected_cash_paise" IS NOT NULL AND "cash_variance_paise" IS NOT NULL AND "closed_by_staff_id" IS NOT NULL AND "closed_at" IS NOT NULL)
    );
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "cash_drawer_shifts" ADD CONSTRAINT "fk_cash_drawer_shifts_outlet"
    FOREIGN KEY ("tenant_id", "outlet_id") REFERENCES "outlets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "cash_drawer_shifts" ADD CONSTRAINT "fk_cash_drawer_shifts_opened_by"
    FOREIGN KEY ("tenant_id", "opened_by_staff_id") REFERENCES "staff_users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "cash_drawer_shifts" ADD CONSTRAINT "fk_cash_drawer_shifts_closed_by"
    FOREIGN KEY ("tenant_id", "closed_by_staff_id") REFERENCES "staff_users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "cash_drawer_shifts" ADD CONSTRAINT "fk_cash_drawer_shifts_approver"
    FOREIGN KEY ("tenant_id", "approver_staff_id") REFERENCES "staff_users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "idx_cash_drawer_shifts_single_open"
  ON "cash_drawer_shifts" ("tenant_id", "outlet_id", "drawer_id") WHERE "status" = 'Open';--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "idx_cash_drawer_shifts_outlet_date"
  ON "cash_drawer_shifts" ("tenant_id", "outlet_id", "business_date");--> statement-breakpoint

-- 4. Create cash_drawer_movements append-only table
CREATE TABLE IF NOT EXISTS "cash_drawer_movements" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL,
  "outlet_id" uuid NOT NULL,
  "shift_id" uuid NOT NULL,
  "movement_type" text NOT NULL,
  "amount_paise" integer NOT NULL,
  "staff_id" uuid NOT NULL,
  "reason" text NOT NULL,
  "reference_id" text,
  "recorded_at" timestamp with time zone NOT NULL DEFAULT now(),
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "cash_drawer_movements" ADD CONSTRAINT "chk_cash_drawer_movements_type"
    CHECK ("movement_type" IN ('CASH_DROP', 'CASH_PAYOUT', 'CASH_ADDITION'));
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "cash_drawer_movements" ADD CONSTRAINT "chk_cash_drawer_movements_amount"
    CHECK ("amount_paise" > 0);
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "cash_drawer_movements" ADD CONSTRAINT "fk_cash_drawer_movements_shift"
    FOREIGN KEY ("tenant_id", "outlet_id", "shift_id") REFERENCES "cash_drawer_shifts"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "cash_drawer_movements" ADD CONSTRAINT "fk_cash_drawer_movements_staff"
    FOREIGN KEY ("tenant_id", "staff_id") REFERENCES "staff_users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "idx_cash_drawer_movements_shift"
  ON "cash_drawer_movements" ("tenant_id", "outlet_id", "shift_id");--> statement-breakpoint

-- 5. Create business_day_close_records immutable table
CREATE TABLE IF NOT EXISTS "business_day_close_records" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL,
  "outlet_id" uuid NOT NULL,
  "business_date" date NOT NULL,
  "closed_by_staff_id" uuid NOT NULL,
  "closed_at" timestamp with time zone NOT NULL DEFAULT now(),
  "cutoff_time" text NOT NULL,
  "outlet_timezone" text NOT NULL,
  "tender_summary" jsonb NOT NULL,
  "cash_drawer_summary" jsonb NOT NULL,
  "carried_forward_sessions" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "carried_forward_bills" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "exceptions_summary" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "status" text NOT NULL DEFAULT 'Closed',
  "escalation_status" text NOT NULL DEFAULT 'None',
  "approver_staff_id" uuid,
  "approved_at" timestamp with time zone,
  "notes" text,
  "idempotency_key" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "business_day_close_records" ADD CONSTRAINT "uq_business_day_close_records_date"
    UNIQUE ("tenant_id", "outlet_id", "business_date");
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "business_day_close_records" ADD CONSTRAINT "uq_business_day_close_records_idempotency"
    UNIQUE ("tenant_id", "outlet_id", "idempotency_key");
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "business_day_close_records" ADD CONSTRAINT "chk_business_day_close_status"
    CHECK ("status" IN ('Closed', 'ClosedWithException'));
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "business_day_close_records" ADD CONSTRAINT "fk_business_day_close_outlet"
    FOREIGN KEY ("tenant_id", "outlet_id") REFERENCES "outlets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "business_day_close_records" ADD CONSTRAINT "fk_business_day_close_closed_by"
    FOREIGN KEY ("tenant_id", "closed_by_staff_id") REFERENCES "staff_users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "business_day_close_records" ADD CONSTRAINT "fk_business_day_close_approver"
    FOREIGN KEY ("tenant_id", "approver_staff_id") REFERENCES "staff_users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "idx_business_day_close_outlet_date"
  ON "business_day_close_records" ("tenant_id", "outlet_id", "business_date");--> statement-breakpoint

-- 6. Immutability Triggers (SQLSTATE 55000)
CREATE OR REPLACE FUNCTION fn_prevent_cash_drawer_movements_mutation()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'cash_drawer_movements is append-only: mutations forbidden' USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_prevent_cash_drawer_movements_mutation ON "cash_drawer_movements";--> statement-breakpoint
CREATE TRIGGER trg_prevent_cash_drawer_movements_mutation
BEFORE UPDATE OR DELETE ON "cash_drawer_movements"
FOR EACH ROW EXECUTE FUNCTION fn_prevent_cash_drawer_movements_mutation();--> statement-breakpoint

CREATE OR REPLACE FUNCTION fn_prevent_closed_cash_drawer_shifts_mutation()
RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'cash_drawer_shifts cannot be deleted' USING ERRCODE = '55000';
  END IF;
  IF OLD.status IN ('Closed', 'ClosedWithException') THEN
    IF OLD.status = 'ClosedWithException' AND NEW.escalation_status IS DISTINCT FROM OLD.escalation_status THEN
      IF NEW.status = 'Closed' OR NEW.status = OLD.status THEN
        RETURN NEW;
      END IF;
    END IF;
    RAISE EXCEPTION 'Closed cash_drawer_shifts is immutable: financial mutations forbidden' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_prevent_closed_cash_drawer_shifts_mutation ON "cash_drawer_shifts";--> statement-breakpoint
CREATE TRIGGER trg_prevent_closed_cash_drawer_shifts_mutation
BEFORE UPDATE OR DELETE ON "cash_drawer_shifts"
FOR EACH ROW EXECUTE FUNCTION fn_prevent_closed_cash_drawer_shifts_mutation();--> statement-breakpoint

CREATE OR REPLACE FUNCTION fn_prevent_business_day_close_records_mutation()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'business_day_close_records is immutable: mutations forbidden' USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_prevent_business_day_close_records_mutation ON "business_day_close_records";--> statement-breakpoint
CREATE TRIGGER trg_prevent_business_day_close_records_mutation
BEFORE UPDATE OR DELETE ON "business_day_close_records"
FOR EACH ROW EXECUTE FUNCTION fn_prevent_business_day_close_records_mutation();--> statement-breakpoint

-- 7. Seed RBAC permissions
INSERT INTO "permissions" ("id", "name", "category", "description") VALUES
  ('pos.cash_drawer.open', 'Open Cash Drawer', 'pos', 'Open a cash drawer shift with starting float'),
  ('pos.cash_drawer.move', 'Record Cash Movement', 'pos', 'Record cash drops, payouts, and additions'),
  ('pos.cash_drawer.close', 'Close Cash Drawer', 'pos', 'Close a cash drawer shift and balance cash'),
  ('pos.cash_drawer.escalation_approve', 'Approve Drawer Escalation', 'pos', 'Approve cash drawer close exceeding variance threshold'),
  ('pos.reports.view', 'View POS Reports', 'reports', 'View daily POS tender summaries, void/write-off audits, and unallocated receipt aging'),
  ('pos.day_close.execute', 'Execute Day Close', 'pos', 'Execute daily business-day close and reconcile cash drawers'),
  ('pos.day_close.escalation_approve', 'Approve Day Close Escalation', 'pos', 'Approve business-day close with variance or unresolved exceptions')
ON CONFLICT ("id") DO NOTHING;--> statement-breakpoint

-- 8. Enable and FORCE Row Level Security
ALTER TABLE "cash_drawer_shifts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cash_drawer_shifts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation_policy" ON "cash_drawer_shifts";--> statement-breakpoint
CREATE POLICY "tenant_isolation_policy" ON "cash_drawer_shifts"
  AS RESTRICTIVE USING ("tenant_id"::text = current_setting('app.current_tenant_id', true));--> statement-breakpoint

ALTER TABLE "cash_drawer_movements" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cash_drawer_movements" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation_policy" ON "cash_drawer_movements";--> statement-breakpoint
CREATE POLICY "tenant_isolation_policy" ON "cash_drawer_movements"
  AS RESTRICTIVE USING ("tenant_id"::text = current_setting('app.current_tenant_id', true));--> statement-breakpoint

ALTER TABLE "business_day_close_records" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "business_day_close_records" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation_policy" ON "business_day_close_records";--> statement-breakpoint
CREATE POLICY "tenant_isolation_policy" ON "business_day_close_records"
  AS RESTRICTIVE USING ("tenant_id"::text = current_setting('app.current_tenant_id', true));--> statement-breakpoint

-- 9. Grant Least-Privilege Access to asso_app_user
DO $$ BEGIN
  GRANT SELECT, INSERT, UPDATE ON "cash_drawer_shifts" TO asso_app_user;
  GRANT SELECT, INSERT ON "cash_drawer_movements" TO asso_app_user;
  GRANT SELECT, INSERT ON "business_day_close_records" TO asso_app_user;
EXCEPTION
  WHEN undefined_object THEN null;
END $$;
