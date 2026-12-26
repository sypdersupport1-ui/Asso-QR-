-- Migration 0032: Column-level UPDATE grant on outlets.universal_cinema_enabled
-- Authority: PO-DIR-ASSO-DEV-CINEMA-OUTLET-GRANT-FIX-01

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
    GRANT UPDATE ("universal_cinema_enabled") ON "public"."outlets" TO asso_app_user;
  END IF;
END $$;
