# Phase 2E: Product Owner & Architecture Authorization Gate

**Document Version:** 1.2.0  
**Date:** 06 November 2026  
**Status:** FORMALLY AUTHORIZED & UNLOCKED (All 7 Evidence Items Complete)  
**Authority:** Blueprint v0.2 §11; Decision Register v0.7 §5, §6, §7; PRD v1 Draft §8, §9  
**Governing Discovery:** [`docs/architecture/phase-2e-billing-payment-discovery.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-billing-payment-discovery.md) (v1.2.1)

---

## 1. Executive Summary & Purpose

Phase 2E discovery (comprising Phases 2E.0, 2E.0.1, 2E.0.2, and 2E.0.2.1) is complete. The architecture, mathematical invariants, database schemas, and concurrency hierarchies for the Billing & Payment Foundation have been specified without altering production code or database state.

This document establishes the **formal authorization gate for Phase 2E.1 (Financial Schema Migrations & Core DDL)**. It defines:
1. The proposed ledger architecture, dual foreign-key resolution target integrity, and runtime privileges.
2. The specific Product Owner decisions required before each phase slice.
3. The reconciliation of KG-01 (operational cashier void window vs. statutory post-invoice tax rules).
4. Outstanding Architecture, Security, and Finance/CA review requirements.
5. Hard technical safeguards required during implementation.
6. The exact 7-point sign-off evidence necessary before any schema migration may be authored.

---

## 2. Proposed Financial Ledger Architecture Summary

The Phase 2E financial engine is designed around four foundational architectural pillars:

### 2.1 Pure Append-Only Ledger Immutability
All financial state transitions are recorded as immutable, forward-only events. The runtime application role (`asso_app_user`) has `SELECT, INSERT` privileges only; `UPDATE` and `DELETE` privileges are completely revoked.
- **`payments` Table:** Raw tender capture (Cash, External Card EDC, Manually Verified UPI). Once inserted, a payment row is never updated or deleted.
- **`payment_void_events` Table:** Dedicated append-only ledger to record administrative error corrections. References `payment_id` with `UNIQUE (tenant_id, outlet_id, payment_id)` to ensure a payment is voided at most once.
- **`refund_records` Table:** Dedicated append-only ledger recording physical cash or UPI disbursements. References a `payment_id` (bill refund) or an `external_receipt_id` (unallocated receipt refund). Nullable `bill_id` allows orphan intake refunds while preserving tenant isolation.
- **`bill_adjustments` Table:** Dedicated ledger for pre-payment system round-off, discretionary discounts, and goodwill adjustments. Modifies $T$, never $N$.
- **`external_money_receipts` Table:** Append-only ledger recording unallocated or late customer funds.
- **`external_receipt_resolution_events` Table:** Dedicated append-only resolution ledger recording once-only resolution. Instead of an un-enforceable polymorphic column, it uses concrete, type-safe target foreign keys:
  - `refund_record_id UUID NULL`
  - `replacement_order_id UUID NULL`
  - Composite FK `(tenant_id, outlet_id, refund_record_id) REFERENCES refund_records(tenant_id, outlet_id, id)`
  - Composite FK `(tenant_id, outlet_id, replacement_order_id) REFERENCES orders(tenant_id, outlet_id, id)`
  - Check constraint enforcing exactly one populated target:  
    `CHECK ((refund_record_id IS NOT NULL AND replacement_order_id IS NULL) OR (refund_record_id IS NULL AND replacement_order_id IS NOT NULL))`
  - Check constraint matching `resolution_kind` to target column:  
    `CHECK ((resolution_kind = 'Refunded' AND refund_record_id IS NOT NULL AND replacement_order_id IS NULL) OR (resolution_kind = 'OrderReplacement' AND replacement_order_id IS NOT NULL AND refund_record_id IS NULL))`
  - *Design Consistency & Resolution Policy (Alternative 1A & Policy A.1):*
    - **Alternative 1A (Multi-Event Allocation Ledger)** formally approved by System Architect (`docs/architecture/phase-2e-system-architect-review.md`). Relaxes unique constraint on `(tenant_id, outlet_id, external_receipt_id)` in `external_receipt_resolution_events`; enforces target uniqueness via `UNIQUE (tenant_id, outlet_id, refund_record_id)` and `UNIQUE (tenant_id, outlet_id, replacement_order_id)`. Concurrency and aggregate ceiling ($\sum \text{refunds} \le \text{receipt.amount\_paise}$) are enforced via `SELECT ... FROM external_money_receipts FOR UPDATE` and transactional aggregate assertions.
    - **Product Owner Selection (Policy A.1 — Strict Mutual Exclusivity):** Selected in conversation (evidence pending). A receipt can follow Path A (multiple partial refunds up to receipt amount; permanently blocks replacement order once first refund issued) OR Path B (single exact-snapshot replacement order; permanently blocks all refunds once committed), but never both.
- **`payment_reference_registry` Table (Proposed Table 7 — Assigned to Phase 2E.2):** Dedicated registry table arising from Product Owner selection of Q-023 Option 3 (Scope-Bounded Reference Registry). System Architect formally assigned this table to **Phase 2E.2** (`docs/architecture/phase-2e-system-architect-review.md`), preserving Phase 2E.1 bounded to the six (6) core ledger tables. Exact uniqueness key composition, retention period, and lifecycle/purging rules remain open for technical architecture review in Phase 2E.2.

### 2.2 Derived Payment Status (DEC-042)
Zero database columns exist for `payment_status`. Payment status is computed dynamically in-memory from:
- **$T$ (Adjusted Payable Total):** $\sum \text{billable order lines} + \sum \text{approved adjustments} + \text{system round-off}$.
- **$N$ (Net Valid Money):** $\sum \text{non-voided payments} - \sum \text{refunds linked to bill payments}$.

$$\text{Derived Status} = \begin{cases}
\mathbf{ZeroDue} & \text{if } T = 0 \text{ and } N = 0 \\
\mathbf{Unpaid} & \text{if } T > 0 \text{ and } N = 0 \\
\mathbf{PartiallyPaid} & \text{if } 0 < N < T \\
\mathbf{Paid} & \text{if } N = T \text{ and } T > 0 \\
\mathbf{CreditDue} & \text{if } N > T
\end{cases}$$

### 2.3 Top-Down Lock Hierarchy
All transactional write paths acquire row locks strictly top-down to eliminate deadlock cycles (`SQLSTATE 40P01`). The unified canonical hierarchy is:
$$\mathbf{external\_money\_receipts} \longrightarrow \mathbf{service\_contexts} \longrightarrow \mathbf{table\_sessions} \longrightarrow \mathbf{bills} \longrightarrow \mathbf{orders\ (sorted\ by\ UUID\ ASC)}$$
- **Intake vs. Operational Separation:** `external_money_receipts` represents an unallocated intake root (rank 0).
- **Path A (Refunds):** Acquires a row lock on `external_money_receipts` only, completely bypassing operational session locks.
- **Path B (Replacement Orders):** Acquires `external_money_receipts` row lock FIRST, then acquires operational context/session locks strictly in top-down sequence.
- **Operational Independence:** Order acceptance (`acceptStaffOrderAtomic`) and settlement (`settleBillAtomic`) acquire operational locks in ranks 1 to 4 and never touch or lock `external_money_receipts`.
- **Cancellation Independence:** Phase 2D.1 order cancellation acquires a lock on `orders` only (rank 4) and zero parent locks, mathematically preventing circular waits with acceptance, settlement, or replacement order workflows.

---

## 3. Implementation Slice Breakdown & Product Owner Decision Gates

Implementation must proceed in strict vertical slices. Each slice is gated by specific Product Owner decisions:

| Slice | Scope & Deliverables | Required Product Owner Decisions | Prerequisite Status |
|---|---|---|---|
| **Phase 2E.1** | **Core Ledger Schemas & DDL**<br>• `payments`, `payment_void_events`<br>• `refund_records`, `bill_adjustments`<br>• `external_money_receipts`<br>• `external_receipt_resolution_events`<br>• Composite RLS & Least-Privilege Grants | 1. **External Receipt Refund Granularity & Resolution Policy:** **Option 3B (Multiple Partial Refunds) & Policy A.1 (Strict Mutual Exclusivity)** selected by Product Owner; aggregate validation, receipt locking, and mutual exclusivity implemented.<br>2. **Duplicate Reference Namespace (Q-023):** **Option 3 (Scope-Bounded Reference Registry)** selected by Product Owner; implemented in Phase 2E.2 (Migration 0015).<br>3. **Void-After-Refund Invariant:** **Option 4A (Strict Invariant)** selected by Product Owner; implemented in Migration 0014. | 🟢 **COMPLETED & LOCALLY VERIFIED (Migration 0014)** |
| **Phase 2E.2** | **Payment Intake, Formulas, & Voids**<br>• Multi-tender intake API<br>• In-memory $T$ and $N$ formula engine<br>• Scope-bounded reference registry (0015)<br>• Derived bill payment status | 1. **Payment Intake & Reference Registry (Q-023 Option 3):** Confirmed and implemented.<br>2. **Cashier Void Self-Authorization Window (Q-024):** Preserved open pending CA confirmation (KG-01).<br>3. **Monetary Action Thresholds (SP-18 / Q-024):** Preserved open. | 🟢 **COMPLETED & LOCALLY VERIFIED (Migration 0015)** |
| **Phase 2E.3** | **Bill Settlement, Adjustments, & Closure**<br>• Bill adjustment endpoints (round-off, discounts)<br>• Settlement validation ($N = T$, terminal orders in `Completed`, `Cancelled`, `Rejected`, `Expired`)<br>• Atomic table session closure & QR generation increment<br>• Walkout write-off recording ($T - N$) | 1. **CreditDue Resolution Policy:** **Option 2A (Strict Refund / Void only)** selected by Product Owner (06 Nov 2026); settlement requires exact balance $N = T$, blocked on $N > T$ with HTTP 409 `credit_due_unresolved`; excess resolved via refund/void; automatic tip/adjustment prohibited; Option 2B rejected.<br>2. **Unpaid Handover Policy (Q-026):** **Scope B (Preserve Normal Dine-In Handover While Keeping Payment-Gated Workflows Separate)** selected by Product Owner (06 Nov 2026). Normal dine-in orders do not require bill settlement before handover; accumulating bill remains open; settlement requires $N = T$; payment-gated workflows remain separate without automatic extension.<br>3. **System Round-Off Convention (DEC-059):** **Option A (Nearest Rupee, Half-Up)** selected by Product Owner (06 Nov 2026); integer paise arithmetic, pre-tender `SystemRoundOff` immutable adjustment; statutory tax rounding remains decoupled under B-01/Q-004.<br>4. **Discretionary Discount Threshold (Q-083):** **Option A (Absolute Paise Threshold)** selected by Product Owner (07 Nov 2026); evaluated against `approval_policies.threshold_amount_paise` in integer paise; Option B (percentage-based) rejected; fail-closed enforcement active when approval request missing; exact monetary threshold values, comparison operators, and cumulative semantics remain open. | 🟢 **COMPLETED & LOCALLY VERIFIED (PO Directive PO-DIR-2E.3-IMPLEMENTATION; 287 DB Tests, 111 API Tests)** |
| **Phase 2E.4** | **Pay-First Ordering & External Receipts**<br>• Pay-first QR order placement gate<br>• Payment hold timer and hold cap enforcement<br>• Late payment capture to `external_money_receipts`<br>• Resolution workflows (Atomic refund / Replacement) | 1. **Payment Hold Timing & Cap (Q-020):** Approve candidate 3-minute initial hold and 10-minute total cap.<br>2. **Partial Payment Hold Handling (Q-021 / KG-06):** Approve `needs_manager_resolution` workflow and auto-expiry suspension. | 🟡 Gated on Slice 2E.3 completion + PO choices |
| **Phase 2E.5** | **Reconciliation & Reporting**<br>• Daily POS summary report by tender<br>• Void & write-off audit reporting<br>• Unallocated receipt aging tracker | 1. **Business-Day Close Model (SP-17 Choice 17.1):** Select Option 17.1A (Strict Financial Close) vs. Option 17.1B (Audited Operational Close with Carry-Forward).<br>2. **Day Close Custody (SP-17 Choice 17.3):** Select Single Supervisor vs. Dual Custody.<br>3. **Exception Report Audience (Q-025):** Confirm distribution list. | 🟡 Gated on Slice 2E.4 completion + PO choices |

---

## 4. Reconciled KG-01 Classification

To resolve any ambiguity between operational void workflows and statutory tax rules, KG-01 is explicitly bifurcated into two strictly segregated scopes:

### 4.1 Scope A: Internal Payment Data-Entry Corrections (Operational — Phase 2E.2)
- **Context:** Operates strictly within the confirmed development boundary where tax calculation is disabled (`tax_paise = 0`) and zero statutory tax invoices are generated.
- **Workflow:** Allows a cashier to correct immediate typos (e.g., entered ₹1,000 cash instead of ₹100) on an active bill before end-of-day reconciliation.
- **Governing Questions:** Governed by **Q-024** (cashier self-void window duration vs. manager authorization) and **SP-18** (sensitive action framework).
- **Status:** Requires Product Owner operational choice prior to Phase 2E.2. It does NOT modify or unlock statutory tax rules.

### 4.2 Scope B: Statutory Post-Invoice Voids & Credit Notes (Legal/Tax — Blocked)
- **Context:** Applies to live production billing once statutory GST invoices, sequence numbers, and tax ledgers are introduced.
- **Statutory Constraint:** Under Indian GST legislation, once a statutory tax invoice is issued to a customer, it cannot simply be deleted or voided in-place. Correction typically mandates the issuance of a formal, sequentially numbered Credit Note with tax debit/credit reporting.
- **Governing Blocker:** Strictly governed by **KG-01** and **B-01**.
- **Status:** **PERMANENTLY BLOCKED** until formal Chartered Accountant (CA) counsel confirms the statutory tax document lifecycle. Neither the cashier void window nor any statutory void policy is approved.

---

## 5. Outstanding Architecture & Security Review Requirements

Before Phase 2E.1 migrations are applied, formal sign-offs must be executed:

### 5.1 Architecture Review Gates (Passed — 04 Nov 2026)
- [x] **Ledger Structure Verification:** Architect sign-off on the dedicated append-only ledger pattern (`payment_void_events` and `external_receipt_resolution_events`) eliminating all in-place `UPDATE` operations (Approved in `docs/architecture/phase-2e-system-architect-review.md`).
- [x] **Dual Target Foreign-Key Schema:** Architect sign-off on concrete columns `refund_record_id` and `replacement_order_id` with composite FKs and CHECK constraints (Approved in `docs/architecture/phase-2e-system-architect-review.md`).
- [x] **Option 3B Resolution Event Constraint Reconciliation:** Architect sign-off on Alternative 1A (Multi-Event Allocation Ledger); single-event unique constraint reconciled; Policy A.1 (Strict Mutual Exclusivity) recommended by Architect and selected by Product Owner (evidence pending) (Recorded in `docs/architecture/phase-2e-system-architect-review.md`).
- [x] **Payment Reference Registry Schema & Phase Assignment:** Architect review assigning `payment_reference_registry` to Phase 2E.2, keeping Phase 2E.1 bounded to the 6 core tables; schema and lifecycle requirements established (Approved in `docs/architecture/phase-2e-system-architect-review.md`).
- [x] **Lock Hierarchy Sign-off:** Architect approval of top-down locking in `acceptStaffOrderAtomic` and verification of non-blocking concurrency with `cancelStaffOrderOperation` (Approved in `docs/architecture/phase-2e-system-architect-review.md`).
- [x] **Orphan Source Linkage:** Architect approval of nullable `refund_records.bill_id` coupled with `chk_refund_records_source_integrity` (Approved in `docs/architecture/phase-2e-system-architect-review.md`).
- [x] **Idempotent Network Recovery:** Architect approval of idempotency replay semantics when client disconnects occur during financial commits (Approved in `docs/architecture/phase-2e-system-architect-review.md`).

### 5.2 Security Review Gates
- [ ] **Least-Privilege Enforcement:** Security Lead review of SQL migration revoking `UPDATE` and `DELETE` on all financial tables from `asso_app_user`.
- [ ] **Tenant RLS Isolation:** Security Lead review of row-level security policies ensuring composite tenant isolation (`tenant_id = current_setting('app.current_tenant_id')::uuid`).
- [ ] **Composite Key Boundary:** Verification that all foreign keys enforce tenant boundaries (`FOREIGN KEY (tenant_id, outlet_id, ...)`).
- [ ] **PII & Secret Protection:** Security review verifying that raw payment credentials, PANs, or personal identity data are never stored in database ledgers or role audit logs.

---

## 6. Finance / CA Blockers (Separated)

The following statutory and tax matters are strictly blocked until formal Chartered Accountant confirmation is recorded:

| Blocker ID | Canonical Topic | Current Status | Impact on Phase 2E | Development Boundary |
|---|---|---|---|---|
| **B-01** | Statutory GST, tax invoice types, sequence numbering | **Open — Blocked** | Blocks all statutory tax calculations, invoices, and credit notes. | **Strictly Preserved.** All development runs with `tax_paise = 0`. Zero tax document tables. |
| **DEC-028-TAX** | Base pricing with CRM tax toggle | **Partially Confirmed** | Confirms base pricing in paise; tax toggle pending CA confirmation. | **Confirmed for dev slice.** Base prices in paise; tax calculated as 0. |
| **KG-01** | Cashier void window vs. statutory tax-document timing | **Open — Blocked** | Dictates whether voids are legal post-invoice or require statutory credit notes. | **Preserved.** Operational voids limited to internal corrections (Scope A); statutory voids blocked (Scope B). |
| **KG-04** | GST profiles, rates, and inclusivity | **Open — Blocked** | Blocks rate configuration and statutory split (CGST/SGST/IGST). | **Preserved.** Tax logic excluded from Phase 2E. |
| **KG-05** | Guest data vs. financial record retention | **Open — Blocked** | Dictates data anonymization vs statutory retention rules. | **Preserved.** Financial records retained indefinitely; no purge workflows in 2E. |

---

## 7. Implementation Safeguards & Invariants

The authoring of code in Phase 2E must incorporate the following mandatory safeguards:

1. **Payment Void After Refund Prevention (Option 4A — Strict Invariant Selected):**
   - A payment with any associated completed refund cannot subsequently be voided.
   - A voided payment cannot subsequently receive a refund.
   - A payment void operation must verify that no associated refund exists.
   - A refund operation must verify that the source payment has not been voided.
   - These checks must be concurrency-safe and enforced transactionally.
   - Exceptional financial corrections must use a separate, explicitly authorized corrective workflow.
   - Payment, void, and refund records must preserve their audit history.
   - *Technical Boundary:* Specific SQL constraints, triggers, and lock ordering beyond the documented Phase 2E hierarchy remain explicitly open for Architecture and Security review.
2. **Atomic External Receipt Resolution (Option 3B Reconciliation & Policy A.1):**
   - **Policy A.1 — Strict Mutual Exclusivity Selected:** Product Owner selected Policy A.1 in conversation (evidence pending). An external receipt must follow either Path A (partial refunds up to original receipt amount; permanently blocks replacement orders once first refund issued) or Path B (one exact-snapshot replacement order; permanently blocks all refunds once committed). A receipt must never combine refunds and a replacement order.
   - **Mandatory Transactional & Concurrency Safeguards:**
     1. External receipt must be locked before evaluating its resolution state (`FOR UPDATE` on `external_money_receipts`).
     2. Transaction must verify that receipt has not entered the incompatible resolution path.
     3. Refund creation and replacement-order creation must perform their checks and mutations transactionally.
     4. Concurrent refund and replacement requests must not allow both paths to succeed.
     5. All successful mutations and their corresponding resolution events must commit atomically.
     6. Failed transactions must leave no partial financial mutation or resolution event (atomic rollback).
     7. Preserve Alternative 1A (Multi-Event Allocation Ledger).
     8. Preserve Option 3B aggregate refund validation ($\sum \text{refunds} \le \text{receipt.amount\_paise}$).
     9. Preserve strict void-after-refund invariant (Option 4A).
   - *Lock Hierarchy Integration (RESOLVED):* The System Architect completed the Supplemental Review (`docs/architecture/phase-2e-system-architect-review.md` §2.4), formally establishing the unified hierarchy ($\mathbf{external\_money\_receipts} \longrightarrow \mathbf{service\_contexts} \longrightarrow \mathbf{table\_sessions} \longrightarrow \mathbf{bills} \longrightarrow \mathbf{orders}$), proving zero deadlock risk, specifying CTS-01 through CTS-05, and confirming that this clarification does not block Phase 2E.1 migrations.
3. **Dual Foreign-Key Resolution Target Integrity:**
   - Concrete foreign keys enforce that `refund_record_id` references a valid row in `refund_records`, and `replacement_order_id` references a valid row in `orders`.
   - Database check constraints guarantee mutual exclusivity and type coherence, eliminating orphaned or cross-tenant resolution links.
4. **Idempotent Recovery from Ambiguous Transaction Outcomes:**
   - Every financial mutation accepts an `idempotency_key`.
   - If a client connection drops during transaction commit, replaying the request with the identical key returns the cached successful response without re-executing funds movement.
5. **Order Relationship Revalidation After Parent Locks:**
   - In `acceptStaffOrderAtomic`, the order is read initially without a lock.
   - Parent locks (`service_contexts` $\rightarrow$ `table_sessions` $\rightarrow$ `bills`) are acquired.
   - The target order is locked with `FOR UPDATE`.
   - **Mandatory Re-validation:** System asserts `order.status === 'AwaitingStaffAcceptance'`. If modified concurrently while acquiring parent locks, transaction aborts with `409 Conflict`.

---

## 8. Open Decisions Preserved

The following canonical decisions and questions remain explicitly **OPEN**:
- **Q-081:** Idempotency key 24h TTL policy and background worker cleanup.
- **Q-083 (Discretionary Discount Approval Threshold):** Product Owner selected **Option A (Absolute Paise Threshold)** in conversation (07 Nov 2026; Evidence Pending). Evaluated against existing `approval_policies.threshold_amount_paise` in integer paise; Option B (percentage-of-bill-subtotal) rejected. Exact monetary threshold values, comparison operator (`>=` vs `>`), cumulative bill semantics, and tenant/outlet configuration scope remain explicitly OPEN.
- **SP-17:** Business-day close enforcement model (Choice 17.1: Strict vs. Carry-Forward) and authorization custody (Choice 17.3). Neither carry-forward nor non-forced settlement is an approved policy.
- **Q-023:** Product Owner selected Option 3 (Scope-Bounded Reference Registry) in conversation (evidence pending); exact uniqueness key, retention period, and lifecycle rules remain open for technical architecture review.
- **Q-026 (Unpaid Handover Policy):** Product Owner selected **Scope B** in conversation (06 Nov 2026; Evidence Pending). Preserves normal dine-in food handover without requiring session-level bill settlement; bill remains open for subsequent orders; settlement requires $N = T$ under Option 2A; payment-gated workflows remain separate without automatic extension. Handover requirements for non-dine-in workflows not established in canonical decisions remain open.
- **DEC-059 (System Round-Off Convention):** Product Owner selected **Option A (Nearest Rupee, Half-Up)** in conversation (06 Nov 2026; Evidence Pending). Operational round-off is automated, signed, immutable, and computed prior to tender intake. Statutory GST tax rounding and odd-paise component splits remain strictly Open/Blocked under B-01, DEC-028-TAX, and Q-004.
- **Q-020, Q-021, Q-024, Q-025:** All candidate values remain unapproved proposals until authoritatively confirmed.

---

## 9. Formal Authorization Evidence Recorded

Phase 2E.1 schema migration authoring has satisfied all prerequisite authorization criteria:

1. **Product Owner Written Authorization for Phase 2E.1:** 🟢 **AUTHORIZED** (Formal directive recorded 06 Nov 2026 in [`docs/architecture/phase-2e-pre-implementation-qa-report.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-pre-implementation-qa-report.md) Stage 5 Acceptance Session, Question 7).
2. **Product Owner Decision on External Receipt Refund Granularity & Resolution Policy:** 🟢 **CONFIRMED (Option 3B & Policy A.1)** (Confirmed by Product Owner 06 Nov 2026; aggregate locking, mutual exclusivity, and unified lock hierarchy resolved by System Architect).
3. **Product Owner Decision on Q-023:** 🟢 **CONFIRMED (Option 3 — Scope-Bounded Reference Registry)** (Confirmed by Product Owner 06 Nov 2026; formally assigned to Phase 2E.2).
4. **Product Owner Confirmation of Void-After-Refund Invariant:** 🟢 **CONFIRMED (Option 4A — Strict Invariant)** (Confirmed by Product Owner 06 Nov 2026).
5. **Product Owner Acknowledgment of Tax-Disabled Development:** 🟢 **CONFIRMED (Option 5A — Acknowledge Tax-Disabled Development)** (Confirmed by Product Owner 06 Nov 2026; development boundary strictly enforced: integer paise, `tax_paise = 0`, tax calculation disabled, zero GST tables/sequences in Phase 2E.1, statutory CA dependencies B-01/KG-04 preserved).
6. **Formal System Architect Sign-Off:** 🟢 **CONDITIONALLY APPROVED** (Signed off 04 Nov 2026; evidence recorded in `docs/architecture/phase-2e-system-architect-review.md`).
7. **Formal Security Lead Sign-Off:** 🟢 **CONDITIONALLY APPROVED** (Signed off 05 Nov 2026; evidence recorded in `docs/architecture/phase-2e-security-endorsement-checklist.md` Section 8 and `docs/architecture/phase-2e-security-review.md`).

> [!NOTE]
> **Gate Status: FULLY UNLOCKED & IMPLEMENTATION COMPLETED.** All seven (7) formal items are verified, recorded, and approved. Database migration `0014_core_financial_ledgers.sql` and corresponding Drizzle ORM schemas have been authored and verified across all 18 test scenarios in Suite 19 (249 total database tests passed, 0 failed; 79 API tests passed). Hosted Supabase status remains UNKNOWN / NOT VERIFIED. Phase 2E.1 is complete.
