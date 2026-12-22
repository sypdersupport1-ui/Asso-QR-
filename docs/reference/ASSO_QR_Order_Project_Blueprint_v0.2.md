# ASSO QR Order — Project Blueprint

**Version:** 0.2  
**Date:** 15 October 2026  
**Status:** Working project summary for Phase 0. This is not an approved PRD, database schema, or permission to
implement business workflows.

## 1. Purpose

ASSO QR Order is a multi-business restaurant ordering and operations platform. It connects customer QR ordering, staff
POS, kitchen order handling, outlet administration, and platform administration through one backend and a shared set of
business rules.

The first target is restaurant service, supporting both dine-in table sessions and counter/takeaway. Cinema concessions
may be adapted later. Hotel management and hotel folio functionality are explicitly out of scope.

## 2. Product surfaces

### Web application

The web application will initially provide:

- **Customer QR ordering:** resolve a QR code to the right business, outlet, and service context; browse menus; receive
  server-calculated quotes; submit and track orders; cancel only where policy allows.
- **POS:** create staff orders, accept QR orders, record counter payments, handle approved corrections and support bill
  settlement.
- **Kitchen Display System (KDS):** show released kitchen tickets and track preparation, readiness, and handover.
- **Outlet administration:** configure menus, item availability, prices, QR contexts, service policies, staff access,
  payment methods and operational reports.
- **Platform administration:** provision tenants, review self-service registrations, activate/suspend tenants, and
  perform audited support actions.

Platform administration must have stronger protection, including mandatory MFA for platform operators. Prefer separate
customer, staff and platform hostnames while keeping the backend deployment simple initially. Separate hostnames do not
replace backend authorization.

### Future customer mobile app

The long-term plan is one shared ASSO customer app across businesses. The mobile app becomes the primary customer
experience, while a lightweight customer web ordering experience remains permanently available as a fallback.
Installed-app QR links should open the correct context when configured; otherwise the stable HTTPS link opens the web
fallback.

The mobile app is **not part of v1 implementation**. The backend and customer API must be independent of Next.js so that
adding the app does not require rewriting order, pricing, billing, payment, tenant or fulfillment logic.

## 3. Proposed technology direction

The following is the current direction, with conditional decisions explicitly remaining open:

| Layer                           | Current direction                                             | Status                                                                      |
| ------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Language                        | TypeScript for web, API and worker                            | Preferred                                                                   |
| Web framework                   | Next.js App Router with React                                 | Preferred, subject to measured performance and maintainability checks       |
| Backend                         | Node.js + Fastify, modular monolith                           | Preferred                                                                   |
| Database                        | PostgreSQL                                                    | Preferred database technology                                               |
| Managed database/auth           | Supabase is the preferred candidate                           | Not locked until region, pooling, RLS, backup/recovery and cost checks pass |
| Database access                 | Drizzle plus reviewed SQL migrations                          | Candidate pending a validation exercise                                     |
| API                             | REST/JSON, versioned contracts and OpenAPI                    | Preferred                                                                   |
| Background jobs                 | Separate worker process using a PostgreSQL-backed job library | Preferred direction; library not selected                                   |
| Live screen updates             | API-authorized polling and authoritative-state refetch first  | Preferred starting approach; measure before adding push/realtime            |
| Mobile framework                | Flutter or React Native                                       | Deferred until mobile phase                                                 |
| Hosting/domain/provider choices | Not selected                                                  | Open                                                                        |

Do not introduce Go, Redis, microservices, NestJS, GraphQL, or mandatory Supabase Realtime unless evidence shows a
concrete need.

## 4. Architecture boundaries

1. Next.js is a client of the backend, not the business engine.
2. No direct database access from Next.js.
3. No Next.js Server Actions or route handlers that mutate order, bill, payment, tenant or kitchen domain state.
4. Customer-facing routes use only the documented customer API. Staff and platform APIs have separate audience-specific
   OpenAPI documents but may remain in the same Fastify deployment.
5. Staff routes should be predominantly client-rendered. Customer rendering can use server rendering only when it
   improves the measured customer experience and still calls the same public customer API.
6. API authorization is authoritative. Database constraints and carefully designed tenant-scoped RLS, if used, are
   defense in depth.
