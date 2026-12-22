# ASSO QR Order — Architecture Clarification: Q-024 Post-Settlement Void Semantics

**Document ID:** ARCH-CLAR-2E.4A-1-Q024  
**Version:** 1.0  
**Date:** 08 November 2026  
**Scope:** Phase 2E.4A-1 Financial Corrections (`voidPaymentOperation`)  
**Authority:** Product Owner Decision Directive `PO-DEC-2E.4-APPROVAL-01`; Decision Register v0.7 §5.5, §7.2; SP-18 Framework; Option 4A (Strict Void-After-Refund Invariant); Engineering Execution Principles (§1–§10)  
**Status:** **ARCHITECT CLARIFICATION — PENDING PRODUCT OWNER CONFIRMATION**  
**Implementation Gate:** **STRICTLY LOCKED — No Code, DDL, or Hosted Mutations Authorized**

---

## 1. Executive Summary & Ambiguity Identification

Under Product Owner Directive `PO-DEC-2E.4-APPROVAL-01`, Decision **Q-024 (Option 24A — Controlled 10-Minute Cashier Self-Void)** was approved with the following governing text:

> *"The original cashier who recorded the payment may void it within 10 minutes of recording. The payment must be unrefunded and the relevant bill must not be closed. All existing void/refund incompatibility constraints remain enforced. After 10 minutes, or after bill settlement, an approved SP-18 manager authorization is required."*

### 1.1 The Identified Ambiguity
The phrasing *"After 10 minutes, or after bill settlement, an approved SP-18 manager authorization is required"* creates a critical semantic and architectural ambiguity:

1. **Interpretation 1 (Manager Approval as Authorization Only for Open Bills):**  
   Bill settlement is an **absolute terminal barrier** to payment voiding. A settled bill can never have its payments voided under any circumstance. Manager authorization under SP-18 is required *exclusively* for voiding payments on **Open bills after the 10-minute cashier window has expired** (or when initiated by a staff member other than the original recording cashier).
2. **Interpretation 2 (Manager Approval as a Settlement Reversal Engine):**  
   Manager authorization under SP-18 has the power to override the bill closure state and execute a payment void on an **already settled and closed bill** (`bills.status = 'Closed'`, `bills.closure_kind = 'Settled'`).

### 1.2 Core Architectural Finding
The System Architect's investigation reveals that **SP-18 manager approval merely provides authorization for an action; it does not provide an atomic settlement-reversal engine**.

Under the current relational schema (Migrations `0014` and `0015`) and domain model, executing a bare payment void against a closed/settled bill violates the foundational financial settlement invariant ($N = T$), leaves a closed bill in a permanently corrupted state ($N < T$), and creates an irreconcilable financial deficit with zero capability to collect replacement tender.

---

## 2. Code-Level & Schema Investigation: Eight Scenario Evaluations

The System Architect inspected [`packages/db/src/schema/financial.ts`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/packages/db/src/schema/financial.ts), [`packages/db/src/schema/bills.ts`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/packages/db/src/schema/bills.ts), [`packages/db/src/schema/approvals.ts`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/packages/db/src/schema/approvals.ts), and the existing domain implementations in [`services/api/src/domain/payment-service.ts`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/services/api/src/domain/payment-service.ts) and [`services/api/src/domain/settlement-service.ts`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/services/api/src/domain/settlement-service.ts).

Here is the exhaustive evaluation of the eight operational and edge cases:

```mermaid
flowchart TD
    Req["Payment Void Requested"] --> C1{"Target Bill Status?"}
    
    C1 -->|Closed / Settled| C4{"Post-Settlement Void Policy?"}
    C4 -->|Alternative A| RejSettled["❌ REJECT (409 bill_already_settled)<br/>Settled bills cannot be voided"]
    C4 -->|Alternative B| RevFlow["Complex Reversal Workflow<br/>Reopen Bill & Table Session"]
    
    C1 -->|Open| C2{"Refunds Exist on Payment?<br/>(Option 4A)"}
    C2 -->|Yes| RejRefund["❌ REJECT (409 payment_has_refunds)<br/>fn_prevent_void_if_refunded (55000)"]
    
    C2 -->|No| C3{"Original Cashier & <= 10m?"}
    C3 -->|Yes| ExecDirect["✅ PERMIT (Cashier Self-Void)<br/>No SP-18 Approval Required"]
    C3 -->|No: >10m or Peer Staff| C5{"Approved SP-18 Request Present?"}
    C5 -->|Yes| ExecMgr["✅ PERMIT (Manager-Approved Void)<br/>Execute & Mark Approval Executed"]
    C5 -->|No| RejAuth["❌ REJECT (403 manager_approval_required)"]
```

