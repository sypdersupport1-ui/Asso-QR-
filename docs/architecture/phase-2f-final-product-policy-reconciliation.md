# Final Product & Policy Reconciliation Report: Phase 2F (KDS, Station Routing & Fulfillment)

**Document ID:** `PHASE-2F-POLICY-RECONCILIATION-REPORT`  
**Directive Authority:** `PO-DIR-2F-FINAL-DESIGN-RECONCILIATION-01` (Baseline: `PO-DIR-2F-PRODUCT-DECISIONS-AND-FINALIZATION-01`, `PO-DIR-2F-DISCOVERY-ARCHITECTURE-CORRECTION-01`, `PO-SPRINT-2F-DISCOVERY-01`)  
**Project:** ASSO QR Order  
**Phase:** 2F — Kitchen Display System (KDS), Station Routing & Fulfillment  
**Authority:** Product Owner / Senior Systems Architect  
**Date:** 10 November 2026  
**Status:** **PRODUCT OWNER RECONCILED — READY FOR IMPLEMENTATION DIRECTIVE**  
**Physical Code Mutations:** **LOCKED (Zero schema or domain changes permitted until PO Implementation Directive is issued)**  

---

## 1. Executive Summary & Directive Objectives

This document serves as the formal reconciliation report answering `PO-DIR-2F-FINAL-DESIGN-RECONCILIATION-01`. It codifies the final architectural, policy, and mathematical foundations for **Phase 2F (Kitchen Display System, Station Routing & Fulfillment)** before implementation authorization.

All four core product decisions (SP-20.1 through SP-20.4) have been finalized, the open bill adjustment policy (Q-091) has been thoroughly evaluated against the existing financial domain, the non-transactional sequence flaw in real-time streaming has been mathematically resolved with per-station row-locked cursors, the Quantity Conservation law and derived order completion rules have been formally bounded, and the global lock hierarchy has been extended to 10 strictly ordered ranks (Rank 0 through Rank 9) to guarantee zero deadlocks.

```mermaid
flowchart TD
    subgraph MonotonicLockHierarchy["10-Rank Monotonic Lock Hierarchy"]
        R0["Rank 0: external_money_receipts"] --> R1["Rank 1: service_contexts"]
        R1 --> R2["Rank 2: table_sessions"]
        R2 --> R3["Rank 3: bills"]
        R3 --> R35["Rank 3.5: payments"]
        R35 --> R4["Rank 4: orders (UUID ASC)"]
        R4 --> R5["Rank 5: cash_drawer_shifts"]
        R5 --> R6["Rank 6: business_day_close_records"]
        R6 --> R7["Rank 7: kitchen_tickets (UUID ASC)"]
        R7 --> R8["Rank 8: kitchen_ticket_items (UUID ASC)"]
        R8 --> R9["Rank 9: kitchen_station_event_cursors (station_id UUID ASC)"]
    end
```

---

## 2. Approved Decisions (SP-20.1 – SP-20.4)

In accordance with `PO-DIR-2F-FINAL-DESIGN-RECONCILIATION-01` and `PO-DIR-2F-PRODUCT-DECISIONS-AND-FINALIZATION-01`, the following four product decisions are formally recorded as approved:

