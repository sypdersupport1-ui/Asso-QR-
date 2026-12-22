# Phase 2E: Billing & Payment Foundation Discovery Report

## Architectural & Product-Decision Discovery

**Version:** 1.2.1 (Phase 2E.0.2.1 Financial Ledger Consistency Corrections)  
**Date:** 03 November 2026  
**Status:** Complete — For Product Owner & Architecture Review  
**Authority:** Blueprint v0.2 §11; Decision Register v0.7 §5, §6, §7; Consolidated Decision Pack v0.2 §B; PRD v1 Draft §8, §9  
**Scope:** Read-only architectural and domain discovery for the Billing & Payment Foundation of ASSO QR Order, refined under Phase 2E.0.1, Phase 2E.0.2, and finalized under Phase 2E.0.2.1. Establishes existing inventory, missing capabilities, domain boundaries, schema proposals, append-only ledger immutability, external receipt resolution atomicity, source-aware refund accounting, payment void after refund invariant, cancellation compatibility, transaction invariants, lock-order deadlock refactoring, and readiness gates prior to implementation.

---

## 1. Executive Summary & Discovery Classification

Phase 2D.2 and Phase 2D.2.1 successfully closed sensitive menu price modifications and runtime least-privilege database hardening. Before implementing any financial mutation or payment-related sensitive action (e.g. payment collection, refunds, voids, write-offs, or discounts), the system's billing and payment foundation must be comprehensively specified.

To prevent architectural drift and uphold financial correctness, this discovery explicitly classifies all findings into six distinct categories:

1. **Confirmed Decisions:** Formally approved by the Product Owner in Decision Sprints (SP-01B, SP-03A–C, SP-04A, SP-18, DEC-025, DEC-027).
2. **Proposed Architecture:** Concrete design patterns and schema structures derived from Blueprint v0.2 and Decision Register v0.7.
3. **Existing Implementation:** Working code, schemas, and migrations already present and tested in the repository.
4. **Missing Implementation:** Required domain models, tables, endpoints, and handlers not yet implemented.
5. **Open Product Decisions:** Candidate choices requiring explicit Product Owner confirmation before production readiness (e.g., Q-020, Q-021, Q-023, Q-024, Q-082).
6. **Finance / CA Blockers:** Statutory matters legally requiring Chartered Accountant confirmation before implementation (B-01, DEC-028-TAX, KG-01, KG-04).

---

## 2. Existing Implementation Inventory

A thorough audit of the active codebase, database schemas, and migration catalog reveals the following baseline:

### 2.1 Database Schema & Migrations (`packages/db`)

| Component | Location | Existing Capabilities | Limitations / Missing Elements |
|---|---|---|---|
| **`bills` Table** | `packages/db/src/schema/bills.ts`<br>Migration `0000_clammy_sway.sql` | • Attributes: `id`, `tenant_id`, `outlet_id`, `session_id`, `subtotal_paise`, `tax_paise`, `round_off_paise`, `total_payable_paise` ($T$), `status` (`Open`, `Closed`), `closure_kind` (`Settled`, `WrittenOff`), `written_off_amount_paise`, `closed_by_staff_id`, `closure_reason`, `closed_at`, `createdAt`.<br>• Constraints: `chk_bills_status`, `chk_bills_closure_kind`, `chk_bills_status_closure_coherence`. | • No `business_date` column on `bills`.<br>• No child `bill_lines` or `bill_adjustments` table.<br>• No database view or function to compute net valid payments ($N$). |
| **`orders` Table** | `packages/db/src/schema/orders.ts`<br>Migration `0000_clammy_sway.sql` | • Attributes: `bill_id` (foreign key to `bills.id`).<br>• Coherence constraint `chk_orders_bill_binding_coherence`: `bill_id` must be `NULL` while `AwaitingStaffAcceptance`, and `NOT NULL` for released/completed orders.<br>• Canonical statuses: 7 statuses enforced via `chk_orders_status_valid`. | • No tracking of line-item handover state for partial-fulfillment billing exclusions. |
| **`order_lines` Table** | `packages/db/src/schema/orders.ts`<br>Migration `0000_clammy_sway.sql` | • Attributes: `snapshot_item_name`, `snapshot_base_price_paise`, `quantity`, `line_subtotal_paise`, `tax_paise`.<br>• Immutable placement price snapshot. | • No individual line status (e.g. Served vs Cancelled). |
| **Permissions Catalog** | Migration `0006_graceful_ultimo.sql` | • Seeded permissions: `pos.collect_payment`, `pos.discount.apply`, `pos.refund`. | • No granular permissions seeded for `payment.void` or `bill.write_off`. |
| **Payments Ledger** | *None* | • **Table does not exist.** | • No `payments` table or migration has been authored. |
| **Refunds Ledger** | *None* | • **Table does not exist.** | • No `refunds` table or migration has been authored. |
| **Adjustments Ledger** | *None* | • **Table does not exist.** | • No `bill_adjustments` table exists. |
| **External Receipts** | *None* | • **Table does not exist.** | • No `external_money_receipts` table exists. |

### 2.2 Domain Engine & Routing (`services/api`)

| Component | Location | Existing Capabilities | Limitations / Missing Elements |
|---|---|---|---|
| **Dine-In Bill Aggregation** | `services/api/src/domain/staff-order-service.ts`<br>(lines 273–314) | • Upon staff acceptance of first order, creates `table_sessions` row and `bills` row (`status = 'Open'`).<br>• Upon subsequent orders on same table session, looks up existing Open bill with `FOR UPDATE` lock and increments `subtotal_paise` and `total_payable_paise`. | • Does not recalculate $T$ from active order lines dynamically.<br>• Does not calculate system round-off before presenting payable totals. |
| **Order Cancellation Boundary** | `services/api/src/domain/staff-order-service.ts`<br>(lines 421–429) | • Rejects cancellation of any order attached to a bill or session: `if (order.bill_id !== null \|\| order.session_id !== null) throw DomainError('cancellation_requires_billing_resolution')`. | • Preserves financial safety by preventing un-reconciled bill mutations, but provides no path to cancel orders after acceptance. |
| **Sensitive Action Approvals** | `services/api/src/domain/approval-service.ts` | • In-app approval lifecycle (SP-18): `Pending`, `Approved`, `Rejected`, `Expired`, `Withdrawn`.<br>• Handlers registered: `orders.cancel`, `menu.price.update`, `menu.price.override`. | • No action handlers registered for `pos.collect_payment`, `pos.refund`, `payment.void`, `bill.discount`, or `bill.write_off`. |
| **Counter / Takeaway Orders** | *None* | • Schema supports `orders.order_type = 'Counter' / 'Takeaway'` and `bills.session_id IS NULL`. | • No domain service or API route implements counter order placement with immediate bill binding. |
| **Bill Closure & Settlement** | *None* | • Schema check constraints exist. | • No domain function or endpoint exists to close a bill, record tender, verify payment coverage, or record walkout write-offs. |

---

## 3. Missing Domain Capabilities

To complete Phase 2E, the following core capabilities must be designed and constructed:

1. **Multi-Tender Payment Ledger (`payments` table):**
   - Append-only recording of payment attempts and tenders.
   - Support for Cash, External Card EDC, and Manually Verified UPI.
   - Support for multiple payments against a single bill (e.g. ₹500 cash + ₹300 UPI).
   - Tracking remaining balance and partial payments.
2. **Derived Payment Status Formula Engine (DEC-042):**
   - Pure domain computation of $T$ (adjusted bill total) and $N$ (net valid money).
   - Zero database columns for `payment_status`.
   - Dynamic derivation of `ZeroDue`, `Unpaid`, `PartiallyPaid`, `Paid`, and `CreditDue`.
3. **Bill Adjustment & Round-Off Engine (DEC-059):**
   - Dedicated `bill_adjustments` ledger separating system round-off, discretionary discounts, and exceptional corrections.
   - Pre-payment round-off calculation: payable amount and round-off must be computed *before* presenting the bill to the customer and cannot silently change once relied upon.
4. **Bill Settlement & Atomic Session Closure (SP-03A, DEC-035):**
   - Atomic verification that $N \ge T$ and no pending orders or unresolved credits remain before closing a bill as `Settled`.
   - Atomic closure of the linked `table_sessions` row and incrementing of `service_contexts.context_generation` to invalidate old guest QR scans.
5. **Walkout & Uncollectible Write-Off Flow (DEC-022, DEC-059):**
   - Manager-authorized closure of an unpaid or partially paid bill as `WrittenOff`.
   - Strict invariant: A write-off records `written_off_amount_paise = T - N` but **never** mutates gross total $T$ or the underlying taxable base.
6. **Physical Refund Logging (DEC-037):**
   - Recording manual refunds after physical return of funds outside the system.
   - Exact source linkage to a specific `payment_id` or `external_money_receipt_id`.
   - Strict validation: Cumulative refunds on a payment cannot exceed the original payment amount, and total bill refunds cannot make $N < 0$.
7. **Payment Void Operation (DEC-037, KG-01):**
   - Distinction between a payment void (correcting a data-entry error) and a refund (returning real money).
   - Flagging `is_voided = true` with actor attribution, timestamp, and mandatory reason.
   - Invariant: A void after release flags `paid_then_voided_after_release` and does NOT un-release the order or cancel food preparation.
8. **External Money Receipts & Once-Only Resolution (DEC-049):**
   - Logging unallocated or late external payments (e.g. customer paid via UPI but order submission timed out).
   - Manager resolution exactly once: either external refund or exact-snapshot replacement order.
   - Anti-duplicate guard: An external receipt can never fund both a refund and a replacement.
9. **Daily POS Reconciliation Summary (DEC-032):**
   - Aggregated reporting of payments by tender method, staff actor totals, void counts, and write-off amounts.

---

## 4. Proposed Billing & Payment Domain Boundaries

### 4.1 Order vs. Bill vs. Payment vs. Fulfillment Separation (PAY-001)

The system maintains four strictly orthogonal concepts:

```mermaid
flowchart LR
    subgraph OrderDomain["Order Domain"]
        O[Order<br>Customer Demand]
        OL[Order Lines<br>Price Snapshots]
    end

    subgraph BillingDomain["Billing Domain"]
        B[Bill<br>Financial Liability T]
        BA[Bill Adjustments<br>Discounts / Round-off]
    end

    subgraph PaymentDomain["Payment Domain"]
        P[Payments<br>Tender Records]
        R[Refunds<br>Returned Money]
        N[Net Valid Money N]
    end

    subgraph FulfillmentDomain["Fulfillment Domain"]
        KT[Kitchen Tickets<br>Station Routing]
        HD[Handover<br>Preparation Status]
    end

    O -->|Binds upon Acceptance / POS Creation| B
    OL -->|Aggregated into Total| B
    BA -->|Adjusts Total| B
    P -->|Reduces Liability| N
    R -->|Reduces Net Money| N
    B -.->|Evaluated Against| N
    O -->|Releases into| KT
    KT -->|Tracks Progress| HD
```

- **Order:** Represents customer intent and kitchen instruction. An order has its own lifecycle (`AwaitingStaffAcceptance` $\rightarrow$ `Released` $\rightarrow$ `Completed`).
- **Bill:** Represents financial liability. A bill accumulates released orders for dine-in sessions, or binds 1:1 for counter/takeaway.
- **Payment:** Represents tender movements. Payments are recorded in an append-only ledger and never change the order's preparation state.
- **Fulfillment:** Tracks ticket preparation and handover. Handover can occur before payment in dine-in, but requires payment in pay-first contexts.

### 4.2 Derived Payment Status Formula (DEC-042)

Payment status is a real-time pure mathematical derivation evaluated under a row-level lock on `bills`:

$$T = \text{Subtotal of Billable Lines} + \text{Approved Adjustments} + \text{Tax} + \text{Round-off}$$

$$N = \sum_{\text{valid, non-voided}} \text{Payment Amount} - \sum_{\text{completed}} \text{Refund Amount}$$

```mermaid
flowchart TD
    A[Acquire Row-Lock on Bill FOR UPDATE] --> B{Calculate T and N}
    B --> C{T == 0 ?}
    C -- Yes --> D{N == 0 ?}
    D -- Yes --> S1[Derived Status: ZeroDue]
    D -- No --> S2[Derived Status: CreditDue<br>Requires Refund / Resolution]
    C -- No --> E{N == 0 ?}
    E -- Yes --> S3[Derived Status: Unpaid]
    E -- No --> F{N < T ?}
    F -- Yes --> S4[Derived Status: PartiallyPaid]
    F -- No --> G{N == T ?}
    G -- Yes --> S5[Derived Status: Paid]
    G -- No --> S2
```

