/**
 * ASSO QR ORDER — SP-21 Relational Menu Modifier Engine Domain Service
 *
 * Authority: WS-MOD-01 Design v1.3.2 (Final Lock Reconciliation)
 * Binding Product Owner Decisions:
 *   1. min_selections / max_selections count DISTINCT selected option IDs, not total quantities.
 *   2. Reusable modifier groups share identical selection rules across assigned menu items.
 *   3. Modifier option pricing is tenant-wide master data (no outlet overrides).
 *   4. Multiple units of the same option permitted up to max_quantity_per_item per menu-item unit.
 *   5. Freeze selections/prices in order_lines.modifier_selection_snapshot at placement;
 *      materialize normalized order_line_modifiers ledger rows at release.
 *   6. A group is required if and only if min_selections >= 1.
 *   7. DEC-MOD-CEIL-01: max_quantity_per_item & selected_quantity ∈ [1, 20].
 *   8. DEC-MOD-CEIL-02: price_paise & price_paise_snapshot ∈ [0, 1_000_000] paise (₹10,000).
 *
 * Lock Hierarchy (Design v1.3.2):
 *   - Order Placement: L1 menu_items -> L2 menu_item_outlet_overrides ->
 *     L3 menu_item_modifier_groups -> L4 modifier_groups -> L5 modifier_options
 *     ALL acquired FOR SHARE in deterministic ascending key order.
 *   - Admin Assignment Mutations: L1 menu_items FOR UPDATE (id ASC) ->
 *     L3 existing rows FOR UPDATE (menu_item_id ASC, modifier_group_id ASC) ->
 *     L3 DELETE/UPDATE (deterministic order) -> L3 INSERT (deterministic order) ->
 *     implicit L4 modifier_groups FOR KEY SHARE via composite FK validation on INSERT.
 *     (No manual L4 locks acquired prior to L3 mutation.)
 *   - Admin Group Update / Deactivation: L4 modifier_groups FOR UPDATE.
 *   - Admin Option Create / Update / Deactivation: L4 FOR KEY SHARE -> L5 FOR UPDATE.
 *
 * RBAC: Uses existing 'menu.price.update' permission (reused from menu catalog operations in
 * admin-service.ts) so Manager/Owner can manage modifiers while KitchenStaff/Waiter/Cashier
 * are denied without introducing an unapproved migration.
 */

import crypto from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { StaffPrincipal } from '../../../../packages/db/src/infra/transaction-context.ts';
import { assertAuthorized } from './rbac-service.ts';
import { DomainError } from '../plugins/error-handler.ts';
import type {
  ModifierGroupAdminView,
  ModifierOptionAdminView,
  MenuItemModifierGroupAssignmentView,
  OrderLineModifierSelectionInput,
  OrderLineModifierSnapshotEntry,
  PublishedModifierGroupView,
  PublishedModifierOptionView,
} from './types.ts';

