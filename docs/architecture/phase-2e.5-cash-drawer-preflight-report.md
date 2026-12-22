# Phase 2E.5 — Cash Drawer Accounting Preflight Audit & Blocker Report

**Document ID:** `QA-2E.5-CASH-DRAWER-PREFLIGHT`  
**Directive Reference:** `PO-DIR-2E.5-IMPLEMENTATION-01` (§2 Mandatory Preflight)  
**Authority:** Product Owner Directive  
**Date:** 09 November 2026  
**Status:** **RESOLVED & IMPLEMENTED — OPTION 3 FORMAL SHIFT & FLOAT MANAGEMENT LEDGER APPROVED VIA PO-DIR-2E.5-CASH-DRAWER-MODEL-01**  

---

## 1. Executive Summary & Gating Mandate

Section 2 of Product Owner Directive `PO-DIR-2E.5-IMPLEMENTATION-01` establishes a mandatory preflight condition:

> *"Before implementing `getDailyPosTenderSummary` or day-close variance calculations, inspect the existing schema and domain operations for:
> - Opening cash float.
> - Actual accepted cash tenders.
> - Confirmed physical cash refunds.
> - Cash drops and bank deposits.
> - Cash paid-outs and additions.
> - Existing shift-opening and shift-closing records.
> - Staff attribution for each cash movement.
>
> Identify the authoritative ledger or event source for each item.
> Establish the expected closing cash formula from the existing approved data sources. The formula must account for all supported cash movements and must never infer a cash movement from a non-cash payment record.
> Do not silently omit a movement category.
> If any material cash movement is not represented or reliably auditable, stop the relevant implementation and submit a focused Product Owner blocker report. Do not invent opening float, paid-outs, cash drops or other accounting behavior."*

In accordance with this directive, an exhaustive inspection of all database schemas (`packages/db/src/schema/`), migrations (`0000` through `0020`), and domain services (`services/api/src/domain/`) was conducted.

### Preflight Audit Verdict:
1. **Supported & Auditable Cash Movements:**
   - **Accepted Cash Tenders:** Authoritative in `payments` where `payment_method = 'Cash'`, minus `payment_void_events`. Fully attributed to staff (`recorded_by_staff_id`, `voided_by_staff_id`).
   - **Confirmed Physical Cash Refunds:** Authoritative in `refund_records` and `order_payment_refunds` (where `refund_channel = 'Cash'` and `status = 'Confirmed'`). Fully attributed to staff (`refunded_by_staff_id`, `confirmed_by_staff_id`).
2. **Missing / Unrepresented Cash Movements:**
   - **Opening Cash Float:** **DOES NOT EXIST.** Zero tables, columns, or domain operations exist.
   - **Cash Drops & Bank Deposits:** **DOES NOT EXIST.**
   - **Cash Paid-Outs & Additions:** **DOES NOT EXIST.**
   - **Shift-Opening Records:** **DOES NOT EXIST.**
3. **Mathematical Consequence:**
   If the software calculates expected closing cash solely as $\sum \text{Cash Payments} - \sum \text{Cash Voids} - \sum \text{Cash Refunds}$, any restaurant till containing an opening float (e.g. ₹2,000 in small change) will falsely compute an artificial cash overage of $+₹2,000$ (200,000 paise). This exceeds the 100,000 paise Tier 3 escalation threshold on **every single balanced shift**, triggering false manager escalations and owner alerts.
4. **Action Taken:**
   In strict obedience to Section 2, implementation of `getDailyPosTenderSummary` variance calculations and `executeBusinessDayClose` variance gating is **PAUSED**. Zero unapproved accounting behavior has been invented. This report is submitted for Product Owner direction.

---

## 2. Item-by-Item Preflight Ledger Inventory

