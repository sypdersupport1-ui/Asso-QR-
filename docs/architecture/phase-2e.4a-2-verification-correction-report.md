# Phase 2E.4A-2 — Route 2 Refund Semantics & Concurrency Verification Correction Report

**Document ID:** `QA-2E.4A2-VERIFICATION-CORRECTION-REPORT`  
**Directive Reference:** `PO-DIR-2E.4A-2-VERIFICATION-CORRECTION-01`  
**Baseline Directive:** `PO-DIR-2E.4A-2-REMEDIATION-01`  
**Audit Baseline:** `QA-2E.4A2-FINAL-INTEGRITY`  
**Authority:** Product Owner Directives `PO-DIR-2E.4A-2-VERIFICATION-CORRECTION-01`, `PO-DIR-2E.4A-2-FINAL-EVIDENCE-RECONCILIATION`, & `PO-DIR-2E.4A-2-CLOSURE-AND-NEXT-PHASE-PLANNING`  
**Date:** 09 November 2026  
**Status:** **ACCEPTED — VERIFIED WITH DOCUMENTED EXTERNAL LIMITATIONS**  
**Automated Test Baseline:** 521 passed, 0 failed, 0 skipped (336 PGlite DB tests + 185 Fastify API tests)  

---

## Executive Summary

Under Product Owner Directive `PO-DIR-2E.4A-2-VERIFICATION-CORRECTION-01`, this engineering effort resolved the final financial integrity and lifecycle ambiguity identified in Phase 2E.4A-2 (Policy A.1 Path B Replacement Orders & Post-Settlement Decision C3). Specifically, Route 2 post-settlement direct channel refunds previously returned `status: 'Confirmed'` immediately upon database transaction commit, creating an unacceptable divergence between database ledger entries and real-world money movement.

This verification correction has established strict financial semantics, forward-only schema migration `0020_route2_refund_lifecycle.sql`, domain ledger separation, authenticated payment gateway webhook lifecycle confirmation, physical cash drawer disbursement verification, and mutual-exclusion in-flight headroom reservations.

In strict compliance with Product Owner instructions and workspace rules, an audit of the local environment determined that no authorized multi-connection PostgreSQL instance is running on port 5432, and hosted Supabase infrastructure (`ap-south-1`) remains untouched. Consequently, concurrency test scenarios **CTS-17 through CTS-24 are reported with zero fabrication as NOT EXECUTED — EXTERNAL VALIDATION PENDING**.

The monorepo test suite achieves 100% pass rates across all isolated database tests (336 passing tests, 0 failures from `node packages/db/src/tests/pglite-isolated-migration-rls.test.mjs`) and Fastify API integration suites (185 passing tests, 0 failures across all 8 files from `node --test services/api/src/tests/*.test.mjs`; 521 passing tests monorepo-wide). Zero tests failed, zero tests skipped.

---

## 1. Route 2 Refund Semantics Correction

### 1.1 Before-and-After Semantics Comparison

