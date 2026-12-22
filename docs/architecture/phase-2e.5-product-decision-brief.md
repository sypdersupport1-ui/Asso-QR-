# Phase 2E.5 — Product Decision & Architecture Discovery Brief
## Reconciliation & Reporting (SP-17, Q-025, DEC-038)

**Document ID:** `PHASE-2E.5-PRODUCT-DECISION-BRIEF`  
**Directive Reference:** `PO-SPRINT-2E.5-DISCOVERY-01`  
**Authority:** Product Owner  
**Date:** 09 November 2026  
**Status:** **DISCOVERY COMPLETED — READY FOR PRODUCT OWNER DECISIONS**  
**Implementation Authorization:** **LOCKED / NOT GRANTED (Discovery Only)**  

---

## 1. Executive Summary & Objective

Phase 2E.4A-2 is formally closed and its implementation baseline frozen (`docs/architecture/phase-2e.4a-2-closure-record.md`). All transaction collection, payment holds, bill settlement, receipt refunding, and replacement order workflows are verified across 521 passing automated tests.

This decision brief resolves the governance, architectural, and operational questions required to unlock **Phase 2E.5 (Reconciliation & Reporting)**, the final milestone of the Phase 2E Billing & Payment subsystem.

Phase 2E.5 bridges real-time transaction recording with daily restaurant operational accounting:
1. End-of-shift physical cash drawer balancing.
2. Electronic tender settlement batch verification (EDC card slips and soundbox UPI).
3. Sensitive financial correction auditing (voids, walkout write-offs, manager discounts, and refunds).
4. Aging oversight of unallocated customer receipts (`external_money_receipts`).
5. Tamper-evident business-day closure.

This document formulates the trade-offs, consequences, and recommendations for four key decisions:
- **SP-17 Choice 17.1:** Business-Day Close Enforcement Model (Strict vs. Carry-Forward).
- **SP-17 Choice 17.3:** Day Close Authorization & Custody (Single vs. Dual Custody with Escalation).
- **Q-025:** Report Viewing and Day Close Permission Separation (`pos.reports.view` vs. `pos.day_close.execute`).
- **DEC-038:** Business-Day Cutoff Time (04:00 AM local time evaluation and transaction attribution).

---

## 2. SP-17 Choice 17.1 — Business-Day Close Model

### 2.1 The Operational Problem
A restaurant concludes its business day at the designated cutoff (e.g. 04:00 AM). At this boundary, the cash drawer must be balanced, credit card terminal batches must be settled, and cash intake must be prepared for bank deposit.

However, dining operations frequently have active tables spanning past the cutoff (e.g., late-night guests seated at 02:30 AM who remain dining and drinking at 04:00 AM).

### 2.2 Alternative A: Option 17.1A — Strict Financial Close
Under Option 17.1A, the system strictly forbids executing the business-day close while **any** bill remains `Open`, **any** table session remains active, **any** order is in `AwaitingPayment` or `AwaitingStaffAcceptance`, or **any** financial exception is unresolved.

#### Operational & Reconciliation Consequences:
1. **Late-Night Shift Deadlock:** A single table of patrons dining past the cutoff completely paralyzes shift closing. The night-shift cashier cannot count their cash drawer, hand over physical cash to the safe, or clock out until the patrons leave.
2. **Perverse Staff Incentives:** In real restaurant operations, when software blocks shift closure until all tables are settled, staff are pressured to commit harmful operational workarounds:
   - Forcing premature checkout or eviction of paying diners.
   - Fictitiously settling bills with cash and "re-entering" them the next day.
   - Fraudulently cancelling or writing off active orders just to force the system to permit day close.
3. **Banking Delay:** Morning bank deposit preparation is delayed because night-shift totals cannot be finalized.

### 2.3 Alternative B: Option 17.1B — Audited Operational Close with Carry-Forward
Under Option 17.1B, closing the business day is treated as a **financial accounting and cash reconciliation event**, not a destructive table-terminating event. It summarizes, reconciles, and locks the tender intake collected up to that moment, while allowing genuinely active dine-in table sessions and their open bills to carry forward across the cutoff into the next business date.

