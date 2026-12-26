import { sql } from 'drizzle-orm';
import crypto from 'node:crypto';
import { DomainError } from '../plugins/error-handler.ts';
import { RbacError, authorize } from './rbac-service.ts';
import type { StaffPrincipal } from '../../../../packages/db/src/infra/transaction-context.ts';
import { normalizePaymentReference } from './payment-service.ts';
import { generateKitchenTicketsForOrderAtomic } from './kitchen-service.ts';
import {
  canonicalizeOrderSubmissionPayload,
  lockValidateAndPriceOrderItems,
  materializeAndVerifyOrderLineModifiers,
} from './modifier-service.ts';
import type { OrderLineModifierSelectionInput } from './types.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ── Types & Interfaces ──────────────────────────────────────────────────────

export interface SubmitPayFirstOrderInput {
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

export interface PayFirstOrderResult {
  orderId: string;
  tenantId: string;
  outletId: string;
  contextId: string;
  status: string;
  subtotalPaise: number;
  taxPaise: number;
  totalPaise: number;
  expiresAt: string;
  holdUntil: string | null;
  needsManagerResolution: boolean;
  screenId?: string | null;
  screenLabel?: string | null;
  seatNumber?: string | null;
  fulfillmentMode?: string | null;
  trackingToken: string;
  createdAt: string;
}

export interface InitiatePaymentIntentInput {
  tenantId: string;
  outletId: string;
  orderId: string;
  paymentMethod?: 'UPI' | 'Card';
  provider?: string;
  idempotencyKey: string;
}

export interface PaymentIntentResult {
  paymentIntentId: string;
  orderId: string;
  provider: string;
  providerIntentId: string;
  paymentMethod: string;
  amountPaise: number;
  amountReceivedPaise: number;
  status: string;
  qrData: string;
  expiresAt: string;
  holdUntil: string;
  holdExtensionCount: number;
  createdAt: string;
}

export interface ProcessingHeartbeatInput {
  tenantId: string;
  outletId: string;
  orderId: string;
  providerIntentId?: string | null;
  idempotencyKey: string;
}

export interface ProcessingHeartbeatResult {
  orderId: string;
  status: string;
  holdUntil: string;
  holdExtensionCount: number;
  extended: boolean;
}

export interface ProviderPaymentCallbackInput {
  tenantId: string;
  outletId: string;
  orderId: string;
  providerIntentId: string;
  providerCaptureId: string;
  providerReference?: string | null;
  amountPaise: number;
  currency?: string | undefined;
  paymentMethod: 'UPI' | 'Card' | 'Cash';
  idempotencyKey: string;
}

export interface ProviderPaymentCallbackResult {
  outcome: 'order_released' | 'partially_funded' | 'routed_to_external_receipt' | 'pending_manager_resolution';
  orderId: string;
  status: string;
  totalReceivedPaise: number;
  payablePaise: number;
  externalReceiptId?: string | null;
  releaseDetails?: any;
  isReplay?: boolean;
}

export interface ManagerResolutionOrderSummary {
  orderId: string;
  tenantId: string;
  outletId: string;
  contextId: string;
  contextLabel: string;
  status: string;
  subtotalPaise: number;
  taxPaise: number;
  totalPayablePaise: number;
  totalReceivedPaise: number;
  remainingBalancePaise: number;
  needsManagerResolution: boolean;
  createdAt: string;
  expiresAt: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. CUSTOMER PAY-FIRST ORDER SUBMISSION
// ─────────────────────────────────────────────────────────────────────────────

export async function submitPayFirstOrderOperation(
  tx: any,
  input: SubmitPayFirstOrderInput,
): Promise<PayFirstOrderResult> {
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

  // Shared canonical validation & idempotency hashing (incl. duplicate group/option rejection) BEFORE reservation
  const { normalizedItems, normalizedCustomerNotes, requestHash } =
    canonicalizeOrderSubmissionPayload({
      outletId,
      contextId,
      customerNotes,
      items,
    });

  // Idempotency check
  const idemRes: any = await tx.execute(sql`
    SELECT "id", "request_hash", "response_status", "response_body"
    FROM "idempotency_keys"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "scope" = 'customer_pay_first_order_submission'
      AND "idempotency_key" = ${idempotencyKey}
    LIMIT 1
  `);
  const idemRows = idemRes.rows || idemRes;

  if (idemRows && idemRows.length > 0) {
    const existing = idemRows[0];
    if (existing.request_hash !== requestHash) {
      throw new DomainError('idempotency_conflict', 'Idempotency key reuse with differing payload', 409);
    }
    if (existing.response_status && existing.response_body) {
      return JSON.parse(existing.response_body) as PayFirstOrderResult;
    }
    throw new DomainError('idempotency_in_flight', 'A request with this idempotency key is currently processing', 409);
  }

  // Reserve idempotency key
  await tx.execute(sql`
    INSERT INTO "idempotency_keys" (
      "tenant_id", "outlet_id", "scope", "idempotency_key", "request_hash", "expires_at"
    ) VALUES (
      ${tenantId}::uuid, ${outletId}::uuid, 'customer_pay_first_order_submission', ${idempotencyKey}, ${requestHash}, NOW() + INTERVAL '24 hours'
    )
  `);

  // Validate context
  const contextRes: any = await tx.execute(sql`
    SELECT "id", "label", "is_active", "context_type"
    FROM "service_contexts"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${contextId}::uuid
  `);
  const contextRows = contextRes.rows || contextRes;
  if (!contextRows || contextRows.length === 0) {
    throw new DomainError('context_not_found', 'Service context not found in this outlet', 404);
  }
  if (!contextRows[0].is_active) {
    throw new DomainError('context_inactive', 'Service context is inactive', 400);
  }

  // Lock L1→L2→L3→L4→L5 FOR SHARE, validate modifier rules, price in BigInt integer paise
  const priced = await lockValidateAndPriceOrderItems(tx, {
    tenantId,
    outletId,
    normalizedItems,
    notFoundStatus: 404,
    unavailableStatus: 400,
  });

  const subtotalPaise = priced.subtotalPaise;
  const lineSnapshots = priced.lines;

  const taxPaise = 0; // Tax disabled in development slice (B-01)
  const totalPaise = subtotalPaise + taxPaise;

  const orderId = crypto.randomUUID();
  const trackingToken = crypto.randomBytes(16).toString('hex');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 15 * 60 * 1000); // 15-minute baseline

  const cinemaColRes: any = await tx.execute(sql`
    SELECT COUNT(*)::int AS cnt
    FROM pg_attribute
    WHERE attrelid = 'orders'::regclass
      AND attname IN ('screen_id', 'screen_label', 'seat_number', 'fulfillment_mode')
      AND NOT attisdropped
  `);
  const hasCinemaCols = Number((cinemaColRes.rows || cinemaColRes)[0]?.cnt ?? 0) === 4;

  // Q-090: Initial order status is 'AwaitingPayment'; table_session_id = NULL, bill_id = NULL
  if (hasCinemaCols) {
    await tx.execute(sql`
      INSERT INTO "orders" (
        "id",
        "tenant_id",
        "outlet_id",
        "context_id",
        "session_id",
        "bill_id",
        "guest_session_id",
        "screen_id",
        "screen_label",
        "seat_number",
        "fulfillment_mode",
        "order_type",
        "status",
        "business_date",
        "daily_order_number",
        "subtotal_paise",
        "tax_paise",
        "total_paise",
        "customer_notes",
        "tracking_token",
        "expires_at",
        "hold_until",
        "hold_extension_count",
        "needs_manager_resolution",
        "created_at"
      ) VALUES (
        ${orderId}::uuid,
        ${tenantId}::uuid,
        ${outletId}::uuid,
        ${contextId}::uuid,
        NULL,
        NULL,
        ${guestSessionId ? sql`${guestSessionId}::uuid` : null},
        ${screenId ? sql`${screenId}::uuid` : null},
        ${screenLabel},
        ${seatNumber},
        ${fulfillmentMode},
        ${fulfillmentMode === 'SeatDelivery' ? 'Takeaway' : 'DineIn'},
        'AwaitingPayment',
        NULL,
        NULL,
        ${subtotalPaise},
        ${taxPaise},
        ${totalPaise},
        ${normalizedCustomerNotes},
        ${trackingToken},
        ${expiresAt.toISOString()}::timestamptz,
        NULL,
        0,
        FALSE,
        ${now.toISOString()}::timestamptz
      )
    `);
  } else {
    await tx.execute(sql`
      INSERT INTO "orders" (
        "id",
        "tenant_id",
        "outlet_id",
        "context_id",
        "session_id",
        "bill_id",
        "guest_session_id",
        "order_type",
        "status",
        "business_date",
        "daily_order_number",
        "subtotal_paise",
        "tax_paise",
        "total_paise",
        "customer_notes",
        "tracking_token",
        "expires_at",
        "hold_until",
        "hold_extension_count",
        "needs_manager_resolution",
        "created_at"
      ) VALUES (
        ${orderId}::uuid,
        ${tenantId}::uuid,
        ${outletId}::uuid,
        ${contextId}::uuid,
        NULL,
        NULL,
        ${guestSessionId ? sql`${guestSessionId}::uuid` : null},
        'DineIn',
        'AwaitingPayment',
        NULL,
        NULL,
        ${subtotalPaise},
        ${taxPaise},
        ${totalPaise},
        ${normalizedCustomerNotes},
        ${trackingToken},
        ${expiresAt.toISOString()}::timestamptz,
        NULL,
        0,
        FALSE,
        ${now.toISOString()}::timestamptz
      )
    `);
  }