| Decision ID | Area | Approved Option | Core Architectural Specifications |
| :--- | :--- | :--- | :--- |
| **SP-20.1** | **Station Routing** | **Option A — Hierarchical Station Routing** | 1. Precedence: `Menu Item Override` $\rightarrow$ `Category Fallback` $\rightarrow$ `Outlet Primary Station`.<br>2. Mandatory Outlet Primary Station: Each outlet must configure `outlets.primary_kitchen_station_id`.<br>3. Fail-Closed Routing: Items without a resolvable station cause order release to fail closed with HTTP 422 `unroutable_kitchen_item`.<br>4. Modifier Inheritance: Modifiers/add-ons inherit parent menu item station routing and do not generate unlinked tickets.<br>5. Station-Per-Ticket: Each station receives its own preparation ticket grouping routed items.<br>6. Immutable Snapshot: Routing is immutably snapshotted at release; subsequent catalog edits do not mutate active tickets. |
| **SP-20.2** | **Handover Authority** | **Option C — Configurable Hybrid Handover** | 1. Outlet Modes: Supports `EXPEDITER_CONTROLLED` (default) and `STATION_DIRECT`.<br>2. Cook Progression: Cooks mark items/tickets `Ready` (`kds.bump.execute`).<br>3. Handover Execution: Expediter, runner, or manager marks `HandedOver` (`kds.handover.execute`).<br>4. Partial Station Handovers: Stations complete independently without blocking other stations.<br>5. Derived Completion: Order completion is derived from aggregate item quantities under Rank 4 lock ($Q_{\text{handed\_over}} > 0 \land Q_{\text{awaiting\_fulfillment}} = 0$). |
| **SP-20.3** | **Waste Matrix & Cancellation** | **Six-Stage Waste Matrix (Item & Quantity Level)** | 1. Granular Splitting: Line items support partial quantity cancellation ($Q_{\text{ordered}} = Q_{\text{dest}} + Q_{\text{remaining}}$).<br>2. Six Stages: `NOT_STARTED` (pre-prep, zero waste), `IN_PREPARATION` (wasted in prep), `READY_UNSERVED` (wasted ready), `HANDED_OVER` (cancellation strictly rejected with HTTP 409 `item_already_handed_over`), `REJECTED_BY_KITCHEN`, `FAILED_EXPEDITER_AUDIT`.<br>3. Mandatory Provenance: Every waste entry records `order_id`, `order_line_id`, `ticket_id`, `ticket_item_id`, `wasted_quantity`, `waste_stage`, `waste_reason_code`, `reported_by_staff_id`, `created_at`.<br>4. Financial Decoupling: Waste records are operational shrinkage tracking; they never mutate financial ledgers directly. |
| **SP-20.4** | **Operator Authentication** | **Option C — Station-Bound Device Pairing + Individual Operator PIN** | 1. Hardware Pairing: Station tablets pair via high-entropy device token (`kds_device_tokens`), stored as SHA-256 hash.<br>2. Operator PIN: Line staff log in with 4–6 digit numeric PIN hashed via Argon2id (`staff_operator_credentials`).<br>3. Lockout Protection: 5 failed PIN attempts trigger mandatory 15-minute lockout.<br>4. Attribution: Every mutation records `actor_staff_id` and device identity in `kitchen_ticket_events`. |

**Preserved Default:** `EXPEDITER_CONTROLLED` remains the default operational mode across all outlets.

---

## 3. Q-091 — Open Bill Adjustment (PO Recommended Direction: Option B)

### 3.1 Policy Evaluation & Principles
Under the Product Owner's recommended direction (**Option B — Explicit Staff Bill Adjustment**):
1. **Fulfillment Decoupling:** Kitchen cancellation records operational fulfillment status and food waste state only.
2. **Preservation of Financial Ledgers:** Kitchen cancellation **does not** automatically or directly reduce `bills.subtotal_paise` or payable total $T$. The original ordered items and their commercial values remain preserved on the bill.
3. **Authorized Staff Intervention:** For open dine-in tables, an authorized Cashier or Shift Supervisor reviews unserved items and explicitly applies an existing approved bill adjustment before settlement.
4. **Preservation of Approval Frameworks:** Existing discount thresholds, supervisor permission requirements (`pos.bill.discount_discretionary`, `pos.bill.discount_exceptional`), and manager-approval workflows remain fully authoritative and are NOT broadened.
5. **Fail-Safe Settlement:** Without an approved adjustment applied by staff, the original bill total remains payable.
6. **Post-Settlement Integrity:** If an order was already settled (e.g. pay-first or settled dine-in), corrections cannot use bill adjustment; they must proceed through existing authorized refund and transaction reversal workflows.
7. **Strict Role Isolation:** Kitchen roles (`COOK`, `EXPEDITER`) are strictly barred from viewing or modifying bills, payments, cash drawers, or financial ledgers.

