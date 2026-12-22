# ASSO QR Order — Consolidated Decision Pack v0.2

**Purpose:** Close the remaining high-impact product and operational questions in one pass. This pack supplements the
canonical decision register in `ASSO_QR_Order_Decision_Register_and_State_Diagrams_v0.7.md`; it does not replace it.
Choices marked **RECOMMENDED** remain proposals until you approve them.

## How to answer quickly

For each numbered item, reply `Accept` or give the option letter/change. You can leave items marked **CA/counsel**
pending and continue with independent product decisions. Do not treat an unanswered item as approved.

**v0.2 update:** This pack now reflects Claude’s v0.6 consistency check. The partial-payment manager-flag behavior,
cancellation-line treatment, tax-document/void timing, receipt reprint, financial-record retention and QR reprint
strategy are explicitly surfaced as provisional decisions. The canonical v0.7 register is authoritative for the current
model; older packs/register versions are historical only.

## Already confirmed — do not reopen unless you choose to

- Fresh, standalone ASSO QR Order; no previous code/schema/deployment migration; hotel management/folio excluded.
- India and INR launch market/currency.
- Restaurant first; dine-in table and counter/takeaway both required in v1; cinema later; food court scope not yet
  selected.
- Shared QR/POS order engine, KDS shows released orders only.
- Shared ASSO mobile app in the future with permanent lightweight web fallback; outlet admin, POS, KDS and platform
  admin remain web.
- PostgreSQL preferred; TypeScript/Next.js/Fastify is the leading stack direction, pending ADR validation; no Go, Redis
  or microservices in v1 without a demonstrated need.
- Online payment gateway disabled in v1. Staff records cash, external card-terminal outcome and manual UPI; multiple
  payments per bill allowed; bill splitting by guest/item excluded.
- Release gate and settlement timing are separate; no auto-release. Dine-in session bill may collect multiple orders;
  counter/takeaway gets one bill per order.
- D1–D3 directions: capped payment hold plus manager-only late-payment exception; shared manager exception framework;
  manual refunds and controlled voids in v1.

---

## A. Money, tax and customer documents — business decision plus CA sign-off

### A1. Supported seller profiles

**RECOMMENDED:** Design seller tax profile with effective dates and legal details; v1 should support only profiles
confirmed with the CA and pilot seller. Do not claim every profile works until acceptance tests/document templates
exist.

Choose launch scope:

- [ ] A: Regular GST-registered + unregistered sellers only.
- [ ] B: Regular GST-registered + composition + unregistered sellers.
- [ ] C: Another restricted profile set (specify).

**Owner answer:** ______ **CA sign-off needed:** Yes.

### A2. Price inclusivity and mixed item types

**RECOMMENDED:** One explicit price mode per seller/outlet (inclusive or exclusive) if the CA confirms this fits its
registration/business rules; use item tax class if the menu can include mixed goods/services/exempt items. Store money
in integer paise.

- [ ] A: Tax-inclusive menu prices.
- [ ] B: Tax-exclusive menu prices.
- [ ] C: Configurable by tenant/outlet based on CA-confirmed seller profile.

Menu types planned:

- [ ] Restaurant-prepared food/drink only.
- [ ] Packaged goods also.
- [ ] Exempt/other classes (describe): ______.

**Owner answer:** ______ **CA sign-off needed:** Yes.

### A3. Document types, B2B/B2C and timing

**RECOMMENDED:** Do not promise B2B invoicing until its fields and verification flow are scoped. Consider B2C only for
the first release if that matches the pilot. Preserve a provisional dine-in summary during the open session and issue
the final document at the legally correct trigger, confirmed by CA. Counter pay-first follows its CA-confirmed document
trigger. Document timing must be decided together with cashier void rules: once a statutory document is issued, a void
cannot silently invalidate it; the CA-approved correction/credit-note process and manager authorization apply.

- [ ] A: B2C only for v1.
- [ ] B: B2C and B2B tax documents required in v1.
- [ ] C: Other (specify).

- [ ] CA confirms final document at dine-in session settlement and at counter payment.
- [ ] CA recommends different timing (specify): ______.

- [ ] Anonymous customer gets a time-limited tax-document/receipt view using its order-tracking capability; POS can
      print from browser. Venue reprint by authorized order-number/date lookup is the provisional fallback.
- [ ] Alternative delivery requirement (specify): ______.
- Receipt-view lifetime and token access exposure: ______. Is a longer-lived public link justified? ______.

