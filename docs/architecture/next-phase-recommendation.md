# Next-Phase Recommendation: Phase 2F — Kitchen Display System (KDS), Station Routing & Fulfillment

**Document ID:** `NEXT-PHASE-RECOMMENDATION-2F`  
**Authorizing Directive:** `PO-DIR-2E.5-FORMAL-CLOSURE-01`  
**Authority:** Product Owner  
**Project:** ASSO QR Order  
**Previous Phase:** Phase 2E.5 — Reconciliation, Reporting & Business-Day Close (CLOSED & FROZEN)  
**Proposed Phase:** Phase 2F — Kitchen Display System (KDS), Station Routing & Fulfillment  
**Date:** 10 November 2026  
**Status:** **PROPOSED — GATED ON PRODUCT OWNER DECISION SPRINT**  
**Classification:** **READY FOR PRODUCT OWNER DISCOVERY SPRINT**  

---

## 1. Executive Summary & Canonical Roadmap Context

With the formal closure and baseline freeze of Phase 2E.5 (`PHASE-2E.5-CLOSURE-RECORD`), the entire Phase 2E financial engine—comprising core financial ledgers (2E.1), multi-tender intake & reference registry (2E.2), bill settlement & turnover (2E.3), financial corrections & receipt partial refunds (2E.4A-1), pay-first holds & webhook recovery (2E.4B), replacement orders & reversals (2E.4A-2), and reconciliation, cash drawers & business-day close (2E.5)—is **100% complete across 626 certified automated tests**.

According to the canonical project roadmap established in:
- **Project Blueprint v0.2 (§10 — Delivery Phases):** "Phase 2: One vertical slice using the approved domain model — payment correctness from the first slice."
- **PRD v1 Draft (§13 — Release Phases):** "Phase 2 — Complete restaurant operating journey: Business/outlet setup, menu administration, POS orders and counter-payment recording, **KDS stations and item-level state flow (Phase 2F / KDS-001..020)**, staff roles, sensitive action audits, agreed bill rules."
- **PRD v1 Draft (§13 — Phase 2 Exit Gate):** *"A simulated shift can be completed end to end with documented order, payment, cancellation, and fulfillment behavior."*

Fulfillment is the single remaining pillar required to close the operational loop of the Phase 2 Restaurant Operating Journey.

---

## 2. Evaluation of Roadmap Candidates

Following the completion of Phase 2E.5, four workstream candidates were systematically evaluated against project dependencies, blockers, and architecture readiness:

| Workstream Candidate | Roadmap Position | Architectural & Policy Prerequisites | Dependency & Blocker Analysis | Recommendation |
| :--- | :--- | :--- | :--- | :---: |
| **1. KDS Station Routing & Fulfillment (Phase 2F)** | PRD §13 (Phase 2 Candidate Deliverable; KDS-001..020) | Order intake (2B) complete; staff RBAC (SP-18) complete; settlement gate (2E.3) in place. | **Zero External Blockers.** Completely decoupled from CA tax rules (B-01), live payment gateways, and cloud hosting. Operates on internal released orders. Directly satisfies the Phase 2 exit gate. | **RECOMMENDED FOR NEXT PHASE** |
| **2. Menu & Modifier Catalog Administration** | PRD §8.4 (ADM-001..004); Phase 2C expansion | Base menu and outlet price overrides verified in Phase 2D.2. | Low urgency. Basic menu catalog is already operational for order placement and pricing. Modifiers and category management expand back-office tooling but do not unlock missing restaurant workflows. | **DEFER (Post-Phase 2F)** |
| **3. Merchant Onboarding & Self-Service Hierarchy** | PRD §8.5 (TEN-001..006); Blueprint §7 | Tenant & outlet schemas exist; staff users operational under SP-01A. | **Heavily Blocked.** Self-service onboarding requires statutory tax profile registration (B-01 / KG-04 blocked on CA counsel), India DPDP privacy terms (B-06), and live payment merchant underwriting. | **BLOCKED ON EXTERNAL GATES** |
| **4. Phase 3 Hardening & Pilot Readiness** | Blueprint §10; PRD §13 (Phase 3 Hardening) | Phase 2 complete shift; multi-connection PostgreSQL staging; cloud hosting. | **Premature.** PRD §13 mandates that Phase 3 begins only after Phase 2 fulfillment is complete. Furthermore, multi-connection CTS-17 to CTS-31 testing requires external staging environment provisioning. | **GATED ON PHASE 2 COMPLETION** |

