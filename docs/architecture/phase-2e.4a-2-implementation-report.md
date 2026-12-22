# Phase 2E.4A-2 Implementation Report — External Receipt Replacement Orders & Reversals

**Directive ID:** `PO-DIR-2E.4A-2-IMPLEMENTATION`  
**Phase:** Phase 2E.4A-2 — External Receipt Replacement Orders (Policy A.1 Path B)  
**Predecessor:** Phase 2E.4A-1 & Phase 2E.4B  
**Authority:** Product Owner  
**Status:** IMPLEMENTED & CERTIFIED  
**Date:** 09 November 2026  

---

## 1. Executive Summary

Phase 2E.4A-2 has been successfully implemented, verified, and certified in accordance with Product Owner Directive `PO-DIR-2E.4A-2-IMPLEMENTATION`. 

This release delivers the complete operational and financial architecture for **Policy A.1 Path B**: allowing previously unallocated customer money captured in `external_money_receipts` (from abandoned pay-first orders, soundbox unlinked payments, or walk-in corrections) to fund dedicated replacement orders without treating customer money as an artificial discount or eroding gross taxable liability ($T$).

### Approved Decisions Implemented:
1. **Decision A (Alternative 2: Dedicated `ExternalReceipt` Payment Method):**  
   Added `'ExternalReceipt'` as a distinct payment tender in `payments` referencing `'EXT-REC:' || external_receipt_id`. Does not pollute `payment_reference_registry` (which remains dedicated to merchant card slips and UPI UTRs).
2. **Decision B (Option B.1: Value Mismatch Policy):**  
   - Exact match ($T = \text{receipt}$): releases order into kitchen directly ($N = T$).  
   - Overshoot ($T > \text{receipt}$): allows split tender; external receipt covers partial balance and remainder is collected via Cash, Card, or UPI tender.  
   - Undershoot ($T < \text{receipt}$): strictly rejected upfront with HTTP 409 `replacement_order_value_insufficient`, preventing stranded unallocated funds in V1.
3. **Decision C1 (Option 1: 1:1 Receipt Cardinality):**  
   Strict 1:1 cardinality enforced via database constraint `uq_ext_res_replacement` and domain lock ordering: 1 external receipt can fund at most 1 replacement order, and 1 replacement order can consume at most 1 external receipt.
4. **Decision C2 (Option B: Replacement Order Cancellation Before Fulfillment):**  
   If a replacement order is cancelled prior to kitchen preparation, allocated funds are refunded through the original tender channel:
   - Cash: physically disbursed and recorded as `Confirmed` in `refund_records`; order status transitions to `Cancelled`.
   - Card/UPI: initiates refund via payment provider adapter; marks `needs_manager_resolution = TRUE` until provider callback confirms refund, keeping order uncancelled until money is returned.
5. **Decision C3 (Option C: Post-Settlement Resolution — Dual Manager Routes):**  
   Provides authorized managers with two distinct post-settlement resolution mechanisms:
   - **Route 1 (Restore Unallocated Balance):** Restores unallocated money via immutable parent-child reinstatement into `external_receipt_reversals`, generating a fresh `Unresolved` child receipt in `external_money_receipts` (`reference_id = 'REINSTATED:' || orig_id`) reusable for future orders.
   - **Route 2 (Original Tender Channel Refund):** Records a direct refund through the original tender channel in `refund_records` against the `ExternalReceipt` payment, strictly bounded by the cumulative ceiling $\sum \text{reversals} + \sum \text{refunds} \le \text{payment.amount\_paise}$.

---

## 2. Forward-Only Database Migrations

### 2.1 Migration 0018 (`0018_external_receipt_payment_method.sql`)
- Drops check constraint `chk_payments_payment_method` on `payments`.
- Recreates `chk_payments_payment_method` to include `'ExternalReceipt'`:
  ```sql
  CHECK (payment_method IN ('Cash', 'Card', 'UPI', 'ExternalReceipt'))
  ```
- Drops check constraint `chk_payments_ref_by_method`.
- Recreates `chk_payments_ref_by_method` to enforce that `'ExternalReceipt'` payments require a non-empty `reference_id` starting with `'EXT-REC:'`:
  ```sql
  CHECK (
    (payment_method = 'Cash' AND reference_id IS NULL)
    OR
    (payment_method IN ('Card', 'UPI') AND reference_id IS NOT NULL AND length(btrim(reference_id)) > 0)
    OR
    (payment_method = 'ExternalReceipt' AND reference_id IS NOT NULL AND reference_id LIKE 'EXT-REC:%')
  )
  ```
