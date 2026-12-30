import { sql } from 'drizzle-orm';
import crypto from 'node:crypto';
import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';
import { DomainError } from '../plugins/error-handler.ts';
import type { StaffPrincipal } from '../../../../packages/db/src/infra/transaction-context.ts';
import type {
  KitchenStationView,
  KitchenTicketView,
  KitchenTicketItemView,
  KitchenTicketEventView,
  KitchenWasteRecordView,
  KdsDeviceTokenView,
  OutletDeliveryStaffMember,
} from './types.ts';

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * Phase 2F — Kitchen Display System (KDS), Station Routing & Fulfillment Service
 * Authority: PO-DIR-2F-IMPLEMENTATION-01
 * ─────────────────────────────────────────────────────────────────────────────
 */

/**
 * SP-20.1: Hierarchical Station Routing Engine
 *
 * Precedence:
 * 1. Menu Item Override (menu_item_station_routes)
 * 2. Menu Category Fallback (menu_category_station_routes)
 * 3. Outlet Primary Kitchen Station (outlets.primary_kitchen_station_id)
 *
 * Fails closed with 422 unroutable_kitchen_item if no active station resolves.
 */
export async function resolveItemStation(
  tx: any,
  tenantId: string,
  outletId: string,
  menuItemId: string,
): Promise<string> {
  // Step 1: Check Menu Item Override
  const itemRouteRes: any = await tx.execute(sql`
    SELECT misr.station_id, ks.is_active
    FROM menu_item_station_routes misr
    JOIN kitchen_stations ks 
      ON ks.tenant_id = misr.tenant_id 
     AND ks.outlet_id = misr.outlet_id 
     AND ks.id = misr.station_id
    WHERE misr.tenant_id = ${tenantId}::uuid
      AND misr.outlet_id = ${outletId}::uuid
      AND misr.menu_item_id = ${menuItemId}::uuid
  `);
  const itemRoute = (itemRouteRes.rows || itemRouteRes)[0];
  if (itemRoute && itemRoute.is_active) {
    return itemRoute.station_id;
  }

  // Step 2: Check Category Fallback
  const catRouteRes: any = await tx.execute(sql`
    SELECT mcsr.station_id, ks.is_active
    FROM menu_items mi
    JOIN menu_category_station_routes mcsr
      ON mcsr.tenant_id = mi.tenant_id
     AND mcsr.category_id = mi.category_id
     AND mcsr.outlet_id = ${outletId}::uuid
    JOIN kitchen_stations ks
      ON ks.tenant_id = mcsr.tenant_id
     AND ks.outlet_id = mcsr.outlet_id
     AND ks.id = mcsr.station_id
    WHERE mi.tenant_id = ${tenantId}::uuid
      AND mi.id = ${menuItemId}::uuid
  `);
  const catRoute = (catRouteRes.rows || catRouteRes)[0];
  if (catRoute && catRoute.is_active) {
    return catRoute.station_id;
  }

  // Step 3: Check Outlet Primary Station Fallback
  const outletRes: any = await tx.execute(sql`
    SELECT o.primary_kitchen_station_id, ks.is_active
    FROM outlets o
    LEFT JOIN kitchen_stations ks
      ON ks.tenant_id = o.tenant_id
     AND ks.outlet_id = o.id
     AND ks.id = o.primary_kitchen_station_id
    WHERE o.tenant_id = ${tenantId}::uuid
      AND o.id = ${outletId}::uuid
  `);
  const outlet = (outletRes.rows || outletRes)[0];
  if (outlet && outlet.primary_kitchen_station_id && outlet.is_active) {
    return outlet.primary_kitchen_station_id;
  }

  // Fail closed: unroutable item
  throw new DomainError(
    'unroutable_kitchen_item',
    'Menu item cannot be routed to any active kitchen station and no outlet primary station is configured',
    422,
    { menuItemId, outletId },
  );
}

/**
 * Atomic Ticket Generation for Released Orders
 *
 * Must be executed inside the order release transaction under Rank 4 order lock.
 * Acquires locks in strictly ascending rank order:
 *   Rank 7: kitchen_tickets (sorted by station_id UUID ASC)
 *   Rank 8: kitchen_ticket_items (sorted by order_line_id UUID ASC)
 *   Rank 9: kitchen_station_event_cursors (sorted by station_id UUID ASC)
 */
export async function generateKitchenTicketsForOrderAtomic(
  tx: any,
  params: {
    tenantId: string;
    outletId: string;
    orderId: string;
    businessDate: string;
    dailyOrderNumber: number;
    actorStaffId?: string | undefined;
  },
): Promise<KitchenTicketView[]> {
  const { tenantId, outletId, orderId, businessDate, dailyOrderNumber, actorStaffId } = params;

  // 0. Verify kitchen tables exist in this environment (for pre-2F test environments)
  const regRes: any = await tx.execute(sql`
    SELECT to_regclass('kitchen_stations') as reg
  `);
  const reg = (regRes.rows || regRes)[0]?.reg;
  if (!reg) {
    return [];
  }

  // 1. Fetch order lines (include frozen modifier snapshot when Migration 0030 column exists)
  const modColRes: any = await tx.execute(sql`
    SELECT
      EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'order_lines'
          AND column_name = 'modifier_selection_snapshot'
      ) AS has_ol_mod,
      EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'kitchen_ticket_items'
          AND column_name = 'modifiers_snapshot'
      ) AS has_kti_mod
  `);
  const modFlags = (modColRes.rows || modColRes)[0] || {};
  const hasOrderLineModifierCol = Boolean(modFlags.has_ol_mod);
  const hasKitchenTicketModifierCol = Boolean(modFlags.has_kti_mod);

  const linesRes: any = hasOrderLineModifierCol
    ? await tx.execute(sql`
        SELECT id, menu_item_id, snapshot_item_name, quantity, notes, modifier_selection_snapshot
        FROM order_lines
        WHERE tenant_id = ${tenantId}::uuid
          AND order_id = ${orderId}::uuid
        ORDER BY id ASC
      `)
    : await tx.execute(sql`
        SELECT id, menu_item_id, snapshot_item_name, quantity, notes
        FROM order_lines
        WHERE tenant_id = ${tenantId}::uuid
          AND order_id = ${orderId}::uuid
        ORDER BY id ASC
      `);
  const lines = linesRes.rows || linesRes;
  if (!lines || lines.length === 0) {
    return [];
  }

  // 2. Resolve stations for all lines
  const linesWithStation: Array<{
    line: any;
    stationId: string;
  }> = [];

  for (const line of lines) {
    const stationId = await resolveItemStation(tx, tenantId, outletId, line.menu_item_id);
    linesWithStation.push({ line, stationId });
  }

  // 3. Group lines by station
  const stationMap = new Map<string, any[]>();
  for (const item of linesWithStation) {
    const group = stationMap.get(item.stationId) || [];
    group.push(item.line);
    stationMap.set(item.stationId, group);
  }

  // Deterministically sort station IDs ascending (Rank 7 lock order)
  const sortedStationIds = Array.from(stationMap.keys()).sort();
  const createdTickets: KitchenTicketView[] = [];

  for (const stationId of sortedStationIds) {
    const stationLines = stationMap.get(stationId)!;

    // Insert or retrieve ticket (Rank 7)
    const ticketInsertRes: any = await tx.execute(sql`
      INSERT INTO kitchen_tickets (
        tenant_id, outlet_id, order_id, station_id,
        ticket_sequence, business_date, status,
        last_actor_staff_id, is_rush, created_at, updated_at
      ) VALUES (
        ${tenantId}::uuid, ${outletId}::uuid, ${orderId}::uuid, ${stationId}::uuid,
        ${dailyOrderNumber}, ${businessDate}::date, 'New',
        ${actorStaffId ? sql`${actorStaffId}::uuid` : null}, FALSE, NOW(), NOW()
      )
      ON CONFLICT (tenant_id, outlet_id, order_id, station_id)
      DO UPDATE SET updated_at = NOW()
      RETURNING *
    `);
    const ticket = (ticketInsertRes.rows || ticketInsertRes)[0];

    // Sort order lines deterministically by id ascending (Rank 8 lock order)
    const sortedLines = stationLines.sort((a, b) => a.id.localeCompare(b.id));
    const createdItems: KitchenTicketItemView[] = [];

    for (const line of sortedLines) {
      const normalizedModifiersSnapshot = Array.isArray(line.modifier_selection_snapshot)
        ? line.modifier_selection_snapshot
        : typeof line.modifier_selection_snapshot === 'string'
          ? JSON.parse(line.modifier_selection_snapshot)
          : [];

      const itemInsertRes: any = hasKitchenTicketModifierCol
        ? await tx.execute(sql`
            INSERT INTO kitchen_ticket_items (
              tenant_id, ticket_id, order_line_id,
              item_name, notes, modifiers_snapshot, status,
              ordered_quantity, prepared_quantity, handed_over_quantity,
              cancelled_quantity, awaiting_fulfillment_quantity,
              created_at, updated_at
            ) VALUES (
              ${tenantId}::uuid, ${ticket.id}::uuid, ${line.id}::uuid,
              ${line.snapshot_item_name}, ${line.notes || null}, ${JSON.stringify(normalizedModifiersSnapshot)}::jsonb, 'New',
              ${line.quantity}, 0, 0, 0, ${line.quantity},
              NOW(), NOW()
            )
            ON CONFLICT (tenant_id, ticket_id, order_line_id)
            DO UPDATE SET updated_at = NOW()
            RETURNING *
          `)
        : await tx.execute(sql`
            INSERT INTO kitchen_ticket_items (
              tenant_id, ticket_id, order_line_id,
              item_name, notes, status,
              ordered_quantity, prepared_quantity, handed_over_quantity,
              cancelled_quantity, awaiting_fulfillment_quantity,
              created_at, updated_at
            ) VALUES (
              ${tenantId}::uuid, ${ticket.id}::uuid, ${line.id}::uuid,
              ${line.snapshot_item_name}, ${line.notes || null}, 'New',
              ${line.quantity}, 0, 0, 0, ${line.quantity},
              NOW(), NOW()
            )
            ON CONFLICT (tenant_id, ticket_id, order_line_id)
            DO UPDATE SET updated_at = NOW()
            RETURNING *
          `);
      const itemRow = (itemInsertRes.rows || itemInsertRes)[0];
      const itemMods = Array.isArray(itemRow.modifiers_snapshot)
        ? itemRow.modifiers_snapshot
        : typeof itemRow.modifiers_snapshot === 'string'
          ? JSON.parse(itemRow.modifiers_snapshot)
          : [];
      createdItems.push({
        id: itemRow.id,
        tenantId: itemRow.tenant_id,
        ticketId: itemRow.ticket_id,
        orderLineId: itemRow.order_line_id,
        itemName: itemRow.item_name,
        notes: itemRow.notes,
        modifiersSnapshot: itemMods,
        status: itemRow.status,
        orderedQuantity: itemRow.ordered_quantity,
        preparedQuantity: itemRow.prepared_quantity,
        handedOverQuantity: itemRow.handed_over_quantity,
        cancelledQuantity: itemRow.cancelled_quantity,
        awaitingFulfillmentQuantity: itemRow.awaiting_fulfillment_quantity,
        createdAt: itemRow.created_at?.toISOString?.() || String(itemRow.created_at),
        updatedAt: itemRow.updated_at?.toISOString?.() || String(itemRow.updated_at),
      });
    }

    // Step 4: Advance transactional station event cursor at Rank 9
    const cursorRes: any = await tx.execute(sql`
      INSERT INTO kitchen_station_event_cursors (
        tenant_id, outlet_id, station_id, last_sequence, updated_at
      ) VALUES (
        ${tenantId}::uuid, ${outletId}::uuid, ${stationId}::uuid, 1, clock_timestamp()
      )
      ON CONFLICT (tenant_id, outlet_id, station_id)
      DO UPDATE SET
        last_sequence = kitchen_station_event_cursors.last_sequence + 1,
        updated_at = clock_timestamp()
      RETURNING last_sequence
    `);
    const nextSeq = (cursorRes.rows || cursorRes)[0].last_sequence;

    // Step 5: Append immutable event to kitchen_ticket_events
    await tx.execute(sql`
      INSERT INTO kitchen_ticket_events (
        tenant_id, outlet_id, station_id, ticket_id,
        station_sequence, event_type, from_status, to_status,
        actor_staff_id, notes, payload, created_at
      ) VALUES (
        ${tenantId}::uuid, ${outletId}::uuid, ${stationId}::uuid, ${ticket.id}::uuid,
        ${nextSeq}, 'TICKET_CREATED', 'None', 'New',
        ${actorStaffId || '00000000-0000-0000-0000-000000000000'}::uuid,
        'Order released to kitchen',
        ${JSON.stringify({ orderId, dailyOrderNumber, businessDate, itemCount: createdItems.length })}::jsonb,
        clock_timestamp()
      )
    `);

    createdTickets.push({
      id: ticket.id,
      tenantId: ticket.tenant_id,
      outletId: ticket.outlet_id,
      orderId: ticket.order_id,
      stationId: ticket.station_id,
      ticketSequence: ticket.ticket_sequence,
      businessDate: String(ticket.business_date),
      status: ticket.status,
      prepStartedAt: ticket.prep_started_at ? new Date(ticket.prep_started_at).toISOString() : null,
      readyAt: ticket.ready_at ? new Date(ticket.ready_at).toISOString() : null,
      handedOverAt: ticket.handed_over_at ? new Date(ticket.handed_over_at).toISOString() : null,
      terminalAt: ticket.terminal_at ? new Date(ticket.terminal_at).toISOString() : null,
      lastActorStaffId: ticket.last_actor_staff_id,
      isRush: Boolean(ticket.is_rush),
      items: createdItems,
      createdAt: ticket.created_at?.toISOString?.() || String(ticket.created_at),
      updatedAt: ticket.updated_at?.toISOString?.() || String(ticket.updated_at),
    });
  }

  return createdTickets;
}

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * Station Configuration Operations
 * ─────────────────────────────────────────────────────────────────────────────
 */

