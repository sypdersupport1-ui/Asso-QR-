/**
 * apps/web/src/components/staff/UnallocatedReceiptAgingView.tsx
 *
 * Interface 9: Unallocated External Receipts Aging Report
 * Authority: SP-17 Choice 17.4, PO-DIR-2E.5-REMAINING-IMPLEMENTATION-01
 *
 * Displays aging brackets (<24h, 24-48h, 48h-7d, >7d) for unallocated
 * customer payments in external_money_receipts, enabling proactive manager resolution.
 */

import { useState, useEffect, type FC } from 'react';
import type { ApiClient } from '@asso/api-client';

export interface AgingBucketItem {
  label: string;
  totalPaise?: number;
  count: number;
}

export interface UnallocatedReceiptItem {
  receiptId: string;
  receiptNumber: string;
  originalMethod: string;
  receivedAt: string;
  ageHours: number;
  amountPaise: number;
  remainingPaise: number;
}

export interface UnallocatedAgingReport {
  buckets?: AgingBucketItem[];
  receipts?: UnallocatedReceiptItem[];
  totalUnallocatedCount?: number;
  totalUnallocatedPaise?: number;
}

export interface UnallocatedReceiptAgingViewProps {
  outletId: string;
  staffSessionToken: string;
  apiClient: ApiClient;
}

