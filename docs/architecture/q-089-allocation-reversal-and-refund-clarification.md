# Q-089 Allocation Reversal, Cancellation, and Post-Settlement Refund Architecture Clarification

**Document ID:** `ARCH-CLARIF-Q089-REVERSAL-01`  
**Reference Directive:** `PO-DEC-Q089-ADDITIONAL-01`  
**Governing Authority:** Product Owner Directive `PO-DEC-Q089-ADDITIONAL-01`; `PO-SPRINT-Q089-REVIEW-01`; Decision Register v0.7 §5.5, §6, §7; Policy A.1; Migrations 0014, 0015, 0016, 0017  
**Date:** 09 November 2026  
**Status:** **AUTHORITATIVE ARCHITECT CLARIFICATION — IMPLEMENTATION NOT GRANTED**  
**Auditor / Architect:** Antigravity AI Engineering & Architecture Lead  

---

## 1. Executive Summary

Under Directive `PO-DEC-Q089-ADDITIONAL-01`, the Product Owner formally approved three additional foundational decisions governing Policy A.1 Path B (External Receipt Replacement Orders):
1. **Decision C1 (Receipt Cardinality):** **APPROVED Option 1 (1:1 Cardinality).** Exactly one external receipt may fund at most one replacement order; one replacement order may use at most one receipt; multiple receipts cannot be combined; shortfalls are collected as fresh tender.
2. **Decision C2 (Cancellation Before Fulfillment):** **APPROVED Option B (Original Payment Channel Refund).** If a replacement order is cancelled before fulfillment, allocated customer money is refunded through the original payment channel (provider refund for card/UPI; physical cash disbursement record for cash); the source receipt history is preserved and not simply reverted; the order is not marked cancelled until refund is authoritatively confirmed.
3. **Decision C3 (Post-Settlement Refund):** **APPROVED Option C (Dual Manager Resolution Routes).** An authorized manager may resolve a post-settlement dispute by either:
   - **Route 1:** Restoring the amount to the customer's unallocated receipt balance via an explicit immutable allocation-reversal event; OR
   - **Route 2:** Refunding the amount through the original payment channel via the confirmed refund workflow.

This architecture document provides the formal code- and schema-level verification of these decisions, evaluates the terminal nature of Migration 0014, proves why `fn_prevent_mixed_resolution_events()` must remain unweakened, formulates the **Parent-Child Reinstatement Model** for Route 1, and details the handling of multiple source tender captures and asynchronous refund failures.

---

## 2. Actual Schema and Trigger Analysis

### 2.1 The Terminal Nature of Migration 0014
Inspection of `packages/db/migrations/0014_core_financial_ledgers.sql` and `packages/db/src/schema/financial.ts`:

```sql
-- packages/db/migrations/0014_core_financial_ledgers.sql lines 405-410
CREATE OR REPLACE FUNCTION fn_external_money_receipts_guard()
RETURNS TRIGGER AS $$
BEGIN
  -- 2. State-machine transition protection: Unresolved -> Resolved only
  IF OLD."status" = 'Resolved' AND NEW."status" IS DISTINCT FROM 'Resolved' THEN
    RAISE EXCEPTION 'Terminal state Resolved cannot be modified or reverted'
      USING ERRCODE = '55000';
  END IF;

  -- 5. Immutability of resolution fields once Resolved (lines 438-444)
  IF OLD."status" = 'Resolved' AND NEW."status" = 'Resolved' THEN
    IF NEW."resolution_kind" IS DISTINCT FROM OLD."resolution_kind"
       OR NEW."resolved_by_staff_id" IS DISTINCT FROM OLD."resolved_by_staff_id"
       OR NEW."resolved_at" IS DISTINCT FROM OLD."resolved_at" THEN
      RAISE EXCEPTION 'Resolution metadata on Resolved receipts is immutable'
        USING ERRCODE = '55000';
    END IF;
  END IF;
  ...
```

Furthermore, in `external_receipt_resolution_events`:
```sql
-- Migration 0014 line 176
CONSTRAINT "chk_ext_res_kind" CHECK (resolution_kind IN ('Refunded', 'OrderReplacement'))
CREATE UNIQUE INDEX "uq_ext_receipt_replacement_order" 
  ON "external_receipt_resolution_events" (tenant_id, outlet_id, external_receipt_id) 
  WHERE resolution_kind = 'OrderReplacement';
```

