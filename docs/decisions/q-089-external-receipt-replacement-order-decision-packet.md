# Q-089 Decision Packet: External Receipt Replacement Order Accounting & Technical Architecture

**Document ID:** `PO-DEC-Q089-PACKET-01`  
**Reference Directive:** `PO-SPRINT-Q089-REVIEW-01`  
**Target Workstream:** Phase 2E.4A-2 — External Receipt Replacement Orders (Policy A.1 Path B)  
**Date:** 09 November 2026  
**Status:** **UNDER REVIEW — DECISION DISCOVERY ONLY (IMPLEMENTATION NOT GRANTED)**  
**Authority:** Product Owner Directive `PO-SPRINT-Q089-REVIEW-01`; DR v0.7 §5.5, §6, §7; ARCH-REV-2E-20261104; ARCH-REV-2E-SUPP-20261104; Migrations 0014, 0015, 0016, 0017  

---

## 1. Executive Recommendation

### 1.1 Context and Rejection of Bill-Adjustment Approach
Under Policy A.1, an unallocated customer money receipt in `external_money_receipts` (originating from a late gateway capture after order expiry, soundbox intake, or manager recovery) can be resolved via either:
- **Path A:** One or more cash/gateway partial refunds disbursed to the customer (up to receipt total), OR
- **Path B:** Funding a replacement order for the customer.

The previously proposed `ExternalReceiptCredit` bill adjustment was **formally and finally rejected by the Product Owner**. Applying a negative bill adjustment artificially lowers gross payable amount $T$ (e.g., from ₹500 to ₹0), improperly treating customer-tendered money as a discount, promotional loss, or free meal.

In replacement orders, customer funds must be recognized as **payment allocation**, preserving:
1. Genuine catalog-priced gross sales revenue and taxable base ($T$).
2. The strict canonical settlement formula:
   $$\mathbf{N = T}$$
3. Append-only financial auditability and double-entry balance sheet integrity.

---

### 1.2 Architect Formal Recommendations

#### Recommendation A: Payment Representation Architecture
**The System Architect recommends Alternative 2: Dedicated `ExternalReceipt` Payment Method.**

Upon rigorous code and operational inspection, the Architect's earlier preliminary preference for Alternative 1 (Inherited Tender) has been **withdrawn**:
- **Fatal Flaw of Alternative 1 (Inherited Tender):** If a receipt received days earlier is recorded today as `'Cash'`, `'Card'`, or `'UPI'`, today's tender reports falsely report fresh cash/bank intake. The physical cash drawer (SP-17) will be short by that amount; the daily bank credit card EDC terminal batch will not reconcile with POS card totals; and the daily UPI aggregator settlement will show an unreconciled discrepancy. Moreover, it creates severe validation and duplicate-key collisions in `payment_reference_registry` (Q-023).
- **Flaw of Alternative 3 (Separate Allocation Ledger):** Introducing a separate `external_receipt_allocations` table bifurcates the tender model, requiring invasive modifications to the canonical $N$ calculation across `payment-service.ts`, `settlement-service.ts`, and `pay-first-service.ts`, and creates redundant dual-ledger refund logic.
- **Superiority of Alternative 2 (Dedicated `ExternalReceipt` Method):**
  1. **Zero Cash Drawer Distortion:** Today's Cash, Card, and UPI intake reflect *strictly fresh money received today*. The physical cash drawer balances to the rupee.
  2. **100% Transparent Financial Statements:** Tender breakdown clearly identifies: `External Receipt Applied: ₹500.00`, cleanly showing liability transfer rather than new money intake.
  3. **Zero Reference Registry Pollution:** `payment_reference_registry` applies only to `'Card'` and `'UPI'`. `ExternalReceipt` naturally and cleanly bypasses the EDC/UPI slip registry without collision.
  4. **Preserves Canonical Formula $N = T$ with Zero Code Changes:** The core calculation sums valid payments `WHERE v.id IS NULL`. Formula $N$ automatically includes `ExternalReceipt` payments without altering a single line of calculation or query logic.
  5. **Minimal DDL Footprint:** Requires only a simple forward-only migration (`0018_external_receipt_payment_method.sql`) updating check constraint `chk_payments_payment_method`.

---

#### Recommendation B: Value Mismatch Policy
**The System Architect recommends: Exact Match ($T = \text{receipt}$) and Split-Tender Overshoot ($T > \text{receipt}$) Supported; Value Undershoot ($T < \text{receipt}$) Disallowed in V1.**

