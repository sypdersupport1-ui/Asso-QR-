# ASSO QR ORDER — WS-MOD-01: SP-21 DESIGN v1.3.2
## Final Lock Reconciliation & Stage 1 Approval Package

**Document Reference:** `WS-MOD-01-SP21-Design-v1.3.2-Final-Lock-Approval.md`  
**Date:** 21 December 2026  
**Document Status:** FINAL LOCK RECONCILIATION — READY FOR STAGE 1 AUTHORIZATION  
**Execution Mode:** STRICTLY READ-ONLY (zero migration `0030`, Drizzle, source, test, DB, or mock-state modifications)  
**Supersedes Lock Sections Of:** `WS-MOD-01-SP21-Design-v1.3-Final-Approval.md` & `WS-MOD-01-SP21-Design-v1.3.1-Final-Preflight.md` *(all other v1.3 / v1.3.1 sections remain preserved verbatim)*

---

## 1. Eight Binding Product Owner Decisions Confirmed

*(Note: the user prompt lists 6 original decisions + 2 approved numeric ceilings as "seven approved decisions (six original decisions plus the two approved numeric ceilings, recorded as two separate decisions)" — both ceilings are recorded explicitly as separate decisions below: `DEC-MOD-CEIL-01` and `DEC-MOD-CEIL-02`.)*

### Six Original SP-21 Binding Decisions (Preserved Unchanged)
1. **Selection counting:** `min_selections` and `max_selections` count **distinct selected option IDs**, not total option quantities.
2. **Group reuse:** Assigned menu items use **identical group selection rules** (no item-level rule overrides).
3. **Outlet pricing:** Modifier option pricing is **tenant-wide master data**, not outlet-specific.
4. **Option quantity:** Multiple units of the same option are permitted up to `max_quantity_per_item` per menu-item unit.
5. **Snapshot timing:** Freeze modifier selections and prices in `order_lines.modifier_selection_snapshot` (JSONB) **at placement**; materialize normalized `order_line_modifiers` ledger rows **at release**.
6. **Required group:** A group is required if and only if `min_selections >= 1`.

### Two Newly Approved Binding Numeric Ceiling Decisions
7. **`DEC-MOD-CEIL-01` — Quantity Ceiling (APPROVED):**
   - `modifier_options.max_quantity_per_item <= 20` (and `>= 1`)
   - `order_line_modifiers.selected_quantity <= 20` (and `>= 1`)
   - Enforced in **both** PostgreSQL `CHECK` constraints and Fastify domain validation.
8. **`DEC-MOD-CEIL-02` — Price Ceiling (APPROVED):**
   - `modifier_options.price_paise <= 1,000,000` paise (₹10,000; and `>= 0`)
   - `order_line_modifiers.price_paise_snapshot <= 1,000,000` paise (and `>= 0`)
   - Enforced in **both** PostgreSQL `CHECK` constraints and Fastify domain validation.

**Overflow Proof:** `99 (max menu_item_quantity) × 20 × 1,000,000 = 1,980,000,000 <= 2,147,483,647` (PostgreSQL `INTEGER` max), with `BigInt` intermediate summation and `<= 2,147,483,647` guards for multi-option/multi-line sums.

---

## 2. Final Unambiguous Lock Hierarchy

### 2.1 Why `FOR SHARE` Replaces `FOR KEY SHARE` During Placement
In PostgreSQL, a non-key `UPDATE` (`is_active`, `is_available`, `master_price_paise`, `override_price_paise`, `price_paise`, `min_selections`, `max_selections`, `is_required`, `display_order`, `name`) acquires `FOR NO KEY UPDATE`.
- `FOR KEY SHARE` **does NOT conflict** with `FOR NO KEY UPDATE` → permits stale reads!
- **`FOR SHARE` conflicts with both `FOR NO KEY UPDATE` AND `FOR UPDATE`** → guarantees every non-key attribute remains frozen until placement commits!
- **`FOR SHARE` is compatible with `FOR SHARE`** → concurrent placements acquire compatible shared catalogue row locks. Other transaction locks in the order lifecycle may still serialize requests.

### 2.2 Canonical Catalogue & Placement Partial Order (`L1 → L5`)

Every placement and catalogue transaction acquires locks strictly in ascending layer order and ascending UUID order within each layer:

```text
L1: menu_items                  (ORDER BY id ASC)
L2: menu_item_outlet_overrides  (ORDER BY menu_item_id ASC, outlet_id ASC)
L3: menu_item_modifier_groups   (ORDER BY menu_item_id ASC, modifier_group_id ASC)
L4: modifier_groups             (ORDER BY id ASC)
L5: modifier_options            (ORDER BY id ASC)
```