#### Architectural Invariants & Attribution Rules:
1. **Zero Fictitious Mutations:** Active table sessions and bills are neither closed, cancelled, nor modified. They retain their original `session_id`, `bill_id`, and `created_at` timestamp.
2. **Immutable Day-Close Snapshot:** At close, `day_close_records` captures an immutable array of `carried_forward_session_ids` and `carried_forward_bill_ids`, recording their unbilled/unsettled amounts at that precise timestamp.
3. **Subsequent Order Attribution:** New orders placed on a carried-forward table after the cutoff time receive `orders.business_date` equal to the **new** business date.
4. **Subsequent Payment Attribution:** Payments collected on a carried-forward bill after the day close are recorded in the new trading day's cash drawer and card batch. `payments.recorded_at` is assigned to the current open business date.
5. **Bill Settlement Attribution:** When the carried-forward bill is eventually settled, the closed bill summary reports its total revenue, while individual payments are recognized on the dates they were physically collected.
6. **Prior-Period Cross-Reference:** If an external payment collected on date $D$ was allocated to a bill that settles on date $D+1$, both the receipt date and settlement date are preserved without modifying date $D$'s closed ledger.

### 2.4 Comparison Summary
| Evaluation Dimension | Option 17.1A (Strict Financial Close) | Option 17.1B (Operational Close w/ Carry-Forward) |
| :--- | :--- | :--- |
| **Shift Handover Feasibility** | ❌ Blocked if patrons seated past cutoff | ✅ Clean cashier handover regardless of seated tables |
| **Cash Drawer Reconciliation** | ❌ Delayed until venue completely empty | ✅ Immediate reconciliation of physical cash float |
| **Patron Dining Experience** | ❌ Staff incentivized to rush/evict patrons | ✅ Guests dine undisturbed across date boundary |
| **Audit Provenance Integrity** | ⚠️ High risk of staff falsifying settlements | ✅ 100% Transparent, immutable carry-forward ledger |
| **Implementation Complexity** | 🟢 Low (simple count query check) | 🟡 Moderate (snapshot carry-forward tracking) |

### 2.5 Architectural Recommendation
$$\mathbf{RECOMMENDED:\ Option\ 17.1B\ (Audited\ Operational\ Close\ with\ Carry-Forward)}$$

Option 17.1B is the only policy that reflects real-world hospitality reality while preserving complete financial truth.

---

## 3. SP-17 Choice 17.3 — Day Close Authorization and Custody

### 3.1 The Governance Trade-Off
A business-day close records the physical cash counted in the drawer against system-calculated cash tender. A discrepancy indicates either cashier data-entry error, physical till shortage/theft, or unrecorded cash transactions.
- If day close is restricted to dual custody in all cases, lean late-night shifts (where only one supervisor is on duty) are blocked.
- If day close allows unmonitored single-actor execution, cash shortages can be silently concealed.

### 3.2 Evaluation of Alternatives

#### Alternative 1: Single Supervisor Close (All Cases)
- **Rule:** A single staff member with `pos.day_close.execute` can finalize the day close, regardless of cash variance amount.
- **Consequence:** High operational velocity, but creates a material fraud vector where an on-duty supervisor can pocket cash and submit a short count without peer or manager oversight.

#### Alternative 2: Dual Custody with Variance Escalation (Recommended)
- **Rule:** 
  1. A single supervisor can close a **balanced** business day (or one where cash variance is within an approved tolerance).
  2. If the physical cash discrepancy or unresolved exceptions exceed approved policy thresholds, the close escalates and requires secondary manager approval (`pos.day_close.escalation_approve`).

### 3.3 Explicit Threshold Proposals for Product Owner Selection