- **Scenario 1: Exact Match ($T = \text{receipt.amount\_paise}$):**
  100% of the receipt is allocated. Bill settles cleanly at $N = T$. Receipt transitions to `Resolved`.
- **Scenario 2: Value Overshoot ($T > \text{receipt.amount\_paise}$ — Order exceeds Receipt):**
  100% of the receipt is allocated as `ExternalReceipt` tender. The customer pays the remaining balance ($T - \text{receipt}$) via fresh Cash, Card, or UPI. The bill settles cleanly at $N = T$. Receipt transitions to `Resolved`.
- **Scenario 3: Value Undershoot ($T < \text{receipt.amount\_paise}$ — Receipt exceeds Order):**
  **Disallowed in V1.** Inspection of Migration 0014 reveals that `external_receipt_resolution_events` lacks an `amount_paise` column, enforces single-order uniqueness (`uq_ext_receipt_replacement_order`), and trigger `fn_prevent_mixed_resolution_events` permanently forbids issuing refunds against a receipt once an `OrderReplacement` event exists.
  If a customer attempts a ₹450 order from a ₹500 receipt, the unconsumed ₹50 would be permanently trapped in database limbo.
  **V1 Policy:** POS rejects undershoot allocations with `replacement_order_value_insufficient`. Staff must advise the customer to add items to reach $T \ge \text{receipt}$ or disburse the entire receipt via Path A (Refund) and place a fresh order.

---

## 2. Actual Source Code and Schema Inspection Evidence

### 2.1 Database Constraints in Migration 0014 & 0015
Inspection of `packages/db/src/schema/financial.ts` and migrations:

```sql
-- Table 1: payments (packages/db/src/schema/financial.ts line 81)
CONSTRAINT "chk_payments_payment_method" CHECK (payment_method IN ('Cash', 'Card', 'UPI'))
CONSTRAINT "chk_payments_amount_paise_positive" CHECK (amount_paise > 0)
CONSTRAINT "uq_payments_tenant_outlet_idempotency" UNIQUE (tenant_id, outlet_id, idempotency_key)

-- Table 6: external_receipt_resolution_events (financial.ts lines 342-355)
CONSTRAINT "uq_ext_res_refund" UNIQUE (tenant_id, outlet_id, refund_record_id)
CONSTRAINT "uq_ext_res_replacement" UNIQUE (tenant_id, outlet_id, replacement_order_id)
CONSTRAINT "uq_ext_res_idempotency" UNIQUE (tenant_id, outlet_id, idempotency_key)
CREATE UNIQUE INDEX "uq_ext_receipt_replacement_order" 
  ON "external_receipt_resolution_events" (tenant_id, outlet_id, external_receipt_id) 
  WHERE resolution_kind = 'OrderReplacement';

-- Table 7: payment_reference_registry (financial.ts line 465)
CONSTRAINT "chk_pay_ref_reg_method" CHECK (payment_method IN ('Card', 'UPI'))
CONSTRAINT "uq_payment_reference_registry" UNIQUE (tenant_id, outlet_id, payment_method, normalized_reference)
```

**Key Findings:**
1. `external_receipt_resolution_events` has **NO `amount_paise` column**. It only stores `(id, tenant_id, outlet_id, external_receipt_id, resolution_kind, refund_record_id, replacement_order_id, resolved_by_staff_id, idempotency_key, created_at)`.
2. `uq_ext_receipt_replacement_order` guarantees that **at most ONE `OrderReplacement` resolution event can exist per external receipt**.
3. `uq_ext_res_replacement` guarantees that **at most ONE external receipt can be linked to a replacement order**. Multiple receipts funding one order are physically prohibited.

---

### 2.2 Immutability and Anti-Mixing Triggers in Migration 0014
Lines 360–385 of `packages/db/migrations/0014_core_financial_ledgers.sql`:

```sql
CREATE OR REPLACE FUNCTION fn_prevent_mixed_resolution_events()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW."resolution_kind" = 'OrderReplacement' THEN
    -- Must have zero refund records for this receipt (Policy A.1)
    IF EXISTS (
      SELECT 1 FROM "refund_records"
      WHERE "tenant_id" = NEW."tenant_id"
        AND "outlet_id" = NEW."outlet_id"
        AND "external_receipt_id" = NEW."external_receipt_id"
    ) THEN
      RAISE EXCEPTION 'Policy A.1 Violation: Cannot resolve receipt % as OrderReplacement when refunds exist', NEW."external_receipt_id"
        USING ERRCODE = '23514';
    END IF;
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
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
```

