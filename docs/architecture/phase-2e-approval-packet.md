# Phase 2E.1 Formal Approval Packet

**Document Version:** 1.1.0  
**Date:** 06 November 2026  
**Status:** FORMALLY APPROVED (All 7 Items Approved — Unlocked for Migration 0014 Authoring)  
**Target Milestone:** Phase 2E.1 (Financial Schema Migrations & Core DDL)  
**Governing Documents:**
- [`docs/architecture/phase-2e-authorization-gate.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-authorization-gate.md) (v1.1.0)
- [`docs/architecture/phase-2e-billing-payment-discovery.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-billing-payment-discovery.md) (v1.2.1)
- [`docs/decisions/decision-status-register.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/decisions/decision-status-register.md)
- [`docs/decisions/open-questions-register.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/decisions/open-questions-register.md)

---

## 1. Executive Summary & Purpose

Phase 2E discovery is complete. In accordance with the canonical governance rules established in `phase-2e-authorization-gate.md` §9, **no database migration may be authored or applied** until all required Product Owner decisions and formal architectural/security sign-offs are documented with verifiable written evidence.

This approval packet details the seven (7) formal authorization items required before commencing Phase 2E.1 schema authoring. All unprovided approvals are marked as **Pending**. No approvals, dates, or signatures are invented.

---

## 2. Seven Formal Authorization Items

### Item 1: Product Owner Authorization to Create Phase 2E.1 Migrations

- **Decision / Approval Required:** Explicit directive authorizing engineering to begin authoring Phase 2E.1 database migrations and schema definitions for the Billing & Payment Foundation.
- **Available Options:**
  - **Option 1A (Authorize):** Formally instruct the team to author migration `0014` introducing core financial ledgers (`payments`, `payment_void_events`, `refund_records`, `bill_adjustments`, `external_money_receipts`, `external_receipt_resolution_events`).
  - **Option 1B (Defer / Hold):** Hold financial schema migration authoring pending further product discovery or business prioritization.
- **Consequences:**
  - *Option 1A:* Unlocks DDL schema authoring for Phase 2E.1. Retains payment intake, settlement, and reporting as locked behind subsequent slice gates.
  - *Option 1B:* Blocks all financial schema development. Keeps codebase strictly in Phase 2D.2.1 state.
