# ASSO QR ORDER — WS-MOD-01: SP-21 RELATIONAL MENU MODIFIER ENGINE
## Final Design Reconciliation v1.3 (Pre-Stage-1 Approval Package)

**Document Reference:** `WS-MOD-01-SP21-Design-v1.3-Final-Approval.md`  
**Date:** 21 December 2026  
**Document Status:** FINAL DESIGN RECONCILIATION — AWAITING SEPARATE PRODUCT OWNER STAGE 1 AUTHORIZATION  
**Execution Mode:** STRICTLY READ-ONLY (zero SQL, Drizzle, source, test, database, or mock-state modifications)  
**Proposed Migration Number:** `0030_menu_modifiers.sql` — **NOT CREATED OR AUTHORIZED**  
**Supersedes:** `WS-MOD-01-SP21-Design-v1.2-Final-Preflight-Review.md` (which still referenced `0028_menu_modifiers.sql` and contained gaps resolved below)

**Repository Baseline Verified (Post P0-03 & P0-06):**
- `packages/db/migrations/meta/_journal.json`: entries `idx 0` through `idx 29`
  - `0028_staff_session_cookie_bridge` (`idx 28`, P0-03)
  - `0029_finance_rbac_permissions_seed` (`idx 29`, P0-06)
  - **Next free migration number:** **`0030`**
- `packages/db/src/schema/kitchen.ts`, `orders.ts`
- `packages/db/migrations/0000_clammy_sway.sql`, `0001_tenant_isolation_rls.sql`, `0024_kitchen_fulfillment_foundation.sql`
- `services/api/src/domain/order-service.ts`, `pay-first-service.ts`, `staff-order-service.ts`, `kitchen-service.ts`

---

## 1. Six Binding Product Owner Decisions (Unchanged)

| # | Decision | Binding Rule | Enforcement Layer |
|---:|---|---|---|
| 1 | **Selection counting** | `min_selections` and `max_selections` count **distinct selected option IDs**, not total option quantities. | Fastify domain validator (`422` on bound violation or duplicate option/group) |
| 2 | **Group reuse** | Assigned menu items use **identical selection rules** from the master `modifier_groups` row; no item-level overrides. | Schema (`menu_item_modifier_groups` carries no rule columns) |
| 3 | **Outlet pricing** | Modifier option pricing is **tenant-wide master data**, not outlet-specific. | Schema (`modifier_options.price_paise`; no outlet modifier price override table) |
| 4 | **Option quantity** | Multiple units of the same option are permitted up to `max_quantity_per_item` per menu-item unit. | Schema check + Fastify validator; multiplied by `menu_item_quantity` |
| 5 | **Snapshot timing** | Freeze validated selections and prices in `order_lines.modifier_selection_snapshot` (JSONB) **at order placement**; materialize normalized ledger rows in `order_line_modifiers` **at order release**. | Two-stage transaction lifecycle |
| 6 | **Required group** | A group is required if and only if `min_selections >= 1`. | DB check constraint `chk_modifier_groups_required_coherence` |

**Worked Example Preserved (2 × Paneer Tikka, Base ₹280 = 28,000 paise):**
- Extra Cheese (₹30, `max_quantity_per_item = 2`) × 2 → `6,000` per item → `12,000` line total
- Extra Paneer (₹40, `max_quantity_per_item = 2`) × 1 → `4,000` per item → `8,000` line total
- Olives (₹20, `max_quantity_per_item = 3`) × 3 → `6,000` per item → `12,000` line total
- **Distinct options count = `3`** (NOT `6`); `modifier_subtotal_paise = 32,000`; `line_subtotal_paise = 56,000 + 32,000 = 88,000`.

---

## 2. Resolved Design Issues (v1.2 → v1.3 Corrections)

### Issue A — Pending-Order Catalogue Deletion (Critical v1.2 Defect Fixed)