**Crucial Invariant:**  
Once an external receipt has an `OrderReplacement` event recorded against it, `fn_prevent_mixed_resolution_events()` **strictly prohibits issuing any refund against that receipt forever**. If a partial replacement order is allowed without consuming 100% of the funds, the residual balance can *never* be refunded via Path A.

---

### 2.3 The Canonical Financial Formula in `payment-service.ts`
Lines 88–118 of `services/api/src/domain/payment-service.ts`:

```typescript
// 2. Fetch sum of valid (non-voided) payments
const paymentsRes: any = await tx.execute(sql`
  SELECT COALESCE(SUM(p."amount_paise"), 0) AS total_valid_paise
  FROM "payments" p
  LEFT JOIN "payment_void_events" v 
    ON v."tenant_id" = p."tenant_id" 
   AND v."outlet_id" = p."outlet_id" 
   AND v."payment_id" = p."id"
  WHERE p."tenant_id" = ${tenantId}::uuid
    AND p."outlet_id" = ${outletId}::uuid
    AND p."bill_id" = ${billId}::uuid
    AND v."id" IS NULL
`);

// 3. Fetch sum of completed refunds against this bill
const refundsRes: any = await tx.execute(sql`
  SELECT COALESCE(SUM(r."amount_paise"), 0) AS total_refunds_paise
  FROM "refund_records" r
  WHERE r."tenant_id" = ${tenantId}::uuid
    AND r."outlet_id" = ${outletId}::uuid
    AND r."bill_id" = ${billId}::uuid
`);

// 4. Compute N = Net Valid Money
const netValidPaise = totalValidPaymentsPaise - totalRefundsPaise;
```

**Significance:**  
Because `total_valid_paise` queries `FROM payments p WHERE v.id IS NULL` without filtering on `payment_method`, **any row inserted into `payments` automatically contributes to $N$**.

---

## 3. Evaluation of the Three Architecture Alternatives

### Alternative 1: Inherited Tender in Existing `payments` Table (Zero DDL)
- **Concept:** When resolving an external receipt to a replacement bill, insert a row into `payments` inheriting the original receipt's payment method (`Cash`, `Card`, or `UPI`). Set `reference_id = 'EXT-REC:' || receipt.id`.
- **Pros:**
  - Zero schema migrations (DDL).
- **Cons & Operational Failures:**
  1. **Cash Drawer Shortage (SP-17):** If a ₹500 receipt logged yesterday as Cash is recorded today as `'Cash'` on a replacement bill, today's POS Cash Tender total will increase by ₹500. At shift handover, the physical cash drawer will be short by ₹500 because no physical cash was received today.
  2. **Card Gateway / EDC Slip Discrepancy:** If the receipt was `'Card'`, today's POS card report will reflect a ₹500 card transaction, but the bank's EDC physical batch settlement will show ₹0. The reconciliation will fail audit.
  3. **UPI Aggregator Mismatch:** If recorded as `'UPI'`, today's UPI intake will not match the merchant aggregator settlement.
  4. **Reference Registry Collision (Q-023):** `recordPaymentOperation` enforces mandatory `reference_id` checks for Card/UPI and checks `payment_reference_registry`. Storing `EXT-REC:<uuid>` in `payment_reference_registry` distorts the registry with synthetic non-bank references.
  5. **Domain Validation Conflict:** `recordPaymentOperation` explicitly forbids `reference_id` on Cash (`Cash payments must not have external reference IDs`). Inheriting Cash with an `EXT-REC:` reference violates domain assertions.

---

### Alternative 2: Dedicated `ExternalReceipt` Payment Method (Forward-Only DDL) — RECOMMENDED
- **Concept:** Add `'ExternalReceipt'` as an authorized payment method in `payments`:
  ```sql
  ALTER TABLE "payments" DROP CONSTRAINT "chk_payments_payment_method";
  ALTER TABLE "payments" ADD CONSTRAINT "chk_payments_payment_method" 
    CHECK (payment_method IN ('Cash', 'Card', 'UPI', 'ExternalReceipt'));
  ```
