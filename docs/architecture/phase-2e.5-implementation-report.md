# Phase 2E.5 — Reconciliation, Reporting & Business-Day Close Implementation & Verification Report

**Document ID:** `REP-2E.5-IMPLEMENTATION-01`  
**Directives:** `PO-DIR-2E.5-IMPLEMENTATION-01` & `PO-DIR-2E.5-CASH-DRAWER-MODEL-01`  
**Status:** **IMPLEMENTED & FULLY VERIFIED**  
**Date:** 09 November 2026  
**Scope:** Option 3 Cash Drawer Shift & Float Management Ledger, Tiered Dual Custody (Proposal 2), POS Daily Tender Summary, Void & Write-Off Audit, Unallocated Receipts Aging, and SP-17 Choice 17.1B Audited Operational Close with Carry-Forward.

---

## 1. Executive Summary

Phase 2E.5 delivers financial reconciliation, audit reporting, cash drawer accountability, and business-day close operations for ASSO QR Order, completing the Phase 2E financial management suite.

### Core Achievements:
1. **Option 3 Minimal Cash Drawer Lifecycle (`PO-DIR-2E.5-CASH-DRAWER-MODEL-01`):**
   - Implemented `cash_drawer_shifts` with strict float management, single-open per drawer constraint, and closure coherence check constraint.
   - Implemented append-only `cash_drawer_movements` ledger for safe cash drops, emergency payouts, and float additions, guarded by database triggers raising SQLSTATE `55000`.
   - Built mathematical expected closing cash calculation accounting for opening float, accepted cash, cash voids, confirmed cash refunds, cash drops, payouts, and additions.
2. **Tiered Dual Custody Proposal 2 (`SP-17 Choice 17.3`):**
   - **Level 1 (Zero Variance):** Closes cleanly without escalation (`status: 'Closed'`, `escalation_status: 'None'`).
   - **Level 2 (Small Variance $\le ₹100$ / $10,000$ paise):** Supervisor close with non-blocking warning (`status: 'Closed'`, `escalation_status: 'None'`).
   - **Level 3 (Moderate Variance $₹100$–$₹1,000$ / $10,001$–$100,000$ paise):** Strict anti-self-approval (`403 self_approval_denied`). If a manager is unavailable, allows conditional `status: 'ClosedWithException'` with `escalation_status: 'Pending'` for subsequent morning manager review and sign-off.
   - **Level 4 (High Variance $> ₹1,000$ / $> 100,000$ paise):** Mandatory incident notes required (`400 incident_notes_required`) and mandatory second-manager sign-off.
3. **SP-17 Choice 17.1B Audited Operational Close with Carry-Forward:**
   - Day close is an operational accounting and cash-balancing event; it **never terminates active table sessions or forces accumulating bills to settle**.
   - Active table sessions and open bills remain in `Open` status across cutoff.
   - Snapshots carried-forward session and bill IDs into immutable audit records.
   - Closed daily snapshots cannot be tampered with or deleted (guarded by SQLSTATE `55000`).
   - Duplicate day close on same business date is strictly rejected with `409 business_day_already_closed`, while identical replay returns the cached snapshot.
4. **Reconciliation & Audit Reports:**
   - **Daily POS Tender Summary:** Method breakdown across Cash, Card, UPI, and ExternalReceipt, distinguishing fresh intake from previously received external money allocations. Includes cash drawer summary and shift variance totals.
   - **Void & Write-Off Audit:** Itemized log of payment voids, walkout write-offs, partial refunds, and order cancellations with full staff attribution.
   - **Unallocated Receipts Aging:** Audits unresolved external money receipts categorized into standard aging buckets: `<24h`, `24-48h`, `48h-7d`, `>7d`.

---

## 2. Architectural Ledger Design & Database Migration 0021

Migration `0021_cash_drawer_and_business_day_close.sql` was authored as a strictly forward-only migration. Historical migrations `0000` through `0020` were preserved untouched.

### 2.1 Table Schema & Integrity Invariants