**CA requirements:** document types, statutory fields, numbering/series, financial-year rules, correction/credit-note,
tax-component split and rounding: ______.

### A4. Adjustments, write-offs, refunds and invoice correction

**RECOMMENDED:** System round-off is a system-generated adjustment; discounts/goodwill have discretionary permissions
and reasons; exceptional changes use manager audit. A walkout write-off is a bill closure kind with a written-off
amount, not a discount reducing the taxable bill; the document is proposed to preserve the full supplied value, pending
CA confirmation. A cancelled, unserved ticket line is excluded from the billable total automatically before document
issue; it is not a discount. After document issue, the issued document remains immutable and the CA-approved
credit-note/correction process must be recorded before changing the effective total. Manual refund records are created
only once money has actually been returned. A post-issue correction follows CA-required rules. Round-off must be
calculated before a payment amount is presented and must not silently change an amount already relied on by a recorded
payment/document.

- [ ] Accept this separation.
- [ ] Change: ______.

**CA confirmation/notes (including walkout write-off, cancelled unserved lines, round-off timing, and void/refund after
document issue):** ______.

---

## B. Payment handling and financial controls

### B1. Partial payment while a hold is active — DEC-063

**RECOMMENDED (not approved):** When a valid partial payment is recorded during an active hold, set a
`needs_manager_resolution` flag, keep the order `AwaitingPayment`, and suspend automatic expiry. Show it in the manager
inbox. The manager may extend the hold once, record the remaining payment, or cancel and record a refund of the received
amount. Unresolved flagged orders appear in the exception/daily-close view and warn/block business-day close. Candidate
total hold cap: 10 minutes, subject to pilot; one initial hold about 3 minutes is only a candidate.

- [ ] A: Accept `needs_manager_resolution`, suspend expiry and use the manager inbox/outcomes described above.
- [ ] B: Prefer automatic hold extension on each valid partial payment up to a 10-minute total cap.
- [ ] C: Any recorded partial payment routes to manager without automatic extension.
- [ ] D: Other: ______.

The chosen behavior must also cover the case where the hold reaches its cap; money already recorded cannot be silently
ignored.

### B2. Cashier logs external money; manager resolves

**RECOMMENDED (provisional permission):** Cashier/staff can create an unresolved external-money receipt with amount,
method, time, order/POS attempt, external reference/evidence and reporter. Only a manager resolves it once through
refund or an exact-snapshot replacement order. Refund/replacement must not duplicate payment or reprice the original
order. Unresolved receipts appear in a daily report and warn the owner/manager at business-day close.

- [ ] Accept.
- [ ] Change cashier permissions/evidence: ______.

### B3. Exception framework and daily report

**RECOMMENDED:** Apply manager permission, reason code/note, re-authentication, audit, daily report to unpaid handover
override, table-bill write-off, late-payment resolution and refund approval. No amount thresholds initially. Report
includes action, amount, reason, actor, and per-staff counts/amounts.

Who can view? Include action/reason/amount/actor and counts/amounts per staff member.

- [ ] Owner and managers.
- [ ] Owner only.
- [ ] Other: ______.

Same-day resolution target for external-money exceptions?

- [ ] Yes, operational target (not guarantee).
- [ ] No, set target after pilot.

### B4. Payment references and verification — DEC-054

**RECOMMENDED:** Require a transaction/reference identifier for external card-terminal and manually recorded UPI;
capture `verified_by`; block duplicate references in an explicitly chosen namespace (candidate: outlet + method +
normalized reference). Verification must rely on merchant-side confirmation (merchant app, terminal slip or soundbox),
not customer screenshots alone.

- [ ] Accept.
- [ ] Change required evidence/uniqueness scope: ______.

### B5. Cashier void and refunds — DEC-037

**RECOMMENDED (pending CA):** Cashier may void their own mistaken entry with a reason within a short window (10 minutes
is a candidate) only if no statutory tax document has been issued. After document issue, a void requires
manager-controlled correction and the CA-approved document/credit-note process; the system must not silently invalidate
an issued document. Refunds always require manager approval in v1.

- [ ] Accept subject to CA confirmation.
- [ ] Change void window/permissions: ______.
- CA: may a tax document be issued at counter payment while still allowing a cashier correction window? If yes, what
  formal correction is required? ______.

### B6. External money received after expiry/rejection/cancel

**RECOMMENDED:** Never reinstate the old order. If money was actually received or outcome is unresolved, create an
exception receipt. Manager chooses refund or exact-snapshot replacement; replacement uses original quantities/prices/tax
snapshot and is allowed only if all items can be supplied; otherwise refund. Apply the exception amount exactly once.

