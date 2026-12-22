# Phase 2E.4B Post-Implementation Payment Lifecycle Verification Audit

**Audit ID:** `QA-2E.4B-PAYMENT-LIFECYCLE-CHECK`  
**Reference:** `PO-DIR-2E.4B-IMPLEMENTATION`  
**Scope:** Focused verification of Phase 2E.4B Pay-First QR Lifecycle, Payment Holds, Manager Resolution, and Concurrency Invariants  
**Audit Date:** 09 November 2026  
**Auditor:** Antigravity AI Quality Assurance & System Architecture  
**Governing Documents:**
- `docs/architecture/engineering-execution-principles.md`
- `docs/architecture/phase-2e.4b-implementation-report.md`
- `docs/decisions/phase-2e.4-product-owner-decision-confirmation.md` (`PO-DEC-2E.4-APPROVAL-01`)
- `docs/architecture/phase-2e.4a-1-final-lock-and-financial-verification.md`
- `docs/architecture/phase-2e-approval-packet.md`

---

## 1. Executive Summary & Audit Verdict

This audit conducted a deep code-level, mathematical, transactional, and concurrency inspection of the Phase 2E.4B implementation across the backend domain services, database schemas, Fastify routes, and client adapters.

### Final Verdict: **VERIFIED WITH LIMITATIONS**

The core domain operations for pay-first order creation, payment captures, partial-payment manager resolution actions (Actions 1, 2, and 3), Q-090 atomic release with exact balance $N = T$, and PGlite automated tests (472 passing tests across the monorepo) are verified functional and compliant with basic financial invariants.

However, five concrete defects and limitations were identified during this audit:
1. **[POLICY / MATHEMATICAL DISCREPANCY] Q-020 Initial Hold Eclipsed by 15-Minute Baseline Expiry:** Evaluating `GREATEST(expires_at, COALESCE(hold_until, expires_at))` where `expires_at = created_at + 15m` causes the 3-minute initial hold to be completely eclipsed by the 15-minute baseline cart expiry, giving customers 15 minutes rather than 3 minutes.
2. **[POLICY ENFORCEMENT DEFECT] Customer-Initiated Processing Extension:** The `POST /customer/v1/orders/:id/processing-heartbeat` route is exposed to customer clients and invoked directly via a UI button ("I have opened my UPI app") without server-side verification of external provider status.
3. **[HIGH CONCURRENCY DEFECT] Concurrent Table Session Creation Race:** When two pay-first orders for the same table receive payment confirmation simultaneously and no open session exists, both acquire compatible `FOR KEY SHARE` locks on Rank 1 and find 0 open sessions on Rank 2. The first to insert succeeds; the second crashes with an unhandled unique constraint error (`SQLSTATE 23505` on `idx_table_sessions_single_open`) rather than binding to the newly created session.
4. **[SECURITY DEFECT] Missing Webhook Signature Authentication:** `POST /customer/v1/payments/callback` does not verify provider cryptographic signatures or HMAC headers, accepting unauthenticated callback payloads.
5. **[IDEMPOTENCY DEFECT] Unscoped Idempotency Lookup on Payment Intent:** `initiatePayFirstPaymentIntentOperation` queries `payment_intents` by `idempotency_key` without filtering on `order_id` or verifying payload hashes, risking cross-order intent collisions.

In accordance with audit constraints, **zero code or schema modifications** were made. Detailed findings, mathematical traces, and minimum safe corrections are detailed below.

---

## 2. Files and Functions Inspected

The following repository files and functions were inspected:

| Area | File Path | Inspected Functions / Artifacts |
|---|---|---|
| **Domain Operations** | `services/api/src/domain/pay-first-service.ts` | `submitPayFirstOrderOperation`<br>`initiatePayFirstPaymentIntentOperation`<br>`processProviderProcessingHeartbeatOperation`<br>`processProviderPaymentCallbackOperation`<br>`releasePayFirstOrderAtomic`<br>`evaluateOrderExpiryOperation`<br>`listManagerResolutionOrdersOperation`<br>`resolveManagerCollectBalanceOperation`<br>`resolveManagerRefundOperation`<br>`resolveManagerRouteExternalReceiptOperation` |
| **Domain Operations** | `services/api/src/domain/staff-order-service.ts` | `acceptStaffOrderAtomic` (Rank 1 `FOR KEY SHARE` check) |
| **Fastify Routes** | `services/api/src/modules/customer/customer.routes.ts` | `POST /orders/pay-first`<br>`POST /orders/:id/payment-intent`<br>`POST /orders/:id/processing-heartbeat`<br>`GET /orders/:id/hold-status`<br>`POST /payments/callback` |
| **Fastify Routes** | `services/api/src/modules/staff/staff.routes.ts` | `GET /manager/inbox/partial-payments`<br>`GET /manager/inbox/partial-payments/:orderId`<br>`POST /manager/orders/:orderId/collect-balance`<br>`POST /manager/orders/:orderId/refund-partial`<br>`POST /manager/orders/:orderId/route-external-receipt` |
| **Frontend Bridge** | `apps/web/src/components/customer/PayFirstCheckoutView.tsx` | Customer QR view, timer polling, heartbeat button |
| **Frontend Bridge** | `apps/web/src/components/staff/ManagerResolutionInboxView.tsx` | POS Manager Resolution Inbox and Action triggers |
| **Database DDL** | `packages/db/migrations/0016_pay_first_order_holds.sql` | Migration 0016 DDL, triggers, and narrow column grants |
| **Drizzle Schema** | `packages/db/src/schema/pay-first.ts` | `paymentIntents`, `orderHoldEvents`, `orderPaymentCaptures` |
| **Drizzle Schema** | `packages/db/src/schema/financial.ts` | `refundRecords` constraint `chk_refund_records_source_integrity` |
| **Test Suites** | `packages/db/src/tests/pglite-isolated-migration-rls.test.mjs` | Suite 23 (Suites 23.1 through 23.12) |
| **Test Suites** | `services/api/src/tests/pay-first-api.test.mjs` | Tests 1 through 16 |

---

## 3. Q-020 Timer Semantics & Timeline Analysis

### 3.1 The Mathematical Discrepancy
The approved baseline expiry and payment hold rules are defined as:
- Baseline Order Expiry: `expires_at = created_at + 15 minutes` (`pay-first-service.ts` line 264)
- Initial Payment Hold: `hold_until = t_intent + 3 minutes` (`pay-first-service.ts` line 442)
- Effective Expiry Rule:
  $$\text{effective\_expiry} = \max(\text{expires\_at}, \text{COALESCE}(\text{hold\_until}, \text{expires\_at}))$$
  (Evaluated in SQL via `clock_timestamp() >= GREATEST(expires_at, COALESCE(hold_until, expires_at))` in `pay-first-service.ts` lines 401 and 535)

#### Why the 3-Minute Initial Hold is NOT the Effective Deadline:
When an order is created at $t = 00:00$, `expires_at` is set to $15:00$. If the customer immediately requests a payment intent at $t = 00:00$, the backend sets:
$$\text{hold\_until} = 00:00 + 3\text{ minutes} = 03:00$$
Evaluating the approved database expiry formula at $t = 03:01$:
$$\text{GREATEST}(\text{expires\_at}, \text{hold\_until}) = \text{GREATEST}(15:00, 03:00) = 15:00$$
Since `clock_timestamp()` ($03:01$) is strictly less than $15:00$, `is_expired` returns `FALSE`!
The order does **not expire** after 3 minutes. The customer retains an active payment window of **15 minutes**.
The 3-minute initial hold only becomes effective if the payment intent is initiated after $12:00$ (e.g. at $t = 13:00$, `hold_until = 16:00 > 15:00`).

### 3.2 Calculated Scenario Timelines

