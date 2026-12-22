# ASSO QR Order — Initial Business-Schema Migration Plan

**Version:** 1.0.0  
**Date:** 24 October 2026  
**Status:** **PLANNING ONLY — Zero DDL Applied** (Awaiting Product Owner Authorization to Implement)  
**Authority:** Aligned with Decision Register v0.7, Project Blueprint v0.2 §4/§11, Confirmed SP-01A, SP-01B, SP-03A, SP-03B, and SP-03C.

---

## 1. Executive Summary & Non-Negotiable Guardrails

This document defines the structural migration plan and dependency sequence for introducing business schemas into the ASSO QR Order monorepo.

> [!CAUTION] **Strict Planning Boundary (Agent Rule §0):**  
> This document is an **architectural plan only**. In accordance with Phase 1 gates:
> - **Zero Drizzle schema files** are generated or edited in `packages/db`.
> - **Zero SQL migrations** are generated or applied to hosted Supabase.
> - **Zero database tables, enums, triggers, or policies** are created.
> - Business DDL execution is strictly blocked until the Product Owner explicitly authorizes migration creation.

### Preserved Foundation Invariants

1. **Primary Development Database:** Hosted Supabase PostgreSQL instance (`aws-0-ap-south-1.pooler.supabase.com`, project `yznwzcouhqgnovwqcgla`).
2. **Single Migration Authority:** Drizzle Kit (`packages/db/migrations` via `pnpm db:migrate`) is the sole canonical migration runner. Supabase CLI migrations are explicitly suppressed to prevent diverging schema histories.
3. **Least-Privilege Separation:**
   - **`APP_DATABASE_URL`:** Application runtime executes strictly as `asso_app_user` (`rolbypassrls = false`, least-privilege DML).
   - **`MIGRATION_DATABASE_URL`:** Schema migrations execute strictly as `postgres` over port 5432 (Session Pooler or Direct Host).
4. **Client-Backend Isolation:** Next.js (`apps/web`) must never import database drivers or execute SQL queries. All data access occurs via Fastify backend services.

---

## 2. Area A: Foundation, Tenancy, Staff & Catalog Schema

### 2.1 Multi-Tenant Hierarchy & Outlets

- **Tenants (`tenants`):**
  - Represents the business entity (e.g. restaurant brand/company).
  - Primary key: `id UUID DEFAULT gen_random_uuid() PRIMARY KEY`.
  - Attributes: `name TEXT NOT NULL`, `slug TEXT NOT NULL UNIQUE`, `status TEXT NOT NULL` (e.g. `Sandbox`, `Active`, `Suspended`), `created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()`.
- **Outlets (`outlets`):**
  - Represents physical venue locations belonging to a tenant.
  - Primary key: `id UUID DEFAULT gen_random_uuid() PRIMARY KEY`.
  - Composite tenancy: `tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT`.
  - Attributes: `name TEXT NOT NULL`, `timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata'`, `address JSONB`, `is_active BOOLEAN NOT NULL DEFAULT true`.
  - Composite constraint: `UNIQUE (tenant_id, id)` to enable composite foreign keys in child tables.

### 2.2 Staff Identity & Outlet Scope (SP-01A Confirmed)

Per **SP-01A** (Confirmed 23 Oct 2026):
- Single-business membership in V1; staff credentials belong strictly to a single business tenant.
- Staff may be assigned to multiple outlets within that business tenant; cross-tenant access is strictly denied.
- **Tables:**
  - **`staff_users`:** `(id, tenant_id, email, password_hash, role, is_active, created_at)` with `FOREIGN KEY (tenant_id) REFERENCES tenants(id)`.
  - **`staff_outlet_assignments`:** `(tenant_id, staff_user_id, outlet_id, assigned_at)` with composite foreign keys:
    - `FOREIGN KEY (tenant_id, staff_user_id) REFERENCES staff_users(tenant_id, id) ON DELETE CASCADE`
    - `FOREIGN KEY (tenant_id, outlet_id) REFERENCES outlets(tenant_id, id) ON DELETE CASCADE`
    - `PRIMARY KEY (tenant_id, staff_user_id, outlet_id)`

