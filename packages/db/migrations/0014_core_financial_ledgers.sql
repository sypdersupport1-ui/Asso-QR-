-- Migration: 0014_core_financial_ledgers.sql
-- Description: Core financial ledgers, triggers, least-privilege grants, and Row-Level Security for Phase 2E.1
-- Tables:
--   1. payments (Append-Only Financial Tender Records)
--   2. payment_void_events (Append-Only Void Event Ledger)
--   3. external_money_receipts (Unallocated Customer Money Receipts)
--   4. refund_records (Append-Only Customer Refund Ledger)
--   5. bill_adjustments (Append-Only Bill Adjustment Ledger)
--   6. external_receipt_resolution_events (Alternative 1A Multi-Event Allocation Ledger)

-- ============================================================================
-- 1. Table Creation
-- ============================================================================

-- Table 1: payments (Append-Only Financial Tender Records)
CREATE TABLE IF NOT EXISTS "payments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL,
  "outlet_id" uuid NOT NULL,
  "bill_id" uuid NOT NULL,
  "payment_method" text NOT NULL,
  "amount_paise" integer NOT NULL,
  "reference_id" text,
  "recorded_by_staff_id" uuid NOT NULL,
  "verified_by_staff_id" uuid,
  "idempotency_key" text NOT NULL,
  "recorded_at" timestamptz NOT NULL DEFAULT now(),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "uq_payments_tenant_outlet_id" UNIQUE ("tenant_id", "outlet_id", "id"),
  CONSTRAINT "uq_payments_tenant_outlet_idempotency" UNIQUE ("tenant_id", "outlet_id", "idempotency_key"),
  CONSTRAINT "fk_payments_tenant" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT,
  CONSTRAINT "fk_payments_outlet" FOREIGN KEY ("tenant_id", "outlet_id") REFERENCES "outlets"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_payments_bill" FOREIGN KEY ("tenant_id", "outlet_id", "bill_id") REFERENCES "bills"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_payments_recorded_by_staff" FOREIGN KEY ("tenant_id", "recorded_by_staff_id") REFERENCES "staff_users"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_payments_verified_by_staff" FOREIGN KEY ("tenant_id", "verified_by_staff_id") REFERENCES "staff_users"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "chk_payments_payment_method" CHECK ("payment_method" IN ('Cash', 'Card', 'UPI')),
  CONSTRAINT "chk_payments_amount_paise_positive" CHECK ("amount_paise" > 0)
);--> statement-breakpoint

-- Table 2: payment_void_events (Append-Only Void Event Ledger)
CREATE TABLE IF NOT EXISTS "payment_void_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL,
  "outlet_id" uuid NOT NULL,
  "payment_id" uuid NOT NULL,
  "bill_id" uuid NOT NULL,
  "void_reason" text NOT NULL,
  "voided_by_staff_id" uuid NOT NULL,
  "idempotency_key" text NOT NULL,
  "voided_at" timestamptz NOT NULL DEFAULT now(),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "uq_payment_void_events_payment" UNIQUE ("tenant_id", "outlet_id", "payment_id"),
  CONSTRAINT "uq_payment_void_events_idempotency" UNIQUE ("tenant_id", "outlet_id", "idempotency_key"),
  CONSTRAINT "fk_payment_void_events_tenant" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT,
  CONSTRAINT "fk_payment_void_events_outlet" FOREIGN KEY ("tenant_id", "outlet_id") REFERENCES "outlets"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_payment_void_events_payment" FOREIGN KEY ("tenant_id", "outlet_id", "payment_id") REFERENCES "payments"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_payment_void_events_bill" FOREIGN KEY ("tenant_id", "outlet_id", "bill_id") REFERENCES "bills"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_payment_void_events_staff" FOREIGN KEY ("tenant_id", "voided_by_staff_id") REFERENCES "staff_users"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "chk_payment_void_events_reason_non_empty" CHECK (length(btrim("void_reason")) > 0)
);--> statement-breakpoint

