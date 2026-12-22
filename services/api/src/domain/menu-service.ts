import { sql } from 'drizzle-orm';
import { DomainError } from '../plugins/error-handler.ts';
import { loadActiveModifierGroupsForMenuItems } from './modifier-service.ts';
import type { PublishedMenuView, MenuCategoryView, MenuItemView } from './types.ts';

/**
 * ASSO QR ORDER — Menu Domain Service
 *
 * Requirements:
 * 1. Executes strictly within an established tenant transaction (`tx`).
 * 2. Retrieves only active categories (`is_active = true`) and active menu items (`is_active = true`).
 * 3. Applies outlet-specific overrides (`menu_item_outlet_overrides`):
 *    - Availability: `override.is_available` if present, else default `true`.
 *    - Base price: `override.override_price_paise` if present, else `item.master_price_paise`.
 * 4. Displays base prices in integer paise.
 * 5. Initial development slice keeps tax disabled (`tax_enabled = false`).
 * 6. Never exposes unpublished or cross-tenant menu records.
 */
export async function getPublishedMenuForOutlet(
  tx: any,
  tenantId: string,
  outletId: string,
): Promise<PublishedMenuView> {
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidRegex.test(tenantId) || !uuidRegex.test(outletId)) {
    throw new DomainError('invalid_parameter', 'Invalid tenant or outlet identifier', 400);
  }

  // 1. Fetch outlet configuration
  const outletRes: any = await tx.execute(sql`
    SELECT "id", "currency", "tax_enabled", "is_active"
    FROM "outlets"
    WHERE "id" = ${outletId}::uuid
      AND "tenant_id" = ${tenantId}::uuid
    LIMIT 1
  `);
  const outletRows = outletRes.rows || outletRes;
  if (!outletRows || outletRows.length === 0 || !outletRows[0].is_active) {
    throw new DomainError('outlet_not_found', 'Outlet not found or inactive', 404);
  }
  const outlet = outletRows[0];

  // 2. Fetch active categories
  const categoriesRes: any = await tx.execute(sql`
    SELECT "id", "name", "display_order"
    FROM "menu_categories"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "is_active" = true
    ORDER BY "display_order" ASC, "name" ASC
  `);
  const categoryRows = categoriesRes.rows || categoriesRes;

  // 3. Fetch active menu items merged with outlet overrides
  const itemsRes: any = await tx.execute(sql`
    SELECT 
      m."id",
      m."category_id",
      m."name",
      m."description",
      m."master_price_paise",
      COALESCE(o."override_price_paise", m."master_price_paise") as base_price_paise,
      COALESCE(o."is_available", true) as is_available
    FROM "menu_items" m
    LEFT JOIN "menu_item_outlet_overrides" o 
      ON o."menu_item_id" = m."id"
      AND o."outlet_id" = ${outletId}::uuid
      AND o."tenant_id" = ${tenantId}::uuid
    WHERE m."tenant_id" = ${tenantId}::uuid
      AND m."is_active" = true
    ORDER BY m."name" ASC
  `);
  const itemRows = itemsRes.rows || itemsRes;
  const itemIds = itemRows.map((row: any) => String(row.id));
  const modifierGroupsByItem = await loadActiveModifierGroupsForMenuItems(tx, tenantId, itemIds);

  // Group items by category
  const itemsByCategoryId = new Map<string, MenuItemView[]>();
  for (const row of itemRows) {
    const item: MenuItemView = {
      id: row.id,
      name: row.name,
      description: row.description,
      basePricePaise: Number(row.base_price_paise),
      isAvailable: Boolean(row.is_available),
      modifierGroups: modifierGroupsByItem.get(String(row.id).toLowerCase()) ?? [],
    };
    if (!itemsByCategoryId.has(row.category_id)) {
      itemsByCategoryId.set(row.category_id, []);
    }
    itemsByCategoryId.get(row.category_id)!.push(item);
  }

  const categories: MenuCategoryView[] = categoryRows.map((cat: any) => ({
    id: cat.id,
    name: cat.name,
    displayOrder: cat.display_order,
    items: itemsByCategoryId.get(cat.id) || [],
  }));

  return {
    outletId: outlet.id,
    currency: outlet.currency,
    taxEnabled: outlet.tax_enabled,
    categories,
  };
}

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * PHASE 2D.2: Authoritative Master Menu Price Update
 * Action: 'menu.price.update'
 *
 * Requirements:
 * - Validate menu item exists and belongs to authenticated tenant.
 * - Validate item is active (is_active = true).
 * - Validate price using non-negative integer paise.
 * - Lock target row FOR UPDATE to prevent conflicting concurrent updates.
 * - Record previous and new master prices in role_audit_logs atomically.
 * - Preserve existing master price until transaction commits.
 * - Do not modify outlet-specific overrides.
 * ─────────────────────────────────────────────────────────────────────────────
 */
