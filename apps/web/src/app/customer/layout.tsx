'use client';

/**
 * apps/web/src/app/customer/layout.tsx
 *
 * Customer QR Ordering Shell Layout.
 * Wraps all /customer/* routes with CustomerSessionProvider and CartProvider.
 * Displays an explicit DEMO banner ONLY when local mock mode is active (never in production).
 */

import type { ReactNode } from 'react';

import { CartProvider } from '../../context/CartContext';
import { CustomerSessionProvider } from '../../context/CustomerSessionContext';
import { isLocalMockMode } from '../../lib/customer-api';

export default function CustomerLayout({ children }: { children: ReactNode }) {
  const mockMode = isLocalMockMode();

  return (
    <CustomerSessionProvider>
      <CartProvider>
        <div
          style={{
            minHeight: '100vh',
            backgroundColor: '#F8FAFC',
            color: '#0F172A',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          {mockMode && (
            <div
              role="status"
              data-testid="demo-mode-banner"
              style={{
                backgroundColor: '#FEF3C7',
                borderBottom: '1px solid #F59E0B',
                color: '#92400E',
                padding: '6px 16px',
                fontSize: '12px',
                fontWeight: 600,
                textAlign: 'center',
                letterSpacing: '0.02em',
              }}
            >
              DEMO MODE — Local Mock API (127.0.0.1:4010) • Simulated Payments Only • No Real Charges
            </div>
          )}
          <main style={{ flex: 1, width: '100%' }}>{children}</main>
        </div>
      </CartProvider>
    </CustomerSessionProvider>
  );
}
