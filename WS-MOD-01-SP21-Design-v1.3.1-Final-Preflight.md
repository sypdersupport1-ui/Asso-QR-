# ASSO QR ORDER — WS-MOD-01: SP-21 DESIGN v1.3.1
## Final Pre-Stage-1 Review (Focused Addendum to v1.3)

**Document Reference:** `WS-MOD-01-SP21-Design-v1.3.1-Final-Preflight.md`  
**Date:** 21 December 2026  
**Document Status:** FINAL PRE-STAGE-1 REVIEW — PENDING PRODUCT OWNER APPROVAL  
**Execution Mode:** STRICTLY READ-ONLY (zero SQL, migration `0030`, Drizzle, source, test, DB, or mock-state modifications)  
**Companion Specification:** `WS-MOD-01-SP21-Design-v1.3-Final-Approval.md` (all six binding Product Owner decisions preserved verbatim)  

---

## 1. Hard-Deletion Prevention for `modifier_groups` & `modifier_options` (Mandatory Triggers + Superuser Limits)

### 1.1 Evaluation: Privilege Revocation Alone Is Insufficient
Omitting `GRANT DELETE` on `modifier_groups` and `modifier_options` blocks `asso_app_user` only. It does **not** block:
- the table owner role,
- a maintenance/migration role holding `DELETE` privileges, or
- an ad-hoc admin SQL connection executing `DELETE` on rows referenced only by pending orders' JSONB snapshots.

### 1.2 Corrected Design — Mandatory `BEFORE DELETE` Triggers (Matches Repo Convention `0007` / `0014`)
Promote the optional trigger from v1.3 to **mandatory** inside proposed `0030_menu_modifiers.sql` (no `IF NOT EXISTS`, no `duplicate_object` suppression):

```sql
CREATE FUNCTION prevent_modifier_catalogue_delete()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Hard deletion on % is strictly prohibited; use soft-deactivation (is_active = false)', TG_TABLE_NAME
    USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_modifier_groups_prevent_delete
  BEFORE DELETE ON "modifier_groups"
  FOR EACH ROW EXECUTE FUNCTION prevent_modifier_catalogue_delete();

CREATE TRIGGER trg_modifier_options_prevent_delete
  BEFORE DELETE ON "modifier_options"
  FOR EACH ROW EXECUTE FUNCTION prevent_modifier_catalogue_delete();

-- Plus statement-level TRUNCATE protection (row triggers do NOT fire on TRUNCATE!)
CREATE TRIGGER trg_modifier_groups_prevent_truncate
  BEFORE TRUNCATE ON "modifier_groups"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_modifier_catalogue_delete();

CREATE TRIGGER trg_modifier_options_prevent_truncate
  BEFORE TRUNCATE ON "modifier_options"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_modifier_catalogue_delete();

-- Explicit revocations matching packages/db/migrations/0007_audit_log_immutability.sql
REVOKE DELETE, TRUNCATE ON "modifier_groups" FROM PUBLIC;
REVOKE DELETE, TRUNCATE ON "modifier_options" FROM PUBLIC;
-- (And within the guarded asso_app_user block:)
REVOKE DELETE, TRUNCATE ON "modifier_groups" FROM asso_app_user;
REVOKE DELETE, TRUNCATE ON "modifier_options" FROM asso_app_user;
```

**Defense-in-Depth Stack:**
1. Runtime API exposes **no hard-delete endpoint** for `modifier_groups` or `modifier_options` (soft-deactivation `is_active = false` only).
2. `asso_app_user` holds `SELECT, INSERT, UPDATE` only (`DELETE, TRUNCATE` revoked from `asso_app_user` and `PUBLIC`).
3. Mandatory `BEFORE DELETE` (per row) and `BEFORE TRUNCATE` (per statement) triggers raise SQLSTATE `55000` for **normal roles, maintenance roles, and table owners** under normal DML.
4. `ON DELETE RESTRICT` on `menu_item_modifier_groups` and `order_line_modifiers` blocks deletion even if triggers were ever absent.

