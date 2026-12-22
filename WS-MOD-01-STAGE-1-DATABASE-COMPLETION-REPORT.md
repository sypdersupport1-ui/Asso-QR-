# ASSO QR ORDER — WS-MOD-01 STAGE 1: DATABASE & SCHEMA COMPLETION REPORT

**Document Status:** STAGE 1 COMPLETE — AWAITING PRODUCT OWNER REVIEW & SEPARATE STAGE 2 AUTHORIZATION  
**Date:** 21 December 2026  
**Governing Specification:** `WS-MOD-01-SP21-Design-v1.3.2-Final-Lock-Approval.md` (8 binding Product Owner decisions: 6 original SP-21 + `DEC-MOD-CEIL-01` + `DEC-MOD-CEIL-02`)  
**Migration Created (Local Artifact Only):** `packages/db/migrations/0030_menu_modifiers.sql` *(never executed on any persistent/hosted database)*

---

## 1. Files Created & Modified

### Created
- `packages/db/migrations/0030_menu_modifiers.sql` — Forward-only SQL migration (strict anti-drift: **no `IF NOT EXISTS`**, **no `EXCEPTION WHEN duplicate_object THEN null;`**)
- `packages/db/src/tests/migration-0030-menu-modifiers.test.mjs` — Isolated transient PGlite verification suite (`13/13` pass, expanded for final evidence close-out)

### Modified
- `WS-MOD-01-SP21-Design-v1.3.2-Final-Lock-Approval.md` — Narrowed wording to: *"Concurrent placements acquire compatible shared catalogue row locks. Other transaction locks in the order lifecycle may still serialize requests."* (no change to lock modes or hierarchy)
- `packages/db/migrations/meta/_journal.json` — Registered `0030_menu_modifiers` at `idx: 30`, `when: 1793790000000`, `version: "7"`, `breakpoints: true`
- `packages/db/src/schema/menu.ts` — Added `modifierGroups`, `modifierOptions`, `menuItemModifierGroups`
- `packages/db/src/schema/orders.ts` — Added `modifierSubtotalPaise`, `modifierSelectionSnapshot`, array/bounds checks, synced existing `unique('uq_order_lines_tenant_id')` (created in Migration `0024:23`), and added `orderLineModifiers`
- `packages/db/src/schema/kitchen.ts` — Added `modifiersSnapshot` (`jsonb DEFAULT '[]'::jsonb NOT NULL`) and `chk_kitchen_ticket_items_mod_snapshot_array`
- `packages/db/src/tests/migration-journal-consistency.test.mjs` — Asserts `0027`, `0028`, `0029`, and `0030` (`idx: 30` latest)

*(Zero API/domain files, zero frontend files, zero Stage 2 files, zero mock fixtures modified.)*

---

## 2. Migration Journal Verification

Verified via `packages/db/src/tests/migration-journal-consistency.test.mjs` (`2/2` pass):
- `idx 24`: `0024_kitchen_fulfillment_foundation` — `when: 1793730000000` (`2026-11-03T18:20:00.000Z`)
- `idx 25`: `0025_workstream_1a_admin_grants` — `when: 1793740000000` (`2026-11-03T21:06:40.000Z`)
- `idx 26`: `0026_service_context_admin_grants` — `when: 1793750000000` (`2026-11-03T23:53:20.000Z`)
- `idx 27`: `0027_guest_session_lookup_policy` — `when: 1793760000000` (`2026-11-04T02:40:00.000Z`)
- `idx 28`: `0028_staff_session_cookie_bridge` *(P0-03)* — `when: 1793770000000` (`2026-11-04T05:26:40.000Z`)
- `idx 29`: `0029_finance_rbac_permissions_seed` *(P0-06)* — `when: 1793780000000` (`2026-11-04T08:13:20.000Z`)
- **`idx 30`: `0030_menu_modifiers`** *(WS-MOD-01 Stage 1 — latest entry)* — `when: 1793790000000` (`2026-11-04T11:00:00.000Z`, exact `+10,000,000 ms` convention, `version: "7"`, `breakpoints: true`; **no correction required**)
- Anti-drift verified: re-applying statement 1 of `0030` fails loudly with SQLSTATE `42P07` (`already exists`).

---

## 3. Drizzle / SQL Schema Consistency