- [ ] Accept.
- [ ] Change: ______.

---

## C. Order, table session and kitchen operations

### C1. Availability changes before release — DEC-050

**RECOMMENDED:** Recheck availability when staff accepts an acceptance-gated QR order, and before starting the payment
hold/POS pre-payment. A successful pre-payment check is binding through release; if fulfillment becomes impossible after
money is taken, use cancellation/refund handling rather than blocking release at a second check.

- [ ] Accept whole-order rejection with item-specific reason and suggested reorder without unavailable item.
- [ ] Allow staff to remove unavailable item before release, with customer notice and updated quote (more scope).

### C2. Partial handover/cancellation — DEC-071

**RECOMMENDED (pending owner approval):** Whole-order cancellation only before any ticket has been handed over. After
some items are served, cancel only remaining unhanded tickets with reason/waste tracking. Cancelled, unserved lines are
excluded automatically from the billable total before document issue; do not create a discount/adjustment for a supply
that never occurred. If a tax document has already been issued, use the CA-approved credit-note/correction path. If all
tickets are cancelled before handover, order becomes cancelled.

- [ ] Accept this cancelled-line treatment, subject to CA confirmation after document issue.
- [ ] Change: ______.

### C3. Order expiry — DEC-016

**RECOMMENDED:** Keep 10-minute acceptance and 15-minute pay-first QR values as configurable pilot candidates, not hard
requirements. Expiry is terminal; customer reorders. POS drafts have no expiry clock.

- [ ] Accept candidate defaults for pilot.
- [ ] Keep timings entirely open until pilot.

### C4. Table sessions and generation — DEC-011/012/045

**RECOMMENDED:** First accepted dine-in QR order or first authorized POS dine-in order opens/gets the session; one open
session per context; all orders on a session bill share context/tenant/outlet. Close is atomic and includes required
checks/document actions. Increment context generation on session close or reset; at business-day cutoff increment only
contexts without open sessions and defer others until close. Reset requires no open session or must be part of audited
force-close; pending orders must first be resolved.

- [ ] Accept.
- [ ] Require staff to open a session manually before any ordering.

### C5. Operational controls — DEC-053

**RECOMMENDED v1 minimum:** pause-ordering switch; pending-orders cap (candidate 3 per context); POS/authorized handheld
acceptance inbox with sound; acceptance view shows table/context, session age, orders and total; KDS cancellation
remains visible until acknowledged. Batch accept is convenient but can be deferred if it increases scope.

- [ ] Include all listed controls.
- [ ] Include pause switch + inbox + pending cap only; defer batch accept/KDS acknowledgment.
- [ ] Other: ______.

### C6. Kitchen hardware/scope — DEC-032

**RECOMMENDED:** Online-only POS; no printer integration initially, browser print for receipts where needed; one station
UI but data model supports multiple stations; ticket-level workflow with line-level ticket identities; no inventory
beyond manual sold-out toggle; no shift/cash-drawer reconciliation module initially, but a daily payment-by-method and
staff summary is required for manual reconciliation.

Pilot setup:

- Current kitchen uses: [ ] screen [ ] paper tickets [ ] both.
- Number of kitchen stations: ______.
- External terminal/UPI/cash process today: ______.
- Manual daily reconciliation report acceptable? [ ] yes [ ] no.

### C7. Context meaning and remote takeaway — DEC-044

**RECOMMENDED:** Context policy explicitly controls whether a table session exists; do not infer from the word
“dine-in.” Remote takeaway, if permitted, must default to pay-first. For v1, keep takeaway QR restricted to venue
context unless a real remote takeaway requirement is approved.

- [ ] Takeaway QR only on-premises.
- [ ] Remote takeaway also required in v1.
- [ ] Both; remote links require pay-first.

---

## D. Tenancy, onboarding, customer data and operations

### D1. Self-service tenant activation — DEC-029

**RECOMMENDED:** Self-service registration creates sandbox/pending tenant; menus and test orders can be configured
privately, but public QR/customer data is disabled until manual operator approval. Same tenant-creation use case powers
manual onboarding and public registration. Minimal operator console: approve/reject/suspend/reactivate, limits/feature
flags, audited support actions, MFA.

- Approver(s): ______.
- Expected registrations/month: ______.
- Subscription payment required before activation? [ ] no [ ] yes [ ] later.
- Accept sandbox + manual approval? [ ] yes [ ] change: ______.

