# ASSO QR Order — Next Decision Sprint: Implementation Readiness

**Version:** 1.0.0-draft  
**Date:** 23 October 2026  
**Status:** PROPOSED FOR PRODUCT OWNER & CA REVIEW — NOT APPROVED  
**Authority:** Derived from Decision Register v0.7, Open Questions Register, Phase 0 Readiness Report, and Phase 1
Tracker.  
**Purpose:** Unblock V1 database schema design, core state machines, billing/session lifecycles, and API contracts by
resolving the smallest set of high-impact business decisions without reopening broad architectural debates.

---

## 1. Decision Sprint Prioritization Matrix

Decisions are organized into three sequential execution tracks based on dependency chains:

- **Track 1 (Immediate Database Schema Blockers):** Entities and constraints that determine table primary keys,
  composite foreign keys, and column definitions.
- **Track 2 (State Machine, Concurrency & Gate Transitions):** Lifecycle invariants that govern order release, payment
  holds, expiry, and the ZeroDue edge case.
- **Track 3 (Billing, Document Timing & Compliance):** Cashier permissions, pre- vs. post-document adjustments, and
  statutory invoice rules requiring Chartered Accountant (CA) validation.

```mermaid
graph TD
    T1[Track 1: Schema Blockers] --> T2[Track 2: State Machines & Gates]
    T2 --> T3[Track 3: Billing & Document Timing]
    T1 -->|Unblocks DDL| DB[(V1 Database Schema)]
    T2 -->|Unblocks Engine| API[Fastify Domain Engine]
    T3 -->|Unblocks Compliance| BILL[Billing & Cashier Workflows]
```

---

## 2. Track 1 — Immediate Database Schema Blockers

### SP-01: Tenancy Model, Staff Scope & Menu Hierarchy

- **References:** Q-042, Q-027, DEC-025, DEC-027, Blocker B-02.
- **Current Status:** **CONFIRMED / APPROVED by Product Owner (23 Oct 2026)**.

#### Decision A — Staff Membership Scope

- **Status:** **CONFIRMED / APPROVED** (Decision reference: `SP-01A`, `Q-042`, `DEC-025`, `DEC-027`).
- **Approved Decision:**
  - In V1, each staff account belongs to **exactly one business tenant**.
  - A staff member may be assigned to multiple outlets belonging to that same business tenant.
  - Multi-business staff memberships and tenant switching for ordinary staff accounts are **out of scope for V1**.
  - This decision does not change existing platform-administrator permissions or other separately defined privileged
    roles.
  - Cross-tenant access must continue to be denied by the backend authorization layer and tenant-isolation controls.
- **Trade-offs Summary:** Eliminates composite tenant-switching risks on shared POS/KDS devices; avoids cross-tenant
  credential leakage; retains full multi-outlet assignment flexibility within a single business tenant.
- **Database, Isolation & Multi-Outlet Implications:**
  - Direct 1-to-N relationship: `users.tenant_id NOT NULL` with direct composite foreign keys and strict RLS
    (`tenant_id = current_setting('app.current_tenant_id')`).
  - JWT auth tokens carry an immutable `tenant_id` claim.
  - Outlet assignment within the business tenant is managed via
    `staff_outlet_assignments(tenant_id, user_id, outlet_id)`.
- **Acceptance Test (Decision A):**
  - Create staff user `chef@brand-a.com` with `tenant_id = 'tenant_a'`. Attempt to authenticate with this credential or
    query data under `tenant_b`. API returns `403 Forbidden` / `404 Not Found`.
  - Create outlet assignment for `chef@brand-a.com` to Outlet A1 and Outlet A2 under Tenant A. Staff user successfully
    switches between Outlet A1 and A2 within Tenant A.

#### Decision B — Menu Ownership Model

- **Status:** **CONFIRMED / APPROVED** (Decision reference: `SP-01B`, `Q-027`, `DEC-027`).
- **Approved Decision:**
  - V1 uses a **shared, business-level master menu**.
  - Outlets belonging to the same business use that shared master catalog.
  - Each outlet can independently enable or disable a menu item.
  - Each outlet may optionally override the item's master price.
  - When no outlet price override exists, the outlet inherits the master menu price.
  - An order item must preserve the relevant item name, price, and applicable tax information as a **historical
    snapshot** from the time of ordering, consistent with existing confirmed requirements.
  - Independent, separately maintained outlet menu catalogs are **out of scope for V1**.
  - _Compliance Boundary:_ Approval of the menu ownership model does **not** approve any GST rates, seller tax profiles,
    tax-inclusive or tax-exclusive pricing policy, or other decisions still awaiting CA confirmation.
- **Trade-offs Summary:** Maximizes catalog authoring efficiency for multi-outlet brands; enables brand-wide item
  reporting; localized overrides provide operational pricing flexibility without data fragmentation.
- **Database, Isolation & Multi-Outlet Implications:**
  - `menu_items` is scoped to `(tenant_id, id)` with brand-wide master fields.
  - `outlet_menu_overrides` with composite key `(tenant_id, outlet_id, menu_item_id)` stores `is_available` and optional
    `override_price_paise`.
  - QR read query performs a simple indexed `LEFT JOIN` on `outlet_menu_overrides`, resolving price as
    `COALESCE(override_price_paise, base_price_paise)`.
  - Order lines snapshot the resolved item name, price, and applicable tax attributes at the moment of order placement.
- **Acceptance Test (Decision B):**
  - Create master menu item "Masala Dosa" under Tenant A with base price `15,000` paise.
  - Outlet A1 sets no override; QR menu query for Outlet A1 returns price `15,000` paise.
  - Outlet A2 sets `override_price_paise = 18,000`; QR menu query for Outlet A2 returns `18,000` paise.
  - Outlet A1 marks item `is_available = FALSE`; Outlet A1 QR menu returns item as sold-out; Outlet A2 QR menu continues
    to show item available.

---

### SP-02: Seller Tax Profiles, Price Inclusivity & Item Classification

- **References:** Q-001, Q-002, Q-003, Q-004, DEC-028-TAX, Blocker B-01.
- **Current Status:** **PARTIALLY CONFIRMED (Product Owner Direction Approved on Base Pricing & CRM Tax Setting;
  Statutory Tax Rates, Document Types & B-01 Remain Open Awaiting CA Confirmation)**.
- **Product Owner Decision (Decision A — Confirmed 30 October 2026):**
  1. **Base Pricing Display:** Menu item prices are displayed as base prices across all customer and staff touchpoints.
  2. **Integer Arithmetic Subtotal:** The system calculates the item subtotal using item quantities and integer paise
     arithmetic (`quantity * base_price_paise`).
  3. **CRM-Controlled Tax Setting:** A CRM-controlled tax configuration determines whether CGST and SGST are added to
     the subtotal.
  4. **Tax Disabled (Initial Slice Baseline):** When tax is disabled in CRM configuration, zero additional CGST or SGST
     is added. The final payable total equals the subtotal. For initial development and testing, tax may remain disabled
     until valid tax configuration and required tax rules are approved.
  5. **Tax Enabled:** When tax is enabled in CRM configuration, applicable CGST and SGST are calculated from approved
     tax configuration and added to produce the final payable total.
  6. **Bill Presentation:** Customer and staff bill views distinguish the item subtotal, applicable tax components (CGST
     and SGST), and final total.
  7. **No Hardcoded Tax Rates:** The system must not hardcode tax rates or assume every item has identical tax
     treatment.
  8. **Immutable Financial Snapshots:** Applicable price and tax calculation inputs and results are permanently
     preserved in the order's financial snapshots so subsequent CRM configuration changes do not silently alter
     historical order totals.
- **CA & Statutory Boundaries (Blocker B-01 Remains Open):** This Product Owner decision establishes the software
  architecture and CRM-controlled pricing behavior. It does **not** approve statutory GST treatment or resolve canonical
  Blocker B-01. The following matters remain strictly open awaiting formal Chartered Accountant (CA) review and
  confirmation:
  - Applicable GST rates and item-level tax classifications (restaurant service vs. packaged goods vs. exempt).
  - Statutory applicability of CGST/SGST vs. composition or alternative tax schemes.
  - Taxable base determination, discount tax treatments, and statutory rounding rules.
  - Configuration scope (per-tenant vs. per-outlet).
  - Statutory document types (tax invoice vs. bill of supply), series numbering, issuance triggers, and post-issuance
    correction/credit-note behavior. Production tax calculation and statutory tax-document issuance remain strictly
    forbidden until the required CA decisions and verification tests are approved.
- **Acceptance Test:**
  - Item base priced at 10,000 paise. When tax disabled: subtotal = 10,000 paise, CGST = 0, SGST = 0, total = 10,000
    paise. When tax enabled (at 5% GST = 2.5% CGST + 2.5% SGST): subtotal = 10,000 paise, CGST = 250 paise, SGST = 250
    paise, total = 10,500 paise. Bill views distinguish subtotal, CGST, SGST, and total. Order line snapshot retains
    base price, applied tax rates, and tax amounts.

---

### SP-03: Session Lifecycle, Service Contexts & Order-to-Bill Binding

- **References:** Q-030, DEC-010, DEC-035, DEC-039, DEC-044, DEC-045, DEC-046, Blocker B-08, Invariant 4, Invariant 7.
- **Current Status:** **CONFIRMED / APPROVED (24 October 2026)**.
- **Purpose:** Provide an exhaustive, single-decision briefing unblocking table-session schema, guest-session binding,
  and the core order-to-bill relationship without requiring subsequent architectural re-reviews.

#### 1. Preserved Established Requirements (Architectural Constraints)

These existing confirmed decisions govern the solution space and must not be altered:

1. **Dine-In Session Opening Trigger:** A dine-in table session opens (`status = 'Open'`) on the first accepted QR
   dine-in order or the first staff-created POS dine-in order (DR v0.7 §3.3, §5.4). A QR scan alone does **never** open
   a session.
2. **Guest-Session Scoping & Binding:** Guest sessions are scoped to
   `(tenant_id, outlet_id, context_id, context_generation)` upon QR scan. They bind to the open `table_session`
   (`status = 'Open'`) upon creation or subsequent order acceptance (DR v0.7 §5.4, §5.7).
3. **Accumulating Dine-In Bills:** Multiple accepted dine-in orders accumulate on exactly one shared session bill
   throughout the meal (Blueprint v0.2 §4; DR v0.7 §3.3).
4. **Guarded Session Closure:** A table session closes (`status = 'Closed'`) via an atomic closure command strictly
   after:
   - **Ordinary settlement:** Net valid payments cover the adjusted bill total ($N \ge T$), subject to the existing
     payment gate and authorized ZeroDue rules (DR v0.7 §5.5); OR
   - **Manager-authorized write-off:** The separately confirmed `ClosedWriteOff` path when $N < T$ (e.g. guest walkout
     after food preparation/service). A write-off is an explicit closure kind recording an unpaid loss
     (`written_off_amount = T - N`); it must **never** reduce the established gross bill total $T$, alter the taxable
     base, or edit an issued document. Any unresolved statutory tax reporting treatment remains subject to CA
     confirmation (DR v0.7 §3.1, §5.5; SP-10).
5. **Per-Order Context Independence:** Counter and takeaway orders have their own dedicated bill per order
   (`uses_table_session = false`); they never create or use table sessions (DR v0.7 §4).
6. **Multiple Payment Records:** A bill supports multiple payment records (partial payments, split payment methods,
   adjustments) (Blueprint v0.2 §4).
7. **No Split Billing in V1:** Guest-based or item-based bill splitting is explicitly out of scope for V1 (Blueprint
   v0.2 §4).
8. **Bill Total & Kitchen Isolation:** Pending, rejected, expired, or cancelled QR orders must **never** inflate a bill
   total $T$, affect round-off, or emit ghost kitchen tickets (DR v0.7 §5.3, §5.5).
9. **Multi-Tenant & Outlet Integrity:** All session, bill, order, and context relationships strictly enforce composite
   foreign keys containing `(tenant_id, outlet_id)` and backend RLS isolation (SP-01A, Blueprint v0.2 §4).

---

#### 2. Exact Decisions Required

```mermaid
flowchart TD
    subgraph SP03A["SP-03A: When to Create Table Session & Bill"]
        A1["Option A (Recommended): Create on first QR acceptance or POS creation"]
        A2["Option B: Create provisional session/bill at QR submit"]
        A3["Option C: Separate pending holding queue/table"]
    end

    subgraph SP03B["SP-03B: When Order Receives bill_id"]
        B1["Option 1: Link bill_id on customer submission"]
        B2["Option 2 (Recommended): orders.bill_id nullable until acceptance"]
        B3["Option 3: Separate pending_orders junction/entity"]
    end

    subgraph SP03C["SP-03C: Enforcing Exactly One Open Session"]
        C1["Dual Enforcement (Recommended):"]
        C2["1. PostgreSQL Partial Unique Index: WHERE (status = 'Open')"]
        C3["2. Transactional FOR UPDATE context locking (tenant + outlet + context)"]
    end
```

---

### SP-03A — When should a dine-in table session and bill be created?

#### Options Evaluated:

- **Option A (Create on Acceptance / POS Creation — Recommended):**
  - The open `table_session` (`status = 'Open'`) and its single shared `bill` (`status = 'Open'`) are created atomically
    only when staff explicitly accepts the first QR dine-in order, or immediately when staff creates the first POS
    dine-in order.
  - Prior to first acceptance, pending QR orders exist in state `AwaitingStaffAcceptance` scoped to the physical
    `service_context` and `context_generation`, but without an open table session or bill.
- **Option B (Provisional Session & Bill at Customer Submission):**
  - A provisional `table_session` and `bill` are created immediately when the first customer taps "Place Order" via QR.
  - If the order is subsequently rejected by staff, cancelled by the customer, or expires at the deadline, the system
    must trigger a compensation workflow to close or void the provisional session and bill.
- **Option C (Separate Pending-Order Holding Structure):**
  - Pending orders are held in a separate staging queue or intermediate pending table outside the core order/session
    domain.
  - Upon staff acceptance, the order is migrated into the primary schema, creating the table session and bill on demand.

#### Comparative Evaluation Matrix:

| Evaluation Dimension                    | Option A (Create on Acceptance)                                                                          | Option B (Provisional at Submission)                                                                       | Option C (Separate Pending Staging)                                                     |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **Alignment with Session-Opening Rule** | **Full:** Exactly satisfies DR v0.7 §3.3 / §5.4 (session opens only on acceptance).                      | **Violates:** Opens session before acceptance; requires rollbacks/voids on rejection.                      | **Satisfies:** Core session opens on acceptance, but via complex two-tier staging.      |
| **Guest-Session Binding**               | Clean: Guest token carries context & generation; binds to `table_session` upon first acceptance.         | Fragile: Binds to provisional session; must unbind or invalidate if order is rejected.                     | Complex: Binds to staging identifier first, then rebinds to real session on acceptance. |
| **Concurrent First Orders**             | Controlled: Handled under a table-context lock during staff acceptance; loser binds to winner.           | High Race Risk: Multiple guests placing orders simultaneously attempt provisional creations.               | High Complexity: Parallel staging queues must be merged atomically into one session.    |
| **POS-Created Orders**                  | Seamless: Staff creation counts as immediate acceptance; session and bill open in same transaction.      | Redundant: POS must either bypass provisional state or create provisional and auto-promote.                | Redundant: POS must bypass staging queue entirely, creating divergent code paths.       |
| **Abandoned / Rejected Orders**         | **Zero Debris:** If an order expires, is rejected, or guest walks away, no session/bill row ever exists. | **High Clutter:** Pollutes database with orphaned/voided sessions and bills; consumes bill numbers.        | Low Clutter in core tables, but staging table requires periodic garbage collection.     |
| **Bill Total ($T$) Integrity**          | **Absolute:** Session bill only ever aggregates accepted/released orders; ghost inflation impossible.    | **Risk of Leakage:** Bill exists while pending; queries must filter out unaccepted orders to prevent skew. | **Absolute:** Unaccepted orders reside in staging; core bill remains unpolluted.        |

#### Plain-Language Trade-offs:

- _Option A_ keeps the database strictly clean: physical tables have sessions only when food is actually approved to be
  prepared. If a guest submits an order and leaves, or staff rejects it because an item is sold out, no empty financial
  shell or ghost session is left behind.
- _Option B_ creates phantom records every time a customer submits a test or abandoned order. If rejected, the system
  must clean up or void the bill, consuming audit numbers and creating race conditions for other guests scanning the
  same table.
- _Option C_ introduces schema duplication (staging orders vs real orders), doubling development and testing overhead
  without operational benefit.

#### Recommendation for SP-03A:

- **Default:** **Option A — Confirmed / Approved (24 October 2026)**. Create the open table session (`status = 'Open'`)
  and bill atomically upon first staff acceptance (QR) or staff creation (POS). Subsequent accepted dine-in orders
  attach to this existing bill. Counter/takeaway orders use a separate bill per order. Pending, rejected, cancelled, and
  expired orders do not create sessions or bills.

---

### SP-03B — When should an order receive its bill association?

#### Options Evaluated:

- **Option 1 (Set `orders.bill_id` at Customer Submission):**
  - Requires a `bill_id` to exist at the moment of QR submission.
  - In per-order contexts (counter/takeaway), this is native because the order and bill are born together.
  - In dine-in contexts, this would force creating a bill before staff acceptance (Option B), or attaching pending
    orders to an open session bill before staff approval.
- **Option 2 (Nullable `orders.bill_id` until Staff Acceptance — Recommended):**
  - In dine-in contexts, `orders.bill_id` remains `NULL` while the order is in `AwaitingStaffAcceptance`. The order is
    linked to the venue via `(tenant_id, outlet_id, context_id)` and records its `guest_session_id`.
  - In per-order contexts (takeaway/counter pay-first), `orders.bill_id` is assigned immediately at submission
    (`NOT NULL` from creation).
  - Upon staff acceptance of a dine-in order, the backend transaction sets `orders.bill_id = session.bill_id` and
    transitions status to `Released` atomically.
- **Option 3 (Separate Pending Association / Junction Table):**
  - `orders.bill_id` is strictly `NOT NULL` in DDL.
  - Pending dine-in orders are stored in a junction table (e.g. `pending_context_orders`) and are not inserted into
    `orders` until accepted, or are stored in `orders` without a bill foreign key via a polymorphic association table.

#### Operational Behavior Across Workflows:

| Workflow Scenario                      | Option 1 (`bill_id` at Submission)                                                                              | Option 2 (Nullable until Acceptance) [Recommended]                                                                    | Option 3 (Separate Association Table)                                                                |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| **QR Dine-In Awaiting Acceptance**     | Links to provisional or open bill while pending; bill total calculation must explicitly exclude pending status. | `orders.bill_id IS NULL`. Order references context. Bill total $T$ mathematically cannot include it.                  | Order in separate junction table; core `orders` table untouched.                                     |
| **Staff POS Dine-In Order**            | Assigned immediately to open session bill.                                                                      | Assigned immediately to open session bill in the single creation/acceptance transaction.                              | Inserted directly into `orders` with `bill_id`, bypassing junction table.                            |
| **Concurrent First QR Orders**         | Both try to link to provisional bill or race to create separate bills for the same table.                       | Both sit with `bill_id IS NULL`. Whichever is accepted first attaches to new bill; second attaches to that same bill. | Both sit in junction table. First acceptance migrates to new bill; second migrates to existing bill. |
| **Rejected / Expired Pending Order**   | Must unlink `bill_id` or leave a rejected order linked to a live bill, skewing reporting.                       | `orders.bill_id` remains `NULL`. Order transitions to `Rejected`/`Expired`. Open bill was never touched.              | Junction row marked rejected/expired or deleted; bill never touched.                                 |
| **Supplementary Order (Open Session)** | Links immediately to open session bill while pending, prematurely inflating open bill.                          | `orders.bill_id IS NULL` while pending. Upon staff acceptance, atomically assigns to open session bill.               | Sits in junction table until acceptance; then inserted into `orders` linked to open bill.            |
| **Counter / Takeaway (Per-Order)**     | Assigned at submission (`NOT NULL`).                                                                            | Assigned at submission (`NOT NULL`).                                                                                  | Assigned at submission (`NOT NULL`).                                                                 |

#### Database, Concurrency, Audit & Reporting Implications:

- **Database Schema:** `orders.bill_id` is nullable in PostgreSQL DDL (`UUID NULL REFERENCES bills(id)`). A database
  check constraint enforces domain integrity:
  ```sql
  CHECK (
    (status = 'AwaitingStaffAcceptance' AND bill_id IS NULL)
    OR
    (status != 'AwaitingStaffAcceptance' AND bill_id IS NOT NULL)
  )
  ```
  _(Note: Counter/takeaway orders never enter `AwaitingStaffAcceptance` without a bill, so their `bill_id` is always
  present.)_
- **Audit & Financial Reporting:** In financial ledgers, bills aggregate only finalized liabilities. By keeping
  `bill_id IS NULL` on unaccepted dine-in orders, analytical queries
  (`SELECT SUM(amount) FROM bill_items WHERE bill_id = ...`) remain mathematically pure and can never accidentally tally
  ghost items from rejected or expired orders.
- **Concurrency & Composite Tenant Scope:** Avoids write contention on the `bills` row when customers submit
  supplementary orders during an active meal. The bill is locked and modified only when staff actually accepts the
  order. Composite foreign keys `(tenant_id, outlet_id, bill_id)` preserve complete multi-outlet tenant isolation.

#### Recommendation for SP-03B:

- **Default:** **Option 2 — Confirmed / Approved (24 October 2026)**. In dine-in contexts, `orders.bill_id` remains
  `NULL` while pending and is bound atomically to the session bill upon staff acceptance. In per-order contexts,
  `orders.bill_id` is assigned at submission. Bill totals exclude non-billable lines; retries of acceptance are
  idempotent.

---

### SP-03C — Table-Session Status & Single-Open-Session Invariant

#### Canonical Session Status Vocabulary (DR v0.7 §5.4)

In accordance with the canonical state machine in Decision Register v0.7 §5.4, table sessions have exactly two lifecycle
states:

- **`Open`**: The session is active, accepting supplementary orders, and accumulating charges on its bill.
- **`Closed`**: The session has terminated after ordinary settlement or authorized write-off; the table context is
  cleared and generation incremented. No separate `Active` or `ClosePending` status exists. The proposed database
  constraints and transaction logic use this canonical status vocabulary exclusively.

```mermaid
sequenceDiagram
    autonumber
    actor C1 as Customer 1 (Table 4)
    actor C2 as Customer 2 (Table 4)
    actor S1 as Staff Handheld 1
    actor S2 as Staff Handheld 2
    participant DB as PostgreSQL Database

    Note over C1, C2: Both customers submit orders to Table 4 under Tenant A / Outlet 1
    C1->>DB: Submit Order 101 (status: AwaitingStaffAcceptance, bill_id: NULL)
    C2->>DB: Submit Order 102 (status: AwaitingStaffAcceptance, bill_id: NULL)

    Note over S1, S2: Staff members attempt concurrent acceptance across devices
    S1->>DB: BEGIN; SELECT id, context_generation FROM service_contexts<br/>WHERE tenant_id = 'A' AND outlet_id = 'O1' AND id = 'T4' FOR UPDATE
    S2->>DB: BEGIN; SELECT id, context_generation FROM service_contexts<br/>WHERE tenant_id = 'A' AND outlet_id = 'O1' AND id = 'T4' FOR UPDATE (BLOCKS)

    Note over S1, DB: TX 1 checks open sessions under composite lock: None found
    S1->>DB: INSERT table_sessions (tenant_id, outlet_id, context_id, status: 'Open')
    S1->>DB: INSERT bills (tenant_id, outlet_id, table_session_id, status: 'Open')
    S1->>DB: UPDATE orders SET bill_id = bill1, status = 'Released' WHERE id = 101
    S1->>DB: COMMIT TX 1 (Composite lock released)

    Note over S2, DB: TX 2 unblocks; checks open sessions under lock: Found session1 (status: 'Open')
    S2->>DB: UPDATE orders SET bill_id = bill1, status = 'Released' WHERE id = 102
    S2->>DB: COMMIT TX 2

    Note over DB: Result: Exactly 1 Open table session, 1 bill, both orders released cleanly.
```

#### Detailed Invariant Architecture:

1. **Database Constraint (Partial Unique B-Tree Index):**
   - The database strictly forbids more than one open session per physical table context within a tenant and outlet via
     a native PostgreSQL partial unique B-tree index using canonical status:
     ```sql
     CREATE UNIQUE INDEX uq_one_open_session_per_context
     ON table_sessions (tenant_id, outlet_id, context_id)
     WHERE (status = 'Open');
     ```
   - Standard B-tree partial indexing is zero-extension, fully supported by Supabase/vanilla Postgres, highly
     performant, and guarantees absolute physical uniqueness for open sessions without locking overhead.

2. **Transactional Concurrency Control (Composite Row-Locking Scope):**
   - Application logic must not rely on "read-then-insert" without serialization.
   - Transactional locking and session/bill lookups are strictly scoped to `(tenant_id, outlet_id, context_id)`:
     ```sql
     -- Step 1: Serialize operations on this physical context within tenant and outlet scope
     SELECT id, context_generation
     FROM service_contexts
     WHERE tenant_id = :tenant_id AND outlet_id = :outlet_id AND id = :context_id
     FOR UPDATE;

     -- Step 2: Check for existing open session under the lock within tenant and outlet scope
     SELECT id, bill_id
     FROM table_sessions
     WHERE tenant_id = :tenant_id AND outlet_id = :outlet_id AND context_id = :context_id
       AND status = 'Open'
     FOR UPDATE;
     ```
   - If no open session exists (`status = 'Open'`):
     - Insert `table_sessions` row (`status = 'Open'`, `tenant_id`, `outlet_id`, `context_id`).
     - Insert `bills` row (`status = 'Open'`, `tenant_id`, `outlet_id`, `table_session_id`).
     - Set `orders.bill_id` to the new bill and `orders.status = 'Released'`.
     - Bind `guest_sessions.table_session_id = new_session.id`.
     - Emit kitchen tickets and domain events.
   - If an open session already exists:
     - Attach order to existing `bill_id`.
     - Transition order to `Released`.
     - Bind `guest_session` if not already bound.
     - Emit kitchen tickets.

3. **Idempotent Acceptance Retries:**
   - Every staff acceptance request carries a unique `Idempotency-Key` or checks expected state:
     `WHERE tenant_id = :tenant_id AND id = :order_id AND status = 'AwaitingStaffAcceptance'`.
   - If a retry arrives for an order already marked `Released`, the backend returns the current order and session state
     with HTTP `200 OK` without creating duplicate tickets, sessions, or bills.

4. **Session Settlement, Closure & Generation Roll:**
   - Settlement and table checkout is an atomic command executing under the composite context and session lock:
     - Recomputes adjusted bill total $T$ and net money $N$.
     - Verifies zero pending orders exist in `AwaitingStaffAcceptance` for this context.
     - Verifies all released orders and tickets are terminal (`Completed` or `Cancelled`).
     - **Closure Path A — Ordinary Settlement ($N \ge T$):**
       - Net payments satisfy $N \ge T$ (or an authorized ZeroDue settlement where $T = 0, N = 0$ with required audit
         reason per SP-05).
       - Updates `bills.status = 'Closed'`.
       - Issues statutory tax document if confirmed by CA.
     - **Closure Path B — Manager-Authorized Walkout Write-Off ($N < T$):**
       - Table walks out without paying ($N < T$). Manager authorizes closure with mandatory reason code (e.g.
         `GuestWalkout`).
       - Updates `bills.status = 'ClosedWrittenOff'`, recording `written_off_amount = T - N`.
       - Gross bill total $T$ and the supplied item base are **preserved unchanged** (not reduced to zero).
       - Statutory tax reporting treatment remains subject to CA confirmation (SP-10).
     - **Atomic Finalization (Both Paths):**
       - Updates `table_sessions.status = 'Closed'`, recording `closed_at = clock_timestamp()`.
       - Increments `service_contexts.context_generation = context_generation + 1`.
   - Once `table_sessions.status` transitions from `'Open'` to `'Closed'`, the partial unique index immediately releases
     the table context, allowing the very next party to open a fresh session.

#### Recommendation for SP-03C:

- **Default:** **Dual Enforcement — Confirmed / Approved (24 October 2026)**. PostgreSQL partial unique index
  `WHERE (status = 'Open')` combined with serialized transactional context row-locking (`SELECT ... FOR UPDATE` scoped
  to `(tenant_id, outlet_id, context_id)`). Exactly one open table session per context; lifecycle is `Open` / `Closed`.

---

#### 3. Required Acceptance Scenarios

These 10 scenarios provide concrete, verifiable criteria distinguishing:

1. **Order Submission** (QR places order; status `AwaitingStaffAcceptance`, `bill_id IS NULL`, no KDS ticket).
2. **Staff Acceptance** (Staff verifies items; assigns `bill_id`, binds session, transitions order to `Released`).
3. **Release to Kitchen** (KDS tickets created atomically upon acceptance, kitchen begins preparation).
4. **Billing** (Released orders update adjusted bill total $T$; pending/rejected orders excluded).
5. **Payment** (Recording valid payments in `payments` ledger; calculating net money $N$).
6. **Ordinary Settlement** (Validating $N \ge T$ or authorized ZeroDue; closing bill as `Closed`).
7. **Write-Off Closure** (Manager-authorized `ClosedWriteOff` when $N < T$; preserving $T$; recording loss).

```
[Phase 1: Customer Scans QR] ──(GS issued with tenant, outlet, context, generation)
        │
        ▼
[Phase 2: Order Submitted] ──(bill_id: NULL, Status: AwaitingStaffAcceptance, 0 KDS tickets)
        │
        ▼
[Phase 3: Staff Acceptance] ──(Atomic: Lock context FOR UPDATE, Create/Find Open Session, Bind bill_id)
        │
        ├────────────────────────────────────┐
        ▼                                    ▼
[Phase 4: Release to Kitchen]        [Phase 5: Billing Updated]
(Status: Released, Emit KDS)         (T recomputed from Released lines)
        │                                    │
        ▼                                    ▼
[Ticket Handover (Pass)]             [Phase 6: Payment Recording]
(Tickets complete / served)          (N = sum of valid non-voided payments)
        │                                    │
        └─────────────────┬──────────────────┘
                          ▼
             [Table Checkout / Closure]
                          │
         ┌────────────────┴────────────────┐
         ▼                                 ▼
[Phase 7A: Ordinary Settlement]    [Phase 7B: Walkout Write-Off]
(N >= T or authorized ZeroDue)     (N < T; Manager authorized)
(Bill: Closed; Session: Closed)    (Bill: ClosedWrittenOff; T preserved)
(Context Generation: +1)           (Session: Closed; Generation: +1)
```

##### Scenario 1: First QR Order Accepted at Previously Inactive Table

- **Context:** Table 4 is idle (`table_sessions` has 0 rows with `status = 'Open'`).
- **Steps:**
  1. Customer scans QR code; guest session `GS-1` is created with Table 4 context and `context_generation = 1`.
  2. Customer places Order `ORD-01` (2 items, 20,000 paise).
  3. Verify `ORD-01` has `status = 'AwaitingStaffAcceptance'`, `bill_id IS NULL`, and no table session exists. KDS
     displays 0 tickets.
  4. Staff accepts `ORD-01`.
- **Expected Outcome:** In a single transaction:
  - Table session `TS-01` is created (`status = 'Open'`).
  - Bill `BILL-01` is created (`status = 'Open'`, `table_session_id = TS-01.id`).
  - `ORD-01` transitions to `Released` with `bill_id = BILL-01.id`.
  - `GS-1` is bound to `TS-01.id`.
  - Kitchen tickets for `ORD-01` appear on KDS.
  - `BILL-01` total $T$ recomputes to exactly 20,000 paise; net payments $N = 0$ (status: `Unpaid`).

##### Scenario 2: Second QR Order Accepted While Table Session Is Open

- **Context:** Table 4 has open session `TS-01` (`status = 'Open'`) and bill `BILL-01` with `ORD-01` (20,000 paise).
- **Steps:**
  1. Customer at Table 4 places supplementary Order `ORD-02` (1 item, 10,000 paise).
  2. Verify `ORD-02` is in `AwaitingStaffAcceptance` with `bill_id IS NULL`.
  3. Verify `BILL-01` total $T$ remains strictly 20,000 paise while `ORD-02` is pending.
  4. Staff accepts `ORD-02`.
- **Expected Outcome:** In a single transaction:
  - Backend detects open session `TS-01` (`status = 'Open'`) under context lock; no new session or bill is created.
  - `ORD-02` transitions to `Released` and sets `bill_id = BILL-01.id`.
  - KDS tickets for `ORD-02` are emitted.
  - `BILL-01` total $T$ increases from 20,000 paise to 30,000 paise.

##### Scenario 3: Pending Order Rejected or Expired Without Inflating Session Bill

- **Context:** Table 4 has open session `TS-01` and `BILL-01` with $T = 20,000$ paise.
- **Steps:**
  1. Customer submits Order `ORD-03` (15,000 paise). `ORD-03.bill_id` is `NULL`.
  2. Case A (Rejection): Staff rejects `ORD-03` with reason `ItemUnavailable`.
  3. Case B (Expiry): Staff ignores order; database clock passes deadline. Transition to `Expired` triggers.
- **Expected Outcome:**
  - `ORD-03` transitions to `Rejected` (Case A) or `Expired` (Case B).
  - `ORD-03.bill_id` remains strictly `NULL`.
  - `BILL-01` total $T$ remains strictly 20,000 paise (not inflated to 35,000 paise).
  - Zero kitchen tickets are emitted for `ORD-03`.

##### Scenario 4: Staff-Created POS Dine-In Order Opening Session

- **Context:** Table 5 has no open session.
- **Steps:**
  1. Waiter takes customer order in person, selects Table 5 on POS terminal, and taps "Send to Kitchen".
- **Expected Outcome:** In a single transaction:
  - Staff creation counts as immediate acceptance (DEC-039).
  - Table session `TS-05` and bill `BILL-05` are created (`status = 'Open'`).
  - Order `ORD-POS-1` is created directly with `status = 'Released'` and `bill_id = BILL-05.id`.
  - Kitchen tickets are immediately emitted to KDS.
  - Table 5 is marked open across all POS and staff handheld views.

##### Scenario 5: Two Orders Accepted Concurrently for Inactive Table

- **Context:** Table 6 is inactive. Customer A submits `ORD-10A`; Customer B submits `ORD-10B` via QR for Table 6. Both
  are in `AwaitingStaffAcceptance` with `bill_id IS NULL`.
- **Steps:**
  1. Staff User 1 on Handheld 1 accepts `ORD-10A` at timestamp $t$.
  2. Staff User 2 on Handheld 2 accepts `ORD-10B` at the exact same timestamp $t$.
- **Expected Outcome:**
  - Both transactions serialize via
    `SELECT ... FROM service_contexts WHERE tenant_id = :tenant_id AND outlet_id = :outlet_id AND id = 'Table-6' FOR UPDATE`.
  - Winning transaction creates `TS-06` (`status = 'Open'`) and `BILL-06` (`status = 'Open'`), attaching `ORD-10A`.
  - Second transaction unblocks, detects open `TS-06`, and attaches `ORD-10B` to `BILL-06`.
  - Exactly one `table_session` and one `bill` exist for Table 6.
  - Both orders are `Released`; `BILL-06` total $T = \text{amount}(ORD\text{-}10A) + \text{amount}(ORD\text{-}10B)$.
  - Zero constraint violations or unhandled race errors are returned to staff.

##### Scenario 6: Idempotent Retry of Acceptance Request

- **Context:** Staff taps "Accept" on `ORD-20`. Backend processes request, but network disconnects before client
  receives response.
- **Steps:**
  1. Staff client retries exact same HTTP `POST /staff/orders/ORD-20/accept` with identical `Idempotency-Key`.
- **Expected Outcome:**
  - Backend recognizes `Idempotency-Key` or observes `ORD-20` is already in state `Released` with `bill_id` set.
  - Returns `200 OK` with current order, bill, and session payload.
  - Does **not** create a second session, duplicate bill, or repeat kitchen ticket emission.

##### Scenario 7A: Ordinary Session Settlement and Closure ($N \ge T$), Followed by New Session

- **Context:** Table 4 session `TS-01` (`status = 'Open'`) has fulfilled all items; `BILL-01` total $T = 30,000$ paise.
- **Steps:**
  1. Customer pays 30,000 paise via card/cash ($N = 30,000$, derived status: `Paid`).
  2. Staff taps "Close Table" on POS.
  3. Backend verifies 0 pending orders, all tickets handed over, and $N \ge T$.
  4. Backend transitions `BILL-01.status = 'Closed'`, `TS-01.status = 'Closed'`, and increments Table 4
     `context_generation` from 1 to 2.
  5. Party B sits at Table 4. Scans QR code and places `ORD-30`. Staff accepts `ORD-30`.
- **Expected Outcome:**
  - Because `TS-01` is `Closed`, partial unique index permits new open session.
  - Table session `TS-02` (`status = 'Open'`) and bill `BILL-02` (`status = 'Open'`) are created cleanly for Party B.
  - Party A's old bill `BILL-01` remains immutable and historically preserved.

##### Scenario 7B: Manager-Authorized Walkout Write-Off Closure ($N < T$)

- **Context:** Table 8 session `TS-08` (`status = 'Open'`) has fulfilled and served items; `BILL-08` total $T = 15,000$
  paise. Net payments $N = 0$. Guests walk out without paying.
- **Steps:**
  1. Cashier notices table is abandoned; calls manager.
  2. Manager accesses table on POS, selects "Force Close / Write-Off", and enters mandatory reason `CustomerWalkout`.
  3. Backend verifies 0 pending orders and all tickets handed over.
- **Expected Outcome:** In a single transaction:
  - Bill transitions `BILL-08.status = 'ClosedWrittenOff'`.
  - Recorded fields: `written_off_amount = 15,000`, `authorizer_user_id = manager_id`, `reason = 'CustomerWalkout'`.
  - Gross bill total $T$ remains strictly 15,000 paise (not zeroed out); item lines and tax component records remain
    intact.
  - Table session transitions `TS-08.status = 'Closed'`, recording `closed_at = clock_timestamp()`.
  - `service_contexts.context_generation` increments from 1 to 2, clearing Table 8 for future guests.
  - Tax register preserves output GST records pending CA confirmation of statutory bad-debt treatment.

##### Scenario 8: Guest-Session Association Before and After Table-Session Creation

- **Context:** Table 7 is inactive (`context_generation = 1`).
- **Steps:**
  1. Guest 1 scans QR code. Backend creates guest session `GS-7A` (`context_id = 'Table-7'`, `table_session_id = NULL`,
     `generation = 1`).
  2. Guest 1 submits Order `ORD-71` (`AwaitingStaffAcceptance`).
  3. Staff accepts `ORD-71`, creating `TS-07` (`status = 'Open'`). Transaction updates
     `GS-7A.table_session_id = TS-07.id`.
  4. Guest 2 sits at Table 7 and scans QR code while `TS-07` is open.
- **Expected Outcome:**
  - Guest 2's token `GS-7B` is issued and immediately bound to `TS-07.id` because an open session with matching
    generation exists.
  - Both Guest 1 and Guest 2 can view the shared table bill status.
  - When Table 7 is settled and closed (generation becomes 2), attempts by `GS-7A` or `GS-7B` to place new orders return
    `409 StaleContextGeneration`.

##### Scenario 9: Tenant and Outlet Isolation for Session and Bill Associations

- **Context:** Tenant A (Outlet 1) has open session `TS-A1` and bill `BILL-A1`. Tenant B (Outlet 2) has open session
  `TS-B2`.
- **Steps:**
  1. Staff or malicious actor under Tenant B attempts to call API endpoint to attach an order from Tenant B to
     `BILL-A1`.
  2. Direct database query attempts to execute:
     `UPDATE orders SET bill_id = 'BILL-A1' WHERE tenant_id = 'Tenant-B' AND id = 'ORD-B1';`
- **Expected Outcome:**
  - Database composite foreign key constraint
    `FOREIGN KEY (tenant_id, outlet_id, bill_id) REFERENCES bills(tenant_id, outlet_id, id)` immediately raises
    constraint violation.
  - API endpoint returns `404 Not Found` / `403 Forbidden` due to tenant isolation and RLS scoping
    (`tenant_id = current_setting('app.current_tenant_id')`).
  - Zero cross-tenant data leakage or bill tampering is possible.

---

#### 4. Authority, Dependencies & Cross-Document Analysis

- **PRD v1 Draft vs. Decision Register v0.7 Reconciliation:**
  - In `PRD_v1_Draft.md` §14.3, whether bills were one-per-order or one-per-table session was listed as an open
    question.
  - In `Decision Register v0.7` (§3.3, §5.4, §7.3) and `Blueprint v0.2` (§4), this was resolved into the canonical rule:
    **dine-in uses accumulating table sessions with one bill; counter/takeaway uses one bill per order**. Per Rule §1,
    Decision Register v0.7 governs over the PRD v1 draft.
- **Downstream Unblocking:**
  - Confirmation of SP-03 unblocks the V1 physical schema DDL for `table_sessions`, `bills`, `service_contexts`, and
    `guest_sessions` (Blocker B-08).
  - Unblocks the Fastify domain state engine for dine-in order intake, staff acceptance inbox, and session settlement.
- **Sign-Off Requirement:**
  - Requires explicit Product Owner approval. Marked **`PROPOSED — NOT APPROVED`** pending formal decision record.

---

### SP-04: Order Numbering Format & Business-Day Cutoff

- **References:** Q-034, Q-064, DEC-034, DEC-039, DEC-045, Blocker B-09, Invariant 2, SP-03B, SP-06, M05.
- **Current Status:** **PARTIALLY CONFIRMED (SP-04A Approved by Product Owner on 30 October 2026; SP-04B 04:00
  Business-Day Cutoff & Timezone Policy Remain PROPOSED — NOT APPROVED)**.
- **Product Owner Decision (Decision B — Confirmed 30 October 2026):**
  1. **Sequential Human-Readable Format:** Use sequential human-readable order numbers displayed as `#001`, `#002`,
     `#003`, etc. The format expands naturally beyond three digits (`#1000`+) without rollover or truncation.
  2. **Scoping:** The sequence is scoped per outlet and assigned business date.
  3. **Atomic Allocation at Release:** Allocate the number atomically when staff acceptance transitions an order from
     canonical `AwaitingStaffAcceptance` to `Released`.
  4. **Pre-Release Orders Carry No Number:** A pending order in `AwaitingStaffAcceptance` has no allocated
     human-readable order number (`daily_order_number = NULL`).
  5. **Multi-Channel Consistency:** QR and POS workflows must use the same outlet and business-date numbering sequence
     when the POS workflow is introduced.
  6. **Canonical Lifecycle Invariant:** Canonical persisted order statuses remain strictly: `AwaitingStaffAcceptance`,
     `AwaitingPayment`, `Released`, `Completed`, `Rejected`, `Expired`, `Cancelled`. Alternative statuses such as
     `PendingAcceptance` or `Placed` are prohibited. Kitchen-ticket states (`Preparing`, `Ready`, `HandedOver`) are
     decoupled and not persisted order statuses.
  7. **SP-04B Unresolved Boundary:** The proposed candidate 04:00 outlet-local business-day cutoff remains **unresolved
     / pending review**. Approval of the cutoff, timezone-reset behavior, or unrelated SP-04 proposals is explicitly not
     inferred.
- **Product Owner Decision (Development-Only Business-Date Fallback — Confirmed 30 October 2026):**
  1. **Configured Outlet Timezone:** Each outlet has a configured IANA timezone (`outlets.timezone`).
  2. **Authoritative Server Determination:** At successful staff acceptance, use the authoritative server/database
     acceptance time and the outlet's configured timezone to determine the order's local calendar business date
     (`DATE(clock_timestamp() AT TIME ZONE outlet.timezone)`).
  3. **Development-Only Scope:** This local-calendar-date rule applies only to the first development slice.
  4. **Persisted on Release:** The order's assigned business date is persisted with the released order
     (`orders.business_date`).
  5. **Daily Reset at Local Midnight:** The daily order-number sequence is scoped by tenant, outlet, and assigned
     business date, and resets at local midnight under this development-only rule.
  6. **Atomic Allocation:** Allocate the sequential number atomically with the transition from `AwaitingStaffAcceptance`
     to `Released`, in the same transaction that binds or creates the table session and bill.
  7. **Pending Orders Unassigned:** A pending order has no allocated human-readable order number. Its `business_date`
     and daily sequence number must not be treated as final before acceptance (`business_date = NULL`,
     `daily_order_number = NULL`).
  8. **Sequence Formatting:** Format the assigned sequence as `#001`, `#002`, `#003`, expanding beyond three digits
     without rollover.
  9. **Server Time Only:** Browser/client clocks must not be used to assign the business date.
  10. **Production Boundary Preserved:** The proposed 04:00 production cutoff, production timezone/reset semantics, and
      statutory invoice numbering remain unresolved (SP-04B remains PROPOSED — NOT APPROVED).
- **Remaining Open Decisions in SP-04 (SP-04B):**
  1. Business-day cutoff hour (candidate 04:00 AM vs. alternative) and whether it is globally fixed or configurable per
     outlet.
  2. Operating timezone configuration and date calculation mechanics.
  3. Handling of orders submitted before cutoff but released after cutoff.
- **Why It Matters:** Defines uniqueness constraints on
  `orders(tenant_id, outlet_id, business_date, daily_order_number)`, dictates physical KDS and customer ticket display
  formats, governs counter resets without race conditions during operational service, and directly determines when
  kitchen staff and daily financial reporting roll over to the next service day.
- **Dependencies:** DEC-034 (canonical order numbering), DEC-039 (POS creation as immediate release), DEC-045 (stale
  session invalidation and cutoff rollover), SP-03B (order-to-bill binding on acceptance), SP-06 (release gate
  separation), Migration M05 (`orders`, `order_lines`).

---

#### 1. SP-04A — Human-Readable Order Numbering Analysis

##### Core Architecture Principles:

1. **Unified Customer & Kitchen Identifier:**
   - The human-readable order number is used identically across customer tracking views, printed physical tickets, KDS
     display tiles, and audio/visual pickup callout boards.
   - _Rationale:_ In fast-casual, counter pickup, and dine-in restaurants, staff announce ready orders using
     human-readable numbers (e.g. "Order 42 ready!"). Maintaining different numbers between kitchen and customer screens
     introduces severe cognitive overhead, lookup delays, and misdelivered food.
   - Internal technical tracking continues to use the immutable database primary key (`orders.id UUID`).
2. **Numbering Scope & Reset Frequency:**
   - Scoped strictly to `(tenant_id, outlet_id, business_date)`.
   - Numbering restarts at `1` at the start of each new business day for each physical outlet.
   - Formatted as zero-padded 3-digit strings for visual consistency: `#001`, `#002`, ... `#999`. If daily order volume
     exceeds 999, the counter expands naturally to 4 digits (`#1000`, `#1001`) without truncation or wrapping back to
     `#001`.
3. **Outlet Prefix Evaluation:**
   - **Evaluated:** Prefixes such as `MUM01-#042` vs. Plain `#042`.
   - **Evaluation:** Within an outlet, physical staff and on-premise diners already know what venue they are in. Adding
     an outlet prefix creates unnecessary visual clutter on kitchen display tiles and ticket slips. Plain integer/padded
     numbers (`#042`) provide the cleanest operational callout. Multi-outlet reporting dashboards distinguish venues by
     outlet metadata.
4. **Shared Sequence Across Ordering Channels (QR & POS):**
   - Dine-in QR orders, counter QR orders, and staff POS orders draw from the **exact same sequential counter** for that
     outlet and business date.
   - _Rationale:_ The kitchen pass serves a single combined queue. Independent sequences (e.g. POS starting at 1 and QR
     starting at 1) would produce duplicate "#005" orders simultaneously on the kitchen pass, resulting in wrong
     pickups.

---

##### Allocation Timing by Order Channel & Type

A critical architectural requirement is reconciling number allocation with the order lifecycle states across channels:

- Pre-release QR orders (pending staff review or awaiting payment) must **never** consume kitchen numbers, acquire a
  release timestamp, or lock in an operational business date.
- Unaccepted, expired, rejected, or pre-release cancelled carts must leave the kitchen queue completely gapless, with
  `released_at = NULL`, `business_date = NULL`, and `daily_order_number = NULL`.
- Operational business date and kitchen numbers are allocated **strictly together with `released_at = clock_timestamp()`
  at the moment of kitchen release** (transition to `Released`).

| Order Channel & Workflow                                | Initial State             | Allocation Timing & Transition                                                                 | Database Transaction Scope                                                                                                                                                                    | Pre-Release Expiry / Rejection / Cancellation                                                                                                                               | Post-Release Cancellation                                                  |
| ------------------------------------------------------- | ------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| **1. Staff POS Orders** _(Dine-in or counter)_          | `Released`                | **Immediately at creation** _(Staff creation counts as acceptance under DEC-039)_              | Single atomic creation transaction: insert order, calculate `business_date`, increment counter, set `daily_order_number`, set `released_at = clock_timestamp()`, bind bill, emit outbox event | N/A _(Created directly in `Released` state)_                                                                                                                                | Retains `released_at`, `business_date` & number; KDS tile marked cancelled |
| **2. Dine-In QR Orders** _(Awaiting staff approval)_    | `AwaitingStaffAcceptance` | **At staff acceptance** _(Transition: `AwaitingStaffAcceptance -> Released`)_                  | Acceptance transaction: lock context, bind bill, calculate `business_date`, increment counter, set `daily_order_number`, set `released_at = clock_timestamp()`, emit outbox event             | **Zero numbers consumed.** Transitions to `Rejected`/`Expired`/`Cancelled` with `released_at = NULL`, `business_date = NULL`, and `daily_order_number = NULL`. Gapless.     | Retains `released_at`, `business_date` & number; KDS tile marked cancelled |
| **3. Pay-First Counter QR Orders** _(Awaiting payment)_ | `AwaitingPayment`         | **When payment release gate is satisfied** _(Transition: `AwaitingPayment -> Released`)_       | Payment verification transaction: verify N >= T, calculate `business_date`, increment counter, set `daily_order_number`, set `released_at = clock_timestamp()`, emit outbox event             | **Zero numbers consumed.** Abandoned/expired/cancelled orders transition with `released_at = NULL`, `business_date = NULL`, and `daily_order_number = NULL`.                | Retains `released_at`, `business_date` & number; KDS tile marked cancelled |
| **4. Pay-First QR Orders** _(Authorized ZeroDue)_       | `AwaitingPayment`         | **When ZeroDue authorization gate is satisfied** _(Transition: `AwaitingPayment -> Released`)_ | Authorization transaction: verify authorized voucher/comp, calculate `business_date`, increment counter, set `daily_order_number`, set `released_at = clock_timestamp()`, emit outbox event   | **Zero numbers consumed.** Unauthorized zero-due orders remain pending or expire/cancel with `released_at = NULL`, `business_date = NULL`, and `daily_order_number = NULL`. | Retains `released_at`, `business_date` & number; KDS tile marked cancelled |

---

##### Distinguishing Pre-Release vs. Post-Release Cancellation (`released_at` Marker)

In the canonical order lifecycle (Decision Register v0.7 §5.1), an order can transition to `status = 'Cancelled'` from
three distinct states:

1. `AwaitingStaffAcceptance --> Cancelled` (customer or staff cancels before acceptance).
2. `AwaitingPayment --> Cancelled` (customer cancels before payment is collected and while no hold is active).
3. `Released --> Cancelled` (whole-order cancellation after kitchen dispatch but before ticket handover).

Because the canonical status vocabulary intentionally uses `Cancelled` for all three flows (avoiding artificial status
proliferation), **`status = 'Cancelled'` alone cannot distinguish whether an order was cancelled before or after
release**.

The system resolves this cleanly using the canonical persisted release marker: **`released_at TIMESTAMPTZ NULL`**:

- **Pre-Release Cancellation (`released_at IS NULL`):**
  - The order was cancelled while in `AwaitingStaffAcceptance` or `AwaitingPayment`.
  - It was never dispatched to the kitchen.
  - It holds `released_at IS NULL`, `business_date IS NULL`, and `daily_order_number IS NULL`.
  - Zero numbers are consumed; zero kitchen tickets or print jobs are dispatched.
- **Post-Release Cancellation (`released_at IS NOT NULL`):**
  - The order was released to the kitchen (`released_at` was stamped atomically during the release transaction).
  - Food preparation may have commenced; physical tickets or KDS tiles exist.
  - The order permanently retains its `released_at` timestamp, its assigned `business_date`, and its
    `daily_order_number`.
  - The number is never recycled or reallocated to another order, preserving kitchen auditability and preventing
    physical food collision.

---

##### Three Tiers of Integrity Enforcement

To maintain rock-solid data integrity without conflating architectural responsibilities, the numbering and release
invariant is divided across three distinct layers:

1. **Tier 1: Database Check Constraint (`chk_orders_release_numbering_coherence`)**
   - **Enforcement Scope:** Static row-level data integrity across all 7 canonical order statuses.
   - **Guarantee:**
     - A row in `AwaitingStaffAcceptance`, `AwaitingPayment`, `Rejected`, or `Expired` **cannot** possess a non-null
       `released_at`, `business_date`, or `daily_order_number`.
     - A row in `Released` or `Completed` **cannot** be persisted without all three fields (`released_at`,
       `business_date`, and `daily_order_number`) populated.
     - A row in `Cancelled` is strictly partitioned: if `released_at IS NULL`, both numbering fields must be `NULL`; if
       `released_at IS NOT NULL`, both numbering fields must be `NOT NULL`.
     - Completely prevents partial states (e.g. `business_date` populated without `daily_order_number`, or
       `daily_order_number` populated without `released_at`).
   - **Boundary Limitation:** A CHECK constraint cannot compute values, increment sequences, or prevent illegal workflow
     skips (e.g., updating directly from `AwaitingPayment` to `Completed` if all fields are supplied).

2. **Tier 2: Release Transaction (Atomicity & Monotonic Allocation)**
   - **Enforcement Scope:** Atomic computation and monotonic sequence allocation inside a PostgreSQL ACID transaction.
   - **Guarantee:**
     - Evaluates release gates (staff acceptance, payment `N >= T`, ZeroDue authorization).
     - Authoritatively computes `business_date` using the database clock and outlet timezone/cutoff.
     - Atomically increments `outlet_order_counters` for `(tenant_id, outlet_id, business_date)`.
     - Atomically sets `status = 'Released'`, `released_at = clock_timestamp()`, `business_date = :computed_date`,
       `daily_order_number = :allocated_number`, and binds `bill_id`.
     - Writes the durable `ORDER_RELEASED` outbox event within the exact same commit.
     - Rolls back cleanly on any constraint or business rule violation, ensuring zero orphaned counters or ghost
       numbers.

3. **Tier 3: Application State-Transition Validation (Domain Layer)**
   - **Enforcement Scope:** Lifecycle state machine workflow validation in `services/api/src/domain/`.
   - **Guarantee:**
     - Enforces legal transitions along the state graph (forbids direct jumps such as `AwaitingPayment -> Completed`).
     - Enforces actor authorization (e.g., guest cannot cancel after release; cashier self-void window closed by
       `released_at IS NOT NULL`; manager PIN required for post-release cancellation).
     - Enforces field immutability: once `released_at`, `business_date`, and `daily_order_number` are assigned, domain
       logic blocks any modification to these values.
     - Enforces idempotency: retried release requests return the already-committed order entity without incrementing the
       daily counter.

---

##### Canonical Order Status Set & State-to-Numbering Integrity Matrix

To prevent conceptual conflation between domain layers, API contracts, and database integrity constraints, the system
strictly separates **persisted order lifecycle statuses** from **station ticket states**, **temporary cart states**, and
**colloquial UI labels**:

1. **Vocabulary Categorization & Authority:**
   - **Canonical Persisted Order Statuses (`orders.status`):** Under authoritative Decision Register v0.7 §5.1, the
     `orders` table supports exactly **7** persisted lifecycle statuses:
     - `AwaitingStaffAcceptance` _(Pre-Release Active)_: Dine-in QR order submitted, awaiting staff review.
     - `AwaitingPayment` _(Pre-Release Active)_: Pay-first counter QR order submitted, awaiting payment or hold
       processing.
     - `Released` _(Post-Release Active)_: Order released to kitchen. One or more child station tickets are actively
       being prepared.
     - `Completed` _(Post-Release Fulfilled)_: Fulfillment complete. Derived strictly when all non-cancelled station
       tickets have reached physical handover (`HandedOver`) (DEC-043, §5.3).
     - `Rejected` _(Pre-Release Terminal)_: Staff rejected order prior to acceptance (requires mandatory reason code).
     - `Expired` _(Pre-Release Terminal)_: Order timed out before acceptance or payment gate satisfaction.
     - `Cancelled` _(Terminal Cancellation)_: Permitted whole-order cancellation before release (pre-release) OR
       whole-order cancellation after kitchen dispatch before any handover (post-release). Partitioned deterministically
       by `released_at`.
   - **Kitchen Station Ticket Statuses (`kitchen_tickets.status`):** Under Decision Register v0.7 §5.3, ticket
     preparation proceeds through child station tickets with statuses: `New`, `Preparing`, `Ready`, `HandedOver`, and
     `Cancelled`.
     - _Critical Distinction:_ While tickets are `New`, `Preparing`, or `Ready`, the parent order remains strictly in
       `orders.status = 'Released'`. The `orders` table has no `Preparing` or `Ready` status.
     - Terms like `InPreparation` and `ReadyForHandover` are colloquial UX/KDS display labels for ticket progress,
       **never** persisted values of `orders.status`.
   - **Temporary Cart States (Not Persisted in `orders`):**
     - `Draft`: A client-side cart residing in POS cashier memory or browser localStorage prior to order placement
       (DEC-039, §5.1). POS carts are drafts and do not start an order or expiry clock; they do not hold database
       primary keys and do not exist as rows in `orders`. There is no `orders.status = 'Draft'`.
   - **Operational Events vs. Statuses:**
     - `Accepted`: Staff acceptance is an atomic operational transition event (`AwaitingStaffAcceptance -> Released`)
       that stamps `released_at`, allocates the daily order number, and emits outbox events in a single transaction. It
       is not a persistent order status.

2. **Exhaustive State-to-Numbering Integrity Matrix:**

The following matrix establishes the exact column nullability and invariant rules for every valid persisted order
status:

| Canonical `orders.status`    | Lifecycle Phase          | Permitted `released_at` | Permitted `business_date` | Permitted `daily_order_number` | Cancellation Partitioning | Constraint Branch (`chk_orders_release_numbering_coherence`) |
| ---------------------------- | ------------------------ | ----------------------- | ------------------------- | ------------------------------ | ------------------------- | ------------------------------------------------------------ |
| `AwaitingStaffAcceptance`    | Pre-Release (Active)     | **IS NULL**             | **IS NULL**               | **IS NULL**                    | N/A                       | Branch 1 (Pre-Release)                                       |
| `AwaitingPayment`            | Pre-Release (Active)     | **IS NULL**             | **IS NULL**               | **IS NULL**                    | N/A                       | Branch 1 (Pre-Release)                                       |
| `Rejected`                   | Pre-Release (Terminal)   | **IS NULL**             | **IS NULL**               | **IS NULL**                    | N/A                       | Branch 1 (Pre-Release)                                       |
| `Expired`                    | Pre-Release (Terminal)   | **IS NULL**             | **IS NULL**               | **IS NULL**                    | N/A                       | Branch 1 (Pre-Release)                                       |
| `Released`                   | Post-Release (Active)    | **IS NOT NULL**         | **IS NOT NULL**           | **IS NOT NULL**                | N/A                       | Branch 2 (Post-Release)                                      |
| `Completed`                  | Post-Release (Fulfilled) | **IS NOT NULL**         | **IS NOT NULL**           | **IS NOT NULL**                | N/A                       | Branch 2 (Post-Release)                                      |
| `Cancelled` _(Pre-Release)_  | Pre-Release (Terminal)   | **IS NULL**             | **IS NULL**               | **IS NULL**                    | `released_at IS NULL`     | Branch 3A (Pre-Release Cancel)                               |
| `Cancelled` _(Post-Release)_ | Post-Release (Terminal)  | **IS NOT NULL**         | **IS NOT NULL**           | **IS NOT NULL**                | `released_at IS NOT NULL` | Branch 3B (Post-Release Cancel)                              |

3. **Validation of Constraint Completeness:** The proposed SQL CHECK constraint `chk_orders_release_numbering_coherence`
   covers 100% of these permitted states. Non-canonical strings (`Draft`, `InPreparation`, `ReadyForHandover`,
   `Accepted`) are rejected at the column boundary by
   `chk_orders_status_valid CHECK (status IN ('AwaitingStaffAcceptance', 'AwaitingPayment', 'Released', 'Completed', 'Rejected', 'Expired', 'Cancelled'))`.

---

##### Explicit Distinction: Pre-Release Gapless Behavior vs. Operational Gaps

To maintain complete architectural honesty, the system distinguishes between **guaranteed pre-release gapless behavior**
and **operational gaps that occur under real-world kitchen and hardware conditions**:

1. **Guaranteed Gapless Pre-Release Behavior:**
   - Unaccepted QR orders, rejected orders, and expired or cancelled payment carts never consume a number
     (`orders.daily_order_number` remains `NULL`) and are not bound to an operational business date
     (`orders.business_date` remains `NULL`).
   - The queue of orders entering the kitchen is completely gapless prior to release: if order `#004` is released, and
     two subsequent QR customers abandon checkout, the next released order is guaranteed to receive `#005`. Zero kitchen
     numbers are burned by abandoned drafts.
2. **Operational Gaps Under Real-World Conditions (Numbers Cannot Be Guaranteed Contiguous Forever):**
   - **Post-Release Cancellation:** Once an order is released to the kitchen and assigned `#005` on
     `business_date = 2026-10-25` (`released_at` stamped), food prep may begin immediately. If the customer subsequently
     requests a cancellation or an ingredient runs out, order `#005` transitions to `Cancelled` but **permanently
     retains its assigned `released_at`, `business_date`, and `daily_order_number`**. The next incoming order receives
     `#006`. This creates a visible gap in fulfilled kitchen tickets (`#004`, `#006`), but this gap is mandatory:
     recycling `#005` would cause physical collision with paper tickets already in chefs' hands.
   - **Physical Printer Ambiguity (Hardware Boundaries):** ESC/POS thermal printers operate over raw TCP, USB, or
     Bluetooth connections without distributed transactional memory. A database transaction commit cannot guarantee that
     paper physically emerges from a printer (e.g. printer runs out of paper, network drops TCP ACK after paper is cut).
     Hardware delivery can never be made magic exactly-once by a database transaction alone; ambiguous outcomes are
     handled via dedicated status ledgers and explicit reprint watermarks (`*** REPRINT / POSSIBLE DUPLICATE ***`).

---

##### Concurrency & Safe Number Allocation Strategy (`PROPOSED — NOT APPROVED`)

- _PostgreSQL sequences (`CREATE SEQUENCE`)_ do not easily support dynamic reset per outlet/date and do not roll back on
  transaction failure.
- _Table-level locks on `orders`_ create unacceptable write contention under high load.
- **Recommended Solution — Dedicated Atomic Counter Table:**
  ```sql
  CREATE TABLE outlet_order_counters (
    tenant_id UUID NOT NULL,
    outlet_id UUID NOT NULL,
    business_date DATE NOT NULL,
    last_order_number INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_id, outlet_id, business_date)
  );
  ```
  During order creation (POS) or order release (QR acceptance / payment gate):
  ```sql
  INSERT INTO outlet_order_counters (tenant_id, outlet_id, business_date, last_order_number)
  VALUES ($tenant_id, $outlet_id, $business_date, 1)
  ON CONFLICT (tenant_id, outlet_id, business_date)
  DO UPDATE SET
    last_order_number = outlet_order_counters.last_order_number + 1,
    updated_at = clock_timestamp()
  RETURNING last_order_number;
  ```
- **Benefits:** Row-level atomic locking scoped to `(tenant_id, outlet_id, business_date)`. Extremely fast (<2ms),
  completely eliminates duplicate numbers, avoids locking the main `orders` table, and rolls back cleanly if the
  transaction fails before commit.
- **Retries & Idempotency:** Handled via idempotency key. A retried acceptance or submission request returns the already
  committed order with its existing number; the counter is not incremented.

---

##### KDS Ticket Transaction Boundary & Delivery Reliability (Transactional Outbox Pattern)

It is physically impossible for a database transaction rollback to un-print paper on a thermal printer or retract a
WebSocket message already received by a kitchen screen. Furthermore, generic ESC/POS thermal printers do not possess
transactional memory or receipt deduplication caches; sending an `event_id` in a raw ESC/POS byte stream cannot make
generic hardware idempotent on its own.

To establish technical accuracy and guarantee consistency between database records and kitchen operations, the system
enforces a strict boundary between **database atomicity**, **event delivery**, **KDS application handling**, and
**physical printing**:

1. **System Layer Responsibilities:**
   - **Database Atomicity (PostgreSQL Commit Scope):**
     - Lock and increment `outlet_order_counters` for `(tenant_id, outlet_id, business_date)`.
     - Update `orders` status to `Released`, setting `daily_order_number`, `bill_id`, and
       `released_at = clock_timestamp()`.
     - Insert a durable event into the outbox table (`kds_outbox_events` or `domain_events`) within the same PostgreSQL
       transaction:
       - `event_id UUID DEFAULT gen_random_uuid() PRIMARY KEY`
       - `aggregate_id UUID` (`orders.id`)
       - `event_type TEXT` (`'ORDER_RELEASED'`)
       - `payload JSONB` (contains `tenant_id`, `outlet_id`, `order_id`, `daily_order_number`, `items`, `ticket_lines`)
       - `published_at TIMESTAMPTZ NULL`
     - Commit transaction.
     - _Rollback Guarantee:_ If anything fails before commit (e.g. database foreign-key check, constraint violation,
       network disconnect), the entire transaction aborts. The counter increment rolls back cleanly in Postgres, no
       order number is allocated, and no outbox event is created.
   - **Event Delivery (At-Least-Once Worker):**
     - A background worker polls or listens for unpublished outbox events and dispatches them to kitchen stations over
       WebSockets or local print spoolers.
     - If an acknowledgement is not received within a configured timeout, the worker retries delivery using the **exact
       same immutable `event_id`**.
     - Delivery guarantees are strictly **at-least-once**, not magic exactly-once.
   - **KDS Screen Application Handling (Durable Software Deduplication):**
     - The receiving KDS application software maintains a durable local receipt store (or keys UI state by `order_id` /
       `event_id`).
     - When a duplicate event arrives (e.g. after worker retry or network reconnect), the KDS software recognizes the
       existing `order_id` / `event_id` and acknowledges the message without creating a duplicate kitchen tile or audio
       alert.
   - **Physical ESC/POS Printing (Durable Job Ledger & Ambiguity Handling):**
     - Thermal receipt printers operate over raw TCP sockets, Bluetooth, or USB without standard end-to-end application
       transactional semantics. A network ACK dropped after bytes reach the printer buffer can result in a printed
       ticket without the server knowing it succeeded.
     - If physical printer integration is enabled, the print spooler must track print jobs in a durable
       application-level ledger (e.g. `kds_print_jobs` recording `job_id`, `event_id`, `order_id`,
       `status: Pending | Acknowledged | Ambiguous | Failed`, `attempt_count`, `last_attempt_at`).
     - **Ambiguous Outcome Handling:** If transmission times out or connection drops after bytes are flushed, the job is
       marked `Ambiguous`. If automatic retry is configured or staff initiates a reprint, the re-issued print job
       includes a prominent visual header: `*** REPRINT / POSSIBLE DUPLICATE ***`. This alerts kitchen staff not to
       prepare the meal twice if a previous slip printed before network loss.
     - **Manual Reprinting:** If a printer jams or runs out of paper, staff can click "Reprint Ticket" on the POS/KDS.
       The system issues a new print job referencing the original `order_id` and existing `daily_order_number`, with a
       clear `*** MANUAL REPRINT ***` header, without re-incrementing the daily counter.

---

#### 2. SP-04B — Business-Day Cutoff & Timezone Analysis

##### Operational Cutoff Evaluation:

- **Option 1 (Calendar Midnight Cutoff — 00:00:00):**
  - Evaluates business date strictly as calendar date.
  - _Operational Failure:_ Restaurants, bars, and cafes frequently operate past midnight (e.g. 11:00 PM to 02:00 AM). A
    midnight reset splits dinner service across two different business dates, resets the kitchen order numbers to #001
    in the middle of a busy late-night shift (creating duplicate #001 tickets on the same service), and fractures daily
    sales reports into two calendar days.
- **Option 2 (04:00 AM Cutoff — Candidate Recommendation):**
  - The business day runs from 04:00:00 AM on calendar day D until 03:59:59 AM on calendar day D+1.
  - _Operational Fit:_ Virtually all restaurants and late-night food outlets close before 04:00 AM, while
    breakfast/morning service opens after 06:00 AM. A single continuous evening service shift (e.g. 6:00 PM to 2:30 AM)
    falls entirely within the same business date. Numbers reset during the venue's closed hours.

##### Cutoff Configuration Policy Choice (Product Owner Decision):

The Product Owner must select between two configuration policies for V1:

- **Choice 1: Fixed Global 04:00 AM Cutoff for All Outlets:**
  - Every outlet on the platform operates on a fixed 04:00:00 AM local cutoff.
  - _Pros:_ Zero outlet-level configuration overhead; standardizes platform reporting and analytics across all venues.
  - _Cons:_ Inflexible for 24-hour diners or early-morning bakeries opening at 04:00 AM.
- **Choice 2: Per-Outlet Configurable Cutoff Time (`outlets.business_day_cutoff_time`):**
  - Outlets define their cutoff time via `outlets.business_day_cutoff_time TIME NOT NULL DEFAULT '04:00:00'`.
  - _Pros:_ Flexible for venues with non-standard operating hours (e.g. 24/7 venues setting cutoff to 05:00 AM; morning
    cafes setting cutoff to 02:00 AM).
  - _Cons:_ Requires managing time interval offsets dynamically per outlet in SQL queries.

##### Lifecycle Modeling Evaluation: Release-Assigned Date (Option A) vs. Separate Submission Date (Option B)

A critical schema modeling question arises from the operational reality that an order can be submitted before the
business-day cutoff and released to the kitchen after it:

- If `business_date` were defined as `NOT NULL` at initial order creation, what value does it hold while an order is
  sitting in `AwaitingStaffAcceptance` or `AwaitingPayment` at `03:55 AM`?
- If it holds the submission-time date (`2026-10-24`), but the order is released at `04:05 AM` (belonging to
  `2026-10-25`'s kitchen queue), the field must either be mutated (violating audit immutability) or decoupled from the
  daily numbering counter (breaking the unique constraint `(tenant_id, outlet_id, business_date, daily_order_number)`).

Two architectural options are evaluated:

| Dimension                      | Option A: Release-Assigned Business Date (`business_date DATE NULL`) _(Recommended Proposal)_                                                                                                                                                                                                                                             | Option B: Separate Submission & Release Date Columns                                                                                                    |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Lifecycle & Nullability**    | `business_date` and `daily_order_number` are both `NULL` during pre-release states (`AwaitingStaffAcceptance`, `AwaitingPayment`). Assigned atomically at release alongside `released_at`.                                                                                                                                                | `submitted_business_date DATE NOT NULL` set at creation; separate `release_business_date DATE NULL` assigned at release alongside `daily_order_number`. |
| **Submission Audit**           | Preserved immutably via existing `orders.created_at TIMESTAMPTZ`. Any submission-time reporting derives date from `created_at` at query time.                                                                                                                                                                                             | Explicit column `submitted_business_date DATE NOT NULL`.                                                                                                |
| **Kitchen Queue Coherence**    | `business_date` strictly represents the operational service day that prepared and fulfilled the order. Coherent with `daily_order_number` and `released_at`.                                                                                                                                                                              | Requires staff and reports to distinguish which "business date" applies (order submission vs kitchen fulfillment).                                      |
| **Schema Weight & Redundancy** | Minimal; zero redundant columns. Clear invariant: unreleased orders have no numbering context.                                                                                                                                                                                                                                            | Adds column redundancy since `created_at` already records precise submission moment.                                                                    |
| **Integrity Enforcement**      | Enforced via status-aware SQL check constraint `chk_orders_release_numbering_coherence` tying status, `released_at`, `business_date`, and `daily_order_number` together. Pre-release states strictly require all three to be `NULL`; post-release states require all three to be `NOT NULL`; `Cancelled` is partitioned by `released_at`. | Requires multi-column cross-state constraints across two date fields.                                                                                   |

**Recommendation:** Adopt **Option A (`business_date DATE NULL` assigned at release)** (`PROPOSED — NOT APPROVED`):

- `created_at TIMESTAMPTZ` already captures the exact, immutable customer submission timestamp; a redundant
  submission-date column adds no operational value.
- Pre-release orders have not yet entered the kitchen queue; leaving `released_at = NULL`, `business_date = NULL`, and
  `daily_order_number = NULL` perfectly reflects that unreleased drafts consume zero numbers and belong to no
  operational kitchen service day.
- During the atomic release transaction, the backend calculates `business_date` via the authoritative server clock and
  cutoff policy, assigning `business_date`, `daily_order_number`, `released_at = clock_timestamp()`,
  `status = 'Released'`, and the outbox event in a single database transaction.
- Pre-release expiration, rejection, and pre-release cancellation leave `released_at`, `business_date`, and
  `daily_order_number` permanently `NULL`.
- Post-release cancellation permanently preserves assigned `released_at`, `business_date`, and `daily_order_number` for
  kitchen reconciliation.

##### Authoritative Date Calculation Formula & Allocation-Time Rule:

The business date for an order's numbering sequence is determined **at the exact moment of number allocation (release)**
using the authoritative PostgreSQL database timestamp (`clock_timestamp()`), the outlet's configured IANA timezone
(`outlets.timezone`), and the business-day cutoff offset:

```sql
-- Fixed 04:00 AM Cutoff Formula:
business_date = DATE((clock_timestamp() AT TIME ZONE outlet.timezone) - INTERVAL '4 hours')

-- Parameterized Cutoff Formula (if Choice 2 is approved):
business_date = DATE((clock_timestamp() AT TIME ZONE outlet.timezone) - (outlet.business_day_cutoff_time)::INTERVAL)
```

- **Deterministic Rule for Orders Spanning the Cutoff Boundary:**
  - If an order is submitted at `03:55 AM` (before cutoff) but accepted by staff or paid by customer at `04:05 AM`
    (after cutoff):
    - **Resolution:** The order's `business_date` and `daily_order_number` are both `NULL` upon submission. At **release
      time (`04:05 AM`)**, the release transaction calculates `business_date = 2026-10-25` and allocates
      `daily_order_number` from the new day's counter sequence (e.g. `#001` or `#002`).
    - _Rationale:_ The kitchen queue on the morning shift is working on Sunday's service. If an order released at 04:05
      AM were tagged with Saturday's date, it would carry a stale `#145` ticket from yesterday, causing severe confusion
      on the kitchen pass.
    - The original customer submission timestamp is always preserved immutably in `orders.created_at TIMESTAMPTZ` for
      audit, guest token expiry, and SLA reporting.

##### Outlet Timezone & Daylight Saving Transitions (DST):

- Each outlet stores an explicit IANA timezone string in `outlets.timezone` (e.g. `'Asia/Kolkata'`, `'Asia/Dubai'`,
  `'Europe/London'`).
- India operates on Indian Standard Time (IST, UTC+05:30) with no daylight saving time.
- For international venues, PostgreSQL's native `AT TIME ZONE <iana_string>` handles "spring forward" and "fall back"
  transitions automatically based on the standard timezone database. 04:00 AM is also strategically placed after
  standard 02:00 AM DST shift windows.

##### Open Table Sessions Across Cutoff Boundary (DEC-045 & SP-03):

- If a dine-in table session is opened before cutoff (e.g. 02:30 AM) and continues past 04:00 AM (e.g. until 04:20 AM),
  the table session does **not** get forcibly terminated.
- The session remains open until explicit checkout. Supplementary orders placed and accepted after 04:00 AM attach to
  the existing open session bill (`orders.bill_id = session.bill_id` under SP-03A), while their kitchen display number
  receives the current day's active sequence (`business_date = D+1`, e.g. `#001`).

---

#### 3. Approved Decision for SP-04A & Recommended Default for SP-04B

**Approved Policy for SP-04A (Order Numbering & Channel Allocation — Confirmed 30 Oct 2026):**

- **Format:** Sequential daily integer per outlet starting at `1` each business day, formatted as zero-padded `#001` for
  callouts and tickets (expanding naturally to `#1000`+ without truncation or rollover).
- **Scope:** Scoped strictly to `(tenant_id, outlet_id, business_date)`.
- **Allocation Timing:** Allocated strictly at the release gate transition to `Released` alongside
  `released_at = clock_timestamp()`:
  - Staff POS orders: Allocated immediately at creation (`released_at` stamped).
  - Dine-in QR orders: Allocated at staff acceptance. Pre-acceptance orders have `released_at = NULL`,
    `business_date = NULL`, and `daily_order_number = NULL`.
  - Pay-first QR orders: Allocated upon satisfying payment gate (N >= T) or authorized ZeroDue gate. Pre-payment orders
    have `released_at = NULL`, `business_date = NULL`, and `daily_order_number = NULL`.
- **Pre-Release Ghost Order Elimination:** Expired, rejected, or pre-release cancelled orders never receive an order
  number and consume zero numbers (`released_at`, `business_date`, and `daily_order_number` all remain strictly `NULL`).
  Post-release cancelled orders permanently preserve their assigned `released_at`, `business_date`, and
  `daily_order_number` for kitchen reconciliation and audit.
- **Concurrency & Outbox Delivery:** Atomic upsert on `outlet_order_counters` committed in the same database transaction
  as the order status update (`Released`), `released_at`, `business_date`, `daily_order_number`, and durable KDS outbox
  event.
- **Canonical Persisted Order Statuses Preserved:** Statuses are strictly limited to `AwaitingStaffAcceptance`,
  `AwaitingPayment`, `Released`, `Completed`, `Rejected`, `Expired`, `Cancelled`. No alternative statuses
  (`PendingAcceptance` or `Placed`) are introduced.

**Recommendation for SP-04B (Business-Day Cutoff — PROPOSED — NOT APPROVED):**

- **Cutoff Hour:** `04:00 AM` in the outlet's local IANA timezone (`outlets.timezone`) remains an **open proposal /
  pending review**.
- **Configuration Policy:** Choice 1 (Fixed 04:00 AM default for V1) proposed as initial baseline, pending Product Owner
  confirmation of Choice 1 vs Choice 2.
- **Business Date Lifecycle:** Option A (`business_date DATE NULL` assigned atomically at release alongside
  `daily_order_number` and `released_at`). Pre-release orders hold `NULL`.
- **Calculation Timing:** Calculated at the moment of number allocation (release) via
  `DATE((clock_timestamp() AT TIME ZONE outlet.timezone) - INTERVAL '4 hours')`.
- **Reset Trigger:** The order counter starts at `1` for each distinct `business_date`.

---

#### 4. Acceptance Tests

Before migration `M05` (Orders) is authored, the implementation must satisfy these 19 automated and integration test
scenarios:

1. **Scenario 1: First Order of a Business Date:**
   - First accepted order on business date `2026-10-25` at Outlet A receives `business_date = 2026-10-25` and
     `daily_order_number = 1` (formatted as `#001`), with `released_at` populated.
2. **Scenario 2: Contiguous Sequential Numbering Across QR and POS Channels:**
   - Order 1 placed via POS receives `business_date = 2026-10-25`, `daily_order_number = 1` (`#001`).
   - Order 2 placed via dine-in QR and accepted by staff receives `business_date = 2026-10-25`, `daily_order_number = 2`
     (`#002`).
   - Order 3 placed via counter QR and paid receives `business_date = 2026-10-25`, `daily_order_number = 3` (`#003`).
   - All ordering channels share the exact same contiguous numbering sequence.
3. **Scenario 3: Unpaid Pay-First QR Order Expires Without Consuming a Number:**
   - Customer submits counter QR order at 12:00 PM; initial status is `AwaitingPayment` with `released_at = NULL`,
     `business_date = NULL`, and `daily_order_number = NULL`.
   - Customer abandons cart; payment hold expires at 12:15 PM -> order transitions to `Expired`.
   - All three fields (`released_at`, `business_date`, `daily_order_number`) remain strictly `NULL`. Counter remains at
     `#003`. Zero numbers consumed. Next paying order receives `#004`.
4. **Scenario 4: Valid Payment Satisfies Release Gate and Allocates Number Atomically:**
   - Customer submits pay-first QR order (`AwaitingPayment`, `released_at = NULL`, `business_date = NULL`,
     `daily_order_number = NULL`).
   - Customer completes UPI payment. Transaction verifies N >= T, calculates `business_date = 2026-10-25`, increments
     counter from `#004` to `#005`, transitions order to `Released` with `released_at = clock_timestamp()`,
     `business_date = 2026-10-25`, and `daily_order_number = 5`, and writes outbox event in the same atomic commit.
5. **Scenario 5: Dine-In QR Order Rejected Before Acceptance Consumes Zero Numbers:**
   - Customer submits a dine-in QR order while counter is at `#005`. Order sits in `AwaitingStaffAcceptance` with
     `released_at = NULL`, `business_date = NULL`, and `daily_order_number = NULL`.
   - Staff rejects the order due to sold-out items (`status -> Rejected`).
   - All three fields (`released_at`, `business_date`, `daily_order_number`) remain strictly `NULL`. The next accepted
     order receives `daily_order_number = 6`. No number was burned; pre-release queue remains gapless.
6. **Scenario 6: Order Submitted Before Cutoff, Released After Cutoff:**
   - Dine-in QR order submitted at `03:55 AM IST` on Oct 25 (`created_at = 03:55 AM`, `released_at = NULL`,
     `business_date = NULL`, `daily_order_number = NULL`).
   - Staff accepts order at `04:05 AM IST` on Oct 25.
   - The release transaction calculates `business_date = 2026-10-25` (Sunday service) and assigns counter `#001` from
     Sunday's sequence (`released_at = 04:05 AM`, `business_date = 2026-10-25`, `daily_order_number = 1`). Original
     `created_at` remains `03:55 AM`.
7. **Scenario 7: Concurrent Releases Receive Distinct Sequential Numbers:**
   - Two concurrent order acceptances are submitted simultaneously at the same outlet.
   - The transactions lock the counter row sequentially; one receives `#002` and the other receives `#003` with zero
     duplicate key violations.
8. **Scenario 8: Database Rollback Before Commit Does Not Commit Counter or Outbox Event:**
   - An order release transaction attempts to allocate `#004` and insert an outbox event, but fails on a database
     constraint.
   - Transaction aborts. The next order release receives `#004`. Counter rollback is clean and gapless; zero outbox rows
     persist.
9. **Scenario 9: Idempotent Retries Return Existing Number Without Allocating Second Number:**
   - POS client submits order with idempotency key `IDEM-001`. Order is created and released with `released_at`,
     `business_date = 2026-10-25`, and `daily_order_number = 5` (`#005`).
   - Network glitch drops client connection; POS client retries request with identical `IDEM-001`.
   - Backend recognizes idempotency key and returns the already committed order with its already assigned `released_at`,
     `business_date` (`2026-10-25`), and `daily_order_number` (`5`). Counter is not incremented; next order receives
     `#006`.
10. **Scenario 10: Outlet-Specific Timezone Handling:**
    - Outlet A is configured with timezone `'Asia/Kolkata'` (UTC+05:30); Outlet B is configured with `'Asia/Dubai'`
      (UTC+04:00).
    - When UTC time is `22:45:00 UTC` on Oct 24:
      - Local time in Outlet A is `04:15:00 IST` on Oct 25 (past 04:00 AM cutoff) -> `business_date = 2026-10-25`.
      - Local time in Outlet B is `02:45:00 GST` on Oct 25 (before 04:00 AM cutoff) -> `business_date = 2026-10-24`.
    - Both outlets calculate correct, independent operational business dates matching their respective local operating
      hours.
11. **Scenario 11: Open Dine-In Session Continuing Across Cutoff Boundary:**
    - Dine-in table session `TS-01` is opened at `02:30 AM IST` with initial bill `BILL-01` on business date
      `2026-10-24` (order `#140`).
    - At `04:15 AM IST` (past cutoff), guests order supplementary drinks. Order is accepted by staff.
    - Result: Under confirmed SP-03A, order attaches to the existing `BILL-01` (`orders.bill_id = BILL-01`). However,
      because release occurred after cutoff, the order is assigned `business_date = 2026-10-25` and receives order
      number `#001` from the new business date's kitchen queue. Table session `TS-01` remains `Open`.
12. **Scenario 12: Post-Release Order Cancellation Preserves Number for Kitchen Reconciliation:**
    - Order `#005` is `Released` to kitchen (`released_at` stamped, `business_date = 2026-10-25`,
      `daily_order_number = 5`).
    - 5 minutes later, customer cancels or kitchen runs out of stock.
    - Order transitions `Released -> Cancelled`. Order permanently retains `released_at`, `business_date = 2026-10-25`,
      and `daily_order_number = 5`.
    - KDS emits `ORDER_CANCELLED` outbox event to alert chefs to discard prep. Next order receives `#006`.
13. **Scenario 13: Duplicate KDS Event Delivery and Software Deduplication:**
    - Outbox worker pushes `ORDER_RELEASED` event with `event_id = E-101` and `order_id = O-55` to KDS screen. Network
      ACK drops.
    - Worker retries sending `E-101`.
    - KDS application recognizes `order_id = O-55` / `event_id = E-101` as already received; updates status/confirms
      receipt without rendering a duplicate kitchen tile or sounding a second audio chime.
14. **Scenario 14: ESC/POS Thermal Printer Ambiguity and Reprint Watermarking:**
    - Spooler sends print job for Order `#005` to ESC/POS thermal printer.
    - Printer prints ticket, but Ethernet connection resets before TCP ACK reaches spooler.
    - Application ledger records print job status as `Ambiguous`.
    - If automatic retry or operator re-spool occurs, ticket prints with prominent header
      `*** REPRINT / POSSIBLE DUPLICATE ***`. Counter is not incremented; remains `#005`.
    - If manual reprint is requested after paper jam, ticket prints with `*** MANUAL REPRINT ***` watermark referencing
      existing order `#005`. Counter is untouched; next order receives `#006`.
15. **Scenario 15: Pre-Release Order with Numbering Fields Populated Is Rejected (Negative Test):**
    - Order is in `AwaitingPayment` (or `AwaitingStaffAcceptance`).
    - A faulty handler or direct query attempts to persist `daily_order_number = 1`, `business_date = '2026-10-25'`, or
      `released_at = clock_timestamp()`.
    - Result: Database check constraint `chk_orders_release_numbering_coherence` violates and aborts the transaction. An
      unreleased order cannot acquire numbering fields or a release timestamp.
16. **Scenario 16: Released Order Missing Release Marker or Numbering Fields Is Rejected (Negative Test):**
    - An order transition to `status = 'Released'` (or `'Completed'`) is attempted.
    - The write attempts to set status without supplying all three required fields: `released_at`, `business_date`, and
      `daily_order_number` (e.g., `released_at` is set but `daily_order_number` is left `NULL`).
    - Result: Database check constraint `chk_orders_release_numbering_coherence` violates and rolls back the
      transaction. An order cannot enter or remain in a released/fulfilled state without atomic assignment of all three
      fields.
17. **Scenario 17: Pre-Release Cancellation Preserves NULLs and Consumes Zero Numbers:**
    - Dine-in QR order in `AwaitingStaffAcceptance` or counter QR order in `AwaitingPayment` (`released_at IS NULL`,
      `business_date IS NULL`, `daily_order_number IS NULL`).
    - Guest or staff cancels the order prior to release (`status -> Cancelled`).
    - Result: Order transitions to `Cancelled` with `released_at = NULL`, `business_date = NULL`, and
      `daily_order_number = NULL`. This satisfies the pre-release branch of `chk_orders_release_numbering_coherence`
      (`released_at IS NULL`). Zero numbers are allocated; the daily order counter is never incremented.
18. **Scenario 18: Completed Order Retains Numbering and Release Timestamp:**
    - Order `#005` is in `Released` with station tickets in `Preparing`/`Ready` (`released_at` stamped,
      `business_date = 2026-10-25`, `daily_order_number = 5`).
    - All remaining station tickets reach `HandedOver`. The application updates order status `Released -> Completed`.
    - Result: Order transitions to `Completed`. `released_at`, `business_date`, and `daily_order_number` are retained.
      Attempting to clear any of these fields on a `Completed` row violates `chk_orders_release_numbering_coherence`.
19. **Scenario 19: Non-Canonical Order Statuses Rejected at Schema Boundary (Negative Test):**
    - An external API request or query attempts to insert or update an order with non-canonical status such as `Draft`,
      `InPreparation`, `ReadyForHandover`, or `Accepted`.
    - Result: Database check constraint `chk_orders_status_valid` rejects the write. `Draft` is an unpersisted cart
      state; `Preparing` and `Ready` belong strictly to `kitchen_tickets.status`; and `Accepted` is an operational
      transition event, not a persistent order status.

---

#### 5. Schema and Implementation Dependencies

Implementation of SP-04 establishes critical schema and transactional foundations for migration `M05`:

1. **Migration M05 (`orders`, `order_lines`):**
   - Requires canonical status check constraint:
     ```sql
     status TEXT NOT NULL CHECK (
       status IN ('AwaitingStaffAcceptance', 'AwaitingPayment', 'Released', 'Completed', 'Rejected', 'Expired', 'Cancelled')
     )
     ```
     _(Rejects non-canonical values: `Draft` is an unpersisted cart; `Preparing` and `Ready` belong to
     `kitchen_tickets.status`; `Accepted` is an atomic release transition event)._
   - Requires `released_at TIMESTAMPTZ NULL` (the canonical persisted lifecycle release marker; stamped at moment of
     release, immutable thereafter).
   - Requires `business_date DATE NULL` (Option A proposed: `NULL` while unreleased; assigned atomically upon release).
   - Requires `daily_order_number INTEGER NULL` (Option A proposed: `NULL` while unreleased; assigned atomically upon
     release).
   - Requires state-aware release-numbering coherence check constraint:
     ```sql
     CONSTRAINT chk_orders_release_numbering_coherence CHECK (
       -- 1. Pre-release states (never released to kitchen): release marker and numbering MUST be NULL
       (
         status IN ('AwaitingStaffAcceptance', 'AwaitingPayment', 'Rejected', 'Expired')
         AND released_at IS NULL
         AND business_date IS NULL
         AND daily_order_number IS NULL
       )
       OR
       -- 2. Post-release active and fulfilled states: release marker and numbering MUST be NOT NULL
       (
         status IN ('Released', 'Completed')
         AND released_at IS NOT NULL
         AND business_date IS NOT NULL
         AND daily_order_number IS NOT NULL
       )
       OR
       -- 3. Cancelled orders: partitioned by canonical released_at lifecycle marker
       (
         status = 'Cancelled'
         AND (
           -- 3A. Pre-release cancellation: never released to kitchen, zero numbers consumed
           (
             released_at IS NULL
             AND business_date IS NULL
             AND daily_order_number IS NULL
           )
           OR
           -- 3B. Post-release cancellation: released to kitchen, preserves assigned numbers and release timestamp
           (
             released_at IS NOT NULL
             AND business_date IS NOT NULL
             AND daily_order_number IS NOT NULL
           )
         )
       )
     );
     ```
   - Requires partial unique index:
     ```sql
     CREATE UNIQUE INDEX idx_orders_daily_order_number
     ON orders (tenant_id, outlet_id, business_date, daily_order_number)
     WHERE daily_order_number IS NOT NULL;
     ```
   - **Architectural Boundary Enforcement:**
     - _Database CHECK Constraint:_ Enforces static row-level coherence across all 7 canonical statuses. Prevents
       unreleased rows from acquiring numbering/release timestamps and post-release rows from lacking them.
     - _Atomic Release Transaction:_ Computes `business_date` (server clock + outlet timezone/cutoff), increments
       `outlet_order_counters`, sets `daily_order_number`, sets `released_at = clock_timestamp()`, binds `bill_id`, and
       writes `ORDER_RELEASED` outbox event in one ACID commit.
     - _Application State Machine (`services/api/src/domain/`):_ Enforces legal transition paths along the lifecycle
       state graph, validates gate conditions, enforces actor authorization, guarantees field immutability, and executes
       idempotent retries without allocating redundant numbers.
2. **Counter Table DDL (`outlet_order_counters`):**
   - Requires table `outlet_order_counters` scoped to `(tenant_id, outlet_id, business_date)`.
3. **Outbox Table (`kds_outbox_events` / `domain_events`):**
   - Stores durable release events emitted within the same PostgreSQL transaction as order status updates,
     `released_at`, `business_date`, and `daily_order_number`.
4. **Governance Dependencies:**
   - **Blocker B-09 / Q-034:** Product Owner approval of format `#001`, candidate 04:00 AM cutoff, and Option A
     release-assigned `business_date` lifecycle.
   - **Q-064:** Confirmation of fixed vs per-outlet configurable cutoff policy.

---

## 3. Track 2 — State Machine, Concurrency & Gate Transitions

### SP-05: The ZeroDue Edge Case (`T = 0, N = 0`)

- **References:** Decision Register v0.7 §4 (Context Matrix), §5.1 (Order Lifecycle), §5.5 (Bill Closure & Derived
  Payment Status), §6 (Invariant 5: Payment Gate), Rule §4 (Money & Financial Correctness), Confirmed SP-01, Confirmed
  SP-03 (Table Sessions & Order-to-Bill Binding), SP-04 (Order Numbering), SP-06 (Release Gate Separation), DEC-017 (V1
  Payment Recording Boundary), Q-011 (Goodwill Adjustments), Q-020, Q-021.
- **Current Status:** **PROPOSED FOR PRODUCT OWNER REVIEW — NOT APPROVED** (Open Edge Case).
- **Exact Decisions Required from Product Owner:**
  1. **Core ZeroDue Mathematical Comparison Rule:** Does the naive arithmetic comparison $N \ge T$ (evaluating $0 \ge 0$
     as true) alone permit release when both final adjusted payable total $T = 0$ and net valid payments $N = 0$, or is
     an explicit ZeroDue authorization gate ($E$) strictly required?
  2. **V1 Scope for Promotional Vouchers:** Are promotional marketing vouchers included in V1 pilot scope or deferred?
     If included, what redemption rules (single-use unique codes vs. multi-use campaign limits) and scope restrictions
     (validity windows, outlet restrictions) apply?
  3. **V1 Scope for Staff / Manager Comps:** Are 100% in-store comps supported in V1, which staff roles (`MANAGER` only
     vs. `CASHIER_WITH_COMP_PERMISSION`) are authorized, and must the reason require an approved category enum, a
     non-empty text justification, or both?
  4. **Pending Dine-In QR Order vs. Bill-Adjustment Model (Preserving SP-03):** How is ZeroDue authorization reconciled
     with confirmed SP-03 (where pending dine-in QR orders have `orders.bill_id = NULL` and table sessions/bills are
     created atomically only upon staff acceptance)?
  5. **Mandatory Audit & Ledger Evidence:** What structured audit trail is persisted for authorized ZeroDue releases
     across per-order bills and table-session bills?
  6. **Release Gate & Service Context Lifecycle:** How does ZeroDue gate evaluation interact with pay-first counter
     release, dine-in staff acceptance, order numbering, lifecycle expiry, and idempotent retries?
- **Why It Matters:** In standard computer arithmetic, `0 >= 0` evaluates to true. If $N \ge T$ alone is treated as the
  release gate, any customer client-payload tampering (e.g. submitting items with price 0), corrupt cart calculation, or
  unvalidated voucher parameter would automatically release free food to the kitchen without payment, validation, or
  audit trail. Conversely, completely banning zero-due bills breaks legitimate 100% promotional campaigns, loyalty
  rewards, staff shift meals, and manager goodwill comps.
- **Dependencies:** Confirmed SP-03 (Order-to-bill binding; `orders.bill_id = NULL` for pending dine-in), SP-04 (Order
  numbering at release), SP-06 (Release gate separation), DEC-017 (Counter payment recording boundary).

---

#### 1. SP-05 Mathematical Disambiguation & Evaluation of Options

##### Precise Mathematical Definitions (Rule §4 & Decision Register v0.7 §5.5)

To prevent confusion between pre-discount gross value and final payable amount, all amounts are stored and calculated as
non-negative integer paise (INR × 100) using strictly distinguished notation:

- $G$ = **Gross Item Subtotal** in integer paise. Calculated authoritatively by the backend as $G = \sum (p_i \times
  q_i)$ using database menu prices. Client-supplied item prices or subtotals are untrusted and discarded.
- $X$ = **Applicable Taxes** in integer paise. Calculated authoritatively by the backend based on active tax
  configuration. (Statutory tax details remain pending CA confirmation under B-01 / DEC-028-TAX).
- $A$ = **Authorized Adjustments / Discounts** in integer paise. Derived strictly from a verified authorization source
  (server-validated promotional voucher or authenticated staff comp). Never client-asserted.
- $R$ = **System Round-Off** in integer paise. Automated system round-off computed prior to payment presentation.
- $T$ = **Final Adjusted Billable Total** in integer paise, defined identically to Decision Register v0.7 §5.5:
  $$T = \max(0, G + X - A + R)$$
- $N$ = **Net Valid Payments Recorded** in integer paise. The sum of valid, non-voided payment records minus completed
  refunds: $$N = \sum \text{ValidPayments} - \sum \text{Refunds}$$ Under the confirmed V1 payment boundary (DEC-017),
  payments represent manually recorded cash, external card EDC slips, or external UPI receipts logged by staff.
- $E$ = **ZeroDue Authorization Evidence**. Cryptographic or relational proof authorizing a zero-payable order (e.g.,
  active locked voucher row or authenticated staff comp record with mandatory reason).

##### Options Evaluated:

- **Option A (Naive Arithmetic Evaluation — `N >= T` Alone):**
  - Evaluates `0 >= 0` as true. If $T = 0$ and $N = 0$, the order satisfies the payment release gate immediately.
  - _Failure Mode:_ Catastrophic financial and security risk. A customer manipulating the mobile client payload (setting
    item price to 0), a frontend cart rounding bug, or an unvalidated promo code parameter automatically triggers
    kitchen release for free food without backend verification, staff knowledge, or financial audit trail. Directly
    violates Decision Register v0.7 §5.5 ("the bill is covered when $T > 0, N \ge T$").
- **Option B (Total Zero-Due Prohibition):**
  - The system strictly forbids any bill or order with $T = 0$ from releasing; all orders must require $T > 0$ and $N >
    0$.
  - _Failure Mode:_ Unworkable operational rigidity. Completely prevents legitimate business operations including 100%
    marketing launch vouchers, loyalty reward redemptions, staff shift meals, and manager service-recovery goodwill
    comps.
- **Option C (Explicit ZeroDue Authorization Gate — Recommended Default):**
  - The arithmetic condition $N \ge T$ alone **must never** authorize release when $T = 0$.
  - When $T = 0$ and $N = 0$, the derived payment status is `ZeroDue` (DR v0.7 §5.5). In a pay-first release gate, this
    state satisfies the gate **only if** an explicit backend authorization check (`ZeroDueAuthorized(E) = TRUE`)
    succeeds.
  - The formal release gate rule for pay-first contexts is:
    $$\text{GateSatisfied}_{\text{pay-first}} = (T > 0 \land N \ge T) \lor (T = 0 \land N = 0 \land \text{ZeroDueAuthorized}(E))$$
  - Unauthorized zero-due orders remain held in `AwaitingPayment` or flag `needs_manager_resolution = TRUE`; they never
    release to the kitchen.

##### Comparative Evaluation Matrix:

| Evaluation Dimension                | Option A: Naive Arithmetic (`0 >= 0`)                                | Option B: Total Zero-Due Prohibition        | Option C: Explicit ZeroDue Authorization Gate                                              |
| ----------------------------------- | -------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------ |
| **Security & Tamper Resistance**    | **Vulnerable:** Client tampering or discount bugs auto-release food. | **High:** No zero-total orders permitted.   | **Absolute:** Server calculates all prices; requires cryptographic/database authorization. |
| **Marketing & Promotional Support** | Permitted, but completely unpoliced.                                 | **Blocked:** 100% vouchers cannot be used.  | **Supported:** Server-validated single-use vouchers release cleanly.                       |
| **Manager In-Store Comps**          | Unaudited; any user can trigger.                                     | **Blocked:** Staff cannot comp a bill to 0. | **Audited:** Requires manager credentials and mandatory reason code.                       |
| **Audit & Financial Traceability**  | Zero audit trail; $T=0$ vanishes without explanation.                | N/A (feature prohibited).                   | **Full Ledger:** Stored in adjustment records with voucher ID or staff ID.                 |
| **Alignment with Rule §4 (Money)**  | **Violates:** Client prices could be trusted.                        | Complies, but overly restrictive.           | **Full Compliance:** Authoritative server calculation; integer paise accounting.           |

---

#### 2. Product Owner Decision Choices for V1 Authorization Mechanisms

The Product Owner must select which authorization mechanisms are permitted to produce $T = 0$ in V1:

##### Mechanism 1: Promotional Marketing Vouchers

- **Product Owner Choice 1.1 (V1 Scope):**
  - _Choice 1.1A (Deferred):_ Promotional vouchers are deferred from V1 pilot. ZeroDue authorization in V1 is limited
    strictly to staff/manager in-store comps. (Reduces initial schema complexity).
  - _Choice 1.1B (Supported — Proposal):_ Basic promotional vouchers supported in V1 for customer QR orders.
- **Product Owner Choice 1.2 (Redemption Restrictions if Supported):**
  - _Code Granularity:_ Single-use unique codes (`max_redemptions = 1`) only, or multi-use campaign codes
    (`max_redemptions > 1`)?
  - _Redemption Guard:_ Vouchers must enforce concurrency locks via
    `SELECT ... FROM vouchers WHERE code = :code FOR UPDATE` to serialize redemptions and prevent double-spending.
  - _Open Policy Attributes:_ Expiry date windows (`valid_from`, `valid_until`), outlet-level scoping (`outlet_id`),
    minimum order gross value, and campaign budget caps.
  - _Scope Boundary:_ Do not design a full loyalty engine or dynamic coupon system to solve the ZeroDue edge case. If
    voucher functionality requires separate promotion rules, record as an open dependency.

##### Mechanism 2: In-Store Staff / Manager Comps

- **Product Owner Choice 2.1 (Permitted Roles):**
  - _Choice 2.1A (Manager Only — Recommended):_ Only staff with role `MANAGER` may authorize a 100% comp ($T = 0$).
  - _Choice 2.1B (Cashier with Permission):_ Staff with role `MANAGER` or role `CASHIER` with an explicit flag
    `can_authorize_comps = TRUE`.
- **Product Owner Choice 2.2 (Mandatory Reason Requirement):**
  - _Choice 2.2A (Category Enum Only):_ Staff must select from an approved category enum (`StaffMeal`, `GoodwillComp`,
    `VIPGuest`, `ManagerDiscretion`).
  - _Choice 2.2B (Free Text Only):_ Staff must supply a non-empty text justification.
  - _Choice 2.2C (Both Enum and Non-Empty Text — Recommended):_ Staff must select an approved category enum AND provide
    a non-empty text note (minimum 5 characters) explaining the business justification.
- **Product Owner Choice 2.3 (Comp Scope):**
  - Applies to whole-order comps ($T = 0$) or line-item comps reducing order total.

##### Mandatory Audit & Evidence Fields:

Every authorized ZeroDue release must persist an immutable audit record containing:

1. `tenant_id` and `outlet_id`.
2. `order_id` and (where assigned) `bill_id`.
3. `authorization_source`: `'PromotionalVoucher'` or `'StaffComp'`.
4. `authorizer_staff_id`: `UUID` (mandatory for staff comps, `NULL` for vouchers).
5. `voucher_id`: `UUID` (mandatory for vouchers, `NULL` for staff comps).
6. `reason_category`: Enum (`StaffMeal`, `GoodwillComp`, `VIPGuest`, `ManagerDiscretion`, `PromotionalCampaign`).
7. `reason_text`: Non-empty narrative justification.
8. `authorized_amount_paise`: Integer paise value of the full concession ($A$).
9. `authorized_at`: `TIMESTAMPTZ` recorded at the moment of authorization.

---

#### 3. Resolving the Pending Dine-In Order vs. Bill-Adjustment Dependency (Preserving SP-03)

##### The Architectural Conflict Identified:

Confirmed SP-03 establishes that:

- A pending dine-in QR order waiting for staff acceptance has `orders.bill_id = NULL`.
- A table session and its single bill are created atomically only upon first staff acceptance
  (`POST /staff/orders/:id/accept`).
- ZeroDue authorization or payment cannot bypass mandatory dine-in staff acceptance.
- POS dine-in orders follow the confirmed immediate staff-created order workflow.

The initial SP-05 draft proposed writing ZeroDue authorization directly to `bill_adjustments`. However, if a pending
dine-in QR order has `bill_id = NULL`, writing to `bill_adjustments` before acceptance is impossible without either
creating a premature bill (violating SP-03) or leaving `bill_id` nullable in financial adjustments (compromising
financial data integrity).

##### Evaluated Structural Choices:

- **Choice 1 (Context-Separated Scope — Recommended Default):**
  - **Pay-First Counter / Takeaway QR:** Pre-release ZeroDue authorization applies strictly to pay-first contexts. Here,
    per-order billing applies: the order and its bill are created together at submission (`orders.bill_id = bill.id`),
    so the authorization record writes directly to `bill_adjustments` upon customer voucher validation.
  - **Dine-In Table Sessions:** Dine-in orders are post-pay; the release gate is **Staff Acceptance**, NOT payment
    (`Release gate = Staff acceptance`). Therefore, a 100% comp or promotional voucher is **never a pre-release gate
    check for dine-in kitchen release**. Food releases when staff accepts the order. Financial comps and vouchers for
    dine-in are applied by staff to the **open table session bill** during service or at final bill settlement
    (`POST /bills/:id/adjustments`), where `bill_id` is already valid and persistent.
  - _Integrity Guarantee:_ Strictly preserves SP-03. Zero dine-in session or bill is created before staff acceptance.
    `orders.bill_id = NULL` is preserved unconditionally. No premature financial adjustment records exist.
- **Choice 2 (Staged Order-Level Voucher with Atomic Acceptance Binding):**
  - Customer enters a promotional voucher on the dine-in QR mobile client before order submission.
  - The backend validates and locks the voucher, recording `orders.voucher_id` and staging the discount on the order
    record while `orders.bill_id = NULL`.
  - Upon staff acceptance, the atomic transaction creates the table session and bill, binds `orders.bill_id = bill.id`,
    releases the order to KDS, and inserts the financial adjustment row into `bill_adjustments` referencing the newly
    created `bill_id`.
  - _Trade-off:_ Introduces staging columns on `orders` and requires releasing voucher reservation locks if staff
    rejects or the order expires.
- **Choice 3 (Staff-Only Dine-In Comps):**
  - Customer QR ordering does not support voucher entry for dine-in. All dine-in discounts and comps must be applied by
    staff directly on the POS against the active table session bill.

##### Recommendation:

**Choice 1** is recommended for Product Owner approval. It strictly separates financial settlement from kitchen release,
enforces SP-03's prohibition against premature table sessions or bills, and keeps `bill_adjustments.bill_id` strictly
`NOT NULL`.

---

#### 4. Release-Gate Behavior & Order Lifecycle Invariants

The proposed ZeroDue behavior across all ordering channels preserves canonical lifecycle transitions:

1. **Pay-First Counter / Takeaway QR:**
   - Ordinary valid payment ($T > 0, N \ge T$) satisfies the payment gate.
   - A zero-payable order ($T = 0, N = 0$) satisfies the payment gate **only after** its ZeroDue authorization ($E$) has
     been verified by the backend.
   - Upon gate satisfaction, the single atomic transaction transitions order status `AwaitingPayment -> Released`,
     assigns `released_at = clock_timestamp()`, calculates `business_date`, assigns `daily_order_number`, and emits the
     KDS outbox event.
2. **Dine-In QR:**
   - ZeroDue authorization **never substitutes for staff acceptance**.
   - An order remains in `AwaitingStaffAcceptance` (`bill_id = NULL`, `daily_order_number = NULL`) until explicit staff
     acceptance.
   - Acceptance creates the table session and bill, transitions `AwaitingStaffAcceptance -> Released`, assigns
     `daily_order_number`, and releases to KDS. Comps apply to the session bill.
3. **POS-Created Orders:**
   - Follows the confirmed immediate staff-created order workflow (DEC-039). Authorized staff creation counts as
     immediate acceptance.
   - If created as a 100% comp (e.g. staff shift meal), the POS creation transaction validates manager authorization,
     records the bill adjustment, transitions directly into `Released`, and assigns `daily_order_number`.
4. **Expired or Unresolved Orders:**
   - Unauthorized zero-due orders (e.g. invalid voucher, missing comp permission) must **never** be released merely
     because $0 \ge 0$.
   - The order remains held in `AwaitingPayment` or `AwaitingStaffAcceptance`.
   - If the expiry deadline passes (`clock_timestamp() >= expires_at`), the order transitions strictly to `Expired` (or
     sets `needs_manager_resolution = TRUE` if an unapplied external payment exists). It never transitions to `Released`
     due to elapsed time.
5. **Retries and Concurrency:**
   - Repeated requests with an identical `Idempotency-Key` must return the existing committed order without
     re-incrementing voucher redemptions, creating duplicate `bill_adjustments` rows, or allocating multiple kitchen
     numbers.
   - Concurrent requests attempting to redeem the same single-use voucher serialize on PostgreSQL row locks
     (`FOR UPDATE`). Exactly one transaction succeeds; all subsequent transactions observe
     `times_redeemed >= max_redemptions` and abort with HTTP `409 Conflict (VoucherAlreadyRedeemed)`.

---

#### 5. V1 Payment Boundary Alignment (DEC-017)

Under the confirmed V1 payment boundary (DEC-017, Blueprint v0.2 §4):

- The pilot supports **counter-recorded payment methods only**: manual cash, manually recorded external card-terminal
  payments (EDC slip verification), and manually recorded UPI payments (cashier verifies static QR / soundbox).
- **No online payment gateway is selected or integrated for V1.**
- Automated payment gateway webhooks, external gateway callbacks, and automated provider refund APIs are explicitly
  excluded from V1.
- All payment-gate satisfaction events in pay-first contexts arise from:
  1. Cashier verifying external funds and calling `POST /payments` (satisfying $N \ge T$); OR
  2. The backend validating an authorized ZeroDue settlement ($T = 0, N = 0, \text{ZeroDueAuthorized}(E) =
     \text{TRUE}$).

---

#### 6. Recommended Default for SP-05 (`PROPOSED — NOT APPROVED`)

- **Strict Arithmetic Rule:** Naive arithmetic $N \ge T$ alone **never** authorizes release when $T = 0$ and $N = 0$.
- **Explicit Authorization Gate:** When $T = 0$, satisfying a pay-first release gate strictly requires verified
  authorization evidence ($E$).
- **V1 Scope of Authorization:**
  - _Promotional Vouchers:_ Basic single-use server-validated vouchers locked `FOR UPDATE` in database.
  - _Staff Comps:_ Authenticated staff with role `MANAGER` (or permitted cashier) supplying both an approved category
    enum and non-empty text justification.
- **Dine-In Architecture (Choice 1):** ZeroDue pre-release checks apply strictly to pay-first contexts. Dine-in QR
  orders release strictly on staff acceptance; dine-in comps/vouchers are applied to the active table session bill
  post-acceptance, preserving SP-03 (`orders.bill_id = NULL` while pending).
- **Audit Persistence:** Every ZeroDue authorization persists an immutable audit record with authorizer/voucher ID,
  reason category, text justification, and authorized amount in paise.

---

### SP-06: Release Gate Configuration & Interaction per Service Context

- **References:** Decision Register v0.7 §4 (Release-Gate & Settlement-Timing Matrix), §5.1 (Order Lifecycle), §5.5
  (Bill Closure & Derived Payment Status), §6 (Invariant 5: Payment Gate), Blueprint v0.2 §4, DEC-004, DEC-009 ("No
  automatic release in V1"), DEC-010, DEC-017 (V1 Payment Boundary), DEC-039 (POS Creation as Immediate Release),
  DEC-046 (Pending Order-to-Bill Binding), DEC-053 (Acceptance Inbox Governance), Q-065, Blocker B-08 (Service Context
  Lifecycle), Confirmed SP-01, Confirmed SP-03 (Table Sessions & Order-to-Bill Binding), SP-04 (Order Numbering at
  Release), SP-05 (ZeroDue Authorization).
- **Current Status:** **PROPOSED FOR PRODUCT OWNER REVIEW — NOT APPROVED** (Provisional).
- **Established Canonical Foundations Preserved (Non-Reopenable):**
  1. _Immediate POS Release Workflow (DEC-039):_ Staff-created POS orders initialize directly in `Released`.
  2. _Dine-In Staff Acceptance Gate (DR v0.7 §4, SP-03):_ Dine-in QR orders release strictly upon explicit authenticated
     staff acceptance; pending orders maintain `orders.bill_id = NULL`.
  3. _Payment Separation Invariant:_ Recording a payment or ZeroDue concession against a table session bill settles
     financial liability but never substitutes for or bypasses mandatory staff acceptance.
  4. _Pay-First Release Gate (DR v0.7 §4, DEC-017):_ Counter/takeaway pay-first orders release upon valid recorded
     payment ($N \ge T$ under confirmed V1 manual recording boundary: cash, external EDC, external UPI).
  5. _No Automatic Release (DEC-009):_ Timer-based release and zero-review submission-based release are strictly
     prohibited across all contexts.
  6. _Excluded & Deferred Modes (DR v0.7 §4, DEC-009):_ Mode 5 (Automatic Release) is strictly excluded; Mode 6 (Hybrid
     Pay-First + Staff Review) is deferred from V1.
- **Exact Decisions Required from Product Owner (Genuinely Open Choices):**
  1. **V1 Pilot Scope for Mode 4 (Counter Pay-at-Pickup QR):** Confirm whether Mode 4 is included as an optional outlet
     configuration or deferred from the initial V1 pilot (Choice 6.1A vs. Choice 6.1B).
  2. **Service-Context Policy Resolution Granularity:** Confirm whether release-gate policy is configured at outlet
     level with service-context type overrides (DR v0.7 §3.2) or through granular per-context/table overrides (Choice
     6.2A vs. Choice 6.2B).
  3. **Acceptance Inbox Operational Governance (DEC-053 / Q-065):** Confirm whether staff acceptance of pending dine-in
     QR orders requires mandatory individual order review or if an audited batch-acceptance action is supported for peak
     volume (Choice 6.3A vs. Choice 6.3B).
- **Proposed Mechanics Dependent on SP-05 Approval:**
  - ZeroDue release satisfaction ($T = 0, N = 0$) via promotional vouchers or staff comps is documented herein as a
    release-gate integration point, but all authorization rules, role permissions, and reason taxonomies remain strictly
    conditional on pending SP-05 sign-off.
- **Why It Matters:** Defines core order state machine transitions, prevents kitchen capacity overload, and ensures that
  neither software timers nor financial payments accidentally bypass required human checks or payment security gates.
- **Dependencies:** Confirmed SP-03 (Order lifecycle and bill binding; `orders.bill_id = NULL` for pending dine-in),
  SP-04 (Order numbering allocated strictly upon release), SP-05 (ZeroDue authorization gate — pending), DEC-017 (V1
  manual payment recording boundary), DEC-039 (POS creation as immediate release).

---

#### 1. Resolution of the "No Automatic Order Release" Language Conflict

##### Identified Source Ambiguity

- **Source 1 (Blueprint v0.2 §4 & Decision Register v0.7 §7, DEC-009):**
  - _"Separate release gate from settlement timing; automatic release excluded from v1."_ (Blueprint §4, p. 12; DR v0.7
    §7, DEC-009).
  - In Decision Register v0.7 §4 (Context Matrix), the row for automatic release states:
    `| Any | Automatic release | Any | None | Excluded by user decision |`.
- **Source 2 (Working Notes & Informal Descriptions):**
  - Early drafting language occasionally used informal phrasing such as _"auto-release on payment"_ or _"the order
    automatically releases upon payment"_ (e.g. Next Decision Sprint v1.0 draft §3, PRD Draft §7.2).
- **The Problem:** The phrase "auto-release on payment" superficially contradicts the foundational rule "no automatic
  release in V1".

##### Authoritative Taxonomy of Release Paradigms

To establish complete conceptual and legal clarity, the system strictly distinguishes four release mechanisms:

1. **Submission-Based Release (Strictly Excluded from V1):**
   - An order enters `Released` immediately upon customer submission on a mobile device without requiring staff review,
     payment, or voucher verification.
   - _Governance Status:_ **STRICTLY EXCLUDED** by user decision (DR v0.7 §4). Allows unpoliced kitchen queue flooding
     and unpaid food preparation.
2. **Timer-Based Release (Strictly Excluded from V1):**
   - An order enters `Released` automatically because a timer expired or a background worker executed a scheduled sweep.
   - _Governance Status:_ **STRICTLY PROHIBITED** (DEC-009, Blueprint §4). Expiry transitions orders to `Expired`, never
     to `Released`.
3. **Event-Driven Gate Satisfaction (Confirmed for Pay-First Contexts):**
   - In contexts where `Release gate = Payment recorded`, an order initializes in `AwaitingPayment`.
   - The order transitions to `Released` if and only if an explicit, audited business event occurs: a valid payment
     satisfying $N \ge T$ is recorded by staff under DEC-017, OR a verified ZeroDue authorization satisfies the gate
     under proposed SP-05.
   - _Governance Status:_ **CONFIRMED ARCHITECTURE** (DR v0.7 §4). This is event-driven gate satisfaction, not
     "automatic release."
4. **Staff-Authorized Release (Confirmed for Staff-Gated Contexts):**
   - In contexts where `Release gate = Staff acceptance`, an order initializes in `AwaitingStaffAcceptance`.
   - The order transitions to `Released` if and only if an authorized staff member explicitly executes
     `POST /staff/orders/:id/accept` (or creates the order on POS under DEC-039).
   - _Governance Status:_ **CONFIRMED ARCHITECTURE** (SP-03, DR v0.7 §4).

---

#### 2. Reconciled Service-Context Release Gate Matrix

The following unified matrix defines the operational release rules across all candidate service-context modes in the
ASSO QR Order platform:

| Service-Context Mode                                           | V1 Inclusion Status                                           | Initial Persisted Order Status | Required Release Gate                                                                                                   | Authorized Transition to `Released`   | Can Payment Substitute for Staff Acceptance?                                                         | Is ZeroDue Authorization Applicable?                                                                                               | Triggering Release Event & Kitchen Number Allocation                                                                                                                                                                                                                     |
| -------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------ | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **1. Staff POS Orders** _(Dine-in or counter)_                 | **Confirmed / Active** (DEC-039)                              | `Released`                     | **Staff Creation** _(Creation counts as immediate acceptance)_                                                          | Direct creation into `Released`       | N/A _(Created and authorized by staff)_                                                              | **Proposed Conditional** _(Subject to SP-05 approval; staff meal / 100% comp validated at creation)_                               | **Atomic POS Creation Transaction:** Validates stock/availability, computes `business_date`, assigns `daily_order_number`, sets `released_at`, and writes KDS outbox event.                                                                                              |
| **2. Dine-In QR Orders** _(Post-pay table session)_            | **Confirmed / Active** (SP-03A/B, DR v0.7 §4)                 | `AwaitingStaffAcceptance`      | **Staff Acceptance** _(Explicit staff review on POS/handheld)_                                                          | `AwaitingStaffAcceptance -> Released` | **NO.** Recording payment on session bill settles liability but **NEVER** bypasses staff acceptance. | **No at release.** _(Comps and vouchers apply to session bill post-acceptance/settlement, subject to pending SP-05)_               | **Atomic Staff Acceptance Transaction:** Staff calls `POST /staff/orders/:id/accept`; atomically gets/creates session and bill, binds order, assigns `daily_order_number`, sets `released_at`, and writes KDS event.                                                     |
| **3. Pay-First Counter / Takeaway QR Orders**                  | **Confirmed / Active** (DR v0.7 §4, DEC-017)                  | `AwaitingPayment`              | **Payment Recorded** (`N >= T` valid payment per DEC-017) **OR Authorized ZeroDue** _(Proposed — conditional on SP-05)_ | `AwaitingPayment -> Released`         | N/A _(Payment is the configured release gate)_                                                       | **Proposed Conditional** _(Subject to SP-05 approval; server-validated promotional voucher or staff comp satisfies gate when T=0)_ | **Atomic Payment / Proposed ZeroDue Confirmation Transaction:** Staff records cash/EDC/UPI via `POST /staff/payments` under DEC-017 (or backend validates voucher if SP-05 approved); atomically assigns `daily_order_number`, sets `released_at`, and writes KDS event. |
| **4. Counter Pay-at-Pickup QR Orders** _(Pay before handover)_ | **Provisional V1 Alternative — Open Choice 6.1** (DR v0.7 §4) | `AwaitingStaffAcceptance`      | **Staff Acceptance** _(Settlement timing: Before Handover)_                                                             | `AwaitingStaffAcceptance -> Released` | **NO.** Handover blocked until paid, but kitchen release requires staff acceptance.                  | **At settlement only** _(Subject to pending SP-05; comps/vouchers apply before handover, not as kitchen release gate)_             | **Atomic Staff Acceptance Transaction:** Staff accepts pending takeaway order; assigns `daily_order_number` and releases to KDS; handover blocked until paid.                                                                                                            |
| **5. Timer-Based or Submission-Based Auto-Release**            | **STRICTLY EXCLUDED** (DEC-009, DR v0.7 §4)                   | N/A                            | None _(Elapsed time or zero-review submission)_                                                                         | **Forbidden**                         | N/A                                                                                                  | N/A                                                                                                                                | **Forbidden.** No transaction or background worker may transition an order to `Released` without explicit gate satisfaction.                                                                                                                                             |
| **6. Hybrid Contexts** _(Pay-First + Staff Review)_            | **DEFERRED FROM V1** (DR v0.7 §4)                             | `AwaitingPayment`              | **Two-Step Gate:** Both Valid Payment AND Staff Acceptance                                                              | Requires dual confirmation            | **NO.** Requires both gates satisfied sequentially                                                   | **Deferred** _(Proposed voucher satisfies payment step under SP-05; staff acceptance still required)_                              | Deferred. Complex two-stage state machine (`AwaitingPayment -> AwaitingStaffAcceptance -> Released`) excluded from pilot.                                                                                                                                                |

---

#### 3. Product Owner Decision Boundaries (Established Rules vs. Open Choices)

##### Established Canonical Rules (Confirmed — Non-Reopenable in SP-06):

1. **Immediate POS Authorization (DEC-039):** POS orders created by staff initialize directly in `Released`. No customer
   submission gate or software timer is involved.
2. **Dine-In Staff Acceptance Gate (DR v0.7 §4, SP-03):** QR dine-in orders require explicit staff acceptance. Payment
   recorded on a session bill settles financial balance but never releases food to the kitchen.
3. **Pending Dine-In Bill Binding (SP-03B):** A pending dine-in QR order has `orders.bill_id = NULL`. The table session
   and single bill are created atomically upon first staff acceptance.
4. **Pay-First Release Gate (DR v0.7 §4, DEC-017):** Counter/takeaway pay-first release occurs strictly upon the event
   `PaymentRecorded (N >= T)` under confirmed V1 manual recording methods (cash, external EDC, external UPI).
5. **No Automatic Release (DEC-009):** Timer-based auto-release and submission-based zero-review release are strictly
   excluded from the platform.
6. **V1 Payment Recording Boundary (DEC-017):** Payments are recorded manually by staff (cash, external card EDC slip,
   external UPI static QR / soundbox). No online payment gateway is selected for V1.
7. **Excluded & Deferred Modes (DR v0.7 §4, DEC-009):** Mode 5 (Automatic / Submission-Based Release) is strictly
   excluded; Mode 6 (Hybrid Pay-First + Staff Review) is deferred from V1.

##### Proposed Mechanics Dependent on SP-05 Approval (Conditional — Not Approved in SP-06):

- **ZeroDue Release Satisfaction:** The mechanism by which a server-validated promotional voucher or staff comp
  satisfies the pay-first release gate when $T = 0, N = 0$ is conditional upon Product Owner sign-off on SP-05.
  Documenting the release-gate interaction in SP-06 preserves architectural alignment without approving voucher scope,
  staff comp permissions, or reason-code taxonomy.

##### Product Owner Choices Genuinely Open:

- **Product Owner Choice 6.1: V1 Pilot Scope for Mode 4 (Counter Pay-at-Pickup QR):**
  - _Choice 6.1A (Deferred — Recommended Default):_ Defer Mode 4 from the V1 pilot. V1 counter/takeaway ordering is
    restricted to Mode 3 (Pay-First). (Simplifies operational training and eliminates the risk of uncollected food).
  - _Choice 6.1B (Supported as Optional Context):_ Enable Mode 4 as an optional outlet-level configuration for takeaway
    orders where customers pay at the physical pickup counter before handover.
- **Product Owner Choice 6.2: Service-Context Policy Resolution Granularity:**
  - _Choice 6.2A (Outlet Default + Service-Context Type Override — Recommended Default per DR v0.7 §3.2):_ Outlets
    configure default policies, with overrides assigned by service-context type (e.g. all dine-in tables share Mode 2;
    all takeaway QR share Mode 3). Physical tables inherit the context-type policy.
  - _Choice 6.2B (Granular Per-Context Table Overrides):_ Individual tables or seats can override the release gate
    independently. (Deferred due to configuration complexity).
- **Product Owner Choice 6.3: Acceptance Inbox Operational Governance (DEC-053 / Q-065):**
  - _Choice 6.3A (Individual Review Mandatory — Recommended Default):_ Staff must review and accept each pending dine-in
    QR order individually.
  - _Choice 6.3B (Batch Acceptance Supported):_ Staff POS interface includes an audited "Batch Accept All Pending"
    action for high-volume periods.

---

#### 4. Cross-Decision Integration: SP-04 Numbering & SP-05 ZeroDue

SP-06 governs the release trigger, coordinating directly with confirmed numbering and edge-case decisions without
duplicating or altering their rules:

##### SP-04 Numbering & Lifecycle Invariant Integration:

- **Allocation Strictly at Release:** The outlet daily sequence counter is incremented, and `daily_order_number`,
  `business_date` (evaluated at release timestamp using outlet timezone and 04:00 cutoff policy), and `released_at` are
  persisted **exclusively in the atomic release transaction**.
- **Pre-Release Nullability:** Orders in `AwaitingStaffAcceptance`, `AwaitingPayment`, `Rejected`, `Expired`, or
  pre-release `Cancelled` have `daily_order_number = NULL` and `released_at = NULL`.
- **Pre-Release Terminal Zero-Consumption:** Orders that are rejected, expired, or cancelled prior to release consume
  **zero** daily order numbers and leave no gaps in sequence numbers.
- **Post-Release Cancellation Preservation:** If an order is cancelled after release (e.g., kitchen stock depletion
  before handover), it transitions `Released -> Cancelled`. The assigned `daily_order_number`, `business_date`, and
  `released_at` **remain permanently attached** to the order record for financial and kitchen auditability.

##### SP-05 ZeroDue Gate Integration (Proposed — Conditional on SP-05 Approval):

- **Pay-First Satisfaction:** In Mode 3 (Pay-First Counter), if SP-05 is approved, satisfying the release gate requires:
  $$\text{GateSatisfied}_{\text{pay-first}} = (T > 0 \land N \ge T) \lor (T = 0 \land N = 0 \land \text{ZeroDueAuthorized}(E))$$
- **Dine-In Isolation:** A ZeroDue authorization or advance payment recorded on a dine-in table session bill satisfies
  financial liability but **never** satisfies or bypasses the dine-in release gate (`Release gate = Staff acceptance`).
- **Idempotent Release Retries:** Retried release commands with an identical `Idempotency-Key` return the committed
  order representation without re-allocating a daily order number, duplicating voucher redemptions, or creating second
  KDS tickets.
- **Tax Governance Separation:** Applicable tax treatment ($X$) on concessions remains governed by CA confirmation under
  B-01 / DEC-028-TAX; release gate mechanics operate solely on integer paise totals without inferring GST statutory
  rules.

---

#### 5. Recommended Default for SP-06 (`PROPOSED — NOT APPROVED`)

- **V1 Pilot Scope:** Confined strictly to **Mode 1 (Staff POS Orders)**, **Mode 2 (Dine-In QR Orders)**, and **Mode 3
  (Pay-First Counter / Takeaway QR Orders)**. Mode 4 (Pay-at-Pickup) is deferred from initial pilot (Choice 6.1A); Mode
  5 (Auto-Release) is strictly excluded; Mode 6 (Hybrid) is deferred.
- **Release Gate Semantics:**
  - Pay-first orders release upon explicit business event: confirmed payment ($N \ge T$) per DEC-017, or conditionally
    upon authorized ZeroDue ($T = 0, N = 0$) if SP-05 is approved.
  - Dine-in orders release strictly upon explicit authenticated staff acceptance. Payment on a dine-in bill never
    releases food.
  - POS orders release immediately upon authorized staff creation under DEC-039.
- **Policy Granularity:** Configured at outlet level with service-context type overrides (Choice 6.2A per DR v0.7 §3.2).
  Table-level overrides deferred.
- **Acceptance Inbox Governance:** Mandatory individual review per pending dine-in QR order (Choice 6.3A). Batch
  acceptance deferred unless explicitly approved.
- **Numbering Invariant:** Sequence numbering strictly allocated at the moment of transition into `Released` per SP-04.

---

#### 6. Interlocking Acceptance Tests for SP-05 and SP-06

Before migrations `M04` (Bills) and `M05` (Orders) are authored, the implementation must satisfy these 12 automated and
integration test scenarios, verified against canonical persisted order statuses (`AwaitingStaffAcceptance`,
`AwaitingPayment`, `Released`, `Rejected`, `Cancelled`, `Expired`, `Completed`) and the confirmed V1 manual payment
recording boundary:

1. **Scenario 1: Staff POS Creation Follows Authorized POS Release Workflow (Requirement 1):**
   - Staff member on POS terminal creates an order for Dine-In or Counter.
   - Under DEC-039, staff creation counts as immediate operational acceptance.
   - Order initializes directly in status `Released`.
   - The single creation transaction computes `business_date`, increments the daily sequence counter, assigns
     `daily_order_number = #001`, sets `released_at = clock_timestamp()`, and commits a row to `kds_outbox_events`.
   - Confirms that POS release does not involve a software timer, background job, or customer submission gate.
2. **Scenario 2: Dine-In QR Order Remains `AwaitingStaffAcceptance` Until Staff Accepts (Requirement 2):**
   - Guest scans Table 4 QR code and submits a dine-in order.
   - Order initializes in status `AwaitingStaffAcceptance` with `orders.bill_id = NULL`, `daily_order_number = NULL`,
     and `released_at = NULL`.
   - Polling and client sweeps observe that the order remains strictly in `AwaitingStaffAcceptance`. It never
     transitions to `Released` upon submission or due to background workers.
   - Authorized staff calls `POST /staff/orders/:id/accept`. The backend executes the atomic acceptance transaction,
     transitions status `AwaitingStaffAcceptance -> Released`, assigns `daily_order_number = #002`, sets `released_at`,
     and emits the KDS outbox event.
3. **Scenario 3: Recording Payment on Dine-In Session Bill Never Releases Unaccepted Order (Requirement 3):**
   - Table 5 has an active table session and bill. Dine-in QR order `ORD-101` is submitted and sits in
     `AwaitingStaffAcceptance` (`bill_id = NULL`).
   - Guest or cashier records an advance cash or UPI payment against Table 5's active session bill
     (`POST /staff/payments`).
   - Bill ledger updates to record $N > 0$, but order `ORD-101` status remains strictly in `AwaitingStaffAcceptance`.
   - Zero kitchen tickets or outbox events are generated for `ORD-101` until staff explicitly executes
     `POST /staff/orders/ORD-101/accept`.
4. **Scenario 4: Pending Dine-In QR Order Has `orders.bill_id = NULL` and Creates No Premature Session/Bill (Requirement
   4):**
   - Guest scans Table 2 QR code and submits first dine-in order `ORD-102`.
   - Under confirmed SP-03, `ORD-102` is persisted with `orders.bill_id = NULL` and
     `orders.status = 'AwaitingStaffAcceptance'`.
   - Database verification confirms: exactly zero rows exist in `table_sessions` for Table 2, and zero rows exist in
     `bills` for Table 2.
   - Table session and single bill are created atomically only when staff explicitly accepts `ORD-102`.
5. **Scenario 5: Valid Recorded Payment Satisfies Configured Pay-First Gate Only in Enabled Context (Requirement 5):**
   - In Takeaway Pay-First context (Mode 3): Customer submits order ($T = 25,000$ paise); initializes in
     `AwaitingPayment`.
   - Cashier records valid UPI payment of 25,000 paise via `POST /staff/payments` (satisfying $N \ge T$).
   - Single atomic transaction transitions order status `AwaitingPayment -> Released`, assigns
     `daily_order_number = #003`, sets `released_at`, and writes KDS outbox event.
   - In an unenabled or incompatible context (e.g. Table Dine-In Mode 2), submitting a payment record directly against a
     pending QR order fails validation, as dine-in orders require staff acceptance.
6. **Scenario 6: Unauthorized ZeroDue Order Does Not Release Merely Because `0 >= 0` (Requirement 6):**
   - Customer submits a takeaway order where line items or unapproved client discounts yield $T = 0, N = 0$, but no
     valid voucher or comp evidence ($E$) is attached.
   - Backend evaluates release condition: $(T > 0 \land N \ge T) \lor (T = 0 \land N = 0 \land
     \text{ZeroDueAuthorized}(E))$.
   - Because `ZeroDueAuthorized(E)` evaluates to `FALSE`, release is strictly denied. Order is rejected at submission or
     remains held in `AwaitingPayment`.
   - Zero daily order numbers are allocated (`daily_order_number = NULL`), `released_at` remains `NULL`, and zero rows
     are inserted into `kds_outbox_events`.
7. **Scenario 7: Authorized ZeroDue Event Cannot Bypass Dine-In Staff Acceptance (Requirement 7):**
   - Customer at Table 6 asserts a promotional voucher, or cashier prepares a 100% comp for Table 6.
   - Dine-in QR order `ORD-103` sits in `AwaitingStaffAcceptance`.
   - The ZeroDue action settles financial liability on the session bill but does **not** trigger order release.
   - `ORD-103` remains strictly in `AwaitingStaffAcceptance` until authorized staff explicitly accepts it.
8. **Scenario 8: Unpaid Order Cannot Release Due Solely to Elapsed Time (Requirement 8):**
   - A pay-first order sits in `AwaitingPayment` (or dine-in order in `AwaitingStaffAcceptance`) without payment, comp,
     or staff acceptance.
   - Expiry deadline passes (`clock_timestamp() >= expires_at`). The backend database-time check executes.
   - Order transitions strictly to `Expired` (or remains suspended if `needs_manager_resolution = TRUE`). It **never**
     auto-releases to the kitchen due to elapsed time or naive $0 \ge 0$ arithmetic.
9. **Scenario 9: Duplicate Requests Cannot Produce Duplicate Releases, Numbers, or Outbox Events (Requirement 9):**
   - Client or staff POS retries release or payment command with identical `Idempotency-Key` for Takeaway Order
     `ORD-104`.
   - Backend detects `ORD-104` is already `Released` with `daily_order_number = #004`.
   - Returns cached `200 OK` with existing order payload without allocating a second kitchen number, re-incrementing
     sequence counters, or inserting duplicate `kds_outbox_events` rows.
10. **Scenario 10: Orders That Fail or Expire Before Release Do Not Consume Kitchen Numbers (Requirement 10):**
    - Order A in `AwaitingStaffAcceptance` is rejected by staff (`status = 'Rejected'`).
    - Order B in `AwaitingPayment` reaches deadline without payment (`status = 'Expired'`).
    - Order C in `AwaitingStaffAcceptance` is cancelled by customer before review (`status = 'Cancelled'`).
    - Database verification: All three orders retain `daily_order_number = NULL`, `business_date = NULL`, and
      `released_at = NULL`. The daily sequence counter remains unincremented; zero sequence numbers are consumed.
11. **Scenario 11: Post-Release Cancellation Preserves Assigned Order Number Under SP-04 Invariant (Requirement 11):**
    - Order `ORD-105` is accepted/released to the kitchen, assigned `daily_order_number = 5`,
      `business_date = 2026-10-25`, and `released_at = 14:30:00 UTC`.
    - Due to kitchen equipment failure, staff cancels the order before any ticket handover.
    - Status transitions `Released -> Cancelled`.
    - Verification: `daily_order_number = 5`, `business_date = 2026-10-25`, and `released_at = 14:30:00 UTC` **remain
      permanently preserved** on the order row. Cancellation outbox event is emitted to KDS. Sequence number `#005` is
      not recycled.
12. **Scenario 12: Deferred Service-Context Modes Cannot Be Activated by Configuration (Requirement 12):**
    - Tenant admin attempts to configure an outlet service context with `release_gate = 'automatic'` (Mode 5) or
      `release_gate = 'payment_and_staff_acceptance'` (Mode 6).
    - Backend configuration validator rejects the payload with HTTP
      `422 Unprocessable Entity (UnsupportedServiceContextMode)`.
    - The database enforces permitted configuration values; only active V1 modes (Modes 1, 2, 3, and provisional Mode 4
      if approved) can be assigned.

---

### SP-07: Payment Holds, Partial Payments & `needs_manager_resolution` Protocol

- **References:** Decision Register v0.7 §4 (Release-Gate & Settlement-Timing Matrix), §5.1 (Order Lifecycle), §5.5
  (Bill Closure & Derived Payment Status), §6 (Invariant 1: Expiry vs Accept/Reject/Cancel, Invariant 5: Payment Gate,
  Invariant 10: Hold + Partial Payment), Blueprint v0.2 §4, Q-020, Q-021, DEC-016, DEC-017 (V1 Payment Recording
  Boundary), DEC-038 (Payment Hold Constraints), DEC-048 (Hold as Expiry Condition), DEC-063 (Partial Payment Resolution
  Protocol), KG-02 (Canonical Expiry Invariant), KG-06 (Manager Resolution Protocol), Blocker B-07 (Payment Exceptions &
  Operational Controls), Phase 1 Tracker (KG-02), Confirmed SP-01, Confirmed SP-03 (Table Sessions & Order-to-Bill
  Binding), Confirmed SP-06 (Release Gate Separation), SP-04 (Order Numbering at Release), SP-05 (ZeroDue
  Authorization), SP-08 (Late Payment Handling).
- **Current Status:** **PROPOSED FOR PRODUCT OWNER REVIEW — NOT APPROVED** (Provisional).
- **Established Canonical Foundations Preserved (Non-Reopenable):**
  1. _Manual Counter Payment Boundary (DEC-017, Blueprint v0.2 §4):_ Approved V1 payment scope is strictly limited to
     manual counter-recorded methods: physical cash, manually logged external EDC card terminal slips, and
     cashier-verified static UPI payments. No online gateway is integrated; automated provider callbacks, payment
     intents, and automated API refunds are out of scope.
  2. _Canonical Expiry Invariant (KG-02, Invariant 1):_ Order expiry evaluation is strictly server-authoritative and
     database-time evaluated via the scalar `GREATEST` expression
     `clock_timestamp() >= GREATEST(expires_at, COALESCE(hold_until, expires_at))`. Auto-expiry is unconditionally
     suspended while `needs_manager_resolution = TRUE`.
  3. _Release Gate Preservation (DR v0.7 §4, Confirmed SP-06):_ Resolving a payment exception satisfies payment release
     gates in pay-first contexts, but **never** substitutes for or bypasses explicit staff acceptance in dine-in
     contexts.
  4. _Order-to-Bill Binding Separation (Confirmed SP-03B):_ Pending, unaccepted dine-in QR orders maintain
     `orders.bill_id = NULL`. Unaccepted orders must not be assigned to provisional bills or inherit bill-level payment
     dispute flags.
  5. _Terminal Order Immutability:_ Orders in terminal states (`Expired`, `Cancelled`, `Rejected`) cannot be
     resurrected, reopened, or released to the kitchen by payment events.
- **Exact Decisions Required from Product Owner (Genuinely Open Choices):**
  1. **Choice 7.1: Payment Hold Utility & V1 Scope:** Confirm whether V1 supports a separate payment-hold mechanism
     under the manual counter payment boundary:
     - _Option 7.1A (No Holds in V1):_ Defer payment holds entirely. Rely solely on baseline expiry deadlines
       (`expires_at`, candidate 15 min for pay-first) and standard manual payment recording.
     - _Option 7.1B (Limited In-Progress Operational Hold — Recommended Default):_ Enable an authorized cashier action
       on POS to grant a brief extension (candidate: 3 minutes) strictly while an in-person customer payment is actively
       in progress at the counter.
     - _Option 7.1C (Broader Configurable Hold):_ Support broader hold scenarios (e.g. phone reservations, curbside)
       with custom roles and expiry limits.
  2. **Choice 7.2: Hold Duration, Maximum Extension Cap & Baseline Expiry Deadlines:**
     - Confirm candidate timing parameters: initial hold duration (candidate: 3 minutes), maximum extension cap beyond
       original deadline (candidate: 10 minutes), baseline pay-first order deadline (candidate: 15 minutes), baseline
       dine-in staff-acceptance deadline (candidate: 10 minutes).
     - Confirm hold trigger rule: whether holds are restricted to orders near expiry
       (`clock_timestamp() > expires_at - INTERVAL '3 minutes'`) or permitted anytime prior to expiry with earlier holds
       acting as non-extending operational markers.
  3. **Choice 7.3: Permitted Partial-Payment Resolution Actions in V1:** Confirm the approved operational actions when
     received money is less than final payable total ($0 < N < T$):
     - _Pay-First Counter Context:_ Collect remaining funds ($T - N$) to release order; cancel order and stage manual
       refund; or apply manager discretionary incremental shortfall concession ($\Delta A$) under SP-05.
     - _Dine-In Session Bill Context:_ Collect balance on session bill; record staged refund on session bill; or apply
       manager incremental shortfall concession ($\Delta A$) on session bill. Unaccepted dine-in QR orders
       (`orders.bill_id = NULL`) are never cancelled by session bill partial payments and remain subject to explicit
       staff acceptance.
  4. **Choice 7.4: Payment-Void Concurrency & Representation:**
     - _Model A (Status Transition with Idempotent Execution & Atomic State Transition — Recommended Default):_
       Transition payment row `status: 'Valid' -> 'Voided'` using row-locked verification (`FOR UPDATE`) or atomic
       conditional SQL, respecting `Idempotency-Key` retries (returning the previously recorded void result without
       error on retry), returning `409 Conflict` on competing new requests attempting to void already-voided payments,
       returning `404 Not Found` on nonexistent payments, and enforcing conditional audit uniqueness via a PostgreSQL
       partial unique index on `payment_events`.
     - _Model B (Append-Only Compensating Event):_ Payment table remains strictly `INSERT`-only; voids insert
       compensating reversal rows.
  5. **Choice 7.5: Business-Day Close Policy with Unresolved Exceptions:**
     - _Option 7.5A (Strict Closure Block):_ Register close is hard-blocked if any unresolved payment exception, open
       dispute, or uncompleted refund remains.
     - _Option 7.5B (Audited Operational Close with Carry-Forward — Recommended Default):_ General Manager may authorize
       physical day-close via audited PIN override, carrying open discrepancies forward into the next business date's
       opening reconciliation queue without falsely resolving them.
  6. **Choice 7.6: Ownership of Resolution State Across Orders and Bills:** Confirm that `needs_manager_resolution` is
     owned 1:1 on order and bill for pay-first counter orders, but resides strictly on `bills` (and payment exception
     records) for dine-in sessions, preventing pollution of unaccepted dine-in orders (`orders.bill_id = NULL`).
- **Proposed Mechanics Dependent on Other Decision Sprints:**
  - Discretionary shortfall adjustments ($A$) depend on Product Owner approval of the SP-05 ZeroDue / discount
    authorization matrix and CA confirmation of statutory tax treatment (B-01 / DEC-028-TAX).
  - Late-arriving payments on already-expired orders follow the dedicated SP-08 reconciliation protocol.
- **Why It Matters:** Customer money must never be silently orphaned or abandoned when an order expires. Software must
  reflect physical cash and card realities without inventing automated bank transfers, violating database-time
  invariants, or compromising kitchen capacity controls.
- **Dependencies:** DEC-017 (counter payment boundary), Confirmed SP-03 (table session lifecycle and bill binding),
  SP-04 (order numbering at release), SP-05 (ZeroDue authorization), Confirmed SP-06 (release gate separation), KG-02
  (canonical expiry invariant), KG-06 (manager resolution protocol), SP-08 (late payments).

---

#### 1. Confirmed V1 Payment Boundary & Operational Hold Alternatives

##### Confirmed V1 Payment Recording Scope (DEC-017, Blueprint v0.2 §4):

Under confirmed decision **DEC-017** and Blueprint v0.2 §4, the approved V1 payment-recording scope is strictly limited
to:

- Physical cash payments recorded at the venue counter.
- Manually recorded outcomes from external standalone card POS terminals (e.g. Pine Labs, Paytm EDC terminal slips).
- Manually recorded UPI payments (e.g. customer scans a static counter UPI QR code or audio soundbox announces receipt;
  cashier verifies reference).
- Multiple payment ledger entries per bill (supporting split tender across cash and UPI).
- **Manual refund records and controlled database payment voids only.**
- **No automated external payment gateway API refunds.**
- **No online payment gateway or payment aggregator is selected, approved, or integrated for V1** (`PAY-004` remains
  deferred until provider selection).

##### Evaluation of Payment Hold Alternatives for V1:

Draft specifications originally proposed payment holds assuming automated online payment gateway checkouts (e.g.
Razorpay / Cashfree) where a customer might be in the middle of a 3D-Secure bank OTP challenge. Under the confirmed
DEC-017 manual counter boundary, the Product Owner must decide the true operational role of holds:

1. **Option 7.1A: No Separate Payment-Hold Mechanism in V1:**
   - _Description:_ Orders in `AwaitingPayment` simply count down to `expires_at` (candidate: 15 minutes). The cashier
     enters cash, card, or UPI details directly. If payment is recorded before `expires_at`, the order releases. If not,
     it expires. No separate "hold" action exists.
   - _Trade-Offs:_ Simplifies state machine and UI; eliminates race conditions between holds and expiries. However, if a
     customer reaches the counter at minute 14 and the cashier is counting exact change or waiting for an EDC dial-up
     slip, the order might expire mid-transaction, forcing a re-order.
2. **Option 7.1B: Limited Operational Hold for Genuine In-Progress Payment (Recommended Default):**
   - _Description:_ An authorized cashier on POS can tap "Payment in Progress" on an order in `AwaitingPayment` that is
     nearing expiry. This extends the effective deadline briefly (candidate: 3 minutes) while customer and cashier
     physically complete the transaction.
   - _Trade-Offs:_ Directly prevents accidental customer disputes at the counter without requiring complex gateway
     webhooks. Bounded tightly by a maximum cap (`expires_at + INTERVAL '10 minutes'`).
3. **Option 7.1C: Broader Configurable Hold Mechanism:**
   - _Description:_ Allows holds to be placed on orders across multiple contexts (e.g. phone takeaway orders, curbside
     pickup reservations) with customizable durations and roles.
   - _Trade-Offs:_ High operational complexity; introduces inventory holding risk and kitchen queue abuse in pilot.

##### Operational Mechanics of the Recommended Hold Proposal (Option 7.1B):

For the recommended Option 7.1B, the lifecycle mechanics are strictly bounded as follows:

- **Initiating Event:** Cashier selects an order in `AwaitingPayment` on POS and clicks "Payment in Progress".
- **Authorized Role:** Authenticated staff (`Cashier` or `Manager`) only. Guest mobile clients have zero authority to
  initiate holds.
- **Permitted Persisted Order States:** Strictly `AwaitingPayment`. A hold is **strictly forbidden** for
  `AwaitingStaffAcceptance` (kitchen review has no payment hold; staff accepts or rejects) or any terminal state
  (`Released`, `Cancelled`, `Expired`, `Rejected`).
- **Entity & Audit Evidence:** Evaluates `hold_until` on the `orders` table via database-time calculation. Inserts an
  immutable row in `order_events` logging
  `(order_id, event_type: 'PAYMENT_HOLD_INITIATED', staff_id, reason: 'ManualPaymentInProgress', hold_until, created_at)`.
- **Wait Scope:** Dedicated exclusively to in-progress manual counter payment. Does not apply to kitchen review.
- **Hold Window Ending vs. Order Expiry Transition:** Hold completion and hold timeout are operational events distinct
  from the order's transition to `Expired`:
  1. _Full valid payment recorded ($N \ge T$):_ Order transitions `AwaitingPayment -> Released`, satisfying the payment
     gate and clearing the hold.
  2. _Partial payment recorded ($0 < N < T$):_ Backend sets `needs_manager_resolution = TRUE`, which unconditionally
     suspends the canonical expiry invariant.
  3. _Cashier explicit cancellation:_ Cashier cancels the transaction, clearing the hold and returning the order to its
     baseline `expires_at` or transitioning it to `Cancelled`.
  4. _Hold timeout (`clock_timestamp() >= hold_until`):_ The hold window expires, removing the temporary hold status.
     However, whether the order itself transitions to `Expired` is governed strictly by the canonical database-time
     expiry check: `clock_timestamp() >= GREATEST(expires_at, COALESCE(hold_until, expires_at))` AND
     `(needs_manager_resolution IS FALSE OR needs_manager_resolution IS NULL)`.
     - _Early hold case (`hold_until < expires_at`):_ Timing out at `hold_until` ends the hold window, but does **not**
       expire the order; the original baseline deadline `expires_at` remains authoritative until
       `clock_timestamp() >= expires_at`.
     - _Near-expiry hold case (`hold_until >= expires_at`):_ Timing out at `hold_until` coincides with the effective
       deadline `GREATEST(expires_at, hold_until)`. When `clock_timestamp() >= hold_until`, both deadlines have elapsed,
       and the order transitions to `Expired` (assuming `needs_manager_resolution` is FALSE/NULL).
- **Abandonment, Connectivity Loss, or Staff Inaction:** If the cashier walks away, the POS loses power, or the customer
  leaves, the database wall clock inevitably advances. Once `clock_timestamp()` passes the effective deadline
  `GREATEST(expires_at, COALESCE(hold_until, expires_at))` with `needs_manager_resolution IS FALSE`, the next server
  expiry check transitions the order to `Expired`. No food is cooked; zero order numbers are allocated.

---

#### 2. SP-07A: Canonical Expiry Invariant, Hold Duration & Formula Reconciliation

##### Preserving the Canonical Expiry Invariant (KG-02, Phase 1 Tracker):

In accordance with Decision Register v0.7 §6 and Phase 1 Tracker item **KG-02**, the authoritative database-time expiry
check is strictly formulated as:

```sql
clock_timestamp() >= GREATEST(expires_at, COALESCE(hold_until, expires_at))
AND (needs_manager_resolution IS FALSE OR needs_manager_resolution IS NULL)
AND status IN ('AwaitingPayment', 'AwaitingStaffAcceptance')
```

This invariant must be preserved exactly. Under this invariant:

- The effective order deadline is always `GREATEST(expires_at, COALESCE(hold_until, expires_at))`.
- An order never expires before its original `expires_at`, even if `hold_until` is set to an earlier timestamp.
- The order can only expire if `needs_manager_resolution` is `FALSE` or `NULL`. If `needs_manager_resolution = TRUE`,
  auto-expiry is unconditionally suspended while the financial exception remains unresolved.
- Hold completion and hold timeout are operational events distinct from the order's transition to `Expired`.

##### Mathematical & Behavioral Analysis (`GREATEST` vs. `LEAST`):

The proposed server calculation computes `hold_until` as:

```sql
hold_until = LEAST(
  clock_timestamp() + INTERVAL '3 minutes',
  expires_at + INTERVAL '10 minutes'
)
```

The interaction between `LEAST` (in hold calculation) and `GREATEST` (in the expiry check) behaves as follows across all
operational scenarios:

1. **Case 1: Early Hold Initiated Well Before Baseline Expiry (`hold_until < expires_at`):**
   - _Example:_ Order placed at 12:00 PM with 15-minute expiry (`expires_at = 12:15 PM`). At 12:02 PM, a cashier
     initiates a 3-minute hold (`hold_until = 12:05 PM`).
   - _Expiry Evaluation:_ `GREATEST(12:15 PM, 12:05 PM) = 12:15 PM`.
   - _Behavior:_ At 12:05 PM, the hold window times out, ending the hold marker. However, the order does **not** expire.
     The baseline deadline `12:15 PM` remains authoritative. The order remains valid in `AwaitingPayment` until
     `clock_timestamp() >= 12:15 PM`.
   - _Policy Clarification:_ Product Owner must confirm whether early holds should be accepted as non-extending
     operational markers, or rejected if `clock_timestamp() <= expires_at - INTERVAL '3 minutes'`.
2. **Case 2: Near-Expiry Hold Extending the Effective Deadline (`hold_until > expires_at`):**
   - _Example:_ At 12:14 PM on an order expiring at 12:15 PM, a cashier initiates a 3-minute hold.
   - _Hold Calculation:_ `LEAST(12:14 + 3 min, 12:15 + 10 min) = 12:17 PM`.
   - _Expiry Evaluation:_ `GREATEST(12:15 PM, 12:17 PM) = 12:17 PM`.
   - _Behavior:_ The effective deadline is extended by **2 minutes beyond baseline expiry** (to 12:17 PM), granting
     cashier and guest the intended 3-minute grace window from hold initiation.
   - _Expiry Execution:_ At 12:17:01 PM, when `clock_timestamp()` passes `12:17 PM` (the effective deadline) without
     payment and with `needs_manager_resolution IS FALSE`, the order transitions `AwaitingPayment -> Expired`.
3. **Case 3: Repeated Holds Clamped by Maximum Extension Cap:**
   - _Example:_ Subsequent holds initiated during active processing can increment `hold_until`, but can **never exceed**
     `expires_at + INTERVAL '10 minutes'` (12:25 PM in this example). The `LEAST` function strictly clamps extensions to
     the maximum cap.
4. **Case 4: Suspension Under Active Manager Resolution (`needs_manager_resolution = TRUE`):**
   - If a partial payment is recorded ($0 < N < T$), `needs_manager_resolution` is set to `TRUE`.
   - The canonical expiry condition `(needs_manager_resolution IS FALSE OR needs_manager_resolution IS NULL)` evaluates
     to `FALSE`.
   - The order is **unconditionally suspended** from auto-expiry, regardless of whether `clock_timestamp()` has passed
     `expires_at`, `hold_until`, or the 10-minute cap, until an authenticated manager explicitly resolves the financial
     exception.

##### Explicit Order Expiry & Hold Timeline:

```
T0: Order Placed ───────► T1: Hold Initiated ─────► T2: Baseline Expiry ──► T3: Effective Deadline ──► T4: Max Cap
│                         │                         │                       │                         │
expires_at = T0+15m       hold_until = T1+3m        If hold_until < T2:     clock_timestamp() >=      LEAST clamps
hold_until = NULL         (LEAST clamps to T0+25m)  Order remains valid     GREATEST(expires_at,      hold_until <=
effective = T0+15m                                  (expires_at governs)    hold_until) -> Expired    T0+25m
```

1. **Step 1 (Order Creation):** Order initializes in `AwaitingPayment`. Server assigns baseline
   `expires_at = clock_timestamp() + INTERVAL '15 minutes'` (`PROPOSED — NOT APPROVED`) and `hold_until = NULL`.
   Effective deadline is `expires_at`.
2. **Step 2 (Hold Initiation):** Authorized cashier clicks "Payment in Progress" on POS during an in-person transaction.
3. **Step 3 (Database-Time Calculation):** Backend executes atomic
   `UPDATE orders SET hold_until = LEAST(clock_timestamp() + INTERVAL '3 minutes', expires_at + INTERVAL '10 minutes')`.
   Effective deadline becomes `GREATEST(expires_at, hold_until)`.
4. **Step 4 (Hold Window Completion or Timeout):**
   - If full payment is recorded ($N \ge T$), order transitions to `Released`, clearing the hold.
   - If partial payment is recorded ($0 < N < T$), `needs_manager_resolution = TRUE` is set, suspending expiry.
   - If cashier cancels transaction, hold is cleared.
   - If database clock passes `hold_until`, the hold window ends. This is distinct from order expiry: if
     `hold_until < expires_at`, baseline `expires_at` continues to protect the order.
5. **Step 5 (Effective Expiry Condition Evaluation):** Expiry evaluation checks the canonical condition
   `clock_timestamp() >= GREATEST(expires_at, COALESCE(hold_until, expires_at))` AND
   `(needs_manager_resolution IS FALSE OR needs_manager_resolution IS NULL)`.
6. **Step 6 (Order Expiry Execution):** If the database wall clock has reached or exceeded the effective deadline with
   no valid payment and no active manager resolution, the order transitions atomically `status = 'Expired'`.

- **Strict Server Calculation:** Client/mobile payloads cannot submit arbitrary timestamps. The endpoint
  `POST /staff/orders/:id/hold` accepts only an idempotency key; `hold_until` is calculated strictly via PostgreSQL
  `clock_timestamp()`.
- **Manager Resolution Expiry Suspension:** If `needs_manager_resolution = TRUE`, the condition
  `(needs_manager_resolution IS FALSE OR needs_manager_resolution IS NULL)` evaluates to `FALSE`. Auto-expiry is
  **unconditionally suspended**.

---

#### 3. SP-07B: Partial Payment Resolution & Release Gate Preservation

When a valid manual payment is recorded but the received amount is less than the payable balance ($0 < N < T$):

##### Standardized Financial Notation (Aligned with SP-05):

To eliminate ambiguity and align strictly with SP-05 and Decision Register v0.7 §5.5, all calculations are expressed in
non-negative integer paise using standard notation:

- $G$ = **Gross Item Subtotal** in integer paise ($\sum p_i \times q_i$). Client-supplied item prices or subtotals are
  untrusted and discarded.
- $X$ = **Applicable Taxes** in integer paise. Computed authoritatively by backend based on active tax configuration.
- $A_{\text{current}}$ = **Current Cumulative Authorized Adjustments / Discounts** in integer paise. Sum of all verified
  concession records currently recorded in `bill_adjustments` ($A_{\text{current}} \ge 0$).
- $R$ = **System Round-Off** in integer paise. Calculated system round-off bounded $-50 \le R \le +49$.
- $T$ = **Final Adjusted Billable Total** in integer paise, defined identically to SP-05 and DR v0.7 §5.5:
  $$T = \max(0, G + X - A_{\text{current}} + R)$$
- $N$ = **Net Valid Payments Recorded** in integer paise:
  $$N = \sum \text{ValidPayments} - \sum \text{Refunds (Completed)}$$
- $E$ = **Outstanding Billable Liability** in integer paise: $$E = \max(0, T - N)$$
- **Partial Payment Condition:** Received funds exist but are insufficient to cover total liability ($0 < N < T$,
  meaning $E > 0$ with $N > 0$).

##### Incremental Shortfall Concession Arithmetic ($\Delta A$) & Statutory Tax Recalculation:

When a manager seeks to resolve a shortfall via an authorized discretionary concession, the proposed concession must not
be confused with the cumulative adjustment total $A$:

- $A_{\text{current}}$ is the cumulative adjustment total already applied prior to the concession.
- $\Delta A$ represents the **proposed incremental concession** to be added to `bill_adjustments` ($\Delta A > 0$).
- The new cumulative adjustment total becomes: $$A_{\text{new}} = A_{\text{current}} + \Delta A$$
- Crucially, $\Delta A$ is a proposed incremental concession input (typically targeting the nominal deficit $T - N$),
  **not an automatic formula that always yields an exact final total of $N$**.
- Upon recording $\Delta A$, the backend must authoritatively recompute the applicable tax components
  ($X_{\text{new}}$), system round-off ($R_{\text{new}}$), and final payable total:
  $$T_{\text{new}} = \max(0, G + X_{\text{new}} - A_{\text{new}} + R_{\text{new}})$$
- The payment release gate is satisfied if and only if the resulting recomputed total satisfies $N \ge T_{\text{new}}$
  (or satisfies SP-05's explicit ZeroDue gate if $T_{\text{new}} = 0$).

##### Statutory Tax Notice (DEC-028-TAX / B-01):

In statutory tax accounting (e.g. GST), adjusting a bill or granting a post-order concession may alter the taxable base
and statutory tax components ($X$), or may require statutory credit notes depending on whether prices are tax-inclusive
or exclusive. Because GST profiles, rates, statutory document types, and credit note issuance timing remain strictly
blocked under B-01 / DEC-028-TAX pending CA confirmation:

- Any shortfall concession arithmetic ($\Delta A \approx T - N$) in this section is **strictly operational and
  conceptual** for V1 manual cash/slip balance tracking.
- It does **not** assume that tax components ($X$) remain static or that statutory tax credit workflows are established.
- It does **not** reopen SP-05's ZeroDue gate ($T = 0 \land N = 0 \land \text{ZeroDueAuthorized}(E)$) or introduce any
  unapproved rounding, overpayment, or adjustment policy.

##### Immediate Invariants on Partial Payment:

1. **Financial Preservation:** The received amount $N$ remains permanently logged in `payments` rows with
   `amount_paise > 0`.
2. **Expiry Suspension:** Backend atomically flags the exception (`needs_manager_resolution = TRUE`), preventing
   auto-expiry and protecting customer money from being silently orphaned.

##### Separate Operational Workflows: Pay-First Orders vs. Dine-In Bills:

To preserve the confirmed architectural boundary under SP-03B and SP-06, manager resolution workflows are defined
separately for the two operational contexts:

###### Context A: Pay-First Counter / Takeaway Order

In pay-first counter ordering, the order and bill exist in a 1:1 relationship created at checkout submission
(`orders.bill_id = bills.id`).

- When a partial payment is recorded ($0 < N < T$), the exception is flagged on both entities:
  `orders.needs_manager_resolution = TRUE` and `bills.needs_manager_resolution = TRUE`.
- The order's auto-expiry timer is suspended.
- Permitted Manager Resolution Actions:
  1. _Action 1 (Balance Collection):_ Cashier collects the remaining liability ($T - N$) via cash, card slip, or UPI.
     Once $N \ge T$, `needs_manager_resolution` clears to `FALSE`. The configured payment release gate is satisfied;
     order transitions `AwaitingPayment -> Released`, a daily order number is assigned, and a KDS ticket is emitted.
  2. _Action 2 (Order Cancellation & Staged Manual Refund):_ Order is cancelled (`orders.status = 'Cancelled'`). A
     manual refund row is inserted into `payment_refunds` in status `'Recorded'`. Once physical cash or terminal return
     is verified, status updates to `'Completed'`, recomputing $N = 0$, and clearing `needs_manager_resolution = FALSE`.
     No food is cooked.
  3. _Action 3 (Discretionary Shortfall Adjustment):_ Authenticated manager applies a proposed incremental concession
     ($\Delta A$) targeting the deficit with mandatory category and justification under SP-05. A row is inserted into
     `bill_adjustments`, updating $A_{\text{new}} = A_{\text{current}} + \Delta A$. The backend authoritatively
     recomputes statutory taxes $X$, round-off $R$, and the new billable total $T$. If the recomputed total satisfies $N
     \ge T$, the payment gate is satisfied; order transitions `AwaitingPayment -> Released`, order number is assigned,
     and KDS ticket is emitted.

###### Context B: Dine-In Table Session Bill

Under confirmed decision **SP-03B**, an unaccepted dine-in QR order maintains **`orders.bill_id = NULL`**. A table
session bill is created only upon first staff acceptance or manual POS table open.

- When a partial payment is recorded against an active session bill, the exception is associated strictly with the
  **shared session bill**: `bills.needs_manager_resolution = TRUE`.
- **Strict Invariant on Pending QR Orders:** A partial payment, payment dispute, or refund on a session bill **must not
  cancel, alter, or attach to** an unaccepted dine-in QR order (`orders.bill_id = NULL`).
- An unaccepted order remains strictly in `AwaitingStaffAcceptance` under its own independent lifecycle (staff accepts,
  rejects, order expires at its own deadline, or customer cancels prior to acceptance).
- No provisional bill or invalid foreign-key association may ever be created for unaccepted orders.
- Permitted Resolution Actions on the Session Bill:
  1. _Action 1 (Balance Collection on Bill):_ Cashier collects remaining session bill balance ($N \ge T$).
     `bills.needs_manager_resolution` clears to `FALSE`. Settles table liability, but **never** bypasses or substitutes
     for staff acceptance on pending orders.
  2. _Action 2 (Session Bill Refund / Overpayment Rectification):_ Refunding or returning funds recorded on the session
     bill adjusts the bill's payment ledger. It does **not** automatically cancel any pending QR order.
  3. _Action 3 (Discretionary Shortfall Adjustment on Bill):_ Manager comp is applied to the session bill adjustments as
     an incremental concession ($\Delta A$), updating $A_{\text{new}} = A_{\text{current}} + \Delta A$. Backend
     recomputes taxes $X$, round-off $R$, and payable total $T$. Clears bill-level exception if $N \ge T$, but does not
     release unaccepted orders to the kitchen.
- **Open Policy Dependency for Dine-In Bill Refunds:** If an active dine-in table session requires a partial or full
  refund (e.g. customer walkout after partial payment, dispute over delivered food), the complete workflow for
  bill-level refunds vs. table closure is dependent on Product Owner approval of bill dispute resolution workflows
  (DEC-063 / B-07). The system must not invent an unapproved order-cancellation side effect on dine-in bills.

##### Review of Proposed Manager Resolution Actions (Summary Matrix):

| Manager Resolution Action                                     | Financial Ledger & Flag Mutation                                                                                                                                                                                                                                                                              | Result in Pay-First Context (`Release Gate = Payment Recorded`)                                                                                                              | Result in Dine-In Context (`Release Gate = Staff Acceptance`)                                                                                                                                              |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Collect Remaining Balance**                              | Cashier collects $(T - N)$ via cash, card slip, or UPI. Inserts new row into `payments`. Recomputes $N$. Once $N \ge T$, sets `needs_manager_resolution = FALSE`.                                                                                                                                             | **Releases to Kitchen:** Configured payment gate is fully satisfied ($N \ge T$). Order transitions `AwaitingPayment -> Released`. Order number assigned; KDS ticket emitted. | **Does NOT Release:** Settles liability on table session bill, but pending order remains strictly in `AwaitingStaffAcceptance`. Order transitions to `Released` **only when staff explicitly accepts it**. |
| **2. Cancel Order & Record Manual Refund** _(Pay-First Only)_ | Manager cancels order (`status = 'Cancelled'`). Inserts refund record in `payment_refunds` (`status = 'Recorded'`). Once cashier confirms physical cash/card payout, refund status updates to `'Completed'`, recomputing $N = 0$, and sets `needs_manager_resolution = FALSE`.                                | **Terminates Cleanly:** Order is `Cancelled`. No food prepared. Ledger immutably tracks received cash and completed return.                                                  | **N/A to Dine-In Bills:** A bill-level refund does **not** cancel unaccepted pending QR orders (`orders.bill_id = NULL`). Bill refund workflows remain subject to open policy B-07.                        |
| **3. Discretionary Shortfall Adjustment**                     | Manager applies proposed incremental concession $\Delta A$ with mandatory category enum and justification under SP-05. Inserts row into `bill_adjustments` ($A_{\text{new}} = A_{\text{current}} + \Delta A$). Backend recomputes $X$, $R$, and $T$. Once $N \ge T$, sets `needs_manager_resolution = FALSE`. | **Releases to Kitchen:** Recomputed payment gate is satisfied ($N \ge T$). Order transitions `AwaitingPayment -> Released`. Order number assigned; KDS ticket emitted.       | **Does NOT Release:** Bill liability satisfied, but pending order remains in `AwaitingStaffAcceptance`. Staff must still explicitly review kitchen capacity before release.                                |

##### Decoupling Order Cancellation from Refund Confirmation:

Under Action 2 in pay-first contexts, selecting "Cancel Order" on POS does **not** automatically mark money refunded:

1. `orders.status` transitions immediately to `'Cancelled'`, halting kitchen operations.
2. A row is inserted into `payment_refunds` with `status = 'Recorded'` or `'Approved'`.
3. The refund row transitions to `'Completed'` **only when staff physically hands cash to the guest or verifies EDC
   terminal reversal**.
4. Net money $N$ is only reduced by refunds where `status = 'Completed'`. `needs_manager_resolution` clears to `FALSE`
   only upon completed refund.

---

#### 4. Payment Voids, Manual Refunds & Financial Auditability (Reconciling DR v0.7 §5.5)

To prevent signed-integer confusion, preserve audit trails, and honor the confirmed V1 manual boundary:

1. **Strictly Positive Payment Amounts & Immutable Financial History:**
   - All rows in `payments` store strictly positive integer paise:
     `amount_paise INTEGER NOT NULL CHECK (amount_paise > 0)`.
   - Financial figures (`amount_paise`, payment timestamps, recorded references) are **never overwritten, truncated, or
     deleted**.
2. **Evaluation of Payment-Void Representation Models:**
   - A void represents an operational correction of an entry error prior to register close (e.g. cashier tapped "Cash"
     instead of "Card" and voids the mistaken entry).
   - _Model A (Status Transition with Idempotent Execution & Atomic State Transition — Recommended Default):_
     - Payment row updates `status: 'Valid' -> 'Voided'`.
     - Financial fields (`amount_paise`, payment timestamps, recorded references) remain immutable.
     - **Idempotent Retry Handling (Pre-Transaction Check):**
       - The POS client submits void requests with an `Idempotency-Key` HTTP header.
       - If the backend receives a request with an `Idempotency-Key` that previously succeeded, it returns the cached
         HTTP `200 OK` response with the recorded void details.
       - A retry with an identical idempotency key **must never return a 409 Conflict**, even though the payment row is
         already in `status = 'Voided'`.
     - **Safe Payment Lookup & State Distinction:**
       - For a genuinely new request (new or absent idempotency key), the backend executes within an explicit PostgreSQL
         transaction:
         ```sql
         SELECT id, status, amount_paise, tenant_id, bill_id
         FROM payments
         WHERE id = :payment_id
         FOR UPDATE;
         ```
       - An atomic conditional `UPDATE` alone (`WHERE id = :id AND status = 'Valid'`) returns 0 rows updated for both a
         missing payment and an already-voided payment, failing to distinguish client errors. Safe lookup or row
         inspection enforces distinct responses:
         - **Nonexistent Payment (0 rows returned):** Returns HTTP `404 Not Found`.
         - **Already Voided (`status = 'Voided'`):** Returns HTTP `409 Conflict (PaymentAlreadyVoided)`.
         - **Ineligible State (`status != 'Valid'`, e.g. already refunded or locked):** Returns HTTP
           `409 Conflict (PaymentNotVoidable)`.
         - **Eligible State (`status = 'Valid'`):** Proceeds to the atomic state transition.
     - **Atomic Conditional State Transition:**
       ```sql
       UPDATE payments
       SET status = 'Voided',
           voided_at = clock_timestamp(),
           voided_by_staff_id = :staff_id,
           void_reason = :reason
       WHERE id = :payment_id
         AND status = 'Valid'
       RETURNING id;
       ```
     - **Audit Event Uniqueness via PostgreSQL Partial Unique Index:**
       - Upon successful void, an immutable audit record is inserted into `payment_events`:
         `(payment_id, event_type: 'PAYMENT_VOIDED', staff_id, reason, voided_at)`.
       - Because PostgreSQL does not support partial `UNIQUE` table constraints, conditional uniqueness is enforced at
         the database level via a **partial unique index**:
         ```sql
         -- Enforces at most one void audit event per payment
         CREATE UNIQUE INDEX uq_payment_events_void
         ON payment_events (payment_id, event_type)
         WHERE event_type = 'PAYMENT_VOIDED';
         ```
     - **Distinguishing Void Concurrency from External Reference Deduplication:**
       - A partial unique index on payments or payment events **does not** prevent double-voiding; void concurrency is
         enforced by the row-locked inspection and atomic conditional update above.
       - Rather, a partial unique index on the `payments` table is used strictly for **external reference
         deduplication** across active payments.
       - In alignment with SP-08's scoped deduplication architecture, external payment references (such as EDC card
         terminal slips or UPI transaction IDs) are deduplicated within their operational namespace rather than
         globally:
         ```sql
         -- Illustrative scoped deduplication index (aligned with SP-08; pending final schema/terminal namespace confirmation)
         CREATE UNIQUE INDEX uq_payments_scoped_active_ref
         ON payments (tenant_id, outlet_id, payment_source_id, payment_method, external_reference)
         WHERE status = 'Valid' AND (external_reference IS NOT NULL);
         ```
         _(Note: Exact column names, terminal identifiers, and scope boundaries remain illustrative pending final DDL
         approval)._
       - _Operational Value of `WHERE status = 'Valid'` Scoping:_ Scoping reference deduplication to active payments
         ensures that if an entry error is corrected via voiding, the cashier may re-enter the correct reference without
         triggering a false duplicate conflict, while preventing two active payments from sharing the same external
         slip.
   - _Model B (Append-Only Compensating Event):_
     - Payment table is strictly `INSERT`-only. A void inserts a compensating reversal row referencing
       `original_payment_id`.
     - _Trade-Off:_ Pure ledger immutability; but introduces aggregation overhead and risk of signed arithmetic bugs.
3. **Fundamental Distinctions Between Voids and Refunds:**
   - **Payment Void:** Corrects a data-entry error before money is banked; no money leaves the venue. Voided payments
     are completely excluded from $N$.
   - **Manual Refund:** Represents physical money previously collected that is returned to the customer. Tracked in
     `payment_refunds`:
     - `id UUID PRIMARY KEY`, `payment_id UUID REFERENCES payments(id)`, `bill_id UUID REFERENCES bills(id)`
     - `amount_paise INTEGER NOT NULL CHECK (amount_paise > 0)`
     - `status TEXT NOT NULL CHECK (status IN ('Recorded', 'Approved', 'Completed', 'Cancelled'))`
     - `refund_method TEXT NOT NULL` (`CashReturn`, `ExternalTerminalReversal`)
     - `reason TEXT NOT NULL`, `authorized_by_staff_id UUID REFERENCES staff_users(id)`
     - `completed_at TIMESTAMPTZ NULL`
4. **Authoritative Calculation of Net Received Money $N$ (DR v0.7 §5.5):**
   $$N = \sum_{\text{payments valid}} \text{amount\_paise} - \sum_{\text{refunds completed}} \text{amount\_paise}$$
   - Only refunds with `status = 'Completed'` reduce $N$. A refund in `Recorded` or `Approved` status does **not**
     reduce $N$ until physical return of funds is confirmed.
5. **Anti-Duplication & Integrity Constraints:**
   - Cumulative refunds for any payment cannot exceed the original payment: $\sum \text{refunds.amount\_paise} \le
     \text{payment.amount\_paise}$.
   - Row-level lock (`SELECT ... FOR UPDATE`) or atomic conditional update on the target `payments` row is mandatory
     prior to recording a void or refund.
   - A voided payment cannot be refunded; a refunded payment cannot be voided.
6. **V1 Execution Boundary:**
   - Software logs operational audit records only. It does not perform automated bank transfers or merchant gateway API
     calls.

---

#### 5. SP-07C: Business-Day Closure & Operational Override Semantics

An outlet **cannot execute standard business-day register close** while unresolved financial exceptions exist. To
balance financial integrity with physical store closing requirements, two policies are presented for Product Owner
selection:

##### Product Owner Choices for Day-Close Policy:

- **Option 7.5A: Strict Closure Block:**
  - _Description:_ Daily register close is hard-blocked until every single penny of discrepancy is resolved or
    cancelled.
  - _Operational Risk:_ If a customer leaves the venue after an unresolved payment dispute and staff cannot contact them
    at 02:00 AM, the shift cannot close, preventing daily Z-Report generation.
- **Option 7.5B: Audited Operational Close with Carry-Forward (Recommended Default):**
  - _Description:_ A General Manager can authorize physical register close via an audited override, carrying the
    unresolved discrepancy forward into the next business day's reconciliation queue.

##### Outstanding Conditions That Block Standard Day-Close:

1. Any order or bill where `needs_manager_resolution = TRUE`.
2. Any `UnmatchedLatePayment` where `reconciliation_status = 'Pending'` (cross-ref SP-08).
3. Any refund in `payment_refunds` where `status IN ('Recorded', 'Approved')` (not yet `Completed`).

##### Protocol for Audited Operational-Close Override (Option 7.5B):

If physical closing must proceed while an exception remains open:

1. **Zero Falsification:** An operational override **never** falsely marks an unpaid amount as refunded, reconciled, or
   resolved. The discrepancy remains completely visible.
2. **General Manager PIN Authorization:** Requires re-authentication by an authorized role (`GeneralManager` or
   `TenantAdmin`).
3. **Mandatory Justification Reason:** Must select an approved category (`OvernightBankVerificationPending`,
   `UncollectedCustomerWalkout`, `TerminalDisputePending`) with non-empty text notes.
4. **Assigned Follow-Up Role:** Explicitly assigns follow-up responsibility to `FinanceAdmin` or `GeneralManager`.
5. **Audit Logging:** Inserts row into `business_day_close_overrides` with manager ID, timestamp, reason, and list of
   affected order/bill/payment IDs.
6. **Carried Forward into Next Business Day:** The open exception is automatically rolled into the next business day's
   opening exception queue.
7. **Report Itemization:** Daily Z-Report and Day-End Financial Summary itemize the carried-forward discrepancy under
   `CarriedForwardDisputes`, preserving strict balance sheet accountability.

---

#### 6. Recommended Default for SP-07 (`PROPOSED — NOT APPROVED`)

- **Hold Utility & Scope:** Adopt **Option 7.1B** (Limited In-Progress Operational Hold). Cashier on POS can grant a
  3-minute extension strictly while an in-person manual payment is actively underway for an `AwaitingPayment` order near
  expiry. Holds deferred for dine-in kitchen acceptance.
- **Timing Parameters (Candidate Values):**
  - Initial hold duration: `3 minutes`.
  - Maximum extension cap: `10 minutes` beyond original `expires_at`.
  - Baseline pay-first order deadline: `15 minutes`.
  - Baseline dine-in staff-acceptance deadline: `10 minutes`.
- **Expiry Formula:** Canonical KG-02 scalar `GREATEST` invariant:
  `clock_timestamp() >= GREATEST(expires_at, COALESCE(hold_until, expires_at))` with auto-expiry suspended while
  `needs_manager_resolution = TRUE`. Server/database clock strictly authoritative. Hold timeout and order expiry remain
  distinct events.
- **Partial Payment Actions:** Authorize Action 1 (Balance Collection), Action 2 (Manual Cancellation with Staged Refund
  for pay-first), and Action 3 (Discretionary Incremental Shortfall Concession $\Delta A$ under SP-05 with backend
  recomputation of statutory taxes, round-off, and final total).
- **Order vs. Bill Relationship:** Per-order synchronization of `needs_manager_resolution` for pay-first counter orders;
  bill-level ownership for dine-in table sessions, strictly preserving `orders.bill_id = NULL` on unaccepted dine-in
  orders under SP-03B. Session bill partial payments do not cancel pending QR orders.
- **Void & Refund Model:** Adopt **Model A** (Status transition `Valid -> Voided` with row-locked inspection
  `FOR UPDATE` or atomic conditional state update, idempotency-key cached retries, `404 Not Found` for missing payments,
  `409 Conflict` for ineligible/competing voids, and immutable audit events protected by a PostgreSQL partial unique
  index). Illustrative scoped partial unique index on active payments aligns with SP-08 external reference
  deduplication.
- **Day-End Close Policy:** Adopt **Option 7.5B** (Audited Operational Close with Carry-Forward). General Manager PIN
  override carries open discrepancies forward into the next business date's queue without falsely resolving them.

---

#### 7. Dedicated Acceptance Scenarios for SP-07

Before migrations `M04` (Bills) and `M05` (Orders) are authored, the implementation must satisfy these 14 automated and
integration test scenarios:

1. **Scenario 1: Normal Pay-First Order Expires at Baseline Database-Time Deadline:**
   - Order placed at 12:00 PM with 15-minute expiry (`expires_at = 12:15 PM`, `hold_until = NULL`).
   - Clock reaches 12:15:01 PM without payment. State machine check evaluates
     `clock_timestamp() >= GREATEST(12:15, 12:15)`.
   - Order transitions `AwaitingPayment -> Expired`. Zero daily order numbers allocated; zero KDS events emitted.
2. **Scenario 2: Early Hold Does Not Shorten or Silently Extend Baseline Deadline:**
   - Order placed at 12:00 PM (`expires_at = 12:15 PM`). At 12:02 PM, cashier initiates a 3-minute hold
     (`hold_until = 12:05 PM`).
   - Database evaluation `GREATEST(12:15, 12:05)` evaluates to `12:15 PM`.
   - When clock reaches 12:05:01 PM, the hold window times out and ends, but the order remains strictly in
     `AwaitingPayment` (does not expire prematurely).
   - When clock reaches 12:15:01 PM, `clock_timestamp() >= GREATEST(12:15, 12:05)` is satisfied and order transitions to
     `Expired`. Confirms that an early hold neither shortens nor extends the baseline deadline.
3. **Scenario 3: Hold Near Expiry Extends Effective Deadline Within Proposed Limits:**
   - Order placed at 12:00 PM (`expires_at = 12:15 PM`). At 12:14 PM, cashier initiates card payment hold.
   - Server computes `hold_until = LEAST(12:14 + 3 min, 12:15 + 10 min) = 12:17 PM`.
   - At 12:15:30 PM, backend evaluates `clock_timestamp() >= GREATEST(12:15, 12:17)`. Evaluates `FALSE`. Order remains
     valid in `AwaitingPayment`.
   - At 12:17:01 PM, clock passes the effective deadline (`12:17 PM`) without payment. Order transitions
     `AwaitingPayment -> Expired`.
4. **Scenario 4: Repeated Holds Clamped at Maximum Extension Cap:**
   - Order placed at 12:00 PM (`expires_at = 12:15 PM`, max cap = 12:25 PM).
   - Cashier initiates repeated holds at 12:14 PM, 12:16 PM, 12:19 PM, and 12:23 PM.
   - For the 12:23 PM request, `clock_timestamp() + 3 min = 12:26 PM`, but `LEAST(12:26, 12:25)` clamps
     `hold_until = 12:25 PM`.
   - At 12:25:01 PM, clock passes the clamped effective deadline. Order expires. Extension cannot exceed 10 minutes
     beyond baseline expiry.
5. **Scenario 5: Client-Supplied Hold Timestamps Rejected:**
   - Client sends `POST /staff/orders/:id/hold` with payload `{ "hold_until": "2026-10-25T23:59:59Z" }`.
   - Backend ignores client timestamp and calculates `hold_until` strictly via PostgreSQL `clock_timestamp()`.
6. **Scenario 6: Partial Payment Suspends Expiry and Logs Resolution Exception:**
   - Pay-first counter order with billable total $T = 10,000$ paise receives partial cash payment of 4,000 paise ($N =
     4,000$).
   - Transaction inserts row in `payments` for 4,000 paise and sets `orders.needs_manager_resolution = TRUE` and
     `bills.needs_manager_resolution = TRUE`.
   - Wall clock passes 15-minute mark. Order remains held in `AwaitingPayment`; canonical auto-expiry query skips it
     because `needs_manager_resolution` is `TRUE`.
7. **Scenario 7: Balance Collection Releases Pay-First but Never Bypasses Dine-In Staff Acceptance:**
   - _Pay-First Order:_ Customer pays remaining 6,000 paise ($N = 10,000 \ge T$). `needs_manager_resolution` clears to
     `FALSE`. Order transitions `AwaitingPayment -> Released`, order number assigned, KDS ticket emitted.
   - _Dine-In Order:_ Table pays remaining 6,000 paise on session bill ($N \ge T$). `bills.needs_manager_resolution`
     clears to `FALSE`. Unaccepted order `ORD-88` (`orders.bill_id = NULL`) remains strictly in
     `AwaitingStaffAcceptance`. Zero KDS tickets emitted until staff explicitly accepts the order.
8. **Scenario 8: Cancellation with Manual Refund Separates Cancellation from Money Return (Pay-First Context):**
   - Customer cancels pay-first order with $N = 4,000$ paise.
   - Order transitions `AwaitingPayment -> Cancelled`. System creates `payment_refunds` entry in status `'Recorded'`.
   - At this point, $N$ remains 4,000 paise and `needs_manager_resolution` remains `TRUE` because cash has not been
     returned.
   - Cashier physically returns 4,000 paise cash and confirms payout (`status = 'Completed'`).
   - $N$ recalculates to 0 ($4,000 - 4,000 = 0$). System clears `needs_manager_resolution = FALSE`.
9. **Scenario 9: Discretionary Shortfall Adjustment Requires Manager Role and Audit Reason:**
   - Cashier without manager privileges attempts to comp 1,000 paise shortfall. Request rejected with `403 Forbidden`.
   - Authenticated Manager applies proposed incremental concession $\Delta A = 1,000$ paise with category
     `ServiceRecovery` and non-empty text justification.
   - Backend writes `bill_adjustments` row, updates $A_{\text{new}} = A_{\text{current}} + 1,000$, authoritatively
     recomputes statutory taxes $X$, round-off $R$, and new payable total $T = 9,000$ paise (conceptual illustration
     pending CA rules). Once $N \ge T$, exception flag clears and payment gate is satisfied.
10. **Scenario 10: Payment-Void Concurrency, Idempotent Retries, and Status-Safe State Transitions:**
    - Cashier double-clicks payment submit with identical `Idempotency-Key`: backend returns cached `200 OK` with
      existing payment row.
    - Cashier submits void for payment with `Idempotency-Key: V-01`: row lock `FOR UPDATE` verifies `status = 'Valid'`,
      executes atomic update `status = 'Voided'`, writes audit event in `payment_events`, returns `200 OK`.
    - Network timeout occurs, POS client retries identical void with `Idempotency-Key: V-01`: backend recognizes
      completed idempotency key and returns cached `200 OK` with existing void details (does not return conflict).
    - Competing or secondary request submits void with a new `Idempotency-Key: V-02` on the already-voided payment:
      backend inspects payment (`status = 'Voided'`) and returns `409 Conflict (PaymentAlreadyVoided)`.
    - Cashier submits void for nonexistent `payment_id`: backend returns `404 Not Found`.
    - Concurrent race condition attempting duplicate audit entry: PostgreSQL partial unique index
      `uq_payment_events_void` guarantees exactly one void event is persisted.
11. **Scenario 11: Pending Dine-In Order With Null Bill Does Not Acquire Invalid Resolution Association or Cancel on
    Bill Partial Payment:**
    - Dine-in QR order `ORD-101` sits in `AwaitingStaffAcceptance` with `orders.bill_id = NULL`.
    - Partial payment is recorded on the table's existing session bill `BILL-01`.
    - Verification: `BILL-01.needs_manager_resolution` is set to `TRUE`. `ORD-101.bill_id` remains strictly `NULL`.
      `ORD-101.needs_manager_resolution` remains `NULL`/`FALSE`.
    - A subsequent partial payment refund or resolution on `BILL-01` does **not** cancel `ORD-101`. `ORD-101` remains in
      `AwaitingStaffAcceptance` to be accepted or rejected by staff on its own merit.
12. **Scenario 12: Business-Day Close Blocked by Unresolved Financial Exceptions:**
    - Outlet attempts daily register close with one order flagged `needs_manager_resolution = TRUE`.
    - Standard close command is rejected with `409 Conflict (UnresolvedPaymentExceptionsExist)`.
13. **Scenario 13: Audited Operational-Close Override Preserves Open Discrepancies for Reconciliation:**
    - General Manager invokes Audited Operational-Close Override, supplying PIN, reason
      `OvernightBankVerificationPending`, and assigning follow-up role `FinanceAdmin`.
    - Register physically closes, but the financial exception remains `needs_manager_resolution = TRUE` and rolls into
      the next business day's opening reconciliation queue. Daily Z-Report itemizes the dispute under
      `CarriedForwardDisputes`.
14. **Scenario 14: Order with Active Manager Resolution Cannot Auto-Expire or Auto-Release:**
    - Order in `AwaitingPayment` has $0 < N < T$ and `needs_manager_resolution = TRUE`.
    - Background worker runs expiry sweep after 2 hours. Expiry query evaluates
      `(needs_manager_resolution IS FALSE OR needs_manager_resolution IS NULL)` as `FALSE`; skips order.
    - Kitchen release worker runs. Release query skips order. Order remains suspended until explicit authenticated
      manager action.

---

### SP-08: Late External Payment Handling & Post-Expiry Reconciliation

- **References:** Invariant 1 (Expiry vs Accept/Reject/Cancel), Invariant 6 (Duplicate Payment), Invariant 10 (Hold +
  Partial Payment), DEC-016, DEC-017 (Counter Payment Recording Boundary), KG-02 (Canonical Expiry Invariant), SP-03B
  (Null Bills for Unaccepted Dine-In QR Orders), SP-04 (Release-Time Order Numbering), SP-06 (Release Gate Separation),
  SP-07 (Payment Voids, Refunds & Day-Close Controls), Blocker B-07.
- **Current Status:** **PROPOSED FOR PRODUCT OWNER REVIEW — NOT APPROVED** (Open Concurrency Gap).
- **Established Canonical Foundations Preserved (Non-Reopenable):**
  1. _Manual Counter Payment Boundary (DEC-017, Blueprint v0.2 §4):_ V1 payment recording scope is strictly manual:
     physical cash, cashier-entered EDC card terminal slips, and cashier-verified static UPI. Zero automated online
     payment gateway integrations, automated provider webhooks, callbacks, or automated bank refunds exist in V1. Late
     payments are triggered exclusively by staff recording confirmed payment information after order expiry.
  2. _Terminal-Order Immutability (SP-04, Invariant 1):_ Terminal order states (`Expired`, `Cancelled`, `Rejected`,
     `Completed`) are strictly immutable. A late-arriving payment **never** resurrects, reopens, or releases an expired
     or cancelled order.
  3. _Order-to-Bill Binding Separation (Confirmed SP-03B):_ Unaccepted dine-in QR orders maintain
     `orders.bill_id = NULL`. Recording a late payment must **never** create a fake, ghost, or provisional session bill
     (`payments.bill_id` remains nullable). Recording or resolving late payments must not alter the lifecycle of
     unrelated pending dine-in orders.
  4. _Order Numbering & Kitchen Release Gates (SP-04, SP-06):_ The original expired order receives no daily order number
     and emits zero KDS or kitchen print events. Replacement orders are genuinely new orders with their own lifecycle
     and receive daily numbers only upon satisfying their own release event. Applying late funds to a replacement order
     never bypasses dine-in staff acceptance.
  5. _Orthogonal Status Axes (Preserving SP-07):_ Payment-entry validity (`payments.status`) remains strictly `Valid`
     vs. `Voided`; reconciliation workflow state is tracked orthogonally via `payments.reconciliation_status`.
- **Exact Decisions Required from Product Owner (Genuinely Open Choices):**
  1. **Choice 8.1: Completed-Order Payment Handling & Exception Ingestion:**
     - Confirm that normal payment creation against an already-`Completed` order or settled bill is strictly rejected
       (`409 Conflict: OrderAlreadyCompleted / BillAlreadySettled`) to protect immutable financial settlement.
     - Confirm the handling path when staff confirm physical money was genuinely received for a completed order (e.g.
       duplicate charge or late-entered EDC slip):
       - _Option 8.1A (Dedicated Exception Ingestion):_ Record the physical receipt as a valid entry
         (`status = 'Valid'`) routed directly to the manager exception inbox as an unallocated/duplicate receipt
         exception (provisional `reconciliation_status = 'UnmatchedLatePayment'` or dedicated
         `DuplicateCompletedPaymentException`), preserving order/bill provenance for audit without mutating the settled
         bill's net payments or closure status.
       - _Option 8.1B (Separate Unallocated Receipts Register):_ Capture the receipt in a general unallocated counter
         register, requiring manual manager association. _(Recommended: Option 8.1A — block normal bill payment
         endpoints, provide dedicated staff exception ingestion to account for real money received)._
  2. **Choice 8.2: Data Modeling of Late Payments vs. Ambiguous Receipts:**
     - Confirm provisional two-axis modeling: `payments.status` (`Valid` | `Voided`) representing ledger entry validity,
       and `payments.reconciliation_status` representing post-expiry operational state.
     - Confirm precise taxonomy: reserve `UnmatchedLatePayment` strictly for receipts where a specific order is known to
       have expired/terminated late; adopt a separate provisional classification (`UnallocatedReceipt` /
       `AmbiguousReceipt`) when an external receipt cannot be correlated to a specific order or bill, preventing false
       late-payment attribution.
  3. **Choice 8.3: External Reference Deduplication Namespace & Nullable Identifiers:**
     - Confirm the active-reference deduplication boundary across tenant, outlet, payment source, terminal identifier,
       payment method, and external reference (`WHERE status = 'Valid'`).
     - Confirm technical strategy for enforcing uniqueness when optional scope fields (e.g. `terminal_id` for counter
       UPI or cash) are null: selecting between PostgreSQL 15+ `UNIQUE ... NULLS NOT DISTINCT`, source-specific partial
       unique indexes, or canonical non-null sentinels (e.g. `'NO_TERMINAL'`).
  4. **Choice 8.4: Operational Resolution Policies & Refund Scope (Reconciling Full Refund Only vs. Replacement
     Overpayments):**
     - _Dependency:_ If the Product Owner chooses **Full Refund Only** in V1 for late payments (to eliminate
       partial-refund tracking complexity), that policy strictly prohibits partial refunds in **all** workflows,
       including replacement order overpayments.
     - If a late payment (e.g. ₹500) exceeds a replacement order total (e.g. ₹400):
       - _Under Full Refund Only:_ The ₹100 excess cannot be partially refunded at the counter. The system must either:
         - Option 8.4A1 (Exact-or-Under Match Only): Require the replacement order total $T_{\text{replacement}} \ge
           \text{late payment}$ (customer must order ₹500+ or the ₹500 must be 100% refunded and the ₹400 paid afresh),
           OR
         - Option 8.4A2 (Partial Allocation with Retained Open Balance): Allocate ₹400 to the replacement bill, leaving
           the ₹100 excess in `reconciliation_status = 'UnmatchedLatePayment'` as an open unallocated liability until
           resolved.
       - _Under Partial Refund Exception:_ Option 8.4B authorizes a specific partial-refund capability exclusively for
         replacement order settlements, requiring explicit partial-refund tracking in `payment_refunds`. _(Recommended:
         Option 8.4A1 for V1 simplicity, or Option 8.4A2 to avoid forcing additional orders)._
  5. **Choice 8.5: Business-Day Close Policy with Unresolved Exceptions:**
     - Confirm Option 8.5A (Strict Block: day close blocked while any
       `reconciliation_status IN ('UnmatchedLatePayment', 'UnallocatedReceipt')` remains) vs. Option 8.5B (Audited
       Operational Close with Carry-Forward into next day's opening reconciliation queue).
- **Why It Matters:** Late payments occur whenever external transaction delays, network lags, or manual cashier entry
  lag behind database expiry timers. Reopening expired orders releases unexpected food to kitchen stations, burns
  ingredients, and causes physical guest conflict. Software must isolate terminal orders while ensuring customer money
  is accountably refunded or applied.
- **Dependencies:** DEC-017 (counter recording scope), SP-03B (null bills on unaccepted dine-in orders), SP-04 (order
  numbering at release), SP-06 (release gates), SP-07 (payment voids, refunds, and day close).

---

#### 1. SP-08A: Terminal-Order Immutability Invariant Across Canonical States

##### Strict Immutability Rule:

**No terminal order is ever reopened, resurrected, or released by a late payment.** Once an order reaches a terminal
state, its lifecycle is permanently sealed.

##### Scope Across Canonical Terminal States:

1. **`Expired` (Order timed out before payment or kitchen acceptance):**
   - The order remains permanently `Expired`.
   - The late payment triggers a financial reconciliation workflow, **never** an order state transition.
   - **Kitchen Isolation:** Zero kitchen events, zero KDS display tiles, and zero ESC/POS kitchen print jobs are emitted
     for the original order.
   - **Order Numbering:** Under SP-04, an order that expired before release receives **no daily order number**. Late
     payment reconciliation must never generate or assign an order number to the expired order.
   - Existing committed order numbers and active kitchen queues remain 100% undisturbed.
   - An operational alert is routed to the manager inbox (`reconciliation_status = 'UnmatchedLatePayment'`) without
     falsely asserting that the exception is resolved.
2. **`Cancelled` (Order cancelled prior to completion):**
   - The order remains permanently `Cancelled`.
   - If the order was cancelled _prior to release_, it has no daily order number and receives none.
   - If the order was cancelled _after kitchen release_, it retains its previously assigned daily order number for audit
     traceability (SP-04), but late payment reconciliation must not emit new numbers or kitchen tickets.
3. **`Rejected` (Staff explicitly declined order):**
   - The order remains permanently `Rejected`. Zero food is prepared; zero daily order numbers allocated.
4. **`Completed` (Order fulfilled and bill settled):**
   - A critical distinction must be maintained between three distinct operational cases:
     - **Case 1: Ordinary Bill-Linked Payment Attempt:** A standard payment recording call (`POST /bills/{id}/payments`)
       against an already-`Completed` order or settled bill is strictly rejected with
       `409 Conflict (OrderAlreadyCompleted / BillAlreadySettled)`. This prevents mutating a settled bill or corrupting
       net payment totals on a closed bill.
     - **Case 2: Confirmed Real-World Receipt Logging:** If a cashier verifies that physical cash was received or an EDC
       slip was processed for a completed order (e.g. guest paid twice, or an external card slip was entered late), the
       money cannot be silently discarded or hidden from the cash drawer. It is ingested via a dedicated exception entry
       route, creating a valid ledger payment (`status = 'Valid'`) that records the target order/bill as provenance for
       audit, but leaves `payments.bill_id = NULL` (or marks it as non-settling) so it does not alter the settled bill's
       balance.
     - **Case 3: Exception Reconciliation:** The recorded payment is assigned an exception reconciliation state (e.g.
       `reconciliation_status = 'UnmatchedLatePayment'` or dedicated `DuplicateCompletedPaymentException`). It alerts
       the manager inbox to determine whether the guest was double-charged (requiring a full manual refund via
       `payment_refunds`) or whether the payment belongs to an unrelated open tab.

##### V1 Trigger Grounding (DEC-017 Boundary):

In V1, late payments are **exclusively triggered by manual staff recording at the venue counter/POS** (e.g. cashier
confirms an EDC card terminal slip or static UPI receipt after the guest's 15-minute countdown expired).

- V1 includes **zero automated payment gateway webhooks, automated provider callbacks, or automated bank refunds**.
- Descriptions of automated provider callbacks represent deferred future scope (`PAY-004`) and are not part of the V1
  runtime.

---

#### 2. SP-08B: Canonical Representation: Orthogonal Status Axes & Nullable Bills

##### Resolving the Modeling Inconsistency: Two Orthogonal Status Axes

Previous specifications conflated payment-entry validity with reconciliation state by treating `UnmatchedLatePayment` as
a value of `payments.status`. This created severe contradictions with SP-07's payment-entry transition
(`Valid -> Voided`).

The refined architecture decouples these into two orthogonal, independently tracked axes:

1. **Payment-Entry Validity Axis (`payments.status`):**
   - Governed by SP-07 Model A: `payments.status IN ('Valid', 'Voided')`.
   - Tracks whether the physical ledger entry is active or voided due to data entry error.
   - A late payment record is an active financial receipt and is inserted with `status = 'Valid'`.
   - If the cashier entered the receipt by mistake, the row transitions `status: 'Valid' -> 'Voided'`.
2. **Reconciliation Status Axis (`payments.reconciliation_status`):**
   - Tracks the post-expiry operational allocation lifecycle:
     - `'NotApplicable'`: Standard payment recorded against an active, valid order/bill.
     - `'UnmatchedLatePayment'`: Canonical designation for a valid receipt recorded against a known expired or terminal
       order, requiring manager resolution.
     - `'UnallocatedReceipt'`: Provisional canonical designation for an external receipt confirmed as received but whose
       target order or bill is ambiguous or unknown (Choice 8.2).
     - `'Refunded'`: Funds physically returned to the guest via confirmed manual refund.
     - `'AppliedToReplacement'`: Funds officially allocated to fund a fresh replacement POS order.

```
Payment-Entry Validity:     [Valid] ──────────────────────► [Voided] (Data-entry error correction)
                                │
Reconciliation Status:     [UnmatchedLatePayment] / [UnallocatedReceipt]
                                │
                                ├──► [Refunded] (Physical cash return or confirmed card reversal)
                                │
                                └──► [AppliedToReplacement] (Allocated to fresh replacement POS order)
```

##### Handling Orders with Null Bills (SP-03B Compliance):

- Under confirmed decision **SP-03B**, an unaccepted dine-in QR order in `AwaitingStaffAcceptance` has
  **`orders.bill_id = NULL`**. A table session bill is created only upon first staff acceptance or manual POS table
  open.
- If that order expires and staff subsequently records a late payment referencing it:
  - The payment row is inserted with `order_id = :expired_order_id` and **`bill_id = NULL`**.
  - **Strict Architectural Boundary:** The backend **must never create a fake bill, provisional session bill, or
    synthetic table session** to satisfy a foreign-key constraint. `payments.bill_id` must be nullable in DDL.
  - The payment must never be attached to an unrelated bill on the table or venue.
  - Recording a late payment on an expired dine-in QR order does not accept, release, cancel, or alter any unrelated
    pending orders on that table session.
- **Ambiguous Receipts:** If an external receipt cannot be safely correlated to a specific order, it is inserted with
  `order_id = NULL` and `bill_id = NULL` with `reconciliation_status = 'UnallocatedReceipt'`, entering the manager inbox
  for manual investigation. It must never be arbitrarily bound to an active order.

##### Logical Allocation of Receipts to Replacement Orders & Provenance Preservation:

When a late payment is applied to a replacement order:

1. **Provenance Preservation:** The original payment record's provenance (`order_id = :expired_order_id`, original
   timestamp, payment method, cashier ID) is immutable financial history and must **never** be overwritten. In
   particular:
   - The original `order_id` must **not** be overwritten with the replacement order ID.
   - `payments.bill_id` must **not** simply be overwritten with the replacement bill ID if doing so misrepresents the
     payment's original transaction context or violates relationship integrity.
2. **Auditable Allocation Association:** The transfer of funds to the replacement order is represented via a distinct,
   auditable allocation association (e.g. an explicit allocation audit entity or explicit reconciliation fields such as
   `allocated_replacement_order_id` / `allocated_bill_id`, or a `payment_allocations` ledger) without committing to
   final schema.
3. **Data-Model Dependency:** If the existing proposed schema cannot represent the original payment provenance and the
   replacement allocation independently, this constitutes an explicit data-model dependency that must be resolved during
   M04/M05 schema design.
4. **Anti-Double-Allocation Guard:** Row-level locking (`SELECT ... FOR UPDATE`), atomic state validation
   (`status = 'Valid' AND reconciliation_status = 'UnmatchedLatePayment'`), and idempotency guarantee that the receipt
   can only be allocated once and cannot concurrently be refunded and applied.

---

#### 3. Reconciling the Three Deduplication Concerns

To prevent duplicate receipts while preserving multi-terminal operations, three distinct deduplication concerns are
enforced:

##### A. Application Command Idempotency:

- Enforced via client/staff `Idempotency-Key` HTTP header on `POST /staff/payments`.
- A cashier double-clicking "Record Payment" or network retry resending the exact same command returns the existing
  payment record with HTTP `200 OK`. Zero duplicate receipts are created.
- A genuinely new command with different parameters or a new idempotency key is evaluated independently.

##### B. External Reference Deduplication for V1 Manual Payments:

- An external reference by itself (e.g. EDC slip number `000142`) is **not globally unique** across different card
  terminals or payment channels.
- **Deduplication Scope:** Scoped to tenant, outlet, payment source, terminal identifier, payment method, and external
  reference.
- **Robustness to Nullable Scope Fields:** In V1, certain scope fields may not apply to all payment sources.
  Specifically, `terminal_id` is present for EDC card machines but **NULL** for counter cash or static QR UPI. Under
  standard SQL and default PostgreSQL unique indexes, `NULL` values are treated as distinct (`NULL != NULL`), meaning a
  standard unique index over nullable columns would fail to prevent duplicate reference entries when
  `terminal_id IS NULL`. To ensure robust deduplication when optional identifiers are absent, one of the following
  design directions must be adopted in DDL (pending VG-01/VG-02):
  1. _PostgreSQL 15+ `UNIQUE ... NULLS NOT DISTINCT`:_ Enforces uniqueness across nullable columns by treating nulls as
     equal.
  2. _Source-Specific Partial Unique Indexes:_ Separate indexes tailored by payment source (e.g. one unique index on
     `(tenant_id, outlet_id, terminal_id, external_reference)` where `terminal_id IS NOT NULL`, and a separate unique
     index on `(tenant_id, outlet_id, payment_method, external_reference)` where `terminal_id IS NULL`).
  3. _Canonical Non-Null Sentinel Values:_ Normalizing nullable scope fields to a canonical non-null sentinel (e.g.
     `COALESCE(terminal_id, 'NO_TERMINAL')` or `'COUNTER'`).
- **Illustrative Scoped Active Reference Index (`PROPOSED — NOT APPROVED`):**
  ```sql
  -- Illustrative scoped active reference deduplication index (aligned with SP-07; provisional pending final DDL)
  CREATE UNIQUE INDEX uq_payments_scoped_active_ref
  ON payments (tenant_id, outlet_id, payment_source_id, payment_method, COALESCE(terminal_id, 'NO_TERMINAL'), external_reference)
  WHERE status = 'Valid' AND (external_reference IS NOT NULL);
  ```
- **Key Invariants:**
  1. _Namespace Separation:_ Distinct terminals or payment sources may legitimately emit identical sequence numbers
     (e.g. slip `000142` on Terminal 1 vs. Terminal 2); scoping prevents false collision.
  2. _Conflict Handling:_ An identical external reference entered within the _same_ applicable namespace (even when
     `terminal_id` is absent) is never silently misallocated to another order; it is rejected with `409 Conflict` or
     flagged as a manager exception (`DuplicatePaymentReferenceEntered`).
  3. _Re-entry of Voided References:_ Because the partial unique index filters `WHERE status = 'Valid'`, voiding an
     erroneous entry (`status = 'Voided'`) drops it from the active index. The cashier can immediately re-enter the
     correct reference without collision.
  4. _Independence from Void Concurrency:_ This partial unique index does _not_ prevent double-voiding (which is
     enforced via SP-07 row-locking / atomic conditional updates).

##### C. Provider-Event Deduplication (Deferred Future Scope):

- In future phases when an automated online gateway is selected (`PAY-004`), asynchronous callbacks and webhooks will be
  deduplicated using `(tenant_id, provider_id, provider_event_id)` or `provider_transaction_id`.
- This is **strictly excluded from V1** and must not be treated as a prerequisite or runtime component for manual
  counter payments.

---

#### 4. SP-08C: Operational Resolution Actions for Unmatched Receipts

Managers resolve an `UnmatchedLatePayment` through exactly two authorized operational workflows:

```
[Late Receipt Recorded] ──(status: Valid, reconciliation_status: UnmatchedLatePayment)
           │
           ├──► Workflow 1: Manual Refund / Return
           │    (Cash returned or card reversal verified; reconciliation_status -> Refunded)
           │
           └──► Workflow 2: Apply to Replacement POS Order
                (Brand-new order created; new number & KDS ticket upon release;
                 late funds allocated via auditable link; reconciliation_status -> AppliedToReplacement)
```

##### Workflow 1: Record and Issue Manual Refund / Return

When the customer cannot wait, leaves the venue, or cannot be served:

1. **Audit & Authorization:** An authenticated manager verifies the receipt details and authorizes a manual return.
2. **Staged Refund Lifecycle:** A row is inserted into `payment_refunds` following the SP-07 staged lifecycle:
   `Recorded -> Approved -> Completed`.
3. **Physical Payout Rule:**
   - Requesting an EDC terminal reversal or preparing cash is `Recorded` or `Approved`.
   - The refund transitions to `'Completed'` **only when cash is physically handed over to the customer or the terminal
     reversal slip is confirmed**.
4. **Financial Reconciliation Execution:**
   - When the refund reaches `status = 'Completed'`:
     - `payments.reconciliation_status` updates atomically to `'Refunded'`.
     - Net valid payments $N$ decreases by the refunded amount ($N = \sum \text{Valid} - \sum \text{CompletedRefunds}$).
     - The manager resolution exception clears.
   - The original expired order remains permanently `Expired`.
5. **Zero External API Calls:** Software logs operational audit records only; no external gateway refund APIs are
   invoked.
6. **Full vs. Partial Refund Policy Alignment (Choice 8.4):**
   - If the Product Owner selects **Full Refund Only** for V1, partial refunds are prohibited across all late-payment
     scenarios. The refund amount must exactly equal `payments.amount_paise`.
   - If partial refunds are approved by the Product Owner under Choice 8.4, any unrefunded balance must remain tracked
     under `reconciliation_status = 'UnmatchedLatePayment'` until fully resolved, preventing premature closure.

##### Workflow 2: Apply Funds to a Fresh Replacement Order

When the customer is physically present and still wants their meal:

1. **Genuinely New POS Order:**
   - Cashier creates a **brand-new order** on POS (e.g. `ORD-501`) with its own items, its own bill, and its own
     independent lifecycle.
   - The original order remains strictly `Expired` (immutable).
2. **Transactionally Safe Allocation Guard:**
   - The manager links the late payment to the replacement order.
   - Backend executes within an explicit PostgreSQL transaction:
     ```sql
     SELECT id, status, reconciliation_status, amount_paise
     FROM payments
     WHERE id = :payment_id
     FOR UPDATE;
     ```
   - Asserts `status = 'Valid'` AND `reconciliation_status = 'UnmatchedLatePayment'`.
   - Sets `reconciliation_status = 'AppliedToReplacement'` and creates the auditable allocation association to `ORD-501`
     without overwriting the original payment's provenance (`order_id` remains the original expired order).
   - **Anti-Double-Allocation Guard:** Row-level locking and atomic status validation guarantee that a late payment can
     **never** be applied to two replacement orders, or simultaneously refunded and applied.
3. **Release Gate & Order Numbering Compliance:**
   - Under SP-04, `ORD-501` receives a daily order number **only when it reaches its applicable release event**.
   - Under SP-06, if `ORD-501` is a dine-in order, applying late funds satisfies the payment gate on its bill, but
     **never bypasses staff acceptance**. The order releases to the kitchen only when staff explicitly accepts it.
4. **Amount Mismatches Reconciled with Refund Policy (Choice 8.4):**
   - _Underpayment ($T\_{\text{replacement}} > \text{late payment}):_ The late payment partially covers the replacement
     bill. The remaining balance ($T_{\text{replacement}} - N$) must be collected before the payment release gate is
     satisfied.
   - _Overpayment ($\text{late payment} > T\_{\text{replacement}}$):_ Excess funds cannot be discarded, hidden, or
     absorbed into revenue without audit.
     - **Dependency on Choice 8.4 (Full Refund Only vs. Partial Refund):**
       - If Choice 8.4 adopts **Full Refund Only in V1**, returning the excess as a cash refund would violate the
         full-refund rule. In that case, the system must either: a) Enforce exact-or-under-match only (rejecting
         application to an order costing less than the receipt, requiring customer to order matching value or receive a
         100% full refund and re-pay), OR b) Partially allocate to the bill and retain the remaining excess in
         `reconciliation_status = 'UnmatchedLatePayment'` as an open unallocated liability.
       - If Choice 8.4 adopts **Partial Refund Exception for Replacement Overpayments**, the excess amount may be
         disbursed as an audited manual cash return via `payment_refunds` staged lifecycle.
     - Creating money, discarding excess, or overallocating one receipt is strictly prohibited.

---

#### 5. Business-Day Close & Operational Carry-Forward

An outlet **cannot execute standard business-day register close** while any unresolved payment exception exists.

##### Outstanding SP-08 Conditions That Block Standard Day-Close:

1. Any payment where `reconciliation_status IN ('UnmatchedLatePayment', 'UnallocatedReceipt')`.
2. Any refund in `payment_refunds` where `status IN ('Recorded', 'Approved')` (not yet `Completed`).

##### Alignment with SP-07 Day-Close Policies:

- **Option 8.5A: Strict Closure Block:** Register close is hard-blocked until every late receipt is fully refunded
  (`Completed`) or applied to a valid order.
- **Option 8.5B: Audited Operational Close with Carry-Forward (Recommended Default):**
  - General Manager re-authenticates via PIN override, selecting reason `UnmatchedLatePaymentPendingInvestigation` with
    mandatory text notes.
  - Register physically closes, but the exception remains `reconciliation_status = 'UnmatchedLatePayment'` (or
    `'UnallocatedReceipt'`) and rolls into the next business day's opening reconciliation queue.
  - Zero falsification: Daily Z-Report itemizes the dispute under `CarriedForwardLatePayments`, maintaining exact
    financial accountability.

---

#### 6. Recommended Default for SP-08 (`PROPOSED — NOT APPROVED`)

- **Terminal-Order Immutability:** Adopt strict immutability. Terminal orders (`Expired`, `Cancelled`, `Rejected`) are
  never reopened or released by late payments; zero kitchen tickets emitted; zero daily order numbers allocated.
- **Completed-Order Receipts:** Block standard bill payment endpoints with `409 Conflict`. Ingest confirmed physical
  receipts via a dedicated exception recording route that preserves provenance with `bill_id = NULL` (or non-settling),
  routing to the manager inbox as an overpayment/duplicate exception without mutating closed bill totals.
- **Orthogonal Status Representation & Precise Terminology:** Adopt two orthogonal axes:
  - `payments.status IN ('Valid', 'Voided')` for physical entry validity.
  - `payments.reconciliation_status IN ('NotApplicable', 'UnmatchedLatePayment', 'UnallocatedReceipt', 'Refunded', 'AppliedToReplacement')`
    for post-expiry reconciliation. Reserve `UnmatchedLatePayment` for known expired/terminal orders; use
    `UnallocatedReceipt` for ambiguous associations.
- **Nullable Bill Association & Allocation Provenance:** `payments.bill_id` remains nullable in DDL to record late
  payments on unaccepted dine-in QR orders (`orders.bill_id = NULL`) without creating fake bills. Logical allocation to
  replacement orders preserves original payment provenance and records allocation via an auditable link.
- **Deduplication Scope with Nullable Identifiers:** Enforce command idempotency via `Idempotency-Key` header; enforce
  active reference deduplication scoped across namespace fields, handling nullable fields (e.g. `terminal_id IS NULL`
  for counter UPI/cash) via `COALESCE`, source-specific indexes, or PostgreSQL 15+ `NULLS NOT DISTINCT`; exclude
  provider callback webhooks from V1.
- **Replacement Orders & Overpayments:** Customer replacements are created as entirely new POS orders with fresh
  lifecycles and numbers; payments are linked under row-level locks `FOR UPDATE` to prevent double-spending. If Full
  Refund Only is selected under Choice 8.4, overpayments cannot be partially refunded at the counter, requiring
  exact/under-match or retaining open excess balances.
- **Day-End Close Policy:** Adopt Option 8.5B (Audited Operational Close with Carry-Forward) to roll unresolved late
  payments into the next business day's queue without halting store closing.

---

#### 7. Dedicated Acceptance Scenarios for SP-08

Before migrations `M04` (Bills) and `M05` (Orders) are authored, the implementation must satisfy these 11 automated and
integration test scenarios:

1. **Scenario 1: Late Payment on Expired Dine-In Order With Null Bill (Requirement 1):**
   - Dine-in QR order `ORD-201` expires in `AwaitingStaffAcceptance` (`status = 'Expired'`, `orders.bill_id = NULL`).
   - Cashier subsequently records a confirmed manual UPI payment referencing `ORD-201`.
   - Verification: `ORD-201.status` remains strictly `'Expired'`. `payments` row is inserted with `order_id = ORD-201`,
     `bill_id = NULL`, `status = 'Valid'`, and `reconciliation_status = 'UnmatchedLatePayment'`.
   - Zero KDS tickets are emitted; zero kitchen print jobs generated; zero daily order numbers allocated.
2. **Scenario 2: Completed-Order Payment Rejection vs. Genuine Receipt Logging (Requirement 2):**
   - Order `ORD-203` is already `Completed` with bill `BILL-203` settled (`status = 'Closed'`,
     `closure_kind = 'Settled'`).
   - Cashier attempts normal payment creation via `POST /bills/BILL-203/payments`. Request is rejected with
     `409 Conflict (BillAlreadySettled)`. Bill `BILL-203` remains undisturbed.
   - Cashier confirms physical cash was handed over by guest and submits via the dedicated exception route.
   - System records payment `PAY-203` with `status = 'Valid'`, preserves provenance (`order_id = ORD-203`), but leaves
     `bill_id = NULL` (or marked non-settling) so `BILL-203` settled totals are not mutated.
   - Payment enters the manager inbox with `reconciliation_status = 'UnmatchedLatePayment'` (or
     `DuplicateCompletedPaymentException`).
3. **Scenario 3: Command Idempotency on Record-Payment Retries (Requirement 3):**
   - Cashier records late payment with `Idempotency-Key: PAY-REC-99`. System creates payment row and returns `200 OK`.
   - Cashier double-clicks or network retries with identical `Idempotency-Key: PAY-REC-99`.
   - Backend returns cached `200 OK` with existing payment details. Exactly one payment row exists in the database.
   - Genuinely new request with different key is evaluated independently.
4. **Scenario 4: Scoped Active Reference Deduplication with Nullable Scope Identifiers (Requirement 4):**
   - _Multi-Terminal Card Scoping:_ EDC Terminal A records card payment with slip `SLIP-4001`. EDC Terminal B at another
     counter legitimately records slip `SLIP-4001`. Distinct `terminal_id` namespaces allow both rows to coexist without
     collision. Duplicate entry on Terminal A with `SLIP-4001` is rejected with `409 Conflict`.
   - _Nullable Terminal Scoping (Counter UPI / Cash):_ Counter UPI payment is recorded with transaction reference
     `UPI-9999` and `terminal_id = NULL`. System correctly enforces uniqueness within the
     `(tenant_id, outlet_id, payment_source_id, payment_method)` scope where `terminal_id IS NULL`. Attempting to record
     a second active payment with `UPI-9999` on the same outlet/source is rejected with `409 Conflict`, even though
     `terminal_id` is null.
5. **Scenario 5: Re-entry of Corrected Reference After Payment Void (Requirement 5):**
   - Cashier mistakenly logs card slip `SLIP-8888` on Order A with wrong amount.
   - Cashier voids the payment entry under SP-07 (`status: 'Valid' -> 'Voided'`).
   - The voided row drops out of the active partial unique index (`WHERE status = 'Valid'`).
   - Cashier re-enters `SLIP-8888` on Order B with the correct amount. Insertion succeeds without unique constraint
     violation.
6. **Scenario 6: Manual Refund Staging and Reconciliation Closure (Requirement 6):**
   - Manager initiates manual cash refund for late payment `PAY-501` (`reconciliation_status = 'UnmatchedLatePayment'`).
   - Refund row created in `payment_refunds` with `status = 'Recorded'`. Payment `reconciliation_status` remains
     `UnmatchedLatePayment`.
   - Manager approves refund (`status = 'Approved'`). Payment `reconciliation_status` still remains
     `UnmatchedLatePayment`.
   - Cashier physically hands cash to customer and confirms payout (`status = 'Completed'`).
   - Only now does `reconciliation_status` transition to `'Refunded'`, net payments $N$ decrease, and the exception
     clears.
7. **Scenario 7: Anti-Double-Allocation Guard & Provenance Preservation on Replacement Orders (Requirement 7):**
   - Late payment `PAY-601` sits in `reconciliation_status = 'UnmatchedLatePayment'` with original provenance
     `order_id = ORD-EXPIRED-10`.
   - Manager A attempts to apply `PAY-601` to replacement order `ORD-701`.
   - Simultaneously, Manager B attempts to apply `PAY-601` to replacement order `ORD-702` or issue a refund.
   - Database transaction executes `SELECT ... FOR UPDATE` on `PAY-601`.
   - First transaction successfully updates `reconciliation_status = 'AppliedToReplacement'` and creates an allocation
     link to `ORD-701`. Original `PAY-601.order_id` remains `ORD-EXPIRED-10` (immutable provenance preserved).
   - Second transaction reads updated status, fails validation assertion, and is rejected with
     `409 Conflict (PaymentAlreadyReconciled)`.
8. **Scenario 8: Replacement Order Independent Lifecycle and Release Gates (Requirement 8):**
   - Manager resolves late payment on expired order `ORD-100` (which had `daily_order_number = NULL`) by creating
     replacement order `ORD-801`.
   - `ORD-801` enters the system as a new order with its own bill.
   - If `ORD-801` is dine-in, applying funds satisfies its bill payment gate, but `ORD-801` remains in
     `AwaitingStaffAcceptance`.
   - Staff accepts `ORD-801`. Order releases to the kitchen, emits fresh KDS ticket, and receives its daily order number
     (e.g. `#042`) at release (SP-04). Original order `ORD-100` remains permanently `Expired` with
     `daily_order_number = NULL`.
9. **Scenario 9: Handling Replacement Order Amount Mismatches Reconciled with Refund Policy (Requirement 9):**
   - _Underpayment:_ Late payment of ₹500 is applied to replacement order totaling ₹700. Replacement bill records ₹500
     payment; outstanding liability is ₹200. Order cannot release to kitchen until remaining ₹200 is collected.
   - _Overpayment under Full-Refund-Only Policy (Choice 8.4):_ Late payment of ₹500 is applied to replacement order
     totaling ₹400. Because Full Refund Only is active, the system prevents an unapproved partial cash refund of ₹100.
     The system allocates ₹400 to the replacement bill, while the ₹100 excess remains explicitly tracked in
     `reconciliation_status = 'UnmatchedLatePayment'` as an open unallocated liability (or requires exact-match
     ordering). Zero funds are discarded or silently swallowed.
10. **Scenario 10: Standard Day-Close Blocked by Unmatched Late Payment with Audited Carry-Forward (Requirement 10):**
    - Outlet attempts daily register close with one payment in `reconciliation_status = 'UnmatchedLatePayment'`.
    - Standard register close command is rejected with `409 Conflict (UnresolvedLatePaymentsExist)`.
    - General Manager invokes Audited Operational-Close Override, supplying PIN and reason
      `UnmatchedLatePaymentPendingInvestigation`.
    - Register physically closes; the late payment exception remains open and rolls into the next business day's opening
      reconciliation queue. Daily Z-Report itemizes the dispute under `CarriedForwardLatePayments`.
11. **Scenario 11: Ambiguous Receipt Handling Without Premature Late-Payment Attribution (Requirement 11):**
    - Staff records a confirmed UPI receipt `UPI-7777` where the customer left without identifying their table or order.
    - System ingests the payment with `order_id = NULL`, `bill_id = NULL`, `status = 'Valid'`, and
      `reconciliation_status = 'UnallocatedReceipt'`.
    - Verification: The receipt is held in the manager resolution inbox as an ambiguous unallocated receipt. It is
      **not** falsely labeled as `UnmatchedLatePayment`, nor is it arbitrarily attached to any pending or expired order.
      Standard day close is blocked until resolved or carried forward.

---

### SP-09: Cashier Void Window vs. Statutory Document Timing (KG-01)

- **References:** Q-005, Q-006, Q-007, Q-009, Q-010, Q-024, DEC-017 (Counter Payment Recording Boundary), DEC-028-TAX,
  DEC-034, DEC-037, DEC-039 (POS Immediate Release), DEC-050, DEC-059, DEC-060, DEC-070, DEC-071, KG-01 (Statutory
  Document Timing vs. Cashier Void), SP-03 (Dine-In Table Sessions & Bill Binding), SP-04 (Release-Time Order
  Numbering), SP-06 (Release Gate Separation), SP-07 (Payment Voids & Staged Refunds), SP-08 (Late Payments), Blocker
  B-01, Blocker B-07, Blocker B-09.
- **Current Status:** **OPEN / BLOCKED ON CA CONFIRMATION & PRODUCT OWNER REVIEW** (Critical Path Gap KG-01).
- **Established Canonical Foundations Preserved (Non-Reopenable):**
  1. _Canonical Persisted Order States (SP-04, Blueprint v0.2 §4):_ The persisted `orders.status` vocabulary is strictly
     restricted to seven states: `AwaitingStaffAcceptance`, `AwaitingPayment`, `Released`, `Completed`, `Rejected`,
     `Expired`, `Cancelled`. The word "Accepted" represents a staff domain action or event, **never** an eighth
     persisted order state.
  2. _Dine-In Acceptance and Release Atomicity (Confirmed SP-03):_ For a dine-in QR order in `AwaitingStaffAcceptance`,
     staff acceptance atomically establishes or finds the table session, binds the order to the session bill, and
     transitions `orders.status` directly to `Released`. There is **no persisted intermediate unreleased "Accepted"
     state**.
  3. _Immediate POS Release (DEC-039, SP-04):_ Orders created directly by staff at the POS are immediately committed to
     `Released` upon creation, allocating a daily order number at release.
  4. _Precedence of Physical and Statutory Events:_ A physical kitchen release (`released_at IS NOT NULL`) or statutory
     document issuance (`document_issued_at IS NOT NULL`) permanently terminates cashier self-void eligibility. Elapsed
     clock timers can never override committed physical or statutory milestones.
  5. _Payment-Entry Model (SP-07):_ An erroneous payment entry is corrected via `status: 'Valid' -> 'Voided'` with audit
     logging. A genuine refund of physical money must follow the staged lifecycle `Recorded -> Approved -> Completed`. A
     payment void must **never** disguise a physical refund to bypass statutory correction.
- **Exact Decisions Required:**
  - **Product Owner Decisions (Operational Workflow & UX):**
    1. _Document Trigger Event:_ Whether statutory documents are triggered at bill settlement ($N \ge T$), table-session
       closure, or service handover.
    2. _Cashier Self-Void Window Policy:_ Confirming Option 1 (10-min clock), Option 2 (2–5 min short window), or Option
       3 (State-and-Document-Gated Hybrid with candidate 5-minute default).
    3. _Manager Authorization Matrix:_ Approving the permission thresholds and mandatory reason codes for post-release
       cancellations and kitchen food waste logging.
  - **Chartered Accountant Decisions (Statutory Tax Compliance — Blocker B-01):**
    1. _Supported Seller Tax Profiles:_ Which seller profiles (Regular GST, Composition Scheme, Unregistered) are
       supported in V1 and their corresponding statutory document types.
    2. _B2B Customer Invoicing:_ Whether V1 includes capturing customer legal name, address, and GSTIN at the POS for
       B2B tax invoices, preserving anonymous B2C QR ordering.
    3. _Statutory Numbering & Gapless Mandate:_ Determining whether Indian GST strictly mandates zero missing numbers
       (gapless sequences) or permits auditable sequence gap reporting on system rollbacks.
    4. _Post-Issuance Statutory Corrections:_ Approving whether retail B2C restaurant cancellations require a statutory
       GST Credit Note under CGST Section 34, or route through an administrative accounting adjustment queue.
- **Why It Matters:** Section 31 and Section 34 of the Indian Central Goods and Services Tax (CGST) Act strictly
  prohibit deleting, modifying, or silently voiding issued tax invoices. Conflating payment collection, bill settlement,
  session closure, statutory issuance, and document printing creates severe operational deadlocks or statutory
  non-compliance. Furthermore, allowing elapsed time to override kitchen preparation burns food and triggers physical
  guest disputes.
- **Dependencies:** CA formal confirmation on tax document types, timing, numbering, and credit notes (Blocker B-01);
  Product Owner approval of cashier self-void window and manager authorization matrix (Blocker B-07).

---

#### 1. Separation of Operational Events, Legal Issuance, and Document Rendering

Treating operational billing, payment collection, table-session closure, statutory document issuance, and physical
document printing as interchangeable events is **strictly prohibited**. The backend domain model separates these into
eight distinct lifecycle events:

| Lifecycle Event                          | Domain Entity                                             | Operational Meaning                                                                                                             | Financial / Legal State                                                                                  | Reversibility                                                                                           |
| ---------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| **1. Order Submission**                  | `orders` (`AwaitingStaffAcceptance` or `AwaitingPayment`) | Guest submits dine-in QR order, or counter order awaits upfront payment.                                                        | No financial debt created yet. Unaccepted QR orders have `bill_id = NULL` (SP-03B).                      | Reversible: Staff can reject (`Rejected`) or cancel (`Cancelled`).                                      |
| **2. Order Release to Kitchen**          | `orders` (`Released`), `kitchen_tickets`                  | Order is dispatched to KDS screens and kitchen prep printers. (Dine-in acceptance or POS creation triggers release atomically). | Food ingredients committed. Daily order number allocated (SP-04).                                        | Physical cost incurred. Cancellation requires manager authorization and waste logging.                  |
| **3. Operational Bill Recalculation**    | `bills`, `bill_lines`                                     | Orders attach to bill; gross bill total $T$ recalculated.                                                                       | Outstanding customer liability tracked ($T$). Bill remains `status = 'Open'`.                            | Fully adjustable: Unserved lines can be removed; bill discounts applied.                                |
| **4. Payment Recording & Settlement**    | `payments` ($N$), `bills` ($N \ge T$)                     | Cashier records money received (Cash, Card, UPI). Net received $N$ evaluated.                                                   | Liability satisfied when $N \ge T$. Bill transitions to `status = 'Closed'`, `closure_kind = 'Settled'`. | Payments can be voided (entry error) or refunded. Does **not** automatically mean a document is issued. |
| **5. Table-Session Closure**             | `table_sessions` (`Open` -> `Closed`)                     | Physical dining party vacates table; table freed for next party. Associated bill must be `Closed`.                              | Operational dining session ended.                                                                        | Irreversible operational state.                                                                         |
| **6. Statutory Document Legal Issuance** | `tax_documents` (`Issued`)                                | Formal tax document assigned unique sequential number and stamped with immutable seller snapshot.                               | **Binding statutory liability created.** Document cannot be deleted, altered, or backdated.              | **Irreversible without formal credit note or CA-approved correction.**                                  |
| **7. Document Rendering & Spooling**     | `document_jobs` (`Rendered` / `Printed`)                  | PDF rendered from document snapshot; dispatched to thermal printer or customer display.                                         | Technical delivery state. Independent of financial settlement.                                           | Retried on hardware failure. Does not alter legal or financial state.                                   |
| **8. Post-Issuance Correction**          | `credit_notes` / `dispute_queue`                          | Formal adjustment for returned food, service failure, or billing error after document issue.                                    | Statutory tax liability adjusted. Linked immutably to original tax document.                             | Subject to statutory time limits and CA rules.                                                          |

##### Differentiating Operational Settlement, Legal Issuance, and Technical Rendering:

1. **Settlement Does Not Guarantee Immediate Printing:** A cashier settling a bill completes the financial transaction
   (`bills.status = 'Closed'`). If the thermal printer is out of paper, jammed, or the PDF generation microservice is
   offline, **the financial settlement is NOT rolled back**. Cash collected remains legally in the register.
2. **Legal Issuance vs. Technical Delivery State:**
   - _Legal Issuance State:_ The moment statutory liability is legally recognized and stamped with an immutable serial
     number (status: `Issued`).
   - _Technical Delivery State:_ The rendering and printing lifecycle (`PendingGeneration` -> `Rendered` -> `Printed` /
     `SpoolFailed`).
   - A document may be legally `Issued` while its technical delivery is `PendingGeneration` or retrying in a background
     outbox worker.
3. **CA Decision on Exact Legal Issuance Point (Blocker B-01):**
   - The CA must determine whether statutory issuance occurs at the database commit of settlement (with the document
     number committed in the primary transaction) or whether issuance is legally deferred until document rendering is
     validated.

##### Evaluation of Timing Models:

1. **Model 1: Dine-In at Session Settlement vs. Counter at Payment Recording (Proposed Baseline):**
   - _Dine-In:_ The statutory document is generated when the table bill is settled ($N \ge T$). During the meal, the
     party can order multiple rounds across hours; generating an invoice per round would fragment the table's dining
     into multiple statutory documents.
   - _Counter / Takeaway:_ The statutory document is generated immediately upon payment recording because payment is
     collected upfront before or at release.
   - _Operational Consequence:_ Counter orders cancelled after payment immediately require a post-issuance statutory
     correction rather than a simple pre-issue void.
2. **Model 2: Universal Issuance at Final Service Handover / Checkout:**
   - Statutory document is generated only when all ordered items are handed over to the customer.
   - _Operational Consequence:_ Eliminates post-issuance credit notes for food cancelled during preparation. However,
     quick-service counter customers frequently demand a printed tax invoice immediately upon paying at the register,
     before waiting for pickup.
3. **Model 3: Immediate Operational Receipt, Deferred / On-Demand Statutory Invoice:**
   - System prints an internal POS Receipt upon payment. A formal GST Tax Invoice is generated only if requested (e.g.
     B2B customer providing GSTIN) or auto-generated at end-of-day register close for B2C aggregate sales.
   - _Operational Consequence:_ Eliminates operational void/credit-note conflicts for cashiers. **However, whether
     Indian GST permits deferred B2C invoicing for dine-in restaurants is strictly a CA determination.**

##### Supplementary Orders on Active Table Sessions:

- If a dining party has already paid a bill and subsequently orders additional items, confirmed decision SP-03 dictates
  that adding an order to a closed bill is prohibited. A new supplementary bill is created for the session, which in
  turn generates its own distinct statutory document upon settlement.

---

#### 2. SP-09A: Document Types, Seller Profiles, and Numbering

##### Document Classification:

The backend domain model strictly differentiates five distinct document concepts:

1. **Internal POS Receipt / Order Confirmation:** An operational slip printing order items, table number, daily order
   number, and timestamp. Serves as kitchen token or customer payment confirmation. Carries zero statutory tax standing.
2. **Statutory Tax Invoice:** A formal legal document issued by a regular GST-registered seller. Contains tenant GSTIN,
   sequential invoice number, HSN/SAC codes, CGST/SGST/IGST tax breakdowns, customer GSTIN (if B2B), and mandatory legal
   declarations.
3. **Statutory Bill of Supply:** A legal document issued in lieu of a tax invoice by businesses registered under the
   **GST Composition Scheme** or by businesses supplying wholly exempt items. Does not charge tax to the customer;
   contains the mandatory statutory statement _"Composition taxable person, not eligible to collect tax on supplies"_.
4. **Statutory Credit Note:** A formal legal instrument issued under Section 34 of the CGST Act to reduce the taxable
   value or tax amount of an earlier issued Tax Invoice. Must reference the original Tax Invoice number, date, and
   reason.
5. **Internal Audit Cancellation / Refund Record:** An internal accounting record documenting that a payment was voided
   or cash refunded. Excluded from tax authority returns unless mirrored by a statutory credit note. Operational refund
   slips must **never** be treated as statutory credit notes.

##### Seller Tax Profiles & Document Mapping (CA Decision):

The system must not hardcode Tax Invoice generation for all outlets. The tenant/outlet's `seller_tax_profile` dictates
document behavior:

- _Regular GST Registered:_ Issues **Tax Invoice** for taxable food/beverage; issues statutory **Credit Note** for
  post-issue adjustments.
- _Composition Scheme:_ Issues **Bill of Supply**; tax is not itemized or collected from guests.
- _Unregistered Entities:_ Issues non-statutory **Commercial Bill / Cash Receipt** without tax components.

##### Customer Identification (B2C vs. B2B Scope):

- Confirmed baseline: V1 QR customer ordering is completely anonymous (DEC-023, DEC-031, SP-11). QR orders produce **B2C
  (Business-to-Consumer)** statutory documents without customer name or tax ID.
- Staff POS may optionally support capturing customer legal name, address, and 15-character GSTIN for corporate B2B
  dining. Whether B2B invoicing is supported in V1 remains a pending CA decision (Q-005).

##### Statutory Document Numbering Engine & Gap Handling:

Serial numbering requires separating legal rules, technical mechanisms, and business reporting:

```
[Statutory Rules (CA-Defined)] ──► Consecutive serial, alphanumeric + '-' + '/', <= 16 chars, unique per FY
                                      │
[Technical Mechanism (DB)]    ──► Serialized counter vs Sequence + Gap Log (Concurrency vs Lock Contention)
                                      │
[Business & Audit (PO/Admin)]  ──► Unbroken audit register; reprint tracking without renumbering
```

1. **Statutory Requirements (CA-Dependent):**
   - Section 31 of CGST Rules mandates consecutive serial numbers not exceeding 16 characters, in one or multiple
     series, containing only alphabets, numerals, and special characters (`-` and `/`), unique for a financial year
     (e.g. `INV/26-27/00001`).
   - _Status of Gaplessness:_ **Strict mathematical gaplessness is NOT yet confirmed as a universal legal mandate for
     restaurant POS systems.** In commercial operations, database deadlocks, connection drops, and rollbacks can skip
     sequence values. CA must confirm whether an auditable "Skipped Sequence Register" satisfies tax compliance or if
     strict serialized gaplessness is required.
2. **Technical Mechanism & Concurrency Evaluation:**
   - _Approach A (PostgreSQL `SEQUENCE`):_ High throughput, zero lock contention. However, transactions that roll back
     will leave unallocated gaps in the sequence.
   - _Approach B (Serialized Document Counter Row `FOR UPDATE`):_ Guarantees strict gapless numbering, but serializes
     all checkout transactions across all tills in an outlet, creating severe latency bottlenecks during peak meal
     rushes.
   - _Approach C (Post-Commit Issuance Worker):_ Financial settlement commits without a number; a background singleton
     worker assigns gapless sequential numbers upon confirming successful commit.
3. **Reprint and Duplicate Protection:**
   - The original document record is stored immutably.
   - Reprints never consume a new statutory number.
   - The document is stamped with: `DUPLICATE / REPRINT — ORIGINAL ISSUED AT [TIMESTAMP]`.
   - Every reprint is logged in `document_reprint_events(document_id, staff_id, reason, timestamp)`.

---

#### 3. SP-09B: Cashier Void, Manager Cancellation & Permissions Matrix

Operational progression (kitchen release) and legal progression (statutory issuance) strictly govern cancellation and
void permissions:

```mermaid
flowchart TD
    subgraph PreRelease["Pre-Release Operational Zone (Cashier Self-Void Permitted)"]
        S1["Order in AwaitingStaffAcceptance (Dine-In QR)"]
        S2["Order in AwaitingPayment (Pay-First Counter)"]
    end

    subgraph ReleasedZone["Kitchen Release Milestone (Cashier Self-Void Disabled)"]
        R1["Order in Released (KDS Dispatched / Ticket Printed)"]
        R2["Bill in Open (Lines Recalculated)"]
    end

    subgraph LegalZone["Statutory Document Milestone (Direct Mutation Prohibited)"]
        L1["Bill Settled (N >= T) & Document Issued"]
    end

    S1 -->|Staff Reject / Cancel| Term1["Cancelled / Rejected (No Waste, Bill Null)"]
    S2 -->|Cashier Cancel (No Money)| Term2["Cancelled (No Waste)"]
    S1 -->|Staff Accept (Atomic SP-03)| R1
    S2 -->|Payment Satisfied (SP-06)| R1

    R1 -->|Manager PIN Cancel| Term3["Cancelled with Waste (KDS Alert, Number Preserved)"]
    R1 -->|Settlement N >= T| L1

    L1 -->|Manager Credit Note / Dispute| Term4["Issued Doc Immutable (Credit Note Generated)"]
```

##### Evaluated Operational Actions Across Canonical States:

1. **Rejecting or Cancelling an Unaccepted Dine-In QR Order (`AwaitingStaffAcceptance`):**
   - _State:_ Order is unaccepted; KDS ticket has not been emitted; `orders.bill_id = NULL` (SP-03B).
   - _Action:_ Staff/Cashier can reject (`Rejected`) or guest/staff can cancel (`Cancelled`).
   - _Impact:_ Terminal state reached. Zero kitchen waste. No bill impact (`bill_id` remains `NULL`). Zero statutory
     impact.
2. **Cancelling a Pre-Release Pay-First Order (`AwaitingPayment`):**
   - _State:_ Order is waiting for counter payment prior to release.
   - _Action:_ Cashier self-void/cancellation permitted within the active time window.
   - _Impact:_ Order transitions to `Cancelled`. If partial cash was already recorded, **it cannot be erased via a
     payment void**. It must be refunded via the staged refund lifecycle (`Recorded -> Approved -> Completed`) under
     SP-07.
3. **Cancelling an Order After Kitchen Release (`Released`):**
   - _State:_ Order is `Released`. KDS ticket is active; preparation may be underway.
   - _Permission:_ **Cashier self-void is strictly DISABLED.** Requires **Manager Authorization** (Manager PIN /
     elevated role).
   - _Impact:_
     - Order transitions to `Cancelled`.
     - Order **retains its daily order number** (SP-04); numbers are never recycled.
     - Backend emits a high-priority **KDS Cancellation Event** and prints a cancellation ticket at kitchen stations.
     - Mandatory operational reason code recorded: `CustomerWalkedOut`, `KitchenDefect`, `ItemUnavailable`,
       `AccidentalRelease`.
     - Food waste audit record logged for inventory reconciliation.
4. **Line Item Adjustments Before vs. After Release:**
   - _Unreleased Line:_ Staff can remove line; bill total $T$ recomputed.
   - _Released Line:_ Removing a line after release requires Manager authorization, triggers KDS line-cancellation
     alert, and recalculates $T$.
5. **Post-Document Order or Bill Corrections:**
   - _State:_ Statutory document has been assigned a sequential number (status: `Issued`).
   - _Permission:_ **Cashier self-void is strictly PROHIBITED.**
   - _Impact:_ The original statutory document is **completely immutable**. The manager initiates a formal correction
     workflow (Credit Note or CA dispute queue).
6. **Payment Entry Void vs. Physical Refund (SP-07 Compliance):**
   - _Payment Void (`status: 'Valid' -> 'Voided'`):_ Corrects cashier typographical or tender selection errors during
     the shift. Excluded from $N$. Logged with manager audit trail.
   - _Manual Refund (`payment_refunds`):_ Represents actual money returned to the guest. Follows staged lifecycle:
     `Recorded -> Approved -> Completed`. Only `Completed` refunds reduce $N$. A void must never be used to reverse real
     receipts to dodge credit notes.
7. **Six Mutually Distinct Correction Concepts:**
   - _Order Cancellation:_ Halts kitchen work; sets order to `Cancelled`.
   - _Bill Adjustment / Write-Off:_ Modifies bill lines or closes unpaid bill as `WrittenOff` (SP-10).
   - _Payment Void:_ Invalidates an erroneous data-entry payment row (SP-07).
   - _Physical Refund:_ Returns cash or initiates card reversal to guest (SP-07).
   - _Statutory Credit Note:_ Legal tax instrument reducing issued Tax Invoice liability under CGST Section 34.
   - _CA / Finance Administrative Exception:_ Offline tax reconciliation when in-store credit notes are disallowed.

##### Permissions & Impact Summary Table:

| Action                                    | Canonical Order State     | Allowed Roles           | Mandatory Reason? | Daily Order Number Preserved? | KDS Event Emitted?              | Bill Impact                    | Statutory Status                          |
| ----------------------------------------- | ------------------------- | ----------------------- | ----------------- | ----------------------------- | ------------------------------- | ------------------------------ | ----------------------------------------- |
| **Reject Unaccepted QR Order**            | `AwaitingStaffAcceptance` | Cashier, Staff, Manager | Yes               | N/A (Not allocated)           | No (Never dispatched)           | None (`bill_id = NULL`)        | None Issued                               |
| **Cancel Pre-Release Pay-First Order**    | `AwaitingPayment`         | Cashier, Manager        | Yes               | N/A (Not allocated)           | No (Never dispatched)           | Unlinks lines; refunds if paid | None Issued                               |
| **Cancel Released Order (Pre-Cook)**      | `Released`                | Manager Only (PIN)      | Yes               | **Yes** (Preserved)           | **Yes** (Cancel banner)         | Excludes lines from $T$        | None Issued                               |
| **Cancel Released Order (In-Prep/Waste)** | `Released`                | Manager Only (PIN)      | Yes               | **Yes** (Preserved)           | **Yes** (Recall ticket + waste) | Excludes lines from $T$        | None Issued                               |
| **Adjust Line Item (Unreleased)**         | Pre-release               | Staff, Manager          | Optional          | N/A                           | No                              | Recalculates $T$               | None Issued                               |
| **Adjust Line Item (Released)**           | `Released`                | Manager Only (PIN)      | Yes               | Yes                           | **Yes** (Line cancel alert)     | Recalculates $T$               | None Issued                               |
| **Post-Document Correction**              | `Completed` / `Released`  | Manager Only (PIN)      | Yes               | Yes                           | Yes (if prep active)            | **Frozen** ($T$ immutable)     | **Issued & Immutable** (Credit Note req.) |
| **Void Erroneous Payment Entry**          | Any (Bill Open)           | Manager / Auth Cashier  | Yes               | Irrelevant                    | No                              | Reduces $N$, leaves $T$ intact | None Issued (or pre-issue)                |
| **Physical Cash / Card Refund**           | Any                       | Manager Only (PIN)      | Yes               | Irrelevant                    | No                              | Reduces $N$ on `Completed`     | Post-Document (Credit Note req.)          |

---

#### 4. SP-09C: Self-Void Duration & Operational Gate Invariants

##### Policy Evaluation:

| Policy                                                                     | Mechanism                                                                                                                                                                          | Strengths                                                                                                                  | Operational Vulnerability                                                                                            |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| **Option 1: Fixed 10-Minute Clock Window**                                 | Cashier can self-void any order within 10 minutes of creation.                                                                                                                     | Simple rule for staff.                                                                                                     | **Fatal flaw:** Ignores kitchen preparation and billing. Allows cashier to void a coffee after customer consumed it. |
| **Option 2: Shorter Configurable Window (e.g. 2–5 minutes)**               | Tenant configures short cutoff (e.g. 180 seconds).                                                                                                                                 | Reduces unauthorized void exposure.                                                                                        | Clock alone still fails if kitchen releases in 30 seconds.                                                           |
| **Option 3: State-and-Document-Gated Hybrid Policy (Recommended Default)** | Self-void permitted within a configurable window (candidate: 5 minutes) **UNLESS** the order is released to the kitchen OR a statutory document is issued, whichever occurs first. | **100% physically and legally safe:** Physical release or statutory issuance immediately terminates self-void eligibility. | Cashier must summon manager once release or billing commits.                                                         |

##### Operational Gate Invariant Formula:

Cashier self-void eligibility is strictly governed by the following server-side condition:

$$\text{SelfVoidEligible} = (\text{clock\_timestamp}() \le \text{created\_at} + \Delta t_{\text{window}}) \land (\text{released\_at IS NULL}) \land (\text{document\_issued\_at IS NULL}) \land (\text{status} \in \{\text{'AwaitingStaffAcceptance'}, \text{'AwaitingPayment'}\}) \land (\text{net\_recorded\_payments} = 0)$$

- **Server-Authoritative Enforcement:** Client-submitted timestamps are never trusted. All evaluations use database
  `clock_timestamp()`.
- **Precedence Over Clock:** A kitchen release (`released_at IS NOT NULL`) or statutory document generation
  (`document_issued_at IS NOT NULL`) **instantly and permanently closes the self-void window**, even if zero seconds of
  elapsed clock time have expired.
- **Concurrency & Race Conditions:**
  - _Race 1 (Self-Void vs. Kitchen Release):_ If cashier submits a self-void while staff concurrently accepts/releases
    the order, transactions execute under row-level locking. If release commits first, the self-void is rejected with
    `409 Conflict (OrderAlreadyReleased)`.
  - _Race 2 (Self-Void vs. Statutory Document Issuance):_ If cashier submits a self-void while payment settlement
    commits a document, the self-void is rejected with `409 Conflict (StatutoryDocumentAlreadyIssued)`.

---

#### 5. Post-Issuance Corrections and Credit Notes (KG-01)

##### Legal Basis & Integrity Requirements:

Under Section 34 of the Indian CGST Act, once a Tax Invoice has been issued to a customer, it cannot be deleted,
modified, or silently replaced. Doing so invalidates customer tax filings, breaks statutory audit trails, and
constitutes statutory non-compliance.

##### Proposed Audit-Linked Correction Workflow (`PROPOSED — NOT APPROVED`, CA-Dependent):

When a change is required after a statutory document has been issued:

1. **Immutability of Original Document:** The row in `tax_documents` remains permanently immutable.
2. **Manager Authentication:** The correction must be authorized by an authenticated Manager with credentials, manager
   PIN, and mandatory statutory reason code (`DeficiencyInService`, `ItemReturned`, `CorrectionInBilling`,
   `OrderCancelledPostDelivery`).
3. **Creation of Statutory Credit Note (Candidate Design):**
   - System creates an immutable record in `credit_notes`:
     - `credit_note_number VARCHAR(16) NOT NULL UNIQUE` (sequential series)
     - `original_tax_document_id UUID NOT NULL REFERENCES tax_documents(id)`
     - `reason_code TEXT NOT NULL`, `authorized_by_staff_id UUID NOT NULL`
     - `taxable_amount_reduction_paise INTEGER NOT NULL`, `tax_amount_reduction_paise INTEGER NOT NULL`
     - `total_reduction_paise INTEGER NOT NULL`
4. **Credit Note vs. Refund Execution:**
   - A Credit Note is a **statutory tax adjustment** (reduces tax liability).
   - A Refund is a **physical cash/banking payout** (reduces net valid money $N$ via `payment_refunds`).
   - A post-document refund generates **both**: a `credit_notes` record and a `payment_refunds` record.
5. **Fallback if CA Disallows In-Store B2C Credit Notes:**
   - If CA confirms that retail restaurants cannot issue individual credit notes for B2C walk-ins, the system routes the
     correction to an **Administrative Dispute Queue**:
     - Physical cash is refunded and recorded in `payment_refunds`.
     - The original Tax Invoice remains unadjusted in the operational database.
     - The discrepancy is exported to the tenant's accounting portal for end-of-month GSTR-1 aggregated tax filing
       adjustment.

---

#### 6. Reconciled Billing and Tax Edge Cases

The following edge cases must be handled without making unverified legal assumptions:

1. **Partially Paid Bills ($0 < N < T$):** A statutory tax document **must not be issued** on a partial payment. Issuing
   an invoice for $T$ before full settlement creates statutory tax liability for uncollected funds, while issuing
   partial invoices fragments tax reporting.
2. **Multiple Payment Records (Split Tenders):** A bill settled via multiple tenders (e.g. ₹500 Cash + ₹700 UPI)
   produces **exactly one statutory document** for total $T$. The document breaks down the underlying payment records,
   but its sequential serial number remains singular.
3. **Line Item Adjustments Before Issuance:** Removing an item before document generation directly recalculates gross
   total $T$ and updates the bill lines. The eventual document is issued for the recalculated amount without credit
   notes.
4. **Changes After Document Issuance:** Order lines on an issued document are **frozen forever**. Additional items
   ordered by the same table must open a new supplementary bill.
5. **Dine-In Table Settlement vs. Table Closure:** Settlement ($N \ge T$) marks `bills.status = 'Closed'` and triggers
   document generation. Table closure (`table_sessions.status = 'Closed'`) occurs when the guests physically vacate.
6. **Walkout Write-Offs ($N < T$):** Authorized manager walkout closure records `closure_kind = 'WrittenOff'`. As
   established in SP-10, gross supplied total $T$ remains immutable. Whether a Tax Invoice is issued for full $T$
   (retaining full GST liability as bad debt) or whether no document is issued depends strictly on pending CA
   confirmation (Q-008).
7. **Document Reprints:** Reprints never consume a new sequential number. The system outputs the original document
   record with a prominent header/watermark: `DUPLICATE / REPRINT — ORIGINAL ISSUED AT [TIMESTAMP]`.
8. **PDF / Hardware Failures:** Financial settlement commits independently of rendering. An offline thermal printer or
   rendering crash logs an outbox event and retries without rolling back the register's cash balance.

---

#### 7. Concrete Acceptance Tests

Before implementation of SP-09 can proceed, the following 12 testable acceptance scenarios must be validated. Scenarios
involving legal document behavior are conditioned on CA approval of baseline assumptions:

1. **Scenario 1: Unaccepted Dine-In QR Order Rejection / Cancellation (Requirement 1):**
   - _Precondition:_ Dine-in QR order `ORD-101` is submitted and sits in `AwaitingStaffAcceptance`
     (`orders.bill_id = NULL`, zero KDS tickets emitted).
   - _Action:_ Staff rejects order with reason `KitchenAtCapacity`, or customer cancels.
   - _Result:_ Request succeeds (`200 OK`). `ORD-101.status` transitions directly to `Rejected` (or `Cancelled`).
     `orders.bill_id` remains `NULL`. Zero kitchen events or print jobs emitted; zero daily order numbers allocated.
2. **Scenario 2: Acceptance and Release Atomicity (Requirement 2):**
   - _Precondition:_ Dine-in QR order `ORD-102` is in `AwaitingStaffAcceptance`.
   - _Action:_ Staff clicks "Accept Order".
   - _Result:_ Transaction executes under SP-03: table session is bound, bill is linked, and `ORD-102.status`
     transitions directly from `AwaitingStaffAcceptance` to `Released`. System does **not** persist an intermediate
     `Accepted` status. Daily order number allocated; KDS ticket dispatched.
3. **Scenario 3: Pre-Release Payment-Gated Order Cancellation (Requirement 3):**
   - _Precondition:_ Counter order `ORD-103` is in `AwaitingPayment`. Cashier recorded ₹200 cash toward a ₹500 bill ($0
     < N < T$).
   - _Action:_ Customer cancels before full payment and before release.
   - _Result:_ Cashier attempts to cancel order. Backend validates that recorded money exists. Order cannot be silently
     erased via a payment void. Backend creates a staged refund in `payment_refunds` for ₹200 (`status = 'Recorded'`),
     transitions order to `Cancelled`, and leaves audit trail.
4. **Scenario 4: Time-Window Expiry on Unreleased Order (Requirement 4):**
   - _Precondition:_ Configured self-void window is 5 minutes. Pay-first order `ORD-104` has been in `AwaitingPayment`
     for 6 minutes (`released_at IS NULL`, no tax document issued).
   - _Action:_ Cashier attempts self-void without manager PIN.
   - _Result:_ Request rejected (`403 Forbidden - SelfVoidWindowExpired`). Even though unreleased, elapsed time exceeds
     5 minutes; cancellation now requires Manager PIN.
5. **Scenario 5: Release Wins the Race Against Self-Void (Requirement 5):**
   - _Precondition:_ Dine-in QR order `ORD-105` is in `AwaitingStaffAcceptance`.
   - _Action:_ Staff Member A accepts order (committing release) while Cashier B concurrently clicks self-void.
   - _Result:_ Release commits first, transitioning order to `Released` and allocating daily order number `#042`.
     Cashier B's self-void transaction fails validation and is rejected
     (`409 Conflict - OrderAlreadyReleasedToKitchen`). Cancelling `#042` now requires Manager PIN, emits a KDS
     cancellation alert, and logs food waste.
6. **Scenario 6: Document Issuance Wins the Race Against Cashier Mutation (Requirement 6):**
   - _Precondition:_ Counter bill is paid ($N \ge T$); statutory document generation transaction commits.
   - _Action:_ Cashier invokes `DELETE /bills/:id` or attempts to remove an order line.
   - _Result:_ Request rejected (`409 Conflict - StatutoryDocumentIssuedImmutable`). Direct mutation of documented bills
     is blocked. Any correction must follow the manager-authorized post-issuance correction path.
7. **Scenario 7: Multiple Payment Tenders Produce Single Statutory Document (Requirement 7):**
   - _Precondition:_ Bill total $T = ₹1,200$. Cashier records ₹500 Cash, then ₹700 UPI.
   - _Action:_ Cashier completes second payment, satisfying $N \ge T$.
   - _Result:_ Exactly **one** Tax Invoice is generated for ₹1,200 upon the second payment. Invoice itemizes both tender
     records. Zero intermediate or duplicate documents created.
8. **Scenario 8: Settlement Commits Successfully When Document PDF Rendering Fails (Requirement 8):**
   - _Precondition:_ Dine-in party pays cash; cashier executes table settlement. PDF render worker is offline.
   - _Action:_ Backend executes settlement transaction.
   - _Result:_ Financial settlement commits: `bills.status = 'Closed'`, `table_sessions.status = 'Closed'`. Cashier
     register records cash. Document record is assigned sequential number in database; document delivery status is
     marked `PendingGeneration` in outbox. Table is freed immediately for next guest; PDF is generated upon worker
     recovery.
9. **Scenario 9: Document Reprint Preserves Identity and Consumes No New Number (Requirement 9):**
   - _Precondition:_ Tax Invoice `INV/26-27/00090` was issued. Customer asks for duplicate copy.
   - _Action:_ Cashier clicks "Reprint Invoice".
   - _Result:_ System outputs document with identical serial number `INV/26-27/00090` and watermark
     `DUPLICATE / REPRINT`. Zero new sequential numbers consumed; audit event logged in `document_reprint_events`.
10. **Scenario 10: Erroneous Payment Entry Void vs. Genuine Refund (Requirement 10):**
    - _Payment Void:_ Cashier taps "Cash ₹5,000" instead of "Cash ₹500" on an open bill. Cashier immediately voids
      entry. Payment transitions `status: 'Valid' -> 'Voided'`; $N$ drops by ₹5,000. Audit event logged in
      `payment_events`.
    - _Physical Refund:_ Customer paid ₹400; order is subsequently cancelled post-release. Manager initiates refund. Row
      inserted in `payment_refunds` with `status = 'Recorded'`. Net $N$ is NOT reduced until cashier physically hands
      cash to guest and marks `status = 'Completed'`.
11. **Scenario 11: Pre-Issuance Line Item Adjustment vs. Post-Issuance Immutability (Requirement 11):**
    - _Pre-Issuance:_ Dessert spilled prior to billing. Manager removes line item from open bill. Gross total $T$ drops
      from ₹900 to ₹700. When customer pays, document issues for ₹700 without credit notes.
    - _Post-Issuance:_ Customer discovers food issue after paying and receiving invoice for ₹900. Bill lines and
      original Tax Invoice are immutable. Manager invokes post-issuance correction, creating Credit Note for ₹200
      (conditional on CA approval).
12. **Scenario 12: Partial Payment and Walkout Write-Off Document Treatment (Requirement 12):**
    - _Precondition:_ Dine-in party consumed ₹1,500 of food, paid ₹500 cash, and walked out without paying remaining
      ₹1,000.
    - _Action:_ Manager executes walkout write-off closure under SP-10 (`status = 'Closed'`,
      `closure_kind = 'WrittenOff'`).
    - _Result:_ Operational bill closes with `written_off_amount = 100000` paise. System follows CA-conditional document
      rule: output GST on the ₹1,000 bad debt remains payable or routes to the CA tax filing queue without synthesizing
      an unapproved credit note.

---

#### 8. Schema and Implementation Dependencies

Implementation of SP-09 directly blocks the physical schema authoring for statutory tax documents and credit notes:

```mermaid
erDiagram
    BILLS ||--o{ TAX_DOCUMENTS : generates
    TAX_DOCUMENTS ||--|{ TAX_DOCUMENT_LINES : contains
    TAX_DOCUMENTS ||--o{ CREDIT_NOTES : corrected_by
    CREDIT_NOTES ||--|{ CREDIT_NOTE_LINES : contains
    TAX_DOCUMENTS ||--o{ DOCUMENT_REPRINT_EVENTS : audited_by
    BILLS ||--o{ PAYMENTS : receives
    PAYMENTS ||--o{ PAYMENT_REFUNDS : refunded_by
    PAYMENTS ||--o{ PAYMENT_EVENTS : audited_by
```

##### Open Blockers & Required Sign-Offs:

1. **Blocker B-01 / Q-005, Q-006, Q-007, Q-010 (Chartered Accountant Sign-Off):**
   - Formal confirmation of supported seller tax profiles (Regular vs Composition vs Unregistered).
   - Formal confirmation of document generation trigger (settlement vs payment vs handover).
   - Approval of credit note workflow and legal requirements under CGST Section 34 for retail B2C dining.
   - Statutory 16-character numbering series format, financial year reset policy, and gap-handling requirements.
2. **Blocker B-07 / Q-024 (Product Owner Sign-Off):**
   - Approval of the hybrid operational/time self-void policy (Option 3) and default duration (5 minutes).
   - Approval of the Manager Authorization Matrix for post-release order cancellations and food waste logging.

---

### SP-10: Walkout Write-Off Accounting & Bill Lifecycle Modeling

- **References:** Q-008, Q-011, DEC-028-TAX, DEC-035, DEC-059, Blocker B-01, Pre-Schema Blocker (M04), Migration Plan
  Area E, SP-03 (Dine-In Table Sessions & Bill Binding), SP-05 (ZeroDue Settlement Controls), SP-06 (Release Gate
  Separation), SP-07 (Payment Voids & Staged Refunds), SP-08 (Late Payments), SP-09 (Statutory Document Timing).
- **Current Status:**
  - _Write-Off Accounting Invariants:_ **CONFIRMED** (Non-Reopenable Project Rule).
  - _V1 Schema & Domain Lifecycle Modeling:_ **PROPOSED FOR PRODUCT OWNER REVIEW — NOT APPROVED** (Option A vs. Option
    B).
  - _Statutory Tax Treatment & Bad-Debt Relief:_ **OPEN / BLOCKED ON CA CONFIRMATION** under Blocker B-01 / Q-008.
- **Established Canonical Foundations Preserved (Non-Reopenable):**
  1. _Walkout Write-Off Accounting Invariant:_ A manager-authorized walkout write-off is permitted **only** when the
     bill remains unpaid in whole or in part ($N < T$) and the customer has physically departed without paying or the
     walkout condition has genuinely occurred.
  2. _Net Payment Position and Loss Formula:_ The authoritative written-off loss is derived server-side strictly as
     $\text{written\_off\_amount\_paise} = T - N$.
  3. _Gross Bill Total $T$ and Item Immutability:_ A write-off represents an accounting recognition of an unrecovered
     operational loss; it does **not** mean money was received. A write-off must **never** reduce or rewrite the gross
     bill total $T$, alter historical item lines, quantities, unit prices, or calculated tax components to make the bill
     look paid.
  4. _Distinct Accounting Actions:_ A write-off is **not** a payment void (which corrects a cashier entry mistake under
     SP-07) and is **not** a physical refund (which returns actual money under SP-07).
  5. _Closed Bill Terminal Gate:_ Under the established lifecycle rules, a bill can reach a closed terminal state
     **only** through a valid full settlement ($N \ge T$) or an authorized manager walkout write-off ($N < T$).
  6. _Table Session and Bill Lifecycle Reconciliation (SP-03 Alignment):_ Physical table occupancy (`table_sessions`)
     and financial bill accounting (`bills`) are distinct domain concepts. Session closure does not itself settle or
     write off the bill, and a bill's financial classification (`closure_kind = 'Settled'` vs. `'WrittenOff'`)
     represents financial outcome rather than table occupancy. Under the confirmed SP-03 lifecycle (SP-03C, DR v0.7
     §5.4), the bill must reach an eligible terminal financial outcome through ordinary settlement ($N \ge T$) or
     authorized manager write-off ($N < T$) before or at the time the associated table session closes. A walkout may
     close both the bill and the session, but the bill's `closure_kind` and the session's physical lifecycle continue to
     represent separate facts. SP-10 introduces no unapproved exception allowing a table session to close while its bill
     remains open.
  7. _Net Payment Definition (SP-05, SP-07):_ Authoritative net payments $N = \sum \text{Valid Payments} - \sum
     \text{Completed Refunds}$. Voided payment entries are excluded; refunds reduce $N$ **only** upon reaching
     `Completed`.
  8. _Concurrency Invariant (Bill-Scoped Financial Operations vs. Unallocated Receipts):_ All bill-scoped financial
     operations modifying an existing bill's payable amount or net payment position (recording payments against a bill,
     bill-linked payment voids, refund completions affecting bill totals, line adjustments, settlement, and walkout
     write-off) must transactionally serialize against the parent bill row (or an equally safe, explicitly documented
     mechanism). Locking only currently existing payment rows is strictly insufficient to prevent race conditions
     against concurrent payment inserts, adjustments, settlements, and write-offs. Unallocated or unmatched receipts
     with no legitimate bill (`payments.bill_id = NULL` under SP-08) follow SP-08 idempotency and reconciliation
     controls without inventing a parent bill; subsequent allocation to a bill or replacement order must serialize under
     proper locks in a consistent transaction.
- **Exact Decisions Required from Product Owner:**
  1. **Choice 10.1: Bill Lifecycle Schema & Domain Modeling (Option A vs. Option B):**
     - _Option A (Separate Lifecycle Status and Closure Kind — Recommended):_ Model structural state via
       `status IN ('Open', 'Closed')` and operational termination via `closure_kind IN ('Settled', 'WrittenOff')`.
     - _Option B (Compound Status):_ Encode closure circumstance directly into compound status enum values:
       `status IN ('Open', 'ClosedSettled', 'ClosedWrittenOff')`.
  2. **Choice 10.2: Canonical Terminology Alignment:**
     - Confirm adoption of `status = 'Closed'` with `closure_kind = 'WrittenOff'` under Option A (or compound
       `ClosedWrittenOff` under Option B), formally retiring the ambiguous draft phrase `ClosedWriteOff`.
  3. **Choice 10.3: Closure Reason Data Representation:**
     - _Option 1 (Required Free-Text):_ Required non-empty string `closure_reason TEXT` validated to contain
       non-whitespace characters (`~ '\S'`).
     - _Option 2 (Standardized Category Code + Optional Notes):_ Structured code `closure_reason_code TEXT NOT NULL`
       from an approved enum/lookup list, accompanied by optional freeform notes `closure_notes TEXT NULL`.
  4. **Choice 10.4: Manager Authorization & Re-Authentication Policy:**
     - Confirm that walkout write-offs strictly require elevated role permissions (`Manager` / `Supervisor`) and
       explicit re-authentication (Manager PIN) at execution time.
- **Decisions Blocked on Chartered Accountant Confirmation (Blocker B-01 / Q-008):**
  1. _Statutory Tax Liability on Unpaid Supplies:_ Whether output GST remains legally payable on the full supplied value
     $T$ as unrecovered bad debt, or if tax relief is permitted under Indian GST law.
  2. _Credit Note Eligibility:_ Whether customer walkouts legally qualify for statutory GST Credit Notes under CGST
     Section 34.
  3. _Statutory Document Issuance & Timing:_ Whether a Tax Invoice is issued for a written-off bill, and how
     discrepancies are reported in monthly GSTR-1 and GSTR-3B filings (cross-referencing SP-09).
- **Why It Matters:** Unblocks the physical schema DDL for `bills` in migration `M04`. Prevents architectural debt,
  lifecycle state conflation, and confusing naming conventions across backend services, OpenAPI clients, and reporting
  ledgers. Resolves whether an unpaid walkout reduces GST liability or represents unrecovered bad debt.
- **Dependencies:** Product Owner decision on modeling option (unblocks migration `M04`); CA formal confirmation on
  statutory tax treatment (Blocker B-01 / Q-008); SP-03 (table session lifecycle); SP-05 (ZeroDue settlement); SP-07
  (staged refunds & payment voids).

---

#### 1. Separation of Product Owner Decisions from CA-Dependent Tax Decisions

To prevent development deadlock, the governance of SP-10 is strictly divided into two independent spheres:

```mermaid
flowchart TD
    subgraph PO["Product Owner Decisions (Immediate Schema Blockers for M04)"]
        PO1["Lifecycle Modeling: Option A (Separate) vs Option B (Compound)"]
        PO2["Canonical Naming: 'Closed' + 'WrittenOff' vs Compound Enum"]
        PO3["Manager Authorization & Audit Invariants: PIN, Reason, T - N"]
        PO4["Reason Field Design: Freeform Text vs Structured Category Code"]
        PO5["Table Session & Bill Reconciliation: Distinct concepts; Session closes on terminal bill"]
    end
    subgraph CA["Chartered Accountant Decisions (Statutory Tax & Reporting — B-01)"]
        CA1["GST Bad-Debt Relief: Output GST payable or Credit Note allowed?"]
        CA2["Statutory Document Handling: Is Tax Invoice issued on walkout?"]
        CA3["Statutory Filing Classification: GSTR-1 & GSTR-3B reporting rules"]
    end
    PO -->|Unblocks M04 Schema DDL| M04["Migration M04 (bills table)"]
    CA -->|Unblocks Tax Registers & Schema| TaxDocs["Tax Document & Credit Note Tables"]
```

1. **What the Product Owner Decides (Unblocks Migration `M04`):**
   - The structural column representation and integrity rules in the PostgreSQL `bills` table.
   - The lifecycle state machine governing bill transitions (`Open -> Closed`).
   - The audit and data-integrity constraints enforcing that walkouts record manager identity, non-empty reason, and
     exact loss amount.
   - _Confirmation:_ Product Owner approval of the schema model **does NOT resolve, assume, or bypass** the statutory
     tax treatment.
2. **What Remains Blocked on CA Confirmation (Does NOT Block `M04`):**
   - Statutory tax treatment under Indian GST law for unpaid supplies (Q-008).
   - Whether bad debt from a customer walkout permits issuing a GST Credit Note under Section 34 of the CGST Act to
     reduce output tax liability.
   - Whether an issued Tax Invoice must be cancelled, adjusted, or preserved in full.
   - _Guardrail:_ The operational schema for `bills` accommodates both outcomes because gross total $T$ and tax
     components remain immutable; statutory document adjustments are recorded in separate `tax_documents` and
     `credit_notes` tables once the CA rules (SP-09).

---

#### 2. The Two Modeling Options for Product Owner Decision

##### Option A — Separate Lifecycle Status and Closure Kind (Recommended `PROPOSED — NOT APPROVED`)

- **Bill Lifecycle Column:** `status TEXT NOT NULL CHECK (status IN ('Open', 'Closed'))`.
- **Bill Closure Kind Column:** `closure_kind TEXT NULL CHECK (closure_kind IN ('Settled', 'WrittenOff'))`.
- **Operational Rule:** `closure_kind` is strictly `NULL` while the bill is `Open`, and must be assigned either
  `'Settled'` or `'WrittenOff'` when transitioning to `'Closed'`.
- **Illustrative Audit Columns:**
  - `written_off_amount_paise INTEGER NOT NULL DEFAULT 0 CHECK (written_off_amount_paise >= 0)`
  - `closed_by_staff_id UUID NULL REFERENCES staff_users(id)`
  - `closure_reason TEXT NULL`
  - `closed_at TIMESTAMPTZ NULL`

##### Option B — Compound Status

- **Bill Status Column:** `status TEXT NOT NULL CHECK (status IN ('Open', 'ClosedSettled', 'ClosedWrittenOff'))`.
- **Operational Rule:** The reason for closure is fused directly into the primary status enum.

##### Detailed Architectural Comparison:

| Evaluation Dimension                   | Option A: Separate Status & Closure Kind (Recommended)                                                                                                                                                      | Option B: Encode Closure in Compound Status                                                                                                                                                                            |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Schema Representation**              | `status`: `'Open'`, `'Closed'`<br>`closure_kind`: `NULL`, `'Settled'`, `'WrittenOff'`                                                                                                                       | `status`: `'Open'`, `'ClosedSettled'`, `'ClosedWrittenOff'`                                                                                                                                                            |
| **Lifecycle State Machine**            | **Clean & Binary:** A bill is either actively collecting lines/payments (`Open`) or terminal/immutable (`Closed`). Exactly mirrors `table_sessions` lifecycle (`Open` / `Closed`).                          | **Conflated:** Blends the structural lifecycle state (is the bill open or terminal?) with the operational business reason for termination.                                                                             |
| **Operational Querying**               | **Simple & Safe:**<br>• Active bills: `WHERE status = 'Open'`<br>• Terminal bills: `WHERE status = 'Closed'`<br>• Walkout losses: `WHERE closure_kind = 'WrittenOff'`                                       | **Complex & Error-Prone:**<br>• Active bills: `WHERE status = 'Open'`<br>• Terminal bills: `WHERE status IN ('ClosedSettled', 'ClosedWrittenOff')`<br>Omission of any compound state leads to silent operational bugs. |
| **Database Integrity & Constraints**   | **Strict SQL Enforcement:** Clean `CHECK` constraints verify that `Open` bills cannot have a `closure_kind`, while `Closed` bills must have a valid `closure_kind`.                                         | **Fragile SQL Enforcement:** Rules on `written_off_amount`, authorizer, and reason must be checked conditionally against specific status string values.                                                                |
| **Reporting & BI Dimensions**          | **Orthogonal Dimensions:** Separates the _Lifecycle Dimension_ (`Open`/`Closed`) from the _Settlement Dimension_ (`Settled`/`WrittenOff`). Clean aggregation of receivables vs write-offs.                  | **Coupled Dimensions:** Forces analytical queries to parse or map status strings to determine whether revenue was collected or lost.                                                                                   |
| **Extensibility & Future Maintenance** | **High:** Introducing future closure kinds (e.g. `Voided`, `Merged`, `AdministrativeCorrection`) requires adding an enum value to `closure_kind` without modifying the core `Open -> Closed` state machine. | **Low:** Every new closure circumstance expands the top-level status enum, requiring updates to state machine transition tables, OpenAPI types, and queries.                                                           |
| **Alignment with DR v0.7**             | **Direct:** Fully honors DR v0.7 §3.1 and §5.5 which explicitly designates this concept as a **"closure kind"**.                                                                                            | **Indirect:** Overrides DR v0.7 by promoting closure kinds into top-level lifecycle states.                                                                                                                            |

##### State & Closure Kind Field Matrix (Truth Table):

To eliminate ambiguous or inconsistent database states, the schema strictly enforces the following field matrix:

| State Combination            | `status`   | `closure_kind` | `closed_at` | `closed_by_staff_id`            | `closure_reason`                        | `written_off_amount_paise` |
| ---------------------------- | ---------- | -------------- | ----------- | ------------------------------- | --------------------------------------- | -------------------------- |
| **Active / Open Bill**       | `'Open'`   | `NULL`         | `NULL`      | `NULL`                          | `NULL`                                  | `0` (Strictly zero)        |
| **Closed / Settled Bill**    | `'Closed'` | `'Settled'`    | `NOT NULL`  | `NOT NULL` (Cashier / Staff ID) | `NULL` (Strictly null; no stale reason) | `0` (Strictly zero)        |
| **Closed / WrittenOff Bill** | `'Closed'` | `'WrittenOff'` | `NOT NULL`  | `NOT NULL` (Manager ID)         | `NOT NULL` & `closure_reason ~ '\S'`    | `> 0` (Strictly positive)  |

##### Illustrative PostgreSQL CHECK Constraints for Migration `M04`:

In PostgreSQL, a `CHECK` constraint evaluates to `TRUE`, `FALSE`, or `NULL` (unknown), and passes unless it evaluates
explicitly to `FALSE`. To prevent expressions involving nullable columns from evaluating to `NULL` and silently
bypassing validation, the illustrative constraints explicitly specify all field states and guards:

```sql
-- Illustrative SQL Check Constraints for M04 (Provisional pending PO approval of Option A)

-- 1. Lifecycle and metadata coherence constraint
-- Guarantees that Open bills contain zero closure metadata, while Closed bills must be stamped
CONSTRAINT chk_bills_status_closure_coherence CHECK (
  (status = 'Open'
   AND closure_kind IS NULL
   AND closed_at IS NULL
   AND closed_by_staff_id IS NULL
   AND closure_reason IS NULL
   AND written_off_amount_paise = 0)
  OR
  (status = 'Closed'
   AND closure_kind IS NOT NULL
   AND closed_at IS NOT NULL
   AND closed_by_staff_id IS NOT NULL)
),

-- 2. Closure kind data integrity constraint
-- Guarantees that Settled bills require an authenticated staff ID, zero write-off amount, and no stale reason,
-- while WrittenOff bills strictly require a positive amount, staff authorizer, and non-whitespace reason
CONSTRAINT chk_bills_closure_kind_integrity CHECK (
  (status = 'Closed'
   AND closure_kind = 'Settled'
   AND closed_by_staff_id IS NOT NULL
   AND written_off_amount_paise = 0
   AND closure_reason IS NULL)
  OR
  (status = 'Closed'
   AND closure_kind = 'WrittenOff'
   AND written_off_amount_paise > 0
   AND closed_by_staff_id IS NOT NULL
   AND closure_reason IS NOT NULL
   AND closure_reason ~ '\S')
  OR
  (status = 'Open')
)
```

##### Separation of Enforcement Layers:

SQL table `CHECK` constraints operate strictly within a single row. The project explicitly distinguishes what is
enforced at the database schema level versus what is enforced by server-side transactions and API authorization:

1. **Table-Level Database Invariants (SQL Constraints & Column Definitions):**
   - **Column Nullability & Defaults:** `status` is declared `TEXT NOT NULL`; `written_off_amount_paise` is declared
     `INTEGER NOT NULL DEFAULT 0`. The closure metadata columns (`closure_kind`, `closed_at`, `closed_by_staff_id`,
     `closure_reason`) are declared nullable (`NULL`) at the column level to support active bills.
   - **Dual-Layer Nullability Protection:** Column-level `NOT NULL` guarantees that `status` and
     `written_off_amount_paise` are never null in any row. The `CHECK` constraints build upon these non-nullable anchors
     by explicitly requiring `IS NULL` or `IS NOT NULL` for every nullable column in each state branch, preventing
     expressions from evaluating to `NULL` (unknown) and bypassing validation.
   - **Whitespace Rejection via POSIX Regex:** The constraint `closure_reason ~ '\S'` uses PostgreSQL's POSIX
     regular-expression operator to verify that the reason contains at least one non-whitespace character. Unlike
     default `trim()`, which only strips ordinary spaces (`' '`), `~ '\S'` strictly rejects strings composed entirely of
     spaces, tabs (`\t`), newlines (`\n`), carriage returns (`\r`), or vertical whitespace.
   - **Metadata Coherence:** Guarantees that `Open` bills contain zero closure metadata, `Settled` bills require
     `closed_by_staff_id IS NOT NULL`, zero write-off amount, and null reason, and `WrittenOff` bills require positive
     amounts and complete authorizer/reason audit fields.
2. **Transactional Calculation Invariants (Server Transaction under Bill Row Lock):**
   - **Cross-Table Calculation:** A table check constraint on `bills` cannot query `payments` or `payment_refunds` to
     derive $N$. Derivation of $N = \sum \text{Valid Payments} - \sum \text{Completed Refunds}$ is calculated
     server-side inside an isolated PostgreSQL transaction under an explicit bill row-level lock
     (`SELECT ... FOR UPDATE` on `bills`).
   - **Exact Loss Derivation:** The server asserts that $N < T$ and transactionally sets
     $\text{written\_off\_amount\_paise} = T - N$. An operational write-off cannot be executed if $N \ge T$ (which must
     use standard settlement).
3. **Application Authorization Invariants (API Boundary):**
   - **Role & Permission Verification:** A table check constraint cannot verify whether `closed_by_staff_id` has manager
     privileges. The API layer enforces role-based access control (RBAC), verifying that the authenticated user
     possesses `Manager` or `Supervisor` permissions.
   - **Re-Authentication & Audit Trail:** Write-off commands require re-authentication (Manager PIN) and write an
     immutable audit event to `audit_log` capturing actor, IP, timestamp, reason, and prior bill state.
4. **Choice 10.3: Design Choice for Closure Reason Representation:**
   - The database check constraint `closure_reason ~ '\S'` guarantees that the entered text is non-empty and not
     whitespace-only. It **does NOT** by itself restrict entries to standardized operational categories.
   - The Product Owner must decide between two modeling approaches:
     - **Option 1 (Required Free-Text):** Store a required non-empty string `closure_reason TEXT`, where category
       validation (e.g. from an approved list like `CustomerWalkoutPostService`, `CustomerRefusedPayment`) is enforced
       by the application/UI layer.
       - _Pros:_ Maximum flexibility for floor managers handling unexpected venue situations; zero database migration
         costs when adding reasons.
       - _Cons:_ Risk of inconsistent analytical reporting across shifts and locations.
     - **Option 2 (Structured Category Code + Optional Notes):** Split the reason into a validated category code
       `closure_reason_code TEXT NOT NULL` (enforced via `CHECK (closure_reason_code IN (...))` or lookup table)
       accompanied by an optional freeform text field `closure_notes TEXT NULL`.
       - _Pros:_ Clean business intelligence categorization, automated loss grouping, robust operational audit.
       - _Cons:_ Requires schema migration or configuration updates to add new operational categories.
   - _Recommendation:_ Option 2 for standardized loss analytics, with Option 1 retained as the baseline until confirmed.

---

#### 3. Preservation of Confirmed Write-Off Accounting Rules & Concurrency Invariants

The following business rules are already confirmed in the project governance and must be strictly preserved:

1. **Ordinary Bill Settlement ($N \ge T$):**
   - Ordinary settlement requires net valid payments $N \ge T$, subject to payment release gates and authorized ZeroDue
     rules (SP-05, SP-06).
   - Transitions `bills.status = 'Closed'` with `closure_kind = 'Settled'`.
   - `written_off_amount_paise` remains `0` and `closure_reason` remains `NULL`.
2. **Manager-Authorized Walkout Write-Off ($N < T$):**
   - An authorized manager may close a walkout bill as a write-off when $N < T$ (including $N = 0$ or partial payment $0
     < N < T$).
   - Transitions `bills.status = 'Closed'` with `closure_kind = 'WrittenOff'`.
   - The written-off amount is calculated and recorded strictly as: $$\text{written\_off\_amount\_paise} = T - N$$
   - Requires explicit manager authentication (`closed_by_staff_id`) and a mandatory non-whitespace reason
     (`closure_reason`).
3. **Immutability of Gross Total $T$ and Historical Item Lines:**
   - A write-off is an accounting recognition of unpaid loss.
   - It **must NOT** reduce the established gross bill total $T$, rewrite line items, recalculate unit prices, or alter
     the taxable base.
   - Closing a bill as written off does **not** make the financial or statutory obligation disappear; it is tracked as
     an unrecovered operational loss on shift and management reports.
4. **ZeroDue Protection vs. Write-Off (Reconciling SP-05):**
   - If a bill has $T = 0$ and $N = 0$ (e.g. promotional 100% discount, complimentary tasting), this is a **ZeroDue
     settlement**, not a walkout write-off!
   - ZeroDue bills transition to `closure_kind = 'Settled'` via explicit ZeroDue manager authorization under SP-05. A
     walkout write-off strictly requires $N < T$ and represents an unrecovered loss ($T - N > 0$). Staff must never use
     walkout write-off to bypass SP-05 ZeroDue controls.
5. **Distinct Accounting Concepts:**
   - _Payment Void:_ Cancels an erroneous payment entry under SP-07 (`status: 'Valid' -> 'Voided'`). Affects $N$, not
     $T$.
   - _Physical Refund:_ Returns real money to the guest under SP-07 (`Recorded -> Approved -> Completed`). Affects $N$
     only when completed.
   - _Walkout Write-Off:_ Closes an unpaid bill with $T - N > 0$ as an operational loss.
6. **Parent Bill Concurrency Invariant (Bill-Scoped Mutations vs. Unallocated Receipts):**
   - **Bill-Scoped Financial Operations:** Every operation that alters an existing bill's financial state—recording a
     payment against a bill, voiding a bill-linked payment, completing a refund affecting bill net payments, adjusting
     bill lines, executing ordinary settlement, or performing a walkout write-off—**must serialize against the parent
     bill record** (e.g. conceptual row-level lock `SELECT ... FOR UPDATE` on `bills` or an equally safe, explicitly
     documented mechanism):
     ```sql
     -- Conceptual concurrency guard: parent bill row lock
     SELECT id, status, closure_kind, gross_total_paise
     FROM bills
     WHERE id = :bill_id
     FOR UPDATE;
     ```
   - **Why Payment-Row Locks Alone Are Insufficient:** In concurrent environments, locking only currently existing rows
     in `payments` (`SELECT ... FROM payments WHERE bill_id = :id FOR UPDATE`) is **fundamentally unsafe** for
     bill-scoped operations because it cannot lock against concurrent new payment rows being inserted
     (`INSERT INTO payments`), nor can it serialize against concurrent bill adjustments, settlements, or write-offs.
     Serializing on the parent bill record guarantees that if a cashier payment entry and a manager walkout write-off
     compete concurrently, one transaction commits first and the second transaction observes the updated terminal state
     under lock (e.g. aborting with `409 Conflict (BillAlreadyClosed)` or recalculating $T - N$ based on committed
     payments).
   - **Unallocated or Unmatched Receipt Operations (SP-08):** In accordance with SP-08, when a late payment arrives or
     an external receipt is verified for which no legitimate bill exists (such as late payments after order expiry where
     dine-in `bill_id = NULL` under SP-03B, or duplicate receipt logging under Choice 8.1), the receipt is recorded with
     `payments.bill_id = NULL`. Such unallocated operations follow SP-08 reconciliation, payment-source deduplication,
     and idempotency controls. The platform does not assert that locking a nonexistent parent bill is possible, nor does
     it invent a ghost parent bill.
   - **Allocation to a Target Bill or Replacement Order:** Before an unallocated receipt can affect a target bill or be
     allocated to settle a replacement order, the allocating operation must acquire the appropriate target bill row
     locks and validate the receipt's reconciliation state in a single consistent transaction, ensuring that the same
     external funds cannot be applied twice or concurrently refunded.

---

#### 4. Reconciling Bill and Table-Session Lifecycles (SP-03 Alignment)

Under confirmed architecture decision **SP-03**, table sessions and bills represent two distinct domain entities with
separate lifecycles:

```
Table Session Lifecycle:    [Open] ──────────────────────────► [Closed] (Table freed after terminal bill)
                              ▲                                  ▲
                              │                                  │
Bill Lifecycle:             [Open] ──────────┬───────────────► [Closed, Settled] (N >= T)
                                             │                   ▲
                                             └───────────────► [Closed, WrittenOff] (N < T, Manager PIN)
```

1. **Independent State Machines & Separate Domain Concepts:**
   - `table_sessions.status IN ('Open', 'Closed')`.
   - `bills.status IN ('Open', 'Closed')`.
   - Physical table occupancy and financial bill classification remain separate concepts: session closure physically
     frees the table for the next dining party and increments `context_generation`, while a bill's financial
     classification (`closure_kind = 'Settled'` vs. `'WrittenOff'`) represents financial outcome.
2. **Session Closure Reconciled with SP-03 (Terminal Bill Requirement):**
   - Session closure does not itself settle or write off the bill.
   - Under the confirmed SP-03 lifecycle (SP-03C, DR v0.7 §5.4), a table session terminates and transitions to `Closed`
     **only after or concurrently with** its associated bill reaching an eligible terminal financial outcome: either
     ordinary settlement ($N \ge T$) or manager-authorized write-off ($N < T$).
   - A table session must **never** transition to `Closed` while its associated bill remains `Open`. If a walkout or
     bill discrepancy requires cashier or management investigation, both the table session and the bill remain `Open`
     until resolved. SP-10 introduces no unapproved exception permitting a session to close while its bill remains open.
   - The table session record contains **zero financial loss columns or write-off flags**; financial loss and closure
     reasons are strictly recorded on the `bills` record (`closure_kind = 'WrittenOff'`,
     `written_off_amount_paise = T - N`, `closure_reason`).
3. **Cardinality Rules Preserved:**
   - _Dine-In:_ One table session binds to exactly one accumulating bill across all order rounds (SP-03).
   - _Counter / Takeaway:_ Exactly one bill per order (SP-03).
4. **Walkout Transaction Atomicity & Failure Rollback:**
   - When a manager authorizes a dine-in walkout, the operation executes as a single atomic database transaction that
     updates the bill to `status = 'Closed'`, `closure_kind = 'WrittenOff'` (recording exact loss $T - N$, authenticated
     manager ID, and validated reason) and simultaneously updates the associated table session to `status = 'Closed'`
     (recording `closed_at` and incrementing `service_contexts.context_generation`).
   - **All-or-Nothing Commit Semantics:** Both state changes commit together or both roll back together. If session
     closure fails (or any error occurs within the transaction), the entire transaction rolls back. The transaction must
     **not** leave a committed financial write-off with a still-open table session, as that combination violates the
     SP-03 lifecycle invariant.
   - **Audit of Failed Attempts vs. Completed Write-Offs:** A failed walkout attempt may be audited separately in
     operational error/audit logs for diagnostic purposes, but must **not** be represented as a completed financial
     write-off in the database or reporting ledgers.
   - **Retry & Recovery Protocol:** Any retry or recovery process operates against the still-open bill and open session
     under fresh transaction locks, re-verifying that $N < T$ and preventing duplicate write-offs.
   - **Architecture Boundary:** The system does not silently introduce a distributed saga or a new intermediate
     lifecycle state. If a non-atomic recovery approach is ever deemed necessary, it must be recorded as an unresolved
     design dependency requiring explicit Product Owner approval rather than overriding SP-03.

---

#### 5. Statutory Tax Treatment Gating (CA-Dependent, Blocker B-01 / Q-008)

The operational closing of a bill as `WrittenOff` does **not** determine statutory tax obligations under the Indian CGST
Act. The tax consequences remain strictly gated on Chartered Accountant confirmation:

1. **GST Output Tax Liability on Bad Debts (Blocker B-01 / Q-008):**
   - Under standard Indian GST interpretation, food and drink prepared and supplied to a customer create a statutory tax
     liability at the point of supply. The failure of the customer to pay is a commercial bad debt.
   - Whether the restaurant is permitted to reduce its output tax liability for walkout bad debts, or whether output GST
     must be paid in full to the Government on the supplied amount $T$, is strictly a CA determination.
2. **Statutory Credit Note Applicability:**
   - Section 34 of the CGST Act prescribes specific conditions for issuing Credit Notes (deficiency in service, goods
     returned, volume discounts).
   - Whether a customer walkout legally qualifies for a statutory GST Credit Note (which would reverse output tax) is
     pending CA confirmation.
3. **Statutory Document Timing & Reporting (SP-09 Alignment):**
   - If a statutory Tax Invoice was already issued before the walkout occurred, that document remains immutable in the
     tax register (SP-09).
   - If no statutory document was issued, the system logs the event in an internal audit register, awaiting CA
     instructions on whether to report the transaction in GSTR-1 as an uncollected taxable supply.
4. **Strict Operational Boundary:**
   - Software must **never** automatically generate a GST Credit Note, zero out tax lines, or alter tax liability for a
     walkout write-off without explicit CA sign-off.

---

#### 6. Reconciled Financial Case Matrix

The platform evaluates ten distinct financial cases to ensure zero ambiguity between settlement, refunds, ZeroDue, and
walkouts:

| Case                                  | Scenario Conditions                                                                             | Authoritative $T$ & $N$                                       | Valid Terminal Action               | Resulting `status` & `closure_kind` | Recorded `written_off_amount`                    | Statutory Tax Treatment                                                                                         |
| ------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ----------------------------------- | ----------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| **1. Fully Paid Bill**                | Customer pays total in full via cash/card/UPI.                                                  | $N \ge T$ ($T > 0$)                                           | Standard Settlement                 | `Closed` / `'Settled'`              | `0`                                              | Issues Tax Invoice / Bill of Supply (SP-09).                                                                    |
| **2. Unpaid Walkout**                 | Customer leaves without paying anything.                                                        | $T > 0$, $N = 0$                                              | Manager Write-Off                   | `Closed` / `'WrittenOff'`           | $T$                                              | Output GST payable or CA queue (Blocker B-01).                                                                  |
| **3. Partial Walkout**                | Customer pays ₹200 towards ₹1,000 and leaves.                                                   | $T = 1,000$, $N = 200$ ($N < T$)                              | Manager Write-Off                   | `Closed` / `'WrittenOff'`           | $T - N = 800$                                    | Partial payment preserved; loss logged as ₹800.                                                                 |
| **4. Refunded Before Write-Off**      | Paid ₹500, customer disputes food, manager refunds ₹500 (`Completed`), table walks out on rest. | $T = 800$, $N = 500 - 500 = 0$                                | Manager Write-Off                   | `Closed` / `'WrittenOff'`           | $T - N = 800$                                    | Refund tracked in `payment_refunds`; write-off reflects $N = 0$.                                                |
| **5. Pending Refund**                 | Refund is in `Recorded` or `Approved` status.                                                   | $T = 800$, valid payments ₹500, refund pending.               | Write-Off Blocked / Uses active $N$ | N/A                                 | N/A                                              | Pending refunds do NOT reduce $N$. Must reach `Completed` first.                                                |
| **6. Erroneous Payment Entry**        | Cashier tapped ₹5,000 by mistake, voids entry.                                                  | Entry voided (`status: 'Voided'`). $N$ drops.                 | N/A                                 | N/A                                 | N/A                                              | Void handled via SP-07; does not disguise walkout or refund.                                                    |
| **7. Concurrent Settle vs Write-Off** | Cashier settles while manager writes off.                                                       | $N \ge T$ vs $N < T$ race.                                    | First lock commits; second fails    | One outcome wins                    | `0` or $T - N$                                   | Mutually exclusive; second request gets 409 Conflict.                                                           |
| **8. Concurrent Payment & Write-Off** | Payment inserts while manager writes off.                                                       | Bill locked `FOR UPDATE`.                                     | Serialized execution                | Determined after lock               | Determined after lock                            | No split-brain calculations.                                                                                    |
| **9. ZeroDue Promotion**              | 100% discount or complimentary tasting.                                                         | $T = 0$, $N = 0$                                              | ZeroDue Settlement (SP-05)          | `Closed` / `'Settled'`              | `0`                                              | Requires SP-05 ZeroDue manager approval; NOT a write-off.                                                       |
| **10. Table Session Close**           | Guests depart table following settlement or authorized walkout.                                 | Bill already reached terminal outcome ($N \ge T$ or $N < T$). | Table Session Close (SP-03)         | Session `Closed`                    | Bill remains `Closed` (`Settled` / `WrittenOff`) | Physical table freed; session closes only after bill reaches terminal state; never closes while bill is `Open`. |

---

#### 7. Concrete Acceptance Scenarios

Before migration `M04` can be executed, the implementation must be validated against the following 12 testable
acceptance scenarios:

1. **Scenario 1: Ordinary Settlement Closes Open Bill When $N \ge T$:**
   - _Precondition:_ Open bill has $T = 10,500$ paise and valid recorded payments $N = 10,500$ paise.
   - _Action:_ Cashier executes settlement command (`POST /bills/:id/settle`).
   - _Result:_ `status` becomes `'Closed'`, `closure_kind` becomes `'Settled'`, `closed_at` is stamped,
     `closed_by_staff_id` records the cashier staff ID, `closure_reason` remains `NULL`, and `written_off_amount_paise`
     is `0`.
2. **Scenario 2: Authorized Walkout Closes Bill When $N < T$ with Partial Payment:**
   - _Precondition:_ Open bill has $T = 10,500$ paise and valid partial payment $N = 2,000$ paise. Customer departed.
   - _Action:_ Authenticated Manager invokes walkout closure (`POST /bills/:id/write-off`) providing manager PIN and
     reason `"Customer walked out post-appetizer"`.
   - _Result:_ `status` becomes `'Closed'`, `closure_kind` becomes `'WrittenOff'`, `closed_at` is stamped,
     `closed_by_staff_id` records manager ID, `closure_reason` matches `~ '\S'`, and `written_off_amount_paise` records
     exactly $8,500$ paise ($10,500 - 2,000$). Original gross total $T$ remains $10,500$ paise.
3. **Scenario 3: Authorized Walkout Closes Bill with Zero Payments:**
   - _Precondition:_ Open bill has $T = 7,500$ paise and $N = 0$. Customer departed.
   - _Action:_ Authenticated Manager executes walkout write-off with PIN and reason `"Walkout without payment"`.
   - _Result:_ Bill transitions to `status = 'Closed'`, `closure_kind = 'WrittenOff'`,
     `written_off_amount_paise = 7500`. Tax reporting remains conditional on CA guidance (Blocker B-01).
4. **Scenario 4: Rejection of Invalid Write-Off States and Missing Metadata:**
   - _Action A:_ Write-off attempted with empty string `""` or whitespace-only `"   \t\n"` -> Rejected
     (`400 Bad Request`).
   - _Action B:_ Write-off attempted without manager credentials -> Rejected (`403 Forbidden`).
   - _Action C:_ Direct DB insert of `status = 'Open'` with non-zero write-off amount -> Rebuffed by SQL check
     constraint `chk_bills_status_closure_coherence`.
   - _Action D:_ Direct DB insert of `closure_kind = 'Settled'` with positive write-off amount -> Rebuffed by SQL check
     constraint `chk_bills_closure_kind_integrity`.
5. **Scenario 5: Write-Off Rejected When $N \ge T$:**
   - _Precondition:_ Bill has $T = 5,000$ paise and valid recorded payments $N = 5,000$ paise.
   - _Action:_ Manager attempts walkout write-off (`POST /bills/:id/write-off`).
   - _Result:_ Request rejected with `409 Conflict (BillIsFullyPaid)`. The system directs the user to standard
     settlement.
6. **Scenario 6: Staged Refund Lifecycle Correctly Reflected in Write-Off Calculation:**
   - _Precondition:_ Bill has $T = 10,000$ paise and recorded payment of ₹6,000. Customer disputes item; manager stages
     refund of ₹6,000 in `payment_refunds` with `status = 'Approved'` (not yet `Completed`).
   - _Action A:_ Manager attempts write-off while refund is in `Approved`.
   - _Result A:_ Net payments $N$ remains ₹6,000 because uncompleted refunds do not reduce $N$. Written-off amount is
     calculated as ₹4,000 ($10,000 - 6,000$).
   - _Action B:_ Cashier physically returns cash to customer, marking refund `status = 'Completed'`. Manager now
     executes write-off.
   - _Result B:_ Net payments $N$ updates to ₹0 ($6,000 - 6,000$). Server derives `written_off_amount_paise = 10000`
     ($10,000 - 0$).
7. **Scenario 7: Payment Void Excluded from Valid Payments without Disguising Refund:**
   - _Precondition:_ Cashier mistakenly records ₹5,000 cash, catches error, and voids entry
     (`status: 'Valid' -> 'Voided'`).
   - _Action:_ Manager subsequently writes off bill ($T = 5,000$).
   - _Result:_ Voided row is excluded from $N$ ($N = 0$). Write-off amount is calculated as ₹5,000. Voided payment row
     retains its audit trail and does not alter gross bill total $T$.
8. **Scenario 8: Concurrent Settlement and Write-Off Serialization:**
   - _Precondition:_ Bill has $T = 5,000$ paise. Cashier records ₹5,000 payment and clicks settle. Simultaneously, floor
     manager clicks write-off.
   - _Action:_ Concurrent transactions execute with parent bill row lock (`SELECT ... FOR UPDATE`).
   - _Result:_ First transaction acquires lock, validates conditions, and transitions bill to `Closed`. Second
     transaction acquires lock, reads `status = 'Closed'`, and fails with `409 Conflict (BillAlreadyClosed)`. Exactly
     one closure record exists.
9. **Scenario 9: Concurrent Payment Entry vs. Write-Off Serialization:**
   - _Precondition:_ Bill has $T = 10,000$ paise and $N = 0$.
   - _Action:_ Cashier records ₹4,000 payment concurrently with manager executing write-off.
   - _Result:_ Parent bill lock serializes requests. If payment commits first, manager's transaction reads $N = 4,000$
     and calculates loss as ₹6,000. If write-off commits first, cashier's payment attempt reads `status = 'Closed'` and
     is rejected with `409 Conflict (BillIsClosed)`.
10. **Scenario 10: Dine-In Table Session and Bill Closure Reconciliation & Atomic Rollback:**
    - _Sub-Scenario 10A (Successful Atomic Walkout Closure):_
      - _Precondition:_ Dine-in party walks out on Table 4 ($T = 10,000$ paise, $N = 0$). Table session and bill are
        both `Open`.
      - _Action:_ Authenticated manager executes atomic walkout closure (`POST /bills/:id/write-off` with manager PIN
        and reason `"Guest departed without paying"`).
      - _Result:_ In a single atomic database transaction, `bills.status` becomes `'Closed'`
        (`closure_kind = 'WrittenOff'`, `written_off_amount_paise = 10000`) and `table_sessions.status` transitions from
        `'Open'` to `'Closed'` (with `service_contexts.context_generation` incremented). Table session contains zero
        financial loss columns or write-off flags. Physical table is freed for next seating. Both state changes commit
        together.
    - _Sub-Scenario 10B (Atomic Rollback on Session Closure Failure):_
      - _Precondition:_ Dine-in party walks out on Table 4. Bill and table session are both `Open`.
      - _Action:_ Manager attempts walkout write-off, but table-session closure fails during the transaction (e.g.
        simulated session lock acquisition timeout, database constraint error, or failure updating session state).
      - _Result:_ The entire transaction rolls back. `bills.status` remains `'Open'` (`closure_kind = NULL`,
        `written_off_amount_paise = 0`) and `table_sessions.status` remains `'Open'`. The transaction does **not** leave
        a committed write-off with an open session. The failed attempt is logged in operational error audit for
        diagnostics, but no completed financial write-off is recorded. Subsequent retry under fresh transaction succeeds
        atomically without duplicate write-off.
    - _Sub-Scenario 10C (Rejection of Session Closure While Bill Remains Open):_
      - _Precondition:_ Table session is `Open` with an associated bill that is `Open` ($T = 10,000$ paise, $N = 0$)
        under investigation.
      - _Action:_ Staff attempts to close the table session directly (`POST /table-sessions/:id/close`) before the bill
        has reached ordinary settlement or authorized write-off.
      - _Result:_ Request rejected (`409 Conflict: BillNotTerminated / OpenBillAttached`). In accordance with SP-03, a
        table session cannot transition to `Closed` while its bill remains `Open`.
11. **Scenario 11: Unauthorized Staff Cannot Execute Write-Off:**
    - _Precondition:_ Line cashier attempts write-off command.
    - _Action:_ Cashier sends `POST /bills/:id/write-off`.
    - _Result:_ Request rejected with `403 Forbidden (ManagerPrivilegeRequired)`. Audit log records unauthorized
      attempt.
12. **Scenario 12: ZeroDue Settlement Controls Respected (SP-05 Compliance):**
    - _Precondition:_ Promotional bill has $T = 0$ paise and $N = 0$ paise.
    - _Action:_ Cashier attempts to close bill via walkout write-off.
    - _Result:_ Request rejected with `400 Bad Request (ZeroDueRequiresSP05Authorization)`. The bill cannot be closed as
      a write-off because no unrecovered loss exists ($T - N = 0$). Must follow SP-05 ZeroDue settlement.

---

#### 8. Pre-Schema Blocker Resolution for Migration M04

Authoring the physical DDL for migration `M04` (`bills` table) has been blocked pending the choice between Option A and
Option B:

- **Unblocked Upon Product Owner Sign-Off:** Confirmation of **Option A** immediately unblocks the schema definition for
  `packages/db/src/schema/bills.ts` and the generation of migration `M04`.
- **Decoupled from CA Tax Sign-Off:** Because Option A structures the core financial ledger without hardcoding statutory
  tax rules, `M04` can proceed to implementation once approved by the Product Owner, while tax document tables
  (`tax_documents`, `credit_notes`) remain gated under Blocker B-01.

---

### SP-11: Customer Identity, Guest Sessions, Tracking Tokens & Privacy Boundaries

- **References:** Q-013, Q-014, Q-015, Q-050, Q-051, DEC-023, DEC-031, DEC-045, DEC-053, DEC-070, DEC-072, DEC-073,
  Blocker B-06 (Indian DPDP Act Compliance & Customer Onboarding), Blocker B-08 (Pickup Callout UX), SP-03 (Dine-In
  Table Sessions & Bill Binding), SP-04 (Order Numbering & Kitchen Release Gates), SP-06 (Release Gate Separation),
  SP-07 (Payment Voids & Day Close), SP-08 (Late Payments), SP-10 (Walkout Accounting).
- **Current Status:** **PARTIALLY CONFIRMED (01 Nov 2026)** — Product Owner Explicitly Approved Customer Identity
  Requirements, Profile Matching, Communication/Consent Policy, Burst-Tolerant Rate Limiting with Pause-Ordering Switch,
  Stateful Opaque Guest Sessions (2h idle / 6h absolute, HttpOnly Cookie), and 24h Post-Terminal Order Tracking Tokens.
  Legal & Privacy Review (DPDP Act compliance, statutory retention, terms B-06) and Security/Load Validation remain
  OPEN.
  - _Approved Baseline (Product Owner Decisions — Confirmed 01 Nov 2026):_
    - **Customer Identity Mandatory in V1:** Every customer order requires customer name and mobile number. Customer
      information is **not optional** in V1 (applies across both dine-in and counter/takeaway contexts).
    - **E-Bills & Transactional Notifications:** E-bills and transactional order notifications are sent to the supplied
      mobile number.
    - **Customer OTP as Entitlement:** Customer OTP verification is a paid feature controlled by a separate Super Admin
      tenant entitlement. When enabled, every new order requires fresh OTP verification (applies only to that order;
      idempotent network retry does not require another OTP).
    - **Customer Profile Architecture:** Reusable customer CRM profiles per tenant (shared across outlets of that
      tenant, never across tenants). Order-level customer details are preserved as immutable snapshots.
    - **Guest Session Model:** Stateful opaque token, cryptographically random, hash stored in DB, bound to
      `(tenant_id, outlet_id, context_id, context_generation)`. Idle timeout: 2 hours. Absolute lifetime: 6 hours.
      Immediate revocation supported. Transport: HTTPS, Secure HttpOnly cookie, appropriate SameSite, CSRF protection.
    - **Table Turnover & Guest Session Invalidation:** When staff marks a table `Ready` after payment, customer
      departure, and cleaning, previous guest sessions are invalidated. Payment alone does not release a table.
    - **Order Tracking Token:** Dedicated tracking token per order. Retains tracking access during order and for 24
      hours after terminal state (`Completed`, `Rejected`, `Expired`, `Cancelled`), then permanently expires.
    - **Burst-Tolerant Intake & Pause Ordering:** Burst-tolerant order submission without a fixed 3-order cap. Technical
      thresholds determined via load testing. Outlet-level `Pause Ordering` switch allows browsing while blocking new
      submissions and continuing in-flight orders.
  - _Superseded Historical Assumptions (Explicitly Marked — Retained for Audit):_
    - _Stale Assumption 1 (Anonymous V1 QR Ordering):_ Proposed universal anonymous ordering in V1 is **SUPERSEDED** by
      Product Owner approval of mandatory customer name and mobile number on every order.
    - _Stale Assumption 2 (Customer Info Optional):_ Treating name/mobile as optional or omitted is **SUPERSEDED**.
    - _Stale Assumption 3 (Customer OTP Universally Mandatory):_ Universal OTP requirement is **SUPERSEDED**; OTP is a
      separate paid tenant entitlement.
    - _Stale Assumption 4 (Anonymous Sessions without Order Identity):_ Guest sessions operating without customer order
      identity is **SUPERSEDED**; while session and order remain decoupled entities, every submitted order captures
      customer identity.
    - _Stale Assumption 5 (Fixed 3-Order Pending Cap):_ Rigid 3-order pending cap per context is **SUPERSEDED** by
      burst-tolerant rate limiting with thresholds set via load testing.
- **Established Canonical Foundations Preserved (Non-Reopenable):**
  1. _Decoupled Domain Lifecycles:_ A guest session (`guest_sessions`) represents a temporary browser authentication
     context. It is **never** a table session (`table_sessions`), **never** a bill (`bills`), **never** an order
     (`orders`), and **never** a payment (`payments`).
  2. _Order Lifecycle Independence (SP-03, SP-04, Invariant 1):_ Expiring a guest session does **not** cancel, reject,
     or expire in-flight orders, does not recall kitchen tickets, does not create or close table sessions, and does not
     alter bill balances.
  3. _Unaccepted Dine-In Order Gate (Confirmed SP-03B):_ Unaccepted dine-in QR orders maintain `orders.bill_id = NULL`
     and remain in `AwaitingStaffAcceptance`. Guest session issuance or expiration never bypasses staff acceptance or
     forces provisional bill creation.
  4. _Multi-Tenant Cryptographic Scoping (Blueprint §4, Rule 2.5):_ Every guest credential must be cryptographically and
     transactionally bound to `(tenant_id, outlet_id, context_id, context_generation)`. Cross-tenant or cross-outlet
     authorization is strictly forbidden.
  5. _Context Generation Invalidation (Confirmed SP-03):_ When a table session closes,
     `service_contexts.context_generation` increments. Any guest token bearing a stale generation is permanently invalid
     for placing orders or modifying table context.
  6. _Server-Authoritative Time & State:_ All session expiry deadlines, context generation checks, and rate limits are
     derived and validated exclusively by the backend server against PostgreSQL state. Client-supplied timestamps or
     claims are never trusted for authorization.
  7. _Statutory Privacy Governance:_ Platform claims of compliance with the Indian Digital Personal Data Protection
     (DPDP) Act 2023 remain strictly blocked on formal legal counsel review (Blocker B-06).
- **Why It Matters:** Collecting verified customer identity enables reliable e-bill delivery, order notification, and
  CRM profile aggregation while maintaining strict tenant isolation. Decoupling guest sessions, tracking tokens, and
  customer identity ensures that network blips, browser crashes, or session expiry do not corrupt kitchen orders or
  billing states, while table turnover prevents order hijacking.
- **Dependencies:** Product Owner approval recorded 01 Nov 2026; Architecture and security validation of stateful hash
  storage, cookie transport, and load thresholds; Legal and privacy counsel review of DPDP notice, consent, data
  retention, and fiduciary obligations (Blocker B-06, Q-013, Q-014, Q-015).

---

#### 1. Product Owner Approved Decisions (01 Nov 2026)

##### 1.1 Customer Identity (Approved PO Policy):

- **Mandatory Identifiers on Every Order:** Every order in V1 requires customer name and mobile number. Customer
  information is not optional in V1.
- **E-Bill Delivery:** E-bills are delivered electronically to the supplied mobile number (e.g. SMS/WhatsApp transaction
  notification).
- **Customer OTP Entitlement:** Customer OTP verification is a paid feature controlled by a separate Super Admin tenant
  entitlement.
  - If OTP is enabled for the tenant: Every new order requires fresh OTP verification.
  - Successful OTP verification applies strictly and exclusively to that specific order.
  - An idempotent network retry using the same idempotency key must not require another OTP.
- **Customer CRM Profiles:**
  - Customer profiles are reusable across visits.
  - Customer profiles are shared across outlets within one tenant, but **never across tenants**.
  - Order-level customer information is preserved as immutable snapshots on the order record, ensuring historical data
    remains intact even if CRM profiles are subsequently edited.

##### 1.2 Profile Matching & Lifecycle (Approved PO Policy):

- **When OTP is Enabled:**
  1. Normalize the customer mobile number (E.164 format, +91 default for India).
  2. Match against existing verified customer profiles for the tenant.
  3. Associate the order with that verified customer profile.
- **When OTP is Disabled:**
  1. Create or reuse an unverified customer profile.
  2. Do **not** automatically associate an unverified submission with an existing verified customer profile (prevents
     identity spoofing or account poisoning).
- **When OTP is Enabled Later:**
  - Future successful OTP verifications may link to the verified profile.
  - Historic unverified orders must remain separate; do not automatically merge historical customer records or order
    histories without explicit authorization.

##### 1.3 Communication and Consent (Approved PO Policy):

- **Transactional Communications:** Customer mobile numbers may be used for e-bills, order status updates, and
  transactional receipts.
- **Marketing Consent Separation:** Marketing SMS, WhatsApp promotional messages, loyalty broadcasts, and marketing
  offers require explicit, separate opt-in consent.
- **No Inferred Consent:** Marketing consent must **never** be inferred from order submission or OTP verification.

##### 1.4 Rate Limiting & Outlet Ordering Controls (Approved PO Policy):

- **Burst-Tolerant Order Intake:** System must support burst-tolerant order submissions (e.g. rush periods, sudden
  customer arrivals).
- **No Arbitrary 3-Order Cap:** The rigid candidate cap of max 3 pending orders per service context (DEC-053 candidate)
  is removed. Practical technical concurrency thresholds must be established through empirical load testing.
- **Outlet-Level Pause-Ordering Switch:**
  - Floor managers can toggle an outlet-level `Pause Ordering` switch.
  - When paused: Customers can continue browsing menus and viewing active carts.
  - New order submissions are blocked with a clear, temporary "Ordering is temporarily paused" message.
  - Existing pending orders continue processing normally through the kitchen/POS workflow.
  - Authorized staff can resume ordering at any time.

##### 1.5 Guest Session Model (Approved PO Policy):

- **Stateful Opaque Token:** Cryptographically random opaque token generated on the server.
- **Hash Storage:** The database stores only a cryptographic hash (e.g. SHA-256) of the token, never the plaintext
  token.
- **Binding Attributes:** The session is strictly bound in the database to:
  $$\text{Session} \to (\text{tenant\_id}, \text{outlet\_id}, \text{context\_id}, \text{context\_generation})$$
- **Durations:**
  - Idle timeout ($t_{\text{idle}}$): **2 hours** (120 minutes). Qualifying activity resets the idle window up to the
    absolute ceiling.
  - Absolute lifetime ceiling ($t_{\text{abs}}$): **6 hours** (360 minutes). Immutable ceiling from creation time.
- **Revocation:** Immediate server-side revocation is supported by marking `is_active = false` on the session record.
- **Transport Mechanism:**
  - HTTPS required.
  - Transported via Secure, HttpOnly cookie (`__Host-asso-guest`) with appropriate `SameSite` configuration.
  - CSRF protection implemented for state-mutating requests.
- **Validation on Every Customer Request:**
  - Session active state (`is_active = true`).
  - Idle expiry ($\text{now} < \text{last\_active\_at} + 2\text{h}$) and absolute expiry ($\text{now} <
    \text{created\_at} + 6\text{h}$).
  - Tenant, outlet, and context binding verification.
  - Context generation matching (`session.context_generation == service_contexts.context_generation`).
  - Current service-context/table validity (`service_contexts.is_active = true`).
- **Table Turnover Invalidation:**
  - When staff marks a table `Ready` after bill payment, customer departure, and cleaning, previous guest sessions are
    invalidated (context generation increments).
  - **Payment alone does not release a table**; table release requires staff confirmation of turnover.

##### 1.6 Order Tracking Token (Approved PO Policy):

- **Dedicated Token per Order:** Order placement returns a separate, dedicated `order_tracking_token`.
- **Active & Post-Terminal Lifetime:**
  - Active orders remain trackable while in progress.
  - After reaching a terminal status (`Completed`, `Rejected`, `Expired`, `Cancelled`), the tracking token remains
    accessible for **24 hours**.
  - After 24 hours, the token permanently expires.
- **Narrow Access Scope:** A tracking token allows read-only polling of its own order status and kitchen progress only.
  It cannot modify the order, cannot view full table bills, and cannot access other customers' records or past table
  history.
- **Decoupled Identity:** Customer identity (CRM profile), guest session identity (temporary browser credential), and
  order tracking tokens remain distinct, decoupled concepts.

##### 1.7 Legal and Privacy Boundaries (Open Blocker B-06):

- **No Premature DPDP Compliance Claims:** The platform does not claim statutory compliance with the Indian DPDP Act
  2023 until formal review is executed by qualified legal counsel.
- **Preserved Gaps:** Privacy notices, statutory retention periods for financial vs customer data (Q-015, DEC-073), and
  data fiduciary role allocation (Q-014) remain open under Blocker B-06.

7. **Choice 11.7: Token Architecture Model & Storage/Transport Mechanism:**
   - Architecture review must evaluate the optimal tradeoff between stateless scalability, instantaneous revocation, and
     browser storage security:
     - _Token Format:_ Stateless Signed JWT (EdDSA / ES256), Stateful PostgreSQL Session Table (`guest_sessions`), or
       Hybrid (short-lived 15-minute JWT refreshed against server state).
     - _Transport Mechanism:_ Authorization Bearer Header (`Authorization: Bearer <token>`) in JavaScript client memory
       vs. Secure HTTP-Only SameSite Cookie (`Set-Cookie: __Host-asso-guest=...`).
8. **Choice 11.8: Real-Time Context-Generation Validation & Revocation:**
   - Security review must validate whether the API gateway verifies `service_contexts.context_generation` against
     PostgreSQL on every state-mutating request (placing orders) or relies on short-lived tokens combined with an active
     session revocation cache.
9. **Choice 11.9: Rate Limiting & Abuse Prevention Controls:**
   - Technical definition of IP-based, context-based, and tenant-based rate limits on `POST /guest/sessions` and
     `POST /orders`, including pending order caps per context (candidate: 3 pending orders under DEC-053).

##### 1.3 Legal & Privacy Counsel Decisions (Blocker B-06 / Indian DPDP Act Governance):

10. **Question 11.10: DPDP Act 2023 Statutory Privacy Notice & Consent Baseline (Q-013, B-06):**
    - Counsel must confirm whether an anonymous QR ordering workflow (collecting zero phone numbers, emails, or
      accounts) qualifies as processing without personal data under Section 3 of the DPDP Act 2023, and what lightweight
      privacy disclosure or terms link must be rendered upon initial QR scan.
11. **Question 11.11: Legal Nature & Retention Window of Optional Pickup Name (Q-015, Q-050):**
    - Counsel must advise whether a temporary display name (e.g. _"Priya"_) unlinked to phone, email, or card
      constitutes "personal data" under the DPDP Act, and establish the statutory retention and purge window (e.g.
      immediate purge upon order pickup vs. business-day cutoff at 04:00).
12. **Question 11.12: Platform vs. Tenant Fiduciary/Processor Role Allocation (Q-014, B-06):**
    - Counsel must determine whether ASSO is a Data Fiduciary or Data Processor relative to restaurant tenants under
      Indian law, defining standard contractual data terms.
13. **Question 11.13: Observability Masking & Audit Record Retention Window (Rule 8, DEC-072):**
    - Counsel must review access log retention schedules (e.g. 30 days) and ensure IP addresses and user agents are
      masked to prevent re-identification.

---

#### 2. Anonymous Ordering Baseline & Data Minimization Guardrails

##### 2.1 The Frictionless Ordering Baseline (Recommended Default):

- **Zero Customer Credentials Required:** Guests scan a physical QR code and immediately receive a menu. No sign-up
  screen, no phone number prompt, no SMS OTP barrier, and no app download.
- **Dine-In Contexts:** 100% anonymous. The physical presence at the table, verified by the physical QR token and active
  table session context, serves as the operational anchor. Guest name and phone number provide zero operational utility
  to kitchen or service staff and are excluded.
- **Counter / Takeaway Contexts:** Sub-minute ordering speed. Phone number and OTP remain strictly prohibited in V1.
  - **Optional Pickup Name (DEC-031, Q-050):** Guests may optionally provide a friendly display name (e.g. _"Alex"_)
    during checkout. This name is printed on the kitchen prep ticket and shown on the KDS display alongside the daily
    order number (e.g. `#014 — Alex`) solely to assist counter staff callout. If omitted, the order is called out
    exclusively by its sequential order number (`#014`).

##### 2.2 Anonymity Does Not Mean Omission of Security or Controls:

Operating anonymously does **not** permit bypassing system security boundaries:

- **Cryptographic Authentication:** Every guest request must present a valid, server-issued, cryptographically signed
  guest session credential.
- **Strict Multi-Tenant Scoping:** All operations are isolated to the tenant, outlet, and context encoded in the
  validated session credential.
- **Context-Generation Validation:** Tokens are strictly bound to the physical context generation; table turnover
  immediately revokes previous tokens.
- **Rate Limiting & Pending Caps:** Anonymous endpoints enforce strict IP-based and context-based throttles and adhere
  to pending order caps (candidate: max 3 pending orders per table context under DEC-053).
- **Security Audit Logging:** Session issuance, renewal, expiration, revocation, and security rejections are recorded in
  structured audit logs (`audit_log`) using anonymized identifiers.

##### 2.3 Strict Data Minimization Boundaries:

1. **No Identity Inference:** The backend domain and API layers must **never** attempt to infer, link, or resolve a
   persistent customer profile from a guest session token, IP address, user-agent, or browser header.
2. **No Mandatory Login Wall:** Placing a standard V1 QR order must never require user registration or credentialed
   sign-in.
3. **Decoupled Pickup Details:** An optional pickup name provided during counter checkout is an operational display
   attribute of the specific `orders` record. It must **never** be copied into the guest session credential, stored as a
   customer profile, or used for cross-session tracking.
4. **Zero Device Fingerprinting:** The platform strictly prohibits collecting Canvas fingerprints, WebGL identifiers,
   battery status, installed font lists, or persistent ad-tracking cookies.
5. **No Personal Details in Plaintext Logs:** Customer display names, IP addresses, and raw authentication tokens must
   never be written into standard application logs, error traces, or external telemetry (enforcing Rule 8).
6. **No Phone-Based Account Recovery:** Because customer phone numbers are not collected, no phone-based session
   recovery, SMS re-authentication, or OTP verification workflow exists in V1.
7. **Statutory Gating:** The software does not claim statutory compliance with the Indian DPDP Act 2023 until formal
   legal counsel sign-off is recorded against Blocker B-06.

---

#### 3. Guest-Session Identity, Authoritative Binding & Token Architecture

##### 3.1 Critique of Defective Draft Claims:

Earlier draft notes proposed an oversimplified token claims payload: `{ context_id, session_id, exp }`

This draft payload contains four fatal security and architectural defects:

1. **Missing Multi-Tenancy Scope:** Lacks `tenant_id` and `outlet_id`. Under project guardrails (Blueprint §4, Rule
   2.5), an API client could forge or replay tokens across tenants or outlets, causing catastrophic cross-tenant data
   corruption.
2. **Missing Context Generation (`context_generation`):** Under confirmed decision **SP-03**, table contexts are
   recycled across dining parties by incrementing `context_generation`. A token lacking `context_generation` cannot be
   verified against context turnover, allowing a departed guest to order food onto the next party's bill.
3. **Conflated `session_id`:** Fails to distinguish between a `guest_session_id` (a browser authentication session) and
   a `table_session_id` (a physical dining party session). In dine-in QR ordering, a table session does not even exist
   when a guest first scans the QR code (SP-03A).
4. **Missing Absolute Lifetime Anchor:** Lacks an immutable `abs_exp` claim, making it impossible for stateless
   validation to enforce the hard 6-hour ceiling against sliding idle refreshes.

##### 3.2 Proposed Token Claims Model (`PROPOSED — NOT APPROVED`):

To satisfy multi-tenant isolation, context turnover protection, and dual-expiry enforcement, the illustrative guest
token payload is defined as follows:

```json
{
  "sub": "gs_01J8X9K2M4P0Q1R2S3T4U5V6W7",
  "iss": "asso-api",
  "aud": "asso-customer",
  "tenant_id": "018f3a5e-1234-789a-bcde-000000000001",
  "outlet_id": "018f3a5e-1234-789a-bcde-000000000002",
  "context_id": "018f3a5e-1234-789a-bcde-000000000003",
  "context_generation": 4,
  "iat": 1729845000,
  "exp": 1729852200,
  "abs_exp": 1729866600,
  "scope": "guest_order"
}
```

_Detailed Claims Definition:_

- `sub`: Unique guest session identifier (`guest_session_id`), referencing the conceptual or physical session record.
- `iss`: Issuer authority (`"asso-api"`).
- `aud`: Intended audience (`"asso-customer"`). Enforces audience separation (Rule 2.5); cannot be used on staff or
  platform APIs.
- `tenant_id`: Authoritative tenant UUID. Guarantees complete tenant data isolation.
- `outlet_id`: Authoritative physical outlet UUID within the tenant.
- `context_id`: Service context UUID (identifying Table 4, Counter 1, or Pickup Kiosk A).
- `context_generation`: Monotonically increasing generation integer of the service context (SP-03).
- `iat`: Timestamp of initial guest session issuance (Unix epoch seconds).
- `exp`: Sliding idle expiration deadline ($\min(\text{last\_active} + t_{\text{idle}}, \text{abs\_exp})$).
- `abs_exp`: Immutable absolute expiration ceiling ($\text{iat} + t_{\text{abs}}$).
- `scope`: Authorized permission boundary (`"guest_order"`). Restricts access exclusively to customer menu browsing,
  cart management, and order submission.

##### 3.3 Authoritative Server-Side Record vs. Client-Side Token:

The platform maintains a strict distinction between the authoritative server-side session state and the ephemeral client
credential:

- **Authoritative Database / Cache State:** The authoritative lifecycle, active context binding, and revocation status
  reside on the backend (e.g. in PostgreSQL `service_contexts`, `guest_sessions`, or Redis revocation cache).
- **Client Token as Bearer Credential:** The client token is an ephemeral capability token. The client **cannot** modify
  claims. Any client modification invalidates the cryptographic signature.
- **Server Authorization Derivation:** The backend derives authorization context **exclusively from the verified token
  claims validated against database state**. Client-supplied HTTP body or query parameters (such as
  `{"table_id": "T4"}`) are **strictly ignored** for authorization.
- **Domain Entity Independence:** A guest session is strictly a temporary security principal:
  $$\text{Guest Session} \ne \text{Table Session} \ne \text{Bill} \ne \text{Order} \ne \text{Payment}$$

##### 3.4 Architecture & Security Review of Evaluated Implementation Models:

| Evaluation Dimension                | Option 1: Stateless Asymmetric JWT                                                                      | Option 2: Stateful Server-Side Session Table                                                        | Option 3: Hybrid Token Model (Candidate Proposal)                                                                                |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **Mechanism**                       | Signed via EdDSA/ES256. Verified at API gateway without database reads.                                 | Opaque bearer token stored in PostgreSQL `guest_sessions`. Verified via DB lookup on every request. | Short-lived signed JWT (15-min nominal lifetime) verified at gateway; refreshed via sliding window against server session cache. |
| **Menu Browsing Scale**             | **Exceptional:** Zero database overhead on rapid menu polling.                                          | **Poor:** Every poll or item tap hits PostgreSQL or connection pool.                                | **High:** Rapid menu browsing handled statelessly; DB queried only on refresh or mutation.                                       |
| **Revocation & Stale QR Detection** | **Coarse:** Requires checking context generation on order submission; cannot revoke browsing instantly. | **Instantaneous:** Setting session `is_active = false` immediately blocks all requests.             | **Near-Instant:** State-mutating requests verify context generation; browsing expires within 15 minutes.                         |
| **Idle Sliding Update**             | **Complex:** Requires issuing new JWT in HTTP response headers on qualifying activity.                  | **Trivial:** Simple SQL `UPDATE guest_sessions SET last_active_at = ...`.                           | **Clean:** Gateway touches fast cache or updates DB on sliding token refresh.                                                    |
| **Status**                          | Provisional Candidate                                                                                   | Baseline Fallback                                                                                   | **Recommended for Architecture Review**                                                                                          |

##### 3.5 Token Storage and Transport Comparison:

- **Option A (Secure HTTP-Only Cookie — `__Host-asso-guest`):**
  - _Pros:_ Immune to client-side XSS token theft; automatic inclusion in HTTP requests.
  - _Cons:_ Requires strict CORS and CSRF mitigation; less flexible for non-browser mobile clients.
- **Option B (Authorization Bearer Header in JavaScript Storage):**
  - _Pros:_ Completely immune to CSRF; simple multi-platform support (Flutter/React Native compatible per Blueprint §4).
  - _Cons:_ Sensitive to XSS vulnerabilities if client script is compromised.
  - _Status:_ **Pending Architecture & Security Review**.

---

#### 4. Idle Timeout, Absolute Lifetime & Qualifying Activity Mechanics

##### 4.1 Independent Definition of Expiry Rules:

To guarantee predictable security and customer experience, the platform enforces two completely independent expiration
rules:

```mermaid
timeline
    title Dual-Deadline Guest Session Lifecycle Mechanics
    00:00 : Token Issued (iat) : Absolute Ceiling Set (iat + 6h = 06:00) : Idle Deadline Set (iat + 2h = 02:00)
    01:00 : User Adds Item to Cart (Qualifying) : Idle Deadline Advanced (01:00 + 2h = 03:00) : Absolute Ceiling Remains 06:00
    02:30 : Background Status Polling (Non-Qualifying) : Idle Deadline Unchanged (03:00) : Absolute Ceiling Remains 06:00
    03:00 : Idle Deadline Reached without Qualifying Action : Session Hard-Expires due to Inactivity (401 Unauthorized)
```

1. **Idle Expiration Rule ($t\_{\text{idle}}$):**
   - The session becomes invalid once the elapsed time since the customer's last **qualifying user-initiated
     interaction** exceeds $t_{\text{idle}}$ (candidate default: 2 hours).
   - _Formula:_ $\text{idle\_deadline} = \text{last\_qualifying\_active\_at} + t_{\text{idle}}$.
   - If $\text{current\_server\_time} \ge \text{idle\_deadline}$, the session is expired.
2. **Absolute Lifetime Ceiling Invariant ($t\_{\text{abs}}$):**
   - The session becomes permanently and irrevocably invalid once the elapsed time since initial session creation
     reaches $t_{\text{abs}}$ (candidate default: 6 hours).
   - _Formula:_ $\text{absolute\_deadline} = \text{created\_at} + t_{\text{abs}}$.
   - **Non-Negotiable Invariant:** The absolute deadline is an immutable anchor established at initial token issuance.
     **Refreshing the idle timeout must NEVER extend the session past its absolute ceiling.**
   - Once $\text{current\_server\_time} \ge \text{absolute\_deadline}$, the session terminates immediately, regardless
     of continuous activity or ongoing cart interaction.

##### 4.2 Qualifying Activity Policy (Distinguishing Active User Action from Passive Polling):

To prevent abandoned browser tabs, background worker polling, or network retry loops from keeping a session alive
indefinitely, the platform strictly segregates incoming traffic:

| Request Category                  | Examples                                                                | Qualifies for Idle Refresh? | Architectural Rationale                                                     |
| --------------------------------- | ----------------------------------------------------------------------- | --------------------------- | --------------------------------------------------------------------------- |
| **Active Cart Mutation**          | `POST /cart/items`<br>`DELETE /cart/items/:id`<br>`PUT /cart/items/:id` | **YES**                     | Demonstrates deliberate, real-time customer dining interaction.             |
| **Order Submission**              | `POST /orders` (checkout)                                               | **YES**                     | Primary business action of the guest session.                               |
| **Explicit Menu Navigation**      | `GET /menu/categories/:id`<br>`GET /menu/items/:id/details`             | **YES** (Rate-limited)      | Reflects active customer browsing across the menu catalog.                  |
| **Background Status Polling**     | `GET /orders/:id/status`<br>`GET /guest/sessions/ping`                  | **NO (Passive Traffic)**    | Automated client polling loops must not extend idle deadlines indefinitely. |
| **Network Retries & Heartbeats**  | Idempotent retries, network reconnection probes                         | **NO (System Traffic)**     | Automated browser recovery mechanics must not disguise user inactivity.     |
| **Silent Token Refresh Requests** | `POST /guest/sessions/refresh`                                          | **Conditional**             | Refreshes only if triggered by an authorized qualifying user action.        |

##### 4.3 Server-Authoritative Time Enforcement & Evaluation Sequence:

- **Zero Trust in Client Clocks:** Client-provided timestamps in HTTP headers (`Date`) or request bodies are **strictly
  ignored**. All deadline evaluations use PostgreSQL database time (`clock_timestamp()`) or synchronized backend server
  clocks (NTP UTC).
- **Evaluation Order on Incoming Requests:**
  1. _Cryptographic Verification:_ Is the token signature valid and audience correct?
  2. _Context Turnaround Check:_ Does `token.context_generation == service_contexts.context_generation`? If not $\to$
     `409 Conflict (StaleContextGeneration)`.
  3. _Absolute Ceiling Evaluation:_ Is $\text{now} \ge \text{token.abs\_exp}$? If yes $\to$
     `401 Unauthorized (GuestSessionAbsoluteExpired)`.
  4. _Idle Deadline Evaluation:_ Is $\text{now} \ge \text{session.idle\_deadline}$? If yes $\to$
     `401 Unauthorized (GuestSessionIdleExpired)`.
  5. _Qualifying Action Check:_ Is the requested endpoint classified as a Qualifying Activity?
     - _If Yes:_ Update $\text{session.last\_qualifying\_active\_at} = \text{now}$ and advance idle deadline using the
       illustrative formula: $$\text{new\_idle\_deadline} = \min(\text{now} + t_{\text{idle}}, \text{abs\_exp})$$
       `new_idle_deadline = min(now + t_idle, abs_exp)`
     - _If No:_ Execute request without modifying idle deadline.

---

#### 5. Session Creation, Refresh, Expiry, and Re-Entry Lifecycle

The complete conceptual lifecycle of a guest session proceeds through eight deterministic phases:

```mermaid
sequenceDiagram
    autonumber
    actor Customer as Guest Browser
    participant API as Fastify API Boundary
    participant DB as PostgreSQL State
    participant Staff as Staff Handheld / POS

    Note over Customer, API: Phase 1 & 2: QR Scan & Validation
    Customer->>API: POST /guest/sessions { qr_token: "QR-T04-XYZ" }
    API->>DB: Validate QR token, context active, fetch context_generation
    DB-->>API: Valid context (Table 4, Tenant A, Outlet 1, Generation 2)

    Note over API, Customer: Phase 3: Session Creation & Token Issuance
    API->>Customer: 201 Created { token: "JWT...", exp: +2h, abs_exp: +6h }

    Note over Customer, API: Phase 4 & 5: Qualifying Activity & Idle Refresh
    Customer->>API: POST /cart/items { item_id: 101, qty: 2 }
    API->>DB: Verify generation == 2; execute cart update
    API-->>Customer: 200 OK (Idle deadline refreshed to now + 2h, capped by abs_exp)

    Note over Customer, API: Phase 6: Expiry Threshold Reached
    Customer->>API: [Phone locked for > 2 hours]
    Customer->>API: POST /orders (Submit cart)
    API-->>Customer: 401 Unauthorized (GuestSessionIdleExpired)

    Note over Customer, API: Phase 7: Re-Entry via Valid QR Code
    Customer->>API: POST /guest/sessions { qr_token: "QR-T04-XYZ" }
    API->>DB: Verify context (Table 4 is still Open, Generation 2)
    API-->>Customer: 201 Created (Brand-NEW session GS-99, fresh exp +2h, fresh abs_exp +6h)

    Note over Staff, DB: Phase 8: Context Turnover / Table Closure
    Staff->>DB: Settle Bill & Close Table Session (Generation advances: 2 -> 3)
    Customer->>API: POST /orders (Using GS-99 with Generation 2)
    API->>DB: Check generation: Token(2) != DB(3)
    API-->>Customer: 409 Conflict (StaleContextGeneration - Table has been recycled)
```

##### Detailed Lifecycle Phase Rules:

1. **Phase 1: Physical QR Scan:** Customer points camera at table or counter QR code, navigating to
   `https://order.assopos.com/t/{qr_slug}`.
2. **Phase 2: Validation of Service Context:** Server decodes the QR slug, looks up `service_contexts`, and validates
   that the context is `is_active = true`, belongs to a valid tenant/outlet, and retrieves the authoritative
   `context_generation`.
3. **Phase 3: Session Creation & Credential Issuance:** Backend creates a guest session record and returns a signed
   credential containing tenant, outlet, context, generation, and dual-expiry claims.
4. **Phase 4: Customer Request Execution:** Customer browses menu and builds a cart. Each request is validated against
   signature, audience, tenant, and context generation.
5. **Phase 5: Qualifying Activity & Sliding Idle Refresh:** Qualifying interactions advance the idle deadline. The idle
   deadline is capped strictly by `abs_exp`.
6. **Phase 6: Session Expiration:** If inactivity reaches $t_{\text{idle}}$ or duration reaches $t_{\text{abs}}$, the
   session becomes permanently unusable. Subsequent calls return `401 Unauthorized`.
7. **Phase 7: Re-Entry via Valid QR Code:**
   - **No Token Replay / Resurrection:** An expired token cannot be "reopened" or resumed by replaying its old claims.
   - **Fresh Session Issuance:** If the customer is still seated and the table session remains open, re-scanning the
     physical QR code issues a **brand-new guest session** with its own fresh `created_at`, new idle deadline, and new
     absolute ceiling.
8. **Phase 8: Context Invalidation (Closure / Revocation / Reassignment):**
   - When a table session closes under SP-03, `service_contexts.context_generation` increments by 1.
   - Any outstanding guest token bearing the previous generation becomes **instantly invalid**, even if its nominal
     `exp` or `abs_exp` timestamp has hours remaining.

---

#### 6. Decoupling Guest-Session Expiry from Order & Billing Lifecycle

##### 6.1 The Core Lifecycle Decoupling Invariant:

**The expiration, invalidation, or deletion of a guest session has ZERO impact on backend order, kitchen, billing, or
settlement lifecycles.**

A guest session represents ephemeral browser authentication. The commercial contract and food preparation workflow
represent authoritative venue operational state governed by confirmed decisions **SP-03, SP-04, SP-06, SP-07, SP-08, and
SP-10**.

##### 6.2 Strict Isolation Across Canonical Order Lifecycle States:

Under the canonical domain model, order lifecycle states (`orders.status`) are strictly segregated from kitchen-ticket
preparation progress (`kitchen_tickets.status`). The `orders` table contains only canonical values
(`AwaitingStaffAcceptance`, `AwaitingPayment`, `Released`, `Completed`, `Rejected`, `Expired`, `Cancelled`). Preparation
states like `New`, `Preparing`, and `Ready` belong exclusively to child kitchen tickets (SP-04).

| Canonical Order Status at Session Expiry                 | Impact on Order Domain State                                                                                                                                                        | Impact on Kitchen / KDS                                                                                                                                                        | Impact on Bill & Payment                                | Customer Experience                                                                |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| **Draft Cart (Unsubmitted)**                             | Ephemeral cart discarded or retained locally in browser storage. Zero server order created.                                                                                         | None. No KDS tiles emitted.                                                                                                                                                    | None. No bill created.                                  | Customer must re-scan QR to start fresh cart.                                      |
| **`AwaitingStaffAcceptance`** (Dine-in QR unaccepted)    | **Unaffected.** Order remains strictly in canonical `AwaitingStaffAcceptance`. `orders.bill_id` remains `NULL` (SP-03B). Session expiry does not accept the order or create a bill. | None. KDS tickets not yet emitted (SP-04).                                                                                                                                     | None. Bill not yet created (SP-03A).                    | Order awaits staff acceptance; guest views status via tracking token or QR rescan. |
| **`AwaitingPayment`** (Counter QR unaccepted)            | **Unaffected.** Order remains in `AwaitingPayment`. Order expiry timer continues running independently.                                                                             | None. Prep tickets not yet emitted.                                                                                                                                            | Order attached to counter bill.                         | Cashier can still accept payment at POS; guest session expiry does not void order. |
| **`Released`** (Active order with child kitchen tickets) | **Unaffected.** Order remains strictly in canonical `Released` status. It does not transition to `Preparing` or `Ready` (which are kitchen-ticket states).                          | **Zero change.** Child kitchen tickets retain their independently governed statuses (`New`, `Preparing`, `Ready`). KDS tiles remain displayed; prep printers are not recalled. | Bill remains active in PostgreSQL for table settlement. | Food is cooked and served; customer pays cashier normally at conclusion of meal.   |
| **`Completed`** (Order fulfilled and settled)            | **Unaffected.** Order remains permanently in terminal `Completed` status.                                                                                                           | None. Child kitchen tickets already archived or handed over.                                                                                                                   | Settled bill remains immutable (`Closed / Settled`).    | Dining experience complete.                                                        |
| **Terminal States (`Cancelled`, `Expired`, `Rejected`)** | **Unaffected.** Order remains permanently in its canonical terminal state.                                                                                                          | Associated kitchen tickets (if any existed prior to cancellation) remain cancelled.                                                                                            | Unsettled balances governed by SP-07 / SP-08 / SP-10.   | Terminal orders remain immutable.                                                  |

##### 6.3 Preservation of Confirmed SP-03B Invariants:

- In accordance with confirmed decision **SP-03B**, unaccepted dine-in QR orders maintain `orders.bill_id = NULL`.
- Guest-session expiry must **never** automatically create a provisional bill, bind the order to a bill, accept the
  order, or transition the order to `Released`.
- Guest-session expiry must **never** close or terminate an active `table_sessions` record.

##### 6.4 Customer Experience on Token Expiry with In-Flight Orders:

If a guest's session expires while an order has already been submitted to the kitchen:

1. **Order Tracking Token View (Recommended Baseline — DEC-070):**
   - Upon successful order placement, the API returns a dedicated, narrowly scoped `order_tracking_token`.
   - The browser stores this tracking token in local storage.
   - If the main guest session token expires, the client switches to a read-only tracking view
     (`GET /guest/orders/:id/tracking?token=...`).
   - The tracking token permits viewing ticket preparation progress on KDS (e.g. kitchen statuses `New`, `Preparing`,
     `Ready`) for that specific order **only**, while the order itself remains in canonical `Released` status. It does
     **not** permit viewing other tables' orders, viewing the full table bill, adding new items, or modifying order
     details.
2. **Re-Scan Table QR Code:**
   - Alternatively, if the guest re-scans the physical table QR code, the server issues a new guest session for the
     active table.
   - To protect privacy against table snooping (e.g. a newly seated stranger viewing past diners' itemized receipts),
     the new session allows placing supplementary orders on the table bill, but itemized historical order lines are
     hidden unless unlocked via the specific order tracking token.

---

#### 7. Multi-Tenant, Outlet, and Service Context Isolation

##### 7.1 Cross-Tenant and Cross-Outlet Substitution Attacks:

In a multi-tenant platform, malicious actors may attempt to access menus, inject items, or view bills across tenant
boundaries. The platform enforces the following structural defenses:

1. **Token Scoping Integrity:** Every token contains cryptographically immutable `tenant_id` and `outlet_id` claims
   signed by the platform private key.
2. **Gateway Tenant Enforcement:** The Fastify API extracts `tenant_id` from the cryptographically verified token. Any
   client-supplied tenant header (`X-Tenant-ID`) or request payload parameter that conflicts with the token claim
   triggers immediate termination: `403 Forbidden (CrossTenantAccessDenied)`.
3. **Outlet Boundary Enforcement:** A guest token issued for Outlet 1 cannot be used to browse menus, access categories,
   or submit orders for Outlet 2, even within the same tenant.

##### 7.2 Real-Time Context Generation Verification (Negative Security Invariants):

Cryptographic signatures verify that a token was legitimately issued, but **cannot verify whether the physical table
context was recycled after token issuance**. Therefore, the server enforces real-time database validation:

```sql
-- Mandatory Database Guard on Order Submission & Cart Mutation
SELECT id, context_generation, is_active
FROM service_contexts
WHERE id = :token_context_id
  AND tenant_id = :token_tenant_id
  AND outlet_id = :token_outlet_id;
```

_Enforcement Outcomes & Request/Credential Categorization:_ The platform conceptually distinguishes request failures,
credential tampering, and context state transitions across distinct architectural layers:

1. **Category 1 — Malformed Request Payload or Invalid Client-Supplied Parameter:**
   - _Nature:_ The HTTP request body or query parameter is syntactically invalid, fails JSON schema validation, omits
     required fields, or supplies contradictory non-authoritative parameters (e.g. client attempts to send
     `{"context_id": "Table-5"}` in the request body while authenticated with a valid Table-4 token, or sends negative
     item quantities).
   - _Layer:_ Evaluated at the Fastify request schema validation / input sanitizer layer before domain execution.
   - _Proposed Status Mapping:_ Provisionally mapped to
     `400 Bad Request (MalformedRequest / ParameterValidationFailed / ContextMismatch)`. The server never accepts
     client-supplied parameters that contradict verified token claims.
2. **Category 2 — Invalid or Tampered Authentication Credential:**
   - _Nature:_ The bearer credential itself is malformed, has an altered payload, has an invalid/unverifiable
     cryptographic signature, lacks mandatory claims, or fails signature verification.
   - _Layer:_ Evaluated at the API gateway / Fastify authentication middleware.
   - _Proposed Status Mapping:_ Provisionally mapped to `401 Unauthorized (InvalidTokenSignature / InvalidCredential)`.
   - _Critical Rule:_ Credential tampering or signature failure is an authentication failure; it must **never** be
     treated as a mere `400 Bad Request`. Raw tokens or sensitive signature bytes must never be printed to logs.
3. **Category 3 — Validly Signed Credential with Stale Context Generation:**
   - _Nature:_ The token is legitimately signed and structurally valid, but its encoded `context_generation` does not
     match the active `service_contexts.context_generation` in PostgreSQL (because the previous table session ended and
     the table context was incremented under SP-03).
   - _Layer:_ Evaluated at the domain authorization / service-context gate.
   - _Proposed Status Mapping:_ Preserved as `409 Conflict (StaleContextGeneration)`. Completely prevents recycled table
     hijacking.
4. **Category 4 — Credential Bound to a Deactivated or Revoked Context:**
   - _Nature:_ The token is legitimately signed, but the physical service context has been marked inactive
     (`service_contexts.is_active = false`) due to table maintenance, venue closure, or QR code revocation.
   - _Layer:_ Evaluated at the service-context validation gate.
   - _Proposed Status Mapping:_ Preserved as `410 Gone (ContextDeactivated)`.

_Governance Note:_ Exact HTTP status code mappings remain provisional pending final Architecture and Security review.

---

#### 8. Session Security, Rate Limiting & Privacy Guardrails

##### 8.1 Credential Issuance and Route Protection:

- **Cryptographic Signing:** Tokens are signed using asymmetric cryptography (EdDSA Ed25519 or ECDSA ES256). Private
  keys are held exclusively by the Fastify backend; public keys are distributed to API gateway verifiers.
- **Universal Expiry Verification:** Every protected guest endpoint (`/guest/*`, `/cart/*`, `/orders/*`) strictly
  validates the dual-expiry boundaries before executing domain logic.
- **Rejection of Invalid Credentials vs. Malformed Requests:** Credential tampering, altered claims, or failed
  cryptographic signatures are rejected at the authentication layer (`401 Unauthorized: InvalidTokenSignature`), whereas
  malformed request bodies, syntax errors, or schema violations are rejected at request validation
  (`400 Bad Request: MalformedRequest`). Exact HTTP mappings remain provisional pending Architecture/Security review.
  Raw tokens or authentication secrets must never be exposed in error responses or logs.

##### 8.2 Rate Limiting and Abuse Mitigation:

Anonymous endpoints must be protected against denial-of-service, automated scraping, and spam order floods:

1. **Session Creation Throttle (`POST /guest/sessions`):**
   - Rate limited per IP address (e.g. max 20 session creations per minute per IP).
   - Rate limited per physical context (e.g. max 5 session creations per minute per physical QR slug).
2. **Order Submission Throttle (`POST /orders`):**
   - Rate limited per guest session (e.g. max 2 order submissions per minute).
   - Governed by the **Pending Order Cap** (candidate default: max 3 unaccepted/unsettled pending orders per service
     context under DEC-053).
3. **Repeated Failure Ban:** Rapid consecutive requests presenting invalid signatures or expired context generations
   trigger a temporary IP backoff (HTTP `429 Too Many Requests`).

##### 8.3 Observability, Log Masking & Audit Logging (Rule 8):

- **Zero Raw Tokens in Logs:** Full guest session tokens, JWT signatures, and order tracking tokens must **never** be
  logged in application stdout, access logs, or error monitoring systems (Sentry/Datadog).
- **Log Masking Utilities:** Any token logged for debugging must be truncated and hashed (e.g.
  `gs_01J8...W7 [hash: a8f9c2]`).
- **Structured Audit Events (`audit_log`):** The following non-sensitive lifecycle events are logged to the PostgreSQL
  audit log:
  - `GuestSessionCreated`: `{ session_id, tenant_id, outlet_id, context_id, context_generation, ip_hash }`
  - `GuestSessionExpired`: `{ session_id, reason: 'Idle' | 'Absolute' }`
  - `ContextTurnoverRejected`: `{ session_id, token_generation, current_generation }`
  - `CrossTenantAccessAttempted`: `{ session_id, token_tenant, target_tenant, ip }`
- **PII Scrubbing:** If a customer enters an optional pickup name (e.g. _"Priya"_), that name is redacted from general
  HTTP access logs (`pickup_name: [REDACTED]`).

---

#### 9. Concrete Acceptance Scenarios

The implementation of SP-11 must be validated against the following 16 testable acceptance scenarios:

1. **Scenario 1: Frictionless Anonymous Session Creation & Order Submission:**
   - _Precondition:_ Customer scans valid QR code for Table 4 (`context_id = C-04`, active `context_generation = 2`).
   - _Action:_ Client calls `POST /guest/sessions` providing only the valid QR token. Zero personal details, phone
     numbers, or credentials supplied. Customer adds items to cart and submits order (`POST /orders`).
   - _Result:_ Session is issued (`201 Created`). Order is placed successfully (`201 Created`). The guest session token
     contains authoritative claims `{ tenant_id, outlet_id, context_id: C-04, context_generation: 2 }`. No customer
     account or phone record is created.
2. **Scenario 2: Optional Pickup Name Handled Safely for Counter Takeaway:**
   - _Precondition:_ Counter QR ordering context. Customer submits order with optional pickup name `"Vikram"`.
   - _Action:_ Order is processed; KDS ticket is rendered; application logs and session records are inspected.
   - _Result:_ KDS ticket displays `#015 — Vikram` to assist counter staff callout. The guest session record contains
     zero personal name fields. Application HTTP access logs and audit tables redact the name
     (`pickup_name: [REDACTED]`).
3. **Scenario 3: Idle Timeout Expiry Enforcement:**
   - _Precondition:_ Guest token created at 12:00 PM with 2-hour idle timeout (`idle_deadline = 02:00 PM`). Last
     qualifying activity occurred at 12:15 PM (advancing idle deadline to 02:15 PM).
   - _Action:_ Customer phone remains inactive until 02:20 PM. Customer attempts to add an item to cart
     (`POST /cart/items`).
   - _Result:_ Server clock confirms current time (02:20 PM) exceeds idle deadline (02:15 PM). Request is rejected with
     `401 Unauthorized (GuestSessionIdleExpired)`. Zero database cart mutations occur.
4. **Scenario 4: Absolute Lifetime Hard Ceiling Enforcement:**
   - _Precondition:_ Guest token created at 12:00 PM with 6-hour absolute ceiling (`abs_exp = 06:00 PM`). Customer has
     been actively browsing and ordering continuously, with qualifying activity at 05:50 PM (which would nominally
     advance an uncapped idle deadline to 07:50 PM).
   - _Action:_ Customer attempts to place a supplementary order at 06:05 PM.
   - _Result:_ Server validates that current time (06:05 PM) exceeds immutable `abs_exp` (06:00 PM). Request is rejected
     with `401 Unauthorized (GuestSessionAbsoluteExpired)`. Continuous activity cannot extend a session past its
     absolute ceiling.
5. **Scenario 5: Passive Polling Does Not Prevent Idle Expiry:**
   - _Precondition:_ Guest token issued at 01:00 PM (`idle_deadline = 03:00 PM`). Customer leaves the browser tab open
     on the order tracking view. The browser automatically polls `GET /orders/101/status` every 30 seconds.
   - _Action:_ No user taps, cart changes, or qualifying interactions occur between 01:00 PM and 03:05 PM. At 03:05 PM,
     customer taps "Add Dessert".
   - _Result:_ Status polling requests were classified as passive non-qualifying traffic and did not advance the idle
     deadline. The request at 03:05 PM is rejected with `401 Unauthorized (GuestSessionIdleExpired)`.
6. **Scenario 6: Qualifying Activity Refreshes Idle Deadline Capped by Absolute Ceiling:**
   - _Precondition:_ Guest token issued at 12:00 PM (`abs_exp = 06:00 PM`, initial `idle_deadline = 02:00 PM`).
   - _Action A:_ At 01:30 PM, customer actively adds an item to cart (`POST /cart/items`).
   - _Result A:_ Request succeeds. Idle deadline advances to 03:30 PM ($01:30 + 2\text{h}$). Absolute ceiling remains
     06:00 PM.
   - _Action B:_ At 05:30 PM, customer actively adds another item to cart.
   - _Result B:_ Request succeeds. Uncapped idle calculation would be 07:30 PM, but the server caps the new idle
     deadline strictly at the absolute ceiling: $\text{idle\_deadline} = \min(07:30\text{ PM}, 06:00\text{ PM}) =
     06:00\text{ PM}$.
7. **Scenario 7: Tampered Token Rejection (Invalid Credential):**
   - _Precondition:_ Attacker obtains a valid guest token for Table 4 and alters the decoded JSON claim to
     `"context_id": "Table-5"` or `"context_generation": 9`, re-encoding without the server's private signing key.
   - _Action:_ Attacker sends `POST /orders` presenting the tampered token.
   - _Result:_ Cryptographic signature verification fails at the authentication layer. Request is rejected with
     `401 Unauthorized (InvalidTokenSignature)`. Credential tampering is treated as an authentication failure (not a 400
     Bad Request). Zero backend business logic executes, and raw token material is omitted from logs.
8. **Scenario 8: Cross-Tenant and Cross-Outlet Isolation Enforced:**
   - _Precondition:_ Guest holds valid token issued for Tenant A, Outlet 1.
   - _Action A:_ Guest calls `GET /menu/categories` with header `X-Tenant-ID: Tenant-B`.
   - _Action B:_ Guest calls `POST /orders` supplying payload `{"outlet_id": "Outlet-2"}`.
   - _Result:_ Both requests are rejected with `403 Forbidden (CrossTenantAccessDenied)`. The backend authorizes
     exclusively against the cryptographically verified token claims, rejecting client header/payload overrides.
9. **Scenario 9: Stale Context Generation Token Rejected on Recycled Table:**
   - _Precondition:_ Dining Party 1 dines at Table 4 under `context_generation = 2`. Party 1 finishes, settles the bill,
     and the host closes the table session. In accordance with SP-03, `service_contexts.context_generation` increments
     to `3`.
   - _Action:_ Party 1's phone (holding the generation 2 token, which nominally has 90 minutes of idle time remaining)
     attempts to submit a supplementary order (`POST /orders`).
   - _Result:_ The backend queries `service_contexts` under lock, observes $\text{token.context\_generation (2)} \ne
     \text{db.context\_generation (3)}$, and rejects the request with `409 Conflict (StaleContextGeneration)`. No orders
     are placed on the new party's table.
10. **Scenario 10: Re-entry Requires Fresh Session (No Replay of Expired Token):**
    - _Precondition:_ A guest's session has expired due to idle timeout.
    - _Action A:_ Client attempts to call `POST /guest/sessions/refresh` sending the expired token.
    - _Result A:_ Request is rejected with `401 Unauthorized (GuestSessionExpired)`. Expired tokens cannot be refreshed
      or revived.
    - _Action B:_ Customer re-scans the physical table QR code (`POST /guest/sessions { qr_token: ... }`). Table context
      remains active and open.
    - _Result B:_ Server issues a **brand-new guest session** with a fresh session ID, new issuance timestamp, fresh
      2-hour idle deadline, and fresh 6-hour absolute ceiling.
11. **Scenario 11: Session Expiry Does Not Cancel In-Flight Kitchen Orders:**
    - _Precondition:_ Dine-in order 201 was submitted at 01:00 PM and released to the kitchen
      (`orders.status = 'Released'`). Associated kitchen ticket `KT-201` is actively being prepared on station KDS
      (`kitchen_tickets.status = 'Preparing'`). At 03:00 PM, the customer's guest session expires due to idle timeout.
    - _Action:_ Automated expiry check evaluates the guest session; customer browser disconnects.
    - _Result:_ Order 201 remains strictly in canonical `orders.status = 'Released'` (never transitioned to
      non-canonical statuses like `Preparing` or `Cancelled`). The child kitchen ticket `KT-201` independently retains
      its status (`kitchen_tickets.status = 'Preparing'`). Zero kitchen tickets are recalled or cancelled. Table bill
      balance remains owed in PostgreSQL. The physical dining workflow proceeds completely undisturbed.
12. **Scenario 12: Unaccepted Dine-In QR Order Binding Preserved upon Session Expiry:**
    - _Precondition:_ Customer submits dine-in QR order 301 for Table 4. Order is in `AwaitingStaffAcceptance` with
      `orders.bill_id = NULL` (SP-03B). Before staff accepts, the customer's guest session expires.
    - _Action:_ Server processes guest session expiration.
    - _Result:_ Order 301 remains in `AwaitingStaffAcceptance`. Its `bill_id` remains `NULL`. The expiration does
      **not** create a table session, does **not** create a bill, and does **not** force-accept the order. When staff
      accepts the order on the POS handheld, it binds to the table session normally under SP-03.
13. **Scenario 13: Contradictory Client Parameter Rejection (Malformed Request):**
    - _Precondition:_ Guest holds valid, untampered token for Table 4 (`context_id = C-04`).
    - _Action:_ Guest crafts an API request to `POST /orders` with body `{"context_id": "C-05"}` (attempting to order
      food to Table 5).
    - _Result:_ Request schema validation detects a conflict between the client-supplied parameter and the authenticated
      token claim. Request is rejected with `400 Bad Request (ContextMismatch)`. The server does not accept client
      parameter overrides for context identity.
14. **Scenario 14: Closed or Revoked Service Context Rejection:**
    - _Precondition:_ Table 6 is taken out of service due to maintenance (`service_contexts.is_active = false`). A guest
      presents a previously issued, validly signed token for Table 6.
    - _Action:_ Guest attempts to fetch menu or submit order.
    - _Result:_ Backend checks `service_contexts.is_active` and rejects the request with
      `410 Gone (ContextDeactivated)`.
15. **Scenario 15: Minimal Data Collection & Plaintext Log Redaction:**
    - _Precondition:_ Guest scans QR, browses menu, places order, and disconnects.
    - _Action:_ Security audit inspects backend application logs, database tables, and metrics collectors.
    - _Result:_ Zero customer phone numbers, emails, or personal accounts exist in the database. Application stdout logs
      contain zero raw JWT tokens or customer names. All logged tokens are truncated and hashed.
16. **Scenario 16: Rate Limiting & Abuse Prevention Controls:**
    - _Precondition:_ A malicious script sends 50 requests per second to `POST /guest/sessions` targeting a single
      table's QR token.
    - _Action:_ Fastify rate-limiting plugin evaluates incoming traffic against context and IP thresholds.
    - _Result:_ Requests exceeding the threshold are throttled immediately with
      `429 Too Many Requests (RateLimitExceeded)`. Database connection pool is protected; zero spurious session rows are
      created.

---

#### 10. Governance, Review Sign-Off & Unresolved Dependencies

Implementation of SP-11 remains strictly gated on multi-disciplinary stakeholder sign-offs:

##### 10.1 Summary of Pending Stakeholder Sign-Offs:

| Governance Sphere                  | Reviewer Authority        | Item / Blocker                                                                                                    | Current Status                                      | Unlocks Upon Approval                                                                                                                          |
| ---------------------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **Product Owner Decisions**        | Product Owner             | Customer identity, profile matching, consent, pause ordering, stateful guest session, 24h tracking token          | ✅ **Confirmed (01 Nov 2026)**                      | Formalization of customer identity capture, guest session cookie transport, pause-ordering controls, and order tracking UX.                    |
| **Architecture & Security Review** | System Architect / AppSec | Stateful opaque token hash storage, cookie transport, context generation verification, burst thresholds           | 🟡 **Approved Direction / Validation Open**         | OpenAPI customer specification (`docs/openapi/customer-v1.yaml`) and Fastify session plugin implementation; empirical load thresholds pending. |
| **Legal & Privacy Counsel**        | Legal / Privacy Counsel   | Questions 11.10 – 11.13 (DPDP Act compliance, notice text, customer data retention, fiduciary roles, log masking) | 🔴 **BLOCKED (Blocker B-06 / Q-013, Q-014, Q-015)** | Production customer terms of service, privacy notice, and data purge cron jobs.                                                                |
| **Physical Schema DDL**            | Database Lead             | Migration M02 (`service_contexts.context_generation`, `is_active`, customer profiles, guest sessions)             | 🟡 Gated on SP-03 / SP-11                           | Authoring and applying migration `M02` upon implementation authorization.                                                                      |

---

### SP-12: Operational Controls, Pending-Order Acceptance & Kitchen Ticket Lifecycle

- **References:** DEC-039 (POS Immediate Release Baseline), DEC-052 (Operational Event Feed Cursor Invariant), DEC-053
  (Staff Acceptance Queue & Capacity Cap), DEC-056 (Item Unavailability & Rejection Policy), DEC-068 (KDS Cancellation
  Persistence & Acknowledgement), Q-065 (Individual vs. Audited Batch Acceptance), Blocker B-10 (Kitchen Device, Station
  Routing & Manual Reconciliation Pilots), SP-03 (Dine-In Session & Bill Binding), SP-04 (Order Numbering & Cutoff),
  SP-05 (ZeroDue Authorization), SP-06 (Release Gate Separation), SP-07 (Payment Holds & Voids), SP-08 (Late Payments),
  SP-09 (Cashier Void Restrictions), SP-10 (Walkout Accounting), SP-11 (Guest Session Decoupling).
- **Current Status:** **PROPOSED FOR PRODUCT OWNER & ARCHITECTURE REVIEW — NOT APPROVED** (Operational Controls &
  Kitchen Pilot Blocker B-10).
  - _Candidate Baseline Defaults (Under Review — NOT Approved):_
    - Outlet Pause-Ordering Switch: **Option 12.1A** (Blocks new guest QR submissions while continuing to permit
      authorized staff POS creation).
    - Pending-Order Capacity Cap: Candidate cap of **3 pending orders per service context** (counts
      `AwaitingStaffAcceptance` and `AwaitingPayment`).
    - Staff Acceptance Workflow: **Option 12.3A** (Individual order review and acceptance) proposed as baseline;
      **Option 12.3B** (Audited batch acceptance) evaluated as provisional alternative.
    - Kitchen Ticket Granularity: Open pending pilot site hardware review (**Blocker B-10**); evaluates single
      consolidated ticket versus station-specific child tickets (`Kitchen`, `Grill`, `Bar`).
    - Unavailable Item Protocol: **Option 12.6A** (Whole-order rejection with item-specific reason) proposed as initial
      baseline.
    - KDS Cancellation Delivery: Durable cancellation instruction requiring persistent on-screen alert and explicit
      station staff acknowledgement.
    - Offline & Outage Fallback: Strict prohibition of automatic release timers; candidate hardware failover paths and
      post-outage manual reconciliation proposals remain provisional pending physical venue equipment audit and pilot
      approval (**Blocker B-10**).
    - Operational Event Feed Consistency: Non-negotiable architectural invariant that a client must never permanently
      skip a committed, relevant event because a cursor advanced before an earlier event became visible (**DEC-052**);
      safe watermark/resume architecture pending technical selection.
- **Established Canonical Foundations Preserved (Non-Reopenable):**
  1. _Persisted Order Status Enum (DR v0.7 §5.3, SP-04, SP-11):_ Authoritative `orders.status` is strictly limited to:
     `AwaitingStaffAcceptance`, `AwaitingPayment`, `Released`, `Completed`, `Rejected`, `Expired`, `Cancelled`. Terms
     such as `Accepted`, `Preparing`, `Ready`, `InPreparation`, or `ReadyForHandover` belong exclusively to kitchen
     tickets or display projections and must **never** be persisted into `orders.status`.
  2. _Kitchen Ticket Lifecycle Independence (SP-04, SP-11):_ Child kitchen tickets (`kitchen_tickets.status`) possess
     their own decoupled state machine (`New`, `Preparing`, `Ready`, `Collected`, `Cancelled`). Expiration, rejection,
     cancellation, and kitchen progress must not be conflated.
  3. _Explicit Dine-In Staff Acceptance Gate (SP-03, SP-06):_ QR dine-in orders require explicit staff review and
     approval before release. Zero-review automatic release (timer-based or submission-based) remains strictly excluded
     from V1.
  4. _Unaccepted Dine-In Order Gate (Confirmed SP-03B):_ An unaccepted dine-in QR order maintains
     `orders.bill_id = NULL`. Staff acceptance triggers atomic table session creation, bill binding, and release to
     kitchen. A pending-order inbox must display contextual information without creating premature bills or phantom
     bindings.
  5. _Daily Order Number Allocation at Release (SP-04):_ Sequential daily order numbers (`daily_order_number`) are
     assigned exclusively when the order successfully passes the release gate and transitions to `Released`. Pending
     orders carry only a universal UUID.
  6. _Multi-Tenant & Outlet Cryptographic Isolation (Blueprint §4, Rule 2.5):_ Queues, inboxes, kitchen tickets, and
     event streams are strictly isolated by `tenant_id` and `outlet_id`. Cross-outlet or cross-tenant snooping is
     rejected at the API boundary.
- **Why It Matters:** Peak meal rushes test restaurant operations at their most vulnerable points. Uncontrolled QR order
  floods can overwhelm kitchen capacity, deplete pantry ingredients, and cause extreme customer wait times. Conversely,
  clumsy rejection workflows or poorly synchronized staff handhelds cause duplicate cooking, wasted food, lost revenue,
  and cashier confusion. Operational controls must be resilient to intermittent kitchen Wi-Fi, jammed thermal printers,
  and simultaneous staff actions, while maintaining absolute financial and inventory integrity.
- **Dependencies:** Product Owner approval of operational pause scope, capacity caps, batch acceptance, and rejection
  policies; Architecture and security validation of cursor event replay (DEC-052) and concurrency locks; Kitchen pilot
  site audit of physical printers, KDS tablets, and station topologies (Blocker B-10).

---

#### 1. Separation of Responsibilities & Governance Structure

Operational control encompasses three distinct governance domains that must not be conflated during review:

```mermaid
flowchart TD
    subgraph PO["1. Product Owner Operational Scope"]
        P1["Choice 12.1: Pause-Ordering Scope"]
        P2["Choice 12.2: Pending-Order Capacity Cap"]
        P3["Choice 12.3: Acceptance Mode (Individual vs Batch)"]
        P4["Choice 12.6: Item Unavailability Handling"]
    end

    subgraph ARCH["2. Architecture & Concurrency Scope"]
        A1["Transactional Context Locking (Capacity Enforcement)"]
        A2["Choice 12.9: Gapless Cursor Event Feed (DEC-052)"]
        A3["Idempotent Release & De-Duplication Logic"]
        A4["Choice 12.7: Durable KDS Cancellation Queue"]
    end

    subgraph VENUE["3. Venue & Pilot Scope (Blocker B-10)"]
        V1["Choice 12.5: Kitchen Station Topography (Grill, Bar, Hot)"]
        V2["KDS Screens vs ESC/POS Thermal Printers"]
        V3["Choice 12.8: Offline Manual Reconciliation Protocol"]
    end

    PO --> ARCH
    VENUE --> ARCH
    ARCH --> SYS["Authoritative Fastify Backend & PostgreSQL State"]
```

##### 1.1 Governance Domain Responsibilities:

1. **Product Owner Operational Scope (Business & Staff Experience):** Defines the business policies governing kitchen
   intake, the permissibility of batch operations, how unavailable food items are handled, and staff permissions for
   pausing order flow.
2. **Architecture & Engineering Scope (Data Integrity & Concurrency):** Defines the transaction isolation levels,
   row-level locking patterns, gapless cursor feeds (DEC-052), and idempotent de-duplication guards that prevent race
   conditions and duplicate kitchen tickets.
3. **Venue & Pilot Operational Scope (Physical Hardware & Staff Workflows — Blocker B-10):** Specifies the physical
   stations, thermal printer configurations, tablet placements, audio chime requirements, and manual paper procedures
   implemented during the physical pilot deployment.

---

#### 2. Choice 12.1 — Outlet Pause-Ordering Switch

##### 2.1 The Operational Problem:

During kitchen equipment failures, extreme dine-in surges, or staff shortages, floor managers must immediately stem the
flow of incoming orders. A pause switch must provide immediate operational relief without destroying in-flight kitchen
work or creating database inconsistencies.

##### 2.2 Evaluated Pause Scope Options:

```mermaid
flowchart LR
    PauseCmd["Manager Toggles Pause Switch"] --> ScopeCheck{Pause Scope Policy}
    ScopeCheck -->|Option 12.1A| GuestBlock["Block New Guest QR Submissions Only<br/>(Permit Staff POS Creation)"]
    ScopeCheck -->|Option 12.1B| TotalBlock["Total Intake Freeze<br/>(Block Guest QR + Staff POS)"]
    ScopeCheck -->|Option 12.1C| ContextBlock["Block QR + Allow Table Additions<br/>(Existing Seated Guests Only)"]
```

| Dimension                 | Option 12.1A: Block Guest QR Submissions Only (Recommended Default)                                       | Option 12.1B: Outlet-Wide Intake Freeze                                             | Option 12.1C: Block New Tables, Allow Open Session Additions                                                   |
| ------------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| **Mechanism**             | Guest QR submissions blocked at API gateway; staff POS terminals remain fully operational.                | All new order creation blocked across both QR and POS interfaces.                   | Blocks QR order creation for unseated tables; permits guests with active table sessions to add items.          |
| **Operational Rationale** | Kitchen relief while allowing floor staff to curate orders, take VIP orders, or manage walk-ins manually. | Total crisis shutdown (e.g., power loss, gas outage, fire alarm, kitchen collapse). | Prevents new table turnover while honoring commitments to guests already seated and dining.                    |
| **Risk / Downside**       | Staff might continue entering POS orders, continuing kitchen overload if undisciplined.                   | Staff cannot ring up a bottle of water or dessert for a seated diner.               | Complex customer messaging; difficult to communicate to waiting queue why some QR codes work and others don't. |
| **Product Owner Status**  | 🟡 **Candidate Default** (Subject to PO Review).                                                          | ⚪ Alternative for emergency shutdown.                                              | ⚪ Rejected for V1 as overly complex.                                                                          |

##### 2.3 Impact on Existing and In-Flight Records:

Activating the pause-ordering switch affects order creation **only**. The pause switch must **never** automatically
cancel, reject, expire, settle, or write off existing records:

- **`AwaitingStaffAcceptance` Orders:** Unaffected. Staff can review, accept, or reject pending orders already in the
  queue.
- **`AwaitingPayment` Orders:** Unaffected. Customers at counters or kiosks can still tender payment; cashiers can
  record payment and release orders.
- **`Released` Orders:** Unaffected. The kitchen continues food preparation.
- **Active Table Sessions & Bills:** Unaffected. Open table sessions remain open; cashiers can settle bills normally.
- **Customers Browsing Menu on QR:** Permitted to browse cached menu; however, upon tapping "Place Order", the
  submission is rejected.

##### 2.4 Server-Side Concurrency & Race Condition Resolution:

A client viewing an open menu before the pause was toggled must not bypass the pause switch:

1. **Server-Authoritative Evaluation:** Fastify backend checks `outlets.is_ordering_paused` inside the serialized
   order-creation transaction.
2. **Race Condition Resolution:** If a customer taps "Submit Order" at $T_0$ and the manager toggles "Pause Outlet" at
   $T_0 + 10\text{ms}$:
   - If the order transaction commits before the pause toggle transaction commits: The order is accepted into
     `AwaitingStaffAcceptance` (or `AwaitingPayment`).
   - If the pause toggle commits first: The order transaction encounters `is_ordering_paused = true`, rolls back, and
     returns `409 Conflict (OutletOrderingPaused)`.
3. **Customer Error Response:**
   ```json
   {
     "error": "OutletOrderingPaused",
     "message": "This outlet has temporarily paused online ordering to catch up with kitchen demand. Please ask your server for assistance.",
     "retryable": false
   }
   ```

---

#### 3. Choice 12.2 — Pending-Order Capacity & Concurrency Enforcement

##### 3.1 The Capacity Problem:

A group of unruly guests or a malicious actor scanning a table QR code could submit 20 consecutive draft orders,
flooding the staff handheld acceptance queue and filling kitchen prep rails. To prevent queue denial-of-service, the
system enforces a strict per-service-context limit on concurrent pending orders.

##### 3.2 Evaluated Capacity Limit (Candidate: 3 Pending Orders):

- **Candidate Default:** Maximum of **3 concurrent pending orders** per service context.
- **Qualifying Lifecycle States:** An order counts toward the cap if and only if it resides in an unreleased pending
  state:
  $$\text{Pending Order} \iff \text{orders.status} \in \{\mathtt{AwaitingStaffAcceptance},\ \mathtt{AwaitingPayment}\}$$
- **Non-Counting States:** Orders in `Released`, `Completed`, `Rejected`, `Expired`, or `Cancelled` do **not** count
  toward the pending cap.

##### 3.3 Scope and Configuration:

| Configuration Level          | Behavior                                                                                     | Recommended Scope                                                                         |
| ---------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| **Per Service Context**      | Table 4 can have at most 3 pending orders; Table 5 can simultaneously have 3 pending orders. | 🟡 **Candidate Default:** Restricts rogue table abuse without penalizing adjacent diners. |
| **Per Outlet Aggregate**     | Outlet can have at most 50 pending orders across all tables and counters combined.           | ⚪ **Secondary Guard:** Optional system-level backpressure defense.                       |
| **Per Service-Context Type** | Dine-in tables capped at 3; pickup/counter contexts capped at 10.                            | ⚪ Deferred to post-pilot configuration review.                                           |

##### 3.4 Manager Override Protocol:

In high-volume banquet settings or large party dining, an authorized manager may need to bypass the pending-order limit:

- **Authorization:** Requires role `MANAGER` or `OUTLET_SUPERVISOR` with PIN verification.
- **Audit Logging:** Emits a mandatory immutable audit log: `MANAGER_OVERRIDE_CAP` recording `staff_id`, `context_id`,
  `reason_code` (`LARGE_GROUP`, `VIP_GUEST`, `BANQUET`), and timestamp.
- **Duration:** Single-request bypass or temporary 15-minute window on the target service context.

##### 3.5 Server-Side Concurrency & Serialization:

The capacity limit must be enforced as an atomic invariant in PostgreSQL. Two concurrent requests for Table 4 must not
both read `count = 2` and simultaneously insert, resulting in 4 pending orders:

```sql
-- Transactional Concurrency Pattern on Order Submission
BEGIN;

-- 1. Acquire row lock on service context
SELECT id, is_active, context_generation
FROM service_contexts
WHERE id = :context_id
FOR UPDATE;

-- 2. Evaluate active pending count under lock
SELECT COUNT(*) AS pending_count
FROM orders
WHERE context_id = :context_id
  AND tenant_id = :tenant_id
  AND outlet_id = :outlet_id
  AND status IN ('AwaitingStaffAcceptance', 'AwaitingPayment');

-- 3. Invariant Assertion
-- IF pending_count >= :max_pending_orders (default: 3) THEN
--   ROLLBACK;
--   RAISE EXCEPTION 'PendingOrderCapReached';
-- END IF;

-- 4. Insert order row safely
INSERT INTO orders (id, context_id, status, ...) VALUES (...);

COMMIT;
```

##### 3.6 Capacity Re-Availability:

As soon as a pending order transitions out of `AwaitingStaffAcceptance` or `AwaitingPayment` (via staff acceptance to
`Released`, staff rejection to `Rejected`, customer cancellation to `Cancelled`, or automated expiry to `Expired`),
capacity is immediately freed for subsequent submissions.

---

#### 4. Choice 12.3 — Staff Acceptance Workflow: Individual vs. Audited Batch Acceptance

##### 4.1 The Acceptance Problem (DEC-053 / Q-065):

During high-volume rushes, staff holding POS handhelds may find accepting 15 individual table orders one-by-one tedious
and slow. However, indiscriminately providing an "Accept All" button introduces severe risks of releasing stale, unpaid,
or out-of-stock orders directly into the kitchen.

##### 4.2 Comparison of Acceptance Workflows:

```mermaid
flowchart TD
    subgraph Individual["Option 12.3A: Individual Acceptance Only"]
        I1["Staff views Order Card"] --> I2["Reviews items & context"]
        I2 --> I3["Taps 'Accept Order'"]
        I3 --> I4["Order releases atomically"]
    end

    subgraph Batch["Option 12.3B: Audited Batch Acceptance"]
        B1["Staff multi-selects 3 orders"] --> B2["Taps 'Batch Accept (3)'"]
        B2 --> B3["Server evaluates each order independently"]
        B3 --> B4["Independent transaction commits & consolidated report"]
    end
```

| Evaluation Dimension        | Option 12.3A: Individual Acceptance Only (Recommended Baseline)                               | Option 12.3B: Audited Batch Acceptance (Alternative)                                               |
| --------------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| **Staff Review Depth**      | **High:** Staff member explicitly reviews items, modifiers, and table number for every order. | **Low / Superficial:** Staff may blindly select all checkboxes to silence notifications.           |
| **Accidental Release Risk** | **Minimal:** Orders with 86'd items or questionable notes are caught before kitchen release.  | **Significant:** Accidental acceptance of duplicate customer attempts or invalid tables.           |
| **Rush Speed**              | Moderate: Requires 2–3 seconds per order tap.                                                 | Fast: 10 orders accepted in a single tap.                                                          |
| **Failure Recovery**        | Simple: Binary success/failure displayed on the single card.                                  | Complex: Partial batch success (e.g., 7 succeeded, 3 failed due to out-of-stock or closed tables). |
| **Audit Trail**             | Clear: Single `staff_id` directly tied to single `order_id` acceptance event.                 | Aggregated: `batch_acceptance_id` tracking multi-order bulk release action.                        |
| **Product Owner Status**    | 🟡 **Candidate Baseline** for V1 launch.                                                      | ⚪ Provisional alternative for post-pilot optimization.                                            |

##### 4.3 Mandatory Preconditions for Any Acceptance Action:

Regardless of whether individual or batch acceptance is utilized, **every single order must individually satisfy all
release preconditions before transitioning**:

1. **Context Validity:** `service_contexts.is_active` must be `true`, and context generation must match.
2. **Item Availability:** All ordered items must be active and not marked unavailable (86'd) in outlet menu.
3. **Financial / Bill Preconditions:**
   - Dine-in orders bind atomically to the active table session and bill (SP-03A/SP-03B).
   - Counter pay-first orders must satisfy the payment release gate ($N \ge T$) or valid manager override (SP-06).
4. **Independent Release Lifecycle:** Each accepted order receives its own atomic transition to
   `orders.status = 'Released'`, its own unique `daily_order_number` (SP-04), and its own kitchen ticket events.
5. **No Blind Release:** A batch command must **never** release an order whose payment hold expired or whose table was
   settled.

##### 4.4 Transactional Model for Batch Acceptance:

If the Product Owner approves batch acceptance (Option 12.3B), the backend must execute **Independent Per-Order Commits
with a Consolidated Response**:

- **Why Independent Commits?** An "All-or-Nothing" atomic batch transaction means one failed order (e.g. Table 2 just
  settled) rolls back the acceptance of 9 other valid orders. This causes staff confusion and repeated retry storms.
- **Consolidated Batch Response:** The Fastify API processes each order in an independent sub-transaction, returning a
  structured summary:
  ```json
  {
    "batch_id": "BATCH-20261028-001",
    "total_requested": 3,
    "succeeded_count": 2,
    "failed_count": 1,
    "results": [
      { "order_id": "ORD-001", "status": "Released", "daily_order_number": 42 },
      { "order_id": "ORD-002", "status": "Released", "daily_order_number": 43 },
      { "order_id": "ORD-003", "status": "AwaitingStaffAcceptance", "error": "TableSessionClosed" }
    ]
  }
  ```
- **Idempotency Guarantee:** If a staff member double-taps "Batch Accept" or retries due to network timeout, orders
  already in `Released` are safely acknowledged without generating duplicate order numbers or duplicate kitchen tickets.

---

#### 5. Choice 12.4 — Pending-Order Inbox, Alert Routing & Operational Notifications

##### 5.1 POS and Handheld Operational Inbox Specification:

Floor staff and cashiers require an unambiguous, low-cognitive-load queue displaying orders requiring immediate human
action.

##### 5.2 Required On-Screen Display Elements per Order Card:

1. **Service Context Label:** Clear physical table or counter identifier (e.g., `Table 4`, `Takeaway Counter 1`).
2. **Order Age & Countdown Timer:** Time elapsed since submission (e.g., `2m 14s ago`) and countdown to acceptance
   expiry deadline (e.g., `Expires in 7m 46s`).
3. **Item Breakdown & Modifiers:** Item names, quantities, and customer special notes (e.g.,
   `2x Masala Dosa (Extra Ghee, No Onion)`).
4. **Current Canonical Order Status:** Strictly displays canonical status (`AwaitingStaffAcceptance` or
   `AwaitingPayment`).
5. **Context / Session Summary (SP-03 Compliant):**
   - Shows existing open table bill total (if table session already exists).
   - **Critical SP-03 Compliance:** Displaying context summary must **never** create a table bill, and must **never**
     falsely attach pending unaccepted orders to the bill (`orders.bill_id` remains `NULL` until acceptance).
6. **Action Controls:** Prominent "Accept" and "Reject" buttons.

##### 5.3 Notification Lifecycle, Audio Alerts & Acknowledgement:

- **Audio Chime:** Incoming pending orders trigger a distinct audible chime on all authorized POS terminals and active
  floor handhelds.
- **Repeating Alert Tone:** If an order remains unaccepted for $> 60\text{ seconds}$, an escalating alert sounds at
  30-second intervals until acknowledged.
- **Visual Alert Banner:** A persistent badge shows the total count of pending orders requiring attention.
- **Screen Awake Lock:** Active staff handhelds operating the inbox view hold a wake-lock to prevent screen sleep during
  meal shifts.

##### 5.4 Multi-Device Synchronization & Conflict Resolution:

Multiple waitstaff may hold handhelds on the same floor simultaneously:

- **Instantaneous Dismissal:** When Staff Member A accepts Order 101 on Handheld 1, Order 101 vanishes from Handheld 2
  and the POS within $< 500\text{ms}$ via the operational event feed.
- **Race Condition Handling:** If Staff Member A (Handheld 1) taps "Accept" at the exact same moment Staff Member B
  (Handheld 2) taps "Reject":
  - The first transaction reaching PostgreSQL acquires the row lock on `orders` and succeeds.
  - The second transaction receives `409 Conflict (OrderAlreadyProcessed: Released)` and Handheld 2 displays a
    non-disruptive toast: _"Order #101 was already accepted by Server Rahul."_
- **Offline / Stale Handheld Reconnection:** A handheld reconnecting after a dead-zone Wi-Fi drop queries the backend
  using its last event cursor. Any order accepted, rejected, or expired while offline is immediately cleared from the
  device screen.

---

#### 6. Choice 12.5 — Kitchen Ticket Granularity, Routing & Lifecycle (Blocker B-10)

##### 6.1 The Kitchen Topology Problem:

Commercial kitchens do not operate as single monolithic entities. A single guest order may contain a tandoori starter, a
cocktail from the bar, a dosa from the hot griddle, and an ice cream dessert from the pantry. Emitting a single ticket
forces kitchen staff to run paper across stations, creating confusion and preparation delays.

##### 6.2 Hardware Inventory & Station Mapping (Blocker B-10 Pilot Audit):

Pilot deployment requires explicit cataloging of physical output devices across venues:

- **Device Modalities:**
  - **Screen-Based KDS:** Interactive Android/iPad touchscreens at preparation stations.
  - **Thermal Printers (ESC/POS):** Heavy-duty impact/thermal receipt printers on network/LAN (kitchen slips).
  - **Hybrid:** Kitchen stations use touchscreens; bar uses thermal paper chit printer.
- **Station Routing Taxonomy:** Menu items in the master catalog are tagged with a target `preparation_station`:
  - `STATION_KITCHEN` (Curries, breads, gravies)
  - `STATION_GRILL` (Tandoor, kebabs, hot plates)
  - `STATION_BAR` (Beverages, fresh juices, cocktails)
  - `STATION_PANTRY` (Cold appetizers, salads, desserts)
  - `STATION_EXPEDITOR` (Consolidated pass where all station items meet for plating and tray dispatch)

##### 6.3 Evaluated Ticket Granularity Models:

```mermaid
flowchart TD
    subgraph SingleTicket["Model 1: Consolidated Single Ticket"]
        O1["Order #42 Released"] --> T1["Single Ticket #42-K1<br/>(All items combined)"]
        T1 --> KDS1["Displayed only on Expeditor or Printed once"]
    end

    subgraph StationTickets["Model 2: Station-Specific Child Tickets (Pilot Proposed)"]
        O2["Order #43 Released"] --> ROUTE{Route by Item Station}
        ROUTE --> T_Grill["Grill Ticket #43-G<br/>(1x Paneer Tikka)"]
        ROUTE --> T_Bar["Bar Ticket #43-B<br/>(2x Mango Lassi)"]
        ROUTE --> T_Pantry["Pantry Ticket #43-P<br/>(1x Gulab Jamun)"]
        T_Grill --> KDS_G["Grill KDS / Printer"]
        T_Bar --> KDS_B["Bar Printer"]
        T_Pantry --> KDS_P["Pantry KDS"]
    end
```

| Evaluation Dimension             | Model 1: Consolidated Single Ticket                                      | Model 2: Station-Specific Child Tickets (Candidate Default)                                  |
| -------------------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| **Routing Accuracy**             | Poor: Stations must read whole ticket and manually identify their items. | Excellent: Stations see only items they are responsible for cooking.                         |
| **Partial Preparation Tracking** | Impossible: Ticket is either started or finished.                        | Granular: Bar marks drinks ready in 2 mins; grill marks tikka ready in 12 mins.              |
| **Hardware Failure Impact**      | Single Point of Failure: If kitchen printer jams, entire order is lost.  | Resilient: Bar printer failure does not block food preparation on grill KDS.                 |
| **Expeditor Pass Coordination**  | Expeditor has single chit; no visibility into station progress.          | Expeditor screen shows real-time matrix of which stations have finished their child tickets. |
| **Complexity & Pilot Effort**    | Very Low: 1 ticket per order.                                            | Moderate: Requires station routing rules and child ticket records.                           |
| **Status for Pilot (B-10)**      | ⚪ Fallback for single-station kiosks.                                   | 🟡 **Candidate Default** for full-service pilot.                                             |

##### 6.4 Child Kitchen Ticket State Machine:

Under Model 2, child kitchen tickets maintain their own independent lifecycle machine:

$$\text{kitchen\_tickets.status} \in \{\mathtt{New},\ \mathtt{Preparing},\ \mathtt{Ready},\ \mathtt{Collected},\ \mathtt{Cancelled}\}$$

- **State Independence Invariant:** `orders.status` remains strictly in `Released` while child tickets transition
  through `New`, `Preparing`, and `Ready`.
- **Order Completion Condition:** The parent order transitions to `orders.status = 'Completed'` only when all child
  tickets reach `Collected` (or are accounted for) **and** the financial bill is settled (SP-03).

---

#### 7. Choice 12.6 — Unavailable Items & Rejection Protocols (DEC-056)

##### 7.1 The 86'd Item Problem:

A diner submits an order containing four items. Between menu load and staff review, the kitchen 86's the fish curry. How
does staff handle the pending order?

##### 7.2 Comparison of Rejection Workflows:

| Evaluation Dimension           | Option 12.6A: Reject Entire Order with Reason (Recommended Baseline)                                                                | Option 12.6B: Staff-Side Item Removal Before Release                                                              |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **Mechanism**                  | Staff taps "Reject", selects reason `"Item 86: Fish Curry"`. Entire order is rejected; customer is notified and invited to reorder. | Staff taps "Edit Order", removes Fish Curry, server recalculates totals/tax, staff accepts remainder.             |
| **Customer Consent**           | Preserved: Customer is never charged for an altered order they did not explicitly approve.                                          | At Risk: Customer may not want the rice and naan without the fish curry.                                          |
| **Financial & Tax Complexity** | Zero: No money was taken for dine-in; counter payments refunded in full.                                                            | Severe: Requires recalculating bill total, updating tax line items (SP-02), and handling partial refunds/charges. |
| **Pre-Paid / Counter Impact**  | Clean: Pre-authorization or captured payment triggers automated reversal/refund.                                                    | Messy: Payment hold or captured payment must be partially settled, creating customer trust issues.                |
| **ZeroDue Edge Cases**         | None: Rejection eliminates order entirely.                                                                                          | High: Removing item could drop order total to zero, triggering SP-05 ZeroDue manager gates.                       |
| **Staff Fraud Vector**         | None: Staff cannot secretly edit customer items before cooking.                                                                     | High: Dishonest staff could alter item quantities or prices before acceptance.                                    |
| **Product Owner Status**       | 🟡 **Candidate Default for V1 Pilot**.                                                                                              | ⚪ Open for future enhancement post-pilot.                                                                        |

##### 7.3 Rules for Option 12.6B if Approved by Product Owner:

If the Product Owner selects staff item removal (Option 12.6B) for V1, the following mandatory guardrails apply:

1. **Dine-In (Unpaid):** Permitted only with explicit manager role; recalculates taxable totals server-side; pushes push
   notification / tracking screen update to customer.
2. **Counter (Paid / Payment Held):** Strictly **forbidden** to release modified order without customer electronic
   re-authorization if the price changes.
3. **Item Removal Audit:** Immutable audit record created: `ORDER_ITEM_REMOVED_BY_STAFF` recording `staff_id`,
   `item_id`, `removed_qty`, `original_total`, `new_total`, and `justification`.

---

#### 8. Choice 12.7 — KDS Cancellation Protocol & Acknowledgement (DEC-068)

##### 8.1 The Post-Release Cancellation Crisis:

Once an order transitions to `Released`, child kitchen tickets appear on KDS screens and thermal chits print. If the
customer walks out, cancels, or a cashier voids the order, simply updating a database row to `Cancelled` is completely
useless if the kitchen cooks the food anyway.

##### 8.2 Five-Stage Deterministic Cancellation Lifecycle:

```mermaid
sequenceDiagram
    autonumber
    actor Staff as Floor Staff / POS
    participant API as Fastify API
    participant DB as PostgreSQL State
    participant KDS as Station KDS / Printer
    actor Chef as Kitchen Station Cook

    Staff->>API: POST /orders/:id/cancel { reason: "Customer Walked Out" }
    API->>DB: Verify cancellation permitted (SP-09); UPDATE orders status='Cancelled'
    API->>DB: INSERT kitchen_cancellation_events (ticket_id, status='PendingAck')
    DB-->>API: Transaction Committed
    API-->>Staff: 200 OK (Order Cancelled)

    loop Event Push / Poll (DEC-052)
        KDS->>API: GET /kitchen/events?since_cursor=X
        API-->>KDS: CancellationEvent (Ticket #42-G CANCELLED)
    end

    Note over KDS, Chef: Visual Flashing Red Banner & Urgent Audio Buzzer
    KDS->>Chef: DISPLAY: "DO NOT COOK - ORDER #42 CANCELLED!"
    Chef->>KDS: Tap "Acknowledge Cancellation" (Select: 'Food Wasted' or 'Prep Not Started')
    KDS->>API: POST /kitchen/tickets/:id/acknowledge-cancel { waste_status: 'PREP_NOT_STARTED' }
    API->>DB: UPDATE kitchen_cancellation_events status='Acknowledged', acknowledged_by=Chef
    DB-->>KDS: 200 OK (Banner dismissed)
```

##### 8.3 Detailed Cancellation Protocol Rules:

1. **Persistent On-Screen Alert:** On screen-based KDS, the cancelled ticket changes to a high-contrast flashing red
   banner. It cannot be dismissed by normal ticket clearing; it requires pressing an explicit **"Acknowledge
   Cancellation"** prompt.
2. **Thermal Printer Cancellation Slip:** If the station uses a paper printer, the system immediately dispatches an
   urgent cancellation chit:
   ```text
   *** CANCELLATION NOTICE ***
   ORDER #42 - CANCELLED
   TABLE: 4 | TIME: 13:42:10
   DO NOT PREPARE THIS ORDER!
   ***************************
   ```
3. **Food Waste Tracking:** The kitchen acknowledgement must capture whether preparation had already begun:
   - `PREP_NOT_STARTED`: Zero ingredients lost.
   - `FOOD_WASTED`: Ingredients discarded; generates food waste loss audit log.
4. **Idempotency & Replay:** Repeated delivery of the cancellation event to the KDS is completely idempotent. A late
   acknowledgement cannot un-cancel the order or restore it to active preparation.
5. **Offline KDS Handling:** If the KDS tablet is temporarily offline when the cancellation is committed, the event
   queue holds the cancellation record. As soon as connectivity returns, the flashing cancellation banner appears
   immediately ahead of any new tickets.

---

#### 9. Choice 12.8 — Offline Operation, Device Failure & Manual Reconciliation (Blocker B-10)

##### 9.1 The Kitchen Operational Reality:

Kitchens are hot, greasy, hostile RF environments. Wi-Fi drops, thermal printers run out of paper or jam, and handheld
batteries die during meal rushes. However, because actual venue topologies, backup hardware availability, and staff
operational capacities vary widely across pilot sites (**Blocker B-10**), all hardware failover mechanisms and manual
reconciliation procedures are **proposed candidates pending physical pilot audit**, rather than approved V1 mandates.

##### 9.2 Candidate Device Outage Scenarios & Proposed Fallback Paths:

The following failure scenarios and candidate fallback paths represent evaluated design options. Every hardware-specific
failover path is strictly conditional on the venue actually possessing the designated backup device and approved routing
configuration:

| Failure Mode                                    | Direct Operational Impact                                                 | Proposed System Fallback Path (Conditional on Verified Pilot Hardware)                                                                                                                                                                                                 | Operational Decision Required if No Backup Hardware Exists                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **KDS Tablet Goes Offline**                     | Station cooks cannot see newly released orders or incoming cancellations. | _If venue has backup thermal printer at station:_ Fastify API detects unacknowledged ticket events (> 90s) and redirects print job to backup station printer.<br>_If venue has central expeditor screen:_ Expeditor marks items on behalf of station.                  | **Open Decision:** If station has neither backup printer nor expeditor screen, operational alternatives include: (a) alerting POS/handheld staff to pause intake for the affected station, (b) routing chits to a cashier printer for manual runner delivery, or (c) blocking release/dispatch for items routed to that station. Pausing intake/blocking dispatch and alerting POS staff is retained as a candidate conservative fallback, not an approved universal rule, pending Product Owner and pilot approval under Blocker B-10. |
| **Kitchen Printer Offline / Jammed**            | Thermal paper chit does not print.                                        | _If venue has backup expeditor printer:_ Printer queue driver detects offline/jam state via ESC/POS handshake and redirects to backup printer with `[REDIRECTED FROM STATION]` header.<br>_If venue has station KDS:_ Ticket is displayed digitally on station screen. | **Open Decision:** If no secondary printer exists, POS terminal displays printer error alert and provides authorized `"Reprint Kitchen Ticket"` button with non-duplicating watermark.                                                                                                                                                                                                                                                                                                                                                  |
| **POS Handheld Disconnects During Acceptance**  | Waiter taps "Accept", but connection drops before response returns.       | Server-side transaction either fully committed or rolled back. Handheld re-syncs state via gapless cursor upon reconnecting (Choice 12.9).                                                                                                                             | Waiter checks inbox: if order is gone, it was accepted; if still present, waiter taps accept again (strictly idempotent; zero duplicate releases).                                                                                                                                                                                                                                                                                                                                                                                      |
| **Total Venue Network Loss (Cloud / LAN Down)** | QR ordering and cloud sync completely halted.                             | QR order intake is impossible (cloud-hosted API). Seated diners order verbally through floor staff.                                                                                                                                                                    | **Proposed Workflow Option:** Staff switches to manual paper pads. Post-outage manual reconciliation protocol activated (requires Product Owner & Pilot sign-off).                                                                                                                                                                                                                                                                                                                                                                      |

##### 9.3 Proposed Offline Manual Reconciliation Protocol (Provisional Candidate):

If the Product Owner and Pilot Lead approve manual paper pad operations during total venue network failure, the
following strict invariants govern post-outage recovery:

1. **Zero-Automatic-Release Invariant (Non-Negotiable):** Timer-based automatic order release is **strictly forbidden**
   before, during, and after an outage. Outages can never trigger automated kitchen release.
2. **Post-Outage Manual POS Entry (Candidate Workflow):** When connectivity is restored, authorized staff manually input
   paper tickets into the POS:
   - Tagged with explicit source flag: `MANUAL_OFFLINE_RECONCILIATION`.
   - Binds to existing table sessions or creates settled bills using actual historical timestamps.
   - **Duplicate Food Prevention:** The system **suppresses kitchen KDS/printer event emission** for reconciled manual
     orders, preventing duplicate cooking of food that guests already consumed.
   - **Sequence Guard:** Daily order numbers are assigned in their standard sequential order at reconciliation, or
     flagged with a manual reconciliation prefix to preserve sequence auditing.
3. **Manager Sign-Off & Financial Audit:** All manually reconciled offline orders require mandatory manager PIN sign-off
   and an end-of-shift reconciliation report matching cash/card receipts against manual paper slips.

---

#### 10. Choice 12.9 — Reliable Operational Event Delivery & Gapless Reconnection (DEC-052)

##### 10.1 The Core Guarantee:

Under **DEC-052**, the operational event-delivery system must enforce a fundamental architectural guarantee:
$$\mathbf{\text{A client must never permanently skip a committed, relevant operational event because a cursor advanced before an earlier event became visible.}}$$

An operational event notification, audio alert, or live transport message is strictly an ephemeral signal; it is **not
proof** that the underlying event was durably recorded or consumed. Clients must be able to disconnect, experience
packet loss, or reconnect hours later and reliably reconstruct the exact authoritative state.

##### 10.2 Critical Distinctions in Distributed Event Ordering:

To prevent architectural flaws during implementation, the following distributed systems realities are recognized:

1. **Sequence Allocated Before Commit $\ne$ Commit-Order Sequence:** In PostgreSQL, auto-incrementing sequences or
   identity columns (`BIGSERIAL`, `nextval()`) allocate numbers at evaluation time, not at transaction commit time. If
   Transaction $T_1$ allocates sequence 101 but commits after Transaction $T_2$ (which allocated sequence 102), sequence
   102 becomes visible in the database _before_ sequence 101.
2. **Timestamp Assigned Before Commit $\ne$ Visibility Order:** Timestamps assigned via `now()` (transaction start time)
   or `clock_timestamp()` do not guarantee commit order. An earlier timestamp can commit and become visible long after a
   transaction with a later timestamp.
3. **Lookback Windows Are Heuristics, Not Correctness Guarantees:** Querying `WHERE event_time >= (cursor_time - 10s)`
   can help mitigate short overlaps, but it is **not a formal correctness guarantee**. If a batch transaction or
   network-blocked connection stalls for 12 seconds, or if clock skew occurs between nodes, events committing outside
   the lookback window are **permanently skipped**.
4. **Deduplication Prevents Duplication, Not Omission:** Client-side de-duplication (via unique `event_id`) ensures that
   receiving an event twice causes no harm. However, de-duplication does **nothing** to recover an event that the
   client's advancing cursor skipped entirely.

##### 10.3 Architecture Requirement: Safe Resume & Watermark Rule:

The chosen event-feed design must enforce a **safe resume/watermark rule**:

- A client's cursor or server-side checkpoint must **never advance beyond an unresolved in-flight event** that could
  later become visible with an identifier or timestamp lower than the advanced cursor.
- The watermark represents a boundary below which **all transactions are guaranteed to be committed or aborted**.
  Clients consume events strictly up to this safe boundary.

##### 10.4 Comparison of Illustrative Event-Feed Architectural Designs (Pending Architecture Selection):

| Design Direction                                                     | Mechanism & Correctness Argument                                                                                                                                                                                                                                                                 | Concurrency Implications                                                                                                           | Recovery Behavior                                                                                                           | Operational Cost                                                                                                                                                     |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Direction 1: Transactional Serialization via Scope-Level Counter** | An explicit counter table (e.g. `outlet_event_counters`) is locked `SELECT ... FOR UPDATE` inside the event-producing transaction. Event sequence numbers are strictly assigned in commit order without gaps.                                                                                    | **Low Concurrency:** Serializes event insertion per outlet, creating potential row-lock contention during multi-table meal rushes. | **Trivial:** Client simply queries `WHERE sequence_num > :cursor`. Zero gap risk.                                           | **Minimal:** Standard PostgreSQL tables; zero background workers or external infrastructure.                                                                         |
| **Direction 2: Explicit Safe Watermark / Replay Boundary**           | Events are written concurrently with standard IDs. A watermark tracking function or background outbox publisher computes the `safe_commit_watermark` (the highest sequence below which no uncommitted transactions exist). Clients consume events strictly $\le \text{safe\_commit\_watermark}$. | **High Concurrency:** Full transaction parallelism; zero lock contention on event insertion.                                       | **Robust:** Clients advance cursor only to verified watermark. No committed events can be back-filled behind the watermark. | **Moderate:** Requires watermark calculation (e.g. tracking `txid_snapshot` / active transaction IDs or an outbox worker). Introduces sub-second visibility latency. |
| **Direction 3: Commit-Ordered External Log / Replay Engine**         | Events are streamed via PostgreSQL logical replication (WAL decoding) or an append-only event broker (e.g. Kafka, NATS JetStream) where sequence order is determined strictly by the commit log.                                                                                                 | **Maximum Concurrency:** Decouples event streaming completely from relational table locks.                                         | **Industry Standard:** Offset-based consumer replay with guaranteed total commit order.                                     | **High:** Introduces external infrastructure dependencies and connection state management (subject to Phase 0 validation gate).                                      |

##### 10.5 Transport Independence & Authoritative Reconnect Sync:

- The architectural guarantee applies regardless of whether live delivery uses Server-Sent Events (SSE), WebSockets, or
  short-interval cursor polling.
- Reconnecting clients that have been disconnected for an extended duration ($> 60\text{ seconds}$) or whose cursor is
  invalidated must execute an authoritative full state reconciliation (`GET /orders/active`,
  `GET /kitchen/tickets/active`) rather than attempting unbounded historical replay.

---

#### 11. Cross-Decision Invariants Verification

SP-12 strictly honors all existing canonical decisions and rules:

| Decision ID | Canonical Rule / Invariant                                                                                                                            | How SP-12 Preserves and Complies                                                                                                                                                           |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **SP-03**   | Atomic table-session/bill creation on first acceptance; unaccepted dine-in orders have `orders.bill_id = NULL`. Exactly one open session per context. | Choice 12.3 and 12.4 preserve `bill_id = NULL` for all pending dine-in orders. Inbox displays context info without creating phantom bills. First acceptance triggers atomic SP-03 binding. |
| **SP-04**   | Canonical persisted `orders.status` enum; daily order numbers assigned exclusively at release; 04:00 business-day cutoff.                             | Section Frontmatter strictly limits `orders.status`. Daily order numbers are generated only at release event (Choice 12.3). Kitchen ticket states remain decoupled.                        |
| **SP-05**   | ZeroDue edge cases require explicit authorized release gates.                                                                                         | Choice 12.6 explicitly forbids staff item removal from bypassing ZeroDue manager validation.                                                                                               |
| **SP-06**   | Release gate separation; no timer-based or submission-based zero-review auto-release. Payment and acceptance are distinct gates.                      | Choice 12.1, 12.3, and 12.8 strictly enforce zero automatic release. Counter orders enforce payment gate ($N \ge T$) prior to release.                                                     |
| **SP-07**   | Payment holds, partial payment exceptions, manager resolution flag.                                                                                   | Choice 12.3 prevents batch acceptance from overriding expired holds or unresolved partial payment flags.                                                                                   |
| **SP-08**   | Terminal order immutability; external payment reconciliation.                                                                                         | Expired or rejected pending orders cannot be resurrected via acceptance retry.                                                                                                             |
| **SP-09**   | Cashier void window restrictions; statutory tax document immutability.                                                                                | Choice 12.7 cancellation protocol strictly integrates with SP-09 cashier void authorization rules.                                                                                         |
| **SP-10**   | Walkout accounting, closure kinds, session closure separation.                                                                                        | Table session closure or walkout write-off immediately clears pending orders without altering historical financials.                                                                       |
| **SP-11**   | Guest session expiry decoupled from order/bill lifecycle; context generation invalidation.                                                            | Inactive service contexts or stale context generations immediately reject acceptance attempts with `409 Conflict`.                                                                         |

---

#### 12. Testable Acceptance Scenarios

The following 17 acceptance scenarios define the verification criteria for SP-12. Scenarios reflecting proposed options
are explicitly marked as conditional:

1. **Scenario 1: Outlet Pause Blocks New Guest QR Submissions While Preserving Existing Orders:**
   - _Precondition:_ Outlet has 2 active dine-in orders in `AwaitingStaffAcceptance` and 3 orders in `Released`.
   - _Action:_ Manager activates the pause-ordering switch under Option 12.1A. A new customer scans a table QR code and
     attempts to submit an order.
   - _Result:_ The new customer's submission is rejected with `409 Conflict (OutletOrderingPaused)`. The 2 pending
     orders remain in `AwaitingStaffAcceptance` and can still be accepted by staff; the 3 released orders continue
     uninterrupted in the kitchen.
2. **Scenario 2: Concurrent Pause-Ordering and Order Submission Cannot Bypass Pause:**
   - _Precondition:_ Customer opens menu at 12:00:00. Manager toggles pause switch at 12:00:05. Customer taps "Place
     Order" at 12:00:05.002.
   - _Action:_ Server processes order creation transaction after pause toggle transaction commits.
   - _Result:_ Server-side transaction reads `outlets.is_ordering_paused = true` under lock, aborts order insertion, and
     returns `409 Conflict (OutletOrderingPaused)`. Zero orders are created.
3. **Scenario 3: Concurrent Submissions Cannot Exceed Per-Context Pending-Order Cap:**
   - _Precondition:_ Table 4 has 2 pending orders in `AwaitingStaffAcceptance`. Per-context cap is 3. Two diners at
     Table 4 simultaneously tap "Submit Order".
   - _Action:_ Fastify backend executes two concurrent order placement transactions.
   - _Result:_ Transaction A acquires the row lock on Table 4 context, counts 2 pending orders, increments count to 3,
     and successfully commits Order 101. Transaction B acquires the lock next, counts 3 pending orders, rejects
     insertion, and returns `429 Too Many Requests (PendingOrderCapReached)`. Table 4 never exceeds 3 pending orders.
4. **Scenario 4: Pending-Order Count Dynamically Updates on Lifecycle Transitions:**
   - _Precondition:_ Table 4 has reached its cap of 3 pending orders (`AwaitingStaffAcceptance`). Diner attempts to
     submit a 4th order and is rejected.
   - _Action:_ Floor staff accepts one pending order (transitioning it to `Released`). Diner immediately taps "Submit
     Order" again.
   - _Result:_ The pending count for Table 4 is now 2. The diner's submission succeeds, transitioning to
     `AwaitingStaffAcceptance` and returning table pending count back to 3.
5. **Scenario 5: Unauthorized Staff Cannot Override Pause Switch or Capacity Cap:**
   - _Precondition:_ Order submission for Table 6 is blocked due to capacity cap.
   - _Action:_ Staff member with role `TRAINEE_WAITER` attempts to force-submit the order without manager PIN.
   - _Result:_ Fastify authorization middleware rejects the request with `403 Forbidden (InsufficientPermissions)`. The
     override fails and an unauthorized access attempt is logged.
6. **Scenario 6: Acceptance Preconditions Evaluated Independently in Batch Mode (Conditional on Option 12.3B):**
   - _Precondition:_ Staff selects 3 orders for batch acceptance: Order 1 (Table 1, valid), Order 2 (Table 2, valid),
     and Order 3 (Table 3, table session closed 30s ago by cashier).
   - _Action:_ Staff submits batch acceptance request.
   - _Result:_ Backend processes orders using independent commits. Order 1 and Order 2 transition to `Released` with
     sequential daily order numbers. Order 3 fails with `409 Conflict (TableSessionClosed)`. The response clearly
     indicates 2 succeeded, 1 failed. Order 3 is not released to the kitchen.
7. **Scenario 7: Repeated Acceptance Requests Are Strictly Idempotent:**
   - _Precondition:_ Order 101 is in `AwaitingStaffAcceptance`.
   - _Action:_ Due to network latency, staff member double-taps "Accept", dispatching two identical
     `POST /orders/101/accept` requests with identical idempotency keys.
   - _Result:_ First request releases the order, assigns `daily_order_number = 42`, binds to bill, and emits kitchen
     ticket. Second request detects order already in `Released`, returns identical 200 OK response, and generates zero
     additional order numbers or kitchen tickets.
8. **Scenario 8: Pending Dine-In QR Order Remains Unbound to Bill Prior to Acceptance:**
   - _Precondition:_ Customer submits dine-in QR order for Table 4. Order resides in `AwaitingStaffAcceptance`.
   - _Action:_ Database auditor inspects `orders` row and `bills` table.
   - _Result:_ In accordance with SP-03B, `orders.bill_id` is strictly `NULL`. No bill row has been created for Table 4.
     The pending inbox displays the order without creating a bill.
9. **Scenario 9: Rejection of Order with Unavailable Item (Option 12.6A vs Option 12.6B):**
   - _Precondition:_ Order 105 contains an item that was just marked unavailable (86'd) by the kitchen.
   - _Action A (under Option 12.6A):_ Staff taps "Reject", selecting `"Item Unavailable: Fish Curry"`.
   - _Result A:_ Order 105 transitions to `Rejected`. No kitchen tickets are emitted. Customer tracking screen displays
     rejection notice with item-specific reason.
   - _Action B (under Option 12.6B):_ Staff removes the unavailable item and attempts release on an unpaid counter
     order.
   - _Result B:_ Request is blocked pending customer electronic re-authorization; unapproved staff modification without
     customer consent is rejected.
10. **Scenario 10: Kitchen Ticket Emitted Exclusively Upon Legitimate Order Release:**
    - _Precondition:_ Dine-in order is submitted and sits in `AwaitingStaffAcceptance`.
    - _Action:_ KDS query inspects active kitchen tickets for the station.
    - _Result:_ Zero kitchen tickets exist for this order. A kitchen ticket is emitted if and only if the order passes
      the release gate and transitions to `orders.status = 'Released'`.
11. **Scenario 11: Multi-Station Order Routing Maintains Decoupled Statuses:**
    - _Precondition:_ Order 201 is released, containing 1 Paneer Tikka (Grill) and 1 Mango Lassi (Bar).
    - _Action:_ System creates child tickets `KT-201-G` (Grill) and `KT-201-B` (Bar). Bar finishes drink and marks
      `KT-201-B` as `Ready`. Grill is still cooking (`KT-201-G` is `Preparing`).
    - _Result:_ Parent order remains strictly in `orders.status = 'Released'`. It does not transition to `Ready` or
      `Completed`. Child tickets accurately reflect independent station states.
12. **Scenario 12: Released Order Cancellation Creates Persistent Kitchen Cancellation Banner:**
    - _Precondition:_ Order 301 is in `Released` and displayed on Kitchen KDS.
    - _Action:_ Cashier initiates authorized cancellation under SP-09 rules.
    - _Result:_ `orders.status` transitions to `Cancelled`. A durable `kitchen_cancellation_events` record is created.
      Kitchen KDS replaces the prep card with a flashing high-contrast cancellation banner:
      `"DO NOT PREPARE - ORDER #301 CANCELLED"`.
13. **Scenario 13: Cancellation Acknowledgement is Durable and Idempotent:**
    - _Precondition:_ Cancellation banner for Order 301 is active on Kitchen KDS.
    - _Action:_ Station cook taps "Acknowledge Cancellation" and selects `"Food Not Wasted"`. Cook taps acknowledge
      button a second time.
    - _Result:_ First tap updates event to `Acknowledged` and records cook's staff ID. Banner is dismissed. Second tap
      is safely ignored as an idempotent no-op. Order remains permanently `Cancelled`.
14. **Scenario 14: Device Outage Does Not Erase Committed Release or Lose Cancellation (Conditional on Pilot
    Hardware):**
    - _Precondition:_ Kitchen printer runs out of paper and KDS tablet loses Wi-Fi connection. An order is released and
      subsequently cancelled.
    - _Action:_ System processes release and cancellation in PostgreSQL. 5 minutes later, KDS tablet regains Wi-Fi.
    - _Result:_ Zero records were lost, and the outage does not trigger automatic order release. Upon reconnection, the
      KDS receives the cursor event stream, recognizes the order was cancelled, and displays the cancellation notice. If
      configured backup devices exist (Blocker B-10), failover redirection operates without duplicate printing. If no
      verified backup hardware exists, the system guarantees that operational work is not silently lost and that staff
      receive an appropriate, durable or recoverable indication of the affected device/station outage; however, the
      exact operational response (such as pausing station intake, routing work through an approved alternative, or
      blocking dispatch for affected items) remains provisional pending the pilot configuration and Product Owner
      decision under Blocker B-10.
15. **Scenario 15: Out-of-Order Commit Safety & Gapless Event Recovery (DEC-052):**
    - _Precondition:_ Two concurrent transactions emit events: Transaction $T_1$ begins at 12:00:00.001 and is assigned
      identifier $E_1$, but takes 80ms to commit. Transaction $T_2$ begins at 12:00:00.002, is assigned identifier
      $E_2$, and commits in 10ms. A KDS client polls or streams events at 12:00:00.020 (when $T_2$ is committed but
      $T_1$ is still in-flight).
    - _Action:_ Client requests latest events. Later, Transaction $T_1$ commits at 12:00:00.081. Client executes its
      subsequent event fetch.
    - _Result:_ In accordance with DEC-052, the event delivery engine's safe watermark rule prevented the client's
      resume checkpoint from permanently advancing beyond the uncommitted $E_1$. Upon the subsequent fetch, $E_1$ is
      reliably delivered to the client. The client never permanently skips $E_1$. Any duplicate delivery of $E_2$ is
      handled idempotently via event ID de-duplication without confusing de-duplication with event omission.
16. **Scenario 16: Cross-Tenant and Cross-Outlet Queue Access Strictly Prevented:**
    - _Precondition:_ Waitstaff authenticated for Tenant A, Outlet 1 attempts to query the pending order queue.
    - _Action:_ Request includes header or parameter for Tenant B or Outlet 2.
    - _Result:_ Fastify authorization gate enforces token cryptographic claims, rejecting request with
      `403 Forbidden (CrossTenantAccessDenied)`. Zero cross-tenant order data is exposed.
17. **Scenario 17: Post-Outage Manual Fallback Reconciles Without Duplicate Preparation or Numbering (Conditional on
    Pilot Approval):**
    - _Precondition:_ Total venue Wi-Fi failure forced staff to use paper pads during a 30-minute rush (conditional on
      Product Owner & Pilot approval under Blocker B-10). Food was already cooked and served from paper slips.
    - _Action:_ Connectivity returns. Manager enters manual paper tickets via POS using `MANUAL_OFFLINE_RECONCILIATION`
      flag.
    - _Result:_ System records the order and bill for financial settlement, but suppresses kitchen KDS/printer event
      emission, preventing duplicate food preparation. Historical order is reconciled without corrupting daily
      sequential numbering.

---

#### 13. Governance, Review Sign-Off & Open Dependencies

Implementation of SP-12 remains strictly gated on stakeholder sign-offs:

##### 13.1 Summary of Pending Stakeholder Sign-Offs:

| Governance Sphere                     | Reviewer Authority                    | Item / Blocker                                                                                                    | Current Status                | Unlocks Upon Approval                                                                             |
| ------------------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------- |
| **Product Owner Decisions**           | Product Owner                         | Choices 12.1 – 12.4, 12.6 (Pause scope, pending cap, individual vs batch acceptance, item rejection policy)       | ⚪ **Pending Review**         | Formalization of staff POS UI/UX, customer pause messaging, and order intake rules.               |
| **Architecture & Concurrency Review** | System Architect / Tech Lead          | Choices 12.2, 12.7, 12.9 (Context row locking, durable cancellation queue, DEC-052 cursor consistency)            | ⚪ **Pending Review**         | OpenAPI staff/kitchen specification (`docs/openapi/staff-v1.yaml`) and Fastify event feed engine. |
| **Kitchen Hardware & Venue Pilot**    | Operations Lead / Venue Pilot Manager | Choice 12.5, 12.8 (Blocker B-10: Station topology, KDS vs thermal printer audit, manual reconciliation procedure) | 🔴 **BLOCKED (Blocker B-10)** | Hardware procurement, printer driver selection (ESC/POS), and physical pilot deployment.          |
| **Physical Schema DDL**               | Database Lead                         | Migration M03 (`kitchen_tickets`, `kitchen_cancellation_events`, `outlets.is_ordering_paused`)                    | 🟡 Gated on SP-04 / SP-12     | Authoring and applying migration `M03`.                                                           |

---

### SP-13: Tenant Lifecycle, Onboarding, Approval & Activation

- **References:** DEC-008 (Dual Onboarding Requirement: Manual & Self-Service Channels; Lifecycle Details Open), DEC-027
  (Multi-Business Staff Memberships & Tenancy Scope), DEC-029 (Provisional Self-Service Signup & Platform Approval
  Gate), DEC-072 (Privacy-by-Design, Data Minimization & Open Retention Periods), DEC-073 (Separation of Business-Record
  vs Guest-Data Retention), Q-040 (Self-Service Activation & Approvers), Q-041 (Onboarding Volume & Moderation), Q-042
  (Multi-Business Staff Membership), Q-043 (Platform Support Access & MFA), Blocker B-02 (Tenant Membership &
  Cross-Tenant Controls), Blocker B-03 (Self-Service Activation Lifecycle, Approver, Signup Verification, Terms/Privacy,
  Email & Subscription Relationship), Blocker B-06 (Customer Data, Receipt/Ready Communication, Data Retention & Legal
  Responsibilities), SP-01 (Tenancy Model & Menu Hierarchy), SP-03 (Session Lifecycle & Bill Binding), SP-04 (Order
  Numbering & Timezone Cutoff), SP-06 (Release Gate Separation), SP-11 (Guest Session Decoupling), SP-12 (Operational
  Controls & Pause Switch).
- _Canonical Blocker Note on B-08:_ In Decision Register v0.7 §7.4, **Blocker B-08** canonically governs service context
  semantics, pending session orders, guest generation, remote takeaway, and cancellation/expiry policy (session/QR
  schema), not tenant onboarding. The primary canonical blocker governing self-service tenant onboarding, activation
  lifecycle, verification, and operator approval is **Blocker B-03**.
- **Current Status:** **PROPOSED FOR PRODUCT OWNER, ARCHITECTURE & SECURITY REVIEW — NOT APPROVED** (Self-Service
  Onboarding Blocker B-03; Legal & Retention Blocker B-06).
  - _Candidate Baseline Defaults (Under Review — NOT Approved):_
    - Dual-Channel Onboarding: Both manual platform-assisted provisioning and public self-service registration remain
      fully supported for V1 (DEC-008; Blueprint §7).
    - Self-Service Approval Workflow: **Option 13.1A** (Self-service registration creates an unapproved application /
      sandbox tenant requiring explicit platform operator review and approval prior to live public ordering; aligns with
      provisional DEC-029).
    - Tenant Lifecycle Model: Illustrative multi-stage progression: `Draft` / `PendingReview` $\to$ `Approved` $\to$
      `Active` (with operational states `Suspended`, `Rejected`, and `Closed`).
    - Initial Owner Identity: Assigned during registration, bound to the tenant, and verified via cryptographic email
      token before live activation.
    - Terms Acceptance Evidence: Proposed electronic clickwrap recording accepting user ID, version string, server
      timestamp, with candidate evidence attributes (document digest, network IP address, browser user-agent) evaluated
      under privacy-by-design and data minimization (DEC-072).
    - Email Verification Dependency: Explicit prerequisite before live tenant activation (Blocker B-03); includes
      authenticated out-of-band operator recovery for delivery failures.
    - Dual Activation Gate: Strict architectural separation between **Tenant Administrative Activation** (authorizing
      catalog and outlet configuration) and **Individual Outlet Live Ordering Activation** (authorizing public QR code
      order intake).
    - Suspension, Closure & Retention: Non-destructive administrative and operational suspension preserving in-flight
      orders, open bills, and immutable compliance records; candidate read-only archival upon closure restricts
      operational access, while exact statutory retention durations, legal holds, and distinct deletion or anonymization
      procedures for financial vs guest personal data remain **OPEN — PENDING CA/LEGAL REVIEW** (DEC-072, DEC-073,
      Blocker B-06).
- **Established Canonical Foundations Preserved (Non-Reopenable):**
  1. _Dual Onboarding Requirement (DEC-008 / Blueprint §7):_ Both manual operator provisioning and public self-service
     registration are mandatory V1 channels. DEC-008 confirms both channels are required, while lifecycle, activation,
     and approval details remain open.
  2. _Single-Tenant Staff Membership (Confirmed SP-01A / DEC-027):_ In V1, a user staff account belongs to exactly one
     tenant business. Staff may be assigned to multiple outlets within that single tenant, but cross-tenant user
     switching is strictly excluded.
  3. _Shared Business Catalog with Outlet Overrides (Confirmed SP-01B / DEC-027):_ The tenant owns the master menu
     catalog; outlets inherit items, toggle availability, and optionally override prices.
  4. _Multi-Tenant Cryptographic & Transactional Isolation (Blueprint §4, Rule 2.5):_ Complete tenant isolation is
     enforced at the API gateway, database, and background worker layers. Cross-tenant reads or mutations must fail with
     immediate authorization rejection (`403 Forbidden`).
  5. _Order and Release Invariants Intact (SP-03, SP-04, SP-06, SP-11, SP-12):_ An unactivated tenant or unapproved
     outlet cannot take live orders. Guest QR submissions require active service contexts, unpaused outlets, and
     validated release gates.
  6. _Statutory Legal & Privacy Governance (Blocker B-06, DEC-072, DEC-073 / Q-013, Q-014, Q-015):_ Merchant terms
     enforceability, data processor vs. fiduciary roles, customer notices under the Indian DPDP Act 2023, data
     minimization, and the fundamental distinction between financial business records and guest personal data remain
     strictly blocked on qualified legal, privacy, and Chartered Accountant review. No universal, eight-year, or blanket
     retention duration is approved or established.
- **Why It Matters:** The tenant onboarding and activation boundary is the primary security, legal, and operational
  perimeter of the ASSO platform. Allowing unverified or fraudulent businesses to immediately accept live customer QR
  payments exposes the platform to financial fraud, chargeback liability, regulatory penalties, and illegal menu
  publication. Conversely, overly complex or slow manual onboarding chokes business growth. The system must provide a
  secure, auditable, and resilient path from initial registration to live dining operations without conflating
  administrative setup with public commercial readiness.
- **Dependencies:** Product Owner review of onboarding channels, approval requirements, and subscription policies
  (DEC-008, DEC-029, Blocker B-03, Q-040, Q-041); Architecture and security review of operator authorization, MFA
  controls, and invitation token lifecycles (Blocker B-02, Q-043); Legal and Chartered Accountant review of merchant
  terms, electronic consent, DPDP compliance, and distinct financial vs guest data retention periods (Blocker B-06,
  DEC-072, DEC-073, Q-013, Q-014, Q-015); Physical outlet and kitchen configuration audit (Blocker B-10, SP-12). [Note:
  Blocker B-08 canonically governs service context semantics, pending session orders, remote takeaway, and
  cancellation/expiry policy in Decision Register v0.7 §7.4, not tenant onboarding.]

---

#### 1. Conceptual Distinctions & Domain Boundaries

To prevent architectural ambiguity and avoid conflating registration with operational readiness, the platform formally
distinguishes nine distinct domain entities and lifecycle concepts.

_Conceptual Boundary Note:_ All named entities in this section (e.g. `registration_requests`, `terms_acceptances`,
`email_verifications`, and `tenant_lifecycle_events`) represent **illustrative logical concepts only**. They do NOT
describe an approved database schema, DDL specification, or mandatory separate physical tables. Physical schema
modeling, table normalization, and indexing are deferred to Phase 1 design after governance approval.

```mermaid
flowchart TD
    subgraph Intake["1. Registration & Applicant Intake (Conceptual Models)"]
        R1["Applicant / Registration Request<br/>(Conceptual: unvetted signup record)"]
        R2["Initial Owner Identity<br/>(Conceptual: user / auth credentials)"]
        R3["Email Verification<br/>(Conceptual: verification event / state)"]
        R4["Terms Acceptance Evidence<br/>(Conceptual: consent evidence record)"]
    end

    subgraph Governance["2. Governance & Review Gate"]
        G1["Platform Operator Review<br/>(B-03 Approval Action)"]
        G2["Tenant Lifecycle State<br/>(Conceptual: Draft -> Approved -> Active)"]
    end

    subgraph Operations["3. Operational Venue Readiness"]
        O1["Outlet Creation & Configuration<br/>(Conceptual: Configuring -> Ready)"]
        O2["Catalog & Kitchen Routing<br/>(Master catalog, preparation stations)"]
        O3["Service Contexts & QR Slugs<br/>(Contexts: Table 4, Counter 1)"]
        O4["Live Public QR Ordering Gate<br/>(SP-12 Pause Switch: Unpaused)"]
    end

    R1 --> R2
    R1 --> R3
    R1 --> R4
    R2 & R3 & R4 --> G1
    G1 --> G2
    G2 --> O1
    O1 --> O2 & O3
    O2 & O3 --> O4
```

##### 1.1 Formal Domain Entity Definitions (Illustrative Conceptual Models):

1. **Applicant / Registration Request (Conceptual: `registration_requests`):** An ephemeral logical record submitted via
   the public signup portal. Represents an unvetted commercial entity seeking access. It is **not** an operational
   tenant, has no live ordering capabilities, and does not represent an approved physical table.
2. **Tenant / Business Account (Conceptual: `tenants`):** The authoritative multi-tenant partition representing a
   legally distinct dining enterprise. Logically owns outlets, master menus, tax profiles, and staff memberships.
3. **Initial Tenant Owner / Administrator Identity (Conceptual: `users` / `staff_memberships`):** The primary human user
   who holds administrative authority over the tenant account. Bound strictly to the tenant under the confirmed SP-01A
   single-business membership model.
4. **Tenant Onboarding Approval:** An audited administrative governance event whereby an authorized platform operator
   (or verified automated rule engine) transitions an applicant into an approved commercial tenant (Blocker B-03).
5. **Outlet Creation & Outlet Readiness (Conceptual: `outlets`):** A physical dining premises (e.g. flagship restaurant,
   mall kiosk). An outlet possesses its own physical address, operating timezone, business-day cutoff (SP-04), and
   kitchen stations (SP-12).
6. **Terms Acceptance & Version Evidence (Conceptual: `terms_acceptances`):** An immutable, tamper-evident logical
   record linking a specific authenticated user, a tenant, an exact terms version string, and proposed verification
   evidence to demonstrate non-repudiable agreement.
7. **Email & Identity Verification (Conceptual: `email_verifications`):** The logical verification workflow confirming
   that the applicant controls the nominated administrative email address (Blocker B-03).
8. **Tenant & Outlet Live Activation:** The independent operational gates:
   - _Tenant Activation:_ Permits tenant administrators to log into the management portal, configure menus, manage
     staff, and provision outlets.
   - _Outlet Live Activation:_ Permits the physical outlet to publish QR codes and accept commercial customer orders
     under SP-12 operational controls.
9. **Operational Suspension, Reactivation, and Closure:** Administrative lifecycles governing temporary operational
   pauses, regulatory suspensions, and permanent business decommissioning without destroying historical accounting
   records.

_Architecture Note:_ These entities represent conceptual domain boundaries. Whether they are stored in separate
relational tables or unified normalized structures is an implementation detail for Phase 1 physical schema design.

---

#### 2. Decision 13.1 — Manual Onboarding and Self-Service Registration Channels

##### 2.1 The Channel Problem (DEC-008, DEC-029 / Blocker B-03):

In accordance with DEC-008 and Blueprint §7, ASSO QR Order requires **both** manual provisioning and self-service
registration in V1:

- High-value restaurant chains, enterprise pilots, and white-glove venues require manual onboarding assisted by ASSO
  platform sales and operations engineers.
- Independent cafes, food trucks, and quick-service outlets require a frictionless self-service registration portal to
  drive organic product adoption.

DEC-008 confirms that both channels are required in V1, while lifecycle, activation, and approval details remain open.
DEC-029 establishes the provisional direction that self-service signup creates a sandbox or pending tenant with manual
operator approval required prior to public live ordering (Blocker B-03).

The fundamental operational decision is determining how self-service registrations are reviewed and activated, and how
manual provisioning converges into the shared operational lifecycle.

##### 2.2 Comparison of Onboarding and Approval Models:

```mermaid
flowchart TD
    subgraph OptionA["Option 13.1A: Approval Before Live Activation (Recommended Baseline)"]
        A1["Self-Service Signup"] --> A2["Sandbox/Pending Tenant Created"]
        A2 --> A3["Owner Configures Menu & Outlets"]
        A3 --> A4["Operator Review & Approval"]
        A4 --> A5["Live QR Ordering Activated"]
    end

    subgraph OptionB["Option 13.1B: Hybrid Sandbox -> Review on Live Publish"]
        B1["Self-Service Signup"] --> B2["Instant Sandbox Tenant"]
        B2 --> B3["Self-Service Setup & Test Mode"]
        B3 --> B4["Owner Taps 'Go Live'"]
        B4 --> B5["Platform Compliance Review"]
        B5 --> B6["Live Ordering Unlocked"]
    end

    subgraph OptionC["Option 13.1C: Fully Automated Instant Live Activation"]
        C1["Self-Service Signup"] --> C2["Automated Email/Phone Verify"]
        C2 --> C3["Instant Live Ordering Without Human Review"]
    end
```

| Evaluation Dimension            | Option 13.1A: Review & Approval Before Activation (Candidate Baseline)                                                                                         | Option 13.1B: Hybrid Sandbox with Review at "Go Live"                                                                                                                       | Option 13.1C: Automated Instant Live Activation                                                                                    |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| **Mechanism**                   | Public signup creates an unapproved `Draft` / `PendingReview` tenant. Platform operators review business credentials before any operational access is granted. | Signup grants instant access to a restricted "Sandbox" tenant (test orders only). Tapping "Go Live" triggers an operator compliance review before public QR codes activate. | Automated heuristics (email verification + payment card check) grant instant live QR ordering capabilities with zero human review. |
| **Fraud & Abuse Protection**    | **Maximum:** Zero risk of spam restaurants, scam QR menus, or fraudulent chargeback fronts publishing menus.                                                   | **High:** Sandbox prevents public fraud; review occurs only when the venue is genuinely ready to launch.                                                                    | **Extremely Poor:** High vulnerability to fraudulent merchant onboarding, money laundering, and illegal menu publication.          |
| **Time-to-Setup for Applicant** | Slower: Applicant waits for operator review before accessing management tools.                                                                                 | **Immediate:** Applicant can spend hours designing their menu and uploading photos while review is pending.                                                                 | **Immediate:** Instant live ordering.                                                                                              |
| **Operator Support Burden**     | High: Operators must review every registration, including abandoned or frivolous attempts.                                                                     | **Efficient:** Operators review only applicants who actually completed menu setup and requested to go live.                                                                 | Minimal: Fully automated until chargebacks or fraud reports occur.                                                                 |
| **Pilot Alignment**             | Aligns directly with provisional DEC-029 and Blocker B-03 requirements.                                                                                        | Strong modern SaaS pattern; reduces administrative friction for serious operators.                                                                                          | Violates risk guardrails for Indian payments and FSSAI restaurant compliance.                                                      |
| **Product Owner Status**        | 🟡 **Candidate Baseline for V1 Pilot**.                                                                                                                        | ⚪ Provisional alternative for post-pilot self-service scaling.                                                                                                             | 🔴 **Rejected for V1** (Severe regulatory and fraud risk).                                                                         |

##### 2.3 Specification of the Manual Onboarding Channel:

For enterprise and pilot venues onboarded manually:

1. **Intake & Provisioning Authority:** Executed exclusively by authenticated platform operators holding role
   `ROLE_PLATFORM_OPERATOR` with mandatory hardware MFA (Q-043).
2. **Minimum Required Enterprise Metadata:**
   - Legal Business Entity Name (e.g., `"Sagar Ratna Restaurants Pvt Ltd"`).
   - Commercial / Brand Trading Name (e.g., `"Sagar Ratna"`).
   - Country & Jurisdiction (e.g., `"IND"`).
   - Primary Business Contact Phone and Official Administrative Email.
   - Nominated Initial Tenant Owner Full Name and Email Address.
   - Business Tax / Statutory Identifier (e.g., GSTIN, PAN, FSSAI License Number — subject to SP-02 CA validation).
3. **Lifecycle Convergence:** Manual provisioning creates the tenant directly in `Approved` state, bypassing applicant
   review. However, the tenant cannot transition to `Active` until the nominated owner completes email verification and
   accepts the active Terms of Service.

##### 2.4 Specification of the Self-Service Registration Channel:

For public self-service applicants:

1. **Public Intake Portal (`POST /auth/register-tenant`):** Applicant supplies business name, owner name, owner email,
   phone, and password.
2. **Candidate Reviewable Entity:** Submission generates an illustrative registration request record (and provisions an
   unapproved `Draft` / `PendingReview` tenant record in isolated sandbox mode).
3. **No Premature Commercial Intake:** The unapproved tenant **cannot** emit public QR tokens, cannot accept live guest
   sessions (SP-11), cannot create live bills (SP-03), and cannot dispatch kitchen tickets (SP-12).

---

#### 3. Decision 13.2 — Lifecycle States and Valid Transitions

##### 3.1 The Lifecycle Problem (Blocker B-03 / DEC-008 / DEC-029):

A business tenant is not a static database flag. It progresses from initial registration through legal vetting,
operational setup, daily trading, and eventual suspension or closure. To avoid operational deadlocks, the system
requires clear, non-overlapping lifecycle states with deterministic entry preconditions and transition authorities.
(Note: Blocker B-08 canonically governs service context and session schema, whereas tenant onboarding and activation
lifecycle is governed by Blocker B-03).

##### 3.2 Candidate Tenant Lifecycle State Machine:

The following states represent **illustrative candidate concepts for evaluation**, not approved enum values:

```mermaid
stateDiagram-v2
    [*] --> Draft : Self-Service Signup / Manual Intake
    Draft --> PendingReview : Submission Completed & Email Verified
    PendingReview --> Approved : Platform Operator Approval
    PendingReview --> Rejected : Platform Operator Rejection
    Approved --> Active : Terms Accepted & Initial Outlet Provisioned
    Active --> Suspended : Security Incident / Regulatory Review / Non-Payment
    Suspended --> Active : Authorized Reactivation / Remediation
    Active --> Closed : Voluntary Decommissioning / Formal Termination
    Suspended --> Closed : Permanent De-registration
    Rejected --> [*]
    Closed --> [*]
```

##### 3.3 State Definitions and Transition Rules:

| Illustrative State  | Business Meaning                                                               | Entering Actor                                          | Transition Authority                                             | Prerequisites & Required Evidence                                                                      | Operational Capabilities & Restrictions                                                                                                                                                                                                                                                                                                                 | Reversibility                                                       |
| ------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| **`Draft`**         | Tenant record provisioned; onboarding data incomplete.                         | System (on signup) or Platform Operator.                | System or Applicant.                                             | Initial registration form submitted; basic entity record created.                                      | Admin login permitted in sandbox mode; menu editing permitted. **Zero public QR ordering.**                                                                                                                                                                                                                                                             | Reversible (can be deleted or abandoned).                           |
| **`PendingReview`** | Applicant submitted full details; awaiting operator review.                    | Tenant Owner.                                           | Tenant Owner.                                                    | Email verified (Choice 13.5); mandatory business details supplied; terms accepted (Choice 13.4).       | Admin portal in read-only submission mode. Zero live order intake.                                                                                                                                                                                                                                                                                      | Reversible (can return to `Draft` if revisions requested).          |
| **`Approved`**      | Vetted and approved by ASSO platform governance.                               | Platform Operator.                                      | Platform Operator (`ROLE_PLATFORM_OPERATOR`).                    | Operator review of business credentials, tax/FSSAI metadata, and fraud risk score.                     | Admin portal fully unlocked. Outlets can be configured. Live ordering blocked until outlet readiness verified.                                                                                                                                                                                                                                          | Irreversible (moves forward to `Active` or `Closed`).               |
| **`Rejected`**      | Application declined due to fraud, policy violation, or ineligibility.         | Platform Operator.                                      | Platform Operator (`ROLE_PLATFORM_OPERATOR`).                    | Documented rejection reason code (e.g. `FRAUD_SUSPECTED`, `INVALID_DOCUMENTATION`).                    | Access blocked permanently. Records retained for regulatory audit cooldown (Choice 13.8).                                                                                                                                                                                                                                                               | Terminal (applicant must submit brand-new registration).            |
| **`Active`**        | Fully operational enterprise authorized for live dining commerce.              | System or Platform Operator.                            | System (on prerequisite satisfaction) or Operator.               | Tenant `Approved`; terms accepted; at least one outlet fully ready (Choice 13.6).                      | Full administrative and commercial capabilities. Outlets can accept live customer QR orders under SP-12 controls.                                                                                                                                                                                                                                       | Reversible (can transition to `Suspended` or `Closed`).             |
| **`Suspended`**     | Operational capabilities temporarily frozen due to investigation or emergency. | Platform Operator or Security Automation.               | Platform Operator (`ROLE_PLATFORM_OPERATOR`) or Security System. | Documented suspension reason (`SECURITY_INCIDENT`, `BILLING_DELINQUENCY`, `REGULATORY_INQUIRY`).       | All live QR order intake **instantly blocked**. Admin portal restricted to remediation view. In-flight orders handled under Choice 13.7.                                                                                                                                                                                                                | Reversible (can be restored to `Active` upon verified remediation). |
| **`Closed`**        | Business permanently terminated and decommissioned.                            | Tenant Owner (Voluntary) or Platform Operator (Forced). | Platform Operator (`ROLE_PLATFORM_OPERATOR`).                    | Zero open bills; zero unsettled payments; written termination record; statutory archival lock applied. | All login and ordering permanently revoked. Operational access restricted and historical records transferred to candidate read-only archival; exact statutory retention periods, legal holds, and distinct deletion or anonymization procedures for financial vs guest data remain **OPEN — PENDING CA/LEGAL REVIEW** (DEC-072, DEC-073, Blocker B-06). | **Terminal and Irreversible.**                                      |

##### 3.4 Candidate Outlet Lifecycle States (Decoupled from Tenant State):

Individual outlets maintain their own operational status decoupled from the parent tenant:

- **`Configuring` / `Draft`:** Outlet being set up; address, timezone, and kitchen stations being configured.
- **`Ready`:** Outlet passed configuration validation; ready for live service.
- **`Active` (Live):** Public QR ordering enabled and operational.
- **`Paused` (SP-12):** Temporary meal-rush pause toggled by floor staff under SP-12 Choice 12.1.
- **`Suspended`:** Specific outlet suspended by management while other outlets remain active.
- **`Decommissioned`:** Physical outlet permanently closed.

---

#### 4. Decision 13.3 — Initial Owner Identity and Authorization

##### 4.1 The First Administrator Problem:

Every tenant requires at least one authenticated human identity possessing ultimate administrative authority.
Establishing this initial owner must prevent account takeovers, unauthorized self-elevation, and orphaned tenants.

##### 4.2 Evaluated Approaches for Establishing Initial Owner:

```mermaid
flowchart TD
    subgraph AppA["Approach 13.3A: Verified Registration Identity (Recommended Baseline)"]
        A1["Applicant inputs Name, Email, Password on Signup"]
        A2["User record created in unverified state"]
        A3["Cryptographic Email Token dispatched"]
        A4["User clicks link -> Email Verified -> Owner Role Activated"]
    end

    subgraph AppB["Approach 13.3B: Cryptographic Invitation Token"]
        B1["Operator / System provisions Tenant with Nominated Email"]
        B2["Dispatches time-limited Owner Invitation Token (72h TTL)"]
        B3["Nominated Owner clicks link, sets password, accepts Terms"]
        B4["Identity bound to Tenant as Owner"]
    end
```

| Evaluation Dimension                  | Approach 13.3A: Verified Registration Identity                                                                       | Approach 13.3B: Cryptographic Invitation Token                                                          |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| **Primary Use Case**                  | Public Self-Service Signup Channel.                                                                                  | Enterprise Manual Onboarding Channel.                                                                   |
| **Security Mechanism**                | Password hashed at signup; account locked until email verification token is validated.                               | No password pre-set; secure high-entropy token (Ed25519 signed or 256-bit CSPRNG) dispatched via email. |
| **Token Expiry & Resend**             | Verification link expires in 24 hours. Rate-limited resend available on login page.                                  | Invitation expires in 72 hours. Operator can revoke, regenerate, or re-dispatch invitation.             |
| **Conflict & Claim Resolution**       | If email already exists in system, signup halts with: `"Account already exists; please log in"`.                     | Operator verifies domain ownership before dispatching enterprise invitation.                            |
| **Single-Tenant Membership (SP-01A)** | Strictly enforced. If the email is already associated with Tenant A, it **cannot** be assigned as owner of Tenant B. | Strictly enforced. Disallowed from binding to an existing staff account of another tenant.              |
| **Recommended Scope**                 | 🟡 **Candidate Baseline for Self-Service**.                                                                          | 🟡 **Candidate Baseline for Manual Onboarding**.                                                        |

##### 4.3 Permissions and Authority of `ROLE_TENANT_OWNER`:

1. **Immediate Scope:** Upon successful identity verification, the owner receives `ROLE_TENANT_OWNER` scoped exclusively
   to their `tenant_id`.
2. **Administrative Powers:** Full control over tenant-level resources: inviting/terminating staff members, modifying
   outlet details, publishing menu catalogs, viewing financial reports, and managing subscription billing.
3. **Strict Non-Self-Approval Invariant:** A tenant owner **cannot** approve their own pending self-service tenant for
   live ordering. Platform operator review remains independent and authoritative.
4. **Ownership Transfer & Recovery:**
   - _In-Tenant Transfer:_ Existing authenticated owner can transfer primary ownership to another verified staff member
     holding role `MANAGER` within the same tenant.
   - _Operator-Assisted Recovery:_ In cases of owner abandonment, death, or corporate dispute, platform operators can
     execute ownership recovery only upon receipt of verified legal documentation, logging an immutable
     `TENANT_OWNERSHIP_RECOVERED` audit event with dual-operator approval.

---

#### 5. Decision 13.4 — Terms Acceptance and Evidence Requirements

##### 5.1 The Commercial Agreement Problem:

Before a commercial business can process customer transactions, publish menus, or collect payments, a legally binding
merchant agreement must be established. Failure to record robust, non-repudiable evidence of terms acceptance exposes
the platform to catastrophic legal liabilities in contract disputes, chargebacks, and regulatory audits.

##### 5.2 Terms Acceptance Checkpoints:

```mermaid
flowchart LR
    CP1["Checkpoint 1: Registration<br/>(General ToS & Privacy Policy)"] --> CP2["Checkpoint 2: Submission<br/>(Merchant Terms & Fee Agreement)"]
    CP2 --> CP3["Checkpoint 3: Live Activation<br/>(Payment Processing & Settlement Agreement)"]
```

1. **Checkpoint 1 (Public Registration):** Applicant checks mandatory box: _"I agree to the ASSO Platform Terms of
   Service and Privacy Policy"_. Necessary to create user credentials and process signup data.
2. **Checkpoint 2 (Review Submission):** Applicant reviews commercial terms: commission rates, fee schedules, chargeback
   liabilities, and data processing covenants prior to submitting for operator review.
3. **Checkpoint 3 (Prior to Live Activation):** Merchant accepts final payment processing and settlement covenants
   immediately before an outlet is authorized to process real-money payments.

##### 5.3 Proposed Conceptual Evidence Attributes for Terms Acceptance:

To support legal non-repudiation and enforceability without prematurely finalizing a physical database schema, terms
acceptance requires capturing reliable audit evidence. The specific conceptual attributes under evaluation include:

- _Logical Identifiers:_ Unique record reference, associated tenant identifier, and authenticated user UUID of the
  accepting owner/manager.
- _Document & Version Reference:_ Specific terms document classification (e.g. `GENERAL_TOS`,
  `MERCHANT_SERVICES_AGREEMENT`, `PAYMENT_SETTLEMENT_ADDENDUM`) and explicit semantic version string (e.g.
  `"v1.2-202610"`).
- _Server Timestamp:_ Authoritative UTC timestamp generated by the server clock at the moment of acceptance (never
  client-supplied).
- _Proposed Forensic Evidence Options (Pending Security & Privacy Review):_
  - Document content hash (e.g. SHA-256 digest of the exact presented text).
  - Originating network IP address.
  - Client browser user-agent string.

_Conceptual Model & Privacy Boundary:_ These evidence attributes are proposed options under evaluation, not an approved
physical schema or a mandatory separate table (`terms_acceptances`). Collecting every potential metadata field is not
automatically necessary or approved; forensic collection must be balanced against privacy-by-design and
data-minimization obligations under the Indian DPDP Act 2023 (DEC-072, Blocker B-06), subject to review by security and
qualified legal/privacy counsel.

##### 5.4 Terms Renewal Protocol:

When commercial or statutory terms are updated:

- Non-material changes require on-screen banner notice.
- Material commercial changes (e.g. commission adjustments, statutory DPDP updates) require explicit re-acceptance upon
  next tenant owner login. If unaccepted within a 30-day grace period, tenant operations automatically transition to
  read-only mode until accepted.

_Legal Governance Disclaimer:_ Capturing acceptance evidence is a technical capability; it does **not** constitute proof
that the underlying contractual terms are legally sufficient or enforceable. Production terms text, arbitration clauses,
electronic signature compliance under the Indian Information Technology Act 2000, and DPDP fiduciary covenants remain
strictly gated on qualified Indian legal counsel review (**Blocker B-06 / Q-014**).

---

#### 6. Decision 13.5 — Email and Identity Verification Dependency (Blocker B-03)

##### 6.1 The Communication & Identity Dilemma:

Blocker B-03 explicitly identifies email delivery as an onboarding and activation dependency. A platform cannot reliably
operate if it assumes email delivery is 100% instantaneous and infallible. Corporate spam filters, blacklisted mail
servers, typos in signup forms, and transient SMTP outages frequently disrupt email verification.

##### 6.2 Evaluated Verification Checkpoints:

| Dimension                   | Option 13.5A: Verification Required Before Approval (Recommended)                                                                            | Option 13.5B: Parallel Verification (Approval Allowed Before Verify)                                                       | Option 13.5C: Instant Verification via SMS/OTP                                             |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| **Mechanism**               | Registration is parked in `Draft`; platform operators will **not** review an application until the owner clicks the email verification link. | Operator reviews and approves business in parallel; however, tenant cannot transition to `Active` until email is verified. | Replaces or augments email verification with mandatory mobile SMS OTP.                     |
| **Spam / Queue Protection** | **High:** Operators never waste time reviewing spam registrations or applications with invalid email addresses.                              | **Low:** Operator queue can be flooded with bogus registrations submitted with fake emails.                                | **High:** Validates phone immediately, but incurs SMS gateway costs and carrier drop-offs. |
| **Applicant Experience**    | Clean: Applicant verifies email immediately, then awaits approval.                                                                           | Fast review: Operator can approve early while applicant resolves email issues.                                             | Friction: SMS delivery in India requires DLT template registration and carrier compliance. |
| **Status for V1 Pilot**     | 🟡 **Candidate Baseline Default**.                                                                                                           | ⚪ Provisional alternative if operator speed is prioritized.                                                               | 🔴 **Deferred for V1** (Avoids SMS carrier dependencies in Phase 0/1).                     |

##### 6.3 Handling Email Verification Edge Cases:

1. **Token Lifecycle:** Verification tokens are cryptographically random (256-bit CSPRNG) with a strict **24-hour
   expiration window**.
2. **Repeated Requests & Rate Limiting:** An applicant can request a resend of the verification email at most 3 times
   per hour. Resend invalidates any previously issued token.
3. **Duplicate Clicks (Idempotency):** Clicking an already-used verification link returns a user-friendly page: _"Your
   email has already been verified. Please log in to continue."_ (HTTP 200 OK, not an error).
4. **Expired Links:** Clicking an expired token displays an explicit error with a single-click button: _"This
   verification link has expired. Tap here to receive a fresh verification link."_
5. **Delivery Failures & Bounces:** If the email provider reports a hard bounce (`550 No Such User`), the application
   status reflects `EMAIL_BOUNCED` and the signup UI prompts the applicant to correct their email address.
6. **Out-of-Band Operator Verification Recovery:** If an enterprise pilot venue experiences corporate firewall blocks
   preventing verification email receipt, an authorized platform operator holding `ROLE_PLATFORM_OPERATOR` can execute
   an out-of-band identity verification (e.g. video call or domain DNS check) and manually mark the email verified,
   recording an immutable audit event: `OPERATOR_OUT_OF_BAND_EMAIL_VERIFIED`.

---

#### 7. Decision 13.6 — Tenant and Outlet Activation Prerequisites

##### 7.1 The Two-Tiered Activation Model:

A critical architectural error is assuming that when a tenant business is activated, all its physical outlets are
instantly ready to accept customer orders. A restaurant enterprise may operate 10 outlets; five may be fully staffed and
configured, while five are still under construction. The system enforces strict two-tiered activation:

```mermaid
flowchart TD
    subgraph Tier1["Tier 1: Tenant Administrative Activation Gate"]
        T1["Tenant in 'Approved' State"]
        T2["Owner Identity & Email Verified"]
        T3["Terms of Service Accepted"]
        T4["Statutory Entity Details Recorded"]
        T1 & T2 & T3 & T4 --> T_ACT["Tenant Transitions to 'Active'<br/>(Admin Portal Fully Unlocked)"]
    end

    subgraph Tier2["Tier 2: Individual Outlet Live Ordering Activation Gate"]
        O1["Parent Tenant is 'Active'"]
        O2["Physical Address & 04:00 Cutoff Configured (SP-04)"]
        O3["Master Catalog Published with Kitchen Routing (SP-01B, SP-12)"]
        O4["Service Contexts Provisioned (SP-03, SP-11)"]
        O5["At Least One Staff User Assigned (SP-01A)"]
        O6["Operational Pause Switch Unpaused (SP-12)"]
        O1 & O2 & O3 & O4 & O5 & O6 --> O_LIVE["Outlet Transitions to 'Active'<br/>(Live Customer QR Ordering Enabled)"]
    end

    T_ACT --> Tier2
```

##### 7.2 Tier 1: Tenant Administrative Activation Prerequisites:

To transition from `Approved` to `Active` (unlocking full management portal access):

1. **Approval Confirmed:** Platform operator approval recorded with valid audit log.
2. **Owner Verified:** Nominated tenant owner completed cryptographic email verification.
3. **Terms Recorded:** Active Terms of Service and Merchant Services Agreement accepted.
4. **Entity Metadata Provided:** Legal entity name, jurisdiction, and tax metadata recorded (pending SP-02 CA sign-off).

##### 7.3 Tier 2: Individual Outlet Live Ordering Readiness Prerequisites:

Even if a tenant is `Active`, an individual outlet **cannot accept live QR orders** until it satisfies all six readiness
preconditions:

1. **Active Parent Tenant:** `tenants.status` must be `Active`. If the parent tenant is `Draft`, `PendingReview`,
   `Suspended`, or `Closed`, all child outlets are immediately blocked.
2. **Operational Timezone & Cutoff (SP-04):** Authoritative IANA timezone (e.g. `Asia/Kolkata`) and business-day cutoff
   (candidate 04:00) configured.
3. **Published Catalog & Station Routing (SP-01B, SP-12 Choice 12.5):** Master menu catalog published with active prices
   and items mapped to valid preparation stations (`Kitchen`, `Bar`, `Grill`).
4. **Service Contexts Provisioned (SP-03, SP-11):** Physical dining tables and takeaway counters provisioned with active
   service contexts and signed QR tokens.
5. **Staffing Assignment (SP-01A):** At least one active staff member assigned to the outlet holding role `MANAGER` or
   `CASHIER`.
6. **Operational Controls Active (SP-12 Choice 12.1):** Outlet pause switch must be in `unpaused` state. If the manager
   toggles the pause switch, order intake ceases immediately without modifying the outlet's underlying readiness status.

---

#### 8. Decision 13.7 — Suspension, Reactivation and Closure

##### 8.1 The Lifecycle Disruption Problem:

Suspending or closing a restaurant business while diners are actively eating, food is on the grill, and bills are
unsettled can trigger extreme chaos if executed carelessly. The platform defines clear rules for operational containment
versus financial integrity.

##### 8.2 Cause Taxonomy for Suspension:

1. **Administrative / Regulatory Suspension:** Initiated by platform operators due to missing statutory licenses (e.g.
   FSSAI expiration), commercial disputes, or non-payment of SaaS subscriptions.
2. **Security Incident / Fraud Suspension:** Initiated immediately by platform security or automated abuse monitors due
   to compromised staff credentials, fraudulent payment injection, or rogue menu modification.
3. **Voluntary Operational Hibernation:** Initiated by tenant owner (e.g. seasonal venue closing for winter).

##### 8.3 Operational Impact Across In-Flight Domain Entities:

| Domain Entity                                          | Status During Active Suspension                                                                                                                                                      | Status During Permanent Closure                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **New Customer QR Submissions**                        | **Instantly Blocked.** API gateway returns `403 Forbidden (TenantSuspended / OutletSuspended)`. Customers cannot build carts or submit orders.                                       | **Permanently Blocked.** API gateway returns `410 Gone (TenantClosed)`.                                                                                                                                                                                                                                                |
| **`AwaitingStaffAcceptance` Orders**                   | Floor staff can reject pending orders. Any pending orders reaching acceptance expiry deadline automatically transition to `Expired` (SP-06).                                         | Automatically transitioned to `Cancelled` or `Expired`. Zero new preparation permitted.                                                                                                                                                                                                                                |
| **`Released` Orders (Kitchen Work)**                   | **Protected.** Food already on the grill continues cooking. Kitchen KDS remains operational for in-flight tickets (SP-12).                                                           | Kitchen tickets flagged `Cancelled`. Kitchen staff notified via cancellation slips (SP-12 Choice 12.7).                                                                                                                                                                                                                |
| **Active Bills & Table Sessions (SP-03)**              | **Protected.** Open bills remain open in PostgreSQL. Cashiers can process final settlement, record card/cash payments, and close table sessions normally.                            | All remaining open bills must be settled or formally written off under SP-10 before closure can commit.                                                                                                                                                                                                                |
| **Staff Portal & Admin Access**                        | Owner and managers can log in, but UI operates in restricted **"Suspended / Remediation Mode"**. Cannot add new outlets or edit menus; can only view past bills and settle balances. | All staff credentials permanently revoked. Login attempts rejected with `401 Unauthorized`.                                                                                                                                                                                                                            |
| **Historical Records, Financial Data & Personal Data** | Immutable during operations. Stored records, tax document registers, and audit logs remain accessible for authorized compliance.                                                     | Operational access revoked. Financial, tax, audit, guest, and personal records transition to candidate restricted read-only archival; retention periods, statutory extensions, legal holds, and distinct deletion or anonymization procedures are **OPEN — PENDING CA/LEGAL REVIEW** (DEC-072, DEC-073, Blocker B-06). |

##### 8.4 Governing Rule on Archival Boundaries and Statutory Retention (DEC-072, DEC-073, Blocker B-06):

Operational business closure and credential revocation must be strictly distinguished from statutory record retention
durations. DEC-072 and DEC-073 do not establish an eight-year (or any other fixed universal) statutory retention rule.
Rather, under DEC-072, DEC-073, and Blocker B-06:

1. **Restricted Archival vs. Indefinite Retention:** Candidate restricted read-only archival is an operational
   containment behavior upon business closure to restrict system access; it is not a commitment to permanent or
   indefinite retention of every record.
2. **Separation of Financial Business Records and Guest Personal Data (DEC-073):** In accordance with DEC-073,
   business-record retention (invoices, statutory tax documents, payments, refunds, and audit trails) is fundamentally
   distinct from guest personal data retention. Guest data must never be conflated with required financial records.
3. **Data Minimization and DPDP Obligations (DEC-072):** Guest and personal data are governed by privacy-by-design,
   defined purpose limitations, and data-minimization principles under the Indian DPDP Act 2023. Personal data may
   require periodic purging or lawful anonymization once operational utility concludes, whereas tax and accounting
   records are governed by statutory commercial record-keeping rules.
4. **Retention Periods and Legal Holds Remain Open:** Applicable statutory retention durations for each record
   classification, as well as procedures for handling statutory extensions or litigation legal holds, remain **OPEN —
   PENDING CA/LEGAL REVIEW**. No universal blanket period (whether six years, eight years, or permanent) is approved or
   established.

##### 8.5 Reactivation Protocol:

1. **Authority:** Executed exclusively by authorized platform operators (`ROLE_PLATFORM_OPERATOR`) with dual-operator
   confirmation for fraud suspensions.
2. **Verification Checkpoint:** System verifies that the suspension cause has been remediated (e.g. outstanding
   subscription paid, security credentials rotated).
3. **State Restoration:** Tenant transitions from `Suspended` to `Active`. Outlets return to their previous readiness
   state; however, all outlet pause switches (SP-12) are initialized in **`paused`** state, requiring floor managers to
   manually unpause to prevent surprise rushes.

---

#### 9. Decision 13.8 — Auditability, Concurrency and Recovery

##### 9.1 The Audit Trail Mandate (Conceptual Requirement):

Every tenant lifecycle mutation is an auditable governance and legal event. The system must record an append-only
lifecycle audit trail. This is a proposed auditability requirement, not an approved physical schema or a commitment to a
mandatory separate database table (`tenant_lifecycle_events`).

The following attributes represent the illustrative logical concept for lifecycle auditability:

- _Audit Identifiers:_ Unique event identifier and associated tenant reference.
- _Lifecycle Event Classification:_ Logical transition type (e.g. `REGISTERED`, `APPROVED`, `ACTIVATED`, `SUSPENDED`,
  `REACTIVATED`, `CLOSED`).
- _Actor Identity & Role:_ Unique actor UUID and authoritative role identifier (e.g. `APPLICANT`, `ROLE_TENANT_OWNER`,
  `ROLE_PLATFORM_OPERATOR`, `SYSTEM`).
- _State Differential:_ Previous lifecycle state and new lifecycle state.
- _Governance Evidence:_ Structured reason code (e.g. `OPERATOR_APPROVAL`, `SECURITY_INCIDENT_SUSPECTED`) and contextual
  justification text.
- _Server Timestamp:_ Immutable UTC timestamp captured from server time at transition.
- _Proposed Metadata Options (Under Review):_ Proposed evidence fields such as state snapshot or network IP address,
  evaluated under data-minimization principles and subject to security and legal/privacy review (DEC-072).

Physical representation, whether stored as an independent relational table, partitioned log, or unified audit stream, is
deferred to Phase 1 physical schema design.

##### 9.2 Concurrency, Row-Locking & Idempotent Execution:

1. **Concurrent Approval / Activation Races:** If two platform operators simultaneously review and tap "Approve Tenant":
   - The Fastify backend acquires a row-level lock: `SELECT id, status FROM tenants WHERE id = :id FOR UPDATE;`
   - The first transaction reads `status = 'PendingReview'`, commits transition to `Approved`, and records the audit
     log.
   - The second transaction reads `status = 'Approved'`, recognizes the tenant is already approved, and returns an
     idempotent `200 OK` with payload: `{"status": "Approved", "already_processed": true}`.
2. **Duplicate Registration Submissions:** If an applicant double-clicks "Submit Registration":
   - Unique constraints on normalized business registration numbers (e.g. `UNIQUE (jurisdiction, business_tax_id)`) and
     normalized owner emails enforce uniqueness.
   - Secondary submission returns `409 Conflict (RegistrationAlreadyExists)` without creating orphan tenant rows.

##### 9.3 Cross-Tenant Isolation Enforcement:

1. **API Token Scoping:** All staff and tenant administrator JWT credentials strictly embed immutable `tenant_id` claims
   (Blueprint §4, Rule 2.5).
2. **Platform Operator Boundary:** Platform operators authenticate with distinct operator credentials
   (`aud = "asso-platform"`). Any operator action modifying a tenant requires explicit `tenant_id` path scoping and
   emits a platform audit event.
3. **Zero Cross-Tenant Leakage:** A tenant administrator attempting to query or mutate an outlet belonging to another
   tenant is rejected immediately at the gateway with `403 Forbidden (CrossTenantAccessDenied)`.

---

#### 10. Decision 13.9 — Product Owner & Architecture Decision Matrix

The following decision matrix formalizes all substantive tenant onboarding and lifecycle choices:

| Decision ID     | Concise Question Requiring Resolution                                                | Plausible Alternatives                                                                                                                                                                                                                                                                                                                                              | Recommended V1 Default                                                          | Key Trade-offs of Recommendation                                                                                                                                                                                                                     | Dependencies & Blockers                                                                                                | Decision Owner                               | Current Governance Status                         |
| --------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------- |
| **Choice 13.1** | Which approval model governs public self-service registration in V1?                 | **Option 13.1A:** Review and approval before operational activation.<br>**Option 13.1B:** Instant sandbox with review on "Go Live".<br>**Option 13.1C:** Fully automated instant live activation.                                                                                                                                                                   | **Option 13.1A (Review & Approval Before Activation)**                          | Slower onboarding velocity for self-service users, but provides complete protection against fraud, spam menus, and regulatory violations.                                                                                                            | DEC-008 (Dual Onboarding Channels), DEC-029 (Provisional Approval Gate), Blocker B-03 (Self-Service Onboarding), Q-040 | Product Owner                                | ⚪ **PROPOSED — NOT APPROVED**                    |
| **Choice 13.2** | What formal lifecycle states govern the business tenant entity?                      | **Model 1:** Minimalist binary (`Active` / `Inactive`).<br>**Model 2:** Multi-stage governance (`Draft`, `PendingReview`, `Approved`, `Active`, `Suspended`, `Rejected`, `Closed`).                                                                                                                                                                                 | **Model 2 (Multi-Stage Governance)**                                            | Slightly higher state-machine complexity, but decouples applicant intake from legal approval and commercial activation.                                                                                                                              | DEC-008, DEC-029, Blocker B-03 (Tenant Lifecycle & Activation Gate)                                                    | Architecture & Product Owner                 | ⚪ **PROPOSED — NOT APPROVED**                    |
| **Choice 13.3** | How is the initial tenant owner identity established and authorized?                 | **Approach 13.3A:** Registration identity with email token verification.<br>**Approach 13.3B:** Cryptographic invitation token (operator-dispatched).<br>**Approach 13.3C:** Hybrid (13.3A for self-service, 13.3B for manual).                                                                                                                                     | **Approach 13.3C (Hybrid Model)**                                               | Requires two onboarding intake adapters, but perfectly matches the distinct needs of self-service and enterprise white-glove venues.                                                                                                                 | Blocker B-02 (Staff Scope), SP-01A, Q-042                                                                              | Architecture & Security                      | ⚪ **PROPOSED — NOT APPROVED**                    |
| **Choice 13.4** | At which checkpoints must merchant terms acceptance evidence be recorded?            | **Option 13.4A:** Single clickwrap at initial registration.<br>**Option 13.4B:** Multi-checkpoint (Registration ToS $\to$ Merchant Agreement at Approval $\to$ Settlement Addendum before Live Activation).                                                                                                                                                         | **Option 13.4B (Multi-Checkpoint)**                                             | Requires multiple terms presentation screens, but establishes bulletproof contractual evidence for payments and chargeback liabilities.                                                                                                              | Blocker B-03, Blocker B-06 (DPDP & Legal), DEC-072, Q-013, Q-014                                                       | Legal Counsel & Product Owner                | 🔴 **BLOCKED (Blocker B-06)**                     |
| **Choice 13.5** | How is the email verification dependency handled during onboarding?                  | **Option 13.5A:** Mandatory email verification before operator review.<br>**Option 13.5B:** Parallel review; email verification required before live activation.<br>**Option 13.5C:** Operator out-of-band manual override allowed.                                                                                                                                 | **Option 13.5A + Out-of-Band Operator Override**                                | Prevents spam in the operator review queue, while providing an enterprise escape hatch for corporate firewall delivery failures.                                                                                                                     | Blocker B-03 (Signup Verification & Email), Q-040                                                                      | Architecture & Operations                    | ⚪ **PROPOSED — NOT APPROVED**                    |
| **Choice 13.6** | What prerequisites govern individual outlet live ordering readiness?                 | **Option 13.6A:** Outlets inherit parent tenant activation automatically.<br>**Option 13.6B:** Strict 6-point outlet readiness gate (Address, Timezone, Catalog, Contexts, Staff, Operational Controls).                                                                                                                                                            | **Option 13.6B (Strict 6-Point Gate)**                                          | Prevents newly created outlets from accidentally accepting orders before physical tables, menus, or kitchen staff are ready.                                                                                                                         | SP-01B, SP-03, SP-04, SP-12, Blocker B-10                                                                              | Product Owner & Architecture                 | ⚪ **PROPOSED — NOT APPROVED**                    |
| **Choice 13.7** | What operational containment applies when a tenant is suspended?                     | **Option 13.7A:** Total instant hard-freeze (kills all active tables and orders).<br>**Option 13.7B:** Graceful operational containment (blocks new orders; protects in-flight cooking and bill settlement).                                                                                                                                                        | **Option 13.7B (Graceful Operational Containment)**                             | Requires nuanced state routing, but prevents physical dining room chaos, food waste, and customer payment disputes during business disputes.                                                                                                         | SP-03, SP-07, SP-10, SP-12                                                                                             | Product Owner & Architecture                 | ⚪ **PROPOSED — NOT APPROVED**                    |
| **Choice 13.8** | What retention and archival protocol governs business closure and statutory records? | **Option 13.8A:** Immediate purge upon closure request.<br>**Option 13.8B:** Restricted read-only archival upon closure, with retention periods, statutory extensions, legal holds, and distinct deletion/anonymization schedules for financial vs guest personal data remaining open pending CA and legal/privacy counsel review (DEC-072, DEC-073, Blocker B-06). | **Option 13.8B (Restricted Archival; Retention Durations Open Pending Review)** | Distinguishes operational access revocation from statutory record retention; prevents unlawful premature destruction of financial records while honoring DPDP data minimization for personal data without asserting an unconfirmed blanket duration. | Blocker B-06, DEC-072, DEC-073                                                                                         | Chartered Accountant & Legal/Privacy Counsel | 🔴 **BLOCKED (Blocker B-06 / DEC-072 / DEC-073)** |

---

#### 11. Testable Acceptance Scenarios

The following 20 concrete acceptance scenarios define the verification criteria for SP-13. Where a scenario depends on
an unapproved policy option or external legal counsel sign-off, the result is explicitly marked as conditional:

1. **Scenario 1: Manually Provisioned Enterprise Tenant Onboarding:**
   - _Precondition:_ Platform operator possesses authenticated session with `ROLE_PLATFORM_OPERATOR` and verified
     hardware MFA.
   - _Action:_ Operator executes `POST /platform/tenants` with valid enterprise business details, nominated owner email,
     and tax metadata.
   - _Result:_ Tenant is created directly in `Approved` status. A cryptographic owner invitation token (72-hour TTL) is
     dispatched to the nominated owner email. Tenant administrative portal remains locked until owner claims invitation.
2. **Scenario 2: Public Self-Service Registration Journey (Conditional on Option 13.1A):**
   - _Precondition:_ Public applicant accesses `https://order.assopos.com/signup`.
   - _Action:_ Applicant submits valid business name, owner name, owner email, phone, and password, checking the general
     ToS checkbox.
   - _Result:_ System creates an illustrative registration request record and provisions an isolated tenant in `Draft`
     status. An email verification token (24-hour TTL) is dispatched. Public QR ordering is strictly disabled.
3. **Scenario 3: Registration Submission Blocked Without Terms Acceptance:**
   - _Precondition:_ Public applicant completes registration form but leaves the mandatory Terms of Service checkbox
     unchecked.
   - _Action:_ Applicant submits `POST /auth/register-tenant`.
   - _Result:_ Request schema validation rejects submission with `400 Bad Request (TermsAcceptanceRequired)`. Zero user
     or tenant records are created in PostgreSQL.
4. **Scenario 4: Tenant Review Submission Blocked with Verification Still Pending:**
   - _Precondition:_ Tenant is in `Draft` status; applicant has not yet clicked their email verification link.
   - _Action:_ Applicant attempts to submit tenant for operator review (`POST /merchant/tenant/submit-review`).
   - _Result:_ Fastify domain gate rejects transition with `409 Conflict (EmailVerificationPending)`. Tenant remains in
     `Draft`.
5. **Scenario 5: Duplicate Registration Submissions Rejected Idempotently:**
   - _Precondition:_ An applicant previously registered business `"Chai Point Koramangala"` with GSTIN
     `"29AAAAA0000A1Z5"`.
   - _Action:_ Another applicant (or the same applicant double-clicking) submits an identical GSTIN and jurisdiction.
   - _Result:_ Database unique constraint rejects insertion. API returns
     `409 Conflict (BusinessEntityAlreadyRegistered)`. Zero duplicate tenant rows are created.
6. **Scenario 6: Repeated or Expired Verification-Link Handling:**
   - _Precondition:_ An email verification link was generated 25 hours ago (expired TTL).
   - _Action A:_ Applicant clicks the expired link.
   - _Result A:_ System returns `410 Gone (VerificationTokenExpired)` with a UI prompt allowing single-click token
     regeneration.
   - _Action B:_ Applicant clicks an already-used, validly verified link.
   - _Result B:_ System detects token already consumed and returns `200 OK` with friendly message: _"Email already
     verified. Please log in."_
7. **Scenario 7: Email Delivery Failure and Out-of-Band Operator Recovery:**
   - _Precondition:_ Corporate firewall of an enterprise pilot venue drops outbound verification emails.
   - _Action:_ Venue owner contacts support. Authorized platform operator conducts out-of-band video verification and
     triggers `POST /platform/tenants/:id/override-email-verify`.
   - _Result:_ System updates owner status to `email_verified = true`, logs an immutable audit event
     `OPERATOR_OUT_OF_BAND_EMAIL_VERIFIED` with operator ID and justification, and unlocks the review submission.
8. **Scenario 8: Unauthorized Actor Cannot Approve Tenant:**
   - _Precondition:_ An authenticated user holds role `ROLE_TENANT_OWNER` or `WAITER`.
   - _Action:_ User crafts API request to `POST /platform/tenants/:id/approve`.
   - _Result:_ Fastify RBAC middleware rejects the request with `403 Forbidden (InsufficientPlatformPermissions)`. The
     approval fails and a security audit alert is emitted.
9. **Scenario 9: Concurrent Approval Requests Resolve Idempotently:**
   - _Precondition:_ Tenant resides in `PendingReview`. Two platform operators simultaneously tap "Approve".
   - _Action:_ Fastify backend processes two concurrent approval transactions under PostgreSQL row lock
     (`SELECT ... FOR UPDATE`).
   - _Result:_ Transaction A updates status to `Approved` and writes the audit log. Transaction B reads
     `status = 'Approved'` and returns `200 OK (AlreadyApproved)`. Exactly one state transition event is emitted.
10. **Scenario 10: Tenant Approved Without Operational Activation:**
    - _Precondition:_ Operator approves tenant (`tenants.status = 'Approved'`).
    - _Action:_ Customer attempts to scan a table QR code and fetch menu categories (`GET /guest/menu/categories`).
    - _Result:_ Request is rejected with `403 Forbidden (TenantNotActive)`. Approval unlocks administrative setup only;
      live customer ordering remains disabled.
11. **Scenario 11: Tenant Activation While Outlets Remain Incomplete:**
    - _Precondition:_ Tenant transitions to `Active`. Outlet 1 was created but has zero menu items and no kitchen
      routing configured.
    - _Action:_ Tenant owner attempts to activate Outlet 1 for live service.
    - _Result:_ Outlet activation gate evaluates 6-point readiness criteria, identifies missing catalog/routing, and
      rejects activation with `422 Unprocessable Entity (OutletConfigurationIncomplete)`.
12. **Scenario 12: Incomplete Outlet Blocked from Live Ordering:**
    - _Precondition:_ Outlet 2 resides in `Configuring` status under an `Active` parent tenant.
    - _Action:_ Malicious actor attempts to submit an order directly to Outlet 2 via API (`POST /guest/orders`).
    - _Result:_ API gateway validates outlet status and rejects submission with `403 Forbidden (OutletNotActive)`. Zero
      orders or bills are created.
13. **Scenario 13: Operational Suspension Blocks New Customer QR Submissions:**
    - _Precondition:_ Tenant has 4 active dine-in tables dining. Platform operator suspends tenant due to billing
      dispute (`tenants.status = 'Suspended'`).
    - _Action:_ A newly arrived customer scans a table QR code and attempts to submit an order.
    - _Result:_ Order creation is blocked immediately with `403 Forbidden (TenantSuspended)`. Existing seated diners
      continue eating and can settle their bills normally.
14. **Scenario 14: Tenant Reactivation Restores Operational Capabilities Safely:**
    - _Precondition:_ Tenant was suspended. Operator verifies dispute is resolved and executes reactivation.
    - _Action:_ Operator calls `POST /platform/tenants/:id/reactivate`.
    - _Result:_ Tenant transitions to `Active`. Outlets return to `Active` status; however, in accordance with SP-12,
      all outlet pause-ordering switches are set to `paused` by default, requiring floor managers to manually unpause to
      prevent unexpected order rushes.
15. **Scenario 15: Permanent Business Closure Preserves Historical Records in Restricted Archive:**
    - _Precondition:_ Tenant owner requests formal business termination. All open tables and bills have been fully
      settled.
    - _Action:_ Platform operator executes `POST /platform/tenants/:id/close`.
    - _Result:_ Tenant status transitions to `Closed`. All user staff logins are revoked. Outlets are decommissioned.
      Operational access is restricted and historical bills, orders, payments, and tax document registers are
      transferred to restricted read-only archival; retention periods, statutory extensions, legal holds, and distinct
      deletion or anonymization procedures for financial vs guest personal data remain open pending CA and legal/privacy
      counsel review (DEC-072, DEC-073, Blocker B-06).
16. **Scenario 16: Cross-Tenant Access Strictly Denied:**
    - _Precondition:_ Tenant Owner A authenticated with token scoped to `tenant_id = T-01`.
    - _Action:_ Owner A attempts to modify menu items for `tenant_id = T-02`
      (`POST /merchant/menus/items { tenant_id: 'T-02' }`).
    - _Result:_ API gateway authorization layer rejects request with `403 Forbidden (CrossTenantAccessDenied)`. Zero
      cross-tenant data is modified or exposed.
17. **Scenario 17: Comprehensive Audit Trail Captured for Approval and Activation:**
    - _Precondition:_ Tenant undergoes registration, approval, and live activation.
    - _Action:_ Security compliance auditor inspects the tenant lifecycle audit trail.
    - _Result:_ Audit trail contains complete chronological history with actor IDs, transition timestamps, before/after
      states, reason codes, and proposed forensic metadata (where approved under privacy review). No gaps or unrecorded
      state changes exist.
18. **Scenario 18: Retry After Partial Onboarding Failure:**
    - _Precondition:_ During self-service onboarding, database successfully created tenant row, but network timeout
      occurred before welcome notification was emitted.
    - _Action:_ Applicant reloads page and resubmits onboarding form.
    - _Result:_ Backend idempotently recognizes existing pending registration, verifies state, resends pending
      notifications, and allows applicant to resume without data duplication or orphaned rows.
19. **Scenario 19: Enterprise Owner Invitation Expiry and Resend Recovery:**
    - _Precondition:_ An enterprise owner invitation token was issued 80 hours ago (expired past 72-hour TTL).
    - _Action:_ Nominated owner attempts to claim invitation via expired link.
    - _Result:_ API rejects claim with `410 Gone (InvitationExpired)`. Platform operator uses management console to
      dispatch a fresh invitation token with a new 72-hour window.
20. **Scenario 20: Activated Outlet Workflow Honors SP-12 Operational Controls:**
    - _Precondition:_ Tenant and Outlet 1 are both fully `Active`. Floor manager toggles pause switch under SP-12 Choice
      12.1.
    - _Action:_ Customer submits valid dine-in order.
    - _Result:_ In accordance with SP-12, the order is rejected with `409 Conflict (OutletOrderingPaused)`. Active
      tenant and outlet status cannot bypass local operational kitchen controls.

---

#### 12. Governance, Review Sign-Off & Open Dependencies

Implementation of SP-13 remains strictly gated on multi-disciplinary stakeholder sign-offs:

##### 12.1 Summary of Pending Stakeholder Sign-Offs:

| Governance Sphere                  | Reviewer Authority                                     | Item / Blocker                                                                                                                                                                                                        | Current Status                                    | Unlocks Upon Approval                                                                                     |
| ---------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| **Product Owner Decisions**        | Product Owner                                          | Choices 13.1, 13.2, 13.6, 13.7 (Onboarding approval model, lifecycle state names, outlet readiness gates, suspension policy; DEC-008, DEC-029, Blocker B-03)                                                          | ⚪ **Pending Review**                             | Formalization of self-service onboarding portal UX, operator approval queue, and tenant settings.         |
| **Architecture & Security Review** | System Architect / AppSec                              | Choices 13.3, 13.5, 13.8 (Operator MFA controls, cryptographic invitation tokens, conceptual audit log requirements, row locking; Blocker B-02, Blocker B-03)                                                         | ⚪ **Pending Review**                             | OpenAPI platform specification (`docs/openapi/platform-v1.yaml`) and auth service architecture.           |
| **Legal & Privacy Counsel / CA**   | Legal Counsel / Privacy Counsel / Chartered Accountant | Choices 13.4, 13.8 (Blocker B-06, DEC-072, DEC-073 / Q-013, Q-014, Q-015: Merchant terms text, clickwrap enforceability, DPDP data minimization, and open statutory retention periods for financial vs guest records) | 🔴 **BLOCKED (Blocker B-06 / DEC-072 / DEC-073)** | Production terms of service, merchant agreements, and regulatory data retention / anonymization policies. |
| **Physical Schema Modeling**       | Database Lead                                          | Relational schema design for tenants, outlets, and related audit/consent concepts                                                                                                                                     | 🟡 Gated on SP-01 / SP-13                         | Designing and proposing physical schema after governance approval.                                        |

---

### SP-14: Service Context Policy Matrix, Session Eligibility & Context Generation

- **References:** DEC-004 (Single Authoritative Order Engine for QR and POS), DEC-009 (Release Gate Decoupled from
  Settlement Timing; Automatic Release Prohibited in V1), DEC-010 (Outlet Policy Defaults with Service-Context Type
  Overrides; No Per-Table Overrides), DEC-014 (Single Bill per Counter/Takeaway Order), DEC-017 (V1 Payment Boundary &
  Manual Money Recording), DEC-023 (Guest Session Lifetime & Ephemeral QR Ordering), DEC-024 (QR Domain, Slugs &
  Rotation Strategy), DEC-035 (One Open Table Session per Context), DEC-039 (POS Creation as Immediate Release), DEC-041
  (Session & Order Policy Snapshots; `policy_changed` Rejection Protocol), DEC-044 (Explicit `uses_table_session` Policy
  Attribute; No Label Inference), DEC-045 (Context Generation Invalidation, Deferred Cutoff Increment & Pending-Order
  Pre-Resolution), DEC-046 (Nullable `orders.bill_id` for Unaccepted Dine-In QR Orders; Single Bill per Order for
  Per-Order Contexts), Q-030 (Service Context Policy Matrix & Invalid Combinations), Q-032 (Item-Specific Availability
  on Rejection), Q-033 (V1 Remote Takeaway Scope), Blocker B-08 (Context Semantics, Pending Session Orders, Guest
  Generation, Remote Takeaway, Cancellation/Expiry Policy), Invariant 1 (Expiry vs Accept/Reject/Cancel), Invariant 4
  (Concurrent Table Session Creation), Invariant 5 (Payment Gate), SP-01 (Tenancy Model & Menu Hierarchy), SP-03 (Table
  Session Lifecycle & Order-to-Bill Binding), SP-04 (Order Numbering & Timezone Cutoff), SP-06 (Release Gate Separation
  & Open Mode 4 Pay-at-Pickup Choice 6.1), SP-07 (Payment Holds & Voids), SP-08 (Late Payments), SP-10 (Walkout
  Accounting & Session Closure), SP-11 (Guest Session Decoupling & Anonymity Guardrails), SP-12 (Operational Controls &
  Pause Switch), SP-13 (Tenant & Outlet Readiness Gates).
- **Current Status:** **PROPOSED FOR PRODUCT OWNER & ARCHITECTURE/SECURITY REVIEW — NOT APPROVED** (Service Context
  Semantics & Session Schema Blocker B-08).
  - _Candidate Baseline Defaults (Under Review — NOT Approved):_
    - Canonical Context Taxonomy: Formal classification distinguishing physical dine-in tables, counter ordering,
      on-premises pickup/takeaway, and non-table open seating. Remote takeaway is defined but proposed as deferred for
      initial V1 pilot (**Choice 14.1**).
    - Explicit Session Eligibility: `uses_table_session` is an explicit, validated boolean attribute per service
      context, never inferred from human-readable labels or display names (DEC-044, **Choice 14.2**).
    - Two-Tier Policy Inheritance: Outlet default policy with service-context type overrides; per-table policy overrides
      are strictly excluded from V1 (DEC-010, **Choice 14.3**).
    - Independent Release & Settlement Matrix: Staff acceptance vs. payment recorded release gates are strictly
      decoupled from session-end vs. per-order settlement timing. Combo 1 (Dine-In: StaffAcceptance + AtSessionEnd) and
      Combo 2 (Counter: PaymentRecorded + BeforeRelease) form confirmed V1 baselines. Combo 3 (Pay-at-Pickup:
      StaffAcceptance + BeforeHandover) is a conditional candidate combination only if Mode 4 is approved under open
      SP-06 Choice 6.1; if Mode 4 is deferred, it is excluded from V1. Contradictory combinations (e.g. table session
      with pay-before-release, per-order with session-end settlement, or automatic release) are rejected during
      configuration (**Choice 14.3**).
    - Immutable Policy Snapshots: Orders snapshot their release gate and deadline at creation; table sessions snapshot
      settlement timing at first open. Configuration updates apply only to future sessions/orders; incompatible pending
      submissions receive `policy_changed` (DEC-041, **Choice 14.4**).
    - Monotonic Context Generation: Context turnover (manual reset, table session closure, candidate business-day cutoff
      pending SP-04) increments a monotonic integer generation counter. The generation serves as an authoritative
      version marker for server-side stale-context validation; protected requests presenting obsolete generations are
      rejected upon submission, while trackable released orders remain visible (DEC-045, **Choice 14.5**).
    - Pending-Order Turnover Protocol: Context turnover requires prior resolution (accept, reject, or cancel with audit
      reason) of all pending orders. Stranding orders or attaching them to unrelated bills is strictly prohibited
      (**Choice 14.6**).
    - Clean Decoupling of Sessions: Physical QR identifier, service context, guest session, table session, and
      persistent order are strictly separate domain concepts (**Choice 14.7**).
    - Local vs. Global Operational Containment: Individual context deactivation, table session closure, outlet pause
      switches (SP-12), and tenant suspensions (SP-13) operate at distinct architectural tiers without mutual state
      corruption (**Choice 14.8**).
- **Established Canonical Foundations Preserved (Non-Reopenable):**
  1. _Unified Authoritative Order Engine (DEC-004, Blueprint §4):_ A single Fastify backend engine governs all order
     mutations for both QR and POS channels. The client never mutates state directly.
  2. _First-Acceptance Table Session Opening (SP-03A, DEC-046):_ Scanning a QR code or submitting an order does NOT open
     a table session. A dine-in table session opens atomically upon the first staff-accepted QR dine-in order or the
     first staff-created POS dine-in order.
  3. _Nullable Bill FK for Unaccepted Orders (SP-03B, DEC-046):_ An unaccepted first dine-in QR order has
     `orders.bill_id = NULL`. It binds to an open bill and session only upon staff acceptance.
  4. _One Bill per Dine-In Session / One Bill per Counter Order (DEC-014, SP-03, SP-10):_ A dine-in session has exactly
     one accumulating bill. Counter and takeaway orders use exactly one bill per order. Bill splitting by guest or item
     is excluded from V1.
  5. _Canonical Persisted Order States Intact (SP-04, SP-06, SP-11):_ Persisted order states are restricted to
     `AwaitingStaffAcceptance`, `AwaitingPayment`, `Released`, `Completed`, `Rejected`, `Expired`, and `Cancelled`.
  6. _Zero-Review Automatic Release Prohibited (DEC-009):_ Automatic or timer-based release of unaccepted orders without
     human review is strictly prohibited in V1.
  7. _Decoupled Lifecycle Boundaries (SP-03, SP-04, SP-11, SP-12):_ Guest session expiration, table session closure,
     bill settlement, order expiration, and context generation invalidation are independent domain lifecycles.
  8. _Multi-Tenant Cryptographic & Transactional Isolation (Blueprint §4, Rule 2.5):_ Strict tenant and outlet isolation
     is enforced at all layers. Cross-tenant context associations are impossible.
- **Why It Matters:** The service context is the physical and logical anchor for customer ordering. In traditional POS
  systems, confusing a dining table with a takeaway counter leads to table hogging, phantom open bills, lost payments,
  and kitchen chaos. In ASSO QR Order, service contexts govern whether an order joins an existing running tab or
  requires immediate settlement, whether food is prepared before or after payment, and how stale QR scans are
  invalidated when guests leave. Without an unambiguous policy matrix and context generation lifecycle, restaurants face
  payment write-offs, order hijacking across table turnovers, and severe reconciliation failures.
- **Dependencies:** Product Owner review of context taxonomy, session eligibility, remote takeaway scope, and turnover
  policy (DEC-009, DEC-010, DEC-044, Q-030, Q-033, Blocker B-08); Architecture and security review of generation
  validation, snapshot boundaries, and concurrency locks (DEC-041, DEC-045, Invariants 1, 4, 5); Floor operations review
  of physical QR table turnover workflows.

---

#### 1. Conceptual Distinctions & Domain Boundaries

To prevent architectural conflation between physical furniture, network tokens, and financial liabilities, the platform
formally distinguishes five distinct domain tiers:

```mermaid
flowchart TD
    subgraph Tier1["1. Physical & Environmental Tier"]
        P1["Physical Venue Space<br/>(Dining Room, Patio, Bar, Counter)"]
        P2["Physical Placard / Sticker<br/>(Printed QR Code on Table 4)"]
    end

    subgraph Tier2["2. Logical Routing Tier (SP-14)"]
        C1["Service Context Entity<br/>(Slug: 't-04', Type: PhysicalTable, Gen: 7)"]
        C2["Effective Context Policy<br/>(uses_table_session: true, Gate: StaffAccept)"]
    end

    subgraph Tier3["3. Ephemeral Guest Identity Tier (SP-11)"]
        G1["Guest Session<br/>(Anonymous JWT, Bound to Context Slug & Gen 7)"]
    end

    subgraph Tier4["4. Commercial & Kitchen Pipeline (SP-04, SP-06, SP-12)"]
        O1["Order Intake & Submission<br/>(orders.bill_id = NULL while pending)"]
        O2["Released Order & Kitchen Tickets<br/>(Station routing: Kitchen, Bar)"]
    end

    subgraph Tier5["5. Financial Settlement Tier (SP-03, SP-10)"]
        S1["Table Session Entity<br/>(Status: Open, Accumulates Orders)"]
        B1["Unified Session Bill<br/>(T = Total, N = Net Valid Payments)"]
    end

    P2 -.->|Scanned by Diner| C1
    C1 -->|Configures Policy| C2
    C1 -->|Issues Signed Token| G1
    G1 -->|Submits Cart| O1
    O1 -->|Staff Acceptance| S1
    S1 -->|Binds Atomically| B1
    O1 -->|Binds Atomically| B1
    O1 -->|Releases to| O2
```

##### 1.1 Formal Domain Definitions (Conceptual Logical Entities):

1. **Service Context (`service_contexts`):** The logical anchor representing a distinct ordering location or service
   channel within an outlet (e.g. Table 4, Counter A, Bar Stool 12). Holds the current generation counter, activation
   state, and explicit session eligibility.
2. **Context Type Taxonomy:** The classification of service contexts governing physical location semantics, fulfillment
   mode, and default commercial policies.
3. **Table Session (`table_sessions`):** The operational and financial container grouping multiple dining orders into a
   single accumulating bill under an open dining party. Exists only for contexts where `uses_table_session = true`.
4. **Context Generation (`generation`):** A strictly monotonic integer counter stored on the service context that serves
   as an authoritative server-side version marker for determining whether guest ordering permissions are stale.
   Incremented upon table turnover, session closure, or authorized reset; subsequent protected requests presenting an
   obsolete generation are rejected upon server validation without altering physical QR codes.
5. **Effective Policy Snapshot:** The frozen set of commercial rules (release gate, deadline, settlement timing) bound
   immutably to an order upon submission and to a table session upon opening.

---

#### 2. Decision 14.1 — Canonical Service-Context Taxonomy & Scope

##### 2.1 The Context Classification Problem:

Different dining models require fundamentally different operational and financial flows. A seated diner at a banquet
table expects to order multiple rounds of drinks and food and settle at the end of the meal. A diner ordering a coffee
at an express counter expects to pay immediately before the barista starts grinding coffee beans. Attempting to force
every order into an identical workflow creates either operational deadlock or financial loss.

##### 2.2 Canonical V1 Context Taxonomy:

The platform establishes five conceptual context types for V1 evaluation:

| Context Type                                       | Physical Location Relationship                                                                      | Fulfillment Mode                                                 | Applicable Bill Association                                    | Uses Table Session?                           | Candidate V1 Status                                  |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------- | ---------------------------------------------------- |
| **1. Physical Table (`PhysicalTable`)**            | Fixed physical dining table or booth with assigned seating capacity.                                | Staff table-service / runner delivery to specific table.         | Single accumulating bill per table session.                    | **`true`** (Mandatory)                        | ✅ **Core Baseline for V1**                          |
| **2. Express Counter (`ExpressCounter`)**          | Physical ordering station or takeaway counter at venue entrance/cashier desk.                       | Customer pickup at counter upon display/callout.                 | Single bill per order.                                         | **`false`** (Mandatory)                       | ✅ **Core Baseline for V1**                          |
| **3. On-Premises Takeaway (`OnPremisesTakeaway`)** | QR placard located in venue waiting/pickup area for customers ordering food to take home.           | Packaged for off-premises consumption; counter pickup.           | Single bill per order.                                         | **`false`** (Mandatory)                       | ✅ **Core Baseline for V1**                          |
| **4. Open Seating / Food Court (`OpenSeating`)**   | Non-table venue contexts (e.g. bar stools, lounge sofas, food hall communal seating) with QR codes. | Self-pickup from kitchen pass upon digital ready callout.        | Single bill per order (or optional table session if assigned). | **`false`** (Default; candidate configurable) | ⚪ **Candidate for V1 Pilot**                        |
| **5. Remote Takeaway (`RemoteTakeaway`)**          | Off-premises digital ordering; customer scans QR from website/social media before arriving.         | Customer arrives at venue solely for pickup of pre-ordered food. | Single bill per order.                                         | **`false`** (Mandatory)                       | 🟡 **Open V1 Scope Decision (Q-033 / Blocker B-08)** |

##### 2.3 The Remote Takeaway Decision (Q-033 / Blocker B-08):

- **Problem:** Independent restaurants frequently request remote takeaway so customers can order food from their office
  or home before driving to the venue. However, remote ordering introduces significant risk: customers placing orders
  and failing to pick them up (food waste), fraud, complex pickup scheduling, and geographic delivery questions.
- **Alternatives Evaluated:**
  - _Option 14.1A: Include Remote Takeaway in V1 with Mandatory Pay-First._ Remote ordering is permitted via web QR
    slugs, but strictly gated on mandatory digital payment recording before kitchen release (DEC-009, DEC-014).
  - _Option 14.1B: Defer Remote Takeaway from V1 Pilot (Recommended Baseline)._ Restrict V1 exclusively to on-premises
    service contexts (dining room tables, venue express counters, and on-premises takeaway placards). Off-premises
    remote ordering is deferred to V2 after on-premises pilot validation.
- **Trade-off Analysis:** Option 14.1B eliminates the risk of uncollected remote orders, chargebacks, and complex pickup
  coordination during initial venue hardware and kitchen pilots. Option 14.1A expands product marketability but
  increases operational complexity for venue staff.
- **Governance Status:** 🟡 **PROPOSED DEFAULT: Option 14.1B (Defer Remote Takeaway from Initial V1 Pilot; Retain
  Pay-First Specification for Future Unlock).**

---

#### 3. Decision 14.2 — Explicit Table-Session Eligibility (DEC-044)

##### 3.1 The Anti-Inference Invariant:

A foundational architectural vulnerability in legacy hospitality software is deriving business logic from string labels
(e.g. `if (context.name.toLowerCase().contains("table")) usesSession = true`). If a venue names a bar stool
`"High Table 3"` or a patio counter `"Patio Table 1"`, naive string inference attaches counter orders to shared bills or
forces express orders into table sessions.

> [!IMPORTANT] **Canonical Rule (DEC-044):** `uses_table_session` is an explicit, authoritative boolean attribute stored
> on each service context definition. The engine **never** infers session eligibility from context labels, category
> names, or UI display strings.

##### 3.2 Comparison of Session Eligibility Governance Models:

```mermaid
flowchart TD
    subgraph ModelA["Model 14.2A: Unrestricted Per-Context Boolean Flag"]
        A1["Operator toggles 'uses_table_session' on ANY context"] --> A2["High risk of misconfiguration (e.g. Counter with Table Session)"]
    end

    subgraph ModelB["Model 14.2B: Hard-Coded Rigid Typing"]
        B1["Context Type strictly dictates session eligibility"] --> B2["Zero flexibility for unique hybrid venues (e.g. Brewery bar tabs)"]
    end

    subgraph ModelC["Model 14.2C: Controlled Type Defaults with Restricted Override (Recommended)"]
        C1["Context Type defines strict defaults"] --> C2["Overrides permitted only within validated compatibility rules"]
    end
```

| Evaluation Dimension        | Model 14.2A: Unrestricted Per-Context Flag                                                                                                              | Model 14.2B: Hard-Coded Rigid Typing                                                 | Model 14.2C: Controlled Type Defaults with Validated Override (Recommended)                                              |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| **Mechanism**               | Every context has a free-form `uses_table_session` boolean toggled by the outlet manager.                                                               | Context type enum rigidly hard-codes session eligibility in backend code.            | Context type defines canonical default; overrides are validated against a strict compatibility whitelist.                |
| **Configuration Safety**    | **Extremely Poor:** Manager can accidentally set `uses_table_session = true` on a public takeaway counter, causing strangers to accumulate on one bill. | **Maximum:** Impossible to misconfigure; rigid code enforcement.                     | **High:** Configuration engine rejects invalid combinations during administrative setup.                                 |
| **Operational Flexibility** | High, but dangerous.                                                                                                                                    | Very low; cannot support venues with seated bar counters that maintain running tabs. | **Optimal:** Supports seated bar tabs (Type: `PhysicalTable` or `OpenSeating` with explicit `uses_table_session: true`). |
| **Governance Status**       | 🔴 Rejected.                                                                                                                                            | ⚪ Plausible alternative.                                                            | 🟡 **Candidate Baseline Default**.                                                                                       |

##### 3.3 Valid Operational Behavior by Session Mode:

###### A. Table-Session Context (`uses_table_session = true`):

1. **Creation Boundary (SP-03A):** The table session and its master bill are **not** created on QR scan or order
   submission. They are created atomically in PostgreSQL upon the _first staff-accepted QR dine-in order_ or the _first
   staff-created POS dine-in order_.
2. **Context & Tenant Scope (Blueprint §4):** All orders attaching to the session must belong to the exact same
   `tenant_id`, `outlet_id`, and `service_context_id`.
3. **Pending Bill Binding (SP-03B / DEC-046):** A pending first dine-in QR order has `orders.bill_id = NULL`.
   Supplementary QR orders submitted while a session is active associate with the open bill only upon staff acceptance.
4. **Decoupled Settlement:** Food is released and served while the bill remains open. Settlement occurs at session end
   under SP-10 rules.

###### B. Per-Order Context (`uses_table_session = false`):

1. **Creation Boundary (DEC-014 / DEC-046):** The order and its bill are created together as an atomic unit at order
   creation.
2. **Session Isolation:** A per-order context **never** queries, creates, or joins a table session.
3. **Payment Precedence:** In baseline V1 pay-first contexts (Combo 2), order release is gated on payment recording
   (`PaymentRecorded`). In conditional pay-at-pickup contexts (Combo 3, subject to open SP-06 Choice 6.1 approval),
   kitchen release is gated on staff acceptance (`StaffAcceptance`), while settlement timing blocks physical handover
   until payment is recorded (`BeforeHandover`). Order release status (`Released`) and commercial bill settlement timing
   remain distinct concepts.

---

#### 4. Decision 14.3 — Release Gate and Settlement Policy Matrix (DEC-009, DEC-010)

##### 4.1 The Two-Dimensional Separation:

In accordance with DEC-009, the platform strictly separates two distinct lifecycle dimensions:

1. **Release Gate:** What must occur before kitchen tickets are dispatched to preparation stations (`StaffAcceptance`
   vs. `PaymentRecorded`).
2. **Settlement Timing:** When the commercial bill must be fully paid and closed (`AtSessionEnd` vs. `BeforeRelease` vs.
   `BeforeHandover`).

##### 4.2 Comprehensive Policy Combination Matrix:

```mermaid
flowchart LR
    subgraph Dimensions["Two Independent Policy Axes"]
        RG["Axis 1: Order Release Gate<br/>(Staff Acceptance vs Payment Recorded)"]
        ST["Axis 2: Settlement Timing<br/>(Session End vs Before Release vs Before Handover)"]
    end
    Dimensions --> Matrix{"Policy Compatibility Engine"}
    Matrix -->|Valid| V["Approved Operational Models"]
    Matrix -->|Contradictory / Prohibited| INV["Rejected at Configuration"]
```

| Policy Combination | `uses_table_session` | Release Gate           | Settlement Timing    | Candidate Fulfillment Context | Architectural & Commercial Evaluation                                                                                                                                                                                                                                | Status                                                                |
| ------------------ | -------------------- | ---------------------- | -------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| **Combo 1**        | **`true`**           | **`StaffAcceptance`**  | **`AtSessionEnd`**   | Seated Dine-In Dining Room    | **Standard Dining Model:** Orders prepare on staff acceptance; diner enjoys meal; single bill settles at session close.                                                                                                                                              | ✅ **Confirmed V1 Baseline (DEC-009, SP-03)**                         |
| **Combo 2**        | **`false`**          | **`PaymentRecorded`**  | **`BeforeRelease`**  | Express Counter / Takeaway    | **Standard Pay-First Model:** Kitchen prepares food only after net valid payments cover bill. Zero walkout risk.                                                                                                                                                     | ✅ **Confirmed V1 Baseline (DEC-009, DEC-014)**                       |
| **Combo 3**        | **`false`**          | **`StaffAcceptance`**  | **`BeforeHandover`** | Quick-Service Pay-at-Pickup   | **Conditional Candidate Pay-at-Pickup Model:** Staff accepts order; food cooks (`status = Released`); pickup pass blocks customer handover until payment recorded. Settlement timing (`BeforeHandover`) and order release status (`Released`) are distinct concepts. | ⚪ **Conditional Candidate — Pending SP-06 Choice 6.1 (PO Decision)** |
| **Combo 4**        | **`true`**           | **`PaymentRecorded`**  | **`AtSessionEnd`**   | _None_                        | **CONTRADICTORY:** Gate demands payment before cooking, while settlement defers payment to session end.                                                                                                                                                              | ❌ **REJECTED (Invalid Configuration)**                               |
| **Combo 5**        | **`false`**          | **`StaffAcceptance`**  | **`AtSessionEnd`**   | _None_                        | **PROHIBITED:** Creates an unregulated, open-ended personal credit tab without table tracking.                                                                                                                                                                       | ❌ **REJECTED (House Accounts Excluded)**                             |
| **Combo 6**        | **`true`**           | **`PaymentRecorded`**  | **`BeforeRelease`**  | Table Dine-In Pay-Every-Order | Each round paid before cooking, but orders accumulate on one session bill. High friction, complex refunds.                                                                                                                                                           | 🔴 **Deferred / Excluded from V1**                                    |
| **Combo 7**        | _Any_                | **`AutomaticRelease`** | _Any_                | _None_                        | **STRICTLY FORBIDDEN:** Zero-review release without human staff review or payment gate violates DEC-009.                                                                                                                                                             | ❌ **REJECTED (Zero-Review Forbidden)**                               |

> [!NOTE] **V1 Pay-at-Pickup Boundary & SP-06 Open Decision Dependency:**
>
> - Counter pay-at-pickup (Mode 4 / Combo 3) remains an open Product Owner decision under SP-06 (Choice 6.1A proposes
>   deferring Mode 4 from the V1 pilot to eliminate uncollected food risk and simplify floor operations; Choice 6.1B
>   offers it as an optional takeaway mode).
> - `StaffAcceptance + BeforeHandover` (Combo 3) is described as a conditional candidate combination only if Mode 4 is
>   approved for V1. If the Product Owner selects Choice 6.1A (deferral), the V1 policy matrix excludes Combo 3 entirely
>   and does not require implementation.
> - The existing canonical order lifecycle (`orders.status`) and release-gate rules are preserved without alteration.
>   Settlement timing and order release status are strictly decoupled: an order transitions to canonical state
>   `Released` upon explicit staff acceptance to allow kitchen preparation, while the payment gate is enforced at the
>   physical counter pass before handover. Under no circumstances are settlement timing and order release status
>   conflated.

##### 4.3 Inheritance Hierarchy (DEC-010):

Policy resolution follows a strict two-tier cascade:

1. **Outlet Default Policy:** Defined at the outlet level (e.g. Default = Combo 1 for dine-in restaurant; Default =
   Combo 2 for express cafe).
2. **Context Type Override:** Service contexts inherit outlet defaults unless explicitly overridden by their context
   type classification.
3. **No Per-Table Overrides in V1:** Outlets cannot define ad-hoc policies on individual tables (e.g. Table 4 pay-first
   while Table 5 pay-at-end). This prevents floor staff confusion and inconsistent guest experiences.

---

#### 5. Decision 14.4 — Configuration Changes, Policy Snapshots & Incompatible Orders (DEC-041)

##### 5.1 The In-Flight Policy Mutation Hazard:

If an outlet manager alters the venue policy from `StaffAcceptance` to `PaymentRecorded` at 13:00, what happens to Table
4 which opened at 12:30 under `AtSessionEnd` settlement? If the open table suddenly inherits pay-first rules, guests
cannot order dessert without a payment terminal, and the cashier cannot close the session.

##### 5.2 Canonical Snapshot Principles (DEC-041):

```mermaid
flowchart TD
    subgraph OrderCreation["Order Creation Boundary"]
        O_CFG["Active Outlet / Context Policy"] -->|Frozen at Submission| O_SNAP["Order Policy Snapshot<br/>(Release Gate, Expiry Deadline)"]
    end

    subgraph SessionOpen["Table Session Opening Boundary"]
        S_CFG["Active Outlet / Context Policy"] -->|Frozen at First Acceptance| S_SNAP["Session Policy Snapshot<br/>(Settlement Timing, Bill Rules)"]
    end

    O_SNAP -->|Governs Kitchen Dispatch| KDS["Kitchen Release & Deadlines"]
    S_SNAP -->|Governs Final Payment| BILL["Session Settlement & Closure"]
```

1. **Order Policy Snapshot:** At the moment an order is created, the system snapshots its effective release gate
   (`StaffAcceptance` vs `PaymentRecorded`) and its acceptance/payment deadline. This snapshot governs the order through
   terminal release, rejection, or expiration.
2. **Session Policy Snapshot:** At the moment a table session opens, the system snapshots the effective settlement
   timing (`AtSessionEnd`). This snapshot governs all orders bound to that session until formal closure.
3. **No Retroactive Alterations:** Administrative configuration changes apply strictly to _future_ table sessions and
   _future_ independent orders. They never mutate open sessions or in-flight orders.

##### 5.3 The Incompatible Pending Order Protocol (`policy_changed`):

- **Scenario:** A diner scans Table 4 while the context is configured for `StaffAcceptance`. Before the diner submits
  their cart, management switches the context to `PaymentRecorded`. Or, an open table session exists under
  `StaffAcceptance`, but an order arrives carrying contradictory policy parameters.
- **Resolution Engine:** When the Fastify backend processes order intake, it compares the order's intended policy
  against the active context and session snapshot:
  - If a policy conflict is detected, the submission is rejected with stable machine code:
    `409 Conflict (PolicyChanged)`.
  - The customer UI displays an explanatory prompt: _"Restaurant service policies have updated. Please review your order
    and proceed."_
  - The cart is preserved locally, allowing the diner to re-submit under the updated policy rules.

##### 5.4 Live Pause Switch vs. Policy Snapshot:

A critical distinction exists between policy modifications and the operational pause switch (SP-12):

- **Policy Changes:** Structural changes to commercial rules. Governed by snapshots; apply to future sessions.
- **Operational Pause Switch (Choice 12.1):** An instant operational intake brake. Takes effect **immediately** across
  all new submissions, blocking incoming carts without altering the commercial policy or snapshots of existing in-flight
  work.

---

#### 6. Decision 14.5 — Context-Generation Lifecycle & Stale-Context Invalidation (DEC-045)

##### 6.1 The Stale QR Vulnerability:

When Party A finishes lunch at Table 4, pays their bill, and departs, Party A's phone may still display the active
digital menu. If Party A's mobile session remains valid, Party A could walk down the street and accidentally (or
maliciously) order expensive steaks onto Table 4 while Party B is sitting there.

##### 6.2 The Monotonic Generation Solution:

Each service context maintains a persistent integer attribute: `generation` (initialized to `1`). Every guest token
issued embeds the context generation it observed at issuance. A context generation is an authoritative server-side
version marker for determining whether guest ordering permissions are stale.

When table turnover or session closure occurs, the generation increments ($gen \to gen + 1$). Protected requests must be
validated by the server against the current authoritative context generation and applicable active/suspended state. Any
request presenting an obsolete generation ($gen_{token} < gen_{current}$) must be rejected by the server according to
the selected authorization policy (e.g. `409 Conflict: StaleContextGeneration`).

Crucially, incrementing a generation does not itself prove that every in-flight request, token, cached browser page, or
offline client has been evicted or invalidated at the client tier; rather, the server-side validation gateway strictly
enforces the rule upon every state mutation attempt. The platform preserves strict separation between context
generation, guest-session token expiration (SP-11), table-session closure (SP-03/SP-10), and order lifecycle
(SP-04/SP-06).

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Gen1 : Context Created (gen = 1)
    Gen1 --> Gen2 : Table Session Closed / Context Reset (gen = 2)
    Gen2 --> Gen3 : Daily Cutoff (Candidate 04:00 per SP-04) with No Active Session (gen = 3)
    Gen3 --> Gen4 : Staff Manual Reset (gen = 4)
```

##### 6.3 Generation-Incrementing Triggers:

| Event Trigger                                 | Session Status at Trigger                           | Generation Effect                                    | Precondition & Concurrency Guard                                                                                                                                                                                                                                       |
| --------------------------------------------- | --------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Table Session Closure (SP-03, SP-10)**   | Session transitioning `Open` $\to$ `Closed`.        | **Increment Generation ($gen + 1$).**                | Executed in the exact same database transaction that marks the bill and session `Closed`. Authoritative version marker increments so subsequent stale guest requests are rejected by server validation.                                                                |
| **2. Manual Staff Context Reset**             | No active table session (`Closed` or never opened). | **Increment Generation ($gen + 1$).**                | Floor staff taps "Reset Table" on POS. Validates zero active table sessions and resolves pending orders first.                                                                                                                                                         |
| **3. Manual Staff Force-Reset**               | Active table session exists.                        | **BLOCKED unless Session Closed.**                   | Cannot increment generation while session is `Open`. Must execute formal session settlement or manager write-off first.                                                                                                                                                |
| **4. Business-Day Cutoff (SP-04)**            | No active table session.                            | **Increment Generation ($gen + 1$).**                | Automated worker at the business-day cutoff (candidate 04:00 pending SP-04 Product Owner decision) increments generation to reject stale late-night browser tabs before morning service.                                                                               |
| **5. Business-Day Cutoff (SP-04)**            | Active table session is `Open` (overnight dining).  | **DEFERRED (No Increment).**                         | Cutoff **must not** prematurely invalidate an active dining party. Cutoff timing and configuration remain subject to the earlier SP-04 Product Owner decision, but under all options, generation increment is deferred until the active table session formally closes. |
| **6. Context Suspension (SP-14 Choice 14.8)** | Inactive / Suspended.                               | **No Increment on Suspend; Optional on Reactivate.** | Suspension blocks traffic via status flag; generation increments upon reactivation to enforce fresh scans.                                                                                                                                                             |

##### 6.4 Canonical Order of Operations for Context Reset:

To ensure transactional integrity and prevent orphaned records, context reset follows a strict conceptual pipeline:

1. **Authorization:** Authenticate requesting staff member holding role `WAITER`, `CASHIER`, or `MANAGER`.
2. **Acquire Context Lock:** Acquire row-level lock on the target service context (`FOR UPDATE`).
3. **Evaluate Active Sessions:** Verify whether an open table session exists. If open, reject reset with
   `409 Conflict (TableSessionActive)`.
4. **Evaluate & Resolve Pending Orders:** Search for any pending orders (`AwaitingStaffAcceptance`, `AwaitingPayment`)
   associated with the context slug and current generation. Pending orders must be formally resolved (Choice 14.6)
   before reset can commit.
5. **Commit Increment:** Execute atomic increment:
   `UPDATE service_contexts SET generation = generation + 1, updated_at = clock_timestamp()`.
6. **Audit Event Emission:** Write immutable audit event: `CONTEXT_GENERATION_INCREMENTED` recording actor ID, old
   generation, new generation, and reason code.

---

#### 7. Decision 14.6 — Pending Orders During Context Turnover & Expiry Invariants

##### 7.1 The Stranded Order Hazard:

What happens if Party A submits a QR order at Table 4, but before staff reviews the order in the acceptance inbox, the
waiter walks over to the POS and taps "Reset Table"? If the context generation increments, the pending order could be
stranded in limbo—invisible to the guest, unattached to any bill, yet lingering in the staff inbox.

##### 7.2 Evaluated Turnover Policies for Pending Work:

```mermaid
flowchart TD
    subgraph PolA["Policy 14.6A: Strict Hard Block (Recommended Baseline)"]
        A1["Staff taps 'Reset Context'"] --> A2{"Pending Orders Exist?"}
        A2 -- Yes --> A3["REJECT Reset with 409 Conflict<br/>'Resolve pending orders in inbox first'"]
        A2 -- No --> A4["Reset Commits Safely"]
    end

    subgraph PolB["Policy 14.6B: Automated Cancellation Cascade"]
        B1["Staff taps 'Reset Context'"] --> B2{"Pending Orders Exist?"}
        B2 -- Yes --> B3["Auto-cancel pending orders with reason CONTEXT_RESET"]
        B3 --> B4["Reset Commits"]
    end
```

| Evaluation Dimension      | Policy 14.6A: Strict Hard Block (Recommended)                                                                                             | Policy 14.6B: Automated Cancellation Cascade                                                                             | Policy 14.6C: Manager Override Force-Reset                                                                          |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| **Mechanism**             | Context turnover is rejected if any order is in `AwaitingStaffAcceptance` or `AwaitingPayment`. Staff must reject or accept orders first. | Reset command automatically mass-cancels all pending orders under the context, recording an audit log.                   | Floor staff is blocked; manager with high-level role can force-cancel pending orders and reset table in one action. |
| **Risk of Stranded Food** | **Zero:** Floor staff must physically verify the table state and make an explicit decision on every order.                                | **Moderate:** Waiter might casually reset a table, silently wiping out an order that the kitchen was already discussing. | Low: Requires deliberate manager PIN entry and audit justification.                                                 |
| **Operational Friction**  | Slightly higher: Requires clearing the acceptance inbox before table turnover commits.                                                    | Very low: Single-click table reset.                                                                                      | Balanced: Clean separation between standard turnover and exceptional floor interventions.                           |
| **Financial Safety**      | **Maximum:** Fully protects orders undergoing external payment holds or cash collection.                                                  | Dangerous if an order is in `AwaitingPayment` with an active payment hold (SP-07).                                       | High, provided payment holds block the override.                                                                    |
| **Status for V1**         | 🟡 **Candidate Baseline Default**.                                                                                                        | 🔴 Rejected for V1 (Risk of silent order destruction).                                                                   | ⚪ Provisional extension for pilot manager tools.                                                                   |

##### 7.3 Financial and Expiry Invariants:

1. **Payment Holds are Immutable (SP-07 / Invariant 10):** An order currently undergoing an active payment hold
   (`hold_until > clock_timestamp()`) **cannot** be cancelled or wiped out by context turnover. The reset transaction
   must abort until the payment hold expires or resolves.
2. **No Retroactive Reinstatement:** A pending order that reaches its database-time deadline transitions irrevocably to
   `Expired`. Context turnover cannot resurrect an expired order.
3. **No Automatic Bill Attachment:** A pending order belonging to Generation 7 cannot attach to a table session opened
   under Generation 8.

---

#### 8. Decision 14.7 — Guest Session, Table Session & QR Context Boundaries (DEC-023, SP-11)

##### 8.1 Clarification of Five Structural Boundaries:

To ensure perfect cross-sprint coherence with SP-03 (Table Sessions) and SP-11 (Guest Identity), the system enforces
strict boundaries across all five domain concepts:

```mermaid
classDiagram
    class PhysicalQR {
        +string printed_slug
        +string venue_label
    }
    class ServiceContext {
        +UUID id
        +int generation
        +boolean is_active
        +boolean uses_table_session
    }
    class GuestSession {
        +string guest_token
        +int bound_generation
        +timestamp expires_at
    }
    class TableSession {
        +UUID id
        +string status
        +timestamp opened_at
    }
    class Order {
        +UUID id
        +string status
        +string tracking_token
    }

    PhysicalQR --> ServiceContext : Resolves to
    ServiceContext --> GuestSession : Issues token for
    ServiceContext --> TableSession : Hosts at most one Open
    GuestSession ..> TableSession : Binds upon First Acceptance
    TableSession --> Order : Accumulates Released
```

##### 8.2 Lifecycle Boundary Analysis:

1. **Physical QR Code vs. Service Context:** Physical QR placards are static (printed stickers on wood/acrylic). The QR
   payload encodes an immutable URL containing a signed public slug (e.g. `https://order.assopos.com/q/blr-kor-t04`).
   The service context is the database entity that resolves this slug to an outlet, context type, and current
   generation.
2. **Guest Session vs. Table Session (SP-11 / DEC-023):**
   - A **Guest Session** is an ephemeral, anonymous client identity (JWT) issued to a browser upon scanning. It holds an
     idle timeout (candidate 2h) and absolute limit (candidate 6h).
   - A **Table Session** is a commercial financial entity shared across all diners at that table.
   - _Binding Invariant:_ A guest session is **not** bound to a table session on scan. It binds to the table session
     **only when an order submitted by that guest is accepted by staff**.
3. **Guest Session Expiration vs. Order Tracking (DEC-023 / SP-11):**
   - When a guest session expires (idle timeout), the diner loses the ability to submit _new_ orders.
   - However, any existing order submitted by that diner that was previously `Released` remains fully active in the
     kitchen and on the bill.
   - The diner can continue tracking their existing food via their persistent, cryptographically signed
     `order_tracking_token` (valid for candidate 24h post-completion).

##### 8.3 Handling Divergent Customer Scan Scenarios:

| Scan / Submission Scenario                                                      | Server Validation Check                                      | Immediate System Response                                                            | Customer UI Experience                                                                                    |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| **Diner scans inactive or decommissioned context**                              | Context record has `is_active = false`.                      | `404 Not Found` or `403 Forbidden (ContextInactive)`.                                | Friendly branded error: _"This dining location is currently closed. Please speak with your server."_      |
| **Diner scans during active outlet pause (SP-12)**                              | Outlet has `is_ordering_paused = true`.                      | Allows menu browsing; cart submission returns `409 Conflict (OutletOrderingPaused)`. | Menu displays banner: _"Ordering is briefly paused. Kitchen will reopen shortly."_ Checkout disabled.     |
| **Diner submits cart using stale generation ($gen\_{token} < gen\_{current}$)** | Token generation does not match current database generation. | `409 Conflict (StaleContextGeneration)`.                                             | _"This table has been reset for new guests. Please re-scan the QR code to start a fresh order."_          |
| **Diner re-scans table after authorized reset**                                 | Incoming scan evaluates fresh context generation.            | Issues brand-new guest session token embedding $gen_{current}$.                      | Clean digital menu opens; zero access to previous party's bill or ordering history.                       |
| **Diner attempts new order after guest session expires**                        | Guest session JWT exceeds `idle_timeout` or `expires_at`.    | `401 Unauthorized (GuestSessionExpired)`.                                            | _"Your browsing session has expired. Tap to refresh."_ Revalidates context generation and renews session. |
| **Diner opens tracking link for previously released order**                     | Token validated against `orders.tracking_token`.             | `200 OK` (Order status, preparation progress).                                       | Shows real-time KDS preparation status (`Preparing`, `Ready`, `HandedOver`). Cannot order new items.      |

---

#### 9. Decision 14.8 — Context Deactivation, Operational Pauses & Recovery (SP-12, SP-13)

##### 9.1 Multi-Tier Operational Containment:

To prevent localized physical disruptions from cascading into venue-wide outages, the platform formalizes five strictly
non-interchangeable operational control tiers:

```mermaid
flowchart TD
    T1["Tier 1: Individual Service Context Deactivation<br/>(Table 4 hardware broken; is_active: false)"]
    T2["Tier 2: Outlet-Wide Operational Pause Switch<br/>(SP-12 Meal Rush Pause; is_ordering_paused: true)"]
    T3["Tier 3: Table Session Closure<br/>(SP-03 / SP-10 Dining Party Departure; status: Closed)"]
    T4["Tier 4: Guest Session Token Expiry<br/>(SP-11 2-hour idle timeout; ordering disabled)"]
    T5["Tier 5: Tenant Administrative Suspension<br/>(SP-13 Regulatory / Security Freeze; status: Suspended)"]

    T1 -.->|Affects Table 4 Only| LOC["Localized Containment"]
    T2 -.->|Affects Outlet Intake Only| OPS["Operational Queue Intake"]
    T3 -.->|Affects Financial Grouping| FIN["Commercial Settlement"]
    T4 -.->|Affects Specific Device| CLI["Client Identity"]
    T5 -.->|Freezes Entire Business| GOV["Enterprise Governance"]
```

##### 9.2 Comparative Operational Impact Matrix:

| Operational State                            | Scope of Intake Block                                 | Effect on In-Flight Pending Orders                                  | Effect on Released Kitchen Tickets                              | Effect on Open Bills & Table Sessions                              | Recovery Action                                               |
| -------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------- |
| **Context Deactivated (`is_active: false`)** | Localized strictly to that specific context slug.     | Pending orders remain in staff inbox; staff must resolve them.      | **Protected.** Kitchen continues cooking released tickets.      | **Protected.** Open bills remain open; cashiers can settle at POS. | Staff toggles `is_active = true` on context settings.         |
| **Outlet Paused (SP-12 Choice 12.1)**        | Entire outlet QR order intake ceased immediately.     | Pending orders in inbox can still be accepted or rejected by staff. | **Protected.** KDS stations continue preparation uninterrupted. | **Protected.** Cashiers process bills and table sessions normally. | Floor manager toggles pause switch to `unpaused`.             |
| **Table Session Closed (SP-10)**             | Localized to departed party (generation incremented). | Must be zero pending orders before closure can commit.              | All prior tickets must be completed or formally cancelled.      | **Terminal.** Bill closed and sealed; statutory document issued.   | Brand new table session opens on next party's accepted order. |
| **Guest Session Expired (SP-11)**            | Localized strictly to that customer's browser.        | In-flight submitted orders continue processing normally.            | **Protected.** Cooking continues uninterrupted.                 | **Protected.** Bill remains completely unaffected.                 | Customer taps to re-scan/refresh guest session token.         |
| **Tenant Suspended (SP-13 Choice 13.7)**     | Enterprise-wide: all outlets and contexts frozen.     | Floor staff rejects or expires pending orders.                      | **Protected.** Food on grill finishes cooking.                  | **Protected.** Open bills settled; zero new commercial intake.     | Platform operator executes formal compliance reactivation.    |

##### 9.3 Inviolable Non-Destruction Invariant:

Under no circumstances may an individual context deactivation, outlet pause, or context turnover:

- Silently cancel a `Released` kitchen ticket.
- Automatically write off or erase an open bill.
- Close an active table session without formal payment settlement or authorized write-off (SP-10).
- Reverse or refund a recorded payment without explicit manager authorization (SP-07).

---

#### 10. Decision 14.9 — Architecture, Concurrency & Security Invariants (Blocker B-08)

To ensure that the Fastify backend and PostgreSQL database remain mathematically robust against race conditions, the
platform mandates nine structural architecture invariants:

##### 10.1 Tenancy & Security Invariants:

1. **Server-Authoritative Policy Resolution:** The client (browser, POS terminal) **never** supplies policy parameters
   (`uses_table_session`, `release_gate`, `settlement_timing`). The backend determines policy exclusively from
   server-side database records.
2. **Cryptographic Tenancy & Context Scoping:** Every service context belongs immutably to a single `outlet_id` and
   `tenant_id`. API queries and mutations must enforce tenant scoping
   (`WHERE tenant_id = :jwt_tenant_id AND outlet_id = :jwt_outlet_id`). Cross-tenant or cross-outlet context access is
   rejected immediately with `403 Forbidden`.
3. **Generation Token Binding:** Every order submission payload must present a valid guest token. The backend verifies:
   $$\text{token.generation} == \text{service\_contexts.generation}$$ If mismatched, the transaction aborts with
   `409 Conflict (StaleContextGeneration)`.

##### 10.2 Concurrency & Transactional Invariants:

4. **Context Row Locking on Mutation:** Any command that attempts to open a table session, close a session, submit an
   order, or increment generation must acquire a transactional row-level lock on the target service context:
   ```sql
   SELECT id, generation, is_active, uses_table_session
   FROM service_contexts
   WHERE id = :context_id
   FOR UPDATE;
   ```
5. **Atomic Table-Session & Bill Creation (SP-03C / Invariant 4):** Parallel first acceptances for the same context
   serialize on the context row lock. The first transaction creates the table session and bill. The second transaction
   detects the newly created open session, binds to it, and prevents duplicate session creation.
6. **Atomic Generation Turnover:** Table session closure, bill sealing, and context generation increment must commit
   within the **exact same database transaction**. It is physically impossible for a session to close without
   incrementing generation, or for generation to increment while leaving the session open.
7. **Zero Orphaned Pending Orders:** Context turnover commands must verify:
   $$\text{COUNT(orders WHERE context\_id = :id AND status IN ('AwaitingStaffAcceptance', 'AwaitingPayment'))} == 0$$ If
   pending orders exist, the turnover command aborts with `409 Conflict (PendingOrdersUnresolved)`.
8. **Idempotent Reset Commands:** If two floor staff members simultaneously tap "Reset Table" on POS, the commands
   serialize under context row lock. The first increments generation ($gen \to gen + 1$). The second recognizes the
   context has already been reset and returns `200 OK` with payload `{"already_reset": true, "generation": gen + 1}`.
9. **No Session Creation on Scan:** Scanning a QR code or issuing a guest session token is a read-only cryptographic
   operation. It **never** creates rows in `table_sessions`, `bills`, or `orders`.

---

#### 11. Decision 14.10 — Product Owner & Architecture Decision Matrix

The following decision matrix formalizes all substantive policy and architectural choices for SP-14:

| Decision ID     | Concise Question Requiring Resolution                                              | Plausible Alternatives                                                                                                                                                                                                                                                                                               | Recommended V1 Default                                                   | Key Trade-offs of Recommendation                                                                                                                                                                                                   | Dependencies & Blockers                                   | Decision Owner               | Current Governance Status      |
| --------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ---------------------------- | ------------------------------ |
| **Choice 14.1** | What service context taxonomy governs V1, and is remote takeaway included?         | **Option 14.1A:** Physical tables, counter, and takeaway; include remote takeaway in V1 (pay-first).<br>**Option 14.1B:** Physical tables, express counter, and on-premises takeaway; defer remote takeaway from V1.                                                                                                 | **Option 14.1B (Defer Remote Takeaway from Initial V1 Pilot)**           | Eliminates off-premises food waste, uncollected orders, and chargeback risks during initial pilot validation.                                                                                                                      | Blocker B-08, Q-033, DEC-044                              | Product Owner                | ⚪ **PROPOSED — NOT APPROVED** |
| **Choice 14.2** | How is table-session eligibility determined across service contexts?               | **Model 14.2A:** Free-form boolean flag toggled per context.<br>**Model 14.2B:** Rigid hard-coded enum in code.<br>**Model 14.2C:** Controlled context type defaults with validated whitelist overrides.                                                                                                             | **Model 14.2C (Controlled Defaults with Validated Whitelist)**           | Prevents dangerous misconfigurations (e.g. counter running tabs) while supporting legitimate seated bar tab workflows.                                                                                                             | DEC-044, Blocker B-08                                     | Architecture & Product Owner | ⚪ **PROPOSED — NOT APPROVED** |
| **Choice 14.3** | What policy matrix governs order release gates and bill settlement timing?         | **Option 14.3A:** Unrestricted combinations.<br>**Option 14.3B:** Strict validated matrix: Seated Dine-In (`StaffAcceptance` + `AtSessionEnd`); Express Counter (`PaymentRecorded` + `BeforeRelease`); Pay-at-Pickup (`StaffAcceptance` + `BeforeHandover`, conditional on SP-06 Choice 6.1). Reject invalid combos. | **Option 14.3B (Strict Validated Matrix; Conditional Pay-at-Pickup)**    | Completely eliminates contradictory workflows, prevents zero-review releases, and eliminates informal credit accounts. Pay-at-pickup is conditional on SP-06 Choice 6.1 (excluded from V1 if deferred).                            | DEC-009, DEC-010, Q-030, SP-06 (Choice 6.1), Blocker B-08 | Product Owner & Architecture | ⚪ **PROPOSED — NOT APPROVED** |
| **Choice 14.4** | How are policy configuration updates applied to active operations?                 | **Option 14.4A:** Retroactive update across all active sessions and carts.<br>**Option 14.4B:** Immutable snapshots: orders snapshot at creation; sessions snapshot at opening. Incompatible orders get `policy_changed`.                                                                                            | **Option 14.4B (Immutable Snapshots + `policy_changed` Protocol)**       | Protects in-flight dining room transactions from mid-meal operational chaos while allowing instant updates for future guests.                                                                                                      | DEC-041, Blocker B-08                                     | Architecture                 | ⚪ **PROPOSED — NOT APPROVED** |
| **Choice 14.5** | How are stale guest ordering permissions invalidated upon turnover?                | **Option 14.5A:** Session token timeout only (2h wait).<br>**Option 14.5B:** Monotonic context generation counter ($gen + 1$) incremented on turnover and session close.                                                                                                                                             | **Option 14.5B (Monotonic Generation Counter)**                          | Provides an authoritative server-side version marker to reject stale guest submissions upon turnover without needing physical QR sticker reprints; relies on server validation enforcement rather than client-tier cache eviction. | DEC-045, Blocker B-08, SP-11                              | Architecture & Security      | ⚪ **PROPOSED — NOT APPROVED** |
| **Choice 14.6** | What protocol governs pending orders during context reset or turnover?             | **Policy 14.6A:** Strict hard block: reset rejected if pending orders exist.<br>**Policy 14.6B:** Automatic cancellation cascade.<br>**Policy 14.6C:** Hard block with manager-authorized audited override.                                                                                                          | **Policy 14.6A (Strict Hard Block)**                                     | Guarantees zero stranded food and zero accidental order destruction; forces staff to clear acceptance inbox.                                                                                                                       | Invariant 1, Invariant 10, SP-07                          | Product Owner & Operations   | ⚪ **PROPOSED — NOT APPROVED** |
| **Choice 14.7** | How does context turnover interact with the business-day cutoff (candidate 04:00)? | **Option 14.7A:** Immediate generation increment at cutoff across all contexts.<br>**Option 14.7B:** Increment generation for idle contexts; defer increment for active open table sessions until session close.                                                                                                     | **Option 14.7B (Deferred Increment for Open Sessions; Candidate 04:00)** | Prevents midnight / late-night diners from having an active table session prematurely invalidated by the cutoff. 04:00 is the candidate cutoff hour; cutoff timing and configuration remain subject to the pending SP-04 decision. | DEC-045, SP-04                                            | Product Owner & Architecture | ⚪ **PROPOSED — NOT APPROVED** |
| **Choice 14.8** | What operational containment applies when an individual context is deactivated?    | **Option 14.8A:** Hard reset: kills in-flight orders and forces session closure.<br>**Option 14.8B:** Localized containment: blocks new scans/carts; protects in-flight cooking and open bills.                                                                                                                      | **Option 14.8B (Localized Operational Containment)**                     | Prevents physical dining room disasters if a placard is damaged or table physically moved.                                                                                                                                         | SP-12, SP-13                                              | Architecture & Operations    | ⚪ **PROPOSED — NOT APPROVED** |

---

#### 12. Testable Acceptance Scenarios

The following 22 concrete acceptance scenarios define the end-to-end verification criteria for SP-14. Where behavior
depends on an unapproved policy choice, it is explicitly designated as conditional:

1. **Scenario 1: Physical Table Context with Table-Session Lifecycle:**
   - _Precondition:_ Service context `"T-01"` configured with `type = PhysicalTable`, `uses_table_session = true`,
     `release_gate = StaffAcceptance`, `settlement_timing = AtSessionEnd`. Generation is `3`.
   - _Action:_ Diner scans QR, submits order. Staff accepts order.
   - _Result:_ Table session and bill are created atomically. Order is attached to bill and released to kitchen. Diner
     can submit follow-up rounds attaching to the same bill. Bill settles at session end.
2. **Scenario 2: Express Counter Context with Per-Order Billing:**
   - _Precondition:_ Service context `"Counter-A"` configured with `type = ExpressCounter`,
     `uses_table_session = false`, `release_gate = PaymentRecorded`, `settlement_timing = BeforeRelease`.
   - _Action:_ Customer scans counter QR, selects items, and completes digital payment.
   - _Result:_ Order and bill are created together. Payment satisfies the release gate. Order releases to KDS pass. Zero
     table sessions are created.
3. **Scenario 3: On-Premises Takeaway Ordering Flow (Core Pay-First Baseline):**
   - _Precondition:_ Service context `"Takeaway-01"` configured under core confirmed V1 baseline Combo 2
     (`type = OnPremisesTakeaway`, `uses_table_session = false`, `release_gate = PaymentRecorded`,
     `settlement_timing = BeforeRelease`).
   - _Action:_ Customer submits order and completes payment.
   - _Result:_ Bill is created strictly for this individual order. Payment satisfies the release gate; kitchen ticket
     routes to packaging station with takeaway packaging slip. 3A. **Scenario 3A: Counter Pay-at-Pickup Ordering Flow
     (Conditional on SP-06 Choice 6.1B):**
   - _Precondition:_ Service context configured under Combo 3 (`uses_table_session = false`,
     `release_gate = StaffAcceptance`, `settlement_timing = BeforeHandover`). This configuration is permitted only if
     Mode 4 is approved under SP-06 Choice 6.1B; if Choice 6.1A is adopted, Combo 3 is excluded from V1 configuration.
   - _Action:_ Customer places takeaway order; staff reviews and accepts order on POS. Food is prepared; customer
     arrives at counter for pickup.
   - _Result:_ Staff acceptance transitions order to `Released` and dispatches kitchen ticket. Order release status and
     settlement timing remain strictly decoupled: physical handover is blocked at pickup pass until staff records
     payment ($N \ge T$).
4. **Scenario 4: Remote Takeaway Ordering Attempt (Conditional on Choice 14.1):**
   - _Precondition:_ Platform operating under recommended Option 14.1B (Remote Takeaway deferred from V1).
   - _Action:_ User attempts to invoke public API with off-premises remote takeaway context.
   - _Result:_ Gateway rejects request with `404 Not Found` or
     `422 Unprocessable Entity (ServiceContextTypeNotSupported)`. If Product Owner approves Option 14.1A, order is
     accepted only under mandatory `PaymentRecorded` gate.
5. **Scenario 5: Session Eligibility Not Inferred from Context Label:**
   - _Precondition:_ Manager creates a counter context named `"VIP High Table Counter 1"` but sets
     `uses_table_session = false`.
   - _Action:_ Customer submits an order at this context.
   - _Result:_ Backend evaluates `uses_table_session = false`. Order processes as per-order billing; system does **not**
     create or look up a table session despite the word `"Table"` in the display name.
6. **Scenario 6: Invalid Policy Combination Rejected at Configuration:**
   - _Precondition:_ Outlet manager accesses platform administration portal.
   - _Action:_ Manager attempts to save a context configuration with `uses_table_session = true`,
     `release_gate = PaymentRecorded`, `settlement_timing = AtSessionEnd` (Combo 4).
   - _Result:_ API schema validation rejects request with
     `400 Bad Request (InvalidPolicyCombination: TableSession cannot combine PayBeforeRelease with SessionEnd settlement)`.
     Configuration is not saved.
7. **Scenario 7: Order Retains Policy Snapshot from Creation:**
   - _Precondition:_ Order 101 submitted under `release_gate = StaffAcceptance` with candidate 10-minute acceptance
     deadline. While order is pending, manager updates outlet default to `PaymentRecorded`.
   - _Action:_ Staff reviews Order 101 in acceptance inbox and taps "Accept".
   - _Result:_ Order 101 evaluates its frozen snapshot (`StaffAcceptance`), validates successfully, and releases to
     kitchen. The subsequent configuration change does not alter Order 101's release rules.
8. **Scenario 8: Configuration Change While Compatible Session is Open:**
   - _Precondition:_ Table 4 has an active table session opened under `AtSessionEnd`. Manager updates outlet default
     preparation station routing for future items.
   - _Action:_ Seated diner submits supplementary order for additional drinks.
   - _Result:_ Supplementary order attaches to the existing open session bill normally. Settlement timing remains
     governed by the session snapshot.
9. **Scenario 9: Incompatible Pending Order Rejection (`policy_changed`):**
   - _Precondition:_ Table session is open under `uses_table_session = true`. A customer's stale client submits an order
     with parameters demanding independent per-order settlement.
   - _Action:_ Fastify backend processes intake.
   - _Result:_ Backend detects conflict between incoming request policy and active session snapshot. Order is rejected
     with `409 Conflict (PolicyChanged)`. Cart is preserved for client re-evaluation.
10. **Scenario 10: First Unaccepted Dine-In Order Has No Bill Association:**
    - _Precondition:_ Context `"T-02"` is empty (no active session).
    - _Action:_ Customer scans QR and submits order. Order is in `AwaitingStaffAcceptance`.
    - _Result:_ In accordance with SP-03B and DEC-046, `orders.bill_id` is `NULL`. `table_sessions` table has zero open
      rows for `"T-02"`.
11. **Scenario 11: Staff Acceptance Binds Session and Bill Atomically:**
    - _Precondition:_ Order from Scenario 10 is pending with `orders.bill_id = NULL`.
    - _Action:_ Staff taps "Accept Order" on POS.
    - _Result:_ In a single database transaction, the table session is created (`status = 'Open'`), the bill is created
      (`status = 'Open'`), `orders.bill_id` is updated to the new bill ID, and order transitions to `Released`.
12. **Scenario 12: Context Reset with No Active Session or Pending Orders:**
    - _Precondition:_ Table 4 context is idle (`generation = 4`). No open session; no pending orders.
    - _Action:_ Staff taps "Reset Table" on POS.
    - _Result:_ Database increments generation: `generation = 5`. Immutable audit log emitted. Operation completes with
      `200 OK`.
13. **Scenario 13: Context Reset Blocked While Table Session is Active:**
    - _Precondition:_ Table 4 has an active table session (`status = 'Open'`).
    - _Action:_ Staff attempts to trigger `POST /service-contexts/t-04/reset`.
    - _Result:_ Backend evaluates active session presence and rejects command with
      `409 Conflict (TableSessionActive: Cannot reset context while session is open)`. Generation remains unchanged.
14. **Scenario 14: Business-Day Cutoff with Active Open Session:**
    - _Precondition:_ Time reaches the candidate business-day cutoff (04:00 local time, subject to pending SP-04 Product
      Owner decision). Table 5 has diners actively drinking (session `Open`, `generation = 2`). Table 6 is empty
      (`generation = 2`).
    - _Action:_ Automated cutoff background cron executes.
    - _Result:_ Table 6 has no active session; its generation increments to `3`. Table 5 has an active session; its
      generation increment is deferred so active diners are not prematurely invalidated. Table 5 diners continue
      ordering uninterrupted. When Table 5 session closes at 05:15, its generation increments to `3`.
15. **Scenario 15: Reset Blocked When Pending Order Has Active Payment Hold:**
    - _Precondition:_ Order 202 at Counter 1 is in `AwaitingPayment` with an active payment hold (`hold_until = +180s`,
      SP-07).
    - _Action:_ Staff attempts to reset Counter 1.
    - _Result:_ Reset is rejected with
      `409 Conflict (PendingOrdersUnresolved: Order undergoing active payment processing)`. Order cannot be cancelled or
      orphaned.
16. **Scenario 16: Guest Request with Stale Context Generation Rejected via Server Validation:**
    - _Precondition:_ Party A scanned Table 4 when `generation = 5`. Party A left; table was reset to `generation = 6`.
    - _Action:_ Party A attempts to submit a cart presenting their old guest token (`generation: 5`).
    - _Result:_ Server validates incoming request against authoritative context generation ($5 \ne 6$) and active
      context state. Submission is rejected with `409 Conflict (StaleContextGeneration)`. Server-side validation
      enforces stale-context rules; zero orders or bills are created.
17. **Scenario 17: Guest Session Expiry Does Not Disrupt Released Kitchen Work:**
    - _Precondition:_ Guest session experiences 2 hours of inactivity; guest token expires. An order previously
      submitted by this guest is in `Released` (steaks grilling in kitchen).
    - _Action:_ Kitchen staff marks ticket `Ready` and serves food.
    - _Result:_ Kitchen ticket transitions to `Ready` and `HandedOver` normally. Food remains on the table session bill.
      Guest can view status via persistent tracking token link.
18. **Scenario 18: Concurrent Competing Session Open and Context Reset:**
    - _Precondition:_ Order 301 is pending at Table 4. Staff A taps "Accept" on handheld POS while Staff B taps "Reset
      Table" on terminal.
    - _Action:_ Both requests arrive at backend concurrently.
    - _Result:_ Transactions serialize under PostgreSQL context row lock (`FOR UPDATE`). If Staff A's accept commits
      first, session opens, and Staff B's reset is rejected with `409 Conflict (TableSessionActive)`. If Staff B's reset
      commits first, Order 301 is resolved/rejected, and Staff A's accept fails cleanly. Zero invalid states occur.
19. **Scenario 19: Cross-Tenant Context Label Isolation:**
    - _Precondition:_ Tenant A has a context named `"Table 1"` (`slug = 't-01'`). Tenant B has a context named
      `"Table 1"` (`slug = 't-01'`).
    - _Action:_ Malicious actor holding Tenant A JWT attempts to query or reset Tenant B's context using Tenant B's
      UUID.
    - _Result:_ Gateway authorization rejects request with `403 Forbidden (CrossTenantAccessDenied)`. Zero cross-tenant
      data is leaked.
20. **Scenario 20: Distinct Operational Effects of Pause, Inactive, and Suspended:**
    - _Precondition:_ Table 1 context is marked `is_active = false`. Table 2 context is under an outlet with
      `is_ordering_paused = true`. Table 3 is under a tenant with `status = 'Suspended'`.
    - _Action:_ Customer submits order to each table.
    - _Result:_ Table 1 returns `403 Forbidden (ContextInactive)`. Table 2 returns
      `409 Conflict (OutletOrderingPaused)`. Table 3 returns `403 Forbidden (TenantSuspended)`. Each failure code
      precisely reflects its operational tier.
21. **Scenario 21: Idempotent Context Reset Handling:**
    - _Precondition:_ Context `"T-08"` is idle.
    - _Action:_ Staff member double-clicks "Reset Table" button (two identical requests sent within 10ms).
    - _Result:_ First transaction acquires row lock, increments generation ($4 \to 5$), and commits. Second transaction
      reads updated generation and returns `200 OK (AlreadyReset: generation = 5)`. Generation does not
      double-increment.
22. **Scenario 22: Context Turnover Preserves SP-12 Operational Controls:**
    - _Precondition:_ Outlet pause switch is toggled to `paused` under SP-12 Choice 12.1. Table 4 session is closed and
      generation increments ($3 \to 4$).
    - _Action:_ New customer scans Table 4 QR code and attempts to submit order under Generation 4.
    - _Result:_ System validates fresh generation, but rejects order submission with
      `409 Conflict (OutletOrderingPaused)`. Context turnover cannot bypass the local outlet pause switch.

---

#### 13. Governance, Review Sign-Off & Open Dependencies

Implementation of SP-14 remains strictly gated on multi-disciplinary stakeholder sign-offs:

##### 13.1 Summary of Pending Stakeholder Sign-Offs:

| Governance Sphere                     | Reviewer Authority                    | Item / Blocker                                                                                                                                                                                         | Current Status            | Unlocks Upon Approval                                                                                        |
| ------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------- | ------------------------------------------------------------------------------------------------------------ |
| **Product Owner Decisions**           | Product Owner                         | Choices 14.1, 14.2, 14.3, 14.6, 14.7 (Context taxonomy, session eligibility whitelist, policy matrix, pending turnover protocol, cutoff deferral; Blocker B-08, Q-030, Q-033, SP-04, SP-06 Choice 6.1) | ⚪ **Pending Review**     | Formalization of service context admin UX, POS table reset workflows, and customer pause messaging.          |
| **Architecture & Concurrency Review** | System Architect / Tech Lead          | Choices 14.4, 14.5, 14.8, 14.9 (Policy snapshots, monotonic generation counter, row-level locking, atomic session binding; DEC-041, DEC-045, Invariants 1, 4, 5)                                       | ⚪ **Pending Review**     | OpenAPI specifications (`docs/openapi/customer-v1.yaml`, `staff-v1.yaml`) and Fastify domain context engine. |
| **Physical Hardware & Venue Pilot**   | Operations Lead / Venue Pilot Manager | Choices 14.1, 14.7 (Placard printing format, QR table sticker durability, counter pickup display layout)                                                                                               | ⚪ **Pending Review**     | Physical venue QR placard procurement, counter signage, and pilot dining room setup.                         |
| **Physical Schema Modeling**          | Database Lead                         | Migration M04 (`service_contexts`, `table_sessions`, `bills`)                                                                                                                                          | 🟡 Gated on SP-03 / SP-14 | Designing relational schema and partial unique indexes after governance approval.                            |

---

### SP-15: Availability Revalidation, POS Draft-and-Pay & External-Money Recovery

- **Current Status:** **PROPOSED FOR PRODUCT OWNER & ARCHITECTURE/SECURITY REVIEW — NOT APPROVED**
- **References:** DEC-017 (V1 Payment Boundary & Manual Money Recording), DEC-039 (POS Draft-and-Pay Coordinated
  Workflow), DEC-040 (Whole-Order Rejection on Unavailable Items; Partial Removal Open; Retired DEC-056), DEC-049
  (Unresolved External-Money Receipt Logging & Manager Resolution; Retired DEC-064), DEC-050 (Availability Check &
  Release Gate Invariants), DEC-054 (External Payment Reference Duplicate Prevention; Retired DEC-062).
- **Canonical Merged/Retired IDs:** DEC-056 is merged into canonical DEC-040; DEC-064 is merged into canonical DEC-049;
  DEC-062 is merged into canonical DEC-054; DEC-020 and DEC-055 are retired legacy aliases of canonical DEC-039.
- **Established Canonical Foundations Preserved (Non-Reopenable):**
  1. _Manual Payment Recording Scope (DEC-017):_ V1 payment recording is strictly confined to manual cash, externally
     completed card EDC terminal slips recorded by staff, and manually verified/recorded external UPI (static QR /
     soundbox). No online payment gateway, provider callbacks, or automated gateway refunds exist in V1.
  2. _Authoritative Backend Engine (Blueprint §4, DEC-004):_ The Fastify API domain engine is the sole authority for
     item pricing, menu availability, tax calculation, payment recording, and order state mutations. The client
     (browser, POS) never computes or dictates prices or availability.
  3. _Unified Order Engine for QR and POS (DEC-004, Blueprint §4):_ A single authoritative domain engine processes order
     intake, validation, numbering, and kitchen release across both QR and POS channels.
  4. _POS Cart as User-Facing Draft (DEC-039):_ The POS cart is a local client-side draft. The pay-first action
     coordinates external payment evidence, order creation, and release atomically without treating a browser cart as a
     persisted database order state. `Draft` is strictly prohibited from the canonical `orders.status` enum.
  5. _Binding Availability Check Rule (DEC-050):_ Availability is evaluated at the designated decision point (staff
     acceptance, payment-hold start, or POS pre-payment). Once passed, that check is binding through the release
     transition. Introducing a contradictory second availability gate at release is strictly forbidden.
  6. _Whole-Order Rejection Baseline (DEC-040, Q-032):_ When an item becomes unavailable before the relevant decision
     point, the baseline rule is whole-order rejection with item-specific unavailability reasons and reorder guidance.
     Partial item removal before release remains an open Product Owner choice under DEC-040 (governed by open question
     Q-032).
  7. _Physical Money Asymmetry:_ External cash, physical card EDC slips, and UPI transfers cannot be rolled back by an
     ACID PostgreSQL transaction. Recording a financial fact, creating an order, releasing an order, physical cash
     refunding, and reconciling failed operations are distinct domain concerns.
  8. _Payment Exception Architecture (SP-07, SP-08):_ SP-07 and SP-08 remain the authoritative prior captures for
     payment holds, partial payment states (`needs_manager_resolution`), voids vs. refunds, expired orders, late
     receipts, and exception resolution.
  9. _Canonical Lifecycle & Invariant Integrity:_ Persisted order statuses remain restricted to
     `AwaitingStaffAcceptance`, `AwaitingPayment`, `Released`, `Completed`, `Rejected`, `Expired`, and `Cancelled`. Bill
     and session invariants, multi-tenant isolation, auditability, and prohibition of zero-review automatic release
     remain inviolable.
- **Why It Matters:** In high-volume food and beverage operations, physical reality and digital transactions constantly
  diverge. Ingredients run out while customers browse menus; bank cards beep successfully on countertop EDC machines
  while local Wi-Fi drops; cash sits in the cash drawer while a server request times out. If software assumes that
  external money can be "rolled back" with a SQL `ROLLBACK`, restaurants face catastrophic cash-drawer shortages,
  stranded guest payments, and furious walkouts. Conversely, if a system re-checks ingredient availability after money
  has already been collected, it creates an operational nightmare where paid orders cannot cook and cannot cleanly
  refund. SP-15 establishes the mathematical and operational bridge between external physical money, binding
  availability gates, and resilient cashier crash recovery.
- **Dependencies:** Product Owner review of whole-order rejection vs. partial item removal (DEC-040, Q-032), POS
  draft-and-pay cashier workflow (DEC-039), and external receipt resolution permissions (DEC-049, Q-022, Blocker B-07);
  Architecture and Security review of idempotency key lifecycles, duplicate reference guards (DEC-054, Q-023, Blocker
  B-07), and crash-recovery locking; Context cancellation and pending-order expiry interaction (Blocker B-08); Chartered
  Accountant review of statutory document issuance timing and tax invoice credit-note paths (Blockers B-01, B-09,
  SP-09).

---

#### 1. Conceptual Model & Operational Realities

To prevent architectural conflation between local UI drafts, physical currency, and persisted database states, the
platform formalizes the boundary between external physical events and internal state mutations:

```mermaid
flowchart TD
    subgraph ClientDraft["1. Client Draft Boundary (Unpersisted)"]
        UI_CART["Local POS / QR Browser Cart<br/>(Client Memory; NOT a database order)"]
    end

    subgraph DecisionGate["2. Server Decision Point (DEC-050)"]
        CHK["Authoritative Availability & Price Check<br/>(Dine-In Accept, Hold Start, or POS Pre-Pay)"]
        CHK -->|Failed| REJ["Rejection Flow (DEC-040)<br/>Whole-order rejection or partial edit"]
        CHK -->|Passed| BIND["Binding Availability Guarantee<br/>(Binding through Release; NO second check)"]
    end

    subgraph ExternalMoney["3. Physical Money Event (DEC-017)"]
        PHYS["External Cash / EDC Card Slip / UPI<br/>(Physical world; CANNOT be rolled back by SQL)"]
    end

    subgraph AtomicBackend["4. Atomic Order Creation & Release (SP-04, SP-06)"]
        CMD["Atomic Coordinated Command<br/>POST /staff/orders/pay-and-create"]
        CMD --> ORD["Persisted Order (Released)<br/>Daily sequence allocated (#001)"]
        CMD --> BILL["Persisted Bill & Payment Record<br/>(N >= T satisfied)"]
        CMD --> KDS["Dispatched Kitchen Ticket<br/>(Cooking begins)"]
    end

    subgraph CrashRecovery["5. Crash / Exception Recovery (DEC-049, SP-08)"]
        FAIL["DB Timeout / Client Network Failure"]
        FAIL --> REC["Unresolved External Receipt<br/>(DEC-049; money taken, order missing)"]
        REC --> MGR["Manager Resolution Flow<br/>Option A: Refund | Option B: Replacement"]
    end

    UI_CART --> CHK
    BIND --> PHYS
    PHYS --> CMD
    CMD -.->|Network / DB Crash| FAIL
```

##### 1.1 Core Domain Principles:

1. **The Asymmetry Principle:** A database transaction can commit or abort in milliseconds. Physical cash handed over a
   counter or an authorized credit card slip printed by a bank EDC terminal cannot be "aborted" by the database. The
   system must accommodate external financial facts that exist independently of database connectivity.
2. **The Non-Idleness Rule:** An availability check is meaningful only at a binding decision point. Checking
   availability when a customer merely views a digital menu provides zero guarantee that the item will remain in stock
   when they order 20 minutes later.
3. **The Single-Gate Invariant (DEC-050):** An order passes its availability gate exactly once before financial or
   operational commitment. Once passed, that validation is binding through the release transition. Introducing a second
   availability check at the kitchen release transition is strictly forbidden, as it would trap paid or accepted orders
   in unresolvable deadlocks.

---

#### 2. Decision 15.1 — Availability Validation by Workflow (DEC-050)

Availability validation is not a generic background check; it occurs at strictly defined server-side decision points
customized to each fulfillment channel:

```mermaid
sequenceDiagram
    autonumber
    participant C as Customer / POS
    participant S as Fastify API
    participant DB as PostgreSQL
    participant K as Kitchen / KDS

    Note over C,DB: Workflow 1: QR Dine-In Order (Staff Acceptance Gate)
    C->>S: POST /customer/orders (Intake)
    S->>DB: Persist Order (AwaitingStaffAcceptance; orders.bill_id = NULL)
    Note over S,DB: No availability lock yet; menu browse was non-binding
    S->>C: 201 Created (Pending Acceptance)
    Staff->>S: POST /staff/orders/:id/accept (DEC-050 Decision Point)
    S->>DB: Validate stock for all line items under context lock
    alt Item Unavailable
        S->>DB: Transition order -> Rejected (DEC-040)
        S->>Staff: 409 Conflict (ItemUnavailable: "Truffle Pasta" out of stock)
        S-->>C: Order Rejected with item-specific reason & reorder suggestion
    else All Items Available
        S->>DB: Atomically bind session/bill, set Released, assign #001
        S->>K: Emit KDS kitchen ticket
        Note over S,K: Binding check complete; zero release re-checks
    end
```

##### 2.1 Formal Workflow Specifications:

| Workflow                                                                                | Server-Side Decision Point                                                                   | Information Validated                                                                          | Progression Prerequisite                                                        | Behavior on Unavailability                                                                               | DEC-050 Binding Scope                                                                                    | Staff & Customer Feedback                                                                                  | Open Policy Choices                                                                           |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| **1. QR Order Requiring Staff Acceptance** _(Dine-in / counter staff-gated)_            | Authenticated staff calls `POST /staff/orders/:id/accept`.                                   | Current stock/pause status for all order lines; context validity; active pause switch (SP-12). | 100% of order lines available; outlet unpaused; valid service context.          | Whole-order rejected to `Rejected` (DEC-040); or optional staff item removal if approved.                | **Binding through release.** Order transitions atomically `AwaitingStaffAcceptance -> Released`.         | Staff POS shows unavailable item name; Customer tracking UI shows item-specific reason and reorder prompt. | Whole-order rejection vs. partial item removal before acceptance (**Choice 15.2**).           |
| **2. QR Pay-First Order Before External Payment** _(Counter / takeaway pay-first)_      | Customer initiates checkout `POST /customer/orders/pre-check` or attempts payment recording. | Current catalog availability; modifier stock; active outlet pause switch.                      | All line items available; outlet accepting orders; prices verified.             | Submission blocked (`409 Conflict`); order is NOT created; external payment NOT initiated.               | **Pre-payment gate.** Customer cannot proceed to payment counter or initiate UPI scan.                   | Customer UI displays modal: _"Sorry, Truffle Fries just ran out. Please adjust your cart."_                | Maximum cart age before revalidation is enforced on payment screen.                           |
| **3. Starting an Eligible Payment Hold** _(SP-07 counter hold flow)_                    | Staff/Customer requests hold `POST /orders/:id/payment-hold`.                                | Current availability of order lines; active hold count cap per context (DEC-038).              | Line items in stock; context hold cap not exceeded; order in `AwaitingPayment`. | Hold request rejected (`409 Conflict: ItemUnavailable`); order transitions to `Cancelled` or `Rejected`. | **Binding through hold duration.** Passed check guarantees stock reservation until `hold_until` expires. | Customer UI shows hold active countdown; Staff POS displays reserved ticket in hold queue.                 | Hold duration cap and manager hold extension rules (SP-07).                                   |
| **4. POS Pay-First Cart Before External Payment** _(Cashier at counter)_                | Cashier taps "Pay / Collect" `POST /staff/pos/validate-draft`.                               | Current outlet stock; master menu active status; current price snapshot.                       | All draft lines available; price matches server calculations.                   | POS UI blocks payment entry modal; highlights out-of-stock row in red.                                   | **Pre-payment gate.** Cashier cannot select Cash/EDC/UPI tender until cart is valid.                     | POS terminal rings warning chime; displays _"Item 102 (Cold Brew) is out of stock. Remove to proceed."_    | Automatic cart line purging vs. explicit cashier removal confirmation.                        |
| **5. Retrying an Interrupted POS Pay-First Operation** _(Network crash recovery)_       | Cashier retries command presenting original `Idempotency-Key`.                               | Matching idempotency key payload; existing committed order/payment state.                      | Idempotency record matches; or if uncommitted, re-validates draft availability. | If uncommitted and item now depleted: fails with `409 Conflict: ItemDepletedDuringRecovery`.             | If original request committed: returns prior `Released` order payload.                                   | Cashier terminal displays recovered receipt without re-prompting customer for payment.                     | Idempotency key TTL and failure payload retention window (**Choice 15.5**).                   |
| **6. Handling Order After Earlier Availability Check Passed** _(Kitchen cooking stage)_ | Kitchen preparation pass; KDS station mark `Ready` / `HandedOver`.                           | **Zero availability checks.** DEC-050 strictly forbids re-checking stock at kitchen release.   | Prior binding check succeeded at decision point.                                | In the rare event of physical kitchen spoilage: kitchen executes post-release cancellation (DEC-050).    | **Terminal release bound.** Kitchen ticket cannot be rejected at pass due to software stock toggles.     | Kitchen staff alerts floor manager; POS initiates formal customer concession or refund workflow.           | Physical kitchen spoilage replacement vs. concession compensation workflow (**Choice 15.1**). |

##### 2.2 Strict Invariant Prohibitions:

- **No Menu-Browse Guarantees:** A customer viewing a digital menu or a cashier building a cart in POS local storage
  does **not** reserve stock. Menu browsing emits zero database locks.
- **No "Draft" Order State in Database:** The POS cart remains entirely within browser memory until the coordinated
  payment-and-create transaction executes. Under no circumstances is a `Draft` status added to `orders.status`.

---

#### 3. Decision 15.2 — Availability Changes and the Binding-Check Rule (DEC-050)

Availability state is dynamic; menu items can be toggled inactive by the kitchen manager at any instant. DEC-050 governs
the precise operational impact across seven lifecycle stages:

```mermaid
stateDiagram-v2
    direction TB
    [*] --> Stage1 : Cart Creation (Unpersisted Draft)
    Stage1 --> Stage2 : Availability Check at Decision Point (DEC-050)

    state Stage2 {
        [*] --> CheckStock
        CheckStock --> CheckPassed : All Items Available
        CheckStock --> CheckFailed : Item Unavailable
    }

    CheckFailed --> WholeOrderRejection : Option 15.3A (Default)
    CheckFailed --> PartialItemRemoval : Option 15.3B (Open Choice)

    CheckPassed --> BindingWindow : DEC-050 Binding Guarantee

    state BindingWindow {
        [*] --> CollectPayment : External Money Handled (DEC-017)
        CollectPayment --> AtomicRelease : Atomic Coordinated Command
        AtomicRelease --> KitchenPreparation : Ticket on KDS
    }

    KitchenPreparation --> PhysicalSpoilage : Rare Kitchen Accident
    PhysicalSpoilage --> PostReleaseCancellation : SP-07 / SP-08 Resolution Path
    KitchenPreparation --> OrderHandover : Successful Completion
```

##### 3.1 Lifecycle Case Analysis:

1. **Case 1: Item Unavailable Before Staff Acceptance of Persisted Order (Dine-In QR):**
   - _Status:_ Already-persisted order eligible for staff acceptance (`orders.status = 'AwaitingStaffAcceptance'`).
     `orders.bill_id = NULL`. Zero daily order numbers allocated. Zero food cooking.
   - _Behavior:_ When staff taps "Accept", server availability check fails. Applying canonical DEC-040 whole-order
     rejection policy, the persisted order transitions irrevocably to terminal `orders.status = 'Rejected'` with
     item-specific reasons. Customer tracking UI receives machine-readable rejection payload containing unavailable item
     IDs, friendly explanation, and an optional suggested reconstructed cart. Customer reviews items and updated server
     totals before submitting a fresh new order with a new idempotency key.
2. **Case 2: Item Unavailable During Pay-First QR Order Checkout:**
   - _Status:_ In pay-first QR ordering, where an order or checkout intent exists prior to payment hold:
   - _Behavior:_ Pre-payment server availability validation is evaluated. If an item is sold out, the platform blocks
     payment initiation. If an order record was already persisted in `AwaitingPayment`, it transitions to terminal
     `Rejected` under canonical DEC-040 rules. If checkout is still an unpersisted client draft, the server returns an
     availability validation error (`409 Conflict`), leaving zero persisted database order records. In either case,
     whole-order rejection baseline applies, customer is invited to review a suggested cart omitting depleted items, and
     partial item removal remains unresolved (DEC-040 / Q-032).
3. **Case 3: Item Unavailable Before Cashier Completes POS Draft:**
   - _Status:_ POS cart is strictly a client-side draft (DEC-039); no database order row exists.
   - _Behavior:_ Pre-payment draft validation fails (`POST /staff/pos/validate-draft` returns
     `409 Conflict: ItemUnavailable`). POS counter blocks the tender dialog and displays the unavailable item to the
     cashier. **No `orders` row is created, and no order state transition to `Rejected` occurs** because the unpersisted
     draft was never an order. Cashier informs the customer and edits the local cart.
4. **Case 4: Availability Changes After Valid Pre-Check but Before External Payment Completed:**
   - _Status:_ Cashier validated draft at 14:02:00. Customer takes 90 seconds to find exact cash. At 14:02:45, kitchen
     marks item out of stock. At 14:03:30, cashier hits "Record Cash".
   - _Behavior:_ When the atomic `pay-and-create` command arrives, it re-verifies availability inside the database
     transaction. If the item was marked out of stock _before_ the transaction committed, the transaction aborts with
     `409 Conflict: ItemDepletedBeforePayment`. No order is inserted into `orders`. Physical cash in hand must be
     returned to customer or cart re-rung. External money must never be accepted for depleted food.
5. **Case 5: Availability Changes After Relevant Check Succeeded, Before Release Transition:**
   - _Status:_ Dine-in QR order accepted by staff at 19:30:00 (Check passed; table session bound). Transition to
     `Released` commits in the exact same transaction.
   - _Behavior:_ Under DEC-050, the check and release transition are atomic. A gap cannot exist. Even in workflows with
     microsecond separation, the passed check is **binding**. Kitchen stock depletion cannot retroactively abort an
     accepted order.
6. **Case 6: Availability Changes After Release, While Kitchen Preparation is Underway:**
   - _Status:_ Order in status `Released`. Daily order number assigned (e.g. `#042`). Kitchen ticket printed / on KDS.
     Chef drops the last portion of salmon on the kitchen floor.
   - _Behavior:_ Under DEC-050, this is **not** a software availability failure; it is physical kitchen non-fulfillment.
     The order **cannot** be silently converted to `Rejected`. Staff must execute a formal post-release cancellation:
     - Order transitions `Released -> Cancelled` with reason `KITCHEN_SPOILAGE`.
     - KDS ticket updates to `Cancelled`.
     - Financial liability is refunded or credited via formal manager workflow (SP-07 / SP-08).
     - If a statutory tax invoice was already issued, CA rules govern whether a Credit Note is required (Blocker B-01,
       B-09, SP-09).
7. **Case 7: Completed or Settled Order Encounters Later Fulfillment Problem:**
   - _Status:_ Order `Completed`, bill `Closed` and paid. Customer discovers missing item in takeaway bag after leaving
     counter.
   - _Behavior:_ Handled strictly under commercial customer goodwill adjustment and manager refund protocol (SP-07,
     SP-10). The completed order record is never retroactively deleted or altered.

---

#### 4. Decision 15.3 — Whole-Order Rejection versus Partial Item Removal (DEC-040, Q-032)

When an item within an unaccepted order is discovered to be unavailable, the platform must execute a deterministic
handling policy:

```mermaid
flowchart TD
    UNAV["Item in Unaccepted Order is Unavailable"] --> EVAL{"Policy Evaluation (DEC-040 / Q-032)"}

    EVAL -->|Option 15.3A: Whole-Order Rejection (Recommended Baseline)| OPT_A["Reject entire order atomically<br/>Status: Rejected<br/>Payload: Item-specific reasons + Re-order cart"]
    EVAL -->|Option 15.3B: Partial Item Removal (Open Choice)| OPT_B["Staff edits pending order lines<br/>Recalculates bill total (T)<br/>Requires Customer Confirmation"]
    EVAL -->|Option 15.3C: Rejection Baseline, Defer Partial| OPT_C["Option 15.3A for V1<br/>Partial removal evaluated for V2"]

    OPT_A --> OUT_A["Zero payment discrepancy<br/>Zero customer surprise<br/>Clean audit trail"]
    OPT_B --> OUT_B["Complex customer communication<br/>Partial refund calculation<br/>High cashier floor friction"]
```

##### 4.1 Comparative Evaluation of Alternatives:

| Evaluation Dimension            | Option 15.3A: Whole-Order Rejection (Recommended Baseline Default)                                                                                                                                                                                                                                                                     | Option 15.3B: Partial Item Removal Before Acceptance (Open Choice)                                                                                                  | Option 15.3C: Whole-Order Rejection Baseline; Defer Partial to V2                                       |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| **Mechanism**                   | Entire pending order transitions to terminal `Rejected`. API returns machine-readable item IDs that failed. Customer UI presents an optional suggested new cart omitting unavailable items for explicit customer review and confirmation.                                                                                              | Staff POS interface allows staff to strike out unavailable line, triggers backend price/tax recalculation, and puts order in `AwaitingCustomerModificationConfirm`. | Adopts Option 15.3A as strict invariant for V1 pilot; flags Option 15.3B for future architecture study. |
| **Customer Experience**         | **Predictable & Transparent:** Customer is clearly notified why original order was rejected; UI populates a suggested new cart without unavailable items. Customer explicitly reviews items and updated server-calculated totals before submitting a fresh order under a new idempotency key. No replacement order is silently placed. | **Mixed:** Customer may receive a main course without their drink or side; requires active mobile communication channel.                                            | Same as Option 15.3A.                                                                                   |
| **Staff Workload**              | **Minimal:** One-click rejection with pre-filled kitchen reason. Zero manual price renegotiations at table.                                                                                                                                                                                                                            | **High:** Staff must phone or visit table, explain missing item, ask for replacement choice, and wait for customer consent.                                         | Minimal for pilot operations.                                                                           |
| **Financial & Payment Safety**  | **Maximum:** No payments were taken (`orders.bill_id = NULL` for pending dine-in). Zero partial refunds or paise reconciliation issues.                                                                                                                                                                                                | **Dangerous if pay-first:** If money was already recorded, partial removal creates an unallocated credit requiring immediate refund or concession.                  | Maximum safety.                                                                                         |
| **Kitchen Ticket Behavior**     | **Clean:** Zero KDS tickets emitted; zero kitchen confusion.                                                                                                                                                                                                                                                                           | Requires revised KDS ticket generation; risk of kitchen cooking removed item if timing races.                                                                       | Clean and unambiguous.                                                                                  |
| **Tax & Legal Document Impact** | **Zero:** No statutory document or bill existed. Completely clean tax audit log.                                                                                                                                                                                                                                                       | If issued after bill creation, requires adjusting taxable base before document sealing.                                                                             | Zero tax exposure.                                                                                      |
| **Governance Status**           | 🟡 **Candidate Baseline Default (DEC-040)**.                                                                                                                                                                                                                                                                                           | ⚪ **Open Choice (DEC-040 / Q-032)**.                                                                                                                               | 🟡 **Recommended Operational Baseline**.                                                                |

##### 4.2 Handling Across Critical Operational Stages:

1. **Before Any External Money Received:** Option 15.3A is completely frictionless. No financial ledger entries exist;
   the order simply transitions `AwaitingStaffAcceptance -> Rejected`.
2. **After Money Received but Before Durable Order/Payment Creation:** If cashier collected cash but order creation
   fails, full cash amount must be handed back immediately, or cart re-rung with customer consent.
3. **After Payment Record Persisted (Pay-First Context):** Whole-order cancellation triggers mandatory full physical
   refund or replacement snapshot (SP-08). Partial removal would require calculating integer paise delta
   ($T_{\text{new}} - T_{\text{old}}$) and issuing partial cash/UPI refund.
4. **After Order Release / Kitchen Handover:** Handled strictly under post-release cancellation rules (SP-07, DEC-050).
5. **Before vs. After Statutory Tax Document Issued:** In accordance with Indian CGST rules (SP-09 / Blocker B-01),
   before document issuance, bill lines can be adjusted; once a statutory tax invoice is issued, any reduction in
   payable amount **requires a formal GST Credit Note**.

---

#### 5. Decision 15.4 — POS Draft-and-Pay Orchestration (DEC-039)

The countertop POS terminal represents the highest-throughput ordering node in the restaurant. Under DEC-039, the POS
cart is a local client draft. The pay-first checkout must coordinate validation, external physical payment recording,
and order release without polluting the backend database with abandoned draft rows.

##### 5.1 Six-Step Authoritative POS Orchestration Lifecycle:

```mermaid
sequenceDiagram
    autonumber
    participant Cashier as POS Cashier Terminal
    participant Engine as Fastify Order Engine
    participant DB as PostgreSQL
    participant EDC as External Card / Cash / UPI

    Note over Cashier: Step 1: Cashier prepares or edits cart in UI memory
    Cashier->>Engine: Step 2: POST /staff/pos/validate-draft (Draft Validation)
    Engine->>DB: Check catalog availability, prices & outlet pause state
    DB-->>Engine: Validation OK (Authoritative Total: 45000 paise)
    Engine-->>Cashier: 200 OK (Validated Snapshot, Hash: #v89b)

    Note over Cashier,EDC: Step 3 & 4: Initiate & Collect External Money
    Cashier->>EDC: Swipe Card on EDC / Collect Physical Cash (INR 450.00)
    EDC-->>Cashier: EDC Approval Slip Printed (Ref: #TXN-99812)

    Note over Cashier,Engine: Step 5: Coordinated Atomic Execution
    Cashier->>Engine: POST /staff/orders/pay-and-create (Idempotency-Key: #UUID-1)
    Note over Engine,DB: BEGIN TRANSACTION (SERIALIZABLE / ROW LOCK)
    Engine->>DB: Re-verify draft hash & stock availability
    Engine->>DB: INSERT INTO orders (status = 'Released', #001)
    Engine->>DB: INSERT INTO bills (status = 'Closed', T = 45000, N = 45000)
    Engine->>DB: INSERT INTO payments (method = 'card', ref = '#TXN-99812')
    Engine->>DB: INSERT INTO kds_outbox_events (ticket dispatched)
    Engine->>DB: COMMIT TRANSACTION

    Engine-->>Cashier: Step 6: 201 Created (Order #001, Bill Closed, Receipt Printed)
```

##### 5.2 Evaluation of Candidate Orchestration Models:

```mermaid
flowchart TD
    subgraph ModelA["Model 15.4A: Coordinated Atomic Command (Recommended)"]
        A1["Pre-Payment Validation (Ephemeral)"] --> A2["Collect External Money"]
        A2 --> A3["POST /pay-and-create (Atomic DB Commit)"]
        A3 --> A4["Zero abandoned DB orders; Clean recovery"]
    end

    subgraph ModelB["Model 15.4B: Durable Pre-Payment Intent Record"]
        B1["POST /orders/intent (Persists Draft row)"] --> B2["Collect External Money"]
        B2 --> B3["POST /orders/confirm-payment"]
        B3 --> B4["Requires cleanup worker for abandoned intents"]
    end
```

| Evaluation Dimension  | Model 15.4A: Ephemeral Pre-Check + Coordinated Atomic Command (Recommended)                                                                  | Model 15.4B: Durable Pre-Payment Intent Record (Logical Proposal)                                               | Model 15.4C: Asynchronous Two-Phase Staging                                                 |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| **Mechanism**         | Client validates cart ephemerally; takes physical payment; issues single atomic `POST /staff/orders/pay-and-create` with idempotency key.    | Backend creates a `payment_intents` row in DB; cashier collects money; cashier confirms intent to create order. | Order created in staging table; payment recorded; background worker promotes order to live. |
| **Database Bloat**    | **Zero:** Abandoned carts leave zero database rows. PostgreSQL stores only real commercial orders.                                           | **High:** Every customer who changes their mind at the register leaves orphaned intent rows requiring cleanup.  | High: Staging tables require constant garbage collection.                                   |
| **Crash Recovery**    | **Deterministic:** If payment was taken but command failed, cashier retries with same idempotency key, or logs unresolved receipt (DEC-049). | Complex: Must reconcile unconfirmed intent rows against external payment slips.                                 | Very complex: Risk of stalled two-phase commits during outages.                             |
| **Cashier Speed**     | **Fastest:** Single network roundtrip at moment of tender.                                                                                   | Slower: Two mandatory network hops per customer transaction.                                                    | Unacceptable latency during lunch meal rushes.                                              |
| **Governance Status** | 🟡 **Candidate Baseline Default (DEC-039)**.                                                                                                 | ⚪ Plausible architectural alternative (not approved).                                                          | 🔴 Rejected (Unnecessary complexity for V1).                                                |

---

#### 6. Decision 15.5 — External Money Received but Order Persistence Failed (DEC-049, Q-022)

The most severe operational failure mode in a counter-service restaurant is when **physical money has been collected
from the customer, but the software fails to durably persist the order or payment**.

##### 6.1 The Four Failure Classifications:

1. **Confirmed Failure (Pre-Payment):** Backend rejects draft validation (`409 Conflict`). Cashier has **not** collected
   money. Zero customer impact; cashier edits cart.
2. **Confirmed Failure (Database Aborted):** Cashier sends `POST /pay-and-create`, but backend transaction aborts (e.g.
   database disk full, foreign key constraint). Backend returns explicit `500 Internal Error`. Cashier has physical cash
   in hand, but database contains zero records.
3. **Uncertain Result (Network Timeout / Lost Response):** Cashier terminal displays spinning wheel; HTTP request times
   out after 10 seconds. The backend transaction **may or may not** have committed.
4. **Total Platform / Database Outage:** PostgreSQL or backend server crashes completely while customer stands at
   counter with payment completed.

##### 6.2 Cashier Protocol for Uncertain Outcomes:

```mermaid
flowchart TD
    START["Cashier sends POST /pay-and-create<br/>(Money in Hand / EDC Slip Printed)"] --> RESP{Server Response?}

    RESP -- "201 Created" --> SUCCESS["SUCCESS<br/>Print receipt, order cooks"]
    RESP -- "500 Error / Timeout / Dropped" --> UNCERTAIN["UNCERTAIN RESULT<br/>(Do NOT charge customer again!)"]

    UNCERTAIN --> RETRY["Step 1: Automatic / Manual Idempotent Retry<br/>(Same Idempotency-Key)"]
    RETRY --> RETRY_RESP{Retry Outcome?}

    RETRY_RESP -- "200/201 (Recovered)" --> RECOVERED["RECOVERED SUCCESSFULLY<br/>Original transaction had committed"]
    RETRY_RESP -- "Network Down / Persistent 500" --> ESCALATE["Step 2: Log Unresolved External Receipt (DEC-049)<br/>Or Fallback to Offline Emergency Log"]

    ESCALATE --> MGR_INBOX["Manager Exception Inbox (SP-08)<br/>Money accounted for; Zero orphaned funds"]
```

##### 6.3 Recovery Protocols & Roles:

###### A. The Idempotent Retry Protocol:

- If a timeout occurs, the POS terminal automatically retries the identical request presenting the **exact same
  `Idempotency-Key`**.
- If the original transaction successfully committed in PostgreSQL before the network dropped, the backend detects the
  key, bypasses creation logic, and returns the committed order and bill payload (`200 OK: RecoveredOrder`).
- The cashier terminal displays: _"Transaction recovered successfully. Order #042 created."_

###### B. Logging an Unresolved External Receipt (DEC-049 / Q-022):

- If retries fail because the database transaction genuinely aborted, but the customer already paid cash or swiped card:
- **Cashier Action:** Cashier taps "Log Unresolved Receipt" on POS. Cashier enters mandatory evidence:
  - Payment method (`cash`, `card_edc`, `upi_qr`).
  - Monetary amount (integer paise, e.g. `45000`).
  - Mandatory external reference (EDC slip RRN or UPI transaction ID).
  - Physical paper slip photo or note.
- **System Action:** Fastify backend writes an immutable row to `external_money_receipts` (or logs to audited emergency
  store). The receipt is tagged `status = 'Unresolved'`.
- **Floor Action:** Cashier immediately alerts Floor Manager. Customer is **never** asked to pay twice.

###### C. Manager Authorized Resolution Paths (SP-08 / Invariant 7):

An authorized user holding role `MANAGER` or `OWNER` accesses the Manager Exception Inbox and executes exactly one of
two mutually exclusive resolution paths:

```mermaid
flowchart LR
    UNRES["Unresolved External Receipt<br/>(DEC-049, INR 450.00 in hand)"] --> MGR{"Manager Resolution Choice<br/>(SP-08 / Invariant 7)"}

    MGR -->|Option A: Physical Cash / Card Refund| REF["Refund Path<br/>Physically return money to customer<br/>Record completed refund; mark receipt Resolved_Refunded"]
    MGR -->|Option B: Exact-Snapshot Replacement Order| REP["Replacement Order Path<br/>Create exact-snapshot replacement order<br/>Bind external receipt funds; order cooks"]

    REF -.-> AUDIT["Immutable Audit Log Emitted<br/>Actor ID, Timestamp, Reason Code, Evidence"]
    REP -.-> AUDIT
```

1. **Path A: Physical Refund:** Manager physically hands cash back to customer (or initiates external EDC reversal).
   Manager marks receipt `Resolved_Refunded`. No food is cooked. External receipt cannot fund any future order.
2. **Path B: Exact-Snapshot Replacement Order:** Manager uses the external receipt to fund a freshly created replacement
   order matching the customer's desired food. The replacement order receives its own unique daily order number at
   release. The receipt transitions to `Resolved_Replaced` and binds immutably to the replacement order ID. Under
   Invariant 7, an external receipt can fund **at most one** replacement order.

###### D. Database Outage Contingency (No DB Available):

If PostgreSQL is unreachable, the platform cannot record an in-database exception row. The cashier must follow physical
paper-and-clipboard emergency protocols:

- Staple the printed EDC slip or write the cash amount in the physical paper logbook.
- When platform connectivity is restored, the manager executes back-office reconciliation to enter the unresolved
  receipt into the platform ledger. Software must **never** claim a database record exists when the database is offline.

---

#### 7. Decision 15.6 — Idempotency, Duplicates and Uncertain Outcomes (DEC-054, Invariant 6, Q-023)

To maintain absolute financial and data integrity under high-concurrency counter operations, the platform strictly
differentiates four separate identity and deduplication constructs:

```mermaid
classDiagram
    class IdempotencyKey {
        +UUID client_generated_key
        +string request_path
        +string payload_hash
        +timestamp expires_at
        Governs: Single HTTP API Operation
    }
    class ExternalPaymentReference {
        +string method
        +string normalized_reference
        +string verification_actor
        Governs: Physical Money Transaction
    }
    class OrderIdentifier {
        +UUID id
        +string daily_order_number
        +string status
        Governs: Commercial Kitchen Contract
    }
    class ExternalReceiptRecord {
        +UUID id
        +int amount_paise
        +string resolution_status
        Governs: Financial Discrepancy Reconciliation
    }

    IdempotencyKey ..> OrderIdentifier : Idempotently Creates
    ExternalPaymentReference ..> OrderIdentifier : Satisfies Bill Gate
    ExternalReceiptRecord ..> OrderIdentifier : Funds Replacement
```

##### 7.1 Detailed Concurrency & Retry Behavior Specifications:

| Scenario / Request Pattern                                       | Backend Detection & Evaluation Mechanism                                                                  | Immediate API Response                                                                                         | State Mutation & Operational Effect                                                                                                     |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Same Request & Same Idempotency Key Retried After Timeout** | Backend matches `(outlet_id, idempotency_key)` in idempotency cache/table; verifies payload hash matches. | `200 OK` or `201 Created` with cached original response body.                                                  | **Zero mutations.** Does not create a second order; does not double-count payment; does not generate second kitchen ticket.             |
| **2. Same Key Reused with Materially Different Payload**         | Backend finds existing idempotency key, but computed request payload hash differs.                        | `422 Unprocessable Entity (IdempotencyKeyPayloadMismatch)`.                                                    | **Operation aborted.** Rejects attempt to hijack or alter an existing transaction key with new order lines.                             |
| **3. New Key Submitted While Original Request Still Unresolved** | Client sends a second payment command with a new key for the same open session or draft.                  | `409 Conflict (ConcurrentOperationInProgress)`.                                                                | **Blocked.** Serialized under context/session row-level lock. Prevents double-charging when cashier clicks twice rapidly.               |
| **4. Concurrent Payment-and-Create Requests for Same Cart**      | Two identical requests arrive within 5ms (e.g. multi-tab or network race).                                | First acquires row lock; Second receives `409 Conflict` or awaits lock and returns cached idempotent response. | Exactly one order and one bill commit. Zero duplicate charges.                                                                          |
| **5. Duplicate External Payment Reference (DEC-054)**            | Cashier enters a card RRN or UPI UTR that already exists in payments table.                               | Evaluates candidate duplicate guard: `WHERE outlet_id = :id AND method = :m AND reference = :ref`.             | If duplicate detected: rejected with `409 Conflict (DuplicatePaymentReference)`. Prevents reusing same payment slip on multiple orders. |
| **6. Lost Response Recovery**                                    | Backend committed order `#050` and bill; network severed before HTTP response returned to browser.        | Cashier terminal reconnects and polls `GET /staff/pos/orders/by-idempotency/:key`.                             | Returns committed order `#050`. POS terminal transitions smoothly from loading spinner to receipt printing.                             |
| **7. Payment Evidence Unmatched to Order**                       | External card slip exists, but no order was created and idempotency key was lost or cleared.              | Cashier logs manual receipt under DEC-049 (`POST /staff/external-receipts`).                                   | Stored in manager reconciliation queue; does not create an order until manager approves replacement.                                    |
| **8. True Second Physical Payment vs. HTTP Retry**               | Customer orders a second burger 5 minutes later; customer pays second time with card.                     | Request presents **new** idempotency key, **new** unique card transaction reference, and fresh cart payload.   | Successfully creates Order B (`#051`); records second legitimate payment. Correctly distinguished from a retry.                         |

> [!IMPORTANT] **Provisional Idempotency Retention & Architecture Review Boundaries:**
>
> - _Rule 1: Same Logical Request Retried:_ When retrying the same operation after network timeout or drop, the client
>   must reuse the original idempotency key and materially identical payload. If the result was already committed, the
>   backend returns the stored result without creating another order or applying the same physical payment twice.
> - _Rule 2: Original Operation Still Uncertain:_ If an operation times out or remains in-flight, retries and recovery
>   polling must use the original key and operation identity. The client must never launch a competing operation with a
>   new key merely because a response was delayed.
> - _Rule 3: New Replacement Order:_ After an order is rejected or cancelled, and after the customer reviews a
>   reconstructed cart and updated server-calculated prices/totals, the customer submits a brand new logical order with
>   a **new, distinct idempotency key**.
> - _Rule 4: Same Key, Different Payload:_ If an existing key is submitted with a materially different payload hash, the
>   backend rejects it with `422 Unprocessable Entity (IdempotencyKeyPayloadMismatch)`; it is never silently processed
>   as a replacement order.
> - _Rule 5: New Key Does Not Prove New Money:_ Presenting a new idempotency key does not bypass external payment
>   reference deduplication (`DEC-054`) or financial reconciliation controls (`DEC-049`, `SP-08`). Physical payment
>   evidence must be independently verified.
> - _Candidate Retention Duration:_ The proposed 24-hour retention period (Choice 15.5B) is illustrative and unapproved.
>   Architecture review must establish the definitive retention duration and expiry policy, accounting for lost
>   responses, delayed client retries, telecom/database outages, and post-restoration reconciliation of external money.
> - _Candidate Uniqueness & Storage Scope:_ The proposed outlet scope (`outlet_id, idempotency_key`) is a candidate
>   architecture direction, not an approved uniqueness or storage scope.
> - _Non-Duplication Invariant:_ The record-retention duration and key expiry behavior must strictly guarantee that an
>   expired or retired key cannot permit a delayed retry to create a duplicate order or cause the same physical payment
>   to be applied twice.
> - _Entity Separation:_ The platform strictly maintains `IdempotencyKey`, `ExternalPaymentReference`,
>   `OrderIdentifier`, and `ExternalReceiptRecord` as distinct concepts to prevent conflating network retries with
>   physical financial transactions.

> [!IMPORTANT] **DEC-054 Open Policy Boundary (Q-023):** The exact database uniqueness scope for external payment
> references remains an **open Product Owner decision**:
>
> - _Scope Option 15.6A:_ Strictly enforced unique constraint on `(outlet_id, payment_method, reference_number)`.
> - _Scope Option 15.6B:_ Permissive uniqueness scoped to
>   `(outlet_id, payment_method, reference_number, business_date)`.
> - _Scope Option 15.6C:_ Soft duplicate detection (generates high-severity cashier warning modal requiring manager
>   override).

---

#### 8. Decision 15.7 — Payment and Order Outcome Matrix

The following comprehensive matrix formalizes every permutation of availability, physical money collection, database
persistence, and kitchen dispatch:

| Row    | Availability Check | External Money Status | Durable Payment Status | Durable Order Status | Kitchen Release Outcome      | Cashier Terminal Feedback                  | Recovery / Resolution Path                            | Staff Action Required                    |
| ------ | ------------------ | --------------------- | ---------------------- | -------------------- | ---------------------------- | ------------------------------------------ | ----------------------------------------------------- | ---------------------------------------- |
| **1**  | ✅ Passed          | ❌ Not Collected      | None                   | None                 | ❌ None                      | Draft validated; ready for tender.         | Normal workflow.                                      | Proceed to collect payment.              |
| **2**  | ❌ Failed          | ❌ Not Collected      | None                   | None                 | ❌ None                      | **Error:** Item X is unavailable.          | Remove/replace item in cart.                          | Inform customer; adjust cart.            |
| **3**  | ✅ Passed          | ✅ Confirmed          | ✅ Committed           | ✅ Committed         | 🚀 **Released (#001)**       | **Success:** Order created & cooking.      | Normal completion.                                    | Hand customer receipt.                   |
| **4**  | ✅ Passed          | ✅ Confirmed          | ❌ Failed (DB Err)     | ❌ Failed (DB Err)   | ❌ None                      | **Critical:** Order failed, money taken!   | Retry with same key; if fails, Log Receipt (DEC-049). | Alert manager; do NOT re-charge!         |
| **5**  | ✅ Passed          | ❓ Uncertain          | ❓ Unknown             | ❓ Unknown           | ❓ Unknown                   | **Warning:** Connection lost. Checking...  | POS auto-polls with idempotency key.                  | Wait for recovery; do NOT re-swipe card! |
| **6**  | ✅ Passed          | ❓ Uncertain          | ✅ Committed           | ✅ Committed         | 🚀 **Released (#002)**       | **Success:** Transaction recovered!        | Idempotent recovery successful.                       | Print receipt for customer.              |
| **7**  | ✅ Passed          | ❌ Voided / Aborted   | None                   | None                 | ❌ None                      | **Notice:** Payment cancelled by user.     | Reset cart tender modal.                              | Try alternative tender method.           |
| **8**  | ❌ Failed          | ✅ Taken by Mistake   | ❌ Blocked             | ❌ Blocked           | ❌ None                      | **Severe:** Money taken for sold-out item! | Immediate physical cash return or manager credit.     | Cashier immediately refunds customer.    |
| **9**  | ✅ Passed          | ✅ Confirmed          | ✅ Committed           | ✅ Committed         | 🛑 **Post-Release Spoilage** | **Kitchen Alert:** Salmon spoiled.         | Post-release cancellation (SP-07 / SP-08).            | Manager executes refund or comp.         |
| **10** | _Any_              | ❌ Unrecorded         | ❌ Attempted           | _Any_                | ❌ None                      | **REJECTED (Zero-Money Gate Violation)**   | Gateway rejects release without payment.              | Satisfy payment gate ($N \ge T$).        |

##### Financial Notation & Legal Document Preservation:

- In accordance with SP-05 and Rule §4, all totals are computed in integer paise ($T$ = Payable Total, $N$ = Net Valid
  Payments).
- In accordance with SP-07 and SP-08, only completed refunds reduce $N$. Erroneous data-entry corrections are recorded
  as `Void`, which does not equate to a physical money return.
- If an order achieves status `Released` and its bill is marked `Closed` under statutory invoice generation, any
  subsequent cancellation or refund **must defer to CA-governed document rules (Blocker B-01, B-09, SP-09)** regarding
  Credit Note issuance.

---

#### 9. Decision 15.8 — Auditability, Concurrency & Recovery Invariants

To guarantee that the Fastify API and PostgreSQL relational database maintain zero tolerance for financial discrepancies
or ghost kitchen tickets, the platform mandates 14 structural invariants:

##### 9.1 Authoritative Security & Tenant Invariants:

1. **Server-Authoritative Price and Stock:** The client never submits line item prices, tax amounts, or availability
   booleans. The backend fetches prices and stock availability directly from the server catalog inside the transaction.
2. **Strict Multi-Tenant Scoping:** All draft validations, idempotency lookups, payment recordings, and order creation
   queries must enforce strict tenant isolation (`WHERE tenant_id = :jwt_tenant AND outlet_id = :jwt_outlet`).
   Cross-tenant operations abort with `403 Forbidden`.
3. **Canonical Persisted Status Immobility:** Persisted order statuses are strictly restricted to
   `AwaitingStaffAcceptance`, `AwaitingPayment`, `Released`, `Completed`, `Rejected`, `Expired`, and `Cancelled`.
   `Draft` is never persisted as an order status.

##### 9.2 Transactional & Concurrency Invariants:

4. **The DEC-050 Binding Check Invariant:** Availability validated at an authoritative decision point is binding through
   release. The platform **never** executes a second availability check during the release transition.
5. **Single Logical Execution & Non-Duplication Guard:** For any given idempotency key within its storage scope, the
   system executes the state transition exactly once. Duplicate requests within the retention window return the stored
   representation of the initial successful commit. Furthermore, key retirement or expiry must never permit a delayed
   retry to create a duplicate order or cause the same physical payment to be applied twice.
6. **Payload Mismatch Rejection:** If an idempotency key is presented with a request payload whose cryptographic hash
   differs from the first recorded submission, the backend rejects the request immediately with
   `422 Unprocessable Entity`.
7. **Atomic Payment-and-Create Transaction:** In POS pay-first workflows (DEC-039), the insertion of the order,
   insertion of the bill, recording of payment, allocation of the daily sequence number, and emission of the KDS outbox
   event commit in the **exact same database transaction**.
8. **Physical Reality Outside ACID:** The software explicitly recognizes that physical cash in a drawer or an EDC bank
   slip cannot be rolled back by PostgreSQL. Financial ledger recording and physical money reconciliation are decoupled
   domain processes.
9. **Zero Fictitious Payment Records:** The database must never commit a row to `payments` unless verifiable evidence of
   external payment (authorized cashier actor, payment method, integer paise amount, and reference where applicable) is
   supplied in the request.
10. **Zero Fictitious Refund Records:** The database must never commit a `refunds` record unless physical money has
    actually been returned to the customer under authorized manager credentials.
11. **Single Resolution per External Receipt (Invariant 7):** An unresolved external receipt (`DEC-049`) can be resolved
    exactly once. It can fund at most one replacement order, or be marked refunded. It can never be applied to multiple
    orders.
12. **Provenance Preservation During Recovery:** When an external receipt funds a replacement order, the replacement
    order preserves a permanent foreign key reference to the receipt ID, recording the full audit trail of the original
    incident.
13. **No Automatic Release on Outage Recovery:** When recovering from a platform or database outage, the system
    **never** automatically releases pending orders without explicit human staff review (DEC-009).
14. **Terminal Order Immutability:** An order in `Expired`, `Rejected`, or `Cancelled` is terminal. Late-arriving
    payments can never resurrect a terminal order; they must route to the manager exception inbox (SP-08).

---

#### 10. Decision 15.9 — Product Owner and Architecture Decision Matrix

The following decision matrix formalizes all substantive policy and architectural choices for SP-15:

| Decision ID     | Concise Question Requiring Resolution                                        | Plausible Alternatives                                                                                                                                                                                                                         | Recommended V1 Default                                                             | Key Trade-offs of Recommendation                                                                                                                                               | Dependencies & Blockers                                                                  | Decision Owner                       | Current Governance Status      |
| --------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------ |
| **Choice 15.1** | What rule governs availability checking across order workflows?              | **Option 15.1A:** Re-check availability at every transition, including release.<br>**Option 15.1B:** Check at decision point (accept/pre-pay/hold); check is binding through release (DEC-050).                                                | **Option 15.1B (Binding Check at Decision Point; No Second Check)**                | Eliminates catastrophic deadlocks where paid orders cannot cook; routes rare physical kitchen accidents to cancellation.                                                       | DEC-050, SP-06 (Release Gate Separation), Blocker B-08 (Cancellation/Expiry Interaction) | Architecture & Product Owner         | ⚪ **PROPOSED — NOT APPROVED** |
| **Choice 15.2** | How are orders containing unavailable items handled before acceptance?       | **Option 15.2A:** Whole-order rejection with item-specific reasons (DEC-040).<br>**Option 15.2B:** Staff partial item removal before acceptance (DEC-040 / Q-032).<br>**Option 15.2C:** Whole-order rejection baseline; defer partial removal. | **Option 15.2C (Whole-Order Rejection Baseline for V1; Defer Partial Removal)**    | Completely eliminates partial refund math and customer disappointment during pilot; provides one-tap re-order UX.                                                              | DEC-040, Q-032                                                                           | Product Owner                        | ⚪ **PROPOSED — NOT APPROVED** |
| **Choice 15.3** | What orchestration model governs the POS draft-and-pay workflow?             | **Model 15.3A:** Coordinated atomic command with ephemeral pre-check (DEC-039).<br>**Model 15.3B:** Durable pre-payment payment-intent table.<br>**Model 15.3C:** Asynchronous two-phase commit staging.                                       | **Model 15.3A (Coordinated Atomic Command with Ephemeral Pre-Check)**              | Zero database bloat from abandoned carts; fastest counter checkout speed; clean idempotency key recovery.                                                                      | DEC-039, DEC-017                                                                         | Architecture                         | ⚪ **PROPOSED — NOT APPROVED** |
| **Choice 15.4** | How are failed persistence attempts recovered when money was collected?      | **Option 15.4A:** Require immediate cashier cash refund.<br>**Option 15.4B:** Log unresolved external receipt (DEC-049) for manager resolution (refund or replacement snapshot).                                                               | **Option 15.4B (Unresolved External Receipt Logging + Manager Resolution)**        | Protects venue from cash shortages while preventing customer from being charged twice; complete auditability.                                                                  | DEC-049, Q-022, Blocker B-07, SP-08                                                      | Product Owner & Financial Operations | ⚪ **PROPOSED — NOT APPROVED** |
| **Choice 15.5** | How long are POS idempotency keys and failure payloads retained?             | **Option 15.5A:** 1 hour in-memory cache.<br>**Option 15.5B:** 24 hours persistent database storage (provisional proposal).<br>**Option 15.5C:** Business-day duration (resets at cutoff).                                                     | **Option 15.5B (Persistent Storage; 24-Hour Duration & Outlet Scope Provisional)** | Candidate architecture direction to survive crashes; definitive duration, outlet storage scope, and expiry guards require Architecture review to prevent double payments.      | DEC-039, SP-04                                                                           | Architecture & Security              | ⚪ **PROPOSED — NOT APPROVED** |
| **Choice 15.6** | What uniqueness scope governs card/UPI external payment references?          | **Scope 15.6A:** Globally unique per outlet+method (`outlet_id, method, ref`).<br>**Scope 15.6B:** Unique per business date (`outlet_id, method, ref, business_date`).<br>**Scope 15.6C:** Soft warning modal only.                            | **Scope 15.6A (Strict Unique Constraint per Outlet + Method)**                     | Eliminates accidental or fraudulent double-use of bank EDC slips across orders. (Subject to cashier workflow review).                                                          | DEC-054, Q-023, Blocker B-07                                                             | Product Owner & Security             | ⚪ **PROPOSED — NOT APPROVED** |
| **Choice 15.7** | Who holds authority to resolve unresolved external receipts?                 | **Option 15.7A:** Cashier on duty.<br>**Option 15.7B:** Manager or Owner only with mandatory reason and evidence.<br>**Option 15.7C:** Automated background matching engine.                                                                   | **Option 15.7B (Manager / Owner Role with Mandatory Audit Trail)**                 | Enforces strict dual-custody internal controls; prevents floor staff collusion or fake receipt funding.                                                                        | DEC-049, Q-022, SP-08                                                                    | Financial Operations & Legal         | ⚪ **PROPOSED — NOT APPROVED** |
| **Choice 15.8** | What customer messaging and cart behavior apply when an item is unavailable? | **Option 15.8A:** Generic error: "Order failed."<br>**Option 15.8B:** Machine-readable item unavailability payload; UI suggests new reconstructed cart for customer review and new submission (DEC-040).                                       | **Option 15.8B (Item-Specific Payload & Suggested New Cart for Review)**           | Original order is terminal `Rejected`; suggested cart requires customer review and fresh idempotency key submission; does not amend rejected order or approve partial removal. | DEC-040, Q-032                                                                           | Product Owner                        | ⚪ **PROPOSED — NOT APPROVED** |
| **Choice 15.9** | What operational protocol governs total database outage during payment?      | **Option 15.9A:** Complete halt; refuse all physical money.<br>**Option 15.9B:** Manual paper fallback log; post-outage back-office entry; zero automatic order release.                                                                       | **Option 15.9B (Manual Paper Fallback + Post-Outage Reconciliation)**              | Keeps restaurant running during telecom/cloud outages; preserves financial provenance without corrupting data.                                                                 | Blocker B-10, DEC-009, SP-12                                                             | Operations & Architecture            | ⚪ **PROPOSED — NOT APPROVED** |

---

#### 11. Testable Acceptance Scenarios

The following 27 concrete acceptance scenarios define the verification criteria for SP-15. Where behavior depends on an
unapproved policy choice, it is explicitly designated as conditional:

1. **Scenario 1: Staff Acceptance Rejects Order Containing Unavailable Item (DEC-040):**
   - _Precondition:_ Table 4 dine-in QR order 101 contains "Truffle Pasta". Chef marks "Truffle Pasta" out of stock on
     KDS. Order is in `AwaitingStaffAcceptance`.
   - _Action:_ Waiter taps "Accept Order" on handheld POS.
   - _Result:_ Backend availability validation fails. Order transitions to `Rejected`. Transaction commits zero session
     or bill bindings.
2. **Scenario 2: Whole-Order Rejection Baseline & Customer Cart Reconstruction Boundary (DEC-040, Q-032):**
   - _Precondition:_ Scenario 1 executes. Original Order 101 transitions to terminal `Rejected`.
   - _Action:_ Customer mobile browser receives API response from rejection.
   - _Result:_ Response body contains machine code `409 Conflict (ItemUnavailable)`, array
     `[{"item_id": "uuid-pasta", "name": "Truffle Pasta"}]`, and reorder guidance. The customer UI populates a suggested
     _new_ client cart omitting the unavailable pasta (this is a fresh suggested cart, NOT an amendment to rejected
     Order 101). Customer reviews updated line items and server-calculated prices/totals. No replacement order is
     silently submitted. When the customer confirms, a fresh order submission is dispatched with a new, distinct
     idempotency key, leaving Order 101 immutably `Rejected`. Partial item removal remains an unapproved open decision
     (DEC-040 / Q-032).
3. **Scenario 3: Partial Item Removal Remains Conditional on Unresolved Decision (DEC-040, Choice 15.2):**
   - _Precondition:_ Platform operating under proposed baseline Choice 15.2C (Option 15.3A baseline).
   - _Action:_ Staff attempts to issue `PATCH /staff/orders/101/lines` to strike out pasta while keeping drinks.
   - _Result:_ API returns `405 Method Not Allowed (PartialRemovalNotSupportedInV1)`. If Product Owner later approves
     Option 15.3B, endpoint recalculates $T$, snapshots taxes, and requests customer confirmation.
4. **Scenario 4: Successful Availability Validation Permits Workflow to Proceed (DEC-050):**
   - _Precondition:_ Order 102 contains items that are 100% active and in stock.
   - _Action:_ Staff taps "Accept Order".
   - _Result:_ Validation succeeds. In a single transaction, order transitions to `Released`, daily order sequence
     `#015` is allocated, table session binds, and KDS outbox event commits.
5. **Scenario 5: Successful DEC-050 Check Remains Binding Through Release:**
   - _Precondition:_ Order 103 passes availability validation during staff acceptance at 12:00:00.
   - _Action:_ Kitchen marks item out of stock at 12:00:01 while release transaction is writing outbox events.
   - _Result:_ Order 103 transitions to `Released` without obstruction. Stock depletion does not retroactively abort the
     passed check.
6. **Scenario 6: System Does Not Introduce Contradictory Second Availability Check at Release:**
   - _Precondition:_ Order 104 is in status `AwaitingPayment` under an active payment hold (SP-07).
   - _Action:_ Payment arrives satisfying $N \ge T$; release transition triggers.
   - _Result:_ System validates payment gate only ($N \ge T$). It does **not** query inventory or availability tables.
     Order releases immediately to kitchen.
7. **Scenario 7: Availability Failure During Pay-First QR Checkout (Draft vs. Persisted Order):**
   - _Precondition:_ Takeaway QR customer builds cart with "Mango Smoothie". Ingredient depletes in kitchen.
   - _Action:_ Customer taps "Proceed to Payment".
   - _Result:_ Pre-payment server check rejects request (`409 Conflict: ItemUnavailable`). If customer was on an
     unpersisted client cart, zero database rows are inserted into `orders` (no order transition occurs). If customer
     was on a persisted pre-payment order record in `AwaitingPayment`, the order transitions to terminal `Rejected`
     under DEC-040 baseline. In either case, payment screen is blocked, money collection is prevented, and UI presents a
     suggested cart omitting the smoothie for customer review.
8. **Scenario 8: POS Pay-First Uses Server-Authoritative Price and Availability (Client Draft Validation):**
   - _Precondition:_ Cashier rings 2 Coffees on POS. POS client local storage has stale price INR 100. Server catalog
     price was updated to INR 120.
   - _Action:_ Cashier taps "Pay".
   - _Result:_ Server draft validation rejects stale draft with
     `409 Conflict (PriceMismatch: Expected 24000 paise, got 20000 paise)`. Because this was an unpersisted POS client
     draft, **no database order row is created and no order status mutation occurs**. POS cart refreshes to
     server-authoritative total INR 240.00.
9. **Scenario 9: Cashier Repeats Same Pay-First Request with Same Idempotency Key:**
   - _Precondition:_ Cashier collects INR 240 cash; POS submits `POST /pay-and-create` with `Idempotency-Key: K-1`.
     Request commits Order `#020`.
   - _Action:_ Cashier accidentally double-clicks "Submit" (identical request sent with `K-1`).
   - _Result:_ Backend detects existing key `K-1`. It returns stored `201 Created` payload for Order `#020`. Database
     commits zero new orders and zero duplicate payments.
10. **Scenario 10: Client Loses Response After Backend Operation Committed:**
    - _Precondition:_ Order `#021` and payment commit successfully in PostgreSQL, but venue Wi-Fi drops before HTTP 201
      reaches POS terminal.
    - _Action:_ Wi-Fi reconnects 8 seconds later; POS terminal retries with `Idempotency-Key: K-2`.
    - _Result:_ Backend returns cached `200 OK` representation of Order `#021`. POS terminal prints receipt. Customer is
      not double-charged.
11. **Scenario 11: Client Retries While Original Operation Remains Unresolved:**
    - _Precondition:_ Request `K-3` is executing inside a long-running database transaction.
    - _Action:_ Network glitch causes client to retry `K-3` 200ms later while first query is still active.
    - _Result:_ Second request serializes on row lock or detects in-flight status; returns
      `409 Conflict (ConcurrentOperationInProgress)`. Second transaction aborts cleanly.
12. **Scenario 12: Same Idempotency Key Reused with Different Payload:**
    - _Precondition:_ Key `K-4` was used to purchase Burger and Fries.
    - _Action:_ Buggy client reuses key `K-4` for a new cart containing Pizza.
    - _Result:_ Backend computes SHA-256 payload hash, detects mismatch against original `K-4` hash, and aborts with
      `422 Unprocessable Entity (IdempotencyKeyPayloadMismatch)`.
13. **Scenario 13: Two Cashier Requests Attempt Same Logical Operation Concurrently:**
    - _Precondition:_ Two cashiers at separate terminals attempt to close and pay the exact same Table Session 5
      simultaneously.
    - _Action:_ Both terminals submit payment commands at the exact same millisecond.
    - _Result:_ PostgreSQL row-level lock on `service_contexts` or `table_sessions` serializes execution. Cashier A
      commits payment and closes session. Cashier B's transaction detects closed session and returns
      `409 Conflict (TableSessionAlreadyClosed)`.
14. **Scenario 14: External Money Received, but Order Persistence Fails:**
    - _Precondition:_ Customer swipes card on EDC terminal; slip prints for INR 500.00. Cashier hits "Confirm", but
      database throws fatal connection error.
    - _Action:_ POS retries fail.
    - _Result:_ POS terminal prompts cashier: _"Database error. Money taken. Please log unresolved receipt."_ Cashier
      logs receipt with card RRN. Receipt saved with `status = 'Unresolved'`. Customer is not charged again.
15. **Scenario 15: External Money Received, but Payment Record Fails to Persist:**
    - _Precondition:_ Order row is created, but payment insert violates foreign key or constraint.
    - _Action:_ Database transaction rolls back completely (ACID atomicity).
    - _Result:_ Order and payment both fail together. No orphaned unpaid order is left in `Released`. System prompts for
      unresolved receipt logging (DEC-049).
16. **Scenario 16: External Result is Uncertain and Not Treated as Confirmed Success:**
    - _Precondition:_ Customer taps card on standalone EDC machine; machine screen says "Network Timeout / Transaction
      Incomplete".
    - _Action:_ Cashier is unsure if money was debited from customer bank.
    - _Result:_ Cashier interface strictly prevents recording payment as `Confirmed`. Cashier must check EDC settlement
      roll or wait for bank SMS before proceeding.
17. **Scenario 17: Unresolved External Receipt Recorded Once Service Restored (DEC-049):**
    - _Precondition:_ Venue suffered 10-minute network outage during which cashier took physical cash INR 300.00.
    - _Action:_ Service restores; cashier submits `POST /staff/external-receipts` with amount 30000 paise, method
      `cash`, note _"Lunch outage cash"_.
    - _Result:_ System commits record with `status = 'Unresolved'`. Emits event `EXTERNAL_RECEIPT_LOGGED`. Visible in
      Manager Exception Inbox.
18. **Scenario 18: Manager Resolves External Receipt Using Allowed Existing Recovery Path:**
    - _Precondition:_ Receipt from Scenario 17 is pending. Customer returned requesting food.
    - _Action:_ Floor Manager selects "Create Replacement Order" in POS manager portal.
    - _Result:_ System generates fresh order `#080` in `Released`, marks receipt `status = 'Resolved_Replaced'`, links
      `order_id = #080`, and emits audit log with manager actor ID. Receipt is sealed against further reuse.
19. **Scenario 19: External Payment Reference Repeated, Behavior Conditional on DEC-054:**
    - _Precondition:_ Payment `#TXN-101` was recorded for Order 1.
    - _Action:_ Cashier attempts to record payment for Order 2 entering the exact same card RRN `#TXN-101`.
    - _Result:_ Under recommended Scope 15.6A, backend rejects command with `409 Conflict (DuplicatePaymentReference)`.
      Under Scope 15.6C (soft guard), system displays mandatory manager override dialog.
20. **Scenario 20: True Second External Payment Distinguished from HTTP Retry:**
    - _Precondition:_ Order 1 completed with card slip `#TXN-555` under key `K-10`.
    - _Action:_ Same customer orders dessert; pays with card slip `#TXN-556` under key `K-11`.
    - _Result:_ Backend validates distinct key and distinct reference. Order 2 is created and released normally.
21. **Scenario 21: Request Times Out After Successful Order Creation, Recovered Without Duplication:**
    - _Precondition:_ Cashier pay-first command times out. Backend had committed Order `#099`.
    - _Action:_ Cashier re-submits identical request with key `K-12`.
    - _Result:_ Backend returns cached representation of `#099`. Zero duplicate orders created.
22. **Scenario 22: Physical Refund Not Falsely Recorded as Completed:**
    - _Precondition:_ Cashier logged unresolved receipt for cash transaction, but customer left without taking refund.
    - _Action:_ Cashier attempts to mark receipt `Resolved_Refunded`.
    - _Result:_ System requires manager authorization PIN and explicit checkbox: _"I confirm physical cash was returned
      to customer"_. System records manager actor ID. Untruthful recording without physical refund violates
      Invariant 10.
23. **Scenario 23: Terminal or Expired Order Not Resurrected by Late Payment:**
    - _Precondition:_ Pay-first order 201 reached expiration deadline and transitioned to `Expired` (SP-04, SP-08).
    - _Action:_ Customer arrives 20 minutes later showing UPI soundbox confirmation.
    - _Result:_ System rejects direct payment binding to Order 201 (`409 Conflict: OrderTerminal`). Late money is routed
      to Manager Exception Inbox under SP-08 rules to fund a replacement order or cash refund.
24. **Scenario 24: Existing Payment-Hold and Partial-Payment Rules from SP-07 Intact:**
    - _Precondition:_ Counter order 202 is on an active payment hold (`hold_until = +180s`). Customer pays INR 200 of
      INR 500 bill.
    - _Action:_ Hold timer expires while partial payment is held.
    - _Result:_ In accordance with SP-07 and Invariant 10, order transitions to `needs_manager_resolution = true` and
      suspends auto-expiry. It is **not** silently cancelled or destroyed.
25. **Scenario 25: Existing Late-Payment and Reconciliation Rules from SP-08 Intact:**
    - _Precondition:_ Cashier encounters a mismatched external payment slip during evening day-close cash count.
    - _Action:_ Cashier initiates reconciliation under SP-08.
    - _Result:_ System evaluates derived status $N$ vs $T$; unresolved discrepancies are flagged as ledger variances. No
      statutory invoices are altered without CA credit note workflows.
26. **Scenario 26: Tenant and Outlet Isolation Maintained During Recovery:**
    - _Precondition:_ Tenant A cashier attempts to query or resolve an unresolved external receipt belonging to Tenant
      B.
    - _Action:_ Cashier sends `POST /staff/external-receipts/:tenant_b_uuid/resolve`.
    - _Result:_ Gateway validates JWT token claims and rejects request with `403 Forbidden (CrossTenantAccessDenied)`.
      Zero cross-tenant receipt data is leaked.
27. **Scenario 27: Outage Requiring Manual Fallback Handled Under Approved Policy, No Automatic Release:**
    - _Precondition:_ Complete cloud outage; Fastify API unreachable.
    - _Action:_ Outage resolves 30 minutes later; pending queue contains 15 unaccepted orders.
    - _Result:_ System does **not** auto-release the 15 orders (DEC-009). Orders remain in `AwaitingStaffAcceptance` or
      transition to `Expired` if acceptance deadlines elapsed. Kitchen prepares food only after explicit staff review.

---

#### 12. Governance, Review Sign-Off & Open Dependencies

Implementation of SP-15 remains strictly gated on multi-disciplinary stakeholder sign-offs:

##### 12.1 Summary of Pending Stakeholder Sign-Offs:

| Governance Sphere                      | Reviewer Authority           | Item / Blocker                                                                                                                                                                                                                                                                               | Current Status                    | Unlocks Upon Approval                                                                                                    |
| -------------------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| **Product Owner Decisions**            | Product Owner                | Choices 15.1, 15.2, 15.4, 15.6, 15.8 (Whole-order rejection baseline vs partial removal DEC-040 / Q-032; external receipt logging DEC-049 / Q-022 / Blocker B-07; payment reference uniqueness scope DEC-054 / Q-023 / Blocker B-07; context cancellation & expiry interaction Blocker B-08) | ⚪ **Pending Review**             | Finalization of POS checkout UX, cashier error modals, and customer out-of-stock guidance.                               |
| **Architecture & Security Review**     | System Architect / AppSec    | Choices 15.1, 15.3, 15.5, 15.6 (Binding availability check rule DEC-050; POS coordinated atomic transaction DEC-039; provisional 24h idempotency retention & outlet scope review; reference duplicate guards DEC-054 / Blocker B-07; Invariants 1–14)                                        | ⚪ **Pending Review**             | OpenAPI specifications (`docs/openapi/staff-v1.yaml`, `customer-v1.yaml`) and Fastify order engine transaction handlers. |
| **Financial Operations & Legal**       | Operations Lead / Compliance | Choices 15.4, 15.7, 15.9 (Manager dual-custody resolution, paper outage fallback log, cash-drawer reconciliation; DEC-049, Blocker B-07, B-10)                                                                                                                                               | ⚪ **Pending Review**             | Cashier training manuals, floor manager dispute SOPs, and cash-drawer variance policies.                                 |
| **Chartered Accountant & Tax Counsel** | Chartered Accountant         | Blocker B-01, B-09, SP-09 (Post-release cancellation document rules, GST Credit Note requirements for cancelled paid orders)                                                                                                                                                                 | ⚪ **Pending CA Confirmation**    | Designing statutory tax credit note workflows and financial audit ledgers.                                               |
| **Physical Schema Modeling**           | Database Lead                | Migration M05 (`orders`, `order_lines`, `external_money_receipts`, `idempotency_keys`)                                                                                                                                                                                                       | 🟡 Gated on SP-03 / SP-14 / SP-15 | Designing relational schema, composite unique constraints, and row-locking order.                                        |

---

## SP-16 — External Payment References, Merchant-Side Verification & Duplicate-Reference Controls

- **Current Status:** **PROPOSED FOR PRODUCT OWNER, FINANCE/CA, AND ARCHITECTURE/SECURITY REVIEW — NOT APPROVED**
- **Primary References:** DEC-054 (External Payment References, Merchant-Side Verification & Duplicate Guards; Retired
  DEC-062), Q-023 (Payment Reference Uniqueness Scope & Verification Evidence), Blocker B-07 (Payment Recovery,
  Reference Deduplication & Financial Exceptions), DEC-017 (V1 Payment Boundary & Manual Recording), DEC-049 (Unresolved
  External Receipt Logging & Manager Resolution; Retired DEC-064), DEC-039 (POS Draft-and-Pay Coordinated Workflow),
  SP-07 (Payment Validity, Holds, Voids & Invariants), SP-08 (Late Payments, Unallocated Receipts & Financial
  Reconciliation).
- **Established Foundations Preserved (Non-Reopenable in SP-16):**
  1. _Manual-Payment Boundary (DEC-017):_ V1 payment recording is strictly confined to manual cash, externally completed
     card EDC terminal slips manually recorded by staff, and manually verified external UPI (countertop QR / soundbox /
     UPI app confirmation). Online payment gateways, automated payment-provider callbacks/webhooks, and automated
     gateway refunds are strictly outside V1.
  2. _Customer Screenshot Insufficiency:_ A customer-provided mobile screenshot or device display alone is strictly
     insufficient proof that an external payment succeeded.
  3. _Mandatory Merchant-Side Confirmation & Attributable Evidence:_ Merchant-side verification is mandatory for
     external UPI and card-terminal/EDC transactions. Payment recording and verification actions must retain
     attributable staff-actor evidence (`recorded_by_staff_id`, `verified_by_staff_id`), and only an appropriately
     authorized staff member may perform verification. The system must not claim that a payment was verified when
     required merchant-side evidence has not been established. Whether the recording staff member and verifying staff
     member must be different people, may be the same person under defined operational conditions, or require risk-based
     separation remains an open policy decision under Choice 16.3.
  4. _Cash Independence from External References:_ Cash recording is fundamentally distinct from external-reference
     verification. Cash transactions record integer paise tendered, applied, and returned as change, but never require
     an external bank reference string.
  5. _Separation of Idempotency vs. Reference Deduplication:_ Request idempotency (governing HTTP operation replay) and
     external-payment reference deduplication (governing physical financial instruments) are distinct domain controls.
  6. _New Key Does Not Prove New Money:_ Submitting an operation with a new, distinct idempotency key does not establish
     that a new physical payment occurred, nor does it bypass reference deduplication or financial controls.
  7. _Prohibition of Silent Merging:_ An ambiguous, duplicate, or colliding receipt must never be silently merged into
     another payment, order, or bill.
  8. _Financial Invariants & SP-05 ZeroDue Gate:_ All monetary amounts are denominated in integer paise (INR × 100).
     Payment status is strictly derived from $N$ (valid received funds net of completed refunds) and $T$ (target amount
     due under SP-05). For $T > 0$, the bill is covered when $N \ge T$. When $T = 0$ and $N = 0$, the naive arithmetic
     comparison $N \ge T$ alone is strictly insufficient; explicit ZeroDue authorization evidence ($E$) is required
     under the proposed SP-05 rules. Only completed manager-authorized physical refunds reduce $N$; voids are
     administrative data corrections. Late receipts and external discrepancies route to the manager exception inbox and
     never resurrect expired or terminal orders.
  9. _Zero Canonical Status Mutations:_ No new canonical order or payment statuses are introduced. Persisted order
     statuses remain `AwaitingStaffAcceptance`, `AwaitingPayment`, `Released`, `Completed`, `Rejected`, `Expired`, and
     `Cancelled`.
- **Why It Matters:** In counter-service and dine-in operations where external physical payments (card EDC terminals and
  static UPI QR codes) are disconnected from automated bank webhooks, software integrity depends entirely on human
  recording and mechanical validation. Without rigorous duplicate-reference guards, dishonest actors or stressed
  cashiers can enter the same credit card slip or UPI transaction reference repeatedly across multiple orders, creating
  massive cash-drawer shortages and false revenue reporting. Conversely, if reference deduplication is scoped too
  rigidly or normalizes strings destructively, valid customer payments can be rejected during lunch rushes, causing
  floor gridlock. SP-16 captures the unresolved architectural, financial, and operational decisions required to govern
  external references safely.

---

### 1. Objective and Governance Status

The objective of SP-16 is to capture and formalize the unresolved rules governing external payment references,
merchant-side verification, duplicate-reference detection, and payment-evidence handling for ASSO QR ORDER V1 without
prematurely committing the platform to unverified operational policies.

**Governance Status:** **`PROPOSED FOR PRODUCT OWNER, FINANCE/CA, AND ARCHITECTURE/SECURITY REVIEW — NOT APPROVED.`**

This section is a documentation-first decision capture. It does not finalize database schemas, SQL migrations, or
production business rules. All candidate scopes, normalization heuristics, role policies, and exception workflows remain
explicitly open for multi-disciplinary review.

---

### 2. Canonical References and Scope

| Reference Anchor  | Authority & Canonical Source                               | Scope Governed in SP-16                                                                                                  |
| ----------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| **DEC-054**       | Decision Register v0.7 §7; Merged DEC-062 retired          | Mandatory card/UPI reference, merchant-side verification actor, duplicate-reference guard.                               |
| **Q-023**         | Open Questions Register (`Q-023`)                          | Proposed duplicate-reference namespace, verification evidence criteria, and normalization.                               |
| **Blocker B-07**  | Open Questions Register (`B-07`)                           | Payment exceptions, payment holds, external-money receipts, reference deduplication, and financial controls.             |
| **DEC-017**       | Decision Register v0.7 §2.1, §7                            | V1 payment methods: manual cash, manual card EDC slips, manual static UPI. Zero online gateway callbacks.                |
| **DEC-049**       | Decision Register v0.7 §7; Merged DEC-064 retired          | Cashier external-money receipt logging and manager resolution paths (SP-08).                                             |
| **DEC-039**       | Decision Register v0.7 §7; Merged DEC-020, DEC-055 retired | POS draft-and-pay coordinated workflow; client draft boundary vs. atomic payment-and-create execution.                   |
| **SP-07 / SP-08** | Next Decision Sprint SP-07 & SP-08                         | Payment validity, derived payment status ($N \ge T$), hold suspensions, late receipts, voids vs. refunds, manager inbox. |

---

### 3. Established Constraints versus Unresolved Decisions

To ensure architectural clarity, the platform strictly separates non-reopenable constraints from candidate policies
awaiting stakeholder determination:

```mermaid
flowchart TD
    subgraph Established["Established Constraints (Non-Reopenable)"]
        C1["Manual V1 Payment Boundary (DEC-017)<br/>No gateways / no automated callbacks"]
        C2["Customer Screenshot Insufficient<br/>Merchant-side confirmation mandatory"]
        C3["Paise Integer Arithmetic (Rule §4)<br/>Amounts in INR cents (paise)"]
        C4["Separate Idempotency & Reference Controls<br/>New key != New money"]
        C5["Prohibition of Silent Merging<br/>Ambiguous receipts must not auto-merge"]
    end

    subgraph Unresolved["Unresolved Decisions (SP-16 Scope)"]
        U1["Payment-Method Reference Requirements<br/>(Optional vs. mandatory per tender)"]
        U2["Duplicate Reference Scope (Q-023)<br/>(Outlet vs. Method vs. Terminal vs. Date)"]
        U3["Reference String Normalization<br/>(Whitespace, case, special characters)"]
        U4["Merchant Verification & Role Policy<br/>(Self-verification vs. Dual-custody)"]
        U5["Missing Reference Exception Workflow<br/>(Manager override vs. Hard block)"]
    end

    Established -->|Constrains| Unresolved
```

---

### 4. Reference Requirements by Payment Method

In V1, payment tender methods have fundamentally different physical and commercial characteristics. The table below
outlines the proposed reference-requirement matrix and contrasts established requirements with unresolved policy
choices:

| Payment Tender Method              | Physical Instrument & Merchant Evidence                                                             | External Reference Requirement                                                  | Candidate Identifiers & Sources                                                                      | Unresolved Policy & Failure Handling                                                                                                                                                                                               |
| ---------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Cash** (`cash`)                  | Physical currency in cash drawer. Cashier count and drawer drop.                                    | **Not Applicable.** Cash transactions do not possess external bank references.  | N/A (Cashier staff ID, amount tendered, amount applied, change returned).                            | Recording cash is an internal accounting fact. Reconciliation is governed by drawer float counts, not reference deduplication.                                                                                                     |
| **External UPI** (`upi_qr`)        | Countertop static QR code, UPI soundbox voice broadcast, or merchant UPI business app notification. | **Candidate: Mandatory Reference.** Must record external transaction reference. | 12-digit UPI UTR (Unique Transaction Reference), Bank Reference Number, or Soundbox Broadcast ID.    | **Open Choice:** What happens if the customer's payment debited but soundbox was offline and customer device displays reference? Is cashier allowed to record UTR manually, or must cashier await merchant notification? (See §7). |
| **Card EDC Terminal** (`card_edc`) | Standalone countertop bank card terminal (EDC / POS swipe machine). Printed paper slip.             | **Candidate: Mandatory Reference.** Must record bank terminal reference.        | Retrieval Reference Number (RRN), Terminal Auth Code, Batch + Invoice Number, or EDC Transaction ID. | **Open Choice:** Which EDC identifier is standard across Indian terminal acquirers (Pine Labs, Paytm, HDFC, Innoviti)? How to handle paper roll jam where slip is missing or torn? (See §6).                                       |

#### 4.1 Missing Reference, Illegible Evidence, and Uncertain Outcomes:

The platform must never conflate three distinct operational states:

1. **Missing Reference on Confirmed Merchant Receipt:** External money was genuinely confirmed received on merchant
   terminal (e.g. soundbox voice broadcast sounded or terminal displayed successful approval), but receipt paper was
   jammed/lost or the reference string was unprinted.
   - _Proposed Handling:_ Subject to unresolved Choice 16.4, an auditable exception path may permit recording with an
     explicit exception reason code (`MISSING_TERMINAL_REF`) and manager authorization PIN. Crucially, a manager PIN is
     an authorization of an auditable exception, **not** a substitute for merchant-side verification; this path cannot
     be used if merchant-side confirmation itself was absent. It must never silently populate dummy references (e.g.
     `"0000"`, `"N/A"`).
2. **Confirmed Unsuccessful Payment:** Merchant EDC terminal displays "Transaction Declined" or UPI soundbox sounds
   error tone.
   - _Proposed Handling:_ Zero payment records are created in PostgreSQL. Order remains in its current pending status or
     draft cart. Customer must provide alternative tender. A manager PIN cannot override a declined payment.
3. **Uncertain External Outcome (or Screenshot-Only Evidence):** Customer mobile display shows payment success, but
   merchant soundbox/terminal shows zero confirmation, or terminal displays "Host Timeout / Network Error".
   - _Proposed Handling:_ Cashier must **not** record payment as `Confirmed`. A customer screenshot alone is strictly
     insufficient, and manager re-authentication cannot substitute for merchant-side evidence. Cashier and customer must
     await terminal settlement roll / soundbox broadcast. If unresolved and customer leaves, cashier logs an
     `Unresolved External Receipt` under DEC-049 (SP-08) for manager reconciliation. The payment must never be marked
     verified without merchant-side evidence.

---

### 5. Candidate Uniqueness and Normalization Policies (Q-023)

Under canonical open question **Q-023**, the platform must determine the relational and temporal boundary within which
an external payment reference is considered a duplicate.

#### 5.1 Evaluation of Candidate Uniqueness Scopes:

```mermaid
flowchart TD
    subgraph Scopes["Candidate Uniqueness Scopes (Q-023)"]
        S1["Scope 16.1A: Outlet + Method + Normalized Reference<br/>(DEC-054 Baseline Proposal)"]
        S2["Scope 16.1B: Outlet + Normalized Reference<br/>(Cross-method protection)"]
        S3["Scope 16.1C: Tenant-Wide + Normalized Reference<br/>(Enterprise multi-outlet protection)"]
        S4["Scope 16.1D: Outlet + Terminal Device + Reference<br/>(Hardware-scoped protection)"]
        S5["Scope 16.1E: Business-Date Scoped<br/>(Outlet + Method + Reference + BusinessDate)"]
    end
```

| Scope Alternative                                     | Relational Definition                                                                   | Strengths                                                                                                                       | Weaknesses & Operational Risks                                                                                                      | Recommendation & Review Role                                                                 |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **Scope 16.1A: Outlet + Method + Reference**          | Unique on `(tenant_id, outlet_id, payment_method, normalized_reference)`                | Natural domain boundary; prevents card RRN colliding with identical numeric UPI UTR; robust within single venue.                | Does not prevent a cashier from accidentally entering the same reference under `card_edc` and then `upi_qr`.                        | 🟡 **Candidate Baseline Default (DEC-054)**. Requires Product Owner & Architecture sign-off. |
| **Scope 16.1B: Outlet + Reference (Cross-Method)**    | Unique on `(tenant_id, outlet_id, normalized_reference)`                                | Closes cross-method reference reuse; maximum protection against data-entry fraud at a single restaurant.                        | Risk of false positive if bank EDC RRN happens to collide with a numeric 12-digit UPI UTR.                                          | ⚪ Plausible Alternative. Requires Banking / CA review.                                      |
| **Scope 16.1C: Tenant-Wide + Method + Reference**     | Unique on `(tenant_id, payment_method, normalized_reference)`                           | Prevents cross-outlet slip re-use (e.g. dishonest staff using customer's card slip from Outlet 1 to fund an order at Outlet 2). | High risk of false collision across distant outlets using different merchant acquirer terminals with independent sequence counters. | ⚪ Requires Multi-Outlet Enterprise Review.                                                  |
| **Scope 16.1D: Outlet + Terminal/Device + Reference** | Unique on `(tenant_id, outlet_id, terminal_id, normalized_reference)`                   | Highly precise; accurately reflects that physical EDC terminals generate local sequence/invoice numbers.                        | Useless for static UPI QR codes (no terminal device exists); breaks down if terminal IDs are unmapped in POS.                       | ⚪ Incomplete for mixed tender environments.                                                 |
| **Scope 16.1E: Business-Date Scoped (Time-Limited)**  | Unique on `(tenant_id, outlet_id, payment_method, normalized_reference, business_date)` | Accommodates EDC terminals whose local invoice/batch counter cycles every 999 transactions or resets nightly.                   | Permits the exact same bank slip to be fraudulently reused 24 hours later; severely complicates delayed audit reconciliation.       | 🔴 High Financial Risk. Not recommended for V1 baseline.                                     |

#### 5.2 Reference String Normalization Heuristics:

Before checking uniqueness constraints or inserting into the database, external reference strings must be normalized.
However, destructive over-normalization risks altering identifier semantics:

- **Leading / Trailing Whitespace:** Always trimmed (`.trim()`). Mandatory invariant.
- **Internal Separators (Hyphens, Spaces, Slashes):**
  - _Candidate Heuristic 1:_ Strip all hyphens, spaces, and slashes (e.g. `"TXN-100 200/A"` $\rightarrow$
    `"TXN100200A"`).
  - _Risk:_ Some banking networks treat slashes as delimiter between batch number and transaction sequence; stripping
    may cause false collisions.
- **Letter Casing (Case Sensitivity):**
  - UPI UTRs are 100% numeric (12 digits); casing is irrelevant.
  - Card EDC references and alphanumeric bank codes:
  - _Candidate Heuristic 2:_ Convert all ASCII letters to uppercase (`.toUpperCase()`).
  - _Risk:_ Certain proprietary bank transaction hashes or base64 identifiers may theoretically be case-sensitive.
- **Zero-Padding & Numeric Normalization:**
  - _Prohibition:_ The engine must **never** strip leading zeroes (e.g. `"004912"` must NOT become `"4912"`), as leading
    zeroes are significant in card terminal sequence numbering.

> [!IMPORTANT] **Open Decision (Q-023 Normalization Rule):** Product Owner and Architecture must formally approve
> whether V1 applies **Rule N1: Strict Trim + Uppercase Only**, or **Rule N2: Aggressive Alphanumeric Stripping**
> (`[^A-Za-z0-9]`).

---

### 6. Duplicate, Reused, and Ambiguous References

When a submitted external payment reference matches an existing record in the database, the platform must execute an
unambiguous, auditable handling policy. Under no circumstances may records be silently merged or reassigned.

#### 6.1 Seven Operational Duplicate Scenarios:

```mermaid
flowchart TD
    SUBMIT["Cashier Submits Payment Reference"] --> MATCH{"Matches Existing Record in Scope?"}

    MATCH -- "No Match" --> OK["Commit Valid Payment Record"]
    MATCH -- "Exact Match Found" --> EVAL{"Evaluate Request Context"}

    EVAL -- "Same Request, Same Idempotency Key" --> RETRY["1. Idempotent Retry<br/>Return original response; zero mutations"]
    EVAL -- "Same Order, Different Idempotency Key" --> DUP_SAME_ORDER["2. Concurrent / Duplicate Attempt<br/>Serialize on lock; reject if already paid"]
    EVAL -- "Different Order, Same Scope" --> COLLISION["3. Reference Collision<br/>Reject 409 Conflict; Prevent double-counting"]
    EVAL -- "Different Outlet / Terminal" --> SCOPE_CHECK["4. Cross-Outlet Submission<br/>Evaluate against approved Q-023 scope"]
    EVAL -- "Matches Logged External Receipt (DEC-049)" --> RECONCILE["5. Unresolved Receipt Match<br/>Route to Manager Reconciliation; do not auto-bind"]
    EVAL -- "Collides with Voided / Refunded Payment" --> AUDIT_FLAG["6. Post-Void Collision<br/>Flag potential slip re-use; require Manager PIN"]
```

1. **Scenario 1: Same Logical Operation Retried (Idempotent Retry):**
   - _Context:_ Cashier submits payment for Order `#101` with reference `#REF-01` and `Idempotency-Key: K-1`. Network
     times out. Cashier re-submits identical request with `K-1`.
   - _Handling:_ In accordance with Invariant 5 and SP-15, backend returns the stored `200/201` result. This is a
     legitimate retry, not a duplicate payment reference.
2. **Scenario 2: Same Reference Submitted under New Idempotency Key for Same Order:**
   - _Context:_ Cashier submits payment with `Idempotency-Key: K-2`, then immediately clicks tender again generating
     `Idempotency-Key: K-3` with the exact same reference `#REF-01`.
   - _Handling:_ Serialized by row-level lock on the bill/order. If the first transaction committed and satisfied $N \ge
     T$, the second request is rejected with `409 Conflict (BillAlreadySettled)` or
     `409 Conflict (DuplicatePaymentReference)`. It must **never** record a second payment row.
3. **Scenario 3: Same Reference Entered for a Different Order or Bill:**
   - _Context:_ Cashier attempts to pay Order `#102` using reference `#REF-01`, which was already committed on Order
     `#101`.
   - _Handling:_ Detected by the duplicate-reference guard. Backend aborts transaction with
     `409 Conflict (DuplicatePaymentReference)`. POS displays a high-visibility modal: _"Payment reference #REF-01 was
     already applied to Order #101 on [Date/Time]. Cannot reuse payment slip."_
4. **Scenario 4: Reference Appears Across Different Outlets:**
   - _Context:_ A payment reference recorded at Downtown Outlet is entered at Uptown Outlet.
   - _Handling:_ Conditional on approved Q-023 scope. If Scope 16.1A (Outlet-level) is adopted, the payment succeeds. If
     Scope 16.1C (Tenant-level) is adopted, it is blocked as a cross-outlet duplicate.
5. **Scenario 5: Reference Matches an Unresolved External Receipt (DEC-049):**
   - _Context:_ A cashier previously logged an unresolved receipt for cash/card slip `#REF-88` during a network crash.
     Later, a cashier attempts to create a fresh order entering `#REF-88`.
   - _Handling:_ The system must **not** silently link or consume the unresolved receipt. The cashier must be prompted
     to resolve the receipt through the Manager Exception Inbox (SP-08 / Invariant 11).
6. **Scenario 6: Reference Collides with a Voided or Cancelled Payment:**
   - _Context:_ Payment on Order `#090` was voided by cashier due to clerical error. Later, reference `#REF-99` is
     entered for Order `#095`.
   - _Handling:_ A void indicates data correction, but the physical slip could still exist. The platform must treat
     voided references as active within the deduplication index to prevent a voided slip from being re-entered
     fraudulently, unless explicitly cleared by manager override.
7. **Scenario 7: Ambiguous Reference Matching Multiple Potential External Payments:**
   - _Context:_ Customer bank SMS shows truncated UTR or ambiguous reference that matches two different pending
     transactions.
   - _Handling:_ The system strictly prohibits automated guessing. The payment cannot be recorded until staff verifies
     full terminal settlement evidence or soundbox notification.

---

### 7. Merchant Verification and Staff-Control Candidates

A core tenet of ASSO QR ORDER V1 is that **customer-side evidence (e.g. mobile screenshots) is untrusted**. To ensure
internal controls and auditability, merchant-side verification evidence must be captured.

#### 7.1 Proposed Verification Data Model:

When an external payment (card or UPI) is persisted, the domain model captures an immutable audit tuple:

- `amount_paise`: Integer paise received (INR × 100).
- `payment_method`: `cash`, `card_edc`, or `upi_qr`.
- `reference_normalized`: The normalized transaction reference string (nullable only for `cash`).
- `recorded_by_staff_id`: UUID of the authenticated staff member operating the POS/cashier terminal.
- `verified_by_staff_id`: UUID of the staff member who confirmed merchant-side receipt.
- `verification_method`: Enum (`edc_printed_slip`, `soundbox_broadcast`, `merchant_app_notification`,
  `bank_portal_login`, `manager_verbal_override`).
- `verification_timestamp`: ISO 8601 UTC timestamp of external confirmation.
- `terminal_device_id`: Optional identifier of the physical EDC countertop machine.
- `exception_reason_code`: Mandatory code if normal reference or verification was bypassed under manager authority.

#### 7.2 Access Control & Verification Role Policy Options:

The project must decide the operational separation of duties between the recording cashier and the verifying staff
member:

| Policy Alternative                                               | Operating Model                                                                                                                                                                                                                                        | Security & Fraud Posture                                                                                                                             | Operational Friction                                                                                       | Governance Evaluation                                                                 |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| **Policy 16.2A: Single Cashier Self-Verification**               | The cashier operating the POS terminal may serve as both `recorded_by` and `verified_by` (`recorded_by = verified_by`).                                                                                                                                | **Low Security:** Vulnerable to rogue cashier entering fictitious UTRs or reusing personal slips to pocket cash.                                     | **Zero Friction:** Single staff member handles counter rapidly during peak lunch rushes.                   | 🟡 Practical candidate for small owner-operated venues; high risk in large venues.    |
| **Policy 16.2B: Mandatory Dual-Custody Verification**            | The staff member verifying external receipt must be a different authenticated user (`recorded_by != verified_by`), or hold role `MANAGER`.                                                                                                             | **Maximum Security:** Complete protection against single-staff collusion or falsified bank references.                                               | **High Friction:** Requires manager or second staff member to inspect every single card slip or UPI chime. | 🔴 Operationally unviable for standard quick-service counter ordering.                |
| **Policy 16.2C: Tiered / Risk-Based Verification (Recommended)** | Self-verification permitted for normal transactions up to a configurable threshold (e.g. INR 2,000.00). Transactions exceeding threshold or involving missing/duplicate references require manager PIN re-authentication (`verified_by = manager_id`). | **Balanced:** Optimizes counter throughput for 95% of orders while enforcing strict dual-custody controls on high-value transactions and exceptions. | **Minimal Friction:** Flags only high-risk anomalies for manager review.                                   | 🟡 **Recommended Operational Candidate**. Subject to Product Owner & Security review. |

#### 7.3 Data Privacy & Minimization Boundaries (Blocker B-06):

In compliance with Indian data privacy obligations and Blocker B-06:

- The system must **never** store full card Primary Account Numbers (PAN), CVVs, or bank account PINs.
- Storing full graphical screenshots of customer phones or merchant terminals in application databases is strictly
  prohibited.
- Audit evidence is restricted to structured metadata: normalized reference, masked card last-4 digits (if printed on
  EDC slip), soundbox broadcast ID, and staff actor UUIDs.

---

### 8. Cash-Specific Handling Boundaries

Cash payments are physical legal tender and do not possess external digital references. To avoid corrupting the
relational payment model, cash handling is governed by specialized domain boundaries:

```mermaid
classDiagram
    class BillSettlement {
        +int payable_total_paise (T)
        +int net_valid_payments_paise (N)
        +is_settled() bool
    }
    class CashPaymentRecord {
        +UUID payment_id
        +int amount_applied_paise
        +int amount_tendered_paise
        +int change_returned_paise
        +UUID cashier_staff_id
        +string discrepancy_reason
    }
    BillSettlement "1" -- "0..*" CashPaymentRecord : Settled By
```

#### 8.1 Distinct Accounting Quantities:

For every cash transaction, the platform distinguishes:

1. **Payable Total ($T$):** The server-authoritative payable amount in integer paise (e.g. `45000` paise = INR 450.00).
2. **Amount Tendered ($A\_{\text{tendered}}$):** The physical currency handed over by the customer (e.g. `50000` paise =
   INR 500.00).
3. **Change Returned ($C\_{\text{returned}}$):** The physical currency returned to customer ($A_{\text{tendered}} - T =
   5000$ paise = INR 50.00).
4. **Amount Applied ($N\_{\text{cash}}$):** The actual revenue applied to the bill ($A_{\text{tendered}} -
   C_{\text{returned}} = 45000$ paise).
5. **Drawer Discrepancy / Round-Off:** Any cash-drawer discrepancy must be recorded as a formal variance reason, not by
   silently modifying $T$ or altering the menu line prices.

---

### 9. Cross-Boundary Invariants & Financial Recovery

The external reference verification and duplicate-detection engine must operate in strict coordination with existing
platform invariants:

1. **The Idempotency Independence Invariant:** An HTTP request idempotency key governs the single execution of an API
   command. An external payment reference identifies a real-world financial transaction. A retry of an API call uses the
   same idempotency key; a second real payment uses a new reference.
2. **The Non-Bypass Invariant:** Generating a new idempotency key does **not** bypass the duplicate-reference
   constraint. If key `K-99` presents reference `#REF-01` which is already stored in the scope, the request is rejected
   with `409 Conflict`.
3. **The Immutability of Terminal Orders:** An external payment reference—no matter how valid, verified, or genuine—can
   **never** be bound directly to an order in status `Expired`, `Rejected`, or `Cancelled`. Late-arriving payments must
   be routed to the existing SP-08 external-receipt logging and reconciliation path (DEC-049) for manager resolution.
4. **The Non-Destructive Reconciliation Invariant:** Resolving an external receipt discrepancy (DEC-049) must never
   mutate an existing settled bill or change the historical audit log of an earlier order. When a receipt funds a
   replacement order, a brand new order and bill are generated with explicit foreign keys to the receipt record.
5. **The Net Payment Conservation Invariant:** In accordance with Rule §4 and SP-07, $N$ represents the net sum of all
   valid, non-voided external payments minus completed manager-authorized physical refunds. Erroneous data-entry voids
   do not represent physical cash movements; they zero out the mistaken record while preserving the reference in the
   audit log.
6. **Zero Fictitious References:** Staff members are strictly prohibited from entering placeholder strings (`"CASH"`,
   `"PAID"`, `"0000"`, `"NONE"`) into reference fields for card or UPI tenders.

---

### 10. Product Owner and Architecture Decision Matrix

The following decision matrix formalizes all open choices captured in SP-16:

| Decision ID     | Concise Question Requiring Resolution                                                      | Plausible Alternatives                                                                                                                                                                                                                                | Recommended V1 Default                                                              | Key Trade-offs of Recommendation                                                                                                          | Dependencies & Blockers          | Decision Owner                | Current Governance Status      |
| --------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | ----------------------------- | ------------------------------ |
| **Choice 16.1** | What uniqueness scope governs card/UPI external payment references? (Q-023)                | **Scope 16.1A:** Outlet + Method + Ref (`outlet_id, method, ref`).<br>**Scope 16.1B:** Outlet + Ref (Cross-method).<br>**Scope 16.1C:** Tenant + Method + Ref.<br>**Scope 16.1D:** Outlet + Terminal + Ref.<br>**Scope 16.1E:** Business-Date Scoped. | **Scope 16.1A (Strict Outlet + Method + Reference)**                                | High protection against slip reuse; prevents false collisions between card RRNs and UPI UTRs; localized to outlet.                        | Q-023, Blocker B-07, DEC-054     | Product Owner & Architecture  | ⚪ **PROPOSED — NOT APPROVED** |
| **Choice 16.2** | What string normalization rules apply to payment references?                               | **Rule 16.2A:** Strict whitespace trim only.<br>**Rule 16.2B:** Whitespace trim + uppercase ASCII.<br>**Rule 16.2C:** Aggressive alphanumeric stripping (`[^A-Za-z0-9]`).                                                                             | **Rule 16.2B (Whitespace Trim + Uppercase ASCII)**                                  | Eliminates casing and whitespace accidents without destructively mangling valid slashes or batch delimiters.                              | Q-023, Architecture Review       | System Architect              | ⚪ **PROPOSED — NOT APPROVED** |
| **Choice 16.3** | Who may verify external UPI/EDC merchant confirmations?                                    | **Policy 16.3A:** Single cashier self-verification.<br>**Policy 16.3B:** Mandatory dual-custody (different staff/manager).<br>**Policy 16.3C:** Tiered threshold: self-verify under threshold; manager PIN over threshold or for exceptions.          | **Policy 16.3C (Tiered / Risk-Based Verification Threshold)**                       | High counter speed for standard meal orders; rigorous dual-custody audit controls for large bills and overrides.                          | DEC-054, Security & Fraud Review | Product Owner & Security Lead | ⚪ **PROPOSED — NOT APPROVED** |
| **Choice 16.4** | How are missing or illegible EDC/UPI references handled when merchant confirmation exists? | **Option 16.4A:** Hard block; tender prohibited without valid reference.<br>**Option 16.4B:** Manager PIN override with mandatory exception reason code (`MISSING_TERMINAL_REF`) permitted only when merchant-side receipt was confirmed.             | **Option 16.4B (Manager PIN Override + Reason Logging; No Waiver of Verification)** | Prevents counter gridlock during printer paper jams when merchant confirmation is present; cannot be used to waive merchant verification. | DEC-054, Operations SOP          | Operations Lead & Compliance  | ⚪ **PROPOSED — NOT APPROVED** |
| **Choice 16.5** | How long are duplicate-reference constraints enforced?                                     | **Duration 16.5A:** Permanent immutable unique index.<br>**Duration 16.5B:** Rolling business-date window (e.g. 30 days).<br>**Duration 16.5C:** Single business day (resets at 04:00 cutoff).                                                        | **Duration 16.5A (Permanent Immutable Relational Constraint)**                      | Absolute protection against historical slip reuse; permanent financial auditability for tax authorities.                                  | Q-023, Architecture & CA Review  | Database Lead & CA            | ⚪ **PROPOSED — NOT APPROVED** |

---

### 11. Testable Acceptance Scenarios

The following 15 testable acceptance scenarios define the verification criteria for SP-16. Where behavior depends on an
unapproved policy choice, it is explicitly designated as conditional:

1. **Scenario 1: Unverified Customer Screenshot Submitted Without Merchant Confirmation:**
   - _Precondition:_ Dine-in QR customer presents mobile phone display showing "UPI Successful to ASSO Restaurant INR
     650.00". Merchant UPI soundbox has not chimed, and merchant business app shows zero incoming notifications.
   - _Action:_ Cashier attempts to record UPI payment entering reference from customer screen without merchant-side
     confirmation.
   - _Expected Safety Property:_ A customer screenshot alone is strictly insufficient proof of external payment. The
     platform requires verified merchant-side confirmation (`verification_method`). If merchant-side confirmation is
     absent, completion is blocked. A manager PIN or override cannot substitute for merchant-side confirmation; the
     transaction must route to SP-08 uncertain outcome/unresolved receipt handling if the guest departs.
2. **Scenario 2: UPI Payment Recorded with Complete Merchant-Side Evidence:**
   - _Precondition:_ Countertop soundbox announces: _"Received INR 450 on Paytm UPI"_.
   - _Action:_ Cashier enters 12-digit UPI UTR `#123456789012`, selects `soundbox_broadcast`, and submits tender.
   - _Expected Safety Property:_ System records external reference and merchant confirmation evidence with actor
     attribution (`recorded_by_staff_id`, `verified_by_staff_id`). For $T > 0$, when valid payments cover the bill ($N
     \ge T$), the bill transitions to `Settled`. (Self-verification vs dual-custody attribution remains governed by
     unresolved Choice 16.3).
3. **Scenario 3: Card EDC Terminal Payment Recorded with Printed Receipt Slip:**
   - _Precondition:_ Countertop EDC machine approves transaction and prints paper slip with RRN `#9988776655`.
   - _Action:_ Cashier enters card tender with RRN `#9988776655` and EDC approval code `#AUTH-42`.
   - _Expected Safety Property:_ Payment commits with merchant-side evidence
     (`verification_method = 'edc_printed_slip'`). The reference is indexed against duplicate reuse within the
     deduplication scope.
4. **Scenario 4: Required External Payment Reference is Missing Despite Confirmed Terminal Receipt:**
   - _Precondition:_ EDC machine screen displays "APPROVED / AUTH 883912", confirming payment receipt, but runs out of
     paper roll before printing the transaction RRN slip.
   - _Action:_ Cashier attempts to submit card payment leaving reference field blank.
   - _Expected Safety Property:_ Missing reference on card/UPI tender is rejected by default. Under candidate Choice
     16.4B, where merchant-side approval was verified, an auditable manager PIN override with mandatory reason code
     `MISSING_TERMINAL_REF` is evaluated. Crucially, this exception cannot waive merchant verification itself; if the
     terminal did not confirm success, the transaction cannot be recorded as completed. (Choice 16.4A hard-block remains
     an open alternative).
5. **Scenario 5: Idempotent Request Retried After Network Timeout:**
   - _Precondition:_ Payment command for Order `#101` with reference `#REF-777` commits in database, but POS Wi-Fi drops
     before HTTP response reaches browser.
   - _Action:_ POS terminal reconnects and automatically retries identical request with same `Idempotency-Key: K-50` and
     identical reference `#REF-777`.
   - _Expected Safety Property:_ Same logical operation retried under the same key returns the cached original result.
     Duplicate reference guard is not triggered; zero duplicate payments or orders are committed.
6. **Scenario 6: Same Reference Submitted Under New Idempotency Key for Same Payment:**
   - _Precondition:_ Payment for Order `#101` was already committed using reference `#REF-888` under key `K-60`.
   - _Action:_ Cashier terminal sends a new payment request for Order `#101` using a brand new key `K-61` but presenting
     the same reference `#REF-888`.
   - _Expected Safety Property:_ A new idempotency key does not authorize duplicate recording of physical money. The
     request is rejected as a duplicate reference or because the bill is already settled.
7. **Scenario 7: Same Reference Entered for a Different Order in Same Deduplication Scope:**
   - _Precondition:_ Card slip `#TXN-900` was recorded and settled on Order `#101` at 13:00.
   - _Action:_ At 13:15, a cashier enters card slip `#TXN-900` on Order `#102` at the same outlet.
   - _Expected Safety Property:_ Duplicate reference collision is detected within the deduplication scope and rejected
     (`409 Conflict`). Payment slips cannot be reused across multiple orders.
8. **Scenario 8: References Differ Only by Leading/Trailing Whitespace or Lowercase ASCII:**
   - _Precondition:_ Reference `"  rrn-44321  "` is stored in database as normalized string.
   - _Action:_ Cashier enters `"RRN-44321"` (without spaces) or `"rrn-44321"` on a second order.
   - _Expected Safety Property:_ Collisions cannot be bypassed through trivial whitespace padding or casing variations.
     (Candidate normalization Rule 16.2B trim + uppercase is proposed; exact string normalization rules remain governed
     by unresolved Choice 16.2).
9. **Scenario 9: Identical Reference Appears at Two Different Outlets (Scope Evaluation):**
   - _Precondition:_ Reference `#EDC-112233` is recorded at Outlet A (Downtown).
   - _Action:_ Reference `#EDC-112233` is submitted for an order at Outlet B (Uptown) under the same business tenant.
   - _Expected Safety Property:_ System behaves deterministically according to the approved uniqueness scope. (Under
     candidate Scope 16.1A outlet-level, it succeeds; under candidate Scope 16.1C tenant-level, it is rejected. Final
     behavior remains an open Product Owner / Architecture decision under Choice 16.1 / Q-023).
10. **Scenario 10: Cashier Attempts Self-Verification When Policy Prohibits It:**
    - _Precondition:_ System operating under an approved verification role policy (Choice 16.3) that restricts
      self-verification (e.g. dual-custody Policy 16.2B or high-value threshold Policy 16.2C).
    - _Action:_ Cashier attempts to record and self-verify a high-value card payment (`recorded_by = verified_by`) where
      the policy requires distinct-person verification.
    - _Expected Safety Property:_ The system enforces applicable authorization checks; a payment action cannot be
      committed by an unauthorized actor. Submission is rejected unless authorized by a distinct verifying staff member
      or manager PIN. (Crucially, mandatory dual-custody is not an established invariant; the exact separation-of-duties
      policy and thresholds remain an open proposal under Choice 16.3).
11. **Scenario 11: Delayed Receipt Arrives for Expired or Terminal Order (SP-08 Reconciliation):**
    - _Precondition:_ Customer's pay-first QR order reached deadline and transitioned to terminal `Expired`.
    - _Action:_ Customer arrives 15 minutes later showing verified UPI payment with UTR `#UPI-990011`.
    - _Expected Safety Property:_ An external payment can never resurrect an expired or terminal order. The transaction
      is logged through the existing SP-08 external-receipt logging and reconciliation path (DEC-049) for manager
      resolution (replacement order or physical refund).
12. **Scenario 12: Ambiguous Receipt Matches Multiple Possible Open Bills:**
    - _Precondition:_ Two tables both ordered bills totaling exactly INR 850.00. A single soundbox chime announces:
      _"Received INR 850"_, but UTR is not yet visible in merchant notifications.
    - _Action:_ Cashier attempts to guess and attach payment to Table 3.
    - _Expected Safety Property:_ Ambiguous receipts must never be silently assigned or merged. Staff must verify
      distinct transaction evidence before attaching payment.
13. **Scenario 13: Physical Refund or Void Attempted with Duplicate Reference:**
    - _Precondition:_ Cashier recorded payment with reference `#CARD-77`. Cashier subsequently voided the payment due to
      clerical entry error.
    - _Action:_ Cashier attempts to re-enter `#CARD-77` on the corrected bill.
    - _Expected Safety Property:_ Void records preserve the reference in audit history. The system prevents unverified
      re-use of voided slips, requiring an auditable manager override path if re-tender of the same physical slip is
      permitted.
14. **Scenario 14: Reference Collision Must Not Silently Merge Records or Alter Settled Bill:**
    - _Precondition:_ Order `#105` is settled and closed. A rogue or buggy client sends a payment payload for Order
      `#106` matching Order `#105`'s reference.
    - _Action:_ Engine processes request for Order `#106`.
    - _Expected Safety Property:_ Reference collision must never silently merge Order `#106` into Order `#105` or alter
      Order `#105`'s bill total ($T$) or recorded payments ($N$). The second transaction must be rejected.
15. **Scenario 15: Uncertain Outcome After Network Failure Retried Under Original Idempotency Key:**
    - _Precondition:_ Cashier hits "Tender Card", terminal spins, local router crashes. It is uncertain whether the
      Fastify API committed the order.
    - _Action:_ Cashier re-establishes connectivity and clicks "Retry Payment" reusing the original
      `Idempotency-Key: K-88` and identical payload.
    - _Expected Safety Property:_ Uncertain outcomes are recovered using the original operation identity. If already
      committed, the stored response is returned; if not, it executes cleanly without double-charging or creating
      duplicate reference entries.

---

### 12. Dependencies and Review/Sign-Off Requirements

Implementation of SP-16 remains strictly blocked pending multi-disciplinary stakeholder sign-offs:

##### 12.1 Summary of Pending Stakeholder Sign-Offs:

| Governance Sphere                      | Reviewer Authority               | Item / Blocker                                                                                                                                               | Current Status                    | Unlocks Upon Approval                                                                                               |
| -------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| **Product Owner Decisions**            | Product Owner                    | Choices 16.1, 16.3, 16.4 (Duplicate-reference scope Q-023, verification tiering policy DEC-054, missing reference cashier SOP, Blocker B-07)                 | ⚪ **Pending Review**             | Finalization of POS cashier tender screen, error modals, and soundbox operational SOPs.                             |
| **System Architecture & AppSec**       | System Architect / Security Lead | Choices 16.1, 16.2, 16.5 (Relational uniqueness index scope, string normalization heuristics, permanent vs rolling retention, Invariants 1–6)                | ⚪ **Pending Review**             | OpenAPI contracts (`staff-v1.yaml`), database constraint definitions, and Fastify payment module adapters.          |
| **Financial Operations & Legal**       | Operations Lead / Compliance     | Choices 16.3, 16.4 (Cashier self-verification limits, dual-custody thresholds, cash float reconciliation, Blocker B-06 privacy minimization)                 | ⚪ **Pending Review**             | Cashier training curriculum, restaurant manager audit procedures, and cash-drawer shortage policies.                |
| **Chartered Accountant & Tax Counsel** | Chartered Accountant             | Blocker B-01, B-09, SP-09 (Statutory audit trail of external references, tax document cross-referencing, credit note linkages for duplicate payment refunds) | ⚪ **Pending CA Confirmation**    | Designing statutory financial ledgers, day-close settlement reports, and GST audit logs.                            |
| **Physical Schema Modeling**           | Database Lead                    | Migration M05 (Payment records, reference deduplication index structures, external receipt logging)                                                          | 🟡 Gated on SP-03 / SP-15 / SP-16 | Implementing relational schemas, composite partial unique indexes, and concurrency locks after governance approval. |

---

## SP-17 — Business-Day Close, Financial Reconciliation & Exception Carry-Forward

**Sprint:** SP-17 — Business-Day Close, Financial Reconciliation & Exception Carry-Forward  
**Governance status:** **PROPOSED FOR PRODUCT OWNER, FINANCE/CA, AND ARCHITECTURE/SECURITY REVIEW — NOT APPROVED**  
**Sprint Focus:** Establishing the boundary between business-day financial closing, operational closing, financial
reconciliation, and the auditable carry-forward of unresolved financial exceptions for ASSO QR ORDER V1.  
**Execution Boundary:** Documentation-only decision capture. No application code, schemas, SQL, migrations, database
objects, endpoints, or infrastructure are implemented.

---

### 1. Objective and Problem Statement

In restaurant operations under ASSO QR ORDER V1, an outlet concludes its operational and trading day at an established
time (governed by the candidate outlet-local business date and proposed 04:00 cutoff in SP-04). At this boundary, the
outlet must perform an operational and financial business-day close to reconcile recorded cash, external card slips, and
verified UPI transactions against recorded orders and bills.

However, real-world dining operations inevitably encounter edge cases and unresolved financial items at close time, such
as:

1. Outstanding orders where payment outcome remains unconfirmed or delayed.
2. Unallocated or ambiguous external receipts (e.g., UPI notifications or card slips not yet matched to a bill under
   SP-08 / DEC-049).
3. Incomplete refund authorizations or pending payment voids under SP-07.
4. Payment reference collisions or duplicate-reference investigations under SP-16.
5. Incomplete write-off authorizations for customer walkouts under SP-10.
6. Cash float discrepancies or unverified external payments.
7. Active dine-in table sessions or Open bills spanning past the cutoff.

The central governance dilemma for ASSO QR ORDER V1 is:

- **Strict Financial Close:** Must an outlet's financial day close be strictly **blocked** until every single financial
  exception, pending verification, and unallocated receipt is fully resolved and balanced?
- **Audited Operational Close with Carry-Forward:** Or may an explicitly authorized operator perform an **operational
  close** that carries unresolved financial exceptions forward into subsequent business dates under auditable,
  non-mutating provenance controls?
- **Hybrid Close:** Or should specific critical exceptions (such as active cash drawer discrepancies or pending refunds)
  block close, while defined low-risk exceptions (such as unallocated external receipts awaiting customer contact) carry
  forward under managerial review?

This decision specification formalizes the trade-offs, financial invariants, candidate exception classifications,
carry-forward provenance requirements, post-close reconciliation procedures, and concurrency rules without selecting or
approving any policy in advance of Product Owner, Finance/CA, and Architecture sign-off.

---

### 2. Canonical References and Established Baseline Constraints

This sprint anchors directly to established baseline rules and existing proposed decision sprints:

- **SP-03:** Bill and dine-in session lifecycle, atomic bill binding, and closure constraints.
- **SP-04:** Outlet-local business date, IANA timezone interpretation, and the candidate 04:00 cutoff (pending Product
  Owner decision).
- **SP-05:** Financial totals formula ($T = \sum \text{ActiveItems} + \text{Taxes} + \text{Charges} - \text{Discounts}
  \pm \text{Roundoff}$), net valid received funds $N = \sum \text{ValidPayments} - \sum \text{CompletedRefunds}$, and
  the explicit ZeroDue authorization evidence requirement ($E$).
- **SP-07:** Payment voids as non-financial administrative data corrections, completed refunds as reductions of $N$, and
  partial-payment manager resolution flags (`needs_manager_resolution`).
- **SP-08:** Late payment receipts, unallocated external receipts, the SP-08 external-receipt logging and reconciliation
  path (DEC-049), and terminal order immutability.
- **SP-09:** Financial-document issuance boundaries, credit note linkages, and statutory tax numbering gating (Blocker
  B-01, B-09).
- **SP-10:** Walkout write-off invariant ($\text{written\_off\_amount} = T - N$), session closure vs. bill write-off
  separation, and manager authorization framework.
- **SP-15:** POS draft-and-pay coordination, item availability revalidation, and external-money recovery safeguards.
- **SP-16:** External payment reference deduplication, merchant-side verification, duplicate-reference investigation
  holds, and cashier attribution.
- **DEC-017:** Supported V1 payment methods (cash, manual card terminal slips, manually verified static UPI; automated
  gateways/refunds excluded from V1).
- **DEC-039:** POS draft and external-payment coordination.
- **DEC-049:** Unresolved external receipt logging and manager resolution.
- **Blocker B-07:** Payment recovery, reference handling, and financial exception governance.

#### A. Payment and Settlement Boundaries (Preserved Baseline Rules)

1. **V1 Manual Boundary:** Payment recording in V1 is strictly manual: cash entered into POS, card authorization codes
   entered from external EDC terminals, and UPI references verified from soundbox/merchant apps. Automated payment
   gateways, webhook ingestion, and programmatic refund execution remain strictly excluded from V1.
2. **Refunds vs. Voids:** Only _completed physical refunds_ reduce net valid received funds ($N$). Payment voids are
   strictly pre-settlement administrative corrections of erroneous data entry; a void does not represent or trigger a
   physical money transfer.
3. **ZeroDue Settlement Gate:** Under SP-05, settlement requires valid evidence. In the edge case where target due $T =
   0$ and received funds $N = 0$, the mathematical inequality $N \ge T$ ($0 \ge 0$) is satisfied trivially, but **does
   not authorize settlement** without explicit ZeroDue authorization evidence ($E$) recorded by an authorized actor or
   system rule.
4. **No Fictitious Settlement:** A day close (whether operational or financial) must never silently alter a payment's
   validity, fabricate receipt or payment records, or convert an uncertain/unverified payment into a verified payment to
   force a zero balance.
5. **Terminal Order Immutability:** A late-arriving payment or post-close discovery must never resurrect, alter, or
   reopen an expired, rejected, cancelled, or otherwise terminal order.
6. **Receipt Provenance:** An external receipt that cannot be confidently linked to an active obligation must follow the
   SP-08 / DEC-049 unallocated receipt path and remain an unresolved exception; it must never be arbitrarily credited to
   an unrelated open bill.
7. **Settled Bills Are Immutable:** A settled or closed bill must not be silently edited, discounted, or adjusted during
   or after day close to make cash or shift totals match.
8. **Write-off Invariant:** Walkout write-offs under SP-10 preserve the original gross bill total ($G$) and taxable
   base; the written-off amount is strictly $\text{written\_off\_amount} = T - N$. Tax adjustments or write-down relief
   remain dependent on CA confirmation (B-01 / SP-09).

#### B. Session and Business-Day Boundaries (Preserved Baseline Rules)

1. **Session Lifecycle Independence:** A dine-in table session and its bound bill are governed strictly by SP-03 and
   SP-10 lifecycle states. Initiating or completing a business-day close does **not** automatically close, terminate, or
   void an active table session or an Open bill.
2. **Day Close Is Not Bill Settlement:** Business-day close is an outlet-level operational and financial accounting
   control. It is fundamentally distinct from order completion, bill settlement ($N \ge T$ or ZeroDue $E$), bill
   closure, or table session vacancy.
3. **Business-Date Cutoff Is Open:** SP-04's proposed 04:00 outlet-local business-date cutoff remains a candidate
   proposal pending Product Owner approval. SP-17 does not finalize this cutoff.
4. **Business Date vs. Wall-Clock Close Time:** The business date assigned to transactions (under the approved cutoff
   rule) must be kept distinct from the actual wall-clock timestamp at which an operator executes the close procedure.
5. **Timezone Anchor:** The outlet's registered IANA timezone (e.g., `Asia/Kolkata`) is the sole candidate basis for
   evaluating business-date transitions.

---

### 3. Primary Architectural Decision: Strict Close vs. Controlled Operational Close

The core architectural choice governs how the system behaves when an operator attempts to close the business day while
financial exceptions remain open.

```
+--------------------------------------------------------------------------------------------------+
|                                    BUSINESS-DAY CLOSE ATTEMPT                                    |
|                               (At or after business-date cutoff)                                 |
+--------------------------------------------------------------------------------------------------+
                                                  |
                    +-----------------------------+-----------------------------+
                    |                                                           |
                    v                                                           v
       [Option 17.1A: Strict Close]                             [Option 17.1B: Audited Carry-Forward]
                    |                                                           |
     Are any exceptions unresolved?                               Are any exceptions unresolved?
                    |                                                           |
          +---------+---------+                                       +---------+---------+
          |                   |                                       |                   |
         YES                  NO                                     YES                  NO
          |                   |                                       |                   |
          v                   v                                       v                   v
     [BLOCK CLOSE]     [EXECUTE CLOSE]                        [REQUIRE AUDITED     [EXECUTE CLOSE]
  Staff must resolve    Financial day                          CARRY-FORWARD]       Balanced close
  all items before      sealed & balanced                     Operator reviews      recorded
  close can succeed                                           exceptions, records
                                                              carry-forward reason;
                                                              exceptions persist into
                                                              next business day
```

#### Option 17.1A — Strict Financial Close

Under this policy, the system strictly forbids completion of the business-day close if any policy-defined financial
exception exists for that business date.

- **Mechanics:** When the close command is invoked, the system executes an exhaustive validation query. If any
  unverified payments, unallocated receipts, pending refunds, unresolved reference collisions, open write-off requests,
  or cash shortages exist, the operation fails with a structured error detailing every blocking item.
- **Advantages:**
  - Guarantees that every closed business day is mathematically sealed, fully verified, and zero-discrepancy at the
    moment of closure.
  - Simplifies financial ledgering and reporting: no multi-day open items or carry-forward ledgers.
  - Aligns with traditional conservative accounting where daily cash drawers and merchant settlements must balance
    before staff depart.
- **Operational Consequences & Failure Modes:**
  - If a customer leaves while an EDC card payment is in an uncertain state, or if a UPI reference is under dispute with
    a bank, night-shift staff cannot complete day close.
  - Staff may be strongly incentivized to apply fraudulent or artificial resolutions (e.g., faking a cash receipt,
    executing an unapproved void, or marking an unverified payment verified) simply to bypass the block and end their
    shift.
  - Shift turnover and morning-shift opening may be blocked if the previous night's close was locked by an unresolvable
    bank delay.

#### Option 17.1B — Audited Operational Close with Carry-Forward

Under this policy, an appropriately authorized operator (e.g., Restaurant Manager) is permitted to conclude the day's
operational trading and generate an **Operational Day Close**, while explicitly carrying unresolved exceptions forward
into the next business date under strict auditable controls.

- **Mechanics:** The close operation detects unresolved items, presents them in an **Exception Review Summary**, and
  requires the manager to confirm the carry-forward with an auditable justification. The operational close is committed,
  but all outstanding exceptions retain their original transaction identity, business date, and unresolved state.
- **Mandatory Safeguards (Candidate Non-Negotiables):**
  1. _Auditable Close Record:_ The close event captures the acting manager ID, timestamp, exact list of carried-forward
     exception IDs, total uncertain monetary exposure, and recorded reason.
  2. _Immutable Provenance:_ Carried-forward exceptions preserve their original business date, order/bill linkage,
     payment method, and reference. They are **never** silently re-dated or converted into next-day revenue.
  3. _Operational vs. Financial Separation:_ The system produces an _Operational Close Report_ (reflecting verified
     transactions and active exceptions) but flags the business day as _Provisionally Closed / Pending Financial
     Reconciliation_.
  4. _Next-Day Visibility:_ Outstanding carried-forward items are immediately visible on the morning manager's
     reconciliation dashboard with aging indicators.
  5. _No Fictitious Settlement:_ Carry-forward does not satisfy bill payment, release pending release gates, or convert
     unverified payments into verified funds.
- **Advantages:**
  - Prevents operational deadlocks during shift changes and avoids holding store staff hostage to third-party banking
    delays.
  - Removes the operational incentive for staff to falsify records or force artificial balances.
  - Provides total transparency into unresolved financial risk across business days.
- **Operational Consequences:**
  - Requires more sophisticated accounting workflows to track cross-day reconciliations and prior-period adjustments.
  - Requires explicit Finance/CA agreement on how financial reports represent provisionally closed days.

#### Option 17.1C — Hybrid, Risk-Based Close

Under this policy, exceptions are divided into **Hard Blocking Exceptions** (which strictly prevent day close under all
circumstances) and **Carry-Forward Eligible Exceptions** (which may be carried forward with manager authorization).

- **Candidate Classification Framework (Illustrative, Non-Approved):**
  - _Hard Blockers:_ Physical cash drawer shortages exceeding policy thresholds; pending in-store physical refund
    payouts; active draft orders currently being rung up by cashiers.
  - _Carry-Forward Eligible:_ Unallocated UPI soundbox receipts without an in-store claimant; external card payments
    awaiting bank processor settlement confirmation; write-off requests pending general manager review.
- **Advantages:** Balances cash-in-hand accountability with operational flexibility for third-party electronic
  discrepancies.
- **Trade-offs:** Requires complex, highly subjective policy definitions from Product Owner and Finance/CA regarding
  exact thresholds and category assignments.

---

### 4. Candidate Financial Exception Matrix

The table below catalogs every known category of financial exception that could be active when an outlet attempts
business-day close. For each category, it specifies the inviolable financial invariant, candidate treatments under
Options 17.1A/B/C, the governing authority, and cross-sprint dependencies.

| #        | Exception Category                                                                  | Inviolable System Invariant                                                                                                                             | Candidate Close Treatment(s)                                                                                                                                                                                                                      | Deciding Authority           | Cross-Sprint Dependencies                                  |
| -------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ---------------------------------------------------------- |
| **E-01** | **`AwaitingPayment` Order with Uncertain Payment Outcome**                          | An order cannot enter preparation/fulfillment without valid payment or approved deferred-payment policy. An order cannot be silently cancelled or paid. | **Option A:** Hard block until cashier confirms payment or voids/cancels order.<br>**Option B:** Order cancelled/expired via timeout; payment search continues.<br>**Option C:** Order state frozen; carried forward as pending verification.     | Product Owner + Operations   | SP-07 (Holds), SP-15 (Draft-and-Pay), DEC-039              |
| **E-02** | **Expired / Terminal Order with Delayed / Uncertain External Payment**              | A late payment cannot resurrect a terminal order (SP-08). Received funds must be accounted for as unallocated or customer liability.                    | **Option A:** Hard block until funds are refunded or matched to an unallocated liability record.<br>**Option B:** Carried forward into SP-08 reconciliation queue with original date/order provenance.                                            | Finance/CA + Product Owner   | SP-08 (Late Payments), DEC-049, Blocker B-07               |
| **E-03** | **Unresolved External Receipt (e.g., Unmatched UPI Soundbox Alert)**                | External funds cannot be absorbed into restaurant revenue without an identified obligation, nor discarded.                                              | **Option A:** Hard block until cashier matches receipt or records manual refund.<br>**Option B:** Carried forward into Unallocated Receipts Ledger under original business date.                                                                  | Finance/CA                   | SP-08 (Unallocated Receipts), DEC-049, Blocker B-07        |
| **E-04** | **Unallocated Receipt Unlinkable to Any Order/Bill**                                | Unallocated receipts remain a balance-sheet liability (customer deposit/unclaimed property) until resolved or refunded (SP-08).                         | **Option A:** Hard block day close.<br>**Option B:** Carried forward as an open liability item with full audit logging; does not affect day's revenue total.                                                                                      | Finance/CA                   | SP-08, SP-09, CA Gaps (KG-04, KG-05)                       |
| **E-05** | **Partial Payment with Outstanding Balance ($0 < N < T$)**                          | Partial payment does not release settlement gates. Bill remains Open or requires explicit closure authorization.                                        | **Option A:** Hard block until balance is paid in full or write-off approved.<br>**Option B:** If dine-in session is still active, bill carries forward as Open under SP-03; if table vacated, requires SP-10 write-off or manager carry-forward. | Product Owner + Finance/CA   | SP-03 (Bill Lifecycle), SP-05 (Totals), SP-10 (Write-offs) |
| **E-06** | **Payment Reference Collision / Duplicate Reference Investigation**                 | A single external payment reference cannot be claimed by two distinct bills without investigation (SP-16). Second payment remains unverified.           | **Option A:** Hard block day close until manager resolves reference collision.<br>**Option B:** First bill settles (if verified); second bill/payment carried forward under duplicate investigation flag.                                         | Product Owner + Architecture | SP-16 (Ref Deduplication & Invariant 3), Blocker B-07      |
| **E-07** | **Recorded but Unverified External Payment (e.g., Pending Cashier EDC Slip Check)** | Unverified payments do not count toward net valid received funds $N$.                                                                                   | **Option A:** Hard block until cashier verifies slip or marks payment failed.<br>**Option B:** Carried forward as unverified payment; bill remains unsettled.                                                                                     | Operations + Product Owner   | SP-16 (Verification Tiering DEC-054), SP-05                |
| **E-08** | **Pending Payment Void or Unsuccessful Void Operation**                             | A void is an administrative correction, not a refund. A failed void leaves the recorded payment in its prior state.                                     | **Option A:** Hard block close until void status is resolved (committed or abandoned).<br>**Option B:** Void failure logged; payment remains valid; discrepancy carried forward if cash is missing.                                               | Architecture + Finance/CA    | SP-07 (Void Semantics), SP-16                              |
| **E-09** | **Initiated / Incomplete Refund Workflow**                                          | Uncompleted refunds do not reduce $N$. System must not assume physical cash or card refund was disbursed until confirmed.                               | **Option A:** Hard block close until physical refund is marked completed or cancelled.<br>**Option B:** Block close specifically for cash refunds; allow electronic refund disputes to carry forward.                                             | Finance/CA + Operations      | SP-05 ($N$ formula), SP-07 (Completed Refunds), DEC-017    |
| **E-10** | **Completed Physical Refund Requiring Financial Reconciliation**                    | A completed physical refund reduces $N$ ($N = \sum P - \sum R$) and must be accounted for in cash drawer or EDC settlement totals.                      | **Always Permitted to Close:** Refund is already completed and recorded; close accounts for negative cash/settlement flow. Discrepancy if cash drawer does not balance.                                                                           | Finance/CA                   | SP-05, SP-07, SP-09 (Credit Notes)                         |
| **E-11** | **Bill with $T = 0, N = 0$ Lacking ZeroDue Authorization Evidence ($E$)**           | When $T=0$ and $N=0$, $N \ge T$ alone is insufficient to settle; explicit ZeroDue authorization evidence ($E$) is mandatory (SP-05).                    | **Option A:** Hard block close until authorized manager records ZeroDue evidence $E$ (100% discount, promo code, or complimentary approval).<br>**Option B:** Bill flagged as unauthorized; carried forward as pending compliance review.         | Product Owner + Finance/CA   | SP-05 (ZeroDue Invariant 2), SP-03                         |
| **E-12** | **Proposed Walkout Write-Off Lacking Manager Authorization**                        | A walkout write-off requires explicit managerial authorization and reason code (SP-10). Cashiers cannot self-authorize write-offs.                      | **Option A:** Hard block close until manager approves or rejects write-off.<br>**Option B:** Manager must resolve write-off before day close can be finalized; cannot carry forward unreviewed.                                                   | Product Owner + Operations   | SP-10 (Write-off Governance), DEC-049                      |
| **E-13** | **Financial Discrepancy (Cash Float / Recorded Cash vs. Physical Cash in Drawer)**  | System recorded cash must be reconciled against physical cash counted. Discrepancy represents cash shortage or overage.                                 | **Option A:** Hard block close until drawer is recounted and balanced.<br>**Option B:** Manager enters physical count; system records explicit `cash_variance = physical - recorded`; close proceeds with auditable variance ledger.              | Finance/CA + Operations      | SP-07, SP-16 (Cash Float SOP)                              |
| **E-14** | **Payment / Reconciliation Operation in Uncertain State Due to Network Drop**       | An operation with an unknown outcome must not be assumed succeeded or failed without verification.                                                      | **Option A:** Hard block close until network is restored and operation status queried.<br>**Option B:** Client reconnects, triggers idempotent status check; if still unknown, carried forward as in-doubt.                                       | Architecture + AppSec        | SP-15 (External-Money Recovery), Invariant 10              |
| **E-15** | **Active Dine-In Session or Open Bill Spanning Past Day-Close Cutoff**              | Day close does not automatically close active table sessions or Open bills (SP-03). Active guests cannot be forcibly ejected or settled.                | **Always Permitted to Remain Open:** Session and bill remain `Open` under SP-03. The day close accounts for orders/bills settled _prior_ to cutoff; active open bills carry forward into next day's active floor.                                 | Product Owner + Architecture | SP-03 (Session Lifecycle), SP-04 (Cutoff), SP-10           |

> **Critical Architecture Rule:** Exception E-15 (Active Dine-In Session / Open Bill) is an expected operational
> condition governed by SP-03 lifecycle rules. An active table session **must never be forcibly closed, cancelled, or
> reclassified as a financial exception** merely because an operator initiates business-day close.

---

### 5. Carry-Forward Provenance and Accountability

If Option 17.1B (Audited Carry-Forward) or Option 17.1C (Hybrid Close) is adopted by the Product Owner and Finance/CA,
the carry-forward mechanism must satisfy rigorous provenance and auditability requirements.

#### 5.1 Non-Negotiable Provenance Data Requirements (Proposed Policy)

Every financial exception carried forward across a business-day boundary must preserve the following logical attributes
without mutating historical records:

1. **Original Context Identity:** Immutable link to the originating transaction, order ID, bill ID, or external receipt
   ID (where known).
2. **Original Business Date:** The exact outlet-local business date on which the transaction or event originated.
3. **Outlet and Service Context:** The tenant ID, outlet ID, table/station ID, and shift context.
4. **Financial Quantities:** The exact monetary amount (in integer paise), currency, and recorded payment method (cash,
   EDC slip, or UPI).
5. **Exception Category & Reason:** The machine-readable category code (e.g., `UNALLOCATED_RECEIPT`,
   `UNVERIFIED_EDC_SLIP`, `DUPLICATE_REFERENCE_HOLD`) and the human-readable explanation entered by staff.
6. **Actor Attribution:** The authenticated user IDs of the recording cashier, the verifying operator, and the manager
   authorizing the carry-forward.
7. **Close Operation Provenance:** The unique operation ID of the business-day close during which the carry-forward was
   authorized, including the wall-clock timestamp of that close.
8. **Lifecycle Status (Logical):** A distinct logical state (e.g., `PENDING_INVESTIGATION`, `RESOLVED_ALLOCATED`,
   `RESOLVED_REFUNDED`, `RESOLVED_WRITTEN_OFF`, `ESCALATED_TO_FINANCE`).

#### 5.2 Prohibition of Physical Schema Preemption

The attributes above define _informational requirements_, not a database schema. This specification does **not** create
or assume physical database tables (such as `financial_exceptions`, `day_close_records`, or `carry_forward_ledgers`).
The physical schema modeling remains strictly gated under Migration M05 and Architecture review.

#### 5.3 Anti-Mutation Rule

An unresolved item carried into subsequent business dates must **never** be silently converted into new revenue,
re-dated as a new transaction, or used to inflate the next day's sales figures. When an exception is eventually resolved
on a future date, the accounting system must attribute the financial resolution back to the original business date or
record an explicit prior-period adjustment under Finance/CA policy.

---

### 6. Post-Close Financial Reconciliation

When exceptions are carried forward past business-day close, the system requires clear post-close operational and
financial reconciliation procedures.

```
+--------------------------------------------------------------------------------------------------+
|                                  PRIOR-DAY UNRESOLVED EXCEPTION                                  |
|                            (Carried forward under Day Close Op #101)                             |
+--------------------------------------------------------------------------------------------------+
                                                  |
                    +-----------------------------+-----------------------------+
                    |                                                           |
                    v                                                           v
      [Resolution Path 1: Allocation]                             [Resolution Path 2: Refund]
   Receipt matched to legitimate bill                           Unallocated funds returned to payer
                    |                                                           |
     - Validates bill settlement                                 - Requires completed refund record
     - Generates auditable adjustment                            - Reduces net liability
     - Original order date preserved                             - Preserves cross-day audit trail
                    |                                                           |
                    +-----------------------------+-----------------------------+
                                                  |
                                                  v
                                    [SYSTEM AUDIT & LEDGER]
                         - Does not mutate settled day close #101
                         - Appends immutable resolution event
                         - CA determines financial ledgering method
```

#### 6.1 Post-Close Exception Ownership and Dashboards

- **Morning Shift Exposure:** Upon opening the subsequent business day, the POS and Back-Office Manager interfaces must
  display an alert banner: _"Prior-Day Unresolved Financial Exceptions: N items ($X.XX total risk)"_.
- **Investigation Ownership:** Unresolved exceptions default to ownership by the Outlet Restaurant Manager, with
  escalating visibility to the Tenant Finance/Accounting team if unresolved after a defined aging window (e.g., 24
  hours, 48 hours; thresholds pending Product Owner approval).
- **Resolution Actions:** Authorized managers may execute specific resolution workflows:
  - _Allocate Receipt:_ Link an unallocated receipt to an outstanding bill (subject to SP-08 / DEC-049 rules).
  - _Issue Refund:_ Record a physical or bank payout to return unclaimed funds to a customer.
  - _Execute Write-Off:_ Authorize an unrecoverable shortage write-off under SP-10.
  - _Confirm False Alarm:_ Clear an investigatory hold where external bank statements confirmed receipt.

#### 6.2 Closed Day Correction: Reopening vs. Append-Only Adjustments

If an exception from a closed business day is subsequently resolved, or if an error is discovered in a closed day's cash
count, how must the system record the correction?

Three candidate models are identified for Finance/CA and Architecture decision:

- **Model 17.4A — Strictly Append-Only (No Reopening):** Once a business day is closed, its records are permanently
  sealed. Any post-close correction, late receipt allocation, or refund is recorded as a _Prior-Period Adjustment Event_
  on the current business date, with an immutable cross-reference to the original closed business date. The historical
  closed day's ledger is never mutated.
- **Model 17.4B — Manager-Authorized Reopening under Audit:** An authorized administrator or Finance controller may
  formally "reopen" a closed business day. The correction is applied directly within the reopened day's ledger, and a
  subsequent "Re-Close" operation is executed. Every reopening action generates an immutable security audit event.
- **Model 17.4C — Hybrid Correction Model:** Operational adjustments (such as allocating an unallocated receipt to a
  bill) are handled append-only without reopening. Structural errors (such as an incorrect cash float configuration or
  corrupted settlement batch) require formal administrative reopening.

> **Governance Note:** Model 17.4A (Append-Only) is strongly recommended by Architecture to maintain linear database
> concurrency and prevent complex retroactive lock invalidations. However, the final choice requires formal Chartered
> Accountant (CA) confirmation under Blocker B-01 / B-09.

---

### 7. Permissions, Authorization, and Audit Governance

Business-day closing and exception carry-forward involve substantial financial risk. Robust authorization boundaries are
required.

#### 7.1 Operation Authorization Matrix (Candidate Proposals)

| Operation                              | Required Role (Candidate)              | Approval Boundary                                          | Multi-User Dual Custody Required?                                               |
| -------------------------------------- | -------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------- |
| **Initiate Day Close (Balanced)**      | Shift Supervisor / Head Cashier        | Outlet level; valid only when all exceptions are zero.     | No (Single authorized operator).                                                |
| **Authorize Carry-Forward Close**      | Restaurant Manager / General Manager   | Required when one or more exceptions remain unresolved.    | **Open Decision (Choice 17.3):** Single Manager vs. Manager + Finance sign-off. |
| **Walkout Write-off Approval**         | Restaurant Manager                     | Mandated by SP-10; cashiers cannot self-authorize.         | Single Manager (per SP-10 baseline).                                            |
| **Unallocated Receipt Allocation**     | Restaurant Manager / Finance Admin     | Must verify bank evidence before binding to a bill.        | Single Manager (pending CA audit review).                                       |
| **Cash Drawer Discrepancy Override**   | Restaurant Manager + Store Owner       | For shortages exceeding policy threshold.                  | Dual Custody proposed for material shortages.                                   |
| **Reopen Closed Day (if permitted)**   | Tenant Finance Controller / Superadmin | Strictly limited; requires written business justification. | Dual Custody strongly recommended.                                              |
| **Execute Post-Close Physical Refund** | Restaurant Manager                     | Must confirm original payment and record customer receipt. | Single Manager + physical signature.                                            |

#### 7.2 Dependency on SP-16 Verification Role Separation (Choice 16.3)

In SP-16, Choice 16.3 leaves open whether the actor _recording_ an external payment and the actor _verifying_ that
payment must be different individuals (dual-custody) or may be the same cashier (self-verification).

- If SP-16 Choice 16.3 approves single-cashier self-verification, day-close verification checks must rely on automated
  system audits and manager spot-checks.
- If SP-16 Choice 16.3 mandates dual-custody verification, any payment lacking secondary verification at close time
  automatically becomes an Exception (E-07), blocking close or requiring carry-forward.

---

### 8. Concurrency, Idempotency, and Failure Recovery

Day-close operations involve aggregating hundreds of orders, bills, and payments across an outlet. Concurrency safety is
critical.

#### 8.1 Racing Operations During Close

A business-day close operation takes a finite duration to execute. What happens if a cashier enters an EDC payment slip,
a customer scans an open bill, or a late UPI notification arrives _at the exact millisecond_ that the close operation is
evaluating totals?

- **Candidate Requirement 1 (Deterministic Cutoff Snapshot):** The close operation must evaluate business-day
  transactions against a precise, deterministic boundary (either a logical database transaction snapshot or a strict
  timestamp filter based on the approved cutoff rule).
- **Candidate Requirement 2 (Handling Late Concurrent Writes):** Any financial transaction committed _after_ the close
  snapshot begins must either:
  - Be rejected with a structured concurrency error (`DAY_CLOSE_IN_PROGRESS; please retry after close concludes`), OR
  - Be automatically assigned to the _subsequent_ business date under the business-date assignment engine.
- **Candidate Requirement 3 (Locking Boundary):** Architecture must evaluate whether executing day close requires an
  outlet-level exclusive lock or an optimistic version check on the outlet's business-date status. (Specific locking
  mechanisms remain subject to Architecture review).

#### 8.2 Idempotent Close Retries and Timeout Recovery

If an operator submits a "Close Business Day" request and the client experiences a network timeout or browser crash
before receiving the response:

- **Idempotency Rule:** The client must retry using the identical client-generated idempotency key
  (`Idempotency-Key: close_{outlet_id}_{business_date}_{attempt}`).
- If the previous close operation already succeeded on the backend, the server must return the committed close summary
  and report without re-executing ledger closures or duplicating variance records.
- If the previous close operation is currently running in an active transaction, the server must return an in-flight
  status (`409 Conflict` or `202 Accepted` with retry header) rather than spawning a second concurrent close worker.
- If the previous close operation failed or rolled back, the retry must re-evaluate current exception states freshly and
  deterministically.

---

### 9. Business Date Assignment vs. Wall-Clock Close Timing

A common source of confusion in hospitality software is conflating the **business date** of a transaction with the
**wall-clock timestamp** of the day close.

```
+--------------------------------------------------------------------------------------------------+
| TIMELINE: OUTLET TRADING & BUSINESS DATE RELATIONSHIP                                            |
+--------------------------------------------------------------------------------------------------+

Trading Day: 28 Oct 2026                      Next Trading Day: 29 Oct 2026
===========================================   ======================================================
11:00 AM          11:30 PM         02:00 AM   04:00 AM (Proposed Cutoff)   04:30 AM         09:00 AM
---+-----------------+----------------+-------+----------------------------+----------------+------>
   |                 |                |       |                            |                |
Order #101       Order #180       Order #195  |                        Day Close Run   Morning Opening
(Normal dinner)  (Late night)     (Post-mid)  |                        (Wall-clock     (Next shift
                                              |                         timestamp)      commences)
[Business Date: 28 Oct 2026]                  |
                                              +---> Transactions after 04:00 assigned to:
                                                    [Business Date: 29 Oct 2026]
```

#### 9.1 Core Distinctions

1. **Transaction Business Date:** Every order, bill, and payment is assigned a formal `business_date` upon creation,
   determined strictly by comparing its UTC creation timestamp against the outlet's IANA timezone and the approved
   cutoff rule (SP-04 candidate 04:00 cutoff).
2. **Close Execution Timestamp:** The exact wall-clock UTC timestamp at which the operator clicks "Confirm Day Close"
   and the system commits the close record. For a late-night restaurant operating on business date `2026-10-28`, the
   close execution timestamp might be `2026-10-29T04:30:00+05:30`.
3. **Late Discovery Date:** If an unallocated UPI payment that occurred on `2026-10-28` is discovered by a manager
   reviewing bank statements on `2026-11-02`, its _originating business date_ remains `2026-10-28`, while its
   _resolution timestamp_ is recorded as `2026-11-02`. The system must never alter its historical date simply to match
   current daily cash.

---

### 10. Required Testable Invariants

Any day-close and reconciliation implementation in ASSO QR ORDER V1 must unconditionally satisfy the following 12
testable invariants:

1. **[INV-17-01] Independence of Close and Settlement:** Business-day close and bill settlement are distinct operations.
   Completing an operational day close never marks an unpaid or partially paid bill as settled, nor does it release any
   unpaid order release gate.
2. **[INV-17-02] Active Session Preservation:** An operational or financial day close must not automatically close,
   terminate, cancel, or void an active dine-in table session or an Open bill governed by SP-03.
3. **[INV-17-03] No Fictitious Settlement:** A day close must never alter a payment's recorded validity, fabricate
   receipt or payment records, or convert an uncertain/unverified payment into a verified payment to force a zero
   discrepancy.
4. **[INV-17-04] Refund Reduction of Received Funds:** Only completed physical refunds reduce net valid received funds
   $N$ ($N = \sum \text{ValidPayments} - \sum \text{CompletedRefunds}$). Payment voids remain non-financial
   administrative data corrections and do not reduce $N$.
5. **[INV-17-05] ZeroDue Evidence Invariant:** A bill with target due $T = 0$ and received funds $N = 0$ cannot be
   closed or settled during day close without explicit, auditable ZeroDue authorization evidence ($E$) recorded under
   SP-05.
6. **[INV-17-06] Historical Bill Immutability:** Settled bills, gross bill totals ($G$), and committed transaction
   histories must not be edited, discounted, or rewritten during or after day close to make daily balancing reports
   match.
7. **[INV-17-07] Terminal Order Immutability:** A late-arriving payment, post-close receipt match, or exception
   resolution must never resurrect, alter, or reopen an expired, rejected, cancelled, or otherwise terminal order.
8. **[INV-17-08] Carry-Forward Provenance Retention:** Every carried-forward financial exception must permanently retain
   its original transaction/bill linkage, original business date, outlet context, monetary amount, and exception reason.
9. **[INV-17-09] Carry-Forward Auditability:** An authorized carry-forward decision must capture the acting manager's
   authenticated identity, timestamp, and justification, and explicitly acknowledges that the underlying financial item
   remains unresolved.
10. **[INV-17-10] Close Retry Idempotency:** Submitting an idempotent retry of a business-day close request with
    identical operation parameters must return the existing committed close record and must not duplicate ledger
    entries, variances, or audit logs.
11. **[INV-17-11] Append-Only Historical Integrity:** Correcting or resolving a prior-day exception must never silently
    overwrite or erase historical close records, daily reports, or previously committed ledger entries.
12. **[INV-17-12] Proposed Governance Boundary:** All final exception classifications, close blocking rules, monetary
    thresholds, and reopening permissions remain proposals subject to formal sign-off; no unapproved policy may be
    treated as canonical default.

---

### 11. Decision Matrix & Open Governance Questions

The table below sets forth the primary open choices for SP-17. None of these options are approved; all require formal
sign-off from the indicated stakeholders.

| Decision ID     | Area & Alternatives                                                                                                                                                                                                                                                                                                                                  | Established Constraints                                                                                            | Trade-offs & Operational Consequences                                                                                                                                                                                                       | Required Reviewers                        | Dependencies                        |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ----------------------------------- |
| **Choice 17.1** | **Day-Close Enforcement Model**<br>• _Option 17.1A:_ Strict Financial Close (Any open exception blocks close).<br>• _Option 17.1B:_ Audited Operational Close with Carry-Forward.<br>• _Option 17.1C:_ Hybrid Risk-Based Close.                                                                                                                      | V1 relies on manual cash, manual EDC, and manual UPI. Third-party delays are inevitable.                           | • 17.1A guarantees zero-discrepancy daily ledgers but risks locking shifts and incentivizing staff falsification.<br>• 17.1B avoids deadlocks but requires multi-day exception tracking.<br>• 17.1C requires complex policy classification. | Product Owner + Finance/CA + Architecture | Blocker B-07, SP-07, SP-08, DEC-049 |
| **Choice 17.2** | **Exception Classification Matrix**<br>• _Option 17.2A:_ Classify all 15 matrix categories as hard blocking.<br>• _Option 17.2B:_ Classify electronic/third-party items as carry-forward eligible, and physical cash/void items as blocking.<br>• _Option 17.2C:_ Dynamic risk threshold based on monetary value (e.g., items < ₹500 carry forward). | Active sessions (E-15) are lifecycle states, not exceptions. Voids are not refunds. ZeroDue requires evidence $E$. | • 17.2A maximizes compliance rigor; paralyzes operations during bank outages.<br>• 17.2B provides practical operational flexibility.<br>• 17.2C adds monetary boundary complexity requiring CA review.                                      | Finance/CA + Operations Lead              | SP-05, SP-10, SP-16, CA Gap KG-04   |
| **Choice 17.3** | **Authorization & Dual-Custody Requirements**<br>• _Option 17.3A:_ Single Restaurant Manager authorization for carry-forward close.<br>• _Option 17.3B:_ Dual-custody (Restaurant Manager + Store Owner / Finance Admin).<br>• _Option 17.3C:_ Single Manager below monetary threshold; dual-custody above.                                          | V1 store staffing is often lean (1 manager on duty). High friction harms operations.                               | • 17.3A minimizes operational bottleneck.<br>• 17.3B prevents internal collusion and fraud.<br>• 17.3C balances risk against staffing reality.                                                                                              | Product Owner + Operations + Compliance   | SP-16 Choice 16.3, SP-10            |
| **Choice 17.4** | **Post-Close Day Correction Policy**<br>• _Option 17.4A:_ Strictly Append-Only (No reopening; all post-close resolutions recorded as adjustments).<br>• _Option 17.4B:_ Formal Day Reopening under Admin Audit.<br>• _Option 17.4C:_ Hybrid (Administrative reopening for structural errors; adjustments for operational matches).                   | Invariant 6 and 11 prohibit rewriting committed history. Database concurrency must remain linear.                  | • 17.4A ensures immutable audit trail and simple concurrency; requires prior-period accounting.<br>• 17.4B allows clean restatement of single-day reports; introduces severe concurrency & data integrity risks.                            | Architecture + Finance/CA                 | Invariant 11, Blocker B-01, B-09    |
| **Choice 17.5** | **Post-Close Reconciliation Attribution**<br>• _Option 17.5A:_ Match resolves against original date; historical day's net position updated via adjustment ledger.<br>• _Option 17.5B:_ Resolution recognized purely on the date it is executed (cash accounting style).                                                                              | Tax documents and GST returns require statutory alignment (SP-09 / Blocker B-01).                                  | • 17.5A maintains strict transaction provenance.<br>• 17.5B matches bank deposit timing but complicates tax invoice matching.                                                                                                               | Chartered Accountant (CA)                 | SP-08, SP-09, CA Gaps KG-01, KG-04  |
| **Choice 17.6** | **Unresolved Exception Visibility & Aging**<br>• _Option 17.6A:_ Persistent dashboard banner; mandatory morning shift review before opening register.<br>• _Option 17.6B:_ Informational alert only; does not block morning opening.<br>• _Option 17.6C:_ Escalating auto-lock (warning on Day 1; blocks Day 2 opening if unresolved).               | Exceptions must not disappear or be forgotten across shifts.                                                       | • 17.6A ensures proactive accountability.<br>• 17.6B minimizes morning disruption.<br>• 17.6C enforces hard resolution discipline.                                                                                                          | Operations Lead + Product Owner           | SP-08, Blocker B-07                 |
| **Choice 17.7** | **Concurrency & Race Boundary During Close**<br>• _Option 17.7A:_ Outlet-level exclusive lock during close (rejects concurrent payment writes).<br>• _Option 17.7B:_ Snapshot isolation query; concurrent writes auto-assigned to subsequent business date.<br>• _Option 17.7C:_ Optimistic check with retry on conflict.                            | Financial totals must be exact; no phantom payments or missed receipts in close report.                            | • 17.7A simplest to reason about; pauses cashier input for ~2 seconds.<br>• 17.7B seamless for cashiers; requires robust cutoff date assignment engine.                                                                                     | System Architect + Database Lead          | Invariant 10, VG-05, VG-02          |

---

### 12. Testable Acceptance Scenarios (Proposed)

The following 15 testable acceptance scenarios define the required safety behaviors across day-close and reconciliation
workflows. In each scenario, unresolved policy options are explicitly identified.

#### Scenario 1: Clean Day Close with Zero Financial Exceptions

- **Context:** An outlet reaches the 04:00 cutoff. All orders are terminal, all bills are settled ($N \ge T$ or approved
  ZeroDue $E$), physical cash drawer perfectly matches recorded cash, and no unallocated receipts exist.
- **Action:** Head Cashier submits "Close Business Day" with idempotency key.
- **Expected Safety Property:** System verifies zero open exceptions, closes the business date, marks the day closed,
  and generates the final settlement report. No carry-forward records are generated.
- **Open Choice Boundary:** Governed by Choice 17.1 (succeeds identically under 17.1A, 17.1B, and 17.1C).

#### Scenario 2: Day Close Attempted with `AwaitingPayment` Order

- **Context:** An order was placed 15 minutes before close. Payment outcome is not yet confirmed. The customer is not
  present.
- **Action:** Cashier attempts day close.
- **Expected Safety Property:** Under Option 17.1A, close is strictly blocked. Under Option 17.1B/C, if the order is
  expired/cancelled by timeout, it becomes a terminal order and close proceeds; if the order cannot be expired, close
  cannot proceed without explicit manager cancellation or carry-forward authorization. Order must never be silently
  marked paid.
- **Open Choice Boundary:** Choice 17.1 (Strict vs. Carry-Forward) and Choice 17.2 (Exception E-01 classification).

#### Scenario 3: Expired Order with Late Payment Receipt Discovered After Close

- **Context:** Business date `2026-10-28` is closed. On `2026-10-29`, an external UPI receipt matching the amount of an
  expired order from `2026-10-28` is identified.
- **Action:** Manager attempts to reconcile the receipt against the expired order.
- **Expected Safety Property:** Under Invariant INV-17-07, the late payment **must not resurrect** the expired order.
  The receipt is logged in the SP-08 unallocated receipts queue with provenance pointing to the original order ID and
  original business date (`2026-10-28`). The manager must execute a refund or create an auditable adjustment under CA
  policy.
- **Open Choice Boundary:** Choice 17.5 (Post-close attribution) and SP-08 / DEC-049 reconciliation rules.

#### Scenario 4: Unallocated External Receipt Cannot Be Linked to Any Order

- **Context:** A ₹750 UPI credit appears on the merchant soundbox during the dinner rush. No order in the POS matches
  this amount or time. At day close, the receipt remains unlinked.
- **Action:** Manager attempts day close.
- **Expected Safety Property:** The ₹750 cannot be credited to restaurant sales or absorbed into another bill. Under
  Option 17.1A, close is blocked until the payer is refunded. Under Option 17.1B, the receipt is carried forward as an
  open liability in the Unallocated Receipts Ledger, preserving the UPI reference and original date.
- **Open Choice Boundary:** Choice 17.1, Choice 17.2 (Exception E-04), and Blocker B-07.

#### Scenario 5: Payment Reference Collision Remains Under Investigation at Close

- **Context:** Two distinct bills claim the same EDC authorization code `AUTH-9912` (SP-16 Exception). Bill A is
  settled; Bill B is on hold pending investigation.
- **Action:** Shift close is triggered.
- **Expected Safety Property:** Invariant INV-16-03 prohibits settling Bill B with the colliding reference. Under Option
  17.1A, close is blocked. Under Option 17.1B, Bill B's payment remains unverified, and the collision investigation is
  carried forward with full reference details into the next business date.
- **Open Choice Boundary:** Choice 17.1, Choice 17.2 (Exception E-06), and SP-16 Choice 16.1.

#### Scenario 6: Recorded External Payment Lacks Merchant-Side Verification

- **Context:** A cashier entered a card payment of ₹1,200 into the POS, but failed to record the terminal authorization
  code or verify the slip.
- **Action:** Day close is executed.
- **Expected Safety Property:** Under Invariant INV-17-03, the ₹1,200 cannot be treated as valid received funds ($N$).
  The bill remains unsettled ($N < T$). Close is either blocked (17.1A) or requires manager carry-forward authorization
  (17.1B) with the unverified slip flagged for morning investigation.
- **Open Choice Boundary:** Choice 17.2 (Exception E-07) and SP-16 Choice 16.3 (Dual-custody verification).

#### Scenario 7: Partial Payment Leaves Outstanding Balance

- **Context:** A customer paid ₹500 in cash toward a ₹1,200 bill and left the premises without paying the remaining
  ₹700.
- **Action:** Cashier attempts day close.
- **Expected Safety Property:** Partial payment $N = 500 < T = 1200$ does not satisfy the settlement gate. The bill
  cannot be settled. If the manager has not approved an SP-10 walkout write-off, close is blocked under 17.1A. Under
  17.1B, the unpaid balance is carried forward with a `needs_manager_resolution` flag; the ₹500 valid cash is accounted
  for in the day's cash count.
- **Open Choice Boundary:** Choice 17.1, Choice 17.2 (Exception E-05), and SP-10 write-off authorization.

#### Scenario 8: Physical Cash Refund Workflow Incomplete at Close

- **Context:** A manager approved a ₹300 refund for a spoiled dish, but physical cash has not yet been disbursed to the
  customer from the drawer.
- **Action:** Cashier attempts to finalize day close.
- **Expected Safety Property:** Under Invariant INV-17-04, an incomplete refund does not reduce $N$. If close proceeded,
  the cash drawer count would show an artificial surplus or deficit. The system blocks close until the cashier marks the
  cash refund physically disbursed or cancels the refund request.
- **Open Choice Boundary:** Choice 17.2 (Exception E-09) and SP-07 refund mechanics.

#### Scenario 9: Physical Refund Completed After Day Close Has Concluded

- **Context:** Business date `2026-10-28` is closed. On `2026-10-29`, a customer brings a receipt from `2026-10-28` and
  is issued an authorized cash refund of ₹450.
- **Action:** Cashier records the completed physical refund on `2026-10-29`.
- **Expected Safety Property:** Invariant INV-17-11 prohibits overwriting the closed ledger of `2026-10-28`. Under
  Option 17.4A, the ₹450 cash payout is recorded in the `2026-10-29` cash drawer ledger as a _Prior-Period Refund
  Adjustment_, linking directly to the original `2026-10-28` bill ID.
- **Open Choice Boundary:** Choice 17.4 (Reopening vs. Append-Only) and Choice 17.5 (CA attribution rules).

#### Scenario 10: Proposed Walkout Write-Off Lacks Manager Authorization

- **Context:** A cashier requests a walkout write-off for an unpaid ₹850 bill, but the Restaurant Manager has not
  entered an authorization PIN or reason code.
- **Action:** Cashier triggers day close.
- **Expected Safety Property:** Cashiers cannot self-authorize write-offs (SP-10). The system strictly blocks day close
  until the manager approves or rejects the write-off. Day close cannot silently convert an unapproved bill into a
  write-off.
- **Open Choice Boundary:** Choice 17.2 (Exception E-12) and SP-10 governance rules.

#### Scenario 11: Bill with $T = 0, N = 0$ Lacks ZeroDue Authorization Evidence ($E$)

- **Context:** A bill has total due ₹0 due to a promotional item, but the cashier did not attach a valid promo code or
  manager complimentary override.
- **Action:** Cashier attempts day close.
- **Expected Safety Property:** Invariant INV-17-05 forbids settling $T=0, N=0$ without evidence $E$. The bill remains
  unsettled. Day close is blocked until valid ZeroDue evidence $E$ is attached and verified.
- **Open Choice Boundary:** Choice 17.2 (Exception E-11) and SP-05 Invariant 2.

#### Scenario 12: Operator Attempts Day Close While Dine-In Session Remains Active

- **Context:** At 04:00 AM, Table 4 has guests actively dining with an Open bill. The shift manager runs day close for
  the night shift.
- **Action:** Day close is executed.
- **Expected Safety Property:** Under Invariant INV-17-02, Table 4's session and bill **remain Open**. They are not
  closed, cancelled, or reclassified. The day close aggregates only bills that were settled prior to the cutoff. Table 4
  naturally continues into the next business date.
- **Open Choice Boundary:** SP-03 session lifecycle independence and Choice 17.7 (Concurrency boundary).

#### Scenario 13: Valid Financial Transaction Races with Day Close Execution

- **Context:** A cashier submits an external card payment verification at the exact millisecond the manager clicks
  "Confirm Day Close".
- **Action:** Both database transactions execute concurrently.
- **Expected Safety Property:** Under Invariant INV-17-10, the system must produce a deterministic outcome without data
  corruption or phantom totals. Either the payment is committed within the closing day's snapshot and included in the
  close report, or the payment is assigned to the next business date and the close proceeds without it.
- **Open Choice Boundary:** Choice 17.7 (Locking vs. Snapshot vs. Optimistic concurrency).

#### Scenario 14: Day Close Request Times Out and Client Retries

- **Context:** A manager submits day close. A network drop occurs before the response arrives. The manager clicks
  "Confirm Day Close" again.
- **Action:** Client retries using the same idempotency key.
- **Expected Safety Property:** Under Invariant INV-17-10, the retry must return the existing committed day-close
  record. It must not execute a second close operation, create duplicate variance entries, or corrupt accounting
  balances.
- **Open Choice Boundary:** Invariant 10 and Architecture idempotency patterns.

#### Scenario 15: Prior-Day Carried-Forward Exception Later Resolved

- **Context:** A ₹1,000 unallocated UPI receipt was carried forward from `2026-10-28` to `2026-10-29`. On `2026-10-29`,
  the manager matches the receipt to a customer who had left without paying Bill #404.
- **Action:** Manager allocates the receipt to Bill #404.
- **Expected Safety Property:** Bill #404 is updated to settled. The unallocated liability is cleared. The original
  transaction provenance (originating date `2026-10-28`) is preserved. The closed ledger for `2026-10-28` is not
  secretly modified; an auditable cross-period allocation event is emitted.
- **Open Choice Boundary:** Choice 17.4 (Append-Only model), Choice 17.5 (CA attribution), and Invariants INV-17-08,
  INV-17-11.

---

### 13. Governance, Review Sign-Off & Open Dependencies

This sprint document captures proposed policies and unresolved trade-offs. It does not constitute approved
specifications or an authorization to implement physical database schemas or business logic.

| Governance Sphere                      | Reviewer Authority               | Item / Blocker                                                                                                                                      | Current Status                            | Unlocks Upon Approval                                                                                                  |
| -------------------------------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| **Product Owner Decisions**            | Product Owner                    | Choices 17.1, 17.2, 17.3, 17.6 (Strict vs. Carry-Forward close model, exception classification, manager authorization levels, Blocker B-07)         | ⚪ **Pending Review**                     | Finalizing POS day-close screens, manager review modals, and carry-forward warning workflows.                          |
| **System Architecture & AppSec**       | System Architect / Security Lead | Choices 17.1, 17.4, 17.7 (Linear append-only ledgering vs. reopening, concurrency isolation boundaries, Invariants INV-17-01–INV-17-12)             | ⚪ **Pending Review**                     | OpenAPI contracts (`staff-v1.yaml`), Fastify day-close transaction adapters, and lock management policies.             |
| **Financial Operations & Legal**       | Operations Lead / Compliance     | Choices 17.2, 17.3, 17.6 (Cash drawer variance thresholds, shift handover SOPs, exception aging and morning escalation rules)                       | ⚪ **Pending Review**                     | Manager operations manual, cashier cash-count sheets, and restaurant audit procedures.                                 |
| **Chartered Accountant & Tax Counsel** | Chartered Accountant             | Choices 17.4, 17.5, Blocker B-01, B-09, SP-09 (Statutory tax accounting for carried-forward receipts, prior-period adjustments, credit note timing) | ⚪ **Pending CA Confirmation**            | Designing statutory financial ledgers, GST monthly reporting summaries, and day-close settlement reports.              |
| **Physical Schema Modeling**           | Database Lead                    | Migration M05 (Day close records, exception audit ledgers, carry-forward tracking structures)                                                       | 🟡 Gated on SP-03 / SP-08 / SP-16 / SP-17 | Implementing relational schemas, state enums, composite foreign keys, and concurrency locks after governance approval. |

---

## DEC-025 — Staff Authentication Provider, Multi-Factor Authentication & Session Lifecycle

**Reference:** DEC-025, Q-042, Q-027, VG-01, ADR-0001  
**Authority:** Explicit Product Owner Approval (01 Nov 2026)  
**Governance status:** **CONFIRMED / APPROVED BY PRODUCT OWNER (01 Nov 2026)**  
**Scope:** Staff identity, credentials, login methods, MFA policy, account lifecycle, session limits, and server-side
revocation boundaries.

---

### 1. Authentication Provider & Architectural Boundaries

- **Supabase Auth as Identity Provider:** Supabase Auth is the selected staff authentication provider for ASSO QR ORDER.
- **Fastify JWT Verification:** The Fastify API backend verifies Supabase-issued JSON Web Tokens (JWTs) using public key
  cryptography.
- **ASSO Database Authority:** ASSO's own PostgreSQL database remains the sole authoritative source of truth for:
  - Tenant membership (`staff_users.tenant_id`)
  - Role assignments (`staff_users.role`)
  - Granular permissions and custom capability templates
  - Outlet assignments (`staff_outlet_assignments`)
- **Zero Trust in Client Claims:** The backend never trusts client-supplied tenant IDs, roles, or permission claims. All
  authorization context is derived from verified token identity joined with ASSO's database state.
- **Single Identity & Single Tenant in V1:**
  - One staff identity per physical employee.
  - One staff account belongs to **exactly one tenant in V1** (confirming SP-01A).
- **Separation of Concerns:** Supabase Auth handles identity authentication and credentials only; it does not replace or
  govern ASSO domain authorization.

---

### 2. Login Methods & Identifier Verification

- **Supported Login Methods:**
  1. `Email + Password`
  2. `Mobile + Password`
- **Dual-Identifier Flexibility:** If both email and mobile are configured and verified on a staff account, either
  identifier may be used to sign in.
- **De-duplication Invariant:** The system strictly prevents creating duplicate accounts for the same employee within a
  tenant.
- **Verification Gates:**
  - At least one verified identifier (email or mobile) is mandatory before an account can be activated.
  - If both identifiers are registered, **both must be independently verified** before either can be enabled for login.
  - Any subsequent modification to a staff member's email or mobile number requires fresh verification before the change
    becomes active.

---

### 3. Multi-Factor Authentication (MFA) Policy

Multi-factor authentication protects management tiers and privileged roles against credential theft.

| Staff Category / Role          | MFA Policy         | Approved Methods                                   | Enforcement Notes                               |
| ------------------------------ | ------------------ | -------------------------------------------------- | ----------------------------------------------- |
| **Platform Super Admin**       | **Mandatory**      | Authenticator App (Primary TOTP)                   | Required on every login; platform-level access. |
| **Business Owner**             | **Mandatory**      | Authenticator App (Primary TOTP), SMS OTP (Backup) | Full tenant authority; backup SMS OTP audited.  |
| **Regional / Cluster Manager** | **Mandatory**      | Authenticator App (Primary TOTP), SMS OTP (Backup) | Delegated multi-outlet authority.               |
| **Outlet Manager**             | **Mandatory**      | Authenticator App (Primary TOTP), SMS OTP (Backup) | Outlet operational and financial oversight.     |
| **Cashier**                    | Optional Initially | Authenticator App, SMS OTP                         | Configurable by Business Owner per outlet.      |
| **Waiter / Order Staff**       | Optional Initially | Authenticator App, SMS OTP                         | Low privileged floor operations.                |
| **Kitchen / Concession Staff** | Optional Initially | Authenticator App, SMS OTP                         | KDS station operations.                         |
| **Runner / Pickup Staff**      | Optional Initially | Authenticator App, SMS OTP                         | Expediter station operations.                   |

- **Primary vs. Backup Methods:**
  - **Authenticator App (TOTP):** Primary approved method for all MFA-enforced roles.
  - **SMS OTP:** Approved backup method only. Must include safeguards against SIM-swap risks, and all MFA recovery
    events must be recorded in high-severity audit logs.
- **Independence from Customer OTP:** Customer OTP remains a completely separate paid feature (tenant entitlement);
  staff MFA policies do not consume customer OTP quotas or configurations.
- **Technical Validation Requirement:** Development must not assume Supabase Auth natively enforces every tiered MFA
  policy out-of-the-box. Fastify backend authentication middleware must explicitly validate MFA assurance levels (`amr`
  / `aal2` claims) during token verification.

---

### 4. Account Lifecycle & Management

- **No Public Self-Registration:** Public self-registration for staff is strictly forbidden.
- **Account Provisioning:** Accounts are created exclusively by the Business Owner or authorized staff managers within
  their delegated outlet scope.
- **Invitation & Activation Flow:**
  1. Manager enters staff details and assigns role/outlets.
  2. System issues a secure, time-limited activation invitation.
  3. Employee activates account and sets initial password.
- **Deactivation & Instant Revocation:**
  - Business Owner or authorized manager can deactivate staff accounts at any time.
  - Deactivation immediately terminates access: active sessions and refresh tokens are revoked on the auth provider.
  - **Immediate Backend Token Invalidation:** Fastify must reject already-issued access tokens belonging to deactivated
    staff, **even if the JWT has not yet expired**.
- **Historical Preservation:** Deactivating a staff member permanently preserves historical orders, payments, audit
  logs, and attribution. Accounts are never hard-deleted.
- **Reactivation:** A deactivated staff member may be reactivated, restoring their existing account identity and
  historical continuity.

---

### 5. Password Recovery

- **Verified Email:** Password reset link dispatched via secure email.
- **Verified Mobile:** Mobile recovery flow dispatched via SMS.
- **Both Verified:** Staff member may select either recovery channel.
- **Admin Recovery Support:** Authorized administrators may trigger a password recovery link or send a fresh invitation
  to an employee.
- **Zero Password Visibility:** Administrators and support staff can never view, retrieve, or set plaintext passwords
  for staff members.

---

### 6. Sessions, Devices & Revocation Mechanics

- **Session Lifetimes:**
  - **Idle Timeout:** **1 hour** (60 minutes) of inactivity.
  - **Absolute Session Lifetime:** **12 hours** maximum from login time, regardless of ongoing activity.
- **Multi-Device Support:** Staff members may maintain multiple simultaneous device sessions (e.g. handheld terminal +
  POS station).
- **Session Visibility & Self-Logout:** Staff members can view all active sessions/devices and terminate individual
  sessions or all other sessions.
- **Administrative Revocation:** Business Owner or authorized managers can immediately revoke all active sessions for a
  staff member.
- **Audit Logging:** All login, logout, device registration, and revocation events are recorded in structured audit
  logs.
- **Technical Validation Requirement:** **Supabase JWT expiration alone cannot enforce the 12-hour absolute session
  ceiling or immediate revocation.** Because JWTs are stateless bearer tokens until expiry, Fastify must implement a
  server-side session or token-revocation validation check (e.g. validating token issue time against
  `staff_users.sessions_revoked_at` or checking an active session table/cache) on every protected request.

---

## SP-18 — Staff Hierarchy, RBAC, Permission Delegation & Sensitive-Action Approvals

**Sprint:** SP-18 — Staff Authorization Matrix, Privileged Operations & Separation of Duties  
**Governance status:** **PROPOSED FOR PRODUCT OWNER, FINANCE/CA, AND ARCHITECTURE/SECURITY REVIEW — NOT APPROVED**  
**Sprint Focus:** Establishing a comprehensive, reviewable authorization framework, privileged operations boundary,
separation-of-duties model, and audit attribution rules across all operational, financial, and administrative actions
for ASSO QR ORDER V1.  
**Execution Boundary:** Documentation-only decision capture. No application code, schemas, SQL, migrations, database
objects, endpoints, access policies, configuration, or role seed data are implemented.

---

### 1. Objective and Problem Statement

Across previous decision sprints (notably SP-03, SP-05, SP-07, SP-08, SP-10, SP-15, SP-16, and SP-17), multiple
sensitive operational and financial actions were defined with unresolved authorization questions:

- In SP-16, **Choice 16.3** left open whether cashier self-verification of external payments is permissible or whether
  dual-custody verification is mandatory.
- In SP-17, **Choice 17.3** left open whether an operational day close carrying unresolved exceptions requires
  single-manager authorization, general manager sign-off, or dual custody with finance.
- In SP-10, walkout write-offs were mandated as requiring manager authorization, but the precise approval authority,
  delegation rules, and monetary thresholds remain undecided.
- In SP-07 and SP-08, payment voids, completed refunds, and unallocated external receipt allocations were restricted to
  authorized actors, but the exact separation between cashier, manager, and finance controller roles remains
  unfinalized.
- In SP-05, settling a bill where target due $T = 0$ and received funds $N = 0$ requires explicit ZeroDue authorization
  evidence ($E$), but who can attach or approve this evidence remains unapproved.
- In SP-01, it was established that a staff member belongs to exactly one tenant but may be assigned to multiple outlets
  within that tenant; however, the mechanism of outlet-scoped permission enforcement, revocation behavior, and
  cross-outlet isolation requires explicit architectural definition.

The objective of **SP-18** is to synthesize these disparate authorization requirements into a unified, coherent decision
framework. It formalizes:

1. Which actor is allowed to attempt each sensitive action.
2. The exact tenant, outlet, shift, and record-level scope required for authorization.
3. Whether elevated approval or separation of duties (dual custody) is required.
4. Whether an initiating actor may approve their own action (self-approval constraints).
5. What audit evidence, actor attribution, and reason codes must be captured.
6. How server-side enforcement and tenant isolation prevent client-side bypass.
7. How authorization revocation, role downgrades, and race conditions behave during in-flight operations.

---

### 2. Canonical References and Established Baseline Constraints

This sprint anchors directly to established baseline rules and existing proposed decision sprints:

- **SP-01:** Single-business tenancy model; a staff account belongs to exactly one tenant and may be assigned to one or
  more outlets of that tenant. Cross-tenant access is strictly forbidden.
- **SP-03:** Bill and dine-in table session lifecycle and closure constraints; permissions cannot arbitrarily terminate
  active sessions or Open bills.
- **SP-05:** Financial totals formula ($T$), net valid received funds ($N$), and the mandatory ZeroDue authorization
  evidence ($E$) gate when $T = 0, N = 0$.
- **SP-07:** Payment recording, pre-settlement administrative voids, completed refund mechanics, and
  `needs_manager_resolution` flags.
- **SP-08:** Late payment receipts, unallocated receipts, and manager resolution boundaries under DEC-049.
- **SP-10:** Walkout write-off invariant ($\text{written\_off\_amount} = T - N$), manager authorization framework, and
  gross bill preservation ($G$).
- **SP-13:** Tenant onboarding, outlet provisioning, and lifecycle governance.
- **SP-15:** POS draft-and-pay coordination, item availability revalidation, and external-money recovery safeguards.
- **SP-16, Choice 16.3:** Unresolved cashier/verifier separation-of-duties policy; payment reference deduplication and
  merchant-side verification.
- **SP-17, Choice 17.3:** Unresolved authority for carry-forward close, exceptional close, write-offs, and
  reconciliation decisions.
- **DEC-017:** Supported V1 manual payment methods (cash, manual card terminal EDC slips, manually verified static UPI;
  automated gateways/refunds excluded from V1).
- **DEC-039:** POS draft and external-payment coordination.
- **DEC-040:** Order rejection and related whole-order policy questions.
- **DEC-049:** Unresolved external receipt logging and manager resolution.
- **DEC-054:** Merchant-side verification and external payment-reference controls.
- **Blocker B-03:** Tenant lifecycle and approval dependencies.
- **Blocker B-07:** Payment recovery, external receipt, reference, and financial-exception controls.
- **Blocker B-08:** Service-context, session, order-turnover, cancellation, and expiry boundaries.

#### Non-Negotiable Governance Principles

1. **Server-Side Enforcement Only:** All authorization checks must be executed authoritatively on the backend
   (`services/api`). The browser (`apps/web`) is strictly an untrusted client; UI button visibility or client-side role
   claims do not confer authority.
2. **Tenant Isolation Invariant:** Under no circumstances may an actor view, modify, or approve any record, order, bill,
   payment, or session outside their authenticated tenant. Cross-tenant access is rejected unconditionally.
3. **Evidence Precedes Authorization:** A manager override cannot convert unverified payment evidence into verified
   funds. Merchant-side confirmation (EDC slip or soundbox/app credit) is required; neither a customer screenshot nor
   manager verbal assertion satisfies payment verification.
4. **No Self-Manufactured Settlement:** An operator cannot satisfy settlement by waiving payment validation rules or
   altering settled bill history.

---

### 3. Core Authorization Framework Dimensions

SP-18 establishes that every privileged action within ASSO QR ORDER V1 is evaluated against seven distinct architectural
dimensions:

```
+--------------------------------------------------------------------------------------------------+
|                                7 DIMENSIONS OF AUTHORIZATION                                     |
+--------------------------------------------------------------------------------------------------+
  [1. Actor Identity]      --> Who is making the request? (Authenticated User ID, Tenant ID)
  [2. Operational Scope]   --> In which context? (Tenant-wide vs. Assigned Outlet vs. Station)
  [3. Capability / Role]   --> Does the actor have the required operational capability?
  [4. Dual-Control Gate]   --> Does the action require an independent second actor's approval?
  [5. Self-Approval Rule]  --> Is the initiator prohibited from approving their own request?
  [6. Audit Attribution]   --> What evidence, reason code, and actor provenance are recorded?
  [7. Revocation State]    --> Is the actor's assignment currently active and unrevoked?
+--------------------------------------------------------------------------------------------------+
```

1. **Actor Identity:** The verified identity of the authenticated user, bound to an active tenant membership.
2. **Operational Scope:** The spatial and organizational boundary within which the action is valid (Tenant, Outlet,
   Floor/Station, or individual Record).
3. **Capability / Permission:** The specific operational capability granted to the actor (e.g., `order:accept`,
   `payment:void`, `bill:write_off`).
4. **Dual-Control Gate (Separation of Duties):** Whether the action requires two distinct authenticated individuals
   (Initiator + Approver/Verifier).
5. **Self-Approval Constraints:** Explicit policy rules dictating whether an actor who initiates a request (e.g., a
   refund or write-off) may authorize it themselves.
6. **Audit Attribution & Evidence:** Mandatory data captured alongside the action (initiator ID, approver ID, timestamp,
   reason code, external reference, and pre-action snapshot).
7. **Authoritative Revocation State:** Verification that the actor's credentials, role, and outlet assignment remain
   valid at the moment of execution.

---

### 4. Approved Staff Role Hierarchy & Delegation Model (01 Nov 2026)

The Product Owner formally approved consolidating duplicate role definitions and establishing a flexible hierarchy:

- **Consolidation of Business Admin:** `Business Admin` is **retired** as a duplicate label. The top tenant authority is
  canonicalized as **`Business Owner`**.
- **Approved Hierarchy:**
  $$\text{Platform Super Admin} \to \text{Business Owner} \to \text{Regional Manager (Optional)} \to \text{Outlet Manager (Optional)} \to \text{Operational Templates}$$

| Approved Role Archetype                               | Operational Scope & Authority                                                                              | Delegation & Customization Rights                                                                            | MFA Policy                                     | Governing Rules                                                                 |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------- | ------------------------------------------------------------------------------- |
| **Platform Super Admin**                              | Platform-level; operates strictly outside tenant hierarchy. Manages platform tenants and global templates. | Manages global role templates; zero access to customer tenant operational data.                              | **Mandatory** (Authenticator App)              | Rule 2.5; cannot execute tenant operations or view customer PII.                |
| **Business Owner**                                    | Full authority over tenant and all constituent outlets. Replaces deprecated `Business Admin`.              | Can create/customize tenant role templates, enable/disable optional templates, designate backup approvers.   | **Mandatory** (Authenticator App / SMS backup) | Full authority across tenant; cannot access other tenants (SP-01A).             |
| **Regional / Cluster Manager** (Optional)             | Manages assigned cluster or multi-outlet region within the tenant.                                         | Manages staff and assigns approved roles within delegated cluster scope; cannot self-grant permissions.      | **Mandatory** (Authenticator App / SMS backup) | Optional tier; businesses are not forced to instantiate this layer.             |
| **Outlet Manager** (Optional)                         | Supervises operational shift, floor staff, and financial exceptions for assigned outlet(s).                | Manages staff within assigned outlet(s) and delegated permissions; approves sensitive actions within policy. | **Mandatory** (Authenticator App / SMS backup) | Optional tier; flat venues can assign floor staff directly from Business Owner. |
| **Cashier** (Operational Template)                    | POS ordering, cash/card/UPI tendering, payment recording.                                                  | No role/permission delegation rights. Cannot self-approve write-offs or refunds.                             | Optional Initially                             | Restricted to active POS shift and assigned outlet.                             |
| **Waiter / Order Staff** (Operational Template)       | Floor table ordering, accepting customer QR orders, menu availability lookup.                              | No administrative or delegation rights.                                                                      | Optional Initially                             | Floor service context within assigned outlet.                                   |
| **Kitchen / Concession Staff** (Operational Template) | KDS station ticket updates (`New` $\to$ `Preparing` $\to$ `Ready`).                                        | Station operations only; zero payment or order cancellation permissions.                                     | Optional Initially                             | Bound to assigned station within outlet.                                        |
| **Runner / Pickup Staff** (Operational Template)      | Expediter station assembly, handover callout, pickup dispatch.                                             | Expediter operations only.                                                                                   | Optional Initially                             | Bound to pickup/counter context.                                                |
| **Menu Manager** (Operational Template)               | Item descriptions, pricing overrides, modifier configuration, manual availability.                         | Catalog management only; no financial ledger or staff access.                                                | Optional Initially                             | Tenant or outlet scope.                                                         |

#### 4.1 Flexible Hierarchy & Least-Privilege Delegation Rules

1. **No Forced Hierarchy:** Businesses are never forced to instantiate every management layer. Optional roles
   (`Regional Manager`, `Outlet Manager`) can be enabled or hidden per tenant.
2. **Hidden Role Protection:** Disabled or hidden role templates cannot be newly assigned to staff or used for request
   authorization. Historical role records are preserved.
3. **Independent Role and Outlet Scope:** Role assignment and outlet scope are orthogonal. A staff member may hold
   different roles across different outlets of the same tenant (e.g. `Outlet Manager` at Outlet 1, but `Cashier` at
   Outlet 2).
4. **Least-Privilege Delegation Invariant:**
   - A manager cannot grant or delegate a permission they do not personally possess.
   - A manager cannot grant permissions outside their delegated spatial outlet scope.
   - No staff member can grant permissions, elevate roles, or expand outlet scope to themselves.
   - All authorization checks are enforced by the Fastify backend on every request.
5. **Preserved Core Capability Keys:** `orders.create`, `orders.accept`, `orders.cancel`, `pos.collect_payment`,
   `pos.discount.apply`, `pos.refund`, `menu.price.update`, `kds.ticket.update`, `staff.manage`, `roles.manage`,
   `reports.view`. Exact role-to-permission mappings remain open for technical specification.

---

### 5. Required Staff Authorization Matrix

The table below catalogs every sensitive operational and financial action in ASSO QR ORDER V1, defining its established
safety constraint, candidate required capability, permissible scope, dual-control / elevated approval requirements,
self-approval policy, and audit requirements.

| #        | Action Category & Operation                    | Established Safety Constraint                                                                            | Candidate Role / Capability                              | Permissible Scope | Elevated Approval Candidate?                                                                             | Self-Approval Allowed?                                                   | Audit Evidence & Attribution Required                                  | Governing Baseline / Sprint | Unresolved Governance Choice                             |
| -------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------- | --------------------------- | -------------------------------------------------------- |
| **A-01** | **Order Acceptance**                           | Orders must not enter prep without valid payment or approved deferred-payment policy (SP-03).            | Operational Staff / Cashier (`order:accept`)             | Assigned Outlet   | No for standard orders; Yes if capacity exceeded.                                                        | Yes (Single actor accepts).                                              | Actor ID, timestamp, station ID, order ID snapshot.                    | SP-03, DEC-039              | DEC-040 order intake rules                               |
| **A-02** | **Order Rejection / Cancellation**             | Whole-order rejection only under DEC-040; active prep orders cannot be silently cancelled.               | Shift Supervisor / Manager (`order:cancel`)              | Assigned Outlet   | Yes if order is already InPrep or paid.                                                                  | **Open:** Staff self-cancel draft vs. Manager-only for submitted.        | Actor ID, cancellation reason code, customer notification flag.        | DEC-040, B-08               | Choice 18.2 (Self-cancellation boundaries)               |
| **A-03** | **POS Draft Validation & Submission**          | Draft orders must revalidate item availability and pricing before submission (SP-15).                    | Cashier / POS Operator (`pos:order:create`)              | Assigned Outlet   | No (Standard POS workflow).                                                                              | Yes (Cashier rings and submits).                                         | Cashier ID, POS station ID, cart snapshot, item pricing hash.          | DEC-039, SP-15              | Draft expiry timing                                      |
| **A-04** | **Payment Recording (Cash / EDC / UPI)**       | Payments recorded manually; automated gateways excluded from V1 (DEC-017).                               | Cashier (`payment:record`)                               | Assigned Outlet   | No (Standard cashier tender).                                                                            | Yes (Cashier records tender).                                            | Cashier ID, payment method, amount (paise), external ref string.       | DEC-017, SP-16              | Cash float reconciliation SOP                            |
| **A-05** | **Merchant-Side Payment Verification**         | Merchant-side confirmation required; customer screenshot alone is insufficient (DEC-054, SP-16).         | Payment Verifier / Cashier (`payment:verify`)            | Assigned Outlet   | **Open:** Governed by SP-16 Choice 16.3.                                                                 | **Open:** Choice 16.3 (Cashier self-verify vs. distinct verifier).       | Verifier ID, verification method (soundbox, slip check), timestamp.    | DEC-054, SP-16              | **SP-16 Choice 16.3** (Cashier/Verifier separation)      |
| **A-06** | **Payment Void (Pre-Settlement Correction)**   | Void is an administrative data correction, not a refund; does not reduce $N$ (SP-07).                    | Restaurant Manager (`payment:void`)                      | Assigned Outlet   | Yes (Requires manager capability).                                                                       | **Open:** Can cashier void own data entry within grace window?           | Acting user ID, original cashier ID, void reason code, payment ID.     | SP-07, KG-01                | Choice 18.4 (Void permissions & cashier grace window)    |
| **A-07** | **Physical Refund Execution**                  | Only completed refunds reduce $N$ ($N = \sum P - \sum R$); requires valid payment source (SP-05, SP-07). | Restaurant Manager (`payment:refund`)                    | Assigned Outlet   | Yes (Manager authorization mandatory).                                                                   | **Prohibited:** Initiator cannot approve refund without oversight.       | Manager ID, refund amount, payment ID, customer receipt ack, reason.   | SP-05, SP-07, SP-09         | Choice 18.2, Choice 18.4 (Refund approval tiering)       |
| **A-08** | **Late / Unallocated Receipt Allocation**      | Unallocated receipts cannot be arbitrarily credited to unrelated bills; requires proof (SP-08).          | Restaurant Manager / Finance Admin (`receipt:allocate`)  | Assigned Outlet   | Yes (Managerial investigation required).                                                                 | **Prohibited:** Cannot match receipt to bill without bank evidence.      | Manager ID, receipt ID, bill ID, bank reference, audit reason.         | SP-08, DEC-049, B-07        | Choice 18.4 (Receipt allocation authority)               |
| **A-09** | **Duplicate Reference Investigation Override** | Duplicate references cannot be merged or silently credited twice (SP-16 Invariant 3).                    | Restaurant Manager (`payment:ref:override`)              | Assigned Outlet   | Yes (Elevated override required).                                                                        | **Prohibited:** Cashier cannot clear own duplicate collision.            | Manager ID, colliding ref string, bill A ID, bill B ID, rationale.     | SP-16, Invariant 3          | Choice 18.2, Blocker B-07                                |
| **A-10** | **Walkout Write-Off Authorization**            | Gross bill $G$ preserved; written off amount $= T - N$; cashier self-write-off forbidden (SP-10).        | Restaurant Manager (`bill:write_off`)                    | Assigned Outlet   | Yes (Manager authorization mandatory).                                                                   | **Prohibited:** Cashier cannot authorize write-off on own shift.         | Manager ID, bill ID, table session ID, written-off paise, reason code. | SP-10, Invariant 6          | Choice 18.2, Choice 18.4 (Write-off limits)              |
| **A-11** | **ZeroDue Authorization Evidence Recording**   | $T=0, N=0$ settlement requires explicit ZeroDue authorization evidence $E$ (SP-05).                      | Shift Supervisor / Manager (`bill:zerodue:authorize`)    | Assigned Outlet   | Yes (Requires authorized promo or comp code).                                                            | **Open:** Automated rule vs. Manager manual comp override.               | Approver ID, promo code / comp justification, bill ID, timestamp.      | SP-05 (Invariant 2)         | Choice 18.4 (ZeroDue evidence approval)                  |
| **A-12** | **Business-Day Close (Balanced)**              | Close summarizes trading day; does not settle bills or close active sessions (SP-17).                    | Shift Supervisor / Head Cashier (`dayclose:execute`)     | Assigned Outlet   | No if balanced ($0$ exceptions).                                                                         | Yes (Single supervisor closes balanced day).                             | Supervisor ID, business date, wall-clock time, shift summary hash.     | SP-04, SP-17                | Choice 17.1 (Balanced close model)                       |
| **A-13** | **Exception Carry-Forward Day Close**          | Carried-forward exceptions preserve original provenance; no silent balance faking (SP-17).               | Restaurant Manager (`dayclose:carry_forward`)            | Assigned Outlet   | Yes (Manager sign-off mandatory).                                                                        | **Open:** Governed by SP-17 Choice 17.3.                                 | Manager ID, carried exception IDs, total exposure paise, reason.       | SP-17 (Choice 17.3)         | **SP-17 Choice 17.3** (Carry-forward approval authority) |
| **A-14** | **Reconciliation & Post-Close Discrepancy**    | Post-close resolutions cannot mutate historical closed ledgers; append-only adjustments (SP-17).         | Restaurant Manager / Finance Admin (`reconcile:resolve`) | Assigned Outlet   | Yes (Elevated reconciliation role).                                                                      | **Prohibited:** Cannot reconcile without verifiable source doc.          | Resolver ID, original business date, adjustment event ID, audit doc.   | SP-17 (Invariants 8, 11)    | Choice 17.4, Choice 17.5                                 |
| **A-15** | **Closed-Day Correction / Reopening**          | Reopening closed day threatens concurrency and tax compliance; strictly controlled (SP-17).              | Tenant Administrator / Finance Lead (`dayclose:reopen`)  | Tenant / Outlet   | Yes (Highest tenant authorization required).                                                             | **Prohibited:** Outlet manager cannot self-reopen closed day.            | Admin ID, business date, formal business justification, change log.    | SP-17 (Choice 17.4), B-01   | Choice 17.4 (Reopening vs. Append-only)                  |
| **A-16** | **Session / Bill Forced Termination Bypass**   | Table sessions and bills governed by SP-03 lifecycle; permissions cannot bypass invariants.              | **FORBIDDEN OPERATION** (No role possesses this)         | N/A               | **N/A (System Invariant):** No role can force-close an open bill without payment, write-off, or ZeroDue. | **N/A**                                                                  | Denied operation audit log if attempted.                               | SP-03, SP-10, INV-17-02     | Invariant INV-18-02                                      |
| **A-17** | **Staff Provisioning & Outlet Assignment**     | Staff belong to one tenant; assigned to outlets within tenant (SP-01, SP-13).                            | Tenant Administrator (`staff:manage`)                    | Tenant-wide       | Yes (Administrative action).                                                                             | **Prohibited:** Staff cannot elevate own role or assign self to outlets. | Admin ID, target staff ID, assigned outlet IDs, role capability list.  | SP-01, SP-13, B-03          | Choice 18.3, Choice 18.5                                 |

---

### 6. Separation of Duties and Self-Approval Policies

A central challenge in restaurant operations is balancing fraud prevention against operational velocity. In small
restaurant outlets, often only one manager and two staff members are on shift. Enforcing mandatory two-person dual
control on every sensitive action could paralyze service, while allowing complete self-approval invites theft and
collusion.

```
+--------------------------------------------------------------------------------------------------+
|                            SEPARATION OF DUTIES ARCHITECTURAL SPECTRUM                           |
+--------------------------------------------------------------------------------------------------+
  [Option 18.1A: Single Authorized Actor]    --> 1 Actor with sufficient role executes and commits.
  [Option 18.1B: Mandatory Dual Control]     --> Actor 1 initiates; Actor 2 independently approves.
  [Option 18.1C: Risk-Based / Tiered Model]  --> Routine items = 1 Actor; High-value/risk = 2 Actors.
+--------------------------------------------------------------------------------------------------+
```

#### Approved Sensitive-Action Approval Framework (Confirmed 01 Nov 2026)

The Product Owner formally approved a configurable, in-app approval workflow for all sensitive operational and financial
operations:

##### 6.1 Policy Configuration (Business Owner Authority)

The Business Owner can configure:

- Which sensitive operations require manager approval (refunds, bill voids, large discounts, manual payment adjustments,
  staff permission modifications).
- Monetary value thresholds (e.g. refunds above ₹500 require approval; discounts above 15% require approval).
- Which roles are authorized to approve each action.
- Tenant-level or outlet-level approval scope.
- _Open Question:_ Exact monetary thresholds and default role-to-action approval mappings remain open for tenant-level
  operational configuration.

##### 6.2 In-App Workflow Lifecycle

1. **Initiation:** An employee initiates a sensitive action (e.g. cashier requests a ₹1,200 refund). System creates a
   `Pending` approval request. The target operation does **not** execute.
2. **Notification:** Eligible approving managers receive an immediate in-app notification and inbox alert.
3. **Decision:** An authorized manager reviews request details and submits `Approved` or `Rejected`, optionally
   including an auditable reason note.
4. **Execution:** Upon approval, Fastify backend atomically executes the sensitive action and commits the transaction.
   No action executes prior to required approval.
5. **Audit Trail:** The full request, initiator ID, approver ID, decision, timestamps, and execution result are
   immutably logged to `audit_log`.

##### 6.3 Approval Request States & Immutability

- **Allowed States:** `Pending`, `Approved`, `Rejected`, `Expired`, `Withdrawn`.
- **Allowed Transitions:**
  - `Pending` $\to$ `Approved`
  - `Pending` $\to$ `Rejected`
  - `Pending` $\to$ `Expired`
  - `Pending` $\to$ `Withdrawn`
- **Immutable Decisions:** `Approved` and `Rejected` decisions are permanent and immutable. Approvers cannot edit or
  overwrite a finalized decision. Any correction requires a separate reversal or corrective workflow.

##### 6.4 Expiry Policy

- **Default Expiry:** **15 minutes** from creation.
- **Configurable Range:** 5 minutes to 24 hours (controlled by Business Owner at tenant level).
- **Calculation:** Calculated from request creation timestamp. Existing pending requests retain original expiry when
  configuration changes.
- **Auto-Expiration:** Expired requests transition automatically to `Expired`. No action executes. Employee may submit a
  new request. Expired requests remain in audit history.

##### 6.5 Withdrawal by Initiator

- An initiating employee may withdraw their own pending request before manager action, transitioning it to `Withdrawn`.
- No action is executed, and approvers cannot approve a withdrawn request. Employees cannot withdraw requests created by
  others. Withdrawal is audited.

##### 6.6 Delegated Approval & Backup Approvers

- Business Owner can designate backup approvers for specified sensitive actions and outlets.
- Delegation requires an explicit start timestamp and end timestamp.
- Delegate must already possess the required approval permissions; delegation cannot grant unowned authority.
- Self-approval is strictly prohibited (`initiator_user_id != approver_user_id`).
- Delegated approvers cannot re-delegate their authority.
- Only Business Owner or explicitly authorized tenant administrator can create/modify delegation.
- Expired or revoked delegation immediately loses authority. All delegation events are audited.

##### 6.7 Fail-Closed Policy (No Eligible Approver)

- If no eligible approver is available on shift or logged in, the request remains in `Pending` status until acted upon,
  expired, or withdrawn.
- No automatic approval is ever granted. Employees cannot bypass approval by switching roles or retrying.
- The Business Owner is notified when an action is blocked with no eligible approver available. The action remains
  blocked until an authorized approver acts.

---

### 7. Tenant, Outlet, and Record-Level Authorization Scope

Authorization is fundamentally multidimensional: having the role of "Manager" does not confer permission to manage any
outlet anywhere.

```
+--------------------------------------------------------------------------------------------------+
|                               HIERARCHICAL AUTHORIZATION SCOPE                                   |
+--------------------------------------------------------------------------------------------------+
  [Tenant Scope]          --> Business Owner, Tenant Admin, Finance Controller (Tenant ID)
       |
       +---> [Outlet Scope]      --> Restaurant Manager, Cashier, Floor Staff (Outlet ID)
                  |
                  +---> [Station / Drawer Scope]  --> Specific POS Terminal or Shift Cash Drawer
                             |
                             +---> [Record-Level Authority]  --> Specific Exception or Bill
+--------------------------------------------------------------------------------------------------+
```

#### 7.1 Scope Boundaries

1. **Tenant-Wide Scope:** Granted exclusively to business owners, tenant administrators, and central finance
   controllers. Authorizes viewing aggregate business reporting, managing tenant catalog items, configuring outlet
   settings, and provisioning staff accounts. A tenant-wide user cannot operate across tenant boundaries.
2. **Assigned Outlet Scope (SP-01 Baseline):** A staff account is explicitly assigned to one or more specific outlets of
   their tenant (`outlet_assignments: [outlet_id_1, outlet_id_2]`). All operational and financial capabilities (ringing
   orders, recording payments, voiding, day close) are strictly constrained to the outlet context active in the request
   session.
3. **Station / Drawer Scope:** Within an outlet, specific operations (such as tendering cash or balancing a shift) are
   bound to an active register, physical terminal, or assigned cash drawer session.
4. **Record-Specific Authority:** For sensitive carried-forward exceptions or disputed transactions, authorization may
   require the actor to be assigned as the designated investigator or resolver.
5. **Constrained Platform Support Access (Choice 18.7):** If platform support access is included in V1, support
   operators operate under read-only system scopes for troubleshooting. They possess **zero authority** to execute
   financial transactions, alter tenant balances, void payments, or view raw customer PII.

#### 7.2 Strict Enforcement Rules

- **Anti-Tampering:** Scopes must be evaluated on the server using cryptographically secure session contexts or
  validated access tokens. A client cannot expand its scope by passing an arbitrary `outlet_id` in request headers or
  body parameters.
- **Cross-Outlet Rejection:** If Staff Member $A$ is assigned only to Outlet $1$, any request made by $A$ targeting an
  order, bill, or cash drawer belonging to Outlet $2$ (even within the same tenant) must be rejected immediately with an
  authorization failure.

---

### 8. Audit Evidence, Overrides & Rejected Authorization Attempts

In financial hospitality systems, proving _what was denied_ is as critical for fraud investigation as proving _what was
approved_.

#### 8.1 Mandatory Audit Record Attributes

For every sensitive or privileged operation (categories A-02 through A-17), the system must emit an immutable audit log
record containing:

1. **Authenticated Actor Context:** `actor_user_id`, `actor_tenant_id`, `effective_role`, and authenticated session
   identifier.
2. **Operational Scope:** `target_tenant_id`, `target_outlet_id`, `station_id` (where applicable).
3. **Target Resource:** `resource_type` (e.g., `ORDER`, `BILL`, `PAYMENT`, `RECEIPT`, `DAY_CLOSE`), `resource_id`.
4. **Action & Requested Transition:** Specific operation code (e.g., `PAYMENT_VOID`, `WALKOUT_WRITE_OFF`,
   `DAY_CLOSE_CARRY_FORWARD`).
5. **Secondary Approver Attribution:** If dual control or elevated override was utilized, `approver_user_id`, approval
   timestamp, and approver's authenticated credential reference.
6. **Business Justification & Evidence Reference:** Mandatory reason code (e.g., `WRONG_AMOUNT_ENTERED`,
   `CUSTOMER_WALKOUT`, `SOUNDBOX_NO_ALERT`), free-text manager note, and pointer to external evidence (e.g., EDC slip
   hash, bank transaction UTR).
7. **Execution Outcome:** `GRANTED_COMMITTED`, `DENIED_INSUFFICIENT_ROLE`, `DENIED_OUT_OF_SCOPE`,
   `DENIED_SELF_APPROVAL_VIOLATION`, or `DENIED_CONCURRENCY_CONFLICT`.

#### 8.2 Logging of Denied & Suspicious Attempts

The system must explicitly record audit events for:

- Any attempt by an actor to perform an operation outside their assigned outlet.
- Any attempt by an actor to approve their own privileged request where self-approval is forbidden.
- Repeated failed attempts (e.g., entering incorrect manager PINs or overrides).
- Any attempt to access resources across tenant boundaries (flagged as a severe security anomaly).

> **Privacy & Retention Boundary (DEC-072 / DEC-073):** Audit logs must record hashes or masked identifiers of payment
> instruments rather than raw payment card data or full customer bank account details. Audit retention periods remain
> subject to legal and CA confirmation under Blocker B-06 / KG-05. Capturing an audit record **does not** imply
> authorization was granted.

---

### 9. Permission Revocation, Stale Access & In-Flight Operations

When a staff member is terminated, suspended, or reassigned, the system must handle active sessions and concurrent
operations without data corruption or security loopholes.

```
+--------------------------------------------------------------------------------------------------+
|                     CONCURRENT REVOCATION & IN-FLIGHT OPERATION LIFECYCLE                        |
+--------------------------------------------------------------------------------------------------+
  [T0: Manager revokes Staff A's outlet assignment in Admin Console]
       |
       +---> [T1: Revocation committed to Authoritative Database]
                  |
                  +---> [T2: Staff A submits privileged payment void request]
                             |
                             +---> [T3: Server checks authoritative assignment]
                                        |
                                        +---> [RESULT: DENIED (403 Forbidden / Stale Authority)]
+--------------------------------------------------------------------------------------------------+
```

#### 9.1 Safety Rules for Authorization Lifecycle

1. **Immediate Revocation Enforcement:** When a user's outlet assignment is removed or role is downgraded, the
   authoritative authorization engine must reject subsequent privileged requests immediately. Stale client tokens or
   cached UI permissions must not allow continued privileged access.
2. **In-Flight Operation Concurrency:** If a privileged operation is _already mid-execution inside an active database
   transaction_ when a revocation occurs:
   - The transaction boundary determines the outcome: if the transaction committed before the revocation write locks the
     user record, the operation completes and is attributed to the user; if the transaction evaluates authorization
     after revocation is committed, it rolls back with an authorization error.
   - The outcome must be completely deterministic and audited.
3. **Retry Integrity:** A client retrying a denied request cannot bypass authorization by altering the client-side
   idempotency key or re-submitting with modified headers.
4. **Historical Attribution Preservation:** Revoking a staff member's credentials or deleting an outlet assignment
   **must never delete or nullify** that user's ID in historical audit trails, past day-close records, or previously
   recorded payments. Historical attribution remains permanent.
5. **No Cross-Scope Approval:** An approver cannot approve a privileged request unless the approver currently holds an
   active, unrevoked assignment in the exact outlet where the target resource resides.

---

### 10. Required Testable Invariants

Any authorization engine and operational workflow implementation in ASSO QR ORDER V1 must unconditionally satisfy the
following 12 testable invariants:

1. **[INV-18-01] Server-Side Authority:** Authorization decisions are evaluated and enforced exclusively on the
   authoritative backend. No client-side assertion, browser role claim, or UI state grants permission.
2. **[INV-18-02] Tenant Boundary Immutability:** An actor cannot view, mutate, approve, or close any record, order,
   bill, session, payment, or day close belonging to another tenant. Cross-tenant requests fail unconditionally.
3. **[INV-18-03] Outlet Assignment Enforcement:** A staff member cannot execute operational or financial actions on an
   outlet to which they are not currently assigned, even within their own tenant.
4. **[INV-18-04] Separation of Duties (Dual-Control Integrity):** Where dual control is required by policy, the
   approving actor ID must be distinct from the initiating actor ID ($U_{\text{approver}} \ne U_{\text{initiator}}$).
   Re-entering the initiator's credentials or PIN on the same device does not satisfy dual control.
5. **[INV-18-05] Evidence Supremacy Over Manager Override:** A manager authorization or override cannot turn unverified
   external payment evidence into a verified payment. Merchant-side confirmation remains mandatory under DEC-054.
6. **[INV-18-06] ZeroDue Evidence Invariant:** Settling a bill where target due $T = 0$ and received funds $N = 0$
   requires explicit, verifiable ZeroDue authorization evidence ($E$) recorded under SP-05.
7. **[INV-18-07] Gross Bill & Write-Off Immutability:** An authorized walkout write-off under SP-10 preserves the
   original gross bill total ($G$) and taxable base; authorization records the written-off amount as
   $\text{written\_off\_amount} = T - N$ without rewriting line items.
8. **[INV-18-08] Terminal Order Immutability:** No authorized role possesses the capability to resurrect, alter, or
   reopen an expired, rejected, cancelled, or otherwise terminal order.
9. **[INV-18-09] Carry-Forward Provenance Retention:** Authorizing an operational day close with carried-forward
   exceptions preserves the original transaction identity, original business date, and exception reason without
   re-dating or mutating history.
10. **[INV-18-10] Non-Circumvention of Invariants via Privileges:** No administrative or managerial role possesses the
    capability to bypass SP-03 / SP-10 session and bill closure rules (e.g., force-closing a table session without
    settling or writing off the bill).
11. **[INV-18-11] Stale Authority Invalidation:** Revoking an actor's outlet assignment or role takes effect immediately
    for all subsequent privileged requests; stale cached tokens cannot execute privileged financial actions.
12. **[INV-18-12] Permanent Historical Attribution:** Revoking, suspending, or removing a user account does not erase,
    anonymize, or mutate that user's historical audit attribution on previously committed transactions.

---

### 11. Decision Matrix & Open Governance Questions

The table below catalogs the primary open choices for SP-18. All options remain unapproved and require formal sign-off
from the indicated stakeholders.

| Decision ID     | Area & Alternatives                                                                                                                                                                                                                                                                                                                         | Established Constraints                                                              | Trade-offs & Operational Consequences                                                                                                                                                                                                                     | Required Reviewers                        | Dependencies                                |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------- |
| **Choice 18.1** | **Role Taxonomy vs. Granular Permissions**<br>• _Option 18.1A:_ Fixed Role Hierarchy (`Staff`, `Cashier`, `Manager`, `Owner`).<br>• _Option 18.1B:_ Granular Permission-Based Access Control (PBAC) with custom role bundles.<br>• _Option 18.1C:_ Hybrid (Standard preset roles with capability toggle overrides).                         | Staff belong to exactly 1 tenant; can have multiple outlet assignments (SP-01).      | • 18.1A is simple to configure and audit; rigid for unique store operating models.<br>• 18.1B provides infinite flexibility; introduces complex permission assignment overhead.<br>• 18.1C balances preset simplicity with operational edge cases.        | Product Owner + Architecture              | SP-01, SP-13                                |
| **Choice 18.2** | **Separation of Duties & Self-Approval Policy**<br>• _Option 18.2A:_ Single Authorized Actor (Permissive; relies on audit logs).<br>• _Option 18.2B:_ Mandatory Dual Control for all refunds, voids, write-offs, and carry-forward.<br>• _Option 18.2C:_ Risk-Based / Tiered (Single actor below monetary limit; dual control above).       | SP-16 Choice 16.3 remains open. Re-authentication does not equal dual control.       | • 18.2A avoids shift bottlenecks; high fraud exposure.<br>• 18.2B maximum security; deadlocks small outlets with 1 staff on duty.<br>• 18.2C balances staffing reality with loss prevention.                                                              | Product Owner + Operations + Compliance   | SP-16 Choice 16.3, SP-17 Choice 17.3, SP-10 |
| **Choice 18.3** | **Authorization Scope Granularity**<br>• _Option 18.3A:_ Tenant vs. Assigned Outlets only.<br>• _Option 18.3B:_ Outlet + Shift Cash Drawer / Terminal binding.<br>• _Option 18.3C:_ Outlet + Station + Explicit Shift Schedule time-window binding.                                                                                         | Server-side enforcement mandatory. Cross-tenant access strictly denied.              | • 18.3A straightforward to model; lacks terminal-level drawer security.<br>• 18.3B prevents cashiers from tendering on other cashiers' drawers.<br>• 18.3C prevents off-shift staff access; requires shift rostering engine.                              | Architecture + Security Lead              | SP-01, SP-04                                |
| **Choice 18.4** | **Privileged Financial Action Thresholds**<br>• _Option 18.4A:_ Uniform manager capability (Any manager can approve any amount).<br>• _Option 18.4B:_ Tiered approval limits (e.g., Shift Manager up to ₹1,000; General Manager above ₹1,000).<br>• _Option 18.4C:_ All write-offs and refunds require central Owner/Finance approval.      | Invariant 7 preserves gross bill total $G$. Voids are administrative corrections.    | • 18.4A gives complete local autonomy; risks rogue manager losses.<br>• 18.4B aligns with enterprise retail loss prevention; adds threshold config complexity.<br>• 18.4C eliminates local defalcation; causes extreme customer friction during disputes. | Chartered Accountant (CA) + Product Owner | SP-05, SP-07, SP-10, SP-17                  |
| **Choice 18.5** | **Session Revocation & In-Flight Concurrency**<br>• _Option 18.5A:_ Immediate database lookup on every privileged action.<br>• _Option 18.5B:_ Short-lived cryptographic tokens (e.g., 5-min TTL) with revocation blacklist.<br>• _Option 18.5C:_ Server-sent event (SSE) token revocation push to active terminals.                        | Stale credentials must not execute privileged financial actions.                     | • 18.5A guarantees 100% real-time accuracy; adds DB query load.<br>• 18.5B reduces DB load; leaves 5-minute exposure window.<br>• 18.5C complex socket infrastructure; prone to network partition gaps.                                                   | System Architect + Security Lead          | Invariant 11, VG-05                         |
| **Choice 18.6** | **Audit Log Storage & Retention Scope**<br>• _Option 18.6A:_ Dedicated append-only audit event table in primary database.<br>• _Option 18.6B:_ External structured log stream with cryptographic hash chaining.<br>• _Option 18.6C:_ Dual-write (Operational DB audit table + external compliance log sink).                                | Denied attempts and overrides must be captured. DEC-072/073 privacy rules apply.     | • 18.6A queryable via staff API; increases primary DB storage.<br>• 18.6B tamper-evident and scalable; harder to query from POS.<br>• 18.6C combines POS review with compliance safety; higher engineering cost.                                          | System Architect + CA / Compliance        | Blocker B-06, DEC-072, DEC-073              |
| **Choice 18.7** | **Platform Support Operator Access Boundaries**<br>• _Option 18.7A:_ Strictly zero business data access; logs sanitized of customer/tenant data.<br>• _Option 18.7B:_ Time-limited, customer-approved read-only support impersonation mode.<br>• _Option 18.7C:_ Break-glass emergency support access requiring dual tenant-owner approval. | Multi-tenant isolation is absolute. Support staff must not execute financial writes. | • 18.7A maximum privacy and security; difficult to troubleshoot stuck customer orders.<br>• 18.7B enables rapid support; requires consent workflow.<br>• 18.7C enterprise standard; complex to build for V1.                                              | Security Lead + Legal Counsel             | SP-01, SP-13, B-03                          |

---

### 12. Testable Acceptance Scenarios (Proposed)

The following 15 testable acceptance scenarios define the required safety behaviors across staff authorization,
privileged operations, and separation-of-duties workflows. Unresolved choices are explicitly identified.

#### Scenario 1: Staff Member Performs Permitted Action Within Assigned Outlet

- **Context:** Server $S$ is assigned to Outlet $1$ with capability `order:accept`.
- **Action:** $S$ accepts an incoming QR order for Table 3 in Outlet $1$.
- **Expected Safety Property:** Authorization succeeds. The order transitions to accepted status. The audit log records
  $S$'s user ID, Outlet $1$ context, and timestamp.
- **Open Choice Boundary:** Choice 18.1 (Role model) and DEC-040 order intake rules.

#### Scenario 2: Staff Member Attempts Action Outside Assigned Outlet

- **Context:** Server $S$ is assigned to Outlet $1$, but NOT to Outlet $2$ (both belonging to Tenant $T$).
- **Action:** $S$ sends an API request to accept an order in Outlet $2$.
- **Expected Safety Property:** Under Invariant INV-18-03, the request is rejected immediately with an authorization
  failure (`403 Forbidden`). No order state is mutated. A security audit event is logged recording the cross-outlet
  attempt.
- **Open Choice Boundary:** Choice 18.3 (Scope enforcement architecture).

#### Scenario 3: Actor Attempts to Access Record Belonging to Another Tenant

- **Context:** Actor $A$ is an authenticated Manager in Tenant $T_1$.
- **Action:** $A$ crafts a request to view or void a payment belonging to Tenant $T_2$.
- **Expected Safety Property:** Under Invariant INV-18-02, the request is rejected unconditionally (`403 Forbidden` or
  `404 Not Found` per isolation policy). No cross-tenant data leaks. A high-severity security alert is triggered.
- **Open Choice Boundary:** Invariant 2 (Non-negotiable architecture baseline).

#### Scenario 4: Cashier Records External Payment Without Merchant-Side Verification

- **Context:** Cashier $C$ tenders an order via UPI. The customer shows a screenshot on their personal phone, but the
  merchant soundbox does not alert and no credit appears in the merchant app.
- **Action:** $C$ attempts to mark the payment as verified.
- **Expected Safety Property:** Under Invariant INV-18-05 and DEC-054, verification must be rejected or blocked. A
  customer screenshot alone is insufficient. The cashier may only record the payment as unverified or log an unresolved
  exception under SP-08 / DEC-049.
- **Open Choice Boundary:** DEC-054 and SP-16 Choice 16.3.

#### Scenario 5: Cashier / Verifier Role Combination Evaluated Under Open SP-16 Choice 16.3

- **Context:** Cashier $C$ records an EDC card terminal slip in Outlet $1$.
- **Action:** $C$ immediately attempts to submit the verification record for the same payment.
- **Expected Safety Property:** Under SP-16 Choice 16.3, if single-cashier verification is approved, the verification
  succeeds with $C$ attributed as both recorder and verifier. If dual custody is approved, the verification is rejected
  with `DUAL_CONTROL_REQUIRED; verification must be performed by a distinct authorized verifier`.
- **Open Choice Boundary:** Preserves **SP-16 Choice 16.3** as an open Product Owner decision without treating dual
  custody as pre-approved.

#### Scenario 6: Staff Member Attempts to Approve Their Own Refund or Void

- **Context:** Cashier $C$ mistakenly entered an incorrect cash amount on Bill #101.
- **Action:** $C$ attempts to authorize a payment void or physical refund on Bill #101.
- **Expected Safety Property:** Under Invariant INV-18-04, self-approval policies are enforced:
  - Under Option 18.2A, if $C$ possesses void capability, it succeeds with an audit trail.
  - Under Option 18.2B/C, self-approval is rejected (`SELF_APPROVAL_PROHIBITED`); an independent manager ID must
    authorize the void or refund. Re-entering $C$'s own credentials does not bypass the block.
- **Open Choice Boundary:** Choice 18.2 (Separation of duties policy).

#### Scenario 7: Write-Off Request Submitted Without Required Authorization

- **Context:** A customer walks out without paying a ₹1,200 bill. Cashier $C$ attempts to close the bill by submitting a
  walkout write-off request.
- **Action:** Request submitted with Cashier $C$'s credentials.
- **Expected Safety Property:** Under SP-10 and Invariant INV-18-07, cashiers cannot authorize walkout write-offs. The
  request is rejected. The bill remains Open ($N < T$). A manager with explicit `bill:write_off` capability must
  authorize the action, recording the reason code and preserving gross bill total $G$.
- **Open Choice Boundary:** Choice 18.4 (Privileged action thresholds) and SP-10 governance.

#### Scenario 8: Operator Attempts ZeroDue Settlement Without Required Evidence

- **Context:** Bill #202 has total items ₹500, but a 100% discount was applied, resulting in $T = 0, N = 0$.
- **Action:** Cashier attempts to settle the bill without attaching a promo code or complimentary override.
- **Expected Safety Property:** Under Invariant INV-18-06 and SP-05, $N \ge T$ alone is insufficient when $T=0, N=0$.
  The settlement gate blocks closure. The operation fails until an authorized supervisor attaches valid ZeroDue
  authorization evidence ($E$).
- **Open Choice Boundary:** Choice 18.4 and SP-05 Invariant 2.

#### Scenario 9: Manager Attempts to Resolve Ambiguous or Unallocated Receipt

- **Context:** A ₹1,000 unallocated UPI payment exists in the SP-08 reconciliation queue. Manager $M$ attempts to link
  it to Bill #303.
- **Action:** $M$ submits receipt allocation request without providing the bank UTR or customer transaction reference.
- **Expected Safety Property:** System rejects the allocation. Under SP-08 / DEC-049, receipt allocation requires
  verifiable matching evidence. Once valid evidence is supplied and $M$'s authority is confirmed, allocation commits an
  append-only adjustment, attributing $M$ as the resolving actor.
- **Open Choice Boundary:** Choice 18.4 and SP-08 reconciliation governance.

#### Scenario 10: Operator Requests Audited Carry-Forward Close Under Open SP-17 Policy

- **Context:** An outlet attempts day close with two unresolved unallocated UPI receipts.
- **Action:** Shift Supervisor $S$ submits a request for an audited carry-forward operational close.
- **Expected Safety Property:** Under SP-17 Choice 17.3, if single-supervisor authorization is approved, the
  carry-forward close commits. If Restaurant Manager or Finance dual custody is required, $S$'s request is rejected with
  `INSUFFICIENT_AUTHORITY_FOR_CARRY_FORWARD`. The day close remains open until the required authority signs off.
- **Open Choice Boundary:** Preserves **SP-17 Choice 17.3** as an open Product Owner / Finance decision.

#### Scenario 11: Operator Attempts Closed-Day Correction Without Required Authority

- **Context:** Business date `2026-10-28` is formally closed. On `2026-10-30`, Outlet Manager $M$ attempts to reopen the
  closed day or modify its cash ledger directly.
- **Action:** $M$ invokes a day-correction endpoint.
- **Expected Safety Property:** Under Invariant INV-18-10 and SP-17 Choice 17.4, outlet managers cannot unilaterally
  reopen closed days. The action is rejected. If Model 17.4A (Append-Only) governs, direct ledger edits are impossible
  for all roles; corrections must occur via a current-date prior-period adjustment.
- **Open Choice Boundary:** Choice 18.4 and SP-17 Choice 17.4.

#### Scenario 12: Staff Member's Outlet Assignment Revoked During Active Session

- **Context:** Cashier $C$ is logged into POS at Outlet $1$. The Tenant Administrator revokes $C$'s assignment to Outlet
  $1$ from the central admin portal.
- **Action:** Two seconds later, $C$ attempts to record a cash payment on the active POS screen.
- **Expected Safety Property:** Under Invariant INV-18-11, the authoritative backend rejects the payment recording
  (`403 Forbidden: Outlet assignment revoked`). The client is forced to invalidate the operational session. No payment
  is recorded under stale credentials.
- **Open Choice Boundary:** Choice 18.5 (Session revocation architecture).

#### Scenario 13: Authorization Change Races with In-Flight Sensitive Operation

- **Context:** Cashier $C$ initiates a payment void. At the exact millisecond the database transaction begins, an
  administrator clicks "Suspend User" for $C$.
- **Action:** Both database transactions execute concurrently.
- **Expected Safety Property:** The outcome is strictly deterministic. Either the void transaction commits before
  suspension is recorded (and is fully audited with $C$'s valid pre-suspension credentials), or suspension commits first
  and the void aborts with an authorization failure. The system never leaves an un-audited or half-authorized state.
- **Open Choice Boundary:** Choice 18.5 and Architecture concurrency boundaries.

#### Scenario 14: Denied Privileged Action Retried Using Different Idempotency Key

- **Context:** Server $S$ attempts an unauthorized walkout write-off on Bill #505 and is rejected with `403 Forbidden`.
- **Action:** $S$ modifies the client request to supply a new `Idempotency-Key` and submits the identical payload again.
- **Expected Safety Property:** Changing the idempotency key does not bypass authorization. The request is evaluated
  against $S$'s capabilities and rejected again. The audit engine records the repeated unauthorized attempt.
- **Open Choice Boundary:** Invariant INV-18-01 and Architecture idempotency rules.

#### Scenario 15: Historically Valid Operation Audited After Staff Suspension/Removal

- **Context:** Cashier $C$ legitimately recorded a ₹2,500 cash payment on `2026-10-15`. On `2026-10-25`, $C$ is
  terminated and their user account is suspended.
- **Action:** An auditor inspects the payment ledger for `2026-10-15`.
- **Expected Safety Property:** Under Invariant INV-18-12, the payment record and audit trail permanently preserve $C$'s
  user ID, name, role at transaction time, and outlet attribution. Deleting or suspending an account never nullifies
  historical attribution.
- **Open Choice Boundary:** Choice 18.6 and DEC-072/DEC-073 data retention rules.

---

### 13. Governance, Review Sign-Off & Open Dependencies

This document formalizes candidate authorization matrices, separation-of-duties models, and scope enforcement rules as
proposed policy. It does not constitute an approved access-control specification, nor does it authorize database schema
creation or code changes.

| Governance Sphere                      | Reviewer Authority               | Item / Blocker                                                                                                                                           | Current Status                                    | Unlocks Upon Approval                                                                                                                                                                                                          |
| -------------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Product Owner Decisions**            | Product Owner                    | Choices 18.1, 18.2, 18.4 (Role taxonomy, cashier/verifier separation DEC-054, write-off thresholds, Blocker B-07, B-08)                                  | 🟡 **Partially Confirmed (01 Nov 2026)**          | Role hierarchy consolidated to Business Owner, optional Regional/Outlet managers, operational templates; sensitive-action approval framework approved. Specific threshold amounts and role-to-permission mappings remain open. |
| **System Architecture & AppSec**       | System Architect / Security Lead | Choices 18.1, 18.3, 18.5, 18.6, 18.7 (Server-side scope enforcement, token revocation, audit log storage, Invariants INV-18-01–INV-18-12)                | ⚪ **Pending Review**                             | OpenAPI contracts (`staff-v1.yaml`, `platform-v1.yaml`), Fastify authorization hooks, and session validation middleware.                                                                                                       |
| **Financial Operations & Legal**       | Operations Lead / Compliance     | Choices 18.2, 18.4, 18.7 (Dual-custody operational SOPs, shift supervisor limits, platform support data privacy B-06)                                    | ⚪ **Pending Review**                             | Store staffing guidelines, cashier training manuals, and internal restaurant audit controls.                                                                                                                                   |
| **Chartered Accountant & Tax Counsel** | Chartered Accountant             | Choices 18.4, 18.6, Blocker B-01, B-09, SP-09 (Statutory audit trail of authorizations, credit note signing authority, write-off tax deduction evidence) | ⚪ **Pending CA Confirmation**                    | Statutory financial reporting formats, tax audit trails, and financial exception settlement ledgers.                                                                                                                           |
| **Physical Schema Modeling**           | Database Lead                    | Migration M05 / M06 (Staff tables, role capabilities, outlet assignments, audit log tables)                                                              | 🟡 Gated on SP-01 / SP-13 / SP-16 / SP-17 / SP-18 | Implementing relational schemas, foreign keys, audit triggers, and database authorization constraints after governance approval.                                                                                               |

---

## 5. Review & Sign-Off Checklist

Before database migrations or domain code are written, the Product Owner and Chartered Accountant must record their
formal decisions against each item:

| Decision ID | Area                                       | Target Reviewer        | Sign-off Status                          | Approved Choice                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------- | ------------------------------------------ | ---------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **SP-01**   | Tenancy & Menu Scope                       | Product Owner          | ✅ **Confirmed (23 Oct 2026)**           | **SP-01A:** Option A (Single-business account; multi-outlet within tenant supported); **SP-01B:** Option A (Shared master menu with outlet availability & price overrides)                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **SP-02**   | Tax Profiles & Inclusivity                 | CA + Product Owner     | 🟡 **Partially Confirmed (30 Oct 2026)** | **Decision A Approved:** Base pricing with CRM-controlled CGST/SGST toggle. Subtotal in integer paise; tax disabled for initial dev slice; order-line price/tax snapshots preserved. Statutory GST rates, document types, and rounding remain pending CA confirmation (B-01).                                                                                                                                                                                                                                                                                                                                             |
| **SP-03**   | Order-to-Bill Binding                      | Product Owner          | ✅ **Confirmed (24 Oct 2026)**           | **SP-03A:** Option A (Atomic table session & bill creation on first acceptance/POS creation; subsequent orders attach); **SP-03B:** Option 2 (Nullable orders.bill_id until acceptance; counter binds at submission); **SP-03C:** Dual Enforcement (Partial unique index WHERE status = 'Open' + context row-locking)                                                                                                                                                                                                                                                                                                     |
| **SP-04**   | Order Numbering & 04:00 Cutoff             | Product Owner          | 🟡 **Partially Confirmed (30 Oct 2026)** | **Decision B Approved (SP-04A):** Sequential `#001` per outlet/business date, allocated atomically at release (`AwaitingStaffAcceptance` -> `Released`). Pending orders hold `daily_order_number = NULL`. Shared across QR/POS. Canonical statuses preserved. **Development Fallback Approved:** Outlet IANA timezone and server acceptance time determine local calendar date; resets at local midnight for dev slice. **SP-04B Open:** 04:00 production cutoff & timezone policy remain pending review.                                                                                                                 |
| **SP-05**   | ZeroDue Edge Case Rules                    | Product Owner          | ⚪ Pending                               | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **SP-06**   | Release Gate Separation                    | Product Owner          | ⚪ Pending                               | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **SP-07**   | Payment Holds & Partial Payment            | Product Owner          | ⚪ Pending                               | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **SP-08**   | Late Payment Handling                      | Product Owner          | ⚪ Pending                               | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **SP-09**   | Cashier Void vs. Document Timing           | CA + Product Owner     | ⚪ Pending                               | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **SP-10**   | Walkout Accounting & Bill Modeling         | Product Owner + CA     | ⚪ Pending                               | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **SP-11**   | Guest Session Lifetime & Customer Identity | Product Owner + Legal  | 🟡 **Partially Confirmed (01 Nov 2026)** | **PO Decisions Confirmed:** Mandatory customer name/mobile per order; e-bills to mobile; customer OTP as paid tenant entitlement (fresh per order); burst-tolerant rate limiting without fixed 3-order cap; outlet `Pause Ordering` switch; stateful opaque guest session token (hash stored, 2h idle / 6h absolute, HttpOnly cookie, table turnover Ready invalidation); separate 24h post-terminal tracking token; reusable customer CRM profile per tenant with immutable order snapshots. Anonymous ordering assumptions superseded. **Legal/DPDP review remains open (B-06).**                                       |
| **DEC-025** | Staff Authentication & MFA                 | Product Owner + AppSec | 🟡 **Partially Confirmed (01 Nov 2026)** | **PO Decisions Confirmed:** Supabase Auth for staff identity; Fastify verifies JWTs; ASSO DB authoritative for tenant, roles, and outlet assignments; single tenant per staff account in V1; email+password and mobile+password login; MFA mandatory for Super Admin, Business Owner, Regional Manager, Outlet Manager, optional initially for operational roles; Authenticator app primary, SMS backup; invite/activation lifecycle; immediate session/token revocation on deactivation; idle 1h / absolute 12h session lifetime. **Server-side revocation mechanism validation open.**                                  |
| **SP-18**   | Staff Hierarchy & RBAC Approvals           | Product Owner          | 🟡 **Partially Confirmed (01 Nov 2026)** | **PO Decisions Confirmed:** Duplicate Business Admin eliminated; Business Owner consolidated. Hierarchy: Super Admin -> Business Owner -> Regional Manager (opt) -> Outlet Manager (opt) -> Operational roles (Cashier, Waiter, Kitchen, Runner, Menu Manager). Orthogonal role/scope. Least-privilege delegation rules. In-app sensitive-action approval framework (Pending, Approved, Rejected, Expired, Withdrawn; immutable finalized decisions; default 15m expiry [5m-24h range]; initiator withdrawal; time-bounded delegated approval; fail-closed). **Specific threshold amounts and permission mappings open.** |

---

## 6. Decision History & Activity Log

| Date        | Decision ID                                                          | Status Change                      | Decider       | Approved Summary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------- | -------------------------------------------------------------------- | ---------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 23 Oct 2026 | **SP-01A** (Q-042, DEC-027)                                          | Proposed → **Confirmed**           | Product Owner | Approved single-business staff membership for V1. Staff may be assigned to multiple outlets of the same business tenant. Multi-business staff memberships are out of scope for V1. Cross-tenant access strictly denied.                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 23 Oct 2026 | **SP-01B** (Q-027, DEC-027)                                          | Proposed → **Confirmed**           | Product Owner | Approved shared business-level master menu for V1. Outlets inherit master catalog, can independently toggle availability, and optionally override master prices. Order lines snapshot name/price/tax at order time. Independent outlet catalogs out of scope for V1. Tax rates/profiles remain pending CA confirmation.                                                                                                                                                                                                                                                                                                                                          |
| 24 Oct 2026 | **SP-03** (SP-03A, SP-03B, SP-03C, Q-030, DEC-046)                   | Proposed → **Confirmed**           | Product Owner | Approved table session lifecycle and order-to-bill binding. Dine-in table session and single bill created atomically upon first staff acceptance (QR) or creation (POS); subsequent orders attach to open bill. Pending QR orders have bill_id = NULL until acceptance. Exactly one open session per context enforced via partial unique index WHERE (status = 'Open') and serialized context row-lock. Lifecycle: Open / Closed.                                                                                                                                                                                                                                |
| 30 Oct 2026 | **SP-02** (Decision A, Q-001, Q-002, DEC-028-TAX)                    | Proposed → **Partially Confirmed** | Product Owner | Approved base pricing with CRM-controlled CGST/SGST toggle. Menu prices displayed as base prices; integer paise subtotal; CRM setting controls CGST/SGST addition; bill views distinguish subtotal, tax components, and total; immutable snapshots preserved. Tax disabled for initial dev slice. Statutory GST rates, document types, and rounding remain open for CA review (B-01).                                                                                                                                                                                                                                                                            |
| 30 Oct 2026 | **SP-04A** (Decision B, Q-034, DEC-034, B-09)                        | Proposed → **Confirmed**           | Product Owner | Approved human-readable order numbering: sequential `#001` format per outlet/business date, allocated atomically when staff acceptance transitions order from `AwaitingStaffAcceptance` to `Released`. Pending orders carry `daily_order_number = NULL`. QR and POS share sequence. Canonical statuses strictly preserved. 04:00 business-day cutoff (SP-04B) remains unresolved.                                                                                                                                                                                                                                                                                |
| 30 Oct 2026 | **SP-04** (Development Business-Date Fallback, Q-034, DEC-034, B-09) | Proposed → **Partially Confirmed** | Product Owner | Approved development-only business-date fallback: outlet configured IANA timezone and server acceptance time determine order local calendar business date; numbering resets at local midnight for the first dev slice only. Atomic allocation at release transition to `Released`. Production 04:00 cutoff remains unresolved.                                                                                                                                                                                                                                                                                                                                   |
| 01 Nov 2026 | **SP-11** (Q-050, Q-051, DEC-023, DEC-031, B-06)                     | Proposed → **Partially Confirmed** | Product Owner | Approved customer identity & guest session model. Mandatory name & mobile per order in V1; e-bills to mobile; customer OTP as paid tenant entitlement (fresh per new order, verified order profile matching without auto-merging unverified orders); separate marketing consent; burst-tolerant rate limiting without fixed 3-order cap; outlet `Pause Ordering` switch; stateful opaque guest session token (hash stored, 2h idle / 6h absolute, HttpOnly cookie, table turnover Ready invalidation); separate 24h post-terminal order tracking token. Anonymous ordering assumptions explicitly superseded. DPDP legal/privacy review remains open under B-06. |
| 01 Nov 2026 | **DEC-025** (Q-042, DEC-025, DEC-027, DEC-061)                       | Proposed → **Partially Confirmed** | Product Owner | Approved Supabase Auth for staff authentication. Fastify verifies Supabase JWTs; ASSO database authoritative for tenant, roles, and outlet assignments; single tenant per staff account in V1. Email+password and mobile+password login; mandatory MFA for Super Admin, Business Owner, Regional Manager, Outlet Manager, optional initially for operational roles; Authenticator app primary, SMS backup; invite/activation lifecycle; immediate session/token revocation on deactivation; idle 1h / absolute 12h session lifetime. Server-side session revocation mechanism validation remains open.                                                           |
| 01 Nov 2026 | **SP-18** (Q-024, DEC-053, DEC-054, DEC-061)                         | Proposed → **Partially Confirmed** | Product Owner | Approved staff hierarchy, role templates, least-privilege delegation, and sensitive-action approval framework. Consolidated Business Admin into Business Owner. Hierarchy: Super Admin -> Business Owner -> Regional Manager (opt) -> Outlet Manager (opt) -> Operational roles. Orthogonal role and outlet scope. Least-privilege delegation rules. In-app sensitive-action approval workflow (Pending, Approved, Rejected, Expired, Withdrawn; immutable finalized decisions; default 15m expiry [5m-24h range]; initiator withdrawal; time-bounded delegated approval; fail-closed). Specific threshold amounts and role-to-permission mappings remain open.  |
