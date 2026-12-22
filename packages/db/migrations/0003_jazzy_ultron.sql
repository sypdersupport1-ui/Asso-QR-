ALTER TABLE "staff_users" DROP CONSTRAINT "chk_staff_users_verified_identifier";--> statement-breakpoint
ALTER TABLE "staff_users" ADD COLUMN "requires_verification" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Revert false email verification backfill from migration 0002.
-- Accounts with unknown verification status are represented honestly as requiring verification.
UPDATE "staff_users"
SET "is_email_verified" = false,
    "is_phone_verified" = false,
    "requires_verification" = true
WHERE "is_active" = true AND "supabase_user_id" IS NULL;--> statement-breakpoint
ALTER TABLE "staff_users" ADD CONSTRAINT "chk_staff_users_verified_identifier" CHECK (NOT is_active OR (is_email_verified = true OR is_phone_verified = true OR requires_verification = true));