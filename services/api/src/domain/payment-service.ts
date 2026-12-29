import { sql } from 'drizzle-orm';
import crypto from 'node:crypto';
import { DomainError } from '../plugins/error-handler.ts';
import { authorize, RbacError } from './rbac-service.ts';
import { assertManagerAuthority } from './settlement-service.ts';
import { generateKitchenTicketsForOrderAtomic } from './kitchen-service.ts';
import type { StaffPrincipal } from '../../../../packages/db/src/infra/transaction-context.ts';
import type {
  RecordPaymentInput,
  RecordPaymentResult,
  ListBillPaymentsResult,
  PaymentView,
  BillFinancialSummary,
  BillPaymentStatus,
  PaymentMethod,
  VoidPaymentInput,
  VoidPaymentResult,
  RecordRefundInput,
  RecordRefundResult,
  ResolveExternalReceiptInput,
  ResolveExternalReceiptResult,
  ConfirmCashRefundDisbursementInput,
  ConfirmCashRefundDisbursementResult,
  ResolveExternalReceiptToOrderInput,
  ResolveExternalReceiptToOrderResult,
  CancelReplacementOrderInput,
  CancelReplacementOrderResult,
  ReverseSettledReplacementOrderRoute1Input,
  ReverseSettledReplacementOrderRoute1Result,
  RefundSettledReplacementOrderRoute2Input,
  RefundSettledReplacementOrderRoute2Result,
  ExternalReceiptHistoryResult,
} from './types.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Normalizes payment references according to Q-023 Option 3:
 * Trims leading/trailing whitespace and converts to uppercase.
 */
export function normalizePaymentReference(ref: string): string {
  return ref.trim().toUpperCase();
}

/**
 * Derives the bill payment status per Decision Register v0.7 §5.5 and DEC-042:
 *
 * Invariant: Payment status is ALWAYS dynamically derived from Total Payable (T)
 * and Net Valid Money (N). It is NEVER stored as a column on bills or payments.
 *
 * Formula:
 * - T = 0 and N = 0 => 'ZeroDue'
 * - T > 0 and N = 0 => 'Unpaid'
 * - N > 0 and N < T => 'PartiallyPaid'
 * - N = T and T > 0 => 'Paid'
 * - N > T           => 'CreditDue'
 */
export interface BillReceiptItemView {
  itemId: string;
  itemName: string;
  quantity: number;
  basePricePaise: number;
  modifierSubtotalPaise: number;
  lineSubtotalPaise: number;
  taxPaise: number;
  notes: string | null;
  modifiers: unknown;
}

export interface BillReceiptAdjustmentView {
  id: string;
  adjustmentType: string;
  amountPaise: number;
  reason: string | null;
  createdAt: string;
}

export interface BillReceiptPaymentView {
  id: string;
  paymentMethod: PaymentMethod;
  amountPaise: number;
  referenceId: string | null;
  isVoided: boolean;
  recordedAt: string;
}

export interface BillReceiptView {
  receiptType: 'ORDER_PAYMENT_RECEIPT';
  businessName: string;
  outletName: string;
  receiptTimestamp: string;
  billId: string | null;
  sessionId: string | null;
  orderId: string | null;
  dailyOrderNumber: string | null;
  destination: {
    fulfillmentMode: string | null;
    contextLabel: string | null;
    screenLabel: string | null;
    seatNumber: string | null;
  };
  items: BillReceiptItemView[];
  subtotalPaise: number;
  taxPaise: number;
  roundOffPaise: number;
  adjustments: BillReceiptAdjustmentView[];
  totalPayablePaise: number;
  netValidPaise: number;
  remainingBalancePaise: number;
  derivedStatus: BillPaymentStatus;
  isClosed: boolean;
  closureKind: string | null;
  closedAt: string | null;
  payments: BillReceiptPaymentView[];
}

export function deriveBillPaymentStatus(
  totalPayablePaise: number,
  netValidPaise: number,
): BillPaymentStatus {
  if (totalPayablePaise === 0 && netValidPaise === 0) {
    return 'ZeroDue';
  }
  if (totalPayablePaise > 0 && netValidPaise === 0) {
    return 'Unpaid';
  }
  if (netValidPaise > 0 && netValidPaise < totalPayablePaise) {
    return 'PartiallyPaid';
  }
  if (netValidPaise === totalPayablePaise && totalPayablePaise > 0) {
    return 'Paid';
  }
  return 'CreditDue';
}

/**
 * Computes the complete financial summary and derived payment status for a bill.
 */
export async function calculateBillFinancialSummary(
  tx: any,
  tenantId: string,
  outletId: string,
  billId: string,
): Promise<BillFinancialSummary> {
  // 1. Fetch current bill liability state
  const billRes: any = await tx.execute(sql`
    SELECT "id", "subtotal_paise", "tax_paise", "round_off_paise", "total_payable_paise", "status", "closure_kind"
    FROM "bills"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${billId}::uuid
  `);
  const billRows = billRes.rows || billRes;
  if (!billRows || billRows.length === 0) {
    throw new DomainError('bill_not_found', 'Bill not found in this tenant and outlet', 404);
  }
  const bill = billRows[0];

  // 2. Fetch sum of valid (non-voided) payments
  const paymentsRes: any = await tx.execute(sql`
    SELECT COALESCE(SUM(p."amount_paise"), 0) AS total_valid_paise
    FROM "payments" p
    LEFT JOIN "payment_void_events" v 
      ON v."tenant_id" = p."tenant_id" 
     AND v."outlet_id" = p."outlet_id" 
     AND v."payment_id" = p."id"
    WHERE p."tenant_id" = ${tenantId}::uuid
      AND p."outlet_id" = ${outletId}::uuid
      AND p."bill_id" = ${billId}::uuid
      AND v."id" IS NULL
  `);
  const paymentsRows = paymentsRes.rows || paymentsRes;
  const totalValidPaymentsPaise = Number(paymentsRows[0]?.total_valid_paise || 0);

  // 3. Fetch sum of completed refunds against this bill
  const refundsRes: any = await tx.execute(sql`
    SELECT COALESCE(SUM(r."amount_paise"), 0) AS total_refunds_paise
    FROM "refund_records" r
    WHERE r."tenant_id" = ${tenantId}::uuid
      AND r."outlet_id" = ${outletId}::uuid
      AND r."bill_id" = ${billId}::uuid
  `);
  const refundsRows = refundsRes.rows || refundsRes;
  const totalRefundsPaise = Number(refundsRows[0]?.total_refunds_paise || 0);

  // 3.5 Fetch sum of completed allocation reversals against this bill (if table exists)
  let totalReversalsPaise = 0;
  const tableCheckRes: any = await tx.execute(sql`
    SELECT to_regclass('public.external_receipt_reversals') AS tbl
  `);
  const tableCheckRows = tableCheckRes.rows || tableCheckRes;
  if (tableCheckRows && tableCheckRows[0]?.tbl) {
    const reversalsRes: any = await tx.execute(sql`
      SELECT COALESCE(SUM(rev."amount_paise"), 0) AS total_reversals_paise
      FROM "external_receipt_reversals" rev
      WHERE rev."tenant_id" = ${tenantId}::uuid
        AND rev."outlet_id" = ${outletId}::uuid
        AND rev."bill_id" = ${billId}::uuid
    `);
    const revRows = reversalsRes.rows || reversalsRes;
    totalReversalsPaise = Number(revRows[0]?.total_reversals_paise || 0);
  }

  // 4. Compute N = Net Valid Money
  const netValidPaise = totalValidPaymentsPaise - totalRefundsPaise - totalReversalsPaise;
  const totalPayablePaise = Number(bill.total_payable_paise || 0);
  const derivedStatus = deriveBillPaymentStatus(totalPayablePaise, netValidPaise);

  return {
    billId: bill.id,
    subtotalPaise: Number(bill.subtotal_paise || 0),
    taxPaise: Number(bill.tax_paise || 0),
    totalPayablePaise,
    totalValidPaymentsPaise,
    totalRefundsPaise,
    totalReversalsPaise,
    netValidPaise,
    derivedStatus,
    isClosed: bill.status === 'Closed',
    closureKind: bill.closure_kind || null,
  };
}

/**
 * Authoritative Fastify service to record a payment tender against a bill.
 *
 * Invariants:
 * 1. Integer paise arithmetic only (INR x 100); no floating point numbers.
 * 2. RBAC check requires 'pos.collect_payment' permission in target tenant and outlet.
 * 3. Lock order: Lock target bill 'FOR UPDATE' prior to inserting payment.
 * 4. Closed bills strictly reject new payments (409 Conflict).
 * 5. Idempotent replay: Identical request returns cached result; conflicting payload returns 409.
 * 6. Reference validation & Q-023 Option 3 Scope-Bounded Registry:
 *    - Cash: reference_id MUST be null.
 *    - Card / UPI: reference_id is mandatory, normalized, and checked in payment_reference_registry.
 *    - UPI: verified_by_staff_id is mandatory (staff attribution of soundbox/screen check).
 *    - Duplicate active reference: Rejected with 409.
 *    - Voided reference on same bill: Reused and reactivated.
 *    - Voided reference on different bill: Rejected with 409.
 * 7. Append-only ledger: Payments table never permits UPDATE or DELETE.
 * 8. Derived status: Returned dynamically; never stored as a database column.
 */
export async function recordPaymentOperation(
  tx: any,
  principal: StaffPrincipal,
  input: RecordPaymentInput,
): Promise<RecordPaymentResult> {
  const { billId, outletId, paymentMethod, amountPaise, referenceId, verifiedByStaffId, idempotencyKey } = input;

  // 1. Validate mandatory inputs & formats
  if (!billId || !UUID_REGEX.test(billId)) {
    throw new DomainError('invalid_bill_id', 'Bill ID must be a valid UUID', 400);
  }
  if (!outletId || !UUID_REGEX.test(outletId)) {
    throw new DomainError('invalid_outlet_id', 'Outlet ID must be a valid UUID', 400);
  }
  if (!idempotencyKey || typeof idempotencyKey !== 'string' || idempotencyKey.trim().length === 0) {
    throw new DomainError('invalid_idempotency_key', 'Idempotency key must be a non-empty string', 400);
  }
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
    throw new DomainError('invalid_amount', 'Payment amount must be a positive integer in paise', 400);
  }
  if (!['Cash', 'Card', 'UPI', 'ExternalReceipt'].includes(paymentMethod)) {
    throw new DomainError('invalid_payment_method', "Payment method must be 'Cash', 'Card', 'UPI', or 'ExternalReceipt'", 400);
  }

  // 2. Validate tender-specific reference and verification rules
  let normalizedReference: string | null = null;
  if (paymentMethod === 'Cash') {
    if (referenceId && referenceId.trim().length > 0) {
      throw new DomainError('invalid_payment_reference', 'Cash payments must not have external reference IDs', 400);
    }
  } else if (paymentMethod === 'ExternalReceipt') {
    if (!referenceId || typeof referenceId !== 'string' || !referenceId.startsWith('EXT-REC:')) {
      throw new DomainError('invalid_payment_reference', 'ExternalReceipt payments must have an EXT-REC: reference ID', 400);
    }
  } else {
    // Card or UPI
    if (!referenceId || typeof referenceId !== 'string' || referenceId.trim().length === 0) {
      throw new DomainError('missing_payment_reference', `External reference ID is mandatory for ${paymentMethod} payments`, 400);
    }
    normalizedReference = normalizePaymentReference(referenceId);

    // UPI requires explicit staff verification attribution (soundbox / terminal check per DEC-054)
    if (paymentMethod === 'UPI') {
      if (!verifiedByStaffId || !UUID_REGEX.test(verifiedByStaffId)) {
        throw new DomainError('missing_verification_actor', 'Manually verified UPI payments require verifiedByStaffId attribution', 400);
      }
    }
  }

  if (verifiedByStaffId && !UUID_REGEX.test(verifiedByStaffId)) {
    throw new DomainError('invalid_verification_actor', 'verifiedByStaffId must be a valid UUID', 400);
  }

  // 3. RBAC Authorization: check pos.collect_payment permission
  const authDecision = await authorize(tx, {
    principal,
    permission: 'pos.collect_payment',
    tenantId: principal.tenantId,
    outletId,
  });
  if (!authDecision.allowed) {
    throw new RbacError(
      authDecision.code || 'permission_denied',
      authDecision.reason || 'Staff member lacks pos.collect_payment permission',
      403,
    );
  }

  // 4. Verify staff assignment to outlet
  const assignmentRes: any = await tx.execute(sql`
    SELECT 1
    FROM "staff_outlet_assignments"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "staff_user_id" = ${principal.userId}::uuid
      AND "outlet_id" = ${outletId}::uuid
    LIMIT 1
  `);
  const assignmentRows = assignmentRes.rows || assignmentRes;
  if (!assignmentRows || assignmentRows.length === 0) {
    throw new DomainError('outlet_access_denied', 'Staff member is not assigned to this outlet', 403);
  }

  // 5. Check Idempotency under tenant/outlet scope
  const existingPayRes: any = await tx.execute(sql`
    SELECT "id", "bill_id", "payment_method", "amount_paise", "reference_id", "recorded_by_staff_id", "verified_by_staff_id", "recorded_at"
    FROM "payments"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "idempotency_key" = ${idempotencyKey}
  `);
  const existingPayRows = existingPayRes.rows || existingPayRes;
  if (existingPayRows && existingPayRows.length > 0) {
    const existing = existingPayRows[0];
    // Verify payload coherence
    if (
      existing.bill_id === billId &&
      existing.payment_method === paymentMethod &&
      Number(existing.amount_paise) === amountPaise &&
      (existing.reference_id || null) === (referenceId || null)
    ) {
      // Idempotent replay: return previous payment result and current summary
      const summary = await calculateBillFinancialSummary(tx, principal.tenantId, outletId, billId);
      return {
        payment: {
          id: existing.id,
          tenantId: principal.tenantId,
          outletId,
          billId: existing.bill_id,
          paymentMethod: existing.payment_method,
          amountPaise: Number(existing.amount_paise),
          referenceId: existing.reference_id,
          recordedByStaffId: existing.recorded_by_staff_id,
          verifiedByStaffId: existing.verified_by_staff_id,
          idempotencyKey,
          isVoided: false,
          recordedAt: new Date(existing.recorded_at).toISOString(),
        },
        billSummary: summary,
      };
    } else {
      throw new DomainError('idempotency_conflict', 'Idempotency key was previously used with a different payment payload', 409);
    }
  }

  // 6. Lock target bill FOR UPDATE (Lock hierarchy: bills -> payments)
  const billRes: any = await tx.execute(sql`
    SELECT "id", "outlet_id", "status"
    FROM "bills"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "id" = ${billId}::uuid
    FOR UPDATE
  `);
  const billRows = billRes.rows || billRes;
  if (!billRows || billRows.length === 0) {
    throw new DomainError('bill_not_found', 'Bill not found in this tenant', 404);
  }
  const bill = billRows[0];
  if (bill.outlet_id !== outletId) {
    throw new DomainError('outlet_mismatch', 'Bill belongs to a different outlet', 400);
  }
  if (bill.status !== 'Open') {
    throw new DomainError('bill_already_closed', 'Cannot record payment against a closed bill', 409);
  }

  const newPaymentId = crypto.randomUUID();

  // 7. Payment Reference Registry Validation (Q-023 Option 3) for Card & UPI
  let existingRegEntry: any = null;
  if (normalizedReference && (paymentMethod === 'Card' || paymentMethod === 'UPI')) {
    const regRes: any = await tx.execute(sql`
      SELECT "id", "first_bill_id", "current_payment_id", "status"
      FROM "payment_reference_registry"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "payment_method" = ${paymentMethod}
        AND "normalized_reference" = ${normalizedReference}
      FOR UPDATE
    `);
    const regRows = regRes.rows || regRes;
    if (regRows && regRows.length > 0) {
      existingRegEntry = regRows[0];
      if (existingRegEntry.status === 'Active') {
        throw new DomainError(
          'duplicate_payment_reference',
          `Payment reference ${normalizedReference} is already active in this outlet`,
          409,
          { normalizedReference, paymentMethod },
        );
      } else if (existingRegEntry.status === 'VoidedReleased') {
        // Same-bill reuse check
        if (existingRegEntry.first_bill_id !== billId) {
          throw new DomainError(
            'reference_already_used_on_different_bill',
            `Payment reference ${normalizedReference} was previously used on another bill and cannot be recycled`,
            409,
            { normalizedReference, paymentMethod, firstBillId: existingRegEntry.first_bill_id },
          );
        }
      }
    }
  }

  // 8. Insert append-only payment record
  const recordedAt = new Date();
  await tx.execute(sql`
    INSERT INTO "payments" (
      "id",
      "tenant_id",
      "outlet_id",
      "bill_id",
      "payment_method",
      "amount_paise",
      "reference_id",
      "recorded_by_staff_id",
      "verified_by_staff_id",
      "idempotency_key",
      "recorded_at",
      "created_at"
    ) VALUES (
      ${newPaymentId}::uuid,
      ${principal.tenantId}::uuid,
      ${outletId}::uuid,
      ${billId}::uuid,
      ${paymentMethod},
      ${amountPaise},
      ${referenceId || null},
      ${principal.userId}::uuid,
      ${verifiedByStaffId ? sql`${verifiedByStaffId}::uuid` : null},
      ${idempotencyKey},
      ${recordedAt.toISOString()}::timestamptz,
      ${recordedAt.toISOString()}::timestamptz
    )
  `);

  // 9. Payment Reference Registry Update/Insert (satisfying fk_pay_ref_reg_payment to payments)
  if (normalizedReference && (paymentMethod === 'Card' || paymentMethod === 'UPI')) {
    if (existingRegEntry) {
      // Allowed: Same-bill typo correction. Reactivate registry entry.
      await tx.execute(sql`
        UPDATE "payment_reference_registry"
        SET "status" = 'Active',
            "current_payment_id" = ${newPaymentId}::uuid,
            "updated_at" = now()
        WHERE "id" = ${existingRegEntry.id}::uuid
      `);
    } else {
      // Fresh reference: Insert into registry
      await tx.execute(sql`
        INSERT INTO "payment_reference_registry"
          ("tenant_id", "outlet_id", "payment_method", "normalized_reference", "first_bill_id", "current_payment_id", "status")
        VALUES
          (${principal.tenantId}::uuid, ${outletId}::uuid, ${paymentMethod}, ${normalizedReference}, ${billId}::uuid, ${newPaymentId}::uuid, 'Active')
      `);
    }
  }

  // 9. Compute updated bill summary and derived payment status
  const billSummary = await calculateBillFinancialSummary(tx, principal.tenantId, outletId, billId);

  return {
    payment: {
      id: newPaymentId,
      tenantId: principal.tenantId,
      outletId,
      billId,
      paymentMethod,
      amountPaise,
      referenceId: referenceId || null,
      recordedByStaffId: principal.userId,
      verifiedByStaffId: verifiedByStaffId || null,
      idempotencyKey,
      isVoided: false,
      recordedAt: recordedAt.toISOString(),
    },
    billSummary,
  };
}

