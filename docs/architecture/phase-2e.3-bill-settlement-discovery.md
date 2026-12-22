# ASSO QR Order — Phase 2E.3 Discovery & Architecture Plan
## Bill Settlement, Adjustments, Financial Write-Offs, and Table Turnover

**Document ID:** ARCH-PLAN-2E.3-20261106  
**Version:** 1.0.0  
**Date:** 06 November 2026  
**Status:** Discovery & Architectural Design (Pre-Implementation Gate)  
**Authority:** System Architect Directive, Blueprint v0.2 §4, §11; Decision Register v0.7 §3.3, §5.4, §5.5, §6, §7; PRD v1 Draft §14  

---

## 1. Existing Implementation Inventory

A rigorous inspection of the current repository schemas, migrations, constraints, triggers, and domain services was conducted to establish the baseline for Phase 2E.3.

### 1.1 Database Schema & Migration Inventory

| Table Name | Source Migration | Key Columns & Data Types | Primary Constraints & Check Rules | Security & RLS Policies |
| :--- | :--- | :--- | :--- | :--- |
| **`bills`** | `0000_clammy_sway.sql` | `id` (UUID PK)<br>`tenant_id` (UUID)<br>`outlet_id` (UUID)<br>`session_id` (UUID nullable)<br>`subtotal_paise` (INT, def 0)<br>`tax_paise` (INT, def 0)<br>`round_off_paise` (INT, def 0)<br>`total_payable_paise` (INT, def 0)<br>`status` (TEXT, def 'Open')<br>`closure_kind` (TEXT nullable)<br>`written_off_amount_paise` (INT, def 0)<br>`closed_by_staff_id` (UUID nullable)<br>`closure_reason` (TEXT nullable)<br>`closed_at` (TIMESTAMPTZ nullable)<br>`created_at` (TIMESTAMPTZ) | • `uq_bills_tenant_outlet_id`: `UNIQUE (tenant_id, outlet_id, id)`<br>• `chk_bills_status`: `status IN ('Open', 'Closed')`<br>• `chk_bills_closure_kind`: `closure_kind IS NULL OR closure_kind IN ('Settled', 'WrittenOff')`<br>• `chk_bills_status_closure_coherence`: `(status = 'Open' AND closure_kind IS NULL AND closed_at IS NULL AND closed_by_staff_id IS NULL AND closure_reason IS NULL AND written_off_amount_paise = 0) OR (status = 'Closed' AND closure_kind IS NOT NULL AND closed_at IS NOT NULL)` | • `ENABLE ROW LEVEL SECURITY`<br>• `tenant_isolation_policy` on `asso_app_user`<br>• `GRANT SELECT, INSERT, UPDATE` to `asso_app_user`<br>• Zero `DELETE` permissions |
| **`bill_adjustments`** | `0014_core_financial_ledgers.sql` | `id` (UUID PK)<br>`tenant_id` (UUID)<br>`outlet_id` (UUID)<br>`bill_id` (UUID)<br>`adjustment_type` (TEXT)<br>`amount_paise` (INT)<br>`reason` (TEXT nullable)<br>`authorized_by_staff_id` (UUID nullable)<br>`approval_request_id` (UUID nullable)<br>`idempotency_key` (TEXT)<br>`created_at` (TIMESTAMPTZ) | • `uq_bill_adjustments_tenant_outlet_id`: `UNIQUE (tenant_id, outlet_id, id)`<br>• `uq_bill_adjustments_idempotency`: `UNIQUE (tenant_id, outlet_id, idempotency_key)`<br>• `fk_bill_adjustments_bill`: `FK (tenant_id, outlet_id, bill_id) REFERENCES bills`<br>• `chk_bill_adjustments_type`: `adjustment_type IN ('SystemRoundOff', 'DiscretionaryDiscount', 'GoodwillCorrection')`<br>• `chk_bill_adjustments_amount_non_zero`: `amount_paise != 0`<br>• `chk_bill_adjustments_auth_coherence`: `SystemRoundOff` requires null authorizer/reason; `DiscretionaryDiscount` & `GoodwillCorrection` require non-null authorizer and non-empty reason | • `FORCE ROW LEVEL SECURITY`<br>• Anti-tamper trigger: `prevent_financial_ledger_modification` rejects `UPDATE` and `DELETE` (error `55000`)<br>• Least-privilege grant: `SELECT, INSERT` only to `asso_app_user` |
| **`payments`** | `0014_core_financial_ledgers.sql` | `id` (UUID PK)<br>`tenant_id` (UUID)<br>`outlet_id` (UUID)<br>`bill_id` (UUID)<br>`payment_method` (TEXT)<br>`amount_paise` (INT)<br>`reference_id` (TEXT nullable)<br>`recorded_by_staff_id` (UUID)<br>`verified_by_staff_id` (UUID nullable)<br>`idempotency_key` (TEXT)<br>`recorded_at` (TIMESTAMPTZ)<br>`created_at` (TIMESTAMPTZ) | • `uq_payments_tenant_outlet_id`: `UNIQUE (tenant_id, outlet_id, id)`<br>• `uq_payments_tenant_outlet_idempotency`: `UNIQUE (tenant_id, outlet_id, idempotency_key)`<br>• `fk_payments_bill`: `FK (tenant_id, outlet_id, bill_id) REFERENCES bills`<br>• `chk_payments_payment_method`: `payment_method IN ('Cash', 'Card', 'UPI')`<br>• `chk_payments_amount_paise_positive`: `amount_paise > 0` | • `FORCE ROW LEVEL SECURITY`<br>• Anti-tamper trigger: `prevent_financial_ledger_modification` (error `55000`)<br>• Option 4A trigger: `trg_prevent_void_if_refunded`<br>• `SELECT, INSERT` only to `asso_app_user` |
| **`payment_void_events`** | `0014_core_financial_ledgers.sql` | `id` (UUID PK)<br>`tenant_id` (UUID)<br>`outlet_id` (UUID)<br>`payment_id` (UUID)<br>`bill_id` (UUID)<br>`void_reason` (TEXT)<br>`voided_by_staff_id` (UUID)<br>`approval_request_id` (UUID nullable)<br>`idempotency_key` (TEXT)<br>`voided_at` (TIMESTAMPTZ)<br>`created_at` (TIMESTAMPTZ) | • `uq_payment_void_events_tenant_outlet_payment`: `UNIQUE (tenant_id, outlet_id, payment_id)`<br>• `fk_payment_void_payment`: `FK (tenant_id, outlet_id, payment_id) REFERENCES payments`<br>• `chk_void_reason_non_empty`: `length(btrim(void_reason)) > 0` | • `FORCE ROW LEVEL SECURITY`<br>• Anti-tamper trigger: `prevent_financial_ledger_modification` (error `55000`)<br>• Trigger `trg_sync_void_to_reference_registry`<br>• `SELECT, INSERT` only to `asso_app_user` |
| **`refund_records`** | `0014_core_financial_ledgers.sql` | `id` (UUID PK)<br>`tenant_id` (UUID)<br>`outlet_id` (UUID)<br>`payment_id` (UUID)<br>`bill_id` (UUID)<br>`refund_amount_paise` (INT)<br>`refund_reason` (TEXT)<br>`authorized_by_staff_id` (UUID)<br>`approval_request_id` (UUID nullable)<br>`idempotency_key` (TEXT)<br>`refunded_at` (TIMESTAMPTZ)<br>`created_at` (TIMESTAMPTZ) | • `uq_refund_records_tenant_outlet_id`: `UNIQUE (tenant_id, outlet_id, id)`<br>• `fk_refunds_payment`: `FK (tenant_id, outlet_id, payment_id) REFERENCES payments`<br>• `chk_refund_records_amount_positive`: `refund_amount_paise > 0` | • `FORCE ROW LEVEL SECURITY`<br>• Option 4A trigger: `trg_prevent_refund_if_voided`<br>• `SELECT, INSERT` only to `asso_app_user` |
| **`payment_reference_registry`** | `0015_payment_reference_registry.sql` | `id` (UUID PK)<br>`tenant_id` (UUID)<br>`outlet_id` (UUID)<br>`payment_method` (TEXT)<br>`normalized_reference` (TEXT)<br>`first_bill_id` (UUID)<br>`current_payment_id` (UUID nullable)<br>`status` (TEXT, def 'Active')<br>`created_at` (TIMESTAMPTZ)<br>`updated_at` (TIMESTAMPTZ) | • `uq_payment_reference_registry`: `UNIQUE (tenant_id, outlet_id, payment_method, normalized_reference)`<br>• `fk_pay_ref_reg_bill`: `FK (tenant_id, outlet_id, first_bill_id) REFERENCES bills`<br>• `fk_pay_ref_reg_payment`: `FK (tenant_id, outlet_id, current_payment_id) REFERENCES payments`<br>• `chk_pay_ref_reg_method`: `payment_method IN ('Card', 'UPI')`<br>• `chk_pay_ref_reg_status`: `status IN ('Active', 'VoidedReleased')` | • `FORCE ROW LEVEL SECURITY`<br>• Anti-tamper trigger: `fn_payment_reference_registry_guard` (error `55000`)<br>• UPDATE restricted to `(current_payment_id, status, updated_at)` |
| **`orders`** | `0000_clammy_sway.sql` | `id` (UUID PK)<br>`tenant_id` (UUID)<br>`outlet_id` (UUID)<br>`context_id` (UUID)<br>`session_id` (UUID nullable)<br>`bill_id` (UUID nullable)<br>`status` (TEXT, def 'AwaitingStaffAcceptance')<br>`daily_order_number` (INT nullable)<br>`subtotal_paise` (INT)<br>`tax_paise` (INT, def 0)<br>`total_paise` (INT)<br>`tracking_token` (TEXT UNIQUE) | • `chk_orders_status_valid`: `status IN ('AwaitingStaffAcceptance', 'AwaitingPayment', 'Released', 'Completed', 'Rejected', 'Expired', 'Cancelled')`<br>• `chk_orders_bill_binding_coherence`: `bill_id` must be null while `AwaitingStaffAcceptance`, non-null once Released/Completed | • `ENABLE ROW LEVEL SECURITY`<br>• `GRANT SELECT, INSERT, UPDATE` to `asso_app_user` |
| **`order_lines`** | `0000_clammy_sway.sql` | `id` (UUID PK)<br>`tenant_id` (UUID)<br>`order_id` (UUID)<br>`menu_item_id` (UUID)<br>`snapshot_item_name` (TEXT)<br>`snapshot_base_price_paise` (INT)<br>`quantity` (INT)<br>`line_subtotal_paise` (INT)<br>`tax_paise` (INT) | • `chk_order_lines_quantity_positive`: `quantity > 0`<br>• Composite FK to `orders` | • `ENABLE ROW LEVEL SECURITY`<br>• `GRANT SELECT, INSERT` to `asso_app_user`<br>• Zero `UPDATE` or `DELETE` |
| **`table_sessions`** | `0000_clammy_sway.sql` | `id` (UUID PK)<br>`tenant_id` (UUID)<br>`outlet_id` (UUID)<br>`context_id` (UUID)<br>`status` (TEXT, def 'Open')<br>`opened_at` (TIMESTAMPTZ)<br>`closed_at` (TIMESTAMPTZ nullable) | • `chk_table_sessions_status`: `status IN ('Open', 'Closed')`<br>• `idx_table_sessions_single_open`: `UNIQUE (tenant_id, outlet_id, context_id) WHERE (status = 'Open')` | • `ENABLE ROW LEVEL SECURITY`<br>• `GRANT SELECT, INSERT, UPDATE` to `asso_app_user` |
| **`service_contexts`** | `0000_clammy_sway.sql` | `id` (UUID PK)<br>`tenant_id` (UUID)<br>`outlet_id` (UUID)<br>`label` (TEXT)<br>`context_type` (TEXT)<br>`uses_table_session` (BOOL, def true)<br>`context_generation` (INT, def 1)<br>`is_active` (BOOL, def true) | • `uq_service_contexts_tenant_outlet_id`: `UNIQUE (tenant_id, outlet_id, id)` | • `ENABLE ROW LEVEL SECURITY`<br>• `GRANT SELECT` (and in Phase 2E.3 `UPDATE (context_generation)`) to `asso_app_user` |
| **`guest_sessions`** | `0000_clammy_sway.sql` | `id` (UUID PK)<br>`tenant_id` (UUID)<br>`outlet_id` (UUID)<br>`context_id` (UUID)<br>`context_generation` (INT)<br>`token_hash` (TEXT UNIQUE)<br>`expires_at` (TIMESTAMPTZ) | • Cryptographic SHA-256 session token lookup | • `ENABLE ROW LEVEL SECURITY`<br>• Invalidation via `context_generation` mismatch |
| **`approval_policies`** | `0009_approval_workflow_foundation.sql` | `id` (UUID PK)<br>`tenant_id` (UUID)<br>`action_type` (TEXT)<br>`is_enabled` (BOOL)<br>`threshold_amount_paise` (BIGINT nullable)<br>`expiry_minutes` (INT, def 15) | • Seeded action types: `'menu.price.update'`, `'orders.cancel'` | • `FORCE ROW LEVEL SECURITY`<br>• `GRANT SELECT, INSERT, UPDATE` to `asso_app_user` |