### D2. Tenant and menu model — DEC-027

**RECOMMENDED:** Shared PostgreSQL schema with tenant key on tenant-owned entities, composite constraints, API-enforced
authorization and RLS as a tenant-only backstop after a proof of concept. Staff memberships can cover multiple
businesses with explicit switching. Platform operators are separate with MFA and audited actions; no unrestricted
impersonation in v1. Business-level menu master plus outlet availability and optional price override.

- [ ] Accept pending tenancy ADR/PoC.
- Staff multi-business membership: [ ] yes [ ] no.
- Platform support access changes: ______.
- Menu model changes: ______.

### D3. Customer data and readiness communication — DEC-031/072

**RECOMMENDED:** Guest ordering without account, phone, OTP or SMS; optional display name only when useful for pickup
callout. Customer uses the tracking page/order number; no SMS “ready” notifications in v1. Keep only minimum personal
data, redact guest tokens, set explicit retention periods, provide clear privacy notices, and have Indian privacy
counsel confirm applicable requirements and platform/business roles before onboarding real tenants.

- [ ] Accept.
- Pickup callout method: [ ] order number/display screen [ ] optional name + order number [ ] other.
- Display-name retention: ______.
- Abuse/request log retention: ______.

### D4. Workload, reliability and budget — DEC-030

**RECOMMENDED starter envelope (assumptions, not facts):**

- Small restaurant: roughly 3 orders/minute and 50 active menu sessions.
- Busy restaurant: roughly 8 orders/minute and 150 active menu sessions.
- Cinema-shaped burst test even before cinema feature delivery: roughly 0.75 orders/second early in a 3-screen/900-seat
  interval scenario, plus concurrent menu/tracking reads.
- Test normal peak, 3–5× peak, 30-second burst, 4-hour soak, duplicate-request storm, noisy-tenant load,
  worker/API/database interruptions and restore drill.

Proposed targets (approve/change after pilot assumptions): p95 order placement <1 s; p99 <2.5 s; staff screen
propagation p95 <2 s; zero duplicate orders per idempotency key; zero cross-tenant reads; 99.5% availability during
operating hours; RPO 5 minutes and RTO 2–4 hours. Lower RPO may require paid point-in-time recovery. These are
proposals, not measured capacity claims.

- Venues at launch: ______. In 12 months: ______.
- Operating hours/timezone: ______.
- Monthly infrastructure ceiling: ₹______.
- Acceptable downtime and manual fallback: ______.
- RPO/RTO preference: ______.

### D5. Customer receipt delivery — DEC-070

**RECOMMENDED:** time-limited receipt/tax-document view within the customer's order-tracking page; browser print and
authorized reprint from POS by order number/date; no phone/email required just to deliver the document. Token must be
protected from logs/referrers and access expires. Receipt-view lifetime is a separate decision from legally required
business-record retention. Final document type and timing are CA-dependent.

- [ ] Accept pending CA confirmation.
- [ ] Change: ______.
- Tracking/receipt view lifetime: ______. Is authorized venue reprint by order number/date sufficient? [ ] yes [ ] no.
- Guest personal-data retention separate from tax/payment/audit record retention: [ ] acknowledge; exact periods set
  with CA/counsel.

---

## E. QR, numbering, API and remaining platform choices

### E1. Business-day and order number — DEC-034

**RECOMMENDED:** Human-readable order number unique per outlet and business day, configured to outlet timezone; cutoff
04:00 is only a candidate. Gaps allowed; duplicates forbidden. Tax-document numbering is separate and CA-governed.

- [ ] Accept 04:00 as starting candidate.
- [ ] Choose another cutoff: ______.
- Number format desired (short counter sequence / prefix / other): ______.

### E2. QR token generation and production domain — DEC-024/B-10

**RECOMMENDED:** One ASSO-owned stable HTTPS domain with `/q/<opaque-token>`; tokens are revocable and rotation is
supported. The exact reprint strategy is deliberately unresolved because rotating a token may invalidate other
still-used stickers for the same context, while recovering the same token requires stronger protected storage. Do not
print production labels until domain, context granularity and token policy are approved.

- Domain owner/registrar account owner: ______.
- Contexts: [ ] table [ ] counter [ ] pickup [ ] future cinema seat.
- Reprint policy: [ ] rotate/revoke old code for this context (replace only the affected sticker; confirm old copies
  should stop working) [ ] recover same token from protected storage (requires strong access control/encryption/audit) [
  ] decide after reviewing bulk-reprint scenarios [ ] other.

