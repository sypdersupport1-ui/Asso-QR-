'use client';

/**
 * apps/web/src/app/customer/page.tsx
 *
 * Customer QR Bootstrap fallback page supporting /customer?qr=<token> query parameter format.
 */

import { useRouter, useSearchParams } from 'next/navigation';
import React, { Suspense, useEffect } from 'react';

import { QrBootstrapView } from '../../components/customer/QrBootstrapView';

function CustomerQrContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const token = searchParams.get('qr') ?? searchParams.get('token');

  useEffect(() => {
    if (token) {
      router.replace(`/customer/${encodeURIComponent(token)}`);
    }
  }, [token, router]);

  if (token) {
    return <QrBootstrapView token={token} />;
  }

  return (
    <div style={{ maxWidth: '480px', margin: '64px auto', padding: '0 20px', textAlign: 'center' }}>
      <div style={{ fontSize: '48px', marginBottom: '16px' }}>📱</div>
      <h2 style={{ fontSize: '20px', fontWeight: 700, color: '#111827', margin: '0 0 8px 0' }}>
        Please Scan a Table QR Code
      </h2>
      <p style={{ fontSize: '14px', color: '#6b7280', margin: '0 0 24px 0' }}>
        To view the menu and place an order, scan the QR code located on your dining table.
      </p>
    </div>
  );
}

export default function CustomerQrPage() {
  return (
    <Suspense
      fallback={
        <div style={{ maxWidth: '480px', margin: '64px auto', padding: '0 20px', textAlign: 'center', color: '#6b7280' }}>
          Loading table QR...
        </div>
      }
    >
      <CustomerQrContent />
    </Suspense>
  );
}
