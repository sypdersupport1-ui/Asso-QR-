'use client';

/**
 * apps/web/src/components/customer/OrderStatusTracker.tsx
 *
 * Live Customer Order Tracking Screen with 5-stage progress timeline,
 * server-authoritative polling (auto-stopping on terminal states),
 * integer paise order breakdown, and local DEMO status progression controls.
 * Authority: Task 1.2 Phase 3 §9, §11, AGENTS.md §2.1, §4, §8
 */

import type { CustomerOrderResponse } from '@asso/api-client';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type FC } from 'react';

import { useCustomerSession } from '../../context/CustomerSessionContext';
import {
  isLocalMockMode,
  loadLastQrToken,
  loadOrderTracking,
  saveRecentOrder,
} from '../../lib/customer-api';
import {
  formatPaiseINR,
  isTerminalOrderStatus,
  mapOrderStatusToCustomerView,
  ORDER_TIMELINE_STEPS,
} from '../../lib/customer-money';
import {
  simulateMockOrderStatus,
  type MockOrderTargetStatus,
} from '../../lib/mock-dev-controls';
import { ReceiptPrintModal } from '../shared/ReceiptPrintModal';

export interface OrderStatusTrackerProps {
  orderId: string;
}

interface TrackedOrderSnapshot extends CustomerOrderResponse {
  total_received_paise?: number;
  remaining_balance_paise?: number;
  needs_manager_resolution?: boolean;
  is_simulated?: boolean;
}

function getNextDemoStatuses(status: string): { target: MockOrderTargetStatus; label: string }[] {
  switch (status) {
    case 'AwaitingStaffAcceptance':
      return [
        { target: 'Released', label: 'DEMO: Accept Order (Released)' },
        { target: 'Cancelled', label: 'DEMO: Cancel Order' },
      ];
    case 'Released':
      return [{ target: 'Preparing', label: 'DEMO: Mark Preparing' }];
    case 'Preparing':
      return [{ target: 'Ready', label: 'DEMO: Mark Ready' }];
    case 'Ready':
      return [{ target: 'Completed', label: 'DEMO: Mark Completed' }];
    default:
      return [];
  }
}

function derivePaymentBadge(order: TrackedOrderSnapshot): {
  label: string;
  bg: string;
  color: string;
  border: string;
} {
  const received = order.total_received_paise ?? 0;
  if (order.status === 'Expired') {
    return { label: 'Expired (Unpaid)', bg: '#FEF3C7', color: '#92400E', border: '#FDE68A' };
  }
  if (order.status === 'Cancelled' && received === 0) {
    return { label: 'Unpaid / Cancelled', bg: '#FEE2E2', color: '#991B1B', border: '#FECACA' };
  }
  if (order.needs_manager_resolution) {
    return {
      label: `Partial Payment (${formatPaiseINR(received)} received)`,
      bg: '#FAF5FF',
      color: '#6B21A8',
      border: '#D8B4FE',
    };
  }
  if (received >= order.total_paise && order.total_paise > 0) {
    return { label: 'Paid in Full', bg: '#ECFDF5', color: '#047857', border: '#A7F3D0' };
  }
  if (order.status === 'AwaitingPayment') {
    return { label: 'Awaiting Payment', bg: '#FFFBEB', color: '#92400E', border: '#FDE68A' };
  }
  return { label: 'Pay at Counter / Post-Pay', bg: '#F1F5F9', color: '#334155', border: '#CBD5E1' };
}

