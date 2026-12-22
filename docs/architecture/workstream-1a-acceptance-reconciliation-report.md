# Workstream 1A Acceptance Reconciliation & Verification Report
## Independent Business, Menu and Administration

**Authority:** Product Owner  
**Directive:** `PO-DIR-ASSO-WORKSTREAM-1A-ACCEPTANCE-RECONCILIATION-01`  
**Milestone:** Workstream 1A — Business, Menu and Administration  
**Mode:** Acceptance Reconciliation and Read-Only Verification  
**Previous Baseline:** Phase 2F Accepted Baseline (668 passing individual tests across 30 suites)  
**Current Monorepo Status:** IMPLEMENTATION COMPLETE & RECONCILED (696 passing individual tests across 30 suites)  
**Database Schema Baseline:** Migrations `0000_clammy_sway.sql` through `0024_kitchen_fulfillment_foundation.sql` strictly FROZEN (0 new migrations)  
**Deliverable Status:** READY FOR PRODUCT OWNER MANUAL LOCALHOST ACCEPTANCE (Verdict A)  

---

## 1. Executive Summary & Reconciliation Objective

Pursuant to directive `PO-DIR-ASSO-WORKSTREAM-1A-ACCEPTANCE-RECONCILIATION-01`, this report completes the formal acceptance reconciliation and verification audit for **Workstream 1A: Independent Business, Menu and Administration**.

The objectives of this reconciliation are:
1. **Correct Product Owner Decision Records:** Resolve documentation conflations in decision registers and previous reports regarding `SP-21`, `KG-03`, `DEC-030`, and `SP-11`.
2. **Inspect Codebase for Conflicting Behavior:** Verify whether any Workstream 1A code implemented conflicting behavior for QR token reprints or menu modifiers.
3. **Reconcile Monorepo Test & Suite Counts:** Resolve the runner suite discrepancy between the Phase 2F certified baseline (30 suites) and the early Workstream 1A draft narrative (claiming 40 suites), providing exact per-file counts and mathematical proofs.
4. **Reconcile Frontend App Router Inventory:** Clarify the physical App Router structure (9 page routes + 1 layout shell = 10 files).
5. **Audit Localhost Demo Harness Safety:** Verify network isolation, environment guardrails, in-memory PGlite containment, remote cloud rejection, and deterministic seed idempotency.
6. **Verify Scope Boundaries:** Confirm that Workstream 1A implemented strictly its authorized administrative scope (ADM-001, ADM-002, ADM-005, ADM-009, manual 86ing) while excluding deferred or downstream features (ADM-008 automated inventory, SP-21 modifier engine, SP-11 customer session issuance, KG-03 QR rotation, live payment gateways).
7. **Deliver Final Acceptance Verdict:** Establish conclusive readiness for the Product Owner's manual localhost browser walkthrough.

---

## 2. Corrected Product Owner Decision Records

The decision registers and implementation report have been audited and updated to accurately reflect the Product Owner's approved policies.

### 2.1 SP-21: Menu Modifier Hierarchy Architecture (Alternative 2)
- **Approved Policy:** Alternative 2 (Relational Master Modifier Groups).
  - Reusable master modifier groups managed at the tenant/business level.
  - Many-to-many (`M:N`) menu-item associations.
  - Configurable selection rules: required vs. optional groups, single-select vs. multi-select behavior, and minimum/maximum selection bounds (`min_selections`, `max_selections`).
  - Pricing: Non-negative integer-paise add-on pricing (`price_delta_paise >= 0`).
  - Immutability: Immutable order-line modifier snapshots captured at order submission time.
  - Structure: Zero nested modifier groups in initial V1 release.
- **Scope Allocation:** **Scope 1B (Menu Modifiers & Item Customization)**. Excluded from Workstream 1A.
- **Resolution of Previous Conflation:** The draft implementation report incorrectly conflated `SP-21` with the order placement latency target. The order placement target (`< 1.0s` p95 under reference workload on mid-tier Android over throttled 4G) is governed separately under **`DEC-030` / `Q-060`**. The canonical register (`docs/decisions/decision-status-register.md` line 89) and `docs/architecture/workstream-1a-implementation-report.md` now unambiguously record `SP-21` as the relational menu modifier architecture.