export async function updateMasterMenuItemPriceOperation(
  tx: any,
  input: import('./types.ts').UpdateMasterMenuItemPriceInput,
): Promise<import('./types.ts').UpdateMasterMenuItemPriceResult> {
  const { menuItemId, tenantId, newPricePaise, actorUserId, source, approvalRequestId } = input;

  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidRegex.test(menuItemId)) {
    throw new DomainError('invalid_menu_item_id', 'Menu item ID must be a valid UUID', 400);
  }
  if (!uuidRegex.test(tenantId)) {
    throw new DomainError('invalid_tenant_id', 'Tenant ID must be a valid UUID', 400);
  }
  if (!uuidRegex.test(actorUserId)) {
    throw new DomainError('invalid_actor_id', 'Actor user ID must be a valid UUID', 400);
  }
  if (approvalRequestId && !uuidRegex.test(approvalRequestId)) {
    throw new DomainError('invalid_approval_request_id', 'Approval request ID must be a valid UUID', 400);
  }

  // Integer paise validation: must be a safe integer >= 0
  if (
    typeof newPricePaise !== 'number' ||
    !Number.isInteger(newPricePaise) ||
    newPricePaise < 0 ||
    !Number.isFinite(newPricePaise)
  ) {
    throw new DomainError(
      'invalid_price',
      'Price must be a non-negative integer in paise',
      400,
    );
  }

  // 1. Lock and inspect target menu item row
  const itemRes: any = await tx.execute(sql`
    SELECT "id", "tenant_id", "name", "master_price_paise", "is_active"
    FROM "menu_items"
    WHERE "id" = ${menuItemId}::uuid
      AND "tenant_id" = ${tenantId}::uuid
    FOR UPDATE
  `);
  const itemRows = itemRes.rows || itemRes;
  if (!itemRows || itemRows.length === 0) {
    throw new DomainError('menu_item_not_found', 'Menu item not found in this tenant', 404);
  }
  const item = itemRows[0];

  if (!item.is_active) {
    throw new DomainError('menu_item_inactive', 'Cannot modify price of inactive menu item', 409);
  }

  const previousMasterPricePaise = Number(item.master_price_paise);

  // 2. Perform atomic update
  const updateRes: any = await tx.execute(sql`
    UPDATE "menu_items"
    SET "master_price_paise" = ${newPricePaise}
    WHERE "id" = ${menuItemId}::uuid
      AND "tenant_id" = ${tenantId}::uuid
    RETURNING "id", "name", "master_price_paise"
  `);
  const updatedRows = updateRes.rows || updateRes;
  if (!updatedRows || updatedRows.length === 0) {
    throw new DomainError('menu_item_update_failed', 'Failed to update menu item master price', 500);
  }

  // 3. Record audit log in role_audit_logs atomically
  await tx.execute(sql`
    INSERT INTO "role_audit_logs" (
      "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
    ) VALUES (
      ${tenantId}::uuid,
      NULL,
      'menu_price_updated',
      ${actorUserId}::uuid,
      ${menuItemId}::uuid,
      ${JSON.stringify({
        actionType: 'menu.price.update',
        itemName: item.name,
        previousMasterPricePaise,
        newMasterPricePaise: newPricePaise,
        source,
        approvalRequestId: approvalRequestId || null,
      })}
    )
  `);

  return {
    menuItemId: item.id,
    name: item.name,
    previousMasterPricePaise,
    newMasterPricePaise: newPricePaise,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * PHASE 2D.2: Authoritative Outlet-Specific Menu Price Override
 * Action: 'menu.price.override'
 *
 * Requirements:
 * - Validate menu item exists and belongs to tenant.
 * - Validate outlet exists, belongs to tenant, and is active.
 * - Validate item is active (is_active = true).
 * - Validate price: non-negative integer paise for create/update; null for remove.
 * - Lock menu item row and existing override row FOR UPDATE.
 * - Safe concurrent handling: create, update, or remove without race conditions.
 * - Removing override restores effective price to master price via COALESCE.
 * - Record previous and new values in role_audit_logs atomically.
 * ─────────────────────────────────────────────────────────────────────────────
 */
export async function overrideOutletMenuItemPriceOperation(
  tx: any,
  input: import('./types.ts').OverrideOutletMenuItemPriceInput,
): Promise<import('./types.ts').OverrideOutletMenuItemPriceResult> {
  const {
    menuItemId,
    outletId,
    tenantId,
    operation,
    overridePricePaise,
    actorUserId,
    source,
    approvalRequestId,
  } = input;

  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidRegex.test(menuItemId)) {
    throw new DomainError('invalid_menu_item_id', 'Menu item ID must be a valid UUID', 400);
  }
  if (!uuidRegex.test(outletId)) {
    throw new DomainError('invalid_outlet_id', 'Outlet ID must be a valid UUID', 400);
  }
  if (!uuidRegex.test(tenantId)) {
    throw new DomainError('invalid_tenant_id', 'Tenant ID must be a valid UUID', 400);
  }
  if (!uuidRegex.test(actorUserId)) {
    throw new DomainError('invalid_actor_id', 'Actor user ID must be a valid UUID', 400);
  }
  if (approvalRequestId && !uuidRegex.test(approvalRequestId)) {
    throw new DomainError('invalid_approval_request_id', 'Approval request ID must be a valid UUID', 400);
  }

  if (!['create', 'update', 'remove'].includes(operation)) {
    throw new DomainError(
      'invalid_operation',
      `Invalid override operation '${operation}'. Must be 'create', 'update', or 'remove'`,
      400,
    );
  }

  if (operation === 'remove') {
    if (overridePricePaise !== undefined && overridePricePaise !== null) {
      throw new DomainError(
        'invalid_payload',
        'overridePricePaise must not be provided when operation is remove',
        400,
      );
    }
  } else {
    if (
      typeof overridePricePaise !== 'number' ||
      !Number.isInteger(overridePricePaise) ||
      overridePricePaise < 0 ||
      !Number.isFinite(overridePricePaise)
    ) {
      throw new DomainError(
        'invalid_price',
        'Override price must be a non-negative integer in paise',
        400,
      );
    }
  }

  // 1. Verify and lock outlet
  const outletRes: any = await tx.execute(sql`
    SELECT "id", "currency", "is_active"
    FROM "outlets"
    WHERE "id" = ${outletId}::uuid
      AND "tenant_id" = ${tenantId}::uuid
    LIMIT 1
  `);
  const outletRows = outletRes.rows || outletRes;
  if (!outletRows || outletRows.length === 0 || !outletRows[0].is_active) {
    throw new DomainError('outlet_not_found', 'Outlet not found or inactive in this tenant', 404);
  }

  // 2. Lock and inspect target menu item row
  const itemRes: any = await tx.execute(sql`
    SELECT "id", "name", "master_price_paise", "is_active"
    FROM "menu_items"
    WHERE "id" = ${menuItemId}::uuid
      AND "tenant_id" = ${tenantId}::uuid
    FOR UPDATE
  `);
  const itemRows = itemRes.rows || itemRes;
  if (!itemRows || itemRows.length === 0) {
    throw new DomainError('menu_item_not_found', 'Menu item not found in this tenant', 404);
  }
  const item = itemRows[0];
  if (!item.is_active) {
    throw new DomainError('menu_item_inactive', 'Cannot override price of inactive menu item', 409);
  }
  const masterPricePaise = Number(item.master_price_paise);

  // 3. Lock and inspect existing outlet override row
  const overrideRes: any = await tx.execute(sql`
    SELECT "is_available", "override_price_paise"
    FROM "menu_item_outlet_overrides"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "menu_item_id" = ${menuItemId}::uuid
    FOR UPDATE
  `);
  const overrideRows = overrideRes.rows || overrideRes;
  const existingOverride = overrideRows && overrideRows.length > 0 ? overrideRows[0] : null;
  const previousOverridePricePaise =
    existingOverride && existingOverride.override_price_paise !== null
      ? Number(existingOverride.override_price_paise)
      : null;

  let newOverridePricePaise: number | null = null;

  if (operation === 'create') {
    if (existingOverride && existingOverride.override_price_paise !== null) {
      throw new DomainError(
        'override_already_exists',
        'An outlet price override already exists for this item. Use update instead.',
        409,
      );
    }
    newOverridePricePaise = overridePricePaise!;

    if (existingOverride) {
      await tx.execute(sql`
        UPDATE "menu_item_outlet_overrides"
        SET 
          "override_price_paise" = ${newOverridePricePaise},
          "updated_at" = NOW()
        WHERE "tenant_id" = ${tenantId}::uuid
          AND "outlet_id" = ${outletId}::uuid
          AND "menu_item_id" = ${menuItemId}::uuid
      `);
    } else {
      await tx.execute(sql`
        INSERT INTO "menu_item_outlet_overrides" (
          "tenant_id", "outlet_id", "menu_item_id", "is_available", "override_price_paise", "updated_at"
        ) VALUES (
          ${tenantId}::uuid,
          ${outletId}::uuid,
          ${menuItemId}::uuid,
          true,
          ${newOverridePricePaise},
          NOW()
        )
      `);
    }
  } else if (operation === 'update') {
    if (!existingOverride || existingOverride.override_price_paise === null) {
      throw new DomainError(
        'override_not_found',
        'No existing outlet price override to update. Use create instead.',
        404,
      );
    }
    newOverridePricePaise = overridePricePaise!;

    await tx.execute(sql`
      UPDATE "menu_item_outlet_overrides"
      SET 
        "override_price_paise" = ${newOverridePricePaise},
        "updated_at" = NOW()
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "menu_item_id" = ${menuItemId}::uuid
    `);
  } else if (operation === 'remove') {
    if (!existingOverride || existingOverride.override_price_paise === null) {
      throw new DomainError(
        'override_not_found',
        'No existing outlet price override to remove',
        404,
      );
    }
    newOverridePricePaise = null;

    // If is_available is true (default), we can either set override_price_paise = NULL
    // or delete the row. Setting override_price_paise = NULL preserves any custom availability toggle.
    await tx.execute(sql`
      UPDATE "menu_item_outlet_overrides"
      SET 
        "override_price_paise" = NULL,
        "updated_at" = NOW()
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "menu_item_id" = ${menuItemId}::uuid
    `);
  }

  const effectivePricePaise = newOverridePricePaise !== null ? newOverridePricePaise : masterPricePaise;

  // 4. Record audit log in role_audit_logs atomically
  await tx.execute(sql`
    INSERT INTO "role_audit_logs" (
      "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
    ) VALUES (
      ${tenantId}::uuid,
      ${outletId}::uuid,
      'menu_price_override_modified',
      ${actorUserId}::uuid,
      ${menuItemId}::uuid,
      ${JSON.stringify({
        actionType: 'menu.price.override',
        itemName: item.name,
        operation,
        previousOverridePricePaise,
        newOverridePricePaise,
        masterPricePaise,
        effectivePricePaise,
        source,
        approvalRequestId: approvalRequestId || null,
      })}
    )
  `);

  return {
    menuItemId: item.id,
    outletId,
    name: item.name,
    operation,
    previousOverridePricePaise,
    newOverridePricePaise,
    masterPricePaise,
    effectivePricePaise,
    updatedAt: new Date().toISOString(),
  };
}
