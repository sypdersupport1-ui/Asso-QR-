# ASSO QR Order — Restaurant V1 Execution & Milestone Tracker

**Version:** 1.1.0  
**Phase:** Restaurant V1 Finalization & Remaining Core Workstreams  
**Date Created:** 26 November 2026  
**Last Updated:** 22 December 2026  
**Status:** In Progress — **WS-MOD-01 Stage 2 APPROVED — IMPLEMENTATION CLOSED** (no new workstream authorized)  
**Maintained by:** Product Owner & Antigravity AI Lead  
**GitHub Repository:** `https://github.com/sypdersupport1-ui/Asso-QR-.git`  
**Governing Documents:** PRD v1 Draft, Blueprint v0.2, Decision Register v0.7, Master Project Completion Audit (23 Nov 2026), SP-21 Design v1.3.2 & Canonical Idempotency Issue B, `WS-MOD-01-Stage-2-Final-Reconciled-Close-Out-Report.md`  

---

## 1. Executive Status Dashboard

| Metric / Domain | Current Status | Baseline / Details | Verification Source |
| :--- | :---: | :--- | :--- |
| **Monorepo Build & Type-Check** | 🟢 **CLEAN** | **0 errors** across all 4 workspaces (`@asso/db`, `@asso/api-client`, `@asso/api`, `web`). | `pnpm --filter <pkg> type-check` (22 Dec 2026) |
| **Automated Test Suite** | 🟢 **PASSING** | API **404/404** (incl. SP-21 **12/12**), Web **89/89** (incl. SP-21 UI **3/3**), DB/Journal/PGlite **24/24** node entries (**394/394** internal RLS assertions); **0 failures, 0 skipped**. | `WS-MOD-01-Stage-2-Final-Reconciled-Close-Out-Report.md §1` |
| **Localhost Stack Daemon** | 🟢 **ACTIVE** | Next.js on `0.0.0.0:3000` (LAN `192.168.0.109:3000`), Dev Mock API on `127.0.0.1:4010`. | Task `task-24096` (`scripts/start-localhost.mjs`) |
| **Preserved Mock Fixtures** | 🟢 **100% INTACT** | Table 15 (Gen 2), Table 16 (Gen 1), Orders #005 (`Completed`), #007 (`Released`), #008 (`Completed`), 14 KDS tickets (`persistedAt: 2026-11-22T19:35:01.464Z`). | `.cache/dev-mock-state/mock-state.json` |
| **Database Migrations** | 🟢 **LOCAL ARTIFACTS 0000–0030** | `0028` (P0-03), `0029` (P0-06), `0030` (`0030_menu_modifiers.sql`, WS-MOD-01 Stage 1). **Hosted Supabase execution still unexecuted & gated.** | `packages/db/migrations/meta/_journal.json` |
| **Hosted Supabase Auth & Migrations** | 🔴 **UNVERIFIED / GATED** | Live Supabase Auth login (`P0-03`) and hosted execution of Migrations `0027–0030` remain unverified/unexecuted and separately gated. | Separate PO authorization required |
| **Restaurant V1 Status** | 🟡 **DEVELOPMENT INCOMPLETE** | `WS-MOD-01` Stage 2 approved & closed. `WS-POS-01`, `WS-PAY-01`, `Task 1.7` remain unauthorized; manual browser QA, 9 real PostgreSQL concurrency tests, hosted Supabase, and tax/legal gates remain open. | Product Owner Decision (22 Dec 2026) |

---

## 2. Prioritized Remaining Workstreams Board

The Master Project Completion Audit established six prioritized workstreams to achieve 100% Restaurant V1 development completion and pilot readiness:

| Workstream ID | Priority | Workstream Title & Scope | Current Status | Blockers & Next Gate |
| :---: | :---: | :--- | :---: | :--- |
| **`WS-MOD-01`** | **P1** | **SP-21 Relational Menu Modifier Engine:** Reusable master modifier groups, M:N item assignments, distinct option counting, integer paise add-on pricing, two-stage placement/release snapshots, dynamic customer UI, KDS modifier tickets, admin CRUD. | ✅ **APPROVED — IMPLEMENTATION CLOSED (22 Dec 2026)** | Implementation & automated verification closed per `WS-MOD-01-Stage-2-Final-Reconciled-Close-Out-Report.md`. Manual browser QA & 9 real PostgreSQL concurrency tests remain open release-readiness/staging gates. |
| **`WS-POS-01`** | **P1** | **Staff POS Order Entry (Dine-In & Counter):** Fastify endpoints (`POST /staff/v1/orders/dine-in`, `POST /staff/v1/orders/counter`), domain service `createStaffOrderOperation`, customer name/mobile (POS-007), session/bill binding, POS order creation UI screen. | ⚪ **Queued (NOT Authorized)** | Requires separate PO authorization to start. |
| **`WS-PAY-01`** | **P1** | **Staff POS Bill Settlement & Payment Intake UI:** Wire existing backend payment/settlement services into `@asso/api-client`, build Staff Bill Settlement UI (table bill lookup, cash/card/UPI tendering, round-off, 10m cashier void, manager resolution, table turnover). | ⚪ **Queued (NOT Authorized)** | Requires separate PO authorization to start. |
| **`WS-QA-01`** | **P2** | **Manual QA Acceptance Execution:** Physically verify deferred Task 1.4 scenarios (`DEF-QA-01..05`) plus SP-21 Stage 2 manual browser QA checklist. | 🟡 **Outstanding Release-Readiness Gate** | Includes Task 1.4 print/rotation QA and SP-21 Stage 2 browser QA (`WS-MOD-01-Stage-2-Final-Reconciled-Close-Out-Report.md §8`). |
| **`WS-EXT-01`** | **P2** | **Multi-Connection PostgreSQL Concurrency & Staging Setup:** Provision dedicated PostgreSQL daemon; execute CTS concurrency tests and the **9 SP-21 staging concurrency tests**; verify hosted Supabase Auth (`P0-03`) and Migrations `0027–0030`. | 🟡 **Outstanding Staging Gate** | Requires staging environment & separate PO authorization for hosted Supabase access/migrations. |
| **`WS-TAX-01`** | **P3** | **Statutory GST & Legal Readiness:** Engage Chartered Accountant for B-01 (tax profile, HSN, invoice numbering, credit notes) and Legal Counsel for B-06 (DPDP privacy retention). | 🔴 **Blocked** | Blocked pending external professional determinations. System operates under Option 5A (`tax_paise = 0`). |

---

## 3. WS-MOD-01 Detailed Stage-by-Stage Tracker

| Stage | Milestone / Deliverable | Status | Detail & Reference |
| :---: | :--- | :---: | :--- |
| **Stage 0** | **Design Review & Decision Closure** | ✅ **COMPLETE** | Revised Design Specs v1.1 → v1.3.2 & Canonical Idempotency Issue B finalized; all 8 binding PO decisions confirmed. |
| **Stage 1** | **Migration 0030 & Drizzle Schema** | ✅ **APPROVED & COMPLETE** | `packages/db/migrations/0030_menu_modifiers.sql` (journal index `30`; `0028` used for P0-03, `0029` for P0-06) + Drizzle schemas verified in isolated PGlite (`WS-MOD-01-STAGE-1-DATABASE-COMPLETION-REPORT.md`). Unchanged. |
| **Stage 2** | **Full Application & Domain Implementation** | ✅ **APPROVED — IMPLEMENTATION CLOSED (22 Dec 2026)** | Backend domain/routes, API client, OpenAPI specs, Admin/Customer/KDS UIs, v1.3 Issue B canonical idempotency, v1.3.2 locking & `asso_app_user` release verification complete. Authoritative record: `WS-MOD-01-Stage-2-Final-Reconciled-Close-Out-Report.md`. |
| **Post-Stage 2 Gates** | **Manual Browser QA & Real PostgreSQL Concurrency** | 🟡 **OPEN GATES** | Manual browser QA checklist and 9 multi-connection PostgreSQL concurrency tests remain outstanding (`WS-MOD-01-Stage-2-Final-Reconciled-Close-Out-Report.md §8`). |

---

## 4. WS-MOD-01 Binding Product Owner Decisions Log

| # | Topic | Binding Rule | Verification Mechanism |
| :---: | :--- | :--- | :--- |
| **1** | **Selection Counting** | Count **distinct selected options**, not total quantities. | Group bounds `[min, max]` count distinct option IDs. Stacking is governed by `max_quantity_per_item`. Example: Cheese × 2, Paneer × 1, Olives × 3 = **distinct count 3**. |
| **2** | **Group Reuse** | Same rules wherever assigned. | `selection_mode`, `min_selections`, `max_selections`, and `is_required` reside on `modifier_groups`. Zero override columns on bridge table. |
| **3** | **Outlet Pricing** | Tenant-wide master add-on pricing. | `modifier_options.price_paise` is tenant master data, uniform across outlets in V1. |
| **4** | **Option Quantity** | Multiple units permitted within option limit. | `max_quantity_per_item >= 1` (default 1). Price multiplies by option quantity and item quantity. Recorded in `line_total_paise_snapshot`. |
| **5** | **Snapshot Timing** | Two-stage placement/release lifecycle. | Placement freezes validated options in `order_lines.modifier_selection_snapshot` (JSONB). Release materializes append-only `order_line_modifiers` (SQLSTATE 55000). |
| **6** | **Required Groups** | Mandatory requires minimum $\ge 1$. | Database check constraint: `CHECK (is_required = (min_selections >= 1))`. |
| **7** | **`DEC-MOD-CEIL-01`** | Option quantity bounds `1–20`. | `max_quantity_per_item` and `selected_quantity` ∈ `[1, 20]` enforced in DB CHECK and Fastify domain validation. |
| **8** | **`DEC-MOD-CEIL-02`** | Option price bounds `0–1,000,000` paise (₹10,000). | `price_paise` and `price_paise_snapshot` ∈ `[0, 1,000,000]` enforced in DB CHECK and Fastify domain validation. |