### 2.2 KG-03: QR Token Lifecycle & Reprint Governance Strategy
- **Approved Policy:** Option C (Hybrid Protected Service Context QR).
  - Token Granularity: Service context level (table contexts and pickup/counter contexts), using 128-bit cryptographically secure opaque tokens.
  - **Standard Physical Reprints:** Physical sticker/card reprinting preserves and recovers the existing active token without invalidation. Damaged or faded physical markers can be reprinted as many times as necessary without disrupting active customer access or invalidating printed codes.
  - **Explicit Revoke & Rotate:** Invalidation of a compromised or retired physical token occurs ONLY through an explicit, authenticated "Revoke & Rotate" administrative action executed by an authorized manager (requiring `settings:write` permission).
  - **Table Turnover Invalidation:** The service context generational counter (`context_generation`) increments upon table session completion, invalidating active guest tokens across turnover.
  - **Session & Order Continuity:** Active digital table sessions and active orders remain bound to the logical context and are NOT interrupted by physical token reprints.
- **Scope Allocation:** **Scope 1C (Customer QR Ordering & Context Resolution)**. Excluded from Workstream 1A.
- **Resolution of Previous Error:** The draft implementation report stated that every physical reprint immediately revokes the prior token. That statement has been formally corrected in `docs/architecture/workstream-1a-implementation-report.md` §2.3 to reflect the approved static-reprint recovery and explicit manager rotation policy.

### 2.3 SP-11: Guest Session Token Policy & Lifecycle
- **Approved Policy:**
  - Idle timeout: 2 hours.
  - Absolute session lifetime: 6 hours.
  - Dual transport: API clients receive the token in the JSON response and pass it via `Authorization: Bearer <token>`; browser clients receive an `HttpOnly`, `SameSite=Lax`, `Secure` cookie under HTTPS.
  - Cryptographic token generation: 256-bit secure random token stored as a SHA-256 hash in `guest_sessions.token_hash`.
  - Context resolution endpoint: `GET /customer/v1/qr/:token` resolves context metadata only.
  - Session creation endpoint: `POST /customer/v1/qr/:token/guest-session` creates or binds the guest session.
  - Generational invalidation: When a table session turns over (`status = 'Closed'`), active guest sessions bound to that context generation are invalidated.
  - Tracking token: 24-hour lifetime post-completion for receipt/order tracking.
- **Scope Allocation:** Excluded from Workstream 1A; belongs to customer QR ordering workstream.

---

## 3. Codebase Scope & Conflict Inspection

An exhaustive search was conducted across all files modified or added in Workstream 1A (`services/api/src/domain/admin-service.ts`, `services/api/src/modules/staff/admin.routes.ts`, `apps/web/src/app/admin/`, `packages/api-client/src/staff-admin.ts`, `scripts/dev-server-pglite.ts`, `scripts/seed-localhost-demo.ts`) to detect whether any conflicting QR reprint or menu modifier logic was implemented.

### Audit Findings:
1. **QR Token Handling:**
   - **Zero** QR token generation, resolution, reprint, or rotation logic exists in `admin-service.ts`, `admin.routes.ts`, or any Workstream 1A frontend component.
   - Grep for `qr_token`, `reprint`, `rotate`, and `revoke` in Workstream 1A commits/files yielded zero matches.
   - The erroneous reprint invalidation statement in the draft report was **strictly a documentation error**; no conflicting implementation code exists.
2. **Menu Modifier Handling:**
   - **Zero** modifier group tables, modifier item tables, modifier selection APIs, or modifier snapshot schemas were touched or created in Workstream 1A.
   - `admin-service.ts` exclusively manages base categories (`menu_categories`), base dishes (`menu_items`), outlet price overrides (`menu_item_outlet_overrides.price_override_paise`), and 86ing availability flags (`menu_item_outlet_overrides.is_available`).
   - The relational modifier engine remains completely unstarted, awaiting authorized implementation in **Scope 1B**.

---

## 4. SP-11 Guest Session Policy Reconciliation & Revocation Semantics

Workstream 1A preserved the approved SP-11 guest session invariants in the decision register without modifying any customer session code:
- **Idle Timeout (2 Hours):** Authenticated guest activity refreshes `last_seen_at`. If `clock_timestamp() - last_seen_at > 2 hours`, the session expires fail-closed.
- **Absolute Lifetime (6 Hours):** Regardless of activity, `clock_timestamp() - created_at > 6 hours` terminates the session.
- **Dual Transport:**
  - Headless API / Mobile apps: Bearer token in HTTP `Authorization` header.
  - Next.js Web: `HttpOnly`, `SameSite=Lax`, `Secure` (under HTTPS/production) cookie.
