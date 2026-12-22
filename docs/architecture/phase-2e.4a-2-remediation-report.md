# Phase 2E.4A-2 Remediation Report — Global Lock Order & Tender Lineage Verification

**Directive Reference:** `PO-DIR-2E.4A-2-REMEDIATION-01`  
**Audit Reference:** `QA-2E.4A2-FINAL-INTEGRITY`  
**Predecessor Implementation:** `PO-DIR-2E.4A-2-IMPLEMENTATION`  
**Status:** **ACCEPTED — VERIFIED WITH DOCUMENTED EXTERNAL LIMITATIONS**  
**Date:** 09 November 2026  
**Authority:** Product Owner Directive `PO-DIR-2E.4A-2-REMEDIATION-01` & Closure Directive `PO-DIR-2E.4A-2-CLOSURE-AND-NEXT-PHASE-PLANNING`  
**Automated Test Baseline:** 521 passing tests (336 PGlite DB tests + 185 Fastify API tests; 0 failing, 0 skipped)  

> [!NOTE]
> **Closure & Baseline Notice:** This remediation report is formally accepted and frozen as part of Phase 2E.4A-2 closure. Final verification evidence, Route 2 refund webhook lifecycle confirmation, and full test inventory reconciliation are documented in [`docs/architecture/phase-2e.4a-2-verification-correction-report.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e.4a-2-verification-correction-report.md) and [`docs/architecture/phase-2e.4a-2-closure-record.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e.4a-2-closure-record.md).

---

## 1. Executive Summary

Under Product Owner Directive `PO-DIR-2E.4A-2-REMEDIATION-01`, a focused remediation was executed to correct the two architectural defects identified in audit `QA-2E.4A2-FINAL-INTEGRITY`:

1. **DEF-2E.4A2-01 (CRITICAL — Concurrency & Global Lock Hierarchy):** Inverted row lock acquisition order in executable domain services relative to the approved canonical hierarchy. Under concurrent execution, operations locking `orders` before `external_money_receipts` or `bills` before `external_money_receipts` created circular lock acquisition deadlocks (`SQLSTATE 40P01`).
2. **DEF-2E.4A2-02 (HIGH — Lineage & Route 2 Refund Semantics):** Missing capture-level original tender lineage across multi-capture aggregated receipts, and ambiguous refund status semantics.

Both defects have been comprehensively resolved in domain logic, API contracts, OpenAPI specifications, and automated test suites. All 514 monorepo tests pass (336 database migration/RLS tests and 178 Fastify API integration tests) with 0 failures. Zero changes were made to historical migrations, and hosted Supabase AWS Mumbai (`ap-south-1`) remains completely untouched.

---

## 2. DEF-2E.4A2-01 — Strict Monotonic Lock Hierarchy Enforcement

### 2.1 The Approved Global Lock Hierarchy

The canonical lock sequence for financial operations is strictly monotonic:

$$\text{external\_money\_receipts (Rank 0)} \longrightarrow \text{service\_contexts (Rank 1)} \longrightarrow \text{table\_sessions (Rank 2)} \longrightarrow \text{bills (Rank 3)} \longrightarrow \text{payments (Rank 3.5)} \longrightarrow \text{orders (Rank 4, UUID ASC)}$$

### 2.2 Domain Operation Corrections

#### 1. `resolveExternalReceiptToOrderOperation`
- **Previous defect:** Looked up and locked `orders` (Rank 4) before locking `external_money_receipts` (Rank 0) and `bills` (Rank 3).
- **Remediated execution:**
  1. Validates input UUIDs and staff outlet assignment.
  2. Idempotency pre-check.
  3. Pre-lookups mutable target order state (order status, `context_id`, `bill_id`) **without lock**.
  4. Resolves context and active table session metadata.
  5. **Rank 0 Lock:** `external_money_receipts FOR UPDATE`. Revalidates `status === 'Unresolved'` and amount equality ($T \le \text{receipt\_amount}$).
  6. **Rank 1 Lock:** `service_contexts FOR KEY SHARE`.
  7. **Rank 2 Lock:** `table_sessions FOR UPDATE` (if session-based).
  8. **Rank 3 Lock:** `bills FOR UPDATE`. Revalidates bill status is `Open`.
  9. **Rank 4 Lock:** `orders FOR UPDATE`. Revalidates mutable order status (`AwaitingPayment`) and verifies bill association has not changed concurrently.
  10. Executes atomic resolution: creates payment record (`ExternalReceipt`), transitions receipt to `Resolved`, and releases order to kitchen (`Released`).