### 1.2 Existing Domain Services & Contracts

1. **`services/api/src/domain/payment-service.ts`:**
   - `calculateBillFinancialSummary(tx, tenantId, outletId, billId)`: Reads bill total $T$, sums non-voided payments, subtracts completed refunds, and derives bill payment status (`ZeroDue`, `Unpaid`, `PartiallyPaid`, `Paid`, `CreditDue`).
   - `recordPaymentOperation(tx, principal, input)`: Atomically locks bill `FOR UPDATE`, enforces `status == 'Open'`, verifies `pos.collect_payment`, checks reference registry, and appends payment record.
   - `listBillPaymentsOperation(tx, principal, billId, outletId)`: Returns complete payments list with dynamically derived `isVoided` flags.
2. **`services/api/src/domain/staff-order-service.ts`:**
   - `acceptStaffOrderAtomic(tx, principal, orderId)`: Binds order to bill and session; updates `bills.subtotal_paise`, `bills.tax_paise`, `bills.total_payable_paise`.
   - `cancelStaffOrderOperation(tx, input)`: Rejects cancellation if `bill_id` or `session_id` is bound (`cancellation_requires_billing_resolution`, `409`).
3. **`services/api/src/domain/approval-service.ts`:**
   - `createApprovalRequest`, `resolveApprovalPolicy`, `decideApprovalRequest`: Implements SP-18 sensitive action approval workflow.