| Policy Model | Threshold Definition | Operational Behavior | Pros & Cons |
| :--- | :--- | :--- | :--- |
| **Threshold Option 1: Fixed Absolute Variance** | Absolute cash variance $> \mathbf{₹200}$ (20,000 paise). | Any discrepancy over ₹200 requires a second manager. | • Simple to understand and audit.<br>• May be too tight for high-volume venues ($> ₹1,00,000$ cash daily). |
| **Threshold Option 2: Tiered Monetary Threshold** *(Recommended)* | • $\le \mathbf{₹100}$ (10,000 paise): Single supervisor close with warning log.<br>• $>\mathbf{₹100}$ to $\le \mathbf{₹1,000}$: Dual custody required.<br>• $>\mathbf{₹1,000}$: Dual custody + mandatory incident report + Business Owner alert. | Graduated escalation matching risk to variance size. | • Highly practical for operations.<br>• Prevents small coin/change rounding issues from blocking shifts.<br>• Captures material losses for owner review. |
| **Threshold Option 3: Percentage / Hybrid Threshold** | Greater of $\mathbf{₹200}$ or $\mathbf{0.5\%}$ of gross cash intake. | Scales automatically with venue turnover. | • Dynamically adapts to quiet vs rush days.<br>• Slightly more complex for cashiers to predict. |

### 3.4 Unresolved Exceptions Triggering Escalation
In addition to cash drawer variance, the following open exceptions must trigger mandatory escalation:
1. **Unapproved Walkout Write-Offs:** Any bill with requested write-off lacking manager authorization under SP-10.
2. **Active Payment Hold Beyond Cap:** An order in `AwaitingPayment` that exceeded the payment hold cap without being transitioned to `Expired` or `Cancelled`.
3. **Unresolved Payment Reference Collisions:** Two active bills claiming the same EDC slip / UTR under investigation (SP-16).
*(Note: Active table sessions carrying forward under Option 17.1B are normal operational lifecycles and do NOT trigger escalation).*

### 3.5 Lean Night-Shift Policy: Handling Unavailable Second Managers
In standalone outlets or late-night shifts, only one supervisor may be present at 04:00 AM. If an escalation threshold is tripped, the software must not strand staff or leave drawers unlocked:
- **"Conditional Close with Manager Flag":**
  1. The on-duty supervisor enters a mandatory explanatory incident note detailing the discrepancy.
  2. The day close completes with `status = 'ClosedWithException'`.
  3. The system locks the night shift's cash totals and emits an automated high-priority notification to the Business Owner / General Manager.
  4. The morning opening supervisor must formally acknowledge the exception before unlocking the register for the new trading day.

---

## 4. Q-025 — Reports & Day Close Permissions

### 4.1 RBAC Model Inspection
Inspection of `packages/db/src/schema/rbac.ts` and Migration `0006_graceful_ultimo.sql` confirms:
1. Permissions are cataloged strings (e.g. `'reports.view'`, `'pos.collect_payment'`).
2. Role templates (`role_templates`) are tenant-scoped and customized per brand.
3. System templates exist: `Business Owner`, `Manager`, `Shift Supervisor`, `Cashier`, `Kitchen Staff`.
4. Authorization is enforced at the Fastify route layer via `verifyStaffPrincipal` and `checkPermission`.

### 4.2 Proposed Granular Permissions for Phase 2E.5

To ensure principle of least privilege, three distinct permissions are defined:

1. **`pos.reports.view` (or seeded `reports.view`):**
   - Permits viewing daily POS tender summaries, void/write-off audit trails, and unallocated receipt aging reports.
   - **Zero mutation capability:** Cannot count cash, execute day close, or modify balances.
2. **`pos.day_close.execute`:**
   - Permits entering physical cash counts, reviewing variance, and executing a balanced business-day close (or conditional close under single-custody policy).
3. **`pos.day_close.escalation_approve`:**
   - Authorizes secondary dual-custody approval when cash variance or unresolved exceptions exceed policy thresholds.
   - **Anti-Self-Approval Invariant:** The staff member executing the day close cannot approve their own escalation.

### 4.3 Proposed Role-to-Permission Matrix for Product Owner Approval

