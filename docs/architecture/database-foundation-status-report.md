# ASSO QR Order — Database Foundation Status & Verification Report

**Document Version:** 1.2.0  
**Date:** 06 November 2026  
**Status:** Canonical Status Assessment — Phase 2E.1 Core Financial Ledgers Implemented & Verified  
**Governing Documents:**
- [`docs/architecture/database-foundation.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/database-foundation.md)
- [`docs/architecture/initial-business-schema-migration-plan.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/initial-business-schema-migration-plan.md)
- [`docs/architecture/phase-2d-sensitive-action-integration-map.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2d-sensitive-action-integration-map.md)
- [`docs/architecture/phase-2e-approval-packet.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-approval-packet.md)
- [`docs/architecture/phase-2e-authorization-gate.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-authorization-gate.md)
- [`docs/architecture/phase-2e-pre-implementation-qa-report.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-pre-implementation-qa-report.md)
- [`drizzle.config.ts`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/drizzle.config.ts)

---

## 1. Executive Summary & Verification Scope

This report provides an evidence-based assessment of the ASSO QR Order database foundation, migration inventory, schema ownership, security grants, and test coverage as of the completion of Phase 2E.1 (Core Financial Ledgers & Security Foundation).

In strict compliance with project safety guardrails:
- No database operations, connections, DDL, or DML were executed against any hosted database.
- Hosted Supabase connection strings, passwords, and secrets were neither requested nor exposed.
- All assessments are derived strictly from inspection of tracked repository artifacts and automated execution in the isolated in-memory PostgreSQL test harness (`@electric-sql/pglite`, 250 passed tests across Suites 1–19).

---

## 2. Database Architecture & Environment Configuration

### 2.1 Configured PostgreSQL / Supabase Environment
- **Target Platform:** Hosted Supabase PostgreSQL instance located in **AWS Mumbai (`ap-south-1`)**, project reference `yznwzcouhqgnovwqcgla`.
- **Local Development Mode:** Local Docker/Supabase container startup is deferred and optional; development and automated testing utilize in-memory WASM PostgreSQL (`@electric-sql/pglite`).
- **Connection Role Bifurcation:**
  - **`MIGRATION_DATABASE_URL`:** Administrative session-mode connection (Direct host port `5432`) authenticating as role `postgres`. Dedicated exclusively to DDL migrations via Drizzle Kit. Pooler port `6543` is disallowed for migrations due to lack of advisory lock support.
  - **`APP_DATABASE_URL`:** Restricted runtime connection (Pooler port `6543` or Direct port `5432`) authenticating as role `asso_app_user`. Enforces Row-Level Security (`rolbypassrls = false`).
  - **TLS Enforcement:** Mandatory SSL encryption (`DATABASE_SSL=true`, `sslmode=require`).

### 2.2 Drizzle ORM & Drizzle Kit Configuration
- **Configuration File:** [`drizzle.config.ts`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/drizzle.config.ts) (root-level).
- **Schema Entry Point:** `./packages/db/src/schema/index.ts`
- **Migration Directory:** `./packages/db/migrations`
- **Database Dialect:** `postgresql`
- **Credentials Binding:** `MIGRATION_DATABASE_URL || DIRECT_URL || DATABASE_URL`
- **Flags:** `strict: true`, `verbose: true`
- **Migration Authority Resolution:** Drizzle Kit is established canonically as the **sole migration authority**. Supabase CLI migrations (`supabase/migrations/`) are suppressed to prevent competing schema histories.

---

## 3. Migration Inventory & Metadata Registration

### 3.1 Migration File Verification (0000 through 0014)
The repository contains exactly fifteen (15) migration files in [`packages/db/migrations/`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/packages/db/migrations/):

