-- Proposed Migration 0034: Cinema SeatDelivery order-level delivery staff assignment
-- Adds orders.assigned_delivery_staff_id with composite tenant-safe FK and least-privilege grant.

ALTER TABLE "orders"
  ADD COLUMN IF NOT EXISTS "assigned_delivery_staff_id" uuid;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'orders_tenant_id_assigned_delivery_staff_id_staff_users_fk'
  ) THEN
    ALTER TABLE "orders"
      ADD CONSTRAINT "orders_tenant_id_assigned_delivery_staff_id_staff_users_fk"
      FOREIGN KEY ("tenant_id", "assigned_delivery_staff_id")
      REFERENCES "staff_users" ("tenant_id", "id")
      ON DELETE RESTRICT;
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_orders_assigned_delivery_staff"
  ON "orders" ("tenant_id", "outlet_id", "assigned_delivery_staff_id")
  WHERE "assigned_delivery_staff_id" IS NOT NULL;
--> statement-breakpoint
GRANT UPDATE ("assigned_delivery_staff_id")
  ON "orders"
  TO "asso_app_user";
