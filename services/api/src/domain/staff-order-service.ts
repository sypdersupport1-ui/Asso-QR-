import { sql } from 'drizzle-orm';
import crypto from 'node:crypto';
import { DomainError } from '../plugins/error-handler.ts';
import { generateKitchenTicketsForOrderAtomic } from './kitchen-service.ts';
import { materializeAndVerifyOrderLineModifiers } from './modifier-service.ts';
import type { StaffPrincipal } from '../../../../packages/db/src/infra/transaction-context.ts';
import type {
  StaffOrderView,
  StaffAcceptanceResult,
  OrderLineItemSnapshot,
  CancelStaffOrderInput,
  CancelStaffOrderResult,
} from './types.ts';
export type { CancelStaffOrderInput, CancelStaffOrderResult };

/**
 * Lists staff orders for an authorized outlet.
 */
export async function listStaffOrders(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
  options?: { status?: string | undefined; limit?: number | undefined },
): Promise<StaffOrderView[]> {
  const statusFilter = options?.status || 'AwaitingStaffAcceptance';
  const limit = Math.min(options?.limit || 50, 100);

  const cinemaColRes: any = await tx.execute(sql`
    SELECT COUNT(*)::int AS cnt
    FROM pg_attribute
    WHERE attrelid = 'orders'::regclass
      AND attname IN ('screen_id', 'screen_label', 'seat_number', 'fulfillment_mode')
      AND NOT attisdropped
  `);
  const hasCinemaCols = Number((cinemaColRes.rows || cinemaColRes)[0]?.cnt ?? 0) === 4;

  const deliveryColRes: any = await tx.execute(sql`
    SELECT
      COUNT(*) FILTER (WHERE attname IN ('delivered_at', 'delivered_by_staff_id'))::int AS delivery_cnt,
      COUNT(*) FILTER (WHERE attname = 'assigned_delivery_staff_id')::int AS assigned_cnt,
      COUNT(*) FILTER (WHERE attname = 'delivery_assignment_accepted_at')::int AS accepted_cnt
    FROM pg_attribute
    WHERE attrelid = 'orders'::regclass
      AND attname IN ('delivered_at', 'delivered_by_staff_id', 'assigned_delivery_staff_id', 'delivery_assignment_accepted_at')
      AND NOT attisdropped
  `);
  const deliveryColCounts = (deliveryColRes.rows || deliveryColRes)[0];
  const hasDeliveryCols = Number(deliveryColCounts?.delivery_cnt ?? 0) === 2;
  const hasAssignedDeliveryCol = Number(deliveryColCounts?.assigned_cnt ?? 0) === 1;
  const hasAcceptedAtCol = Number(deliveryColCounts?.accepted_cnt ?? 0) === 1;

  const isManager = isDeliveryManagerRole(principal, outletId);
  const hasReceivePerm = isManager
    ? true
    : await hasSeatDeliveryReceivePermission(tx, principal.tenantId, outletId, principal.userId);
  const restrictOtherRunnerSeatDeliveries =
    !isManager && hasReceivePerm && hasCinemaCols && hasAssignedDeliveryCol;

  const ordersRes: any = await tx.execute(sql`
    SELECT 
      o."id",
      o."outlet_id",
      o."context_id",
      sc."label" as context_label,
      sc."context_type",
      ${hasCinemaCols ? sql`o."screen_id", o."screen_label", o."seat_number", o."fulfillment_mode",` : sql``}
      ${hasDeliveryCols ? sql`o."delivered_at", o."delivered_by_staff_id", su_delivered."name" AS delivered_by_staff_name,` : sql``}
      ${hasAssignedDeliveryCol ? sql`o."assigned_delivery_staff_id", su_assigned."name" AS assigned_delivery_staff_name,` : sql``}
      ${hasAcceptedAtCol ? sql`o."delivery_assignment_accepted_at",` : sql``}
      o."status",
      o."daily_order_number",
      o."bill_id",
      o."session_id",
      o."subtotal_paise",
      o."tax_paise",
      o."total_paise",
      o."customer_notes",
      o."created_at",
      o."released_at"
    FROM "orders" o
    JOIN "service_contexts" sc ON sc."id" = o."context_id"
    ${hasDeliveryCols ? sql`LEFT JOIN "staff_users" su_delivered ON o."delivered_by_staff_id" = su_delivered."id" AND o."tenant_id" = su_delivered."tenant_id"` : sql``}
    ${hasAssignedDeliveryCol ? sql`LEFT JOIN "staff_users" su_assigned ON o."assigned_delivery_staff_id" = su_assigned."id" AND o."tenant_id" = su_assigned."tenant_id"` : sql``}
    WHERE o."tenant_id" = ${principal.tenantId}::uuid
      AND o."outlet_id" = ${outletId}::uuid
      AND o."status" = ${statusFilter}
      ${
        restrictOtherRunnerSeatDeliveries
          ? sql`AND NOT (o."fulfillment_mode" = 'SeatDelivery' AND o."assigned_delivery_staff_id" IS NOT NULL AND o."assigned_delivery_staff_id" <> ${principal.userId}::uuid)`
          : sql``
      }
    ORDER BY o."created_at" ASC
    LIMIT ${limit}
  `);

  const orderRows = ordersRes.rows || ordersRes;
  if (!orderRows || orderRows.length === 0) {
    return [];
  }

  // Fetch line item snapshots for returned orders (include modifier snapshot columns when 0030 exists)
  const orderIds = orderRows.map((r: any) => r.id);
  const modColRes: any = await tx.execute(sql`
    SELECT COUNT(*)::int AS cnt
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'order_lines'
      AND column_name IN ('modifier_subtotal_paise', 'modifier_selection_snapshot')
  `);
  const hasModCols = Number((modColRes.rows || modColRes)[0]?.cnt ?? 0) === 2;
  const linesRes: any = hasModCols
    ? await tx.execute(sql`
        SELECT 
          "order_id",
          "menu_item_id" as item_id,
          "snapshot_item_name" as item_name,
          "snapshot_base_price_paise" as base_price_paise,
          "quantity",
          "modifier_subtotal_paise",
          "line_subtotal_paise",
          "tax_paise",
          "notes",
          "modifier_selection_snapshot"
        FROM "order_lines"
        WHERE "tenant_id" = ${principal.tenantId}::uuid
          AND "order_id" IN ${sql`(${sql.join(
        orderIds.map((id: string) => sql`${id}::uuid`),
        sql`, `,
      )})`}
        ORDER BY "created_at" ASC
      `)
    : await tx.execute(sql`
        SELECT 
          "order_id",
          "menu_item_id" as item_id,
          "snapshot_item_name" as item_name,
          "snapshot_base_price_paise" as base_price_paise,
          "quantity",
          "line_subtotal_paise",
          "tax_paise",
          "notes"
        FROM "order_lines"
        WHERE "tenant_id" = ${principal.tenantId}::uuid
          AND "order_id" IN ${sql`(${sql.join(
        orderIds.map((id: string) => sql`${id}::uuid`),
        sql`, `,
      )})`}
        ORDER BY "created_at" ASC
      `);
  const lineRows = linesRes.rows || linesRes;
  const linesByOrderId = new Map<string, OrderLineItemSnapshot[]>();
  for (const row of lineRows) {
    if (!linesByOrderId.has(row.order_id)) {
      linesByOrderId.set(row.order_id, []);
    }
    const rawMods = Array.isArray(row.modifier_selection_snapshot)
      ? row.modifier_selection_snapshot
      : typeof row.modifier_selection_snapshot === 'string'
        ? JSON.parse(row.modifier_selection_snapshot)
        : [];
    linesByOrderId.get(row.order_id)!.push({
      itemId: row.item_id,
      itemName: row.item_name,
      basePricePaise: Number(row.base_price_paise),
      quantity: Number(row.quantity),
      modifierSubtotalPaise: Number(row.modifier_subtotal_paise ?? 0),
      lineSubtotalPaise: Number(row.line_subtotal_paise),
      taxPaise: Number(row.tax_paise),
      notes: row.notes || null,
      modifiersSnapshot: rawMods,
    });
  }

  // Check kitchen handover state per order (when kitchen_tickets exists)
  const handoverByOrderId = new Map<string, boolean>();
  const ktTableRes: any = await tx.execute(sql`SELECT to_regclass('kitchen_tickets') AS reg`);
  if (Boolean((ktTableRes.rows || ktTableRes)[0]?.reg)) {
    const ktRes: any = await tx.execute(sql`
      SELECT
        kt."order_id",
        COUNT(*)::int AS total_tickets,
        COUNT(*) FILTER (WHERE kt."status" = 'HandedOver')::int AS handed_over_tickets,
        COUNT(*) FILTER (WHERE kt."status" NOT IN ('HandedOver', 'Cancelled'))::int AS pending_tickets
      FROM "kitchen_tickets" kt
      WHERE kt."tenant_id" = ${principal.tenantId}::uuid
        AND kt."order_id" IN ${sql`(${sql.join(
          orderIds.map((id: string) => sql`${id}::uuid`),
          sql`, `,
        )})`}
      GROUP BY kt."order_id"
    `);
    for (const kr of ktRes.rows || ktRes) {
      const completed =
        Number(kr.total_tickets) > 0 &&
        Number(kr.handed_over_tickets) > 0 &&
        Number(kr.pending_tickets) === 0;
      handoverByOrderId.set(kr.order_id, completed);
    }
  }

  return orderRows.map((r: any) => {
    const isOtherRunnerSeatDelivery =
      !isManager &&
      r.fulfillment_mode === 'SeatDelivery' &&
      Boolean(r.assigned_delivery_staff_id) &&
      r.assigned_delivery_staff_id !== principal.userId;

    return {
      id: r.id,
      outletId: r.outlet_id,
      status: r.status,
      dailyOrderNumber: r.daily_order_number
        ? `#${String(r.daily_order_number).padStart(3, '0')}`
        : null,
      serviceContext: {
        id: r.context_id,
        label: r.context_label,
        type: r.context_type,
      },
      screenId: r.screen_id ?? null,
      screenLabel: r.screen_label ?? null,
      seatNumber: r.seat_number ?? null,
      fulfillmentMode: r.fulfillment_mode ?? null,
      kitchenHandoverCompleted: handoverByOrderId.get(r.id) ?? false,
      deliveredAt: r.delivered_at ? new Date(r.delivered_at).toISOString() : null,
      deliveredByStaffId: isOtherRunnerSeatDelivery ? null : (r.delivered_by_staff_id ?? null),
      deliveredByStaffName: isOtherRunnerSeatDelivery ? null : (r.delivered_by_staff_name ?? null),
      assignedDeliveryStaffId: isOtherRunnerSeatDelivery ? null : (r.assigned_delivery_staff_id ?? null),
      assignedDeliveryStaffName: isOtherRunnerSeatDelivery ? null : (r.assigned_delivery_staff_name ?? null),
      deliveryAssignmentAcceptedAt:
        isOtherRunnerSeatDelivery || !r.delivery_assignment_accepted_at
          ? null
          : new Date(r.delivery_assignment_accepted_at).toISOString(),
      billId: r.bill_id || null,
      sessionId: r.session_id || null,
      subtotalPaise: Number(r.subtotal_paise),
      taxPaise: Number(r.tax_paise),
      totalPaise: Number(r.total_paise),
      currency: 'INR',
      customerNotes: r.customer_notes || null,
      items: linesByOrderId.get(r.id) || [],
      createdAt: new Date(r.created_at).toISOString(),
      releasedAt: r.released_at ? new Date(r.released_at).toISOString() : null,
    };
  });
}

