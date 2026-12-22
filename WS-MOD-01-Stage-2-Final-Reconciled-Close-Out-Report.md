# WS-MOD-01 Stage 2 — Final Reconciled Close-Out Report
## SP-21 Relational Menu Modifier Engine

**Date:** 22 December 2026  
**Governing Design:** `WS-MOD-01-SP21-Design-v1.3.2-Final-Lock-Approval.md`  
**Canonical Idempotency Authority:** SP-21 Design v1.3, Issue B (preserved in v1.3.2)  
**Stage 1 Foundation:** Approved & complete (`packages/db/migrations/0030_menu_modifiers.sql` at journal index `30`; unchanged)  
**Status:** **FINAL CLOSE-OUT COMPLETE — STOPPING FOR PRODUCT OWNER SIGN-OFF**

---

## 1. Authoritative Final Verification Summary

All suites and type checks were executed after the final Test 12 `asso_app_user` update.

| Check | Exact Command | Result |
|---|---|---|
| `@asso/db` type-check | `pnpm --filter @asso/db type-check` | **Exit 0 (`0` errors)** |
| `@asso/api-client` type-check | `pnpm --filter @asso/api-client type-check` | **Exit 0 (`0` errors)** |
| `@asso/api` type-check | `pnpm --filter @asso/api type-check` | **Exit 0 (`0` errors)** |
| `web` type-check | `pnpm --filter web type-check` | **Exit 0 (`0` errors)** |
| Full API test suite | `node --experimental-strip-types --test services/api/src/tests/*.test.mjs` | **404/404 passed** (`0` failed, `0` skipped) |
| ↳ SP-21 backend/PGlite suite (included above) | `services/api/src/tests/sp21-modifier-engine.test.mjs` | **12/12 passed** (`0` failed, `0` skipped) |
| Full Web test suite | `node --experimental-strip-types --test apps/web/src/tests/*.test.mjs` | **89/89 passed** (`0` failed, `0` skipped) |
| ↳ SP-21 frontend suite (included above) | `apps/web/src/tests/sp21-modifier-ui.test.mjs` | **3/3 passed** (`0` failed, `0` skipped) |
| DB, Journal & Isolated PGlite batch | `node --experimental-strip-types --test packages/db/src/tests/migration-journal-consistency.test.mjs packages/db/src/tests/migration-0028-staff-session-cookie-bridge.test.mjs packages/db/src/tests/migration-0030-menu-modifiers.test.mjs packages/db/src/tests/pglite-isolated-migration-rls.test.mjs` | **24/24 node test entries passed** (`0028`: 8/8, `0030`: 13/13, `journal`: 2/2, `pglite-isolated-migration-rls`: **394/394 internal assertions**, `0` failed) |
| Mock state preservation | `.cache/dev-mock-state/mock-state.json` | **`persistedAt: 2026-11-22T19:35:01.464Z`, `8` orders, `14` tickets** (unchanged) |

---

## 2. Eight Binding Product Owner Decisions

| # | Decision | Enforcement |
|---|---|---|
| 1 | `min_selections` / `max_selections` count **distinct selected option IDs**, not total quantities | DB unique constraint, Fastify validator, UI distinct counter |
| 2 | Reusable modifier groups share **identical selection rules** across all assigned menu items | Rules live only on `modifier_groups`; bridge holds only `display_order` |
| 3 | Modifier option pricing is **tenant-wide master data** | No outlet override table for modifiers; scoped solely to `tenant_id` |
| 4 | Multiple units per option permitted up to `max_quantity_per_item` per menu-item unit | Enforced in DB CHECK, Fastify validator, and modal qty stepper |
| 5 | Freeze selections/prices in `order_lines.modifier_selection_snapshot` at placement; materialize `order_line_modifiers` at release | Placement JSONB snapshot; release materialization from frozen snapshot only |
| 6 | Required group iff `min_selections >= 1` | `chk_modifier_groups_required_coherence` + `validateGroupRules()` |
| 7 | `DEC-MOD-CEIL-01`: `max_quantity_per_item` & `selected_quantity` ∈ `[1, 20]` | DB CHECK + Fastify `MODIFIER_QTY_MIN/MAX` + UI cap |
| 8 | `DEC-MOD-CEIL-02`: `price_paise` & `price_paise_snapshot` ∈ `[0, 1,000,000]` paise (₹10,000) | DB CHECK + Fastify `MODIFIER_PRICE_MIN/MAX_PAISE` + UI validation |