- **Pros:**
  1. **Clean Financial Statements:** End-of-day tender reports clearly differentiate fresh money from liability allocations:
     - Cash Collected: ₹0.00
     - Card Collected: ₹0.00
     - UPI Collected: ₹0.00
     - External Receipt Applied: ₹500.00
  2. **Drawer & Batch Reconciliation Intact:** Cash drawers and bank terminal batches balance perfectly to the rupee.
  3. **Zero Impact on `payment_reference_registry`:** The registry strictly monitors `('Card', 'UPI')`. `ExternalReceipt` naturally bypasses it without polluting bank slip indexes.
  4. **Preserves Canonical Formula $N = T$ with Zero Code Changes:** The query `SUM(p.amount_paise) WHERE v.id IS NULL` sums `ExternalReceipt` payment rows seamlessly.
  5. **Standardized Refund & Void Handling:** Uses the standard `payments` table structure.
- **Cons:**
  - Requires a simple 2-statement forward-only Drizzle migration (`0018_external_receipt_payment_method.sql`).

---

### Alternative 3: Separate Payment Allocation Ledger (`external_receipt_allocations`)
- **Concept:** Keep `payments` exclusively for fresh tender. Create a dedicated table `bill_external_receipt_allocations` linking `(external_receipt_id, bill_id, amount_paise)`.
- **Pros:**
  - Completely separates allocation records from intake records.
- **Cons:**
  1. **Breaks Canonical Formula $N$ Across Services:** Every calculation of $N$ across `payment-service.ts`, `settlement-service.ts`, and `pay-first-service.ts` must be rewritten to join and sum allocations.
  2. **Bifurcated Refund Operations:** Refunding a replacement bill would require determining whether to disburse from `payments` or reverse an allocation row.
  3. **High Schema Overhead:** Requires a new table, indexes, foreign keys, RLS policies, immutability triggers, and grant scripts.
  4. **Unnecessary Complexity:** Achieves the exact same accounting isolation as Alternative 2, but with substantially higher code churn and bug risk.

---

### Architectural Comparison Matrix

| Evaluation Criteria | Alternative 1: Inherited Tender | Alternative 2: Dedicated `ExternalReceipt` | Alternative 3: Separate Allocation Table |
|---|---|---|---|
| **DDL Required** | None (Zero DDL) | Forward Migration 0018 (Check Constraint) | Forward Migration 0018 (New Table + Triggers) |
| **Cash Drawer Accuracy (SP-17)** | ❌ Distorts physical cash count | ✅ 100% Accurate (₹0 cash recorded) | ✅ 100% Accurate (₹0 cash recorded) |
| **EDC / Bank Batch Reconciliation** | ❌ Falsifies today's card batch | ✅ 100% Accurate (₹0 card recorded) | ✅ 100% Accurate (₹0 card recorded) |
| **UPI Aggregator Reconciliation** | ❌ Falsifies today's UPI batch | ✅ 100% Accurate (₹0 UPI recorded) | ✅ 100% Accurate (₹0 UPI recorded) |
| **Payment Reference Registry (Q-023)** | ⚠️ Collision / fake registry entries | ✅ Naturally bypasses registry | ✅ Naturally bypasses registry |
| **Canonical Formula $N = T$** | Reused without changes | Reused without changes | ❌ Must rewrite $N$ across all services |
| **Audit Traceability** | Masked as fresh tender | Explicit tender method on bill | Explicit separate ledger |
| **Architect Verdict** | **REJECTED (Operational Flaws)** | **RECOMMENDED (Optimal Architecture)** | **REJECTED (Over-Engineered)** |

---

## 4. Mandatory Accounting Scenarios & Worked Ledger Examples

Assume an unallocated customer receipt of ₹500 (50,000 paise) in `external_money_receipts` originating from an earlier captured payment.

```
Initial Ingestion Event (t0):
  Debit:  Bank / Payment Gateway (Asset)                      ₹500.00 (50,000 paise)
  Credit: Customer Funds Suspense (external_money_receipts)    ₹500.00 (50,000 paise)
```

---

### Scenario 1: Replacement Order Total = ₹500 (Exact Match)

#### 1. Gross Bill Payable Amount $T$
- Catalog Subtotal: ₹500.00 (50,000 paise).
- Tax (Tax-disabled mode): ₹0.00.
- System Round-Off: ₹0.00.
- **Gross Total $T$:** **₹500.00 (50,000 paise)**. Catalog value is fully preserved.

#### 2. Existing Unallocated Receipt Balance
- Unallocated Balance: ₹500.00 (50,000 paise).