**Defect in v1.2:** Design v1.2 granted `DELETE` on `modifier_groups` and `modifier_options` to `asso_app_user`, assuming `ON DELETE RESTRICT` on `order_line_modifiers` protects history. **It does not protect pending orders.** Between order placement (`AwaitingStaffAcceptance` / `AwaitingPayment`) and order release, selections exist only inside JSONB `order_lines.modifier_selection_snapshot`; zero rows exist in `order_line_modifiers`. Hard-deleting a group or option while an order is pending would cause release-time `INSERT INTO order_line_modifiers` to fail with SQLSTATE `23503`, making a **valid pending order permanently un-releasable**.

**v1.3 Resolution (Soft-Deactivation Only):**
1. **Revoke/omit `DELETE` grant completely** on `modifier_groups` and `modifier_options` for `asso_app_user`. Runtime privileges are strictly `SELECT, INSERT, UPDATE`.
2. **Catalogue removal = soft-deactivation only:** `UPDATE ... SET is_active = false, updated_at = now()`.
   - Deactivated groups/options are excluded from `GET /customer/v1/menu` and rejected on **new** order submissions.
   - Pending orders referencing deactivated groups/options **remain 100% releasable** because master rows still exist and composite FKs on `order_line_modifiers` succeed.
   - Released/historical orders keep full relational integrity and immutable snapshot names/prices.
3. **Item-to-group detachment (`DELETE FROM menu_item_modifier_groups`) IS permitted** because neither `order_lines` nor `order_line_modifiers` has a foreign key to `menu_item_modifier_groups`. Detaching affects only future orders.
4. **Database defense-in-depth:** Retain `ON DELETE RESTRICT` on all FKs referencing `modifier_groups` and `modifier_options` so even privileged maintenance SQL cannot delete a referenced row once materialized.
5. **Pre-release admin rule:** Admin UI/API returns `409` or offers soft-deactivation instead of hard delete; no hard-delete route is exposed for `modifier_groups` or `modifier_options`.
6. **Optional future hardening (non-blocking):** A `BEFORE DELETE` trigger raising SQLSTATE `55000` on `modifier_groups`/`modifier_options` is optional if direct maintenance deletion must also be blocked.

---

### Issue B — Canonical Idempotency Specification

**Repository Evidence:** Both `services/api/src/domain/order-service.ts:47-54` (`customer_order_submission`) and `services/api/src/domain/pay-first-service.ts:143-151` (`customer_pay_first_order_submission`) currently compute SHA-256 hashes using:
- Untrimmed `notes ?? null` and `customerNotes ?? null`
- Sort by `itemId` only (duplicate `itemId` lines with different quantities/notes/modifiers produce order-dependent hashes)
- Zero modifier support

**Defect in v1.2:** Design v1.2's `groupMap` normalization snippet silently **merged** duplicate `modifierGroupId` entries across the `item.modifiers` array instead of rejecting them.

**v1.3 Resolution — Single Shared Helper (`computeCanonicalOrderRequestHash`)** reused by BOTH `order-service.ts` and `pay-first-service.ts`:

```ts
interface CanonicalModifierSelection {
  optionId: string;
  quantity: number;
}

interface CanonicalModifierGroup {
  modifierGroupId: string;
  selections: CanonicalModifierSelection[];
}

interface CanonicalOrderItem {
  itemId: string;
  quantity: number;
  notes: string | null;
  modifiers: CanonicalModifierGroup[];
}

interface CanonicalOrderPayload {
  outletId: string;
  contextId: string;
  customerNotes: string | null;
  items: CanonicalOrderItem[];
}
```

