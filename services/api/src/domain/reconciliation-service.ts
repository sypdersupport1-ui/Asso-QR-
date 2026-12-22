import { sql } from 'drizzle-orm';
import { DomainError } from '../plugins/error-handler.ts';
import { assertAuthorized } from './rbac-service.ts';
import { calculateBusinessDate, getOutletTimezoneAndCutoff } from './business-date-service.ts';
import type { StaffPrincipal } from '../../../../packages/db/src/infra/transaction-context.ts';
import type {
  PosDailyTenderSummaryResult,
  MethodTenderSummary,
  VoidAndWriteOffAuditReportResult,
  VoidItemAudit,
  WriteOffItemAudit,
  RefundItemAudit,
  CancellationItemAudit,
  UnallocatedReceiptAgingReportResult,
  AgingBucket,
  UnallocatedReceiptItem,
  ExecuteBusinessDayCloseInput,
  ExecuteBusinessDayCloseResult,
} from './types.ts';

/**
 * Validates staff outlet assignment for tenant-scoped operations.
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
  const rows = assignmentRes.rows || assignmentRes;
  if (!rows || rows.length === 0) {
    throw new DomainError('outlet_access_denied', 'Staff member is not assigned to this outlet', 403);
  }
}

/**
 * Validates approver authority for day-close escalation.
 */
async function assertDayCloseApproverAuthority(
  tx: any,
  tenantId: string,
  outletId: string,
  approverStaffId: string,
): Promise<void> {
  const res: any = await tx.execute(sql`
    SELECT su.id, su.role
    FROM "staff_users" su
    JOIN "staff_outlet_assignments" soa
      ON soa.staff_user_id = su.id AND soa.tenant_id = su.tenant_id
    WHERE su.tenant_id = ${tenantId}::uuid
      AND su.id = ${approverStaffId}::uuid
      AND soa.outlet_id = ${outletId}::uuid
      AND su.is_active = true
    LIMIT 1
  `);
  const rows = res.rows || res;
  if (!rows || rows.length === 0) {
    throw new DomainError('approver_not_found_or_unassigned', 'Approver staff member not found or not assigned to outlet', 403);
  }

  const role = rows[0].role;
  if (role === 'BusinessOwner' || role === 'RestaurantManager') {
    return;
  }

  const permRes: any = await tx.execute(sql`
    SELECT 1
    FROM "staff_role_assignments" sra
    JOIN "role_permissions" rp ON rp.role_template_id = sra.role_template_id
    WHERE sra.tenant_id = ${tenantId}::uuid
      AND sra.staff_user_id = ${approverStaffId}::uuid
      AND (sra.outlet_id IS NULL OR sra.outlet_id = ${outletId}::uuid)
      AND rp.permission_id = 'pos.day_close.escalation_approve'
      AND sra.status = 'active'
    LIMIT 1
  `);
  const permRows = permRes.rows || permRes;
  if (!permRows || permRows.length === 0) {
    throw new DomainError('approver_lacks_permission', 'Approver lacks pos.day_close.escalation_approve permission', 403);
  }
}

/**
 * Operation 1: Daily POS Tender Summary
 * Breakdown by Cash, Card, UPI, and ExternalReceipt.
 * Explains cash variance and shift totals.
 */
/**
 * Internal-only tender summary calculator (module-private).
 * NEVER exported or exposed to HTTP routes, query parameters, bodies, or headers.
 * Invoked exclusively by:
 *   - getDailyPosTenderSummary (after pos.reports.view authorization)
 *   - executeBusinessDayClose (after pos.day_close.execute authorization)
 */