#### 3. Amount Allocated to Replacement Order
- Allocated Amount: ₹500.00 (50,000 paise).

#### 4. Additional Tender Required
- Additional Tender: ₹0.00.

#### 5. Residual Customer Liability
- Residual Liability: ₹0.00.

#### 6. Final Net Valid Payment Amount $N$
- Payment Record: `payment_method = 'ExternalReceipt'`, `amount_paise = 50000`, `reference_id = 'EXT-REC:<UUID>'`.
- **Net Valid Payment $N$:** **₹500.00 (50,000 paise)**.

#### 7. Settlement Invariant ($N = T$)
- $$N = 50,000 \quad \text{and} \quad T = 50,000 \implies N = T$$
- Bill settles cleanly under approved Option 2A.

#### 8. Source Receipt Remaining Balance
- Balance: ₹0.00 (100% consumed).

#### 9. Receipt Status & Resolution History
- `external_money_receipts.status` $\to$ `'Resolved'`.
- `resolution_kind` $\to$ `'OrderReplacement'`.
- `resolved_by_staff_id` $\to$ `staff.id`, `resolved_at` $\to$ `now()`.
- Emits immutable `external_receipt_resolution_events` row (`resolution_kind = 'OrderReplacement'`, `replacement_order_id = order.id`).

#### 10. Subsequent Refund & Reporting Behavior
- **Tender Report:** `ExternalReceipt: ₹500.00`, `Fresh Cash: ₹0`, `Fresh UPI: ₹0`.
- **Subsequent Refund:** If food cannot be prepared, the order is cancelled and a refund is issued against the replacement bill's `ExternalReceipt` payment row via `recordRefundOperation`.

```
Ledger Transfer at Settlement (t1):
  Debit:  Customer Funds Suspense (external_money_receipts)    ₹500.00 (50,000 paise)
  Credit: Food Sales Revenue (bills)                          ₹500.00 (50,000 paise)
```

---

### Scenario 2: Replacement Order Total = ₹450 (Value Undershoot: Receipt > Order)

#### 1. Gross Bill Payable Amount $T$
- Catalog Subtotal: ₹450.00 (45,000 paise).
- **Gross Total $T$:** **₹450.00 (45,000 paise)**.

#### 2. Existing Unallocated Receipt Balance
- Unallocated Balance: ₹500.00 (50,000 paise).

#### 3. Amount Allocated to Replacement Order
- **If ₹500 is allocated:** $N = 50,000$ and $T = 45,000 \implies N > T$.
  Under approved Option 2A (`settlement-service.ts` line 204), settlement is **strictly blocked with HTTP 409 `credit_due_unresolved`**. Allocating ₹500 is illegal.
- **If ₹450 is allocated:** $N = 45,000$ and $T = 45,000 \implies N = T$.

#### 4. Additional Tender Required
- Additional Tender: ₹0.00.

#### 5. Residual Customer Liability
- Residual Liability: ₹50.00 (5,000 paise).

#### 6. Final Net Valid Payment Amount $N$
- Net Valid Payment $N$: ₹450.00 (45,000 paise).

#### 7. Settlement Invariant ($N = T$)
- Under exact ₹450 allocation, $N = T = 45,000$.

#### 8 & 9. Source Receipt State & Trapped Funds Hazard
- **The Database Trapped Funds Problem:**
  - `external_receipt_resolution_events` lacks an `amount_paise` column and allows only one `OrderReplacement` event (`uq_ext_receipt_replacement_order`).
  - Migration 0014 trigger `fn_prevent_mixed_resolution_events()` strictly raises SQLSTATE 23514 if any refund is attempted against a receipt with an `OrderReplacement` event.
  - Consequently, if ₹450 is allocated to the order, the remaining ₹50 **can never be refunded to the customer** and **can never fund another order**. It is permanently orphaned in suspense.
- **V1 Architectural Determination:**
  **Value Undershoot is DISALLOWED in V1.**
  The API will reject allocations where $T < \text{receipt.amount\_paise}$ with HTTP 400:
  ```json
  {
    "error": {
      "code": "replacement_order_value_insufficient",
      "message": "Replacement order total (₹450.00) is less than external receipt value (₹500.00). Under Policy A.1, replacement orders must equal or exceed receipt value. Please add items to reach ₹500.00, or disburse a full cash refund via Path A."
    }
  }
  ```

---

