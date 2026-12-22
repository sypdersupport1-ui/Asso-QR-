# Phase 2F — Kitchen Display System (KDS): Implementation Plan & Work Breakdown

**Document ID:** `PHASE-2F-IMPLEMENTATION-PLAN`  
**Directive Authority:** `PO-DIR-2F-QUANTITY-AND-BILLING-FINAL-CORRECTION-01` (Baseline: `PO-DIR-2F-FINAL-DESIGN-RECONCILIATION-01`, `PO-DIR-2F-PRODUCT-DECISIONS-AND-FINALIZATION-01`, `PO-DIR-2F-DISCOVERY-ARCHITECTURE-CORRECTION-01`, `PO-SPRINT-2F-DISCOVERY-01`)  
**Project:** ASSO QR Order  
**Phase:** 2F — Kitchen Display System (KDS), Station Routing & Fulfillment  
**Authority:** Product Owner / Senior Systems Architect  
**Date:** 10 November 2026  
**Status:** **PRODUCT OWNER RECONCILED — IMPLEMENTATION PLAN (Implementation Gated)**  
**Physical Code Mutations:** **LOCKED (Zero schema or domain changes permitted until PO Implementation Directive is issued)**  

---

## 1. Executive Summary & Gating Protocol

This document establishes the comprehensive, staged engineering plan for **Phase 2F (Kitchen Display System, Station Routing & Fulfillment)**.

### Strict Governance Rules:
1. **Phase 2E Frozen Baseline Preserved:** Historical migrations `0000` through `0023` and financial services (`payment-service.ts`, `settlement-service.ts`, `reconciliation-service.ts`, `cash-drawer-service.ts`) remain completely untouched.
2. **Zero Premature Code Changes:** No physical migration files, domain code, API routes, or React components shall be created or modified until the Product Owner explicitly issues an Implementation Directive (e.g. `PO-DIR-2F-IMPLEMENTATION-01`).
3. **Additive Architecture:** All schema modifications use forward-only Drizzle migration `0024_kitchen_stations_and_tickets.sql`.
4. **Test Regressions Strictly Prohibited:** All 626 certified automated tests from Phase 2E.5 must continue to pass cleanly alongside new Phase 2F test suites.

---

## 2. Staged Work Breakdown Structure (WBS)

Phase 2F implementation is structured into seven (7) sequential engineering stages:

```mermaid
flowchart TD
    Stage1["Stage 1: Forward-Only Migration 0024 (Database Foundation & RLS)"]
    Stage2["Stage 2: Domain Kitchen Service & Routing Engine (kitchen-service.ts)"]
    Stage3["Stage 3: Order Release Hook Integration (Atomic Ticket Generation)"]
    Stage4["Stage 4: Fastify API Route Adapters & Authenticated Fetch Event Stream"]
    Stage5["Stage 5: API Client Bridge & Next.js Staff KDS Presentation Layer"]
    Stage6["Stage 6: Automated Test Verification (DB Suite 29, API Suite 10, Frontend)"]
    Stage7["Stage 7: Final Financial & Fulfillment Integrity Audit (PO Closure)"]

    Stage1 --> Stage2 --> Stage3 --> Stage4 --> Stage5 --> Stage6 --> Stage7
```

---

### Stage 1: Forward-Only Database Migration 0024
**Target File:** `packages/db/migrations/0024_kitchen_stations_and_tickets.sql` & `packages/db/src/schema/kitchen.ts`