export const OrderStatusTracker: FC<OrderStatusTrackerProps> = ({ orderId }) => {
  const router = useRouter();
  const { apiClient } = useCustomerSession();

  const [order, setOrder] = useState<TrackedOrderSnapshot | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [pollingActive, setPollingActive] = useState<boolean>(true);
  const [simulating, setSimulating] = useState<boolean>(false);
  const [simError, setSimError] = useState<string | null>(null);

  const [missingTrackingCode, setMissingTrackingCode] = useState<boolean>(false);
  const [manualCode, setManualCode] = useState<string>('');
  const [verifyingManualCode, setVerifyingManualCode] = useState<boolean>(false);
  const [manualCodeError, setManualCodeError] = useState<string | null>(null);
  const [showReceiptModal, setShowReceiptModal] = useState<boolean>(false);
  const [showTrackingCode, setShowTrackingCode] = useState<boolean>(false);
  const [copiedTrackingCode, setCopiedTrackingCode] = useState<boolean>(false);

  const mockMode = isLocalMockMode();

  const fetchOrderSnapshot = useCallback(async (): Promise<TrackedOrderSnapshot | null> => {
    const storedTracking = loadOrderTracking(orderId);
    const trackingToken = storedTracking?.trackingToken;

    try {
      const response = await apiClient.getCustomerOrder(orderId, trackingToken);
      const snapshot = response.order as TrackedOrderSnapshot;
      setOrder(snapshot);
      setErrorMsg(null);
      setMissingTrackingCode(false);
      setLastUpdated(new Date().toLocaleTimeString());

      // If tracking context wasn't saved yet (cookie-backed recovery), persist verified order identifiers without expecting tracking_token
      if (!storedTracking) {
        saveRecentOrder({
          orderId: snapshot.id,
          tenantId: snapshot.tenant_id ?? '',
          outletId: snapshot.outlet_id ?? '',
          trackingToken: trackingToken ?? '',
          qrToken: loadLastQrToken() ?? undefined,
          dailyOrderNumber: snapshot.daily_order_number,
          createdAt: snapshot.created_at,
        });
      }

      if (isTerminalOrderStatus(snapshot.status)) {
        setPollingActive(false);
      }
      return snapshot;
    } catch (err: unknown) {
      const httpStatus = (err as { status?: number })?.status;
      const errCode = (err as { code?: string })?.code;
      const msg = err instanceof Error ? err.message : 'Unable to fetch order status.';
      if (
        httpStatus === 401 ||
        errCode === 'guest_session_unauthorized' ||
        errCode === 'invalid_tracking_token' ||
        msg.includes('401') ||
        msg.includes('tracking_token') ||
        msg.includes('missing_tracking_token') ||
        /tracking token|authorization required|invalid_tracking_token|guest session/i.test(msg)
      ) {
        setMissingTrackingCode(true);
        setPollingActive(false);
      } else if (httpStatus === 404 || errCode === 'order_not_found') {
        setErrorMsg('Order not found. Please check your Order ID.');
        setPollingActive(false);
      } else {
        setErrorMsg(msg);
      }
      return null;
    } finally {
      setLoading(false);
    }
  }, [apiClient, orderId]);

  useEffect(() => {
    void fetchOrderSnapshot();
  }, [fetchOrderSnapshot]);

  // Poll every 4 seconds while order is non-terminal; automatically stop once terminal
  useEffect(() => {
    if (!pollingActive) return;

    const intervalId = setInterval(() => {
      void fetchOrderSnapshot();
    }, 4000);

    return () => {
      clearInterval(intervalId);
    };
  }, [pollingActive, fetchOrderSnapshot]);

  const handleDemoStatusStep = async (target: MockOrderTargetStatus) => {
    if (!mockMode || simulating) return;
    setSimulating(true);
    setSimError(null);
    try {
      await simulateMockOrderStatus(orderId, target);
      await fetchOrderSnapshot();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to advance demo status';
      setSimError(msg);
    } finally {
      setSimulating(false);
    }
  };

  const handleBackToMenu = () => {
    const stored = loadOrderTracking(orderId);
    const qrToken = stored?.qrToken ?? loadLastQrToken();
    if (qrToken === 'universal-cinema') {
      router.push('/order');
    } else if (qrToken) {
      router.push(`/customer/${encodeURIComponent(qrToken)}/menu`);
    } else {
      router.push('/');
    }
  };

  if (loading) {
    return (
      <div style={{ maxWidth: '580px', margin: '48px auto', padding: '0 16px' }}>
        <div
          style={{
            backgroundColor: '#FFFFFF',
            borderRadius: '20px',
            padding: '32px 24px',
            border: '1px solid #E2E8F0',
            textAlign: 'center',
          }}
        >
          <div style={{ fontSize: '16px', fontWeight: 700, color: '#0F172A', marginBottom: '8px' }}>
            Loading live order status...
          </div>
          <div style={{ fontSize: '13px', color: '#64748B' }}>
            Connecting to the restaurant kitchen status feed.
          </div>
        </div>
      </div>
    );
  }

  if (missingTrackingCode && !order) {
    return (
      <div style={{ maxWidth: '580px', margin: '48px auto', padding: '0 16px' }}>
        <div
          data-testid="missing-tracking-code-card"
          style={{
            backgroundColor: '#FFFFFF',
            borderRadius: '24px',
            padding: '32px 24px',
            border: '1px solid #E2E8F0',
            boxShadow: '0 8px 24px rgba(15, 23, 42, 0.08)',
            textAlign: 'center',
          }}
        >
          <div style={{ fontSize: '36px', marginBottom: '12px' }}>🔒</div>
          <h1 style={{ fontSize: '20px', fontWeight: 800, color: '#0F172A', margin: '0 0 8px 0' }}>
            Private Tracking Code Required
          </h1>
          <p style={{ fontSize: '13px', color: '#64748B', margin: '0 0 20px 0', lineHeight: 1.5 }}>
            To protect customer privacy, live order tracking for <strong>{orderId}</strong> requires the private tracking code from your receipt.
          </p>

          {manualCodeError && (
            <div
              role="alert"
              data-testid="tracking-code-error"
              style={{
                backgroundColor: '#FEF2F2',
                border: '1px solid #FECACA',
                color: '#991B1B',
                borderRadius: '10px',
                padding: '10px 14px',
                fontSize: '12px',
                fontWeight: 600,
                marginBottom: '16px',
              }}
            >
              {manualCodeError}
            </div>
          )}

          <form
            onSubmit={(e) => {
              void (async () => {
                e.preventDefault();
                setManualCodeError(null);
                const trimmed = manualCode.trim();
                if (!trimmed) {
                  setManualCodeError('Please enter your private tracking code.');
                  return;
                }
                setVerifyingManualCode(true);
                try {
                  const res = await apiClient.getCustomerOrder(orderId, trimmed);
                  saveRecentOrder({
                    orderId,
                    tenantId: res.order.tenant_id ?? '',
                    outletId: res.order.outlet_id ?? '',
                    trackingToken: trimmed,
                    dailyOrderNumber: res.order.daily_order_number,
                    createdAt: res.order.created_at,
                  });
                  setOrder(res.order);
                  setMissingTrackingCode(false);
                  setErrorMsg(null);
                  setLastUpdated(new Date().toLocaleTimeString());
                  if (!isTerminalOrderStatus(res.order.status)) {
                    setPollingActive(true);
                  }
                } catch (err: unknown) {
                  const httpStatus = (err as { status?: number })?.status;
                  const errCode = (err as { code?: string })?.code;
                  if (httpStatus === 404 || errCode === 'order_not_found') {
                    setManualCodeError('Order not found. Please check the Order ID.');
                  } else if (httpStatus === 401 || errCode === 'invalid_tracking_token' || errCode === 'guest_session_unauthorized') {
                    setManualCodeError('Invalid tracking code for this order. Please verify your receipt.');
                  } else {
                    setManualCodeError('Unable to verify tracking code right now. Please check your connection and try again.');
                  }
                } finally {
                  setVerifyingManualCode(false);
                }
              })();
            }}
          >
            <div style={{ marginBottom: '16px', textAlign: 'left' }}>
              <label
                htmlFor="manual-tracking-input"
                style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#475569', marginBottom: '6px' }}
              >
                Tracking Code
              </label>
              <input
                id="manual-tracking-input"
                data-testid="tracking-code-input"
                type="text"
                value={manualCode}
                onChange={(e) => {
                  setManualCode(e.target.value);
                }}
                placeholder="Enter private tracking code"
                disabled={verifyingManualCode}
                style={{
                  width: '100%',
                  padding: '12px 14px',
                  borderRadius: '12px',
                  border: '1px solid #CBD5E1',
                  fontSize: '14px',
                  outline: 'none',
                  boxSizing: 'border-box',
                }}
              />
            </div>

            <button
              type="submit"
              data-testid="verify-tracking-code-btn"
              disabled={verifyingManualCode}
              style={{
                width: '100%',
                padding: '12px 18px',
                borderRadius: '12px',
                border: 'none',
                backgroundColor: '#0F172A',
                color: '#FFFFFF',
                fontSize: '14px',
                fontWeight: 700,
                cursor: verifyingManualCode ? 'wait' : 'pointer',
                marginBottom: '10px',
              }}
            >
              {verifyingManualCode ? 'Verifying...' : 'Verify & Track Order'}
            </button>

            <button
              type="button"
              onClick={handleBackToMenu}
              style={{
                width: '100%',
                padding: '10px 14px',
                borderRadius: '10px',
                border: '1px solid #CBD5E1',
                backgroundColor: '#FFFFFF',
                color: '#475569',
                fontSize: '13px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Back to Menu
            </button>
          </form>
        </div>
      </div>
    );
  }

  if (errorMsg || !order) {
    return (
      <div style={{ maxWidth: '580px', margin: '48px auto', padding: '0 16px' }}>
        <div
          role="alert"
          data-testid="order-tracking-error"
          style={{
            backgroundColor: '#FFFFFF',
            borderRadius: '20px',
            padding: '28px 24px',
            border: '1px solid #FECACA',
            textAlign: 'center',
          }}
        >
          <h1 style={{ fontSize: '20px', fontWeight: 700, color: '#991B1B', margin: '0 0 8px 0' }}>
            Order Tracking Unavailable
          </h1>
          <p style={{ fontSize: '14px', color: '#475569', margin: '0 0 20px 0', lineHeight: 1.5 }}>
            {errorMsg ?? 'Order could not be found.'}
          </p>
          <button
            type="button"
            onClick={() => {
              handleBackToMenu();
            }}
            style={{
              padding: '12px 20px',
              borderRadius: '12px',
              border: 'none',
              backgroundColor: '#0F172A',
              color: '#FFFFFF',
              fontSize: '14px',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            Back to Menu
          </button>
        </div>
      </div>
    );
  }

  const statusView = mapOrderStatusToCustomerView(order.status, {
    fulfillmentMode: order.fulfillment_mode,
    kitchenHandoverCompleted: order.kitchen_handover_completed,
    screenLabel: order.screen_label,
    seatNumber: order.seat_number,
  });
  const paymentBadge = derivePaymentBadge(order);
  const nextDemoSteps = getNextDemoStatuses(order.status);

  const storedTracking = loadOrderTracking(orderId);
  const isCinemaOrder = Boolean(
    order?.fulfillment_mode === 'SeatDelivery' || order?.seat_number || storedTracking?.seatNumber,
  );
  const businessName =
    storedTracking?.businessName ??
    (isCinemaOrder ? 'Cinema Ordering' : 'Order Tracking');
  const outletName =
    storedTracking?.outletName ??
    (order.outlet_id ? `Outlet ${order.outlet_id.slice(0, 8)}` : '');
  const tableLabel =
    storedTracking?.tableLabel ??
    (order?.fulfillment_mode === 'Takeaway' ? 'Takeaway / Counter' : 'Dine In');

  const toneStyles: Record<typeof statusView.tone, { bg: string; color: string; border: string }> = {
    info: { bg: '#EFF6FF', color: '#1D4ED8', border: '#BFDBFE' },
    warning: { bg: '#FFFBEB', color: '#B45309', border: '#FDE68A' },
    success: { bg: '#ECFDF5', color: '#047857', border: '#A7F3D0' },
    danger: { bg: '#FEF2F2', color: '#B91C1C', border: '#FECACA' },
  };
  const activeTone = toneStyles[statusView.tone];

  return (
    <div style={{ maxWidth: '620px', margin: '24px auto 56px', padding: '0 16px' }}>
      {/* Top Status Card */}
      <div
        data-testid="order-status-card"
        style={{
          backgroundColor: '#FFFFFF',
          borderRadius: '20px',
          padding: '24px',
          boxShadow: '0 10px 30px rgba(15, 23, 42, 0.07)',
          border: '1px solid #E2E8F0',
          marginBottom: '16px',
        }}
      >
        {/* Restaurant & Venue Header */}
        <div style={{ marginBottom: '16px', borderBottom: '1px solid #F1F5F9', paddingBottom: '12px' }}>
          <div
            data-testid="restaurant-name-display"
            style={{ fontSize: '18px', fontWeight: 800, color: '#0F172A', margin: 0 }}
          >
            {businessName}
          </div>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', marginTop: '4px', flexWrap: 'wrap' }}>
            {outletName ? (
              <>
                <span data-testid="outlet-name-display" style={{ fontSize: '12px', color: '#64748B' }}>
                  {outletName}
                </span>
                <span style={{ fontSize: '12px', color: '#CBD5E1' }}>•</span>
              </>
            ) : null}
            {(order?.seat_number || storedTracking?.seatNumber) ? (
              <span
                data-testid="cinema-order-destination"
                style={{
                  fontSize: '12px',
                  fontWeight: 700,
                  color: '#3730A3',
                  backgroundColor: '#EEF2FF',
                  border: '1px solid #C7D2FE',
                  borderRadius: '999px',
                  padding: '2px 10px',
                }}
              >
                🎬 {order?.screen_label ?? storedTracking?.screenLabel ?? 'Screen'} • Seat{' '}
                {order?.seat_number ?? storedTracking?.seatNumber}
              </span>
            ) : (
              <span data-testid="table-info-display" style={{ fontSize: '12px', fontWeight: 700, color: '#EA580C' }}>
                {tableLabel}
              </span>
            )}
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: '12px',
            flexWrap: 'wrap',
            marginBottom: '16px',
          }}
        >
          <div>
            <div style={{ fontSize: '12px', color: '#64748B', fontWeight: 700, textTransform: 'uppercase' }}>
              Order Number
            </div>
            <div
              data-testid="order-number-display"
              style={{ fontSize: '26px', fontWeight: 900, color: '#0F172A', marginTop: '2px' }}
            >
              {order.daily_order_number ?? 'Pending #'}
            </div>
            <div
              data-testid="order-id-display"
              style={{ fontSize: '11px', color: '#94A3B8', fontFamily: 'monospace', marginTop: '2px' }}
            >
              Ref: {order.id}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '6px' }}>
            <span
              data-testid="order-status-badge"
              style={{
                padding: '6px 12px',
                borderRadius: '999px',
                backgroundColor: activeTone.bg,
                color: activeTone.color,
                border: `1px solid ${activeTone.border}`,
                fontSize: '12px',
                fontWeight: 800,
              }}
            >
              {statusView.label}
            </span>
            <span
              data-testid="payment-status-badge"
              style={{
                padding: '4px 10px',
                borderRadius: '999px',
                backgroundColor: paymentBadge.bg,
                color: paymentBadge.color,
                border: `1px solid ${paymentBadge.border}`,
                fontSize: '11px',
                fontWeight: 700,
              }}
            >
              {paymentBadge.label}
            </span>
          </div>
        </div>

        <p style={{ fontSize: '14px', color: '#475569', margin: '0 0 20px 0', lineHeight: 1.5 }}>
          {statusView.subtitle}
        </p>

        {/* Manager Resolution Required Banner (DEC-063) */}
        {order.needs_manager_resolution && (
          <div
            data-testid="manager-resolution-banner"
            style={{
              backgroundColor: '#FAF5FF',
              border: '1.5px solid #C084FC',
              borderRadius: '14px',
              padding: '14px 16px',
              margin: '0 0 20px 0',
              textAlign: 'left',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#6B21A8', fontWeight: 800, fontSize: '14px', marginBottom: '4px' }}>
              <span>⚠️</span>
              <span>Manager Resolution Required (DEC-063)</span>
            </div>
            <p style={{ fontSize: '12px', color: '#581C87', margin: '0 0 8px 0', lineHeight: 1.45 }}>
              A partial payment was captured. Auto-expiry is suspended while manager resolution is in progress. Counter or table staff will assist you directly.
            </p>
            <div style={{ display: 'flex', gap: '16px', fontSize: '12px', color: '#6B21A8', flexWrap: 'wrap' }}>
              <div>Received: <strong data-testid="resolution-received-amount">{formatPaiseINR(order.total_received_paise ?? 0)}</strong></div>
              <div>Remaining: <strong data-testid="resolution-remaining-balance">{formatPaiseINR(order.remaining_balance_paise ?? Math.max(0, order.total_paise - (order.total_received_paise ?? 0)))}</strong></div>
            </div>
          </div>
        )}

        {/* 5-Stage Progress Timeline */}
        {statusView.activeStepIndex >= 0 ? (
          <div data-testid="order-progress-timeline" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {ORDER_TIMELINE_STEPS.map((step, index) => {
              const isCompleted = index < statusView.activeStepIndex || (index === 4 && statusView.activeStepIndex === 4);
              const isCurrent = index === statusView.activeStepIndex && index < 4;
              const dotBg = isCompleted ? '#059669' : isCurrent ? '#EA580C' : '#E2E8F0';
              const dotColor = isCompleted || isCurrent ? '#FFFFFF' : '#64748B';

              return (
                <div
                  key={step.key}
                  data-testid={`timeline-step-${step.key}`}
                  style={{ display: 'flex', alignItems: 'center', gap: '14px' }}
                >
                  <div
                    style={{
                      width: '30px',
                      height: '30px',
                      borderRadius: '50%',
                      backgroundColor: dotBg,
                      color: dotColor,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '13px',
                      fontWeight: 800,
                      flexShrink: 0,
                    }}
                  >
                    {isCompleted ? '✓' : String(index + 1)}
                  </div>
                  <div style={{ flex: 1 }}>
                    <div
                      style={{
                        fontSize: '14px',
                        fontWeight: isCurrent || isCompleted ? 700 : 500,
                        color: isCurrent ? '#EA580C' : isCompleted ? '#0F172A' : '#94A3B8',
                      }}
                    >
                      {step.label}
                    </div>
                    <div style={{ fontSize: '12px', color: isCurrent ? '#475569' : '#94A3B8' }}>
                      {step.description}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div
            style={{
              padding: '14px',
              borderRadius: '12px',
              backgroundColor: '#FEF2F2',
              border: '1px solid #FECACA',
              color: '#991B1B',
              fontSize: '13px',
              fontWeight: 600,
            }}
          >
            This order has reached a terminal state ({order.status}). Live updates have stopped.
          </div>
        )}

        {/* Last Updated & Refresh Footer */}
        <div
          style={{
            marginTop: '20px',
            paddingTop: '14px',
            borderTop: '1px solid #F1F5F9',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '8px',
            flexWrap: 'wrap',
          }}
        >
          <span style={{ fontSize: '12px', color: '#64748B' }}>
            {pollingActive ? '● Auto-refreshing live' : '○ Tracking complete'}
            {lastUpdated ? ` • Last updated ${lastUpdated}` : ''}
          </span>
          <button
            type="button"
            onClick={() => {
              void fetchOrderSnapshot();
            }}
            style={{
              padding: '6px 12px',
              borderRadius: '8px',
              border: '1px solid #CBD5E1',
              backgroundColor: '#F8FAFC',
              color: '#334155',
              fontSize: '12px',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Refresh Now
          </button>
        </div>
      </div>

      {/* Developer-Only DEMO Status Progression Controls (Mock Mode Only) */}
      {mockMode && nextDemoSteps.length > 0 && (
        <div
          data-testid="demo-status-controls"
          style={{
            backgroundColor: '#FFFBEB',
            border: '1.5px dashed #F59E0B',
            borderRadius: '16px',
            padding: '16px',
            marginBottom: '16px',
          }}
        >
          <div
            style={{
              fontSize: '12px',
              fontWeight: 800,
              color: '#92400E',
              textTransform: 'uppercase',
              letterSpacing: '0.04em',
              marginBottom: '6px',
            }}
          >
            Developer DEMO Kitchen Status Controls (Mock Mode Only)
          </div>
          <p style={{ fontSize: '12px', color: '#78350F', margin: '0 0 12px 0' }}>
            Advance this order through kitchen stages using the local mock API. Never shown in production.
          </p>
          {simError && (
            <div style={{ fontSize: '12px', color: '#B91C1C', marginBottom: '8px', fontWeight: 600 }}>
              {simError}
            </div>
          )}
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            {nextDemoSteps.map((action) => (
              <button
                key={action.target}
                type="button"
                data-testid={`demo-status-btn-${action.target.toLowerCase()}`}
                disabled={simulating}
                onClick={() => {
                  void handleDemoStatusStep(action.target);
                }}
                style={{
                  padding: '10px 14px',
                  borderRadius: '10px',
                  border: 'none',
                  backgroundColor: action.target === 'Cancelled' ? '#DC2626' : '#EA580C',
                  color: '#FFFFFF',
                  fontSize: '13px',
                  fontWeight: 700,
                  cursor: simulating ? 'wait' : 'pointer',
                }}
              >
                {action.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Ordered Items Summary */}
      <div
        style={{
          backgroundColor: '#FFFFFF',
          borderRadius: '20px',
          padding: '22px 24px',
          border: '1px solid #E2E8F0',
          boxShadow: '0 4px 16px rgba(15, 23, 42, 0.04)',
          marginBottom: '18px',
        }}
      >
        <h2 style={{ fontSize: '16px', fontWeight: 800, color: '#0F172A', margin: '0 0 14px 0' }}>
          Order Summary
        </h2>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {order.items.map((item, idx) => (
            <div
              key={`${item.item_id}-${String(idx)}`}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'flex-start',
                gap: '12px',
                paddingBottom: '10px',
                borderBottom: '1px solid #F1F5F9',
              }}
            >
              <div>
                <div style={{ fontSize: '14px', fontWeight: 700, color: '#0F172A' }}>
                  {item.quantity} × {item.item_name}
                </div>
                {item.notes && (
                  <div style={{ fontSize: '12px', color: '#64748B', marginTop: '2px' }}>
                    Note: {item.notes}
                  </div>
                )}
              </div>
              <div style={{ fontSize: '14px', fontWeight: 700, color: '#0F172A' }}>
                {formatPaiseINR(item.line_subtotal_paise)}
              </div>
            </div>
          ))}
        </div>

        {order.customer_notes && (
          <div
            style={{
              marginTop: '12px',
              padding: '10px 12px',
              borderRadius: '10px',
              backgroundColor: '#F8FAFC',
              fontSize: '12px',
              color: '#475569',
            }}
          >
            <strong>Order Note:</strong> {order.customer_notes}
          </div>
        )}

        <div
          style={{
            marginTop: '14px',
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: '#64748B' }}>
            <span>Subtotal</span>
            <span>{formatPaiseINR(order.subtotal_paise)}</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: '#64748B' }}>
            <span>Tax</span>
            <span>{formatPaiseINR(order.tax_paise)}</span>
          </div>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              fontSize: '16px',
              fontWeight: 800,
              color: '#0F172A',
              paddingTop: '8px',
              borderTop: '1px dashed #CBD5E1',
            }}
          >
            <span>Total</span>
            <span data-testid="order-summary-total">{formatPaiseINR(order.total_paise)}</span>
          </div>

          {(order.total_received_paise ?? 0) > 0 && (
            <div style={{ marginTop: '8px', paddingTop: '8px', borderTop: '1px solid #F1F5F9', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: '#059669', fontWeight: 600 }}>
                <span>Amount Received</span>
                <span data-testid="received-amount-display">{formatPaiseINR(order.total_received_paise ?? 0)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: '#B91C1C', fontWeight: 600 }}>
                <span>Remaining Balance</span>
                <span data-testid="outstanding-balance-display">{formatPaiseINR(order.remaining_balance_paise ?? Math.max(0, order.total_paise - (order.total_received_paise ?? 0)))}</span>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Cross-Device Recovery: Explicit Show/Copy Private Tracking Code */}
      {storedTracking?.trackingToken && (
        <div
          data-testid="private-tracking-code-box"
          style={{
            backgroundColor: '#F8FAFC',
            border: '1px solid #E2E8F0',
            borderRadius: '14px',
            padding: '12px 14px',
            marginBottom: '12px',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontSize: '12px', fontWeight: 700, color: '#0F172A' }}>
                Private Tracking Code
              </div>
              <div style={{ fontSize: '11px', color: '#64748B' }}>
                Keep this code private. Use it with your Order ID to reopen tracking on another device.
              </div>
            </div>
            <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
              <button
                type="button"
                data-testid="toggle-tracking-code-btn"
                onClick={() => setShowTrackingCode((prev) => !prev)}
                style={{
                  padding: '6px 10px',
                  borderRadius: '8px',
                  border: '1px solid #CBD5E1',
                  backgroundColor: '#FFFFFF',
                  color: '#0F172A',
                  fontSize: '12px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {showTrackingCode ? 'Hide' : 'Show'}
              </button>
              <button
                type="button"
                data-testid="copy-tracking-code-btn"
                onClick={() => {
                  if (typeof navigator !== 'undefined' && navigator.clipboard) {
                    void navigator.clipboard.writeText(storedTracking.trackingToken).then(() => {
                      setCopiedTrackingCode(true);
                      setTimeout(() => setCopiedTrackingCode(false), 2000);
                    });
                  }
                }}
                style={{
                  padding: '6px 10px',
                  borderRadius: '8px',
                  border: '1px solid #CBD5E1',
                  backgroundColor: '#FFFFFF',
                  color: '#0F172A',
                  fontSize: '12px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {copiedTrackingCode ? 'Copied ✓' : 'Copy Code'}
              </button>
            </div>
          </div>
          {showTrackingCode && (
            <div
              data-testid="revealed-tracking-code"
              style={{
                marginTop: '8px',
                padding: '8px 10px',
                borderRadius: '8px',
                backgroundColor: '#FFFFFF',
                border: '1px solid #CBD5E1',
                fontFamily: 'monospace',
                fontSize: '12px',
                color: '#0F172A',
                wordBreak: 'break-all',
              }}
            >
              {storedTracking.trackingToken}
            </div>
          )}
        </div>
      )}

      {/* Bottom Actions */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        {order.status !== 'Rejected' && order.status !== 'Expired' && (
          <button
            type="button"
            data-testid="customer-view-receipt-btn"
            onClick={() => setShowReceiptModal(true)}
            style={{
              width: '100%',
              padding: '14px 18px',
              borderRadius: '14px',
              border: 'none',
              backgroundColor: '#0F172A',
              color: '#FFFFFF',
              fontSize: '15px',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            View / Print Order &amp; Payment Receipt
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            handleBackToMenu();
          }}
          style={{
            width: '100%',
            padding: '14px 18px',
            borderRadius: '14px',
            border: '1px solid #CBD5E1',
            backgroundColor: '#FFFFFF',
            color: '#0F172A',
            fontSize: '15px',
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          ← Back to Menu / Order More
        </button>
      </div>

      {showReceiptModal && (
        <ReceiptPrintModal
          apiClient={apiClient}
          mode="customer"
          orderId={order.id}
          {...(storedTracking?.trackingToken ? { trackingToken: storedTracking.trackingToken } : {})}
          onClose={() => setShowReceiptModal(false)}
        />
      )}
    </div>
  );
};