export async function createKitchenStationOperation(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
  input: {
    stationCode: string;
    stationName: string;
    stationType?: 'PREPARATION' | 'EXPEDITER';
    displayOrder?: number;
    isActive?: boolean;
  },
): Promise<KitchenStationView> {
  const code = (input.stationCode || '').trim().toUpperCase();
  const name = (input.stationName || '').trim();
  const type = input.stationType || 'PREPARATION';
  const order = input.displayOrder ?? 0;
  const active = input.isActive ?? true;

  if (!code || !name) {
    throw new DomainError('invalid_station_data', 'Station code and station name are required', 400);
  }

  if (type !== 'PREPARATION' && type !== 'EXPEDITER') {
    throw new DomainError('invalid_station_type', "Station type must be 'PREPARATION' or 'EXPEDITER'", 400);
  }

  const res: any = await tx.execute(sql`
    INSERT INTO kitchen_stations (
      tenant_id, outlet_id, station_code, station_name,
      station_type, display_order, is_active, created_at, updated_at
    ) VALUES (
      ${principal.tenantId}::uuid, ${outletId}::uuid, ${code}, ${name},
      ${type}, ${order}, ${active}, NOW(), NOW()
    )
    RETURNING *
  `);
  const row = (res.rows || res)[0];

  // Initialize cursor row at 0
  await tx.execute(sql`
    INSERT INTO kitchen_station_event_cursors (
      tenant_id, outlet_id, station_id, last_sequence, updated_at
    ) VALUES (
      ${principal.tenantId}::uuid, ${outletId}::uuid, ${row.id}::uuid, 0, clock_timestamp()
    )
    ON CONFLICT (tenant_id, outlet_id, station_id) DO NOTHING
  `);

  return {
    id: row.id,
    tenantId: row.tenant_id,
    outletId: row.outlet_id,
    stationCode: row.station_code,
    stationName: row.station_name,
    stationType: row.station_type,
    displayOrder: row.display_order,
    isActive: row.is_active,
    createdAt: row.created_at?.toISOString?.() || String(row.created_at),
    updatedAt: row.updated_at?.toISOString?.() || String(row.updated_at),
  };
}

export async function updateKitchenStationOperation(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
  stationId: string,
  input: {
    stationName?: string;
    displayOrder?: number;
    isActive?: boolean;
  },
): Promise<KitchenStationView> {
  const currentRes: any = await tx.execute(sql`
    SELECT * FROM kitchen_stations
    WHERE tenant_id = ${principal.tenantId}::uuid
      AND outlet_id = ${outletId}::uuid
      AND id = ${stationId}::uuid
  `);
  const current = (currentRes.rows || currentRes)[0];
  if (!current) {
    throw new DomainError('station_not_found', 'Kitchen station not found', 404);
  }

  const name = input.stationName !== undefined ? input.stationName.trim() : current.station_name;
  const order = input.displayOrder !== undefined ? input.displayOrder : current.display_order;
  const active = input.isActive !== undefined ? input.isActive : current.is_active;

  const res: any = await tx.execute(sql`
    UPDATE kitchen_stations
    SET station_name = ${name},
        display_order = ${order},
        is_active = ${active},
        updated_at = NOW()
    WHERE tenant_id = ${principal.tenantId}::uuid
      AND outlet_id = ${outletId}::uuid
      AND id = ${stationId}::uuid
    RETURNING *
  `);
  const row = (res.rows || res)[0];

  return {
    id: row.id,
    tenantId: row.tenant_id,
    outletId: row.outlet_id,
    stationCode: row.station_code,
    stationName: row.station_name,
    stationType: row.station_type,
    displayOrder: row.display_order,
    isActive: row.is_active,
    createdAt: row.created_at?.toISOString?.() || String(row.created_at),
    updatedAt: row.updated_at?.toISOString?.() || String(row.updated_at),
  };
}

export async function listKitchenStationsOperation(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
  options?: { includeInactive?: boolean },
): Promise<KitchenStationView[]> {
  const includeInactive = Boolean(options?.includeInactive);

  const res: any = await tx.execute(sql`
    SELECT * FROM kitchen_stations
    WHERE tenant_id = ${principal.tenantId}::uuid
      AND outlet_id = ${outletId}::uuid
      ${includeInactive ? sql`` : sql`AND is_active = TRUE`}
    ORDER BY display_order ASC, station_name ASC
  `);
  const rows = res.rows || res;

  return rows.map((row: any) => ({
    id: row.id,
    tenantId: row.tenant_id,
    outletId: row.outlet_id,
    stationCode: row.station_code,
    stationName: row.station_name,
    stationType: row.station_type,
    displayOrder: row.display_order,
    isActive: row.is_active,
    createdAt: row.created_at?.toISOString?.() || String(row.created_at),
    updatedAt: row.updated_at?.toISOString?.() || String(row.updated_at),
  }));
}

export async function setOutletPrimaryStationOperation(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
  stationId: string | null,
): Promise<{ outletId: string; primaryKitchenStationId: string | null }> {
  if (stationId) {
    const stationRes: any = await tx.execute(sql`
      SELECT id, is_active FROM kitchen_stations
      WHERE tenant_id = ${principal.tenantId}::uuid
        AND outlet_id = ${outletId}::uuid
        AND id = ${stationId}::uuid
    `);
    const st = (stationRes.rows || stationRes)[0];
    if (!st) {
      throw new DomainError('station_not_found', 'Station does not exist for this outlet', 404);
    }
    if (!st.is_active) {
      throw new DomainError('station_inactive', 'Cannot set inactive station as outlet primary', 400);
    }
  }

  await tx.execute(sql`
    UPDATE outlets
    SET primary_kitchen_station_id = ${stationId ? sql`${stationId}::uuid` : null}
    WHERE tenant_id = ${principal.tenantId}::uuid
      AND id = ${outletId}::uuid
  `);

  return { outletId, primaryKitchenStationId: stationId };
}

export async function setOutletHandoverModeOperation(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
  mode: 'EXPEDITER_CONTROLLED' | 'STATION_DIRECT',
): Promise<{ outletId: string; kdsHandoverMode: string }> {
  if (mode !== 'EXPEDITER_CONTROLLED' && mode !== 'STATION_DIRECT') {
    throw new DomainError('invalid_handover_mode', "Handover mode must be 'EXPEDITER_CONTROLLED' or 'STATION_DIRECT'", 400);
  }

  await tx.execute(sql`
    UPDATE outlets
    SET kds_handover_mode = ${mode}
    WHERE tenant_id = ${principal.tenantId}::uuid
      AND id = ${outletId}::uuid
  `);

  return { outletId, kdsHandoverMode: mode };
}

export async function setMenuItemStationRouteOperation(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
  menuItemId: string,
  stationId: string | null,
): Promise<{ menuItemId: string; stationId: string | null }> {
  if (!stationId) {
    await tx.execute(sql`
      DELETE FROM menu_item_station_routes
      WHERE tenant_id = ${principal.tenantId}::uuid
        AND outlet_id = ${outletId}::uuid
        AND menu_item_id = ${menuItemId}::uuid
    `);
    return { menuItemId, stationId: null };
  }

  // Validate station
  const stRes: any = await tx.execute(sql`
    SELECT id, is_active FROM kitchen_stations
    WHERE tenant_id = ${principal.tenantId}::uuid
      AND outlet_id = ${outletId}::uuid
      AND id = ${stationId}::uuid
  `);
  if (!stRes.rows?.[0] && !stRes[0]) {
    throw new DomainError('station_not_found', 'Station does not exist for this outlet', 404);
  }

  await tx.execute(sql`
    INSERT INTO menu_item_station_routes (
      tenant_id, outlet_id, menu_item_id, station_id, created_at
    ) VALUES (
      ${principal.tenantId}::uuid, ${outletId}::uuid, ${menuItemId}::uuid, ${stationId}::uuid, NOW()
    )
    ON CONFLICT (tenant_id, outlet_id, menu_item_id)
    DO UPDATE SET station_id = ${stationId}::uuid
  `);

  return { menuItemId, stationId };
}

export async function setMenuCategoryStationRouteOperation(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
  categoryId: string,
  stationId: string | null,
): Promise<{ categoryId: string; stationId: string | null }> {
  if (!stationId) {
    await tx.execute(sql`
      DELETE FROM menu_category_station_routes
      WHERE tenant_id = ${principal.tenantId}::uuid
        AND outlet_id = ${outletId}::uuid
        AND category_id = ${categoryId}::uuid
    `);
    return { categoryId, stationId: null };
  }

  // Validate station
  const stRes: any = await tx.execute(sql`
    SELECT id, is_active FROM kitchen_stations
    WHERE tenant_id = ${principal.tenantId}::uuid
      AND outlet_id = ${outletId}::uuid
      AND id = ${stationId}::uuid
  `);
  if (!stRes.rows?.[0] && !stRes[0]) {
    throw new DomainError('station_not_found', 'Station does not exist for this outlet', 404);
  }

  await tx.execute(sql`
    INSERT INTO menu_category_station_routes (
      tenant_id, outlet_id, category_id, station_id, created_at
    ) VALUES (
      ${principal.tenantId}::uuid, ${outletId}::uuid, ${categoryId}::uuid, ${stationId}::uuid, NOW()
    )
    ON CONFLICT (tenant_id, outlet_id, category_id)
    DO UPDATE SET station_id = ${stationId}::uuid
  `);

  return { categoryId, stationId };
}

export async function listStationRoutesOperation(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
): Promise<{
  outletPrimaryStationId: string | null;
  itemRoutes: Array<{ menuItemId: string; stationId: string; stationName: string }>;
  categoryRoutes: Array<{ categoryId: string; stationId: string; stationName: string }>;
}> {
  const outRes: any = await tx.execute(sql`
    SELECT primary_kitchen_station_id FROM outlets
    WHERE tenant_id = ${principal.tenantId}::uuid AND id = ${outletId}::uuid
  `);
  const outletPrimaryStationId = (outRes.rows || outRes)[0]?.primary_kitchen_station_id || null;

  const itemRes: any = await tx.execute(sql`
    SELECT misr.menu_item_id, misr.station_id, ks.station_name
    FROM menu_item_station_routes misr
    JOIN kitchen_stations ks ON ks.id = misr.station_id
    WHERE misr.tenant_id = ${principal.tenantId}::uuid
      AND misr.outlet_id = ${outletId}::uuid
  `);

  const catRes: any = await tx.execute(sql`
    SELECT mcsr.category_id, mcsr.station_id, ks.station_name
    FROM menu_category_station_routes mcsr
    JOIN kitchen_stations ks ON ks.id = mcsr.station_id
    WHERE mcsr.tenant_id = ${principal.tenantId}::uuid
      AND mcsr.outlet_id = ${outletId}::uuid
  `);

  return {
    outletPrimaryStationId,
    itemRoutes: (itemRes.rows || itemRes).map((r: any) => ({
      menuItemId: r.menu_item_id,
      stationId: r.station_id,
      stationName: r.station_name,
    })),
    categoryRoutes: (catRes.rows || catRes).map((r: any) => ({
      categoryId: r.category_id,
      stationId: r.station_id,
      stationName: r.station_name,
    })),
  };
}

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * Stage 3: Device Pairing & Fast Operator PIN
 * ─────────────────────────────────────────────────────────────────────────────
 */