-- Table 3: external_money_receipts (Unallocated Customer Money Receipts)
CREATE TABLE IF NOT EXISTS "external_money_receipts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL,
  "outlet_id" uuid NOT NULL,
  "payment_method" text NOT NULL,
  "amount_paise" integer NOT NULL,
  "reference_id" text,
  "reported_by_staff_id" uuid NOT NULL,
  "status" text NOT NULL DEFAULT 'Unresolved',
  "resolution_kind" text,
  "resolved_by_staff_id" uuid,
  "resolved_at" timestamptz,
  "notes" text,
  "reconciled_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "uq_external_money_receipts_tenant_outlet_id" UNIQUE ("tenant_id", "outlet_id", "id"),
  CONSTRAINT "fk_external_money_receipts_tenant" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT,
  CONSTRAINT "fk_external_money_receipts_outlet" FOREIGN KEY ("tenant_id", "outlet_id") REFERENCES "outlets"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_external_money_receipts_reported_staff" FOREIGN KEY ("tenant_id", "reported_by_staff_id") REFERENCES "staff_users"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_external_money_receipts_resolved_staff" FOREIGN KEY ("tenant_id", "resolved_by_staff_id") REFERENCES "staff_users"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "chk_ext_receipts_method" CHECK ("payment_method" IN ('Cash', 'Card', 'UPI')),
  CONSTRAINT "chk_ext_receipts_amount_positive" CHECK ("amount_paise" > 0),
  CONSTRAINT "chk_ext_receipts_status" CHECK ("status" IN ('Unresolved', 'Resolved')),
  CONSTRAINT "chk_ext_receipts_resolution_kind" CHECK ("resolution_kind" IS NULL OR "resolution_kind" IN ('Refunded', 'OrderReplacement')),
  CONSTRAINT "chk_ext_receipts_coherence" CHECK (
    ("status" = 'Unresolved' AND "resolution_kind" IS NULL AND "resolved_at" IS NULL AND "resolved_by_staff_id" IS NULL)
    OR
    ("status" = 'Resolved' AND "resolution_kind" IS NOT NULL AND "resolved_at" IS NOT NULL AND "resolved_by_staff_id" IS NOT NULL)
  )
);--> statement-breakpoint

-- Table 4: refund_records (Append-Only Customer Refund Ledger)
CREATE TABLE IF NOT EXISTS "refund_records" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL,
  "outlet_id" uuid NOT NULL,
  "bill_id" uuid,
  "payment_id" uuid,
  "external_receipt_id" uuid,
  "amount_paise" integer NOT NULL,
  "reason" text NOT NULL,
  "authorized_by_staff_id" uuid NOT NULL,
  "idempotency_key" text NOT NULL,
  "recorded_at" timestamptz NOT NULL DEFAULT now(),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "uq_refund_records_tenant_outlet_id" UNIQUE ("tenant_id", "outlet_id", "id"),
  CONSTRAINT "uq_refund_records_idempotency" UNIQUE ("tenant_id", "outlet_id", "idempotency_key"),
  CONSTRAINT "chk_refund_records_source_integrity" CHECK (
    ("payment_id" IS NOT NULL AND "external_receipt_id" IS NULL AND "bill_id" IS NOT NULL)
    OR
    ("payment_id" IS NULL AND "external_receipt_id" IS NOT NULL AND "bill_id" IS NULL)
  ),
  CONSTRAINT "fk_refund_records_tenant" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT,
  CONSTRAINT "fk_refund_records_outlet" FOREIGN KEY ("tenant_id", "outlet_id") REFERENCES "outlets"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_refund_records_bill" FOREIGN KEY ("tenant_id", "outlet_id", "bill_id") REFERENCES "bills"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_refund_records_payment" FOREIGN KEY ("tenant_id", "outlet_id", "payment_id") REFERENCES "payments"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_refund_records_external_receipt" FOREIGN KEY ("tenant_id", "outlet_id", "external_receipt_id") REFERENCES "external_money_receipts"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_refund_records_staff" FOREIGN KEY ("tenant_id", "authorized_by_staff_id") REFERENCES "staff_users"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "chk_refund_records_amount_paise_positive" CHECK ("amount_paise" > 0),
  CONSTRAINT "chk_refund_records_reason_non_empty" CHECK (length(btrim("reason")) > 0)
);--> statement-breakpoint

