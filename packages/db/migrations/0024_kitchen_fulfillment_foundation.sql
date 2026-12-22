-- ─── ASSO QR Order — Migration 0024: Kitchen Fulfillment Foundation ─────────
--
-- Authority: Product Owner Directive PO-DIR-2F-IMPLEMENTATION-01
-- Scope:
--   1. Add unique constraint on order_lines(tenant_id, id) for composite FK integrity.
--   2. Add typed Q-091 target_order_line_id and unserved_quantity columns to bill_adjustments.
--   3. Create kitchen_stations table with station_type check.
--   4. Extend outlets with primary_kitchen_station_id and kds_handover_mode.
--   5. Create menu_item_station_routes and menu_category_station_routes for hierarchical routing.
--   6. Create kitchen_tickets (Rank 7 Locks) with status check.
--   7. Create kitchen_ticket_items (Rank 8 Locks) with commercial quantity conservation.
--   8. Create kitchen_station_event_cursors (Rank 9 Locks) for commit-ordered sequences.
--   9. Create kitchen_ticket_events append-only ledger with SQLSTATE 55000 trigger.
--  10. Create kitchen_waste_records append-only ledger with SQLSTATE 55000 trigger.
--  11. Create kds_device_tokens table for paired kitchen displays.
--  12. Create staff_operator_credentials table for Argon2id PIN verification.
--  13. Enable and force RLS on all 10 new tables with fail-closed tenant isolation.
--  14. Grant least-privilege permissions to asso_app_user.
-- ─────────────────────────────────────────────────────────────────────────────

-- 1. Unique constraint on order_lines for composite FK references
DO $$ BEGIN
  ALTER TABLE "order_lines" ADD CONSTRAINT "uq_order_lines_tenant_id" UNIQUE ("tenant_id", "id");
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

-- 2. Q-091 typed columns on bill_adjustments
ALTER TABLE "bill_adjustments"
  ADD COLUMN IF NOT EXISTS "target_order_line_id" uuid,
  ADD COLUMN IF NOT EXISTS "unserved_quantity" integer;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "bill_adjustments" ADD CONSTRAINT "chk_bill_adjustments_unserved_pair"
    CHECK (
      ("target_order_line_id" IS NULL AND "unserved_quantity" IS NULL)
      OR
      ("target_order_line_id" IS NOT NULL AND "unserved_quantity" IS NOT NULL)
    );
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "bill_adjustments" ADD CONSTRAINT "chk_bill_adjustments_unserved_qty_positive"
    CHECK ("unserved_quantity" IS NULL OR "unserved_quantity" > 0);
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "bill_adjustments" ADD CONSTRAINT "fk_bill_adjustments_order_line"
    FOREIGN KEY ("tenant_id", "target_order_line_id")
    REFERENCES "order_lines"("tenant_id", "id") ON DELETE RESTRICT;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

-- 3. kitchen_stations table
CREATE TABLE IF NOT EXISTS "kitchen_stations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL,
  "outlet_id" uuid NOT NULL,
  "station_code" text NOT NULL,
  "station_name" text NOT NULL,
  "station_type" text NOT NULL DEFAULT 'PREPARATION',
  "display_order" integer NOT NULL DEFAULT 0,
  "is_active" boolean NOT NULL DEFAULT true,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "uq_kitchen_stations_outlet_code" UNIQUE ("tenant_id", "outlet_id", "station_code"),
  CONSTRAINT "uq_kitchen_stations_tenant_outlet_id" UNIQUE ("tenant_id", "outlet_id", "id"),
  CONSTRAINT "fk_kitchen_stations_outlet" FOREIGN KEY ("tenant_id", "outlet_id")
    REFERENCES "outlets"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "chk_kitchen_stations_type" CHECK ("station_type" IN ('PREPARATION', 'EXPEDITER'))
);--> statement-breakpoint

