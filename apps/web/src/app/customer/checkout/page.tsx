'use client';

/**
 * apps/web/src/app/customer/checkout/page.tsx
 *
 * Customer Pay-First Checkout Page.
 * Authority: Task 1.2 Phase 3 §8, AGENTS.md §2.1, §8
 *
 * Security Invariant:
 * - Tracking tokens are retrieved strictly from sessionStorage via loadOrderTracking(),
 *   never from URL query parameters and never logged to console.
 */

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';

import { PayFirstCheckoutView } from '../../../components/customer/PayFirstCheckoutView';
import { useCustomerSession } from '../../../context/CustomerSessionContext';
import {
  isLocalMockMode,
  loadLastQrToken,
  loadOrderTracking,
  saveOrderTracking,
  type StoredOrderTrackingRecord,
} from '../../../lib/customer-api';

function CustomerCheckoutContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { apiClient } = useCustomerSession();

  const requestedOrderId = searchParams.get('order_id');
  const [trackingRecord, setTrackingRecord] = useState<StoredOrderTrackingRecord | null>(null);
  const [checkedStorage, setCheckedStorage] = useState<boolean>(false);

  useEffect(() => {
    const orderId = requestedOrderId ?? (isLocalMockMode() ? 'ord-mock-01' : null);
    if (!orderId) {
      setTrackingRecord(null);
      setCheckedStorage(true);
      return;
    }

    const stored = loadOrderTracking(orderId);
    if (stored) {
      setTrackingRecord(stored);
      setCheckedStorage(true);
      return;
    }

    // Local mock-mode convenience fallback ONLY for the pre-seeded demo checkout order
    if (isLocalMockMode() && orderId === 'ord-mock-01') {
      const demoRecord: StoredOrderTrackingRecord = {
        orderId: 'ord-mock-01',
        tenantId: '11111111-1111-1111-1111-111111111111',
        outletId: '22222222-2222-2222-2222-222222222221',
        trackingToken: 'mock-track-token',
        qrToken: loadLastQrToken() ?? 'demo-table-04',
        createdAt: new Date().toISOString(),
      };
      saveOrderTracking(demoRecord);
      setTrackingRecord(demoRecord);
    } else {
      setTrackingRecord(null);
    }
    setCheckedStorage(true);
  }, [requestedOrderId]);

  const handleReturnToMenu = () => {
    const qrToken = trackingRecord?.qrToken ?? loadLastQrToken();
    if (qrToken === 'universal-cinema') {
      router.push('/order');
    } else if (qrToken) {
      router.push(`/customer/${encodeURIComponent(qrToken)}/menu`);
    } else {
      router.push('/');
    }
  };

  if (!checkedStorage) {
    return (
      <div style={{ maxWidth: '520px', margin: '48px auto', padding: '0 20px', textAlign: 'center', color: '#64748B' }}>
        Loading checkout session...
      </div>
    );
  }

  if (!trackingRecord) {
    return (
      <div style={{ maxWidth: '520px', margin: '48px auto', padding: '0 20px' }}>
        <div
          role="alert"
          style={{
            backgroundColor: '#FFFFFF',
            borderRadius: '18px',
            padding: '28px 24px',
            border: '1px solid #E2E8F0',
            textAlign: 'center',
            boxShadow: '0 8px 24px rgba(15, 23, 42, 0.06)',
          }}
        >
          <h1 style={{ fontSize: '20px', fontWeight: 700, color: '#0F172A', margin: '0 0 8px 0' }}>
            Checkout Session Not Found
          </h1>
          <p style={{ fontSize: '14px', color: '#64748B', margin: '0 0 20px 0' }}>
            We could not locate an active checkout session for this order in your browser. Please return to the menu to place an order.
          </p>
          <button
            type="button"
            onClick={() => {
              handleReturnToMenu();
            }}
            style={{
              padding: '12px 20px',
              borderRadius: '12px',
              border: 'none',
              backgroundColor: '#EA580C',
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

  return (
    <div style={{ maxWidth: '540px', margin: '28px auto 48px', padding: '0 16px' }}>
      <div style={{ marginBottom: '18px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h1 style={{ fontSize: '22px', fontWeight: 800, color: '#0F172A', margin: '0 0 4px 0' }}>
            Checkout &amp; Payment
          </h1>
          <p style={{ fontSize: '13px', color: '#64748B', margin: 0 }}>
            Pay-First Order • Verified Server Hold
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            handleReturnToMenu();
          }}
          style={{
            padding: '8px 12px',
            borderRadius: '10px',
            border: '1px solid #CBD5E1',
            backgroundColor: '#FFFFFF',
            color: '#334155',
            fontSize: '12px',
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          ← Menu
        </button>
      </div>

      <PayFirstCheckoutView
        orderId={trackingRecord.orderId}
        tenantId={trackingRecord.tenantId}
        outletId={trackingRecord.outletId}
        trackingToken={trackingRecord.trackingToken}
        apiClient={apiClient}
        onPaymentSuccess={() => {
          router.push(`/customer/orders/${encodeURIComponent(trackingRecord.orderId)}/track`);
        }}
        onReturnToMenu={handleReturnToMenu}
      />
    </div>
  );
}

export default function CustomerCheckoutPage() {
  return (
    <Suspense
      fallback={
        <div style={{ maxWidth: '520px', margin: '48px auto', padding: '0 20px', textAlign: 'center', color: '#64748B' }}>
          Loading checkout...
        </div>
      }
    >
      <CustomerCheckoutContent />
    </Suspense>
  );
}
