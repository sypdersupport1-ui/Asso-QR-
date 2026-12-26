-- Migration 0031: Universal Cinema QR Ordering Foundation
-- Authority: PO-DIR-ASSO-DEV-DAY-1-UNIVERSAL-CINEMA-ORDERING-01
-- Additive-only schema changes for cinema screens, outlet opt-in flag,
-- guest session destination binding, and order cinema destination projection.

-- 1. Opt-in flag on outlets (default false so existing restaurant outlets are unaffected)
ALTER TABLE "outlets"
  ADD COLUMN IF NOT EXISTS "universal_cinema_enabled" boolean NOT NULL DEFAULT false;
--> statement-breakpoint

-- 2. Cinema Screens table
CREATE TABLE IF NOT EXISTS "cinema_screens" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "outlet_id" uuid NOT NULL,
  "screen_code" text NOT NULL,
  "screen_label" text NOT NULL,
  "is_active" boolean NOT NULL DEFAULT true,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "uq_cinema_screens_tenant_outlet_id" UNIQUE("tenant_id", "outlet_id", "id"),
  CONSTRAINT "cinema_screens_tenant_outlet_fk"
    FOREIGN KEY ("tenant_id", "outlet_id")
    REFERENCES "public"."outlets"("tenant_id", "id")
    ON DELETE restrict ON UPDATE no action
);
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "uq_cinema_screens_outlet_code_lower"
  ON "cinema_screens" ("tenant_id", "outlet_id", lower(trim("screen_code")));
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "idx_cinema_screens_tenant_outlet_active"
  ON "cinema_screens" ("tenant_id", "outlet_id", "is_active");
--> statement-breakpoint

-- 3. Additive destination columns on guest_sessions (nullable for restaurant QR sessions)
ALTER TABLE "guest_sessions"
  ADD COLUMN IF NOT EXISTS "screen_id" uuid,
  ADD COLUMN IF NOT EXISTS "screen_label" text,
  ADD COLUMN IF NOT EXISTS "seat_number" text,
  ADD COLUMN IF NOT EXISTS "fulfillment_mode" text;
--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'guest_sessions_cinema_screen_fk'
  ) THEN
    ALTER TABLE "guest_sessions"
      ADD CONSTRAINT "guest_sessions_cinema_screen_fk"
      FOREIGN KEY ("tenant_id", "outlet_id", "screen_id")
      REFERENCES "public"."cinema_screens"("tenant_id", "outlet_id", "id")
      ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint

-- 4. Additive destination columns on orders (nullable for restaurant orders)
ALTER TABLE "orders"
  ADD COLUMN IF NOT EXISTS "screen_id" uuid,
  ADD COLUMN IF NOT EXISTS "screen_label" text,
  ADD COLUMN IF NOT EXISTS "seat_number" text,
  ADD COLUMN IF NOT EXISTS "fulfillment_mode" text;
--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'orders_cinema_screen_fk'
  ) THEN
    ALTER TABLE "orders"
      ADD CONSTRAINT "orders_cinema_screen_fk"
      FOREIGN KEY ("tenant_id", "outlet_id", "screen_id")
      REFERENCES "public"."cinema_screens"("tenant_id", "outlet_id", "id")
      ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint

-- 5. Row Level Security on cinema_screens
ALTER TABLE "cinema_screens" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "cinema_screens" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

DROP POLICY IF EXISTS "tenant_isolation_policy" ON "cinema_screens";
--> statement-breakpoint
CREATE POLICY "tenant_isolation_policy" ON "cinema_screens"
  AS PERMISSIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
--> statement-breakpoint

-- 6. Scoped public discovery RLS policies for universal cinema entry
-- Active only when app.current_tenant_id is unset AND app.universal_cinema_discovery = 'true'.
DROP POLICY IF EXISTS "tenants_universal_cinema_discovery_policy" ON "tenants";
--> statement-breakpoint
CREATE POLICY "tenants_universal_cinema_discovery_policy" ON "tenants"
  AS PERMISSIVE
  FOR SELECT
  TO asso_app_user
  USING (
    NULLIF(current_setting('app.current_tenant_id', true), '') IS NULL
    AND NULLIF(current_setting('app.universal_cinema_discovery', true), '') = 'true'
    AND "status" = 'Active'
  );
--> statement-breakpoint

DROP POLICY IF EXISTS "outlets_universal_cinema_discovery_policy" ON "outlets";
--> statement-breakpoint
CREATE POLICY "outlets_universal_cinema_discovery_policy" ON "outlets"
  AS PERMISSIVE
  FOR SELECT
  TO asso_app_user
  USING (
    NULLIF(current_setting('app.current_tenant_id', true), '') IS NULL
    AND NULLIF(current_setting('app.universal_cinema_discovery', true), '') = 'true'
    AND "is_active" = true
    AND "universal_cinema_enabled" = true
  );
--> statement-breakpoint

DROP POLICY IF EXISTS "cinema_screens_universal_cinema_discovery_policy" ON "cinema_screens";
--> statement-breakpoint
CREATE POLICY "cinema_screens_universal_cinema_discovery_policy" ON "cinema_screens"
  AS PERMISSIVE
  FOR SELECT
  TO asso_app_user
  USING (
    NULLIF(current_setting('app.current_tenant_id', true), '') IS NULL
    AND NULLIF(current_setting('app.universal_cinema_discovery', true), '') = 'true'
    AND "is_active" = true
  );
--> statement-breakpoint

-- 7. Least-privilege grants for asso_app_user
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
    GRANT SELECT, INSERT, UPDATE ("screen_code", "screen_label", "is_active", "updated_at")
      ON "cinema_screens" TO asso_app_user;
  END IF;
END $$;