export interface AssignedDeliveryOrderView {
  id: string;
  outletId: string;
  dailyOrderNumber: string | null;
  screenId: string | null;
  screenLabel: string | null;
  seatNumber: string | null;
  fulfillmentMode: 'SeatDelivery';
  status: string;
  kitchenHandoverCompleted: boolean;
  assignedDeliveryStaffId: string;
  deliveryAssignmentAcceptedAt: string | null;
  createdAt: string;
  releasedAt: string | null;
  items: Array<{
    itemId: string;
    itemName: string;
    quantity: number;
    notes: string | null;
    modifiersSnapshot: unknown[];
  }>;
}

/**
 * Lists Cinema SeatDelivery orders assigned strictly to the authenticated StaffPrincipal.
 * Requires active staff account, outlet assignment, and seat_delivery.receive permission.
 */
export async function listAssignedDeliveriesOperation(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
): Promise<AssignedDeliveryOrderView[]> {
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidRegex.test(outletId)) {
    throw new DomainError('invalid_identifier', 'Outlet ID must be a valid UUID', 400);
  }

  const staffRes: any = await tx.execute(sql`
    SELECT "is_active" FROM "staff_users"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "id" = ${principal.userId}::uuid
    LIMIT 1
  `);
  const staffRow = (staffRes.rows || staffRes)[0];
  if (!staffRow || !staffRow.is_active) {
    throw new DomainError('staff_user_inactive', 'Staff account is inactive', 403);
  }

  await ensureOutletAssignedUnlessTenantWideBo(tx, principal, outletId);

  const hasPerm = await hasSeatDeliveryReceivePermission(tx, principal.tenantId, outletId, principal.userId);
  if (!hasPerm) {
    throw new DomainError(
      'seat_delivery_unauthorized',
      'Staff member does not hold seat_delivery.receive permission to view assigned deliveries',
      403,
    );
  }

  const colRes: any = await tx.execute(sql`
    SELECT
      COUNT(*) FILTER (WHERE attname = 'assigned_delivery_staff_id')::int AS has_ads,
      COUNT(*) FILTER (WHERE attname = 'delivery_assignment_accepted_at')::int AS has_acc
    FROM pg_attribute
    WHERE attrelid = 'orders'::regclass
      AND attname IN ('assigned_delivery_staff_id', 'delivery_assignment_accepted_at')
      AND NOT attisdropped
  `);
  const colFlags = (colRes.rows || colRes)[0];
  if (Number(colFlags?.has_ads ?? 0) === 0 || Number(colFlags?.has_acc ?? 0) === 0) {
    return [];
  }

  const ordersRes: any = await tx.execute(sql`
    SELECT
      o."id",
      o."outlet_id",
      o."daily_order_number",
      o."screen_id",
      o."screen_label",
      o."seat_number",
      o."fulfillment_mode",
      o."status",
      o."assigned_delivery_staff_id",
      o."delivery_assignment_accepted_at",
      o."created_at",
      o."released_at"
    FROM "orders" o
    WHERE o."tenant_id" = ${principal.tenantId}::uuid
      AND o."outlet_id" = ${outletId}::uuid
      AND o."status" = 'Released'
      AND o."fulfillment_mode" = 'SeatDelivery'
      AND o."assigned_delivery_staff_id" = ${principal.userId}::uuid
      AND EXISTS (
        SELECT 1
        FROM "kitchen_tickets" kt
        JOIN "kitchen_ticket_items" kti ON kti."ticket_id" = kt."id"
        WHERE kt."tenant_id" = o."tenant_id"
          AND kt."outlet_id" = o."outlet_id"
          AND kt."order_id" = o."id"
          AND kti."handed_over_quantity" > 0
      )
    ORDER BY o."created_at" ASC
    LIMIT 100
  `);

  const orderRows = ordersRes.rows || ordersRes;
  if (!orderRows || orderRows.length === 0) {
    return [];
  }

  const orderIds = orderRows.map((r: any) => r.id);
  const modColRes: any = await tx.execute(sql`
    SELECT COUNT(*)::int AS cnt
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'order_lines'
      AND column_name = 'modifier_selection_snapshot'
  `);
  const hasModCol = Number((modColRes.rows || modColRes)[0]?.cnt ?? 0) === 1;
  const linesRes: any = await tx.execute(sql`
    SELECT
      "order_id",
      "menu_item_id" AS item_id,
      "snapshot_item_name" AS item_name,
      "quantity",
      "notes"
      ${hasModCol ? sql`, "modifier_selection_snapshot"` : sql``}
    FROM "order_lines"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "order_id" IN ${sql`(${sql.join(
        orderIds.map((id: string) => sql`${id}::uuid`),
        sql`, `,
      )})`}
    ORDER BY "created_at" ASC
  `);

  const itemsByOrder = new Map<string, AssignedDeliveryOrderView['items']>();
  for (const row of linesRes.rows || linesRes) {
    if (!itemsByOrder.has(row.order_id)) itemsByOrder.set(row.order_id, []);
    const rawMods = Array.isArray(row.modifier_selection_snapshot)
      ? row.modifier_selection_snapshot
      : typeof row.modifier_selection_snapshot === 'string'
        ? JSON.parse(row.modifier_selection_snapshot)
        : [];
    itemsByOrder.get(row.order_id)!.push({
      itemId: row.item_id,
      itemName: row.item_name,
      quantity: Number(row.quantity),
      notes: row.notes || null,
      modifiersSnapshot: rawMods,
    });
  }

  return orderRows.map((r: any) => ({
    id: r.id,
    outletId: r.outlet_id,
    dailyOrderNumber: r.daily_order_number
      ? `#${String(r.daily_order_number).padStart(3, '0')}`
      : null,
    screenId: r.screen_id ?? null,
    screenLabel: r.screen_label ?? null,
    seatNumber: r.seat_number ?? null,
    fulfillmentMode: 'SeatDelivery',
    status: r.status,
    kitchenHandoverCompleted: true,
    assignedDeliveryStaffId: r.assigned_delivery_staff_id,
    deliveryAssignmentAcceptedAt: r.delivery_assignment_accepted_at
      ? new Date(r.delivery_assignment_accepted_at).toISOString()
      : null,
    createdAt: new Date(r.created_at).toISOString(),
    releasedAt: r.released_at ? new Date(r.released_at).toISOString() : null,
    items: itemsByOrder.get(r.id) || [],
  }));
}

