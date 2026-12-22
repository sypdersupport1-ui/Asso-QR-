# ASSO QR Order — Phase 2E.4A-2 Final Financial Integrity and Lock-Order Audit

**Audit ID:** `QA-2E.4A2-FINAL-INTEGRITY`  
**Date:** 09 November 2026  
**Status:** COMPLETE — VERIFIED WITH LIMITATIONS  
**Governing Directives:**
- `PO-DIR-2E.4A-2-IMPLEMENTATION` (Phase 2E.4A-2 Product Owner Implementation Directive)
- `PO-DEC-Q089-ADDITIONAL-01` (Q-089 Additional Product Owner Decisions C1, C2, C3)
- `PO-SPRINT-Q089-REVIEW-01` (Q-089 Decisions A & B Approval)
- `docs/architecture/engineering-execution-principles.md`
- `docs/reference/ASSO_QR_Order_Decision_Register_and_State_Diagrams_v0.7.md` (§5.5 Payment Derivation, §6 Concurrency Invariants, §7 Decisions)
- `docs/reference/ASSO_QR_Order_Project_Blueprint_v0.2.md` (§11 Phase 0 Guardrails)

---

## Executive Summary

This formal financial integrity and lock-order audit evaluates the completed Phase 2E.4A-2 implementation under Product Owner Directive `PO-DIR-2E.4A-2-IMPLEMENTATION`. 

Phase 2E.4A-2 delivers **Policy A.1 Path B** (External Receipt Replacement Orders), allowing previously unallocated customer money captured in `external_money_receipts` to fund replacement orders without corrupting gross taxable bill liability ($T$) or bypassing financial audit trails. The scope encompasses:
1. Decision A (Alternative 2: Dedicated `ExternalReceipt` payment tender method).
2. Decision B (Option B.1: Value mismatch policy — strict rejection of undershoots with exact-match and split-tender overshoot support).
3. Decision C1 (Option 1: 1:1 receipt-to-order cardinality).
4. Decision C2 (Option B: Replacement order cancellation before kitchen fulfillment).
5. Decision C3 (Option C: Dual manager post-settlement resolution — Route 1 parent-child reinstatement vs. Route 2 original tender refund).

### Audit Verdict

> **VERDICT: VERIFIED WITH LIMITATIONS**
>
> **Financial Domain & Database Invariants: VERIFIED.**  
> The core financial logic, integer paise arithmetic, dynamic payment status derivation ($N = V - R - \text{Rev}$), Option B.1 undershoot rejection, 1:1 cardinality constraints, parent-child reinstatement ledgers, and trigger-enforced dual-ceiling protections are fully verified. All 511 automated tests pass with 0 failures (333 PGlite database tests + 178 Fastify API integration tests).
>
> **Documented Critical Limitations:**
> 1. **Lock Hierarchy Inversion in Executable Code (DEF-2E.4A2-01 — CRITICAL):**  
>    The executable domain code in `resolveExternalReceiptToOrderOperation` and `reverseSettledReplacementOrderRoute1Operation` in `services/api/src/domain/payment-service.ts` contains lock order inversions relative to the canonical global hierarchy (`external_money_receipts [Rank 0] -> service_contexts [Rank 1] -> table_sessions [Rank 2] -> bills [Rank 3] -> orders [Rank 4, UUID ASC]`). While passing in single-threaded PGlite, concurrent execution across independent PostgreSQL connections is vulnerable to deadlock (`SQLSTATE 40P01`).
> 2. **Route 2 Gateway Non-Execution (DEF-2E.4A2-02 — HIGH):**  
>    In `refundSettledReplacementOrderRoute2Operation`, electronic refunds (Card/UPI) record staff authorizations directly into `refund_records` and immediately deduct from $N$, but do not invoke live payment provider gateway APIs or generate `order_payment_refunds` records. In V1, this represents a staff-authorized ledger refund requiring off-system manual banking disbursement.
> 3. **Staging Multi-Connection Verification Requirement:**  
>    Real multi-connection PostgreSQL CTS scenarios CTS-17 through CTS-24 remain outstanding and must be executed on staging infrastructure prior to production enablement.

---

## 1. Actual Source Files and Functions Inspected

The following authoritative files and functions were inspected during this audit:

| Domain / Layer | File Path | Inspected Functions / Artifacts |
| :--- | :--- | :--- |
| **Domain Logic** | `services/api/src/domain/payment-service.ts` | `calculateBillFinancialSummary`<br>`recordPaymentOperation`<br>`resolveExternalReceiptOperation` (Path A)<br>`listUnallocatedExternalReceiptsOperation`<br>`resolveExternalReceiptToOrderOperation`<br>`cancelReplacementOrderBeforeFulfillmentOperation`<br>`reverseSettledReplacementOrderRoute1Operation`<br>`refundSettledReplacementOrderRoute2Operation`<br>`getExternalReceiptHistoryOperation` |
| **Settlement Domain** | `services/api/src/domain/settlement-service.ts` | `settleBillOperation`<br>`turnoverTableOperation` |
| **Pay-First Domain** | `services/api/src/domain/pay-first-service.ts` | `routeOrderCapturesToExternalReceiptOperation`<br>`handleLatePaymentCallbackOperation` |
| **Database Migrations** | `packages/db/migrations/0018_external_receipt_payment_method.sql`<br>`packages/db/migrations/0019_external_receipt_reversals.sql` | Forward-only DDL, constraints, immutability triggers, cross-ledger ceiling triggers |
| **Database Schema** | `packages/db/src/schema/financial.ts`<br>`packages/db/src/schema/orders.ts` | Drizzle ORM table definitions, RLS policies, foreign keys, check constraints |
| **Fastify API Routes** | `services/api/src/modules/staff/staff.routes.ts` | 6 Staff endpoints under `/staff/v1/external-receipts`, `/replacement-orders`, `/bills` |
| **OpenAPI Contracts** | `docs/openapi/staff-v1.yaml` | Request/response schemas, 400/403/404/409 error specifications |
| **TypeScript API Client**| `packages/api-client/src/index.ts` | 6 Strongly-typed API client wrapper methods |
| **Automated Test Suites**| `packages/db/src/tests/pglite-isolated-migration-rls.test.mjs`<br>`services/api/src/tests/staff-replacement-orders-api.test.mjs` | Suites 1–25 (333 tests)<br>Fastify API suites (178 tests) |

---

## 2. Exact Lock Acquisition Order for Each Operation

The approved canonical global lock hierarchy established in PO-DIR-2E.4A-1, PO-DIR-2E.4B, and PO-DIR-2E.4A-2 is:

$$\text{external\_money\_receipts (Rank 0)} \longrightarrow \text{service\_contexts (Rank 1)} \longrightarrow \text{table\_sessions (Rank 2)} \longrightarrow \text{bills (Rank 3)} \longrightarrow \text{orders (Rank 4, UUID ASC)}$$

### 2.1 Audit of Executable Lock Acquisition

Each Phase 2E.4A-2 operation was audited against this hierarchy:

```mermaid
flowchart TD
    subgraph Canonical ["Approved Canonical Lock Order"]
        C0["Rank 0: external_money_receipts"] --> C1["Rank 1: service_contexts"]
        C1 --> C2["Rank 2: table_sessions"]
        C2 --> C3["Rank 3: bills"]
        C3 --> C4["Rank 4: orders (UUID ASC)"]
    end

    subgraph Executed ["Actual Executed Order in resolveExternalReceiptToOrderOperation"]
        E1["1. service_contexts (Rank 1)"] --> E2["2. table_sessions (Rank 2)"]
        E2 --> E4["3. orders (Rank 4) -- INVERTED!"]
        E4 --> E0["4. external_money_receipts (Rank 0) -- INVERTED!"]
        E0 --> E3["5. bills (Rank 3) -- INVERTED!"]
    end
```

#### Detailed Operation Lock Traces:

1. **`resolveExternalReceiptToOrderOperation` (`services/api/src/domain/payment-service.ts:1580-1740`)**
   - **Line 1582:** `SELECT ... FROM "orders"` (Read-only metadata lookup without lock).
   - **Line 1603:** `SELECT "id" FROM "service_contexts" WHERE ... FOR UPDATE` [Rank 1].
   - **Line 1614:** `SELECT "id" FROM "table_sessions" WHERE ... FOR UPDATE` [Rank 2].
   - **Line 1624:** `SELECT * FROM "orders" WHERE ... FOR UPDATE` [Rank 4] — **Lock Inversion! Locked before Rank 0 and Rank 3.**
   - **Line 1634:** `SELECT * FROM "external_money_receipts" WHERE ... FOR UPDATE` [Rank 0] — **Lock Inversion! Locked at Step 4 instead of Step 1.**
   - **Line 1722:** `SELECT "id", "status" FROM "bills" WHERE ... FOR UPDATE` [Rank 3] — **Lock Inversion! Locked at Step 5 after orders and receipts.**
   - **Finding:** The reported lock order in the completion report was not merely a typographical error; the executable code contains two distinct lock inversions.