- **Context Resolution vs. Session Issuance:**
  - `GET /customer/v1/qr/:token`: Read-only, resolves table/outlet context for menu browsing without side-effects.
  - `POST /customer/v1/qr/:token/guest-session`: Atomic mutation that creates a guest session row with SHA-256 hashed token.
- **Table Turnover Revocation:**
  - Binding between guest session and table session is tied to `context_generation`.
  - When a table is vacated and closed by staff, `context_generation` increments, immediately rendering prior guest sessions invalid for placing subsequent orders.
- **Tracking Token:**
  - 24-hour lifetime following terminal order state, enabling customers to review order status and receipts without an active dine-in session.

---

## 5. Exact Test Inventory & Suite Count Arithmetic Reconciliation

### 5.1 Analysis of Node.js Test Runner Suite Reporting
The Node.js built-in test runner (`node --test`) reports the number of **suites** based on top-level or nested `describe(...)` blocks. Test files that organize execution using `test(...)` with nested `t.test(...)` subtests report `# suites 0` in the summary block.

Here is the audited breakdown by package:
1. **Database Layer (`packages/db/src/tests/pglite-isolated-migration-rls.test.mjs`):**
   - Implements 29 `describe(...)` blocks corresponding to migration phases, RLS policies, and multi-tenant isolation gates.
   - Node.js test runner reports: **`# suites 29`**, **`# tests 383`**, `# pass 383`.
2. **Fastify API Layer (`services/api/src/tests/*.test.mjs`):**
   - Contains 11 test files total (10 baseline files + 1 new Workstream 1A file `staff-admin-api.test.mjs`).
   - Exactly one file (`jwt-verifier.test.mjs`) uses `describe(...)` blocks: Node.js runner reports `# suites 1`.
   - The remaining 10 test files (including `staff-admin-api.test.mjs`) use `test(...)` with `t.test(...)`: Node.js runner reports `# suites 0`.
   - Node.js test runner reports across API layer: **`# suites 1`**, **`# tests 270`** (249 baseline + 21 new admin tests), `# pass 270`.
3. **Frontend Web Layer (`apps/web/src/tests/*.test.mjs`):**
   - Contains 6 test files total (5 baseline files + 1 new Workstream 1A file `admin-ui.test.mjs`).
   - All 6 files use `test(...)` with `t.test(...)`: Node.js runner reports `# suites 0`.
   - Node.js test runner reports across Web layer: **`# suites 0`**, **`# tests 43`** (36 baseline + 7 new admin tests), `# pass 43`.

### 5.2 Monorepo Grand Total Reconciled
$$\text{Monorepo Runner Suites} = 29 \text{ (DB)} + 1 \text{ (API)} + 0 \text{ (Web)} = \mathbf{30} \text{ suites}$$
$$\text{Monorepo Individual Tests} = 383 \text{ (DB)} + 270 \text{ (API)} + 43 \text{ (Web)} = \mathbf{696} \text{ tests}$$

| Layer / Test Target | Physical Files | Runner Suites | Individual Tests | Pass | Fail | Skip |
|---|---|---|---|---|---|---|
| **Database Isolation & RLS** (`packages/db`) | 1 | 29 | **383** | 383 | 0 | 0 |
| **API Integration Baseline** (`services/api`) | 10 | 1 | **249** | 249 | 0 | 0 |
| **Workstream 1A Admin API (NEW)** | 1 | 0 | **21** | 21 | 0 | 0 |
| **Frontend Contract Baseline** (`apps/web`) | 5 | 0 | **36** | 36 | 0 | 0 |
| **Workstream 1A Admin UI (NEW)** | 1 | 0 | **7** | 7 | 0 | 0 |
| **MONOREPO TOTAL** | **18 files** | **30 suites** | **696 tests** | **696** | **0** | **0** |

### 5.3 Explanation of the Historical "40 Suites" Claim
In the initial draft of `workstream-1a-implementation-report.md`, the author conflated physical test files with runner suites:
- $29 \text{ DB suites}$
- $+ 5 \text{ API test files listed in summary}$
- $+ 6 \text{ Web test files}$
- $= 40 \text{ total counted entities}$

