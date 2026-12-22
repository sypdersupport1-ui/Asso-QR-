# Phase 2F — Kitchen Display System (KDS) & Fulfillment: Product Decision Brief

**Document ID:** `PHASE-2F-DECISION-BRIEF`  
**Directive Authority:** `PO-DIR-2F-QUANTITY-AND-BILLING-FINAL-CORRECTION-01` (Baseline: `PO-DIR-2F-FINAL-DESIGN-RECONCILIATION-01`, `PO-DIR-2F-PRODUCT-DECISIONS-AND-FINALIZATION-01`, `PO-DIR-2F-DISCOVERY-ARCHITECTURE-CORRECTION-01`, `PO-SPRINT-2F-DISCOVERY-01`)  
**Project:** ASSO QR Order  
**Phase:** 2F — Kitchen Display System (KDS), Station Routing & Fulfillment  
**Authority:** Product Owner  
**Date:** 10 November 2026  
**Status:** **PRODUCT OWNER RECONCILED — FINALIZED ARCHITECTURE (Implementation Gated)**  
**Implementation Authorization:** NOT YET GRANTED (Zero physical code, DDL, or database schema modifications)  

---

## 1. Executive Summary & Purpose

Phase 2F represents the final functional milestone of the Phase 2 Restaurant Operating Journey as established in [PRD v1 Draft §13](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/reference/ASSO_QR_Order_PRD_v1_Draft.md#L636) and [Project Blueprint v0.2 §10](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/reference/ASSO_QR_Order_Project_Blueprint_v0.2.md#L201).

With Phase 2E completely closed and frozen (`PHASE-2E.5-CLOSURE-RECORD`), customer orders can be placed, priced, accepted, paid, held, refunded, and reconciled. Under Product Owner Directives `PO-DIR-2F-PRODUCT-DECISIONS-AND-FINALIZATION-01` and `PO-DIR-2F-FINAL-DESIGN-RECONCILIATION-01`, all four SP-20 product choices have been **FORMALLY APPROVED**:
- **SP-20.1 (Station Routing):** Option A (Hierarchical Routing) **APPROVED**.
- **SP-20.2 (Handover Authority):** Option C (Configurable Hybrid, `EXPEDITER_CONTROLLED` default) **APPROVED**.
- **SP-20.3 (Kitchen Cancellation & Waste):** Six-Stage Waste Matrix with Item-Level and Quantity-Level Cancellation **APPROVED**.
- **SP-20.4 (Display Device Authentication):** Option C (Station-Bound Device Pairing + Individual Operator PIN) **APPROVED**.

This document captures the finalized product decisions, establishes the quantity conservation lifecycle, defines strict financial separation boundaries, specifies the PO recommended direction for Q-091 open bill adjustments, and sets the foundation for transactional station event streaming.

---

## 2. SP-20 Choice 20.1 — Hierarchical Station Routing

### 2.1 The Business Problem
In commercial food service, food and beverage items are prepared across physical stations with distinct equipment, environments, and staff skills:
- A grill cook cannot prepare espresso; a bartender cannot fry chicken; a pastry chef operates in a temperature-controlled pantry.
- Furthermore, small venues (cafés, food trucks) operate a single shared kitchen screen, whereas full-service restaurants operate multiple concurrent preparation lines plus a central expediter/pass station.
- If an order containing a burger, a cocktail, and an ice cream is routed to a single screen, kitchen teams must yell across the floor or print paper slips. Conversely, if station routing is overly rigid, adding a new seasonal special requires tedious multi-table configuration.

### 2.2 Available Alternatives

```
                     ┌────────────────────────────────────────┐
                     │ Order Released (QR / POS / Pay-First)  │
                     └───────────────────┬────────────────────┘
                                         │
                 ┌───────────────────────┴───────────────────────┐
                 │                                               │
                 ▼                                               ▼
   [Option A: Hierarchical Routing]                  [Option B: Flat Screen]
   1. Menu Item Override                             Route All Lines to Single
   2. Category Fallback                              Undifferentiated Screen
   3. Outlet Primary Station Default                               │
                 │                                                 │
       ┌─────────┴─────────┐                                       │
       ▼                   ▼                                       ▼
┌──────────────┐    ┌──────────────┐                       ┌──────────────┐
│ Station: Bar │    │Station: Grill│                       │ All Stations │
│ (1 Cocktail) │    │  (1 Burger)  │                       │(All Products)│
└──────────────┘    └──────────────┘                       └──────────────┘
```

#### Option A: Item-to-Station Routing with Category & Mandatory Primary Fallback (Recommended)
- **Precedence Hierarchy:**
  1. **Item Override:** Explicit mapping in `menu_item_station_routes` for `(outlet_id, menu_item_id)`.
  2. **Category Fallback:** If item mapping is absent, inherit from `menu_category_station_routes` for `(outlet_id, category_id)`.
  3. **Outlet Primary Station Default:** If category mapping is absent, route to `outlets.primary_kitchen_station_id`.
- **Mandatory Primary Station:** Every active outlet must configure an active primary kitchen station (`outlets.primary_kitchen_station_id`). If an outlet enables kitchen operations without an active primary station, or if an item cannot be resolved, order release fails closed with HTTP 422 `unroutable_kitchen_item`.
- **Modifier & Add-on Routing:** Modifiers and customized instructions inherit their parent menu item's assigned station by default. Independent modifier routing is excluded from V1 scope.
- **Multi-Station Ticket Generation:** Order lines are grouped by resolved `station_id`. Exactly one `kitchen_tickets` record is generated per distinct station involved in the order.
- **Historical Immutability:** Ticket station assignment is captured immutably at the moment of order release. Subsequent menu routing edits in the administration portal never retroactively alter active or historical kitchen tickets.

#### Option B: Flat Kitchen Screen (Single Preparation Queue)
- **Mechanism:** All released orders appear on a single, undifferentiated kitchen screen.
- **Ticket Generation:** Exactly one ticket is created per order containing all line items.
- **Operational Reality:** Individual line cooks must visually scan the entire ticket to spot items relevant to their station.

### 2.3 Evaluation Matrix

| Evaluation Criteria | Option A: Hierarchical Station Routing (Recommended) | Option B: Flat Kitchen Screen |
| :--- | :--- | :--- |
| **Operational Scalability** | **High:** Supports 1 to 20+ stations (Bar, Grill, Fryer, Expediter). | **Low:** Breaks down when an outlet has more than 1 cook. |
| **Small-Venue Support** | **Full:** Small venues configure 1 station (`MAIN`); all items route there automatically via Primary Fallback. | **Full:** Natively designed for single-screen venues. |
| **Cross-Contamination & Focus** | **High:** Bar sees drinks only; kitchen sees food only. | **Poor:** High cognitive load; line cooks miss items. |
| **Configuration Burden** | **Minimal:** Category-level defaults minimize setup; item overrides only for exceptions. | **None:** Zero station configuration required. |
| **Architectural Longevity** | **Future-proof:** Directly aligns with PRD §8.3 (`KDS-001`) and Blueprint §8. | Requires complete architectural rewrite when venue expands. |

### 2.4 Product Owner Decision: Option A (Hierarchical Routing) — APPROVED
**Option A is formally APPROVED.** Under `PO-DIR-2F-PRODUCT-DECISIONS-AND-FINALIZATION-01`:
- The outlet must configure a valid primary kitchen station (`outlets.primary_kitchen_station_id`).
- An item without a resolvable station causes order release to fail closed with HTTP 422 `unroutable_kitchen_item`.
- Modifiers and add-ons inherit their parent menu item's station.
- Each station receives its own preparation ticket.
- Routing is immutably snapshotted at release; later routing edits never alter existing tickets.

---

## 3. SP-20 Choice 20.2 — Handover Authority Model

### 3.1 The Business Problem
In commercial kitchens, preparation and service are distinct milestones:
- A cook finishes grilling a steak and places it on the stainless counter (`Ready`).
- However, if the runner serves the steak immediately while the accompanying pasta is still 5 minutes away, the guest receives a disjointed meal.
- In larger venues, an **Expediter** (or Head Chef on the pass) coordinates multiple station plates, inspects presentation, and hands the complete order to the server or customer (`HandedOver`).
- In smaller venues, there is no expediter; the cook hands the basket directly to the customer or server.

### 3.2 Available Alternatives

#### Option A: Dedicated Expediter / Runner Controlled Handover
- Station cooks can only transition tickets from `New` $\rightarrow$ `Preparing` $\rightarrow$ `Ready`.
- Station cooks **cannot** mark items `HandedOver`.
- Only an authorized `Expediter`, `Server`, or `Manager` viewing the consolidated order on an Expediter Screen can execute `HandedOver`.
- Order transitions to `Completed` only when all stations are `Ready` and handed over.

#### Option B: Station Cook Controlled Handover
- Station cooks prepare and mark items `Ready`.
- Station cooks can also bump items directly to `HandedOver`.
- When all station tickets reach `HandedOver`, the order transitions to `Completed`.
- No expediter screen is required.

#### Option C: Configurable Hybrid (`EXPEDITER_CONTROLLED` Default — APPROVED)
- The platform supports both operating models through an explicit outlet setting:
  `outlets.kds_handover_mode`: `'EXPEDITER_CONTROLLED'` (Default) | `'STATION_DIRECT'`
- **Role Permission Matrix:**
  - `kds.station.bump` (`New` $\rightarrow$ `Preparing` $\rightarrow$ `Ready`): Granted to `Kitchen`, `Server`, `Manager`.
  - `kds.handover.execute` (`Ready` $\rightarrow$ `HandedOver`):
    - Under `'EXPEDITER_CONTROLLED'` (Default): Restricted to `Server`, `Expediter`, `ShiftSupervisor`, `RestaurantManager`, `BusinessOwner`. Cooks cannot execute handover.
    - Under `'STATION_DIRECT'`: Granted to `Kitchen` cooks as well as front-of-house staff.

### 3.3 Handling Partially Ready Orders, Commercial Quantities & Physical Production

Per Product Owner Directive `PO-DIR-2F-QUANTITY-AND-BILLING-FINAL-CORRECTION-01`, commercial order quantities and physical kitchen production are decoupled into two distinct, non-conflicting models:

#### 1. Commercial Quantity Conservation Model
For every fulfillable commercial order line on an order, physical fulfillment strictly obeys:
$$Q_{\text{ordered}} = Q_{\text{handed\_over}} + Q_{\text{cancelled}} + Q_{\text{awaiting\_fulfillment}}$$
- All quantities are non-negative integers ($Q \ge 0$).
- `Q_ordered`: Original commercial units ordered by the customer (immutable).
- `Q_handed_over`: Commercial units successfully delivered to the customer or server.
- `Q_cancelled`: Commercial units cancelled by customer/staff. Cancellation stage (`PRE_PREP`, `IN_PREP`, `READY`) and reason code are preserved as attributes of the cancellation record.
- `Q_awaiting_fulfillment`: Commercial units remaining to be prepared and served.

#### 2. Independent Physical Preparation & Kitchen Waste Model
Physical kitchen activity occurs in the real world and is tracked independently from commercial units:
- **Multiple Preparation Attempts:** One ordered commercial unit may undergo multiple physical preparation attempts.
- **Physical Waste Logging:** If an attempt fails (e.g. patty dropped, steak overcooked, sauce split), an operational waste entry is logged to `kitchen_waste_records`.
- **Culinary Re-cook / Replacement:** The station cook re-fires a replacement attempt to fulfill the awaiting commercial unit.
- **Waste May Exceed Ordered:** Cumulative physical waste ($Q_{\text{wasted}}$) across attempts may lawfully exceed the commercial ordered quantity ($Q_{\text{ordered}}$) without violating commercial conservation.
- **Mandatory Provenance:** Every waste event retains: `order_id`, `order_line_id`, `ticket_id`, `ticket_item_id`, `waste_stage` (`IN_PREPARATION` | `READY`), `wasted_quantity`, `waste_reason_code`, `reported_by_staff_id`, `created_at`.
- **Zero Duplicate Billing:** Physical re-cook attempts and food waste never alter commercial line quantities and cannot cause the customer to be billed for duplicate units.

#### 3. Mathematical Demonstration: One-Burger, One-Wasted-Patty, One-Replacement Scenario
Consider a customer ordering exactly 1 Smash Burger ($Q_{\text{ordered}} = 1$ at ₹250):
1. **Initial Order Release:**
   - Commercial: $Q_{\text{ordered}} = 1, Q_{\text{awaiting}} = 1, Q_{\text{handed\_over}} = 0, Q_{\text{cancelled}} = 0$. ($1 = 0 + 0 + 1$).
   - Physical: Attempt 1 begins on the grill.
2. **Attempt 1 Fails (Patty Dropped on Floor):**
   - The line cook drops the patty on the floor while flipping.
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

#### 4. Authoritative Derived Terminal Order States
Under Rank 4 order lock, `orders.status` is evaluated strictly from aggregate commercial quantities:
$$\mathbf{orders.status} = \begin{cases}
\mathbf{Completed} & \text{if } \sum Q_{\text{handed\_over}} > 0 \;\land\; \sum Q_{\text{awaiting\_fulfillment}} = 0 \\
\mathbf{Cancelled} & \text{if } \sum Q_{\text{handed\_over}} = 0 \;\land\; \sum Q_{\text{awaiting\_fulfillment}} = 0 \;\land\; \sum Q_{\text{cancelled}} = \sum Q_{\text{ordered}} \\
\mathbf{Released} & \text{if } \sum Q_{\text{awaiting\_fulfillment}} > 0
\end{cases}$$

- **All-Waste Orders Invariant:** If all items in an order are cancelled due to physical kitchen waste / spoilage without any portion being served ($\sum Q_{\text{handed\_over}} = 0$ and $\sum Q_{\text{cancelled}} = \sum Q_{\text{ordered}}$), the order derives **`Cancelled`**, NEVER `Completed`.
- **Modifier & Add-on Double-Counting Guard:** Modifiers and customized options inherit parent line routing and must **never double-count** parent commercial quantities unless separately configured as independent commercial order lines.
- **Partial Handover Permitted:** The expediter or runner may dispatch ready items early (e.g. drinks) while others remain in prep. Order status remains `Released` until all awaiting units reach 0.

### 3.4 Product Owner Decision: Option C (Configurable Hybrid) — APPROVED
**Option C is formally APPROVED with `EXPEDITER_CONTROLLED` as the default.** Enforces plate synchronization in full-service venues while allowing quick-service counters to operate in `STATION_DIRECT` mode.

---

## 4. SP-20 Choice 20.3 — Kitchen Cancellation and Waste Policy (Q-031)

### 4.1 The Business Problem
When a customer or staff member requests to cancel an order after it has been released to the kitchen, a critical physical and financial conflict arises:
- If the cook has not yet started chopping or cooking, the order can be cancelled with zero loss.
- If the steak is already sizzling on the grill or the drink has already been poured, cancelling the order destroys real inventory and labor cost.
- If the food has already been handed to the guest, cancelling it in the kitchen is an impossibility; it represents a post-fulfillment dispute or walkout.

### 4.2 Six-Stage Lifecycle & Waste Matrix (Q-031) — APPROVED

| Stage | Preparation State | Kitchen Action & Screen Behavior | Operational Waste Policy | Financial & Billing Effect |
| :---: | :--- | :--- | :--- | :--- |
| **1** | **Order Awaiting Acceptance / Payment** (Pre-Release) | No kitchen tickets exist. | Zero waste. | Direct cancellation under Phase 2D.1 / 2E.4B. Full refund or release hold. |
| **2** | **Ticket Released, Unacknowledged** (`New`) | Ticket cancelled immediately; removed from active cook queue. | **No Waste:** `waste_status = 'NOT_STARTED'`. | Operational cancellation. Unserved line billing governed by Q-091 Option B. |
| **3** | **Cook Acknowledged** (`Acknowledged`) | Flash visual alert on KDS: *"DO NOT COOK - ORDER CANCELLED"*. | **No Waste:** Cook confirms prep was not started (`NOT_STARTED`). | Operational cancellation. Unserved line billing governed by Q-091 Option B. |
| **4** | **Preparation in Progress** (`Preparing`) | Flash urgent visual alert on KDS: *"STOP PREPARATION - ORDER CANCELLED"*. | **Mandatory Waste Record:** Cook/Supervisor records wasted quantity, waste reason code, and staff attribution. | Operational shrinkage logged to `kitchen_waste_records`. No direct ledger mutation. |
| **5** | **Item Ready on Pass** (`Ready`) | Alert Expediter: *"DO NOT SERVE - CANCELLED"*. Item removed from pass. | **Mandatory Waste Record:** 100% item wasted (spoilage/staff meal). | Operational shrinkage logged to `kitchen_waste_records`. No direct ledger mutation. |
| **6** | **Already Handed Over** (`HandedOver`) | **Kitchen Cancellation Strictly Rejected (HTTP 409).** | Kitchen cannot cancel consumed food. | Requires authorized financial dispute/refund (Phase 2E.4A-2 Route 2 or walkout write-off). |

### 4.3 Item- and Quantity-Level Cancellation Granularity
- **Partial Quantity Cancellation:** If a ticket item has `ordered_quantity = 4` and customer cancels 2, the unfulfilled quantity is updated, and an operational waste record is logged for the 2 cancelled units with stage attribution.
- **Single Item Cancellation in Multi-Item Ticket:** If an order has a burger and fries on the same Grill ticket, cancelling the burger leaves the fries active. The ticket remains `Preparing`; only the burger item line becomes `Cancelled`.
- **Minimum Mandatory Waste Evidence:** Every waste entry captures:
  `order_id`, `order_line_id`, `ticket_id`, `ticket_item_id`, `wasted_quantity`, `waste_stage` (`PREPARING` | `READY`), `waste_reason_code`, `reported_by_staff_id`, `created_at`, and optional `approved_by_staff_id`.

### 4.4 Financial Separation & Q-091 Open Bill Adjustment Policy

Per Product Owner Directives `PO-DIR-2F-PRODUCT-DECISIONS-AND-FINALIZATION-01`, `PO-DIR-2F-FINAL-DESIGN-RECONCILIATION-01`, and `PO-DIR-2F-QUANTITY-AND-BILLING-FINAL-CORRECTION-01`:

#### 1. Strict Financial Decoupling:
- Kitchen waste tracking (`kitchen_waste_records`) is strictly an operational shrinkage tool for culinary stock accountability.
- Kitchen cancellations and waste entries **never directly execute refunds, create payment reversals, modify settled bills (`bill_already_closed` 409), or alter historical payment amounts ($N$)**.
- Kitchen roles (`Kitchen`) are strictly prohibited from modifying financial ledgers, bills, or payment records.

#### 2. Exact Interaction Lifecycle under Q-091 Option B (Explicit Staff Bill Adjustment):
The exact end-to-end lifecycle between kitchen operations and financial billing is formally defined across six (6) distinct steps:
1. **Kitchen Cancellation:** When an item is cancelled in the kitchen, the domain engine updates `kitchen_ticket_items` ($Q_{\text{cancelled}}$ incremented, $Q_{\text{awaiting}}$ decremented). The cancellation is strictly operational.
2. **Waste Recording:** If cancelled during preparation or when ready, a physical shrinkage record is inserted into `kitchen_waste_records` capturing item, quantity, stage, reason, and actor. This record is decoupled from customer money.
3. **Original Bill Total Preserved:** The bill subtotal `bills.subtotal_paise` and payable total $T$ remain completely untouched. The unserved item remains itemized on the bill with its original commercial amount.
4. **Authorized Staff Bill Adjustment:** For open dine-in tables, an authorized Cashier or Shift Supervisor reviews unserved lines and explicitly applies an approved bill adjustment (`applyDiscretionaryAdjustment`). Existing discount thresholds, supervisor permission requirements (`pos.bill.discount_discretionary`, `pos.bill.discount_exceptional`), and manager-approval rules remain authoritative and are NOT broadened.
5. **Settlement ($N = T$):** The bill is presented with the adjustment applied ($T = \text{subtotal} - \text{adjustments} + \text{taxes} \pm \text{round-off}$). Once net valid payments satisfy $N = T$ and all orders are in terminal states (`Completed` or `Cancelled`), the bill settles cleanly. Without an explicit adjustment, the original bill total remains payable.
6. **Post-Settlement Refunds / Reversals:** If a bill was already closed/settled (e.g. pay-first or settled dine-in), bill adjustment is rejected (`bill_already_closed` 409). Corrections must use existing authorized refund or reversal workflows (Route 2 payment refunds or Route 1 replacement reversals under Phase 2E.4A-2).

#### 3. Codebase Inspection & Preferred Schema Extension for `bill_adjustments`:
Inspection of `packages/db/src/schema/financial.ts` confirms that `bill_adjustments` operates at the bill aggregate level (`amount_paise`, `adjustment_type`, `reason`, `authorized_by_staff_id`, `approval_request_id`) without line-level fields.

To link bill adjustments to unserved kitchen lines with full auditability:
- **Evaluation of Typed Columns vs Free-Text:** While free-text metadata in `reason` (`UNSERVED_LINE:<id>:QTY:<n>`) requires zero schema changes, the Product Owner explicitly prefers **typed, auditable references** over free-text metadata where the existing architecture permits.
- **Preferred Extension in Migration 0024:**
  ```sql
  ALTER TABLE "bill_adjustments"
      ADD COLUMN "target_order_line_id" UUID REFERENCES "order_lines"("id") ON DELETE SET NULL,
      ADD COLUMN "unserved_quantity" INTEGER CHECK ("unserved_quantity" > 0);
  ```
  This provides database-level foreign-key integrity for unserved line audit queries while maintaining 100% backwards compatibility with existing Phase 2E bill adjustments.
- **Decision Status:** Recorded as **PO Recommended Direction (Option B; Pending Implementation Sign-Off)**. This extension will not be implemented until explicit Product Owner authorization is granted in the Implementation Directive.

### 4.5 Product Owner Decision: Six-Stage Waste Matrix — APPROVED
**The Six-Stage Kitchen Cancellation and Waste Policy with Item- and Quantity-Level Cancellation is formally APPROVED.**

---

## 5. SP-20 Choice 20.4 — KDS Display Device Authentication

### 5.1 The Business Problem
Kitchen environments impose unique ergonomic constraints:
- Tablets are mounted near heat, steam, and food grease.
- Staff wear gloves or have wet hands; forcing line cooks to enter complex email/passwords every 15 minutes causes severe order backlogs.
- Conversely, leaving tablets completely unauthenticated allows anyone to bump tickets, view customer names, or tamper with station status.

### 5.2 Existing Schema Inspection & Architecture Analysis
- **Finding:** Inspection of `packages/db/src/schema/staff.ts` across migrations 0000–0023 confirms that **no PIN column exists** on `staff_users`.
- **Security Requirement:** A 4-digit PIN cannot act as an unrestricted standalone login. It must operate within a bounded two-tier device authentication model.

### 5.3 Architecture: Option C (Station-Bound Device Pairing + Individual Operator PIN)
1. **Tier 1 (Device Enrollment & Pairing):**
   - An authorized Restaurant Manager enrolls the physical tablet once via an enrollment QR code.
   - Fastify generates a 256-bit cryptographically secure device token and stores `sha256(token)` in `kds_device_tokens`.
   - Token is scoped strictly to `(tenant_id, outlet_id, station_id)`.
   - **Instant Revocation:** If a tablet is stolen or damaged, the manager revokes it immediately (`revoked_at = now()`), instantly terminating display access.
2. **Tier 2 (Operator Identity & Fast PIN):**
   - Implemented via a dedicated forward-only table `staff_operator_credentials` in Migration 0024.
   - Stores `pin_hash` hashed using Argon2id with per-user salt.
   - **Rate Limiting & Lockout:** 5 consecutive failed PIN attempts trigger a 15-minute temporary lockout (`locked_until = now() + INTERVAL '15 minutes'`).
   - **Reset Flow:** Reset requires Manager authorization (`pos.staff.manage`) or self-service password session.
   - **Audit Attribution:** Every ticket mutation captures the authenticated `last_actor_staff_id`.
   - **Device Bound:** A PIN is only valid when submitted from an authorized, paired KDS device.

### 5.4 Product Owner Decision: Option C — APPROVED
**Option C is formally APPROVED.** Delivers physical kitchen usability while preserving 100% staff auditability, brute-force protection, and instantaneous device revocation.

---

## 6. Summary of Approved Product Owner Decisions & Open Questions

| Decision Reference | Approved Option | Operational Summary | Status |
| :--- | :--- | :--- | :---: |
| **SP-20 Choice 20.1** | **Option A (Hierarchical Routing)** | Item-to-station mapping with Category fallback and mandatory Outlet Primary default. Multi-station tickets generated atomically. | **APPROVED** |
| **SP-20 Choice 20.2** | **Option C (`EXPEDITER_CONTROLLED` Default)** | Outlet setting selects `EXPEDITER_CONTROLLED` (default) vs `STATION_DIRECT`. Commercial quantity conservation: $Q_{\text{ordered}} = Q_{\text{handed\_over}} + Q_{\text{cancelled}} + Q_{\text{awaiting}}$. Independent physical waste in `kitchen_waste_records`. Order derives `Completed` when $\sum Q_{\text{handed\_over}} > 0 \land \sum Q_{\text{awaiting}} = 0$. All-waste orders derive `Cancelled`. | **APPROVED** |
| **SP-20 Choice 20.3** | **Six-Stage Waste Matrix (Q-031)** | Stages 1–3 cancel without waste; Stages 4–5 cancel with mandatory `kitchen_waste_records`; Stage 6 rejects kitchen cancellation (409). Quantity-level granularity. Multiple physical attempts & re-cook supported. | **APPROVED** |
| **SP-20 Choice 20.4** | **Option C (Device Pairing + Fast PIN)** | Station-scoped device token for screen display + 4-digit operator PIN for individual staff attribution. Argon2id, 5-attempt/15m lockout. | **APPROVED** |
| **Q-091** | **Option B (Explicit Staff Bill Adjustment)** | Kitchen cancellation does not reduce bill total $T$. Original bill preserved. Preferred typed columns `target_order_line_id` and `unserved_quantity` in `bill_adjustments`. Authorized cashier/supervisor explicitly applies approved adjustment before settlement. | **PO Recommended Direction (Pending Implementation Sign-Off)** |

---

## 7. Next Actions

All four core SP-20 product decisions have been formally approved, commercial fulfillment and physical waste models have been decoupled, and the recommended direction for Q-091 (Option B) with preferred typed columns has been established under `PO-DIR-2F-QUANTITY-AND-BILLING-FINAL-CORRECTION-01`.

**Current Phase Status:** **READY FOR PHASE 2F IMPLEMENTATION AUTHORIZATION** (pending Product Owner formal implementation directive). Zero physical code or DDL mutations permitted.
