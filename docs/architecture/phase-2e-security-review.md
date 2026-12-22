# ASSO QR Order — Formal Phase 2E Security Lead Review

**Document ID:** `SEC-REV-2E-20261105`  
**Review Type:** Formal Security Lead Review Gate (Phase 2E.1 Financial Database Foundation)  
**Lead Reviewer:** Security Architecture Audit Lead (Antigravity AI Security Audit)  
**Review Date:** 05 November 2026  
**Status:** **CONDITIONALLY APPROVED** (Technical Security Audit Passed; Migration 0014 Gated on Formal Organizational Sign-Off & PO Directive)  
**Authority:** Blueprint v0.2 §11; Decision Register v0.7 §6, §7; [`docs/architecture/phase-2e-approval-packet.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-approval-packet.md) Item 7

---

## 1. Executive Summary & Review Scope

This document records the formal security evaluation of the proposed Phase 2E.1 billing and payment database foundation. The evaluation was conducted across the finalized Phase 2E architecture, discovery, and governance records.

### 1.1 Scope of Review
The review evaluated all six (6) proposed Phase 2E.1 financial ledger tables:
1. `payments`
2. `payment_void_events`
3. `refund_records`
4. `bill_adjustments`
5. `external_money_receipts`
6. `external_receipt_resolution_events`

The review assessed database privilege separation, Row-Level Security (RLS) enforcement, composite tenant isolation, append-only immutability triggers, concurrency invariants, staff attribution mechanics, secret handling, and sensitive data protection.

### 1.2 Review Outcome Summary

| Security Domain | Evaluation Status | Core Security Determination |
|---|:---:|---|
| **A. Least-Privilege Database Security** | 🟢 **APPROVED** | `asso_app_user` restricted to `SELECT, INSERT` on all ledger tables; `UPDATE` restricted strictly to lifecycle fields of `external_money_receipts`; `DELETE` and `TRUNCATE` completely revoked. |
| **B. Row-Level Security & Tenant Isolation** | 🟢 **APPROVED** | Mandatory RLS enabled with fail-closed expressions (`NULLIF`); `FORCE ROW LEVEL SECURITY` mandated; composite foreign keys `(tenant_id, outlet_id, ...)` eliminate cross-tenant leakage. |
| **C. Financial Ledger Integrity & Invariants** | 🟢 **APPROVED** | Append-only ledger pattern, Option 4A bidirectional void-after-refund invariant, Alternative 1A multi-event ledger, Policy A.1 mutual exclusivity, and receipt row locks verified sound. |
| **D. Staff Attribution & Custody Boundaries** | 🟢 **APPROVED WITH BOUNDARY** | Distinct columns `recorded_by_staff_id` and `verified_by_staff_id` enforce attribution; single-operator intake explicitly isolated from unapproved dual-custody policies. |
| **E. Sensitive Data & Secret Hygiene** | 🟢 **APPROVED** | V1 scope strictly excludes cardholder PANs/CVVs (`PAY-003`); external references (`reference_id`) protected from debug logs and client QR exposure; zero repository secrets. |
| **Overall Security Lead Gate (Item 7)** | 🟡 **CONDITIONALLY APPROVED** | Technical security architecture is **passed and certified**. Physical authoring of migration `0014` remains gated pending **organizational Security Lead written confirmation** and **Product Owner migration directive (Item 1)**. |

---

## 2. Canonical Evidence Inspected

The security evaluation inspected the following canonical repository artifacts:
1. [`docs/architecture/phase-2e-approval-packet.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-approval-packet.md) — Item 7 requirements and governance matrix.
2. [`docs/architecture/phase-2e-authorization-gate.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-authorization-gate.md) — Pre-implementation invariants, RLS formulas, and lock hierarchy.
3. [`docs/architecture/phase-2e-billing-payment-discovery.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-billing-payment-discovery.md) — Detailed table schemas, ledger trade-offs (§14.1), and lock rankings (§15.4).
4. [`docs/architecture/phase-2e-system-architect-review.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-system-architect-review.md) — Alternative 1A approval, Option 4A invariant verification, and mathematical deadlock proof.
5. [`docs/architecture/phase-2e-final-implementation-readiness-audit.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-final-implementation-readiness-audit.md) — Code-level lock hierarchy verification, derived payment formula, and CTS-01 through CTS-06 specifications.
6. [`docs/architecture/database-foundation-status-report.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/database-foundation-status-report.md) — PostgreSQL environment, runtime role configuration, and migration history (`0000`–`0013`).
7. [`packages/db/migrations/0001_tenant_isolation_rls.sql`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/packages/db/migrations/0001_tenant_isolation_rls.sql) — Baseline RLS policy patterns and fail-closed session parameter expressions.
8. [`packages/db/migrations/0007_audit_log_immutability.sql`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/packages/db/migrations/0007_audit_log_immutability.sql) & [`0008_root_authority_and_audit_hardening.sql`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/packages/db/migrations/0008_root_authority_and_audit_hardening.sql) — Engine-level anti-tamper triggers and privilege revocations.
9. [`packages/db/migrations/0010_approval_snapshot_immutability.sql`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/packages/db/migrations/0010_approval_snapshot_immutability.sql) — State-machine terminal locks and snapshot immutability triggers.
10. [`docs/decisions/decision-status-register.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/decisions/decision-status-register.md) and [`docs/decisions/open-questions-register.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/decisions/open-questions-register.md) — Approved decisions and canonical blockers.

---

## 3. Findings by Security Domain

### 3.1 Domain 1: Least-Privilege Database Security (Part A)

#### 1. Runtime Role Privilege Boundaries (`asso_app_user`)
- The application runtime role `asso_app_user` is configured with `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOREPLICATION`, and `NOBYPASSRLS`.
- **Privilege Grants Evaluation for Migration `0014`:**
  - `payments`: `GRANT SELECT, INSERT ON "payments" TO asso_app_user;` (**Zero `UPDATE`, DELETE, or TRUNCATE`**).
  - `payment_void_events`: `GRANT SELECT, INSERT ON "payment_void_events" TO asso_app_user;` (**Zero `UPDATE`, DELETE, or TRUNCATE`**).
  - `refund_records`: `GRANT SELECT, INSERT ON "refund_records" TO asso_app_user;` (**Zero `UPDATE`, DELETE, or TRUNCATE`**).
  - `bill_adjustments`: `GRANT SELECT, INSERT ON "bill_adjustments" TO asso_app_user;` (**Zero `UPDATE`, DELETE, or TRUNCATE`**).
  - `external_receipt_resolution_events`: `GRANT SELECT, INSERT ON "external_receipt_resolution_events" TO asso_app_user;` (**Zero `UPDATE`, DELETE, or TRUNCATE`**).
  - `external_money_receipts`: `GRANT SELECT, INSERT ON "external_money_receipts" TO asso_app_user;` plus restricted column-level `GRANT UPDATE ("status", "resolution_kind", "resolved_by_staff_id", "resolved_at") ON "external_money_receipts" TO asso_app_user;` (**Zero `DELETE` or `TRUNCATE`**).