This was a category error. Under the canonical Node.js test runner definition, there are **30 suites** and **696 tests**. The suite count has remained exactly **30 suites** since Phase 2F, because the two new test files (`staff-admin-api.test.mjs` and `admin-ui.test.mjs`) use `test(...)` with subtests rather than `describe(...)` suites.

### 5.4 Per-File Breakdown of New Workstream 1A Tests

#### `services/api/src/tests/staff-admin-api.test.mjs` (21 Tests, 0 Suites)
```
✔ Staff Admin API Integration > 1. GET /staff/v1/admin/business returns tenant business profile
✔ Staff Admin API Integration > 2. PATCH /staff/v1/admin/business updates business name and writes audit log
✔ Staff Admin API Integration > 3. GET /staff/v1/admin/outlets returns outlets for tenant
✔ Staff Admin API Integration > 4. GET /staff/v1/admin/outlets/:id returns specific outlet details
✔ Staff Admin API Integration > 5. PATCH /staff/v1/admin/outlets/:id updates handover mode and cutoff time
✔ Staff Admin API Integration > 6. GET /staff/v1/admin/menu/categories lists categories in display order
✔ Staff Admin API Integration > 7. POST /staff/v1/admin/menu/categories creates a new category
✔ Staff Admin API Integration > 8. PUT /staff/v1/admin/menu/categories/:id updates category name and order
✔ Staff Admin API Integration > 9. DELETE /staff/v1/admin/menu/categories/:id safely deactivates category
✔ Staff Admin API Integration > 10. GET /staff/v1/admin/menu/items lists items with dynamic effective pricing
✔ Staff Admin API Integration > 11. POST /staff/v1/admin/menu/items creates dish with validated integer paise
✔ Staff Admin API Integration > 12. PUT /staff/v1/admin/menu/items/:id updates dish details and base price
✔ Staff Admin API Integration > 13. POST /staff/v1/admin/menu/items/:id/outlet-overrides sets outlet price override
✔ Staff Admin API Integration > 14. DELETE /staff/v1/admin/menu/items/:id/outlet-overrides removes outlet override
✔ Staff Admin API Integration > 15. PATCH /staff/v1/admin/menu/items/:id/availability toggles 86ing availability
✔ Staff Admin API Integration > 16. GET /staff/v1/admin/staff lists staff with assignments and verified status
✔ Staff Admin API Integration > 17. POST /staff/v1/admin/staff creates staff member with role assignment
✔ Staff Admin API Integration > 18. PATCH /staff/v1/admin/staff/:id updates staff and revokes sessions on deactivate
✔ Staff Admin API Integration > 19. GET /staff/v1/admin/approval-policies lists sensitive action policies
✔ Staff Admin API Integration > 20. PATCH /staff/v1/admin/approval-policies/:id updates threshold and expiry
✔ Staff Admin API Integration > 21. Cross-tenant admin isolation: unauthorized tenant receives 404/403
```
- Total individual tests: **21**
- Suites: **0**
- Failures: **0**

#### `apps/web/src/tests/admin-ui.test.mjs` (7 Tests, 0 Suites)
```
✔ Admin UI Integration & Guardrails > 1. Admin UI files strictly comply with AGENTS.md §2.1 (Zero direct DB imports)
✔ Admin UI Integration & Guardrails > 2. Admin App Router routes structure: 9 page routes and 1 layout shell present
✔ Admin UI Integration & Guardrails > 3. Navigation links in Admin Layout cover all core administrative surfaces
✔ Admin UI Integration & Guardrails > 4. ApiClient exports staff admin client methods
✔ Admin UI Integration & Guardrails > 5. Money display in Admin UI strictly formats integer paise to INR
✔ Admin UI Integration & Guardrails > 6. Status and role badge variants conform to design system tokens
✔ Admin UI Integration & Guardrails > 7. Admin UI forms enforce integer paise conversion before submitting to API
```
- Total individual tests: **7**
- Suites: **0**
- Failures: **0**

---

## 6. Exact Frontend App Router Inventory

The Next.js App Router administrative surface comprises **10 files** total: **9 page routes** (`page.tsx`) and **1 layout shell** (`layout.tsx`).