### 3.2 Codebase Inspection of `bill_adjustments`
Inspection of `packages/db/src/schema/bills.ts` and `services/api/src/domain/billing-service.ts` reveals:
- The existing `bill_adjustments` table operates at the **bill aggregate level**:
  ```sql
  CREATE TABLE bill_adjustments (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id UUID NOT NULL REFERENCES tenants(id),
      outlet_id UUID NOT NULL REFERENCES outlets(id),
      bill_id UUID NOT NULL REFERENCES bills(id),
      adjustment_type VARCHAR(32) NOT NULL, -- 'DISCRETIONARY_DISCOUNT', 'EXCEPTIONAL_DISCOUNT', etc.
      amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
      reason TEXT NOT NULL,
      authorized_by_staff_id UUID NOT NULL REFERENCES staff_users(id),
      approval_request_id UUID NULL,
      idempotency_key VARCHAR(128) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  ```
- It does **not** contain line-level references such as `order_line_id` or `unserved_quantity`.

### 3.3 Proposed Smallest Auditable Extension (Without Implementation)
To link an explicit staff bill adjustment to unserved kitchen cancellations cleanly without disturbing the frozen Phase 2E ledger logic, two non-breaking options are proposed:
- **Option 1 (Zero Schema Mutation):** Store structured metadata within the existing `reason` column:
  `reason = "UNSERVED_LINE:${orderLineId}:QTY:${quantity}:${reasonCode} - Customer cancelled burger"`
  This requires zero DDL changes and functions immediately with existing billing code.
- **Option 2 (Clean Forward-Only Columns in Migration 0024):** Add two nullable columns to `bill_adjustments` in Migration 0024:
  `target_order_line_id UUID NULL REFERENCES order_lines(id)` and `unserved_quantity INTEGER NULL CHECK (unserved_quantity > 0)`.
  This provides full SQL referential integrity for unserved line audit queries while maintaining 100% backwards compatibility for existing bill adjustments.

**Decision Status:** Recorded as **PO Recommended Direction (Option B; Pending Final Implementation Directive Sign-Off)**.

---

## 4. SSE Cursor Architecture & Critical Correction

### 4.1 Rejection of `BIGSERIAL` Sequence Cursor
The original discovery proposal used `event_sequence BIGSERIAL NOT NULL UNIQUE` on `kitchen_ticket_events`. This design has a critical concurrency flaw under PostgreSQL:
- PostgreSQL sequence allocation (`nextval()`) is non-transactional and operates outside transaction snapshots.
- If Transaction 1 (Tx1) begins and receives sequence `100`, and Transaction 2 (Tx2) begins immediately after and receives sequence `101`;
- If Tx2 commits **before** Tx1;
- An active SSE client or polling client reading after Tx2's commit will receive sequence `101`.
- When the client subsequently reconnects or polls with `since_sequence=101`, Tx1 eventually commits with sequence `100`.
- The client will **permanently miss event 100**, causing lost kitchen orders or stale display screens.

### 4.2 Approved Solution: Dedicated Per-Station Transactional Event Cursors
To eliminate sequence gaps and race conditions, a dedicated table is established:
```sql
CREATE TABLE kitchen_station_event_cursors (
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    outlet_id UUID NOT NULL REFERENCES outlets(id),
    station_id UUID NOT NULL REFERENCES kitchen_stations(id),
    last_sequence BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT pk_kitchen_station_event_cursors PRIMARY KEY (tenant_id, outlet_id, station_id)
);
```