4. **`services/api/src/domain/rbac-service.ts`:**
   - `evaluatePermissionInTenantOutlet`: Evaluates role assignments, templates, and active permissions.

---

## 2. Proposed Settlement Architecture

Phase 2E.3 encompasses four distinct operations within the Fastify backend domain:

```mermaid
flowchart TD
    subgraph Intake ["1. Active Dining & Tender Intake"]
        Ord["Orders Accepted & Bound to Bill"] --> Adj["Apply Bill Adjustments / Round-Off"]
        Adj --> Pay["Record Payment Tenders (Cash/Card/UPI)"]
    end

    subgraph Gates ["2. Settlement Gates (settleBillOperation)"]
        Pay --> OrdGate{"Order State Gate<br>All orders terminal?<br>(Completed, Cancelled, Rejected, Expired)"}
        OrdGate -- No (Active orders remain) --> ErrOrd["409 active_orders_remain"]
        OrdGate -- Yes --> FinGate{"Financial Balance Gate<br>Evaluate N vs T"}
        FinGate -- "N < T" --> ErrBal["409 outstanding_balance"]
        FinGate -- "N > T (CreditDue)" --> ErrCred["409 credit_due_unresolved<br>(Option 2A strict balance)"]
        FinGate -- "N = T (Paid) or (T=0, N=0)" --> Settle["Atomically Settle Bill<br>status = 'Closed'<br>closure_kind = 'Settled'"]
    end

    subgraph Turnover ["3. Physical Table Turnover (turnoverTableOperation)"]
        Settle --> Lingering["Customers linger at table<br>(Bill settled; table occupied)"]
        Lingering --> Clean["Customer departs;<br>Staff cleans table"]
        Clean --> MarkReady["Staff marks table Ready<br>close table_session;<br>increment context_generation"]
        MarkReady --> Inval["Previous guest sessions invalidated;<br>Table ready for next party"]
    end

    subgraph WriteOff ["Alternative: Walkout (writeOffBillOperation)"]
        Pay --> WalkoutGate{"Manager Walkout Authorization"}
        WalkoutGate --> WOff["Atomically Close Bill<br>status = 'Closed'<br>closure_kind = 'WrittenOff'<br>written_off_amount_paise = T - N<br>closure_reason = 'Walkout'"]
    end
```

---

## 3. Bill Adjustment & System Round-Off Design

### 3.1 System Round-Off Design (Option A Selected)

> [!IMPORTANT]
> **Product Owner Decision (06 Nov 2026): Option A (Nearest Rupee, Half-Up Rounding) Selected (Evidence Pending).**  
> Operational bill round-off is automated, signed, immutable, and computed prior to tender intake using integer paise arithmetic. Statutory tax rounding and odd-paise component splits remain strictly decoupled under CA review (B-01, DEC-028-TAX, Q-004).

#### 1. Mathematical Rounding Formula
Let $S$ be the unrounded billable amount in integer paise ($S = \text{subtotal\_paise} + \text{tax\_paise} + \sum \text{discretionary\_adjustments}$).  
Let $r = S \pmod{100}$ be the fractional paise remainder ($0 \le r < 100$).

The system implements the **V1 Development Rounding Rule: Option A — Nearest Rupee with Round Half-Up tie-breaking**:
- **Remainder 1–49 paise ($1 \le r < 50$):** Round down to the previous whole rupee ($\text{round\_off\_paise} = -r$).
- **Remainder 50–99 paise ($50 \le r \le 99$):** Round up to the next whole rupee ($\text{round\_off\_paise} = +(100 - r)$).
- **Exact whole-rupee amounts ($r = 0$):** Unchanged ($\text{round\_off\_paise} = 0$).

$$\text{round\_off\_paise} = \begin{cases} 
0 & \text{if } r = 0 \\
-r & \text{if } 1 \le r < 50 \quad (\text{Round down to previous rupee}) \\
+(100 - r) & \text{if } 50 \le r \le 99 \quad (\text{Round up to next rupee})
\end{cases}$$

All monetary calculations must strictly use integer paise arithmetic. Floating-point arithmetic is prohibited.

#### 2. Canonical Operational Examples

| Original Amount ($S$) | Original (Paise) | Remainder ($r$) | Rounded Amount ($T$) | Rounded (Paise) | Adjustment (`round_off_paise`) |
|:---|:---:|:---:|:---:|:---:|:---:|
| ₹100.49 | 10049 | 49 | ₹100.00 | 10000 | -49 paise |
| ₹100.50 | 10050 | 50 | ₹101.00 | 10100 | +50 paise |
| ₹100.51 | 10051 | 51 | ₹101.00 | 10100 | +49 paise |
| ₹100.99 | 10099 | 99 | ₹101.00 | 10100 | +1 paisa |
| ₹100.00 | 10000 | 0 | ₹100.00 | 10000 | 0 paise |

#### 3. Signed Delta Convention & Database Storage
In `bill_adjustments`, `amount_paise` is stored as a **signed delta**:
- A negative value (e.g. `-49`) reduces the payable amount.
- A positive value (e.g. `+50`) increases the payable amount.
- If $\text{round\_off\_paise} = 0$, no row is inserted into `bill_adjustments` (satisfying `chk_bill_adjustments_amount_non_zero`).
- On `bills`, the column `round_off_paise` mirrors this signed integer value.