### Scenario 3: Replacement Order Total = ₹650 (Value Overshoot: Receipt < Order)

#### 1. Gross Bill Payable Amount $T$
- Catalog Subtotal: ₹650.00 (65,000 paise).
- **Gross Total $T$:** **₹650.00 (65,000 paise)**.

#### 2. Existing Unallocated Receipt Balance
- Unallocated Balance: ₹500.00 (50,000 paise).

#### 3. Amount Allocated to Replacement Order
- 100% of receipt is allocated: ₹500.00 (50,000 paise).

#### 4. Additional Tender Required
- $$\text{Shortfall} = T - \text{Receipt} = 65,000 - 50,000 = \text{₹150.00 (15,000 paise)}$$
- Customer tenders ₹150.00 via fresh Cash, Card, or UPI.

#### 5. Residual Customer Liability
- Residual Liability: ₹0.00 (receipt is 100% consumed).

#### 6. Final Net Valid Payment Amount $N$
- Payment Row 1: `payment_method = 'ExternalReceipt'`, `amount_paise = 50000`.
- Payment Row 2: `payment_method = 'UPI'`, `amount_paise = 15000` (fresh UPI).
- **Total Valid Payment $N$:** $50,000 + 15,000 = \mathbf{65,000\ paise\ (₹650.00)}$.

#### 7. Settlement Invariant ($N = T$)
- $$N = 65,000 \quad \text{and} \quad T = 65,000 \implies N = T$$
- Bill settles cleanly under Option 2A.

#### 8 & 9. Source Receipt State & Transitions
- Receipt is 100% consumed.
- `external_money_receipts.status` $\to$ `'Resolved'`.
- `resolution_kind` $\to$ `'OrderReplacement'`.
- Emits immutable `external_receipt_resolution_events` row.

#### 10. Subsequent Refund & Reporting Behavior
- **Tender Report:**
  - Fresh UPI Intake Today: ₹150.00.
  - External Receipt Allocation: ₹500.00.
  - Total Bill Revenue: ₹650.00.
  - *Today's bank aggregator settlement shows exactly ₹150.00. Perfect alignment.*
- **Subsequent Refund:**
  - Cashier can refund up to ₹150.00 against the UPI payment.
  - Cashier can refund up to ₹500.00 against the ExternalReceipt payment.

```
Ledger Transfer at Settlement (t1):
  Debit:  Customer Funds Suspense (external_money_receipts)    ₹500.00 (50,000 paise)
  Debit:  Bank / UPI Gateway (fresh money received today)      ₹150.00 (15,000 paise)
  Credit: Food Sales Revenue (bills)                          ₹650.00 (65,000 paise)
```

---

## 5. Investigation of Complex Operational Edge Cases

1. **Multiple Partial Receipts Funding One Replacement Order:**
   - Schema check: `uq_ext_res_replacement UNIQUE (tenant_id, outlet_id, replacement_order_id)`.
   - **Verdict:** Physically forbidden by database unique constraint in Migration 0014. A replacement order can be funded by at most **one** external receipt.
2. **One Receipt Considered for Multiple Replacement Orders:**
   - Schema check: `uniqueIndex('uq_ext_receipt_replacement_order')`.
   - **Verdict:** Physically forbidden by database unique index in Migration 0014. An external receipt can fund at most **one** replacement order.
3. **Concurrent Attempts to Allocate the Same Receipt:**
   - Concurrency check: Canonical Rank 0 lock `SELECT ... FROM external_money_receipts WHERE id = ... FOR UPDATE`.
   - **Verdict:** Perfectly serialized. First transaction commits `status = 'Resolved'`. Second transaction reads updated row and throws HTTP 409 `receipt_already_resolved`.
4. **Receipt Already Partially Refunded:**
   - Invariant check: Trigger `fn_prevent_mixed_resolution_events()`.
   - **Verdict:** If any refund exists in `refund_records`, attempting to link an order throws SQLSTATE 23514. The domain operation catches this and returns HTTP 409 `receipt_already_partially_refunded`.
5. **Replacement Order Cancelled Before Fulfillment:**
   - Lifecycle check: Order transitions to `Cancelled`.
   - **Verdict:** The external receipt remains historically `Resolved` (append-only ledger). The customer's funds attached to the replacement bill are refunded via `recordRefundOperation` against the bill's `ExternalReceipt` payment row.
6. **Replacement Order Refunded After Fulfillment:**
   - Standard post-settlement refund flow using `recordRefundOperation`.