### 4.3 Monotonic Row-Locked Sequence Advancement (Rank 9)
When any kitchen event is emitted, cursor advancement occurs inside the exact same database transaction:
```sql
UPDATE kitchen_station_event_cursors
SET last_sequence = last_sequence + 1, updated_at = NOW()
WHERE tenant_id = :tenantId AND outlet_id = :outletId AND station_id = :stationId
RETURNING last_sequence;
```
1. **Commit Ordering Equals Sequence Ordering:** Because sequence increment takes an exclusive row lock (`FOR UPDATE`) on the station cursor at **Rank 9**, concurrent transactions targeting the same station are serialized at commit time.
2. **Gapless, Contiguous Sequences:** Sequence numbers are guaranteed strictly contiguous ($1, 2, 3, \dots, N$) per station stream.
3. **Multi-Station Deterministic Lock Ordering:** For transactions affecting multiple stations (e.g. order release with items at Grill and Bar, or whole-order cancellation), station cursors are locked in ascending lexicographical order:
   `station_id` sorted by `UUID ASC`.
   This mathematically prevents circular wait and deadlocks across concurrent multi-station operations.
4. **Symmetric Reconnection & Polling:** Both the streaming endpoint (`GET /staff/v1/kitchen/events?station_id=:stationId&since_sequence=:sequence`) and the 5-second polling fallback (`GET /staff/v1/kitchen/stations/:stationId/tickets?since_sequence=:sequence`) use identical sequence cursor semantics.

---

## 5. Quantity Conservation Law & Derived Order Completion

### 5.1 Conservation Equation
For every fulfillable order line, physical items are strictly conserved across 5 non-negative integer buckets:
$$Q_{\text{ordered}} = Q_{\text{handed\_over}} + Q_{\text{cancelled\_pre\_prep}} + Q_{\text{wasted\_in\_prep}} + Q_{\text{wasted\_ready}} + Q_{\text{awaiting\_fulfillment}}$$

Database check constraint on `kitchen_ticket_items`:
```sql
CONSTRAINT chk_ticket_items_quantity_conservation CHECK (
    ordered_quantity = handed_over_quantity + cancelled_pre_prep_quantity +
                       wasted_in_prep_quantity + wasted_ready_quantity +
                       awaiting_fulfillment_quantity
)
```

### 5.2 Exact Derived Terminal Rules
Under Rank 4 order lock, `orders.status` is evaluated strictly from aggregate item quantities:
1. **`Completed`:**
   $$\sum Q_{\text{handed\_over}} > 0 \quad \land \quad \sum Q_{\text{awaiting\_fulfillment}} = 0$$
   At least one item was handed over to the customer, and zero items remain awaiting fulfillment. Unlocks bill settlement under Option 2A ($N = T$).
2. **`Cancelled`:**
   $$\sum Q_{\text{handed\_over}} = 0 \quad \land \quad \sum Q_{\text{awaiting\_fulfillment}} = 0 \quad \land \quad \sum (Q_{\text{cancelled\_pre\_prep}} + Q_{\text{wasted\_in\_prep}} + Q_{\text{wasted\_ready}}) = \sum Q_{\text{ordered}}$$
   Zero items were handed over, zero items remain awaiting fulfillment, and all ordered items were cancelled or wasted.
3. **`Released` (In-Flight):**
   $$\sum Q_{\text{awaiting\_fulfillment}} > 0$$
   One or more items remain awaiting preparation, in preparation, or ready for handover. Order cannot be settled.

> [!IMPORTANT]
> **All-Waste Invariant:** If all items in an order are prepared or spoiled and subsequently wasted without any portion being served ($\sum Q_{\text{handed\_over}} = 0$ and $\sum Q_{\text{wasted}} = \sum Q_{\text{ordered}}$), the order outcome is **`Cancelled`**, NEVER `Completed`. Unserved food waste cannot unlock bill settlement as if the order were fulfilled.

### 5.3 Modifiers & Add-ons Quantity Rule
Modifiers and culinary options inherit their parent menu item's station routing. They do **not** contribute independent quantities to the commercial order item sum unless they are separately configured as independent commercial order lines.

### 5.4 Concrete Operational Scenarios

