'use client';

import type { ReactNode } from 'react';
import { CartProvider } from '../../context/CartContext';
import { CustomerSessionProvider } from '../../context/CustomerSessionContext';
import { isLocalMockMode } from '../../lib/customer-api';

export default function UniversalOrderLayout({ children }: { children: ReactNode }) {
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
              }}
            >
              DEMO MODE — Local Mock API • Simulated Payments Only • No Real Charges
            </div>
          )}
          <main style={{ flex: 1, width: '100%' }}>{children}</main>
        </div>
      </CartProvider>
    </CustomerSessionProvider>
  );
}