### E3. Event delivery — DEC-026/052

**RECOMMENDED:** Begin with API-authorized polling and refetch of authoritative order state. If a cursor feed is needed,
assign per-outlet cursors in the same transaction as the change, not from a shared sequence that can commit out of
order. Add Supabase Broadcast/SSE/Go gateway only if measured requirements justify it.

- [ ] Accept.
- [ ] Request cursor feed at v1: ______.

### E4. Stack decisions — DEC-025

**RECOMMENDED pending ADRs:** TypeScript throughout; Next.js web (with no database access/domain writes); Fastify
modular-monolith API; PostgreSQL; Supabase remains preferred managed candidate; OpenAPI REST/JSON; Drizzle + reviewed
SQL candidate; Supabase Auth for staff only pending RLS/authorization proof; worker process from same codebase; no
Redis/microservices at outset.

- [ ] Accept stack direction for ADRs.
- [ ] Items needing a proof of concept: [ ] Supabase RLS/connection pooling [ ] Drizzle/migrations [ ] Next.js
      performance [ ] Fastify module rules [ ] other.

---

### E5. Additional consistency decisions — v0.2

**M1. Partial-payment manager resolution — DEC-063.** Proposed: a valid partial payment during a payment hold sets
`needs_manager_resolution`, keeps the order `AwaitingPayment`, suspends expiry, adds a manager-inbox item, and
warns/blocks business-day close until resolved. Manager may extend once, collect the rest, or cancel and record a
refund. Confirm this mechanism and the hold cap.

- [ ] Accept the proposed manager flag/inbox/outcomes.
- [ ] Change: ______.

**M2. Walkout write-off and tax document.** Proposed: if service was supplied, the document reflects the supplied value;
write-off records the waived receivable as a closure kind and does not reduce the bill/tax base. CA must confirm
treatment for each supported seller profile.

- [ ] Accept as product behavior subject to CA.
- [ ] Change/CA notes: ______.

**M3. Receipt view and venue reprint.** Proposed: customer access uses a time-limited tracking-linked view; venue staff
can reprint through authorized POS lookup by order number and date. A longer-lived public receipt link is not assumed.

- [ ] Accept.
- [ ] Change/access period: ______.

**M4. Record retention.** Tax documents, payments, refunds and audit records have legally required business-retention
periods distinct from guest personal-data retention. Do not delete required financial records on a guest-data deletion
request; use lawful anonymization of optional guest fields where appropriate. CA/counsel must set actual retention
periods.

- [ ] Acknowledge principle; exact periods pending CA/counsel.
- [ ] Change: ______.

**M5. Cancelled unserved lines.** Proposed: before tax-document issue, lines on cancelled/unserved tickets are excluded
automatically from the billable total without an adjustment. After document issue, use the CA-approved
credit-note/correction path; handed-over lines remain billable.

- [ ] Accept subject to CA confirmation after document issue.
- [ ] Change: ______.

**Additional CA question — document issue and void window:** counter/pay-first documents may be issued at payment, which
conflicts with a cashier self-void window defined as “before document issue.” Please confirm whether a cashier
correction window is legally permissible after document issue and what formal correction is required. If unresolved,
default to manager-controlled correction after issue.

---

## F. Minimal completion gate before PRD approval

Before the PRD becomes the implementation source of truth, close or explicitly defer with a named owner/date:

1. CA-confirmed tax/document decisions or a narrowly scoped seller profile that avoids unsupported cases.
2. Tenant, self-service activation, privacy and customer-data decisions.
3. Order/ticket cancellation after partial handover and availability-change handling.
4. Payment-hold plus partial-payment manager flag/inbox, cashier receipt permissions, merchant-side card/UPI
   verification and duplicate references, void/refund/write-off permissions, late-payment exception and
   replacement/refund behavior.
5. Pilot/workload assumptions, monthly ceiling, RPO/RTO/availability target and kitchen workflow.
6. Order-number/timezone/cutoff rules; QR domain/token reprint strategy before production labels.
7. Cancelled-line total behavior, customer receipt view/reprint and separate guest-data versus financial-record
   retention.

**Approval principle:** once you answer this pack, update the canonical register in v0.7 to a new version, ask Claude
for one final consistency pass, and then revise the PRD. The v0.7 register is authoritative for current model
definitions; this pack is only the pending-decision checklist. Do not keep editing older versions. Do not keep editing
the same choices across multiple stale copies.
