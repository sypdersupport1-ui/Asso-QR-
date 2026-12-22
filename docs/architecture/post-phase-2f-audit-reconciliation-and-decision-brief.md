# ASSO QR Order — Post-Phase 2F Audit Reconciliation & Product Decision Brief

**Document ID:** `REP-POST-2F-AUDIT-RECONCILIATION-01`  
**Authority:** Product Owner Directive `PO-DIR-ASSO-POST-2F-AUDIT-RECONCILIATION-01`  
**Previous Baseline:** `PO-DIR-ASSO-POST-2F-ROADMAP-AUDIT-01` / `REP-POST-2F-ROADMAP-AUDIT-01`  
**Phase Baseline:** Phase 2F — Kitchen Display System (KDS), Station Routing & Fulfillment (ACCEPTED & FROZEN)  
**Accepted Monorepo Test Baseline:** 668 individual tests + 30 test suites (0 failures, 0 skips, 0 todo)  
**Database Schema Baseline:** 47 tables across 14 schema files; Migrations `0000_clammy_sway.sql` through `0024_kitchen_fulfillment_foundation.sql` FROZEN  
**Mode:** READ-ONLY RECONCILIATION AND PRODUCT DECISION DISCOVERY — STRICTLY NO IMPLEMENTATION AUTHORIZATION  
**Date:** November 2026  

---

## 1. Executive Summary & Purpose

This document delivers the formal reconciliation of the Post-Phase 2F repository audit in direct response to Product Owner Directive `PO-DIR-ASSO-POST-2F-AUDIT-RECONCILIATION-01`.

The objective is to establish an unambiguous, dependency-aware baseline so that the next implementation workstream can be authorized without inventing unapproved requirements, introducing temporary schema compromises, or duplicating existing production-grade code.

### Core Deliverables of This Reconciliation:
1. **Mathematical Correction of the 53-Requirement PRD Matrix:** Separates "Deferred" from "Not Applicable", incorporates `ADM-009` from the authoritative PRD Section 8, and strictly aligns all requirement summaries and denominators with the canonical PRD text.
2. **Reconciliation of Key Product Owner Decisions:**
   - **SP-11 (Guest Session Token Issuance):** Identifies confirmed policy vs outstanding parameters, explains why `GET /customer/v1/qr/:token` fails closed with HTTP 501, and isolates the exact decision needed.
   - **SP-21 (Menu Modifier Hierarchy):** Delivers a comprehensive decision brief comparing architectural models for modifier groups, min/max selection bounds, integer-paise pricing, and immutable order snapshots.
   - **KG-03 (QR Token Granularity & Lifecycle):** Delivers a decision brief covering context-level token mapping, reprint policies (static vs rotation), and guest session security.
3. **Deconstruction of Workstream 1:** Splits the proposed Administration workstream into independent vs gated sub-scopes (Scopes 1A, 1B, 1C, 1D).
4. **Validation of Manual Localhost Readiness:** Evaluates the 8 browser-executable scenarios on localhost, distinguishing browser UI components from API-only evidence, and documenting the local PGlite dev-server prerequisite.
5. **Dependency-Aware Implementation Roadmap:** Establishes an 8-step sequence that unlocks capabilities progressively without creating dead-end code or temporary assumptions.

---

## 2. Corrected Requirement Classification Summary

### 2.1 Distinct Category Definitions

To ensure complete analytical precision, every PRD requirement is classified into one of seven mutually exclusive categories:
- **Implemented:** Fully backed by database schema, Fastify API endpoints, domain logic, and automated tests.
- **Partially Implemented:** Substantial backend domain logic or partial endpoints exist, but frontend screens or secondary workflows remain unbuilt.
- **Missing:** Neither frontend screen nor backend route handler exists.
- **Blocked:** Hard dependency on unresolved external approvals (B-01 Tax/CA, B-06 DPDP legal retention, SP-11 Guest Session Token specification, KYC/SMS aggregators).
- **Deferred:** Explicitly postponed to post-V1 or post-pilot roadmap by approved scope decisions; not permanently excluded.
- **Not Applicable:** Permanently excluded from product scope by architectural baseline.
- **Unknown:** Insufficient repository evidence to verify state.

### 2.2 Reconciled PRD Requirement Summary Table

Across all 53 canonical requirements defined in `docs/reference/ASSO_QR_Order_PRD_v1_Draft.md` (Section 8), the audited distribution is:

| Functional Area | Total | Implemented | Partially Implemented | Missing | Blocked | Deferred | Not Applicable | Unknown |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| **A. Customer QR & Ordering (QR-001..011)** | 11 | 4 | 6 | 0 | 1 | 0 | 0 | 0 |
| **B. POS & Staff Operations (POS-001..008)** | 8 | 4 | 3 | 0 | 0 | 1 | 0 | 0 |
| **C. KDS Fulfillment (KDS-001..007)** | 7 | 5 | 1 | 0 | 0 | 1 | 0 | 0 |
| **D. Menu & Business Admin (ADM-001..009)** | 9 | 2 | 4 | 2 | 0 | 1 | 0 | 0 |
| **E. Tenant & Platform (TEN-001..007)** | 7 | 2 | 0 | 2 | 2 | 1 | 0 | 0 |
| **F. Finance & Security (PAY-001..004, SEC-001..007)** | 11 | 8 | 2 | 0 | 1 | 0 | 0 | 0 |
| **GRAND TOTAL** | **53** | **25** | **16** | **4** | **4** | **4** | **0** | **0** |