**Mandatory Normalization & Validation Rules:**
1. **Normalize identifiers:** Lowercase trimmed UUID strings (`id.trim().toLowerCase()`) for `outletId`, `contextId`, `itemId`, `modifierGroupId`, and `optionId`.
2. **Normalize notes:** `notes?.trim() ? notes.trim() : null` (so `undefined`, `null`, `""`, and `"   "` all canonicalize to `null`). Same for `customerNotes`.
3. **Default option quantity:** `sel.quantity ?? 1`; reject non-integers or `< 1` with `400 invalid_modifier_quantity`.
4. **Reject duplicate `modifierGroupId` per item line** with `422 duplicate_modifier_group` (use `seenGroupIds = new Set<string>()` — **never** silently merge!).
5. **Reject duplicate `optionId` within a group** with `422 duplicate_modifier_option` (never silently sum or overwrite!).
6. **Omit empty modifier groups:** If a client sends `{ modifierGroupId, selections: [] }`, reject if group is required; otherwise drop the empty entry from the canonical array **after** duplicate-group checking so `{ modifiers: [] }` and `{ modifiers: [{ modifierGroupId: g, selections: [] }] }` (for an optional group) behave identically.
7. **Deterministic sorting:**
   - Sort `selections` by `optionId` ASC (binary code-unit `<` / `>`, never locale-dependent `localeCompare`).
   - Sort `modifiers` by `modifierGroupId` ASC.
   - Sort `items` by tuple: `(itemId ASC, quantity ASC, notes ?? '' ASC, JSON.stringify(modifiers) ASC)`.
8. **Serialize and hash:** `sha256(JSON.stringify(canonicalPayload))` using fixed property insertion order above (UTF-8).

**Equivalence Matrix:**

| Pair of Requests | Canonical Hash Result | HTTP Outcome |
|---|---|---|
| Different JSON key order / different `items` array order / different `modifiers` or `selections` array order | **Identical** | Idempotent replay (`200`/`201` cached response) |
| `notes: undefined` vs `notes: null` vs `notes: "   "` | **Identical** | Idempotent replay |
| `modifiers: undefined` vs `modifiers: []` vs optional group with `selections: []` | **Identical** | Idempotent replay |
| `quantity: 1` vs omitted `quantity` on an option | **Identical** | Idempotent replay |
| Different `quantity` on item or option | **Different** | `409 idempotency_conflict` |
| Different `optionId`, added/removed optional group, or different trimmed `notes` | **Different** | `409 idempotency_conflict` |
| Duplicate `modifierGroupId` in same item line | Rejected before hashing/reservation | `422 duplicate_modifier_group` |
| Duplicate `optionId` in same group | Rejected before hashing/reservation | `422 duplicate_modifier_option` |

*(Important: Run structural duplicate checks BEFORE inserting into `idempotency_keys`, or ensure rejected requests roll back cleanly so a malformed retry does not poison the key.)*

---

### Issue C — Release Retry Integrity (`ON CONFLICT DO NOTHING` Replaced)

**Defect in v1.2:** Design v1.2 relied on `INSERT ... ON CONFLICT (tenant_id, order_line_id, modifier_option_id) DO NOTHING`, which silently ignores corrupted, partial, or drifted pre-existing rows in `order_line_modifiers`.

**v1.3 Resolution — Fail-Closed Exact Snapshot Reconciliation:**
Within the atomic release transaction (`acceptStaffOrderAtomic` / `releasePayFirstOrderAtomic`), for each locked `order_lines` row (sorted by `id ASC`):

1. Parse and validate `order_line.modifier_selection_snapshot` (must be an array; every entry must have valid UUIDs, non-empty names, non-negative integer `pricePaise`, integer `selectedQuantity >= 1`, integer `lineTotalPaise >= 0`). Compute `expectedTotalPaise` with `BigInt` and assert:
   - `expectedTotalPaise === BigInt(order_line.modifier_subtotal_paise)`
   - Else throw `500 modifier_snapshot_corrupted` (rolls back release transaction).
2. Query existing rows in `order_line_modifiers` for `(tenant_id, order_line_id)` ordered by `modifier_group_id ASC, modifier_option_id ASC`.
3. **Case 1 — Zero existing rows (first release):**
   - Insert all snapshot entries (sorted by `modifier_group_id ASC, modifier_option_id ASC`) **without** `ON CONFLICT DO NOTHING` (so any unexpected unique collision fails loudly!).
   - Re-assert inserted row count equals snapshot entry count and `SUM(line_total_paise_snapshot) === order_line.modifier_subtotal_paise`.
