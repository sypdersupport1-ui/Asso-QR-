-- Migration: 0019_external_receipt_reversals.sql
-- Directive Authority: PO-DIR-2E.4A-2-IMPLEMENTATION
-- Scope: Implements dedicated immutable external_receipt_reversals ledger for Post-Settlement Decision C3

-- 1. Table Creation
CREATE TABLE IF NOT EXISTS "external_receipt_reversals" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL,
  "outlet_id" uuid NOT NULL,
  "original_receipt_id" uuid NOT NULL,
  "replacement_order_id" uuid NOT NULL,
  "bill_id" uuid NOT NULL,
  "payment_id" uuid NOT NULL,
  "reinstated_receipt_id" uuid NOT NULL,
  "amount_paise" integer NOT NULL,
  "resolution_route" text NOT NULL DEFAULT 'RestoreUnallocatedBalance',
  "reversed_by_staff_id" uuid NOT NULL,
  "customer_preference" text NOT NULL,
  "reason" text NOT NULL,
  "idempotency_key" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "uq_external_receipt_reversals_tenant_outlet_id" UNIQUE ("tenant_id", "outlet_id", "id"),
  CONSTRAINT "uq_external_receipt_reversals_idempotency" UNIQUE ("tenant_id", "outlet_id", "idempotency_key"),
  CONSTRAINT "chk_ext_receipt_reversals_amount_positive" CHECK ("amount_paise" > 0),
  CONSTRAINT "chk_ext_receipt_reversals_route" CHECK ("resolution_route" IN ('RestoreUnallocatedBalance', 'OriginalChannelRefund')),
  CONSTRAINT "chk_ext_receipt_reversals_reason_non_empty" CHECK (length(btrim("reason")) > 0),
  CONSTRAINT "chk_ext_receipt_reversals_pref_non_empty" CHECK (length(btrim("customer_preference")) > 0),
  CONSTRAINT "fk_ext_rev_tenant" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT,
  CONSTRAINT "fk_ext_rev_outlet" FOREIGN KEY ("tenant_id", "outlet_id") REFERENCES "outlets"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_ext_rev_orig_receipt" FOREIGN KEY ("tenant_id", "outlet_id", "original_receipt_id") REFERENCES "external_money_receipts"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_ext_rev_reinstated_receipt" FOREIGN KEY ("tenant_id", "outlet_id", "reinstated_receipt_id") REFERENCES "external_money_receipts"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_ext_rev_bill" FOREIGN KEY ("tenant_id", "outlet_id", "bill_id") REFERENCES "bills"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_ext_rev_payment" FOREIGN KEY ("tenant_id", "outlet_id", "payment_id") REFERENCES "payments"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_ext_rev_order" FOREIGN KEY ("tenant_id", "outlet_id", "replacement_order_id") REFERENCES "orders"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_ext_rev_staff" FOREIGN KEY ("tenant_id", "reversed_by_staff_id") REFERENCES "staff_users"("tenant_id", "id") ON DELETE RESTRICT
);--> statement-breakpoint