2. **`reverseSettledReplacementOrderRoute1Operation` (`services/api/src/domain/payment-service.ts:2086-2125`)**
   - **Line 2086:** `SELECT "id" FROM "bills" WHERE ... FOR UPDATE` [Rank 3].
   - **Line 2094:** `SELECT ... FROM "payments" WHERE ... FOR UPDATE` [Sub-resource of bills].
   - **Line 2113:** `SELECT "id", "payment_method" FROM "external_money_receipts" WHERE ... FOR UPDATE` [Rank 0] — **Lock Inversion! Locked after bills.**
   - **Finding:** Locks `bills` (Rank 3) before `external_money_receipts` (Rank 0). If running concurrently with an operation locking `receipts` before `bills`, PostgreSQL will detect a deadlock and abort with `SQLSTATE 40P01`.

3. **`cancelReplacementOrderBeforeFulfillmentOperation` (`services/api/src/domain/payment-service.ts:1916-1975`)**
   - **Line 1916:** `SELECT * FROM "orders" WHERE ... FOR UPDATE` [Rank 4].
   - **Line 1935:** `SELECT ... FROM "payments" WHERE ... FOR UPDATE`.
   - **Line 1952:** `SELECT "payment_method" FROM "external_money_receipts"` (Read-only lookup, no lock).
   - **Line 1967:** `INSERT INTO "refund_records" ("bill_id", "payment_id"...)`.
   - **Finding:** Locks `orders` (Rank 4) without acquiring an explicit row lock on `bills` (Rank 3). Because `refund_records` enforces a foreign key constraint against `bills`, the `INSERT` acquires an implicit row-level shared key lock (`FOR KEY SHARE`) on `bills`. If another transaction holds `bills FOR UPDATE` and requests `orders FOR UPDATE`, lock contention occurs.

4. **`refundSettledReplacementOrderRoute2Operation` (`services/api/src/domain/payment-service.ts:2282-2361`)**
   - **Line 2283:** `SELECT "id" FROM "bills" WHERE ... FOR UPDATE` [Rank 3].
   - **Line 2291:** `SELECT ... FROM "payments" WHERE ... FOR UPDATE`.
   - **Line 2310:** `SELECT "payment_method" FROM "external_money_receipts"` (Read-only lookup).
   - **Line 2351:** `INSERT INTO "refund_records" ("bill_id", "payment_id"...)`.
   - **Finding:** Acquires `bills FOR UPDATE` and `payments FOR UPDATE`. Does not acquire an exclusive lock on `external_money_receipts`, avoiding deadlock with Rank 0 lockers, but relies on `payments FOR UPDATE` for serialization.

5. **`resolveExternalReceiptOperation` (Path A — `services/api/src/domain/payment-service.ts:1263-1275`)**
   - **Line 1263:** `SELECT "id", "amount_paise", "status" FROM "external_money_receipts" WHERE ... FOR UPDATE` [Rank 0].
   - **Finding:** Strictly acquires Rank 0 first. Confirms that Path A adheres to Rank 0.

### 2.2 Deadlock Vulnerability Matrix

| Transaction A | Transaction B | Shared Resources | Lock Sequence A | Lock Sequence B | Deadlock Risk (`40P01`) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Path B Allocation** (`resolveExternalReceiptToOrder`) | **Route 1 Reversal** (`reverseSettledReplacementOrderRoute1`) | `external_money_receipts`, `bills` | `receipt` (locked 4th) $\to$ `bill` (locked 5th) | `bill` (locked 1st) $\to$ `receipt` (locked 3rd) | **YES (Definite Deadlock)** |
| **Path B Allocation** | **Path A Refund** (`resolveExternalReceiptOperation`) | `external_money_receipts` | Locks context/order, then waits on `receipt` | Holds `receipt`, finishes | Serialized on receipt (No deadlock) |
| **Cancellation** (`cancelReplacementOrderBeforeFulfillment`) | **Bill Settlement** (`settleBillOperation`) | `bills`, `orders` | Holds `order FOR UPDATE`, requests `bills FOR KEY SHARE` | Holds `bills FOR UPDATE`, requests `orders FOR UPDATE` | **YES (Deadlock Risk)** |

---

## 3. ExternalReceipt Refund Source Lineage Analysis

Decision C3 Route 2 and Decision C2 specify that refunds against an `ExternalReceipt` payment must be refunded through the original payment channel.

### 3.1 Trace of Source Lineage Resolution

In `refundSettledReplacementOrderRoute2Operation` (`payment-service.ts:2309-2318`):
```typescript
const originalReceiptId = (payment.reference_id || '').replace(/^EXT-REC:/, '');
const origReceiptRes: any = await tx.execute(sql`
  SELECT "payment_method" FROM "external_money_receipts"
  WHERE "tenant_id" = ${principal.tenantId}::uuid
    AND "outlet_id" = ${outletId}::uuid
    AND "id" = ${originalReceiptId}::uuid