- Author forward-only migration defining:
  - `kitchen_stations`: Physical preparation and expediter stations scoped to `(tenant_id, outlet_id)`.
  - `outlets.primary_kitchen_station_id`: Mandatory fallback routing station foreign key.
  - `menu_item_station_routes`: Explicit item-to-station routing.
  - `menu_category_station_routes`: Category-level fallback routing.
  - `kitchen_tickets`: Order-bound station preparation tickets with daily sequence numbering and rush flags (Rank 7 Locks).
  - `kitchen_ticket_items`: Line items bound to station tickets (Rank 8 Locks), enforcing the **Commercial Quantity Conservation Law** via distinct integer columns (`ordered_quantity`, `prepared_quantity`, `handed_over_quantity`, `cancelled_quantity`, `awaiting_fulfillment_quantity`) and database check constraint `chk_ticket_items_quantity_conservation` (`ordered_quantity = handed_over_quantity + cancelled_quantity + awaiting_fulfillment_quantity`).
  - `kitchen_station_event_cursors`: Dedicated per-station commit-ordered sequence cursor table `(tenant_id, outlet_id, station_id, last_sequence, updated_at)` with primary key `(tenant_id, outlet_id, station_id)` (Rank 9 Locks). Row-locked inside event transactions to guarantee gapless, commit-ordered streams.
  - `kitchen_ticket_events`: Append-only audit ledger with `station_id UUID NOT NULL` and `station_sequence BIGINT NOT NULL`, with unique composite constraint `(tenant_id, outlet_id, station_id, station_sequence)`, guarded by SQLSTATE `55000` anti-tamper trigger.
  - `kitchen_waste_records`: Operational shrinkage ledger tracking physical food loss independently from commercial line items, supporting multiple preparation attempts and culinary re-cooks across the approved Six-Stage Waste Matrix (SP-20.3 / Q-031) with mandatory provenance fields (`order_id`, `order_line_id`, `ticket_id`, `ticket_item_id`, `wasted_quantity`, `waste_stage`, `waste_reason_code`, `reported_by_staff_id`).
  - `kds_device_tokens`: Secure station-scoped device pairings with SHA-256 token hashing.
  - `staff_operator_credentials`: Argon2id PIN hashes, failed attempt counters, and 15-minute lockouts for fast touch-screen operator authentication (SP-20.4).
  - `bill_adjustments` schema extension (Q-091 Option B): Preferred forward-only typed auditable columns `target_order_line_id UUID NULL REFERENCES order_lines(id)` and `unserved_quantity INTEGER NULL CHECK (unserved_quantity > 0)`.
- Enforce `FORCE ROW LEVEL SECURITY` across all nine tables with fail-closed tenant isolation.
- Grant least-privilege `SELECT, INSERT, UPDATE` on operational tables and `SELECT, INSERT` (no update/delete) on event ledgers to `asso_app_user`.
- Update Drizzle metadata journal `_journal.json` to index 24.

---

### Stage 2: Domain Kitchen Service & Routing Engine
**Target File:** `services/api/src/domain/kitchen-service.ts` & `services/api/src/domain/types.ts`

Implement pure, testable domain operations with zero Fastify runtime dependencies, enforcing the 6-step monotonic lock protocol (**Pre-lookup $\rightarrow$ Rank 4 Order Lock $\rightarrow$ Rank 7 Ticket Lock $\rightarrow$ Rank 8 Item Lock $\rightarrow$ Rank 9 Station Cursor Lock $\rightarrow$ Revalidate, Mutate & Emit Event**):
1. `resolveItemStation`: Implements the 3-tier precedence routing engine (Item Override $\rightarrow$ Category Fallback $\rightarrow$ Outlet Primary Default). Fails closed with HTTP 422 `unroutable_kitchen_item` if unmapped. Modifiers inherit parent station routing and do not introduce separate commercial quantities.
2. `createKitchenTicketsForOrder`: Generates distinct station tickets and snapshots line items atomically under Rank 4 order lock, inserts Rank 7 tickets and Rank 8 items, locks Rank 9 station cursors (sorted by `station_id` UUID ASC), advances sequences, and emits creation events.
3. `bumpKitchenTicketOperation`: Validates state progression (`New` $\rightarrow$ `Preparing` $\rightarrow$ `Ready`) under Rank 4 and Rank 7 locks, records operator attribution, updates item quantity buckets ($Q_{\text{prepared}}$ bounded by $0 \le Q_{\text{prepared}} \le Q_{\text{awaiting}}$), advances station cursor at Rank 9, and logs an immutable audit event.
4. `handoverKitchenTicketOperation`:
   - Validates caller authority (`kds.handover.execute`). Supports both `EXPEDITER_CONTROLLED` (default) and `STATION_DIRECT` modes.
   - Advances item $Q_{\text{handed\_over}}$ and updates ticket status to `HandedOver`.
   - Evaluates authoritative derived order completion formula under Rank 4 lock:
     * `Completed`: Aggregate across all order items has $\sum Q_{\text{handed\_over}} > 0$ and $\sum Q_{\text{awaiting\_fulfillment}} = 0$.
     * `Cancelled`: Aggregate across all order items has $\sum Q_{\text{handed\_over}} = 0$, $\sum Q_{\text{awaiting\_fulfillment}} = 0$, and $\sum Q_{\text{cancelled}} = \sum Q_{\text{ordered}}$.
     * `Released`: Any item remains with $\sum Q_{\text{awaiting\_fulfillment}} > 0$.
     * Invariant: All-waste orders derive `Cancelled`, NEVER `Completed`.