export async function registerKdsDeviceOperation(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
  input: {
    deviceName: string;
    stationId?: string | null;
  },
): Promise<{ device: KdsDeviceTokenView; rawDeviceToken: string }> {
  const deviceName = (input.deviceName || '').trim();
  if (!deviceName) {
    throw new DomainError('invalid_device_name', 'Device name is required', 400);
  }

  if (input.stationId) {
    const stRes: any = await tx.execute(sql`
      SELECT id FROM kitchen_stations
      WHERE tenant_id = ${principal.tenantId}::uuid
        AND outlet_id = ${outletId}::uuid
        AND id = ${input.stationId}::uuid
    `);
    if (!stRes.rows?.[0] && !stRes[0]) {
      throw new DomainError('station_not_found', 'Station does not exist for this outlet', 404);
    }
  }

  // Generate cryptographically secure random token
  const rawDeviceToken = `kds_dev_${crypto.randomBytes(32).toString('hex')}`;
  const tokenHash = crypto.createHash('sha256').update(rawDeviceToken).digest('hex');

  const res: any = await tx.execute(sql`
    INSERT INTO kds_device_tokens (
      tenant_id, outlet_id, station_id,
      device_name, device_token_hash, created_at
    ) VALUES (
      ${principal.tenantId}::uuid, ${outletId}::uuid,
      ${input.stationId ? sql`${input.stationId}::uuid` : null},
      ${deviceName}, ${tokenHash}, NOW()
    )
    RETURNING *
  `);
  const row = (res.rows || res)[0];

  return {
    device: {
      id: row.id,
      tenantId: row.tenant_id,
      outletId: row.outlet_id,
      stationId: row.station_id,
      deviceName: row.device_name,
      revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
      lastSeenAt: row.last_seen_at ? new Date(row.last_seen_at).toISOString() : null,
      createdAt: row.created_at?.toISOString?.() || String(row.created_at),
    },
    rawDeviceToken,
  };
}

export async function revokeKdsDeviceOperation(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
  deviceId: string,
): Promise<{ deviceId: string; revokedAt: string }> {
  const res: any = await tx.execute(sql`
    UPDATE kds_device_tokens
    SET revoked_at = NOW()
    WHERE tenant_id = ${principal.tenantId}::uuid
      AND outlet_id = ${outletId}::uuid
      AND id = ${deviceId}::uuid
      AND revoked_at IS NULL
    RETURNING id, revoked_at
  `);
  const row = (res.rows || res)[0];
  if (!row) {
    throw new DomainError('device_not_found', 'Active KDS device token not found', 404);
  }

  return {
    deviceId: row.id,
    revokedAt: new Date(row.revoked_at).toISOString(),
  };
}

export async function listKdsDevicesOperation(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
): Promise<KdsDeviceTokenView[]> {
  const res: any = await tx.execute(sql`
    SELECT id, tenant_id, outlet_id, station_id, device_name, revoked_at, last_seen_at, created_at
    FROM kds_device_tokens
    WHERE tenant_id = ${principal.tenantId}::uuid
      AND outlet_id = ${outletId}::uuid
    ORDER BY created_at DESC
  `);
  const rows = res.rows || res;

  return rows.map((row: any) => ({
    id: row.id,
    tenantId: row.tenant_id,
    outletId: row.outlet_id,
    stationId: row.station_id,
    deviceName: row.device_name,
    revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
    lastSeenAt: row.last_seen_at ? new Date(row.last_seen_at).toISOString() : null,
    createdAt: row.created_at?.toISOString?.() || String(row.created_at),
  }));
}

export async function verifyKdsDeviceToken(
  tx: any,
  rawToken: string,
): Promise<{ deviceId: string; tenantId: string; outletId: string; stationId: string | null; deviceName: string }> {
  if (!rawToken) {
    throw new DomainError('device_token_required', 'KDS device authentication token required', 401);
  }

  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');

  const res: any = await tx.execute(sql`
    UPDATE kds_device_tokens
    SET last_seen_at = clock_timestamp()
    WHERE device_token_hash = ${tokenHash}
      AND revoked_at IS NULL
    RETURNING id, tenant_id, outlet_id, station_id, device_name
  `);
  const device = (res.rows || res)[0];

  if (!device) {
    throw new DomainError('invalid_device_token', 'Invalid or revoked KDS device token', 401);
  }

  return {
    deviceId: device.id,
    tenantId: device.tenant_id,
    outletId: device.outlet_id,
    stationId: device.station_id,
    deviceName: device.device_name,
  };
}

export async function setStaffOperatorPinOperation(
  tx: any,
  principal: StaffPrincipal,
  targetStaffUserId: string,
  pin: string,
): Promise<{ staffUserId: string; message: string }> {
  const trimmed = (pin || '').trim();
  if (!/^\d{4,6}$/.test(trimmed)) {
    throw new DomainError('invalid_pin_format', 'Operator PIN must be exactly 4 to 6 numeric digits', 400);
  }

  // Verify target staff belongs to same tenant
  const userRes: any = await tx.execute(sql`
    SELECT id, tenant_id FROM staff_users
    WHERE tenant_id = ${principal.tenantId}::uuid
      AND id = ${targetStaffUserId}::uuid
  `);
  if (!userRes.rows?.[0] && !userRes[0]) {
    throw new DomainError('staff_user_not_found', 'Target staff user not found', 404);
  }

  // SP-20.4 Approved Design: Argon2id (OWASP minimum recommended configuration)
  // memoryCost: 19456 KiB (~19 MiB), timeCost: 2 iterations, parallelism: 1 lane, output length: 32 bytes
  const hash = await argon2Hash(trimmed, {
    algorithm: 2, // Argon2id (@node-rs/argon2 Algorithm.Argon2id = 2)
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
    outputLen: 32,
  });

  await tx.execute(sql`
    INSERT INTO staff_operator_credentials (
      tenant_id, staff_user_id, pin_hash, pin_salt,
      failed_attempts, locked_until, created_at, updated_at
    ) VALUES (
      ${principal.tenantId}::uuid, ${targetStaffUserId}::uuid,
      ${hash}, 'argon2id', 0, NULL, NOW(), NOW()
    )
    ON CONFLICT (tenant_id, staff_user_id)
    DO UPDATE SET
      pin_hash = ${hash},
      pin_salt = 'argon2id',
      failed_attempts = 0,
      locked_until = NULL,
      updated_at = NOW()
  `);

  return { staffUserId: targetStaffUserId, message: 'Operator PIN successfully configured' };
}

export async function verifyStaffOperatorPinOperation(
  tx: any,
  tenantId: string,
  staffUserId: string,
  pin: string,
  throwOnFailure: boolean = true,
): Promise<{
  success: boolean;
  staffUserId: string;
  staffName?: string;
  staffRole?: string;
  error?: DomainError;
}> {
  const credsRes: any = await tx.execute(sql`
    SELECT soc.*, su.name, su.role, su.is_active
    FROM staff_operator_credentials soc
    JOIN staff_users su ON su.id = soc.staff_user_id
    WHERE soc.tenant_id = ${tenantId}::uuid
      AND soc.staff_user_id = ${staffUserId}::uuid
  `);
  const creds = (credsRes.rows || credsRes)[0];
  if (!creds) {
    const err = new DomainError('pin_not_configured', 'No operator PIN configured for this staff user', 404);
    if (throwOnFailure) throw err;
    return { success: false, staffUserId, error: err };
  }

  if (!creds.is_active) {
    const err = new DomainError('staff_user_inactive', 'Staff account is inactive', 403);
    if (throwOnFailure) throw err;
    return { success: false, staffUserId, error: err };
  }

  // Check lockout (5 failed attempts -> 15 min lock)
  // Reconciled HTTP contract: 429 operator_locked_out
  if (creds.locked_until && new Date(creds.locked_until) > new Date()) {
    const remainingMs = new Date(creds.locked_until).getTime() - Date.now();
    const remainingMin = Math.ceil(remainingMs / 60000);
    const err = new DomainError(
      'operator_locked_out',
      `Operator account is locked due to 5 consecutive failed attempts. Please wait ${remainingMin} minute(s) or contact manager.`,
      429,
      { lockedUntil: creds.locked_until ? new Date(creds.locked_until).toISOString() : null },
    );
    if (throwOnFailure) throw err;
    return { success: false, staffUserId, error: err };
  }

  let isMatch = false;

  if (creds.pin_hash && creds.pin_hash.startsWith('$argon2id$')) {
    // Primary: Argon2id verification
    try {
      isMatch = await argon2Verify(creds.pin_hash, pin);
    } catch {
      isMatch = false;
    }
  } else if (creds.pin_hash) {
    // Legacy Scrypt verification with transparent upgrade to Argon2id upon success
    try {
      const candidateHash = crypto.scryptSync(pin, creds.pin_salt, 64).toString('hex');
      if (candidateHash.length === creds.pin_hash.length) {
        isMatch = crypto.timingSafeEqual(
          Buffer.from(candidateHash, 'hex'),
          Buffer.from(creds.pin_hash, 'hex'),
        );
      }
      if (isMatch) {
        // Transparent upgrade of legacy credential to Argon2id
        const upgradedHash = await argon2Hash(pin, {
          algorithm: 2, // Argon2id (@node-rs/argon2 Algorithm.Argon2id = 2)
          memoryCost: 19456,
          timeCost: 2,
          parallelism: 1,
          outputLen: 32,
        });
        await tx.execute(sql`
          UPDATE staff_operator_credentials
          SET pin_hash = ${upgradedHash},
              pin_salt = 'argon2id',
              updated_at = NOW()
          WHERE tenant_id = ${tenantId}::uuid
            AND staff_user_id = ${staffUserId}::uuid
        `);
      }
    } catch {
      isMatch = false;
    }
  }

  if (!isMatch) {
    const newFailed = creds.failed_attempts + 1;
    const shouldLock = newFailed >= 5;

    const updRes: any = await tx.execute(sql`
      UPDATE staff_operator_credentials
      SET failed_attempts = ${newFailed},
          locked_until = ${shouldLock ? sql`clock_timestamp() + interval '15 minutes'` : sql`NULL`},
          updated_at = NOW()
      WHERE tenant_id = ${tenantId}::uuid
        AND staff_user_id = ${staffUserId}::uuid
      RETURNING locked_until
    `);
    const lockedUntilVal = (updRes.rows || updRes)?.[0]?.locked_until;

    const err = shouldLock
      ? new DomainError(
        'operator_locked_out',
        'Account locked for 15 minutes due to 5 consecutive failed PIN attempts.',
        429,
        { attemptsRemaining: 0, lockedUntil: lockedUntilVal ? new Date(lockedUntilVal).toISOString() : null }
      )
      : new DomainError(
        'invalid_operator_pin',
        `Invalid operator PIN. ${5 - newFailed} attempt(s) remaining before 15-minute lockout.`,
        401,
        { attemptsRemaining: 5 - newFailed },
      );

    if (throwOnFailure) throw err;
    return { success: false, staffUserId, error: err };
  }

  // PIN verified: reset failure count
  if (creds.failed_attempts > 0 || creds.locked_until !== null) {
    await tx.execute(sql`
      UPDATE staff_operator_credentials
      SET failed_attempts = 0,
          locked_until = NULL,
          updated_at = NOW()
      WHERE tenant_id = ${tenantId}::uuid
        AND staff_user_id = ${staffUserId}::uuid
    `);
  }

  return {
    success: true,
    staffUserId: creds.staff_user_id,
    staffName: creds.name,
    staffRole: creds.role,
  };
}

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * Stage 4: Kitchen Preparation, Bump Transitions & Waste
 * ─────────────────────────────────────────────────────────────────────────────
 */

/**
 * Bump individual kitchen ticket item status.
 *
 * Enforces 5-step lock protocol:
 * 1. Pre-lookup order_id and station_id
 * 2. Rank 4 Order Lock (orders FOR UPDATE)
 * 3. Rank 7 Ticket Lock (kitchen_tickets FOR UPDATE)
 * 4. Rank 8 Item Lock (kitchen_ticket_items FOR UPDATE)
 * 5. Revalidate, mutate, and advance Rank 9 cursor
 */
