-- ─── ASSO QR Order — Migration 0023: Notification Delivery & Acknowledgment Separation ───
--
-- Authority: Product Owner Directive PO-DIR-2E.5-APPLICATION-INTEGRATION-AND-NOTIFICATION-REMEDIATION-01
-- Scope:
--   1. Separate external delivery state ('delivery_status') from operational review ('acknowledgment_status').
--   2. Enforce transport integrity check constraints and operational review status check constraints.
--   3. Synchronize existing financial_escalation_notifications records.
--   4. Add performance indexes for filtered queries on delivery and acknowledgment statuses.
-- ─────────────────────────────────────────────────────────────────────────────

-- 1. Add delivery_status and acknowledgment_status columns
ALTER TABLE "financial_escalation_notifications"
  ADD COLUMN IF NOT EXISTS "delivery_status" text NOT NULL DEFAULT 'Pending',
  ADD COLUMN IF NOT EXISTS "acknowledgment_status" text NOT NULL DEFAULT 'Unacknowledged';--> statement-breakpoint

-- 2. Add check constraint for delivery_status
DO $$ BEGIN
  ALTER TABLE "financial_escalation_notifications" ADD CONSTRAINT "chk_fin_notif_delivery_status"
    CHECK ("delivery_status" IN ('Pending', 'Sent', 'Delivered', 'Failed', 'InAppOnly'));
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

-- 3. Add check constraint for acknowledgment_status
DO $$ BEGIN
  ALTER TABLE "financial_escalation_notifications" ADD CONSTRAINT "chk_fin_notif_acknowledgment_status"
    CHECK ("acknowledgment_status" IN ('Unacknowledged', 'Acknowledged'));
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

-- 4. Backfill existing records
UPDATE "financial_escalation_notifications"
SET
  "acknowledgment_status" = CASE
    WHEN "status" = 'Acknowledged' OR "acknowledged_at" IS NOT NULL THEN 'Acknowledged'
    ELSE 'Unacknowledged'
  END,
  "delivery_status" = CASE
    WHEN "status" = 'Acknowledged' THEN 'Delivered'
    WHEN "status" IN ('Pending', 'Sent', 'Delivered', 'Failed') THEN "status"
    ELSE 'Pending'
  END;--> statement-breakpoint

-- 5. Add indexes for status filtering
CREATE INDEX IF NOT EXISTS "idx_fin_notif_outlet_delivery_status"
  ON "financial_escalation_notifications" ("tenant_id", "outlet_id", "delivery_status");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "idx_fin_notif_outlet_ack_status"
  ON "financial_escalation_notifications" ("tenant_id", "outlet_id", "acknowledgment_status");

