# Phase 2E.5 — Formal Phase Closure Record

**Document ID:** `PHASE-2E.5-CLOSURE-RECORD`  
**Directive Reference:** `PO-DIR-2E.5-FORMAL-CLOSURE-01`  
**Project:** ASSO QR Order  
**Phase:** 2E.5 — Reconciliation, Reporting & Business-Day Close  
**Authority:** Product Owner  
**Date:** 10 November 2026  
**Final Status:** **ACCEPTED — VERIFIED WITH DOCUMENTED EXTERNAL LIMITATIONS**  

---

## 1. Executive Summary & Closure Authority

Under Product Owner Directive `PO-DIR-2E.5-FORMAL-CLOSURE-01`, Phase 2E.5 (Reconciliation, Reporting & Business-Day Close) is formally accepted and **CLOSED**. The implementation baseline across domain services, database schemas, API adapters, frontend components, and application routes is **FROZEN**.

This closure synthesizes, reconciles, and concludes the authorized Phase 2E.5 workstreams:
1. `PO-SPRINT-2E.5-DISCOVERY-01`: Architecture discovery and formulation of core decisions (SP-17 Choice 17.1, SP-17 Choice 17.3, Q-025, DEC-038).
2. `PO-DIR-2E.5-IMPLEMENTATION-01`: Formal implementation directive with approved carry-forward close model, tiered custody, and mandatory cash contract preflight.
3. `PO-DIR-2E.5-CASH-DRAWER-MODEL-01`: Option 3 Minimal Cash Drawer Shift & Float Management Ledger approval and forward-only database migration 0021.
4. `PO-DIR-2E.5-FINAL-INTEGRITY-AUDIT-01`: Comprehensive read-only financial integrity audit verifying Option 3 cash accounting formula, net tender intake, and identifying 3 remaining implementation items (DEF-2E.5-01, GAP-2E.5-02, GAP-2E.5-UI).
5. `PO-DIR-2E.5-REMAINING-IMPLEMENTATION-01`: Implementation of mandatory next-shift escalation review block, forward-only migration 0022 durable notifications, and 10 staff presentation components in `apps/web`.
6. `PO-DIR-2E.5-APPLICATION-INTEGRATION-AND-NOTIFICATION-REMEDIATION-01`: Next.js 14 App Router application structure in `apps/web/src/app/`, forward-only migration 0023 separating external carrier `delivery_status` from in-app `acknowledgment_status`, and frontend test suite foundation.
7. `PO-DIR-2E.5-FINAL-UI-SMOKE-VERIFICATION-01`: Verification of clean workspace install (`pnpm@9.0.0` / Corepack), static prerender build (87.3 kB shared First Load JS), unauthenticated route protection, and 10 operational workflows against an in-process HTTP test server.
8. `PO-DIR-2E.5-FINAL-POLICY-AND-BROWSER-RECONCILIATION-01`: Restoration of `pos.day_close.execute` to `ShiftSupervisor` (Q-025), implementation of non-blocking supervisor warning for small cash variance $\le ₹100$ (SP-17) with signed integer paise preservation, honest technical classification of the 10 workflow tests as In-Process Node.js HTTP Protocol & API Client Integration Tests, and designation of Headless Browser E2E Automation as an External Staging Release Gate (Gate 5).

---

## 2. Approved Deliverables & Final Scope

Phase 2E.5 delivers a complete operational accounting, shift cash balancing, exception auditing, and business-day closure subsystem:

### 2.1 Formal Cash Drawer & Float Management Ledger (Option 3)
- Implemented via forward-only migration `0021_cash_drawer_and_business_day_close.sql` and `cash-drawer-service.ts`.
- **Shift Opening:** Records `tenant_id`, `outlet_id`, `drawer_id`, integer paise `opening_float_paise`, auto-resolved `business_date`, `opened_by_staff_id`, and `opened_at`. Enforced single open shift per physical drawer via partial unique index `idx_cash_drawer_shifts_single_open`.
- **Cash Drawer Movements:** Append-only ledger `cash_drawer_movements` recording `CASH_DROP` (safe drop), `CASH_PAYOUT` (petty cash expense), and `CASH_ADDITION` (float top-up) in integer paise with mandatory reason, reference, and staff attribution. Guarded by PL/pgSQL immutability trigger `trg_prevent_cash_drawer_movements_mutation` (SQLSTATE `55000`).
- **Canonical Cash Accounting Formula:**
  $$\text{Expected Closing Cash} = \text{Opening Float} + \text{Accepted Cash Tenders} - \text{Voided Cash Tenders} - \text{Confirmed Cash Refunds} - \text{Cash Drops} - \text{Cash Paid-Outs} + \text{Cash Additions}$$
  Verified to evaluate integer paise with zero floating-point arithmetic.
