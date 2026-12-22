# ASSO QR Order — Database Foundation & Hosted Supabase Guide

**Version:** 1.5.0  
**Date:** 24 October 2026  
**Status:** Runtime Role `asso_app_user` Independently Verified (`rolbypassrls = false`, TLS active, `SELECT 1`
succeeded); Migration Role `postgres` Independently Verified (VG-01/VG-02 Open; SP-03 Pending Product Owner Approval)  
**Authority:** Aligned with Decision Register v0.7 DEC-025, Blueprint v0.2 §4, and Phase 1 Tracker.

---

## 1. Executive Summary

This document establishes the database development foundation for the ASSO QR Order monorepo. It defines:

1. **Primary Development Database:** Hosted Supabase PostgreSQL instance (AWS Mumbai / `ap-south-1`). Local
   Docker/Supabase container startup is deferred and remains optional.
2. **Credential & Role Separation:** Strict separation between application runtime (`APP_DATABASE_URL` — least-privilege
   DML role) and schema migration execution (`MIGRATION_DATABASE_URL` — privileged DDL role via Direct Session
   connection).
3. **Migration Authority Resolution:** Drizzle Kit (`packages/db/migrations`) is canonically established as the single
   migration authority. Supabase CLI migrations are explicitly suppressed to prevent competing histories.
4. **Zero-Leak Verification Procedure:** A safe, repeatable diagnostic check (`scripts/db-health-check.mjs` via
   `pnpm db:check`) that masks credentials, connects over TLS, executes `SELECT 1`, `current_database()`, and
   `current_user`, and provides actionable diagnostics without exposing secrets.
5. **Phase Gate Boundaries:** SP-01A and SP-01B remain confirmed; SP-03 remains pending Product Owner approval;
   validation gates VG-01 and VG-02 remain open; zero business tables, migrations, or domain logic are generated.

> [!IMPORTANT] **No Business Schema Authorization:** This setup establishes tooling and connection infrastructure only.
> In accordance with Agent Rule §0 and Phase 1 gates, **no business tables, domain schemas, composite foreign keys, or
> business migrations have been created**. Business schema work begins only after relevant Product Owner decision sprint
> items (SP-01, SP-03, etc.) are formally approved.

---

## 2. Developer Prerequisites & Hosted Environment

With the switch to hosted Supabase PostgreSQL, developers do **not** require local Docker daemon installation to develop
against the database.

| Prerequisite                | Minimum Version              | Installation / Verification             | Status on Current Host        |
| --------------------------- | ---------------------------- | --------------------------------------- | ----------------------------- |
| **Node.js**                 | `>=20.0.0` (v24.x supported) | `node -v`                               | Installed (`v24.21.0`)        |
| **pnpm**                    | `>=9.0.0`                    | `corepack pnpm -v`                      | Available via `corepack pnpm` |
| **Hosted Supabase Project** | PostgreSQL 16+               | Dedicated project in Supabase Dashboard | Pending developer creation    |
| **Docker Desktop**          | Latest stable                | Optional for local containers           | Deferred / Not required       |

---

## 3. Hosted Supabase Project Setup Guide

Follow these steps to create a dedicated development project on Supabase and configure local environment variables:

### Step 1: Create a Dedicated Supabase Project

