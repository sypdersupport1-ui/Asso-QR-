# ASSO QR Order — Decision Register and Proposed State Diagrams

**Version:** 0.7 discussion draft **Prepared:** 15 October 2026 **Status:** Design-review artifact only. Not the revised
PRD, approved schema, or implementation specification. No code is included.

## 1. Purpose and decision status

This version applies Claude's v0.6 consistency review: it defines the bill-total formula, removes conflicting
availability language, adds a concrete partial-payment exception flag, fixes round-off and post-document void timing,
separates cancelled unserved lines from adjustments, corrects stale transition wording, consolidates duplicate decision
IDs, and aligns the companion decision pack. India-specific tax/document behavior remains a design proposal requiring
Chartered Accountant (CA) validation; this is not tax advice. This is still a design-review artifact and does not revise
or approve the PRD.

Use these labels throughout:

- **Confirmed earlier:** An established product constraint from previous discussion.
- **User-selected for design review:** The user has chosen the direction for the next design review. It should be
  carried forward, but state diagrams and edge cases still need validation before PRD approval.
- **Provisional recommendation:** A suggested default, not approved.
- **Open decision:** The user or an appropriate business stakeholder must decide.
- **Blocked:** A downstream artifact (such as final schema, release criteria, or QR-label generation) cannot be
  finalized until dependencies are resolved.

The diagrams express business-level behavior. They do not prescribe database tables, framework APIs, or source code.

### Version 0.7 change summary

- Defined `T` precisely: per-order bills count their own order from submission; session bills count released orders
  only; cancelled/rejected/expired lines are excluded as specified below.
- Replaced leftover payment-status transition wording with a single derived formula; payment status is never stored as a
  workflow state.
- Removed the conflicting second availability check at release. Availability is checked at staff acceptance or before
  taking external payment and a passed payment check is binding through release.
- Added the provisional `needs_manager_resolution` flag for partial payments during an active hold; it suspends expiry
  while the order remains `AwaitingPayment` and routes resolution through a manager inbox.
- Specified round-off timing before the amount is presented for payment and prohibited silent changes to amounts already
  relied on by recorded payments or issued documents.
- Clarified voids after document issue, credit-note/correction handling, cancelled unserved line treatment, ticket-level
  handover, and adjustment permission classes.
- Added missing table-generation/cutoff, reset, payment, adjustment, document-numbering, and cursor races.
- Merged duplicate POS semantics and derived-payment-status decisions; added the required daily payment-by-method/staff
  summary.
- Aligned the companion consolidated decision pack; explicitly left QR token reprint strategy, payment-hold edge cases,
  tax/document rules and all other unapproved choices provisional.

---

## 2. Product and architecture constraints

### 2.1 Confirmed earlier

- ASSO QR Order is a new standalone product with a fresh codebase, schema, and deployment. Do not migrate or reuse the
  previous application implementation.
- Hotel management and hotel folio functionality are out of scope.
- Restaurant operations are the first vertical; cinema concessions may follow. Food court scope remains undecided.
- **Both dine-in table service and counter/takeaway service are required in v1.** Policy can differ by service context.
- Customer QR and staff POS orders use the same authoritative backend order engine. KDS displays work only after an
  order passes its release gate.
- Counter payment recording is required in v1. Supported staff-recorded methods selected so far are cash, outcomes from
  an external card terminal, and manually recorded UPI. The verification process remains open; this is not an online
  payment gateway integration.
- Online payments remain disabled until a real provider is selected, integrated, verified, and tested.
- Server-side logic is authoritative for prices, taxes, availability, QR context, permissions, order transitions, and
  payment state.
- **India is the confirmed initial launch market and INR the confirmed currency.** This does not finalize GST
  registration profiles, tax treatment, price inclusivity, statutory document requirements, invoice numbering, or
  B2B/B2C scope; those require explicit product decisions and CA validation.
- PostgreSQL is the preferred database technology; managed provider/region are not yet locked.
- Both manual tenant onboarding and self-service registration are required in v1. Tenant lifecycle and live activation
  remain open.
- Customer mobile app: one shared ASSO app across businesses, primary in the future, with a **permanent lightweight web
  ordering fallback**. Outlet admin, POS, KDS, and platform administration remain web experiences.
- Proposed stack direction is TypeScript, Next.js for the web application, Fastify as a separate API, PostgreSQL
  (Supabase remains the preferred candidate pending validation), OpenAPI-based REST/JSON contracts, and a separate
  worker process. These technical selections remain subject to ADRs and validation.

### 2.2 User-selected for this design review: service, billing, expiry, payment recording

1. **Separate release gate from settlement timing.** No automatic release policy in v1.
2. **Table sessions:** open on the first accepted QR dine-in order or the first staff-created POS dine-in order; bind
   relevant guest sessions; close after settlement and resolution of outstanding orders.
3. **Billing:** multiple orders per dine-in bill; one bill per counter/takeaway order; multiple payments per bill; no
   splitting a bill by guest or item in v1.
4. **Expiry:** separate configurable deadlines, with 10 minutes for staff-acceptance QR orders and 15 minutes for
   pay-first QR orders as candidate starting values. Once an order actually expires, expiry is terminal and the customer
   must reorder. A time-limited payment hold, if granted before expiry, temporarily changes the effective deadline; it
   does not reinstate an already expired order.
5. **Counter payment recording:** cash, outcomes from an external card terminal, and manually recorded UPI. Record cash
   tendered, amount applied, and change returned. These are manual records, not automatic payment-provider verification;
   UPI/card verification procedure remains open.

### 2.3 User-selected for the next design review: D1–D3

**D1 — Payment after expiry:** adopt both (a) a short, capped payment hold that may be requested while a pay-first order
is still valid and (b) a manager-only late-payment exception for external money already received after the order has
expired or could not be recorded normally. Do not reinstate the expired order. Exact hold duration, eligibility, and
resolution workflow remain open.

**D2 — Exceptional financial actions:** use a shared exception framework requiring manager permission, reason code,
note, re-authentication, an audit trail, and inclusion in a daily exception report. Initially do not impose amount-based
approval thresholds. The definition of “manager,” exact re-authentication mechanism, and which actions (unpaid handover
override, table-bill write-off, late-payment resolution, refund approval) use the framework remain to be finalized. This
updates the existing write-off/waiver decision (DEC-022); it does not silently approve every possible exception.

**D3 — Refunds and voids:** include manual refund records and controlled payment voids in v1 (new DEC-037). A refund
record documents a return of money carried out outside ASSO; it does not transfer money itself. A void corrects an
erroneous payment entry under a narrow, permission-controlled rule. Exact void window, authorization rules, and
refund/credit closure behavior require state-model validation. Keep the existing DEC-036 identifier for
rejection/cancellation/waste rules.

### 2.4 Confirmed launch market and currency; money rules remain open

India is the confirmed initial launch market and INR the confirmed currency. All money calculations should use integer
paise and an explicit `INR` code as the current design recommendation. This confirmation does **not** approve GST
profiles, tax rates, price inclusivity, receipt/invoice types, document timing or numbering, B2B/B2C support, service
charges, credit-note rules, or refund tax treatment. See §5.8; those choices remain blocked pending business decisions
and CA validation.

---

## 3. Core modeling rules

### 3.1 Keep these concepts separate

- **Service context:** where/how the order is served (for example, dine-in table, counter, takeaway pickup, or future
  cinema seat).
- **Table session:** an operational grouping of activity at a table while guests are seated.
- **Release gate:** the event required before an order reaches the kitchen/fulfillment workflow (staff acceptance or
  payment recorded).
- **Settlement timing:** when the bill must be settled (before release, before handover, or at table-session end,
  subject to the validity matrix).
- **Order lifecycle:** pending release, released, rejected, expired, cancelled, and completed.
- **Kitchen ticket lifecycle:** preparation and handover for each station/ticket.
- **Bill closure:** an explicit financial/business event, not synonymous with payment status.
- **Payment status:** derived from the current bill total after approved adjustments compared with net valid payments,
  voids, and completed refunds; it is not a closure state.
- **Bill adjustment:** a separate record for a genuine authorized change to the bill total (for example, discount,
  system-generated round-off or a legally appropriate goodwill reduction), with type, amount, reason,
  actor/authorization class and tax treatment. A write-off is a bill closure kind with a recorded written-off amount,
  not a bill adjustment that reduces the supply value or tax base. Cancelled, unserved lines are excluded from the bill
  total automatically before document issue; they are not discounts or adjustments.
- **Tax document:** a separately numbered document/record whose type and timing depend on the approved India tax profile
  and CA-validated rules; it is distinct from the order number and bill state.
- **Credit note/correction record:** a separate record for legally appropriate corrections after a tax document has been
  issued; exact requirement and linkage await CA validation.
- **Exception handling:** audited manager-authorized resolution of special financial/operational cases.

A table order may be completed while the table bill remains unpaid. A paid bill can remain open during a dine-in session
because guests may place more orders. Do not overload a single status field to represent these states.

### 3.2 Policy resolution and snapshots

**Provisional recommendation:** resolve policy using an outlet default plus an override by service-context type, not by
individual table in v1. Whether a context uses table sessions is an explicit policy attribute; do not infer it just from
the words “dine-in,” “counter,” or “takeaway.”