*Verification Checks:*
- **Denominator Verification:** $11 + 8 + 7 + 9 + 7 + 11 = 53$ canonical requirements. Exactly 53 requirements exist in PRD Section 8.
- **Total Reconciliation:** $25 \text{ (Implemented)} + 16 \text{ (Partial)} + 4 \text{ (Missing)} + 4 \text{ (Blocked)} + 4 \text{ (Deferred)} + 0 + 0 = \mathbf{53}$.
- **ADM-009 Inclusion:** Authoritative PRD defines `ADM-009` as *"Configure tenant and outlet sensitive-action approval policies and backup approvers"*. Evaluated as **Partially Implemented** (domain service `approval-service.ts` exists; admin UI and Fastify update routes missing).
- **Deferred vs Not Applicable:** Four requirements are classified as **Deferred** (`POS-008` offline POS, `KDS-007` hardware kitchen printers, `ADM-008` automated inventory stock deduction, `TEN-007` SaaS subscription billing). None are permanently Not Applicable.
- **Zero Unknowns:** All 53 requirements have verified repository evidence in schema, Fastify routes, or test suites.

---

### 2.3 Detailed Canonical Requirement-by-Requirement Evidence Matrix

The following matrix maps every requirement using the exact canonical summary text from `docs/reference/ASSO_QR_Order_PRD_v1_Draft.md`:

| Requirement ID | Canonical PRD Summary Text | Status | Verified Implementation Evidence | Identified Remaining Gap |
|---|---|:---:|---|---|
| **QR-001** | Resolve a QR code to an authorized service context for the correct business/outlet. | **PARTIAL** | `resolveQrContext` in `qr-resolver.ts`; `GET /customer/v1/qr/:token` mounted; schema in `contexts.ts`. | Endpoint fails closed with 501 `guest_session_policy_unresolved` due to SP-11; customer landing page missing. |
| **QR-002** | Use opaque, hard-to-guess QR tokens rather than exposing trusted internal identifiers. | **IMPLEMENTED** | `qr_contexts.token` stores opaque cryptographically random strings; UUIDs never exposed in routes. | None. Cryptographic separation verified in `pay-first-api.test.mjs`. |
| **QR-003** | Display the correct outlet menu and configured item options. | **PARTIAL** | `GET /customer/v1/menu` returns published categories/items; menu domain service active. | Next.js customer menu catalog browsing UI missing. |
| **QR-004** | Build a cart with quantities and configured modifiers/add-ons. | **PARTIAL** | Order lines with quantities and customer notes supported in `orders.ts` and `/customer/checkout`. | Structured modifier groups and options schema missing (pending SP-21); full cart drawer UI missing. |
| **QR-005** | Calculate price, tax, fees, discounts, and total on the server. | **IMPLEMENTED** | `calculateTotalsPaise` in `order-service.ts`; integer paise arithmetic; Option 5A tax boundary. | None. Server authority strictly enforced; client totals never trusted. |
| **QR-006** | Create an order safely under retry and timeout conditions (Idempotency). | **IMPLEMENTED** | `idempotency_keys` table; Fastify plugin; duplicate keys return identical result; conflicts return 409. | None. Invariant verified across database and API test suites. |
| **QR-007** | Show acknowledgement and current order status/instructions. | **PARTIAL** | `GET /orders/:id/hold-status`; KDS tracks order fulfillment state (`kds_order_fulfillment`). | Customer-facing live tracking screen and customer SSE subscription missing. |
| **QR-008** | Avoid GPS as a prerequisite for ordering. | **IMPLEMENTED** | Ordering resolves strictly via opaque QR token and server session; zero GPS dependencies. | None. Architectural invariant satisfied by design. |
| **QR-009** | Mandatory customer name & mobile; e-bill to mobile; customer OTP entitlement. | **PARTIAL** | `customer_name` and `customer_phone` columns on `orders`; required in `POST /orders/pay-first`. | Outbound SMS e-bill delivery and paid OTP verification gateway missing provider integration. |
| **QR-010** | Enforce stateful opaque guest session tokens and separate order tracking tokens. | **BLOCKED** | `guest_sessions` table exists in `contexts.ts`; tracking token column exists in `orders.ts`. | Blocked by SP-11 formal token lifetime/transport approval and B-06 DPDP retention review. |
| **QR-011** | Provide outlet-level Pause Ordering control and burst-tolerant order submission. | **PARTIAL** | `outlets.is_active` boolean; Fastify connection queues handle burst intake. | Explicit `pause_ordering` emergency toggle endpoint and UI control missing. |
| **POS-001** | Permit authorized staff to create orders through canonical backend order engine. | **PARTIAL** | Domain `createOrder` accepts staff actor with role verification; `table_sessions` linkage active. | Interactive waiter/cashier POS order-entry UI (table grid, menu selector, cart builder) missing. |
| **POS-002** | Restrict staff access to assigned tenant/outlet and role permissions. | **IMPLEMENTED** | Fastify preHandler hooks; `staff_roles`; PostgreSQL RLS with `app.current_tenant_id` enforced. | None. Multi-tenant security verified across all 383 DB tests. |
| **POS-003** | Display the order queue relevant to the selected outlet and permitted role. | **PARTIAL** | `GET /staff/v1/orders` returns filtered open orders for active outlet context. | Dedicated real-time cashier POS order queue screen missing (partially present in escalations). |
| **POS-004** | Record counter payments as distinct payment records linked to correct bill/order. | **IMPLEMENTED** | `payments` table in `financial.ts`; `POST /staff/v1/orders/:id/payments/in-person`; cash drawer links. | None. Verified in `staff-payments-api.test.mjs` (13 tests). |
| **POS-005** | Enforce configured unpaid-order release policy. | **IMPLEMENTED** | `order-service.ts` enforces `immediate` vs `staff_confirmed` policies; pay-first release enforces $N = T$. | None. Release invariants verified in unit and integration suites. |
| **POS-006** | Enforce in-app approval workflow for sensitive operations (refunds, voids, discounts). | **IMPLEMENTED** | `approval_policies`, `approval_requests`; SP-18 lifecycle in `approval-service.ts`. | UI integration in billing view (backend and escalations UI fully operational). |
| **POS-007** | Collect customer name and mobile for walk-in POS orders. | **PARTIAL** | Domain models accept customer details on staff order creation. | Form fields in POS staff ordering UI missing. |
| **POS-008** | Support offline POS operation during internet loss. | **DEFERRED** | Missing by design. | Explicitly deferred to post-V1 architecture; ASSO V1 requires active cloud connectivity. |
| **KDS-001** | Show preparation-eligible tickets for KDS user's outlet/station. | **IMPLEMENTED** | SP-20.1 hierarchical routing in `kitchen-service.ts`; station views in `apps/web/src/app/staff/kds/[stationId]`. | None. Phase 2F verified and frozen. |
| **KDS-002** | Show item details, quantity, modifiers/instructions, destination, elapsed time, status. | **IMPLEMENTED** | `KdsTicketCard.tsx` renders timer, station routing, quantities, notes, and prep badges. | None. Phase 2F verified and frozen. |
| **KDS-003** | Support authorized item/station status transitions. | **IMPLEMENTED** | `POST /staff/v1/kds/tickets/:id/bump`; `POST /staff/v1/kds/orders/:id/handover`. | None. Prep state transitions verified in `staff-kds-api.test.mjs`. |
| **KDS-004** | Persist state before treating a transition as successful. | **IMPLEMENTED** | All bump/handover operations execute inside atomic PostgreSQL transactions before HTTP 200. | None. Invariant verified under PGlite tests. |
| **KDS-005** | Recover after real-time disconnection or missed events. | **IMPLEMENTED** | Monotonic SSE sequence stream + cursor polling recovery in `kitchen-service.ts` and `KdsDisplayView.tsx`. | None. Reconnection recovery verified in Phase 2F. |
| **KDS-006** | Support sound/visual alert and screen-awake behavior on target devices. | **PARTIAL** | Web audio chime and visual pulse on new ticket arrival in `KdsDisplayView.tsx`. | Screen WakeLock API integration for mobile/tablet browsers missing. |
| **KDS-007** | Support kitchen/receipt printers. | **DEFERRED** | Browser printing supported; hardware ESC/POS thermal printer driver missing. | Explicitly deferred to post-pilot roadmap. |
| **ADM-001** | Allow authorized admins to configure business and outlet basics. | **MISSING** | `tenants` and `outlets` tables exist; zero Fastify update endpoints or Web Admin screens. | Fastify admin route module and Next.js business/outlet settings UI missing. |
| **ADM-002** | Manage categories, items, prices, modifiers/options, publication, manual availability. | **PARTIAL** | `menu_categories`, `menu_items` tables exist; base price override endpoint active. | Category/item CRUD endpoints, modifier schema/CRUD, and Web Admin UI missing. |
| **ADM-003** | Configure service contexts and associate them with safe QR tokens. | **MISSING** | `service_contexts` and `qr_contexts` tables exist; zero admin endpoints to create tables/QR codes. | Fastify admin endpoints for context CRUD and QR generation UI missing (pending KG-03). |
| **ADM-004** | Configure outlet pre-preparation release policy from approved choices. | **PARTIAL** | Domain release logic supports policies; stored in outlet configuration. | Fastify admin endpoint and Web Admin toggle UI missing. |
| **ADM-005** | Manage staff invitation/access, role templates, and least-privilege delegation. | **PARTIAL** | Domain functions in `rbac-service.ts` (`createRoleTemplate`, `assignStaffRole`). | Fastify admin endpoints for staff CRUD and Web Admin staff directory UI missing. |
| **ADM-006** | Provide basic operational reports. | **IMPLEMENTED** | Fastify endpoints for tender summary, voids/writeoffs, aging; UI screens in `/staff/reports/*`. | None. Financial reporting engine operational. |
| **ADM-007** | Show online payment configuration as disabled until provider approved. | **IMPLEMENTED** | DEC-006 / PAY-003 enforced; online capture disabled; sandbox mocks isolated. | None. Invariant satisfied by design. |
| **ADM-008** | Support inventory quantities and automatic stock deduction. | **DEFERRED** | V1 relies on manual 86ing availability toggle `is_available`. | Recipe-based automatic inventory deduction deferred to post-pilot. |
| **ADM-009** | Configure tenant and outlet sensitive-action approval policies and backup approvers. | **PARTIAL** | `approval_policies` table; SP-18 domain logic in `approval-service.ts`. | Fastify admin endpoints to create/modify policies and Web Admin UI missing. |
| **TEN-001** | Support manual provisioning by authorized platform operations. | **MISSING** | `platform-v1.yaml` has `{}` paths; zero `platform.routes.ts` mounted. | Platform superadmin API route module and provisioning UI missing. |
| **TEN-002** | Support self-service business registration in v1. | **BLOCKED** | Schema supports onboarding states; endpoints not implemented. | Blocked by Indian business identity verification (MCA/GSTN) and KYC regulations. |
| **TEN-003** | Apply same tenant/outlet data model and permissions to both onboarding routes. | **IMPLEMENTED** | Single canonical relational schema in `tenant.ts` used across all tenants. | None. Schema consistency verified. |
| **TEN-004** | Prevent cross-tenant data access. | **IMPLEMENTED** | PostgreSQL RLS with `NOBYPASSRLS` across all 47 tables; `app.current_tenant_id` session binding. | None. Cryptographic isolation verified across 383 DB tests. |
| **TEN-005** | Minimum secure operational mechanism for support, suspension, account recovery. | **MISSING** | `tenants.status` supports `'suspended'`; no operational route or UI. | Fastify platform route and superadmin suspension toggle UI missing. |
| **TEN-006** | Verify business identity/contact and moderate suspicious registration. | **BLOCKED** | Metadata fields exist in schema. | Blocked by external MCA/GSTN identity verification APIs and SMS DLT registration. |
| **TEN-007** | Collect SaaS subscription fees from businesses. | **DEFERRED** | Missing by design. | Deferred to commercial billing phase; pilot operates under direct agreements. |
| **PAY-001** | Keep order, bill, payment, refund, and fulfillment as distinct concepts. | **IMPLEMENTED** | Five distinct relational entities with independent state machines and append-only ledgers. | None. Core architectural boundary verified. |
| **PAY-002** | Support staff-recorded counter payments. | **IMPLEMENTED** | `POST /staff/v1/orders/:id/payments/in-person`; Cash, Card EDC, UPI; formulas $T$ and $N$. | None. Verified in `staff-payments-api.test.mjs`. |
| **PAY-003** | Keep online payment disabled until integration acceptance gates pass. | **IMPLEMENTED** | DEC-006 enforced; live capture disabled; mock sandbox isolated. | None. Invariant satisfied by design. |
| **PAY-004** | Verify online provider outcomes server-side (HMAC webhooks, idempotency, late success). | **IMPLEMENTED** | Raw-body HMAC-SHA256 signature verification; replay protection; unallocated receipt ledger. | None. Phase 2E.4B verified and frozen. |
| **SEC-001** | Enforce authorization on server for every protected operation. | **IMPLEMENTED** | Fastify preHandler hooks verify JWT audience, role permissions, and tenant context. | None. Zero client trust verified. |
| **SEC-002** | Never trust browser-supplied tenant, price, total, or payment state. | **IMPLEMENTED** | Server-side domain authority; prices resolved from database; tampering tests pass. | None. Negative security tests pass. |
| **SEC-003** | Audit sensitive operational and administrative actions. | **IMPLEMENTED** | `audit_events` and append-only ledgers record actor, action, timestamp, and before/after state. | None. Ledger immutability verified. |
| **SEC-004** | Protect secrets and personal data. | **IMPLEMENTED** | Zero secrets in repository; environment templates only; OWASP Argon2id PIN hashing. | None. Zero-credential governance verified. |
| **SEC-005** | Rate-limit and monitor abusive order/registration behavior. | **PARTIAL** | KDS operator PIN enforces 5-attempt rate-limit lockout; Fastify rate-limit plugin configured. | Order submission abuse thresholds need tuning. |
| **SEC-006** | Define backup, restore, retention, and recovery controls before production launch. | **BLOCKED** | Managed cloud infrastructure runbooks undefined. | Blocked by external hosting provider selection (VG-01/VG-03). |
| **SEC-007** | Enforce staff session timeouts, multi-device view/logout, immediate revocation. | **PARTIAL** | Supabase JWT verifier validates timestamps; database-level immediate revocation check active. | Multi-device active session viewer and remote logout UI missing. |

