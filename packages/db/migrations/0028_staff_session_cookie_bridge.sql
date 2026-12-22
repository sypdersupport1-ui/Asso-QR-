-- Migration 0028: Staff Session Opaque HttpOnly Cookie Bridge (Option A)
-- Authority: Product Owner Decision P0-03 (OPTION A APPROVED), DEC-025
-- Preflight: PostgreSQL 15+ / PGlite. Local artifact only — do NOT execute on persistent/hosted DB without separate approval.
-- Note: Migration 0028 is reserved for staff authentication. Future SP-21 modifier migration must use 0029+.

-- 1. Add opaque cookie session token hash column (SHA-256 hex only; raw token is never persisted)
ALTER TABLE "staff_sessions"
  ADD COLUMN IF NOT EXISTS "session_token_hash" text;
--> statement-breakpoint

-- 2. Partial unique index & lookup index on non-null session_token_hash
CREATE UNIQUE INDEX IF NOT EXISTS "uq_staff_sessions_token_hash"
  ON "staff_sessions" ("session_token_hash")
  WHERE "session_token_hash" IS NOT NULL;
--> statement-breakpoint

-- 3. Format integrity constraint: SHA-256 lowercase hex (64 chars) only when populated
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_staff_sessions_token_hash_format'
  ) THEN
    ALTER TABLE "staff_sessions"
      ADD CONSTRAINT "chk_staff_sessions_token_hash_format"
      CHECK (
        "session_token_hash" IS NULL
        OR "session_token_hash" ~ '^[0-9a-f]{64}$'
      );
  END IF;
END $$;
--> statement-breakpoint

-- 4. Lifetime integrity check constraint (12-hour absolute ceiling, non-negative duration)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_staff_sessions_lifetime_bounds'
  ) THEN
    ALTER TABLE "staff_sessions"
      ADD CONSTRAINT "chk_staff_sessions_lifetime_bounds"
      CHECK (
        "absolute_expires_at" >= "authenticated_at"
        AND "absolute_expires_at" <= "authenticated_at" + INTERVAL '12 hours'
      );
  END IF;
END $$;
--> statement-breakpoint

-- 5. Force Row-Level Security on staff_sessions (mirrors Migration 0027 guest_sessions hardening)
ALTER TABLE "staff_sessions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- 6. Narrowly scoped anonymous cookie-hash lookup policy for asso_app_user
-- Permits SELECT without prior tenant context ONLY when:
--   a) app.current_tenant_id is initially unset
--   b) session_token_hash matches exact SHA-256 hex hash in app.current_staff_session_token_hash
--   c) session is not revoked (revoked_at IS NULL)
--   d) session has not exceeded 12-hour absolute lifetime (absolute_expires_at > now())
--   e) session has not exceeded 1-hour idle timeout (last_activity_at + INTERVAL '1 hour' > now())
DROP POLICY IF EXISTS "staff_sessions_cookie_lookup_policy" ON "staff_sessions";
--> statement-breakpoint
CREATE POLICY "staff_sessions_cookie_lookup_policy" ON "staff_sessions"
  AS PERMISSIVE
  FOR SELECT
  TO asso_app_user
  USING (
    NULLIF(current_setting('app.current_tenant_id', true), '') IS NULL
    AND "session_token_hash" IS NOT NULL
    AND "session_token_hash" = NULLIF(current_setting('app.current_staff_session_token_hash', true), '')
    AND "revoked_at" IS NULL
    AND "absolute_expires_at" > now()
    AND "last_activity_at" + INTERVAL '1 hour' > now()
  );
--> statement-breakpoint

-- 7. Least-privilege grants for asso_app_user on staff_sessions
-- Revoke broad table-level UPDATE and allow column-level UPDATE strictly on mutable lifecycle columns.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
    REVOKE UPDATE ON "staff_sessions" FROM asso_app_user;
    GRANT SELECT, INSERT ON "staff_sessions" TO asso_app_user;
    GRANT UPDATE ("last_activity_at", "revoked_at", "revocation_reason", "session_token_hash")
      ON "staff_sessions" TO asso_app_user;
  END IF;
END $$;