export async function bumpKitchenTicketItemOperation(
  tx: any,
  params: {
    tenantId: string;
    outletId: string;
    ticketId: string;
    ticketItemId: string;
    toStatus: 'Preparing' | 'Ready';
    actorStaffId: string;
  },
): Promise<KitchenTicketView> {
  const { tenantId, outletId, ticketId, ticketItemId, toStatus, actorStaffId } = params;

  // Step 1: Pre-lookup
  const preLookupRes: any = await tx.execute(sql`
    SELECT order_id, station_id FROM kitchen_tickets
    WHERE tenant_id = ${tenantId}::uuid
      AND outlet_id = ${outletId}::uuid
      AND id = ${ticketId}::uuid
  `);
  const preLookup = (preLookupRes.rows || preLookupRes)[0];
  if (!preLookup) {
    throw new DomainError('ticket_not_found', 'Kitchen ticket not found', 404);
  }

  // Step 2: Rank 4 Order Lock
  const orderRes: any = await tx.execute(sql`
    SELECT id, status FROM orders
    WHERE tenant_id = ${tenantId}::uuid
      AND id = ${preLookup.order_id}::uuid
    FOR UPDATE
  `);
  if (!orderRes.rows?.[0] && !orderRes[0]) {
    throw new DomainError('order_not_found', 'Associated order not found', 404);
  }

  // Step 3: Rank 7 Ticket Lock
  const ticketRes: any = await tx.execute(sql`
    SELECT * FROM kitchen_tickets
    WHERE tenant_id = ${tenantId}::uuid
      AND outlet_id = ${outletId}::uuid
      AND id = ${ticketId}::uuid
    FOR UPDATE
  `);
  const ticket = (ticketRes.rows || ticketRes)[0];

  // Step 4: Rank 8 Item Lock
  const itemRes: any = await tx.execute(sql`
    SELECT * FROM kitchen_ticket_items
    WHERE tenant_id = ${tenantId}::uuid
      AND ticket_id = ${ticketId}::uuid
      AND id = ${ticketItemId}::uuid
    FOR UPDATE
  `);
  const item = (itemRes.rows || itemRes)[0];
  if (!item) {
    throw new DomainError('ticket_item_not_found', 'Kitchen ticket item not found', 404);
  }

  // Step 5: Transition Validation & Mutation
  if (item.status === 'HandedOver' || item.status === 'Cancelled') {
    throw new DomainError('invalid_item_transition', `Cannot transition item from terminal state ${item.status}`, 409);
  }

  let newPreparedQty = item.prepared_quantity;
  if (toStatus === 'Ready') {
    newPreparedQty = item.awaiting_fulfillment_quantity;
  }

  await tx.execute(sql`
    UPDATE kitchen_ticket_items
    SET status = ${toStatus},
        prepared_quantity = ${newPreparedQty},
        updated_at = NOW()
    WHERE id = ${item.id}::uuid
  `);

  // Evaluate ticket status
  const allItemsRes: any = await tx.execute(sql`
    SELECT status, awaiting_fulfillment_quantity FROM kitchen_ticket_items
    WHERE ticket_id = ${ticketId}::uuid
  `);
  const allItems = allItemsRes.rows || allItemsRes;

  let newTicketStatus = ticket.status;
  let prepStartedAt = ticket.prep_started_at;
  let readyAt = ticket.ready_at;

  const anyPreparing = allItems.some((i: any) => i.status === 'Preparing');
  const allReadyOrTerm = allItems.every((i: any) => i.status === 'Ready' || i.status === 'HandedOver' || i.status === 'Cancelled');

  if (toStatus === 'Preparing' && (ticket.status === 'New')) {
    newTicketStatus = 'Preparing';
    prepStartedAt = prepStartedAt || new Date().toISOString();
  } else if (allReadyOrTerm && !allItems.every((i: any) => i.status === 'Cancelled')) {
    newTicketStatus = 'Ready';
    readyAt = readyAt || new Date().toISOString();
  } else if (anyPreparing && ticket.status !== 'Ready') {
    newTicketStatus = 'Preparing';
    prepStartedAt = prepStartedAt || new Date().toISOString();
  }

  await tx.execute(sql`
    UPDATE kitchen_tickets
    SET status = ${newTicketStatus},
        prep_started_at = ${prepStartedAt ? sql`${prepStartedAt}::timestamptz` : null},
        ready_at = ${readyAt ? sql`${readyAt}::timestamptz` : null},
        last_actor_staff_id = ${actorStaffId}::uuid,
        updated_at = NOW()
    WHERE id = ${ticketId}::uuid
  `);

  // Step 6: Advance cursor at Rank 9 and emit event
  const cursorRes: any = await tx.execute(sql`
    INSERT INTO kitchen_station_event_cursors (
      tenant_id, outlet_id, station_id, last_sequence, updated_at
    ) VALUES (
      ${tenantId}::uuid, ${outletId}::uuid, ${preLookup.station_id}::uuid, 1, clock_timestamp()
    )
    ON CONFLICT (tenant_id, outlet_id, station_id)
    DO UPDATE SET
      last_sequence = kitchen_station_event_cursors.last_sequence + 1,
      updated_at = clock_timestamp()
    RETURNING last_sequence
  `);
  const nextSeq = (cursorRes.rows || cursorRes)[0].last_sequence;

  await tx.execute(sql`
    INSERT INTO kitchen_ticket_events (
      tenant_id, outlet_id, station_id, ticket_id,
      station_sequence, event_type, from_status, to_status,
      actor_staff_id, notes, payload, created_at
    ) VALUES (
      ${tenantId}::uuid, ${outletId}::uuid, ${preLookup.station_id}::uuid, ${ticketId}::uuid,
      ${nextSeq}, 'STATUS_CHANGED', ${item.status}, ${toStatus},
      ${actorStaffId}::uuid, 'Ticket item bumped',
      ${JSON.stringify({ ticketItemId, fromStatus: item.status, toStatus })}::jsonb,
      clock_timestamp()
    )
  `);

  return getKitchenTicketByIdAtomic(tx, tenantId, outletId, ticketId);
}

/**
 * Bump entire kitchen ticket status.
 */
export async function bumpKitchenTicketOperation(
  tx: any,
  params: {
    tenantId: string;
    outletId: string;
    ticketId: string;
    toStatus: 'Preparing' | 'Ready';
    actorStaffId: string;
  },
): Promise<KitchenTicketView> {
  const { tenantId, outletId, ticketId, toStatus, actorStaffId } = params;

  // Step 1: Pre-lookup
  const preLookupRes: any = await tx.execute(sql`
    SELECT order_id, station_id FROM kitchen_tickets
    WHERE tenant_id = ${tenantId}::uuid
      AND outlet_id = ${outletId}::uuid
      AND id = ${ticketId}::uuid
  `);
  const preLookup = (preLookupRes.rows || preLookupRes)[0];
  if (!preLookup) {
    throw new DomainError('ticket_not_found', 'Kitchen ticket not found', 404);
  }

  // Step 2: Rank 4 Order Lock
  await tx.execute(sql`
    SELECT id FROM orders
    WHERE tenant_id = ${tenantId}::uuid AND id = ${preLookup.order_id}::uuid
    FOR UPDATE
  `);

  // Step 3: Rank 7 Ticket Lock
  const ticketRes: any = await tx.execute(sql`
    SELECT * FROM kitchen_tickets
    WHERE tenant_id = ${tenantId}::uuid
      AND outlet_id = ${outletId}::uuid
      AND id = ${ticketId}::uuid
    FOR UPDATE
  `);
  const ticket = (ticketRes.rows || ticketRes)[0];

  if (ticket.status === 'HandedOver' || ticket.status === 'Cancelled') {
    throw new DomainError('invalid_ticket_transition', `Ticket is already terminal (${ticket.status})`, 409);
  }

  // Step 4: Rank 8 Items Lock (sorted by id ASC)
  const itemsRes: any = await tx.execute(sql`
    SELECT * FROM kitchen_ticket_items
    WHERE tenant_id = ${tenantId}::uuid AND ticket_id = ${ticketId}::uuid
    ORDER BY id ASC
    FOR UPDATE
  `);
  const items = itemsRes.rows || itemsRes;

  // Mutate active items
  for (const item of items) {
    if (item.status !== 'HandedOver' && item.status !== 'Cancelled') {
      let prepQty = item.prepared_quantity;
      if (toStatus === 'Ready') {
        prepQty = item.awaiting_fulfillment_quantity;
      }
      await tx.execute(sql`
        UPDATE kitchen_ticket_items
        SET status = ${toStatus},
            prepared_quantity = ${prepQty},
            updated_at = NOW()
        WHERE id = ${item.id}::uuid
      `);
    }
  }

  // Mutate ticket
  await tx.execute(sql`
    UPDATE kitchen_tickets
    SET status = ${toStatus},
        prep_started_at = COALESCE(prep_started_at, NOW()),
        ready_at = ${toStatus === 'Ready' ? sql`COALESCE(ready_at, NOW())` : sql`ready_at`},
        last_actor_staff_id = ${actorStaffId}::uuid,
        updated_at = NOW()
    WHERE id = ${ticketId}::uuid
  `);

  // Step 5: Advance cursor at Rank 9
  const cursorRes: any = await tx.execute(sql`
    INSERT INTO kitchen_station_event_cursors (
      tenant_id, outlet_id, station_id, last_sequence, updated_at
    ) VALUES (
      ${tenantId}::uuid, ${outletId}::uuid, ${preLookup.station_id}::uuid, 1, clock_timestamp()
    )
    ON CONFLICT (tenant_id, outlet_id, station_id)
    DO UPDATE SET
      last_sequence = kitchen_station_event_cursors.last_sequence + 1,
      updated_at = clock_timestamp()
    RETURNING last_sequence
  `);
  const nextSeq = (cursorRes.rows || cursorRes)[0].last_sequence;

  await tx.execute(sql`
    INSERT INTO kitchen_ticket_events (
      tenant_id, outlet_id, station_id, ticket_id,
      station_sequence, event_type, from_status, to_status,
      actor_staff_id, notes, payload, created_at
    ) VALUES (
      ${tenantId}::uuid, ${outletId}::uuid, ${preLookup.station_id}::uuid, ${ticketId}::uuid,
      ${nextSeq}, 'STATUS_CHANGED', ${ticket.status}, ${toStatus},
      ${actorStaffId}::uuid, 'Entire ticket bumped',
      ${JSON.stringify({ fromStatus: ticket.status, toStatus })}::jsonb,
      clock_timestamp()
    )
  `);

  return getKitchenTicketByIdAtomic(tx, tenantId, outletId, ticketId);
}

/**
 * SP-20.3: Six-Stage Cancellation and Waste Operation
 *
 * Rules:
 * - Pre-prep cancel ('New'): zero food waste recorded in kitchen_waste_records.
 * - In-prep cancel ('Preparing'): records operational food waste in kitchen_waste_records.
 * - Ready cancel ('Ready'): records operational food waste in kitchen_waste_records.
 * - Handed-over items: strictly rejects cancellation with 409 item_already_handed_over.
 * - Commercial conservation law enforced: Q_ordered = Q_handed_over + Q_cancelled + Q_awaiting.
 * - Operational waste is decoupled from financial ledgers.
 */
