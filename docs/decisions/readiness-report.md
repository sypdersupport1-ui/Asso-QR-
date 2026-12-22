# ASSO QR Order — Phase 0 Readiness Report

**Date:** 15 October 2026  
**Prepared by:** Antigravity (Phase 0 foundation)  
**Status:** For owner review — not a sign-off document  
**Scope:** Identifies decisions that block schema design and the first end-to-end order workflow

---

## Summary

Phase 0 foundation is complete. The development environment has the tooling, formatting, linting, type-checking, CI,
observability proposal, environment templates, and decision/open-question registers needed to begin Phase 1.

**However, 11 canonical blockers remain open.** Several of these block any schema design from starting. Others block the
first end-to-end order workflow. None can be resolved by Antigravity; each requires a named human owner.

---

## Part 1 — Decisions blocking schema design

These open questions and provisional decisions must be resolved before any database schema, migration, or ORM model is
designed.

### 1.1 Tenant model and isolation (B-02) — BLOCKING

> **Blocks:** Every table in the system (all tenant-owned entities require a tenant key; the isolation model governs how
> that key is enforced).

| Item                                                                                                    | Status                                                | Required action                |
| ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------ |
| Tenant membership: can a staff member belong to multiple businesses?                                    | Open (Q-042)                                          | Owner decision                 |
| Menu ownership model: business-level master + outlet availability + optional price override — accepted? | Provisional (DEC-027)                                 | Owner to confirm               |
| Platform operator access scope: read-only lookup vs. audited support actions vs. impersonation          | Open (Q-043)                                          | Owner decision                 |
| Shared schema + tenant key vs. alternative isolation model                                              | Provisional (DEC-025 pending Supabase RLS PoC, VG-01) | VG-01 exercise must pass first |
| Cross-tenant composite constraints                                                                      | Provisional (DEC-027)                                 | Approved after tenancy ADR     |

**What cannot be designed without this:** Any table. Every entity in the domain is tenant-scoped. The isolation approach
(shared schema + RLS, shared schema + application-level key only, or other) determines how all tables are structured.

### 1.2 Tax and financial model (B-01) — BLOCKING

> **Blocks:** Bill table, order-line table, tax-document table, adjustment table, seller-profile table, item-tax-class
> concept, money column types.

| Item                                                                                | Status               | Required action |
| ----------------------------------------------------------------------------------- | -------------------- | --------------- |
| Supported seller tax profiles (regular GST-registered / composition / unregistered) | Open/Blocked (Q-001) | CA + owner      |
| Price inclusivity (inclusive vs. exclusive vs. configurable per tenant)             | Open/Blocked (Q-002) | CA + owner      |
| Item-level tax classes needed (can menu mix restaurant service and packaged goods)? | Open/Blocked (Q-003) | CA + owner      |
| Tax components and rounding rule (CGST/SGST/IGST split; odd-paise allocation)       | Open/Blocked (Q-004) | CA              |
| Document types (tax invoice / bill of supply / plain receipt; B2C only vs B2B)      | Open/Blocked (Q-005) | CA + owner      |
| Statutory document timing (at payment vs. at session settlement)                    | Open/Blocked (Q-006) | CA              |
| Statutory document numbering (series, gap rules, financial-year handling)           | Open/Blocked (Q-010) | CA              |

**What cannot be designed without this:** The bill/payment/tax-document cluster of tables. Money columns require an
agreed storage format (proposed: integer paise, but item-level tax class structure is CA-dependent). No tax rate or GST
rate should be written anywhere until Q-001 through Q-004 are answered.

### 1.3 Service context and session model (B-08) — BLOCKING

> **Blocks:** Service-context table, table-session table, guest-session table, order-to-bill association,
> context-generation column.

| Item                                                                                       | Status                       | Required action  |
| ------------------------------------------------------------------------------------------ | ---------------------------- | ---------------- |
| Full context/policy validity matrix accepted?                                              | Provisional (DEC-010; Q-030) | Owner to confirm |
| Remote takeaway required in v1?                                                            | Open (Q-033, DEC-044)        | Owner decision   |
| Pending session-based QR order may lack bill until acceptance — schema invariant approved? | Provisional (DEC-046)        | Owner to confirm |
| Context generation invalidation for stale guest sessions — approach approved?              | Provisional (DEC-045)        | Owner to confirm |

**What cannot be designed without this:** The session/context tables are the structural foundation of the QR ordering
flow. The optional-bill-at-submission rule (DEC-046) changes whether the order table has a nullable FK to bill.

### 1.4 Order numbering and business-day model (B-09) — SOFT BLOCK

> **Blocks:** Order-number generation logic, timezone handling in the schema, business-day cutoff configuration.

| Item                                                 | Status                | Required action |
| ---------------------------------------------------- | --------------------- | --------------- |
| Order number format (short counter / prefix / other) | Open (Q-034, DEC-034) | Owner decision  |
| Business-day cutoff: 04:00 candidate accepted?       | Open (Q-034, DEC-034) | Owner decision  |
| Outlet timezone column required?                     | Implied by DEC-034    | Confirm         |

