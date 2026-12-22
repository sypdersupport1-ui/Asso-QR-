-- PHASE 2A.3 — FINAL VERIFICATION STATE CONSISTENCY
-- Migration 0003 set requires_verification = true on unmapped accounts.
-- Migration 0004 preserved is_phone_verified = true, but did not clear requires_verification for phone-verified accounts.
--
-- 1. For accounts with independently verified phone status (is_phone_verified = true):
--    - Preserve is_phone_verified = true.
--    - Reset unproven email flag to false.
--    - Set requires_verification = false so legitimately phone-verified accounts can authenticate.
UPDATE "staff_users"
SET "is_email_verified" = false,
    "requires_verification" = false
WHERE "is_phone_verified" = true;--> statement-breakpoint
-- 2. For accounts without independently verified phone status (is_phone_verified = false):
--    - Keep is_email_verified = false.
--    - Keep requires_verification = true.
--    - Do not infer verification from is_active or supabase_user_id mapping.
UPDATE "staff_users"
SET "is_email_verified" = false,
    "requires_verification" = true
WHERE "is_phone_verified" = false;