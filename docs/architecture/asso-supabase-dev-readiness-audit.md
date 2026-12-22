# ASSO QR Order — Hosted Supabase Development Environment Readiness Audit & Preflight Verification

**Authority:** Product Owner  
**Directives:** `PO-DIR-ASSO-SUPABASE-DEV-READINESS-AUDIT-01` & `PO-DIR-ASSO-SUPABASE-DEV-PREFLIGHT-VERIFICATION-01`  
**Milestone:** Post-Workstream 1A Infrastructure & Staging Preparation  
**Mode:** READ-ONLY REPOSITORY & CONFIGURATION AUDIT — ZERO DATABASE CONNECTIONS  
**Safety Status:** Production Supabase & Development Supabase COMPLETELY UNTOUCHED (0 live connections, 0 credentials accessed, 0 DDL/DML executed)  
**Deliverable File:** `docs/architecture/asso-supabase-dev-readiness-audit.md`  

---

## 1. Executive Summary & Audit Mandate

This report documents the read-only technical audit of the ASSO QR Order monorepo in preparation for provisioning and connecting to a dedicated, separate **hosted Supabase Development environment**, while ensuring the existing **Production Supabase project (`yznwzcouhqgnovwqcgla`) remains completely untouched and isolated**.

### Core Objectives Examined:
1. **Architecture & Drizzle Migration Authority:** Verification of Drizzle Kit as the canonical migration authority and evaluation of replaying migrations `0000_clammy_sway.sql` through `0024_kitchen_fulfillment_foundation.sql` against a clean database.
2. **Current Development Runner Profile:** Inspection of `npm run dev:api`, `npm run dev:web`, and confirmation of PGlite in-memory execution vs. real PostgreSQL.
3. **Connection Mode & Driver Requirements:** Detailed evaluation of direct PostgreSQL connections (port 5432) vs. Supabase Session Pooler (port 5432) vs. Transaction Pooler (port 6543) for both migration execution and long-running Fastify API runtime.
4. **Environment Isolation & Startup Guards:** Formulation of a robust, leak-free environment variable architecture that separates Development from Production and provides a fail-closed startup guard rejecting production project references.
5. **Role Bootstrapping & Seed Readiness:** Verification of the `asso_app_user` least-privilege role requirement, evaluation of `scripts/sql/bootstrap-runtime-role.sql`, and inspection of synthetic seed fixtures.

---

## 2. Existing Database Architecture Findings

### 2.1 Canonical Migration Authority
- **Finding:** Drizzle Kit (`drizzle-kit` v0.31.11 with `drizzle-orm` v0.45.4) is the single canonical migration authority for the monorepo.
- **Classification:** `VERIFIED FROM REPOSITORY`
- **Evidence:** `drizzle.config.ts` line 8 explicitly specifies:
  > *"Canonical Migration Authority: Drizzle Kit is the single migration authority for the monorepo. Supabase CLI migrations (`supabase/migrations/`) are disabled to prevent competing histories."*
- **Migration Journal:** `packages/db/migrations/meta/_journal.json` tracks exactly 25 migration entries (`0000_clammy_sway` to `0024_kitchen_fulfillment_foundation`), indexed sequentially from `idx: 0` to `idx: 24`.
- **Drizzle Kit Runner Configuration:**
  - Config file: `drizzle.config.ts`
  - Dialect: `postgresql`
  - Schema entry: `./packages/db/src/schema/index.ts`
  - Output directory: `./packages/db/migrations`
  - Connection credential fallback: `process.env.MIGRATION_DATABASE_URL || process.env.DIRECT_URL || process.env.DATABASE_URL || ''`
  - Execution command: `drizzle-kit migrate` (mapped in root `package.json` to `pnpm db:migrate`).

### 2.2 Migration Replay Sequence (`0000`–`0024`)
- **Finding:** All 25 historical SQL migrations are committed, sequential, and idempotent within a clean PostgreSQL catalog.
- **Classification:** `VERIFIED FROM REPOSITORY`
- **Catalog Breakdown:**
  1. `0000_clammy_sway.sql`: Core schema tables (`tenants`, `outlets`, `staff_users`, `menu_items`, `service_contexts`, `orders`, `bills`, etc.).
  2. `0001_tenant_isolation_rls.sql`: RLS enablement across first 16 tables, baseline tenant isolation policies, and table grants.
  3. `0002_oval_ghost_rider.sql` – `0005_staff_verified_phone_consistency.sql`: Staff authentication and verification hardening.
  4. `0006_graceful_ultimo.sql` – `0008_root_authority_and_audit_hardening.sql`: RBAC role templates, permissions catalog, immutable audit logs.
  5. `0009_approval_workflow_foundation.sql` – `0013_revoke_menu_override_delete.sql`: Sensitive-action approval framework and menu price governance.
  6. `0014_core_financial_ledgers.sql` – `0015_payment_reference_registry.sql`: Financial ledgers (`payments`, `refund_records`, `external_money_receipts`, `bill_adjustments`, payment reference registry).
  7. `0016_pay_first_order_holds.sql` – `0020_route2_refund_lifecycle.sql`: Pay-first QR lifecycle, holds, genuine refunds, and external receipt replacements.
  8. `0021_cash_drawer_and_business_day_close.sql` – `0023_notification_delivery_acknowledgment_separation.sql`: Cash drawer shifts, business-day close, and escalation outbox.
  9. `0024_kitchen_fulfillment_foundation.sql`: KDS kitchen stations, station routing overrides, tickets, item quantities, and operator credentials.

### 2.3 Role & Privilege Architecture
- **Finding:** Migration `0001_tenant_isolation_rls.sql` grants privileges to and defines policies for the database role `asso_app_user`. However, **no migration in `0000`–`0024` executes `CREATE ROLE asso_app_user`**.
- **Classification:** `VERIFIED FROM REPOSITORY`
- **Architectural Consequence:**
  - If `drizzle-kit migrate` is executed against a completely fresh hosted PostgreSQL instance, it will successfully execute `0000_clammy_sway.sql`, but will **FAIL at `0001_tenant_isolation_rls.sql`** with:
    `ERROR: role "asso_app_user" does not exist`
  - In automated test suites (`packages/db/src/tests/pglite-isolated-migration-rls.test.mjs`) and the local dev server (`scripts/dev-server-pglite.ts`), `asso_app_user` is created **programmatically before running migrations**.
  - In hosted Supabase environments, `scripts/sql/bootstrap-runtime-role.sql` was specifically authored to provision `asso_app_user` with `NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION, NOBYPASSRLS`.
- **Classification:** `BLOCKED` (Migration execution on fresh Supabase is blocked until role bootstrapping is executed).

### 2.4 Row-Level Security (RLS) & Tenant Isolation Model
- **Finding:** RLS is enabled across all tenant-scoped business tables and explicitly forced (`FORCE ROW LEVEL SECURITY`) on all sensitive financial, audit, and kitchen tables.
- **Classification:** `VERIFIED FROM REPOSITORY`
- **Tenant Isolation Policy Pattern:**
  ```sql
  CREATE POLICY "tenant_isolation_policy" ON "<table_name>"
    AS PERMISSIVE FOR ALL TO asso_app_user
    USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
  ```
- **Fail-Closed Security Guarantee:** If `app.current_tenant_id` is unset or empty, `NULLIF` returns `NULL`. Since `NULL = NULL` evaluates to `FALSE` in SQL boolean logic, all unauthenticated or cross-tenant queries return zero rows.
- **Role Invariant (`rolbypassrls = false`):** The runtime user `asso_app_user` possesses `rolbypassrls = false`. The administrative user `postgres` in Supabase has `rolbypassrls = true`. Therefore, Fastify MUST connect as `asso_app_user`. Connecting Fastify as `postgres` completely defeats Row-Level Security.

---

## 3. Current Development Runners Audit

### 3.1 Analysis of Current npm Scripts
Inspection of `package.json` reveals the following development scripts:

| Script Name | Executed Command | Database Engine / Target | Classification |
|---|---|---|---|
| `npm run dev` | `turbo run dev --parallel` | Runs `apps/web` (`next dev`) on port 3000 | `VERIFIED FROM REPOSITORY` |
| `npm run dev:api` | `node scripts/dev-server.mjs` | Runs `scripts/dev-server-pglite.ts` (**in-memory PGlite WASM**) on `http://127.0.0.1:3001` | `VERIFIED FROM REPOSITORY` |
| `npm run dev:web` | `turbo run dev --filter=web` | Runs Next.js App Router on `http://localhost:3000` | `VERIFIED FROM REPOSITORY` |
| `npm run db:migrate` | `drizzle-kit migrate` | Connects to `MIGRATION_DATABASE_URL` via Drizzle Kit | `VERIFIED FROM REPOSITORY` |
| `npm run db:check` | `node scripts/db-health-check.mjs` | Diagnostic connectivity & role check against hosted Supabase | `VERIFIED FROM REPOSITORY` |

### 3.2 Database Target of `npm run dev:api`
- **Finding:** `npm run dev:api` starts `scripts/dev-server-pglite.ts`, which uses `@electric-sql/pglite` (WebAssembly in-memory PostgreSQL).
- **Classification:** `VERIFIED FROM REPOSITORY`
- **Characteristics:**
  - Instantiates an ephemeral, in-memory PostgreSQL instance on every start.
  - Applies migrations `0000` through `0024` into memory.
  - Injects synthetic demo fixtures via `seedDemoData()`.
  - Binds strictly to IPv4 loopback `127.0.0.1:3001`.
  - Does NOT connect to any hosted PostgreSQL database (neither Production nor Development).

### 3.3 Existence of Hosted Supabase Fastify Development Mode
- **Finding:** A standalone Fastify server exists in `services/api/src/server.ts` (`startServer()`) which connects to PostgreSQL via `initDatabase()` using `process.env.APP_DATABASE_URL`.
- **Classification:** `VERIFIED FROM REPOSITORY`
- **Gap Identified:** There is currently **no dedicated package script** (e.g. `npm run dev:api:supabase` or `npm run dev:api:remote`) to start Fastify against a hosted database. Developers currently have only `npm run dev:api` (which hardwires PGlite).
- **Classification:** `RECOMMENDATION` (Add a dedicated runner script for hosted Supabase Development in a future implementation task).

### 3.4 Frontend API URL Configurability & Presentation Boundary
- **Finding:** The Next.js frontend (`apps/web`) is completely decoupled from direct database access and connects to the Fastify API exclusively over HTTP.
- **Classification:** `VERIFIED FROM REPOSITORY`
- **Evidence:**
  - `apps/web/src/context/StaffContext.tsx` reads `process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:3001'`.
  - `packages/api-client/src/index.ts` constructor reads `process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:3001'`.
  - Automated tests (`apps/web/src/tests/admin-ui.test.mjs` and `architecture-boundary.test.mjs`) verify 0 imports of `pg`, `drizzle-orm`, or `@electric-sql/pglite` across the web application.

---

## 4. Connection Requirements & Supabase Connection Mode Evaluation

### 4.1 Database Driver & ORM Configuration
- **Driver:** `pg` (node-postgres v8.23.1).
- **ORM:** `drizzle-orm` (v0.45.4) using `drizzle-orm/node-postgres`.
- **Connection Pool Configuration (`services/api/src/infra/db.ts`):**
  - Default `max`: 20 connections (or configurable via `config.max`).
  - `idleTimeoutMillis`: 30,000 ms.
  - `connectionTimeoutMillis`: 5,000 ms.
  - `ssl`: Active when non-local (`{ rejectUnauthorized: true }`).

### 4.2 Connection Mode Comparison: Direct vs. Session Pooler vs. Transaction Pooler

| Dimension | Direct Connection (Port 5432)<br>`db.<ref>.supabase.co:5432` | Session Pooler (Port 5432)<br>`aws-0-<region>.pooler.supabase.com:5432` | Transaction Pooler (Port 6543)<br>`aws-0-<region>.pooler.supabase.com:6543` |
|---|---|---|---|
| **IPv4 Compatibility** | ⚠️ **IPv6 only** on standard Supabase (fails on IPv4 networks without paid add-on) | 🟢 **Full IPv4 & IPv6** support worldwide | 🟢 **Full IPv4 & IPv6** support worldwide |
| **DDL Migrations** | 🟢 Fully supported | 🟢 Fully supported | ❌ **Disallowed / Unsafe** (breaks advisory locks) |
| **Session Advisory Locks** | 🟢 Fully supported | 🟢 Fully supported | ❌ **Fails / Unsupported** (state lost across queries) |
| **Prepared Statements** | 🟢 Fully supported | 🟢 Fully supported | ⚠️ Requires unnamed queries or `prepare: false` |
| **LISTEN / NOTIFY** | 🟢 Fully supported | 🟢 Fully supported | ❌ **Unsupported** |
| **Transaction `set_config`** | 🟢 Supported | 🟢 Supported | ⚠️ Supported only within explicit `BEGIN...COMMIT` |
| **Connection Limits** | Limited by compute size (~60–100) | Pooled via Supavisor | High concurrency multiplexing |

### 4.3 Recommended Connection Modes

#### Recommendation 1: One-Time Migration Execution (`drizzle-kit migrate`)
- **Recommended Mode:** **Session Pooler (Port 5432)** on the Supabase pooler host (`aws-0-<region>.pooler.supabase.com:5432`), or **Direct Connection (Port 5432)** if IPv6 connectivity is confirmed.
- **Credential Role:** Administrative user `postgres`.
- **Environment Variable:** `MIGRATION_DATABASE_URL`
- **Technical Justification:** Drizzle Kit relies on PostgreSQL session-level advisory locks (`pg_advisory_lock` / `pg_advisory_unlock`) to ensure that multiple migration runners do not execute concurrently. The transaction pooler (port 6543) drops session locks between statements, causing advisory lock errors. Port 5432 in session mode is strictly required.
- **Classification:** `RECOMMENDATION`

#### Recommendation 2: Persistent, Long-Running Fastify API Runtime
- **Recommended Mode:** **Session Pooler (Port 5432)** on `aws-0-<region>.pooler.supabase.com:5432`.
- **Credential Role:** Restricted runtime user `asso_app_user`.
- **Environment Variable:** `APP_DATABASE_URL`
- **Technical Justification:**
  1. **IPv4 Guarantee:** Standard local developer environments frequently lack end-to-end IPv6 routing to `db.<ref>.supabase.co`. The pooler hostname guarantees universal IPv4 reachability.
  2. **Full Protocol Compatibility:** Session mode behaves identically to a direct PostgreSQL connection. It supports prepared statements, connection health queries, transaction-scoped `set_config`, and standard connection lifecycle hooks.
  3. **Local Pool Multiplexing:** Fastify already runs its own in-process connection pool (`pg.Pool`) configured with conservative limits (`DATABASE_MAX_CONNECTIONS=10`), eliminating the risk of connection exhaustion during development.
  4. **Why NOT Transaction Pooler (Port 6543):** Transaction pooling limitations (such as statement deallocation, advisory lock restrictions, and connection recycling) have not undergone the formal validation gate (VG-01). Per the directive instructions, transaction pooling must NOT be selected without empirical validation.
- **Classification:** `RECOMMENDATION`

---

## 5. Environment Separation & Redacted Variable Layout

To prevent credential leakage and guarantee absolute isolation between Production and Development, the following environment architecture is formulated.

### 5.1 Redacted Environment Variable Layout

#### A. Local Next.js Application (`apps/web/.env.local` — Server & Browser Client)
```ini
NODE_ENV=development
NEXT_PUBLIC_API_BASE_URL=http://localhost:3001
NEXT_PUBLIC_CUSTOMER_API_BASE_URL=http://localhost:3001/customer/v1
NEXT_PUBLIC_STAFF_API_BASE_URL=http://localhost:3001/staff/v1
NEXT_PUBLIC_SUPABASE_URL=https://[DEV_PROJECT_REF].supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=[DEV_ANON_KEY_PUBLIC_SAFE]
NEXT_PUBLIC_FEATURE_ONLINE_PAYMENTS=false
NEXT_PUBLIC_FEATURE_QR_TOKEN_MANAGEMENT=false
```
*Security Guarantee:* Contains ZERO database connection strings, ZERO passwords, and ZERO service-role keys.

#### B. Local Fastify API (`.env.api.dev` or `.env.api` — Server-Side Runtime Only)
```ini
NODE_ENV=development
PORT=3001
HOST=127.0.0.1
LOG_LEVEL=debug

# Runtime Application Connection (asso_app_user ONLY, rolbypassrls=false)
APP_DATABASE_URL=postgresql://asso_app_user:[DEV_APP_PASSWORD]@aws-0-[REGION].pooler.supabase.com:5432/postgres?sslmode=require
DATABASE_SSL=true
DATABASE_MAX_CONNECTIONS=10

# Supabase Auth & JWT Verification (Development Project)
SUPABASE_URL=https://[DEV_PROJECT_REF].supabase.co
SUPABASE_JWT_SECRET=[DEV_JWT_SECRET_MIN_32_CHARS]
SUPABASE_JWT_ISSUER=https://[DEV_PROJECT_REF].supabase.co/auth/v1
SUPABASE_JWT_AUDIENCE=authenticated

# Operational Safeguards
PAYMENT_WEBHOOK_SECRET=dev_payment_webhook_secret_key
FEATURE_ONLINE_PAYMENTS=false
```
*Security Guarantee:* Authenticates strictly as `asso_app_user`. Bounded to `127.0.0.1`. Contains no administrative DDL credentials.