### Scenario 1: Original Cashier Voids Eligible Payment Within 10 Minutes on an Open Bill
* **Preconditions:**
  - `bills.status === 'Open'`.
  - `payment.recorded_by_staff_id === current_user_id`.
  - `clock_timestamp() <= payment.recorded_at + INTERVAL '10 minutes'`.
  - Zero rows in `refund_records` for this `payment_id`.
* **Execution:**
  1. Cashier calls `POST /staff/v1/bills/:billId/payments/:paymentId/void` with `void_reason`.
  2. Acquires row lock `FOR UPDATE` on `payments` and `bills`.
  3. Verifies zero refunds exist.
  4. Inserts into `payment_void_events` (`voided_by_staff_id = current_user_id`).
  5. Trigger `trg_sync_void_to_reference_registry` transitions registry status from `Active` to `VoidedReleased`.
  6. Dynamic net valid payments $N$ drops by `payment.amount_paise`. Bill status derives to `Unpaid` or `PartiallyPaid`.
* **Architectural Determination:** **Permitted and completely safe.** Cashier can immediately re-collect corrected tender.

### Scenario 2: Original Cashier Attempts Void After 10 Minutes on an Open Bill
* **Preconditions:**
  - `bills.status === 'Open'`.
  - `payment.recorded_by_staff_id === current_user_id`.
  - `clock_timestamp() > payment.recorded_at + INTERVAL '10 minutes'`.
* **Execution:**
  1. Cashier self-void window has lapsed.
  2. Direct call without approval request is rejected: HTTP 403 `void_window_expired_manager_approval_required`.
  3. Staff creates SP-18 approval request (`action_type = 'pos.payment.void'`, `target_id = payment_id`).
  4. Manager approves request (`status = 'Approved'`, `execution_status = 'not_executed'`, within 15m TTL).
  5. Cashier re-submits void payload supplying `approval_request_id`.
  6. Backend verifies approval request matches tenant, outlet, target, is unexpired, and marks `execution_status = 'executed'`.
  7. Payment void event inserted; reference released.
* **Architectural Determination:** **Permitted with SP-18 Manager Approval.**

### Scenario 3: Another Authorized Staff Member Attempts Void Within 10 Minutes on an Open Bill
* **Preconditions:**
  - `bills.status === 'Open'`.
  - `payment.recorded_by_staff_id !== current_user_id`.
  - `clock_timestamp() <= payment.recorded_at + INTERVAL '10 minutes'`.
* **Execution:**
  - Option 24A explicitly grants the self-void privilege to **"the original cashier who recorded the payment"**.
  - Peer staff members cannot void each other's tender without authorization; doing so would destroy cash drawer accountability (Cashier A could delete Cashier B's cash intake).
  - If a peer cashier attempts void without manager approval, the backend rejects with HTTP 403 `cashier_void_attribution_mismatch`.
  - If an authorized Manager executes the call directly with an approved SP-18 request, the void is accepted.
* **Architectural Determination:** **Rejected for peer cashier; Permitted with SP-18 Manager Approval.**

### Scenario 4: Manager-Approved Void Attempted Against a Closed or Settled Bill
* **Preconditions:**
  - `bills.status === 'Closed'`, `bills.closure_kind === 'Settled'`.
  - Staff presents an approved SP-18 `approval_request_id`.
