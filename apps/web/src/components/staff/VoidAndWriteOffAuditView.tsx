/**
 * apps/web/src/components/staff/VoidAndWriteOffAuditView.tsx
 *
 * Interface 8: Void and Write-Off Audit Report
 * Authority: SP-17 Choice 17.4, PO-DIR-2E.5-REMAINING-IMPLEMENTATION-01
 *
 * Displays itemized audit log of:
 * - Payment voids (Q-024)
 * - Bill write-offs (walkouts / uncollectible deficits)
 * - Payment refunds (Option 4A/3B)
 * - Order cancellations by staff
 */

import { useState, useEffect, type FC } from 'react';
import type { ApiClient } from '@asso/api-client';

export interface VoidItem {
  voidId: string;
  paymentId: string;
  amountPaise: number;
  paymentMethod: string;
  reason: string;
  voidedByStaffId: string;
  voidedAt: string;
}

export interface WriteOffItem {
  billId: string;
  writtenOffPaise: number;
  reason: string;
  authorizedByStaffId: string;
  closedAt: string;
}

export interface RefundItem {
  refundId: string;
  amountPaise: number;
  paymentMethod: string;
  reason: string;
  refundedByStaffId: string;
  recordedAt: string;
}

export interface CancellationItem {
  orderId: string;
  dailyOrderNumber: number | string;
  totalPaise: number;
  reason: string;
  cancelledByStaffId: string;
  cancelledAt: string;
}

export interface VoidAndWriteOffReport {
  voids?: {
    totalPaise?: number;
    totalCount?: number;
    items?: VoidItem[];
  };
  writeOffs?: {
    totalPaise?: number;
    totalCount?: number;
    items?: WriteOffItem[];
  };
  refunds?: {
    totalPaise?: number;
    totalCount?: number;
    items?: RefundItem[];
  };
  cancellations?: {
    totalPaise?: number;
    totalCount?: number;
    items?: CancellationItem[];
  };
}

export interface VoidAndWriteOffAuditViewProps {
  outletId: string;
  staffSessionToken: string;
  apiClient: ApiClient;
  businessDate?: string;
}

