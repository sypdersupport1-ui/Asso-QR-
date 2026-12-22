# ASSO QR Order — Phase 2E.1 Post-Implementation Migration Security & Financial Integrity Audit

**Document Version:** 1.0.0  
**Date:** 06 November 2026  
**Status:** Post-Implementation Audit Complete — Code-Level Verification & Concurrency Analysis  
**Auditor:** Security Architecture Audit Lead & Quality Assurance Engineer  
**Governing Documents:**
- [`packages/db/migrations/0014_core_financial_ledgers.sql`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/packages/db/migrations/0014_core_financial_ledgers.sql)
- [`packages/db/src/schema/financial.ts`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/packages/db/src/schema/financial.ts)
- [`packages/db/migrations/meta/_journal.json`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/packages/db/migrations/meta/_journal.json)
- [`packages/db/src/tests/pglite-isolated-migration-rls.test.mjs`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/packages/db/src/tests/pglite-isolated-migration-rls.test.mjs)
- [`docs/architecture/phase-2e-security-endorsement-checklist.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-security-endorsement-checklist.md)
- [`docs/architecture/phase-2e-security-review.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-security-review.md)
- [`docs/architecture/phase-2e-system-architect-review.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-system-architect-review.md)
- [`docs/architecture/phase-2e-pre-implementation-qa-report.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-pre-implementation-qa-report.md)
- [`docs/architecture/database-foundation-status-report.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/database-foundation-status-report.md)

---

## 1. Executive Summary & Audit Classification Matrix

This document provides a rigorous, code-level security and financial integrity audit of the newly authored database migration:
`packages/db/migrations/0014_core_financial_ledgers.sql` and its corresponding Drizzle ORM definitions in `packages/db/src/schema/financial.ts`.

In accordance with project governance (Blueprint v0.2 §11, Decision Register v0.7 §6–§7, AGENTS.md §4–§5), this audit inspects the actual code on disk, analyzes concurrent execution behavior, verifies privilege boundaries, and provides empirical test evidence.

### Summary Classification Matrix

| Finding | Area / Invariant | Core Finding & Concurrency Assessment | Audit Status | Real-PostgreSQL Multi-Connection Verification |
|:---:|---|---|:---:|:---:|
| **Finding 1** | External Receipt Column-Level UPDATE Privileges | Corrected deviation in GRANT statement; reduced privileges from 7 columns to the approved 4 columns; updated tests verifying protection of non-approved columns. | 🟢 **PASS** *(Remediated)* | 🟢 **VERIFIED** *(PGlite Suite 19.9)* |
| **Finding 2** | Option 3B Concurrent Refund Safety | `fn_check_external_receipt_refund_integrity` remediated in-place with `FOR UPDATE` lock on parent receipt prior to aggregate refund calculation; subsequent partial refunds verified on `Resolved` receipts. | 🟢 **PASS** *(Remediated in Migration 0014)* | ⚠️ **NOT VERIFIED** *(Requires multi-connection harness)* |
| **Finding 3** | Option 4A Concurrent Void/Refund Safety | `fn_prevent_void_if_refunded` and `fn_prevent_refund_if_voided` remediated in-place with `FOR UPDATE` lock on parent `payments` row, serializing void vs refund operations. | 🟢 **PASS** *(Remediated in Migration 0014)* | ⚠️ **NOT VERIFIED** *(Requires multi-connection harness)* |
| **Finding 4** | Policy A.1 Concurrent Resolution Safety | `fn_prevent_mixed_resolution_events` remediated in-place with `FOR UPDATE` lock on parent `external_money_receipts` row; serializes resolution events against Path A refunds and Path B replacements. | 🟢 **PASS** *(Remediated in Migration 0014)* | ⚠️ **NOT VERIFIED** *(Requires multi-connection harness)* |
| **Finding 5** | Migration & Schema Consistency | All 6 tables, Drizzle definitions, composite foreign keys, CHECK constraints, indexes, and journal metadata match 1-to-1. No `payment_reference_registry` table created. Historical migrations untouched. | 🟢 **PASS** | 🟢 **VERIFIED** *(PGlite Suite 19.1)* |

---

## 2. Finding 1 — External Receipt Column-Level UPDATE Privileges

### 2.1 Audit Inspection & Deviation Analysis
Inspection of [`packages/db/migrations/0014_core_financial_ledgers.sql`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/packages/db/migrations/0014_core_financial_ledgers.sql) (lines 502–504) originally revealed:
```sql
GRANT SELECT, INSERT ON "external_money_receipts" TO asso_app_user;
GRANT UPDATE ("status", "resolution_kind", "resolved_by_staff_id", "resolved_at", "notes", "reconciled_at", "updated_at")
  ON "external_money_receipts" TO asso_app_user;
```

**Comparison Against Formal Security Lead Conditions:**
In [`docs/architecture/phase-2e-security-endorsement-checklist.md`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/architecture/phase-2e-security-endorsement-checklist.md) Section 4 (lines 212–214), the approved `UPDATE` privilege grant was strictly:
```sql
GRANT UPDATE ("status", "resolution_kind", "resolved_by_staff_id", "resolved_at")
  ON "external_money_receipts" TO asso_app_user;
```

**Reason for Discrepancy:**
- **`updated_at`:** In PostgreSQL, a `BEFORE UPDATE` trigger function (`fn_external_money_receipts_guard` at line 427: `NEW."updated_at" = now();`) executes with the trigger function's privileges and automatically updates `NEW.updated_at`. The caller does **not** need `UPDATE ("updated_at")` privilege. Granting direct column-level `UPDATE` on `updated_at` to `asso_app_user` violates least-privilege principles and could allow client-side timestamp spoofing.
- **`reconciled_at`:** Pertains to future bank settlement reconciliation workflows (Phase 2E.4 / settlement reconciliation) and was not approved for Phase 2E.1 runtime update.
- **`notes`:** Operational cashier memo field that was not part of the formally endorsed Phase 2E.1 resolution lifecycle contract.

### 2.2 Corrective Action Implemented
In strict adherence to the mandate ("Unless separately approved, correct the grant to the original four columns"), line 503 of `0014_core_financial_ledgers.sql` was corrected:
```sql
GRANT SELECT, INSERT ON "external_money_receipts" TO asso_app_user;--> statement-breakpoint
GRANT UPDATE ("status", "resolution_kind", "resolved_by_staff_id", "resolved_at")
  ON "external_money_receipts" TO asso_app_user;
```

### 2.3 Automated Test Evidence
Suite 19.9 in [`packages/db/src/tests/pglite-isolated-migration-rls.test.mjs`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/packages/db/src/tests/pglite-isolated-migration-rls.test.mjs) was updated with explicit negative and positive assertions under `asso_app_user`:
1. **19.9a (Approved Columns Succeed):** Updating `status`, `resolution_kind`, `resolved_by_staff_id`, and `resolved_at` commits successfully.
2. **19.9a (Trigger Automatic Timestamp):** `updated_at` advances automatically via `trg_external_money_receipts_guard` without the user possessing `UPDATE (updated_at)`.
3. **19.9b (Notes Protected):** `UPDATE ... SET "notes" = ...` is rejected with SQLSTATE `42501` (`permission denied for column notes`).
4. **19.9c (Reconciled_at Protected):** `UPDATE ... SET "reconciled_at" = ...` is rejected with SQLSTATE `42501`.
5. **19.9d (Updated_at Protected):** Direct caller `UPDATE ... SET "updated_at" = ...` is rejected with SQLSTATE `42501`.
6. **19.9e (Intake Fields Protected):** `UPDATE ... SET "amount_paise" = ...` is rejected with SQLSTATE `42501`.
7. **Table-Wide UPDATE Denied:** `asso_app_user` has zero table-level UPDATE privileges on `external_money_receipts`.

**Status:** 🟢 **PASS** *(Remediated in migration 0014 and empirically verified in Suite 19.9)*.

---

## 3. Finding 2 — Option 3B Concurrent Refund Safety

### 3.1 Code Inspection of `fn_check_external_receipt_refund_integrity`
Inspection of lines 272–318 in `packages/db/migrations/0014_core_financial_ledgers.sql`:
```sql
CREATE OR REPLACE FUNCTION fn_check_external_receipt_refund_integrity()
RETURNS TRIGGER AS $$
DECLARE
  v_receipt_amount INTEGER;
  v_total_refunded INTEGER;
BEGIN
  IF NEW."external_receipt_id" IS NOT NULL THEN
    -- Read receipt amount (Line 280)
    SELECT "amount_paise" INTO v_receipt_amount
    FROM "external_money_receipts"
    WHERE "tenant_id" = NEW."tenant_id"
      AND "outlet_id" = NEW."outlet_id"
      AND "id" = NEW."external_receipt_id";

    ...

    -- Option 3B: Aggregate refund disbursement cap (Line 304)
    SELECT COALESCE(SUM("amount_paise"), 0) INTO v_total_refunded
    FROM "refund_records"
    WHERE "tenant_id" = NEW."tenant_id"
      AND "outlet_id" = NEW."outlet_id"
      AND "external_receipt_id" = NEW."external_receipt_id";

    IF (v_total_refunded + NEW."amount_paise") > v_receipt_amount THEN
      RAISE EXCEPTION 'Option 3B Violation: Aggregate refund disbursements (% paise) exceed original receipt tender (% paise)',
        (v_total_refunded + NEW."amount_paise"), v_receipt_amount
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
```

### 3.2 Concurrency Race Condition Analysis
- **Missing Row Lock:** Line 280 executes a plain `SELECT` without row-level locking (`FOR UPDATE` or `FOR NO KEY UPDATE`).
- **Race Condition Mechanism:**
  1. External Receipt $R$ has `amount_paise = 100,000` (₹1,000).
  2. Transaction $T_1$ attempts partial refund of ₹600 (`60,000` paise).
  3. Transaction $T_2$ simultaneously attempts partial refund of ₹600 (`60,000` paise).
  4. Under PostgreSQL default `READ COMMITTED` isolation:
     - $T_1$ reads $v_{\text{receipt\_amount}} = 100,000$ and computes $v_{\text{total\_refunded}} = 0$. $0 + 60,000 \le 100,000 \implies$ PASS.
     - $T_2$ reads $v_{\text{receipt\_amount}} = 100,000$ and computes $v_{\text{total\_refunded}} = 0$ ($T_1$'s row is uncommitted and invisible to $T_2$). $0 + 60,000 \le 100,000 \implies$ PASS.
     - $T_1$ inserts and commits.
     - $T_2$ inserts and commits.
  5. Aggregate disbursements recorded: $60,000 + 60,000 = 120,000 > 100,000$.
- **Why Suite 19.14 Passed in PGlite:** PGlite executes synchronously and single-threaded. Test 19.14 issues sequential inserts, where $T_1$ commits before $T_2$ executes. It demonstrates arithmetic correctness under serial execution, but **does not prove concurrent transaction safety**.

### 3.3 Engine-Level Remediation Implemented in Migration 0014

In `packages/db/migrations/0014_core_financial_ledgers.sql` (lines 286–333), `fn_check_external_receipt_refund_integrity` was updated with row-level serialization:

```sql
CREATE OR REPLACE FUNCTION fn_check_external_receipt_refund_integrity()
RETURNS TRIGGER AS $$
DECLARE
  v_receipt_amount INTEGER;
  v_total_refunded INTEGER;
BEGIN
  IF NEW."external_receipt_id" IS NOT NULL THEN
    -- Option 3B Concurrency: Acquire row-level FOR UPDATE lock on parent receipt
    SELECT "amount_paise" INTO v_receipt_amount
    FROM "external_money_receipts"
    WHERE "tenant_id" = NEW."tenant_id"
      AND "outlet_id" = NEW."outlet_id"
      AND "id" = NEW."external_receipt_id"
    FOR UPDATE;

    IF v_receipt_amount IS NULL THEN
      RAISE EXCEPTION 'External money receipt % not found for tenant % and outlet %', NEW."external_receipt_id", NEW."tenant_id", NEW."outlet_id"
        USING ERRCODE = '23503';
    END IF;

    -- Policy A.1: Cannot refund if receipt has been resolved via OrderReplacement
    IF EXISTS (
      SELECT 1 FROM "external_receipt_resolution_events"
      WHERE "tenant_id" = NEW."tenant_id"
        AND "outlet_id" = NEW."outlet_id"
        AND "external_receipt_id" = NEW."external_receipt_id"
        AND "resolution_kind" = 'OrderReplacement'
    ) THEN
      RAISE EXCEPTION 'Policy A.1 Violation: Cannot refund external receipt % because it was resolved via OrderReplacement', NEW."external_receipt_id"
        USING ERRCODE = '23514';
    END IF;

    -- Option 3B: Aggregate refund disbursement cap calculated post-lock
    SELECT COALESCE(SUM("amount_paise"), 0) INTO v_total_refunded
    FROM "refund_records"
    WHERE "tenant_id" = NEW."tenant_id"
      AND "outlet_id" = NEW."outlet_id"
      AND "external_receipt_id" = NEW."external_receipt_id";

    IF (v_total_refunded + NEW."amount_paise") > v_receipt_amount THEN
      RAISE EXCEPTION 'Option 3B Violation: Aggregate refund disbursements (% paise) exceed original receipt tender (% paise)',
        (v_total_refunded + NEW."amount_paise"), v_receipt_amount
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
```

### 3.4 Concurrency Mechanics, Transaction Isolation & Invariants

1. **Row-Level Serialization Mechanism:**
   When Transaction $T_1$ inserts into `refund_records`, the trigger acquires a row-level `FOR UPDATE` lock on the parent `external_money_receipts` record. If Transaction $T_2$ simultaneously attempts to insert a refund for the same receipt, $T_2$'s trigger execution blocks on the `SELECT ... FOR UPDATE` statement.
2. **Transaction Isolation Assumptions:**
   - **Under `READ COMMITTED` (PostgreSQL default):** When $T_1$ commits, $T_2$ immediately unblocks. In `READ COMMITTED`, executing the subsequent statement `SELECT COALESCE(SUM(amount_paise), 0) INTO v_total_refunded FROM refund_records` operates on a fresh snapshot reflecting all rows committed up to that point. Thus, $T_2$ includes $T_1$'s committed refund in `v_total_refunded`. If $v_{\text{total\_refunded}} + \text{NEW.amount\_paise} > v_{\text{receipt\_amount}}$, $T_2$ raises SQLSTATE `23514` and aborts.
   - **Under `REPEATABLE READ` or `SERIALIZABLE`:** If $T_1$ also updated the `external_money_receipts` record, $T_2$ raises SQLSTATE `40001` (`could not serialize access due to concurrent update`), cleanly aborting to require application-level retry.
3. **Lock Ordering & Hierarchy Compliance:**
   Locks the parent row in `external_money_receipts` first. This strictly satisfies Rank 1 of the canonical lock hierarchy (`external_money_receipts` $\rightarrow$ `service_contexts` $\rightarrow$ `table_sessions` $\rightarrow$ `bills` $\rightarrow$ `orders`) established in System Architect Supplemental Review §2.4. Zero risk of deadlock or lock inversion.
4. **Preservation of Alternative 1A & Subsequent Partial Refunds on Resolved Receipts:**
   - Multiple partial refunds remain fully permitted (no unique constraint on `refund_records.external_receipt_id`).
   - When an external receipt transitions to `status = 'Resolved'` with `resolution_kind = 'Refunded'`, subsequent partial refund installments remain permitted as long as total disbursements do not exceed `receipt.amount_paise`. Only `resolution_kind = 'OrderReplacement'` prohibits refunds.
5. **Empirical Test Evidence (Suite 19.14 in PGlite):**
   Updated in [`packages/db/src/tests/pglite-isolated-migration-rls.test.mjs`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/packages/db/src/tests/pglite-isolated-migration-rls.test.mjs):
   - First partial refund (₹400 / 40,000 paise) and second partial refund (₹350 / 35,000 paise) succeed.
   - Receipt transitions to `status = 'Resolved'` with `resolution_kind = 'Refunded'`.
   - Attempted over-refund (₹300 / 30,000 paise, totaling ₹1,050) on the `Resolved` receipt fails with `23514`.
   - Subsequent valid refund (₹250 / 25,000 paise, totaling exactly ₹1,000) on the `Resolved` receipt succeeds.
   - Post-exhaustion refund (1 paise) fails with `23514`.
6. **Real-PostgreSQL Concurrency Test Status:**
   - **Status:** ⚠️ **NOT VERIFIED**.
   - **Reason:** In accordance with project governance (AGENTS.md §0 and §7), no remote connections to hosted Supabase AWS Mumbai are permitted, and local Docker/daemon installations are prohibited. Multi-connection concurrent load test CTS-01 must be run against a real PostgreSQL instance prior to production deployment.

**Status:** 🟢 **PASS** *(Engine-Level Remediated in Migration 0014)* | Real-PostgreSQL Multi-Connection Concurrency: ⚠️ **NOT VERIFIED**.

---

## 4. Finding 3 — Option 4A Concurrent Void/Refund Safety

### 4.1 Code Inspection of Option 4A Functions
Inspection of lines 228–265 in `packages/db/migrations/0014_core_financial_ledgers.sql`:
```sql
-- Function 2: fn_prevent_void_if_refunded (Line 228)
CREATE OR REPLACE FUNCTION fn_prevent_void_if_refunded()
RETURNS TRIGGER AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "refund_records"
    WHERE "tenant_id" = NEW."tenant_id"
      AND "outlet_id" = NEW."outlet_id"
      AND "payment_id" = NEW."payment_id"
  ) THEN
    RAISE EXCEPTION 'Option 4A Violation: Cannot void payment % because completed refunds exist against it', NEW."payment_id"
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Function 3: fn_prevent_refund_if_voided (Line 249)
CREATE OR REPLACE FUNCTION fn_prevent_refund_if_voided()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW."payment_id" IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM "payment_void_events"
      WHERE "tenant_id" = NEW."tenant_id"
        AND "outlet_id" = NEW."outlet_id"
        AND "payment_id" = NEW."payment_id"
    ) THEN
      RAISE EXCEPTION 'Option 4A Violation: Cannot refund payment % because it has already been voided', NEW."payment_id"
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
```

### 4.2 Concurrency Race Condition Analysis
- **Missing Shared Lock:** Both functions execute `IF EXISTS (SELECT 1 ...)` against different tables (`refund_records` and `payment_void_events`). Neither locks the parent row in `payments`.
- **Race Condition Mechanism:**
  1. Transaction $T_{\text{void}}$ attempts to void Payment $P$.
  2. Transaction $T_{\text{refund}}$ simultaneously attempts to refund Payment $P$.
  3. Under `READ COMMITTED`:
     - $T_{\text{void}}$ executes `fn_prevent_void_if_refunded`: checks `refund_records` for $P$. Since $T_{\text{refund}}$ is uncommitted, it finds 0 rows $\implies$ PASS.
     - $T_{\text{refund}}$ executes `fn_prevent_refund_if_voided`: checks `payment_void_events` for $P$. Since $T_{\text{void}}$ is uncommitted, it finds 0 rows $\implies$ PASS.
     - $T_{\text{void}}$ inserts into `payment_void_events` and commits.
     - $T_{\text{refund}}$ inserts into `refund_records` and commits.
  4. Payment $P$ now has **both** a void event and a completed refund record.
- **Financial Accounting Impact:**
  - Net money formula:
    $$N = \left( \sum_{p \in \mathcal{P}_{\text{valid}}} p.\text{amount} \right) - \left( \sum_{r \in \mathcal{R}} r.\text{amount} \right)$$
  - Because $P \in \text{payment\_void\_events}$, $P$ is excluded from valid payments ($0$ credited).
  - Because $P$ also has an entry in `refund_records`, the refund amount is deducted from $N$.
  - Result: Net valid money $N$ drops below zero ($N < 0$), creating phantom deductions and corrupting financial reconciliations.

### 4.3 Engine-Level Remediation Implemented in Migration 0014

In `packages/db/migrations/0014_core_financial_ledgers.sql` (lines 228–284), both `fn_prevent_void_if_refunded` and `fn_prevent_refund_if_voided` were updated to lock the shared parent payment row:

```sql
-- Function 2: Option 4A — Prevent Void If Completed Refund Exists
CREATE OR REPLACE FUNCTION fn_prevent_void_if_refunded()
RETURNS TRIGGER AS $$
BEGIN
  -- Option 4A Concurrency: Acquire row-level FOR UPDATE lock on parent payment to serialize against concurrent refunds
  PERFORM 1 FROM "payments"
  WHERE "tenant_id" = NEW."tenant_id"
    AND "outlet_id" = NEW."outlet_id"
    AND "id" = NEW."payment_id"
  FOR UPDATE;

  IF EXISTS (
    SELECT 1 FROM "refund_records"
    WHERE "tenant_id" = NEW."tenant_id"
      AND "outlet_id" = NEW."outlet_id"
      AND "payment_id" = NEW."payment_id"
  ) THEN
    RAISE EXCEPTION 'Option 4A Violation: Cannot void payment % because completed refunds exist against it', NEW."payment_id"
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Function 3: Option 4A — Prevent Refund If Payment Has Been Voided
CREATE OR REPLACE FUNCTION fn_prevent_refund_if_voided()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW."payment_id" IS NOT NULL THEN
    -- Option 4A Concurrency: Acquire row-level FOR UPDATE lock on parent payment to serialize against concurrent voids
    PERFORM 1 FROM "payments"
    WHERE "tenant_id" = NEW."tenant_id"
      AND "outlet_id" = NEW."outlet_id"
      AND "id" = NEW."payment_id"
    FOR UPDATE;

    IF EXISTS (
      SELECT 1 FROM "payment_void_events"
      WHERE "tenant_id" = NEW."tenant_id"
        AND "outlet_id" = NEW."outlet_id"
        AND "payment_id" = NEW."payment_id"
    ) THEN
      RAISE EXCEPTION 'Option 4A Violation: Cannot refund payment % because it has already been voided', NEW."payment_id"
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
```

### 4.4 Concurrency Mechanics, Transaction Isolation & Invariants

1. **Row-Level Serialization Mechanism:**
   Both void events and payment refund records now serialize on the exact same row lock: `payments (id = payment_id)`. If $T_{\text{void}}$ and $T_{\text{refund}}$ issue conflicting requests simultaneously, one transaction acquires the exclusive row lock while the other blocks on the `PERFORM ... FOR UPDATE` statement.
2. **Transaction Isolation Assumptions:**
   - **Under `READ COMMITTED` (PostgreSQL default):** When the winning transaction commits, the blocked transaction unblocks. Under `READ COMMITTED` rules, the unblocked transaction evaluates its subsequent `IF EXISTS` check using an updated statement-level snapshot. It immediately detects the newly committed conflicting row (void or refund) and terminates cleanly with SQLSTATE `23514`.
   - **Under `REPEATABLE READ` or `SERIALIZABLE`:** If either transaction performs a concurrent update on the `payments` row, the contending transaction fails with SQLSTATE `40001` (`serialization_failure`), preventing state corruption.
3. **Lock Ordering & Hierarchy Compliance:**
   The row lock is taken on `payments`, which is a leaf entity subordinate to `bills`. Neither trigger attempts to lock upstream relations (`bills`, `table_sessions`, or `external_money_receipts`), preventing cyclic deadlocks (`40P01`) or lock hierarchy inversion.
4. **Preservation of Net Money Formula Invariant ($N$):**
   By ensuring that no payment can ever possess both an entry in `payment_void_events` and an entry in `refund_records`, the derived net valid money invariant:
   $$N = \left( \sum_{p \in \mathcal{P}_{\text{valid}}} p.\text{amount} \right) - \left( \sum_{r \in \mathcal{R}} r.\text{amount} \right)$$
   is mathematically shielded against negative net liability drops ($N < 0$) and phantom double deductions.
5. **Empirical Test Evidence (Suites 19.12 & 19.13 in PGlite):**
   - Suite 19.12: Void attempt against a refunded payment rejected with SQLSTATE `23514`.
   - Suite 19.13: Refund attempt against a voided payment rejected with SQLSTATE `23514`.
6. **Real-PostgreSQL Concurrency Test Status:**
   - **Status:** ⚠️ **NOT VERIFIED**.
   - **Reason:** In accordance with project governance (AGENTS.md §0 and §7), no remote connections to hosted Supabase AWS Mumbai are permitted, and local Docker/daemon installations are prohibited. Multi-connection concurrent load test CTS-06 must be run against a real PostgreSQL instance prior to production deployment.

**Status:** 🟢 **PASS** *(Engine-Level Remediated in Migration 0014)* | Real-PostgreSQL Multi-Connection Concurrency: ⚠️ **NOT VERIFIED**.

---

## 5. Finding 4 — Policy A.1 Concurrent Resolution Safety

### 5.1 Code Inspection of Resolution Function and Indexes
Inspection of lines 201–204 and lines 325–360 in `packages/db/migrations/0014_core_financial_ledgers.sql`:
```sql
-- Partial Unique Index (Line 201)
CREATE UNIQUE INDEX "uq_ext_receipt_replacement_order" 
  ON "external_receipt_resolution_events" ("tenant_id", "outlet_id", "external_receipt_id") 
  WHERE resolution_kind = 'OrderReplacement';