- **Database Invariant:** The `bills` table must **never** store a `payment_status` column.
- **Gate Coverage Rule:** A payment gate is satisfied when $T > 0$, $N \ge T$, and zero unresolved payment exceptions remain.
- **Settlement Rule:** `Paid` status alone does not close a bill. Bill closure is an explicit business command.
- **CreditDue Invariant:** A bill with $N > T$ cannot be closed until excess credit is refunded or resolved.

### 4.3 V1 Offline / In-Person Payment Boundaries (PAY-002, PAY-003, DEC-054)

- **Cash:** Physical currency tendered at the counter. Change calculation is a UI helper; the database records only the exact amount applied to the bill.
- **External EDC (Card):** Physical point-of-sale card terminal. The terminal is external to ASSO. Staff swipes/inserts card, verifies terminal approval slip, and enters the transaction reference ID into ASSO.
- **Manually Verified UPI:** Customer scans a merchant UPI QR code (printed on counter or displayed on terminal). Staff verifies payment arrival on merchant soundbox, merchant SMS, or merchant business app, and records the UPI UTR / Transaction ID.
- **Payment Gateway Boundary (PAY-003):** Direct gateway integration (Razorpay, Paytm, Pine Labs online APIs, webhooks) is **strictly disabled and out of scope for V1**. All payments in V1 are staff-verified and merchant-recorded.

---

## 5. Entity Relationship Proposal (Schema Blueprint)

To satisfy these boundaries without altering active schemas during discovery, the proposed relational schema for Phase 2E is structured as follows:

```mermaid
erDiagram
    OUTLETS ||--o{ BILLS : scopes
    TABLE_SESSIONS o|--o| BILLS : contains_session_bill
    BILLS ||--o{ ORDERS : aggregates
    BILLS ||--o{ BILL_ADJUSTMENTS : adjusts
    BILLS ||--o{ PAYMENTS : credits
    PAYMENTS ||--o{ REFUND_RECORDS : refunds
    OUTLETS ||--o{ EXTERNAL_MONEY_RECEIPTS : logs
    EXTERNAL_MONEY_RECEIPTS o|--o{ REFUND_RECORDS : refunds
    STAFF_USERS ||--o{ PAYMENTS : records
    STAFF_USERS ||--o{ PAYMENTS : verifies
    STAFF_USERS ||--o{ BILL_ADJUSTMENTS : authorizes
    STAFF_USERS ||--o{ BILLS : closes

    BILLS {
        uuid id PK
        uuid tenant_id FK
        uuid outlet_id FK
        uuid session_id FK
        date business_date
        integer subtotal_paise
        integer tax_paise
        integer round_off_paise
        integer total_payable_paise
        text status
        text closure_kind
        integer written_off_amount_paise
        uuid closed_by_staff_id FK
        text closure_reason
        timestamptz closed_at
        timestamptz created_at
    }

    BILL_ADJUSTMENTS {
        uuid id PK
        uuid tenant_id FK
        uuid outlet_id FK
        uuid bill_id FK
        text adjustment_type
        integer amount_paise
        text reason
        uuid authorized_by_staff_id FK
        uuid approval_request_id FK
        timestamptz created_at
    }

    PAYMENTS {
        uuid id PK
        uuid tenant_id FK
        uuid outlet_id FK
        uuid bill_id FK
        text payment_method
        integer amount_paise
        text reference_id
        boolean is_voided
        uuid voided_by_staff_id FK
        text void_reason
        timestamptz voided_at
        uuid recorded_by_staff_id FK
        uuid verified_by_staff_id FK
        text idempotency_key
        timestamptz recorded_at
    }

    REFUND_RECORDS {
        uuid id PK
        uuid tenant_id FK
        uuid outlet_id FK
        uuid bill_id FK
        uuid payment_id FK
        uuid external_receipt_id FK
        integer amount_paise
        text reason
        uuid authorized_by_staff_id FK
        uuid actor_staff_id FK
        text idempotency_key
        timestamptz recorded_at
    }

    EXTERNAL_MONEY_RECEIPTS {
        uuid id PK
        uuid tenant_id FK
        uuid outlet_id FK
        text payment_method
        integer amount_paise
        text reference_id
        uuid reported_by_staff_id FK
        text status
        text resolution_kind
        uuid resolution_target_id
        uuid resolved_by_staff_id FK
        timestamptz resolved_at
        timestamptz created_at
    }
```

### 5.1 Schema Design Specifications

#### 1. `bills` (Enhancement Proposal)
- Add `business_date DATE NOT NULL`: Explicit association with the outlet business date, resolving reconciliation across midnight.
- Composite foreign key constraints: `(tenant_id, outlet_id, id)` preserved.
- Keep `status IN ('Open', 'Closed')` and `closure_kind IN ('Settled', 'WrittenOff')`.

#### 2. `bill_adjustments` (New Table)
- Attributes: `(id, tenant_id, outlet_id, bill_id, adjustment_type, amount_paise, reason, authorized_by_staff_id, approval_request_id, created_at)`.
- `adjustment_type CHECK (adjustment_type IN ('SystemRoundOff', 'DiscretionaryDiscount', 'GoodwillCorrection'))`.
- `amount_paise`: Signed integer paise (negative reduces $T$, positive increases $T$).
- `SystemRoundOff` requires `authorized_by_staff_id IS NULL`; discretionary and goodwill adjustments require `authorized_by_staff_id IS NOT NULL` and non-empty `reason`.

#### 3. `payments` (New Table)
- Attributes: `(id, tenant_id, outlet_id, bill_id, payment_method, amount_paise, reference_id, is_voided, voided_by_staff_id, void_reason, voided_at, recorded_by_staff_id, verified_by_staff_id, idempotency_key, recorded_at)`.
- `payment_method CHECK (payment_method IN ('Cash', 'Card', 'UPI'))`.
- `amount_paise INTEGER NOT NULL CHECK (amount_paise > 0)`.
- Composite unique constraint: `UNIQUE (tenant_id, outlet_id, idempotency_key)`.
- Duplicate reference constraint (DEC-054): `UNIQUE (tenant_id, outlet_id, payment_method, reference_id) WHERE (reference_id IS NOT NULL AND is_voided = false)`.
- Coherence constraint: `(is_voided = false AND voided_by_staff_id IS NULL AND void_reason IS NULL AND voided_at IS NULL) OR (is_voided = true AND voided_by_staff_id IS NOT NULL AND void_reason IS NOT NULL AND voided_at IS NOT NULL)`.

#### 4. `refund_records` (New Table)
- Attributes: `(id, tenant_id, outlet_id, bill_id, payment_id, external_receipt_id, amount_paise, reason, authorized_by_staff_id, actor_staff_id, idempotency_key, recorded_at)`.
- `bill_id UUID NULL`: Must be `NOT NULL` when refunding a normal bill payment (`payment_id IS NOT NULL`), and `NULL` when refunding an unallocated external receipt (`external_receipt_id IS NOT NULL`).
- Source check constraint:
  `CHECK ((payment_id IS NOT NULL AND external_receipt_id IS NULL AND bill_id IS NOT NULL) OR (payment_id IS NULL AND external_receipt_id IS NOT NULL AND bill_id IS NULL))`.
- `amount_paise INTEGER NOT NULL CHECK (amount_paise > 0)`.
- Composite unique constraint: `UNIQUE (tenant_id, outlet_id, idempotency_key)`.
- Receipt refund once-only constraint: `UNIQUE (tenant_id, outlet_id, external_receipt_id) WHERE external_receipt_id IS NOT NULL`.

#### 5. `external_money_receipts` (New Table)
- Attributes: `(id, tenant_id, outlet_id, payment_method, amount_paise, reference_id, reported_by_staff_id, status, resolution_kind, resolution_target_id, resolved_by_staff_id, resolved_at, created_at)`.
- `status CHECK (status IN ('Unresolved', 'Resolved'))`.
- `resolution_kind CHECK (resolution_kind IS NULL OR resolution_kind IN ('Refunded', 'OrderReplacement'))`.
- Coherence constraint: `(status = 'Unresolved' AND resolution_kind IS NULL AND resolved_at IS NULL) OR (status = 'Resolved' AND resolution_kind IS NOT NULL AND resolved_at IS NOT NULL AND resolved_by_staff_id IS NOT NULL)`.

---

## 6. Transaction and Concurrency Requirements

Financial operations execute under strict ACID properties and serialized lock hierarchies to eliminate deadlocks, race conditions, and double-spend vulnerabilities.

### 6.1 Canonical Lock Ordering Hierarchy

To prevent database deadlocks across concurrent staff and customer operations, all transactions must acquire locks strictly in this top-down hierarchy:

```
1. service_contexts (Row lock FOR UPDATE)
      │
      ▼
2. table_sessions (Row lock FOR UPDATE)
      │
      ▼
3. bills (Row lock FOR UPDATE)
      │
      ▼
4. orders (Row locks FOR UPDATE in ascending UUID order)
      │
      ▼
5. payments / refund_records / external_receipts (Row locks FOR UPDATE)
```

### 6.2 Key Concurrency Invariants (Decision Register v0.7 §6)

1. **Payment vs. Bill Adjustment Invariant:**
   - When recording a payment or applying an adjustment, the bill must be locked `FOR UPDATE`.
   - The payable amount $T$ and system round-off must be calculated atomically.
   - The system must never silently alter an amount already relied on by an existing recorded payment.
2. **Duplicate Payment & Refund Prevention:**
   - Client requests must provide an `idempotency_key`.
   - The unique index `(tenant_id, outlet_id, idempotency_key)` guarantees that concurrent submissions return the identical cached result or fail-closed.
   - Concurrency tests must verify that parallel refund requests against the same payment cannot exceed the eligible amount ($O_{\text{refund}} \le P_{\text{amount}}$).
3. **Session Closure vs. Order Acceptance Race:**
   - The session close command locks `service_contexts` first.
   - It queries all pending orders for that context (`context_id` and `context_generation`).
   - If any order remains in `AwaitingStaffAcceptance` or `AwaitingPayment`, session closure is blocked with `409 Conflict`.
4. **Void After Order Release Invariant:**
   - If a cashier voids a payment on an order that has already been released to the kitchen (`orders.released_at IS NOT NULL`), the transaction must **not** un-release the order or delete kitchen tickets.
   - It sets an audit marker `paid_then_voided_after_release` and routes the bill to the manager resolution queue.
5. **Exactly-Once External Receipt Resolution:**
   - Resolving an `external_money_receipt` locks the receipt row `FOR UPDATE`.
   - It validates `status = 'Unresolved'`.
   - A receipt can fund a refund OR an exact-snapshot replacement order; it can **never** fund both.

---

## 7. Audit and Immutability Requirements

1. **Append-Only Ledgers:**
   - The `payments`, `refund_records`, `bill_adjustments`, and `role_audit_logs` tables are strictly append-only.
   - Physical `DELETE` operations are completely revoked from the application role `asso_app_user`.
2. **No Data-Overwriting on Voids:**
   - When a payment is voided, the original payment record is **never** mutated or deleted.
   - It is soft-voided (`is_voided = true`, `voided_by_staff_id`, `void_reason`, `voided_at`) and an atomic append-only log is committed to `role_audit_logs`.
3. **Audit Attribution (`role_audit_logs`):**
   - Every financial state transition commits an audit entry in the same database transaction:
     - `action`: `pos.payment_recorded`, `pos.payment_voided`, `pos.refund_recorded`, `pos.bill_settled`, `pos.bill_written_off`, `pos.external_receipt_logged`, `pos.external_receipt_resolved`.
     - `actor_id`: Authenticated staff user ID.
     - `details`: JSON payload capturing amounts in integer paise, tender method, external reference ID, previous and new bill totals, and reason codes.
4. **Sensitive Data Redaction (Agent Rules §8):**
   - External card numbers (PANs) and customer bank accounts must **never** be accepted or stored.
   - Card terminal authorization codes and UPI UTR references must be logged safely; raw payload debugging must redact references from unencrypted application log streams.

---

## 8. Security and Tenant-Isolation Requirements