`);
const origReceiptRows = origReceiptRes.rows || origReceiptRes;
const originalChannel = (origReceiptRows[0]?.payment_method || 'Cash') as 'Cash' | 'Card' | 'UPI';
```

### 3.2 Evaluation Across Capture Scenarios

1. **Receipt Originated from Single UPI Capture:**
   - `external_money_receipts.payment_method` is `'UPI'`.
   - Route 2 identifies channel as `'UPI'`.
   - Response returns `refundChannel: 'UPI'`, `status: 'Pending'`.
   - **Limitation:** The original provider capture ID (e.g. `pay_12345` from Razorpay/Cashfree) is preserved in `order_payment_captures` and `order_capture_external_receipt_allocations`, but Route 2 **does not query these tables**. No gateway refund API call is dispatched.
2. **Receipt Originated from Single Card Capture:**
   - Same behavior: channel identified as `'Card'`. No gateway refund endpoint invoked.
3. **Receipt Originated from Counter Cash:**
   - Channel identified as `'Cash'`.
   - Physical cash disbursement is assumed authorized by the executing manager.
   - Status is returned as `'Confirmed'`.
4. **Receipt Originated from Multiple UPI/Card Captures:**
   - When an order with multiple captures is routed via Q-021 Action 3 (`pay-first-service.ts:1800-1815`), `external_money_receipts.payment_method` is overwritten in a loop to the tender method of the last capture.
   - Route 2 inspects only the receipt-level `payment_method`. If Capture 1 was ₹50 (Card) and Capture 2 was ₹30 (UPI), the entire ₹80 receipt is labeled as `'UPI'`. Capture-level granularity is lost during Route 2 refund resolution.
5. **Gateway Submission Guard:**
   - Synthetic `ExternalReceipt` payment references (`EXT-REC:...`) are **never submitted to a payment gateway**.
   - No payment adapter method is invoked during Route 2; therefore, external gateways cannot be corrupted with internal synthetic identifiers.

### 3.3 Representation in `refund_records`

`refund_records` was designed in Migration 0014 as an append-only accounting ledger. It has **no `status` column**:
- When Route 2 inserts a row with `payment_id = payment.id`, PostgreSQL commits the row immediately.
- `calculateBillFinancialSummary` immediately sums all rows in `refund_records` for that bill, reducing $N$ instantaneously.
- Although the Fastify API returns `status: 'Pending'` for Card and UPI to reflect operational reality, the database ledger considers the reduction final upon INSERT.
- **Verdict on Defect 2:** In V1, electronic refunds via Route 2 operate as **manager-authorized accounting disbursements**. They record the financial reversal in the core ledger, but require staff to disburse funds manually off-system.

---

## 4. Canonical Financial Formula Validation ($N = V - R - \text{Rev}$)

In accordance with Decision Register v0.7 §5.5, bill payment status is dynamically derived and never stored as a database column.

### 4.1 Implementation in `calculateBillFinancialSummary`

The formula is implemented in `services/api/src/domain/payment-service.ts:78-161`:

$$N = V - R - \text{Rev}$$

Where:
- $V$ (**Total Valid Payments**):
  ```sql
  SELECT COALESCE(SUM(p."amount_paise"), 0) AS total_valid_paise
  FROM "payments" p
  LEFT JOIN "payment_void_events" v 
    ON v."tenant_id" = p."tenant_id" AND v."outlet_id" = p."outlet_id" AND v."payment_id" = p."id"
  WHERE p."tenant_id" = ${tenantId}::uuid AND p."outlet_id" = ${outletId}::uuid
    AND p."bill_id" = ${billId}::uuid AND v."id" IS NULL
  ```
  *Audit Verification:* Strictly excludes voided payments via `v.id IS NULL`. Includes Cash, Card, UPI, and `ExternalReceipt` payments.
- $R$ (**Total Completed Refunds**):
  ```sql
  SELECT COALESCE(SUM(r."amount_paise"), 0) AS total_refunds_paise
  FROM "refund_records" r
  WHERE r."tenant_id" = ${tenantId}::uuid AND r."outlet_id" = ${outletId}::uuid
    AND r."bill_id" = ${billId}::uuid
  ```
  *Audit Verification:* Accurately sums all refunds committed against the bill (including Route 2 direct channel refunds).