#### C. Migration & Administrative Tooling (`.env.migration.dev` — Disposable Execution Only)
```ini
# Privileged DDL Connection (postgres administrative user, session mode port 5432)
MIGRATION_DATABASE_URL=postgresql://postgres:[DEV_POSTGRES_PASSWORD]@aws-0-[REGION].pooler.supabase.com:5432/postgres?sslmode=require
DIRECT_URL=postgresql://postgres:[DEV_POSTGRES_PASSWORD]@aws-0-[REGION].pooler.supabase.com:5432/postgres?sslmode=require
DATABASE_SSL=true
```
*Security Guarantee:* Kept in a separate, isolated environment file. Never loaded by the Fastify API process.

### 5.2 Git Exclusion Verification
- **Finding:** `.gitignore` lines 21–24 explicitly exclude:
  ```
  .env
  .env.*
  !.env.*.template
  !infra/env-templates/.env.*.template
  ```
- **Classification:** `VERIFIED FROM REPOSITORY`
- **Result:** Any `.env`, `.env.local`, `.env.api`, `.env.api.dev`, or `.env.migration.dev` file is strictly ignored by Git and cannot be accidentally committed.

---

## 6. Required Development Startup Guard Specification

To eliminate the possibility of local development processes accidentally connecting to Production Supabase, a dedicated **Development Startup Guard** is required before starting the API or running migration tools.

### 6.1 Known Production Target Identification
- **Historical Production Project Ref:** `yznwzcouhqgnovwqcgla` (documented in `docs/architecture/phase-2e-pre-implementation-qa-report.md`).
- **Classification:** `VERIFIED FROM REPOSITORY`

### 6.2 Proposed Startup Guard Specification (Fails Closed)
The startup guard must be integrated into Fastify's database initialization (`services/api/src/infra/db.ts`) and any migration runner:

```typescript
/**
 * Proposed Development Database Safety Guard
 * Rejects Production project references and enforces Development identity.
 */
export function assertDevelopmentDatabaseSafety(connectionUrl: string, supabaseUrl?: string): void {
  const PROD_PROJECT_REF = 'yznwzcouhqgnovwqcgla';
  
  // 1. Explicitly reject any connection containing the Production Supabase project reference
  if (
    connectionUrl.includes(PROD_PROJECT_REF) ||
    (supabaseUrl && supabaseUrl.includes(PROD_PROJECT_REF))
  ) {
    throw new Error(
      `CRITICAL SAFETY VIOLATION: Attempted to connect to Production Supabase project (${PROD_PROJECT_REF}) in Development mode! Process halted.`
    );
  }

  // 2. Reject unencrypted connections to remote Supabase hosts
  if (connectionUrl.includes('supabase.co') || connectionUrl.includes('pooler.supabase.com')) {
    if (!connectionUrl.includes('sslmode=require')) {
      throw new Error(
        'SECURITY VIOLATION: Hosted Supabase connections must include sslmode=require.'
      );
    }
  }

  // 3. For runtime API: Reject administrative postgres user
  const parsed = new URL(connectionUrl);
  if (parsed.username === 'postgres') {
    throw new Error(
      'SECURITY BLOCKER: Fastify API runtime cannot connect as administrative user "postgres". Use "asso_app_user".'
    );
  }
}
```
- **Classification:** `RECOMMENDATION`

---

## 7. Migration & Seed Readiness Audit

### 7.1 Drizzle Migration Execution Sequence on Fresh Database
- **Status:** `BLOCKED` pending Pre-Migration Role Bootstrapping.
- **Detailed Step-by-Step Flow:**
  1. **Step 1 (Pre-requisite):** Connect as `postgres` (administrative user) and execute `scripts/sql/bootstrap-runtime-role.sql`. This creates the `asso_app_user` role with `NOSUPERUSER, NOBYPASSRLS` and sets its password.
  2. **Step 2:** Run `pnpm db:migrate` with `MIGRATION_DATABASE_URL` pointing to the Development database on Port 5432.
  3. **Step 3:** Drizzle Kit will sequentially apply `0000_clammy_sway.sql` through `0024_kitchen_fulfillment_foundation.sql`. Because `asso_app_user` exists, all policies and grants in `0001`, `0014`, `0024`, etc., will apply cleanly.
  4. **Step 4:** Run `pnpm db:check` to verify that `APP_DATABASE_URL` connects as `asso_app_user` with `rolbypassrls = false`.

### 7.2 Synthetic Seed Data Safety & Idempotency
- **Finding:** `scripts/seed-localhost-demo.ts` contains comprehensive, deterministic seed data.
- **Classification:** `VERIFIED FROM REPOSITORY`
- **Data Audit:**
  - **Business Entity:** "The Grand Bistro" (`11111111-1111-1111-1111-111111111111`).
  - **Outlets:** "Downtown Flagship", "Uptown Express".
  - **Staff Directory:** 5 realistic persona accounts (`alice@bistro.local`, `bob@bistro.local`, `charlie@bistro.local`, `david@bistro.local`, `emma@bistro.local`).
  - **Operator PINs:** 1234, 2345, 3456, 4567, 5678 (hashed with Argon2id).
  - **Menu Items:** 8 base dishes (Paneer Tikka, Butter Chicken, Garlic Naan, etc.) with integer-paise pricing.
  - **Real Customer Data:** **0%** (zero real customer or financial data; 100% synthetic).
  - **Idempotency:** 100% idempotent via `ON CONFLICT (id) DO UPDATE SET ...` and `ON CONFLICT DO NOTHING`.
- **Remote Cloud Protection in Seeder:**
  - `scripts/seed-localhost-demo.ts` lines 36–45 currently contain:
    ```typescript
    if (
      process.env.NODE_ENV === 'production' ||
      process.env.SUPABASE_URL ||
      process.env.DATABASE_URL?.includes('supabase.co') ||
      process.env.DATABASE_URL?.includes('aws.') ||
      process.env.DATABASE_URL?.includes('pooler.')
    ) {
      throw new Error('SAFETY VIOLATION: seedDemoData cannot run against production or hosted cloud environments!');
    }
    ```
  - **Classification:** `VERIFIED FROM REPOSITORY`
  - **Consequence:** `scripts/seed-localhost-demo.ts` will intentionally refuse to seed a remote Supabase Development database unless an authorized, separate development seeding command or flag is implemented.

---

## 8. Summary of Findings Classification Matrix

| Category | Finding Description | Classification |
|---|---|---|
| **Drizzle Migration Authority** | Drizzle Kit is canonical migration authority; Supabase migrations disabled | `VERIFIED FROM REPOSITORY` |
| **Migration Files 0000–0024** | 25 sequential, tracked migrations in `meta/_journal.json` | `VERIFIED FROM REPOSITORY` |
| **Role Dependency in Migrations** | `0001` and `0014` require `asso_app_user`; migrations do not create the role | `VERIFIED FROM REPOSITORY` |
| **Fresh Database Migration Replay** | Replaying migrations on a fresh DB requires pre-migration role bootstrap | `BLOCKED` (Prerequisite needed) |
| **Current `dev:api` Engine** | `npm run dev:api` uses in-memory PGlite WASM, not hosted PostgreSQL | `VERIFIED FROM REPOSITORY` |
| **Hosted Dev Mode Script** | No dedicated npm script exists to run Fastify against hosted Supabase | `VERIFIED FROM REPOSITORY` |
| **Frontend Presentation Boundary** | Next.js has 0 direct DB imports; connects to API exclusively over HTTP | `VERIFIED FROM REPOSITORY` |
| **Frontend API URL** | Configurable via `NEXT_PUBLIC_API_BASE_URL` (defaults to port 3001) | `VERIFIED FROM REPOSITORY` |
| **Migration Connection Mode** | Session Pooler Port 5432 (or Direct Port 5432); avoid Transaction Pooler | `RECOMMENDATION` |
| **Fastify Runtime Connection Mode**| Session Pooler Port 5432 (IPv4 compatible, full protocol support) | `RECOMMENDATION` |
| **Fastify Runtime Role** | Must authenticate as `asso_app_user` with `rolbypassrls = false` | `VERIFIED FROM REPOSITORY` |
| **Production Project Isolation** | Production project `yznwzcouhqgnovwqcgla` must be rejected by startup guard | `RECOMMENDATION` |
| **Synthetic Seed Fixtures** | 100% synthetic, zero production data, fully idempotent | `VERIFIED FROM REPOSITORY` |
| **Remote Seeding Guard** | `seedDemoData` rejects cloud URLs; requires explicit flag for Dev DB | `VERIFIED FROM REPOSITORY` |
| **Hosted DB Network State** | Current connectivity/schema state of any hosted Supabase instance | `NOT VERIFIED` (Zero-touch) |

---

## 9. Implementation Plan for a Future Authorized Task

The following code and configuration changes would be required in a separate, authorized implementation task:

1. **Role Bootstrapping Script Runner / Runbook:**
   - Document the execution of `scripts/sql/bootstrap-runtime-role.sql` against the new Development database using the Supabase SQL Editor or `psql` over `MIGRATION_DATABASE_URL`.
2. **Add Startup Safety Guard (`services/api/src/infra/db.ts`):**
   - Add `assertDevelopmentDatabaseSafety` in `initDatabase()` to fail closed if `yznwzcouhqgnovwqcgla` is detected or if `postgres` is used as the runtime role.
3. **Add Hosted Development API Script (`package.json`):**
   - Add a dedicated script `"dev:api:supabase": "node services/api/src/server.ts"` that loads `.env.api.dev` (or documented env variables) and connects Fastify to the hosted Development database.
4. **Author Hosted Development Seeder (`scripts/seed-dev-supabase.ts`):**
   - Author a specialized script that wraps `seedDemoData` with explicit validation:
     - Allows `aws-0-*.pooler.supabase.com` or development URLs.
     - Strictly rejects `yznwzcouhqgnovwqcgla`.
     - Connects using `asso_app_user` (or administrative user with explicit tenant context).
5. **Update Development Setup Documentation (`docs/development/`):**
   - Provide a concise developer onboarding guide detailing how to populate local `.env.api` and `.env.local` for hosted Development walkthroughs.

---

## 10. Actions Requiring Product Owner Authorization

Before any code changes, environment file creation, or database connections are executed, the Product Owner must formally authorize:

1. **Provisioning of the New Development Supabase Project:**
   - Formal selection of the project region (e.g. AWS Mumbai / `ap-south-1` to match production).
   - Creation of the separate Development Supabase project.
2. **Authorization to Bootstrap `asso_app_user`:**
   - Authorization to execute `scripts/sql/bootstrap-runtime-role.sql` on the new Development database to establish `asso_app_user`.
3. **Authorization to Execute Drizzle Migrations (`pnpm db:migrate`):**
   - Authorization to run Drizzle Kit migration runner against the new Development database to apply `0000` through `0024`.
4. **Authorization to Seed Synthetic Data:**
   - Authorization to populate the Development database with the synthetic "Grand Bistro" demo dataset.
5. **Approval of the Development Startup Guard:**
   - Formal sign-off on the blacklist rejection of `yznwzcouhqgnovwqcgla`.

---

## 11. Initial Audit Certification

This initial audit was conducted strictly as a read-only inspection of the repository.
- Zero network connections were made to any hosted database.
- Zero SQL commands were executed against any external service.
- Production Supabase project `yznwzcouhqgnovwqcgla` remains completely untouched and isolated.
- No repository source code, migrations, or configurations were modified.

---

## 12. Addendum: Preflight Technical Verification (PO-DIR-ASSO-SUPABASE-DEV-PREFLIGHT-VERIFICATION-01)

Pursuant to directive `PO-DIR-ASSO-SUPABASE-DEV-PREFLIGHT-VERIFICATION-01`, this section completes the remaining technical verification requirements prior to any future Development database provisioning.

### 12.1 Drizzle Configuration & Migration Runner Inspection

An inspection of `drizzle.config.ts`, `packages/db/migrations/`, root `package.json`, and `node_modules/drizzle-kit/` yielded the following verified findings:

1. **Exact Environment Variables Evaluated by Drizzle:**
   - Evaluated in `drizzle.config.ts` (lines 22–26) in strict priority order:
     ```typescript
     dbCredentials: {
       url:
         process.env.MIGRATION_DATABASE_URL ||
         process.env.DIRECT_URL ||
         process.env.DATABASE_URL ||
         '',
     }
     ```
   - `MIGRATION_DATABASE_URL` is the primary, canonical environment variable.
   - `DIRECT_URL` is the documented secondary fallback (standard Prisma/Supabase naming convention).
   - `DATABASE_URL` is the legacy tertiary fallback.
   - **Classification:** `VERIFIED FROM REPOSITORY`

2. **Exact Migration Execution Command:**
   - Command defined in `package.json` line 27: `"db:migrate": "drizzle-kit migrate"`.
   - Executable command: `pnpm db:migrate` (or `npx drizzle-kit migrate`).
   - **Classification:** `VERIFIED FROM REPOSITORY`

3. **Session Advisory Locks Audit:**
   - **Finding:** Drizzle Kit's migration runner does **NOT** use PostgreSQL session advisory locks (`pg_advisory_lock` / `pg_advisory_unlock`).
   - **Evidence:** Inspection of `node_modules/drizzle-orm/pg-core/dialect.js` (lines 44–72) and `node_modules/drizzle-kit/bin.cjs` (lines 78876–78944) reveals that Drizzle Kit relies exclusively on standard schema tracking inside the `drizzle.__drizzle_migrations` table and wraps execution inside `session.transaction(async (tx) => { ... })`.
   - **Classification:** `VERIFIED FROM REPOSITORY`

4. **Actual Driver & Pool Configuration:**
   - **Driver:** `pg` (node-postgres v8.23.1).
   - **Pool Setup in Drizzle Kit (`bin.cjs` line 78900):**
     ```javascript
     const client = new pg.Pool({ connectionString: credentials2.url, max: 1 });
     const db = drizzle(client);
     ```
   - Drizzle Kit allocates a dedicated single-connection pool (`max: 1`) strictly for migration execution, disposing of it upon completion.
   - **Classification:** `VERIFIED FROM REPOSITORY`

5. **Transaction Wrapping Behavior:**
   - **Finding:** Migration execution **wraps all pending migration statements in transactions**.
   - **Evidence:** In `drizzle-orm/pg-core/dialect.js` line 60, Drizzle opens an explicit transaction `await session.transaction(async (tx) => { ... })`. All statements in a migration file (separated by `--> statement-breakpoint`) and the record insertion into `drizzle.__drizzle_migrations` execute within this transaction block. If any statement fails, the entire migration rolls back cleanly.
   - **Classification:** `VERIFIED FROM REPOSITORY`

---

### 12.2 Runtime Role Bootstrap Verification (`scripts/sql/bootstrap-runtime-role.sql`)

A rigorous review of `scripts/sql/bootstrap-runtime-role.sql` was conducted against the PostgreSQL security model and migrations `0000` through `0024`.

1. **Role Creation Syntax:**
   - Implemented via a safe PL/pgSQL block:
     ```sql
     DO $$
     BEGIN
       IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
         CREATE ROLE asso_app_user WITH
           LOGIN
           NOSUPERUSER
           NOCREATEDB
           NOCREATEROLE
           NOREPLICATION
           NOBYPASSRLS;
       ELSE
         ALTER ROLE asso_app_user WITH
           LOGIN
           NOSUPERUSER
           NOCREATEDB
           NOCREATEROLE
           NOREPLICATION
           NOBYPASSRLS;
       END IF;
     END $$;
     ```
   - **Classification:** `VERIFIED FROM REPOSITORY`

2. **Security Attribute Enforcement:**
   - `LOGIN`: Permitted to authenticate over TLS (`APP_DATABASE_URL`).
   - `NOSUPERUSER`: Confirmed. Cannot bypass permission checks or escalate privileges.
   - `NOBYPASSRLS`: Confirmed. Can **never** bypass Row-Level Security policies.
   - `NOCREATEDB`, `NOCREATEROLE`, `NOREPLICATION`: Confirmed. Cannot alter catalog entities.
   - **Classification:** `VERIFIED FROM REPOSITORY`

3. **Database & Schema Privileges:**
   - `REVOKE CREATE ON SCHEMA public FROM asso_app_user;`: Prevents role from creating unreviewed tables or types.
   - `GRANT CONNECT ON DATABASE postgres TO asso_app_user;`: Allows network connection.
   - `GRANT USAGE ON SCHEMA public TO asso_app_user;`: Allows type and namespace resolution in public.
   - **Classification:** `VERIFIED FROM REPOSITORY`

4. **Table & Sequence Grants Policy:**
   - **Finding:** `bootstrap-runtime-role.sql` contains **zero initial table or sequence grants**.
   - **Security Justification:** This adheres strictly to the principle of least privilege. Tables do not exist when the role is bootstrapped. Individual DML permissions (`SELECT`, `INSERT`, `UPDATE`) are granted incrementally on a table-by-table basis within the migrations themselves (`0001`, `0006`, `0009`, `0014`, `0016`, `0017`, `0019`, `0021`, `0024`).
   - **Classification:** `VERIFIED FROM REPOSITORY`

5. **Compatibility with Migrations `0000`–`0024`:**
   - Once `asso_app_user` exists in `pg_roles`, all statements in `0001_tenant_isolation_rls.sql` (`CREATE POLICY ... TO asso_app_user`, `GRANT SELECT ... TO asso_app_user`) and downstream migrations execute without `role does not exist` errors.
   - **Classification:** `VERIFIED FROM REPOSITORY`

6. **Idempotency Assessment:**
   - The conditional `IF NOT EXISTS ... CREATE ... ELSE ALTER` block and subsequent `REVOKE`/`GRANT` statements are 100% idempotent and can be executed repeatedly on existing databases without error.
   - **Classification:** `VERIFIED FROM REPOSITORY`