- **Physical Cash Balancing:** Cashier/supervisor enters `actual_cash_paise`. The system computes signed:
  $$\text{Cash Variance} = \text{Actual Cash} - \text{Expected Cash}$$

### 2.2 Tiered Dual-Custody Authorization Matrix & Policy Reconciliation
- **Tier 0 ($V = 0 \text{ paise}$):** Exact balance; normal shift close (`NormalClose`). No warning; no escalation.
- **Tier 1 ($1 \le |V| \le 10,000 \text{ paise}$, $\le ₹100$):** Small variance; supervisor close permitted without second manager sign-off (`SupervisorCloseWithWarning`). Emits an explicit non-blocking warning while preserving signed integer paise variance.
- **Tier 2 ($10,001 \le |V| \le 100,000 \text{ paise}$, $₹100.01 - ₹1,000$):** Moderate variance; requires second manager sign-off (`pos.cash_drawer.escalation_approve`). If absent, permits conditional close transitioning to `ClosedWithException` and `escalation_status = 'Pending'`.
- **Tier 3 ($|V| > 100,000 \text{ paise}$, $> ₹1,000$):** High variance; requires second manager sign-off and mandatory `incident_notes`. If manager absent, conditionally closes as `ClosedWithException` / `Pending`, requires `incident_notes`, and persists an alert to `financial_escalation_notifications`.

### 2.3 Mandatory Next-Shift Escalation Review (DEF-2E.5-01)
- Next-shift opening on an affected drawer is strictly blocked (`409 drawer_escalation_review_required`) while a prior shift on that drawer has an unresolved escalation (`status = 'ClosedWithException'` or `escalation_status IN ('Pending', 'Rejected')`).
- **Anti-Self-Approval:** The closing staff member cannot approve their own escalation (`403 self_approval_denied`).
- **Drawer Independence:** Drawer locking is strictly scoped to `(tenant_id, outlet_id, drawer_id)`. Unresolved escalations on `DRAWER-01` do not block `DRAWER-02`.
- **Resolution Review Ledger:** All manager escalation decisions (Approve/Reject) execute an `INSERT` into `cash_drawer_escalation_reviews`, guarded by SQLSTATE `55000` immutability trigger.
- **Manager Approval Unlocks Drawer:** Manager approval transitions shift to `Closed` and `escalation_status = 'Approved'`, unlocking next-shift opening. Manager rejection records review and keeps shift blocked until further investigation.

### 2.4 Durable Financial Escalation Notifications (GAP-2E.5-02 & Migration 0023)
- Provisioned via forward-only migrations `0022_financial_escalation_notifications.sql` and `0023_notification_delivery_acknowledgment_separation.sql`.
- **Atomic Outbox Persistence:** Shift close (> ₹1,000 variance) and notification row insertion are committed within the same database transaction.
- **Delivery vs. Acknowledgment Separation:**
  - `delivery_status`: `Pending` | `Sent` | `Delivered` | `Failed` | `InAppOnly`
  - `acknowledgment_status`: `Unacknowledged` | `Acknowledged`
- **Independent In-App Manager Review:** Authorized managers can review and acknowledge alerts in-app even if external SMS/push delivery failed or remains unintegrated.
- **Transport Retry Telemetry:** Retries increment `attempt_count` and update `delivery_status = 'Delivered'` without mutating or clearing manager `acknowledgment_status`.

### 2.5 Operational Business-Day Close with Carry-Forward (Option 17.1B)
- **Cutoff Time:** Approved platform default cutoff is `04:00` (4:00 AM) local time in `outlets.timezone` (DEC-038).
- **Active Session Carry-Forward:** Business-day close is an operational accounting and cash-balancing event. It does **not** terminate active table sessions or force open bills to settle.
- **Immutability & Attribution:** Preserves original `session_id`, `bill_id`, and `created_at`. Orders released after 04:00 AM on a carried-forward session receive the new `business_date`. Payments recorded after 04:00 AM belong to the new business day's tender intake.
- **Pre-Close Check:** Verifies that all cash drawers for the outlet have been closed before day close can execute (`409 unclosed_cash_drawers_remain`).
- **Immutable Snapshot:** Creates an immutable record in `business_day_close_records` (SQLSTATE `55000` trigger; unique constraint on `(tenant_id, outlet_id, business_date)`).

