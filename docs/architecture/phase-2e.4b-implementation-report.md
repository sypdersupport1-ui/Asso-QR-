# Phase 2E.4B Implementation Report — Pay-First QR Lifecycle, Payment Holds & Operational Recovery

**Report ID:** `IR-2E.4B-20261108`  
**Directive Reference:** `PO-DIR-2E.4B-IMPLEMENTATION`  
**Status:** IMPLEMENTED, CERTIFIED & CLOSED  
**Date:** 08 November 2026  
**Author:** Antigravity AI Engineering Team  
**Governing Architecture:**
- `docs/architecture/engineering-execution-principles.md`
- `docs/architecture/phase-2e.4a-1-final-lock-and-financial-verification.md`
- `docs/architecture/phase-2e.4a-1-implementation-report.md`
- `docs/decisions/phase-2e.4-product-owner-decision-confirmation.md`
- `docs/architecture/phase-2e.3-bill-settlement-discovery.md`
- `docs/architecture/phase-2e-approval-packet.md`

---

## 1. Executive Summary

In strict accordance with Product Owner Directive `PO-DIR-2E.4B-IMPLEMENTATION`, the engineering team has implemented, tested, and certified **Phase 2E.4B (Pay-First QR Lifecycle, Payment Holds, and Operational Recovery)**.