export async function cancelKitchenTicketItemOperation(
  tx: any,
  params: {
    tenantId: string;
    outletId: string;
    ticketId: string;
    ticketItemId: string;
    cancelQuantity: number;
    wasteReasonCode: string;
    actorStaffId: string;
    supervisorStaffId?: string | undefined;
  },
): Promise<{ ticket: KitchenTicketView; wasteRecordId: string | null }> {
  const {
    tenantId,
    outletId,
    ticketId,
    ticketItemId,
    cancelQuantity,
    wasteReasonCode,
    actorStaffId,
    supervisorStaffId,
  } = params;

  if (!cancelQuantity || cancelQuantity <= 0 || !Number.isInteger(cancelQuantity)) {
    throw new DomainError('invalid_quantity', 'Cancellation quantity must be a positive integer', 400);
  }

  // Step 1: Pre-lookup
  const preLookupRes: any = await tx.execute(sql`
    SELECT order_id, station_id FROM kitchen_tickets
    WHERE tenant_id = ${tenantId}::uuid
      AND outlet_id = ${outletId}::uuid
      AND id = ${ticketId}::uuid
  `);
  const preLookup = (preLookupRes.rows || preLookupRes)[0];
  if (!preLookup) {
    throw new DomainError('ticket_not_found', 'Kitchen ticket not found', 404);
  }

  // Step 2: Rank 4 Order Lock
  await tx.execute(sql`
    SELECT id FROM orders
    WHERE tenant_id = ${tenantId}::uuid AND id = ${preLookup.order_id}::uuid
    FOR UPDATE
  `);

  // Step 3: Rank 7 Ticket Lock
  const ticketRes: any = await tx.execute(sql`
    SELECT * FROM kitchen_tickets
    WHERE tenant_id = ${tenantId}::uuid
      AND outlet_id = ${outletId}::uuid
      AND id = ${ticketId}::uuid
    FOR UPDATE
  `);
  const ticket = (ticketRes.rows || ticketRes)[0];

  // Step 4: Rank 8 Item Lock
  const itemRes: any = await tx.execute(sql`
    SELECT * FROM kitchen_ticket_items
    WHERE tenant_id = ${tenantId}::uuid
      AND ticket_id = ${ticketId}::uuid
      AND id = ${ticketItemId}::uuid
    FOR UPDATE
  `);
  const item = (itemRes.rows || itemRes)[0];
  if (!item) {
    throw new DomainError('ticket_item_not_found', 'Ticket item not found', 404);
  }

  // Handed over check: SP-20.3 strictly rejects cancellation after handover
  if (item.status === 'HandedOver' || item.awaiting_fulfillment_quantity === 0) {
    throw new DomainError(
      'item_already_handed_over',
      'Cannot cancel item: already handed over to guest or completely fulfilled',
      409,
    );
  }

  if (cancelQuantity > item.awaiting_fulfillment_quantity) {
    throw new DomainError(
      'cancellation_exceeds_awaiting',
      `Cannot cancel ${cancelQuantity} units; only ${item.awaiting_fulfillment_quantity} awaiting fulfillment`,
      409,
    );
  }

  let wasteRecordId: string | null = null;
  const currentStage = item.status; // 'New' | 'Preparing' | 'Ready'

  // Food waste record for Preparing or Ready
  if (currentStage === 'Preparing' || currentStage === 'Ready') {
    const validReason = wasteReasonCode || 'MISTAKE';
    const wasteStage = currentStage === 'Preparing' ? 'PREPARING' : 'READY';

    const wasteRes: any = await tx.execute(sql`
      INSERT INTO kitchen_waste_records (
        tenant_id, outlet_id, order_id, ticket_id,
        order_line_id, ticket_item_id, wasted_quantity,
        waste_stage, waste_reason_code, reported_by_staff_id,
        approved_by_staff_id, created_at
      ) VALUES (
        ${tenantId}::uuid, ${outletId}::uuid, ${preLookup.order_id}::uuid, ${ticketId}::uuid,
        ${item.order_line_id}::uuid, ${item.id}::uuid, ${cancelQuantity},
        ${wasteStage}, ${validReason}, ${actorStaffId}::uuid,
        ${supervisorStaffId ? sql`${supervisorStaffId}::uuid` : null}, NOW()
      )
      RETURNING id
    `);
    wasteRecordId = (wasteRes.rows || wasteRes)[0].id;
  }

  // Mutate item quantities adhering to conservation law
  const newCancelledQty = item.cancelled_quantity + cancelQuantity;
  const newAwaitingQty = item.awaiting_fulfillment_quantity - cancelQuantity;
  const newPreparedQty = Math.min(item.prepared_quantity, newAwaitingQty);
  let newItemStatus = item.status;

  if (newAwaitingQty === 0) {
    newItemStatus = item.handed_over_quantity > 0 ? 'HandedOver' : 'Cancelled';
  }

  await tx.execute(sql`
    UPDATE kitchen_ticket_items
    SET cancelled_quantity = ${newCancelledQty},
        awaiting_fulfillment_quantity = ${newAwaitingQty},
        prepared_quantity = ${newPreparedQty},
        status = ${newItemStatus},
        updated_at = NOW()
    WHERE id = ${item.id}::uuid
  `);

  // Mutate ticket status based on aggregate item states
  const allItemsRes: any = await tx.execute(sql`
    SELECT status, awaiting_fulfillment_quantity, handed_over_quantity FROM kitchen_ticket_items
    WHERE ticket_id = ${ticketId}::uuid
  `);
  const allItems = allItemsRes.rows || allItemsRes;

  const totalAwaiting = allItems.reduce((acc: number, cur: any) => acc + cur.awaiting_fulfillment_quantity, 0);
  const totalHandedOver = allItems.reduce((acc: number, cur: any) => acc + cur.handed_over_quantity, 0);

  let newTicketStatus = ticket.status;
  let terminalAt = ticket.terminal_at;

  if (totalAwaiting === 0) {
    if (totalHandedOver > 0) {
      newTicketStatus = 'HandedOver';
      terminalAt = terminalAt || new Date().toISOString();
    } else {
      newTicketStatus = 'Cancelled';
      terminalAt = terminalAt || new Date().toISOString();
    }
  }

  await tx.execute(sql`
    UPDATE kitchen_tickets
    SET status = ${newTicketStatus},
        terminal_at = ${terminalAt ? sql`${terminalAt}::timestamptz` : null},
        last_actor_staff_id = ${actorStaffId}::uuid,
        updated_at = NOW()
    WHERE id = ${ticketId}::uuid
  `);

  // Advance cursor at Rank 9
  const cursorRes: any = await tx.execute(sql`
    INSERT INTO kitchen_station_event_cursors (
      tenant_id, outlet_id, station_id, last_sequence, updated_at
    ) VALUES (
      ${tenantId}::uuid, ${outletId}::uuid, ${preLookup.station_id}::uuid, 1, clock_timestamp()
    )
    ON CONFLICT (tenant_id, outlet_id, station_id)
    DO UPDATE SET
      last_sequence = kitchen_station_event_cursors.last_sequence + 1,
      updated_at = clock_timestamp()
    RETURNING last_sequence
  `);
  const nextSeq = (cursorRes.rows || cursorRes)[0].last_sequence;

  await tx.execute(sql`
    INSERT INTO kitchen_ticket_events (
      tenant_id, outlet_id, station_id, ticket_id,
      station_sequence, event_type, from_status, to_status,
      actor_staff_id, notes, payload, created_at
    ) VALUES (
      ${tenantId}::uuid, ${outletId}::uuid, ${preLookup.station_id}::uuid, ${ticketId}::uuid,
      ${nextSeq}, 'ITEM_CANCELLED', ${item.status}, ${newItemStatus},
      ${actorStaffId}::uuid, ${`Cancelled ${cancelQuantity} item(s)`},
      ${JSON.stringify({ ticketItemId, cancelQuantity, wasteRecordId, wasteStage: currentStage })}::jsonb,
      clock_timestamp()
    )
  `);

  // Check derived order completion/cancellation
  await deriveOrderCompletionAtomic(tx, {
    tenantId,
    outletId,
    orderId: preLookup.order_id,
    actorStaffId,
  });

  const updatedTicket = await getKitchenTicketByIdAtomic(tx, tenantId, outletId, ticketId);
  return { ticket: updatedTicket, wasteRecordId };
}

/**
 * Log physical kitchen food waste independently of commercial order cancellation.
 * Supports culinary re-cooks and re-fires where physical waste exceeds ordered quantity.
 */
export async function logKitchenWasteOperation(
  tx: any,
  params: {
    tenantId: string;
    outletId: string;
    orderId: string;
    ticketId: string;
    orderLineId: string;
    ticketItemId?: string | undefined;
    wastedQuantity: number;
    wasteStage: 'PREPARING' | 'READY';
    wasteReasonCode: string;
    actorStaffId: string;
    supervisorStaffId?: string | undefined;
  },
): Promise<KitchenWasteRecordView> {
  const {
    tenantId,
    outletId,
    orderId,
    ticketId,
    orderLineId,
    ticketItemId,
    wastedQuantity,
    wasteStage,
    wasteReasonCode,
    actorStaffId,
    supervisorStaffId,
  } = params;

  if (!wastedQuantity || wastedQuantity <= 0 || !Number.isInteger(wastedQuantity)) {
    throw new DomainError('invalid_waste_quantity', 'Wasted quantity must be a positive integer', 400);
  }

  if (wasteStage !== 'PREPARING' && wasteStage !== 'READY') {
    throw new DomainError('invalid_waste_stage', "Waste stage must be 'PREPARING' or 'READY'", 400);
  }

  const res: any = await tx.execute(sql`
    INSERT INTO kitchen_waste_records (
      tenant_id, outlet_id, order_id, ticket_id,
      order_line_id, ticket_item_id, wasted_quantity,
      waste_stage, waste_reason_code, reported_by_staff_id,
      approved_by_staff_id, created_at
    ) VALUES (
      ${tenantId}::uuid, ${outletId}::uuid, ${orderId}::uuid, ${ticketId}::uuid,
      ${orderLineId}::uuid, ${ticketItemId ? sql`${ticketItemId}::uuid` : null},
      ${wastedQuantity}, ${wasteStage}, ${wasteReasonCode || 'MISTAKE'},
      ${actorStaffId}::uuid, ${supervisorStaffId ? sql`${supervisorStaffId}::uuid` : null}, NOW()
    )
    RETURNING *
  `);
  const row = (res.rows || res)[0];

  return {
    id: row.id,
    tenantId: row.tenant_id,
    outletId: row.outlet_id,
    orderId: row.order_id,
    ticketId: row.ticket_id,
    orderLineId: row.order_line_id,
    ticketItemId: row.ticket_item_id,
    wastedQuantity: row.wasted_quantity,
    wasteStage: row.waste_stage,
    wasteReasonCode: row.waste_reason_code,
    reportedByStaffId: row.reported_by_staff_id,
    approvedByStaffId: row.approved_by_staff_id,
    createdAt: row.created_at?.toISOString?.() || String(row.created_at),
  };
}

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * Stage 5: Handover & Derived Order Completion
 * ─────────────────────────────────────────────────────────────────────────────
 */

const EXPEDITER_HANDOVER_AUTHORIZED_ROLES = new Set([
  'RestaurantManager',
  'ShiftSupervisor',
  'BusinessOwner',
]);

function isAuthorizedHandoverRole(params: {
  tenantId: string;
  outletId: string;
  actorTenantId?: string | undefined;
  actorRole: string;
  actorRoles?: string[] | undefined;
  dynamicRoleAssignments?:
  | Array<{
    roleName: string;
    isSystemTemplate: boolean;
    outletId: string | null;
  }>
  | undefined;
}): boolean {
  const { tenantId, outletId, actorTenantId, actorRole, actorRoles, dynamicRoleAssignments } = params;

  if (actorTenantId !== undefined && actorTenantId !== tenantId) {
    return false;
  }

  if (EXPEDITER_HANDOVER_AUTHORIZED_ROLES.has(actorRole)) {
    return true;
  }

  if (Array.isArray(dynamicRoleAssignments)) {
    const matchedAssignment = dynamicRoleAssignments.some((assignment) => {
      if (assignment.outletId !== null && assignment.outletId !== outletId) {
        return false;
      }
      if (assignment.roleName === 'BusinessOwner' || assignment.roleName === 'Business Owner') {
        return assignment.isSystemTemplate === true;
      }
      return EXPEDITER_HANDOVER_AUTHORIZED_ROLES.has(assignment.roleName);
    });
    if (matchedAssignment) {
      return true;
    }
  }

  if (Array.isArray(actorRoles)) {
    return actorRoles.some(
      (roleName) =>
        EXPEDITER_HANDOVER_AUTHORIZED_ROLES.has(roleName) || roleName === 'Business Owner',
    );
  }

  return false;
}

export const SEAT_DELIVERY_RECEIVE_PERMISSION = 'seat_delivery.receive';

/**
 * Checks whether a staff user is authorized to receive Cinema SeatDelivery handovers
 * in the given outlet via dynamic RBAC.
 * Requires explicit `seat_delivery.receive` permission on an active, outlet-scoped
 * (or tenant-wide) role assignment. Manager roles alone do NOT grant recipient eligibility.
 */
async function hasSeatDeliveryRoleInOutlet(
  tx: any,
  tenantId: string,
  outletId: string,
  staffUserId: string,
  _legacyRole: string,
): Promise<{ authorized: boolean; roles: string[] }> {
  const regRes: any = await tx.execute(sql`SELECT to_regclass('staff_role_assignments') AS reg`);
  const hasDynamicRbac = Boolean((regRes.rows || regRes)[0]?.reg);
  if (!hasDynamicRbac) {
    return { authorized: false, roles: [] };
  }

  const dynRes: any = await tx.execute(sql`
    SELECT DISTINCT
      rt.role_name AS name
    FROM staff_role_assignments sra
    JOIN role_templates rt
      ON rt.id = sra.role_template_id
     AND rt.tenant_id = sra.tenant_id
    JOIN role_permissions rp
      ON rp.tenant_id = sra.tenant_id
     AND rp.role_template_id = sra.role_template_id
     AND rp.permission_id = ${SEAT_DELIVERY_RECEIVE_PERMISSION}
    WHERE sra.tenant_id = ${tenantId}::uuid
      AND sra.staff_user_id = ${staffUserId}::uuid
      AND sra.status = 'active'
      AND sra.revoked_at IS NULL
      AND rt.is_enabled = true
      AND (sra.outlet_id IS NULL OR sra.outlet_id = ${outletId}::uuid)
  `);
  const dynRows = dynRes.rows || dynRes;
  const roles = dynRows.map((r: any) => String(r.name));
  return { authorized: roles.length > 0, roles };
}

/**
 * Lists active, outlet-assigned staff eligible for Cinema SeatDelivery in the target outlet.
 * Never exposes PIN hashes, salts, emails, or lockout metadata.
 */
export async function listOutletDeliveryStaffOperation(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
): Promise<OutletDeliveryStaffMember[]> {
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidRegex.test(outletId)) {
    throw new DomainError('invalid_identifier', 'Outlet ID must be a valid UUID', 400);
  }

  const usersRes: any = await tx.execute(sql`
    SELECT su.id, su.name, su.role
    FROM staff_users su
    JOIN staff_outlet_assignments soa
      ON soa.tenant_id = su.tenant_id
     AND soa.staff_user_id = su.id
    WHERE su.tenant_id = ${principal.tenantId}::uuid
      AND soa.outlet_id = ${outletId}::uuid
      AND su.is_active = true
    ORDER BY su.name ASC
  `);
  const users = usersRes.rows || usersRes;
  const eligible: OutletDeliveryStaffMember[] = [];

  for (const u of users) {
    const { authorized, roles } = await hasSeatDeliveryRoleInOutlet(
      tx,
      principal.tenantId,
      outletId,
      u.id,
      String(u.role ?? ''),
    );
    if (authorized) {
      eligible.push({
        id: u.id,
        name: u.name,
        role: roles[0] || String(u.role ?? 'Staff'),
        roles,
      });
    }
  }

  return eligible;
}