7. **Exact Prerequisite Sequence for Fresh Hosted Database:**
   - **Step 1:** Establish administrative connection as `postgres` via Supabase SQL Editor or `psql` using `MIGRATION_DATABASE_URL`.
   - **Step 2:** Execute `scripts/sql/bootstrap-runtime-role.sql`.
   - **Step 3:** Assign an interactive, strong password via `ALTER ROLE asso_app_user WITH PASSWORD '...';` or `\password asso_app_user`.
   - **Step 4:** Execute `pnpm db:migrate` using `MIGRATION_DATABASE_URL` as `postgres` to apply `0000` through `0024`.
   - **Step 5:** Execute `pnpm db:check` to verify that `APP_DATABASE_URL` connects as `asso_app_user` with `rolbypassrls = false`.
   - **Classification:** `RECOMMENDATION`

---

### 12.3 Comprehensive Table-by-Table RLS & Privilege Verification

An exhaustive audit of all **54 database tables** defined in migrations `0000_clammy_sway.sql` through `0024_kitchen_fulfillment_foundation.sql` was conducted.

#### Master Table Security Inventory

| # | Table Name | Origin Migration | RLS Enabled? | FORCE RLS? | Applicable Policies | asso_app_user Grants | Tenant Isolation Assumptions & Special Handling | Classification |
|---|---|---|---|---|---|---|---|---|
| 1 | `tenants` | 0000 | Yes (0001) | No | `tenant_isolation_policy` | SELECT | Isolated via `"id" = current_setting('app.current_tenant_id')`. Root tenant entity. | `VERIFIED FROM REPOSITORY` |
| 2 | `outlets` | 0000 | Yes (0001) | No | `tenant_isolation_policy` | SELECT | Isolated via `tenant_id`. Outlet spatial scoping. | `VERIFIED FROM REPOSITORY` |
| 3 | `staff_users` | 0000 | Yes (0001) | No | `tenant_isolation_policy`, `staff_users_auth_lookup_policy` (0002) | SELECT, UPDATE (0008, specific columns) | Dual policy: allows unauthenticated SELECT by `supabase_user_id` during auth bootstrap. Role mutation blocked by trigger (0008). | `VERIFIED FROM REPOSITORY` |
| 4 | `staff_outlet_assignments` | 0000 | Yes (0001) | No | `tenant_isolation_policy` | SELECT, INSERT, UPDATE (0006) | Isolated via `tenant_id`. DELETE revoked (0007). | `VERIFIED FROM REPOSITORY` |
| 5 | `menu_categories` | 0000 | Yes (0001) | No | `tenant_isolation_policy` | SELECT, INSERT, UPDATE, DELETE (0008) | Isolated via `tenant_id`. Display ordering. | `VERIFIED FROM REPOSITORY` |
| 6 | `menu_items` | 0000 | Yes (0001) | No | `tenant_isolation_policy` | SELECT, INSERT, UPDATE, DELETE (0008) | Isolated via `tenant_id`. Master prices in paise. | `VERIFIED FROM REPOSITORY` |
| 7 | `menu_item_outlet_overrides` | 0000 | Yes (0001) | No | `tenant_isolation_policy` | SELECT, INSERT, UPDATE (0012) | Isolated via `tenant_id`. DELETE revoked in 0013 (soft-delete via override removal). | `VERIFIED FROM REPOSITORY` |
| 8 | `service_contexts` | 0000 | Yes (0001) | No | `tenant_isolation_policy` | SELECT, UPDATE (0016, `context_generation`) | Isolated via `tenant_id`. Generational counter turnover. | `VERIFIED FROM REPOSITORY` |
| 9 | `qr_contexts` | 0000 | Yes (0001) | No | `tenant_isolation_policy`, `qr_contexts_bootstrap_lookup_policy` (0001) | SELECT | Dual policy: allows anonymous SELECT by `app.current_qr_token` when tenant unset. | `VERIFIED FROM REPOSITORY` |
| 10 | `guest_sessions` | 0000 | Yes (0001) | No | `tenant_isolation_policy` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. Opaque guest token. | `VERIFIED FROM REPOSITORY` |
| 11 | `table_sessions` | 0000 | Yes (0001) | No | `tenant_isolation_policy` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. Single open session partial unique index. | `VERIFIED FROM REPOSITORY` |
| 12 | `bills` | 0000 | Yes (0001) | No | `tenant_isolation_policy` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. Accumulating table bill. | `VERIFIED FROM REPOSITORY` |
| 13 | `orders` | 0000 | Yes (0001) | No | `tenant_isolation_policy` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. Daily sequential number constraint. | `VERIFIED FROM REPOSITORY` |
| 14 | `order_lines` | 0000 | Yes (0001) | No | `tenant_isolation_policy` | SELECT, INSERT | Isolated via `tenant_id`. Immutable placement snapshots. | `VERIFIED FROM REPOSITORY` |
| 15 | `outlet_order_counters` | 0000 | Yes (0001) | No | `tenant_isolation_policy` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. Daily order sequence allocator. | `VERIFIED FROM REPOSITORY` |
| 16 | `idempotency_keys` | 0000 | Yes (0001) | No | `tenant_isolation_policy` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. Request hash and response cache. | `VERIFIED FROM REPOSITORY` |
| 17 | `staff_sessions` | 0002 | Yes (0002) | No | `tenant_isolation_policy` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. Ephemeral staff session tracker. | `VERIFIED FROM REPOSITORY` |
| 18 | `permissions` | 0006 | Yes (0006) | No | `permissions_read_policy` (0006) | SELECT | **Global reference catalog**. `USING (true)`. Read-only to application role. | `VERIFIED FROM REPOSITORY` |
| 19 | `role_templates` | 0006 | Yes (0006) | No | `tenant_isolation_policy` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. Custom role templates. | `VERIFIED FROM REPOSITORY` |
| 20 | `role_permissions` | 0006 | Yes (0006) | No | `tenant_isolation_policy` | SELECT, INSERT, UPDATE, DELETE | Isolated via `tenant_id`. Role-permission bindings. | `VERIFIED FROM REPOSITORY` |
| 21 | `staff_role_assignments` | 0006 | Yes (0006) | No | `tenant_isolation_policy` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. DELETE revoked in 0007. | `VERIFIED FROM REPOSITORY` |
| 22 | `role_audit_logs` | 0006 | Yes (0006) | No | `tenant_isolation_policy` | SELECT, INSERT | **Append-only**. Immutability trigger (0007). UPDATE/DELETE/TRUNCATE revoked. | `VERIFIED FROM REPOSITORY` |
| 23 | `approval_policies` | 0009 | Yes (0009) | No | `tenant_isolation_policy` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. Threshold amounts in paise. | `VERIFIED FROM REPOSITORY` |
| 24 | `approval_requests` | 0009 | Yes (0009) | No | `tenant_isolation_policy` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. Sensitive-action request lifecycle. | `VERIFIED FROM REPOSITORY` |
| 25 | `approval_delegations` | 0009 | Yes (0009) | No | `tenant_isolation_policy` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. Manager delegation scoping. | `VERIFIED FROM REPOSITORY` |
| 26 | `approval_audit_logs` | 0009 | Yes (0009) | No | `tenant_isolation_policy` | SELECT, INSERT | **Append-only**. Immutability trigger (0010). UPDATE/DELETE/TRUNCATE revoked. | `VERIFIED FROM REPOSITORY` |
| 27 | `payments` | 0014 | Yes (0014) | **Yes** (0014) | `tenant_isolation_policy` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. Void-after-refund invariant. | `VERIFIED FROM REPOSITORY` |
| 28 | `payment_void_events` | 0014 | Yes (0014) | **Yes** (0014) | `tenant_isolation_policy` | SELECT, INSERT | **Append-only**. Void event audit trail. | `VERIFIED FROM REPOSITORY` |
| 29 | `external_money_receipts` | 0014 | Yes (0014) | **Yes** (0014) | `tenant_isolation_policy` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. External money reconciliation ledger. | `VERIFIED FROM REPOSITORY` |
| 30 | `refund_records` | 0014 | Yes (0014) | **Yes** (0014) | `tenant_isolation_policy` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. Payment refund ledger. | `VERIFIED FROM REPOSITORY` |
| 31 | `bill_adjustments` | 0014 | Yes (0014) | **Yes** (0014) | `tenant_isolation_policy` | SELECT, INSERT | Isolated via `tenant_id`. System round-off and discounts. | `VERIFIED FROM REPOSITORY` |
| 32 | `external_receipt_resolution_events` | 0014 | Yes (0014) | **Yes** (0014) | `tenant_isolation_policy` | SELECT, INSERT | **Append-only**. Path A/B mutual exclusivity event. | `VERIFIED FROM REPOSITORY` |
| 33 | `payment_reference_registry` | 0015 | Yes (0015) | **Yes** (0015) | `tenant_isolation_policy` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. Duplicate payment reference prevention. | `VERIFIED FROM REPOSITORY` |
| 34 | `payment_intents` | 0016 | Yes (0016) | **Yes** (0016) | `tenant_isolation_policy` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. Pay-first intent lifecycle. | `VERIFIED FROM REPOSITORY` |
| 35 | `order_hold_events` | 0016 | Yes (0016) | **Yes** (0016) | `tenant_isolation_policy` | SELECT, INSERT | **Append-only**. Payment hold lifecycle audit trail. | `VERIFIED FROM REPOSITORY` |
| 36 | `order_payment_captures` | 0016 | Yes (0016) | **Yes** (0016) | `tenant_isolation_policy` | SELECT, INSERT | **Append-only**. Captured tender records. | `VERIFIED FROM REPOSITORY` |
| 37 | `order_payment_refunds` | 0017 | Yes (0017) | **Yes** (0017) | `tenant_isolation_policy` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. Pay-first genuine refund tracking. | `VERIFIED FROM REPOSITORY` |
| 38 | `order_capture_external_receipt_allocations` | 0017 | Yes (0017) | **Yes** (0017) | `tenant_isolation_policy` | SELECT, INSERT | **Append-only**. Pay-first capture allocation. | `VERIFIED FROM REPOSITORY` |
| 39 | `external_receipt_reversals` | 0019 | Yes (0019) | **Yes** (0019) | `tenant_isolation_policy` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. Decision C3 Route 1 reversals. | `VERIFIED FROM REPOSITORY` |
| 40 | `cash_drawer_shifts` | 0021 | Yes (0021) | **Yes** (0021) | `tenant_isolation_policy` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. Shift opening float & declared cash. | `VERIFIED FROM REPOSITORY` |
| 41 | `cash_drawer_movements` | 0021 | Yes (0021) | **Yes** (0021) | `tenant_isolation_policy` | SELECT, INSERT | **Append-only**. Cash drops and payouts (SQLSTATE 55000). | `VERIFIED FROM REPOSITORY` |
| 42 | `business_day_close_records` | 0021 | Yes (0021) | **Yes** (0021) | `tenant_isolation_policy` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. SP-17 Option 17.1B day close. | `VERIFIED FROM REPOSITORY` |
| 43 | `financial_escalation_notifications` | 0022 | Yes (0022) | **Yes** (0022) | `tenant_isolation_policy` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. Delivery and ack state separation. | `VERIFIED FROM REPOSITORY` |
| 44 | `cash_drawer_escalation_reviews` | 0022 | Yes (0022) | **Yes** (0022) | `tenant_isolation_policy` | SELECT, INSERT | Isolated via `tenant_id`. Dual-custody review records. | `VERIFIED FROM REPOSITORY` |
| 45 | `kitchen_stations` | 0024 | Yes (0024) | **Yes** (0024) | `tenant_isolation_policy` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. KDS physical/virtual stations. | `VERIFIED FROM REPOSITORY` |
| 46 | `menu_item_station_routes` | 0024 | Yes (0024) | **Yes** (0024) | `tenant_isolation_policy` | SELECT, INSERT, UPDATE, DELETE | Isolated via `tenant_id`. Station routing item overrides. | `VERIFIED FROM REPOSITORY` |
| 47 | `menu_category_station_routes`| 0024 | Yes (0024) | **Yes** (0024) | `tenant_isolation_policy` | SELECT, INSERT, UPDATE, DELETE | Isolated via `tenant_id`. Category station routing fallback. | `VERIFIED FROM REPOSITORY` |
| 48 | `kitchen_tickets` | 0024 | Yes (0024) | **Yes** (0024) | `tenant_isolation_policy` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. KDS station tickets. | `VERIFIED FROM REPOSITORY` |
| 49 | `kitchen_ticket_items` | 0024 | Yes (0024) | **Yes** (0024) | `tenant_isolation_policy` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. Commercial quantity conservation. | `VERIFIED FROM REPOSITORY` |
| 50 | `kitchen_station_event_cursors`| 0024 | Yes (0024) | **Yes** (0024) | `tenant_isolation_policy` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. Gapless streaming event cursor. | `VERIFIED FROM REPOSITORY` |
| 51 | `kitchen_ticket_events` | 0024 | Yes (0024) | **Yes** (0024) | `kitchen_ticket_events_tenant_isolation` | SELECT, INSERT | **Append-only**. Ticket event audit trail (SQLSTATE 55000). | `VERIFIED FROM REPOSITORY` |
| 52 | `kitchen_waste_records` | 0024 | Yes (0024) | **Yes** (0024) | `kitchen_waste_records_tenant_isolation` | SELECT, INSERT | **Append-only**. Physical preparation waste audit log. | `VERIFIED FROM REPOSITORY` |
| 53 | `kds_device_tokens` | 0024 | Yes (0024) | **Yes** (0024) | `kds_device_tokens_tenant_isolation` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. Paired station device tokens. | `VERIFIED FROM REPOSITORY` |
| 54 | `staff_operator_credentials` | 0024 | Yes (0024) | **Yes** (0024) | `staff_operator_credentials_tenant_isolation` | SELECT, INSERT, UPDATE | Isolated via `tenant_id`. Argon2id PIN hashes & lockout state. | `VERIFIED FROM REPOSITORY` |

#### Special Treatment Tables Summary
1. **`permissions`:** The only non-tenant-isolated table. It is a shared, static catalog of system permissions with a permissive policy (`USING (true)`) and read-only (`SELECT`) grant to `asso_app_user`.
2. **`tenants`:** Root entity. Does not possess a `tenant_id` foreign key; its primary key `id` is compared directly with `current_setting('app.current_tenant_id')`.
3. **`qr_contexts` & `staff_users`:** Both maintain dual policies: a standard tenant-isolated policy for normal operations, plus a bootstrap lookup policy allowing anonymous read-only resolution when tenant context is unset (`app.current_qr_token` and `app.current_staff_auth_id` respectively).
4. **Append-Only Tables (11 Tables):** `role_audit_logs`, `approval_audit_logs`, `payment_void_events`, `external_receipt_resolution_events`, `order_hold_events`, `order_payment_captures`, `order_capture_external_receipt_allocations`, `cash_drawer_movements`, `kitchen_ticket_events`, `kitchen_waste_records`. All have database triggers enforcing SQLSTATE 55000 and explicitly revoke `UPDATE`, `DELETE`, and `TRUNCATE`.

---

### 12.4 Supabase Connection Configuration & Pooler Routing

An audit of connection routing rules for Supabase PostgreSQL was conducted against the driver configuration (`pg` v8.23.1 in `services/api/src/infra/db.ts`):

1. **Direct Connection for Migrations (IPv6):**
   - **Endpoint:** `db.[PROJECT_REF].supabase.co:5432`
   - **Username:** `postgres`
   - **Recommended Use:** Use for DDL migrations (`drizzle-kit migrate`) **when native IPv6 connectivity is available** on the executing host.
   - **Classification:** `RECOMMENDATION`

2. **Shared Session Pooler on Port 5432 (IPv4 Fallback):**
   - **Endpoint:** `[POOLER_HOST]:5432` (exact pooler host copied from Supabase Dashboard > Project Settings > Database).
   - **Recommended Use:** Use as the reliable IPv4-compatible connection for local development and migration execution.
   - **Classification:** `RECOMMENDATION`

3. **Persistent Local Fastify API Connection:**
   - **Recommended Mode:** **Session Pooler on Port 5432** (or Direct Connection if IPv6 is verified).
   - **Driver Pool Compatibility:** Fastify uses `pg.Pool` with `max: 10–20` connections. Session mode on port 5432 supports long-lived connection pools, prepared statements, and connection-level error tracking without dropping state.
   - **Classification:** `RECOMMENDATION`

4. **Shared Pooler Custom Role Username Format Requirement:**
   - **Crucial Supavisor Invariant:** When connecting through Supabase's managed connection pooler (port 5432 or 6543), the connection pooler requires the project reference in the username to route the connection to the correct tenant database:
     - For administrative user: `postgres.[PROJECT_REF]`
     - For custom runtime role: **`asso_app_user.[PROJECT_REF]`**
   - **Failure Mode if Omitted:** Connecting to the pooler with `username = 'asso_app_user'` will fail authentication with `Tenant or user not found`.
   - **Direct Connection Contrast:** On direct connections (`db.[PROJECT_REF].supabase.co:5432`), the username remains plain `asso_app_user` or `postgres`.
   - **Classification:** `VERIFIED FROM REPOSITORY` / `RECOMMENDATION`

5. **Transaction Pooler (Port 6543) Capabilities & Policy:**
   - **Clarification on DDL:** Transaction Pooler does **not** categorically prohibit DDL; standard DDL can technically execute inside transactions over port 6543.
   - **Why Transaction Pooler Remains Excluded:**
     - In transaction mode, server connections are reassigned at each transaction boundary (`COMMIT`/`ROLLBACK`).
     - Session-level state (such as connection-level variables, session temporary tables, or connection-pinned listeners) is dropped.
     - Fastify API runtime relies on `pg.Pool`, which expects connection stability. While ASSO QR Order sets tenant context inside explicit transactions with `set_config(..., true)`, any diagnostic queries or health checks outside transactions can be routed across arbitrary pooler sessions.
     - Until VG-01 (Supabase connection pooler validation under load) is formally executed, Transaction Pooler (port 6543) must **not** be used.
   - **Classification:** `RECOMMENDATION`