### 2.6 Daily POS Reconciliation & Audit Reporting
- **Daily POS Tender Summary (`getDailyPosTenderSummary`):** Aggregates gross intake, voids, refunds, and net intake partitioned by tender (`Cash`, `External Card EDC`, `Manually Verified UPI`, `ExternalReceipt`). `ExternalReceipt` funds are segregated to show ₹0 fresh cash intake, safeguarding cash drawers.
- **Void & Write-Off Audit Report (`getVoidAndWriteOffAuditReport`):** Immutable log of cashier self-voids ($\le 10\text{m}$), manager late voids ($> 10\text{m}$), walkout write-offs ($T - N$ loss), Route 1 replacement reversals, Route 2 refunds, and discretionary discounts with mandatory staff and reason attribution.
- **Unallocated Receipt Aging Report (`getUnallocatedReceiptAgingReport`):** Operational oversight of unallocated customer funds across 4 aging buckets ($< 24\text{h}$, $24\text{--}48\text{h}$, $48\text{h}\text{--}7\text{d}$, $> 7\text{d}$).

### 2.7 Next.js Staff Application Integration (`apps/web`)
- Established complete Next.js 14 App Router application structure in `apps/web/src/app/` with authenticated staff shell (`/staff/layout.tsx`), operations hub (`/`), and dedicated pages mounting all 10 approved capabilities.
- **Strict Client-Side Presentation Boundary:** AGENTS.md §2.1 and Blueprint §4 verified: zero direct database or ORM imports; all backend interactions flow exclusively through `@asso/api-client` over HTTP.
- **Bundle Budget & Prerender:** Static prerender succeeded across all 13 routes; shared First Load JS is **87.3 kB** (well within 150 kB budget).

### 2.8 Restored Supervisor Permissions (Q-025)
- Reconciled approved three-tier RBAC matrix: `ShiftSupervisor` granted `pos.day_close.execute`.
- General financial report viewing (`pos.reports.view`), cash drawer escalation approval (`pos.cash_drawer.escalation_approve`), and day close escalation approval (`pos.day_close.escalation_approve`) remain strictly denied to Shift Supervisors and operational staff.

---

## 3. Forward-Only Database Migrations

Phase 2E.5 authored and verified three forward-only database migrations:

1. `0021_cash_drawer_and_business_day_close.sql`:
   - Tables: `cash_drawer_shifts`, `cash_drawer_movements`, `business_day_close_records`.
   - Constraints: partial unique index `idx_cash_drawer_shifts_single_open`, `chk_cash_drawer_shifts_closure_coherence`, `uq_business_day_close_records_date`.
   - Triggers: SQLSTATE `55000` append-only triggers on `cash_drawer_movements` and `business_day_close_records`.
   - Security: `FORCE ROW LEVEL SECURITY` with fail-closed tenant isolation; least-privilege SQL grants to `asso_app_user`.
2. `0022_financial_escalation_notifications.sql`:
   - Tables: `financial_escalation_notifications`, `cash_drawer_escalation_reviews`.
   - Constraints: `uq_fin_notif_shift_alert`, `chk_fin_notif_status_valid`, `chk_fin_notif_severity_valid`.
   - Triggers: SQLSTATE `55000` append-only trigger on `cash_drawer_escalation_reviews`.
   - Security: `FORCE ROW LEVEL SECURITY` and least-privilege SQL grants to `asso_app_user`.
3. `0023_notification_delivery_acknowledgment_separation.sql`:
   - Adds `delivery_status` and `acknowledgment_status` columns to `financial_escalation_notifications`.
   - Check constraints: `chk_fin_notif_delivery_status` and `chk_fin_notif_acknowledgment_status`.
   - Backfills existing records; eliminates ambiguous composite status column.

Zero historical migrations (`0000` through `0020`) were modified.

---

## 4. Certified Automated Test Inventory