| Dimension | Pre-Correction Implementation (`PO-DIR-2E.4A-2-REMEDIATION-01`) | Corrected Implementation (`PO-DIR-2E.4A-2-VERIFICATION-CORRECTION-01`) |
| :--- | :--- | :--- |
| **Card & UPI Initial Status** | `Confirmed` returned immediately upon HTTP POST. | `Pending` returned upon HTTP POST. |
| **Card & UPI Ledger Insertion** | Inserted directly into `refund_records` and `order_payment_refunds` as `Confirmed`. | Inserts into `order_payment_refunds` with `status: 'Pending'`. **Zero rows inserted into `refund_records`**. |
| **Card & UPI Confirmation Mechanism** | Synthetic/simulated; committed DB row treated as confirmed money return. | Asynchronous webhook callback via `POST /customer/v1/payments/refund-callback` enforcing HMAC-SHA256 signature verification over raw request body. |
| **Gateway Reference Integrity** | Risk of sending synthetic `ExternalReceipt` reference to payment gateway. | Dispatches against original capture-level provider references (`provider_capture_id`, e.g. `pay_card_001`, `pay_upi_002`) resolved via `order_capture_external_receipt_allocations`. |
| **Cash Refund Status** | `Confirmed` returned immediately upon HTTP POST without verifying physical cash handover. | `Pending` when `physical_disbursement_recorded` is omitted or false. Returns `Confirmed` **only** when authorized staff explicitly records physical cash disbursement via `POST /staff/v1/refunds/:id/confirm-cash-disbursement` or passes verified flag. |
| **Formula $N = V - R - \text{Rev}$ Purity** | $R$ incremented and $N$ reduced prematurely before money left gateway or physical drawer. | Invariant strictly preserved: Only genuinely **Confirmed** refunds increment $R$ and reduce $N$. Pending and Failed refunds have zero effect on $R$ or $N$. |
| **Headroom Reservation & Mutual Exclusion** | In-flight pending refund did not block Route 1 reversal from consuming the same unrefunded headroom. | Both Route 1 reversals and Route 2 refunds subtract `total_reversed + total_confirmed + total_pending` from payment amount. Pending Route 2 refunds reserve headroom and block concurrent Route 1 reversals. |
| **Failed Webhook Outcome** | Unhandled or left ledger in inconsistent state. | Atomically transitions `order_payment_refunds` to `Failed`, releases in-flight headroom, and never inserts into `refund_records`. |
| **Callback Idempotency** | Potential duplicate insertions on repeated gateway callbacks. | Strict terminal replay: returns `outcome: 'refund_already_terminal'`, `isReplay: true`, and zero additional ledger rows. |

---

### 1.2 Ledger Separation & Financial Invariants

To eliminate financial ambiguity between *refund intent* and *completed money movement*, the system implements a strict two-tier ledger architecture:

```
┌────────────────────────────────────────────────────────────────────────┐
│                        Staff Refund Request (POST)                     │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │
                                    ▼
┌────────────────────────────────────────────────────────────────────────┐
│            order_payment_refunds (Intent & In-Flight Reservation)      │
│  - status: 'Pending'                                                   │
│  - amount_paise: reserves unrefunded headroom                          │
│  - Does NOT affect Bill Financial Summary (R = 0, N unchanged)         │
└───────────────────┬────────────────────────────────┬───────────────────┘
                    │                                │
     [Card / UPI Electronic Callback]    [Cash Drawer Physical Handover]
                    │                                │
                    ▼                                ▼
     POST /payments/refund-callback     POST /refunds/:id/confirm-cash
     (HMAC-SHA256 Verified Webhook)     (Manager Authority Verified)
                    │                                │
                    ├────────────────────────────────┤
                    ▼                                ▼
┌────────────────────────────────────────────────────────────────────────┐
│                        Refund Execution Outcome                        │
│                                                                        │
│   IF Confirmed:                                                        │
│     1. UPDATE order_payment_refunds SET status = 'Confirmed'           │
│     2. INSERT INTO refund_records (Immutable Financial Ledger)        │
│     3. Bill Financial Summary dynamically updates:                     │
│        - R (total_refunds_paise) += amount_paise                       │
│        - N (net_valid_paise) -= amount_paise                           │
│                                                                        │
│   IF Failed:                                                           │
│     1. UPDATE order_payment_refunds SET status = 'Failed'              │
│     2. Zero insertion into refund_records                              │
│     3. In-flight headroom released (R and N remain untouched)          │
└────────────────────────────────────────────────────────────────────────┘
```

#### Mathematical Proof of Invariant $N = V - R - \text{Rev}$
The bill's net valid tender $N$ is dynamically calculated by `calculateBillFinancialSummary`:
$$N = V - R - \text{Rev}$$
where:
- $V = \sum \text{payments.amount\_paise}$ (excluding voided payments)
- $R = \sum \text{refund\_records.amount\_paise}$ (only completed disbursements)
- $\text{Rev} = \sum \text{external\_receipt\_reversals.amount\_paise}$ (reinstated unallocated balances)