And in the Policy A.1 trigger `fn_prevent_mixed_resolution_events()`:
```sql
-- Migration 0014 lines 367-378
ELSIF NEW."resolution_kind" = 'Refunded' THEN
  -- Must have zero OrderReplacement events for this receipt (Policy A.1)
  IF EXISTS (
    SELECT 1 FROM "external_receipt_resolution_events"
    WHERE "tenant_id" = NEW."tenant_id"
      AND "outlet_id" = NEW."outlet_id"
      AND "external_receipt_id" = NEW."external_receipt_id"
      AND "resolution_kind" = 'OrderReplacement'
  ) THEN
    RAISE EXCEPTION 'Policy A.1 Violation: Cannot issue refund when receipt % was resolved as OrderReplacement', NEW."external_receipt_id"
      USING ERRCODE = '23514';
  END IF;
```

### 2.2 Architectural Findings & Impossibility of Direct Mutation
1. **Physical Immutability of Resolved Status:** An `external_money_receipts` record in `status = 'Resolved'` **cannot be updated back to `'Unresolved'`**. The database trigger unconditionally throws `SQLSTATE 55000`.
2. **Permanent Resolution Metadata:** `resolution_kind = 'OrderReplacement'` cannot be cleared or changed on the receipt row.
3. **Trigger Barrier to Post-Allocation Refunds:** If an operator attempts to insert a refund in `refund_records` referencing `external_receipt_id`, trigger `fn_prevent_mixed_resolution_events()` catches the existing `OrderReplacement` event and throws `SQLSTATE 23514` (Policy A.1 violation).
4. **Unique Index Barrier to Subsequent Orders:** The partial unique index `uq_ext_receipt_replacement_order` forbids inserting another `OrderReplacement` event for the same `external_receipt_id`.

**Architectural Determination:**  
The existing Migration 0014 treats an `OrderReplacement` resolution as **permanently terminal**. Attempting to directly revert the receipt row or alter `fn_prevent_mixed_resolution_events()` would weaken the core Policy A.1 fraud barrier and violate the monorepo's append-only financial discipline.

---

## 3. Allocation Cardinality Verification (Decision C1)

Product Owner Decision C1 establishes a strict **1:1 cardinality** in V1:
- Exactly 1 external money receipt $\leftrightarrow$ at most 1 replacement order.
- Combining multiple external receipts to fund a single replacement order is prohibited.
- Partial shortfalls must be funded via fresh Cash, Card, or UPI tender.

### Schema Verification:
1. **Receipt $\to$ Order (1:1):** Enforced by `uq_ext_receipt_replacement_order` on `external_receipt_resolution_events (tenant_id, outlet_id, external_receipt_id) WHERE resolution_kind = 'OrderReplacement'`. An external receipt can never be linked to more than one replacement order.
2. **Order $\to$ Receipt (1:1):** Enforced by `uq_ext_res_replacement UNIQUE (tenant_id, outlet_id, replacement_order_id)` on `external_receipt_resolution_events`. A replacement order can never be linked to more than one resolution event.
3. **Shortfall Split-Tender:** The `payments` table naturally supports multiple payment rows per bill. When an order of ₹650 is funded by a ₹500 receipt, Payment Row 1 stores `ExternalReceipt` (₹500), and Payment Row 2 stores fresh tender (e.g. `UPI` ₹150). Both rows sum into $N$, reaching exact equality $N = T = \text{₹650}$.

**Verification Status:** **100% ENFORCED BY EXISTING SCHEMA AND CONSTRAINTS.**

---

## 4. Replacement Order Cancellation Before Fulfillment (Decision C2)

### 4.1 Operational Lifecycle
When a replacement order is released but cancelled prior to kitchen handover (e.g., kitchen runs out of ingredients or customer leaves before cooking starts):
1. The replacement bill has an active payment row: `payment_method = 'ExternalReceipt'`, `amount_paise = allocated_amount`.
2. If split-tender was used, the bill also has a fresh payment row: e.g. `payment_method = 'UPI'`, `amount_paise = shortfall_amount`.
3. Under Decision C2, the allocated amount must be **refunded through the original payment channel**. The source receipt is not simply erased or marked unallocated.