-- Table 5: bill_adjustments (Append-Only Bill Adjustment Ledger)
CREATE TABLE IF NOT EXISTS "bill_adjustments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL,
  "outlet_id" uuid NOT NULL,
  "bill_id" uuid NOT NULL,
  "adjustment_type" text NOT NULL,
  "amount_paise" integer NOT NULL,
  "reason" text,
  "authorized_by_staff_id" uuid,
  "approval_request_id" uuid,
  "idempotency_key" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "uq_bill_adjustments_tenant_outlet_id" UNIQUE ("tenant_id", "outlet_id", "id"),
  CONSTRAINT "uq_bill_adjustments_idempotency" UNIQUE ("tenant_id", "outlet_id", "idempotency_key"),
  CONSTRAINT "fk_bill_adjustments_tenant" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT,
  CONSTRAINT "fk_bill_adjustments_outlet" FOREIGN KEY ("tenant_id", "outlet_id") REFERENCES "outlets"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_bill_adjustments_bill" FOREIGN KEY ("tenant_id", "outlet_id", "bill_id") REFERENCES "bills"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_bill_adjustments_staff" FOREIGN KEY ("tenant_id", "authorized_by_staff_id") REFERENCES "staff_users"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_bill_adjustments_approval" FOREIGN KEY ("tenant_id", "approval_request_id") REFERENCES "approval_requests"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "chk_bill_adjustments_type" CHECK ("adjustment_type" IN ('SystemRoundOff', 'DiscretionaryDiscount', 'GoodwillCorrection')),
  CONSTRAINT "chk_bill_adjustments_amount_non_zero" CHECK ("amount_paise" != 0),
  CONSTRAINT "chk_bill_adjustments_auth_coherence" CHECK (
    ("adjustment_type" = 'SystemRoundOff' AND "authorized_by_staff_id" IS NULL AND ("reason" IS NULL OR "reason" = ''))
    OR
    ("adjustment_type" IN ('DiscretionaryDiscount', 'GoodwillCorrection') AND "authorized_by_staff_id" IS NOT NULL AND "reason" IS NOT NULL AND length(btrim("reason")) > 0)
  )
);--> statement-breakpoint

-- Table 6: external_receipt_resolution_events (Alternative 1A Multi-Event Allocation Ledger)
CREATE TABLE IF NOT EXISTS "external_receipt_resolution_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL,
  "outlet_id" uuid NOT NULL,
  "external_receipt_id" uuid NOT NULL,
  "resolution_kind" text NOT NULL,
  "refund_record_id" uuid,
  "replacement_order_id" uuid,
  "resolved_by_staff_id" uuid NOT NULL,
  "idempotency_key" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "uq_ext_res_refund" UNIQUE ("tenant_id", "outlet_id", "refund_record_id"),
  CONSTRAINT "uq_ext_res_replacement" UNIQUE ("tenant_id", "outlet_id", "replacement_order_id"),
  CONSTRAINT "uq_ext_res_idempotency" UNIQUE ("tenant_id", "outlet_id", "idempotency_key"),
  CONSTRAINT "fk_ext_res_tenant" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT,
  CONSTRAINT "fk_ext_res_outlet" FOREIGN KEY ("tenant_id", "outlet_id") REFERENCES "outlets"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_ext_res_external_receipt" FOREIGN KEY ("tenant_id", "outlet_id", "external_receipt_id") REFERENCES "external_money_receipts"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_ext_res_refund_record" FOREIGN KEY ("tenant_id", "outlet_id", "refund_record_id") REFERENCES "refund_records"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_ext_res_replacement_order" FOREIGN KEY ("tenant_id", "outlet_id", "replacement_order_id") REFERENCES "orders"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_ext_res_staff" FOREIGN KEY ("tenant_id", "resolved_by_staff_id") REFERENCES "staff_users"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "chk_ext_res_kind" CHECK ("resolution_kind" IN ('Refunded', 'OrderReplacement')),
  CONSTRAINT "chk_ext_res_target_populated" CHECK (
    ("refund_record_id" IS NOT NULL AND "replacement_order_id" IS NULL)
    OR
    ("refund_record_id" IS NULL AND "replacement_order_id" IS NOT NULL)
  ),
  CONSTRAINT "chk_ext_res_kind_match" CHECK (
    ("resolution_kind" = 'Refunded' AND "refund_record_id" IS NOT NULL AND "replacement_order_id" IS NULL)
    OR
    ("resolution_kind" = 'OrderReplacement' AND "replacement_order_id" IS NOT NULL AND "refund_record_id" IS NULL)
  )
);--> statement-breakpoint