---

## 3. Product Owner Decision Briefs (The Three Key Decisions)

### 3.1 SP-11 — Guest Session Token Issuance

#### A. Background & What Has Already Been Formally Confirmed
The Product Owner formally approved the core customer identity and session model in Decision Sprint SP-11 (01 November 2026, confirmed in `docs/decisions/decision-status-register.md` row 88):
1. **Mandatory Customer Identity:** Every order in V1 requires customer name and mobile number (`Q-050` Answered). Anonymous ordering is superseded.
2. **Customer Callout & E-Bills:** Customer callout uses order number and customer name; e-bill links are dispatched to the customer's mobile number (`Q-050`).
3. **Customer OTP Entitlement:** Phone OTP verification is a paid Super Admin tenant entitlement. When enabled, each new order requires fresh phone verification; unverified orders never auto-merge into CRM profiles.
4. **Table Turnover Invalidation:** Table sessions enforce generational invalidation (DEC-045). When staff marks a table `Ready`, `service_contexts.context_generation` increments, invalidating all guest sessions tied to the previous generation.
5. **Order Tracking View Lifetime:** Order tracking tokens remain valid during active orders and for **24 hours post-terminal state** (`Completed`, `Rejected`, `Expired`, `Cancelled`), then permanently expire (`Q-051` Answered).
6. **Database Schema Exists:** `packages/db/src/schema/contexts.ts` already defines `guest_sessions` with `tenant_id`, `outlet_id`, `context_id`, `context_generation`, `token_hash` (SHA-256), `expires_at`, and `created_at`.
7. **QR Resolver Exists:** `services/api/src/domain/qr-resolver.ts` successfully resolves opaque tokens via `withQrBootstrapTransaction`, binds `app.current_tenant_id`, and verifies active outlet/table status.

#### B. Why `GET /customer/v1/qr/:token` Is Currently Blocked (HTTP 501)
In `services/api/src/modules/customer/customer.routes.ts` (lines 41–56), the endpoint resolves the QR context successfully but deliberately throws:
```typescript
throw new DomainError(
  'guest_session_policy_unresolved',
  'SP-11 guest session token issuance (lifetime & transport) is pending Product Owner approval.',
  501,
  { policy_dependency: 'SP-11' }
);
```
The endpoint fails closed because:
- **Lifetime Values are Provisional:** `AGENTS.md` §3.2 and `DEC-023` designate the **2-hour idle timeout** and **6-hour absolute lifetime** as candidate proposals that must not be hardcoded without formal owner sign-off.
- **Token Transport Ambiguity:** The SP-11 brief references an `HttpOnly cookie`, while OpenAPI `customer-v1.yaml` and Next.js `apps/web/src/app/customer/checkout/page.tsx` specify an `Authorization: Bearer <token>` header. Returning a 200 without a token violates OpenAPI, while inventing a transport violates governance rules.

