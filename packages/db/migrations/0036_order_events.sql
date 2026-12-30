-- Proposed Migration 0036: Dedicated append-only, tenant-isolated order_events ledger
-- Canonical order-level audit store for order and Cinema SeatDelivery lifecycle events.

CREATE TABLE IF NOT EXISTS "order_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL,
  "outlet_id" uuid NOT NULL,
  "order_id" uuid NOT NULL,
  "actor_staff_id" uuid NOT NULL,
  "event_type" text NOT NULL,
  "recipient_staff_id" uuid,
  "notes" text,
  "payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "fk_order_events_order"
    FOREIGN KEY ("tenant_id", "outlet_id", "order_id")
    REFERENCES "orders" ("tenant_id", "outlet_id", "id")
    ON DELETE RESTRICT,
  CONSTRAINT "fk_order_events_outlet"
    FOREIGN KEY ("tenant_id", "outlet_id")
    REFERENCES "outlets" ("tenant_id", "id")
    ON DELETE RESTRICT,
  CONSTRAINT "fk_order_events_actor_staff"
    FOREIGN KEY ("tenant_id", "actor_staff_id")
    REFERENCES "staff_users" ("tenant_id", "id")
    ON DELETE RESTRICT,
  CONSTRAINT "fk_order_events_recipient_staff"
    FOREIGN KEY ("tenant_id", "recipient_staff_id")
    REFERENCES "staff_users" ("tenant_id", "id")
    ON DELETE RESTRICT,
  CONSTRAINT "chk_order_events_event_type_non_empty"
    CHECK (length(btrim("event_type")) > 0),
  CONSTRAINT "chk_order_events_payload_object"
    CHECK (jsonb_typeof("payload") = 'object')
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_order_events_tenant_order_created"
  ON "order_events" ("tenant_id", "order_id", "created_at" ASC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_order_events_tenant_outlet_created"
  ON "order_events" ("tenant_id", "outlet_id", "created_at" DESC);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION fn_order_events_immutable_guard()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Table order_events is strictly append-only: UPDATE and DELETE operations are denied.'
    USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_order_events_immutable_guard ON "order_events";
--> statement-breakpoint
CREATE TRIGGER trg_order_events_immutable_guard
  BEFORE UPDATE OR DELETE ON "order_events"
  FOR EACH ROW
  EXECUTE FUNCTION fn_order_events_immutable_guard();
--> statement-breakpoint
ALTER TABLE "order_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "order_events" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation_policy" ON "order_events";
--> statement-breakpoint
CREATE POLICY "tenant_isolation_policy" ON "order_events"
  AS PERMISSIVE FOR ALL TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON "order_events" FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT ON "order_events" TO "asso_app_user";