### 2.3 Catalog & Menu Ownership Model (SP-01B Confirmed)

Per **SP-01B** (Confirmed 23 Oct 2026):
- Shared business-level master catalog; all outlets inherit the tenant master menu.
- Outlets independently toggle item availability and optionally override prices.
- **Tables:**
  - **`menu_categories`:** `(id, tenant_id, name, display_order, is_active)` with `UNIQUE (tenant_id, id)`.
  - **`menu_items`:** `(id, tenant_id, category_id, name, description, master_price_paise, is_active, created_at)`.
    - Monetary amounts: integer paise (INR × 100).
    - Foreign keys: `(tenant_id, category_id) REFERENCES menu_categories(tenant_id, id)`.
    - Composite key: `UNIQUE (tenant_id, id)`.
  - **`menu_item_outlet_overrides`:** `(tenant_id, outlet_id, menu_item_id, is_available, override_price_paise, updated_at)`:
    - Composite foreign keys:
      - `FOREIGN KEY (tenant_id, outlet_id) REFERENCES outlets(tenant_id, id) ON DELETE CASCADE`
      - `FOREIGN KEY (tenant_id, menu_item_id) REFERENCES menu_items(tenant_id, id) ON DELETE CASCADE`
    - `PRIMARY KEY (tenant_id, outlet_id, menu_item_id)`.
- **Blocked Taxonomy:** Tax classification and GST rates on menu items remain blocked pending Chartered Accountant resolution (SP-02 / B-01).

---

## 3. Area B: Service Contexts & Dine-In Session Lifecycle

### 3.1 Service Contexts & Generation Counter

- **`service_contexts`:**
  - Physical ordering context (table, counter, pickup station).
  - Primary key: `(tenant_id, outlet_id, id)`.
  - Attributes:
    - `context_type TEXT NOT NULL`: `'DineIn'` vs `'CounterTakeaway'`.
    - `label TEXT NOT NULL`: e.g. `'Table 4'`, `'Counter 1'`.
    - `context_generation INTEGER NOT NULL DEFAULT 1`: Incremented upon table session closure to invalidate stale guest scan sessions (DEC-045).
    - `is_active BOOLEAN NOT NULL DEFAULT true`.
    - `uses_table_session BOOLEAN NOT NULL`: Explicit policy flag (DEC-044), `true` for dine-in tables, `false` for counter/takeaway.

### 3.2 Canonical Table Session Lifecycle (SP-03A, SP-03C Confirmed)

- **`table_sessions`:**
  - Represents an active physical party dining at a table context.
  - Lifecycle States: Exactly **`Open`** and **`Closed`** (Decision Register v0.7 §5.4).
  - Primary key: `id UUID DEFAULT gen_random_uuid() PRIMARY KEY`.
  - Tenant scope: `(tenant_id, outlet_id, context_id) REFERENCES service_contexts(tenant_id, outlet_id, id)`.
  - Attributes: `status TEXT NOT NULL CHECK (status IN ('Open', 'Closed'))`, `opened_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()`, `closed_at TIMESTAMPTZ`.

### 3.3 Exactly One Open Session Invariant (SP-03C Confirmed)

Per **SP-03C** (Confirmed 24 Oct 2026), enforced via **Dual Enforcement**:
1. **Database-Level Partial Unique Index:**
   ```sql
   CREATE UNIQUE INDEX idx_table_sessions_single_open
   ON table_sessions (tenant_id, outlet_id, context_id)
   WHERE (status = 'Open');
   ```
2. **Transactional Row-Locking Concurrency Control:**
   - Any transaction attempting to create a table session or accept the first order must execute:
     ```sql
     SELECT id, context_generation FROM service_contexts
     WHERE tenant_id = $1 AND outlet_id = $2 AND id = $3
     FOR UPDATE;
     ```
   - Serializes competing order acceptances or POS table creations, completely eliminating race conditions.