async function computeDailyPosTenderSummaryInternal(
  tx: any,
  tenantId: string,
  outletId: string,
  businessDateInput?: string,
): Promise<PosDailyTenderSummaryResult> {
  const { timezone, cutoffTime } = await getOutletTimezoneAndCutoff(tx, tenantId, outletId);
  const businessDate = businessDateInput || calculateBusinessDate(new Date(), timezone, cutoffTime);

  // 1. Tenders breakdown by payment method for this business date
  // Using business-day local time cutoff window
  const tendersRes: any = await tx.execute(sql`
    SELECT
      p.payment_method,
      COALESCE(SUM(p.amount_paise), 0) AS intake_paise
    FROM "payments" p
    JOIN "outlets" o ON o.id = p.outlet_id
    WHERE p.tenant_id = ${tenantId}::uuid
      AND p.outlet_id = ${outletId}::uuid
      AND ((timezone(o.timezone, p.recorded_at) - (o.business_day_cutoff_time || ':00')::interval)::date) = ${businessDate}::date
    GROUP BY p.payment_method
  `);
  const tendersRows = tendersRes.rows || tendersRes;
  const intakeByMethod: Record<string, number> = {};
  for (const r of tendersRows) {
    intakeByMethod[r.payment_method] = parseInt(r.intake_paise, 10);
  }

  // 2. Voids by payment method
  const voidsRes: any = await tx.execute(sql`
    SELECT
      p.payment_method,
      COALESCE(SUM(p.amount_paise), 0) AS voids_paise
    FROM "payment_void_events" pve
    JOIN "payments" p ON p.id = pve.payment_id
    JOIN "outlets" o ON o.id = p.outlet_id
    WHERE pve.tenant_id = ${tenantId}::uuid
      AND pve.outlet_id = ${outletId}::uuid
      AND ((timezone(o.timezone, pve.voided_at) - (o.business_day_cutoff_time || ':00')::interval)::date) = ${businessDate}::date
    GROUP BY p.payment_method
  `);
  const voidsRows = voidsRes.rows || voidsRes;
  const voidsByMethod: Record<string, number> = {};
  for (const r of voidsRows) {
    voidsByMethod[r.payment_method] = parseInt(r.voids_paise, 10);
  }

  // 3. Refunds by payment method
  const refundsRes: any = await tx.execute(sql`
    SELECT
      p.payment_method,
      COALESCE(SUM(rr.amount_paise), 0) AS refunds_paise
    FROM "refund_records" rr
    JOIN "payments" p ON p.id = rr.payment_id
    JOIN "outlets" o ON o.id = rr.outlet_id
    WHERE rr.tenant_id = ${tenantId}::uuid
      AND rr.outlet_id = ${outletId}::uuid
      AND ((timezone(o.timezone, rr.recorded_at) - (o.business_day_cutoff_time || ':00')::interval)::date) = ${businessDate}::date
    GROUP BY p.payment_method
  `);
  const refundsRows = refundsRes.rows || refundsRes;
  const refundsByMethod: Record<string, number> = {};
  for (const r of refundsRows) {
    refundsByMethod[r.payment_method] = parseInt(r.refunds_paise, 10);
  }

  // 4. Reversals (ExternalReceipt Route 1 reversals)
  const reversalsRes: any = await tx.execute(sql`
    SELECT
      COALESCE(SUM(err.amount_paise), 0) AS reversals_paise
    FROM "external_receipt_reversals" err
    JOIN "outlets" o ON o.id = err.outlet_id
    WHERE err.tenant_id = ${tenantId}::uuid
      AND err.outlet_id = ${outletId}::uuid
      AND ((timezone(o.timezone, err.created_at) - (o.business_day_cutoff_time || ':00')::interval)::date) = ${businessDate}::date
  `);
  const reversalsRows = reversalsRes.rows || reversalsRes;
  const externalReceiptReversalsPaise = parseInt(reversalsRows[0]?.reversals_paise || '0', 10);

  const methods: ('Cash' | 'Card' | 'UPI' | 'ExternalReceipt')[] = ['Cash', 'Card', 'UPI', 'ExternalReceipt'];
  const tenders: MethodTenderSummary[] = methods.map((m) => {
    const intake = intakeByMethod[m] || 0;
    const voids = voidsByMethod[m] || 0;
    const refunds = refundsByMethod[m] || 0;
    const reversals = m === 'ExternalReceipt' ? externalReceiptReversalsPaise : 0;
    const net = intake - voids - refunds - reversals;
    return {
      method: m,
      intakePaise: intake,
      voidsPaise: voids,
      refundsPaise: refunds,
      reversalsPaise: reversals,
      netIntakePaise: net,
    };
  });

  const totalFreshIntakePaise = (tenders.find((t) => t.method === 'Cash')?.netIntakePaise || 0) +
    (tenders.find((t) => t.method === 'Card')?.netIntakePaise || 0) +
    (tenders.find((t) => t.method === 'UPI')?.netIntakePaise || 0);

  const totalExternalReceiptAllocatedPaise = tenders.find((t) => t.method === 'ExternalReceipt')?.netIntakePaise || 0;

  // 5. Drawer shifts summary for this business date
  const shiftsRes: any = await tx.execute(sql`
    SELECT *
    FROM "cash_drawer_shifts"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "business_date" = ${businessDate}::date
    ORDER BY "opened_at" ASC
  `);
  const shiftsRows = shiftsRes.rows || shiftsRes;

  let totalOpeningFloatPaise = 0;
  let totalPhysicalCashPaise = 0;
  let totalExpectedCashPaise = 0;
  let totalCashVariancePaise = 0;
  let unclosedShiftsCount = 0;

  for (const s of shiftsRows) {
    totalOpeningFloatPaise += parseInt(s.opening_float_paise || '0', 10);
    if (s.status === 'Open') {
      unclosedShiftsCount++;
    } else {
      totalPhysicalCashPaise += parseInt(s.physical_cash_paise || '0', 10);
      totalExpectedCashPaise += parseInt(s.expected_cash_paise || '0', 10);
      totalCashVariancePaise += parseInt(s.cash_variance_paise || '0', 10);
    }
  }

  // Drawer movements for shifts of this business date
  const movRes: any = await tx.execute(sql`
    SELECT
      COALESCE(SUM(CASE WHEN m.movement_type = 'CASH_DROP' THEN m.amount_paise ELSE 0 END), 0) AS drops_paise,
      COALESCE(SUM(CASE WHEN m.movement_type = 'CASH_PAYOUT' THEN m.amount_paise ELSE 0 END), 0) AS payouts_paise,
      COALESCE(SUM(CASE WHEN m.movement_type = 'CASH_ADDITION' THEN m.amount_paise ELSE 0 END), 0) AS additions_paise
    FROM "cash_drawer_movements" m
    JOIN "cash_drawer_shifts" s ON s.id = m.shift_id
    WHERE m.tenant_id = ${tenantId}::uuid
      AND m.outlet_id = ${outletId}::uuid
      AND s.business_date = ${businessDate}::date
  `);
  const movRows = movRes.rows || movRes;
  const totalCashDropsPaise = parseInt(movRows[0]?.drops_paise || '0', 10);
  const totalCashPayoutsPaise = parseInt(movRows[0]?.payouts_paise || '0', 10);
  const totalCashAdditionsPaise = parseInt(movRows[0]?.additions_paise || '0', 10);

  return {
    tenantId,
    outletId,
    businessDate,
    timezone,
    cutoffTime,
    tenders,
    totalFreshIntakePaise,
    totalExternalReceiptAllocatedPaise,
    cashDrawerSummary: {
      totalOpeningFloatPaise,
      totalCashDropsPaise,
      totalCashPayoutsPaise,
      totalCashAdditionsPaise,
      totalPhysicalCashPaise,
      totalExpectedCashPaise,
      totalCashVariancePaise,
      shiftsCount: shiftsRows.length,
      unclosedShiftsCount,
      shifts: shiftsRows.map((s: any) => ({
        shiftId: s.id,
        drawerId: s.drawer_id,
        status: s.status,
        openingFloatPaise: parseInt(s.opening_float_paise, 10),
        physicalCashPaise: s.physical_cash_paise ? parseInt(s.physical_cash_paise, 10) : null,
        expectedCashPaise: s.expected_cash_paise ? parseInt(s.expected_cash_paise, 10) : null,
        cashVariancePaise: s.cash_variance_paise ? parseInt(s.cash_variance_paise, 10) : null,
        escalationStatus: s.escalation_status,
      })),
    },
  };
}