Because pending and failed refunds exist only in `order_payment_refunds` and are **never inserted into `refund_records`**, they do not alter $R$. Thus, $N$ remains mathematically pure and accurately reflects true settled money until the customer actually receives the funds.

#### Mutual Exclusion & Headroom Ceiling
To guarantee that Route 1 allocation reversals and Route 2 direct channel refunds cannot double-spend the same money, both operations calculate available headroom as:
$$\text{Headroom} = \text{PaymentAmount} - ( \text{TotalReversed} + \text{TotalRefundedConfirmed} + \text{TotalRefundedPending} )$$
If a manager initiates a Route 2 refund of 2,000 paise on an 8,000 paise bill with 3,000 paise already reversed via Route 1:
$$\text{Headroom} = 8000 - (3000 + 0 + 2000) = 3000 \text{ paise}$$
Any subsequent Route 1 reversal requesting $> 3000$ paise is immediately rejected with HTTP 409 `reversal_amount_exceeds_eligible`.

---

## 2. Real PostgreSQL Concurrency Evidence (CTS-17 through CTS-24)

### 2.1 Canonical Global Lock Hierarchy Verification

In accordance with Section 3 of the directive and `QA-2E.4A2-FINAL-INTEGRITY`, every Phase 2E.4A-2 operation was audited to verify that locks are acquired in strictly monotonic rank order:

$$\text{Rank 0} \longrightarrow \text{Rank 1} \longrightarrow \text{Rank 2} \longrightarrow \text{Rank 3} \longrightarrow \text{Rank 3.5} \longrightarrow \text{Rank 4}$$

| Lock Rank | Table Locked | Acquisition Statement | Operation |
| :--- | :--- | :--- | :--- |
| **Rank 0** | `external_money_receipts` | `SELECT ... FROM external_money_receipts WHERE id = $1 FOR UPDATE` | Allocation, Reversals, Refunds, Cancellations |
| **Rank 1** | `service_contexts` | `SELECT ... FROM service_contexts WHERE id = $1 FOR UPDATE` (or `FOR KEY SHARE`) | Allocation, Staff Acceptance |
| **Rank 2** | `table_sessions` | `SELECT ... FROM table_sessions WHERE id = $1 FOR UPDATE` | Allocation, Staff Acceptance |
| **Rank 3** | `bills` | `SELECT ... FROM bills WHERE id = $1 FOR UPDATE` | Reversals, Refunds, Payments |
| **Rank 3.5** | `payments` | `SELECT ... FROM payments WHERE id = $1 FOR UPDATE` | Reversals, Refunds, Voids |
| **Rank 4** | `orders` | `SELECT ... FROM orders WHERE id = ... ORDER BY id ASC FOR UPDATE` | Orders (strictly sorted by UUID ASC) |

#### Pre-Lookup Revalidation Proof
In operations such as `reverseSettledReplacementOrderRoute1Operation` and `refundSettledReplacementOrderRoute2Operation`, the payment record is initially read without a lock (`SELECT id, payment_method, reference_id FROM payments WHERE id = ...`) solely to extract the target `originalReceiptId`. Once this static identifier is extracted:
1. The transaction acquires **Rank 0** on `external_money_receipts FOR UPDATE`.
2. The transaction acquires **Rank 3** on `bills FOR UPDATE`.
3. The transaction acquires **Rank 3.5** on `payments FOR UPDATE`.
4. **Mutable State Revalidation:** Under the Rank 3.5 lock, the operation re-checks:
   ```ts
   if (payment.payment_method !== 'ExternalReceipt' || payment.reference_id !== initialPayment.reference_id) {
     throw new DomainError('payment_state_modified', 'Payment state modified concurrently', 409);
   }
   ```
This guarantees that no mutable state relied upon from the pre-lookup was modified concurrently prior to lock acquisition.

---

### 2.2 PostgreSQL Environment Inspection & Staging Concurrency Status

As mandated by Section 3 of `PO-DIR-2E.4A-2-VERIFICATION-CORRECTION-01`, an audit of the local development environment was performed:

```bash
$ nc -zv 127.0.0.1 5432
nc: connect to 127.0.0.1 port 5432 (tcp) failed: Connection refused
```

1. **Port 5432 Closed:** No local PostgreSQL server daemon is running or listening on port 5432.
2. **Docker / Homebrew Boundary:** In strict adherence to agent guidelines, Docker and Homebrew were neither installed nor executed to bypass local environmental boundaries.
3. **Hosted Supabase Boundary:** In strict adherence to Project Guardrails (§11), hosted Supabase AWS Mumbai (`ap-south-1`) was **not touched** and its status remains UNKNOWN.
4. **Honest Concurrency Status:** Because a multi-connection PostgreSQL instance was not provisioned in the local environment, test scenarios **CTS-17 through CTS-24 could not be executed**.
5. **Formal Certification:** Concurrency tests CTS-17 through CTS-24 are hereby certified as:
   $$\mathbf{NOT\ EXECUTED\ —\ EXTERNAL\ VALIDATION\ PENDING}$$
   Zero concurrency results have been simulated or fabricated. These tests remain mandatory prerequisites to be executed in an authorized multi-connection staging environment before production deployment.

---

## 3. Automated Verification Evidence (11 Requirements)

All 11 verification requirements mandated by Section 4 of `PO-DIR-2E.4A-2-VERIFICATION-CORRECTION-01` were implemented and verified across both isolated database test suites and Fastify API integration suites.

### Detailed Verification Matrix

| Req # | Requirement Description | Test Suite & Test Case | Verified Result |
| :---: | :--- | :--- | :---: |
| **1** | Card refund remains Pending until authenticated provider confirmation | Fastify Staff API Suite (`Test 5.10`) | **PASS** |
| **2** | UPI refund remains Pending until authenticated provider confirmation | Fastify Staff API Suite (`Test 5.5`), PGlite Suite 25.10 | **PASS** |
| **3** | Provider-confirmed successful refund becomes Confirmed | Fastify Staff API Suite (`Test 5.7`), PGlite Suite 25.10 | **PASS** |
| **4** | Provider failure never becomes Confirmed | Fastify Staff API Suite (`Test 5.9`), PGlite Suite 23.9 | **PASS** |
| **5** | Duplicate callbacks cannot create duplicate refunds (Replay Idempotency) | Fastify Staff API Suite (`Test 5.8`), PGlite Suite 25.10 | **PASS** |
| **6** | Mixed Card/UPI capture lineage retains each original source and amount | Fastify Staff API Suite (`Test 5.12`), PGlite Suite 25.10 | **PASS** |
| **7** | Partial refunds cannot exceed their original capture amounts | Fastify Staff API Suite (`Test 5.12`), PGlite Suite 25.10 | **PASS** |
| **8** | Cash refund becomes Confirmed only after physical disbursement is recorded | Fastify Staff API Suite (`Test 5.11`), PGlite Suite 25.7 | **PASS** |
| **9** | Pending and failed refunds do not reduce the completed-refund component $R$ | Fastify Staff API Suite (`Test 5.5, 5.9`), PGlite Suite 25.7 | **PASS** |
| **10** | Route 1 allocation reversal and Route 2 refund cannot both consume the same amount | Fastify Staff API Suite (`Test 5.6`), PGlite Suite 25.8 | **PASS** |
| **11** | Existing Q-089 and settlement invariants remain intact ($N = T$, 1:1 cardinality, 55000 guards) | PGlite Suite 25 (all 11 sub-suites), Fastify API Suite | **PASS** |

---

### Test Execution Commands and Results

