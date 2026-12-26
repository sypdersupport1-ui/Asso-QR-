-- Proposed Migration 0033: Cinema SeatDelivery delivery metadata & least-privilege grants
-- Adds minimal seat-delivery confirmation metadata to orders without altering chk_orders_status_valid.

ALTER TABLE "orders"
  ADD COLUMN IF NOT EXISTS "delivered_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "delivered_by_staff_id" uuid;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'orders_tenant_id_delivered_by_staff_id_staff_users_fk'
  ) THEN
    ALTER TABLE "orders"
      ADD CONSTRAINT "orders_tenant_id_delivered_by_staff_id_staff_users_fk"
      FOREIGN KEY ("tenant_id", "delivered_by_staff_id")
      REFERENCES "staff_users" ("tenant_id", "id")
      ON DELETE RESTRICT;
  END IF;
END $$;
--> statement-breakpoint
GRANT UPDATE ("delivered_at", "delivered_by_staff_id")
  ON "orders"
  TO "asso_app_user";