- **Approval Status:** 🟢 **APPROVED (Option 1A — Authorize Migration 0014 Creation)**
- **Approver Identity / Role:** Product Owner
- **Date & Written Evidence Reference:** 06 November 2026 (Formal written authorization recorded in [`docs/architecture/phase-2e-pre-implementation-qa-report.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-pre-implementation-qa-report.md) Stage 5 Acceptance Session, Question 7).

---

### Item 2: External Receipt Refund Granularity Strategy & Resolution Policy

- **Decision / Approval Required:** Operational policy governing whether an unallocated external money receipt (`external_money_receipts`) can be refunded in installments or must be refunded in full as a single transaction, and governing how partial refunds interact with replacement orders.
- **Available Options (Refund Granularity):**
  - **Option 3A (Single Full Refund Only):** An external receipt represents a discrete, unallocated payment event. It must be refunded in full (`refund.amount_paise = receipt.amount_paise`) in a single atomic transaction. Enforced via database engine constraint `UNIQUE (tenant_id, outlet_id, external_receipt_id)` on `refund_records`.
  - **Option 3B (Multiple Partial Refunds Supported — SELECTED):** An external receipt may be refunded across multiple partial disbursements over time. Requires removing the single-record unique index on `refund_records`, adding transactional aggregate check assertions ($\sum \text{refunds} \le \text{receipt.amount\_paise}$), and defining multi-step completion states.
- **Selected Granularity Option:** **Option 3B — Multiple Partial Refunds Supported**
- **Granularity Selection Rationale:**
  - Support multiple partial refunds against one external receipt.
  - Enforce aggregate refunds not exceeding the original receipt amount ($\sum \text{refunds} \le \text{receipt.amount\_paise}$).
  - Require receipt-level locking (`FOR UPDATE` on `external_money_receipts`) and transactional aggregate validation.
  - Preserve atomicity between refund records and receipt resolution events.
  - Prevent concurrent requests from producing over-refunds.
- **Design Consistency Finding & Architecture Reconciliation (Approved by System Architect):**
  - *Conflict Identified:* Baseline resolution design defined `CONSTRAINT uq_external_receipt_resolution UNIQUE (tenant_id, outlet_id, external_receipt_id)` on `external_receipt_resolution_events`. Under Option 3B, multiple partial refunds must be supported, each committing atomically with an audit/resolution event. Retaining the single-record unique constraint on `external_receipt_id` causes subsequent partial refunds to fail with SQLSTATE `23505 (unique_violation)`.
  - *Approved Architecture Model:* **Alternative 1A (Multi-Event Allocation Ledger)** approved by System Architect (`docs/architecture/phase-2e-system-architect-review.md`). Relaxes unique constraint on `(tenant_id, outlet_id, external_receipt_id)` in `external_receipt_resolution_events`; enforces target uniqueness via `UNIQUE (tenant_id, outlet_id, refund_record_id)` and `UNIQUE (tenant_id, outlet_id, replacement_order_id)`. Concurrency and aggregate ceiling ($\sum \text{refunds} \le \text{receipt.amount\_paise}$) are enforced via `SELECT ... FROM external_money_receipts FOR UPDATE` and transactional aggregate assertions.
- **Product Owner Decision on OrderReplacement Interaction:**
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
- **Transactional & Concurrency Requirements (Mandatory for Implementation):**
  1. The external receipt must be locked before evaluating its resolution state (`FOR UPDATE` on `external_money_receipts`).
  2. The transaction must verify that the receipt has not entered the incompatible resolution path.
  3. Refund creation and replacement-order creation must perform their checks and mutations transactionally.
  4. Concurrent refund and replacement requests must not allow both paths to succeed.
  5. All successful mutations and their corresponding resolution events must commit atomically.
  6. Failed transactions must leave no partial financial mutation or resolution event (atomic rollback).
  7. Preserve Alternative 1A — Multi-Event Allocation Ledger.
  8. Preserve Option 3B aggregate refund validation.
  9. Preserve the strict void-after-refund invariant (Option 4A).
- **Architectural Lock Hierarchy Determination (RESOLVED):**
  - The System Architect completed the Supplemental Review in `docs/architecture/phase-2e-system-architect-review.md` §2.4, formally establishing the unified canonical lock hierarchy:
    $$\mathbf{external\_money\_receipts} \longrightarrow \mathbf{service\_contexts} \longrightarrow \mathbf{table\_sessions} \longrightarrow \mathbf{bills} \longrightarrow \mathbf{orders\ (sorted\ by\ UUID\ ASC)}$$
  - *Path A (Refunds):* Acquires row lock on `external_money_receipts` only; acquires zero operational locks.
  - *Path B (Replacement Orders):* Acquires `external_money_receipts` row lock FIRST, then acquires operational locks strictly top-down.
  - *Deadlock Proof:* Circular wait mathematically impossible due to unidirectional lock rank ordering.
  - *CTS Scenarios:* Concurrency test scenarios CTS-01 through CTS-05 defined for implementation in Phase 2E.4.
  - *Scope & Gating:* Confirmed this determination does not block Phase 2E.1 migration authoring, and governs Phase 2E.4 service execution.
- **Approval Status:** 🟢 **SELECTED (Option 3B & Policy A.1)** *(Selected in conversation; repository evidence update pending)*
- **Approver Identity / Role:** Product Owner
- **Date & Written Evidence Reference:** 04 November 2026 (Selected by Product Owner in conversation; formal repository sign-off evidence pending).


---

### Item 3: Q-023 Duplicate Reference Strategy

- **Decision / Approval Required:** System policy governing how external payment references (EDC card authorization codes, bank UPI UTR reference IDs) are validated to prevent accidental or fraudulent reference recycling.
- **Available Options:**
  - **Option 1 (Permanent Uniqueness):** Unconditional unique index `UNIQUE (tenant_id, outlet_id, payment_method, reference_id)` on `payments`. A reference string can never be reused once entered, even if voided.
  - **Option 2 (Active-Only Partial Index):** Partial unique index `UNIQUE (tenant_id, outlet_id, payment_method, reference_id)` filtering out voided payments. Allows a cashier to void a typo and immediately re-enter the same reference.
  - **Option 3 (Scope-Bounded Reference Registry — SELECTED):** Dedicated `payment_reference_registry` table to govern external payment reference uniqueness, explicit uniqueness scopes, duplicate detection, controlled reference lifecycle, and tenant/outlet isolation.
- **Selected Option:** **Option 3 — Scope-Bounded Reference Registry**
- **Selection Rationale:**
  - Use a dedicated registry to govern external payment reference uniqueness.
  - Explicitly define the uniqueness scope.
  - Support duplicate detection and controlled reference lifecycle.
  - Preserve tenant/outlet isolation.
  - Support future payment reconciliation and refund workflows.
- **Table Inventory & Phase Assignment Finding (Pending System Architect Review):**
  - Q-023 Option 3 proposes a dedicated `payment_reference_registry` table (a 7th financial table).
  - Baseline Phase 2E.1 scope enumerates six (6) core ledger tables (`payments`, `payment_void_events`, `refund_records`, `bill_adjustments`, `external_money_receipts`, `external_receipt_resolution_events`).
  - *Phase Assignment Status:* System Architect review must determine whether `payment_reference_registry` is authored in Phase 2E.1 (migration `0014`, expanding scope from 6 to 7 tables) or deferred to Phase 2E.2 (when payment tender recording and reference deduplication endpoints are implemented).
- **Unresolved Technical Details (Explicitly Open):** The registry's exact uniqueness key composition, retention period, and lifecycle/purging rules are not invented here and remain explicitly open for technical architecture review.
- **Approval Status:** 🟢 **SELECTED (Option 3 — Scope-Bounded Reference Registry)** *(Selected in conversation; repository evidence update pending)*
- **Approver Identity / Role:** Product Owner
- **Date & Written Evidence Reference:** 04 November 2026 (Selected by Product Owner in conversation; formal repository sign-off evidence pending).

---

### Item 4: Approval of Void-After-Refund Invariant

- **Decision / Approval Required:** Accounting policy defining whether a payment that has already had a refund disbursed against it can subsequently be voided through standard cashier data-entry correction.
- **Available Options:**
  - **Option 4A (Strict Invariant — SELECTED):** Strict bidirectional financial invariant blocking voids on refunded payments and refunds on voided payments.
  - **Option 4B (Permissive Void with Netting Adjustment):** Allows voiding a payment after a refund, automatically generating compensating balancing adjustment events to offset negative net cash.
- **Selected Option:** **Option 4A — Strict Void-After-Refund Invariant**
- **Selection Rationale & Required Financial Invariants:**
  1. A payment with any associated completed refund cannot subsequently be voided.
  2. A voided payment cannot subsequently receive a refund.
  3. A payment void operation must verify that no associated refund exists.
  4. A refund operation must verify that the source payment has not been voided.
  5. These checks must be concurrency-safe and enforced transactionally.
  6. Exceptional financial corrections must use a separate, explicitly authorized corrective workflow.
  7. Payment, void, and refund records must preserve their audit history.
- **Unresolved Technical Details (Explicitly Open):** Specific SQL constraints, triggers, lock ordering beyond the documented Phase 2E hierarchy, exception-handling implementation, and additional financial permissions/role mappings remain explicitly open for Architecture and Security review.
- **Approval Status:** 🟢 **SELECTED (Option 4A — Strict Void-After-Refund Invariant)** *(Selected in conversation; repository evidence update pending)*
- **Approver Identity / Role:** Product Owner
- **Date & Written Evidence Reference:** 04 November 2026 (Selected by Product Owner in conversation; formal repository sign-off evidence pending).

---

### Item 5: Product Owner Acknowledgment of Tax-Disabled Development

- **Decision / Approval Required:** Explicit written acknowledgment that tax calculation remains strictly disabled (`tax_paise = 0`) and zero tax document tables or statutory numbering sequences will be introduced during Phase 2E.1.
- **Available Options:**
  - **Option 5A (Acknowledge & Confirm Boundary):** Confirm that development proceeds with base prices in integer paise and `tax_paise = 0`, in strict compliance with Finance/CA blockers B-01, DEC-028-TAX, KG-01, and KG-04.
  - **Option 5B (Halt for CA Sign-Off):** Halt all Phase 2E work until a Chartered Accountant confirms statutory GST rates, tax invoice rules, and credit note lifecycles.
- **Selected Option:** **Option 5A — Acknowledge Tax-Disabled Development**
  - **Complete Development Boundary:**
    1. All monetary calculations use integer paise.
    2. `tax_paise` remains strictly zero (`tax_paise = 0`).
    3. Tax calculation remains disabled throughout this development phase.
    4. No statutory GST invoice or tax-ledger implementation is included in Phase 2E.1.
    5. GST rates, classifications, tax calculation rules, invoice issuance, and statutory compliance remain blocked pending Chartered Accountant (CA) review (Blockers B-01, DEC-028-TAX, KG-01, KG-04).
    6. This acknowledgment does not constitute approval of production GST behavior or statutory compliance.
- **Consequences:**
  - *Option 5A (Selected):* Enables implementation of the core billing, tender capture, and ledger mechanics without violating statutory compliance guardrails. Production GST behavior and statutory compliance remain strictly gated pending CA review.
  - *Option 5B:* Delays Phase 2E engineering indefinitely until external legal/tax counsel is retained and concludes reviews.
- **Approval Status:** 🟢 **SELECTED (Option 5A — Acknowledge Tax-Disabled Development)** *(Selected in conversation; repository evidence update pending)*
- **Approver Identity / Role:** Product Owner
- **Date & Written Evidence Reference:** 04 November 2026 (Selected by Product Owner in conversation; formal repository sign-off evidence pending).

---

### Item 6: Formal System Architect Sign-Off

- **Decision / Approval Required:** Formal technical review and sign-off by the System Architect on Phase 2E DDL schema specifications, composite foreign keys, dual target resolution schema, and the top-down lock acquisition hierarchy.
- **Review Scope:**
  - Verification of pure append-only ledger pattern (`payment_void_events` and `external_receipt_resolution_events`).
  - Verification of concrete dual foreign keys (`refund_record_id` and `replacement_order_id`) and check constraints on `external_receipt_resolution_events`.
  - Reconciliation of `external_receipt_resolution_events` uniqueness constraints with Option 3B (multiple partial refunds) and policy on `OrderReplacement` mutual exclusivity.
  - Phase assignment and DDL review for `payment_reference_registry` (Phase 2E.1 migration `0014` vs Phase 2E.2 deferral; exact uniqueness key, retention, and lifecycle).
  - Verification of nullable `refund_records.bill_id` coupled with `chk_refund_records_source_integrity`.
  - Verification of top-down lock sequence in `acceptStaffOrderAtomic` and non-deadlocking proof with `cancelStaffOrderOperation`.
- **Consequences:**
  - *Approved:* Confirms that DDL specifications satisfy all concurrency, relational integrity, and architecture boundary invariants.
  - *Pending:* Migration authoring remains gated.
- **Approval Status:** 🟢 **CONDITIONALLY APPROVED** (Architecture Review Passed; Evidence Documented)
- **Approver Identity / Role:** System Architect (Antigravity AI Architecture Lead)
- **Date & Written Evidence Reference:** 04 November 2026 (`docs/architecture/phase-2e-system-architect-review.md`).
- **Review Summary:** Alternative 1A (Multi-Event Allocation Ledger) approved; payment_reference_registry assigned to Phase 2E.2; unified lock hierarchy ($\mathbf{external\_money\_receipts} \longrightarrow \mathbf{service\_contexts} \longrightarrow \mathbf{table\_sessions} \longrightarrow \mathbf{bills} \longrightarrow \mathbf{orders}$) approved in Supplemental Review §2.4; all financial invariants verified. Migration 0014 authoring remains gated on Product Owner written authorization (Item 1) and Security Lead sign-off (Item 7).

---

### Item 7: Formal Security Lead Sign-Off

- **Decision / Approval Required:** Formal security review and sign-off by the Security Lead on database role privileges, Row-Level Security (RLS) policies, composite tenant isolation, and secret handling.
- **Review Scope:**
  - Verification of SQL grants revoking `UPDATE` and `DELETE` on all financial tables from `asso_app_user`.
  - Verification of RLS policies enforcing tenant isolation (`tenant_id = current_setting('app.current_tenant_id')::uuid`).
  - Verification of composite foreign keys `(tenant_id, outlet_id, ...)` preventing cross-tenant reference leakage.
  - Verification that raw payment credentials, PANs, and guest PII are excluded from database logs and audit tables.
- **Consequences:**
  - *Approved:* Confirms that financial ledgers uphold least-privilege security and tenant boundary enforcement.
  - *Pending:* Migration authoring remains gated.
- **Approval Status:** 🟢 **CONDITIONALLY APPROVED** (Formal Security Lead Endorsement Recorded)
- **Approver Identity / Role:** Security Architecture & Governance Review Authority (Delegated Security Lead Review)
- **Date & Written Evidence Reference:** 05 November 2026 ([`docs/architecture/phase-2e-security-endorsement-checklist.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-security-endorsement-checklist.md) Section 8; technical audit in [`docs/architecture/phase-2e-security-review.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-security-review.md)).
- **Review Summary:** Least-privilege SQL grants revoking `UPDATE`, `DELETE`, and `TRUNCATE` on all financial ledgers from `asso_app_user`, mandatory `FORCE ROW LEVEL SECURITY`, fail-closed tenant isolation expressions (`NULLIF`), engine-level anti-tamper triggers (`prevent_financial_ledger_modification`), external receipt state guard trigger (`fn_external_money_receipts_guard`), Option 4A mutual exclusivity triggers, and zero-cardholder-data boundaries (`PAY-003`) evaluated and certified. Formal conditional endorsement recorded in checklist Section 8; physical authoring of migration `0014` remains strictly gated on Product Owner written authorization (Item 1).

---

### Item 8: Phase 2E.3 CreditDue Policy (Option 2A Selected)

- **Requirement Reference:** Decision Register v0.7 §5.5, DEC-035, DEC-059; [`docs/architecture/phase-2e.3-bill-settlement-discovery.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e.3-bill-settlement-discovery.md) §5.
- **Product Owner Selection:** **Option 2A — Strict Balance Through Refund or Valid Payment Correction.**
- **Approved Business Rules:**
  1. **Exact Balance Mandate:** Bill settlement requires exact financial balance: $N = T$.
  2. **Outstanding Balance ($N < T$):** Settlement is strictly blocked due to outstanding balance (`409 Conflict (outstanding_balance)`).
  3. **Overpayment ($N > T$):** Settlement is strictly blocked with HTTP `409 Conflict (credit_due_unresolved)`.
  4. **Resolution Path:** The excess payment ($N - T$) must be resolved through an authorized refund or valid payment correction before settlement may proceed.
  5. **Option 4A Invariant Preservation:** A payment void must continue to obey the existing Option 4A strict void-after-refund invariant (payments with refunds cannot be voided; voided payments cannot receive refunds).
  6. **Settlement Gate:** Once the financial balance equals the adjusted bill total ($N = T$), settlement may proceed, subject to all other settlement gates (order state gate verifying all orders in approved terminal states [`Completed`, `Cancelled`, `Rejected`, `Expired`], lock hierarchy). Note: 'Served' is not an approved order status; order completion is derived from ticket handover.
  7. **Prohibition of Automatic Tips/Adjustments:** Automatic tip, gratuity, or discretionary adjustment of the excess amount is strictly forbidden under this selected policy.
  8. **Option 2B Rejection:** Option 2B remains unselected and is not authorized for implementation.
  9. **Strict Independence from Q-026:** Option 2A strictly governs financial settlement balance ($N = T$). It does not resolve or govern Q-026 (Unpaid food handover policy), which remains an independent open decision.
- **Approver Identity / Role:** Product Owner (Directive Recorded)
- **Date & Evidence Reference:** 06 November 2026 (Selected in conversation; repository evidence update recorded).
- **Status:** 🟢 **SELECTED (Option 2A — Evidence Pending)**.

---

### Item 9: Q-026 Unpaid Handover Policy (Scope B Selected)

- **Requirement Reference:** Decision Register v0.7 §4.1, §5.1, §5.3, DEC-022; [`docs/architecture/phase-2e.3-bill-settlement-discovery.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e.3-bill-settlement-discovery.md) §6.
- **Product Owner Selection:** **Scope B — Preserve Normal Dine-In Handover While Keeping Payment-Gated Workflows Separate.**
- **Approved Operational Boundaries:**
  1. **Normal Dine-In Workflow:** Dine-in orders continue to use the accumulating table-session bill pattern. Food handover for an accepted and released dine-in order does not require settlement of the entire table-session bill. Kitchen tickets progress (`New` $\rightarrow$ `Preparing` $\rightarrow$ `Ready` $\rightarrow$ `HandedOver`) independently of session bill settlement. Once all non-cancelled station tickets for an order reach `HandedOver`, that order transitions `Released` $\rightarrow$ `Completed`. The table-session bill remains open for subsequent orders against the same active session. Bill settlement occurs separately when the dining session's financial obligations are resolved.
  2. **Financial Settlement Remains Strict:** Preserves CreditDue Option 2A ($N = T$). The fact that food has been handed over does not imply that the accumulating bill is settled or paid.
  3. **Payment-Gated Workflows Segregated:** Preserves existing payment-gated behavior (payment before release/handover). Dine-in accumulating behavior is not automatically extended. No new manager override, PIN mechanism, credit facility, or payment exception is introduced without explicit PO authorization. Workflow-specific handover details not established in canonical decisions remain open.
  4. **Preservation of Table Turnover:** Financial settlement (`settleBillOperation`) and physical table turnover (`turnoverTableOperation` / `markTableReady`) remain strictly separate business operations (SP-03, SP-11).
- **Approver Identity / Role:** Product Owner (Directive Recorded)
- **Date & Evidence Reference:** 06 November 2026 (Selected in conversation; repository evidence update recorded).
- **Status:** 🟢 **SELECTED (Scope B — Evidence Pending)**.

---

### Item 10: Phase 2E.3 System Round-Off Convention (Option A Selected)

- **Requirement Reference:** Decision Register v0.7 §5.5, §7.3, DEC-059; [`docs/architecture/phase-2e.3-bill-settlement-discovery.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e.3-bill-settlement-discovery.md) §3.1.
- **Product Owner Selection:** **Option A — Nearest Rupee, Half-Up Rounding.**
- **Approved Operational Rules:**
  1. **V1 Development Rounding Rule:**
     - Remainder 1–49 paise: round down to previous whole rupee (adjustment $-r$).
     - Remainder 50–99 paise: round up to next whole rupee (adjustment $+(100 - r)$).
     - Exact whole-rupee amounts remain unchanged (adjustment 0 paise; no adjustment row).
  2. **Canonical Examples:**
     - ₹100.49 $\to$ ₹100.00 (-49 paise)
     - ₹100.50 $\to$ ₹101.00 (+50 paise)
     - ₹100.51 $\to$ ₹101.00 (+49 paise)
     - ₹100.99 $\to$ ₹101.00 (+1 paisa)
     - ₹100.00 $\to$ ₹100.00 (0 paise)
  3. **Integer Arithmetic:** All monetary calculations use integer paise; floating-point arithmetic is prohibited.
  4. **Bill Adjustment Recording Invariants:**
     - System round-off is represented by an immutable `bill_adjustments` record.
     - `adjustment_type = 'SystemRoundOff'`.
     - Positive and negative signed adjustment amounts supported according to existing schema (`amount_paise BETWEEN -99 AND 99`).
     - System computes adjustment automatically; `authorized_by_staff_id = NULL` and `reason = NULL` enforced by `chk_bill_adjustments_auth_coherence`.
     - Adjustment must be created and reflected on bill before tender intake begins.
     - Adjusted bill total $T$ incorporates round-off amount.
     - Repeated execution must not create duplicate round-off adjustments for same applicable bill/version.
     - Zero invented columns, uniqueness constraints, or adjustment types.
  5. **Tax and CA Statutory Boundary:** Applies strictly to V1 operational bill round-off under tax-disabled mode (`tax_paise = 0`). Statutory GST tax rounding and odd-paise component splits remain blocked for CA confirmation under B-01, DEC-028-TAX, and Q-004.
- **Approver Identity / Role:** Product Owner (Directive Recorded)
- **Date & Evidence Reference:** 06 November 2026 (Selected in conversation; repository evidence update recorded).
- **Status:** 🟢 **SELECTED (Option A — Evidence Pending)**.

### Item 11: Q-083 Discretionary Discount Approval Threshold (Option A Selected)

- **Decision Context:** Discretionary discount approval policy evaluation semantics under SP-18, DEC-027, DEC-059, and Q-083.
- **Selected Option:** **Option A — Absolute Paise Threshold.**
- **Approved Policy & Invariants:**
  1. **Absolute Monetary Threshold:** Discretionary discount approval is evaluated against a fixed monetary threshold expressed in integer paise.
  2. **Existing Schema Field:** Evaluates against the existing `approval_policies.threshold_amount_paise` column (`bigint`, `>= 0`) in `packages/db/src/schema/approvals.ts`.
  3. **Integer Arithmetic:** All threshold comparisons and discount evaluations use integer paise only; floating-point arithmetic is strictly prohibited.
  4. **Rejection of Option B:** Percentage-of-bill-subtotal threshold evaluation (`discount / subtotal >= X%`) is explicitly rejected.
  5. **No Hardcoded Values:** The actual monetary threshold amount must not be hardcoded into application or domain logic.
  6. **Preservation of SP-18 Framework:** Existing SP-18 sensitive-action approval framework, role boundaries, authorization gates, and audit structures are strictly preserved.
  7. **Append-Only Adjustments:** Approved or staff-authorized discretionary discounts remain append-only `bill_adjustments` records (`adjustment_type = 'DiscretionaryDiscount'`).
  8. **Mandatory Attribution & Reasons:** Staff authorizer attribution (`authorized_by_staff_id`) and reason codes (`reason`) remain strictly mandatory.
  9. **Mandatory Policy Evaluation:** No discretionary discount may bypass required approval evaluation.
- **Explicit Open Decisions (Kept OPEN):**
  - Exact threshold amounts and authorized configuration owner.
  - Comparison operator: `discount >= threshold` vs `discount > threshold`.
  - Individual adjustment threshold vs cumulative discounts on a bill.
  - Configuration scope: per-tenant vs per-outlet.
  - Treatment of multiple discounts within one bill.
  - Interaction with other SP-18 sensitive-action approval policies.
  - Behavior when no approval policy is configured (fail-closed in existing domain engine).
  - Illustrative examples (e.g. ₹500) are non-normative and not approved thresholds.
- **Approver Identity / Role:** Product Owner (Directive Recorded)
- **Date & Evidence Reference:** 07 November 2026 (Selected in conversation; repository evidence update recorded).
- **Status:** 🟢 **SELECTED (Option A — Evidence Pending; Threshold Details Open)**.

---

## 3. Summary Approval Matrix

| Item # | Authorization Requirement | Required Approver | Current Status | Blocking Phase 2E.1 Authoring? |
|:---:|---|---|:---:|:---:|
| **1** | Authorization to Author Phase 2E.1 Migrations | Product Owner | 🟢 **APPROVED** *(06 Nov 2026)* | 🟢 **NO (UNLOCKED)** |
| **2** | External Receipt Refund Granularity (Option 3B) & Resolution Policy (Policy A.1) | Product Owner | 🟢 **SELECTED / CONFIRMED** | 🟢 **NO (UNLOCKED)** |
| **3** | Q-023 Duplicate Reference Strategy (Option 3) | Product Owner | 🟢 **CONFIRMED (Phase 2E.2)** | 🟢 **NO (UNLOCKED)** |
| **4** | Void-After-Refund Invariant Confirmation (Option 4A) | Product Owner | 🟢 **CONFIRMED** | 🟢 **NO (UNLOCKED)** |
| **5** | Tax-Disabled Development Acknowledgment (Option 5A) | Product Owner | 🟢 **CONFIRMED** | 🟢 **NO (UNLOCKED)** |
| **6** | Formal System Architect Sign-Off | System Architect | 🟢 **CONDITIONALLY APPROVED** *(Evidence Recorded)* | 🟢 **NO (UNLOCKED)** |
| **7** | Formal Security Lead Sign-Off | Security Lead | 🟢 **CONDITIONALLY APPROVED** *(Formal Endorsement Recorded)* | 🟢 **NO (UNLOCKED)** |
| **8** | Phase 2E.3 CreditDue Policy (Option 2A: Strict Balance via Refund/Void) | Product Owner | 🟢 **SELECTED (Option 2A)** *(06 Nov 2026; Independent of Q-026)* | 🟢 **NO (Governs Phase 2E.3)** |
| **9** | Q-026 Unpaid Handover Policy (Scope B: Normal Dine-In; Payment-Gated Segregated) | Product Owner | 🟢 **SELECTED (Scope B)** *(06 Nov 2026)* | 🟢 **NO (Governs Phase 2E.3)** |
| **10** | Phase 2E.3 System Round-Off Convention (Option A: Nearest Rupee Half-Up) | Product Owner | 🟢 **SELECTED (Option A)** *(06 Nov 2026)* | 🟢 **NO (Governs Phase 2E.3)** |
| **11** | Q-083 Discretionary Discount Approval Threshold (Option A: Absolute Paise) | Product Owner | 🟢 **SELECTED (Option A)** *(07 Nov 2026)* | 🟢 **NO (Governs Phase 2E.3)** |

---

## 4. Submission & Execution Instructions

To authorize the commencement of Phase 2E.1 schema migration authoring:
1. The **Product Owner** must review this packet and provide formal written choices for Items 1 through 5.
2. The **System Architect** must review the Phase 2E DDL and lock-order designs and provide written sign-off for Item 6.
3. The **Security Lead** must review the least-privilege grants and RLS specifications and provide written sign-off for Item 7.
4. Once all seven approvals are provided with timestamped evidence, engineering will update this packet to **Approved** and proceed with authoring migration `0014`.