### 1.3 Accurate Superuser & DDL Limitations
Triggers and `REVOKE` **cannot** stop a PostgreSQL `SUPERUSER` (or the table owner executing DDL) from bypassing protection via:
- `ALTER TABLE ... DISABLE TRIGGER ...;` followed by `DELETE` or `TRUNCATE`,
- `DROP TRIGGER ...;` followed by `DELETE` or `TRUNCATE`, or
- `SET session_replication_role = 'replica';` (requires superuser; skips ordinary triggers).

**Operational Mitigation:** Production runtime and standard maintenance roles must never be `SUPERUSER` or table owners; DDL-capable credentials must remain break-glass / CI migration-runner only, with database audit logging (`pgaudit` or cloud provider equivalent) alerting on `DISABLE TRIGGER`, `DROP TRIGGER`, or `ALTER TABLE` against catalogue/ledger tables.

---

## 2. Deterministic Transaction-Locking Procedure: Order Placement vs. Deactivation

### 2.1 Why Read-Then-Validate Without Locks Fails
Without row-level locks during placement (`submitCustomerOrder` / `submitPayFirstOrderOperation`), PostgreSQL `READ COMMITTED` permits this race:
1. Order placement reads `modifier_groups.is_active = true` and `modifier_options.is_active = true`, `price_paise = 3000`.
2. Admin simultaneously commits `UPDATE modifier_options SET is_active = false` (or `price_paise = 5000`) and/or `DELETE FROM menu_item_modifier_groups`.
3. Placement inserts an order with a snapshot of a **deactivated** option or stale price.

### 2.2 Exact Deterministic Locking Procedure at Order Placement
Inside the order-placement transaction (after idempotency reservation and menu-item validation):

```text
Step 1: Collect unique UUIDs across all requested items:
        - requestedItemIds    (sorted UUID ASC)
        - requestedGroupIds   (sorted UUID ASC, from all item.modifiers[].modifierGroupId)
        - requestedOptionIds  (sorted UUID ASC, from all selections[].optionId)

Step 2: Lock assigned bridge & master rows in STRICT deterministic order:
        a) menu_items                   FOR KEY SHARE   ORDER BY id ASC
        b) menu_item_modifier_groups    FOR KEY SHARE   ORDER BY menu_item_id ASC, modifier_group_id ASC
           (also lock ALL currently assigned groups for each requestedItemId so a concurrent
            required-group assignment/change is observed consistently!)
        c) modifier_groups              FOR SHARE       ORDER BY id ASC
           (NOT FOR KEY SHARE! FOR SHARE blocks concurrent UPDATE is_active / min / max / name
            until order placement commits, because PostgreSQL non-key updates take FOR NO KEY UPDATE,
            which conflicts with FOR SHARE but NOT with FOR KEY SHARE!)
        d) modifier_options             FOR SHARE       ORDER BY id ASC
           (blocks concurrent UPDATE is_active / price_paise / max_quantity_per_item / name
            until order placement commits!)

Step 3: Re-read & validate strictly against the locked rows:
        - Every required assigned group (is_required = true AND is_active = true) has >= min_selections distinct options.
        - Every requested group is active and assigned to that menu item.
        - Every requested option belongs to the referenced group, is active, and satisfies 1 <= qty <= max_quantity_per_item.
        - Compute pricing with BigInt from the locked option.price_paise values.
        - Reject immediately (rollback) if any locked row has is_active = false or fails rules (422).

Step 4: Freeze order_lines.modifier_selection_snapshot, order_lines.modifier_subtotal_paise,
        and order totals; commit.
```

> [!IMPORTANT]
> **Critical PostgreSQL Lock-Strength Correction:**  
> `FOR KEY SHARE` does **not** block `UPDATE modifier_options SET is_active = false` or `SET price_paise = 5000` because neither column is part of a primary/unique key! PostgreSQL acquires `FOR NO KEY UPDATE` on non-key updates. Therefore:
> - **Order placement** must acquire **`FOR SHARE`** on `modifier_groups`, `modifier_options`, and `menu_item_modifier_groups` (multiple concurrent placements still run in parallel without blocking each other!).
> - **Order release** (which only verifies FK existence via frozen snapshots and never re-validates `is_active` or live `price_paise`) uses **`FOR KEY SHARE`**.