-- 4. Extend outlets with primary_kitchen_station_id and kds_handover_mode
ALTER TABLE "outlets"
  ADD COLUMN IF NOT EXISTS "primary_kitchen_station_id" uuid,
  ADD COLUMN IF NOT EXISTS "kds_handover_mode" text NOT NULL DEFAULT 'EXPEDITER_CONTROLLED';--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "outlets" ADD CONSTRAINT "chk_outlets_kds_handover_mode"
    CHECK ("kds_handover_mode" IN ('EXPEDITER_CONTROLLED', 'STATION_DIRECT'));
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "outlets" ADD CONSTRAINT "fk_outlets_primary_kitchen_station"
    FOREIGN KEY ("tenant_id", "id", "primary_kitchen_station_id")
    REFERENCES "kitchen_stations"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

-- 5. Station routing tables
CREATE TABLE IF NOT EXISTS "menu_item_station_routes" (
  "tenant_id" uuid NOT NULL,
  "outlet_id" uuid NOT NULL,
  "menu_item_id" uuid NOT NULL,
  "station_id" uuid NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("tenant_id", "outlet_id", "menu_item_id"),
  CONSTRAINT "fk_item_route_outlet" FOREIGN KEY ("tenant_id", "outlet_id")
    REFERENCES "outlets"("tenant_id", "id") ON DELETE CASCADE,
  CONSTRAINT "fk_item_route_item" FOREIGN KEY ("tenant_id", "menu_item_id")
    REFERENCES "menu_items"("tenant_id", "id") ON DELETE CASCADE,
  CONSTRAINT "fk_item_route_station" FOREIGN KEY ("tenant_id", "outlet_id", "station_id")
    REFERENCES "kitchen_stations"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "menu_category_station_routes" (
  "tenant_id" uuid NOT NULL,
  "outlet_id" uuid NOT NULL,
  "category_id" uuid NOT NULL,
  "station_id" uuid NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("tenant_id", "outlet_id", "category_id"),
  CONSTRAINT "fk_cat_route_outlet" FOREIGN KEY ("tenant_id", "outlet_id")
    REFERENCES "outlets"("tenant_id", "id") ON DELETE CASCADE,
  CONSTRAINT "fk_cat_route_category" FOREIGN KEY ("tenant_id", "category_id")
    REFERENCES "menu_categories"("tenant_id", "id") ON DELETE CASCADE,
  CONSTRAINT "fk_cat_route_station" FOREIGN KEY ("tenant_id", "outlet_id", "station_id")
    REFERENCES "kitchen_stations"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT
);--> statement-breakpoint

-- 6. kitchen_tickets (Rank 7 Locks)
CREATE TABLE IF NOT EXISTS "kitchen_tickets" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL,
  "outlet_id" uuid NOT NULL,
  "order_id" uuid NOT NULL,
  "station_id" uuid NOT NULL,
  "ticket_sequence" integer NOT NULL,
  "business_date" date NOT NULL,
  "status" text NOT NULL DEFAULT 'New',
  "prep_started_at" timestamp with time zone,
  "ready_at" timestamp with time zone,
  "handed_over_at" timestamp with time zone,
  "terminal_at" timestamp with time zone,
  "last_actor_staff_id" uuid,
  "is_rush" boolean NOT NULL DEFAULT false,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "uq_kitchen_tickets_order_station" UNIQUE ("tenant_id", "outlet_id", "order_id", "station_id"),
  CONSTRAINT "uq_kitchen_tickets_tenant_id" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "fk_kitchen_tickets_order" FOREIGN KEY ("tenant_id", "outlet_id", "order_id")
    REFERENCES "orders"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_kitchen_tickets_station" FOREIGN KEY ("tenant_id", "outlet_id", "station_id")
    REFERENCES "kitchen_stations"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "chk_kitchen_tickets_status" CHECK ("status" IN ('New', 'Preparing', 'Ready', 'HandedOver', 'Cancelled'))
);--> statement-breakpoint