-- 2. Indexes
CREATE INDEX IF NOT EXISTS "idx_ext_receipt_reversals_orig_receipt" ON "external_receipt_reversals" USING btree ("tenant_id", "outlet_id", "original_receipt_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ext_receipt_reversals_payment" ON "external_receipt_reversals" USING btree ("tenant_id", "outlet_id", "payment_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ext_receipt_reversals_bill" ON "external_receipt_reversals" USING btree ("tenant_id", "outlet_id", "bill_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ext_receipt_reversals_order" ON "external_receipt_reversals" USING btree ("tenant_id", "outlet_id", "replacement_order_id");--> statement-breakpoint

-- 3. Append-Only Immutability Guard Function & Trigger (SQLSTATE 55000)
CREATE OR REPLACE FUNCTION fn_external_receipt_reversals_immutable_guard()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Ledger external_receipt_reversals is append-only: updates and deletes forbidden (SQLSTATE: 55000)'
    USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint

CREATE TRIGGER "trg_external_receipt_reversals_immutable"
BEFORE UPDATE OR DELETE ON "external_receipt_reversals"
FOR EACH ROW EXECUTE FUNCTION fn_external_receipt_reversals_immutable_guard();--> statement-breakpoint

-- 4. Ceiling & Anti-Double-Resolution Integrity Guards
CREATE OR REPLACE FUNCTION fn_check_external_receipt_reversal_integrity()
RETURNS TRIGGER AS $$
DECLARE
  v_payment_amount INTEGER;
  v_payment_method TEXT;
  v_total_reversed INTEGER;
  v_total_refunded INTEGER;
BEGIN
  -- 1. Lock payment row to prevent race conditions
  SELECT "amount_paise", "payment_method" INTO v_payment_amount, v_payment_method
  FROM "payments"
  WHERE "tenant_id" = NEW."tenant_id"
    AND "outlet_id" = NEW."outlet_id"
    AND "id" = NEW."payment_id"
  FOR UPDATE;

  IF v_payment_amount IS NULL THEN
    RAISE EXCEPTION 'Payment record % not found for tenant % and outlet %', NEW."payment_id", NEW."tenant_id", NEW."outlet_id"
      USING ERRCODE = '23503';
  END IF;

  IF v_payment_method != 'ExternalReceipt' THEN
    RAISE EXCEPTION 'Cannot reverse non-ExternalReceipt payment % (payment_method: %)', NEW."payment_id", v_payment_method
      USING ERRCODE = '23514';
  END IF;

  -- 2. Calculate existing reversals for this payment
  SELECT COALESCE(SUM("amount_paise"), 0) INTO v_total_reversed
  FROM "external_receipt_reversals"
  WHERE "tenant_id" = NEW."tenant_id"
    AND "outlet_id" = NEW."outlet_id"
    AND "payment_id" = NEW."payment_id";

  -- 3. Calculate existing bill refunds against this payment
  SELECT COALESCE(SUM("amount_paise"), 0) INTO v_total_refunded
  FROM "refund_records"
  WHERE "tenant_id" = NEW."tenant_id"
    AND "outlet_id" = NEW."outlet_id"
    AND "payment_id" = NEW."payment_id";

  -- 4. Assert cumulative ceiling
  IF (v_total_reversed + v_total_refunded + NEW."amount_paise") > v_payment_amount THEN
    RAISE EXCEPTION 'Aggregate reversals (% paise) and refunds (% paise) exceed payment allocation (% paise)',
      (v_total_reversed + NEW."amount_paise"), v_total_refunded, v_payment_amount
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint

CREATE TRIGGER "trg_check_external_receipt_reversal_integrity"
BEFORE INSERT ON "external_receipt_reversals"
FOR EACH ROW EXECUTE FUNCTION fn_check_external_receipt_reversal_integrity();--> statement-breakpoint

-- 5. Cross-Ledger Ceiling Guard on refund_records for ExternalReceipt Payments
CREATE OR REPLACE FUNCTION fn_check_external_receipt_payment_refund_ceiling()
RETURNS TRIGGER AS $$
DECLARE
  v_payment_amount INTEGER;
  v_payment_method TEXT;
  v_total_reversed INTEGER;
  v_total_refunded INTEGER;
BEGIN
  IF NEW."payment_id" IS NOT NULL THEN
    SELECT "amount_paise", "payment_method" INTO v_payment_amount, v_payment_method
    FROM "payments"
    WHERE "tenant_id" = NEW."tenant_id"
      AND "outlet_id" = NEW."outlet_id"
      AND "id" = NEW."payment_id"
    FOR UPDATE;

    IF v_payment_method = 'ExternalReceipt' THEN
      SELECT COALESCE(SUM("amount_paise"), 0) INTO v_total_reversed
      FROM "external_receipt_reversals"
      WHERE "tenant_id" = NEW."tenant_id"
        AND "outlet_id" = NEW."outlet_id"
        AND "payment_id" = NEW."payment_id";

      SELECT COALESCE(SUM("amount_paise"), 0) INTO v_total_refunded
      FROM "refund_records"
      WHERE "tenant_id" = NEW."tenant_id"
        AND "outlet_id" = NEW."outlet_id"
        AND "payment_id" = NEW."payment_id";

      IF (v_total_reversed + v_total_refunded + NEW."amount_paise") > v_payment_amount THEN
        RAISE EXCEPTION 'Combined refunds (% paise) and reversals (% paise) exceed ExternalReceipt payment allocation (% paise)',
          (v_total_refunded + NEW."amount_paise"), v_total_reversed, v_payment_amount
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint

CREATE TRIGGER "trg_check_external_receipt_payment_refund_ceiling"
BEFORE INSERT ON "refund_records"
FOR EACH ROW EXECUTE FUNCTION fn_check_external_receipt_payment_refund_ceiling();--> statement-breakpoint

-- 6. Row-Level Security
ALTER TABLE "external_receipt_reversals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "external_receipt_reversals" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

CREATE POLICY "external_receipt_reversals_isolation" ON "external_receipt_reversals"
AS RESTRICTIVE
FOR ALL
TO PUBLIC
USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

-- 7. Role Grants
REVOKE ALL ON "external_receipt_reversals" FROM PUBLIC;--> statement-breakpoint
GRANT SELECT, INSERT ON "external_receipt_reversals" TO asso_app_user;