### Strategic Recommendation:
**Phase 2F (Kitchen Display System, Station Routing & Fulfillment)** is the only candidate that directly completes the Phase 2 Restaurant Operating Journey, unblocks natural order completion for bill settlement, and operates with zero external legal or infrastructure blockers.

---

## 3. Business Objective & Operational Scope (Phase 2F)

In a restaurant operating environment, order intake and billing are ineffective if kitchen preparation cannot execute reliably. Today, orders transition from `AwaitingStaffAcceptance` / `AwaitingPayment` to `Released`. However:
1. **Missing Fulfillment Engine:** Once an order is `Released`, there is no domain mechanism to route distinct items to dedicated kitchen stations (e.g. Bar, Grill, Pantry, Hot Kitchen, Expediter).
2. **Missing Order Completion Derivation:** In `settlement-service.ts`, bill settlement strictly enforces that all orders on a bill must be in approved terminal states (`Completed`, `Cancelled`, `Rejected`, `Expired`). Currently, `Completed` can only be simulated; there is no kitchen ticket progression to derive order completion natively.
3. **Missing Cancellation Waste Tracking:** When an order is cancelled or modified (Phase 2D.1, 2E.4A-2 Decision C2), kitchen displays must immediately surface visual alerts ("DO NOT COOK") and track whether ingredients were already wasted (Q-031).

Phase 2F bridges the gap between order release and food handover.

---

## 4. Proposed Features & Domain Operations

Phase 2F will establish the kitchen fulfillment engine in `services/api/src/domain/kitchen-service.ts` and forward-only database migration `0024_kitchen_stations_and_tickets.sql`:

```mermaid
flowchart TD
    OrderReleased["Order Released (QR / POS / Pay-First)"] --> TicketRouter["Kitchen Ticket Router (kitchen-service.ts)"]
    TicketRouter --> Station1["Station 1: Hot Kitchen (Grill / Fryer)"]
    TicketRouter --> Station2["Station 2: Pantry / Salad Station"]
    TicketRouter --> Station3["Station 3: Bar / Beverage Station"]
    
    Station1 --> Cook1["Cook: New -> Preparing -> Ready"]
    Station2 --> Cook2["Cook: New -> Preparing -> Ready"]
    Station3 --> Cook3["Bartender: New -> Preparing -> Ready"]
    
    Cook1 --> Expediter["Expediter / Runner Station: Consolidated Ready"]
    Cook2 --> Expediter
    Cook3 --> Expediter
    
    Expediter --> Handover["HandedOver to Customer / Server"]
    Handover --> OrderCompleted["Order Status Derived -> Completed"]
    OrderCompleted --> BillSettlement["Bill Settlement Unlocked (N = T)"]
```

### 4.1 Station Configuration & Routing Engine
- **Kitchen Stations Table (`kitchen_stations`):** Scoped by `(tenant_id, outlet_id)`. Defines operational preparation stations (e.g. `GRILL`, `BAR`, `PANTRY`, `EXPEDITER`) with display names, active toggles, and station sorting orders.
- **Menu Item Station Routing (`menu_item_station_routes`):** Maps `menu_item_id` to default `station_id` with optional outlet-specific routing overrides. Items without explicit routing route to the primary outlet kitchen station.