| System Role Template | `pos.reports.view` | `pos.day_close.execute` | `pos.day_close.escalation_approve` | Justification & Operational Boundary |
| :--- | :---: | :---: | :---: | :--- |
| **Business Owner** | ✅ **YES** | ✅ **YES** | ✅ **YES** | Full tenant root authority across all outlets. |
| **Restaurant Manager** | ✅ **YES** | ✅ **YES** | ✅ **YES** | Full operational management across assigned outlet(s). |
| **Shift Supervisor** | ✅ **YES** | ✅ **YES** | ❌ **NO** | Can view shift reports and close balanced drawer; cannot self-approve large cash shortages. |
| **Cashier** | ❌ **NO** | ❌ **NO** | ❌ **NO** | Collects counter tender only; denied access to day close and sensitive financial audit reports. |
| **Server / Waiter** | ❌ **NO** | ❌ **NO** | ❌ **NO** | Order creation only; zero financial reporting access. |
| **Kitchen Staff** | ❌ **NO** | ❌ **NO** | ❌ **NO** | KDS ticket viewing only; zero financial reporting access. |

#### Tenant Isolation Guarantee:
All permission checks evaluate both `tenant_id` and assigned `outlet_id`. A Manager assigned to Outlet A cannot view reports or close the day for Outlet B.

---

## 5. DEC-038 — Business-Day Cutoff & Timezone Alignment

### 5.1 Evaluation of the Provisional 04:00 AM Local Cutoff
In food service operations, the calendar date rollover at midnight (00:00:00) does not correspond to the end of a trading cycle. Restaurants, pubs, and late-night food outlets operate continuously through midnight until 01:00 AM, 02:00 AM, or 03:00 AM.
- Defining the business day as calendar midnight creates split accounting: a single dinner service spanning 11:30 PM to 01:30 AM would have appetizers recorded on Date $D$ and entrees/payments on Date $D+1$.
- The provisional **04:00 AM local cutoff** provides an optimal boundary: virtually all evening dining establishments are closed by 04:00 AM, while breakfast services rarely open before 05:00 AM.

### 5.2 Business Date Assignment Algorithm
The business day $D$ is defined as starting at `04:00:00` local time on calendar date $D$ and ending at `03:59:59.999` local time on calendar date $D+1$.

For any timestamp $t$ evaluated in the outlet's configured IANA timezone (`outlets.timezone`, e.g. `'Asia/Kolkata'`):

$$\text{Local Time } (H, M) = \text{ExtractHourMinute}(t, \text{timezone})$$

$$\text{business\_date}(t) = \begin{cases} 
\text{LocalDate}(t) - 1 \text{ day} & \text{if } H < 4 \\
\text{LocalDate}(t) & \text{if } H \ge 4 
\end{cases}$$

#### Concrete Real-World Examples (IST — Asia/Kolkata):
- Order released on **10 Nov 2026 at 01:30 AM IST:** Assigned to Business Date **`2026-11-09`**.
- Order released on **10 Nov 2026 at 03:55 AM IST:** Assigned to Business Date **`2026-11-09`**.
- Order released on **10 Nov 2026 at 04:05 AM IST:** Assigned to Business Date **`2026-11-10`**.

### 5.3 Delayed Payment Callbacks and Prior-Period Adjustments
**Absolute Invariant:** Once business date $D$ is closed, its committed totals in `day_close_records` are permanently immutable.

If an asynchronous provider webhook confirmation, delayed bank settlement, or customer refund arrives on date $D+2$ for a transaction originated on date $D$:
1. The transaction is recorded in the **current open business date** ($D+2$) with `recorded_at = now()`.
2. The transaction record preserves the foreign key to the original order/bill from date $D$.
3. In daily reporting, it is classified under **Prior-Period Adjustments**, ensuring today's cash and bank deposits match today's bank statements without rewriting historical day-close reports.

### 5.4 Storage & Timezone Architecture
- `outlets.timezone`: Already established in schema (`packages/db/src/schema/tenants.ts` line 27). Stores standard IANA identifiers (`'Asia/Kolkata'`).
- **Platform Default vs Outlet Override:**
  - Recommended: Adopt **04:00 AM local time** as the standard platform default.
  - Architecture provision: In forward-only Migration `0021`, include `outlets.business_day_cutoff_time` (text, default `'04:00'`) to permit future outlet-specific customization (e.g. 24-hour diners choosing 06:00 AM).
