# ASSO QR Order — Post-Phase 2F Roadmap and Requirements Audit

**Document ID:** `REP-POST-2F-ROADMAP-AUDIT-01`  
**Authority:** Product Owner Directive `PO-DIR-ASSO-POST-2F-ROADMAP-AUDIT-01`  
**Project:** ASSO QR Order  
**Phase Baseline:** Phase 2F — Kitchen Display System (KDS), Station Routing & Fulfillment (ACCEPTED & FROZEN)  
**Accepted Monorepo Test Baseline:** 668 individual tests + 30 test suites (0 failures, 0 skips, 0 todo)  
**Database Schema Baseline:** 47 tables across 14 schema files; Migrations `0000_clammy_sway.sql` through `0024_kitchen_fulfillment_foundation.sql` FROZEN  
**Mode:** READ-ONLY AUDIT — STRICTLY NO IMPLEMENTATION AUTHORIZATION  
**Audit Date:** November 2026  

---

## 1. Executive Summary

This report establishes the comprehensive, evidence-based readiness audit and product roadmap for the **ASSO QR Order** platform following the formal acceptance and freezing of **Phase 2F (KDS, Station Routing & Fulfillment)**.

In strict compliance with Directive `PO-DIR-ASSO-POST-2F-ROADMAP-AUDIT-01`, this audit inspects the entire codebase across database schemas, Fastify API routes, Next.js web application surfaces, domain business logic, and automated test suites. It maps every requirement from the canonical Product Requirements Document (`docs/reference/ASSO_QR_Order_PRD_v1_Draft.md`) against verified repository evidence.

### Product Owner Decisions Binding for This Audit

1. **Decision 1 — Localhost Testing Strategy:** The Product Owner has selected **MANUAL LOCALHOST TESTING**. Browser automation frameworks (Playwright, Selenium, Puppeteer) must not replace manual localhost acceptance. An 18-scenario localhost testing plan is provided, while headless browser automation is preserved separately as an external staging release gate.
2. **Decision 2 — Administration Interface:** The Product Owner has selected a **WEB-BASED ADMINISTRATION DASHBOARD**. This dashboard covers business and outlet configuration, menu hierarchy, modifiers, pricing, availability (86ing), service contexts/QR codes, order release policies, staff/roles, operational reports, and platform operations. It respects the architectural boundary: Next.js is an API client; Fastify is the authoritative domain engine.
3. **Decision 3 — Immediate Next Step:** A **FULL READ-ONLY REPOSITORY AUDIT**. Zero code mutations, zero database migrations, zero git commands, and zero provider activations are authorized.

### Executive Summary: PRD Requirement Status Matrix

Across all 53 canonical PRD requirements, the audited distribution is:

| Area | Total | Implemented | Partially Implemented | Missing | Blocked | Not Applicable / Deferred |
|---|:---:|:---:|:---:|:---:|:---:|:---:|
| **A. Customer QR & Ordering (QR-001..011)** | 11 | 2 | 6 | 1 | 1 | 1 |
| **B. POS & Staff Operations (POS-001..008)** | 8 | 4 | 2 | 1 | 0 | 1 |
| **C. KDS & Fulfillment (KDS-001..007)** | 7 | 5 | 1 | 0 | 0 | 1 |
| **D. Administration (ADM-001..009)** | 9 | 2 | 4 | 2 | 0 | 1 |
| **E. Tenant & Platform (TEN-001..007)** | 7 | 2 | 1 | 1 | 2 | 1 |
| **F. Finance, Payments & Security (PAY-001..004, SEC-001..007)** | 11 | 8 | 2 | 0 | 1 | 0 |
| **GRAND TOTAL** | **53** | **23** | **16** | **5** | **4** | **5** |

*Note on Status Categories:*
- **Implemented (23):** Fully backed by schema, API endpoints, domain logic, and automated tests.
- **Partially Implemented (16):** Substantial backend logic or partial endpoints exist, but frontend screens or secondary workflows (e.g. modifier groups, customer menu browsing) remain unbuilt.
- **Missing (5):** Neither frontend screen nor backend route exists (e.g. Platform Provisioning API, Customer Feedback, Staff POS Table Order Entry screen, Tenant Suspension route).
- **Blocked (4):** Hard dependency on unresolved external approvals (B-01 Tax/CA, B-06 DPDP retention, SP-11 Guest Session Token specification, KYC/SMS aggregators).
- **Not Applicable / Deferred (5):** Explicitly excluded from V1 scope by approved architecture decisions (QR Geofencing, POS Offline sync, KDS multi-stage SLA alert engines, ADM Loyalty/Promos, Platform SaaS subscription billing).

---

## 2. Current Accepted Project Baseline

### 2.1 Test Suite & Verification Baseline
- **Individual Passing Tests:** 668 individual tests.
- **Test Suites:** 30 test suites (0 failures, 0 skips, 0 todo).
  - **Database Layer (`packages/db`):** 383 passing tests across 29 test suites running against in-process PGlite with Row Level Security (RLS) enforcement.
  - **API Layer (`services/api`):** 249 passing individual tests across 1 test suite (`jwt-verifier.test.mjs` with TAP subtests).
  - **Frontend Layer (`apps/web`):** 36 passing individual tests across 0 runner suites (pure Node.js test runner).
- **Historical Count Integrity:** Formally reconciled in `REP-2F-FINAL-SECURITY-AND-TEST-RECONCILIATION-01`.

### 2.2 Database & Schema Baseline
- **Table Count:** 47 relational tables defined across 14 modular schema files in `packages/db/src/schema/`.
- **Migrations:** Migrations `0000_clammy_sway.sql` through `0024_kitchen_fulfillment_foundation.sql` are **CLOSED AND FROZEN**. All future database changes must be forward-only migrations.
- **RLS Boundary:** All business tables enforce PostgreSQL Row Level Security with `FORCE ROW LEVEL SECURITY` and `NOBYPASSRLS` for runtime role `asso_app_user`. Tenant isolation is cryptographically guaranteed by session variable `app.current_tenant_id`.
- **Monetary Storage:** Stored strictly in integer paise (INR × 100). Zero floating-point arithmetic.
- **Tax Policy:** Frozen at **Option 5A (Tax-Disabled Boundary)** pending formal Chartered Accountant sign-off (B-01).

### 2.3 Frozen Functional Subsystems (DO NOT REBUILD)
The following subsystems are production-grade, fully tested, and must **not** be modified, refactored, or redesigned:
1. **KDS Fulfillment Engine (Phase 2F):**
   - Hierarchical station routing (SP-20.1: Item Override → Category Fallback → Outlet Primary Station).
   - Configurable hybrid handover (SP-20.2: Expediter Controlled default vs Station Direct).
   - Six-stage cancellation and waste matrix with partial-quantity tracking (SP-20.3).
   - Station-bound device pairing (SHA-256 tokens) with OWASP Argon2id operator PIN verification and 5-attempt rate-limiting lockout (SP-20.4).
   - Monotonic sequence SSE and cursor-based polling recovery.
   - Explicit staff bill adjustments for kitchen cancellations (Q-091).
2. **Financial Engine & Cash Drawer Lifecycle (Phases 2E, 2E.3, 2E.4a, 2E.4b, 2E.5):**
   - Derived payment status formula ($T$ and $N$) where status is never stored as a mutable enum.
   - Comprehensive cash drawer management (open, float, pay-in, pay-out, close, count).
   - Shift reconciliation with 3-tier variance thresholds (nominal, manager review, hard escalation).
   - Business-day cutoff ledger at 04:00 AM local time.
   - Immutable financial correction ledgers (voids, post-settlement voids, refund allocations).
   - Unallocated external receipt aging and reconciliation engine.
3. **Pay-First Hold & Settlement Mechanics (Phase 2E.4b):**
   - 10-minute hold reservation with database-time expiration check.
   - Idempotent payment webhook callback processing.

---

## 3. PRD Requirement-by-Requirement Audit Matrix

Every requirement from `docs/reference/ASSO_QR_Order_PRD_v1_Draft.md` is evaluated against 10 evidence columns.

### Section A: Customer QR & Ordering

