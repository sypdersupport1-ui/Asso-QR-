-- Migration: 0015_payment_reference_registry.sql
-- Description: Q-023 Option 3 Scope-Bounded Payment Reference Registry
-- Governed by: System Architect Review §3.2, Approval Packet Item 3, DEC-054

CREATE TABLE IF NOT EXISTS "payment_reference_registry" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "outlet_id" UUID NOT NULL,
  "payment_method" TEXT NOT NULL,
  "normalized_reference" TEXT NOT NULL,
  "first_bill_id" UUID NOT NULL,
  "current_payment_id" UUID,
  "status" TEXT NOT NULL DEFAULT 'Active',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT "uq_payment_reference_registry" 
    UNIQUE ("tenant_id", "outlet_id", "payment_method", "normalized_reference"),
  CONSTRAINT "fk_pay_ref_reg_tenant" 
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT,
  CONSTRAINT "fk_pay_ref_reg_outlet" 
    FOREIGN KEY ("tenant_id", "outlet_id") REFERENCES "outlets"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_pay_ref_reg_bill" 
    FOREIGN KEY ("tenant_id", "outlet_id", "first_bill_id") REFERENCES "bills"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_pay_ref_reg_payment" 
    FOREIGN KEY ("tenant_id", "outlet_id", "current_payment_id") REFERENCES "payments"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "chk_pay_ref_reg_method" 
    CHECK ("payment_method" IN ('Card', 'UPI')),
  CONSTRAINT "chk_pay_ref_reg_status" 
    CHECK ("status" IN ('Active', 'VoidedReleased'))
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "idx_pay_ref_reg_tenant_outlet" 
  ON "payment_reference_registry" ("tenant_id", "outlet_id");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "idx_pay_ref_reg_bill" 
  ON "payment_reference_registry" ("tenant_id", "outlet_id", "first_bill_id");--> statement-breakpoint

-- Trigger Function 1: Immutability and State Transition Guard
CREATE OR REPLACE FUNCTION fn_payment_reference_registry_guard()
RETURNS TRIGGER AS $$
BEGIN
  -- Prevent DELETE
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payment_reference_registry records are immutable and cannot be deleted'
      USING ERRCODE = '55000';
  END IF;

  -- Prevent mutation of core immutable intake columns
  IF OLD."id" IS DISTINCT FROM NEW."id"
     OR OLD."tenant_id" IS DISTINCT FROM NEW."tenant_id"
     OR OLD."outlet_id" IS DISTINCT FROM NEW."outlet_id"
     OR OLD."payment_method" IS DISTINCT FROM NEW."payment_method"
     OR OLD."normalized_reference" IS DISTINCT FROM NEW."normalized_reference"
     OR OLD."first_bill_id" IS DISTINCT FROM NEW."first_bill_id"
     OR OLD."created_at" IS DISTINCT FROM NEW."created_at" THEN
    RAISE EXCEPTION 'Core payment_reference_registry fields are strictly immutable'
      USING ERRCODE = '55000';
  END IF;

  -- Maintain updated_at timestamp
  NEW."updated_at" = now();

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint

CREATE TRIGGER "trg_payment_reference_registry_guard"
  BEFORE UPDATE OR DELETE ON "payment_reference_registry"
  FOR EACH ROW EXECUTE FUNCTION fn_payment_reference_registry_guard();--> statement-breakpoint

-- Trigger Function 2: Automated Void Synchronization from payment_void_events
CREATE OR REPLACE FUNCTION fn_sync_void_to_reference_registry()
RETURNS TRIGGER AS $$
BEGIN
  UPDATE "payment_reference_registry"
  SET "status" = 'VoidedReleased',
      "updated_at" = now()
  WHERE "tenant_id" = NEW."tenant_id"
    AND "outlet_id" = NEW."outlet_id"
    AND "current_payment_id" = NEW."payment_id"
    AND "status" = 'Active';
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint

CREATE TRIGGER "trg_sync_void_to_reference_registry"
  AFTER INSERT ON "payment_void_events"
  FOR EACH ROW EXECUTE FUNCTION fn_sync_void_to_reference_registry();--> statement-breakpoint

-- Row Level Security (RLS) Enablement & Enforcement
ALTER TABLE "payment_reference_registry" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payment_reference_registry" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

CREATE POLICY "tenant_isolation_policy" ON "payment_reference_registry"
  AS PERMISSIVE FOR ALL TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

-- Least-Privilege Grants
REVOKE ALL ON "payment_reference_registry" FROM PUBLIC;--> statement-breakpoint
GRANT SELECT, INSERT ON "payment_reference_registry" TO asso_app_user;--> statement-breakpoint
GRANT UPDATE ("current_payment_id", "status", "updated_at") 
  ON "payment_reference_registry" TO asso_app_user;--> statement-breakpoint