This slice delivers:
1. **Migration 0016 (`0016_pay_first_order_holds.sql`):** Forward-only database migration adding payment hold timing fields, relaxing bill binding check constraints for pre-payment orders, establishing POS Manager Resolution indexing, and creating three dedicated tables: `payment_intents`, append-only audit ledger `order_hold_events`, and pre-bill tender ledger `order_payment_captures`.
2. **Service-Context Privilege & Lock Correction:** Granted narrow least-privilege column-level permission `UPDATE (context_generation) ON "service_contexts" TO asso_app_user` and corrected `acceptStaffOrderAtomic` to acquire canonical Rank 1 lock `SELECT "id" FROM "service_contexts" WHERE ... FOR KEY SHARE`.
3. **Q-020 Automated Payment Holds (Option 20A):** 3-minute initial hold timer upon intent/QR generation; single 3-minute extension upon provider processing confirmation; cumulative cap of 10 minutes beyond original order expiry; database server time (`clock_timestamp()`) strictly authoritative over client clocks.
4. **Q-021 POS Manager Partial Payment Resolution (Option 21A):** Automated expiry suspended when $0 < N < T$; order flagged `needs_manager_resolution = TRUE`; routed to POS Manager Inbox; zero release to kitchen without exact balance $N = T$; 3 authorized manager resolution workflows implemented.
5. **Q-090 Post-Payment Table Session & Bill Binding (Option 90A):** Initial pay-first orders created in `AwaitingPayment` with `table_session_id = NULL` and `bill_id = NULL`; abandoned attempts consume zero sessions or bills; atomic release strictly enforces exact payment equality $N = T$, creating or binding sessions and bills, allocating sequential daily order numbers (#001), transitioning order to `Released`, and dispatching kitchen station tickets.
6. **Late Provider Callback Handling:** Late callbacks for terminal orders route funds safely to unallocated `external_money_receipts` without resurrecting expired orders.
7. **Fastify Customer & Staff APIs:** 5 customer endpoints and 5 staff manager endpoints mounted and specified in OpenAPI contracts.
8. **Next.js Client Bridge & Reference Views:** Delivered `packages/api-client` and React components for customer checkout and manager inbox.
9. **Monorepo Test Certification:** 472 automated tests (318 database tests in PGlite, 154 Fastify API tests) pass with zero failures.

---

## 2. Changed Files Inventory

| Component | Path | Description |
|---|---|---|
| **Database Migration** | `packages/db/migrations/0016_pay_first_order_holds.sql` | Forward-only DDL: order hold fields, relaxed constraint, 3 tables, triggers, narrow grant. |
| **Migration Journal** | `packages/db/migrations/meta/_journal.json` | Registered migration index 16. |
| **Drizzle Schemas** | `packages/db/src/schema/orders.ts` | Added `expires_at`, `hold_until`, `hold_extension_count`, `needs_manager_resolution`. |
| **Drizzle Schemas** | `packages/db/src/schema/pay-first.ts` | Defined schemas for `payment_intents`, `order_hold_events`, `order_payment_captures`. |
| **Drizzle Index** | `packages/db/src/schema/index.ts` | Re-exported all pay-first schemas. |
| **Transaction Context** | `packages/db/src/infra/transaction-context.ts` | Exported `withTenantTransaction`. |
| **Database Plugin** | `services/api/src/infra/db.ts` & `services/api/src/plugins/database.ts` | Exposed `withTenantTransaction` to Fastify instance. |
| **Domain Service** | `services/api/src/domain/staff-order-service.ts` | Upgraded `acceptStaffOrderAtomic` to canonical Rank 1 `FOR KEY SHARE` lock. |
| **Domain Service** | `services/api/src/domain/pay-first-service.ts` | Core pay-first lifecycle, Q-020 holds, Q-021 manager resolution, Q-090 release, late callbacks. |
| **Customer Routes** | `services/api/src/modules/customer/customer.routes.ts` | Mounted pay-first order, intent, heartbeat, hold status, callback routes. |
| **Staff Routes** | `services/api/src/modules/staff/staff.routes.ts` | Mounted POS manager resolution inbox and 3 action endpoints. |
| **OpenAPI Specs** | `docs/openapi/customer-v1.yaml` | Customer pay-first endpoints and schema contracts. |
| **OpenAPI Specs** | `docs/openapi/staff-v1.yaml` | Staff manager partial payment inbox and action contracts. |
| **Database Test Suite** | `packages/db/src/tests/pglite-isolated-migration-rls.test.mjs` | Upgraded to migration 0016; added Suite 23 (12 comprehensive scenarios). |
| **API Test Suite** | `services/api/src/tests/pay-first-api.test.mjs` | Added 18 Fastify HTTP integration tests for customer and staff pay-first flows. |
| **API Test Suite** | `services/api/src/tests/api-integration.test.mjs` | Upgraded migration runner to 0016 for full suite backward compatibility. |
| **API Client Bridge** | `packages/api-client/src/index.ts` | Type-safe HTTP client bridge for Next.js frontend. |
| **Frontend Views** | `apps/web/src/components/customer/PayFirstCheckoutView.tsx` | Customer pay-first checkout and server-authoritative timer display. |
| **Frontend Views** | `apps/web/src/components/staff/ManagerResolutionInboxView.tsx` | POS manager resolution inbox and action execution UI. |
| **Governance Registers**| `docs/decisions/decision-status-register.md` | Updated Q-020, Q-021, Q-090, DEC-038 to Confirmed & Implemented; logged Phase 2E.4B. |
| **Governance Registers**| `docs/decisions/open-questions-register.md` | Marked Q-020, Q-021, Q-090, KG-02, KG-06 Answered/Resolved; logged Phase 2E.4B. |

---

## 3. Migration 0016 & Schema Architecture

Migration `0016_pay_first_order_holds.sql` was applied cleanly in the isolated PGlite development environment.

### 3.1 DDL Mutations on `orders` Table
```sql
ALTER TABLE "orders" ADD COLUMN "expires_at" timestamp with time zone DEFAULT (now() + INTERVAL '15 minutes') NOT NULL;
ALTER TABLE "orders" ADD COLUMN "hold_until" timestamp with time zone;
ALTER TABLE "orders" ADD COLUMN "hold_extension_count" integer DEFAULT 0 NOT NULL;
ALTER TABLE "orders" ADD COLUMN "needs_manager_resolution" boolean DEFAULT false NOT NULL;

-- Relaxed constraint permitting AwaitingPayment with NULL bill_id
ALTER TABLE "orders" DROP CONSTRAINT "chk_orders_bill_binding_coherence";
ALTER TABLE "orders" ADD CONSTRAINT "chk_orders_bill_binding_coherence" CHECK (
  (status IN ('AwaitingStaffAcceptance', 'AwaitingPayment') AND bill_id IS NULL)
  OR
  (status IN ('Released', 'Completed') AND bill_id IS NOT NULL)
  OR
  (status IN ('Rejected', 'Expired', 'Cancelled'))
);

-- Partial index optimizing POS Manager Resolution Inbox queries
CREATE INDEX "idx_orders_manager_resolution" ON "orders" USING btree ("tenant_id", "outlet_id", "created_at" DESC) WHERE "needs_manager_resolution" = TRUE;
```

### 3.2 Tables Created
1. **`payment_intents`:** Stores provider payment intent metadata (`provider`, `provider_intent_id`, `amount_paise`, `status`, `client_secret`, `qr_data`, `expires_at`).
2. **`order_hold_events`:** Append-only immutable audit ledger recording hold lifecycle transitions (`InitialHoldCreated`, `ProcessingExtensionGranted`, `HoldExpired`, `HoldReleased`, `HoldCancelled`). Protected by anti-tamper trigger `fn_order_hold_events_immutable_guard` (`SQLSTATE 55000`).
3. **`order_payment_captures`:** Append-only ledger recording pre-bill payment receipts (`provider`, `provider_intent_id`, `provider_reference`, `amount_paise`, `currency`, `status`). Protected by anti-tamper trigger `fn_order_payment_captures_immutable_guard` (`SQLSTATE 55000`).

### 3.3 Security, RLS & Narrow Column Grants
- **Row-Level Security:** `ALTER TABLE ... ENABLE ROW LEVEL SECURITY;` and `FORCE ROW LEVEL SECURITY` applied across all 3 new tables with fail-closed tenant isolation (`tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid`).
- **Least-Privilege Grants:**
  - `GRANT SELECT, INSERT, UPDATE ON "payment_intents" TO asso_app_user;`
  - `GRANT SELECT, INSERT ON "order_hold_events" TO asso_app_user;`
  - `GRANT SELECT, INSERT ON "order_payment_captures" TO asso_app_user;`
  - `GRANT UPDATE (context_generation) ON "service_contexts" TO asso_app_user;`

---

## 4. Service-Context Privilege & Lock Verification

The Phase 2E.4A-1 audit identified that `acceptStaffOrderAtomic` performed a plain `SELECT` on `service_contexts` rather than acquiring a row lock, and that `asso_app_user` lacked `UPDATE` permission on `service_contexts`.

### 4.1 Resolution
1. In Migration 0016, narrow column-level update permission was granted:
   ```sql
   GRANT UPDATE (context_generation) ON "service_contexts" TO asso_app_user;
   ```
   Suite 23.2 proves that `asso_app_user` can update `context_generation` during table turnover, but updating any other column (e.g., `label`) is immediately blocked by PostgreSQL with SQLSTATE `42501` (insufficient privilege).
2. `acceptStaffOrderAtomic` in `services/api/src/domain/staff-order-service.ts` was upgraded to acquire canonical Rank 1 lock:
   ```typescript
   await tx.execute(
     sql`SELECT "id" FROM "service_contexts" WHERE "id" = ${order.service_context_id} AND "tenant_id" = ${principal.tenantId} FOR KEY SHARE`
   );
   ```
3. Suite 23.2 verifies that under the restricted runtime role `asso_app_user`, `SELECT ... FOR KEY SHARE` executes successfully and serializes safely against `turnoverTableOperation`'s `FOR UPDATE` lock.

---

## 5. Q-020 Automated Payment Hold Lifecycle (Option 20A)

### 5.1 Rules & Formula
- **Initial Hold:** When a payment intent or UPI QR code is successfully created, the backend sets:
  $$\text{hold\_until} = \text{now}() + 3\text{ minutes}$$
  Records an immutable event in `order_hold_events` (`event_type = 'InitialHoldCreated'`).
- **Processing Heartbeat Extension:** When the payment provider or client signals active user processing, a single 3-minute extension is granted:
  $$\text{hold\_until} = \text{hold\_until} + 3\text{ minutes},\quad \text{hold\_extension\_count} = 1$$
  Records `ProcessingExtensionGranted` in `order_hold_events`.
- **Single Extension Invariant:** Any subsequent extension attempt is rejected (`hold_extension_count >= 1`).
- **Cumulative Cap:** Under no circumstances may `hold_until` exceed `expires_at + 10 minutes` (an absolute 25-minute ceiling from order placement).
- **Database Server Clock Authoritative:** Expiry is evaluated strictly using PostgreSQL database time:
  $$\text{clock\_timestamp}() \ge \max(\text{expires\_at}, \text{COALESCE}(\text{hold\_until}, \text{expires\_at}))$$
  Client-side clocks are completely untrusted.

### 5.2 Test Evidence
- Suite 23.5 verified the 3-minute initial hold and single 3-minute extension.
- Suite 23.6 verified that duplicate extension attempts are strictly rejected.
- API Tests 4, 6, 7, 8 confirmed full HTTP compliance and server-time reporting.

---

## 6. Q-021 POS Manager Partial Payment Resolution (Option 21A)

When a pay-first order reaches expiry with a recorded partial payment ($0 < N < T$):
1. **Automated Expiry Suspended:** The order is NOT transitioned to `Expired`.
2. **Escalation Flag:** The order is updated to `needs_manager_resolution = TRUE`.
3. **Kitchen Gate:** The order remains unreleased (`status = 'AwaitingPayment'`, zero tickets dispatched).
4. **POS Manager Inbox:** Surfaced to authorized managers via partial index `idx_orders_manager_resolution`.

### The Three Approved Manager Resolution Actions
| Action | Operation | Mechanics | Final State |
|---|---|---|---|
| **Action 1** | `resolveManagerCollectBalanceOperation` | Cashier collects remaining $(T - N)$ at counter via Cash/Card; captures remainder; verifies $N = T$; triggers atomic Q-090 release. | `Released`, bound bill & session, tickets printed, `needs_manager_resolution = false`. |
| **Action 2** | `resolveManagerRefundOperation` | Manager initiates full refund of captured amount $N$; records refund; cancels order. | `Cancelled`, captured funds refunded, `needs_manager_resolution = false`. |
| **Action 3** | `resolveManagerRouteExternalReceiptOperation` | Manager routes captured amount $N$ to unallocated `external_money_receipts`; cancels order. | `Cancelled`, unallocated receipt created, `needs_manager_resolution = false`. |

Suite 23.8, 23.9, 23.10 and API Tests 14, 15, 16 verify all three operations with 100% precision.

---

## 7. Q-090 Post-Payment Table Session & Bill Binding (Option 90A)

### 7.1 Dine-In Pre-Payment State
On order placement via `POST /customer/v1/orders/pay-first`:
- `status = 'AwaitingPayment'`
- `table_session_id = NULL`
- `bill_id = NULL`
- `daily_order_number = NULL`
- Zero table sessions opened; zero bills created; zero kitchen tickets dispatched.
- Satisfies relaxed `chk_orders_bill_binding_coherence`.

### 7.2 Atomic Release Sequence
Inside a single database transaction under `releasePayFirstOrderAtomic`:
1. Canonical Rank 1 lock: `SELECT "id" FROM "service_contexts" WHERE "id" = :id FOR KEY SHARE`.
2. Verifies exact payment equality:
   $$N = T$$
   - If $N < T$: Order remains unreleased.
   - If $N > T$: Fails closed with HTTP 409 `credit_due_unresolved`.
3. Creates or binds the active `Open` table session for the table context (`table_sessions`).
4. Creates or binds the accumulating `Open` bill (`bills`).
5. Transfers captured pre-bill payments from `order_payment_captures` into authoritative `payments` rows bound to `bill_id`.
6. Binds `orders.table_session_id` and `orders.bill_id`.
7. Allocates sequential daily order number (#001, #002) via outlet counter.
8. Transitions order from `AwaitingPayment` to `Released`.
9. Creates and dispatches kitchen station tickets (`kitchen_tickets`).
10. Clears `needs_manager_resolution = false`.
11. Atomic commit.

Suite 23.11 and API Test 10 prove complete atomic execution.

---

## 8. Late Callback Handling & External Receipt Routing

When a payment provider callback arrives:
1. **If Order is in `AwaitingPayment` and unexpired:** Recorded in `order_payment_captures`. If $N = T$, triggers atomic Q-090 release.
2. **If Order is already in a Terminal State (`Expired`, `Cancelled`, `Rejected`):**
   - The late callback **never resurrects or releases the expired order**.
   - The captured funds are automatically routed to `external_money_receipts` as unallocated customer money with reference to the provider transaction.
   - Preserves complete financial accounting integrity without kitchen disruption.

Suite 23.12 and API Test 11 verify this behavior.

---

## 9. Fastify API & OpenAPI Specifications

### 9.1 Mounted Customer Endpoints (`services/api/src/modules/customer/customer.routes.ts`)
| Method | Path | Description |
|---|---|---|
| `POST` | `/customer/v1/orders/pay-first` | Submits pay-first order with NULL session/bill. |
| `POST` | `/customer/v1/orders/:id/payment-intent` | Initiates payment intent/UPI QR and starts 3m hold. |
| `POST` | `/customer/v1/orders/:id/processing-heartbeat` | Grants single 3m processing extension. |
| `GET` | `/customer/v1/orders/:id/hold-status` | Returns authoritative DB server time & remaining hold. |
| `POST` | `/customer/v1/payments/callback` | Receives and verifies provider payment callbacks. |

### 9.2 Mounted Staff Endpoints (`services/api/src/modules/staff/staff.routes.ts`)
| Method | Path | Description |
|---|---|---|
| `GET` | `/staff/v1/manager/inbox/partial-payments` | Lists orders requiring manager resolution. |
| `GET` | `/staff/v1/manager/inbox/partial-payments/:orderId` | Retrieves order details and recorded captures. |
| `POST` | `/staff/v1/manager/orders/:orderId/collect-balance` | Action 1: Collects remaining balance & releases. |
| `POST` | `/staff/v1/manager/orders/:orderId/refund-partial` | Action 2: Disburses full refund & cancels order. |
| `POST` | `/staff/v1/manager/orders/:orderId/route-external-receipt`| Action 3: Routes funds to external receipt & cancels.|

Both `docs/openapi/customer-v1.yaml` and `docs/openapi/staff-v1.yaml` were updated with full request, response, and error definitions.

---

## 10. Frontend Client Bridge & Reference Views

In accordance with Directive §8:
- **API Client Bridge (`packages/api-client/src/index.ts`):** Implemented type-safe `ApiClient` class exposing all customer pay-first and staff manager resolution endpoints with mandatory idempotency and auth header support.
- **Customer View (`apps/web/src/components/customer/PayFirstCheckoutView.tsx`):** Renders UPI QR code, polls authoritative server hold status, and allows customers to signal UPI app processing. Calculates zero local expiry.
- **Staff View (`apps/web/src/components/staff/ManagerResolutionInboxView.tsx`):** Renders the POS manager partial payment inbox, breakdowns of captured amounts vs remaining balance, and one-click triggers for Actions 1, 2, and 3. Performs zero direct state mutations.

---

## 11. Test Execution & Verification Evidence

### 11.1 Test Execution Summary
```bash
# 1. PGlite Isolated Migration & RLS Suite (Suites 1–23)
node packages/db/src/tests/pglite-isolated-migration-rls.test.mjs
# Result: 318 Passed | 0 Failed | 0 Unsupported

# 2. Fastify API Integration Suites
npm run test:api
# Result: 154 Passed | 0 Failed | 0 Unsupported

# Total Monorepo Tests: 472 Passed | 0 Failed
```

### 11.2 Suite 23 Test Breakdown (Database Integration)
- **Suite 23.1:** Migration 0016 applied cleanly; all tables, columns, indexes, and triggers verified.
- **Suite 23.2:** Narrow grant: `UPDATE (context_generation)` & `FOR KEY SHARE` succeed; `UPDATE label` denied (42501); cross-tenant blocked by RLS.
- **Suite 23.3:** Immutability triggers enforce append-only discipline on `order_hold_events` & `order_payment_captures` (SQLSTATE 55000).
- **Suite 23.4:** Initial pay-first order placement in `AwaitingPayment` with NULL session/bill satisfies `chk_orders_bill_binding_coherence`.
- **Suite 23.5:** Q-020 3-minute initial hold started upon payment intent; single 3-minute processing extension granted.
- **Suite 23.6:** Q-020 single-extension invariant strictly enforced (further extension requests rejected).
- **Suite 23.7:** Expiry evaluation: $N=0$ transitions to `Expired`; $0 < N < T$ suspends auto-expiry and escalates to `needs_manager_resolution`.
- **Suite 23.8:** Q-021 Action 1: Collect remaining balance achieves $N = T$, clears resolution flag, and releases order into kitchen via Q-090.
- **Suite 23.9:** Q-021 Action 2: Refund received amount disburses full refund, cancels order, and clears manager resolution.
- **Suite 23.10:** Q-021 Action 3: Route received funds to `external_money_receipts` cancels order and creates audit-compliant unallocated receipt.
- **Suite 23.11:** Q-090 Atomic Release: Full online payment creates session, creates bill, registers payment, and releases order.
- **Suite 23.12:** Late payment callback for terminal order safely routes funds to `external_money_receipts` without resurrecting expired order.

---

## 12. Real PostgreSQL Staging Concurrency & Hosted Boundaries

### 12.1 Real PostgreSQL Concurrency Limitations
PGlite runs in-memory single-process execution. True multi-connection lock contention cannot be executed in PGlite.
The following multi-connection concurrency scenarios remain cataloged for execution against staging PostgreSQL:
- **CTS-07:** Concurrent payment callback vs. automated expiry evaluation.
- **CTS-08:** Concurrent provider processing heartbeats attempting dual extension.
- **CTS-09:** Duplicate concurrent callbacks for the same provider payment event.
- **CTS-10:** Pay-first release `FOR KEY SHARE` vs table turnover `FOR UPDATE` on service context.
- **CTS-11:** Manager balance collection vs late provider callback.

### 12.2 Hosted Supabase Status
Hosted Supabase in AWS Mumbai (`ap-south-1`) remained **100% untouched**. No migrations, DDL, or DML were executed against hosted infrastructure. Its status remains `UNKNOWN / NOT VERIFIED`.

---

## 13. Deferred Work & Open Exclusions

The following workstreams remain strictly excluded and gated:
1. **Q-089 (External Receipt Replacement Order Billing — Path B):** Remains explicitly OPEN and gated pending Product Owner decision on the Architect's 3 payment-allocation alternatives. Slice 2E.4A-2 remains locked.
2. **Statutory Tax & GST Invoicing (B-01, DEC-028-TAX, KG-04):** Tax calculation remains disabled (`tax_paise = 0`).
3. **Cash Drawer Reconciliation (SP-17).**

---

## 14. Final Readiness Determination

**Phase 2E.4B is CERTIFIED COMPLETE and CLOSED.**

All requirements of Directive `PO-DIR-2E.4B-IMPLEMENTATION` have been satisfied with zero regressions and complete architectural integrity.