* **Execution Hazard Analysis:**
  1. The bill was settled under Option 2A: $N = T$.
  2. If the payment is voided, `payment_void_events` is inserted.
  3. Formula for $N$ strictly excludes voided payments:
     $$N_{\text{new}} = N_{\text{old}} - \text{payment.amount\_paise} \implies N_{\text{new}} < T$$
  4. The bill row remains in PostgreSQL as:
     `status = 'Closed'`, `closure_kind = 'Settled'`.
  5. **The Contradiction:** Dynamic financial calculation reports an **unpaid balance due** ($T - N > 0$, status `PartiallyPaid` or `Unpaid`), while the database ledger asserts the bill is fully `Settled`!
  6. **Inability to Re-Collect Tender:** In `services/api/src/domain/payment-service.ts` line 282:
     ```typescript
     if (bill.status !== 'Open') {
       throw new DomainError('bill_already_closed', 'Cannot record payment against a closed bill', 409);
     }
     ```
     No cashier can tender replacement money because the bill is closed!
  7. **Table Turnover Incoherence:** The dining table session may have already undergone `turnoverTableOperation`, closing the session and seating a new customer.
* **Architectural Determination:** **Fatal Invariant Violation.** Under the current schema and domain model, manager approval cannot safely execute a post-settlement void.

### Scenario 5: Payment Has Already Been Partially Refunded
* **Preconditions:**
  - `payments` row exists for ₹1,000.
  - A refund of ₹300 was previously recorded in `refund_records`.
  - Staff attempts to void the ₹1,000 payment (with or without manager approval).
* **Execution:**
  - Option 4A (Strict Void-After-Refund Invariant) governs.
  - Database trigger `fn_prevent_void_if_refunded` fires `BEFORE INSERT ON payment_void_events`.
  - Trigger raises exception:
    `RAISE EXCEPTION 'Option 4A Violation: Cannot void payment % because completed refunds exist against it' USING ERRCODE = '23514';`
  - Transaction rolls back immediately with HTTP 409 `payment_has_refunds`.
  - SP-18 manager approval **cannot override** this trigger.
* **Architectural Determination:** **Strictly Prohibited & Rejected by Database Trigger.**

### Scenario 6: Payment Has Already Been Fully Refunded
* **Preconditions:**
  - `payments` row for ₹1,000.
  - A full refund of ₹1,000 exists in `refund_records`.
  - Staff attempts to void the payment.
* **Execution:**
  - Identical to Scenario 5.
  - If the void were permitted, net valid money would double-count the reversal:
    $$N = \sum \text{valid payments} - \sum \text{refunds} = 0 - 1000 = -1000\text{ paise}$$
    Creating an impossible negative payment liability ($N < 0$).
  - Trigger `fn_prevent_void_if_refunded` aborts transaction (`SQLSTATE 23514`).
* **Architectural Determination:** **Strictly Prohibited & Rejected by Database Trigger.**

### Scenario 7: Concurrent Refund and Void Attempts on the Same Payment
* **Preconditions:**
  - Thread 1 attempts `recordRefundOperation`.
  - Thread 2 attempts `voidPaymentOperation`.
* **Execution:**
  - Both triggers (`fn_prevent_void_if_refunded` and `fn_prevent_refund_if_voided`) acquire an exclusive row-level lock on the parent payment:
    `PERFORM 1 FROM "payments" WHERE id = NEW.payment_id FOR UPDATE;`
  - Thread 1 locks the payment row, verifies no void event exists, inserts refund, and commits.
  - Thread 2 unblocks, re-evaluates the check under lock, detects the committed refund, and raises exception `23514`.
  - Exactly one operation wins; the other fails cleanly.
* **Architectural Determination:** **Safe & Deterministic Serialization (Zero Deadlock Risk).**

### Scenario 8: Idempotent Replay of an Earlier Void Request
* **Preconditions:**
  - Payment void succeeded previously with `idempotency_key = K`.
  - Client connection dropped before receiving HTTP 200; client re-submits identical payload.
* **Execution:**
  - Domain service queries `payment_void_events` by `(tenant_id, outlet_id, idempotency_key)`.
  - Matching event found; payload verified.
  - Cached result returned immediately with existing void timestamp.
  - Zero additional mutations executed.
* **Architectural Determination:** **Idempotent & Safe (HTTP 200 Replay).**

---

## 3. Deep Architectural Analysis of Post-Settlement Voids

### 3.1 The Invariant Conflict
The fundamental settlement invariant defined in Blueprint v0.2 §11, Decision Register v0.7 §5.5, and PO Directive `PO-DIR-2E.3-IMPLEMENTATION` states:

$$\text{Bill Settlement Gate unlocks } \iff N = T$$

