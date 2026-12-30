-- Proposed Migration 0035: Cinema SeatDelivery independent recipient acceptance state
-- Adds orders.delivery_assignment_accepted_at without altering 0034 or existing order rows.

ALTER TABLE "orders"
  ADD COLUMN IF NOT EXISTS "delivery_assignment_accepted_at" timestamp with time zone;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_orders_delivery_assignment_pending"
  ON "orders" ("tenant_id", "outlet_id", "assigned_delivery_staff_id")
  WHERE "assigned_delivery_staff_id" IS NOT NULL AND "delivery_assignment_accepted_at" IS NULL;
--> statement-breakpoint
GRANT UPDATE ("delivery_assignment_accepted_at")
  ON "orders"
  TO "asso_app_user";
