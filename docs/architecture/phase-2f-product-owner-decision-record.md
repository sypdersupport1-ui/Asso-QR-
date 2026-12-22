# Phase 2F — Kitchen Display System (KDS): Product Owner Decision Record

**Document ID:** `PHASE-2F-DECISION-RECORD`  
**Directive Authority:** `PO-DIR-2F-PRODUCT-DECISIONS-AND-FINALIZATION-01`  
**Baseline Documents:** `PO-DIR-2F-DISCOVERY-ARCHITECTURE-CORRECTION-01`, `PO-SPRINT-2F-DISCOVERY-01`, `REP-2F-DISCOVERY-CORRECTION-01`  
**Project:** ASSO QR Order  
**Phase:** 2F — Kitchen Display System (KDS), Station Routing & Fulfillment  
**Authority:** Product Owner / Senior Systems Architect  
**Date:** 10 November 2026  
**Status:** **READY FOR PHASE 2F IMPLEMENTATION AUTHORIZATION**  
**Physical Code Mutations:** **LOCKED (Zero schema or domain changes permitted until PO Implementation Directive is issued)**  

---

## 1. Executive Summary & Formal Decision Record

This document serves as the authoritative, definitive Product Owner Decision Record for **Phase 2F (Kitchen Display System, Station Routing & Fulfillment)**, formally recording the approvals and requirements issued under Product Owner Directive `PO-DIR-2F-PRODUCT-DECISIONS-AND-FINALIZATION-01`.

All four product decisions (SP-20.1 through SP-20.4) have been formally approved by the Product Owner and reconciled into the complete Phase 2F architecture suite.

### Summary of Approved Decisions:

| Decision ID | Area | Approved Option | Summary of Rules |
| :--- | :--- | :--- | :--- |
| **SP-20.1** | Station Routing | **Option A: Hierarchical Routing** | 3-tier precedence: `Menu Item Override` $\rightarrow$ `Category Fallback` $\rightarrow$ `Outlet Primary Station`. Primary station is mandatory per outlet. Unmapped items fail closed (`unroutable_kitchen_item`). Modifiers inherit parent station. Immutable snapshot at order release. |
| **SP-20.2** | Handover Authority | **Option C: Configurable Hybrid** | Default: `EXPEDITER_CONTROLLED` (Cook marks Ready, Expediter/Runner/Manager marks HandedOver). Optional outlet setting: `STATION_DIRECT` (Cook marks HandedOver directly). Partial handovers across stations permitted. Order completion derived from aggregate item quantities. |
| **SP-20.3** | Kitchen Cancellation & Waste | **Six-Stage Waste Matrix** | Item-level and quantity-level cancellation. Pre-prep cancel without waste. In-prep cancel requires operational waste attribution for wasted portion. Ready cancel prevents serving and records waste. Handed-over cancel strictly rejected (HTTP 409). Operational record only; decoupled from financial ledgers. |
| **SP-20.4** | Device Authentication | **Option C: Paired Device + Operator PIN** | Physical tablets paired with manager-enrolled device tokens (SHA-256 hashed). Staff authenticate on tablet via 4–6 digit numeric PIN (Argon2id). 5 failed attempts enforce mandatory 15-minute lockout. Every action attributed to staff operator. |

---

## 2. Mathematical Quantity Conservation Model

To eliminate ambiguities in partial preparation, partial cancellation, multi-station fulfillment, and waste tracking, Phase 2F formalizes and enforces the **Quantity Conservation Law**.

### 2.1 The Conservation Invariant

For every ticket item, the original ordered quantity $Q_{\text{ordered}}$ is immutable and strictly conserved across all destination state buckets:

$$Q_{\text{ordered}} = Q_{\text{handed\_over}} + Q_{\text{cancelled\_pre\_prep}} + Q_{\text{wasted\_in\_prep}} + Q_{\text{wasted\_ready}} + Q_{\text{awaiting\_fulfillment}}$$