5. `recallKitchenTicketOperation`: Allows supervisors to recall `Ready` tickets back to `Preparing` for culinary rework with mandatory reason notes.
6. `logKitchenWasteOperation`: Logs physical food loss during preparation or ready state without cancelling the commercial item, enabling cooks to re-fire replacement items (demonstrated in 1-burger, 1-wasted-patty, 1-replacement scenario).
7. `cancelKitchenTicketsOperation`: Implements fine-grained item- and quantity-level cancellation and the Six-Stage Waste Matrix (SP-20.3), updating commercial quantity buckets ($Q_{\text{cancelled}}$ incremented, $Q_{\text{awaiting}}$ decremented), flashing alerts to line cooks, advances station cursors at Rank 9, and logs physical food loss in `kitchen_waste_records`. Handed-over items are strictly rejected (HTTP 409 `item_already_handed_over`).
8. `financialDecoupling & BillingSubpolicy`: Adheres to strict financial separation. Operational waste records do not modify ledgers, payments, or drawer shifts, and never directly decrement `bills.subtotal_paise` or payable total $T$. Implements PO Recommended Direction (Option B — Explicit Staff Bill Adjustment) across the documented 6-phase lifecycle: cashier/supervisor explicitly applies approved bill adjustment before settlement using preferred typed columns `target_order_line_id` and `unserved_quantity`; permissions not broadened; kitchen roles barred from ledgers.
9. `listStationTicketsOperation`: High-performance query filtering active tickets for a station with monotonic commit-ordered sequence cursor (`since_sequence`) catch-up.
10. `listExpediterOrdersOperation`: Consolidated multi-station order view for pass/expediter screens.
11. `authenticateOperatorPinOperation`: Validates 4-6 digit operator PIN against Argon2id hash with 5-attempt brute force protection (15-minute lockout).

---

### Stage 3: Order Release Hook Integration
**Target Files:**
- `services/api/src/domain/staff-order-service.ts` (`acceptStaffOrderAtomic`)
- `services/api/src/domain/pay-first-service.ts` (`processPaymentWebhookAtomic` / `payFirstOrderOperation`)
- `services/api/src/domain/payment-service.ts` (`resolveExternalReceiptToOrderOperation`)

Connect order release to the kitchen ticket generator:
- Within the existing atomic transaction block, immediately after updating `orders.status = 'Released'`, invoke `createKitchenTicketsForOrder(tx, tenantId, outletId, orderId)`.
- Enforce the canonical monotonic global lock order: Rank 1 Context $\rightarrow$ Rank 2 Session $\rightarrow$ Rank 3 Bill $\rightarrow$ Rank 4 Order $\rightarrow$ **insert Rank 7 Kitchen Tickets** $\rightarrow$ **insert Rank 8 Kitchen Ticket Items** $\rightarrow$ **lock Rank 9 Station Cursors (sorted UUID ASC)** $\rightarrow$ **insert `kitchen_ticket_events`**.
- Guarantee that if ticket generation fails (e.g. unroutable item without primary station), the entire release transaction rolls back cleanly without leaving orphan released orders or unreleased tickets.

---

### Stage 4: Fastify API Route Adapters & Authenticated Fetch Event Stream
**Target Files:**
- `services/api/src/modules/staff/kitchen.routes.ts`
- `docs/openapi/staff-v1.yaml`

1. Mount all 20 REST endpoints under `/staff/v1/kitchen/` (including operator PIN authentication and reset) with strict JSON schema request/response validation.
2. Implement real-time Authenticated Fetch-Based Streaming:
   `GET /staff/v1/kitchen/events?station_id=:stationId&since_sequence=:sequence`
   - Rejects native browser `EventSource` to eliminate insecure query parameter authentication tokens.
   - Requires HTTP request headers: `Authorization: Bearer <operator_token>` and `X-KDS-Device-Token: <device_token>`.
   - Streams text/event-stream chunks to `fetch()` with `ReadableStream` reader in web clients.
   - Emits lightweight event pings with integer sequence IDs (`TICKET_CREATED`, `TICKET_MUTATED`, `URGENT_CANCEL`, `TICKET_RUSHED`).
   - Supports symmetrical 5-second polling catch-up fallback with identical `since_sequence` cursor semantics.
