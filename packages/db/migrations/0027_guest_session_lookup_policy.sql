-- Migration 0027: Guest Session Lookup Policy & Security Hardening
-- Authority: Product Owner Authorization under Task 1.6.2, DECISION MIGRATION 0027, DEC-023, SP-11, Q-SP11A
-- Preflight: PostgreSQL 15+ / PGlite. Staged zero-downtime rollout.

-- 1. Add activity and absolute lifetime tracking columns (nullable initially to allow true historical backfill)
ALTER TABLE "guest_sessions"
  ADD COLUMN IF NOT EXISTS "last_activity_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "absolute_expires_at" timestamp with time zone;
--> statement-breakpoint

-- 2. Backfill existing rows strictly from original created_at and idle-expiry lifecycle
-- Requirements (Task 1.6.2 §1):
-- - Do not extend existing session expiry.
-- - Do not extend the 6h absolute lifetime (absolute_expires_at = created_at + 6 hours).
-- - Derive backward-compatible last_activity_at from existing expires_at:
--   Since expires_at was originally computed as (last_refresh_at + 2 hours),
--   last_activity_at is derived backward as GREATEST(created_at, expires_at - INTERVAL '2 hours').
-- - Existing idle expiry is preserved unless it exceeds the absolute 6-hour boundary (LEAST).
-- - last_activity_at is clamped to not exceed expires_at.
UPDATE "guest_sessions"
SET "absolute_expires_at" = COALESCE("absolute_expires_at", "created_at" + INTERVAL '6 hours'),
    "expires_at" = LEAST("expires_at", "created_at" + INTERVAL '6 hours'),
    "last_activity_at" = COALESCE(
      "last_activity_at",
      LEAST(
        LEAST("expires_at", "created_at" + INTERVAL '6 hours'),
        GREATEST("created_at", "expires_at" - INTERVAL '2 hours')
      )
    )
WHERE "last_activity_at" IS NULL OR "absolute_expires_at" IS NULL;
--> statement-breakpoint

-- 3. Set NOT NULL constraints and defaults for future sessions
ALTER TABLE "guest_sessions"
  ALTER COLUMN "last_activity_at" SET DEFAULT now(),
  ALTER COLUMN "last_activity_at" SET NOT NULL,
  ALTER COLUMN "absolute_expires_at" SET DEFAULT (now() + INTERVAL '6 hours'),
  ALTER COLUMN "absolute_expires_at" SET NOT NULL;
--> statement-breakpoint

-- 4. Lifetime integrity check constraint (Task 1.6.2 §2, Task 1.6.3 §1)
-- Enforces all 5 database-level invariants:
-- 1) absolute_expires_at >= created_at
-- 2) absolute_expires_at <= created_at + INTERVAL '6 hours'
-- 3) expires_at <= absolute_expires_at
-- 4) last_activity_at <= expires_at
-- 5) expires_at <= last_activity_at + INTERVAL '2 hours'
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_guest_sessions_lifetime_bounds'
  ) THEN
    ALTER TABLE "guest_sessions"
      ADD CONSTRAINT "chk_guest_sessions_lifetime_bounds"
      CHECK (
        "absolute_expires_at" >= "created_at"
        AND "absolute_expires_at" <= "created_at" + INTERVAL '6 hours'
        AND "expires_at" <= "absolute_expires_at"
        AND "last_activity_at" <= "expires_at"
        AND "expires_at" <= "last_activity_at" + INTERVAL '2 hours'
      );
  END IF;
END $$;
--> statement-breakpoint

-- 5. Force Row Level Security on guest_sessions
ALTER TABLE "guest_sessions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- 6. Anonymous Guest Session Lookup RLS Policy for asso_app_user
-- Permits SELECT without prior tenant context ONLY for:
-- a) tenant context is initially unset
-- b) exact SHA-256 token hash match in app.current_guest_session_token_hash
-- c) unexpired session (expires_at > now())
DROP POLICY IF EXISTS "guest_sessions_auth_lookup_policy" ON "guest_sessions";
--> statement-breakpoint
CREATE POLICY "guest_sessions_auth_lookup_policy" ON "guest_sessions"
  AS PERMISSIVE
  FOR SELECT
  TO asso_app_user
  USING (
    NULLIF(current_setting('app.current_tenant_id', true), '') IS NULL
    AND "token_hash" = NULLIF(current_setting('app.current_guest_session_token_hash', true), '')
    AND "expires_at" > now()
  );
--> statement-breakpoint

-- 7. Least-privilege grant for asso_app_user on guest_sessions
-- Revoke broad table-level UPDATE and re-grant column-level UPDATE on mutable lifecycle fields only
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
    REVOKE UPDATE ON "guest_sessions" FROM asso_app_user;
    GRANT SELECT, INSERT ON "guest_sessions" TO asso_app_user;
    GRANT UPDATE ("expires_at", "last_activity_at") ON "guest_sessions" TO asso_app_user;
  END IF;
END $$;