| # | Route URL | File Path | Functional Purpose & Scope |
|---|---|---|---|
| 1 | Shell / Layout | `apps/web/src/app/admin/layout.tsx` | Admin navigation shell: sidebar, top bar, outlet switcher, staff session indicator |
| 2 | `/admin` | `apps/web/src/app/admin/page.tsx` | Admin Overview dashboard: quick status cards, operational statistics, navigation shortcuts |
| 3 | `/admin/business` | `apps/web/src/app/admin/business/page.tsx` | Business profile & outlet settings: business name, outlet timezone, cutoff time, KDS handover mode |
| 4 | `/admin/menu/categories` | `apps/web/src/app/admin/menu/categories/page.tsx` | Menu category management: category CRUD, display ordering, active toggle |
| 5 | `/admin/menu/items` | `apps/web/src/app/admin/menu/items/page.tsx` | Base menu item catalog: dish CRUD, master price in paise, veg toggle, category assignment |
| 6 | `/admin/menu/pricing` | `apps/web/src/app/admin/menu/pricing/page.tsx` | Multi-outlet price overrides: outlet-specific price overrides in integer paise, override removal |
| 7 | `/admin/menu/availability` | `apps/web/src/app/admin/menu/availability/page.tsx` | Operational 86ing availability: instantaneous item availability toggle per outlet |
| 8 | `/admin/staff` | `apps/web/src/app/admin/staff/page.tsx` | Staff directory: staff member CRUD, role assignment, outlet scoping, deactivation/session revocation |
| 9 | `/admin/staff/roles` | `apps/web/src/app/admin/staff/roles/page.tsx` | RBAC role templates & canonical system permissions catalog inspector |
| 10 | `/admin/approval-policies` | `apps/web/src/app/admin/approval-policies/page.tsx` | Sensitive-action approval policies: threshold amount in paise tuning, auto-expiry minutes |

*All 10 files strictly adhere to AGENTS.md §2.1*: zero imports of `pg`, `drizzle-orm`, `@electric-sql/pglite`, or database models. All communication routes through `@asso/api-client` via HTTP.

---

## 7. Local Demo Harness Safety Inspection

The localhost development server and demonstration seeder have been inspected and hardened against accidental execution in non-local environments.

### 7.1 Strict Network Loopback Binding
- **Server:** `scripts/dev-server-pglite.ts` (invoked via `scripts/dev-server.mjs` / `npm run dev:api`).
- **Configuration:** `const HOST = '127.0.0.1';` and `const PORT = 3001;`.
- **Security Guarantee:** The Fastify API server binds strictly to the IPv4 loopback interface (`127.0.0.1`), refusing external network connections (`0.0.0.0` is prohibited).

### 7.2 Zero Production Cloud Resources (PGlite WASM)
- The development harness instantiates an ephemeral, in-memory PostgreSQL instance using `@electric-sql/pglite` (WebAssembly).
- All DDL migrations `0000_clammy_sway.sql` through `0024_kitchen_fulfillment_foundation.sql` are applied directly into memory upon server startup.
- No remote database, no hosted Supabase instance, and no cloud infrastructure are contacted.

### 7.3 Strict Production Rejection Guards
Both `scripts/dev-server-pglite.ts` and `scripts/seed-localhost-demo.ts` enforce fail-closed runtime environment checks:
```typescript
if (process.env.NODE_ENV === 'production') {
  throw new Error('SAFETY VIOLATION: Local demo dev server cannot run when NODE_ENV=production');
}
```
Furthermore, `scripts/seed-localhost-demo.ts` inspects database connection strings and environment variables:
```typescript
const dbUrl = process.env.DATABASE_URL || '';
if (process.env.SUPABASE_URL || dbUrl.includes('supabase.co') || dbUrl.includes('aws.') || dbUrl.includes('pooler.')) {
  throw new Error('SAFETY VIOLATION: Local demo seed refused to run against potential remote or cloud database.');
}
```

