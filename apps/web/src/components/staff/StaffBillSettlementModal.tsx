'use client';

import React, { useState, useEffect, useCallback, type FC } from 'react';
import type {
  ApiClient,
  StaffOrderResponse,
  StaffBillSummary,
  StaffBillPaymentRecord,
  StaffPaymentMethod,
} from '@asso/api-client';
import { formatPaiseINR } from '../../lib/customer-money';
import { ReceiptPrintModal } from '../shared/ReceiptPrintModal';

export interface StaffBillSettlementModalProps {
  apiClient: ApiClient;
  order: StaffOrderResponse;
  outletId: string;
  staffSessionToken: string;
  staffUserId?: string | undefined;
  canWriteOff?: boolean | undefined;
  onClose: () => void;
  onUpdated: () => void;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const StaffBillSettlementModal: FC<StaffBillSettlementModalProps> = ({
  apiClient,
  order,
  outletId,
  staffSessionToken,
  staffUserId,
  canWriteOff = false,
  onClose,
  onUpdated,
}) => {
  const billId = order.billId || '';
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [billSummary, setBillSummary] = useState<StaffBillSummary | null>(null);
  const [payments, setPayments] = useState<StaffBillPaymentRecord[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Payment form state
  const [paymentMethod, setPaymentMethod] = useState<'Cash' | 'Card' | 'UPI'>('Cash');
  const [amountRupees, setAmountRupees] = useState<string>('');
  const [referenceId, setReferenceId] = useState<string>('');
  const [upiVerified, setUpiVerified] = useState<boolean>(false);
  const [reviewPayment, setReviewPayment] = useState<boolean>(false);
  const [paymentIdempotencyKey, setPaymentIdempotencyKey] = useState<string>(() => crypto.randomUUID());

  // Settlement / Write-off / Turnover confirmation states
  const [confirmSettle, setConfirmSettle] = useState<boolean>(false);
  const [showWriteOff, setShowWriteOff] = useState<boolean>(false);
  const [writeOffReason, setWriteOffReason] = useState<string>('');
  const [approvalRequestId, setApprovalRequestId] = useState<string>('');
  const [confirmTurnover, setConfirmTurnover] = useState<boolean>(false);
  const [turnoverResult, setTurnoverResult] = useState<{
    newContextGeneration: number;
    closedSessionId: string | null;
    turnedOverAt: string;
  } | null>(null);
  const [showReceiptModal, setShowReceiptModal] = useState<boolean>(false);

  const loadBillDetails = useCallback(async () => {
    if (!billId) {
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      setErrorMsg(null);
      const res = await apiClient.listBillPayments(billId, outletId, staffSessionToken);
      setBillSummary(res.bill_summary);
      setPayments(res.payments);
      if (res.bill_summary.remainingBalancePaise > 0) {
        setAmountRupees((res.bill_summary.remainingBalancePaise / 100).toFixed(2));
      } else {
        setAmountRupees('0.00');
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load bill details.');
    } finally {
      setLoading(false);
    }
  }, [apiClient, billId, outletId, staffSessionToken]);

  useEffect(() => {
    void loadBillDetails();
  }, [loadBillDetails]);

  const parsedAmountPaise = Math.round(Number(amountRupees || '0') * 100);

  const validatePaymentForm = (): string | null => {
    if (!Number.isFinite(parsedAmountPaise) || parsedAmountPaise <= 0) {
      return 'Enter a positive payment amount.';
    }
    if (paymentMethod === 'Cash' && referenceId.trim().length > 0) {
      return 'Cash payments must not include an external reference ID.';
    }
    if ((paymentMethod === 'Card' || paymentMethod === 'UPI') && referenceId.trim().length === 0) {
      return `Reference ID is required for ${paymentMethod} payments.`;
    }
    if (paymentMethod === 'UPI') {
      if (!upiVerified) {
        return 'Confirm UPI soundbox/terminal verification before recording.';
      }
      if (!staffUserId || !UUID_REGEX.test(staffUserId)) {
        return 'Authenticated staff UUID is required to verify UPI payments.';
      }
    }
    return null;
  };

  const handleReviewPayment = () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    const err = validatePaymentForm();
    if (err) {
      setErrorMsg(err);
      return;
    }
    setReviewPayment(true);
  };

  const handleSubmitPayment = async () => {
    if (submitting || !billId) return;
    const err = validatePaymentForm();
    if (err) {
      setErrorMsg(err);
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const payload = {
        outlet_id: outletId,
        payment_method: paymentMethod as StaffPaymentMethod,
        amount_paise: parsedAmountPaise,
        reference_id: paymentMethod === 'Cash' ? null : referenceId.trim(),
        verified_by_staff_id: paymentMethod === 'UPI' ? staffUserId ?? null : null,
      };
      const res = await apiClient.recordBillPayment(
        billId,
        payload,
        paymentIdempotencyKey,
        staffSessionToken,
      );
      setBillSummary(res.bill_summary);
      setReviewPayment(false);
      setReferenceId('');
      setUpiVerified(false);
      setPaymentIdempotencyKey(crypto.randomUUID());
      setSuccessMsg(
        `Recorded ${paymentMethod} payment of ${formatPaiseINR(res.payment.amountPaise)}. Remaining balance: ${formatPaiseINR(res.bill_summary.remainingBalancePaise)}.`,
      );
      await loadBillDetails();
      onUpdated();
    } catch (errObj: unknown) {
      setErrorMsg(errObj instanceof Error ? errObj.message : 'Failed to record payment.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSettleBill = async () => {
    if (submitting || !billId) return;
    setSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await apiClient.settleBill(
        billId,
        { outlet_id: outletId },
        crypto.randomUUID(),
        staffSessionToken,
      );
      setBillSummary(res.bill_summary);
      setConfirmSettle(false);
      setSuccessMsg(`Bill settled cleanly at ${new Date(res.settled_at).toLocaleTimeString()}.`);
      await loadBillDetails();
      onUpdated();
    } catch (errObj: unknown) {
      setErrorMsg(errObj instanceof Error ? errObj.message : 'Failed to settle bill.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleWriteOff = async () => {
    if (submitting || !billId) return;
    if (writeOffReason.trim().length < 3) {
      setErrorMsg('Please enter a write-off reason (at least 3 characters).');
      return;
    }
    if (approvalRequestId.trim() && !UUID_REGEX.test(approvalRequestId.trim())) {
      setErrorMsg('Approval request ID must be a valid UUID if provided.');
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await apiClient.writeOffBill(
        billId,
        {
          outlet_id: outletId,
          reason: writeOffReason.trim(),
          approval_request_id: approvalRequestId.trim() || null,
        },
        crypto.randomUUID(),
        staffSessionToken,
      );
      setBillSummary(res.bill_summary);
      setShowWriteOff(false);
      setWriteOffReason('');
      setApprovalRequestId('');
      setSuccessMsg(
        `Bill written off (${formatPaiseINR(res.written_off_amount_paise)}). Reason: ${res.closure_reason}`,
      );
      await loadBillDetails();
      onUpdated();
    } catch (errObj: unknown) {
      setErrorMsg(errObj instanceof Error ? errObj.message : 'Failed to write off bill.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleTurnover = async () => {
    if (submitting) return;
    setSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await apiClient.turnoverServiceContext(
        order.serviceContext.id,
        { outlet_id: outletId },
        crypto.randomUUID(),
        staffSessionToken,
      );
      setTurnoverResult({
        newContextGeneration: res.new_context_generation,
        closedSessionId: res.closed_session_id,
        turnedOverAt: res.turned_over_at,
      });
      setConfirmTurnover(false);
      setSuccessMsg(
        `Table turned over (${res.label}). Context generation is now ${res.new_context_generation}.`,
      );
      onUpdated();
    } catch (errObj: unknown) {
      setErrorMsg(errObj instanceof Error ? errObj.message : 'Failed to turn over table.');
    } finally {
      setSubmitting(false);
    }
  };

  const isBillOpen = billSummary?.status === 'Open';
  const remainingPaise = billSummary?.remainingBalancePaise ?? order.remainingBalancePaise ?? order.totalPaise;
  const canSettle = Boolean(isBillOpen && remainingPaise <= 0);
  const isDineIn = order.serviceContext?.type === 'DineIn';
  const canTurnover = Boolean(isDineIn && billSummary?.status === 'Closed' && !turnoverResult);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Bill Payment & Settlement"
      data-testid="bill-settlement-modal"
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(15, 23, 42, 0.55)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 60,
        padding: '16px',
      }}
    >
      <div
        style={{
          backgroundColor: '#FFFFFF',
          borderRadius: '12px',
          width: '100%',
          maxWidth: '540px',
          maxHeight: '90vh',
          overflowY: 'auto',
          padding: '20px',
          boxShadow: '0 20px 25px -5px rgba(0,0,0,0.15)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 700, color: '#0F172A' }}>
              Bill &amp; Settlement {order.dailyOrderNumber || ''}
            </h3>
            <div style={{ fontSize: '12px', color: '#64748B', marginTop: '2px' }}>
              {order.serviceContext.label} ({order.serviceContext.type})
            </div>
          </div>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            {billId && (
              <button
                type="button"
                data-testid="staff-view-receipt-btn"
                onClick={() => setShowReceiptModal(true)}
                style={{
                  border: '1px solid #0F172A',
                  backgroundColor: '#0F172A',
                  color: '#FFFFFF',
                  borderRadius: '6px',
                  padding: '6px 10px',
                  fontSize: '12px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                View / Print Receipt
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              style={{
                border: '1px solid #CBD5E1',
                backgroundColor: '#FFFFFF',
                borderRadius: '6px',
                padding: '6px 10px',
                fontSize: '12px',
                cursor: 'pointer',
              }}
            >
              Close
            </button>
          </div>
        </div>

        {errorMsg && (
          <div
            data-testid="settlement-error-banner"
            style={{
              backgroundColor: '#FEF2F2',
              border: '1px solid #FECACA',
              color: '#991B1B',
              padding: '10px 12px',
              borderRadius: '8px',
              marginBottom: '12px',
              fontSize: '13px',
            }}
          >
            {errorMsg}
          </div>
        )}

        {successMsg && (
          <div
            data-testid="settlement-success-banner"
            style={{
              backgroundColor: '#ECFDF5',
              border: '1px solid #A7F3D0',
              color: '#065F46',
              padding: '10px 12px',
              borderRadius: '8px',
              marginBottom: '12px',
              fontSize: '13px',
            }}
          >
            {successMsg}
          </div>
        )}

        {loading ? (
          <div style={{ padding: '24px', textAlign: 'center', color: '#64748B', fontSize: '14px' }}>
            Loading bill summary &amp; payments...
          </div>
        ) : !billId || !billSummary ? (
          <div style={{ padding: '16px', color: '#64748B', fontSize: '13px' }}>
            No bill is attached to this order yet.
          </div>
        ) : (
          <>
            {/* Summary Strip */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, 1fr)',
                gap: '8px',
                backgroundColor: '#F8FAFC',
                border: '1px solid #E2E8F0',
                borderRadius: '8px',
                padding: '12px',
                marginBottom: '16px',
              }}
            >
              <div>
                <div style={{ fontSize: '11px', color: '#64748B' }}>Bill Total</div>
                <div style={{ fontSize: '15px', fontWeight: 700, color: '#0F172A' }}>
                  {formatPaiseINR(billSummary.totalPaise)}
                </div>
              </div>
              <div>
                <div style={{ fontSize: '11px', color: '#64748B' }}>Net Paid</div>
                <div style={{ fontSize: '15px', fontWeight: 700, color: '#059669' }}>
                  {formatPaiseINR(billSummary.netValidPaymentsPaise)}
                </div>
              </div>
              <div>
                <div style={{ fontSize: '11px', color: '#64748B' }}>Balance Due</div>
                <div
                  data-testid="bill-remaining-balance"
                  style={{ fontSize: '15px', fontWeight: 800, color: remainingPaise > 0 ? '#DC2626' : '#059669' }}
                >
                  {formatPaiseINR(remainingPaise)}
                </div>
              </div>
              <div style={{ gridColumn: 'span 3', fontSize: '12px', color: '#475569', paddingTop: '4px', borderTop: '1px solid #E2E8F0' }}>
                Bill Status: <strong>{billSummary.status}</strong>
                {billSummary.closureKind ? ` (${billSummary.closureKind})` : ''} · Payment Status:{' '}
                <strong>{billSummary.paymentStatus}</strong>
              </div>
            </div>

            {/* Payment History */}
            <div style={{ marginBottom: '16px' }}>
              <div style={{ fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
                Recorded Payments ({payments.length})
              </div>
              {payments.length === 0 ? (
                <div style={{ fontSize: '12px', color: '#64748B' }}>No payments recorded yet.</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  {payments.map((p) => (
                    <div
                      key={p.id}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: '12px',
                        padding: '6px 10px',
                        backgroundColor: '#F8FAFC',
                        borderRadius: '6px',
                        border: '1px solid #E2E8F0',
                      }}
                    >
                      <span>
                        <strong>{p.paymentMethod}</strong>
                        {p.referenceId ? ` · ${p.referenceId}` : ''} ({p.status})
                      </span>
                      <span style={{ fontWeight: 700 }}>{formatPaiseINR(p.amountPaise)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Section A: Record Payment */}
            {isBillOpen && remainingPaise > 0 && (
              <div
                style={{
                  border: '1px solid #E2E8F0',
                  borderRadius: '8px',
                  padding: '12px',
                  marginBottom: '14px',
                }}
              >
                <div style={{ fontSize: '14px', fontWeight: 700, color: '#0F172A', marginBottom: '10px' }}>
                  Record Payment
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '10px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
                      Method
                    </label>
                    <select
                      aria-label="Payment Method"
                      data-testid="payment-method-select"
                      value={paymentMethod}
                      onChange={(e) => {
                        setPaymentMethod(e.target.value as 'Cash' | 'Card' | 'UPI');
                        setReviewPayment(false);
                        setPaymentIdempotencyKey(crypto.randomUUID());
                      }}
                      disabled={submitting}
                      style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #CBD5E1' }}
                    >
                      <option value="Cash">Cash</option>
                      <option value="Card">Card</option>
                      <option value="UPI">UPI</option>
                    </select>
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
                      Amount (INR)
                    </label>
                    <input
                      aria-label="Payment Amount INR"
                      data-testid="payment-amount-input"
                      type="number"
                      step="0.01"
                      min="0.01"
                      value={amountRupees}
                      onChange={(e) => {
                        setAmountRupees(e.target.value);
                        setReviewPayment(false);
                        setPaymentIdempotencyKey(crypto.randomUUID());
                      }}
                      disabled={submitting}
                      style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #CBD5E1', boxSizing: 'border-box' }}
                    />
                  </div>
                </div>

                {paymentMethod !== 'Cash' && (
                  <div style={{ marginBottom: '10px' }}>
                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
                      {paymentMethod} Reference ID *
                    </label>
                    <input
                      aria-label="Payment Reference ID"
                      data-testid="payment-reference-input"
                      type="text"
                      placeholder={paymentMethod === 'UPI' ? 'e.g. UTR123456789' : 'e.g. AUTH-987654'}
                      value={referenceId}
                      onChange={(e) => {
                        setReferenceId(e.target.value);
                        setReviewPayment(false);
                        setPaymentIdempotencyKey(crypto.randomUUID());
                      }}
                      disabled={submitting}
                      style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #CBD5E1', boxSizing: 'border-box' }}
                    />
                  </div>
                )}

                {paymentMethod === 'UPI' && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', marginBottom: '10px', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      data-testid="upi-verified-checkbox"
                      checked={upiVerified}
                      onChange={(e) => {
                        setUpiVerified(e.target.checked);
                        setReviewPayment(false);
                      }}
                      disabled={submitting}
                    />
                    Verified receipt on UPI soundbox / terminal
                  </label>
                )}

                {!reviewPayment ? (
                  <button
                    type="button"
                    data-testid="review-payment-btn"
                    onClick={handleReviewPayment}
                    disabled={submitting}
                    style={{
                      backgroundColor: '#2563EB',
                      color: '#FFFFFF',
                      border: 'none',
                      borderRadius: '6px',
                      padding: '8px 14px',
                      fontSize: '13px',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Review Payment
                  </button>
                ) : (
                  <div
                    data-testid="payment-review-box"
                    style={{
                      backgroundColor: '#EFF6FF',
                      border: '1px solid #BFDBFE',
                      borderRadius: '6px',
                      padding: '10px',
                    }}
                  >
                    <div style={{ fontSize: '12px', color: '#1E3A8A', marginBottom: '8px' }}>
                      Confirm recording <strong>{paymentMethod}</strong> payment of{' '}
                      <strong>{formatPaiseINR(parsedAmountPaise)}</strong>
                      {paymentMethod !== 'Cash' ? ` (Ref: ${referenceId.trim()})` : ''}?
                    </div>
                    <div style={{ display: 'flex', gap: '8px' }}>
                      <button
                        type="button"
                        onClick={() => { setReviewPayment(false); }}
                        disabled={submitting}
                        style={{
                          backgroundColor: '#FFFFFF',
                          border: '1px solid #CBD5E1',
                          borderRadius: '6px',
                          padding: '6px 12px',
                          fontSize: '12px',
                          cursor: 'pointer',
                        }}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        data-testid="confirm-record-payment-btn"
                        onClick={() => void handleSubmitPayment()}
                        disabled={submitting}
                        style={{
                          backgroundColor: '#059669',
                          color: '#FFFFFF',
                          border: 'none',
                          borderRadius: '6px',
                          padding: '6px 14px',
                          fontSize: '12px',
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        {submitting ? 'Recording...' : 'Confirm & Record Payment'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Section B: Settle Bill */}
            {isBillOpen && (
              <div
                style={{
                  border: '1px solid #E2E8F0',
                  borderRadius: '8px',
                  padding: '12px',
                  marginBottom: '14px',
                }}
              >
                <div style={{ fontSize: '14px', fontWeight: 700, color: '#0F172A', marginBottom: '6px' }}>
                  Settle Bill
                </div>
                {!canSettle ? (
                  <div style={{ fontSize: '12px', color: '#64748B' }}>
                    Collect remaining balance of {formatPaiseINR(remainingPaise)} before settling this bill.
                  </div>
                ) : !confirmSettle ? (
                  <button
                    type="button"
                    data-testid="settle-bill-btn"
                    onClick={() => { setConfirmSettle(true); }}
                    disabled={submitting}
                    style={{
                      backgroundColor: '#059669',
                      color: '#FFFFFF',
                      border: 'none',
                      borderRadius: '6px',
                      padding: '8px 14px',
                      fontSize: '13px',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Settle Bill
                  </button>
                ) : (
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                    <button
                      type="button"
                      data-testid="confirm-settle-bill-btn"
                      onClick={() => void handleSettleBill()}
                      disabled={submitting}
                      style={{
                        backgroundColor: '#059669',
                        color: '#FFFFFF',
                        border: 'none',
                        borderRadius: '6px',
                        padding: '8px 14px',
                        fontSize: '12px',
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      {submitting ? 'Settling...' : 'Confirm Settle Bill'}
                    </button>
                    <button
                      type="button"
                      onClick={() => { setConfirmSettle(false); }}
                      disabled={submitting}
                      style={{
                        backgroundColor: '#FFFFFF',
                        border: '1px solid #CBD5E1',
                        borderRadius: '6px',
                        padding: '8px 12px',
                        fontSize: '12px',
                        cursor: 'pointer',
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Section C: Write-Off Bill (Manager / BusinessOwner only) */}
            {isBillOpen && canWriteOff && (
              <div
                style={{
                  border: '1px solid #FECACA',
                  backgroundColor: '#FFF5F5',
                  borderRadius: '8px',
                  padding: '12px',
                  marginBottom: '14px',
                }}
              >
                <div style={{ fontSize: '14px', fontWeight: 700, color: '#991B1B', marginBottom: '6px' }}>
                  Manager Write-Off (Walkout)
                </div>
                {!showWriteOff ? (
                  <button
                    type="button"
                    data-testid="open-writeoff-btn"
                    onClick={() => { setShowWriteOff(true); }}
                    disabled={submitting}
                    style={{
                      backgroundColor: '#DC2626',
                      color: '#FFFFFF',
                      border: 'none',
                      borderRadius: '6px',
                      padding: '7px 12px',
                      fontSize: '12px',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Write Off Unpaid Bill
                  </button>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <input
                      aria-label="Write-off Reason"
                      data-testid="writeoff-reason-input"
                      type="text"
                      placeholder="Mandatory write-off reason *"
                      value={writeOffReason}
                      onChange={(e) => { setWriteOffReason(e.target.value); }}
                      disabled={submitting}
                      style={{ padding: '8px', borderRadius: '6px', border: '1px solid #FECACA' }}
                    />
                    <input
                      aria-label="Approval Request ID"
                      data-testid="writeoff-approval-input"
                      type="text"
                      placeholder="Approval Request UUID (if policy requires)"
                      value={approvalRequestId}
                      onChange={(e) => { setApprovalRequestId(e.target.value); }}
                      disabled={submitting}
                      style={{ padding: '8px', borderRadius: '6px', border: '1px solid #FECACA' }}
                    />
                    <div style={{ display: 'flex', gap: '8px' }}>
                      <button
                        type="button"
                        data-testid="confirm-writeoff-btn"
                        onClick={() => void handleWriteOff()}
                        disabled={submitting}
                        style={{
                          backgroundColor: '#DC2626',
                          color: '#FFFFFF',
                          border: 'none',
                          borderRadius: '6px',
                          padding: '7px 12px',
                          fontSize: '12px',
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        {submitting ? 'Writing Off...' : 'Confirm Write-Off'}
                      </button>
                      <button
                        type="button"
                        onClick={() => { setShowWriteOff(false); }}
                        disabled={submitting}
                        style={{
                          backgroundColor: '#FFFFFF',
                          border: '1px solid #CBD5E1',
                          borderRadius: '6px',
                          padding: '7px 12px',
                          fontSize: '12px',
                          cursor: 'pointer',
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Section D: Table Turnover */}
            {isDineIn && (
              <div
                style={{
                  border: '1px solid #E2E8F0',
                  borderRadius: '8px',
                  padding: '12px',
                }}
              >
                <div style={{ fontSize: '14px', fontWeight: 700, color: '#0F172A', marginBottom: '6px' }}>
                  Table Turnover ({order.serviceContext.label})
                </div>
                {turnoverResult ? (
                  <div data-testid="turnover-success-details" style={{ fontSize: '12px', color: '#065F46' }}>
                    Turned over cleanly · New context generation: <strong>{turnoverResult.newContextGeneration}</strong>
                  </div>
                ) : !canTurnover ? (
                  <div data-testid="turnover-precondition-msg" style={{ fontSize: '12px', color: '#64748B' }}>
                    Turnover unavailable while bill is Open. Settle or write off the bill first.
                  </div>
                ) : !confirmTurnover ? (
                  <button
                    type="button"
                    data-testid="turnover-table-btn"
                    onClick={() => { setConfirmTurnover(true); }}
                    disabled={submitting}
                    style={{
                      backgroundColor: '#0F172A',
                      color: '#FFFFFF',
                      border: 'none',
                      borderRadius: '6px',
                      padding: '8px 14px',
                      fontSize: '13px',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Turn Over Table
                  </button>
                ) : (
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                    <button
                      type="button"
                      data-testid="confirm-turnover-btn"
                      onClick={() => void handleTurnover()}
                      disabled={submitting}
                      style={{
                        backgroundColor: '#0F172A',
                        color: '#FFFFFF',
                        border: 'none',
                        borderRadius: '6px',
                        padding: '8px 14px',
                        fontSize: '12px',
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      {submitting ? 'Turning Over...' : 'Confirm Table Turnover'}
                    </button>
                    <button
                      type="button"
                      onClick={() => { setConfirmTurnover(false); }}
                      disabled={submitting}
                      style={{
                        backgroundColor: '#FFFFFF',
                        border: '1px solid #CBD5E1',
                        borderRadius: '6px',
                        padding: '8px 12px',
                        fontSize: '12px',
                        cursor: 'pointer',
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {showReceiptModal && billId && (
        <ReceiptPrintModal
          apiClient={apiClient}
          mode="staff"
          billId={billId}
          outletId={outletId}
          staffSessionToken={staffSessionToken}
          onClose={() => setShowReceiptModal(false)}
        />
      )}
    </div>
  );
};
