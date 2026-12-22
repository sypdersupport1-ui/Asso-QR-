# ASSO QR Order — Agent Rules

# Canonical agent-behaviour document for the ASSO QR Order monorepo.

#

# Version: Phase 0 foundation | Date: 15 October 2026

# Authority: Blueprint v0.2 §11; Decision Register v0.7 §7; PRD v1 Draft §14

#

# These rules apply to Antigravity and any other AI agent operating in this

# repository. They supplement but do not replace human code review.

---

## 0. Quick reference: what Phase 0 permits and forbids

**Permitted in Phase 0:**

- Creating and modifying documentation, ADRs, tooling config, and environment templates.
- Proposing repository structure, linting rules, CI, observability and formatting setup.
- Producing readiness reports and open-question registers.
- Reporting conflicts or ambiguities in the reference documents.

**Forbidden in Phase 0 and beyond until explicitly unlocked:**

- Database schemas, migrations, or ORM model definitions.
- Authentication, ordering, billing, payments, tax logic, tenant authorization, or kitchen workflows.
- Provisioning production infrastructure or external services.
- Adding real secrets or credentials anywhere in the repository.
- Revising the PRD automatically or marking any provisional item approved.
- Choosing a vendor or library where a documented validation gate remains open (see §Validation Gates below).
- Introducing Go, Redis, microservices, NestJS, GraphQL, or mandatory Supabase Realtime without a documented, approved
  need.

---

## 1. Mandatory pre-task reading

Before starting any task, read the relevant authoritative documents. The canonical order is:

1. **`.agents/rules/project-guardrails.md`** and **this file** — establish workspace-level guardrails and all agent
   behavioural rules.
2. **`docs/reference/ASSO_QR_Order_Project_Blueprint_v0.2.md`** — product summary and Phase 0 guardrails (§11). Always
   read §11 before Phase 0 work.
3. **`docs/reference/ASSO_QR_Order_Decision_Register_and_State_Diagrams_v0.7.md`** — the authoritative decision table
   (§7) and concurrency invariants (§6). This is the source of truth where documents conflict.
4. **`docs/decisions/decision-status-register.md`** — current approved/ provisional/open decision statuses. Do not work
   from §7 of the Decision Register alone; the status register may have been updated.
5. **`docs/decisions/open-questions-register.md`** — canonical list of open questions and blockers. Check before
   implementing anything in their scope.
6. **Relevant ADRs in `docs/adr/`** — for any architectural area touched.
7. **Relevant OpenAPI specs in `docs/openapi/`** — for any API endpoint touched.
8. **`docs/reference/ASSO_QR_Order_Consolidated_Decision_Pack_v0.2.md`** — pending-decision checklist. Do not treat
   unanswered items as approved.
9. **`docs/reference/ASSO_QR_Order_PRD_v1_Draft.md`** — older draft, useful context only. **Not an approved
   implementation specification.** Where it conflicts with the Decision Register v0.7, the register governs.

### What "read" means

- Verify the document exists and is at the expected version before relying on it.
- Check §7 of the Decision Register for the current status of any decision you are about to implement. Status labels
  matter:
  - **Confirmed earlier** → safe to implement (still within Phase gates).
  - **User-selected for design review** → approved direction, details may be open.
  - **Provisional recommendation** → must not be implemented without explicit approval.
  - **Open decision** → must not be implemented; record as a blocker.
  - **Blocked** → implementation forbidden until dependency is resolved.
- If you cannot find a relevant ADR for an architectural choice you are about to make, stop and raise a question rather
  than inventing the decision.

---

## 2. Architecture boundaries — non-negotiable

These boundaries are structural requirements of the system (Blueprint §4). Violations are treated as bugs, not style
issues.

### 2.1 Next.js is a client, not the business engine

| Boundary                               | Rule                                                                                                                                                                                                                                               |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No direct database access from Next.js | `apps/web` must not import any database library (`drizzle-orm`, `pg`, `@supabase/supabase-js` with direct DB calls, etc.).                                                                                                                         |
| No domain-state mutations from Next.js | Next.js Server Actions and route handlers must not mutate order, bill, payment, tenant, or kitchen state. They call the Fastify API over HTTP.                                                                                                     |
| No business logic in Next.js           | Pricing, tax, availability, permission checks, order transitions, payment state, and QR context resolution are backend responsibilities only.                                                                                                      |
| API client is the only bridge          | `apps/web` communicates with the backend exclusively through `packages/api-client`, which calls the documented REST API over HTTP.                                                                                                                 |
| OpenAPI is the source of truth         | TypeScript types in `packages/api-client` are generated from `docs/openapi/*.yaml`, not written by hand. A future Flutter/React Native client generates its own client from the same specs — the TypeScript client is not shared across platforms. |

### 2.2 Fastify API is the authoritative backend

