# ASSO QR Order — Formal Phase 2E System Architect Review

**Document ID:** `ARCH-REV-2E-20261104`  
**Review Type:** Formal Architecture Review Gate (Phase 2E Billing & Payment Architecture)  
**Lead Reviewer:** System Architect (Antigravity AI Architecture Lead)  
**Review Date:** 04 November 2026  
**Status:** **CONDITIONALLY APPROVED** (Architecture Review Passed; Migration 0014 Gated on PO Written Authorization & Security Lead Sign-off)

---

## 1. Executive Summary & Review Outcome

The System Architect has conducted a comprehensive technical review of the proposed Phase 2E billing and payment financial ledger architecture across the canonical documentation:
- `docs/architecture/phase-2e-approval-packet.md`
- `docs/architecture/phase-2e-authorization-gate.md`
- `docs/architecture/phase-2e-billing-payment-discovery.md`
- `docs/architecture/database-foundation-status-report.md`

### 1.1 Review Outcome: **CONDITIONALLY APPROVED**

| Review Category | Status | Architecture Finding |
|---|:---:|---|
| **A. External Receipt Resolution (Option 3B)** | **APPROVED** | **Alternative 1A (Multi-Event Allocation Ledger)** approved. Single-event constraint reconciled. Technical recommendation for **Policy A.1 (Strict Mutual Exclusivity)** submitted for PO confirmation. |
| **B. Payment Reference Registry (Q-023)** | **APPROVED** | Assigned to **Phase 2E.2**. Phase 2E.1 scope remains strictly bounded to the 6 core ledger tables; migration 0014 scope expansion avoided. |
| **C. Financial Ledger & Invariants** | **APPROVED** | Append-only ledger pattern, strict void-after-refund invariant (Option 4A), composite tenant isolation, top-down lock hierarchy, and tax-disabled boundary (Option 5A) verified sound. |
| **Overall Phase 2E.1 Gate** | **GATED** | Authoring migration `0014` remains strictly blocked pending **Product Owner written authorization (Item 1)** and **Security Lead sign-off (Item 7)**. |

---

## 2. Review Decision A: External Receipt Resolution (Option 3B)

### 2.1 Evaluation of Documented Alternatives

The Product Owner selected **Option 3B (Multiple Partial Refunds Supported)**. The System Architect evaluated three architectural designs to reconcile Option 3B with the resolution event ledger:

| Architecture Criterion | Alternative 1A: Multi-Event Allocation Ledger | Alternative 1B: Two-Tier Ledger | Alternative 1C: Sequenced Allocation Events |
|---|---|---|---|
| **Aggregate Refund Integrity** | **Excellent.** Enforced via row lock on `external_money_receipts` `FOR UPDATE` and transactional aggregate assertion: $\sum \text{refunds} \le \text{receipt.amount\_paise}$. | **Good.** Enforced at row lock, but terminal closure event only checks at completion. | **Good.** Enforced at row lock, with sequence number generation. |
| **Receipt-Level Locking** | **Yes.** Serializes all partial operations on root receipt row lock. | **Yes.** Serializes on root receipt row lock. | **Yes.** Serializes on root receipt row lock. |
| **Concurrent Refund Safety** | **Maximum.** Concurrent requests serialize; over-refunds fail with immediate 409 Conflict. | **Moderate.** Intermediate partial refunds lack event rows; potential status drift. | **Good.** Sequence increment under row lock prevents sequence gaps. |
| **Append-Only Auditability** | **Complete.** Every partial refund disbursement generates an immutable 1:1 event row with actor, timestamp, and target FK. | **Incomplete.** Intermediate partial disbursements lack event rows; only terminal closure is logged. | **Complete.** Every partial disbursement generates a sequenced event row. |
| **Foreign-Key Integrity** | **Bulletproof.** `UNIQUE (tenant_id, outlet_id, refund_record_id)` guarantees every refund record belongs to exactly one resolution event. | **Weak.** Event table links only to the terminal refund or replacement order. | **Bulletproof.** Dual FKs with unique constraints on target IDs. |
| **Atomic Transaction Recovery** | **Atomically Complete.** Rollback aborts both `refund_records` and `external_receipt_resolution_events` cleanly. | **Atomically Complete.** | **Atomically Complete.** |