export const VoidAndWriteOffAuditView: FC<VoidAndWriteOffAuditViewProps> = ({
  outletId,
  staffSessionToken,
  apiClient,
  businessDate: initialBusinessDate,
}) => {
  const [businessDate, setBusinessDate] = useState<string>(
    initialBusinessDate ?? (new Date().toISOString().split('T')[0] ?? '')
  );
  const [report, setReport] = useState<VoidAndWriteOffReport | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'voids' | 'writeOffs' | 'refunds' | 'cancellations'>('voids');

  const formatINR = (paise = 0) => {
    const absVal = Math.abs(paise) / 100;
    return `₹${absVal.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };

  const loadReport = async () => {
    try {
      setLoading(true);
      setError(null);
      const res = (await apiClient.getVoidAndWriteOffAuditReport(outletId, businessDate, staffSessionToken)) as VoidAndWriteOffReport | null;
      setReport(res);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load void and write-off audit report';
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadReport();
  }, [outletId, businessDate, staffSessionToken]);

  const voidItems: VoidItem[] = report?.voids?.items ?? [];
  const writeOffItems: WriteOffItem[] = report?.writeOffs?.items ?? [];
  const refundItems: RefundItem[] = report?.refunds?.items ?? [];
  const cancellationItems: CancellationItem[] = report?.cancellations?.items ?? [];

  return (
    <div style={{ padding: '1.5rem', fontFamily: 'system-ui, sans-serif', maxWidth: '1200px', margin: '0 auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <h2 style={{ margin: 0, color: '#111827', fontSize: '1.5rem' }}>Void & Write-Off Audit Report</h2>
          <p style={{ margin: '0.25rem 0 0', color: '#6B7280', fontSize: '0.875rem' }}>
            Comprehensive audit log of cashier voids, manager walkout write-offs, refunds, and order cancellations.
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          <label style={{ fontSize: '0.875rem', fontWeight: 500, color: '#374151' }}>Date:</label>
          <input
            type="date"
            value={businessDate}
            onChange={(e) => { setBusinessDate(e.target.value); }}
            style={{ padding: '0.5rem 0.75rem', border: '1px solid #D1D5DB', borderRadius: '0.375rem', fontSize: '0.875rem' }}
          />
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
            {loading ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>
      </div>

      {error && (
        <div style={{ padding: '1rem', background: '#FEE2E2', color: '#991B1B', borderRadius: '0.5rem', marginBottom: '1.5rem' }}>
          <strong>Error:</strong> {error}
        </div>
      )}

      {loading && !report && (
        <div style={{ padding: '3rem', textAlign: 'center', color: '#6B7280' }}>Loading audit records...</div>
      )}

      {report && (
        <>
          {/* Summary Metric Cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '1rem', marginBottom: '1.5rem' }}>
            <div
              onClick={() => { setActiveTab('voids'); }}
              style={{
                background: '#FFFFFF',
                border: activeTab === 'voids' ? '2px solid #EF4444' : '1px solid #E5E7EB',
                borderRadius: '0.5rem',
                padding: '1.25rem',
                cursor: 'pointer',
                boxShadow: '0 1px 2px rgba(0,0,0,0.05)',
              }}
            >
              <div style={{ color: '#6B7280', fontSize: '0.875rem', fontWeight: 500 }}>Payment Voids</div>
              <div style={{ fontSize: '1.5rem', fontWeight: 700, color: '#EF4444', marginTop: '0.25rem' }}>
                {formatINR(report.voids?.totalPaise ?? 0)}
              </div>
              <div style={{ fontSize: '0.75rem', color: '#9CA3AF', marginTop: '0.25rem' }}>
                {String(report.voids?.totalCount ?? 0)} void events
              </div>
            </div>

            <div
              onClick={() => { setActiveTab('writeOffs'); }}
              style={{
                background: '#FFFFFF',
                border: activeTab === 'writeOffs' ? '2px solid #DC2626' : '1px solid #E5E7EB',
                borderRadius: '0.5rem',
                padding: '1.25rem',
                cursor: 'pointer',
                boxShadow: '0 1px 2px rgba(0,0,0,0.05)',
              }}
            >
              <div style={{ color: '#6B7280', fontSize: '0.875rem', fontWeight: 500 }}>Walkout Write-Offs</div>
              <div style={{ fontSize: '1.5rem', fontWeight: 700, color: '#DC2626', marginTop: '0.25rem' }}>
                {formatINR(report.writeOffs?.totalPaise ?? 0)}
              </div>
              <div style={{ fontSize: '0.75rem', color: '#9CA3AF', marginTop: '0.25rem' }}>
                {String(report.writeOffs?.totalCount ?? 0)} write-offs
              </div>
            </div>

            <div
              onClick={() => { setActiveTab('refunds'); }}
              style={{
                background: '#FFFFFF',
                border: activeTab === 'refunds' ? '2px solid #F59E0B' : '1px solid #E5E7EB',
                borderRadius: '0.5rem',
                padding: '1.25rem',
                cursor: 'pointer',
                boxShadow: '0 1px 2px rgba(0,0,0,0.05)',
              }}
            >
              <div style={{ color: '#6B7280', fontSize: '0.875rem', fontWeight: 500 }}>Payment Refunds</div>
              <div style={{ fontSize: '1.5rem', fontWeight: 700, color: '#F59E0B', marginTop: '0.25rem' }}>
                {formatINR(report.refunds?.totalPaise ?? 0)}
              </div>
              <div style={{ fontSize: '0.75rem', color: '#9CA3AF', marginTop: '0.25rem' }}>
                {String(report.refunds?.totalCount ?? 0)} refunds
              </div>
            </div>

            <div
              onClick={() => { setActiveTab('cancellations'); }}
              style={{
                background: '#FFFFFF',
                border: activeTab === 'cancellations' ? '2px solid #6366F1' : '1px solid #E5E7EB',
                borderRadius: '0.5rem',
                padding: '1.25rem',
                cursor: 'pointer',
                boxShadow: '0 1px 2px rgba(0,0,0,0.05)',
              }}
            >
              <div style={{ color: '#6B7280', fontSize: '0.875rem', fontWeight: 500 }}>Staff Cancellations</div>
              <div style={{ fontSize: '1.5rem', fontWeight: 700, color: '#6366F1', marginTop: '0.25rem' }}>
                {formatINR(report.cancellations?.totalPaise ?? 0)}
              </div>
              <div style={{ fontSize: '0.75rem', color: '#9CA3AF', marginTop: '0.25rem' }}>
                {String(report.cancellations?.totalCount ?? 0)} cancelled orders
              </div>
            </div>
          </div>

          {/* Tab Navigation */}
          <div style={{ display: 'flex', borderBottom: '1px solid #E5E7EB', marginBottom: '1.5rem', gap: '0.5rem' }}>
            <button
              onClick={() => { setActiveTab('voids'); }}
              style={{
                padding: '0.75rem 1rem',
                background: 'none',
                border: 'none',
                borderBottom: activeTab === 'voids' ? '2px solid #2563EB' : '2px solid transparent',
                color: activeTab === 'voids' ? '#2563EB' : '#4B5563',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Voids ({String(voidItems.length)})
            </button>
            <button
              onClick={() => { setActiveTab('writeOffs'); }}
              style={{
                padding: '0.75rem 1rem',
                background: 'none',
                border: 'none',
                borderBottom: activeTab === 'writeOffs' ? '2px solid #2563EB' : '2px solid transparent',
                color: activeTab === 'writeOffs' ? '#2563EB' : '#4B5563',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Write-Offs ({String(writeOffItems.length)})
            </button>
            <button
              onClick={() => { setActiveTab('refunds'); }}
              style={{
                padding: '0.75rem 1rem',
                background: 'none',
                border: 'none',
                borderBottom: activeTab === 'refunds' ? '2px solid #2563EB' : '2px solid transparent',
                color: activeTab === 'refunds' ? '#2563EB' : '#4B5563',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Refunds ({String(refundItems.length)})
            </button>
            <button
              onClick={() => { setActiveTab('cancellations'); }}
              style={{
                padding: '0.75rem 1rem',
                background: 'none',
                border: 'none',
                borderBottom: activeTab === 'cancellations' ? '2px solid #2563EB' : '2px solid transparent',
                color: activeTab === 'cancellations' ? '#2563EB' : '#4B5563',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Cancellations ({String(cancellationItems.length)})
            </button>
          </div>

          {/* Tab Content Table */}
          <div style={{ background: '#FFFFFF', border: '1px solid #E5E7EB', borderRadius: '0.5rem', overflow: 'hidden', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' }}>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.875rem' }}>
                <thead>
                  <tr style={{ background: '#F9FAFB', borderBottom: '1px solid #E5E7EB', color: '#4B5563' }}>
                    <th style={{ padding: '0.75rem 1rem' }}>ID / Reference</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Amount</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Reason / Notes</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Authorized Staff</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Timestamp</th>
                  </tr>
                </thead>
                <tbody>
                  {activeTab === 'voids' && voidItems.map((v) => (
                    <tr key={v.voidId} style={{ borderBottom: '1px solid #F3F4F6' }}>
                      <td style={{ padding: '0.75rem 1rem', fontFamily: 'monospace' }}>{v.paymentId}</td>
                      <td style={{ padding: '0.75rem 1rem', fontWeight: 600, color: '#EF4444' }}>{formatINR(v.amountPaise)} ({v.paymentMethod})</td>
                      <td style={{ padding: '0.75rem 1rem' }}>{v.reason}</td>
                      <td style={{ padding: '0.75rem 1rem' }}>{v.voidedByStaffId}</td>
                      <td style={{ padding: '0.75rem 1rem' }}>{new Date(v.voidedAt).toLocaleTimeString()}</td>
                    </tr>
                  ))}

                  {activeTab === 'writeOffs' && writeOffItems.map((w) => (
                    <tr key={w.billId} style={{ borderBottom: '1px solid #F3F4F6' }}>
                      <td style={{ padding: '0.75rem 1rem', fontFamily: 'monospace' }}>{w.billId}</td>
                      <td style={{ padding: '0.75rem 1rem', fontWeight: 600, color: '#DC2626' }}>{formatINR(w.writtenOffPaise)}</td>
                      <td style={{ padding: '0.75rem 1rem' }}>{w.reason}</td>
                      <td style={{ padding: '0.75rem 1rem' }}>{w.authorizedByStaffId}</td>
                      <td style={{ padding: '0.75rem 1rem' }}>{new Date(w.closedAt).toLocaleTimeString()}</td>
                    </tr>
                  ))}

                  {activeTab === 'refunds' && refundItems.map((r) => (
                    <tr key={r.refundId} style={{ borderBottom: '1px solid #F3F4F6' }}>
                      <td style={{ padding: '0.75rem 1rem', fontFamily: 'monospace' }}>{r.refundId}</td>
                      <td style={{ padding: '0.75rem 1rem', fontWeight: 600, color: '#F59E0B' }}>{formatINR(r.amountPaise)} ({r.paymentMethod})</td>
                      <td style={{ padding: '0.75rem 1rem' }}>{r.reason}</td>
                      <td style={{ padding: '0.75rem 1rem' }}>{r.refundedByStaffId}</td>
                      <td style={{ padding: '0.75rem 1rem' }}>{new Date(r.recordedAt).toLocaleTimeString()}</td>
                    </tr>
                  ))}

                  {activeTab === 'cancellations' && cancellationItems.map((c) => (
                    <tr key={c.orderId} style={{ borderBottom: '1px solid #F3F4F6' }}>
                      <td style={{ padding: '0.75rem 1rem', fontFamily: 'monospace' }}>Order #{String(c.dailyOrderNumber)}</td>
                      <td style={{ padding: '0.75rem 1rem', fontWeight: 600, color: '#6366F1' }}>{formatINR(c.totalPaise)}</td>
                      <td style={{ padding: '0.75rem 1rem' }}>{c.reason}</td>
                      <td style={{ padding: '0.75rem 1rem' }}>{c.cancelledByStaffId}</td>
                      <td style={{ padding: '0.75rem 1rem' }}>{new Date(c.cancelledAt).toLocaleTimeString()}</td>
                    </tr>
                  ))}

                  {((activeTab === 'voids' && voidItems.length === 0) ||
                    (activeTab === 'writeOffs' && writeOffItems.length === 0) ||
                    (activeTab === 'refunds' && refundItems.length === 0) ||
                    (activeTab === 'cancellations' && cancellationItems.length === 0)) && (
                    <tr>
                      <td colSpan={5} style={{ padding: '2.5rem', textAlign: 'center', color: '#9CA3AF' }}>
                        No {activeTab} recorded for this business date.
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