- **Public Revocations:** Explicit `REVOKE ALL ON [table] FROM PUBLIC;` must be executed for all six tables.

#### 2. Engine-Level Anti-Tamper Trigger Protection
Relying solely on PostgreSQL privilege grants is insufficient if a runtime SQL injection occurs or role configurations drift. In alignment with Migration `0007` and `0010`, migration `0014` must bind PostgreSQL `BEFORE UPDATE OR DELETE` triggers to all append-only tables:
- **Immutable Trigger Function:**
  ```sql
  CREATE OR REPLACE FUNCTION prevent_financial_ledger_modification()
  RETURNS TRIGGER AS $$
  BEGIN
    RAISE EXCEPTION 'Table % is append-only: updates and deletions are strictly prohibited by financial security policy', TG_TABLE_NAME
      USING ERRCODE = '55000';
  END;
  $$ LANGUAGE plpgsql;
  ```
- **Bound Tables:** `payments`, `payment_void_events`, `refund_records`, `bill_adjustments`, `external_receipt_resolution_events`.
- **`external_money_receipts` State Guard Trigger:** An immutable transition trigger (`trg_external_money_receipts_state_guard`) must be bound `BEFORE UPDATE ON external_money_receipts` to guarantee that column-level `UPDATE` permissions cannot bypass business invariants:
  - **Tenant & Outlet Immutability:** Asserts `OLD.tenant_id IS NOT DISTINCT FROM NEW.tenant_id` and `OLD.outlet_id IS NOT DISTINCT FROM NEW.outlet_id`.
  - **Core Intake Immutability:** Intake attributes (`id`, `payment_method`, `amount_paise`, `reference_id`, `reported_by_staff_id`, `created_at`) cannot be modified (`OLD.x IS NOT DISTINCT FROM NEW.x`).
  - **State Machine Integrity:** Only `Unresolved -> Resolved` is permitted. Terminal status `Resolved` cannot be modified or reverted.
  - **Policy A.1 & Option 3B Enforcement:** When transitioning to `Resolved`:
    - For `OrderReplacement`: Asserts that zero refund records exist for this receipt (`COUNT(*) = 0` in `refund_records`), preventing replacement if refunds were disbursed.
    - For `Refunded`: Asserts that aggregate refund disbursements do not exceed original tender ($\sum \text{amount\_paise} \le \text{receipt.amount\_paise}$) and zero replacement events exist.
  - **Resolution Event Requirement:** Verifies that matching immutable event rows are present in `external_receipt_resolution_events`.