export const UnallocatedReceiptAgingView: FC<UnallocatedReceiptAgingViewProps> = ({
  outletId,
  staffSessionToken,
  apiClient,
}) => {
  const [report, setReport] = useState<UnallocatedAgingReport | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const formatINR = (paise = 0) => {
    const absVal = Math.abs(paise) / 100;
    return `₹${absVal.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };

  const loadReport = async () => {
    try {
      setLoading(true);
      setError(null);
      const res = (await apiClient.getUnallocatedReceiptAgingReport(outletId, staffSessionToken)) as UnallocatedAgingReport | null;
      setReport(res);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load aging report';
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadReport();
  }, [outletId, staffSessionToken]);

  const getBucketColor = (label: string) => {
    switch (label) {
      case '<24h':
        return { bg: '#EFF6FF', text: '#1E40AF', border: '#BFDBFE' };
      case '24-48h':
        return { bg: '#FEF3C7', text: '#92400E', border: '#FDE68A' };
      case '48h-7d':
        return { bg: '#FFEDD5', text: '#9A3412', border: '#FED7AA' };
      case '>7d':
        return { bg: '#FEE2E2', text: '#991B1B', border: '#FECACA' };
      default:
        return { bg: '#F3F4F6', text: '#4B5563', border: '#E5E7EB' };
    }
  };

  const bucketsList: AgingBucketItem[] = report?.buckets ?? [];
  const receiptsList: UnallocatedReceiptItem[] = report?.receipts ?? [];

  return (
    <div style={{ padding: '1.5rem', fontFamily: 'system-ui, sans-serif', maxWidth: '1200px', margin: '0 auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <h2 style={{ margin: 0, color: '#111827', fontSize: '1.5rem' }}>Unallocated Receipts Aging Report</h2>
          <p style={{ margin: '0.25rem 0 0', color: '#6B7280', fontSize: '0.875rem' }}>
            Aging distribution of unallocated customer money receipts awaiting replacement order or refund resolution.
          </p>
        </div>
        <button
          onClick={() => { void loadReport(); }}
          disabled={loading}
          style={{
            padding: '0.5rem 1rem',
            background: '#2563EB',
            color: '#FFFFFF',
            border: 'none',
            borderRadius: '0.375rem',
            fontWeight: 500,
            cursor: 'pointer',
          }}
        >
          {loading ? 'Refreshing...' : 'Refresh Report'}
        </button>
      </div>

      {error && (
        <div style={{ padding: '1rem', background: '#FEE2E2', color: '#991B1B', borderRadius: '0.5rem', marginBottom: '1.5rem' }}>
          <strong>Error:</strong> {error}
        </div>
      )}

      {loading && !report && (
        <div style={{ padding: '3rem', textAlign: 'center', color: '#6B7280' }}>Loading aging buckets...</div>
      )}

      {report && (
        <>
          {/* Aging Buckets Banner */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '1rem', marginBottom: '1.5rem' }}>
            {bucketsList.map((b) => {
              const colors = getBucketColor(b.label);
              return (
                <div
                  key={b.label}
                  style={{
                    background: colors.bg,
                    border: `1px solid ${colors.border}`,
                    borderRadius: '0.5rem',
                    padding: '1.25rem',
                    boxShadow: '0 1px 2px rgba(0,0,0,0.05)',
                  }}
                >
                  <div style={{ fontSize: '0.875rem', fontWeight: 600, color: colors.text }}>Age Bracket: {b.label}</div>
                  <div style={{ fontSize: '1.5rem', fontWeight: 700, color: colors.text, marginTop: '0.25rem' }}>
                    {formatINR(b.totalPaise ?? 0)}
                  </div>
                  <div style={{ fontSize: '0.75rem', color: colors.text, marginTop: '0.25rem', opacity: 0.9 }}>
                    {String(b.count)} unallocated {b.count === 1 ? 'receipt' : 'receipts'}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Itemized Unallocated Receipts List */}
          <div style={{ background: '#FFFFFF', border: '1px solid #E5E7EB', borderRadius: '0.5rem', overflow: 'hidden', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' }}>
            <div style={{ padding: '1rem 1.25rem', borderBottom: '1px solid #E5E7EB', background: '#F9FAFB', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: '1rem', color: '#111827' }}>
                Unresolved Customer Receipts ({String(report.totalUnallocatedCount ?? 0)})
              </h3>
              <div style={{ fontSize: '0.875rem', fontWeight: 700, color: '#111827' }}>
                Total Outstanding: {formatINR(report.totalUnallocatedPaise ?? 0)}
              </div>
            </div>

            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.875rem' }}>
                <thead>
                  <tr style={{ background: '#F9FAFB', borderBottom: '1px solid #E5E7EB', color: '#4B5563' }}>
                    <th style={{ padding: '0.75rem 1rem' }}>Receipt Number</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Method</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Received At</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Age</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Original Amount</th>
                    <th style={{ padding: '0.75rem 1rem', fontWeight: 700 }}>Unallocated Balance</th>
                  </tr>
                </thead>
                <tbody>
                  {receiptsList.map((r) => {
                    let badgeBg = '#EFF6FF';
                    let badgeText = '#1E40AF';
                    if (r.ageHours >= 168) {
                      badgeBg = '#FEE2E2';
                      badgeText = '#991B1B';
                    } else if (r.ageHours >= 48) {
                      badgeBg = '#FFEDD5';
                      badgeText = '#9A3412';
                    } else if (r.ageHours >= 24) {
                      badgeBg = '#FEF3C7';
                      badgeText = '#92400E';
                    }

                    return (
                      <tr key={r.receiptId} style={{ borderBottom: '1px solid #F3F4F6' }}>
                        <td style={{ padding: '0.75rem 1rem', fontWeight: 600, fontFamily: 'monospace' }}>{r.receiptNumber}</td>
                        <td style={{ padding: '0.75rem 1rem' }}>{r.originalMethod}</td>
                        <td style={{ padding: '0.75rem 1rem' }}>{new Date(r.receivedAt).toLocaleString()}</td>
                        <td style={{ padding: '0.75rem 1rem' }}>
                          <span style={{
                            display: 'inline-block',
                            padding: '0.2rem 0.5rem',
                            borderRadius: '0.25rem',
                            fontSize: '0.75rem',
                            fontWeight: 600,
                            background: badgeBg,
                            color: badgeText,
                          }}>
                            {String(r.ageHours)} hours
                          </span>
                        </td>
                        <td style={{ padding: '0.75rem 1rem', color: '#6B7280' }}>{formatINR(r.amountPaise)}</td>
                        <td style={{ padding: '0.75rem 1rem', fontWeight: 700, color: '#111827' }}>{formatINR(r.remainingPaise)}</td>
                      </tr>
                    );
                  })}
                  {receiptsList.length === 0 && (
                    <tr>
                      <td colSpan={6} style={{ padding: '2.5rem', textAlign: 'center', color: '#9CA3AF' }}>
                        No unallocated external money receipts pending resolution.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