/**
 * Validates and assigns a SeatDelivery recipient during KDS handover without requiring
 * the recipient's PIN. Manager assignment does NOT imply acceptance; the assigned runner
 * must independently accept custody via their own authenticated session.
 */
async function processSeatDeliveryHandoverRecipient(
  tx: any,
  params: {
    tenantId: string;
    outletId: string;
    orderId: string;
    actorStaffId: string;
    receivingStaffId?: string | undefined;
    receivingStaffPin?: string | undefined;
  },
): Promise<{
  isSeatDelivery: boolean;
  isFirstAssignment: boolean;
  recipientMetadata: Record<string, unknown> | null;
}> {
  const { tenantId, outletId, orderId, actorStaffId, receivingStaffId } = params;

  const colRes: any = await tx.execute(sql`
    SELECT
      COUNT(*) FILTER (WHERE attname = 'fulfillment_mode')::int AS has_fm,
      COUNT(*) FILTER (WHERE attname = 'assigned_delivery_staff_id')::int AS has_ads
    FROM pg_attribute
    WHERE attrelid = 'orders'::regclass
      AND attname IN ('fulfillment_mode', 'assigned_delivery_staff_id')
      AND NOT attisdropped
  `);
  const colRow = (colRes.rows || colRes)[0];
  const hasFulfillmentMode = Number(colRow?.has_fm ?? 0) === 1;
  const hasAssignedDeliveryCol = Number(colRow?.has_ads ?? 0) === 1;

  const orderRes: any = await tx.execute(sql`
    SELECT id
      ${hasFulfillmentMode ? sql`, fulfillment_mode` : sql``}
      ${hasAssignedDeliveryCol ? sql`, assigned_delivery_staff_id` : sql``}
    FROM orders
    WHERE tenant_id = ${tenantId}::uuid AND id = ${orderId}::uuid
    FOR UPDATE
  `);
  const order = (orderRes.rows || orderRes)[0];
  if (!order) {
    throw new DomainError('order_not_found', 'Order not found', 404);
  }

  if (!hasFulfillmentMode || order.fulfillment_mode !== 'SeatDelivery') {
    return { isSeatDelivery: false, isFirstAssignment: false, recipientMetadata: null };
  }

  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!receivingStaffId || !uuidRegex.test(receivingStaffId)) {
    throw new DomainError(
      'receiving_staff_required',
      'Eligible delivery employee selection is required for SeatDelivery handover',
      400,
    );
  }

  const staffRes: any = await tx.execute(sql`
    SELECT id, name, role, is_active
    FROM staff_users
    WHERE tenant_id = ${tenantId}::uuid
      AND id = ${receivingStaffId}::uuid
    LIMIT 1
  `);
  const staffRow = (staffRes.rows || staffRes)[0];
  if (!staffRow) {
    throw new DomainError('staff_user_not_found', 'Selected delivery employee not found', 404);
  }
  if (!staffRow.is_active) {
    throw new DomainError('staff_user_inactive', 'Selected delivery employee account is inactive', 403);
  }

  const outletAssignRes: any = await tx.execute(sql`
    SELECT 1 FROM staff_outlet_assignments
    WHERE tenant_id = ${tenantId}::uuid
      AND staff_user_id = ${receivingStaffId}::uuid
      AND outlet_id = ${outletId}::uuid
    LIMIT 1
  `);
  if ((outletAssignRes.rows || outletAssignRes).length === 0) {
    throw new DomainError(
      'outlet_access_denied',
      'Selected delivery employee is not assigned to this outlet',
      403,
    );
  }

  const roleCheck = await hasSeatDeliveryRoleInOutlet(
    tx,
    tenantId,
    outletId,
    receivingStaffId,
    String(staffRow.role ?? ''),
  );
  if (!roleCheck.authorized) {
    throw new DomainError(
      'seat_delivery_unauthorized',
      'Selected employee does not hold seat_delivery.receive permission for Cinema SeatDelivery',
      403,
    );
  }

  const assignedAt = new Date().toISOString();
  let isFirstAssignment = false;
  if (hasAssignedDeliveryCol) {
    if (order.assigned_delivery_staff_id && order.assigned_delivery_staff_id !== receivingStaffId) {
      throw new DomainError(
        'delivery_staff_mismatch',
        'Order is already assigned to another delivery employee; authorized manager reassignment is required',
        409,
      );
    }

    if (!order.assigned_delivery_staff_id) {
      const assignUpdRes: any = await tx.execute(sql`
        UPDATE orders
        SET assigned_delivery_staff_id = ${receivingStaffId}::uuid
        WHERE tenant_id = ${tenantId}::uuid
          AND outlet_id = ${outletId}::uuid
          AND id = ${orderId}::uuid
          AND assigned_delivery_staff_id IS NULL
        RETURNING assigned_delivery_staff_id
      `);
      isFirstAssignment = (assignUpdRes.rows || assignUpdRes).length > 0;
      if (isFirstAssignment) {
        await tx.execute(sql`
          INSERT INTO "order_events" (
            "tenant_id", "outlet_id", "order_id",
            "actor_staff_id", "event_type", "recipient_staff_id",
            "notes", "payload", "created_at"
          ) VALUES (
            ${tenantId}::uuid, ${outletId}::uuid, ${orderId}::uuid,
            ${actorStaffId}::uuid, 'DELIVERY_ASSIGNED', ${receivingStaffId}::uuid,
            'Cinema SeatDelivery order assigned to delivery employee',
            ${JSON.stringify({
              orderId,
              outletId,
              actorStaffId,
              assignedDeliveryStaffId: receivingStaffId,
              receivingStaffName: staffRow.name ?? null,
              receivingStaffRole: roleCheck.roles[0] ?? staffRow.role ?? null,
              assignmentState: 'AWAITING_ACCEPTANCE',
              assignedAt,
            })}::jsonb,
            clock_timestamp()
          )
        `);
      }
    }
  }

  return {
    isSeatDelivery: true,
    isFirstAssignment,
    recipientMetadata: {
      orderId,
      outletId,
      assignedByStaffId: actorStaffId,
      handoverActorStaffId: actorStaffId,
      receivingStaffId: staffRow.id,
      assignedDeliveryStaffId: staffRow.id,
      receivingStaffName: staffRow.name ?? null,
      receivingStaffRole: roleCheck.roles[0] ?? staffRow.role ?? null,
      assignmentState: 'AWAITING_ACCEPTANCE',
      assignedAt,
    },
  };
}

/**
 * Handover individual ticket item to guest or runner.
 * Enforces SP-20.2 handover authority (EXPEDITER_CONTROLLED vs STATION_DIRECT).
 */
export async function handoverKitchenTicketItemOperation(
  tx: any,
  params: {
    tenantId: string;
    outletId: string;
    ticketId: string;
    ticketItemId: string;
    handoverQuantity: number;
    actorStaffId: string;
    receivingStaffId?: string | undefined;
    receivingStaffPin?: string | undefined;
    actorTenantId?: string | undefined;
    actorRole: string;
    actorRoles?: string[] | undefined;
    dynamicRoleAssignments?:
    | Array<{
      roleName: string;
      isSystemTemplate: boolean;
      outletId: string | null;
    }>
    | undefined;
  },
): Promise<KitchenTicketView> {
  const {
    tenantId,
    outletId,
    ticketId,
    ticketItemId,
    handoverQuantity,
    actorStaffId,
    receivingStaffId,
    receivingStaffPin,
    actorTenantId,
    actorRole,
    actorRoles,
    dynamicRoleAssignments,
  } = params;

  if (!handoverQuantity || handoverQuantity <= 0 || !Number.isInteger(handoverQuantity)) {
    throw new DomainError('invalid_quantity', 'Handover quantity must be a positive integer', 400);
  }

  // Check outlet handover mode
  const outRes: any = await tx.execute(sql`
    SELECT kds_handover_mode FROM outlets
    WHERE tenant_id = ${tenantId}::uuid AND id = ${outletId}::uuid
  `);
  const handoverMode = (outRes.rows || outRes)[0]?.kds_handover_mode || 'EXPEDITER_CONTROLLED';

  // Step 1: Pre-lookup
  const preLookupRes: any = await tx.execute(sql`
    SELECT kt.order_id, kt.station_id, ks.station_type
    FROM kitchen_tickets kt
    JOIN kitchen_stations ks ON ks.id = kt.station_id
    WHERE kt.tenant_id = ${tenantId}::uuid
      AND kt.outlet_id = ${outletId}::uuid
      AND kt.id = ${ticketId}::uuid
  `);
  const preLookup = (preLookupRes.rows || preLookupRes)[0];
  if (!preLookup) {
    throw new DomainError('ticket_not_found', 'Kitchen ticket not found', 404);
  }

  // Enforce Expediter vs Station Direct authority
  if (handoverMode === 'EXPEDITER_CONTROLLED') {
    const isAuthorizedRole = isAuthorizedHandoverRole({
      tenantId,
      outletId,
      actorTenantId,
      actorRole,
      actorRoles,
      dynamicRoleAssignments,
    });
    const isExpediterStation = preLookup.station_type === 'EXPEDITER';

    if (!isAuthorizedRole && !isExpediterStation) {
      throw new DomainError(
        'expediter_handover_required',
        'In EXPEDITER_CONTROLLED mode, items must be handed over by Expediter station or Manager/Supervisor',
        403,
      );
    }
  }

  // Step 2: Rank 4 Order Lock + SeatDelivery recipient validation
  const { recipientMetadata } = await processSeatDeliveryHandoverRecipient(tx, {
    tenantId,
    outletId,
    orderId: preLookup.order_id,
    actorStaffId,
    receivingStaffId,
    receivingStaffPin,
  });

  // Step 3: Rank 7 Ticket Lock
  const ticketRes: any = await tx.execute(sql`
    SELECT * FROM kitchen_tickets
    WHERE tenant_id = ${tenantId}::uuid
      AND outlet_id = ${outletId}::uuid
      AND id = ${ticketId}::uuid
    FOR UPDATE
  `);
  const ticket = (ticketRes.rows || ticketRes)[0];

  // Step 4: Rank 8 Item Lock
  const itemRes: any = await tx.execute(sql`
    SELECT * FROM kitchen_ticket_items
    WHERE tenant_id = ${tenantId}::uuid
      AND ticket_id = ${ticketId}::uuid
      AND id = ${ticketItemId}::uuid
    FOR UPDATE
  `);
  const item = (itemRes.rows || itemRes)[0];
  if (!item) {
    throw new DomainError('ticket_item_not_found', 'Ticket item not found', 404);
  }

  if (handoverQuantity > item.awaiting_fulfillment_quantity) {
    throw new DomainError(
      'handover_exceeds_awaiting',
      `Cannot handover ${handoverQuantity} units; only ${item.awaiting_fulfillment_quantity} awaiting fulfillment`,
      409,
    );
  }

  // Mutate item quantities
  const newHandedOverQty = item.handed_over_quantity + handoverQuantity;
  const newAwaitingQty = item.awaiting_fulfillment_quantity - handoverQuantity;
  const newPreparedQty = Math.min(item.prepared_quantity, newAwaitingQty);
  let newItemStatus = item.status;

  if (newAwaitingQty === 0) {
    newItemStatus = 'HandedOver';
  }

  await tx.execute(sql`
    UPDATE kitchen_ticket_items
    SET handed_over_quantity = ${newHandedOverQty},
        awaiting_fulfillment_quantity = ${newAwaitingQty},
        prepared_quantity = ${newPreparedQty},
        status = ${newItemStatus},
        updated_at = NOW()
    WHERE id = ${item.id}::uuid
  `);

  // Mutate ticket status based on aggregate item states
  const allItemsRes: any = await tx.execute(sql`
    SELECT status, awaiting_fulfillment_quantity, handed_over_quantity FROM kitchen_ticket_items
    WHERE ticket_id = ${ticketId}::uuid
  `);
  const allItems = allItemsRes.rows || allItemsRes;

  const totalAwaiting = allItems.reduce((acc: number, cur: any) => acc + cur.awaiting_fulfillment_quantity, 0);
  let newTicketStatus = ticket.status;
  let handedOverAt = ticket.handed_over_at;
  let terminalAt = ticket.terminal_at;

  if (totalAwaiting === 0) {
    newTicketStatus = 'HandedOver';
    handedOverAt = handedOverAt || new Date().toISOString();
    terminalAt = terminalAt || new Date().toISOString();
  }

  await tx.execute(sql`
    UPDATE kitchen_tickets
    SET status = ${newTicketStatus},
        handed_over_at = ${handedOverAt ? sql`${handedOverAt}::timestamptz` : null},
        terminal_at = ${terminalAt ? sql`${terminalAt}::timestamptz` : null},
        last_actor_staff_id = ${actorStaffId}::uuid,
        updated_at = NOW()
    WHERE id = ${ticketId}::uuid
  `);

  // Advance cursor at Rank 9
  const cursorRes: any = await tx.execute(sql`
    INSERT INTO kitchen_station_event_cursors (
      tenant_id, outlet_id, station_id, last_sequence, updated_at
    ) VALUES (
      ${tenantId}::uuid, ${outletId}::uuid, ${preLookup.station_id}::uuid, 1, clock_timestamp()
    )
    ON CONFLICT (tenant_id, outlet_id, station_id)
    DO UPDATE SET
      last_sequence = kitchen_station_event_cursors.last_sequence + 1,
      updated_at = clock_timestamp()
    RETURNING last_sequence
  `);
  const nextSeq = (cursorRes.rows || cursorRes)[0].last_sequence;

  await tx.execute(sql`
    INSERT INTO kitchen_ticket_events (
      tenant_id, outlet_id, station_id, ticket_id,
      station_sequence, event_type, from_status, to_status,
      actor_staff_id, notes, payload, created_at
    ) VALUES (
      ${tenantId}::uuid, ${outletId}::uuid, ${preLookup.station_id}::uuid, ${ticketId}::uuid,
      ${nextSeq}, 'STATUS_CHANGED', ${item.status}, ${newItemStatus},
      ${actorStaffId}::uuid, ${`Handed over ${handoverQuantity} item(s)`},
      ${JSON.stringify({
    ticketItemId,
    handoverQuantity,
    newTicketStatus,
    ...(recipientMetadata ?? {}),
  })}::jsonb,
      clock_timestamp()
    )
  `);

  // Check derived order completion!
  await deriveOrderCompletionAtomic(tx, {
    tenantId,
    outletId,
    orderId: preLookup.order_id,
    actorStaffId,
  });

  return getKitchenTicketByIdAtomic(tx, tenantId, outletId, ticketId);
}