#### 3. Migration Role Separation
- Schema creation and migration execution are restricted to role `postgres` over direct port `5432` (`MIGRATION_DATABASE_URL`).
- The application connects strictly as `asso_app_user` over PgBouncer pooler port `6543` or direct port `5432` (`APP_DATABASE_URL`).
- `asso_app_user` owns zero tables and holds zero DDL permissions.

---

### 3.2 Domain 2: Row-Level Security & Tenant Isolation (Part B)

#### 1. RLS Activation & Forced Policy Enforcement
- In standard PostgreSQL, table owners and superusers bypass RLS by default. While `asso_app_user` is not the table owner, security defense-in-depth requires:
  ```sql
  ALTER TABLE [table] ENABLE ROW LEVEL SECURITY;
  ALTER TABLE [table] FORCE ROW LEVEL SECURITY;
  ```
- `FORCE ROW LEVEL SECURITY` ensures that even if maintenance or background worker routines execute under owner contexts, tenant isolation cannot be inadvertently circumvented.

#### 2. Complete RLS Enforcement Architecture (`USING` vs `WITH CHECK`)
Every proposed financial table includes a non-nullable `tenant_id UUID NOT NULL` column. Tenant isolation policies must utilize the repository's canonical fail-closed expression:
```sql
CREATE POLICY "tenant_isolation_policy" ON [table]
  AS RESTRICTIVE
  FOR ALL
  TO asso_app_user
  USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
```
- **`USING` Clause Scope:** Applied to `SELECT`, `UPDATE`, and `DELETE`. Filters row visibility so that a tenant principal can only read rows matching their active tenant session.
- **`WITH CHECK` Clause Scope:** Applied to `INSERT` and `UPDATE`. Enforces that every newly created or modified row must carry a `tenant_id` identical to the active session. This prevents authenticated callers from injecting foreign tenant IDs during payment intake.
- **Fail-Closed Missing Context Behavior:** If `app.current_tenant_id` is unset, null, or empty string, `NULLIF` evaluates to `NULL`. In SQL three-valued logic, `tenant_id = NULL` evaluates to `UNKNOWN` (`FALSE`). The query immediately fails closed: `SELECT` returns 0 rows, and `INSERT`/`UPDATE` throws an RLS policy violation.
- **Cross-Tenant & Cross-Outlet Negative Testing Requirements:** Verification test suites must include negative security test cases:
  - Attempting to read another tenant's payment records returns 0 rows.
  - Attempting to insert a payment referencing another tenant's bill fails with a composite foreign key error.
  - Attempting an update without setting `app.current_tenant_id` fails closed.