### 4.2 Ticket Generation on Order Release
- When an order transitions to `Released` (via `acceptStaffOrderAtomic`, `payFirstOrderAtomic`, or POS order creation), the system atomically generates:
  - **`kitchen_tickets`:** One ticket per distinct station assigned to the order's items. Scoped by `(tenant_id, outlet_id, order_id, station_id)`.
  - **`kitchen_ticket_items`:** Item lines snapshotting `item_name`, `quantity`, `customer_notes`, and station status.
- Preserves sequential daily order number (`#001`, `#002`) and table/context details prominently for kitchen display.

### 4.3 Canonical Ticket State Machine & Order Completion Derivation
- **Ticket State Progression:**
  $$\mathbf{New} \longrightarrow \mathbf{Preparing} \longrightarrow \mathbf{Ready} \longrightarrow \mathbf{HandedOver}$$
- **Atomic Order Completion:**
  When all active station tickets for an order reach `HandedOver`, the domain engine atomically transitions `orders.status` from `Released` to `Completed` with `terminal_at = now()`. This natively satisfies the bill settlement prerequisite (`settleBillOperation`) without artificial status overrides.
- **Ticket Recall / Revert:** Supports controlled supervisor/cook recall (`Ready` $\rightarrow$ `Preparing`) prior to final customer handover.

### 4.4 Kitchen Cancellation Alerts & Waste Tracking (Q-031)
- When an order is cancelled before fulfillment (Phase 2D.1, 2E.4A-2 Decision C2):
  - Station tickets transition to `Cancelled`.
  - Visual alert ("DO NOT COOK - ORDER CANCELLED") is broadcast to active station screens.
  - Staff records preparation waste status (`PREP_NOT_STARTED` vs `INGREDIENTS_WASTED`).

### 4.5 Resilient Retrieval & Polling Catch-Up
- Adheres to Blueprint §4 Rule 9: *The database is the sole source of truth; realtime messages are notifications to refetch state.*
- `GET /staff/v1/kitchen/stations/:stationId/tickets` supports state recovery, filtered by station, with `since_cursor` incremental polling.

### 4.6 Next.js Staff KDS Presentation Components (`apps/web`)
- Touch-friendly, high-contrast, responsive KDS interface:
  - Station preparation view with color-coded elapsed time indicators.
  - Multi-ticket bump / state transition actions.
  - Expediter overview screen consolidating all items across all stations for an order.
  - Strict client boundary: components consume `@asso/api-client` with zero direct database queries.

---

## 5. Existing Architectural Invariants Reused

Phase 2F leverages the mature foundational infrastructure without refactoring existing services:

| Architecture Invariant | Documented Source | Reuse in Phase 2F |
| :--- | :--- | :--- |
| **Top-Down Lock Hierarchy** | ARCH-REV-2E-SUPP-20261104 | Ticket generation acquires locks after `orders` (Rank 4). Tickets occupy Rank 5, maintaining zero deadlock risk. |
| **Database Time Authority** | DEC-016, DEC-038 | Elapsed cooking times, timestamps, and ticket transitions use `clock_timestamp()` from PostgreSQL. |
| **Append-Only Event Ledger** | Migrations 0014–0023 | Sensitive kitchen cancellations and ticket recalls emit immutable records in `kitchen_ticket_events` (SQLSTATE `55000`). |
| **Strict RLS Tenant Isolation** | Blueprint §4, AGENTS.md §2.5 | All kitchen tables enforce `FORCE ROW LEVEL SECURITY` with composite keys `(tenant_id, outlet_id)`. |
| **Staff Role Matrix (SP-18)** | SP-18, DEC-027 | Grants `kds.station.view` and `kds.station.bump` to `Kitchen` and `Server` roles; `kds.station.recall` to `ShiftSupervisor` and `RestaurantManager`. |
| **Next.js Client Boundary** | AGENTS.md §2.1, Blueprint §4 | KDS views in `apps/web` communicate exclusively via `@asso/api-client` over HTTP; zero direct DB access. |

---

## 6. Required Product Owner Decisions (PO-SPRINT-2F-DISCOVERY-01)