| Cash Movement Category | Authoritative Source in Repository | Ledger Table & Column | Staff Attribution | Represented & Auditable? |
| :--- | :--- | :--- | :--- | :---: |
| **1. Opening Cash Float** | **NONE** | None exists in migrations 0000–0020. | None captured | ❌ **UNREPRESENTED** |
| **2. Accepted Cash Tenders** | `payments` minus `payment_void_events` | `payments.amount_paise` where `payment_method = 'Cash'` | `payments.recorded_by_staff_id` | ✅ **REPRESENTED & AUDITABLE** |
| **3. Confirmed Cash Refunds** | `refund_records` & `order_payment_refunds` | `amount_paise` where `status = 'Confirmed'` | `refunded_by_staff_id` / `confirmed_by_staff_id` | ✅ **REPRESENTED & AUDITABLE** |
| **4. Cash Drops / Deposits** | **NONE** | None exists in migrations 0000–0020. | None captured | ❌ **UNREPRESENTED** |
| **5. Cash Paid-Outs / Adds** | **NONE** | None exists in migrations 0000–0020. | None captured | ❌ **UNREPRESENTED** |
| **6. Shift-Opening Records** | **NONE** | None exists in migrations 0000–0020. | None captured | ❌ **UNREPRESENTED** |
| **7. Staff Attribution** | Present for items 2 & 3 | FK to `staff_users.id` on tender & refund rows | Validated via RBAC | 🟡 **PARTIAL (Tender/Refund only)** |

---

## 3. The Accounting Formula Dilemma

### 3.1 The Supported Data Formula
From the tables and events that exist in the repository, the only computable cash metric is:

$$\mathbf{Net\ Cash\ Tender\ Intake} = \sum \text{payments (Cash)} - \sum \text{voids (Cash)} - \sum \text{confirmed\_cash\_refunds}$$

### 3.2 The Physical Reality
In restaurant operations, physical cash in a drawer at closing time ($C_{\text{physical}}$) is:

$$C_{\text{physical}} = \text{Opening Float} + \text{Net Cash Tender Intake} - \text{Cash Drops} - \text{Paid Outs} + \text{Paid Ins} \pm \text{Operational Error}$$

### 3.3 The Distortion
If the system expects:
$$\text{Expected Closing Cash} = \text{Net Cash Tender Intake}$$
Then a cashier with a standard ₹2,000 opening float and ₹5,000 in net sales will have ₹7,000 in their till:
$$\text{Variance} = ₹7,000 - ₹5,000 = +\mathbf{₹2,000\ (200,000\ paise)}$$

Under the approved **SP-17 Choice 17.3 Tiered Policy**:
- $\le 10,000$ paise ($\le ₹100$): Normal supervisor close.
- $10,001$ to $100,000$ paise ($₹100$–$₹1,000$): Mandatory second manager approval.
- $> 100,000$ paise ($> ₹1,000$): Second manager approval + mandatory incident note + **Business Owner alert**.

Because ₹2,000 $> ₹1,000$, a completely balanced drawer will falsely trip the highest escalation threshold on every shift.

---

## 4. Proposed Solutions for Product Owner Selection

To resolve this blocker without inventing unapproved accounting behavior, three architectural options are formulated:

### Option 1: Declared Opening Float at Day Close (Recommended)
- **Concept:** Do not invent a complex shift-opening lifecycle. Instead, when the supervisor executes `executeBusinessDayClose`, the API requires two explicit cash inputs:
  1. `opening_float_paise`: The opening cash float present in the drawer at the start of trading (e.g. ₹2,000 / 200,000 paise).
  2. `physical_cash_paise`: The total cash counted in the drawer at close (e.g. ₹7,000 / 700,000 paise).
- **Formula:**
  $$\text{Expected Closing Cash} = \text{opening\_float\_paise} + \text{Net Cash Tender Intake}$$
  $$\text{Cash Variance} = \text{physical\_cash\_paise} - \text{Expected Closing Cash}$$
- **Pros:** 
  - 100% mathematically correct and eliminates false escalations.
  - Requires zero new tables (both inputs are stored in `day_close_records` in Migration 0021).
  - Matches standard hospitality closeout procedures where cashiers declare their float.