### 2.3 Admin Deactivation / Price-Update Procedure
Inside the admin mutation transaction:
- Single or multi-row edits acquire **`FOR UPDATE`** (or `FOR NO KEY UPDATE` automatically via `UPDATE`) on `modifier_groups` sorted by `id ASC`, then `modifier_options` sorted by `id ASC`.
- **Single-row admin edits** on `modifier_groups` / `modifier_options` block until any overlapping order placement holding `FOR SHARE` commits or rolls back.

### 2.4 Race Outcome Matrix (Every Interleaving Defined)

| Race Interleaving | Winner | Exact Outcome |
|---|---|---|
| **Placement acquires `FOR SHARE` first**, then Admin runs `UPDATE is_active = false` (or `price_paise` change) | **Placement commits first** | Admin waits for Placement commit. Placement freezes the **pre-change** active option & price into `order_lines.modifier_selection_snapshot`. Admin then commits `is_active = false`. That pending order remains **100% releasable** (Issue A). Next order sees `is_active = false` and is rejected `422`. |
| **Admin acquires row lock first (`UPDATE is_active = false`)**, then Placement runs `SELECT ... FOR SHARE` | **Admin commits first** | Placement waits for Admin commit. Once Admin commits, PostgreSQL `READ COMMITTED` re-evaluates/returns the newly committed row (`is_active = false` — note: explicitly check `is_active` in application code **after** `SELECT ... FOR SHARE`, or re-fetch after lock acquisition so EvalPlanQual never misses a changed predicate!). Placement rejects with `422 modifier_option_inactive` / `modifier_group_inactive`. Zero stale order inserted. |
| **Admin updates `price_paise` first**, then Placement acquires `FOR SHARE` | **Admin commits first** | Placement reads and freezes the **new** committed `price_paise` cleanly (if client sent no expected price, server-authoritative price wins; if future client-price guard is added, returns `409 price_changed`). |
| **Placement A and Placement B overlap** on same active group/option | **Both succeed in parallel** | `FOR SHARE` is compatible with `FOR SHARE`; zero serialization bottleneck between customer orders. |
| **Placement acquires `FOR SHARE` on `menu_item_modifier_groups`**, Admin deletes assignment | **Whichever acquires lock first wins** | If Placement wins, Placement freezes snapshot before detachment; order remains releasable. If Admin wins, detached group is rejected `422 modifier_group_not_assigned`. |

**Deadlock Caveat (Restated):** Because Placement locks `menu_items → menu_item_modifier_groups → modifier_groups → modifier_options` (`id ASC`) and Admin locks `modifier_groups → modifier_options` (`id ASC`), deadlocks are minimized for those exact paths, **but NOT mathematically impossible** (e.g., if a future admin batch endpoint locks rows in non-ascending order or mixes item edits with option edits). Real multi-connection PostgreSQL contention tests remain mandatory before production sign-off.

---

## 3. Effective-Privilege Audit, Inherited Role Memberships & KDS `UPDATE` Verification

### 3.1 Exhaustive Audit of All Existing `UPDATE kitchen_ticket_items` Statements
Repository-wide search across `services/api/src/` confirmed exactly **5** `UPDATE kitchen_ticket_items` statements (all in `services/api/src/domain/kitchen-service.ts`):

| # | Line | Function | Columns Updated | Allowed by Proposed Column Grant? |
|---:|---:|---|---|:---:|
| 1 | `1043` | `bumpKitchenTicketItemOperation` | `status`, `prepared_quantity`, `updated_at` | ✅ |
| 2 | `1182` | `bumpKitchenTicketOperation` | `status`, `prepared_quantity`, `updated_at` | ✅ |
| 3 | `1368` | `cancelKitchenTicketItemOperation` | `cancelled_quantity`, `awaiting_fulfillment_quantity`, `prepared_quantity`, `status`, `updated_at` | ✅ |
| 4 | `1637` | `handoverKitchenTicketItemOperation` | `handed_over_quantity`, `awaiting_fulfillment_quantity`, `prepared_quantity`, `status`, `updated_at` | ✅ |
| 5 | `1797` | `handoverKitchenTicketOperation` | `handed_over_quantity`, `awaiting_fulfillment_quantity`, `prepared_quantity`, `status`, `updated_at` | ✅ |

**Exact union of mutated columns (6 columns):**
`("status", "prepared_quantity", "handed_over_quantity", "cancelled_quantity", "awaiting_fulfillment_quantity", "updated_at")`