Implementation should not begin until the Product Owner confirms four operational choices in a focused discovery sprint:

| Decision ID | Open Topic | Options Available | Recommended Selection |
| :--- | :--- | :--- | :--- |
| **SP-20 Choice 20.1** | Station Routing Granularity | **Option A:** Strict item-to-station mapping with category fallback.<br>**Option B:** Flat kitchen display without station routing (all items to one screen). | **Option A:** Necessary for restaurants operating separate hot kitchen and bar stations. |
| **SP-20 Choice 20.2** | Handover Authority Model | **Option A:** Station cook marks `HandedOver` directly.<br>**Option B:** Dedicated Expediter / Runner marks `HandedOver` after all stations are `Ready`. | **Option B with Cook Fallback:** Expediter model for full venues; single-station venues allow cook bump to complete order. |
| **SP-20 Choice 20.3** | Kitchen Cancellation Waste Policy (Q-031) | **Option A:** Cancellation requires cook acknowledgement with waste status (`WASTED` vs `NOT_STARTED`).<br>**Option B:** Silent automatic ticket deletion upon order cancellation. | **Option A:** Essential for food-cost control and audit trail. |
| **SP-20 Choice 20.4** | KDS Display Device Authentication | **Option A:** Station-specific device token / service account.<br>**Option B:** Personal staff login with assigned operational role (`Kitchen`). | **Option B:** Reuses existing SP-18 staff user model without introducing complex hardware token mechanisms in V1. |

---

## 7. Recommended Implementation Sequence

Once authorized by the Product Owner:

```mermaid
flowchart TD
    Step1["Step 1: Product Owner Decision Sprint (PO-SPRINT-2F-DISCOVERY-01)"]
    Step2["Step 2: Architecture Spec & Forward-Only Migration 0024 (kitchen_stations, kitchen_tickets)"]
    Step3["Step 3: Domain Kitchen Service & Order Completion Engine (kitchen-service.ts)"]
    Step4["Step 4: Fastify API Route Modules & OpenAPI Specifications (staff-v1.yaml)"]
    Step5["Step 5: API Client Bridge & Next.js Staff KDS Views (apps/web)"]
    Step6["Step 6: Automated PGlite Suite (Suite 29) & Fastify KDS Integration Tests"]
    Step7["Step 7: Verification Audit & Product Owner Phase Closure"]

    Step1 --> Step2 --> Step3 --> Step4 --> Step5 --> Step6 --> Step7
```

---

## 8. Definition of Done & Acceptance Criteria

Phase 2F will be considered complete when:
1. Releasing an order (QR, POS, or Pay-First) atomically generates `kitchen_tickets` and `kitchen_ticket_items` routed to correct stations.
2. Kitchen station tickets progress through `New` $\rightarrow$ `Preparing` $\rightarrow$ `Ready` $\rightarrow$ `HandedOver` with state persisted in PostgreSQL.
3. Marking all station tickets `HandedOver` automatically transitions `orders.status` to `Completed`, unlocking bill settlement.
4. Pre-fulfillment order cancellation broadcasts `Cancelled` status to affected kitchen tickets and records waste attribution.
5. Forward-only Migration `0024` applies cleanly with forced RLS and SQLSTATE `55000` triggers on ticket history.
6. Responsive, touch-friendly KDS views are mounted in `apps/web/src/app/staff/kds/` adhering to strict presentation boundaries.
7. Automated test suite passes 100% across PGlite DB suite, Fastify API tests, and frontend integration tests, preserving all 626 existing tests without regressions.

---

## 9. Recommendation Sign-Off

I formally recommend that the Product Owner initiate:

$$\mathbf{PO-SPRINT-2F-DISCOVERY-01}$$

to review and approve the four operational fulfillment decisions (SP-20 Choices 20.1–20.4). Upon Product Owner approval, Phase 2F will transition to **READY FOR PRODUCT OWNER IMPLEMENTATION AUTHORIZATION**.
