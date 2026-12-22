-- Migration: 0016_pay_first_order_holds.sql
-- Directive Authority: PO-DIR-2E.4B-IMPLEMENTATION
-- Decisions: Q-020 (Option 20A), Q-021 (Option 21A), Q-090 (Option 90A with strict N = T)
--
-- 1. Alter orders table to add hold timer and manager resolution fields
-- 2. Update chk_orders_bill_binding_coherence to accommodate AwaitingPayment orders
-- 3. Create partial index for POS Manager Resolution Inbox
-- 4. Create payment_intents table
-- 5. Create order_hold_events append-only audit ledger
-- 6. Create order_payment_captures append-only pre-bill payment ledger
-- 7. Configure Row-Level Security and anti-tamper triggers
-- 8. Grant narrow least-privilege permissions including UPDATE (context_generation) on service_contexts

-- 1. Alter orders table
ALTER TABLE "orders" ADD COLUMN "expires_at" timestamp with time zone DEFAULT (now() + INTERVAL '15 minutes') NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "hold_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "hold_extension_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "needs_manager_resolution" boolean DEFAULT false NOT NULL;--> statement-breakpoint

-- 2. Update chk_orders_bill_binding_coherence
ALTER TABLE "orders" DROP CONSTRAINT "chk_orders_bill_binding_coherence";--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "chk_orders_bill_binding_coherence" CHECK (
  (status IN ('AwaitingStaffAcceptance', 'AwaitingPayment') AND bill_id IS NULL)
  OR
  (status IN ('Released', 'Completed') AND bill_id IS NOT NULL)
  OR
  (status IN ('Rejected', 'Expired', 'Cancelled'))
);--> statement-breakpoint

-- 3. Create partial index for POS Manager Resolution Inbox
CREATE INDEX "idx_orders_manager_resolution" ON "orders" USING btree ("tenant_id", "outlet_id", "created_at" DESC) WHERE "needs_manager_resolution" = TRUE;--> statement-breakpoint

-- 4. Create payment_intents table
CREATE TABLE "payment_intents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"provider_intent_id" text NOT NULL,
	"payment_method" text DEFAULT 'UPI' NOT NULL,
	"amount_paise" integer NOT NULL,
	"amount_received_paise" integer DEFAULT 0 NOT NULL,
	"currency" text DEFAULT 'INR' NOT NULL,
	"status" text DEFAULT 'Created' NOT NULL,
	"qr_data" text,
	"provider_reference" text,
	"idempotency_key" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_payment_intents_tenant_outlet_id" UNIQUE("tenant_id","outlet_id","id"),
	CONSTRAINT "uq_payment_intents_idempotency" UNIQUE("tenant_id","outlet_id","idempotency_key"),
	CONSTRAINT "chk_payment_intents_amount_positive" CHECK (amount_paise > 0),
	CONSTRAINT "chk_payment_intents_amount_received_non_negative" CHECK (amount_received_paise >= 0),
	CONSTRAINT "chk_payment_intents_status" CHECK (status IN ('Created', 'Processing', 'RequiresAction', 'Succeeded', 'PartiallyFunded', 'Failed', 'Cancelled', 'Expired'))
);--> statement-breakpoint

CREATE INDEX "idx_payment_intents_order" ON "payment_intents" USING btree ("tenant_id","outlet_id","order_id");--> statement-breakpoint
CREATE INDEX "idx_payment_intents_provider_intent" ON "payment_intents" USING btree ("tenant_id","provider","provider_intent_id");--> statement-breakpoint

ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_tenant_id_outlet_id_outlets_tenant_id_id_fk" FOREIGN KEY ("tenant_id","outlet_id") REFERENCES "public"."outlets"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_tenant_id_outlet_id_order_id_orders_tenant_id_outlet_id_id_fk" FOREIGN KEY ("tenant_id","outlet_id","order_id") REFERENCES "public"."orders"("tenant_id","outlet_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint

-- 5. Create order_hold_events table (Append-Only)
CREATE TABLE "order_hold_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"provider_intent_id" text,
	"provider_reference" text,
	"hold_until_before" timestamp with time zone,
	"hold_until_after" timestamp with time zone,
	"extension_count_before" integer DEFAULT 0 NOT NULL,
	"extension_count_after" integer DEFAULT 0 NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	"payload" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_order_hold_events_event_type" CHECK (
		event_type IN (
			'InitialHoldCreated',
			'IntentAssociated',
			'ProviderProcessingConfirmed',
			'HoldExtended',
			'HoldExpired',
			'ManagerResolutionEscalated',
			'LatePaymentCallbackReceived',
			'ManagerResolutionExecuted',
			'OrderReleased',
			'OrderCancelled'
		)
	),
	CONSTRAINT "chk_order_hold_events_actor_type" CHECK (
		actor_type IN ('system', 'customer', 'provider', 'staff')
	)
);--> statement-breakpoint

