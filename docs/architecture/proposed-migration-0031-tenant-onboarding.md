# Proposed Migration `0031` — Dedicated Least-Privilege Tenant Onboarding Role

**Status:** PROPOSED FOR PRODUCT OWNER REVIEW — NOT EXECUTED OR ADDED TO JOURNAL  
**Authority:** `PO-DIR-ASSO-DEV-P0-4-TENANT-ONBOARDING-RBAC-02` §1, §8

---

## 1. Objective & Role Separation

- **`asso_app_user` (normal runtime role):** Must **never** receive `INSERT` privileges on `tenants` or `outlets`.
- **`asso_onboarding_user` (dedicated onboarding role):** Restricted `LOGIN` role with `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOREPLICATION`, `NOBYPASSRLS`, and **zero** inherited role memberships (enforced via `pg_auth_members` check matching `bootstrap-runtime-role.sql`).
- Connected exclusively via `ONBOARDING_DATABASE_URL` (`resolveOnboardingDatabaseConfig()`).

---

## 2. Proposed SQL Grants & RLS Policies

### A. Role Creation & Base Privileges (Supabase Managed-Role Compatible)

```sql
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_onboarding_user') THEN
    CREATE ROLE asso_onboarding_user LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END $$;

REVOKE ALL ON SCHEMA public FROM asso_onboarding_user;
GRANT USAGE ON SCHEMA public TO asso_onboarding_user;
```

### B. Exact Table Privileges (Minimum Required for `provisionTenantAtomic`)

| Table | Granted Privileges | Purpose |
|---|---|---|
| `tenants` | `SELECT, INSERT` | Uniqueness check by `slug` + new tenant row creation |
| `outlets` | `SELECT, INSERT` | Initial outlet creation |
| `permissions` | `SELECT` | Catalog lookup inside `provisionDefaultFinanceRolePermissions` |
| `role_templates` | `SELECT, INSERT` | Canonical 4 system templates (`ON CONFLICT DO NOTHING`) |
| `role_permissions` | `SELECT, INSERT` | Default finance permission mapping (`ON CONFLICT DO NOTHING`) |
| `staff_users` | `SELECT, INSERT` | Conflict check + initial verified owner creation |
| `staff_outlet_assignments` | `SELECT, INSERT` | Initial outlet assignment |
| `staff_role_assignments` | `SELECT, INSERT` | Tenant-wide (`outlet_id = NULL`) `BusinessOwner` assignment |
| `role_audit_logs` | `INSERT` | Immutable `tenant_onboarded` audit record |

No `UPDATE`, `DELETE`, or `TRUNCATE` privileges are granted to `asso_onboarding_user` on any table, and no privileges are granted on `orders`, `bills`, `payments`, `guest_sessions`, or `qr_contexts`.

### C. RLS Policies & Transaction-Local Binding

1. `tenants` (`tenant_isolation_policy` currently requires `id = current_setting('app.current_tenant_id')::uuid`):
   - Add `PERMISSIVE` `FOR INSERT TO asso_onboarding_user WITH CHECK (status IN ('PendingApproval', 'Active'))` (and `FOR SELECT TO asso_onboarding_user USING (true)` or scoped to `id`/`slug` lookup for duplicate checks).
2. `permissions` (`0006_graceful_ultimo.sql` enables RLS with `permissions_read_policy` scoped only to `asso_app_user`):
   - Add `CREATE POLICY "onboarding_permissions_read" ON "permissions" AS PERMISSIVE FOR SELECT TO asso_onboarding_user USING (true);` so `provisionDefaultFinanceRolePermissions` can read canonical catalog entries.
3. `provisionTenantAtomic` immediately executes `SELECT set_config('app.current_tenant_id', <new_tenant_id>, true)` after `INSERT INTO tenants`, so all subsequent writes (`outlets`, `role_templates`, `role_permissions`, `staff_users`, `staff_outlet_assignments`, `staff_role_assignments`, `role_audit_logs`) satisfy the existing `tenant_isolation_policy` (`tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid`) without bypassing RLS.
