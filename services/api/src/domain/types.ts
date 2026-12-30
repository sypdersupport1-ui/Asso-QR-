/**
 * ASSO QR ORDER — Core Domain Types
 *
 * All domain types align with OpenAPI schemas and database constraints.
 * Integer paise arithmetic is strictly used for all monetary amounts (INR * 100).
 */

export interface ResolvedQrContext {
  qrId: string;
  token: string;
  business: {
    id: string;
    name: string;
  };
  outlet: {
    id: string;
    name: string;
    currency: string;
    taxEnabled: boolean;
  };
  serviceContext: {
    id: string;
    label: string;
    type: 'DineIn' | 'Counter' | 'Takeaway';
    contextGeneration: number;
  };
  activeSession: {
    id: string;
    contextId: string;
    status: string;
  } | null;
}

export interface PublishedModifierOptionView {
  id: string;
  name: string;
  description: string | null;
  pricePaise: number;
  maxQuantityPerItem: number;
  displayOrder: number;
}

export interface PublishedModifierGroupView {
  id: string;
  name: string;
  description: string | null;
  selectionMode: 'SINGLE' | 'MULTIPLE';
  minSelections: number;
  maxSelections: number;
  isRequired: boolean;
  displayOrder: number;
  options: PublishedModifierOptionView[];
}

