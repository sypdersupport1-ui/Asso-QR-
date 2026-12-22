# ASSO QR Order — Phase 2E.4 Product Owner Decision Sprint

**Document ID:** PO-SPRINT-2E.4-DISCOVERY  
**Version:** 1.1  
**Date:** 08 November 2026  
**Status:** FOUR DECISIONS APPROVED — ONE DECISION PENDING (Q-089)  
**Authority:** Product Owner Decision Directive `PO-DEC-2E.4-APPROVAL-01`; Sprint Directive `PO-SPRINT-2E.4`; Engineering Execution Principles (§1–§10); DR v0.7 §5–§7; ARCH-REV-2E-20261104; ARCH-REV-2E-SUPP-20261104; QA-AUDIT-2E.3-POST-IMPLEMENTATION  
**Implementation Gate:** **LOCKED — Governance, Architecture Clarification & Readiness Assessment Only (Zero Code/DDL Mutations Authorized)**

---

## 1. Executive Scope Summary & Phased Reconciliation

### 1.1 Context & Background
Following the completion and verification of Phase 2E.1 (Core Financial Ledgers, Migration `0014`), Phase 2E.2 (Payment Intake, Formulas, & Reference Registry, Migration `0015`), and Phase 2E.3 (Bill Adjustments, Exact Settlement, Walkout Write-Off, & Turnover), Phase 2E.4 represents the final milestone of the Phase 2E billing and payments subsystem.

Under Directive `PO-DEC-2E.4-APPROVAL-01`, the Product Owner formally reviewed the decision packets formulated in this sprint and issued **four (4) formal approvals** while keeping **one (1) decision (Q-089) explicitly open** for System Architect investigation:
1. **Q-020 (Option 20A):** **APPROVED** — Strict Automated Payment Hold (3m initial, 3m extension on processing confirmation, 10m cumulative cap beyond expiry, database time authoritative).
2. **Q-021 (Option 21A):** **APPROVED** — Manager Resolution for Partial Payments (`needs_manager_resolution = TRUE`, auto-expiry suspended, POS Manager Inbox routing, zero kitchen release without exact $N = T$).
3. **Q-024 (Option 24A):** **APPROVED** — Controlled 10-Minute Cashier Self-Void for unrefunded/unclosed bills; SP-18 manager authorization required thereafter.
4. **Q-090 (Option 90A):** **APPROVED WITH MANDATORY $N = T$ CORRECTION** — Table session opens atomically on confirmed payment; release transition strictly requires exact equality $N = T$ ($N < T$ remains unreleased; $N > T$ rejects release with unresolved credit error).
5. **Q-089 (Replacement Order Billing):** **NOT APPROVED — GATED & OPEN** — Product Owner directed the System Architect to investigate representing replacement orders as a **payment allocation** rather than a bill adjustment.

### 1.2 Phased Execution Architecture
To maintain implementation velocity without compromising architectural rigor or violating the Q-089 blocker, Phase 2E.4 is partitioned into three decoupled execution scopes:

```mermaid
flowchart TD
    subgraph S1A["Slice 2E.4A-1: Core Financial Corrections & Lock Refactoring (READY)"]
        WSA1["voidPaymentOperation (Option 24A & 4A)<br/>• recordRefundOperation (Option 4A & 3B)<br/>• Refactor acceptStaffOrderAtomic (Canonical 5-Tier Hierarchy)<br/>• Zero DDL Required (Schemas 0014/0015 Ready)"]
    end

    subgraph S1B["Slice 2E.4A-2: External Receipt Path B Resolution (GATED)"]
        WSA2["resolveExternalReceiptOperation (Path B Replacement Orders)<br/>• Gated on Product Owner Q-089 Policy Selection<br/>• Payment Allocation vs Bill Adjustment"]
    end

    subgraph S2["Slice 2E.4B: Pay-First QR Lifecycle & Recovery (READY FOR DIRECTIVE)"]
        WSB["Workstream B: Pay-First QR Ordering<br/>• AwaitingPayment Gate (Q-090: N = T)<br/>• Payment Hold Timers (Q-020: Option 20A)<br/>• Partial Payment Resolution (Q-021: Option 21A)<br/>• Forward-Only DDL: Migration 0016"]
        WSD["Workstream D: Operational Expiry & Recovery<br/>• Provider Callback Ingestion<br/>• Late Capture to external_money_receipts"]
    end

    S1A -->|Foundation Certified| S2
    S1A -.->|Unblocks after Q-089 Resolved| S1B
```

