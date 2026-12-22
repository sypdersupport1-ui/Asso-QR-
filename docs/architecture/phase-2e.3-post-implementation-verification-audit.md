# Phase 2E.3 — Focused Post-Implementation Verification Audit

**Audit ID:** QA-AUDIT-2E.3-POST-IMPLEMENTATION  
**Date:** 08 November 2026  
**Auditor:** Quality & Architecture Audit Team (Antigravity AI)  
**Governing Directive:** Product Owner Directive `PO-DIR-2E.3-IMPLEMENTATION`  
**Governing Architect Review:** `ARCH-REV-2E.3-20261108`  
**Final Audit Status:** **VERIFIED WITH LIMITATIONS** (Local Invariants Certified; Multi-Connection Concurrency & Hosted Cloud Staging Deferred)

---

## 1. Executive Summary & Audit Scope

This audit performs a strict, code-level verification of the completed **Phase 2E.3 (Bill Adjustments, Settlement, Write-Off, and Table Turnover)** implementation. The audit evaluates the actual codebase, database schemas, API route handlers, authorization guards, and test suites. The completion report submitted previously is treated as evidence to verify, not as proof by itself.

### 1.1 Inspected Files

| Category | Canonical File Path | Inspected Scope |
| :--- | :--- | :--- |
| **Domain Engine** | [`services/api/src/domain/settlement-service.ts`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/services/api/src/domain/settlement-service.ts) | Round-off, settlement, write-off, and turnover operations |
| **Domain Engine** | [`services/api/src/domain/payment-service.ts`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/services/api/src/domain/payment-service.ts) | `calculateBillFinancialSummary`, `deriveBillPaymentStatus` |
| **Domain Models** | [`services/api/src/domain/types.ts`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/services/api/src/domain/types.ts) | Domain interfaces, input/output types, adjustment enums |
| **API Layer** | [`services/api/src/modules/staff/staff.routes.ts`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/services/api/src/modules/staff/staff.routes.ts) | Staff HTTP endpoints, RBAC enforcement, route parameters |
| **API Contract** | [`docs/openapi/staff-v1.yaml`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/openapi/staff-v1.yaml) | OpenAPI schemas, operations, error payloads |
| **Database Tests** | [`packages/db/src/tests/pglite-isolated-migration-rls.test.mjs`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/packages/db/src/tests/pglite-isolated-migration-rls.test.mjs) | Suite 21 (18 database test scenarios) & Suites 1–20 |
| **HTTP API Tests** | [`services/api/src/tests/staff-settlement-api.test.mjs`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/services/api/src/tests/staff-settlement-api.test.mjs) | 18 Fastify HTTP integration tests |
| **Governance** | [`docs/architecture/phase-2e-authorization-gate.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-authorization-gate.md) | Phasing gates, prerequisite decisions |
| **Governance** | [`docs/decisions/decision-status-register.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/decisions/decision-status-register.md) | Canonical decision statuses, historical change logs |
| **Governance** | [`docs/decisions/open-questions-register.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/decisions/open-questions-register.md) | Blockers, open questions (Q-026, Q-083) |
| **Database DDL** | [`packages/db/migrations/0014_core_financial_ledgers.sql`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/packages/db/migrations/0014_core_financial_ledgers.sql)<br>[`packages/db/migrations/0015_payment_reference_registry.sql`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/packages/db/migrations/0015_payment_reference_registry.sql) | DDL constraints, anti-tamper triggers, forced RLS |

---

## 2. Detailed Findings Against Required Audit Checks

### 2.1 Check 1: Write-Off and SP-18 Authorization

**Target Operation:** `writeOffBillOperation`

#### Code Verification
1. **Manager Authority Enforcement:**
   - In [`settlement-service.ts`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/services/api/src/domain/settlement-service.ts#L701), `assertManagerAuthority(tx, principal, outletId)` is executed prior to any bill state modification.
   - The assertion inspects `staff_users.role IN ('BusinessOwner', 'Manager', 'Admin')` and `staff_role_assignments` joined with `role_templates WHERE role_type IN ('business_owner', 'manager') AND status = 'active' AND is_enabled = true`.
   - Operational roles (`Cashier`, `Waiter`, `Kitchen`) lack manager authority and are rejected with HTTP `403 Forbidden` (`code: 'manager_authority_required'`). Verified by test scenario 13 in `staff-settlement-api.test.mjs`.
2. **Mandatory Reason Code:**
   - Validates `if (!reason || reason.trim().length === 0)` and throws HTTP `400 Bad Request` (`code: 'missing_reason'`). Verified by test scenario 14 in `staff-settlement-api.test.mjs`.
3. **Database Constraint Conformance:**
   - Strictly conforms to `chk_bills_closure_kind` by writing `closure_kind = 'WrittenOff'`.
   - Does not invent an unapproved `closure_kind = 'Walkout'`. Walkout provenance is isolated in `bills.closure_reason = 'Walkout: ' || reason.trim()`.
4. **Deficit Accounting:**
   - Operation requires $T > N$. If $N \ge T$, it is rejected with HTTP `400 Bad Request` (`code: 'write_off_not_permitted'`).
   - The uncollected deficit is recorded in `bills.written_off_amount_paise = T - N`.
   - Gross payable total $T$ (`bills.total_payable_paise`) and recorded payments $N$ (`payments`) remain untouched for audit and financial reporting.
5. **SP-18 Approval Integration & Gap Correction:**
   - *Audit Finding:* The original implementation checked `if (appReq.status === 'Approved')`, but did not reject the request if the supplied `approval_request_id` was invalid, missing, unapproved, expired, or mismatched to the target bill.
   - *Applied Minimum Safe Correction:* Added strict validation when `approvalRequestId` is supplied:
     - Throws `400 invalid_approval_request_id` if malformed UUID.
     - Throws `404 approval_request_not_found` if not found in tenant.
     - Throws `400 approval_outlet_mismatch` if request outlet does not match.
     - Throws `400 approval_target_mismatch` if `target_id !== billId`.
     - Throws `400 approval_request_not_approved` if status is not `Approved`.
     - Throws `409 approval_already_executed` if already executed.
     - Throws `400 approval_request_expired` using database-authoritative time (`dbNow >= expires_at`).
     - Atomically transitions request to `execution_status = 'executed'` with `executed_at = now()`.

---

### 2.2 Check 2: Discount Approval Integrity

**Target Operation:** `applyBillAdjustmentOperation` (`DiscretionaryDiscount`, `GoodwillCorrection`)

#### Code Verification
1. **SP-18 Mandatory Request Requirement:**
   - In [`settlement-service.ts`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/services/api/src/domain/settlement-service.ts#L327-L338), discretionary discounts without an `approvalRequestId` fail closed:
     ```typescript
     if (!approvalRequestId) {
       throw new DomainError('discount_approval_required', ..., 403);
     }
     ```
   - This strictly preserves the fail-closed boundary for unresolved Q-083 threshold semantics.
2. **Preservation of Q-083 Semantics:**
   - The implementation does not invent, hardcode, or assume unapproved threshold values or comparison operators (`>=` vs `>`).
3. **Approval Validation and Boundary Hardening:**
   - *Audit Finding:* While `applyBillAdjustmentOperation` validated `status === 'Approved'`, `execution_status !== 'executed'`, and `target_id === billId`, it did not validate that `appReq.outlet_id === outletId`, `appReq.action_type === 'pos.discount.apply'`, or that the discount magnitude did not exceed the approved amount.
   - *Applied Minimum Safe Correction:* Hardened in [`settlement-service.ts`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/services/api/src/domain/settlement-service.ts#L380-L390):
     - Validates `appReq.outlet_id === outletId` (rejects with 400 `approval_outlet_mismatch`).
     - Validates `appReq.action_type === 'pos.discount.apply'` (rejects with 400 `approval_action_mismatch`).
     - Validates `if (appReq.amount_paise != null && Math.abs(amountPaise) > Number(appReq.amount_paise))` (rejects with 400 `approval_amount_exceeded`).
4. **Replay & Concurrency Protection:**
   - Acquires a row lock on the approval request: `SELECT ... FROM approval_requests ... FOR UPDATE`.
   - Transitions `execution_status = 'executed'`. Any concurrent or subsequent execution attempt encounters `approval_already_executed` and fails with HTTP `409 Conflict`.

---

### 2.3 Check 3: Table Turnover Edge Case

**Target Operation:** `turnoverTableOperation`

#### Inspection of "No Active Session" Behavior
1. **Current Code Behavior:**
   - When an open table session exists: validates that all bills on the session are `Closed` (rejecting open bills with `409 session_has_open_bills`), transitions `table_sessions.status = 'Closed'`, and increments `service_contexts.context_generation = context_generation + 1`.
   - When NO active table session exists on the context: increments `service_contexts.context_generation` and returns `{ closedSessionId: null, newContextGeneration: gen + 1 }` with HTTP `200 OK`.
2. **Analysis Against Canonical Decisions (SP-03, SP-11, DEC-045):**
   - Under DEC-045 (§6.3, Trigger 2 "Manual Staff Context Reset"): Floor staff is permitted to manually reset / mark Ready an empty table (where no active session exists) to sanitize the context and invalidate any abandoned guest tokens from walk-in customers who scanned the QR code and left without ordering. In that operational sense, incrementing `context_generation` on an unoccupied table is valid.
   - **Critical Vulnerability Identified:** Under SP-03A and SP-03B, pending dine-in QR orders in `AwaitingStaffAcceptance` or `AwaitingPayment` do **not** have a table session or bill bound to them yet (binding occurs upon staff acceptance). If a customer sits at an empty table and submits an order, and staff triggers `turnoverTableOperation` before accepting the order:
     - There is no open table session.
     - The previous code incremented `context_generation` immediately.
     - Result: The newly seated customer's guest session was prematurely invalidated while their order was pending in the staff inbox!
3. **Applied Minimum Safe Correction:**
   - In accordance with DEC-045 §6.4 (Step 4 "Evaluate & Resolve Pending Orders"), added an explicit pending-order gate to `turnoverTableOperation`:
     ```sql
     SELECT "id", "status"
     FROM "orders"
     WHERE "tenant_id" = :tenant_id
       AND "outlet_id" = :outlet_id
       AND "context_id" = :context_id
       AND "status" IN ('AwaitingStaffAcceptance', 'AwaitingPayment')
     LIMIT 1;
     ```
   - If pending orders exist for the context, `turnoverTableOperation` throws HTTP `409 Conflict` (`code: 'pending_orders_exist'`) stating that pending orders must be resolved before the table context can be turned over.

---

### 2.4 Check 4: Financial Transaction Safety

#### Mathematical Correctness & Formulas
1. **Integer Paise Arithmetic:**
   - Certified across all monetary calculations (subtotals, taxes, adjustments, round-off, payable totals, payments, refunds, and write-off deficits). Zero floating-point arithmetic.
2. **System Round-Off (Option A):**
   - Formula: $r = S \pmod{100}$. Remainder $1\text{--}49 \implies -r$; $50\text{--}99 \implies +(100 - r)$; $0 \implies 0$.
   - Tested on exact edge cases ($10049 \to -49$, $10050 \to +50$, $10051 \to +49$, $10099 \to +1$, $10000 \to 0$, $0 \to 0$).
   - Pre-tender freeze: Attempting `SystemRoundOff` after tender intake ($N > 0$) is rejected with HTTP `400 Bad Request` (`code: 'round_off_frozen_after_payment'`).
   - Deduplication: Idempotent replay finds the existing adjustment and returns it without inserting duplicate records.
3. **CreditDue Option 2A Enforcement:**
   - Evaluates $N = T$.
   - Rejects $N < T$ with HTTP `409 Conflict` (`code: 'outstanding_balance'`).
   - Rejects $N > T$ with HTTP `409 Conflict` (`code: 'credit_due_unresolved'`).
   - Zero auto-tip / gratuity conversion.
4. **Derived Payment Status:**
   - Calculated dynamically by `deriveBillPaymentStatus(T, N)`. Zero stored `payment_status` columns on `bills` or `payments`.
5. **Settlement / Payment Race Protection & Lock Hierarchy:**
   - Canonical lock rank hierarchy:
     $$\mathbf{external\_money\_receipts\ (0)} \longrightarrow \mathbf{service\_contexts\ (1)} \longrightarrow \mathbf{table\_sessions\ (2)} \longrightarrow \mathbf{bills\ (3)} \longrightarrow \mathbf{orders\ [UUID\ ASC]\ (4)}$$
   - Both `recordPaymentOperation` and `settleBillOperation` lock `bills` `FOR UPDATE`:
     - If payment intake executes first, it records tender and commits; settlement unblocks and evaluates $N = T$ against the new tender.
     - If settlement executes first, it sets `bills.status = 'Closed'`; payment intake unblocks, reads `status === 'Closed'`, and immediately throws `409 bill_already_closed`.
   - Deadlock hazard between payment intake and settlement is zero because `recordPaymentOperation` locks `bills` directly (Rank 3) and never acquires parent locks (Rank 1 or 2) while holding Rank 3.

---

### 2.5 Check 5: Tenant Isolation and API Security

1. **Authentication Hook:**
   - `services/api/src/modules/staff/staff.routes.ts` enforces `preHandler` hook verifying Supabase Bearer JWT signature, issuer, audience, active staff account status, and server-side session validity (1h idle timeout, 12h absolute limit).
2. **Tenant RLS Context:**
   - `fastify.withStaffTenantTransaction` sets PostgreSQL session variable `app.current_tenant_id` within the transaction, activating database-level RLS policies.
   - All queries in `settlement-service.ts` include explicit tenant filters: `WHERE "tenant_id" = :tenant_id AND "outlet_id" = :outlet_id`.
3. **RBAC Authorization:**
   - Adjustments: Requires `pos.discount.apply` permission.
   - Payments: Requires `pos.collect_payment` permission.
   - Settlement: Requires staff assigned to outlet with valid session.
   - Write-Off: Strictly requires Manager or Business Owner authority.
4. **Database Privilege Boundaries:**
   - Role `asso_app_user` has `SELECT, INSERT` only on `bill_adjustments`, `payments`, and `payment_reference_registry`. Zero `UPDATE`, `DELETE`, or `TRUNCATE` privileges.
   - Engine-level anti-tamper triggers (`55000`) prevent modification of financial ledgers.

---

### 2.6 Check 6: Test Evidence & Concurrency Limitations

#### Command & Result Audit

1. **Database Test Suite:**
   - Command: `npm run db:test` (`packages/db/src/tests/pglite-isolated-migration-rls.test.mjs`)
   - Actual Result: **287 Passed | 0 Failed | 0 Unsupported** across 21 test suites.
   - Suite 21 verifies 18 Phase 2E.3 scenarios (SystemRoundOff calculation, signed deltas, zero-due bills, null authorizers, deduplication, tender freeze, Q-083 fail-closed discount, approved discount execution, outstanding balance 409, credit due 409, exact settlement 200, terminal order gate, dine-in decoupling, turnover decoupling, walkout write-off, and table turnover).
2. **Fastify API Test Suite:**
   - Command: `npm run test:api` (`services/api/src/tests/*.test.mjs`)
   - Actual Result: **111 Passed | 0 Failed** across 4 test suites (`api-integration`, `jwt-verifier`, `server-unit`, `staff-payments-api`, `staff-settlement-api`).
   - `staff-settlement-api.test.mjs` verifies 18 end-to-end HTTP scenarios covering all 4 new endpoints.
3. **Workspace Total:** **398 automated tests passing cleanly with 0 failures.**

#### Concurrency Testing Limitations (PGlite vs. Real PostgreSQL)
- **What PGlite Confirms:**
  - Full PostgreSQL SQL parsing, data types, foreign keys, triggers, and check constraints.
  - Partial unique index enforcement (`idx_table_sessions_single_open`).
  - Immutability trigger exceptions (`SQLSTATE 55000`).
  - Transactional rollback on error and transaction isolation semantics.
  - Sequential execution of `FOR UPDATE` queries.
- **What PGlite CANNOT Confirm (Limitations):**
  - PGlite is single-threaded / single-connection per instance.
  - It **cannot** simulate simultaneous multi-connection race conditions where two distinct operating-system threads issue conflicting row-lock transactions concurrently.
  - The following Concurrency Test Scenarios (CTS) remain **unverified under real multi-connection load**:
    - **CTS-07:** Concurrent `recordPaymentOperation` vs. `settleBillOperation` on the same bill across two active connections.
    - **CTS-08:** Concurrent `turnoverTableOperation` vs. `acceptStaffOrderAtomic` on the same service context across two active connections.
    - True deadlock detection (`SQLSTATE 40P01`) under high concurrency.
  - *Audit Mandate:* CTS-07 and CTS-08 must be executed against a multi-connection PostgreSQL staging environment before production deployment.

---

### 2.7 Check 7: Roadmap Consistency

#### Analysis of Roadmap Bifurcation
A discrepancy exists between the original Phase 2E discovery document and subsequent gate tables regarding the scope of Phase 2E.4:

1. **`phase-2e-billing-payment-discovery.md` §14 / §15:**
   - Defined Phase 2E.4 as: **"Financial Corrections & Sensitive Action Handlers"**.
   - Scope included: `voidPaymentOperation`, `recordRefundOperation`, `resolveExternalReceiptOperation` (Path A refunds vs. Path B replacements), and the mandatory lock-order refactoring of `acceptStaffOrderAtomic`.
2. **`phase-2e-authorization-gate.md` §3 (Table 3) & Completion Report:**
   - Described Phase 2E.4 as: **"Pay-First Ordering & External Receipts"**.
   - Scope included: Pay-first QR order placement gate, payment hold timers (Q-020), and late payment capture.
3. **Audit Finding:**
   - Neither `voidPaymentOperation` nor `recordRefundOperation` has been implemented in Fastify domain code yet (in Phase 2E.3 tests, refunds were created via direct SQL fixtures to test settlement Option 2A).
   - If Phase 2E.4 only focuses on Pay-First QR ordering, core financial corrections (staff payment void and refund operations) would remain missing from the domain layer!
4. **Authoritative Roadmap Reconciliation:**
   - Phase 2E.4 must be formally consolidated and scoped to include:
     1. **Core Financial Corrections:** `voidPaymentOperation` (conforming to Option 4A) and `recordRefundOperation`.
     2. **External Receipt Resolution:** `resolveExternalReceiptOperation` (Path A partial refunds vs Path B order replacement under Alternative 1A and Policy A.1).
     3. **Concurrency Refactoring:** Mandatory top-down lock refactoring of `acceptStaffOrderAtomic` (fixing inverted order lock).
     4. **Pay-First Ordering Workflows:** Pay-first QR intake, payment hold timers (Q-020), and late payment capture.

---

## 3. Summary of Findings & Hardening Applied

| ID | Category | Description | Severity | Resolution / Status |
| :--- | :--- | :--- | :---: | :--- |
| **AUD-01** | Authorization | `applyBillAdjustmentOperation` did not validate outlet, action type, or amount cap on approved request | Medium | **Corrected & Hardened:** Added explicit validation for `outlet_id`, `action_type = 'pos.discount.apply'`, and `amountPaise <= threshold`. |
| **AUD-02** | Authorization | `writeOffBillOperation` accepted `approval_request_id` without strict state, target, or expiry validation | Medium | **Corrected & Hardened:** Added strict validation for `approval_request_id` existence, bill target, approved status, and database expiry. |
| **AUD-03** | Lifecycle | `turnoverTableOperation` incremented `context_generation` on empty table without checking for pending unaccepted orders | Medium | **Corrected & Hardened:** Added check for `AwaitingStaffAcceptance` / `AwaitingPayment` orders on context; rejects with `409 pending_orders_exist`. |
| **AUD-04** | Concurrency | PGlite test suite cannot test simultaneous multi-connection race conditions (CTS-07, CTS-08) | Low (Known) | **Documented Limitation:** Real PostgreSQL multi-connection CTS testing required in staging environment. |
| **AUD-05** | Roadmap | Phase 2E.4 scope bifurcated between Financial Corrections and Pay-First QR Ordering | Low (Doc) | **Reconciled:** Consolidated Phase 2E.4 scope documented for Product Owner directive. |

---

## 4. Final Audit Determination & Recommendation

### 4.1 Final Audit Status: **VERIFIED WITH LIMITATIONS**

- **Verified:** All Phase 2E.3 domain services, Fastify staff endpoints, OpenAPI contracts, integer paise math, CreditDue Option 2A, System Round-Off Option A, Walkout accounting, and table turnover invariants are fully implemented, hardened, and verified with 398 passing tests.
- **Limitations:**
  1. Multi-connection concurrency testing (CTS-07, CTS-08) cannot be performed in single-process PGlite and remains deferred to real PostgreSQL staging.
  2. Cloud-hosted Supabase AWS Mumbai (`ap-south-1`) remains completely UNTOUCHED / UNKNOWN in accordance with strict sandbox rules.

### 4.2 Explicit Phasing Recommendation

1. **Phase 2E.3 Closure:** Phase 2E.3 is formally **CLOSED**. The implementation satisfies all functional, architectural, and security requirements of directive `PO-DIR-2E.3-IMPLEMENTATION`.
2. **Phase 2E.4 Readiness:** Phase 2E.4 is **NOT READY** for immediate code execution until the Product Owner issues a separate, dedicated **Phase 2E.4 Implementation Directive** that:
   - Formally unifies the consolidated Phase 2E.4 scope (Financial Corrections, External Receipt Resolution, Lock Refactoring, and Pay-First Ordering).
   - Approves candidate decisions for Q-020 (Payment Hold initial 3m / total 10m cap) and Q-021 (Partial Payment Hold manager resolution).
   - Authorizes physical implementation.

