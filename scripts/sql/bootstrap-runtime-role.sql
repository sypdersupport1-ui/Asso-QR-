-- ─── ASSO QR Order — Bootstrap Restricted Runtime Role (asso_app_user) ────────
--
-- TARGET PROJECT: Dedicated Hosted Supabase Development (AWS Mumbai / ap-south-1)
-- TARGET DATABASE: postgres
-- CONSUMER: Fastify API application runtime (services/api)
-- AUTHORITY: Agent Rule §2 & §4, Decision Register v0.7 DEC-025, VG-01
--
-- SECURITY INVARIANTS:
--   1. LOGIN: Permitted to connect via APP_DATABASE_URL over TLS.
--   2. NOSUPERUSER: Cannot elevate privileges, install extensions, or bypass checks.
--   3. NOCREATEDB: Cannot create or delete databases.
--   4. NOCREATEROLE: Cannot create, modify, or grant database roles.
--   5. NOREPLICATION: Cannot initiate logical or physical replication streams.
--   6. NOBYPASSRLS: CANNOT bypass Row-Level Security policies under any circumstances.
--   7. NO DDL: Cannot alter schemas, tables, functions, or views.
--   8. Least Privilege: Granted CONNECT on database and USAGE on schema public only.
--   9. Zero Business Data: No blanket table grants (SELECT/INSERT/UPDATE/DELETE). Table grants
--      must be defined per-table in future reviewed Drizzle migrations alongside RLS policies.
--  10. Zero Passwords in Tracked Files: This script establishes role attributes and minimal
--      privileges only. Password assignment is executed separately and interactively.
--
-- EXECUTION NOTICE:
--   DO NOT EXECUTE AUTOMATICALLY. This script is intended for developer review and
--   manual execution via the Supabase Dashboard SQL Editor or via an administrative psql session.
-- ─────────────────────────────────────────────────────────────────────────────

-- 1. Inspect existing role and create/ensure LOGIN safely for managed Supabase
-- NOTE: In managed Supabase, the executing role (postgres) has CREATEROLE but NOT SUPERUSER.
-- PostgreSQL defaults newly created roles to NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION,
-- and NOBYPASSRLS. Issuing explicit NOSUPERUSER / NOBYPASSRLS / NOREPLICATION clauses can raise
-- PostgreSQL error 42501 (insufficient_privilege) under a non-superuser executing role.
--
-- Strategy (fail-closed, zero unsupported privilege DDL):
--   a) If asso_app_user does not exist, create it with LOGIN only (inherits safe PostgreSQL defaults).
--   b) Inspect the resulting pg_roles row immediately (and also inspect pre-existing roles).
--   c) If rolcanlogin is false, enable LOGIN only.
--   d) If ANY privileged attribute (rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls)
--      is true, abort with an explicit exception for manual DBA remediation rather than issuing
--      unsupported attribute-stripping DDL or continuing with an over-privileged runtime role.
--   e) Inspect pg_auth_members recursively to reject ANY direct or indirect (nested) role
--      membership held by asso_app_user using SQLSTATE 55000 before any privilege grants run.
--
-- LIMITATION: Managed Supabase postgres cannot forcibly clear rolsuper / rolbypassrls / rolreplication
-- on a pre-existing role that already holds those privileges. A manual DBA / platform-support action
-- is required if the fail-closed check below raises an exception.
DO $$
DECLARE
  v_role pg_roles%ROWTYPE;
  v_unsafe_attrs text := '';
  v_inherited_roles text := '';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'asso_app_user') THEN
    CREATE ROLE asso_app_user WITH LOGIN;
  ELSE
    SELECT * INTO v_role FROM pg_roles WHERE rolname = 'asso_app_user';
    IF NOT v_role.rolcanlogin THEN
      ALTER ROLE asso_app_user WITH LOGIN;
    END IF;
  END IF;

  -- Re-read authoritative attributes for both newly created and pre-existing roles
  SELECT * INTO v_role FROM pg_roles WHERE rolname = 'asso_app_user';

  IF v_role.rolsuper THEN
    v_unsafe_attrs := v_unsafe_attrs || ' SUPERUSER';
  END IF;
  IF v_role.rolcreatedb THEN
    v_unsafe_attrs := v_unsafe_attrs || ' CREATEDB';
  END IF;
  IF v_role.rolcreaterole THEN
    v_unsafe_attrs := v_unsafe_attrs || ' CREATEROLE';
  END IF;
  IF v_role.rolreplication THEN
    v_unsafe_attrs := v_unsafe_attrs || ' REPLICATION';
  END IF;
  IF v_role.rolbypassrls THEN
    v_unsafe_attrs := v_unsafe_attrs || ' BYPASSRLS';
  END IF;

  IF v_unsafe_attrs <> '' THEN
    RAISE EXCEPTION
      'Unsafe runtime role attributes detected on asso_app_user:% — manual DBA remediation required before running migrations or starting the API (do not use this role at runtime).',
      v_unsafe_attrs
      USING ERRCODE = '55000';
  END IF;

  -- Fail closed on any direct or recursively inherited role membership
  WITH RECURSIVE role_tree AS (
    SELECT m.roleid
    FROM pg_auth_members m
    WHERE m.member = v_role.oid
    UNION
    SELECT m.roleid
    FROM pg_auth_members m
    JOIN role_tree rt ON m.member = rt.roleid
  )
  SELECT string_agg(DISTINCT r.rolname, ', ' ORDER BY r.rolname)
  INTO v_inherited_roles
  FROM role_tree rt
  JOIN pg_roles r ON r.oid = rt.roleid;

  IF v_inherited_roles IS NOT NULL AND v_inherited_roles <> '' THEN
    RAISE EXCEPTION
      'Unsafe role membership detected on asso_app_user (direct/indirect memberships: %) — manual DBA remediation required before running migrations or starting the API (do not use this role at runtime).',
      v_inherited_roles
      USING ERRCODE = '55000';
  END IF;