- **Representation in `day_close_records`:**
  - `business_date`: `date` (e.g. `'2026-11-09'`).
  - `cutoff_time`: `text` (e.g. `'04:00'`).
  - `outlet_timezone`: `text` (e.g. `'Asia/Kolkata'`).
  - `closed_at`: `timestamp with time zone` (e.g. `'2026-11-10T04:12:35Z'`).

---

## 6. Phase 2E.5 Scope Validation

All four proposed domain deliverables were reviewed against existing schemas and financial invariants:

### 6.1 Deliverable 1: `getDailyPosTenderSummary`
- **Objective:** Aggregate net tender intake and compare against physical drawer count.
- **Source Ledgers:** `payments`, `payment_void_events`, `refund_records`, `order_payment_refunds`.
- **Aggregation Rules:**
  - `Cash Intake` = $\sum \text{payments (Cash)} - \sum \text{voids (Cash)} - \sum \text{confirmed\_refunds (Cash)}$.
  - `Card Intake` = $\sum \text{payments (Card)} - \sum \text{voids (Card)} - \sum \text{confirmed\_refunds (Card)}$.
  - `UPI Intake` = $\sum \text{payments (UPI)} - \sum \text{voids (UPI)} - \sum \text{confirmed\_refunds (UPI)}$.
  - `ExternalReceipt Volume` = $\sum \text{payments (ExternalReceipt)}$. *(Reported in separate informational category; ₹0 cash impact)*.
  - `Cash Drawer Variance` = $\text{Physical Cash Entered} - \text{Net Cash Intake}$.

### 6.2 Deliverable 2: `getVoidAndWriteOffAuditReport`
- **Objective:** Complete audit trail of non-standard financial events.
- **Source Ledgers:** `payment_void_events`, `bill_adjustments` (WalkoutWriteOff), `refund_records`, `order_payment_refunds`, `external_receipt_reversals`.
- **Output:** Categorized audit records with operator staff ID, authorizing manager ID (`approval_request_id`), reason code, timestamp, and amount in integer paise.

### 6.3 Deliverable 3: `getUnallocatedReceiptAgingReport`
- **Objective:** Visibility into customer funds in `external_money_receipts` where `status = 'Unresolved'`.
- **Aging Buckets:**
  - Fresh ($< 24$ hours).
  - Attention Needed ($24$ to $48$ hours).
  - Escalated ($3$ to $7$ days).
  - Stale ($> 7$ days).
- **Metadata:** Original order ID, customer phone/contact (if captured), payment tender, and remaining unallocated balance in integer paise.

### 6.4 Deliverable 4: `executeBusinessDayClose`
- **Objective:** Execute business-day closure and generate immutable snapshot.
- **Source Ledgers:** Creates row in `day_close_records` (Migration 0021).
- **Execution Rules:**
  - Idempotent: Repeated submissions with same `Idempotency-Key` return identical committed record.
  - Single Close per Date: Unique constraint `UNIQUE (tenant_id, outlet_id, business_date)` prevents duplicate day closes for the same date.
  - Enforces carry-forward under Option 17.1B.
  - Enforces dual-custody threshold checks under Choice 17.3.

### 6.5 Boundary Confirmation
- **Option 5A Tax Boundary Preserved:** Reports track commercial tender totals, write-offs, and discounts strictly in integer paise. Zero statutory GST filing, GSTR-1 tables, or tax invoicing logic is included.
- **Zero External Dependencies:** Operates 100% locally on PostgreSQL / PGlite. Requires zero live payment gateway connectivity and zero access to hosted Supabase.

---

## 7. Mandatory Architectural Guardrails