#### 4. Bill Adjustment Recording Invariants
1. **Immutable Ledger Record:** System round-off is represented by an immutable `bill_adjustments` record.
2. **Standard Adjustment Type:** `adjustment_type = 'SystemRoundOff'`.
3. **Signed Delta Support:** Positive and negative signed adjustment amounts (between $-99$ and $+99$ paise) are supported according to the existing schema constraint `chk_bill_adjustments_round_off_range`.
4. **Automated Calculation:** The system computes the adjustment automatically; manual staff entry is prohibited.
5. **System Attribution:** System round-off does not require a staff authorization actor or discretionary reason (`authorized_by_staff_id = NULL` and `reason = NULL` enforced by `chk_bill_adjustments_auth_coherence`).
6. **Pre-Tender Creation:** The round-off adjustment must be created and reflected on the bill before tender intake begins.
7. **Total Incorporation:** The adjusted bill total $T$ incorporates the round-off amount ($T = \text{subtotal\_paise} + \text{tax\_paise} + \text{round\_off\_paise} + \sum \text{discounts}$).
8. **Deduplication:** Repeated execution must not create duplicate round-off adjustments for the same applicable bill/version.
9. **Zero Schema Mutations:** No additional columns, uniqueness constraints, or adjustment types are introduced.

#### 5. Tax and CA Statutory Boundary
- **Development Boundary Only:** This selection applies strictly to the V1 operational bill round-off convention under the existing tax-disabled development boundary.
- **Strict Invariants Preserved:**
  - `tax_paise = 0`.
  - Zero statutory GST tables or invoice sequence infrastructure are introduced in Phase 2E.3.
  - Zero claims of statutory GST compliance.
- **Statutory Decoupling:** Statutory tax rounding, odd-paise tax component allocation (CGST/SGST/IGST), and tax invoice calculation rules remain strictly subject to Chartered Accountant review under blockers `B-01`, `DEC-028-TAX`, and `Q-004`. This operational rounding selection does not resolve statutory tax rounding questions.

---

### 3.2 Discretionary Discounts Design

#### 1. Reason Codes Taxonomy
Discretionary adjustments require a mandatory reason code from an approved taxonomy:
- `ManagerDiscretion`: Discretionary reduction approved by management.
- `CustomerLoyalty`: Goodwill discount for regular customers.
- `ServiceRecovery`: Goodwill compensation for food quality or service delay.
- `PromotionalCode`: Validated marketing campaign reduction.
- `StaffDiscount`: Authorized employee dining discount.

#### 2. Actor Attribution & Role Authorization
- Requires `pos.discount.apply` permission in the staff member's active outlet assignment.
- `authorized_by_staff_id` records the staff member applying or authorizing the discount.
- `reason` is mandatory and cannot be empty (enforced by `chk_bill_adjustments_auth_coherence`).

#### 3. SP-18 Approval Workflow Integration & Q-083 Semantics (Option A Selected)

> [!IMPORTANT]
> **Product Owner Decision (07 Nov 2026): Option A (Absolute Paise Threshold) Selected (Evidence Pending).**  
> Discretionary discount approval thresholds are evaluated as fixed monetary amounts in integer paise via `approval_policies.threshold_amount_paise`. Option B (percentage-of-bill-subtotal) is **rejected** and **not authorized**.

- Evaluates `approval_policies` for `action_type = 'pos.discount.apply'`.
- **Approved Operational Rules for Option A:**
  1. **Absolute Monetary Threshold:** Discount approval thresholds use fixed monetary amounts in integer paise via `approval_policies.threshold_amount_paise`.
  2. **Integer Arithmetic:** All threshold calculations and comparisons strictly use integer paise arithmetic; JavaScript floating-point arithmetic is prohibited.
  3. **Option B Rejection:** Percentage-of-subtotal threshold evaluation is rejected and not authorized.
  4. **No Hardcoding:** The actual monetary threshold must not be hardcoded into application logic; thresholds are configured dynamically via `approval_policies`.
  5. **SP-18 Preservation:** Existing SP-18 sensitive-action approval framework is preserved (states `Pending`, `Approved`, `Rejected`, `Expired`, `Withdrawn`, 15-minute default expiry, initiator withdrawal, fail-closed).
  6. **Append-Only Ledger:** Discretionary discounts remain append-only `bill_adjustments` records.
  7. **Attribution & Reasons:** Reason code from approved taxonomy and staff authorizer attribution remain mandatory (`chk_bill_adjustments_auth_coherence`).
  8. **No Approval Bypass:** No discretionary discount may bypass required approval evaluation.
- **Workflow Mechanics:** If $|\text{amount\_paise}|$ meets the approval threshold:
  - Fastify creates an `approval_requests` entry with status `Pending` and 15-minute expiry.
  - Returns `202 Accepted` with `approval_request_id`.
  - The discount is **not applied** until an authorized manager approves the request via `decideApprovalRequest`.
- **Explicit Unresolved Details (Retained Under Review):**
  Selecting Option A establishes the absolute paise threshold model but leaves specific operational parameters explicitly **OPEN**:
  - Exact threshold amounts and authorized configuration owner.
  - Comparison operator: `discount >= threshold` versus `discount > threshold`.
  - Individual adjustment threshold versus cumulative discounts on a bill.
  - Configuration scope: per-tenant vs. per-outlet.
  - Treatment of multiple discounts within one bill.
  - Interaction with other SP-18 sensitive-action approval policies.
  - Behavior when no approval policy is configured (fail-closed in existing domain engine).
  - Note: Illustrative examples (e.g. ₹500) are not approved thresholds.

---

## 4. Bill Settlement Specification (`settleBillOperation`)

### 4.1 Canonical Formulas
$$\text{Adjusted Bill Total } T = \text{subtotal\_paise} + \text{tax\_paise} + \text{round\_off\_paise} + \sum_{\text{discounts}} \text{adjustment.amount\_paise}$$
$$\text{Net Valid Money } N = \sum (\text{Valid Non-Voided Payments}) - \sum (\text{Completed Refunds})$$

### 4.2 Three Financial Balance Conditions
1. **$N < T$ (Outstanding Balance):**
   - Settlement is **strictly rejected** with `409 Conflict (outstanding_balance)`.
   - Error details report `{ total_payable_paise: T, net_valid_paise: N, balance_due_paise: T - N }`.
2. **$N = T$ (Exact Payment Balance):**
   - Settlement **succeeds**. Bill transitions to `status = 'Closed'`, `closure_kind = 'Settled'`.
   - In the zero-due case ($T = 0, N = 0$), settlement succeeds with `closure_kind = 'Settled'`.