#### A. `cash_drawer_shifts`
- **Columns:** `id`, `tenant_id`, `outlet_id`, `drawer_id`, `business_date`, `opened_by_staff_id`, `opened_at`, `opening_float_paise`, `status`, `physical_cash_paise`, `expected_cash_paise`, `cash_variance_paise`, `closed_by_staff_id`, `closed_at`, `escalation_status`, `escalation_reason`, `approver_staff_id`, `approved_at`, `approval_notes`, `incident_notes`.
- **Single Open Shift Constraint:** Partial unique index:
  ```sql
  CREATE UNIQUE INDEX idx_cash_drawer_shifts_single_open 
    ON cash_drawer_shifts (tenant_id, outlet_id, drawer_id) 
    WHERE status = 'Open';
  ```
- **Closure Coherence Check (`chk_cash_drawer_shifts_closure_coherence`):**
  ```sql
  CHECK (
    (status = 'Open' AND physical_cash_paise IS NULL AND expected_cash_paise IS NULL AND cash_variance_paise IS NULL AND closed_by_staff_id IS NULL AND closed_at IS NULL)
    OR
    (status IN ('Closed', 'ClosedWithException') AND physical_cash_paise IS NOT NULL AND expected_cash_paise IS NOT NULL AND cash_variance_paise IS NOT NULL AND closed_by_staff_id IS NOT NULL AND closed_at IS NOT NULL)
  )
  ```

#### B. `cash_drawer_movements` (Append-Only Ledger)
- **Columns:** `id`, `tenant_id`, `outlet_id`, `shift_id`, `movement_type`, `amount_paise`, `staff_id`, `reason`, `reference_id`, `recorded_at`, `created_at`.
- **Movement Types:** `'CASH_DROP'`, `'CASH_PAYOUT'`, `'CASH_ADDITION'`.
- **Immutability Guard:** Database trigger `trg_cash_drawer_movements_immutable` strictly denies `UPDATE` and `DELETE` with SQLSTATE `55000`.

#### C. `business_day_close_records` (Immutable Day-Close Snapshot)
- **Columns:** `id`, `tenant_id`, `outlet_id`, `business_date`, `closed_by_staff_id`, `closed_at`, `cutoff_time`, `outlet_timezone`, `tender_summary`, `cash_drawer_summary`, `carried_forward_sessions`, `carried_forward_bills`, `exceptions_summary`, `status`, `escalation_status`, `approver_staff_id`, `approved_at`, `notes`, `idempotency_key`.
- **Single Close Invariant:** Unique constraint `uq_business_day_close_records_date` on `(tenant_id, outlet_id, business_date)`.
- **Immutability Guard:** Database trigger `trg_business_day_close_records_immutable` denies `UPDATE` and `DELETE` with SQLSTATE `55000`.

#### D. Forced Row-Level Security (RLS)
RLS is explicitly enabled and forced across all three tables:
- `ALTER TABLE "cash_drawer_shifts" ENABLE ROW LEVEL SECURITY;`
- `ALTER TABLE "cash_drawer_shifts" FORCE ROW LEVEL SECURITY;`
- Restrictive tenant isolation policies ensure zero cross-tenant reads or mutations.

---

## 3. Financial Formulas & Dual-Custody Rules

### 3.1 Expected Closing Cash Formula

$$\begin{aligned}
\text{Expected Closing Cash} = & \ \text{Opening Float} \\
& + \text{Accepted Cash Tenders} \\
& - \text{Voided Cash Tenders} \\
& - \text{Confirmed Cash Refunds} \\
& - \text{Cash Drops} \\
& - \text{Cash Paid-Outs} \\
& + \text{Cash Additions}
\end{aligned}$$

$$\text{Cash Variance} = \text{Physical Cash Counted} - \text{Expected Closing Cash}$$

### 3.2 Tiered Dual Custody Proposal 2 Threshold Matrix