6. **Pooler Hostname Specification:**
   - Pooler hostnames must **never be guessed or constructed from region strings**. The exact hostname must be copied verbatim from the Supabase Project Dashboard under Database Connection Settings.
   - **Classification:** `RECOMMENDATION`

---

### 12.5 Fastify JWT Verification Implementation Deep Dive (`services/api/src/infra/jwt-verifier.ts`)

Inspection of `services/api/src/infra/jwt-verifier.ts` establishes the exact token authentication capabilities:

1. **Legacy Symmetric Secret (HS256):**
   - **Finding:** Fully implemented and active as the default algorithm (`algorithm?: 'HS256' | 'RS256'`, defaulting to `'HS256'`).
   - Sourced from: `options.secret || process.env.SUPABASE_JWT_SECRET`.
   - Cryptographic mechanism: Uses `crypto.createHmac('sha256', secret)` with `crypto.timingSafeEqual`.
   - **Classification:** `VERIFIED FROM REPOSITORY`

2. **Asymmetric Signing Keys (RS256):**
   - **Finding:** Fully implemented. Supports RS256 RSA public keys in PEM format.
   - Sourced from: `options.publicKey || process.env.SUPABASE_JWT_PUBLIC_KEY`.
   - Cryptographic mechanism: Uses `crypto.createVerify('RSA-SHA256')`.
   - **Classification:** `VERIFIED FROM REPOSITORY`

3. **JWKS-Based Verification:**
   - **Finding:** **NOT implemented**.
   - The codebase does not contain remote JWKS fetching, key caching, or background polling of `/.well-known/jwks.json`. Cryptographic keys must be provided statically via environment variables.
   - **Classification:** `VERIFIED FROM REPOSITORY`

4. **Issuer & Audience Validation:**
   - **Issuer (`iss`):** Enforced. Sourced from `process.env.SUPABASE_JWT_ISSUER`. If token claims `iss` does not match, the request fails with HTTP 401 `invalid_jwt_issuer`. In production (`NODE_ENV === 'production'`), missing issuer config fails closed with HTTP 500.
   - **Audience (`aud`):** Enforced. Defaults to `'authenticated'` (or configured via `process.env.SUPABASE_JWT_AUDIENCE`). Supports string or array of audiences. Mismatch fails with HTTP 401 `invalid_jwt_audience`.
   - **Subject (`sub`), Expiry (`exp`), and Not-Before (`nbf`):** Enforced.
   - **Classification:** `VERIFIED FROM REPOSITORY`

5. **Signing-Key Rotation Safety:**
   - Because JWKS dynamic discovery is not implemented, signing-key rotation in Supabase Auth requires updating `SUPABASE_JWT_SECRET` (or `SUPABASE_JWT_PUBLIC_KEY`) and restarting the Fastify API process.
   - **Classification:** `VERIFIED FROM REPOSITORY`

6. **Safest Compatible Configuration for New Development Project:**
   - Configure `HS256` matching the new Development project's JWT Secret.
   - Configure `SUPABASE_JWT_ISSUER=https://[DEV_PROJECT_REF].supabase.co/auth/v1`.
   - Configure `SUPABASE_JWT_AUDIENCE=authenticated`.
   - Setting `SUPABASE_JWT_ISSUER` strictly to the Development project URL guarantees that tokens issued by Production Supabase (or any other project) will be rejected with HTTP 401, creating an immutable cryptographic boundary.
   - **Classification:** `RECOMMENDATION`

---

### 12.6 Fail-Closed Development Allowlist & Startup Guard

A comprehensive Development Startup Guard specification has been formulated to prevent accidental connections to Production Supabase.

#### Verified Environment Variables in Actual Code
- `APP_DATABASE_URL`: Sourced by Fastify API runtime in `services/api/src/infra/db.ts` line 42.
- `MIGRATION_DATABASE_URL`: Sourced by Drizzle Kit in `drizzle.config.ts` line 23.
- `DIRECT_URL`: Sourced by Drizzle Kit in `drizzle.config.ts` line 24.
- `DATABASE_URL`: Sourced as fallback in `drizzle.config.ts` line 25.
- `SUPABASE_URL`: Sourced in `services/api/src/infra/jwt-verifier.ts` and `scripts/seed-localhost-demo.ts`.
- `SUPABASE_JWT_ISSUER`: Sourced in `services/api/src/infra/jwt-verifier.ts` line 47.
- `SUPABASE_DEV_PROJECT_REF`: Proposed new required variable for positive Development identification.

#### Allowlist Guard Architecture (Fails Closed)
The guard evaluates all four database entry points:

```typescript
/**
 * Fail-Closed Development Database Allowlist Guard
 */
export function assertDevelopmentDatabaseSafety(params: {
  connectionUrl?: string;
  supabaseUrl?: string;
  entryPoint: 'runtime' | 'migration' | 'bootstrap' | 'seed';
}): void {
  const PROD_PROJECT_REF = 'yznwzcouhqgnovwqcgla';
  const devProjectRef = process.env.SUPABASE_DEV_PROJECT_REF;

  // 1. Mandatory Development Project Allowlist
  if (!devProjectRef || devProjectRef.trim() === '') {
    throw new Error(
      `SAFETY VIOLATION [${params.entryPoint}]: SUPABASE_DEV_PROJECT_REF is not defined. Local development cannot run without positive Development project identification.`
    );
  }

  // 2. Strict Rejection of Production Project Reference
  const targetStr = `${params.connectionUrl || ''} ${params.supabaseUrl || ''}`;
  if (targetStr.includes(PROD_PROJECT_REF)) {
    throw new Error(
      `CRITICAL SAFETY VIOLATION [${params.entryPoint}]: Detected Production Supabase project reference (${PROD_PROJECT_REF})! Operation immediately aborted.`
    );
  }

  // 3. Positive Development Verification
  if (!targetStr.includes(devProjectRef)) {
    throw new Error(
      `SAFETY VIOLATION [${params.entryPoint}]: Target connection does not match the approved SUPABASE_DEV_PROJECT_REF (${devProjectRef}).`
    );
  }

  // 4. Runtime-Specific Role Check (Fastify API)
  if (params.entryPoint === 'runtime' && params.connectionUrl) {
    const parsed = new URL(params.connectionUrl);
    if (parsed.username.startsWith('postgres')) {
      throw new Error(
        'SECURITY VIOLATION: Fastify API runtime cannot connect as administrative user "postgres". It must connect as "asso_app_user".'
      );
    }
  }

  // 5. SSL Enforcement for Remote Connections
  if (params.connectionUrl && (params.connectionUrl.includes('supabase.co') || params.connectionUrl.includes('pooler.supabase.com'))) {
    if (!params.connectionUrl.includes('sslmode=require')) {
      throw new Error(
        `SECURITY VIOLATION [${params.entryPoint}]: Remote hosted Supabase connection must specify ?sslmode=require.`
      );
    }
  }
}
```
- **Classification:** `RECOMMENDATION`

---

### 12.7 Synthetic Seed Safety & Zero-Integration Verification

An audit of `scripts/seed-localhost-demo.ts` and its dependencies verified the following safety criteria:

1. **Synthetic Nature of Records:**
   - **Business:** "The Grand Bistro" (Tenant UUID `11111111-1111-1111-1111-111111111111`).
   - **Outlets:** "Downtown Flagship", "Uptown Express".
   - **Staff Personas:** Alice Johnson (`alice@bistro.local`), Bob Supervisor (`bob@bistro.local`), Charlie Cashier (`charlie@bistro.local`), David Expediter (`david@bistro.local`), Emma Station (`emma@bistro.local`).
   - **Phone Numbers:** `+919876543210` through `+919876543214` (fictitious Indian test sequence).
   - **Dishes:** 8 standard menu items with integer-paise prices.
   - Zero production or real customer records exist.
   - **Classification:** `VERIFIED FROM REPOSITORY`

2. **Zero Production Credentials:**
   - No production tokens, API keys, or service role secrets are embedded in the seed.
   - Operator PINs (1234, 2345, 3456, 4567, 5678) are hashed on the fly using Argon2id.
   - **Classification:** `VERIFIED FROM REPOSITORY`

3. **Strict Idempotency:**
   - Every single insert operation uses `ON CONFLICT (id) DO UPDATE SET ...` or `ON CONFLICT DO NOTHING` with fixed deterministic UUIDs. Re-running the seed produces zero duplicate rows.
   - **Classification:** `VERIFIED FROM REPOSITORY`

4. **Zero External Integrations Activated:**
   - **No Payment Gateways:** No payment intents or captures are created in live mode; `FEATURE_ONLINE_PAYMENTS` remains false.
   - **No SMS Carrier Calls:** Phone verification flags are updated directly via SQL (`is_phone_verified = true`) without calling Twilio, AWS SNS, or any SMS provider.
   - **No Push/Email Notifications:** Outbox notifications table receives zero rows; no external notification service is contacted.
   - The seed is completely offline, self-contained, and safe.
   - **Classification:** `VERIFIED FROM REPOSITORY`

---

### 12.8 Final Prerequisite Checklist for Future Development Setup

When the Product Owner authorizes provisioning and connecting to the hosted Supabase Development project, the following sequential checklist must be executed:

- [ ] **1. Project Provisioning:** Provision a separate hosted Supabase project in AWS Mumbai (`ap-south-1`). Record the new Development Project Reference (`[DEV_PROJECT_REF]`).
- [ ] **2. Connection Details Retrieval:** In the Supabase Dashboard (Project Settings > Database), retrieve:
  - Direct connection string (`db.[DEV_PROJECT_REF].supabase.co:5432`).
  - Session Pooler connection string (`[POOLER_HOST]:5432`).
  - Project JWT Secret (HS256) and Anon Key.
- [ ] **3. Runtime Role Provisioning (Administrative):**
  - Connect to the Development database as `postgres` via Supabase SQL Editor.
  - Execute `scripts/sql/bootstrap-runtime-role.sql` to create `asso_app_user` with `NOSUPERUSER, NOBYPASSRLS`.
  - Assign a secure password: `ALTER ROLE asso_app_user WITH PASSWORD '[DEV_APP_PASSWORD]';`.
- [ ] **4. Local Environment Configuration:**
  - Create local gitignored `.env.migration.dev` containing:
    `MIGRATION_DATABASE_URL=postgresql://postgres.[DEV_PROJECT_REF]:[POSTGRES_PASSWORD]@[POOLER_HOST]:5432/postgres?sslmode=require`
  - Create local gitignored `.env.api` containing:
    `APP_DATABASE_URL=postgresql://asso_app_user.[DEV_PROJECT_REF]:[DEV_APP_PASSWORD]@[POOLER_HOST]:5432/postgres?sslmode=require`
    `SUPABASE_DEV_PROJECT_REF=[DEV_PROJECT_REF]`
    `SUPABASE_URL=https://[DEV_PROJECT_REF].supabase.co`
    `SUPABASE_JWT_SECRET=[DEV_JWT_SECRET]`
    `SUPABASE_JWT_ISSUER=https://[DEV_PROJECT_REF].supabase.co/auth/v1`
  - Create local gitignored `apps/web/.env.local` containing:
    `NEXT_PUBLIC_API_BASE_URL=http://localhost:3001`
    `NEXT_PUBLIC_SUPABASE_URL=https://[DEV_PROJECT_REF].supabase.co`
    `NEXT_PUBLIC_SUPABASE_ANON_KEY=[DEV_ANON_KEY]`
- [ ] **5. Drizzle Migration Execution:**
  - Execute `pnpm db:migrate` using `MIGRATION_DATABASE_URL`.
  - Verify that all 25 migrations (`0000` through `0024`) apply cleanly and record into `drizzle.__drizzle_migrations`.
- [ ] **6. Connectivity & Role Audit:**
  - Execute `node scripts/db-health-check.mjs app` to verify that `APP_DATABASE_URL` authenticates as `asso_app_user` with `rolbypassrls = false`.
- [ ] **7. Synthetic Seed Execution:**
  - Execute the development seeding script to populate "The Grand Bistro" demo fixtures.
- [ ] **8. Localhost Acceptance Testing:**
  - Start Fastify API (`npm run dev:api:supabase`).
  - Start Next.js (`npm run dev:web`).
  - Conduct Product Owner walkthrough against the Development Supabase backend.

---

### 12.9 Preflight Verification Certification

All technical verification requirements of `PO-DIR-ASSO-SUPABASE-DEV-PREFLIGHT-VERIFICATION-01` are satisfied:
- No network connections were made to any hosted database.
- Production Supabase (`yznwzcouhqgnovwqcgla`) remains completely untouched and isolated.
- Zero credentials or secrets were accessed or exposed.
- No application source code, migrations, or configurations were modified.

---

## 13. Development Setup Authorization Gate (PO-DIR-ASSO-SUPABASE-DEV-FINAL-READINESS-GATE-01)

Pursuant to directive `PO-DIR-ASSO-SUPABASE-DEV-FINAL-READINESS-GATE-01`, this section constitutes the definitive, final technical authorization gate prior to provisioning and connecting ASSO QR Order to a dedicated hosted Supabase Development project.

All audits and analyses in this section were conducted under strict read-only parameters:
- Zero connections were established to Production Supabase (`yznwzcouhqgnovwqcgla`) or Development Supabase.
- Zero SQL, DDL, DML, migrations, seeds, or inspection commands were executed against any hosted service.
- Zero secrets or credential strings were accessed or logged.
- Historical migrations `0000` through `0024` remain completely unmodified and frozen.
- Zero Git commands were executed.

---

### 13.1 Complete SQL Privilege Matrix for `asso_app_user` (All 54 Tables)

An exhaustive, statement-by-statement inspection of all 25 committed migration files (`0000_clammy_sway.sql` through `0024_kitchen_fulfillment_foundation.sql`) was conducted to establish the exact SQL privilege matrix for the runtime role `asso_app_user`.

#### Master 54-Table Privilege Matrix

