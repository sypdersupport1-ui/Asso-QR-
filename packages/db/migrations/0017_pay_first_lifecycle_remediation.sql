-- Migration: 0017_pay_first_lifecycle_remediation.sql
-- Directive Authority: PO-DIR-2E.4B-REMEDIATION-01
-- Scope: Fixes DEF-2E.4B-01 through DEF-2E.4B-05, Genuine Refunds, and Capture Routing Integrity
--
-- 1. Order-scoped payment intent idempotency and request fingerprinting (DEF-2E.4B-05)
-- 2. Dedicated order_payment_refunds table for pre-bill gateway refunds (Directive §7)
-- 3. Dedicated order_capture_external_receipt_allocations table (Directive §8)
-- 4. Update order_hold_events check constraint for refund and routing lifecycles
-- 5. Row-Level Security and anti-tamper triggers
-- 6. Role grants to asso_app_user

-- 1. Payment Intents Idempotency Scoping
ALTER TABLE "payment_intents" DROP CONSTRAINT "uq_payment_intents_idempotency";--> statement-breakpoint
ALTER TABLE "payment_intents" ADD COLUMN "request_hash" text;--> statement-breakpoint
ALTER TABLE "payment_intents" ADD CONSTRAINT "uq_payment_intents_order_idempotency" UNIQUE("tenant_id", "outlet_id", "order_id", "idempotency_key");--> statement-breakpoint

-- 2. Create order_payment_refunds table
CREATE TABLE "order_payment_refunds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"order_payment_capture_id" uuid,
	"payment_intent_id" uuid,
	"amount_paise" integer NOT NULL,
	"currency" text DEFAULT 'INR' NOT NULL,
	"provider" text NOT NULL,
	"provider_refund_id" text,
	"status" text DEFAULT 'Pending' NOT NULL,
	"reason" text NOT NULL,
	"authorized_by_staff_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"confirmed_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	CONSTRAINT "uq_order_payment_refunds_tenant_outlet_id" UNIQUE("tenant_id", "outlet_id", "id"),
	CONSTRAINT "uq_order_payment_refunds_idempotency" UNIQUE("tenant_id", "outlet_id", "idempotency_key"),
	CONSTRAINT "chk_order_payment_refunds_amount_positive" CHECK (amount_paise > 0),
	CONSTRAINT "chk_order_payment_refunds_status" CHECK (status IN ('Pending', 'Confirmed', 'Failed'))
);--> statement-breakpoint

CREATE INDEX "idx_order_payment_refunds_order" ON "order_payment_refunds" USING btree ("tenant_id", "outlet_id", "order_id");--> statement-breakpoint
CREATE INDEX "idx_order_payment_refunds_status" ON "order_payment_refunds" USING btree ("tenant_id", "outlet_id", "status");--> statement-breakpoint