The effective policy contains separate attributes:

- `uses_table_session` (yes/no);
- release gate (`staff_acceptance` or `payment_recorded`);
- settlement timing (`session_end`, `before_release`, or `before_handover` as allowed by the matrix);
- acceptance/payment deadline policy;
- service/fulfillment mode, including whether a physical table/seat label is used.

**Validity rules proposed for v1:**

- A context that uses a table session settles at session end and uses staff acceptance as its normal release gate.
- A payment gate requires per-order settlement before release; it must not be combined with session-end settlement.
- Staff acceptance with pay-before-handover is for per-order contexts, not an informal credit account.
- Automatic release is not offered.
- Invalid combinations are rejected during configuration, not left for UI behavior to resolve.
- Remote takeaway, if later allowed, should default to pay-first; whether remote takeaway is in v1 remains open.

**Snapshot precedence proposal:**

- Each order snapshots its release gate, deadline policy, and effective context policy at creation.
- A table session snapshots its settlement timing and relevant context/session policy when opened.
- The session snapshot governs settlement timing for orders in that session; each order's own snapshot governs its
  release gate and deadline.
- Configuration changes apply to new orders/contexts/sessions, not silently to in-flight orders or open sessions.
- If a pending order's policy is incompatible with an open session, reject it with stable reason code `policy_changed`;
  tell the customer to review/reorder. Do not attach it to a session under incompatible rules.

These rules are still design proposals and must be approved before schema design.

### 3.3 Pending orders, sessions, and bills

The association rule must distinguish session-based contexts from per-order contexts:

- **Per-order contexts:** create the order and its bill together at submission. This includes counter/takeaway
  pay-first. A POS pay-first cart remains a draft; its confirmed payment-and-create command coordinates payment
  recording and creation/release of the order.
- **Session-based dine-in contexts:** a pending first QR order may temporarily have no final bill/session association.
  When staff accepts it, one transaction gets/creates the table session and its bill, binds the guest session to that
  session, attaches the order to the bill, and releases the order. A staff-created POS dine-in order gets/creates the
  session and bill as part of creation; an authorized staff-created order counts as accepted.
- **Invariant proposal:** every order that is not pending must have exactly one bill. A pending first dine-in QR order
  may lack the final session bill until acceptance. An expired/rejected per-order order closes its bill as voided once
  its billable amount is zero and no money/credit remains unresolved.
- Every order on a dine-in bill must share that bill's table session, service context, tenant, and outlet. A
  table-session bill cannot collect orders from another context.
- Closing a session checks pending orders by service context and context/table generation—not only through the
  bill/session, because a pending first order may not yet have either association.

This is a proposed model. Confirm it before final domain-model/schema approval.

## 4. Release-gate and settlement-timing matrix

**Release gate** means what must happen before an order enters kitchen/fulfillment. **Settlement timing** means by when
the bill must be fully settled. Contexts explicitly declare whether they use table sessions.

| Uses table session? | Release gate      | Settlement timing | Intended context               | Status                                                                        |
| ------------------- | ----------------- | ----------------- | ------------------------------ | ----------------------------------------------------------------------------- |
| Yes                 | Staff acceptance  | At session end    | Dine-in table session          | User-selected model; proposed default                                         |
| No                  | Payment recorded  | Before release    | Counter/takeaway pay-first     | User-selected model; proposed default for counter/takeaway                    |
| No                  | Staff acceptance  | Before handover   | Counter/takeaway pay-at-pickup | Valid v1 alternative; availability by context remains provisional             |
| Yes                 | Payment recorded  | At session end    | Invalid in v1                  | Contradictory: gate says pay before release while settlement says session end |
| No                  | Staff acceptance  | At session end    | Not offered in v1              | Would create a per-order credit/house-account behavior                        |
| Any                 | Automatic release | Any               | None                           | Excluded by user decision                                                     |

### Proposed behavior by channel

| Context/policy                                            | QR order                                                                                                                        | POS order                                                                                                                 | Handover/settlement                                                                                                                   |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Session-based table: staff acceptance, pay at session end | Waits for staff acceptance. First acceptance opens/gets the session and bill, binds the guest session, and releases atomically. | First staff-created dine-in order opens/gets the session and bill; creation counts as accepted.                           | Food may be served before payment; bill closes only after session close and settlement, or a separately authorized exception.         |
| Per-order pay-first                                       | Order and bill are created pending payment; payment hold may be requested while still valid, after availability is revalidated. | Cart is a draft. A single coordinated backend operation records the staff-entered payment and creates/releases the order. | Order cannot release until net valid payments cover its bill. External-money/database failures use the reconciliation/exception path. |
| Per-order staff acceptance, pay before handover           | Waits for staff acceptance.                                                                                                     | Authorized staff creation counts as acceptance.                                                                           | May prepare while unpaid; handover blocked until paid, except manager-authorized audited override.                                    |

**No gate bypass:** QR and POS call one order-intake/domain use case. The UI cannot directly set `Released`. Transitions
validate effective policy, expected current state, database-time deadline, payment gate, context/session generation and
session compatibility. Availability is checked at staff acceptance for staff-gated orders and at payment-hold start or
POS pre-payment before money is taken. A successful pre-payment availability check is binding through release; do not
re-block release solely because menu availability changed later. The submitted order's price/tax snapshot governs unless
an explicit, CA-approved legal correction is required. For external card-terminal and manually recorded UPI, ASSO
records staff verification; it does not independently verify the money movement in v1.

## 5. Updated proposed state diagrams

### 5.1 Order lifecycle

```mermaid
stateDiagram-v2
    direction LR
    [*] --> AwaitingStaffAcceptance: QR, staff-acceptance gate
    [*] --> AwaitingPayment: QR, payment-before-release gate
    [*] --> Released: authorized POS order under staff-acceptance gate
    [*] --> Released: POS payment-and-create succeeds atomically

    AwaitingStaffAcceptance --> Released: staff accepts before deadline and availability is valid
    AwaitingStaffAcceptance --> Rejected: staff rejects with reason
    AwaitingStaffAcceptance --> Cancelled: permitted cancellation before acceptance
    AwaitingStaffAcceptance --> Expired: database time reaches deadline

    AwaitingPayment --> Released: full net valid payment satisfies gate before effective deadline
    AwaitingPayment --> Rejected: staff rejects when no hold is active
    AwaitingPayment --> Cancelled: permitted cancellation when no hold is active
    AwaitingPayment --> Expired: database time reaches effective deadline

    Released --> Cancelled: whole-order cancellation only before any ticket is handed over
    Released --> Completed: all non-cancelled tickets are handed over

    Rejected --> [*]
    Cancelled --> [*]
    Expired --> [*]
    Completed --> [*]
```

**Payment hold is an attribute/lock, not an order state.** While an authorized cashier is processing a payment, the
order remains `AwaitingPayment`; an audited `hold_until` temporarily adjusts its effective deadline. A hold may start
only while the order is valid. One hold is active at a time. While active, customer cancellation and staff rejection are
locked; a manager may resolve an exceptional case through the audited exception workflow. Hold duration, cap, initiator
permission, and partial-payment behavior remain open. A three-minute hold and a total cap around ten minutes are
candidates only.

**Availability rule corrected:** a successful availability check at hold start (before external money is taken) or at
the POS pre-payment step is binding for that order through release. Do not block release a second time solely because
the item's current menu availability changed after payment was collected; that would create a paid-but-unreleaseable
order. If the business later cannot fulfill an item, staff must use the cancellation/financial-resolution workflow. This
is not inventory reservation: v1's manual sold-out state must treat an order whose pre-payment check passed as a
commitment unless staff cancels it with an audited reason. Staff-acceptance orders recheck availability when accepted,
before release.

**Required rules:**

- Initial 10-minute staff-acceptance and 15-minute pay-first QR deadlines are candidate values only, subject to pilot
  calibration. POS carts are drafts and do not start an order or expiry clock.
- A pay-first POS command checks availability before any external payment is taken and then coordinates payment
  recording and order creation/release idempotently. A successful pre-payment check binds availability for that order
  through release; there is no second availability gate at release. If payment is taken externally but persistence
  fails, do not retry blindly; use the external-money receipt/reconciliation path.
- Release, creation of required kitchen tickets, and durable order-change event commit in one database transaction. The
  release decision checks expected current state, deadline using database time, policy snapshot, valid net payment gate
  (where required), context generation, and session compatibility.
- A payment gate is satisfied only when **net valid payments cover the full amount due for release**. A partial payment
  alone does not release the order. Handling a partial payment while a hold approaches expiry remains open (DEC-063).
- Rejection requires a reason code. Pending orders are shown to authorized staff in the acceptance inbox; they are not
  sent to KDS until released.
- A whole-order cancellation is allowed only before any kitchen ticket has been handed over. Once any ticket has been
  handed over, resolve unserved tickets separately and use an approved bill adjustment/credit-note path for any amount
  correction; do not erase the handed-over part of the order.
- If every ticket is cancelled, the order becomes `Cancelled`. Otherwise the order is considered `Completed` only after
  every remaining non-cancelled ticket is handed over; ticket-level history preserves partial fulfillment and waste.