export const MODIFIER_PRICE_MIN_PAISE = 0;
export const MODIFIER_PRICE_MAX_PAISE = 1_000_000; // DEC-MOD-CEIL-02 (₹10,000)
export const MODIFIER_QTY_MIN = 1;
export const MODIFIER_QTY_MAX = 20; // DEC-MOD-CEIL-01
export const ORDER_ITEM_QTY_MIN = 1;
export const ORDER_ITEM_QTY_MAX = 99;
export const PG_INT32_MAX = 2_147_483_647n;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Deterministic binary code-unit string comparison (never locale-dependent). */
export function compareBinary(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function validateUuid(value: unknown, label: string, statusCode = 400): string {
  if (typeof value !== 'string' || !UUID_REGEX.test(value.trim())) {
    throw new DomainError(`invalid_${label}`, `${label} must be a valid UUID`, statusCode);
  }
  return value.trim().toLowerCase();
}

function assertSafeInt32(value: bigint, label: string): number {
  if (value < 0n || value > PG_INT32_MAX) {
    throw new DomainError(
      'monetary_overflow',
      `${label} exceeds supported 32-bit integer paise limit (${PG_INT32_MAX.toString()})`,
      422,
    );
  }
  return Number(value);
}

function getActorUserId(principal: StaffPrincipal): string {
  return principal.userId;
}

async function assertModifierAdminPermission(
  tx: any,
  principal: StaffPrincipal,
  tenantId: string,
): Promise<void> {
  if (principal.tenantId !== tenantId) {
    throw new DomainError('forbidden_cross_tenant', 'Cross-tenant modifier mutation forbidden', 403);
  }
  await assertAuthorized(tx, {
    principal,
    permission: 'menu.price.update',
    tenantId,
  });
}

/**
 * Checks whether Migration 0030 modifier tables exist in the connected DB.
 * Used solely for compatibility with pre-0030 isolated regression test databases.
 */
export async function hasModifierCatalogueSchema(tx: any): Promise<boolean> {
  const res: any = await tx.execute(sql`
    SELECT to_regclass('modifier_groups') AS mg,
           to_regclass('modifier_options') AS mo,
           to_regclass('menu_item_modifier_groups') AS mimg
  `);
  const row = (res.rows || res)[0];
  return Boolean(row?.mg && row?.mo && row?.mimg);
}

export async function hasOrderLineModifiersSchema(tx: any): Promise<boolean> {
  const res: any = await tx.execute(sql`
    SELECT to_regclass('order_line_modifiers') AS olm
  `);
  const row = (res.rows || res)[0];
  return Boolean(row?.olm);
}

export async function hasOrderLinesModifierColumns(tx: any): Promise<boolean> {
  const res: any = await tx.execute(sql`
    SELECT COUNT(*)::int AS cnt
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'order_lines'
      AND column_name IN ('modifier_subtotal_paise', 'modifier_selection_snapshot')
  `);
  const row = (res.rows || res)[0];
  return Number(row?.cnt ?? 0) === 2;
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. CANONICAL MODIFIER-AWARE ORDER IDEMPOTENCY (Workstream D)
// ─────────────────────────────────────────────────────────────────────────────

export interface CanonicalOrderItemInput {
  itemId: string;
  quantity: number;
  notes?: string | null | undefined;
  modifiers?: OrderLineModifierSelectionInput[] | null | undefined;
}

export interface NormalizedOrderItem {
  itemId: string;
  quantity: number;
  notes: string | null;
  modifiers: Array<{
    modifierGroupId: string;
    options: Array<{
      optionId: string;
      quantity: number;
    }>;
  }>;
}

/**
 * Normalizes and validates order items & modifier selections BEFORE idempotency lookup/reservation.
 * Reconciled verbatim with SP-21 Design v1.3, Issue B (preserved in v1.3.2):
 * - Canonical payload structure with fixed property insertion order:
 *     { outletId, contextId, customerNotes, items: [{ itemId, quantity, notes, modifiers: [{ modifierGroupId, selections: [{ optionId, quantity }] }] }] }
 * - Identifiers (outletId, contextId, itemId, modifierGroupId, optionId): trimmed & lowercased.
 * - Notes (customerNotes & item notes): trimmed; undefined/null/empty/whitespace -> null.
 * - Option quantity: omitted defaults to 1; non-integer or outside [1, 20] rejected.
 * - Duplicate modifierGroupId rejected with 422 duplicate_modifier_group (BEFORE empty-group removal).
 * - Duplicate optionId rejected with 422 duplicate_modifier_option.
 * - Empty optional groups (omitted / null / [] / selections: []) normalized identically to absence.
 * - Exact binary code-unit sorting (compareBinary; never localeCompare):
 *     - selections: optionId ASC
 *     - modifiers:  modifierGroupId ASC
 *     - items:      (itemId ASC, quantity ASC, notes ?? '' ASC, JSON.stringify(modifiers) ASC)
 * - Shared identically between Standard Dine-In (order-service.ts) and Pay-First (pay-first-service.ts).
 */
export function canonicalizeOrderSubmissionPayload(input: {
  outletId: string;
  contextId: string;
  customerNotes?: string | null | undefined;
  items: CanonicalOrderItemInput[];
}): {
  normalizedItems: NormalizedOrderItem[];
  normalizedCustomerNotes: string | null;
  canonicalPayloadJson: string;
  requestHash: string;
} {
  const outletId = input.outletId.trim().toLowerCase();
  const contextId = input.contextId.trim().toLowerCase();
  const rawCustomerNotes = typeof input.customerNotes === 'string' ? input.customerNotes.trim() : '';
  const normalizedCustomerNotes = rawCustomerNotes.length > 0 ? rawCustomerNotes : null;

  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new DomainError('order_items_empty', 'Order must contain at least one line item', 400);
  }

  const preparedItems = input.items.map((rawItem, idx) => {
    const itemId = validateUuid(rawItem?.itemId, `items[${idx}].item_id`, 400);
    const quantity = rawItem?.quantity;
    if (
      typeof quantity !== 'number' ||
      !Number.isInteger(quantity) ||
      quantity < ORDER_ITEM_QTY_MIN ||
      quantity > ORDER_ITEM_QTY_MAX
    ) {
      throw new DomainError(
        'invalid_quantity',
        `Quantity for item ${itemId} must be an integer between ${ORDER_ITEM_QTY_MIN} and ${ORDER_ITEM_QTY_MAX}`,
        400,
      );
    }

    const rawNotes = typeof rawItem?.notes === 'string' ? rawItem.notes.trim() : '';
    const notes = rawNotes.length > 0 ? rawNotes : null;

    const rawGroups = rawItem?.modifiers ?? [];
    if (!Array.isArray(rawGroups)) {
      throw new DomainError(
        'invalid_modifiers_payload',
        `modifiers for item ${itemId} must be an array`,
        422,
      );
    }

    const seenGroupIds = new Set<string>();
    const seenOptionIds = new Set<string>();

    const normalizedGroups = rawGroups
      .map((grp, gIdx) => {
        if (!grp || typeof grp !== 'object') {
          throw new DomainError(
            'invalid_modifiers_payload',
            `Invalid modifier group entry at items[${idx}].modifiers[${gIdx}]`,
            422,
          );
        }
        const modifierGroupId = validateUuid(
          grp.modifierGroupId,
          'modifier_group_id',
          422,
        );
        if (seenGroupIds.has(modifierGroupId)) {
          throw new DomainError(
            'duplicate_modifier_group',
            `Duplicate modifier group ${modifierGroupId} on item ${itemId}`,
            422,
            { itemId, modifierGroupId },
          );
        }
        seenGroupIds.add(modifierGroupId);

        const rawOptions = grp.options ?? [];
        if (!Array.isArray(rawOptions)) {
          throw new DomainError(
            'invalid_modifiers_payload',
            `options for modifier group ${modifierGroupId} must be an array`,
            422,
          );
        }

        const normalizedOptions = rawOptions
          .map((opt) => {
            if (!opt || typeof opt !== 'object') {
              throw new DomainError(
                'invalid_modifiers_payload',
                `Invalid option entry in modifier group ${modifierGroupId}`,
                422,
              );
            }
            const optionId = validateUuid(opt.optionId, 'modifier_option_id', 422);
            if (seenOptionIds.has(optionId)) {
              throw new DomainError(
                'duplicate_modifier_option',
                `Duplicate modifier option ${optionId} on item ${itemId}`,
                422,
                { itemId, modifierGroupId, optionId },
              );
            }
            seenOptionIds.add(optionId);

            const optQty = opt.quantity === undefined ? 1 : opt.quantity;
            if (
              typeof optQty !== 'number' ||
              !Number.isInteger(optQty) ||
              optQty < MODIFIER_QTY_MIN ||
              optQty > MODIFIER_QTY_MAX
            ) {
              throw new DomainError(
                'invalid_modifier_quantity',
                `Option quantity for ${optionId} must be an integer between ${MODIFIER_QTY_MIN} and ${MODIFIER_QTY_MAX}`,
                422,
                { itemId, modifierGroupId, optionId, quantity: optQty },
              );
            }

            return { optionId, quantity: optQty };
          })
          .sort((a, b) => compareBinary(a.optionId, b.optionId));

        return { modifierGroupId, options: normalizedOptions };
      })
      .filter((g) => g.options.length > 0)
      .sort((a, b) => compareBinary(a.modifierGroupId, b.modifierGroupId));

    const canonicalModifiers = normalizedGroups.map((g) => ({
      modifierGroupId: g.modifierGroupId,
      selections: g.options.map((o) => ({
        optionId: o.optionId,
        quantity: o.quantity,
      })),
    }));

    return {
      normalizedItem: {
        itemId,
        quantity,
        notes,
        modifiers: normalizedGroups,
      } satisfies NormalizedOrderItem,
      canonicalItem: {
        itemId,
        quantity,
        notes,
        modifiers: canonicalModifiers,
      },
      canonicalModifiersJson: JSON.stringify(canonicalModifiers),
    };
  });

  // Exact SP-21 v1.3 Issue B item-line comparator:
  // (itemId ASC, quantity ASC, notes ?? '' ASC, JSON.stringify(modifiers) ASC)
  preparedItems.sort((a, b) => {
    const byItem = compareBinary(a.canonicalItem.itemId, b.canonicalItem.itemId);
    if (byItem !== 0) return byItem;
    if (a.canonicalItem.quantity !== b.canonicalItem.quantity) {
      return a.canonicalItem.quantity - b.canonicalItem.quantity;
    }
    const byNotes = compareBinary(a.canonicalItem.notes ?? '', b.canonicalItem.notes ?? '');
    if (byNotes !== 0) return byNotes;
    return compareBinary(a.canonicalModifiersJson, b.canonicalModifiersJson);
  });

  const normalizedItems = preparedItems.map((p) => p.normalizedItem);
  const canonicalPayloadJson = JSON.stringify({
    outletId,
    contextId,
    customerNotes: normalizedCustomerNotes,
    items: preparedItems.map((p) => p.canonicalItem),
  });
  const requestHash = crypto.createHash('sha256').update(canonicalPayloadJson, 'utf8').digest('hex');

  return {
    normalizedItems,
    normalizedCustomerNotes,
    canonicalPayloadJson,
    requestHash,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. ORDER PLACEMENT: v1.3.2 LOCKING, VALIDATION, BIGINT PRICING & SNAPSHOTS
//    (Workstreams C & E)
// ─────────────────────────────────────────────────────────────────────────────

export interface PricedOrderLineSnapshot {
  itemId: string;
  itemName: string;
  basePricePaise: number;
  quantity: number;
  modifierSubtotalPaise: number;
  lineSubtotalPaise: number;
  taxPaise: number;
  notes: string | null;
  modifierSelectionSnapshot: OrderLineModifierSnapshotEntry[];
}

export async function lockValidateAndPriceOrderItems(
  tx: any,
  input: {
    tenantId: string;
    outletId: string;
    normalizedItems: NormalizedOrderItem[];
    notFoundStatus?: 404 | 422;
    unavailableStatus?: 400 | 422;
  },
): Promise<{
  lines: PricedOrderLineSnapshot[];
  subtotalPaise: number;
  hasModifierColumns: boolean;
}> {
  const {
    tenantId,
    outletId,
    normalizedItems,
    notFoundStatus = 422,
    unavailableStatus = 422,
  } = input;

  const hasCatalog = await hasModifierCatalogueSchema(tx);
  const hasModifierColumns = await hasOrderLinesModifierColumns(tx);
  const anyRequestedModifiers = normalizedItems.some((item) => item.modifiers.length > 0);
  if (!hasCatalog && anyRequestedModifiers) {
    throw new DomainError(
      'modifiers_schema_unavailable',
      'Menu modifier schema is not available in this database environment',
      422,
    );
  }

  // Distinct itemIds sorted deterministically using binary code-unit order
  const sortedItemIds = Array.from(new Set(normalizedItems.map((i) => i.itemId))).sort(
    compareBinary,
  );
  const itemIdsSql = sql.join(
    sortedItemIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

  // ── L1: menu_items FOR SHARE (ORDER BY id ASC) ──────────────────────────
  const l1Res: any = await tx.execute(sql`
    SELECT "id", "name", "is_active", "master_price_paise"
    FROM (
      SELECT "id", "name", "is_active", "master_price_paise"
      FROM "menu_items"
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "id" IN (${itemIdsSql})
      ORDER BY "id" ASC
    ) AS locked_l1
    FOR SHARE
  `);
  const itemMap = new Map<string, any>();
  for (const row of l1Res.rows || l1Res) {
    itemMap.set(String(row.id).toLowerCase(), row);
  }

  // ── L2: menu_item_outlet_overrides FOR SHARE (ORDER BY menu_item_id ASC, outlet_id ASC) ─
  const l2Res: any = await tx.execute(sql`
    SELECT "menu_item_id", "override_price_paise", "is_available"
    FROM (
      SELECT "menu_item_id", "override_price_paise", "is_available"
      FROM "menu_item_outlet_overrides"
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "menu_item_id" IN (${itemIdsSql})
      ORDER BY "menu_item_id" ASC, "outlet_id" ASC
    ) AS locked_l2
    FOR SHARE
  `);
  const overrideMap = new Map<string, any>();
  for (const row of l2Res.rows || l2Res) {
    overrideMap.set(String(row.menu_item_id).toLowerCase(), row);
  }

  // Verify every requested item exists, is active, and is available at this outlet
  for (const reqItem of normalizedItems) {
    const item = itemMap.get(reqItem.itemId);
    if (!item) {
      throw new DomainError(
        notFoundStatus === 404 ? 'menu_item_not_found' : 'item_not_found',
        `Menu item ${reqItem.itemId} not found`,
        notFoundStatus,
      );
    }
    if (!item.is_active) {
      throw new DomainError(
        notFoundStatus === 404 ? 'item_unavailable' : 'item_not_found',
        `Item "${item.name}" is inactive or unavailable`,
        notFoundStatus === 404 ? unavailableStatus : notFoundStatus,
      );
    }
    const ovr = overrideMap.get(reqItem.itemId);
    const isAvailable = ovr ? Boolean(ovr.is_available) : true;
    if (!isAvailable) {
      throw new DomainError(
        'item_unavailable',
        `Item "${item.name}" is currently sold out at this outlet`,
        unavailableStatus,
      );
    }
  }

  // Maps populated when Migration 0030 modifier catalogue tables exist
  const assignedGroupsByItem = new Map<string, Array<{ modifierGroupId: string; displayOrder: number }>>();
  const groupMap = new Map<string, any>();
  const optionsByGroup = new Map<string, Map<string, any>>();

  if (hasCatalog) {
    // ── L3: menu_item_modifier_groups FOR SHARE (item_id ASC, group_id ASC) ─
    const l3Res: any = await tx.execute(sql`
      SELECT "menu_item_id", "modifier_group_id", "display_order"
      FROM (
        SELECT "menu_item_id", "modifier_group_id", "display_order"
        FROM "menu_item_modifier_groups"
        WHERE "tenant_id" = ${tenantId}::uuid
          AND "menu_item_id" IN (${itemIdsSql})
        ORDER BY "menu_item_id" ASC, "modifier_group_id" ASC
      ) AS locked_l3
      FOR SHARE
    `);
    const groupIdSet = new Set<string>();
    for (const row of l3Res.rows || l3Res) {
      const mId = String(row.menu_item_id).toLowerCase();
      const gId = String(row.modifier_group_id).toLowerCase();
      groupIdSet.add(gId);
      const list = assignedGroupsByItem.get(mId) ?? [];
      list.push({ modifierGroupId: gId, displayOrder: Number(row.display_order) });
      assignedGroupsByItem.set(mId, list);
    }

    if (groupIdSet.size > 0) {
      const sortedGroupIds = Array.from(groupIdSet).sort(compareBinary);
      const groupIdsSql = sql.join(
        sortedGroupIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      );

      // ── L4: modifier_groups FOR SHARE (ORDER BY id ASC) ──────────────────
      const l4Res: any = await tx.execute(sql`
        SELECT "id", "name", "selection_mode", "min_selections", "max_selections",
               "is_required", "display_order", "is_active"
        FROM (
          SELECT "id", "name", "selection_mode", "min_selections", "max_selections",
                 "is_required", "display_order", "is_active"
          FROM "modifier_groups"
          WHERE "tenant_id" = ${tenantId}::uuid
            AND "id" IN (${groupIdsSql})
          ORDER BY "id" ASC
        ) AS locked_l4
        FOR SHARE
      `);
      for (const row of l4Res.rows || l4Res) {
        groupMap.set(String(row.id).toLowerCase(), row);
      }

      // ── L5: modifier_options FOR SHARE (ORDER BY modifier_group_id ASC, id ASC) ─
      const l5Res: any = await tx.execute(sql`
        SELECT "id", "modifier_group_id", "name", "price_paise",
               "max_quantity_per_item", "display_order", "is_active"
        FROM (
          SELECT "id", "modifier_group_id", "name", "price_paise",
                 "max_quantity_per_item", "display_order", "is_active"
          FROM "modifier_options"
          WHERE "tenant_id" = ${tenantId}::uuid
            AND "modifier_group_id" IN (${groupIdsSql})
          ORDER BY "modifier_group_id" ASC, "id" ASC
        ) AS locked_l5
        FOR SHARE
      `);
      for (const row of l5Res.rows || l5Res) {
        const gId = String(row.modifier_group_id).toLowerCase();
        const oId = String(row.id).toLowerCase();
        let gOpts = optionsByGroup.get(gId);
        if (!gOpts) {
          gOpts = new Map<string, any>();
          optionsByGroup.set(gId, gOpts);
        }
        gOpts.set(oId, row);
      }
    }
  }

  let orderSubtotalBigInt = 0n;
  const lines: PricedOrderLineSnapshot[] = [];

  for (const reqItem of normalizedItems) {
    const item = itemMap.get(reqItem.itemId)!;
    const ovr = overrideMap.get(reqItem.itemId);
    const rawBasePrice = ovr && ovr.override_price_paise !== null
      ? Number(ovr.override_price_paise)
      : Number(item.master_price_paise);

    if (!Number.isInteger(rawBasePrice) || rawBasePrice < 0) {
      throw new DomainError('invalid_price', `Invalid base price for item "${item.name}"`, 422);
    }

    const baseLineBigInt = BigInt(rawBasePrice) * BigInt(reqItem.quantity);
    assertSafeInt32(baseLineBigInt, `Base line subtotal for "${item.name}"`);

    const assignedEntries = assignedGroupsByItem.get(reqItem.itemId) ?? [];
    const activeAssignedMap = new Map<string, { group: any; assignmentDisplayOrder: number }>();
    for (const entry of assignedEntries) {
      const grp = groupMap.get(entry.modifierGroupId);
      if (grp && grp.is_active) {
        activeAssignedMap.set(entry.modifierGroupId, {
          group: grp,
          assignmentDisplayOrder: entry.displayOrder,
        });
      }
    }

    // Build lookup of requested groups
    const reqGroupMap = new Map<string, NormalizedOrderItem['modifiers'][number]>();
    for (const reqGroup of reqItem.modifiers) {
      const assigned = activeAssignedMap.get(reqGroup.modifierGroupId);
      if (!assigned) {
        const maybeGroup = groupMap.get(reqGroup.modifierGroupId);
        if (maybeGroup && !maybeGroup.is_active) {
          throw new DomainError(
            'modifier_group_inactive',
            `Modifier group "${maybeGroup.name}" is inactive and cannot be selected`,
            422,
            { itemId: reqItem.itemId, modifierGroupId: reqGroup.modifierGroupId },
          );
        }
        throw new DomainError(
          'modifier_group_not_assigned',
          `Modifier group ${reqGroup.modifierGroupId} is not assigned to item "${item.name}"`,
          422,
          { itemId: reqItem.itemId, modifierGroupId: reqGroup.modifierGroupId },
        );
      }
      reqGroupMap.set(reqGroup.modifierGroupId, reqGroup);
    }

    // Enforce every active assigned group's selection bounds (distinct option IDs!)
    const snapshotEntries: OrderLineModifierSnapshotEntry[] = [];
    let modSubtotalBigInt = 0n;

    for (const [gId, { group, assignmentDisplayOrder }] of activeAssignedMap.entries()) {
      const reqGroup = reqGroupMap.get(gId);
      const selectedOptions = reqGroup?.options ?? [];
      const distinctCount = selectedOptions.length; // Binding Decision #1: DISTINCT option IDs
      const minSelections = Number(group.min_selections);
      const maxSelections = Number(group.max_selections);
      const isRequired = minSelections >= 1;

      if (isRequired && distinctCount < minSelections) {
        throw new DomainError(
          'modifier_group_selection_underflow',
          `Modifier group "${group.name}" requires at least ${minSelections} distinct option(s) for "${item.name}"`,
          422,
          { itemId: reqItem.itemId, modifierGroupId: gId, minSelections, selectedCount: distinctCount },
        );
      }
      if (!isRequired && distinctCount > 0 && distinctCount < minSelections) {
        throw new DomainError(
          'modifier_group_selection_underflow',
          `Modifier group "${group.name}" requires at least ${minSelections} distinct option(s)`,
          422,
          { itemId: reqItem.itemId, modifierGroupId: gId, minSelections, selectedCount: distinctCount },
        );
      }
      if (group.selection_mode === 'SINGLE' && distinctCount > 1) {
        throw new DomainError(
          'modifier_group_selection_overflow',
          `Modifier group "${group.name}" allows only 1 selection`,
          422,
          { itemId: reqItem.itemId, modifierGroupId: gId, maxSelections: 1, selectedCount: distinctCount },
        );
      }
      if (distinctCount > maxSelections) {
        throw new DomainError(
          'modifier_group_selection_overflow',
          `Modifier group "${group.name}" allows at most ${maxSelections} distinct option(s) for "${item.name}"`,
          422,
          { itemId: reqItem.itemId, modifierGroupId: gId, maxSelections, selectedCount: distinctCount },
        );
      }

      const groupOptions = optionsByGroup.get(gId) ?? new Map<string, any>();
      for (const selOpt of selectedOptions) {
        const opt = groupOptions.get(selOpt.optionId);
        if (!opt) {
          throw new DomainError(
            'modifier_option_not_in_group',
            `Option ${selOpt.optionId} does not belong to modifier group "${group.name}"`,
            422,
            { itemId: reqItem.itemId, modifierGroupId: gId, optionId: selOpt.optionId },
          );
        }
        if (!opt.is_active) {
          throw new DomainError(
            'modifier_option_inactive',
            `Modifier option "${opt.name}" is inactive and cannot be selected`,
            422,
            { itemId: reqItem.itemId, modifierGroupId: gId, optionId: selOpt.optionId },
          );
        }

        const maxQtyPerItem = Number(opt.max_quantity_per_item);
        if (selOpt.quantity < MODIFIER_QTY_MIN || selOpt.quantity > MODIFIER_QTY_MAX) {
          throw new DomainError(
            'invalid_modifier_quantity',
            `Quantity for option "${opt.name}" must be between ${MODIFIER_QTY_MIN} and ${MODIFIER_QTY_MAX}`,
            422,
          );
        }
        if (selOpt.quantity > maxQtyPerItem) {
          throw new DomainError(
            'modifier_option_quantity_exceeded',
            `Option "${opt.name}" allows at most ${maxQtyPerItem} unit(s) per item`,
            422,
            { itemId: reqItem.itemId, modifierGroupId: gId, optionId: selOpt.optionId, maxQtyPerItem },
          );
        }

        const pricePaise = Number(opt.price_paise);
        if (
          !Number.isInteger(pricePaise) ||
          pricePaise < MODIFIER_PRICE_MIN_PAISE ||
          pricePaise > MODIFIER_PRICE_MAX_PAISE
        ) {
          throw new DomainError(
            'invalid_modifier_price',
            `Option "${opt.name}" price is outside allowed integer paise range [0, ${MODIFIER_PRICE_MAX_PAISE}]`,
            422,
          );
        }

        // Exact BigInt intermediate math: optionPrice * optionQty * menuItemQty
        const lineModTotalBigInt =
          BigInt(pricePaise) * BigInt(selOpt.quantity) * BigInt(reqItem.quantity);
        const lineModTotalPaise = assertSafeInt32(
          lineModTotalBigInt,
          `Modifier line total for "${opt.name}"`,
        );

        modSubtotalBigInt += lineModTotalBigInt;
        assertSafeInt32(modSubtotalBigInt, `Modifier subtotal for "${item.name}"`);

        snapshotEntries.push({
          modifierGroupId: gId,
          modifierOptionId: selOpt.optionId,
          groupNameSnapshot: String(group.name),
          optionNameSnapshot: String(opt.name),
          pricePaiseSnapshot: pricePaise,
          selectedQuantity: selOpt.quantity,
          lineTotalPaiseSnapshot: lineModTotalPaise,
          groupDisplayOrder: assignmentDisplayOrder,
          optionDisplayOrder: Number(opt.display_order),
        });
      }
    }

    // Sort snapshot entries deterministically for display and retry comparison
    snapshotEntries.sort((a, b) => {
      if (a.groupDisplayOrder !== b.groupDisplayOrder) {
        return a.groupDisplayOrder - b.groupDisplayOrder;
      }
      const byGroupName = compareBinary(a.groupNameSnapshot, b.groupNameSnapshot);
      if (byGroupName !== 0) return byGroupName;
      const byGroupId = compareBinary(a.modifierGroupId, b.modifierGroupId);
      if (byGroupId !== 0) return byGroupId;
      if (a.optionDisplayOrder !== b.optionDisplayOrder) {
        return a.optionDisplayOrder - b.optionDisplayOrder;
      }
      const byOptName = compareBinary(a.optionNameSnapshot, b.optionNameSnapshot);
      if (byOptName !== 0) return byOptName;
      return compareBinary(a.modifierOptionId, b.modifierOptionId);
    });

    const modifierSubtotalPaise = assertSafeInt32(
      modSubtotalBigInt,
      `Modifier subtotal for "${item.name}"`,
    );
    const lineSubtotalBigInt = baseLineBigInt + modSubtotalBigInt;
    const lineSubtotalPaise = assertSafeInt32(
      lineSubtotalBigInt,
      `Line subtotal for "${item.name}"`,
    );

    orderSubtotalBigInt += lineSubtotalBigInt;
    assertSafeInt32(orderSubtotalBigInt, 'Order subtotal');

    lines.push({
      itemId: reqItem.itemId,
      itemName: String(item.name),
      basePricePaise: rawBasePrice,
      quantity: reqItem.quantity,
      modifierSubtotalPaise,
      lineSubtotalPaise,
      taxPaise: 0,
      notes: reqItem.notes,
      modifierSelectionSnapshot: snapshotEntries,
    });
  }

  return {
    lines,
    subtotalPaise: assertSafeInt32(orderSubtotalBigInt, 'Order subtotal'),
    hasModifierColumns,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. RELEASE-TIME LEDGER MATERIALIZATION & FAIL-CLOSED RECONCILIATION
//    (Workstream F)
// ─────────────────────────────────────────────────────────────────────────────

function parseAndValidateFrozenSnapshotEntry(
  raw: unknown,
  orderLineId: string,
  lineQuantity: number,
): OrderLineModifierSnapshotEntry {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new DomainError(
      'modifier_ledger_integrity_mismatch',
      `Malformed modifier snapshot entry on order line ${orderLineId}`,
      409,
    );
  }
  const e = raw as Record<string, unknown>;
  const modifierGroupId = String(e.modifierGroupId ?? e.modifier_group_id ?? '').toLowerCase();
  const modifierOptionId = String(e.modifierOptionId ?? e.modifier_option_id ?? '').toLowerCase();
  const groupNameSnapshot = e.groupNameSnapshot ?? e.group_name_snapshot;
  const optionNameSnapshot = e.optionNameSnapshot ?? e.option_name_snapshot;
  const pricePaiseSnapshot = e.pricePaiseSnapshot ?? e.price_paise_snapshot;
  const selectedQuantity = e.selectedQuantity ?? e.selected_quantity;
  const lineTotalPaiseSnapshot = e.lineTotalPaiseSnapshot ?? e.line_total_paise_snapshot;
  const groupDisplayOrder = e.groupDisplayOrder ?? e.group_display_order ?? 0;
  const optionDisplayOrder = e.optionDisplayOrder ?? e.option_display_order ?? 0;

  if (
    !UUID_REGEX.test(modifierGroupId) ||
    !UUID_REGEX.test(modifierOptionId) ||
    typeof groupNameSnapshot !== 'string' ||
    groupNameSnapshot.length === 0 ||
    typeof optionNameSnapshot !== 'string' ||
    optionNameSnapshot.length === 0 ||
    typeof pricePaiseSnapshot !== 'number' ||
    !Number.isInteger(pricePaiseSnapshot) ||
    pricePaiseSnapshot < MODIFIER_PRICE_MIN_PAISE ||
    pricePaiseSnapshot > MODIFIER_PRICE_MAX_PAISE ||
    typeof selectedQuantity !== 'number' ||
    !Number.isInteger(selectedQuantity) ||
    selectedQuantity < MODIFIER_QTY_MIN ||
    selectedQuantity > MODIFIER_QTY_MAX ||
    typeof lineTotalPaiseSnapshot !== 'number' ||
    !Number.isInteger(lineTotalPaiseSnapshot) ||
    lineTotalPaiseSnapshot < 0 ||
    typeof groupDisplayOrder !== 'number' ||
    !Number.isInteger(groupDisplayOrder) ||
    typeof optionDisplayOrder !== 'number' ||
    !Number.isInteger(optionDisplayOrder)
  ) {
    throw new DomainError(
      'modifier_ledger_integrity_mismatch',
      `Invalid frozen modifier snapshot field on order line ${orderLineId}`,
      409,
    );
  }

  const expectedLineTotal =
    BigInt(pricePaiseSnapshot) * BigInt(selectedQuantity) * BigInt(lineQuantity);
  if (expectedLineTotal > PG_INT32_MAX || expectedLineTotal !== BigInt(lineTotalPaiseSnapshot)) {
    throw new DomainError(
      'modifier_ledger_integrity_mismatch',
      `Snapshot line total mismatch on order line ${orderLineId} for option ${modifierOptionId}`,
      409,
    );
  }

  return {
    modifierGroupId,
    modifierOptionId,
    groupNameSnapshot,
    optionNameSnapshot,
    pricePaiseSnapshot,
    selectedQuantity,
    lineTotalPaiseSnapshot,
    groupDisplayOrder,
    optionDisplayOrder,
  };
}

function assertLedgerRowsMatchSnapshot(
  orderLineId: string,
  expected: OrderLineModifierSnapshotEntry[],
  actualRows: any[],
): void {
  if (actualRows.length !== expected.length) {
    throw new DomainError(
      'modifier_ledger_integrity_mismatch',
      `Order line ${orderLineId} modifier ledger row count mismatch: expected ${expected.length}, found ${actualRows.length}`,
      409,
    );
  }

  const expectedByOption = new Map<string, OrderLineModifierSnapshotEntry>();
  for (const exp of expected) {
    expectedByOption.set(exp.modifierOptionId, exp);
  }

  for (const row of actualRows) {
    const optId = String(row.modifier_option_id).toLowerCase();
    const exp = expectedByOption.get(optId);
    if (!exp) {
      throw new DomainError(
        'modifier_ledger_integrity_mismatch',
        `Unexpected modifier ledger row for option ${optId} on order line ${orderLineId}`,
        409,
      );
    }

    const matches =
      String(row.modifier_group_id).toLowerCase() === exp.modifierGroupId &&
      String(row.group_name_snapshot) === exp.groupNameSnapshot &&
      String(row.option_name_snapshot) === exp.optionNameSnapshot &&
      Number(row.price_paise_snapshot) === exp.pricePaiseSnapshot &&
      Number(row.selected_quantity) === exp.selectedQuantity &&
      Number(row.line_total_paise_snapshot) === exp.lineTotalPaiseSnapshot &&
      Number(row.group_display_order) === exp.groupDisplayOrder &&
      Number(row.option_display_order) === exp.optionDisplayOrder;

    if (!matches) {
      throw new DomainError(
        'modifier_ledger_integrity_mismatch',
        `Modifier ledger row mismatch for option ${optId} on order line ${orderLineId}`,
        409,
      );
    }
  }
}

/**
 * Materializes normalized append-only order_line_modifiers rows from frozen
 * placement-time JSONB snapshots (NEVER reads live catalogue prices or is_active).
 *
 * Executed inside the order release transaction under Rank 4 orders FOR UPDATE lock,
 * preserving the approved SP-21 v1.3.2 release lock sequence:
 *   Rank 5:  order_lines read (ORDER BY id ASC).
 *            PostgreSQL privilege invariant: ALL row-locking clauses (FOR UPDATE / FOR SHARE)
 *            require UPDATE privilege. Because order_lines is strictly immutable (SELECT, INSERT
 *            only for asso_app_user per Migrations 0001:181 & 0030:273), Rank 5 uses a plain
 *            SELECT ORDER BY "id" ASC — serialized exclusively by the Rank 4 orders FOR UPDATE lock.
 *   Rank 6a: modifier_groups FOR KEY SHARE (ORDER BY id ASC) — FK integrity only, NOT repricing.
 *   Rank 6b: modifier_options FOR KEY SHARE (ORDER BY id ASC) — FK integrity only, NOT repricing.
 *
 * Safe and fail-closed on retries: NO ON CONFLICT DO NOTHING shortcut!
 * If any existing ledger rows exist, verifies exact row count & field-by-field parity.
 * Also proves:
 *   SUM(line_total_paise_snapshot) === order_lines.modifier_subtotal_paise
 *   (snapshot_base_price_paise * quantity) + modifier_subtotal_paise === line_subtotal_paise
 */
export async function materializeAndVerifyOrderLineModifiers(
  tx: any,
  input: {
    tenantId: string;
    orderId: string;
  },
): Promise<{ linesProcessed: number; ledgerRowsInserted: number; ledgerRowsVerified: number }> {
  const { tenantId, orderId } = input;
  const hasLedger = await hasOrderLineModifiersSchema(tx);
  const hasCols = await hasOrderLinesModifierColumns(tx);
  if (!hasLedger || !hasCols) {
    return { linesProcessed: 0, ledgerRowsInserted: 0, ledgerRowsVerified: 0 };
  }

  // ── Rank 5: order_lines plain SELECT (ORDER BY id ASC; serialized by Rank 4 orders FOR UPDATE) ─
  // Note: FOR UPDATE / FOR SHARE require UPDATE privilege, which is intentionally revoked
  // on immutable order_lines for asso_app_user (Migrations 0001:181 & 0030:273).
  const linesRes: any = await tx.execute(sql`
    SELECT "id", "snapshot_base_price_paise", "quantity",
           "modifier_subtotal_paise", "line_subtotal_paise", "modifier_selection_snapshot"
    FROM "order_lines"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "order_id" = ${orderId}::uuid
    ORDER BY "id" ASC
  `);
  const lines = linesRes.rows || linesRes;

  // Pre-parse and validate every frozen snapshot entry & collect referenced group/option IDs
  const preparedLines: Array<{
    orderLineId: string;
    modifierSubtotalPaise: number;
    expectedEntries: OrderLineModifierSnapshotEntry[];
  }> = [];
  const referencedGroupIds = new Set<string>();
  const referencedOptionIds = new Set<string>();

  for (const line of lines) {
    const orderLineId = String(line.id).toLowerCase();
    const quantity = Number(line.quantity);
    const basePricePaise = Number(line.snapshot_base_price_paise);
    const modifierSubtotalPaise = Number(line.modifier_subtotal_paise ?? 0);
    const lineSubtotalPaise = Number(line.line_subtotal_paise);

    const rawSnapshot = Array.isArray(line.modifier_selection_snapshot)
      ? line.modifier_selection_snapshot
      : typeof line.modifier_selection_snapshot === 'string'
        ? JSON.parse(line.modifier_selection_snapshot)
        : null;

    if (!Array.isArray(rawSnapshot)) {
      throw new DomainError(
        'modifier_ledger_integrity_mismatch',
        `order_lines.modifier_selection_snapshot is not an array for line ${orderLineId}`,
        409,
      );
    }

    const expectedEntries = rawSnapshot.map((entry) =>
      parseAndValidateFrozenSnapshotEntry(entry, orderLineId, quantity),
    );

    // Reject duplicate option IDs inside frozen snapshot
    const seenOptions = new Set<string>();
    let snapshotSumBigInt = 0n;
    for (const exp of expectedEntries) {
      if (seenOptions.has(exp.modifierOptionId)) {
        throw new DomainError(
          'modifier_ledger_integrity_mismatch',
          `Duplicate option ${exp.modifierOptionId} in frozen snapshot for line ${orderLineId}`,
          409,
        );
      }
      seenOptions.add(exp.modifierOptionId);
      snapshotSumBigInt += BigInt(exp.lineTotalPaiseSnapshot);
      referencedGroupIds.add(exp.modifierGroupId);
      referencedOptionIds.add(exp.modifierOptionId);
    }

    if (snapshotSumBigInt !== BigInt(modifierSubtotalPaise)) {
      throw new DomainError(
        'modifier_ledger_integrity_mismatch',
        `Modifier subtotal mismatch on line ${orderLineId}: snapshot sum ${snapshotSumBigInt.toString()} !== order_lines.modifier_subtotal_paise ${modifierSubtotalPaise}`,
        409,
      );
    }

    const expectedLineSubtotal =
      BigInt(basePricePaise) * BigInt(quantity) + BigInt(modifierSubtotalPaise);
    if (expectedLineSubtotal !== BigInt(lineSubtotalPaise)) {
      throw new DomainError(
        'modifier_ledger_integrity_mismatch',
        `Line subtotal reconciliation failed on line ${orderLineId}: expected ${expectedLineSubtotal.toString()}, found ${lineSubtotalPaise}`,
        409,
      );
    }

    preparedLines.push({ orderLineId, modifierSubtotalPaise, expectedEntries });
  }

  // ── Rank 6a: modifier_groups FOR KEY SHARE (ORDER BY id ASC) ─────────────
  // FK integrity & deterministic locking ONLY — never reads live prices or is_active.
  if (referencedGroupIds.size > 0) {
    const sortedGroupIds = Array.from(referencedGroupIds).sort(compareBinary);
    await tx.execute(sql`
      SELECT "id"
      FROM (
        SELECT "id" FROM "modifier_groups"
        WHERE "tenant_id" = ${tenantId}::uuid
          AND "id" IN (${sql.join(sortedGroupIds.map((id) => sql`${id}::uuid`), sql`, `)})
        ORDER BY "id" ASC
      ) AS locked_rank6a_groups
      FOR KEY SHARE
    `);
  }

  // ── Rank 6b: modifier_options FOR KEY SHARE (ORDER BY id ASC) ────────────
  // FK integrity & deterministic locking ONLY — never reads live prices or is_active.
  if (referencedOptionIds.size > 0) {
    const sortedOptionIds = Array.from(referencedOptionIds).sort(compareBinary);
    await tx.execute(sql`
      SELECT "id"
      FROM (
        SELECT "id" FROM "modifier_options"
        WHERE "tenant_id" = ${tenantId}::uuid
          AND "id" IN (${sql.join(sortedOptionIds.map((id) => sql`${id}::uuid`), sql`, `)})
        ORDER BY "id" ASC
      ) AS locked_rank6b_options
      FOR KEY SHARE
    `);
  }

  let ledgerRowsInserted = 0;
  let ledgerRowsVerified = 0;

  for (const { orderLineId, modifierSubtotalPaise, expectedEntries } of preparedLines) {
    // Fetch any existing append-only ledger rows for exact retry verification
    const existingRes: any = await tx.execute(sql`
      SELECT "modifier_group_id", "modifier_option_id",
             "group_name_snapshot", "option_name_snapshot",
             "price_paise_snapshot", "selected_quantity", "line_total_paise_snapshot",
             "group_display_order", "option_display_order"
      FROM "order_line_modifiers"
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "order_line_id" = ${orderLineId}::uuid
      ORDER BY "modifier_option_id" ASC
    `);
    const existingRows = existingRes.rows || existingRes;

    if (existingRows.length > 0) {
      // Fail closed unless existing ledger matches frozen snapshot field-for-field
      assertLedgerRowsMatchSnapshot(orderLineId, expectedEntries, existingRows);
      ledgerRowsVerified += existingRows.length;
      continue;
    }

    // Materialize rows deterministically sorted by modifier_option_id ASC
    const sortedToInsert = [...expectedEntries].sort((a, b) =>
      compareBinary(a.modifierOptionId, b.modifierOptionId),
    );
    for (const entry of sortedToInsert) {
      await tx.execute(sql`
        INSERT INTO "order_line_modifiers" (
          "id", "tenant_id", "order_line_id",
          "modifier_group_id", "modifier_option_id",
          "group_name_snapshot", "option_name_snapshot",
          "price_paise_snapshot", "selected_quantity", "line_total_paise_snapshot",
          "group_display_order", "option_display_order"
        ) VALUES (
          ${crypto.randomUUID()}::uuid,
          ${tenantId}::uuid,
          ${orderLineId}::uuid,
          ${entry.modifierGroupId}::uuid,
          ${entry.modifierOptionId}::uuid,
          ${entry.groupNameSnapshot},
          ${entry.optionNameSnapshot},
          ${entry.pricePaiseSnapshot},
          ${entry.selectedQuantity},
          ${entry.lineTotalPaiseSnapshot},
          ${entry.groupDisplayOrder},
          ${entry.optionDisplayOrder}
        )
      `);
      ledgerRowsInserted += 1;
    }

    if (sortedToInsert.length > 0) {
      // Post-insert reconciliation from persisted ledger
      const sumRes: any = await tx.execute(sql`
        SELECT COALESCE(SUM("line_total_paise_snapshot"), 0)::bigint AS ledger_sum
        FROM "order_line_modifiers"
        WHERE "tenant_id" = ${tenantId}::uuid
          AND "order_line_id" = ${orderLineId}::uuid
      `);
      const ledgerSum = BigInt((sumRes.rows || sumRes)[0]?.ledger_sum ?? 0);
      if (ledgerSum !== BigInt(modifierSubtotalPaise)) {
        throw new DomainError(
          'modifier_ledger_integrity_mismatch',
          `Persisted ledger sum ${ledgerSum.toString()} !== order_lines.modifier_subtotal_paise ${modifierSubtotalPaise}`,
          409,
        );
      }
      ledgerRowsVerified += sortedToInsert.length;
    }
  }

  return {
    linesProcessed: preparedLines.length,
    ledgerRowsInserted,
    ledgerRowsVerified,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. CUSTOMER PUBLISHED MENU LOADER (Workstream B)
// ─────────────────────────────────────────────────────────────────────────────

export async function loadActiveModifierGroupsForMenuItems(
  tx: any,
  tenantId: string,
  itemIds: string[],
): Promise<Map<string, PublishedModifierGroupView[]>> {
  const result = new Map<string, PublishedModifierGroupView[]>();
  if (itemIds.length === 0) return result;

  const hasCatalog = await hasModifierCatalogueSchema(tx);
  if (!hasCatalog) return result;

  const sortedItemIds = Array.from(new Set(itemIds.map((id) => id.toLowerCase()))).sort(
    compareBinary,
  );
  const itemIdsSql = sql.join(
    sortedItemIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

  const assignRes: any = await tx.execute(sql`
    SELECT
      mimg."menu_item_id",
      mimg."display_order" AS assignment_display_order,
      mg."id" AS group_id,
      mg."name" AS group_name,
      mg."description" AS group_description,
      mg."selection_mode",
      mg."min_selections",
      mg."max_selections",
      mg."is_required",
      mg."display_order" AS group_display_order
    FROM "menu_item_modifier_groups" mimg
    JOIN "modifier_groups" mg
      ON mg."tenant_id" = mimg."tenant_id"
     AND mg."id" = mimg."modifier_group_id"
    WHERE mimg."tenant_id" = ${tenantId}::uuid
      AND mimg."menu_item_id" IN (${itemIdsSql})
      AND mg."is_active" = true
    ORDER BY mimg."menu_item_id" ASC, mimg."display_order" ASC, mg."name" ASC, mg."id" ASC
  `);
  const assignRows = assignRes.rows || assignRes;
  if (!assignRows || assignRows.length === 0) return result;

  const groupIds = Array.from(
    new Set<string>(assignRows.map((r: any) => String(r.group_id).toLowerCase())),
  ).sort(compareBinary);
  const groupIdsSql = sql.join(
    groupIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

  const optRes: any = await tx.execute(sql`
    SELECT "id", "modifier_group_id", "name", "description",
           "price_paise", "max_quantity_per_item", "display_order"
    FROM "modifier_options"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "modifier_group_id" IN (${groupIdsSql})
      AND "is_active" = true
    ORDER BY "modifier_group_id" ASC, "display_order" ASC, "name" ASC, "id" ASC
  `);
  const optRows = optRes.rows || optRes;
  const optionsByGroup = new Map<string, PublishedModifierOptionView[]>();
  for (const row of optRows) {
    const gId = String(row.modifier_group_id).toLowerCase();
    const list = optionsByGroup.get(gId) ?? [];
    list.push({
      id: String(row.id),
      name: String(row.name),
      description: row.description ?? null,
      pricePaise: Number(row.price_paise),
      maxQuantityPerItem: Number(row.max_quantity_per_item),
      displayOrder: Number(row.display_order),
    });
    optionsByGroup.set(gId, list);
  }

  for (const row of assignRows) {
    const itemId = String(row.menu_item_id).toLowerCase();
    const gId = String(row.group_id).toLowerCase();
    const list = result.get(itemId) ?? [];
    list.push({
      id: String(row.group_id),
      name: String(row.group_name),
      description: row.group_description ?? null,
      selectionMode: row.selection_mode,
      minSelections: Number(row.min_selections),
      maxSelections: Number(row.max_selections),
      isRequired: Boolean(row.is_required),
      displayOrder: Number(row.assignment_display_order),
      options: optionsByGroup.get(gId) ?? [],
    });
    result.set(itemId, list);
  }

  return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. ADMIN MODIFIER CATALOGUE CRUD & ASSIGNMENTS (Workstream A)
// ─────────────────────────────────────────────────────────────────────────────

function validateGroupRules(input: {
  selectionMode: string;
  minSelections: number;
  maxSelections: number;
}): {
  selectionMode: 'SINGLE' | 'MULTIPLE';
  minSelections: number;
  maxSelections: number;
  isRequired: boolean;
} {
  const { selectionMode, minSelections, maxSelections } = input;
  if (selectionMode !== 'SINGLE' && selectionMode !== 'MULTIPLE') {
    throw new DomainError(
      'invalid_selection_mode',
      "selection_mode must be 'SINGLE' or 'MULTIPLE'",
      400,
    );
  }
  if (!Number.isInteger(minSelections) || minSelections < 0) {
    throw new DomainError(
      'invalid_selection_bounds',
      'min_selections must be a non-negative integer',
      400,
    );
  }
  if (!Number.isInteger(maxSelections) || maxSelections < 1) {
    throw new DomainError(
      'invalid_selection_bounds',
      'max_selections must be a positive integer (>= 1)',
      400,
    );
  }
  if (minSelections > maxSelections) {
    throw new DomainError(
      'invalid_selection_bounds',
      'min_selections cannot exceed max_selections',
      400,
    );
  }
  if (selectionMode === 'SINGLE' && maxSelections !== 1) {
    throw new DomainError(
      'invalid_selection_bounds',
      "SINGLE selection groups must have max_selections = 1",
      400,
    );
  }
  return {
    selectionMode,
    minSelections,
    maxSelections,
    isRequired: minSelections >= 1,
  };
}

function validateOptionBounds(input: { pricePaise: number; maxQuantityPerItem: number }): void {
  if (
    typeof input.pricePaise !== 'number' ||
    !Number.isInteger(input.pricePaise) ||
    input.pricePaise < MODIFIER_PRICE_MIN_PAISE ||
    input.pricePaise > MODIFIER_PRICE_MAX_PAISE
  ) {
    throw new DomainError(
      'invalid_modifier_price',
      `price_paise must be an integer between ${MODIFIER_PRICE_MIN_PAISE} and ${MODIFIER_PRICE_MAX_PAISE}`,
      400,
    );
  }
  if (
    typeof input.maxQuantityPerItem !== 'number' ||
    !Number.isInteger(input.maxQuantityPerItem) ||
    input.maxQuantityPerItem < MODIFIER_QTY_MIN ||
    input.maxQuantityPerItem > MODIFIER_QTY_MAX
  ) {
    throw new DomainError(
      'invalid_modifier_quantity_limit',
      `max_quantity_per_item must be an integer between ${MODIFIER_QTY_MIN} and ${MODIFIER_QTY_MAX}`,
      400,
    );
  }
}

function mapOptionRow(r: any): ModifierOptionAdminView {
  return {
    id: String(r.id),
    tenantId: String(r.tenant_id),
    modifierGroupId: String(r.modifier_group_id),
    name: String(r.name),
    description: r.description ?? null,
    pricePaise: Number(r.price_paise),
    maxQuantityPerItem: Number(r.max_quantity_per_item),
    displayOrder: Number(r.display_order),
    isActive: Boolean(r.is_active),
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

function mapGroupRow(r: any, options?: ModifierOptionAdminView[]): ModifierGroupAdminView {
  return {
    id: String(r.id),
    tenantId: String(r.tenant_id),
    name: String(r.name),
    description: r.description ?? null,
    selectionMode: r.selection_mode,
    minSelections: Number(r.min_selections),
    maxSelections: Number(r.max_selections),
    isRequired: Boolean(r.is_required),
    displayOrder: Number(r.display_order),
    isActive: Boolean(r.is_active),
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
    ...(options !== undefined ? { options } : {}),
  };
}

export async function listModifierGroupsAdminOperation(
  tx: any,
  params: {
    tenantId: string;
    includeInactive?: boolean | undefined;
    includeOptions?: boolean | undefined;
  },
): Promise<ModifierGroupAdminView[]> {
  const tenantId = validateUuid(params.tenantId, 'tenant_id');
  const includeInactive = params.includeInactive ?? true;
  const includeOptions = params.includeOptions ?? true;

  const groupsRes: any = await tx.execute(sql`
    SELECT * FROM "modifier_groups"
    WHERE "tenant_id" = ${tenantId}::uuid
      ${includeInactive ? sql`` : sql`AND "is_active" = true`}
    ORDER BY "display_order" ASC, "name" ASC, "id" ASC
  `);
  const groupRows = groupsRes.rows || groupsRes;

  if (!includeOptions || groupRows.length === 0) {
    return groupRows.map((r: any) => mapGroupRow(r));
  }

  const groupIds = groupRows.map((r: any) => String(r.id).toLowerCase()).sort(compareBinary);
  const optRes: any = await tx.execute(sql`
    SELECT * FROM "modifier_options"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "modifier_group_id" IN (${sql.join(groupIds.map((id: string) => sql`${id}::uuid`), sql`, `)})
      ${includeInactive ? sql`` : sql`AND "is_active" = true`}
    ORDER BY "display_order" ASC, "name" ASC, "id" ASC
  `);
  const optsByGroup = new Map<string, ModifierOptionAdminView[]>();
  for (const row of optRes.rows || optRes) {
    const gId = String(row.modifier_group_id).toLowerCase();
    const list = optsByGroup.get(gId) ?? [];
    list.push(mapOptionRow(row));
    optsByGroup.set(gId, list);
  }

  return groupRows.map((r: any) =>
    mapGroupRow(r, optsByGroup.get(String(r.id).toLowerCase()) ?? []),
  );
}

export async function getModifierGroupAdminOperation(
  tx: any,
  params: { tenantId: string; groupId: string },
): Promise<ModifierGroupAdminView> {
  const tenantId = validateUuid(params.tenantId, 'tenant_id');
  const groupId = validateUuid(params.groupId, 'modifier_group_id');

  const gRes: any = await tx.execute(sql`
    SELECT * FROM "modifier_groups"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "id" = ${groupId}::uuid
    LIMIT 1
  `);
  const group = (gRes.rows || gRes)[0];
  if (!group) {
    throw new DomainError('modifier_group_not_found', 'Modifier group not found in this tenant', 404);
  }

  const oRes: any = await tx.execute(sql`
    SELECT * FROM "modifier_options"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "modifier_group_id" = ${groupId}::uuid
    ORDER BY "display_order" ASC, "name" ASC, "id" ASC
  `);
  const options = (oRes.rows || oRes).map(mapOptionRow);
  return mapGroupRow(group, options);
}

export async function createModifierGroupOperation(
  tx: any,
  params: {
    tenantId: string;
    name: string;
    description?: string | null | undefined;
    selectionMode: string;
    minSelections?: number | undefined;
    maxSelections?: number | undefined;
    displayOrder?: number | undefined;
    isActive?: boolean | undefined;
    actorPrincipal: StaffPrincipal;
  },
): Promise<ModifierGroupAdminView> {
  const tenantId = validateUuid(params.tenantId, 'tenant_id');
  await assertModifierAdminPermission(tx, params.actorPrincipal, tenantId);

  const name = typeof params.name === 'string' ? params.name.trim() : '';
  if (!name) {
    throw new DomainError('invalid_name', 'Modifier group name is required', 400);
  }
  const description =
    typeof params.description === 'string' && params.description.trim().length > 0
      ? params.description.trim()
      : null;

  const rules = validateGroupRules({
    selectionMode: params.selectionMode,
    minSelections: params.minSelections ?? 0,
    maxSelections: params.maxSelections ?? 1,
  });
  const displayOrder = params.displayOrder ?? 0;
  if (!Number.isInteger(displayOrder)) {
    throw new DomainError('invalid_display_order', 'display_order must be an integer', 400);
  }
  const isActive = params.isActive ?? true;

  const res: any = await tx.execute(sql`
    INSERT INTO "modifier_groups" (
      "tenant_id", "name", "description", "selection_mode",
      "min_selections", "max_selections", "is_required",
      "display_order", "is_active"
    ) VALUES (
      ${tenantId}::uuid, ${name}, ${description}, ${rules.selectionMode},
      ${rules.minSelections}, ${rules.maxSelections}, ${rules.isRequired},
      ${displayOrder}, ${isActive}
    )
    RETURNING *
  `);
  const row = (res.rows || res)[0];

  await tx.execute(sql`
    INSERT INTO "role_audit_logs" (
      "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
    ) VALUES (
      ${tenantId}::uuid, NULL, 'modifier_group_created',
      ${getActorUserId(params.actorPrincipal)}::uuid, ${row.id}::uuid,
      ${JSON.stringify({ name, ...rules, displayOrder, isActive })}
    )
  `);

  return mapGroupRow(row, []);
}

/**
 * Updates or soft-deactivates a modifier group (L4 FOR UPDATE only — never locks L1).
 */
export async function updateModifierGroupOperation(
  tx: any,
  params: {
    tenantId: string;
    groupId: string;
    name?: string | undefined;
    description?: string | null | undefined;
    selectionMode?: string | undefined;
    minSelections?: number | undefined;
    maxSelections?: number | undefined;
    displayOrder?: number | undefined;
    isActive?: boolean | undefined;
    actorPrincipal: StaffPrincipal;
  },
): Promise<ModifierGroupAdminView> {
  const tenantId = validateUuid(params.tenantId, 'tenant_id');
  const groupId = validateUuid(params.groupId, 'modifier_group_id');
  await assertModifierAdminPermission(tx, params.actorPrincipal, tenantId);

  // L4 FOR UPDATE
  const existingRes: any = await tx.execute(sql`
    SELECT * FROM "modifier_groups"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "id" = ${groupId}::uuid
    FOR UPDATE
  `);
  const existing = (existingRes.rows || existingRes)[0];
  if (!existing) {
    throw new DomainError('modifier_group_not_found', 'Modifier group not found in this tenant', 404);
  }

  const name = params.name !== undefined ? params.name.trim() : String(existing.name);
  if (!name) {
    throw new DomainError('invalid_name', 'Modifier group name cannot be empty', 400);
  }
  const description =
    params.description === undefined
      ? (existing.description ?? null)
      : params.description === null || params.description.trim() === ''
        ? null
        : params.description.trim();

  const rules = validateGroupRules({
    selectionMode: params.selectionMode ?? String(existing.selection_mode),
    minSelections:
      params.minSelections !== undefined ? params.minSelections : Number(existing.min_selections),
    maxSelections:
      params.maxSelections !== undefined ? params.maxSelections : Number(existing.max_selections),
  });

  const displayOrder =
    params.displayOrder !== undefined ? params.displayOrder : Number(existing.display_order);
  if (!Number.isInteger(displayOrder)) {
    throw new DomainError('invalid_display_order', 'display_order must be an integer', 400);
  }
  const isActive =
    params.isActive !== undefined ? Boolean(params.isActive) : Boolean(existing.is_active);

  const updRes: any = await tx.execute(sql`
    UPDATE "modifier_groups"
    SET "name" = ${name},
        "description" = ${description},
        "selection_mode" = ${rules.selectionMode},
        "min_selections" = ${rules.minSelections},
        "max_selections" = ${rules.maxSelections},
        "is_required" = ${rules.isRequired},
        "display_order" = ${displayOrder},
        "is_active" = ${isActive},
        "updated_at" = NOW()
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "id" = ${groupId}::uuid
    RETURNING *
  `);
  const updated = (updRes.rows || updRes)[0];

  await tx.execute(sql`
    INSERT INTO "role_audit_logs" (
      "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
    ) VALUES (
      ${tenantId}::uuid, NULL,
      ${isActive ? 'modifier_group_updated' : 'modifier_group_deactivated'},
      ${getActorUserId(params.actorPrincipal)}::uuid, ${groupId}::uuid,
      ${JSON.stringify({
        previous: {
          name: existing.name,
          selectionMode: existing.selection_mode,
          minSelections: Number(existing.min_selections),
          maxSelections: Number(existing.max_selections),
          isActive: Boolean(existing.is_active),
        },
        current: { name, ...rules, displayOrder, isActive },
      })}
    )
  `);

  return mapGroupRow(updated);
}

export async function listModifierOptionsAdminOperation(
  tx: any,
  params: { tenantId: string; groupId: string; includeInactive?: boolean | undefined },
): Promise<ModifierOptionAdminView[]> {
  const tenantId = validateUuid(params.tenantId, 'tenant_id');
  const groupId = validateUuid(params.groupId, 'modifier_group_id');
  const includeInactive = params.includeInactive ?? true;

  const gRes: any = await tx.execute(sql`
    SELECT "id" FROM "modifier_groups"
    WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${groupId}::uuid
    LIMIT 1
  `);
  if (!(gRes.rows || gRes).length) {
    throw new DomainError('modifier_group_not_found', 'Modifier group not found in this tenant', 404);
  }

  const res: any = await tx.execute(sql`
    SELECT * FROM "modifier_options"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "modifier_group_id" = ${groupId}::uuid
      ${includeInactive ? sql`` : sql`AND "is_active" = true`}
    ORDER BY "display_order" ASC, "name" ASC, "id" ASC
  `);
  return (res.rows || res).map(mapOptionRow);
}

/**
 * Creates a modifier option inside a group (locks L4 FOR KEY SHARE first).
 */
export async function createModifierOptionOperation(
  tx: any,
  params: {
    tenantId: string;
    groupId: string;
    name: string;
    description?: string | null | undefined;
    pricePaise: number;
    maxQuantityPerItem?: number | undefined;
    displayOrder?: number | undefined;
    isActive?: boolean | undefined;
    actorPrincipal: StaffPrincipal;
  },
): Promise<ModifierOptionAdminView> {
  const tenantId = validateUuid(params.tenantId, 'tenant_id');
  const groupId = validateUuid(params.groupId, 'modifier_group_id');
  await assertModifierAdminPermission(tx, params.actorPrincipal, tenantId);

  const name = typeof params.name === 'string' ? params.name.trim() : '';
  if (!name) {
    throw new DomainError('invalid_name', 'Modifier option name is required', 400);
  }
  const description =
    typeof params.description === 'string' && params.description.trim().length > 0
      ? params.description.trim()
      : null;

  const maxQuantityPerItem = params.maxQuantityPerItem ?? 1;
  validateOptionBounds({ pricePaise: params.pricePaise, maxQuantityPerItem });

  const displayOrder = params.displayOrder ?? 0;
  if (!Number.isInteger(displayOrder)) {
    throw new DomainError('invalid_display_order', 'display_order must be an integer', 400);
  }
  const isActive = params.isActive ?? true;

  // L4 FOR KEY SHARE
  const gRes: any = await tx.execute(sql`
    SELECT "id" FROM "modifier_groups"
    WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${groupId}::uuid
    FOR KEY SHARE
  `);
  if (!(gRes.rows || gRes).length) {
    throw new DomainError('modifier_group_not_found', 'Modifier group not found in this tenant', 404);
  }

  const res: any = await tx.execute(sql`
    INSERT INTO "modifier_options" (
      "tenant_id", "modifier_group_id", "name", "description",
      "price_paise", "max_quantity_per_item", "display_order", "is_active"
    ) VALUES (
      ${tenantId}::uuid, ${groupId}::uuid, ${name}, ${description},
      ${params.pricePaise}, ${maxQuantityPerItem}, ${displayOrder}, ${isActive}
    )
    RETURNING *
  `);
  const row = (res.rows || res)[0];

  await tx.execute(sql`
    INSERT INTO "role_audit_logs" (
      "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
    ) VALUES (
      ${tenantId}::uuid, NULL, 'modifier_option_created',
      ${getActorUserId(params.actorPrincipal)}::uuid, ${row.id}::uuid,
      ${JSON.stringify({ groupId, name, pricePaise: params.pricePaise, maxQuantityPerItem, displayOrder, isActive })}
    )
  `);

  return mapOptionRow(row);
}

/**
 * Updates or soft-deactivates a modifier option (L4 FOR KEY SHARE -> L5 FOR UPDATE).
 */
export async function updateModifierOptionOperation(
  tx: any,
  params: {
    tenantId: string;
    groupId: string;
    optionId: string;
    name?: string | undefined;
    description?: string | null | undefined;
    pricePaise?: number | undefined;
    maxQuantityPerItem?: number | undefined;
    displayOrder?: number | undefined;
    isActive?: boolean | undefined;
    actorPrincipal: StaffPrincipal;
  },
): Promise<ModifierOptionAdminView> {
  const tenantId = validateUuid(params.tenantId, 'tenant_id');
  const groupId = validateUuid(params.groupId, 'modifier_group_id');
  const optionId = validateUuid(params.optionId, 'modifier_option_id');
  await assertModifierAdminPermission(tx, params.actorPrincipal, tenantId);

  // L4 FOR KEY SHARE -> L5 FOR UPDATE
  const gRes: any = await tx.execute(sql`
    SELECT "id" FROM "modifier_groups"
    WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${groupId}::uuid
    FOR KEY SHARE
  `);
  if (!(gRes.rows || gRes).length) {
    throw new DomainError('modifier_group_not_found', 'Modifier group not found in this tenant', 404);
  }

  const existingRes: any = await tx.execute(sql`
    SELECT * FROM "modifier_options"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "modifier_group_id" = ${groupId}::uuid
      AND "id" = ${optionId}::uuid
    FOR UPDATE
  `);
  const existing = (existingRes.rows || existingRes)[0];
  if (!existing) {
    throw new DomainError('modifier_option_not_found', 'Modifier option not found in this group', 404);
  }

  const name = params.name !== undefined ? params.name.trim() : String(existing.name);
  if (!name) {
    throw new DomainError('invalid_name', 'Modifier option name cannot be empty', 400);
  }
  const description =
    params.description === undefined
      ? (existing.description ?? null)
      : params.description === null || params.description.trim() === ''
        ? null
        : params.description.trim();

  const pricePaise =
    params.pricePaise !== undefined ? params.pricePaise : Number(existing.price_paise);
  const maxQuantityPerItem =
    params.maxQuantityPerItem !== undefined
      ? params.maxQuantityPerItem
      : Number(existing.max_quantity_per_item);
  validateOptionBounds({ pricePaise, maxQuantityPerItem });

  const displayOrder =
    params.displayOrder !== undefined ? params.displayOrder : Number(existing.display_order);
  if (!Number.isInteger(displayOrder)) {
    throw new DomainError('invalid_display_order', 'display_order must be an integer', 400);
  }
  const isActive =
    params.isActive !== undefined ? Boolean(params.isActive) : Boolean(existing.is_active);

  const updRes: any = await tx.execute(sql`
    UPDATE "modifier_options"
    SET "name" = ${name},
        "description" = ${description},
        "price_paise" = ${pricePaise},
        "max_quantity_per_item" = ${maxQuantityPerItem},
        "display_order" = ${displayOrder},
        "is_active" = ${isActive},
        "updated_at" = NOW()
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "modifier_group_id" = ${groupId}::uuid
      AND "id" = ${optionId}::uuid
    RETURNING *
  `);
  const updated = (updRes.rows || updRes)[0];

  await tx.execute(sql`
    INSERT INTO "role_audit_logs" (
      "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
    ) VALUES (
      ${tenantId}::uuid, NULL,
      ${isActive ? 'modifier_option_updated' : 'modifier_option_deactivated'},
      ${getActorUserId(params.actorPrincipal)}::uuid, ${optionId}::uuid,
      ${JSON.stringify({
        groupId,
        previous: {
          name: existing.name,
          pricePaise: Number(existing.price_paise),
          maxQuantityPerItem: Number(existing.max_quantity_per_item),
          isActive: Boolean(existing.is_active),
        },
        current: { name, pricePaise, maxQuantityPerItem, displayOrder, isActive },
      })}
    )
  `);

  return mapOptionRow(updated);
}

// ── Menu-Item <-> Modifier-Group Assignments (MANDATORY L1 FOR UPDATE FIRST!) ─

export async function listMenuItemModifierGroupsOperation(
  tx: any,
  params: { tenantId: string; menuItemId: string },
): Promise<MenuItemModifierGroupAssignmentView[]> {
  const tenantId = validateUuid(params.tenantId, 'tenant_id');
  const menuItemId = validateUuid(params.menuItemId, 'menu_item_id');

  const itemRes: any = await tx.execute(sql`
    SELECT "id" FROM "menu_items"
    WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${menuItemId}::uuid
    LIMIT 1
  `);
  if (!(itemRes.rows || itemRes).length) {
    throw new DomainError('menu_item_not_found', 'Menu item not found in this tenant', 404);
  }

  const res: any = await tx.execute(sql`
    SELECT
      mimg."menu_item_id",
      mimg."modifier_group_id",
      mimg."display_order",
      mimg."created_at",
      mg."name" AS group_name,
      mg."selection_mode",
      mg."min_selections",
      mg."max_selections",
      mg."is_required",
      mg."is_active"
    FROM "menu_item_modifier_groups" mimg
    JOIN "modifier_groups" mg
      ON mg."tenant_id" = mimg."tenant_id"
     AND mg."id" = mimg."modifier_group_id"
    WHERE mimg."tenant_id" = ${tenantId}::uuid
      AND mimg."menu_item_id" = ${menuItemId}::uuid
    ORDER BY mimg."display_order" ASC, mg."name" ASC, mg."id" ASC
  `);
  return (res.rows || res).map((r: any) => ({
    menuItemId: String(r.menu_item_id),
    modifierGroupId: String(r.modifier_group_id),
    displayOrder: Number(r.display_order),
    groupName: String(r.group_name),
    selectionMode: r.selection_mode,
    minSelections: Number(r.min_selections),
    maxSelections: Number(r.max_selections),
    isRequired: Boolean(r.is_required),
    isActive: Boolean(r.is_active),
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

function isFkViolationError(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null | undefined;
  return e?.code === '23503' || e?.cause?.code === '23503';
}

/**
 * Replaces the complete ordered list of modifier groups assigned to a menu item.
 * Binding SP-21 Design v1.3.2 Lock Protocol:
 *   1. Deduplicate affected parent menu_item IDs and sort ascending.
 *   2. Lock tenant-scoped L1 menu_items rows FOR UPDATE in ascending UUID order.
 *   3. Lock existing affected L3 menu_item_modifier_groups rows FOR UPDATE in
 *      deterministic (menu_item_id ASC, modifier_group_id ASC) order.
 *   4. Perform L3 DELETE and UPDATE operations in deterministic (menu_item_id ASC, modifier_group_id ASC) order.
 *   5. Perform L3 INSERT operations in deterministic (menu_item_id ASC, modifier_group_id ASC) order.
 *   6. PostgreSQL composite FK validation (fk_menu_item_modifiers_group) implicitly acquires
 *      L4 modifier_groups FOR KEY SHARE during INSERT. No manual L4 lock is taken prior to L3.
 */
export async function replaceMenuItemModifierGroupsOperation(
  tx: any,
  params: {
    tenantId: string;
    menuItemId: string;
    assignments: Array<{ modifierGroupId: string; displayOrder: number }>;
    actorPrincipal: StaffPrincipal;
  },
): Promise<MenuItemModifierGroupAssignmentView[]> {
  const tenantId = validateUuid(params.tenantId, 'tenant_id');
  const menuItemId = validateUuid(params.menuItemId, 'menu_item_id');
  await assertModifierAdminPermission(tx, params.actorPrincipal, tenantId);

  if (!Array.isArray(params.assignments)) {
    throw new DomainError('invalid_assignments', 'assignments must be an array', 400);
  }

  const seen = new Set<string>();
  const normalized = params.assignments
    .map((a, idx) => {
      const modifierGroupId = validateUuid(a.modifierGroupId, 'modifier_group_id');
      if (seen.has(modifierGroupId)) {
        throw new DomainError(
          'duplicate_modifier_group',
          `Duplicate modifier group ${modifierGroupId} in item assignments`,
          422,
        );
      }
      seen.add(modifierGroupId);
      const displayOrder = a.displayOrder ?? idx;
      if (!Number.isInteger(displayOrder)) {
        throw new DomainError('invalid_display_order', 'display_order must be an integer', 400);
      }
      return { modifierGroupId, displayOrder };
    })
    .sort((a, b) => compareBinary(a.modifierGroupId, b.modifierGroupId));

  // 1 & 2. Deduplicate affected parent item IDs (ascending) and lock L1 menu_items FOR UPDATE
  const parentItemIds = Array.from(new Set([menuItemId])).sort(compareBinary);
  const itemRes: any = await tx.execute(sql`
    SELECT "id", "name"
    FROM (
      SELECT "id", "name" FROM "menu_items"
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "id" IN (${sql.join(parentItemIds.map((id) => sql`${id}::uuid`), sql`, `)})
      ORDER BY "id" ASC
    ) AS locked_l1
    FOR UPDATE
  `);
  const item = (itemRes.rows || itemRes)[0];
  if (!item) {
    throw new DomainError('menu_item_not_found', 'Menu item not found in this tenant', 404);
  }

  // 3. Lock existing L3 menu_item_modifier_groups rows FOR UPDATE in (menu_item_id ASC, modifier_group_id ASC) order
  const existingRes: any = await tx.execute(sql`
    SELECT "menu_item_id", "modifier_group_id", "display_order"
    FROM (
      SELECT "menu_item_id", "modifier_group_id", "display_order"
      FROM "menu_item_modifier_groups"
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "menu_item_id" IN (${sql.join(parentItemIds.map((id) => sql`${id}::uuid`), sql`, `)})
      ORDER BY "menu_item_id" ASC, "modifier_group_id" ASC
    ) AS locked_l3
    FOR UPDATE
  `);
  const existingByGroup = new Map<string, number>();
  for (const row of existingRes.rows || existingRes) {
    existingByGroup.set(String(row.modifier_group_id).toLowerCase(), Number(row.display_order));
  }

  const targetByGroup = new Map<string, number>();
  for (const a of normalized) {
    targetByGroup.set(a.modifierGroupId, a.displayOrder);
  }

  const toDelete = Array.from(existingByGroup.keys())
    .filter((gId) => !targetByGroup.has(gId))
    .sort(compareBinary);
  const toUpdate = normalized.filter((a) => {
    const prevOrder = existingByGroup.get(a.modifierGroupId);
    return prevOrder !== undefined && prevOrder !== a.displayOrder;
  });
  const toInsert = normalized.filter((a) => !existingByGroup.has(a.modifierGroupId));

  // 4a. DELETE removed bridge rows in deterministic (menu_item_id ASC, modifier_group_id ASC) order
  for (const gId of toDelete) {
    await tx.execute(sql`
      DELETE FROM "menu_item_modifier_groups"
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "menu_item_id" = ${menuItemId}::uuid
        AND "modifier_group_id" = ${gId}::uuid
    `);
  }

  // 4b. UPDATE existing bridge rows in deterministic (menu_item_id ASC, modifier_group_id ASC) order
  for (const a of toUpdate) {
    await tx.execute(sql`
      UPDATE "menu_item_modifier_groups"
      SET "display_order" = ${a.displayOrder}
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "menu_item_id" = ${menuItemId}::uuid
        AND "modifier_group_id" = ${a.modifierGroupId}::uuid
    `);
  }

  // 5 & 6. INSERT new bridge rows in deterministic (menu_item_id ASC, modifier_group_id ASC) order;
  //        PostgreSQL composite FK validation implicitly acquires L4 modifier_groups FOR KEY SHARE.
  for (const a of toInsert) {
    try {
      await tx.execute(sql`
        INSERT INTO "menu_item_modifier_groups" (
          "tenant_id", "menu_item_id", "modifier_group_id", "display_order"
        ) VALUES (
          ${tenantId}::uuid, ${menuItemId}::uuid, ${a.modifierGroupId}::uuid, ${a.displayOrder}
        )
      `);
    } catch (err) {
      if (isFkViolationError(err)) {
        throw new DomainError(
          'modifier_group_not_found',
          `Modifier group ${a.modifierGroupId} not found in this tenant`,
          404,
        );
      }
      throw err;
    }
  }

  await tx.execute(sql`
    INSERT INTO "role_audit_logs" (
      "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
    ) VALUES (
      ${tenantId}::uuid, NULL, 'menu_item_modifier_groups_replaced',
      ${getActorUserId(params.actorPrincipal)}::uuid, ${menuItemId}::uuid,
      ${JSON.stringify({ itemName: item.name, assignments: normalized })}
    )
  `);

  return listMenuItemModifierGroupsOperation(tx, { tenantId, menuItemId });
}

/**
 * Attaches a modifier group (or updates its display_order if already attached) to a menu item.
 * Binding SP-21 Design v1.3.2 Lock Protocol:
 *   1. Lock L1 menu_items FOR UPDATE (id ASC).
 *   2. Lock existing L3 menu_item_modifier_groups row (if any) FOR UPDATE (menu_item_id ASC, modifier_group_id ASC).
 *   3. UPDATE existing L3 row OR INSERT new L3 row (composite FK implicitly acquires L4 FOR KEY SHARE).
 *   No manual L4 lock is acquired prior to L3 mutation.
 */
export async function assignModifierGroupToItemOperation(
  tx: any,
  params: {
    tenantId: string;
    menuItemId: string;
    modifierGroupId: string;
    displayOrder?: number | undefined;
    actorPrincipal: StaffPrincipal;
  },
): Promise<MenuItemModifierGroupAssignmentView[]> {
  const tenantId = validateUuid(params.tenantId, 'tenant_id');
  const menuItemId = validateUuid(params.menuItemId, 'menu_item_id');
  const modifierGroupId = validateUuid(params.modifierGroupId, 'modifier_group_id');
  await assertModifierAdminPermission(tx, params.actorPrincipal, tenantId);

  const displayOrder = params.displayOrder ?? 0;
  if (!Number.isInteger(displayOrder)) {
    throw new DomainError('invalid_display_order', 'display_order must be an integer', 400);
  }

  // 1. L1 menu_items FOR UPDATE FIRST (ascending UUID order)
  const parentItemIds = Array.from(new Set([menuItemId])).sort(compareBinary);
  const itemRes: any = await tx.execute(sql`
    SELECT "id"
    FROM (
      SELECT "id" FROM "menu_items"
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "id" IN (${sql.join(parentItemIds.map((id) => sql`${id}::uuid`), sql`, `)})
      ORDER BY "id" ASC
    ) AS locked_l1
    FOR UPDATE
  `);
  if (!(itemRes.rows || itemRes).length) {
    throw new DomainError('menu_item_not_found', 'Menu item not found in this tenant', 404);
  }

  // 2. Lock existing L3 row (if present) FOR UPDATE in (menu_item_id ASC, modifier_group_id ASC) order
  const existingRes: any = await tx.execute(sql`
    SELECT "menu_item_id", "modifier_group_id", "display_order"
    FROM (
      SELECT "menu_item_id", "modifier_group_id", "display_order"
      FROM "menu_item_modifier_groups"
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "menu_item_id" = ${menuItemId}::uuid
        AND "modifier_group_id" = ${modifierGroupId}::uuid
      ORDER BY "menu_item_id" ASC, "modifier_group_id" ASC
    ) AS locked_l3
    FOR UPDATE
  `);
  const existing = (existingRes.rows || existingRes)[0];

  // 3. UPDATE existing L3 row OR INSERT new L3 row (PostgreSQL composite FK acquires L4 FOR KEY SHARE)
  if (existing) {
    await tx.execute(sql`
      UPDATE "menu_item_modifier_groups"
      SET "display_order" = ${displayOrder}
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "menu_item_id" = ${menuItemId}::uuid
        AND "modifier_group_id" = ${modifierGroupId}::uuid
    `);
  } else {
    try {
      await tx.execute(sql`
        INSERT INTO "menu_item_modifier_groups" (
          "tenant_id", "menu_item_id", "modifier_group_id", "display_order"
        ) VALUES (
          ${tenantId}::uuid, ${menuItemId}::uuid, ${modifierGroupId}::uuid, ${displayOrder}
        )
      `);
    } catch (err) {
      if (isFkViolationError(err)) {
        throw new DomainError(
          'modifier_group_not_found',
          `Modifier group ${modifierGroupId} not found in this tenant`,
          404,
        );
      }
      throw err;
    }
  }

  await tx.execute(sql`
    INSERT INTO "role_audit_logs" (
      "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
    ) VALUES (
      ${tenantId}::uuid, NULL, 'menu_item_modifier_group_assigned',
      ${getActorUserId(params.actorPrincipal)}::uuid, ${menuItemId}::uuid,
      ${JSON.stringify({ modifierGroupId, displayOrder })}
    )
  `);

  return listMenuItemModifierGroupsOperation(tx, { tenantId, menuItemId });
}

/**
 * Detaches a modifier group from a menu item (does not affect pending or historical orders).
 * Binding SP-21 Design v1.3.2 Lock Protocol:
 *   1. Lock L1 menu_items FOR UPDATE (id ASC).
 *   2. Lock existing L3 menu_item_modifier_groups row FOR UPDATE (menu_item_id ASC, modifier_group_id ASC).
 *   3. DELETE locked L3 row. No L4 lock acquired.
 */
export async function detachModifierGroupFromItemOperation(
  tx: any,
  params: {
    tenantId: string;
    menuItemId: string;
    modifierGroupId: string;
    actorPrincipal: StaffPrincipal;
  },
): Promise<{ menuItemId: string; modifierGroupId: string; detached: boolean }> {
  const tenantId = validateUuid(params.tenantId, 'tenant_id');
  const menuItemId = validateUuid(params.menuItemId, 'menu_item_id');
  const modifierGroupId = validateUuid(params.modifierGroupId, 'modifier_group_id');
  await assertModifierAdminPermission(tx, params.actorPrincipal, tenantId);

  // 1. L1 menu_items FOR UPDATE FIRST (ascending UUID order)
  const parentItemIds = Array.from(new Set([menuItemId])).sort(compareBinary);
  const itemRes: any = await tx.execute(sql`
    SELECT "id"
    FROM (
      SELECT "id" FROM "menu_items"
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "id" IN (${sql.join(parentItemIds.map((id) => sql`${id}::uuid`), sql`, `)})
      ORDER BY "id" ASC
    ) AS locked_l1
    FOR UPDATE
  `);
  if (!(itemRes.rows || itemRes).length) {
    throw new DomainError('menu_item_not_found', 'Menu item not found in this tenant', 404);
  }

  // 2. Lock existing L3 row FOR UPDATE in (menu_item_id ASC, modifier_group_id ASC) order
  const existingRes: any = await tx.execute(sql`
    SELECT "menu_item_id", "modifier_group_id"
    FROM (
      SELECT "menu_item_id", "modifier_group_id"
      FROM "menu_item_modifier_groups"
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "menu_item_id" = ${menuItemId}::uuid
        AND "modifier_group_id" = ${modifierGroupId}::uuid
      ORDER BY "menu_item_id" ASC, "modifier_group_id" ASC
    ) AS locked_l3
    FOR UPDATE
  `);
  const exists = Boolean((existingRes.rows || existingRes).length > 0);

  // 3. DELETE locked L3 row
  let detached = false;
  if (exists) {
    const delRes: any = await tx.execute(sql`
      DELETE FROM "menu_item_modifier_groups"
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "menu_item_id" = ${menuItemId}::uuid
        AND "modifier_group_id" = ${modifierGroupId}::uuid
      RETURNING "modifier_group_id"
    `);
    detached = Boolean((delRes.rows || delRes).length > 0);
  }

  if (detached) {
    await tx.execute(sql`
      INSERT INTO "role_audit_logs" (
        "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
      ) VALUES (
        ${tenantId}::uuid, NULL, 'menu_item_modifier_group_detached',
        ${getActorUserId(params.actorPrincipal)}::uuid, ${menuItemId}::uuid,
        ${JSON.stringify({ modifierGroupId })}
      )
    `);
  }

  return { menuItemId, modifierGroupId, detached };
}