ALTER TABLE "order_payment_refunds" ADD CONSTRAINT "order_payment_refunds_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_payment_refunds" ADD CONSTRAINT "order_payment_refunds_tenant_id_outlet_id_outlets_tenant_id_id_fk" FOREIGN KEY ("tenant_id", "outlet_id") REFERENCES "public"."outlets"("tenant_id", "id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_payment_refunds" ADD CONSTRAINT "order_payment_refunds_tenant_id_outlet_id_order_id_orders_fk" FOREIGN KEY ("tenant_id", "outlet_id", "order_id") REFERENCES "public"."orders"("tenant_id", "outlet_id", "id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_payment_refunds" ADD CONSTRAINT "order_payment_refunds_tenant_id_auth_staff_fk" FOREIGN KEY ("tenant_id", "authorized_by_staff_id") REFERENCES "public"."staff_users"("tenant_id", "id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint

-- 3. Create order_capture_external_receipt_allocations table
CREATE TABLE "order_capture_external_receipt_allocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"order_payment_capture_id" uuid NOT NULL,
	"external_receipt_id" uuid NOT NULL,
	"allocated_amount_paise" integer NOT NULL,
	"routed_by_staff_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_order_capture_routing_single" UNIQUE("tenant_id", "order_payment_capture_id"),
	CONSTRAINT "chk_order_capture_alloc_amount_positive" CHECK (allocated_amount_paise > 0)
);--> statement-breakpoint

CREATE INDEX "idx_capture_allocations_receipt" ON "order_capture_external_receipt_allocations" USING btree ("tenant_id", "external_receipt_id");--> statement-breakpoint
CREATE INDEX "idx_capture_allocations_order" ON "order_capture_external_receipt_allocations" USING btree ("tenant_id", "outlet_id", "order_id");--> statement-breakpoint

ALTER TABLE "order_capture_external_receipt_allocations" ADD CONSTRAINT "order_capture_alloc_tenant_receipt_fk" FOREIGN KEY ("tenant_id", "outlet_id", "external_receipt_id") REFERENCES "public"."external_money_receipts"("tenant_id", "outlet_id", "id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_capture_external_receipt_allocations" ADD CONSTRAINT "order_capture_alloc_tenant_staff_fk" FOREIGN KEY ("tenant_id", "routed_by_staff_id") REFERENCES "public"."staff_users"("tenant_id", "id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint

-- 4. Update order_hold_events check constraint for expanded refund and routing lifecycle
ALTER TABLE "order_hold_events" DROP CONSTRAINT "chk_order_hold_events_event_type";--> statement-breakpoint
ALTER TABLE "order_hold_events" ADD CONSTRAINT "chk_order_hold_events_event_type" CHECK (
	event_type IN (
		'InitialHoldCreated',
		'IntentAssociated',
		'ProviderProcessingConfirmed',
		'HoldExtended',
		'HoldExpired',
		'ManagerResolutionEscalated',
		'ManagerResolutionExecuted',
		'OrderReleased',
		'LatePaymentCallbackReceived',
		'RefundInitiated',
		'RefundConfirmed',
		'RefundFailed',
		'CaptureRoutedToExternalReceipt'
	)
);--> statement-breakpoint

-- 5. Anti-Tamper Triggers
CREATE OR REPLACE FUNCTION fn_order_payment_refunds_guard()
RETURNS trigger AS $$
BEGIN
	IF TG_OP = 'DELETE' THEN
		RAISE EXCEPTION 'Hard deletion forbidden on order_payment_refunds ledger (SQLSTATE: 55000)'
			USING ERRCODE = '55000';
	END IF;
	IF TG_OP = 'UPDATE' THEN
		IF OLD.status IN ('Confirmed', 'Failed') THEN
			RAISE EXCEPTION 'Immutable terminal refund state cannot be altered (SQLSTATE: 55000)'
				USING ERRCODE = '55000';
		END IF;
		IF OLD.status = 'Pending' AND NEW.status NOT IN ('Confirmed', 'Failed') THEN
			RAISE EXCEPTION 'Invalid refund transition from Pending (SQLSTATE: 55000)'
				USING ERRCODE = '55000';
		END IF;
		IF OLD.amount_paise != NEW.amount_paise OR OLD.order_id != NEW.order_id OR OLD.tenant_id != NEW.tenant_id THEN
			RAISE EXCEPTION 'Core financial parameters on refund request cannot be mutated (SQLSTATE: 55000)'
				USING ERRCODE = '55000';
		END IF;
	END IF;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint

CREATE TRIGGER trg_order_payment_refunds_guard
BEFORE UPDATE OR DELETE ON "order_payment_refunds"
FOR EACH ROW EXECUTE FUNCTION fn_order_payment_refunds_guard();--> statement-breakpoint

CREATE OR REPLACE FUNCTION fn_order_capture_allocations_immutable_guard()
RETURNS trigger AS $$
BEGIN
	RAISE EXCEPTION 'Ledger order_capture_external_receipt_allocations is append-only: updates and deletes forbidden (SQLSTATE: 55000)'
		USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint

CREATE TRIGGER trg_order_capture_allocations_guard
BEFORE UPDATE OR DELETE ON "order_capture_external_receipt_allocations"
FOR EACH ROW EXECUTE FUNCTION fn_order_capture_allocations_immutable_guard();--> statement-breakpoint

-- 6. Row-Level Security
ALTER TABLE "order_payment_refunds" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "order_payment_refunds" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

CREATE POLICY "order_payment_refunds_tenant_isolation" ON "order_payment_refunds"
AS RESTRICTIVE
FOR ALL
TO PUBLIC
USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

ALTER TABLE "order_capture_external_receipt_allocations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "order_capture_external_receipt_allocations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

CREATE POLICY "order_capture_allocations_tenant_isolation" ON "order_capture_external_receipt_allocations"
AS RESTRICTIVE
FOR ALL
TO PUBLIC
USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

-- 7. Grant least-privilege permissions
GRANT SELECT, INSERT, UPDATE ON "order_payment_refunds" TO asso_app_user;--> statement-breakpoint
GRANT SELECT, INSERT ON "order_capture_external_receipt_allocations" TO asso_app_user;