### 2.3 Exact Required SQL Locking Behavior by Operation

| Operation | L1 `menu_items` | L2 `menu_item_outlet_overrides` | L3 `menu_item_modifier_groups` | L4 `modifier_groups` | L5 `modifier_options` |
|---|---|---|---|---|---|
| **Customer Order Placement** (`submitCustomerOrder`, `submitPayFirstOrderOperation`) | **`FOR SHARE`** (`id ASC`) | **`FOR SHARE`** (`menu_item_id ASC, outlet_id ASC` — if row exists) | **`FOR SHARE`** (all rows for requested `menu_item_id`s, `menu_item_id ASC, modifier_group_id ASC`) | **`FOR SHARE`** (all assigned + requested `group_id`s, `id ASC`) | **`FOR SHARE`** (all requested `option_id`s, `id ASC`) |
| **Admin Master Price / Item Update** (`updateMasterMenuItemPriceOperation`, `updateMenuItemOperation`) | **`FOR UPDATE`** (`id ASC`) | — | — | — | — |
| **Admin Outlet Override / Price** (`overrideOutletMenuItemPriceOperation`) | **`FOR UPDATE`** (`id ASC`) | **`FOR UPDATE`** (`menu_item_id ASC, outlet_id ASC`) | — | — | — |
| **Admin Availability / 86ing** (`setMenuItemAvailabilityOperation`) | **`FOR UPDATE`** (`id ASC`) *(upgrade required in Stage 2!)* | **`FOR UPDATE`** (`menu_item_id ASC, outlet_id ASC`) | — | — | — |
| **Admin Assignment Create / Delete / Reorder** (`menu_item_modifier_groups`) | **`FOR UPDATE`** (parent `menu_item_id` `ASC`) | — | **`FOR UPDATE`** (target rows `menu_item_id ASC, modifier_group_id ASC`) | **`FOR KEY SHARE`** (on `INSERT` only, `id ASC` — FK existence check; **never before L1!**) | — |
| **Admin Modifier Group Update / Deactivate** (`modifier_groups`) | — | — | — | **`FOR UPDATE`** (`id ASC`) | — |
| **Admin Modifier Option Create / Update / Deactivate** (`modifier_options`) | — | — | — | **`FOR KEY SHARE`** (parent `modifier_group_id` `ASC` — existence/tenant check) | **`FOR UPDATE`** (`id ASC`) |
| **Order Release Materialization** (`acceptStaffOrderAtomic`, `releasePayFirstOrderAtomic`) | — | — | — | **`FOR KEY SHARE`** (`id ASC`, Rank 6a — FK check only; ignores `is_active` & live `price_paise`) | **`FOR KEY SHARE`** (`id ASC`, Rank 6b — FK check only; ignores `is_active` & live `price_paise`) |

*(Release transaction retains existing operational hierarchy: `Rank 1 service_contexts (FOR KEY SHARE) → Rank 2 table_sessions (FOR UPDATE) → Rank 3 bills (FOR UPDATE) → Rank 4 orders (FOR UPDATE) → Rank 4.5 outlet_order_counters → Rank 5 order_lines (FOR UPDATE, id ASC) → Rank 6a modifier_groups (FOR KEY SHARE, id ASC) → Rank 6b modifier_options (FOR KEY SHARE, id ASC) → Rank 7 kitchen_tickets → Rank 8 kitchen_ticket_items → Rank 9 kitchen_station_event_cursors`.)*

---

## 3. Existing Codebase Locking Audit (Verified Evidence)

| Existing Function | Source Line | Current Lock on `menu_items` | Compatible with v1.3.2? |
|---|---|---|:---:|
| `updateMasterMenuItemPriceOperation` | `services/api/src/domain/menu-service.ts:159` | `FOR UPDATE` | ✅ Already compatible |
| `overrideOutletMenuItemPriceOperation` | `services/api/src/domain/menu-service.ts:314,333` | `menu_items FOR UPDATE` → `menu_item_outlet_overrides FOR UPDATE` | ✅ Already compatible |
| `updateMenuItemOperation` | `services/api/src/domain/admin-service.ts:968` | `FOR UPDATE` | ✅ Already compatible |
| **`setMenuItemAvailabilityOperation`** | `services/api/src/domain/admin-service.ts:1087-1091` | **NO lock** (plain `SELECT`) | ⚠️ **Must add `FOR UPDATE` in Stage 2** |