3. **$N > T$ (CreditDue / Overpayment):**
   - Under **Option 2A (Default Strict Policy)**: Settlement is **strictly rejected** with `409 Conflict (credit_due_unresolved)`.
   - Cashier must resolve the overpayment prior to closure (issue refund for $N - T$, or void erroneous tender).

---

## 5. CreditDue Policy & Product Owner Decision (Option 2A Selected)

> [!IMPORTANT]
> **Product Owner Decision (06 Nov 2026): Option 2A (Strict Balance Through Refund or Valid Payment Correction) Selected (Evidence Pending).**  
> Option 2B (automatic tip, gratuity, or discretionary adjustment of excess) is **rejected** and **not authorized**.

### 5.1 Approved Business Rules for Option 2A
1. **Exact Balance Mandate:** Bill settlement requires exact financial balance: $N = T$.
2. **Outstanding Balance ($N < T$):** Settlement is strictly blocked due to outstanding balance (`409 Conflict (outstanding_balance)`).
3. **Overpayment ($N > T$):** Settlement is strictly blocked with HTTP `409 Conflict (credit_due_unresolved)`.
4. **Resolution Path:** The excess payment ($N - T$) must be resolved through an authorized refund or valid payment correction before settlement may proceed.
5. **Option 4A Invariant Preservation:** A payment void must continue to obey the existing Option 4A strict void-after-refund invariant (payments with refunds cannot be voided; voided payments cannot receive refunds).
6. **Settlement Unlocking:** Once the financial balance equals the adjusted bill total ($N = T$), settlement may proceed, subject to all other settlement gates (order state gate verifying all orders in approved terminal states [`Completed`, `Cancelled`, `Rejected`, `Expired`], lock hierarchy). Note: `Served` is not an approved order status; order completion is derived from ticket handover.
7. **Prohibition of Automatic Tips/Adjustments:** Automatic tip, gratuity, or discretionary adjustment of the excess amount is strictly forbidden under this selected policy.
8. **Option 2B Rejection:** Option 2B remains unselected and is not authorized for implementation.
9. **Strict Independence from Q-026:** Option 2A strictly governs financial settlement balance ($N = T$). It does not govern or resolve Q-026 (Unpaid food handover policy), which remains an independent open decision.

### 5.2 Comparative Analysis & Policy Evaluation Matrix

| Dimension | Option 2A: Strict Balance via Refund/Void (Selected by Product Owner) | Option 2B: Customer-Authorized Tip / Gratuity Adjustment (Rejected) |
| :--- | :--- | :--- |
| **Mechanism** | Settlement blocked while $N > T$ (`409 credit_due_unresolved`). Excess must be refunded or voided to reach $N = T$. | Staff records a positive adjustment (`GoodwillCorrection` / Tip) with $\text{amount\_paise} = +(N - T)$, increasing $T$ to match $N$. |
| **Financial Invariant** | Absolute zero untracked variance; $N = T$ enforced at closure. | $N = T$ achieved by dynamically expanding $T$ with recorded tip ledger entry. |
| **GST / Tax Implication** | Clean: $T$ reflects strictly food and beverage supplies. | Complex: Tips recorded on bills may alter taxable turnover depending on CA tax rules (B-01 blocker). |
| **Audit Trail** | Explicit refund record or void event in append-only ledger. | Explicit `bill_adjustments` entry with reason `'Customer Tip'` and staff authorizer. |
| **Operational Impact** | Minor friction if customer voluntarily leaves cash tip; cashier cannot settle bill without returning cash or re-entering. | Cashier can close bill immediately when customer leaves tip; tracks gratuity cleanly. |
| **Status** | **SELECTED by Product Owner (06 Nov 2026; Evidence Pending).** | **REJECTED / NOT AUTHORIZED.** |

---

## 6. Q-026 Unpaid Handover Policy & Product Owner Decision (Scope B Selected)

> [!IMPORTANT]
> **Product Owner Decision (06 Nov 2026): Scope B (Preserve Normal Dine-In Handover While Keeping Payment-Gated Workflows Separate) Selected (Evidence Pending).**  
> Physical food handover is strictly decoupled from financial settlement for dine-in accumulating bills, while payment-gated workflows remain strictly segregated.

### 6.1 Approved Operational Boundaries for Scope B