### 2.2 Approved Technical Design: **Alternative 1A (Multi-Event Allocation Ledger)**

The System Architect formally approves **Alternative 1A**.

#### Exact DDL & Constraint Specification for Migration 0014:
1. **Drop single-receipt uniqueness:** Drop `UNIQUE (tenant_id, outlet_id, external_receipt_id)` from `external_receipt_resolution_events`.
2. **Enforce target 1:1 uniqueness:**
   ```sql
   CONSTRAINT uq_ext_res_refund UNIQUE (tenant_id, outlet_id, refund_record_id)
   CONSTRAINT uq_ext_res_replacement UNIQUE (tenant_id, outlet_id, replacement_order_id)
   ```
3. **Restrict replacement orders to at most one per receipt:**
   ```sql
   CREATE UNIQUE INDEX uq_ext_receipt_replacement_order 
   ON external_receipt_resolution_events (tenant_id, outlet_id, external_receipt_id) 
   WHERE (resolution_kind = 'OrderReplacement');
   ```
4. **Concrete dual foreign keys & check constraints:**
   ```sql
   FOREIGN KEY (tenant_id, outlet_id, external_receipt_id) REFERENCES external_money_receipts(tenant_id, outlet_id, id),
   FOREIGN KEY (tenant_id, outlet_id, refund_record_id) REFERENCES refund_records(tenant_id, outlet_id, id),
   FOREIGN KEY (tenant_id, outlet_id, replacement_order_id) REFERENCES orders(tenant_id, outlet_id, id),
   CONSTRAINT chk_resolution_target_populated CHECK (
     (refund_record_id IS NOT NULL AND replacement_order_id IS NULL) OR 
     (refund_record_id IS NULL AND replacement_order_id IS NOT NULL)
   ),
   CONSTRAINT chk_resolution_kind_match CHECK (
     (resolution_kind = 'Refunded' AND refund_record_id IS NOT NULL AND replacement_order_id IS NULL) OR 
     (resolution_kind = 'OrderReplacement' AND replacement_order_id IS NOT NULL AND refund_record_id IS NULL)
   )
   ```

### 2.3 Evaluation & Product Owner Selection: Policy A.1 (Interaction with OrderReplacement)

The System Architect evaluated how partial refunds interact with `OrderReplacement`:
- **Policy Option A.1 (Strict Mutual Exclusivity):** An external receipt can be resolved via partial refunds OR an order replacement, but **never both**. Once a partial refund is recorded, `OrderReplacement` is permanently blocked; once an `OrderReplacement` is created, refunds are permanently blocked.
- **Policy Option A.2 (Remaining Balance Replacement):** An order replacement may be created against an external receipt that has prior partial refunds, consuming up to the remaining unrefunded receipt balance ($\text{amount\_paise} - \sum \text{refunds}$).

#### Product Owner Decision:
- **Selected Policy:** **Policy A.1 — Strict Mutual Exclusivity**
- **Status:** **Product Owner Selected (Evidence Pending)**
- **Path A — Partial Refunds:**
  - Multiple partial refunds are permitted against one external receipt.
  - Aggregate refunds must never exceed the original receipt amount ($\sum \text{refunds} \le \text{receipt.amount\_paise}$).
  - Once the first refund is successfully issued, the receipt is permanently in the refund-resolution path.
  - No replacement order may subsequently be created against that receipt.
- **Path B — Replacement Order:**
  - An unresolved external receipt may fund one exact-snapshot replacement order.
  - Once the replacement order is successfully created and committed, no refunds may subsequently be issued against that receipt.
  - No second replacement order may be created against the same receipt.
- **Mutual Exclusivity Invariant:**
  - A receipt must never combine:
    - One or more partial refund disbursements; and
    - A replacement order.
  - The receipt must follow exactly one resolution path.

