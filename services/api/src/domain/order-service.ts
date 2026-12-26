import { sql } from 'drizzle-orm';
import crypto from 'node:crypto';
import { DomainError } from '../plugins/error-handler.ts';
import {
  canonicalizeOrderSubmissionPayload,
  lockValidateAndPriceOrderItems,
} from './modifier-service.ts';
import type {
  CustomerOrderResult,
  OrderLineItemSnapshot,
  OrderLineModifierSelectionInput,
} from './types.ts';

export interface SubmitOrderInput {
  tenantId: string;
  outletId: string;
  contextId: string;
  guestSessionId?: string | null;
  screenId?: string | null;
  screenLabel?: string | null;
  seatNumber?: string | null;
  fulfillmentMode?: string | null;
  customerNotes?: string | null;
  items: Array<{
    itemId: string;
    quantity: number;
    notes?: string | null;
    modifiers?: OrderLineModifierSelectionInput[] | null;
  }>;
  idempotencyKey: string;
}

/**
 * ASSO QR ORDER — Customer Order Submission Service
 *
 * Requirements:
 * 1. Checks and reserves Idempotency-Key.
 * 2. Validates that requested items belong to the tenant and are active & available at this outlet.
 * 3. Snapshots item name and current outlet base price immutably in integer paise.
 * 4. Calculates subtotal and payable total (tax is disabled in initial slice -> 0).
 * 5. Creates persisted order with status 'AwaitingStaffAcceptance', daily_order_number = NULL,
 *    bill_id = NULL, session_id = NULL, business_date = NULL.
 * 6. Generates scoped tracking token for customer view.
 * 7. Records cached response in idempotency_keys.
 */