#### C. Exact Decision Required from Product Owner
The Product Owner must approve:
1. **Token Lifetime Parameters:** Formally approve candidate values:
   - Idle Timeout: **2 hours**.
   - Absolute Maximum Lifetime: **6 hours**.
2. **Token Transport Specification:**
   - **Recommended:** Dual Transport — Return `guest_session_token` in the JSON response body (satisfying OpenAPI and allowing API clients/mobile apps to use `Authorization: Bearer <token>`) AND issue an `HttpOnly`, `SameSite=Lax`, `Secure` cookie named `asso_guest_session` for web browser sessions.
3. **Authorization to Unlock Route:** Formally authorize updating `customer.routes.ts` to generate a 256-bit cryptographically secure random token, hash it with SHA-256 into `guest_sessions.token_hash`, and return HTTP 200 with the resolved context and token.

---

### 3.2 SP-21 — Menu Modifier Hierarchy

#### A. Scope of the Modifier Model
The platform currently supports only base items with text notes (`order_lines.notes`). Real restaurant operations require structured modifier groups (e.g. "Choice of Crust", "Spice Level", "Add-on Toppings", "Cooking Temperature").

The SP-21 specification must govern:
- **Modifier Groups:** Container defining rules (e.g. "Choose Pizza Size", "Select 2 Dips").
- **Modifier Options:** Individual selections with integer-paise price deltas (e.g. "Extra Cheese" +₹50.00 / 5000 paise).
- **Selection Bounds:** `min_selections` (0 = optional, $\ge 1$ = required) and `max_selections` (1 = single-select radio, $> 1$ = multi-select checkbox).
- **Option Quantity Limits:** `max_option_quantity` (e.g. allow up to 2 portions of "Extra Sauce").
- **Add-on Pricing:** Non-negative integer paise additions (`price_paise >= 0`).
- **Context Presentation:**
  - *Customer Menu:* Accordion/modal showing required groups before enabling "Add to Cart".
  - *Staff POS:* Fast-entry modal with modifier badges and keyboard/touch toggles.
  - *KDS Display:* Explicit modifier line-items rendered beneath the parent item in amber text.
- **Historical Immutability:** Modifiers must be immutably snapshotted onto order lines upon submission. Later price edits or group deletions never mutate historical tickets, bills, or reports.

#### B. Comparison of Architectural Alternatives

```
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│                                  SP-21 ALTERNATIVES                                      │
├──────────────────────────┬─────────────────────────────┬─────────────────────────────────┤
│ Alternative 1: Flat List │ Alternative 2: Relational   │ Alternative 3: JSONB Documents  │
│ (Item Add-ons Only)      │ Master Groups (RECOMMENDED) │ (Document inside menu_items)    │
├──────────────────────────┼─────────────────────────────┼─────────────────────────────────┤
│ • Modifiers tied directly│ • Reusable groups across    │ • Schemaless JSON document in   │
│   to single menu item.   │   categories/items.         │   menu_items.modifiers.         │
│ • No reusable groups.    │ • Enforces foreign keys,    │ • Fast prototyping, but zero DB │
│ • Duplication across 50  │   RLS, and integrity.       │   referential integrity.        │
│   dishes for "Spice Level".│ • Clean immutable snapshot  │ • Fragile SQL queries for sales │
│ • Inadequate for dining. │   in order_line_modifiers.  │   mix and modifier reporting.   │
└──────────────────────────┴─────────────────────────────┴─────────────────────────────────┘
```

#### C. Recommendation: Alternative 2 (Relational Master Groups + Immutable Snapshot)
We recommend **Alternative 2**. It provides high operational reuse for restaurant owners (create "Choice of Bread" once, link to 20 sandwiches) while maintaining rigid transactional integrity:
1. `modifier_groups`: `id`, `tenant_id`, `name`, `min_selections`, `max_selections`, `is_active`.
2. `modifier_options`: `id`, `tenant_id`, `group_id`, `name`, `price_paise`, `is_available`, `sort_order`.
3. `menu_item_modifier_groups`: `tenant_id`, `menu_item_id`, `group_id`, `sort_order` (M:N link).
4. `order_line_modifiers`: Append-only snapshot recording `order_line_id`, `option_name`, `price_paise` at the instant of order release.

#### D. Workstream 1 Independence Breakdown
- **Can Be Built Independently (Scope 1A):** Menu Categories CRUD, Base Menu Items CRUD, Base Price Overrides, Manual 86ing, Outlet Settings, Business Settings.
- **Requires SP-21 Approval (Scope 1B):** Modifier tables migration, modifier admin UI, customer cart modifier selection, KDS modifier ticket snapshot.

---

### 3.3 KG-03 — QR Token Granularity and Lifecycle

#### A. Scope & Context Granularity
- **Context Granularity:** Standardized at the **Service Context level** (`service_contexts`).
  - *Dine-In Tables:* Table 1, Table 2, etc. (`context_type = 'DineIn'`, `uses_table_session = true`).
  - *Takeaway / Counters:* Pickup Counter A (`context_type = 'Counter'`, `uses_table_session = false`).
- **Token Format:** Opaque 128-bit URL-safe token stored in `qr_contexts.token`. Canonical URL format: `https://<tenant-domain>/q/<opaque-token>`.
- **Security Boundary:** Opaque tokens expose zero internal IDs. Scanned URLs never leak database keys.

#### B. Reprint and Rotation Policy Alternatives