4. **Case 2 — Existing rows present (retry / concurrent replay):**
   - Compare **exact row count**: `existingRows.length === snapshotEntries.length`.
   - Compare **every row field-by-field** (after sorting both arrays by `modifier_group_id ASC, modifier_option_id ASC`):
     - `modifier_group_id`
     - `modifier_option_id`
     - `group_name_snapshot`
     - `option_name_snapshot`
     - `price_paise_snapshot`
     - `selected_quantity`
     - `line_total_paise_snapshot`
     - `group_display_order`
     - `option_display_order`
   - Verify `SUM(existing.line_total_paise_snapshot) === order_line.modifier_subtotal_paise`.
   - **If ALL match identically:** safe idempotent no-op (continue to KDS ticket verification/generation).
   - **If ANY count, ID, name, price, quantity, order, or sum differs:** **FAIL CLOSED** by throwing `409 modifier_ledger_integrity_mismatch` (rolling back the entire release transaction and emitting a structured `ERROR` log with `trace_id`, `order_id`, `order_line_id` — no silent skip!).

---

### Issue D — Database Security, Effective Grants & RLS Model

**Actual Repository Grants & RLS Verified:**

| Existing Table | Source Evidence | Current Effective Grants to `asso_app_user` | Current RLS Status |
|---|---|---|---|
| `order_lines` | `0001_tenant_isolation_rls.sql:22,144,181` | `SELECT, INSERT` *(NO `UPDATE`, NO `DELETE`)* | `ENABLE RLS` *(NOT yet `FORCE RLS`!)* |
| `kitchen_ticket_items` | `0024_kitchen_fulfillment_foundation.sql:344,391,437` | **`SELECT, INSERT, UPDATE`** *(table-level `UPDATE`!)* | `ENABLE RLS` + `FORCE RLS` |
| `menu_items` | `0000_clammy_sway.sql:73`, `0012:10` | `SELECT, INSERT, UPDATE` | `ENABLE RLS` + `FORCE RLS` (verify in 0025) |

**Defect in v1.2:**
1. v1.2 granted `DELETE` on `modifier_groups` and `modifier_options` (breaks pending-order release — fixed in Issue A).
2. v1.2 claimed `kitchen_ticket_items.modifiers_snapshot` being covered by table-level `UPDATE` was acceptable — **it allows runtime code to mutate KDS modifier snapshots after ticket creation!**

**v1.3 Effective Grants & RLS Matrix:**

| Table / Columns | Role | Effective Privileges | Prohibited | Exact SQL Mechanism in Proposed `0030` |
|---|---|---|---|---|
| `modifier_groups` | `asso_app_user` | `SELECT, INSERT, UPDATE` | **`DELETE`**, `TRUNCATE` | `GRANT SELECT, INSERT, UPDATE ON "modifier_groups" TO asso_app_user;` + `FORCE RLS` |
| `modifier_options` | `asso_app_user` | `SELECT, INSERT, UPDATE` | **`DELETE`**, `TRUNCATE` | `GRANT SELECT, INSERT, UPDATE ON "modifier_options" TO asso_app_user;` + `FORCE RLS` |
| `menu_item_modifier_groups` | `asso_app_user` | `SELECT, INSERT, UPDATE, DELETE` | `TRUNCATE` | `GRANT SELECT, INSERT, UPDATE, DELETE ON "menu_item_modifier_groups" TO asso_app_user;` + `FORCE RLS` |
| `order_line_modifiers` | `asso_app_user` | `SELECT, INSERT` | **`UPDATE`, `DELETE`**, `TRUNCATE` | `GRANT SELECT, INSERT ON "order_line_modifiers" TO asso_app_user;` + `FORCE RLS` + SQLSTATE `55000` trigger |
| `order_lines` *(incl. new `modifier_subtotal_paise`, `modifier_selection_snapshot`)* | `asso_app_user` | `SELECT, INSERT` *(inherited; immutable after insert)* | **`UPDATE`, `DELETE`**, `TRUNCATE` | Already insert-only from `0001:181`; add `ALTER TABLE "order_lines" FORCE ROW LEVEL SECURITY;` |
| `kitchen_ticket_items` *(incl. new `modifiers_snapshot`)* | `asso_app_user` | `SELECT, INSERT`; **column-level `UPDATE` ONLY on** `("status", "prepared_quantity", "handed_over_quantity", "cancelled_quantity", "awaiting_fulfillment_quantity", "updated_at")` | **`UPDATE` on `modifiers_snapshot`, `item_name`, `notes`, `ordered_quantity`, `order_line_id`, `ticket_id`, `tenant_id`**, **`DELETE`** | `REVOKE UPDATE ON "kitchen_ticket_items" FROM asso_app_user;` + `GRANT UPDATE (...) ON "kitchen_ticket_items" TO asso_app_user;` |