---

## 4. Admin Assignment Mutation Protocol (Closing the `FOR KEY SHARE` Gap)

**Why a bare FK `FOR KEY SHARE` lock fails:**  
Inserting into `menu_item_modifier_groups` causes PostgreSQL to take only `FOR KEY SHARE` on `menu_items`, which is **compatible** with a placement transaction holding `FOR SHARE` on `menu_items`! Thus, without an explicit parent lock, an admin could **insert a brand-new required modifier group** while a customer placement is concurrently validating the item's assigned groups and inserting an order **without** the newly required group!

**Mandatory Rule for EVERY Assignment Mutation (`INSERT`, `UPDATE display_order`, `DELETE`, or batch replace/reorder):**
1. **Before** inserting, updating, reordering, or deleting any row in `menu_item_modifier_groups`, the transaction **MUST** lock all affected parent `menu_items` rows in ascending UUID order using **`FOR UPDATE`**:
   ```sql
   SELECT "id"
   FROM "menu_items"
   WHERE "tenant_id" = $1::uuid
     AND "id" = ANY($2::uuid[])
   ORDER BY "id" ASC
   FOR UPDATE;
   ```
2. **Then** mutate `menu_item_modifier_groups` (deleting/updating rows in `menu_item_id ASC, modifier_group_id ASC` order; inserting new assignments sorted by `menu_item_id ASC, modifier_group_id ASC`).
3. **Never** acquire a `FOR UPDATE` lock on `modifier_groups` before acquiring `L1` (`menu_items FOR UPDATE`). On `INSERT`, PostgreSQL's FK check acquires only `FOR KEY SHARE` on `modifier_groups` (`L4`), preserving `L1 → L3 → L4`.
4. **Effect:** Because Placement holds `L1 menu_items FOR SHARE` and Assignment Mutation holds `L1 menu_items FOR UPDATE`, **`FOR SHARE` vs. `FOR UPDATE` strictly serializes** every assignment creation, deletion, and reorder against every order placement on that menu item — **even when no assignment row previously existed!**

*(Same mechanism also serializes first-time `INSERT INTO menu_item_outlet_overrides` inside `overrideOutletMenuItemPriceOperation` and the upgraded `setMenuItemAvailabilityOperation`, because both acquire `L1 menu_items FOR UPDATE` before inserting into `L2`!)*

---

## 5. Order Placement Step-by-Step Procedure (SQL Pattern)

Inside the placement transaction (`READ COMMITTED`), after idempotency reservation:
1. Validate duplicate `modifierGroupId` (`422`) and duplicate `optionId` (`422`) and compute canonical request hash (per v1.3 Issue B).
2. Extract deduplicated sorted arrays: `itemIds` (`ASC`), `requestedGroupIds` (`ASC`), `requestedOptionIds` (`ASC`).
3. **Lock `L1`:** `SELECT ... FROM "menu_items" WHERE "tenant_id" = $t AND "id" = ANY($itemIds) ORDER BY "id" ASC FOR SHARE;`
4. **Lock `L2`:** `SELECT ... FROM "menu_item_outlet_overrides" WHERE "tenant_id" = $t AND "outlet_id" = $o AND "menu_item_id" = ANY($itemIds) ORDER BY "menu_item_id" ASC, "outlet_id" ASC FOR SHARE;`
5. **Lock `L3`:** `SELECT "menu_item_id", "modifier_group_id", "display_order" FROM "menu_item_modifier_groups" WHERE "tenant_id" = $t AND "menu_item_id" = ANY($itemIds) ORDER BY "menu_item_id" ASC, "modifier_group_id" ASC FOR SHARE;`
6. Build `allGroupIds = uniqueSort([...assignedGroupIdsFromL3, ...requestedGroupIds])`.
7. **Lock `L4`:** `SELECT ... FROM "modifier_groups" WHERE "tenant_id" = $t AND "id" = ANY($allGroupIds) ORDER BY "id" ASC FOR SHARE;`
8. **Lock `L5`:** `SELECT ... FROM "modifier_options" WHERE "tenant_id" = $t AND "id" = ANY($requestedOptionIds) ORDER BY "id" ASC FOR SHARE;`
9. **Validate in memory strictly from the locked rows** (never rely on an earlier un-locked read):
   - Item is `is_active` and effective `is_available`.
   - Every active required assigned group (`is_required = true AND is_active = true`) has `distinctCount >= min_selections`.
   - Every requested group is assigned to that item (`L3`) and has `is_active = true` (`L4`).
   - Every requested option belongs to the requested group, has `is_active = true` (`L5`), and satisfies `1 <= qty <= max_quantity_per_item` (`<= 20`) and `0 <= price_paise <= 1,000,000`.
   - Compute pricing with `BigInt` strictly from locked `L1`/`L2` base price and locked `L5` `price_paise`; enforce `<= 2,147,483,647`.
