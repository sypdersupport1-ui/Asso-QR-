'use client';

/**
 * apps/web/src/components/admin/QrCodeSvg.tsx
 *
 * Vector SVG QR Code Renderer for Print & Screen.
 * Uses the established 'qrcode' package (QRCode.toString) to generate crisp vector SVG.
 * Authority: Task 1.4 Phase 0.2 / Phase 2 (Option A: 'qrcode' package).
 */

import { toString as qrToString } from 'qrcode';
import React, { useState, useEffect } from 'react';

export interface QrCodeSvgProps {
  value: string;
  size?: number;
  margin?: number;
  className?: string;
  style?: React.CSSProperties;
}

export const QrCodeSvg: React.FC<QrCodeSvgProps> = ({
  value,
  size = 200,
  margin = 2,
  className = '',
  style = {},
}) => {
  const [svgString, setSvgString] = useState<string>('');

  useEffect(() => {
    if (!value) {
      setSvgString('');
      return;
    }

    let isCurrent = true;
    qrToString(
      value,
      {
        type: 'svg',
        margin,
        errorCorrectionLevel: 'M',
        width: size,
      },
      (err, svg) => {
        if (!isCurrent) return;
        if (err || !svg) {
          setSvgString('');
        } else {
          setSvgString(svg);
        }
      },
    );

    return () => {
      isCurrent = false;
    };
  }, [value, margin, size]);

  if (!value || !svgString) {
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 100 100"
        width={size}
        height={size}
        className={className}
        style={{ display: 'block', backgroundColor: '#f3f4f6', borderRadius: '4px', ...style }}
      >
        <rect width="100" height="100" fill="#f3f4f6" />
        <text
          x="50"
          y="54"
          textAnchor="middle"
          fontSize="10"
          fill="#9ca3af"
          fontFamily="system-ui, -apple-system, sans-serif"
        >
          {value ? 'Loading QR...' : 'No QR Value'}
        </text>
      </svg>
    );
  }

  return (
    <div
      className={className}
      style={{
        width: size,
        height: size,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        ...style,
      }}
      dangerouslySetInnerHTML={{ __html: svgString }}
    />
  );
};