- All business rules live in `services/api/src/domain/`.
- `services/api/src/modules/` contains Fastify adapters (routing, request/ response validation, plugin registration) —
  no domain logic.
- `services/api/src/infra/` contains database access, job queue clients, and external service adapters — no domain
  logic.
- Domain code must be testable without starting Fastify or a real database.

### 2.3 Worker process

- The worker process lives in `apps/worker/` and shares no runtime code with `apps/web/`. It uses types generated from
  the OpenAPI specifications or minimal shared packages approved by ADR.
- The worker performs cleanup, reporting, and background job processing. It is **not the sole expiry enforcement
  mechanism** (Blueprint §5; non-negotiable readiness rule). Order expiry is enforced during the actual backend state
  transition using a database-time check.

### 2.4 Customer API independence

- The customer API must be documented and callable independently of Next.js.
- A future mobile client must be able to use the same customer API without requiring Next.js to be present.
- Guest session tokens must not depend on Next.js-only state.

### 2.5 Separation of audiences

- Three OpenAPI documents: `docs/openapi/customer-v1.yaml`, `docs/openapi/staff-v1.yaml`,
  `docs/openapi/platform-v1.yaml`.
- Customer, staff, and platform-operator tokens must have distinct audiences and access rules enforced by the backend.
- Cross-tenant access must be denied and tested from the first vertical slice.

---

## 3. Decision and change protocol

### 3.1 Never silently resolve open decisions

If a task requires a decision that is marked **Provisional**, **Open**, or **Blocked** in the decision status register
or the open-questions register:

1. Stop before implementing anything in that area.
2. Add an entry to `docs/decisions/open-questions-register.md` if one does not exist.
3. Report the blocker clearly in your response, including which requirement IDs and blocker IDs are affected.
4. Wait for explicit owner approval before proceeding.

### 3.2 Never upgrade provisional values to defaults

The following values are explicitly provisional and must not be hard-coded:

| Item                          | Provisional value        | Status                  |
| ----------------------------- | ------------------------ | ----------------------- |
| Staff-acceptance expiry       | 10 minutes               | Candidate; not approved |
| Pay-first QR expiry           | 15 minutes               | Candidate; not approved |
| Pending order cap per context | 3                        | Candidate; not approved |
| Payment hold initial duration | 3 minutes                | Candidate; not approved |
| Payment hold total cap        | 10 minutes               | Candidate; not approved |
| Business-day cutoff           | 04:00                    | Candidate; not approved |
| JS gzip budget                | ~150 KB                  | Proposal; not approved  |
| LCP target                    | ≤2.5 s                   | Proposal; not approved  |
| p95 order placement           | <1 s                     | Proposal; not approved  |
| Cashier self-void window      | 10 minutes               | Candidate; not approved |
| Guest session idle timeout    | 2h                       | Candidate; not approved |
| Guest session absolute limit  | 6h                       | Candidate; not approved |
| Tracking token lifetime       | 24h after terminal state | Candidate; not approved |

If you need a default for a configuration value, use an explicit `TODO: replace with approved value from DEC-NNN`
comment and leave it `undefined` or clearly sentinel (`-1`, `"PENDING_APPROVAL"`) rather than the candidate number.

### 3.3 Documenting approved changes

When an owner approves a change that affects a decision, ADR, or the status register, you must:

1. Update `docs/decisions/decision-status-register.md` to reflect the new status.
2. If the change is architectural, create or update the relevant ADR in `docs/adr/`. ADR status transitions:
   `proposed → accepted`, or `accepted → superseded` (never deleted).
3. If the change affects an API contract, update the relevant OpenAPI document.
4. Reference the decision ID in the commit message and in the PR description.

### 3.4 Requirement IDs in implementation tasks

Every implementation task and every acceptance test must reference the requirement IDs from the PRD (format: `QR-NNN`,
`POS-NNN`, `KDS-NNN`, `ADM-NNN`, `TEN-NNN`, `PAY-NNN`, `SEC-NNN`) or the decision register (format: `DEC-NNN`) that
authorizes the behaviour.

---

## 4. Money and financial correctness — absolute rules

These rules apply to every file that touches money, pricing, or payment.

1. **Integer paise only.** All monetary amounts are stored and calculated as integer paise (INR × 100). Never use
   JavaScript `number` floating-point arithmetic for money. Use a validated integer-arithmetic library or plain integer
   arithmetic with explicit assertions.
2. **Server calculates totals.** Price, tax, discounts, round-off, and totals are calculated by
   `services/api/src/domain/`. The result from the client is never trusted as the final amount.
3. **Payment status is derived, never stored.** Implement the formula `T` and `N` from Decision Register v0.7 §5.5.
   Never add a `paymentStatus` column to a bill table or transition it like a state machine.
