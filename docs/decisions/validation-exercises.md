# ASSO QR Order — Validation Exercises

**Date:** 15 October 2026  
**Prepared by:** Antigravity (Phase 0 foundation)  
**Purpose:** Defines the required proof-of-concept and validation exercises that must pass before the corresponding
technology or architecture choice is treated as accepted.  
**Authority:** Blueprint v0.2 §3, §4; ADR-0001 (proposed stack direction); AGENTS.md §7

> [!IMPORTANT] These exercises are required, not optional. Until a gate passes and is recorded in the relevant ADR, the
> corresponding technology must be used via a stub or interface abstraction, not the real library.
>
> Passing a validation exercise means: the exercise was run with the exact configuration proposed for production, the
> results were recorded, the results were reviewed by the product owner, and the ADR was updated to reflect the outcome.

---

## VG-01 — Supabase: Managed PostgreSQL, RLS, Connection Pooling, Backup

**Technology:** Supabase (preferred managed database/auth candidate)  
**Corresponds to:** DEC-025 (Provisional), ADR-0001  
**Phase 1 gate:** Must pass before the database schema is designed using Supabase.

### Why this exercise is required

Supabase is not locked (Blueprint §3). Its suitability depends on:

- Whether it can reliably enforce tenant isolation in a shared schema using RLS.
- Whether its connection pooler (PgBouncer) handles the expected concurrency without prepared-statement conflicts or
  pool exhaustion.
- Whether its backup and point-in-time recovery (PITR) meets the RPO target (Q-063).
- Whether it is available in a suitable region for India launch (Q-061).
- Whether the cost at reference workload fits within the monthly budget (Q-061).

### Exercise 1A — Region and availability

| Step | What to verify                                                                                                                                 |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Confirm Supabase has a data-centre region that satisfies India data-residency requirements (if any, pending Q-013/Q-014 from privacy counsel). |
| 2    | Confirm the region has the required PostgreSQL version (16+).                                                                                  |
| 3    | Note the available backup tier and whether PITR is available at the expected cost.                                                             |
| 4    | Record the region choice and rationale in ADR-0001 update.                                                                                     |

**Pass criteria:** Region confirmed; PITR available; no data-residency blocker.

### Exercise 1B — Multi-tenant RLS proof of concept

> This is the most critical VG-01 exercise. If RLS cannot reliably enforce tenant isolation, the shared-schema model
> must be reconsidered.

| Step | What to verify                                                                                                                                                          |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Create a minimal schema with one tenant-owned table containing a `tenant_id` column.                                                                                    |
| 2    | Write a RLS policy that restricts all SELECT/INSERT/UPDATE/DELETE to rows where `tenant_id` matches the authenticated user's tenant claim.                              |
| 3    | Create two test tenants (Tenant A and Tenant B) with separate database roles or JWT claims.                                                                             |
| 4    | As Tenant A's database session: insert 5 rows with `tenant_id = A`.                                                                                                     |
| 5    | As Tenant B's database session: `SELECT * FROM table` — must return zero rows.                                                                                          |
| 6    | As Tenant B: attempt to `INSERT` a row with `tenant_id = A` — must fail or insert with `tenant_id = B` (RLS set-returning function).                                    |
| 7    | Repeat steps 5–6 for UPDATE and DELETE.                                                                                                                                 |
| 8    | Perform the same queries through the Fastify API (not direct SQL) to confirm the API authorization layer also enforces isolation before the query reaches the database. |
| 9    | Verify that the Supabase service-role key bypasses RLS (expected; document this as a risk to handle by policy — see secret-handling-rules.md).                          |

**Pass criteria:** Zero cross-tenant data visible through Tenant B's session or through the API using Tenant B's
token.  
**Fail criteria:** Any Tenant B query returns Tenant A's data — escalate to product owner; reconsider isolation model.

> [!NOTE] **Harness Execution Status (23 Oct 2026):** Executed and passed in an isolated PGlite harness (9/9 checks
> passed) under the restricted non-superuser role `asso_app_user`. Verified cross-tenant read/write isolation,
> fail-closed on missing/empty tenant context, and transaction-scoped `SET LOCAL` cleanup. Cloud pooling behavior is
> **NOT proven**: real Supabase cloud project integration, live PgBouncer load testing (Exercise 1C), backup/PITR drills
> (Exercise 1D), and region validation (Exercise 1A) remain pending.

### Exercise 1C — Connection pooler (PgBouncer) under concurrency