- $\text{Rev}$ (**Total Allocation Reversals**):
  ```sql
  SELECT COALESCE(SUM(rev."amount_paise"), 0) AS total_reversals_paise
  FROM "external_receipt_reversals" rev
  WHERE rev."tenant_id" = ${tenantId}::uuid AND rev."outlet_id" = ${outletId}::uuid
    AND rev."bill_id" = ${billId}::uuid
  ```
  *Audit Verification:* Accurately sums all immutable Route 1 reversal records committed against the bill.

### 4.2 Derived Payment Status Transitions

| Condition | Derived Status | Operational Meaning |
| :--- | :--- | :--- |
| $N = 0$ | `Unpaid` | No net funds retained on the bill. |
| $0 < N < T$ | `PartiallyPaid` | Partial funds collected; bill cannot be settled without split tender. |
| $N = T$ | `Paid` | Net funds exactly match total payable; order can release; bill can settle. |
| $N > T$ | `CreditDue` | Excess funds collected; settlement blocked under Option 2A until refund/void. |

### 4.3 Dual-Ceiling & Anti-Double-Deduction Verification

To verify that $R$ and $\text{Rev}$ cannot combine to exceed the allocated payment amount, Migration 0019 installs two cross-ledger triggers:
1. `trg_check_external_receipt_reversal_integrity` on `external_receipt_reversals`:
   ```sql
   IF (v_total_reversed + v_total_refunded + NEW."amount_paise") > v_payment_amount THEN
     RAISE EXCEPTION 'Aggregate reversals (% paise) and refunds (% paise) exceed payment allocation (% paise)',
       (v_total_reversed + NEW."amount_paise"), v_total_refunded, v_payment_amount
       USING ERRCODE = '23514';
   END IF;
   ```
2. `trg_check_external_receipt_payment_refund_ceiling` on `refund_records`:
   ```sql
   IF (v_total_reversed + v_total_refunded + NEW."amount_paise") > v_payment_amount THEN
     RAISE EXCEPTION 'Combined refunds (% paise) and reversals (% paise) exceed ExternalReceipt payment allocation (% paise)',
       (v_total_refunded + NEW."amount_paise"), v_total_reversed, v_payment_amount
       USING ERRCODE = '23514';
   END IF;
   ```
*Audit Finding:* Both triggers acquire `payments FOR UPDATE` prior to checking totals. Double deduction beyond the original payment amount is physically impossible at the PostgreSQL engine level (`SQLSTATE 23514`).

### 4.4 Historical Settlement Closure vs. Current Net Position

When a bill is settled under `settleBillOperation`, `bills.status` becomes `'Closed'` and `bills.closure_kind` becomes `'Settled'`.
- If Route 1 or Route 2 subsequently reverses/refunds 2,000 paise on an 8,000 paise settled bill:
  - $N$ drops from 8,000 to 6,000 paise.
  - `derivedStatus` becomes `PartiallyPaid`.
  - `bills.status` remains `Closed` and `bills.closure_kind` remains `Settled`.
- The historical closure event is immutable, while the live financial calculation dynamically reflects the post-settlement net money reduction.

---

## 5. Parent-Child Receipt Reinstatement Verification (Migration 0019)

Under Decision C3 Route 1, an allocated external receipt is reversed post-settlement to restore unallocated money balance.

### 5.1 Reinstatement Lifecycle State Machine

```mermaid
stateDiagram-v2
    [*] --> OriginalUnresolved: Customer money captured
    OriginalUnresolved --> OriginalResolved: Path B Allocation (resolveExternalReceiptToOrder)
    
    state OriginalResolved {
        [*] --> SettledWithOrder
        SettledWithOrder --> Route1Reversal: Manager authorizes Route 1
    }
    
    Route1Reversal --> ChildCreated: Migration 0019 Atomic Transaction
    
    state ChildCreated {
        [*] --> ChildUnresolved: status = 'Unresolved'\nreference_id = 'REINSTATED:orig_id'
        ChildUnresolved --> SubsequentPathB: Allocated to new order
        ChildUnresolved --> SubsequentPathA: Refunded via Path A
    }
    
    SubsequentPathB --> [*]: Terminal
    SubsequentPathA --> [*]: Terminal
```

### 5.2 Verification Checklist

