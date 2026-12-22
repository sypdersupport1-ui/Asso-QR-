'use client';

/**
 * apps/web/src/components/customer/QrBootstrapView.tsx
 *
 * Customer QR Token Bootstrap & Table Resolution Screen.
 * Authority: Task 1.2 Phase 3 §4, AGENTS.md §2.1, §8
 *
 * Security Invariants:
 * - Never puts guest_session_token or tracking tokens in URL query parameters.
 * - Never logs authentication tokens to console.
 */

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type FC } from 'react';

import { useCart } from '../../context/CartContext';
import { useCustomerSession } from '../../context/CustomerSessionContext';
import type { StoredCustomerSession } from '../../lib/customer-api';

export interface QrBootstrapViewProps {
  token: string;
}

export const QrBootstrapView: FC<QrBootstrapViewProps> = ({ token }) => {
  const router = useRouter();
  const { resolveQrSession } = useCustomerSession();
  const { setSessionScope } = useCart();

  const [resolved, setResolved] = useState<StoredCustomerSession | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const runBootstrap = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const stored = await resolveQrSession(token, true);
      setSessionScope(token);
      setResolved(stored);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'This QR code could not be verified.';
      setErrorMessage(msg);
      setResolved(null);
    } finally {
      setLoading(false);
    }
  }, [resolveQrSession, setSessionScope, token]);

  useEffect(() => {
    void runBootstrap();
  }, [runBootstrap]);

  // Smooth redirect to menu once QR context is resolved (clean URL without tokens)
  useEffect(() => {
    if (!resolved) return;
    const timer = setTimeout(() => {
      router.replace(`/customer/${encodeURIComponent(token)}/menu`);
    }, 900);
    return () => {
      clearTimeout(timer);
    };
  }, [resolved, router, token]);

  if (loading) {
    return (
      <div
        style={{
          maxWidth: '460px',
          margin: '56px auto',
          padding: '0 20px',
        }}
      >
        <div
          style={{
            backgroundColor: '#FFFFFF',
            borderRadius: '20px',
            padding: '32px 24px',
            boxShadow: '0 10px 30px rgba(15, 23, 42, 0.08)',
            border: '1px solid #E2E8F0',
            textAlign: 'center',
          }}
        >
          <div
            style={{
              width: '56px',
              height: '56px',
              borderRadius: '16px',
              backgroundColor: '#FEF3C7',
              margin: '0 auto 18px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '26px',
            }}
          >
            🍽️
          </div>
          <h1 style={{ fontSize: '20px', fontWeight: 700, margin: '0 0 8px 0', color: '#0F172A' }}>
            Connecting to your table...
          </h1>
          <p style={{ fontSize: '14px', color: '#64748B', margin: '0 0 24px 0' }}>
            Verifying QR code and loading the live menu.
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div style={{ height: '14px', borderRadius: '8px', backgroundColor: '#F1F5F9', width: '75%', margin: '0 auto' }} />
            <div style={{ height: '14px', borderRadius: '8px', backgroundColor: '#F1F5F9', width: '55%', margin: '0 auto' }} />
          </div>
        </div>
      </div>
    );
  }

  if (errorMessage || !resolved) {
    return (
      <div
        style={{
          maxWidth: '460px',
          margin: '56px auto',
          padding: '0 20px',
        }}
      >
        <div
          role="alert"
          data-testid="qr-bootstrap-error"
          style={{
            backgroundColor: '#FFFFFF',
            borderRadius: '20px',
            padding: '32px 24px',
            boxShadow: '0 10px 30px rgba(15, 23, 42, 0.08)',
            border: '1px solid #FECACA',
            textAlign: 'center',
          }}
        >
          <div
            style={{
              width: '56px',
              height: '56px',
              borderRadius: '50%',
              backgroundColor: '#FEE2E2',
              color: '#B91C1C',
              margin: '0 auto 16px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '26px',
              fontWeight: 700,
            }}
          >
            !
          </div>
          <h1 style={{ fontSize: '20px', fontWeight: 700, margin: '0 0 8px 0', color: '#991B1B' }}>
            QR Code Unavailable
          </h1>
          <p style={{ fontSize: '14px', color: '#475569', margin: '0 0 12px 0', lineHeight: 1.5 }}>
            {errorMessage ?? 'This QR code is invalid, revoked, or no longer active.'}
          </p>
          <p style={{ fontSize: '13px', color: '#64748B', margin: '0 0 24px 0' }}>
            Please scan the QR code printed on your table stand again or ask restaurant staff for assistance.
          </p>
          <button
            type="button"
            onClick={() => {
              void runBootstrap();
            }}
            style={{
              width: '100%',
              padding: '12px 18px',
              borderRadius: '12px',
              border: 'none',
              backgroundColor: '#0F172A',
              color: '#FFFFFF',
              fontSize: '15px',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Try Again
          </button>
        </div>
      </div>
    );
  }

  const { business, outlet, service_context: serviceContext } = resolved.context;

  return (
    <div
      style={{
        maxWidth: '460px',
        margin: '56px auto',
        padding: '0 20px',
      }}
    >
      <div
        data-testid="qr-bootstrap-success"
        style={{
          backgroundColor: '#FFFFFF',
          borderRadius: '20px',
          padding: '32px 24px',
          boxShadow: '0 10px 30px rgba(15, 23, 42, 0.08)',
          border: '1px solid #D1FAE5',
          textAlign: 'center',
        }}
      >
        <div
          style={{
            display: 'inline-block',
            padding: '6px 14px',
            borderRadius: '999px',
            backgroundColor: '#ECFDF5',
            color: '#047857',
            fontSize: '12px',
            fontWeight: 700,
            marginBottom: '14px',
            letterSpacing: '0.03em',
          }}
        >
          ✓ TABLE VERIFIED
        </div>
        <h1 style={{ fontSize: '24px', fontWeight: 800, margin: '0 0 6px 0', color: '#0F172A' }}>
          {business.name}
        </h1>
        <p style={{ fontSize: '14px', color: '#475569', margin: '0 0 20px 0' }}>{outlet.name}</p>

        <div
          style={{
            backgroundColor: '#F8FAFC',
            border: '1px solid #E2E8F0',
            borderRadius: '14px',
            padding: '14px 16px',
            marginBottom: '22px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <span style={{ fontSize: '13px', color: '#64748B', fontWeight: 500 }}>Service Context</span>
          <span style={{ fontSize: '15px', color: '#0F172A', fontWeight: 700 }}>
            {serviceContext.label} • {serviceContext.type}
          </span>
        </div>

        <button
          type="button"
          onClick={() => {
            router.replace(`/customer/${encodeURIComponent(token)}/menu`);
          }}
          style={{
            width: '100%',
            padding: '14px 18px',
            borderRadius: '12px',
            border: 'none',
            backgroundColor: '#EA580C',
            color: '#FFFFFF',
            fontSize: '16px',
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          Open Menu →
        </button>
        <p style={{ fontSize: '12px', color: '#94A3B8', margin: '12px 0 0 0' }}>
          Redirecting to the menu automatically...
        </p>
      </div>
    </div>
  );
};