/**
 * Atomically accepts a pending dine-in order and transitions it to Released.
 *
 * Requirements & Canonical Lock Hierarchy:
 * 1. Checks order exists without exclusive lock and validates staff outlet assignment.
 * 2. Idempotent return if order is already 'Released' with session and bill bound.
 * 3. Enforces canonical 5-tier global lock hierarchy:
 *    Rank 0: external_money_receipts (N/A for dine-in acceptance)
 *    Rank 1: service_contexts FOR UPDATE
 *    Rank 2: table_sessions FOR UPDATE (find or insert Open session)
 *    Rank 3: bills FOR UPDATE (find or insert Open bill)
 *    Rank 4: orders [UUID ASC] FOR UPDATE (re-check status, allocate daily order number, transition to Released)
 * 4. Uses outlet configured IANA timezone to calculate local calendar business date.
 * 5. Atomically increments outlet sequential daily order counter (#001, #002, ...).
 */
export async function acceptStaffOrderAtomic(
  tx: any,
  principal: StaffPrincipal,
  orderId: string,
  _idempotencyKey?: string,
): Promise<StaffAcceptanceResult> {
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidRegex.test(orderId)) {
    throw new DomainError('invalid_order_id', 'Order ID must be a valid UUID', 400);
  }

  // 1. Inspect target order without exclusive row lock to determine context and outlet
  const orderRes: any = await tx.execute(sql`
    SELECT 
      "id",
      "outlet_id",
      "context_id",
      "status",
      "subtotal_paise",
      "tax_paise",
      "total_paise",
      "daily_order_number",
      "bill_id",
      "session_id",
      "customer_notes",
      "created_at"
    FROM "orders"
    WHERE "id" = ${orderId}::uuid
      AND "tenant_id" = ${principal.tenantId}::uuid
  `);
  const orderRows = orderRes.rows || orderRes;
  if (!orderRows || orderRows.length === 0) {
    throw new DomainError('order_not_found', 'Order not found in this tenant', 404);
  }
  const initialOrder = orderRows[0];

  // 1b. Verify staff outlet assignment for this order's outlet
  const assignmentRes: any = await tx.execute(sql`
    SELECT 1
    FROM "staff_outlet_assignments"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "staff_user_id" = ${principal.userId}::uuid
      AND "outlet_id" = ${initialOrder.outlet_id}::uuid
    LIMIT 1
  `);
  const assignmentRows = assignmentRes.rows || assignmentRes;
  if (!assignmentRows || assignmentRows.length === 0) {
    throw new DomainError(
      'outlet_access_denied',
      'Staff member is not authorized for this outlet',
      403,
    );
  }

  // If already released, idempotent return
  if (initialOrder.status === 'Released' && initialOrder.bill_id) {
    let s: any = null;
    if (initialOrder.session_id) {
      const sessRes: any = await tx.execute(sql`
        SELECT "id", "context_id", "status" FROM "table_sessions" WHERE "id" = ${initialOrder.session_id}::uuid
      `);
      s = (sessRes.rows || sessRes)[0] || null;
    }
    const billRes: any = await tx.execute(sql`
      SELECT "id", "subtotal_paise", "tax_paise", "total_payable_paise" FROM "bills" WHERE "id" = ${initialOrder.bill_id}::uuid
    `);
    const b = (billRes.rows || billRes)[0];

    const fullOrder = (
      await listStaffOrders(tx, principal, initialOrder.outlet_id, { status: 'Released' })
    ).find((o) => o.id === orderId);
    if (fullOrder && b && (!initialOrder.session_id || s)) {
      return {
        order: fullOrder,
        session: s ? { id: s.id, contextId: s.context_id, status: s.status } : null,
        bill: {
          id: b.id,
          subtotalPaise: Number(b.subtotal_paise),
          taxPaise: Number(b.tax_paise),
          totalPaise: Number(b.total_payable_paise),
          currency: 'INR',
        },
      };
    }
  }

  if (initialOrder.status !== 'AwaitingStaffAcceptance') {
    throw new DomainError(
      'order_not_in_acceptance_state',
      `Cannot accept order in '${initialOrder.status}' status`,
      409,
    );
  }

  // 2. Canonical Rank 1 Lock Acquisition: service_contexts FOR KEY SHARE (Phase 2E.4B Correction)
  let usesTableSession = true;
  if (initialOrder.context_id) {
    const contextRes: any = await tx.execute(sql`
      SELECT "id", "uses_table_session" FROM "service_contexts"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${initialOrder.outlet_id}::uuid
        AND "id" = ${initialOrder.context_id}::uuid
      FOR KEY SHARE
    `);
    const contextRows = contextRes.rows || contextRes;
    if (!contextRows || contextRows.length === 0) {
      throw new DomainError('context_not_found', 'Service context not found', 404);
    }
    usesTableSession = Boolean(contextRows[0].uses_table_session);
  }

  // Branch by billing path:
  // - DineIn (uses_table_session = true): share one Open table_session & bill per context.
  // - Non-table / Cinema SeatDelivery (uses_table_session = false): NEVER create/reuse table_sessions;
  //   lock order first (Rank 4) and create an independent per-order bill (session_id = NULL).
  let sessionId: string | null = null;
  let billId: string;
  let billSubtotal = Number(initialOrder.subtotal_paise);
  let billTax = Number(initialOrder.tax_paise);
  let billTotal = Number(initialOrder.total_paise);
  let order: any;

  if (usesTableSession) {
    // 3. Canonical Rank 2 Lock Acquisition: table_sessions FOR UPDATE (SP-03A, SP-03C: max 1 Open session per context)
    const existingSessionRes: any = await tx.execute(sql`
      SELECT "id", "status"
      FROM "table_sessions"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${initialOrder.outlet_id}::uuid
        AND "context_id" = ${initialOrder.context_id}::uuid
        AND "status" = 'Open'
      LIMIT 1
      FOR UPDATE
    `);
    const existingSessionRows = existingSessionRes.rows || existingSessionRes;

    if (existingSessionRows && existingSessionRows.length > 0) {
      sessionId = existingSessionRows[0].id;
    } else {
      sessionId = crypto.randomUUID();
      const insertSessionRes: any = await tx.execute(sql`
        INSERT INTO "table_sessions" ("id", "tenant_id", "outlet_id", "context_id", "status")
        VALUES (${sessionId}::uuid, ${principal.tenantId}::uuid, ${initialOrder.outlet_id}::uuid, ${initialOrder.context_id}::uuid, 'Open')
        ON CONFLICT ("tenant_id", "outlet_id", "context_id") WHERE ("status" = 'Open')
        DO NOTHING
        RETURNING "id"
      `);
      const insertedRows = insertSessionRes.rows || insertSessionRes;
      if (!insertedRows || insertedRows.length === 0) {
        const recheckRes: any = await tx.execute(sql`
          SELECT "id", "status"
          FROM "table_sessions"
          WHERE "tenant_id" = ${principal.tenantId}::uuid
            AND "outlet_id" = ${initialOrder.outlet_id}::uuid
            AND "context_id" = ${initialOrder.context_id}::uuid
            AND "status" = 'Open'
          LIMIT 1
          FOR UPDATE
        `);
        const recheckRows = recheckRes.rows || recheckRes;
        if (!recheckRows || recheckRows.length === 0) {
          throw new DomainError('table_session_conflict', 'Unable to resolve table session under concurrent release', 409);
        }
        sessionId = recheckRows[0].id;
      }
    }

    // 4. Canonical Rank 3 Lock Acquisition: bills FOR UPDATE (Find or create Open bill for this table session)
    const existingBillRes: any = await tx.execute(sql`
      SELECT "id", "subtotal_paise", "tax_paise", "total_payable_paise"
      FROM "bills"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${initialOrder.outlet_id}::uuid
        AND "session_id" = ${sessionId}::uuid
        AND "status" = 'Open'
      LIMIT 1
      FOR UPDATE
    `);
    const existingBillRows = existingBillRes.rows || existingBillRes;

    if (existingBillRows && existingBillRows.length > 0) {
      billId = existingBillRows[0].id;
      billSubtotal += Number(existingBillRows[0].subtotal_paise);
      billTax += Number(existingBillRows[0].tax_paise);
      billTotal += Number(existingBillRows[0].total_payable_paise);

      await tx.execute(sql`
        UPDATE "bills"
        SET "subtotal_paise" = ${billSubtotal},
            "tax_paise" = ${billTax},
            "total_payable_paise" = ${billTotal}
        WHERE "id" = ${billId}::uuid
      `);
    } else {
      billId = crypto.randomUUID();
      await tx.execute(sql`
        INSERT INTO "bills" (
          "id", "tenant_id", "outlet_id", "session_id", "subtotal_paise", "tax_paise", "total_payable_paise", "status"
        ) VALUES (
          ${billId}::uuid, ${principal.tenantId}::uuid, ${initialOrder.outlet_id}::uuid, ${sessionId}::uuid,
          ${billSubtotal}, ${billTax}, ${billTotal}, 'Open'
        )
      `);
    }

    // 5. Canonical Rank 4 Lock Acquisition: orders [UUID ASC] FOR UPDATE
    const lockedOrderRes: any = await tx.execute(sql`
      SELECT 
        "id",
        "outlet_id",
        "context_id",
        "status",
        "subtotal_paise",
        "tax_paise",
        "total_paise",
        "daily_order_number",
        "bill_id",
        "session_id",
        "customer_notes",
        "created_at"
      FROM "orders"
      WHERE "id" = ${orderId}::uuid
        AND "tenant_id" = ${principal.tenantId}::uuid
      FOR UPDATE
    `);
    const lockedOrderRows = lockedOrderRes.rows || lockedOrderRes;
    if (!lockedOrderRows || lockedOrderRows.length === 0) {
      throw new DomainError('order_not_found', 'Order not found in this tenant', 404);
    }
    order = lockedOrderRows[0];

    if (order.status === 'Released' && order.bill_id) {
      const fullOrder = (
        await listStaffOrders(tx, principal, order.outlet_id, { status: 'Released' })
      ).find((o) => o.id === orderId);
      return {
        order: fullOrder!,
        session: sessionId ? { id: sessionId, contextId: order.context_id, status: 'Open' } : null,
        bill: {
          id: billId,
          subtotalPaise: billSubtotal,
          taxPaise: billTax,
          totalPaise: billTotal,
          currency: 'INR',
        },
      };
    }

    if (order.status !== 'AwaitingStaffAcceptance') {
      throw new DomainError(
        'order_not_in_acceptance_state',
        `Cannot accept order in '${order.status}' status`,
        409,
      );
    }
  } else {
    // Non-table / Cinema SeatDelivery: lock order first to prevent duplicate bill creation under concurrency
    const lockedOrderRes: any = await tx.execute(sql`
      SELECT 
        "id",
        "outlet_id",
        "context_id",
        "status",
        "subtotal_paise",
        "tax_paise",
        "total_paise",
        "daily_order_number",
        "bill_id",
        "session_id",
        "customer_notes",
        "created_at"
      FROM "orders"
      WHERE "id" = ${orderId}::uuid
        AND "tenant_id" = ${principal.tenantId}::uuid
      FOR UPDATE
    `);
    const lockedOrderRows = lockedOrderRes.rows || lockedOrderRes;
    if (!lockedOrderRows || lockedOrderRows.length === 0) {
      throw new DomainError('order_not_found', 'Order not found in this tenant', 404);
    }
    order = lockedOrderRows[0];

    if (order.status === 'Released' && order.bill_id) {
      const billRes: any = await tx.execute(sql`
        SELECT "id", "subtotal_paise", "tax_paise", "total_payable_paise"
        FROM "bills"
        WHERE "id" = ${order.bill_id}::uuid
      `);
      const b = (billRes.rows || billRes)[0];
      const fullOrder = (
        await listStaffOrders(tx, principal, order.outlet_id, { status: 'Released' })
      ).find((o) => o.id === orderId);
      return {
        order: fullOrder!,
        session: null,
        bill: {
          id: order.bill_id,
          subtotalPaise: Number(b?.subtotal_paise ?? order.subtotal_paise),
          taxPaise: Number(b?.tax_paise ?? order.tax_paise),
          totalPaise: Number(b?.total_payable_paise ?? order.total_paise),
          currency: 'INR',
        },
      };
    }

    if (order.status !== 'AwaitingStaffAcceptance') {
      throw new DomainError(
        'order_not_in_acceptance_state',
        `Cannot accept order in '${order.status}' status`,
        409,
      );
    }

    billSubtotal = Number(order.subtotal_paise);
    billTax = Number(order.tax_paise);
    billTotal = Number(order.total_paise);
    billId = crypto.randomUUID();

    await tx.execute(sql`
      INSERT INTO "bills" (
        "id", "tenant_id", "outlet_id", "session_id", "subtotal_paise", "tax_paise", "total_payable_paise", "status"
      ) VALUES (
        ${billId}::uuid, ${principal.tenantId}::uuid, ${order.outlet_id}::uuid, NULL,
        ${billSubtotal}, ${billTax}, ${billTotal}, 'Open'
      )
    `);
  }

  // 6. Fetch outlet timezone configuration (Development business-date fallback)
  const outletRes: any = await tx.execute(sql`
    SELECT "timezone" FROM "outlets" WHERE "id" = ${order.outlet_id}::uuid AND "tenant_id" = ${principal.tenantId}::uuid
  `);
  const outletTimezone = (outletRes.rows || outletRes)[0]?.timezone || 'Asia/Kolkata';

  // Determine local calendar date in outlet timezone
  const now = new Date();
  const localDateFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: outletTimezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const localCalendarDate = localDateFormatter.format(now); // 'YYYY-MM-DD'

  // 7. Atomically allocate daily sequential order number
  const counterRes: any = await tx.execute(sql`
    INSERT INTO "outlet_order_counters" ("tenant_id", "outlet_id", "business_date", "last_order_number")
    VALUES (${principal.tenantId}::uuid, ${order.outlet_id}::uuid, ${localCalendarDate}::date, 1)
    ON CONFLICT ("tenant_id", "outlet_id", "business_date")
    DO UPDATE SET "last_order_number" = "outlet_order_counters"."last_order_number" + 1
    RETURNING "last_order_number"
  `);
  const dailyNum = (counterRes.rows || counterRes)[0].last_order_number;

  // 8. Transition order to 'Released' with allocated number, bill, session, and release timestamp
  await tx.execute(sql`
    UPDATE "orders"
    SET "status" = 'Released',
        "daily_order_number" = ${dailyNum},
        "business_date" = ${localCalendarDate}::date,
        "session_id" = ${sessionId ? sql`${sessionId}::uuid` : null},
        "bill_id" = ${billId}::uuid,
        "accepted_by_staff_id" = ${principal.userId}::uuid,
        "accepted_at" = NOW(),
        "released_at" = NOW()
    WHERE "id" = ${orderId}::uuid
  `);

  // SP-21 Stage 2: Materialize & verify append-only order_line_modifiers from frozen JSONB snapshots
  await materializeAndVerifyOrderLineModifiers(tx, {
    tenantId: principal.tenantId,
    orderId,
  });

  // Phase 2F: Generate kitchen station tickets atomically under Rank 4 order lock
  await generateKitchenTicketsForOrderAtomic(tx, {
    tenantId: principal.tenantId,
    outletId: order.outlet_id,
    orderId,
    businessDate: localCalendarDate,
    dailyOrderNumber: dailyNum,
    actorStaffId: principal.userId,
  });

  // 9. Shape response
  const fullOrder = (
    await listStaffOrders(tx, principal, order.outlet_id, { status: 'Released' })
  ).find((o) => o.id === orderId)!;

  return {
    order: fullOrder,
    session: sessionId
      ? {
          id: sessionId,
          contextId: order.context_id,
          status: 'Open',
        }
      : null,
    bill: {
      id: billId,
      subtotalPaise: billSubtotal,
      taxPaise: billTax,
      totalPaise: billTotal,
      currency: 'INR',
    },
  };
}