When a bill is settled, the fiscal transaction for that dining or counter event is closed:
1. `bills.status` transitions from `'Open'` to `'Closed'`.
2. `bills.closure_kind` transitions from `NULL` to `'Settled'`.
3. `bills.closed_at` is timestamped.

If a payment on a settled bill is subsequently voided:
$$N_{\text{new}} = N_{\text{settled}} - \text{voided\_amount} < T$$

This creates a **Falsely Settled Bill**:
* A database row asserting `closure_kind = 'Settled'`.
* A financial calculation reporting $T - N > 0$ (unpaid balance due).
* Gross financial reporting discrepancies between settled sales totals and tender intake ledgers.

### 3.2 The Reopening Dilemma
Could the system automatically "reopen" the bill upon a manager-approved void?
The System Architect analyzed this possibility and found severe structural blockers:

1. **Check Constraint Violation:**
   `packages/db/src/schema/bills.ts` enforces `chk_bills_status_closure_coherence`:
   ```sql
   (status = 'Open' AND closure_kind IS NULL AND closed_at IS NULL AND closed_by_staff_id IS NULL AND closure_reason IS NULL AND written_off_amount_paise = 0)
   OR
   (status = 'Closed' AND closure_kind IS NOT NULL AND closed_at IS NOT NULL)
   ```
   Reopening requires resetting `status = 'Open'`, `closure_kind = NULL`, and `closed_at = NULL`.
2. **Table Turnover Separation (SP-03, SP-11):**
   In dine-in operations, table turnover (`turnoverTableOperation`) frequently follows bill settlement. If the table session has already closed (`table_sessions.status = 'Closed'`), an open bill bound to a closed session is an orphaned liability that violates session state machines.
3. **Abandoned Deficit Risk:**
   If a settled counter/takeaway bill is reopened to void a payment, the customer has already departed with the food. Unless a replacement payment is captured *in the exact same database transaction*, the bill is abandoned in an open state with no mechanism to recover the money.

---

## 4. Decision Packet: Two Architectural Alternatives

To eliminate the ambiguity in Q-024, the System Architect presents two viable alternatives for Product Owner selection:

```mermaid
flowchart TD
    subgraph AltA["Alternative A: Post-Settlement Voids Prohibited (Recommended)"]
        A1["Bill Status = 'Closed'?"] --> A2["❌ VOID PERMANENTLY BLOCKED (409 bill_already_closed)<br/>Settled bills cannot be voided under any role"]
        A3["Bill Status = 'Open' & >10m?"] --> A4["✅ SP-18 Manager Approval Unlocks Void"]
        A5["Need to return money post-settlement?"] --> A6["✅ Use recordRefundOperation (Option 4A preserved)"]
        A7["Cashier entered wrong tender?"] --> A8["✅ Recorded as Shift Cash-Drawer Variance (SP-17)"]
    end

    subgraph AltB["Alternative B: Explicit Settlement Reversal Workflow"]
        B1["Bill Status = 'Closed'?"] --> B2["Requires Special SP-18 Action: pos.settlement.reverse_and_void"]
        B2 --> B3["Atomic Reversal Transaction:<br/>1. Void payment<br/>2. Reopen Bill (Closed -> Open)<br/>3. Reopen Table Session (if closed)<br/>4. Immediately capture replacement tender or write off"]
        B3 --> B4["Requires New Schema & Migration: bill_reopening_events"]
    end
```

### Alternative A: Post-Settlement Voids Strictly Prohibited (Recommended)
* **Governing Rule:**
  Payment voiding is strictly an **operational error-correction tool for OPEN bills**. Once a bill transitions to `Closed` (whether `Settled` or `WrittenOff`), all payments on that bill are **permanently locked against voiding**, regardless of staff role or SP-18 manager approval.
* **Role of SP-18 Manager Approval:**
  SP-18 manager approval is required **only** when voiding a payment on an **OPEN bill after the 10-minute cashier window has expired** (or when a non-recording staff member initiates the void on an open bill).
* **How Post-Settlement Financial Corrections Occur:**
  1. *Customer Money Return:* If money must be returned to a customer after bill settlement, staff must issue a **Refund** (`recordRefundOperation`). Refunds preserve the original payment as legitimate historical intake, record an explicit disbursement in `refund_records`, and preserve accounting traceability without distorting the settled bill total.
  2. *Cashier Tender Classification Error (e.g. entered Cash instead of Card):* A tender misclassification discovered after bill settlement is treated in standard accounting as a **Cash Drawer Shift Variance** governed by SP-17 day-close reconciliation. The cash drawer will be over by ₹X and the EDC card batch will be under by ₹X. It is reconciled on the cashier's shift audit report without rewriting closed billing records.