| Step | What to verify                                                                                                                                                                                       |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Identify the Supabase connection pooler mode (session vs. transaction).                                                                                                                              |
| 2    | If using prepared statements (Drizzle may use these): confirm whether transaction-mode pooling is compatible. Known issue: PgBouncer in transaction mode does not support named prepared statements. |
| 3    | Run a simulated concurrent load: 50 concurrent API requests, each performing a simple indexed query.                                                                                                 |
| 4    | Observe connection pool utilisation and error rate. Record any `connection pool exhausted` or `prepared statement` errors.                                                                           |
| 5    | Increase to 150 concurrent requests (reference workload upper envelope from DEC-030).                                                                                                                |

**Pass criteria:** Zero connection pool exhaustion errors; zero prepared-statement errors; query latency remains within
the proposed target (p95 < 1 s for order placement).  
**Fail criteria:** Errors under reference workload — adjust pool size, switch to session pooling, or use
pgBouncer-compatible query patterns (disable prepared statements in Drizzle).

### Exercise 1D — Backup and point-in-time recovery drill

| Step | What to verify                                                                                                                   |
| ---- | -------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Enable PITR on the Supabase project (note: requires a paid plan).                                                                |
| 2    | Insert test data; record the exact timestamp.                                                                                    |
| 3    | Wait 10 minutes; insert more test data (simulating data after the RPO window).                                                   |
| 4    | Restore to the timestamp from step 2.                                                                                            |
| 5    | Verify that the data from step 4 is not present, and data from step 2 is present.                                                |
| 6    | Measure total time from "restore initiated" to "database operational." Compare against the proposed RTO (2–4 hours, from Q-063). |

**Pass criteria:** PITR restored to correct point; RTO within approved target; RPO confirmed to be ≤ 5 minutes.

### Exercise 1E — Cost projection

Once the reference workload (Q-060) and monthly budget (Q-061) are known:

| Step | Action                                                                                                             |
| ---- | ------------------------------------------------------------------------------------------------------------------ |
| 1    | Calculate estimated Supabase cost at the reference workload (compute, storage, egress, PITR, additional services). |
| 2    | Compare against the approved monthly budget ceiling.                                                               |
| 3    | If cost exceeds budget, identify which Supabase services can be reduced or replaced.                               |
| 4    | Record the cost model in ADR-0001.                                                                                 |

**Pass criteria:** Projected cost within approved budget at reference workload.

### VG-01 completion

Record the results of all five exercises in an updated ADR-0001. If all pass:

- Update DEC-025 status from Provisional to Accepted (Supabase component).
- Proceed to schema design.

If any fail, document the failure mode and the decided mitigation or alternative.

---

## VG-02 — Drizzle ORM: Migration Round-trip, RLS Compatibility, Type Safety

**Technology:** Drizzle ORM + reviewed SQL migrations  
**Corresponds to:** DEC-025 (Provisional), ADR-0001  
**Phase 1 gate:** Must pass before the first real schema migration is written.

### Why this exercise is required

Drizzle is newer than Prisma. It must be validated for:

- Reliable migration generation and rollback.
- Compatibility with RLS (if VG-01 selects Supabase with RLS).
- Correct handling of composite keys and cross-tenant foreign-key constraints.
- Strict TypeScript type inference under the project's strict settings.
- Query-plan efficiency on the three critical paths.

### Exercise 2A — Migration round-trip

| Step | What to verify                                                                                                                                                       |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Define a minimal schema with: (a) a `tenants` table, (b) a `orders` table with a composite primary key `(tenant_id, order_id)` and a FK back to `tenants.tenant_id`. |
| 2    | Generate the migration SQL using Drizzle Kit. Inspect the generated SQL — it must produce composite primary key and FK constraint correctly.                         |
| 3    | Apply the migration to a test database.                                                                                                                              |
| 4    | Roll back the migration. Verify the schema is identical to the pre-migration state.                                                                                  |
| 5    | Apply again. Verify idempotency: applying the same migration twice must either be a no-op or produce a clear error (not silent data corruption).                     |

**Pass criteria:** Migration applies and rolls back cleanly; composite key and FK constraints are correct in generated
SQL.

> [!NOTE] **Harness Execution Status (23 Oct 2026):** Executed and passed in an isolated PGlite harness (6/6 checks
> passed). Verified composite primary keys `(tenant_id, id)`, composite foreign key enforcement strictly rejecting
> cross-tenant references, type-safe queries, and clean migration `UP` and `DOWN` rollback. Production-host migration
> workflow validation, CI migration checks, and strict TS schema integration across packages remain pending.

### Exercise 2B — RLS compatibility

| Step | What to verify                                                                                                                                 |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Apply an RLS policy to the `orders` table via Drizzle's custom SQL migration (Drizzle does not generate RLS natively; use `sql` escape hatch). |
| 2    | Run queries through Drizzle's query builder as a tenant-scoped role.                                                                           |
| 3    | Verify that RLS filters are applied correctly and that Drizzle does not accidentally bypass them (e.g. by using the service-role connection).  |
| 4    | Check whether Drizzle's prepared statements are compatible with PgBouncer in transaction mode (see VG-01C above).                              |