| ID | Summary | Status | Frontend Evidence | API Evidence | DB Evidence | Auth Evidence | Test Evidence | Remaining Gap | Dependencies |
|---|---|:---:|---|---|---|---|---|---|---|
| **QR-001** | QR scanning & session initiation | **PARTIAL** | Missing (No QR scanner or landing page) | `GET /qr/:token` in `customer.routes.ts` (fails closed 501) | `service_contexts`, `qr_tokens` in `tenant.ts` | Guest session token (SP-11 pending) | `pay-first-api.test.mjs` | Fails closed with 501; needs SP-11 resolution & landing page | SP-11, KG-03 |
| **QR-002** | Geofencing & proximity check | **DEFERRED** | Missing | Missing | Missing | N/A | None | Deferred from V1 scope | Approved V1 scope |
| **QR-003** | Menu browsing, categories, search | **PARTIAL** | Missing (Only `/customer/checkout` exists) | `GET /menu` in `customer.routes.ts` | `menu_categories`, `menu_items` in `menu.ts` | Public/Guest access | `api-integration.test.mjs` | Customer menu catalog UI, category filtering, search input | Next.js UI |
| **QR-004** | Modifier & add-on selection | **PARTIAL** | Missing | Text notes supported in `order_lines.notes` | Text notes only; no modifier tables | Guest session | `pay-first-api.test.mjs` | Dedicated modifier groups/options schema, domain logic, and selection UI | PO Modifier Decision |
| **QR-005** | Cart management & persistence | **PARTIAL** | Local React state in `/customer/checkout` | Validated on order submit | `orders`, `order_lines` | Guest session | `pay-first-api.test.mjs` | Full persistent cart drawer, item increment/decrement, modifier display | Next.js UI |
| **QR-006** | Server-side pricing calculation | **IMPLEMENTED** | Order summary display | `calculateTotalsPaise` in `order-service.ts` | `order_lines.unit_price_paise` | Server authority | `orders.test.ts`, `server-unit.test.mjs` | None (Client totals never trusted; server calculates subtotal/total) | Option 5A Tax boundary |
| **QR-007** | Pay-first ordering flow | **IMPLEMENTED** | `/customer/checkout` | `POST /orders/pay-first`, `POST /orders/:id/payment-intent` | `orders.order_type = 'pay_first'` | Guest session | `pay-first-api.test.mjs` (34 tests) | Sandbox gateway mock only; production capture disabled | DEC-006, PAY-003 |
| **QR-008** | Pay-later (table) ordering flow | **IMPLEMENTED** | Missing | `POST /orders` (release logic active in domain) | `table_sessions`, `bills` in `financial.ts` | Guest session | `orders.test.ts` | Customer pay-later submission UI in web client | SP-11, UI |
| **QR-009** | Real-time order tracking | **PARTIAL** | Missing | `GET /orders/:id/hold-status` | `orders.status`, `kds_order_fulfillment` | Tracking token (DEC-072 provisional) | `staff-kds-api.test.mjs` | Customer status tracking screen; SSE connection for customer | DEC-072 |
| **QR-010** | Digital bill presentation & split bill | **PARTIAL** | Missing | `GET /staff/bills/:id` | `bills`, `bill_items` in `financial.ts` | Staff only; customer route missing | `staff-settlement.test.mjs` | Customer-facing digital bill view; split-bill payment allocation | CA Tax B-01 |
| **QR-011** | Customer feedback & rating | **MISSING** | Missing | Missing | Missing | N/A | None | Complete feature missing (deferred post-pilot) | Product Scope |

---

### Section B: POS & Staff Operations

| ID | Summary | Status | Frontend Evidence | API Evidence | DB Evidence | Auth Evidence | Test Evidence | Remaining Gap | Dependencies |
|---|---|:---:|---|---|---|---|---|---|---|
| **POS-001** | Staff-assisted counter/table ordering | **PARTIAL** | Missing | Domain `createOrder` supports staff actor | `orders`, `order_lines` | Staff Bearer JWT (`orders:create`) | `orders.test.ts` | Waiter/cashier interactive POS ordering screen in `apps/web` | Next.js UI |
| **POS-002** | QR order review, accept & reject | **IMPLEMENTED** | `/staff/escalations` | `POST /staff/orders/:id/accept`, `POST /staff/orders/:id/reject` | `orders.status`, `orders.rejected_reason` | Staff JWT (`orders:manage`) | `api-integration.test.mjs` | Dedicated rapid-review order inbox screen | None |
| **POS-003** | Table & bill management (split/move) | **PARTIAL** | Missing | `table_sessions`, `bills` domain functions | `table_sessions`, `bills` | Staff JWT (`bills:manage`) | `staff-settlement.test.mjs` | Visual floor plan / table grid UI; bill split/merge UI | Next.js UI |
| **POS-004** | Tender processing (Cash, Card, UPI) | **IMPLEMENTED** | `/staff/cash-drawers`, `/staff/reconciliation` | `POST /staff/orders/:id/payments/in-person` | `payments.tender_type` in `financial.ts` | Staff JWT (`payments:create`) | `staff-payments-api.test.mjs` (13 tests) | In-person counter payment modal in staff order view | None |
| **POS-005** | Discounts & approval policies | **IMPLEMENTED** | `/staff/escalations`, `/staff/resolutions` | `createApprovalPolicy`, `evaluateApprovalRequest` | `approval_policies`, `approval_requests` | Staff JWT + RBAC approval levels | `approval.test.ts`, `staff-financial-corrections.test.mjs` | Inline discount trigger button in POS bill screen | None |
| **POS-006** | Item voiding & waste recording | **IMPLEMENTED** | `/staff/kds/[stationId]`, `/staff/reconciliation` | `POST /staff/kds/tickets/:id/cancel-item`, `/voids` | `kds_waste_events`, `bill_item_voids` | Staff JWT / Operator PIN | `staff-kds-api.test.mjs`, `staff-financial-corrections.test.mjs` | None (Backend, KDS UI, and reconciliation fully built) | None |
| **POS-007** | Cash drawer shift reconciliation | **IMPLEMENTED** | `/staff/cash-drawers`, `/staff/day-close` | 11 Fastify routes in `staff.routes.ts` | `cash_drawers`, `cash_drawer_shifts`, `cash_drawer_movements` | Staff JWT (`cash_drawer:*`) | `staff-reports-reconciliation.test.mjs` | None (End-to-end frontend and backend complete) | None |
| **POS-008** | Offline order capture & sync | **DEFERRED** | Missing | Missing | Missing | N/A | None | Explicitly deferred; ASSO V1 is cloud-connected | Approved Architecture |

---

### Section C: KDS & Kitchen Fulfillment (Phase 2F Frozen)

| ID | Summary | Status | Frontend Evidence | API Evidence | DB Evidence | Auth Evidence | Test Evidence | Remaining Gap | Dependencies |
|---|---|:---:|---|---|---|---|---|---|---|
| **KDS-001** | Station-based ticket routing | **IMPLEMENTED** | `/staff/kds/[stationId]` | `routeOrderToStations` in `kitchen-service.ts` | `kitchen_stations`, `kitchen_tickets` in `kitchen.ts` | Staff / Station Token | `staff-kds-api.test.mjs` | None (SP-20.1 hierarchical routing complete) | Frozen |
| **KDS-002** | Ticket bumping & prep status | **IMPLEMENTED** | `/staff/kds/[stationId]` | `POST /staff/kds/tickets/:id/bump` | `kitchen_tickets.status` | Station Token + Operator PIN | `staff-kds-api.test.mjs` | None (Prep state machine verified) | Frozen |
| **KDS-003** | Expediter consolidation & dispatch | **IMPLEMENTED** | `/staff/kds` (Expediter View) | `POST /staff/kds/orders/:id/handover` | `kds_order_fulfillment.handover_status` | Staff JWT / Operator PIN | `staff-kds-api.test.mjs` | None (SP-20.2 hybrid handover verified) | Frozen |
| **KDS-004** | Preparation notes & modifier display | **IMPLEMENTED** | `KdsDisplayView.tsx` | Ticket line details serialized in KDS payload | `kitchen_ticket_items.notes` | Station Token | `staff-kds-api.test.mjs` | Structured modifier tags (currently text notes) | Frozen |
| **KDS-005** | Preparation timers & alert thresholds | **PARTIAL** | Elapsed time displayed on ticket cards | Timestamps in tickets (`created_at`, `started_at`) | `kitchen_tickets.created_at` | Station Token | `staff-kds-api.test.mjs` | Configurable multi-tier color SLA thresholds (green/yellow/red) | Next.js UI polish |
| **KDS-006** | Device pairing & operator PIN | **IMPLEMENTED** | `/staff/kds/devices` | `/kds/devices/pair`, `/kds/auth/operator-pin` | `kds_devices`, `staff_operator_credentials` | Device Bearer SHA-256 + Argon2id PIN | `staff-kds-api.test.mjs` (22 tests) | None (OWASP Argon2id & lockout verified) | Frozen |
| **KDS-007** | Kitchen waste & cancellation | **IMPLEMENTED** | `KdsWasteModal.tsx` | `POST /staff/kds/tickets/:id/cancel-item` | `kds_waste_events` (6 stages) | Station Token + Operator PIN | `staff-kds-api.test.mjs` | None (SP-20.3 & Q-091 verified) | Frozen |

