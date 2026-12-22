# Phase 2F — Kitchen Display System (KDS): Domain Lifecycle & State Model

**Document ID:** `PHASE-2F-DOMAIN-LIFECYCLE-MODEL`  
**Directive Authority:** `PO-DIR-2F-QUANTITY-AND-BILLING-FINAL-CORRECTION-01` (Baseline: `PO-DIR-2F-FINAL-DESIGN-RECONCILIATION-01`, `PO-DIR-2F-PRODUCT-DECISIONS-AND-FINALIZATION-01`, `PO-DIR-2F-DISCOVERY-ARCHITECTURE-CORRECTION-01`, `PO-SPRINT-2F-DISCOVERY-01`)  
**Project:** ASSO QR Order  
**Phase:** 2F — Kitchen Display System (KDS), Station Routing & Fulfillment  
**Authority:** Product Owner / Senior Systems Architect  
**Date:** 10 November 2026  
**Status:** **PRODUCT OWNER RECONCILED — DOMAIN LIFECYCLE MODEL (Implementation Gated)**  
**Implementation Authorization:** NOT YET GRANTED (Zero physical code, DDL, or database schema modifications)  

---

## 1. Domain Model Hierarchy & Entity Separation

Per [PRD v1 Draft §2 Rule 3](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/reference/ASSO_QR_Order_PRD_v1_Draft.md#L45) and [Blueprint v0.2 §8](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/reference/ASSO_QR_Order_Project_Blueprint_v0.2.md#L151), the domain model strictly separates distinct business concepts:
1. **Customer Order Status (`orders.status`):** Tracks commercial agreement, payment gating, and customer-facing lifecycle.
2. **Kitchen Ticket Status (`kitchen_tickets.status`):** Tracks operational execution at a physical preparation station.
3. **Ticket Line Quantities & Status (`kitchen_ticket_items`):** Tracks item-level readiness and quantity conservation within a station ticket.
4. **Kitchen Waste Record (`kitchen_waste_records`):** Tracks operational shrinkage and spoiled ingredients independently of financial ledgers.
5. **Kitchen Station Event Cursor (`kitchen_station_event_cursors`):** Tracks commit-ordered monotonic stream sequences per station without `BIGSERIAL` race hazards.

```mermaid
classDiagram
    direction TB
    class Order {
        +UUID id (Rank 4 Lock)
        +String status
        +Int dailyOrderNumber
        +DateTime releasedAt
        +DateTime terminalAt
    }
    class KitchenTicket {
        +UUID id (Rank 7 Lock)
        +UUID orderId
        +UUID stationId
        +String status
        +DateTime prepStartedAt
        +DateTime readyAt
        +DateTime handedOverAt
        +Boolean isRush
    }
    class KitchenTicketItem {
        +UUID id (Rank 8 Lock)
        +UUID ticketId
        +UUID orderLineId
        +String itemName
        +String status
        +Int orderedQuantity
        +Int preparedQuantity
        +Int handedOverQuantity
        +Int cancelledPrePrepQuantity
        +Int wastedInPrepQuantity
        +Int wastedReadyQuantity
        +Int awaitingFulfillmentQuantity
    }
    class KitchenStationEventCursor {
        +UUID stationId (Rank 9 Lock)
        +BigInt lastSequence
        +DateTime updatedAt
    }
    class KitchenWasteRecord {
        +UUID id
        +UUID orderId
        +UUID orderLineId
        +UUID ticketId
        +UUID ticketItemId
        +String wasteStage
        +String wasteReasonCode
        +Int wastedQuantity
        +UUID reportedByStaffId
        +UUID approvedByStaffId
        +DateTime createdAt
    }
    class StaffOperatorCredential {
        +UUID id
        +UUID staffUserId
        +String pinHash (Argon2id)
        +Int failedAttempts
        +DateTime lockedUntil
    }
    class KDSDeviceToken {
        +UUID id
        +UUID outletId
        +UUID stationId
        +String deviceTokenHash (SHA-256)
        +DateTime revokedAt
    }

    Order "1" --> "1..*" KitchenTicket : generates upon release (Rank 4 -> 7)
    KitchenTicket "1" --> "1..*" KitchenTicketItem : contains (Rank 7 -> 8)
    KitchenTicket "1" --> "0..*" KitchenWasteRecord : records shrinkage on cancellation
    KitchenTicketItem "1" --> "0..*" KitchenWasteRecord : records item-level waste
    KitchenTicket "1" --> "1" KitchenStationEventCursor : advances sequence upon mutation (Rank 8 -> 9)
```

### 1.1 Commercial Quantity Conservation vs. Independent Physical Production

Per Product Owner Directive `PO-DIR-2F-QUANTITY-AND-BILLING-FINAL-CORRECTION-01`, commercial order quantities and physical kitchen production are decoupled into two distinct, non-conflicting models:

#### 1. Commercial Quantity Conservation Law
For every `kitchen_ticket_items` record:
1. **Preservation of Original Intent:** The original ordered quantity `ordered_quantity` ($Q_{\text{ordered}}$) is permanently immutable and never decremented.
2. **Exhaustive Category Partitioning:**
   $$Q_{\text{ordered}} = Q_{\text{handed\_over}} + Q_{\text{cancelled}} + Q_{\text{awaiting\_fulfillment}}$$
   - All quantities are non-negative integers ($Q \ge 0$).
   - `handed_over_quantity`: Commercial units successfully handed over to guest/server.
   - `cancelled_quantity`: Commercial units cancelled by customer/staff. Cancellation stage (`PRE_PREP`, `IN_PREP`, `READY`) and reason code are preserved as attributes of the cancellation record.
   - `awaiting_fulfillment_quantity`: Commercial units remaining to be prepared and served.
3. **Database Constraint:** Enforced at the engine level by `chk_ticket_items_quantity_conservation`.
4. **Readiness Bound:** Prepared units ready on pass satisfy $0 \le Q_{\text{prepared}} \le Q_{\text{awaiting\_fulfillment}}$.
5. **Modifier Double-Counting Guard:** Customizations and add-on instructions inherit parent item routing and do **not** contribute independent units to $Q_{\text{ordered}}$ unless explicitly structured as independent commercial order lines.

#### 2. Independent Physical Preparation & Kitchen Waste Model
Physical kitchen activity occurs in the real world and is tracked in `kitchen_waste_records` independently from commercial line quantities:
- **Multiple Preparation Attempts:** One ordered commercial unit may undergo multiple physical preparation attempts.
- **Physical Waste Logging:** If an attempt fails (e.g. patty dropped, steak overcooked, sauce split), an operational waste entry is logged to `kitchen_waste_records`.
- **Culinary Re-cook / Replacement:** The station cook re-fires a replacement attempt to fulfill the awaiting commercial unit without cancelling the commercial order line.
- **Waste May Exceed Ordered:** Cumulative physical waste ($Q_{\text{wasted}}$) across attempts may lawfully exceed the commercial ordered quantity ($Q_{\text{ordered}}$) without violating commercial conservation.
- **Mandatory Provenance:** Every waste event retains: `order_id`, `order_line_id`, `ticket_id`, `ticket_item_id`, `waste_stage` (`IN_PREPARATION` | `READY`), `wasted_quantity`, `waste_reason_code`, `reported_by_staff_id`, `created_at`.
- **Zero Duplicate Billing:** Physical re-cook attempts and food waste never alter commercial line quantities and cannot cause the customer to be billed for duplicate units.

#### 3. Mathematical Demonstration: One-Burger, One-Wasted-Patty, One-Replacement Scenario
Consider a customer ordering 1 Smash Burger ($Q_{\text{ordered}} = 1$ at ₹250):
1. **Initial Order Release:**
   - Commercial: $Q_{\text{ordered}} = 1, Q_{\text{awaiting}} = 1, Q_{\text{handed\_over}} = 0, Q_{\text{cancelled}} = 0$. ($1 = 0 + 0 + 1$).
   - Physical: Attempt 1 begins on the grill.
2. **Attempt 1 Fails (Patty Dropped on Floor):**
   - The line cook drops the patty on the floor.
   - The cook logs physical food loss: `kitchen_waste_records` inserts 1 row:
     `{ wasted_quantity: 1, waste_stage: 'IN_PREPARATION', waste_reason_code: 'DROPPED_FLOOR', reported_by_staff_id: cook_id }`.
   - **Crucial Boundary:** The commercial item is **NOT cancelled**. The table still expects their burger!
   - Commercial state remains: $Q_{\text{ordered}} = 1, Q_{\text{awaiting}} = 1, Q_{\text{handed\_over}} = 0, Q_{\text{cancelled}} = 0$.
3. **Attempt 2 (Cook Re-fires Replacement Patty):**
   - Cook puts a fresh patty on the grill.
   - Cook finishes and marks ticket item `Ready` ($Q_{\text{prepared}} = 1$).
   - Runner delivers the burger to the table (`HandedOver`).
4. **Final State Verification:**
   - Commercial Quantity State: $Q_{\text{ordered}} = 1, Q_{\text{handed\_over}} = 1, Q_{\text{cancelled}} = 0, Q_{\text{awaiting}} = 0$.
     Conservation holds: $1 = 1 + 0 + 0$.
   - Physical Waste Ledger: 1 physical patty recorded as kitchen shrinkage.
   - Total Physical Patties Used: 2 (1 wasted + 1 delivered).
   - Customer Billing: Customer is billed for exactly 1 Smash Burger (₹250). Physical waste is absorbed as venue shrinkage and is NOT passed to the customer.

---

## 2. Kitchen Ticket Lifecycle State Machine

The canonical kitchen ticket state machine is defined in [Decision Register v0.7 §5.3](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/reference/ASSO_QR_Order_Decision_Register_and_State_Diagrams_v0.7.md#L360):

```mermaid
stateDiagram-v2
    direction TB
    [*] --> New: Order Released (QR / POS / Pay-First)
    
    New --> Preparing: Cook starts work (kds.station.bump)
    New --> Cancelled: Pre-prep cancel (Zero waste)
    
    Preparing --> Ready: Prep finished (kds.station.bump)
    Preparing --> Cancelled: Cook cancel (Mandatory waste record)
    Preparing --> Preparing: Spoilage / re-cook (Logs waste, continues prep)
    
    Ready --> HandedOver: Handover / Served (kds.handover.execute)
    Ready --> Preparing: Supervisor recall / rework (kds.ticket.recall)
    Ready --> Cancelled: No-show / spoiled on pass (Waste record)
    
    HandedOver --> [*]
    Cancelled --> [*]
```

### 2.1 State Definitions & Transition Rules

All state mutations must adhere strictly to the monotonic lock acquisition protocol: **Pre-lookup $\rightarrow$ Rank 4 Order Lock $\rightarrow$ Rank 7 Ticket Lock $\rightarrow$ Rank 8 Item Lock $\rightarrow$ Rank 9 Station Cursor Lock $\rightarrow$ Revalidate & Mutate**.

| Transition | From State | To State | Trigger / Command | Actor Permissions | Validation Invariants, Quantity State & Lock Order |
| :--- | :---: | :---: | :--- | :--- | :--- |
| **Release Generate** | `[*]` | `New` | Order Release (`acceptStaffOrderAtomic` / `payFirstOrderOperation`) | System (Atomic with Release) | Locks Ranks 1–4. Inserts `kitchen_tickets` (Rank 7) and `kitchen_ticket_items` (Rank 8). Locks station cursors (Rank 9, sorted UUID ASC). Initial quantities: $Q_{\text{awaiting}} = Q_{\text{ordered}}$, other quantities = 0. Distinct ticket per station. Fail-closed if item unroutable (HTTP 422 `unroutable_kitchen_item`). |
| **Start Prep** | `New` | `Preparing` | `POST /staff/v1/kitchen/tickets/:id/bump` | Cook, Server, Manager (`kds.station.bump`) | Locks Rank 4 Order, then Rank 7 Ticket, Rank 8 Items, Rank 9 Station Cursor. Sets `prep_started_at = now()`, `last_actor_staff_id`. Emits audit event with commit-ordered `station_sequence`. |
| **Mark Ready** | `Preparing` | `Ready` | `POST /staff/v1/kitchen/tickets/:id/bump` | Cook, Server, Manager (`kds.station.bump`) | Locks Rank 4 Order, then Rank 7 Ticket, Rank 8 Items, Rank 9 Station Cursor. Increments $Q_{\text{prepared}}$. Sets `ready_at = now()`, `last_actor_staff_id`. Child items transition to `Ready`. Broadcasts `TICKET_READY` via SSE to Expediter screen. |
| **Recall Ticket** | `Ready` | `Preparing` | `POST /staff/v1/kitchen/tickets/:id/recall` | Shift Supervisor, Manager, Owner (`kds.ticket.recall`) | Locks Rank 4 Order, then Rank 7 Ticket, Rank 8 Items, Rank 9 Station Cursor. Allowed only before handover. Resets `ready_at = null`. Decrements $Q_{\text{prepared}}$. Mandatory notes required. |
| **Execute Handover (Expediter)** | `Ready` | `HandedOver` | `POST /staff/v1/kitchen/expediter/orders/:id/handover-all` or `/tickets/:id/handover` | Expediter, Runner, Manager (`kds.handover.execute`) | Default mode (`EXPEDITER_CONTROLLED`). Expediter verifies all station tickets on order. Locks Rank 4 Order, then all Rank 7 Tickets (UUID ASC), Rank 8 Items, and Rank 9 Station Cursors (UUID ASC). Increments $Q_{\text{handed\_over}}$, decrements $Q_{\text{awaiting}}$ to 0. Sets `handed_over_at = now()`, `terminal_at = now()`. Child items set to `HandedOver`. Triggers commercial quantity-level order completion derivation. |
| **Execute Handover (Direct)** | `Ready` | `HandedOver` | `POST /staff/v1/kitchen/tickets/:id/handover` | Cook, Server, Manager (`kds.handover.execute`) | Used when outlet is configured for `STATION_DIRECT`. Cook hands over food directly to guest or server. Increments $Q_{\text{handed\_over}}$, decrements $Q_{\text{awaiting}}$ to 0. Locks Rank 4 Order, then Rank 7 Ticket, Rank 8 Items, Rank 9 Station Cursor. Sets `handed_over_at = now()`. Triggers order completion derivation. |
| **Failed Prep Attempt (Re-cook)** | `Preparing` | `Preparing` | `POST /staff/v1/kitchen/tickets/:id/log-waste` | Cook, Manager (`kds.waste.record`) | Physical food loss during cooking (e.g. dropped patty). Commercial item is NOT cancelled ($Q_{\text{cancelled}}$ unchanged, $Q_{\text{awaiting}}$ unchanged). Inserts row into `kitchen_waste_records` with `waste_stage = 'PREPARING'`. Cook re-fires item. Locks Rank 4 $\rightarrow$ 7 $\rightarrow$ 8 $\rightarrow$ 9. |
| **Cancel (Pre-Prep)** | `New` | `Cancelled` | `POST /staff/v1/orders/:id/cancel-lines` | Staff with `orders.cancel` | Locks Rank 4 Order, then Rank 7 Ticket, Rank 8 Items, Rank 9 Station Cursor. Increments commercial $Q_{\text{cancelled}}$, decrements $Q_{\text{awaiting}}$. Sets `terminal_at = now()`. Zero physical waste logged. |
| **Cancel (In-Prep)** | `Preparing` | `Cancelled` | `POST /staff/v1/orders/:id/cancel-lines` or `/tickets/:id/cancel` | Staff with `orders.cancel` | Locks Rank 4 Order, then Rank 7 Ticket, Rank 8 Items, Rank 9 Station Cursor. Increments commercial $Q_{\text{cancelled}}$, decrements $Q_{\text{awaiting}}$. Sets `terminal_at = now()`. Inserts `kitchen_waste_records` with `waste_stage = 'PREPARING'` and mandatory reason code. |
| **Cancel (On Pass)** | `Ready` | `Cancelled` | `POST /staff/v1/orders/:id/cancel-lines` or `/tickets/:id/cancel` | Staff with `orders.cancel` | Locks Rank 4 Order, then Rank 7 Ticket, Rank 8 Items, Rank 9 Station Cursor. Increments commercial $Q_{\text{cancelled}}$, decrements $Q_{\text{prepared}}$ and $Q_{\text{awaiting}}$. Sets `terminal_at = now()`. Inserts `kitchen_waste_records` with `waste_stage = 'READY'` and mandatory reason code. |

---

## 3. Order Completion Derivation Engine

### 3.1 The Order Status Invariant
In `packages/db/src/schema/orders.ts`, the canonical check constraint enforces:
```sql
CONSTRAINT "chk_orders_status_valid" CHECK (
    status IN ('AwaitingStaffAcceptance', 'AwaitingPayment', 'Released', 'Completed', 'Rejected', 'Expired', 'Cancelled')
)
```

An order in `Released` status cannot be settled by [`settleBillOperation`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/services/api/src/domain/settlement-service.ts#L600) until it transitions to `Completed`.

### 3.2 Commercial Quantity Mathematical Derivation Rule
When any kitchen ticket item transitions state, the domain engine aggregates all constituent commercial line quantities across all station tickets for parent order $O$:
- $Q_{\text{ordered}}(O) = \sum_{i \in \text{Items}(O)} i.\text{ordered\_quantity}$
- $Q_{\text{handed\_over}}(O) = \sum_{i \in \text{Items}(O)} i.\text{handed\_over\_quantity}$
- $Q_{\text{cancelled}}(O) = \sum_{i \in \text{Items}(O)} i.\text{cancelled\_quantity}$
- $Q_{\text{awaiting}}(O) = \sum_{i \in \text{Items}(O)} i.\text{awaiting\_fulfillment\_quantity}$

$$\mathbf{orders.status} = \begin{cases}
\mathbf{Completed} & \text{if } Q_{\text{handed\_over}}(O) > 0 \land Q_{\text{awaiting}}(O) = 0 \\
\mathbf{Cancelled} & \text{if } Q_{\text{handed\_over}}(O) = 0 \land Q_{\text{awaiting}}(O) = 0 \land Q_{\text{cancelled}}(O) = Q_{\text{ordered}}(O) \\
\mathbf{Released} & \text{if } Q_{\text{awaiting}}(O) > 0 \\
\mathbf{Rejected} & \text{preserved from pre-release intake rejection} \\
\mathbf{Expired} & \text{preserved from pre-release payment hold expiry}
\end{cases}$$

> [!IMPORTANT]
> **Exact Derived Terminal Rules & Invariants (PO-DIR-2F-QUANTITY-AND-BILLING-FINAL-CORRECTION-01):**
> 1. **Completed:** At least one commercial quantity handed over ($Q_{\text{handed\_over}} > 0$) AND zero commercial quantity awaiting fulfillment ($Q_{\text{awaiting}} = 0$). Unlocks downstream bill settlement under Option 2A ($N = T$).
> 2. **Cancelled:** Zero commercial quantity handed over ($Q_{\text{handed\_over}} = 0$) AND zero commercial quantity awaiting fulfillment ($Q_{\text{awaiting}} = 0$), with all ordered commercial quantities accounted for as cancelled ($Q_{\text{cancelled}} = Q_{\text{ordered}}$).
> 3. **Released:** Positive commercial quantity remains awaiting fulfillment ($Q_{\text{awaiting}} > 0$). Bill settlement remains strictly blocked.
> 4. **All-Waste Cancellation Rule:** If all items in an order are cancelled due to physical kitchen waste / spoilage without any portion being served ($Q_{\text{cancelled}} = Q_{\text{ordered}}$ and $Q_{\text{handed\_over}} = 0$), the order outcome is **`Cancelled`**, NEVER `Completed`. An all-waste order must never be marked `Completed`.
> 5. **Modifier & Add-on Double-Counting Guard:** Modifier and add-on selections (e.g. extra cheese, oat milk) inherit their parent order line's station routing and are nested under the parent ticket item. They must **never double-count** parent commercial quantities in the quantity conservation equation unless separately defined as independent fulfillable order lines.

### 3.3 Atomic Transition Execution
When any KDS mutation transitions a ticket or item:
1. The domain service holds the Rank 4 lock on parent `orders` (`FOR UPDATE`).
2. Evaluates the order quantity derivation rule.
3. If true, atomically updates:
   ```sql
   UPDATE "orders"
   SET "status" = 'Completed',
       "terminal_at" = now()
   WHERE "id" = ${orderId}::uuid
     AND "status" = 'Released';
   ```
4. Emits structured log and triggers table session completion check.
5. Downstream bill settlement (`POST /staff/v1/bills/:id/settle`) evaluates `status NOT IN ('Completed', 'Cancelled', 'Rejected', 'Expired')` and finds **0 active orders**, allowing settlement to commit!

---

## 4. Multi-Station Order Flow Scenario & Mixed-Station Partial Cancellation

Consider a real-world table order containing items routed across three distinct stations:
- **Line 1:** 2x Cold Beer $\longrightarrow$ **Station: BAR** ($Q_{\text{ordered}} = 2$)
- **Line 2:** 2x Wagyu Burger $\longrightarrow$ **Station: GRILL** ($Q_{\text{ordered}} = 2$)
- **Line 3:** 1x Chocolate Lava Cake $\longrightarrow$ **Station: PANTRY** ($Q_{\text{ordered}} = 1$)

Total Order Commercial Quantities: $Q_{\text{ordered}} = 5, Q_{\text{awaiting}} = 5, Q_{\text{handed\_over}} = 0, Q_{\text{cancelled}} = 0$.

### 4.1 Timeline Progression with Partial Cancellation:

```
T0: Order #42 Released (status = 'Released')
    ├── Ticket #42-BAR (2x Cold Beer, Q_awaiting = 2)
    ├── Ticket #42-GRILL (2x Wagyu Burger, Q_awaiting = 2)
    └── Ticket #42-PANTRY (1x Chocolate Lava Cake, Q_awaiting = 1)

T1: Bar marks drinks Ready -> HandedOver (Q_handed_over = 2, Q_awaiting = 3; Order remains Released)
    - Customer receives drinks immediately.

T2: Customer cancels 1 Wagyu Burger while in Preparing:
    - Grill Ticket Item: Q_ordered = 2, Q_cancelled = 1, Q_awaiting = 1.
    - Physical food loss: waste record logged in kitchen_waste_records for 1 unit at stage PREPARING.
    - Grill Ticket remains Preparing for the 1 remaining burger.
    - Order commercial summary: Q_handed_over = 2, Q_cancelled = 1, Q_awaiting = 2. Order remains Released.

T3: Grill marks 1 remaining burger Ready; Pantry marks 1 Cake Ready.
    - Expediter Pass shows: Bar [HandedOver: 2/2], Grill [Ready: 1/1, Cancelled: 1], Pantry [Ready: 1/1].

T4: Expediter executes Handover for Grill and Pantry:
    - Grill: Q_handed_over = 1, Q_awaiting = 0. Ticket #42-GRILL status = 'HandedOver'.
    - Pantry: Q_handed_over = 1, Q_awaiting = 0. Ticket #42-PANTRY status = 'HandedOver'.
    - Aggregate Order Evaluation:
      Q_handed_over = 2 (Beer) + 1 (Burger) + 1 (Cake) = 4
      Q_cancelled = 1 (Burger cancelled in prep)
      Q_awaiting = 0
      Derivation Rule: Q_handed_over (4) > 0 and Q_awaiting == 0 -> Order status transitions to 'Completed'!
```

#### Deterministic Invariant Verifications in this Scenario:
1. **Commercial Quantity Conservation:** $Q_{\text{ordered}} (5) = Q_{\text{handed\_over}} (4) + Q_{\text{cancelled}} (1) + Q_{\text{awaiting}} (0)$. Strictly balanced at all times.
2. **Physical Shrinkage Decoupled:** The 1 wasted patty is logged in `kitchen_waste_records` for inventory loss control, with zero direct ledger mutation.
3. **Plate Synchronization:** Partially ready items do not force early completion.
4. **No Phantom Completion:** The order only completed when $Q_{\text{awaiting}} = 0$.

---

## 5. Partial Cancellation, Line/Quantity Granularity & Waste Model (SP-20.3 / Q-031)

### 5.1 Item-Level and Quantity-Level Cancellation Granularity
Restaurant orders frequently undergo partial modifications (e.g. 1 of 3 steaks cancelled; or dessert cancelled while mains are served).

Phase 2F enforces fine-grained operational cancellation:
1. **Quantity Conservation Splitting:** If 1 of 3 items on an order line is cancelled:
   - `ordered_quantity` remains 3 (strictly preserved).
   - `awaiting_fulfillment_quantity` decrements from 3 to 2.
   - If pre-prep, `cancelled_pre_prep_quantity` increments from 0 to 1 (zero waste).
   - If in-prep, `wasted_in_prep_quantity` increments from 0 to 1, and `kitchen_waste_records` logs `wasted_quantity = 1` with stage `PREPARING`.
2. **Line-Level Ticket Cancellation:** If an entire ticket item is cancelled while peer items on the same station ticket continue cooking, only the affected `kitchen_ticket_items` row transitions to `Cancelled`. The station ticket remains active for the remaining lines.
3. **Handed-Over Ineligibility Gate:** Items or tickets already marked `HandedOver` are strictly **ineligible for kitchen cancellation**. Attempting to cancel a handed-over item returns HTTP 409 `item_already_handed_over`. Handed-over items must follow the post-handover financial return / manager comp workflow in Phase 2E.4A-2.

### 5.2 Six-Stage Waste Matrix & Minimum Evidence Fields

| Order / Prep Stage | Waste Recorded? | Minimum Mandatory Evidence Captured | Financial Ledger Effect |
| :--- | :---: | :--- | :--- |
| **1. Awaiting Acceptance** | No | None (Zero food prepped) | Bill total updated / Voided |
| **2. Released / New** | No | None (Cook has not started) | Bill total reduced before prep |
| **3. Preparing (In-Prep)** | **Yes** | `order_id`, `order_line_id`, `ticket_id`, `ticket_item_id`, `wasted_quantity`, `waste_stage = 'PREPARING'`, `waste_reason_code`, `reported_by_staff_id`, `created_at` | Operational shrinkage only; unserved line removed from bill total $T$ |
| **4. Ready (On Pass)** | **Yes** | `order_id`, `order_line_id`, `ticket_id`, `ticket_item_id`, `wasted_quantity`, `waste_stage = 'READY'`, `waste_reason_code`, `reported_by_staff_id`, `created_at` | Operational shrinkage only; unserved line removed from bill total $T$ |
| **5. Handed Over** | **Forbidden** | Rejection: HTTP 409 `item_already_handed_over` | N/A (Kitchen cancellation blocked) |
| **6. Served / Consumed** | **Forbidden** | Rejection: HTTP 409 `item_already_handed_over` | Customer return / Manager comp flow |

### 5.3 Strict Financial Separation & Q-091 Open Bill Adjustment Policy

Per Product Owner Directives `PO-DIR-2F-PRODUCT-DECISIONS-AND-FINALIZATION-01`, `PO-DIR-2F-FINAL-DESIGN-RECONCILIATION-01`, and `PO-DIR-2F-QUANTITY-AND-BILLING-FINAL-CORRECTION-01`:

#### 1. Absolute Financial Boundary:
- Kitchen waste tracking (`kitchen_waste_records`) is strictly an operational shrinkage record for ingredient and culinary accountability.
- A kitchen cancellation or waste event alone must NOT:
  1. Issue a financial refund.
  2. Create a payment reversal.
  3. Modify a settled bill (`bill_already_closed` 409).
  4. Silently alter historical payment amounts ($N$).
- Kitchen roles (`Kitchen`) are strictly prohibited from modifying financial ledgers, bills, or payment records.

#### 2. Exact End-to-End Interaction Lifecycle (Q-091 Option B):
The interaction between kitchen fulfillment and customer billing is strictly partitioned across six sequential phases:
1. **Kitchen Cancellation:** Kitchen staff cancel unserved item quantities in `kitchen_ticket_items` ($Q_{\text{cancelled}}$ updated, $Q_{\text{awaiting}}$ decremented). The operation is purely operational.
2. **Waste Recording:** If cancelled during preparation or ready state, physical food loss is logged to `kitchen_waste_records` capturing item, quantity, stage, reason, and actor. Decoupled from customer ledger.
3. **Original Bill Total Preserved:** `bills.subtotal_paise` and payable total $T$ remain at the original ordered amount. The unserved line remains itemized on the bill.
4. **Authorized Staff Bill Adjustment:** For open dine-in tables, an authorized Cashier or Shift Supervisor reviews unserved items and applies an approved bill adjustment before settlement. Existing discount thresholds, supervisor permission requirements (`pos.bill.discount_discretionary`, `pos.bill.discount_exceptional`), and manager approval frameworks (SP-18, Q-083) remain strictly authoritative and are NOT broadened.
5. **Settlement ($N = T$):** The bill is presented with the adjustment applied. Once net valid payments satisfy $N = T$ and all orders are terminal (`Completed` or `Cancelled`), the bill settles. Without an explicit adjustment, the original bill total remains payable.
6. **Post-Settlement Refunds / Reversals:** If an order/bill was already settled, bill adjustment is blocked (`bill_already_closed` 409). Staff must use authorized refund/reversal workflows (Phase 2E.4A-2 Route 2 refund or reversal).

#### 3. Domain Inspection & Preferred Schema Extension for `bill_adjustments`:
- Inspection of `packages/db/src/schema/financial.ts` confirms that `bill_adjustments` does not store `order_line_id` or `unserved_quantity`.
- **Evaluation of Typed Columns vs Free-Text:** While free-text metadata in `reason` (`UNSERVED_LINE:<id>:QTY:<n>`) requires zero schema changes, the Product Owner explicitly prefers **typed, auditable references** over free-text metadata where the existing architecture permits.
- **Preferred Extension in Migration 0024:**
  ```sql
  ALTER TABLE "bill_adjustments"
      ADD COLUMN "target_order_line_id" UUID REFERENCES "order_lines"("id") ON DELETE SET NULL,
      ADD COLUMN "unserved_quantity" INTEGER CHECK ("unserved_quantity" > 0);
  ```
  This provides database-level foreign-key integrity for unserved line audit queries while maintaining 100% backwards compatibility with existing Phase 2E bill adjustments.
- **Decision Status:** Recorded as **PO Recommended Direction (Option B; Pending Implementation Sign-Off)**. This extension will not be implemented until explicit Product Owner authorization is granted in the Implementation Directive.

---

## 6. Domain Error Codes

The kitchen domain service strictly enforces HTTP error boundaries:

| Error Code | HTTP Status | Trigger Condition |
| :--- | :---: | :--- |
| `station_not_found` | 404 | Target kitchen station does not exist or belongs to another tenant/outlet. |
| `ticket_not_found` | 404 | Target kitchen ticket does not exist or does not match outlet scope. |
| `unroutable_kitchen_item` | 422 | Menu item lacks explicit or category routing, and outlet has no primary station. |
| `invalid_ticket_transition` | 409 | Attempting an illegal transition (e.g. `New` $\rightarrow$ `HandedOver` without `Ready`). |
| `ticket_already_terminal` | 409 | Attempting to bump or mutate a `HandedOver` or `Cancelled` ticket. |
| `ticket_recall_forbidden` | 409 | Attempting to recall a ticket that has already been `HandedOver`. |
| `item_already_handed_over` | 409 | Attempting kitchen cancellation on an item already marked `HandedOver`. |
| `waste_reason_required` | 400 | Missing `waste_reason_code` when cancelling a ticket in `Preparing` or `Ready`. |
| `invalid_operator_pin` | 401 | Incorrect PIN supplied for fast operator authentication. |
| `operator_locked_out` | 429 | Operator account locked after 5 consecutive failed PIN attempts (15-min cooldown). |
| `device_token_revoked` | 401 | KDS display device token has been revoked by management. |
| `insufficient_kds_role` | 403 | Staff member lacks required KDS permission for the requested action. |