### 3.4 Atomic Creation & Order-to-Bill Binding (SP-03A, SP-03B Confirmed)

- **Trigger for Session & Bill Creation (SP-03A):**
  - QR scan alone: Does **not** create a session or bill.
  - First accepted QR dine-in order: Backend atomically creates `table_sessions` row (`status = 'Open'`) and its single `bills` row.
  - First staff POS dine-in order: Backend creates `table_sessions` and `bills` immediately.
  - Subsequent accepted dine-in orders: Attach to the existing open session's bill.
  - Counter/takeaway orders: Create an independent bill per order; no table session created (`uses_table_session = false`).
- **Order-to-Bill Association (SP-03B):**
  - Pending QR dine-in orders have `orders.bill_id IS NULL` while in `AwaitingStaffAcceptance`.
  - On staff acceptance, `orders.bill_id` is atomically assigned to the session bill in the same transaction as the status transition to `Released`.
  - POS orders and counter/takeaway orders bind `bill_id` at creation (`NOT NULL`).
  - Database check constraint enforces integrity:
    ```sql
    CHECK (
      (status = 'AwaitingStaffAcceptance' AND bill_id IS NULL)
      OR
      (status != 'AwaitingStaffAcceptance' AND bill_id IS NOT NULL)
    );
    ```

---

## 4. Area C: Orders, Bills, Payments & Financial Integrity

### 4.1 Order Lines & Immutable Historical Snapshots