/**
 * Handover entire kitchen ticket.
 */
export async function handoverKitchenTicketOperation(
  tx: any,
  params: {
    tenantId: string;
    outletId: string;
    ticketId: string;
    actorStaffId: string;
    receivingStaffId?: string | undefined;
    receivingStaffPin?: string | undefined;
    actorTenantId?: string | undefined;
    actorRole: string;
    actorRoles?: string[] | undefined;
    dynamicRoleAssignments?:
    | Array<{
      roleName: string;
      isSystemTemplate: boolean;
      outletId: string | null;
    }>
    | undefined;
  },
): Promise<KitchenTicketView> {
  const {
    tenantId,
    outletId,
    ticketId,
    actorStaffId,
    receivingStaffId,
    receivingStaffPin,
    actorTenantId,
    actorRole,
    actorRoles,
    dynamicRoleAssignments,
  } = params;

  // Step 1: Pre-lookup
  const preLookupRes: any = await tx.execute(sql`
    SELECT kt.order_id, kt.station_id, ks.station_type
    FROM kitchen_tickets kt
    JOIN kitchen_stations ks ON ks.id = kt.station_id
    WHERE kt.tenant_id = ${tenantId}::uuid
      AND kt.outlet_id = ${outletId}::uuid
      AND kt.id = ${ticketId}::uuid
  `);
  const preLookup = (preLookupRes.rows || preLookupRes)[0];
  if (!preLookup) {
    throw new DomainError('ticket_not_found', 'Kitchen ticket not found', 404);
  }

  // Check outlet handover mode
  const outRes: any = await tx.execute(sql`
    SELECT kds_handover_mode FROM outlets
    WHERE tenant_id = ${tenantId}::uuid AND id = ${outletId}::uuid
  `);
  const handoverMode = (outRes.rows || outRes)[0]?.kds_handover_mode || 'EXPEDITER_CONTROLLED';

  if (handoverMode === 'EXPEDITER_CONTROLLED') {
    const isAuthorizedRole = isAuthorizedHandoverRole({
      tenantId,
      outletId,
      actorTenantId,
      actorRole,
      actorRoles,
      dynamicRoleAssignments,
    });
    const isExpediterStation = preLookup.station_type === 'EXPEDITER';

    if (!isAuthorizedRole && !isExpediterStation) {
      throw new DomainError(
        'expediter_handover_required',
        'In EXPEDITER_CONTROLLED mode, items must be handed over by Expediter station or Manager/Supervisor',
        403,
      );
    }
  }

  // Step 2: Rank 4 Order Lock + SeatDelivery recipient validation
  const { recipientMetadata } = await processSeatDeliveryHandoverRecipient(tx, {
    tenantId,
    outletId,
    orderId: preLookup.order_id,
    actorStaffId,
    receivingStaffId,
    receivingStaffPin,
  });

  // Step 3: Rank 7 Ticket Lock
  const ticketRes: any = await tx.execute(sql`
    SELECT * FROM kitchen_tickets
    WHERE tenant_id = ${tenantId}::uuid
      AND outlet_id = ${outletId}::uuid
      AND id = ${ticketId}::uuid
    FOR UPDATE
  `);
  const ticket = (ticketRes.rows || ticketRes)[0];

  if (ticket.status === 'HandedOver' || ticket.status === 'Cancelled') {
    throw new DomainError('invalid_ticket_transition', `Ticket is already terminal (${ticket.status})`, 409);
  }

  // Step 4: Rank 8 Items Lock (sorted by id ASC)
  const itemsRes: any = await tx.execute(sql`
    SELECT * FROM kitchen_ticket_items
    WHERE tenant_id = ${tenantId}::uuid AND ticket_id = ${ticketId}::uuid
    ORDER BY id ASC
    FOR UPDATE
  `);
  const items = itemsRes.rows || itemsRes;

  const handedOverSummary = items
    .filter((i: any) => i.awaiting_fulfillment_quantity > 0)
    .map((i: any) => ({ ticketItemId: i.id, handoverQuantity: i.awaiting_fulfillment_quantity }));
  const totalHandoverQuantity = handedOverSummary.reduce((acc: number, cur: any) => acc + cur.handoverQuantity, 0);

  for (const item of items) {
    if (item.awaiting_fulfillment_quantity > 0) {
      const addedHandover = item.awaiting_fulfillment_quantity;
      await tx.execute(sql`
        UPDATE kitchen_ticket_items
        SET handed_over_quantity = handed_over_quantity + ${addedHandover},
            awaiting_fulfillment_quantity = 0,
            prepared_quantity = 0,
            status = 'HandedOver',
            updated_at = NOW()
        WHERE id = ${item.id}::uuid
      `);
    }
  }

  // Mutate ticket
  await tx.execute(sql`
    UPDATE kitchen_tickets
    SET status = 'HandedOver',
        handed_over_at = COALESCE(handed_over_at, NOW()),
        terminal_at = COALESCE(terminal_at, NOW()),
        last_actor_staff_id = ${actorStaffId}::uuid,
        updated_at = NOW()
    WHERE id = ${ticketId}::uuid
  `);

  // Step 5: Advance cursor at Rank 9
  const cursorRes: any = await tx.execute(sql`
    INSERT INTO kitchen_station_event_cursors (
      tenant_id, outlet_id, station_id, last_sequence, updated_at
    ) VALUES (
      ${tenantId}::uuid, ${outletId}::uuid, ${preLookup.station_id}::uuid, 1, clock_timestamp()
    )
    ON CONFLICT (tenant_id, outlet_id, station_id)
    DO UPDATE SET
      last_sequence = kitchen_station_event_cursors.last_sequence + 1,
      updated_at = clock_timestamp()
    RETURNING last_sequence
  `);
  const nextSeq = (cursorRes.rows || cursorRes)[0].last_sequence;

  await tx.execute(sql`
    INSERT INTO kitchen_ticket_events (
      tenant_id, outlet_id, station_id, ticket_id,
      station_sequence, event_type, from_status, to_status,
      actor_staff_id, notes, payload, created_at
    ) VALUES (
      ${tenantId}::uuid, ${outletId}::uuid, ${preLookup.station_id}::uuid, ${ticketId}::uuid,
      ${nextSeq}, 'STATUS_CHANGED', ${ticket.status}, 'HandedOver',
      ${actorStaffId}::uuid, 'Entire ticket handed over',
      ${JSON.stringify({
    fromStatus: ticket.status,
    toStatus: 'HandedOver',
    handoverQuantity: totalHandoverQuantity,
    handedOverItems: handedOverSummary,
    ...(recipientMetadata ?? {}),
  })}::jsonb,
      clock_timestamp()
    )
  `);

  // Check derived order completion!
  await deriveOrderCompletionAtomic(tx, {
    tenantId,
    outletId,
    orderId: preLookup.order_id,
    actorStaffId,
  });

  return getKitchenTicketByIdAtomic(tx, tenantId, outletId, ticketId);
}

/**
 * Derived Order Completion:
 *
 * Evaluates whether an order's kitchen fulfillment has finished.
 * Rules:
 * - Order is Completed when sum(Q_handed_over) > 0 AND sum(Q_awaiting) == 0.
 * - If sum(Q_handed_over) == 0 AND sum(Q_cancelled) == sum(Q_ordered) (all items wasted/cancelled):
 *     Order derives CANCELLED, NEVER Completed!
 */
export async function deriveOrderCompletionAtomic(
  tx: any,
  params: {
    tenantId: string;
    outletId: string;
    orderId: string;
    actorStaffId?: string;
  },
): Promise<{ orderId: string; status: string }> {
  const { tenantId, orderId } = params;

  // Aggregate quantities across ALL tickets for this order
  const aggRes: any = await tx.execute(sql`
    SELECT 
      COALESCE(SUM(kti.ordered_quantity), 0) AS total_ordered,
      COALESCE(SUM(kti.handed_over_quantity), 0) AS total_handed_over,
      COALESCE(SUM(kti.cancelled_quantity), 0) AS total_cancelled,
      COALESCE(SUM(kti.awaiting_fulfillment_quantity), 0) AS total_awaiting
    FROM kitchen_tickets kt
    JOIN kitchen_ticket_items kti ON kti.ticket_id = kt.id
    WHERE kt.tenant_id = ${tenantId}::uuid
      AND kt.order_id = ${orderId}::uuid
  `);
  const agg = (aggRes.rows || aggRes)[0];
  const totalOrdered = Number(agg.total_ordered);
  const totalHandedOver = Number(agg.total_handed_over);
  const totalCancelled = Number(agg.total_cancelled);
  const totalAwaiting = Number(agg.total_awaiting);

  if (totalOrdered === 0) {
    return { orderId, status: 'Released' };
  }

  if (totalAwaiting === 0) {
    if (totalHandedOver > 0) {
      // Check if order is cinema SeatDelivery: kitchen HandedOver means handed to runner, NOT delivered to seat.
      const fmColRes: any = await tx.execute(sql`
        SELECT COUNT(*)::int AS cnt
        FROM pg_attribute
        WHERE attrelid = 'orders'::regclass
          AND attname = 'fulfillment_mode'
          AND NOT attisdropped
      `);
      const hasFulfillmentMode = Number((fmColRes.rows || fmColRes)[0]?.cnt ?? 0) === 1;
      if (hasFulfillmentMode) {
        const orderFmRes: any = await tx.execute(sql`
          SELECT "fulfillment_mode"
          FROM "orders"
          WHERE "tenant_id" = ${tenantId}::uuid
            AND "id" = ${orderId}::uuid
        `);
        const fulfillmentMode = (orderFmRes.rows || orderFmRes)[0]?.fulfillment_mode ?? null;
        if (fulfillmentMode === 'SeatDelivery') {
          return { orderId, status: 'Released' };
        }
      }

      // Restaurant / non-SeatDelivery: Completed!
      await tx.execute(sql`
        UPDATE orders
        SET status = 'Completed',
            terminal_at = COALESCE(terminal_at, NOW())
        WHERE tenant_id = ${tenantId}::uuid
          AND id = ${orderId}::uuid
          AND status = 'Released'
      `);
      return { orderId, status: 'Completed' };
    } else if (totalCancelled === totalOrdered) {
      // All items were cancelled/wasted -> order cancelled, NEVER Completed
      await tx.execute(sql`
        UPDATE orders
        SET status = 'Cancelled',
            terminal_at = COALESCE(terminal_at, NOW())
        WHERE tenant_id = ${tenantId}::uuid
          AND id = ${orderId}::uuid
          AND status = 'Released'
      `);
      return { orderId, status: 'Cancelled' };
    }
  }

  return { orderId, status: 'Released' };
}

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * Query & Read Operations
 * ─────────────────────────────────────────────────────────────────────────────
 */