| Object | SQL (`0030_menu_modifiers.sql`) | Drizzle Schema | Status |
|---|---|---|---|
| `modifier_groups` + `uq_modifier_groups_tenant_id` + 6 `CHECK`s + index | ✅ | `schema/menu.ts` | Match |
| `modifier_options` + composite FK + `DEC-MOD-CEIL-01` (`1..20`) + `DEC-MOD-CEIL-02` (`0..1,000,000`) + index | ✅ | `schema/menu.ts` | Match |
| `menu_item_modifier_groups` + composite PK & FKs (`ON DELETE RESTRICT`) + index | ✅ | `schema/menu.ts` | Match |
| `order_line_modifiers` + 3 composite FKs (`ON DELETE RESTRICT`) + unique + 3 `CHECK`s + index | ✅ | `schema/orders.ts` | Match |
| `order_lines.modifier_subtotal_paise`, `modifier_selection_snapshot`, 2 `CHECK`s | ✅ | `schema/orders.ts` | Match |
| `order_lines` existing `uq_order_lines_tenant_id` (`0024:23`) | Preserved (not duplicated) | Synced in `schema/orders.ts` | Match (exactly `1` constraint verified in `pg_constraint`) |
| `kitchen_ticket_items.modifiers_snapshot` + array `CHECK` | ✅ | `schema/kitchen.ts` | Match |

*(Note: `packages/db/src/schema/index.ts` already uses `export *` for `./menu`, `./orders`, and `./kitchen`, so all new exports are automatically available.)*

---

## 4. RLS, Grants, Triggers & Effective-Privilege Results

Verified in isolated transient PGlite (`packages/db/src/tests/migration-0030-menu-modifiers.test.mjs`, tests `7`–`12`):
- **`FORCE ROW LEVEL SECURITY`:** Verified `relrowsecurity = true` and `relforcerowsecurity = true` on `modifier_groups`, `modifier_options`, `menu_item_modifier_groups`, `order_line_modifiers`, **and** existing `order_lines`.
- **Transitive role memberships (`WITH RECURSIVE` over `pg_auth_members`, Test `11a`):** `asso_app_user` has **`0` direct or transitive parent roles** (and `rolsuper = false`, `rolbypassrls = false`, `rolcreaterole = false`, `rolcreatedb = false`).
- **Direct `PUBLIC` grants (Test `11b`):** `information_schema.role_table_grants WHERE grantee = 'PUBLIC'` returned **`[]`** (zero rows) across all 6 tables (`modifier_groups`, `modifier_options`, `menu_item_modifier_groups`, `order_line_modifiers`, `order_lines`, `kitchen_ticket_items`); `has_table_privilege('public', tbl, priv)` returned **`false`** for every combination of `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE` across all 6 tables.
- **Direct `asso_app_user` table grants (`information_schema.role_table_grants`, Test `11c`):** Exact match:
  - `modifier_groups`: `INSERT, SELECT, UPDATE`
  - `modifier_options`: `INSERT, SELECT, UPDATE`
  - `menu_item_modifier_groups`: `DELETE, INSERT, SELECT, UPDATE`
  - `order_line_modifiers`: `INSERT, SELECT`
  - `order_lines`: `INSERT, SELECT`
  - `kitchen_ticket_items`: `INSERT, SELECT` *(table-level `UPDATE` removed!)*
- **Direct `asso_app_user` column-level `UPDATE` grants (`information_schema.role_column_grants`, Test `11d`):** Exact match on `kitchen_ticket_items`: `awaiting_fulfillment_quantity`, `cancelled_quantity`, `handed_over_quantity`, `prepared_quantity`, `status`, `updated_at` (zero other columns).

### Per-Table Tenant A / Tenant B Isolation Matrix (Test `12`, as `asso_app_user`)

| Table | Missing Context Read | Tenant A Reads Own / Tenant B | Cross-Tenant `INSERT` (`WITH CHECK`) | Cross-Tenant `UPDATE` / `DELETE` | Cross-Tenant FK |
|---|:---:|:---:|:---:|:---:|:---:|
| `modifier_groups` | `0` rows | `>= 1` / `0` rows | Blocked (`42501`) | `UPDATE` `0` rows; `DELETE` `42501` | — |
| `modifier_options` | `0` rows | `>= 1` / `0` rows | Blocked (`42501`) | `UPDATE` `0` rows; `DELETE` `42501` | — |
| `menu_item_modifier_groups` | `0` rows | `>= 1` / `0` rows | Blocked (`42501`) | `UPDATE` `0` rows; `DELETE` `0` rows | Blocked (`23503`, Test `5`) |
| `order_line_modifiers` | `0` rows | `>= 1` / `0` rows | Blocked (`42501`) | `UPDATE`/`DELETE` `42501` (no grant) | Cross-group blocked (`23503`, Test `5`) |
| `order_lines` | `0` rows | `>= 1` / `0` rows | Blocked (`42501`) | `UPDATE`/`DELETE` `42501` (no grant) | — |