10. Persist `orders`, `order_lines` (freezing `modifier_selection_snapshot` and `modifier_subtotal_paise`), and cache idempotency response. Commit.

*(Note: Under `READ COMMITTED`, locking queries that wait on a concurrent `UPDATE` return the newly committed row version automatically via EvalPlanQual; Step 9 MUST re-check `is_active`, `is_available`, `is_required`, `min_selections`, `max_selections`, `max_quantity_per_item`, and prices directly on the rows returned by Steps 3–8.)*

---

## 6. Deadlock Prevention Analysis

**Direction Consistency Proof Across All Paths:**
- Placement: `L1 → L2 → L3 → L4 → L5`
- Base-price / Item update: `L1`
- Outlet override / 86ing: `L1 → L2`
- Assignment create / delete / reorder: `L1 → L3 → L4`
- Group update / deactivate: `L4`
- Option create / update / deactivate: `L4 → L5`
- Order release materialization: `Ranks 1..5 → L4 (KEY SHARE) → L5 (KEY SHARE) → Ranks 7..9`

**No transaction path locks `L4` (or `L5`) and subsequently requests `L1`, `L2`, or `L3`.**  
No transaction path locks `L3` and subsequently requests `L1` or `L2`.  
Every multi-row lock uses deterministic ascending UUID order.

**Honest Deadlock Statement:** **Deadlocks are NOT mathematically impossible.** Future batch endpoints, PostgreSQL query-plan lock order variance on `ANY(...)` scans without an explicit sort barrier, foreign-key validation across concurrent composite updates, or future `orders` ↔ `menu_items` cross-paths can still introduce cycles. Therefore:
1. Lock queries must force deterministic row ordering (`ORDER BY ... ASC FOR SHARE/UPDATE` or subquery sorting before locking).
2. Real multi-connection PostgreSQL concurrency tests (below) are mandatory before staging/production sign-off.
3. API retry policy for SQLSTATE `40P01` remains recommended if contention occurs in production.

---

## 7. Complete Race-Condition Outcome Matrix

| Race Scenario | Lock Conflict | Winner & Exact Outcome | Pending Snapshot Integrity |
|---|---|---|---|
| **Placement vs. modifier group/option deactivation** | `L4`/`L5` `FOR SHARE` vs. `FOR NO KEY UPDATE` | **Placement first:** freezes active option & price; Admin waits then deactivates. **Admin first:** Placement receives `is_active = false` and rejects `422`. | Frozen snapshot preserved; pending order remains 100% releasable (no hard delete). |
| **Placement vs. modifier option price update** | `L5` `FOR SHARE` vs. `FOR NO KEY UPDATE` | **Placement first:** freezes old price; Admin waits then updates. **Admin first:** Placement freezes new committed price. | Frozen price immutable forever after placement. |
| **Placement vs. required-group change (`min_selections` / `is_required`)** | `L4` `FOR SHARE` vs. `FOR NO KEY UPDATE` | **Placement first:** validates under old rule; Admin waits then changes rule. **Admin first:** Placement validates under new rule (rejects `422` if missing required option). | Frozen snapshot reflects rule active at placement commit. |
| **Placement vs. new required-group assignment (`INSERT`)** | `L1` `FOR SHARE` vs. `L1` `FOR UPDATE` | **Placement first:** freezes pre-assignment order; Admin waits then inserts required group. **Admin first:** Placement observes newly inserted required group in `L3` and rejects `422` if missing. | Never inserts an order missing a group that was already committed when placement validated. |
| **Placement vs. assignment removal (`DELETE`)** | `L1` `FOR SHARE` vs. `L1` `FOR UPDATE` | **Placement first:** freezes snapshot before detachment; order remains releasable (release reads `L4`/`L5`, never `L3`). **Admin first:** Placement sees group absent in `L3` and rejects `422 modifier_group_not_assigned`. | Historical & pending snapshots unaffected by detachment. |
| **Placement vs. base-price change (master or outlet override)** | `L1` `FOR SHARE` vs. `L1` `FOR UPDATE` (and `L2`) | **Placement first:** freezes old base price; Admin waits then updates. **Admin first:** Placement freezes new base price. | `snapshot_base_price_paise` + `modifier_subtotal_paise` = `line_subtotal_paise` always coherent. |
| **Two simultaneous placements using same active modifiers** | `L1`–`L5` `FOR SHARE` vs. `FOR SHARE` | **Both acquire compatible shared catalogue row locks.** Other transaction locks in the order lifecycle may still serialize requests. | Independent immutable snapshots on each order's `order_lines`. |