| Scenario | $t_{\text{order}}$ | $t_{\text{intent}}$ | $\text{expires\_at}$ | $\text{hold\_until}$ | $\text{Effective Expiry}$ | Explanation / Behavior |
|---|---|---|---|---|---|---|
| **1. Intent created immediately** | 00:00 | 00:00 | 15:00 | 03:00 | **15:00** | Initial 3m hold is eclipsed by the 15m baseline cart expiry. Effective deadline is 15:00. |
| **2. Intent created at 10m** | 00:00 | 10:00 | 15:00 | 13:00 | **15:00** | Initial 3m hold ends at 13:00, but order remains valid until 15:00 due to `GREATEST`. |
| **3. Processing confirmation just before expiry** | 00:00 | 10:00 | 15:00 | 13:00 | **17:59** | Heartbeat received at $t_{\text{proc}} = 14:59$. Extension is $\min(14:59 + 3\text{m}, 15:00 + 10\text{m}) = \min(17:59, 25:00) = 17:59$. `hold_until` updated to $17:59 > 15:00$. Expiry extended. |
| **4. Processing confirmation after expiry** | 00:00 | 00:00 | 15:00 | 03:00 | **15:00** | Heartbeat received at $t = 15:01$. Database clock $\ge 15:00$; rejected with HTTP 409 `order_already_expired`. |
| **5. Duplicate processing confirmation** | 00:00 | 10:00 | 15:00 | 17:59 | **17:59** | Second heartbeat received. `hold_extension_count = 1`; rejected without updating `hold_until` (`extended: false`). |

### 3.3 Product Owner Clarification Required
The approved policy formula intended for `hold_until` to enforce a tight 3-minute payment checkout window to release inventory/tables if payment is abandoned.
- **Root Cause:** In pay-after ordering, `expires_at` is the 10-15 minute staff acceptance window. In pay-first ordering, if `expires_at` is initialized to 15 minutes, it acts as an overarching draft lifetime rather than a payment gate.
- **Recommended Clarification:** The Product Owner must confirm whether pay-first orders should:
  - **Option 1 (Strict 3m Checkout Window):** For pay-first orders in status `AwaitingPayment`, the effective expiry formula is $\text{COALESCE}(\text{hold\_until}, \text{expires\_at})$, so that once an intent is created, the 3-minute timer is authoritative; OR
  - **Option 2 (Draft + Checkout Hybrid):** Maintain the 15-minute order draft window, but expire the `payment_intents` row after 3 minutes, requiring the customer to generate a fresh payment intent/QR code if 3 minutes elapse without payment.

---

## 4. Provider-Verified Processing Extension Analysis

### 4.1 Route & Caller Inspection
- Fastify route: `POST /customer/v1/orders/:id/processing-heartbeat` (`customer.routes.ts` lines 217–255)
- Domain handler: `processProviderProcessingHeartbeatOperation` (`pay-first-service.ts` lines 509–608)
- Frontend caller: `PayFirstCheckoutView.tsx` (lines 75–84):
  ```tsx
  const handleNotifyPaymentProcessing = async () => {
    try {
      await apiClient.sendProcessingHeartbeat(orderId, intent?.intent_id);
      ...
    }
  };
  ...
  <button onClick={handleNotifyPaymentProcessing}>
    I have opened my UPI app (Extend Window)
  </button>
  ```

### 4.2 Defect Classification: POLICY ENFORCEMENT DEFECT
The approved policy in `PO-DEC-2E.4-APPROVAL-01` explicitly specifies:
> *"One extension of up to 3 minutes is permitted when the payment provider confirms processing... Client-side clocks cannot determine expiry."*

**Actual Code Behavior:**
1. The heartbeat endpoint is exposed on the public customer route.
2. It takes `provider_intent_id` directly from the unauthenticated HTTP request body.
3. The frontend triggers this endpoint on a client-side button click ("I have opened my UPI app").
4. The backend performs **zero server-to-server verification** against Razorpay/UPI APIs to verify whether the payment intent is actually in a `processing` or `pending` state.
5. Consequently, any customer can arbitrarily trigger the 3-minute extension without actually initiating a transaction in their UPI app.