#### Mandatory Transactional & Concurrency Requirements:
1. The external receipt must be locked before evaluating its resolution state (`SELECT ... FROM external_money_receipts FOR UPDATE`).
2. The transaction must verify that the receipt has not entered the incompatible resolution path.
3. Refund creation and replacement-order creation must perform their checks and mutations transactionally.
4. Concurrent refund and replacement requests must not allow both paths to succeed.
5. All successful mutations and their corresponding resolution events must commit atomically.
6. Failed transactions must leave no partial financial mutation or resolution event (atomic rollback).
7. Preserve Alternative 1A — Multi-Event Allocation Ledger.
8. Preserve Option 3B aggregate refund validation.
9. Preserve the strict void-after-refund invariant (Option 4A).

#### Resolution Status:
- **Product Owner Selection:** Policy A.1 (Strict Mutual Exclusivity) is formally recorded.
- **Supplemental Architectural Review:** Completed below in Section 2.4.

---

### 2.4 Supplemental Architectural Determination: External Receipt Lock Hierarchy Integration

The System Architect conducted a formal supplemental review to determine the exact integration of `external_money_receipts` row locking into the existing global lock hierarchy.

#### 2.4.1 Canonical Global Lock Hierarchy
The unified global database lock hierarchy is formally established as:

$$\mathbf{external\_money\_receipts} \longrightarrow \mathbf{service\_contexts} \longrightarrow \mathbf{table\_sessions} \longrightarrow \mathbf{bills} \longrightarrow \mathbf{orders\ (sorted\ by\ UUID\ ASC)}$$

**Core Invariant:**  
`external_money_receipts` is an unallocated payment intake ledger at the outlet level. It represents an external financial intake root. Any transaction that consumes or resolves external funds and subsequently attaches to or creates operational dining structures MUST acquire the external receipt lock **prior to** acquiring any operational session locks (`service_contexts`, `table_sessions`, `bills`, `orders`). No transaction in the entire system may acquire an operational lock and subsequently request a lock on `external_money_receipts`.

#### 2.4.2 Prescribed Step-by-Step Lock Acquisition for Path A (Partial Refunds)
Path A transactions disburse funds back to the customer. They touch no dining sessions, tables, bills, or kitchen tickets:

1. `BEGIN` transaction.
2. Acquire exclusive row lock on target receipt:
   ```sql
   SELECT id, amount_paise 
   FROM external_money_receipts 
   WHERE tenant_id = $tenantId AND outlet_id = $outletId AND id = $receiptId 
   FOR UPDATE;
   ```
3. Evaluate idempotency under lock:
   ```sql
   SELECT id, refund_record_id 
   FROM external_receipt_resolution_events 
   WHERE tenant_id = $tenantId AND outlet_id = $outletId AND idempotency_key = $idempotencyKey;
   ```
   If match exists, return cached refund response (idempotent replay).
4. Verify Policy A.1 path incompatibility:
   ```sql
   SELECT 1 
   FROM external_receipt_resolution_events 
   WHERE tenant_id = $tenantId AND outlet_id = $outletId 
     AND external_receipt_id = $receiptId 
     AND resolution_kind = 'OrderReplacement';
   ```
   If found, abort transaction (`409 Conflict: receipt_already_resolved_by_replacement_order`).
5. Validate aggregate refund limit (Option 3B):
   ```sql
   SELECT COALESCE(SUM(amount_paise), 0) AS total_refunded 
   FROM refund_records 
   WHERE tenant_id = $tenantId AND outlet_id = $outletId AND external_receipt_id = $receiptId;
   ```
   Assert `total_refunded + requested_refund_paise <= receipt.amount_paise`. If exceeded, abort transaction (`409 Conflict: refund_exceeds_receipt_balance`).
6. Insert into `refund_records` (`external_receipt_id = $receiptId, bill_id = NULL, amount_paise = requested_refund_paise, idempotency_key = $idempotencyKey`).
7. Insert into `external_receipt_resolution_events` (`external_receipt_id = $receiptId, resolution_kind = 'Refunded', refund_record_id = new_refund.id, replacement_order_id = NULL, idempotency_key = $idempotencyKey`).
8. `COMMIT` transaction.
- **Operational Locks Acquired:** Exactly zero (`service_contexts`, `table_sessions`, `bills`, and `orders` remain completely unlocked).