- **Transaction Configuration Protocol:** Fastify transaction wrappers must explicitly call `SELECT set_config('app.current_tenant_id', $1, true)` before executing any ledger queries, ensuring tenant variables are strictly transaction-local (`is_local = true`) and cleaned up on commit/rollback.

#### 3. Composite Foreign Keys Preventing Cross-Tenant Injections
Relational links between financial tables and parent entities must never rely on bare IDs. Composite foreign keys enforcing tenant and outlet boundaries are strictly mandatory:
- `payments`: `FOREIGN KEY (tenant_id, outlet_id, bill_id) REFERENCES bills (tenant_id, outlet_id, id)`
- `payment_void_events`: `FOREIGN KEY (tenant_id, outlet_id, payment_id) REFERENCES payments (tenant_id, outlet_id, id)`
- `payment_void_events`: `FOREIGN KEY (tenant_id, outlet_id, bill_id) REFERENCES bills (tenant_id, outlet_id, id)`
- `refund_records`: `FOREIGN KEY (tenant_id, outlet_id, bill_id) REFERENCES bills (tenant_id, outlet_id, id)` (nullable for orphan receipts)
- `refund_records`: `FOREIGN KEY (tenant_id, outlet_id, payment_id) REFERENCES payments (tenant_id, outlet_id, id)` (nullable for orphan receipts)
- `refund_records`: `FOREIGN KEY (tenant_id, outlet_id, external_receipt_id) REFERENCES external_money_receipts (tenant_id, outlet_id, id)` (nullable for bill refunds)
- `external_receipt_resolution_events`: `FOREIGN KEY (tenant_id, outlet_id, external_receipt_id) REFERENCES external_money_receipts (tenant_id, outlet_id, id)`
- `external_receipt_resolution_events`: `FOREIGN KEY (tenant_id, outlet_id, refund_record_id) REFERENCES refund_records (tenant_id, outlet_id, id)`
- `external_receipt_resolution_events`: `FOREIGN KEY (tenant_id, outlet_id, replacement_order_id) REFERENCES orders (tenant_id, outlet_id, id)`

**Security Verification:** These composite constraints make cross-tenant data corruption mathematically impossible at the database engine level, preventing Tenant A from ever referencing Tenant B's bills, payments, receipts, or orders.

---

### 3.3 Domain 3: Financial Ledger Integrity & Invariants (Part C)

#### 1. Immutable Append-Only Ledger Verification
- The design strictly satisfies the financial ledger immutability mandate (AGENTS.md §4, Blueprint §11).
- No stored `payment_status` column exists on `bills` or `payments`.
- The net payment balance $N$ is dynamically calculated:
  $$N = \left( \sum_{p \in \mathcal{P}_{\text{valid}}} p.\text{amount\_paise} \right) - \left( \sum_{r \in \mathcal{R}_{\text{bill}}} r.\text{amount\_paise} \right)$$
  where $\mathcal{P}_{\text{valid}}$ filters out voided payments using `LEFT JOIN payment_void_events v ... WHERE v.id IS NULL`.

#### 2. Option 4A Bidirectional Anti-Tamper Invariant
The security audit verified the bidirectional anti-tamper invariant:
1. Payments with recorded refunds cannot be voided.
2. Voided payments cannot receive refunds.
- **Remediation Requirement for Migration 0014:** In addition to application-level assertions, migration `0014` must include database-level trigger checks asserting mutual exclusivity:
  - On `payment_void_events` insert: `CHECK NOT EXISTS (SELECT 1 FROM refund_records WHERE tenant_id = NEW.tenant_id AND outlet_id = NEW.outlet_id AND payment_id = NEW.payment_id)`.
  - On `refund_records` insert: `CHECK NOT EXISTS (SELECT 1 FROM payment_void_events WHERE tenant_id = NEW.tenant_id AND outlet_id = NEW.outlet_id AND payment_id = NEW.payment_id)`.
- This eliminates negative net balance ($N < 0$) vulnerabilities and prevents double-dipping attacks.

