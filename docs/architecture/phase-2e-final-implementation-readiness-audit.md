# Phase 2E: Final Lock Hierarchy and Replacement Flow Evidence Audit

**Document Version:** 1.2.0  
**Date:** 05 November 2026 (Revised with financial ledger terminology clarification)  
**Auditor:** Antigravity AI Architecture & Quality Audit  
**Authority:** Blueprint v0.2 §11; Decision Register v0.7 §6, §7; [`docs/architecture/phase-2e-system-architect-review.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-system-architect-review.md)  
**Governing Documents:**
- [`docs/architecture/phase-2e-system-architect-review.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-system-architect-review.md)
- [`docs/architecture/phase-2e-approval-packet.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-approval-packet.md)
- [`docs/architecture/phase-2e-authorization-gate.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-authorization-gate.md)
- [`docs/architecture/phase-2e-billing-payment-discovery.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-billing-payment-discovery.md)
- [`services/api/src/domain/staff-order-service.ts`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/services/api/src/domain/staff-order-service.ts)

---

## 1. Executive Summary & Purpose

This audit provides an independent, evidence-based verification of the ASSO QR Order codebase and technical specifications prior to commencing Phase 2E.1 schema migrations.

The audit evaluates:
1. **Part A (Existing Lock Implementation):** The actual, empirical row-locking sequence currently implemented in Fastify services (`acceptStaffOrderAtomic`, `cancelStaffOrderOperation`, etc.) compared against the approved canonical lock hierarchy.
2. **Part B (Path B Replacement Specification):** The completeness of the architectural specification for `OrderReplacement` (Path B under Policy A.1) across all seven core operational dimensions.
3. **Part C (Readiness & Gating Determination):** The impact of identified discrepancies on Phase 2E.1 migration authoring versus subsequent Phase 2E.4 service implementation.

---

## 2. Part A: Existing Lock Implementation Code Audit

### 2.1 Empirical Lock Sequences in Code

A full AST and pattern inspection of `services/api/src` was conducted to identify all active `SELECT ... FOR UPDATE` transactional write paths:

#### 1. `acceptStaffOrderAtomic` ([`services/api/src/domain/staff-order-service.ts:130-350`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/services/api/src/domain/staff-order-service.ts#L130-L350))
- **Step 1 (Order Lock):** Line 142–160:
  ```sql
  SELECT id, outlet_id, context_id, status, subtotal_paise, tax_paise, total_paise, ...
  FROM "orders"
  WHERE "id" = ${orderId}::uuid AND "tenant_id" = ${principal.tenantId}::uuid
  FOR UPDATE
  ```
- **Step 2 (Table Session Lock):** Line 251–260:
  ```sql
  SELECT id, status
  FROM "table_sessions"
  WHERE tenant_id = ${principal.tenantId}::uuid AND outlet_id = ${order.outlet_id}::uuid 
    AND context_id = ${order.context_id}::uuid AND status = 'Open'
  LIMIT 1
  FOR UPDATE
  ```
- **Step 3 (Bill Lock):** Line 279–288:
  ```sql
  SELECT id, subtotal_paise, tax_paise, total_payable_paise
  FROM "bills"
  WHERE tenant_id = ${principal.tenantId}::uuid AND outlet_id = ${order.outlet_id}::uuid 
    AND session_id = ${sessionId}::uuid AND status = 'Open'
  LIMIT 1
  FOR UPDATE
  ```
- **`service_contexts` Lock:** **Completely absent.** The query does not acquire any lock on `service_contexts`.
- **Actual Code Lock Sequence:**
  $$\mathbf{orders} \longrightarrow \mathbf{table\_sessions} \longrightarrow \mathbf{bills}$$

#### 2. `cancelStaffOrderOperation` ([`services/api/src/domain/staff-order-service.ts:386-460`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/services/api/src/domain/staff-order-service.ts#L386-L460))
- **Step 1 (Order Lock):** Line 387–405:
  ```sql
  SELECT id, tenant_id, outlet_id, status, ...
  FROM "orders"
  WHERE "id" = ${orderId}::uuid AND "tenant_id" = ${tenantId}::uuid
  FOR UPDATE
  ```
- **Context, Session, and Bill Locks:** **Zero locks.** The operation acquires row locks strictly on `orders`. If `order.bill_id !== null || order.session_id !== null`, it immediately throws `409 Conflict` without requesting any parent locks.

#### 3. `submitCustomerOrder` ([`services/api/src/domain/order-service.ts:33-263`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/services/api/src/domain/order-service.ts#L33-L263))
- **Lock Acquisition:** Pure `INSERT` statements into `idempotency_keys`, `orders`, and `order_items`. Zero row locks on parent structures.

#### 4. Existing Settlement-Related Transactions
- **Codebase Search Result:** Zero settlement-related transaction code exists in `services/api/src`. Bill settlement endpoints and transactions are scheduled for Phase 2E.3.

---

### 2.2 Comparison with Approved Canonical Hierarchy

| Structural Attribute | Approved Architectural Hierarchy | Actual Current Code Implementation |
|---|---|---|
| **Canonical Sequence** | $\mathbf{external\_money\_receipts} \longrightarrow \mathbf{service\_contexts} \longrightarrow \mathbf{table\_sessions} \longrightarrow \mathbf{bills} \longrightarrow \mathbf{orders\ (UUID\ ASC)}$ | $\mathbf{orders} \longrightarrow \mathbf{table\_sessions} \longrightarrow \mathbf{bills}$ (in `acceptStaffOrderAtomic`) |
| **`external_money_receipts` Lock** | Rank 0 (Acquired first for Path A and Path B) | Not yet created in database or code |
| **`service_contexts` Lock** | Rank 1 (Serializes context generation and session creation) | Completely absent in current code |
| **`table_sessions` Lock** | Rank 2 | Acquired second (after `orders`) |
| **`bills` Lock** | Rank 3 | Acquired third (after `table_sessions`) |
| **`orders` Lock** | Rank 4 (Acquired last after all parent locks) | Acquired **first** (inverted) |

### 2.3 Refactoring Status & Deadlock-Proof Applicability

> [!CAUTION]
> **AUDIT FINDING 1 (Refactoring Pending in Code):**  
> `acceptStaffOrderAtomic` in [`services/api/src/domain/staff-order-service.ts`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/services/api/src/domain/staff-order-service.ts) has **NOT** yet been refactored. It continues to run with the legacy bottom-up lock order (`orders → table_sessions → bills`) and omits the `service_contexts` lock.  
> The harmonized top-down sequence documented in [`phase-2e-billing-payment-discovery.md §15.4`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-billing-payment-discovery.md) is currently an **architectural specification**, not yet deployed code.

#### Applicability of the System Architect's Deadlock Proof:
1. The mathematical proof of deadlock-free execution in `phase-2e-system-architect-review.md` (§2.4.4 and §4.4) is a formal proof of the **target architectural model** where `acceptStaffOrderAtomic` adheres to the harmonized sequence:
   $$\mathbf{service\_contexts} \longrightarrow \mathbf{table\_sessions} \longrightarrow \mathbf{bills} \longrightarrow \mathbf{orders}$$
2. **Current Code Vulnerability:** Under the *existing, un-refactored* code, if Path B (replacement order) were implemented following the approved top-down hierarchy while `acceptStaffOrderAtomic` retains its current bottom-up sequence, a circular wait deadlock (`SQLSTATE 40P01`) is mathematically possible:
   - **Path B** acquires `table_sessions` (or `bills`) and attempts to lock `orders`.
   - **Concurrent `acceptStaffOrderAtomic`** holds `orders` and attempts to lock `table_sessions` (or `bills`).
   - This represents an active lock inversion deadlock hazard.
3. **Mandatory Refactoring Requirement:**  
   Before any service code for Path B is enabled in production (Phase 2E.4), `acceptStaffOrderAtomic` **must be refactored** to follow the approved 7-step sequence in Discovery §15.4.2 (Read order snapshot without lock $\rightarrow$ Lock `service_contexts` $\rightarrow$ Lock `table_sessions` $\rightarrow$ Lock `bills` $\rightarrow$ Lock target `orders` with status re-validation).

---

## 3. Part B: Path B Replacement Flow Specification Audit

A comprehensive audit of the canonical business decisions and Phase 2E discovery documents was conducted to verify the seven required operational dimensions of Path B (`OrderReplacement`):

| # | Specification Dimension | Current Specification Status | Detail & Canonical Evidence |
|:---:|---|:---:|---|
| **1** | **Exact-Snapshot Semantics** | ✅ **Complete** | Explicitly specified in Discovery §15.1.2 (Boundary B, line 821) and System Architect Review §2.4.3: replacement order must fulfill the exact item snapshots the customer paid for. |
| **2** | **Original Line & Price Snapshot Preservation** | 🟡 **Partially Specified (Omission Identified)** | **Specification:** Discovery §14.2 & §15.1.2 mandate copying lines into `order_lines` using exact item names and prices.<br>**Identified Omission:** In the Phase 2E.1 baseline schema, `external_money_receipts` carries no `original_order_id` column. In pay-first flows, the customer's original order entered `Expired` status. Path B service endpoints (Phase 2E.4) must accept an `original_order_id` in the API request payload to clone the expired order lines. |
| **3** | **Correct Bill & Session Linkage** | ✅ **Complete** | Explicitly specified in Discovery §15.1.2 (line 826) and Review §2.4.3: binds to the active open table session and bill for dine-in (`uses_table_session = true`), or generates a new per-order bill for takeaway (`uses_table_session = false`). |
| **4** | **Matching Payment Record Creation** | ✅ **Complete** | Explicitly specified in Discovery §15.1.2 (line 827): Insert into `payments` linked to the bill with `amount_paise = receipt.amount_paise`, `payment_method = receipt.payment_method`, `reference_id = receipt.reference_id`, `recorded_by_staff_id = $staffId`, `verified_by_staff_id = $staffId`. The `payments` table is strictly append-only; it contains **no mutable `is_voided` column** and **no stored `payment_status` column**. Payment void state is derived exclusively from the separate, append-only `payment_void_events` ledger. Actor attribution distinguishes recording (`recorded_by_staff_id`) from verification (`verified_by_staff_id`). |
| **5** | **Bill Total & Payment Ledger Consistency** | ✅ **Complete** | Explicitly specified: Bill payment status is **strictly derived**, never stored. Per Decision Register v0.7 §5.5, Blueprint §11, and AGENTS.md §4, bill status is computed dynamically from $T$ and $N$. The replacement order adds $T$ (payable liability) while the matching payment row adds $N$ (net valid money), guaranteeing $N = T$ and net due is ₹0.00 (derived bill status `Paid`). $N$ is defined as valid non-voided payments minus completed refunds; voided payments are excluded via `payment_void_events`, and double-counting is prevented by Option 4A mutual exclusivity. Zero database columns exist for `payment_status` on `bills`. |
| **6** | **Resolution Event Creation** | ✅ **Complete** | Explicitly specified: Atomically creates an immutable event in `external_receipt_resolution_events` (`resolution_kind = 'OrderReplacement'`, `refund_record_id = NULL`, `replacement_order_id = new_order.id`, `idempotency_key = $idempotencyKey`). |
| **7** | **Transactional Atomicity & Idempotent Recovery** | ✅ **Complete** | Explicitly specified in Discovery §15.1.2 and Review §2.4.3/§2.4.5: Single ACID transaction, full rollback on any failure, idempotency replay under initial receipt row lock. |

### 3.1 Summary of Identified Path B Omission for Phase 2E.4 Service Design:
- **Original Order Linkage Parameter:** While the business rule to clone the exact original items is universally agreed, the mechanism to identify the expired order must be formalized in the Phase 2E.4 OpenAPI specification (`docs/openapi/staff-v1.yaml`). Specifically, `POST /staff/external-receipts/{id}/resolve-replacement` must require `original_order_id: UUID` in its request body. This is purely a service-layer API contract detail and does not affect the Phase 2E.1 database schema.

### 3.2 Architectural Clarification: Payment Verification vs. Derived Bill Payment Status

To resolve any potential ambiguity surrounding payment terminology and eliminate any misconception that Path B sets or requires a stored column `payment_status = 'verified'` or a mutable `is_voided` attribute on `payments`, this audit details the canonical financial architecture across three core dimensions:

#### 1. Derived Bill Payment Status & Reconciled Net Payment Formula ($N$)
- **Canonical Invariant (Blueprint §11, DR v0.7 §5.5, AGENTS.md §4):** Storing `payment_status` on the `bills` table is **strictly forbidden**. Bill payment status is computed dynamically in-memory from adjusted total liability ($T$) and net valid money ($N$):
  $$\text{Derived Status} = \begin{cases}
  \mathbf{ZeroDue} & \text{if } T = 0 \text{ and } N = 0 \\
  \mathbf{Unpaid} & \text{if } T > 0 \text{ and } N = 0 \\
  \mathbf{PartiallyPaid} & \text{if } 0 < N < T \\
  \mathbf{Paid} & \text{if } N = T \text{ and } T > 0 \\
  \mathbf{CreditDue} & \text{if } N > T
  \end{cases}$$
- **Canonical Net Payment Formula ($N$):** Net valid money is defined as:
  $$N = \text{Valid non-voided payments} - \text{Completed refunds}$$
  $$\mathbf{N = \left( \sum_{p \in \mathcal{P}_{\text{valid}}} p.\text{amount\_paise} \right) - \left( \sum_{r \in \mathcal{R}_{\text{bill}}} r.\text{amount\_paise} \right)}$$
- **Payment Eligibility via `payment_void_events`:**
  - A payment $p \in \text{payments}$ is valid and eligible for inclusion in the payable calculation if and only if **no** corresponding event exists in `payment_void_events` for `(tenant_id, outlet_id, payment_id)`:
    $$\mathcal{P}_{\text{valid}} = \{ p \in \text{payments} \mid p.\text{bill\_id} = \text{bill.id} \land \neg \exists v \in \text{payment\_void\_events}\ (v.\text{tenant\_id} = p.\text{tenant\_id} \land v.\text{outlet\_id} = p.\text{outlet\_id} \land v.\text{payment\_id} = p.\text{id}) \}$$
  - Voided payments are excluded at the source of the calculation (their gross amount is omitted from the valid payment sum).
- **Prevention of Double-Counting (Option 4A Invariant):**
  - Under the approved **Option 4A Strict Void-After-Refund Invariant**:
    1. A payment with an associated completed refund (`refund_records.payment_id = p.id`) **cannot be voided**. Any attempt to void a refunded payment is strictly rejected.
    2. A voided payment (a payment with an existing `payment_void_event`) **cannot receive a refund**. Any attempt to disburse a refund against a voided payment is strictly rejected.
  - Consequently, the set of voided payments and the set of refunded payments are mutually exclusive ($\mathcal{V} \cap \{ p \mid \exists r \text{ linked to } p \} = \emptyset$).
  - A payment is therefore strictly categorized into one of three states:
    1. *Active & un-refunded:* Included in gross payments; ₹0 refunds deducted.
    2. *Active & refunded (partially or fully):* Included in gross payments; actual completed refund amount(s) deducted from $N$.
    3. *Voided:* Excluded from gross payments; zero refund records exist; contributes ₹0 to $N$.
  - This guarantees that an amount can **never be deducted twice** (neither double-counted as a void and a refund, nor credited if voided).
- **Path B Application:** When an external receipt is resolved via Path B, the replacement order increments bill liability $T$ by the order amount, and the matching payment record increments net valid money $N$ by the receipt amount. Because $N = T$, the bill dynamically evaluates to `Paid`. Zero database columns exist for `payment_status` on `bills`.

#### 2. Removal of Mutable `is_voided` & Ledger Immutability
- **Append-Only Financial Ledger Pattern:** The approved architecture specifies that `payments` is an append-only ledger (`GRANT SELECT, INSERT ON "payments" TO asso_app_user`). In-place mutation of payment records via an `UPDATE` statement or a mutable `is_voided = true` column is explicitly prohibited.
- **Authoritative Void Ledger:** Voids are recorded exclusively as immutable, append-only events in the dedicated `payment_void_events` table (`UNIQUE (tenant_id, outlet_id, payment_id)`).
- **Original Payment Record Immutability:** The original payment record inserted under Path B contains **no mutable `is_voided` attribute**. Whether a payment has been voided is derived exclusively from the presence or absence of a corresponding record in `payment_void_events` (`LEFT JOIN payment_void_events v ... WHERE v.id IS NULL`). The separate void ledger remains the sole authoritative historical record of void actions.

#### 3. Verification Attribution & Dual-Custody Governance Boundary
- **Conceptual & Structural Distinction of Roles:**
  - `recorded_by_staff_id UUID NOT NULL`: Attributes the staff member who actively enters/records the tender transaction into the system ledger.
  - `verified_by_staff_id UUID NULL`: Attributes the staff member who performs merchant-side physical verification of external funds receipt (e.g. inspecting physical cash, validating an EDC terminal charge slip, or confirming a bank UPI soundbox notification under `PAY-003`).
- **Path B Attribution:** Under Path B (`OrderReplacement`), the resolving cashier/staff member executing the replacement order supplies the actor context for the operation (`recorded_by_staff_id = $staffId`, `verified_by_staff_id = $staffId`).
- **Dual-Custody Governance Boundary:** Populating both `recorded_by_staff_id` and `verified_by_staff_id` with the resolving staff member's identifier in single-operator intake workflows **does NOT constitute approval or formal adoption of a single-custody policy**. Dual-custody requirements (e.g. mandatory segregation of duties requiring separate, distinct identities for recorder vs. verifying supervisor) remain an **open product and operational decision** subject to future formal review. Retaining separate foreign key columns preserves full architectural capability to enforce dual-custody policies without schema modifications.

---

## 4. Part C: Review Outcome & Implementation Readiness

### 4.1 Retained Concurrency Test Scenarios (CTS-01 through CTS-05)
The audit confirms that the five mandatory concurrency test scenarios defined in `docs/architecture/phase-2e-system-architect-review.md` (§2.4.6) are fully retained and must be implemented against real PostgreSQL in Phase 2E.4:

1. **CTS-01 (Partial Refund Serialization):** Issue 5 concurrent partial refund requests of ₹200 against a ₹600 receipt. Exactly 3 must succeed (total ₹600); 2 must fail with `409 Conflict`.
2. **CTS-02 (Refund vs Replacement Race):** Concurrently fire a partial refund and a replacement order on an unallocated receipt. Exactly one path must win; the other must receive `409 Conflict`.
3. **CTS-03 (Path B vs Staff Acceptance Concurrency):** Concurrently fire a replacement order (Path B) and a staff order acceptance (`acceptStaffOrderAtomic`) on the same table session. Both must complete without deadlocks (`SQLSTATE 40P01`).
4. **CTS-04 (Path B vs Bill Settlement Concurrency):** Concurrently fire Path B and `settleBillAtomic` on the same table session. Both must serialize cleanly without deadlocks.
5. **CTS-05 (Idempotent Retry Replay):** Simulate client disconnect immediately following commit; re-issue request with same idempotency key; verify zero duplicate records in `refund_records`, `orders`, or `external_receipt_resolution_events`.

### 4.1.1 Reconciliation of CTS-04 & Separation of Proposed Supplementary Coverage

During review, a query was raised regarding whether CTS-04 was intended to test a "bill settlement race against concurrent refund receipt invalidation."

- **Reconciliation Finding (Accidental Substitution in Review Notes):**  
  A cross-comparison with the canonical authoritative review document ([`docs/architecture/phase-2e-system-architect-review.md §2.4.6`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-system-architect-review.md#L243)) confirms that canonical **CTS-04** is, and has always been:  
  $$\mathbf{CTS\text{-}04\ (Path\ B\ vs\ Bill\ Settlement\ Concurrency)}$$  
  *Scenario:* Concurrently fire Path B replacement order and `settleBillAtomic` on the same table session. Both acquire operational locks top-down (`service_contexts → table_sessions → bills → orders`) and must serialize cleanly without deadlocks (`SQLSTATE 40P01`).  
  
  The phrasing describing CTS-04 as a "bill settlement race against concurrent refund receipt invalidation" was an accidental narrative substitution in review discussions. In canonical architecture:
  - A receipt refund (Path A) acquires a row lock on `external_money_receipts` only and touches zero table session or bill resources.
  - Bill settlement (`settleBillAtomic`) acquires operational locks on `service_contexts → table_sessions → bills → orders` and touches zero `external_money_receipts` rows.
  - Thus, Path A and bill settlement operate on disjoint lock sets, presenting zero structural lock hierarchy deadlock hazard.

- **Proposed Supplementary Test (CTS-06):**  
  To retain the valuable additional coverage suggested during review without modifying or substituting canonical CTS-04, an additional concurrency test scenario is formally designated:
  - **CTS-06 (Proposed Supplementary Coverage — Disjoint Path A Receipt Refund vs. Bill Settlement):** Concurrently execute a Path A partial refund against an external money receipt and a `settleBillAtomic` transaction on an active table session. Verifies that transactions operating on disjoint lock domains commit independently without blocking, row-level contention, or cross-transaction interference.

---

### 4.2 Implementation Gating Impact Determination

| Issue / Finding | Target Phase | Blocks Phase 2E.1 Migration Authoring? | Blocks Phase 2E.4 Service Implementation? | Rationale |
|---|:---:|:---:|:---:|---|
| **`acceptStaffOrderAtomic` Lock Inversion in Code** | Phase 2E.4 | ❌ **NO** | ✅ **YES** | Phase 2E.1 is strictly the creation of Core Ledger Schemas & DDL (migration `0014`). Table DDL defines schema columns, primary/foreign keys, and constraints; it does not execute transaction lock sequences. `acceptStaffOrderAtomic` refactoring must occur when billing/session integration is implemented in service code. |
| **Path B `original_order_id` Payload Linkage** | Phase 2E.4 | ❌ **NO** | ✅ **YES** | This is an API request parameter in `docs/openapi/staff-v1.yaml` for Phase 2E.4; it requires no schema columns on `external_money_receipts`. |
| **Q-023 Reference Registry Deferral** | Phase 2E.2 | ❌ **NO** | ❌ **NO** | Formally assigned to Phase 2E.2 by System Architect; keeps Phase 2E.1 bounded to the 6 core ledger tables. |
| **Product Owner Written Directive (Item 1)** | Phase 2E.1 | ✅ **YES** | — | Mandatory governance gate for starting migration authoring. |
| **Security Lead Sign-Off (Item 7)** | Phase 2E.1 | 🟢 **CONDITIONALLY APPROVED** *(Overall Gate Pending Item 1)* | — | Formal technical security review completed and formal endorsement recorded ([`phase-2e-security-endorsement-checklist.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-security-endorsement-checklist.md) Section 8; [`phase-2e-security-review.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-security-review.md)); migration 0014 authoring remains gated on Item 1. |

---

## 5. Final Audit Conclusion

1. **Honest Architectural Assessment:** The existing codebase in `services/api/src/domain/staff-order-service.ts` does **not** yet reflect the approved top-down lock hierarchy. The refactoring from `orders → table_sessions → bills` to `service_contexts → table_sessions → bills → orders` remains an outstanding engineering task.
2. **Safety of Commencing Phase 2E.1:** Because Phase 2E.1 is strictly restricted to DDL schema migration authoring (`0014_core_financial_ledgers.sql`) and contains zero application transaction execution logic, the pending refactoring of `acceptStaffOrderAtomic` **does not block Phase 2E.1 migration authoring**.
3. **Actionable Gate Condition for Phase 2E.4:** Prior to authoring the service implementation of Path B in Phase 2E.4, engineering must first refactor `acceptStaffOrderAtomic` according to Discovery §15.4.2 and verify non-deadlocking concurrency via CTS-03.
4. **Current Status of Phase 2E.1 Gate:** Remains **PENDING FORMAL AUTHORIZATION**, awaiting Product Owner Written Directive (Item 1). Formal Security Lead endorsement (Item 7) has been completed and recorded.

---

## 6. Document Revision & Governance History

| Version | Date | Author / Role | Summary of Changes |
|:---:|:---:|---|---|
| **1.0.0** | 04 Nov 2026 | Antigravity AI Architecture & Quality Audit | Initial final readiness audit of existing Fastify lock hierarchy and Path B replacement flow specification. |
| **1.1.0** | 04 Nov 2026 | Antigravity AI Architecture & Quality Audit | Minor consistency corrections: (1) Clarified payment verification versus derived bill payment status in Section 3, eliminating misconception of stored `payment_status = 'verified'` column; (2) Reconciled CTS-04 in Section 4.1 to preserve canonical Path B vs `settleBillAtomic` test, resolved review discussion substitution, and added proposed supplementary scenario CTS-06. Preserved all empirical findings and gating determinations. |
| **1.2.0** | 05 Nov 2026 | Antigravity AI Architecture & Quality Audit | Financial ledger terminology clarification: (1) Removed ambiguous mutable `is_voided` attribute from Path B payment insert specification; reaffirmed append-only `payments` ledger and derived void eligibility via `payment_void_events`; (2) Reconciled canonical net payment formula ($N = \text{Valid non-voided payments} - \text{Completed refunds}$) with Option 4A mutual exclusivity preventing double-counting; (3) Maintained conceptual and structural distinction between `recorded_by_staff_id` and `verified_by_staff_id`, clarifying that single-operator intake does not imply approval of a dual-custody policy. |