export interface ModifierOptionAdminView {
  id: string;
  tenantId: string;
  modifierGroupId: string;
  name: string;
  description: string | null;
  pricePaise: number;
  maxQuantityPerItem: number;
  displayOrder: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ModifierGroupAdminView {
  id: string;
  tenantId: string;
  name: string;
  description: string | null;
  selectionMode: 'SINGLE' | 'MULTIPLE';
  minSelections: number;
  maxSelections: number;
  isRequired: boolean;
  displayOrder: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  options?: ModifierOptionAdminView[];
}

export interface MenuItemModifierGroupAssignmentView {
  menuItemId: string;
  modifierGroupId: string;
  displayOrder: number;
  groupName: string;
  selectionMode: 'SINGLE' | 'MULTIPLE';
  minSelections: number;
  maxSelections: number;
  isRequired: boolean;
  isActive: boolean;
  createdAt: string;
}

export interface OrderLineModifierSelectionInput {
  modifierGroupId: string;
  options: Array<{
    optionId: string;
    quantity?: number | undefined;
  }>;
}

export interface OrderLineModifierSnapshotEntry {
  modifierGroupId: string;
  modifierOptionId: string;
  groupNameSnapshot: string;
  optionNameSnapshot: string;
  pricePaiseSnapshot: number;
  selectedQuantity: number;
  lineTotalPaiseSnapshot: number;
  groupDisplayOrder: number;
  optionDisplayOrder: number;
}

export interface MenuItemView {
  id: string;
  name: string;
  description: string | null;
  basePricePaise: number;
  isAvailable: boolean;
  modifierGroups?: PublishedModifierGroupView[];
}

export interface MenuCategoryView {
  id: string;
  name: string;
  displayOrder: number;
  items: MenuItemView[];
}

export interface PublishedMenuView {
  outletId: string;
  currency: string;
  taxEnabled: boolean;
  categories: MenuCategoryView[];
}

export interface OrderLineItemSnapshot {
  itemId: string;
  itemName: string;
  basePricePaise: number;
  quantity: number;
  modifierSubtotalPaise?: number;
  lineSubtotalPaise: number;
  taxPaise: number;
  notes: string | null;
  modifiersSnapshot?: OrderLineModifierSnapshotEntry[];
}

export interface CustomerOrderResult {
  id: string;
  status: 'AwaitingStaffAcceptance';
  dailyOrderNumber: null;
  billId: null;
  sessionId: null;
  subtotalPaise: number;
  taxPaise: number;
  taxBreakdown: {
    cgstPaise: number;
    sgstPaise: number;
  };
  totalPaise: number;
  currency: string;
  customerNotes: string | null;
  trackingToken: string;
  screenId?: string | null;
  screenLabel?: string | null;
  seatNumber?: string | null;
  fulfillmentMode?: string | null;
  items: OrderLineItemSnapshot[];
  createdAt: string;
}

export interface StaffOrderView {
  id: string;
  outletId: string;
  status: string;
  dailyOrderNumber: string | null;
  serviceContext: {
    id: string;
    label: string;
    type: string;
  };
  screenId?: string | null;
  screenLabel?: string | null;
  seatNumber?: string | null;
  fulfillmentMode?: string | null;
  kitchenHandoverCompleted?: boolean;
  deliveredAt?: string | null;
  deliveredByStaffId?: string | null;
  billId: string | null;
  sessionId: string | null;
  subtotalPaise: number;
  taxPaise: number;
  totalPaise: number;
  currency: string;
  customerNotes: string | null;
  items: OrderLineItemSnapshot[];
  createdAt: string;
  releasedAt: string | null;
}

export interface StaffAcceptanceResult {
  order: StaffOrderView;
  session: {
    id: string;
    contextId: string;
    status: 'Open' | 'Closed';
  } | null;
  bill: {
    id: string;
    subtotalPaise: number;
    taxPaise: number;
    totalPaise: number;
    currency: string;
  };
}

export interface CancelStaffOrderInput {
  orderId: string;
  tenantId: string;
  outletId?: string | null | undefined;
  actorUserId: string;
  reason?: string | undefined;
  source: 'direct' | 'approval';
}

export interface CancelStaffOrderResult {
  orderId: string;
  outletId: string;
  dailyOrderNumber: string | null;
  previousStatus: string;
  newStatus: 'Cancelled';
  cancelledAt: string;
  reason: string;
}

export interface UpdateMasterMenuItemPriceInput {
  menuItemId: string;
  tenantId: string;
  newPricePaise: number;
  actorUserId: string;
  source: 'direct' | 'approval';
  approvalRequestId?: string | null;
}

export interface UpdateMasterMenuItemPriceResult {
  menuItemId: string;
  name: string;
  previousMasterPricePaise: number;
  newMasterPricePaise: number;
  updatedAt: string;
}

export type OutletOverrideOperationType = 'create' | 'update' | 'remove';

export interface OverrideOutletMenuItemPriceInput {
  menuItemId: string;
  outletId: string;
  tenantId: string;
  operation: OutletOverrideOperationType;
  overridePricePaise?: number | null;
  actorUserId: string;
  source: 'direct' | 'approval';
  approvalRequestId?: string | null;
}

export interface OverrideOutletMenuItemPriceResult {
  menuItemId: string;
  outletId: string;
  name: string;
  operation: OutletOverrideOperationType;
  previousOverridePricePaise: number | null;
  newOverridePricePaise: number | null;
  masterPricePaise: number;
  effectivePricePaise: number;
  updatedAt: string;
}

// ── Phase 2E.2 Payment Domain Types ─────────────────────────────────────────

export type PaymentMethod = 'Cash' | 'Card' | 'UPI' | 'ExternalReceipt';

export type BillPaymentStatus =
  | 'ZeroDue'
  | 'Unpaid'
  | 'PartiallyPaid'
  | 'Paid'
  | 'CreditDue';

export interface RecordPaymentInput {
  billId: string;
  outletId: string;
  paymentMethod: PaymentMethod;
  amountPaise: number;
  referenceId?: string | null | undefined;
  verifiedByStaffId?: string | null | undefined;
  idempotencyKey: string;
}

export interface PaymentView {
  id: string;
  tenantId: string;
  outletId: string;
  billId: string;
  paymentMethod: PaymentMethod;
  amountPaise: number;
  referenceId: string | null;
  recordedByStaffId: string;
  verifiedByStaffId: string | null;
  idempotencyKey: string;
  isVoided: boolean;
  recordedAt: string;
}

export interface BillFinancialSummary {
  billId: string;
  subtotalPaise: number;
  taxPaise: number;
  totalPayablePaise: number; // T
  totalValidPaymentsPaise: number;
  totalRefundsPaise: number;
  totalReversalsPaise?: number;
  netValidPaise: number; // N
  derivedStatus: BillPaymentStatus;
  isClosed: boolean;
  closureKind: string | null;
}

export interface RecordPaymentResult {
  payment: PaymentView;
  billSummary: BillFinancialSummary;
}

export interface ListBillPaymentsResult {
  billSummary: BillFinancialSummary;
  payments: PaymentView[];
}

// ── Phase 2E.3 Settlement, Adjustments, Write-Off & Turnover Types ──────────

export type AdjustmentType = 'SystemRoundOff' | 'DiscretionaryDiscount' | 'GoodwillCorrection';

export interface BillAdjustmentView {
  id: string;
  tenantId: string;
  outletId: string;
  billId: string;
  adjustmentType: AdjustmentType;
  amountPaise: number; // Signed integer paise: negative reduces T, positive increases T
  reason: string | null;
  authorizedByStaffId: string | null;
  approvalRequestId: string | null;
  targetOrderLineId?: string | null;
  unservedQuantity?: number | null;
  idempotencyKey: string;
  createdAt: string;
}

export interface ApplyBillAdjustmentInput {
  billId: string;
  outletId: string;
  adjustmentType: AdjustmentType;
  amountPaise?: number | undefined; // Optional for SystemRoundOff (calculated automatically); required for others
  reason?: string | null | undefined; // NULL for SystemRoundOff; mandatory for others
  approvalRequestId?: string | null | undefined;
  targetOrderLineId?: string | null | undefined;
  unservedQuantity?: number | null | undefined;
  idempotencyKey: string;
}

export interface ApplyBillAdjustmentResult {
  adjustment: BillAdjustmentView | null; // null if SystemRoundOff produced 0 paise
  billSummary: BillFinancialSummary;
}

export interface SettleBillInput {
  billId: string;
  outletId: string;
  idempotencyKey: string;
}

export interface SettleBillResult {
  billSummary: BillFinancialSummary;
  settledAt: string;
}

export interface WriteOffBillInput {
  billId: string;
  outletId: string;
  reason: string;
  approvalRequestId?: string | null | undefined;
  idempotencyKey: string;
}

export interface WriteOffBillResult {
  billSummary: BillFinancialSummary;
  writtenOffAmountPaise: number;
  writtenOffAt: string;
  closureReason: string;
}

export interface TurnoverTableInput {
  contextId: string;
  outletId: string;
  idempotencyKey: string;
}

export interface TurnoverTableResult {
  contextId: string;
  label: string;
  closedSessionId: string | null;
  newContextGeneration: number;
  turnedOverAt: string;
}

// ── Phase 2E.4A-1 Financial Corrections & Refunds Types ─────────────────────

export interface VoidPaymentInput {
  billId: string;
  paymentId: string;
  outletId: string;
  voidReason?: string;
  reason?: string;
  approvalRequestId?: string | null;
  idempotencyKey: string;
}

export interface PaymentVoidEventView {
  id: string;
  tenantId: string;
  outletId: string;
  billId: string;
  paymentId: string;
  voidReason: string;
  voidedByStaffId: string;
  requiresApproval: boolean;
  approvalRequestId: string | null;
  idempotencyKey: string;
  createdAt: string;
}

export interface VoidPaymentResult {
  voidEvent: PaymentVoidEventView;
  billSummary: BillFinancialSummary;
}

export interface RefundView {
  id: string;
  tenantId: string;
  outletId: string;
  billId: string | null;
  paymentId: string | null;
  externalReceiptId: string | null;
  amountPaise: number;
  reason: string;
  authorizedByStaffId: string;
  idempotencyKey: string;
  recordedAt: string;
}

export interface RecordRefundInput {
  billId: string;
  paymentId: string;
  outletId: string;
  amountPaise: number;
  reason: string;
  idempotencyKey: string;
}

export interface RecordRefundResult {
  refund: RefundView;
  billSummary: BillFinancialSummary;
}

export interface ResolveExternalReceiptInput {
  externalReceiptId: string;
  outletId: string;
  amountPaise: number;
  reason: string;
  idempotencyKey: string;
}

export interface ResolveExternalReceiptResult {
  externalReceiptId: string;
  refundRecord: RefundView;
  resolutionEventId: string;
  totalRefundedPaise: number;
  remainingBalancePaise: number;
  receiptStatus: 'Unresolved' | 'Resolved';
}

// ── Phase 2E.4A-2 Policy A.1 Path B Replacement Order Types ────────────────

export interface ResolveExternalReceiptToOrderInput {
  externalReceiptId: string;
  orderId: string;
  outletId: string;
  idempotencyKey: string;
}

export interface ResolveExternalReceiptToOrderResult {
  externalReceiptId: string;
  orderId: string;
  billId: string;
  paymentId: string;
  allocatedAmountPaise: number;
  orderTotalPayablePaise: number;
  shortfallPaise: number;
  receiptStatus: 'Resolved';
  resolutionEventId: string;
  billSummary: BillFinancialSummary;
}

export interface CancelReplacementOrderInput {
  orderId: string;
  outletId: string;
  reason: string;
  idempotencyKey: string;
}

export interface CancelReplacementOrderResult {
  orderId: string;
  billId: string;
  refundStatus: 'Pending' | 'Confirmed';
  refundId: string;
  refundChannel: 'Cash' | 'Card' | 'UPI';
  refundAmountPaise: number;
  needsManagerResolution: boolean;
  orderStatus: 'AwaitingPayment' | 'Cancelled';
}

export interface ReverseSettledReplacementOrderRoute1Input {
  billId: string;
  paymentId: string;
  outletId: string;
  amountPaise: number;
  reason: string;
  customerPreference: string;
  idempotencyKey: string;
}

export interface ReverseSettledReplacementOrderRoute1Result {
  reversalId: string;
  originalReceiptId: string;
  reinstatedReceiptId: string;
  amountPaise: number;
  billId: string;
  paymentId: string;
  remainingEligiblePaise: number;
  billSummary: BillFinancialSummary;
}

export interface RefundSettledReplacementOrderRoute2Input {
  billId: string;
  paymentId: string;
  outletId: string;
  amountPaise: number;
  reason: string;
  idempotencyKey: string;
  physicalDisbursementRecorded?: boolean;
}

export interface Route2CaptureDetail {
  captureId: string;
  paymentMethod: 'Cash' | 'Card' | 'UPI';
  providerCaptureId: string | null;
  providerReference: string | null;
  amountPaise: number;
}

export interface RefundSettledReplacementOrderRoute2Result {
  refundRecordId: string;
  amountPaise: number;
  refundChannel: 'Cash' | 'Card' | 'UPI';
  status: 'Pending' | 'Confirmed' | 'Failed';
  remainingEligiblePaise: number;
  captures?: Route2CaptureDetail[];
  billSummary: BillFinancialSummary;
}

export interface ConfirmCashRefundDisbursementInput {
  refundId: string;
  outletId: string;
}

export interface ConfirmCashRefundDisbursementResult {
  refundRecordId: string;
  amountPaise: number;
  refundChannel: 'Cash';
  status: 'Confirmed';
  billSummary?: BillFinancialSummary;
}

export interface ExternalReceiptHistoryResult {
  receipt: any;
  resolutionEvents: any[];
  refunds: any[];
  reversals: any[];
  captures: any[];
  childReceipts?: any[];
}

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * Phase 2E.5 — Reconciliation, Reporting & Business-Day Close Types
 * Authority: PO-DIR-2E.5-CASH-DRAWER-MODEL-01 & PO-DIR-2E.5-IMPLEMENTATION-01
 * ─────────────────────────────────────────────────────────────────────────────
 */

export interface OpenCashDrawerShiftInput {
  outletId: string;
  drawerId?: string;
  openingFloatPaise: number;
  businessDate?: string; // YYYY-MM-DD (optional, defaults to calculated current business date)
}

export interface OpenCashDrawerShiftResult {
  shiftId: string;
  tenantId: string;
  outletId: string;
  drawerId: string;
  businessDate: string;
  openedByStaffId: string;
  openedAt: string;
  openingFloatPaise: number;
  status: 'Open';
}

export interface RecordCashDrawerMovementInput {
  outletId: string;
  shiftId: string;
  movementType: 'CASH_DROP' | 'CASH_PAYOUT' | 'CASH_ADDITION';
  amountPaise: number;
  reason: string;
  referenceId?: string;
}

export interface RecordCashDrawerMovementResult {
  movementId: string;
  shiftId: string;
  movementType: 'CASH_DROP' | 'CASH_PAYOUT' | 'CASH_ADDITION';
  amountPaise: number;
  staffId: string;
  reason: string;
  referenceId: string | null;
  recordedAt: string;
}

export interface CloseCashDrawerShiftInput {
  outletId: string;
  shiftId: string;
  physicalCashPaise: number;
  notes?: string;
  approverStaffId?: string;
  approvalNotes?: string;
  incidentNotes?: string;
}

export interface CloseCashDrawerShiftResult {
  shiftId: string;
  tenantId: string;
  outletId: string;
  drawerId: string;
  businessDate: string;
  openedByStaffId: string;
  openedAt: string;
  closedByStaffId: string;
  closedAt: string;
  openingFloatPaise: number;
  physicalCashPaise: number;
  expectedCashPaise: number;
  cashVariancePaise: number;
  warning?: string | null;
  status: 'Closed' | 'ClosedWithException';
  escalationStatus: 'None' | 'Pending' | 'Approved' | 'Rejected';
  escalationReason: string | null;
  approverStaffId: string | null;
  approvedAt: string | null;
  approvalNotes: string | null;
  incidentNotes: string | null;
}

export interface ApproveCashDrawerEscalationInput {
  outletId: string;
  shiftId: string;
  decision: 'Approved' | 'Rejected';
  notes: string;
}

export interface ApproveCashDrawerEscalationResult {
  shiftId: string;
  status: 'Closed' | 'ClosedWithException';
  escalationStatus: 'Approved' | 'Rejected';
  approverStaffId: string;
  approvedAt: string;
  approvalNotes: string;
  reviewAuditId?: string;
}

export interface FinancialEscalationNotificationItem {
  id: string;
  tenantId: string;
  outletId: string;
  shiftId: string;
  drawerId: string;
  alertType: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  variancePaise: number;
  incidentNotes?: string | null;
  recipientRole: string;
  recipientIdentity: string;
  status: 'Pending' | 'Sent' | 'Delivered' | 'Failed' | 'Acknowledged';
  deliveryStatus: 'Pending' | 'Sent' | 'Delivered' | 'Failed' | 'InAppOnly';
  acknowledgmentStatus: 'Unacknowledged' | 'Acknowledged';
  attemptCount: number;
  lastAttemptedAt?: string | null;
  failureReason?: string | null;
  acknowledgedByStaffId?: string | null;
  acknowledgedAt?: string | null;
  resolutionNotes?: string | null;
  idempotencyKey: string;
  createdAt: string;
  updatedAt: string;
}

export interface RetryFinancialEscalationNotificationInput {
  outletId: string;
  notificationId: string;
}

export interface RetryFinancialEscalationNotificationResult {
  id: string;
  shiftId: string;
  status: string;
  deliveryStatus: 'Pending' | 'Sent' | 'Delivered' | 'Failed' | 'InAppOnly';
  acknowledgmentStatus: 'Unacknowledged' | 'Acknowledged';
  attemptCount: number;
  lastAttemptedAt: string;
}

export interface AcknowledgeFinancialEscalationNotificationInput {
  outletId: string;
  notificationId: string;
  notes?: string;
}

export interface AcknowledgeFinancialEscalationNotificationResult {
  id: string;
  shiftId: string;
  status: string;
  deliveryStatus: 'Pending' | 'Sent' | 'Delivered' | 'Failed' | 'InAppOnly';
  acknowledgmentStatus: 'Unacknowledged' | 'Acknowledged';
  acknowledgedByStaffId: string;
  acknowledgedAt: string;
  resolutionNotes: string;
}

export interface CashDrawerEscalationReviewAuditItem {
  id: string;
  tenantId: string;
  outletId: string;
  shiftId: string;
  drawerId: string;
  closingStaffId: string;
  cashVariancePaise: number;
  decision: 'Approved' | 'Rejected';
  reviewerStaffId: string;
  remarks: string;
  notificationId?: string | null;
  reviewedAt: string;
  createdAt: string;
}


export interface CashDrawerMovementSummaryItem {
  movementType: 'CASH_DROP' | 'CASH_PAYOUT' | 'CASH_ADDITION';
  count: number;
  totalPaise: number;
}

export interface ActiveCashDrawerShiftResult {
  shift: {
    id: string;
    drawerId: string;
    businessDate: string;
    openedByStaffId: string;
    openedAt: string;
    openingFloatPaise: number;
    status: 'Open';
  };
  expectedCashPaise: number;
  cashTendersPaise: number;
  cashVoidsPaise: number;
  cashRefundsPaise: number;
  cashDropsPaise: number;
  cashPayoutsPaise: number;
  cashAdditionsPaise: number;
  movements: RecordCashDrawerMovementResult[];
}

export interface MethodTenderSummary {
  method: 'Cash' | 'Card' | 'UPI' | 'ExternalReceipt';
  intakePaise: number;
  voidsPaise: number;
  refundsPaise: number;
  reversalsPaise: number;
  netIntakePaise: number;
}

export interface PosDailyTenderSummaryResult {
  tenantId: string;
  outletId: string;
  businessDate: string;
  timezone: string;
  cutoffTime: string;
  tenders: MethodTenderSummary[];
  totalFreshIntakePaise: number; // Cash + Card + UPI (net)
  totalExternalReceiptAllocatedPaise: number; // Prior money allocated
  cashDrawerSummary: {
    totalOpeningFloatPaise: number;
    totalCashDropsPaise: number;
    totalCashPayoutsPaise: number;
    totalCashAdditionsPaise: number;
    totalPhysicalCashPaise: number;
    totalExpectedCashPaise: number;
    totalCashVariancePaise: number;
    shiftsCount: number;
    unclosedShiftsCount: number;
    shifts: any[];
  };
}

export interface VoidItemAudit {
  voidId: string;
  paymentId: string;
  billId: string;
  paymentMethod: string;
  amountPaise: number;
  referenceId: string | null;
  reason: string;
  voidedByStaffId: string;
  voidedAt: string;
}

export interface WriteOffItemAudit {
  billId: string;
  sessionId: string;
  grossLiabilityPaise: number;
  netPaidPaise: number;
  writtenOffDeficitPaise: number;
  reason: string;
  writtenOffByStaffId: string;
  writtenOffAt: string;
}

export interface RefundItemAudit {
  refundId: string;
  paymentId: string;
  billId: string;
  paymentMethod: string;
  amountPaise: number;
  reason: string;
  refundedByStaffId: string;
  refundedAt: string;
}

export interface CancellationItemAudit {
  orderId: string;
  dailyOrderNumber: number;
  totalPaise: number;
  reason: string;
  cancelledByStaffId: string;
  cancelledAt: string;
}

export interface VoidAndWriteOffAuditReportResult {
  tenantId: string;
  outletId: string;
  businessDate: string;
  voids: {
    items: VoidItemAudit[];
    totalCount: number;
    totalPaise: number;
  };
  writeOffs: {
    items: WriteOffItemAudit[];
    totalCount: number;
    totalPaise: number;
  };
  refunds: {
    items: RefundItemAudit[];
    totalCount: number;
    totalPaise: number;
  };
  cancellations: {
    items: CancellationItemAudit[];
    totalCount: number;
    totalPaise: number;
  };
}

export interface AgingBucket {
  label: '<24h' | '24-48h' | '48h-7d' | '>7d';
  count: number;
  totalPaise: number;
}

export interface UnallocatedReceiptItem {
  receiptId: string;
  receiptNumber: string;
  originalMethod: string;
  receivedAt: string;
  amountPaise: number;
  allocatedPaise: number;
  remainingPaise: number;
  ageHours: number;
}

export interface UnallocatedReceiptAgingReportResult {
  tenantId: string;
  outletId: string;
  generatedAt: string;
  buckets: AgingBucket[];
  totalUnallocatedCount: number;
  totalUnallocatedPaise: number;
  receipts: UnallocatedReceiptItem[];
}

export interface ExecuteBusinessDayCloseInput {
  outletId: string;
  businessDate: string;
  idempotencyKey: string;
  notes?: string;
  approverStaffId?: string;
  approvalNotes?: string;
}

export interface ExecuteBusinessDayCloseResult {
  closeRecordId: string;
  tenantId: string;
  outletId: string;
  businessDate: string;
  closedByStaffId: string;
  closedAt: string;
  cutoffTime: string;
  outletTimezone: string;
  tenderSummary: any;
  cashDrawerSummary: any;
  carriedForwardSessions: any[];
  carriedForwardBills: any[];
  exceptionsSummary: any[];
  status: 'Closed' | 'ClosedWithException';
  escalationStatus: 'None' | 'Pending' | 'Approved' | 'Rejected';
  approverStaffId: string | null;
  approvedAt: string | null;
  notes: string | null;
  idempotencyKey: string;
}

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * Phase 2F — Kitchen Display System (KDS), Station Routing & Fulfillment Types
 * Authority: PO-DIR-2F-IMPLEMENTATION-01
 * ─────────────────────────────────────────────────────────────────────────────
 */

export interface KitchenStationView {
  id: string;
  tenantId: string;
  outletId: string;
  stationCode: string;
  stationName: string;
  stationType: 'PREPARATION' | 'EXPEDITER';
  displayOrder: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface KitchenTicketItemView {
  id: string;
  tenantId: string;
  ticketId: string;
  orderLineId: string;
  itemName: string;
  notes: string | null;
  modifiersSnapshot?: OrderLineModifierSnapshotEntry[];
  status: 'New' | 'Preparing' | 'Ready' | 'HandedOver' | 'Cancelled';
  orderedQuantity: number;
  preparedQuantity: number;
  handedOverQuantity: number;
  cancelledQuantity: number;
  awaitingFulfillmentQuantity: number;
  createdAt: string;
  updatedAt: string;
}

export interface KitchenTicketView {
  id: string;
  tenantId: string;
  outletId: string;
  orderId: string;
  stationId: string;
  stationName?: string;
  stationCode?: string;
  ticketSequence: number;
  businessDate: string;
  status: 'New' | 'Preparing' | 'Ready' | 'HandedOver' | 'Cancelled';
  prepStartedAt: string | null;
  readyAt: string | null;
  handedOverAt: string | null;
  terminalAt: string | null;
  lastActorStaffId: string | null;
  isRush: boolean;
  screenLabel?: string | null;
  seatNumber?: string | null;
  fulfillmentMode?: string | null;
  assignedDeliveryStaffId?: string | null;
  deliveryAssignmentAcceptedAt?: string | null;
  items: KitchenTicketItemView[];
  createdAt: string;
  updatedAt: string;
}

export interface OutletDeliveryStaffMember {
  id: string;
  name: string;
  role: string;
  roles: string[];
}

export interface KitchenTicketEventView {
  id: string;
  tenantId: string;
  outletId: string;
  stationId: string;
  ticketId: string;
  stationSequence: number;
  eventType: string;
  fromStatus: string;
  toStatus: string;
  actorStaffId: string;
  notes: string | null;
  payload: any;
  createdAt: string;
}

export interface KitchenWasteRecordView {
  id: string;
  tenantId: string;
  outletId: string;
  orderId: string;
  ticketId: string;
  orderLineId: string;
  ticketItemId: string | null;
  wastedQuantity: number;
  wasteStage: 'PREPARING' | 'READY';
  wasteReasonCode: string;
  reportedByStaffId: string;
  approvedByStaffId: string | null;
  createdAt: string;
}

export interface KdsDeviceTokenView {
  id: string;
  tenantId: string;
  outletId: string;
  stationId: string | null;
  deviceName: string;
  revokedAt: string | null;
  lastSeenAt: string | null;
  createdAt: string;
}

export interface StaffOperatorCredentialView {
  id: string;
  tenantId: string;
  staffUserId: string;
  failedAttempts: number;
  lockedUntil: string | null;
  createdAt: string;
  updatedAt: string;
}