### 7.4 Seed Idempotency Verified
To ensure repetitive seed execution does not create duplicate rows or constraint violations:
- `tenants`, `outlets`, `menu_categories`, `menu_items`, `staff_users`, and `staff_outlet_assignments` utilize deterministic UUIDs and `ON CONFLICT (id) DO UPDATE SET ...`.
- `approval_policies` utilizes fixed, deterministic UUIDs (`40100000-0000-0000-0000-000000000001` through `0004`) with `ON CONFLICT (id) DO UPDATE SET ...`.
- **Empirical Test:** Executed `seedDemoData` twice consecutively against the same database instance. Row counts remained perfectly identical:
  - 1 Tenant (`Emerald Bay Hospitality`)
  - 2 Outlets (`Downtown Bistro`, `Seaside Deck`)
  - 8 Menu Items
  - 5 Staff Members
  - 4 Approval Policies (0 duplicate rows created)

### 7.5 Isolated Demo Credentials
The seeded staff accounts represent realistic operational personas with distinct least-privilege roles, isolated within the seeded tenant:
- `owner@emeraldbay.demo` — Business Owner
- `manager@emeraldbay.demo` — Restaurant Manager
- `supervisor@emeraldbay.demo` — Shift Supervisor
- `cashier@emeraldbay.demo` — Cashier
- `expediter@emeraldbay.demo` — Kitchen Expediter

---

## 8. Workstream 1A Scope Verification

In strict accordance with the project guardrails, Workstream 1A delivered only authorized capabilities:

| Canonical Requirement | Status in Workstream 1A | Scope Verification & Evidence |
|---|---|---|
| **ADM-001** (Business & Outlets) | **IMPLEMENTED** | Full tenant profile viewing/updating, multi-outlet listing, timezone, business day cutoff time, and KDS handover mode configuration. |
| **ADM-002** (Menu Catalog & Items) | **IMPLEMENTED** | Menu category CRUD, base menu item CRUD, master price setting in integer paise, vegetarian tagging, and category association. |
| **Manual 86ing** | **IMPLEMENTED** | Operational item availability toggling (`is_available: boolean`) per outlet in `menu_item_outlet_overrides` via `/staff/v1/admin/menu/items/:id/availability`. Verified as part of ADM-002. |
| **ADM-008** (Automated Inventory) | **DEFERRED** | Automated stock tracking, decrement-on-order, and automated stockout triggers are deferred to future inventory roadmap. Not implemented. |
| **SP-21** (Menu Modifiers Engine) | **EXCLUDED (Scope 1B)** | Master modifier groups, M:N association tables, modifier pricing, and order line snapshots were NOT implemented. Zero modifier schema tables touched. |
| **SP-11** (Customer QR Sessions) | **EXCLUDED (Scope 1C)** | Context resolution endpoint, guest session creation endpoint, cookie issuance, and QR scanning workflows were NOT implemented. |
| **KG-03** (QR Reprint & Rotation) | **EXCLUDED (Scope 1C)** | QR token generation, sequence incrementing, and manager "Revoke & Rotate" APIs were NOT implemented. |
| **Live Online Payments** | **EXCLUDED / DISABLED** | No external payment gateways, webhooks, or merchant credentials provisioned. Strictly conforms to DEC-006 and PAY-003. |
| **ADM-005** (Staff Directory & RBAC) | **IMPLEMENTED** | Staff account creation, profile management, outlet scoping, role template assignment, deactivation with session revocation, and permission matrix inspector. |
| **ADM-009** (Approval Policies) | **IMPLEMENTED** | Listing and updating sensitive-action approval policies (price overrides, menu price changes, cashier voids, complimentary items) with integer paise thresholds and auto-expiry limits. |

---

## 9. Localhost Manual Acceptance Runbook & Verification URLs

The Product Owner can immediately conduct manual acceptance testing in a standard web browser using the existing development setup.

### 9.1 Localhost Startup Commands

Open two terminal windows in `/Users/apple/Downloads/ASSO QR ORDERING`:

#### Terminal 1: In-Memory Fastify API Server & Seeded Demo
```bash
npm run dev:api
```
*Expected Output:*
```
[DEV-SERVER] Initializing in-memory PGlite database...
[DEV-SERVER] Migrations applied: 25 files
[SEED] Starting local demo seeding...
[SEED] Seeded tenant: Emerald Bay Hospitality
[SEED] Seeded 2 outlets, 8 items, 5 staff, 4 policies
[DEV-SERVER] Fastify API listening on http://127.0.0.1:3001
```

#### Terminal 2: Next.js Web Application
```bash
npm run dev:web
```
*Expected Output:*
```
  ▲ Next.js 14.2.35
  - Local:        http://localhost:3000
  - Environments: .env
```

