'use client';

/**
 * apps/web/src/components/customer/PayFirstCheckoutView.tsx
 *
 * Customer Pay-First QR Checkout, Authoritative Hold Countdown, and DEMO Payment View.
 * Authority: Blueprint §4, AGENTS.md §2.1, §4, Task 1.2 Phase 2B & Phase 3 §8, §11
 *
 * Architecture & Security Boundaries:
 * - Frontend does NOT calculate authoritative expiry, release orders, or mutate DB state.
 * - Uses canonical flat snake_case @asso/api-client contracts exclusively.
 * - All monetary values strictly integer paise (formatPaiseINR).
 * - Developer DEMO simulation controls are gated by isLocalMockMode() and never rendered in production.
 * - Customer-initiated processing heartbeat is strictly prohibited (DEF-2E.4B-02).
 */

import type { ApiClient, HoldStatusResponse, PaymentIntentResponse } from '@asso/api-client';
import { useCallback, useEffect, useRef, useState, type FC } from 'react';

import {
  isLocalMockMode,
  loadOrderTracking,
  saveRecentOrder,
} from '../../lib/customer-api';
import {
  deriveCheckoutPresentationState,
  formatCountdownMMSS,
  formatPaiseINR,
  shouldInitiatePaymentIntent,
} from '../../lib/customer-money';
import {
  simulateMockManagerSettlement,
  simulateMockPayment,
  type MockPaymentOutcome,
} from '../../lib/mock-dev-controls';

export interface PayFirstCheckoutProps {
  orderId: string;
  tenantId: string;
  outletId: string;
  trackingToken: string;
  apiClient: ApiClient;
  onPaymentSuccess?: () => void;
  onOrderExpired?: () => void;
  onReturnToMenu?: () => void;
}