- A late external payment never reinstates an expired, rejected, or cancelled order. Log the actual external money
  receipt and resolve it through the manager-controlled exception workflow.
- Any item-routing validation occurs before an order can release. Items needing no preparation route through a “pass”
  station so handover can still be recorded.

### 5.2 Late-payment exception and payment-hold flow (D1 selected; details provisional)

```mermaid
flowchart TD
    A[Pay-first QR order AwaitingPayment] --> B{Order valid at hold start?}
    B -- No --> C[Do not start hold; if external money already received, log unresolved receipt]
    B -- Yes --> D[Revalidate availability before taking money]
    D --> E{Available?}
    E -- No --> F[Do not take money; reject/cancel with reason]
    E -- Yes --> G[Create one audited hold_until; order remains AwaitingPayment]
    G --> H{Payment activity}
    H -- Full valid amount applied --> I[Release via normal policy engine; create tickets and event atomically]
    H -- Partial valid payment --> J[Set needs_manager_resolution; suspend expiry; keep AwaitingPayment]
    J --> K[Manager inbox: extend hold once, complete payment, or cancel and refund recorded amount]
    H -- No payment by effective deadline --> L[Expire terminally]
    C --> M{Was external money received or outcome unresolved?}
    L --> M
    M -- No --> N[No financial exception; ordinary terminal flow]
    M -- Yes --> O[Cashier/staff logs unresolved external receipt with evidence]
    O --> P[Manager resolves once]
    P --> Q{Resolution}
    Q -- Refund --> R[Return externally; record linked refund]
    Q -- Exact replacement --> S[Check all original items can be supplied]
    S --> T{All available?}
    T -- No --> R
    T -- Yes --> U[Create exact-snapshot replacement; apply receipt once through normal gate]
```

**Rules and open details:**

- A payment hold is an audited `hold_until` attribute on an order that remains `AwaitingPayment`; it is not an order
  lifecycle state. One active hold per order is allowed. A normal hold starts only while the order is valid and after
  availability has been checked.
- **Provisional partial-payment rule:** if a valid partial payment is recorded during an active hold, set
  `needs_manager_resolution`, suspend automatic expiry, leave the order `AwaitingPayment`, and show it in the manager
  inbox. The manager may extend the hold once, collect the remaining valid amount, or cancel and record a refund for the
  received amount. The flagged order warns/blocks business-day close until resolved. This mechanism needs your approval
  before pay-first acceptance tests.
- The cashier may log an unresolved external-money receipt; only a manager resolves it. Cashier permission, acceptable
  evidence and reporting audience remain provisional. Create an exception only when money was actually received or the
  external outcome is unresolved; expiry alone does not create a money exception.
- An expired, rejected or cancelled order is never reinstated. A replacement order is an exact copy of the original
  items and stored price/tax snapshot, not repriced. If any item is unavailable, refund instead. An exception receipt
  may satisfy a gate only once, through the normal policy engine; it cannot fund both a replacement and a refund.
- If a payment record already exists normally, use the normal payment/refund path rather than recording the same money
  again as an exception receipt. An external receipt records amount, method, time, actor, reference/evidence, related
  original order, and exactly-once resolution.
- Round-off and the payable amount must be calculated before money is taken. Do not block release a second time because
  availability changed after a successful pre-payment check; inability to fulfill later is handled by staff cancellation
  and the appropriate refund/document correction.

### 5.3 Kitchen ticket lifecycle and derived order completion

```mermaid
stateDiagram-v2
    direction LR
    [*] --> New: released order creates station ticket
    New --> Preparing: kitchen starts work
    Preparing --> Ready: preparation complete
    Ready --> HandedOver: handed over/served
    New --> Cancelled: cancellation before preparation
    Preparing --> Cancelled: authorized cancellation; record waste
    Ready --> Cancelled: no-show or cancelled before handover; record reason
    HandedOver --> [*]
    Cancelled --> [*]
```

- Track handover per ticket, not by setting the order completed at the first handover. The order's fulfillment
  completion is derived when every non-cancelled ticket has reached `HandedOver`.
- A whole-order cancellation is allowed only if no ticket has been handed over. Once one or more tickets are handed
  over, staff may cancel only the remaining unhanded tickets with permission/reason and record waste as appropriate.
  **Cancelled, unserved ticket lines are automatically excluded from `T` before a tax document is issued; do not create
  a discount/adjustment for a supply that did not occur.** Already handed-over lines remain billable. If a tax document
  has already been issued, handle cancelled unserved lines through the CA-approved credit-note/correction path rather
  than editing the original document.
- If every ticket is cancelled before any handover, the order becomes `Cancelled`. If at least one ticket was handed
  over and all remaining tickets are later cancelled, the order's fulfillment is complete-with-cancellations; the ticket
  history must retain which items were handed over and which were cancelled. Customer-facing copy can use a stable
  completed/partially-fulfilled summary; exact wording remains open.
- Items requiring no preparation still route to a “pass” station so handover is recorded consistently.
  `Ready → Cancelled` covers uncollected/no-show items before handover.
- A pay-at-pickup context blocks each ticket's handover until its bill is settled, unless a manager authorizes an
  audited override. A session-based dine-in order can be handed over while its shared bill remains unpaid.
- KDS displays released orders only. Order acceptance and rejection happen through POS or an authorized staff/handheld
  acceptance inbox, not an unreleased KDS shortcut. Cancellation stays visible on KDS until acknowledged.
- One station may be sufficient for the initial UI, but the domain model preserves multiple station tickets. Number of
  stations, ticket-level UI, recall/rework, printers, and kitchen devices remain provisional until the pilot workflow is
  known.

### 5.4 Table-session lifecycle

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Open: first QR order accepted
    [*] --> Open: first authorized POS dine-in order created
    Open --> Open: compatible supplementary order accepted
    Open --> Closed: atomic close command validates all conditions
    Open --> Open: close command rejected; session unchanged
    Closed --> [*]
```

There is no persistent `ClosePending` state. Closing is a single atomic command that either closes the session or
rejects the request.

**Rules (proposed unless otherwise labelled):**

- QR scan alone does not open a session. When staff accepts the first QR dine-in order, one transaction gets/creates the
  session and bill, binds the guest session, attaches the order, releases it, and writes tickets/events. A first
  authorized POS dine-in order gets/creates the session and bill; staff creation counts as acceptance.
- At most one open session per service-context instance. Parallel first acceptances resolve to one session. A pending
  first dine-in order may have no bill/session yet; closing must search pending orders by service context and context
  generation, not only through a bill/session relationship.
- Pending orders do not count toward the billable total but block session closure. The closure command locks the
  context/session, checks all pending orders and ticket states under the lock, validates settlement/write-off rules,
  issues the required tax document if that issue timing is confirmed by the CA, closes the bill and session, and
  increments generation in the same transaction. If any required step fails, none commits. If a legally required
  document cannot be issued at session close, the session cannot silently close as if it had been issued.
- A session with only cancelled orders can close with a zero-total/voided bill once pending orders are resolved. Two
  concurrent close attempts are idempotent; accept-vs-close has exactly one valid outcome.
- An active table session may remain open across business-day cutoff. At cutoff, increment generation only for contexts
  with no open session. For a context with an open session, defer increment until session close. A staff “reset
  context/table” must only run when no session is open, or as part of the same audited force-close flow; resolve/reject
  pending orders first so no order is stranded.
- Every guest session stores the service-context generation it observed, whether or not it is eventually bound to a
  table session. New ordering is allowed only while generation matches and any table-session binding remains active.
  Closing/resetting a context invalidates old ordering credentials, including guest sessions that scanned but never got
  an accepted order. Existing read-only tracking may continue for the configured tracking window.
- Proposed operational controls: show context label and session age/orders/total on the acceptance screen; warn on idle
  sessions; provide manager force-close with reason, using the same atomic checks (not a bypass); support a
  pause-ordering switch; cap pending orders per context (candidate three); pending-order inbox with sound; batch accept
  as a staff action; and keep KDS cancellation notices visible until acknowledged. These remain candidates for v1 scope
  approval.

### 5.5 Bill closure and derived payment status

Payment status is a calculation from bill total and net valid money. It is never stored as a mutable workflow state.
Bill closure is a separate explicit outcome generated by the command that satisfies the closure conditions.

```mermaid
flowchart TD
    A[Recompute bill total T and net money N under bill lock] --> B{T = 0?}
    B -- Yes --> C{N = 0?}
    C -- Yes --> D[ZeroDue]
    C -- No --> E[CreditDue; resolve credit before close]
    B -- No --> F{N = 0?}
    F -- Yes --> G[Unpaid]
    F -- No --> H{N < T?}
    H -- Yes --> I[PartiallyPaid]
    H -- No --> J{N = T?}
    J -- Yes --> K[Paid]
    J -- No --> E