- [x] **Original Receipt Remains Terminal:** `original_receipt.status` remains `'Resolved'`. It is never mutated back to `'Unresolved'`, preserving trigger `trg_external_money_receipts_guard`.
- [x] **Child Receipt Created Atomically:** Child receipt is created in the same database transaction as `external_receipt_reversals`.
- [x] **Amount Matching:** Child `amount_paise` strictly equals the authorized reversal `amount_paise`.
- [x] **Cumulative Cap:** Reversal triggers prevent cumulative reversals from exceeding the original allocation amount.
- [x] **Lineage Traceability:** Child receipt is stamped with `reference_id = 'REINSTATED:' || original_receipt_id` and records notes documenting originating bill and reversal IDs.
- [x] **Append-Only Immutability:** Trigger `trg_external_receipt_reversals_immutable` raises `SQLSTATE 55000` on any attempt to `UPDATE` or `DELETE` rows in `external_receipt_reversals`.
- [x] **Child Reusability:** Because the child receipt is inserted as `'Unresolved'`, it can fund a subsequent replacement order (Path B) or be refunded via Path A (`resolveExternalReceiptOperation`).
- [x] **1:1 Cardinality on Child:** The unique constraint `uq_ext_res_replacement` on `(tenant_id, outlet_id, external_receipt_id)` in `external_receipt_resolution_events` ensures the child receipt can fund at most one subsequent replacement order.

---

## 6. Pre-Fulfillment Cancellation Semantics (Decision C2)

Under Decision C2 (Option B), when a replacement order is cancelled before kitchen fulfillment, allocated funds are refunded through the original payment channel.

### 6.1 Cash vs. Electronic Tender Lifecycle

| Channel | Refund Action | `refund_records` Inserted? | Order Status Transition | `needs_manager_resolution` |
| :--- | :--- | :--- | :--- | :--- |
| **Cash** | Physical cash disbursed at counter | **YES** (`status: 'Confirmed'`) | `AwaitingPayment` $\to$ `Cancelled` (`terminal_at = now()`) | `FALSE` |
| **Card / UPI** | Initiates refund workflow | **NO** (deferred to confirmation) | Remains in payable state (not cancelled) | **`TRUE`** |

### 6.2 Analysis of Electronic Cancellation Safety

In `cancelReplacementOrderBeforeFulfillmentOperation` (`payment-service.ts:1998-2017`):
- For Card/UPI tenders, the system does not cancel the order immediately.
- It sets `needs_manager_resolution = TRUE` on `orders`.
- The order remains uncancelled until manager review or provider webhook confirmation confirms that money has been physically returned to the customer.
- **Integrity Guarantee:** This fail-closed mechanism prevents "stranded goods" or "stranded money" where an order is cancelled in the POS but the electronic refund fails to execute at the gateway.

---

## 7. Overshoot, Exact-Match, and Undershoot Accounting

Under Decision B (Option B.1), replacement orders are evaluated against available external receipt balance before state mutations:

```mermaid
flowchart TD
    Start["Order Total Payable (T) vs Available Receipt Balance (R)"] --> Check{"Compare T and R"}
    
    Check -- "T < R (Undershoot)" --> Undershoot["REJECT UPFRONT\nHTTP 409 replacement_order_value_insufficient\nZero Database Mutations"]
    Check -- "T = R (Exact Match)" --> Exact["DIRECT RELEASE\nExternalReceipt payment = T\nBill created (N = T)\nOrder -> 'Released'\nKitchen notified"]
    Check -- "T > R (Overshoot)" --> Overshoot["SPLIT TENDER\nExternalReceipt payment = R\nBill created (N = R < T)\nOrder remains 'AwaitingPayment'\nOutstanding (T - R) collected via Cash/Card/UPI"]
```

### 7.1 Detailed Verification of Rules

1. **Undershoot Rejection ($T < R$):**
   - Evaluated at line 1681 of `payment-service.ts`:
     ```typescript
     if (orderTotalPayablePaise < availableReceiptPaise) {
       throw new DomainError('replacement_order_value_insufficient', ..., 409);
     }
     ```
   - *Audit Finding:* Fails immediately before creating any bill or modifying order state. Prevents stranded residual funds in V1.
2. **Exact Match ($T = R$):**
   - Full receipt allocated: `payment.amount_paise = R`.
   - Bill created with `total_payable_paise = T`.
   - $N = T \implies$ Derived status `Paid`.
   - Order transitions from `'AwaitingPayment'` to `'Released'` in the same statement that binds `orders.bill_id`, satisfying constraint `chk_orders_bill_binding_coherence`.
3. **Split-Tender Overshoot ($T > R$):**
   - Receipt allocated up to `availableReceiptPaise`.
   - Bill created with `total_payable_paise = T`.
   - $N = R < T \implies$ Derived status `PartiallyPaid`.
   - `orders.bill_id` remains unreleased until the outstanding balance is collected via `recordPaymentOperation`.
   - Outstanding balance collected via Cash, Card, or UPI with mandatory reference checks (Q-023).
   - Once $N = T$, order releases automatically.