| Index | Migration Filename | File Size | Migration Scope / Contents |
|:---:|---|:---:|---|
| **0000** | `0000_clammy_sway.sql` | 15,954 B | Baseline business schema: 16 tables (`tenants`, `outlets`, `staff_users`, `staff_outlet_assignments`, `menu_categories`, `menu_items`, `menu_item_outlet_overrides`, `service_contexts`, `qr_contexts`, `guest_sessions`, `table_sessions`, `bills`, `outlet_order_counters`, `orders`, `order_lines`, `idempotency_keys`) |
| **0001** | `0001_tenant_isolation_rls.sql` | 9,935 B | RLS enablement on all business tables, tenant isolation policies, and `asso_app_user` grants |
| **0002** | `0002_oval_ghost_rider.sql` | 3,449 B | Staff session management (`staff_sessions`), Supabase Auth linkage (`supabase_user_id`), email/phone verification flags, and RLS policies |
| **0003** | `0003_jazzy_ultron.sql` | 778 B | Staff phone verification indexes and uniqueness constraints |
| **0004** | `0004_goofy_zeigeist.sql` | 1,044 B | Staff account status constraints and active/verified indexes |
| **0005** | `0005_staff_verified_phone_consistency.sql` | 1,053 B | Partial unique index on verified staff phone numbers |
| **0006** | `0006_graceful_ultimo.sql` | 10,582 B | Core RBAC schema: 5 tables (`permissions`, `role_templates`, `role_permissions`, `staff_role_assignments`, `role_audit_logs`) and permissions catalog seed |
| **0007** | `0007_audit_log_immutability.sql` | 1,236 B | Audit log immutability trigger (`prevent_audit_log_modification`) and privilege revocation (`UPDATE`/`DELETE` revoked) |
| **0008** | `0008_root_authority_and_audit_hardening.sql` | 1,997 B | Root authority role constraints and audit trail integrity hardening trigger (`prevent_staff_role_mutation`) |
| **0009** | `0009_approval_workflow_foundation.sql` | 12,368 B | SP-18 sensitive action approval schema: 4 tables (`approval_policies`, `approval_requests`, `approval_delegations`, `approval_audit_logs`) and audit immutability trigger |
| **0010** | `0010_approval_snapshot_immutability.sql` | 4,553 B | Snapshot immutability triggers and privilege hardening on approval requests |
| **0011** | `0011_approved_decision_immutability.sql` | 3,001 B | Approved decision immutability trigger preventing modification of approved/rejected requests |
| **0012** | `0012_menu_price_override_permission.sql` | 1,018 B | Seed `menu.price.override` permission; tenant-scoped partial unique index on idempotency keys |
| **0013** | `0013_revoke_menu_override_delete.sql` | 294 B | Forward-only privilege revocation: revokes `DELETE ON menu_item_outlet_overrides` from `asso_app_user` |
| **0014** | `0014_core_financial_ledgers.sql` | 17,210 B | Phase 2E.1 core financial schema: 6 tables (`payments`, `payment_void_events`, `external_money_receipts`, `refund_records`, `bill_adjustments`, `external_receipt_resolution_events`), immutability triggers, Option 4A mutual exclusivity, Option 3B aggregate cap trigger, Policy A.1 mutual exclusivity, receipt guard trigger, FORCE RLS, and least-privilege role grants |

**Latest Migration Number:** `0014`.

### 3.2 Metadata Journal Registration
- Inspection of [`packages/db/migrations/meta/_journal.json`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/packages/db/migrations/meta/_journal.json) confirms that **all fifteen (15) migrations (indices 0 through 14) are fully registered**.
- **Schema Snapshot Files:** Drizzle schema snapshots exist for indices `0000`, `0002`, `0003`, `0004`, `0005`, and `0006`.
- **Custom SQL Migrations:** Migrations `0001`, `0007`, `0008`, `0009`, `0010`, `0011`, `0012`, `0013`, and `0014` were authored as targeted, forward-only SQL migrations (RLS policies, triggers, privilege revocations, financial ledgers, and permissions seeding). Drizzle schemas for all 6 financial tables are exported from [`packages/db/src/schema/financial.ts`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/packages/db/src/schema/financial.ts).

---

## 4. Reconciled Database Table Inventory & Database Objects

