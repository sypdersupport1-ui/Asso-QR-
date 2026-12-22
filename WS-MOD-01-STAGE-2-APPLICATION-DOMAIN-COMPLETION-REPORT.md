# WS-MOD-01 Stage 2 — SP-21 Relational Menu Modifier Engine
## Application & Domain Completion Report (Final Sign-Off Copy)

**Date:** 22 December 2026  
**Governing Design:** `WS-MOD-01-SP21-Design-v1.3.2-Final-Lock-Approval.md`  
**Canonical Idempotency Authority:** SP-21 Design v1.3, Issue B (preserved in v1.3.2)  
**Stage 1:** Approved & complete (`packages/db/migrations/0030_menu_modifiers.sql` at journal index `30`; unchanged)  
**Status:** **FINAL REPORT CLEANUP & RELEASE LOCK VERIFICATION COMPLETE — STOPPING FOR PRODUCT OWNER SIGN-OFF**

---

## 1. Authoritative Final Test & Type-Check Summary

One authoritative summary reflecting the latest executed runs (reconciling earlier progression: `402` had Tests 1–10 → `403` added Test 11 → **`404` adds Test 12**):

| Verification Check | Exact Command | Latest Result |
|---|---|---|
| `@asso/db` type-check | `pnpm --filter @asso/db type-check` | **Exit 0 (`0` errors)** |
| `@asso/api-client` type-check | `pnpm --filter @asso/api-client type-check` | **Exit 0 (`0` errors)** |
| `@asso/api` type-check | `pnpm --filter @asso/api type-check` | **Exit 0 (`0` errors)** |
| `web` type-check | `pnpm --filter web type-check` | **Exit 0 (`0` errors)** |
| Full API test suite | `node --experimental-strip-types --test services/api/src/tests/*.test.mjs` | **404/404 passed** (`0` failed, `0` skipped) |
| ↳ SP-21 backend/PGlite suite (included above) | `services/api/src/tests/sp21-modifier-engine.test.mjs` | **12/12 passed** (`0` failed, `0` skipped) |
| Full Web test suite | `node --experimental-strip-types --test apps/web/src/tests/*.test.mjs` | **89/89 passed** (`0` failed, `0` skipped) |
| ↳ SP-21 frontend suite (included above) | `apps/web/src/tests/sp21-modifier-ui.test.mjs` | **3/3 passed** (`0` failed, `0` skipped) |
| DB, Journal & Isolated PGlite batch | `node --experimental-strip-types --test packages/db/src/tests/migration-journal-consistency.test.mjs packages/db/src/tests/migration-0028-staff-session-cookie-bridge.test.mjs packages/db/src/tests/migration-0030-menu-modifiers.test.mjs packages/db/src/tests/pglite-isolated-migration-rls.test.mjs` | **24/24 node test entries passed** (`0028`: 8/8, `0030`: 13/13, `journal`: 2/2, `pglite-isolated-migration-rls` harness: **394/394 internal assertions**, `0` failed) |
| Mock state preservation | `.cache/dev-mock-state/mock-state.json` | **`persistedAt: 2026-11-22T19:35:01.464Z`, `8` orders, `14` tickets** (unchanged) |

---

## 2. Canonical Idempotency Specification (SP-21 v1.3 Issue B)