/**
 * Authoritative shared order cancellation operation (Phase 2D.1).
 *
 * Requirements:
 * 1. Validates order exists within tenant and matching outlet scope.
 * 2. Serializes concurrent access via row-level lock (FOR UPDATE).
 * 3. Enforces financial safety: orders linked to an active bill or table session
 *    cannot be cancelled without billing reconciliation (fails closed with 409).
 * 4. Enforces lifecycle status: only 'AwaitingStaffAcceptance' orders are eligible;
 *    terminal orders ('Cancelled', 'Completed', 'Rejected', 'Expired') fail closed.
 * 5. Atomically sets status = 'Cancelled' and terminal_at = now().
 * 6. Appends audit log in role_audit_logs within the same transaction.
 * 7. Shared by both direct staff cancellation and approved action execution.
 */
export async function cancelStaffOrderOperation(
  tx: any,
  input: CancelStaffOrderInput,
): Promise<CancelStaffOrderResult> {
  const { orderId, tenantId, outletId, actorUserId, reason, source } = input;

  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidRegex.test(orderId)) {
    throw new DomainError('invalid_order_id', 'Order ID must be a valid UUID', 400);
  }
  if (!uuidRegex.test(tenantId)) {
    throw new DomainError('invalid_tenant_id', 'Tenant ID must be a valid UUID', 400);
  }
  if (!uuidRegex.test(actorUserId)) {
    throw new DomainError('invalid_actor_id', 'Actor user ID must be a valid UUID', 400);
  }
  if (outletId && !uuidRegex.test(outletId)) {
    throw new DomainError('invalid_outlet_id', 'Outlet ID must be a valid UUID', 400);
  }

  // 1. Lock and inspect target order
  const orderRes: any = await tx.execute(sql`
    SELECT 
      "id",
      "tenant_id",
      "outlet_id",
      "status",
      "subtotal_paise",
      "tax_paise",
      "total_paise",
      "daily_order_number",
      "bill_id",
      "session_id",
      "released_at",
      "terminal_at"
    FROM "orders"
    WHERE "id" = ${orderId}::uuid
      AND "tenant_id" = ${tenantId}::uuid
    FOR UPDATE
  `);
  const orderRows = orderRes.rows || orderRes;
  if (!orderRows || orderRows.length === 0) {
    throw new DomainError('order_not_found', 'Order not found in this tenant', 404);
  }
  const order = orderRows[0];

  // 2. Outlet scope validation
  if (outletId && order.outlet_id !== outletId) {
    throw new DomainError(
      'outlet_scope_denied',
      'Target order does not belong to authorized outlet',
      403,
    );
  }

  // 3. Financial safety invariant (Phase 2D.1 restriction):
  // Orders linked to an active bill or dine-in session cannot be cancelled without billing reconciliation.
  if (order.bill_id !== null || order.session_id !== null) {
    throw new DomainError(
      'cancellation_requires_billing_resolution',
      'Orders linked to an active bill or table session cannot be cancelled without billing reconciliation',
      409,
    );
  }

  // 4. Lifecycle state checks
  if (order.status === 'Cancelled') {
    throw new DomainError('order_already_cancelled', 'Order is already cancelled', 409);
  }

  if (['Completed', 'Rejected', 'Expired'].includes(order.status)) {
    throw new DomainError(
      'order_already_terminal',
      `Cannot cancel order in terminal '${order.status}' status`,
      409,
    );
  }

  if (order.status !== 'AwaitingStaffAcceptance') {
    throw new DomainError(
      'order_ineligible_for_cancellation',
      `Cannot cancel order in '${order.status}' status; only 'AwaitingStaffAcceptance' orders are eligible in Phase 2D.1`,
      409,
    );
  }

  // 5. Atomic state transition
  const cancellationReason =
    reason || (source === 'approval' ? 'Approved cancellation' : 'Staff direct cancellation');

  const updateRes: any = await tx.execute(sql`
    UPDATE "orders"
    SET 
      "status" = 'Cancelled',
      "terminal_at" = NOW()
    WHERE "id" = ${orderId}::uuid
      AND "tenant_id" = ${tenantId}::uuid
      AND "status" = 'AwaitingStaffAcceptance'
    RETURNING "id", "outlet_id", "status", "terminal_at", "daily_order_number"
  `);
  const updatedRows = updateRes.rows || updateRes;
  if (!updatedRows || updatedRows.length === 0) {
    throw new DomainError(
      'concurrent_order_mutation',
      'Order status was modified concurrently',
      409,
    );
  }
  const updated = updatedRows[0];

  // 6. Audit logging in role_audit_logs
  await tx.execute(sql`
    INSERT INTO "role_audit_logs" (
      "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
    ) VALUES (
      ${tenantId}::uuid,
      ${order.outlet_id}::uuid,
      'order_cancelled',
      ${actorUserId}::uuid,
      ${orderId}::uuid,
      ${JSON.stringify({
    reason: cancellationReason,
    previousStatus: order.status,
    source,
    totalPaise: Number(order.total_paise),
  })}
    )
  `);

  return {
    orderId: updated.id,
    outletId: updated.outlet_id,
    dailyOrderNumber: updated.daily_order_number
      ? `#${String(updated.daily_order_number).padStart(3, '0')}`
      : null,
    previousStatus: order.status,
    newStatus: 'Cancelled',
    cancelledAt: new Date(updated.terminal_at).toISOString(),
    reason: cancellationReason,
  };
}