1. Log in to the [Supabase Dashboard](https://supabase.com/dashboard).
2. Click **New Project** and select your organization.
3. Set the **Project Name** (e.g. `asso-qr-order-dev`).
4. Generate and record a strong **Database Password** in a secure secrets manager (1Password, Bitwarden, etc.).
   > [!CAUTION] **Secret Protection:** Never paste database passwords into chat, source code, pull requests, or issue
   > trackers.
5. Select the Deployment Region:
   - **Recommended Region:** **India (Mumbai) / `ap-south-1`**.
   - _Rationale:_ Minimizes network latency for India-based restaurant ordering transactions and customer QR scanning.
6. Choose the pricing tier (Free / Pro) and click **Create new project**. Provisioning typically completes within 1–2
   minutes.

### Step 2: Retrieve Database Connection Details

1. In the Supabase project dashboard, navigate to **Project Settings** (gear icon in sidebar) $\rightarrow$
   **Database**.
2. Scroll down to the **Connection string** section.
3. Select the **URI** tab.
4. Note the three distinct connection targets:
   - **Direct Connection (Session Mode — Port 5432):**
     - Host: `db.[PROJECT-REF].supabase.co` (e.g. `db.yznwzcouhqgnovwqcgla.supabase.co`)
     - Port: `5432`
     - Username format: `[ROLE]` (e.g. `postgres` for migrations, `asso_app_user` for runtime)
     - Parameter: `sslmode=require`
     - _Use case:_ `MIGRATION_DATABASE_URL` (recommended for DDL schema migrations; supports advisory locks, session
       state, and native prepared statements).
   - **Shared Session Pooler (Supavisor Session Mode — Port 5432):**
     - Host: `aws-0-[REGION].pooler.supabase.com` (e.g. `aws-0-ap-south-1.pooler.supabase.com`)
     - Port: `5432`
     - Username format: `[ROLE].[PROJECT-REF]` (e.g. `postgres.yznwzcouhqgnovwqcgla` or
       `asso_app_user.yznwzcouhqgnovwqcgla`)
     - Parameter: `sslmode=require`
     - _Use case:_ Persistent backend connections on IPv4-only networks that require an IPv4 pooler gateway while
       retaining persistent session semantics.
   - **Shared Transaction Pooler (Supavisor Transaction Mode — Port 6543):**
     - Host: `aws-0-[REGION].pooler.supabase.com` (e.g. `aws-0-ap-south-1.pooler.supabase.com`)
     - Port: `6543`
     - Username format: `[ROLE].[PROJECT-REF]` (e.g. `asso_app_user.yznwzcouhqgnovwqcgla`)
     - Parameter: `sslmode=require`
     - _Use case:_ Serverless / ephemeral client workloads. Multiplexes connections at transaction boundaries. Requires
       driver-level configuration to disable prepared statements.

### Step 3: Configure Local Environment Variables

1. In the repository root, copy the template:
   ```bash
   cp .env.example .env
   ```
2. Open `.env` (strictly gitignored) in your local editor.
3. Fill in your project reference and database password:
   ```env
   # Migration DDL connection (Direct connection port 5432, session mode):
   # Format: postgresql://[USER]:[PASSWORD]@[HOST]:5432/[DATABASE]?sslmode=require
   MIGRATION_DATABASE_URL="<Paste Direct URI from Supabase Dashboard with ?sslmode=require>"

   # Application runtime connection (Direct port 5432 or Pooler port 6543):
   APP_DATABASE_URL="<Paste Runtime URI from Supabase Dashboard with ?sslmode=require>"

   # Enforce TLS
   DATABASE_SSL=true
   ```
   _(Note: Once custom restricted role `asso_app_user` is provisioned on the database, `APP_DATABASE_URL` will connect
   as `asso_app_user`)_.

---

## 4. Connection Configuration & Role Separation

In accordance with Agent Rule §2 and least-privilege security design, database access is bifurcated into two strictly
segregated roles:

```mermaid
graph TD
    subgraph Browser["Client (Browser / Next.js)"]
        WEB[apps/web]
    end

    subgraph Backend["Fastify Backend API (services/api)"]
        API[Domain Engine & Fastify Adapters]
    end

    subgraph Tooling["Migration Tooling (CI / Developer CLI)"]
        MIG[Drizzle Kit CLI]
    end

    subgraph DB["Hosted Supabase PostgreSQL (AWS Mumbai / ap-south-1)"]
        ROLE_APP[(Runtime Role: DML Only + RLS Bound)]
        ROLE_MIG[(postgres superuser: DDL Migrations via Direct Port 5432)]
    end

    WEB -.->|HTTP REST Only / packages/api-client| API
    WEB x-.-x|BLOCKED: No Direct DB Access| DB
    API -->|APP_DATABASE_URL / Port 5432 or 6543| ROLE_APP
    MIG -->|MIGRATION_DATABASE_URL / Direct Port 5432| ROLE_MIG
```

### 4.1 Connection Strings Summary

| Variable Name            | Role Scope                    | Permitted Operations                                        | Permitted Consumer                | Hosted Connection Target                                     |
| ------------------------ | ----------------------------- | ----------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------ |
| `APP_DATABASE_URL`       | Restricted runtime role (DML) | `SELECT`, `INSERT`, `UPDATE`, `DELETE`; subject to RLS      | `services/api` (Fastify runtime)  | Direct port `5432` or Pooler port `6543` (`sslmode=require`) |
| `MIGRATION_DATABASE_URL` | Privileged migration role     | `CREATE`, `ALTER`, `DROP`, `GRANT` (DDL schema alterations) | `drizzle-kit` (CLI / CI only)     | Direct port `5432` Session mode (`sslmode=require`)          |
| `DATABASE_URL_TEST`      | Isolated test database        | Full DDL/DML on isolated disposable test database           | Automated integration test runner | Test instance / branch                                       |

### 4.2 Security & Isolation Boundaries

1. **No Database Access from Next.js (`apps/web`):** Next.js is a client application. It must never import database
   drivers (`pg`, `drizzle-orm`) or receive database connection variables.
2. **No Superuser in Application Runtime:** `services/api` must connect exclusively via `APP_DATABASE_URL` as a
   restricted role (`asso_app_user`). Running application code as `postgres` bypasses Row-Level Security (RLS) policies
   (`rolbypassrls = true`) and violates least-privilege invariants.
3. **Migration Direct Connection:** Migrations must use direct PostgreSQL connections (port 5432, session mode) rather
   than transaction poolers. Migration runners (Drizzle Kit) rely on advisory locks (`pg_advisory_lock`), session-level
   parameters (`SET lock_timeout`), and multi-statement transactional scripts that are incompatible with
   transaction-mode connection cycling.
4. **Mandatory TLS:** All connections to hosted Supabase require TLS (`DATABASE_SSL=true`, `sslmode=require`).
5. **No Destructive Commands:** Destructive commands (`db reset`, dropping public schemas) are strictly prohibited on
   hosted databases.

### 4.3 Connection Modes & Fastify Backend Guidance

The project distinguishes three connection modes across workloads:

1. **Drizzle Migrations (`MIGRATION_DATABASE_URL`):**
   - **Mode:** Direct connection (Session mode, port 5432).
   - **Details:** Uses direct host connection (`db.[PROJECT-REF].supabase.co:5432` or session pooler port 5432) over
     TLS.
   - **Rationale:** Advisory locks, session state, transaction isolation, and DDL schema introspection require
     persistent session state. Transaction-mode pooling detaches client connections between transactions, which can
     cause advisory lock leaks or session-state contamination.
2. **Persistent Fastify Backend (`APP_DATABASE_URL`):**
   - **Architecture:** Fastify (`services/api`) is a stateful, long-running Node.js process that manages its own
     application-level connection pool (`pg.Pool`).
   - **Direct Connection:** Recommended when the backend deployment environment supports direct routing (native IPv6 or
     dedicated VPC peering to AWS Mumbai `ap-south-1`). This avoids an intermediate pooler hop, enables native prepared
     statements, and simplifies debugging.
   - **Session-Mode Pooler (Port 5432):** Recommended if the backend host is restricted to IPv4-only outbound networking
     and requires an IPv4 pooler gateway while retaining persistent connection semantics.
   - **Transaction-Mode Pooler (Port 6543):** Intended for serverless / ephemeral execution (e.g. AWS Lambda, Cloudflare
     Workers) where hundreds of short-lived instances would otherwise exhaust PostgreSQL connection slots. If used with
     a persistent Fastify process, named prepared statements must be disabled in driver configuration (e.g.
     `prepare: false` in Drizzle or unnamed queries in `node-postgres`). Note that the `?pgbouncer=true` query parameter
     is specific to Prisma ORM and is not natively parsed by `node-postgres` (`pg`); driver-level options must be used
     instead. Transaction-scoped parameters must use the parameterized SQL form
     `SELECT set_config('app.current_tenant_id', $1, true)` (since `SET LOCAL ... = $1` cannot accept bound parameters
     in PostgreSQL prepared statements), restricted to explicit single transactions, and `LISTEN`/`NOTIFY` is
     unsupported.
   - **Decision Gate:** The runtime connection mode for production will not be finalized until the backend hosting
     environment and network compatibility (AWS ECS, Render, Railway, etc.) are formally decided (VG-03).

### 4.4 Runtime Role Security Audit & Least-Privilege Provisioning (`asso_app_user`)

An audit of the live hosted database connection revealed:

- `MIGRATION_DATABASE_URL`: Authenticates as administrative role `postgres` (`rolsuper=false`, `rolcreaterole=true`,
  `rolcreatedb=true`, `rolbypassrls=true`). **Audit: PASSED for DDL migrations.**
- `APP_DATABASE_URL`: Previously authenticated as `postgres` (`rolbypassrls = true`), which was flagged as a critical
  security blocker.
- **Role Provisioning Executed:** The dedicated runtime role `asso_app_user` has now been created and verified on the
  hosted database with `rolcanlogin = true` and `rolbypassrls = false`.
- **Remaining Action:** The role requires developer password assignment and local `.env` configuration before
  independent runtime authentication can be confirmed. The Fastify API must not start until `asso_app_user`
  authenticates successfully.

#### Role Specification (`asso_app_user`)

The dedicated application runtime role enforces the following invariants:

| Attribute / Privilege | Setting                                      | Rationale                                                                                                                                 |
| --------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `LOGIN`               | `true`                                       | Allows Fastify API to authenticate over TLS via `APP_DATABASE_URL`.                                                                       |
| `SUPERUSER`           | `false` (`NOSUPERUSER`)                      | Prevents administrative privilege escalation or arbitrary system modification.                                                            |
| `CREATEDB`            | `false` (`NOCREATEDB`)                       | Cannot create or delete databases.                                                                                                        |
| `CREATEROLE`          | `false` (`NOCREATEROLE`)                     | Cannot create, modify, or grant database roles.                                                                                           |
| `REPLICATION`         | `false` (`NOREPLICATION`)                    | Cannot initiate replication streams.                                                                                                      |
| `BYPASSRLS`           | `false` (`NOBYPASSRLS`)                      | **Mandatory:** Must strictly obey all Row-Level Security tenant isolation rules.                                                          |
| Schema Privileges     | `CONNECT` on `postgres`, `USAGE` on `public` | Minimal access to connect and resolve public schema types.                                                                                |
| Table Privileges      | **ZERO blanket DML**                         | Table-specific `SELECT`, `INSERT`, `UPDATE`, `DELETE` grants are assigned per-table in future reviewed migrations alongside RLS policies. |

#### Provisioning Procedure for Developer

A non-destructive bootstrap script is provided at
[`scripts/sql/bootstrap-runtime-role.sql`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/scripts/sql/bootstrap-runtime-role.sql).
The script establishes role attributes and minimal permissions only; it contains **zero passwords or placeholders**.

1. **Create the Role (Without Password in Tracked Files):** In the Supabase Dashboard, open the **SQL Editor**, paste
   the contents of
   [`scripts/sql/bootstrap-runtime-role.sql`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/scripts/sql/bootstrap-runtime-role.sql),
   and execute it. This creates `asso_app_user` with `LOGIN`, `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`,
   `NOREPLICATION`, `NOBYPASSRLS`, and grants `CONNECT` on `postgres` and `USAGE` on `public`.

2. **Assign the Password Interactively (Never in Tracked Files):** Assign a secure password to `asso_app_user` using one
   of two secure methods:
   - **Method A (Interactive terminal via psql — Recommended):** Connect to your administrative connection string:
     ```bash
     psql "<MIGRATION_DATABASE_URL>" -c "\password asso_app_user"
     ```
     Enter the generated password at the interactive prompt. This avoids recording passwords in shell history or files.
   - **Method B (Temporary untracked SQL Editor query):** In an untracked Supabase Dashboard SQL Editor window, execute:
     ```sql
     ALTER ROLE asso_app_user WITH PASSWORD 'your-secure-password';
     ```
     Clear and close the editor window immediately without saving.

3. **Configure Local Environment (`.env`):** Update your local gitignored `.env` file using the Supavisor pooler
   username format (`[ROLE].[PROJECT-REF]`):

   ```env
   # Transaction Pooler (Port 6543):
   APP_DATABASE_URL="postgresql://asso_app_user.yznwzcouhqgnovwqcgla:[RUNTIME-PASSWORD]@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?sslmode=require"
   ```

4. **Verify Independently:** Run the database health check:
   ```bash
   pnpm db:check
   ```
   The diagnostic test will verify:
   - `MIGRATION_DATABASE_URL` connects as administrative role `postgres`.
   - `APP_DATABASE_URL` connects as restricted role `asso_app_user`.
   - `asso_app_user` has `rolbypassrls = false` (RLS enforced).

> [!NOTE] **Validation Scope:** A passing health check proves runtime role authentication and privilege flag isolation
> (`rolbypassrls = false`). Full tenant isolation validation on business tables remains pending until business tables
> and their RLS policies are created in Phase 1.

---

## 5. Migration Authority Evaluation & Resolution

### 5.1 Tooling Comparison

The project previously had ambiguity between two migration tools:

| Evaluation Dimension  | Supabase CLI (`supabase/migrations`)                           | Drizzle Kit (`packages/db/migrations`)                        |
| --------------------- | -------------------------------------------------------------- | ------------------------------------------------------------- |
| **Source of Truth**   | Raw, hand-written SQL files                                    | TypeScript schema definitions (`packages/db/src/schema/*.ts`) |
| **Type Safety**       | No TypeScript validation on schema                             | Full compile-time TypeScript type generation & validation     |
| **Local Environment** | Requires local Docker daemon & Supabase CLI                    | Pure Node.js / pnpm tooling; runs on any workstation          |
| **Cloud Deployment**  | Coupled to Supabase CLI platform commands (`supabase db push`) | Standard PostgreSQL client; runs against any PostgreSQL host  |
| **Tracking Table**    | `supabase_migrations.schema_migrations`                        | `__drizzle_migrations`                                        |

### 5.2 Canonical Decision: Drizzle Kit is the Sole Migration Authority

**Decision:** Drizzle Kit (`packages/db/migrations`) is established as the **single canonical migration authority** for
ASSO QR Order.

**Rationale:**

1. **TypeScript Monorepo Alignment:** Schemas written in TypeScript provide immediate compile-time type safety for
   backend domain services and generated types.
2. **Platform Portability:** Drizzle Kit connects over standard PostgreSQL connection strings, allowing automated CI/CD
   migrations without requiring Docker, Supabase CLI tokens, or platform lock-in.
3. **Decoupled Development:** Developers can generate and apply migrations without running local Docker containers.

### 5.3 Preventing Competing Migration Histories

To prevent competing migration histories from forming:

1. **Supabase CLI Migrations Suppressed:** The `supabase/migrations/` directory is deprecated and must not receive new
   migration files. Commands like `supabase migration new`, `supabase db push`, and `supabase migration up` are
   disallowed.
2. **Safe Package Scripts:** `package.json` provides:
   - `pnpm db:generate` $\rightarrow$ `drizzle-kit generate`
   - `pnpm db:migrate` $\rightarrow$ `drizzle-kit migrate`
   - Dangerous commands (`supabase db reset`) have been completely removed from scripts to prevent accidental hosted
     database wipes.
3. **Business Migration Freeze:** No business migrations will be generated or applied until Product Owner decision
   sprint items (SP-01, SP-03, DEC-028-TAX) are finalized.

---

## 6. Repeatable Database Health Check Procedure

A safe, credential-masked verification script is provided at
[`scripts/db-health-check.mjs`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/scripts/db-health-check.mjs) and run
via:

```bash
pnpm db:check
```

### 6.1 Verification Protocol Capabilities

1. **Connection Resolution:** Checks `APP_DATABASE_URL` (preferred), then `MIGRATION_DATABASE_URL`, then `DATABASE_URL`.
2. **Credential Redaction:** Passwords in connection URLs are masked (`****`) in all stdout/stderr logs.
3. **TLS Encryption:** Detects `sslmode=require` or `.supabase.co` domains and securely enables TLS socket negotiation.
4. **Live Query Execution:** Connects to PostgreSQL and executes read-only queries:
   ```sql
   SELECT 1 AS alive, current_database() AS db, current_user AS role, version() AS ver;
   ```
5. **Confirmation Output:**
   - Connected Database name
   - Connected Role
   - PostgreSQL Version
   - Alive status (`1`)
6. **Actionable Diagnostics on Failure:**
   - `ECONNREFUSED`: Identifies wrong port (5432 direct vs 6543 pooler).
   - `ENOTFOUND`: Identifies invalid project reference or DNS lookup failure.
   - `ETIMEDOUT`: Identifies firewall block or paused project.
   - `28P01`: Identifies password authentication failure without leaking the password.
   - `28000`: Identifies missing SSL requirement (`sslmode=require`).

---

## 7. Flagged Canonical Inconsistency: `ClosedWriteOff` vs. `ClosedWrittenOff`

In accordance with Project Guardrails, the following naming inconsistency is flagged for canonical resolution before any
bill database migration is generated:

| Document / Location               | Status Name Used   | Context                                                                                                                     |
| --------------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| **Decision Register v0.7 §5.5**   | `ClosedWrittenOff` | Table 5.5 and bill closure text: "`ClosedWrittenOff` is a closure kind with the written-off amount, reason and authorizer." |
| **SP-10 / Decision Sprint draft** | `ClosedWriteOff`   | Text discussing bill status on walkout: "Bill `status` becomes `ClosedWriteOff`."                                           |

> [!CAUTION] **Action Required Before Phase 2 Schema:** The Product Owner must canonically confirm whether the database
> enum string is **`ClosedWrittenOff`** or **`ClosedWriteOff`**. The database schema must not silently choose one.

---

## 8. What Remains Untested in Real Cloud Infrastructure

The passing of local configuration files and connection scripts does **not** constitute validation of cloud
infrastructure. The following validation gates remain **OPEN**:

1. **VG-01A (Region Availability & Latency):** Verification of latency profiles from Indian mobile carriers to AWS
   Mumbai (`ap-south-1`).
2. **VG-01C (PgBouncer Pooler under Load):** Behavior of Supavisor/PgBouncer transaction-mode connection pooler under
   the reference peak workload (DEC-030).
3. **VG-01D (Backup / PITR Drill):** Point-in-time recovery test on a managed Supabase cloud instance.
4. **VG-02 (Production Host Migration):** Automated Drizzle Kit migration apply and rollback against a live, remote
   PostgreSQL host in CI/CD.

---

## 9. Verification Status & Evidence Reconciliation Matrix

This matrix reconciles the current verification status against concrete evidence observed in the workspace:

| Verification Item                              | Status                        | Verified Evidence & Notes                                                                                                                                                                                                                                               |
| ---------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Primary Database Strategy**               | 🟢 **SWITCHED TO HOSTED**     | Hosted Supabase PostgreSQL designated as primary development DB; local Docker containers deferred.                                                                                                                                                                      |
| **2. Migration Authority**                     | 🟢 **RESOLVED**               | Drizzle Kit (`packages/db/migrations`) canonically established as sole migration authority; Supabase CLI migrations suppressed; `db:reset` removed.                                                                                                                     |
| **3. Hosted Connection Config**                | 🟢 **PASSED (Configured)**    | Local `.env` configured with AWS Mumbai pooler endpoints, direct session endpoints, and TLS enabled.                                                                                                                                                                    |
| **4. Live Database Connection**                | 🟢 **PASSED (Verified Live)** | Connected over TLS to `aws-0-ap-south-1.pooler.supabase.com:6543` (Transaction Pooler) and port `5432` (Session Pooler).                                                                                                                                                |
| **5. Read-Only SQL Health Check (`SELECT 1`)** | 🟢 **PASSED (Verified Live)** | Query executed successfully: `SELECT 1` returned `1`, database `postgres`, role `postgres`, version `PostgreSQL 17.11 on aarch64-unknown-linux-gnu`.                                                                                                                    |
| **6. Missing-Configuration Diagnostic**        | 🟢 **PASSED (Tested)**        | Executed `node scripts/db-health-check.mjs` with unset environment: exits with code `1`, logs descriptive setup guidance.                                                                                                                                               |
| **7. Connection-Refused Diagnostic**           | 🟢 **PASSED (Tested)**        | Executed health check with URL pointing to offline port: exits with code `1`, accurately diagnoses `ECONNREFUSED` with guidance.                                                                                                                                        |
| **8. Credential Redaction in Diagnostics**     | 🟢 **PASSED (Tested)**        | Passwords masked as `****` in stdout and stderr; zero secret leaks in logs.                                                                                                                                                                                             |
| **9. Security & Role Permissions**             | 🟢 **PASSED (Verified Live)** | Role `asso_app_user` authenticated independently over port 6543; verified in catalog with `rolcanlogin=true`, `rolsuper=false`, `rolbypassrls=false`, `rolcreaterole=false`. Read-only `SELECT 1` succeeded. Migration connection verified independently as `postgres`. |
| **10. Business Schema Separation**             | 🟢 **PASSED**                 | Zero business tables, domain enums, or migrations created. SP-03 remains `PROPOSED — NOT APPROVED`.                                                                                                                                                                     |