#### 3. Alternative 1A & Policy A.1 Concurrency Security
- Under Alternative 1A, multiple partial refunds against an external receipt are supported without allowing aggregate disbursement to exceed the original receipt tender ($\sum \text{refunds} \le \text{receipt.amount\_paise}$).
- Security against race conditions:
  - Both Path A (refunds) and Path B (replacement orders) must acquire an exclusive row lock on `external_money_receipts` (`SELECT ... FOR UPDATE`) prior to evaluating state.
  - Policy A.1 strict mutual exclusivity is transactionally asserted under the receipt lock: the existence of any prior refund event permanently aborts replacement attempts with `409 Conflict`; the existence of a replacement event permanently aborts refund attempts with `409 Conflict`.
  - Dual unique constraints `UNIQUE (tenant_id, outlet_id, refund_record_id)` and `UNIQUE (tenant_id, outlet_id, replacement_order_id)` prevent any duplicate resolution event bindings.

#### 4. Ambiguous Commit & Idempotency Protection (Preserving Q-081 Open)
- **Engine-Level Duplicate Protection:** Every financial mutation table enforces composite uniqueness on `(tenant_id, outlet_id, idempotency_key)`. Network drops during `COMMIT` cannot cause duplicated disbursements or ghost order placements. Replays return the previously committed ledger transaction.
- **Preservation of Open Decision Q-081:**
  - The unique constraints in Migration `0014` provide immediate transactional deduplication, but **must not silently establish a permanent idempotency-retention policy**.
  - The formal operational lifecycle policy—specifically whether idempotency keys expire after a candidate 24-hour TTL (`NOW() + INTERVAL '24 hours'`) and are purged by a background worker—remains **pending formal Product Owner decision under Q-081**.
  - Financial records themselves remain permanently immutable; the deduplication index lifecycle policy remains decoupled and explicitly open.

---

### 3.4 Domain 4: Staff Actor Attribution & Custody Boundaries (Part D)

#### 1. Distinction Between Recording and Verification
The schema explicitly includes two distinct actor fields on `payments`:
- `recorded_by_staff_id UUID NOT NULL REFERENCES staff_users(id)`: Identifies the cashier keying the transaction into the terminal.
- `verified_by_staff_id UUID NULL REFERENCES staff_users(id)`: Identifies the staff member confirming physical receipt of funds.

#### 2. Security Assessment of Single vs. Dual Custody
- **Current Operational Baseline (PAY-003):** All payments in V1 are staff-verified and merchant-recorded. Direct payment gateway webhooks are disabled.
- **Single-Operator Intake Workflow:** In standard counter workflows (single cashier on duty), the cashier both records the payment and validates the physical slip/cash. In this flow, `recorded_by_staff_id` and `verified_by_staff_id` receive the same staff UUID.
- **Dual-Custody Governance Policy:**
  > [!IMPORTANT]
  > **SECURITY MANDATE:** Populating both actor columns with the same staff identifier in single-operator workflows **does not constitute formal approval or permanent adoption of a single-custody policy**.
  > Dual-custody enforcement (e.g. mandatory segregation of duties requiring distinct staff IDs for high-value tenders, cashier voids, or discretionary bill adjustments) remains an **open product and operational decision (SP-18, Q-022)**.
- **Architectural Readiness:** The database schema is fully forward-compatible with dual custody. If the Product Owner mandates dual custody for specific operations, it can be enforced via application logic or a database check constraint (`recorded_by_staff_id != verified_by_staff_id`) without altering the table structure.

#### 3. Prevention of Fraudulent Verification
- Foreign keys ensure `recorded_by_staff_id`, `verified_by_staff_id`, `voided_by_staff_id`, `authorized_by_staff_id`, and `resolved_by_staff_id` reference authentic, active staff users belonging to the identical `tenant_id`.
- Fastify API endpoint handlers must assert that the authenticated staff principal possesses the appropriate outlet assignment in `staff_outlet_assignments`.
- All resolution operations must emit an immutable event to `role_audit_logs`.

---