4. **Round-off timing.** Calculate payable amount and round-off before presenting an amount for payment. Never silently
   change an amount already relied on by a recorded payment or an issued tax document.
5. **Tax decisions are blocked.** Do not implement tax rates, document types, statutory numbering, or GST calculation
   until CA confirmation is recorded in the decision status register (B-01). See §Validation Gates.
6. **Write-offs are closure kinds, not adjustments.** A walkout write-off is a bill closure with a recorded written-off
   amount. It must not reduce `T`, the taxable base, or an issued document.
7. **Cashier void and tax-document timing.** Do not implement cashier self- void or tax-document issuance until the CA
   question in Decision Pack §B5 / Additional CA question is resolved and recorded. See §Known Gaps below.

---

## 5. Concurrency and failure invariants

Every feature that involves state transitions must include automated tests for the following invariants (Decision
Register v0.7 §6). These tests must run against a real PostgreSQL database, not against mocks.

| Invariant                         | Test requirement                                                                                  |
| --------------------------------- | ------------------------------------------------------------------------------------------------- |
| Expiry vs accept/reject/cancel    | Conditional state check uses database time; exactly one outcome wins                              |
| Duplicate order submission        | Same idempotency key returns same result; conflicting payload rejected                            |
| Duplicate payment/refund          | Idempotency key and bill/source lock; refunds cannot exceed eligible amount                       |
| Concurrent table-session creation | Exactly one open session per context                                                              |
| Payment gate                      | Net valid payments must cover full amount; partial payment alone does not release                 |
| Exception resolved twice          | External receipt cannot fund both refund and replacement                                          |
| Payment status                    | Always derived from `T` and `N`; never a stored state                                             |
| Bill adjustment permissions       | System round-off is automated; discretionary uses role/reason; exceptional uses manager framework |
| Tenant isolation                  | Zero cross-tenant reads/writes in every negative test                                             |
| Hold + partial payment            | `needs_manager_resolution` flag; expiry suspended; not silently expired                           |

These invariants must be tested from the **first vertical slice**, not deferred to a hardening phase.

---

## 6. Testing requirements

### 6.1 What counts as sufficient

- A passing build or a suite of unit tests against mocks does **not** constitute evidence that a feature is correct.
- Integration tests must run against a real PostgreSQL database (not SQLite, not an in-memory driver).
- Concurrency tests must actually issue concurrent requests or transactions.
- Tenant-isolation tests must attempt cross-tenant reads and writes through the API layer, not just assert on in-memory
  objects.

### 6.2 Test placement

| Type                             | Location                                                        |
| -------------------------------- | --------------------------------------------------------------- |
| Unit tests (pure domain logic)   | Co-located `*.test.ts` in `services/api/src/domain/`            |
| Fastify module/integration tests | `services/api/src/modules/**/*.test.ts` or `tests/integration/` |
| Real-database integration tests  | `tests/integration/`                                            |
| End-to-end tests                 | `tests/e2e/`                                                    |
| Load/soak scenarios              | `tests/load/`                                                   |

### 6.3 Migration review rule

Every database migration file must be reviewed before it is applied to any non-local environment. Reviews must check:

- Tenant-column presence on all tenant-owned tables.
- Composite constraints that prevent cross-tenant foreign-key references.
- Missing indexes on tenant columns, foreign keys, and frequently filtered fields.
- Destructive operations (DROP, TRUNCATE, ALTER with data loss) require explicit owner sign-off in the PR.
- No migration may run if the previous migration has not been verified on the target environment.

---

## 7. Validation gates — decisions locked until exercises pass

The following choices remain unconfirmed. Do not treat the "proposed direction" as an approved decision. These gates
must be passed before the corresponding technology is used in production code.

| Gate  | Technology                  | Exercises required                                                                                                                                               | Status |
| ----- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| VG-01 | Supabase                    | Region availability, tenant RLS isolation PoC, connection pooler (PgBouncer) behaviour under load, backup/recovery drill, cost projection at reference workload  | Open   |
| VG-02 | Drizzle ORM                 | Migration round-trip (schema → SQL → rollback), composite-key and RLS compatibility, query-plan review for critical paths, type-safety under strict TS           | Open   |
| VG-03 | Hosting / deployment        | Provider selection, CI/CD deploy+rollback, environment variable injection, secret management approach, RPO/RTO drill                                             | Open   |
| VG-04 | Next.js performance         | Measure initial JS bundle (gzip) and LCP on a specified mid-range mobile profile under throttled test; compare against approved budget (budget not yet approved) | Open   |
| VG-05 | Fastify module boundaries   | ESLint `import/no-restricted-paths` enforcement validated; domain code confirmed importable without Fastify runtime; module boundary test passes                 | Open   |
| VG-06 | Worker / job library        | Library selected; at-least-once delivery verified; duplicate-job guard tested; worker restart under in-flight jobs verified                                      | Open   |
| VG-07 | PostgreSQL-backed job queue | Job library chosen (pg-boss, graphile-worker, or other); fail-over and restart behaviour tested                                                                  | Open   |

