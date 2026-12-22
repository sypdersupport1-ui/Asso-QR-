# ADR-0001 — Proposed Technology Stack Direction

**Status:** Proposed — NOT accepted. Validation gates VG-01 through VG-07 must pass before this becomes accepted.  
**Date:** 15 October 2026 (revised 15 October 2026 — adjustment 1: OpenAPI-first contracts)  
**Decision ID:** ADR-0001  
**Deciders:** Product owner (pending)  
**Reviewed by:** Antigravity (Phase 0 foundation)  
**Decision Register ref:** DEC-025 (Provisional)

---

## Context

The Blueprint v0.2 §3 and Decision Register v0.7 DEC-025 establish a proposed technology direction. That direction is
explicitly provisional, pending ADRs and a proof-of-concept validation. This ADR records the proposed direction, the
open validation gates that must pass before it is treated as accepted, and the constraints imposed by the architecture
boundaries (Blueprint §4).

The following forces are in tension:

- **Team capability:** TypeScript is the confirmed language preference. The team expects to learn and review
  TypeScript/Next.js during implementation.
- **Architecture boundaries:** Next.js must remain a client; all business logic lives in the Fastify backend. No
  framework choice may violate this boundary.
- **Managed services:** Supabase offers managed PostgreSQL, auth, and optional RLS. These capabilities reduce
  operational burden but introduce lock-in risks and require validation of tenant isolation, connection pooling, and
  backup/recovery.
- **Simplicity:** The Blueprint explicitly prohibits Go, Redis, microservices, NestJS, GraphQL, and mandatory Supabase
  Realtime unless evidence demonstrates a concrete need.
- **Future mobile client:** The customer API must be independent of Next.js so a future Flutter/React Native app can use
  the same endpoints without rewriting domain logic.
- **Financial and concurrency correctness:** PostgreSQL is the preferred database and the source of truth. Any ORM or
  migration tool must support composite keys, RLS (if used), complex transactions, and reviewed SQL migrations.

---

## Decision (PROPOSED — not yet accepted)

We propose to use the following stack, subject to the validation gates below:

### API contract strategy — OpenAPI is the source of truth

`docs/openapi/customer-v1.yaml`, `docs/openapi/staff-v1.yaml`, and `docs/openapi/platform-v1.yaml` are the **single
source of truth** for all API request/response contracts. No hand-written TypeScript types may be maintained as an
independent representation of those shapes.

- The TypeScript web client (`packages/api-client/`) MUST be **generated** from the OpenAPI specs using a
  code-generation tool (e.g. `openapi-typescript`, `@hey-api/openapi-ts`, or similar — tool choice follows VG-05
  validation).
- A future Flutter, React Native, or other mobile client MUST generate its own client from the same OpenAPI specs using
  the appropriate generator for that platform. The TypeScript `packages/api-client` is **not** shareable across
  frameworks.
- `packages/domain-types/` is eliminated as a hand-written shared type package. Any shared TypeScript types that cannot
  be generated from OpenAPI must be minimal, well-justified, and reviewed in an ADR before introduction.

| Layer                 | Proposed technology                                                         | Notes                                                                                |
| --------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Language              | TypeScript 5.x throughout (web, API, worker)                                | Strict mode required                                                                 |
| Web framework         | Next.js App Router (latest stable)                                          | Client only; no DB access; no domain writes                                          |
| Backend API           | Node.js 20 LTS + Fastify (latest stable)                                    | Modular monolith; domain logic in `services/api/src/domain/`                         |
| Database              | PostgreSQL 16+                                                              | Preferred; provider TBD                                                              |
| Managed database/auth | Supabase (preferred candidate)                                              | **Not locked until VG-01 passes**                                                    |
| ORM / migrations      | Drizzle ORM + reviewed SQL migrations                                       | **Not locked until VG-02 passes**                                                    |
| API contract          | REST/JSON with OpenAPI 3.1                                                  | Three audience documents; OpenAPI is the authoritative source for all contract types |
| TypeScript web client | Generated from OpenAPI specs via code-generation tool                       | Not hand-written; regenerated when OpenAPI changes; tool TBD (VG-05)                 |
| Future mobile clients | Flutter/React Native generate their own clients from the same OpenAPI specs | TypeScript `packages/api-client` is NOT shared across platforms                      |
| Background jobs       | Separate worker process; PostgreSQL-backed job library                      | **Library not selected; see VG-06, VG-07**                                           |
| Live updates          | API-authorized polling and authoritative-state refetch first                | Add push/realtime only after measurement                                             |
| Build / monorepo      | pnpm workspaces + Turborepo                                                 | Lightweight; no framework lock-in                                                    |