END $$;

-- 2. Ensure runtime role cannot create objects in public schema
REVOKE CREATE ON SCHEMA public FROM asso_app_user;

-- 3. Grant minimum connectivity to the database
GRANT CONNECT ON DATABASE postgres TO asso_app_user;

-- 4. Grant schema usage (permits type and namespace resolution in public schema)
GRANT USAGE ON SCHEMA public TO asso_app_user;

-- 5. Post-bootstrap verification query (must return all false for privileged flags)
-- Expected row:
--   rolname='asso_app_user', rolsuper=false, rolcreaterole=false, rolcreatedb=false,
--   rolcanlogin=true, rolreplication=false, rolbypassrls=false
SELECT
  rolname,
  rolsuper,
  rolinherit,
  rolcreaterole,
  rolcreatedb,
  rolcanlogin,
  rolreplication,
  rolbypassrls
FROM pg_roles
WHERE rolname = 'asso_app_user';

-- 6. Post-bootstrap role-membership verification query (must return 0 rows)
-- Confirms asso_app_user does not inherit privileges from postgres, supabase_admin, or other roles.
SELECT
  member.rolname AS role_name,
  parent.rolname AS inherited_role
FROM pg_auth_members m
JOIN pg_roles member ON member.oid = m.member
JOIN pg_roles parent ON parent.oid = m.roleid
WHERE member.rolname = 'asso_app_user'
ORDER BY parent.rolname;

-- ─── SEPARATE PASSWORD ASSIGNMENT (DO NOT COMMIT PASSWORDS) ───────────────────
-- After running the above DDL, assign a secure password using ONE of these methods:
--
-- METHOD A (Interactive terminal via psql - RECOMMENDED, avoids history/files):
--   psql "<MIGRATION_DATABASE_URL>" -c "\password asso_app_user"
--
-- METHOD B (Disposable query in Supabase Dashboard SQL Editor):
--   ALTER ROLE asso_app_user WITH PASSWORD 'your-strong-password-here';
--   (Clear editor window after running; do not save or commit query)
-- ─────────────────────────────────────────────────────────────────────────────
