# Phase 2E.4A-2 — Formal Phase Closure Record

**Document ID:** `PHASE-2E.4A-2-CLOSURE-RECORD`  
**Directive Reference:** `PO-DIR-2E.4A-2-CLOSURE-AND-NEXT-PHASE-PLANNING`  
**Project:** ASSO QR Order  
**Phase:** 2E.4A-2 — Policy A.1 Path B Replacement Orders & Reversals  
**Authority:** Product Owner  
**Date:** 09 November 2026  
**Final Status:** **ACCEPTED — VERIFIED WITH DOCUMENTED EXTERNAL LIMITATIONS**  

---

## 1. Executive Summary & Closure Authority

Under Product Owner Directive `PO-DIR-2E.4A-2-CLOSURE-AND-NEXT-PHASE-PLANNING`, Phase 2E.4A-2 is formally closed, its implementation baseline is frozen, all outstanding external release gates are preserved, and its automated verification evidence is certified.

This closure synthesizes and concludes the sequence of authorized workstreams:
1. `PO-DIR-2E.4A-2-IMPLEMENTATION`: Initial feature delivery for Policy A.1 Path B replacement orders, dedicated `ExternalReceipt` payment method, and dual manager post-settlement resolution routes.
2. `QA-2E.4A2-FINAL-INTEGRITY`: Comprehensive financial integrity audit identifying lock-order inversion (DEF-2E.4A2-01) and capture lineage / refund status ambiguity (DEF-2E.4A2-02).
3. `PO-DIR-2E.4A-2-REMEDIATION-01`: Remediation establishing monotonic 5-tier global lock order and capture-level tender lineage retention.
4. `PO-DIR-2E.4A-2-VERIFICATION-CORRECTION-01`: Correction establishing two-phase Route 2 electronic refund lifecycle (`Pending` $\rightarrow$ `Confirmed`/`Failed`) with HMAC-SHA256 webhook confirmation, physical cash drawer disbursement verification, and local environment concurrency audit.
5. `PO-DIR-2E.4A-2-FINAL-EVIDENCE-RECONCILIATION`: Read-only audit resolving test inventory variance (reconciling previous 178 API tests to current 185 API tests, explaining the 23-test coincidence, and certifying 521 passing tests monorepo-wide).

---

## 2. Final Scope & Approved Product Owner Decisions

Phase 2E.4A-2 implemented the complete lifecycle of **Policy A.1 Path B Replacement Orders**, enabling unresolved customer money from previous failed/late orders (`external_money_receipts`) to fund replacement orders while strictly preserving cash-drawer accounting, double-spend prevention, and financial ledger integrity.

All five core Q-089 decisions were confirmed by the Product Owner and implemented:

| Decision ID | Decision Topic | Approved Option & Policy Summary |
| :--- | :--- | :--- |
| **Decision A** | Payment Representation | **Alternative 2 (Dedicated `ExternalReceipt` Payment Method):** Recorded in `payments` with `payment_method = 'ExternalReceipt'` and `reference_id = 'EXT-REC:' \|\| receipt_id`. Isolates tender, prevents cash drawer and bank batch distortions (SP-17), bypasses `payment_reference_registry` (Q-023), and natively satisfies derived balance formula $N = T$. |
| **Decision B** | Value Mismatch Policy | **Option B.1 (Exact Match & Split-Tender Overshoot):** Exact match ($T = \text{receipt}$) releases order; overshoot ($T > \text{receipt}$) permitted via split tender (combining `ExternalReceipt` with fresh Cash/Card/UPI); undershoot ($T < \text{receipt}$) strictly rejected in V1 with HTTP 409 `replacement_order_value_insufficient`. |
| **Decision C1** | Receipt Cardinality | **Option 1 (Strict 1:1 Cardinality):** Exactly one external receipt may fund at most one replacement order; exactly one replacement order may use at most one external receipt. Multiple receipts cannot be combined. Enforced via database constraint `uq_ext_res_replacement`. |
| **Decision C2** | Pre-Fulfillment Cancellation | **Option B (Refund via Original Channel):** If a replacement order is cancelled prior to kitchen fulfillment, the allocated money is refunded through the original payment channel. Cash issues an immediate physical refund record; Card/UPI initiates a pending refund requiring provider confirmation. The replacement order is not marked financially refunded until confirmed. |
| **Decision C3** | Post-Settlement Resolutions | **Option C (Dual Manager Resolution Routes):** Authorized managers may select **Route 1** (parent-child reinstatement into `external_receipt_reversals` creating an `Unresolved` child receipt for future orders) or **Route 2** (direct channel refund in `order_payment_refunds` and `refund_records`). Strict cumulative ceiling ($\sum \text{reversals} + \sum \text{refunds} \le \text{payment\_amount}$) and mutual exclusion in-flight reservations prevent duplicate value extraction. |