/**
 * Operation 1: Daily POS Tender Summary (public authorized wrapper)
 * Strictly requires dynamic RBAC permission `pos.reports.view`.
 */
export async function getDailyPosTenderSummary(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
  businessDateInput?: string,
): Promise<PosDailyTenderSummaryResult> {
  await assertAuthorized(tx, {
    principal,
    permission: 'pos.reports.view',
    tenantId: principal.tenantId,
    outletId,
  });
  await assertStaffOutletAssignment(tx, principal, outletId);
  return await computeDailyPosTenderSummaryInternal(
    tx,
    principal.tenantId,
    outletId,
    businessDateInput,
  );
}

/**
 * Operation 2: Void, Write-Off, Refund & Cancellation Audit Report
 */
export async function getVoidAndWriteOffAuditReport(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
  businessDateInput?: string,
): Promise<VoidAndWriteOffAuditReportResult> {
  await assertAuthorized(tx, {
    principal,
    permission: 'pos.reports.view',
    tenantId: principal.tenantId,
    outletId,
  });
  await assertStaffOutletAssignment(tx, principal, outletId);

  const { timezone, cutoffTime } = await getOutletTimezoneAndCutoff(tx, principal.tenantId, outletId);
  const businessDate = businessDateInput || calculateBusinessDate(new Date(), timezone, cutoffTime);

  // Voids
  const voidsRes: any = await tx.execute(sql`
    SELECT
      pve.id AS void_id,
      pve.payment_id,
      p.bill_id,
      p.payment_method,
      p.amount_paise,
      p.reference_id,
      pve.void_reason AS reason,
      pve.voided_by_staff_id,
      pve.voided_at
    FROM "payment_void_events" pve
    JOIN "payments" p ON p.id = pve.payment_id
    JOIN "outlets" o ON o.id = p.outlet_id
    WHERE pve.tenant_id = ${principal.tenantId}::uuid
      AND pve.outlet_id = ${outletId}::uuid
      AND ((timezone(o.timezone, pve.voided_at) - (o.business_day_cutoff_time || ':00')::interval)::date) = ${businessDate}::date
    ORDER BY pve.voided_at ASC
  `);
  const voidsRows = voidsRes.rows || voidsRes;
  let totalVoidsPaise = 0;
  const voidItems: VoidItemAudit[] = voidsRows.map((v: any) => {
    const amt = parseInt(v.amount_paise, 10);
    totalVoidsPaise += amt;
    return {
      voidId: v.void_id,
      paymentId: v.payment_id,
      billId: v.bill_id,
      paymentMethod: v.payment_method,
      amountPaise: amt,
      referenceId: v.reference_id,
      reason: v.reason,
      voidedByStaffId: v.voided_by_staff_id,
      voidedAt: new Date(v.voided_at).toISOString(),
    };
  });

  // Write-offs
  const writeOffsRes: any = await tx.execute(sql`
    SELECT
      b.id AS bill_id,
      b.session_id,
      b.total_payable_paise,
      b.written_off_amount_paise,
      b.closure_reason,
      b.closed_by_staff_id,
      b.closed_at
    FROM "bills" b
    JOIN "outlets" o ON o.id = b.outlet_id
    WHERE b.tenant_id = ${principal.tenantId}::uuid
      AND b.outlet_id = ${outletId}::uuid
      AND b.closure_kind = 'WrittenOff'
      AND ((timezone(o.timezone, b.closed_at) - (o.business_day_cutoff_time || ':00')::interval)::date) = ${businessDate}::date
    ORDER BY b.closed_at ASC
  `);
  const writeOffsRows = writeOffsRes.rows || writeOffsRes;
  let totalWriteOffsPaise = 0;
  const writeOffItems: WriteOffItemAudit[] = writeOffsRows.map((w: any) => {
    const gross = parseInt(w.total_payable_paise, 10);
    const deficit = parseInt(w.written_off_amount_paise, 10);
    const netPaid = gross - deficit;
    totalWriteOffsPaise += deficit;
    return {
      billId: w.bill_id,
      sessionId: w.session_id,
      grossLiabilityPaise: gross,
      netPaidPaise: netPaid,
      writtenOffDeficitPaise: deficit,
      reason: w.closure_reason,
      writtenOffByStaffId: w.closed_by_staff_id,
      writtenOffAt: new Date(w.closed_at).toISOString(),
    };
  });

  // Refunds
  const refundsRes: any = await tx.execute(sql`
    SELECT
      rr.id AS refund_id,
      rr.payment_id,
      p.bill_id,
      p.payment_method,
      rr.amount_paise,
      rr.reason,
      rr.authorized_by_staff_id AS refunded_by_staff_id,
      rr.recorded_at AS refunded_at
    FROM "refund_records" rr
    JOIN "payments" p ON p.id = rr.payment_id
    JOIN "outlets" o ON o.id = rr.outlet_id
    WHERE rr.tenant_id = ${principal.tenantId}::uuid
      AND rr.outlet_id = ${outletId}::uuid
      AND ((timezone(o.timezone, rr.recorded_at) - (o.business_day_cutoff_time || ':00')::interval)::date) = ${businessDate}::date
    ORDER BY rr.recorded_at ASC
  `);
  const refundsRows = refundsRes.rows || refundsRes;
  let totalRefundsPaise = 0;
  const refundItems: RefundItemAudit[] = refundsRows.map((r: any) => {
    const amt = parseInt(r.amount_paise, 10);
    totalRefundsPaise += amt;
    return {
      refundId: r.refund_id,
      paymentId: r.payment_id,
      billId: r.bill_id,
      paymentMethod: r.payment_method,
      amountPaise: amt,
      reason: r.reason,
      refundedByStaffId: r.refunded_by_staff_id,
      refundedAt: new Date(r.refunded_at).toISOString(),
    };
  });

  // Order Cancellations
  const cancellationsRes: any = await tx.execute(sql`
    SELECT
      ord.id AS order_id,
      ord.daily_order_number,
      ord.total_paise,
      ord.accepted_by_staff_id,
      COALESCE(ord.terminal_at, ord.created_at) AS cancelled_at
    FROM "orders" ord
    WHERE ord.tenant_id = ${principal.tenantId}::uuid
      AND ord.outlet_id = ${outletId}::uuid
      AND ord.status = 'Cancelled'
      AND ord.business_date = ${businessDate}::date
    ORDER BY COALESCE(ord.terminal_at, ord.created_at) ASC
  `);
  const cancellationsRows = cancellationsRes.rows || cancellationsRes;
  let totalCancellationsPaise = 0;
  const cancellationItems: CancellationItemAudit[] = cancellationsRows.map((c: any) => {
    const amt = parseInt(c.total_paise, 10);
    totalCancellationsPaise += amt;
    return {
      orderId: c.order_id,
      dailyOrderNumber: c.daily_order_number,
      totalPaise: amt,
      reason: 'Cancelled by staff',
      cancelledByStaffId: c.accepted_by_staff_id || principal.userId,
      cancelledAt: new Date(c.cancelled_at).toISOString(),
    };
  });

  return {
    tenantId: principal.tenantId,
    outletId,
    businessDate,
    voids: {
      items: voidItems,
      totalCount: voidItems.length,
      totalPaise: totalVoidsPaise,
    },
    writeOffs: {
      items: writeOffItems,
      totalCount: writeOffItems.length,
      totalPaise: totalWriteOffsPaise,
    },
    refunds: {
      items: refundItems,
      totalCount: refundItems.length,
      totalPaise: totalRefundsPaise,
    },
    cancellations: {
      items: cancellationItems,
      totalCount: cancellationItems.length,
      totalPaise: totalCancellationsPaise,
    },
  };
}