| Variance Level | Variance Range | Status | Escalation Status | Authorization Requirement |
| :--- | :--- | :--- | :--- | :--- |
| **Level 1** | Exactly $0$ paise | `Closed` | `None` | Self-closing by shift supervisor permitted. |
| **Level 2** | $\le 10,000$ paise ($\le ₹100$) | `Closed` | `None` | Shift supervisor close with non-blocking audit note. |
| **Level 3** | $10,001$ to $100,000$ paise ($₹100$–$₹1,000$) | `ClosedWithException` / `Closed` | `Pending` / `Approved` | Strict anti-self-approval. If manager present, manager signs off (`Closed`). If manager absent, conditional `ClosedWithException` recorded for morning review. |
| **Level 4** | $> 100,000$ paise ($> ₹1,000$) | `Closed` | `Approved` | Mandatory incident notes required (`incident_notes_required`) plus second-manager sign-off. |

---

## 4. Canonical Global Lock Hierarchy Compliance

In accordance with Phase 2E concurrency invariants, all Phase 2E.5 database operations adhere strictly to the global lock order:

$$\mathbf{external\_money\_receipts} \rightarrow \mathbf{service\_contexts} \rightarrow \mathbf{table\_sessions} \rightarrow \mathbf{bills} \rightarrow \mathbf{orders\ (UUID\ ASC)} \rightarrow \mathbf{cash\_drawers}$$

- Cash drawer shift lock: `SELECT ... FROM cash_drawer_shifts WHERE id = $1 FOR UPDATE` acquires row locks safely without interleaving with bills or orders.
- Business day close lock: Scans carried-forward table sessions and bills using read locks / snapshot isolation without creating deadlock cycles with active POS transactions.

---

## 5. Automated Verification & Test Results

Automated regression and integration tests were executed against an isolated PostgreSQL instance (PGlite) with application runtime role `asso_app_user` (NOSUPERUSER, NOBYPASSRLS).

### 5.1 Isolated Database Migration & RLS Suite (`packages/db`)
File: `packages/db/src/tests/pglite-isolated-migration-rls.test.mjs`
- **Suites 1–25:** 337 tests passed.
- **Suite 26 (Phase 2E.5 Reconciliation & Reporting):** 16 assertions passed:
  - `Suite 26.1`: Migration 0021 applied cleanly: tables, columns, constraints and forced RLS verified.
  - `Suite 26.2`: Append-only immutability triggers on cash_drawer_movements enforce SQLSTATE 55000.
  - `Suite 26.3`: Cash drawer shift opening and single-open unique invariant verified (`409 drawer_already_open`).
  - `Suite 26.4`: Cash drawer movements (`CASH_DROP`, `CASH_PAYOUT`, `CASH_ADDITION`) recorded cleanly with staff attribution.
  - `Suite 26.5`: Real-time expected cash calculated accurately according to Option 3 formula (40,000 paise).
  - `Suite 26.6`: Closure coherence check constraint strictly enforced (SQLSTATE 23514).
  - `Suite 26.7`: Tiered Dual Custody Level 1: Exact balance (0 variance) closes normally without escalation.
  - `Suite 26.8`: Tiered Dual Custody Level 2: Small variance (+5,000 paise $\le ₹100$) closes with supervisor warning.
  - `Suite 26.9`: Tiered Dual Custody Level 3: Anti-self-approval enforced and conditional close recorded (`ClosedWithException`).
  - `Suite 26.10`: Escalation approval by second manager transitions shift from `ClosedWithException` to `Closed`.
  - `Suite 26.11`: Tiered Dual Custody Level 4: High variance ($> ₹1,000$) enforces mandatory incident notes and second-manager approval.
  - `Suite 26.12`: Business-day close prerequisite enforced: open cash drawers block day close with `409 unclosed_cash_drawers_remain`.
  - `Suite 26.13`: SP-17 Choice 17.1B verified: operational close snapshots carried-forward sessions and bills without mutating or force-closing them.
  - `Suite 26.14`: Single-close unique invariant (409) and idempotent replay verified.
  - `Suite 26.15`: Immutability trigger on business_day_close_records enforces SQLSTATE 55000.
  - `Suite 26.16`: POS tender summary, void/write-off audit, and unallocated receipts aging reports (`<24h`, `24-48h`, `48h-7d`, `>7d`) verified.
- **Total DB Test Count:** **353 passed, 0 failed.**