- **`orders`:**
  - Attributes: `(id, tenant_id, outlet_id, context_id, bill_id, status, order_type, guest_session_id, released_at, business_date, daily_order_number, created_at, accepted_at, terminal_at)`.
  - Canonical Persisted Statuses (`status TEXT NOT NULL`):
    ```sql
    CHECK (status IN (
      'AwaitingStaffAcceptance', 'AwaitingPayment', 'Released', 'Completed', 'Rejected', 'Expired', 'Cancelled'
    ))
    ```
    *(Strictly rejects non-canonical values: `Draft` is an unpersisted cart state; `Preparing` and `Ready` belong to child `kitchen_tickets.status`; `Accepted` is an atomic release transition event).*
  - Canonical Lifecycle Release Marker: `released_at TIMESTAMPTZ NULL` is the persisted timestamp populated atomically upon kitchen release (`Released`), distinguishing unreleased orders and pre-release cancellations (`released_at IS NULL`) from active, completed, or post-release cancelled orders (`released_at IS NOT NULL`).
  - Numbering lifecycle (SP-04 Option A proposed): `business_date DATE NULL` and `daily_order_number INTEGER NULL` are unassigned (`NULL`) while pre-release (`AwaitingStaffAcceptance`, `AwaitingPayment`), and assigned atomically upon release to kitchen (`Released`).
  - State-Aware Coherence Constraint (`chk_orders_release_numbering_coherence`):
    ```sql
    CONSTRAINT chk_orders_release_numbering_coherence CHECK (
      -- 1. Pre-release active and terminal states: release marker and numbering MUST be NULL
      (
        status IN ('AwaitingStaffAcceptance', 'AwaitingPayment', 'Rejected', 'Expired')
        AND released_at IS NULL
        AND business_date IS NULL
        AND daily_order_number IS NULL
      )
      OR
      -- 2. Post-release active and completed states: release marker and numbering MUST be NOT NULL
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
  - Integrity Architecture Boundaries:
    - *Database Constraint:* Guarantees static row-level coherence across all 7 canonical statuses, preventing pre-release rows from holding numbering/release timestamps and post-release rows from lacking them.
    - *Release Transaction:* Atomically computes `business_date` (server clock + outlet timezone/cutoff), increments `outlet_order_counters`, sets `daily_order_number`, sets `released_at = clock_timestamp()`, binds `bill_id`, and writes `ORDER_RELEASED` outbox event in one ACID commit.
    - *Application Domain Logic:* Validates lifecycle state machine transitions, availability, payment gate coverage, manager authorization for post-release cancellation, and idempotent request deduplication.
  - Partial unique index: `(tenant_id, outlet_id, business_date, daily_order_number) WHERE daily_order_number IS NOT NULL`.
  - Foreign key: `(tenant_id, outlet_id, bill_id) REFERENCES bills(tenant_id, outlet_id, id)`.
- **`order_lines`:**
  - Ordered items must capture an immutable snapshot at placement time to prevent menu price changes from retroactively mutating historical orders.
  - Attributes:
    - `menu_item_id UUID NOT NULL REFERENCES menu_items(id)`
    - `snapshot_item_name TEXT NOT NULL`
    - `snapshot_unit_price_paise INTEGER NOT NULL` (integer paise)
    - `quantity INTEGER NOT NULL CHECK (quantity > 0)`
    - `subtotal_paise INTEGER NOT NULL`
    - `tax_profile_snapshot JSONB` (Structure blocked by SP-02)

### 4.2 Bills & Derived Payment Status

- **`bills`:**
  - Represents the financial liability for a dining session or counter order.
  - Single bill per dine-in table session; one bill per counter/takeaway order.
  - Attributes:
    - `session_id UUID NULL REFERENCES table_sessions(id)` (NULL for counter orders)
    - `subtotal_paise INTEGER NOT NULL DEFAULT 0`
    - `tax_paise INTEGER NOT NULL DEFAULT 0`
    - `round_off_paise INTEGER NOT NULL DEFAULT 0`
    - `total_payable_paise INTEGER NOT NULL DEFAULT 0` ($T$)
    - `status TEXT NOT NULL CHECK (status IN ('Open', 'Closed'))` (Proposed Option A — pending PO sign-off on SP-10)
    - `closure_kind TEXT NULL CHECK (closure_kind IN ('Settled', 'WrittenOff'))`
    - `written_off_amount_paise INTEGER NOT NULL DEFAULT 0`
    - `closed_by_staff_id UUID NULL REFERENCES staff_users(id)`
    - `closure_reason TEXT NULL`
    - `closed_at TIMESTAMPTZ NULL`
- **Proposed Integrity Constraints (Option A):**
  - `CONSTRAINT chk_bills_status_closure_coherence CHECK ((status = 'Open' AND closure_kind IS NULL AND closed_at IS NULL AND closed_by_staff_id IS NULL AND closure_reason IS NULL AND written_off_amount_paise = 0) OR (status = 'Closed' AND closure_kind IS NOT NULL AND closed_at IS NOT NULL AND closed_by_staff_id IS NOT NULL))`
  - `CONSTRAINT chk_bills_closure_kind_integrity CHECK ((status = 'Closed' AND closure_kind = 'Settled' AND closed_by_staff_id IS NOT NULL AND written_off_amount_paise = 0 AND closure_reason IS NULL) OR (status = 'Closed' AND closure_kind = 'WrittenOff' AND written_off_amount_paise > 0 AND closed_by_staff_id IS NOT NULL AND closure_reason IS NOT NULL AND closure_reason ~ '\S') OR (status = 'Open'))`
- **Payment Formula Invariant (DR v0.7 §5.5, DEC-042):**
  - **Payment status is derived, never stored.**
  - Let $T = \text{adjusted bill total}$, $N = \text{net valid non-voided payments}$.
  - Derived status:
    - If $N = 0$: `Unpaid`
    - If $0 < N < T$: `PartiallyPaid`
    - If $N \ge T$: `FullyPaid`
  - The database table `bills` must **never** contain a `payment_status` column.

### 4.3 Payments Ledger & Idempotency

- **`payments`:**
  - Append-only financial ledger.
  - Attributes:
    - `id UUID PRIMARY KEY`, `tenant_id UUID`, `outlet_id UUID`, `bill_id UUID`
    - `payment_method TEXT NOT NULL` (e.g. `'Cash'`, `'UPI'`, `'Card'`)
    - `amount_paise INTEGER NOT NULL CHECK (amount_paise > 0)`
    - `reference_id TEXT NULL` (Mandatory for card/UPI under DEC-054)
    - `is_voided BOOLEAN NOT NULL DEFAULT false`
    - `idempotency_key TEXT NOT NULL`
    - `recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()`
  - Unique constraint: `UNIQUE (tenant_id, outlet_id, idempotency_key)` preventing duplicate payments.

### 4.4 Settlement vs. Write-Off Closure

1. **Ordinary Settlement ($N \ge T$):**
   - Customer pays full liability (or authorized ZeroDue).
   - Session bill closes cleanly. Table session transitions `status = 'Closed'`.
   - `context_generation` increments on `service_contexts`.
2. **Manager-Authorized Write-Off ($N < T$):**
   - E.g. Guest walkout after food service.
   - Requires explicit manager authorization, logged reason, and re-authentication (DEC-022).
   - Records `written_off_amount = T - N` and `closure_kind = 'WriteOff'`.
   - Invariant: A write-off must **never** alter gross payable total $T$, alter the taxable base, or edit an issued document.
   - Gateway refund execution is excluded in V1; only manual refund record logging is supported (DEC-037).

---

## 5. Area D: Migration Sequence & Dependency Matrix

The schema must be introduced in sequential, isolated migration packages. No migration may be generated until its prerequisites and blocking decisions are confirmed.

```
M01: Tenancy & Outlets ──► M02: Staff & Assignments ──► M03: Menu Catalog & Overrides
                                                                │
                                                                ▼