### Technologies explicitly excluded (Blueprint §3, §11)

- Go (unless a concrete, measured need is documented and approved)
- Redis (unless a concrete, measured need is documented and approved)
- Microservices or separately deployed domain services (unless measured need)
- NestJS
- GraphQL
- Mandatory Supabase Realtime (may be added only after measurement justifies it)

---

## Status transition

This ADR does not yet change any decision status. When all validation gates pass and the owner approves:

- DEC-025: Provisional → Accepted (partial; Supabase and Drizzle remain conditional)
- VG-01 through VG-07: Open → Passed (when each exercise is completed)

---

## Alternatives considered

| Alternative                                         | Why not currently chosen                                                                                                                                            |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NestJS instead of Fastify                           | Explicitly excluded by Blueprint; higher framework coupling                                                                                                         |
| Go backend                                          | Excluded unless measured need demonstrated; TypeScript preferred for team consistency                                                                               |
| Prisma instead of Drizzle                           | Prisma has historically had connection pooling issues with edge/serverless; Drizzle is closer to SQL and supports reviewed migrations; validation required for both |
| Supabase as the sole backend (direct client access) | Violates architecture boundary: all business logic must be in the Fastify API; Supabase is the managed PostgreSQL provider only, not the application layer          |
| GraphQL instead of REST/JSON                        | Explicitly excluded; REST/JSON OpenAPI is the approved direction                                                                                                    |
| Monorepo with Nx instead of Turborepo               | Both are valid; Turborepo is lighter and has strong Next.js ecosystem alignment; can be changed before implementation if team prefers Nx                            |

---

## Validation gates required before production use

| Gate ID | Technology                  | Required exercises                                                                                                                                                                                                                                                                                                                                                                                                                                 | Status |
| ------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| VG-01   | Supabase                    | (1) Confirm region availability for India launch. (2) PoC: multi-tenant RLS — create two tenants in shared schema; confirm row-level queries return only the correct tenant's rows with both direct SQL and through the Fastify API. (3) Connection pooler (PgBouncer via Supabase) behaviour under the reference workload. (4) Backup and point-in-time recovery drill. (5) Cost projection at the reference workload from DEC-030 once approved. | Open   |
| VG-02   | Drizzle ORM                 | (1) Migration round-trip: apply a migration with composite keys and tenant column; roll back; verify schema is unchanged. (2) Confirm RLS and composite foreign-key compatibility. (3) Query-plan review for the three critical paths: order submission, session/bill lookup, and cross-tenant negative test. (4) Verify strict TypeScript types are preserved through Drizzle query builders.                                                     | Open   |
| VG-03   | Hosting/deployment          | (1) Provider selected after cost and region review. (2) CI/CD pipeline deploys to staging and can roll back a bad deploy without data loss. (3) Environment variable injection and secret management approach agreed. (4) RPO/RTO drill: simulate database failure and measure recovery time against targets from Q-063.                                                                                                                           | Open   |
| VG-04   | Next.js performance         | (1) Measure initial JavaScript bundle size (gzip) on a specified mid-range mobile profile (profile to be approved in Q-060). (2) Measure LCP under a defined throttled network test. (3) Compare against the approved performance budget (budget itself requires owner approval; see Blueprint §4 proposed targets). (4) If Next.js fails the gate, reconsider frontend choice before expanding the customer UI.                                   | Open   |
| VG-05   | Fastify module boundaries   | (1) ESLint `import/no-restricted-paths` rule prevents `apps/web` from importing `services/api`. (2) Domain code (`services/api/src/domain/`) can be imported and tested without starting the Fastify runtime. (3) A Fastify plugin boundary test (Fastify encapsulation) passes, confirming modules do not share mutable state.                                                                                                                    | Open   |
| VG-06   | Worker / job library        | (1) Library selected from candidates (pg-boss, graphile-worker, or other PostgreSQL-backed option). (2) At-least-once delivery confirmed under simulated worker crash. (3) Duplicate-job guard (idempotency key) tested. (4) Worker restart under in-flight jobs does not lose or double-process jobs.                                                                                                                                             | Open   |
| VG-07   | PostgreSQL-backed job queue | Same as VG-06; confirms the chosen library integrates with the PostgreSQL instance chosen in VG-01/VG-03 without requiring Redis or a separate broker.                                                                                                                                                                                                                                                                                             | Open   |