1. **Multi-Tenant Row-Level Security (RLS):**
   - Every financial table (`bills`, `bill_adjustments`, `payments`, `refund_records`, `external_money_receipts`) must have PostgreSQL RLS enabled.
   - Enforce the canonical RLS policy:
     ```sql
     CREATE POLICY "tenant_isolation_policy" ON "<table_name>"
       AS PERMISSIVE FOR ALL TO asso_app_user
       USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
       WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
     ```
2. **Composite Key Integrity:**
   - Every foreign key reference linking orders, bills, payments, and adjustments must use composite constraints `(tenant_id, outlet_id, ...)` to make cross-tenant or cross-outlet linkage physically impossible at the database engine level.
3. **Runtime Role Least-Privilege Grants:**
   - In accordance with the model validated in Phase 2D.2.1 (Migration 0013):
     - `GRANT SELECT, INSERT, UPDATE ON "bills" TO asso_app_user;`
     - `GRANT SELECT, INSERT, UPDATE ON "payments" TO asso_app_user;` (UPDATE restricted to void fields)
     - `GRANT SELECT, INSERT ON "bill_adjustments" TO asso_app_user;` (Zero UPDATE, Zero DELETE)
     - `GRANT SELECT, INSERT ON "refund_records" TO asso_app_user;` (Zero UPDATE, Zero DELETE)
     - `GRANT SELECT, INSERT, UPDATE ON "external_money_receipts" TO asso_app_user;`
     - `REVOKE ALL ON ... FROM PUBLIC;`

---

## 9. Dependencies and Blockers

Financial implementation is strictly gated by the following canonical blockers:

```mermaid
flowchart TD
    subgraph Blockers["Canonical Project Blockers"]
        B01["B-01: Tax & Statutory Invoicing<br>(Chartered Accountant Confirmation Required)"]
        B07["B-07: Financial Controls & Permissions<br>(Product Owner Approvals Required)"]
        KG01["KG-01: Cashier Void vs Tax Document Timing<br>(CA + PO Conflict Resolution)"]
    end

    subgraph Scope["Phase 2E Implementation Boundaries"]
        TAX["Tax Engine Disabled<br>tax_paise = 0<br>No Tax Documents"]
        SETTLE["Billing & Payment Foundation<br>Cash, EDC, UPI Ledgers<br>Settlement & Write-Offs"]
        VOID["Controlled Payment Voids<br>& Refund Logging"]
    end

    B01 -.->|Blocks GST & Invoicing| TAX
    KG01 -.->|Constrains Void Window| VOID
    B07 -.->|Requires Threshold & Role Approvals| SETTLE
```

1. **B-01 & DEC-028-TAX (Taxation & Statutory Compliance):**
   - GST registration profiles, tax-inclusive vs exclusive pricing, odd-paise rounding splits, and statutory invoice numbering series remain **BLOCKED** pending Chartered Accountant sign-off.
   - **Boundary Enforcement:** Phase 2E billing and payments must operate strictly with **tax disabled** (`tax_paise = 0`). No tax documents or statutory credit notes may be generated.
2. **KG-01 (Cashier Void Window vs. Document Timing):**
   - For pay-first counter orders, payment collection and statutory document issue would naturally coincide. CA confirmation is required to determine whether a cashier self-void is permissible after an invoice is issued, or if a formal credit note is mandatory.
   - **Boundary Enforcement:** Under the tax-disabled dev boundary, a payment void is treated as an internal data-entry correction. When tax documents are later unlocked, voids post-document issuance will be strictly forbidden without a manager credit note.
3. **B-07 (Payment Hold & Financial Permissions):**
   - Specific monetary threshold amounts for manager approval on refunds, discounts, and write-offs remain open.
   - **Boundary Enforcement:** Use the generic SP-18 sensitive-action approval framework with configurable policy thresholds.

---

## 10. Existing Decisions That Constrain Implementation

The implementation must strictly respect these confirmed product decisions:

| Decision ID | Canonical Topic | Enforced Constraint on Phase 2E |
|---|---|---|
| **SP-01B** | Master Menu & Price Overrides | Bill lines inherit immutable placement snapshots (`snapshot_base_price_paise`) from `order_lines`. A master price update or outlet override never retroactively mutates an active bill. |
| **SP-03A** | Table Session & Bill Creation | Single bill per dine-in table session; one bill per counter/takeaway order. Table session and bill are created atomically on staff acceptance (QR) or POS order creation. |
| **SP-03B** | Order-to-Bill Binding | Pending dine-in QR orders have `orders.bill_id IS NULL`; bound atomically at release transition to `Released`. Counter orders bind `bill_id` at creation. |
| **SP-03C** | Single Open Session Invariant | Exactly one open table session per context, enforced via partial unique index and context row-locking (`FOR UPDATE`). Session closure closes its single bill. |
| **SP-18** | Sensitive-Action Framework | Sensitive financial operations (refunds, large discounts, walkout write-offs) route through the in-app approval workflow (`Pending`, `Approved`, `Rejected`, `Expired`, `Withdrawn`, 15m default expiry, fail-closed). |
| **DEC-035** | Explicit Bill Closure | Bill closure is an explicit outcome of session settlement or write-off, never an independent status toggle. |
| **DEC-037** | Manual Refunds & Controlled Voids | V1 supports manual refund records and controlled voids only. Online payment gateway refunds are excluded. |
| **DEC-042** | Derived Payment Status | Payment status is always derived from $T$ and $N$ via the §5.5 formula; it is never stored in a database column. |
| **DEC-054** | Mandatory References & Verification | External EDC card and UPI payments require a mandatory reference ID, merchant-side verification actor, and duplicate-reference guard. |
| **DEC-059** | Adjustment vs. Write-Off Separation | `bill_adjustments` are for genuine total-changing events (round-off, discounts). A write-off is a bill closure kind (`WrittenOff`) with a recorded amount that preserves gross $T$ and taxable base. |

---

## 11. Product Questions Requiring Explicit Approval

Before Phase 2E implementation begins, the Product Owner must review and approve the following operational parameters:

| Question ID | Area | Specific Question / Policy Decision Needed | Candidate Proposal |
|---|---|---|---|
| **Q-020** | Payment Hold Duration | What is the approved initial hold duration and total cap for pay-first orders? | 3 minutes initial hold; 10 minutes total cap. |
| **Q-021** | Partial Payment During Hold | When a valid partial payment is recorded during an active hold, does the system suspend auto-expiry and flag `needs_manager_resolution`? | Suspend auto-expiry; route to manager inbox; block daily close until resolved. |
| **Q-023** | Duplicate Reference Namespace | What is the exact uniqueness scope for external card and UPI transaction references? | PO Selected: Option 3 (Scope-Bounded Reference Registry) (Evidence Pending); exact uniqueness key, retention, and lifecycle open. |
| **Q-024** | Refund & Void Authorization | Must all refunds require manager approval? Is a 10-minute cashier self-void window allowed before document issue? | All refunds require manager approval. Cashier self-void permitted within 10 minutes for unreleased orders only. |
| **Q-025** | Daily Exception Report | Who may view the daily financial exception report (voids, write-offs, unresolved receipts)? | Business Owner and assigned Outlet Managers. |
| **Q-026** | Unpaid Handover Override | Can a manager authorize food handover for a pay-at-pickup order before payment is settled? | Allowed via explicit manager re-authentication and audit log. |
| **Q-082** | Approval Atomic Execution | How is atomic execution of financial sensitive actions (refunds, voids) guaranteed without state drift? | Lock bill `FOR UPDATE`, revalidate snapshot payload against current DB balance, execute under same ACID transaction. |
| **B-09 (Bill Date)** | Business-Day Association | Does a bill inherit the local calendar business date of its initial opening or its final settlement? | Inherits opening business date; closed bills report under settlement date if different. |

---

## 12. Recommended Implementation Sequence

To deliver the Billing & Payment Foundation with rigorous test coverage and zero regressions, Phase 2E should be executed across four distinct, sequential development increments:

```mermaid
flowchart LR
    E1["Phase 2E.1<br>Schema & Ledger Foundation<br>(DDL, RLS, Constraints)"]
    E2["Phase 2E.2<br>Domain Engine & Ledgers<br>(T & N Math, Cash/Card/UPI)"]
    E3["Phase 2E.3<br>Settlement & Closure<br>(Atomic Settle, Write-Off, Turnover)"]
    E4["Phase 2E.4<br>Corrections & Approvals<br>(Refunds, Voids, Exceptions)"]

    E1 --> E2 --> E3 --> E4
```

### Phase 2E.1: Database Schema & Ledger Foundation
- Create forward-only migrations for `bill_adjustments`, `payments`, `refund_records`, and `external_money_receipts`.
- Add `business_date` column to `bills`.
- Define composite foreign keys, unique constraints (idempotency, duplicate references), and status-coherence check constraints.
- Apply PostgreSQL RLS policies and grant least-privilege DML permissions to `asso_app_user`.
- Verify migration round-trips and constraint rejections via PGlite integration tests.

### Phase 2E.2: Calculation Engine & Payment Recording
- Implement pure domain functions in `services/api/src/domain/billing-service.ts`:
  - Calculate $T$ from billable lines, approved adjustments, and system round-off.
  - Calculate $N$ from valid non-voided payments minus completed refunds.
  - Derive real-time payment status (`ZeroDue`, `Unpaid`, `PartiallyPaid`, `Paid`, `CreditDue`).
- Implement `recordPaymentOperation`:
  - Enforce bill row-locking (`FOR UPDATE`).
  - Validate tender method, amount in integer paise, and mandatory reference for Card/UPI (DEC-054).
  - Enforce duplicate reference guard.
  - Record actor attribution (`recorded_by_staff_id`, `verified_by_staff_id`).
  - Commit atomic entry to `role_audit_logs`.

### Phase 2E.3: Bill Settlement & Table Session Closure
- Implement `settleBillOperation`:
  - Verify $N \ge T$ and no unresolved payment exceptions remain.
  - For dine-in: lock `service_contexts`, verify all pending orders are terminal, transition `bills.status = 'Closed'` (`closure_kind = 'Settled'`), transition `table_sessions.status = 'Closed'`, and increment `service_contexts.context_generation`.
- Implement `writeOffBillOperation`:
  - Verify manager authorization (via SP-18 approval or manager principal).
  - Transition `bills.status = 'Closed'` with `closure_kind = 'WrittenOff'`, `written_off_amount_paise = T - N`, and mandatory reason.
  - Preserve gross total $T$ and taxable base.

### Phase 2E.4: Financial Corrections & Sensitive Action Handlers
- Implement `recordRefundOperation`:
  - Validate source payment linkage and eligible credit cap.
  - Recompute $N$ under lock.
- Implement `voidPaymentOperation`:
  - Soft-void payment record with actor and reason.
  - Evaluate order release state; if released, flag `paid_then_voided_after_release` and require manager resolution.
- Register financial action handlers in `approval-service.ts`:
  - `pos.refund`: Sensitive-action workflow for manager refund sign-off.
  - `pos.discount.apply`: Discretionary discount approval with threshold gating.
  - `pos.bill_write_off`: Walkout write-off approval workflow.
- Implement `external_money_receipts` logging and once-only manager resolution.

---

## 14. Phase 2E.0.1 Discovery Refinements & Architectural Clarifications

Following architectural review of the initial Phase 2E discovery report, this section resolves specific ambiguities and maps out the exact trade-offs and product decisions required prior to implementation.

### 14.1 Payment Ledger Immutability & Void Architecture Trade-Offs

The initial discovery stated both that "payments are append-only" and proposed in-place void fields (`is_voided`, `voided_by_staff_id`, `void_reason`, `voided_at`) on the `payments` table. These two propositions exist in architectural tension.

#### Architectural Comparison