/**
 * Operation 3: Unallocated External Receipts Aging Report
 * Buckets: <24h, 24-48h, 48h-7d, >7d
 */
export async function getUnallocatedReceiptAgingReport(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
): Promise<UnallocatedReceiptAgingReportResult> {
  await assertAuthorized(tx, {
    principal,
    permission: 'pos.reports.view',
    tenantId: principal.tenantId,
    outletId,
  });
  await assertStaffOutletAssignment(tx, principal, outletId);

  const res: any = await tx.execute(sql`
    SELECT
      id,
      COALESCE(reference_id, id::text) AS receipt_number,
      payment_method,
      created_at AS received_at,
      amount_paise,
      amount_paise AS remaining_unrefunded_paise,
      FLOOR(EXTRACT(EPOCH FROM (now() - created_at)) / 3600)::integer AS age_hours
    FROM "external_money_receipts"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "status" = 'Unresolved'
      AND "amount_paise" > 0
    ORDER BY "created_at" ASC
  `);
  const rows = res.rows || res;

  const buckets: Record<AgingBucket['label'], { count: number; totalPaise: number }> = {
    '<24h': { count: 0, totalPaise: 0 },
    '24-48h': { count: 0, totalPaise: 0 },
    '48h-7d': { count: 0, totalPaise: 0 },
    '>7d': { count: 0, totalPaise: 0 },
  };

  let totalUnallocatedCount = 0;
  let totalUnallocatedPaise = 0;

  const receipts: UnallocatedReceiptItem[] = rows.map((r: any) => {
    const ageHours = parseInt(r.age_hours, 10);
    const amountPaise = parseInt(r.amount_paise, 10);
    const remainingPaise = parseInt(r.remaining_unrefunded_paise, 10);
    const allocatedPaise = amountPaise - remainingPaise;

    let bucketLabel: AgingBucket['label'];
    if (ageHours < 24) {
      bucketLabel = '<24h';
    } else if (ageHours < 48) {
      bucketLabel = '24-48h';
    } else if (ageHours < 168) {
      bucketLabel = '48h-7d';
    } else {
      bucketLabel = '>7d';
    }

    buckets[bucketLabel].count++;
    buckets[bucketLabel].totalPaise += remainingPaise;

    totalUnallocatedCount++;
    totalUnallocatedPaise += remainingPaise;

    return {
      receiptId: r.id,
      receiptNumber: r.receipt_number,
      originalMethod: r.payment_method,
      receivedAt: new Date(r.received_at).toISOString(),
      amountPaise,
      allocatedPaise,
      remainingPaise,
      ageHours,
    };
  });

  const bucketList: AgingBucket[] = [
    { label: '<24h', ...buckets['<24h'] },
    { label: '24-48h', ...buckets['24-48h'] },
    { label: '48h-7d', ...buckets['48h-7d'] },
    { label: '>7d', ...buckets['>7d'] },
  ];

  return {
    tenantId: principal.tenantId,
    outletId,
    generatedAt: new Date().toISOString(),
    buckets: bucketList,
    totalUnallocatedCount,
    totalUnallocatedPaise,
    receipts,
  };
}