**RBAC Decision:** Modifier administration reuses existing `menu.price.update` (matching menu catalog CRUD in `admin-service.ts`), allowing `BusinessOwner` and `RestaurantManager` while denying `Cashier`, `Waiter`, and `KitchenStaff` with HTTP `403`, without adding a migration.

---

## 3. Canonical Idempotency Specification (SP-21 v1.3 Issue B)

Implemented once in `canonicalizeOrderSubmissionPayload()` ([modifier-service.ts](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/services/api/src/domain/modifier-service.ts#L177)) and called before idempotency lookup/reservation in both `submitCustomerOrder` ([order-service.ts](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/services/api/src/domain/order-service.ts#L58)) and `submitPayFirstOrderOperation` ([pay-first-service.ts](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/services/api/src/domain/pay-first-service.ts#L151)).

*(External API request bodies may supply `options`; `canonicalizeOrderSubmissionPayload()` normalizes them strictly into canonical `selections` inside the hash payload.)*

- **Fixed property insertion order:**
  - Root: `outletId → contextId → customerNotes → items`
  - Item: `itemId → quantity → notes → modifiers`
  - Modifier group: `modifierGroupId → selections`
  - Selection: `optionId → quantity`
- **Identifier normalization:** `outletId`, `contextId`, `itemId`, `modifierGroupId`, and `optionId` trimmed and lowercased.
- **Notes normalization:** `customerNotes` and item `notes` trimmed; `undefined`, `null`, `""`, and whitespace-only strings normalize to `null`.
- **Quantity normalization:** omitted selection quantity defaults to `1` (matches explicit `1`); non-integer or outside `[1, 20]` rejected with `422 invalid_modifier_quantity`.
- **Pre-reservation duplicate rejection (before empty-group filtering):** duplicate `modifierGroupId` → `422 duplicate_modifier_group`; duplicate `optionId` → `422 duplicate_modifier_option`; `0` rows persisted in `idempotency_keys`.
- **Empty optional groups:** omitted `modifiers`, `null`, `[]`, and empty optional groups normalize identically to absence. Requiredness is always determined server-side from locked `L3`/`L4` catalogue rows.
- **Exact binary code-unit sorting (`compareBinary`; never `localeCompare`):**
  - Selections: `optionId ASC`
  - Modifier groups: `modifierGroupId ASC`
  - Menu-item lines: **`(itemId ASC, quantity ASC, notes ?? '' ASC, JSON.stringify(modifiers) ASC)`**
- **Hash:** `SHA-256` over UTF-8 `JSON.stringify(canonicalPayload)`.

---

## 4. Lock Hierarchy & `order_lines` Parent-Lock Safety Audit

> **Limitation:** Deadlocks are **not** claimed to be impossible. Single-connection PGlite verifies SQL shapes, emitted lock order, constraints, and runtime role privileges — **not** real multi-connection PostgreSQL lock contention.

### 4.1 Complete Lock & Source Reference Table
| Operation | File & Line References | Exact Lock Sequence & Ordering |
|---|---|---|
| Placement `L1–L5` | `services/api/src/domain/modifier-service.ts:377, 428, 446, 497, 528, 546` | `L1 menu_items FOR SHARE (id ASC)` → `L2 menu_item_outlet_overrides FOR SHARE (menu_item_id ASC, outlet_id ASC)` → `L3 menu_item_modifier_groups FOR SHARE (menu_item_id ASC, modifier_group_id ASC)` → `L4 modifier_groups FOR SHARE (id ASC)` → `L5 modifier_options FOR SHARE (modifier_group_id ASC, id ASC)` |
| Admin replace assignments | `services/api/src/domain/modifier-service.ts:1886, 1932, 1949` | `L1 menu_items FOR UPDATE (id ASC)` → `L3 existing FOR UPDATE (menu_item_id ASC, modifier_group_id ASC)` → `L3 DELETE` → `L3 UPDATE` → `L3 INSERT` → implicit `L4 FK KEY SHARE` |
| Admin attach assignment | `services/api/src/domain/modifier-service.ts:2036, 2065, 2082` | `L1 menu_items FOR UPDATE (id ASC)` → `L3 existing FOR UPDATE (menu_item_id ASC, modifier_group_id ASC)` → `L3 UPDATE` or `L3 INSERT` → implicit `L4 FK KEY SHARE` |
| Admin detach assignment | `services/api/src/domain/modifier-service.ts:2137, 2160, 2177` | `L1 menu_items FOR UPDATE (id ASC)` → `L3 existing FOR UPDATE (menu_item_id ASC, modifier_group_id ASC)` → `L3 DELETE` (no `L4` lock) |
| Admin group update / deactivate | `services/api/src/domain/modifier-service.ts:1507` | `L4 modifier_groups FOR UPDATE` (never locks `L1`) |
| Admin option create / update / deactivate | `services/api/src/domain/modifier-service.ts:1635, 1709` | `L4 FOR KEY SHARE` → `L5` insert / `FOR UPDATE` (never locks `L1`) |
| Admin availability toggle | `services/api/src/domain/admin-service.ts:1065, 1086–1092` | `L1 menu_items FOR UPDATE` |
| Shared release materialization | `services/api/src/domain/modifier-service.ts:935, 1045, 1061` | `Rank 5 order_lines` plain `SELECT ORDER BY "id" ASC` → `Rank 6a modifier_groups FOR KEY SHARE (id ASC)` → `Rank 6b modifier_options FOR KEY SHARE (id ASC)` → verify/insert `order_line_modifiers` sorted by `modifier_option_id ASC` |
| Standard Dine-In release | `services/api/src/domain/staff-order-service.ts:368–386, 460, 466` | `orders FOR UPDATE` → `materializeAndVerifyOrderLineModifiers` → `generateKitchenTicketsForOrderAtomic` |
| Pay-First release | `services/api/src/domain/pay-first-service.ts:824–837, 1046, 1052` | `orders FOR UPDATE` → `service_contexts FOR KEY SHARE` → `table_sessions FOR UPDATE` → `bills FOR UPDATE` → `outlet_order_counters` → `UPDATE orders` → `materializeAndVerifyOrderLineModifiers` → `generateKitchenTicketsForOrderAtomic` |

### 4.2 `order_lines` Parent-Lock Safety Audit
`asso_app_user` intentionally holds **`SELECT, INSERT` ONLY** on `order_lines` (`UPDATE, DELETE, TRUNCATE` revoked from `PUBLIC` and `asso_app_user` in `0001_tenant_isolation_rls.sql:181` and `0030_menu_modifiers.sql:273`). PostgreSQL requires `UPDATE` privilege for all row-locking clauses (`FOR UPDATE`, `FOR SHARE`, `FOR KEY SHARE`), so no `UPDATE` grant was added to `order_lines`.

Repo-wide audit across `services/api/src/`, `packages/`, and `apps/` (non-test):
- **Writers:** Only `submitCustomerOrder` (`order-service.ts:166, 196`) and `submitPayFirstOrderOperation` (`pay-first-service.ts:278, 291`), each inserting exclusively for a brand-new `orderId = crypto.randomUUID()` before transaction commit.
- **Post-placement appends / `UPDATE` / `DELETE`:** **0** statements anywhere in the repository; `UPDATE`/`DELETE`/`TRUNCATE` are also denied at the DB level (`42501`).
- **Parent serialization:** Both release paths acquire exclusive **`orders FOR UPDATE`** prior to reading `order_lines` and invoking `materializeAndVerifyOrderLineModifiers()`.

---

## 5. Release Evidence — Both Paths Verified Under `asso_app_user`

- **Standard Dine-In (`sp21-modifier-engine.test.mjs`, Test 11):**
  - Verifies `acceptStaffOrderAtomic` SQL trace: `UPDATE "orders"` → `Rank 5 order_lines SELECT ORDER BY "id" ASC` (no row-lock clause) → `Rank 6a modifier_groups FOR KEY SHARE (id ASC)` → `Rank 6b modifier_options FOR KEY SHARE (id ASC)` → `INSERT INTO "order_line_modifiers"` → `INSERT INTO kitchen_tickets`.
  - Survives full group deactivation + live price hike (`₹50 → ₹120`) at frozen price `₹50`.
  - Executes `materializeAndVerifyOrderLineModifiers()` under `SET LOCAL ROLE asso_app_user` with `0` `42501` errors.
- **Pay-First (`sp21-modifier-engine.test.mjs`, Test 12, lines `1482–1573`):**
  - Executes `releasePayFirstOrderAtomic()` directly inside a transaction after `SELECT set_config('app.current_tenant_id', ${TENANT_A}, true)` and `SET LOCAL ROLE asso_app_user`, asserting `current_user === 'asso_app_user'`.
  - Hikes live option price (`₹30 → ₹99`) and deactivates the option (`is_active = false`) prior to release.
  - Verifies exact emitted SQL sequence via `PgDialect` spy: `orders FOR UPDATE` → `UPDATE orders` (`Released`) → `Rank 5 order_lines plain SELECT ORDER BY "id" ASC` (no `FOR UPDATE`/`FOR SHARE`) → `Rank 6a modifier_groups FOR KEY SHARE (id ASC)` → `Rank 6b modifier_options FOR KEY SHARE (id ASC)` → `INSERT INTO "order_line_modifiers"` → `INSERT INTO kitchen_tickets`.
  - Confirms `0` `42501` privilege errors and frozen ledger snapshot (`price_paise_snapshot = 3000`, `selected_quantity = 2`, `line_total_paise_snapshot = 6000`).

---

## 6. Release-Time Immutable Ledger Reconciliation

`materializeAndVerifyOrderLineModifiers()` ([modifier-service.ts](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/services/api/src/domain/modifier-service.ts#L935)) reads strictly from frozen `order_lines.modifier_selection_snapshot`, uses `BigInt` intermediate arithmetic with `INT32_MAX` bounds, never uses `ON CONFLICT DO NOTHING`, accepts an exact matching retry as a verified no-op, rejects any partial/extra/duplicated/mismatched row with `409 modifier_ledger_integrity_mismatch`, and proves:
- `SUM(order_line_modifiers.line_total_paise_snapshot) = order_lines.modifier_subtotal_paise`
- `(snapshot_base_price_paise × quantity) + modifier_subtotal_paise = line_subtotal_paise`

---

## 7. Consolidated Scenario-Level Test Matrix

### Backend / Isolated PGlite (`services/api/src/tests/sp21-modifier-engine.test.mjs` — 12/12 passed)
| Scenario | Test # | Result |
|---|---|---|
| Admin CRUD, group rules, `DEC-MOD-CEIL-01/02`, hard-delete trigger (`55000`), RBAC (`403`), cross-tenant isolation (`404`) | Test 1 | **PASS** |
| Published menu excludes inactive options & sorts by `display_order ASC` | Test 2 | **PASS** |
| Distinct option counting vs qty stacking, `BigInt` pricing, missing required, qty exceeded, cross-group & unassigned rejection | Test 3 | **PASS** |
| Pre-reservation duplicate group/option rejection (`422`, `0` `idempotency_keys`), replay parity & `409` conflict | Test 4 | **PASS** |
| Frozen snapshot survives option price hike, option deactivation & detachment; exact retry `0` inserted / `4` verified; KDS snapshot immutable across `Preparing` bump | Test 5 | **PASS** |
| Placement `L1–L5` audit, `setMenuItemAvailabilityOperation` `FOR UPDATE`, tampered subtotal `409` | Test 6 | **PASS** |
| Admin assignment SQL trace (`L1 → L3 → DELETE/UPDATE/INSERT`, `0` manual `L4`), composite `ORDER BY` on `L2/L3/L5`, cross-tenant FK `23503 → 404` | Test 7 | **PASS** |
| Omitted & partially satisfied required groups rejected (`422`, `0` rows) & omitted optional allowed on both Standard & Pay-First | Test 8 | **PASS** |
| Exact Issue B canonical property order (`selections`), `(itemId, quantity, notes ?? '', JSON.stringify(modifiers))` sort, all equivalence & sensitivity cases, live Pay-First replay & `409` | Test 9 | **PASS** |
| `BigInt` overflow (`422 monetary_overflow`) & partial / mismatched / extra ledger rejection (`409`) | Test 10 | **PASS** |
| Standard Dine-In `acceptStaffOrderAtomic` SQL trace (`Rank 5 → Rank 6a → Rank 6b → ledger → KDS`), full group deactivation survival, & `SET LOCAL ROLE asso_app_user` check | Test 11 | **PASS** |
| Pay-First `releasePayFirstOrderAtomic` **under `SET LOCAL ROLE asso_app_user`** SQL trace (`orders FOR UPDATE → Rank 5 → Rank 6a → Rank 6b → ledger → KDS`) & frozen snapshot preservation after price hike & deactivation | Test 12 | **PASS** |

### Frontend (`apps/web/src/tests/sp21-modifier-ui.test.mjs` — 3/3 passed)
- Test 1: Distinct option counting, missing required, overflow, and qty ceiling validation.
- Test 2: Integer-paise `calculateStructuredModifiersPaise`, `calculateCartLinePaise`, and grouped `serializeModifiersToApiPayload`.
- Test 3: Source contracts for `ItemCustomizationModal.tsx`, `CartDrawer.tsx`, `MenuModifiersAdminView.tsx`, `admin/layout.tsx`, and `KdsDisplayView.tsx`.

---

## 8. Final Close-Out Status & Remaining Gates

### 1. Implemented and Automated-Tested
- Complete SP-21 Stage 2 backend domain services, Fastify admin/customer routes, API client, OpenAPI specs, frontend UIs, v1.3 Issue B canonical idempotency, v1.3.2 assignment & release lock sequences, `order_lines` safety audit, and `asso_app_user` compatibility on both Standard and Pay-First release paths (**404/404 API**, **89/89 Web**, **24/24 DB/journal** with **394/394 internal RLS assertions**, **0 TS errors**).

### 2. Implemented but Awaiting Manual Browser QA (Live Fastify + PostgreSQL)
- [ ] Admin: Create `Spice Level` (`SINGLE`, required) & `Add-ons` (`MULTIPLE`, min `0`, max `3`) at `/admin/menu/modifiers`.
- [ ] Admin: Verify option bounds reject `> ₹10,000` or `qty > 20`.
- [ ] Admin: Attach, reorder (↑/↓), save, reload, and soft-deactivate groups/options.
- [ ] Admin: Confirm `Cashier` / `Waiter` / `KitchenStaff` receive HTTP `403`.
- [ ] Customer: Open dynamic customization modal; verify omitted required group blocks Add-to-Cart.
- [ ] Customer: Select 3 distinct options with stacked quantities (Cheese ×2, Paneer ×1, Olives ×3), confirm `3/3 selected` and 4th disabled.
- [ ] Customer: Add to cart, click **Edit**, adjust option quantity, verify integer-paise total updates.
- [ ] Customer: Submit Standard Dine-In & Pay-First orders; confirm server-authoritative `modifier_subtotal_paise` and `modifiers_snapshot`.
- [ ] KDS: Confirm `modifiersSnapshot` renders grouped & ordered unchanged across `New → Preparing → Ready → HandedOver`.

### 3. Awaiting Real Multi-Connection PostgreSQL Concurrency Verification (9 Staging Tests)
1. Placement vs option deactivation
2. Placement vs option price update
3. Placement vs group rule update
4. Placement vs new required group assignment
5. Placement vs assignment removal
6. Placement vs base-price and availability updates
7. Concurrent placements sharing catalogue rows
8. Concurrent duplicate release retry
9. Interleaved catalogue updates, placement, and release deadlock stress test

### 4. Blocked, Deferred, or Out of Scope
- Hosted Supabase Auth live login verification (`P0-03`).
- Hosted execution of Migrations `0027`, `0028`, `0029`, `0030`.
- Real online payment capture (disabled in Restaurant V1).
- GST / tax calculation (`B-01` / `KG-04`).
- `WS-POS-01`, `WS-PAY-01`, `Task 1.7`.
- Previously deferred Task 1.4 manual QA items (single-sticker print, bulk print, reprint equality, Manager QR rotation, old QR rejection).

---

## 9. Authorization Boundary Attestation

- No hosted Supabase access; no migrations run against persistent/shared databases.
- Migration `0030_menu_modifiers.sql` unchanged; no new migration added; no `UPDATE` grant added to `order_lines`.
- `.cache/dev-mock-state/mock-state.json` preserved untouched (`persistedAt: 2026-11-22T19:35:01.464Z`, `8` orders, `14` tickets).
- No deployment, commit, or push.
- `WS-POS-01`, `WS-PAY-01`, and `Task 1.7` not started.
- **Stopping for Product Owner sign-off.**
