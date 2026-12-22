# ASSO QR Order — Project Guardrails

**Scope:** Workspace-level agent rules  
**Date:** 15 October 2026  
**Authority:** Blueprint v0.2 §4 and §11; Decision Register v0.7 §7  
**Companion document:** `.agents/rules/AGENTS.md` (full behavioural rules, mandatory pre-task reading, financial
correctness, testing requirements, known gaps)

> This file is the workspace-level enforcement layer. It states WHAT IS FORBIDDEN in this repository as short,
> unambiguous rules. For the reasoning, context, and full protocol behind each rule, read AGENTS.md.

---

## Rule 1 — No undocumented architecture decisions

**Every architectural choice that affects module boundaries, data flow, technology selection, or cross-service
communication MUST have a corresponding ADR in `docs/adr/` before code implementing that choice is written.**

An ADR must be:

- Numbered (next available `NNNN-descriptive-title.md`).
- Created in `proposed` status and reviewed by the product owner before the decision is treated as accepted.
- Updated to `accepted` or `superseded` — never deleted.

Antigravity must stop and create or request an ADR rather than inventing or assuming an architecture decision inline.

---

## Rule 2 — OpenAPI is the source of truth for API contracts

**No hand-written TypeScript types, interfaces, or schemas may be maintained as an independent representation of API
request/response shapes.**

- `docs/openapi/customer-v1.yaml`, `docs/openapi/staff-v1.yaml`, and `docs/openapi/platform-v1.yaml` are the canonical
  API contracts.
- TypeScript types used in `apps/web` and `packages/api-client` MUST be generated from the OpenAPI specs, not written by
  hand independently.
- A future Flutter, React Native, or other mobile client MUST generate its own client from the same OpenAPI spec. The
  TypeScript web client is NOT shared across frameworks; each platform generates from the common source.
- If a TypeScript type for the web client diverges from the OpenAPI spec, the OpenAPI spec governs and the generated
  type must be regenerated — the spec is not changed to match the hand-written type.

---

## Rule 3 — No database access from Next.js

**`apps/web` must not import, instantiate, or call any library that connects directly to the database.**

Forbidden in `apps/web`:

- `drizzle-orm`, `pg`, `postgres`, `@supabase/supabase-js` with direct query calls, or any other database client
  library.
- Next.js Server Actions that execute SQL or ORM queries.
- Route handlers that read or write database state directly.

All data access from `apps/web` goes through `packages/api-client`, which calls the Fastify REST API over HTTP. This is
enforced by the ESLint `import/no-restricted-paths` rule and verified by the CI architecture-boundary check (active once
application code exists).

---

## Rule 4 — No business-state mutations in Next.js

**`apps/web` must not mutate order, bill, payment, tenant, session, kitchen-ticket, or any other domain-state
directly.**

Forbidden in `apps/web`:

- Server Actions or route handlers that accept a client request and write to domain tables without going through the
  Fastify API.
- "Shortcut" writes using Supabase client-side mutations that bypass the backend API.
- Caching or local-state management that treats the cached value as the authoritative source of domain state.

The Fastify API (`services/api/src/domain/`) is the sole location for all business rules, state transitions, price
calculations, permission checks, and QR context resolution.

---

## Rule 5 — No unapproved schema changes

**No database schema, migration, or ORM model definition may be written until all of the following preconditions are
met:**

1. The relevant open questions in `docs/decisions/open-questions-register.md` that affect the schema area are answered
   and recorded.
2. The corresponding decision in `docs/decisions/decision-status-register.md` is in **Confirmed** or **User-selected**
   status — not Provisional or Open.
3. The relevant ADR is in **accepted** status.
4. VG-01 (Supabase/database isolation model) has passed, or an explicit alternative has been approved by ADR.
5. VG-02 (Drizzle migration round-trip) has passed, or an explicit alternative has been approved by ADR.

Every migration file must be reviewed before it is applied to any non-local environment. The review checklist is in
AGENTS.md §6.3.

---

## Rule 6 — Never silently resolve open requirements

**If a task would require answering a question that is recorded as Open or Blocked in
`docs/decisions/open-questions-register.md`, STOP.**

Required behaviour:

1. State the blocker explicitly, including the QID (`Q-NNN`) and blocker ID (`B-NN`).
2. Do not invent or assume an answer.
3. Produce only documentation, type stubs, interface contracts, or test skeletons that are safe regardless of how the
   question is eventually answered.
4. Wait for the product owner or named expert to record an explicit answer.

Provisional values (expiry windows, caps, performance budgets, timeouts) listed in AGENTS.md §3.2 must not be treated as
approved defaults. Use sentinel values and explicit `TODO: replace with approved value from DEC-NNN` comments instead.

---

## Rule 7 — No production resources, secrets, or infrastructure provisioning

**Phase 0 and Phase 1 do not include provisioning production infrastructure.**

Forbidden until a hosting ADR is accepted (VG-03):

- Creating or configuring production cloud resources, databases, or services.
- Committing any file containing real credentials, connection strings, or API keys.
- Modifying files in `docs/reference/` for any reason.

Environment variable templates in `infra/env-templates/` contain placeholder values only. The full secret policy is in
`infra/env-templates/secret-handling-rules.md`.

---

## Rule 8 — Requirement IDs in every implementation task

Every implementation task, pull request description, and acceptance test must reference the requirement ID from the PRD
(format: `QR-NNN`, `POS-NNN`, `KDS-NNN`, `ADM-NNN`, `TEN-NNN`, `PAY-NNN`, `SEC-NNN`) or the decision register (format:
`DEC-NNN`) that authorizes the behaviour being implemented.

If no requirement ID can be found for a behaviour, stop and raise the question — do not invent authorization.

---

## Enforcement mechanisms (Phase 0 baseline)

| Mechanism                                   | What it enforces                                     | Active                              |
| ------------------------------------------- | ---------------------------------------------------- | ----------------------------------- |
| ESLint `import/no-restricted-paths`         | Rules 3, 4 (Next.js cannot import from services/api) | Once application source files exist |
| CI architecture-boundary job                | Rules 3, 4                                           | Once application source files exist |
| CI YAML/JSON validation                     | OpenAPI spec syntax (Rule 2)                         | Phase 0 — active now                |
| ADR review in PR description                | Rule 1                                               | By convention; no automated check   |
| Migration review checklist (AGENTS.md §6.3) | Rule 5                                               | By convention; no automated check   |
| No real values in `infra/env-templates/`    | Rule 7                                               | CI secret scan — active now         |

---

_Guardrails version: Phase 0 foundation, 15 October 2026._  
_These rules are complementary to and do not supersede AGENTS.md._