  for (const line of lineSnapshots) {
    if (priced.hasModifierColumns) {
      await tx.execute(sql`
        INSERT INTO "order_lines" (
          "id", "tenant_id", "order_id", "menu_item_id", "snapshot_item_name",
          "snapshot_base_price_paise", "quantity", "modifier_subtotal_paise",
          "line_subtotal_paise", "tax_paise", "notes", "modifier_selection_snapshot"
        ) VALUES (
          gen_random_uuid(), ${tenantId}::uuid, ${orderId}::uuid, ${line.itemId}::uuid,
          ${line.itemName}, ${line.basePricePaise}, ${line.quantity}, ${line.modifierSubtotalPaise},
          ${line.lineSubtotalPaise}, 0, ${line.notes},
          ${JSON.stringify(line.modifierSelectionSnapshot)}::jsonb
        )
      `);
    } else {
      await tx.execute(sql`
        INSERT INTO "order_lines" (
          "id", "tenant_id", "order_id", "menu_item_id", "snapshot_item_name",
          "snapshot_base_price_paise", "quantity", "line_subtotal_paise", "tax_paise", "notes"
        ) VALUES (
          gen_random_uuid(), ${tenantId}::uuid, ${orderId}::uuid, ${line.itemId}::uuid,
          ${line.itemName}, ${line.basePricePaise}, ${line.quantity}, ${line.lineSubtotalPaise},
          0, ${line.notes}
        )
      `);
    }
  }

  const result: PayFirstOrderResult = {
    orderId,
    tenantId,
    outletId,
    contextId,
    status: 'AwaitingPayment',
    subtotalPaise,
    taxPaise,
    totalPaise,
    expiresAt: expiresAt.toISOString(),
    holdUntil: null,
    needsManagerResolution: false,
    screenId: hasCinemaCols ? screenId : null,
    screenLabel: hasCinemaCols ? screenLabel : null,
    seatNumber: hasCinemaCols ? seatNumber : null,
    fulfillmentMode: hasCinemaCols ? fulfillmentMode : null,
    trackingToken,
    createdAt: now.toISOString(),
  };

  await tx.execute(sql`
    UPDATE "idempotency_keys"
    SET "response_status" = 200,
        "response_body" = ${JSON.stringify(result)}
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "scope" = 'customer_pay_first_order_submission'
      AND "idempotency_key" = ${idempotencyKey}
  `);