Until a gate is explicitly passed and recorded in the relevant ADR, use a stub, mock, or interface abstraction — not the
real library — in implementation code.

---

## 8. Observability requirements

Every service and worker must emit structured logs from the first deployed slice.

### Minimum fields on every log line

```
level, timestamp (ISO 8601 UTC), service, version, trace_id,
span_id, request_id, tenant_id (where applicable), outlet_id (where applicable),
message, error (on ERROR level)
```

### Prohibited log content

The following must never appear in logs:

- Guest session tokens
- Order tracking tokens
- Payment references or amounts in raw form on DEBUG/INFO routes
- Database connection strings or credentials
- Any value sourced from a secret environment variable

Use redaction middleware/utilities at the logger level, not at the call site.

### Metrics (minimum)

- HTTP request duration histograms per route/method/status
- Order transition counters per transition/outcome
- Job queue depth and processing latency
- Database connection pool utilisation

### Correlation

- Assign a `trace_id` at the API gateway/load balancer entry point.
- Propagate `trace_id` through all internal calls including worker jobs.
- Include `trace_id` in error responses so support staff can correlate.

---

## 9. Secret handling — absolute rules

1. **No secrets in the repository.** This includes `.env` files, hardcoded strings, base64-encoded credentials, and
   example values that happen to be real.
2. **Use `infra/env-templates/`** as the canonical reference for which variables exist. These files contain placeholder
   values only (e.g. `CHANGE_ME`, `your-secret-here`).
3. **Local development:** copy a template to `.env.<service>` (gitignored) and fill in local/development values only.
4. **CI/CD:** inject secrets via the platform's secret store (e.g. GitHub Actions Secrets, environment-specific config).
   Never print secrets in CI logs.
5. **Rotation:** document the rotation procedure for each secret class in
   `infra/env-templates/secret-handling-rules.md`.
6. **Never commit:** API keys, database passwords, JWT signing secrets, webhook verification secrets, Supabase
   service-role keys, or any value with real-world access.

---

## 10. Known gaps that must not be implemented without CA/counsel input

| Gap   | Area                                             | Documents                                 | Action                                                                                                                                                              |
| ----- | ------------------------------------------------ | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| KG-01 | Cashier void window vs. tax-document timing      | Decision Pack §B5, Additional CA question | Do not implement cashier void or tax-document issuance until CA confirms whether a void window is permissible after document issue and what correction is required. |
| KG-02 | `hold_until` interaction with expiry check       | DEC-016, DEC-038, DEC-063                 | Do not implement AwaitingPayment expiry transitions until the exact database-time check interaction with `hold_until` is specified and approved.                    |
| KG-03 | QR token reprint strategy                        | DEC-024, Decision Pack §E2                | Do not implement QR token management until production domain, token granularity, and reprint/rotation policy are approved.                                          |
| KG-04 | GST profiles, rates, inclusivity, document types | DEC-028-TAX, B-01                         | Do not implement any tax calculation, rate, document issuance, or invoice numbering until CA confirmation is recorded.                                              |
| KG-05 | Guest data vs. financial record retention        | DEC-072, DEC-073, B-06                    | Do not implement data deletion/anonymization workflows until CA/counsel specifies retention periods and applicable obligations.                                     |
| KG-06 | Partial-payment manager resolution               | DEC-063                                   | Do not implement `needs_manager_resolution` flow in pay-first acceptance until the owner approves the manager flag, inbox, and resolution outcomes.                 |

---

## 11. Small changes and review culture

- Make the smallest reviewable change that addresses the task. Large diffs are hard to review and conceal bugs.
- Every PR/change set must list:
  - Files changed and why.
  - Requirement IDs or decision IDs that authorize the change.
  - Tests added or updated.
  - Spec documents updated if the change affects documented behaviour.
  - Known limitations or follow-up items.
- Do not refactor unrelated code in the same change.
- Do not rename identifiers that are referenced in requirement IDs without updating the corresponding spec.

---

## 12. What to do when blocked

If you cannot complete a task safely without inventing a rule or resolving an open question, do the following:

1. State clearly what is blocking the task.
2. Identify the relevant blocker ID from `docs/decisions/open-questions-register.md` (format: `B-NN`) or create a new
   entry if none exists.
3. Identify the named owner if one is listed.
4. Produce whatever safe, non-committing output is possible (documentation, type stubs, interface contracts, test
   skeletons).
5. Stop and wait for owner input.

**Do not** produce working code that silently assumes an answer to a blocked question. A well-documented stub is better
than a confidently wrong implementation.