Where:
- $Q_{\text{ordered}} \ge 1$: Immutable quantity requested by customer at order placement.
- $Q_{\text{prepared}} \ge 0$: Quantity cooked/ready ($Q_{\text{handed\_over}} \le Q_{\text{prepared}} \le Q_{\text{ordered}}$).
- $Q_{\text{handed\_over}} \ge 0$: Quantity physically transferred to server, runner, or customer.
- $Q_{\text{cancelled\_pre\_prep}} \ge 0$: Quantity cancelled prior to preparation starting (zero food loss).
- $Q_{\text{wasted\_in\_prep}} \ge 0$: Quantity cancelled during preparation (raw/in-flight food shrinkage logged).
- $Q_{\text{wasted\_ready}} \ge 0$: Quantity cancelled after cooking completed (finished dish shrinkage logged).
- $Q_{\text{awaiting\_fulfillment}} \ge 0$: Active in-flight quantity remaining to be prepared or served.

This invariant is verified on every mutation and enforced at the database level via table check constraint:
```sql
CONSTRAINT chk_ticket_items_quantity_conservation CHECK (
  ordered_quantity = (
    handed_over_quantity +
    cancelled_pre_prep_quantity +
    wasted_in_prep_quantity +
    wasted_ready_quantity +
    awaiting_fulfillment_quantity
  )
)
```

### 2.2 Authoritative Order Completion Derivation

Order completion is derived from the aggregate fulfillment quantities across all line items of the order:

$$\text{Total Ordered} = \sum_{\text{items}} Q_{\text{ordered}}$$
$$\text{Total Handed Over} = \sum_{\text{items}} Q_{\text{handed\_over}}$$
$$\text{Total Awaiting} = \sum_{\text{items}} Q_{\text{awaiting\_fulfillment}}$$
$$\text{Total Cancelled} = \sum_{\text{items}} \left( Q_{\text{cancelled\_pre\_prep}} + Q_{\text{wasted\_in\_prep}} + Q_{\text{wasted\_ready}} \right)$$

#### Deterministic Order Status Transitions:
1. **`Completed`:**
   $$\text{Total Handed Over} > 0 \quad \land \quad \text{Total Awaiting} = 0$$
   *(All items are either handed over or cancelled/wasted, with at least one item served. The order is fully fulfilled and unlocks bill settlement).*
2. **`Cancelled`:**
   $$\text{Total Handed Over} = 0 \quad \land \quad \text{Total Awaiting} = 0 \quad \land \quad \text{Total Cancelled} = \text{Total Ordered}$$
   *(100% of ordered quantities were cancelled or wasted with zero items served. The entire order was aborted).*
3. **`Released` (In-Flight Fulfillment):**
   $$\text{Total Awaiting} > 0$$
   *(At least one item is still awaiting completion or handover across the kitchen stations. Bill settlement remains gated).*

---

## 3. Financial Separation & Open Billing Sub-Policy

### 3.1 Strict Financial Decoupling

Under Core Architecture Rule §4 and Directive `PO-DIR-2F-PRODUCT-DECISIONS-AND-FINALIZATION-01`:
1. **Operational Scope:** Kitchen cancellation and waste tracking (`kitchen_waste_records`) are purely operational instruments for kitchen shrinkage control, recipe yield management, and culinary staff accountability.
2. **Ledger Protection:** Kitchen cancellations and waste entries **never directly execute refunds, create payment reversals, modify settled bills, or adjust cash drawer tenders**.
3. **Customer Price Relief:** Customer refunds or financial compensation must strictly flow through existing, authorized cashier/manager billing workflows (`issueRefundOperation`, `applyDiscretionaryAdjustment`, or post-settlement void workflows).

### 3.2 Open Sub-Policy: Unserved Line Billing on Open Dine-In Bills

In Phase 2E.3, order acceptance (`acceptStaffOrderAtomic`) atomically added order line items into `bills.subtotal_paise` and payable bill total $T$. If an item is subsequently cancelled in the kitchen while the dine-in bill remains open, three architectural approaches are available:

- **Approach A (Automated Bill Adjustment):**
  When a kitchen ticket item is cancelled prior to handover, the domain transaction automatically reduces `bills.subtotal_paise` and recalculates $T$ for the unserved quantity.
- **Approach B (Explicit Staff Bill Adjustment):**
  Kitchen cancellation flags the line as unserved, but does not alter the open bill total $T$. The cashier or supervisor must explicitly confirm or adjust the bill prior to payment presentation.
- **Approach C (Manager Write-Off / Discount):**
  The unserved line remains on the bill, and removing it requires a formal manager bill adjustment or item comp with an explicit reason code.

> [!IMPORTANT]
> This sub-policy is recorded as an open choice in `docs/decisions/open-questions-register.md` (Q-091) for Product Owner confirmation prior to Phase 2F Stage 2 implementation. The core kitchen waste ledger remains completely unaffected regardless of which billing approach is chosen.

---

## 4. Concurrency & Lock Hierarchy Integration

### 4.1 Canonical 9-Tier Monotonic Lock Hierarchy

To guarantee complete freedom from database deadlocks across ordering, payment, settlement, cash drawers, and kitchen fulfillment, all operations acquire row-level locks strictly in ascending rank order:

```
Rank 0:   external_money_receipts
Rank 1:   service_contexts
Rank 2:   table_sessions
Rank 3:   bills
Rank 3.5: payments
Rank 4:   orders                      (UUID ASC)
Rank 5:   cash_drawer_shifts
Rank 6:   business_day_close_records
Rank 7:   kitchen_tickets             (UUID ASC)
Rank 8:   kitchen_ticket_items        (UUID ASC)
```

### 4.2 The 5-Step KDS Mutation Protocol

Every KDS operation (`bump`, `handover`, `recall`, `cancel`) executes the canonical 5-step sequence:
1. **Step 1 (Pre-lookup):** Lightweight `READ COMMITTED` read of the ticket to identify its parent `order_id`, `tenant_id`, and `outlet_id`.
2. **Step 2 (Rank 4 Lock):** Acquire exclusive row lock on `orders`:
   ```sql
   SELECT id, status, tenant_id, outlet_id FROM orders
   WHERE id = :order_id AND tenant_id = :tenant_id
   FOR UPDATE;
   ```
3. **Step 3 (Rank 7 Lock):** Acquire exclusive row lock on target `kitchen_tickets` sorted by UUID ASC:
   ```sql
   SELECT id, status, station_id FROM kitchen_tickets
   WHERE id = :ticket_id
   FOR UPDATE;
   ```
4. **Step 4 (Rank 8 Lock):** Acquire exclusive row lock on target `kitchen_ticket_items` sorted by UUID ASC:
   ```sql
   SELECT * FROM kitchen_ticket_items
   WHERE ticket_id = :ticket_id
   FOR UPDATE;
   ```
5. **Step 5 (Revalidate & Mutate):** Verify state invariants, update quantity buckets, advance ticket status, evaluate order completion, and write immutable audit log to `kitchen_ticket_events`.

### 4.3 Implicit PostgreSQL Foreign-Key Lock Safety Proof

A critical concurrency question evaluated during discovery is PostgreSQL's behavior during foreign key validation:
- When inserting a child record (`kitchen_tickets`) referencing a parent record (`orders`), PostgreSQL automatically validates the foreign key constraint by acquiring an implicit `FOR KEY SHARE` lock on the referenced `orders` row.
- If a transaction were to insert a child record *before* locking the parent `orders` record, a concurrent transaction holding a lock on `orders` could deadlock.
- **Proof of Safety in ASSO Phase 2F:**
  Under the canonical 5-step sequence, **Step 2 already acquired and holds `FOR UPDATE` on `orders` (Rank 4)** within the exact same database transaction before any `kitchen_tickets` or `kitchen_ticket_items` are inserted or modified.
  In PostgreSQL, acquiring `FOR KEY SHARE` on a row already held `FOR UPDATE` by the *same transaction* is immediately granted on the self-owned lock without blocking or deadlocking.
  Therefore, implicit foreign key checks can never invert lock ranks or cause deadlocks with concurrent billing or payment transactions.