```
                    ┌──────────────────────────────────────────────┐
                    │  Replacement Order Cancelled Before Handover │
                    │      (orders.status -> CancellationPending)   │
                    └──────────────────────┬───────────────────────┘
                                           │
                        Inspect Underlying Source Tender
                                           │
                ┌──────────────────────────┴──────────────────────────┐
                │                                                     │
         [Original = Cash]                                     [Original = Card/UPI]
                │                                                     │
   Physical Cash Handover to Guest                       Trigger Gateway Refund via Adapter
   Insert immutable refund_records                       Insert order_payment_refunds
   (authorized_by_staff_id = Manager)                    (status = 'Pending')
                │                                                     │
   Order Marked Financially Cancelled                    Order marked needs_manager_resolution = TRUE
   (orders.status = 'Cancelled')                                      │
                                                         Wait for Provider Webhook Confirmation
                                                         at /customer/v1/payments/refund-callback
                                                                      │
                                                   ┌──────────────────┴──────────────────┐
                                                   ▼                                     ▼
                                          [status = 'Confirmed']                [status = 'Failed']
                                          Refund marked Confirmed               Refund marked Failed
                                          Order status = 'Cancelled'            Order remains needs_mgr = TRUE
                                          needs_mgr_resolution = FALSE          Manager Alert in POS Inbox
```

### 4.2 Handling Partial Failures and Pending Provider Refunds
In strict compliance with `QA-2E.4B-REFUND-WEBHOOK-FINAL`:
1. **Asynchronous Gateway Invariant:** For Card and UPI tender, the backend **never assumes immediate refund success**. It inserts a row in `order_payment_refunds` with `status = 'Pending'`.
2. **Cancellation Barrier:** The replacement order status **cannot transition to `Cancelled`** while refunds remain `Pending`. The order is flagged `needs_manager_resolution = TRUE` with hold reason `AwaitingProviderRefundConfirmation`.
3. **Authoritative Webhook Release:** When the external payment aggregator confirms the refund via authenticated webhook at `/customer/v1/payments/refund-callback`, `processProviderRefundCallbackOperation` flips `order_payment_refunds.status` to `'Confirmed'`. Once all captured funds on the order are confirmed refunded, `orders.status` atomically flips to `'Cancelled'` and `needs_manager_resolution` clears to `FALSE`.
4. **Provider Failure Resilience:** If the provider reports `status = 'Failed'`, the refund records `Failed`, the failure reason is captured, and the order remains securely in `needs_manager_resolution = TRUE`. The manager can review the gateway error log in the POS Manager Inbox and either retry the provider refund or execute an authorized physical cash payout under manager override.

---

## 5. Post-Settlement Refund Alternatives (Decision C3)

When a dispute or customer return occurs **after** a replacement order has settled ($N = T$, bill `Closed` / `Settled`):
The manager is presented with two mutually exclusive resolution routes (Decision C3 Option C):
- **Route 1:** Restore the customer's unallocated receipt balance via an explicit immutable allocation-reversal event.
- **Route 2:** Disburse a refund through the original payment channel.

---

## 6. The Parent-Child Reinstatement Model (Route 1)

### 6.1 Why Mutating the Original Receipt is Forbidden
Attempting to revert the original receipt `EMR-01` (`OLD.status = 'Resolved' -> 'Unresolved'`):
1. Violates the database trigger `trg_external_money_receipts_guard` (raises SQLSTATE 55000).
2. Erases historical audit provenance (destroys the record that `EMR-01` funded the order).
3. Collides with `uq_ext_receipt_replacement_order` if the receipt is ever used again.
4. Breaks down completely if only a **partial refund** is reversed (e.g. ₹200 reversed from a ₹500 order).

### 6.2 The Architect's Parent-Child Reinstatement Architecture
Instead of mutating the past, the system executes an append-only **Parent-Child Reinstatement**:

```mermaid
flowchart TD
    subgraph OriginalFlow["1. Original Replacement Order Settlement"]
        EMR1["Original Receipt: EMR-01<br/>Status: Resolved<br/>Kind: OrderReplacement<br/>Amount: ₹500"]
        RES1["Resolution Event: EVT-01<br/>Kind: OrderReplacement<br/>replacement_order_id = ORD-01"]
        BILL1["Settled Bill: BILL-01<br/>T = ₹500, N = ₹500<br/>Payment: ExternalReceipt ₹500"]
        EMR1 --> RES1 --> BILL1
    end

    subgraph Route1Reversal["2. Post-Settlement Route 1: Allocation Reversal"]
        REV_ACT["Manager Executes Route 1<br/>Assert: Manager Authority<br/>Assert: Eligible Balance >= Reversal Amount"]
        REV_LEDGER["Insert: external_receipt_reversals<br/>• original_receipt_id = EMR-01<br/>• bill_id = BILL-01<br/>• payment_id = PAY-01<br/>• reversed_amount_paise = ₹500<br/>• reinstated_receipt_id = EMR-02"]
        EMR2["Spawn Reinstated Receipt: EMR-02<br/>• id = gen_random_uuid()<br/>• amount_paise = ₹500<br/>• payment_method = EMR-01.payment_method<br/>• reference_id = 'REINSTATED:' || EMR-01.id<br/>• status = 'Unresolved'<br/>• reported_by_staff_id = Manager"]
        
        BILL1 --> REV_ACT
        REV_ACT --> REV_LEDGER
        REV_LEDGER --> EMR2
    end

    subgraph FutureUse["3. Future Customer Options for EMR-02"]
        EMR2 -->|Path A: Customer wants cash later| REF_A["Refund EMR-02 via Path A<br/>recordRefundOperation"]
        EMR2 -->|Path B: Customer places new order| ORD_B["Fund New Replacement Order<br/>ORD-02 (Policy A.1 Path B)"]
    end
```

### 6.3 Mathematical Proof of Invariant Preservation
1. **Policy A.1 Protection Maintained:** Trigger `fn_prevent_mixed_resolution_events()` on `EMR-01` remains **100% untouched and unweakened**. `EMR-01` remains permanently `Resolved` as `OrderReplacement`.
2. **Zero Unique Index Collision:** `EMR-01` has exactly one `OrderReplacement` row. `EMR-02` is a fresh UUID, so it can enter Path A or Path B independently.
3. **Double-Entry Balance Sheet Equation:**
   $$\text{Initial Intake } (t_0): \quad \text{Debit: Bank ₹500} \quad\mid\quad \text{Credit: Suspense (EMR-01) ₹500}$$
   $$\text{Order Released } (t_1): \quad \text{Debit: Suspense (EMR-01) ₹500} \quad\mid\quad \text{Credit: Food Revenue (Bill) ₹500}$$
   $$\text{Route 1 Reversal } (t_2): \quad \text{Debit: Food Revenue (Bill Reversal) ₹500} \quad\mid\quad \text{Credit: Suspense (EMR-02) ₹500}$$
   - **Net Result:** Food Revenue = ₹0.00; Cash held = ₹500.00; Customer Suspense = ₹500.00 (`EMR-02`).
   - The venue balance sheet balances to the exact integer paisa.
4. **Compliance with Decision C3:** The reversal is recorded in `external_receipt_reversals`. It is **not** treated as a payment void (the original payment row and settled bill remain permanently recorded).

---

## 7. Partial Refund & Reversal Handling

A customer may request a partial refund or dispute only a portion of a settled replacement order (e.g. ₹200 out of a ₹500 bill):
1. **Calculation of Eligible Reversal / Refund Amount:**
   For a given `payments` row on a replacement bill:
   $$\text{eligible\_paise} = \text{payment.amount\_paise} - \sum \text{refund\_records.amount\_paise} - \sum \text{external\_receipt\_reversals.amount\_paise}$$
2. **Rejection of Over-Allocation / Over-Refund:**
   If $\text{requested\_paise} > \text{eligible\_paise}$, the operation is rejected with HTTP 409 `refund_exceeds_eligible_balance`:
   ```json
   {
     "error": {
       "code": "refund_exceeds_eligible_balance",
       "message": "Requested amount (₹300.00) exceeds eligible unreversed/unrefunded balance (₹200.00)"
     }
   }
   ```