### Alternative B: Post-Settlement Voids Allowed via an Explicit Atomic Settlement-Reversal Workflow
* **Governing Rule:**
  A manager may void a payment on a settled bill, but **never as a bare payment void**. It requires a dedicated composite domain operation: `reverseSettlementAndVoidPaymentOperation`.
* **Required Mechanics:**
  1. Requires an explicit SP-18 approval request with a new action type: `pos.settlement.reverse_and_void`.
  2. Must execute atomically in a single transaction:
     - Verify no refunds exist on target payment (Option 4A).
     - Insert `payment_void_events`.
     - Transition `bills.status` from `'Closed'` back to `'Open'`, setting `closure_kind = NULL`.
     - Simultaneously require a replacement payment payload in the same request, OR transition the bill to `WrittenOff` if uncollectible.
  3. If table session was already closed, the bill must be detached from `table_sessions` and converted into an unseated orphaned bill.
  4. Requires a new audit ledger table (`bill_reversal_events`) and a forward-only database migration.

---

## 5. Comparative Trade-Off Analysis

| Evaluation Dimension | Alternative A: Post-Settlement Voids Prohibited (Recommended) | Alternative B: Explicit Settlement Reversal Workflow |
|---|---|---|
| **Settlement Invariant ($N = T$)** | 🟢 **Strictly Guaranteed:** A settled bill is never retroactively left with an unpaid balance ($N < T$). | 🔴 **At Risk:** Temporarily reopens bill liability; risk of abandoned unpaid bills. |
| **Option 4A Compliance** | 🟢 **Perfect:** Trigger guards fully active. | 🟢 **Compliant:** Trigger guards active. |
| **Database Schema Impact** | 🟢 **Zero DDL:** Fully supported by existing Migrations `0014` and `0015`. | 🔴 **Requires Migration:** New table `bill_reversal_events` and constraint modifications. |
| **Operational Complexity** | 🟢 **Low:** Clean, standard restaurant accounting. Voids on open bills; refunds on closed bills. | 🔴 **Very High:** Reversing settlement, reopening sessions, handling departed guests. |
| **Cash Drawer Reconciliation** | 🟢 **Standard POS Practice:** Handled as shift variance under SP-17. | 🟡 **Complex Ledger Mutability:** Rewrites historical payment ledgers. |
| **Implementation Scope** | 🟢 **Ready for Slice 2E.4A-1:** Unblocks immediate domain service authoring. | 🔴 **Expands Scope:** Requires new domain services, route handlers, and test suites. |

---

## 6. System Architect Recommendation

The System Architect **strongly recommends Alternative A**.

### Architectural Rationale:
1. **Accounting Industry Standard:** In modern hospitality POS systems (Toast, Micros Symphony, Square), bill settlement marks the close of a fiscal dining event. Payments on closed tickets cannot be voided; any post-settlement money return must be transacted as a **Refund**.
2. **Protection of Option 2A:** Option 2A strictly enforces that settlement requires exact balance $N = T$. Allowing a payment to be voided on a settled bill leaves the bill marked `Settled` while dynamically having an unpaid balance $N < T$.
3. **Zero Scope Expansion:** Alternative A requires zero database migrations and zero alterations to existing schemas. It unblocks immediate execution of Slice 2E.4A-1.

---

## 7. Product Owner Decision Required

To formally close this ambiguity, the Product Owner is requested to confirm one of the following:

- **(Recommended) Confirm Alternative A:** Clarify that bill settlement is an absolute terminal barrier to payment voids. Manager approval under SP-18 applies exclusively to late voids (>10 min) on OPEN bills. Post-settlement customer money returns use `recordRefundOperation`.
- **Select Alternative B:** Direct the System Architect to design the full `reverseSettlementAndVoidPaymentOperation` schema and state machine for a future sprint.

*(Governance status in `decision-status-register.md` and `open-questions-register.md` will be updated upon Product Owner confirmation of this clarification).*