/**
 * Lists all recorded payments and calculates the financial summary for a bill.
 */
export async function listBillPaymentsOperation(
  tx: any,
  principal: StaffPrincipal,
  billId: string,
  outletId: string,
): Promise<ListBillPaymentsResult> {
  if (!billId || !UUID_REGEX.test(billId)) {
    throw new DomainError('invalid_bill_id', 'Bill ID must be a valid UUID', 400);
  }
  if (!outletId || !UUID_REGEX.test(outletId)) {
    throw new DomainError('invalid_outlet_id', 'Outlet ID must be a valid UUID', 400);
  }

  // Verify staff outlet assignment
  const assignmentRes: any = await tx.execute(sql`
    SELECT 1
    FROM "staff_outlet_assignments"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "staff_user_id" = ${principal.userId}::uuid
      AND "outlet_id" = ${outletId}::uuid
    LIMIT 1
  `);
  const assignmentRows = assignmentRes.rows || assignmentRes;
  if (!assignmentRows || assignmentRows.length === 0) {
    throw new DomainError('outlet_access_denied', 'Staff member is not assigned to this outlet', 403);
  }

  // Calculate bill summary
  const billSummary = await calculateBillFinancialSummary(tx, principal.tenantId, outletId, billId);

  // Fetch all payment records with void status
  const paymentsRes: any = await tx.execute(sql`
    SELECT 
      p."id",
      p."tenant_id",
      p."outlet_id",
      p."bill_id",
      p."payment_method",
      p."amount_paise",
      p."reference_id",
      p."recorded_by_staff_id",
      p."verified_by_staff_id",
      p."idempotency_key",
      p."recorded_at",
      CASE WHEN v."id" IS NOT NULL THEN true ELSE false END AS is_voided
    FROM "payments" p
    LEFT JOIN "payment_void_events" v 
      ON v."tenant_id" = p."tenant_id" 
     AND v."outlet_id" = p."outlet_id" 
     AND v."payment_id" = p."id"
    WHERE p."tenant_id" = ${principal.tenantId}::uuid
      AND p."outlet_id" = ${outletId}::uuid
      AND p."bill_id" = ${billId}::uuid
    ORDER BY p."recorded_at" ASC
  `);
  const paymentsRows = paymentsRes.rows || paymentsRes;

  const payments: PaymentView[] = (paymentsRows || []).map((row: any) => ({
    id: row.id,
    tenantId: row.tenant_id,
    outletId: row.outlet_id,
    billId: row.bill_id,
    paymentMethod: row.payment_method as PaymentMethod,
    amountPaise: Number(row.amount_paise),
    referenceId: row.reference_id,
    recordedByStaffId: row.recorded_by_staff_id,
    verifiedByStaffId: row.verified_by_staff_id,
    idempotencyKey: row.idempotency_key,
    isVoided: Boolean(row.is_voided),
    recordedAt: new Date(row.recorded_at).toISOString(),
  }));

  return {
    billSummary,
    payments,
  };
}

function formatDailyOrderNumber(num: unknown): string | null {
  if (num === null || num === undefined) return null;
  return `#${String(num).padStart(3, '0')}`;
}

async function fetchReceiptOrderLines(
  tx: any,
  orderIds: string[],
): Promise<BillReceiptItemView[]> {
  if (orderIds.length === 0) return [];

  const modColRes: any = await tx.execute(sql`
    SELECT COUNT(*)::int AS cnt
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'order_lines'
      AND column_name IN ('modifier_subtotal_paise', 'modifier_selection_snapshot')
  `);
  const hasModCols = Number(((modColRes.rows || modColRes)[0]?.cnt) ?? 0) === 2;

  const items: BillReceiptItemView[] = [];
  for (const oid of orderIds) {
    const linesRes: any = hasModCols
      ? await tx.execute(sql`
          SELECT
            ol."menu_item_id" AS "item_id",
            ol."snapshot_item_name" AS "name",
            ol."snapshot_base_price_paise" AS "base_price_paise",
            ol."quantity",
            ol."modifier_subtotal_paise",
            ol."line_subtotal_paise",
            ol."tax_paise",
            ol."notes",
            ol."modifier_selection_snapshot"
          FROM "order_lines" ol
          WHERE ol."order_id" = ${oid}::uuid
          ORDER BY ol."created_at" ASC
        `)
      : await tx.execute(sql`
          SELECT
            ol."menu_item_id" AS "item_id",
            ol."snapshot_item_name" AS "name",
            ol."snapshot_base_price_paise" AS "base_price_paise",
            ol."quantity",
            ol."line_subtotal_paise",
            ol."tax_paise",
            ol."notes"
          FROM "order_lines" ol
          WHERE ol."order_id" = ${oid}::uuid
          ORDER BY ol."created_at" ASC
        `);

    for (const l of linesRes.rows || linesRes) {
      let modifiers: unknown = null;
      if (l.modifier_selection_snapshot !== undefined && l.modifier_selection_snapshot !== null) {
        if (typeof l.modifier_selection_snapshot === 'string') {
          try {
            modifiers = JSON.parse(l.modifier_selection_snapshot);
          } catch {
            modifiers = null;
          }
        } else {
          modifiers = l.modifier_selection_snapshot;
        }
      }
      items.push({
        itemId: l.item_id,
        itemName: l.name,
        quantity: Number(l.quantity),
        basePricePaise: Number(l.base_price_paise || 0),
        modifierSubtotalPaise: Number(l.modifier_subtotal_paise ?? 0),
        lineSubtotalPaise: Number(l.line_subtotal_paise || 0),
        taxPaise: Number(l.tax_paise || 0),
        notes: l.notes ?? null,
        modifiers,
      });
    }
  }
  return items;
}

async function buildBillReceiptProjection(
  tx: any,
  tenantId: string,
  outletId: string,
  billId: string,
  preferredOrderId?: string,
): Promise<BillReceiptView> {
  const billSummary = await calculateBillFinancialSummary(tx, tenantId, outletId, billId);

  const metaRes: any = await tx.execute(sql`
    SELECT
      b."session_id",
      b."round_off_paise",
      b."closed_at",
      t."name" AS "business_name",
      o."name" AS "outlet_name"
    FROM "bills" b
    JOIN "tenants" t ON t."id" = b."tenant_id"
    JOIN "outlets" o ON o."id" = b."outlet_id" AND o."tenant_id" = b."tenant_id"
    WHERE b."tenant_id" = ${tenantId}::uuid
      AND b."outlet_id" = ${outletId}::uuid
      AND b."id" = ${billId}::uuid
    LIMIT 1
  `);
  const meta = (metaRes.rows || metaRes)[0];

  const cinemaColRes: any = await tx.execute(sql`
    SELECT COUNT(*)::int AS cnt
    FROM pg_attribute
    WHERE attrelid = 'orders'::regclass
      AND attname IN ('screen_id', 'screen_label', 'seat_number', 'fulfillment_mode')
      AND NOT attisdropped
  `);
  const hasCinemaCols = Number(((cinemaColRes.rows || cinemaColRes)[0]?.cnt) ?? 0) === 4;

  const ordersRes: any = await tx.execute(sql`
    SELECT
      ord."id",
      ord."daily_order_number",
      ${hasCinemaCols ? sql`ord."screen_label", ord."seat_number", ord."fulfillment_mode",` : sql``}
      sc."label" AS "context_label",
      sc."context_type" AS "context_type"
    FROM "orders" ord
    LEFT JOIN "service_contexts" sc
      ON sc."id" = ord."context_id"
     AND sc."tenant_id" = ord."tenant_id"
     AND sc."outlet_id" = ord."outlet_id"
    WHERE ord."tenant_id" = ${tenantId}::uuid
      AND ord."outlet_id" = ${outletId}::uuid
      AND ord."bill_id" = ${billId}::uuid
    ORDER BY ord."created_at" ASC
  `);
  const orderRows = ordersRes.rows || ordersRes;
  const primaryOrder =
    (preferredOrderId ? orderRows.find((r: any) => r.id === preferredOrderId) : null) ||
    orderRows[0] ||
    null;

  const items = await fetchReceiptOrderLines(
    tx,
    orderRows.map((r: any) => r.id),
  );

  let adjustments: BillReceiptAdjustmentView[] = [];
  const adjRegRes: any = await tx.execute(sql`SELECT to_regclass('public.bill_adjustments') AS tbl`);
  if ((adjRegRes.rows || adjRegRes)[0]?.tbl) {
    const adjRes: any = await tx.execute(sql`
      SELECT "id", "adjustment_type", "amount_paise", "reason", "created_at"
      FROM "bill_adjustments"
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "bill_id" = ${billId}::uuid
      ORDER BY "created_at" ASC
    `);
    adjustments = ((adjRes.rows || adjRes) || []).map((a: any) => ({
      id: a.id,
      adjustmentType: a.adjustment_type,
      amountPaise: Number(a.amount_paise),
      reason: a.reason ?? null,
      createdAt: new Date(a.created_at).toISOString(),
    }));
  }

  const paymentsRes: any = await tx.execute(sql`
    SELECT
      p."id",
      p."payment_method",
      p."amount_paise",
      p."reference_id",
      p."recorded_at",
      CASE WHEN v."id" IS NOT NULL THEN true ELSE false END AS is_voided
    FROM "payments" p
    LEFT JOIN "payment_void_events" v
      ON v."tenant_id" = p."tenant_id"
     AND v."outlet_id" = p."outlet_id"
     AND v."payment_id" = p."id"
    WHERE p."tenant_id" = ${tenantId}::uuid
      AND p."outlet_id" = ${outletId}::uuid
      AND p."bill_id" = ${billId}::uuid
    ORDER BY p."recorded_at" ASC
  `);
  const payments: BillReceiptPaymentView[] = ((paymentsRes.rows || paymentsRes) || []).map((p: any) => ({
    id: p.id,
    paymentMethod: p.payment_method as PaymentMethod,
    amountPaise: Number(p.amount_paise),
    referenceId: p.reference_id ?? null,
    isVoided: Boolean(p.is_voided),
    recordedAt: new Date(p.recorded_at).toISOString(),
  }));

  return {
    receiptType: 'ORDER_PAYMENT_RECEIPT',
    businessName: meta?.business_name || 'ASSO Partner',
    outletName: meta?.outlet_name || 'Outlet',
    receiptTimestamp: new Date().toISOString(),
    billId: billSummary.billId,
    sessionId: meta?.session_id ?? null,
    orderId: primaryOrder?.id ?? null,
    dailyOrderNumber: formatDailyOrderNumber(primaryOrder?.daily_order_number),
    destination: {
      fulfillmentMode: primaryOrder?.fulfillment_mode ?? primaryOrder?.context_type ?? null,
      contextLabel: primaryOrder?.context_label ?? null,
      screenLabel: primaryOrder?.screen_label ?? null,
      seatNumber: primaryOrder?.seat_number ?? null,
    },
    items,
    subtotalPaise: billSummary.subtotalPaise,
    taxPaise: billSummary.taxPaise,
    roundOffPaise: Number(meta?.round_off_paise || 0),
    adjustments,
    totalPayablePaise: billSummary.totalPayablePaise,
    netValidPaise: billSummary.netValidPaise,
    remainingBalancePaise: Math.max(0, billSummary.totalPayablePaise - billSummary.netValidPaise),
    derivedStatus: billSummary.derivedStatus,
    isClosed: billSummary.isClosed,
    closureKind: billSummary.closureKind,
    closedAt: meta?.closed_at ? new Date(meta.closed_at).toISOString() : null,
    payments,
  };
}

/**
 * Staff-scoped read-only Order & Payment Receipt projection.
 */
export async function getStaffBillReceiptOperation(
  tx: any,
  principal: StaffPrincipal,
  billId: string,
  outletId: string,
): Promise<BillReceiptView> {
  if (!billId || !UUID_REGEX.test(billId)) {
    throw new DomainError('invalid_bill_id', 'Bill ID must be a valid UUID', 400);
  }
  if (!outletId || !UUID_REGEX.test(outletId)) {
    throw new DomainError('invalid_outlet_id', 'Outlet ID must be a valid UUID', 400);
  }

  const assignmentRes: any = await tx.execute(sql`
    SELECT 1
    FROM "staff_outlet_assignments"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "staff_user_id" = ${principal.userId}::uuid
      AND "outlet_id" = ${outletId}::uuid
    LIMIT 1
  `);
  const assignmentRows = assignmentRes.rows || assignmentRes;
  if (!assignmentRows || assignmentRows.length === 0) {
    throw new DomainError('outlet_access_denied', 'Staff member is not assigned to this outlet', 403);
  }

  return buildBillReceiptProjection(tx, principal.tenantId, outletId, billId);
}

/**
 * Customer-scoped read-only Order & Payment Receipt projection.
 * Supports both billed orders and pre-bill orders (AwaitingStaffAcceptance / AwaitingPayment).
 */