### 4.1 Resolution of Prior Discrepancy & Phase 2E.1 Expansion (26 $\rightarrow$ 32 Tables)

Following the addition of the six (6) core financial ledger tables authorized for Phase 2E.1, the database schema contains **exactly 32 actual PostgreSQL tables**:

$$\text{Reconciled Table Count} = 26\text{ (Phase 2D baseline)} + 6\text{ (Phase 2E.1 financial tables)} = \mathbf{32\ tables}$$

---

### 4.2 Complete Reconciled Inventory of Actual PostgreSQL Tables (32)

Every table below is verified by a `CREATE TABLE` statement in migration history and a corresponding `pgTable` declaration in Drizzle ORM:

| # | Domain Area | Table Name | Introduced In | Drizzle Schema File | Exported Symbol |
|:---:|---|---|:---:|---|---|
| 1 | **Tenancy** | `tenants` | `0000` | `packages/db/src/schema/tenants.ts` | `tenants` |
| 2 | **Tenancy** | `outlets` | `0000` | `packages/db/src/schema/tenants.ts` | `outlets` |
| 3 | **Staff & Auth** | `staff_users` | `0000` | `packages/db/src/schema/staff.ts` | `staffUsers` |
| 4 | **Staff & Auth** | `staff_outlet_assignments` | `0000` | `packages/db/src/schema/staff.ts` | `staffOutletAssignments` |
| 5 | **Staff & Auth** | `staff_sessions` | `0002` | `packages/db/src/schema/staff.ts` | `staffSessions` |
| 6 | **Menu & Catalog** | `menu_categories` | `0000` | `packages/db/src/schema/menu.ts` | `menuCategories` |
| 7 | **Menu & Catalog** | `menu_items` | `0000` | `packages/db/src/schema/menu.ts` | `menuItems` |
| 8 | **Menu & Catalog** | `menu_item_outlet_overrides` | `0000` | `packages/db/src/schema/menu.ts` | `menuItemOutletOverrides` |
| 9 | **Contexts & Guest QR** | `service_contexts` | `0000` | `packages/db/src/schema/contexts.ts` | `serviceContexts` |
| 10 | **Contexts & Guest QR** | `qr_contexts` | `0000` | `packages/db/src/schema/contexts.ts` | `qrContexts` |
| 11 | **Contexts & Guest QR** | `guest_sessions` | `0000` | `packages/db/src/schema/contexts.ts` | `guestSessions` |
| 12 | **Dine-In Sessions** | `table_sessions` | `0000` | `packages/db/src/schema/sessions.ts` | `tableSessions` |
| 13 | **Bills** | `bills` | `0000` | `packages/db/src/schema/bills.ts` | `bills` |
| 14 | **Orders** | `outlet_order_counters` | `0000` | `packages/db/src/schema/orders.ts` | `outletOrderCounters` |
| 15 | **Orders** | `orders` | `0000` | `packages/db/src/schema/orders.ts` | `orders` |
| 16 | **Orders** | `order_lines` | `0000` | `packages/db/src/schema/orders.ts` | `orderLineItems` |
| 17 | **Idempotency** | `idempotency_keys` | `0000` | `packages/db/src/schema/idempotency.ts` | `idempotencyKeys` |
| 18 | **RBAC** | `permissions` | `0006` | `packages/db/src/schema/rbac.ts` | `permissions` |
| 19 | **RBAC** | `role_templates` | `0006` | `packages/db/src/schema/rbac.ts` | `roleTemplates` |
| 20 | **RBAC** | `role_permissions` | `0006` | `packages/db/src/schema/rbac.ts` | `rolePermissions` |
| 21 | **RBAC** | `staff_role_assignments` | `0006` | `packages/db/src/schema/rbac.ts` | `staffRoleAssignments` |
| 22 | **RBAC & Audit** | `role_audit_logs` | `0006` | `packages/db/src/schema/rbac.ts` | `roleAuditLogs` |
| 23 | **Approvals (SP-18)** | `approval_policies` | `0009` | `packages/db/src/schema/approvals.ts` | `approvalPolicies` |
| 24 | **Approvals (SP-18)** | `approval_requests` | `0009` | `packages/db/src/schema/approvals.ts` | `approvalRequests` |
| 25 | **Approvals (SP-18)** | `approval_delegations` | `0009` | `packages/db/src/schema/approvals.ts` | `approvalDelegations` |
| 26 | **Approvals (SP-18)** | `approval_audit_logs` | `0009` | `packages/db/src/schema/approvals.ts` | `approvalAuditLogs` |
| 27 | **Financial Ledgers** | `payments` | `0014` | `packages/db/src/schema/financial.ts` | `payments` |
| 28 | **Financial Ledgers** | `payment_void_events` | `0014` | `packages/db/src/schema/financial.ts` | `paymentVoidEvents` |
| 29 | **Financial Ledgers** | `external_money_receipts` | `0014` | `packages/db/src/schema/financial.ts` | `externalMoneyReceipts` |
| 30 | **Financial Ledgers** | `refund_records` | `0014` | `packages/db/src/schema/financial.ts` | `refundRecords` |
| 31 | **Financial Ledgers** | `bill_adjustments` | `0014` | `packages/db/src/schema/financial.ts` | `billAdjustments` |
| 32 | **Financial Ledgers** | `external_receipt_resolution_events` | `0014` | `packages/db/src/schema/financial.ts` | `externalReceiptResolutionEvents` |