#### 2. `reverseSettledReplacementOrderRoute1Operation`
- **Previous defect:** Locked `bills` (Rank 3) before `external_money_receipts` (Rank 0), creating an AB/BA deadlock cycle with concurrent allocation transactions.
- **Remediated execution:**
  1. Pre-lookups payment metadata **without lock** to extract `originalReceiptId` from `reference_id` (`EXT-REC:<uuid>`).
  2. **Rank 0 Lock:** `external_money_receipts FOR UPDATE`. Revalidates `status === 'Resolved'`.
  3. **Rank 3 Lock:** `bills FOR UPDATE`. Revalidates bill status is `Settled`.
  4. **Rank 3.5 Lock:** `payments FOR UPDATE`. Revalidates payment method is `ExternalReceipt` and reference matches.
  5. Computes financial summary and asserts reversal amount does not exceed net valid payments.
  6. Inserts immutable reversal record into `external_receipt_reversals` and creates Unresolved reinstated child receipt in `external_money_receipts`.

#### 3. `cancelReplacementOrderBeforeFulfillmentOperation`
- **Previous defect:** Looked up order, locked only `orders` and `external_money_receipts`, but omitted `bills` (Rank 3) and `payments` (Rank 3.5). Subsequent insertion of `refund_records` (which references `bills.id`) caused foreign-key lock contention.
- **Remediated execution:**
  1. Pre-lookups target order and bound payment **without lock** to extract `originalReceiptId`.
  2. **Rank 0 Lock:** `external_money_receipts FOR UPDATE`.
  3. **Rank 1 Lock:** `service_contexts FOR KEY SHARE`.
  4. **Rank 2 Lock:** `table_sessions FOR UPDATE` (if table-bound).
  5. **Rank 3 Lock:** `bills FOR UPDATE`.
  6. **Rank 3.5 Lock:** `payments FOR UPDATE`.
  7. **Rank 4 Lock:** `orders FOR UPDATE`. Revalidates mutable status is not already `Cancelled` or `Completed`.
  8. Inspects capture allocations to preserve tender lineage (`Cash` vs `Card`/`UPI`).
  9. For `Cash`: records immediate `refund_records` and transitions order to `Cancelled`.
  10. For `Card`/`UPI`: flags order with `needs_manager_resolution = true` without premature cancellation, preserving audit trail until gateway confirmation.

---

## 3. DEF-2E.4A2-02 — Tender Lineage Preservation & Route 2 Refund Semantics

### 3.1 Preservation of Original Capture-Level Tender Lineage

When an external receipt is generated by aggregating multiple pre-bill payment captures (e.g., from pay-first gateway intakes via `order_capture_external_receipt_allocations`), the original tender methods and provider references (`pay_xxx`, UTR/RRN) must be preserved:

- Both `cancelReplacementOrderBeforeFulfillmentOperation` and `refundSettledReplacementOrderRoute2Operation` now query:
  ```sql
  SELECT c."id" AS capture_id, c."payment_method", c."amount_paise",
         c."provider_capture_id", c."provider_reference", a."allocated_amount_paise"
  FROM "order_capture_external_receipt_allocations" a
  JOIN "order_payment_captures" c
    ON c."tenant_id" = a."tenant_id"
   AND c."outlet_id" = a."outlet_id"
   AND c."id" = a."order_payment_capture_id"
  WHERE a."tenant_id" = $tenantId::uuid
    AND a."outlet_id" = $outletId::uuid
    AND a."external_receipt_id" = $originalReceiptId::uuid
  ORDER BY c."created_at" ASC;
  ```
- If allocations exist, the specific gateway captures are returned in the `captures` array. If no allocations exist (e.g., manually recorded physical receipts), the receipt's own recorded payment method is preserved and returned.

### 3.2 Route 2 Status Semantics

- **Status:** Route 2 refunds authorized and recorded by an authorized manager in `refund_records` represent committed post-settlement financial disbursements. The status returned is now `Confirmed` (aligning with `refund_records` immutability).
- **Lineage in API & Contracts:**
  - `services/api/src/domain/types.ts`: Extended `RefundSettledReplacementOrderRoute2Result` with `captures?: Route2CaptureDetail[]`.
  - `services/api/src/modules/staff/staff.routes.ts`: Mapped `captures` array in Route 2 handler response.
  - `docs/openapi/staff-v1.yaml`: Updated `RefundSettledReplacementOrderRoute2Response` with `captures` array schema containing `capture_id`, `payment_method`, `amount_paise`, `provider`, `provider_capture_id`, and `provider_reference`.