const SEAT_DELIVERY_RECEIVE_PERMISSION = 'seat_delivery.receive';

const DELIVERY_MANAGER_ROLES = new Set([
  'BusinessOwner',
  'Business Owner',
  'RestaurantManager',
  'ShiftSupervisor',
]);

async function hasSeatDeliveryReceivePermission(
  tx: any,
  tenantId: string,
  outletId: string,
  staffUserId: string,
): Promise<boolean> {
  const regRes: any = await tx.execute(sql`SELECT to_regclass('staff_role_assignments') AS reg`);
  if (!Boolean((regRes.rows || regRes)[0]?.reg)) {
    return false;
  }

  const dynRes: any = await tx.execute(sql`
    SELECT 1
    FROM "staff_role_assignments" sra
    JOIN "role_templates" rt
      ON rt."id" = sra."role_template_id"
     AND rt."tenant_id" = sra."tenant_id"
    JOIN "role_permissions" rp
      ON rp."tenant_id" = sra."tenant_id"
     AND rp."role_template_id" = sra."role_template_id"
     AND rp."permission_id" = ${SEAT_DELIVERY_RECEIVE_PERMISSION}
    WHERE sra."tenant_id" = ${tenantId}::uuid
      AND sra."staff_user_id" = ${staffUserId}::uuid
      AND sra."status" = 'active'
      AND sra."revoked_at" IS NULL
      AND rt."is_enabled" = true
      AND (sra."outlet_id" IS NULL OR sra."outlet_id" = ${outletId}::uuid)
    LIMIT 1
  `);
  return (dynRes.rows || dynRes).length > 0;
}