/**
 * Operation 4: Execute Business-Day Close
 * Implements SP-17 Choice 17.1 (Option 17.1B - Audited Operational Close with Carry-Forward).
 *
 * Rules:
 * 1. Operational close: Never terminates active table sessions or forces bills to settle.
 * 2. Carried-forward sessions and open bills are snapshot into carried_forward_sessions / bills.
 * 3. Prerequisite: All cash drawer shifts for the date must be closed (Closed or ClosedWithException).
 * 4. Exactly one close record per business date (Single close unique invariant).
 * 5. Idempotent replay supported via idempotency_key.
 * 6. Non-variance escalations require manager approval or yield ClosedWithException.
 */
export async function executeBusinessDayClose(
  tx: any,
  principal: StaffPrincipal,
  input: ExecuteBusinessDayCloseInput,
): Promise<ExecuteBusinessDayCloseResult> {
  await assertAuthorized(tx, {
    principal,
    permission: 'pos.day_close.execute',
    tenantId: principal.tenantId,
    outletId: input.outletId,
  });
  await assertStaffOutletAssignment(tx, principal, input.outletId);

  if (!input.idempotencyKey || input.idempotencyKey.trim().length === 0) {
    throw new DomainError('idempotency_key_required', 'Idempotency key is required for business-day close', 400);
  }

  // 1. Check idempotency replay
  const idemRes: any = await tx.execute(sql`
    SELECT *
    FROM "business_day_close_records"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${input.outletId}::uuid
      AND "idempotency_key" = ${input.idempotencyKey}
    LIMIT 1
  `);
  const idemRows = idemRes.rows || idemRes;
  if (idemRows && idemRows.length > 0) {
    const existing = idemRows[0];
    return {
      closeRecordId: existing.id,
      tenantId: existing.tenant_id,
      outletId: existing.outlet_id,
      businessDate: typeof existing.business_date === 'string' ? existing.business_date : existing.business_date.toISOString().split('T')[0],
      closedByStaffId: existing.closed_by_staff_id,
      closedAt: new Date(existing.closed_at).toISOString(),
      cutoffTime: existing.cutoff_time,
      outletTimezone: existing.outlet_timezone,
      tenderSummary: existing.tender_summary,
      cashDrawerSummary: existing.cash_drawer_summary,
      carriedForwardSessions: existing.carried_forward_sessions,
      carriedForwardBills: existing.carried_forward_bills,
      exceptionsSummary: existing.exceptions_summary,
      status: existing.status,
      escalationStatus: existing.escalation_status,
      approverStaffId: existing.approver_staff_id,
      approvedAt: existing.approved_at ? new Date(existing.approved_at).toISOString() : null,
      notes: existing.notes,
      idempotencyKey: existing.idempotency_key,
    };
  }

  // 2. Check if business date is already closed
  const closedRes: any = await tx.execute(sql`
    SELECT id
    FROM "business_day_close_records"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${input.outletId}::uuid
      AND "business_date" = ${input.businessDate}::date
    LIMIT 1
  `);
  const closedRows = closedRes.rows || closedRes;
  if (closedRows && closedRows.length > 0) {
    throw new DomainError('business_day_already_closed', `Business day ${input.businessDate} has already been closed for this outlet`, 409);
  }

  // 3. Prerequisite: Check if any unclosed cash drawer shifts remain for this business date
  const openShiftsRes: any = await tx.execute(sql`
    SELECT id, drawer_id
    FROM "cash_drawer_shifts"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${input.outletId}::uuid
      AND "business_date" = ${input.businessDate}::date
      AND "status" = 'Open'
    LIMIT 1
  `);
  const openShiftsRows = openShiftsRes.rows || openShiftsRes;
  if (openShiftsRows && openShiftsRows.length > 0) {
    throw new DomainError('unclosed_cash_drawers_remain', `Cannot close business day while cash drawer ${openShiftsRows[0].drawer_id} remains open`, 409);
  }

  // 4. Capture Carried-Forward Table Sessions (Option 17.1B)
  const sessionsRes: any = await tx.execute(sql`
    SELECT id, context_id, opened_at
    FROM "table_sessions"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${input.outletId}::uuid
      AND "status" = 'Open'
    ORDER BY "opened_at" ASC
  `);
  const sessionsRows = sessionsRes.rows || sessionsRes;
  const carriedForwardSessions = sessionsRows.map((s: any) => ({
    sessionId: s.id,
    contextId: s.context_id,
    openedAt: new Date(s.opened_at).toISOString(),
  }));

  // 5. Capture Carried-Forward Bills (Option 17.1B)
  const billsRes: any = await tx.execute(sql`
    SELECT id, session_id, total_payable_paise, created_at
    FROM "bills"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${input.outletId}::uuid
      AND "status" = 'Open'
    ORDER BY "created_at" ASC
  `);
  const billsRows = billsRes.rows || billsRes;
  const carriedForwardBills = billsRows.map((b: any) => ({
    billId: b.id,
    sessionId: b.session_id,
    totalPayablePaise: parseInt(b.total_payable_paise, 10),
    createdAt: new Date(b.created_at).toISOString(),
  }));

  // 6. Compute Tender & Cash Drawer Summaries (internal-only trusted path)
  const tenderSummary = await computeDailyPosTenderSummaryInternal(
    tx,
    principal.tenantId,
    input.outletId,
    input.businessDate,
  );
  const { timezone, cutoffTime } = await getOutletTimezoneAndCutoff(tx, principal.tenantId, input.outletId);

  // 7. Non-variance escalations check (e.g. shifts with exception, unapproved variances)
  const exceptionShiftsRes: any = await tx.execute(sql`
    SELECT id, drawer_id, cash_variance_paise, escalation_reason
    FROM "cash_drawer_shifts"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${input.outletId}::uuid
      AND "business_date" = ${input.businessDate}::date
      AND ("status" = 'ClosedWithException' OR "escalation_status" = 'Pending')
  `);
  const exceptionShiftsRows = exceptionShiftsRes.rows || exceptionShiftsRes;

  const exceptionsSummary: any[] = [];
  for (const es of exceptionShiftsRows) {
    exceptionsSummary.push({
      type: 'CashDrawerVarianceException',
      shiftId: es.id,
      drawerId: es.drawer_id,
      variancePaise: parseInt(es.cash_variance_paise || '0', 10),
      reason: es.escalation_reason,
    });
  }

  let finalStatus: 'Closed' | 'ClosedWithException' = 'Closed';
  let escalationStatus: 'None' | 'Pending' | 'Approved' | 'Rejected' = 'None';
  let approverStaffId: string | null = null;
  let approvedAt: Date | null = null;

  if (exceptionsSummary.length > 0) {
    if (input.approverStaffId) {
      if (input.approverStaffId === principal.userId) {
        throw new DomainError('self_approval_denied', 'Staff member executing day close cannot approve their own escalation', 403);
      }
      await assertDayCloseApproverAuthority(tx, principal.tenantId, input.outletId, input.approverStaffId);
      finalStatus = 'Closed';
      escalationStatus = 'Approved';
      approverStaffId = input.approverStaffId;
      approvedAt = new Date();
    } else {
      if (!input.notes || input.notes.trim().length === 0) {
        throw new DomainError('notes_required_for_exception', 'Mandatory explanation note required when closing business day with unapproved exceptions', 400);
      }
      finalStatus = 'ClosedWithException';
      escalationStatus = 'Pending';
    }
  }

  // 8. Insert snapshot into business_day_close_records
  const insertRes: any = await tx.execute(sql`
    INSERT INTO "business_day_close_records" (
      "tenant_id",
      "outlet_id",
      "business_date",
      "closed_by_staff_id",
      "cutoff_time",
      "outlet_timezone",
      "tender_summary",
      "cash_drawer_summary",
      "carried_forward_sessions",
      "carried_forward_bills",
      "exceptions_summary",
      "status",
      "escalation_status",
      "approver_staff_id",
      "approved_at",
      "notes",
      "idempotency_key"
    ) VALUES (
      ${principal.tenantId}::uuid,
      ${input.outletId}::uuid,
      ${input.businessDate}::date,
      ${principal.userId}::uuid,
      ${cutoffTime},
      ${timezone},
      ${JSON.stringify(tenderSummary.tenders)}::jsonb,
      ${JSON.stringify(tenderSummary.cashDrawerSummary)}::jsonb,
      ${JSON.stringify(carriedForwardSessions)}::jsonb,
      ${JSON.stringify(carriedForwardBills)}::jsonb,
      ${JSON.stringify(exceptionsSummary)}::jsonb,
      ${finalStatus},
      ${escalationStatus},
      ${approverStaffId ? sql`${approverStaffId}::uuid` : null},
      ${approvedAt ? sql`${approvedAt.toISOString()}::timestamptz` : null},
      ${input.notes || null},
      ${input.idempotencyKey}
    )
    RETURNING *
  `);
  const rows = insertRes.rows || insertRes;
  const closeRecord = rows[0];

  return {
    closeRecordId: closeRecord.id,
    tenantId: closeRecord.tenant_id,
    outletId: closeRecord.outlet_id,
    businessDate: typeof closeRecord.business_date === 'string' ? closeRecord.business_date : closeRecord.business_date.toISOString().split('T')[0],
    closedByStaffId: closeRecord.closed_by_staff_id,
    closedAt: new Date(closeRecord.closed_at).toISOString(),
    cutoffTime: closeRecord.cutoff_time,
    outletTimezone: closeRecord.outlet_timezone,
    tenderSummary: closeRecord.tender_summary,
    cashDrawerSummary: closeRecord.cash_drawer_summary,
    carriedForwardSessions: closeRecord.carried_forward_sessions,
    carriedForwardBills: closeRecord.carried_forward_bills,
    exceptionsSummary: closeRecord.exceptions_summary,
    status: closeRecord.status,
    escalationStatus: closeRecord.escalation_status,
    approverStaffId: closeRecord.approver_staff_id,
    approvedAt: closeRecord.approved_at ? new Date(closeRecord.approved_at).toISOString() : null,
    notes: closeRecord.notes,
    idempotencyKey: closeRecord.idempotency_key,
  };
}