3. Update OpenAPI 3.0 specification in `docs/openapi/staff-v1.yaml` with complete request/response schemas and error models.

---

### Stage 5: API Client Bridge & Next.js Staff KDS Presentation Layer
**Target Files:**
- `packages/api-client/src/index.ts`
- `apps/web/src/app/staff/kds/`
- `apps/web/src/components/staff/kds/`

1. **API Client Bridge:**
   Expose typed methods in `@asso/api-client`: `authenticateOperatorPin()`, `getKitchenStations()`, `getStationTickets()`, `bumpKitchenTicket()`, `handoverKitchenTicket()`, `recallKitchenTicket()`, `cancelKitchenTicket()`, `getExpediterOrders()`, `handoverAllExpediterTickets()`, and `subscribeToKitchenEvents()`.
2. **Next.js 14 App Router Views:**
   - `/staff/kds`: Station selector portal with active ticket counters per station and fast PIN operator switch.
   - `/staff/kds/[stationId]`: Fullscreen, high-contrast, touch-optimized station preparation queue with color-coded elapsed time badges and bump buttons.
   - `/staff/kds/expediter`: Pass/Expediter screen grouping multi-station tickets per table order with partial readiness indicators and "Hand Over All" capability.
   - `/staff/kds/waste`: Operational kitchen shrinkage and waste audit viewer.
3. **Strict Boundary Verification:** Automated tests assert that all KDS views consume `@asso/api-client` and contain zero direct database imports.

---

### Stage 6: Automated Test Verification
**Target Files:**
- `packages/db/src/tests/pglite-isolated-migration-rls.test.mjs` (Suite 29)
- `services/api/src/tests/staff-kitchen-api.test.mjs` (New API test suite)
- `apps/web/src/tests/frontend-kds-workflows.test.mjs` (New frontend suite)

1. **Database Suite 29 (PGlite WebAssembly Engine):**
   - Migration 0024 clean application and schema validation.
   - Immutability trigger on `kitchen_ticket_events` (SQLSTATE `55000`).
   - Per-station transactional cursor advancement on `kitchen_station_event_cursors` (Rank 9 locks).
   - Hierarchical routing resolution (Item override vs Category fallback vs Outlet default).
   - Atomic ticket generation and duplicate release prevention.
   - RLS tenant isolation negative tests across all 9 tables.
2. **Fastify API Integration Suite (Suite 10):**
   - Station CRUD, routing, and device pairing endpoints.
   - Operator PIN authentication, failed attempts tracking, and 15-minute lockout verification.
   - Multi-station ticket progression (`New` $\rightarrow$ `Preparing` $\rightarrow$ `Ready` $\rightarrow$ `HandedOver`).
   - Derived order completion: verifying that marking all tickets `HandedOver` sets `orders.status = 'Completed'` and unlocks `settleBillOperation`, while all-waste derivations transition to `Cancelled`.
   - Supervisor recall and rush priority toggling.
   - SP-20.3 / Q-031 Six-Stage waste logging and cancellation alert broadcasting.
3. **Frontend Integration Suite:**
   - KDS component contracts and role checks (`Kitchen` vs `Expediter` vs `Manager`).
   - Wire-level HTTP protocol workflows against in-process test API server.
   - Zero direct database imports assertion.

---

### Stage 7: Final Financial & Fulfillment Integrity Audit
- Conduct read-only audit verifying that KDS operations cannot alter monetary amounts, bills, or payment records.
- Reconcile test inventory (anticipating ~680+ total tests passing across monorepo).
- Present final closure report for Product Owner sign-off.

---

## 3. Implementation Risk & Mitigation Matrix