-- At most one OrderReplacement event per external receipt (System Architect Review §2.2)
CREATE UNIQUE INDEX IF NOT EXISTS "uq_ext_receipt_replacement_order"
  ON "external_receipt_resolution_events" ("tenant_id", "outlet_id", "external_receipt_id")
  WHERE ("resolution_kind" = 'OrderReplacement');--> statement-breakpoint

-- ============================================================================
-- 2. Anti-Tamper & Financial Invariant Triggers
-- ============================================================================

-- Function 1: Universal Ledger Anti-Tamper Trigger
CREATE OR REPLACE FUNCTION prevent_financial_ledger_modification()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Table % is append-only: updates and deletions are strictly prohibited by financial security policy', TG_TABLE_NAME
    USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint

CREATE TRIGGER "trg_payments_immutable"
  BEFORE UPDATE OR DELETE ON "payments"
  FOR EACH ROW EXECUTE FUNCTION prevent_financial_ledger_modification();--> statement-breakpoint

CREATE TRIGGER "trg_payment_void_events_immutable"
  BEFORE UPDATE OR DELETE ON "payment_void_events"
  FOR EACH ROW EXECUTE FUNCTION prevent_financial_ledger_modification();--> statement-breakpoint

CREATE TRIGGER "trg_refund_records_immutable"
  BEFORE UPDATE OR DELETE ON "refund_records"
  FOR EACH ROW EXECUTE FUNCTION prevent_financial_ledger_modification();--> statement-breakpoint

CREATE TRIGGER "trg_bill_adjustments_immutable"
  BEFORE UPDATE OR DELETE ON "bill_adjustments"
  FOR EACH ROW EXECUTE FUNCTION prevent_financial_ledger_modification();--> statement-breakpoint

CREATE TRIGGER "trg_external_receipt_resolution_events_immutable"
  BEFORE UPDATE OR DELETE ON "external_receipt_resolution_events"
  FOR EACH ROW EXECUTE FUNCTION prevent_financial_ledger_modification();--> statement-breakpoint

-- Function 2: Option 4A — Prevent Void If Completed Refund Exists
CREATE OR REPLACE FUNCTION fn_prevent_void_if_refunded()
RETURNS TRIGGER AS $$
BEGIN
  -- Option 4A Concurrency: Acquire row-level FOR UPDATE lock on parent payment to serialize against concurrent refunds
  PERFORM 1 FROM "payments"
  WHERE "tenant_id" = NEW."tenant_id"
    AND "outlet_id" = NEW."outlet_id"
    AND "id" = NEW."payment_id"
  FOR UPDATE;

  IF EXISTS (
    SELECT 1 FROM "refund_records"
    WHERE "tenant_id" = NEW."tenant_id"
      AND "outlet_id" = NEW."outlet_id"
      AND "payment_id" = NEW."payment_id"
  ) THEN
    RAISE EXCEPTION 'Option 4A Violation: Cannot void payment % because completed refunds exist against it', NEW."payment_id"
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint

CREATE TRIGGER "trg_prevent_void_if_refunded"
  BEFORE INSERT ON "payment_void_events"
  FOR EACH ROW EXECUTE FUNCTION fn_prevent_void_if_refunded();--> statement-breakpoint