**Columns protected from `UPDATE` (column-level privilege denied with SQLSTATE `42501`):**
`modifiers_snapshot`, `item_name`, `notes`, `ordered_quantity`, `order_line_id`, `ticket_id`, `tenant_id`, `id`, `created_at`.

### 3.2 Mandatory Inherited-Role & Effective-Privilege Tests (Stage 1 PGlite + Staging PG)
Testing `GRANT` DDL text alone is insufficient — PostgreSQL effective privileges depend on `PUBLIC`, role inheritance (`pg_auth_members`), `rolsuper`, and `rolbypassrls`. Stage 1 **must** include automated tests executing as `SET LOCAL ROLE asso_app_user` (plus introspection queries) asserting:

1. **Role attribute & membership check:**
   - `pg_roles`: `asso_app_user` has `rolsuper = false`, `rolbypassrls = false`, `rolcreaterole = false`, `rolcreatedb = false`.
   - `pg_auth_members`: assert `asso_app_user` inherits **zero** unexpected privileged parent roles (e.g., `postgres`, `pg_write_all_data`, `service_role`, table owner role).
2. **`has_table_privilege` & `has_column_privilege` assertions for `asso_app_user`:**
   - `has_table_privilege('asso_app_user', 'modifier_groups', 'DELETE') === false`
   - `has_table_privilege('asso_app_user', 'modifier_groups', 'TRUNCATE') === false`
   - `has_table_privilege('asso_app_user', 'modifier_options', 'DELETE') === false`
   - `has_table_privilege('asso_app_user', 'modifier_options', 'TRUNCATE') === false`
   - `has_table_privilege('asso_app_user', 'order_line_modifiers', 'UPDATE') === false`
   - `has_table_privilege('asso_app_user', 'order_line_modifiers', 'DELETE') === false`
   - `has_table_privilege('asso_app_user', 'order_lines', 'UPDATE') === false`
   - `has_table_privilege('asso_app_user', 'order_lines', 'DELETE') === false`
   - `has_column_privilege('asso_app_user', 'kitchen_ticket_items', 'modifiers_snapshot', 'UPDATE') === false`
   - `has_column_privilege('asso_app_user', 'kitchen_ticket_items', 'status', 'UPDATE') === true`
   - `has_column_privilege('asso_app_user', 'kitchen_ticket_items', 'prepared_quantity', 'UPDATE') === true`
   - `has_column_privilege('asso_app_user', 'kitchen_ticket_items', 'handed_over_quantity', 'UPDATE') === true`
   - `has_column_privilege('asso_app_user', 'kitchen_ticket_items', 'cancelled_quantity', 'UPDATE') === true`
   - `has_column_privilege('asso_app_user', 'kitchen_ticket_items', 'awaiting_fulfillment_quantity', 'UPDATE') === true`
   - `has_column_privilege('asso_app_user', 'kitchen_ticket_items', 'updated_at', 'UPDATE') === true`
   - `has_table_privilege('asso_app_user', 'kitchen_ticket_items', 'DELETE') === false`
3. **Behavioral negative DML assertions (actual SQLSTATE checks as `asso_app_user`):**
   - `UPDATE kitchen_ticket_items SET modifiers_snapshot = '[]'::jsonb` → rejected (`42501`).
   - `UPDATE order_lines SET modifier_selection_snapshot = '[]'::jsonb` → rejected (`42501`).
   - `UPDATE order_lines SET modifier_subtotal_paise = 0` → rejected (`42501`).
   - `UPDATE order_line_modifiers SET price_paise_snapshot = 0` → rejected (`42501`).
   - `DELETE FROM order_line_modifiers` → rejected (`42501`).
   - `DELETE FROM modifier_groups` / `modifier_options` → rejected (`42501` as `asso_app_user`; **`55000` as table owner / maintenance role**!).
   - `TRUNCATE modifier_groups` / `modifier_options` → rejected (`42501` as `asso_app_user`; **`55000` as table owner / maintenance role**!).