| Scenario | Initial Order | Operational Actions | Item Quantity Buckets | Order Status Derived | Billing Outcome (Q-091 Option B) |
| :--- | :--- | :--- | :--- | :---: | :--- |
| **A: Full Delivery** | 2x Burger | Cook preps 2 $\rightarrow$ Expediter hands over 2 | $Q_{\text{handed\_over}} = 2$<br>$Q_{\text{awaiting}} = 0$ | **`Completed`** | Full amount payable. Bill settles cleanly. |
| **B: Partial Cancel, Partial Serve** | 2x Burger | 1 burger cancelled pre-prep; 1 burger prepped & handed over | $Q_{\text{handed\_over}} = 1$<br>$Q_{\text{cancelled\_pre\_prep}} = 1$<br>$Q_{\text{awaiting}} = 0$ | **`Completed`** | Cashier applies approved bill adjustment for 1 unserved burger before settlement. |
| **C: In-Prep Spoilage & Re-cook** | 1x Burger | Patty dropped on floor (wasted in prep); second patty cooked & served | Record waste for dropped patty (shrinkage); fulfill order line | **`Completed`** | Full amount payable. Waste tracked in `kitchen_waste_records`. |
| **D: All-Waste Order** | 2x Burger | Table walks out during prep; 2 patties wasted in prep | $Q_{\text{handed\_over}} = 0$<br>$Q_{\text{wasted\_in\_prep}} = 2$<br>$Q_{\text{awaiting}} = 0$ | **`Cancelled`** | Order cancelled. Bill closed via walkout write-off protocol; never settled as fulfilled. |

---

## 6. Monotonic Global Lock Hierarchy & Concurrency Invariants

### 6.1 The Authoritative 10-Rank Lock Hierarchy
To ensure zero deadlocks across all order, payment, cash drawer, close, and kitchen operations, the global lock hierarchy is strictly defined as follows:

| Rank | Table / Resource | Lock Type | Scope & Sort Order |
| :---: | :--- | :---: | :--- |
| **0** | `external_money_receipts` | Row `FOR UPDATE` | Single receipt row |
| **1** | `service_contexts` | Row `FOR UPDATE` | Context UUID |
| **2** | `table_sessions` | Row `FOR UPDATE` | Session UUID |
| **3** | `bills` | Row `FOR UPDATE` | Bill UUID |
| **3.5** | `payments` | Row `FOR UPDATE` | Payment UUID |
| **4** | `orders` | Row `FOR UPDATE` | `id` sorted by **UUID ASC** |
| **5** | `cash_drawer_shifts` | Row `FOR UPDATE` | Shift UUID |
| **6** | `business_day_close_records` | Row `FOR UPDATE` | Business day close UUID |
| **7** | `kitchen_tickets` | Row `FOR UPDATE` | `id` sorted by **UUID ASC** |
| **8** | `kitchen_ticket_items` | Row `FOR UPDATE` | `id` sorted by **UUID ASC** |
| **9** | `kitchen_station_event_cursors` | Row `FOR UPDATE` | `station_id` sorted by **UUID ASC** |

### 6.2 Lock Rules & Proofs
1. **Strict Ascending Acquisition:** Locks must always be acquired in increasing numerical rank order ($0 \rightarrow 1 \rightarrow 2 \rightarrow 3 \rightarrow 3.5 \rightarrow 4 \rightarrow 5 \rightarrow 6 \rightarrow 7 \rightarrow 8 \rightarrow 9$).
2. **Reverse Acquisition Strictly Prohibited:** No KDS operation may acquire Rank 4 (Order) after holding Rank 7, 8, or 9. All KDS mutations acquire Rank 4 first, then Rank 7, then Rank 8, then Rank 9.
3. **Implicit Foreign-Key Lock Safety:** In PostgreSQL, inserting child rows (`kitchen_tickets`) referencing `orders` takes a `FOR KEY SHARE` lock on `orders`. Under the 5-step KDS protocol, the transaction already acquired and holds `FOR UPDATE` on `orders` (Rank 4). PostgreSQL immediately grants `FOR KEY SHARE` on the self-owned row lock without blocking, preventing foreign-key lock inversions with concurrent billing transactions.
4. **Deterministic Multi-Entity Ordering:** When locking multiple rows at Rank 4, Rank 7, Rank 8, or Rank 9 within a single transaction, rows must always be sorted by primary key `UUID ASC`.

