-- Migration 0007: RBAC Audit Log Immutability & Anti-Tamper Hardening (Phase 2B.1)
-- 1. Create immutable trigger function to block UPDATE or DELETE on role_audit_logs by ANY role
CREATE OR REPLACE FUNCTION prevent_audit_log_modification()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'role_audit_logs is append-only: updates and deletions are strictly prohibited'
    USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint

-- 2. Bind trigger to role_audit_logs
DROP TRIGGER IF EXISTS trg_role_audit_logs_immutable ON "role_audit_logs";--> statement-breakpoint
CREATE TRIGGER trg_role_audit_logs_immutable
BEFORE UPDATE OR DELETE ON "role_audit_logs"
FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_modification();--> statement-breakpoint

-- 3. Explicitly revoke UPDATE, DELETE, and TRUNCATE from asso_app_user and PUBLIC
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
    REVOKE UPDATE, DELETE, TRUNCATE ON "role_audit_logs" FROM asso_app_user;
    REVOKE DELETE, TRUNCATE ON "staff_role_assignments" FROM asso_app_user;
  END IF;
  REVOKE UPDATE, DELETE, TRUNCATE ON "role_audit_logs" FROM PUBLIC;
  REVOKE DELETE, TRUNCATE ON "staff_role_assignments" FROM PUBLIC;
END $$;