*(Stage 1 pre-flight check: verify every `UPDATE "kitchen_ticket_items"` statement in `kitchen-service.ts` only modifies those 6 columns — confirm before finalizing `0030`!)*

All 4 new tables use explicit role-targeted policies: `AS PERMISSIVE FOR ALL TO asso_app_user USING ("tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid) WITH CHECK (...)`. All policies fail closed when `app.current_tenant_id` is unset.

---

### Issue E — Migration Integrity & Numbering

**Journal Verification (`packages/db/migrations/meta/_journal.json`):**
- `idx 27`: `0027_guest_session_lookup_policy`
- `idx 28`: `0028_staff_session_cookie_bridge` *(P0-03)*
- `idx 29`: `0029_finance_rbac_permissions_seed` *(P0-06)*
- **Next available migration:** **`0030_menu_modifiers.sql`** (`idx: 30`, `version: "7"`, `breakpoints: true`).

**Existing Constraints Verified (Do NOT Duplicate):**
- `menu_items` already has `UNIQUE ("tenant_id", "id")` (`uq_menu_items_tenant_id` in `0000_clammy_sway.sql:73`).
- `order_lines` already has `UNIQUE ("tenant_id", "id")` (`uq_order_lines_tenant_id` in `0024_kitchen_fulfillment_foundation.sql:23`).
- **Drizzle sync note:** `packages/db/src/schema/orders.ts` does not yet declare `unique('uq_order_lines_tenant_id')` in TypeScript even though SQL Migration `0024:23` created it — sync that Drizzle declaration in Stage 1.

**Strict Anti-Drift Rules for Proposed `0030_menu_modifiers.sql`:**
- **NO `CREATE TABLE IF NOT EXISTS`** — use plain `CREATE TABLE`.
- **NO `ADD COLUMN IF NOT EXISTS`** — use plain `ALTER TABLE ... ADD COLUMN`.
- **NO `CREATE INDEX IF NOT EXISTS`** — use plain `CREATE INDEX` / `CREATE UNIQUE INDEX`.
- **NO `EXCEPTION WHEN duplicate_object THEN null;`** — use plain `CREATE POLICY`, `CREATE TRIGGER`, and `ALTER TABLE ... ADD CONSTRAINT`.
- **NO `DROP ... IF EXISTS`** unless intentionally replacing a named pre-existing object.
- Wrap `GRANT` / `REVOKE` in `DO $$ BEGIN IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN ... END IF; END $$;` (consistent with repo convention for PGlite/non-prod bootstrap, without hiding DDL drift).
- Migration must fail loudly on any partial pre-existing table, column, policy, trigger, or constraint.

---

### Issue F — Pricing, Ceilings & Integer Overflow Protection

**Defect in v1.2:** Design v1.2 proposed `max_quantity_per_item <= 99`, `menu_item_quantity <= 99`, and `price_paise <= 500,000` (₹5,000). Their product is **`4,900,500,000`**, which **overflows** PostgreSQL signed 32-bit `INTEGER` (`2,147,483,647`)!

**v1.3 Exact Bounded Ceilings (Mathematically Overflow-Safe per Option Row):**