export const PayFirstCheckoutView: FC<PayFirstCheckoutProps> = ({
  orderId,
  tenantId,
  outletId,
  trackingToken,
  apiClient,
  onPaymentSuccess,
  onOrderExpired,
  onReturnToMenu,
}) => {
  const [intent, setIntent] = useState<PaymentIntentResponse | null>(null);
  const [holdStatus, setHoldStatus] = useState<HoldStatusResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [simulating, setSimulating] = useState<boolean>(false);
  const [simError, setSimError] = useState<string | null>(null);
  const [confirmedOrderNumber, setConfirmedOrderNumber] = useState<string | null>(null);
  const releasedNotifiedRef = useRef<boolean>(false);

  const mockMode = isLocalMockMode();

  const notifyReleasedOnce = useCallback(() => {
    if (!releasedNotifiedRef.current) {
      releasedNotifiedRef.current = true;
      onPaymentSuccess?.();
    }
  }, [onPaymentSuccess]);

  const pollHoldStatus = useCallback(async (): Promise<HoldStatusResponse | null> => {
    try {
      const status = await apiClient.getHoldStatus(orderId, {
        tenantId,
        outletId,
        trackingToken,
      });
      setHoldStatus(status);
      return status;
    } catch {
      return null;
    }
  }, [apiClient, orderId, tenantId, outletId, trackingToken]);

  // Checkout bootstrap on mount / page refresh:
  // 1. Always fetch authoritative hold status FIRST.
  // 2. Only initiate payment intent if AwaitingPayment with zero partial receipts and not in manager resolution.
  // 3. Never call POST /payment-intent for Released, Cancelled, Expired, or needs_manager_resolution states.
  useEffect(() => {
    const controller = new AbortController();
    const isCancelled = (): boolean => controller.signal.aborted;

    async function bootstrapCheckout() {
      try {
        setLoading(true);
        setError(null);

        const initialHold = await apiClient.getHoldStatus(orderId, {
          tenantId,
          outletId,
          trackingToken,
        });
        if (isCancelled()) return;
        setHoldStatus(initialHold);

        if (initialHold.status === 'Released') {
          return;
        }

        if (initialHold.status === 'Cancelled' || initialHold.status === 'Expired') {
          onOrderExpired?.();
          return;
        }

        if (!shouldInitiatePaymentIntent(initialHold)) {
          // Order has partial payment recorded or requires manager resolution:
          // Do NOT create a replacement payment intent or display a stale full-amount QR.
          setIntent(null);
          return;
        }

        const idempotencyKey = `intent-${orderId}`;
        const intentRes = await apiClient.getPaymentIntent(
          orderId,
          {
            tenant_id: tenantId,
            outlet_id: outletId,
            payment_method: 'UPI',
          },
          idempotencyKey,
          trackingToken,
        );
        if (isCancelled()) return;
        setIntent(intentRes);

        // Refresh hold status so hold_until and authoritative server remaining_seconds reflect the new hold
        const updatedHold = await apiClient.getHoldStatus(orderId, {
          tenantId,
          outletId,
          trackingToken,
        });
        if (!isCancelled()) {
          setHoldStatus(updatedHold);
        }
      } catch (err: unknown) {
        if (!isCancelled()) {
          const msg = err instanceof Error ? err.message : 'Failed to initialize payment checkout';
          setError(msg);
        }
      } finally {
        if (!isCancelled()) {
          setLoading(false);
        }
      }
    }

    void bootstrapCheckout();

    return () => {
      controller.abort();
    };
  }, [orderId, tenantId, outletId, trackingToken, apiClient, notifyReleasedOnce, onOrderExpired]);

  // Poll server-authoritative hold status every 3 seconds; stop on terminal/released states
  useEffect(() => {
    const controller = new AbortController();
    const isAborted = (): boolean => controller.signal.aborted;

    const tick = async () => {
      if (isAborted()) return;
      const status = await pollHoldStatus();
      if (!status || isAborted()) return;

      if (status.needs_manager_resolution || status.total_received_paise > 0) {
        // Withdraw any cached full-amount QR intent payload immediately on partial capture
        setIntent(null);
      }

      if (status.status === 'Released') {
        controller.abort();
        clearInterval(intervalId);
      } else if (status.status === 'Expired' || status.status === 'Cancelled') {
        controller.abort();
        clearInterval(intervalId);
        onOrderExpired?.();
      }
    };

    const intervalId = setInterval(() => {
      void tick();
    }, 3000);

    return () => {
      controller.abort();
      clearInterval(intervalId);
    };
  }, [pollHoldStatus, onOrderExpired]);

  useEffect(() => {
    if (holdStatus?.status !== 'Released') return;

    let cancelled = false;
    async function loadConfirmedDetails() {
      try {
        const stored = loadOrderTracking(orderId);
        if (stored?.dailyOrderNumber) {
          setConfirmedOrderNumber(stored.dailyOrderNumber);
        }
        const res = await apiClient.getCustomerOrder(orderId, trackingToken);
        if (cancelled) return;
        if (res.order.daily_order_number) {
          setConfirmedOrderNumber(res.order.daily_order_number);
          saveRecentOrder({
            orderId,
            tenantId,
            outletId,
            trackingToken,
            dailyOrderNumber: res.order.daily_order_number,
            qrToken: stored?.qrToken,
            businessName: stored?.businessName,
            outletName: stored?.outletName,
            tableLabel: stored?.tableLabel,
            screenLabel: res.order.screen_label ?? stored?.screenLabel ?? null,
            seatNumber: res.order.seat_number ?? stored?.seatNumber ?? null,
            fulfillmentMode: res.order.fulfillment_mode ?? stored?.fulfillmentMode ?? null,
            createdAt: res.order.created_at,
          });
        }
      } catch {
        // Fallback to stored state silently
      }
    }
    void loadConfirmedDetails();
    return () => {
      cancelled = true;
    };
  }, [holdStatus?.status, orderId, trackingToken, apiClient, tenantId, outletId]);

  const handleDemoSimulate = async (outcome: MockPaymentOutcome) => {
    if (!mockMode || simulating) return;
    setSimulating(true);
    setSimError(null);
    try {
      await simulateMockPayment(orderId, outcome);
      const updated = await pollHoldStatus();
      if (updated && (updated.needs_manager_resolution || updated.total_received_paise > 0)) {
        setIntent(null);
      }
      if (updated && (updated.status === 'Expired' || updated.status === 'Cancelled')) {
        onOrderExpired?.();
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'DEMO payment simulation failed';
      setSimError(msg);
    } finally {
      setSimulating(false);
    }
  };

  const handleDemoManagerSettlement = async (exactOutstandingPaise: number) => {
    if (!mockMode || simulating) return;
    setSimulating(true);
    setSimError(null);
    try {
      await simulateMockManagerSettlement(orderId, exactOutstandingPaise);
      await pollHoldStatus();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'DEMO manager settlement failed';
      setSimError(msg);
    } finally {
      setSimulating(false);
    }
  };

  if (loading) {
    return (
      <div
        style={{
          backgroundColor: '#FFFFFF',
          borderRadius: '20px',
          padding: '32px 24px',
          border: '1px solid #E2E8F0',
          textAlign: 'center',
          boxShadow: '0 8px 24px rgba(15, 23, 42, 0.06)',
        }}
      >
        <div style={{ fontSize: '28px', marginBottom: '10px' }}>🔒</div>
        <div style={{ fontSize: '16px', fontWeight: 700, color: '#0F172A', marginBottom: '6px' }}>
          Initializing secure payment...
        </div>
        <div style={{ fontSize: '13px', color: '#64748B' }}>
          Reserving your 3-minute payment hold window.
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div
        role="alert"
        data-testid="checkout-error"
        style={{
          backgroundColor: '#FFFFFF',
          borderRadius: '20px',
          padding: '28px 24px',
          border: '1px solid #FECACA',
          textAlign: 'center',
          boxShadow: '0 8px 24px rgba(15, 23, 42, 0.06)',
        }}
      >
        <h2 style={{ fontSize: '18px', fontWeight: 700, color: '#991B1B', margin: '0 0 8px 0' }}>
          Payment Initialization Failed
        </h2>
        <p style={{ fontSize: '14px', color: '#475569', margin: '0 0 18px 0' }}>{error}</p>
        {onReturnToMenu && (
          <button
            type="button"
            onClick={() => {
              onReturnToMenu();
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
            Return to Menu
          </button>
        )}
      </div>
    );
  }

  const view = deriveCheckoutPresentationState(holdStatus, intent);
  const {
    currentStatus,
    totalPaise,
    receivedPaise,
    remainingBalancePaise,
    needsManagerResolution,
    isQrWithdrawn,
    shouldShowUpiQr,
    timerMode,
    remainingSeconds,
  } = view;

  // Released / Paid Success State
  if (currentStatus === 'Released') {
    return (
      <div
        data-testid="checkout-payment-success"
        style={{
          backgroundColor: '#FFFFFF',
          borderRadius: '24px',
          padding: '32px 24px',
          border: '1.5px solid #A7F3D0',
          textAlign: 'center',
          boxShadow: '0 10px 30px rgba(5, 150, 105, 0.1)',
        }}
      >
        <div
          style={{
            width: '60px',
            height: '60px',
            borderRadius: '50%',
            backgroundColor: '#ECFDF5',
            color: '#059669',
            margin: '0 auto 14px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: '30px',
            fontWeight: 800,
          }}
        >
          ✓
        </div>
        <h2 style={{ fontSize: '22px', fontWeight: 800, color: '#065F46', margin: '0 0 8px 0' }}>
          {mockMode ? 'DEMO Payment Confirmed!' : 'Payment Confirmed!'}
        </h2>
        <p style={{ fontSize: '14px', color: '#475569', margin: '0 0 20px 0', lineHeight: 1.5 }}>
          Your payment was successfully received and your order has been released to the kitchen.
        </p>

        {/* 5 Required Order Confirmation Fields */}
        <div
          data-testid="order-confirmation-details"
          style={{
            backgroundColor: '#F8FAFC',
            border: '1px solid #E2E8F0',
            borderRadius: '16px',
            padding: '16px 18px',
            marginBottom: '20px',
            textAlign: 'left',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '13px', color: '#64748B', fontWeight: 600 }}>Order Number</span>
            <span
              data-testid="confirmation-order-number"
              style={{ fontSize: '20px', fontWeight: 900, color: '#0F172A' }}
            >
              {confirmedOrderNumber ?? 'Confirmed'}
            </span>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '13px', color: '#64748B', fontWeight: 600 }}>Order Reference</span>
            <span
              data-testid="confirmation-order-id"
              style={{ fontSize: '13px', fontFamily: 'monospace', color: '#334155', fontWeight: 700 }}
            >
              {orderId}
            </span>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '13px', color: '#64748B', fontWeight: 600 }}>Payment Status</span>
            <span
              data-testid="confirmation-payment-status"
              style={{
                padding: '4px 10px',
                borderRadius: '999px',
                backgroundColor: '#ECFDF5',
                color: '#047857',
                border: '1px solid #A7F3D0',
                fontSize: '12px',
                fontWeight: 800,
              }}
            >
              Paid in Full
            </span>
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              paddingTop: '10px',
              borderTop: '1px dashed #CBD5E1',
            }}
          >
            <span style={{ fontSize: '14px', color: '#0F172A', fontWeight: 700 }}>Total Amount</span>
            <span
              data-testid="confirmation-total-amount"
              style={{ fontSize: '18px', fontWeight: 800, color: '#0F172A' }}
            >
              {formatPaiseINR(totalPaise)}
            </span>
          </div>
        </div>

        <button
          type="button"
          data-testid="track-your-order-btn"
          onClick={() => {
            onPaymentSuccess?.();
          }}
          style={{
            width: '100%',
            padding: '14px 18px',
            borderRadius: '12px',
            border: 'none',
            backgroundColor: '#059669',
            color: '#FFFFFF',
            fontSize: '15px',
            fontWeight: 700,
            cursor: 'pointer',
            boxShadow: '0 4px 12px rgba(5, 150, 105, 0.25)',
          }}
        >
          Track Your Order Live →
        </button>
      </div>
    );
  }

  // Cancelled or Expired Terminal State
  if (currentStatus === 'Cancelled' || currentStatus === 'Expired') {
    const isExpired = currentStatus === 'Expired';
    return (
      <div
        data-testid={isExpired ? 'checkout-payment-expired' : 'checkout-payment-failed'}
        style={{
          backgroundColor: '#FFFFFF',
          borderRadius: '20px',
          padding: '32px 24px',
          border: `1px solid ${isExpired ? '#FDE68A' : '#FECACA'}`,
          textAlign: 'center',
          boxShadow: '0 8px 24px rgba(15, 23, 42, 0.06)',
        }}
      >
        <div style={{ fontSize: '36px', marginBottom: '10px' }}>{isExpired ? '⏱️' : '✕'}</div>
        <h2
          style={{
            fontSize: '20px',
            fontWeight: 800,
            color: isExpired ? '#92400E' : '#991B1B',
            margin: '0 0 8px 0',
          }}
        >
          {isExpired ? 'Payment Window Expired' : 'Payment Failed / Cancelled'}
        </h2>
        <p style={{ fontSize: '14px', color: '#475569', margin: '0 0 22px 0', lineHeight: 1.5 }}>
          {isExpired
            ? 'Your 3-minute payment hold expired before confirmation. No order was sent to the kitchen.'
            : 'This payment was not completed and the order was cancelled.'}
        </p>
        {onReturnToMenu && (
          <button
            type="button"
            onClick={() => {
              onReturnToMenu();
            }}
            style={{
              width: '100%',
              padding: '14px 18px',
              borderRadius: '12px',
              border: 'none',
              backgroundColor: '#0F172A',
              color: '#FFFFFF',
              fontSize: '15px',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            Back to Menu &amp; Try Again
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      data-testid="checkout-awaiting-payment"
      style={{
        backgroundColor: '#FFFFFF',
        borderRadius: '20px',
        padding: '24px',
        boxShadow: '0 10px 30px rgba(15, 23, 42, 0.08)',
        border: '1px solid #E2E8F0',
      }}
    >
      {/* Header & DEMO Badge */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '8px',
          marginBottom: '8px',
        }}
      >
        <h2 style={{ fontSize: '20px', fontWeight: 800, color: '#0F172A', margin: 0 }}>
          {needsManagerResolution
            ? 'Partial Payment — Manager Review'
            : mockMode
              ? 'Complete DEMO UPI Payment'
              : 'Complete UPI Payment'}
        </h2>
        {mockMode && (
          <span
            data-testid="checkout-demo-badge"
            style={{
              padding: '4px 10px',
              borderRadius: '999px',
              backgroundColor: '#FEF3C7',
              color: '#92400E',
              border: '1px solid #F59E0B',
              fontSize: '11px',
              fontWeight: 800,
              letterSpacing: '0.04em',
            }}
          >
            DEMO
          </span>
        )}
      </div>
      <p style={{ fontSize: '13px', color: '#64748B', margin: '0 0 18px 0' }}>
        {isQrWithdrawn
          ? 'Online QR payment is paused to prevent accidental overpayment. Please review your balance below with counter staff.'
          : 'Scan the QR code below using Google Pay, PhonePe, Paytm, or any UPI app.'}
      </p>

      {/* Integer-Paise Financial Breakdown: Order Total, Amount Received, Remaining Balance */}
      <div
        data-testid="checkout-amount-summary"
        style={{
          backgroundColor: '#F8FAFC',
          border: '1px solid #E2E8F0',
          borderRadius: '14px',
          padding: '14px 16px',
          marginBottom: '14px',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: '8px',
          }}
        >
          <span style={{ fontSize: '13px', color: '#475569', fontWeight: 600 }}>Order Total</span>
          <span
            data-testid="checkout-order-total"
            style={{ fontSize: '15px', fontWeight: 700, color: '#0F172A' }}
          >
            {formatPaiseINR(totalPaise)}
          </span>
        </div>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: '10px',
          }}
        >
          <span style={{ fontSize: '13px', color: '#475569', fontWeight: 600 }}>
            Amount Received
          </span>
          <span
            data-testid="checkout-amount-received"
            style={{
              fontSize: '15px',
              fontWeight: 700,
              color: receivedPaise > 0 ? '#059669' : '#64748B',
            }}
          >
            {formatPaiseINR(receivedPaise)}
          </span>
        </div>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            paddingTop: '10px',
            borderTop: '1px solid #E2E8F0',
          }}
        >
          <div>
            <div style={{ fontSize: '12px', color: '#64748B', fontWeight: 600 }}>
              Remaining Balance
            </div>
            <div
              data-testid="checkout-amount-payable"
              style={{ fontSize: '22px', fontWeight: 800, color: '#0F172A' }}
            >
              {formatPaiseINR(remainingBalancePaise)}
            </div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontSize: '11px', color: '#64748B', fontWeight: 600 }}>Method</div>
            <div style={{ fontSize: '14px', fontWeight: 700, color: '#EA580C' }}>
              {isQrWithdrawn ? 'Counter Review' : (intent?.payment_method ?? 'UPI')}
            </div>
          </div>
        </div>
      </div>

      {/* Authoritative Server Timer Status: Active Countdown vs. Paused/Suspended (DEC-063) */}
      {timerMode === 'active' ? (
        <div
          data-testid="checkout-hold-countdown"
          style={{
            marginBottom: '18px',
            padding: '14px',
            backgroundColor: remainingSeconds <= 30 ? '#FEF2F2' : '#FFFBEB',
            border: `1px solid ${remainingSeconds <= 30 ? '#FECACA' : '#FDE68A'}`,
            borderRadius: '14px',
            textAlign: 'center',
          }}
        >
          <div
            style={{
              fontSize: '11px',
              textTransform: 'uppercase',
              fontWeight: 700,
              color: remainingSeconds <= 30 ? '#991B1B' : '#92400E',
              letterSpacing: '0.05em',
              marginBottom: '4px',
            }}
          >
            Payment Window Active (Authoritative Server Time)
          </div>
          <div
            style={{
              fontSize: '28px',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              fontWeight: 800,
              color: remainingSeconds <= 30 ? '#B91C1C' : '#78350F',
            }}
          >
            {formatCountdownMMSS(remainingSeconds)}
          </div>
        </div>
      ) : timerMode === 'paused_manager_resolution' ? (
        <div
          role="status"
          data-testid="checkout-timer-paused"
          style={{
            marginBottom: '18px',
            padding: '14px 16px',
            backgroundColor: '#F5F3FF',
            border: '1px solid #C4B5FD',
            borderRadius: '14px',
            textAlign: 'center',
          }}
        >
          <div
            style={{
              fontSize: '11px',
              textTransform: 'uppercase',
              fontWeight: 800,
              color: '#5B21B6',
              letterSpacing: '0.05em',
              marginBottom: '6px',
            }}
          >
            Payment Timer Paused — Auto-Expiry Suspended
          </div>
          <div style={{ fontSize: '13px', color: '#4C1D95', lineHeight: 1.45 }}>
            Your order will not auto-expire while a manager reviews your partial payment (DEC-063).
            Original hold audit record is preserved.
          </div>
        </div>
      ) : (
        <div
          role="status"
          data-testid="checkout-timer-inactive"
          style={{
            marginBottom: '18px',
            padding: '12px 16px',
            backgroundColor: '#F8FAFC',
            border: '1px solid #CBD5E1',
            borderRadius: '14px',
            textAlign: 'center',
            fontSize: '13px',
            color: '#475569',
            fontWeight: 600,
          }}
        >
          Payment timer is no longer active — refreshing authoritative order status...
        </div>
      )}

      {/* Partial Payment / DEC-063 Manager Resolution Callout & Stale QR Withdrawal Notice */}
      {isQrWithdrawn && (
        <div
          role="alert"
          data-testid="checkout-partial-payment-banner"
          style={{
            padding: '16px',
            backgroundColor: '#FAF5FF',
            border: '1px solid #D8B4FE',
            color: '#581C87',
            fontSize: '13px',
            borderRadius: '14px',
            marginBottom: '16px',
            lineHeight: 1.55,
          }}
        >
          <div style={{ fontWeight: 800, fontSize: '14px', marginBottom: '6px' }}>
            {needsManagerResolution
              ? 'Manager Resolution Required — Original UPI QR Withdrawn'
              : 'Partial Payment Recorded — Original UPI QR Withdrawn'}
          </div>
          <p style={{ margin: '0 0 8px 0' }}>
            We have recorded <strong>{formatPaiseINR(receivedPaise)}</strong> of your{' '}
            <strong>{formatPaiseINR(totalPaise)}</strong> order total. Outstanding remaining
            balance: <strong>{formatPaiseINR(remainingBalancePaise)}</strong>.
          </p>
          <p style={{ margin: '0 0 8px 0' }}>
            To prevent accidental overpayment, the original full-amount UPI QR code has been hidden
            and no replacement QR is created automatically. Please speak with a manager at the
            counter to settle the exact remaining balance or request a refund.
          </p>
          <div
            data-testid="checkout-qr-withdrawn-panel"
            style={{
              marginTop: '8px',
              padding: '8px 10px',
              borderRadius: '8px',
              backgroundColor: '#FFFFFF',
              border: '1px solid #E9D5FF',
              fontSize: '12px',
              color: '#4C1D95',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            }}
          >
            Order Ref: {orderId}
          </div>
        </div>
      )}

      {/* Dynamic UPI QR Display — Strictly hidden whenever partial payment or manager resolution is active */}
      {shouldShowUpiQr && intent?.qr_data && (
        <div
          data-testid="checkout-upi-qr-panel"
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            padding: '18px',
            backgroundColor: '#F8FAFC',
            border: '1px dashed #CBD5E1',
            borderRadius: '14px',
            marginBottom: '16px',
          }}
        >
          {/* Stylized Deterministic Visual QR Placeholder Graphic */}
          <svg
            width="156"
            height="156"
            viewBox="0 0 156 156"
            role="img"
            aria-label="UPI Payment QR Code"
            style={{ backgroundColor: '#FFFFFF', padding: '10px', borderRadius: '12px', border: '1px solid #E2E8F0' }}
          >
            <rect x="8" y="8" width="40" height="40" fill="none" stroke="#0F172A" strokeWidth="6" />
            <rect x="20" y="20" width="16" height="16" fill="#0F172A" />
            <rect x="108" y="8" width="40" height="40" fill="none" stroke="#0F172A" strokeWidth="6" />
            <rect x="120" y="20" width="16" height="16" fill="#0F172A" />
            <rect x="8" y="108" width="40" height="40" fill="none" stroke="#0F172A" strokeWidth="6" />
            <rect x="20" y="120" width="16" height="16" fill="#0F172A" />
            <rect x="64" y="16" width="12" height="12" fill="#0F172A" />
            <rect x="84" y="28" width="12" height="12" fill="#0F172A" />
            <rect x="64" y="64" width="28" height="28" rx="6" fill="#EA580C" />
            <rect x="20" y="68" width="16" height="16" fill="#0F172A" />
            <rect x="116" y="68" width="20" height="12" fill="#0F172A" />
            <rect x="68" y="112" width="16" height="16" fill="#0F172A" />
            <rect x="104" y="108" width="16" height="28" fill="#0F172A" />
            <rect x="128" y="128" width="16" height="16" fill="#0F172A" />
          </svg>

          <div
            data-testid="checkout-qr-data"
            style={{
              marginTop: '12px',
              width: '100%',
              backgroundColor: '#FFFFFF',
              border: '1px solid #E2E8F0',
              borderRadius: '8px',
              padding: '8px 10px',
              fontSize: '11px',
              color: '#475569',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              wordBreak: 'break-all',
              textAlign: 'center',
            }}
          >
            {intent.qr_data}
          </div>
          <span style={{ fontSize: '11px', color: '#94A3B8', marginTop: '8px' }}>
            Provider: {intent.provider} • Intent Ref: {intent.provider_intent_id}
          </span>
        </div>
      )}

      {/* Developer-Only DEMO Controls (strictly gated by isLocalMockMode(); unavailable in production) */}
      {mockMode && !needsManagerResolution && (
        <div
          data-testid="demo-payment-controls"
          style={{
            marginTop: '18px',
            padding: '16px',
            borderRadius: '14px',
            backgroundColor: '#FFFBEB',
            border: '1.5px dashed #F59E0B',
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
            Developer DEMO Payment Controls (Mock Mode Only)
          </div>
          <p style={{ fontSize: '12px', color: '#78350F', margin: '0 0 12px 0' }}>
            Trigger simulated payment outcomes against local mock API. Never shown in production.
          </p>

          {simError && (
            <div style={{ fontSize: '12px', color: '#B91C1C', marginBottom: '10px', fontWeight: 600 }}>
              {simError}
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
            <button
              type="button"
              data-testid="demo-sim-payment-success"
              disabled={simulating}
              onClick={() => {
                void handleDemoSimulate('success');
              }}
              style={{
                padding: '10px 12px',
                borderRadius: '10px',
                border: 'none',
                backgroundColor: '#059669',
                color: '#FFFFFF',
                fontSize: '12px',
                fontWeight: 700,
                cursor: simulating ? 'wait' : 'pointer',
              }}
            >
              DEMO: Pay Success
            </button>
            <button
              type="button"
              data-testid="demo-sim-payment-partial"
              disabled={simulating}
              onClick={() => {
                void handleDemoSimulate('partial');
              }}
              style={{
                padding: '10px 12px',
                borderRadius: '10px',
                border: 'none',
                backgroundColor: '#7C3AED',
                color: '#FFFFFF',
                fontSize: '12px',
                fontWeight: 700,
                cursor: simulating ? 'wait' : 'pointer',
              }}
            >
              DEMO: Partial Pay
            </button>
            <button
              type="button"
              data-testid="demo-sim-payment-failure"
              disabled={simulating}
              onClick={() => {
                void handleDemoSimulate('failure');
              }}
              style={{
                padding: '10px 12px',
                borderRadius: '10px',
                border: 'none',
                backgroundColor: '#DC2626',
                color: '#FFFFFF',
                fontSize: '12px',
                fontWeight: 700,
                cursor: simulating ? 'wait' : 'pointer',
              }}
            >
              DEMO: Pay Failure
            </button>
            <button
              type="button"
              data-testid="demo-sim-payment-expire"
              disabled={simulating}
              onClick={() => {
                void handleDemoSimulate('expire');
              }}
              style={{
                padding: '10px 12px',
                borderRadius: '10px',
                border: '1px solid #D97706',
                backgroundColor: '#FFFFFF',
                color: '#92400E',
                fontSize: '12px',
                fontWeight: 700,
                cursor: simulating ? 'wait' : 'pointer',
              }}
            >
              DEMO: Expire Hold
            </button>
          </div>
        </div>
      )}

      {/* Dedicated Mock-Only DEMO Manager Settlement Control (strictly unavailable in production) */}
      {mockMode && needsManagerResolution && remainingBalancePaise > 0 && (
        <div
          data-testid="demo-manager-settlement-controls"
          style={{
            marginTop: '18px',
            padding: '16px',
            borderRadius: '14px',
            backgroundColor: '#F5F3FF',
            border: '1.5px dashed #7C3AED',
          }}
        >
          <div
            style={{
              fontSize: '12px',
              fontWeight: 800,
              color: '#5B21B6',
              textTransform: 'uppercase',
              letterSpacing: '0.04em',
              marginBottom: '6px',
            }}
          >
            DEMO Manager Resolution Simulation (Mock Mode Only)
          </div>
          <p style={{ fontSize: '12px', color: '#4C1D95', margin: '0 0 12px 0', lineHeight: 1.45 }}>
            Simulates counter-side manager settlement of the exact outstanding balance (
            {formatPaiseINR(remainingBalancePaise)}). Does not create a payment intent, generate a
            UPI QR, or run any real transaction. Never shown in production.
          </p>

          {simError && (
            <div style={{ fontSize: '12px', color: '#B91C1C', marginBottom: '10px', fontWeight: 600 }}>
              {simError}
            </div>
          )}

          <button
            type="button"
            data-testid="demo-sim-manager-settlement"
            disabled={simulating}
            onClick={() => {
              void handleDemoManagerSettlement(remainingBalancePaise);
            }}
            style={{
              width: '100%',
              padding: '12px 14px',
              borderRadius: '10px',
              border: 'none',
              backgroundColor: '#6D28D9',
              color: '#FFFFFF',
              fontSize: '13px',
              fontWeight: 700,
              cursor: simulating ? 'wait' : 'pointer',
            }}
          >
            DEMO: Simulate Manager Counter Settlement ({formatPaiseINR(remainingBalancePaise)})
          </button>
        </div>
      )}

      {/* DEF-2E.4B-02: Customer extension heartbeat button strictly omitted. */}
      <div style={{ marginTop: '14px', textAlign: 'center', fontSize: '12px', color: '#94A3B8' }}>
        {needsManagerResolution
          ? 'Waiting for manager resolution at the counter... status refreshes automatically.'
          : 'Waiting for payment confirmation... status refreshes automatically.'}
      </div>
    </div>
  );
};