7. Prices, tax calculations, discounts, availability decisions, order-state transitions, release gates, payment status,
   permissions and QR-context resolution are enforced by the backend.
8. Database transactions and constraints protect financial correctness and concurrent state changes.
9. Realtime messages, if introduced, are notifications to refetch state; they are never the sole source of truth.
10. A future customer mobile app uses the same customer API. Customer guest sessions must not depend on Next.js-only
    state.

### Frontend performance and safety checks

Before expanding the customer UI, define and measure a performance budget on a specified mid-range mobile profile. A
proposed starting target from architecture review was approximately 150 KB of initial JavaScript gzipped and LCP at or
below 2.5 seconds under a defined throttled test. These numbers are proposals, not approved requirements. If Next.js
fails the gate or imposes excessive complexity, reconsider the frontend choice before expanding further.

## 5. Business rules currently established

- v1 supports both dine-in table service and counter/takeaway.
- QR and POS orders share one backend order-intake and state-transition engine.
- Release gate and settlement timing are separate settings; automatic release is excluded from v1.
- Dine-in normally uses staff acceptance and payment at session end. Counter/takeaway supports payment-before-release or
  staff acceptance with payment-before-handover, according to the configured context policy. Exact policy validation
  rules remain documented in the decision register.
- A dine-in table session can contain multiple orders on one bill. Counter/takeaway uses one bill per order. A bill can
  have multiple payment records; splitting a bill by guest/item is out of v1 scope.
- Human-readable order numbers are separate from statutory tax-document numbers.
- Cash, externally processed card-terminal outcomes, and manually recorded UPI are intended counter payment records.
  UPI/card manual verification must rely on merchant-side evidence, not a customer screenshot.
- Online payment gateway integration remains disabled until a provider is chosen, integrated and verified.
- Refund records, payment voids, bill adjustments, write-offs and tax documents are distinct concepts.
- Staff/manager-sensitive actions require permission, reason and audit records according to the permission model.
- Order expiry must be enforced during the actual state transition using a consistent database-time check; a worker may
  perform cleanup/reporting but must not be the only expiry enforcement.
- Proposed candidate expiry windows are 10 minutes for staff acceptance and 15 minutes for pay-first QR orders. They
  remain pending validation. Partial-payment-during-hold handling is not yet approved.
- Orders and kitchen tickets must be safe under duplicate submissions, concurrent state changes, dropped connections and
  service restarts.

## 6. India, INR, tax and privacy

India is the confirmed launch market and INR the confirmed currency. Detailed tax, invoice and receipt requirements
remain **blocked pending Chartered Accountant confirmation**. Do not hard-code tax rates or assume a single seller tax
profile.

The requirements/design review must account for:

- Potential seller tax profiles and item-level tax classifications.
- Tax components and the approved rounding rule.
- Price-inclusive/exclusive policy, discount and adjustment treatment.
- Separate human-readable order numbers and statutory document numbering.
- Tax document issuance timing and correction/credit-note requirements.
- Document register and tax summary export needs.
- India privacy requirements, data minimization, retention and responsibilities between platform and business, with
  legal counsel review.

These are design topics, not permission for the agent to infer tax law. Keep relevant questions pending until the
CA/counsel answers are recorded.

## 7. Tenant onboarding and identity

Both manual provisioning and self-service registration are required in v1. The current proposed safe default is for
self-service signups to begin in a sandbox/pending state, with manual approval before live public QR ordering. This
lifecycle and activation policy still needs final approval.

Customer ordering is anonymous in v1 unless a later decision changes it. Proposed guest sessions are backend-issued,
opaque bearer credentials independent of Next.js, scoped to a resolved business/outlet/service context. Orders have
separate, narrowly scoped tracking credentials. Customer account creation, guest-order claiming implementation, SMS/OTP
and push notification delivery are deferred.

Staff identities, customer guest sessions, and platform-operator identities/permissions must have distinct audiences and
access rules. Tenant membership and outlet scope must be checked by the API. Cross-tenant tests are required from the
first vertical slice.

## 8. Order, bill, kitchen and payment integrity

- Order lifecycle, kitchen-ticket lifecycle, table-session lifecycle, bill closure and derived payment status are
  separate concepts.