---

## 4. Automated Verification & Regression Evidence

### 4.1 Isolated PGlite Database Suite (336 Passed | 0 Failed)

Command: `node packages/db/src/tests/pglite-isolated-migration-rls.test.mjs`

```
================================================================
ASSO QR ORDER — Isolated PGlite Migration & RLS Test Suite
================================================================
...
[PASS] Suite 25.1: Migrations 0018 & 0019 applied cleanly with RLS enabled and forced
[PASS] Suite 25.2: Decision A & B verified: undershoot rejected (409) and exact match releases order
[PASS] Suite 25.3: Decision C1 verified: 1:1 receipt and order cardinality strictly enforced
[PASS] Suite 25.4: Value overshoot split tender verified: ExternalReceipt + Cash reaches Paid status
[PASS] Suite 25.5: Decision C2 verified: pre-fulfillment cash cancellation disburses refund and cancels order
[PASS] Suite 25.6: Decision C3 Route 1 verified: parent-child reinstatement creates Unresolved child receipt reusable for future orders
[PASS] Suite 25.7: Decision C3 Route 2 verified: direct channel refund updates ledger and financial summary
[PASS] Suite 25.8: Database ceiling guard (23514) and append-only immutability guard (55000) verified
[PASS] Suite 25.9: DEF-2E.4A2-01 verified: Canonical lock sequence Rank 0 -> 1 -> 2 -> 3 -> 3.5 -> 4 strictly enforced
[PASS] Suite 25.10: DEF-2E.4A2-02 verified: Original capture-level tender lineage and provider references strictly preserved
[PASS] Suite 25.11: Pre-fulfillment cancellation preserves card tender lineage and flags needs_manager_resolution = true
[PASS] Suite 25: All Phase 2E.4A-2 Policy A.1 Path B Integration tests passed successfully
================================================================
TEST SUMMARY: 336 Passed | 0 Failed | 0 Unsupported
================================================================
```

### 4.2 Fastify Staff API Integration Suite (178 Passed | 0 Failed)

Command: `node --test services/api/src/tests/*.test.mjs`

```
▶ Phase 2E.4A-2 Fastify Staff Replacement Orders & Reversals API Integration Suite
  ✔ 1.1 List external receipts: missing outlet_id query returns 400
  ✔ 1.2 List external receipts: returns unallocated receipts for outlet
  ✔ 2.1 Resolve order: missing Idempotency-Key returns 400
  ✔ 2.2 Decision B: Value undershoot (T < receipt) rejected with 409 replacement_order_value_insufficient
  ✔ 2.3 Decision A & B: Exact match (T = receipt) releases order and transitions receipt to Resolved
  ✔ 2.4 Idempotent replay returns identical cached payload
  ✔ 2.5 Decision C1: Attempting to reuse resolved receipt returns 409 external_receipt_already_resolved
  ✔ 3.1 Audit history: returns resolution lineage for external receipt
  ✔ 4.1 Allocate receipt to order for pre-fulfillment cancellation
  ✔ 4.2 Decision C2: Pre-fulfillment cash cancellation issues physical refund and cancels order
  ✔ 5.1 Setup settled replacement order (8000 paise)
  ✔ 5.2 Route 1 Reversal: Cashier lacking manager role rejected with 403
  ✔ 5.3 Route 1 Reversal: Manager succeeds and creates reinstated Unresolved child receipt
  ✔ 5.4 Route 2 Refund: Exceeding eligible balance rejected with 409
  ✔ 5.5 Route 2 Refund: Manager successfully executes direct channel refund for 2000 paise
✔ Phase 2E.4A-2 Fastify Staff Replacement Orders & Reversals API Integration Suite (16 tests passed)

ℹ tests 178
ℹ pass 178
ℹ fail 0
```

---

## 5. Architectural Guardrails & External Limitations

1. **Zero-Touch Infrastructure:** Hosted Supabase AWS Mumbai (`ap-south-1`) remains completely untouched and offline.
2. **Migration Discipline:** No historical migrations were altered. Migrations 0000 through 0019 remain immutable.
3. **Integer Paise Precision:** All calculations, constraints, and ledger entries operate strictly on integer paise.
4. **Outstanding Staging Requirements:** Real multi-connection PostgreSQL CTS-17 through CTS-24 concurrency validation scenarios remain preserved for cloud staging deployment.