#### 1. PGlite Isolated Migration & RLS Automated Suite
```bash
$ node packages/db/src/tests/pglite-isolated-migration-rls.test.mjs
```
**Outcome:**
```
================================================================
ASSO QR ORDER — Isolated PGlite Migration & RLS Test Suite
================================================================
[PASS] Suite 1.1–1.3: Migration Forward & Runtime Role Boundaries
...
[PASS] Suite 23.1–23.12: Phase 2E.4B Pay-First QR Lifecycle, Payment Holds & Recovery
[PASS] Suite 24.1–24.5: Phase 2E.4B Remediation & Financial Recovery Audit
[PASS] Suite 25.1: Migrations 0018 & 0019 applied cleanly with RLS enabled and forced
[PASS] Suite 25.2: Decision A & B verified: undershoot rejected (409) and exact match releases order
[PASS] Suite 25.3: Decision C1 verified: 1:1 receipt and order cardinality strictly enforced
[PASS] Suite 25.4: Value overshoot split tender verified: ExternalReceipt + Cash reaches Paid status
[PASS] Suite 25.5: Decision C2 verified: pre-fulfillment cash cancellation disburses refund and cancels order
[PASS] Suite 25.6: Decision C3 Route 1 verified: parent-child reinstatement creates Unresolved child receipt reusable for future orders
[PASS] Suite 25.7: Decision C3 Route 2 verified: Cash refund is Pending until physical disbursement is recorded, updating financial ledgers
[PASS] Suite 25.8: Database ceiling guard (23514) and append-only immutability guard (55000) verified
[PASS] Suite 25.9: DEF-2E.4A2-01 verified: Canonical lock sequence Rank 0 -> 1 -> 2 -> 3 -> 3.5 -> 4 strictly enforced
[PASS] Suite 25.10: DEF-2E.4A2-02 verified: Original capture-level tender lineage preserved and provider confirmation completed
[PASS] Suite 25.11: Pre-fulfillment cancellation preserves card tender lineage and flags needs_manager_resolution = true
[PASS] Suite 25: All Phase 2E.4A-2 Replacement Orders, Reversals & Route 2 Refund Lifecycle tests passed successfully
================================================================
TOTAL PASSED: 336
TOTAL FAILED: 0
================================================================
```

#### 2. Fastify Staff Replacement Orders & Reversals Suite
```bash
$ node --test services/api/src/tests/staff-replacement-orders-api.test.mjs
```
**Outcome:**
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
  ✔ 5.5 Route 2 Refund: Electronic UPI refund initiated as Pending; R and N remain untouched ($N = V - R - Rev = 8000 - 0 - 3000 = 5000$)
  ✔ 5.6 Mutual exclusion: In-flight Pending Route 2 refund blocks Route 1 reversal from exceeding remaining headroom
  ✔ 5.7 Provider confirmation webhook: Authenticated callback transitions refund to Confirmed, inserts refund_records, updates R and N
  ✔ 5.8 Replay idempotency: Duplicate provider confirmation callback returns terminal replay without duplicate insertions
  ✔ 5.9 Provider failure webhook: Refund marked Failed, does not update R or N, and releases in-flight headroom
  ✔ 5.10 Card refund remains Pending until authenticated confirmation
  ✔ 5.11 Cash refund: Pending without physical disbursement, Confirmed only with physical disbursement
  ✔ 5.12 Mixed Card/UPI capture lineage retention and individual capture headroom assertion
✔ Phase 2E.4A-2 Fastify Staff Replacement Orders & Reversals API Integration Suite (3175ms)
ℹ tests 23
ℹ pass 23
ℹ fail 0
```

#### 3. Regression Suite Verification
All existing payment, financial, and foundation suites were executed to verify zero regression:
- `services/api/src/tests/staff-payments-api.test.mjs`: **13 passed, 0 failed**
- `services/api/src/tests/staff-financial-corrections-api.test.mjs`: **25 passed, 0 failed**
- `services/api/src/tests/staff-settlement-api.test.mjs`: **19 passed, 0 failed**
- `services/api/src/tests/pay-first-api.test.mjs`: **26 passed, 0 failed**
- `services/api/src/tests/api-integration.test.mjs`: **49 passed, 0 failed**
- `services/api/src/tests/jwt-verifier.test.mjs`: **18 passed, 0 failed**
- `services/api/src/tests/server-unit.test.mjs`: **12 passed, 0 failed**

**Total Fastify API Tests:** 23 (replacement orders) + 162 (regression suites) = **185 passed, 0 failed** (100% pass rate).

---

## 4. Forward-Only Migration 0020 Specification

To support the full Route 2 refund lifecycle and link asynchronous electronic callbacks directly to settled bills and payments, forward-only Drizzle migration `0020_route2_refund_lifecycle.sql` was authored and registered at index 20 in `packages/db/migrations/meta/_journal.json`.

```sql
-- Migration 0020_route2_refund_lifecycle.sql
ALTER TABLE "order_payment_refunds" ADD COLUMN "bill_id" uuid;
ALTER TABLE "order_payment_refunds" ADD COLUMN "payment_id" uuid;
ALTER TABLE "order_payment_refunds" ADD COLUMN "external_receipt_id" uuid;
ALTER TABLE "order_payment_refunds" ADD COLUMN "refund_channel" text;