| Field | Ceiling | DB `CHECK` Constraint |
|---|---:|---|
| `menu_item_quantity` (`order_lines.quantity`) | **`1..99`** | Domain enforces `[1, 99]`; DB already has `> 0` (`0000:160`) |
| `modifier_options.max_quantity_per_item` | **`1..20`** | `CHECK ("max_quantity_per_item" >= 1 AND "max_quantity_per_item" <= 20)` |
| `order_line_modifiers.selected_quantity` | **`1..20`** | `CHECK ("selected_quantity" >= 1 AND "selected_quantity" <= 20)` |
| `modifier_options.price_paise` | **`0..1,000,000`** *(₹0–₹10,000)* | `CHECK ("price_paise" >= 0 AND "price_paise" <= 1000000)` |
| `order_line_modifiers.price_paise_snapshot` | **`0..1,000,000`** | `CHECK ("price_paise_snapshot" >= 0 AND "price_paise_snapshot" <= 1000000)` |
| `order_line_modifiers.line_total_paise_snapshot` | **`0..2,147,483,647`** | `CHECK ("line_total_paise_snapshot" >= 0)` *(PostgreSQL `INTEGER` max)* |
| `order_lines.modifier_subtotal_paise` | **`0..2,147,483,647`** | `CHECK ("modifier_subtotal_paise" >= 0)` |

**Single-Row Overflow Proof:**
$$99 \times 20 \times 1,000,000 = 1,980,000,000 \le 2,147,483,647 \quad (\text{headroom: } 167,483,647\text{ paise}) \quad \checkmark$$

**Multi-Option / Multi-Line Sum Protection (`BigInt`):**
Even though a single option row cannot overflow, summing *multiple* options on one line or *multiple* lines on one order could exceed `2,147,483,647`. Therefore, Fastify domain pricing **must**:
1. Perform all intermediate multiplications and summations using **`BigInt`**.
2. Assert every `line_total_paise_snapshot`, `modifier_subtotal_paise`, `line_subtotal_paise`, `order.subtotal_paise`, and `order.total_paise` is `>= 0n && <= 2_147_483_647n` (throwing `400 monetary_overflow` / `line_total_overflow` before any SQL insert).
3. Assert exact reconciliation invariants before persisting:
   - `BigInt(modifier_subtotal_paise) === Σ BigInt(option.line_total_paise_snapshot)`
   - `BigInt(line_subtotal_paise) === (BigInt(base_price_paise) * BigInt(menu_item_quantity)) + BigInt(modifier_subtotal_paise)`
   - `BigInt(order.subtotal_paise) === Σ BigInt(order_line.line_subtotal_paise)`

*(No JavaScript floating-point arithmetic anywhere — strictly `BigInt` / validated integer paise per `AGENTS.md §4`.)*

---

### Issue G — Deterministic Lock Hierarchy & Multi-Connection Testing Requirements

**Canonical Lock Order (Order Release Transaction):**

```
Rank 1:   service_contexts                (FOR KEY SHARE)
Rank 2:   table_sessions                  (FOR UPDATE)
Rank 3:   bills                           (FOR UPDATE)
Rank 4:   orders                          (FOR UPDATE, UUID ASC if multi-order)
Rank 4.5: outlet_order_counters           (Atomic INSERT ... ON CONFLICT DO UPDATE)
Rank 5:   order_lines                     (FOR UPDATE, ORDER BY id ASC)
Rank 6a:  modifier_groups                 (FOR KEY SHARE, ORDER BY id ASC — explicit pre-lock!)
Rank 6b:  modifier_options                (FOR KEY SHARE, ORDER BY id ASC — explicit pre-lock!)
          └─ INSERT INTO order_line_modifiers (FK checks reuse already-held FOR KEY SHARE locks)
Rank 7:   kitchen_tickets                 (FOR UPDATE / INSERT, station_id UUID ASC)
Rank 8:   kitchen_ticket_items            (FOR UPDATE / INSERT, order_line_id UUID ASC, writes modifiers_snapshot)
Rank 9:   kitchen_station_event_cursors   (UPSERT, station_id UUID ASC)
```

