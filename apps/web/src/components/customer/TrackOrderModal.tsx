'use client';

/**
 * apps/web/src/components/customer/TrackOrderModal.tsx
 *
 * Customer Track My Order Lookup Modal & Recent Order Convenience Dialog.
 * Authority: Customer UI Track My Order Specification, AGENTS.md §2.1, §4, §8
 *
 * Security Invariants:
 * - Full unguessable Order ID (UUIDv4) serves as the bearer capability token for customer order status.
 * - Sequential daily order numbers (e.g. #005) are strictly prohibited from authenticating tracking lookups to prevent enumeration attacks.
 * - Never logs private tracking tokens to console or analytics.
 * - Enforces session isolation: recent orders from different QR sessions are not leaked.
 */

import { useRouter } from 'next/navigation';
import { useEffect, useState, type FC, type FormEvent } from 'react';

import { useCustomerSession } from '../../context/CustomerSessionContext';
import {
  loadRecentOrder,
  saveRecentOrder,
  type StoredOrderTrackingRecord,
} from '../../lib/customer-api';

export interface TrackOrderModalProps {
  open: boolean;
  onClose: () => void;
  currentQrToken?: string;
}

export const TrackOrderModal: FC<TrackOrderModalProps> = ({
  open,
  onClose,
  currentQrToken,
}) => {
  const router = useRouter();
  const { apiClient } = useCustomerSession();

  const [recentOrder, setRecentOrder] = useState<StoredOrderTrackingRecord | null>(null);
  const [showManualForm, setShowManualForm] = useState<boolean>(false);

  const [orderIdInput, setOrderIdInput] = useState<string>('');
  const [trackingCodeInput, setTrackingCodeInput] = useState<string>('');
  const [validating, setValidating] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setErrorMsg(null);
      setValidating(false);
      return;
    }
    const recent = loadRecentOrder(currentQrToken);
    setRecentOrder(recent);
    setShowManualForm(!recent);
  }, [open, currentQrToken]);

  if (!open) return null;

  const navigateToTracking = (orderId: string) => {
    onClose();
    router.push(`/customer/orders/${encodeURIComponent(orderId)}/track`);
  };

  const handleTrackRecent = () => {
    if (recentOrder) {
      navigateToTracking(recentOrder.orderId);
    }
  };

  const handleManualLookupSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const trimmedOrderId = orderIdInput.trim();
    const trimmedTrackingCode = trackingCodeInput.trim();

    if (!trimmedOrderId) {
      setErrorMsg('Please enter your Order ID.');
      return;
    }

    if (trimmedOrderId.startsWith('#') || /^\d+$/.test(trimmedOrderId)) {
      setErrorMsg(
        'Please enter your full Order ID (e.g. ord-3f486e1a-5864-476c-957f-48187dea9f81). Daily numbers such as #005 are for counter pickup and cannot be used for order tracking.'
      );
      return;
    }

    setValidating(true);
    try {
      const res = await apiClient.getCustomerOrder(
        trimmedOrderId,
        trimmedTrackingCode || undefined,
      );
      const fetchedOrder = res.order;

      // Persist tracking context from user-supplied capability (never returned by GET /orders/:id)
      saveRecentOrder({
        orderId: fetchedOrder.id,
        tenantId: fetchedOrder.tenant_id ?? '',
        outletId: fetchedOrder.outlet_id ?? '',
        trackingToken: trimmedTrackingCode,
        qrToken: currentQrToken,
        dailyOrderNumber: fetchedOrder.daily_order_number,
        createdAt: fetchedOrder.created_at,
      });

      navigateToTracking(fetchedOrder.id);
    } catch (err: unknown) {
      const httpStatus = (err as { status?: number })?.status;
      const errCode = (err as { code?: string })?.code;
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('Sequential') || errCode === 'invalid_order_id_format') {
        setErrorMsg(
          'Please enter your full Order ID (e.g. ord-3f486e1a-5864-476c-957f-48187dea9f81). Daily numbers such as #005 are for counter pickup and cannot be used for order tracking.'
        );
      } else if (
        httpStatus === 401 ||
        errCode === 'invalid_tracking_token' ||
        errCode === 'guest_session_unauthorized' ||
        msg.includes('401') ||
        msg.includes('tracking_token') ||
        msg.includes('Authorization required')
      ) {
        setErrorMsg('Please enter the valid private Tracking Code from your order confirmation or receipt to view this order.');
      } else if (httpStatus === 404 || errCode === 'order_not_found') {
        setErrorMsg('Unable to find an order with this Order ID. Please check the ID from your receipt or confirmation screen.');
      } else {
        setErrorMsg('Unable to verify order right now. Please check your connection and try again.');
      }
    } finally {
      setValidating(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Track My Order"
      data-testid="track-order-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget && !validating) {
          onClose();
        }
      }}
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(15, 23, 42, 0.65)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
        zIndex: 80,
      }}
    >
      <div
        style={{
          backgroundColor: '#FFFFFF',
          borderRadius: '24px',
          width: '100%',
          maxWidth: '460px',
          padding: '28px 24px',
          boxShadow: '0 20px 40px rgba(15, 23, 42, 0.2)',
          border: '1px solid #E2E8F0',
          position: 'relative',
        }}
      >
        {/* Close Button */}
        <button
          type="button"
          aria-label="Close track order modal"
          data-testid="close-track-order-modal-btn"
          disabled={validating}
          onClick={onClose}
          style={{
            position: 'absolute',
            top: '20px',
            right: '20px',
            width: '32px',
            height: '32px',
            borderRadius: '50%',
            border: '1px solid #CBD5E1',
            backgroundColor: '#F8FAFC',
            color: '#475569',
            fontSize: '16px',
            fontWeight: 700,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          ✕
        </button>

        {/* Modal Header */}
        <div style={{ marginBottom: '20px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
            <span style={{ fontSize: '20px' }}>📍</span>
            <h2 style={{ fontSize: '20px', fontWeight: 800, color: '#0F172A', margin: 0 }}>
              Track My Order
            </h2>
          </div>
          <p style={{ fontSize: '13px', color: '#64748B', margin: 0, lineHeight: 1.45 }}>
            Check real-time kitchen progress and live preparation updates for your meal.
          </p>
        </div>

        {/* Option 1: Recent Order in Session */}
        {recentOrder && !showManualForm && (
          <div
            data-testid="recent-order-card"
            style={{
              backgroundColor: '#FFF7ED',
              border: '1.5px solid #FDBA74',
              borderRadius: '16px',
              padding: '18px 20px',
              marginBottom: '16px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '10px' }}>
              <div>
                <div style={{ fontSize: '11px', fontWeight: 800, color: '#C2410C', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  Recent Order in this Session
                </div>
                <div
                  data-testid="recent-order-number"
                  style={{ fontSize: '22px', fontWeight: 900, color: '#0F172A', marginTop: '2px' }}
                >
                  {recentOrder.dailyOrderNumber ?? recentOrder.orderId}
                </div>
              </div>
              <span
                style={{
                  padding: '4px 10px',
                  borderRadius: '999px',
                  backgroundColor: '#EA580C',
                  color: '#FFFFFF',
                  fontSize: '11px',
                  fontWeight: 700,
                }}
              >
                Active
              </span>
            </div>

            <p style={{ fontSize: '12px', color: '#7C2D12', margin: '0 0 16px 0', lineHeight: 1.4 }}>
              Order placed at {recentOrder.tableLabel ? `${recentOrder.tableLabel} • ` : ''}
              {new Date(recentOrder.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </p>

            <button
              type="button"
              data-testid="track-recent-order-btn"
              onClick={handleTrackRecent}
              style={{
                width: '100%',
                padding: '12px 16px',
                borderRadius: '12px',
                border: 'none',
                backgroundColor: '#EA580C',
                color: '#FFFFFF',
                fontSize: '14px',
                fontWeight: 700,
                cursor: 'pointer',
                marginBottom: '10px',
                boxShadow: '0 4px 12px rgba(234, 88, 12, 0.25)',
              }}
            >
              Track This Order Live →
            </button>

            <button
              type="button"
              data-testid="toggle-manual-lookup-btn"
              onClick={() => {
                setShowManualForm(true);
              }}
              style={{
                width: '100%',
                padding: '8px 12px',
                borderRadius: '10px',
                border: '1px solid #FED7AA',
                backgroundColor: '#FFFFFF',
                color: '#9A3412',
                fontSize: '12px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Track a Different Order
            </button>
          </div>
        )}

        {/* Option 2: Manual Order Lookup Form */}
        {showManualForm && (
          <form
            onSubmit={(e) => {
              void handleManualLookupSubmit(e);
            }}
            data-testid="manual-track-order-form"
          >
            {recentOrder && (
              <div style={{ marginBottom: '14px' }}>
                <button
                  type="button"
                  data-testid="back-to-recent-btn"
                  onClick={() => {
                    setShowManualForm(false);
                  }}
                  style={{
                    border: 'none',
                    backgroundColor: 'transparent',
                    color: '#EA580C',
                    fontSize: '12px',
                    fontWeight: 700,
                    cursor: 'pointer',
                    padding: 0,
                  }}
                >
                  ← Back to Recent Order ({recentOrder.dailyOrderNumber ?? recentOrder.orderId})
                </button>
              </div>
            )}

            {errorMsg && (
              <div
                role="alert"
                data-testid="lookup-error-msg"
                style={{
                  padding: '10px 14px',
                  borderRadius: '10px',
                  backgroundColor: '#FEF2F2',
                  border: '1px solid #FECACA',
                  color: '#991B1B',
                  fontSize: '12px',
                  fontWeight: 600,
                  marginBottom: '14px',
                  lineHeight: 1.4,
                }}
              >
                {errorMsg}
              </div>
            )}

            <div style={{ marginBottom: '18px' }}>
              <label
                htmlFor="order-id-input"
                style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '6px' }}
              >
                Order ID
              </label>
              <input
                id="order-id-input"
                data-testid="lookup-order-id-input"
                type="text"
                value={orderIdInput}
                onChange={(e) => {
                  setOrderIdInput(e.target.value);
                }}
                placeholder="e.g. ord-3f486e1a-5864-476c-957f-48187dea9f81"
                disabled={validating}
                style={{
                  width: '100%',
                  padding: '11px 14px',
                  borderRadius: '12px',
                  border: '1px solid #CBD5E1',
                  fontSize: '14px',
                  color: '#0F172A',
                  outline: 'none',
                  boxSizing: 'border-box',
                }}
              />
              <p style={{ fontSize: '11px', color: '#64748B', margin: '6px 0 0 0', lineHeight: 1.4 }}>
                Enter the full Order ID shown on your order confirmation screen or payment receipt.
              </p>
            </div>

            <div style={{ marginBottom: '18px' }}>
              <label
                htmlFor="lookup-tracking-code-input"
                style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '6px' }}
              >
                Tracking Code <span style={{ fontWeight: 400, color: '#64748B' }}>(required on another device)</span>
              </label>
              <input
                id="lookup-tracking-code-input"
                data-testid="lookup-tracking-code-input"
                type="text"
                value={trackingCodeInput}
                onChange={(e) => {
                  setTrackingCodeInput(e.target.value);
                }}
                placeholder="e.g. trk_..."
                disabled={validating}
                style={{
                  width: '100%',
                  padding: '11px 14px',
                  borderRadius: '12px',
                  border: '1px solid #CBD5E1',
                  fontSize: '14px',
                  color: '#0F172A',
                  outline: 'none',
                  boxSizing: 'border-box',
                }}
              />
            </div>

            <button
              type="submit"
              data-testid="lookup-submit-btn"
              disabled={validating}
              style={{
                width: '100%',
                padding: '12px 18px',
                borderRadius: '12px',
                border: 'none',
                backgroundColor: '#0F172A',
                color: '#FFFFFF',
                fontSize: '14px',
                fontWeight: 700,
                cursor: validating ? 'wait' : 'pointer',
              }}
            >
              {validating ? 'Finding Order...' : 'Find My Order'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