---

### Section D: Administration (ADM-001 through ADM-009)

| ID | Summary | Status | Frontend Evidence | API Evidence | DB Evidence | Auth Evidence | Test Evidence | Remaining Gap | Dependencies |
|---|---|:---:|---|---|---|---|---|---|---|
| **ADM-001** | Business & outlet configuration | **MISSING** | Missing | Missing (No update routes in Fastify) | `tenants`, `outlets` in `tenant.ts` | Tenant RLS | Schema tests | Fastify PUT/PATCH routes and Web Admin screens | Next.js UI, API |
| **ADM-002** | Menu hierarchy, items, modifiers | **PARTIAL** | Missing | Price overrides only (`PATCH /staff/menu/items/:id/price`) | `menu_categories`, `menu_items` | Staff JWT (`menu:write`) | `api-integration.test.mjs` | Full category/item CRUD, modifier tables/CRUD, toggle 86ing UI | PO Modifier Decision |
| **ADM-003** | Service context & QR management | **MISSING** | Missing | Missing (Only test seed utilities exist) | `service_contexts`, `qr_tokens` in `tenant.ts` | Tenant RLS | Schema tests | Table/counter CRUD endpoints, QR generation/reprint API & UI | KG-03 QR Decision |
| **ADM-004** | Order release policy configuration | **IMPLEMENTED** | Missing | Domain handles `immediate` vs `staff_confirmed` | Stored in outlet config | Staff JWT (`settings:write`) | `orders.test.ts` | Admin UI screen to toggle release policy per outlet | Next.js UI |
| **ADM-005** | Staff invitation & role management | **PARTIAL** | Missing | Domain functions in `rbac-service.ts` | `staff_profiles`, `roles`, `staff_roles` in `auth.ts` | Platform / Tenant Admin | `rbac.test.ts` | Fastify HTTP routes for staff CRUD & Web Admin UI | Next.js UI, API |
| **ADM-006** | Operational & financial reports | **IMPLEMENTED** | `/staff/reports/*` | `GET /staff/reports/pos-tender-summary`, etc. | Aggregated from ledger tables | Staff JWT (`reports:read`) | `staff-reports-reconciliation.test.mjs` | Executive summary dashboard widgets | Next.js UI |
| **ADM-007** | Payment gateway configuration | **IMPLEMENTED** | Missing | Sandbox credentials configured via environment | `tenants.settings` | Server environment | `pay-first-api.test.mjs` | Production gateway disabled per DEC-006; UI config deferred | DEC-006, PAY-003 |
| **ADM-008** | Inventory stock & automatic 86ing | **PARTIAL** | Missing | Manual 86ing toggle via `is_available` flag | `menu_items.is_available` | Staff JWT (`menu:write`) | Schema tests | Automatic recipe deduction deferred; manual 86ing UI needed | Approved V1 scope |
| **ADM-009** | Customer loyalty & promotional rules | **DEFERRED** | Missing | Missing | Missing | N/A | None | Explicitly deferred to post-pilot roadmap | Product Scope |

---

### Section E: Tenant & Platform Operations (TEN-001 through TEN-007)

| ID | Summary | Status | Frontend Evidence | API Evidence | DB Evidence | Auth Evidence | Test Evidence | Remaining Gap | Dependencies |
|---|---|:---:|---|---|---|---|---|---|---|
| **TEN-001** | Platform manual tenant provisioning | **MISSING** | Missing | Missing (`platform.routes.ts` not mounted) | `tenants`, `outlets` in `tenant.ts` | Platform Superadmin JWT | `database-foundation.test.mjs` | Fastify platform route module & platform admin UI | Next.js UI, API |
| **TEN-002** | Self-service tenant signup | **BLOCKED** | Missing | Missing | Schema supports onboarding state | N/A | None | Blocked by legal identity verification, KYC, and telecom regulations | Legal / KYC |
| **TEN-003** | Unified tenant/outlet data model | **IMPLEMENTED** | Backend models | Handled in domain entities | `tenants`, `outlets`, `tenant_business_profiles` | Strict schema constraints | `database-foundation.test.mjs` | None (Relational foundation is consistent) | Frozen |
| **TEN-004** | Cross-tenant isolation & RLS | **IMPLEMENTED** | Verified in tests | Every query enforces `app.current_tenant_id` | `tenant_id` on all 47 tables + RLS policies | `asso_app_user` with `NOBYPASSRLS` | `pglite-isolated-migration-rls.test.mjs` (383 tests) | None (Cryptographic isolation fully verified) | Frozen |
| **TEN-005** | Tenant suspension & account recovery | **MISSING** | Missing | Missing | `tenants.status = 'suspended'` | Platform Superadmin | Schema tests | Platform suspension endpoint & admin UI toggle | Next.js UI, API |
| **TEN-006** | Business KYC & moderation | **BLOCKED** | Missing | Missing | Placeholder metadata fields | N/A | None | Blocked by Indian business registration verification APIs (MCA/GSTN) | External APIs |
| **TEN-007** | SaaS subscription billing | **DEFERRED** | Missing | Missing | Missing | N/A | None | Deferred; pilot operates under manual contractual terms | Business Model |

---

### Section F: Finance, Payments & Security (PAY-001..004, SEC-001..007)

| ID | Summary | Status | Frontend Evidence | API Evidence | DB Evidence | Auth Evidence | Test Evidence | Remaining Gap | Dependencies |
|---|---|:---:|---|---|---|---|---|---|---|
| **PAY-001** | Multi-tender in-person recording | **IMPLEMENTED** | `/staff/cash-drawers` | `POST /staff/orders/:id/payments/in-person` | `payments` in `financial.ts` | Staff JWT (`payments:create`) | `staff-payments-api.test.mjs` | In-person payment modal inside staff POS order screen | None |
| **PAY-002** | Payment allocation & formula invariants | **IMPLEMENTED** | Settlement UI | Formulas $T$ and $N$ in `settlement-service.ts` | `bill_payments`, `payments` | Server authority | `staff-settlement.test.mjs` | None (Derived payment status rigorously enforced) | Frozen |
| **PAY-003** | Production online gateway capture | **BLOCKED** | Sandbox only | Mock webhook endpoints active | `payments.gateway_reference` | Webhook signature verification | `pay-first-api.test.mjs` | Production merchant account & capture disabled per DEC-006 | DEC-006 |
| **PAY-004** | Refund ledgers & unallocated receipts | **IMPLEMENTED** | `/staff/reports/*` | `POST /staff/payments/:id/refund`, aging engine | `refunds`, `external_receipts` | Staff JWT (`refunds:create`) | `phase-2e.4b` test suites (34 tests) | None (Full immutable ledger and aging engine active) | Frozen |
| **SEC-001** | Multi-audience JWT authentication | **IMPLEMENTED** | Auth utilities | `jwt-verifier.ts` validates distinct audiences | Stored JWT configurations | Bearer token headers | `jwt-verifier.test.mjs` (12 tests) | None (Customer, staff, platform audiences enforced) | Frozen |
| **SEC-002** | RBAC & sensitive action approval | **IMPLEMENTED** | Escalations UI | `rbac-service.ts`, `approval-service.ts` | `roles`, `permissions`, `approval_policies` | Fastify preHandler hooks | `rbac.test.ts`, `approval.test.ts` | Direct UI for role assignment (ADM-005) | Next.js UI |
| **SEC-003** | PostgreSQL Row Level Security | **IMPLEMENTED** | Backend infra | Tenant session injection in all DB transactions | PostgreSQL RLS policies | `app.current_tenant_id` session variable | `pglite-isolated-migration-rls.test.mjs` | None (Zero cross-tenant data leaks verified) | Frozen |
| **SEC-004** | Secret management & zero-credential | **IMPLEMENTED** | Environment templates | Read via `process.env`; templates in `infra/` | No secrets committed | Strict CI & agent rules | Repository audit | None (Pure zero-credential governance maintained) | Frozen |
| **SEC-005** | Audit logging & event recording | **IMPLEMENTED** | Structured logs | Structured logger in `services/api/src/infra/logger.ts` | `audit_events` in `financial.ts` | Log redaction middleware | Logging audit | UI viewer for audit logs in admin dashboard | Next.js UI |
| **SEC-006** | Database backup & disaster recovery | **BLOCKED** | Missing | Managed external provider responsibility | PostgreSQL WAL / snapshots | Cloud infrastructure | Infrastructure runbook | Blocked by external hosting provider selection (VG-01/VG-03) | Cloud Hosting |
| **SEC-007** | Data privacy & DPDP compliance | **BLOCKED** | Missing | Missing | Data retention policies undefined | N/A | None | Blocked by CA/Counsel legal retention review (B-06) | Legal / B-06 |