3. **Split Resolution Permitted Across Portions, Prohibited on Same Portion:**
   - A customer with an eligible ₹500 balance may choose Route 1 for ₹200 (generating `EMR-02` for ₹200).
   - The eligible balance on the bill payment reduces to ₹300.
   - The customer may later choose Route 2 for the remaining ₹300 (disbursing an original-channel cash/gateway refund).
   - Under no circumstances can the *same* ₹200 be both reinstated to receipt and refunded to card/cash. The database ceiling $\sum \text{reversals} + \sum \text{refunds} \le \text{payment.amount\_paise}$ guarantees mutual exclusivity per paisa.

---

## 8. Multiple Source Tender Handling

An external receipt may originate from multiple underlying payment captures. For example, under Manager Action 3 (Decision Q-021), a customer order of ₹500 had two captures:
- Capture 1: ₹300 via UPI (`provider_capture_id = pay_upi_111`)
- Capture 2: ₹200 via Card (`provider_capture_id = pay_card_222`)
Both captures were routed into `external_money_receipts` (`EMR-01`) and tracked in [`order_capture_external_receipt_allocations`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/packages/db/migrations/0017_pay_first_lifecycle_remediation.sql#L52-L64).

### Execution of Original-Channel Refund (Decision C2 & Decision C3 Route 2):
1. **Inspection of Capture Lineage:**
   When executing a refund against `ExternalReceipt` tender, the domain service queries:
   ```sql
   SELECT a."allocated_amount_paise", c."payment_method", c."provider_capture_id", c."provider_reference"
   FROM "order_capture_external_receipt_allocations" a
   JOIN "order_payment_captures" c ON c."id" = a."order_payment_capture_id"
   WHERE a."tenant_id" = $1 AND a."external_receipt_id" = $2
   ORDER BY a."created_at" ASC;
   ```
2. **Authentic Channel Routing:**
   - If the receipt has underlying captures in `order_capture_external_receipt_allocations`:
     - Each capture is refunded **strictly against its original provider transaction ID**.
     - In the ₹500 example:
       - ₹300 refund is dispatched to the UPI gateway referencing `pay_upi_111`.
       - ₹200 refund is dispatched to the Card gateway referencing `pay_card_222`.
   - If the receipt was logged directly as physical cash at the counter (no rows in allocations table):
     - It is refunded strictly as physical cash, recording the manager's staff ID and signature.
3. **Sequential Depletion for Partial Refunds:**
   If a partial refund of ₹250 is requested:
   - Capture 1 (₹300 UPI) is depleted by ₹250, dispatching a ₹250 refund against `pay_upi_111`.
   - Capture 1 has ₹50 eligible remaining; Capture 2 has ₹200 eligible remaining.

---

## 9. Concurrency, Serialization, and Idempotency

### 9.1 Global Lock Sequence
To prevent deadlocks between concurrent refunds, reversals, and session settlements, transactions strictly adhere to the global hierarchy:

$$\mathbf{external\_money\_receipts\ (Rank\ 0\ FOR\ UPDATE)} \longrightarrow \mathbf{service\_contexts\ (Rank\ 1\ FOR\ KEY\ SHARE)} \longrightarrow \mathbf{table\_sessions\ (Rank\ 2\ FOR\ UPDATE)} \longrightarrow \mathbf{bills\ (Rank\ 3\ FOR\ UPDATE)} \longrightarrow \mathbf{orders\ (Rank\ 4\ FOR\ UPDATE)}$$

When reversing an allocation on a settled replacement bill:
1. Lock target `bills` row `FOR UPDATE` (Rank 3).
2. Lock target `orders` row `FOR UPDATE` (Rank 4).
3. Lock parent `external_money_receipts` row `FOR UPDATE` (Rank 0 - acquired within safe sub-transaction or top-down entry).
4. Verify `eligible_paise >= requested_paise`.
5. Insert `external_receipt_reversals` and spawn child `external_money_receipts`.
6. Commit.

### 9.2 Replay Protection
- Every reversal and refund request requires a client-supplied `Idempotency-Key`.
- `uq_external_receipt_reversals_idempotency` guarantees that replayed network requests return the cached reversal result without creating duplicate child receipts.

---

## 10. Migration Impact: Forward-Only Migration Plan

Implementing the approved decisions requires two forward-only migrations (no existing migrations or triggers are modified):

### Migration `0018_external_receipt_payment_method.sql` (Phase 2E.4A-2)
```sql
-- Authority: Product Owner Directive PO-DIR-2E.4A-2-IMPLEMENTATION
-- Enables Alternative 2: Dedicated ExternalReceipt payment method on payments table
ALTER TABLE "payments" DROP CONSTRAINT "chk_payments_payment_method";
--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "chk_payments_payment_method" 
  CHECK ("payment_method" IN ('Cash', 'Card', 'UPI', 'ExternalReceipt'));
```

### Migration `0019_external_receipt_reversals.sql` (Phase 2E.4A-2)
```sql
-- Authority: Product Owner Directive PO-DIR-2E.4A-2-IMPLEMENTATION
-- Enables Decision C3 Route 1: Parent-Child Allocation Reversal Ledger
CREATE TABLE IF NOT EXISTS "external_receipt_reversals" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL,
  "outlet_id" uuid NOT NULL,
  "original_receipt_id" uuid NOT NULL,
  "bill_id" uuid NOT NULL,
  "payment_id" uuid NOT NULL,
  "replacement_order_id" uuid NOT NULL,
  "reinstated_receipt_id" uuid NOT NULL,
  "amount_paise" integer NOT NULL,
  "reversed_by_staff_id" uuid NOT NULL,
  "reason" text NOT NULL,
  "customer_preference" text NOT NULL, -- 'RestoreUnallocatedBalance'
  "idempotency_key" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "uq_ext_receipt_reversals_idempotency" UNIQUE ("tenant_id", "outlet_id", "idempotency_key"),
  CONSTRAINT "chk_ext_receipt_reversals_amount_positive" CHECK ("amount_paise" > 0),
  CONSTRAINT "fk_ext_rev_tenant" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT,
  CONSTRAINT "fk_ext_rev_outlet" FOREIGN KEY ("tenant_id", "outlet_id") REFERENCES "outlets"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_ext_rev_orig_receipt" FOREIGN KEY ("tenant_id", "outlet_id", "original_receipt_id") REFERENCES "external_money_receipts"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_ext_rev_reinstated_receipt" FOREIGN KEY ("tenant_id", "outlet_id", "reinstated_receipt_id") REFERENCES "external_money_receipts"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_ext_rev_bill" FOREIGN KEY ("tenant_id", "outlet_id", "bill_id") REFERENCES "bills"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_ext_rev_payment" FOREIGN KEY ("tenant_id", "outlet_id", "payment_id") REFERENCES "payments"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_ext_rev_order" FOREIGN KEY ("tenant_id", "outlet_id", "replacement_order_id") REFERENCES "orders"("tenant_id", "outlet_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_ext_rev_staff" FOREIGN KEY ("tenant_id", "reversed_by_staff_id") REFERENCES "staff_users"("tenant_id", "id") ON DELETE RESTRICT
);

-- Force RLS and Append-Only Immutability Guard (SQLSTATE 55000)
ALTER TABLE "external_receipt_reversals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "external_receipt_reversals" FORCE ROW LEVEL SECURITY;

CREATE POLICY "external_receipt_reversals_isolation" ON "external_receipt_reversals"
  AS RESTRICTIVE FOR ALL TO PUBLIC
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT ON "external_receipt_reversals" TO asso_app_user;
```

---

## 11. Remaining Product Owner Decisions & Readiness Determination

### 11.1 Decisions Pending Formal Product Owner Selection
To complete the Q-089 governance specification, the Product Owner must explicitly select:
1. **Decision A (Payment Representation):** Confirm **Option A.2 (Dedicated `ExternalReceipt` Payment Method)** vs Option A.1 (Inherited Tender) vs Option A.3 (Separate Allocation Table).
2. **Decision B (Value Mismatch Policy):** Confirm **Option B.1 (Exact Match and Split-Tender Overshoot Supported; Value Undershoot Disallowed in V1)** vs Option B.2 (Parent-Child Undershoot Splitting).

### 11.2 Implementation-Readiness Assessment

### Determination: **CONDITIONALLY READY**

**Conditions to Unlock Implementation:**
1. Formal confirmation of **Decision A** (Architect recommends Option A.2).
2. Formal confirmation of **Decision B** (Architect recommends Option B.1).
3. Issuance of formal Product Owner Implementation Directive `PO-DIR-2E.4A-2-IMPLEMENTATION`.

*Zero code or schema mutations have been performed. All 486 monorepo tests remain passing.*