### 4.3 Minimum Safe Correction
1. **Deprecate Direct Customer Heartbeat:** Remove the "I have opened my UPI app" button from `PayFirstCheckoutView.tsx`.
2. **Require Provider Webhook / Server Verification:** Restructure `processProviderProcessingHeartbeatOperation` so it is invoked exclusively by:
   - An authenticated provider webhook event (e.g. `payment_intent.processing`); OR
   - A server-side polling adapter that queries the payment gateway API (`provider.fetchPaymentIntent(providerIntentId)`) and extends the hold only if the provider status is `processing`.

---

## 5. Extension Calculation & Idempotency Evidence

### 5.1 Formula Verification
In `services/api/src/domain/pay-first-service.ts` lines 554–564:
```typescript
const dbNow = new Date(timeData.db_now);
// Extension: MIN(t_processing + 3m, expires_at + 10m)
const candidateExtension = new Date(dbNow.getTime() + 3 * 60 * 1000);
const extensionCap = new Date(new Date(order.expires_at).getTime() + 10 * 60 * 1000); // 10m beyond original expiry
const hardCap = new Date(new Date(order.created_at).getTime() + 25 * 60 * 1000); // 25m from creation

let extendedHold = candidateExtension > extensionCap ? extensionCap : candidateExtension;
if (extendedHold > hardCap) {
  extendedHold = hardCap;
}
```

- **Verification Result:** The code strictly enforces `MIN(t_processing + 3 minutes, expires_at + 10 minutes)` with an absolute ceiling of $t_{\text{created}} + 25\text{ minutes}$.
- **Comparison with Report:** The implementation report text described this as `hold_until = hold_until + 3 minutes`. This was a narrative simplification in the report; the source code correctly uses `dbNow` ($t_{\text{processing}}$), not `hold_until`.

### 5.2 Invariants Checked:
1. **Single Extension Maximum:** Enforced at line 544 (`if (Number(order.hold_extension_count) >= 1) return { ... extended: false }`). Verified by Suite 23.6 and API Test 7.
2. **Database Time Authority:** Evaluated via PostgreSQL `clock_timestamp()` (line 535).
3. **Atomic State Updates:** Row-locked under `SELECT ... FOR UPDATE` on `orders` (Rank 4).
4. **Rejection After Expiry:** If `timeData.is_expired` is true, throws HTTP 409 `order_already_expired` (line 540).

---

## 6. Pre-Bill Payment Capture Accounting Trace

### 6.1 Scenario A: Successful Exact Payment ($N = T$)
1. Pre-bill payments are recorded in append-only table `order_payment_captures` (lines 720–730).
2. When $N = T$, `releasePayFirstOrderAtomic` opens the database transaction.
3. It fetches captures for the order and transfers each capture into the authoritative `payments` table bound to the newly created `bill_id` (lines 961–973):
   ```sql
   INSERT INTO "payments" (..., "bill_id", "payment_method", "amount_paise", "idempotency_key", ...)
   VALUES (..., ${billId}, ${cap.payment_method}, ${cap.amount_paise}, ${'PAYFIRST:' + cap.id}, ...)
   ```
4. For Card and UPI tenders, references are registered in `payment_reference_registry` (lines 976–989).
5. **Double-Count Prevention:**
   - Pre-bill APIs query `order_payment_captures`.
   - Post-release billing and settlement APIs query `payments` where `bill_id = :id`.
   - `order_payment_captures` is strictly an ingress ledger; it is never queried by bill settlement formulas. No double-counting occurs.

### 6.2 Scenario B: Partial Payment Followed by Action 2 Manager Refund
1. Order reaches expiry with $0 < N < T$. `needs_manager_resolution` is set to `TRUE`.
2. The order has `table_session_id = NULL` and `bill_id = NULL`.
3. In `resolveManagerRefundOperation` (lines 1346–1437):
   - Computes $N$ by summing `order_payment_captures`.
   - Sets `orders.status = 'Cancelled'` and `orders.needs_manager_resolution = FALSE`.
   - Sets `payment_intents.status = 'Cancelled'`.
   - Inserts immutable audit record in `order_hold_events` (`action: 'RefundReceivedAmount'`).