CREATE INDEX "idx_order_hold_events_order" ON "order_hold_events" USING btree ("tenant_id","outlet_id","order_id","created_at");--> statement-breakpoint

ALTER TABLE "order_hold_events" ADD CONSTRAINT "order_hold_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_hold_events" ADD CONSTRAINT "order_hold_events_tenant_id_outlet_id_outlets_tenant_id_id_fk" FOREIGN KEY ("tenant_id","outlet_id") REFERENCES "public"."outlets"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_hold_events" ADD CONSTRAINT "order_hold_events_tenant_id_outlet_id_order_id_orders_tenant_id_outlet_id_id_fk" FOREIGN KEY ("tenant_id","outlet_id","order_id") REFERENCES "public"."orders"("tenant_id","outlet_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint

-- 6. Create order_payment_captures table (Append-Only)
CREATE TABLE "order_payment_captures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"payment_intent_id" uuid,
	"amount_paise" integer NOT NULL,
	"payment_method" text NOT NULL,
	"provider" text NOT NULL,
	"provider_capture_id" text NOT NULL,
	"provider_reference" text,
	"idempotency_key" text NOT NULL,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_order_payment_captures_tenant_outlet_id" UNIQUE("tenant_id","outlet_id","id"),
	CONSTRAINT "uq_order_payment_captures_idempotency" UNIQUE("tenant_id","outlet_id","idempotency_key"),
	CONSTRAINT "chk_order_payment_captures_amount_positive" CHECK (amount_paise > 0),
	CONSTRAINT "chk_order_payment_captures_method" CHECK (payment_method IN ('Cash', 'Card', 'UPI'))
);--> statement-breakpoint

CREATE INDEX "idx_order_payment_captures_order" ON "order_payment_captures" USING btree ("tenant_id","outlet_id","order_id");--> statement-breakpoint

ALTER TABLE "order_payment_captures" ADD CONSTRAINT "order_payment_captures_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_payment_captures" ADD CONSTRAINT "order_payment_captures_tenant_id_outlet_id_outlets_tenant_id_id_fk" FOREIGN KEY ("tenant_id","outlet_id") REFERENCES "public"."outlets"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_payment_captures" ADD CONSTRAINT "order_payment_captures_tenant_id_outlet_id_order_id_orders_tenant_id_outlet_id_id_fk" FOREIGN KEY ("tenant_id","outlet_id","order_id") REFERENCES "public"."orders"("tenant_id","outlet_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_payment_captures" ADD CONSTRAINT "order_payment_captures_tenant_id_outlet_id_intent_id_fk" FOREIGN KEY ("tenant_id","outlet_id","payment_intent_id") REFERENCES "public"."payment_intents"("tenant_id","outlet_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint

-- 7. Immutability Guards for append-only tables
CREATE OR REPLACE FUNCTION fn_order_hold_events_immutable_guard()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Table order_hold_events is strictly append-only: UPDATE and DELETE operations are denied.'
    USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint

CREATE TRIGGER trg_order_hold_events_immutable_guard
BEFORE UPDATE OR DELETE ON "order_hold_events"
FOR EACH ROW
EXECUTE FUNCTION fn_order_hold_events_immutable_guard();--> statement-breakpoint

CREATE OR REPLACE FUNCTION fn_order_payment_captures_immutable_guard()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Table order_payment_captures is strictly append-only: UPDATE and DELETE operations are denied.'
    USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint

CREATE TRIGGER trg_order_payment_captures_immutable_guard
BEFORE UPDATE OR DELETE ON "order_payment_captures"
FOR EACH ROW
EXECUTE FUNCTION fn_order_payment_captures_immutable_guard();--> statement-breakpoint

-- 8. Row-Level Security
ALTER TABLE "payment_intents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payment_intents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation_policy" ON "payment_intents"
  AS PERMISSIVE FOR ALL TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

ALTER TABLE "order_hold_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "order_hold_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation_policy" ON "order_hold_events"
  AS PERMISSIVE FOR ALL TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

ALTER TABLE "order_payment_captures" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "order_payment_captures" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation_policy" ON "order_payment_captures"
  AS PERMISSIVE FOR ALL TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);--> statement-breakpoint

-- 9. Least-Privilege Grants for asso_app_user
GRANT SELECT, INSERT, UPDATE ON "payment_intents" TO asso_app_user;--> statement-breakpoint
GRANT SELECT, INSERT ON "order_hold_events" TO asso_app_user;--> statement-breakpoint
GRANT SELECT, INSERT ON "order_payment_captures" TO asso_app_user;--> statement-breakpoint

-- 10. Narrow Service-Context Permission Correction (§3.D)
GRANT UPDATE (context_generation) ON "service_contexts" TO asso_app_user;