---

## 6. Architecture and Concurrency Analysis

### 6.1 Canonical 5-Tier Global Lock Hierarchy
Under Decision Register v0.7 §6 and Supplemental Architecture Review §2.4, the global lock hierarchy must be strictly enforced from Rank 0 to Rank 4 without inversion:

$$\mathbf{external\_money\_receipts\ (Rank\ 0)} \longrightarrow \mathbf{service\_contexts\ (Rank\ 1)} \longrightarrow \mathbf{table\_sessions\ (Rank\ 2)} \longrightarrow \mathbf{bills\ (Rank\ 3)} \longrightarrow \mathbf{orders\ (Rank\ 4)}$$

```
Execution Sequence in resolveExternalReceiptToOrderOperation:
1. BEGIN TRANSACTION;
2. Lock external_money_receipts FOR UPDATE (Rank 0 exclusive row lock).
   - Assert: tenant_id & outlet_id match.
   - Assert: status == 'Unresolved'.
   - Assert: zero refund records exist for this receipt.
   - Assert: receipt.amount_paise <= replacement_order.total_payable_paise.
3. Lock service_contexts FOR KEY SHARE (Rank 1).
4. Lock table_sessions FOR UPDATE (Rank 2) (if dine-in).
5. Lock bills FOR UPDATE (Rank 3).
6. Lock orders FOR UPDATE [UUID ASC] (Rank 4).
7. Insert row into payments:
   - payment_method = 'ExternalReceipt'
   - amount_paise = receipt.amount_paise
   - reference_id = 'EXT-REC:' || receipt.id
   - idempotency_key = 'EXT-RES:' || idempotencyKey
8. Insert row into external_receipt_resolution_events:
   - resolution_kind = 'OrderReplacement'
   - replacement_order_id = order.id
   - idempotency_key = idempotencyKey
9. Update external_money_receipts:
   - status = 'Resolved'
   - resolution_kind = 'OrderReplacement'
   - resolved_by_staff_id = principal.userId
   - resolved_at = now()
10. Check Bill Balance (N vs T):
    - If N == T: bill can be settled or released.
    - If N < T: bill remains open for remaining split tender.
11. COMMIT;
```

Deadlock probability is mathematically **zero** because locks are acquired strictly top-down.

---

## 7. Migration & Governance Impact

### 7.1 Forward-Only Migration `0018_external_receipt_payment_method.sql`
Requires updating the check constraint on `payments`:

```sql
-- Migration: 0018_external_receipt_payment_method.sql
-- Authority: Product Owner Directive PO-DIR-2E.4A-2-IMPLEMENTATION
-- Scope: Adds 'ExternalReceipt' to authorized payment methods on payments table

ALTER TABLE "payments" DROP CONSTRAINT "chk_payments_payment_method";
--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "chk_payments_payment_method" 
  CHECK ("payment_method" IN ('Cash', 'Card', 'UPI', 'ExternalReceipt'));
```

### 7.2 Zero Touch to Hosted Supabase AWS Mumbai
Migration 0018 will run exclusively in local environments and isolated PGlite test harnesses. Zero connection or DDL execution on hosted Supabase.

---

## 8. Product Owner Decision Status: Approved & Pending Decisions

### 8.1 Additional Product Owner Decisions: APPROVED (Directive `PO-DEC-Q089-ADDITIONAL-01`)

#### Decision C1 — Receipt Cardinality
- **Status:** 🟢 **APPROVED: Option 1 (1:1 Cardinality)**
- **Rules:**
  1. One external money receipt may fund at most one replacement order.
  2. One replacement order may use at most one external money receipt.
  3. Multiple external receipts cannot be combined to fund one replacement order.
  4. Any remaining shortfall must be collected as fresh Cash, Card, or UPI tender.
  5. Existing database uniqueness constraints (`uq_ext_receipt_replacement_order` and `uq_ext_res_replacement`) and Policy A.1 protections strictly preserved.

#### Decision C2 — Replacement Order Cancellation Before Fulfillment
- **Status:** 🟢 **APPROVED: Option B (Original Payment Channel Refund)**
- **Rules:**
  1. When a replacement order is cancelled before fulfillment after an external receipt has been allocated, the allocated amount is refunded through the original payment channel.
  2. The original external receipt and its complete payment history are permanently preserved; the allocation is not simply erased and the receipt is not reverted to unallocated.
  3. For card/UPI, refunds reference the original payment provider transaction and require authenticated provider confirmation.
  4. For cash, an authorized physical cash disbursement and immutable cash refund record are required.
  5. The order must not be marked financially refunded before provider confirmation is received or cash disbursement is recorded.