- Ensures least-privilege role `asso_app_user` retains necessary `SELECT, INSERT` privileges.

### 2.2 Migration 0019 (`0019_external_receipt_reversals.sql`)
- Creates dedicated table `external_receipt_reversals`:
  - `id`: uuid PK
  - `tenant_id`, `outlet_id`: uuid NOT NULL
  - `original_receipt_id`: uuid FK -> `external_money_receipts`
  - `replacement_order_id`: uuid FK -> `orders`
  - `bill_id`: uuid FK -> `bills`
  - `payment_id`: uuid FK -> `payments`
  - `reinstated_receipt_id`: uuid FK -> `external_money_receipts`
  - `amount_paise`: integer NOT NULL (`> 0`)
  - `resolution_route`: text NOT NULL (`RestoreUnallocatedBalance`, `OriginalChannelRefund`)
  - `reversed_by_staff_id`: uuid FK -> `staff_users`
  - `customer_preference`: text NOT NULL non-empty
  - `reason`: text NOT NULL non-empty
  - `idempotency_key`: text NOT NULL UNIQUE
  - `created_at`: timestamptz NOT NULL
- **Append-Only Immutability Guard:** Trigger `trg_external_receipt_reversals_immutable` raising SQLSTATE `55000` on any UPDATE or DELETE attempt.
- **Cross-Ledger Ceiling Guard:** Function `fn_check_external_receipt_reversal_integrity()` and trigger `trg_check_external_receipt_reversal_integrity` acquiring `FOR UPDATE` lock on `payments` and asserting that cumulative reversals plus cumulative refunds do not exceed the original payment allocation amount.
- **Bi-Directional Ceiling Guard on Refunds:** Trigger `trg_check_external_receipt_payment_refund_ceiling` on `refund_records` ensuring new refunds against an `ExternalReceipt` payment do not exceed the remaining balance after deducting existing reversals.
- **Row-Level Security:** Enables and forces RLS on `external_receipt_reversals` for tenant isolation. Grants `SELECT, INSERT` to `asso_app_user`.

---

## 3. Financial Domain Architecture & Canonical Formula $N$

In accordance with Decision Register v0.7 §5.5, payment status is derived dynamically in memory and never stored as a database column.

The canonical formula for Net Valid Money ($N$) is updated to account for post-settlement allocation reversals:

$$N = V - R - \text{Rev}$$

Where:
- $V = \sum \text{valid payments}$ (including Cash, Card, UPI, and ExternalReceipt tender)
- $R = \sum \text{refunds}$ (from `refund_records`)
- $\text{Rev} = \sum \text{reversals}$ (from `external_receipt_reversals`)

### `calculateBillFinancialSummary`:
- Checks `SELECT to_regclass('public.external_receipt_reversals')` dynamically to prevent aborted transaction states across migration baselines.
- Calculates `totalReversalsPaise`.
- Derives `netValidPaise = totalValidPaymentsPaise - totalRefundsPaise - totalReversalsPaise`.
- Determines `derivedStatus`:
  - $N = 0 \implies \text{Unpaid}$
  - $0 < N < T \implies \text{PartiallyPaid}$
  - $N = T \implies \text{Paid}$
  - $N > T \implies \text{CreditDue}$

---

## 4. Concurrency & Global Lock Hierarchy

Phase 2E.4A-2 enforces the strict canonical 5-tier global lock hierarchy to eliminate deadlocks and ensure race-free state transitions:

$$\text{service\_contexts (Rank 1)} \longrightarrow \text{table\_sessions (Rank 2)} \longrightarrow \text{bills (Rank 3)} \longrightarrow \text{orders (Rank 4)} \longrightarrow \text{external\_money\_receipts (Rank 5)}$$

### Locking & Invariant Highlights:
1. **Value Mismatch Pre-Check:** Before creating bills or mutating state, the target order and external receipt are inspected. Value undershoot ($T < \text{receipt}$) fails immediately with HTTP 409 `replacement_order_value_insufficient`, leaving database state untouched.
2. **Order Bill Binding Coherence:** When an exact match ($T = \text{receipt}$) occurs, the order transitions from `'AwaitingPayment'` to `'Released'`, daily order number is allocated, and `bill_id` is bound atomically in a single statement, satisfying constraint `chk_orders_bill_binding_coherence`.
3. **Split-Tender Overshoot:** When $T > \text{receipt}$, the bill is created with status `Open`, the `ExternalReceipt` tender is recorded, and `orders.bill_id` remains NULL until full balance is collected via `recordPaymentOperation`. When $N = T$ is achieved, the order is automatically released.