-- Function 3: Option 4A — Prevent Refund If Payment Has Been Voided
CREATE OR REPLACE FUNCTION fn_prevent_refund_if_voided()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW."payment_id" IS NOT NULL THEN
    -- Option 4A Concurrency: Acquire row-level FOR UPDATE lock on parent payment to serialize against concurrent voids
    PERFORM 1 FROM "payments"
    WHERE "tenant_id" = NEW."tenant_id"
      AND "outlet_id" = NEW."outlet_id"
      AND "id" = NEW."payment_id"
    FOR UPDATE;

    IF EXISTS (
      SELECT 1 FROM "payment_void_events"
      WHERE "tenant_id" = NEW."tenant_id"
        AND "outlet_id" = NEW."outlet_id"
        AND "payment_id" = NEW."payment_id"
    ) THEN
      RAISE EXCEPTION 'Option 4A Violation: Cannot refund payment % because it has already been voided', NEW."payment_id"
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint

CREATE TRIGGER "trg_prevent_refund_if_voided"
  BEFORE INSERT ON "refund_records"
  FOR EACH ROW EXECUTE FUNCTION fn_prevent_refund_if_voided();--> statement-breakpoint

-- Function 4: Option 3B & Policy A.1 External Receipt Refund Safeguards
CREATE OR REPLACE FUNCTION fn_check_external_receipt_refund_integrity()
RETURNS TRIGGER AS $$
DECLARE
  v_receipt_amount INTEGER;
  v_total_refunded INTEGER;
BEGIN
  IF NEW."external_receipt_id" IS NOT NULL THEN
    -- Option 3B Concurrency: Acquire row-level FOR UPDATE lock on parent receipt
    SELECT "amount_paise" INTO v_receipt_amount
    FROM "external_money_receipts"
    WHERE "tenant_id" = NEW."tenant_id"
      AND "outlet_id" = NEW."outlet_id"
      AND "id" = NEW."external_receipt_id"
    FOR UPDATE;

    IF v_receipt_amount IS NULL THEN
      RAISE EXCEPTION 'External money receipt % not found for tenant % and outlet %', NEW."external_receipt_id", NEW."tenant_id", NEW."outlet_id"
        USING ERRCODE = '23503';
    END IF;

    -- Policy A.1: Cannot refund if receipt has been resolved via OrderReplacement
    IF EXISTS (
      SELECT 1 FROM "external_receipt_resolution_events"
      WHERE "tenant_id" = NEW."tenant_id"
        AND "outlet_id" = NEW."outlet_id"
        AND "external_receipt_id" = NEW."external_receipt_id"
        AND "resolution_kind" = 'OrderReplacement'
    ) THEN
      RAISE EXCEPTION 'Policy A.1 Violation: Cannot refund external receipt % because it was resolved via OrderReplacement', NEW."external_receipt_id"
        USING ERRCODE = '23514';
    END IF;

    -- Option 3B: Aggregate refund disbursement cap calculated post-lock
    SELECT COALESCE(SUM("amount_paise"), 0) INTO v_total_refunded
    FROM "refund_records"
    WHERE "tenant_id" = NEW."tenant_id"
      AND "outlet_id" = NEW."outlet_id"
      AND "external_receipt_id" = NEW."external_receipt_id";

    IF (v_total_refunded + NEW."amount_paise") > v_receipt_amount THEN
      RAISE EXCEPTION 'Option 3B Violation: Aggregate refund disbursements (% paise) exceed original receipt tender (% paise)',
        (v_total_refunded + NEW."amount_paise"), v_receipt_amount
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint

CREATE TRIGGER "trg_check_external_receipt_refund_integrity"
  BEFORE INSERT ON "refund_records"
  FOR EACH ROW EXECUTE FUNCTION fn_check_external_receipt_refund_integrity();--> statement-breakpoint