#### 2.4.3 Prescribed Step-by-Step Lock Acquisition for Path B (Replacement Orders)
Path B resolves unallocated funds by funding an exact-snapshot meal order in a specific dining or takeaway context:

1. Validate payload and cart items (read-only snapshot, zero locks).
2. `BEGIN` transaction.
3. Acquire exclusive row lock on the target receipt FIRST:
   ```sql
   SELECT id, amount_paise 
   FROM external_money_receipts 
   WHERE tenant_id = $tenantId AND outlet_id = $outletId AND id = $receiptId 
   FOR UPDATE;
   ```
4. Evaluate idempotency under lock:
   ```sql
   SELECT id, replacement_order_id 
   FROM external_receipt_resolution_events 
   WHERE tenant_id = $tenantId AND outlet_id = $outletId AND idempotency_key = $idempotencyKey;
   ```
   If match exists, return cached replacement order (idempotent replay).
5. Verify Policy A.1 strict mutual exclusivity (receipt must be completely unresolved):
   ```sql
   SELECT resolution_kind 
   FROM external_receipt_resolution_events 
   WHERE tenant_id = $tenantId AND outlet_id = $outletId AND external_receipt_id = $receiptId;
   ```
   - If ANY `Refunded` event is returned: Abort transaction (`409 Conflict: receipt_already_in_refund_path`).
   - If ANY `OrderReplacement` event is returned: Abort transaction (`409 Conflict: receipt_already_resolved_by_replacement_order`).
6. Acquire parent operational lock on target `service_contexts`:
   ```sql
   SELECT id, uses_table_session 
   FROM service_contexts 
   WHERE tenant_id = $tenantId AND outlet_id = $outletId AND id = $contextId 
   FOR UPDATE;
   ```
7. Acquire child operational locks based on service context type:
   - **If `uses_table_session = true` (Dine-in):**
     - Acquire lock on active session: `SELECT id FROM table_sessions WHERE service_context_id = $contextId AND status = 'Open' FOR UPDATE;` (or create if none).
     - Acquire lock on active accumulating bill: `SELECT id FROM bills WHERE table_session_id = $sessionId AND is_closed = false FOR UPDATE;` (or create if none).
   - **If `uses_table_session = false` (Takeaway / Counter):**
     - Allocate/lock per-order bill under context lock.