The workspace automated test suite is certified at **626 passing tests** across three layers with zero failures, zero skipped tests, and zero cancelled tests:

```bash
# 1. Isolated PGlite Database Migration & RLS Suite (Suites 1–28)
node packages/db/src/tests/pglite-isolated-migration-rls.test.mjs

# 2. Fastify API Integration Test Suite (All 9 Test Files)
node --test services/api/src/tests/*.test.mjs

# 3. Frontend Architecture, Contract, Route & Workflow Suites (All 4 Test Files)
node --test apps/web/src/tests/*.test.mjs
```

### Complete Test Verification Breakdown

| Test Layer / Component | Scope / Target Files | Passing Tests | Failed | Skipped | Status |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **PGlite Database Migration & RLS** | Suites 1 through 28 (`pglite-isolated-migration-rls.test.mjs`) | **371** | 0 | 0 | **PASS** |
| • Suites 1–25.11 (Historical Slices 1–2E.4A-2) | Migrations 0000–0020, RLS, core ledgers, holds, replacement orders | 336 | 0 | 0 | PASS |
| • Suite 26 (Phase 2E.5 Foundation) | Migration 0021, shifts, movements, expected cash, day close | 17 | 0 | 0 | PASS |
| • Suite 27 (DEF-2E.5-01 & GAP-2E.5-02) | Next-shift escalation block, drawer independence, notifications, reviews | 12 | 0 | 0 | PASS |
| • Suite 28 (Migration 0023 Remediation) | Delivery vs. acknowledgment separation constraints & retry behavior | 6 | 0 | 0 | PASS |
| **Fastify API Integration** | All 9 API test suites in `services/api/src/tests/` | **227** | 0 | 0 | **PASS** |
| • `staff-reports-reconciliation-api.test.mjs` | Reconciliation, cash drawer, day close, Q-025 supervisor permissions | 42 | 0 | 0 | PASS |
| • `staff-replacement-orders-api.test.mjs` | Path B replacement orders, reversals, Route 2 refunds | 23 | 0 | 0 | PASS |
| • `staff-payments-api.test.mjs` | Payment intake, reference registry, derived payment status | 13 | 0 | 0 | PASS |
| • `staff-financial-corrections-api.test.mjs` | Cashier self-voids, late voids, refund records, partial refunds | 25 | 0 | 0 | PASS |
| • `staff-settlement-api.test.mjs` | System round-off, discounts, bill settlement, write-offs, turnover | 19 | 0 | 0 | PASS |
| • `pay-first-api.test.mjs` | Pay-first order holds, manager resolution, webhook callbacks | 26 | 0 | 0 | PASS |
| • `api-integration.test.mjs` | End-to-end QR/POS order placement, release gate, contexts | 49 | 0 | 0 | PASS |
| • `jwt-verifier.test.mjs` | JWT verification, audience separation, token expiration | 18 | 0 | 0 | PASS |
| • `server-unit.test.mjs` | Fastify server lifecycle, error handling, plugin registration | 12 | 0 | 0 | PASS |
| **Frontend Integration (`apps/web`)** | All 4 test suites in `apps/web/src/tests/` | **28** | 0 | 0 | **PASS** |
| • `frontend-architecture-boundary.test.mjs` | Zero DB imports, App Router routes, StaffProvider context | 5 | 0 | 0 | PASS |
| • `frontend-component-contracts.test.mjs` | Component contracts, role checks, anti-self-approval, day close | 7 | 0 | 0 | PASS |
| • `frontend-route-authorization.test.mjs` | RBAC route authorization, Q-025 supervisor day close execute (200 OK) | 5 | 0 | 0 | PASS |
| • `frontend-workflow-interactions.test.mjs` | 10 wire-level HTTP protocol workflows against in-process test API server | 11 | 0 | 0 | PASS |
| **Monorepo Grand Total** | **Full Monorepo Automated Test Suite** | **626** | **0** | **0** | **PASS** |

> [!NOTE]
> **Accurate Test Attribution:** The 28 frontend tests are classified as **Automated In-Process Node.js HTTP Protocol & API Client Integration Tests**. They verify wire-level HTTP serialization, status codes, JWT headers, and `@asso/api-client` contracts against an in-process server. They do **not** run inside a headless browser engine (Playwright/Puppeteer), which is formally designated as External Release Gate 5.

---

## 5. Implementation Baseline Freeze