-- 7. kitchen_ticket_items (Rank 8 Locks)
CREATE TABLE IF NOT EXISTS "kitchen_ticket_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL,
  "ticket_id" uuid NOT NULL,
  "order_line_id" uuid NOT NULL,
  "item_name" text NOT NULL,
  "notes" text,
  "status" text NOT NULL DEFAULT 'New',
  "ordered_quantity" integer NOT NULL,
  "prepared_quantity" integer NOT NULL DEFAULT 0,
  "handed_over_quantity" integer NOT NULL DEFAULT 0,
  "cancelled_quantity" integer NOT NULL DEFAULT 0,
  "awaiting_fulfillment_quantity" integer NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "uq_kitchen_ticket_items_line" UNIQUE ("tenant_id", "ticket_id", "order_line_id"),
  CONSTRAINT "uq_kitchen_ticket_items_tenant_id" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "fk_ticket_items_ticket" FOREIGN KEY ("ticket_id")
    REFERENCES "kitchen_tickets"("id") ON DELETE CASCADE,
  CONSTRAINT "fk_ticket_items_line" FOREIGN KEY ("tenant_id", "order_line_id")
    REFERENCES "order_lines"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "chk_ticket_items_status" CHECK ("status" IN ('New', 'Preparing', 'Ready', 'HandedOver', 'Cancelled')),
  CONSTRAINT "chk_ticket_items_ordered_qty_positive" CHECK ("ordered_quantity" > 0),
  CONSTRAINT "chk_ticket_items_quantities_non_negative" CHECK (
    "prepared_quantity" >= 0 AND
    "handed_over_quantity" >= 0 AND
    "cancelled_quantity" >= 0 AND
    "awaiting_fulfillment_quantity" >= 0
  ),
  CONSTRAINT "chk_ticket_items_prepared_bound" CHECK (
    "prepared_quantity" <= "awaiting_fulfillment_quantity"
  ),
  CONSTRAINT "chk_ticket_items_quantity_conservation" CHECK (
    "ordered_quantity" = ("handed_over_quantity" + "cancelled_quantity" + "awaiting_fulfillment_quantity")
  )
);--> statement-breakpoint

-- 8. kitchen_station_event_cursors (Rank 9 Locks)
CREATE TABLE IF NOT EXISTS "kitchen_station_event_cursors" (
  "tenant_id" uuid NOT NULL,
  "outlet_id" uuid NOT NULL,
  "station_id" uuid NOT NULL,
  "last_sequence" bigint NOT NULL DEFAULT 0,
  "updated_at" timestamp with time zone NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT "pk_kitchen_station_event_cursors" PRIMARY KEY ("tenant_id", "outlet_id", "station_id"),
  CONSTRAINT "fk_station_cursors_outlet" FOREIGN KEY ("tenant_id", "outlet_id")
    REFERENCES "outlets"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_station_cursors_station" FOREIGN KEY ("tenant_id", "outlet_id", "station_id")
    REFERENCES "kitchen_stations"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT
);--> statement-breakpoint

-- 9. kitchen_ticket_events (Append-only Event Ledger)
CREATE TABLE IF NOT EXISTS "kitchen_ticket_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL,
  "outlet_id" uuid NOT NULL,
  "station_id" uuid NOT NULL,
  "ticket_id" uuid NOT NULL,
  "station_sequence" bigint NOT NULL,
  "event_type" text NOT NULL,
  "from_status" text NOT NULL,
  "to_status" text NOT NULL,
  "actor_staff_id" uuid NOT NULL,
  "notes" text,
  "payload" jsonb,
  "created_at" timestamp with time zone NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT "uq_ticket_events_station_seq" UNIQUE ("tenant_id", "outlet_id", "station_id", "station_sequence"),
  CONSTRAINT "fk_ticket_events_ticket" FOREIGN KEY ("ticket_id")
    REFERENCES "kitchen_tickets"("id") ON DELETE RESTRICT,
  CONSTRAINT "fk_ticket_events_station" FOREIGN KEY ("tenant_id", "outlet_id", "station_id")
    REFERENCES "kitchen_stations"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT
);--> statement-breakpoint