export async function getCustomerOrderReceiptOperation(
  tx: any,
  params: { tenantId: string; outletId: string; orderId: string; billId: string | null },
): Promise<BillReceiptView> {
  if (params.billId) {
    return buildBillReceiptProjection(tx, params.tenantId, params.outletId, params.billId, params.orderId);
  }

  const cinemaColRes: any = await tx.execute(sql`
    SELECT COUNT(*)::int AS cnt
    FROM pg_attribute
    WHERE attrelid = 'orders'::regclass
      AND attname IN ('screen_id', 'screen_label', 'seat_number', 'fulfillment_mode')
      AND NOT attisdropped
  `);
  const hasCinemaCols = Number(((cinemaColRes.rows || cinemaColRes)[0]?.cnt) ?? 0) === 4;

  const orderRes: any = await tx.execute(sql`
    SELECT
      ord."id",
      ord."session_id",
      ord."daily_order_number",
      ord."subtotal_paise",
      ord."tax_paise",
      ord."total_paise",
      ${hasCinemaCols ? sql`ord."screen_label", ord."seat_number", ord."fulfillment_mode",` : sql``}
      t."name" AS "business_name",
      o."name" AS "outlet_name",
      sc."label" AS "context_label",
      sc."context_type" AS "context_type"
    FROM "orders" ord
    JOIN "tenants" t ON t."id" = ord."tenant_id"
    JOIN "outlets" o ON o."id" = ord."outlet_id" AND o."tenant_id" = ord."tenant_id"
    LEFT JOIN "service_contexts" sc
      ON sc."id" = ord."context_id"
     AND sc."tenant_id" = ord."tenant_id"
     AND sc."outlet_id" = ord."outlet_id"
    WHERE ord."tenant_id" = ${params.tenantId}::uuid
      AND ord."outlet_id" = ${params.outletId}::uuid
      AND ord."id" = ${params.orderId}::uuid
    LIMIT 1
  `);
  const row = (orderRes.rows || orderRes)[0];
  if (!row) {
    throw new DomainError('order_not_found', 'Order not found', 404);
  }

  const items = await fetchReceiptOrderLines(tx, [row.id]);
  const totalPayablePaise = Number(row.total_paise || 0);
  const derivedStatus = deriveBillPaymentStatus(totalPayablePaise, 0);

  return {
    receiptType: 'ORDER_PAYMENT_RECEIPT',
    businessName: row.business_name || 'ASSO Partner',
    outletName: row.outlet_name || 'Outlet',
    receiptTimestamp: new Date().toISOString(),
    billId: null,
    sessionId: row.session_id ?? null,
    orderId: row.id,
    dailyOrderNumber: formatDailyOrderNumber(row.daily_order_number),
    destination: {
      fulfillmentMode: row.fulfillment_mode ?? row.context_type ?? null,
      contextLabel: row.context_label ?? null,
      screenLabel: row.screen_label ?? null,
      seatNumber: row.seat_number ?? null,
    },
    items,
    subtotalPaise: Number(row.subtotal_paise || 0),
    taxPaise: Number(row.tax_paise || 0),
    roundOffPaise: 0,
    adjustments: [],
    totalPayablePaise,
    netValidPaise: 0,
    remainingBalancePaise: totalPayablePaise,
    derivedStatus,
    isClosed: false,
    closureKind: null,
    closedAt: null,
    payments: [],
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Phase 2E.4A-1: FINANCIAL CORRECTIONS & RESOLUTIONS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Asserts staff outlet assignment for tenant-scoped payment operations.
 */
async function assertStaffOutletAssignment(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
): Promise<void> {
  const assignmentRes: any = await tx.execute(sql`
    SELECT 1
    FROM "staff_outlet_assignments"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "staff_user_id" = ${principal.userId}::uuid
      AND "outlet_id" = ${outletId}::uuid
    LIMIT 1
  `);
  const assignmentRows = assignmentRes.rows || assignmentRes;
  if (!assignmentRows || assignmentRows.length === 0) {
    throw new DomainError('outlet_access_denied', 'Staff member is not assigned to this outlet', 403);
  }
}

/**
 * 1. VOID PAYMENT OPERATION (Q-024 Alternative A)
 *
 * Enforces:
 * - Case A: Original cashier self-void on open bill within 10 minutes of recorded_at (pos.collect_payment).
 * - Case B: Late void (> 10m) on open bill requires approved SP-18 authorization ('pos.payment.void').
 * - Case C: Peer staff void on open bill requires approved SP-18 authorization.
 * - Case D: Settled or written-off bills strictly reject voids (409 bill_already_closed); SP-18 cannot override.
 * - Case E: Option 4A invariant: partially or fully refunded payments cannot be voided (409 payment_has_refunds).
 * - Automatically releases payment reference in payment_reference_registry via database trigger.
 */
export async function voidPaymentOperation(
  tx: any,
  principal: StaffPrincipal,
  input: VoidPaymentInput,
): Promise<VoidPaymentResult> {
  const { billId, paymentId, outletId, approvalRequestId, idempotencyKey } = input;
  const voidReason = input.voidReason || input.reason;

  // 1. Input validation
  if (!billId || !UUID_REGEX.test(billId)) {
    throw new DomainError('invalid_bill_id', 'Bill ID must be a valid UUID', 400);
  }
  if (!paymentId || !UUID_REGEX.test(paymentId)) {
    throw new DomainError('invalid_payment_id', 'Payment ID must be a valid UUID', 400);
  }
  if (!outletId || !UUID_REGEX.test(outletId)) {
    throw new DomainError('invalid_outlet_id', 'Outlet ID must be a valid UUID', 400);
  }
  if (!voidReason || typeof voidReason !== 'string' || voidReason.trim().length === 0) {
    throw new DomainError('missing_void_reason', 'Void reason is mandatory', 400);
  }
  if (!idempotencyKey || typeof idempotencyKey !== 'string' || idempotencyKey.trim().length === 0) {
    throw new DomainError('missing_idempotency_key', 'Idempotency key is required', 400);
  }
  if (approvalRequestId && !UUID_REGEX.test(approvalRequestId)) {
    throw new DomainError('invalid_approval_request_id', 'Approval request ID must be a valid UUID', 400);
  }

  // 2. Staff Outlet Assignment
  await assertStaffOutletAssignment(tx, principal, outletId);

  // 3. Idempotency Check
  const existingVoidRes: any = await tx.execute(sql`
    SELECT "id", "payment_id", "bill_id", "void_reason", "voided_by_staff_id", "voided_at", "created_at"
    FROM "payment_void_events"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "idempotency_key" = ${idempotencyKey}
  `);
  const existingVoidRows = existingVoidRes.rows || existingVoidRes;
  if (existingVoidRows && existingVoidRows.length > 0) {
    const existing = existingVoidRows[0];
    if (existing.payment_id !== paymentId || existing.bill_id !== billId) {
      throw new DomainError('idempotency_conflict', 'Idempotency key was previously used with a different void payload', 409);
    }
    const billSummary = await calculateBillFinancialSummary(tx, principal.tenantId, outletId, billId);
    return {
      voidEvent: {
        id: existing.id,
        tenantId: principal.tenantId,
        outletId,
        billId: existing.bill_id,
        paymentId: existing.payment_id,
        voidReason: existing.void_reason,
        voidedByStaffId: existing.voided_by_staff_id,
        requiresApproval: Boolean(approvalRequestId),
        approvalRequestId: approvalRequestId || null,
        idempotencyKey,
        createdAt: new Date(existing.created_at || existing.voided_at).toISOString(),
      },
      billSummary,
    };
  }

  // 4. Inspect bill without lock to resolve parent hierarchy & enforce Case D
  const initialBillRes: any = await tx.execute(sql`
    SELECT "id", "session_id", "status", "closure_kind"
    FROM "bills"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${billId}::uuid
  `);
  const initialBillRows = initialBillRes.rows || initialBillRes;
  if (!initialBillRows || initialBillRows.length === 0) {
    throw new DomainError('bill_not_found', 'Bill not found in this tenant and outlet', 404);
  }
  const initialBill = initialBillRows[0];

  // Case D (Q-024 Alternative A): Settled or written-off bill rejection
  if (initialBill.status === 'Closed') {
    throw new DomainError(
      'bill_already_closed',
      `Cannot void payment: bill is already closed with closure kind '${initialBill.closure_kind}'. Post-settlement voids are strictly prohibited under Q-024 Alternative A.`,
      409,
      { closureKind: initialBill.closure_kind },
    );
  }

  // 5. Canonical Top-Down Lock Acquisition:
  // Rank 1: service_contexts -> Rank 2: table_sessions -> Rank 3: bills -> Rank 4: payments
  let contextId: string | null = null;
  if (initialBill.session_id) {
    const sessionRes: any = await tx.execute(sql`
      SELECT "context_id"
      FROM "table_sessions"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "id" = ${initialBill.session_id}::uuid
    `);
    const sessionRows = sessionRes.rows || sessionRes;
    if (sessionRows && sessionRows.length > 0) {
      contextId = sessionRows[0].context_id;
    }
  }

  if (contextId) {
    await tx.execute(sql`
      SELECT "id" FROM "service_contexts"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "id" = ${contextId}::uuid
      FOR UPDATE
    `);
  }

  if (initialBill.session_id) {
    await tx.execute(sql`
      SELECT "id" FROM "table_sessions"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "id" = ${initialBill.session_id}::uuid
      FOR UPDATE
    `);
  }

  const billLockRes: any = await tx.execute(sql`
    SELECT "id", "status", "closure_kind"
    FROM "bills"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${billId}::uuid
    FOR UPDATE
  `);
  const lockedBill = (billLockRes.rows || billLockRes)[0];
  if (lockedBill.status === 'Closed') {
    throw new DomainError(
      'bill_already_closed',
      `Cannot void payment: bill is already closed with closure kind '${lockedBill.closure_kind}'. Post-settlement voids are strictly prohibited under Q-024 Alternative A.`,
      409,
      { closureKind: lockedBill.closure_kind },
    );
  }

  // Rank 4: Lock payment row
  const paymentRes: any = await tx.execute(sql`
    SELECT "id", "bill_id", "outlet_id", "amount_paise", "recorded_by_staff_id", "recorded_at"
    FROM "payments"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "id" = ${paymentId}::uuid
    FOR UPDATE
  `);
  const paymentRows = paymentRes.rows || paymentRes;
  if (!paymentRows || paymentRows.length === 0) {
    throw new DomainError('payment_not_found', 'Payment not found in this tenant', 404);
  }
  const payment = paymentRows[0];
  if (payment.outlet_id !== outletId) {
    throw new DomainError('outlet_mismatch', 'Payment belongs to a different outlet', 400);
  }
  if (payment.bill_id !== billId) {
    throw new DomainError('bill_payment_mismatch', 'Payment does not belong to the specified bill', 400);
  }

  // 6. Check if payment is already voided
  const voidCheckRes: any = await tx.execute(sql`
    SELECT "id"
    FROM "payment_void_events"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "payment_id" = ${paymentId}::uuid
  `);
  const voidCheckRows = voidCheckRes.rows || voidCheckRes;
  if (voidCheckRows && voidCheckRows.length > 0) {
    throw new DomainError('payment_already_voided', 'Payment has already been voided', 409);
  }

  // 7. Case E: Option 4A Invariant — Partially or fully refunded payment cannot be voided
  const refundCheckRes: any = await tx.execute(sql`
    SELECT "id"
    FROM "refund_records"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "payment_id" = ${paymentId}::uuid
    LIMIT 1
  `);
  const refundCheckRows = refundCheckRes.rows || refundCheckRes;
  if (refundCheckRows && refundCheckRows.length > 0) {
    throw new DomainError(
      'payment_has_refunds',
      'Cannot void payment because completed refunds exist against it (Option 4A)',
      409,
    );
  }

  // 8. Attribution & Elapsed-Time Window Check (Case A vs Case B vs Case C)
  const windowCheckRes: any = await tx.execute(sql`
    SELECT (clock_timestamp() <= ${payment.recorded_at}::timestamptz + INTERVAL '10 minutes') AS is_within_window
  `);
  const isWithinWindow = Boolean((windowCheckRes.rows || windowCheckRes)[0]?.is_within_window);
  const isOriginalCashier = (payment.recorded_by_staff_id === principal.userId);

  if (isWithinWindow && isOriginalCashier) {
    // Case A: Cashier self-void permitted directly
    const authDecision = await authorize(tx, {
      principal,
      permission: 'pos.collect_payment',
      tenantId: principal.tenantId,
      outletId,
    });
    if (!authDecision.allowed) {
      throw new RbacError(
        authDecision.code || 'permission_denied',
        authDecision.reason || 'Staff member lacks pos.collect_payment permission',
        403,
      );
    }
  } else {
    // Case B (>10m) or Case C (peer staff member) -> Requires approved SP-18 manager authorization
    if (!approvalRequestId) {
      if (!isOriginalCashier) {
        throw new DomainError(
          'cashier_void_attribution_mismatch',
          "Voiding another staff member's payment requires approved manager authorization under SP-18",
          403,
        );
      } else {
        throw new DomainError(
          'void_window_expired_manager_approval_required',
          'Voiding a payment after the 10-minute window requires approved manager authorization under SP-18',
          403,
        );
      }
    }

    // Validate SP-18 Approval Request
    const appRes: any = await tx.execute(sql`
      SELECT "id", "tenant_id", "outlet_id", "action_type", "target_id", "status", "expires_at", "execution_status"
      FROM "approval_requests"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "id" = ${approvalRequestId}::uuid
      FOR UPDATE
    `);
    const appRows = appRes.rows || appRes;
    if (!appRows || appRows.length === 0) {
      throw new DomainError('approval_request_not_found', 'Approval request not found in this tenant', 404);
    }
    const appReq = appRows[0];

    if (appReq.outlet_id && appReq.outlet_id !== outletId) {
      throw new DomainError('approval_outlet_mismatch', 'Approval request outlet does not match payment outlet', 403);
    }
    if (appReq.action_type !== 'pos.payment.void') {
      throw new DomainError('approval_action_mismatch', `Approval request action type '${appReq.action_type}' does not match 'pos.payment.void'`, 400);
    }
    if (appReq.target_id !== paymentId) {
      throw new DomainError('approval_target_mismatch', 'Approval request target does not match payment ID', 400);
    }
    if (appReq.status !== 'Approved') {
      throw new DomainError('approval_request_not_approved', `Approval request status is '${appReq.status}', must be 'Approved'`, 403);
    }
    if (new Date(appReq.expires_at).getTime() < Date.now()) {
      throw new DomainError('approval_request_expired', 'Approval request has expired', 403);
    }
    if (appReq.execution_status !== 'not_executed') {
      throw new DomainError('approval_already_executed', `Approval request has already been executed with status '${appReq.execution_status}'`, 409);
    }

    // Mark approval request as executed
    await tx.execute(sql`
      UPDATE "approval_requests"
      SET "execution_status" = 'executed',
          "executed_at" = now()
      WHERE "id" = ${approvalRequestId}::uuid
    `);
  }

  // 9. Insert immutable payment_void_events record
  // (trg_sync_void_to_reference_registry automatically synchronizes reference registry to VoidedReleased)
  const insertVoidRes: any = await tx.execute(sql`
    INSERT INTO "payment_void_events" (
      "id",
      "tenant_id",
      "outlet_id",
      "payment_id",
      "bill_id",
      "void_reason",
      "voided_by_staff_id",
      "idempotency_key",
      "voided_at",
      "created_at"
    ) VALUES (
      gen_random_uuid(),
      ${principal.tenantId}::uuid,
      ${outletId}::uuid,
      ${paymentId}::uuid,
      ${billId}::uuid,
      ${voidReason.trim()},
      ${principal.userId}::uuid,
      ${idempotencyKey},
      now(),
      now()
    )
    RETURNING "id", "created_at", "voided_at"
  `);
  const insertedRow = (insertVoidRes.rows || insertVoidRes)[0];

  // 10. Compute updated financial summary
  const billSummary = await calculateBillFinancialSummary(tx, principal.tenantId, outletId, billId);

  return {
    voidEvent: {
      id: insertedRow.id,
      tenantId: principal.tenantId,
      outletId,
      billId,
      paymentId,
      voidReason: voidReason.trim(),
      voidedByStaffId: principal.userId,
      requiresApproval: Boolean(approvalRequestId),
      approvalRequestId: approvalRequestId || null,
      idempotencyKey,
      createdAt: new Date(insertedRow.created_at || insertedRow.voided_at).toISOString(),
    },
    billSummary,
  };
}

/**
 * 2. RECORD REFUND OPERATION
 *
 * Implements customer refunds against a specific bill payment.
 * Enforces:
 * - RBAC permission check: 'pos.refund'
 * - Option 4A invariant: Voided payments cannot receive refunds (409 payment_is_voided)
 * - Aggregate ceiling: Total completed refunds for payment cannot exceed payment.amount_paise
 * - Multiple partial refunds permitted up to eligible ceiling
 * - Append-only immutable refund_records ledger
 * - Supported against Open and Settled bills (customer money returns post-settlement)
 */
export async function recordRefundOperation(
  tx: any,
  principal: StaffPrincipal,
  input: RecordRefundInput,
): Promise<RecordRefundResult> {
  const { billId, paymentId, outletId, amountPaise, reason, idempotencyKey } = input;

  // 1. Input validation
  if (!billId || !UUID_REGEX.test(billId)) {
    throw new DomainError('invalid_bill_id', 'Bill ID must be a valid UUID', 400);
  }
  if (!paymentId || !UUID_REGEX.test(paymentId)) {
    throw new DomainError('invalid_payment_id', 'Payment ID must be a valid UUID', 400);
  }
  if (!outletId || !UUID_REGEX.test(outletId)) {
    throw new DomainError('invalid_outlet_id', 'Outlet ID must be a valid UUID', 400);
  }
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
    throw new DomainError('invalid_amount', 'Refund amount must be a positive integer in paise', 400);
  }
  if (!reason || typeof reason !== 'string' || reason.trim().length === 0) {
    throw new DomainError('missing_refund_reason', 'Refund reason is mandatory', 400);
  }
  if (!idempotencyKey || typeof idempotencyKey !== 'string' || idempotencyKey.trim().length === 0) {
    throw new DomainError('missing_idempotency_key', 'Idempotency key is required', 400);
  }

  // 2. Staff Outlet Assignment
  await assertStaffOutletAssignment(tx, principal, outletId);

  // 3. RBAC Authorization: check pos.refund permission
  const authDecision = await authorize(tx, {
    principal,
    permission: 'pos.refund',
    tenantId: principal.tenantId,
    outletId,
  });
  if (!authDecision.allowed) {
    throw new RbacError(
      authDecision.code || 'permission_denied',
      authDecision.reason || 'Staff member lacks pos.refund permission',
      403,
    );
  }

  // 4. Idempotency Check
  const existingRefundRes: any = await tx.execute(sql`
    SELECT "id", "payment_id", "bill_id", "amount_paise", "reason", "authorized_by_staff_id", "recorded_at"
    FROM "refund_records"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "idempotency_key" = ${idempotencyKey}
  `);
  const existingRefundRows = existingRefundRes.rows || existingRefundRes;
  if (existingRefundRows && existingRefundRows.length > 0) {
    const existing = existingRefundRows[0];
    if (
      existing.payment_id !== paymentId ||
      existing.bill_id !== billId ||
      Number(existing.amount_paise) !== amountPaise
    ) {
      throw new DomainError('idempotency_conflict', 'Idempotency key was previously used with a different refund payload', 409);
    }
    const billSummary = await calculateBillFinancialSummary(tx, principal.tenantId, outletId, billId);
    return {
      refund: {
        id: existing.id,
        tenantId: principal.tenantId,
        outletId,
        billId: existing.bill_id,
        paymentId: existing.payment_id,
        externalReceiptId: null,
        amountPaise: Number(existing.amount_paise),
        reason: existing.reason,
        authorizedByStaffId: existing.authorized_by_staff_id,
        idempotencyKey,
        recordedAt: new Date(existing.recorded_at).toISOString(),
      },
      billSummary,
    };
  }

  // 5. Canonical Top-Down Lock Acquisition:
  // Rank 1: service_contexts -> Rank 2: table_sessions -> Rank 3: bills -> Rank 4: payments
  const initialBillRes: any = await tx.execute(sql`
    SELECT "id", "session_id", "status", "closure_kind"
    FROM "bills"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${billId}::uuid
  `);
  const initialBillRows = initialBillRes.rows || initialBillRes;
  if (!initialBillRows || initialBillRows.length === 0) {
    throw new DomainError('bill_not_found', 'Bill not found in this tenant and outlet', 404);
  }
  const initialBill = initialBillRows[0];

  let contextId: string | null = null;
  if (initialBill.session_id) {
    const sessionRes: any = await tx.execute(sql`
      SELECT "context_id"
      FROM "table_sessions"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "id" = ${initialBill.session_id}::uuid
    `);
    const sessionRows = sessionRes.rows || sessionRes;
    if (sessionRows && sessionRows.length > 0) {
      contextId = sessionRows[0].context_id;
    }
  }

  if (contextId) {
    await tx.execute(sql`
      SELECT "id" FROM "service_contexts"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "id" = ${contextId}::uuid
      FOR UPDATE
    `);
  }

  if (initialBill.session_id) {
    await tx.execute(sql`
      SELECT "id" FROM "table_sessions"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "id" = ${initialBill.session_id}::uuid
      FOR UPDATE
    `);
  }

  await tx.execute(sql`
    SELECT "id"
    FROM "bills"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${billId}::uuid
    FOR UPDATE
  `);

  // Rank 4: Lock payment row
  const paymentRes: any = await tx.execute(sql`
    SELECT "id", "bill_id", "outlet_id", "amount_paise"
    FROM "payments"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "id" = ${paymentId}::uuid
    FOR UPDATE
  `);
  const paymentRows = paymentRes.rows || paymentRes;
  if (!paymentRows || paymentRows.length === 0) {
    throw new DomainError('payment_not_found', 'Payment not found in this tenant', 404);
  }
  const payment = paymentRows[0];
  if (payment.outlet_id !== outletId) {
    throw new DomainError('outlet_mismatch', 'Payment belongs to a different outlet', 400);
  }
  if (payment.bill_id !== billId) {
    throw new DomainError('bill_payment_mismatch', 'Payment does not belong to the specified bill', 400);
  }

  // 6. Option 4A Invariant: Check if payment has been voided
  const voidCheckRes: any = await tx.execute(sql`
    SELECT "id"
    FROM "payment_void_events"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "payment_id" = ${paymentId}::uuid
  `);
  const voidCheckRows = voidCheckRes.rows || voidCheckRes;
  if (voidCheckRows && voidCheckRows.length > 0) {
    throw new DomainError('payment_is_voided', 'Cannot refund payment because it has already been voided (Option 4A)', 409);
  }

  // 7. Aggregate Ceiling Check (Total refunds cannot exceed payment amount)
  const existingRefundsSumRes: any = await tx.execute(sql`
    SELECT COALESCE(SUM("amount_paise"), 0) AS total_refunded
    FROM "refund_records"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "payment_id" = ${paymentId}::uuid
  `);
  const totalRefundedPaise = Number((existingRefundsSumRes.rows || existingRefundsSumRes)[0]?.total_refunded || 0);
  const paymentAmountPaise = Number(payment.amount_paise);

  if (totalRefundedPaise + amountPaise > paymentAmountPaise) {
    const remainingEligiblePaise = Math.max(0, paymentAmountPaise - totalRefundedPaise);
    throw new DomainError(
      'refund_exceeds_payment_balance',
      'Refund amount exceeds remaining eligible payment balance',
      409,
      {
        paymentAmountPaise,
        totalRefundedPaise,
        requestedPaise: amountPaise,
        remainingEligiblePaise,
      },
    );
  }

  // 8. Insert immutable refund_records entry
  const newRefundId = crypto.randomUUID();
  const insertRefundRes: any = await tx.execute(sql`
    INSERT INTO "refund_records" (
      "id",
      "tenant_id",
      "outlet_id",
      "bill_id",
      "payment_id",
      "external_receipt_id",
      "amount_paise",
      "reason",
      "authorized_by_staff_id",
      "idempotency_key",
      "recorded_at"
    ) VALUES (
      ${newRefundId}::uuid,
      ${principal.tenantId}::uuid,
      ${outletId}::uuid,
      ${billId}::uuid,
      ${paymentId}::uuid,
      NULL,
      ${amountPaise},
      ${reason.trim()},
      ${principal.userId}::uuid,
      ${idempotencyKey},
      now()
    )
    RETURNING "recorded_at"
  `);
  const recordedAt = (insertRefundRes.rows || insertRefundRes)[0]?.recorded_at;

  // 9. Calculate updated financial summary
  const billSummary = await calculateBillFinancialSummary(tx, principal.tenantId, outletId, billId);

  return {
    refund: {
      id: newRefundId,
      tenantId: principal.tenantId,
      outletId,
      billId,
      paymentId,
      externalReceiptId: null,
      amountPaise,
      reason: reason.trim(),
      authorizedByStaffId: principal.userId,
      idempotencyKey,
      recordedAt: new Date(recordedAt).toISOString(),
    },
    billSummary,
  };
}

/**
 * 3. RESOLVE EXTERNAL RECEIPT OPERATION (Path A: Partial Refunds Only)
 *
 * Implements customer refunds against unallocated external_money_receipts records.
 * Enforces:
 * - Policy A.1 Strict Mutual Exclusivity: Receipts resolved by replacement order cannot receive refunds
 * - Option 3B Aggregate Ceiling: Total partial refunds cannot exceed receipt.amount_paise
 * - Rank 0 exclusive row lock on external_money_receipts FOR UPDATE
 * - Emits immutable refund_records and external_receipt_resolution_events audit entries
 * - Transitions external_money_receipts to Resolved if fully refunded
 * - STRICT EXCLUSION: Path B replacement orders are completely blocked under Q-089
 */
export async function resolveExternalReceiptOperation(
  tx: any,
  principal: StaffPrincipal,
  input: ResolveExternalReceiptInput,
): Promise<ResolveExternalReceiptResult> {
  const { externalReceiptId, outletId, amountPaise, reason, idempotencyKey } = input;

  // 1. Input validation
  if (!externalReceiptId || !UUID_REGEX.test(externalReceiptId)) {
    throw new DomainError('invalid_receipt_id', 'External receipt ID must be a valid UUID', 400);
  }
  if (!outletId || !UUID_REGEX.test(outletId)) {
    throw new DomainError('invalid_outlet_id', 'Outlet ID must be a valid UUID', 400);
  }
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
    throw new DomainError('invalid_amount', 'Refund amount must be a positive integer in paise', 400);
  }
  if (!reason || typeof reason !== 'string' || reason.trim().length === 0) {
    throw new DomainError('missing_refund_reason', 'Refund reason is mandatory', 400);
  }
  if (!idempotencyKey || typeof idempotencyKey !== 'string' || idempotencyKey.trim().length === 0) {
    throw new DomainError('missing_idempotency_key', 'Idempotency key is required', 400);
  }

  // 2. Staff Outlet Assignment
  await assertStaffOutletAssignment(tx, principal, outletId);

  // 3. RBAC Authorization: check pos.refund permission
  const authDecision = await authorize(tx, {
    principal,
    permission: 'pos.refund',
    tenantId: principal.tenantId,
    outletId,
  });
  if (!authDecision.allowed) {
    throw new RbacError(
      authDecision.code || 'permission_denied',
      authDecision.reason || 'Staff member lacks pos.refund permission',
      403,
    );
  }

  // 4. Idempotency Check
  const existingEventRes: any = await tx.execute(sql`
    SELECT e."id", e."external_receipt_id", e."refund_record_id", e."resolution_kind", r."amount_paise", r."reason", r."authorized_by_staff_id", r."recorded_at"
    FROM "external_receipt_resolution_events" e
    JOIN "refund_records" r ON r."id" = e."refund_record_id" AND r."tenant_id" = e."tenant_id"
    WHERE e."tenant_id" = ${principal.tenantId}::uuid
      AND e."outlet_id" = ${outletId}::uuid
      AND e."idempotency_key" = ${idempotencyKey}
  `);
  const existingEventRows = existingEventRes.rows || existingEventRes;
  if (existingEventRows && existingEventRows.length > 0) {
    const existing = existingEventRows[0];
    if (
      existing.external_receipt_id !== externalReceiptId ||
      Number(existing.amount_paise) !== amountPaise
    ) {
      throw new DomainError('idempotency_conflict', 'Idempotency key was previously used with a different resolution payload', 409);
    }
    // Compute total refunded and receipt status
    const receiptRes: any = await tx.execute(sql`
      SELECT "amount_paise", "status"
      FROM "external_money_receipts"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "id" = ${externalReceiptId}::uuid
    `);
    const receiptData = (receiptRes.rows || receiptRes)[0];
    const totalRefundsRes: any = await tx.execute(sql`
      SELECT COALESCE(SUM("amount_paise"), 0) AS total_refunded
      FROM "refund_records"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "external_receipt_id" = ${externalReceiptId}::uuid
    `);
    const totRefunded = Number((totalRefundsRes.rows || totalRefundsRes)[0]?.total_refunded || 0);

    return {
      externalReceiptId,
      refundRecord: {
        id: existing.refund_record_id,
        tenantId: principal.tenantId,
        outletId,
        billId: null,
        paymentId: null,
        externalReceiptId,
        amountPaise: Number(existing.amount_paise),
        reason: existing.reason,
        authorizedByStaffId: existing.authorized_by_staff_id,
        idempotencyKey,
        recordedAt: new Date(existing.recorded_at).toISOString(),
      },
      resolutionEventId: existing.id,
      totalRefundedPaise: totRefunded,
      remainingBalancePaise: Math.max(0, Number(receiptData.amount_paise) - totRefunded),
      receiptStatus: receiptData.status as 'Unresolved' | 'Resolved',
    };
  }

  // 5. Canonical Rank 0 Lock Acquisition on external_money_receipts
  const receiptLockRes: any = await tx.execute(sql`
    SELECT "id", "amount_paise", "status", "resolution_kind"
    FROM "external_money_receipts"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${externalReceiptId}::uuid
    FOR UPDATE
  `);
  const receiptRows = receiptLockRes.rows || receiptLockRes;
  if (!receiptRows || receiptRows.length === 0) {
    throw new DomainError('external_receipt_not_found', 'External money receipt not found in this tenant and outlet', 404);
  }
  const receipt = receiptRows[0];
  const receiptAmountPaise = Number(receipt.amount_paise);

  // 6. Policy A.1 Strict Mutual Exclusivity: Verify receipt has not entered OrderReplacement path
  const replacementCheckRes: any = await tx.execute(sql`
    SELECT "id"
    FROM "external_receipt_resolution_events"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "external_receipt_id" = ${externalReceiptId}::uuid
      AND "resolution_kind" = 'OrderReplacement'
    LIMIT 1
  `);
  const replacementCheckRows = replacementCheckRes.rows || replacementCheckRes;
  if (replacementCheckRows && replacementCheckRows.length > 0) {
    throw new DomainError(
      'receipt_already_resolved_by_replacement_order',
      'Cannot issue refund: receipt has already been resolved by a replacement order (Policy A.1)',
      409,
    );
  }

  // 7. Aggregate Ceiling Check (Option 3B): Total refunds cannot exceed receipt amount
  const existingReceiptRefundsRes: any = await tx.execute(sql`
    SELECT COALESCE(SUM("amount_paise"), 0) AS total_refunded
    FROM "refund_records"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "external_receipt_id" = ${externalReceiptId}::uuid
  `);
  const currentTotalRefundedPaise = Number((existingReceiptRefundsRes.rows || existingReceiptRefundsRes)[0]?.total_refunded || 0);

  if (currentTotalRefundedPaise + amountPaise > receiptAmountPaise) {
    const remainingBalancePaise = Math.max(0, receiptAmountPaise - currentTotalRefundedPaise);
    throw new DomainError(
      'refund_exceeds_receipt_balance',
      'Refund amount exceeds unrefunded external receipt balance',
      409,
      {
        receiptAmountPaise,
        totalRefundedPaise: currentTotalRefundedPaise,
        requestedPaise: amountPaise,
        remainingBalancePaise,
      },
    );
  }

  // 8. Insert immutable refund_records entry
  const newRefundId = crypto.randomUUID();
  const insertRefundRes: any = await tx.execute(sql`
    INSERT INTO "refund_records" (
      "id",
      "tenant_id",
      "outlet_id",
      "bill_id",
      "payment_id",
      "external_receipt_id",
      "amount_paise",
      "reason",
      "authorized_by_staff_id",
      "idempotency_key",
      "recorded_at"
    ) VALUES (
      ${newRefundId}::uuid,
      ${principal.tenantId}::uuid,
      ${outletId}::uuid,
      NULL,
      NULL,
      ${externalReceiptId}::uuid,
      ${amountPaise},
      ${reason.trim()},
      ${principal.userId}::uuid,
      ${idempotencyKey},
      now()
    )
    RETURNING "recorded_at"
  `);
  const recordedAt = (insertRefundRes.rows || insertRefundRes)[0]?.recorded_at;

  // 9. Insert immutable external_receipt_resolution_events entry (Alternative 1A Multi-Event Ledger)
  const newEventId = crypto.randomUUID();
  await tx.execute(sql`
    INSERT INTO "external_receipt_resolution_events" (
      "id",
      "tenant_id",
      "outlet_id",
      "external_receipt_id",
      "resolution_kind",
      "refund_record_id",
      "replacement_order_id",
      "resolved_by_staff_id",
      "idempotency_key",
      "created_at"
    ) VALUES (
      ${newEventId}::uuid,
      ${principal.tenantId}::uuid,
      ${outletId}::uuid,
      ${externalReceiptId}::uuid,
      'Refunded',
      ${newRefundId}::uuid,
      NULL,
      ${principal.userId}::uuid,
      ${idempotencyKey},
      now()
    )
  `);

  // 10. Check if fully refunded and transition external_money_receipts to Resolved if applicable
  const newTotalRefundedPaise = currentTotalRefundedPaise + amountPaise;
  const isFullyRefunded = (newTotalRefundedPaise === receiptAmountPaise);

  if (isFullyRefunded) {
    await tx.execute(sql`
      UPDATE "external_money_receipts"
      SET "status" = 'Resolved',
          "resolution_kind" = 'Refunded',
          "resolved_by_staff_id" = ${principal.userId}::uuid,
          "resolved_at" = now(),
          "updated_at" = now()
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "id" = ${externalReceiptId}::uuid
    `);
  }

  return {
    externalReceiptId,
    refundRecord: {
      id: newRefundId,
      tenantId: principal.tenantId,
      outletId,
      billId: null,
      paymentId: null,
      externalReceiptId,
      amountPaise,
      reason: reason.trim(),
      authorizedByStaffId: principal.userId,
      idempotencyKey,
      recordedAt: new Date(recordedAt).toISOString(),
    },
    resolutionEventId: newEventId,
    totalRefundedPaise: newTotalRefundedPaise,
    remainingBalancePaise: receiptAmountPaise - newTotalRefundedPaise,
    receiptStatus: isFullyRefunded ? 'Resolved' : 'Unresolved',
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Phase 2E.4A-2 Policy A.1 Path B Replacement Order Operations
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Lists all unallocated external money receipts for an outlet.
 */
export async function listUnallocatedExternalReceiptsOperation(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
): Promise<any[]> {
  if (!outletId || !UUID_REGEX.test(outletId)) {
    throw new DomainError('invalid_outlet_id', 'Outlet ID must be a valid UUID', 400);
  }

  await assertStaffOutletAssignment(tx, principal, outletId);

  const res: any = await tx.execute(sql`
    SELECT 
      emr."id",
      emr."tenant_id",
      emr."outlet_id",
      emr."payment_method",
      emr."amount_paise",
      emr."reference_id",
      emr."reported_by_staff_id",
      emr."status",
      emr."notes",
      emr."created_at",
      COALESCE(SUM(r."amount_paise"), 0) AS total_refunded_paise
    FROM "external_money_receipts" emr
    LEFT JOIN "refund_records" r
      ON r."tenant_id" = emr."tenant_id"
     AND r."outlet_id" = emr."outlet_id"
     AND r."external_receipt_id" = emr."id"
    WHERE emr."tenant_id" = ${principal.tenantId}::uuid
      AND emr."outlet_id" = ${outletId}::uuid
      AND emr."status" = 'Unresolved'
    GROUP BY emr."id", emr."tenant_id", emr."outlet_id", emr."payment_method",
             emr."amount_paise", emr."reference_id", emr."reported_by_staff_id",
             emr."status", emr."notes", emr."created_at"
    ORDER BY emr."created_at" DESC
  `);
  const rows = res.rows || res;

  return rows.map((r: any) => {
    const totalRefundedPaise = Number(r.total_refunded_paise || 0);
    const amountPaise = Number(r.amount_paise || 0);
    return {
      id: r.id,
      tenantId: r.tenant_id,
      outletId: r.outlet_id,
      paymentMethod: r.payment_method,
      amountPaise,
      totalRefundedPaise,
      remainingBalancePaise: amountPaise - totalRefundedPaise,
      referenceId: r.reference_id,
      reportedByStaffId: r.reported_by_staff_id,
      status: r.status,
      notes: r.notes,
      createdAt: new Date(r.created_at).toISOString(),
    };
  }).filter((r: any) => r.remainingBalancePaise > 0);
}

/**
 * Resolves an unallocated external money receipt to fund a replacement order (Policy A.1 Path B).
 * Enforces:
 * - Decision A: Uses dedicated 'ExternalReceipt' payment method.
 * - Decision B (Option B.1): Exact match (T = receipt) and overshoot (T > receipt) permitted;
 *   undershoot (T < receipt) rejected with HTTP 409 'replacement_order_value_insufficient'.
 * - Decision C1: 1:1 receipt cardinality strictly enforced.
 * - Global lock ordering: Rank 1 Context -> Rank 2 Session -> Rank 3 Bill -> Rank 4 Order -> Rank 5 External Receipt.
 */
export async function resolveExternalReceiptToOrderOperation(
  tx: any,
  principal: StaffPrincipal,
  input: ResolveExternalReceiptToOrderInput,
): Promise<ResolveExternalReceiptToOrderResult> {
  const { externalReceiptId, orderId, outletId, idempotencyKey } = input;

  if (!externalReceiptId || !UUID_REGEX.test(externalReceiptId)) {
    throw new DomainError('invalid_receipt_id', 'External receipt ID must be a valid UUID', 400);
  }
  if (!orderId || !UUID_REGEX.test(orderId)) {
    throw new DomainError('invalid_order_id', 'Order ID must be a valid UUID', 400);
  }
  if (!outletId || !UUID_REGEX.test(outletId)) {
    throw new DomainError('invalid_outlet_id', 'Outlet ID must be a valid UUID', 400);
  }
  if (!idempotencyKey || typeof idempotencyKey !== 'string' || idempotencyKey.trim().length === 0) {
    throw new DomainError('missing_idempotency_key', 'Idempotency key is required', 400);
  }

  await assertStaffOutletAssignment(tx, principal, outletId);

  const authDecision = await authorize(tx, {
    principal,
    permission: 'pos.collect_payment',
    tenantId: principal.tenantId,
    outletId,
  });
  if (!authDecision.allowed) {
    throw new RbacError(
      authDecision.code || 'permission_denied',
      authDecision.reason || 'Staff lacks pos.collect_payment permission',
      403,
    );
  }

  // 1. Idempotency Check
  const existingEventRes: any = await tx.execute(sql`
    SELECT "id", "external_receipt_id", "replacement_order_id", "created_at"
    FROM "external_receipt_resolution_events"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "idempotency_key" = ${idempotencyKey}
  `);
  const existingEventRows = existingEventRes.rows || existingEventRes;
  if (existingEventRows && existingEventRows.length > 0) {
    const ev = existingEventRows[0];
    if (ev.external_receipt_id !== externalReceiptId || ev.replacement_order_id !== orderId) {
      throw new DomainError('idempotency_conflict', 'Idempotency key already used for different resolution payload', 409);
    }

    // Fetch existing payment
    const paymentRes: any = await tx.execute(sql`
      SELECT p."id", p."bill_id", p."amount_paise"
      FROM "payments" p
      WHERE p."tenant_id" = ${principal.tenantId}::uuid
        AND p."outlet_id" = ${outletId}::uuid
        AND p."reference_id" = ${`EXT-REC:${externalReceiptId}`}
      LIMIT 1
    `);
    const pRows = paymentRes.rows || paymentRes;
    const payment = pRows[0];

    const billSummary = await calculateBillFinancialSummary(tx, principal.tenantId, outletId, payment.bill_id);
    const billRes: any = await tx.execute(sql`
      SELECT "total_payable_paise" FROM "bills" WHERE "id" = ${payment.bill_id}::uuid
    `);
    const totalPayablePaise = Number((billRes.rows || billRes)[0]?.total_payable_paise || 0);
    const allocatedAmountPaise = Number(payment.amount_paise);

    return {
      externalReceiptId,
      orderId,
      billId: payment.bill_id,
      paymentId: payment.id,
      allocatedAmountPaise,
      orderTotalPayablePaise: totalPayablePaise,
      shortfallPaise: Math.max(0, totalPayablePaise - allocatedAmountPaise),
      receiptStatus: 'Resolved',
      resolutionEventId: ev.id,
      billSummary,
    };
  }

  // 2. Fetch Order metadata to inspect associations and total payable
  const orderLookupRes: any = await tx.execute(sql`
    SELECT "id", "tenant_id", "outlet_id", "context_id", "session_id", "bill_id",
           "status", "subtotal_paise", "tax_paise", "total_paise"
    FROM "orders"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${orderId}::uuid
  `);
  const orderLookupRows = orderLookupRes.rows || orderLookupRes;
  if (!orderLookupRows || orderLookupRows.length === 0) {
    throw new DomainError('order_not_found', 'Target replacement order not found', 404);
  }
  const targetOrder = orderLookupRows[0];

  if (targetOrder.status === 'Cancelled' || targetOrder.status === 'Completed') {
    throw new DomainError('order_not_in_payable_state', `Order is in non-payable terminal state: ${targetOrder.status}`, 409);
  }

  // 3. Canonical Global Top-Down Lock Acquisition:
  // Rank 0: External Money Receipt FOR UPDATE (Must be acquired BEFORE lower-ranked entities)
  const receiptLockRes: any = await tx.execute(sql`
    SELECT * FROM "external_money_receipts"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${externalReceiptId}::uuid
    FOR UPDATE
  `);
  const receiptRows = receiptLockRes.rows || receiptLockRes;
  if (!receiptRows || receiptRows.length === 0) {
    throw new DomainError('external_receipt_not_found', 'External money receipt not found', 404);
  }
  const lockedReceipt = receiptRows[0];

  if (lockedReceipt.status === 'Resolved') {
    throw new DomainError('external_receipt_already_resolved', 'External money receipt has already been resolved', 409);
  }

  // Decision C1: Check if this order has already used an external receipt
  const existingOrderResRes: any = await tx.execute(sql`
    SELECT 1 FROM "external_receipt_resolution_events"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "replacement_order_id" = ${orderId}::uuid
    LIMIT 1
  `);
  if ((existingOrderResRes.rows || existingOrderResRes).length > 0) {
    throw new DomainError('replacement_order_single_receipt_limit', 'A replacement order can only be funded by one external receipt', 409);
  }

  // Calculate available amount on external receipt
  const refundedRes: any = await tx.execute(sql`
    SELECT COALESCE(SUM("amount_paise"), 0) AS total_refunded
    FROM "refund_records"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "external_receipt_id" = ${externalReceiptId}::uuid
  `);
  const totalRefundedOnReceipt = Number((refundedRes.rows || refundedRes)[0]?.total_refunded || 0);
  const availableReceiptPaise = Number(lockedReceipt.amount_paise) - totalRefundedOnReceipt;

  if (availableReceiptPaise <= 0) {
    throw new DomainError('external_receipt_depleted', 'External money receipt has zero available balance', 409);
  }

  // Decision B (Option B.1): Value mismatch policy (Reject undershoot BEFORE creating bills or modifying state)
  const orderTotalPayablePaise = Number(targetOrder.total_paise);
  if (orderTotalPayablePaise < availableReceiptPaise) {
    throw new DomainError(
      'replacement_order_value_insufficient',
      `Order total payable (${orderTotalPayablePaise} paise) is less than external receipt available balance (${availableReceiptPaise} paise). Undershoot is rejected under approved Policy A.1 Path B.`,
      409,
    );
  }

  // Rank 1: service_contexts FOR KEY SHARE
  if (targetOrder.context_id) {
    const contextRes: any = await tx.execute(sql`
      SELECT "id" FROM "service_contexts"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "id" = ${targetOrder.context_id}::uuid
      FOR KEY SHARE
    `);
    const contextRows = contextRes.rows || contextRes;
    if (!contextRows || contextRows.length === 0) {
      throw new DomainError('context_not_found', 'Service context not found', 404);
    }
  }

  // Rank 2: table_sessions FOR UPDATE
  if (targetOrder.session_id) {
    const sessRes: any = await tx.execute(sql`
      SELECT "id", "status" FROM "table_sessions"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "id" = ${targetOrder.session_id}::uuid
      FOR UPDATE
    `);
    const sessRows = sessRes.rows || sessRes;
    if (!sessRows || sessRows.length === 0) {
      throw new DomainError('table_session_not_found', 'Table session not found', 404);
    }
  }

  // Rank 3: Target Bill (Find or create, then acquire FOR UPDATE)
  let billId = targetOrder.bill_id;
  if (!billId) {
    if (targetOrder.session_id) {
      const sessBillRes: any = await tx.execute(sql`
        SELECT "id" FROM "bills"
        WHERE "tenant_id" = ${principal.tenantId}::uuid
          AND "outlet_id" = ${outletId}::uuid
          AND "session_id" = ${targetOrder.session_id}::uuid
          AND "status" = 'Open'
        LIMIT 1
      `);
      const sessBillRows = sessBillRes.rows || sessBillRes;
      if (sessBillRows && sessBillRows.length > 0) {
        billId = sessBillRows[0].id;
      }
    }

    if (!billId) {
      billId = crypto.randomUUID();
      await tx.execute(sql`
        INSERT INTO "bills" (
          "id", "tenant_id", "outlet_id", "session_id", "subtotal_paise", "tax_paise", "total_payable_paise", "status"
        ) VALUES (
          ${billId}::uuid, ${principal.tenantId}::uuid, ${outletId}::uuid,
          ${targetOrder.session_id ? sql`${targetOrder.session_id}::uuid` : null},
          ${Number(targetOrder.subtotal_paise)}, ${Number(targetOrder.tax_paise)},
          ${Number(targetOrder.total_paise)}, 'Open'
        )
      `);
    }
  }

  const billLockRes: any = await tx.execute(sql`
    SELECT "id", "status", "total_payable_paise"
    FROM "bills"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${billId}::uuid
    FOR UPDATE
  `);
  const lockedBill = (billLockRes.rows || billLockRes)[0];
  if (!lockedBill) {
    throw new DomainError('bill_not_found', 'Associated bill not found', 404);
  }
  if (lockedBill.status === 'Closed') {
    throw new DomainError('bill_already_closed', 'Cannot allocate receipt to a closed bill', 409);
  }

  const existingBillPaymentRes: any = await tx.execute(sql`
    SELECT 1 FROM "payments"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "bill_id" = ${billId}::uuid
      AND "payment_method" = 'ExternalReceipt'
    LIMIT 1
  `);
  if ((existingBillPaymentRes.rows || existingBillPaymentRes).length > 0) {
    throw new DomainError('replacement_order_single_receipt_limit', 'This bill has already received an ExternalReceipt allocation', 409);
  }

  // Rank 4: Target Order FOR UPDATE (Acquired AFTER Rank 3 Bill)
  const orderLockRes: any = await tx.execute(sql`
    SELECT * FROM "orders"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${orderId}::uuid
    FOR UPDATE
  `);
  const lockedOrder = (orderLockRes.rows || orderLockRes)[0];
  if (!lockedOrder) {
    throw new DomainError('order_not_found', 'Target replacement order not found', 404);
  }

  // Revalidate mutable order associations after acquiring order lock (Requirement 6)
  if (lockedOrder.status === 'Cancelled' || lockedOrder.status === 'Completed') {
    throw new DomainError('order_not_in_payable_state', `Order is in non-payable terminal state: ${lockedOrder.status}`, 409);
  }
  if (Number(lockedOrder.total_paise) < availableReceiptPaise) {
    throw new DomainError(
      'replacement_order_value_insufficient',
      `Order total payable (${lockedOrder.total_paise} paise) is less than external receipt available balance (${availableReceiptPaise} paise). Undershoot is rejected under approved Policy A.1 Path B.`,
      409,
    );
  }
  if (lockedOrder.bill_id && lockedOrder.bill_id !== billId) {
    throw new DomainError('order_bill_mismatch', 'Order was bound to a different bill concurrently', 409);
  }

  const allocatedAmountPaise = availableReceiptPaise;
  const shortfallPaise = orderTotalPayablePaise - allocatedAmountPaise;

  // 5. Insert payment tender with 'ExternalReceipt' method
  const paymentId = crypto.randomUUID();
  await tx.execute(sql`
    INSERT INTO "payments" (
      "id", "tenant_id", "outlet_id", "bill_id", "payment_method", "amount_paise",
      "reference_id", "recorded_by_staff_id", "idempotency_key", "recorded_at", "created_at"
    ) VALUES (
      ${paymentId}::uuid, ${principal.tenantId}::uuid, ${outletId}::uuid, ${billId}::uuid,
      'ExternalReceipt', ${allocatedAmountPaise},
      ${`EXT-REC:${externalReceiptId}`},
      ${principal.userId}::uuid, ${`EXT-REC-PAY:${idempotencyKey}`}, now(), now()
    )
  `);

  // 6. Insert resolution event
  const resolutionEventId = crypto.randomUUID();
  await tx.execute(sql`
    INSERT INTO "external_receipt_resolution_events" (
      "id", "tenant_id", "outlet_id", "external_receipt_id", "resolution_kind",
      "refund_record_id", "replacement_order_id", "resolved_by_staff_id",
      "idempotency_key", "created_at"
    ) VALUES (
      ${resolutionEventId}::uuid, ${principal.tenantId}::uuid, ${outletId}::uuid,
      ${externalReceiptId}::uuid, 'OrderReplacement',
      NULL, ${orderId}::uuid, ${principal.userId}::uuid,
      ${idempotencyKey}, now()
    )
  `);

  // 7. Transition external_money_receipts to Resolved
  await tx.execute(sql`
    UPDATE "external_money_receipts"
    SET "status" = 'Resolved',
        "resolution_kind" = 'OrderReplacement',
        "resolved_by_staff_id" = ${principal.userId}::uuid,
        "resolved_at" = now(),
        "updated_at" = now()
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${externalReceiptId}::uuid
  `);

  // 8. Financial Summary & Potential Release
  const billSummary = await calculateBillFinancialSummary(tx, principal.tenantId, outletId, billId);

  if (billSummary.derivedStatus === 'Paid') {
    if (lockedOrder.status === 'AwaitingPayment' || lockedOrder.status === 'AwaitingStaffAcceptance') {
      const outletRes: any = await tx.execute(sql`
        SELECT "timezone" FROM "outlets" WHERE "id" = ${outletId}::uuid AND "tenant_id" = ${principal.tenantId}::uuid
      `);
      const outletTimezone = (outletRes.rows || outletRes)[0]?.timezone || 'Asia/Kolkata';
      const now = new Date();
      const localCalendarDate = new Intl.DateTimeFormat('en-CA', {
        timeZone: outletTimezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(now);

      const counterRes: any = await tx.execute(sql`
        INSERT INTO "outlet_order_counters" ("tenant_id", "outlet_id", "business_date", "last_order_number")
        VALUES (${principal.tenantId}::uuid, ${outletId}::uuid, ${localCalendarDate}::date, 1)
        ON CONFLICT ("tenant_id", "outlet_id", "business_date")
        DO UPDATE SET "last_order_number" = "outlet_order_counters"."last_order_number" + 1
        RETURNING "last_order_number"
      `);
      const dailyNum = (counterRes.rows || counterRes)[0].last_order_number;

      await tx.execute(sql`
        UPDATE "orders"
        SET "status" = 'Released',
            "daily_order_number" = ${dailyNum},
            "business_date" = ${localCalendarDate}::date,
            "bill_id" = ${billId}::uuid,
            "accepted_by_staff_id" = ${principal.userId}::uuid,
            "accepted_at" = COALESCE("accepted_at", now()),
            "released_at" = now(),
            "needs_manager_resolution" = FALSE
        WHERE "id" = ${orderId}::uuid
      `);

      // Phase 2F: Generate kitchen station tickets atomically under Rank 4 order lock
      await generateKitchenTicketsForOrderAtomic(tx, {
        tenantId: principal.tenantId,
        outletId: targetOrder.outlet_id,
        orderId,
        businessDate: localCalendarDate,
        dailyOrderNumber: dailyNum,
        actorStaffId: principal.userId,
      });
    }
  }

  return {
    externalReceiptId,
    orderId,
    billId,
    paymentId,
    allocatedAmountPaise,
    orderTotalPayablePaise,
    shortfallPaise,
    receiptStatus: 'Resolved',
    resolutionEventId,
    billSummary,
  };
}

/**
 * Decision C2: Pre-fulfillment cancellation of replacement order.
 * Refunds allocated amount through original payment channel.
 * Cash is disbursed physically and confirmed; Card/UPI requires provider execution or marks pending.
 */
export async function cancelReplacementOrderBeforeFulfillmentOperation(
  tx: any,
  principal: StaffPrincipal,
  input: CancelReplacementOrderInput,
): Promise<CancelReplacementOrderResult> {
  const { orderId, outletId, reason, idempotencyKey } = input;

  if (!orderId || !UUID_REGEX.test(orderId)) {
    throw new DomainError('invalid_order_id', 'Order ID must be a valid UUID', 400);
  }
  if (!outletId || !UUID_REGEX.test(outletId)) {
    throw new DomainError('invalid_outlet_id', 'Outlet ID must be a valid UUID', 400);
  }
  if (!reason || typeof reason !== 'string' || reason.trim().length === 0) {
    throw new DomainError('missing_cancel_reason', 'Cancellation reason is mandatory', 400);
  }
  if (!idempotencyKey || typeof idempotencyKey !== 'string' || idempotencyKey.trim().length === 0) {
    throw new DomainError('missing_idempotency_key', 'Idempotency key is required', 400);
  }

  await assertStaffOutletAssignment(tx, principal, outletId);

  // Authorize orders.cancel
  const authDecision = await authorize(tx, {
    principal,
    permission: 'orders.cancel',
    tenantId: principal.tenantId,
    outletId,
  });
  if (!authDecision.allowed) {
    throw new RbacError(
      authDecision.code || 'permission_denied',
      authDecision.reason || 'Staff member lacks orders.cancel permission',
      403,
    );
  }

  // Idempotency check on refund_records
  const existingRefundRes: any = await tx.execute(sql`
    SELECT "id", "amount_paise", "bill_id"
    FROM "refund_records"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "idempotency_key" = ${idempotencyKey}
  `);
  const existingRefundRows = existingRefundRes.rows || existingRefundRes;
  if (existingRefundRows && existingRefundRows.length > 0) {
    const r = existingRefundRows[0];
    return {
      orderId,
      billId: r.bill_id,
      refundStatus: 'Confirmed',
      refundId: r.id,
      refundChannel: 'Cash',
      refundAmountPaise: Number(r.amount_paise),
      needsManagerResolution: false,
      orderStatus: 'Cancelled',
    };
  }

  // Fetch Order metadata to inspect associations before lock acquisition
  const orderLookupRes: any = await tx.execute(sql`
    SELECT "id", "context_id", "session_id", "bill_id", "status"
    FROM "orders"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${orderId}::uuid
  `);
  const orderLookupRows = orderLookupRes.rows || orderLookupRes;
  if (!orderLookupRows || orderLookupRows.length === 0) {
    throw new DomainError('order_not_found', 'Target order not found', 404);
  }
  const targetOrder = orderLookupRows[0];

  if (targetOrder.status === 'Cancelled' || targetOrder.status === 'Completed') {
    throw new DomainError('order_already_terminal', `Order is already in terminal state: ${targetOrder.status}`, 409);
  }

  if (!targetOrder.bill_id) {
    throw new DomainError('order_has_no_bill', 'Cannot cancel replacement order without an attached bill', 400);
  }

  // Locate the ExternalReceipt payment on this bill without lock to identify receipt ID
  const initialPaymentRes: any = await tx.execute(sql`
    SELECT p."id", p."amount_paise", p."reference_id", p."bill_id"
    FROM "payments" p
    WHERE p."tenant_id" = ${principal.tenantId}::uuid
      AND p."outlet_id" = ${outletId}::uuid
      AND p."bill_id" = ${targetOrder.bill_id}::uuid
      AND p."payment_method" = 'ExternalReceipt'
    LIMIT 1
  `);
  const initialPaymentRows = initialPaymentRes.rows || initialPaymentRes;
  if (!initialPaymentRows || initialPaymentRows.length === 0) {
    throw new DomainError('no_external_receipt_payment', 'Order bill contains no ExternalReceipt payment tender', 404);
  }
  const initialPayment = initialPaymentRows[0];
  const originalReceiptId = (initialPayment.reference_id || '').replace(/^EXT-REC:/, '');

  // ── Canonical Global Lock Hierarchy Acquisition ──
  // Rank 0: external_money_receipts FOR UPDATE
  const receiptLockRes: any = await tx.execute(sql`
    SELECT "id", "payment_method", "amount_paise", "status"
    FROM "external_money_receipts"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${originalReceiptId}::uuid
    FOR UPDATE
  `);
  const receiptRows = receiptLockRes.rows || receiptLockRes;
  if (!receiptRows || receiptRows.length === 0) {
    throw new DomainError('original_receipt_not_found', 'Original external receipt not found', 404);
  }
  const originalReceipt = receiptRows[0];

  // Rank 1: service_contexts FOR KEY SHARE (if context present)
  if (targetOrder.context_id) {
    await tx.execute(sql`
      SELECT "id" FROM "service_contexts"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "id" = ${targetOrder.context_id}::uuid
      FOR KEY SHARE
    `);
  }

  // Rank 2: table_sessions FOR UPDATE (if session present)
  if (targetOrder.session_id) {
    await tx.execute(sql`
      SELECT "id", "status" FROM "table_sessions"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND "id" = ${targetOrder.session_id}::uuid
      FOR UPDATE
    `);
  }

  // Rank 3: Target Bill FOR UPDATE (Acquired before payments and orders to satisfy FK order)
  const billLockRes: any = await tx.execute(sql`
    SELECT "id", "status", "closure_kind"
    FROM "bills"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${targetOrder.bill_id}::uuid
    FOR UPDATE
  `);
  const lockedBill = (billLockRes.rows || billLockRes)[0];
  if (!lockedBill) {
    throw new DomainError('bill_not_found', 'Target bill not found', 404);
  }

  // Rank 3.5: Payment Record FOR UPDATE
  const paymentLockRes: any = await tx.execute(sql`
    SELECT "id", "payment_method", "amount_paise", "reference_id"
    FROM "payments"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${initialPayment.id}::uuid
      AND "bill_id" = ${targetOrder.bill_id}::uuid
    FOR UPDATE
  `);
  const payment = (paymentLockRes.rows || paymentLockRes)[0];
  if (!payment) {
    throw new DomainError('no_external_receipt_payment', 'ExternalReceipt payment record not found', 404);
  }
  if (payment.payment_method !== 'ExternalReceipt' || payment.reference_id !== initialPayment.reference_id) {
    throw new DomainError('payment_state_modified', 'Payment state modified concurrently', 409);
  }

  // Rank 4: Target Order FOR UPDATE
  const orderLockRes: any = await tx.execute(sql`
    SELECT * FROM "orders"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${orderId}::uuid
    FOR UPDATE
  `);
  const order = (orderLockRes.rows || orderLockRes)[0];
  if (!order) {
    throw new DomainError('order_not_found', 'Target order not found', 404);
  }

  // Revalidate mutable state after order lock
  if (order.status === 'Cancelled' || order.status === 'Completed') {
    throw new DomainError('order_already_terminal', `Order is already in terminal state: ${order.status}`, 409);
  }
  if (order.bill_id !== targetOrder.bill_id) {
    throw new DomainError('order_bill_mismatch', 'Order bill association changed concurrently', 409);
  }

  // Inspect capture allocations to preserve capture-level tender lineage
  let captures: any[] = [];
  try {
    const capsRes: any = await tx.execute(sql`
      SELECT c."id" AS capture_id, c."payment_method", c."amount_paise",
             c."provider_capture_id", c."provider_reference", a."allocated_amount_paise"
      FROM "order_capture_external_receipt_allocations" a
      JOIN "order_payment_captures" c
        ON c."tenant_id" = a."tenant_id"
       AND c."outlet_id" = a."outlet_id"
       AND c."id" = a."order_payment_capture_id"
      WHERE a."tenant_id" = ${principal.tenantId}::uuid
        AND a."outlet_id" = ${outletId}::uuid
        AND a."external_receipt_id" = ${originalReceiptId}::uuid
      ORDER BY c."created_at" ASC
    `);
    captures = capsRes.rows || capsRes;
  } catch (_e) {
    captures = [];
  }

  const originalChannel = (captures.length > 0 ? captures[0].payment_method : originalReceipt.payment_method) as 'Cash' | 'Card' | 'UPI';
  const refundAmountPaise = Number(payment.amount_paise);

  if (originalChannel === 'Cash') {
    // Physical cash disbursement
    const refundId = crypto.randomUUID();
    await tx.execute(sql`
      INSERT INTO "refund_records" (
        "id", "tenant_id", "outlet_id", "bill_id", "payment_id", "external_receipt_id",
        "amount_paise", "reason", "authorized_by_staff_id", "idempotency_key", "recorded_at", "created_at"
      ) VALUES (
        ${refundId}::uuid, ${principal.tenantId}::uuid, ${outletId}::uuid, ${order.bill_id}::uuid,
        ${payment.id}::uuid, NULL,
        ${refundAmountPaise}, ${reason.trim()}, ${principal.userId}::uuid,
        ${idempotencyKey}, now(), now()
      )
    `);

    // Cancel order
    await tx.execute(sql`
      UPDATE "orders"
      SET "status" = 'Cancelled',
          "terminal_at" = now(),
          "needs_manager_resolution" = FALSE
      WHERE "id" = ${orderId}::uuid
    `);

    return {
      orderId,
      billId: order.bill_id,
      refundStatus: 'Confirmed',
      refundId,
      refundChannel: 'Cash',
      refundAmountPaise,
      needsManagerResolution: false,
      orderStatus: 'Cancelled',
    };
  } else {
    // Card or UPI tender: Cannot simulate live gateway execution
    // Set needs_manager_resolution = TRUE; order remains uncancelled until confirmed
    await tx.execute(sql`
      UPDATE "orders"
      SET "needs_manager_resolution" = TRUE
      WHERE "id" = ${orderId}::uuid
    `);

    const pendingRefundId = crypto.randomUUID();
    return {
      orderId,
      billId: order.bill_id,
      refundStatus: 'Pending',
      refundId: pendingRefundId,
      refundChannel: originalChannel,
      refundAmountPaise,
      needsManagerResolution: true,
      orderStatus: order.status as 'AwaitingPayment' | 'Cancelled',
    };
  }
}

/**
 * Decision C3: Route 1 Post-Settlement Allocation Reversal.
 * Restores unallocated money balance by creating a new Unresolved child external receipt
 * and inserting an immutable reversal record in external_receipt_reversals.
 * Strictly requires Manager authority.
 */
export async function reverseSettledReplacementOrderRoute1Operation(
  tx: any,
  principal: StaffPrincipal,
  input: ReverseSettledReplacementOrderRoute1Input,
): Promise<ReverseSettledReplacementOrderRoute1Result> {
  const { billId, paymentId, outletId, amountPaise, reason, customerPreference, idempotencyKey } = input;

  if (!billId || !UUID_REGEX.test(billId)) {
    throw new DomainError('invalid_bill_id', 'Bill ID must be a valid UUID', 400);
  }
  if (!paymentId || !UUID_REGEX.test(paymentId)) {
    throw new DomainError('invalid_payment_id', 'Payment ID must be a valid UUID', 400);
  }
  if (!outletId || !UUID_REGEX.test(outletId)) {
    throw new DomainError('invalid_outlet_id', 'Outlet ID must be a valid UUID', 400);
  }
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
    throw new DomainError('invalid_amount', 'Amount must be a positive integer in paise', 400);
  }
  if (!reason || typeof reason !== 'string' || reason.trim().length === 0) {
    throw new DomainError('missing_reason', 'Reversal reason is required', 400);
  }
  if (!customerPreference || typeof customerPreference !== 'string' || customerPreference.trim().length === 0) {
    throw new DomainError('missing_customer_preference', 'Customer preference is required for Route 1', 400);
  }
  if (!idempotencyKey || typeof idempotencyKey !== 'string' || idempotencyKey.trim().length === 0) {
    throw new DomainError('missing_idempotency_key', 'Idempotency key is required', 400);
  }

  await assertStaffOutletAssignment(tx, principal, outletId);
  await assertManagerAuthority(tx, principal, outletId);

  // Idempotency check
  const existingRevRes: any = await tx.execute(sql`
    SELECT "id", "original_receipt_id", "reinstated_receipt_id", "payment_id", "bill_id", "amount_paise"
    FROM "external_receipt_reversals"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "idempotency_key" = ${idempotencyKey}
  `);
  const existingRevRows = existingRevRes.rows || existingRevRes;
  if (existingRevRows && existingRevRows.length > 0) {
    const rev = existingRevRows[0];
    if (rev.payment_id !== paymentId || rev.bill_id !== billId || Number(rev.amount_paise) !== amountPaise) {
      throw new DomainError('idempotency_conflict', 'Idempotency key already used for a different reversal payload', 409);
    }
    const billSummary = await calculateBillFinancialSummary(tx, principal.tenantId, outletId, billId);
    return {
      reversalId: rev.id,
      originalReceiptId: rev.original_receipt_id,
      reinstatedReceiptId: rev.reinstated_receipt_id,
      amountPaise,
      billId,
      paymentId,
      remainingEligiblePaise: 0,
      billSummary,
    };
  }

  // Pre-lookup payment metadata without lock to identify the external receipt ID
  const initialPaymentRes: any = await tx.execute(sql`
    SELECT "id", "payment_method", "amount_paise", "reference_id"
    FROM "payments"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${paymentId}::uuid
      AND "bill_id" = ${billId}::uuid
  `);
  const initialPaymentRows = initialPaymentRes.rows || initialPaymentRes;
  if (!initialPaymentRows || initialPaymentRows.length === 0) {
    throw new DomainError('payment_not_found', 'Payment record not found on this bill', 404);
  }
  const initialPayment = initialPaymentRows[0];
  if (initialPayment.payment_method !== 'ExternalReceipt') {
    throw new DomainError('invalid_payment_method', 'Only ExternalReceipt payments can be reversed via Route 1', 409);
  }

  const originalReceiptId = (initialPayment.reference_id || '').replace(/^EXT-REC:/, '');
  if (!originalReceiptId || !UUID_REGEX.test(originalReceiptId)) {
    throw new DomainError('invalid_receipt_reference', 'Payment reference does not contain a valid receipt ID', 400);
  }

  // ── Canonical Global Lock Hierarchy Acquisition ──
  // Rank 0: external_money_receipts FOR UPDATE (Must be acquired BEFORE bills & payments)
  const origReceiptRes: any = await tx.execute(sql`
    SELECT "id", "payment_method", "amount_paise", "status"
    FROM "external_money_receipts"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${originalReceiptId}::uuid
    FOR UPDATE
  `);
  const origReceiptRows = origReceiptRes.rows || origReceiptRes;
  if (!origReceiptRows || origReceiptRows.length === 0) {
    throw new DomainError('original_receipt_not_found', 'Original external receipt not found', 404);
  }
  const originalReceipt = origReceiptRows[0];

  // Rank 3: Target Bill FOR UPDATE
  const billLockRes: any = await tx.execute(sql`
    SELECT "id", "status", "closure_kind"
    FROM "bills"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${billId}::uuid
    FOR UPDATE
  `);
  const lockedBill = (billLockRes.rows || billLockRes)[0];
  if (!lockedBill) {
    throw new DomainError('bill_not_found', 'Target bill not found', 404);
  }

  // Rank 3.5: Payment Record FOR UPDATE
  const paymentLockRes: any = await tx.execute(sql`
    SELECT "id", "payment_method", "amount_paise", "reference_id"
    FROM "payments"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${paymentId}::uuid
      AND "bill_id" = ${billId}::uuid
    FOR UPDATE
  `);
  const paymentRows = paymentLockRes.rows || paymentLockRes;
  if (!paymentRows || paymentRows.length === 0) {
    throw new DomainError('payment_not_found', 'Payment record not found on this bill', 404);
  }
  const payment = paymentRows[0];
  if (payment.payment_method !== 'ExternalReceipt' || payment.reference_id !== initialPayment.reference_id) {
    throw new DomainError('payment_state_modified', 'Payment state modified concurrently', 409);
  }

  // Rank 4: Replacement Order FOR UPDATE (Find and lock replacement order)
  const eventRes: any = await tx.execute(sql`
    SELECT "replacement_order_id"
    FROM "external_receipt_resolution_events"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "external_receipt_id" = ${originalReceiptId}::uuid
      AND "resolution_kind" = 'OrderReplacement'
    LIMIT 1
  `);
  let replacementOrderId = (eventRes.rows || eventRes)[0]?.replacement_order_id;
  if (!replacementOrderId) {
    const ordRes: any = await tx.execute(sql`
      SELECT "id" FROM "orders" WHERE "bill_id" = ${billId}::uuid LIMIT 1
    `);
    replacementOrderId = (ordRes.rows || ordRes)[0]?.id;
  }
  if (!replacementOrderId) {
    throw new DomainError('replacement_order_not_found', 'Cannot identify replacement order for this bill', 404);
  }

  await tx.execute(sql`
    SELECT "id", "status"
    FROM "orders"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${replacementOrderId}::uuid
    FOR UPDATE
  `);

  // Ceiling Check
  const revSumRes: any = await tx.execute(sql`
    SELECT COALESCE(SUM("amount_paise"), 0) AS total_reversed
    FROM "external_receipt_reversals"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "payment_id" = ${paymentId}::uuid
  `);
  const totalReversed = Number((revSumRes.rows || revSumRes)[0]?.total_reversed || 0);

  const refSumRes: any = await tx.execute(sql`
    SELECT COALESCE(SUM("amount_paise"), 0) AS total_refunded
    FROM "refund_records"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "payment_id" = ${paymentId}::uuid
  `);
  const totalRefunded = Number((refSumRes.rows || refSumRes)[0]?.total_refunded || 0);

  // Also query in-flight pending refunds from order_payment_refunds
  const pendingRefSumRes: any = await tx.execute(sql`
    SELECT COALESCE(SUM("amount_paise"), 0) AS total_pending
    FROM "order_payment_refunds"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "payment_id" = ${paymentId}::uuid
      AND "status" = 'Pending'
  `);
  const totalPending = Number((pendingRefSumRes.rows || pendingRefSumRes)[0]?.total_pending || 0);

  const paymentAmount = Number(payment.amount_paise);
  const remainingEligiblePaise = paymentAmount - (totalReversed + totalRefunded + totalPending);

  if (amountPaise > remainingEligiblePaise) {
    throw new DomainError(
      'reversal_amount_exceeds_eligible',
      `Requested reversal (${amountPaise} paise) exceeds eligible balance (${remainingEligiblePaise} paise)`,
      409,
    );
  }

  // 1. Create child reinstated receipt in external_money_receipts (Unresolved)
  const reinstatedReceiptId = crypto.randomUUID();
  await tx.execute(sql`
    INSERT INTO "external_money_receipts" (
      "id", "tenant_id", "outlet_id", "payment_method", "amount_paise",
      "reference_id", "reported_by_staff_id", "status", "notes", "created_at", "updated_at"
    ) VALUES (
      ${reinstatedReceiptId}::uuid, ${principal.tenantId}::uuid, ${outletId}::uuid,
      ${originalReceipt.payment_method}, ${amountPaise},
      ${`REINSTATED:${originalReceiptId}`}, ${principal.userId}::uuid,
      'Unresolved', ${`Reinstated via Route 1 from ${originalReceiptId}: ${reason.trim()}`},
      now(), now()
    )
  `);

  // 2. Insert into external_receipt_reversals ledger
  const reversalId = crypto.randomUUID();
  await tx.execute(sql`
    INSERT INTO "external_receipt_reversals" (
      "id", "tenant_id", "outlet_id", "original_receipt_id", "replacement_order_id",
      "bill_id", "payment_id", "reinstated_receipt_id", "amount_paise", "resolution_route",
      "reversed_by_staff_id", "customer_preference", "reason", "idempotency_key", "created_at"
    ) VALUES (
      ${reversalId}::uuid, ${principal.tenantId}::uuid, ${outletId}::uuid,
      ${originalReceiptId}::uuid, ${replacementOrderId}::uuid,
      ${billId}::uuid, ${paymentId}::uuid, ${reinstatedReceiptId}::uuid,
      ${amountPaise}, 'RestoreUnallocatedBalance',
      ${principal.userId}::uuid, ${customerPreference.trim()}, ${reason.trim()},
      ${idempotencyKey}, now()
    )
  `);

  const billSummary = await calculateBillFinancialSummary(tx, principal.tenantId, outletId, billId);

  return {
    reversalId,
    originalReceiptId,
    reinstatedReceiptId,
    amountPaise,
    billId,
    paymentId,
    remainingEligiblePaise: remainingEligiblePaise - amountPaise,
    billSummary,
  };
}

/**
 * Decision C3: Route 2 Post-Settlement Direct Channel Refund.
 * Refunds the allocated payment back through the original tender channel (Cash/Card/UPI).
 * Strictly requires Manager authority.
 */
export async function refundSettledReplacementOrderRoute2Operation(
  tx: any,
  principal: StaffPrincipal,
  input: RefundSettledReplacementOrderRoute2Input,
): Promise<RefundSettledReplacementOrderRoute2Result> {
  const { billId, paymentId, outletId, amountPaise, reason, idempotencyKey, physicalDisbursementRecorded } = input;

  if (!billId || !UUID_REGEX.test(billId)) {
    throw new DomainError('invalid_bill_id', 'Bill ID must be a valid UUID', 400);
  }
  if (!paymentId || !UUID_REGEX.test(paymentId)) {
    throw new DomainError('invalid_payment_id', 'Payment ID must be a valid UUID', 400);
  }
  if (!outletId || !UUID_REGEX.test(outletId)) {
    throw new DomainError('invalid_outlet_id', 'Outlet ID must be a valid UUID', 400);
  }
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
    throw new DomainError('invalid_amount', 'Amount must be a positive integer in paise', 400);
  }
  if (!reason || typeof reason !== 'string' || reason.trim().length === 0) {
    throw new DomainError('missing_reason', 'Refund reason is required', 400);
  }
  if (!idempotencyKey || typeof idempotencyKey !== 'string' || idempotencyKey.trim().length === 0) {
    throw new DomainError('missing_idempotency_key', 'Idempotency key is required', 400);
  }

  await assertStaffOutletAssignment(tx, principal, outletId);
  await assertManagerAuthority(tx, principal, outletId);

  // Idempotency check on order_payment_refunds
  const existingRefundRes: any = await tx.execute(sql`
    SELECT "id", "amount_paise", "payment_id", "bill_id", "status", "refund_channel", "created_at"
    FROM "order_payment_refunds"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "idempotency_key" = ${idempotencyKey}
  `);
  const existingRefundRows = existingRefundRes.rows || existingRefundRes;
  if (existingRefundRows && existingRefundRows.length > 0) {
    const r = existingRefundRows[0];
    if (r.payment_id !== paymentId || r.bill_id !== billId || Number(r.amount_paise) !== amountPaise) {
      throw new DomainError('idempotency_conflict', 'Idempotency key already used for a different refund payload', 409);
    }
    const billSummary = await calculateBillFinancialSummary(tx, principal.tenantId, outletId, billId);
    let channel: 'Cash' | 'Card' | 'UPI' = (r.refund_channel || 'Cash') as 'Cash' | 'Card' | 'UPI';
    let replayCaptures: any[] = [];
    const payLookup: any = await tx.execute(sql`
      SELECT "reference_id" FROM "payments" WHERE "id" = ${r.payment_id}::uuid
    `);
    const origRecId = (payLookup.rows || payLookup)[0]?.reference_id?.replace(/^EXT-REC:/, '');
    if (origRecId) {
      try {
        const capsRes: any = await tx.execute(sql`
          SELECT c."id" AS capture_id, c."payment_method", c."amount_paise",
                 c."provider_capture_id", c."provider_reference", a."allocated_amount_paise"
          FROM "order_capture_external_receipt_allocations" a
          JOIN "order_payment_captures" c
            ON c."tenant_id" = a."tenant_id"
           AND c."outlet_id" = a."outlet_id"
           AND c."id" = a."order_payment_capture_id"
          WHERE a."tenant_id" = ${principal.tenantId}::uuid
            AND a."outlet_id" = ${outletId}::uuid
            AND a."external_receipt_id" = ${origRecId}::uuid
          ORDER BY c."created_at" ASC
        `);
        replayCaptures = (capsRes.rows || capsRes).map((c: any) => ({
          captureId: c.capture_id,
          paymentMethod: c.payment_method,
          providerCaptureId: c.provider_capture_id,
          providerReference: c.provider_reference,
          amountPaise: Number(c.amount_paise || c.allocated_amount_paise),
        }));
      } catch (_e) {
        replayCaptures = [];
      }
    }
    return {
      refundRecordId: r.id,
      amountPaise,
      refundChannel: channel,
      status: r.status as 'Pending' | 'Confirmed' | 'Failed',
      remainingEligiblePaise: 0,
      captures: replayCaptures,
      billSummary,
    };
  }

  // Pre-lookup payment metadata without lock to identify the external receipt ID
  const initialPaymentRes: any = await tx.execute(sql`
    SELECT "id", "payment_method", "amount_paise", "reference_id"
    FROM "payments"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${paymentId}::uuid
      AND "bill_id" = ${billId}::uuid
  `);
  const initialPaymentRows = initialPaymentRes.rows || initialPaymentRes;
  if (!initialPaymentRows || initialPaymentRows.length === 0) {
    throw new DomainError('payment_not_found', 'Payment record not found on this bill', 404);
  }
  const initialPayment = initialPaymentRows[0];
  if (initialPayment.payment_method !== 'ExternalReceipt') {
    throw new DomainError('invalid_payment_method', 'Only ExternalReceipt payments can be refunded via Route 2', 409);
  }

  const originalReceiptId = (initialPayment.reference_id || '').replace(/^EXT-REC:/, '');
  if (!originalReceiptId || !UUID_REGEX.test(originalReceiptId)) {
    throw new DomainError('invalid_receipt_reference', 'Payment reference does not contain a valid receipt ID', 400);
  }

  // ── Canonical Global Lock Hierarchy Acquisition ──
  // Rank 0: external_money_receipts FOR UPDATE (Must be acquired BEFORE bills & payments)
  const origReceiptRes: any = await tx.execute(sql`
    SELECT "id", "payment_method", "amount_paise", "status"
    FROM "external_money_receipts"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${originalReceiptId}::uuid
    FOR UPDATE
  `);
  const origReceiptRows = origReceiptRes.rows || origReceiptRes;
  if (!origReceiptRows || origReceiptRows.length === 0) {
    throw new DomainError('original_receipt_not_found', 'Original external receipt not found', 404);
  }
  const originalReceipt = origReceiptRows[0];

  // Rank 3: Target Bill FOR UPDATE
  const billLockRes: any = await tx.execute(sql`
    SELECT "id", "status", "closure_kind"
    FROM "bills"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${billId}::uuid
    FOR UPDATE
  `);
  const lockedBill = (billLockRes.rows || billLockRes)[0];
  if (!lockedBill) {
    throw new DomainError('bill_not_found', 'Target bill not found', 404);
  }

  // Rank 3.5: Payment Record FOR UPDATE
  const paymentLockRes: any = await tx.execute(sql`
    SELECT "id", "payment_method", "amount_paise", "reference_id"
    FROM "payments"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${paymentId}::uuid
      AND "bill_id" = ${billId}::uuid
    FOR UPDATE
  `);
  const paymentRows = paymentLockRes.rows || paymentLockRes;
  if (!paymentRows || paymentRows.length === 0) {
    throw new DomainError('payment_not_found', 'Payment record not found on this bill', 404);
  }
  const payment = paymentRows[0];
  if (payment.payment_method !== 'ExternalReceipt' || payment.reference_id !== initialPayment.reference_id) {
    throw new DomainError('payment_state_modified', 'Payment state modified concurrently', 409);
  }

  // Rank 4: Target replacement order FOR UPDATE (if linked to bill)
  const orderLockRes: any = await tx.execute(sql`
    SELECT "id", "status", "bill_id"
    FROM "orders"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "bill_id" = ${billId}::uuid
    LIMIT 1
    FOR UPDATE
  `);
  const targetOrder = (orderLockRes.rows || orderLockRes)[0];
  const targetOrderId = targetOrder?.id || crypto.randomUUID();

  // Inspect capture allocations to preserve capture-level tender lineage
  let captures: any[] = [];
  try {
    const capsRes: any = await tx.execute(sql`
      SELECT c."id" AS capture_id, c."payment_method", c."amount_paise",
             c."provider", c."provider_capture_id", c."provider_reference",
             a."allocated_amount_paise", c."order_id" AS capture_order_id
      FROM "order_capture_external_receipt_allocations" a
      JOIN "order_payment_captures" c
        ON c."tenant_id" = a."tenant_id"
       AND c."outlet_id" = a."outlet_id"
       AND c."id" = a."order_payment_capture_id"
      WHERE a."tenant_id" = ${principal.tenantId}::uuid
        AND a."outlet_id" = ${outletId}::uuid
        AND a."external_receipt_id" = ${originalReceiptId}::uuid
      ORDER BY c."created_at" ASC
    `);
    captures = capsRes.rows || capsRes;
  } catch (_e) {
    captures = [];
  }

  const originalChannel = (captures.length > 0 ? captures[0].payment_method : originalReceipt.payment_method) as 'Cash' | 'Card' | 'UPI';

  // Ceiling Check: sum reversals, confirmed refunds, and pending in-flight refunds
  const revSumRes: any = await tx.execute(sql`
    SELECT COALESCE(SUM("amount_paise"), 0) AS total_reversed
    FROM "external_receipt_reversals"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "payment_id" = ${paymentId}::uuid
  `);
  const totalReversed = Number((revSumRes.rows || revSumRes)[0]?.total_reversed || 0);

  const refSumRes: any = await tx.execute(sql`
    SELECT COALESCE(SUM("amount_paise"), 0) AS total_refunded
    FROM "refund_records"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "payment_id" = ${paymentId}::uuid
  `);
  const totalRefunded = Number((refSumRes.rows || refSumRes)[0]?.total_refunded || 0);

  const pendingRefSumRes: any = await tx.execute(sql`
    SELECT COALESCE(SUM("amount_paise"), 0) AS total_pending
    FROM "order_payment_refunds"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "payment_id" = ${paymentId}::uuid
      AND "status" = 'Pending'
  `);
  const totalPending = Number((pendingRefSumRes.rows || pendingRefSumRes)[0]?.total_pending || 0);

  const paymentAmount = Number(payment.amount_paise);
  const remainingEligiblePaise = paymentAmount - (totalReversed + totalRefunded + totalPending);

  if (amountPaise > remainingEligiblePaise) {
    throw new DomainError(
      'refund_amount_exceeds_eligible',
      `Requested refund (${amountPaise} paise) exceeds eligible balance (${remainingEligiblePaise} paise)`,
      409,
    );
  }

  // Capture-level allocation & headroom verification
  const captureAllocations: Array<{
    captureId: string;
    orderId: string;
    paymentMethod: 'Cash' | 'Card' | 'UPI';
    provider: string;
    providerCaptureId: string;
    providerReference: string | null;
    amountPaise: number;
  }> = [];

  if (captures.length > 0) {
    let remainingToAllocate = amountPaise;
    for (const cap of captures) {
      if (remainingToAllocate <= 0) break;

      // Query already confirmed or pending refunds on this capture
      const capRefundsRes: any = await tx.execute(sql`
        SELECT COALESCE(SUM("amount_paise"), 0) AS total_cap_refunded
        FROM "order_payment_refunds"
        WHERE "tenant_id" = ${principal.tenantId}::uuid
          AND "outlet_id" = ${outletId}::uuid
          AND "order_payment_capture_id" = ${cap.capture_id}::uuid
          AND "status" IN ('Pending', 'Confirmed')
      `);
      const totalCapRefunded = Number((capRefundsRes.rows || capRefundsRes)[0]?.total_cap_refunded || 0);
      const capOriginalAmount = Number(cap.allocated_amount_paise || cap.amount_paise);
      const capAvailable = capOriginalAmount - totalCapRefunded;

      if (capAvailable > 0) {
        const alloc = Math.min(remainingToAllocate, capAvailable);
        captureAllocations.push({
          captureId: cap.capture_id,
          orderId: cap.capture_order_id || targetOrderId,
          paymentMethod: cap.payment_method as 'Cash' | 'Card' | 'UPI',
          provider: cap.provider || 'mock',
          providerCaptureId: cap.provider_capture_id,
          providerReference: cap.provider_reference || null,
          amountPaise: alloc,
        });
        remainingToAllocate -= alloc;
      }
    }

    if (remainingToAllocate > 0) {
      throw new DomainError(
        'capture_amount_exceeded',
        `Requested refund exceeds available unrefunded capture balance by ${remainingToAllocate} paise`,
        409,
      );
    }
  }

  const refundRecordId = crypto.randomUUID();
  let resultStatus: 'Pending' | 'Confirmed' = 'Pending';

  if (originalChannel === 'Cash') {
    if (physicalDisbursementRecorded === true) {
      // Physical cash disbursement verified and recorded by staff
      resultStatus = 'Confirmed';
      await tx.execute(sql`
        INSERT INTO "order_payment_refunds" (
          "id", "tenant_id", "outlet_id", "order_id", "bill_id", "payment_id", "external_receipt_id",
          "amount_paise", "currency", "provider", "provider_refund_id", "refund_channel",
          "status", "reason", "authorized_by_staff_id", "idempotency_key", "confirmed_at", "created_at"
        ) VALUES (
          ${refundRecordId}::uuid, ${principal.tenantId}::uuid, ${outletId}::uuid, ${targetOrderId}::uuid,
          ${billId}::uuid, ${paymentId}::uuid, ${originalReceiptId}::uuid,
          ${amountPaise}, 'INR', 'cash_drawer', ${`cash_${crypto.randomUUID().slice(0, 8)}`}, 'Cash',
          'Confirmed', ${reason.trim()}, ${principal.userId}::uuid, ${idempotencyKey}, now(), now()
        )
      `);

      // Immutable confirmed ledger record
      await tx.execute(sql`
        INSERT INTO "refund_records" (
          "id", "tenant_id", "outlet_id", "bill_id", "payment_id", "external_receipt_id",
          "amount_paise", "reason", "authorized_by_staff_id", "idempotency_key", "recorded_at", "created_at"
        ) VALUES (
          ${refundRecordId}::uuid, ${principal.tenantId}::uuid, ${outletId}::uuid, ${billId}::uuid,
          ${paymentId}::uuid, NULL,
          ${amountPaise}, ${reason.trim()}, ${principal.userId}::uuid,
          ${idempotencyKey}, now(), now()
        )
      `);
    } else {
      // Cash disbursement pending physical handover
      resultStatus = 'Pending';
      await tx.execute(sql`
        INSERT INTO "order_payment_refunds" (
          "id", "tenant_id", "outlet_id", "order_id", "bill_id", "payment_id", "external_receipt_id",
          "amount_paise", "currency", "provider", "provider_refund_id", "refund_channel",
          "status", "reason", "authorized_by_staff_id", "idempotency_key", "created_at"
        ) VALUES (
          ${refundRecordId}::uuid, ${principal.tenantId}::uuid, ${outletId}::uuid, ${targetOrderId}::uuid,
          ${billId}::uuid, ${paymentId}::uuid, ${originalReceiptId}::uuid,
          ${amountPaise}, 'INR', 'cash_drawer', ${`cash_${crypto.randomUUID().slice(0, 8)}`}, 'Cash',
          'Pending', ${reason.trim()}, ${principal.userId}::uuid, ${idempotencyKey}, now()
        )
      `);
    }
  } else {
    // Card or UPI: Electronic gateway refund.
    // In accordance with PO-DIR-2E.4A-2-VERIFICATION-CORRECTION-01:
    // A committed refund request is NOT a completed refund. It remains Pending until gateway webhook confirmation.
    resultStatus = 'Pending';

    if (captureAllocations.length > 0) {
      for (let i = 0; i < captureAllocations.length; i++) {
        const cap = captureAllocations[i];
        if (!cap) continue;
        const recId = i === 0 ? refundRecordId : crypto.randomUUID();
        const providerRefundId = `rfnd_${crypto.randomUUID().slice(0, 12)}`;
        const capIdemKey = captureAllocations.length > 1 ? `${idempotencyKey}:${cap.captureId}` : idempotencyKey;

        await tx.execute(sql`
          INSERT INTO "order_payment_refunds" (
            "id", "tenant_id", "outlet_id", "order_id", "bill_id", "payment_id", "external_receipt_id",
            "order_payment_capture_id", "amount_paise", "currency", "provider", "provider_refund_id",
            "refund_channel", "status", "reason", "authorized_by_staff_id", "idempotency_key", "created_at"
          ) VALUES (
            ${recId}::uuid, ${principal.tenantId}::uuid, ${outletId}::uuid, ${cap.orderId}::uuid,
            ${billId}::uuid, ${paymentId}::uuid, ${originalReceiptId}::uuid,
            ${cap.captureId}::uuid, ${cap.amountPaise}, 'INR', ${cap.provider}, ${providerRefundId},
            ${cap.paymentMethod}, 'Pending', ${reason.trim()}, ${principal.userId}::uuid, ${capIdemKey}, now()
          )
        `);
      }
    } else {
      // Fallback for manual Card/UPI receipt without capture allocations
      const providerRefundId = `rfnd_${crypto.randomUUID().slice(0, 12)}`;
      await tx.execute(sql`
        INSERT INTO "order_payment_refunds" (
          "id", "tenant_id", "outlet_id", "order_id", "bill_id", "payment_id", "external_receipt_id",
          "amount_paise", "currency", "provider", "provider_refund_id", "refund_channel",
          "status", "reason", "authorized_by_staff_id", "idempotency_key", "created_at"
        ) VALUES (
          ${refundRecordId}::uuid, ${principal.tenantId}::uuid, ${outletId}::uuid, ${targetOrderId}::uuid,
          ${billId}::uuid, ${paymentId}::uuid, ${originalReceiptId}::uuid,
          ${amountPaise}, 'INR', 'mock_gateway', ${providerRefundId}, ${originalChannel},
          'Pending', ${reason.trim()}, ${principal.userId}::uuid, ${idempotencyKey}, now()
        )
      `);
    }
  }

  // Calculate bill financial summary (only Confirmed refunds affect R and reduce N)
  const billSummary = await calculateBillFinancialSummary(tx, principal.tenantId, outletId, billId);

  const captureList = captureAllocations.length > 0
    ? captureAllocations.map((c) => ({
      captureId: c.captureId,
      paymentMethod: c.paymentMethod,
      providerCaptureId: c.providerCaptureId,
      providerReference: c.providerReference,
      amountPaise: c.amountPaise,
    }))
    : captures.map((c) => ({
      captureId: c.capture_id,
      paymentMethod: c.payment_method,
      providerCaptureId: c.provider_capture_id,
      providerReference: c.provider_reference,
      amountPaise: Number(c.allocated_amount_paise || c.amount_paise),
    }));

  return {
    refundRecordId,
    amountPaise,
    refundChannel: originalChannel,
    status: resultStatus,
    remainingEligiblePaise: remainingEligiblePaise - amountPaise,
    captures: captureList,
    billSummary,
  };
}

/**
 * Confirms recorded physical cash disbursement for a pending Cash refund.
 * In accordance with PO-DIR-2E.4A-2-VERIFICATION-CORRECTION-01 §2:
 * "Cash refund confirmation requires recorded physical disbursement.
 * Preserve the immutable cash refund record and the identity of the staff member recording the disbursement.
 * Do not mark the refund confirmed merely because the database transaction committed."
 */
export async function confirmCashRefundDisbursementOperation(
  tx: any,
  principal: StaffPrincipal,
  input: ConfirmCashRefundDisbursementInput,
): Promise<ConfirmCashRefundDisbursementResult> {
  const { refundId, outletId } = input;
  if (!refundId || !UUID_REGEX.test(refundId)) {
    throw new DomainError('invalid_refund_id', 'Refund ID must be a valid UUID', 400);
  }
  if (!outletId || !UUID_REGEX.test(outletId)) {
    throw new DomainError('invalid_outlet_id', 'Outlet ID must be a valid UUID', 400);
  }

  await assertStaffOutletAssignment(tx, principal, outletId);
  await assertManagerAuthority(tx, principal, outletId);

  // Lock refund record FOR UPDATE
  const refundRes: any = await tx.execute(sql`
    SELECT "id", "status", "amount_paise", "bill_id", "payment_id", "refund_channel", "reason"
    FROM "order_payment_refunds"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${refundId}::uuid
    FOR UPDATE
  `);
  const refundRows = refundRes.rows || refundRes;
  if (!refundRows || refundRows.length === 0) {
    throw new DomainError('refund_not_found', 'Refund record not found', 404);
  }
  const refund = refundRows[0];

  if (refund.status === 'Confirmed') {
    // Idempotent replay
    let summary: any = undefined;
    if (refund.bill_id) {
      summary = await calculateBillFinancialSummary(tx, principal.tenantId, outletId, refund.bill_id);
    }
    return {
      refundRecordId: refund.id,
      amountPaise: Number(refund.amount_paise),
      refundChannel: 'Cash',
      status: 'Confirmed',
      billSummary: summary,
    };
  }

  if (refund.status !== 'Pending') {
    throw new DomainError('invalid_refund_state', `Cannot confirm cash disbursement for refund in ${refund.status} status`, 409);
  }

  if (refund.refund_channel !== 'Cash') {
    throw new DomainError('invalid_refund_channel', 'Only Cash refunds can have physical disbursement confirmed via this operation', 409);
  }

  // Update order_payment_refunds to Confirmed
  await tx.execute(sql`
    UPDATE "order_payment_refunds"
    SET "status" = 'Confirmed',
        "confirmed_at" = now(),
        "authorized_by_staff_id" = ${principal.userId}::uuid
    WHERE "id" = ${refund.id}::uuid
  `);

  // Insert into refund_records if bill_id and payment_id are present
  if (refund.bill_id && refund.payment_id) {
    await tx.execute(sql`
      INSERT INTO "refund_records" (
        "id", "tenant_id", "outlet_id", "bill_id", "payment_id", "external_receipt_id",
        "amount_paise", "reason", "authorized_by_staff_id", "idempotency_key", "recorded_at", "created_at"
      ) VALUES (
        ${refund.id}::uuid, ${principal.tenantId}::uuid, ${outletId}::uuid, ${refund.bill_id}::uuid,
        ${refund.payment_id}::uuid, NULL,
        ${refund.amount_paise}, ${refund.reason || 'Physical cash disbursement recorded'}, ${principal.userId}::uuid,
        ${`DISBURSE:${refund.id}`}, now(), now()
      )
    `);
  }

  let billSummary: any = undefined;
  if (refund.bill_id) {
    billSummary = await calculateBillFinancialSummary(tx, principal.tenantId, outletId, refund.bill_id);
  }

  return {
    refundRecordId: refund.id,
    amountPaise: Number(refund.amount_paise),
    refundChannel: 'Cash',
    status: 'Confirmed',
    billSummary,
  };
}

/**
 * Returns full audit lineage for an external money receipt:
 * - Receipt details
 * - Resolution events
 * - Direct refunds
 * - Reversals
 * - Associated captures
 * - Reinstated child receipts
 */
export async function getExternalReceiptHistoryOperation(
  tx: any,
  principal: StaffPrincipal,
  input: { externalReceiptId: string; outletId: string },
): Promise<ExternalReceiptHistoryResult> {
  const { externalReceiptId, outletId } = input;

  if (!externalReceiptId || !UUID_REGEX.test(externalReceiptId)) {
    throw new DomainError('invalid_receipt_id', 'External receipt ID must be a valid UUID', 400);
  }
  if (!outletId || !UUID_REGEX.test(outletId)) {
    throw new DomainError('invalid_outlet_id', 'Outlet ID must be a valid UUID', 400);
  }

  await assertStaffOutletAssignment(tx, principal, outletId);

  const receiptRes: any = await tx.execute(sql`
    SELECT * FROM "external_money_receipts"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${externalReceiptId}::uuid
  `);
  const receiptRows = receiptRes.rows || receiptRes;
  if (!receiptRows || receiptRows.length === 0) {
    throw new DomainError('external_receipt_not_found', 'External money receipt not found', 404);
  }
  const receipt = receiptRows[0];

  const eventsRes: any = await tx.execute(sql`
    SELECT * FROM "external_receipt_resolution_events"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "external_receipt_id" = ${externalReceiptId}::uuid
    ORDER BY "created_at" ASC
  `);

  const refundsRes: any = await tx.execute(sql`
    SELECT * FROM "refund_records"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "external_receipt_id" = ${externalReceiptId}::uuid
    ORDER BY "recorded_at" ASC
  `);

  const reversalsRes: any = await tx.execute(sql`
    SELECT * FROM "external_receipt_reversals"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "original_receipt_id" = ${externalReceiptId}::uuid
    ORDER BY "created_at" ASC
  `);

  let captures: any[] = [];
  try {
    const capsRes: any = await tx.execute(sql`
      SELECT c.*, a."allocated_amount_paise"
      FROM "order_capture_external_receipt_allocations" a
      JOIN "order_payment_captures" c
        ON c."tenant_id" = a."tenant_id"
       AND c."outlet_id" = a."outlet_id"
       AND c."id" = a."order_payment_capture_id"
      WHERE a."tenant_id" = ${principal.tenantId}::uuid
        AND a."outlet_id" = ${outletId}::uuid
        AND a."external_receipt_id" = ${externalReceiptId}::uuid
    `);
    captures = capsRes.rows || capsRes;
  } catch (_e) {
    captures = [];
  }

  const childReceiptsRes: any = await tx.execute(sql`
    SELECT * FROM "external_money_receipts"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "reference_id" = ${`REINSTATED:${externalReceiptId}`}
    ORDER BY "created_at" ASC
  `);

  return {
    receipt,
    resolutionEvents: eventsRes.rows || eventsRes,
    refunds: refundsRes.rows || refundsRes,
    reversals: reversalsRes.rows || reversalsRes,
    captures,
    childReceipts: childReceiptsRes.rows || childReceiptsRes,
  };
}