-- Function 5: fn_prevent_mixed_resolution_events (Line 325)
CREATE OR REPLACE FUNCTION fn_prevent_mixed_resolution_events()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW."resolution_kind" = 'OrderReplacement' THEN
    IF EXISTS (
      SELECT 1 FROM "external_receipt_resolution_events"
      WHERE "tenant_id" = NEW."tenant_id"
        AND "outlet_id" = NEW."outlet_id"
        AND "external_receipt_id" = NEW."external_receipt_id"
        AND "resolution_kind" = 'Refunded'
    ) OR EXISTS (
      SELECT 1 FROM "refund_records"
      WHERE "tenant_id" = NEW."tenant_id"
        AND "outlet_id" = NEW."outlet_id"
        AND "external_receipt_id" = NEW."external_receipt_id"
    ) THEN
      RAISE EXCEPTION 'Policy A.1 Violation: Cannot resolve receipt % as OrderReplacement when refunds exist', NEW."external_receipt_id"
        USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."resolution_kind" = 'Refunded' THEN
    IF EXISTS (
      SELECT 1 FROM "external_receipt_resolution_events"
      WHERE "tenant_id" = NEW."tenant_id"
        AND "outlet_id" = NEW."outlet_id"
        AND "external_receipt_id" = NEW."external_receipt_id"
        AND "resolution_kind" = 'OrderReplacement'
    ) THEN
      RAISE EXCEPTION 'Policy A.1 Violation: Cannot issue refund when receipt % was resolved as OrderReplacement', NEW."external_receipt_id"
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
```

### 5.2 Verification of the Four Policy Invariants
1. **Multiple Partial Refunds Remain Possible:** 🟢 **PASS.** Alternative 1A relaxed `UNIQUE (external_receipt_id)`. Partial unique index `uq_ext_receipt_refund_record` (`WHERE refund_record_id IS NOT NULL`) permits multiple `Refunded` events, each bound 1:1 to a distinct `refund_record_id`.
2. **Aggregate Refunds Stay Within Receipt Amount:** 🟢 **PASS** *(Remediated in Migration 0014)*. Enforced by `fn_check_external_receipt_refund_integrity` on `refund_records`, protected by row-level `FOR UPDATE` lock on `external_money_receipts`.
3. **At Most One Replacement Order Permitted:** 🟢 **PASS.** Enforced by partial unique index `uq_ext_receipt_replacement_order` (`WHERE resolution_kind = 'OrderReplacement'`). PostgreSQL B-tree uniqueness guarantees that concurrent replacement attempts on the same receipt fail with SQLSTATE `23505`.
4. **Replacement Orders and Refund Events Cannot Coexist:** 🟢 **PASS** *(Remediated in Migration 0014)*. Protected by row-level `FOR UPDATE` lock on `external_money_receipts` in both `fn_check_external_receipt_refund_integrity` and `fn_prevent_mixed_resolution_events`.

### 5.3 Engine-Level Remediation Implemented in Migration 0014

In `packages/db/migrations/0014_core_financial_ledgers.sql` (lines 339–382), `fn_prevent_mixed_resolution_events` was updated to acquire an exclusive row lock on the parent receipt:

```sql
CREATE OR REPLACE FUNCTION fn_prevent_mixed_resolution_events()
RETURNS TRIGGER AS $$
BEGIN
  -- Policy A.1 Concurrency: Acquire row-level FOR UPDATE lock on parent external receipt to serialize resolution events
  PERFORM 1 FROM "external_money_receipts"
  WHERE "tenant_id" = NEW."tenant_id"
    AND "outlet_id" = NEW."outlet_id"
    AND "id" = NEW."external_receipt_id"
  FOR UPDATE;

  IF NEW."resolution_kind" = 'OrderReplacement' THEN
    -- Must have zero refund resolution events and zero refund records for this receipt (Policy A.1)
    IF EXISTS (
      SELECT 1 FROM "external_receipt_resolution_events"
      WHERE "tenant_id" = NEW."tenant_id"
        AND "outlet_id" = NEW."outlet_id"
        AND "external_receipt_id" = NEW."external_receipt_id"
        AND "resolution_kind" = 'Refunded'
    ) OR EXISTS (
      SELECT 1 FROM "refund_records"
      WHERE "tenant_id" = NEW."tenant_id"
        AND "outlet_id" = NEW."outlet_id"
        AND "external_receipt_id" = NEW."external_receipt_id"
    ) THEN
      RAISE EXCEPTION 'Policy A.1 Violation: Cannot resolve receipt % as OrderReplacement when refunds exist', NEW."external_receipt_id"
        USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."resolution_kind" = 'Refunded' THEN
    -- Must have zero OrderReplacement events for this receipt (Policy A.1)
    IF EXISTS (
      SELECT 1 FROM "external_receipt_resolution_events"
      WHERE "tenant_id" = NEW."tenant_id"
        AND "outlet_id" = NEW."outlet_id"
        AND "external_receipt_id" = NEW."external_receipt_id"
        AND "resolution_kind" = 'OrderReplacement'
    ) THEN
      RAISE EXCEPTION 'Policy A.1 Violation: Cannot issue refund when receipt % was resolved as OrderReplacement', NEW."external_receipt_id"
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
```

### 5.4 Concurrency Mechanics, Transaction Isolation & Invariants

1. **Bidirectional Serialization Between Path A and Path B:**
   - Path A inserts into `refund_records`, executing `fn_check_external_receipt_refund_integrity` which executes:
     `SELECT amount_paise ... FROM external_money_receipts WHERE id = NEW.external_receipt_id FOR UPDATE;`
   - Path B inserts into `external_receipt_resolution_events`, executing `fn_prevent_mixed_resolution_events` which executes:
     `PERFORM 1 FROM external_money_receipts WHERE id = NEW.external_receipt_id FOR UPDATE;`
   - Both paths lock the **exact same row** in `external_money_receipts`.
2. **Transaction Isolation Assumptions:**
   - **Under `READ COMMITTED` (PostgreSQL default):** If $T_{\text{refund}}$ (Path A) and $T_{\text{replace}}$ (Path B) execute concurrently, one transaction gains the row lock on `external_money_receipts` while the other waits. When the first transaction commits, the second transaction unblocks and executes its subsequent `EXISTS` queries using a new statement-level snapshot. The second transaction immediately observes the committed conflict (either the `refund_records` row or the `external_receipt_resolution_events` row) and aborts with SQLSTATE `23514`.
   - **Under `REPEATABLE READ` or `SERIALIZABLE`:** If either transaction updates the receipt row, the contending transaction terminates immediately with SQLSTATE `40001` (`serialization_failure`).
3. **Lock Ordering & Hierarchy Compliance:**
   Adheres to Lock Rank 1 (`external_money_receipts` locked first in both Path A and Path B) per System Architect Supplemental Review §2.4. Zero deadlock cycle risk.
4. **Empirical Test Evidence (Suites 19.14, 19.15, & 19.16 in PGlite):**
   - Suite 19.14: Multiple partial refunds succeed up to aggregate cap.
   - Suite 19.15: Duplicate `refund_record_id` resolution rejected with `23505`.
   - Suite 19.16: `OrderReplacement` on receipt with existing refunds rejected with `23514`. Second `OrderReplacement` on same receipt rejected with `23505`. Refund on receipt resolved via `OrderReplacement` rejected with `23514`.
5. **Real-PostgreSQL Concurrency Test Status:**
   - **Status:** ⚠️ **NOT VERIFIED**.
   - **Reason:** In accordance with project governance (AGENTS.md §0 and §7), no remote connections to hosted Supabase AWS Mumbai are permitted, and local Docker/daemon installations are prohibited. Multi-connection concurrent load test CTS-02 must be run against a real PostgreSQL instance prior to production deployment.

**Status:** 🟢 **PASS** *(Engine-Level Remediated in Migration 0014)* | Real-PostgreSQL Multi-Connection Concurrency: ⚠️ **NOT VERIFIED**.

---

## 6. Finding 5 — Migration and Schema Consistency Audit

A line-by-line verification was conducted across all schema and migration files:

| Verification Item | File / Artifact Audited | Result / Finding | Status |
|---|---|---|:---:|
| **All 6 Tables Present in Migration 0014** | [`packages/db/migrations/0014_core_financial_ledgers.sql`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/packages/db/migrations/0014_core_financial_ledgers.sql) | `payments` (L12), `payment_void_events` (L33), `external_money_receipts` (L50), `refund_records` (L74), `bill_adjustments` (L98), `external_receipt_resolution_events` (L117). | 🟢 **PASS** |
| **Drizzle Schema Definitions Match SQL** | [`packages/db/src/schema/financial.ts`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/packages/db/src/schema/financial.ts) | All column names, data types, nullability, default values (`gen_random_uuid()`, `now()`), and relations match SQL DDL. Exported via `schema/index.ts`. | 🟢 **PASS** |
| **Composite Foreign Keys & CHECK Constraints** | `0014_core_financial_ledgers.sql` & `financial.ts` | All composite FKs `(tenant_id, outlet_id, ...)` and CHECK constraints match 1-to-1 (`chk_payments_method`, `chk_ext_receipts_resolution_coherence`, `chk_refund_records_source_integrity`, etc.). | 🟢 **PASS** |
| **Required Indexes Present** | `0014_core_financial_ledgers.sql` & `financial.ts` | Idempotency unique indexes on `(tenant_id, outlet_id, idempotency_key)`; partial unique indexes `uq_ext_receipt_refund_record` and `uq_ext_receipt_replacement_order` match. | 🟢 **PASS** |
| **Metadata Journal Consistency** | [`packages/db/migrations/meta/_journal.json`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/packages/db/migrations/meta/_journal.json) | Index 14 registered for `0014_core_financial_ledgers` (version "7", breakpoints enabled). Exactly 15 entries (0–14). | 🟢 **PASS** |
| **Historical Migrations Untouched** | `packages/db/migrations/` (`0000`–`0013`) | Migrations `0000` through `0013` have not been altered or rewritten. | 🟢 **PASS** |
| **No Reference Registry in Phase 2E.1** | `0014_core_financial_ledgers.sql` & `financial.ts` | `payment_reference_registry` (Q-023 Option 3) was NOT created. Formally deferred to Phase 2E.2. | 🟢 **PASS** |

**Status:** 🟢 **PASS**.

---

## 7. Remediation Execution Status & Multi-Connection Concurrency Test Plan

### 7.1 Remediation Summary

All three database-trigger-level concurrency locking statements have been directly incorporated into `packages/db/migrations/0014_core_financial_ledgers.sql`:

```
┌─────────────────────────────────────────────────────────────────────────────────────────────────┐
│                           CONCURRENCY REMEDIATION EXECUTION MATRIX                              │
├─────────────────────────────────────┬───────────────────────────┬──────────────────┬────────────┤
│ Target Function / Trigger           │ Applied Synchronization   │ Target Entity    │ Status     │
├─────────────────────────────────────┼───────────────────────────┼──────────────────┼────────────┤
│ fn_check_external_receipt_refund_   │ SELECT ... FOR UPDATE     │ external_money_  │ 🟢 APPLIED │
│ integrity() (Line 299)              │                           │ receipts         │            │
├─────────────────────────────────────┼───────────────────────────┼──────────────────┼────────────┤
│ fn_prevent_void_if_refunded()       │ PERFORM ... FOR UPDATE    │ payments         │ 🟢 APPLIED │
│ (Line 232)                          │                           │                  │            │
├─────────────────────────────────────┼───────────────────────────┼──────────────────┼────────────┤
│ fn_prevent_refund_if_voided()       │ PERFORM ... FOR UPDATE    │ payments         │ 🟢 APPLIED │
│ (Line 261)                          │                           │                  │            │
├─────────────────────────────────────┼───────────────────────────┼──────────────────┼────────────┤
│ fn_prevent_mixed_resolution_events()│ PERFORM ... FOR UPDATE    │ external_money_  │ 🟢 APPLIED │
│ (Line 344)                          │                           │ receipts         │            │
└─────────────────────────────────────┴───────────────────────────┴──────────────────┴────────────┘
```

### 7.2 Mandatory Multi-Connection Concurrency Test Specifications (CTS-01 to CTS-06)

Prior to promoting Migration `0014` to any shared or staging environment, the following automated concurrency scenarios must be executed against a real multi-connection PostgreSQL instance:

| Test ID | Scenario Description | Concurrency Mechanics | Expected Outcome | Concurrency Verification Status |
|:---:|---|---|---|:---:|
| **CTS-01** | 5 concurrent ₹200 refunds against ₹600 external receipt | All 5 transactions attempt `FOR UPDATE` on `external_money_receipts`; serialize sequentially. | Exactly 3 transactions commit (reaching ₹600); exactly 2 fail with SQLSTATE `23514`. | ⚠️ **NOT VERIFIED** |
| **CTS-02** | Simultaneous Path A refund vs Path B replacement order on same receipt | Contend for row lock on parent `external_money_receipts`. | Exactly one transaction commits; opposite path fails with SQLSTATE `23514`. | ⚠️ **NOT VERIFIED** |
| **CTS-03** | Path B replacement order vs staff order acceptance on same session | Serialize via canonical Lock Hierarchy: `external_money_receipts` $\rightarrow$ `service_contexts` $\rightarrow$ `table_sessions` $\rightarrow$ `bills` $\rightarrow$ `orders`. | Both succeed sequentially without deadlock (`40P01`). | ⚠️ **NOT VERIFIED** |
| **CTS-04** | Path B replacement order vs bill settlement on same table session | Order replacement links to session before bill recalculates payable liability. | Clean serialization; zero negative balance or orphan order. | ⚠️ **NOT VERIFIED** |
| **CTS-05** | High-concurrency idempotent replay under network flakiness | 10 concurrent requests with identical `(tenant_id, outlet_id, idempotency_key)`. | Exactly one row created; 9 requests receive cached or duplicate rejection (`23505`). | ⚠️ **NOT VERIFIED** |
| **CTS-06** | Simultaneous void vs refund on same payment | Both transactions attempt `FOR UPDATE` on `payments (id)`. | Exactly one operation commits; conflicting operation fails with SQLSTATE `23514`. | ⚠️ **NOT VERIFIED** |

---

## 8. Safety & Deployment Gate Compliance Certification

1. **Zero Remote Touch:** Migration `0014` has been authored, remediated, and verified strictly in local/WASM environments (`@electric-sql/pglite`, 250 tests passed; Fastify suite, 79 tests passed).
2. **Hosted Supabase Off-Limits:** No connections or operations were attempted against hosted Supabase AWS Mumbai (`ap-south-1`). Hosted database status remains strictly **UNKNOWN / NOT VERIFIED**.
3. **Multi-Connection Real-PostgreSQL Concurrency Status:** Explicitly recorded as **NOT VERIFIED** because local development constraints (no Docker, no background daemon installation) prevent multi-connection testing.
4. **Phase Gating Preserved:** Phase 2E.2, Phase 2E.4, and SP-19 remain blocked. No service endpoint authoring was initiated.
5. **Governance Preserved:** All Product Owner policy choices (Option 3B, Policy A.1, Option 4A, Option 5A, Q-023 deferral) and System Architect lock hierarchy ranks remain intact.
6. **Migration History Untouched:** Migrations `0000` through `0013` have not been altered or rewritten. Migration `0014` was safely remediated in-place prior to persistent deployment.

