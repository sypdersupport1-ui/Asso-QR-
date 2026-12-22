'use client';

/**
 * apps/web/src/app/admin/tables/print/page.tsx
 *
 * Bulk Printable QR Sticker Sheet Engine (ADM-003 & KG-03).
 * Renders high-contrast vector SVG QR codes for physical table placement.
 * Features:
 * - Direct integration with POST /admin/v1/service-contexts/bulk-qr
 * - Strict 50 contexts batch cap enforcement with user warning banner
 * - Environment-aware canonical onboarding URLs and print-optimized stylesheets
 * - Zero browser storage persistence (tokens held in memory only)
 */

import type { ServiceContextQrDetails, BulkQrExportResponse } from '@asso/api-client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import React, { useState, useEffect, useMemo, Suspense } from 'react';

import { QrCodeSvg } from '../../../../components/admin/QrCodeSvg';
import { useStaff } from '../../../../context/StaffContext';

function TablesPrintContent() {
  const searchParams = useSearchParams();
  const outletIdParam = searchParams.get('outlet_id') ?? '';
  const contextIdsParam = searchParams.get('context_ids') ?? '';

  const { staffSessionToken, apiClient: staffApiClient, outletId: staffOutletId } = useStaff();
  const effectiveApiClient = staffApiClient;
  const effectiveToken = staffSessionToken;

  const [outlets, setOutlets] = useState<{ id: string; name: string }[]>([]);
  const [selectedOutletId, setSelectedOutletId] = useState(outletIdParam !== '' ? outletIdParam : staffOutletId);
  const [contexts, setContexts] = useState<ServiceContextQrDetails[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [gridColumns, setGridColumns] = useState<2 | 3>(3);

  // Parse context IDs from query parameter
  const requestedContextIds = useMemo(() => {
    if (!contextIdsParam) return [];
    return contextIdsParam
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }, [contextIdsParam]);

  const isOverBatchLimit = requestedContextIds.length > 50;

  // Load Outlets
  useEffect(() => {
    let isMounted = true;
    effectiveApiClient
      .listOutlets(effectiveToken)
      .then((res: unknown) => {
        if (!isMounted) return;
        const list: { id: string; name: string }[] = Array.isArray(res)
          ? (res as { id: string; name: string }[])
          : ((res as { outlets?: { id: string; name: string }[] }).outlets ?? []);
        setOutlets(list);
        if (list.length > 0 && !selectedOutletId) {
          const first = list[0];
          if (first) {
            setSelectedOutletId(first.id);
          }
        }
      })
      .catch((err: unknown) => {
        if (!isMounted) return;
        setErrorMessage(err instanceof Error ? err.message : 'Failed to fetch outlets');
      });
    return () => {
      isMounted = false;
    };
  }, [effectiveApiClient, effectiveToken, selectedOutletId]);

  // Load Contexts via dedicated POST /admin/v1/service-contexts/bulk-qr
  useEffect(() => {
    if (isOverBatchLimit) {
      setLoading(false);
      return;
    }

    let isMounted = true;
    setLoading(true);
    setErrorMessage(null);

    const payload: { contextIds?: string[]; outletId?: string } = {};
    if (requestedContextIds.length > 0) {
      payload.contextIds = requestedContextIds;
    }
    if (selectedOutletId) {
      payload.outletId = selectedOutletId;
    }

    effectiveApiClient
      .getAdminServiceContextsBulkQr(payload, effectiveToken)
      .then((res: BulkQrExportResponse) => {
        if (!isMounted) return;
        setContexts(res.contexts);
      })
      .catch((err: unknown) => {
        if (!isMounted) return;
        setErrorMessage(err instanceof Error ? err.message : 'Failed to fetch bulk sticker data');
      })
      .finally(() => {
        if (isMounted) setLoading(false);
      });

    return () => {
      isMounted = false;
      // Zero persistent storage: clear memory on unmount
      setContexts([]);
    };
  }, [effectiveApiClient, effectiveToken, selectedOutletId, requestedContextIds, isOverBatchLimit]);

  const selectedOutlet = useMemo(() => {
    return outlets.find((o) => o.id === selectedOutletId);
  }, [outlets, selectedOutletId]);

  const handlePrint = () => {
    window.print();
  };

  const getCanonicalScanUrl = (ctx: ServiceContextQrDetails) => {
    if (ctx.qr_url) {
      return ctx.qr_url;
    }
    const token = ctx.raw_token ?? ctx.token;
    if (!token) return '';
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    return `${origin}/customer/${encodeURIComponent(token)}`;
  };

  return (
    <>
      <style jsx global>{`
        @media print {
          @page {
            size: A4 portrait;
            margin: 12mm;
          }
          body {
            background-color: #ffffff !important;
            color: #000000 !important;
            margin: 0 !important;
            padding: 0 !important;
          }
          .no-print {
            display: none !important;
          }
          .print-sheet-container {
            padding: 0 !important;
            max-width: 100% !important;
            margin: 0 !important;
          }
          .sticker-card {
            box-shadow: none !important;
            border: 2px dashed #000000 !important;
            break-inside: avoid !important;
            page-break-inside: avoid !important;
            background-color: #ffffff !important;
          }
        }
      `}</style>

      {/* Floating Control Bar (Hidden during printing) */}
      <div
        className="no-print"
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 100,
          backgroundColor: '#ffffff',
          borderBottom: '1px solid #e5e7eb',
          padding: '14px 24px',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '16px',
          boxShadow: '0 1px 3px 0 rgba(0, 0, 0, 0.05)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap' }}>
          <Link
            href="/admin/tables"
            style={{
              color: '#4b5563',
              textDecoration: 'none',
              fontSize: '14px',
              fontWeight: 500,
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
            }}
          >
            ← Back to Tables
          </Link>

          <span style={{ color: '#d1d5db' }}>|</span>

          <div>
            <label style={{ fontSize: '13px', fontWeight: 600, color: '#374151', marginRight: '8px' }}>
              Outlet:
            </label>
            <select
              value={selectedOutletId}
              onChange={(e) => {
                setSelectedOutletId(e.target.value);
              }}
              style={{
                padding: '6px 10px',
                fontSize: '13px',
                border: '1px solid #d1d5db',
                borderRadius: '6px',
                backgroundColor: '#ffffff',
              }}
            >
              {outlets.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label style={{ fontSize: '13px', fontWeight: 600, color: '#374151', marginRight: '8px' }}>
              Grid:
            </label>
            <button
              type="button"
              onClick={() => {
                setGridColumns(2);
              }}
              style={{
                padding: '5px 10px',
                fontSize: '12px',
                fontWeight: gridColumns === 2 ? 600 : 400,
                backgroundColor: gridColumns === 2 ? '#1f2937' : '#f3f4f6',
                color: gridColumns === 2 ? '#ffffff' : '#374151',
                border: '1px solid #d1d5db',
                borderRadius: '4px 0 0 4px',
                cursor: 'pointer',
              }}
            >
              2 Columns
            </button>
            <button
              type="button"
              onClick={() => {
                setGridColumns(3);
              }}
              style={{
                padding: '5px 10px',
                fontSize: '12px',
                fontWeight: gridColumns === 3 ? 600 : 400,
                backgroundColor: gridColumns === 3 ? '#1f2937' : '#f3f4f6',
                color: gridColumns === 3 ? '#ffffff' : '#374151',
                border: '1px solid #d1d5db',
                borderLeft: 'none',
                borderRadius: '0 4px 4px 0',
                cursor: 'pointer',
              }}
            >
              3 Columns
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <span style={{ fontSize: '13px', color: '#6b7280' }}>
            {contexts.length} {contexts.length === 1 ? 'sticker' : 'stickers'} ready
          </span>

          <button
            type="button"
            onClick={handlePrint}
            disabled={loading || contexts.length === 0 || isOverBatchLimit}
            style={{
              padding: '9px 20px',
              fontSize: '14px',
              fontWeight: 600,
              color: '#ffffff',
              backgroundColor: '#1f2937',
              border: 'none',
              borderRadius: '8px',
              cursor: loading || contexts.length === 0 || isOverBatchLimit ? 'not-allowed' : 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              boxShadow: '0 1px 2px 0 rgba(0, 0, 0, 0.05)',
              opacity: loading || contexts.length === 0 || isOverBatchLimit ? 0.6 : 1,
            }}
          >
            🖨️ Print Sheet
          </button>
        </div>
      </div>

      {/* Sheet Content Container */}
      <div
        className="print-sheet-container"
        style={{
          maxWidth: '1000px',
          margin: '24px auto',
          padding: '0 16px',
        }}
      >
        {isOverBatchLimit && (
          <div
            className="no-print"
            style={{
              marginBottom: '20px',
              padding: '16px',
              backgroundColor: '#fef2f2',
              border: '1px solid #f87171',
              borderRadius: '8px',
              color: '#b91c1c',
              fontSize: '14px',
              lineHeight: '1.5',
            }}
          >
            <strong>⚠️ Batch Limit Exceeded:</strong> A maximum of 50 contexts can be printed in a single sticker sheet batch. You requested {String(requestedContextIds.length)} contexts.{' '}
            <Link href="/admin/tables" style={{ color: '#b91c1c', fontWeight: 600, textDecoration: 'underline' }}>
              Return to Tables & Service Contexts
            </Link>{' '}
            and select 50 or fewer contexts.
          </div>
        )}

        {errorMessage && (
          <div
            className="no-print"
            style={{
              marginBottom: '20px',
              padding: '14px',
              backgroundColor: '#fef2f2',
              border: '1px solid #f87171',
              borderRadius: '8px',
              color: '#b91c1c',
              fontSize: '14px',
            }}
          >
            {errorMessage}
          </div>
        )}

        {loading ? (
          <div className="no-print" style={{ padding: '64px', textAlign: 'center', color: '#6b7280' }}>
            Loading printable sticker sheet...
          </div>
        ) : contexts.length === 0 && !isOverBatchLimit ? (
          <div className="no-print" style={{ padding: '64px', textAlign: 'center' }}>
            <p style={{ fontSize: '16px', color: '#374151' }}>
              No active tables or service contexts available for printing in {selectedOutlet?.name ?? 'this outlet'}.
            </p>
            <Link
              href="/admin/tables"
              style={{
                color: '#2563eb',
                textDecoration: 'none',
                fontWeight: 600,
                marginTop: '12px',
                display: 'inline-block',
              }}
            >
              Add Tables in Admin
            </Link>
          </div>
        ) : (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: `repeat(${String(gridColumns)}, minmax(0, 1fr))`,
              gap: '20px',
            }}
          >
            {contexts.map((ctx) => {
              const scanUrl = getCanonicalScanUrl(ctx);
              const gen = String(ctx.context_generation);

              return (
                <div
                  key={ctx.context_id}
                  className="sticker-card"
                  style={{
                    border: '2px dashed #9ca3af',
                    borderRadius: '12px',
                    padding: '24px 20px',
                    backgroundColor: '#ffffff',
                    textAlign: 'center',
                    boxShadow: '0 2px 4px 0 rgba(0, 0, 0, 0.05)',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    minHeight: '340px',
                  }}
                >
                  {/* Outlet Branding */}
                  <div
                    style={{
                      fontSize: '13px',
                      fontWeight: 600,
                      color: '#4b5563',
                      textTransform: 'uppercase',
                      letterSpacing: '0.06em',
                      marginBottom: '4px',
                    }}
                  >
                    {selectedOutlet?.name ?? 'ASSO Restaurant'}
                  </div>

                  {/* Context Label (Desk / Table Number) */}
                  <div
                    style={{
                      fontSize: '28px',
                      fontWeight: 800,
                      color: '#111827',
                      marginBottom: '16px',
                    }}
                  >
                    {ctx.label}
                  </div>

                  {/* Vector SVG QR Code */}
                  <div style={{ display: 'flex', justifyContent: 'center', margin: '4px auto' }}>
                    <QrCodeSvg value={scanUrl} size={180} />
                  </div>

                  {/* Scan Instructions */}
                  <div style={{ marginTop: '16px' }}>
                    <div style={{ fontSize: '15px', fontWeight: 700, color: '#111827' }}>
                      Scan to Order
                    </div>
                    <div style={{ fontSize: '11px', color: '#6b7280', marginTop: '2px' }}>
                      Camera or UPI App • No Download Needed
                    </div>
                    <div
                      style={{
                        fontSize: '9px',
                        color: '#9ca3af',
                        marginTop: '8px',
                        fontFamily: 'monospace',
                        wordBreak: 'break-all',
                      }}
                    >
                      Gen {gen} • {scanUrl}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}

export default function TablesPrintPage() {
  return (
    <Suspense
      fallback={
        <div style={{ padding: '64px', textAlign: 'center', color: '#6b7280' }}>
          Loading sticker sheet...
        </div>
      }
    >
      <TablesPrintContent />
    </Suspense>
  );
}