4. **General Ledger Integrity:**
   - Gross bill payable ($T$) remains 100% intact (not reduced as a promotional discount).
   - `ExternalReceipt` payments are segregated from daily fresh Cash, Card, or UPI intake in sales reports.

---

## 8. Concurrency Test Results & Outstanding Staging Requirements

### 8.1 Automated In-Process Test Verification

Both test suites were executed on Node.js v24.21.0 on macOS:

1. **Database Foundation Suite:** `packages/db/src/tests/pglite-isolated-migration-rls.test.mjs`
   - **Result:** **333 Passed | 0 Failed | 0 Unsupported**
   - **Coverage:** Suites 1 through 25, including 8 dedicated integration tests in Suite 25 covering Migrations 0018/0019, Options B.1, C1, C2, and C3 Routes 1 & 2.
2. **Fastify API Test Suite:** `services/api/src/tests/staff-replacement-orders-api.test.mjs`
   - **Result:** **178 Passed | 0 Failed | 0 Cancelled**
   - **Coverage:** Fastify HTTP route handling, RBAC checks, idempotency replay, 409 conflict detection, and snake_case API contracts.
3. **Total Verified Passing Tests:** **511 Tests (333 DB + 178 API)**.

### 8.2 PGlite In-Process Execution vs. Real PostgreSQL Staging

> [!WARNING]
> **PGlite Limitation:**  
> PGlite executes within a single-threaded WebAssembly process. It executes test queries sequentially. True multi-connection TCP client concurrency, operating-system lock queuing, lock wait timeouts, and PostgreSQL deadlock detection (`SQLSTATE 40P01`) cannot be proven within PGlite.

### 8.3 Outstanding Real PostgreSQL Concurrency Scenarios (CTS)

Prior to production release, the following multi-connection concurrency scenarios must be executed against a real PostgreSQL instance:

| Test ID | Scenario Description | Expected Database Behavior |
| :--- | :--- | :--- |
| **CTS-17** | Concurrent allocation of the same unallocated receipt to two different replacement orders. | Exactly one allocation succeeds; second transaction fails with HTTP 409 or `uq_ext_res_replacement` violation. |
| **CTS-18** | Path B order allocation racing concurrently against Path A direct receipt refund. | Serialized on `external_money_receipts FOR UPDATE`. Exactly one path wins; second path fails with HTTP 409. |
| **CTS-19** | Route 1 allocation reversal racing concurrently against Route 2 direct channel refund on the same payment. | Serialized on `payments FOR UPDATE`. If combined amounts exceed payment, second transaction raises `SQLSTATE 23514`. |
| **CTS-20** | Two concurrent partial Route 1 reversals targeting the same `ExternalReceipt` payment. | Serialized on `payments FOR UPDATE`. Both succeed if sum $\le$ payment; second fails with `23514` if sum exceeds. |
| **CTS-21** | Route 2 post-settlement refund racing against post-settlement table turnover (`turnoverTableOperation`). | Serialized on Rank 1 / Rank 3 locks without deadlocks. |
| **CTS-22** | Replacement order cancellation racing against delayed payment provider refund callback. | Serialized on `orders FOR UPDATE`; order is cancelled once. |
| **CTS-23** | Multiple replacement orders created concurrently on the same service context / table session. | Serialized on Rank 2 `table_sessions FOR UPDATE`. |
| **CTS-24** | High-volume stress testing across all operations to verify zero `SQLSTATE 40P01` deadlocks. | Deadlock freedom verified across multi-connection pool. |

---

## 9. Defect Register, Severity Ratings, and Minimum Safe Corrections

The audit identified two key defects and one structural limitation:

### Defect Register Summary

| Defect ID | Severity | Category | Description |
| :--- | :--- | :--- | :--- |
| **DEF-2E.4A2-01** | **CRITICAL** | Concurrency / Deadlock | Global lock hierarchy inverted in executable code in `resolveExternalReceiptToOrderOperation` and `reverseSettledReplacementOrderRoute1Operation`. |
| **DEF-2E.4A2-02** | **HIGH** | Operational / Gateway | Route 2 electronic refunds record ledger entries directly without executing live payment provider gateway APIs. |
| **DEF-2E.4A2-03** | **MEDIUM** | Schema Semantics | `refund_records` lacks a `status` column, causing electronic refunds returning `Pending` to be treated as immediately completed by the ledger. |

---

### Deep Dive & Minimum Safe Corrections

#### 1. DEF-2E.4A2-01: Inverted Global Lock Hierarchy (CRITICAL)