```

#### Define the inputs once

- `T` = the current billable total after approved adjustments, tax and the applicable system round-off. It is the sum of
  non-cancelled, non-rejected and non-expired billable order lines on that bill, plus applicable approved adjustments
  and tax components.
  - **Per-order contexts:** the bill counts its own order from submission, so a pay-first order can be priced and paid
    while pending.
  - **Session-based contexts:** the session bill counts only released orders. A pending first dine-in QR order has no
    bill until acceptance and attachment.
  - Lines for cancelled, unserved tickets are excluded automatically before a tax document is issued; they are not a
    discount/adjustment. After document issue, the original issued amount/document remains immutable until a CA-approved
    credit-note/correction is recorded; do not silently remove the line from the issued total. Handed-over lines remain
    billable.
- `N` = net valid money received and applied to the bill: the sum of valid, non-voided payment records minus completed
  refunds. A voided payment is excluded. An unresolved external-money receipt does not count in `N` until it is validly
  applied exactly once.

| Condition                            | Derived payment status |
| ------------------------------------ | ---------------------- |
| `T = 0` and `N = 0`                  | `ZeroDue`              |
| `T > 0` and `N = 0`                  | `Unpaid`               |
| `T > 0` and `0 < N < T`              | `PartiallyPaid`        |
| `T > 0` and `N = T`                  | `Paid`                 |
| `N > T` (including `T = 0`, `N > 0`) | `CreditDue`            |

A negative `N`, over-refund, or refund exceeding the eligible credit/amount actually returned is invalid and must be
rejected/flagged. **For a release/handover gate, the bill is covered when `T > 0`, `N >= T`, and no unresolved payment
exception remains.** Coverage does not by itself permit bill closure. `CreditDue` cannot close until the credit is
refunded or otherwise resolved through an authorized correction. `ZeroDue` can close only when all orders/tickets are
terminal, required documents/corrections are resolved, and no external-money exception remains.

#### Bill closure

- A per-order bill can be closed by the terminal-order settlement command when its order is terminal, the financial
  position is resolved, no credit remains, and no external-money exception is open.
- A session bill remains open during the table session, even if it is fully paid mid-meal, because later orders may
  increase `T`. The atomic session-close command closes it only after no pending orders remain, order/ticket outcomes
  are resolved, and the financial position is resolved: the bill is paid with no credit due, it is zero due, or an
  authorized write-off resolves a receivable. Any unresolved credit, external-money receipt or required
  document/correction blocks closure. The document action required by the CA-approved rule must succeed in the same
  transaction.
- `ClosedWrittenOff` is a closure kind with the written-off amount, reason and authorizer. It does not reduce `T`,
  taxable value or an issued document. Proposed document behavior is to preserve the full value of supply; CA must
  confirm the accounting/tax treatment for each supported seller profile.
- Closed financial records are immutable in normal workflows. Post-closure corrections require an authorized
  adjustment/refund/credit-note/exception process. A voided bill is not allowed to pretend no tax document was issued;
  if a document exists, the approved correction path must be completed.

#### Round-off and adjustments

- Calculate the payable amount and system round-off before the amount is presented for payment. Recompute the system
  round-off when an open bill's total changes while it can still be changed safely; the adjustment is replaceable only
  until a payment relies on that payable amount or a document is issued. Never silently change an amount already relied
  on by a recorded payment or an issued document; any difference must use the approved correction workflow. Final
  rounding and tax-component allocation remain CA decisions.
- Adjustment types are distinct: **system-generated** (e.g. round-off; no human approver but audit), **discretionary**
  (discount/goodwill; role permission, reason and audit), and **exceptional** (manager-approved correction with
  exception record). Write-offs are not bill adjustments.
- Payment-status formula does not have a transition list. A supplementary order can increase `T` and make a formerly
  `Paid` open session bill `PartiallyPaid`. A completed refund lowers `N`; a genuine reduction of amount due changes `T`
  through an authorized adjustment/correction. A refund must not be used as a back door to reverse a legitimate payment
  or reduce `N` below `T` outside an authorized correction.
- A void after order release does not un-release an order or reverse kitchen work. Flag `paid_then_voided_after_release`
  and require manager resolution. After a tax document has been issued, a payment void requires manager-controlled
  document correction/credit-note handling as confirmed by the CA.

### 5.6 Payment void and manual refund records (D3 selected; details provisional)

```mermaid
flowchart TD
    A[Payment or external-money receipt exists] --> B{Was money actually returned?}
    B -- Yes --> C[Return money outside ASSO]
    C --> D[Record idempotent refund against exactly one payment or receipt]
    D --> E[Validate cumulative refunds do not exceed eligible amount/credit]
    E --> F[Recompute N; audit actor, method, reference, time and reason]
    B -- No --> G{Is recorded payment entry erroneous?}
    G -- Yes --> H{Tax document issued or cashier void window/permissions expired?}
    H -- No --> I[Void erroneous entry with reason and audit]
    H -- Yes --> J[Manager-controlled correction path; credit note if CA requires]
    G -- No --> K[No financial change; preserve evidence]