**What cannot be designed without this:** The order-number column type and uniqueness constraint. The business-day
cutoff affects the context-generation increment rule (DEC-045).

---

## Part 2 — Decisions blocking the first end-to-end order workflow

These items specifically block implementing the first complete QR → order-submit → staff-acceptance → KDS workflow.

### 2.1 Staff authentication (VG-01, DEC-025) — BLOCKING

> **Blocks:** Every staff API endpoint. Without an accepted auth approach, no staff-facing endpoint can be properly
> protected.

The Supabase Auth validation exercise (VG-01) must be completed first. Until it passes, implement only a temporary stub
JWT middleware with a local secret — and ensure it cannot be promoted to production without VG-01 sign-off.

### 2.2 Payment hold behavior (B-07, DEC-063) — BLOCKING for pay-first flow

> **Blocks:** The pay-first QR ordering flow (AwaitingPayment → Released path). Does not block the staff-acceptance
> path.

| Item                                                                        | Status              | Required action |
| --------------------------------------------------------------------------- | ------------------- | --------------- |
| Payment hold duration: 3-minute initial / 10-minute cap accepted? (DEC-038) | Open (Q-020)        | Owner decision  |
| Who may initiate a hold?                                                    | Open (Q-020)        | Owner decision  |
| `needs_manager_resolution` flag for partial payment — accepted? (DEC-063)   | Open (Q-021, KG-06) | Owner decision  |
| Manager inbox and resolution outcomes for partial payment                   | Open (Q-021)        | Owner decision  |

**What cannot be built without this:** The `AwaitingPayment` state-transition logic. The database-time expiry check
interacts with `hold_until` in a way that is explicitly unspecified (KG-02). Do not implement pay-first order expiry
until both Q-020/Q-021 are answered and KG-02 is resolved.

### 2.3 Order expiry and the hold_until interaction (KG-02) — BLOCKING for pay-first

> This is a **known gap**, not a conflict. The mechanism for how the database-time expiry check coexists with
> `hold_until` is not specified in any document.

**Required:** An explicit rule describing what the expiry check reads when a `hold_until` is active, and how payment
release gates interact with context configurations:

- **Approved scalar deadline comparison:** The check reads the database wall-clock function reaching or passing the
  effective scalar deadline: `clock_timestamp() >= GREATEST(expires_at, COALESCE(hold_until, expires_at))` with
  `needs_manager_resolution` guards.
- **Payment release gate rule:** Full payment (`N >= T`) satisfies the release gate **only** for contexts configured
  with a payment gate (pay-first QR / counter). It must **not** bypass staff acceptance in dine-in contexts configured
  for staff acceptance (where staff acceptance is the release gate and payment is settled at session close).

This must be answered before the expiry-transition code is written. It does **not** block the staff-acceptance path.

### 2.4 Availability check at staff acceptance (DEC-050) — NEEDED, mostly clear

The rule is clear: check availability at staff acceptance (for staff-gated orders); the passed check is binding through
release. However:

- The operational recovery path ("if the business later cannot fulfill an item, staff must use the
  cancellation/financial-resolution workflow") is described in general terms only (DEC-050 "provisional").
- The exact UX for whole-order rejection vs. item removal before acceptance (Q-032, DEC-040) is open.
- **Does not block starting the first acceptance path** — the basic acceptance transition is clear enough to prototype.
  Cancellation and rejection handling must be completed before the first slice is declared done.

### 2.5 Order state machine (§5.1 of Decision Register) — CLEAR ENOUGH TO START

The state diagram in Decision Register v0.7 §5.1 is sufficiently specified for the staff-acceptance path:

```
[*] → AwaitingStaffAcceptance → Released → Completed
                              ↘ Rejected
                              ↘ Cancelled
                              ↘ Expired
```

**Can prototype the staff-acceptance path.** The pay-first path (AwaitingPayment) requires B-07 resolution first.

### 2.6 Kitchen ticket lifecycle (§5.3 of Decision Register) — CLEAR ENOUGH TO START

The KDS path (Released order → kitchen ticket creation → Preparing → Ready → HandedOver) is specified in Decision
Register v0.7 §5.3. The number of kitchen stations for the pilot is open (Q-065), but the domain model preserves
multiple stations regardless. The first vertical slice can use one station.

### 2.7 Guest session design (DEC-023, DEC-031, B-06) — BLOCKING for customer path

> **Blocks:** The customer QR ordering path (not the staff-acceptance or KDS path).

| Item                                                               | Status                                             | Required action         |
| ------------------------------------------------------------------ | -------------------------------------------------- | ----------------------- |
| Guest session token lifetime (2h idle / 6h absolute — provisional) | Provisional (DEC-023; needs threat/privacy review) | Owner + privacy counsel |
| Anonymous guest ordering confirmed — but token design not final    | Provisional (DEC-031)                              | Owner decision on Q-050 |
| Guest data retention period                                        | Open/Blocked (Q-015, B-06)                         | CA + privacy counsel    |
| Indian privacy counsel review of applicable obligations            | Open (Q-013, Q-014)                                | Legal                   |

**What this means for Phase 1:** The staff-acceptance path can begin without resolving guest session design. The
customer QR ordering path requires at minimum: an agreed guest token format, lifetime, and scoping approach. The full
privacy/retention design requires counsel.

### 2.8 Cross-tenant tests (Required from first slice — non-negotiable)

Blueprint §7 and readiness rules require cross-tenant tests from the first vertical slice. These tests cannot be
deferred. They are:

1. Create two tenants, two outlets.
2. Authenticate as staff of Tenant A.
3. Attempt to read orders, bills, or menu items of Tenant B through every API endpoint.
4. All such attempts must return 403 or 404, never the Tenant B data.

These tests must be in the CI pipeline before Phase 1 is declared complete. The test skeleton can be prepared before the
tenant schema is designed, but the tests must pass against a real PostgreSQL database.

---

## Part 3 — Non-blocking items that need attention before Phase 1

| Item                                                 | Current state                                                        | Action needed before Phase 1                                |
| ---------------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------- |
| Supabase connection pooler validation (VG-01)        | Passed in isolated PGlite harness; cloud pooler load test pending    | Run pooler load test and region validation on cloud staging |
| Drizzle migration round-trip (VG-02)                 | Passed in isolated PGlite harness; production-host migration pending | Validate Drizzle migration CLI against live PostgreSQL host |
| Fastify module boundary enforcement (VG-05)          | Open                                                                 | Verify ESLint rule prevents import from services/api        |
| Worker job library selection (VG-06/07)              | Open                                                                 | Select library; stub interface for Phase 1 if needed        |
| Performance budget measurement (VG-04)               | Open                                                                 | Measure after first customer UI page exists                 |
| Self-service activation policy (B-03, Q-040)         | Open                                                                 | Needed before onboarding any real tenant                    |
| Reference workload and NFR targets (B-04, Q-060–064) | Open                                                                 | Needed before deployment ADR and staging sizing             |

---

## Part 4 — What is safe to begin in Phase 1

The following work can begin without resolving the open questions above:

| Work item                            | Safe to start?                  | Prerequisite                                            |
| ------------------------------------ | ------------------------------- | ------------------------------------------------------- |
| VG-01 Supabase RLS PoC               | 🟡 Harness passed               | Isolated PGlite harness passed; cloud project pending   |
| VG-02 Drizzle migration round-trip   | 🟡 Harness passed               | Isolated PGlite harness passed; production host pending |
| VG-05 ESLint boundary test           | ✅ Yes                          | Monorepo installed                                      |
| ADR drafting for tenancy model       | ✅ Yes                          | Owner input                                             |
| Drafting the revised PRD             | ✅ Yes (owner, not Antigravity) | Owner answers to Decision Pack                          |
| Staff-acceptance path domain logic   | ✅ Yes (stubs only)             | Schema must wait for B-01, B-02                         |
| KDS ticket retrieval domain logic    | ✅ Yes (stubs only)             | Same                                                    |
| Cross-tenant negative test skeletons | ✅ Yes                          | Implement against real DB                               |
| Pay-first (AwaitingPayment) path     | ❌ No                           | Requires B-07, KG-02 resolution                         |
| Tax calculation or document issuance | ❌ No                           | Requires B-01, CA confirmation                          |
| QR token management                  | ❌ No                           | Requires B-10, KG-03 resolution                         |
| Guest session finalization           | ❌ No                           | Requires B-06, privacy counsel                          |
| Database schema creation             | ❌ No                           | Requires B-01, B-02 at minimum                          |

---

## Part 5 — Recommended Phase 1 gate criteria

Phase 1 (Requirements and Architecture Gates) is complete when:

- [ ] PRD v1 is revised, approved, and committed to the repository.
- [ ] Tenancy ADR (ADR-0002) is approved, including the tenant isolation model.
- [ ] VG-01 (Supabase RLS PoC & pooler validation) fully passes: isolated PGlite harness passed; cloud pooler and region
      validation pending.
- [ ] VG-02 (Drizzle migration round-trip) fully passes: isolated PGlite harness passed; production host migration
      validation pending.
- [ ] VG-05 (Fastify module boundary enforcement) verified.
- [ ] B-01 blockers partially resolved: at minimum, the seller tax profile for the pilot is confirmed by CA.
- [ ] B-02 resolved: tenancy membership and cross-tenant control model approved.
- [ ] B-07 partially resolved: payment hold duration and `needs_manager_resolution` rule approved.
- [ ] KG-02 resolved: `clock_timestamp() >= GREATEST(expires_at, COALESCE(hold_until, expires_at))` invariant and
      payment/staff-acceptance gate separation confirmed.
- [ ] B-08 resolved: service-context/session/bill relationship model approved.
- [ ] Customer API design approved for at least the QR → order-submit path.
- [ ] A pilot venue or synthetic workload model is identified (Q-060).
- [ ] India privacy counsel engagement has begun (Q-013, Q-014).

---

_This report was produced as part of Phase 0 by Antigravity. It does not resolve any decision or approve any
implementation. All open questions remain open until the named owner records an explicit answer in
`docs/decisions/open-questions-register.md`._