function isDeliveryManagerRole(principal: StaffPrincipal, outletId: string): boolean {
  if (Array.isArray(principal.dynamicRoleAssignments)) {
    const dynamicMatch = principal.dynamicRoleAssignments.some((a) => {
      if (a.outletId !== null && a.outletId !== outletId) return false;
      if (a.roleName === 'BusinessOwner' || a.roleName === 'Business Owner') {
        return a.isSystemTemplate === true;
      }
      return DELIVERY_MANAGER_ROLES.has(a.roleName);
    });
    if (dynamicMatch) return true;
    if (principal.dynamicRoleAssignments.length > 0) return false;
  }
  if (Array.isArray(principal.roles) && principal.roles.length > 0) {
    return principal.roles.some((r) => DELIVERY_MANAGER_ROLES.has(r));
  }
  return DELIVERY_MANAGER_ROLES.has(principal.role);
}

async function ensureOutletAssignedUnlessTenantWideBo(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
): Promise<void> {
  const isTenantWideBo =
    Array.isArray(principal.dynamicRoleAssignments) &&
    principal.dynamicRoleAssignments.some(
      (a) =>
        a.outletId === null &&
        a.isSystemTemplate === true &&
        (a.roleName === 'BusinessOwner' || a.roleName === 'Business Owner'),
    );
  if (!isTenantWideBo) {
    const assignRes: any = await tx.execute(sql`
      SELECT 1 FROM "staff_outlet_assignments"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "staff_user_id" = ${principal.userId}::uuid
        AND "outlet_id" = ${outletId}::uuid
      LIMIT 1
    `);
    if (!((assignRes.rows || assignRes).length > 0)) {
      throw new DomainError('outlet_access_denied', 'Staff member is not assigned to this outlet', 403);
    }
  }
}