---

## 5. Real-Time Event Streaming & Device Authentication

### 5.1 Rejection of Native Browser `EventSource`

Standard browser `EventSource` does not support custom HTTP request headers. To pass authentication credentials, systems using `EventSource` are frequently forced to pass security tokens in URL query strings (e.g. `?token=...`).

In ASSO QR Order, passing security tokens in URL query strings is **strictly forbidden**:
- Security Guardrail SEC-001 and Agent Rule §9 mandate zero token exposure.
- URL query parameters are logged in plaintext by web servers, reverse proxies (Nginx, Cloudflare), load balancers, and browser history.
- Query parameter tokens create unacceptable credential leakage risks.

### 5.2 Authenticated Fetch-Based Streaming

Phase 2F implements real-time push using Fastify Server-Sent Events consumed via `fetch()` with a `ReadableStreamDefaultReader` on `response.body`.

#### Client Protocol:
```typescript
const response = await fetch(`/staff/v1/kitchen/events?station_id=${stationId}&since_sequence=${seq}`, {
  headers: {
    'Accept': 'text/event-stream',
    'Authorization': `Bearer ${operatorToken}`,
    'X-KDS-Device-Token': deviceToken,
  },
});
const reader = response.body.getReader();
// Read chunks in real time and decode SSE messages
```

#### Monotonic Event Sequence Cursor:
- Every event emitted contains an integer `sequence` (`event_sequence` from `kitchen_ticket_events BIGSERIAL`).
- If the stream disconnects, the client initiates reconnection using `?since_sequence=<highest_sequence>`.
- If streaming is unavailable, the client automatically falls back to 5-second polling:
  `GET /staff/v1/kitchen/stations/:stationId/tickets?since_sequence=:sequence`.

---

## 6. Architecture Document Inventory & Test Certification

The Phase 2F architecture specifications are fully reconciled and aligned with Product Owner Directive `PO-DIR-2F-PRODUCT-DECISIONS-AND-FINALIZATION-01`:

1. `docs/architecture/phase-2f-product-decision-brief.md` — Product Owner Decision Brief.
2. `docs/architecture/phase-2f-kds-architecture-proposal.md` — Complete Technical Architecture & Schema Specification.
3. `docs/architecture/phase-2f-domain-lifecycle-model.md` — Mathematical Domain Lifecycle & Quantity Conservation Model.
4. `docs/architecture/phase-2f-api-and-event-design.md` — Fastify REST Endpoints & Authenticated Fetch Streaming Contract.
5. `docs/architecture/phase-2f-implementation-plan.md` — 7-Stage Work Breakdown Structure and Risk Mitigation Plan.
6. `docs/architecture/phase-2f-product-owner-decision-record.md` — Authoritative PO Decision Record (this document).

### Monorepo Baseline Certification:
- **TypeScript Compilation:** Clean across all workspaces (`packages/db`, `packages/api-client`, `services/api`, `apps/web`).
- **Database Suite:** 371 passing tests (`pglite-isolated-migration-rls.test.mjs`).
- **API Suite:** 227 passing tests (`services/api/src/tests/*.test.mjs`).
- **Frontend Suite:** 28 passing tests (`apps/web/src/tests/*.test.mjs`).
- **Total Certified Baseline:** **626 passing tests, 0 failures, 0 regressions**.
- **Historical Freeze:** Migrations `0000`–`0023` and Phase 2E financial domains verified untouched.

---

## 7. Formal Readiness Declaration

All architecture discovery, lock hierarchy corrections, quantity conservation models, streaming security specifications, and Product Owner product decisions are complete, validated, and documented.

Zero physical code, DDL, or database schema mutations have been made.

**Status:** **READY FOR PHASE 2F IMPLEMENTATION AUTHORIZATION**