```
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│                                   KG-03 ALTERNATIVES                                     │
├──────────────────────────┬─────────────────────────────┬─────────────────────────────────┤
│ Option A: Static Token   │ Option B: Mandatory         │ Option C: Hybrid Protected      │
│ Recovery                 │ Rotation on Reprint         │ (RECOMMENDED)                   │
├──────────────────────────┼─────────────────────────────┼─────────────────────────────────┤
│ • Reprinting Table 4     │ • Printing a new sticker    │ • Normal reprint recovers the   │
│   reuses existing token. │   revokes the old token.    │   existing static token.        │
│ • Safe for replacing one │ • Discarded stickers stop   │ • Manager can trigger explicit  │
│   damaged acrylic stand. │   working immediately.      │   "Revoke & Rotate" if QR is    │
│ • No way to revoke if    │ • Bulk reprints invalidate  │   photographed or compromised.  │
│   token is abused.       │   all live tables at once!  │ • Safe, flexible, zero chaos.   │
└──────────────────────────┴─────────────────────────────┴─────────────────────────────────┘
```

#### C. Recommendation: Option C (Hybrid Protected Token Lifecycle)
We recommend **Option C**:
- **Default Action (Reprint):** Manager clicks "Print QR Sheet" or "Reprint Table 4". The system retrieves the existing active token from `qr_contexts`. Physical stickers remain valid.
- **Exceptional Action (Revoke & Rotate):** If a QR code is photographed, shared maliciously online, or compromised, a manager with permission `settings:write` can execute "Rotate QR Token". This sets `is_revoked = true` on the old token and generates a fresh token. Old stickers fail closed with HTTP 404/410.
- **Interaction with Guest Sessions:** Even with a static QR token on Table 4, a customer who leaves the table cannot keep ordering from home. When staff turns over the table, `service_contexts.context_generation` increments (DEC-045), instantly terminating all guest sessions tied to that table visit!

#### D. Can QR Administration Proceed Before This Decision?
- **Table/Counter Creation (`service_contexts`):** YES, fully unblocked.
- **Physical QR Sticker Printing / Rotation Actions:** Gated until Option C is formally approved.

---

## 4. Reconciled Workstream 1 Breakdown

To prevent blocking the entire engineering team while policy decisions are finalized, the next workstream is decomposed into four discrete sub-scopes:

```
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│                                  WORKSTREAM 1 BREAKDOWN                                  │
├──────────────────────────┬─────────────────────────────┬─────────────────────────────────┤
│ SCOPE 1A (UNBLOCKED NOW) │ SCOPE 1B (GATED: SP-21)     │ SCOPE 1C (GATED: KG-03 & SP-11) │
│ Independent Admin Scope  │ Menu Modifiers Engine       │ Contexts & QR Administration    │
├──────────────────────────┼─────────────────────────────┼─────────────────────────────────┤
│ • Admin Shell & Nav      │ • Modifier groups schema    │ • Service context CRUD (tables) │
│ • Business/Outlet config │ • Modifier options schema   │ • QR code token generation      │
│ • Menu Categories CRUD   │ • Min/Max bounds & pricing  │ • Printable SVG/PNG sheets      │
│ • Base Menu Items CRUD   │ • Modifier Admin UI         │ • Static recovery vs rotate UI  │
│ • Base Price Overrides   │ • KDS modifier snapshot     │ • Guest session unlock (SP-11)  │
│ • Manual 86ing Toggle    │                             │                                 │
│ • Staff Directory & RBAC │                             │                                 │
│ • Approval Policy Admin  │                             │                                 │
└──────────────────────────┴─────────────────────────────┴─────────────────────────────────┘
                                   │
                                   ▼
          ┌─────────────────────────────────────────────────┐
          │ SCOPE 1D (STRICTLY FROZEN / EXTERNAL GATES)     │
          ├─────────────────────────────────────────────────┤
          │ • Statutory GST / Tax Invoices (Blocked: B-01)  │
          │ • Self-Service KYC / Registration (Blocked)     │
          │ • Production Online Payment Gateway (Disabled)  │
          │ • Customer Data Purging / DPDP (Blocked: B-06)  │
          └─────────────────────────────────────────────────┘
```

### Safe Implementation Sequence
1. **Milestone 1A (Immediate):** Implement Scope 1A (Admin Shell, Business Settings, Category/Item CRUD, Base Price Overrides, 86ing, Staff RBAC UI). Relies entirely on frozen schema; zero DDL required.
2. **Milestone 1B (Upon SP-21 Confirmation):** Apply forward-only migration for modifier tables; implement modifier admin manager and KDS modifier display.
3. **Milestone 1C (Upon KG-03 & SP-11 Confirmation):** Implement table management, QR sheet printing, and unlock `GET /customer/v1/qr/:token`.

---

## 5. Validation of Manual Localhost Readiness

Directive §5 requires an exhaustive inspection of local browser testing readiness for the eight scenarios previously reported as executable.

### 5.1 Verification Matrix for the 8 Localhost Scenarios