| Dimension | Approach A: Dedicated `payment_void_events` Ledger | Approach B: Restricted In-Place Void Columns on `payments` |
|---|---|---|
| **Data Model** | • `payments`: `(id, tenant_id, outlet_id, bill_id, payment_method, amount_paise, reference_id, recorded_by_staff_id, verified_by_staff_id, idempotency_key, recorded_at)`<br>• `payment_void_events`: `(id, tenant_id, outlet_id, payment_id, bill_id, reason, voided_by_staff_id, idempotency_key, created_at)` with `UNIQUE (tenant_id, outlet_id, payment_id)` | • `payments`: includes `is_voided BOOLEAN DEFAULT false`, `voided_by_staff_id UUID NULL`, `void_reason TEXT NULL`, `voided_at TIMESTAMPTZ NULL`<br>• Single row mutated in place upon void |
| **Database Privileges** | • **Zero `UPDATE` privilege required.**<br>• `GRANT SELECT, INSERT ON "payments" TO asso_app_user;`<br>• `GRANT SELECT, INSERT ON "payment_void_events" TO asso_app_user;`<br>• Strictly forward-only and least-privilege (matches Migration 0013 pattern). | • Requires `UPDATE` privilege on `payments` table.<br>• `GRANT SELECT, INSERT, UPDATE (is_voided, voided_by_staff_id, void_reason, voided_at) ON "payments" TO asso_app_user;`<br>• Relies on PostgreSQL column-level grants. |
| **Audit & Forensic Integrity** | • 100% append-only event stream.<br>• The original payment row cannot be physically touched by any runtime operation.<br>• Void is a first-class event with its own audit identity, timestamp, and idempotency key. | • Modifies existing row in place.<br>• Requires triggers or extensive external audit logging to verify that `amount_paise` or `reference_id` were not tampered with during the `UPDATE`. |
| **Query Complexity** | • Calculation of $N$:<br>```sql<br>SELECT COALESCE(SUM(p.amount_paise), 0)<br>FROM payments p<br>LEFT JOIN payment_void_events v<br>  ON p.tenant_id = v.tenant_id<br>  AND p.outlet_id = v.outlet_id<br>  AND p.id = v.payment_id<br>WHERE p.bill_id = $billId AND v.id IS NULL;<br>```<br>• Efficiently backed by index on `payment_void_events (tenant_id, outlet_id, payment_id)`. | • Calculation of $N$:<br>```sql<br>SELECT COALESCE(SUM(amount_paise), 0)<br>FROM payments<br>WHERE bill_id = $billId AND is_voided = false;<br>```<br>• Simple filter query. |
| **Concurrency & Idempotency** | • Void idempotency enforced via `UNIQUE (tenant_id, outlet_id, idempotency_key)` on `payment_void_events`.<br>• Row-lock on `payments` (`FOR UPDATE`) prevents concurrent double voids. | • Void idempotency enforced via status check and idempotency key cache.<br>• Row-lock on `payments` (`FOR UPDATE`) required before executing `UPDATE`. |

#### Recommendation
**Approach A (`payment_void_events`) is strongly recommended.** It enforces true physical immutability at the PostgreSQL engine level, allows completely revoking `UPDATE` on the `payments` ledger from `asso_app_user`, and provides an unalterable forensic record consistent with the security standards established in Migration `0013`.

---

### 14.2 External Receipt Refunds & Entity Relationship (`bill_id` Nullability)

An `external_money_receipt` (DEC-049) is recorded when customer funds have been confirmed by a cashier or automated notification (EDC approval slip printed, UPI soundbox chime received), but the order submission timed out, network dropped, or system crashed before the order and its bill could be allocated in the database.

#### Entity Relationship Analysis
```mermaid
flowchart TD
    subgraph OrphanReceipt["External Money Receipt (Orphan Intake)"]
        EMR[external_money_receipts<br>status = 'Unresolved'<br>No Bill, No Order]
    end

    subgraph ResolutionA["Resolution Path A: Refund"]
        RR[refund_records<br>payment_id = NULL<br>external_receipt_id = EMR.id<br>bill_id = NULL]
    end

    subgraph ResolutionB["Resolution Path B: Order Replacement"]
        O[orders<br>funded_by_external_receipt_id = EMR.id]
        B[bills<br>Normal Session / Counter Bill]
        O --> B
    end

    EMR -->|Manager Resolves via Cash/UPI Refund| RR
    EMR -->|Manager Resolves via Exact Replacement| O
```

1. **`bill_id` Nullability on `refund_records`:**
   - When an unallocated external receipt is refunded (Resolution Path A), **no bill exists or ever existed** for that transaction.
   - If `refund_records.bill_id` were constrained as `NOT NULL`, recording a refund for an unallocated receipt would physically fail or require fabricating a "dummy" bill, corrupting gross sales reporting.
   - **Conclusion:** `refund_records.bill_id` **MUST be nullable (`UUID NULL`)**.
   - Database integrity check:
     ```sql
     CONSTRAINT chk_refund_records_source_integrity CHECK (
       -- Case 1: Standard refund against an existing bill payment
       (payment_id IS NOT NULL AND external_receipt_id IS NULL AND bill_id IS NOT NULL)
       OR
       -- Case 2: Refund of an unallocated external receipt (no bill)
       (payment_id IS NULL AND external_receipt_id IS NOT NULL AND bill_id IS NULL)
     )
     ```
2. **Once-Only Resolution Guard:**
   - To guarantee that an external receipt cannot fund both a refund and a replacement order:
     - In the resolution transaction, acquire a row-lock on `external_money_receipts` `WHERE id = $id FOR UPDATE`.
     - Verify `status = 'Unresolved'`.
     - Atomically update `status = 'Resolved'`, `resolution_kind = 'Refunded' | 'OrderReplacement'`, `resolved_by_staff_id = $staffId`, `resolved_at = NOW()`.
     - In the same commit:
       - If `resolution_kind = 'Refunded'`: Insert into `refund_records` referencing `external_receipt_id`. A unique index `UNIQUE (tenant_id, outlet_id, external_receipt_id)` physically prevents more than one refund record per receipt.
       - If `resolution_kind = 'OrderReplacement'`: Insert replacement order capturing exact item/price snapshots and recording `funded_by_external_receipt_id = receipt.id`. A unique constraint ensures that receipt cannot be reused for another order.

---

### 14.3 Duplicate Payment Reference Policies (DEC-054 & Q-023)

DEC-054 mandates that external card terminal and manually recorded UPI payments capture transaction reference IDs and implement duplicate-reference guards.

The initial proposal used a partial unique index:
```sql
UNIQUE (tenant_id, outlet_id, payment_method, reference_id)
WHERE (reference_id IS NOT NULL AND is_voided = false)
```

#### Risk Analysis of Allowing Voided References to be Reused
- **Operational Benefit:** If a cashier mistypes tender amount (e.g. ₹5,000 instead of ₹500 for UTR `430129482910`), voiding the incorrect payment frees the reference, allowing immediate re-entry with the correct amount on the same bill.
- **Defalcation / Fraud Exposure:** A cashier could record a valid customer UPI payment on Table 1, collect cash on Table 2, void the Table 1 record claiming an error, and re-enter the Table 1 UPI reference on Table 2, pocketing Table 2's cash.

#### Policy Options Comparison

| Policy Option | Uniqueness Scope | Operational Impact | Fraud Exposure |
|---|---|---|---|
| **Option 1: Permanent Uniqueness** | `UNIQUE (tenant_id, outlet_id, payment_method, reference_id)` unconditionally across all records. | High friction on data-entry typos: Cashier cannot re-enter reference without entering an amended string (e.g. `REF-CORR`) or routing through manager. | Zero reference recycling. Maximum forensic audit strength. |
| **Option 2: Active-Payment-Only (Partial Index)** | `UNIQUE (tenant_id, outlet_id, payment_method, reference_id) WHERE is_voided = false` (or `WHERE NOT EXISTS in payment_void_events`). | Low friction: Cashier voids mistake and immediately re-enters correct payment. | Moderate: Vulnerable to cross-table reference reuse unless voids require manager approval (SP-18). |
| **Option 3: Scope-Bounded Re-use (Registry)** | Dedicated `payment_reference_registry` table. Re-use of a reference is permitted **only on the same `bill_id`** as the voided payment; cross-bill re-use is permanently blocked. | Balanced: Cashier can correct typos on the active bill without friction; cross-table defalcation is physically blocked. | Minimal: Completely eliminates cross-order / cross-table reference recycling. |

**Status:** **Product Owner Selected: Option 3 — Scope-Bounded Reference Registry** (Selected in conversation 04 Nov 2026; repository evidence update pending).
- **Rationale:** Use a dedicated registry to govern external payment reference uniqueness; explicitly define uniqueness scope; support duplicate detection and controlled reference lifecycle; preserve tenant/outlet isolation; support future payment reconciliation and refund workflows.
- **Table Inventory & Phase Assignment Finding (Pending System Architect Review):**
  - Option 3 introduces a proposed dedicated table: `payment_reference_registry` (proposed Table 7).
  - The baseline Phase 2E.1 scope enumerates six (6) core ledger tables (`payments`, `payment_void_events`, `refund_records`, `bill_adjustments`, `external_money_receipts`, `external_receipt_resolution_events`).
  - *Phase Assignment Status:* System Architect review must evaluate whether `payment_reference_registry` DDL belongs in Phase 2E.1 (migration `0014`, expanding core tables to 7) or deferred to Phase 2E.2 (when payment intake and deduplication logic are implemented).
- **Unresolved Technical Details (Explicitly Open):** The registry's exact uniqueness key composition, retention period, and lifecycle/purging rules are not invented here and remain explicitly open for technical architecture review.
- Overall Phase 2E.1 authorization gate remains pending.

---

### 14.4 Business Date, Settlement Date, and Cross-Business-Day Settlements (B-09 & SP-17)

Dining establishments frequently operate across midnight and across operational business-day cutoffs. The distinction between bill opening, order placement, and settlement must be modeled rigorously:

1. **Temporal Fields Defined:**
   - **Bill Opening Business Date (`bills.business_date`):** The operational calendar date active at the moment the dining session or bill was opened (e.g., `2026-11-03`).
   - **Order Business Date (`orders.business_date`):** The business date allocated upon kitchen release (`Released`), matching the date active when food preparation was authorized.
   - **Actual Settlement Timestamp (`bills.closed_at`):** The wall-clock UTC timestamp when full payment was confirmed and the bill closed (e.g., `2026-11-04T01:45:00Z`).
   - **Settlement Business Date (`bills.settlement_business_date`):** The operational business date active at the moment of bill settlement.
2. **Cross-Business-Day Scenario Analysis:**
   - A party arrives at 22:30 on Nov 3 (Business Date = Nov 3). Orders are accepted and served on Nov 3.
   - The party stays past midnight / cutoff until 01:30 or 04:30 on Nov 4.
   - The bill is settled on Nov 4.
3. **Relationship with SP-17 (Business-Day Close & Reconciliation):**
   - In canonical records (`next-decision-sprint.md`), SP-17 remains an **Open Decision Sprint**.
   - Choice 17.1 (Day-Close Enforcement Model) defines competing alternatives: Option 17.1A (Strict Financial Close blocking day close on active exceptions/sessions) vs. Option 17.1B (Audited Operational Close with Carry-Forward).
   - **Neither carry-forward nor non-forced settlement is an approved policy.** They represent candidate proposals pending formal Product Owner + Finance/CA review.
   - If Option 17.1B is eventually selected:
     - Active open bills carry forward into the next operational day without artificial mutation.
     - Sales / production volume reports under the order's `business_date` (Nov 3).
     - Cash / tender settlement reports under the payment's `recorded_at` and `settlement_business_date` (Nov 4).
4. **Boundary Reminder (B-09):** The 04:00 business-day cutoff remains an open candidate under B-09. The current development fallback operates on local calendar date in outlet timezone with midnight reset. No new cutoff rule is introduced without explicit approval.

---

### 14.5 Bill Total and Adjustment Consistency Rules

To prevent financial drift, race conditions, and customer disputes, the following transaction rules govern bill totals:

1. **Recalculation Formula for $T$:**
   $$T = \sum \text{line\_subtotal\_paise of billable lines} + \sum \text{amount\_paise of approved adjustments} + \text{system\_round\_off\_paise}$$
   - Billable lines include all lines on non-cancelled, released orders bound to that bill.
   - Tax remains `0` under the confirmed development boundary.
2. **Zero-Silent-Alteration Invariant:**
   - Once a payable amount has been presented to a customer, or any tender ($N > 0$) has been recorded against a bill:
     - The system must **NEVER** silently alter $T$ or silently recalculate system round-off.
     - Any subsequent price reduction (e.g. food returned, guest dispute, goodwill discount) must be recorded as an explicit, audited entry in `bill_adjustments` with actor attribution, reason, and approval ID.
     - System round-off is locked once the first payment is recorded ($N > 0$).
3. **Discounts vs. Write-Offs vs. Cancelled Lines:**
   - **System Round-Off:** Automated, algorithmic odd-paise rounding to nearest rupee; no human approver; fully audited.
   - **Discretionary Discount:** Applied before settlement; requires `pos.discount.apply` permission; changes $T$.
   - **Walkout Write-Off:** Bill closure kind (`WrittenOff`) with recorded `written_off_amount_paise = T - N`. **Never reduces $T$ or the underlying taxable base.**
   - **Cancelled Unserved Lines:** Excluded from $T$ prior to document issue; not a discount or adjustment.