| Risk Factor | Impact | Mitigation Strategy |
| :--- | :---: | :--- |
| **Deadlock during Order Release or KDS Bump** | Critical | Strict 10-tier monotonic lock sequence: Rank 0 $\rightarrow$ 1 $\rightarrow$ 2 $\rightarrow$ 3 $\rightarrow$ 3.5 $\rightarrow$ 4 (`orders`, UUID ASC) $\rightarrow$ 5 (`cash_drawer_shifts`) $\rightarrow$ 6 (`business_day_close_records`) $\rightarrow$ 7 (`kitchen_tickets`, UUID ASC) $\rightarrow$ 8 (`kitchen_ticket_items`, UUID ASC) $\rightarrow$ 9 (`kitchen_station_event_cursors`, station_id UUID ASC). Explicit lock rules: (1) Any bill or payment lock must be acquired before Rank 4 order locks; (2) No reverse acquisitions (no 3 after 4, 3.5 after 4, 4 after 7, 7 after 8, 8 after 9); (3) Multi-row locking at any rank must use strictly ascending lexicographical primary key order (`UUID ASC`). Deadlocks mathematically impossible. |
| **Implicit Foreign-Key Lock Contention** | High | PostgreSQL acquires `FOR KEY SHARE` on `orders` when child `kitchen_tickets` records are inserted. Because the transaction already acquired and holds `FOR UPDATE` on `orders` (Rank 4), `FOR KEY SHARE` is immediately granted on the self-owned row lock without blocking, preventing foreign-key lock inversions with concurrent payment or billing operations. |
| **Sequence Skipping / Missed Events under Load** | Critical | Rejection of non-transactional `BIGSERIAL` sequences. Dedication of `kitchen_station_event_cursors` table row-locked at Rank 9 (`FOR UPDATE`) in the same transaction that inserts the event. This guarantees contiguous, commit-ordered sequences ($1, 2, 3, \dots, N$) per station stream without sequence holes or race conditions across all 6 concurrency/recovery scenarios. |
| **Multi-Station Circular Wait on Event Cursors** | High | When multi-station events (order release, whole-order cancel) advance cursors on multiple stations, station rows are always locked in ascending lexicographical order: `station_id` sorted by UUID ASC. |
| **Premature Order Settlement** | Critical | Settlement engine explicitly checks `orders.status NOT IN ('Completed', 'Cancelled', 'Rejected', 'Expired')`. An order cannot complete until $\sum Q_{\text{handed\_over}} > 0$ and $\sum Q_{\text{awaiting\_fulfillment}} = 0$ across all ticket items under commercial quantity conservation. All-waste orders derive `Cancelled` and cannot be settled as fulfilled. |
| **Cook Drops Tablet / SSE Disconnects** | Medium | Authenticated Fetch-Based Streaming is a signal to refetch. Web client includes automatic reconnection and 5-second polling catch-up fallback with monotonic sequence cursor (`since_sequence`). |
| **Unmapped Menu Items Vanish** | High | Outlet Primary Station fallback (`outlets.primary_kitchen_station_id`) ensures every item always routes to at least one valid screen. If unmapped and no primary station exists, order release fails closed with HTTP 422 `unroutable_kitchen_item`. |
| **False Waste Records on Open Bills** | Medium | Kitchen waste records are operational shrinkage only; they do not mutate financial ledgers, bills, or cash drawers without manager authorization. Governed by PO Recommended Direction Option B (Explicit Staff Bill Adjustment): bills remain unchanged until authorized staff applies an approved adjustment using preferred typed columns `target_order_line_id` and `unserved_quantity`. |

---

## 4. Definition of Done (Phase 2F)

Phase 2F will be complete when:
1. Migration `0024` reproduces cleanly with forced RLS, composite foreign keys, Commercial Quantity Conservation check constraint (`chk_ticket_items_quantity_conservation`), per-station cursor table, preferred `bill_adjustments` columns, and SQLSTATE `55000` triggers.
2. Order release across all three gateways (QR Dine-in, Pay-First, Replacement) atomically generates routed kitchen tickets, snapshotted line items, and commit-ordered event streams under Rank 4 order lock and Rank 9 station cursor locks.
3. Multi-station tickets progress through the canonical state machine, and marking all tickets `HandedOver` natively transitions `orders.status` to `Completed` based on the authoritative Commercial Quantity Conservation law, while all-waste orders derive `Cancelled`.
4. Bill settlement (`settleBillOperation`) succeeds without requiring manual SQL workarounds for order completion.
5. Six-stage kitchen cancellation and waste logging (SP-20.3) functions with full staff attribution, fine-grained quantity splitting, independent physical waste records supporting re-cooks, and strict financial decoupling.
6. Touch-optimized KDS screens and Authenticated Fetch-Based Event Streaming are operational in `apps/web` under strict presentation boundaries.
7. Monorepo automated test suite passes 100% with zero regressions across the 626 existing tests.