---

## 2. Consolidated Phase 2E.4 Workstreams

### 2.1 Workstream A: Financial Corrections & External Money Resolutions
- **`voidPaymentOperation` (APPROVED under Option 24A & Option 4A):**
  - Allows the original cashier who recorded the payment to void it within **10 minutes** of recording, provided the payment is unrefunded and the bill is not closed.
  - Voids after 10 minutes or after bill settlement strictly require an approved SP-18 `approval_request_id` (`action_type = 'pos.payment.void'`).
  - Enforces Option 4A: A payment with any associated refund records cannot be voided (`fn_prevent_void_if_refunded` trigger check; returns HTTP 409 `payment_has_refunds`).
  - Automatically synchronizes with `payment_reference_registry` (transitions reference status from `Active` to `VoidedReleased`).
  - Emits immutable `payment_void_events` record with mandatory staff attribution and reason code.
- **`recordRefundOperation` (APPROVED under Option 4A & Option 3B):**
  - Implements partial and full refunds against a settled or active payment.
  - Enforces Option 4A: A voided payment cannot receive a refund (`fn_prevent_refund_if_voided` trigger check; returns HTTP 409 `payment_is_voided`).
  - Validates that total refunds for a payment do not exceed the original payment amount:
    $$\sum \text{refunds}_{\text{payment}} \le \text{payment.amount\_paise}$$
  - Inserts immutable `refund_records` entry.
- **`resolveExternalReceiptOperation`:**
  - **Path A (Refunds — APPROVED):** Multiple partial refunds permitted against unallocated `external_money_receipts` up to `receipt.amount_paise` (Option 3B). Once first refund is issued, Path B is permanently blocked.
  - **Path B (Replacement Orders — GATED on Q-089):** Single replacement order funded by unallocated receipt. Architectural model for bill allocation is under active review (see Section 6.2).