| Scenario | Browser Route & View Component | API Endpoints & Domain Workflow | Local Services Required | Browser-Executable vs API-Only Distinction |
|---|---|---|---|---|
| **Scenario 5: Counter Payments** | `/staff/cash-drawers`<br>`CashDrawerShiftManagementView.tsx` | `POST /staff/v1/orders/:id/payments/in-person`<br>`POST /staff/v1/cash-drawers/:id/movements` | Fastify (3001)<br>Next.js (3000)<br>Postgres/PGlite | **PARTIALLY BROWSER-EXECUTABLE:** Cash drawer shifts and pay-in/out are browser-executable. Active bill counter tender payment dialog is currently API-only (needs POS checkout modal). |
| **Scenario 6: Order Voids & Corrections** | `/staff/reconciliation`<br>`/staff/escalations`<br>`EscalationsView.tsx` | `POST /staff/v1/orders/:id/cancellations`<br>`POST /staff/v1/bills/:id/voids` | Fastify (3001)<br>Next.js (3000)<br>Postgres/PGlite | **BROWSER-EXECUTABLE:** Staff manager can review, approve, and execute void escalations directly in browser. Requires existing open bill in DB. |
| **Scenario 7: KDS Device Pairing & PIN** | `/staff/kds/devices`<br>`KdsDevicePairingView.tsx`<br>`OperatorPinPad.tsx` | `POST /staff/v1/kds/devices/pair`<br>`POST /staff/v1/kds/auth/operator-pin` | Fastify (3001)<br>Next.js (3000)<br>Postgres/PGlite | **FULLY BROWSER-EXECUTABLE:** Complete device pairing flow, touch keypad PIN entry, Argon2id verification, and 5-attempt rate-limit lockout operate in browser. |
| **Scenario 8: Kitchen Station Prep** | `/staff/kds/[stationId]`<br>`KdsDisplayView.tsx`<br>`KdsTicketCard.tsx` | `GET /staff/v1/kds/stations/:id/tickets`<br>`POST /staff/v1/kds/tickets/:id/bump` | Fastify (3001)<br>Next.js (3000)<br>Postgres/PGlite | **FULLY BROWSER-EXECUTABLE:** Active queue rendering, elapsed timers, and single-tap bumping (New → Prep → Ready) operate in browser. Requires seeded tickets. |
| **Scenario 9: Expediter Handover** | `/staff/kds`<br>`KdsDisplayView.tsx` (EXPEDITER) | `GET /staff/v1/kds/orders`<br>`POST /staff/v1/kds/orders/:id/handover` | Fastify (3001)<br>Next.js (3000)<br>Postgres/PGlite | **FULLY BROWSER-EXECUTABLE:** Multi-station consolidated tickets, ready aggregation, and handover bump operate in browser. Requires seeded tickets. |
| **Scenario 10: Kitchen Waste & Re-Cook** | `/staff/kds/[stationId]`<br>`KdsWasteModal.tsx` | `POST /staff/v1/kds/tickets/:id/cancel-item` | Fastify (3001)<br>Next.js (3000)<br>Postgres/PGlite | **FULLY BROWSER-EXECUTABLE:** Item action modal with 6-stage waste dropdown, reason selector, quantity, and re-cook toggle operates in browser. |
| **Scenario 12: Cash Drawer & Day Close** | `/staff/cash-drawers`<br>`/staff/day-close`<br>`BusinessDayCloseView.tsx` | `POST /staff/v1/cash-drawers/:id/close-shift`<br>`POST /staff/v1/business-day/close` | Fastify (3001)<br>Next.js (3000)<br>Postgres/PGlite | **FULLY BROWSER-EXECUTABLE:** Opening float, shift count denominations, 3-tier variance detection, and 04:00 AM cutoff day-close operate in browser. |
| **Scenario 13: Financial Reports** | `/staff/reports/voids-writeoffs`<br>`/staff/reports/unallocated-receipts` | `GET /staff/v1/reports/pos-tender-summary`<br>`GET /staff/v1/reports/void-writeoff-summary` | Fastify (3001)<br>Next.js (3000)<br>Postgres/PGlite | **FULLY BROWSER-EXECUTABLE:** Tabular operational reports with audit aggregations render and filter directly in browser. |

---

### 5.2 Local Environment Startup Commands & Missing Prerequisites

#### A. Actual Startup Commands & Ports
- **Fastify API Server:** Port `3001`
  - Command: `npx tsx services/api/src/server.ts` (or `npm run dev:api`)
  - Health Endpoint: `http://localhost:3001/health`
- **Next.js Web Frontend:** Port `3000`
  - Command: `npm run dev` (from root or `cd apps/web && npm run dev`)
  - Access URL: `http://localhost:3000`

#### B. The Missing Local Prerequisite: PGlite Localhost Runner & Seed Fixtures
The development environment operates without Docker, Homebrew, or a system PostgreSQL service.
When Fastify starts standalone (`services/api/src/server.ts`), line 44 checks `process.env.APP_DATABASE_URL` and fails closed if undefined.

To execute manual browser testing on localhost without violating environment boundaries:
1. **Local Persistent PGlite Dev Runner (`scripts/dev-server-pglite.ts`):** Fastify must be started using an embedded PGlite instance running against a local directory (`.pglite-dev/`) with migrations 0000–0024 applied.
2. **Deterministic Seed Script (`scripts/seed-localhost-demo.ts`):** Must seed:
   - Tenant: "The Grand Bistro" (`11111111-1111-1111-1111-111111111111`).
   - Outlet: "Main Dining" (`11111111-1111-1111-1111-111111111111`).
   - Kitchen Stations: "Tandoor Station" and "Curry Station".
   - Staff Profile: "Manager Alice" with PIN `1234` (OWASP Argon2id) and JWT session token matching `StaffContext.tsx`.
   - Cash Drawer: Open drawer with ₹5,000 float.
   - Active Orders/Tickets: 2 live kitchen tickets in preparation.

*Concurrency Notice:* As established in Directive §6, single-process PGlite provides 100% SQL and RLS fidelity for interactive manual browser testing, but does not prove multi-connection PostgreSQL concurrency (CTS-17..31), which remains an external release gate.

---

## 6. Corrected Dependency-Aware Implementation Roadmap

