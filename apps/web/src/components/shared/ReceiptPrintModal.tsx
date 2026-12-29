'use client';

import React, { useState, useEffect, useCallback, type FC } from 'react';
import type { ApiClient, BillReceiptResponse } from '@asso/api-client';
import { formatPaiseINR } from '../../lib/customer-money';

export interface ReceiptPrintModalProps {
  apiClient: ApiClient;
  mode: 'staff' | 'customer';
  billId?: string;
  outletId?: string;
  staffSessionToken?: string;
  orderId?: string;
  trackingToken?: string;
  onClose: () => void;
}

function getStatusBadgeStyle(receipt: BillReceiptResponse): {
  label: string;
  bg: string;
  color: string;
  border: string;
} {
  if (receipt.closure_kind === 'WrittenOff') {
    return { label: 'Closed — Written Off', bg: '#F1F5F9', color: '#334155', border: '#CBD5E1' };
  }
  if (receipt.is_closed && receipt.closure_kind === 'Settled') {
    return { label: 'Settled in Full', bg: '#ECFDF5', color: '#047857', border: '#A7F3D0' };
  }
  if (receipt.derived_status === 'Paid') {
    return { label: 'Paid (Open Bill)', bg: '#ECFDF5', color: '#047857', border: '#A7F3D0' };
  }
  if (receipt.derived_status === 'PartiallyPaid') {
    return { label: 'Partially Paid — Balance Due', bg: '#FFFBEB', color: '#B45309', border: '#FDE68A' };
  }
  if (receipt.derived_status === 'CreditDue') {
    return { label: 'Overpaid — Credit Due', bg: '#FAF5FF', color: '#6B21A8', border: '#D8B4FE' };
  }
  if (receipt.derived_status === 'ZeroDue') {
    return { label: 'Zero Balance Due', bg: '#EFF6FF', color: '#1D4ED8', border: '#BFDBFE' };
  }
  return { label: 'Unpaid — Balance Due', bg: '#FEF2F2', color: '#B91C1C', border: '#FECACA' };
}