| # | Table Name | Origin | SELECT | INSERT | UPDATE | DELETE | TRUNCATE / TRIGGER | Sequences | Functions | Grant Migrations | Flagged Deficits / Operational Scope |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `tenants` | 0000 | Yes | No | No | No | None | None | N/A | 0001 | ⚠️ **DEFICIT:** Lacks UPDATE for `updateBusinessOperation` |
| 2 | `outlets` | 0000 | Yes | No | Partial | No | None | None | N/A | 0001, 0024 | ⚠️ **DEFICIT:** UPDATE only on kitchen columns (0024); lacks general UPDATE |
| 3 | `staff_users` | 0000 | Yes | No | Partial | No | Revoked (0008) | None | N/A | 0001, 0008 | ⚠️ **DEFICIT:** Lacks INSERT for staff provisioning; UPDATE column-scoped (0008) |
| 4 | `staff_outlet_assignments` | 0000 | Yes | No | No | No | None | None | N/A | 0001 | ⚠️ **DEFICIT:** Lacks INSERT and DELETE for staff outlet management |
| 5 | `menu_categories` | 0000 | Yes | No | No | No | None | None | N/A | 0001 | ⚠️ **DEFICIT:** Lacks INSERT, UPDATE, DELETE for menu administration |
| 6 | `menu_items` | 0000 | Yes | No | Yes | No | None | None | N/A | 0001, 0012 | ⚠️ **DEFICIT:** Lacks INSERT for creating new menu dishes (UPDATE granted 0012) |
| 7 | `menu_item_outlet_overrides` | 0000 | Yes | Yes | Yes | No | Revoked (0013) | None | N/A | 0001, 0012, 0013 | Verified. Soft-delete enforced by revoking DELETE in 0013 |
| 8 | `service_contexts` | 0000 | Yes | No | Partial | No | None | None | N/A | 0001, 0016 | Verified. Column UPDATE on `context_generation` granted in 0016 |
| 9 | `qr_contexts` | 0000 | Yes | No | No | No | None | None | N/A | 0001 | Verified. Read-only token lookup; generation via admin |
| 10 | `guest_sessions` | 0000 | Yes | Yes | Yes | No | None | None | N/A | 0001 | Verified. Guest session token management |
| 11 | `table_sessions` | 0000 | Yes | Yes | Yes | No | None | None | N/A | 0001 | Verified. Single-open session lifecycle |
| 12 | `bills` | 0000 | Yes | Yes | Yes | No | None | None | N/A | 0001 | Verified. Bill accumulation and status settlement |
| 13 | `orders` | 0000 | Yes | Yes | Yes | No | None | None | N/A | 0001 | Verified. Customer and staff order placement |
| 14 | `order_lines` | 0000 | Yes | Yes | No | No | None | None | N/A | 0001 | Verified. Immutable order line snapshots |
| 15 | `outlet_order_counters` | 0000 | Yes | Yes | Yes | No | None | None | N/A | 0001 | Verified. Sequential order numbering allocator |
| 16 | `idempotency_keys` | 0000 | Yes | Yes | Yes | No | None | None | N/A | 0001 | Verified. Request replay deduplication cache |
| 17 | `staff_sessions` | 0002 | Yes | Yes | Yes | No | None | None | N/A | 0002 | Verified. Staff session tracking and activity updates |
| 18 | `permissions` | 0006 | Yes | No | No | No | None | None | N/A | 0006 | Verified. Global permissions catalog (read-only) |
| 19 | `role_templates` | 0006 | Yes | Yes | Yes | No | None | None | N/A | 0006 | Verified. Role definition management |
| 20 | `role_permissions` | 0006 | Yes | Yes | Yes | Yes | None | None | N/A | 0006 | Verified. Full permission mapping management |
| 21 | `staff_role_assignments` | 0006 | Yes | Yes | Yes | No | Revoked (0007) | None | N/A | 0006, 0007 | Verified. Staff role mapping (DELETE revoked in 0007) |
| 22 | `role_audit_logs` | 0006 | Yes | Yes | No | No | Revoked (0007, 0008) | None | N/A | 0006, 0007, 0008 | Verified. Immutable append-only audit trail (SQLSTATE 55000) |
| 23 | `approval_policies` | 0009 | Yes | Yes | Yes | No | Revoked (0009) | None | N/A | 0009 | Verified. Approval thresholds and policy definitions |
| 24 | `approval_requests` | 0009 | Yes | Yes | Partial | No | Revoked (0009, 0010) | None | N/A | 0009, 0010 | Verified. Column UPDATE on resolution fields (0010) |
| 25 | `approval_delegations` | 0009 | Yes | Yes | Yes | No | Revoked (0009) | None | N/A | 0009 | Verified. Temporary manager authority delegation |
| 26 | `approval_audit_logs` | 0009 | Yes | Yes | No | No | Revoked (0009) | None | N/A | 0009 | Verified. Immutable append-only approval trail |
| 27 | `payments` | 0014 | Yes | Yes | No | No | Revoked (0014) | None | N/A | 0014 | Verified. Append-only tender records |
| 28 | `payment_void_events` | 0014 | Yes | Yes | No | No | Revoked (0014) | None | N/A | 0014 | Verified. Append-only cashier void trail |
| 29 | `external_money_receipts` | 0014 | Yes | Yes | Partial | No | Revoked (0014) | None | N/A | 0014 | Verified. Column UPDATE on resolution fields (0014) |
| 30 | `refund_records` | 0014 | Yes | Yes | No | No | Revoked (0014) | None | N/A | 0014 | Verified. Append-only payment refund ledger |
| 31 | `bill_adjustments` | 0014 | Yes | Yes | No | No | Revoked (0014) | None | N/A | 0014 | Verified. Append-only discount and round-off ledger |
| 32 | `external_receipt_resolution_events` | 0014 | Yes | Yes | No | No | Revoked (0014) | None | N/A | 0014 | Verified. Append-only Path A/B resolution log |
| 33 | `payment_reference_registry` | 0015 | Yes | Yes | Partial | No | Revoked (0015) | None | N/A | 0015 | Verified. Column UPDATE on status/payment (0015) |
| 34 | `payment_intents` | 0016 | Yes | Yes | Yes | No | None | None | N/A | 0016 | Verified. Pay-first intent status lifecycle |
| 35 | `order_hold_events` | 0016 | Yes | Yes | No | No | None | None | N/A | 0016 | Verified. Append-only hold placement/release log |
| 36 | `order_payment_captures` | 0016 | Yes | Yes | No | No | None | None | N/A | 0016 | Verified. Append-only captured tender record |
| 37 | `order_payment_refunds` | 0017 | Yes | Yes | Yes | No | None | None | N/A | 0017 | Verified. Pay-first genuine refund tracking |
| 38 | `order_capture_external_receipt_allocations` | 0017 | Yes | Yes | No | No | None | None | N/A | 0017 | Verified. Append-only capture allocation |
| 39 | `external_receipt_reversals` | 0019 | Yes | Yes | No | No | Revoked (0019) | None | N/A | 0019 | Verified. Append-only Route 1 reversal log |
| 40 | `cash_drawer_shifts` | 0021 | Yes | Yes | Yes | No | None | None | N/A | 0021 | Verified. Shift opening, reconciliation, closure |
| 41 | `cash_drawer_movements` | 0021 | Yes | Yes | No | No | Revoked (0021) | None | N/A | 0021 | Verified. Append-only cash drops/payouts (SQLSTATE 55000) |
| 42 | `business_day_close_records` | 0021 | Yes | Yes | No | No | None | None | N/A | 0021 | Verified. Immutable day-close summary record |
| 43 | `financial_escalation_notifications` | 0022 | Yes | Yes | Yes | No | None | None | N/A | 0022 | Verified. Outbox delivery and ack updates |
| 44 | `cash_drawer_escalation_reviews` | 0022 | Yes | Yes | No | No | None | None | N/A | 0022 | Verified. Dual-custody review records |
| 45 | `kitchen_stations` | 0024 | Yes | Yes | Yes | No | None | None | N/A | 0024 | Verified. Station provisioning and status |
| 46 | `menu_item_station_routes` | 0024 | Yes | Yes | Yes | Yes | None | None | N/A | 0024 | Verified. Station item routing overrides |
| 47 | `menu_category_station_routes` | 0024 | Yes | Yes | Yes | Yes | None | None | N/A | 0024 | Verified. Category station routing fallback |
| 48 | `kitchen_tickets` | 0024 | Yes | Yes | Yes | No | None | None | N/A | 0024 | Verified. KDS ticket status transitions |
| 49 | `kitchen_ticket_items` | 0024 | Yes | Yes | Yes | No | None | None | N/A | 0024 | Verified. Ticket line item fulfillment quantities |
| 50 | `kitchen_station_event_cursors` | 0024 | Yes | Yes | Yes | No | None | None | N/A | 0024 | Verified. Gapless sequence allocator |
| 51 | `kitchen_ticket_events` | 0024 | Yes | Yes | No | No | Revoked (0024) | None | N/A | 0024 | Verified. Append-only KDS event stream |
| 52 | `kitchen_waste_records` | 0024 | Yes | Yes | No | No | Revoked (0024) | None | N/A | 0024 | Verified. Append-only physical waste log |
| 53 | `kds_device_tokens` | 0024 | Yes | Yes | Yes | No | None | None | N/A | 0024 | Verified. Paired device session tracking |
| 54 | `staff_operator_credentials` | 0024 | Yes | Yes | Yes | No | None | None | N/A | 0024 | Verified. Argon2id PIN hashes & lockout state |

#### Privilege Analysis Findings

1. **Default Privileges (`ALTER DEFAULT PRIVILEGES`):**
   - **Finding:** Neither the migration sequence `0000`–`0024` nor `scripts/sql/bootstrap-runtime-role.sql` executes `ALTER DEFAULT PRIVILEGES`.
   - **Classification:** `VERIFIED FROM REPOSITORY`
   - **Consequence:** In PostgreSQL, tables created by `postgres` receive zero default privileges for any other role. Any future migration that introduces tables or sequences without explicit `GRANT ... TO asso_app_user` will be completely inaccessible to the application role.

2. **Sequence Privileges:**
   - **Finding:** The business schema contains **zero PostgreSQL sequences** or `serial` columns.
   - **Classification:** `VERIFIED FROM REPOSITORY`
   - **Evidence:** All primary keys across all 54 tables use UUIDs (`gen_random_uuid()`), and sequential allocators (`outlet_order_counters`, `kitchen_station_event_cursors`) use integer columns managed via atomic row locking (`SELECT ... FOR UPDATE`).
   - The only sequence in the database is `drizzle.__drizzle_migrations_id_seq`, which is owned and touched strictly by `postgres` during migration runs.

3. **Function Privileges:**
   - **Finding:** All 24 database trigger functions defined across migrations `0000`–`0024` (such as `fn_enforce_role_audit_immutability`, `fn_validate_payment_void_insert`, `fn_enforce_kitchen_event_immutability`) reside in `public` and have default `EXECUTE` privileges granted to `PUBLIC`.
   - **Classification:** `VERIFIED FROM REPOSITORY`
   - All trigger functions execute within the caller's transaction context during DML operations.

4. **Identified Privilege Deficits for Workstream 1A Administrative Operations:**
   - **Finding:** When Fastify connects as `asso_app_user` against a hosted PostgreSQL database, administrative operations implemented in Workstream 1A will **fail with SQLSTATE 42501 (insufficient_privilege)** on the following tables:
     - `tenants`: Lacks `UPDATE` (required for editing business details, legal name, currency).
     - `outlets`: Lacks general `UPDATE` on name, tax toggle, timezone, cutoff time (migration 0024 granted column-level UPDATE only on kitchen fields).
     - `staff_users`: Lacks `INSERT` (required for adding new staff members; 0008 only granted column-level UPDATE).
     - `staff_outlet_assignments`: Lacks `INSERT` and `DELETE` (required for assigning staff to outlets).
     - `menu_categories`: Lacks `INSERT`, `UPDATE`, and `DELETE` (required for category management).
     - `menu_items`: Lacks `INSERT` (required for dish creation; 0012 granted UPDATE only).
   - **Why Tests Succeeded Historically:** In the PGlite test harness (`pglite-isolated-migration-rls.test.mjs`), test fixtures and administrative setup run under the default superuser/owner connection, and `SET ROLE asso_app_user` was applied only to specific customer and staff fulfillment assertion blocks. In hosted Supabase, Fastify connects permanently as `asso_app_user`.
   - **Classification:** `BLOCKED` (Workstream 1A administrative mutations are blocked until a forward-only migration granting these privileges is applied).

---

### 13.2 Fastify Tenant Context Lifecycle & Connection Pooling Leakage Assessment

A complete trace of the request lifecycle from HTTP ingestion through database connection pooling and back to the HTTP response was conducted across `services/api/src/server.ts`, `services/api/src/plugins/database.ts`, and `packages/db/src/infra/transaction-context.ts`.

#### End-to-End Request Lifecycle Trace

```
1. Client HTTP Request (/staff/v1/... or /customer/v1/...)
   │
   ▼
2. Fastify Server (`services/api/src/server.ts`)
   ├─ genReqId generates unique `req_<hex>` trace ID (attached to request.traceId)
   ├─ Sensitive header redaction configured on logger (authorization, cookies, tokens)
   └─ Content-Type parser stores raw body buffer for signature validation
   │
   ▼
3. Route Pre-Handler Hook (`services/api/src/modules/staff/staff.routes.ts`)
   ├─ Extracts Bearer JWT from `Authorization` header
   ├─ Verifies signature & claims via `fastify.jwtVerifier.verify(token)`
   └─ Invokes `withStaffAuthResolutionTransaction(fastify.db, ...)`
        │
        ├─ Acquires client from pg.Pool
        ├─ Begins transaction (`BEGIN`)
        ├─ SELECT set_config('app.current_staff_auth_id', $1, true)
        ├─ Queries `staff_users` (permitted by `staff_users_auth_lookup_policy`)
        ├─ Resolves tenant_id; sets `set_config('app.current_tenant_id', $tenant, true)`
        ├─ Validates/upserts `staff_sessions` (1h idle, 12h absolute, revocation check)
        ├─ Commits transaction (`COMMIT`)
        └─ PostgreSQL automatically CLEARS `app.current_*` variables (is_local = true)
   │
   ▼
4. Route Handler Execution (`staff.routes.ts`)
   ├─ Invokes `fastify.withStaffTenantTransaction(principal, async (tx) => { ... })`
   │    │
   │    ├─ Acquires client from pg.Pool
   │    ├─ Begins transaction (`BEGIN`)
   │    ├─ Parameterized: `SELECT set_config('app.current_tenant_id', ${principal.tenantId}, true)`
   │    ├─ (Optional) Validates `staff_outlet_assignments` if targetOutletId is specified
   │    ├─ Executes business domain logic within `tx`
   │    │    └─ Every DML/SELECT is governed by RLS matching `app.current_tenant_id`
   │    ├─ Commits transaction (`COMMIT`)
   │    └─ PostgreSQL automatically CLEARS `app.current_tenant_id` (is_local = true)
   │
   ▼
5. Connection Return to Pool
   └─ Client returned to pg.Pool completely clean with no session variables lingering
   │
   ▼
6. HTTP Response
   └─ Reply formatted according to OpenAPI schemas; traceId propagated
```

#### Detailed Lifecycle & Hygiene Invariants

1. **Transaction-Local Setting (`is_local = true`):**
   - Both `withStaffTenantTransaction` and `withTenantTransaction` execute:
     `SELECT set_config('app.current_tenant_id', $1, true)`
   - The 3rd argument `true` (`is_local`) is mandatory. In PostgreSQL, `is_local = true` binds the setting strictly to the active transaction.
   - Upon `COMMIT` or `ROLLBACK`, PostgreSQL automatically reverts the parameter to its pre-transaction state (which is empty/unset).

2. **Mid-Transaction Failure Behavior:**
   - If an error occurs inside the transaction callback, Drizzle ORM automatically issues `ROLLBACK`.
   - The transaction-local setting is immediately discarded by PostgreSQL upon rollback.
   - The inserted/updated rows are undone, and no context remains.

3. **Pre-Transaction Failure Behavior:**
   - If principal validation fails (e.g. malformed UUID, missing tenant ID), `withStaffTenantTransaction` throws `TenantContextError` **before** opening a transaction or acquiring a connection from the pool.
   - Zero database queries are executed.

4. **Cross-Connection Leakage Assessment (Connection Pool Hygiene):**
   - Fastify utilizes `pg.Pool`. When a client is returned to the pool after transaction completion, could a subsequent query on the same connection inherit the previous request's tenant context?
   - **Finding:** **ZERO leakage risk.** Because `is_local = true` was supplied, PostgreSQL's transaction engine purges the setting.
   - When the next request acquires that connection, if it executes a query outside a tenant transaction, `current_setting('app.current_tenant_id', true)` returns `NULL`.
   - RLS evaluates `"tenant_id" = NULL`, which produces `FALSE` for all rows. The query returns **0 rows (fail-closed)**.

5. **Anonymous & Dual-Policy Endpoints:**
   - **QR Scan Bootstrap:** `withQrBootstrapTransaction` (`packages/db/src/infra/transaction-context.ts` line 150) begins with tenant unset. It sets `app.current_qr_token` with `is_local = true`. The RLS policy `qr_contexts_bootstrap_lookup_policy` permits reading only the row matching `token = app.current_qr_token AND is_revoked = false`. Once resolved, it sets `app.current_tenant_id` inside that same transaction to fetch outlet metadata, then commits and clears.
   - **Staff Auth Bootstrap:** `withStaffAuthResolutionTransaction` (line 261) sets `app.current_staff_auth_id` with `is_local = true`. The policy `staff_users_auth_lookup_policy` permits reading only the row where `supabase_user_id = app.current_staff_auth_id`. Once resolved, it sets `app.current_tenant_id` to validate sessions, then commits and clears.

6. **Empirical Automated Test Evidence:**
   - The repository contains automated tests in `packages/db/src/tests/pglite-isolated-migration-rls.test.mjs` verifying this exact behavior:
     - **Suite 4.1 (lines 805–812):** Verifies that `set_config(..., true)` is automatically cleared across both `COMMIT` and `ROLLBACK` on the same connection.
     - **Suite 7.10 (lines 1352–1368):** Verifies connection state hygiene — executes `withStaffTenantTransaction` for Tenant A, then immediately executes a raw `SELECT * FROM outlets` on the reused connection; asserts `rows.length === 0`.
     - **Suite 7.11 (lines 1370–1398):** Verifies error rollback safety — injects an error inside a transaction; asserts that transaction cleanly rolls back and leaves no dirty state on the connection.
   - **Classification:** `VERIFIED FROM REPOSITORY`

---

### 13.3 JWT Verification Readiness & Supabase JWKS Evaluation

Inspection of `services/api/src/infra/jwt-verifier.ts` establishes the technical readiness of the JWT verification subsystem.

#### Subsystem Capabilities

1. **Supported Cryptographic Algorithms:**
   - **HS256 (HMAC-SHA256):** Fully supported via `crypto.createHmac` and `crypto.timingSafeEqual` (lines 126–149).
   - **RS256 (RSA-SHA256):** Fully supported via `crypto.createVerify('RSA-SHA256')` with PEM public keys (lines 150–172).
   - **Unsecured Tokens (`alg: 'none'`):** Explicitly rejected with HTTP 401 `unsupported_jwt_algorithm` (lines 106–112).
   - **Algorithm Confusion:** Strictly prevented; header `alg` must exactly match configured algorithm (lines 114–120).

2. **Standard Claims Validation:**
   - **Subject (`sub`):** Mandatory non-empty string (lines 192–195).
   - **Expiration (`exp`):** Mandatory numeric timestamp; rejects expired tokens with HTTP 401 `jwt_expired` (lines 197–208).
   - **Not-Before (`nbf`):** Enforced if present; rejects future tokens with HTTP 401 `jwt_not_yet_valid` (lines 211–215).
   - **Audience (`aud`):** Enforced against configured audience (defaults to `'authenticated'`); mismatch rejects with HTTP 401 `invalid_jwt_audience` (lines 218–231).
   - **Issuer (`iss`):** Enforced against `SUPABASE_JWT_ISSUER`; mismatch rejects with HTTP 401 `invalid_jwt_issuer` (lines 234–249).
   - **Session ID (`session_id`):** Mandatory UUID string matching Supabase Auth session format; rejects with HTTP 401 (lines 254–272).
   - **Authentication Time (`auth_time`):** Mandatory numeric timestamp (lines 275–285).

3. **Supabase JWKS Readiness & Evaluation:**
   - **Finding:** **JWKS dynamic verification is NOT implemented.**
   - `jwt-verifier.ts` does not contain HTTP fetching, in-memory caching, or polling of `/.well-known/jwks.json`. Cryptographic keys must be provided statically via environment variables.
   - **Supabase Asymmetric Key Rotation Behavior:**
     - By default, hosted Supabase Auth provides a static JWT secret (HS256) in the dashboard.
     - If an asymmetric key (RS256) is configured and Supabase Auth rotates the signing key, Fastify will fail to verify new tokens (rejecting with HTTP 401 `invalid_jwt_signature`) until `SUPABASE_JWT_PUBLIC_KEY` is manually updated in the environment and the Fastify process is restarted.
   - **Development Project Recommendation:**
     - For the Development Supabase project, configure **HS256 symmetric verification** using `SUPABASE_JWT_SECRET` copied from the Supabase Project Dashboard.
     - HS256 does not rotate automatically, eliminating unexpected rotation failures during development.
     - Sourcing `SUPABASE_JWT_ISSUER=https://[DEV_PROJECT_REF].supabase.co/auth/v1` ensures that tokens issued by Production Supabase or any other project are rejected immediately.
     - Dynamic JWKS key discovery should be implemented as an architectural hardening item prior to Production deployment, but is NOT a blocker for Development setup.
   - **Classification:** `VERIFIED FROM REPOSITORY` / `RECOMMENDATION`