4. **Behavioral positive KDS regression:** all 5 `kitchen-service.ts` `UPDATE` operations succeed cleanly as `asso_app_user` under the column-level `UPDATE` grant.
5. **Note on `PUBLIC` / hosted Supabase roles:** On staging/production PostgreSQL (especially managed Supabase), also inspect `information_schema.role_table_grants` and `pg_auth_members` for `anon`, `authenticated`, and `asso_app_user` to confirm no default schema privileges re-grant `UPDATE`/`DELETE` on these tables.

---

## 4. Product Owner Decisions Required — Proposed Numeric Ceilings (NOT Previously Approved)

> [!WARNING]
> The numeric ceilings below were introduced during v1.3 overflow reconciliation and are **NOT previously approved product requirements**. They require explicit Product Owner sign-off before Stage 1 migration `0030` hard-codes them in SQL `CHECK` constraints.

| Proposed Decision ID | Parameter | Proposed Value | Status | Rationale / Trade-Off |
|---|---|---|---|---|
| **DEC-MOD-CEIL-01** | `modifier_options.max_quantity_per_item` & `order_line_modifiers.selected_quantity` ceiling | **`<= 20`** *(per single menu-item unit)* | **PROPOSED — AWAITING PO APPROVAL** | With `menu_item_quantity <= 99` and `price_paise <= 1,000,000`, guarantees single-row `line_total_paise_snapshot <= 1,980,000,000 < 2,147,483,647` (`INTEGER` max). Higher quantities (e.g., catering bulk add-ons up to 99) require switching `price_paise`/`line_total_paise_snapshot` to `BIGINT` or lowering `price_paise` ceiling. |
| **DEC-MOD-CEIL-02** | `modifier_options.price_paise` & `order_line_modifiers.price_paise_snapshot` ceiling | **`<= 1,000,000` paise (₹10,000)** | **PROPOSED — AWAITING PO APPROVAL** | Generous for restaurant add-ons/modifiers (e.g., extra cheese, lobster tail, craft upgrade) while preventing `INTEGER` overflow at `99 × 20`. If fine-dining/banquet modifiers exceed ₹10,000, consider `BIGINT` columns or lowering `max_quantity_per_item`. |

**Alternative Option for PO (if higher ceilings desired):** Use `BIGINT` for `line_total_paise_snapshot` and `modifier_subtotal_paise` (note: downstream `order_lines.line_subtotal_paise` and `orders.subtotal_paise`/`total_paise` are currently `INTEGER`, so `BIGINT` on modifiers alone would not eliminate the `INTEGER` ceiling on orders without a broader financial-column widening decision).

---

## 5. Remaining Risks Summary

| Risk | Mitigation |
|---|---|
| Superuser / table owner can disable triggers or run `SET session_replication_role = 'replica'` | Keep runtime & maintenance roles non-superuser/non-owner; audit DDL (`DROP TRIGGER`, `DISABLE TRIGGER`, `ALTER TABLE`). |
| Multi-connection lock contention & deadlocks (Placement `FOR SHARE` vs Admin `UPDATE`, or Release vs Admin `UPDATE`) | Mandatory real PostgreSQL multi-connection concurrency tests before staging/prod sign-off. |
| Managed Postgres default privileges granting unexpected access to `asso_app_user` / `PUBLIC` | Run `pg_auth_members`, `has_table_privilege`, and `has_column_privilege` checks in staging post-migration audit. |
| `DEC-MOD-CEIL-01` / `DEC-MOD-CEIL-02` unapproved | Stage 1 **must wait** for explicit PO sign-off on both ceilings (or alternative `BIGINT` decision). |
| `order_lines` `FORCE RLS` compatibility | Verify all existing 394 PGlite assertions still pass when `ALTER TABLE "order_lines" FORCE ROW LEVEL SECURITY;` is applied in Stage 1. |
| `menu.modifiers.manage` vs `menu.price.update` RBAC permission | Confirm during Stage 2 API design (does not block Stage 1 DDL). |

---

## 6. Strict Read-Only Boundary Confirmation

- Zero migrations created (`0030_menu_modifiers.sql` does **NOT** exist).
- Zero SQL executed, zero Drizzle schema/code/test files modified.
- Zero hosted Supabase access, zero mock-state modifications, zero commits/pushes/deploys.
- Only `WS-MOD-01-SP21-Design-v1.3.1-Final-Preflight.md` was created for final Product Owner approval.
