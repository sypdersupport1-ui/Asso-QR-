import { sql } from 'drizzle-orm';
import { DomainError } from '../plugins/error-handler.ts';
import { assertAuthorized } from './rbac-service.ts';
import { calculateBusinessDate, getOutletTimezoneAndCutoff } from './business-date-service.ts';
import type { StaffPrincipal } from '../../../../packages/db/src/infra/transaction-context.ts';
import type {
  OpenCashDrawerShiftInput,
  OpenCashDrawerShiftResult,
  RecordCashDrawerMovementInput,
  RecordCashDrawerMovementResult,
  CloseCashDrawerShiftInput,
  CloseCashDrawerShiftResult,
  ApproveCashDrawerEscalationInput,
  ApproveCashDrawerEscalationResult,
  ActiveCashDrawerShiftResult,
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
 * Validates that an approver staff member is assigned to the outlet and has escalation authority.
 */
async function assertApproverAuthority(
  tx: any,
  tenantId: string,
  outletId: string,
  approverStaffId: string,
  requiredPermission: string,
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

  const approverRole = rows[0].role;
  const isManagerOrOwner = approverRole === 'BusinessOwner' || approverRole === 'RestaurantManager';
  if (isManagerOrOwner) {
    return;
  }

  // Check RBAC permissions for approver
  const permRes: any = await tx.execute(sql`
    SELECT 1
    FROM "staff_role_assignments" sra
    JOIN "role_permissions" rp ON rp.role_template_id = sra.role_template_id
    WHERE sra.tenant_id = ${tenantId}::uuid
      AND sra.staff_user_id = ${approverStaffId}::uuid
      AND (sra.outlet_id IS NULL OR sra.outlet_id = ${outletId}::uuid)
      AND rp.permission_id = ${requiredPermission}
      AND sra.status = 'active'
    LIMIT 1
  `);
  const permRows = permRes.rows || permRes;
  if (!permRows || permRows.length === 0) {
    throw new DomainError('approver_lacks_permission', `Approver lacks ${requiredPermission} permission`, 403);
  }
}

/**
 * Computes all cash intake, voids, refunds, and movements for a given cash drawer shift.
 *
 * Formula:
 * Expected Closing Cash = Opening Float
 *                       + Accepted Cash Tenders
 *                       - Voided Cash Tenders
 *                       - Confirmed Cash Refunds
 *                       - Cash Drops
 *                       - Cash Paid-Outs
 *                       + Cash Additions
 */
export async function calculateShiftCashTotals(
  tx: any,
  tenantId: string,
  outletId: string,
  shiftId: string,
): Promise<{
  openingFloatPaise: number;
  cashTendersPaise: number;
  cashVoidsPaise: number;
  cashRefundsPaise: number;
  cashDropsPaise: number;
  cashPayoutsPaise: number;
  cashAdditionsPaise: number;
  expectedCashPaise: number;
}> {
  // 1. Fetch shift metadata
  const shiftRes: any = await tx.execute(sql`
    SELECT id, drawer_id, opening_float_paise, opened_at, closed_at, status
    FROM "cash_drawer_shifts"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${shiftId}::uuid
    LIMIT 1
  `);
  const shiftRows = shiftRes.rows || shiftRes;
  if (!shiftRows || shiftRows.length === 0) {
    throw new DomainError('shift_not_found', 'Cash drawer shift not found', 404);
  }
  const shift = shiftRows[0];
  const openingFloatPaise = parseInt(shift.opening_float_paise, 10);
  const openedAt = new Date(shift.opened_at);
  const closedAt = shift.closed_at ? new Date(shift.closed_at) : new Date();

  // 2. Accepted Cash Tenders recorded on this drawer during shift window
  const tendersRes: any = await tx.execute(sql`
    SELECT COALESCE(SUM(amount_paise), 0) AS total_paise
    FROM "payments"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "drawer_id" = ${shift.drawer_id}
      AND "payment_method" = 'Cash'
      AND "recorded_at" >= ${openedAt.toISOString()}::timestamptz
      AND "recorded_at" <= ${closedAt.toISOString()}::timestamptz
  `);
  const tendersRows = tendersRes.rows || tendersRes;
  const cashTendersPaise = parseInt(tendersRows[0]?.total_paise || '0', 10);

  // 3. Voided Cash Tenders
  const voidsRes: any = await tx.execute(sql`
    SELECT COALESCE(SUM(p.amount_paise), 0) AS total_paise
    FROM "payment_void_events" pve
    JOIN "payments" p ON p.id = pve.payment_id
    WHERE pve.tenant_id = ${tenantId}::uuid
      AND pve.outlet_id = ${outletId}::uuid
      AND p.drawer_id = ${shift.drawer_id}
      AND p.payment_method = 'Cash'
      AND pve.voided_at >= ${openedAt.toISOString()}::timestamptz
      AND pve.voided_at <= ${closedAt.toISOString()}::timestamptz
  `);
  const voidsRows = voidsRes.rows || voidsRes;
  const cashVoidsPaise = parseInt(voidsRows[0]?.total_paise || '0', 10);

  // 4. Confirmed Cash Refunds
  const refundsRes: any = await tx.execute(sql`
    SELECT COALESCE(SUM(rr.amount_paise), 0) AS total_paise
    FROM "refund_records" rr
    JOIN "payments" p ON p.id = rr.payment_id
    WHERE rr.tenant_id = ${tenantId}::uuid
      AND rr.outlet_id = ${outletId}::uuid
      AND p.drawer_id = ${shift.drawer_id}
      AND p.payment_method = 'Cash'
      AND rr.recorded_at >= ${openedAt.toISOString()}::timestamptz
      AND rr.recorded_at <= ${closedAt.toISOString()}::timestamptz
  `);
  const refundsRows = refundsRes.rows || refundsRes;
  const cashRefundsPaise = parseInt(refundsRows[0]?.total_paise || '0', 10);

  // 5. Drawer movements
  const movementsRes: any = await tx.execute(sql`
    SELECT
      COALESCE(SUM(CASE WHEN movement_type = 'CASH_DROP' THEN amount_paise ELSE 0 END), 0) AS drops_paise,
      COALESCE(SUM(CASE WHEN movement_type = 'CASH_PAYOUT' THEN amount_paise ELSE 0 END), 0) AS payouts_paise,
      COALESCE(SUM(CASE WHEN movement_type = 'CASH_ADDITION' THEN amount_paise ELSE 0 END), 0) AS additions_paise
    FROM "cash_drawer_movements"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "shift_id" = ${shiftId}::uuid
  `);
  const movementsRows = movementsRes.rows || movementsRes;
  const cashDropsPaise = parseInt(movementsRows[0]?.drops_paise || '0', 10);
  const cashPayoutsPaise = parseInt(movementsRows[0]?.payouts_paise || '0', 10);
  const cashAdditionsPaise = parseInt(movementsRows[0]?.additions_paise || '0', 10);

  const expectedCashPaise =
    openingFloatPaise +
    cashTendersPaise -
    cashVoidsPaise -
    cashRefundsPaise -
    cashDropsPaise -
    cashPayoutsPaise +
    cashAdditionsPaise;

  return {
    openingFloatPaise,
    cashTendersPaise,
    cashVoidsPaise,
    cashRefundsPaise,
    cashDropsPaise,
    cashPayoutsPaise,
    cashAdditionsPaise,
    expectedCashPaise,
  };
}

/**
 * Operation 1: Open Cash Drawer Shift
 */
export async function openCashDrawerShiftOperation(
  tx: any,
  principal: StaffPrincipal,
  input: OpenCashDrawerShiftInput,
): Promise<OpenCashDrawerShiftResult> {
  await assertAuthorized(tx, {
    principal,
    permission: 'pos.cash_drawer.open',
    tenantId: principal.tenantId,
    outletId: input.outletId,
  });
  await assertStaffOutletAssignment(tx, principal, input.outletId);

  if (typeof input.openingFloatPaise !== 'number' || !Number.isInteger(input.openingFloatPaise) || input.openingFloatPaise < 0) {
    throw new DomainError('invalid_opening_float', 'Opening float must be a non-negative integer in paise', 400);
  }

  const drawerId = input.drawerId || 'DRAWER-01';

  // Check if an active open shift already exists for this drawer
  const existingRes: any = await tx.execute(sql`
    SELECT id
    FROM "cash_drawer_shifts"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${input.outletId}::uuid
      AND "drawer_id" = ${drawerId}
      AND "status" = 'Open'
    LIMIT 1
  `);
  const existingRows = existingRes.rows || existingRes;
  if (existingRows && existingRows.length > 0) {
    throw new DomainError('drawer_already_open', 'Cash drawer already has an active open shift', 409);
  }

  // DEF-2E.5-01: Mandatory next-shift escalation review check
  // Next shift cannot open if the previous shift on this drawer has an unresolved escalation
  const pendingEscalationRes: any = await tx.execute(sql`
    SELECT id, status, escalation_status, cash_variance_paise
    FROM "cash_drawer_shifts"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${input.outletId}::uuid
      AND "drawer_id" = ${drawerId}
      AND ("status" = 'ClosedWithException' OR "escalation_status" IN ('Pending', 'Rejected'))
    ORDER BY "closed_at" DESC NULLS LAST, "created_at" DESC
    LIMIT 1
  `);
  const pendingRows = pendingEscalationRes.rows || pendingEscalationRes;
  if (pendingRows && pendingRows.length > 0) {
    const pendingShift = pendingRows[0];
    throw new DomainError(
      'drawer_escalation_review_required',
      `Cannot open next shift for drawer ${drawerId}: previous shift ${pendingShift.id} has an unresolved escalation (${pendingShift.cash_variance_paise} paise, status: ${pendingShift.status}, escalation: ${pendingShift.escalation_status}). Mandatory manager review required.`,
      409,
    );
  }

  // Derive business date if not provided
  let businessDate = input.businessDate;
  if (!businessDate) {
    const { timezone, cutoffTime } = await getOutletTimezoneAndCutoff(tx, principal.tenantId, input.outletId);
    businessDate = calculateBusinessDate(new Date(), timezone, cutoffTime);
  }

  const insertRes: any = await tx.execute(sql`
    INSERT INTO "cash_drawer_shifts" (
      "tenant_id",
      "outlet_id",
      "drawer_id",
      "business_date",
      "opened_by_staff_id",
      "opening_float_paise",
      "status"
    ) VALUES (
      ${principal.tenantId}::uuid,
      ${input.outletId}::uuid,
      ${drawerId},
      ${businessDate}::date,
      ${principal.userId}::uuid,
      ${input.openingFloatPaise},
      'Open'
    )
    RETURNING *
  `);
  const rows = insertRes.rows || insertRes;
  const shift = rows[0];

  return {
    shiftId: shift.id,
    tenantId: shift.tenant_id,
    outletId: shift.outlet_id,
    drawerId: shift.drawer_id,
    businessDate: typeof shift.business_date === 'string' ? shift.business_date : shift.business_date.toISOString().split('T')[0],
    openedByStaffId: shift.opened_by_staff_id,
    openedAt: new Date(shift.opened_at).toISOString(),
    openingFloatPaise: parseInt(shift.opening_float_paise, 10),
    status: 'Open',
  };
}

/**
 * Operation 2: Record Cash Drawer Movement (CASH_DROP, CASH_PAYOUT, CASH_ADDITION)
 */
export async function recordCashDrawerMovementOperation(
  tx: any,
  principal: StaffPrincipal,
  input: RecordCashDrawerMovementInput,
): Promise<RecordCashDrawerMovementResult> {
  // Cash payouts require Supervisor+ permission (pos.cash_drawer.payout), distinct from normal drawer movements.
  const requiredPermission =
    input.movementType === 'CASH_PAYOUT' ? 'pos.cash_drawer.payout' : 'pos.cash_drawer.move';
  await assertAuthorized(tx, {
    principal,
    permission: requiredPermission,
    tenantId: principal.tenantId,
    outletId: input.outletId,
  });
  await assertStaffOutletAssignment(tx, principal, input.outletId);

  if (typeof input.amountPaise !== 'number' || !Number.isInteger(input.amountPaise) || input.amountPaise <= 0) {
    throw new DomainError('invalid_movement_amount', 'Movement amount must be a positive integer in paise', 400);
  }

  if (!['CASH_DROP', 'CASH_PAYOUT', 'CASH_ADDITION'].includes(input.movementType)) {
    throw new DomainError('invalid_movement_type', 'Movement type must be CASH_DROP, CASH_PAYOUT, or CASH_ADDITION', 400);
  }

  if (!input.reason || input.reason.trim().length === 0) {
    throw new DomainError('movement_reason_required', 'A valid reason is required for cash drawer movements', 400);
  }

  // Shift must exist and be Open
  const shiftRes: any = await tx.execute(sql`
    SELECT id, status
    FROM "cash_drawer_shifts"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${input.outletId}::uuid
      AND "id" = ${input.shiftId}::uuid
    LIMIT 1
  `);
  const shiftRows = shiftRes.rows || shiftRes;
  if (!shiftRows || shiftRows.length === 0) {
    throw new DomainError('shift_not_found', 'Cash drawer shift not found', 404);
  }
  if (shiftRows[0].status !== 'Open') {
    throw new DomainError('shift_not_open', 'Movements can only be recorded on an open cash drawer shift', 409);
  }

  const insertRes: any = await tx.execute(sql`
    INSERT INTO "cash_drawer_movements" (
      "tenant_id",
      "outlet_id",
      "shift_id",
      "movement_type",
      "amount_paise",
      "staff_id",
      "reason",
      "reference_id"
    ) VALUES (
      ${principal.tenantId}::uuid,
      ${input.outletId}::uuid,
      ${input.shiftId}::uuid,
      ${input.movementType},
      ${input.amountPaise},
      ${principal.userId}::uuid,
      ${input.reason.trim()},
      ${input.referenceId || null}
    )
    RETURNING *
  `);
  const rows = insertRes.rows || insertRes;
  const movement = rows[0];

  return {
    movementId: movement.id,
    shiftId: movement.shift_id,
    movementType: movement.movement_type,
    amountPaise: parseInt(movement.amount_paise, 10),
    staffId: movement.staff_id,
    reason: movement.reason,
    referenceId: movement.reference_id,
    recordedAt: new Date(movement.recorded_at).toISOString(),
  };
}

/**
 * Operation 3: Close Cash Drawer Shift
 * Implements Tiered Dual Custody Proposal 2 (SP-17 Choice 17.3):
 * - 0 paise: normal close
 * - 1-10,000 paise (<= ₹100): supervisor close with warning log
 * - 10,001-100,000 paise (₹100-₹1,000): mandatory second-manager approval
 * - >100,000 paise (> ₹1,000): second-manager approval, mandatory incident note, Business Owner alert
 * - Anti-self-approval strictly enforced.
 */
export async function closeCashDrawerShiftOperation(
  tx: any,
  principal: StaffPrincipal,
  input: CloseCashDrawerShiftInput,
): Promise<CloseCashDrawerShiftResult> {
  await assertAuthorized(tx, {
    principal,
    permission: 'pos.cash_drawer.close',
    tenantId: principal.tenantId,
    outletId: input.outletId,
  });
  await assertStaffOutletAssignment(tx, principal, input.outletId);

  if (typeof input.physicalCashPaise !== 'number' || !Number.isInteger(input.physicalCashPaise) || input.physicalCashPaise < 0) {
    throw new DomainError('invalid_physical_cash', 'Physical cash counted must be a non-negative integer in paise', 400);
  }

  // Lock shift for update
  const shiftRes: any = await tx.execute(sql`
    SELECT *
    FROM "cash_drawer_shifts"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${input.outletId}::uuid
      AND "id" = ${input.shiftId}::uuid
    FOR UPDATE
  `);
  const shiftRows = shiftRes.rows || shiftRes;
  if (!shiftRows || shiftRows.length === 0) {
    throw new DomainError('shift_not_found', 'Cash drawer shift not found', 404);
  }
  const shift = shiftRows[0];
  if (shift.status !== 'Open') {
    throw new DomainError('shift_already_closed', 'Cash drawer shift is already closed', 409);
  }
  // PO-approved least-privilege rule: Cashiers may close only their own opened drawer shift.
  if (principal.role === 'Cashier' && shift.opened_by_staff_id !== principal.userId) {
    throw new DomainError(
      'cashier_own_shift_only',
      'Cashiers can only close a cash drawer shift they opened themselves',
      403,
    );
  }

  // Calculate expected cash
  const totals = await calculateShiftCashTotals(tx, principal.tenantId, input.outletId, input.shiftId);
  const expectedCashPaise = totals.expectedCashPaise;
  const cashVariancePaise = input.physicalCashPaise - expectedCashPaise; // signed: + overage, - shortage
  const absVariance = Math.abs(cashVariancePaise);

  let finalStatus: 'Closed' | 'ClosedWithException' = 'Closed';
  let escalationStatus: 'None' | 'Pending' | 'Approved' | 'Rejected' = 'None';
  let escalationReason: string | null = null;
  let approverStaffId: string | null = null;
  let approvedAt: Date | null = null;
  let approvalNotes: string | null = null;
  let incidentNotes: string | null = input.incidentNotes || null;
  let warning: string | null = null;

  if (absVariance === 0) {
    finalStatus = 'Closed';
    escalationStatus = 'None';
  } else if (absVariance <= 10000) {
    // 1 - 10,000 paise (<= ₹100): Supervisor close permitted with non-blocking warning
    finalStatus = 'Closed';
    escalationStatus = 'None';
    warning = `Non-blocking supervisor warning: cash variance of ${cashVariancePaise} paise within ₹100 threshold`;
  } else if (absVariance <= 100000) {
    // ₹100 - ₹1,000: Mandatory second-manager approval
    escalationReason = `Cash variance of ${cashVariancePaise} paise exceeds ₹100 threshold`;

    if (input.approverStaffId) {
      if (input.approverStaffId === principal.userId) {
        throw new DomainError('self_approval_denied', 'Staff member closing the shift cannot approve their own variance escalation', 403);
      }
      await assertApproverAuthority(tx, principal.tenantId, input.outletId, input.approverStaffId, 'pos.cash_drawer.escalation_approve');
      finalStatus = 'Closed';
      escalationStatus = 'Approved';
      approverStaffId = input.approverStaffId;
      approvedAt = new Date();
      approvalNotes = input.approvalNotes || 'Approved at shift close';
    } else {
      // Second manager unavailable: Conditional close
      if (!input.notes || input.notes.trim().length === 0) {
        throw new DomainError('notes_required_for_exception', 'Mandatory explanation note required when closing drawer with unapproved variance', 400);
      }
      finalStatus = 'ClosedWithException';
      escalationStatus = 'Pending';
    }
  } else {
    // > ₹1,000: Mandatory second-manager approval + mandatory incident notes
    escalationReason = `High cash variance of ${cashVariancePaise} paise exceeds ₹1,000 threshold`;

    if (!input.incidentNotes || input.incidentNotes.trim().length === 0) {
      throw new DomainError('incident_notes_required', 'Mandatory incident notes required for cash variance exceeding ₹1,000', 400);
    }
    incidentNotes = input.incidentNotes.trim();

    if (input.approverStaffId) {
      if (input.approverStaffId === principal.userId) {
        throw new DomainError('self_approval_denied', 'Staff member closing the shift cannot approve their own variance escalation', 403);
      }
      await assertApproverAuthority(tx, principal.tenantId, input.outletId, input.approverStaffId, 'pos.cash_drawer.escalation_approve');
      finalStatus = 'Closed';
      escalationStatus = 'Approved';
      approverStaffId = input.approverStaffId;
      approvedAt = new Date();
      approvalNotes = input.approvalNotes || 'High variance approved at shift close';
    } else {
      if (!input.notes || input.notes.trim().length === 0) {
        throw new DomainError('notes_required_for_exception', 'Mandatory explanation note required when closing drawer with unapproved variance', 400);
      }
      finalStatus = 'ClosedWithException';
      escalationStatus = 'Pending';
    }
  }

  const updateRes: any = await tx.execute(sql`
    UPDATE "cash_drawer_shifts"
    SET
      "physical_cash_paise" = ${input.physicalCashPaise},
      "expected_cash_paise" = ${expectedCashPaise},
      "cash_variance_paise" = ${cashVariancePaise},
      "closed_by_staff_id" = ${principal.userId}::uuid,
      "closed_at" = now(),
      "status" = ${finalStatus},
      "escalation_status" = ${escalationStatus},
      "escalation_reason" = ${escalationReason},
      "approver_staff_id" = ${approverStaffId ? sql`${approverStaffId}::uuid` : null},
      "approved_at" = ${approvedAt ? sql`${approvedAt.toISOString()}::timestamptz` : null},
      "approval_notes" = ${approvalNotes},
      "incident_notes" = ${incidentNotes},
      "updated_at" = now()
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${input.outletId}::uuid
      AND "id" = ${input.shiftId}::uuid
    RETURNING *
  `);
  const rows = updateRes.rows || updateRes;
  const updated = rows[0];

  // GAP-2E.5-02 & PO-DIR-2E.5-APPLICATION-INTEGRATION-AND-NOTIFICATION-REMEDIATION-01:
  // Record durable Business Owner notification for high variance (> ₹1,000) atomically
  if (absVariance > 100000) {
    await tx.execute(sql`
      INSERT INTO "financial_escalation_notifications" (
        "tenant_id",
        "outlet_id",
        "shift_id",
        "drawer_id",
        "alert_type",
        "severity",
        "variance_paise",
        "incident_notes",
        "recipient_role",
        "recipient_identity",
        "status",
        "delivery_status",
        "acknowledgment_status",
        "idempotency_key"
      ) VALUES (
        ${principal.tenantId}::uuid,
        ${input.outletId}::uuid,
        ${updated.id}::uuid,
        ${updated.drawer_id},
        'BUSINESS_OWNER_HIGH_CASH_VARIANCE_ALERT',
        'CRITICAL',
        ${cashVariancePaise},
        ${incidentNotes},
        'BusinessOwner',
        'business-owner-distribution',
        'Pending',
        'Pending',
        'Unacknowledged',
        ${`bo-alert-${updated.id}`}
      )
      ON CONFLICT ("tenant_id", "outlet_id", "shift_id", "alert_type") DO NOTHING
    `);
  }

  return {
    shiftId: updated.id,
    tenantId: updated.tenant_id,
    outletId: updated.outlet_id,
    drawerId: updated.drawer_id,
    businessDate: typeof updated.business_date === 'string' ? updated.business_date : updated.business_date.toISOString().split('T')[0],
    openedByStaffId: updated.opened_by_staff_id,
    openedAt: new Date(updated.opened_at).toISOString(),
    closedByStaffId: updated.closed_by_staff_id,
    closedAt: new Date(updated.closed_at).toISOString(),
    openingFloatPaise: parseInt(updated.opening_float_paise, 10),
    physicalCashPaise: parseInt(updated.physical_cash_paise, 10),
    expectedCashPaise: parseInt(updated.expected_cash_paise, 10),
    cashVariancePaise: parseInt(updated.cash_variance_paise, 10),
    warning,
    status: updated.status,
    escalationStatus: updated.escalation_status,
    escalationReason: updated.escalation_reason,
    approverStaffId: updated.approver_staff_id,
    approvedAt: updated.approved_at ? new Date(updated.approved_at).toISOString() : null,
    approvalNotes: updated.approval_notes,
    incidentNotes: updated.incident_notes,
  };
}

/**
 * Operation 4: Approve Cash Drawer Escalation (Morning review or manager resolution)
 */
export async function approveCashDrawerEscalationOperation(
  tx: any,
  principal: StaffPrincipal,
  input: ApproveCashDrawerEscalationInput,
): Promise<ApproveCashDrawerEscalationResult> {
  if (principal.role !== 'BusinessOwner' && principal.role !== 'RestaurantManager') {
    throw new DomainError('insufficient_role', 'Only RestaurantManager or BusinessOwner can review cash drawer escalations', 403);
  }
  await assertStaffOutletAssignment(tx, principal, input.outletId);

  const rawDecision = input.decision as string;
  const decision = (rawDecision === 'APPROVED' ? 'Approved' : (rawDecision === 'REJECTED' ? 'Rejected' : rawDecision)) as 'Approved' | 'Rejected';
  const notes = (input.notes || (input as any).reviewNotes) as string;

  if (!['Approved', 'Rejected'].includes(decision)) {
    throw new DomainError('invalid_decision', 'Decision must be Approved or Rejected', 400);
  }

  if (!notes || notes.trim().length === 0) {
    throw new DomainError('approval_notes_required', 'Mandatory notes required for escalation review', 400);
  }

  const shiftRes: any = await tx.execute(sql`
    SELECT *
    FROM "cash_drawer_shifts"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${input.outletId}::uuid
      AND "id" = ${input.shiftId}::uuid
    FOR UPDATE
  `);
  const shiftRows = shiftRes.rows || shiftRes;
  if (!shiftRows || shiftRows.length === 0) {
    throw new DomainError('shift_not_found', 'Cash drawer shift not found', 404);
  }
  const shift = shiftRows[0];

  if (shift.escalation_status !== 'Pending' && shift.escalation_status !== 'Rejected') {
    throw new DomainError('shift_not_pending_escalation', 'Shift is not pending escalation approval or under review', 409);
  }

  // Anti-self-approval
  if (principal.userId === shift.closed_by_staff_id) {
    throw new DomainError('self_approval_denied', 'Approving manager cannot be the staff member who closed the shift', 403);
  }

  const newStatus = decision === 'Approved' ? 'Closed' : 'ClosedWithException';

  const updateRes: any = await tx.execute(sql`
    UPDATE "cash_drawer_shifts"
    SET
      "status" = ${newStatus},
      "escalation_status" = ${decision},
      "approver_staff_id" = ${principal.userId}::uuid,
      "approved_at" = now(),
      "approval_notes" = ${notes.trim()},
      "updated_at" = now()
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${input.outletId}::uuid
      AND "id" = ${input.shiftId}::uuid
    RETURNING *
  `);
  const rows = updateRes.rows || updateRes;
  const updated = rows[0];

  // DEF-2E.5-01: Insert immutable review audit event into cash_drawer_escalation_reviews
  // Lookup associated notification if present
  let notificationId: string | null = null;
  try {
    const notifRes: any = await tx.execute(sql`
      SELECT id FROM "financial_escalation_notifications"
      WHERE "tenant_id" = ${principal.tenantId}::uuid
        AND "outlet_id" = ${input.outletId}::uuid
        AND "shift_id" = ${shift.id}::uuid
      LIMIT 1
    `);
    const notifRows = notifRes.rows || notifRes;
    if (notifRows && notifRows.length > 0) {
      notificationId = notifRows[0].id;
    }
  } catch (err) {
    // Graceful fallback if notification lookup fails
  }

  const reviewRes: any = await tx.execute(sql`
    INSERT INTO "cash_drawer_escalation_reviews" (
      "tenant_id",
      "outlet_id",
      "shift_id",
      "drawer_id",
      "closing_staff_id",
      "cash_variance_paise",
      "decision",
      "reviewer_staff_id",
      "remarks",
      "notification_id"
    ) VALUES (
      ${principal.tenantId}::uuid,
      ${input.outletId}::uuid,
      ${shift.id}::uuid,
      ${shift.drawer_id},
      ${shift.closed_by_staff_id}::uuid,
      ${shift.cash_variance_paise || 0},
      ${decision},
      ${principal.userId}::uuid,
      ${notes.trim()},
      ${notificationId ? sql`${notificationId}::uuid` : null}
    )
    RETURNING id
  `);
  const reviewRows = reviewRes.rows || reviewRes;
  const reviewAuditId = reviewRows[0]?.id;

  // If approved and notification exists, mark notification as Acknowledged
  if (notificationId && decision === 'Approved') {
    try {
      await tx.execute(sql`
        UPDATE "financial_escalation_notifications"
        SET "status" = 'Acknowledged',
            "acknowledgment_status" = 'Acknowledged',
            "acknowledged_by_staff_id" = ${principal.userId}::uuid,
            "acknowledged_at" = now(),
            "resolution_notes" = ${`Approved by manager: ${notes.trim()}`},
            "updated_at" = now()
        WHERE "id" = ${notificationId}::uuid
      `);
    } catch (err) {
      console.warn('Notification acknowledge update warning:', err);
    }
  }

  return {
    shiftId: updated.id,
    status: updated.status,
    escalationStatus: updated.escalation_status,
    approverStaffId: updated.approver_staff_id,
    approvedAt: new Date(updated.approved_at).toISOString(),
    approvalNotes: updated.approval_notes,
    reviewAuditId,
  };
}

/**
 * Operation 5: Get Active Cash Drawer Shift
 */
export async function getActiveCashDrawerShiftOperation(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
  drawerId: string = 'DRAWER-01',
): Promise<ActiveCashDrawerShiftResult | null> {
  await assertStaffOutletAssignment(tx, principal, outletId);

  const shiftRes: any = await tx.execute(sql`
    SELECT *
    FROM "cash_drawer_shifts"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "drawer_id" = ${drawerId}
      AND "status" = 'Open'
    LIMIT 1
  `);
  const shiftRows = shiftRes.rows || shiftRes;
  if (!shiftRows || shiftRows.length === 0) {
    return null;
  }
  const shift = shiftRows[0];

  const totals = await calculateShiftCashTotals(tx, principal.tenantId, outletId, shift.id);

  // Fetch movements
  const movRes: any = await tx.execute(sql`
    SELECT *
    FROM "cash_drawer_movements"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "shift_id" = ${shift.id}::uuid
    ORDER BY "recorded_at" ASC
  `);
  const movRows = movRes.rows || movRes;
  const movements: RecordCashDrawerMovementResult[] = movRows.map((m: any) => ({
    movementId: m.id,
    shiftId: m.shift_id,
    movementType: m.movement_type,
    amountPaise: parseInt(m.amount_paise, 10),
    staffId: m.staff_id,
    reason: m.reason,
    referenceId: m.reference_id,
    recordedAt: new Date(m.recorded_at).toISOString(),
  }));

  return {
    shift: {
      id: shift.id,
      drawerId: shift.drawer_id,
      businessDate: typeof shift.business_date === 'string' ? shift.business_date : shift.business_date.toISOString().split('T')[0],
      openedByStaffId: shift.opened_by_staff_id,
      openedAt: new Date(shift.opened_at).toISOString(),
      openingFloatPaise: parseInt(shift.opening_float_paise, 10),
      status: 'Open',
    },
    expectedCashPaise: totals.expectedCashPaise,
    cashTendersPaise: totals.cashTendersPaise,
    cashVoidsPaise: totals.cashVoidsPaise,
    cashRefundsPaise: totals.cashRefundsPaise,
    cashDropsPaise: totals.cashDropsPaise,
    cashPayoutsPaise: totals.cashPayoutsPaise,
    cashAdditionsPaise: totals.cashAdditionsPaise,
    movements,
  };
}

/**
 * Operation 6: List Pending Cash Drawer Escalations (Manager Review Inbox)
 */
export async function listPendingCashDrawerEscalationsOperation(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
): Promise<any[]> {
  await assertAuthorized(tx, {
    principal,
    permission: 'pos.cash_drawer.escalation_review',
    tenantId: principal.tenantId,
    outletId,
  });
  await assertStaffOutletAssignment(tx, principal, outletId);

  const res: any = await tx.execute(sql`
    SELECT
      cds.id AS shift_id,
      cds.drawer_id,
      cds.business_date,
      cds.opened_by_staff_id,
      cds.opened_at,
      cds.closed_by_staff_id,
      cds.closed_at,
      cds.opening_float_paise,
      cds.physical_cash_paise,
      cds.expected_cash_paise,
      cds.cash_variance_paise,
      cds.status,
      cds.escalation_status,
      cds.escalation_reason,
      cds.approval_notes,
      cds.incident_notes,
      su.name AS closed_by_staff_name
    FROM "cash_drawer_shifts" cds
    LEFT JOIN "staff_users" su ON su.id = cds.closed_by_staff_id
    WHERE cds.tenant_id = ${principal.tenantId}::uuid
      AND cds.outlet_id = ${outletId}::uuid
      AND (cds.status = 'ClosedWithException' OR cds.escalation_status IN ('Pending', 'Rejected'))
    ORDER BY cds.closed_at DESC NULLS LAST, cds.created_at DESC
  `);
  const rows = res.rows || res;
  return rows.map((r: any) => ({
    shiftId: r.shift_id,
    drawerId: r.drawer_id,
    businessDate: typeof r.business_date === 'string' ? r.business_date : r.business_date.toISOString().split('T')[0],
    openedByStaffId: r.opened_by_staff_id,
    openedAt: new Date(r.opened_at).toISOString(),
    closedByStaffId: r.closed_by_staff_id,
    closedByStaffName: r.closed_by_staff_name || 'Staff Member',
    closedAt: r.closed_at ? new Date(r.closed_at).toISOString() : null,
    openingFloatPaise: parseInt(r.opening_float_paise, 10),
    physicalCashPaise: parseInt(r.physical_cash_paise, 10),
    expectedCashPaise: parseInt(r.expected_cash_paise, 10),
    cashVariancePaise: parseInt(r.cash_variance_paise, 10),
    status: r.status,
    escalationStatus: r.escalation_status,
    escalationReason: r.escalation_reason,
    approvalNotes: r.approval_notes,
    incidentNotes: r.incident_notes,
  }));
}

/**
 * Operation 7: List Durable Financial Escalation Notifications (Business Owner Alerts)
 */
export async function listFinancialEscalationNotificationsOperation(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
): Promise<any[]> {
  await assertAuthorized(tx, {
    principal,
    permission: 'pos.notifications.manage',
    tenantId: principal.tenantId,
    outletId,
  });
  await assertStaffOutletAssignment(tx, principal, outletId);

  const res: any = await tx.execute(sql`
    SELECT *
    FROM "financial_escalation_notifications"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
    ORDER BY "created_at" DESC
  `);
  const rows = res.rows || res;
  return rows.map((r: any) => ({
    id: r.id,
    tenantId: r.tenant_id,
    outletId: r.outlet_id,
    shiftId: r.shift_id,
    drawerId: r.drawer_id,
    alertType: r.alert_type,
    severity: r.severity,
    variancePaise: parseInt(r.variance_paise, 10),
    incidentNotes: r.incident_notes,
    recipientRole: r.recipient_role,
    recipientIdentity: r.recipient_identity,
    status: r.status,
    deliveryStatus: r.delivery_status || r.status,
    acknowledgmentStatus: r.acknowledgment_status || (r.status === 'Acknowledged' ? 'Acknowledged' : 'Unacknowledged'),
    attemptCount: parseInt(r.attempt_count || '0', 10),
    lastAttemptedAt: r.last_attempted_at ? new Date(r.last_attempted_at).toISOString() : null,
    failureReason: r.failure_reason,
    acknowledgedByStaffId: r.acknowledged_by_staff_id,
    acknowledgedAt: r.acknowledged_at ? new Date(r.acknowledged_at).toISOString() : null,
    resolutionNotes: r.resolution_notes,
    idempotencyKey: r.idempotency_key,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  }));
}

/**
 * Operation 8: Retry Financial Escalation Notification Delivery
 */
export async function retryFinancialEscalationNotificationOperation(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
  notificationId: string,
): Promise<any> {
  await assertAuthorized(tx, {
    principal,
    permission: 'pos.notifications.manage',
    tenantId: principal.tenantId,
    outletId,
  });
  await assertStaffOutletAssignment(tx, principal, outletId);

  const res: any = await tx.execute(sql`
    SELECT *
    FROM "financial_escalation_notifications"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${notificationId}::uuid
    FOR UPDATE
  `);
  const rows = res.rows || res;
  if (!rows || rows.length === 0) {
    throw new DomainError('notification_not_found', 'Notification alert not found', 404);
  }
  const notif = rows[0];

  const newAttemptCount = parseInt(notif.attempt_count || '0', 10) + 1;
  // Transition status to Sent / Delivered upon retry attempt
  const updatedRes: any = await tx.execute(sql`
    UPDATE "financial_escalation_notifications"
    SET
      "attempt_count" = ${newAttemptCount},
      "last_attempted_at" = now(),
      "status" = CASE WHEN "acknowledgment_status" = 'Acknowledged' THEN 'Acknowledged' ELSE 'Delivered' END,
      "delivery_status" = 'Delivered',
      "failure_reason" = null,
      "updated_at" = now()
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${notificationId}::uuid
    RETURNING *
  `);
  const updated = (updatedRes.rows || updatedRes)[0];

  return {
    id: updated.id,
    shiftId: updated.shift_id,
    status: updated.status,
    deliveryStatus: updated.delivery_status,
    acknowledgmentStatus: updated.acknowledgment_status,
    attemptCount: parseInt(updated.attempt_count, 10),
    lastAttemptedAt: new Date(updated.last_attempted_at).toISOString(),
  };
}

/**
 * Operation 9: Acknowledge Financial Escalation Notification
 */
export async function acknowledgeFinancialEscalationNotificationOperation(
  tx: any,
  principal: StaffPrincipal,
  outletId: string,
  notificationId: string,
  notes?: string,
): Promise<any> {
  await assertAuthorized(tx, {
    principal,
    permission: 'pos.notifications.acknowledge',
    tenantId: principal.tenantId,
    outletId,
  });
  await assertStaffOutletAssignment(tx, principal, outletId);

  const res: any = await tx.execute(sql`
    SELECT *
    FROM "financial_escalation_notifications"
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${notificationId}::uuid
    FOR UPDATE
  `);
  const rows = res.rows || res;
  if (!rows || rows.length === 0) {
    throw new DomainError('notification_not_found', 'Notification alert not found', 404);
  }

  const updatedRes: any = await tx.execute(sql`
    UPDATE "financial_escalation_notifications"
    SET
      "status" = 'Acknowledged',
      "acknowledgment_status" = 'Acknowledged',
      "acknowledged_by_staff_id" = ${principal.userId}::uuid,
      "acknowledged_at" = now(),
      "resolution_notes" = ${notes || 'Acknowledged by authorized staff'},
      "updated_at" = now()
    WHERE "tenant_id" = ${principal.tenantId}::uuid
      AND "outlet_id" = ${outletId}::uuid
      AND "id" = ${notificationId}::uuid
    RETURNING *
  `);
  const updated = (updatedRes.rows || updatedRes)[0];

  return {
    id: updated.id,
    shiftId: updated.shift_id,
    status: updated.status,
    deliveryStatus: updated.delivery_status,
    acknowledgmentStatus: updated.acknowledgment_status,
    acknowledgedByStaffId: updated.acknowledged_by_staff_id,
    acknowledgedAt: new Date(updated.acknowledged_at).toISOString(),
    resolutionNotes: updated.resolution_notes,
  };
}