*(Note: Explicit `FOR KEY SHARE` pre-locking on `modifier_groups` UUID ASC then `modifier_options` UUID ASC eliminates arbitrary FK-check acquisition order across snapshot rows during release!)*

**Admin Catalogue Transaction Lock Order:**
- When updating multiple groups/options or assigning groups to a menu item: lock `modifier_groups` by `id ASC` (`FOR UPDATE`), then `modifier_options` by `id ASC` (`FOR UPDATE`).

**Deadlock Statement (Truthful Engineering Position):**
**Deadlocks are NOT mathematically impossible.** While same-type release transactions follow a strict total order, overlapping transactions between:
- an order release (holding `orders`/`order_lines` and requesting `FOR KEY SHARE` on `modifier_groups`/`modifier_options`) and
- an admin bulk update (holding `FOR UPDATE` on `modifier_groups`/`modifier_options` in multi-row statements) or
- concurrent `menu_item_modifier_groups` mutations
can still interleave unpredictably depending on PostgreSQL query plans and trigger execution.

**Real Multi-Connection PostgreSQL Tests Required (Cannot Be Proven in Single-Connection PGlite):**
1. Concurrent order release + admin `UPDATE modifier_groups` (`is_active = false` / rename) across 2+ independent PG connections.
2. Concurrent order release + admin `UPDATE modifier_options` (`price_paise` change) verifying frozen snapshot price wins.
3. Concurrent order placement (validating active group/option) + admin soft-deactivation racing at commit boundary.
4. Concurrent duplicate `acceptStaffOrderAtomic` calls verifying zero duplicate `order_line_modifiers` rows and exact retry verification.
5. Simulated deadlock retry behavior (SQLSTATE `40P01`) if encountered under high contention.

---

### Issue H — KDS Snapshot Schema Reconciliation (Re-Verified Post P0-03 & P0-06)

Fresh inspection of the current repository confirms:
- `packages/db/src/schema/kitchen.ts:178-228` (`kitchenTicketItems`): columns are `id`, `tenant_id`, `ticket_id`, `order_line_id`, `item_name`, `notes`, `status`, `ordered_quantity`, `prepared_quantity`, `handed_over_quantity`, `cancelled_quantity`, `awaiting_fulfillment_quantity`, `created_at`, `updated_at`. **`modifiers_snapshot` DOES NOT EXIST.**
- `packages/db/migrations/0000`–`0029` (`grep -rn "modifiers_snapshot" packages/db/ services/api/src/`): **0 matches.**
- **Conclusion:** Adding `"modifiers_snapshot" jsonb NOT NULL DEFAULT '[]'::jsonb` + `CHECK (jsonb_typeof("modifiers_snapshot") = 'array')` to `kitchen_ticket_items` in proposed `0030_menu_modifiers.sql` is **non-duplicate and required**.

---

## 3. Corrected Proposed Schema Summary (`0030_menu_modifiers.sql` — NOT Created)

Key deltas versus v1.2 DDL:
1. Renumbered `0028_menu_modifiers.sql` → **`0030_menu_modifiers.sql`**.
2. Removed **all** `IF NOT EXISTS` and `EXCEPTION WHEN duplicate_object THEN null;` clauses.
3. Updated `max_quantity_per_item` and `selected_quantity` checks: `>= 1 AND <= 20`.
4. Updated `price_paise` and `price_paise_snapshot` checks: `>= 0 AND <= 1000000`.
5. Added `CHECK (jsonb_typeof("modifier_selection_snapshot") = 'array')` on `order_lines` and `CHECK (jsonb_typeof("modifiers_snapshot") = 'array')` on `kitchen_ticket_items`.
6. **Removed `DELETE` grant** on `modifier_groups` and `modifier_options` (strictly `SELECT, INSERT, UPDATE`).
7. Added `ALTER TABLE "order_lines" FORCE ROW LEVEL SECURITY;` (defense-in-depth).
8. Added **`REVOKE UPDATE ON "kitchen_ticket_items" FROM asso_app_user;`** + column-level `GRANT UPDATE` strictly on mutable fulfillment columns (excluding `modifiers_snapshot`).
9. Kept `ON DELETE RESTRICT` on all `order_line_modifiers` FKs, append-only SQLSTATE `55000` trigger, `FORCE RLS`, and `TO asso_app_user` policies.

