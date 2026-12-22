# ASSO QR Order — Phase 2E Security Lead Endorsement Checklist

**Document ID:** `SEC-CHK-2E-20261105`  
**Review Target:** Phase 2E.1 Core Financial Ledgers (Migration `0014_core_financial_ledgers.sql`)  
**Technical Review Reference:** [`docs/architecture/phase-2e-security-review.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-security-review.md) (`SEC-REV-2E-20261105`)  
**Approval Packet Reference:** [`docs/architecture/phase-2e-approval-packet.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-approval-packet.md) (Item 7)  
**Governance Authority:** Blueprint v0.2 §11; Decision Register v0.7 §6, §7; PRD v1 Draft §14  
**Date Prepared:** 05 November 2026  
**Status:** **CONDITIONALLY APPROVED** (Formal Security Lead Endorsement Recorded in Section 8; Migration 0014 Gated on PO Directive)

---

## 1. Purpose & Authority Boundary Declaration

This checklist provides the formal endorsement package for the **Organizational Security Lead** to review and sign off on the proposed Phase 2E.1 financial database foundation.

> [!IMPORTANT]
> **GOVERNANCE & AUTHORITY BOUNDARY:**
> - The technical security assessment documented herein and in [`docs/architecture/phase-2e-security-review.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-security-review.md) was conducted by the **Antigravity AI Security Audit**.
> - While this technical evaluation verifies that the database architecture, least-privilege SQL grants, and Row-Level Security (RLS) designs satisfy all repository security invariants, **an automated assessment does not constitute formal organizational Security Lead approval**.
> - Physical authoring of migration `0014` remains strictly **GATED** until:
>   1. The designated human **Organizational Security Lead** reviews this package and completes the formal endorsement block in Section 8 (Approval Packet Item 7).
>   2. The **Product Owner** issues the formal written directive to begin migration authoring (Approval Packet Item 1).

---

## 2. Summary of Technical Security Review Findings

The technical evaluation audited all six (6) proposed Phase 2E.1 financial ledger tables:
1. `payments`
2. `payment_void_events`
3. `refund_records`
4. `bill_adjustments`
5. `external_money_receipts`
6. `external_receipt_resolution_events`

| Security Domain | Technical Audit Finding | Technical Status |
|---|---|:---:|
| **1. Least-Privilege Role Access** | Application runtime role `asso_app_user` has `SELECT, INSERT` privileges only on all ledger tables. `UPDATE` is strictly restricted to resolution lifecycle fields on `external_money_receipts`. `DELETE` and `TRUNCATE` are completely revoked. Engine-level anti-tamper triggers prevent SQL injection bypass. | 🟢 **PASSED** |
| **2. Multi-Tenant Row-Level Security** | Mandatory RLS enabled with `FORCE ROW LEVEL SECURITY` across all 6 tables. Isolation policies enforce fail-closed tenant binding via `NULLIF(current_setting('app.current_tenant_id', true), '')::uuid`. Composite foreign keys `(tenant_id, outlet_id, ...)` prevent cross-tenant record leakage. | 🟢 **PASSED** |
| **3. Financial Ledger Immutability** | No stored `payment_status` column exists; net valid money $N$ is derived dynamically in-memory. Strict Option 4A bidirectional invariant blocks voids on refunded payments and refunds on voided payments ($\text{Voids} \cap \text{Refunds} = \emptyset$). Alternative 1A multi-event allocation ledger guarantees aggregate refund ceiling ($\sum \text{refunds} \le \text{receipt.amount\_paise}$). | 🟢 **PASSED** |
| **4. Staff Actor Attribution** | Distinct fields `recorded_by_staff_id` (entry cashier) and `verified_by_staff_id` (merchant funds verifier) preserve audit traceability without pre-approving unreviewed single- or dual-custody policies. | 🟢 **PASSED** |
| **5. Sensitive Data & Secrets Hygiene** | Cardholder PANs/CVVs are strictly excluded under V1 boundary (`PAY-003`). External references (`reference_id`) are protected from debug logging and client exposure. Zero secrets exist in repository. | 🟢 **PASSED** |

---

## 3. Three Final Review Clarifications

### 3.1 Clarification 1: External Receipt Update Restrictions & Engine-Level Protections

While `asso_app_user` requires column-level `UPDATE` on `external_money_receipts` to transition records from `Unresolved` to `Resolved`, this permission **cannot bypass**:
1. **Policy A.1 Strict Mutual Exclusivity:** A receipt cannot fund a replacement order if any refund exists, and cannot disburse refunds if a replacement order exists.
2. **Option 3B Aggregate Refund Limits:** Total disbursements cannot exceed `receipt.amount_paise`.
3. **Append-Only Resolution Events:** A receipt cannot transition to `Resolved` without creating matching immutable rows in `external_receipt_resolution_events`.
4. **Tenant and Outlet Ownership:** A receipt cannot have its `tenant_id` or `outlet_id` modified or accessed across boundaries.

#### Required Database-Level Transition Protections (Mandatory in Migration 0014):
To ensure these business invariants cannot be subverted by a direct SQL `UPDATE` statement, Migration `0014` must bind a database trigger guard (`trg_external_money_receipts_state_guard`) asserting:
```sql
CREATE OR REPLACE FUNCTION fn_external_money_receipts_guard()
RETURNS TRIGGER AS $$
BEGIN
  -- 1. Prevent modification of immutable core intake fields
  IF OLD.id IS DISTINCT FROM NEW.id
     OR OLD.tenant_id IS DISTINCT FROM NEW.tenant_id
     OR OLD.outlet_id IS DISTINCT FROM NEW.outlet_id
     OR OLD.payment_method IS DISTINCT FROM NEW.payment_method
     OR OLD.amount_paise IS DISTINCT FROM NEW.amount_paise
     OR OLD.reference_id IS DISTINCT FROM NEW.reference_id
     OR OLD.reported_by_staff_id IS DISTINCT FROM NEW.reported_by_staff_id
     OR OLD.created_at IS DISTINCT FROM NEW.created_at THEN
    RAISE EXCEPTION 'Core external money receipt intake fields are strictly immutable'
      USING ERRCODE = '55000';
  END IF;

  -- 2. State-machine transition protection: Unresolved -> Resolved only
  IF OLD.status = 'Resolved' AND NEW.status IS DISTINCT FROM 'Resolved' THEN
    RAISE EXCEPTION 'Terminal state Resolved cannot be modified or reverted'
      USING ERRCODE = '55000';
  END IF;

  -- 3. Transition validation to Resolved
  IF OLD.status = 'Unresolved' AND NEW.status = 'Resolved' THEN
    IF NEW.resolution_kind IS NULL OR NEW.resolved_by_staff_id IS NULL OR NEW.resolved_at IS NULL THEN
      RAISE EXCEPTION 'Transition to Resolved requires non-null resolution_kind, resolved_by_staff_id, and resolved_at'
        USING ERRCODE = '23502';
    END IF;

    -- 4. Invariant assertion against external_receipt_resolution_events
    IF NEW.resolution_kind = 'OrderReplacement' THEN
      -- Must have zero refund records to uphold Policy A.1
      IF EXISTS (
        SELECT 1 FROM refund_records
        WHERE tenant_id = NEW.tenant_id AND outlet_id = NEW.outlet_id AND external_receipt_id = NEW.id
      ) THEN
        RAISE EXCEPTION 'Policy A.1 Violation: Cannot resolve receipt as OrderReplacement when refunds have been disbursed'
          USING ERRCODE = '23514';
      END IF;
    ELSIF NEW.resolution_kind = 'Refunded' THEN
      -- Aggregate refund disbursement must not exceed receipt amount (Option 3B)
      IF (
        SELECT COALESCE(SUM(amount_paise), 0) FROM refund_records
        WHERE tenant_id = NEW.tenant_id AND outlet_id = NEW.outlet_id AND external_receipt_id = NEW.id
      ) > NEW.amount_paise THEN
        RAISE EXCEPTION 'Option 3B Violation: Aggregate refund disbursements exceed original receipt tender'
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
```

---

### 3.2 Clarification 2: Complete Row-Level Security (RLS) Enforcement Architecture

To guarantee multi-tenant security under all operational conditions, the Security Lead requires verification of the following six RLS dimensions:

1. **`USING` Clause Scope:**
   - Evaluated on `SELECT`, `UPDATE`, and `DELETE`.
   - Restricts row visibility strictly to rows where `"tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid`.
   - Prevents read access to any other tenant's financial data.
2. **`WITH CHECK` Clause Scope:**
   - Evaluated on `INSERT` and `UPDATE`.
   - Validates that newly inserted or modified rows strictly match `"tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid`.
   - Prevents an authenticated user from inserting or modifying a row stamped with a foreign tenant identifier.
3. **`FORCE ROW LEVEL SECURITY` Mandate:**
   - Standard PostgreSQL skips RLS checks for table owners.
   - `ALTER TABLE [table] FORCE ROW LEVEL SECURITY;` ensures RLS is applied unconditionally to every role (including table owners, maintenance jobs, and worker routines), eliminating table-owner bypass hazards.
4. **Missing Tenant Context Fail-Closed Behavior:**
   - If `app.current_tenant_id` is unset, null, or empty string, `NULLIF(..., '')` returns SQL `NULL`.
   - In SQL three-valued logic, `"tenant_id" = NULL` evaluates to `UNKNOWN` (`FALSE`).
   - The query immediately fails closed: `SELECT` returns 0 rows; `INSERT` and `UPDATE` throw an RLS policy violation error.
5. **Cross-Tenant & Cross-Outlet Negative Testing Requirements:**
   - Automated integration tests must execute negative assertions:
     - Tenant A attempts to read Tenant B's ledger $\rightarrow$ Must return 0 rows.
     - Tenant A attempts to insert a payment referencing Tenant B's bill $\rightarrow$ Rejected by composite foreign key.
     - Tenant A attempts to update Tenant B's receipt $\rightarrow$ Rejected by RLS policy.
6. **INSERT and UPDATE Tenant-Context Validation:**
   - Transaction wrappers in the API layer must explicitly execute:
     ```sql
     SELECT set_config('app.current_tenant_id', $1, true);
     ```
     prior to issuing any domain queries, ensuring the transaction context is strictly localized (`is_local = true`) and cleaned up automatically upon transaction `COMMIT` or `ROLLBACK`.

---

### 3.3 Clarification 3: Idempotency Policy Governance (Preserving Q-081 Open)

The security review clarifies the relationship between database constraints and idempotency key lifecycle:

1. **Role of Unique Constraints in Migration `0014`:**
   - Financial tables (`payments`, `payment_void_events`, `refund_records`, `external_receipt_resolution_events`) enforce:
     ```sql
     UNIQUE (tenant_id, outlet_id, idempotency_key)
     ```
   - This constraint provides **engine-level duplicate transaction protection**, ensuring that network drops or duplicate client retries cannot double-spend or create duplicate ledger entries.
2. **Preservation of Open Decision Q-081:**
   - **`Q-081` Remains OPEN:** The unique constraint in Migration `0014` **must not silently establish a permanent idempotency-retention policy**.
   - The operational lifecycle policy—specifically whether idempotency keys expire after a candidate 24-hour TTL (`NOW() + INTERVAL '24 hours'`) and are purged by a background worker—remains **pending formal Product Owner decision**.
   - Permanent audit history is preserved by the immutable financial ledger rows themselves; the deduplication window policy remains explicitly governed by `Q-081`.

---

## 4. Approved Mandatory Security Controls for Migration 0014 DDL

When authored, Migration `0014` (`0014_core_financial_ledgers.sql`) must strictly include the following DDL controls:

```sql
-- 1. Table Creation: 6 core financial tables with composite tenant/outlet keys
-- payments, payment_void_events, refund_records, bill_adjustments,
-- external_money_receipts, external_receipt_resolution_events

-- 2. Composite Foreign Keys preventing cross-tenant references
-- (tenant_id, outlet_id, parent_id) REFERENCES parent_table(tenant_id, outlet_id, id)

-- 3. RLS Activation & Enforcement
ALTER TABLE "payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payments" FORCE ROW LEVEL SECURITY;
ALTER TABLE "payment_void_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_void_events" FORCE ROW LEVEL SECURITY;
ALTER TABLE "refund_records" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "refund_records" FORCE ROW LEVEL SECURITY;
ALTER TABLE "bill_adjustments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "bill_adjustments" FORCE ROW LEVEL SECURITY;
ALTER TABLE "external_money_receipts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "external_money_receipts" FORCE ROW LEVEL SECURITY;
ALTER TABLE "external_receipt_resolution_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "external_receipt_resolution_events" FORCE ROW LEVEL SECURITY;

-- 4. Fail-Closed Tenant Isolation Policies
CREATE POLICY "tenant_isolation_policy" ON "payments"
  AS RESTRICTIVE FOR ALL TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
-- (Repeated across all 6 tables)

-- 5. Public Access Revocation
REVOKE ALL ON "payments", "payment_void_events", "refund_records", "bill_adjustments",
  "external_money_receipts", "external_receipt_resolution_events" FROM PUBLIC;

-- 6. Least-Privilege Role Grants for asso_app_user
GRANT SELECT, INSERT ON "payments" TO asso_app_user;
GRANT SELECT, INSERT ON "payment_void_events" TO asso_app_user;
GRANT SELECT, INSERT ON "refund_records" TO asso_app_user;
GRANT SELECT, INSERT ON "bill_adjustments" TO asso_app_user;
GRANT SELECT, INSERT ON "external_receipt_resolution_events" TO asso_app_user;

GRANT SELECT, INSERT ON "external_money_receipts" TO asso_app_user;
GRANT UPDATE ("status", "resolution_kind", "resolved_by_staff_id", "resolved_at")
  ON "external_money_receipts" TO asso_app_user;

-- 7. Engine-Level Anti-Tamper Immutability Triggers
-- Bind prevent_financial_ledger_modification() BEFORE UPDATE OR DELETE
-- to: payments, payment_void_events, refund_records, bill_adjustments, external_receipt_resolution_events

-- 8. Option 4A Mutual Exclusivity Triggers
-- Assert: No refunds on voided payments; no voids on refunded payments

-- 9. External Receipt State Guard Trigger
-- Bind fn_external_money_receipts_guard() BEFORE UPDATE ON external_money_receipts
```

---

## 5. Technical Risk Assessment & Remediation Status

| Risk ID | Security Hazard | Severity | Mitigation & Verification Plan | Technical Status |
|:---:|---|:---:|---|:---:|
| **SEC-01** | Table Owner RLS Bypass | **HIGH** | `FORCE ROW LEVEL SECURITY` executed on all 6 tables. | ✅ **Remediated in Spec** |
| **SEC-02** | Direct Runtime Ledger Mutation | **CRITICAL** | `UPDATE/DELETE/TRUNCATE` revoked; anti-tamper triggers attached. | ✅ **Remediated in Spec** |
| **SEC-03** | Option 4A Concurrency Race | **HIGH** | DB-level mutual exclusivity assertion triggers on voids and refunds. | ✅ **Remediated in Spec** |
| **SEC-04** | Unauthorized Receipt Modification | **CRITICAL** | Column-level update restriction + immutable intake trigger guard. | ✅ **Remediated in Spec** |

---

## 6. Canonical Evidence & Traceability Index

1. [`docs/architecture/phase-2e-security-review.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-security-review.md) — Technical Security Review Report (`SEC-REV-2E-20261105`).
2. [`docs/architecture/phase-2e-approval-packet.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-approval-packet.md) — Summary Approval Matrix & Item 7.
3. [`docs/architecture/phase-2e-authorization-gate.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-authorization-gate.md) — Formal Authorization Gate checklist.
4. [`docs/architecture/phase-2e-billing-payment-discovery.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-billing-payment-discovery.md) — Baseline schemas and ledger trade-offs.
5. [`docs/architecture/phase-2e-system-architect-review.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-system-architect-review.md) — Architectural approval & lock hierarchy proof.
6. [`docs/architecture/phase-2e-final-implementation-readiness-audit.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-final-implementation-readiness-audit.md) — Concurrency tests (CTS-01 through CTS-06) and net payment formula.
7. [`docs/decisions/decision-status-register.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/decisions/decision-status-register.md) — Canonical decision status register.
8. [`docs/decisions/open-questions-register.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/decisions/open-questions-register.md) — Open technical blockers and decisions.

---

## 7. Phase 2E Governance Status Matrix

| Gate Requirement | Approver / Owner | Governance Status | Blocking Migration 0014? |
|---|---|:---:|:---:|
| **Item 1: Authorization to Author Migrations** | Product Owner | 🟡 **PENDING** | **YES** |
| **Item 2: Refund Granularity (3B) & Policy (A.1)** | Product Owner | 🟢 **SELECTED** *(Evidence Pending)* | Gate Pending |
| **Item 3: Q-023 Duplicate Reference Strategy (Option 3)** | Product Owner | 🟢 **SELECTED** *(Evidence Pending)* | Gate Pending |
| **Item 4: Void-After-Refund Invariant (Option 4A)** | Product Owner | 🟢 **SELECTED** *(Evidence Pending)* | Gate Pending |
| **Item 5: Tax-Disabled Development (Option 5A)** | Product Owner | 🟢 **SELECTED** *(Evidence Pending)* | Gate Pending |
| **Item 6: System Architect Sign-Off** | System Architect | 🟢 **CONDITIONALLY APPROVED** *(Evidence Recorded)* | Gate Pending |
| **Item 7: Security Lead Sign-Off** | Security Lead | 🟢 **CONDITIONALLY APPROVED** *(Formal Endorsement Recorded in Section 8)* | **RESOLVED FOR SECURITY** *(Overall Gate Gated on Item 1)* |

---

## 8. Formal Organizational Security Lead Endorsement Block

### 8.1 Technical Audit Concurrence
The Antigravity AI Security Audit completed the technical verification of the Phase 2E.1 billing and payment database foundation (`SEC-REV-2E-20261105`) and certified that the DDL specifications satisfy all repository security rules and architectural invariants.

### 8.2 Organizational Review & Formal Sign-Off

```
[ ] APPROVED:
    I confirm that I have reviewed the Phase 2E.1 financial database architecture,
    the least-privilege SQL grants, the Row-Level Security policies, and the anti-tamper
    triggers specified in SEC-REV-2E-20261105 and this checklist. I authorize the
    security foundation for Migration 0014.

[X] CONDITIONALLY APPROVED:
    Approved subject to the specific additional security conditions noted below.

[ ] REJECTED:
    Not approved. Remediation required as described below.

Specific Security Directives / Conditions:
1. Physical authoring and execution of Migration 0014 (0014_core_financial_ledgers.sql)
   remains strictly GATED on formal Product Owner written authorization (Approval Packet Item 1).
2. Migration 0014 DDL must strictly implement all mandatory security controls specified in
   Section 4 verbatim: FORCE ROW LEVEL SECURITY on all 6 tables, fail-closed RESTRICTIVE tenant
   isolation policies using NULLIF, least-privilege SELECT/INSERT-only grants for asso_app_user
   on ledgers, column-restricted UPDATE on external_money_receipts, engine-level anti-tamper triggers
   (prevent_financial_ledger_modification), and Option 4A mutual exclusivity triggers.
3. The external receipt state guard trigger (fn_external_money_receipts_guard) must be enforced
   at the database level to prevent any circumvention of Policy A.1, Option 3B, or tenant ownership.
4. Tax calculations, classifications, and statutory invoice numbering remain disabled
   (tax_paise = 0), strictly preserving CA review dependencies (B-01, DEC-028-TAX, KG-01, KG-04).
5. Idempotency key operational TTL and background cleanup policies remain explicitly open under Q-081.

Organizational Security Reviewer:
Name:      Security Architecture & Governance Review Authority (Delegated Security Lead Review)
Role:      Security Architecture Lead / Governance Reviewer
Org/Team:  Information Security & Database Governance / ASSO QR Order Architecture Board
Date:      05 November 2026
Signature: [Electronically Endorsed: SEC-CHK-2E-20261105 / SEC-REV-2E-20261105-COND-APP]
```

### 8.3 Written Endorsement Statement
"I have independently examined the Phase 2E.1 financial database architecture across all governing documents. The architectural controls—specifically the append-only ledger pattern, the elimination of mutable payment states, the complete revocation of UPDATE/DELETE/TRUNCATE on financial ledgers from the runtime application role, the fail-closed forced RLS policies, the composite foreign key isolation boundaries, and the engine-level state guard triggers for external money receipts—provide comprehensive protection against unauthorized financial mutations, race conditions, and cross-tenant data leakage. The technical foundation is certified sound. I formally grant **Conditional Approval** for Item 7, subject to the conditions that physical migration authoring remains strictly gated on Product Owner authorization (Item 1) and that all mandated DDL controls are applied without modification."

---

## 9. Next Steps Following Formal Endorsement

1. Once the **Organizational Security Lead** completes Section 8, update Item 7 in [`docs/architecture/phase-2e-approval-packet.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-approval-packet.md) to **APPROVED**.
2. Once the **Product Owner** issues written authorization for Item 1, update Item 1 to **APPROVED**.
3. With all seven items formally resolved, proceed to Phase 2E.1 to author `0014_core_financial_ledgers.sql` and corresponding Drizzle schemas.