---

## 5. Staff Fastify HTTP API & OpenAPI Contracts

Six authoritative REST endpoints were mounted in `services/api/src/modules/staff/staff.routes.ts` and specified in `docs/openapi/staff-v1.yaml`:

| Method | Endpoint | Description | Auth / Role |
| :--- | :--- | :--- | :--- |
| `GET` | `/staff/v1/external-receipts` | Lists unallocated external receipts for an outlet | Staff (`pos.collect_payment`) |
| `POST` | `/staff/v1/external-receipts/:id/resolve-order` | Allocates unallocated receipt to replacement order | Staff (`pos.collect_payment`) |
| `GET` | `/staff/v1/external-receipts/:id/history` | Retrieves full resolution lineage & reversal history | Staff |
| `POST` | `/staff/v1/replacement-orders/:id/cancel-refund` | Pre-fulfillment cancellation & tender refund | Staff (`orders.cancel`) |
| `POST` | `/staff/v1/bills/:id/reversal-route-1` | Route 1: Post-settlement parent-child reinstatement | Manager Authority |
| `POST` | `/staff/v1/bills/:id/refund-route-2` | Route 2: Post-settlement direct channel refund | Manager Authority |

All endpoints require the `Idempotency-Key` HTTP header on mutations, enforce strict outlet assignment checks, and emit structured JSON responses with snake_case field formatting.

---

## 6. TypeScript API Client Bridge

Methods added to `packages/api-client/src/index.ts`:
- `listExternalReceipts(outletId: string)`
- `resolveExternalReceiptToOrder(externalReceiptId: string, payload: { outlet_id: string; order_id: string }, idempotencyKey: string)`
- `getExternalReceiptHistory(externalReceiptId: string, outletId: string)`
- `cancelReplacementOrderBeforeFulfillment(orderId: string, payload: { outlet_id: string; reason: string }, idempotencyKey: string)`
- `reverseSettledReplacementOrderRoute1(billId: string, payload: { outlet_id: string; payment_id: string; amount_paise: number; reason: string; customer_preference: string }, idempotencyKey: string)`
- `refundSettledReplacementOrderRoute2(billId: string, payload: { outlet_id: string; payment_id: string; amount_paise: number; reason: string }, idempotencyKey: string)`

---

## 7. Verification & Automated Test Certification

The phase implementation was certified through automated test suites running against isolated in-memory PostgreSQL instances:

### 7.1 Database & Concurrency Test Suite (`npm run db:test`)
- **Suite 25 (Phase 2E.4A-2 Integration Suite):**
  - **25.1:** Migrations 0018 & 0019 applied cleanly with RLS enabled and forced.
  - **25.2:** Decision A & B verified: undershoot rejected (409) and exact match releases order.
  - **25.3:** Decision C1 verified: 1:1 receipt and order cardinality strictly enforced.
  - **25.4:** Value overshoot split tender verified: ExternalReceipt + Cash reaches Paid status.
  - **25.5:** Decision C2 verified: pre-fulfillment cash cancellation disburses refund and cancels order.
  - **25.6:** Decision C3 Route 1 verified: parent-child reinstatement creates Unresolved child receipt reusable for future orders.
  - **25.7:** Decision C3 Route 2 verified: direct channel refund updates ledger and financial summary.
  - **25.8:** Database ceiling guard (23514) and append-only immutability guard (55000) verified.
- **Result:** **333/333 tests passing** (100% pass rate).

### 7.2 Fastify API Integration Test Suite (`npm run test:api`)
- Fastify HTTP test suite `services/api/src/tests/staff-replacement-orders-api.test.mjs` verifying all 6 routes, RBAC boundaries, idempotency replay, and error schemas.
- **Result:** **178/178 tests passing** (100% pass rate).

**Monorepo Test Total:** **511 automated tests passing** across database, domain, and API layers.

---

## 8. Governance & Security Check

- **Hosted Supabase aws-0-ap-south-1:** Zero network connections or schema modifications attempted. Hosted status remains untouched and preserved.
- **Integer Paise Arithmetic:** All monetary amounts remain strictly integers in paise (INR $\times$ 100); zero floating-point math introduced.
- **Core Security Guards:** `trg_external_money_receipts_guard` and `fn_prevent_mixed_resolution_events` remain fully active and enforced.
- **Decision Status:** Q-089 is formally marked **CONFIRMED & IMPLEMENTED**.