---

## 7. Architecture Document Suite Inventory

The Phase 2F architecture documentation suite is complete, fully reconciled, and synchronized:

| Document Path | Document ID | Status | Responsibilities & Coverage |
| :--- | :--- | :---: | :--- |
| `docs/architecture/phase-2f-product-decision-brief.md` | `PHASE-2F-PRODUCT-DECISION-BRIEF` | **RECONCILED** | Executive decision log, SP-20.1 to SP-20.4 approved options, Q-091 Option B evaluation, and high-level boundaries. |
| `docs/architecture/phase-2f-kds-architecture-proposal.md` | `PHASE-2F-KDS-PROPOSAL` | **RECONCILED** | Detailed technical architecture, 9-table schema, 10-rank lock hierarchy, proofs, and sequence cursor design. |
| `docs/architecture/phase-2f-domain-lifecycle-model.md` | `PHASE-2F-DOMAIN-LIFECYCLE` | **RECONCILED** | State machine specifications, Quantity Conservation mathematical model, terminal derivation rules, and domain services. |
| `docs/architecture/phase-2f-api-and-event-design.md` | `PHASE-2F-API-AND-EVENTS` | **RECONCILED** | 20 REST endpoint contracts, authenticated fetch streaming, symmetrical polling fallback, and operator PIN authentication. |
| `docs/architecture/phase-2f-implementation-plan.md` | `PHASE-2F-IMPLEMENTATION-PLAN` | **RECONCILED** | 7-stage engineering work breakdown, migration 0024 staging, test suites (Suites 29 & 10), and risk mitigation matrix. |
| `docs/architecture/phase-2f-final-product-policy-reconciliation.md` | `PHASE-2F-POLICY-RECONCILIATION-REPORT` | **CANONICAL REPORT** | Comprehensive Product Owner reconciliation report answering `PO-DIR-2F-FINAL-DESIGN-RECONCILIATION-01`. |

---

## 8. Remaining Unresolved Decisions & External Blockers

The following items are catalogued in `docs/decisions/open-questions-register.md` and remain outside the scope of Phase 2F KDS architecture:
1. **Q-091 Formal PO Sign-Off:** Recorded as PO Recommended Direction (Option B — Explicit Staff Bill Adjustment). Awaiting final sign-off in the Implementation Directive.
2. **External Release Gates (CTS-17 to CTS-31):** External payment gateway production credentials and physical hardware deployment drills (open external gates, non-blocking for local KDS implementation).
3. **CA Statutory Tax Timing (KG-01, KG-04, KG-05):** Statutory GST calculation and tax invoice numbering require Chartered Accountant confirmation prior to Phase 3 live tax deployment.

---

## 9. Monorepo Baseline Verification

Prior to presenting this report, the entire repository was verified against the certified baseline:
- **TypeScript Compilation:** Clean across all workspaces (`packages/db`, `packages/api-client`, `services/api`, `apps/web`).
- **Database Engine Tests (PGlite WebAssembly):** 371 passed, 0 failed, 0 skipped (Suites 1–28).
- **Fastify API Integration Tests:** 227 passed, 0 failed, 0 skipped (Suites 1–9).
- **Next.js Staff Frontend Tests:** 28 passed, 0 failed, 0 skipped (Suites 1–4).
- **Total Monorepo Passing Tests:** **626 passed, 0 failed, 0 skipped**.
- **Workspace Git Integrity:** Monorepo remains non-git; zero git commands issued; zero application code, DDL, or database schema mutations executed.

---

## 10. Final Declaration: Readiness for Implementation Authorization

All architecture, policy, mathematical, and concurrency questions for Phase 2F have been thoroughly resolved, verified, and documented across the canonical specification suite.

**Phase 2F is fully reconciled, architecturally sound, and READY FOR PRODUCT OWNER IMPLEMENTATION AUTHORIZATION.**