### 2.2 Workstream B: Payment-First QR Ordering
- **Customer Intake & Payment Gate (APPROVED under Q-090 Option 90A):**
  - Customer scans pay-first QR context (`service_contexts.pricing_model = 'PayFirst'`).
  - Order is placed with initial status `AwaitingPayment`, `table_session_id = NULL`, and `bill_id = NULL`.
  - Abandoned payment attempts consume zero table sessions.
  - **Critical Financial Release Condition:**
    $$\mathbf{N = T}$$
    - If $N < T$: Order remains unreleased.
    - If $N > T$: Release is rejected with HTTP 409 `credit_due_unresolved`.
    - Only exact equality $N = T$ permits creating/binding table session and bill, allocating sequential order number (#001), and transitioning order to `Released`.
- **Payment Holds (APPROVED under Q-020 Option 20A):**
  - Automated 3-minute initial hold upon payment intent generation.
  - Single 3-minute extension upon provider processing confirmation.
  - Hard cumulative cap of 10 minutes beyond original expiry.
- **Partial Payment Expiry (APPROVED under Q-021 Option 21A):**
  - When timer expires with $0 < N < T$, auto-expiry is suspended.
  - Order flagged `needs_manager_resolution = TRUE` and routed to POS Manager Inbox.
  - Zero release to kitchen without manager resolution and exact $N = T$.

### 2.3 Workstream C: Lock-Order Refactoring (`acceptStaffOrderAtomic`)
- **Current Defect:**
  In `services/api/src/domain/staff-order-service.ts`, `acceptStaffOrderAtomic` currently acquires a row lock on `orders` (Rank 4) at line 159 *prior* to acquiring locks on `table_sessions` (Rank 2) at line 259 and `bills` (Rank 3) at line 287.
  Concurrently, `settleBillOperation`, `recordPaymentOperation`, and `applyBillAdjustmentOperation` acquire locks strictly top-down (Rank 1 $\to$ Rank 2 $\to$ Rank 3 $\to$ Rank 4). Under high concurrency, this creates an active deadlock hazard (`SQLSTATE 40P01`).
- **Prescribed Refactoring:**
  1. Inspect target `orders` record without an exclusive row lock to extract `service_context_id`.
  2. Acquire locks strictly in canonical hierarchy:
     $$\mathbf{external\_money\_receipts\ (0)} \longrightarrow \mathbf{service\_contexts\ (1)} \longrightarrow \mathbf{table\_sessions\ (2)} \longrightarrow \mathbf{bills\ (3)} \longrightarrow \mathbf{orders\ [UUID\ ASC]\ (4)}$$
  3. Re-verify order's state and ownership under the acquired locks before executing state mutations.
  4. Deadlock risk is mathematically reduced to zero across all concurrent operational and financial workflows.

### 2.4 Workstream D: Operational Expiry & Recovery
- **Database-Authoritative Expiry:**
  - Evaluated strictly using PostgreSQL server time:
    $$\text{is\_expired} \iff \mathtt{clock\_timestamp()} \ge \max(\mathtt{expires\_at},\ \operatorname{COALESCE}(\mathtt{hold\_until},\ \mathtt{expires\_at}))$$
- **Delayed Provider Callbacks & Late Captures:**
  - Gateway webhooks arriving after an order has transitioned to `Expired` or `Cancelled` cannot attach to that order.
  - Arriving funds are safely routed to `external_money_receipts` with reason code `LatePaymentAfterExpiry`.
  - Staff are notified via the Exception / External Receipts inbox for Path A refund or Path B replacement.

---

## 3. Existing Approved Decisions Preserved

| Decision ID | Canonical Policy | Governing Rule |
|---|---|---|
| **Option 2A** | Strict CreditDue Balance Policy | Settlement requires exact balance $N = T$. If $N < T$, reject with 409 `outstanding_balance`. If $N > T$, reject with 409 `credit_due_unresolved`. Automatic tips, adjustments, or discretionary write-offs of excess credit are forbidden. Excess must be resolved via authorized refund or valid tender correction. |
| **Option 4A** | Strict Void-After-Refund Invariant | Bidirectional database trigger protection: Voided payments cannot receive refunds; refunded payments cannot be voided. Enforced by `fn_prevent_void_if_refunded` and `fn_prevent_refund_if_voided`. |
| **Option 5A** | Tax-Disabled Development Boundary | All monetary calculations use integer paise. `tax_paise = 0`. Tax calculations disabled. Statutory GST invoicing and credit notes remain gated on Chartered Accountant (CA) review (B-01, DEC-028-TAX, KG-01, KG-04). |
| **Scope B (Q-026)** | Normal Dine-In Handover Decoupled | Food handover and kitchen ticket progression are independent of table-session bill settlement. Station tickets reaching `HandedOver` derive order completion (`Released` $\to$ `Completed`). Table bill remains open for subsequent orders. |
| **Option A (DEC-059)** | System Round-Off Convention | Nearest rupee, half-up rounding (1–49 paise rounds down; 50–99 paise rounds up). Represented as an immutable `bill_adjustments` record (`SystemRoundOff`) with null authorizer and null reason, created before tender intake. |
| **Option A (Q-083)** | Discretionary Discount Threshold | Absolute monetary threshold evaluated in integer paise against `approval_policies.threshold_amount_paise`. Fails closed if required approval request is missing. |
| **SP-03 / SP-11** | Two-Phase Turnover Separation | Bill settlement closes financial obligations; table turnover closes physical occupancy and increments QR generation. They are decoupled operations. |
| **DR v0.7 §6** | Canonical Lock Hierarchy | $\mathbf{external\_money\_receipts} \to \mathbf{service\_contexts} \to \mathbf{table\_sessions} \to \mathbf{bills} \to \mathbf{orders\ [UUID\ ASC]}$. |
| **DR v0.7 §5.5** | Derived Payment Status | Payment status is always derived dynamically from $T$ and $N$; never stored as a database column. |

---

## 4. Q-020 Formal Decision: Strict Automated Payment Hold (Option 20A)

### 4.1 Product Owner Approval Status: 🟢 **APPROVED**
Under Directive `PO-DEC-2E.4-APPROVAL-01`, Option 20A is formally approved.

### 4.2 Approved Operational Rules
1. **Initial Hold Duration:** Exactly **3 minutes**.
2. **Hold Initiation Trigger:** Timer starts when the Fastify backend successfully creates a payment intent or generates the customer-facing UPI QR code.
3. **Hold Extension:** Exactly **one (1) extension** of up to **3 minutes** is permitted only when the external payment provider (e.g. gateway webhook or polling adapter) confirms an active "processing" or "pending" transaction heartbeat.
4. **Absolute Cumulative Cap:** **10 minutes** beyond the original order expiration.
5. **Server-Authoritative Invariant:** Client-side timestamps are completely untrusted. Expiry is determined exclusively by database time:
   $$\mathtt{clock\_timestamp()} \ge \max(\mathtt{expires\_at},\ \operatorname{COALESCE}(\mathtt{hold\_until},\ \mathtt{expires\_at}))$$
6. **Delayed Callback Protection:** Webhooks arriving after expiry cannot resurrect or release expired or replaced orders; arriving funds route safely to `external_money_receipts`.

### 4.3 System Architect Formal Lifetime Calculations
The System Architect documents the exact mathematical timeline and column values:

```
t0 = Order Created (created_at)
 |
 |-- expires_at = t0 + INTERVAL '15 minutes'
 |
t_intent = Payment Intent Created (t0 <= t_intent < expires_at)
 |
 |-- hold_until = t_intent + INTERVAL '3 minutes'
 |   (Assert: hold_until <= expires_at + INTERVAL '10 minutes')
 |
t_heartbeat = Provider Processing Confirmation (t_intent < t_heartbeat < hold_until)
 |
 |-- hold_until_extended = LEAST(t_heartbeat + INTERVAL '3 minutes', expires_at + INTERVAL '10 minutes')
 |
t_cap = created_at + INTERVAL '25 minutes' (Absolute Hard Ceiling)
```

- **Initial State on Order Placement ($t_0$):**
  - `expires_at = created_at + INTERVAL '15 minutes'`
  - `hold_until = NULL`
  - `hold_extension_count = 0`
- **On Payment Intent Generation ($t_{\text{intent}}$ where $t_{\text{intent}} < \text{expires\_at}$):**
  - `hold_until = t_{\text{intent}} + INTERVAL '3 minutes'`
- **On Payment Provider Heartbeat ($t_{\text{heartbeat}}$ where $t_{\text{heartbeat}} < \text{hold\_until}$):**
  - If `hold_extension_count == 0`:
    - `hold_until = LEAST(t_{\text{heartbeat}} + INTERVAL '3 minutes', expires_at + INTERVAL '10 minutes')`
    - `hold_extension_count = 1`
  - If `hold_extension_count >= 1`:
    - Extension rejected; `hold_until` remains unchanged.
- **Hard Absolute Ceiling:**
  Under no circumstance may `hold_until` exceed `created_at + INTERVAL '25 minutes'` (baseline 15m + 10m cap).

---

## 5. Q-021 Formal Decision: Manager Resolution for Partial Payments (Option 21A)

### 5.1 Product Owner Approval Status: 🟢 **APPROVED**
Under Directive `PO-DEC-2E.4-APPROVAL-01`, Option 21A is formally approved.

### 5.2 Approved Operational Rules
When a pay-first order reaches expiry while partially funded ($0 < N < T$):
1. **Suspension of Auto-Expiry:** The automated transition to `Expired` is immediately **suspended**.
2. **Manager Resolution Flag:** The order is marked:
   $$\mathtt{needs\_manager\_resolution} = \mathtt{TRUE}$$
3. **Staff Alert & Inbox:** The order surfaces in the POS Manager Inbox with alert: `Partial payment received (₹N / ₹T); manager resolution required`.
4. **Kitchen Release Prohibited:** The order must **never** be released to the kitchen while $N < T$.
5. **Authorized Manager Resolution Actions:**
   The manager must select exactly one of the following three workflows:
   - **Action 1 (Collect Remaining Balance):** Cashier or customer tenders the remaining balance ($T - N$). Once and only once net valid payments satisfy exact equality **$N = T$**, the order transitions to `Released`, daily order number (#001) is assigned, and kitchen tickets are dispatched.
   - **Action 2 (Disburse Refund):** Manager issues a full refund of received amount $N$ via the approved refund ledger (`recordRefundOperation`). Once $N = 0$, the order transitions to `Cancelled`.
   - **Action 3 (Route to External Money Receipt):** Manager detaches received amount $N$ from the order and moves it into `external_money_receipts` as an unallocated receipt. The order transitions to `Cancelled`.
6. **Financial Integrity Invariant:** Manager resolution must **never** create an artificial settled bill, manufacture phantom revenue, or erase received customer funds. Complete audit history is permanently preserved in append-only ledgers.

---

## 6. Additional Decisions: Q-024, Q-090 & Q-089

### 6.1 Q-024 Formal Decision: Controlled 10-Minute Cashier Self-Void (Option 24A)
- **Product Owner Approval Status:** 🟢 **APPROVED**
- **Approved Operational Rules:**
  1. The original cashier who recorded the payment (`recorded_by_staff_id === current_user_id`) may void that payment within **10 minutes** of recording (`recorded_at + INTERVAL '10 minutes' >= clock_timestamp()`).
  2. The target payment must have zero completed refunds (Option 4A).
  3. The associated bill must not be settled or closed.
  4. After 10 minutes from recording, or immediately once the bill is settled/closed, cashier self-void is blocked. The void strictly requires an approved SP-18 manager authorization (`approval_request_id` with `action_type = 'pos.payment.void'`).
  5. Option 4A is strictly enforced at database trigger level: a voided payment cannot be refunded, and a refunded payment cannot be voided.
  6. Authorization checks are enforced server-side in Fastify domain logic and cannot be bypassed via direct API calls or idempotency replay.
  7. Statutory tax-document interactions remain outside scope pending CA review (KG-01, B-01).

---

### 6.2 Q-089 Architect Investigation: External Receipt Replacement Order Billing

**Product Owner Approval Status:** 🟡 **NOT APPROVED — GATED & OPEN FOR ARCHITECT INVESTIGATION**  
Under Directive `PO-DEC-2E.4-APPROVAL-01`, Options 89A, 89B, and 89C are explicitly withheld from approval.

#### 6.2.1 Core Problem Statement & Product Owner Critique
In preliminary discovery, Option 89A proposed creating a replacement order and applying a bill adjustment (`adjustment_type = 'ExternalReceiptCredit'`) to reduce bill payable total $T$ to ₹0.
The Product Owner correctly identified an accounting defect in that design:
- Reducing $T$ via a bill adjustment treats previously received customer money as a **discount or loss of sales**.
- Gross revenue $T$ is artificially depressed on sales reports.
- Taxable base and item sales are obscured.
- The fact that the customer *already gave real money* to the venue (now sitting in `external_money_receipts`) is disconnected from the order's financial realization.

#### 6.2.2 System Architect Comparative Analysis: Payment Allocation vs. Bill Adjustment

```mermaid
flowchart TD
    subgraph Bad["Flawed Approach: Bill Adjustment (Option 89A)"]
        B1["Meal Value: ₹500"] --> B2["Bill Adjustment: -₹500 (Discount)"]
        B2 --> B3["Adjusted Total T = ₹0<br/>Payments N = ₹0"]
        B3 --> B4["Settles at T=0<br/>❌ Sales distorted; looks like free food/loss"]
    end

    subgraph Good["Correct Accounting: Payment Allocation (Architect Recommendation)"]
        G1["Meal Value: ₹500<br/>Gross Total T = ₹500"] --> G2["Receipt ₹500 allocated as Payment Tender"]
        G2 --> G3["Payments N = ₹500<br/>Net Balance: N = T"]
        G3 --> G4["Settles at N = T = ₹500<br/>✅ Full revenue recognized; customer tender honored"]
    end
```

| Dimension | Option 89A: Bill Adjustment | Recommended: Payment Allocation |
|---|---|---|
| **Gross Total $T$** | Reduced to ₹0 (or difference). | Preserved at full menu value (e.g. ₹500). |
| **Sales Revenue** | Recorded as ₹0 (misclassified as discount/loss). | Fully recognized as ₹500 gross sales. |
| **Net Payments $N$** | ₹0. | ₹500 (funded by customer's prior money). |
| **Settlement Invariant** | Settles via zero-due exception. | Settles cleanly under Option 2A: **$N = T$**. |
| **Statutory Tax Compatibility** | Would distort future GST base (B-01). | Cleanly preserves taxable supply base. |
| **Audit Traceability** | Disconnects money received from order bill. | Direct link: `external_money_receipts` $\to$ `payments` $\to$ `bills`. |

#### 6.2.3 Implementation Alternatives for Payment Allocation
The System Architect evaluated three concrete technical mechanisms to represent the allocation:

- **Alternative 1: Inherited Tender Allocation in `payments` (Zero DDL — Recommended)**
  - When Path B resolves an external receipt against a replacement order's bill, a row is inserted into `payments`:
    - `bill_id = replacement_bill.id`
    - `payment_method = external_money_receipts.payment_method` (inherited: Cash, Card, or UPI)
    - `amount_paise = external_money_receipts.amount_paise`
    - `reference_id = 'EXT-REC:' || external_money_receipts.id`
    - `recorded_by_staff_id = staff_user.id`
    - `verified_by_staff_id = staff_user.id`
  - Simultaneously, `external_receipt_resolution_events` links `external_receipt_id` to `replacement_order_id`.
  - **DDL Impact:** **Zero.** Works with existing Migration `0014` and `0015` schemas and constraints immediately.
  - **Accounting Result:** $N$ is incremented by the allocated amount. Bill settles at $N = T$.

- **Alternative 2: Dedicated Payment Method (`payment_method = 'ExternalReceipt'`)**
  - Requires updating the check constraint on `payments`:
    `ALTER TABLE payments DROP CONSTRAINT chk_payments_payment_method;`
    `ALTER TABLE payments ADD CONSTRAINT chk_payments_payment_method CHECK (payment_method IN ('Cash', 'Card', 'UPI', 'ExternalReceipt'));`
  - **DDL Impact:** Requires forward-only migration.
  - **Accounting Result:** Explicit tender method on payment reports.

- **Alternative 3: Dual Tender Engine in Formula $N$**
  - Keep `payments` for cash/card/UPI only. Expand formula $N$:
    $$N = \sum \text{payments} + \sum \text{allocated\_external\_receipts} - \sum \text{refunds}$$
  - **DDL Impact:** Requires adding `bill_id` to `external_receipt_resolution_events`.

#### 6.2.4 Concrete Double-Entry Ledger Examples

##### Scenario: Customer paid ₹500 via UPI; order expired; money received in `external_money_receipts`. Customer arrives to claim food. Replacement order created for ₹500.

**Ledger Progression under Payment Allocation (Alternative 1):**

1. **At Late Payment Receipt ($t_1$):**
   - Unallocated Intake:
     $$\text{Debit: Cash/Bank (Gateway)} \quad \text{₹500}$$
     $$\text{Credit: Customer Funds Suspense (external\_money\_receipts)} \quad \text{₹500}$$
   - *Result:* Venue holds ₹500 cash liability. Sales revenue = ₹0.
2. **At Replacement Order Creation & Allocation ($t_2$):**
   - Replacement Order Released:
     $$\text{Gross Order Total } T = \text{₹500 (Subtotal: ₹500, Tax: ₹0)}$$
   - Payment Recorded (`payments` with `reference_id = EXT-REC:<UUID>`):
     $$\text{Debit: Customer Funds Suspense (external\_money\_receipts resolved)} \quad \text{₹500}$$
     $$\text{Credit: Food Sales Revenue (bills)} \quad \text{₹500}$$
   - Resolution Event Inserted:
     `external_receipt_resolution_events(resolution_kind = 'OrderReplacement', replacement_order_id = order.id)`
3. **At Bill Settlement ($t_3$):**
   - $T = \text{₹500}$, $N = \text{₹500}$.
   - Balance check: $N = T \implies 50000 = 50000$.
   - Bill status transitions to `Closed` / `Settled`.
   - *Audit Trail:* No discounts created. Revenue is recognized. Customer tender is honored.

#### 6.2.5 Architect Recommendation on Q-089
The System Architect recommends **Alternative 1 (Inherited Tender Payment Allocation)**. It perfectly satisfies the Product Owner's requirements without requiring any DDL changes to Migration `0014`.
*Status:* **Awaiting separate Product Owner decision on Q-089 before implementation.**

---

### 6.3 Q-090 Formal Decision: Table Session Timing (Option 90A with Mandatory $N = T$ Invariant)
- **Product Owner Approval Status:** 🟢 **APPROVED WITH MANDATORY $N = T$ CORRECTION**
- **Approved Operational Rules:**
  1. For pay-first dine-in QR ordering:
     - The initial order is placed with `status = 'AwaitingPayment'`.
     - `table_session_id = NULL`.
     - `bill_id = NULL`.
     - Abandoned or uncompleted payment attempts do **not** consume table sessions and do not lock table capacity.
  2. **Mandatory Financial Release Condition:**
     $$\mathbf{N = T}$$
     - The Product Owner explicitly rejected $N \ge T$.
     - If $N < T$: Order remains strictly in `AwaitingPayment`.
     - If $N > T$: Order release is blocked with HTTP 409 `credit_due_unresolved`.
     - Only **exact equality $N = T$** permits the release transition.
  3. **Atomic Transition at Payment Confirmation:**
     Upon confirmed payment satisfying $N = T$:
     - Lock `service_contexts` row `FOR UPDATE`.
     - Atomically create or bind `table_sessions` row (`status = 'Open'`).
     - Atomically create or bind `bills` row (`is_closed = false`).
     - Bind `orders.session_id` and `orders.bill_id`.
     - Allocate daily order sequential number (#001) from `outlet_order_counters`.
     - Transition order status to `Released`.
     - Dispatch kitchen tickets (`station_tickets` in `Preparing`).
  4. Preserves tenant isolation, session isolation, and `idx_table_sessions_single_open` partial unique index.

---

## 7. Decoupled Implementation Phasing & Sequence

Under the Product Owner directive, the implementation must be decoupled into independent slices:

```mermaid
timeline
    title Phase 2E.4 Decoupled Phasing
    section Slice 2E.4A-1 (Unblocked)
        PO Directive PO-DIR-2E.4A-1 : Authorizes Voids, Refunds & Lock Refactor
        Domain Services : voidPaymentOperation (Option 24A & 4A)
        Domain Services : recordRefundOperation (Option 4A & 3B)
        Refactor Lock Order : acceptStaffOrderAtomic (Canonical 5-Tier)
        Test Verification : Suite 22 (PGlite) & CTS-01, CTS-05, CTS-06
    section Slice 2E.4B (Unblocked)
        PO Directive PO-DIR-2E.4B : Authorizes Pay-First QR & Holds
        Migration 0016 : orders.hold_until & needs_manager_resolution
        Domain Services : Pay-First Order Intake & Release Gate (N = T)
        Hold Timers & Sweeps : Option 20A Timers & Option 21A Manager Inbox
        Test Verification : Suite 23 (PGlite) & CTS-07, CTS-08
    section Slice 2E.4A-2 (Gated)
        PO Approves Q-089 : Selects Payment Allocation Alternative
        Domain Services : resolveExternalReceiptOperation (Path B Replacement)
        Test Verification : CTS-02, CTS-03, CTS-04
```

### 7.1 Slice 2E.4A-1: Core Financial Corrections & Lock Refactoring (UNBLOCKED)
- **Scope:**
  1. `voidPaymentOperation` implementing Option 24A (10-minute cashier window; SP-18 manager authorization thereafter) and Option 4A.
  2. `recordRefundOperation` implementing Option 4A (void/refund mutual exclusivity) and Option 3B (refund aggregate ceiling).
  3. `resolveExternalReceiptOperation` (Path A Partial Refunds only).
  4. Refactoring `acceptStaffOrderAtomic` to strictly follow top-down lock acquisition.
- **DDL Required:** **None.** (Zero migrations).
- **Status:** 🟢 **READY FOR IMPLEMENTATION DIRECTIVE (`PO-DIR-2E.4A-1`)**.

### 7.2 Slice 2E.4B: Pay-First QR Lifecycle & Recovery (UNBLOCKED)
- **Scope:**
  1. Forward-only Migration `0016_pay_first_order_holds.sql` (`orders.hold_until`, `orders.needs_manager_resolution`).
  2. Customer pay-first order intake (`AwaitingPayment`, `table_session_id = NULL`, `bill_id = NULL`).
  3. Strict $N = T$ payment confirmation and atomic session/bill/ticket release.
  4. Option 20A automated hold timers (3m initial, 3m extension, 10m cap).
  5. Option 21A partial payment manager flagging (`needs_manager_resolution = TRUE`).
  6. Delayed callback late capture to `external_money_receipts`.
- **Status:** 🟢 **READY FOR IMPLEMENTATION DIRECTIVE (`PO-DIR-2E.4B`)**.

### 7.3 Slice 2E.4A-2: External Receipt Replacement Order Resolution (GATED)
- **Scope:** `resolveExternalReceiptOperation` (Path B Replacement Orders).
- **Blocker:** Product Owner decision on Q-089 (Payment Allocation vs. Bill Adjustment).
- **Status:** 🟡 **GATED ON PO DECISION ON Q-089**.

---

## 8. Remaining Dependencies & Exclusions

1. **Q-089 Approval:** Must be resolved before authoring Path B replacement order services.
2. **Statutory Tax Invoicing & Credit Notes:** Remains strictly blocked under B-01, DEC-028-TAX, KG-01, and KG-04 pending Chartered Accountant review.
3. **Cash Drawer Audits (SP-17):** Shift handover and register cash balancing remain deferred to SP-17.
4. **Hosted Supabase (`ap-south-1`):** Strictly zero-touch. No remote commands or schema migrations.

---

## 9. Final Implementation-Readiness Assessment

### Overall Determination: **READY FOR DECOUPLED IMPLEMENTATION DIRECTIVES**

- **Slice 2E.4A-1 (Core Financial Corrections & Lock Refactoring):**
  🟢 **READY FOR IMMEDIATE IMPLEMENTATION DIRECTIVE**
  - All database tables and triggers exist in Migrations `0014` and `0015`.
  - Q-024 (Option 24A) is approved.
  - Can proceed without being blocked by Q-089.

- **Slice 2E.4B (Pay-First QR Lifecycle & Recovery):**
  🟢 **READY FOR IMPLEMENTATION DIRECTIVE**
  - Q-020 (Option 20A), Q-021 (Option 21A), and Q-090 (Option 90A with $N = T$) are approved.
  - Architectural calculations and invariants are fully documented.
  - Forward-only Migration `0016` DDL is planned and ready for authoring once directive is issued.

- **Slice 2E.4A-2 (Replacement Order Path B):**
  🟡 **GATED ON PRODUCT OWNER Q-089 DECISION**
  - Will be implemented after Product Owner confirms the Payment Allocation recommendation.