**Table Count Breakdown by Origin Migration:**
- `0000_clammy_sway.sql`: **16 tables**
- `0002_oval_ghost_rider.sql`: **1 table** (`staff_sessions`)
- `0006_graceful_ultimo.sql`: **5 tables** (`permissions`, `role_templates`, `role_permissions`, `staff_role_assignments`, `role_audit_logs`)
- `0009_approval_workflow_foundation.sql`: **4 tables** (`approval_policies`, `approval_requests`, `approval_delegations`, `approval_audit_logs`)
- `0014_core_financial_ledgers.sql`: **6 tables** (`payments`, `payment_void_events`, `external_money_receipts`, `refund_records`, `bill_adjustments`, `external_receipt_resolution_events`)
- **Total Tables Created:** **32 tables**

---

### 4.3 Other Database Objects Distinguished from Tables

To avoid object-type conflation, all non-table PostgreSQL database objects created across migrations `0000`–`0014` are cataloged below:

| Object Category | Count | Specific Objects & Migration Origin |
|---|:---:|---|
| **Views** | **0** | No database views exist in migrations `0000`–`0014`. |
| **Custom Types / Enums** | **0** | No `CREATE TYPE ... AS ENUM` statements. Statuses and kinds are stored as `text` validated by PostgreSQL `CHECK` constraints. |
| **Stored Functions** | **8** | 1. `prevent_audit_log_modification()` (`0007`)<br>2. `prevent_staff_role_mutation()` (`0008`)<br>3. `fn_approval_requests_immutable_guard()` (`0010`, updated in `0011`)<br>4. `prevent_financial_ledger_modification()` (`0014`)<br>5. `fn_prevent_void_if_refunded()` (`0014`, Option 4A)<br>6. `fn_prevent_refund_if_voided()` (`0014`, Option 4A)<br>7. `fn_check_external_receipt_refund_integrity()` (`0014`, Option 3B)<br>8. `fn_prevent_mixed_resolution_events()` (`0014`, Policy A.1)<br>9. `fn_external_money_receipts_guard()` (`0014`, State Guard) |
| **Triggers** | **10** | 1. `trg_role_audit_logs_immutable` ON `role_audit_logs` (`0007`)<br>2. `trg_staff_users_protect_role` ON `staff_users` (`0008`)<br>3. `trg_approval_audit_logs_immutable` ON `approval_audit_logs` (`0009`/`0010`)<br>4. `trg_approval_requests_immutable_guard` ON `approval_requests` (`0010`/`0011`)<br>5. Universal immutability triggers on `payments`, `payment_void_events`, `refund_records`, `bill_adjustments`, `external_receipt_resolution_events` (`0014`)<br>6. `trg_prevent_void_if_refunded` ON `payment_void_events` (`0014`)<br>7. `trg_prevent_refund_if_voided` ON `refund_records` (`0014`)<br>8. `trg_check_external_receipt_refund_integrity` ON `refund_records` (`0014`)<br>9. `trg_prevent_mixed_resolution_events` ON `external_receipt_resolution_events` (`0014`)<br>10. `trg_external_money_receipts_guard` ON `external_money_receipts` (`0014`) |
| **RLS Policies** | **34** | - `0001`: 16 tenant isolation policies on all `0000` tables + 1 `staff_users_auth_lookup_policy`<br>- `0002`: `tenant_isolation_policy` on `staff_sessions` + auth lookup policy<br>- `0006`: `permissions_global_read_policy` on `permissions` + 4 tenant isolation policies on RBAC tables<br>- `0009`: 4 tenant isolation policies on approval tables<br>- `0014`: 6 tenant isolation policies on all financial tables with `FORCE ROW LEVEL SECURITY` |
| **Database Roles** | **2** | `postgres` (migration superuser) and `asso_app_user` (restricted runtime user). |