-- 10. kitchen_waste_records (Append-only Waste Ledger)
CREATE TABLE IF NOT EXISTS "kitchen_waste_records" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL,
  "outlet_id" uuid NOT NULL,
  "order_id" uuid NOT NULL,
  "ticket_id" uuid NOT NULL,
  "order_line_id" uuid NOT NULL,
  "ticket_item_id" uuid,
  "wasted_quantity" integer NOT NULL,
  "waste_stage" text NOT NULL,
  "waste_reason_code" text NOT NULL,
  "reported_by_staff_id" uuid NOT NULL,
  "approved_by_staff_id" uuid,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "chk_waste_quantity_positive" CHECK ("wasted_quantity" > 0),
  CONSTRAINT "chk_waste_stage_valid" CHECK ("waste_stage" IN ('PREPARING', 'READY')),
  CONSTRAINT "fk_waste_records_order" FOREIGN KEY ("tenant_id", "outlet_id", "order_id")
    REFERENCES "orders"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_waste_records_ticket" FOREIGN KEY ("ticket_id")
    REFERENCES "kitchen_tickets"("id") ON DELETE RESTRICT,
  CONSTRAINT "fk_waste_records_line" FOREIGN KEY ("tenant_id", "order_line_id")
    REFERENCES "order_lines"("tenant_id", "id") ON DELETE RESTRICT
);--> statement-breakpoint

-- 11. kds_device_tokens table
CREATE TABLE IF NOT EXISTS "kds_device_tokens" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL,
  "outlet_id" uuid NOT NULL,
  "station_id" uuid,
  "device_name" text NOT NULL,
  "device_token_hash" text NOT NULL,
  "revoked_at" timestamp with time zone,
  "last_seen_at" timestamp with time zone,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "uq_kds_device_token_hash" UNIQUE ("device_token_hash"),
  CONSTRAINT "fk_kds_device_tokens_outlet" FOREIGN KEY ("tenant_id", "outlet_id")
    REFERENCES "outlets"("tenant_id", "id") ON DELETE CASCADE,
  CONSTRAINT "fk_kds_device_tokens_station" FOREIGN KEY ("tenant_id", "outlet_id", "station_id")
    REFERENCES "kitchen_stations"("tenant_id", "outlet_id", "id") ON DELETE SET NULL
);--> statement-breakpoint

-- 12. staff_operator_credentials table
CREATE TABLE IF NOT EXISTS "staff_operator_credentials" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL,
  "staff_user_id" uuid NOT NULL,
  "pin_hash" text NOT NULL,
  "pin_salt" text NOT NULL,
  "failed_attempts" integer NOT NULL DEFAULT 0,
  "locked_until" timestamp with time zone,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "uq_staff_operator_credentials_user" UNIQUE ("tenant_id", "staff_user_id"),
  CONSTRAINT "fk_staff_operator_credentials_user" FOREIGN KEY ("tenant_id", "staff_user_id")
    REFERENCES "staff_users"("tenant_id", "id") ON DELETE CASCADE
);--> statement-breakpoint

-- 13. Performance Indexes
CREATE INDEX IF NOT EXISTS "idx_kitchen_tickets_outlet_status"
  ON "kitchen_tickets" ("tenant_id", "outlet_id", "status");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "idx_kitchen_tickets_station_status"
  ON "kitchen_tickets" ("tenant_id", "outlet_id", "station_id", "status");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "idx_kitchen_ticket_events_station_stream"
  ON "kitchen_ticket_events" ("tenant_id", "outlet_id", "station_id", "station_sequence");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "idx_kitchen_waste_records_order"
  ON "kitchen_waste_records" ("tenant_id", "outlet_id", "order_id");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "idx_kds_device_tokens_station"
  ON "kds_device_tokens" ("tenant_id", "outlet_id", "station_id");--> statement-breakpoint

-- 14. Immutability Triggers (SQLSTATE 55000)
CREATE OR REPLACE FUNCTION fn_prevent_kitchen_ticket_events_mutation()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'kitchen_ticket_events is append-only: mutations forbidden' USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_prevent_kitchen_ticket_events_mutation ON "kitchen_ticket_events";--> statement-breakpoint
CREATE TRIGGER trg_prevent_kitchen_ticket_events_mutation
BEFORE UPDATE OR DELETE ON "kitchen_ticket_events"
FOR EACH ROW EXECUTE FUNCTION fn_prevent_kitchen_ticket_events_mutation();--> statement-breakpoint