4. **Handling `CreditDue` ($N > T$):**
   - If payments exceed current liability (e.g. $N = 1000$, but item cancellation reduces $T$ to $800$), derived status is `CreditDue`.
   - **Settlement Invariant:** A bill in `CreditDue` **CANNOT be closed as `Settled`**.
   - The atomic close command must reject closure with `409 Conflict (credit_due_unresolved)` until the excess credit ($N - T$) is formally resolved via an authorized refund record or goodwill adjustment.

---

### 14.6 Cross-Domain Lock Ordering & Deadlock Analysis

A critical inspection of existing domain code in `services/api/src/domain/staff-order-service.ts` reveals a lock-ordering conflict with the proposed Phase 2E hierarchy:

#### Existing Code vs. Proposed Hierarchy
```mermaid
flowchart TD
    subgraph ExistingAccept["Existing acceptStaffOrderAtomic"]
        OA1[1. Lock orders FOR UPDATE]
        OA2[2. Lock table_sessions FOR UPDATE]
        OA3[3. Lock bills FOR UPDATE]
        OA1 --> OA2 --> OA3
    end

    subgraph ProposedHierarchy["Proposed Phase 2E Hierarchy"]
        PH1[1. Lock service_contexts FOR UPDATE]
        PH2[2. Lock table_sessions FOR UPDATE]
        PH3[3. Lock bills FOR UPDATE]
        PH4[4. Lock orders FOR UPDATE]
        PH1 --> PH2 --> PH3 --> PH4
    end
```

#### The Deadlock Scenario
1. **Transaction A (Staff Order Acceptance):**
   - Locks `orders` row $O_1$ `FOR UPDATE` (line 159).
   - Attempts to lock `table_sessions` row $S_1$ (line 259) or `bills` row $B_1$ (line 287).
2. **Transaction B (Concurrent Bill Settlement / Session Closure):**
   - Locks `table_sessions` row $S_1$ and `bills` row $B_1$ `FOR UPDATE`.
   - Queries and attempts to lock child `orders` rows ($O_1$) `FOR UPDATE` to verify that all orders are terminal before closing.
3. **Outcome:**
   - Transaction A holds $O_1$ and waits for $B_1$.
   - Transaction B holds $B_1$ and waits for $O_1$.
   - **PostgreSQL DEADLOCK:** One transaction is aborted with SQLSTATE `40P01`.

#### Harmonization Strategy for Phase 2E
To guarantee zero deadlocks across order acceptance, billing, and settlement:
- **Canonical Top-Down Rule:** All transactions must acquire locks strictly top-down:
  $$\text{service\_contexts} \longrightarrow \text{table\_sessions} \longrightarrow \text{bills} \longrightarrow \text{orders (sorted by UUID ASC)}$$
- **Refactoring Requirement for Phase 2E Implementation:**
  - In `acceptStaffOrderAtomic`, read the target order without a row-lock (or check status with read-committed snapshot).
  - Acquire row-locks in canonical order: lock `service_contexts` $\rightarrow$ lock `table_sessions` $\rightarrow$ lock `bills` $\rightarrow$ lock `orders` `WHERE id = $orderId FOR UPDATE`.
  - Re-validate order status after acquiring all locks.
  - This eliminates all circular lock waits across staff acceptance and session settlement.

---

### 14.7 Decision Register Reconciliation & Verification

All decision and question references cited throughout this discovery report have been reconciled against the authoritative repository registers (`open-questions-register.md`, `decision-status-register.md`, and `next-decision-sprint.md`):

| Referenced ID | Register Location | Canonical Topic | Current Status in Repository | Reconciled Findings |
|---|---|---|---|---|
| **Q-020** | `open-questions-register.md` (L62) | Payment hold initial duration and total cap | Open | Preserved candidate: 3m initial, 10m cap. |
| **Q-021** | `open-questions-register.md` (L63) | Partial payment during active hold | Open | Preserved candidate: `needs_manager_resolution` flag; suspend auto-expiry. |
| **Q-022** | `open-questions-register.md` (L64) | Cashier external-money receipt evidence | Open | Preserved candidate: terminal slip, soundbox confirmation, reporter staff ID. |
| **Q-023** | `open-questions-register.md` (L65) | Duplicate reference namespace & verification | Product Owner Selected (Option 3 — Evidence Pending) | PO selected Option 3 (Scope-Bounded Reference Registry) in conversation; exact key, retention, and lifecycle open. |
| **Q-024** | `open-questions-register.md` (L66) | Refund & void authorization / cashier window | Partially Answered | Framework approved under SP-18; specific thresholds, roles, and cashier window open. |
| **Q-025** | `open-questions-register.md` (L67) | Daily exception report audience | Open | Preserved candidate: Business Owner and Outlet Managers. |
| **Q-026** | `open-questions-register.md` (L68) | Unpaid handover override mechanism | Open | Preserved candidate: manager re-authentication and audit log. |
| **Q-081** | `open-questions-register.md` (L120) | Idempotency key concurrency & 24h TTL | Open | Technical provenance from PRD/DEC-039 documented; formal approval remains open. |
| **Q-082** | `open-questions-register.md` (L121) | Approval atomic execution without drift | Open | Reconciled in §14.5: lock bill `FOR UPDATE`, revalidate snapshot against active balance. |
| **Q-083** | `open-questions-register.md` (L122) | Monetary threshold comparison precision | Open | Absolute requested price vs. previous price on removal documented; policy remains open. |
| **B-01** | `decision-status-register.md` (L154) | Statutory GST, invoice types, rounding | Open — Blocked | Tax calculation disabled (`tax_paise = 0`) across Phase 2E. |
| **B-07** | `decision-status-register.md` (L160) | Financial controls, holds, void/refund | Open — Blocked | Generic SP-18 framework used with configurable thresholds. |
| **B-09** | `decision-status-register.md` (L162) | Order numbering cutoff & invoice numbering | Open — Blocked | 04:00 cutoff open; dev fallback (midnight reset) preserved. |
| **KG-01** | `open-questions-register.md` (L138) | Cashier void window vs. tax document timing | Open — Blocked | Preserved: voids operate as internal data-entry corrections while tax disabled. |
| **KG-04** | `AGENTS.md` §10 | GST profiles, rates, inclusivity | Open — Blocked | Tax calculation disabled across Phase 2E. |
| **SP-17** | `next-decision-sprint.md` (L8652) | Business-day close, reconciliation, exceptions | Open Sprint | Open: Choice 17.1 (Strict vs Carry-Forward) and Choice 17.3 pending PO & Finance/CA approval. Neither carry-forward nor non-forced settlement is formally approved. |

---

## 15. Phase 2E.0.2.1 Financial Ledger Integrity & Final Consistency Corrections

This section completes the final architecture consistency review of Phase 2E prior to the authoring of database migrations or domain implementation code.

### 15.1 External Receipt Resolution Immutability & Atomicity

The recording and resolution of an `external_money_receipt` (DEC-049) must reconcile financial ledger immutability with concurrency control:

#### 15.1.1 Architectural Comparison

| Dimension | Option A: In-Place Status Transition on `external_money_receipts` | Option B: Separate Append-Only `external_receipt_resolution_events` Ledger |
|---|---|---|
| **Data Model** | `external_money_receipts` table includes mutable columns: `status` ('Unresolved', 'Resolved'), `resolution_kind` ('Refunded', 'OrderReplacement'), `refund_record_id`, `replacement_order_id`, `resolved_by_staff_id`, `resolved_at`. | • `external_money_receipts`: purely immutable capture ledger `(id, tenant_id, outlet_id, payment_method, amount_paise, reference_id, reported_by_staff_id, created_at)`<br>• `external_receipt_resolution_events`: separate append-only resolution ledger `(id, tenant_id, outlet_id, external_receipt_id, resolution_kind, refund_record_id, replacement_order_id, resolved_by_staff_id, idempotency_key, created_at)` |
| **Database Privileges** | Requires granting `UPDATE` on `external_money_receipts` to runtime role `asso_app_user`. | **Zero `UPDATE` privilege required.** `asso_app_user` is granted `SELECT, INSERT` ONLY on both tables. `UPDATE` and `DELETE` are completely revoked. |
| **Atomicity & Engine Constraints** | Atomicity enforced via conditional `UPDATE ... WHERE id = $id AND status = 'Unresolved'`. | Enforced by a PostgreSQL engine-level constraint: `UNIQUE (tenant_id, outlet_id, external_receipt_id)` on `external_receipt_resolution_events`. |
| **Concurrent Resolution Attempts** | Second concurrent transaction executes `UPDATE` on 0 rows and must be detected and rejected at the application level. | Second concurrent transaction attempts `INSERT` with duplicate `external_receipt_id` and is physically aborted by the database unique index (SQLSTATE `23505`). |
| **Double-Resolution Prevention** | Requires application check on mutable `status` column. | Physically impossible: an external receipt can have at most one resolution event row in the database, preventing it from ever being both refunded and used for an order replacement. |
| **Row-Level Security (RLS)** | Standard tenant check on `external_money_receipts`. | Both tables have tenant RLS enabled; composite foreign key `(tenant_id, outlet_id, external_receipt_id)` guarantees zero cross-tenant resolution leakage. |

**Target Recommendation:**  
**Option B (`external_receipt_resolution_events`) is strongly recommended.** It preserves 100% append-only ledger semantics across all financial intake and resolution workflows, eliminates `UPDATE` privileges from runtime application users across the entire financial schema, and relies on PostgreSQL unique constraints for absolute race-condition elimination.

#### 15.1.2 Exact Transaction Boundaries for External Receipt Resolution

To prevent partial state commits or orphaned financial mutations, the resolution of an external receipt must execute within an explicit, single ACID transaction boundary using concrete, type-safe target foreign keys rather than an unenforceable polymorphic column:

##### Boundary A: Physical Refund of an External Receipt
An external receipt representing an unallocated customer payment (e.g. late UPI confirmation after timeout) is resolved by returning physical funds:
1. **Transaction Operations (All Commit Atomically):**
   - Acquire exclusive row lock on `external_money_receipts`:
     `SELECT id, tenant_id, outlet_id, amount_paise FROM external_money_receipts WHERE id = $receiptId AND tenant_id = $tenantId FOR UPDATE;`
   - Verify non-existence of prior resolution:
     Assert no row exists in `external_receipt_resolution_events WHERE external_receipt_id = $receiptId`.
   - Insert into `refund_records`:
     `(id, tenant_id, outlet_id, payment_id = NULL, external_receipt_id = $receiptId, bill_id = NULL, amount_paise = receipt.amount_paise, reason = $reason, staff_id = $staffId, idempotency_key = $idempotencyKey, created_at = NOW())`
   - Insert into `external_receipt_resolution_events`:
     `(id, tenant_id, outlet_id, external_receipt_id = $receiptId, resolution_kind = 'Refunded', refund_record_id = refund_record.id, replacement_order_id = NULL, resolved_by_staff_id = $staffId, idempotency_key = $idempotencyKey, created_at = NOW())`
   - Insert into `role_audit_logs` recording the resolution actor, receipt ID, refund amount, and reason.
2. **Database Engine Constraints & Composite Foreign Keys:**
   - `external_receipt_resolution_events`:
     `FOREIGN KEY (tenant_id, outlet_id, external_receipt_id) REFERENCES external_money_receipts(tenant_id, outlet_id, id)`
     `FOREIGN KEY (tenant_id, outlet_id, refund_record_id) REFERENCES refund_records(tenant_id, outlet_id, id)`
     `FOREIGN KEY (tenant_id, outlet_id, replacement_order_id) REFERENCES orders(tenant_id, outlet_id, id)`
     `CONSTRAINT chk_resolution_target_populated CHECK ((refund_record_id IS NOT NULL AND replacement_order_id IS NULL) OR (refund_record_id IS NULL AND replacement_order_id IS NOT NULL))`
     `CONSTRAINT chk_resolution_kind_match CHECK ((resolution_kind = 'Refunded' AND refund_record_id IS NOT NULL AND replacement_order_id IS NULL) OR (resolution_kind = 'OrderReplacement' AND replacement_order_id IS NOT NULL AND refund_record_id IS NULL))`
     `CONSTRAINT uq_external_receipt_resolution UNIQUE (tenant_id, outlet_id, external_receipt_id)` *(Note: Reconciled under Option 3B for multiple partial refunds; see §15.3.3)*
   - `refund_records`:
     `FOREIGN KEY (tenant_id, outlet_id, external_receipt_id) REFERENCES external_money_receipts(tenant_id, outlet_id, id)`
     `CONSTRAINT chk_refund_records_source_integrity CHECK ((payment_id IS NOT NULL AND external_receipt_id IS NULL AND bill_id IS NOT NULL) OR (payment_id IS NULL AND external_receipt_id IS NOT NULL AND bill_id IS NULL))`