M05: Orders & Order Lines ◄── M04: Service Contexts, Sessions & Bills
         │
         ▼
M06: Payments & Ledger ────► M07: Row-Level Security (RLS) Policies
```

### Migration Dependency Matrix

| Migration Group | Target Tables | Prerequisites | Enabling Decisions (Confirmed) | Blocking Decisions (Open / Provisional) | Required Concurrency & Integration Tests |
|---|---|---|---|---|---|
| **M01: Tenancy** | `tenants`, `outlets` | Database Foundation (`asso_app_user` provisioned) | DEC-025, SP-01A | — | Isolation test: Cross-tenant outlet query denial |
| **M02: Staff** | `staff_users`, `staff_outlet_assignments` | M01 | SP-01A | Platform admin MFA/audit (DEC-027) | Constraint test: Multi-business assignment rejection |
| **M03: Catalog** | `menu_categories`, `menu_items`, `menu_item_outlet_overrides` | M01 | SP-01B | **SP-02 (Tax Profiles & GST Rates)** | Override test: Outlet price override & availability toggle |
| **M04: Contexts & Sessions** | `service_contexts`, `table_sessions`, `bills` | M01 | SP-03A, SP-03C, DEC-044 | **Pre-schema naming blocker: `ClosedWriteOff` vs `ClosedWrittenOff`** | Concurrency test: Competing concurrent table session creation (Invariant 4) |
| **M05: Orders** | `orders`, `order_lines` | M03, M04 | SP-03B, DEC-046 | **SP-04 (Order numbering & 04:00 cutoff)**, SP-02 (line tax) | Integrity test: `bill_id IS NULL` and `chk_orders_release_numbering_coherence` validation |
| **M06: Payments** | `payments`, `payment_exceptions` | M04, M05 | DEC-037, DEC-042 | **SP-07/08 (Payment holds & partial payment)**, DEC-054 | Idempotency test: Concurrent duplicate payment submission |
| **M07: RLS Policies** | Tenant RLS on all tenant tables | M01–M06 | VG-01 PoC | Final schema DDL approval | RLS penetration test: Runtime role cross-tenant leakage assertion |

### Explicitly Unresolved Dependencies (Blocking Specific Columns/Enums)

1. **SP-02 (Tax Profiles & Inclusivity):** Blocks GST rate columns, tax component breakdowns (CGST/SGST), tax profile references, and price inclusivity flags on `menu_items` and `order_lines`.
2. **SP-04 (Human-Readable Order Numbering & 04:00 Cutoff):** Blocks order counter formatting, business-day cutoff date column logic, and release-assigned `business_date` lifecycle confirmation.
3. **SP-05 & SP-06 (ZeroDue & Release Gate Separation):** Blocks zero-due approval flag and release-gate trigger columns.
4. **SP-07 & SP-08 (Payment Holds & Late Payments):** Blocks `hold_until`, `needs_manager_resolution`, and late-payment reconciliation states.
5. **SP-09 & SP-10 (Statutory Tax Documents & Walkout Accounting):** Blocks tax document numbering, statutory invoice issuance tables, and credit note references.
6. **SP-11 (Guest Session Lifetime & Anonymity):** Blocks guest session token metadata columns and retention timestamps.

---

## 6. Area E: Canonical Inconsistency Register

### Pre-Schema Blocker: `ClosedWriteOff` vs. `ClosedWrittenOff`

A direct naming discrepancy exists across authoritative reference materials:

| Source Document | Location | Status Identifier Used | Context Description |
|---|---|---|---|
| **Decision Register v0.7** | §5.5, Table 5.5 | `ClosedWrittenOff` | Table 5.5 bill closure: "`ClosedWrittenOff` is a closure kind with the written-off amount, reason and authorizer." |
| **SP-10 Draft / Decision Sprint** | §4.2, Section 5 | `ClosedWriteOff` | Text discussing walkout closure: "Bill status becomes `ClosedWriteOff`." |

### Separation of Closure Kind from Bill Status (Pre-Schema Blocker for M04)

In domain modeling, conflating "Bill Status" with "Closure Kind" creates semantic ambiguity:
- **Bill Status (Lifecycle):** Reflects whether the bill is actively collecting lines/payments (`Open`) or terminal/immutable (`Closed`).
- **Closure Kind (Classification):** When a bill is `Closed`, its `closure_kind` captures *how* it was closed:
  - `Settled` (ordinary full settlement $N \ge T$ or authorized zero-due)
  - `WrittenOff` (unpaid walkout authorized by manager when $N < T$)

> [!WARNING] **Modeling Recommendation Ready for Product Owner Sign-Off:**  
> A detailed evaluation of **Option A** (Separate Status and Closure Kind) versus **Option B** (Compound Status `ClosedSettled` / `ClosedWrittenOff`) has been prepared in [`docs/decisions/next-decision-sprint.md §SP-10`](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/docs/decisions/next-decision-sprint.md).
> 
> **Recommended Default (`PROPOSED — NOT APPROVED`):**  
> Adopt **Option A**:
> - `status`: strictly `'Open'` or `'Closed'`.
> - `closure_kind`: `NULL` while `Open`; `'Settled'` or `'WrittenOff'` when `Closed`.
> - Strictly enforced via SQL check constraints `chk_bills_status_closure_coherence` and `chk_bills_closure_kind_integrity`.
> 
> Schema definitions and migrations for `M04` (`bills`) remain on hold until the Product Owner formally confirms Option A.

---

## 7. Migration Authority & Execution Protocol (When Authorized)

When implementation is officially authorized by the Product Owner:

1. **Schema Authoring:** Schemas are written strictly in `packages/db/src/schema/*.ts`.
2. **SQL Generation:** Generated via `pnpm db:generate` (`drizzle-kit generate`). Every generated SQL file is committed to `packages/db/migrations/` and inspected for:
   - Tenant foreign keys and composite constraints.
   - Covering indexes on foreign keys and tenant columns.
   - Zero destructive operations (`DROP`, `TRUNCATE`) without explicit sign-off.
3. **Migration Execution:** Applied via `pnpm db:migrate` using `MIGRATION_DATABASE_URL` (administrative role `postgres`).
4. **Verification:** Validated via automated test suites run against `APP_DATABASE_URL` (restricted role `asso_app_user`), asserting that application queries operate under least-privilege RLS constraints.