- **Cons:** Relies on supervisor entering the float accurately at close.

### Option 2: Pure Net Cash Tender Balancing (Sales-Only Count)
- **Concept:** The software explicitly defines its scope as **Cash Tender Balancing**, NOT full cash drawer custody.
  - The UI and API prompt the cashier to count and enter ONLY the cash collected from sales:
    $$\text{entered\_cash\_tender\_paise} = \text{Total Cash in Till} - \text{Float Set Aside}$$
  - Formula:
    $$\text{Expected Cash} = \text{Net Cash Tender Intake}$$
    $$\text{Cash Variance} = \text{entered\_cash\_tender\_paise} - \text{Expected Cash}$$
- **Pros:** Zero float tracking required.
- **Cons:** Requires cashiers to manually separate their float before counting, which introduces manual counting mistakes.

### Option 3: Dedicated Cash Float & Drawer Ledger (Scope Expansion)
- **Concept:** Expand Migration 0021 to include formal shift lifecycle tables:
  - Table `cash_drawer_shifts`: `(id, tenant_id, outlet_id, opened_by_staff_id, opening_float_paise, opened_at, closed_at, status)`.
  - Table `cash_drawer_drops`: `(id, shift_id, amount_paise, drop_type, staff_id, reason)`.
- **Pros:** Enterprise-grade cash custody.
- **Cons:** Substantial scope expansion delaying Phase 2E.5.

---

## 5. Architectural Recommendation

$$\mathbf{RECOMMENDED:\ Option\ 1\ (Declared\ Opening\ Float\ at\ Day\ Close)}$$

Under Option 1:
1. `day_close_records` (Migration 0021) captures:
   - `opening_float_paise` (integer, default 0).
   - `physical_cash_paise` (integer, not null).
   - `net_cash_tender_paise` (calculated from `payments` minus voids and cash refunds).
   - `expected_cash_paise` = `opening_float_paise + net_cash_tender_paise`.
   - `cash_variance_paise` = `physical_cash_paise - expected_cash_paise`.
2. This resolves the preflight blocker immediately, preserves all approved SP-17 thresholds, and introduces zero schema overhead.

---

## 6. Implementation Resolution

**Product Owner Authority:** Directive `PO-DIR-2E.5-CASH-DRAWER-MODEL-01` formally approved **Option 3: Formal Shift & Float Management Ledger** with a focused cash-drawer lifecycle and append-only movement ledger.

**Status:** **RESOLVED & IMPLEMENTED**
1. Migration `0021_cash_drawer_and_business_day_close.sql` deployed with:
   - `cash_drawer_shifts` (strict opening float, physical closing count, single-open partial unique index, closure coherence constraint `chk_cash_drawer_shifts_closure_coherence`).
   - `cash_drawer_movements` (append-only ledger for `CASH_DROP`, `CASH_PAYOUT`, `CASH_ADDITION` guarded by SQLSTATE 55000 immutability trigger).
   - `business_day_close_records` (immutable business-day operational snapshot guarded by SQLSTATE 55000 immutability trigger and unique date constraint).
   - Forced RLS with restrictive tenant isolation policies across all new tables.
2. Domain services implemented in `services/api/src/domain/business-date-service.ts`, `cash-drawer-service.ts`, and `reconciliation-service.ts` adhering to the approved Expected Cash Formula:
   $$\text{Expected Cash} = \text{Opening Float} + \text{Accepted Cash} - \text{Voided Cash} - \text{Confirmed Cash Refunds} - \text{Drops} - \text{Payouts} + \text{Additions}$$
3. Fastify staff routes, client SDK bridge, and OpenAPI documentation updated.
4. Fully verified via automated tests: Suite 26 in `pglite-isolated-migration-rls.test.mjs` (353 total passing tests) and `staff-reports-reconciliation-api.test.mjs` (211 total passing API tests). Total test suite: 564 passing tests with 0 failures.