3. **Concurrent Resolution Behavior (Option 3B Reconciliation):**
   - Under Option 3B (multiple partial refunds), concurrent operations serialize on `SELECT ... FROM external_money_receipts WHERE id = $receiptId FOR UPDATE`.
   - Each transaction transactionally validates cumulative refunds: `COALESCE(SUM(amount_paise), 0) + $new_amount <= receipt.amount_paise`.
   - The unique constraint `uq_external_receipt_resolution` on `(tenant_id, outlet_id, external_receipt_id)` was designed for single full resolution (Option 3A) and conflicts with recording multiple partial refund events. Design alternatives (Alternative 1A Multi-Event Ledger vs 1B Two-Tier Terminal Event vs 1C Sequenced Events) are detailed in §15.3.3 for System Architect review.
4. **Rollback Behavior:**
   - If refund disbursement logging, audit logging, or network transport fails, the transaction issues a full `ROLLBACK`. Zero rows are inserted into `external_receipt_resolution_events` or `refund_records`. The receipt remains strictly unresolved.

##### Boundary B: Exact-Snapshot Replacement Order
An external receipt is resolved by fulfilling the original items the customer paid for:
1. **Transaction Operations (All Commit Atomically):**
   - Acquire row lock on `external_money_receipts` `FOR UPDATE`.
   - Verify non-existence of prior resolution in `external_receipt_resolution_events`.
   - Create replacement order in `orders` (`status = 'Released'`, `order_type = 'DineIn'` or `'Takeaway'`) and copy lines into `order_lines` using the exact placement snapshot.
   - Attach order to active table session / bill (or generate new counter bill).
   - Insert into `payments` linked to the bill with `amount_paise = receipt.amount_paise`, `payment_method = receipt.payment_method`, `reference_id = receipt.reference_id`.
   - Insert into `external_receipt_resolution_events`:
     `(tenant_id, outlet_id, external_receipt_id = $receiptId, resolution_kind = 'OrderReplacement', refund_record_id = NULL, replacement_order_id = new_order.id, resolved_by_staff_id = $staffId, idempotency_key = $idempotencyKey, created_at = NOW())`
   - Insert into `role_audit_logs`.
2. **Database Engine Constraints:**
   - Composite foreign key linking `external_receipt_resolution_events(tenant_id, outlet_id, replacement_order_id)` to `orders(tenant_id, outlet_id, id)`.
   - Unique constraint `uq_external_receipt_resolution` physically prohibits the receipt from ever funding a second order or refund.
3. **Rollback Behavior:**
   - If item validation, bill attachment, payment creation, or daily order number counter allocation fails, the entire transaction rolls back. The replacement order is not created, no payment is credited, and the receipt remains unresolved.

---

### 15.2 CreditDue Resolution Semantics

When derived payment status reaches `CreditDue` ($N > T$, where net valid payments exceed the current adjusted bill total), the bill liability has been over-satisfied. The system must define how this excess credit can be legitimately cleared.

#### 15.2.1 Semantic Analysis of Resolution Paths

```mermaid
flowchart TD
    CD[Bill State: CreditDue<br>N > T, Excess = N - T] --> C1{Resolution Strategy}
    C1 -->|Path 1: Physical Refund| PR[refund_records entry<br>Reduces N by Excess<br>N becomes equal to T]
    C1 -->|Path 2: Reversal of Erroneous Tender| PV[payment_void_events entry<br>Removes erroneous payment from N<br>N becomes equal to T]
    C1 -->|Path 3: Discretionary / Tip Adjustment| BA[bill_adjustments entry<br>Increases T by Excess<br>T becomes equal to N]
    
    PR --> S[Bill State: Paid<br>N == T -> Eligible for Clean Settlement]
    PV --> S
    BA --> S
```

1. **Path 1: Physical Refund of Excess Tender (`refund_records`):**
   - Money actually returned to customer outside ASSO (cash handed over or UPI sent).
   - A `refund_record` is inserted linked to the bill payment.
   - **Financial Impact:** Reduces $N$. Net money decreases to match $T$ ($N = T$).
2. **Path 2: Reversal or Correction of Erroneous Tender (`payment_void_events`):**
   - Used when excess tender was a cashier data-entry typo (e.g., entered ₹10,000 instead of ₹1,000 for a ₹1,000 bill).
   - Payment void event is inserted, neutralizing the mistaken record. True payment (₹1,000) is re-entered.
   - **Financial Impact:** Restores accurate $N$. Net money matches $T$ ($N = T$).
3. **Path 3: Goodwill or Discretionary Bill Adjustment (`bill_adjustments`):**
   - *Can an adjustment legitimately resolve `CreditDue` without returning money?*
   - Adjustments modify $T$, never $N$. Therefore, to resolve $N > T$ through a bill adjustment, the adjustment must **INCREASE $T$** (e.g. adding an authorized ₹200 fee, tip, or round-up charge to bring $T$ up to $N$).
   - A discount adjustment *reduces* $T$, which would widen the credit gap ($N \gg T$) and is invalid for resolving `CreditDue`.

#### 15.2.2 Required Product Owner Decision
The Product Owner must select between the following operational policies:
- **Option 2A (Strict Refund / Void Only — Recommended Default):** `CreditDue` can **ONLY** be resolved by physically returning excess funds via `refund_records` or voiding an erroneous tender via `payment_void_events`. An adjustment cannot artificially inflate $T$ to clear credit.
- **Option 2B (Gratuity / Unclaimed Change Adjustment):** If a customer explicitly tells staff to "keep the change" or abandons an overpayment, staff may record an explicit `bill_adjustments` entry of type `DiscretionaryGratuity` or `UnclaimedBalance` that increases $T$ to match $N$, requiring manager re-authentication and audit logging.

**Status:** Retained as an **OPEN product decision** awaiting Product Owner confirmation.

---

### 15.3 Source-Aware Refund Accounting & Void Invariants

Refunds must be tracked with strict source provenance to ensure mathematical correctness and prevent cross-bill financial contamination.

#### 15.3.1 Calculation Rules & Cross-Bill Bleed Prevention Proof

1. **Refunds Linked to Bill Payments ($P$):**
   - For any payment $P_i$ attached to bill $B$:
     $$\text{CumulativeRefunds}(P_i) = \sum_{r \in \text{refund\_records}, r.\text{payment\_id} = P_i.\text{id}} r.\text{amount\_paise}$$
     $$\text{EligibleRefund}(P_i) = P_i.\text{amount\_paise} - \text{CumulativeRefunds}(P_i)$$
   - **Validation Rules:**
     - A new refund on $P_i$ must satisfy: $\text{refund.amount\_paise} \le \text{EligibleRefund}(P_i)$.
     - Multiple partial refunds against a single payment are valid as long as cumulative refunds do not exceed $P_i.\text{amount\_paise}$.
     - **Voided Payment Rejection:** If $P_i$ has a matching record in `payment_void_events`, it contributes $0$ to $N$ and has $\text{EligibleRefund}(P_i) = 0$. Attempting to refund a voided payment fails closed with `409 Conflict (payment_already_voided)`.
2. **Refunds Linked to External Receipts ($EMR$):**
   - For an unallocated external receipt $EMR_j$:
     $$\text{EligibleRefund}(EMR_j) = EMR_j.\text{amount\_paise}$$
3. **Cross-Bill Bleed Prevention Proof:**
   - Bill Net Valid Money ($N_B$) is computed strictly via:
     $$N_B = \sum_{p \in \text{payments}(B), p \notin \text{voids}} p.\text{amount\_paise} - \sum_{r \in \text{refund\_records}(B)} r.\text{amount\_paise}$$
   - Any query calculating $N_B$ filters strictly on `WHERE bill_id = $B.id`.
   - By schema check constraint `chk_refund_records_source_integrity`:
     $$\text{external\_receipt\_id IS NOT NULL} \implies \text{bill\_id IS NULL}$$
   - **Mathematical Guarantee:** An orphan external receipt refund has `bill_id = NULL`. It is physically excluded from every bill's $N_B$ calculation and **cannot alter, reduce, or bleed into any bill's net valid money**.

#### 15.3.2 Payment Void After Partial Refund (Defect & Invariant Analysis)

Consider the following concrete scenario:
- Customer settles a ₹1,000 bill with a ₹1,000 Cash payment ($P_1$).
- A dispute occurs; manager authorizes a ₹200 partial cash refund ($R_1$), linked to $P_1$. Net valid money is $N = 1,000 - 200 = ₹800$.
- Subsequently, a cashier attempts to void payment $P_1$ (e.g. claiming it was recorded in error).

##### The Accounting Defect in Naive Void Logic
If the system naively records a `payment_void_event` for $P_1$, the net money formula excludes $P_1$ from valid payments while continuing to deduct $R_1$:
$$N = \sum_{p \notin \text{voids}} p - \sum r = 0 - 200 = -200\text{ paise (-₹200)}$$
This produces **negative net valid money** on the bill. The refund was funded by real cash collected under $P_1$; voiding $P_1$ retroactively asserts that the ₹1,000 was never received, making the ₹200 refund an unbacked outflow.

##### Consistent Invariant Specification (Recommended Default for Evaluation)
To prevent negative net cash anomalies and preserve double-entry integrity:
1. **Ordinary Void Blocked by Existing Refunds:** A payment with any recorded refund cannot be voided through the standard cashier data-entry correction workflow.
   - Check: `NOT EXISTS (SELECT 1 FROM refund_records WHERE payment_id = $paymentId)`
   - Violation throws: `409 Conflict (payment_has_associated_refunds)`.
2. **Void Pre-Condition:** A `payment_void_events` record can be created ONLY if zero refunds exist against that payment.
3. **Refunds Blocked on Voided Payments:** A refund cannot be recorded against an already-voided payment (`EligibleRefund = 0`).
4. **Exceptional Correction Workflow:** If a payment with prior refunds was genuinely recorded erroneously (e.g., wrong tender type recorded), correcting it cannot be done via a simple void. It requires a separately authorized exceptional workflow (e.g. dual-control manager adjustment with formal reason code and debit/credit ledger notes) to maintain a complete, unbroken audit trail.

**Status:** **Product Owner Selected: Option 4A (Strict Void-After-Refund Invariant)** (Selected in conversation 04 Nov 2026; repository evidence update pending).
- **Required Financial Invariants:**
  1. A payment with any associated completed refund cannot subsequently be voided.
  2. A voided payment cannot subsequently receive a refund.
  3. A payment void operation must verify that no associated refund exists.
  4. A refund operation must verify that the source payment has not been voided.
  5. These checks must be concurrency-safe and enforced transactionally.
  6. Exceptional financial corrections must use a separate, explicitly authorized corrective workflow.
  7. Payment, void, and refund records must preserve their audit history.
- **Unresolved Technical Details (Explicitly Open):** Specific SQL constraints, triggers, lock ordering beyond the documented Phase 2E hierarchy, exception-handling implementation, and additional financial permissions/role mappings remain explicitly open for Architecture and Security review. Overall Phase 2E.1 authorization gate remains pending.

#### 15.3.3 External Receipt Refund Granularity (Single Full vs. Multiple Partial)

The discovery document previously proposed a unique constraint on external receipt refunds:
`UNIQUE (tenant_id, outlet_id, external_receipt_id)` on `refund_records`.

##### Consequence of the Unique Constraint
- Under this constraint, exactly **one** refund record can ever exist in the database for any given `external_receipt_id`.
- **Direct Consequence:** This enforces **one full refund** per external receipt, where the refund amount must equal the original receipt amount (`refund.amount_paise == external_receipt.amount_paise`). Partial refunds against external receipts are physically impossible under this constraint model.