  return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. Q-020 AUTOMATED PAYMENT INTENT & HOLD INITIATION
// ─────────────────────────────────────────────────────────────────────────────

export async function initiatePayFirstPaymentIntentOperation(
  tx: any,
  input: InitiatePaymentIntentInput,
): Promise<PaymentIntentResult> {
  const { tenantId, outletId, orderId, paymentMethod = 'UPI', provider = 'mock_upi', idempotencyKey } = input;

  if (!orderId || !UUID_REGEX.test(orderId)) {
    throw new DomainError('invalid_order_id', 'Order ID must be a valid UUID', 400);
  }
  if (!idempotencyKey || typeof idempotencyKey !== 'string' || idempotencyKey.trim() === '') {
    throw new DomainError('idempotency_key_required', 'An Idempotency-Key header is required', 400);
  }

  // Lock order under Rank 4
  const orderRes: any = await tx.execute(sql`
    SELECT "id", "tenant_id", "outlet_id", "context_id", "status", "total_paise",
           "expires_at", "hold_until", "hold_extension_count", "needs_manager_resolution", "created_at"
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

  if (order.outlet_id !== outletId) {
    throw new DomainError('outlet_mismatch', 'Order does not belong to this outlet', 400);
  }
  if (order.status !== 'AwaitingPayment') {
    throw new DomainError('order_not_in_payment_state', `Cannot initiate payment: order is in status '${order.status}'`, 409);
  }
  if (order.needs_manager_resolution) {
    throw new DomainError('order_needs_manager_resolution', 'Cannot initiate new intent: order is in POS manager resolution', 409);
  }

  // Authoritative Database Time Check: Q-020 Option 1 (COALESCE(hold_until, expires_at))
  const timeRes: any = await tx.execute(sql`
    SELECT (clock_timestamp() >= COALESCE(${order.hold_until}::timestamptz, ${order.expires_at}::timestamptz)) AS is_expired,
           clock_timestamp() AS db_now
  `);
  const timeData = (timeRes.rows || timeRes)[0];
  if (timeData.is_expired) {
    // Transition to Expired if 0 payment received
    await evaluateOrderExpiryOperation(tx, { tenantId, outletId, orderId });
    throw new DomainError('order_already_expired', 'Order has expired and cannot accept payment intents', 409);
  }

  // DEF-2E.4B-05: Order-scoped idempotency check with SHA-256 payload hash
  const normalizedPayload = JSON.stringify({
    orderId,
    paymentMethod,
    provider,
    amountPaise: Number(order.total_paise),
  });
  const requestHash = crypto.createHash('sha256').update(normalizedPayload).digest('hex');

  const existingIntentRes: any = await tx.execute(sql`
    SELECT "id", "provider_intent_id", "payment_method", "amount_paise", "amount_received_paise",
           "status", "qr_data", "expires_at", "created_at", "request_hash"
    FROM "payment_intents"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "order_id" = ${orderId}::uuid
      AND "idempotency_key" = ${idempotencyKey}
  `);
  const existingIntentRows = existingIntentRes.rows || existingIntentRes;
  if (existingIntentRows && existingIntentRows.length > 0) {
    const existing = existingIntentRows[0];
    if (existing.request_hash && existing.request_hash !== requestHash) {
      throw new DomainError('idempotency_conflict', 'Idempotency key reuse with differing payload', 409);
    }
    return {
      paymentIntentId: existing.id,
      orderId,
      provider,
      providerIntentId: existing.provider_intent_id,
      paymentMethod: existing.payment_method,
      amountPaise: Number(existing.amount_paise),
      amountReceivedPaise: Number(existing.amount_received_paise),
      status: existing.status,
      qrData: existing.qr_data,
      expiresAt: new Date(existing.expires_at).toISOString(),
      holdUntil: new Date(order.hold_until || existing.expires_at).toISOString(),
      holdExtensionCount: Number(order.hold_extension_count),
      createdAt: new Date(existing.created_at).toISOString(),
    };
  }

  // Calculate Q-020 Initial 3-Minute Hold
  const dbNow = new Date(timeData.db_now);
  const initialHold = new Date(dbNow.getTime() + 3 * 60 * 1000); // t_intent + 3 minutes
  const maxCap = new Date(new Date(order.created_at).getTime() + 25 * 60 * 1000); // 25-minute absolute hard cap
  const effectiveHold = initialHold > maxCap ? maxCap : initialHold;

  const providerIntentId = `PI-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const qrData = `upi://pay?pa=merchant@asso&pn=ASSO%20QR&am=${(Number(order.total_paise) / 100).toFixed(2)}&cu=INR&tr=${providerIntentId}`;
  const intentId = crypto.randomUUID();

  // Update order hold timer
  await tx.execute(sql`
    UPDATE "orders"
    SET "hold_until" = ${effectiveHold.toISOString()}::timestamptz
    WHERE "id" = ${orderId}::uuid
  `);

  // Insert payment intent with request_hash
  await tx.execute(sql`
    INSERT INTO "payment_intents" (
      "id", "tenant_id", "outlet_id", "order_id", "provider", "provider_intent_id",
      "payment_method", "amount_paise", "amount_received_paise", "currency", "status",
      "qr_data", "idempotency_key", "request_hash", "expires_at", "created_at", "updated_at"
    ) VALUES (
      ${intentId}::uuid, ${tenantId}::uuid, ${outletId}::uuid, ${orderId}::uuid, ${provider},
      ${providerIntentId}, ${paymentMethod}, ${Number(order.total_paise)}, 0, 'INR', 'Created',
      ${qrData}, ${idempotencyKey}, ${requestHash}, ${effectiveHold.toISOString()}::timestamptz,
      ${dbNow.toISOString()}::timestamptz, ${dbNow.toISOString()}::timestamptz
    )
  `);

  // Record append-only hold audit event
  await tx.execute(sql`
    INSERT INTO "order_hold_events" (
      "id", "tenant_id", "outlet_id", "order_id", "event_type", "provider_intent_id",
      "hold_until_before", "hold_until_after", "extension_count_before", "extension_count_after",
      "actor_type", "created_at"
    ) VALUES (
      gen_random_uuid(), ${tenantId}::uuid, ${outletId}::uuid, ${orderId}::uuid,
      'InitialHoldCreated', ${providerIntentId},
      ${order.hold_until ? sql`${order.hold_until}::timestamptz` : null},
      ${effectiveHold.toISOString()}::timestamptz,
      ${order.hold_extension_count},
      ${order.hold_extension_count},
      'customer', ${dbNow.toISOString()}::timestamptz
    )
  `);

  return {
    paymentIntentId: intentId,
    orderId,
    provider,
    providerIntentId,
    paymentMethod,
    amountPaise: Number(order.total_paise),
    amountReceivedPaise: 0,
    status: 'Created',
    qrData,
    expiresAt: effectiveHold.toISOString(),
    holdUntil: effectiveHold.toISOString(),
    holdExtensionCount: Number(order.hold_extension_count),
    createdAt: dbNow.toISOString(),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. Q-020 SINGLE PROCESSING EXTENSION (UP TO 3 MINUTES)
// ─────────────────────────────────────────────────────────────────────────────

export async function processProviderProcessingHeartbeatOperation(
  tx: any,
  input: ProcessingHeartbeatInput,
): Promise<ProcessingHeartbeatResult> {
  const { tenantId, outletId, orderId, providerIntentId } = input;

  const orderRes: any = await tx.execute(sql`
    SELECT "id", "status", "expires_at", "hold_until", "hold_extension_count", "created_at"
    FROM "orders"
    WHERE "id" = ${orderId}::uuid
      AND "tenant_id" = ${tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
    FOR UPDATE
  `);
  const orderRows = orderRes.rows || orderRes;
  if (!orderRows || orderRows.length === 0) {
    throw new DomainError('order_not_found', 'Order not found', 404);
  }
  const order = orderRows[0];

  if (order.status !== 'AwaitingPayment') {
    throw new DomainError('order_not_in_payment_state', `Cannot extend hold: order status is '${order.status}'`, 409);
  }

  // Database time check: Q-020 Option 1 (COALESCE(hold_until, expires_at))
  const timeRes: any = await tx.execute(sql`
    SELECT (clock_timestamp() >= COALESCE(${order.hold_until}::timestamptz, ${order.expires_at}::timestamptz)) AS is_expired,
           clock_timestamp() AS db_now
  `);
  const timeData = (timeRes.rows || timeRes)[0];
  if (timeData.is_expired) {
    throw new DomainError('order_already_expired', 'Order has expired; hold cannot be extended', 409);
  }

  // Invariant: Exactly one extension permitted
  if (Number(order.hold_extension_count) >= 1) {
    return {
      orderId,
      status: order.status,
      holdUntil: new Date(order.hold_until).toISOString(),
      holdExtensionCount: Number(order.hold_extension_count),
      extended: false,
    };
  }

  const dbNow = new Date(timeData.db_now);
  // Extension: MIN(t_processing + 3m, expires_at + 10m)
  const candidateExtension = new Date(dbNow.getTime() + 3 * 60 * 1000);
  const extensionCap = new Date(new Date(order.expires_at).getTime() + 10 * 60 * 1000); // 10m beyond original expiry
  const hardCap = new Date(new Date(order.created_at).getTime() + 25 * 60 * 1000); // 25m from creation

  let extendedHold = candidateExtension > extensionCap ? extensionCap : candidateExtension;
  if (extendedHold > hardCap) {
    extendedHold = hardCap;
  }

  // Update order with consumed extension
  await tx.execute(sql`
    UPDATE "orders"
    SET "hold_until" = ${extendedHold.toISOString()}::timestamptz,
        "hold_extension_count" = 1
    WHERE "id" = ${orderId}::uuid
  `);

  // Update payment intent
  await tx.execute(sql`
    UPDATE "payment_intents"
    SET "status" = 'Processing',
        "expires_at" = ${extendedHold.toISOString()}::timestamptz,
        "updated_at" = now()
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "order_id" = ${orderId}::uuid
      ${providerIntentId ? sql`AND "provider_intent_id" = ${providerIntentId}` : sql``}
  `);

  // Append hold audit event
  await tx.execute(sql`
    INSERT INTO "order_hold_events" (
      "id", "tenant_id", "outlet_id", "order_id", "event_type", "provider_intent_id",
      "hold_until_before", "hold_until_after", "extension_count_before", "extension_count_after",
      "actor_type", "created_at"
    ) VALUES (
      gen_random_uuid(), ${tenantId}::uuid, ${outletId}::uuid, ${orderId}::uuid,
      'HoldExtended', ${providerIntentId || null},
      ${order.hold_until ? sql`${order.hold_until}::timestamptz` : null},
      ${extendedHold.toISOString()}::timestamptz,
      0, 1,
      'provider', ${dbNow.toISOString()}::timestamptz
    )
  `);

  return {
    orderId,
    status: 'AwaitingPayment',
    holdUntil: extendedHold.toISOString(),
    holdExtensionCount: 1,
    extended: true,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. PROVIDER PAYMENT CALLBACK & WEBHOOK RECOVERY
// ─────────────────────────────────────────────────────────────────────────────

export async function processProviderPaymentCallbackOperation(
  tx: any,
  input: ProviderPaymentCallbackInput,
): Promise<ProviderPaymentCallbackResult> {
  const {
    tenantId,
    outletId,
    orderId,
    providerIntentId,
    providerCaptureId,
    providerReference,
    amountPaise,
    paymentMethod,
    idempotencyKey,
  } = input;

  if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
    throw new DomainError('invalid_amount', 'Payment amount must be a positive integer in paise', 400);
  }

  if (input.currency && input.currency !== 'INR') {
    throw new DomainError('unsupported_currency', 'Only INR currency is supported for payments', 400);
  }

  // Idempotency and Replay check on capture (checks both idempotency_key and provider_capture_id)
  const existingCaptureRes: any = await tx.execute(sql`
    SELECT "id", "order_id", "amount_paise", "provider_capture_id"
    FROM "order_payment_captures"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND ("idempotency_key" = ${idempotencyKey} OR "provider_capture_id" = ${providerCaptureId})
  `);
  const existingCaptures = existingCaptureRes.rows || existingCaptureRes;
  if (existingCaptures && existingCaptures.length > 0) {
    // Duplicate callback or replayed event: idempotent replay without duplicate insertion
    const oRes: any = await tx.execute(sql`SELECT "id", "status", "total_paise" FROM "orders" WHERE "id" = ${orderId}::uuid`);
    const o = (oRes.rows || oRes)[0];
    return {
      outcome: o.status === 'Released' ? 'order_released' : 'partially_funded',
      orderId,
      status: o.status,
      totalReceivedPaise: Number(existingCaptures[0].amount_paise),
      payablePaise: Number(o.total_paise),
      isReplay: true,
    };
  }

  // Rank 4 lock on target order
  const orderRes: any = await tx.execute(sql`
    SELECT "id", "status", "total_paise", "context_id", "expires_at", "hold_until",
           "needs_manager_resolution", "created_at"
    FROM "orders"
    WHERE "id" = ${orderId}::uuid
      AND "tenant_id" = ${tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
    FOR UPDATE
  `);
  const orderRows = orderRes.rows || orderRes;
  if (!orderRows || orderRows.length === 0) {
    throw new DomainError('order_not_found', 'Order not found', 404);
  }
  const order = orderRows[0];
  const totalPayablePaise = Number(order.total_paise);

  // 1. LATE CALLBACK HANDLING: Order is already Expired or Cancelled
  if (order.status === 'Expired' || order.status === 'Cancelled') {
    // Route customer funds safely to external_money_receipts
    const receiptId = crypto.randomUUID();
    const systemStaffRes: any = await tx.execute(sql`
      SELECT "id" FROM "staff_users" WHERE "tenant_id" = ${tenantId}::uuid AND "role" = 'Manager' LIMIT 1
    `);
    const staffId = (systemStaffRes.rows || systemStaffRes)[0]?.id || crypto.randomUUID();

    await tx.execute(sql`
      INSERT INTO "external_money_receipts" (
        "id", "tenant_id", "outlet_id", "payment_method", "amount_paise", "reference_id",
        "reported_by_staff_id", "status", "notes", "created_at", "updated_at"
      ) VALUES (
        ${receiptId}::uuid, ${tenantId}::uuid, ${outletId}::uuid, ${paymentMethod}, ${amountPaise},
        ${providerReference || providerCaptureId}, ${staffId}::uuid, 'Unresolved',
        ${`Late payment captured for terminal order ${orderId} (Status: ${order.status})`},
        now(), now()
      )
    `);

    // Record hold audit event
    await tx.execute(sql`
      INSERT INTO "order_hold_events" (
        "id", "tenant_id", "outlet_id", "order_id", "event_type", "provider_intent_id",
        "provider_reference", "actor_type", "payload", "created_at"
      ) VALUES (
        gen_random_uuid(), ${tenantId}::uuid, ${outletId}::uuid, ${orderId}::uuid,
        'LatePaymentCallbackReceived', ${providerIntentId}, ${providerReference || providerCaptureId},
        'provider', ${JSON.stringify({ outcome: 'routed_to_external_receipt', receiptId, amountPaise })},
        now()
      )
    `);

    return {
      outcome: 'routed_to_external_receipt',
      orderId,
      status: order.status,
      totalReceivedPaise: amountPaise,
      payablePaise: totalPayablePaise,
      externalReceiptId: receiptId,
    };
  }

  // 2. Insert into append-only order_payment_captures ledger
  const captureId = crypto.randomUUID();
  await tx.execute(sql`
    INSERT INTO "order_payment_captures" (
      "id", "tenant_id", "outlet_id", "order_id", "payment_intent_id", "amount_paise",
      "payment_method", "provider", "provider_capture_id", "provider_reference",
      "idempotency_key", "captured_at", "created_at"
    ) VALUES (
      ${captureId}::uuid, ${tenantId}::uuid, ${outletId}::uuid, ${orderId}::uuid,
      ${providerIntentId ? sql`(SELECT "id" FROM "payment_intents" WHERE "tenant_id" = ${tenantId}::uuid AND "provider_intent_id" = ${providerIntentId} LIMIT 1)` : null},
      ${amountPaise}, ${paymentMethod}, 'provider_webhook', ${providerCaptureId},
      ${providerReference || null}, ${idempotencyKey}, now(), now()
    )
  `);

  // Compute total captured money N
  const totalCapturesRes: any = await tx.execute(sql`
    SELECT COALESCE(SUM("amount_paise"), 0) AS total_received
    FROM "order_payment_captures"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "order_id" = ${orderId}::uuid
  `);
  const totalReceivedPaise = Number((totalCapturesRes.rows || totalCapturesRes)[0]?.total_received || 0);

  // Update payment intent received amount
  await tx.execute(sql`
    UPDATE "payment_intents"
    SET "amount_received_paise" = ${totalReceivedPaise},
        "provider_reference" = ${providerReference || providerCaptureId},
        "updated_at" = now()
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "provider_intent_id" = ${providerIntentId}
  `);

  // If order is currently in needs_manager_resolution
  if (order.needs_manager_resolution) {
    await tx.execute(sql`
      INSERT INTO "order_hold_events" (
        "id", "tenant_id", "outlet_id", "order_id", "event_type", "provider_intent_id",
        "provider_reference", "actor_type", "payload", "created_at"
      ) VALUES (
        gen_random_uuid(), ${tenantId}::uuid, ${outletId}::uuid, ${orderId}::uuid,
        'LatePaymentCallbackReceived', ${providerIntentId}, ${providerReference || providerCaptureId},
        'provider', ${JSON.stringify({ message: 'Captured during manager resolution', totalReceivedPaise })},
        now()
      )
    `);

    return {
      outcome: 'pending_manager_resolution',
      orderId,
      status: order.status,
      totalReceivedPaise,
      payablePaise: totalPayablePaise,
    };
  }

  // Evaluate N vs T under Q-090 strict equality
  if (totalReceivedPaise < totalPayablePaise) {
    await tx.execute(sql`
      UPDATE "payment_intents"
      SET "status" = 'PartiallyFunded'
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "provider_intent_id" = ${providerIntentId}
    `);

    return {
      outcome: 'partially_funded',
      orderId,
      status: 'AwaitingPayment',
      totalReceivedPaise,
      payablePaise: totalPayablePaise,
    };
  }

  if (totalReceivedPaise > totalPayablePaise) {
    // Overpayment fails closed
    throw new DomainError('credit_due_unresolved', `Net received payment (${totalReceivedPaise} paise) exceeds payable total (${totalPayablePaise} paise). Option 2A strictly rejects credit due without manager resolution.`, 409);
  }

  // Exact Equality N = T: Execute Q-090 Atomic Release
  const releaseDetails = await releasePayFirstOrderAtomic(tx, {
    tenantId,
    outletId,
    orderId,
    totalPaise: totalPayablePaise,
    providerReference: providerReference || providerCaptureId,
  });

  return {
    outcome: 'order_released',
    orderId,
    status: 'Released',
    totalReceivedPaise,
    payablePaise: totalPayablePaise,
    releaseDetails,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. Q-090 ATOMIC RELEASE TRANSACTION (EXACT N = T CONFIRMATION)
// ─────────────────────────────────────────────────────────────────────────────

interface ReleasePayFirstOrderInput {
  tenantId: string;
  outletId: string;
  orderId: string;
  totalPaise: number;
  providerReference?: string | null | undefined;
  staffUserId?: string | null | undefined;
}

export async function releasePayFirstOrderAtomic(
  tx: any,
  input: ReleasePayFirstOrderInput,
): Promise<any> {
  const { tenantId, outletId, orderId, providerReference, staffUserId } = input;

  // 1. Fetch order to resolve context
  const orderRes: any = await tx.execute(sql`
    SELECT "id", "context_id", "status", "subtotal_paise", "tax_paise", "total_paise"
    FROM "orders"
    WHERE "id" = ${orderId}::uuid
      AND "tenant_id" = ${tenantId}::uuid
    FOR UPDATE
  `);
  const order = (orderRes.rows || orderRes)[0];

  // 2. Canonical Rank 1 Lock Acquisition: service_contexts FOR KEY SHARE (Phase 2E.4B Correction)
  const contextRes: any = await tx.execute(sql`
    SELECT "id", "uses_table_session", "is_active", "context_generation"
    FROM "service_contexts"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${order.context_id}::uuid
    FOR KEY SHARE
  `);
  const contextRows = contextRes.rows || contextRes;
  if (!contextRows || contextRows.length === 0) {
    throw new DomainError('service_context_not_found', 'Service context not found', 404);
  }
  const context = contextRows[0];
  if (!context.is_active) {
    throw new DomainError('service_context_inactive', 'Service context is inactive', 400);
  }

  let sessionId: string | null = null;
  let billId: string;
  let billSubtotal = Number(order.subtotal_paise);
  let billTax = Number(order.tax_paise);
  let billTotal = Number(order.total_paise);

  if (context.uses_table_session) {
    // 3. Canonical Rank 2 Lock Acquisition: table_sessions FOR UPDATE
    const sessionRes: any = await tx.execute(sql`
      SELECT "id", "status"
      FROM "table_sessions"
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "context_id" = ${order.context_id}::uuid
        AND "status" = 'Open'
      LIMIT 1
      FOR UPDATE
    `);
    const sessionRows = sessionRes.rows || sessionRes;

    if (sessionRows && sessionRows.length > 0) {
      sessionId = sessionRows[0].id;
    } else {
      sessionId = crypto.randomUUID();
      // DEF-2E.4B-03: Concurrency-safe atomic insert under unique partial index idx_table_sessions_single_open
      const insertSessionRes: any = await tx.execute(sql`
        INSERT INTO "table_sessions" ("id", "tenant_id", "outlet_id", "context_id", "status")
        VALUES (${sessionId}::uuid, ${tenantId}::uuid, ${outletId}::uuid, ${order.context_id}::uuid, 'Open')
        ON CONFLICT ("tenant_id", "outlet_id", "context_id") WHERE ("status" = 'Open') DO NOTHING
        RETURNING "id"
      `);
      const insertedRows = insertSessionRes.rows || insertSessionRes;
      if (insertedRows && insertedRows.length > 0) {
        sessionId = insertedRows[0].id;
      } else {
        // Lost race to concurrent transaction; re-query with FOR UPDATE to serialize on the winner's lock
        const recheckRes: any = await tx.execute(sql`
          SELECT "id", "status"
          FROM "table_sessions"
          WHERE "tenant_id" = ${tenantId}::uuid
            AND "outlet_id" = ${outletId}::uuid
            AND "context_id" = ${order.context_id}::uuid
            AND "status" = 'Open'
          LIMIT 1
          FOR UPDATE
        `);
        const recheckRows = recheckRes.rows || recheckRes;
        if (!recheckRows || recheckRows.length === 0) {
          throw new DomainError('table_session_conflict', 'Concurrent table session creation conflict; unable to resolve session', 409);
        }
        sessionId = recheckRows[0].id;
      }
    }

    // 4. Canonical Rank 3 Lock Acquisition: bills FOR UPDATE
    const existingBillRes: any = await tx.execute(sql`
      SELECT "id", "subtotal_paise", "tax_paise", "total_payable_paise"
      FROM "bills"
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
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
          ${billId}::uuid, ${tenantId}::uuid, ${outletId}::uuid, ${sessionId}::uuid,
          ${billSubtotal}, ${billTax}, ${billTotal}, 'Open'
        )
      `);
    }
  } else {
    // Non-dine-in (Counter / Takeaway): dedicated per-order bill
    billId = crypto.randomUUID();
    await tx.execute(sql`
      INSERT INTO "bills" (
        "id", "tenant_id", "outlet_id", "session_id", "subtotal_paise", "tax_paise", "total_payable_paise", "status"
      ) VALUES (
        ${billId}::uuid, ${tenantId}::uuid, ${outletId}::uuid, NULL,
        ${billSubtotal}, ${billTax}, ${billTotal}, 'Open'
      )
    `);
  }

  // 5. Transfer captured order payments into authoritative bills `payments` table
  const capturesRes: any = await tx.execute(sql`
    SELECT "id", "amount_paise", "payment_method", "provider_capture_id", "provider_reference"
    FROM "order_payment_captures"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "order_id" = ${orderId}::uuid
  `);
  const captures = capturesRes.rows || capturesRes;

  const defaultStaffRes: any = await tx.execute(sql`
    SELECT "id" FROM "staff_users" WHERE "tenant_id" = ${tenantId}::uuid LIMIT 1
  `);
  const actorStaffId = staffUserId || (defaultStaffRes.rows || defaultStaffRes)[0]?.id || crypto.randomUUID();

  for (const cap of captures) {
    const paymentId = crypto.randomUUID();
    await tx.execute(sql`
      INSERT INTO "payments" (
        "id", "tenant_id", "outlet_id", "bill_id", "payment_method", "amount_paise",
        "reference_id", "recorded_by_staff_id", "idempotency_key", "recorded_at", "created_at"
      ) VALUES (
        ${paymentId}::uuid, ${tenantId}::uuid, ${outletId}::uuid, ${billId}::uuid,
        ${cap.payment_method}, ${Number(cap.amount_paise)},
        ${cap.provider_reference || cap.provider_capture_id},
        ${actorStaffId}::uuid, ${`PAYFIRST:${cap.id}`}, now(), now()
      )
    `);

    // Register in payment_reference_registry for Card / UPI
    if (cap.payment_method === 'Card' || cap.payment_method === 'UPI') {
      const normalizedRef = normalizePaymentReference(cap.provider_reference || cap.provider_capture_id);
      if (normalizedRef) {
        await tx.execute(sql`
          INSERT INTO "payment_reference_registry" (
            "tenant_id", "outlet_id", "payment_method", "normalized_reference", "first_bill_id", "current_payment_id", "status"
          ) VALUES (
            ${tenantId}::uuid, ${outletId}::uuid, ${cap.payment_method}, ${normalizedRef}, ${billId}::uuid, ${paymentId}::uuid, 'Active'
          )
          ON CONFLICT ("tenant_id", "outlet_id", "payment_method", "normalized_reference")
          DO UPDATE SET "status" = 'Active', "current_payment_id" = ${paymentId}::uuid, "updated_at" = now()
        `);
      }
    }
  }

  // 6. Outlet timezone and daily sequential order number allocation
  const outletRes: any = await tx.execute(sql`
    SELECT "timezone" FROM "outlets" WHERE "id" = ${outletId}::uuid AND "tenant_id" = ${tenantId}::uuid
  `);
  const outletTimezone = (outletRes.rows || outletRes)[0]?.timezone || 'Asia/Kolkata';

  const now = new Date();
  const localDateFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: outletTimezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const localCalendarDate = localDateFormatter.format(now);

  const counterRes: any = await tx.execute(sql`
    INSERT INTO "outlet_order_counters" ("tenant_id", "outlet_id", "business_date", "last_order_number")
    VALUES (${tenantId}::uuid, ${outletId}::uuid, ${localCalendarDate}::date, 1)
    ON CONFLICT ("tenant_id", "outlet_id", "business_date")
    DO UPDATE SET "last_order_number" = "outlet_order_counters"."last_order_number" + 1
    RETURNING "last_order_number"
  `);
  const dailyNum = (counterRes.rows || counterRes)[0].last_order_number;

  // 7. Transition order from 'AwaitingPayment' to 'Released'
  await tx.execute(sql`
    UPDATE "orders"
    SET "status" = 'Released',
        "daily_order_number" = ${dailyNum},
        "business_date" = ${localCalendarDate}::date,
        "session_id" = ${sessionId ? sql`${sessionId}::uuid` : null},
        "bill_id" = ${billId}::uuid,
        "released_at" = NOW(),
        "needs_manager_resolution" = FALSE
    WHERE "id" = ${orderId}::uuid
  `);

  // SP-21 Stage 2: Materialize & verify append-only order_line_modifiers from frozen JSONB snapshots
  await materializeAndVerifyOrderLineModifiers(tx, {
    tenantId,
    orderId,
  });

  // Phase 2F: Generate kitchen station tickets atomically under Rank 4 order lock
  await generateKitchenTicketsForOrderAtomic(tx, {
    tenantId,
    outletId,
    orderId,
    businessDate: localCalendarDate,
    dailyOrderNumber: dailyNum,
    actorStaffId: undefined,
  });

  // Update payment intents to Succeeded
  await tx.execute(sql`
    UPDATE "payment_intents"
    SET "status" = 'Succeeded',
        "updated_at" = now()
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "order_id" = ${orderId}::uuid
  `);

  // Append hold audit event
  await tx.execute(sql`
    INSERT INTO "order_hold_events" (
      "id", "tenant_id", "outlet_id", "order_id", "event_type", "provider_reference",
      "actor_type", "payload", "created_at"
    ) VALUES (
      gen_random_uuid(), ${tenantId}::uuid, ${outletId}::uuid, ${orderId}::uuid,
      'OrderReleased', ${providerReference || null}, 'system',
      ${JSON.stringify({ billId, sessionId, dailyOrderNumber: dailyNum, releasedAt: now.toISOString() })},
      now()
    )
  `);

  return {
    orderId,
    status: 'Released',
    dailyOrderNumber: dailyNum,
    businessDate: localCalendarDate,
    sessionId,
    billId,
    billTotal,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. Q-020 & Q-021 ORDER EXPIRY EVALUATION OPERATION
// ─────────────────────────────────────────────────────────────────────────────

export async function evaluateOrderExpiryOperation(
  tx: any,
  input: { tenantId: string; outletId: string; orderId: string },
): Promise<{ outcome: string; totalReceivedPaise?: number; payablePaise?: number }> {
  const { tenantId, outletId, orderId } = input;

  const orderRes: any = await tx.execute(sql`
    SELECT "id", "status", "total_paise", "expires_at", "hold_until", "needs_manager_resolution"
    FROM "orders"
    WHERE "id" = ${orderId}::uuid
      AND "tenant_id" = ${tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
    FOR UPDATE
  `);
  const orderRows = orderRes.rows || orderRes;
  if (!orderRows || orderRows.length === 0) {
    throw new DomainError('order_not_found', 'Order not found', 404);
  }
  const order = orderRows[0];

  if (order.status !== 'AwaitingPayment') {
    return { outcome: `already_${order.status.toLowerCase()}` };
  }

  // Authoritative Database Time Check: Q-020 Option 1 (COALESCE(hold_until, expires_at))
  const timeRes: any = await tx.execute(sql`
    SELECT (clock_timestamp() >= COALESCE(${order.hold_until}::timestamptz, ${order.expires_at}::timestamptz)) AS is_expired,
           clock_timestamp() AS db_now
  `);
  const timeData = (timeRes.rows || timeRes)[0];
  if (!timeData.is_expired) {
    return { outcome: 'active_hold_remains' };
  }

  // Sum captured money N
  const capturesRes: any = await tx.execute(sql`
    SELECT COALESCE(SUM("amount_paise"), 0) AS total_received
    FROM "order_payment_captures"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "order_id" = ${orderId}::uuid
  `);
  const totalReceivedPaise = Number((capturesRes.rows || capturesRes)[0]?.total_received || 0);
  const totalPayablePaise = Number(order.total_paise);

  if (totalReceivedPaise === 0) {
    // Clean expiry: No money was received (N = 0)
    await tx.execute(sql`
      UPDATE "orders"
      SET "status" = 'Expired',
          "terminal_at" = now()
      WHERE "id" = ${orderId}::uuid
    `);

    await tx.execute(sql`
      UPDATE "payment_intents"
      SET "status" = 'Expired',
          "updated_at" = now()
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "order_id" = ${orderId}::uuid
    `);

    await tx.execute(sql`
      INSERT INTO "order_hold_events" (
        "id", "tenant_id", "outlet_id", "order_id", "event_type", "actor_type", "created_at"
      ) VALUES (
        gen_random_uuid(), ${tenantId}::uuid, ${outletId}::uuid, ${orderId}::uuid,
        'HoldExpired', 'system', now()
      )
    `);

    return { outcome: 'expired', totalReceivedPaise: 0, payablePaise: totalPayablePaise };
  }

  if (totalReceivedPaise > 0 && totalReceivedPaise < totalPayablePaise) {
    // Q-021: Suspend auto-expiry and escalate to manager resolution
    await tx.execute(sql`
      UPDATE "orders"
      SET "needs_manager_resolution" = TRUE
      WHERE "id" = ${orderId}::uuid
    `);

    await tx.execute(sql`
      INSERT INTO "order_hold_events" (
        "id", "tenant_id", "outlet_id", "order_id", "event_type", "actor_type", "payload", "created_at"
      ) VALUES (
        gen_random_uuid(), ${tenantId}::uuid, ${outletId}::uuid, ${orderId}::uuid,
        'ManagerResolutionEscalated', 'system',
        ${JSON.stringify({ totalReceivedPaise, totalPayablePaise })},
        now()
      )
    `);

    return {
      outcome: 'needs_manager_resolution',
      totalReceivedPaise,
      payablePaise: totalPayablePaise,
    };
  }

  if (totalReceivedPaise === totalPayablePaise) {
    // Exact equality: Release order!
    await releasePayFirstOrderAtomic(tx, {
      tenantId,
      outletId,
      orderId,
      totalPaise: totalPayablePaise,
    });
    return { outcome: 'released', totalReceivedPaise, payablePaise: totalPayablePaise };
  }

  return { outcome: 'credit_due_unresolved', totalReceivedPaise, payablePaise: totalPayablePaise };
}

// ─────────────────────────────────────────────────────────────────────────────
// 7. Q-021 POS MANAGER RESOLUTION WORKFLOWS
// ─────────────────────────────────────────────────────────────────────────────

export async function listManagerResolutionOrdersOperation(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
): Promise<ManagerResolutionOrderSummary[]> {
  // Verify staff outlet assignment
  const assignRes: any = await tx.execute(sql`
    SELECT 1 FROM "staff_outlet_assignments"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "staff_user_id" = ${principal.userId}::uuid
      AND "outlet_id" = ${outletId}::uuid
    LIMIT 1
  `);
  if (!assignRes.rows || assignRes.rows.length === 0) {
    throw new DomainError('outlet_access_denied', 'Staff member is not assigned to this outlet', 403);
  }

  const ordersRes: any = await tx.execute(sql`
    SELECT 
      o."id",
      o."tenant_id",
      o."outlet_id",
      o."context_id",
      c."label" AS "context_label",
      o."status",
      o."subtotal_paise",
      o."tax_paise",
      o."total_paise",
      o."needs_manager_resolution",
      o."created_at",
      o."expires_at",
      COALESCE(SUM(cap."amount_paise"), 0) AS "total_received_paise"
    FROM "orders" o
    JOIN "service_contexts" c
      ON c."tenant_id" = o."tenant_id" AND c."outlet_id" = o."outlet_id" AND c."id" = o."context_id"
    LEFT JOIN "order_payment_captures" cap
      ON cap."tenant_id" = o."tenant_id" AND cap."outlet_id" = o."outlet_id" AND cap."order_id" = o."id"
    WHERE o."tenant_id" = ${principal.tenantId}::uuid
      AND o."outlet_id" = ${outletId}::uuid
      AND o."needs_manager_resolution" = TRUE
    GROUP BY o."id", c."label"
    ORDER BY o."created_at" DESC
  `);
  const rows = ordersRes.rows || ordersRes;

  return rows.map((r: any) => {
    const totalPayable = Number(r.total_paise);
    const totalReceived = Number(r.total_received_paise);
    return {
      orderId: r.id,
      tenantId: r.tenant_id,
      outletId: r.outlet_id,
      contextId: r.context_id,
      contextLabel: r.context_label,
      status: r.status,
      subtotalPaise: Number(r.subtotal_paise),
      taxPaise: Number(r.tax_paise),
      totalPayablePaise: totalPayable,
      totalReceivedPaise: totalReceived,
      remainingBalancePaise: Math.max(0, totalPayable - totalReceived),
      needsManagerResolution: Boolean(r.needs_manager_resolution),
      createdAt: new Date(r.created_at).toISOString(),
      expiresAt: new Date(r.expires_at).toISOString(),
    };
  });
}

// Action 1: Collect Remaining Balance
export async function resolveManagerCollectBalanceOperation(
  tx: any,
  principal: StaffPrincipal,
  input: {
    outletId: string;
    orderId: string;
    paymentMethod: 'Cash' | 'Card' | 'UPI';
    referenceId?: string | null;
    idempotencyKey: string;
  },
): Promise<any> {
  const { outletId, orderId, paymentMethod, referenceId, idempotencyKey } = input;

  const authDecision = await authorize(tx, {
    principal,
    permission: 'pos.collect_payment',
    tenantId: principal.tenantId,
    outletId,
  });
  if (!authDecision.allowed) {
    throw new RbacError(authDecision.code || 'permission_denied', 'Staff member lacks pos.collect_payment permission', 403);
  }

  const orderRes: any = await tx.execute(sql`
    SELECT "id", "status", "total_paise", "needs_manager_resolution"
    FROM "orders"
    WHERE "id" = ${orderId}::uuid
      AND "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
    FOR UPDATE
  `);
  const orderRows = orderRes.rows || orderRes;
  if (!orderRows || orderRows.length === 0) {
    throw new DomainError('order_not_found', 'Order not found', 404);
  }
  const order = orderRows[0];

  if (!order.needs_manager_resolution) {
    throw new DomainError('order_not_in_manager_resolution', 'Order is not in manager resolution state', 409);
  }

  // Sum existing captures
  const capturesRes: any = await tx.execute(sql`
    SELECT COALESCE(SUM("amount_paise"), 0) AS total_received
    FROM "order_payment_captures"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "order_id" = ${orderId}::uuid
  `);
  const totalReceivedPaise = Number((capturesRes.rows || capturesRes)[0]?.total_received || 0);
  const totalPayablePaise = Number(order.total_paise);
  const remainingBalance = totalPayablePaise - totalReceivedPaise;

  if (remainingBalance <= 0) {
    throw new DomainError('no_remaining_balance', 'No outstanding balance remains on this order', 409);
  }

  // Insert remaining balance capture
  await tx.execute(sql`
    INSERT INTO "order_payment_captures" (
      "id", "tenant_id", "outlet_id", "order_id", "payment_intent_id", "amount_paise",
      "payment_method", "provider", "provider_capture_id", "provider_reference",
      "idempotency_key", "captured_at", "created_at"
    ) VALUES (
      gen_random_uuid(), ${principal.tenantId}::uuid, ${outletId}::uuid, ${orderId}::uuid, NULL,
      ${remainingBalance}, ${paymentMethod}, 'pos_manager_tender',
      ${`POS-MAN-${crypto.randomUUID().slice(0, 8)}`}, ${referenceId || null},
      ${idempotencyKey}, now(), now()
    )
  `);

  // Now N = T: Execute Q-090 Release
  const releaseDetails = await releasePayFirstOrderAtomic(tx, {
    tenantId: principal.tenantId,
    outletId,
    orderId,
    totalPaise: totalPayablePaise,
    staffUserId: principal.userId,
    providerReference: referenceId,
  });

  await tx.execute(sql`
    INSERT INTO "order_hold_events" (
      "id", "tenant_id", "outlet_id", "order_id", "event_type", "actor_type", "actor_id", "payload", "created_at"
    ) VALUES (
      gen_random_uuid(), ${principal.tenantId}::uuid, ${outletId}::uuid, ${orderId}::uuid,
      'ManagerResolutionExecuted', 'staff', ${principal.userId}::uuid,
      ${JSON.stringify({ action: 'CollectRemainingBalance', collectedPaise: remainingBalance })},
      now()
    )
  `);

  return {
    action: 'CollectRemainingBalance',
    orderId,
    collectedPaise: remainingBalance,
    totalPaidPaise: totalPayablePaise,
    releaseDetails,
  };
}

// Action 2: Refund Received Amount
export async function resolveManagerRefundOperation(
  tx: any,
  principal: StaffPrincipal,
  input: {
    outletId: string;
    orderId: string;
    reason: string;
    idempotencyKey: string;
  },
): Promise<any> {
  const { outletId, orderId, reason, idempotencyKey } = input;

  if (!reason || typeof reason !== 'string' || reason.trim() === '') {
    throw new DomainError('reason_required', 'Refund reason is mandatory', 400);
  }

  const authDecision = await authorize(tx, {
    principal,
    permission: 'pos.refund',
    tenantId: principal.tenantId,
    outletId,
  });
  if (!authDecision.allowed) {
    throw new RbacError(authDecision.code || 'permission_denied', 'Staff member lacks pos.refund permission', 403);
  }

  const orderRes: any = await tx.execute(sql`
    SELECT "id", "status", "needs_manager_resolution"
    FROM "orders"
    WHERE "id" = ${orderId}::uuid
      AND "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
    FOR UPDATE
  `);
  const orderRows = orderRes.rows || orderRes;
  if (!orderRows || orderRows.length === 0) {
    throw new DomainError('order_not_found', 'Order not found', 404);
  }
  const order = orderRows[0];

  if (!order.needs_manager_resolution) {
    throw new DomainError('order_not_in_manager_resolution', 'Order is not in manager resolution state', 409);
  }

  // Check if a refund request is already pending provider confirmation (prevent duplicate in-flight refund requests)
  const pendingRefundsRes: any = await tx.execute(sql`
    SELECT "id" FROM "order_payment_refunds"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "order_id" = ${orderId}::uuid
      AND "status" = 'Pending'
  `);
  const pendingRefunds = pendingRefundsRes.rows || pendingRefundsRes;
  if (pendingRefunds && pendingRefunds.length > 0) {
    throw new DomainError('duplicate_refund_in_flight', 'A refund request for this order is already pending provider confirmation', 409);
  }

  // Fetch captures that have NOT been routed to external receipts and NOT already refunded
  const capturesRes: any = await tx.execute(sql`
    SELECT c."id", c."amount_paise", c."payment_method", c."provider_capture_id", c."provider_reference"
    FROM "order_payment_captures" c
    WHERE c."tenant_id" = ${principal.tenantId}::uuid
      AND c."outlet_id" = ${outletId}::uuid
      AND c."order_id" = ${orderId}::uuid
      AND NOT EXISTS (
        SELECT 1 FROM "order_capture_external_receipt_allocations" a
        WHERE a."tenant_id" = c."tenant_id"
          AND a."order_payment_capture_id" = c."id"
      )
      AND NOT EXISTS (
        SELECT 1 FROM "order_payment_refunds" r
        WHERE r."tenant_id" = c."tenant_id"
          AND r."order_payment_capture_id" = c."id"
          AND r."status" = 'Confirmed'
      )
  `);
  const captures = capturesRes.rows || capturesRes;

  if (!captures || captures.length === 0) {
    throw new DomainError('no_eligible_captures', 'No refundable captures found for this order', 409);
  }

  let totalRefundedPaise = 0;
  const refundRecords: any[] = [];

  for (const cap of captures) {
    const refundId = crypto.randomUUID();
    const providerRefundId = `rfnd_${crypto.randomUUID().slice(0, 12)}`;
    const amount = Number(cap.amount_paise);
    totalRefundedPaise += amount;
    const captureIdemKey = captures.length > 1 ? `${idempotencyKey}:${cap.id}` : idempotencyKey;

    // Genuine refund record initiated into Migration 0017 ledger as 'Pending'.
    // In accordance with QA-2E.4B-REFUND-WEBHOOK-FINAL: We do NOT simulate provider success.
    // The refund remains Pending until authoritative provider confirmation arrives via webhook.
    await tx.execute(sql`
      INSERT INTO "order_payment_refunds" (
        "id", "tenant_id", "outlet_id", "order_id", "order_payment_capture_id",
        "amount_paise", "currency", "provider", "provider_refund_id",
        "status", "reason", "authorized_by_staff_id", "idempotency_key",
        "created_at"
      ) VALUES (
        ${refundId}::uuid, ${principal.tenantId}::uuid, ${outletId}::uuid, ${orderId}::uuid,
        ${cap.id}::uuid, ${amount}, 'INR', 'provider_refund', ${providerRefundId},
        'Pending', ${reason}, ${principal.userId}::uuid, ${captureIdemKey}, now()
      )
    `);

    // Audit trail for initiated refund
    await tx.execute(sql`
      INSERT INTO "order_hold_events" (
        "id", "tenant_id", "outlet_id", "order_id", "event_type", "provider_reference",
        "actor_type", "actor_id", "payload", "created_at"
      ) VALUES (
        gen_random_uuid(), ${principal.tenantId}::uuid, ${outletId}::uuid, ${orderId}::uuid,
        'RefundInitiated', ${providerRefundId}, 'staff', ${principal.userId}::uuid,
        ${JSON.stringify({ captureId: cap.id, refundId, amountPaise: amount, reason })},
        now()
      )
    `);

    refundRecords.push({
      refundId,
      captureId: cap.id,
      providerCaptureId: cap.provider_capture_id,
      amountPaise: amount,
      providerRefundId,
      status: 'Pending',
    });
  }

  // Order remains in needs_manager_resolution = TRUE and uncancelled until provider confirmation
  return {
    action: 'RefundInitiated',
    orderId,
    status: order.status,
    needsManagerResolution: true,
    refundedPaise: totalRefundedPaise,
    refunds: refundRecords,
    reason,
  };
}

export interface ProcessProviderRefundCallbackInput {
  tenantId: string;
  outletId: string;
  orderId: string;
  providerRefundId: string;
  status: 'Confirmed' | 'Failed';
  errorMessage?: string | undefined;
  idempotencyKey?: string | undefined;
}

/**
 * Authoritative provider refund callback handler
 * Transitions refund Pending -> Confirmed or Pending -> Failed.
 * Order is cancelled ONLY AFTER all captures are confirmed refunded.
 */
export async function processProviderRefundCallbackOperation(
  tx: any,
  input: ProcessProviderRefundCallbackInput,
): Promise<{
  outcome: string;
  orderId: string;
  refundId: string;
  status: string;
  needsManagerResolution: boolean;
  totalRefundedPaise?: number;
  remainingToRefundPaise?: number;
  errorMessage?: string;
  isReplay?: boolean;
}> {
  const {
    tenantId,
    outletId,
    orderId,
    providerRefundId,
    status,
    errorMessage,
  } = input;

  // Rank 4 lock on target order
  const orderRes: any = await tx.execute(sql`
    SELECT "id", "status", "total_paise", "needs_manager_resolution"
    FROM "orders"
    WHERE "id" = ${orderId}::uuid
      AND "tenant_id" = ${tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
    FOR UPDATE
  `);
  const orderRows = orderRes.rows || orderRes;
  if (!orderRows || orderRows.length === 0) {
    throw new DomainError('order_not_found', 'Order not found', 404);
  }
  const order = orderRows[0];

  // Lock refund record
  const refundRes: any = await tx.execute(sql`
    SELECT *
    FROM "order_payment_refunds"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "provider_refund_id" = ${providerRefundId}
    FOR UPDATE
  `);
  const refundRows = refundRes.rows || refundRes;
  if (!refundRows || refundRows.length === 0) {
    throw new DomainError('refund_not_found', 'Refund record not found for provider reference', 404);
  }
  const refund = refundRows[0];

  // Replay check: if refund is already in terminal state, return idempotent response
  if (refund.status === 'Confirmed' || refund.status === 'Failed') {
    return {
      outcome: 'refund_already_terminal',
      orderId,
      refundId: refund.id,
      status: refund.status,
      needsManagerResolution: Boolean(order.needs_manager_resolution),
      isReplay: true,
    };
  }

  if (status === 'Confirmed') {
    await tx.execute(sql`
      UPDATE "order_payment_refunds"
      SET "status" = 'Confirmed',
          "confirmed_at" = now()
      WHERE "id" = ${refund.id}::uuid
    `);

    // If this is a Route 2 bill-level refund, insert into refund_records to update bill summary (R)
    if (refund.bill_id && refund.payment_id) {
      await tx.execute(sql`
        INSERT INTO "refund_records" (
          "id", "tenant_id", "outlet_id", "bill_id", "payment_id", "external_receipt_id",
          "amount_paise", "reason", "authorized_by_staff_id", "idempotency_key", "recorded_at", "created_at"
        ) VALUES (
          ${refund.id}::uuid, ${tenantId}::uuid, ${outletId}::uuid, ${refund.bill_id}::uuid,
          ${refund.payment_id}::uuid, NULL,
          ${refund.amount_paise}, ${refund.reason || 'Provider confirmed refund'}, ${refund.authorized_by_staff_id}::uuid,
          ${`CONFIRM:${refund.id}`}, now(), now()
        )
      `);
    }

    await tx.execute(sql`
      INSERT INTO "order_hold_events" (
        "id", "tenant_id", "outlet_id", "order_id", "event_type", "provider_reference",
        "actor_type", "payload", "created_at"
      ) VALUES (
        gen_random_uuid(), ${tenantId}::uuid, ${outletId}::uuid, ${orderId}::uuid,
        'RefundConfirmed', ${providerRefundId}, 'provider',
        ${JSON.stringify({ refundId: refund.id, amountPaise: Number(refund.amount_paise) })},
        now()
      )
    `);

    // For Route 2 bill-level refunds, return refund_confirmed without mutating order lifecycle
    if (refund.bill_id) {
      return {
        outcome: 'refund_confirmed',
        orderId,
        refundId: refund.id,
        status: order.status,
        needsManagerResolution: Boolean(order.needs_manager_resolution),
        totalRefundedPaise: Number(refund.amount_paise),
      };
    }

    // Check if ALL captures for this order are now confirmed refunded
    const totalsRes: any = await tx.execute(sql`
      SELECT 
        (SELECT COALESCE(SUM("amount_paise"), 0) FROM "order_payment_captures" WHERE "tenant_id" = ${tenantId}::uuid AND "order_id" = ${orderId}::uuid) AS total_captured,
        (SELECT COALESCE(SUM("amount_paise"), 0) FROM "order_payment_refunds" WHERE "tenant_id" = ${tenantId}::uuid AND "order_id" = ${orderId}::uuid AND "status" = 'Confirmed') AS total_confirmed_refunded
    `);
    const totals = (totalsRes.rows || totalsRes)[0];
    const totalCaptured = Number(totals?.total_captured || 0);
    const totalConfirmedRefunded = Number(totals?.total_confirmed_refunded || 0);

    if (totalConfirmedRefunded >= totalCaptured && totalCaptured > 0) {
      // Full refund confirmed: cancel order and clear manager resolution
      await tx.execute(sql`
        UPDATE "orders"
        SET "status" = 'Cancelled',
            "terminal_at" = now(),
            "needs_manager_resolution" = FALSE
        WHERE "id" = ${orderId}::uuid
      `);

      await tx.execute(sql`
        UPDATE "payment_intents"
        SET "status" = 'Cancelled',
            "updated_at" = now()
        WHERE "tenant_id" = ${tenantId}::uuid
          AND "order_id" = ${orderId}::uuid
      `);

      await tx.execute(sql`
        INSERT INTO "order_hold_events" (
          "id", "tenant_id", "outlet_id", "order_id", "event_type", "actor_type", "payload", "created_at"
        ) VALUES (
          gen_random_uuid(), ${tenantId}::uuid, ${outletId}::uuid, ${orderId}::uuid,
          'ManagerResolutionExecuted', 'system',
          ${JSON.stringify({ action: 'RefundCompletedAllCaptures', totalRefundedPaise: totalConfirmedRefunded })},
          now()
        )
      `);

      return {
        outcome: 'refund_confirmed_order_cancelled',
        orderId,
        refundId: refund.id,
        status: 'Cancelled',
        needsManagerResolution: false,
        totalRefundedPaise: totalConfirmedRefunded,
      };
    } else {
      return {
        outcome: 'partial_refund_confirmed',
        orderId,
        refundId: refund.id,
        status: order.status,
        needsManagerResolution: true,
        totalRefundedPaise: totalConfirmedRefunded,
        remainingToRefundPaise: totalCaptured - totalConfirmedRefunded,
      };
    }
  } else {
    // status === 'Failed'
    await tx.execute(sql`
      UPDATE "order_payment_refunds"
      SET "status" = 'Failed',
          "failed_at" = now(),
          "error_message" = ${errorMessage || 'Provider refund failed'}
      WHERE "id" = ${refund.id}::uuid
    `);

    await tx.execute(sql`
      INSERT INTO "order_hold_events" (
        "id", "tenant_id", "outlet_id", "order_id", "event_type", "provider_reference",
        "actor_type", "payload", "created_at"
      ) VALUES (
        gen_random_uuid(), ${tenantId}::uuid, ${outletId}::uuid, ${orderId}::uuid,
        'RefundFailed', ${providerRefundId}, 'provider',
        ${JSON.stringify({ refundId: refund.id, errorMessage: errorMessage || 'Provider refund failed' })},
        now()
      )
    `);

    return {
      outcome: 'refund_failed',
      orderId,
      refundId: refund.id,
      status: order.status,
      needsManagerResolution: true,
      errorMessage: errorMessage || 'Provider refund failed',
    };
  }
}

// Action 3: Route to External Receipts
export async function resolveManagerRouteExternalReceiptOperation(
  tx: any,
  principal: StaffPrincipal,
  input: {
    outletId: string;
    orderId: string;
    notes?: string | null;
    idempotencyKey: string;
  },
): Promise<any> {
  const { outletId, orderId, notes } = input;

  const authDecision = await authorize(tx, {
    principal,
    permission: 'orders.cancel',
    tenantId: principal.tenantId,
    outletId,
  });
  if (!authDecision.allowed) {
    throw new RbacError(authDecision.code || 'permission_denied', 'Staff member lacks orders.cancel permission', 403);
  }

  const orderRes: any = await tx.execute(sql`
    SELECT "id", "status", "needs_manager_resolution"
    FROM "orders"
    WHERE "id" = ${orderId}::uuid
      AND "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
    FOR UPDATE
  `);
  const orderRows = orderRes.rows || orderRes;
  if (!orderRows || orderRows.length === 0) {
    throw new DomainError('order_not_found', 'Order not found', 404);
  }
  const order = orderRows[0];

  if (!order.needs_manager_resolution) {
    throw new DomainError('order_not_in_manager_resolution', 'Order is not in manager resolution state', 409);
  }

  // Fetch captures that have NOT been routed and NOT already refunded
  const capturesRes: any = await tx.execute(sql`
    SELECT c."id", c."amount_paise", c."payment_method", c."provider_capture_id", c."provider_reference"
    FROM "order_payment_captures" c
    WHERE c."tenant_id" = ${principal.tenantId}::uuid
      AND c."outlet_id" = ${outletId}::uuid
      AND c."order_id" = ${orderId}::uuid
      AND NOT EXISTS (
        SELECT 1 FROM "order_capture_external_receipt_allocations" a
        WHERE a."tenant_id" = c."tenant_id"
          AND a."order_payment_capture_id" = c."id"
      )
      AND NOT EXISTS (
        SELECT 1 FROM "order_payment_refunds" r
        WHERE r."tenant_id" = c."tenant_id"
          AND r."order_payment_capture_id" = c."id"
          AND r."status" = 'Confirmed'
      )
  `);
  const captures = capturesRes.rows || capturesRes;

  if (!captures || captures.length === 0) {
    throw new DomainError('no_eligible_captures', 'No unallocated captures available to route', 409);
  }

  let totalPaise = 0;
  let primaryMethod = 'UPI';
  let primaryRef = '';
  for (const cap of captures) {
    totalPaise += Number(cap.amount_paise);
    primaryMethod = cap.payment_method;
    primaryRef = cap.provider_reference || cap.provider_capture_id;
  }

  const receiptId = crypto.randomUUID();
  await tx.execute(sql`
    INSERT INTO "external_money_receipts" (
      "id", "tenant_id", "outlet_id", "payment_method", "amount_paise", "reference_id",
      "reported_by_staff_id", "status", "notes", "created_at", "updated_at"
    ) VALUES (
      ${receiptId}::uuid, ${principal.tenantId}::uuid, ${outletId}::uuid, ${primaryMethod},
      ${totalPaise}, ${primaryRef || `ORDER:${orderId}`}, ${principal.userId}::uuid, 'Unresolved',
      ${notes || `Unallocated customer funds from cancelled pay-first order ${orderId}`},
      now(), now()
    )
  `);

  // Record dedicated routing allocations into Migration 0017 ledger
  for (const cap of captures) {
    await tx.execute(sql`
      INSERT INTO "order_capture_external_receipt_allocations" (
        "id", "tenant_id", "outlet_id", "order_id", "order_payment_capture_id",
        "external_receipt_id", "allocated_amount_paise", "routed_by_staff_id", "created_at"
      ) VALUES (
        gen_random_uuid(), ${principal.tenantId}::uuid, ${outletId}::uuid, ${orderId}::uuid,
        ${cap.id}::uuid, ${receiptId}::uuid, ${Number(cap.amount_paise)}, ${principal.userId}::uuid, now()
      )
    `);
  }

  // Cancel order and clear flag
  await tx.execute(sql`
    UPDATE "orders"
    SET "status" = 'Cancelled',
        "terminal_at" = now(),
        "needs_manager_resolution" = FALSE
    WHERE "id" = ${orderId}::uuid
  `);

  await tx.execute(sql`
    UPDATE "payment_intents"
    SET "status" = 'Cancelled',
        "updated_at" = now()
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "order_id" = ${orderId}::uuid
  `);

  await tx.execute(sql`
    INSERT INTO "order_hold_events" (
      "id", "tenant_id", "outlet_id", "order_id", "event_type", "actor_type", "actor_id", "payload", "created_at"
    ) VALUES (
      gen_random_uuid(), ${principal.tenantId}::uuid, ${outletId}::uuid, ${orderId}::uuid,
      'CaptureRoutedToExternalReceipt', 'staff', ${principal.userId}::uuid,
      ${JSON.stringify({ action: 'RouteToExternalReceipt', receiptId, routedPaise: totalPaise, captureCount: captures.length })},
      now()
    )
  `);

  await tx.execute(sql`
    INSERT INTO "order_hold_events" (
      "id", "tenant_id", "outlet_id", "order_id", "event_type", "actor_type", "actor_id", "payload", "created_at"
    ) VALUES (
      gen_random_uuid(), ${principal.tenantId}::uuid, ${outletId}::uuid, ${orderId}::uuid,
      'ManagerResolutionExecuted', 'staff', ${principal.userId}::uuid,
      ${JSON.stringify({ action: 'RouteToExternalReceipt', receiptId, routedPaise: totalPaise })},
      now()
    )
  `);

  return {
    action: 'RouteToExternalReceipt',
    orderId,
    status: 'Cancelled',
    externalReceiptId: receiptId,
    routedPaise: totalPaise,
    allocationCount: captures.length,
  };
}