async function appendOrderDeliveryAuditEvent(
  tx: any,
  params: {
    tenantId: string;
    outletId: string;
    orderId: string;
    eventType:
      | 'DELIVERY_ASSIGNED'
      | 'DELIVERY_ASSIGNMENT_ACCEPTED'
      | 'DELIVERY_REASSIGNED'
      | 'DELIVERY_COMPLETED'
      | 'DELIVERY_MANAGER_OVERRIDE';
    actorStaffId: string;
    recipientStaffId?: string | null;
    notes: string;
    payload: Record<string, unknown>;
  },
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO "order_events" (
      "tenant_id", "outlet_id", "order_id",
      "actor_staff_id", "event_type", "recipient_staff_id",
      "notes", "payload", "created_at"
    ) VALUES (
      ${params.tenantId}::uuid, ${params.outletId}::uuid, ${params.orderId}::uuid,
      ${params.actorStaffId}::uuid, ${params.eventType},
      ${params.recipientStaffId ? sql`${params.recipientStaffId}::uuid` : sql`NULL`},
      ${params.notes},
      ${JSON.stringify(params.payload)}::jsonb,
      clock_timestamp()
    )
  `);
}

export interface ReassignSeatDeliveryResult {
  orderId: string;
  outletId: string;
  previousDeliveryStaffId: string | null;
  assignedDeliveryStaffId: string;
  reason: string;
}

/**
 * Reassigns the delivery employee for a Cinema SeatDelivery order.
 * Restricted to authorized managers (BusinessOwner, RestaurantManager, ShiftSupervisor)
 * with a mandatory reason and auditable kitchen_ticket_events entry.
 */
export async function reassignSeatDeliveryStaffOperation(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
  orderId: string,
  input: { newDeliveryStaffId: string; reason: string },
): Promise<ReassignSeatDeliveryResult> {
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidRegex.test(outletId) || !uuidRegex.test(orderId) || !uuidRegex.test(input.newDeliveryStaffId || '')) {
    throw new DomainError('invalid_identifier', 'Outlet ID, Order ID, and Staff ID must be valid UUIDs', 400);
  }
  const reason = (input.reason || '').trim();
  if (!reason) {
    throw new DomainError('reassignment_reason_required', 'A non-empty reason is required to reassign delivery staff', 400);
  }

  if (!isDeliveryManagerRole(principal, outletId)) {
    throw new DomainError(
      'delivery_reassignment_unauthorized',
      'Only an authorized manager (BusinessOwner, RestaurantManager, or ShiftSupervisor) can reassign delivery staff',
      403,
    );
  }
  await ensureOutletAssignedUnlessTenantWideBo(tx, principal, outletId);

  const colRes: any = await tx.execute(sql`
    SELECT
      COUNT(*) FILTER (WHERE attname = 'assigned_delivery_staff_id')::int AS has_ads,
      COUNT(*) FILTER (WHERE attname = 'delivery_assignment_accepted_at')::int AS has_acc
    FROM pg_attribute
    WHERE attrelid = 'orders'::regclass
      AND attname IN ('assigned_delivery_staff_id', 'delivery_assignment_accepted_at')
      AND NOT attisdropped
  `);
  const colRow = (colRes.rows || colRes)[0];
  if (Number(colRow?.has_ads ?? 0) === 0) {
    throw new DomainError('schema_upgrade_required', 'assigned_delivery_staff_id column is not yet present', 501);
  }
  const hasAcceptedAtCol = Number(colRow?.has_acc ?? 0) === 1;

  const orderRes: any = await tx.execute(sql`
    SELECT "id", "outlet_id", "status", "fulfillment_mode", "assigned_delivery_staff_id"
      ${hasAcceptedAtCol ? sql`, "delivery_assignment_accepted_at"` : sql``}
    FROM "orders"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${orderId}::uuid
    FOR UPDATE
  `);
  const order = (orderRes.rows || orderRes)[0];
  if (!order) {
    throw new DomainError('order_not_found', 'Order not found in this tenant and outlet', 404);
  }
  if (order.fulfillment_mode !== 'SeatDelivery') {
    throw new DomainError('invalid_fulfillment_mode', 'Delivery reassignment is only supported for SeatDelivery orders', 409);
  }
  if (order.status !== 'Released') {
    throw new DomainError('invalid_order_transition', `Cannot reassign delivery for order in status '${order.status}'`, 409);
  }

  const targetRes: any = await tx.execute(sql`
    SELECT su."id", su."name", su."role", su."is_active"
    FROM "staff_users" su
    JOIN "staff_outlet_assignments" soa
      ON soa."tenant_id" = su."tenant_id"
     AND soa."staff_user_id" = su."id"
    WHERE su."tenant_id" = ${principal.tenantId}::uuid
      AND su."id" = ${input.newDeliveryStaffId}::uuid
      AND soa."outlet_id" = ${outletId}::uuid
    LIMIT 1
  `);
  const targetUser = (targetRes.rows || targetRes)[0];
  if (!targetUser) {
    throw new DomainError('outlet_access_denied', 'Target delivery employee is not assigned to this outlet', 403);
  }
  if (!targetUser.is_active) {
    throw new DomainError('staff_user_inactive', 'Target delivery employee account is inactive', 403);
  }

  const targetAuthorized = await hasSeatDeliveryReceivePermission(
    tx,
    principal.tenantId,
    outletId,
    input.newDeliveryStaffId,
  );
  if (!targetAuthorized) {
    throw new DomainError('seat_delivery_unauthorized', 'Target employee does not hold seat_delivery.receive permission', 403);
  }

  await tx.execute(sql`
    UPDATE "orders"
    SET "assigned_delivery_staff_id" = ${input.newDeliveryStaffId}::uuid
        ${hasAcceptedAtCol ? sql`, "delivery_assignment_accepted_at" = NULL` : sql``}
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${orderId}::uuid
  `);

  await appendOrderDeliveryAuditEvent(tx, {
    tenantId: principal.tenantId,
    outletId,
    orderId,
    eventType: 'DELIVERY_REASSIGNED',
    actorStaffId: principal.userId,
    recipientStaffId: input.newDeliveryStaffId,
    notes: reason,
    payload: {
      orderId,
      outletId,
      previousDeliveryStaffId: order.assigned_delivery_staff_id ?? null,
      previousAcceptedAt: order.delivery_assignment_accepted_at
        ? new Date(order.delivery_assignment_accepted_at).toISOString()
        : null,
      newDeliveryStaffId: input.newDeliveryStaffId,
      newDeliveryStaffName: targetUser.name,
      reason,
    },
  });

  return {
    orderId,
    outletId,
    previousDeliveryStaffId: order.assigned_delivery_staff_id ?? null,
    assignedDeliveryStaffId: input.newDeliveryStaffId,
    reason,
  };
}

export interface AcceptSeatDeliveryResult {
  orderId: string;
  outletId: string;
  assignedDeliveryStaffId: string;
  acceptedAt: string;
  idempotentReplay: boolean;
}

/**
 * Independent recipient acceptance of an assigned Cinema SeatDelivery handover.
 * Derives accepting identity strictly from the authenticated StaffPrincipal.
 */
export async function acceptSeatDeliveryHandoverOperation(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
  orderId: string,
): Promise<AcceptSeatDeliveryResult> {
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidRegex.test(outletId) || !uuidRegex.test(orderId)) {
    throw new DomainError('invalid_identifier', 'Outlet ID and Order ID must be valid UUIDs', 400);
  }

  // Verify active staff account and outlet assignment
  const staffRes: any = await tx.execute(sql`
    SELECT "is_active" FROM "staff_users"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "id" = ${principal.userId}::uuid
    LIMIT 1
  `);
  const staffRow = (staffRes.rows || staffRes)[0];
  if (!staffRow || !staffRow.is_active) {
    throw new DomainError('staff_user_inactive', 'Staff account is inactive', 403);
  }

  await ensureOutletAssignedUnlessTenantWideBo(tx, principal, outletId);

  const hasPerm = await hasSeatDeliveryReceivePermission(tx, principal.tenantId, outletId, principal.userId);
  if (!hasPerm) {
    throw new DomainError(
      'seat_delivery_unauthorized',
      'Staff member does not hold seat_delivery.receive permission to accept delivery assignment',
      403,
    );
  }

  const colRes: any = await tx.execute(sql`
    SELECT
      COUNT(*) FILTER (WHERE attname = 'assigned_delivery_staff_id')::int AS has_ads,
      COUNT(*) FILTER (WHERE attname = 'delivery_assignment_accepted_at')::int AS has_acc
    FROM pg_attribute
    WHERE attrelid = 'orders'::regclass
      AND attname IN ('assigned_delivery_staff_id', 'delivery_assignment_accepted_at')
      AND NOT attisdropped
  `);
  const colFlags = (colRes.rows || colRes)[0];
  if (Number(colFlags?.has_ads ?? 0) === 0 || Number(colFlags?.has_acc ?? 0) === 0) {
    throw new DomainError('schema_upgrade_required', 'Delivery assignment acceptance columns are not yet present', 501);
  }

  // Rank 4: Lock order row FOR UPDATE
  const orderRes: any = await tx.execute(sql`
    SELECT "id", "outlet_id", "status", "fulfillment_mode", "assigned_delivery_staff_id", "delivery_assignment_accepted_at"
    FROM "orders"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${orderId}::uuid
    FOR UPDATE
  `);
  const order = (orderRes.rows || orderRes)[0];
  if (!order) {
    throw new DomainError('order_not_found', 'Order not found in this tenant and outlet', 404);
  }
  if (order.fulfillment_mode !== 'SeatDelivery') {
    throw new DomainError('invalid_fulfillment_mode', 'Delivery acceptance is only supported for SeatDelivery orders', 409);
  }
  if (order.status !== 'Released') {
    throw new DomainError('invalid_order_transition', `Cannot accept delivery for order in status '${order.status}'`, 409);
  }
  if (!order.assigned_delivery_staff_id) {
    throw new DomainError('delivery_not_assigned', 'Order has not been assigned to a delivery employee yet', 409);
  }
  if (order.assigned_delivery_staff_id !== principal.userId) {
    throw new DomainError(
      'delivery_assigned_to_other_staff',
      'Only the assigned delivery employee can accept this handover',
      403,
    );
  }
  if (order.delivery_assignment_accepted_at) {
    return {
      orderId,
      outletId,
      assignedDeliveryStaffId: principal.userId,
      acceptedAt: new Date(order.delivery_assignment_accepted_at).toISOString(),
      idempotentReplay: true,
    };
  }

  // Verify kitchen handover has ready/handed-over items
  const aggRes: any = await tx.execute(sql`
    SELECT COALESCE(SUM(kti."handed_over_quantity"), 0)::int AS total_handed_over
    FROM "kitchen_tickets" kt
    JOIN "kitchen_ticket_items" kti ON kti."ticket_id" = kt."id"
    WHERE kt."tenant_id" = ${principal.tenantId}::uuid
      AND kt."outlet_id" = ${outletId}::uuid
      AND kt."order_id" = ${orderId}::uuid
  `);
  if (Number((aggRes.rows || aggRes)[0]?.total_handed_over ?? 0) <= 0) {
    throw new DomainError('kitchen_handover_incomplete', 'Order has no handed-over items eligible for acceptance', 409);
  }

  const updRes: any = await tx.execute(sql`
    UPDATE "orders"
    SET "delivery_assignment_accepted_at" = NOW()
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${orderId}::uuid
      AND "assigned_delivery_staff_id" = ${principal.userId}::uuid
      AND "delivery_assignment_accepted_at" IS NULL
    RETURNING "delivery_assignment_accepted_at"
  `);
  const acceptedAt = new Date((updRes.rows || updRes)[0].delivery_assignment_accepted_at).toISOString();

  await appendOrderDeliveryAuditEvent(tx, {
    tenantId: principal.tenantId,
    outletId,
    orderId,
    eventType: 'DELIVERY_ASSIGNMENT_ACCEPTED',
    actorStaffId: principal.userId,
    recipientStaffId: principal.userId,
    notes: 'Assigned delivery employee accepted handover custody',
    payload: {
      orderId,
      outletId,
      acceptingStaffId: principal.userId,
      acceptedAt,
    },
  });

  return {
    orderId,
    outletId,
    assignedDeliveryStaffId: principal.userId,
    acceptedAt,
    idempotentReplay: false,
  };
}

export interface DeliverSeatOrderResult {
  order: {
    id: string;
    outletId: string;
    status: string;
    fulfillmentMode: string;
    screenId: string | null;
    screenLabel: string | null;
    seatNumber: string | null;
    assignedDeliveryStaffId?: string | null;
    deliveredAt: string | null;
    deliveredByStaffId: string | null;
    terminalAt: string | null;
  };
  idempotentReplay: boolean;
}

/**
 * Confirms customer seat delivery for a cinema SeatDelivery order and transitions
 * it from Released -> Completed after all kitchen tickets have been handed over.
 * Enforces assigned delivery employee ownership unless an authorized manager
 * provides an explicit override with a recorded reason.
 * Never modifies bills, payments, or table sessions.
 */
export async function deliverSeatOrderOperation(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
  orderId: string,
  _idempotencyKey?: string,
  options?: {
    managerOverride?: boolean | undefined;
    overrideReason?: string | undefined;
  },
): Promise<DeliverSeatOrderResult> {
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidRegex.test(outletId) || !uuidRegex.test(orderId)) {
    throw new DomainError('invalid_identifier', 'Outlet ID and Order ID must be valid UUIDs', 400);
  }

  const isManager = isDeliveryManagerRole(principal, outletId);
  const isAuthorizedOverrideAttempt = Boolean(options?.managerOverride) && isManager;
  const hasReceivePerm = await hasSeatDeliveryReceivePermission(tx, principal.tenantId, outletId, principal.userId);

  if (!hasReceivePerm && !isAuthorizedOverrideAttempt) {
    throw new DomainError(
      'seat_delivery_unauthorized',
      'Staff member does not hold seat_delivery.receive permission to complete seat delivery (use authorized manager override if applicable)',
      403,
    );
  }

  await ensureOutletAssignedUnlessTenantWideBo(tx, principal, outletId);

  const deliveryColRes: any = await tx.execute(sql`
    SELECT
      COUNT(*) FILTER (WHERE attname IN ('delivered_at', 'delivered_by_staff_id'))::int AS delivery_cnt,
      COUNT(*) FILTER (WHERE attname = 'assigned_delivery_staff_id')::int AS assigned_cnt,
      COUNT(*) FILTER (WHERE attname = 'delivery_assignment_accepted_at')::int AS accepted_cnt
    FROM pg_attribute
    WHERE attrelid = 'orders'::regclass
      AND attname IN ('delivered_at', 'delivered_by_staff_id', 'assigned_delivery_staff_id', 'delivery_assignment_accepted_at')
      AND NOT attisdropped
  `);
  const deliveryColCounts = (deliveryColRes.rows || deliveryColRes)[0];
  const hasDeliveryCols = Number(deliveryColCounts?.delivery_cnt ?? 0) === 2;
  const hasAssignedDeliveryCol = Number(deliveryColCounts?.assigned_cnt ?? 0) === 1;
  const hasAcceptedAtCol = Number(deliveryColCounts?.accepted_cnt ?? 0) === 1;

  // Rank 4: Lock order row FOR UPDATE
  const orderRes: any = await tx.execute(sql`
    SELECT
      "id",
      "outlet_id",
      "status",
      "fulfillment_mode",
      "screen_id",
      "screen_label",
      "seat_number",
      "terminal_at"
      ${hasDeliveryCols ? sql`, "delivered_at", "delivered_by_staff_id"` : sql``}
      ${hasAssignedDeliveryCol ? sql`, "assigned_delivery_staff_id"` : sql``}
      ${hasAcceptedAtCol ? sql`, "delivery_assignment_accepted_at"` : sql``}
    FROM "orders"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${orderId}::uuid
    FOR UPDATE
  `);
  const order = (orderRes.rows || orderRes)[0];
  if (!order) {
    throw new DomainError('order_not_found', 'Order not found in this tenant and outlet', 404);
  }

  if (order.fulfillment_mode !== 'SeatDelivery') {
    throw new DomainError(
      'invalid_fulfillment_mode',
      'Seat delivery confirmation is only supported for SeatDelivery orders',
      409,
    );
  }

  // Idempotent replay if already Completed
  if (order.status === 'Completed') {
    return {
      order: {
        id: order.id,
        outletId: order.outlet_id,
        status: order.status,
        fulfillmentMode: order.fulfillment_mode,
        screenId: order.screen_id ?? null,
        screenLabel: order.screen_label ?? null,
        seatNumber: order.seat_number ?? null,
        assignedDeliveryStaffId: order.assigned_delivery_staff_id ?? null,
        deliveredAt: order.delivered_at ? new Date(order.delivered_at).toISOString() : null,
        deliveredByStaffId: order.delivered_by_staff_id ?? null,
        terminalAt: order.terminal_at ? new Date(order.terminal_at).toISOString() : null,
      },
      idempotentReplay: true,
    };
  }

  if (order.status !== 'Released') {
    throw new DomainError(
      'invalid_order_transition',
      `Cannot confirm seat delivery for order in status '${order.status}'`,
      409,
    );
  }

  // Verify kitchen handover is complete across all tickets/items before assignment/acceptance checks
  const aggRes: any = await tx.execute(sql`
    SELECT
      COUNT(DISTINCT kt.id)::int AS ticket_count,
      COUNT(DISTINCT kt.id) FILTER (WHERE kt.status NOT IN ('HandedOver', 'Cancelled'))::int AS pending_ticket_count,
      COALESCE(SUM(kti.handed_over_quantity), 0)::int AS total_handed_over,
      COALESCE(SUM(kti.awaiting_fulfillment_quantity), 0)::int AS total_awaiting
    FROM "kitchen_tickets" kt
    JOIN "kitchen_ticket_items" kti ON kti."ticket_id" = kt."id"
    WHERE kt."tenant_id" = ${principal.tenantId}::uuid
      AND kt."outlet_id" = ${outletId}::uuid
      AND kt."order_id" = ${orderId}::uuid
  `);
  const agg = (aggRes.rows || aggRes)[0];
  if (
    Number(agg?.ticket_count ?? 0) === 0 ||
    Number(agg?.pending_ticket_count ?? 0) > 0 ||
    Number(agg?.total_awaiting ?? 0) > 0 ||
    Number(agg?.total_handed_over ?? 0) <= 0
  ) {
    throw new DomainError(
      'kitchen_handover_incomplete',
      'Order cannot be marked delivered before all kitchen tickets have completed handover',
      409,
    );
  }

  // Enforce assigned delivery employee ownership + independent acceptance (with explicit manager override + reason)
  if (
    isAuthorizedOverrideAttempt ||
    (hasAssignedDeliveryCol && order.assigned_delivery_staff_id && order.assigned_delivery_staff_id !== principal.userId)
  ) {
    if (!isManager) {
      throw new DomainError(
        'delivery_assigned_to_other_staff',
        'This order is assigned to another delivery employee; only the assigned employee or an authorized manager with override reason can complete delivery',
        403,
      );
    }
    const overrideReason = (options?.overrideReason || '').trim();
    if (!options?.managerOverride || !overrideReason) {
      throw new DomainError(
        'manager_override_reason_required',
        'Order is assigned to another delivery employee; explicit manager override and a non-empty reason are required',
        409,
      );
    }

    await appendOrderDeliveryAuditEvent(tx, {
      tenantId: principal.tenantId,
      outletId,
      orderId,
      eventType: 'DELIVERY_MANAGER_OVERRIDE',
      actorStaffId: principal.userId,
      recipientStaffId: order.assigned_delivery_staff_id ?? null,
      notes: overrideReason,
      payload: {
        orderId,
        outletId,
        assignedDeliveryStaffId: order.assigned_delivery_staff_id ?? null,
        deliveredByStaffId: principal.userId,
        overrideReason,
      },
    });
  } else if (hasAcceptedAtCol && hasAssignedDeliveryCol) {
    if (!order.assigned_delivery_staff_id) {
      throw new DomainError(
        'delivery_not_assigned',
        'Order must be assigned to an eligible delivery employee before seat delivery',
        409,
      );
    }
    if (!order.delivery_assignment_accepted_at) {
      throw new DomainError(
        'delivery_acceptance_required',
        'Assigned delivery employee must accept handover before completing seat delivery',
        409,
      );
    }
  }

  const updateRes: any = hasDeliveryCols
    ? await tx.execute(sql`
        UPDATE "orders"
        SET "status" = 'Completed',
            "delivered_at" = COALESCE("delivered_at", NOW()),
            "delivered_by_staff_id" = COALESCE("delivered_by_staff_id", ${principal.userId}::uuid),
            "terminal_at" = COALESCE("terminal_at", NOW())
        WHERE "tenant_id" = ${principal.tenantId}::uuid
          AND "outlet_id" = ${outletId}::uuid
          AND "id" = ${orderId}::uuid
          AND "status" = 'Released'
        RETURNING "id", "outlet_id", "status", "fulfillment_mode", "screen_id", "screen_label", "seat_number", "delivered_at", "delivered_by_staff_id", "terminal_at"
          ${hasAssignedDeliveryCol ? sql`, "assigned_delivery_staff_id"` : sql``}
      `)
    : await tx.execute(sql`
        UPDATE "orders"
        SET "status" = 'Completed',
            "terminal_at" = COALESCE("terminal_at", NOW())
        WHERE "tenant_id" = ${principal.tenantId}::uuid
          AND "outlet_id" = ${outletId}::uuid
          AND "id" = ${orderId}::uuid
          AND "status" = 'Released'
        RETURNING "id", "outlet_id", "status", "fulfillment_mode", "screen_id", "screen_label", "seat_number", "terminal_at"
      `);

  const updated = (updateRes.rows || updateRes)[0];

  await appendOrderDeliveryAuditEvent(tx, {
    tenantId: principal.tenantId,
    outletId,
    orderId,
    eventType: 'DELIVERY_COMPLETED',
    actorStaffId: principal.userId,
    recipientStaffId: updated.delivered_by_staff_id ?? principal.userId,
    notes: 'SeatDelivery order delivered to seat',
    payload: {
      orderId,
      outletId,
      assignedDeliveryStaffId: updated.assigned_delivery_staff_id ?? null,
      deliveredByStaffId: updated.delivered_by_staff_id ?? principal.userId,
      deliveredAt: updated.delivered_at ? new Date(updated.delivered_at).toISOString() : new Date().toISOString(),
    },
  });

  return {
    order: {
      id: updated.id,
      outletId: updated.outlet_id,
      status: updated.status,
      fulfillmentMode: updated.fulfillment_mode,
      screenId: updated.screen_id ?? null,
      screenLabel: updated.screen_label ?? null,
      seatNumber: updated.seat_number ?? null,
      assignedDeliveryStaffId: updated.assigned_delivery_staff_id ?? null,
      deliveredAt: updated.delivered_at ? new Date(updated.delivered_at).toISOString() : null,
      deliveredByStaffId: updated.delivered_by_staff_id ?? null,
      terminalAt: updated.terminal_at ? new Date(updated.terminal_at).toISOString() : null,
    },
    idempotentReplay: false,
  };
}