export async function getKitchenTicketByIdAtomic(
  tx: any,
  tenantId: string,
  outletId: string,
  ticketId: string,
): Promise<KitchenTicketView> {
  const cinemaColRes: any = await tx.execute(sql`
    SELECT
      COUNT(*) FILTER (WHERE attname IN ('screen_label', 'seat_number', 'fulfillment_mode'))::int AS cinema_cnt,
      COUNT(*) FILTER (WHERE attname = 'assigned_delivery_staff_id')::int AS assigned_cnt,
      COUNT(*) FILTER (WHERE attname = 'delivery_assignment_accepted_at')::int AS accepted_cnt
    FROM pg_attribute
    WHERE attrelid = 'orders'::regclass
      AND attname IN ('screen_label', 'seat_number', 'fulfillment_mode', 'assigned_delivery_staff_id', 'delivery_assignment_accepted_at')
      AND NOT attisdropped
  `);
  const colFlags = (cinemaColRes.rows || cinemaColRes)[0];
  const hasCinemaCols = Number(colFlags?.cinema_cnt ?? 0) === 3;
  const hasAssignedDeliveryCol = Number(colFlags?.assigned_cnt ?? 0) === 1;
  const hasAcceptedAtCol = Number(colFlags?.accepted_cnt ?? 0) === 1;

  const ticketRes: any = await tx.execute(sql`
    SELECT kt.*, ks.station_name, ks.station_code
      ${hasCinemaCols ? sql`, o.screen_label, o.seat_number, o.fulfillment_mode` : sql``}
      ${hasAssignedDeliveryCol ? sql`, o.assigned_delivery_staff_id` : sql``}
      ${hasAcceptedAtCol ? sql`, o.delivery_assignment_accepted_at` : sql``}
    FROM kitchen_tickets kt
    JOIN kitchen_stations ks ON ks.id = kt.station_id
    ${hasCinemaCols || hasAssignedDeliveryCol || hasAcceptedAtCol ? sql`LEFT JOIN orders o ON o.tenant_id = kt.tenant_id AND o.id = kt.order_id` : sql``}
    WHERE kt.tenant_id = ${tenantId}::uuid
      AND kt.outlet_id = ${outletId}::uuid
      AND kt.id = ${ticketId}::uuid
  `);
  const ticket = (ticketRes.rows || ticketRes)[0];
  if (!ticket) {
    throw new DomainError('ticket_not_found', 'Kitchen ticket not found', 404);
  }

  const itemsRes: any = await tx.execute(sql`
    SELECT * FROM kitchen_ticket_items
    WHERE tenant_id = ${tenantId}::uuid
      AND ticket_id = ${ticketId}::uuid
    ORDER BY id ASC
  `);
  const items = itemsRes.rows || itemsRes;

  return {
    id: ticket.id,
    tenantId: ticket.tenant_id,
    outletId: ticket.outlet_id,
    orderId: ticket.order_id,
    stationId: ticket.station_id,
    stationName: ticket.station_name,
    stationCode: ticket.station_code,
    ticketSequence: ticket.ticket_sequence,
    businessDate: String(ticket.business_date),
    status: ticket.status,
    prepStartedAt: ticket.prep_started_at ? new Date(ticket.prep_started_at).toISOString() : null,
    readyAt: ticket.ready_at ? new Date(ticket.ready_at).toISOString() : null,
    handedOverAt: ticket.handed_over_at ? new Date(ticket.handed_over_at).toISOString() : null,
    terminalAt: ticket.terminal_at ? new Date(ticket.terminal_at).toISOString() : null,
    lastActorStaffId: ticket.last_actor_staff_id,
    isRush: Boolean(ticket.is_rush),
    screenLabel: ticket.screen_label ?? null,
    seatNumber: ticket.seat_number ?? null,
    fulfillmentMode: ticket.fulfillment_mode ?? null,
    assignedDeliveryStaffId: ticket.assigned_delivery_staff_id ?? null,
    deliveryAssignmentAcceptedAt: ticket.delivery_assignment_accepted_at
      ? new Date(ticket.delivery_assignment_accepted_at).toISOString()
      : null,
    items: items.map((i: any) => ({
      id: i.id,
      tenantId: i.tenant_id,
      ticketId: i.ticket_id,
      orderLineId: i.order_line_id,
      itemName: i.item_name,
      notes: i.notes,
      modifiersSnapshot: Array.isArray(i.modifiers_snapshot)
        ? i.modifiers_snapshot
        : typeof i.modifiers_snapshot === 'string'
          ? JSON.parse(i.modifiers_snapshot)
          : [],
      status: i.status,
      orderedQuantity: i.ordered_quantity,
      preparedQuantity: i.prepared_quantity,
      handedOverQuantity: i.handed_over_quantity,
      cancelledQuantity: i.cancelled_quantity,
      awaitingFulfillmentQuantity: i.awaiting_fulfillment_quantity,
      createdAt: i.created_at?.toISOString?.() || String(i.created_at),
      updatedAt: i.updated_at?.toISOString?.() || String(i.updated_at),
    })),
    createdAt: ticket.created_at?.toISOString?.() || String(ticket.created_at),
    updatedAt: ticket.updated_at?.toISOString?.() || String(ticket.updated_at),
  };
}

export async function listKitchenTicketsOperation(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
  options?: {
    stationId?: string;
    status?: string;
    businessDate?: string;
  },
): Promise<KitchenTicketView[]> {
  const stationId = options?.stationId;
  const status = options?.status;
  const businessDate = options?.businessDate;

  const cinemaColRes: any = await tx.execute(sql`
    SELECT
      COUNT(*) FILTER (WHERE attname IN ('screen_label', 'seat_number', 'fulfillment_mode'))::int AS cinema_cnt,
      COUNT(*) FILTER (WHERE attname = 'assigned_delivery_staff_id')::int AS assigned_cnt,
      COUNT(*) FILTER (WHERE attname = 'delivery_assignment_accepted_at')::int AS accepted_cnt
    FROM pg_attribute
    WHERE attrelid = 'orders'::regclass
      AND attname IN ('screen_label', 'seat_number', 'fulfillment_mode', 'assigned_delivery_staff_id', 'delivery_assignment_accepted_at')
      AND NOT attisdropped
  `);
  const colFlags = (cinemaColRes.rows || cinemaColRes)[0];
  const hasCinemaCols = Number(colFlags?.cinema_cnt ?? 0) === 3;
  const hasAssignedDeliveryCol = Number(colFlags?.assigned_cnt ?? 0) === 1;
  const hasAcceptedAtCol = Number(colFlags?.accepted_cnt ?? 0) === 1;

  const ticketsRes: any = await tx.execute(sql`
    SELECT kt.*, ks.station_name, ks.station_code
      ${hasCinemaCols ? sql`, o.screen_label, o.seat_number, o.fulfillment_mode` : sql``}
      ${hasAssignedDeliveryCol ? sql`, o.assigned_delivery_staff_id` : sql``}
      ${hasAcceptedAtCol ? sql`, o.delivery_assignment_accepted_at` : sql``}
    FROM kitchen_tickets kt
    JOIN kitchen_stations ks ON ks.id = kt.station_id
    ${hasCinemaCols || hasAssignedDeliveryCol || hasAcceptedAtCol ? sql`LEFT JOIN orders o ON o.tenant_id = kt.tenant_id AND o.id = kt.order_id` : sql``}
    WHERE kt.tenant_id = ${principal.tenantId}::uuid
      AND kt.outlet_id = ${outletId}::uuid
      ${stationId ? sql`AND kt.station_id = ${stationId}::uuid` : sql``}
      ${status ? sql`AND kt.status = ${status}` : sql`AND kt.status NOT IN ('HandedOver', 'Cancelled')`}
      ${businessDate ? sql`AND kt.business_date = ${businessDate}::date` : sql``}
    ORDER BY kt.is_rush DESC, kt.created_at ASC
  `);
  const tickets = ticketsRes.rows || ticketsRes;
  if (!tickets || tickets.length === 0) {
    return [];
  }

  const ticketIds = tickets.map((t: any) => t.id);
  const itemsRes: any = await tx.execute(sql`
    SELECT * FROM kitchen_ticket_items
    WHERE tenant_id = ${principal.tenantId}::uuid
      AND ticket_id IN (${sql.join(ticketIds.map((id: string) => sql`${id}::uuid`), sql`, `)})
    ORDER BY id ASC
  `);
  const allItems = itemsRes.rows || itemsRes;

  const itemsByTicket = new Map<string, KitchenTicketItemView[]>();
  for (const i of allItems) {
    const list = itemsByTicket.get(i.ticket_id) || [];
    list.push({
      id: i.id,
      tenantId: i.tenant_id,
      ticketId: i.ticket_id,
      orderLineId: i.order_line_id,
      itemName: i.item_name,
      notes: i.notes,
      modifiersSnapshot: Array.isArray(i.modifiers_snapshot)
        ? i.modifiers_snapshot
        : typeof i.modifiers_snapshot === 'string'
          ? JSON.parse(i.modifiers_snapshot)
          : [],
      status: i.status,
      orderedQuantity: i.ordered_quantity,
      preparedQuantity: i.prepared_quantity,
      handedOverQuantity: i.handed_over_quantity,
      cancelledQuantity: i.cancelled_quantity,
      awaitingFulfillmentQuantity: i.awaiting_fulfillment_quantity,
      createdAt: i.created_at?.toISOString?.() || String(i.created_at),
      updatedAt: i.updated_at?.toISOString?.() || String(i.updated_at),
    });
    itemsByTicket.set(i.ticket_id, list);
  }

  return tickets.map((t: any) => ({
    id: t.id,
    tenantId: t.tenant_id,
    outletId: t.outlet_id,
    orderId: t.order_id,
    stationId: t.station_id,
    stationName: t.station_name,
    stationCode: t.station_code,
    ticketSequence: t.ticket_sequence,
    businessDate: String(t.business_date),
    status: t.status,
    prepStartedAt: t.prep_started_at ? new Date(t.prep_started_at).toISOString() : null,
    readyAt: t.ready_at ? new Date(t.ready_at).toISOString() : null,
    handedOverAt: t.handed_over_at ? new Date(t.handed_over_at).toISOString() : null,
    terminalAt: t.terminal_at ? new Date(t.terminal_at).toISOString() : null,
    lastActorStaffId: t.last_actor_staff_id,
    isRush: Boolean(t.is_rush),
    screenLabel: t.screen_label ?? null,
    seatNumber: t.seat_number ?? null,
    fulfillmentMode: t.fulfillment_mode ?? null,
    assignedDeliveryStaffId: t.assigned_delivery_staff_id ?? null,
    deliveryAssignmentAcceptedAt: t.delivery_assignment_accepted_at
      ? new Date(t.delivery_assignment_accepted_at).toISOString()
      : null,
    items: itemsByTicket.get(t.id) || [],
    createdAt: t.created_at?.toISOString?.() || String(t.created_at),
    updatedAt: t.updated_at?.toISOString?.() || String(t.updated_at),
  }));
}

export async function toggleKitchenTicketRushOperation(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
  ticketId: string,
  isRush: boolean,
): Promise<KitchenTicketView> {
  const res: any = await tx.execute(sql`
    UPDATE kitchen_tickets
    SET is_rush = ${Boolean(isRush)},
        last_actor_staff_id = ${principal.userId}::uuid,
        updated_at = NOW()
    WHERE tenant_id = ${principal.tenantId}::uuid
      AND outlet_id = ${outletId}::uuid
      AND id = ${ticketId}::uuid
    RETURNING id
  `);
  if (!res.rows?.[0] && !res[0]) {
    throw new DomainError('ticket_not_found', 'Kitchen ticket not found', 404);
  }

  return getKitchenTicketByIdAtomic(tx, principal.tenantId, outletId, ticketId);
}

export async function pollStationEventsOperation(
  tx: any,
  tenantId: string,
  outletId: string,
  stationId: string,
  sinceSequence: number,
  limit: number = 50,
): Promise<{
  stationId: string;
  lastSequence: number;
  events: KitchenTicketEventView[];
}> {
  const maxLimit = Math.min(Math.max(1, limit), 200);

  const eventsRes: any = await tx.execute(sql`
    SELECT * FROM kitchen_ticket_events
    WHERE tenant_id = ${tenantId}::uuid
      AND outlet_id = ${outletId}::uuid
      AND station_id = ${stationId}::uuid
      AND station_sequence > ${sinceSequence}
    ORDER BY station_sequence ASC
    LIMIT ${maxLimit}
  `);
  const events = eventsRes.rows || eventsRes;

  const cursorRes: any = await tx.execute(sql`
    SELECT last_sequence FROM kitchen_station_event_cursors
    WHERE tenant_id = ${tenantId}::uuid
      AND outlet_id = ${outletId}::uuid
      AND station_id = ${stationId}::uuid
  `);
  const lastSequence = (cursorRes.rows || cursorRes)[0]?.last_sequence ?? 0;

  return {
    stationId,
    lastSequence: Number(lastSequence),
    events: events.map((e: any) => ({
      id: e.id,
      tenantId: e.tenant_id,
      outletId: e.outlet_id,
      stationId: e.station_id,
      ticketId: e.ticket_id,
      stationSequence: Number(e.station_sequence),
      eventType: e.event_type,
      fromStatus: e.from_status,
      toStatus: e.to_status,
      actorStaffId: e.actor_staff_id,
      notes: e.notes,
      payload: e.payload,
      createdAt: e.created_at?.toISOString?.() || String(e.created_at),
    })),
  };
}