export const ReceiptPrintModal: FC<ReceiptPrintModalProps> = ({
  apiClient,
  mode,
  billId,
  outletId,
  staffSessionToken,
  orderId,
  trackingToken,
  onClose,
}) => {
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<BillReceiptResponse | null>(null);
  const [printFormat, setPrintFormat] = useState<'thermal' | 'a4'>('a4');

  const loadReceipt = useCallback(async () => {
    try {
      setLoading(true);
      setErrorMsg(null);
      if (mode === 'staff') {
        if (!billId || !outletId) {
          throw new Error('Bill ID and Outlet ID are required to load the receipt.');
        }
        const data = await apiClient.getStaffBillReceipt(billId, outletId, staffSessionToken);
        setReceipt(data);
      } else {
        if (!orderId) {
          throw new Error('Order ID is required to load the receipt.');
        }
        const data = await apiClient.getCustomerOrderReceipt(orderId, trackingToken);
        setReceipt(data);
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load receipt.');
    } finally {
      setLoading(false);
    }
  }, [apiClient, billId, mode, orderId, outletId, staffSessionToken, trackingToken]);

  useEffect(() => {
    void loadReceipt();
  }, [loadReceipt]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const badge = receipt ? getStatusBadgeStyle(receipt) : null;
  const destinationLabel = receipt
    ? receipt.destination.screen_label && receipt.destination.seat_number
      ? `${receipt.destination.screen_label} • Seat ${receipt.destination.seat_number}`
      : receipt.destination.context_label
        ? `${receipt.destination.context_label}${receipt.destination.fulfillment_mode ? ` (${receipt.destination.fulfillment_mode})` : ''}`
        : receipt.destination.fulfillment_mode || 'Standard Order'
    : '';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="asso-receipt-modal-title"
      data-testid="receipt-print-modal"
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(15, 23, 42, 0.65)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
        zIndex: 1100,
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <style>{`
        @media print {
          body * {
            visibility: hidden !important;
          }
          #asso-receipt-print-sheet,
          #asso-receipt-print-sheet * {
            visibility: visible !important;
          }
          #asso-receipt-print-sheet {
            position: absolute !important;
            left: 0 !important;
            top: 0 !important;
            width: ${printFormat === 'thermal' ? '80mm' : '100%'} !important;
            max-width: ${printFormat === 'thermal' ? '80mm' : '720px'} !important;
            margin: 0 auto !important;
            padding: ${printFormat === 'thermal' ? '8px' : '20px'} !important;
            box-shadow: none !important;
            border: none !important;
            background: #FFFFFF !important;
          }
          .asso-receipt-no-print {
            display: none !important;
          }
        }
      `}</style>

      <div
        style={{
          backgroundColor: '#FFFFFF',
          borderRadius: '16px',
          width: '100%',
          maxWidth: printFormat === 'thermal' ? '400px' : '640px',
          maxHeight: '90vh',
          overflowY: 'auto',
          boxShadow: '0 20px 44px rgba(15, 23, 42, 0.25)',
          border: '1px solid #E2E8F0',
        }}
      >
        {/* Modal Toolbar (Hidden in Print) */}
        <div
          className="asso-receipt-no-print"
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '8px',
            padding: '14px 18px',
            borderBottom: '1px solid #E2E8F0',
            backgroundColor: '#F8FAFC',
          }}
        >
          <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
            <button
              type="button"
              data-testid="receipt-format-a4"
              onClick={() => setPrintFormat('a4')}
              style={{
                padding: '6px 10px',
                borderRadius: '6px',
                border: '1px solid #CBD5E1',
                backgroundColor: printFormat === 'a4' ? '#0F172A' : '#FFFFFF',
                color: printFormat === 'a4' ? '#FFFFFF' : '#334155',
                fontSize: '12px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              A4 Preview
            </button>
            <button
              type="button"
              data-testid="receipt-format-thermal"
              onClick={() => setPrintFormat('thermal')}
              style={{
                padding: '6px 10px',
                borderRadius: '6px',
                border: '1px solid #CBD5E1',
                backgroundColor: printFormat === 'thermal' ? '#0F172A' : '#FFFFFF',
                color: printFormat === 'thermal' ? '#FFFFFF' : '#334155',
                fontSize: '12px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              80mm Thermal
            </button>
          </div>

          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            {receipt && (
              <button
                type="button"
                data-testid="receipt-print-btn"
                onClick={() => window.print()}
                style={{
                  padding: '6px 12px',
                  borderRadius: '6px',
                  border: 'none',
                  backgroundColor: '#2563EB',
                  color: '#FFFFFF',
                  fontSize: '12px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Print Receipt
              </button>
            )}
            <button
              type="button"
              data-testid="receipt-close-btn"
              onClick={onClose}
              aria-label="Close receipt"
              style={{
                padding: '6px 10px',
                borderRadius: '6px',
                border: '1px solid #CBD5E1',
                backgroundColor: '#FFFFFF',
                color: '#334155',
                fontSize: '12px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Close
            </button>
          </div>
        </div>

        {/* Receipt Body */}
        <div style={{ padding: '20px' }}>
          {loading ? (
            <div style={{ padding: '36px 16px', textAlign: 'center', color: '#64748B', fontSize: '14px' }}>
              Loading receipt...
            </div>
          ) : errorMsg ? (
            <div
              role="alert"
              style={{
                padding: '20px',
                borderRadius: '12px',
                backgroundColor: '#FEF2F2',
                border: '1px solid #FECACA',
                textAlign: 'center',
              }}
            >
              <div style={{ fontSize: '14px', fontWeight: 700, color: '#991B1B', marginBottom: '6px' }}>
                Unable to load receipt
              </div>
              <div style={{ fontSize: '13px', color: '#7F1D1D', marginBottom: '12px' }}>{errorMsg}</div>
              <button
                type="button"
                onClick={() => void loadReceipt()}
                style={{
                  padding: '8px 14px',
                  borderRadius: '8px',
                  border: 'none',
                  backgroundColor: '#0F172A',
                  color: '#FFFFFF',
                  fontSize: '12px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Retry
              </button>
            </div>
          ) : !receipt ? (
            <div style={{ padding: '36px 16px', textAlign: 'center', color: '#64748B', fontSize: '14px' }}>
              No receipt data available.
            </div>
          ) : (
            <div
              id="asso-receipt-print-sheet"
              data-testid="receipt-print-sheet"
              style={{
                margin: '0 auto',
                maxWidth: printFormat === 'thermal' ? '340px' : '100%',
                fontFamily: printFormat === 'thermal' ? 'ui-monospace, SFMono-Regular, Menlo, monospace' : 'inherit',
                fontSize: printFormat === 'thermal' ? '12px' : '13px',
                color: '#0F172A',
              }}
            >
              {/* Header & Title */}
              <div style={{ textAlign: 'center', borderBottom: '1px dashed #CBD5E1', paddingBottom: '12px', marginBottom: '12px' }}>
                <div style={{ fontSize: '16px', fontWeight: 800 }}>{receipt.business_name}</div>
                <div style={{ fontSize: '12px', color: '#475569', marginTop: '2px' }}>{receipt.outlet_name}</div>
                <h2
                  id="asso-receipt-modal-title"
                  style={{
                    margin: '10px 0 4px 0',
                    fontSize: '14px',
                    fontWeight: 800,
                    letterSpacing: '0.04em',
                  }}
                >
                  ORDER &amp; PAYMENT RECEIPT
                </h2>
                <div style={{ fontSize: '11px', color: '#64748B' }}>
                  Order &amp; Payment Summary (Not a Statutory GST Tax Invoice)
                </div>
              </div>

              {/* Metadata */}
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px',
                  fontSize: '12px',
                  borderBottom: '1px dashed #CBD5E1',
                  paddingBottom: '10px',
                  marginBottom: '12px',
                }}
              >
                {receipt.daily_order_number && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                    <span style={{ color: '#64748B' }}>Order No.</span>
                    <strong>{receipt.daily_order_number}</strong>
                  </div>
                )}
                {receipt.order_id && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                    <span style={{ color: '#64748B' }}>Order Ref</span>
                    <span style={{ fontFamily: 'monospace', wordBreak: 'break-all' }}>{receipt.order_id}</span>
                  </div>
                )}
                {receipt.bill_id && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                    <span style={{ color: '#64748B' }}>Bill Ref</span>
                    <span style={{ fontFamily: 'monospace', wordBreak: 'break-all' }}>{receipt.bill_id}</span>
                  </div>
                )}
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                  <span style={{ color: '#64748B' }}>Destination</span>
                  <strong>{destinationLabel}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                  <span style={{ color: '#64748B' }}>Issued At</span>
                  <span>{new Date(receipt.receipt_timestamp).toLocaleString()}</span>
                </div>
                {badge && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '4px' }}>
                    <span style={{ color: '#64748B' }}>Status</span>
                    <span
                      data-testid="receipt-status-badge"
                      style={{
                        padding: '2px 8px',
                        borderRadius: '999px',
                        fontSize: '11px',
                        fontWeight: 700,
                        backgroundColor: badge.bg,
                        color: badge.color,
                        border: `1px solid ${badge.border}`,
                      }}
                    >
                      {badge.label}
                    </span>
                  </div>
                )}
              </div>

              {/* Items */}
              <div style={{ borderBottom: '1px dashed #CBD5E1', paddingBottom: '10px', marginBottom: '12px' }}>
                <div style={{ fontWeight: 700, marginBottom: '6px', fontSize: '12px', textTransform: 'uppercase', color: '#475569' }}>
                  Items
                </div>
                {receipt.items.length === 0 ? (
                  <div style={{ color: '#64748B', fontSize: '12px' }}>No items recorded.</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {receipt.items.map((item, idx) => (
                      <div key={`${item.item_id}-${idx}`}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', fontWeight: 600 }}>
                          <span>
                            {item.quantity} × {item.item_name}
                          </span>
                          <span>{formatPaiseINR(item.line_subtotal_paise)}</span>
                        </div>
                        {Array.isArray(item.modifiers) &&
                          item.modifiers.map((grp, gIdx) => (
                            <div key={gIdx} style={{ paddingLeft: '12px', fontSize: '11px', color: '#475569' }}>
                              {(grp.options || []).map((opt, oIdx) => (
                                <div key={oIdx}>
                                  + {opt.name}
                                  {(opt.quantity ?? 1) > 1 ? ` ×${opt.quantity}` : ''}
                                  {(opt.price_delta_paise ?? 0) > 0
                                    ? ` (${formatPaiseINR(opt.price_delta_paise ?? 0)})`
                                    : ''}
                                </div>
                              ))}
                            </div>
                          ))}
                        {item.notes && (
                          <div style={{ paddingLeft: '12px', fontSize: '11px', color: '#64748B' }}>
                            Note: {item.notes}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Totals */}
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px',
                  borderBottom: '1px dashed #CBD5E1',
                  paddingBottom: '10px',
                  marginBottom: '12px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: '#475569' }}>Subtotal</span>
                  <span>{formatPaiseINR(receipt.subtotal_paise)}</span>
                </div>
                {receipt.round_off_paise !== 0 && (
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: '#475569' }}>System Round-Off</span>
                    <span>{formatPaiseINR(receipt.round_off_paise)}</span>
                  </div>
                )}
                {receipt.adjustments.map((adj) => (
                  <div key={adj.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px' }}>
                    <span style={{ color: '#475569' }}>{adj.adjustment_type}</span>
                    <span>{formatPaiseINR(adj.amount_paise)}</span>
                  </div>
                ))}
                <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 800, fontSize: '15px', paddingTop: '4px' }}>
                  <span>Total Payable (T)</span>
                  <span data-testid="receipt-total-payable">{formatPaiseINR(receipt.total_payable_paise)}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', color: '#047857', fontWeight: 700 }}>
                  <span>Net Paid (N)</span>
                  <span data-testid="receipt-net-paid">{formatPaiseINR(receipt.net_valid_paise)}</span>
                </div>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    color: receipt.remaining_balance_paise > 0 ? '#B91C1C' : '#475569',
                    fontWeight: 700,
                  }}
                >
                  <span>Remaining Balance</span>
                  <span data-testid="receipt-remaining-balance">{formatPaiseINR(receipt.remaining_balance_paise)}</span>
                </div>
              </div>

              {/* Payment Breakdown */}
              <div>
                <div style={{ fontWeight: 700, marginBottom: '6px', fontSize: '12px', textTransform: 'uppercase', color: '#475569' }}>
                  Payments
                </div>
                {receipt.payments.length === 0 ? (
                  <div style={{ color: '#64748B', fontSize: '12px' }}>No payments recorded yet.</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    {receipt.payments.map((p) => (
                      <div
                        key={p.id}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          gap: '8px',
                          fontSize: '12px',
                          textDecoration: p.is_voided ? 'line-through' : 'none',
                          color: p.is_voided ? '#94A3B8' : '#0F172A',
                        }}
                      >
                        <div>
                          <strong>{p.payment_method}</strong>
                          {p.reference_id ? ` • Ref: ${p.reference_id}` : ''}
                          {p.is_voided ? ' (Voided)' : ''}
                          <div style={{ fontSize: '11px', color: '#64748B' }}>
                            {new Date(p.recorded_at).toLocaleString()}
                          </div>
                        </div>
                        <span style={{ fontWeight: 700 }}>{formatPaiseINR(p.amount_paise)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