By authority of Product Owner Directive `PO-DIR-2E.5-FORMAL-CLOSURE-01`, the Phase 2E.5 implementation baseline is **FROZEN**:

1. **Zero Functional Mutations:** No changes may be made to `reconciliation-service.ts`, `cash-drawer-service.ts`, `settlement-service.ts`, `pay-first-service.ts`, or related domain services.
2. **Formula & Threshold Immutability:** The Option 3 Expected Cash Formula, Tiered Custody Matrix, 04:00 AM cutoff calculation, and Q-025 RBAC permission matrix are finalized and immutable.
3. **Database Migration Immutability:** Migrations `0000` through `0023` are permanently frozen. No historical migration shall be altered, deleted, or re-run with modifications.
4. **Snapshot & Review Finality:** Persisted records in `business_day_close_records`, `cash_drawer_movements`, `cash_drawer_escalation_reviews`, and `financial_escalation_notifications` are protected by SQLSTATE `55000` anti-tamper triggers and cannot be updated or deleted.
5. **Contract Immutability:** OpenAPI specifications (`docs/openapi/staff-v1.yaml`, `docs/openapi/customer-v1.yaml`) and `@asso/api-client` methods are finalized for Phase 2E.5.

---

## 6. Consolidated External Release Gates

The following seven (7) external release gates and environment boundaries remain active, unexecuted, and strictly preserved:

| Gate | Identifier | Description | Required Verification Condition | Current Status |
| :---: | :--- | :--- | :--- | :---: |
| **1** | **CTS-17 through CTS-31** | Multi-Connection PostgreSQL Concurrency | 15 concurrency race scenarios executed against real PostgreSQL multi-connection pooling (`pg_isready`, `port 5432`). | **NOT EXECUTED — EXTERNAL VALIDATION PENDING** |
| **2** | **Hosted Supabase Replay** | Cloud Migration Replay & Staging Validation | Migrations 0000–0023 replayed against clean hosted Supabase PostgreSQL instance in staging environment. | **EXTERNAL VALIDATION PENDING** |
| **3** | **Statutory Tax & Legal** | Chartered Accountant & Legal Sign-Off | B-01, KG-01, KG-04, KG-05 confirmed by CA/counsel (GST rates, document numbering, statutory invoice timing, data retention). | **HELD FOR CA COUNSEL** |
| **4** | **Online Payments** | Production Online Payment Gateway Activation | Razorpay / Pine Labs live integration, merchant underwriting, and webhooks remain strictly disabled under DEC-006 and PAY-003. | **DISABLED** |
| **5** | **Browser E2E Automation** | Playwright / Headless Browser Verification | Real Chromium/WebKit browser automation running against a live Next.js development or production server. | **EXTERNAL STAGING RELEASE GATE** |
| **6** | **SMS / Push Delivery** | External Notification Carrier Integration | Integration with third-party carrier (Twilio / AWS SNS / Firebase) for external dispatch; in-app alerts fully operational. | **PENDING CARRIER PROVISIONING** |
| **7** | **AWS Mumbai Supabase** | Hosted Supabase Production Infrastructure | Hosted Supabase AWS Mumbai (`ap-south-1`) remains completely offline, untouched, and unconfigured. | **UNKNOWN — UNTOUCHED** |

---

## 7. Non-Git Workspace Verification

In strict compliance with repository rules and project governance:
- **Filesystem Verification:** The workspace `/Users/apple/Downloads/ASSO QR ORDERING` is confirmed to be a local filesystem directory without a Git repository (no `.git` directory exists).
- **Zero Git Invocations:** Zero git commands (`git commit`, `git tag`, `git push`, `git init`) were executed during Phase 2E.5 closure.
- **Durable File Persistence:** All phase deliverables, code changes, migration files, and documentation updates have been persisted directly to local disk files.

---

## 8. Formal Closure Sign-Off

Phase 2E.5 (Reconciliation, Reporting & Business-Day Close) is hereby formally recorded as:

$$\mathbf{ACCEPTED\ —\ VERIFIED\ WITH\ DOCUMENTED\ EXTERNAL\ LIMITATIONS}$$

The Phase 2E billing, payment, settlement, cash drawer, and reconciliation subsystem is **100% COMPLETE AND FROZEN**. All prerequisites for evaluating the next canonical roadmap milestone are satisfied.