---

## 5. RLS Policies, Tenant Isolation & Database Roles

### 5.1 Row-Level Security (RLS) Implementation
- **Activation:** Enabled via `0001_tenant_isolation_rls.sql` on all tenant-owned tables using `ALTER TABLE ... ENABLE ROW LEVEL SECURITY;`. Extended to all 6 financial ledger tables in `0014_core_financial_ledgers.sql` with mandatory `FORCE ROW LEVEL SECURITY;`.
- **Policy Expression:** Tenant isolation is enforced via:
  ```sql
  CREATE POLICY tenant_isolation_policy ON [table]
    AS PERMISSIVE FOR ALL TO asso_app_user
    USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
  ```
- **Fail-Closed Semantics:** When `app.current_tenant_id` is missing or empty, `NULLIF` evaluates to `NULL`. The condition `tenant_id = NULL` evaluates to `UNKNOWN` (falsy), blocking unauthorized reads and writes.

---

## 6. Financial Ledger & Billing Status

### 6.1 Phase 2E.1 Financial Ledger Foundation (Implemented)
All six (6) core financial ledger tables are fully authored in `0014_core_financial_ledgers.sql` and `packages/db/src/schema/financial.ts`:
1. **`payments`:** Append-only ledger recording raw multi-tender payments. Runtime role has `SELECT, INSERT` only.
2. **`payment_void_events`:** Append-only ledger recording data-entry void events. Option 4A trigger `fn_prevent_void_if_refunded` prevents voiding payments with completed refunds.
3. **`refund_records`:** Append-only ledger recording source-aware disbursements (linked to `payment_id` or `external_receipt_id`). Option 4A trigger `fn_prevent_refund_if_voided` and Option 3B trigger `fn_check_external_receipt_refund_integrity` enforce aggregate refund limits.
4. **`bill_adjustments`:** Append-only ledger recording pre-payment adjustments.
5. **`external_money_receipts`:** State-guarded ledger for unallocated customer funds. Transition from `Unresolved` to `Resolved` guarded by `fn_external_money_receipts_guard`. Restricted column-level `UPDATE` on 4 approved columns (`status`, `resolution_kind`, `resolved_by_staff_id`, `resolved_at`) granted to `asso_app_user`.
6. **`external_receipt_resolution_events`:** Append-only dual-target ledger implementing Alternative 1A. Partial unique index `uq_ext_receipt_replacement_order` and trigger `fn_prevent_mixed_resolution_events` enforce Policy A.1 strict mutual exclusivity.

### 6.2 Deferred Table (Assigned to Phase 2E.2)
7. **`payment_reference_registry`:** Dedicated registry table to govern external payment reference uniqueness and deduplication (Q-023 Option 3). Assigned to Phase 2E.2 by System Architect; not part of Phase 2E.1.

