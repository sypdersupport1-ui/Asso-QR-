-- ─── ASSO QR Order — Local Development Role Seed ────────────────────────────
--
-- PURPOSE: Provisions the restricted application runtime role for local testing.
--          Does NOT create business tables, schemas, or domain entities.
--
-- PRIVILEGES:
--   - Role `asso_app_user` is granted basic connect and DML usage.
--   - Role `asso_app_user` is strictly forbidden from DDL (cannot CREATE/ALTER/DROP tables).
--   - Full tenant RLS model and business schemas will be applied via reviewed migrations
--     once architectural decisions (SP-01, SP-03, etc.) are formally approved.
-- ─────────────────────────────────────────────────────────────────────────────

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'asso_app_user') THEN
    CREATE ROLE asso_app_user WITH LOGIN PASSWORD 'asso_local_app_dev_password';
  END IF;
END
$$;

-- Grant usage on public schema without superuser or DDL authority
GRANT USAGE ON SCHEMA public TO asso_app_user;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO asso_app_user;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO asso_app_user;