---

## 8. Required Real Multi-Connection PostgreSQL Test Scenarios

*(Cannot be proven in single-connection PGlite; required before staging/production sign-off.)*

1. Placement holding `L5 FOR SHARE` vs. concurrent Admin `UPDATE modifier_options SET is_active = false` (verify Admin blocks until Placement commits; pending order still releases cleanly).
2. Admin `UPDATE modifier_options SET price_paise = ...` uncommitted vs. Placement (verify Placement blocks until Admin commits and freezes the new price).
3. Admin `UPDATE modifier_groups SET min_selections = 1, is_required = true` uncommitted vs. Placement omitting that group (verify Placement rejects `422`).
4. Admin `INSERT INTO menu_item_modifier_groups` (holding `L1 FOR UPDATE`) vs. Placement (holding `L1 FOR SHARE`) — both interleavings.
5. Admin `DELETE FROM menu_item_modifier_groups` (holding `L1 FOR UPDATE`) vs. Placement (holding `L1 FOR SHARE`) — both interleavings.
6. Admin `updateMasterMenuItemPriceOperation` and `setMenuItemAvailabilityOperation` (with new `FOR UPDATE`) vs. Placement.
7. Two simultaneous placements with overlapping `L1`–`L5` items/modifiers (verify compatible shared catalogue row locks with no catalogue-layer conflict; other lifecycle locks may still serialize requests).
8. Concurrent duplicate `acceptStaffOrderAtomic` calls verifying zero duplicate `order_line_modifiers` rows and exact snapshot reconciliation.
9. Concurrent order placement + admin catalogue edits under barrier stress verifying no unexpected `40P01` deadlocks across repeated iterations.

---

## 9. Preserved v1.3 / v1.3.1 Sections (Unchanged)

- Soft-deactivation-only catalogue policy (no `DELETE` grant on `modifier_groups` / `modifier_options`).
- Mandatory `BEFORE DELETE` and `BEFORE TRUNCATE` triggers raising SQLSTATE `55000` (with documented superuser/DDL limitation).
- Canonical idempotency helper shared by `order-service.ts` and `pay-first-service.ts` (rejecting duplicate `modifierGroupId` and `optionId`).
- Exact fail-closed release-time ledger reconciliation (replacing `ON CONFLICT DO NOTHING`).
- Effective-privilege testing (`pg_roles`, `pg_auth_members`, `has_table_privilege`, `has_column_privilege`, SQLSTATE `42501`/`55000`).
- `kitchen_ticket_items` column-level `UPDATE` restriction (all 6 mutated columns verified in `kitchen-service.ts`).
- `0030_menu_modifiers.sql` numbering (after `0028` & `0029`), strict anti-drift (no `IF NOT EXISTS`, no `duplicate_object` suppression), and missing `kitchen_ticket_items.modifiers_snapshot` confirmation.
- `BigInt` overflow-safe intermediate arithmetic and exact ledger reconciliation proofs.

---

## 10. Remaining Risks & Stage 2 Follow-Up

1. **`setMenuItemAvailabilityOperation` (`admin-service.ts:1087-1091`)** currently lacks `FOR UPDATE` on `menu_items` — must be added in Stage 2 (API/domain).
2. **PostgreSQL `ORDER BY` + `FOR SHARE` plan caution:** Wrap multi-row locking selects so sorting is guaranteed before locking (test in real PG).
3. **Real multi-connection PG concurrency suite** remains an external staging/production gate (cannot be executed in PGlite).
4. **Superuser/owner DDL bypass** of triggers remains an operational governance control (`pgaudit` + non-superuser runtime/maintenance roles).
5. **Admin modifier RBAC permission** (`menu.price.update` reuse vs. dedicated `menu.modifiers.manage`) to be confirmed during Stage 2 API design.

---

## 11. Strict Read-Only Boundary Confirmation

- Zero migrations created (`0030_menu_modifiers.sql` does **NOT** exist).
- Zero Drizzle schema, source, or test files modified.
- Zero SQL executed, zero hosted Supabase access, zero mock-state modifications, zero commits/pushes/deployments.
- Ready for final Product Owner Stage 1 authorization.