4. **Interaction with `refund_records`:**
   - In Migration 0014, table `refund_records` has constraint `chk_refund_records_source_integrity`:
     ```sql
     (payment_id IS NOT NULL AND external_receipt_id IS NULL AND bill_id IS NOT NULL)
     OR
     (payment_id IS NULL AND external_receipt_id IS NOT NULL AND bill_id IS NULL)
     ```
   - Because unreleased pay-first orders have no `bill_id` or `payment_id`, inserting into `refund_records` would violate this constraint.
   - The implementation correctly avoids creating artificial bills or fake payments, recording the refund event in `order_hold_events`.
   - **Limitation:** In the current implementation, `resolveManagerRefundOperation` marks the internal state as refunded and cancelled, but does not execute a live payment gateway refund API call (e.g. Razorpay refund). Live gateway refund integration remains deferred.

### 6.3 Scenario C: Partial Payment Routed to External Receipt (Action 3)
1. In `resolveManagerRouteExternalReceiptOperation` (lines 1440–1548):
   - Sums captures from `order_payment_captures`.
   - Creates an unallocated money record in `external_money_receipts` with `amount_paise = totalPaise`, `reference_id = primaryRef || ORDER:<id>`, and `status = 'Unresolved'`.
   - Atomically updates `orders.status = 'Cancelled'` and clears `needs_manager_resolution = FALSE`.
   - Appends an audit event in `order_hold_events`.
2. **Double Routing Prevention:**
   - The operation locks the order `FOR UPDATE`.
   - Checks `if (!order.needs_manager_resolution) throw ... 409`.
   - Once routed, `needs_manager_resolution` is `FALSE` and `status` is `Cancelled`, preventing duplicate execution.
3. **Accounting Integrity:**
   - The captured customer money is transferred from the order capture pool into the general unallocated receipt pool.
   - From `external_money_receipts`, it can subsequently be refunded via `resolveExternalReceiptOperation` (Path A partial refund in `refund_records`) or allocated to a replacement order (Path B, once approved).

---

## 7. Concurrent Pay-First Session Creation Analysis

### 7.1 The Concurrency Race Condition
In `releasePayFirstOrderAtomic` (lines 848–895):
```typescript
// 2. Canonical Rank 1 Lock Acquisition: service_contexts FOR KEY SHARE
await tx.execute(sql`SELECT "id" FROM "service_contexts" WHERE "id" = ${contextId} FOR KEY SHARE`);

// 3. Canonical Rank 2 Lock Acquisition: table_sessions FOR UPDATE
const sessionRes = await tx.execute(sql`
  SELECT "id" FROM "table_sessions" WHERE "context_id" = ${contextId} AND "status" = 'Open' LIMIT 1 FOR UPDATE
`);
if (sessionRes.rows.length > 0) {
  sessionId = sessionRes.rows[0].id;
} else {
  sessionId = crypto.randomUUID();
  await tx.execute(sql`
    INSERT INTO "table_sessions" ("id", "tenant_id", "outlet_id", "context_id", "status")
    VALUES (${sessionId}, ${tenantId}, ${outletId}, ${contextId}, 'Open')
  `);
}
```

### 7.2 Race Condition Execution Trace
Suppose Order 1 and Order 2 are two separate pay-first orders placed at Table 4 (`contextId = T4`) before any table session exists:
1. Both orders receive exact payment confirmation callbacks simultaneously from the payment gateway.
2. Transaction 1 (Tx 1) and Transaction 2 (Tx 2) execute `releasePayFirstOrderAtomic`.
3. Tx 1 acquires `service_contexts WHERE id = T4 FOR KEY SHARE`.
4. Tx 2 acquires `service_contexts WHERE id = T4 FOR KEY SHARE`.
   - In PostgreSQL, **`KEY SHARE` is fully compatible with `KEY SHARE`**. Neither transaction blocks.
5. Tx 1 executes `SELECT ... FROM table_sessions WHERE context_id = T4 AND status = 'Open' FOR UPDATE`.
   - No row exists yet. Returns 0 rows. **Zero row locks are acquired.**
6. Tx 2 executes `SELECT ... FROM table_sessions WHERE context_id = T4 AND status = 'Open' FOR UPDATE`.
   - No row exists yet. Returns 0 rows. **Zero row locks are acquired.**