- Derived payment status is calculated from adjusted bill total (T) and net valid payments (N); do not store it as an
  independent workflow state. The exact calculation/credit-correction rules in the canonical decision register must be
  preserved and tested.
- Bill closure is an explicit, guarded command. A session bill closes only when the session-close rules are satisfied; a
  per-order bill follows its approved closure conditions.
- The domain model must preserve the approved relationships from the decision register, including optional bill
  association for pending session-based orders where specified.
- Availability is checked before payment is accepted/held or at staff acceptance as appropriate. A successful
  pre-payment check is binding for release; a later sold-out condition uses the approved cancellation/refund route
  rather than silently collecting money then blocking release.
- Pending orders, session closure, payment holds, refunds, payment voids, late-payment receipts, replacements,
  tax-document issuance, and order expiry need explicit race-condition tests.
- Every exception must link to the affected business record(s), be resolved at most once, and be auditable.
- Kitchen readiness/handover should be tracked at ticket granularity where required; an order's overall completion
  should be derived from its non-cancelled tickets/lines under the approved model.
- Menu publication must ensure items have valid kitchen routing before an order can be released.

## 9. Operations and reports

Current proposed v1 operational controls include:

- Pause-ordering switch.
- Limit on pending unreleased orders per service context; three is a proposed candidate, not approved.
- Staff acceptance inbox with table/context and session summary.
- Daily payment-by-method and staff summary.
- Exception report for manager actions and unresolved external-money receipts.
- Tenant-scoped document register and tax summary export, subject to CA-confirmed requirements.
- Manual sold-out availability control; full inventory is deferred.
- No offline order placement or offline POS in v1.
- Printer integration, advanced multi-station UI and detailed cash-drawer reconciliation are deferred unless a pilot
  venue establishes a need.

## 10. Delivery phases

### Phase 0 — Foundation only

Prepare repository/document structure, agent rules, development tooling, lint/format/type-check/test setup, environment
templates, CI foundation, observability baseline proposal, decision register and readiness report. Do not create
business schema or implement domain workflows.

### Phase 1 — Requirements and architecture gates

Close product blockers; approve the PRD and required ADRs; validate Supabase tenant isolation and connection pooling,
Drizzle migrations, API-host compatibility, Fastify module-boundary linting, worker/job library behavior, and the
customer-route performance budget. CA and privacy-counsel reviews should run in parallel. Identify a pilot venue.

### Phase 2 — One vertical slice using the approved domain model

Build a complete end-to-end order path without inventing a simplified schema. Include automated tests for duplicate
submissions, concurrent order transitions, payment correctness and cross-tenant access from the first slice.

### Phase 3 — Operational completion and hardening

Complete the approved restaurant workflow and test failure recovery, access control, financial corrections,
observability, backups and load assumptions.

### Phase 4 — Pilot and expansion

Pilot at a real restaurant, replace workload assumptions with measurements, then plan cinema-concession adaptation and
the future mobile app.

## 11. Phase 0 guardrails for Antigravity

For Phase 0, Antigravity may prepare documentation and safe development-foundation files only. It must not:

- Create database schemas or migrations.
- Implement authentication, ordering, billing, payments, tenant authorization, kitchen business logic or tax logic.
- Provision production infrastructure or external services.
- add real secrets or credentials.
- Automatically revise the PRD or mark a provisional item approved.
- Choose a vendor/library where a documented validation gate remains open.

When requirements conflict or remain ambiguous, record the question, its impact and the recommended owner; do not invent
a rule. Keep changes small, explain them, and stop for review at the Phase 0 readiness report.

## 12. Source documents and authority

Reference documents currently in `docs/reference/`:

- `ASSO_QR_Order_Decision_Register_and_State_Diagrams_v0.7.md`
- `ASSO_QR_Order_Consolidated_Decision_Pack_v0.2.md`
- `ASSO_QR_Order_PRD_v1_Draft.md`

They are useful reference material but are not all approved implementation specifications. The PRD v1 draft predates
several later design decisions. The decision register and decision pack also contain provisional items and must not be
interpreted as automatically approved.

For Phase 0, preserve these originals. Create a canonical status/open-question register and propose a repository
structure, but do not resolve outstanding business decisions silently. Once a revised PRD and ADRs are explicitly
approved, they become the implementation source of truth.