---

### 13.4 Migration Connection Correction & Supabase Dashboard Guidance

To correct earlier preliminary assumptions, the following clarifications are formally established:

1. **Advisory Locks Correction:**
   - **Correction:** Drizzle Kit (`drizzle-kit` v0.31.11) does **NOT** use PostgreSQL session advisory locks (`pg_advisory_lock` / `pg_advisory_unlock`).
   - **Verification:** Inspection of `node_modules/drizzle-orm/pg-core/dialect.js` and `node_modules/drizzle-kit/bin.cjs` demonstrates that Drizzle Kit tracks migrations exclusively via the `drizzle.__drizzle_migrations` table and wraps statements inside `session.transaction(async (tx) => { ... })`.
   - **Classification:** `VERIFIED FROM REPOSITORY`

2. **Connection Routing Architecture (Supabase):**
   - **Direct Connection (Port 5432):**
     - Endpoint: `db.[PROJECT_REF].supabase.co:5432`
     - Network Requirement: **Requires IPv6 routing**. Many residential/office ISPs and cloud environments lack native IPv6, causing connection timeouts (`ETIMEDOUT`).
     - DDL & Migrations: Fully supported when IPv6 is available.
   - **Session Pooler (Port 5432):**
     - Endpoint: `[POOLER_HOST]:5432` (e.g. `aws-0-[REGION].pooler.supabase.com:5432`)
     - Network Requirement: **Universal IPv4 and IPv6 support worldwide**.
     - DDL & Migrations: Fully supported.
     - Long-Running API: Fully compatible with Fastify's `pg.Pool`.
   - **Transaction Pooler (Port 6543):**
     - Endpoint: `[POOLER_HOST]:6543`
     - Why Prohibited: In transaction mode, server connections are reassigned at each transaction boundary. Session settings, temporary state, and connection-pinned prepared statements are dropped. Although standard DDL inside transactions is technically supported by Supavisor, transaction pooling has not passed Validation Gate VG-01. Transaction Pooler must **NOT** be used.
   - **Classification:** `RECOMMENDATION`

3. **Supabase Dashboard Connection String Retrieval:**
   - In the Supabase Dashboard, navigate to:
     **Project Settings** (gear icon, lower left) ➔ **Database**.
   - Under **Connection parameters**:
     - Host: `db.[DEV_PROJECT_REF].supabase.co` (Direct IPv6).
   - Under **Connection pooling** (Supavisor):
     - Ensure Mode is set to **Session** (Port 5432).
     - Copy the **Session pooler connection string**.
   - **Crucial Custom Role Username Syntax:**
     - When connecting through the pooler (port 5432), Supavisor requires the project reference in the username:
       - For administrative user: `postgres.[DEV_PROJECT_REF]`
       - For application user: `asso_app_user.[DEV_PROJECT_REF]`
     - Omission of `.[DEV_PROJECT_REF]` will cause the pooler to reject the connection with `Tenant or user not found`.
   - **Classification:** `RECOMMENDATION`

---

### 13.5 Reconciled Master RLS Category Inventory (All 54 Tables)

To rectify minor classification ambiguities in earlier drafts, all 54 tables in the schema are categorized into mutually exclusive, exhaustive groups:

```
Category A: Global Reference Catalog (1 Table)
Category B: Core Business Tables — Single Tenant Policy (23 Tables)
Category C: Special Dual-Policy Tables (2 Tables)
Category D: FORCE ROW LEVEL SECURITY Group (28 Tables)
─────────────────────────────────────────────────────────
Total: 1 + 23 + 2 + 28 = Exactly 54 Tables
```

#### Detailed Category Breakdown

1. **Category A: Global Reference Catalog (1 Table)**
   - `permissions` (Migration 0006): Not tenant-isolated. Protected by `permissions_read_policy` (`USING (true)`). Read-only `SELECT` grant to `asso_app_user`.

2. **Category B: Core Business Tables — Single Tenant Policy (23 Tables)**
   - Tables with standard `tenant_isolation_policy` comparing `tenant_id` (or `id` for `tenants`) with `NULLIF(current_setting('app.current_tenant_id', true), '')::uuid`:
   - `tenants` (Root entity; isolated via `id = current_setting(...)`)
   - `outlets`
   - `staff_outlet_assignments`
   - `menu_categories`
   - `menu_items`
   - `menu_item_outlet_overrides`
   - `service_contexts`
   - `guest_sessions`
   - `table_sessions`
   - `bills`
   - `orders`
   - `order_lines`
   - `outlet_order_counters`
   - `idempotency_keys`
   - `staff_sessions`
   - `role_templates`
   - `role_permissions`
   - `staff_role_assignments`
   - `role_audit_logs`
   - `approval_policies`
   - `approval_requests`
   - `approval_delegations`
   - `approval_audit_logs`

3. **Category C: Special Dual-Policy Tables (2 Tables)**
   - Tables that require dual policies to support unauthenticated or bootstrap operations before tenant context is bound:
   - `qr_contexts`:
     - Policy 1: `qr_contexts_tenant_isolation_policy` (`tenant_id = app.current_tenant_id`)
     - Policy 2: `qr_contexts_bootstrap_lookup_policy` (`token = app.current_qr_token AND is_revoked = false`)
   - `staff_users`:
     - Policy 1: `tenant_isolation_policy` (`tenant_id = app.current_tenant_id`)
     - Policy 2: `staff_users_auth_lookup_policy` (`supabase_user_id = app.current_staff_auth_id`)

4. **Category D: FORCE ROW LEVEL SECURITY Group (28 Tables)**
   - Tables where `ALTER TABLE "<name>" FORCE ROW LEVEL SECURITY;` is explicitly applied to enforce RLS even against table owners:
   - **Financial Ledgers (13 Tables):**
     - `payments`, `payment_void_events`, `external_money_receipts`, `refund_records`, `bill_adjustments`, `external_receipt_resolution_events`, `payment_reference_registry`, `payment_intents`, `order_hold_events`, `order_payment_captures`, `order_payment_refunds`, `order_capture_external_receipt_allocations`, `external_receipt_reversals`.
   - **Cash Drawer & Day-Close (5 Tables):**
     - `cash_drawer_shifts`, `cash_drawer_movements`, `business_day_close_records`, `financial_escalation_notifications`, `cash_drawer_escalation_reviews`.
   - **KDS Kitchen Fulfillment (10 Tables):**
     - `kitchen_stations`, `menu_item_station_routes`, `menu_category_station_routes`, `kitchen_tickets`, `kitchen_ticket_items`, `kitchen_station_event_cursors`, `kitchen_ticket_events`, `kitchen_waste_records`, `kds_device_tokens`, `staff_operator_credentials`.

- **Classification:** `VERIFIED FROM REPOSITORY`

---

### 13.6 Synthetic Seed Execution Security & Bootstrap Privilege Model

An analysis of `scripts/seed-localhost-demo.ts` and the role model resolves the security boundaries for initial database seeding:

1. **Why Seeding Cannot Execute Under `asso_app_user`:**
   - **Privilege Block:** As proven in §13.1, `asso_app_user` lacks `INSERT` privileges on `tenants`, `outlets`, `staff_users`, and `menu_categories`.
   - **RLS Paradox:** The `tenants` table requires `app.current_tenant_id` to match `id`. But during initial bootstrapping, no tenant exists. You cannot bind `app.current_tenant_id` to a tenant prior to its creation.
   - **Conclusion:** Synthetic seeding is an **administrative bootstrapping operation** and must execute under an administrative connection (`postgres` user) or an explicit provisioning role.

2. **Dedicated Development Seeding Safeguard (`scripts/seed-dev-supabase.ts`):**
   - The current localhost seeder (`scripts/seed-localhost-demo.ts`) aborts if it detects cloud URLs (`aws.`, `pooler.`, `supabase.co`).
   - A dedicated script for hosted Development seeding (`scripts/seed-dev-supabase.ts`) must be created with explicit guards:
     - Reads `SUPABASE_DEV_PROJECT_REF` from the environment.
     - Strictly checks that the connection URL and Supabase URL contain `SUPABASE_DEV_PROJECT_REF`.
     - Strictly checks that the connection URL does **NOT** contain `yznwzcouhqgnovwqcgla`.
     - Fails closed if `NODE_ENV === 'production'`.
   - **Classification:** `RECOMMENDATION`

---

### 13.7 Final Authorization Gate Summary & Action Plan

#### Remaining Code Changes Required (Prior to Development Usage)

1. **Forward-Only Grant Migration (`0025_workstream_1a_admin_grants.sql`):**
   - Must be authored to grant `asso_app_user` the necessary DML permissions for Workstream 1A:
     - `GRANT UPDATE ON "tenants" TO asso_app_user;`
     - `GRANT UPDATE (name, timezone, business_day_cutoff_time, tax_enabled) ON "outlets" TO asso_app_user;`
     - `GRANT INSERT ON "staff_users" TO asso_app_user;`
     - `GRANT INSERT, DELETE ON "staff_outlet_assignments" TO asso_app_user;`
     - `GRANT INSERT, UPDATE, DELETE ON "menu_categories" TO asso_app_user;`
     - `GRANT INSERT ON "menu_items" TO asso_app_user;`
   - *Classification:* `RECOMMENDATION` (Required before Fastify admin routes can write to hosted DB).

2. **Fastify Development Startup Guard (`services/api/src/infra/db.ts`):**
   - Integrate `assertDevelopmentDatabaseSafety` to verify `SUPABASE_DEV_PROJECT_REF`, reject `yznwzcouhqgnovwqcgla`, and reject `username = 'postgres'`.
   - *Classification:* `RECOMMENDATION`

3. **Hosted Development Seeder (`scripts/seed-dev-supabase.ts`):**
   - Author specialized seeder wrapped with the allowlist safety guard.
   - *Classification:* `RECOMMENDATION`

4. **Package Script Addition (`package.json`):**
   - Add `"dev:api:supabase": "node services/api/src/server.ts"` to run Fastify against hosted Development.
   - *Classification:* `RECOMMENDATION`

#### Remaining Configuration Changes Required (Local Developer Files)

1. `.env.migration.dev` (gitignored):
   ```ini
   MIGRATION_DATABASE_URL=postgresql://postgres.[DEV_PROJECT_REF]:[POSTGRES_PASSWORD]@[POOLER_HOST]:5432/postgres?sslmode=require
   DATABASE_SSL=true
   ```
2. `.env.api` (gitignored):
   ```ini
   PORT=3001
   HOST=127.0.0.1
   LOG_LEVEL=debug
   APP_DATABASE_URL=postgresql://asso_app_user.[DEV_PROJECT_REF]:[APP_PASSWORD]@[POOLER_HOST]:5432/postgres?sslmode=require
   DATABASE_SSL=true
   DATABASE_MAX_CONNECTIONS=10
   SUPABASE_DEV_PROJECT_REF=[DEV_PROJECT_REF]
   SUPABASE_URL=https://[DEV_PROJECT_REF].supabase.co
   SUPABASE_JWT_SECRET=[DEV_JWT_SECRET]
   SUPABASE_JWT_ISSUER=https://[DEV_PROJECT_REF].supabase.co/auth/v1
   SUPABASE_JWT_AUDIENCE=authenticated
   ```
3. `apps/web/.env.local` (gitignored):
   ```ini
   NEXT_PUBLIC_API_BASE_URL=http://localhost:3001
   NEXT_PUBLIC_SUPABASE_URL=https://[DEV_PROJECT_REF].supabase.co
   NEXT_PUBLIC_SUPABASE_ANON_KEY=[DEV_ANON_KEY]
   ```

#### Step-by-Step Development Project Provisioning Steps

1. **Step 1: Create Supabase Project:** Provision a new Supabase project in AWS Mumbai (`ap-south-1`). Note the Project Reference (`[DEV_PROJECT_REF]`).
2. **Step 2: Collect Connection Parameters:** From Project Settings ➔ Database, obtain the Session Pooler connection string (`[POOLER_HOST]:5432`), database password, and JWT Secret.
3. **Step 3: Execute Role Bootstrap:** In the Supabase SQL Editor, run `scripts/sql/bootstrap-runtime-role.sql` as `postgres`. Assign a secure password to `asso_app_user`.
4. **Step 4: Execute Drizzle Migrations:** Execute `pnpm db:migrate` using `MIGRATION_DATABASE_URL` pointing to `postgres.[DEV_PROJECT_REF]@[POOLER_HOST]:5432`.
5. **Step 5: Apply Grant Migration:** Apply forward-only migration `0025` to grant administrative DML to `asso_app_user`.
6. **Step 6: Populate Synthetic Demo Data:** Run the development seeder using administrative credentials.
7. **Step 7: Start Development Servers:** Start Fastify (`npm run dev:api:supabase`) and Next.js (`npm run dev:web`). Perform manual localhost acceptance walkthrough.

---

### 13.8 Clear GO / NO-GO Recommendation for Development Database Writes

| Activity | Recommendation | Technical Condition / Rationale |
|---|---|---|
| **Replaying Migrations `0000`–`0024` on Fresh Development DB** | **GO** | **Approved to proceed** once the Product Owner creates the project and executes `scripts/sql/bootstrap-runtime-role.sql` via SQL Editor. Migrations are 100% verified and sequential. |
| **Synthetic Demo Seeding on Fresh Development DB** | **GO** | **Approved to proceed** using administrative connection (`postgres`) with mandatory allowlist guard verifying `SUPABASE_DEV_PROJECT_REF`. |
| **Workstream 1A Administrative Writes via Fastify Runtime** | **NO-GO** | **BLOCKED** until forward-only migration `0025_workstream_1a_admin_grants.sql` is applied. `asso_app_user` currently lacks `INSERT`/`UPDATE` grants on core admin tables. |
| **Ordering & Kitchen Operations via Fastify Runtime** | **GO** | Full privileges verified on `orders`, `order_lines`, `bills`, `kitchen_tickets`, `kitchen_ticket_items`, `cash_drawer_shifts`. |

---

### 13.9 Exact Product Owner Actions Required to Proceed

To unlock the next phase, the Product Owner must:
1. Formally authorize creation of the separate hosted Supabase Development project.
2. Confirm the selected AWS region (e.g. `ap-south-1`).
3. Authorize the forward-only grant migration (`0025_workstream_1a_admin_grants.sql`) to provide `asso_app_user` with administrative DML privileges.
4. Authorize creation of the local development environment configuration files (`.env.api`, `.env.migration.dev`, `apps/web/.env.local`).

**FINAL READINESS GATE COMPLETE — AWAITING PRODUCT OWNER AUTHORIZATION**

---

## 14. Development Enablement Source-Only Implementation (Directive PO-DIR-ASSO-DEVELOPMENT-ENABLEMENT-SOURCE-ONLY-01)

### 14.1 Forward-Only Migration 0025 Design and Permission Matrix

To resolve the administrative permission gap identified in Section 13 without modifying frozen historical migrations `0000`–`0024`, forward-only migration `0025_workstream_1a_admin_grants.sql` was created and registered in `packages/db/migrations/meta/_journal.json` at index 25.

#### Complete Privilege Matrix for `asso_app_user` (Migration 0025)

| Table | Operation | Scope / Columns Granted | Constraints & Security Invariants |
|---|---|---|---|
| `tenants` | `UPDATE` | `name`, `updated_at` | RLS enforced via `id = app.current_tenant_id`. Disallowed columns (`id`, `slug`, `status`, `created_at`) rejected with SQLSTATE `42501`. `DELETE` denied. |
| `outlets` | `UPDATE` | `name`, `timezone`, `business_day_cutoff_time`, `tax_enabled`, `is_active`, `updated_at` | RLS enforced via `tenant_id = app.current_tenant_id`. Disallowed columns (`id`, `tenant_id`, `created_at`) rejected with SQLSTATE `42501`. `DELETE` denied. |
| `staff_users` | `INSERT` | `id`, `tenant_id`, `name`, `email`, `phone`, `role`, `is_active`, `is_email_verified`, `requires_verification`, `created_at` | RLS `WITH CHECK` enforces `tenant_id = app.current_tenant_id`. Disallowed columns (`supabase_user_id`, `is_phone_verified`) rejected. `role` protected from post-creation mutation via SQLSTATE `55000` trigger. `DELETE` denied. |
| `staff_outlet_assignments` | `INSERT` | `tenant_id`, `staff_user_id`, `outlet_id`, `assigned_at` | RLS `WITH CHECK` enforces `tenant_id = app.current_tenant_id`. Foreign key constraints enforce tenant consistency. |
| `staff_outlet_assignments` | `DELETE` | Table-level `DELETE` | RLS `USING` restricts row deletion to `tenant_id = app.current_tenant_id`. Cross-tenant delete affects 0 rows. |
| `menu_categories` | `INSERT` | `id`, `tenant_id`, `name`, `display_order`, `is_active`, `created_at` | RLS `WITH CHECK` enforces `tenant_id = app.current_tenant_id`. |
| `menu_categories` | `UPDATE` | `name`, `display_order`, `is_active` | RLS `USING` enforces `tenant_id = app.current_tenant_id`. Disallowed columns (`id`, `tenant_id`, `created_at`) rejected. |
| `menu_categories` | `DELETE` | Table-level `DELETE` | RLS `USING` enforces `tenant_id = app.current_tenant_id`. Cascade/FK protects referenced categories. |
| `menu_items` | `INSERT` | `id`, `tenant_id`, `category_id`, `name`, `description`, `master_price_paise`, `is_active`, `created_at` | RLS `WITH CHECK` enforces `tenant_id = app.current_tenant_id`. Non-negative integer paise enforced. `DELETE` denied. |