#### A. Normal Dine-In Workflow
1. **Accumulating Bill Model:** Dine-in orders continue to use the existing accumulating table-session bill pattern ([Decision Register v0.7 §4.1](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/reference/ASSO_QR_Order_Decision_Register_and_State_Diagrams_v0.7.md#L215-L226)).
2. **Decoupled Food Handover:** Food handover for an accepted and released dine-in order must not require settlement of the entire table-session bill.
3. **Independent Ticket Progression:** Kitchen ticket progression (`New` $\rightarrow$ `Preparing` $\rightarrow$ `Ready` $\rightarrow$ `HandedOver`) remains independent of session-level financial settlement.
4. **Order Completion on Handover:** Once all non-cancelled station tickets for an order reach `HandedOver`, that order transitions from `Released` to the canonical terminal status `Completed`. Note that `Served` is not an approved order status.
5. **Open Session Preservation:** The table-session bill may remain open after individual orders are completed and handed over.
6. **Subsequent Orders Permitted:** The customer can continue placing subsequent orders against the same active table session.
7. **Session-End Settlement:** The bill is settled separately when the dining session's financial obligations have been resolved.

#### B. Financial Settlement Remains Strict (Preserving Option 2A)
- Bill settlement continues to enforce exact financial balance under the approved **Option 2A** policy:
  $$N = T$$
  - $N < T$: Settlement strictly rejected with HTTP `409 Conflict (outstanding_balance)`.
  - $N > T$: Settlement strictly rejected with HTTP `409 Conflict (credit_due_unresolved)`.
  - $N = T$: Settlement may proceed, subject to approved order-state and financial checks.
- **Critical Invariant:** The fact that food has been handed over does not imply that the accumulating bill is settled or paid. Handover is physical fulfillment; settlement is financial closure.

#### C. Payment-Gated Workflows (Strict Segregation)
- **Preservation of Payment Gates:** Existing payment-gated behavior is strictly preserved where the approved service workflow requires payment before order release or handover (e.g. Counter/Takeaway pay-first under [Decision Register v0.7 §4.1](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/reference/ASSO_QR_Order_Decision_Register_and_State_Diagrams_v0.7.md#L216-L227)).
- **No Automatic Extension:** The dine-in accumulating-bill behavior is **not** automatically extended to payment-gated workflows.
- **Prohibition of Unauthorized Overrides:** No new manager override, PIN mechanism, credit facility, or payment exception may be introduced without explicit Product Owner authorization.
- **Preserved Open Details:** If a specific channel's handover requirements (e.g. pay-at-pickup counter override) are not established in existing canonical decisions, that detail is retained as an open question.

### 6.2 Policy Evaluation & Comparative Analysis

| Dimension | Alternative 1: Strict Settlement Release Gate (Rejected for Dine-In) | Alternative 2: Manager-Authorized Handover Override (Rejected for Dine-In) | Selected Scope B: Preserve Normal Dine-In Handover; Segregate Payment-Gated |
| :--- | :--- | :--- | :--- |
| **Dine-In Mechanism** | Food handover from kitchen blocked unless bill is settled ($N \ge T$). | Food handover on unsettled bill requires explicit manager PIN override per bump. | Normal dine-in handover proceeds without bill settlement; bill accumulates over session. |
| **POS / KDS Behavior** | KDS ticket bump blocked or warning displayed if bill unpaid. | KDS ticket bump prompts for Manager PIN for unpaid tables. | Standard KDS bump to `HandedOver`; order updates to `Completed`; bill remains open. |
| **Operational Impact** | Severe friction; incompatible with multi-course dining. | Heavy manager interruption on every food handover. | Natural restaurant dining experience preserved; zero friction on food pass. |
| **Financial Gate** | Coupled to food pass. | Exception-based at pass. | Decoupled from food pass; strictly enforced at bill settlement ($N = T$). |
| **Payment-Gated Workflows** | Mandated universally. | Override-based. | Strictly segregated; pay-first/counter require payment before release/handover as designed. |
| **Status** | **REJECTED FOR DINE-IN** | **REJECTED FOR DINE-IN** | **SELECTED by Product Owner (06 Nov 2026; Evidence Pending).** |

---

## 7. Order State Gate

Settlement inspects all orders associated with the bill (`orders.bill_id = bill.id`) and table session (`orders.session_id = bill.session_id`):

```mermaid
stateDiagram-v2
    [*] --> AwaitingStaffAcceptance
    AwaitingStaffAcceptance --> Released: Staff Accepts
    AwaitingStaffAcceptance --> Rejected: Staff Rejects
    AwaitingStaffAcceptance --> Cancelled: Staff/Customer Cancels
    Released --> Completed: All Tickets HandedOver (Terminal)
    Released --> Cancelled: Cancelled with Reconciliation (Terminal)
    Rejected --> [*]: Terminal (bill_id = NULL)
    Cancelled --> [*]: Terminal
    Completed --> [*]: Terminal

    note right of Released
        NON-TERMINAL:
        Blocks settleBillOperation (409)
    end note
```

### Order Terminal States Verification Rule
- **Approved Order Lifecycle States:** As defined in PostgreSQL schema constraint `chk_orders_status_valid` ([`packages/db/src/schema/orders.ts`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/packages/db/src/schema/orders.ts#L96-L99)) and Decision Register v0.7 §5.1, the canonical order statuses are strictly:
  `AwaitingStaffAcceptance`, `AwaitingPayment`, `Released`, `Completed`, `Rejected`, `Expired`, `Cancelled`.
- **Clarification on 'Served':** `Served` is **not** an approved order status and does not exist in the database schema or state machine. Kitchen-ticket states (`Preparing`, `Ready`, `HandedOver`) are decoupled child ticket states (Decision Register v0.7 §5.3). Physical food service is tracked at the ticket level via `HandedOver`; once all non-cancelled station tickets reach `HandedOver`, the order transitions to its approved terminal state: `Completed`.
- **Terminal States (Settlement Allowed):** `Completed`, `Cancelled`, `Rejected`, `Expired`.
- **Non-Terminal States (Settlement Blocked):** `AwaitingStaffAcceptance`, `AwaitingPayment`, `Released`.
- **Enforcement:** If `COUNT(orders WHERE bill_id = :bill_id AND status NOT IN ('Completed', 'Cancelled', 'Rejected', 'Expired')) > 0`, settlement fails closed with:
  `409 Conflict (active_orders_remain, "Cannot settle bill while orders remain active or in kitchen preparation")`.

---

## 8. Table Turnover and QR Generation Lifecycle

### Preserving SP-03 and SP-11 Architectural Boundaries
A strict distinction exists between financial settlement and physical table turnover:

```mermaid
sequenceDiagram
    autonumber
    actor C as Customer
    actor S as Staff
    participant API as Fastify API
    participant DB as PostgreSQL
    participant QR as Next Customer

    Note over C,S: Meal Finished
    S->>API: POST /staff/v1/bills/:id/settle
    API->>DB: UPDATE bills SET status = 'Closed', closure_kind = 'Settled'
    DB-->>API: Bill Closed
    API-->>S: 200 OK (Settled)
    Note over C, Lingering: Customers linger at table.<br/>Guest sessions remain active for receipt viewing.<br/>table_session remains OPEN.<br/>context_generation remains UNCHANGED.

    Note over C, S: Customer Departs; Staff Cleans Table
    S->>API: POST /staff/v1/service-contexts/:id/turnover
    API->>DB: Lock service_contexts -> table_sessions FOR UPDATE
    API->>DB: UPDATE table_sessions SET status = 'Closed', closed_at = NOW()
    API->>DB: UPDATE service_contexts SET context_generation = context_generation + 1
    DB-->>API: Table Ready (Generation Incremented)
    API-->>S: 200 OK (Table Ready)

    Note over QR, DB: Next Customer Scans QR Code
    QR->>API: GET /customer/v1/qr/:token
    API->>DB: Verify context_generation matches new generation
    API-->>QR: 200 OK (Fresh Guest Session Created)
```

1. **`settleBillOperation` Boundaries:**
   - Settles and closes the bill (`bills.status = 'Closed'`, `bills.closure_kind = 'Settled'`).
   - Does **not** close `table_sessions`.
   - Does **not** increment `service_contexts.context_generation`.
   - Does **not** invalidate customer guest sessions or QR tokens.
2. **`turnoverTableOperation` (`markTableReady`) Boundaries:**
   - Verifies all bills linked to the session are closed.
   - Transitions `table_sessions.status = 'Closed'`.
   - Atomically increments `service_contexts.context_generation = context_generation + 1`.
   - Instantly invalidates all previous guest sessions for that table context (token generation claim mismatch).
   - Frees table context for the next party via partial unique index `idx_table_sessions_single_open`.

---

## 9. Walkout Write-Off Specification (`writeOffBillOperation`)

### 9.1 Database Constraint Conformance
- In `bills`, check constraint `chk_bills_closure_kind` strictly enforces:
  `CHECK (closure_kind IS NULL OR closure_kind IN ('Settled', 'WrittenOff'))`
- **Architectural Rule:** Do **not** introduce `closure_kind = 'Walkout'`. Walkout is not a closure kind; it is a **write-off closure** with a specific reason.
- Formally recorded as:
  - `status = 'Closed'`
  - `closure_kind = 'WrittenOff'`
  - `written_off_amount_paise = T - N` (where $T > N$)
  - `closure_reason = 'Walkout: ' || input.reason`
  - `closed_by_staff_id = principal.userId`
  - `closed_at = NOW()`

### 9.2 Financial Accounting Invariants
- Original gross bill amount $T$ remains unchanged in `bills.total_payable_paise`.
- Net payments $N$ remain unchanged in `payments` ledger.
- The uncollected deficit is preserved in `bills.written_off_amount_paise`.
- Preserves legal value of supply for GST audit reporting without creating fake credit notes or discounts.
- Requires Manager authorization via SP-18 approval evaluation.

---

## 10. Financial Invariants Matrix

| Invariant ID | Rule | Database & Engine Enforcement |
| :--- | :--- | :--- |
| **INV-FIN-01** | Integer Paise Arithmetic | All money fields (`subtotal_paise`, `tax_paise`, `round_off_paise`, `amount_paise`, `written_off_amount_paise`) strictly integer paise. JavaScript floating point arithmetic prohibited. |
| **INV-FIN-02** | Derived Payment Status | Payment status is derived dynamically from $T$ and $N$. Zero `payment_status` columns on `bills` or `payments`. |
| **INV-FIN-03** | Settlement Gate ($N = T$) | Bill settlement requires $N = T$ (or $T = 0, N = 0$). Overpayment ($N > T$) and outstanding balance ($N < T$) block settlement. |
| **INV-FIN-04** | Order State Gate | Settlement requires all linked orders in terminal states (`Completed`, `Cancelled`, `Rejected`, `Expired`). Non-terminal orders block settlement. |
| **INV-FIN-05** | Append-Only Ledgers | `bill_adjustments`, `payments`, `payment_void_events`, and `refund_records` are strictly append-only; database trigger `prevent_financial_ledger_modification` rejects UPDATE/DELETE (error `55000`). |
| **INV-FIN-06** | Write-Off Value Integrity | Walkout write-off preserves gross $T$ and net $N$; records exact deficit in `written_off_amount_paise`; uses `closure_kind = 'WrittenOff'`. |
| **INV-FIN-07** | Turnover Boundary | Financial settlement does not invalidate guest sessions or increment context generation; physical turnover is a separate explicit staff action. |

---

## 11. Lock Hierarchy and Concurrency Protection

### Canonical Lock Hierarchy (ARCH-REV-2E-SUPP-20261104)
To ensure zero deadlocks across all operational, financial, and turnover transactions, all database transactions must acquire locks strictly top-down by rank:

$$\text{Rank 0: } \texttt{external\_money\_receipts} \longrightarrow \text{Rank 1: } \texttt{service\_contexts} \longrightarrow \text{Rank 2: } \texttt{table\_sessions} \longrightarrow \text{Rank 3: } \texttt{bills} \longrightarrow \text{Rank 4: } \texttt{orders (UUID ASC)}$$

### Transaction Locking Orders in Phase 2E.3

```
1. settleBillOperation:
   BEGIN;
   SELECT id FROM service_contexts WHERE id = :context_id FOR UPDATE;  -- Rank 1
   SELECT id FROM table_sessions WHERE id = :session_id FOR UPDATE;    -- Rank 2
   SELECT id FROM bills WHERE id = :bill_id FOR UPDATE;                -- Rank 3
   SELECT id FROM orders WHERE bill_id = :bill_id FOR UPDATE;          -- Rank 4
   -- Evaluate financial balance, verify terminal orders, update bill closure.
   COMMIT;

2. writeOffBillOperation:
   BEGIN;
   SELECT id FROM service_contexts WHERE id = :context_id FOR UPDATE;  -- Rank 1
   SELECT id FROM table_sessions WHERE id = :session_id FOR UPDATE;    -- Rank 2
   SELECT id FROM bills WHERE id = :bill_id FOR UPDATE;                -- Rank 3
   SELECT id FROM orders WHERE bill_id = :bill_id FOR UPDATE;          -- Rank 4
   -- Verify write-off balance, update closure_kind = 'WrittenOff'.
   COMMIT;

3. applyBillAdjustmentOperation:
   BEGIN;
   SELECT id FROM bills WHERE id = :bill_id FOR UPDATE;                -- Rank 3
   -- Recompute total_payable_paise, insert bill_adjustments.
   COMMIT;

4. turnoverTableOperation:
   BEGIN;
   SELECT id, context_generation FROM service_contexts WHERE id = :context_id FOR UPDATE; -- Rank 1
   SELECT id, status FROM table_sessions WHERE context_id = :context_id FOR UPDATE;        -- Rank 2
   -- Verify all bills closed, close table_session, increment context_generation.
   COMMIT;
```

**Deadlock-Free Proof:**  
Because `settleBillOperation`, `turnoverTableOperation`, and `acceptStaffOrderAtomic` (upon Phase 2E.4 refactoring) strictly acquire locks from Rank 1 down to Rank 4, circular lock waits are mathematically impossible. Furthermore, locking `bills` `FOR UPDATE` in `settleBillOperation` ensures that concurrent payment intake transactions (`recordPaymentOperation`, which also locks `bills` `FOR UPDATE`) serialize safely without race conditions.

---

## 12. Security, Grants & Approval Requirements

### 1. Least-Privilege Database Grants
Runtime role `asso_app_user`:
- `bills`: `SELECT, INSERT, UPDATE ("subtotal_paise", "tax_paise", "round_off_paise", "total_payable_paise", "status", "closure_kind", "written_off_amount_paise", "closed_by_staff_id", "closure_reason", "closed_at")`. Zero `DELETE` or `TRUNCATE`.
- `bill_adjustments`: `SELECT, INSERT` only. Zero `UPDATE`, `DELETE`, or `TRUNCATE`.
- `table_sessions`: `SELECT, INSERT, UPDATE ("status", "closed_at")`.
- `service_contexts`: `SELECT, UPDATE ("context_generation")`.

### 2. RBAC Permissions Matrix
- `pos.collect_payment`: Required to record tenders and execute standard bill settlement.
- `pos.discount.apply`: Required to record discretionary discounts.
- `pos.write_off`: Required to execute walkout write-offs (restricted to Manager roles).
- `tables.turnover`: Required to execute `turnoverTableOperation` (`markTableReady`).

---

## 13. Test Strategy for Phase 2E.3

### 1. Isolated PGlite Database Test Suite (Suite 21)
Implement 18 automated integration tests in `packages/db/src/tests/pglite-isolated-migration-rls.test.mjs`:
1. System round-off calculation (round down, round up, exact rupee tie-break).
2. Signed delta recording in `bill_adjustments` and reflection in `bills.round_off_paise`.
3. Discretionary discount recording with mandatory authorizer and reason code.
4. Pre-payment round-off re-computation vs post-payment immutability.
5. Settlement gate: $N < T$ rejected with 409.
6. Settlement gate: $N > T$ (CreditDue) rejected with 409 under Option 2A.
7. Settlement gate: $N = T$ succeeds, bill transitions to `Closed` with `closure_kind = 'Settled'`.
8. ZeroDue settlement: $T = 0, N = 0$ succeeds with `closure_kind = 'Settled'`.
9. Order state gate: active order (`Released`) blocks settlement with 409.
10. Order state gate: all orders in approved terminal states (`Completed`, `Cancelled`, `Rejected`, `Expired`) permits settlement.
11. Walkout write-off: records `closure_kind = 'WrittenOff'`, sets `written_off_amount_paise = T - N`.
12. Walkout write-off preserves gross $T$ without artificial reduction.
13. Table turnover: financial settlement does not close session or increment generation.
14. Table turnover: `turnoverTableOperation` closes session and increments generation.
15. Guest session invalidation: generation increment invalidates previous guest token.
16. Anti-tamper verification: UPDATE and DELETE on `bill_adjustments` rejected with 55000.
17. RBAC enforcement: staff lacking `pos.discount.apply` or write-off permission rejected with 403.
18. Idempotent settlement: replaying settlement returns cached result.

### 2. Fastify HTTP API Test Suite (`staff-settlement-api.test.mjs`)
Implement 12 end-to-end HTTP integration tests:
- `POST /staff/v1/bills/:id/adjustments` (Discounts and round-off).
- `POST /staff/v1/bills/:id/settle` (Settlement).
- `POST /staff/v1/bills/:id/write-off` (Walkout write-off).
- `POST /staff/v1/service-contexts/:id/turnover` (Table turnover / Mark Ready).

---

## 14. Phase 2E.3 Implementation Sequence

1. **Step 1: Product Owner Decision Alignment:** Completed. CreditDue Option 2A, Q-026 Scope B, System Round-Off Option A (Nearest Rupee, Half-Up), and Q-083 Option A (Absolute Paise Discount Threshold) selected by Product Owner (Evidence Pending). Non-dine-in handover exception overrides and exact discount threshold amounts remain open.
2. **Step 2: Fastify Domain Layer Implementation:**
   - Author `services/api/src/domain/settlement-service.ts` (`settleBillOperation`, `applyBillAdjustmentOperation`, `writeOffBillOperation`, `turnoverTableOperation`).
   - Add settlement and adjustment types to `services/api/src/domain/types.ts`.
3. **Step 3: OpenAPI Contract Updates:**
   - Update `docs/openapi/staff-v1.yaml` with adjustment, settlement, write-off, and turnover schemas and paths.
4. **Step 4: Fastify Route Handlers:**
   - Mount routes in `services/api/src/modules/staff/staff.routes.ts`.
5. **Step 5: Automated Testing:**
   - Author Suite 21 in `packages/db/src/tests/pglite-isolated-migration-rls.test.mjs`.
   - Author `services/api/src/tests/staff-settlement-api.test.mjs`.
   - Verify 100% test pass rate across database and API suites.
6. **Step 6: Governance Registers Update:**
   - Update `docs/decisions/decision-status-register.md` and `docs/decisions/open-questions-register.md`.

---

## 15. Unresolved Product Owner and Architect Decisions

| Question / Item | Topic | Current Recommendation | Status | Blocked Work |
| :--- | :--- | :--- | :--- | :--- |
| **CreditDue Policy** | Excess payment resolution ($N > T$) | **Option 2A (Strict Refund/Void)**: Reject settlement on $N > T$ with 409 `credit_due_unresolved`. Require refund/void to reach $N = T$. Auto-tip prohibited. | **PO Selected (Option 2A — Evidence Pending)** | Option 2B tip ledger rejected |
| **Q-026** | Unpaid handover policy (Scope B) | **Scope B (Preserve Normal Dine-In Handover; Payment-Gated Workflows Separate)**: Dine-in food handover proceeds without bill settlement; accumulating bill remains open for subsequent orders; settlement strict $N = T$; payment-gated workflows remain separate without automatic extension. | **PO Selected (Scope B — Evidence Pending)** | Dine-in food handover unblocked; non-dine-in handover exception overrides open |
| **Round-Off Convention** | Operational bill rounding rule | **Option A (Nearest Rupee, Half-Up)**: Remainder 1–49 $\to -r$; 50–99 $\to +(100 - r)$; exact rupee $\to 0$. Pre-tender immutable `SystemRoundOff`. | **PO Selected (Option A — Evidence Pending)** | Operational round-off calculation unblocked; statutory tax rounding remains blocked for CA (B-01) |
| **Q-024 / KG-01** | Cashier self-void window | Candidate 10m window vs CA tax document timing. | Open / Blocked | Cashier self-void endpoints |
| **Q-081** | Idempotency TTL policy | Candidate 24h TTL; immutable financial retention. | Open | Financial idempotency auto-purge |
| **Q-083** | Discount approval threshold semantics | **Option A (Absolute Paise Threshold)**: Thresholds evaluated against `approval_policies.threshold_amount_paise` in integer paise. Option B (percentage-based) rejected. Exact threshold amount, operator, and cumulative semantics remain open. | **PO Selected (Option A — Evidence Pending; Details Open)** | Option B rejected; exact threshold values and comparison operators open |
| **SP-17** | Business-day close model | Strict financial close vs audited operational carry-forward. | Open | Day-close settlement reconciliation |
| **B-01 / KG-04** | GST tax confirmation | `tax_paise = 0`; tax calculations disabled (Option 5A). | Blocked for CA | Statutory GST invoice issuance |

---

## 16. Strict Safety & Verification Certification

- **Repository Inspection:** Verified against actual DDL in `0000_clammy_sway.sql`, `0014_core_financial_ledgers.sql`, and `0015_payment_reference_registry.sql`.
- **Zero Schema / Code Modification:** No database migrations, SQL modifications, TypeScript code changes, or OpenAPI alterations were performed during this discovery task.
- **Hosted Supabase Preservation:** Hosted Supabase AWS Mumbai (`ap-south-1`) remains completely untouched and marked UNKNOWN / NOT VERIFIED.

