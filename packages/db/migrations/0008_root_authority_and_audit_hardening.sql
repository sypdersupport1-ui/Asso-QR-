-- Migration 0008: Business Owner Root Authority & Audit Log Immutability Verification (Phase 2B.2)

-- 1. Protect staff_users.role from mutation at database trigger level
CREATE OR REPLACE FUNCTION prevent_staff_role_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role THEN
    RAISE EXCEPTION 'staff_users.role is root authority protected: role modification is strictly prohibited'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_staff_users_protect_role ON "staff_users";--> statement-breakpoint
CREATE TRIGGER trg_staff_users_protect_role
BEFORE UPDATE OF "role" ON "staff_users"
FOR EACH ROW EXECUTE FUNCTION prevent_staff_role_mutation();--> statement-breakpoint

-- 2. Restrict asso_app_user runtime role privileges on staff_users
-- Revoke any table-level UPDATE privilege on staff_users to prevent unrestricted column updates
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
    REVOKE UPDATE, DELETE, TRUNCATE ON "staff_users" FROM asso_app_user;
    -- Grant column-specific UPDATE only on legitimate operational and profile fields
    -- Notice: "role", "id", "tenant_id", and "created_at" are strictly omitted
    GRANT UPDATE (
      "name",
      "email",
      "phone",
      "is_active",
      "is_email_verified",
      "is_phone_verified",
      "requires_verification",
      "supabase_user_id"
    ) ON "staff_users" TO asso_app_user;
  END IF;
  REVOKE UPDATE, DELETE, TRUNCATE ON "staff_users" FROM PUBLIC;
END $$;--> statement-breakpoint

-- 3. Ensure role_audit_logs cannot be truncated, updated, or deleted by asso_app_user or PUBLIC
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
    REVOKE UPDATE, DELETE, TRUNCATE ON "role_audit_logs" FROM asso_app_user;
    GRANT SELECT, INSERT ON "role_audit_logs" TO asso_app_user;
  END IF;
  REVOKE ALL ON "role_audit_logs" FROM PUBLIC;
END $$;