Implementation of Phase 2E.5 must adhere to the following non-negotiable guardrails:
1. **Phase 2E.4A-2 Baseline Frozen:** Zero functional changes to completed replacement order or refund logic.
2. **Immutable Append-Only Discipline:** `day_close_records` allows `INSERT` and `SELECT` only; `UPDATE` and `DELETE` are completely revoked from `asso_app_user` with append-only SQLSTATE 55000 triggers.
3. **Integer Paise Precision:** All revenue, cash counts, variances, and write-offs are integers. Floating-point arithmetic is strictly prohibited.
4. **Tenant Isolation:** All queries filter on `tenant_id` and `outlet_id` with forced RLS active.
5. **No Historical Mutation:** Closing a day never alters previously closed day records or historical payment rows.

---

## 8. Questions Requiring Product Owner Approval

To transition Phase 2E.5 from Discovery to Implementation, the Product Owner is requested to confirm choices on the following four decisions:

### Question 1: SP-17 Choice 17.1 — Business-Day Close Model
- **(Recommended) Option 17.1B:** Audited Operational Close with Carry-Forward (permits shift/cash closure while carrying forward active dine-in tables across the cutoff).
- **Option 17.1A:** Strict Financial Close (blocks day closure if any table session or bill remains open).

### Question 2: SP-17 Choice 17.3 — Day Close Authorization & Custody
- **(Recommended) Tiered Dual Custody (Option 2):** Single supervisor close for cash variance $\le ₹100$; dual custody required for variance between $₹100$ and $₹1,000$; dual custody plus owner alert for $> ₹1,000$. Conditional close with explanation flag permitted for lean shifts when second manager is unavailable.
- **Option 1:** Fixed Absolute Variance Threshold ($> ₹200$ requires dual custody).
- **Option 3:** Single Supervisor Close in all cases.

### Question 3: Q-025 — Role-to-Permission Matrix
- **(Recommended) Three-Tier Permission Separation:**
  - `pos.reports.view` granted to `Business Owner` and `Restaurant Manager`.
  - `pos.day_close.execute` granted to `Business Owner`, `Restaurant Manager`, and `Shift Supervisor`.
  - `pos.day_close.escalation_approve` granted to `Business Owner` and `Restaurant Manager`.
  - `Cashier`, `Server`, and `Kitchen Staff` have zero reporting or day-close access.

### Question 4: DEC-038 — Business-Day Cutoff
- **(Recommended) Approve 04:00 AM Local Time as Platform Default:** Cutoff evaluated using `outlets.timezone` with provision for outlet-level configuration in Migration 0021.
- **Alternative:** Midnight (00:00:00) strict calendar cutoff.

---

## 9. Definition of Done & Acceptance Criteria for Phase 2E.5

Once authorized, Phase 2E.5 implementation must satisfy the following criteria:
1. `getDailyPosTenderSummary` correctly breaks down Cash, Card, UPI, and `ExternalReceipt` amounts with 100% mathematical accuracy ($N = \sum \text{payments} - \sum \text{voids} - \sum \text{refunds}$).
2. Cash drawer variance is computed cleanly without corrupting transaction history.
3. `getVoidAndWriteOffAuditReport` exposes 100% of voids, walkout write-offs, and refunds with mandatory staff and reason attribution.
4. `getUnallocatedReceiptAgingReport` correctly categorizes unresolved receipts across the four aging buckets.
5. `executeBusinessDayClose` creates an immutable `day_close_records` row, prevents duplicate day closes for the same date, and records carried-forward sessions under Option 17.1B.
6. Forward-only Migration `0021_business_day_close_records.sql` passes Drizzle round-trip validation with forced RLS and SQLSTATE 55000 triggers.
7. Automated test suite (PGlite Suite 26 + Fastify API test file) passes with 100% success and zero regressions across all 521 existing tests.

---

## 10. Completion Classification

I formally classify this discovery brief as:

$$\mathbf{READY\ FOR\ PRODUCT\ OWNER\ DECISIONS}$$

No technical or architectural blockers prevent Phase 2E.5 implementation. Upon Product Owner selection on Questions 1 through 4, Phase 2E.5 will become immediately ready for **Product Owner Implementation Authorization**.