#### Decision C3 — Refund After Settlement
- **Status:** 🟢 **APPROVED: Option C (Dual Manager Resolution Routes)**
- **Rules:**
  1. After a replacement order has settled, an authorized manager may select one of two resolution routes based on customer preference:
     - **Route 1:** Restore the amount to the customer's unallocated receipt balance via an explicit immutable allocation-reversal event.
     - **Route 2:** Refund the amount through the original payment channel via the confirmed refund workflow.
  2. Mandatory safeguards: manager authorization required; customer preference recorded; exactly one resolution route permitted per amount; simultaneous reversal and refund prohibited; original gross bill total $T$ and settlement history preserved; all references preserved; zero duplicate value created; aggregate limits enforced; partial refunds handled up to eligible amount; allocation reversal must never be treated as a payment void.

---

### 8.2 Prior Architectural Recommendations Awaiting Explicit PO Confirmation

#### Decision A: Payment Representation Architecture
- [ ] **Option A.1: Inherited Tender in `payments` (Zero DDL)** — *Status:* **REJECTED BY ARCHITECT** (causes severe cash drawer, EDC card batch, and UPI reconciliation distortions; registry collisions).
- [ ] **Option A.2: Dedicated `ExternalReceipt` Payment Method in `payments` (Forward Migration 0018)** — *Status:* 🟡 **ARCHITECT RECOMMENDED — PENDING PO CONFIRMATION**.
- [ ] **Option A.3: Separate Allocation Ledger Table** — *Status:* **REJECTED BY ARCHITECT** (rewrites canonical formula $N$ across all services; bifurcates refunds).

#### Decision B: Value Mismatch Policy
- [ ] **Option B.1: Exact Match ($T = \text{receipt}$) & Split-Tender Overshoot ($T > \text{receipt}$) Supported; Value Undershoot ($T < \text{receipt}$) Disallowed in V1** — *Status:* 🟡 **ARCHITECT RECOMMENDED — PENDING PO CONFIRMATION**.
- [ ] **Option B.2: Allow Value Undershoot via Parent-Child Receipt Splitting** — *Status:* **DEFERRED TO FUTURE EXTENSION**.
  *Cons:* Requires heavy DDL schema restructuring of `external_money_receipts` with parent-child lineages and triggers.  
  *Architect Recommendation:* **DEFERRED TO FUTURE EXTENSION.**

---

## 9. Implementation Scope for Phase 2E.4A-2 (When Authorized)

When the Product Owner issues the implementation directive for Phase 2E.4A-2, the scope will consist of:
1. **Migration 0018:** Forward-only DDL adding `'ExternalReceipt'` to `payments.payment_method`.
2. **Domain Operation:** Author `resolveExternalReceiptToOrderOperation` in `services/api/src/domain/payment-service.ts` enforcing Rank 0 to Rank 4 lock order, Option A.2 payment insertion, Policy A.1 validation, Option B.1 value check, and receipt resolution.
3. **Fastify Staff Route:** Mount `POST /staff/v1/external-receipts/:id/resolve-order` in `services/api/src/modules/staff/staff.routes.ts`.
4. **OpenAPI Specification:** Document the endpoint and schemas in `docs/openapi/staff-v1.yaml`.
5. **Automated Test Certification:**
   - PGlite isolated DB test suite in `packages/db/src/tests/pglite-isolated-migration-rls.test.mjs` (Suite 25).
   - Fastify API integration tests in `services/api/src/tests/staff-external-receipt-api.test.mjs`.

---

## 10. Implementation-Readiness Determination

### Determination: **CONDITIONALLY READY**

**Conditions for Implementation Directive:**
1. Product Owner formally confirms **Decision A (Option A.2: Dedicated `ExternalReceipt` Payment Method)**.
2. Product Owner formally confirms **Decision B (Option B.1: Exact Match & Split-Tender Overshoot Supported; Undershoot Disallowed in V1)**.
3. Separate Product Owner Implementation Directive `PO-DIR-2E.4A-2-IMPLEMENTATION` is issued.

**Zero physical code or schema mutations have been performed.** System is locked and awaiting Product Owner confirmation.