---

### 14.2 JWKS Implementation Architecture

In `services/api/src/infra/jwt-verifier.ts`, the authentication verifier was enhanced to support Supabase Auth asymmetric JSON Web Key Sets (JWKS) using the production-grade `jose` library (v6.2.17).

#### Architecture Highlights
1. **Remote JWKS Endpoint:** Fetches public keys from `${SUPABASE_URL}/auth/v1/.well-known/jwks.json`.
2. **Key Rotation & Caching:** Uses `jose.createRemoteJWKSet`, caching public keys and automatically refreshing on unknown Key IDs (`kid`).
3. **Strict Asymmetric Enforcement:** In JWKS mode, allowed algorithms are strictly pinned to `['RS256', 'ES256']`. Symmetrical algorithms (`HS256`, `HS384`, `HS512`) and `none` are strictly rejected, preventing algorithm substitution attacks.
4. **Standard Claims Verification:** Enforces issuer (`SUPABASE_JWT_ISSUER`), audience (`SUPABASE_JWT_AUDIENCE`), expiration (`exp`), and clock tolerance (5 seconds).
5. **Domain Claims Extraction:** Maps Supabase Auth user payload into internal principal structure:
   - `sub` ➔ `supabase_user_id` / `sub`
   - `email` ➔ `email`
   - `phone` ➔ `phone`
   - `app_metadata.role` or `role` ➔ `role`
   - `app_metadata.tenant_id` or `user_metadata.tenant_id` ➔ `tenant_id` (when provided)
6. **Deterministic Offline Testing:** Supports `jwksFetcher` / `customFetch` dependency injection, enabling fast, isolated local test suites without real network requests.

---

### 14.3 JWT Compatibility Behavior and Test Evidence

The verifier supports three distinct runtime verification strategies based on configuration:

| Mode | Configuration Trigger | Verification Mechanism | Intended Environment |
|---|---|---|---|
| **JWKS** | `SUPABASE_URL` provided & `SUPABASE_DEV_PROJECT_REF` present | Asymmetric JWKS via `jose.createRemoteJWKSet` (`RS256`, `ES256`) | Hosted Supabase Development & Production |
| **Legacy HS256** | `SUPABASE_JWT_SECRET` present (no JWKS endpoint configured) | Symmetric HMAC SHA-256 via `crypto.createHmac` | Local offline Fastify development & unit tests |
| **Static RS256** | `SUPABASE_JWT_PUBLIC_KEY` provided | Asymmetric RSA via `crypto.createVerify('RSA-SHA256')` | Custom external identity provider |

#### Route Integration
In `services/api/src/modules/staff/staff.routes.ts`, line 141 awaits `fastify.jwtVerifier.verify(token)` asynchronously, fully supporting both JWKS remote key resolution and legacy verification modes.

#### Test Evidence
29 unit and integration tests in `services/api/src/tests/jwt-verifier.test.mjs` pass cleanly:
- 18 legacy HS256 and static RS256 test cases preserved.
- 11 new JWKS scenarios: valid RS256 JWKS verification, key rotation with multiple keys in set, unknown `kid` refresh, algorithm mismatch rejection (`HS256` payload rejected against JWKS), expired token rejection, invalid issuer/audience rejection, malformed JWKS response handling, and claims extraction.

---

### 14.4 Development Target Validation Design

To enforce fail-closed security and eliminate accidental connections to Production Supabase (`yznwzcouhqgnovwqcgla`), a dedicated validation guard was implemented in `packages/db/src/infra/development-guard.ts` (re-exported by `services/api/src/infra/development-guard.ts`):

`validateDevelopmentDatabaseTarget(connectionString: string, env: Record<string, string | undefined>): ValidatedTarget`

#### Mandatory Validation Rules
1. **Environment Check:** `NODE_ENV` must be strictly set to `'development'`.
2. **Project Reference Requirement:** `SUPABASE_DEV_PROJECT_REF` must be explicitly declared and non-empty.
3. **Production Blacklist:** Rejects any connection string or project reference matching `yznwzcouhqgnovwqcgla` with `DevelopmentTargetSafetyError`.
4. **Host / User Syntax Validation:**
   - **Direct Connection:** `db.[ref].supabase.co` with user `postgres` or `asso_app_user`.
   - **Session Pooler Connection:** `aws-0-[region].pooler.supabase.com:5432` with user `[role].[ref]`.
5. **Transaction Pooler Rejection:** Explicitly rejects port `6543`. Supabase Transaction Pooler does not support transaction-local parameters (`set_config(..., true)` across arbitrary connection recycling), which breaks ASSO tenant isolation. Port `5432` (Session Pooler) is required.
6. **Role Scope Separation:** Enforces `asso_app_user` for Fastify runtime (`APP_DATABASE_URL`), and `postgres` for migrations/seeding (`MIGRATION_DATABASE_URL` / `SEED_DATABASE_URL`).
7. **SSL Mode Enforcement:** Requires `sslmode=require` query parameter or `DATABASE_SSL=true`.

#### Test Evidence
14 unit tests in `services/api/src/tests/development-guard.test.mjs` pass cleanly, covering production blocking, pooler port verification, username syntax, role permissions, and SSL enforcement.

---

### 14.5 Exact Local Development Runner Command

To start the local Fastify API connected to the separate hosted Supabase Development database:

```bash
npm run dev:api:supabase
```

This runs `node scripts/dev-server-supabase.mjs` (wrapping `scripts/dev-server-supabase.ts`), which:
1. Loads configuration from `.env.api` and `.env`.
2. Invokes `validateDevelopmentDatabaseTarget` against `APP_DATABASE_URL`.
3. Validates that `SUPABASE_DEV_PROJECT_REF` is set and non-production.
4. Initializes the Fastify server on `PORT=3001` with JWKS verification and remote database pooling.
5. Fails closed with an immediate error exit if any target guard check fails.

---

### 14.6 Environment-Variable Mapping

Canonical environment variable templates for the hosted Development setup:

#### 1. `.env.api` (Fastify Runtime — Localhost Port 3001)
```ini
NODE_ENV=development
PORT=3001
HOST=127.0.0.1
LOG_LEVEL=debug

# Runtime Connection via Session Pooler (port 5432) as restricted role
APP_DATABASE_URL=postgresql://asso_app_user.[DEV_PROJECT_REF]:[APP_PASSWORD]@aws-0-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require
DATABASE_SSL=true
DATABASE_MAX_CONNECTIONS=10

# Development Project Guard & JWKS Configuration
SUPABASE_DEV_PROJECT_REF=[DEV_PROJECT_REF]
SUPABASE_URL=https://[DEV_PROJECT_REF].supabase.co
SUPABASE_JWT_ISSUER=https://[DEV_PROJECT_REF].supabase.co/auth/v1
SUPABASE_JWT_AUDIENCE=authenticated
```

#### 2. `.env.migration.dev` (Migration & Seeder Runner — Admin User)
```ini
NODE_ENV=development
SUPABASE_DEV_PROJECT_REF=[DEV_PROJECT_REF]

# Admin Connection via Session Pooler (port 5432) as postgres
MIGRATION_DATABASE_URL=postgresql://postgres.[DEV_PROJECT_REF]:[POSTGRES_PASSWORD]@aws-0-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require
SEED_DATABASE_URL=postgresql://postgres.[DEV_PROJECT_REF]:[POSTGRES_PASSWORD]@aws-0-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require
DATABASE_SSL=true
```

#### 3. `apps/web/.env.local` (Next.js Frontend — Localhost Port 3000)
```ini
NEXT_PUBLIC_API_BASE_URL=http://localhost:3001
NEXT_PUBLIC_SUPABASE_URL=https://[DEV_PROJECT_REF].supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=[DEV_ANON_KEY]
```

---

### 14.7 Test Evidence Summary

All automated test suites pass with 100% success rate across in-memory PGlite and local runtimes:

```
================================================================
TEST SUITE SUMMARY — SOURCE-ONLY DEVELOPMENT ENABLEMENT
================================================================
[PASS] packages/db Suite 1-29: Historical baseline tests (384 tests)
[PASS] packages/db Suite 30: Migration 0025 Privilege & Isolation (10 tests)
       - Total PGlite canonical suite: 394 passed, 0 failed, 0 skipped
[PASS] packages/db dedicated migration-0025-privileges: 14 passed, 0 failed
[PASS] services/api development-guard: 14 passed, 0 failed
[PASS] services/api jwt-verifier (JWKS + RS256 + HS256): 29 passed, 0 failed
[PASS] services/api full test suite: 295 passed, 0 failed
[PASS] apps/web frontend architecture & components: 43 passed, 0 failed
[PASS] TypeScript type-check: 0 errors across monorepo
================================================================
TOTAL MONOREPO TESTS: 732 PASSED, 0 FAILED, 0 SKIPPED
================================================================
```

---

## 15. Product Owner Final Source-Only Reconciliation (PO-DIR-ASSO-DEVELOPMENT-ENABLEMENT-FINAL-RECONCILIATION-01)

> **Reconciliation Update (22 December 2026):** Verified directly against live repository source, `package.json`, `pnpm-lock.yaml`, migrations `0000–0025`, and fresh local test/type-check/build runs. Historical discrepancies in line numbers, `package.json` script text, `yznwzcouhqgnovwqcgla` project classification, `staff_users` column grants, and test totals have been corrected below.

### 15.1 Permission Completeness Matrix

Complete endpoint-to-table-to-privilege mapping across all Workstream 1A operations (ADM-001, ADM-002, ADM-005, ADM-009):