---

## 5. Truthful Manual QA Deferral Register

All five scenarios remain deferred under Development-First Execution Mode:

| Def ID | Scenario | Current Status | Pending Verification Condition |
| :---: | :--- | :---: | :--- |
| **DEF-QA-01** | Individual sticker print preview | 🟡 **DEFERRED** | Chrome print preview inspection on physical browser; assert 1-page output and no header/footer overflow. |
| **DEF-QA-02** | Bulk sticker-sheet preview & alignment | 🟡 **DEFERRED** | Render 24-up Avery 5160 / A4 grid; verify physical alignment without page drift. |
| **DEF-QA-03** | Standard reprint token equality | 🟡 **DEFERRED** | Camera scan of original vs reprint sticker; assert identical token strings. |
| **DEF-QA-04** | Manager QR Revoke & Rotate | 🟡 **DEFERRED** | Trigger Revoke & Rotate on Table 15 (Gen 1 $\to$ Gen 2); verify UI reflects Gen 2. |
| **DEF-QA-05** | Old QR rejection & new QR resolution on phone | 🟡 **DEFERRED** | Scan Gen 1 on physical phone (assert HTTP 410); scan Gen 2 (assert active session opens). |
| **SP-21 QA** | WS-MOD-01 Stage 2 manual browser QA | 🟡 **OUTSTANDING** | Deferred release-readiness gate tracked in `WS-MOD-01-Stage-2-Final-Reconciled-Close-Out-Report.md §8`. |

---

## 6. Activity & Change Log

| Date (UTC) | Actor | Milestone / Action | Reference Document |
| :--- | :--- | :--- | :--- |
| **2026-11-23 11:02** | Antigravity | **Task 1.6.4 Executed & Verified:** Fixed guest-session timestamp consistency via `statement_timestamp()` CTE in `transaction-context.ts`. Added regression tests (Suite 27 Test 2.7). Concurrency evidence classified (Categories A, B, C). | `task-1-6-4-session-refresh-and-concurrency-audit-report.md` |
| **2026-11-23 18:35** | Antigravity | **Master Project Completion Audit:** Published comprehensive READ-ONLY audit of Restaurant V1. Established baseline (936 tests, 31 suites). Resolved Task 1.6 naming conflict. Declared master verdict `DEVELOPMENT INCOMPLETE`. Defined 6 prioritized workstreams. | `master-project-completion-audit-report.md` |
| **2026-11-25 02:42** | Antigravity | **WS-MOD-01 Architectural Design Review:** Evaluated initial design proposal. Endorsed Alternative 2 relational model, integer paise math, and two-stage snapshot model. | `ws-mod-01-sp21-modifier-engine-design-review.md` |
| **2026-11-25 02:49** | Antigravity | **WS-MOD-01 Revised Design Spec v1.1 Review:** Verified incorporation of 6 binding PO decisions, group-nested request structure, and mathematical reconciliation. | `ws-mod-01-sp21-revised-design-specification-v1-1-review.md` |
| **2026-11-25 03:30** | Antigravity | **WS-MOD-01 Specification Correction 1.2 (Final Pre-Flight):** Corrected selection-counting to distinct option IDs, added `line_total_paise_snapshot` with overflow protection, finalized composite FKs with `ON DELETE RESTRICT`, canonicalized idempotency hash, and reconciled KDS column status (genuinely missing in DB). | `WS-MOD-01-SP21-Design-v1.2-Final-Preflight-Review.md` |
| **2026-11-26 15:20** | Antigravity | **Initialized Restaurant V1 Execution Tracker:** Established central live tracker in `docs/decisions/restaurant-v1-execution-tracker.md` to persist milestone progress across workstreams. | User Request ("keep a track") |
| **2026-12-22** | Product Owner | **Formal Approval — WS-MOD-01 Stage 2:** Status set to **APPROVED — IMPLEMENTATION CLOSED** under governing design SP-21 Design v1.3.2 and canonical idempotency Issue B. Manual browser QA, 9 real PostgreSQL concurrency tests, hosted Supabase Auth/migrations (`0027–0030`), tax/legal (`B-01`/`B-06`), and `DEF-QA-01..05` remain open. Does **not** authorize `WS-POS-01`, `WS-PAY-01`, `Task 1.7`, hosted Supabase access, persistent migrations, changes to `0030`/`order_lines` privileges, mock reset, commit, push, or deployment. | `WS-MOD-01-Stage-2-Final-Reconciled-Close-Out-Report.md` |