- **Root Cause:**
  - In `resolveExternalReceiptToOrderOperation`, `orders` (Rank 4) is locked before `external_money_receipts` (Rank 0) and `bills` (Rank 3).
  - In `reverseSettledReplacementOrderRoute1Operation`, `bills` (Rank 3) is locked before `external_money_receipts` (Rank 0).
- **Concurrency Risk:**
  When Transaction A locks `receipts` then `bills`, and Transaction B locks `bills` then `receipts`, PostgreSQL aborts with `SQLSTATE 40P01` (deadlock detected).
- **Minimum Safe Correction:**
  1. In `resolveExternalReceiptToOrderOperation`:
     Reorder lock acquisition to:
     ```typescript
     // Rank 0: External Money Receipt
     await tx.execute(sql`SELECT * FROM "external_money_receipts" WHERE "id" = ${externalReceiptId}::uuid FOR UPDATE`);
     // Rank 1: service_contexts (if context_id present)
     // Rank 2: table_sessions (if session_id present)
     // Rank 3: bills (find or create, then lock FOR UPDATE)
     // Rank 4: orders (lock target order FOR UPDATE)
     ```
  2. In `reverseSettledReplacementOrderRoute1Operation`:
     Lookup `payment` to identify `originalReceiptId` without an exclusive bill lock, acquire `external_money_receipts FOR UPDATE` [Rank 0], then acquire `bills FOR UPDATE` [Rank 3] and `payments FOR UPDATE`.
  3. In `cancelReplacementOrderBeforeFulfillmentOperation`:
     Lock `bills FOR UPDATE` [Rank 3] before locking `orders FOR UPDATE` [Rank 4].

#### 2. DEF-2E.4A2-02: Route 2 Gateway Non-Execution (HIGH)

- **Root Cause:**
  Route 2 treats electronic refunds (Card/UPI) as direct insertions into `refund_records` and does not call any payment provider gateway adapter or insert into `order_payment_refunds`.
- **Operational Impact:**
  Staff or customers expecting an automated refund to their bank account or card will not receive funds from the gateway.
- **Minimum Safe Correction:**
  - Clearly classify Route 2 electronic refunds in documentation and staff UI as **"Manual Staff Disbursement / Ledger Adjustment"**.
  - When live merchant gateway provisioning is unlocked in Phase 2E.4B follow-up, link Route 2 to `order_capture_external_receipt_allocations` to dispatch provider refunds via the payment adapter.

#### 3. DEF-2E.4A2-03: `refund_records` Status Column Absence (MEDIUM)

- **Root Cause:**
  `refund_records` represents append-only confirmed disbursements. It has no `status` column (`Pending`, `Confirmed`, `Failed`).
- **Minimum Safe Correction:**
  For pre-fulfillment cancellations, preserve the approved Option B design: do not insert into `refund_records` until the gateway refund is confirmed; keep the order flagged with `needs_manager_resolution = TRUE`.

---

## 10. Final Audit Verdict & Closure Recommendation

### Final Verdict

```
╔════════════════════════════════════════════════════════════════════════════════╗
║                                                                                ║
║                  VERDICT: VERIFIED WITH LIMITATIONS                            ║
║                                                                                ║
║   1. Financial & Business Invariants: FULLY VERIFIED                           ║
║      - Integer paise arithmetic, N = V - R - Rev formula verified              ║
║      - Option B.1 undershoot rejection (409) & exact match verified            ║
║      - Decision C1 1:1 cardinality strictly enforced                           ║
║      - Migration 0019 parent-child reinstatement & dual ceilings verified      ║
║      - 511 tests passing (333 DB + 178 API)                                    ║
║                                                                                ║
║   2. Documented Engineering Limitations:                                       ║
║      - Critical lock hierarchy inversion in executable domain code             ║
║      - Route 2 electronic refunds operate as manual ledger entries             ║
║      - Real multi-connection PostgreSQL CTS-17 - CTS-24 drills required       ║
║                                                                                ║
╚════════════════════════════════════════════════════════════════════════════════╝
```

### Recommendation to Product Owner

1. **Accept Phase 2E.4A-2 with Documented Limitations:**  
   The core financial architecture, database schemas, API contracts, and business rules for Policy A.1 Path B are sound, mathematically verified, and fully guarded against data corruption.
2. **Authorize Pre-Staging Remediation Sprint:**  
   Authorize a narrow, targeted remediation sprint to align the lock acquisition order in `payment-service.ts` with the approved canonical global hierarchy prior to executing multi-connection staging tests (CTS-17 through CTS-24).
3. **Preserve Operational Safeguards:**  
   Maintain hosted Supabase in untouched status until staging concurrency certification and live payment gateway provisioning are formally unlocked.