##### Architectural Alternatives
1. **Option 3A: Single Full Refund Only (Recommended Default):**
   - An external receipt represents a discrete, unallocated payment event (e.g., customer paid ₹500 via UPI at the counter).
   - Resolution is binary: either the full ₹500 is refunded to the customer, or a replacement order for ₹500 is created.
   - Enforced by: `UNIQUE (tenant_id, outlet_id, external_receipt_id)` on both `external_receipt_resolution_events` and `refund_records`.
2. **Option 3B: Multiple Partial Refunds Supported:**
   - Allows an external receipt of ₹1,000 to be refunded in installments (e.g. ₹600 cash today, ₹400 bank transfer tomorrow).
   - Requires removing the single-record unique constraint from `refund_records`.
   - Requires an aggregate validation lock: `SUM(refund_records.amount_paise) <= external_money_receipts.amount_paise`.
   - Requires `external_receipt_resolution_events` to record an explicit completion kind (`FullyRefunded` vs `PartiallyRefundedClosed`).

**Status:** **Product Owner Selected: Option 3B (Multiple Partial Refunds Supported)** (Selected in conversation 04 Nov 2026; repository evidence update pending).
- Enforces aggregate refunds not exceeding original receipt amount ($\sum \text{refunds} \le \text{receipt.amount\_paise}$).
- Requires receipt-level row locking (`FOR UPDATE` on `external_money_receipts`) and transactional aggregate validation.
- Preserves atomicity between refund records and receipt resolution events.
- Prevents concurrent requests from producing over-refunds.
- Overall Phase 2E.1 authorization gate remains pending.

##### Design Consistency Reconciliation: Resolution Event Uniqueness vs. Option 3B
- **Conflict Identified:** The baseline resolution architecture defined `CONSTRAINT uq_external_receipt_resolution UNIQUE (tenant_id, outlet_id, external_receipt_id)` on `external_receipt_resolution_events` under the assumption of single full resolution (Option 3A). Because Option 3B allows an external receipt of ₹1,000 to be refunded across multiple disbursements (e.g. ₹400 today, ₹300 tomorrow), each partial refund must be committed atomically with an audit/resolution event. Under the single-event unique constraint, any subsequent partial refund fails with SQLSTATE `23505 (unique_violation)`.
- **Technically Viable Design Alternatives for System Architect Review:**
  1. **Alternative 1A: Multi-Event Allocation Ledger (Per-Disbursement Event Tracking):**
     - Remove `UNIQUE (tenant_id, outlet_id, external_receipt_id)` from `external_receipt_resolution_events`.
     - Enforce target uniqueness via `UNIQUE (tenant_id, outlet_id, refund_record_id)` and `UNIQUE (tenant_id, outlet_id, replacement_order_id)`.
     - Add partial unique index: `CREATE UNIQUE INDEX uq_ext_receipt_replacement ON external_receipt_resolution_events (tenant_id, outlet_id, external_receipt_id) WHERE resolution_kind = 'OrderReplacement';`
     - Aggregate cap and concurrency are enforced strictly by row-locking `external_money_receipts` `FOR UPDATE` during every partial refund and checking `COALESCE(SUM(amount_paise), 0) + $new_amount <= receipt.amount_paise`.
  2. **Alternative 1B: Two-Tier Ledger (Disbursement Records in `refund_records` + Terminal Closure Event):**
     - Partial refunds are recorded directly in `refund_records` (which already carries `external_receipt_id`, `amount_paise`, `staff_id`, `created_at`, `idempotency_key`).
     - `external_receipt_resolution_events` retains `UNIQUE (tenant_id, outlet_id, external_receipt_id)` but serves exclusively as the final terminal closure event (`FullyRefunded`, `PartiallyRefundedClosed`, or `OrderReplacement`).
     - *Tradeoff:* Intermediate partial refunds do not produce an `external_receipt_resolution_events` row; their audit trail resides in `refund_records` and `role_audit_logs`.
  3. **Alternative 1C: Sequenced Allocation Events:**
     - Add `resolution_sequence INT NOT NULL` to `external_receipt_resolution_events`.
     - Enforce `UNIQUE (tenant_id, outlet_id, external_receipt_id, resolution_sequence)`.
     - Incremented sequentially under receipt row lock.
- **Interaction with OrderReplacement Path (Product Owner Decision: Policy A.1):**
  - **Selected Policy:** **Policy A.1 — Strict Mutual Exclusivity**
  - **Status:** **Product Owner Selected (Evidence Pending)**
  - **Path A — Partial Refunds:**
    - Multiple partial refunds are permitted against one external receipt.
    - Aggregate refunds must never exceed the original receipt amount ($\sum \text{refunds} \le \text{receipt.amount\_paise}$).
    - Once the first refund is successfully issued, the receipt is permanently in the refund-resolution path.
    - No replacement order may subsequently be created against that receipt.
  - **Path B — Replacement Order:**
    - An unresolved external receipt may fund one exact-snapshot replacement order.
    - Once the replacement order is successfully created and committed, no refunds may subsequently be issued against that receipt.
    - No second replacement order may be created against the same receipt.
  - **Mutual Exclusivity Invariant:**
    - A receipt must never combine:
      - One or more partial refund disbursements; and
      - A replacement order.
    - The receipt must follow exactly one resolution path.
  - **Mandatory Transactional & Concurrency Requirements:**
    1. The external receipt must be locked before evaluating its resolution state (`FOR UPDATE` on `external_money_receipts`).
    2. The transaction must verify that the receipt has not entered the incompatible resolution path.
    3. Refund creation and replacement-order creation must perform their checks and mutations transactionally.
    4. Concurrent refund and replacement requests must not allow both paths to succeed.
    5. All successful mutations and their corresponding resolution events must commit atomically.
    6. Failed transactions must leave no partial financial mutation or resolution event (atomic rollback).
    7. Preserve Alternative 1A — Multi-Event Allocation Ledger.
    8. Preserve Option 3B aggregate refund validation.
    9. Preserve the strict void-after-refund invariant (Option 4A).
  - **Architectural Lock Hierarchy Determination (RESOLVED):**
    - The System Architect completed the Supplemental Review (`docs/architecture/phase-2e-system-architect-review.md` §2.4), formally establishing the unified canonical lock hierarchy:
      $$\mathbf{external\_money\_receipts} \longrightarrow \mathbf{service\_contexts} \longrightarrow \mathbf{table\_sessions} \longrightarrow \mathbf{bills} \longrightarrow \mathbf{orders\ (sorted\ by\ UUID\ ASC)}$$
    - *Path A (Refunds):* Acquires row lock on `external_money_receipts` only (`SELECT ... FOR UPDATE`); touches zero operational dining or session resources.
    - *Path B (Replacement Orders):* Acquires `external_money_receipts` row lock FIRST, verifies Policy A.1 incompatibility, then acquires operational context/session locks strictly in top-down sequence.
    - *Deadlock Prevention:* Deadlocks eliminated via strict unidirectional lock rank ordering. Operational workflows (`acceptStaffOrderAtomic`, `settleBillAtomic`) never touch or wait on `external_money_receipts`.
    - *CTS Scenarios:* Mandates automated concurrency tests CTS-01 through CTS-05 for Phase 2E.4.
    - *Gating:* Confirms this determination does not block Phase 2E.1 schema migrations, and governs Phase 2E.4 service implementation.

---

### 15.4 Lock-Order Refactoring & Cancellation Compatibility

To eliminate deadlock hazards while preserving all existing business invariants, `acceptStaffOrderAtomic` and related transactional paths must align with a single canonical lock hierarchy.