*(Note on PGlite limitation: managed Supabase default grants, `anon`/`authenticated` roles, and pre-existing cluster role memberships do not exist in fresh PGlite and must still be re-audited on staging PostgreSQL.)*

- **Triggers (SQLSTATE `55000`, verified even as owner/superuser in PGlite, Test `8`):**
  - `UPDATE` / `DELETE` on `order_line_modifiers` → blocked (`55000`).
  - `DELETE` / `TRUNCATE` on `modifier_groups` and `modifier_options` → blocked (`55000`).
  - Soft-deactivation (`UPDATE modifier_options SET is_active = false`) → **succeeds**.
  - M:N detachment (`DELETE FROM menu_item_modifier_groups`) → **succeeds**.
- **Behavioral DML denials (`asso_app_user`, Test `10`):**
  - `UPDATE order_lines SET modifier_selection_snapshot = ...` → `42501`
  - `UPDATE order_lines SET modifier_subtotal_paise = 0` → `42501`
  - `UPDATE order_line_modifiers SET price_paise_snapshot = 0` → `42501`
  - `DELETE FROM order_line_modifiers` / `modifier_groups` / `modifier_options` → `42501`

---

## 5. KDS `kitchen_ticket_items` Column-Level `UPDATE` Verification

Verified via `has_column_privilege('asso_app_user', 'kitchen_ticket_items', col, 'UPDATE')` and real DML execution:

| Column | Permitted? | Verified |
|---|:---:|---|
| `status` | ✅ `true` | Behavioral `UPDATE` succeeded |
| `prepared_quantity` | ✅ `true` | Behavioral `UPDATE` succeeded |
| `handed_over_quantity` | ✅ `true` | Behavioral `UPDATE` succeeded |
| `cancelled_quantity` | ✅ `true` | Behavioral `UPDATE` succeeded |
| `awaiting_fulfillment_quantity` | ✅ `true` | Behavioral `UPDATE` succeeded |
| `updated_at` | ✅ `true` | Behavioral `UPDATE` succeeded |
| `modifiers_snapshot` | ❌ `false` | DML rejected (`42501`) |
| `item_name` | ❌ `false` | DML rejected (`42501`) |
| `notes` | ❌ `false` | `has_column_privilege = false` |
| `ordered_quantity` | ❌ `false` | DML rejected (`42501`) |
| `order_line_id`, `ticket_id`, `tenant_id`, `id`, `created_at` | ❌ `false` | `has_column_privilege = false` |

**All 5 Existing `kitchen-service.ts` `UPDATE` Shapes Executed as `asso_app_user` (Test `13`, `SAVEPOINT`-isolated):**
- Shape 1 (`kitchen-service.ts:1043`, `bumpKitchenTicketItemOperation`): `status`, `prepared_quantity`, `updated_at` — **PASS**
- Shape 2 (`kitchen-service.ts:1182`, `bumpKitchenTicketOperation`): `status`, `prepared_quantity`, `updated_at` — **PASS**
- Shape 3 (`kitchen-service.ts:1368`, `cancelKitchenTicketItemOperation`): `cancelled_quantity`, `awaiting_fulfillment_quantity`, `prepared_quantity`, `status`, `updated_at` — **PASS**
- Shape 4 (`kitchen-service.ts:1637`, `handoverKitchenTicketItemOperation`): `handed_over_quantity`, `awaiting_fulfillment_quantity`, `prepared_quantity`, `status`, `updated_at` — **PASS**
- Shape 5 (`kitchen-service.ts:1797`, `handoverKitchenTicketOperation`): `handed_over_quantity = handed_over_quantity + 2`, `awaiting_fulfillment_quantity = 0`, `prepared_quantity = 0`, `status = 'HandedOver'`, `updated_at` — **PASS**

---

## 6. Numeric Boundaries, Overflow & JSONB Verification