---

## 3. Completed Implementation Architecture

### 3.1 Forward-Only Database Migrations
Zero historical migrations were altered. Three forward-only migrations were authored and verified:
1. `0018_external_receipt_payment_method.sql`: Adds `'ExternalReceipt'` to `chk_payments_payment_method`, creates `uq_ext_res_replacement` on `external_receipt_resolution_events`, and enforces append-only SQLSTATE 55000 triggers and forced RLS.
2. `0019_external_receipt_reversals.sql`: Creates `external_receipt_reversals` ledger table for Route 1 parent-child reinstatement with composite foreign keys, append-only triggers, and forced RLS.
3. `0020_route2_refund_lifecycle.sql`: Adds `bill_id`, `payment_id`, `external_receipt_id`, and `refund_channel` to `order_payment_refunds` with check constraints and foreign keys to support the Route 2 asynchronous electronic refund lifecycle.

### 3.2 Canonical Monotonic Global Lock Order
All operations strictly adhere to the approved 5-tier global lock sequence, eliminating circular lock deadlocks (`SQLSTATE 40P01`):

$$\text{external\_money\_receipts (Rank 0)} \longrightarrow \text{service\_contexts (Rank 1)} \longrightarrow \text{table\_sessions (Rank 2)} \longrightarrow \text{bills (Rank 3)} \longrightarrow \text{payments (Rank 3.5)} \longrightarrow \text{orders (Rank 4, UUID ASC)}$$

### 3.3 Domain Operations
- `resolveExternalReceiptToOrderOperation`: Atomic allocation of unresolved external receipt to `AwaitingPayment` replacement order, creating `ExternalReceipt` payment and releasing order to kitchen.
- `cancelReplacementOrderBeforeFulfillmentOperation`: Pre-fulfillment cancellation handling original tender refund and order cancellation.
- `reverseSettledReplacementOrderRoute1Operation`: Manager-authorized Route 1 parent-child reinstatement into `external_receipt_reversals`.
- `refundSettledReplacementOrderRoute2Operation`: Manager-authorized Route 2 direct channel refund initiation (`Pending` for electronic Card/UPI; `Pending` for Cash until disbursement recorded).
- `confirmPhysicalCashDisbursementOperation`: Manager/staff confirmation of physical cash drawer payout for Cash refunds.
- `processPaymentRefundWebhookOperation`: Raw-body HMAC-SHA256 authenticated webhook callback processor transitioning electronic refunds from `Pending` to `Confirmed` or `Failed`.

### 3.4 API & Contracts
- Mounted 6 Fastify staff routes and 1 customer webhook route.
- Exposed 6 corresponding methods in `packages/api-client`.
- Fully documented contracts in `docs/openapi/staff-v1.yaml` and `docs/openapi/customer-v1.yaml`.

---

## 4. Verified Automated Test Evidence

Automated verification was established through the two official test commands:

```bash
# 1. Isolated PGlite Database Migration & RLS Suite
node packages/db/src/tests/pglite-isolated-migration-rls.test.mjs

# 2. Fastify API Integration Test Suite
node --test services/api/src/tests/*.test.mjs
```