---

### 9.2 Verification URLs & Acceptance Walkthrough

Navigate to `http://localhost:3000` in Google Chrome or any modern desktop browser:

| # | Inspection Surface | URL | Key Verification Check |
|---|---|---|---|
| 1 | **Admin Dashboard** | `http://localhost:3000/admin` | Dashboard cards show active tenant (`Emerald Bay Hospitality`), outlet count (2), menu items (8), and staff accounts (5). |
| 2 | **Business Profile** | `http://localhost:3000/admin/business` | Update business name to `Emerald Bay Grand Bistro` and click Save. Verify toast and header update. |
| 3 | **Outlet Configuration** | `http://localhost:3000/admin/business` | Switch handover mode for `Downtown Bistro` between `Expediter Controlled` and `Station Direct`. Verify save. |
| 4 | **Menu Categories** | `http://localhost:3000/admin/menu/categories` | Create a new category `Mocktails`, update display order, toggle active status. |
| 5 | **Menu Dishes** | `http://localhost:3000/admin/menu/items` | Add a new dish `Truffle Fries` with Master Price `₹350.00`. Verify price displays as `₹350.00` (35,000 paise). |
| 6 | **Outlet Price Overrides** | `http://localhost:3000/admin/menu/pricing` | Set an outlet override of `₹550.00` on `Butter Chicken` for `Seaside Deck`. Verify effective price displays correctly. |
| 7 | **86ing Availability** | `http://localhost:3000/admin/menu/availability` | Toggle `Masala Chai` to `86ed (Unavailable)` for `Downtown Bistro`. Refresh and confirm persistence. |
| 8 | **Staff Directory** | `http://localhost:3000/admin/staff` | Add new staff member `Frank Waiter`, assign `Cashier` role. Click `Deactivate` and verify session revocation toast. |
| 9 | **RBAC Roles Matrix** | `http://localhost:3000/admin/staff/roles` | Inspect canonical role templates and verify all 11 system permissions in the catalog. |
| 10 | **Approval Policies** | `http://localhost:3000/admin/approval-policies` | Edit `price_override` policy threshold from `₹500.00` to `₹750.00`. Verify update. |

---

## 10. Monorepo Quality & Guardrails Assessment

| Monorepo Quality Metric | Required Value | Actual Verified Result | Status |
|---|---|---|---|
| **Individual Passing Tests** | $\ge 668$ | **696 passing individual tests** | **PASSED** |
| **Node.js Runner Suites** | $\ge 30$ | **30 suites** (29 DB, 1 API, 0 Web) | **PASSED** |
| **Failed / Skipped Tests** | 0 | **0 failed, 0 skipped, 0 todo** | **PASSED** |
| **Next.js Production Build** | Zero errors | **All 24 routes built cleanly** | **PASSED** |
| **TypeScript Type-Check** | Zero errors | **0 errors across monorepo** | **PASSED** |
| **Direct DB Imports in Next.js** | 0 imports | **0 imports** (enforced by automated test) | **PASSED** |
| **Money Representation** | Integer paise only | **Strict integer paise arithmetic** | **PASSED** |
| **New Schema Migrations** | 0 migrations | **0 migrations** (0000–0024 frozen) | **PASSED** |
| **Git Invocations** | 0 invocations | **Zero git commands executed** | **PASSED** |

---

## 11. Final Acceptance Verdict

The reconciliation and verification of Workstream 1A is complete:
- All documentation conflicts regarding `SP-21`, `KG-03`, `DEC-030`, and `SP-11` are resolved and aligned with canonical registers.
- Codebase inspection confirmed zero conflicting QR reprint or menu modifier logic was implemented.
- Monorepo test arithmetic reconciles exactly to **696 individual passing tests** across **30 suites** (0 failures, 0 skips).
- Local demo harness safety is certified (loopback binding `127.0.0.1`, in-memory PGlite, production rejection, idempotent seed).
- Administrative capabilities (ADM-001, ADM-002, ADM-005, ADM-009, manual 86ing) are fully functional and verifiable in the browser.

Antigravity renders the following formal verdict:

### **VERDICT: A. READY FOR PRODUCT OWNER MANUAL LOCALHOST ACCEPTANCE**

The Product Owner may proceed with the manual localhost browser testing walkthrough using the runbook in Section 9.