export async function submitCustomerOrder(
  tx: any,
  input: SubmitOrderInput,
): Promise<CustomerOrderResult> {
  const {
    tenantId,
    outletId,
    contextId,
    items,
    idempotencyKey,
    customerNotes,
    guestSessionId,
    screenId = null,
    screenLabel = null,
    seatNumber = null,
    fulfillmentMode = null,
  } = input;

  if (!idempotencyKey || typeof idempotencyKey !== 'string' || idempotencyKey.trim() === '') {
    throw new DomainError('idempotency_key_required', 'An Idempotency-Key header is required', 400);
  }
  if (!items || !Array.isArray(items) || items.length === 0) {
    throw new DomainError('order_items_empty', 'Order must contain at least one line item', 400);
  }

  // Canonicalize & validate payload (incl. duplicate group/option rejection) BEFORE idempotency reservation
  const { normalizedItems, normalizedCustomerNotes, requestHash } =
    canonicalizeOrderSubmissionPayload({
      outletId,
      contextId,
      customerNotes,
      items,
    });

  // 1. Check idempotency record
  const idemRes: any = await tx.execute(sql`
    SELECT "id", "request_hash", "response_status", "response_body"
    FROM "idempotency_keys"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "scope" = 'customer_order_submission'
      AND "idempotency_key" = ${idempotencyKey}
    LIMIT 1
  `);
  const idemRows = idemRes.rows || idemRes;

  if (idemRows && idemRows.length > 0) {
    const existing = idemRows[0];
    if (existing.request_hash !== requestHash) {
      throw new DomainError(
        'idempotency_conflict',
        'Idempotency key reuse with differing payload',
        409,
      );
    }
    if (existing.response_status && existing.response_body) {
      // Replay completed response
      return JSON.parse(existing.response_body) as CustomerOrderResult;
    }
    throw new DomainError(
      'idempotency_in_flight',
      'A request with this idempotency key is currently processing',
      409,
    );
  }

  // Reserve idempotency key in-flight
  await tx.execute(sql`
    INSERT INTO "idempotency_keys" (
      "tenant_id", "outlet_id", "scope", "idempotency_key", "request_hash", "expires_at"
    ) VALUES (
      ${tenantId}::uuid, ${outletId}::uuid, 'customer_order_submission', ${idempotencyKey}, ${requestHash}, NOW() + INTERVAL '24 hours'
    )
  `);

  // 2. Lock L1→L2→L3→L4→L5 FOR SHARE, validate modifier rules, price in BigInt integer paise
  const priced = await lockValidateAndPriceOrderItems(tx, {
    tenantId,
    outletId,
    normalizedItems,
    notFoundStatus: 422,
    unavailableStatus: 422,
  });

  const subtotalPaise = priced.subtotalPaise;
  const lineSnapshots: OrderLineItemSnapshot[] = priced.lines.map((line) => ({
    itemId: line.itemId,
    itemName: line.itemName,
    basePricePaise: line.basePricePaise,
    quantity: line.quantity,
    modifierSubtotalPaise: line.modifierSubtotalPaise,
    lineSubtotalPaise: line.lineSubtotalPaise,
    taxPaise: line.taxPaise,
    notes: line.notes,
    modifiersSnapshot: line.modifierSelectionSnapshot,
  }));

  const taxPaise = 0;
  const totalPaise = subtotalPaise + taxPaise;
  const orderId = crypto.randomUUID();
  const trackingToken = `trk_${crypto.randomBytes(24).toString('base64url')}`;

  // 3. Persist order with canonical pending dine-in state (or cinema SeatDelivery when 0031 columns exist)
  const cinemaColRes: any = await tx.execute(sql`
    SELECT COUNT(*)::int AS cnt
    FROM pg_attribute
    WHERE attrelid = 'orders'::regclass
      AND attname IN ('screen_id', 'screen_label', 'seat_number', 'fulfillment_mode')
      AND NOT attisdropped
  `);
  const hasCinemaCols = Number((cinemaColRes.rows || cinemaColRes)[0]?.cnt ?? 0) === 4;

  if (hasCinemaCols) {
    await tx.execute(sql`
      INSERT INTO "orders" (
        "id",
        "tenant_id",
        "outlet_id",
        "context_id",
        "guest_session_id",
        "screen_id",
        "screen_label",
        "seat_number",
        "fulfillment_mode",
        "status",
        "subtotal_paise",
        "tax_paise",
        "total_paise",
        "customer_notes",
        "tracking_token"
      ) VALUES (
        ${orderId}::uuid,
        ${tenantId}::uuid,
        ${outletId}::uuid,
        ${contextId}::uuid,
        ${guestSessionId ? sql`${guestSessionId}::uuid` : null},
        ${screenId ? sql`${screenId}::uuid` : null},
        ${screenLabel},
        ${seatNumber},
        ${fulfillmentMode},
        'AwaitingStaffAcceptance',
        ${subtotalPaise},
        ${taxPaise},
        ${totalPaise},
        ${normalizedCustomerNotes},
        ${trackingToken}
      )
    `);
  } else {
    await tx.execute(sql`
      INSERT INTO "orders" (
        "id",
        "tenant_id",
        "outlet_id",
        "context_id",
        "guest_session_id",
        "status",
        "subtotal_paise",
        "tax_paise",
        "total_paise",
        "customer_notes",
        "tracking_token"
      ) VALUES (
        ${orderId}::uuid,
        ${tenantId}::uuid,
        ${outletId}::uuid,
        ${contextId}::uuid,
        ${guestSessionId ? sql`${guestSessionId}::uuid` : null},
        'AwaitingStaffAcceptance',
        ${subtotalPaise},
        ${taxPaise},
        ${totalPaise},
        ${normalizedCustomerNotes},
        ${trackingToken}
      )
    `);
  }

  // 4. Persist order line snapshots (with frozen placement-time modifier JSONB when 0030 columns exist)
  for (const line of priced.lines) {
    if (priced.hasModifierColumns) {
      await tx.execute(sql`
        INSERT INTO "order_lines" (
          "id",
          "tenant_id",
          "order_id",
          "menu_item_id",
          "snapshot_item_name",
          "snapshot_base_price_paise",
          "quantity",
          "modifier_subtotal_paise",
          "line_subtotal_paise",
          "tax_paise",
          "notes",
          "modifier_selection_snapshot"
        ) VALUES (
          ${crypto.randomUUID()}::uuid,
          ${tenantId}::uuid,
          ${orderId}::uuid,
          ${line.itemId}::uuid,
          ${line.itemName},
          ${line.basePricePaise},
          ${line.quantity},
          ${line.modifierSubtotalPaise},
          ${line.lineSubtotalPaise},
          ${line.taxPaise},
          ${line.notes},
          ${JSON.stringify(line.modifierSelectionSnapshot)}::jsonb
        )
      `);
    } else {
      await tx.execute(sql`
        INSERT INTO "order_lines" (
          "id",
          "tenant_id",
          "order_id",
          "menu_item_id",
          "snapshot_item_name",
          "snapshot_base_price_paise",
          "quantity",
          "line_subtotal_paise",
          "tax_paise",
          "notes"
        ) VALUES (
          ${crypto.randomUUID()}::uuid,
          ${tenantId}::uuid,
          ${orderId}::uuid,
          ${line.itemId}::uuid,
          ${line.itemName},
          ${line.basePricePaise},
          ${line.quantity},
          ${line.lineSubtotalPaise},
          ${line.taxPaise},
          ${line.notes}
        )
      `);
    }
  }

  const result: CustomerOrderResult = {
    id: orderId,
    status: 'AwaitingStaffAcceptance',
    dailyOrderNumber: null,
    billId: null,
    sessionId: null,
    subtotalPaise,
    taxPaise,
    taxBreakdown: {
      cgstPaise: 0,
      sgstPaise: 0,
    },
    totalPaise,
    currency: 'INR',
    customerNotes: normalizedCustomerNotes,
    trackingToken,
    screenId: hasCinemaCols ? screenId : null,
    screenLabel: hasCinemaCols ? screenLabel : null,
    seatNumber: hasCinemaCols ? seatNumber : null,
    fulfillmentMode: hasCinemaCols ? fulfillmentMode : null,
    items: lineSnapshots,
    createdAt: new Date().toISOString(),
  };

  // 5. Cache completed response in idempotency_keys
  await tx.execute(sql`
    UPDATE "idempotency_keys"
    SET "response_status" = 201,
        "response_body" = ${JSON.stringify(result)}
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "scope" = 'customer_order_submission'
      AND "idempotency_key" = ${idempotencyKey}
  `);

  return result;
}