---

## Consequences

### Positive

- TypeScript throughout reduces cognitive overhead: one language for web, API, and worker.
- Fastify is significantly faster than Express and has first-class TypeScript support and a clean plugin/encapsulation
  model that enforces module boundaries.
- pnpm + Turborepo is lightweight, avoids vendoring overhead, and caches builds correctly across the monorepo.
- Supabase (if validated) reduces operational burden: managed PostgreSQL, automated backups, connection pooling, and an
  optional auth service.
- Drizzle (if validated) keeps SQL close to the surface, making migration review straightforward.
- OpenAPI-first contracts eliminate drift between the API implementation and the TypeScript types used by clients.
  Generated types are always in sync with the spec; hand-written types can silently diverge. This is especially
  important for a future mobile client: a Flutter team regenerates from the same spec and gets the same contract
  guarantees.

### Negative / trade-offs

- Supabase validation (VG-01) must be completed before the database layer is designed. If Supabase fails, a self-managed
  PostgreSQL instance requires more DevOps work.
- Drizzle is newer than Prisma; the ecosystem is smaller. If VG-02 reveals blockers, a migration to raw SQL or another
  ORM is possible but costly.
- Turborepo caching requires careful pipeline configuration; stale cache can cause incorrect build outputs if
  `globalDependencies` are not maintained.
- Next.js App Router is still maturing; some server-component patterns may conflict with the requirement to keep
  business logic out of Next.js. VG-04 and VG-05 must confirm the boundary holds in practice.
- The worker job library selection (VG-06/VG-07) blocks the first background job feature; an interim in-process polling
  workaround may be needed for Phase 1 if the library is not validated in time.
- OpenAPI code generation requires a generation step in the build pipeline. Generated files should not be committed to
  the repository (they are build artifacts); or if they are committed, the CI must verify they are up to date with the
  spec. This tooling decision must be recorded in the VG-05 sign-off.

### Required follow-up

- [ ] Complete VG-01 through VG-07 before Phase 1 implementation begins.
- [ ] When VG-01 passes: update DEC-025 in `docs/decisions/decision-status-register.md`.
- [ ] When VG-02 passes: update DEC-025 and create a Drizzle migration rules document.
- [ ] When VG-06/07 pass: create ADR-0002 for the selected job library.
- [ ] When owner approves the PRD: align this ADR's accepted stack with the approved PRD.

## Revisit trigger

- Supabase fails VG-01 → evaluate self-managed PostgreSQL on the selected hosting provider.
- Drizzle fails VG-02 → evaluate raw SQL migrations with a thin query builder.
- Next.js fails VG-04 → evaluate an alternative lightweight frontend (Astro, Remix, or a static SPA).
- Worker job library fails VG-06 → evaluate an alternative PostgreSQL-backed library or a simple outbox pattern.
- Team size or technology changes significantly → re-evaluate from first principles.

---

_ADR version: Phase 0 foundation, 15 October 2026._