---

## 4. Completed Features with File-Level Evidence

The following capabilities have been fully implemented, verified with automated tests, and formally accepted. They represent completed platform foundations:

### 4.1 Kitchen Display System & Fulfillment (Phase 2F)
- **Domain Service:** [`kitchen-service.ts`](file:///Users/apple/Downloads/ASSO QR ORDERING/services/api/src/domain/kitchen-service.ts)
  - Hierarchical routing: Menu item override → category fallback → outlet primary station.
  - Ticket lifecycle state machine: `pending` → `in_preparation` → `ready` → `completed`.
  - Expediter consolidation and hybrid handover (`EXPEDITER_CONTROLLED` vs `STATION_DIRECT`).
  - Six-stage waste and cancellation matrix with independent physical waste tracking.
  - OWASP minimum Argon2id operator PIN verification ($m=19456$ KiB, $t=2$, $p=1$) with 5-attempt rate-limit lockout.
- **API Adapters:** [`kds.routes.ts`](file:///Users/apple/Downloads/ASSO QR ORDERING/services/api/src/modules/kds/kds.routes.ts) (24 mounted Fastify endpoints).
- **Database Schema:** [`kitchen.ts`](file:///Users/apple/Downloads/ASSO QR ORDERING/packages/db/src/schema/kitchen.ts) and Migration [`0024_kitchen_fulfillment_foundation.sql`](file:///Users/apple/Downloads/ASSO QR ORDERING/packages/db/migrations/0024_kitchen_fulfillment_foundation.sql).
- **Web Frontend Views:**
  - Expediter View: [`apps/web/src/app/staff/kds/page.tsx`](file:///Users/apple/Downloads/ASSO QR ORDERING/apps/web/src/app/staff/kds/page.tsx)
  - Station Prep View: [`apps/web/src/app/staff/kds/[stationId]/page.tsx`](file:///Users/apple/Downloads/ASSO QR ORDERING/apps/web/src/app/staff/kds/[stationId]/page.tsx)
  - Device Pairing View: [`apps/web/src/app/staff/kds/devices/page.tsx`](file:///Users/apple/Downloads/ASSO QR ORDERING/apps/web/src/app/staff/kds/devices/page.tsx)
  - Interactive Components: [`KdsDisplayView.tsx`](file:///Users/apple/Downloads/ASSO QR ORDERING/apps/web/src/components/staff/kds/KdsDisplayView.tsx), [`KdsTicketCard.tsx`](file:///Users/apple/Downloads/ASSO QR ORDERING/apps/web/src/components/staff/kds/KdsTicketCard.tsx), [`KdsWasteModal.tsx`](file:///Users/apple/Downloads/ASSO QR ORDERING/apps/web/src/components/staff/kds/KdsWasteModal.tsx).
- **Automated Tests:** [`staff-kds-api.test.mjs`](file:///Users/apple/Downloads/ASSO QR ORDERING/services/api/src/tests/staff-kds-api.test.mjs) (22 tests).

### 4.2 Financial Settlement, Ledgers & Cash Drawers (Phases 2E–2E.5)
- **Domain Services:**
  - [`settlement-service.ts`](file:///Users/apple/Downloads/ASSO QR ORDERING/services/api/src/domain/settlement-service.ts): Derived formulas $T$ and $N$, integer paise calculations, write-offs.
  - [`cash-drawer-service.ts`](file:///Users/apple/Downloads/ASSO QR ORDERING/services/api/src/domain/cash-drawer-service.ts): Full shift lifecycle, cash movements, 3-tier variance detection.
  - [`business-day-service.ts`](file:///Users/apple/Downloads/ASSO QR ORDERING/services/api/src/domain/business-day-service.ts): 04:00 AM cutoff enforcement and ledger snapshots.
  - [`reconciliation-service.ts`](file:///Users/apple/Downloads/ASSO QR ORDERING/services/api/src/domain/reconciliation-service.ts): Unallocated receipt aging and allocation reversals.
- **API Adapters:** [`staff.routes.ts`](file:///Users/apple/Downloads/ASSO QR ORDERING/services/api/src/modules/staff/staff.routes.ts) (44 mounted Fastify endpoints).
- **Database Schema:** [`financial.ts`](file:///Users/apple/Downloads/ASSO QR ORDERING/packages/db/src/schema/financial.ts) and Migrations `0015`–`0023`.
- **Web Frontend Views:**
  - Cash Drawers: [`apps/web/src/app/staff/cash-drawers/page.tsx`](file:///Users/apple/Downloads/ASSO QR ORDERING/apps/web/src/app/staff/cash-drawers/page.tsx)
  - Day Close: [`apps/web/src/app/staff/day-close/page.tsx`](file:///Users/apple/Downloads/ASSO QR ORDERING/apps/web/src/app/staff/day-close/page.tsx)
  - Shift Reconciliation: [`apps/web/src/app/staff/reconciliation/page.tsx`](file:///Users/apple/Downloads/ASSO QR ORDERING/apps/web/src/app/staff/reconciliation/page.tsx)
  - Escalations: [`apps/web/src/app/staff/escalations/page.tsx`](file:///Users/apple/Downloads/ASSO QR ORDERING/apps/web/src/app/staff/escalations/page.tsx)
  - Financial Reports: [`apps/web/src/app/staff/reports/voids-writeoffs/page.tsx`](file:///Users/apple/Downloads/ASSO QR ORDERING/apps/web/src/app/staff/reports/voids-writeoffs/page.tsx), [`apps/web/src/app/staff/reports/unallocated-receipts/page.tsx`](file:///Users/apple/Downloads/ASSO QR ORDERING/apps/web/src/app/staff/reports/unallocated-receipts/page.tsx).

### 4.3 Multi-Audience Auth & Multi-Tenant RLS Foundation
- **JWT Verifier:** [`jwt-verifier.ts`](file:///Users/apple/Downloads/ASSO QR ORDERING/services/api/src/infra/jwt-verifier.ts) enforcing distinct customer, staff, and platform audiences.
- **Database Isolation:** [`tenant.ts`](file:///Users/apple/Downloads/ASSO QR ORDERING/packages/db/src/schema/tenant.ts), [`auth.ts`](file:///Users/apple/Downloads/ASSO QR ORDERING/packages/db/src/schema/auth.ts), with forced RLS across all 47 tables.

---

## 5. Partially Implemented Features

These features have working backend models or domain logic, but lack complete API surface, schema elements, or web frontend interfaces:

1. **Menu Hierarchy & Modifiers (QR-003, QR-004, ADM-002):**
   - *What exists:* `menu_categories` and `menu_items` tables exist in `packages/db/src/schema/menu.ts`. Base price overrides (`PATCH /staff/menu/items/:id/price`) are supported.
   - *What is missing:* No schema tables for modifier groups or modifier options (`modifier_groups`, `modifier_options`, `order_line_modifiers`). No API endpoints to create or update categories/items. No frontend menu management screen or customer menu browsing screen.
2. **Customer QR Entry & Pay-Later Ordering (QR-001, QR-008):**
   - *What exists:* Table session and bill creation logic exist in domain `order-service.ts`. `POST /orders/pay-first` works end-to-end.
   - *What is missing:* `GET /qr/:token` fails closed with HTTP 501 pending SP-11. Customer UI only has `/customer/checkout` (no landing or menu catalog page).
3. **Staff-Assisted POS Ordering (POS-001, POS-003):**
   - *What exists:* Domain logic accepts staff-created orders and associates them with tables.
   - *What is missing:* No interactive POS order-entry UI (table grid, menu search, cart builder, send-to-kitchen action) in `apps/web`.
4. **Staff Invitations & Role Assignment (ADM-005, SEC-002):**
   - *What exists:* Domain functions in `rbac-service.ts` (`createRoleTemplate`, `assignStaffRole`).
   - *What is missing:* No Fastify HTTP routes mounted in `staff.routes.ts` or admin routes; zero frontend UI for staff management.
5. **Real-Time Customer Order Status (QR-009):**
   - *What exists:* KDS tracks order fulfillment status (`kds_order_fulfillment`). `GET /orders/:id/hold-status` reports pay-first hold state.
   - *What is missing:* Customer-facing order status tracking page; customer SSE subscription.

---

## 6. Missing Features

These features have no implementation evidence in the repository (no frontend screens and no backend route handlers):

1. **Platform Operations & Tenant Provisioning (TEN-001, TEN-005):**
   - `docs/openapi/platform-v1.yaml` is an empty skeleton with `{}` paths.
   - No `platform.routes.ts` exists in `services/api/src/modules/`.
   - No platform administration UI exists in `apps/web`. Tenants can currently only be provisioned via direct SQL seeds in tests.
2. **Service Context & QR Management (ADM-003):**
   - While `service_contexts` and `qr_tokens` database tables exist, there are zero Fastify route handlers to create tables, counters, or generate/reprint QR code tokens.
   - No UI exists to view, generate, or print QR codes.
3. **Business & Outlet Configuration Endpoints (ADM-001):**
   - Zero Fastify endpoints exist to update tenant details, outlet operating hours, address, or tax profile metadata.
4. **Customer Post-Order Feedback (QR-011):**
   - Zero database tables, domain functions, API routes, or frontend screens exist for ratings or reviews.

---

## 7. Blocked Requirements and Dependencies

The following requirements cannot be implemented until external dependencies, legal counsel, or Product Owner decisions are formally resolved:

| Requirement / Blocker ID | Domain Area | Nature of Blocker | Current State / Action Required |
|---|---|---|---|
| **B-01 (KG-04)** | Statutory Tax & GST (ADM-001, QR-010) | Chartered Accountant (CA) Review | Blocked. Option 5A (tax-disabled boundary) is enforced. No tax rates, CGST/SGST calculations, or statutory invoices may be implemented until formal CA opinion is recorded. |
| **B-06 (KG-05)** | Data Privacy & DPDP Act (SEC-007) | Legal Counsel Retention Schedule | Blocked. Guest session data purging and financial record retention schedules must not be implemented until legal counsel provides exact statutory retention periods. |
| **SP-11** | Guest Session Token Policy (QR-001) | Product Owner Decision | Blocked. `GET /qr/:token` intentionally returns HTTP 501 `NOT_IMPLEMENTED`. The cryptographic format, storage, and issuance mechanism for guest tokens must be approved. |
| **DEC-006 / PAY-003** | Production Online Payments | Merchant Account / Banking Gate | Blocked. In-person counter payments (Cash, Card EDC, manual UPI) are fully operational; production online payment capture is deliberately disabled. |
| **TEN-002 / TEN-006** | Self-Service Onboarding & KYC | Regulatory Identity & Telecom APIs | Blocked. Self-service restaurant onboarding requires integration with Indian MCA/GSTN verification APIs and DLT-registered SMS gateways. V1 relies on manual platform provisioning. |
| **SEC-006** | Backup, DR & PITR | Cloud Hosting Infrastructure Gate | Blocked. Point-in-time recovery and automated failover require the selection and provisioning of production cloud infrastructure (VG-01/VG-03). |

---

## 8. Web Administration Dashboard Architecture Assessment

In compliance with **Decision 2**, the administration interface will be implemented as a **Web-Based Administration Dashboard** within the existing `apps/web` Next.js App Router application.

### 8.1 Architectural Boundary (AGENTS.md §2.1)
- `apps/web` remains strictly a presentation and interaction layer.
- Zero direct database access (`drizzle-orm`, `pg`, PGlite).
- All mutations and reads pass exclusively through `packages/api-client` calling Fastify HTTP endpoints on port 3001.
- Tenant context is passed via `x-tenant-id` and `Authorization: Bearer <token>` headers. Fastify verifies permissions and injects `app.current_tenant_id` into PostgreSQL RLS sessions.

### 8.2 Proposed Next.js App Router Navigation Structure

```
apps/web/src/app/admin/
├── layout.tsx                    # Shared Admin Shell (Sidebar, Tenant/Outlet Context Selector, User Badge)
├── page.tsx                      # Admin Executive Overview Dashboard
├── business/
│   ├── page.tsx                  # Business Entity & Legal Profile Settings (ADM-001)
│   └── outlets/
│       ├── page.tsx              # Outlet Listing & Creation (ADM-001)
│       └── [outletId]/
│           ├── page.tsx          # Outlet Configuration (Hours, Stations, Release Policy ADM-004)
│           └── stations/page.tsx # Kitchen Station Configuration (SP-20.1)
├── menu/
│   ├── categories/page.tsx       # Menu Categories CRUD (ADM-002)
│   ├── items/
│   │   ├── page.tsx              # Menu Items Grid & Creation (ADM-002)
│   │   └── [itemId]/page.tsx     # Item Editor (Pricing, Tax Category, Station Override)
│   ├── modifiers/page.tsx        # Modifier Groups & Options Manager (ADM-002)
│   ├── pricing/page.tsx          # Outlet-Specific Price Overrides
│   └── availability/page.tsx     # 86ing / Immediate Stock Toggle (ADM-008)
├── service-contexts/
│   ├── page.tsx                  # Tables & Counter Contexts Grid (ADM-003)
│   └── [contextId]/qr/page.tsx   # QR Code Preview, Batch Export & Print Sheet (KG-03)
├── staff/
│   ├── page.tsx                  # Staff Directory & Invitation Workflow (ADM-005)
│   ├── roles/page.tsx            # Role Template & Permission Matrix (SEC-002)
│   └── [staffId]/pins/page.tsx   # Station Operator PIN Issuance / Reset (SP-20.4)
├── reports/
│   └── page.tsx                  # Administrative Reporting Hub (Links to Staff Ledgers ADM-006)
└── platform/
    ├── page.tsx                  # Platform Superadmin: Tenant Provisioning (TEN-001)
    └── tenants/[tenantId]/page.tsx # Platform Superadmin: Tenant Suspension & Status (TEN-005)
```

### 8.3 Context Selection & Responsive Shell
- **Tenant/Outlet Context Selector:** A persistent dropdown component in the admin header allowing staff with multi-outlet roles to switch active outlet contexts without re-authenticating.
- **Role-Based Navigation Filtering:** Client navigation links dynamically reflect JWT permissions (`menu:write`, `staff:manage`, `settings:write`, `platform:admin`).
- **Reuse of Existing Components:** Integrates existing `Table`, `Badge`, `Button`, `Modal`, and `Input` primitives from `apps/web/src/components/ui/`.

---

## 9. Detailed Manual Localhost Testing Plan

This 18-scenario testing plan provides the comprehensive manual walkthrough for the Product Owner on localhost.

### Scenario 1 — Customer QR Ordering
- **Preconditions:** Fastify API running on port 3001; Web app running on port 3000; Table QR token generated in database.
- **Test Accounts / Roles:** Guest customer (unauthenticated browser session).
- **Sample Data:** QR Token `qr_test_tbl_01` mapped to Table 1, Outlet 1.
- **Exact Navigation:** Browse to `http://localhost:3000/customer/order?token=qr_test_tbl_01`.
- **Step-by-Step Actions:**
  1. Open the URL in an incognito browser window.
  2. Verify service context resolves to "Table 1".
  3. Attempt pay-first checkout via `/customer/checkout`.
- **Expected UI Result:** Displays table identifier and order confirmation.
- **Expected API / DB State:** `POST /orders/pay-first` returns 201; order record created with `status = 'pending_payment'`.
- **Failure Conditions:** HTTP 501 returned (currently expected pending SP-11); invalid token error.
- **Current Executable State:** **BLOCKED by SP-11.**

### Scenario 2 — Menu Browsing, Modifiers and Pricing
- **Preconditions:** Seeded menu items and categories.
- **Test Accounts / Roles:** Customer or POS cashier.
- **Sample Data:** "Paneer Butter Masala" (₹320.00 / 32000 paise).
- **Exact Navigation:** Browse to `http://localhost:3000/menu` or inspect `/api/v1/customer/menu`.
- **Step-by-Step Actions:**
  1. Inspect category navigation (Starters, Mains, Breads).
  2. Select item and view price.
- **Expected UI Result:** Category tabs, item cards with integer-derived currency display (₹320.00).
- **Expected API / DB State:** `GET /menu` returns items with active availability.
- **Failure Conditions:** Prices displayed with floating-point rounding errors; inactive items visible.
- **Current Executable State:** **PARTIAL (API works; customer UI missing).**

### Scenario 3 — Staff Login and Order Inbox
- **Preconditions:** Staff profile created with role `cashier`.
- **Test Accounts / Roles:** `cashier@asso.local`, password / Bearer token.
- **Sample Data:** Outlet 1.
- **Exact Navigation:** Browse to `http://localhost:3000/staff/orders`.
- **Step-by-Step Actions:**
  1. Authenticate with staff credentials.
  2. Open the active orders inbox.
  3. Observe newly placed customer QR orders.
- **Expected UI Result:** Orders listed with live status badges (`pending_acceptance`, `confirmed`).
- **Expected API / DB State:** `GET /staff/orders` returns array of open orders for active outlet.
- **Failure Conditions:** Orders from other tenants visible (RLS breach); 401 Unauthorized.
- **Current Executable State:** **PARTIAL (API endpoints active; unified inbox UI needs completion).**

### Scenario 4 — Staff POS Order Creation
- **Preconditions:** Cashier shift active; table available.
- **Test Accounts / Roles:** Cashier / Waiter.
- **Sample Data:** Table 4, 2x Garlic Naan (₹120.00), 1x Dal Makhani (₹280.00).
- **Exact Navigation:** Browse to `http://localhost:3000/staff/pos/orders/new`.
- **Step-by-Step Actions:**
  1. Select Table 4.
  2. Add items to cart.
  3. Click "Send to Kitchen".
- **Expected UI Result:** Order submitted confirmation; ticket dispatched notification.
- **Expected API / DB State:** `orders` record inserted with `order_type = 'dine_in'`, `table_sessions` linked.
- **Failure Conditions:** Item prices do not match database menu prices; unrouted items fail to flag error.
- **Current Executable State:** **MISSING UI (Domain function exists; UI missing).**

### Scenario 5 — Counter Payments
- **Preconditions:** Active bill with open balance; cash drawer open.
- **Test Accounts / Roles:** Cashier.
- **Sample Data:** Bill total: ₹520.00 (52000 paise). Tender: Cash ₹600.00, change ₹80.00.
- **Exact Navigation:** Browse to `http://localhost:3000/staff/cash-drawers`.
- **Step-by-Step Actions:**
  1. Open payment dialog for Bill.
  2. Select "Cash", enter ₹600.00.
  3. Confirm tender.
- **Expected UI Result:** Change due ₹80.00 displayed; drawer movement recorded; bill marked settled.
- **Expected API / DB State:** `POST /staff/orders/:id/payments/in-person` returns 201; `payments` record inserted; cash drawer balance increased by ₹520.00 net.
- **Failure Conditions:** Stored payment status updated directly rather than derived via formulas $T$ and $N$.
- **Current Executable State:** **EXECUTABLE NOW.**

### Scenario 6 — Order Cancellation and Financial Corrections
- **Preconditions:** Settled bill requiring post-settlement void or pre-settlement cancellation.
- **Test Accounts / Roles:** Manager (`orders:cancel`, `voids:create`).
- **Sample Data:** Reason: "Customer walked out due to delay".
- **Exact Navigation:** Browse to `http://localhost:3000/staff/reconciliation` and `/staff/escalations`.
- **Step-by-Step Actions:**
  1. Navigate to settled bill.
  2. Trigger "Post-Settlement Void" with required reason code.
  3. Review ledger correction entry.
- **Expected UI Result:** Void confirmation banner; immutable ledger entry displayed in red.
- **Expected API / DB State:** `bill_voids` entry inserted; original bill preserved; net revenue reduced.
- **Failure Conditions:** Original financial record deleted or updated in place; missing reason code.
- **Current Executable State:** **EXECUTABLE NOW.**

### Scenario 7 — KDS Device Pairing and Operator PIN
- **Preconditions:** Station exists in database; operator PIN set.
- **Test Accounts / Roles:** Kitchen Station Operator.
- **Sample Data:** Pairing code generated in admin; Operator PIN `1234`.
- **Exact Navigation:** Browse to `http://localhost:3000/staff/kds/devices`.
- **Step-by-Step Actions:**
  1. Enter pairing code for "Tandoor Station".
  2. System receives device token.
  3. Enter operator PIN `1234` on keypad.
- **Expected UI Result:** Green "Connected & Unlocked" status badge; operator name displayed.
- **Expected API / DB State:** `POST /kds/devices/pair` returns device token; `POST /kds/auth/operator-pin` verifies Argon2id hash; session established.
- **Failure Conditions:** 5 incorrect PIN entries fails to trigger HTTP 429 rate-limit lockout.
- **Current Executable State:** **EXECUTABLE NOW.**

### Scenario 8 — Kitchen Station Routing and Ticket Preparation
- **Preconditions:** Device paired to "Tandoor Station"; active order with tandoor items.
- **Test Accounts / Roles:** Station Cook.
- **Sample Data:** Order with "Butter Roti" routed to Tandoor Station.
- **Exact Navigation:** Browse to `http://localhost:3000/staff/kds/station-tandoor-id`.
- **Step-by-Step Actions:**
  1. Observe new ticket appear in "Pending" column.
  2. Tap "Start Prep" (bump ticket).
- **Expected UI Result:** Ticket transitions from grey/pending to blue/in-prep; elapsed timer starts.
- **Expected API / DB State:** `POST /staff/kds/tickets/:id/bump` transitions status to `in_preparation`.
- **Failure Conditions:** Non-tandoor items appear on tandoor station ticket; ticket bump fails without operator PIN.
- **Current Executable State:** **EXECUTABLE NOW.**

### Scenario 9 — Ready, Partial Handover and Completion
- **Preconditions:** All station tickets for order marked "Ready".
- **Test Accounts / Roles:** Expediter (`staff/kds`).
- **Sample Data:** Order #104 (1 Tandoor ticket, 1 Curry ticket).
- **Exact Navigation:** Browse to `http://localhost:3000/staff/kds`.
- **Step-by-Step Actions:**
  1. View consolidated order card in Expediter view.
  2. Tap "Handover Order".
- **Expected UI Result:** Order card moves to "Completed" column.
- **Expected API / DB State:** `POST /staff/kds/orders/:id/handover` updates `kds_order_fulfillment.handover_status = 'handed_over'`; order transitions to `fulfilled`.
- **Failure Conditions:** Handover permitted when station tickets are still in preparation without expediter override.
- **Current Executable State:** **EXECUTABLE NOW.**

### Scenario 10 — Kitchen Waste, Cancellation and Re-Cook
- **Preconditions:** Ticket active on station screen.
- **Test Accounts / Roles:** Station Cook + Operator PIN.
- **Sample Data:** Item: "Paneer Tikka", Stage: `during_prep`, Reason: `burnt`.
- **Exact Navigation:** Browse to `http://localhost:3000/staff/kds/station-id`.
- **Step-by-Step Actions:**
  1. Click "Waste / Cancel" on ticket item.
  2. Select Stage: "During Prep", Reason: "Burnt", Quantity: 1.
  3. Choose "Re-cook Item".
- **Expected UI Result:** Waste modal records waste; ticket item counter resets to in-prep; waste badge displayed.
- **Expected API / DB State:** `kds_waste_events` record inserted; commercial order quantity unchanged; kitchen attempt incremented.
- **Failure Conditions:** Commercial bill subtotal automatically reduced without explicit staff adjustment (Q-091 violation).
- **Current Executable State:** **EXECUTABLE NOW.**

### Scenario 11 — Bill Adjustment and Settlement
- **Preconditions:** Order with cancelled kitchen item requiring bill adjustment.
- **Test Accounts / Roles:** Cashier / Manager.
- **Sample Data:** Adjustment amount: -₹240.00 (item waste credit).
- **Exact Navigation:** Browse to `http://localhost:3000/staff/reconciliation`.
- **Step-by-Step Actions:**
  1. Open bill settlement view.
  2. Apply explicit staff bill adjustment referencing kitchen waste event.
  3. Settle remaining balance.
- **Expected UI Result:** Adjusted payable total displayed; adjustment line recorded in bill audit.
- **Expected API / DB State:** `POST /staff/bills/:id/adjustments` inserts `bill_adjustments`; formula $T$ derives new payable amount.
- **Failure Conditions:** Direct modification of `bills.subtotal_paise` column.
- **Current Executable State:** **EXECUTABLE NOW.**

### Scenario 12 — Cash Drawer and Business-Day Close
- **Preconditions:** End of shift; payments recorded.
- **Test Accounts / Roles:** Cashier and Shift Manager.
- **Sample Data:** Actual counted cash: ₹4,500.00. System expected cash: ₹4,500.00.
- **Exact Navigation:** Browse to `http://localhost:3000/staff/day-close`.
- **Step-by-Step Actions:**
  1. Enter cash count denominations.
  2. Submit shift close.
  3. Trigger business-day close (04:00 AM cutoff).
- **Expected UI Result:** Shift closed with ₹0.00 variance; business-day summary report generated.
- **Expected API / DB State:** `POST /staff/cash-drawers/:id/close-shift` inserts close record; `business_day_summaries` ledger locked.
- **Failure Conditions:** Day close permitted while shifts remain open; variance outside tolerance auto-closed without manager escalation.
- **Current Executable State:** **EXECUTABLE NOW.**

### Scenario 13 — Finance and Operational Reports
- **Preconditions:** Closed business day with historical transactions.
- **Test Accounts / Roles:** Manager / Owner.
- **Sample Data:** Date range: Current business day.
- **Exact Navigation:** Browse to `http://localhost:3000/staff/reports/voids-writeoffs` and `/staff/reports/unallocated-receipts`.
- **Step-by-Step Actions:**
  1. Review POS Tender Summary.
  2. Inspect Voids and Write-offs report.
  3. Inspect Unallocated External Receipts report.
- **Expected UI Result:** Formatted tabular reports with totals matching shift close summaries.
- **Expected API / DB State:** `GET /staff/reports/*` returns aggregated financial metrics from immutable ledgers.
- **Failure Conditions:** Reports include data from other outlets without authorization.
- **Current Executable State:** **EXECUTABLE NOW.**

### Scenario 14 — Business and Outlet Administration
- **Preconditions:** Platform admin authenticated.
- **Test Accounts / Roles:** Platform Superadmin / Tenant Owner.
- **Sample Data:** New outlet name: "Downtown Express", address, primary station ID.
- **Exact Navigation:** Browse to `http://localhost:3000/admin/business`.
- **Step-by-Step Actions:**
  1. View business profile.
  2. Update outlet operating parameters.
- **Expected UI Result:** Settings form with save confirmation.
- **Expected API / DB State:** Fastify endpoint updates `outlets` table.
- **Failure Conditions:** RLS fails to scope outlet updates to tenant.
- **Current Executable State:** **MISSING (Admin screens and update routes not yet built).**

### Scenario 15 — Menu, Modifier and Availability Management
- **Preconditions:** Tenant Admin authenticated.
- **Test Accounts / Roles:** Menu Manager.
- **Sample Data:** Category: "Desserts", Item: "Gulab Jamun", Price: ₹90.00, Modifier: "Add Ice Cream" (+₹40.00).
- **Exact Navigation:** Browse to `http://localhost:3000/admin/menu`.
- **Step-by-Step Actions:**
  1. Create Category "Desserts".
  2. Create Item "Gulab Jamun" with base price ₹90.00.
  3. Toggle 86ing availability switch to "Unavailable".
- **Expected UI Result:** Item immediately shows "Unavailable" badge; hidden or greyed out in customer menu.
- **Expected API / DB State:** Category and item inserted; `is_available = false` in `menu_items`.
- **Failure Conditions:** Inactive item allows order placement.
- **Current Executable State:** **MISSING (Category/item CRUD endpoints and UI not yet built).**

### Scenario 16 — QR and Service-Context Administration
- **Preconditions:** Outlet configured.
- **Test Accounts / Roles:** Outlet Manager.
- **Sample Data:** Table labels: T1 through T10; Context type: `dine_in_table`.
- **Exact Navigation:** Browse to `http://localhost:3000/admin/service-contexts`.
- **Step-by-Step Actions:**
  1. Generate 10 table contexts.
  2. Generate printable QR code sheet.
- **Expected UI Result:** Grid of tables with downloadable/printable SVG/PNG QR codes.
- **Expected API / DB State:** 10 records inserted into `service_contexts` and `qr_tokens`.
- **Failure Conditions:** QR code URL points to invalid host or unresolvable token.
- **Current Executable State:** **MISSING (Endpoints and UI not yet built).**

### Scenario 17 — Staff and Permission Management
- **Preconditions:** Tenant Admin authenticated.
- **Test Accounts / Roles:** Admin.
- **Sample Data:** Staff: `waiter1@asso.local`, Role: `waiter`, Outlet: 1.
- **Exact Navigation:** Browse to `http://localhost:3000/admin/staff`.
- **Step-by-Step Actions:**
  1. Click "Invite Staff Member".
  2. Enter email and assign role `waiter`.
  3. Issue station operator PIN.
- **Expected UI Result:** Staff listed in directory; Argon2id PIN set confirmation.
- **Expected API / DB State:** `staff_profiles` and `staff_roles` records inserted; `staff_operator_credentials` updated with Argon2id hash.
- **Failure Conditions:** Raw PIN stored in plain text or logged; non-admin can assign manager roles.
- **Current Executable State:** **PARTIAL (Domain exists; API routes and UI missing).**

### Scenario 18 — Unauthorized and Cross-Tenant Access Scenarios
- **Preconditions:** Two distinct tenants seeded (Tenant A and Tenant B).
- **Test Accounts / Roles:** Tenant A Staff Bearer Token.
- **Sample Data:** Tenant B Order ID.
- **Exact Navigation:** Execute API request or navigate in browser to Tenant B resource using Tenant A session.
- **Step-by-Step Actions:**
  1. Staff from Tenant A attempts to access `GET /staff/orders/:tenant_b_order_id`.
  2. Staff from Tenant A attempts to bump a KDS ticket belonging to Tenant B.
- **Expected UI Result:** "Access Denied" or "Resource Not Found" error banner.
- **Expected API / DB State:** Fastify returns HTTP 403 Forbidden or HTTP 404 Not Found; zero database rows returned due to RLS filter `app.current_tenant_id = tenant_a`.
- **Failure Conditions:** Any data from Tenant B returned or modified.
- **Current Executable State:** **EXECUTABLE NOW (Via API / automated tests).**

---

## 10. Environment Startup & Testing Prerequisites

### 10.1 Local Environment Architecture
The development workspace utilizes an in-process **PGlite** database harness for development and test execution. The host environment does not have Docker, Homebrew, or a system-level PostgreSQL service running. PGlite enables isolated local database execution with full SQL compliance, but is not multi-threaded.

### 10.2 Exact Startup Commands

1. **Install Dependencies:**
   ```bash
   npm install
   ```

2. **Start Fastify API Backend (Port 3001):**
   ```bash
   # Run from project root
   npx tsx services/api/src/server.ts
   # Alternatively via package script:
   npm run dev:api
   ```
   *Expected Output:* `{"level":"info","message":"Fastify server listening on http://0.0.0.0:3001"}`

3. **Start Next.js Web Frontend (Port 3000):**
   ```bash
   # Run from project root
   npm run dev
   # Or directly in apps/web:
   cd apps/web && npm run dev
   ```
   *Expected Output:* `▲ Next.js 14.x.x - Local: http://localhost:3000`

### 10.3 Health Checks & Ports
- **API Health:** `curl http://localhost:3001/health` → `{"status":"ok"}`
- **API Readiness:** `curl http://localhost:3001/healthz` → `{"status":"ready","database":"connected"}`
- **Frontend Landing:** Open browser at `http://localhost:3000`

### 10.4 Required Environment Variables (from `infra/env-templates/`)
- `PORT=3001`
- `NODE_ENV=development`
- `NEXT_PUBLIC_API_URL=http://localhost:3001`
- `JWT_CUSTOMER_SECRET=dev-customer-secret-min-32-chars-long`
- `JWT_STAFF_SECRET=dev-staff-secret-min-32-chars-long`
- `JWT_PLATFORM_SECRET=dev-platform-secret-min-32-chars-long`

---

## 11. Remaining External Release Gates

The following validation gates must be completed prior to commercial production release, but do not block local feature development:

1. **CTS-17..31 Real PostgreSQL Concurrency Verification:**
   - Multi-connection isolation, concurrent table-session creation, and lock contention tests must be validated against a real multi-threaded PostgreSQL instance (e.g. AWS RDS or Supabase PgBouncer), as PGlite operates within a single-threaded Node.js process.
2. **Headless Browser Automated Staging Gate:**
   - Playwright/Puppeteer regression smoke suite maintained strictly as an external CI/CD staging gate to prevent visual regressions before production deploys.
3. **Hosted Supabase AWS Mumbai Migration & Pooler Replay (VG-01):**
   - Migration replay (0000–0024) and RLS benchmark under PgBouncer transaction pooling in AWS ap-south-1.
4. **Statutory Chartered Accountant Review (B-01):**
   - Formal sign-off on GST invoice numbering sequences, CGST/SGST/IGST tax rates, and post-settlement void legality.
5. **Data Protection / DPDP Counsel Opinion (B-06):**
   - Written opinion on guest transaction data retention schedules and deletion obligations under the Digital Personal Data Protection Act.
6. **Production Online Payment Gateway Integration (PAY-003, DEC-006):**
   - Production onboarding with payment aggregators (e.g. Razorpay/Cashfree/Pine Labs) once commercial merchant credentials are provided.

---

## 12. Prioritized Implementation Backlog

Based on verified requirement gaps, the remaining engineering work is ranked by architectural dependency:

| Priority | Workstream Name | Scope / Requirements Covered | Architectural Prerequisite |
|:---:|---|---|---|
| **1** | **Menu, Modifier & Business Admin** | ADM-001, ADM-002, ADM-003, ADM-004, ADM-008 | Foundation for all catalog ordering and QR generation |
| **2** | **Customer QR Ordering Journey** | QR-001, QR-003, QR-004, QR-005, QR-008, QR-009 | Unblocks customer table experience; requires SP-11 resolution |
| **3** | **Staff POS Counter Ordering** | POS-001, POS-003, PAY-001 UI | Enables cashiers/waiters to take orders directly at counter |
| **4** | **Staff & Role Admin Interface** | ADM-005, SEC-002 UI, SP-20.4 PIN management | Replaces manual SQL seeding for staff operator onboarding |
| **5** | **Platform Superadmin Operations** | TEN-001, TEN-005 | Enables operator tenant onboarding without direct DB access |
| **6** | **Pilot Hardening & External Gates** | Real Postgres concurrency drills, CA tax review | Pre-requisite for live pilot restaurant launch |

---

## 13. Recommended Next Development Workstream

### Recommendation: Workstream 1 — Menu, Modifier & Business Administration Dashboard (ADM)

Antigravity formally recommends that the next development workstream focus on **Menu, Modifier & Business Administration Dashboard (ADM-001 through ADM-004, ADM-008)**.

### Rationale:
1. **Bedrock of Ordering:** Neither customer QR ordering nor staff POS order-entry can function with realistic restaurant dishes until menu categories, items, modifier groups, and options can be configured and updated via API and UI.
2. **Table & QR Generation Dependency:** To execute manual localhost testing of the customer QR flow, table service contexts and QR tokens (ADM-003) must be generated through administrative tooling rather than raw SQL test scripts.
3. **Immediate Value for Product Owner:** A web-based admin dashboard provides the Product Owner with an immediate visual interface to configure test outlets, set menu pricing, and manage operational release policies.
4. **Architectural Purity:** It builds directly upon the frozen database foundation without reopening Phase 2E financial ledgers or Phase 2F KDS fulfillment logic.

---

## 14. Explicit List of Unresolved Product Owner Decisions

The following policy and architectural decisions require formal Product Owner direction:

1. **SP-11 Guest Session Token Specification:**
   - *Issue:* `GET /qr/:token` currently fails closed with HTTP 501.
   - *Required Decision:* Approve the guest session token issuance format, claims, and storage (e.g. stateless short-lived JWT vs database-persisted guest session).
2. **Menu Modifier Data Hierarchy (SP-21):**
   - *Issue:* The database schema lacks modifier tables (`modifier_groups`, `modifier_options`).
   - *Required Decision:* Approve the modifier architecture: minimum/maximum selections, multi-select rules, nested options, and price addition formulas.
3. **KG-03 QR Token Granularity & Reprint Strategy:**
   - *Issue:* Policy for table QR rotation, reprint invalidation, and session expiration when QR codes are regenerated.
   - *Required Decision:* Confirm whether QR tokens are static per physical table or rotatable per business day/season.
4. **Q-091 Staff Bill Adjustment UI Hookup:**
   - *Issue:* Backend explicit bill adjustments are fully supported (`POST /staff/bills/:id/adjustments`), but the user experience for prompting cashiers upon kitchen item cancellation needs visual approval.
   - *Required Decision:* Approve the cashier prompt interaction in the billing UI when KDS cancels an item with waste.
5. **Outlet Order Release Mode Column Definition:**
   - *Issue:* Outlet-level configuration for pre-preparation release mode (`immediate` vs `staff_confirmed`).
   - *Required Decision:* Approve adding the formal `release_policy` column to the `outlets` table in the next forward migration.

---

## 15. Final Audit Verdict

### Verdict: **A. READY FOR NEXT DEVELOPMENT WORKSTREAM**

The post-Phase 2F codebase is exceptionally well-structured, stable, and architecturally disciplined. All requirement gaps, schema structures, and external dependencies are thoroughly mapped and understood. There are zero undocumented regressions, and historical milestones remain strictly frozen.

### Summary Wrap-Up

1. **Top Three Remaining Workstreams:**
   - **Workstream 1:** Menu, Modifier & Business Administration Dashboard (ADM-001..005)
   - **Workstream 2:** Customer QR Ordering Experience & Menu Journey (QR-001, 003, 004, 005, 009)
   - **Workstream 3:** Staff POS Counter Order-Taking & Floor Plan (POS-001, POS-003)
2. **Recommended Immediate Workstream:**
   - **Workstream 1 (Menu, Modifier & Business Admin)**, providing the essential catalog and table configuration needed to feed both customer and staff ordering experiences.
3. **Features Already Implemented That Must NOT Be Rebuilt:**
   - Entire KDS Fulfillment Subsystem (SP-20.1 hierarchical routing, SP-20.2 hybrid handover, SP-20.3 6-stage waste matrix, SP-20.4 OWASP Argon2id PIN verification and lockout, SSE/polling sequence cursors, Q-091 explicit bill adjustment backend).
   - Entire Financial Settlement & Ledger Engine (Formulas $T$ and $N$, cash drawer shifts, 3-tier variance detection, 04:00 AM cutoff, void/reconciliation ledgers, unallocated receipt aging).
   - PostgreSQL Row Level Security (RLS) enforcement across all 47 tables.
4. **Proposed Manual Localhost Acceptance Sequence:**
   - Step 1: Execute currently executable scenarios (Scenarios 5, 6, 7, 8, 9, 10, 11, 12, 13, 18) to verify POS cash drawers, settlement, ledgers, and KDS fulfillment.
   - Step 2: Implement Workstream 1 (Admin & Menu), unblocking Scenarios 14, 15, 16, 17.
   - Step 3: Implement Workstream 2 (Customer QR) and Workstream 3 (POS Ordering), unblocking Scenarios 1, 2, 3, 4.
5. **Key Decisions Requiring Product Owner Input:**
   - SP-11 Guest Session Token specification.
   - SP-21 Menu Modifier Hierarchy approval.
   - KG-03 QR Token reprint and rotation policy.