7. Tx 1 executes `INSERT INTO table_sessions (...) VALUES (S1, ..., T4, 'Open')`.
8. Tx 2 executes `INSERT INTO table_sessions (...) VALUES (S2, ..., T4, 'Open')`.
9. **Outcome:**
   - In Migration 0000/0001, table `table_sessions` has partial unique index:
     ```sql
     CREATE UNIQUE INDEX "idx_table_sessions_single_open" ON "table_sessions" ("tenant_id", "outlet_id", "context_id") WHERE status = 'Open';
     ```
   - Tx 1 commits or reaches insertion first.
   - Tx 2 blocks on Tx 1's uncommitted index entry. When Tx 1 commits, Tx 2 fails with:
     ```
     ERROR: duplicate key value violates unique constraint "idx_table_sessions_single_open" (SQLSTATE 23505)
     ```
   - Tx 2 crashes and rolls back.
   - **Order 2's payment callback fails with HTTP 500**, even though the customer successfully paid! Order 2 remains unreleased and unbound to the newly created session.

### 7.3 Defect Classification: HIGH CONCURRENCY DEFECT
- **Severity:** High (Occurs under concurrent online order placement at the same physical dining table when no table session is open).
- **Minimum Safe Correction:**
  In `releasePayFirstOrderAtomic` (and `acceptStaffOrderAtomic`):
  Use PostgreSQL `ON CONFLICT` semantics when inserting into `table_sessions`:
  ```sql
  INSERT INTO "table_sessions" ("id", "tenant_id", "outlet_id", "context_id", "status")
  VALUES (${sessionId}::uuid, ${tenantId}::uuid, ${outletId}::uuid, ${order.context_id}::uuid, 'Open')
  ON CONFLICT ("tenant_id", "outlet_id", "context_id") WHERE ("status" = 'Open')
  DO NOTHING;
  ```
  If `INSERT` results in 0 rows inserted, re-execute the `SELECT ... FROM table_sessions WHERE ... AND status = 'Open' FOR UPDATE` to lock and bind to the winning session.

---

## 8. Payment-Intent Security Review

| Dimension | Finding | Status |
|---|---|---|
| **`client_secret` exposure** | Column `client_secret` does NOT exist in table `payment_intents` or `order_payment_captures`. No secrets stored. | **COMPLIANT** |
| **`qr_data` exposure** | Stored in `payment_intents`. Returned only to customer in `initiatePaymentIntentOperation`. NOT exposed in manager inbox APIs. | **COMPLIANT** |
| **Manager Inbox data leakage** | `GET /staff/v1/manager/inbox/partial-payments/:orderId` exposes order financial totals, capture amounts, provider references, and hold event logs. Exposes no cardholder data or client secrets. | **COMPLIANT** |
| **Customer context authorization** | `GET /customer/v1/orders/:id/hold-status` validates `tenant_id` and `outlet_id`. Guest session token validation is currently bypassed because SP-11 remains provisional. | **LIMITATION** |
| **Webhook Callback Authentication** | `POST /customer/v1/payments/callback` does not verify an HMAC signature (`x-razorpay-signature` or soundbox secret). Anyone with tenant, outlet, and order UUIDs can invoke callbacks. | **SECURITY DEFECT** |
| **Idempotency cross-order scoping** | `initiatePayFirstPaymentIntentOperation` (lines 412–421) queries existing intents by `(tenant_id, outlet_id, idempotency_key)` without filtering `order_id = ${orderId}`. Reusing an idempotency key across different orders returns the existing intent. | **SECURITY DEFECT** |

---

## 9. Real PostgreSQL Staging Test Matrix

The test runs executed in this sprint were performed in **PGlite (in-memory PostgreSQL)**. While PGlite verifies sequential transactions, triggers, constraints, and RLS policies, it runs in a single process and does not execute real concurrent multi-connection thread scheduling.

The following test scenarios must be executed against multi-connection staging PostgreSQL:

| Test ID | Scenario Description | Target Contention Points | Current Status |
|---|---|---|---|
| **CTS-07** | Concurrent payment callback vs. automated expiry evaluation | `orders FOR UPDATE` lock contention; verify exactly one outcome wins ($N=T$ release vs. Expired/Manager Resolution). | Pending Staging Execution |
| **CTS-08** | Concurrent provider processing heartbeats | `orders.hold_extension_count`; verify exactly one extension is granted and second is rejected. | Pending Staging Execution |
| **CTS-09** | Duplicate concurrent callbacks for the same provider payment event | `order_payment_captures` idempotency key; verify zero duplicate money recorded. | Pending Staging Execution |
| **CTS-10** | Pay-first release `FOR KEY SHARE` vs. table turnover `FOR UPDATE` | Row lock conflict on `service_contexts`; verify turnover waits for release or release aborts if turnover commits first. | Pending Staging Execution |
| **CTS-11** | Manager balance collection vs. late provider callback | Order locked in manager resolution; verify late callback does not conflict with manual balance tender. | Pending Staging Execution |
| **CTS-12 (NEW)** | **Concurrent Pay-First Session Creation:** Two orders for the same table releasing simultaneously when no session exists | `idx_table_sessions_single_open` conflict; verify whether Tx 2 crashes or binds to Tx 1 session. | **REQUIRED (Identified Defect)** |
| **CTS-13 (NEW)** | Manager refund action vs. delayed successful provider callback | Race between Action 2 cancellation and delayed callback; verify late money routes to external receipt. | Pending Staging Execution |
| **CTS-14 (NEW)** | External receipt routing vs. duplicate manager action | Race between concurrent Action 3 requests; verify single receipt created. | Pending Staging Execution |
| **CTS-15 (NEW)** | Multiple partial callbacks arriving out of order | Verify cumulative $N$ updates monotonically and triggers release only when $N = T$. | Pending Staging Execution |
| **CTS-16 (NEW)** | Staff order acceptance `FOR KEY SHARE` vs. customer pay-first release `FOR KEY SHARE` | Verify concurrent orders on same open session serialize on Rank 3 `bills FOR UPDATE`. | Pending Staging Execution |

---

## 10. Summary of Defects & Recommended Corrections

| Defect ID | Description | Severity | Recommended Minimum Safe Correction |
|---|---|---|---|
| **DEF-2E.4B-01** | Q-020 Initial 3m hold eclipsed by 15m baseline expiry | Medium (Policy) | Product Owner to clarify: either evaluate pay-first expiry as $\text{COALESCE}(\text{hold\_until}, \text{expires\_at})$, or expire payment intents after 3m while preserving cart draft. |
| **DEF-2E.4B-02** | Customer button click directly extends payment hold | Medium (Enforcement) | Remove client-triggered extension button; require authenticated provider webhook or server-to-server gateway status polling. |
| **DEF-2E.4B-03** | Concurrent pay-first session creation crashes with 23505 | High (Concurrency) | Implement `INSERT INTO table_sessions ... ON CONFLICT (...) DO NOTHING` and fallback re-query in `releasePayFirstOrderAtomic`. |
| **DEF-2E.4B-04** | Missing webhook signature verification on callback route | Medium (Security) | Add HMAC provider signature verification header check (`x-razorpay-signature` / provider secret) on `POST /payments/callback`. |
| **DEF-2E.4B-05** | Unscoped idempotency lookup on payment intent | Low (Security) | Add `AND "order_id" = ${orderId}::uuid` to idempotency query in `initiatePayFirstPaymentIntentOperation`. |

---

## 11. Conclusion & Next Steps

Phase 2E.4B has established the core data structures, forward-only Migration 0016, append-only ledgers, OpenAPI contracts, and manager resolution workflows. 

However, because of the **High Concurrency Defect (DEF-2E.4B-03)** in simultaneous table-session creation and the **Q-020 Timer Discrepancy (DEF-2E.4B-01)**, formal production sign-off must be held under **VERIFIED WITH LIMITATIONS**.

Implementation of the corrections above requires a focused remediation directive from the Product Owner before advancing to Phase 2E.4A-2 or hosted staging deployments.