```mermaid
flowchart TD
    classDef unblocked fill:#d4edda,stroke:#28a745,color:#155724;
    classDef gated fill:#fff3cd,stroke:#ffc107,color:#856404;
    classDef frozen fill:#f8d7da,stroke:#dc3545,color:#721c24;

    M1["1. Independent Admin Features (Scope 1A)<br>• Business & Outlet Settings<br>• Menu Categories & Base Items CRUD<br>• Base Price Overrides & 86ing Toggle<br>• Staff RBAC & Approval Policies"]:::unblocked
    
    D_SP21{"PO Decision:<br>SP-21 Modifiers"}:::gated
    D_KG03{"PO Decision:<br>KG-03 QR Lifecycle"}:::gated
    D_SP11{"PO Decision:<br>SP-11 Guest Session"}:::gated

    M2["2. SP-21 Menu Modifiers Engine (Scope 1B)<br>• Modifier Groups & Options Migration<br>• Selection Bounds & Paise Add-ons<br>• Modifier Admin UI & KDS Display"]:::gated
    
    M3["3. KG-03 QR & Context Admin (Scope 1C)<br>• Table & Counter Context CRUD<br>• QR Generation & Printable Sheets<br>• Static Recovery vs Revocation"]:::gated

    M4["4. SP-11 Customer QR Journey<br>• Unlock GET /customer/v1/qr/:token<br>• Customer Menu Catalog & Cart UI<br>• Live Status & E-Bill View"]:::gated

    M5["5. Remaining POS & Floor Operations<br>• Counter POS Order-Taking UI<br>• Visual Table Grid & Bill Split/Merge<br>• Walk-in Customer Capture"]:::unblocked

    M6["6. Full Localhost Restaurant Simulation<br>• End-to-End Browser Walkthrough (18 Scenarios)<br>• Open-to-Close Shift & Day Close"]:::unblocked

    M7["7. Phase 2 Exit-Gate Review<br>• CTS-17..31 Real Postgres Concurrency Drill<br>• Headless Browser Staging Smoke Suite"]:::gated

    M8["8. Phase 3 Hardening & Pilot Readiness<br>• CA Statutory Tax Review (B-01)<br>• Production Online Payments (DEC-006)<br>• Pilot Restaurant Launch"]:::frozen

    M1 --> D_SP21
    M1 --> D_KG03
    D_SP21 --> M2
    D_KG03 --> M3
    M3 --> D_SP11
    D_SP11 --> M4
    M2 --> M4
    M4 --> M5
    M5 --> M6
    M6 --> M7
    M7 --> M8
```

### Detailed Sequence:
1. **Milestone 1 — Independent Administration (Scope 1A):** Build the admin shell, outlet parameters, category/item CRUD, base price overrides, 86ing, and staff/policy management. Completely unblocked.
2. **Milestone 2 — SP-21 Menu Modifiers Engine (Scope 1B):** Apply modifier tables migration, add modifier group rules, add-on pricing, and KDS ticket rendering. Gated by SP-21.
3. **Milestone 3 — KG-03 QR Administration (Scope 1C):** Table/counter CRUD, QR sheet generation, and rotation rules. Gated by KG-03.
4. **Milestone 4 — SP-11 Customer QR Experience:** Unlock `GET /qr/:token`, customer menu browsing, modifier selection, cart, and live order tracking. Gated by SP-11.
5. **Milestone 5 — POS Counter & Table Operations:** Staff counter order-taking interface, table grid, bill split/merge UI.
6. **Milestone 6 — Full Localhost Restaurant Walkthrough:** Comprehensive open-to-close manual acceptance covering all 18 scenarios on localhost.
7. **Milestone 7 — Phase 2 Exit Gate Review:** External validation gates (CTS-17..31 real multi-threaded Postgres concurrency drill, Playwright staging smoke).
8. **Milestone 8 — Phase 3 Hardening & Pilot Readiness:** Final statutory tax sign-off (B-01), production merchant onboarding, and pilot deployment.

---

## 7. Actionable Product Owner Decisions Required

To authorize engineering execution for the upcoming milestones, the Product Owner is requested to confirm the following three decisions:

### Decision 1: SP-11 Guest Session Token Specification
- **Question 1A (Lifetime):** Approve the candidate guest session lifetimes: **2-hour idle timeout** and **6-hour absolute maximum lifetime**?
- **Question 1B (Transport):** Approve the dual transport mechanism: Return `guest_session_token` in the JSON response body (for API clients/headers) and set an `HttpOnly`, `SameSite=Lax`, `Secure` cookie for web browsers?
- **Question 1C (Route Unlock):** Authorize unlocking `GET /customer/v1/qr/:token` from HTTP 501 to active token issuance upon confirmation?

### Decision 2: SP-21 Menu Modifier Hierarchy Model
- **Question 2A (Model Architecture):** Approve **Alternative 2** (Relational Master Groups + M:N Item Associations + Append-Only Order Line Modifier Snapshots)?
- **Question 2B (Pricing & Quantities):** Approve non-negative integer paise add-ons (`price_paise >= 0`), selection bounds (`min_selections`, `max_selections`), and per-option quantity limits?

### Decision 3: KG-03 QR Token Granularity & Lifecycle
- **Question 3A (Granularity):** Confirm QR tokens map to the **Service Context level** (`service_contexts` for tables and counters)?
- **Question 3B (Reprint & Revocation):** Approve **Option C (Hybrid Protected)**: Standard reprints recover the existing static token; manager with `settings:write` can explicitly trigger "Revoke & Rotate" to invalidate compromised QR codes?

---

*This document completes the post-Phase 2F audit reconciliation and decision brief. Antigravity stands ready to begin Milestone 1 (Scope 1A: Independent Administration Features) immediately upon Product Owner authorization.*

