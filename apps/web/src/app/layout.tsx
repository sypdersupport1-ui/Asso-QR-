import React from 'react';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'ASSO QR Order — Staff Operations & Reconciliation',
  description: 'Multi-business restaurant operations, cash drawer management, reconciliation and day-close.',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          fontFamily:
            '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
          backgroundColor: '#F9FAFB',
          color: '#111827',
        }}
      >
        {children}
      </body>
    </html>
  );
}