#### 15.4.1 Invariants to Preserve During Refactoring
1. **Atomic Order Acceptance:** Transition from `AwaitingStaffAcceptance` to `Released` commits in one ACID transaction.
2. **Single Open Session per Context:** Enforced via `service_contexts` row lock and partial unique index on `table_sessions`.
3. **Single Accumulating Bill per Session:** Enforced via `table_sessions` row lock and `bills` row lock.
4. **Business-Date & Order-Number Allocation:** Atomic sequential numbering (#001) via `outlet_order_counters`.
5. **Idempotency:** Idempotent replay for already-released orders.
6. **Availability Validation:** Pre-release item availability and price snapshotting preserved.
7. **Audit Atomicity:** Atomic commit to `role_audit_logs`.

#### 15.4.2 Harmonized Top-Down Lock Sequence & Step-by-Step Execution

The canonical top-down lock hierarchy applies across all operational and financial intake write paths:
$$\mathbf{external\_money\_receipts} \longrightarrow \mathbf{service\_contexts} \longrightarrow \mathbf{table\_sessions} \longrightarrow \mathbf{bills} \longrightarrow \mathbf{orders\ (sorted\ by\ UUID\ ASC)}$$

For standard dine-in or takeaway staff order acceptance (`acceptStaffOrderAtomic`), execution operates in ranks 1 to 4 (`service_contexts → table_sessions → bills → orders`), completely bypassing `external_money_receipts`. For intake-funded replacement orders (Path B), execution starts at rank 0 by locking `external_money_receipts` `FOR UPDATE` before proceeding through ranks 1 to 4:

```
Harmonized Top-Down Lock Sequence (Standard Acceptance):
  Step 1: Read order (Read-committed snapshot; NO row lock)
            │
            ▼
  Step 2: Lock service_contexts FOR UPDATE (Serializes context access)
            │
            ▼
  Step 3: Lock table_sessions FOR UPDATE (Serializes active session)
            │
            ▼
  Step 4: Lock bills FOR UPDATE (Serializes active bill liability)
            │
            ▼
  Step 5: Lock orders FOR UPDATE (Serializes target order & revalidates status)
            │
            ▼
  Step 6: Upsert outlet_order_counters (Allocates daily sequential number)
            │
            ▼
  Step 7: Update bills & Update orders & Insert role_audit_logs (Single ACID Commit)
```

1. **Step 1 (Non-Locking Inspection):** Read target order by `orderId` and `tenantId`. Extract `outlet_id`, `context_id`, and `status`. If `status === 'Released'`, perform idempotent return.
2. **Step 2 (Context Lock):** `SELECT id, context_generation FROM service_contexts WHERE id = $contextId AND tenant_id = $tenantId AND outlet_id = $outletId FOR UPDATE;`
3. **Step 3 (Session Lock / Creation):** `SELECT id, status FROM table_sessions WHERE context_id = $contextId AND status = 'Open' FOR UPDATE;` If none exists, insert new `Open` session.
4. **Step 4 (Bill Lock / Creation):** `SELECT id, subtotal_paise, tax_paise, total_payable_paise FROM bills WHERE session_id = $sessionId AND status = 'Open' FOR UPDATE;` If none exists, insert new `Open` bill.
5. **Step 5 (Order Lock & State Guard):** `SELECT id, status, total_paise FROM orders WHERE id = $orderId FOR UPDATE;`
   - **Re-validation:** Assert `order.status === 'AwaitingStaffAcceptance'`. If status modified concurrently while acquiring parent locks, abort cleanly with `409 Conflict`.
6. **Step 6 (Number Allocation):** Upsert into `outlet_order_counters` for local business date.
7. **Step 7 (Atomic State Commit):** Update `bills` subtotal/total, update `orders` status to `Released` with assigned bill/session IDs, and write audit log.

#### 15.4.3 Cancellation and Lock-Order Compatibility Analysis

Inspection of the Phase 2D.1 order cancellation implementation (`cancelStaffOrderOperation` in `services/api/src/domain/staff-order-service.ts`, lines 390–506) confirms the following exact behavior:

1. **Lock Sequence in Cancellation:**
   - Step 1: Acquires a row lock on the target order ONLY:
     `SELECT id, tenant_id, outlet_id, status, subtotal_paise, tax_paise, total_paise, daily_order_number, bill_id, session_id FROM orders WHERE id = $orderId AND tenant_id = $tenantId FOR UPDATE;`
   - Step 2: Evaluates financial safety invariant:
     `if (order.bill_id !== null || order.session_id !== null) throw DomainError('cancellation_requires_billing_resolution', 409);`
   - Step 3: Evaluates lifecycle eligibility (`status === 'AwaitingStaffAcceptance'`).
   - Step 4: Updates `orders` status to `Cancelled` and inserts into `role_audit_logs`.
   - Step 5: Commits transaction.
2. **Context, Session, and Bill Locks:**
   - `cancelStaffOrderOperation` acquires **ZERO locks** on `service_contexts`, `table_sessions`, or `bills`.
   - If an order is already attached to a bill or session, it immediately throws `409 Conflict` without requesting any parent locks.
3. **Circular Wait (Deadlock) Analysis:**
   - In PostgreSQL, a deadlock (`SQLSTATE 40P01`) occurs if and only if two or more transactions form a cycle in the lock wait graph (e.g. Transaction 1 holds Resource $X$ and waits for Resource $Y$; Transaction 2 holds Resource $Y$ and waits for Resource $X$).
   - `cancelStaffOrderOperation` acquires exactly **one** database resource (`orders` row $O_1$) and **never requests any subsequent locks** before committing.
   - Therefore, `cancelStaffOrderOperation` **CANNOT participate in a circular wait** with `acceptStaffOrderAtomic`, bill settlement, or session closure:
     - If Transaction A (`acceptStaffOrderAtomic`) holds `bills` $B_1$ and attempts to lock `orders` $O_1$:
     - If Transaction B (`cancelStaffOrderOperation`) currently holds `orders` $O_1$, Transaction B does not wait for $B_1$. Transaction B updates $O_1$ to `Cancelled` and commits immediately.
     - Transaction A unblocks, acquires $O_1$, detects `order.status === 'Cancelled'`, and fails closed with `409 Conflict (order_not_in_acceptance_state)`.
     - Zero circular waits occur.
4. **Future Phase Warning (Post-Acceptance Cancellations):**
   - If a future phase implements cancellation of orders that are *already attached* to a bill (`bill_id IS NOT NULL`), modifying the bill from the cancellation path *would* require locking `bills`.
   - If implemented naively by locking `orders` then `bills`, it would directly conflict with settlement (`bills` then `orders`), causing deadlocks.
   - **Architectural Constraint for Future Phases:** Any post-acceptance cancellation that mutates bill liability MUST acquire locks strictly in top-down canonical order: `table_sessions` $\rightarrow$ `bills` $\rightarrow$ `orders`.

#### 15.4.4 Concurrency Test Plan for Phase 2E Integration

| Test Scenario | Concurrent Operations Issued | Expected Invariant Outcome |
|---|---|---|
| **Scenario 1: Parallel Order Acceptances** | Two staff members simultaneously accept Order 1 and Order 2 for the same table. | Both transactions acquire locks in identical top-down order. One transaction commits first, attaching Order 1 to Bill $B_1$; second transaction attaches Order 2 to $B_1$. Zero duplicate sessions, zero duplicate bills, zero deadlocks. |
| **Scenario 2: Acceptance Concurrent with Settlement** | Staff A accepts Order 2 on Table 1 while Staff B settles Bill $B_1$ on Table 1. | Staff B locks `bills` and `orders`. Staff A waits on `table_sessions` / `bills`. If Staff B settles and closes Bill $B_1$, Staff A unblocks, detects bill is closed, and either attaches to a new session or fails closed with `409 Conflict`. Zero deadlocks. |
| **Scenario 3: Acceptance Concurrent with Session Closure** | Staff A accepts incoming QR order while Staff B triggers table turnover / session close. | Session close locks `service_contexts`. Staff A waits on `service_contexts`. Session close verifies all pending orders by context generation; if Staff A's order is pending, session close is rejected with `409 Conflict`. Zero deadlocks. |
| **Scenario 4: Cancellation Concurrent with Acceptance** | Staff A accepts order while Staff B or customer cancels the same order. | Transaction acquiring order lock revalidates status; winning transaction commits, losing transaction fails with `409 order_not_in_acceptance_state`. Zero deadlocks. |

---

### 15.5 Canonical Decision Register Reconciliation & Governance Corrections

#### 15.5.1 Exhaustive 16-Item Reconciliation Table

| Canonical ID | Canonical Register Location | Canonical Topic | Current Status in Repository | Relevance to Phase 2E | Explicit Approval Required Before Implementation? |
|---|---|---|---|---|---|
| **Q-020** | `open-questions-register.md` (L62) | Payment hold initial duration and cap | **Open** | Dictates pay-first order hold timer. | **Yes.** Candidate 3m/10m cap requires PO approval. |
| **Q-021** | `open-questions-register.md` (L63) | Partial payment during active hold | **Open** | Dictates `needs_manager_resolution` workflow. | **Yes.** PO approval required before pay-first tests. |
| **Q-023** | `open-questions-register.md` (L65) | Duplicate reference namespace & verification | **Product Owner Selected (Option 3 — Evidence Pending)** | Governs external card/UPI uniqueness constraints. | **Selected.** PO selected Option 3 (§14.3); exact key, retention, and lifecycle open. Overall gate pending. |
| **Q-024** | `open-questions-register.md` (L66) | Refund & void authorization / cashier window | **Partially Answered** | Governs manager approval rules on refunds & voids. | **Yes.** Threshold amounts & void window require PO approval. |
| **Q-025** | `open-questions-register.md` (L67) | Daily exception report audience | **Open** | Dictates reporting visibility. | **No for Phase 2E.1** (blocks reporting endpoints in 2E.4). |
| **Q-026** | `open-questions-register.md` (L68) | Unpaid handover override mechanism | **Open** | Governs fulfillment handover gate overrides. | **No for Phase 2E.1** (blocks handover tests in 2E.3). |
| **Q-081** | `open-questions-register.md` (L120) | Idempotency key concurrency & 24h TTL | **Open** | Governs idempotency table TTL and cleanup. | **No.** Provenance documented; retained open. |
| **Q-082** | `open-questions-register.md` (L121) | Approval atomic execution without drift | **Open** | Governs financial action execution under row lock. | **No for 2E.1** (technical pattern established in §14.5). |
| **Q-083** | `open-questions-register.md` (L122) | Monetary threshold comparison precision | **Open** | Governs absolute vs delta threshold checks. | **No.** Technical semantics documented; retained open. |
| **B-01** | `decision-status-register.md` (L154) | Statutory GST, invoice types, rounding | **Open — Blocked** | Blocks all tax and statutory document logic. | **Yes for tax.** PO selected Option 5A (tax-disabled dev boundary acknowledged; `tax_paise = 0`). Statutory GST remains blocked pending CA review. |
| **B-07** | `decision-status-register.md` (L160) | Financial controls, holds, void/refund | **Open — Blocked** | Blocks safe pay-first production and financial controls. | **Yes.** Generic SP-18 framework used with configurable thresholds. |
| **B-09** | `decision-status-register.md` (L162) | Order numbering cutoff & invoice numbering | **Open — Blocked** | Governs 04:00 cutoff vs midnight fallback. | **No for 2E.1.** Dev fallback (midnight reset) confirmed. |
| **DEC-028-TAX** | `decision-status-register.md` (L86) | Base pricing with CRM tax toggle | **Partially Confirmed** | Confirms base pricing in paise; tax disabled in dev (Option 5A). | **Confirmed for dev slice.** |
| **KG-01** | `open-questions-register.md` (L138) | Cashier void window vs tax document timing | **Open — Blocked** | Dictates post-invoice void legality. | **Preserved.** Voids treated as internal while tax disabled. |
| **KG-04** | `AGENTS.md` §10 | GST profiles, rates, inclusivity | **Open — Blocked** | Blocks statutory tax calculations. | **Preserved.** Tax disabled across Phase 2E (Option 5A acknowledged). |
| **SP-17** | `next-decision-sprint.md` (L8652) | Business-day close, reconciliation, exceptions | **Open Sprint** | Governs daily close, carry-forward, and exception resolution. | **Yes.** Choice 17.1 (Strict 17.1A vs Carry-Forward 17.1B) and Choice 17.3 are pending PO + Finance/CA approval. **Neither carry-forward nor non-forced settlement is an approved policy.** |

#### 15.5.2 Clarification of Governance & Review Classifications

To maintain audit integrity and avoid false assurances, review statuses are strictly differentiated into four distinct tiers:
1. **Technically Designed:** An engineering solution, schema structure, mathematical formula, or lock hierarchy has been authored and documented in an architectural specification.
2. **Automated Tests Passed:** The code has been verified by passing unit or integration tests in an automated test environment (e.g. 230 DB tests passing in PGlite).
3. **Formal Architecture Review Approved:** The System Architect has formally reviewed and signed off on the domain boundaries, lock orders, and schema models.
4. **Formal Security Review Approved:** The Security Lead has formally reviewed and signed off on RLS policies, privilege revocations, and isolation invariants.

*Governance Correction:* Previous discovery drafts prematurely labeled certain technical designs as "Security Review Passed" or "Architecture Review Passed". In this canonical document, those proposals are accurately classified as **Technically Designed**, with formal Architecture and Security sign-offs designated as outstanding gates.

---

### 15.6 Final Phase 2E.1 Readiness Assessment Matrix

The multi-dimensional matrix below establishes the readiness classification for beginning Phase 2E.1 database schema migrations:

| Capability / Decision Area | Technically Designed? | Ready for Implementation? | Requires Product Owner Approval | Requires Formal Architecture Review | Requires Formal Security Review | Requires Finance / CA Approval |
|---|---|---|---|---|---|---|
| **Core Ledger Schemas (`payments`, `bill_adjustments`, `refund_records`)** | Yes | Conditional | No | Yes (Pending sign-off) | Yes (Pending sign-off) | No |
| **Void Architecture (`payment_void_events`)** | Yes | Conditional | No | Yes (Pending sign-off) | Yes (Pending sign-off) | No |
| **Void-After-Partial-Refund Invariant** | Yes | Conditional | Selected (Option 4A — Strict Invariant) | Pending architecture sign-off | No | No (Statutory tax unaffected) |
| **External Receipt Resolution Event Ledger** | Yes | Conditional | No | Yes (Pending sign-off) | Yes (Pending sign-off) | No |
| **External Receipt Refund Granularity** | Yes | Conditional | Selected (Option 3B — Partial Refunds) | Pending architecture sign-off | No | No |
| **Top-Down Lock Order Refactoring** | Yes | Conditional | No | Yes (Pending sign-off) | No | No |
| **CreditDue Resolution Policy** | Yes | No | Yes (Choice 2A Strict vs 2B Gratuity) | No | No | No |
| **Duplicate Reference Re-use Policy** | Yes | No | Selected (Q-023: Option 3 — Registry) | Pending architecture sign-off | No | No |
| **Payment Hold Timing & Cap** | Yes | No | Yes (Q-020: 3m/10m candidate) | No | No | No |
| **Partial Payment Hold Handling** | Yes | No | Yes (Q-021: `needs_manager_resolution`) | No | No | No |
| **Refund & Void Monetary Thresholds** | Yes | No | Yes (Q-024: Threshold amounts) | No | No | No |
| **Day-Close Enforcement & Carry-Forward** | Yes (Proposed) | No | Yes (SP-17 Choice 17.1 & 17.3) | Yes | No | Yes (Choice 17.1 & 17.5) |
| **Tax Calculation & GST Invoicing** | No | 🔴 **Blocked** | Selected (Option 5A — Tax-Disabled Boundary Acknowledged; Evidence Pending) | No | No | **YES (B-01, DEC-028-TAX, KG-04)** |

---

## 16. Final Discovery Sign-Off & Review Gates

- [x] Canonical documentation, existing schemas, and active transaction paths audited.
- [x] External receipt resolution immutability evaluated: Option B (`external_receipt_resolution_events`) recommended.
- [x] Exact ACID transaction boundaries for external receipt resolution (Refund and Replacement Order) fully documented.
- [x] CreditDue resolution semantics analyzed across physical refunds, voids, and adjustments (Options 2A, 2B, 2C).
- [x] Accounting defect in void-after-partial-refund analyzed; consistent invariant formulated for evaluation.
- [x] Consequence of unique constraint on external receipt refund granularity clarified (Option 3A Full vs Option 3B Partial).
- [x] Phase 2D.1 cancellation transaction audited; proven non-participating in circular wait with top-down lock hierarchy.
- [x] SP-17 status reconciled against canonical records: correctly marked Open Sprint; carry-forward classified as candidate proposal.
- [x] Governance and review status classifications differentiated into 4 rigorous tiers; premature "Passed" claims corrected.
- [x] Comprehensive 7-column Phase 2E.1 readiness matrix constructed.
- [x] Outstanding Finance/CA blockers (B-01, DEC-028-TAX, KG-01, KG-04) strictly preserved with tax disabled (Option 5A acknowledged: integer paise, `tax_paise = 0`, no statutory GST tables in 2E.1).
- [x] Zero code, migrations, or database schemas modified during discovery review.

**Next Step:** Stop and wait for Product Owner review of this finalized discovery report. Do not proceed to schema generation or code implementation until authorized.

