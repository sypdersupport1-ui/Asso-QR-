'use client';

/**
 * apps/web/src/components/admin/QrPreviewModal.tsx
 *
 * QR Code Preview & Single Sticker Print Modal (ADM-003 & KG-03).
 * Recovers active token without invalidation (KG-03 Option C standard reprint).
 * Security: Zero persistent storage in localStorage/sessionStorage/IndexedDB.
 * Token held in component memory only and discarded on unmount/close.
 *
 * PHASE 2.2 PRINT ARCHITECTURE:
 * - Employs dedicated document.body React Portal (#single-sticker-print-portal) for printing.
 * - Completely suppresses the Admin UI tree, navigation, modals, and backdrop via CSS display: none.
 * - Formats sticker to standard 100mm × 145mm table-card dimensions with 74mm high-resolution SVG QR.
 * - Enforces zero page-break overflow guaranteeing EXACTLY ONE A4 page in Chrome Print.
 */

import type { ApiClient, ServiceContextItem, ServiceContextQrDetails } from '@asso/api-client';
import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';

import { QrCodeSvg } from './QrCodeSvg';

export interface QrPreviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  context: ServiceContextItem | null;
  outletName?: string;
  apiClient: ApiClient;
  staffSessionToken: string;
}

export const QrPreviewModal: React.FC<QrPreviewModalProps> = ({
  isOpen,
  onClose,
  context,
  outletName,
  apiClient,
  staffSessionToken,
}) => {
  const [qrDetails, setQrDetails] = useState<ServiceContextQrDetails | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  // Manage body class for print layout isolation
  useEffect(() => {
    if (isOpen) {
      document.body.classList.add('admin-qr-preview-open');
    } else {
      document.body.classList.remove('admin-qr-preview-open');
    }
    return () => {
      document.body.classList.remove('admin-qr-preview-open');
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !context) {
      setQrDetails(null);
      setErrorMessage(null);
      return;
    }

    let isMounted = true;
    setLoading(true);
    setErrorMessage(null);

    // Standard reprint recovery: fetches active token without rotating
    apiClient
      .getServiceContextQr(context.id, staffSessionToken)
      .then((res) => {
        if (isMounted) {
          setQrDetails(res);
        }
      })
      .catch((err: unknown) => {
        if (isMounted) {
          if (context.qr_url ?? context.qrUrl ?? context.qr_token ?? context.qrToken) {
            const token = context.qr_token ?? context.qrToken ?? '';
            const origin = typeof window !== 'undefined' ? window.location.origin : '';
            const qrUrl = context.qr_url ?? context.qrUrl ?? `${origin}/customer/${token}`;
            setQrDetails({
              id: context.id,
              context_id: context.id,
              contextId: context.id,
              label: context.label,
              token,
              raw_token: token,
              qr_payload_url: qrUrl,
              qr_url: qrUrl,
              qrUrl,
              generation: context.context_generation,
              context_generation: context.context_generation,
              contextGeneration: context.context_generation,
              outlet_id: context.outlet_id,
              outletId: context.outlet_id,
            });
          } else {
            setErrorMessage(err instanceof Error ? err.message : 'Failed to retrieve active QR code');
          }
        }
      })
      .finally(() => {
        if (isMounted) setLoading(false);
      });

    return () => {
      isMounted = false;
      setQrDetails(null);
    };
  }, [isOpen, context, apiClient, staffSessionToken]);

  if (!isOpen || !context) return null;

  const handlePrint = () => {
    window.print();
  };

  const token = qrDetails?.raw_token ?? qrDetails?.token ?? '';
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const qrScanUrl =
    qrDetails?.qr_payload_url ??
    qrDetails?.qr_url ??
    qrDetails?.qrUrl ??
    (token ? `${origin}/customer/${token}` : '');

  const displayOutletName = outletName ?? 'ASSO Restaurant';
  const displayLabel = context.label;
  const generationNumber = String(qrDetails?.generation ?? qrDetails?.context_generation ?? context.context_generation ?? 1);

  return (
    <>
      <style jsx global>{`
        /* ── Screen Styles: Portal is completely hidden on screen ── */
        @media screen {
          #single-sticker-print-portal {
            display: none !important;
            visibility: hidden !important;
            height: 0 !important;
            overflow: hidden !important;
          }
        }

        /* ── Print Styles: Dedicated single-sticker layout on A4 ── */
        @media print {
          @page {
            size: A4 portrait;
            margin: 12mm;
          }

          html,
          body {
            width: 100% !important;
            height: 100% !important;
            max-height: 100% !important;
            margin: 0 !important;
            padding: 0 !important;
            overflow: hidden !important;
            background: #ffffff !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }

          /* Completely remove the normal application DOM tree from print layout */
          body.admin-qr-preview-open > *:not(#single-sticker-print-portal) {
            display: none !important;
            height: 0 !important;
            max-height: 0 !important;
            margin: 0 !important;
            padding: 0 !important;
            overflow: hidden !important;
            visibility: hidden !important;
          }

          /* Fallback generic no-print class */
          .no-print {
            display: none !important;
          }

          /* Dedicated single-sticker print portal */
          body.admin-qr-preview-open #single-sticker-print-portal {
            display: flex !important;
            flex-direction: column !important;
            align-items: center !important;
            justify-content: center !important;
            width: 100% !important;
            height: 100% !important;
            min-height: 250mm !important;
            max-height: 100% !important;
            margin: 0 auto !important;
            padding: 0 !important;
            box-sizing: border-box !important;
            background: #ffffff !important;
            page-break-before: avoid !important;
            page-break-after: avoid !important;
            page-break-inside: avoid !important;
            break-before: avoid !important;
            break-after: avoid !important;
            break-inside: avoid !important;
            overflow: hidden !important;
          }

          /* Single Sticker Card Specifications (100mm × 145mm) */
          body.admin-qr-preview-open #single-sticker-print {
            display: flex !important;
            flex-direction: column !important;
            align-items: center !important;
            justify-content: center !important;
            text-align: center !important;
            width: 100mm !important;
            max-width: 100mm !important;
            min-height: 145mm !important;
            max-height: 152mm !important;
            box-sizing: border-box !important;
            padding: 12mm 10mm 10mm 10mm !important;
            margin: 0 auto !important;
            background-color: #ffffff !important;
            border: 2.5px dashed #111827 !important;
            border-radius: 6mm !important;
            page-break-inside: avoid !important;
            break-inside: avoid !important;
            box-shadow: none !important;
            position: relative !important;
            left: auto !important;
            top: auto !important;
            transform: none !important;
          }

          body.admin-qr-preview-open .sticker-outlet-name {
            font-size: 11pt !important;
            font-weight: 700 !important;
            color: #374151 !important;
            text-transform: uppercase !important;
            letter-spacing: 0.08em !important;
            margin: 0 0 2mm 0 !important;
            line-height: 1.2 !important;
          }

          body.admin-qr-preview-open .sticker-table-label {
            font-size: 26pt !important;
            font-weight: 900 !important;
            color: #000000 !important;
            letter-spacing: -0.02em !important;
            margin: 0 0 5mm 0 !important;
            line-height: 1.1 !important;
          }

          body.admin-qr-preview-open .sticker-qr-wrapper {
            display: flex !important;
            justify-content: center !important;
            align-items: center !important;
            margin: 0 auto 5mm auto !important;
            width: 74mm !important;
            height: 74mm !important;
          }

          body.admin-qr-preview-open .sticker-qr-wrapper svg {
            width: 74mm !important;
            height: 74mm !important;
            display: block !important;
          }

          body.admin-qr-preview-open .sticker-action-title {
            font-size: 15pt !important;
            font-weight: 800 !important;
            color: #000000 !important;
            letter-spacing: 0.02em !important;
            margin: 0 0 1.5mm 0 !important;
            line-height: 1.2 !important;
          }

          body.admin-qr-preview-open .sticker-action-subtitle {
            font-size: 9.5pt !important;
            font-weight: 600 !important;
            color: #4b5563 !important;
            letter-spacing: 0.01em !important;
            line-height: 1.2 !important;
            margin: 0 0 3mm 0 !important;
          }

          body.admin-qr-preview-open .sticker-meta-footer {
            font-size: 8pt !important;
            font-weight: 500 !important;
            color: #9ca3af !important;
            display: flex !important;
            justify-content: space-between !important;
            width: 100% !important;
            border-top: 0.5px solid #e5e7eb !important;
            padding-top: 2mm !important;
            margin-top: 1mm !important;
          }
        }
      `}</style>

      {/* Screen Modal Dialog (Hidden on Print via .no-print) */}
      <div
        className="no-print"
        style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          backgroundColor: 'rgba(0, 0, 0, 0.5)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1000,
          padding: '16px',
        }}
      >
        <div
          className="no-print"
          style={{
            backgroundColor: '#ffffff',
            borderRadius: '12px',
            width: '100%',
            maxWidth: '460px',
            boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              padding: '18px 24px',
              borderBottom: '1px solid #e5e7eb',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <div>
              <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 600, color: '#111827' }}>
                QR Code Preview
              </h3>
              <p style={{ margin: '2px 0 0 0', fontSize: '13px', color: '#6b7280' }}>
                Standard Reprint (KG-03 Option C)
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              style={{
                background: 'none',
                border: 'none',
                fontSize: '20px',
                cursor: 'pointer',
                color: '#6b7280',
              }}
            >
              ×
            </button>
          </div>

          <div style={{ padding: '24px', textAlign: 'center' }}>
            {errorMessage && (
              <div
                style={{
                  marginBottom: '16px',
                  padding: '12px',
                  backgroundColor: '#fef2f2',
                  border: '1px solid #f87171',
                  borderRadius: '6px',
                  color: '#b91c1c',
                  fontSize: '14px',
                }}
              >
                {errorMessage}
              </div>
            )}

            {loading ? (
              <div style={{ padding: '48px 0', color: '#6b7280', fontSize: '14px' }}>
                Loading QR code details...
              </div>
            ) : qrDetails ? (
              <div>
                {/* On-screen Sticker Preview */}
                <div
                  id="single-sticker-screen-preview"
                  style={{
                    border: '2px dashed #d1d5db',
                    borderRadius: '12px',
                    padding: '24px 20px',
                    backgroundColor: '#ffffff',
                    display: 'inline-block',
                    margin: '0 auto',
                    width: '100%',
                    maxWidth: '320px',
                    boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.05)',
                    boxSizing: 'border-box',
                  }}
                >
                  <div style={{ fontSize: '13px', fontWeight: 700, color: '#4b5563', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                    {displayOutletName}
                  </div>
                  <div style={{ fontSize: '24px', fontWeight: 900, color: '#111827', margin: '4px 0 16px 0' }}>
                    {displayLabel}
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'center', margin: '0 auto' }}>
                    <QrCodeSvg value={qrScanUrl} size={200} />
                  </div>

                  <div style={{ marginTop: '14px', fontSize: '15px', fontWeight: 800, color: '#111827' }}>
                    Scan to Order
                  </div>
                  <div style={{ fontSize: '11px', fontWeight: 500, color: '#6b7280', marginTop: '2px' }}>
                    No App Required • Fast & Contactless
                  </div>
                </div>

                <div style={{ marginTop: '20px', textAlign: 'left', backgroundColor: '#f9fafb', padding: '12px', borderRadius: '6px', fontSize: '12px' }}>
                  <div style={{ color: '#4b5563', marginBottom: '4px' }}>
                    <strong>Scan URL:</strong>{' '}
                    <span style={{ fontFamily: 'monospace', wordBreak: 'break-all', color: '#1f2937' }}>
                      {qrScanUrl}
                    </span>
                  </div>
                  <div style={{ color: '#6b7280' }}>
                    Generation: {generationNumber} • Token:{' '}
                    <span style={{ fontFamily: 'monospace' }}>
                      {(qrDetails.raw_token ?? qrDetails.token).slice(0, 8)}...
                    </span>
                  </div>
                </div>
              </div>
            ) : null}

            <div
              className="no-print"
              style={{
                display: 'flex',
                justifyContent: 'flex-end',
                gap: '12px',
                marginTop: '24px',
                borderTop: '1px solid #e5e7eb',
                paddingTop: '18px',
              }}
            >
              <button
                type="button"
                onClick={onClose}
                style={{
                  padding: '8px 16px',
                  fontSize: '14px',
                  fontWeight: 500,
                  color: '#374151',
                  backgroundColor: '#f3f4f6',
                  border: '1px solid #d1d5db',
                  borderRadius: '6px',
                  cursor: 'pointer',
                }}
              >
                Close
              </button>
              <button
                type="button"
                onClick={handlePrint}
                disabled={loading || !qrDetails}
                style={{
                  padding: '8px 18px',
                  fontSize: '14px',
                  fontWeight: 600,
                  color: '#ffffff',
                  backgroundColor: '#1f2937',
                  border: 'none',
                  borderRadius: '6px',
                  cursor: loading || !qrDetails ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                🖨️ Print Sticker
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Dedicated Single-Sticker Print Portal (Direct child of document.body) */}
      {mounted &&
        qrDetails &&
        typeof document !== 'undefined' &&
        createPortal(
          <div id="single-sticker-print-portal" aria-hidden="true">
            <div id="single-sticker-print">
              <div className="sticker-outlet-name">{displayOutletName}</div>
              <div className="sticker-table-label">{displayLabel}</div>

              <div className="sticker-qr-wrapper">
                <QrCodeSvg value={qrScanUrl} size={280} />
              </div>

              <div className="sticker-action-title">Scan to Order</div>
              <div className="sticker-action-subtitle">No App Required • Fast & Contactless</div>

              <div className="sticker-meta-footer">
                <span>Powered by ASSO</span>
                <span>Gen {generationNumber}</span>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
};

