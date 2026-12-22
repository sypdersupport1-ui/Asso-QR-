# ASSO QR Order — Engineering Execution Principles
## High-Velocity Disciplined Engineering for Multi-Tenant Production SaaS

**Document ID:** `ENG-EXEC-PRINCIPLES-v1.0`  
**Effective Date:** 08 November 2026  
**Status:** **AUTHORITATIVE DIRECTIVE**  
**Authority:** Product Owner & Lead System Architect Directive  
**Scope:** Workspace-Wide Engineering, Antigravity AI, and Human Development Teams  

---

## 1. Core Principle

> **"Move quickly through disciplined engineering, not by compromising system architecture."**

The objective of ASSO QR Order is to deliver a maintainable, hardened, secure, multi-tenant production SaaS platform that scales effortlessly across diverse restaurant businesses and outlets without requiring fundamental architectural rewrites or rework.

Development velocity is maximized not by cutting corners, but by:
- Eliminating speculative discovery cycles on already-settled decisions.
- Leveraging battle-tested domain services, security layers, and transaction primitives.
- Decoupling independent work streams across backend and frontend contracts.
- Delivering tightly scoped, verifiable vertical slices backed by concrete automated test evidence.

---

## 2. Non-Negotiable Requirements

The following requirements are structural invariants of the ASSO platform and must never be relaxed:

1. **Preserve Established Decisions & Invariants:**
   Respect all confirmed Product Owner selections, Decision Register v0.7 invariants, and System Architect reviews (e.g. Option 2A CreditDue balance, Q-026 Scope B handover decoupling, Option A integer round-off, Option 4A void-after-refund, Option 3B aggregate refund cap, Policy A.1 mutual exclusivity).
2. **Design Before Implementation:**
   Complete robust domain modeling, boundary definitions, and technical interface design prior to authoring production features. Never improvise financial state machines in code.
3. **Zero Compromise on Security Boundaries:**
   Never bypass tenant isolation (`NULLIF(..., '')::uuid`), role-based access control (RBAC), Row-Level Security (`FORCE ROW LEVEL SECURITY`), or append-only audit logging for implementation expediency.
4. **Resilient Transaction & Concurrency Boundaries:**
   Explicitly design transaction scopes, top-down lock acquisition rankings, idempotent mutations, and graceful recovery paths for every financially significant workflow.
5. **Drizzle ORM & Kit as Single Migration Authority:**
   Maintain database schemas and migrations exclusively through Drizzle ORM and Drizzle Kit. Never execute manual or out-of-band schema modifications.
6. **Strict Forward-Only Migration Discipline:**
   Every schema change must be a forward-only, numbered SQL migration in `packages/db/migrations/` with corresponding metadata journal updates. Zero down-migrations.
7. **Zero Invented Decisions or Silent Resolutions:**
   Never assume, hardcode, or silently resolve open questions (`open-questions-register.md`). Keep unresolved items explicitly OPEN until authorized.
8. **Automated Testing as Co-Deliverable:**
   Every feature must be accompanied by automated unit, domain, and database integration tests written alongside the implementation code.
9. **Rigorous Test Evidence Segregation:**
   Clearly distinguish isolated in-memory/mock test results from real PostgreSQL concurrency, RLS, and transaction lock validations.
10. **Evidence-Based Completion Standards:**
    Never mark a feature or gate as complete based solely on compilation success or documentation claims; concrete test output is mandatory.

---

## 3. Execution Efficiency Guidelines

To achieve maximum engineering throughput without diminishing quality:

1. **Eliminate Redundant Discovery Cycles:**
   Once an architectural decision or discovery plan has been accepted by the System Architect or Product Owner, proceed directly to execution. Do not re-examine settled patterns.
2. **Maximize Domain & Infrastructure Reuse:**
   Reuse existing financial schemas (`0014`), payment reference registries (`0015`), approval engines (`0009`), error plugins, and RBAC evaluators rather than creating bespoke mechanisms.
3. **Vertical Slice Packaging:**
   Bundle related database, domain, route handler, and automated test deliverables into coherent, end-to-end vertical slices that can be reviewed and deployed as cohesive units.
4. **Contract-First Parallelism:**
   When OpenAPI contracts and TypeScript domain interfaces are established, allow backend services and client/frontend consumers to advance concurrently against stable contracts.
5. **Targeted Blocker Isolation:**
   Precisely isolate open questions. If an unresolved decision affects only a sub-feature (e.g., exact discount threshold amounts under Q-083), deliver the surrounding engine (fail-closed policy evaluation) without halting the entire phase.
6. **Concrete Evidence in Reports:**
   Structure all completion reports around verifiable repository diffs, passing test suites, constraint assertions, and exact execution logs.
7. **Consolidated Roadmap Tracking:**
   Maintain a single, authoritative roadmap in governance registers, avoiding scattered or contradictory tracking lists.
8. **Lean Governance:**
   Avoid creating unnecessary decision sprints, redundant reviews, or duplicate markdown documents when existing canonical registers suffice.

---

## 4. Definition of Done (DoD)

A feature or engineering vertical slice is considered **Done** if and only if all of the following conditions are verified:

- [ ] **Architecture Requirements Satisfied:** The implementation conforms strictly to relevant ADRs, System Architect reviews, and Decision Register invariants.
- [ ] **Authoritative Backend Implemented:** Domain logic is fully housed in `services/api/src/domain/` with zero business logic leaking into client apps.
- [ ] **Client Integration Functional:** Relevant client routes, API client SDK methods, or frontend views function against the backend contract where applicable.
- [ ] **Database Properly Migrated:** Any required schema alterations are forward-only Drizzle migrations with updated journals and least-privilege grants to `asso_app_user`.
- [ ] **Authorization & Isolation Verified:** RBAC checks, tenant isolation, and forced RLS policies are validated with explicit negative test cases.
- [ ] **Automated Test Coverage Complete:** 100% pass rate achieved across unit tests, domain tests, and isolated database suites (e.g. PGlite / PostgreSQL).
- [ ] **Integration & Concurrency Passed:** Concurrency test scenarios (e.g. CTS locks, idempotency replays) pass without deadlock or state corruption.
- [ ] **Transparent Documentation:** Any remaining edge-cases, provisional values, or external blockers (e.g. CA tax confirmation B-01) are explicitly documented in canonical registers.

---

## 5. Application to Immediate Delivery: Phase 2E.3

Upon receipt of the Product Owner's formal implementation directive for Phase 2E.3, these principles will govern the delivery sequence:

```
[Phase 2E.3 Fast-Path Delivery Sequence]
   │
   ├─► 1. Domain Implementation (services/api/src/domain/settlement-service.ts)
   │     • settleBillOperation (Option 2A N = T, order state gate)
   │     • applyBillAdjustmentOperation (Option A round-off, Q-083 discount engine)
   │     • writeOffBillOperation (WrittenOff closure, deficit tracking)
   │     • turnoverTableOperation (session close, context_generation increment)
   │
   ├─► 2. API Contract & Routing (docs/openapi/staff-v1.yaml & staff.routes.ts)
   │     • Mount endpoints under Fastify staff modules with RBAC guards
   │
   ├─► 3. Automated Verification (Suite 21 in PGlite & API Test Suite)
   │     • Run all 18 database integration tests & 12 HTTP API tests
   │     • Run CTS-07 and CTS-08 concurrency verification
   │
   └─► 4. Evidence-Based Completion Report
         • Deliver verified test pass output and update decision registers
```