- `DEC-MOD-CEIL-01` (`max_quantity_per_item` / `selected_quantity`): `1` and `20` accepted; `0` and `21` rejected (`23514`).
- `DEC-MOD-CEIL-02` (`price_paise` / `price_paise_snapshot`): `0` and `1,000,000` accepted; `-1` and `1,000,001` rejected (`23514`).
- Single-row overflow ceiling: `1,980,000,000` (`99 × 20 × 1,000,000`) inserts cleanly in `INTEGER`; `2,147,483,648` rejected (`22003 numeric_value_out_of_range`); negative `line_total_paise_snapshot` rejected (`23514`).
- `modifier_groups` checks: invalid `selection_mode`, negative `min_selections`, `max_selections = 0`, `min > max`, `SINGLE` with `max = 2`, and incoherent `is_required` all rejected (`23514`).
- Composite FKs: cross-tenant item→group assignment and cross-group option in `order_line_modifiers` rejected (`23503`).
- JSONB defaults: `'[]'::jsonb` confirmed on both `order_lines.modifier_selection_snapshot` and `kitchen_ticket_items.modifiers_snapshot`; object `'{}'::jsonb` rejected (`23514`).

---

## 7. Type-Check & Isolated PGlite Regression Results

### Workspace Type Checks
| Workspace | Command | Exit | Errors |
|---|---|---:|---:|
| `@asso/db` | `pnpm --filter @asso/db type-check` | `0` | **`0`** |
| `@asso/api-client` | `pnpm --filter @asso/api-client type-check` | `0` | **`0`** |
| `web` | `pnpm --filter web type-check` | `0` | **`0`** |
| `@asso/api` | `pnpm --filter @asso/api type-check` | `0` | **`0`** |

### PGlite Database & Journal Test Suites
| Suite | Pass | Fail | Skipped | Exit |
|---|---:|---:|---:|---:|
| `packages/db/src/tests/migration-journal-consistency.test.mjs` | **2** | 0 | 0 | `0` |
| `packages/db/src/tests/migration-0028-staff-session-cookie-bridge.test.mjs` | **8** | 0 | 0 | `0` |
| `packages/db/src/tests/migration-0030-menu-modifiers.test.mjs` *(new, expanded close-out)* | **13** | 0 | 0 | `0` |
| `packages/db/src/tests/pglite-isolated-migration-rls.test.mjs` | **394** | 0 | 0 | `0` |
| `packages/db/src/tests/migration-0025-privileges.test.mjs` | **14** | 0 | 0 | `0` |
| `packages/db/src/tests/migration-0026-service-contexts.test.mjs` | **16** | 0 | 0 | `0` |
| `packages/db/src/tests/migration-0027-guest-sessions.test.mjs` | **10** | 0 | 0 | `0` |
| **Total (DB + Journal)** | **457** | **0** | **0** | **`0`** |

*(API and web runtime code were untouched in Stage 1, so only DB/journal tests and all 4 workspace type checks were executed.)*

---

## 8. Unsupported PGlite Capabilities & Remaining Real-PostgreSQL Tests

The following behaviors **cannot** be faithfully verified inside single-connection transient PGlite and remain **NOT VERIFIED** until executed on a dedicated real PostgreSQL staging database:
1. **Multi-connection lock contention & race outcomes** (all 9 scenarios in Design v1.3.2 §8): `FOR SHARE` vs. `FOR NO KEY UPDATE` / `FOR UPDATE`, `L1` assignment `INSERT`/`DELETE` vs. placement, concurrent release retry, and SQLSTATE `40P01` deadlock behavior.
2. **Real PostgreSQL superuser vs. non-superuser maintenance role separation** and `pgaudit` alerts on `DISABLE TRIGGER` / `DROP TRIGGER` / `session_replication_role`.
3. **Managed Supabase default privileges & pre-existing role memberships** (`anon`, `authenticated`, `service_role`, `asso_app_user`) inspected via `information_schema.role_table_grants` and `pg_auth_members` after staging migration.
4. **PostgreSQL query-plan lock order** under `ORDER BY ... ASC FOR SHARE/UPDATE` with `ANY(...)` arrays at realistic table sizes.

---

## 9. Boundary & State Preservation Confirmation

- **Hosted Supabase / persistent databases:** Never accessed; `0030_menu_modifiers.sql` executed **only** inside disposable in-memory PGlite.
- **Mock state preserved:** `.cache/dev-mock-state/mock-state.json` verified untouched (`persistedAt: '2026-11-22T19:35:01.464Z'`, `8` orders, `14` tickets).
- **Stage 2 / other workstreams:** Zero API/domain, frontend, WS-POS-01, WS-PAY-01, Task 1.7, commit, push, or deployment actions performed.
- **Next step:** Stopped after Stage 1 for Product Owner review and separate **Stage 2 authorization**.