**Pass criteria:** RLS applied via migration; Drizzle queries respect RLS; no prepared-statement conflict with
PgBouncer.

### Exercise 2C — Query plan review for critical paths

Run `EXPLAIN ANALYZE` for each query and confirm the plan uses index scans (not sequential scans) on large test
datasets.

| Query                                                          | Expected index usage                             |
| -------------------------------------------------------------- | ------------------------------------------------ |
| Fetch pending orders for an outlet (staff acceptance inbox)    | Index on `(tenant_id, outlet_id, state)`         |
| Submit an order (insert + idempotency check)                   | Unique index on `(outlet_id, idempotency_key)`   |
| Cross-tenant isolation test (Tenant B reads Tenant A's orders) | RLS filter returns empty; does not scan all rows |
| Fetch session and its orders (session close)                   | Index on `(tenant_id, session_id)`               |

**Pass criteria:** All four critical queries use index scans; no sequential scans on tables with >10K test rows.

### Exercise 2D — Strict TypeScript inference

| Step | What to verify                                                                                         |
| ---- | ------------------------------------------------------------------------------------------------------ |
| 1    | Write a Drizzle query that returns an order.                                                           |
| 2    | Attempt to access a field that does not exist on the returned type. The compiler must error.           |
| 3    | Attempt to assign an order field to a variable of the wrong type. The compiler must error.             |
| 4    | Use `noUncheckedIndexedAccess` — verify that nullable/undefined fields are correctly typed by Drizzle. |

**Pass criteria:** All incorrect accesses produce TypeScript compile errors; no `any` types in inferred query results.

### VG-02 completion

Record results in ADR-0001. If all pass:

- Update DEC-025 status (Drizzle component) to Accepted.
- Create a Drizzle migration review rules document.

---

## VG-03 — Hosting / Deployment: Provider, CI/CD, and RPO/RTO Drill

**Technology:** Hosting provider (not yet selected)  
**Corresponds to:** DEC-025, DEC-030, Q-061, Q-062, Q-063  
**Phase 1 gate:** Must complete before staging environment is used for integration tests.

### Exercises

| Step | What to verify                                                                                          |
| ---- | ------------------------------------------------------------------------------------------------------- |
| 1    | Select a hosting provider after comparing cost (Q-061), region (India), and managed services available. |
| 2    | Deploy the API service and worker to staging from the CI/CD pipeline. Verify zero manual steps.         |
| 3    | Roll back: trigger a rollback to the previous version from CI/CD. Verify zero data loss.                |
| 4    | Inject environment variables from the provider's secret store — not from YAML.                          |
| 5    | Conduct an RPO/RTO drill: simulate database unavailability; measure time to restore (Q-063).            |
| 6    | Document the chosen provider, rationale, and cost model.                                                |

**Pass criteria:** Automated deploy and rollback work; secrets injected cleanly; RTO drill completes within the approved
target.

---

## VG-04 — Next.js Performance: Bundle Size and LCP on Mobile Profile

**Technology:** Next.js App Router  
**Corresponds to:** Blueprint §4 (proposed performance budget); VG-04  
**Phase 1 gate:** Must measure before the customer UI is expanded beyond a single page.

> [!NOTE] The performance budget numbers below are proposals from the Blueprint (§4). They are not approved
> requirements. The exercise must measure and compare; the owner approves or adjusts the targets after seeing the
> results.

### Exercise

| Step | What to verify                                                                                                                                                    |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Define the test device profile (mid-range Android phone; CPU/RAM specification to be agreed).                                                                     |
| 2    | Define the network throttle profile (candidate: 4G at 20 Mbps with 50ms RTT).                                                                                     |
| 3    | Build the Next.js app in production mode.                                                                                                                         |
| 4    | Measure the initial JavaScript bundle size (gzip) using `@next/bundle-analyzer` or equivalent.                                                                    |
| 5    | Measure LCP on the customer QR menu page using Lighthouse or WebPageTest on the defined device/network profile.                                                   |
| 6    | Compare against Blueprint §4 proposals: ~150 KB gzip (JS) and LCP ≤ 2.5 s.                                                                                        |
| 7    | If Next.js fails to meet the target, document the gap and raise for owner decision on whether to accept the deficit, optimize, or reconsider the frontend choice. |

**Pass criteria:** Measured bundle and LCP meet the approved targets (targets need owner sign-off first).  
**Fail criteria:** If Next.js cannot meet approved targets after reasonable optimization, escalate to owner — may need
to reconsider frontend choice before expanding the customer UI.

---

## VG-05 — Fastify Module Boundaries: Import Rules and Domain Isolation

**Technology:** Fastify modular monolith + ESLint import rules  
**Corresponds to:** ADR-0001; architecture boundaries in AGENTS.md §2  
**Phase 1 gate:** Must pass before any Fastify module code is written.

### Exercise

| Step | What to verify                                                                                                                                                  |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Write a single Fastify plugin that imports from `services/api/src/domain/`. Confirm it works.                                                                   |
| 2    | Attempt to import a domain file from `apps/web/`. Confirm ESLint reports an error with the `import/no-restricted-paths` rule.                                   |
| 3    | Write a domain use-case function in `services/api/src/domain/`. Import and test it without starting the Fastify server. Confirm it is framework-agnostic.       |
| 4    | Verify that `services/api/src/infra/` cannot be imported from `services/api/src/domain/` (domain must not depend on infra; infra depends on domain interfaces). |

**Pass criteria:** All import boundary violations are caught at lint time; domain code runs in a plain Node.js test
without Fastify; CI `arch-boundary` job passes.

---

## VG-06/VG-07 — Worker Job Library: PostgreSQL-backed, At-least-once Delivery

**Technology:** Background job library (pg-boss, graphile-worker, or other)  
**Corresponds to:** DEC-025, ADR-0001  
**Phase 1 gate:** Must complete before the first background job is implemented in production code.

### Library evaluation criteria

| Criterion          | Requirement                                                       |
| ------------------ | ----------------------------------------------------------------- |
| Database           | Uses the same PostgreSQL instance (no Redis or external broker)   |
| Delivery guarantee | At-least-once delivery; jobs survive API/worker restart           |
| Idempotency        | Supports a job idempotency key to prevent double-processing       |
| Concurrency        | Can run N concurrent workers across multiple worker processes     |
| Dead-letter        | Failed jobs are not silently dropped; can be retried or inspected |
| TypeScript         | First-class TypeScript types; no `any` in job payloads            |
| License            | Permissive (MIT or Apache 2.0)                                    |

### Exercise

| Step | What to verify                                                                                        |
| ---- | ----------------------------------------------------------------------------------------------------- |
| 1    | Select a library meeting the criteria above.                                                          |
| 2    | Enqueue a job from the API; verify the worker picks it up and processes it.                           |
| 3    | Crash the worker mid-job; restart it. Verify the job is retried exactly once (not lost, not doubled). |
| 4    | Enqueue the same job twice with the same idempotency key. Verify it is processed exactly once.        |
| 5    | Enqueue 10 jobs with 3 concurrent workers. Verify all 10 are processed, none duplicated, none lost.   |
| 6    | Verify the job queue schema is compatible with the connection pooler mode chosen in VG-01C.           |

**Pass criteria:** All five scenarios pass without data loss or duplication.

### VG-06/07 completion

Create ADR-0002 (Worker Job Library) documenting:

- The selected library and version.
- Why it was chosen over alternatives.
- The idempotency key scheme.
- How the library interacts with the PostgreSQL instance (schema, migration).
- Operational procedures (monitoring queue depth, clearing dead-letter queue).

---

## Exercise tracking

| Gate                                  | Owner       | Target date | Status                                                                |
| ------------------------------------- | ----------- | ----------- | --------------------------------------------------------------------- |
| VG-01A — Supabase region              | —           | —           | Open                                                                  |
| VG-01B — Supabase RLS PoC             | Antigravity | 2026-10-23  | Passed in isolated PGlite harness; cloud validation pending           |
| VG-01C — Connection pooler            | —           | —           | Open (SET LOCAL proven in harness; live cloud PgBouncer load pending) |
| VG-01D — Backup/PITR drill            | —           | —           | Open                                                                  |
| VG-01E — Cost projection              | —           | —           | Open (needs Q-060, Q-061)                                             |
| VG-02A — Drizzle migration round-trip | Antigravity | 2026-10-23  | Passed in isolated PGlite harness; production-host migration pending  |
| VG-02B — Drizzle RLS compatibility    | —           | —           | Open                                                                  |
| VG-02C — Query plan review            | —           | —           | Open                                                                  |
| VG-02D — TypeScript inference         | —           | —           | Open                                                                  |
| VG-03 — Hosting/deploy/RPO drill      | —           | —           | Open (needs Q-061, Q-062, Q-063)                                      |
| VG-04 — Next.js performance budget    | —           | —           | Open (needs device profile approval)                                  |
| VG-05 — Fastify module boundary       | —           | —           | Open                                                                  |
| VG-06/07 — Worker job library         | —           | —           | Open                                                                  |

---

_Validation exercises document version: Phase 0 foundation, 15 October 2026._