### 5.2 Fastify API Integration Test Suite (`services/api`)
File: `services/api/src/tests/staff-reports-reconciliation-api.test.mjs`
- **Total Phase 2E.5 API Subtests:** 26 passed, 0 failed.
  - `1.1`: Open cash drawer shift creates active shift with opening float (201 Created).
  - `1.2`: Second open on already open cash drawer fails closed (`409 drawer_already_open`).
  - `2.1`: Record `CASH_DROP` movement (201 Created).
  - `2.2`: Record `CASH_PAYOUT` movement (201 Created).
  - `2.3`: Record `CASH_ADDITION` movement (201 Created).
  - `2.4`: Invalid movement with non-positive amount rejected (400 Bad Request).
  - `3.1`: Get active cash drawer shift returns accurate expected cash formula (200 OK).
  - `4.1`: Close cash drawer with exact physical cash matches expected (200 OK, Closed, None).
  - `5.1`: Open second shift for moderate variance testing (201 Created).
  - `5.2`: Self-approval attempt on closing variance is rejected (`403 self_approval_denied`).
  - `5.3`: Close with moderate variance without manager records `ClosedWithException` & `Pending` (200 OK).
  - `6.1`: Non-manager cannot approve drawer escalation (403 `self_approval_denied` / `insufficient_role`).
  - `6.2`: Restaurant Manager approves escalation, transitioning shift to `Closed` (200 OK).
  - `7.1`: Open shift for high variance test (201 Created).
  - `7.2`: High variance ($> ₹1,000$) without incident notes rejected (`400 incident_notes_required`).
  - `7.3`: High variance with incident notes and manager sign-off closes shift (200 OK).
  - `8.1`: Business-day close blocked if an open cash drawer remains (`409 unclosed_cash_drawers_remain`).
  - `8.2`: Close drawer to unblock business-day close (200 OK).
  - `8.3`: SP-17 Choice 17.1B: Business-day close executes with carried-forward open sessions & bills (200 OK).
  - `8.4`: Duplicate business-day close on same date rejected (`409 business_day_already_closed`).
  - `8.5`: Replay business-day close with identical idempotency key returns cached record (200 OK).
  - `9.1`: Get business-day close history returns closed snapshots (200 OK).
  - `10.1`: GET `/staff/v1/reports/pos-tender-summary` returns tender breakdown & drawer summary (200 OK).
  - `10.2`: GET `/staff/v1/reports/void-and-write-off-audit` returns audit logs (200 OK).
  - `10.3`: GET `/staff/v1/reports/unallocated-receipts-aging` returns aging buckets (200 OK).
- **Complete API Test Inventory Across Workspace (`node --test services/api/src/tests/*.test.mjs`):**
  - `api-integration.test.mjs`: 48 passed
  - `jwt-verifier.test.mjs`: 11 passed
  - `pay-first-api.test.mjs`: 24 passed
  - `server-unit.test.mjs`: 10 passed
  - `staff-financial-corrections-api.test.mjs`: 26 passed
  - `staff-payments-api.test.mjs`: 14 passed
  - `staff-replacement-orders-api.test.mjs`: 34 passed
  - `staff-settlement-api.test.mjs`: 18 passed
  - `staff-reports-reconciliation-api.test.mjs`: 26 passed
  - **Total API Test Count:** **211 passed, 0 failed.**

### 5.3 Grand Test Total
$$\mathbf{353\ DB\ Tests} + \mathbf{211\ API\ Tests} = \mathbf{564\ Automated\ Tests\ Passing\ (0\ Failures)}$$

---

## 6. Phase Closure & Governance Status

Phase 2E.5 implementation is complete, meeting all directives from `PO-DIR-2E.5-IMPLEMENTATION-01` and `PO-DIR-2E.5-CASH-DRAWER-MODEL-01`.
- **Historical migration baseline:** `0000`–`0020` preserved unmodified; `0021` applied forward-only.
- **Next.js boundary:** Maintained intact; `apps/web` contains zero database queries or business state mutations.
- **Tax boundary:** Option 5A preserved; zero statutory tax calculations or filings introduced.
- **Hosted Supabase AWS Mumbai (`ap-south-1`):** Untouched and uncalled.
- **Online payment gateway:** Preserved disabled per DEC-006 / PAY-003.