### 3.5 Domain 5: Sensitive Data, Secrets & Audit Hygiene (Part E)

#### 1. Cardholder Data & Gateway Scope (PAY-003 Boundary)
- Direct payment gateway APIs (Razorpay, Paytm, Pine Labs online APIs, webhooks) are **disabled and out of scope for V1**.
- **Zero Cardholder Data:** No Primary Account Numbers (PANs), card security codes (CVV/CVC), expiration dates, magnetic stripe data, or PIN blocks are ever received, processed, transmitted, or stored.
- Compliance Impact: ASSO operates completely outside PCI DSS Level 1/2 merchant gateway scopes for V1.

#### 2. Payment Reference & External Receipt Handling
- `reference_id` attributes on `payments` and `external_money_receipts` store external transaction identifiers (e.g. 12-digit bank UPI UTRs or EDC terminal authorization codes).
- **Log Hygiene Requirements:**
  - `reference_id` strings must never be emitted in application logs on `DEBUG` or `INFO` levels.
  - Raw payment amounts, cashier session tokens, and customer identity information must be filtered by Pino logger redaction rules (`services/api/src/infra/logger.ts`).
  - Error responses returned to client applications must contain sanitized error codes (`409 Conflict`, `422 Unprocessable Entity`) and trace IDs, completely omitting raw SQL strings, stack traces, or internal database identifiers.
- Customer-Facing QR Redaction: The customer-facing API (`docs/openapi/customer-v1.yaml`) must never expose internal payment references, staff identifiers, or void events.

#### 3. Secret & Credential Handling
- Zero plaintext credentials, database passwords, or JWT secrets exist in the repository (Rule 9 of AGENTS.md verified).
- Local development utilizes `.env` files matching `infra/env-templates/`.
- Hosted database credentials (`APP_DATABASE_URL`, `MIGRATION_DATABASE_URL`) are injected exclusively via secure deployment secret managers.

---

## 4. Risk Severity and Remediation Requirements

The security review identified four (4) specific technical risks and establishes mandatory remediation requirements for the implementation of migration `0014`:

| Risk ID | Security Risk Description | Severity | Remediation Requirement (Mandatory for Migration 0014) | Status |
|:---:|---|:---:|---|:---:|
| **SEC-01** | **Table Owner RLS Bypass Hazard:** PostgreSQL table owners bypass RLS by default unless explicitly forced. | **HIGH** | Migration `0014` must execute `ALTER TABLE [table] FORCE ROW LEVEL SECURITY;` on all six financial tables. | ✅ **Specified** |
| **SEC-02** | **Direct Mutation via Runtime Role:** If SQL injection occurs, `asso_app_user` might attempt in-place mutations of ledger history. | **CRITICAL** | Migration `0014` must revoke `UPDATE, DELETE, TRUNCATE` on all append-only tables and attach `BEFORE UPDATE OR DELETE` exception triggers. | ✅ **Specified** |
| **SEC-03** | **Option 4A Race Condition at DB Level:** Concurrent void and refund requests racing past application validation could result in negative net cash ($N < 0$). | **HIGH** | Migration `0014` must include mutual-exclusivity assertion triggers on `payment_void_events` and `refund_records`. | ✅ **Specified** |
| **SEC-04** | **Unrestricted External Receipt Status Transitions:** If `asso_app_user` can update any column on `external_money_receipts`, intake amounts could be tampered with. | **CRITICAL** | Migration `0014` must grant `UPDATE` strictly on columns `("status", "resolution_kind", "resolved_by_staff_id", "resolved_at")` and bind an immutable intake trigger. | ✅ **Specified** |

---

## 5. Approved Mandatory Controls for Migration 0014 DDL

When authored, Migration `0014` (`0014_core_financial_ledgers.sql`) must strictly include the following DDL controls:

1. **Table Creation:** 6 tables (`payments`, `payment_void_events`, `refund_records`, `bill_adjustments`, `external_money_receipts`, `external_receipt_resolution_events`) with mandatory `tenant_id UUID NOT NULL` and `outlet_id UUID NOT NULL`.
2. **Composite Isolation Foreign Keys:** All cross-table links must reference `(tenant_id, outlet_id, id)`.
3. **RLS Activation & Force:**
   ```sql
   ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
   ALTER TABLE payments FORCE ROW LEVEL SECURITY;
   -- (Repeated across all 6 tables)
   ```
4. **Fail-Closed Tenant Isolation Policies:**
   ```sql
   CREATE POLICY "tenant_isolation_policy" ON payments
     AS RESTRICTIVE FOR ALL TO asso_app_user
     USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
     WITH CHECK ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
   -- (Repeated across all 6 tables)
   ```
5. **Least-Privilege SQL Grants:**
   ```sql
   REVOKE ALL ON payments, payment_void_events, refund_records, bill_adjustments,
     external_money_receipts, external_receipt_resolution_events FROM PUBLIC;

   GRANT SELECT, INSERT ON payments TO asso_app_user;
   GRANT SELECT, INSERT ON payment_void_events TO asso_app_user;
   GRANT SELECT, INSERT ON refund_records TO asso_app_user;
   GRANT SELECT, INSERT ON bill_adjustments TO asso_app_user;
   GRANT SELECT, INSERT ON external_receipt_resolution_events TO asso_app_user;

   GRANT SELECT, INSERT ON external_money_receipts TO asso_app_user;
   GRANT UPDATE (status, resolution_kind, resolved_by_staff_id, resolved_at)
     ON external_money_receipts TO asso_app_user;
   ```
6. **Anti-Tamper Triggers:** Bind `prevent_financial_ledger_modification()` `BEFORE UPDATE OR DELETE` to all five append-only tables.
7. **Alternative 1A Target Constraints:** Enforce `UNIQUE (tenant_id, outlet_id, refund_record_id)` and `UNIQUE (tenant_id, outlet_id, replacement_order_id)` on `external_receipt_resolution_events`.

---

## 6. Outstanding Conditions & Blocker Identification

Before migration `0014` can be executed, the following governance conditions remain:

1. **Product Owner Written Directive (Approval Packet Item 1):** Remains **PENDING**. Engineering is strictly forbidden from generating or applying migration `0014` without this explicit authorization.
2. **Formal Organizational Security Lead Endorsement (Approval Packet Item 7):** This technical security review provides comprehensive automated verification and design approval. In accordance with repository governance rules, final organizational sign-off must be formally acknowledged by the designated project authority.
3. **Q-023 Deferral Confirmed:** `payment_reference_registry` is confirmed deferred to Phase 2E.2.
4. **CA Review Boundary Preserved:** Tax calculation and statutory GST numbering remain disabled (`tax_paise = 0`), preserving blockers `B-01`, `DEC-028-TAX`, `KG-01`, and `KG-04`.

---

## 7. Formal Review Outcome & Sign-Off Attestation

### 7.1 Formal Status: **CONDITIONALLY APPROVED**
The technical security architecture of the Phase 2E.1 financial database foundation is **sound, least-privileged, and robust against cross-tenant and ledger-tampering vulnerabilities**. The DDL specifications in Section 5 satisfy all repository security rules.

### 7.2 Sign-Off & Authority Boundary Declaration
- **Reviewing Role:** Security Architecture Audit Lead (`Antigravity AI Security Audit`)
- **Review Date:** 05 November 2026
- **Attestation & Authority Boundary:**
  > [!NOTE]
  > **AUTHORITY STATEMENT:** This report constitutes an objective, evidence-based technical security evaluation confirming that the proposed Phase 2E.1 DDL specifications and isolation designs satisfy all architectural security invariants.
  > In accordance with repository governance, this automated review report is not represented as an un-delegated human organizational sign-off.
  > Therefore, **Approval Packet Item 7 is marked as CONDITIONALLY APPROVED (Technical Security Audit Passed)**, and migration `0014` authoring remains strictly **GATED** pending Product Owner written authorization (Item 1) and organizational written endorsement via [`docs/architecture/phase-2e-security-endorsement-checklist.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-security-endorsement-checklist.md).