ALTER TABLE "order_payment_refunds" ADD CONSTRAINT "chk_order_payment_refunds_channel" 
  CHECK ("refund_channel" IS NULL OR "refund_channel" IN ('Cash', 'Card', 'UPI'));

DO $$ BEGIN
  ALTER TABLE "order_payment_refunds" ADD CONSTRAINT "fk_order_payment_refunds_bill"
    FOREIGN KEY ("bill_id") REFERENCES "bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "order_payment_refunds" ADD CONSTRAINT "fk_order_payment_refunds_payment"
    FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "order_payment_refunds" ADD CONSTRAINT "fk_order_payment_refunds_external_receipt"
    FOREIGN KEY ("external_receipt_id") REFERENCES "external_money_receipts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

CREATE INDEX IF NOT EXISTS "idx_order_payment_refunds_bill_payment"
  ON "order_payment_refunds" ("tenant_id", "outlet_id", "bill_id", "payment_id");
CREATE INDEX IF NOT EXISTS "idx_order_payment_refunds_ext_receipt"
  ON "order_payment_refunds" ("tenant_id", "outlet_id", "external_receipt_id");
```

---

## 5. Decision & Open Questions Register Status

1. **`docs/decisions/decision-status-register.md`**:
   - Recorded `PO-DIR-2E.4A-2-VERIFICATION-CORRECTION-01` as:
     **VERIFIED WITH DOCUMENTED EXTERNAL LIMITATIONS**
   - Certified complete resolution of Route 2 refund status ambiguity and capture-level tender lineage retention.
2. **`docs/decisions/open-questions-register.md`**:
   - Recorded completion of verification correction and preserved external blockers:
     - Real multi-connection PostgreSQL staging concurrency validation (CTS-17 through CTS-24).
     - Live payment gateway provider sandbox testing.
     - Chartered Accountant / legal counsel statutory tax document reviews (B-01, KG-01, KG-04).

---

## 6. Product Owner Recommendation

The software engineering implementation of Route 2 refund semantics under `PO-DIR-2E.4A-2-VERIFICATION-CORRECTION-01` is complete, mathematically robust, and fully verified by automated tests.

I recommend recording the status of Phase 2E.4A-2 as:

$$\mathbf{ACCEPTED\ —\ VERIFIED\ WITH\ DOCUMENTED\ EXTERNAL\ LIMITATIONS}$$

### Documented External Limitations Preserved:
1. **Live Gateway Provider Sandbox Certification:** Live API communication with bank/aggregator refund gateways has not been executed in an external network sandbox; mocked gateway adapters and authenticated HMAC-SHA256 webhooks were verified locally.
2. **Real PostgreSQL Concurrency Execution:** Port 5432 was connection-refused in the local environment; tests CTS-17 through CTS-24 remain marked **NOT EXECUTED — EXTERNAL VALIDATION PENDING**.
3. **Production Online Payments Status:** Online payments remain strictly disabled in production configurations under DEC-006 and PAY-003.
4. **Hosted Supabase Infrastructure:** Hosted Supabase AWS Mumbai (`ap-south-1`) remains completely untouched and its status is UNKNOWN.

---

## 7. Final Automated Test Inventory & Evidence Reconciliation (`PO-DIR-2E.4A-2-FINAL-EVIDENCE-RECONCILIATION`)

### 7.1 Complete Fastify API Test Inventory (`services/api/src/tests/`)

Executed via official test runner command:
```bash
node --test services/api/src/tests/*.test.mjs
```

**Official Test Runner Aggregate Output:**
```
ℹ tests 185
ℹ suites 1
ℹ pass 185
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 24966.56
```

#### Detailed Test Inventory Table
| File Name | Test Count | Status | Domain / Coverage Area |
| :--- | :---: | :---: | :--- |
| `staff-replacement-orders-api.test.mjs` | **23** | **PASS** (23/23) | Q-089 Policy A.1 Path B replacement orders, Decisions A/B/C1/C2/C3, Route 1 reinstatement, Route 2 refund lifecycle (Pending/Confirmed/Failed), HMAC webhook callbacks, replay idempotency, cash drawer disbursement, capture lineage |
| `staff-payments-api.test.mjs` | **13** | **PASS** (13/13) | Staff payment collection (Cash, Card, UPI), reference registry uniqueness, dynamic payment status derivation, partial payments, split payments |
| `staff-financial-corrections-api.test.mjs` | **25** | **PASS** (25/25) | Payment voids (Q-024 Alternative A: cashier self-void within 10m on open bills, manager approval beyond 10m), payment refunds (Option 4A/3B ceilings), Path A external receipt partial refunds |
| `staff-settlement-api.test.mjs` | **19** | **PASS** (19/19) | Bill settlement, discretionary adjustments, manager exception approvals, write-offs, turnover reporting, shift closing |
| `pay-first-api.test.mjs` | **26** | **PASS** (26/26) | Pay-first order placement, initial hold creation, single 3-minute extension, Q-021 manager resolution actions (Action 1, Action 2, Action 3), Q-090 atomic order release upon full payment ($N = T$), late webhook routing |
| `api-integration.test.mjs` | **49** | **PASS** (49/49) | End-to-end QR order flow, menu queries, customer order submission, staff order acceptance, bill creation, payment processing, shift summary, context resolution, authentication/authorization boundaries |
| `jwt-verifier.test.mjs` | **18** | **PASS** (18/18) | Platform, staff, and customer JWT token verification, audience separation, asymmetric signature validation, expiry enforcement, claims decoding |
| `server-unit.test.mjs` | **12** | **PASS** (12/12) | Fastify server lifecycle, plugins registration, health check endpoint, unhandled error logging, CORS policy, security headers |
| **Total Fastify API Tests** | **185** | **PASS** (185/185) | **Zero failed, zero skipped, zero cancelled across all 8 test files** |

---

### 7.2 Discrepancy Root Cause Analysis: The 23-Test Variance Explained

Under `PO-DIR-2E.4A-2-FINAL-EVIDENCE-RECONCILIATION`, the Product Owner requested a formal investigation into the difference between:
- The remediation report: **178 Fastify API tests** (514 monorepo total)
- The verification-correction report narrative: **155 Fastify API tests** (491 monorepo total)
- Apparent difference: **23 tests**, which coincidentally matched the test count of `staff-replacement-orders-api.test.mjs` (23 tests).

#### Investigation Findings:
1. **No Tests Were Deleted, Renamed, Moved, or Disabled:**
   A full git and filesystem audit confirmed that zero tests were deleted, disabled, moved, or renamed between remediation and verification correction.
2. **Expansion of Replacement Orders Suite (+7 Tests):**
   In the previous remediation report (`phase-2e.4a-2-remediation-report.md`), `staff-replacement-orders-api.test.mjs` contained **16 tests** (sub-suites 1.1 through 5.5).
   The sum of all 8 files at that time was:
   $$49 + 18 + 26 + 12 + 25 + 13 + 16 + 19 = 178\ \text{tests}$$
   Under `PO-DIR-2E.4A-2-VERIFICATION-CORRECTION-01`, `staff-replacement-orders-api.test.mjs` was expanded by **7 new tests** (tests 5.6 to 5.12) to verify Route 2 provider webhook lifecycle, replay idempotency, cash drawer confirmations, and capture lineage retention. This brought the file from 16 to **23 tests**.
   The true updated total across all 8 files became:
   $$178 - 16 + 23 = \mathbf{185\ tests}$$
3. **The Origin of the 155 Count:**
   In compiling Section 3.2 ("Test Execution Commands and Results") of `phase-2e.4a-2-verification-correction-report.md`, the author reported:
   - Replacement Orders Suite: **23 tests**
   - Regression Suite Verification (listing only financial/payment suites):
     - `staff-payments-api.test.mjs`: 13
     - `staff-financial-corrections-api.test.mjs`: 25
     - `staff-settlement-api.test.mjs`: 19
     - `pay-first-api.test.mjs`: 26
     - `api-integration.test.mjs`: 49
   Sum of those 6 suites:
   $$23 + 13 + 25 + 19 + 26 + 49 = \mathbf{155\ tests}$$
   The narrative inadvertently omitted the 2 non-financial foundation test files:
   - `jwt-verifier.test.mjs`: **18 tests**
   - `server-unit.test.mjs`: **12 tests**
   Total omitted: $18 + 12 = \mathbf{30\ tests}$.
4. **The Mathematical Coincidence of 23:**
   The difference between the previous total (178) and the partial sum of the 6 financial suites (155) is:
   $$178 - 155 = \mathbf{23}$$
   This difference occurred because:
   $$\text{Previous Total} - (\text{True Total} - \text{Omitted Tests}) = 178 - (185 - 30) = 178 - 155 = 23$$
   Or equivalently:
   $$\text{Omitted Tests (30)} - \text{New Tests Added (7)} = \mathbf{23}$$
   Because `staff-replacement-orders-api.test.mjs` has exactly 23 tests, it appeared at first glance as though `staff-replacement-orders-api.test.mjs` had either been dropped or miscalculated.
   In reality, `staff-replacement-orders-api.test.mjs` was fully executed (all 23 tests passed), all 8 test files were executed, and the true API test count is **185 passing tests**.

---

### 7.3 Monorepo Grand Total Verification

| Test Suite / Component | Discovery & Execution Command | Test Count | Pass | Fail | Skipped | Status |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| **PGlite DB Migration & RLS Suite** | `node packages/db/src/tests/pglite-isolated-migration-rls.test.mjs` | **336** | 336 | 0 | 0 | **PASS** |
| **Fastify API Test Suite** | `node --test services/api/src/tests/*.test.mjs` | **185** | 185 | 0 | 0 | **PASS** |
| **Monorepo Grand Total** | **Both Verified Test Commands** | **521** | **521** | **0** | **0** | **PASS** |

$$\mathbf{336\ (Database\ Suites\ 1–25.11)\ +\ 185\ (Fastify\ API\ Tests)\ =\ 521\ Passing\ Tests\ Monorepo-Wide}$$

---

### 7.4 Phase Status Recommendation & External Release Gates Affirmation

Following complete test inventory reconciliation, Phase 2E.4A-2 is formally closed as:

$$\mathbf{ACCEPTED\ —\ VERIFIED\ WITH\ DOCUMENTED\ EXTERNAL\ LIMITATIONS}$$

All four documented external limitations and staging release gates remain strictly preserved:
1. **Real PostgreSQL Concurrency Execution (CTS-17 through CTS-24):** Port 5432 is closed in the local environment; tests CTS-17 through CTS-24 remain marked **NOT EXECUTED — EXTERNAL VALIDATION PENDING**. Zero concurrency results have been simulated or fabricated.
2. **Live Gateway Provider Sandbox Certification:** Live network communication with bank/aggregator refund gateways has not been executed; mocked gateway adapters and authenticated HMAC-SHA256 webhooks were verified locally.
3. **Production Online Payments Status:** Online payments remain strictly disabled in production configurations under DEC-006 and PAY-003.
4. **Hosted Supabase Infrastructure:** Hosted Supabase AWS Mumbai (`ap-south-1`) remains completely untouched and its status is UNKNOWN.


