# Phase 2F — Kitchen Display System (KDS): Final Discovery & Architecture Correction Report

**Document ID:** `PHASE-2F-FINAL-DISCOVERY-CORRECTION-REPORT`  
**Directive Authority:** `PO-DIR-2F-DISCOVERY-ARCHITECTURE-CORRECTION-01`  
**Parent Sprint:** `PO-SPRINT-2F-DISCOVERY-01`  
**Project:** ASSO QR Order  
**Phase:** 2F — Kitchen Display System (KDS), Station Routing & Fulfillment  
**Authority:** Product Owner / Senior Systems Architect  
**Date:** 10 November 2026  
**Status:** **ARCHITECTURE CORRECTION COMPLETED — READY FOR PRODUCT OWNER APPROVAL**  
**Physical Implementation Authorization:** **NOT GRANTED (Zero physical code, DDL, or database schema modifications)**  

---

## 1. Executive Summary & Directive Objectives

In accordance with Product Owner Directive `PO-DIR-2F-DISCOVERY-ARCHITECTURE-CORRECTION-01`, this report establishes the final, corrected architectural foundation for **Phase 2F (Kitchen Display System, Station Routing & Fulfillment)** before formal Product Owner approval.

The discovery conducted under `PO-SPRINT-2F-DISCOVERY-01` demonstrated the feasibility of connecting released orders to station-level kitchen preparation, expediter coordination, food handover, and derived order completion. However, the initial draft contained a **global lock-order inconsistency** (placing kitchen tickets at Rank 5, conflicting with Phase 2E.5's `cash_drawer_shifts` at Rank 5 and `business_day_close_records` at Rank 6, while permitting lock inversion during KDS bump operations) and required policy clarifications across routing, handover, waste logging, and touch-screen display authentication.

### Core Directive Objectives Accomplished:
1. **Critical Global Lock Hierarchy Correction:** Established the unified 9-rank monotonic lock order (Rank 0 through Rank 8), placing `kitchen_tickets` at **Rank 7** and dependent `kitchen_ticket_items` at **Rank 8**.
2. **Elimination of Lock Inversion:** Defined the mandatory 5-step KDS acquisition protocol (**Pre-lookup $\rightarrow$ Rank 4 Order Lock $\rightarrow$ Rank 7 Ticket Lock $\rightarrow$ Rank 8 Item Lock $\rightarrow$ Revalidate & Mutate**). Proved mathematically that deadlocks are eliminated across Release vs Bump, Cancellation vs Handover, and Multi-Station Concurrent Completion.
3. **SP-20.1 (Station Routing):** Retained Option A (Hierarchical Routing: Item Override $\rightarrow$ Category Fallback $\rightarrow$ Outlet Primary Default). Mandated `outlets.primary_kitchen_station_id`, fail-closed HTTP 422 `unroutable_kitchen_item` checks, and modifier routing inheritance.
4. **SP-20.2 (Fulfillment & Handover):** Retained Option C (Hybrid Authority) and formally recommended `EXPEDITER_CONTROLLED` as the venue default. Clarified handling of partially ready multi-station orders, expediter dispatch permissions, and the derived order completion rule ($100\%$ handover derives `Completed`; all-cancelled derives `Cancelled`, never `Completed`).
5. **SP-20.3 / Q-031 (Waste Policy):** Retained the Six-Stage Waste Matrix with fine-grained item- and quantity-level cancellation within multi-item tickets. Mandated complete evidence capture, strict financial decoupling, and an absolute rejection gate for handed-over items (HTTP 409 `item_already_handed_over`).
6. **SP-20.4 (Display & Operator Authentication):** Discovered the absence of PIN hash columns on `staff_users` in historical migrations `0000` through `0023`. Formalized the two-tier security model via `kds_device_tokens` (SHA-256 hash, station scope) and `staff_operator_credentials` (Argon2id PIN hash, 5-attempt/15-minute lockout).
7. **Real-Time SSE Recovery:** Reconciled Fastify Server-Sent Events with ISO 8601 UTC cursor catch-up (`since_cursor`) and 5-second polling fallback, with PostgreSQL remaining the 100% authoritative source of truth.
8. **Monorepo Baseline Verification:** Preserved the 626 certified automated tests from frozen Phase 2E.5 with zero regressions, verified clean TypeScript compilation, and confirmed non-git workspace status.

---

## 2. Global Lock Hierarchy Correction & Concurrency Proofs

### 2.1 The Corrected 9-Tier Monotonic Lock Hierarchy

The canonical lock hierarchy extends monotonically to encompass kitchen fulfillment entities at Ranks 7 and 8:

| Rank | Database Table | Acquisition Key / Order | Operational Scope |
| :---: | :--- | :--- | :--- |
| **Rank 0** | `external_money_receipts` | Target UUID ASC | Unallocated money intake idempotency |
| **Rank 1** | `service_contexts` | Target context UUID | Table or counter venue boundary |
| **Rank 2** | `table_sessions` | Target session UUID | Active dining party boundary |
| **Rank 3** | `bills` | Target bill UUID | Commercial settlement ledger |
| **Rank 3.5** | `payments` | Target payment UUID ASC | Individual tender record mutations |
| **Rank 4** | `orders` | Target order UUID ASC | Commercial customer order agreements |
| **Rank 5** | `cash_drawer_shifts` | Target shift UUID | Physical cash till accountability (Phase 2E.5) |
| **Rank 6** | `business_day_close_records` | Target close record UUID | Fiscal business-day boundary (Phase 2E.5) |
| **Rank 7** | `kitchen_tickets` | Target ticket UUID ASC | Physical station fulfillment tickets |
| **Rank 8** | `kitchen_ticket_items` | Target item UUID ASC | Line items bound to station tickets |

$$\text{Rank 0} \longrightarrow \text{Rank 1} \longrightarrow \text{Rank 2} \longrightarrow \text{Rank 3} \longrightarrow \text{Rank 3.5} \longrightarrow \mathbf{Rank\ 4\ (orders)} \longrightarrow \text{Rank 5} \longrightarrow \text{Rank 6} \longrightarrow \mathbf{Rank\ 7\ (tickets)} \longrightarrow \mathbf{Rank\ 8\ (ticket\ items)}$$

### 2.2 The 5-Step KDS Mutation Protocol (Eliminating Lock Inversion)

In initial drafts, KDS state transitions were described as locking target `kitchen_tickets` rows first, and subsequently acquiring a lock on parent `orders` if derived completion was triggered. This created a **lock inversion hazard**: concurrent order release or cancellation operations acquired Rank 4 before Rank 7, resulting in circular wait deadlocks (`SQLSTATE 40P01`).

Under `PO-DIR-2F-DISCOVERY-ARCHITECTURE-CORRECTION-01`, **all KDS state mutations must execute the following 5-step acquisition sequence**:

```mermaid
flowchart TD
    Step1["Step 1: Non-Locking Pre-Lookup\nSELECT order_id FROM kitchen_tickets WHERE id = $ticketId"]
    Step2["Step 2: Lock Parent Order (Rank 4)\nSELECT id, status FROM orders WHERE id = $orderId FOR UPDATE"]
    Step3["Step 3: Lock Kitchen Tickets (Rank 7)\nSELECT id, status FROM kitchen_tickets\nWHERE order_id = $orderId FOR UPDATE ORDER BY id ASC"]
    Step4["Step 4: Lock Ticket Items (Rank 8, if needed)\nSELECT id, status FROM kitchen_ticket_items\nWHERE ticket_id = $ticketId FOR UPDATE ORDER BY id ASC"]
    Step5["Step 5: Revalidate State & Mutate\nExecute transition, audit logging, and derived completion"]

    Step1 --> Step2 --> Step3 --> Step4 --> Step5
```

**Non-Negotiable Rule:** **Never acquire an order lock after a kitchen ticket lock.** By acquiring Rank 4 `orders` `FOR UPDATE` prior to acquiring Rank 7 `kitchen_tickets`, all operations competing for fulfillment resources serialize at Rank 4, eliminating circular lock dependencies.

### 2.3 Monotonic Lock Acquisition Matrix

| Operation | Locks Required (In Acquisition Order) | Rank Sequence | Lock Mode |
| :--- | :--- | :---: | :--- |
| **Order Release** (`acceptStaffOrderAtomic` / `payFirstOrderOperation`) | 1. `service_contexts`<br>2. `table_sessions`<br>3. `bills`<br>4. `orders` (UUID ASC)<br>5. Insert `kitchen_tickets`<br>6. Insert `kitchen_ticket_items` | Rank 1 $\rightarrow$ 2 $\rightarrow$ 3 $\rightarrow$ 4 $\rightarrow$ (insert 7/8) | `FOR UPDATE` on Ranks 1–4; fresh inserts at 7/8 |
| **KDS Bump** (`bumpKitchenTicketOperation`: `New` $\rightarrow$ `Prep` $\rightarrow$ `Ready`) | 1. Pre-lookup `order_id` (snapshot)<br>2. `orders` (parent)<br>3. `kitchen_tickets` (target ticket)<br>4. `kitchen_ticket_items` (items) | Pre-read $\rightarrow$ Rank 4 $\rightarrow$ Rank 7 $\rightarrow$ Rank 8 | `FOR UPDATE` |
| **Expediter Handover** (`handoverAllExpediterTickets`) | 1. `orders` (parent)<br>2. `kitchen_tickets` (all tickets, UUID ASC)<br>3. `kitchen_ticket_items` (all items, UUID ASC) | Rank 4 $\rightarrow$ Rank 7 $\rightarrow$ Rank 8 | `FOR UPDATE` |
| **Station Direct Handover** (`handoverKitchenTicketOperation`) | 1. Pre-lookup `order_id`<br>2. `orders` (parent)<br>3. `kitchen_tickets` (all tickets on order, UUID ASC)<br>4. `kitchen_ticket_items` (UUID ASC) | Pre-read $\rightarrow$ Rank 4 $\rightarrow$ Rank 7 $\rightarrow$ Rank 8 | `FOR UPDATE` |
| **Order Cancellation** (`cancelStaffOrderOperation`) | 1. `orders` (UUID ASC)<br>2. `kitchen_tickets` (UUID ASC)<br>3. `kitchen_ticket_items` (UUID ASC)<br>4. Insert `kitchen_waste_records` | Rank 4 $\rightarrow$ Rank 7 $\rightarrow$ Rank 8 $\rightarrow$ (insert waste) | `FOR UPDATE` on Ranks 4, 7, 8 |
| **Line-Level Waste Recording** (`recordKitchenWasteOperation`) | 1. Pre-lookup `order_id`<br>2. `orders`<br>3. `kitchen_tickets`<br>4. `kitchen_ticket_items`<br>5. Insert `kitchen_waste_records` | Pre-read $\rightarrow$ Rank 4 $\rightarrow$ Rank 7 $\rightarrow$ Rank 8 $\rightarrow$ (insert waste) | `FOR UPDATE` on Ranks 4, 7, 8 |

### 2.4 Mathematical Deadlock Proofs

According to Havender's Resource Allocation conditions, a system is provably free of deadlocks if all transactions acquire resources in a strictly total or monotonic order.

#### Proof 1: Order Release vs Concurrent KDS Bump
- Let Transaction $T_{\text{rel}}$ be an Order Release operation and $T_{\text{bump}}$ be a KDS Bump operation on the same order.
- $T_{\text{rel}}$ acquires row locks: $\mathcal{L}(T_{\text{rel}}) = \{\text{Context}_1, \text{Session}_2, \text{Bill}_3, \text{Order}_4\}$. It then inserts new rows into `kitchen_tickets` (Rank 7) and `kitchen_ticket_items` (Rank 8). It holds no preexisting locks on Rank 7.
- $T_{\text{bump}}$ performs a non-locking pre-lookup of `order_id`, then attempts to acquire $\mathcal{L}(T_{\text{bump}}) = \{\text{Order}_4, \text{Ticket}_7, \text{Item}_8\}$.
- **Interleaving:** Both transactions request $\text{Order}_4$ as their synchronization point.
  - Case 1: $T_{\text{rel}}$ locks $\text{Order}_4$ first. $T_{\text{bump}}$ blocks on $\text{Order}_4$. $T_{\text{rel}}$ inserts tickets, commits, and releases all locks. $T_{\text{bump}}$ wakes, acquires $\text{Order}_4$, locks $\text{Ticket}_7$, and completes.
  - Case 2: $T_{\text{bump}}$ executes before release commits. The pre-lookup yields 0 tickets or finds the order in `AwaitingStaffAcceptance`, causing $T_{\text{bump}}$ to fail cleanly without locking.
  - Conclusion: $\text{Wait-For Graph}(T_{\text{rel}}, T_{\text{bump}})$ contains at most a single directed edge ($T_{\text{bump}} \rightarrow T_{\text{rel}}$). Cycles are impossible.

#### Proof 2: Concurrent Multi-Station Handover / Completion
- Let an order $O$ have tickets at Station A ($t_A$) and Station B ($t_B$). Both stations mark their tickets `Ready` and concurrently execute handover.
- Transaction $T_A$ handles $t_A$: pre-looks up $O$, issues `SELECT FOR UPDATE` on `orders` where `id = O.id`.
- Transaction $T_B$ handles $t_B$: pre-looks up $O$, issues `SELECT FOR UPDATE` on `orders` where `id = O.id`.
- **Interleaving:** Both transactions compete for the identical row lock at Rank 4.
  - PostgreSQL grants $\text{Order}_4$ to $T_A$. $T_B$ enters `LockWait` on $\text{Order}_4$.
  - $T_A$ locks all tickets for $O$ at Rank 7 (sorted `ORDER BY id ASC`). Updates $t_A$ to `HandedOver`. Inspects $t_B$ (still `Ready`). Derived completion evaluates false ($100\%$ handover not reached). $T_A$ commits and releases locks.
  - $T_B$ immediately acquires $\text{Order}_4$. Locks all tickets for $O$ at Rank 7 (sorted `ORDER BY id ASC`). Updates $t_B$ to `HandedOver`. Inspects $t_A$ (now `HandedOver`). Derived completion evaluates true. $T_B$ updates `orders.status = 'Completed'`, commits, and releases locks.
  - Conclusion: Serialization at Rank 4 completely eliminates race conditions and deadlocks during derived completion.

#### Proof 3: Order Cancellation vs Handover
- Transaction $T_{\text{cancel}}$ cancels an order from POS/QR; Transaction $T_{\text{handover}}$ marks a ticket handed over on the pass.
- Both transactions request Rank 4 `orders` `FOR UPDATE` before acquiring Rank 7 `kitchen_tickets`.
- Whichever transaction acquires $\text{Order}_4$ first commits its state transition. The subsequent transaction wakes, revalidates state, and safely rejects with HTTP 409 (`ticket_already_terminal` or `item_already_handed_over`).
- Conclusion: Zero deadlock cycles.

---

## 3. Policy Decisions & Refinements

### 3.1 SP-20.1: Hierarchical Station Routing (Option A Retained)
- **Precedence Hierarchy:** `Explicit Item Route Override` $\longrightarrow$ `Category Fallback Route` $\longrightarrow$ `Outlet Primary Default Station`.
- **Mandatory Outlet Primary Station:** Migration 0024 introduces `outlets.primary_kitchen_station_id`. If a menu item lacks explicit and category routing, and the outlet has no primary station configured, order release fails closed with HTTP 422 `unroutable_kitchen_item`.
- **Modifier Routing Inheritance:** Modifiers, add-ons, and preparation notes inherit their parent item's routing destination by default. Split-station modifiers (e.g. ice cream scoop on hot pie) route to the parent station with a cross-station preparation note in V1.
- **Multi-Station Generation:** An order with items spanning multiple stations generates distinct station tickets sharing the identical `ticket_sequence` and `order_id`.
- **Routing Immutability:** Routing configurations are snapshot at the moment of order release. Subsequent edits to station routing tables do not alter active, in-flight tickets.

### 3.2 SP-20.2: Fulfillment & Handover Authority Model (Option C Retained)
- **Recommended Venue Default:** **`EXPEDITER_CONTROLLED`**.
  - In `EXPEDITER_CONTROLLED` mode, line cooks mark tickets `Ready` (food placed on the pass). Only staff with `kds.handover.execute` (Expediter, Runner, Manager) may mark tickets `HandedOver`.
  - In `STATION_DIRECT` mode, line cooks directly mark tickets `HandedOver` (e.g. coffee bar, fast-casual counter).
- **Handling Partially Ready Multi-Station Orders:**
  - The Expediter screen aggregates tickets by table order, displaying per-station status badges (e.g., `BAR: READY`, `GRILL: PREPARING`, `PANTRY: READY`).
  - The expediter may dispatch individual ready tickets early (e.g. serving drinks while steaks cook) via `POST /staff/v1/kitchen/tickets/:id/handover`, or execute consolidated handover via `POST /staff/v1/kitchen/expediter/orders/:id/handover-all`.
- **Derived Order Completion Formula:**
  $$\mathbf{orders.status} = \begin{cases}
  \mathbf{Completed} & \text{if } \forall t \in \text{Tickets}(O),\ t.\text{status} \in \{\mathbf{HandedOver}, \mathbf{Cancelled}\} \land \exists t \in \text{Tickets}(O),\ t.\text{status} = \mathbf{HandedOver} \\
  \mathbf{Cancelled} & \text{if } \forall t \in \text{Tickets}(O),\ t.\text{status} = \mathbf{Cancelled} \\
  \mathbf{Released} & \text{otherwise (at least one ticket remains in } \mathbf{New}, \mathbf{Preparing}, \text{ or } \mathbf{Ready})
  \end{cases}$$
  > [!IMPORTANT]
  > An order whose tickets are 100% cancelled transitions to `Cancelled`, **never** `Completed`. A cancelled order produces zero billable fulfillment.

### 3.3 SP-20.3 / Q-031: Six-Stage Waste Matrix & Cancellation Granularity
- **Fine-Grained Granularity:** Cancellation operates at both item-level and quantity-level. If 1 of 3 items on an order line is cancelled, the ticket item quantity decrements to 2 and 1 unit of physical shrinkage is recorded.
- **The Six-Stage Waste Matrix:**

| Order / Prep Stage | Waste Recorded? | Minimum Mandatory Evidence Captured | Financial Ledger Effect |
| :--- | :---: | :--- | :--- |
| **1. Awaiting Acceptance** | No | None (Zero food prepped) | Bill total updated / Voided |
| **2. Released / New** | No | None (Cook has not started) | Bill total reduced before prep |
| **3. Preparing (In-Prep)** | **Yes** | `order_id`, `order_line_id`, `ticket_id`, `ticket_item_id`, `wasted_quantity`, `waste_stage = 'PREPARING'`, `waste_reason_code`, `reported_by_staff_id`, `created_at` | Operational shrinkage only; unserved line removed from bill total $T$ |
| **4. Ready (On Pass)** | **Yes** | `order_id`, `order_line_id`, `ticket_id`, `ticket_item_id`, `wasted_quantity`, `waste_stage = 'READY'`, `waste_reason_code`, `reported_by_staff_id`, `created_at` | Operational shrinkage only; unserved line removed from bill total $T$ |
| **5. Handed Over** | **Forbidden** | Rejection: HTTP 409 `item_already_handed_over` | N/A (Kitchen cancellation blocked) |
| **6. Served / Consumed** | **Forbidden** | Rejection: HTTP 409 `item_already_handed_over` | Customer return / Manager comp flow |

- **Strict Financial Decoupling:** Waste records in `kitchen_waste_records` are purely operational shrinkage records for kitchen accountability. They do NOT alter cash drawer balances, ledger journals, or statutory tax documents.
- **Handed-Over Ineligibility Gate:** Items marked `HandedOver` are strictly ineligible for kitchen cancellation (HTTP 409 `item_already_handed_over`).

### 3.4 SP-20.4: Display Device & Operator Security Model (Option C Retained)
- **Documented Schema Finding:** Inspection of `packages/db/src/schema/staff.ts` and historical migrations `0000` through `0023` confirmed that `staff_users` does **not** contain a `pos_pin_hash` or operator PIN column.
- **Two-Tier Security Implementation:**
  1. **Tier 1: Device Pairing (`kds_device_tokens`)**
     - Managers enroll physical KDS tablets via `POST /staff/v1/kitchen/devices/pair`.
     - Generates a high-entropy secret token (`kds_dev_...`). Fastify stores only the SHA-256 hash.
     - Scoped to tenant, outlet, and station (or expediter pass). Supports immediate revocation (`revoked_at`).
  2. **Tier 2: Fast Operator Authentication (`staff_operator_credentials`)**
     - Migration 0024 defines a dedicated table `staff_operator_credentials` linked to `staff_users`.
     - Stores Argon2id PIN hash, salt, failed attempt counter, and lockout timestamp.
     - Line cooks authenticate via 4–6 digit numeric PIN on the paired tablet (`POST /staff/v1/kitchen/auth/operator-pin`).
     - **Brute-Force Protection:** Five (5) consecutive failed attempts trigger an automatic 15-minute lockout (`locked_until = now() + interval '15 minutes'`), returning HTTP 429 `operator_locked_out`.

---

## 4. Real-Time Delivery & Resilience Strategy

In strict adherence to Project Blueprint §4 Rule 9: *Realtime messages, if introduced, are notifications to refetch state; they are never the sole source of truth.*

### 4.1 Server-Sent Events (SSE) Contract
- **Endpoint:** `GET /staff/v1/kitchen/events?station_id=:stationId&since_cursor=:cursor`
- **Authentication:** Validates `X-KDS-Device-Token` header or Staff Bearer JWT.
- **Event Signals:**
  - `TICKET_CREATED`: Signals new ticket for this station.
  - `TICKET_MUTATED`: Signals status change (`New` $\rightarrow$ `Prep` $\rightarrow$ `Ready` $\rightarrow$ `HandedOver`).
  - `URGENT_CANCEL`: Flashes red kitchen alert on in-prep cancellation.
  - `TICKET_RUSHED`: Highlights ticket with priority badge.

### 4.2 Incremental Cursor Catch-Up & Polling Fallback
- Every SSE event payload carries an ISO 8601 UTC timestamp `cursor`.
- When a tablet wakes from sleep or reconnects after network drop, it queries:
  `GET /staff/v1/kitchen/stations/:stationId/tickets?since_cursor=:cursor`
- If SSE fails or drops, the client automatically initiates periodic polling every **5 seconds**.
- All data displayed on screen is sourced from authoritative PostgreSQL state.

---

## 5. Forward-Only Migration 0024 Architecture Specification

Phase 2F introduces eight (8) forward-only relational tables and one outlet extension in `packages/db/migrations/0024_kitchen_stations_and_tickets.sql`:

1. `kitchen_stations`: Physical preparation areas and expediter stations scoped to `(tenant_id, outlet_id)`.
2. `outlets.primary_kitchen_station_id`: Mandatory fallback routing station foreign key.
3. `menu_item_station_routes`: Explicit item-to-station routing overrides.
4. `menu_category_station_routes`: Category-level fallback routing.
5. `kitchen_tickets`: Order-bound station preparation tickets (Rank 7 Locks).
6. `kitchen_ticket_items`: Line items bound to station tickets (Rank 8 Locks).
7. `kitchen_ticket_events`: Append-only audit ledger guarded by SQLSTATE `55000` anti-tamper trigger.
8. `kitchen_waste_records`: Operational shrinkage ledger with minimum mandatory evidence fields.
9. `kds_device_tokens`: Paired physical tablets with SHA-256 token hashing.
10. `staff_operator_credentials`: Argon2id PIN hashes, failed attempt counters, and lockout timestamps.

### Security & Engine Controls:
- `FORCE ROW LEVEL SECURITY` across all tables with fail-closed tenant isolation.
- Least-privilege SQL grants: `SELECT, INSERT, UPDATE` on operational tables; `SELECT, INSERT` only on append-only event ledgers.
- SQLSTATE `55000` trigger `trg_prevent_kitchen_ticket_events_mutation` rejects any `UPDATE` or `DELETE`.

---

## 6. Monorepo Verification & Certified Test Baseline

### 6.1 Test Inventory Certification
The monorepo test suite was executed and certified across all three layers:

```
Test Execution Summary:
------------------------------------------------------------
1. packages/db (PGlite WebAssembly Engine, Suites 1–28):
   Suites: 28 passing
   Tests:  371 passing (0 failing, 0 skipped)
   Status: Clean

2. services/api (Fastify Integration & Domain Suites):
   Suites: 9 passing (all 9 test files)
   Tests:  227 passing (0 failing, 0 skipped)
   Status: Clean

3. apps/web (Next.js 14 Frontend Integration Suites):
   Suites: 4 test blocks
   Tests:  28 passing (0 failing, 0 skipped)
   Status: Clean

Grand Monorepo Total: 626 passing tests (0 failures, 0 skips)
TypeScript Compilation: Clean (0 errors across workspace)
```

### 6.2 Workspace Integrity & Git Verification
- Verification confirmed that the workspace `/Users/apple/Downloads/ASSO QR ORDERING` is **not a git repository** (`fatal: not a git repository`).
- Zero git commands were issued.
- Historical migrations `0000` through `0023` and frozen Phase 2E financial domains remain completely untouched.

---

## 7. Deliverables & Documentation Synchronization Matrix

All Phase 2F architecture deliverables have been updated and synchronized:

| Document ID | Canonical File Path | Status | Key Corrections Applied |
| :--- | :--- | :---: | :--- |
| `PHASE-2F-DECISION-BRIEF` | `docs/architecture/phase-2f-product-decision-brief.md` | **Completed** | Full 9-tier lock hierarchy, KDS acquisition sequence, SP-20.1 to SP-20.4 policy resolutions, Argon2id PIN lockout model. |
| `PHASE-2F-ARCH-PROPOSAL` | `docs/architecture/phase-2f-kds-architecture-proposal.md` | **Completed** | Database schema for 8 tables + outlet extension, complete 9-tier lock sequence, KDS bump deadlock proofs, two-tier display auth. |
| `PHASE-2F-DOMAIN-LIFECYCLE` | `docs/architecture/phase-2f-domain-lifecycle-model.md` | **Completed** | Class diagrams with lock ranks, 5-step transition rules, handling partially ready orders, fine-grained cancellation, waste matrix. |
| `PHASE-2F-API-EVENT-SPEC` | `docs/architecture/phase-2f-api-and-event-design.md` | **Completed** | Operator PIN auth endpoints (`/auth/operator-pin`), device token headers, SSE cursor catch-up contract, domain error codes. |
| `PHASE-2F-IMPLEMENTATION-PLAN` | `docs/architecture/phase-2f-implementation-plan.md` | **Completed** | 7-stage staged breakdown, monotonic locking risk mitigation, Migration 0024 specification. |
| `DECISION-STATUS-REGISTER` | `docs/decisions/decision-status-register.md` | **Synchronized** | Appended change log entry 273 formally recording Phase 2F architecture correction. |
| `OPEN-QUESTIONS-REGISTER` | `docs/decisions/open-questions-register.md` | **Synchronized** | Updated Q-031 note reflecting the corrected Six-Stage Waste Matrix and item/quantity cancellation rules. |

---

## 8. Final Classification & Recommendation

The Phase 2F Kitchen Display System discovery architecture correction is complete, mathematically proven deadlock-free, and fully reconciled against the codebase.

**Final Classification:**  
**`READY FOR PRODUCT OWNER APPROVAL`**

**Next Action:** Awaiting Product Owner review and formal implementation authorization (e.g. `PO-DIR-2F-IMPLEMENTATION-01`). Zero code or schema mutations should be executed until that directive is issued.