*(Also note: do NOT recreate `uq_order_lines_tenant_id` or `uq_menu_items_tenant_id` — both already exist in Migrations `0024` and `0000`. Sync the missing Drizzle declaration of `uq_order_lines_tenant_id` in `packages/db/src/schema/orders.ts`.)*

---

## 4. Remaining Risks & Pre-Stage-1 Checks

| Risk / Item | Severity | Mitigation |
|---|---|---|
| Real PostgreSQL multi-connection contention (deadlocks, FK `FOR KEY SHARE` vs admin `UPDATE`) | Medium | Requires real PostgreSQL test environment (cannot be proven in PGlite). |
| `kitchen_ticket_items` column-level `UPDATE` revoke | Medium | Audit every `UPDATE "kitchen_ticket_items"` statement in `services/api/src/domain/kitchen-service.ts` during Stage 1 before finalizing column list. |
| Pending orders referencing groups detached via `menu_item_modifier_groups` | Low | Safe — release materialization reads master `modifier_groups`/`modifier_options` directly, never the M:N bridge table. |
| Pre-existing `order_lines` missing `FORCE RLS` | Low | Add `ALTER TABLE "order_lines" FORCE ROW LEVEL SECURITY;` in `0030` and verify all existing PGlite tests still pass. |
| Missing RBAC permission for modifier CRUD (`menu.modifiers.manage` vs existing `menu.price.update`) | Low | Confirm during Stage 2 API design whether Admin modifier CRUD reuses `menu.price.update` or adds a dedicated permission. |

---

## 5. Final Recommendation for Stage 1 Authorization

**Recommendation: APPROVE `WS-MOD-01` STAGE 1 (DATABASE SCHEMA & ISOLATED PGlite TESTS) USING DESIGN v1.3.**

All eight pre-flight design issues (A–H) are cleanly resolved against the actual post-P0-03/P0-06 repository state, with zero changes to the six binding Product Owner decisions.

**Recommended Stage 1 Scope (when separately authorized):**
1. Create `packages/db/migrations/0030_menu_modifiers.sql` (strict, no `IF NOT EXISTS`, no `duplicate_object` suppression).
2. Update `packages/db/migrations/meta/_journal.json` (`idx: 30`) and Drizzle schemas (`menu.ts`, `orders.ts` incl. `uq_order_lines_tenant_id` sync, `kitchen.ts`).
3. Verify every `UPDATE "kitchen_ticket_items"` statement in `kitchen-service.ts` against the proposed column-level `UPDATE` grant.
4. Add isolated transient PGlite tests proving: schema checks, overflow bounds, composite FKs, `FORCE RLS`, `asso_app_user` privilege matrix (incl. denied `DELETE` on groups/options and denied `UPDATE` on `modifiers_snapshot` / `order_line_modifiers`), SQLSTATE `55000` trigger, soft-deactivation keeping pending orders releasable, and exact failure on drift.
5. Do **not** execute `0030` against any persistent/hosted database.

---

## 6. Strict Read-Only Boundary Confirmation

- Zero SQL migrations created (`0030_menu_modifiers.sql` does **NOT** exist).
- Zero Drizzle schema, source, or test files modified.
- Zero database executions, zero hosted Supabase access, zero mock-state changes.
- Zero commits, pushes, deployments, WS-POS-01, WS-PAY-01, or Task 1.7 work performed.
- Only this design document (`WS-MOD-01-SP21-Design-v1.3-Final-Approval.md`) was created for Product Owner review.