---

## 7. Evidence Tier Matrix & Hosted Supabase Verification

| Component / Migration | Migration File Exists on Disk? | Registered in `_journal.json`? | Verified in PGlite Test Suite? | Verified Applied to Hosted Supabase? |
|---|:---:|:---:|:---:|:---:|
| **0000 (Baseline Business Schema)** | ✅ Yes (16 tables) | ✅ Yes | ✅ Yes (250 tests passed) | ❓ **UNKNOWN / NOT VERIFIED** |
| **0001 (RLS & Initial Grants)** | ✅ Yes (RLS policies) | ✅ Yes | ✅ Yes (250 tests passed) | ❓ **UNKNOWN / NOT VERIFIED** |
| **0002 (Staff Session Auth)** | ✅ Yes (1 table) | ✅ Yes | ✅ Yes (250 tests passed) | ❓ **UNKNOWN / NOT VERIFIED** |
| **0003 (Staff Phone Index)** | ✅ Yes (indexes) | ✅ Yes | ✅ Yes (250 tests passed) | ❓ **UNKNOWN / NOT VERIFIED** |
| **0004 (Staff Status Checks)** | ✅ Yes (constraints) | ✅ Yes | ✅ Yes (250 tests passed) | ❓ **UNKNOWN / NOT VERIFIED** |
| **0005 (Verified Phone Unique)** | ✅ Yes (indexes) | ✅ Yes | ✅ Yes (250 tests passed) | ❓ **UNKNOWN / NOT VERIFIED** |
| **0006 (RBAC & Audit Schema)** | ✅ Yes (5 tables) | ✅ Yes | ✅ Yes (250 tests passed) | ❓ **UNKNOWN / NOT VERIFIED** |
| **0007 (Audit Immutability)** | ✅ Yes (trigger/function) | ✅ Yes | ✅ Yes (250 tests passed) | ❓ **UNKNOWN / NOT VERIFIED** |
| **0008 (Root Authority)** | ✅ Yes (trigger/function) | ✅ Yes | ✅ Yes (250 tests passed) | ❓ **UNKNOWN / NOT VERIFIED** |
| **0009 (Approval Foundation)** | ✅ Yes (4 tables) | ✅ Yes | ✅ Yes (250 tests passed) | ❓ **UNKNOWN / NOT VERIFIED** |
| **0010 (Snapshot Immutability)** | ✅ Yes (trigger/function) | ✅ Yes | ✅ Yes (250 tests passed) | ❓ **UNKNOWN / NOT VERIFIED** |
| **0011 (Decision Immutability)** | ✅ Yes (trigger/function) | ✅ Yes | ✅ Yes (250 tests passed) | ❓ **UNKNOWN / NOT VERIFIED** |
| **0012 (Menu Override Perm)** | ✅ Yes (seed/index) | ✅ Yes | ✅ Yes (250 tests passed) | ❓ **UNKNOWN / NOT VERIFIED** |
| **0013 (Revoke Override Delete)**| ✅ Yes (privilege revoke) | ✅ Yes | ✅ Yes (250 tests passed) | ❓ **UNKNOWN / NOT VERIFIED** |
| **0014 (Core Financial Ledgers)**| ✅ Yes (6 tables, triggers, RLS) | ✅ Yes | ✅ Yes (250 tests passed) | ❓ **UNKNOWN / NOT VERIFIED** |

### Hosted Supabase Status Finding
- **Finding:** While repository files prove that migrations `0000` through `0014` exist, are registered in local metadata, and pass in automated PGlite tests (249 passed), **there is NO repository evidence establishing that migrations 0000–0014 have been applied to the hosted Supabase database**.
- **Evidence Assessment:** In strict adherence to zero-touch boundaries, zero remote connections were made. Hosted migration status remains:
  $$\mathbf{UNKNOWN\ /\ NOT\ VERIFIED}$$