### Verified Test Evidence Summary
| Component / Suite | Discovered | Passed | Failed | Skipped | Status |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **PGlite DB Migration & RLS Suite** (Suites 1–25.11) | 336 | 336 | 0 | 0 | **PASS** |
| **Fastify API Test Suite** (All 8 Test Files) | 185 | 185 | 0 | 0 | **PASS** |
| • `staff-replacement-orders-api.test.mjs` | 23 | 23 | 0 | 0 | PASS |
| • `staff-payments-api.test.mjs` | 13 | 13 | 0 | 0 | PASS |
| • `staff-financial-corrections-api.test.mjs` | 25 | 25 | 0 | 0 | PASS |
| • `staff-settlement-api.test.mjs` | 19 | 19 | 0 | 0 | PASS |
| • `pay-first-api.test.mjs` | 26 | 26 | 0 | 0 | PASS |
| • `api-integration.test.mjs` | 49 | 49 | 0 | 0 | PASS |
| • `jwt-verifier.test.mjs` | 18 | 18 | 0 | 0 | PASS |
| • `server-unit.test.mjs` | 12 | 12 | 0 | 0 | PASS |
| **Monorepo Grand Total** | **521** | **521** | **0** | **0** | **PASS** |

> [!NOTE]
> **Scope of Verification Evidence:** This certified count of 521 passing tests represents the exact, reproducible execution of the two primary automated test suites above. It does not assert that other hypothetical or unconfigured runners were executed.

---

## 5. Implementation Baseline Freeze

By authority of this closure directive, the Phase 2E.4A-2 implementation baseline is **FROZEN**:
1. **Zero Functional Mutations:** No further changes may be made to `resolveExternalReceiptToOrderOperation`, `cancelReplacementOrderBeforeFulfillmentOperation`, `reverseSettledReplacementOrderRoute1Operation`, `refundSettledReplacementOrderRoute2Operation`, or related domain services.
2. **Zero Workflow Redesigns:** The approved Q-089 decisions, state machines, and API contracts are finalized and shall not be refactored.
3. **Migration Immutability:** Migrations `0000` through `0020` are immutable. No migrations shall be modified or authored for closure.
4. **Defect Finality:** Defects DEF-2E.4A2-01 and DEF-2E.4A2-02 are certified resolved and closed.
5. **Invariant Inviolability:** Approved financial invariants (integer paise arithmetic, dynamic $N = V - R - \text{Rev}$, Option 4A void-after-refund, 1:1 cardinality, and append-only SQLSTATE 55000 triggers) remain permanently active.

---

## 6. Preserved External Release Gates

The following external release gates and environment boundaries remain strictly active and preserved:

| Gate | Description | Required Status | Current Verified State |
| :--- | :--- | :--- | :--- |
| **CTS-17 through CTS-24** | Real multi-connection PostgreSQL concurrency test scenarios | **NOT EXECUTED — EXTERNAL VALIDATION PENDING** | Port 5432 is closed (connection refused) in local environment; zero tests simulated or fabricated; mandatory for cloud staging. |
| **Gateway Sandbox** | Live payment-provider sandbox integration certification | **PENDING** | Mocked gateway adapters and authenticated HMAC-SHA256 callbacks verified locally; live bank/aggregator network testing pending. |
| **Online Payments** | Production online payments enablement | **DISABLED** | Online payments remain strictly disabled in production configurations under DEC-006 and PAY-003. |
| **Hosted Supabase** | Cloud-hosted database infrastructure (AWS Mumbai `ap-south-1`) | **UNKNOWN — UNTOUCHED** | Preserved completely offline and untouched throughout Phase 2E.4A-2 in strict compliance with §11 guardrails. |

These gates must remain visible, active, and unweakened across all subsequent phases until formally certified in an authorized staging environment.

---

## 7. Formal Closure Decision

Phase 2E.4A-2 (Policy A.1 Path B Replacement Orders & Reversals) is hereby formally recorded as:

$$\mathbf{ACCEPTED\ —\ VERIFIED\ WITH\ DOCUMENTED\ EXTERNAL\ LIMITATIONS}$$

The implementation baseline is frozen. All prerequisites for transitioning to next-phase planning are satisfied.

