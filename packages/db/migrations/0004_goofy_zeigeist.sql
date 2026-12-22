ALTER TABLE "staff_users" ALTER COLUMN "requires_verification" SET DEFAULT true;--> statement-breakpoint
-- PHASE 2A.2 — CORRECT LEGACY STAFF VERIFICATION DATA
-- Neither is_active nor supabase_user_id proves email verification.
-- Migration 0002 falsely set is_email_verified = true on all active staff accounts.
-- Migration 0003 only reset unmapped accounts (supabase_user_id IS NULL), leaving mapped accounts falsely verified.
--
-- 1. For accounts with an independently verified phone (is_phone_verified = true):
--    Preserve legitimate phone verification provenance, but reset unproven email verification.
UPDATE "staff_users"
SET "is_email_verified" = false
WHERE "is_phone_verified" = true;--> statement-breakpoint
-- 2. For all accounts where is_phone_verified = false (both mapped and unmapped):
--    Reset unproven email verification and require explicit verification before authentication or activation.
UPDATE "staff_users"
SET "is_email_verified" = false,
    "requires_verification" = true
WHERE "is_phone_verified" = false;