Implemented once in `canonicalizeOrderSubmissionPayload()` ([modifier-service.ts](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/services/api/src/domain/modifier-service.ts#L177)) and shared identically by:
- `submitCustomerOrder` ([order-service.ts](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/services/api/src/domain/order-service.ts#L58))
- `submitPayFirstOrderOperation` ([pay-first-service.ts](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/services/api/src/domain/pay-first-service.ts#L151))

*(External API request bodies use `options`; `canonicalizeOrderSubmissionPayload()` normalizes them strictly to canonical `selections` prior to serialization and SHA-256 hashing.)*

### Canonical Property Insertion Order
- Root: `outletId → contextId → customerNotes → items`
- Each item: `itemId → quantity → notes → modifiers`
- Each modifier group: `modifierGroupId → selections`
- Each selection: `optionId → quantity`

### Exact Deterministic Sorting (`compareBinary`; never `localeCompare`)
- **Selections:** `optionId ASC`
- **Modifier groups:** `modifierGroupId ASC`
- **Menu-item lines:** **`(itemId ASC, quantity ASC, notes ?? '' ASC, JSON.stringify(modifiers) ASC)`**

### Normalization Rules
- **Identifiers (`outletId`, `contextId`, `itemId`, `modifierGroupId`, `optionId`):** trimmed & lowercased UUID strings.
- **Notes (`customerNotes`, item `notes`):** trimmed; `undefined`, `null`, `""`, and whitespace-only strings normalize to `null`.
- **Selection quantity:** omitted defaults to `1` (matches explicit `1`); non-integer or outside `[1, 20]` rejected with `422 invalid_modifier_quantity`.
- **Duplicate rejection (pre-reservation, prior to empty-group removal):** duplicate `modifierGroupId` → `422 duplicate_modifier_group`; duplicate `optionId` → `422 duplicate_modifier_option`; `0` rows persisted in `idempotency_keys`.
- **Empty optional groups:** omitted `modifiers`, `null`, `[]`, and empty optional groups normalize identically to absence. Requiredness is always read server-side from locked `L3`/`L4` catalogue rows.
- **Hash:** `SHA-256` over UTF-8 `JSON.stringify(canonicalPayload)`.

---

## 3. Rank 5 `order_lines` Parent-Lock Safety Audit

Because `asso_app_user` intentionally has **`SELECT, INSERT` ONLY** on `order_lines` (`UPDATE, DELETE, TRUNCATE` revoked from `PUBLIC` and `asso_app_user` in `0001_tenant_isolation_rls.sql:181` and `0030_menu_modifiers.sql:273`), PostgreSQL raises `42501 permission denied for table order_lines` for any row-lock clause (`FOR UPDATE`, `FOR SHARE`, `FOR KEY SHARE`) on `order_lines`. **No `UPDATE` grant was added to `order_lines`.**

### Repo-Wide Source Audit of All `order_lines` Writers (`services/api/src/`, `packages/`, `apps/`)
| Path | Operation | Scope |
|---|---|---|
| `services/api/src/domain/order-service.ts:166` (0030) & `:196` (pre-0030) | `INSERT INTO "order_lines"` | Exclusively inside `submitCustomerOrder` for a brand-new `orderId = crypto.randomUUID()` within the same transaction before `COMMIT`. |
| `services/api/src/domain/pay-first-service.ts:278` (0030) & `:291` (pre-0030) | `INSERT INTO "order_lines"` | Exclusively inside `submitPayFirstOrderOperation` for a brand-new `orderId = crypto.randomUUID()` within the same transaction before `COMMIT`. |
| `packages/` & `apps/` (non-test) | None | **0** `INSERT`, `UPDATE`, or `DELETE` statements on `order_lines`. |
| Application `UPDATE` / `DELETE` on `order_lines` | None | **0** statements anywhere in repository; also blocked at DB level (`42501`) for `asso_app_user` and `PUBLIC`. |

### Why Parent `orders FOR UPDATE` Safely Serializes Release
1. **No post-placement appends:** No code path can insert additional `order_lines` into an existing `order_id` after initial placement commits.
2. **No mutations or deletes:** Zero application `UPDATE`/`DELETE` paths exist, and `asso_app_user` lacks `UPDATE`/`DELETE`/`TRUNCATE` privileges (`42501`).
3. **Exclusive parent lock on both release paths:**
   - `acceptStaffOrderAtomic` (`staff-order-service.ts:368–386`) acquires `orders FOR UPDATE` prior to `materializeAndVerifyOrderLineModifiers` (`:460`) and KDS (`:466`).
   - `releasePayFirstOrderAtomic` (`pay-first-service.ts:824–837`) acquires `orders FOR UPDATE` prior to `service_contexts FOR KEY SHARE` (`:847`), `table_sessions FOR UPDATE` (`:874`), `bills FOR UPDATE` (`:920`), `outlet_order_counters` (`:1025`), `UPDATE orders SET status = 'Released'` (`:1034`), `materializeAndVerifyOrderLineModifiers` (`:1046`), and KDS (`:1052`).
4. **Privilege-verified runtime execution:** Test 11 executes `materializeAndVerifyOrderLineModifiers()` under `SET LOCAL ROLE asso_app_user` with zero `42501` errors.

---

## 4. Release & Locking Reference Matrix

> **Limitation:** Deadlocks are **not** claimed to be impossible. Single-connection PGlite verifies SQL shapes, emitted lock order, constraints, and role privileges — **not** real multi-connection PostgreSQL lock contention.

| Path | File & Lines | Verified Lock / Statement Sequence |
|---|---|---|
| Placement `L1–L5` | `services/api/src/domain/modifier-service.ts:377, 428, 446, 497, 528, 546` | `L1 menu_items FOR SHARE (id ASC)` → `L2 menu_item_outlet_overrides FOR SHARE (menu_item_id ASC, outlet_id ASC)` → `L3 menu_item_modifier_groups FOR SHARE (menu_item_id ASC, modifier_group_id ASC)` → `L4 modifier_groups FOR SHARE (id ASC)` → `L5 modifier_options FOR SHARE (modifier_group_id ASC, id ASC)` |
| Admin replace assignments | `services/api/src/domain/modifier-service.ts:1886, 1932, 1949` | `L1 FOR UPDATE (id ASC)` → `L3 FOR UPDATE (menu_item_id ASC, modifier_group_id ASC)` → `L3 DELETE` → `L3 UPDATE` → `L3 INSERT` → implicit `L4 FK KEY SHARE` |
| Admin attach assignment | `services/api/src/domain/modifier-service.ts:2036, 2065, 2082` | `L1 FOR UPDATE (id ASC)` → `L3 FOR UPDATE (menu_item_id ASC, modifier_group_id ASC)` → `L3 UPDATE` or `L3 INSERT` → implicit `L4 FK KEY SHARE` |
| Admin detach assignment | `services/api/src/domain/modifier-service.ts:2137, 2160, 2177` | `L1 FOR UPDATE (id ASC)` → `L3 FOR UPDATE (menu_item_id ASC, modifier_group_id ASC)` → `L3 DELETE` (no `L4` lock) |
| Admin group update / deactivate | `services/api/src/domain/modifier-service.ts:1507` | `L4 modifier_groups FOR UPDATE` (never locks `L1`) |
| Admin option create / update / deactivate | `services/api/src/domain/modifier-service.ts:1635, 1709` | `L4 FOR KEY SHARE` → `L5` insert / `FOR UPDATE` (never locks `L1`) |
| Admin availability toggle | `services/api/src/domain/admin-service.ts:1065, 1086–1092` | `L1 menu_items FOR UPDATE` |
| Shared release materialization | `services/api/src/domain/modifier-service.ts:935, 1045, 1061` | `Rank 5 order_lines` plain `SELECT ORDER BY "id" ASC` → `Rank 6a modifier_groups FOR KEY SHARE (id ASC)` → `Rank 6b modifier_options FOR KEY SHARE (id ASC)` → verify/insert `order_line_modifiers` sorted by `modifier_option_id ASC` |
| Standard Dine-In release trace | `services/api/src/domain/staff-order-service.ts:368–386, 460, 466` | Verified by `sp21-modifier-engine.test.mjs` **Test 11** (`orders FOR UPDATE → Rank 5 → Rank 6a → Rank 6b → ledger INSERT → KDS`) |
| Pay-First release trace | `services/api/src/domain/pay-first-service.ts:824–837, 1046, 1052` | Verified by `sp21-modifier-engine.test.mjs` **Test 12** (`orders FOR UPDATE → Rank 5 → Rank 6a → Rank 6b → ledger INSERT → KDS`; exact frozen snapshot price `₹30 × 2 = ₹60`) |

---

## 5. Scenario-Level SP-21 Test Evidence Matrix

### Backend / Isolated PGlite (`services/api/src/tests/sp21-modifier-engine.test.mjs` — 12/12 passed)
| Scenario | Test # | Result |
|---|---|---|
| Admin CRUD, group rules, `DEC-MOD-CEIL-01/02`, hard-delete trigger (`55000`), RBAC (`403`), cross-tenant isolation (`404`) | Test 1 | **PASS** |
| Published menu excludes inactive options & sorts deterministically | Test 2 | **PASS** |
| Distinct option counting vs qty stacking, `BigInt` pricing, missing required, qty exceeded, cross-group, unassigned group | Test 3 | **PASS** |
| Duplicate group/option rejected (`422`) before idempotency reservation; replay parity & `409` conflict | Test 4 | **PASS** |
| Pending order survives option price hike, option deactivation & detachment → materializes frozen snapshot → KDS snapshot immutable after bump; exact retry `0` inserted / `4` verified | Test 5 | **PASS** |
| Placement `L1–L5` audit, `setMenuItemAvailabilityOperation` `FOR UPDATE`, tampered subtotal `409` | Test 6 | **PASS** |
| Admin assignment SQL trace (`L1 → L3 → DELETE/UPDATE/INSERT`, `0` manual `L4`), composite `ORDER BY` on `L2/L3/L5`, cross-tenant FK `23503 → 404` | Test 7 | **PASS** |
| Omitted & partially satisfied required groups rejected (`422`, `0` rows) & omitted optional allowed on both Standard & Pay-First | Test 8 | **PASS** |
| Canonical idempotency exact Issue B property order (`selections`), `(itemId, quantity, notes ?? '', JSON.stringify(modifiers))` sort, all equivalence & sensitivity cases, live Pay-First replay & `409` | Test 9 | **PASS** |
| `BigInt` overflow (`422 monetary_overflow`) & partial / mismatched / extra ledger rejection (`409`) | Test 10 | **PASS** |
| Standard Dine-In `acceptStaffOrderAtomic` SQL trace (`Rank 5 → Rank 6a → Rank 6b → ledger → KDS`), full group deactivation survival, & `SET LOCAL ROLE asso_app_user` privilege check | Test 11 | **PASS** |
| Pay-First `releasePayFirstOrderAtomic` SQL trace (`orders FOR UPDATE → Rank 5 → Rank 6a → Rank 6b → ledger → KDS`) & frozen snapshot verification | Test 12 | **PASS** |

### Frontend (`apps/web/src/tests/sp21-modifier-ui.test.mjs` — 3/3 passed)
- Test 1: Distinct option counting, missing required, overflow, qty ceiling.
- Test 2: Integer-paise `calculateStructuredModifiersPaise`, `calculateCartLinePaise`, grouped `serializeModifiersToApiPayload`.
- Test 3: Source contracts for `ItemCustomizationModal.tsx`, `CartDrawer.tsx`, `MenuModifiersAdminView.tsx`, `admin/layout.tsx`, and `KdsDisplayView.tsx`.

---

## 6. Four-Category Status & Remaining Gates

1. **Implemented & Automated-Tested:** Full SP-21 Stage 2 engine, routes, client, OpenAPI specs, UI components, v1.3 Issue B canonical idempotency, v1.3.2 assignment & release lock sequences, `order_lines` safety audit, `asso_app_user` privilege compatibility (**404/404 API**, **89/89 Web**, **24/24 DB/journal** with **394/394 RLS assertions**, **0 TS errors**).
2. **Implemented — NOT Manually Browser-Tested:** `/admin/menu/modifiers`, dynamic `ItemCustomizationModal`, `CartDrawer` edit round-trip, and `KdsDisplayView` modifier rendering against live Fastify + PostgreSQL.
3. **Not Verified (Single-Connection PGlite Limitations — 9 Staging Concurrency Tests):** Placement vs option deactivation, option price update, group rule update, new required group assignment, assignment removal, base-price/availability update; concurrent placements sharing catalogue rows; concurrent duplicate release retry; interleaved deadlock stress test.
4. **Blocked / Deferred / Out of Scope:** Hosted Supabase Auth live login (`P0-03`); hosted Migrations `0027–0030`; real online payment capture; GST/tax (`B-01` / `KG-04`); `WS-POS-01`, `WS-PAY-01`, `Task 1.7`; deferred Task 1.4 print/rotation QA.

---

## 7. Boundary Attestation

- Migration `0030_menu_modifiers.sql` unchanged; no new migration created; no `UPDATE` grant added to `order_lines`.
- No hosted Supabase access, no persistent/shared DB migrations, no deployment, commit, or push.
- `.cache/dev-mock-state/mock-state.json` preserved untouched (`persistedAt: 2026-11-22T19:35:01.464Z`, `8` orders, `14` tickets).
- `WS-POS-01`, `WS-PAY-01`, and `Task 1.7` not started.
- **Stopping for Product Owner sign-off.**