8. Validate item availability and price snapshot integrity against catalog.
9. Allocate daily order sequential number (#001) under lock from `outlet_order_counters`.
10. Insert replacement order into `orders` (`status = 'Released'`, `daily_order_number = #N`, `funded_by_external_receipt_id = $receiptId`).
11. Insert into `external_receipt_resolution_events` (`external_receipt_id = $receiptId, resolution_kind = 'OrderReplacement', refund_record_id = NULL, replacement_order_id = new_order.id, idempotency_key = $idempotencyKey`).
12. `COMMIT` transaction.
- **Lock Acquisition Sequence:** Strictly follows $\mathbf{external\_money\_receipts} \longrightarrow \mathbf{service\_contexts} \longrightarrow \mathbf{table\_sessions} \longrightarrow \mathbf{bills} \longrightarrow \mathbf{orders}$.

#### 2.4.4 Serialization of Concurrent Requests & Deadlock-Risk Analysis
1. **Concurrent Path A vs Path A:** Serialize on the single receipt row lock. Successive partial refunds evaluate the updated cumulative sum under lock; total cannot exceed `receipt.amount_paise`. Deadlock risk: **Zero**.
2. **Concurrent Path A vs Path B on the Same Receipt:**
   - Both request `FOR UPDATE` on `external_money_receipts`.
   - Whichever transaction acquires the lock first checks its preconditions and commits its resolution event.
   - The second transaction unblocks, re-evaluates `external_receipt_resolution_events` under lock, discovers the incompatible event, and immediately aborts with `409 Conflict` without requesting any operational locks.
   - Deadlock risk: **Zero**.
3. **Concurrent Path B vs `acceptStaffOrderAtomic` / `settleBillAtomic` on the Same Table:**
   - Both transactions acquire operational locks in the identical order: `service_contexts → table_sessions → bills → orders`.
   - `acceptStaffOrderAtomic` and `settleBillAtomic` never touch or lock `external_money_receipts`.
   - If Path B holds the receipt and attempts to lock `service_contexts` while `acceptStaffOrderAtomic` holds `service_contexts`, Path B waits on `service_contexts`. `acceptStaffOrderAtomic` proceeds to completion without ever waiting on `external_money_receipts`.
   - Deadlock risk: **Zero (Mathematically impossible due to unidirectional lock rank ordering)**.
4. **Concurrent Path B vs `cancelStaffOrderOperation` (Phase 2D.1):**
   - Order cancellation locks target rows in `orders` only (sorted by UUID ASC) with zero parent locks.
   - Path B inserts a newly created order row. There is no resource contention on existing order rows. Deadlock risk: **Zero**.

#### 2.4.5 Ambiguous Commit Recovery & Transaction Retries
- Both Path A and Path B require a client-supplied UUID v4 `idempotency_key`.
- In the event of a dropped client TCP connection during `COMMIT`, the client re-issues the identical request.
- Under the initial receipt row lock, Step A.3 / Step B.4 checks for an existing resolution event with the same idempotency key and returns the previous successful result, executing zero additional financial mutations.
- If a transient PostgreSQL lock contention occurs (`SQLSTATE 55P03 lock_not_available` or `40001 serialization_failure`), client adapters execute exponential backoff retries.

#### 2.4.6 Mandatory Concurrency Test Scenarios for Implementation (Phase 2E.4)
The following automated tests against a real PostgreSQL database are mandated for Phase 2E.4:
- **CTS-01 (Partial Refund Serialization):** Issue 5 concurrent partial refund requests of ₹200 against a ₹600 receipt. Exactly 3 must succeed (total ₹600); 2 must fail with `409 Conflict`.
- **CTS-02 (Refund vs Replacement Race):** Concurrently fire a partial refund and a replacement order on an unallocated receipt. Exactly one path must win; the other must receive `409 Conflict`.
- **CTS-03 (Path B vs Staff Acceptance Concurrency):** Concurrently fire a replacement order (Path B) and a staff order acceptance (`acceptStaffOrderAtomic`) on the same table session. Both must complete without deadlocks (`SQLSTATE 40P01`).
- **CTS-04 (Path B vs Bill Settlement Concurrency):** Concurrently fire Path B and `settleBillAtomic` on the same table session. Both must serialize cleanly without deadlocks.
- **CTS-05 (Idempotent Retry Replay):** Simulate client disconnect immediately following commit; re-issue request with same idempotency key; verify zero duplicate records in `refund_records`, `orders`, or `external_receipt_resolution_events`.

#### 2.4.7 Implementation Scope & Gating Determination
- **Impact on Phase 2E.1 Migrations:** **Zero.** Phase 2E.1 is strictly the creation of Core Ledger Schemas & DDL (migration `0014`). Database DDL specifies relational columns, composite keys, and constraints; it does not hardcode runtime row-lock sequences. This clarification does **NOT** block Phase 2E.1 migration authoring.
- **Target Implementation Phase:** This lock hierarchy specification is binding upon **Phase 2E.4 (Pay-First Ordering & External Receipts)**, when the Fastify API endpoints for external receipt intake and resolution are implemented.

---

## 3. Review Decision B: Payment Reference Registry (Q-023)

### 3.1 Phase Assignment: **Assigned to Phase 2E.2**
The System Architect reviewed whether `payment_reference_registry` belongs in Phase 2E.1 or Phase 2E.2:
- **Decision:** `payment_reference_registry` is formally assigned to **Phase 2E.2**.
- **Architectural Justification:**
  1. **Scope Boundary Enforcement:** Phase 2E.1 is strictly defined as the creation of the **six (6) core financial ledger tables** (`payments`, `payment_void_events`, `refund_records`, `bill_adjustments`, `external_money_receipts`, `external_receipt_resolution_events`).
  2. **Cohesion with Service Logic:** Payment intake, reference deduplication logic, and cashier void workflows are developed in Phase 2E.2. Authoring `payment_reference_registry` in Phase 2E.1 would introduce an unpopulated, unused table without the accompanying service layer.
  3. **Migration 0014 Stability:** Keeping migration `0014` restricted to the 6 core tables preserves clear test envelopes and prevents premature scope expansion.

### 3.2 Recommended Technical Architecture for Phase 2E.2
When implemented in Phase 2E.2, the registry schema must satisfy the following architectural requirements:
1. **Tenant & Outlet Isolation:**
   - Every registry entry must include `(tenant_id, outlet_id)`.
   - Composite foreign key to bills: `FOREIGN KEY (tenant_id, outlet_id, first_bill_id) REFERENCES bills(tenant_id, outlet_id, id)`.
   - RLS enabled: `tenant_id = current_setting('app.current_tenant_id')::uuid`.
2. **Uniqueness Key Composition:**
   - Primary uniqueness key: `UNIQUE (tenant_id, outlet_id, payment_method, normalized_reference)`.
   - `normalized_reference`: Uppercase, trimmed, whitespace-stripped reference string.
3. **Reference Lifecycle & Same-Bill Re-use Logic:**
   - Columns: `id`, `tenant_id`, `outlet_id`, `payment_method`, `normalized_reference`, `first_bill_id`, `current_payment_id`, `status` (`Active`, `VoidedReleased`), `created_at`, `updated_at`.
   - When a payment is submitted:
     - If reference does not exist: Insert row with `status = 'Active'`, `first_bill_id = $billId`.
     - If reference exists with `status = 'Active'`: Reject duplicate reference immediately (`409 Conflict`).
     - If reference exists with `status = 'VoidedReleased'`:
       - If `first_bill_id === $billId`: Allow re-use on the same bill (cashier typo correction); transition to `Active`.
       - If `first_bill_id !== $billId`: Reject cross-bill recycling immediately (`409 Conflict / reference_already_used_on_different_bill`).
4. **Retention Policy:**
   - Retain records permanently in V1. With small row sizes (<100 bytes), storage overhead is negligible (~1 MB/month for high-volume outlets). Retention/purging policies are deferred until legal compliance review (DEC-073 / B-06).

---

## 4. Review Decision C: Existing Financial Architecture Verification

The System Architect verified the structural integrity of the baseline financial design:

### 4.1 Append-Only Ledger Pattern
- **Verification:** `payments`, `payment_void_events`, `refund_records`, `bill_adjustments`, `external_money_receipts`, and `external_receipt_resolution_events` are strictly append-only.
- **Privilege Enforcement:** The runtime application role (`asso_app_user`) has `SELECT, INSERT` privileges only. `UPDATE` and `DELETE` are completely revoked. Financial history cannot be rewritten or truncated at runtime.

### 4.2 Strict Void-After-Refund Invariant (Option 4A)
- **Verification:** The bidirectional financial invariant is architecturally sound:
  1. Payments with recorded refunds cannot be voided.
  2. Voided payments cannot receive refunds.
- **Mathematical Invariant:** Guarantees that net valid money $N$ cannot drop below zero ($N \ge 0$) due to voiding an already-refunded payment. Prevents unbacked cash disbursements.

### 4.3 Composite Foreign Keys & Multi-Tenant Boundaries
- **Verification:** All inter-table references utilize composite foreign keys:
  `FOREIGN KEY (tenant_id, outlet_id, <parent_id>) REFERENCES <parent_table>(tenant_id, outlet_id, id)`
- **Cross-Tenant Leakage Prevention:** Even if an application bug supplied an entity ID from Tenant B while authenticated under Tenant A, the database engine physically rejects the write due to tenant composite mismatch (`SQLSTATE 23503`).

### 4.4 Top-Down Lock Hierarchy
- **Verification:** The unified canonical lock sequence:
  $$\mathbf{external\_money\_receipts} \longrightarrow \mathbf{service\_contexts} \longrightarrow \mathbf{table\_sessions} \longrightarrow \mathbf{bills} \longrightarrow \mathbf{orders\ (sorted\ by\ UUID\ ASC)}$$
  mathematically guarantees that concurrent write transactions acquire locks in identical order, eliminating circular wait deadlock conditions (`SQLSTATE 40P01`).
- **External Receipt Resolution Independence:** Path A (refunds) acquires locks exclusively on `external_money_receipts` (rank 0) and zero operational locks. Path B (replacement order) acquires `external_money_receipts` FIRST, then acquires operational session resources strictly top-down.
- **Operational Independence:** Order acceptance (`acceptStaffOrderAtomic`) and settlement (`settleBillAtomic`) acquire operational locks in ranks 1 to 4 and never request locks on `external_money_receipts`.
- **Cancellation Independence:** Order cancellation in Phase 2D.1 acquires row locks exclusively on `orders` (rank 4) and zero parent locks, proving it cannot deadlock with acceptance, settlement, or replacement workflows.

### 4.5 Idempotent Recovery
- **Verification:** Every financial mutation accepts an `idempotency_key` (UUID v4) and evaluates it under row lock. Ambiguous network disconnects are safely resolved upon client retry without duplicate financial side effects.

### 4.6 Tax-Disabled Development Boundary (Option 5A)
- **Verification:** Development proceeds with base prices in integer paise and `tax_paise = 0`. Zero statutory tax tables or invoice numbering sequences are introduced in Phase 2E. Statutory compliance blockers (B-01, DEC-028-TAX, KG-01, KG-04) remain strictly preserved pending CA confirmation.

---

## 5. Review Conditions & Actionable Next Steps

To transition Phase 2E.1 from **Pending Authorization** to **Authorizing Migration 0014**:

1. **Security Lead Sign-Off (Item 7):** The Security Lead must conduct a formal review of the SQL grant scripts (revoking `UPDATE`/`DELETE` from `asso_app_user`), RLS policies, and PII protection rules.
2. **Product Owner Written Authorization (Item 1):** The Product Owner must provide formal written authorization to author migration `0014`.
3. **Product Owner Policy Choice & Lock Hierarchy Integration:** **RESOLVED** — The Product Owner selected Policy A.1 (Strict Mutual Exclusivity; Evidence Pending). The System Architect completed the Supplemental Review in Section 2.4, formally establishing the unified lock hierarchy (`external_money_receipts → service_contexts → table_sessions → bills → orders`), confirming non-deadlocking proof, defining CTS-01 through CTS-05, and determining that this clarification does not block Phase 2E.1 migrations.
4. **Documentation Updates:** The approval packet and gate documents must be updated to record this formal Architecture sign-off.

---

## 6. Formal System Architect Sign-Off Statement

> **ARCHITECTURAL SIGN-OFF STATEMENT:**  
> I have conducted a thorough architectural review and supplemental lock hierarchy review of the Phase 2E billing and payment database specifications. The core financial ledger structure, Alternative 1A multi-event resolution model, unified top-down lock hierarchy ($\mathbf{external\_money\_receipts} \longrightarrow \mathbf{service\_contexts} \longrightarrow \mathbf{table\_sessions} \longrightarrow \mathbf{bills} \longrightarrow \mathbf{orders}$), composite tenant isolation, strict void-after-refund invariant (Option 4A), and tax-disabled boundary (Option 5A) are architecturally sound, robust against concurrency anomalies, and fully compliant with system guardrails.  
>  
> The Phase 2E database design is hereby **APPROVED FOR MIGRATION AUTHORING**, subject only to the outstanding non-architectural gates: formal written authorization from the Product Owner and sign-off from the Security Lead.

**System Architect Identity:** Antigravity AI Lead System Architect  
**Signature Role:** System Architect  
**Date Signed:** 04 November 2026  
**Evidence Reference:** `docs/architecture/phase-2e-system-architect-review.md`