-- Function 5: Policy A.1 Resolution Event Mutual Exclusivity Guard
CREATE OR REPLACE FUNCTION fn_prevent_mixed_resolution_events()
RETURNS TRIGGER AS $$
BEGIN
  -- Policy A.1 Concurrency: Acquire row-level FOR UPDATE lock on parent external receipt to serialize resolution events
  PERFORM 1 FROM "external_money_receipts"
  WHERE "tenant_id" = NEW."tenant_id"
    AND "outlet_id" = NEW."outlet_id"
    AND "id" = NEW."external_receipt_id"
  FOR UPDATE;

  IF NEW."resolution_kind" = 'OrderReplacement' THEN
    -- Must have zero refund resolution events and zero refund records for this receipt (Policy A.1)
    IF EXISTS (
      SELECT 1 FROM "external_receipt_resolution_events"
      WHERE "tenant_id" = NEW."tenant_id"
        AND "outlet_id" = NEW."outlet_id"
        AND "external_receipt_id" = NEW."external_receipt_id"
        AND "resolution_kind" = 'Refunded'
    ) OR EXISTS (
      SELECT 1 FROM "refund_records"
      WHERE "tenant_id" = NEW."tenant_id"
        AND "outlet_id" = NEW."outlet_id"
        AND "external_receipt_id" = NEW."external_receipt_id"
    ) THEN
      RAISE EXCEPTION 'Policy A.1 Violation: Cannot resolve receipt % as OrderReplacement when refunds exist', NEW."external_receipt_id"
        USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."resolution_kind" = 'Refunded' THEN
    -- Must have zero OrderReplacement events for this receipt (Policy A.1)
    IF EXISTS (
      SELECT 1 FROM "external_receipt_resolution_events"
      WHERE "tenant_id" = NEW."tenant_id"
        AND "outlet_id" = NEW."outlet_id"
        AND "external_receipt_id" = NEW."external_receipt_id"
        AND "resolution_kind" = 'OrderReplacement'
    ) THEN
      RAISE EXCEPTION 'Policy A.1 Violation: Cannot issue refund when receipt % was resolved as OrderReplacement', NEW."external_receipt_id"
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint

CREATE TRIGGER "trg_prevent_mixed_resolution_events"
  BEFORE INSERT ON "external_receipt_resolution_events"
  FOR EACH ROW EXECUTE FUNCTION fn_prevent_mixed_resolution_events();--> statement-breakpoint

-- Function 6: External Money Receipts State Transition & Immutability Guard
CREATE OR REPLACE FUNCTION fn_external_money_receipts_guard()
RETURNS TRIGGER AS $$
BEGIN
  -- 1. Prevent modification of immutable core intake fields
  IF OLD."id" IS DISTINCT FROM NEW."id"
     OR OLD."tenant_id" IS DISTINCT FROM NEW."tenant_id"
     OR OLD."outlet_id" IS DISTINCT FROM NEW."outlet_id"
     OR OLD."payment_method" IS DISTINCT FROM NEW."payment_method"
     OR OLD."amount_paise" IS DISTINCT FROM NEW."amount_paise"
     OR OLD."reference_id" IS DISTINCT FROM NEW."reference_id"
     OR OLD."reported_by_staff_id" IS DISTINCT FROM NEW."reported_by_staff_id"
     OR OLD."created_at" IS DISTINCT FROM NEW."created_at" THEN
    RAISE EXCEPTION 'Core external money receipt intake fields are strictly immutable'
      USING ERRCODE = '55000';
  END IF;

  -- 2. State-machine transition protection: Unresolved -> Resolved only
  IF OLD."status" = 'Resolved' AND NEW."status" IS DISTINCT FROM 'Resolved' THEN
    RAISE EXCEPTION 'Terminal state Resolved cannot be modified or reverted'
      USING ERRCODE = '55000';
  END IF;

  -- 3. Transition validation to Resolved
  IF OLD."status" = 'Unresolved' AND NEW."status" = 'Resolved' THEN
    IF NEW."resolution_kind" IS NULL OR NEW."resolved_by_staff_id" IS NULL OR NEW."resolved_at" IS NULL THEN
      RAISE EXCEPTION 'Transition to Resolved requires non-null resolution_kind, resolved_by_staff_id, and resolved_at'
        USING ERRCODE = '23502';
    END IF;

    -- 4. Policy A.1 & Option 3B validation
    IF NEW."resolution_kind" = 'OrderReplacement' THEN
      IF EXISTS (
        SELECT 1 FROM "refund_records"
        WHERE "tenant_id" = NEW."tenant_id" AND "outlet_id" = NEW."outlet_id" AND "external_receipt_id" = NEW."id"
      ) THEN
        RAISE EXCEPTION 'Policy A.1 Violation: Cannot resolve receipt as OrderReplacement when refunds have been disbursed'
          USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."resolution_kind" = 'Refunded' THEN
      IF (
        SELECT COALESCE(SUM("amount_paise"), 0) FROM "refund_records"
        WHERE "tenant_id" = NEW."tenant_id" AND "outlet_id" = NEW."outlet_id" AND "external_receipt_id" = NEW."id"
      ) > NEW."amount_paise" THEN
        RAISE EXCEPTION 'Option 3B Violation: Aggregate refund disbursements exceed original receipt tender'
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  -- 5. Immutability of resolution fields once Resolved
  IF OLD."status" = 'Resolved' AND NEW."status" = 'Resolved' THEN
    IF NEW."resolution_kind" IS DISTINCT FROM OLD."resolution_kind"
       OR NEW."resolved_by_staff_id" IS DISTINCT FROM OLD."resolved_by_staff_id"
       OR NEW."resolved_at" IS DISTINCT FROM OLD."resolved_at" THEN
      RAISE EXCEPTION 'Resolution metadata on Resolved receipts is immutable'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  -- 6. Updated at maintenance
  NEW."updated_at" = now();

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint

CREATE TRIGGER "trg_external_money_receipts_guard"
  BEFORE UPDATE ON "external_money_receipts"
  FOR EACH ROW EXECUTE FUNCTION fn_external_money_receipts_guard();--> statement-breakpoint

-- ============================================================================
-- 3. Row-Level Security (RLS) Enablement & Forced Enforcement
-- ============================================================================

ALTER TABLE "payments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

ALTER TABLE "payment_void_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payment_void_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

ALTER TABLE "external_money_receipts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "external_money_receipts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

ALTER TABLE "refund_records" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "refund_records" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

ALTER TABLE "bill_adjustments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "bill_adjustments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

ALTER TABLE "external_receipt_resolution_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "external_receipt_resolution_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

CREATE POLICY "tenant_isolation_policy" ON "payments"
  AS PERMISSIVE FOR ALL TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

CREATE POLICY "tenant_isolation_policy" ON "payment_void_events"
  AS PERMISSIVE FOR ALL TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

CREATE POLICY "tenant_isolation_policy" ON "external_money_receipts"
  AS PERMISSIVE FOR ALL TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

CREATE POLICY "tenant_isolation_policy" ON "refund_records"
  AS PERMISSIVE FOR ALL TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

CREATE POLICY "tenant_isolation_policy" ON "bill_adjustments"
  AS PERMISSIVE FOR ALL TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

CREATE POLICY "tenant_isolation_policy" ON "external_receipt_resolution_events"
  AS PERMISSIVE FOR ALL TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

-- ============================================================================
-- 4. Least-Privilege Database Role Grants & Revocations
-- ============================================================================

REVOKE ALL ON "payments", "payment_void_events", "external_money_receipts",
  "refund_records", "bill_adjustments", "external_receipt_resolution_events" FROM PUBLIC;--> statement-breakpoint

GRANT SELECT, INSERT ON "payments" TO asso_app_user;--> statement-breakpoint
GRANT SELECT, INSERT ON "payment_void_events" TO asso_app_user;--> statement-breakpoint
GRANT SELECT, INSERT ON "refund_records" TO asso_app_user;--> statement-breakpoint
GRANT SELECT, INSERT ON "bill_adjustments" TO asso_app_user;--> statement-breakpoint
GRANT SELECT, INSERT ON "external_receipt_resolution_events" TO asso_app_user;--> statement-breakpoint

GRANT SELECT, INSERT ON "external_money_receipts" TO asso_app_user;--> statement-breakpoint
GRANT UPDATE ("status", "resolution_kind", "resolved_by_staff_id", "resolved_at")
  ON "external_money_receipts" TO asso_app_user;