CREATE OR REPLACE FUNCTION fn_prevent_kitchen_waste_records_mutation()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'kitchen_waste_records is append-only: mutations forbidden' USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_prevent_kitchen_waste_records_mutation ON "kitchen_waste_records";--> statement-breakpoint
CREATE TRIGGER trg_prevent_kitchen_waste_records_mutation
BEFORE UPDATE OR DELETE ON "kitchen_waste_records"
FOR EACH ROW EXECUTE FUNCTION fn_prevent_kitchen_waste_records_mutation();--> statement-breakpoint

-- 15. Enable and Force Row-Level Security
ALTER TABLE "kitchen_stations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "kitchen_stations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

ALTER TABLE "menu_item_station_routes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "menu_item_station_routes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

ALTER TABLE "menu_category_station_routes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "menu_category_station_routes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

ALTER TABLE "kitchen_tickets" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "kitchen_tickets" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

ALTER TABLE "kitchen_ticket_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "kitchen_ticket_items" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

ALTER TABLE "kitchen_station_event_cursors" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "kitchen_station_event_cursors" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

ALTER TABLE "kitchen_ticket_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "kitchen_ticket_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

ALTER TABLE "kitchen_waste_records" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "kitchen_waste_records" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

ALTER TABLE "kds_device_tokens" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "kds_device_tokens" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

ALTER TABLE "staff_operator_credentials" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "staff_operator_credentials" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- 16. RLS Tenant Isolation Policies
DO $$ BEGIN
  CREATE POLICY "tenant_isolation_kitchen_stations" ON "kitchen_stations"
    FOR ALL TO asso_app_user
    USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE POLICY "tenant_isolation_menu_item_station_routes" ON "menu_item_station_routes"
    FOR ALL TO asso_app_user
    USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE POLICY "tenant_isolation_menu_category_station_routes" ON "menu_category_station_routes"
    FOR ALL TO asso_app_user
    USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE POLICY "tenant_isolation_kitchen_tickets" ON "kitchen_tickets"
    FOR ALL TO asso_app_user
    USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE POLICY "tenant_isolation_kitchen_ticket_items" ON "kitchen_ticket_items"
    FOR ALL TO asso_app_user
    USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE POLICY "tenant_isolation_kitchen_station_event_cursors" ON "kitchen_station_event_cursors"
    FOR ALL TO asso_app_user
    USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE POLICY "tenant_isolation_kitchen_ticket_events" ON "kitchen_ticket_events"
    FOR ALL TO asso_app_user
    USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE POLICY "tenant_isolation_kitchen_waste_records" ON "kitchen_waste_records"
    FOR ALL TO asso_app_user
    USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE POLICY "tenant_isolation_kds_device_tokens" ON "kds_device_tokens"
    FOR ALL TO asso_app_user
    USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE POLICY "tenant_isolation_staff_operator_credentials" ON "staff_operator_credentials"
    FOR ALL TO asso_app_user
    USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint

-- 17. Grant least-privilege permissions to asso_app_user
GRANT SELECT, INSERT, UPDATE, DELETE ON "menu_item_station_routes" TO asso_app_user;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "menu_category_station_routes" TO asso_app_user;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "kitchen_stations" TO asso_app_user;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "kitchen_tickets" TO asso_app_user;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "kitchen_ticket_items" TO asso_app_user;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "kitchen_station_event_cursors" TO asso_app_user;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "kds_device_tokens" TO asso_app_user;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "staff_operator_credentials" TO asso_app_user;--> statement-breakpoint
GRANT SELECT, INSERT ON "kitchen_ticket_events" TO asso_app_user;--> statement-breakpoint
GRANT SELECT, INSERT ON "kitchen_waste_records" TO asso_app_user;--> statement-breakpoint
GRANT UPDATE (primary_kitchen_station_id, kds_handover_mode) ON "outlets" TO asso_app_user;