/**
 * Operation 5: Get Business-Day Close History
 */
export async function getBusinessDayCloseHistory(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
  limit: number = 30,
  offset: number = 0,
): Promise<any[]> {
  await assertAuthorized(tx, {
    principal,
    permission: 'pos.reports.view',
    tenantId: principal.tenantId,
    outletId,
  });
  await assertStaffOutletAssignment(tx, principal, outletId);

  const res: any = await tx.execute(sql`
    SELECT *
    FROM "business_day_close_records"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
    ORDER BY "business_date" DESC
    LIMIT ${limit} OFFSET ${offset}
  `);
  const rows = res.rows || res;

  return rows.map((r: any) => ({
    closeRecordId: r.id,
    businessDate: typeof r.business_date === 'string' ? r.business_date : r.business_date.toISOString().split('T')[0],
    closedByStaffId: r.closed_by_staff_id,
    closedAt: new Date(r.closed_at).toISOString(),
    status: r.status,
    escalationStatus: r.escalation_status,
    tenderSummary: r.tender_summary,
    cashDrawerSummary: r.cash_drawer_summary,
    carriedForwardSessionsCount: Array.isArray(r.carried_forward_sessions) ? r.carried_forward_sessions.length : 0,
    carriedForwardBillsCount: Array.isArray(r.carried_forward_bills) ? r.carried_forward_bills.length : 0,
    exceptionsCount: Array.isArray(r.exceptions_summary) ? r.exceptions_summary.length : 0,
  }));
}