| Requirement & Endpoint | Domain Operation | Tables Accessed | SQL Privileges Required | Authorizing Migration | Applicable RLS Policy | Coverage Status |
|---|---|---|---|---|---|---|
| **ADM-001** `GET /admin/business` | `getBusinessOperation` | `tenants` | `SELECT` | `0001` | `id = app.current_tenant_id` | Earlier Migration (`0001`) |
| **ADM-001** `PATCH /admin/business` | `updateBusinessOperation` | `tenants` | `SELECT`, `UPDATE ("name", "updated_at")` | `0001`, `0025` | `id = app.current_tenant_id` | **Migration 0025** |
| | | `role_audit_logs` | `INSERT` | `0006`, `0008` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0006`/`0008`) |
| **ADM-001** `GET /admin/outlets` | `listOutletsOperation` | `outlets` | `SELECT` | `0001` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0001`) |
| | | `kitchen_stations` | `SELECT` | `0024` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0024`) |
| **ADM-001** `GET /admin/outlets/:id` | `getOutletOperation` | `outlets` | `SELECT` | `0001` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0001`) |
| | | `kitchen_stations` | `SELECT` | `0024` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0024`) |
| **ADM-001** `PATCH /admin/outlets/:id` | `updateOutletOperation` | `outlets` | `SELECT`, `UPDATE ("name", "timezone", "business_day_cutoff_time", "tax_enabled", "is_active", "updated_at")` | `0001`, `0025` | `tenant_id = app.current_tenant_id` | **Migration 0025** |
| | | `outlets` | `UPDATE ("primary_kitchen_station_id", "kds_handover_mode")` | `0024` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0024`) |
| | | `kitchen_stations` | `SELECT` | `0024` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0024`) |
| | | `role_audit_logs` | `INSERT` | `0006`, `0008` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0006`/`0008`) |
| **ADM-002** `GET /admin/menu/categories` | `listMenuCategoriesOperation` | `menu_categories` | `SELECT` | `0001` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0001`) |
| **ADM-002** `POST /admin/menu/categories` | `createMenuCategoryOperation` | `menu_categories` | `INSERT ("id", "tenant_id", "name", "display_order", "is_active", "created_at")` | `0025` | `tenant_id = app.current_tenant_id` | **Migration 0025** |
| | | `role_audit_logs` | `INSERT` | `0006`, `0008` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0006`/`0008`) |
| **ADM-002** `PUT /admin/menu/categories/:id` | `updateMenuCategoryOperation` | `menu_categories` | `SELECT`, `UPDATE ("name", "display_order", "is_active")` | `0001`, `0025` | `tenant_id = app.current_tenant_id` | **Migration 0025** |
| | | `menu_items` | `SELECT` (item count) | `0001` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0001`) |
| | | `role_audit_logs` | `INSERT` | `0006`, `0008` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0006`/`0008`) |
| **ADM-002** `DELETE /admin/menu/categories/:id` | `deleteMenuCategoryOperation` | `menu_items` | `SELECT` (reference check) | `0001` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0001`) |
| | | `menu_categories` | `SELECT`, `UPDATE ("is_active")`, `DELETE` | `0001`, `0025` | `tenant_id = app.current_tenant_id` | **Migration 0025** |
| | | `role_audit_logs` | `INSERT` | `0006`, `0008` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0006`/`0008`) |
| **ADM-002** `GET /admin/menu/items` | `listMenuItemsAdminOperation` | `menu_items` | `SELECT` | `0001` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0001`) |
| | | `menu_categories` | `SELECT` | `0001` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0001`) |
| | | `menu_item_outlet_overrides` | `SELECT` | `0001`, `0012` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0012`) |
| | | `menu_item_station_routes` | `SELECT` | `0024` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0024`) |
| | | `kitchen_stations` | `SELECT` | `0024` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0024`) |
| **ADM-002** `POST /admin/menu/items` | `createMenuItemOperation` | `menu_categories` | `SELECT` | `0001` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0001`) |
| | | `menu_items` | `INSERT ("id", "tenant_id", "category_id", "name", "description", "master_price_paise", "is_active", "created_at")` | `0025` | `tenant_id = app.current_tenant_id` | **Migration 0025** |
| | | `kitchen_stations` | `SELECT` | `0024` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0024`) |
| | | `menu_item_station_routes` | `INSERT`, `UPDATE` | `0024` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0024`) |
| | | `role_audit_logs` | `INSERT` | `0006`, `0008` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0006`/`0008`) |
| **ADM-002** `PUT /admin/menu/items/:id` | `updateMenuItemOperation` | `menu_items` | `SELECT`, `UPDATE` (`DELETE` omitted; soft-delete via `is_active`) | `0001`, `0012` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0012`) |
| | | `menu_categories` | `SELECT` | `0001` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0001`) |
| | | `role_audit_logs` | `INSERT` | `0006`, `0008` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0006`/`0008`) |
| **ADM-002** `PATCH .../availability` | `setMenuItemAvailabilityOperation` | `menu_items` | `SELECT` (`FOR UPDATE` L1 lock) | `0001`, `0012` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0001`/`0012`) |
| | | `menu_item_outlet_overrides` | `INSERT`, `UPDATE` | `0012` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0012`) |
| | | `role_audit_logs` | `INSERT` | `0006`, `0008` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0006`/`0008`) |
| **ADM-005** `GET /admin/staff` | `listStaffOperation` | `staff_users` | `SELECT` | `0001` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0001`) |
| | | `staff_outlet_assignments` | `SELECT` | `0001` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0001`) |
| | | `outlets` | `SELECT` | `0001` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0001`) |
| | | `staff_role_assignments` | `SELECT` | `0006` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0006`) |
| | | `role_templates` | `SELECT` | `0006` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0006`) |
| **ADM-005** `POST /admin/staff` | `createStaffMemberOperation` | `staff_users` | `SELECT`, `INSERT ("id", "tenant_id", "name", "email", "phone", "role", "is_active", "is_email_verified", "requires_verification", "created_at")` | `0001`, `0025` | `tenant_id = app.current_tenant_id` | **Migration 0025** |
| | | `staff_outlet_assignments` | `INSERT ("tenant_id", "staff_user_id", "outlet_id", "assigned_at")` (`0025` also grants `DELETE` for assignment management) | `0025` | `tenant_id = app.current_tenant_id` | **Migration 0025** |
| | | `role_templates` | `SELECT` | `0006` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0006`) |
| | | `staff_role_assignments` | `INSERT` | `0006` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0006`) |
| | | `role_audit_logs` | `INSERT` | `0006`, `0008` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0006`/`0008`) |
| **ADM-005** `PATCH /admin/staff/:id` | `updateStaffMemberOperation` | `staff_users` | `SELECT`, `UPDATE` (operation writes `"name"`, `"phone"`, `"is_active"`; `0008` grants `"name"`, `"email"`, `"phone"`, `"is_active"`, `"is_email_verified"`, `"is_phone_verified"`, `"requires_verification"`, `"supabase_user_id"`) | `0001`, `0008` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0008`) |
| | | `staff_sessions` | `UPDATE ("revoked_at", "revocation_reason")` | `0002` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0002`) |
| | | `role_audit_logs` | `INSERT` | `0006`, `0008` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0006`/`0008`) |
| **ADM-005** `GET /admin/roles` | `listRoleTemplates` | `role_templates` | `SELECT` | `0006` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0006`) |
| | | `permissions` | `SELECT` | `0006` | Public catalog (`USING (true)`) | Earlier Migration (`0006`) |
| | | `role_permissions` | `SELECT` | `0006` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0006`) |
| **ADM-005** `POST /admin/staff/roles/assign` | `assignStaffRole` | `role_templates` | `SELECT` | `0006` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0006`) |
| | | `staff_users` | `SELECT` | `0001` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0001`) |
| | | `staff_role_assignments` | `SELECT`, `INSERT` | `0006` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0006`) |
| | | `role_audit_logs` | `INSERT` | `0006`, `0008` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0006`/`0008`) |
| **ADM-005** `POST /admin/staff/roles/revoke` | `revokeStaffRole` | `staff_role_assignments` | `SELECT`, `UPDATE` | `0006` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0006`) |
| | | `role_audit_logs` | `INSERT` | `0006`, `0008` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0006`/`0008`) |
| **ADM-009** `GET /admin/approval-policies` | `listApprovalPoliciesOperation` | `approval_policies` | `SELECT` | `0009` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0009`) |
| | | `outlets` | `SELECT` | `0001` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0001`) |
| **ADM-009** `PUT /admin/approval-policies/:id` | `updateApprovalPolicyOperation` | `approval_policies` | `SELECT`, `UPDATE` | `0009` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0009`) |
| | | `role_audit_logs` | `INSERT` | `0006`, `0008` | `tenant_id = app.current_tenant_id` | Earlier Migration (`0006`/`0008`) |

---

### 15.2 Staff Privilege-Escalation Assessment

Source inspection of `services/api/src/modules/staff/admin.routes.ts` (lines 476–549), `services/api/src/domain/admin-service.ts` (`createStaffMemberOperation`, `updateStaffMemberOperation`), and migrations `0008`/`0025` confirms that clients cannot assign privileged `staff_users` columns:

1. **Client Route Input Filtering:** `POST /admin/staff` exclusively destructures `{ name, email, phone, role_template_id, outlet_id }`. `PATCH /admin/staff/:id` exclusively destructures `{ name, phone, is_active }`. Client-supplied `role`, `is_email_verified`, `is_phone_verified`, `requires_verification`, or `supabase_user_id` values are never forwarded to domain operations.
2. **Server-Side Provisioning Defaults:** `createStaffMemberOperation` hardcodes `role = 'Staff'`, `is_active = true`, `is_email_verified = true`, and `requires_verification = false`. **Note:** Hardcoding `is_email_verified = true` / `requires_verification = false` prevents client spoofing but should be reviewed before enabling live Supabase Auth email-verification enforcement for newly invited staff.
3. **SP-18 Least-Privilege Delegation Engine:** Role template assignment goes through `assignStaffRole` (anti-self-grant, permission delegation bounds, and outlet scoping).
4. **Database-Level Protection:** `trg_staff_users_protect_role` (`prevent_staff_role_mutation()`, Migration `0008`) raises SQLSTATE `55000` on any `UPDATE OF "role"`. `asso_app_user` holds no `UPDATE` grant on `role`, `id`, `tenant_id`, or `created_at`, and no `DELETE`/`TRUNCATE` grant on `staff_users`.
5. **Migration `0008`/`0025` Scope:** `0008` grants `UPDATE` on `("name", "email", "phone", "is_active", "is_email_verified", "is_phone_verified", "requires_verification", "supabase_user_id")` for trusted backend account/verification linking; `0025` grants column-level `INSERT` because `staff_users.role` is `NOT NULL`. No grant widening is required.

---

### 15.3 Guard Execution-Path Evidence

The fail-closed Development Target Guard (`validateDevelopmentDatabaseTarget` in `packages/db/src/infra/development-guard.ts`) executes **before** any database connection is opened across all four entry points:

1. **Fastify Supabase Runner (`scripts/dev-server-supabase.ts`):** Executes at **line 74** (after `loadApiEnv()` and missing `APP_DATABASE_URL` / `SUPABASE_DEV_PROJECT_REF` checks), **before** `buildServer()` at line 94. Defaults unset `NODE_ENV` to `'development'`.
2. **Drizzle Migration Runner (`drizzle.config.ts`):** Hardened during this reconciliation to parse the hostname of `migrationUrl` and invoke `validateDevelopmentDatabaseTarget` for **any non-localhost host** (not just strings matching `supabase.co`/`pooler.supabase.com`) or whenever `SUPABASE_DEV_PROJECT_REF` is set, failing closed before `drizzle-kit migrate` opens a connection.
3. **Synthetic Development Seeder (`scripts/seed-dev-supabase.ts`):** Executes at **line 57**, **before** `client.connect()` at line 76. Stale file-header comment claiming `yznwzcouhqgnovwqcgla` is rejected as Production has been updated to match Option B.
4. **Fastify DB Pool Initializer (`services/api/src/infra/db.ts`):** Hardened during this reconciliation to parse `connectionString` hostname with `new URL()` (instead of substring matching) and invoke `validateDevelopmentDatabaseTarget` for any non-localhost URL or when `SUPABASE_DEV_PROJECT_REF` is set.
5. **Cross-Project Consistency Helper (`validateEnvironmentProjectConsistency`):** Implemented and unit-tested in `packages/db/src/infra/development-guard.ts` to verify `APP_DATABASE_URL`, `MIGRATION_DATABASE_URL`, `SEED_DATABASE_URL`, and `SUPABASE_URL` align to `SUPABASE_DEV_PROJECT_REF`. Note: `dev-server-supabase.ts` and `seed-dev-supabase.ts` currently validate their own entry-point URL individually via `validateDevelopmentDatabaseTarget`.

#### Verified & Hardened Guard Rules
- Permits `NODE_ENV === 'development'` (or `'test'`); rejects `'production'` and missing/other values.
- Enforces **Option B compile-time positive whitelist:** `APPROVED_DEV_PROJECT_REF = 'yznwzcouhqgnovwqcgla'` (rejects any other ref with `UNKNOWN_DEV_PROJECT_REF`).
- When `KNOWN_PRODUCTION_PROJECT_REF` is configured, rejects collisions with `APPROVED_DEV_PROJECT_REF` (`INVALID_PRODUCTION_CONFIG`) and rejects URLs containing it (`PRODUCTION_TARGET_REJECTED`).
- **Hostname Hardening Applied:** `SUPABASE_URL` hostname now requires exact match `${devProjectRef}.supabase.co` (blocks substring spoofs); session pooler detection now requires `host.endsWith('.pooler.supabase.com')` (blocks suffix/prefix spoofs).
- Rejects Transaction Pooler (port `6543`); requires Session Pooler (port `5432`) or Direct host (`db.<ref>.supabase.co:5432`).
- Requires `asso_app_user` (or `asso_app_user.<ref>`) for `runtime`, and `postgres` (or `postgres.<ref>`) for `migration` and `seed`.
- Requires explicit SSL (`sslmode=require` or `DATABASE_SSL=true`) for remote hosts.

---

### 15.4 JWKS Verification Hardening & Test Evidence

Verified against `services/api/src/infra/jwt-verifier.ts` and `services/api/src/tests/jwt-verifier.test.mjs`:
- **Explicit Mode:** `scripts/dev-server-supabase.ts` explicitly configures `mode: 'jwks'` (note: when `mode` and `SUPABASE_JWT_PUBLIC_KEY` are both omitted, the `SupabaseJwtVerifier` constructor defaults to `'legacy_hs256'`).
- **Pinned Asymmetric Algorithms:** Strictly `['RS256', 'ES256']`. Symmetric algorithms (`HS256`, `HS384`, `HS512`) and `none` are rejected with `401 unsupported_jwt_algorithm`.
- **Key ID (`kid`) Enforcement:** Missing, empty, or unknown `kid` fails closed with `401 invalid_jwt_kid`.
- **Claims Enforcement:** Validates `iss`, `aud`, `exp`, and `nbf`.
- **No Fallback to HS256:** In JWKS mode, failures never fall back to symmetric HS256 or static secrets even when a secret is provided.
- **Mocked Test Suite (Zero External Network Calls):**
  - `services/api/src/tests/jwt-verifier.test.mjs`: **34 passed, 0 failed** (`18` legacy + `16` JWKS tests, covering RS256, ES256, invalid signature, unknown `kid`, key rotation/refresh, `exp`, `iss`, `aud`, `alg: none`/`HS256`, malformed JWKS, unreachable JWKS, no HS256 fallback, missing `kid`, future `nbf` [new test 15], and cached JWKS reuse without refetch [new test 16]).
  - `services/api/src/tests/development-guard.test.mjs`: **23 passed, 0 failed** (includes new tests 22–23 for spoofed pooler and spoofed `SUPABASE_URL` hostnames).
  - Combined targeted run: **57 passed, 0 failed**.

---

### 15.5 Runner Consistency

Inspection of `scripts/dev-server-supabase.ts`, `scripts/dev-server-supabase.mjs`, and root `package.json`:
1. **Single Canonical Implementation:** `scripts/dev-server-supabase.ts` holds the implementation; `scripts/dev-server-supabase.mjs` is the 7-line launcher invoking `startSupabaseDevServer()`.
2. **Exact Package Scripts:**
   - `"dev:api:supabase": "node --env-file=.env.api scripts/dev-server-supabase.mjs"` (Note: `dev-server-supabase.ts` also calls `loadApiEnv()` to give `.env.api` explicit precedence.)
   - `"db:migrate": "drizzle-kit migrate"`
   - `"db:migrate:dev": "node --env-file=.env.migration.dev ./node_modules/drizzle-kit/bin.cjs migrate"`
   - `"db:seed:dev": "node --env-file=.env.migration.dev scripts/seed-dev-supabase.ts"`
3. **Loopback Binding:** Binds strictly to `127.0.0.1` on port `3001` (or `process.env.PORT`).
4. **Least-Privilege Runtime Role:** Enforces `asso_app_user` (rejects `postgres`).
5. **No PGlite Fallback:** Does not import PGlite; fails closed with `MissingConfigurationError` when `APP_DATABASE_URL` or `SUPABASE_DEV_PROJECT_REF` is missing.

---

### 15.6 Dependency and Lockfile Consistency

1. **Package Declaration:** `"jose": "^6.2.17"` is declared in root `package.json` `dependencies` (hoisted across workspaces; `services/api/package.json` declares no separate `dependencies` block).
2. **Lockfile Verification:** `pnpm-lock.yaml` pins `jose@6.2.17`. `pnpm install --frozen-lockfile` exited `0` (`Already up to date`, `1.3s`).
3. **Runtime Resolution:** Verified under **Node `v24.21.0`** and **pnpm `9.0.0`** — both root and `services/api` successfully import `createRemoteJWKSet` and `jwtVerify` from `jose`.
4. **Type-Check & Build:** `npm run type-check` passed across all **4 workspaces** (`@asso/db`, `@asso/api-client`, `@asso/api`, `web` — **0 errors**); `pnpm build` passed (**30/30 static pages** compiled — **0 errors**).

---

### 15.7 Reconciled Automated Test Totals

**Why earlier reports disagreed (`789` vs `732` vs `739`):**
- `789` double-counted standalone test files (`development-guard.test.mjs`, `jwt-verifier.test.mjs`, and `migration-0025-privileges.test.mjs`) on top of the glob runs that already included the first two.
- `732` summed only `pglite (394) + api (295) + web (43)`, omitting standalone DB privilege tests.
- `739` summed only `pglite (394) + api (302) + web (43)`, still omitting standalone DB/migration/mock-api suites.

**Fresh authoritative non-overlapping output of `npm run test:all` (22 December 2026, exit code `0`, `2m48s`):**

| Step | Test Target | Passed | Failed | Skipped / Todo |
|---|---|---|---|---|
| 1 | `packages/db/src/tests/migration-journal-consistency.test.mjs` | **2** | 0 | 0 |
| 2 | `packages/db/src/tests/pglite-isolated-migration-rls.test.mjs` (Suites 1–30) | **394** | 0 | 0 |
| 3 | `packages/db/src/tests/migration-0025-privileges.test.mjs` | **14** | 0 | 0 |
| 4 | `packages/db/src/tests/migration-0026-service-contexts.test.mjs` | **16** | 0 | 0 |
| 5 | `packages/db/src/tests/migration-0027-guest-sessions.test.mjs` | **10** | 0 | 0 |
| 6 | `services/api/src/tests/*.test.mjs` (20 files; includes `development-guard` **23** + `jwt-verifier` **34**) | **408** | 0 | 0 |
| 7 | `apps/web/src/tests/*.test.mjs` (11 files) | **89** | 0 | 0 |
| 8 | `scripts/tests/dev-mock-server.test.mjs` | **48** | 0 | 0 |
| **TOTAL** | **`npm run test:all` (unique, zero double-counting)** | **981** | **0** | **0** |

- **Gap noted:** `packages/db/src/tests/migration-0028-staff-session-cookie-bridge.test.mjs` and `packages/db/src/tests/migration-0030-menu-modifiers.test.mjs` exist in the repository but are not yet wired into `npm run test:all`.
- **Mock-state preservation verified:** `.cache/dev-mock-state/mock-state.json` untouched (`persistedAt: 2026-11-22T19:35:01.464Z`, `8` orders, `14` tickets).

---

### 15.8 Remaining Blockers Before Hosted Development Setup

Zero source-code blockers remain within this reconciliation scope. The following operational gates remain prior to connecting to hosted Supabase Development (`yznwzcouhqgnovwqcgla`, Option B):

1. **Product Owner Approval:** Sign-off on this reconciled report and authorization for hosted Development operations.
2. **Runtime Role Bootstrap:** Execute `scripts/sql/bootstrap-runtime-role.sql` as `postgres` in the Supabase SQL Editor and assign the `asso_app_user` password interactively.
3. **Environment Configuration:** Populate local `.env.api`, `.env.migration.dev`, and `apps/web/.env.local` (never committed).
4. **Migration & Seed Execution Authorization:** Authorize running `pnpm db:migrate:dev` (current migration journal now includes `0000–0030`) and `pnpm db:seed:dev` against Development.
5. **Post-Setup Live Verification:** Verify live Supabase Auth login/JWKS verification, `asso_app_user` effective privileges/RLS, and real multi-connection PostgreSQL concurrency tests (outside PGlite's single-connection scope).
6. **Production Reference Governance:** No separate Production project is provisioned yet; when provisioned, configure `KNOWN_PRODUCTION_PROJECT_REF` as defense-in-depth (and revisit the hardcoded `is_email_verified = true` admin-provisioning default in `createStaffMemberOperation`).

---

## 16. Authoritative Project Reference & Production Isolation Reconciliation

### 16.1 Definitive Project Reference Separation
Following Product Owner directives `PO-DIR-ASSO-HOSTED-SUPABASE-DEV-SETUP-01` and the Product Owner Architecture Decision approving **Option B (Strict Positive Development Project Whitelist)**, the repository enforces authoritative project identity separation:

1. **Approved Hosted Development Project Reference:**
   - **Identifier:** `yznwzcouhqgnovwqcgla`
   - **Platform:** Supabase PostgreSQL (Nano compute, AWS Mumbai / `ap-south-1`, branch: `main`).
   - **Authority:** Explicitly provisioned and designated exclusively for Development.
   - **Enforcement:** Enforced in code via compile-time positive whitelist `APPROVED_DEV_PROJECT_REF = 'yznwzcouhqgnovwqcgla'`. Any target reference not matching this approved identifier fails closed immediately with `UNKNOWN_DEV_PROJECT_REF`.

2. **Production Supabase Project Reference (Option B Governance):**
   - **Status:** **NOT PROVISIONED AT THIS STAGE** (Per PO Architecture Decision).
   - **Repository State:** Zero production project credentials, connection strings, or references exist in this repository.
   - **Enforcement:** `KNOWN_PRODUCTION_PROJECT_REF` is configured as an optional defense-in-depth layer. If configured, it is strictly validated: collisions with `APPROVED_DEV_PROJECT_REF` are rejected with `INVALID_PRODUCTION_CONFIG`, and targets containing it are rejected with `PRODUCTION_TARGET_REJECTED`. If absent, an informational audit event is logged, and the strict positive whitelist (`yznwzcouhqgnovwqcgla`) authoritatively prevents connections to any other target.

3. **Reconciliation of Historical Documentation:**
   - **Historical Context:** In early repository setup and Phase 2E pre-implementation documents (`phase-2e-pre-implementation-qa-report.md` §3.5 and earlier sections of this audit report), `yznwzcouhqgnovwqcgla` was noted as the sole project reference and was provisionally labeled as the historical production target to ensure it remained untouched during local testing.
   - **Authoritative Resolution:** The Product Owner has officially designated `yznwzcouhqgnovwqcgla` as the newly provisioned **Development** project. The positive-whitelist security architecture serves as the sole authoritative gatekeeper for Development operations.

### 16.2 Canonical SQL Initialization Sequence
The Product Owner has approved the definitive 5-stage initialization sequence:
1. **Manual Runtime Role Provisioning:** Run [`scripts/sql/bootstrap-runtime-role.sql`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/scripts/sql/bootstrap-runtime-role.sql) via the Supabase Dashboard SQL Editor as administrative user `postgres`. (Provisions `asso_app_user` with `NOSUPERUSER, NOBYPASSRLS, NOCREATEDB, NOCREATEROLE`, revokes `CREATE ON SCHEMA public`, and grants basic `CONNECT` and schema `USAGE`).
2. **Manual Runtime Role Password Assignment:** Run `ALTER ROLE asso_app_user WITH PASSWORD '...';` interactively in the SQL Editor (no passwords in tracked files).
3. **Automated Schema & Privileges Migration:** Run `pnpm db:migrate` via Drizzle Kit (`packages/db/migrations/0000_clammy_sway.sql` through `0025_workstream_1a_admin_grants.sql`) using `MIGRATION_DATABASE_URL`.
4. **Automated Synthetic Demo Seeding:** Run `node scripts/seed-dev-supabase.ts` using `SEED_DATABASE_URL` as `postgres` (idempotent tenant/outlet/staff/menu seed).
5. **Application Startup:** Run `pnpm dev:api:supabase` using `APP_DATABASE_URL` as `asso_app_user` on `127.0.0.1:3001` and launch Next.js dashboard on `127.0.0.1:3000`.

*Verification Confirmed: `scripts/sql/bootstrap-runtime-role.sql` establishes role attributes and namespace connectivity only; it does not duplicate any table DDL, RLS policies, indexes, or column-level privileges managed by migrations `0000`–`0025`.*

---

**AUTHORITATIVE OPTION B SECURITY ARCHITECTURE VERIFIED — AWAITING SEPARATE PRODUCT OWNER AUTHORIZATION BEFORE HOSTED DATABASE OPERATIONS**




