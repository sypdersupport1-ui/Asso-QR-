# ASSO QR Order — Formal Phase 2E.3 System Architect Review
## Bill Settlement, Adjustments, Financial Write-Offs, and Table Turnover

**Document ID:** `ARCH-REV-2E.3-20261108`  
**Review Type:** Formal Architecture Review Gate (Phase 2E.3 Settlement & Turnover Architecture)  
**Lead Reviewer:** System Architect (Antigravity AI Lead System Architecture Specialist — Delegated AI Review Authority)  
**Review Date:** 08 November 2026  
**Status:** **CONDITIONALLY APPROVED** (Technical Architecture Certified Sound; Implementation Gated on Formal Product Owner Directive)  
**Authority:** Blueprint v0.2 §4, §11; Decision Register v0.7 §3.3, §5.1, §5.3, §5.4, §5.5, §6, §7; PRD v1 Draft §14  

---

## 1. Executive Summary & Review Outcome

The System Architect has conducted a rigorous technical architecture review of the Phase 2E.3 design specification documented in [`docs/architecture/phase-2e.3-bill-settlement-discovery.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e.3-bill-settlement-discovery.md), evaluating its integration with the existing repository schemas, financial ledgers (`0014`), payment reference registry (`0015`), approval workflow engine (`0009`), and canonical concurrency invariants.

### 1.1 Review Outcome: **CONDITIONALLY APPROVED**

| Architecture Area | Status | Core Architecture Finding |
|---|:---:|---|
| **A. Financial Settlement (`settleBillOperation`)** | **APPROVED** | Exact balance formula $N = T$ is mathematically sound. Outstanding balance ($N < T$) and CreditDue ($N > T$) correctly fail closed with 409 Conflict under Option 2A. Zero stored payment status columns on bills. |
| **B. Bill Adjustments & System Round-Off** | **APPROVED WITH RECOMMENDATIONS** | SystemRoundOff Option A (Nearest Rupee, Half-Up) integer paise calculation approved. Immutable ledger entries and pre-tender lifecycle timing certified. Technical recommendations provided for unresolved Q-083 Option A details. |
| **C. SP-18 Approval Workflow Consistency** | **APPROVED** | Existing approval request states (`Pending`, `Approved`, `Rejected`, `Expired`, `Withdrawn`) and execution statuses (`not_executed`, `executed`, `failed`) verified. Prohibition of speculative `Finalized` status confirmed. Pre-approval execution strictly blocked. |
| **D. Order Handover & Table Turnover** | **APPROVED** | Q-026 Scope B decoupling verified: dine-in food pass independent of session settlement; ticket `HandedOver` derives order `Completed` (prohibiting unapproved `Served` status). Two-phase separation of financial settlement from physical turnover (SP-03, SP-11) preserved. |
| **E. Financial Write-Off (`writeOffBillOperation`)** | **APPROVED** | Conformance with `chk_bills_closure_kind` (`closure_kind = 'WrittenOff'`) certified. Walkout correctly modeled as operational reason, not a closure kind. Gross total $T$ and net payments $N$ preserved; uncollected deficit recorded in `written_off_amount_paise = T - N`. |
| **F. Concurrency & Global Lock Hierarchy** | **APPROVED WITH SAFEGUARDS** | Strict top-down rank ordering (`external_money_receipts` $\to$ `service_contexts` $\to$ `table_sessions` $\to$ `bills` $\to$ `orders [UUID ASC]`) validated. Concurrent payment vs settlement race conditions resolved. Phase 2E.4 refactoring of `acceptStaffOrderAtomic` preserved. |
| **Overall Phase 2E.3 Implementation Gate** | **GATED** | Physical authoring of `services/api/src/domain/settlement-service.ts`, OpenAPI route modifications, and Suite 21 tests remains strictly gated on a **Formal Product Owner Implementation Directive**. |

---

## 2. Part A — Financial Settlement Architecture Review

### 2.1 Mathematical Formulation & Invariants
In accordance with Decision Register v0.7 §5.5 and DEC-042:
- **Adjusted Bill Total ($T$):**
  $$T = \text{subtotal\_paise} + \text{tax\_paise} + \text{round\_off\_paise} + \sum_{\text{discounts}} \text{adjustment.amount\_paise}$$
- **Net Valid Money ($N$):**
  $$N = \sum (\text{Valid Non-Voided Payments}) - \sum (\text{Completed Refunds})$$

### 2.2 Evaluation of the Three Balance Conditions
1. **Outstanding Balance ($N < T$):**
   - Settlement is **strictly rejected** with HTTP `409 Conflict` (`code: 'outstanding_balance'`).
   - Domain response payload provides deterministic breakdown:
     `{ totalPayablePaise: T, netValidPaise: N, balanceDuePaise: T - N }`.
2. **Exact Payment Equality ($N = T$):**
   - Financial gate **passes**.
   - Handles the zero-due edge case ($T = 0, N = 0$) identically, allowing complimentary or 100% discounted meals to settle cleanly with `closure_kind = 'Settled'`.
3. **CreditDue / Overpayment ($N > T$):**
   - Under **Product Owner Selected Option 2A**, settlement is **strictly rejected** with HTTP `409 Conflict` (`code: 'credit_due_unresolved'`).
   - Rejection payload reports `{ totalPayablePaise: T, netValidPaise: N, excessPaidPaise: N - T }`.
   - The cashier/manager must resolve the overpayment via an authorized refund or tender void (obeying Option 4A void-after-refund rules) before settlement can proceed.
   - **Architectural Certification:** Rejection of Option 2B (automatic tip / gratuity ledger expansion) is verified. No tip ledger or automatic adjustment may dynamically alter $T$ to bypass an overpayment condition.

### 2.3 Order State Gate & Terminal Lifecycle Verification
- **Rejection of Unapproved Status 'Served':**
  Repository inspection of `packages/db/src/schema/orders.ts` (`chk_orders_status_valid`) confirms canonical order statuses are strictly:
  `'AwaitingStaffAcceptance'`, `'AwaitingPayment'`, `'Released'`, `'Completed'`, `'Rejected'`, `'Expired'`, `'Cancelled'`.
  The status `'Served'` does not exist and is rejected from the settlement gate specification.
- **Approved Terminal States (Settlement Permitted):**
  `Completed`, `Cancelled`, `Rejected`, `Expired`.
- **Non-Terminal States (Settlement Blocked):**
  `AwaitingStaffAcceptance`, `AwaitingPayment`, `Released`.
- **Enforcement Rule:**
  Settlement transactions must execute a locked verification query against all orders bound to the bill:
  ```sql
  SELECT id, status FROM orders WHERE bill_id = :billId AND status NOT IN ('Completed', 'Cancelled', 'Rejected', 'Expired');
  ```
  If any rows return, settlement fails closed with HTTP `409 Conflict` (`code: 'active_orders_remain'`).

### 2.4 Atomic Bill Closure Mechanics
Upon satisfying all financial and order-state gates, the bill is closed atomically:
```sql
UPDATE bills
SET status = 'Closed',
    closure_kind = 'Settled',
    closed_by_staff_id = :actorStaffId,
    closed_at = now()
WHERE tenant_id = :tenantId
  AND outlet_id = :outletId
  AND id = :billId
  AND status = 'Open';
```
- **Concurrency Guard:** The condition `AND status = 'Open'` guarantees that concurrent settlement calls serialize, and exactly one execution succeeds in transitioning the bill.
- **Derived Payment Status Preservation:** Zero `payment_status` columns exist on `bills`. Payment status remains purely derived from $T$ and $N$.

---

## 3. Part B — Bill Adjustments & Round-Off Architecture Review

### 3.1 System Round-Off Design (Option A Selected)
- **Mathematical Specification:**
  Let $S$ be the unrounded subtotal plus discretionary adjustments:
  $$r = S \pmod{100} \quad (0 \le r < 100)$$
  $$\text{round\_off\_paise} = \begin{cases} 
  0 & \text{if } r = 0 \\
  -r & \text{if } 1 \le r < 50 \quad (\text{Round down to previous whole rupee}) \\
  +(100 - r) & \text{if } 50 \le r \le 99 \quad (\text{Round up to next whole rupee})
  \end{cases}$$
- **Integer Arithmetic Invariant:** Computed exclusively using integer remainder and subtraction; JavaScript floating-point arithmetic is strictly prohibited.
- **Ledger Storage:**
  - Inserted into `bill_adjustments` with `adjustment_type = 'SystemRoundOff'`.
  - Amount stored as signed delta ($-99 \le \text{amount\_paise} \le +99$, non-zero).
  - Schema constraint `chk_bill_adjustments_auth_coherence` strictly verified:
    `adjustment_type = 'SystemRoundOff' AND authorized_by_staff_id IS NULL AND (reason IS NULL OR reason = '')`.
  - On `bills`, `round_off_paise` is updated to match. If $r = 0$, `round_off_paise = 0` and no adjustment row is inserted (satisfying `chk_bill_adjustments_amount_non_zero`).

### 3.2 Round-Off Lifecycle Timing & Deduplication Safeguard
> [!CRITICAL]
> **Architectural Safeguard — Pre-Tender Round-Off Freeze:**  
> In accumulating dine-in sessions, multiple orders may be accepted across time. If `SystemRoundOff` is calculated upon the first order, subsequent orders will render the existing round-off invalid.
> 
> **Architect Mandate:**
> 1. `SystemRoundOff` must be computed and recorded at the moment the bill is **presented / frozen for payment** (immediately prior to recording the first payment tender).
> 2. Once the first payment is recorded ($N > 0$), the bill's liability is **tender-locked**: no further round-off adjustments or new orders may be bound to that bill.
> 3. **Deduplication:** Domain service `applySystemRoundOff` must acquire a row-lock on `bills` `FOR UPDATE` and assert that no row with `adjustment_type = 'SystemRoundOff'` exists in `bill_adjustments` for that `bill_id`. Re-invocations return the existing adjustment without duplicate insertion.

### 3.3 Discretionary Discounts & Q-083 Technical Recommendations
The Product Owner selected **Option A (Absolute Paise Threshold)** for Q-083, rejecting Option B (percentage-based threshold). The System Architect provides the following formal technical recommendations for the unresolved parameters, without pre-empting Product Owner authority:

1. **Comparison Operator:**
   - **Recommendation:** Implement **inclusive thresholding** (`amount_paise >= threshold_amount_paise`).
   - **Rationale:** A threshold represents the maximum limit a staff role may apply independently. If threshold is 50,000 paise (₹500), a discount of ₹500 should trigger manager approval, while ₹499.99 (49,999 paise) bypasses. This aligns with standard POS internal control practices.
2. **Individual vs. Cumulative Evaluation:**
   - **Recommendation:** Implement **individual adjustment thresholding** for V1, while logging cumulative discount totals in audit metadata.
   - **Rationale:** Cumulative evaluation requires tracking complex multi-line adjustment combinations on mutating bills. Individual evaluation is deterministic and sufficient for Phase 2E.3. Cumulative thresholding should be deferred to a future policy flag.
3. **Configuration Scope (Tenant vs. Outlet):**
   - **Recommendation:** Support **hierarchical resolution with outlet override**.
   - **Rationale:** `approval_policies` already supports optional `outlet_id`. Resolution query checks for outlet-specific policy first (`outlet_id = :outletId`); if absent, it falls back to tenant-default policy (`outlet_id IS NULL`).
4. **Authorized Configuration Roles:**
   - **Recommendation:** Restrict policy authoring to `BusinessOwner` for tenant-level policies, and `OutletManager` for outlet overrides.
5. **Missing Policy Posture:**
   - **Recommendation:** Maintain the established **fail-closed** architecture (`403 Forbidden: no_policy_configured`), exactly as implemented in `services/api/src/domain/approval-service.ts`. If an action requires approval but no enabled policy exists, the action is rejected.

---

## 4. Part C — SP-18 Approval Workflow Consistency

### 4.1 Schema & Domain Verification
Inspection of `packages/db/src/schema/approvals.ts` and `services/api/src/domain/approval-service.ts` confirms:
- **Canonical Approval Request States:** Strictly `Pending`, `Approved`, `Rejected`, `Expired`, `Withdrawn`.
- **Canonical Action Execution Statuses:** Strictly `not_executed`, `executed`, `failed`.
- **Rejection of Speculative Status 'Finalized':**
  `Finalized` is **not** an approval status. There is a database timestamp column `finalized_at` recording when the terminal decision was made. The status of an approved request is `Approved`, and its execution status transitions from `not_executed` to `executed`. Introducing `Finalized` as a status value violates schema constraint `chk_approval_requests_status` and is rejected.

### 4.2 Pre-Approval Execution Invariants
- `executeApprovedAction` strictly enforces:
  1. `request.status === 'Approved'` (throws `400 action_not_approved` if `Pending`, `Rejected`, `Expired`, or `Withdrawn`).
  2. `request.execution_status === 'not_executed'` (throws `409 action_already_executed` on replay).
  3. Database time check: `now() < request.expires_at` (throws `400 request_expired`).
  4. Immutable snapshot validation: JSON payload semantically deep-equals `payload_snapshot`.
- **Certification:** Under no circumstances can a discretionary discount or walkout write-off execute prior to explicit approval by an authorized manager.

---

## 5. Part D — Order Handover & Table Turnover Architecture

### 5.1 Preservation of Q-026 Scope B (Dine-In Decoupling)
- **Handover Decoupled from Settlement:**
  In dine-in service, customers order multiple courses across a single session. Food handover from kitchen stations is tracked via kitchen ticket lifecycle (`New` $\to$ `Preparing` $\to$ `Ready` $\to$ `HandedOver`).
- **Order Completion Derived from Tickets:**
  When all active kitchen tickets for an order reach `HandedOver`, the order transitions from `Released` to its canonical terminal status `Completed`. This transition is purely operational and requires zero financial settlement.
- **Payment-Gated Workflows Segregated:**
  For Counter and Takeaway workflows, payment is gated prior to order release. Scope B explicitly preserves this segregation: dine-in accumulating billing cannot be used to bypass counter/takeaway payment gates.

### 5.2 Preservation of SP-03 and SP-11 (Two-Phase Table Turnover)
The System Architect confirms the strict architectural decoupling between financial settlement and physical turnover:

```
[Phase 1: Financial Settlement (settleBillOperation)]
   │
   ├─► bills.status = 'Closed', closure_kind = 'Settled'
   ├─► table_sessions.status remains 'Open'
   ├─► service_contexts.context_generation remains UNCHANGED
   └─► Customer guest sessions remain VALID (receipt viewing, lingering)
   
[Phase 2: Physical Table Turnover (turnoverTableOperation / markTableReady)]
   │
   ├─► Staff physically clears and sanitizes table
   ├─► table_sessions.status = 'Closed', closed_at = now()
   ├─► service_contexts.context_generation = context_generation + 1
   ├─► Previous guest sessions cryptographically INVALIDATED
   └─► Partial unique index idx_table_sessions_single_open UNLOCKED for next party
```

- **Architectural Certification:** Direct closure of `table_sessions` or incrementing `context_generation` inside `settleBillOperation` is **strictly rejected**. Customers must be permitted to linger and view digital receipts without immediately invalidating their session or releasing the table to incoming walk-ins.

---

## 6. Part E — Financial Write-Off Architecture (`writeOffBillOperation`)

### 6.1 Database Constraint Conformance
- In `bills`, check constraint `chk_bills_closure_kind` enforces:
  `CHECK (closure_kind IS NULL OR closure_kind IN ('Settled', 'WrittenOff'))`.
- **Rejection of 'Walkout' as Closure Kind:**
  Introducing `closure_kind = 'Walkout'` would violate database constraints. Walkout is strictly recorded as:
  - `status = 'Closed'`
  - `closure_kind = 'WrittenOff'`
  - `written_off_amount_paise = T - N` (where $T > N$)
  - `closure_reason = 'Walkout: ' || input.reason`
  - `closed_by_staff_id = principal.userId`
  - `closed_at = now()`

### 6.2 Accounting and Statutory Integrity
- **Gross Liability Preserved:**
  Gross bill amount $T$ (`bills.total_payable_paise`) and recorded payments $N$ (`payments`) remain untouched.
- **Audit Deficit Tracking:**
  The uncollected amount ($T - N$) is isolated in `bills.written_off_amount_paise`.
- **Statutory Decoupling:**
  In Phase 2E.3 (under development boundary `tax_paise = 0`), write-offs do not create fake discounts or credit notes. Statutory tax treatment of bad debts remains strictly deferred to Chartered Accountant review under blockers `B-01` and `KG-04`.

---

## 7. Part F — Concurrency & Global Lock Hierarchy Review

### 7.1 Canonical Lock Hierarchy Validation
The global lock hierarchy established in Phase 2E Supplemental Review (`ARCH-REV-2E-SUPP-20261104`) governs all operations touching financial and operational tables:

$$\text{Rank 0: } \texttt{external\_money\_receipts} \longrightarrow \text{Rank 1: } \texttt{service\_contexts} \longrightarrow \text{Rank 2: } \texttt{table\_sessions} \longrightarrow \text{Rank 3: } \texttt{bills} \longrightarrow \text{Rank 4: } \texttt{orders (UUID ASC)}$$

### 7.2 Phase 2E.3 Operation Lock Sequences

| Operation | Locks Acquired (in exact rank order) | Concurrency Protection |
|---|---|---|
| **`settleBillOperation`** | Rank 1: `service_contexts` `FOR UPDATE`<br>Rank 2: `table_sessions` `FOR UPDATE`<br>Rank 3: `bills` `FOR UPDATE`<br>Rank 4: `orders` (all linked, UUID ASC) `FOR UPDATE` | Serializes against concurrent payment intake, new order acceptance, and table turnover. |
| **`writeOffBillOperation`** | Rank 1: `service_contexts` `FOR UPDATE`<br>Rank 2: `table_sessions` `FOR UPDATE`<br>Rank 3: `bills` `FOR UPDATE`<br>Rank 4: `orders` (UUID ASC) `FOR UPDATE` | Prevents race condition with late payments or active kitchen tickets. |
| **`applyBillAdjustmentOperation`** | Rank 1: `service_contexts` `FOR UPDATE`<br>Rank 2: `table_sessions` `FOR UPDATE`<br>Rank 3: `bills` `FOR UPDATE` | Prevents concurrent subtotal drift while inserting adjustment. |
| **`turnoverTableOperation`** | Rank 1: `service_contexts` `FOR UPDATE`<br>Rank 2: `table_sessions` `FOR UPDATE` | Serializes session close and generation increment; prevents duplicate open sessions. |
| **`recordPaymentOperation`** | Rank 1: `service_contexts` `FOR UPDATE`<br>Rank 2: `table_sessions` `FOR UPDATE`<br>Rank 3: `bills` `FOR UPDATE` | Serializes payment intake against settlement; guarantees exact balance check holds. |

### 7.3 Mandatory Phase 2E.4 Refactoring of `acceptStaffOrderAtomic`
- **Current Defect:**
  In `services/api/src/domain/staff-order-service.ts`, `acceptStaffOrderAtomic` currently locks `orders` (Rank 4) *before* locking `table_sessions` (Rank 2) and `bills` (Rank 3). This inverts the lock hierarchy and introduces a theoretical deadlock hazard against `settleBillOperation`.
- **Architect Determination:**
  Refactoring `acceptStaffOrderAtomic` is already formally scheduled for Phase 2E.4 (as documented in [`docs/architecture/phase-2e-authorization-gate.md §7.5`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-authorization-gate.md#L173-L178)).
- **Mandated Safeguard for Phase 2E.3:**
  Phase 2E.3 operations must strictly follow the top-down rank order (Rank 1 $\to$ 2 $\to$ 3 $\to$ 4). In Phase 2E.4, `acceptStaffOrderAtomic` will be refactored to:
  1. Inspect order without a lock.
  2. Acquire Rank 1 $\to$ Rank 2 $\to$ Rank 3 locks.
  3. Acquire Rank 4 `orders` row-lock `FOR UPDATE`.
  4. Revalidate `order.status === 'AwaitingStaffAcceptance'`.

---

## 8. Summary of Review Outcomes

### 8.1 Approved Technical Designs
1. **Option 2A Financial Settlement:** Strict $N = T$ equality gate; 409 `outstanding_balance` on $N < T$; 409 `credit_due_unresolved` on $N > T$.
2. **Option A System Round-Off:** Nearest Rupee, Half-Up tie-breaking using signed integer paise delta; immutable `bill_adjustments` storage.
3. **Q-026 Scope B Handover:** Dine-in food pass decoupled from financial settlement; kitchen ticket `HandedOver` derives order `Completed`.
4. **SP-03 & SP-11 Table Turnover:** Two-phase lifecycle; turnover (`markTableReady`) is decoupled from bill settlement.
5. **Walkout Accounting:** `closure_kind = 'WrittenOff'`, preserving gross liability $T$ and net payments $N$, recording deficit in `written_off_amount_paise`.
6. **Top-Down Lock Hierarchy:** Rank 1 through Rank 4 ordering eliminating deadlocks.

### 8.2 Conditionally Approved Designs
1. **Pre-Tender Round-Off Freeze:** Approved subject to the safeguard that round-off is computed upon payment presentation, and frozen once $N > 0$.
2. **Discretionary Discount Integration:** Approved subject to inclusive operator (`>=`), outlet-fallback resolution, and fail-closed missing policy enforcement.

### 8.3 Rejected Designs & Rationale

| Rejected Design | Reason for Rejection | Approved Architecture Direction |
|---|---|---|
| **Option 2B (Gratuity / Tip Adjustment for Overpayment)** | Violates Product Owner selection of Option 2A; dynamically alters bill total $T$ and introduces unverified tax turnover issues. | Option 2A: Reject $N > T$ with 409 `credit_due_unresolved`. Require refund or tender void to reach $N = T$. |
| **Introducing Status 'Served' on Orders** | Does not exist in database constraint `chk_orders_status_valid` or Decision Register v0.7 §5.1. | Child tickets track `HandedOver`; order transitions to canonical terminal status `Completed`. |
| **Introducing `closure_kind = 'Walkout'`** | Violates database check constraint `chk_bills_closure_kind` (`Settled`, `WrittenOff`). | Use `closure_kind = 'WrittenOff'` with `closure_reason = 'Walkout: ' || reason`. |
| **Introducing Status 'Finalized' on Approvals** | Violates database check constraint `chk_approval_requests_status`. | Request status remains `Approved`; action execution tracked via `execution_status = 'executed'`. |
| **Automatic Table Session Closure on Settlement** | Violates SP-03 and SP-11; immediately invalidates lingering customer guest sessions and QR tokens. | Keep `table_sessions` open until staff explicitly executes `turnoverTableOperation` (`markTableReady`). |
| **Inverted Order Lock Acquisition** | Locking `orders` before `table_sessions`/`bills` violates the canonical lock hierarchy and causes deadlocks. | Top-down lock acquisition (Rank 1 $\to$ 2 $\to$ 3 $\to$ 4) mandated across all financial operations. |

---

## 9. Remaining Product Owner Decisions (Open Questions)

The following policy configuration items remain explicitly **OPEN** and must not be hardcoded or defaulted:
1. **Q-083 Detailed Threshold Parameters:** Exact monetary threshold amounts, comparison operator confirmation, and configuration owner permissions.
2. **Q-024 / KG-01 (Cashier Void Window):** Candidate 10-minute self-void window duration vs. CA statutory tax invoice timing.
3. **Q-081 (Idempotency Key TTL):** Candidate 24-hour TTL vs. permanent audit retention of financial idempotency keys.
4. **SP-17 (Business-Day Close Model):** Option 17.1A (Strict Financial Close) vs. Option 17.1B (Audited Operational Close with Carry-Forward).
5. **B-01 / KG-04 (Statutory GST Compliance):** Statutory tax rates, invoice numbering sequences, and tax rounding (Option 5A tax-disabled mode strictly preserved).

---

## 10. Required Test Scenarios (Suite 21 & Concurrency Scenarios)

The implementation must author and verify the following 20 automated test scenarios:

### 10.1 PGlite Database Suite (Suite 21 — 18 Scenarios)
1. `test_round_off_half_up_positive`: Remainder 50–99 paise adds $+ (100 - r)$ paise to reach next whole rupee.
2. `test_round_off_half_up_negative`: Remainder 1–49 paise subtracts $-r$ paise to reach previous whole rupee.
3. `test_round_off_exact_zero`: Exact whole rupee produces 0 paise adjustment and inserts zero adjustment rows.
4. `test_round_off_auth_coherence`: Asserts `authorized_by_staff_id IS NULL` and `reason IS NULL` on `SystemRoundOff`.
5. `test_discretionary_discount_requires_auth`: Asserts non-null authorizer and reason code on discretionary discounts.
6. `test_pre_tender_round_off_freeze`: Asserts round-off cannot be modified after payments are recorded ($N > 0$).
7. `test_settlement_rejected_on_outstanding_balance`: $N < T$ returns HTTP 409 `outstanding_balance`.
8. `test_settlement_rejected_on_credit_due`: $N > T$ returns HTTP 409 `credit_due_unresolved` under Option 2A.
9. `test_settlement_succeeds_on_exact_balance`: $N = T$ transitions bill to `Closed` with `closure_kind = 'Settled'`.
10. `test_settlement_zero_due`: $T = 0, N = 0$ transitions bill to `Closed` with `closure_kind = 'Settled'`.
11. `test_settlement_blocked_by_active_order`: Order in `Released` status blocks settlement with 409 `active_orders_remain`.
12. `test_settlement_permitted_terminal_orders`: Orders in `Completed`, `Cancelled`, `Rejected`, `Expired` permit settlement.
13. `test_dine_in_handover_decoupled`: Ticket progression to `HandedOver` derives order `Completed` while bill remains open.
14. `test_settlement_preserves_open_session`: Settling bill does not close `table_sessions` or increment `context_generation`.
15. `test_turnover_closes_session_increments_generation`: `turnoverTableOperation` closes session and increments generation.
16. `test_turnover_invalidates_guest_session`: Generation increment causes subsequent QR queries to create fresh sessions.
17. `test_walkout_write_off_record`: Records `closure_kind = 'WrittenOff'`, sets `written_off_amount_paise = T - N`.
18. `test_walkout_preserves_gross_liability`: Gross $T$ and net $N$ remain unchanged in write-off closure.

### 10.2 Concurrency Test Scenarios (CTS)
- **CTS-07: Concurrent Payment vs. Bill Settlement:**
  Issue concurrent `recordPaymentOperation` and `settleBillOperation` on the same bill. Lock on `bills` `FOR UPDATE` must serialize transactions; settlement evaluates the final post-payment balance.
- **CTS-08: Concurrent Turnover vs. New Order Placement:**
  Issue concurrent `turnoverTableOperation` and `acceptStaffOrderAtomic` on the same service context. Rank 1 `service_contexts` lock serializes transactions; order placement against a turning-over context aborts or binds cleanly to the fresh session.

---

## 11. Implementation Dependencies & Phasing Gate

Physical implementation of Phase 2E.3 must adhere to the following strict sequence:
1. **Prerequisite:** This System Architect review must be formally acknowledged.
2. **Prerequisite:** Product Owner must issue the **Formal Phase 2E.3 Implementation Directive**.
3. **Execution Steps:**
   - Step 1: Implement domain services in `services/api/src/domain/settlement-service.ts`.
   - Step 2: Update TypeScript types in `services/api/src/domain/types.ts`.
   - Step 3: Update OpenAPI contract in `docs/openapi/staff-v1.yaml`.
   - Step 4: Mount Fastify staff routes in `services/api/src/modules/staff/staff.routes.ts`.
   - Step 5: Implement Suite 21 automated database tests and Fastify API tests.
   - Step 6: Update governance registers (`decision-status-register.md`, `open-questions-register.md`).

---

## 12. Reviewer Authority & Sign-Off Certification

This review was conducted through delegated AI-assisted architectural analysis under the governing rules of `.agents/rules/AGENTS.md` and `.agents/rules/project-guardrails.md`. No human reviewer identities have been simulated.

```
Formal Review Outcome: CONDITIONALLY APPROVED
Review Authority: Antigravity AI Lead System Architecture Specialist
Document Reference: ARCH-REV-2E.3-20261108
Verification Date: 08 November 2026
Implementation Gate Status: LOCKED (Awaiting Product Owner Directive)
```