```

- A refund record is created only after money has actually been returned externally. `CreditDue` represents a calculated
  credit requiring resolution; it is not a completed refund. A refund references exactly one normal payment or
  external-money receipt.
- Refunds require manager approval in the current proposal. They cannot exceed money actually returned, net paid, or the
  currently authorized credit; duplicate refunds are prevented with idempotency and source linkage.
- A payment void corrects an erroneous data-entry record; it is not a refund. Cashier self-void before any document
  issue within a short window is still an open policy (10 minutes is a candidate). After document issue, a void requires
  manager-controlled correction and CA-confirmed treatment; do not silently invalidate a tax document.
- An unresolved external-money receipt may be logged by a cashier/staff user (permission still provisional) and resolved
  once by a manager. A late-payment replacement is an exact snapshot, must be available, and the exception amount is
  applied exactly once through the normal policy gate.
- Card-terminal/UPI external reference requirements, merchant-side evidence, duplicate-reference namespace, manager
  definition, re-authentication mechanism, report audience and same-day resolution target remain provisional.

### 5.7 Domain relationship diagram

```mermaid
erDiagram
    TENANT ||--o{ OUTLET : owns
    TENANT ||--o{ SELLER_TAX_PROFILE : has
    OUTLET ||--o{ SERVICE_CONTEXT : configures
    SERVICE_CONTEXT ||--o{ ORDER : receives
    SERVICE_CONTEXT ||--o{ TABLE_SESSION : may_have
    SERVICE_CONTEXT ||--o{ GUEST_SESSION : scopes
    TABLE_SESSION o|--o| BILL : has_session_bill
    TABLE_SESSION o|--o{ GUEST_SESSION : binds
    BILL o|--o{ ORDER : contains_when_assigned
    BILL ||--o{ PAYMENT : receives
    BILL ||--o{ BILL_ADJUSTMENT : adjusted_by
    BILL o|--o{ TAX_DOCUMENT : documented_by
    TAX_DOCUMENT ||--o{ TAX_LINE : contains
    TAX_DOCUMENT o|--o{ CREDIT_NOTE : corrected_by
    TAX_DOCUMENT }o--|| SELLER_PROFILE_SNAPSHOT : snapshots
    SELLER_TAX_PROFILE ||--o{ SELLER_PROFILE_SNAPSHOT : versioned_as
    MENU_ITEM }o--|| ITEM_TAX_CLASS : classified_as
    BILL_ADJUSTMENT o|--o{ CREDIT_NOTE : may_support
    BILL_ADJUSTMENT o|--o{ EXCEPTION_RECORD : affected_by
    PAYMENT o|--o{ REFUND_RECORD : may_be_refunded
    EXTERNAL_MONEY_RECEIPT o|--o{ REFUND_RECORD : may_be_refunded
    EXCEPTION_RECORD o|--o{ EXTERNAL_MONEY_RECEIPT : records
    ORDER o|--o{ EXCEPTION_RECORD : affected_by
    BILL o|--o{ EXCEPTION_RECORD : affected_by
    PAYMENT o|--o{ EXCEPTION_RECORD : affected_by
    KITCHEN_TICKET o|--o{ EXCEPTION_RECORD : affected_by
    ORDER o|--o{ EXTERNAL_MONEY_RECEIPT : may_generate
    EXTERNAL_MONEY_RECEIPT o|--o| ORDER : may_fund_replacement
    ORDER ||--|{ ORDER_ITEM : contains
    ORDER ||--o{ KITCHEN_TICKET : produces_after_release
    KITCHEN_TICKET ||--|{ KITCHEN_TICKET_LINE : contains
    ORDER_ITEM ||--o{ KITCHEN_TICKET_LINE : routed_as
    GUEST_SESSION o|--o{ ORDER : places
    STAFF_USER o|--o{ ORDER : created_by
    STAFF_USER o|--o{ BILL_ADJUSTMENT : authorizes
    STAFF_USER o|--o{ TAX_DOCUMENT : issues
    STAFF_USER o|--o{ EXCEPTION_RECORD : acts_on
```

This is a conceptual map, not a physical schema. `SERVICE_CONTEXT` includes a generation value for stale-session
invalidation. `EXCEPTION_RECORD` must have explicit, typed links to the affected objects (or a normalized target model
with integrity checks); do not use an unconstrained polymorphic target. A late-payment replacement link identifies the
original order, external receipt and replacement order. A refund references exactly one money source: a normal payment
or an external-money receipt.

**Relationship/integrity rules (provisional design constraints):**

- Per-order contexts create order and bill together at submission. Session-based dine-in QR orders may remain pending
  without a bill until acceptance. An order that is no longer pending must have exactly one bill; every released order
  or order with applied payment has exactly one bill.
- A dine-in bill can contain multiple orders only if they share its table session, tenant, outlet and service context.
  One open session per context is enforced. Counter/takeaway orders have one bill per order and no table session even if
  the pickup location has a physical table/seat label.
- Every tenant-owned entity carries tenant/outlet scope as appropriate. Composite foreign keys/constraints prevent
  cross-tenant references. Every order records source (QR/POS) and acting staff actor where applicable.
- Each guest session stores its service context and generation when created, whether or not yet bound to a session.
  Ordering requires generation match and, when bound, an active matching table session.
- A seller tax profile stores effective-dated seller registration details. Accepted order/bill lines and issued tax
  documents retain immutable price/tax and seller-profile snapshots. Tax classes are attached to menu items if the
  approved item mix requires them. Tax components/lines must support the CA-approved component split and rounding
  method.
- `BILL_ADJUSTMENT` is only for genuine changes to the bill total, such as discounts, system-calculated round-off, or a
  legally appropriate goodwill reduction. A walkout/write-off is a bill closure kind with a recorded written-off amount,
  not an adjustment that reduces the supply value or taxable base. A cancelled, unserved line is excluded from `T`
  automatically before document issue; it is not a discount. After document issue, follow the CA-approved
  credit-note/correction path.
- Adjustment types have different actors: system-generated (round-off, audited but no human approver), discretionary
  (discount/goodwill, role permission plus reason/audit), and exceptional (manager-authorized correction with exception
  record). Tax treatment of goodwill and discounts must be CA-approved. Write-offs are not an adjustment type.
- A tax document is immutable after issue and has its own series/number separate from human-readable order numbers. Each
  bill may have at most one active/current tax document except for linked credit notes/corrections; the exact legal
  relationship is subject to CA review. A bill cannot be closed as voided after a tax document has been issued unless
  the approved correction/credit-note workflow is completed.
- A tax document has type, number/series, issue timestamp, seller profile snapshot, tax components, taxable values and
  item classification snapshots. Provide tenant-scoped document register and tax-summary export requirements for the
  business's own filing/reconciliation, pending CA confirmation.
- Kitchen tickets are created only on release and track handover per ticket. Guest tokens are not internal IDs and never
  grant cross-tenant access.

### 5.8 India/INR money, tax documents, privacy and correction model (CA/counsel review required)

India is the confirmed initial launch market and INR the confirmed currency. This section is a product/design
checklist—not tax or legal advice. A Chartered Accountant (CA) must validate tax and document rules before money-schema
approval; Indian privacy counsel should validate privacy duties and the currently applicable commencement/transition
dates before live tenant onboarding.

**Money and tax foundations (proposed):**

- Store amounts as integer paise with an explicit `INR` currency code. Do not use floating-point arithmetic for money.
- Support an effective-dated seller tax profile at the correct tenant/outlet/state-registration scope, including legal
  name/address and GST registration category/identifier where applicable. Which profiles v1 supports (regular
  GST-registered, composition, unregistered) is a blocking business/CA decision.
- Add an item tax class when the approved menu can mix restaurant service and packaged/exempt or other differently
  treated items. Do not assume one global outlet tax rate. Rates and treatments must be configuration data confirmed by
  a CA, not hard-coded from this draft.
- Store immutable order-line price/tax snapshots and an immutable seller-profile snapshot on issued tax documents. Model
  tax components separately (for example, the applicable central/state/interstate components as determined by the CA),
  including a documented odd-paise allocation/rounding rule.
- Classify adjustments: **system-generated** (e.g. round-off; no human approver but fully logged), **discretionary**
  (e.g. discount or legally appropriate goodwill reduction; role permission, reason and audit), and **exceptional**
  (manager-approved correction with an exception record). Calculate a payment's payable amount and round-off before
  taking that payment. Recompute round-off when an open bill changes, but never silently alter the amount relied on by
  an existing payment or issued document. Final rounding and tax-component allocation require CA approval. A walkout
  write-off is a closure kind with a written-off amount, not an adjustment reducing bill total/tax base.
- A refund record is written only after money has actually been returned. Cancelled, unserved ticket lines are excluded
  from the billable total before document issue; after issue, the relevant correction follows the CA-approved
  credit-note process. A goodwill reduction or other correction after an invoice may require a credit note rather than
  editing the original document; CA must confirm. A walkout write-off does not erase a supply or silently change the
  issued document.

**Documents and numbering (proposed; CA must confirm):**

- Evaluate the minimum required document types for supported tenant profiles, such as tax invoice, bill of supply, and
  plain receipt. Confirm B2C-only versus B2B support before scope approval.
- Keep customer-facing order numbers separate from statutory document numbers. The outlet/business-day order number may
  allow gaps and can use an adjustable business-day cutoff. Statutory document numbering, series, financial-year
  handling, character/length limits, gap rules and correction requirements must follow CA-confirmed requirements; do not
  hard-code legal numbering assumptions in this document.
- Evaluate timing: counter/pay-first document at payment; dine-in provisional bill/summary while the session is open and
  final statutory document at settlement/session close. Confirm whether this timing is compliant before adopting it.
  This timing directly affects voids: a cashier self-void window cannot silently void a payment after a statutory
  document has already been issued; post-issue correction and any credit note must follow the CA-approved path.
- The system should allow at most one current tax document per bill under the approved model. If a document has been
  issued, `ClosedVoided` is not allowed as though nothing was issued; the required credit-note/correction process must
  occur first. Preserve all original documents and correction links.
- Add a tenant-owned document register and tax-summary export for business reconciliation/filing, with format/content
  confirmed by the CA. A document register/export is not a replacement for statutory accounting advice.
- For anonymous guests, proposed delivery is a time-limited document/receipt view protected by the order-tracking
  capability, plus browser print from POS. Reprint at the venue should be available through authorized POS lookup by
  order number and date; a longer-lived public receipt link remains a separate privacy decision. Do not require customer
  phone/email solely to deliver a receipt unless the business explicitly approves that collection and its privacy cost.
  Prevent the token from leaking through logs, analytics or third-party referrers.
- Confirm which legal seller identifiers or notices need to appear on the customer document, including whether any
  food/business licence information must be displayed, for each supported tenant profile.

**India privacy readiness (proposed):**

- Keep anonymous guest ordering with optional display name as the v1 default; phone, OTP, email and SMS are not approved
  by this document.
- Treat guest-session/tracking tokens, request metadata and abuse logs as data requiring a defined purpose, access rules
  and retention period. Minimize collection, redact credentials from logs, provide clear customer privacy notices, and
  define deletion/retention workflows. Distinguish guest personal-data retention from statutory/business retention for
  tax documents, payments, refunds and audit records; do not erase legally required financial records merely because a
  guest-data deletion request is received. Prefer anonymizing optional guest fields when lawful and appropriate.
- Confirm with counsel which India data-protection obligations and commencement/transition dates apply at pilot and
  launch; determine platform/business responsibilities and appropriate terms/processing arrangements before onboarding
  real tenants.

**Decisions still open:** supported seller tax profiles; B2C vs B2B; tax-inclusive vs tax-exclusive prices; mixed item
classes; rates/components and rounding/odd-paise allocation; statutory document type/timing/numbering; credit-note and
refund tax treatment; goodwill reductions; service charge/tips; required licence/legal fields; guest document access
period; retention periods; and the CA/counsel approval process. No tax rate or legal conclusion is approved here.

## 6. Concurrency and failure invariants

These are testable design requirements, not source code. Each must become an acceptance test in the test strategy.
Similar races are consolidated to avoid duplicate/conflicting instructions.

| Race/failure                                                   | Required outcome                                                                                                                                                                                                                          | Status                                                                               |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Accept/reject/cancel vs expiry                                 | Conditional transition checks expected state and database clock before deadline; exactly one outcome wins                                                                                                                                 | Required invariant                                                                   |
| Hold vs cancel/reject/expiry                                   | One active audited hold; normal cancellation/rejection blocked during hold; hold starts only before expiry; capped extension; no extra order state                                                                                        | Direction selected; detailed cap/partial-payment handling provisional                |
| Partial payment while hold expires                             | Set `needs_manager_resolution`, suspend auto-expiry, keep `AwaitingPayment`, show in manager inbox and warn/block business-day close until resolved                                                                                       | Proposed, pending approval                                                           |
| Availability at acceptance/payment start                       | Staff-gated order checks at staff acceptance; pay-first checks before payment hold/POS pre-payment. Passed pre-payment check is binding through release; no second gate at release                                                        | Required model rule; fulfillment cancellation path remains operationally provisional |
| External money received but normal record/order creation fails | Cashier/staff records unresolved receipt with evidence; manager resolves exactly once by refund or exact-snapshot replacement; no duplicate payment/order                                                                                 | Direction selected; cashier permission/evidence still provisional                    |
| Payment and expiry / external outcome unknown                  | Do not reinstate terminal order; distinguish no money received from money received/unresolved; use exception only for latter                                                                                                              | Required invariant                                                                   |
| Duplicate payment/refund                                       | Idempotency key and bill/source lock; refunds cannot exceed eligible money/credit; exactly one source-linked refund                                                                                                                       | Required invariant                                                                   |
| Duplicate external card/UPI reference                          | Store reference and merchant-side verifier; reject duplicate in approved namespace                                                                                                                                                        | Reference rules open                                                                 |
| Payment vs bill adjustment/round-off                           | Lock bill, compute payable `T` before payment, apply adjustment and recompute atomically; never silently change amount already relied on by payment/document                                                                              | Required invariant; exact tax rules CA-dependent                                     |
| Void after order release or document issue                     | Do not un-release or reverse kitchen work; flag `paid_then_voided_after_release`; after document issue require manager-controlled correction/credit-note path as CA requires                                                              | Required safeguard; permissions/CA procedure open                                    |
| Exception resolved twice                                       | Exactly-once resolution guard; external receipt cannot fund both refund and replacement or more than one replacement                                                                                                                      | Required invariant                                                                   |
| First concurrent table acceptances                             | Exactly one open session per context; the second acceptance uses the winning session only if generation/policy is compatible                                                                                                              | Required invariant                                                                   |
| Session close vs accept                                        | Atomic close checks pending orders by context + generation (not only via bill); validate and close under a consistent lock order                                                                                                          | Required invariant                                                                   |
| Session close / tax-document issue / generation change         | One transaction validates close conditions, issues required document if approved timing says so, closes bill/session and increments generation; if any database step fails, none commits                                                  | Proposed; timing CA-dependent                                                        |
| Business-day cutoff vs open session                            | Increment context generation at cutoff only when no session is open; defer increment for open sessions until closure                                                                                                                      | Required rule                                                                        |
| Reset context vs open session/pending orders                   | Reset only when no session is open, or as part of audited force-close; resolve/reject pending orders before incrementing generation                                                                                                       | Required rule                                                                        |
| Invoice/document number concurrency                            | If CA requires no gaps, allocate with a locked transactional per-series counter and uniqueness constraint; never reuse issued number                                                                                                      | CA-dependent                                                                         |
| Order number concurrency                                       | Unique human-readable number per outlet/business day; gaps allowed, duplicates not                                                                                                                                                        | Format/cutoff open                                                                   |
| Ticket cancellation vs handover                                | Conditional ticket transitions; `Ready → Cancelled` before handover with reason; cancellation remains visible to KDS until acknowledged                                                                                                   | Required invariant                                                                   |
| Partial handover/order cancellation                            | Whole-order cancel only before any ticket is handed over; after handover, cancel only remaining unhanded tickets; unserved cancelled lines excluded from `T` before document issue and corrected by approved credit-note path after issue | Proposed business rule; user confirmation pending                                    |
| Payment status                                                 | Always derive from `T` and `N`; never implement as a mutable state machine or transition list                                                                                                                                             | Required invariant                                                                   |
| Adjustment permissions                                         | System round-off is automated/audited; discretionary discount/goodwill uses role/reason; exceptional adjustment uses manager framework; write-off remains closure kind                                                                    | Model rule; permission matrix pending                                                |
| Receipt access and record retention                            | Public tracking token lifetime is separate from statutory financial-record retention; reprint is permissioned; no token in logs/referrers                                                                                                 | Proposed; access period and legal retention open                                     |
| Event cursor                                                   | If cursor feed is used, assign a per-outlet cursor in the same transaction as the changed data so commit order cannot skip older events                                                                                                   | Technical proposal; ADR/load test pending                                            |

**Transaction/lock-order proposal:** document and test one canonical lock order (candidate: context/session → bill →
order → payment/receipt). A hold-start flow may need to identify an order before locking; it must re-read/lock in
canonical order and then revalidate state. Session close, payment, adjustment, refund and order transitions must follow
the agreed lock rules to avoid deadlocks. External money movement cannot be rolled back by a database transaction;
reconciliation records and idempotency are therefore required.

## 7. Canonical decision register

**This is the only authoritative current decision table in this document.** The changelog in §9 records history only; it
does not create additional active decisions. Duplicate legacy IDs listed as retired aliases below must not be
reintroduced as separate current entries.

### 7.1 Confirmed earlier

| Canonical ID   | Decision                                                                                                                                 | Status                            |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| DEC-001        | New standalone product; no migration/reuse of previous application implementation, code, schema or deployment                            | Confirmed                         |
| DEC-002        | Hotel management and hotel folio functionality excluded                                                                                  | Confirmed                         |
| DEC-003        | Restaurant first; both dine-in table service and counter/takeaway required in v1; cinema later; food-court scope open                    | Confirmed                         |
| DEC-004        | QR and POS share one authoritative order engine; KDS receives released work only                                                         | Confirmed                         |
| DEC-005        | PostgreSQL is preferred; provider/region remain open                                                                                     | Confirmed preference              |
| DEC-006        | Online payments remain disabled until a provider is selected, integrated, verified and tested                                            | Confirmed                         |
| DEC-007        | One shared ASSO customer app in future, with permanent lightweight web-ordering fallback; outlet admin/POS/KDS/platform admin remain web | Confirmed                         |
| DEC-008        | Manual onboarding and self-service registration both required in v1; lifecycle/activation still open                                     | Confirmed                         |
| DEC-028-MARKET | Initial launch market is India and currency INR                                                                                          | Confirmed; tax/legal details open |

### 7.2 User-selected directions for design review

| Canonical ID | User-selected direction                                                                                                                      | Remaining details not yet approved                                              |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| DEC-009      | Separate release gate from settlement timing; automatic release excluded from v1                                                             | Exact valid context matrix and role policy must be approved                     |
| DEC-011      | Table session opens on first accepted QR dine-in order or first staff-created POS dine-in order                                              | Atomic create/get and edge cases to validate                                    |
| DEC-012      | Bind guest sessions to the relevant table session; closing prevents further ordering through old session                                     | Token lifetime, context generation/reset details remain provisional             |
| DEC-013      | Multiple orders share one dine-in session bill                                                                                               | Final session/bill closure invariants to approve                                |
| DEC-014      | One bill per counter/takeaway order                                                                                                          | Context semantics, including remote takeaway, open                              |
| DEC-015      | Multiple payment records per bill; split tender allowed                                                                                      | Bill splitting by guest/item excluded in v1; exact payment reference rules open |
| DEC-016      | 10-minute staff-acceptance and 15-minute pay-first deadlines are candidate values; expiry is terminal                                        | Candidate times need pilot validation; active-hold/partial-pay rule open        |
| DEC-017      | v1 records cash, external card-terminal outcome and manually recorded UPI                                                                    | Verification evidence/reference policy open; not an online gateway              |
| DEC-018      | Record cash tendered, amount applied and change returned                                                                                     | Cashier workflow/test cases open                                                |
| DEC-019      | No splitting a bill by guest or item in v1                                                                                                   | Stable item identity preserved for possible future extension                    |
| DEC-021      | Expired orders are terminal; customer reorders rather than reinstating expired order                                                         | External money is handled through an exception/replacement/refund workflow      |
| DEC-022      | Exceptional financial actions use manager permission, reason/note, re-authentication, audit and daily report; no amount thresholds initially | Exact actions, manager definition and report audience pending                   |
| DEC-033      | Payment hold plus manager-only late-payment exception                                                                                        | Hold limits, evidence and resolution details open                               |
| DEC-037      | Manual refund records and controlled payment voids in v1                                                                                     | Void window, authorizations and tax corrections remain open                     |

### 7.3 Provisional recommendations and open choices

| Canonical ID | Topic and current proposed default                                                                                                                                                                                                                                                                                                                                                                 | Status / dependency                                                                                                                                                                                                                                                                   |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DEC-010      | Outlet default plus override by service-context type; no per-table policy in v1                                                                                                                                                                                                                                                                                                                    | Provisional; validate context matrix                                                                                                                                                                                                                                                  |
| DEC-023      | Guest session idle 2h/absolute 6h; tracking token 24h after terminal state                                                                                                                                                                                                                                                                                                                         | Provisional candidates; approve after threat/privacy review                                                                                                                                                                                                                           |
| DEC-024      | Stable ASSO-owned HTTPS QR domain and opaque, revocable token; `/q/<token>` path candidate                                                                                                                                                                                                                                                                                                         | Production domain and token details open before printing labels. Reprint choice is unresolved: rotate/revoke (may invalidate only the replaced context sticker) vs recover same token under strong protected storage; bulk reprints must not invalidate still-used stickers silently. |
| DEC-025      | TypeScript; Next.js web; Fastify API; PostgreSQL; Supabase preferred candidate; Drizzle/SQL candidate                                                                                                                                                                                                                                                                                              | Provisional ADRs and proof-of-concept needed                                                                                                                                                                                                                                          |
| DEC-026      | Start with API-authorized polling and authoritative-state refetch; use cursor feed only if needed                                                                                                                                                                                                                                                                                                  | Provisional; cursor cannot skip events if selected                                                                                                                                                                                                                                    |
| DEC-027      | Multi-business staff memberships; business-level menu with outlet availability/optional overrides; platform operators separated with MFA and audited actions                                                                                                                                                                                                                                       | Provisional; tenant ADR/schema blocker                                                                                                                                                                                                                                                |
| DEC-028-TAX  | Tax profiles, item classes, price inclusivity, tax components/rounding, document types/timing/numbering, B2B/B2C and corrections                                                                                                                                                                                                                                                                   | Open/blocking; CA sign-off required; do not hard-code rates                                                                                                                                                                                                                           |
| DEC-029      | Self-service signup creates sandbox/pending tenant; manual approval before public live ordering                                                                                                                                                                                                                                                                                                    | Provisional; lifecycle, approver, subscription, terms, verification/email need decision                                                                                                                                                                                               |
| DEC-030      | Labelled reference workload and test envelopes until a pilot provides real data                                                                                                                                                                                                                                                                                                                    | Open; budget, operating hours, acceptable downtime, RPO/RTO and target workload needed                                                                                                                                                                                                |
| DEC-031      | Anonymous guest ordering, optional pickup name, no phone/OTP/SMS by default                                                                                                                                                                                                                                                                                                                        | Open; privacy notice, retention, readiness communication and legal roles need decision                                                                                                                                                                                                |
| DEC-032      | Online-only POS; manual sold-out toggle; no printer integration/inventory/shift reconciliation module initially; tickets modeled per station. A daily payment-by-method and staff summary is required for manual reconciliation.                                                                                                                                                                   | Provisional; pilot hardware/station and acceptance of the daily summary need confirmation.                                                                                                                                                                                            |
| DEC-034      | Human-readable order number unique per outlet/business day; outlet timezone and configurable cutoff (04:00 candidate); gaps acceptable                                                                                                                                                                                                                                                             | Open format/cutoff; statutory invoice numbering is separate. Merged legacy alias DEC-057 retired.                                                                                                                                                                                     |
| DEC-035      | Bill closure is an explicit outcome of terminal-order settlement or atomic session close, not an independent status toggle                                                                                                                                                                                                                                                                         | Proposed consistency rule. Merged DEC-065 retired.                                                                                                                                                                                                                                    |
| DEC-036      | Reject only while pending with reason; cancellation after release uses ticket-aware rules and financial correction where needed                                                                                                                                                                                                                                                                    | Provisional; partial handover/cancellation policy needs approval                                                                                                                                                                                                                      |
| DEC-038      | One payment hold while an order is valid; three minutes and manager-required second hold are candidates                                                                                                                                                                                                                                                                                            | Open, including eligibility, initiator and cap                                                                                                                                                                                                                                        |
| DEC-039      | POS cart is a draft; staff-gate POS creation counts as acceptance; pay-first uses pre-payment availability validation and one coordinated/idempotent payment-and-create/release workflow                                                                                                                                                                                                           | Provisional. Legacy DEC-020 and DEC-055 are retired aliases; recovery for money taken but DB failed remains required.                                                                                                                                                                 |
| DEC-040      | Whole-order rejection with item-specific reason and reorder suggestion when an item is unavailable                                                                                                                                                                                                                                                                                                 | Provisional; partial removal before release open. Merged DEC-056 retired.                                                                                                                                                                                                             |
| DEC-041      | Session snapshot governs settlement timing; order snapshot governs release gate/deadline; incompatible pending order gets `policy_changed`                                                                                                                                                                                                                                                         | Provisional; approve before schema                                                                                                                                                                                                                                                    |
| DEC-042      | Payment status is derived by the single §5.5 formula from precisely defined `T` and `N`; bill closure is separate and payment labels are never stored or transitioned                                                                                                                                                                                                                              | Canonical merged entry; DEC-047 is a retired alias.                                                                                                                                                                                                                                   |
| DEC-043      | Handover is per ticket; fulfillment completion is derived from non-cancelled tickets                                                                                                                                                                                                                                                                                                               | Model corrected; pilot ticket/UI scope open                                                                                                                                                                                                                                           |
| DEC-044      | `uses_table_session` is explicit policy; do not infer only from context label                                                                                                                                                                                                                                                                                                                      | Provisional; remote takeaway and café/counter service contexts open                                                                                                                                                                                                                   |
| DEC-045      | Context generation invalidates stale guest sessions; cutoff increment deferred while a session is open; reset resolves pending orders first                                                                                                                                                                                                                                                        | Provisional schema decision. Merged DEC-051 and DEC-066 retired.                                                                                                                                                                                                                      |
| DEC-046      | Pending session-based dine-in QR order may lack bill until acceptance; per-order contexts create bill on submission; every non-pending order has exactly one bill                                                                                                                                                                                                                                  | Provisional; validate schema invariants                                                                                                                                                                                                                                               |
| DEC-048      | Hold is a `hold_until` condition on `AwaitingPayment`, not a lifecycle state; blocks normal cancellation/rejection                                                                                                                                                                                                                                                                                 | Direction proposed; details pending                                                                                                                                                                                                                                                   |
| DEC-049      | Cashier/staff logs unresolved external-money receipt; manager resolves once by refund or exact-snapshot replacement                                                                                                                                                                                                                                                                                | Provisional. Merged DEC-064 retired; role/evidence rules open.                                                                                                                                                                                                                        |
| DEC-050      | Availability check at staff acceptance, hold start or POS pre-payment is binding through release; do not re-block release with a second availability check; later non-fulfillment uses the cancellation/refund/document-correction path                                                                                                                                                            | v0.7 consistency rule; detailed operational recovery remains provisional                                                                                                                                                                                                              |
| DEC-052      | If a cursor feed is used, per-outlet cursor assignment serializes in same transaction as the change                                                                                                                                                                                                                                                                                                | Technical proposal; load-test before choosing cursor feed                                                                                                                                                                                                                             |
| DEC-053      | Pause-ordering switch; pending-order cap (3 candidate); staff acceptance inbox with sound/context summary; batch accept and KDS cancellation acknowledgement considered                                                                                                                                                                                                                            | Provisional. Merged DEC-068 retired; approve v1 scope                                                                                                                                                                                                                                 |
| DEC-054      | Mandatory card/UPI reference, merchant-side verification actor, duplicate-reference guard (candidate scope outlet+method+reference)                                                                                                                                                                                                                                                                | Open. Merged DEC-062 retired; approve after cashier workflow review                                                                                                                                                                                                                   |
| DEC-058      | Daily exception report shows action, reason, amount, actor and counts/amounts per staff; reader audience not final                                                                                                                                                                                                                                                                                 | Provisional; owner vs managers to decide                                                                                                                                                                                                                                              |
| DEC-059      | `BILL_ADJUSTMENT` only for genuine total-changing adjustments: system round-off, discretionary discount/goodwill where lawful, and authorized correction. A write-off is a closure kind, not an adjustment; cancelled unserved lines are excluded from `T` before document issue. Round-off is calculated before payment and cannot silently change amounts already relied on by payment/document. | Model rule proposed; adjustment permissions, cancelled-line approval and tax treatment remain pending.                                                                                                                                                                                |
| DEC-060      | `TAX_DOCUMENT` and `CREDIT_NOTE`/correction concepts; immutable issued documents; tax register/export considered                                                                                                                                                                                                                                                                                   | Open/blocking; CA must confirm legal requirements. Merged DEC-067 retired.                                                                                                                                                                                                            |
| DEC-061      | Seller tax profile and item tax class, tax components and immutable seller/line snapshots                                                                                                                                                                                                                                                                                                          | Open/blocking; supported profiles/item mix/rules require CA validation                                                                                                                                                                                                                |
| DEC-063      | A valid partial payment during an active hold must not be silently expired; proposed behavior is `needs_manager_resolution`, which suspends expiry while order remains `AwaitingPayment`; manager may extend once, collect balance, or cancel/refund.                                                                                                                                              | Open; approve manager flag, inbox, business-day-close warning and resolution outcomes before pay-first acceptance tests.                                                                                                                                                              |
| DEC-070      | Anonymous customer document delivery through a time-limited order-tracking view; browser/POS reprint by authorized lookup using order number and date                                                                                                                                                                                                                                              | Proposed; customer-view lifetime, venue reprint workflow, token safeguards and CA requirements open.                                                                                                                                                                                  |
| DEC-071      | Whole-order cancellation only before any ticket handover. Cancelled unserved ticket lines are excluded from `T` automatically before document issue; handed-over lines remain billable; after document issue use CA-approved credit-note/correction path.                                                                                                                                          | Provisional; user approval needed for cancelled-line rule and exact partial-fulfillment/customer messaging; CA approves post-document correction.                                                                                                                                     |
| DEC-072      | India privacy-by-design: data minimization, defined retention, credential redaction, notices and counsel review of applicable obligations                                                                                                                                                                                                                                                          | Required readiness work; legal responsibilities and retention periods open                                                                                                                                                                                                            |
| DEC-073      | Business-record retention (tax documents, payments, refunds, audit) is separate from guest-data retention; guest fields may be anonymized only when lawful, not used to delete required financial records                                                                                                                                                                                          | Open; CA/counsel to specify retention periods and deletion/anonymization process                                                                                                                                                                                                      |

### 7.4 Canonical blockers

| Blocker | Open matter                                                                                                                           | What it blocks                                                   |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| B-01    | CA-confirmed tax profiles, inclusivity, item classes, component split/rounding, document type/timing/numbering, B2B/B2C, credit notes | PRD approval for money/document requirements and schema sign-off |
| B-02    | Tenant membership, operator access, menu ownership, cross-tenant controls                                                             | Tenancy ADR/schema                                               |
| B-03    | Self-service activation lifecycle, approver, signup verification, terms/privacy, email and subscription relationship                  | PRD approval and live onboarding                                 |
| B-04    | Reference workload, operating hours, availability, RPO/RTO, budget and pilot plan                                                     | Approved NFRs/deployment ADR                                     |
| B-05    | Kitchen hardware/stations, ticket granularity, cash reconciliation, operational controls                                              | Final v1 operational scope/schema                                |
| B-06    | Customer data, receipt/ready communication, data retention and legal responsibilities                                                 | PRD approval/live-tenant onboarding                              |
| B-07    | Payment hold/partial payment, external-money receipt, references, exception scopes, void/refund/write-off permissions                 | Safe pay-first production and financial controls                 |
| B-08    | Context semantics, pending session order, guest generation, remote takeaway, cancellation/expiry policy                               | Session/QR schema and PRD                                        |
| B-09    | Order numbering/timezone/cutoff and tax-document numbering                                                                            | Cashier UX/reporting; invoice design waits for CA                |
| B-10    | Production domain/token granularity/rotation and QR physical contexts                                                                 | Production QR labels                                             |
| B-11    | Partial handover/partial cancellation/adjustment and ticket completion rules                                                          | Order/kitchen state-machine acceptance tests                     |

### 7.5 Retired aliases (not active decisions)

To prevent AI agents from treating duplicate stale rows as competing requirements, these IDs are retired aliases. They
must not be reintroduced as active decisions:

- DEC-020 and DEC-055 → canonical DEC-039 (POS draft/payment-and-create workflow).
- DEC-047 → canonical DEC-042 (derived payment-status formula).
- DEC-051 and DEC-066 → canonical DEC-045 (context generation).
- DEC-068 → canonical DEC-053 (operational controls).
- DEC-062 → canonical DEC-054 (payment references/verification).
- DEC-056 → canonical DEC-040 (availability and whole-order rejection on unavailable items).
- DEC-064 → canonical DEC-049 (external-money receipt workflow).
- DEC-065 → canonical DEC-035 (bill closure trigger).
- DEC-067 → canonical DEC-060 (tax documents/credit notes).
- DEC-057 → canonical DEC-034 (human-readable order number, distinct from statutory invoice number).

## 8. Consequences of D1–D3

### D1 — Payment hold plus manager-only late-payment exception

- The order remains `AwaitingPayment`; an audited hold deadline/lock temporarily extends its effective deadline while a
  cashier verifies external payment.
- A normal hold cannot start after expiry. An expired order stays terminal and is never reinstated.
- If external money was received but could not be recorded normally, a cashier/staff user may log an unresolved external
  receipt (proposed permission); a manager resolves it once through a refund or an exact-snapshot replacement order,
  subject to item availability.
- Proposed partial-payment behavior: set `needs_manager_resolution`, suspend expiry while leaving the order
  `AwaitingPayment`, show it in the manager inbox, and warn/block business-day close until resolved. Manager may extend
  once, collect the remainder, or cancel and record a refund. This is still pending user approval and must not be
  treated as a confirmed business choice.
- A late-payment exception is created only when money was received or external outcome is unresolved. Expiry by itself
  does not create a money exception.

### D2 — Shared manager exception framework

- Proposed actions using the framework: unpaid handover override, table-bill write-off, late-payment resolution, and
  refund approval. The specific action matrix remains provisional until approved.
- Require manager permission, reason code and note, re-authentication for sensitive actions, an audit trail, and daily
  reporting. No monetary thresholds initially.
- A walkout/write-off is a **bill closure kind with a written-off amount**, not a `BILL_ADJUSTMENT` that reduces tax
  base. Tax/accounting treatment requires CA confirmation.
- Report readership (owner vs owner and managers), staff-level counts/amounts and same-day resolution target remain
  open.

### D3 — Manual refund records and controlled voids

- Refund records document money already returned; the system does not execute external cash/card/UPI returns in v1. The
  refund links to exactly one normal payment or external-money receipt.
- Void corrects an erroneous recorded payment entry; it is not a refund. A void after release never un-releases the
  order and must flag `paid_then_voided_after_release` for manager resolution.
- Refunds require manager approval in the current proposal. A cashier voiding their own entry with reason in a short
  window (5–10 minutes candidate) is a proposal; beyond the window/after document issue, manager approval or formal
  correction may be required.
- Cumulative refund must not exceed net money actually received or the authorized credit. Post-tax-document corrections
  must use the CA-approved correction/credit-note process.

## 9. Change log (history only; not a second decision register)

- **v0.7:** Applies Claude's v0.6 consistency check: one precise derived-payment formula; cancelled unserved lines
  excluded from the billable total before document issue; availability wording reconciled with the pre-payment binding
  point; partial-payment hold flag and manager resolution proposal; round-off timing before payment; void-after-document
  correction rule; merged duplicate POS/payment-status IDs; daily payment-by-method/staff summary added; pack aligned on
  cashier void/document, QR reprint, receipt access and record retention choices.
- **v0.6:** Corrected the derived payment-status model; corrected availability timing for pay-first; separated write-off
  from bill adjustments; added per-ticket cancellation/no-show and partial-handover behavior; separated adjustment
  permission classes; added anonymous document-delivery proposal, India privacy-readiness requirement, tax
  components/seller-profile/item-tax concepts, document-register/export requirement; tightened atomic table close/reset
  and manager force-close semantics; consolidated stale decision IDs into retired aliases.
- **v0.5 and earlier:** Historical design-review changes are recorded here for context only; they are not active
  decisions. See prior version files for details if needed.

The current status of every active decision is only in §7. Historical descriptions do not override current status.

## 10. Recommended next review sequence

1. Have Claude perform one final consistency check of v0.7 and the updated consolidated decision pack. Focus on material
   contradictions, not new speculative features.
2. Resolve the remaining user choices in the pack; CA/counsel items may remain blocked with a named owner and date if
   the PRD explicitly limits launch scope accordingly.
3. Ask the CA to confirm document timing/numbering, tax profiles, mixed item classes, components/rounding, write-off
   treatment, cancelled lines after document issue, and post-issue void/refund/credit-note requirements.
4. Ask privacy counsel to confirm platform/business roles, notices, retention and applicable obligations before live
   tenant onboarding.
5. After decisions are recorded in §7, revise the PRD and map approved requirements to acceptance tests.

### Before schema design

- Approve service-context/session/bill relationships and context generation.
- Approve payment/void/refund/adjustment/write-off/credit-note semantics and the partial-payment manager-resolution
  behavior.
- Approve tenant membership, operator access, menu ownership, composite constraints, and cross-tenant/customer-session
  boundaries.
- Obtain CA guidance on tax profiles, item classes, price mode, tax-component/rounding rules, document
  types/timing/numbering and correction behavior.

### Before the first live pay-first counter workflow

- Test payment holds and expiry under concurrency, including partial payment and external-money/database failure.
- Test idempotency and duplicate references; use merchant-side card/UPI evidence rather than customer screenshots alone.
- Approve cashier receipt permissions, manager resolution, void/refund/write-off permissions and daily reporting.
- Train staff on the late-payment exception and exact-snapshot replacement/refund process.

### Before issuing production tax documents or printing QR labels

- Obtain CA confirmation of document type, timing, series/numbering, tax components/rounding, write-off treatment and
  corrections. Test concurrent issue and immutable history.
- Decide production domain, QR token lifecycle/reprint strategy, permission rules and real context list before labels
  are generated.

## 11. Remaining decisions and review control

The consolidated decision pack is the single companion checklist. After the owner answers it, update this canonical
register once. Do not create parallel active lists or copy old wording forward.

Highest-impact open items:

1. India tax/document model and CA sign-off: seller profiles, price inclusivity, menu item classes, B2C/B2B scope,
   document timing/numbering, write-off and cancellation treatment, round-off, post-issue correction, and guest-document
   delivery/reprint.
2. Payment holds: behavior for partial payment, hold duration/cap, who can initiate/extend, cashier receipt permissions
   and manager resolution outcomes.
3. Financial control matrix: cashier self-void window, manager authorization for refund/write-off/unpaid
   handover/late-payment resolution, duplicate reference requirements, report audience and same-day target.
4. Self-service activation and tenancy: approver, registration volume, subscription relationship, multi-business staff,
   platform support access and menu ownership.
5. Workload and operations: expected venues, monthly budget, acceptable downtime, RPO/RTO, devices/stations, daily
   payment summary, pause-ordering and pending-order controls.
6. Customer data/context: optional pickup name, retention, receipt access period/reprint, remote takeaway, context
   generation/reset, and QR token reprint strategy.

If an item is legally dependent, it may remain blocked with a named owner and target date. It must not be silently
treated as decided. The remaining business blockers are now finite and should be closed through the pack rather than
another open-ended architecture debate.

## 12. Explicit scope guard

This version does **not** revise the PRD, approve a physical database schema, choose the production hosting plan, select
a customer identity provider/mobile framework/payment gateway, or begin implementation. India and INR are confirmed.
Tax/document rules require CA validation; data-protection responsibilities require counsel review. D1–D3 and earlier
service/billing directions remain user-selected directions for design review. The v0.7 corrections are proposed model
rules pending the final consistency pass; all remaining business choices stay explicitly provisional.
