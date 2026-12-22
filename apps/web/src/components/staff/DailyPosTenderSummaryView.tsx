/**
 * apps/web/src/components/staff/DailyPosTenderSummaryView.tsx
 *
 * Interface 1: Daily POS Tender Summary
 * Authority: SP-17 Choice 17.2, PO-DIR-2E.5-REMAINING-IMPLEMENTATION-01
 *
 * Displays method-by-method breakdown (Cash, Card, UPI, ExternalReceipt),
 * gross intake, voids, refunds, reversals, net tender intake, and drawer summaries.
 */

import { useState, useEffect, type FC } from 'react';
import type { ApiClient } from '@asso/api-client';

export interface TenderBreakdownItem {
  method: string;
  intakePaise?: number;
  intake_paise?: number;
  voidsPaise?: number;
  voids_paise?: number;
  refundsPaise?: number;
  refunds_paise?: number;
  reversalsPaise?: number;
  reversals_paise?: number;
  netIntakePaise?: number;
  net_intake_paise?: number;
}

export interface CashDrawerShiftItem {
  shiftId?: string;
  shift_id?: string;
  drawerId?: string;
  drawer_id?: string;
  status: string;
  openingFloatPaise?: number;
  opening_float_paise?: number;
  expectedCashPaise?: number;
  expected_cash_paise?: number;
  physicalCashPaise?: number;
  physical_cash_paise?: number;
  cashVariancePaise?: number;
  cash_variance_paise?: number;
  escalationStatus?: string;
  escalation_status?: string;
}

export interface PosTenderSummaryData {
  totalFreshIntakePaise?: number;
  total_fresh_intake_paise?: number;
  totalExternalReceiptAllocatedPaise?: number;
  total_external_receipt_allocated_paise?: number;
  tendersList?: TenderBreakdownItem[];
  tenders?: Record<string, TenderBreakdownItem>;
  cashDrawerSummary?: {
    totalOpeningFloatPaise?: number;
    total_opening_float_paise?: number;
    totalCashDropsPaise?: number;
    total_cash_drops_paise?: number;
    totalCashPayoutsPaise?: number;
    total_cash_payouts_paise?: number;
    totalCashAdditionsPaise?: number;
    total_cash_additions_paise?: number;
    totalExpectedCashPaise?: number;
    total_expected_cash_paise?: number;
    totalPhysicalCashPaise?: number;
    total_physical_cash_paise?: number;
    totalCashVariancePaise?: number;
    shiftsCount?: number;
    shifts?: CashDrawerShiftItem[];
  };
  cash_drawer_summary?: {
    total_opening_float_paise?: number;
    total_cash_drops_paise?: number;
    total_cash_payouts_paise?: number;
    total_cash_additions_paise?: number;
    total_expected_cash_paise?: number;
    total_physical_cash_paise?: number;
    total_cash_variance_paise?: number;
    shifts_count?: number;
    shifts?: CashDrawerShiftItem[];
  };
}

export interface DailyPosTenderSummaryViewProps {
  outletId: string;
  staffSessionToken: string;
  apiClient: ApiClient;
  businessDate?: string;
  userRole?: string;
}

export const DailyPosTenderSummaryView: FC<DailyPosTenderSummaryViewProps> = ({
  outletId,
  staffSessionToken,
  apiClient,
  businessDate: initialBusinessDate,
}) => {
  const [businessDate, setBusinessDate] = useState<string>(
    initialBusinessDate ?? (new Date().toISOString().split('T')[0] ?? '')
  );
  const [summary, setSummary] = useState<PosTenderSummaryData | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const formatINR = (paise = 0) => {
    const isNegative = paise < 0;
    const absVal = Math.abs(paise) / 100;
    const formatted = absVal.toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    return isNegative ? `-₹${formatted}` : `₹${formatted}`;
  };

  const loadSummary = async () => {
    try {
      setLoading(true);
      setError(null);
      const res = (await apiClient.getDailyPosTenderSummary(outletId, businessDate, staffSessionToken)) as PosTenderSummaryData | null;
      setSummary(res);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load POS tender summary';
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSummary();
  }, [outletId, businessDate, staffSessionToken]);

  const freshIntake = summary?.totalFreshIntakePaise ?? summary?.total_fresh_intake_paise ?? 0;
  const externalAllocated = summary?.totalExternalReceiptAllocatedPaise ?? summary?.total_external_receipt_allocated_paise ?? 0;
  const drawerVariance = summary?.cashDrawerSummary?.totalCashVariancePaise ?? summary?.cash_drawer_summary?.total_cash_variance_paise ?? 0;
  const shiftsCount = summary?.cashDrawerSummary?.shiftsCount ?? summary?.cash_drawer_summary?.shifts_count ?? 0;

  const tendersList: TenderBreakdownItem[] = summary?.tendersList ?? (summary?.tenders ? Object.values(summary.tenders) : []);
  const shiftsList: CashDrawerShiftItem[] = summary?.cashDrawerSummary?.shifts ?? summary?.cash_drawer_summary?.shifts ?? [];

  return (
    <div style={{ padding: '1.5rem', fontFamily: 'system-ui, sans-serif', maxWidth: '1200px', margin: '0 auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <h2 style={{ margin: 0, color: '#111827', fontSize: '1.5rem' }}>Daily POS Tender Summary</h2>
          <p style={{ margin: '0.25rem 0 0', color: '#6B7280', fontSize: '0.875rem' }}>
            Operational intake, settlement deductions, and physical cash drawer balances.
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          <label style={{ fontSize: '0.875rem', fontWeight: 500, color: '#374151' }}>Business Date:</label>
          <input
            type="date"
            value={businessDate}
            onChange={(e) => { setBusinessDate(e.target.value); }}
            style={{
              padding: '0.5rem 0.75rem',
              border: '1px solid #D1D5DB',
              borderRadius: '0.375rem',
              fontSize: '0.875rem',
            }}
          />
          <button
            onClick={() => { void loadSummary(); }}
            disabled={loading}
            style={{
              padding: '0.5rem 1rem',
              background: '#2563EB',
              color: '#FFFFFF',
              border: 'none',
              borderRadius: '0.375rem',
              fontWeight: 500,
              cursor: loading ? 'not-allowed' : 'pointer',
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

      {loading && !summary && (
        <div style={{ padding: '3rem', textAlign: 'center', color: '#6B7280' }}>
          Loading tender summary...
        </div>
      )}

      {summary && (
        <>
          {/* Key Metric Highlights */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '1rem', marginBottom: '1.5rem' }}>
            <div style={{ background: '#FFFFFF', border: '1px solid #E5E7EB', borderRadius: '0.5rem', padding: '1.25rem', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' }}>
              <div style={{ color: '#6B7280', fontSize: '0.875rem', fontWeight: 500 }}>Total Fresh Intake</div>
              <div style={{ fontSize: '1.75rem', fontWeight: 700, color: '#10B981', marginTop: '0.25rem' }}>
                {formatINR(freshIntake)}
              </div>
              <div style={{ fontSize: '0.75rem', color: '#9CA3AF', marginTop: '0.25rem' }}>Cash + Card + UPI (Net)</div>
            </div>

            <div style={{ background: '#FFFFFF', border: '1px solid #E5E7EB', borderRadius: '0.5rem', padding: '1.25rem', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' }}>
              <div style={{ color: '#6B7280', fontSize: '0.875rem', fontWeight: 500 }}>External Receipts Allocated</div>
              <div style={{ fontSize: '1.75rem', fontWeight: 700, color: '#6366F1', marginTop: '0.25rem' }}>
                {formatINR(externalAllocated)}
              </div>
              <div style={{ fontSize: '0.75rem', color: '#9CA3AF', marginTop: '0.25rem' }}>Funded via replacement orders</div>
            </div>

            <div style={{ background: '#FFFFFF', border: '1px solid #E5E7EB', borderRadius: '0.5rem', padding: '1.25rem', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' }}>
              <div style={{ color: '#6B7280', fontSize: '0.875rem', fontWeight: 500 }}>Cash Drawer Variance</div>
              <div style={{
                fontSize: '1.75rem',
                fontWeight: 700,
                color: drawerVariance === 0 ? '#10B981' : '#EF4444',
                marginTop: '0.25rem'
              }}>
                {formatINR(drawerVariance)}
              </div>
              <div style={{ fontSize: '0.75rem', color: '#9CA3AF', marginTop: '0.25rem' }}>
                {String(shiftsCount)} shifts recorded
              </div>
            </div>
          </div>

          {/* Tender Breakdown by Payment Method */}
          <div style={{ background: '#FFFFFF', border: '1px solid #E5E7EB', borderRadius: '0.5rem', overflow: 'hidden', marginBottom: '1.5rem', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' }}>
            <div style={{ padding: '1rem 1.25rem', borderBottom: '1px solid #E5E7EB', background: '#F9FAFB' }}>
              <h3 style={{ margin: 0, fontSize: '1rem', color: '#111827' }}>Tender Breakdown by Method</h3>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.875rem' }}>
                <thead>
                  <tr style={{ background: '#F9FAFB', borderBottom: '1px solid #E5E7EB', color: '#4B5563' }}>
                    <th style={{ padding: '0.75rem 1rem' }}>Payment Method</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Gross Intake</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Voids</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Refunds</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Reversals</th>
                    <th style={{ padding: '0.75rem 1rem', fontWeight: 700 }}>Net Intake</th>
                  </tr>
                </thead>
                <tbody>
                  {tendersList.map((item) => (
                    <tr key={item.method} style={{ borderBottom: '1px solid #F3F4F6' }}>
                      <td style={{ padding: '0.75rem 1rem', fontWeight: 600, color: '#111827' }}>{item.method}</td>
                      <td style={{ padding: '0.75rem 1rem', color: '#10B981' }}>{formatINR(item.intakePaise ?? item.intake_paise ?? 0)}</td>
                      <td style={{ padding: '0.75rem 1rem', color: '#EF4444' }}>{formatINR(item.voidsPaise ?? item.voids_paise ?? 0)}</td>
                      <td style={{ padding: '0.75rem 1rem', color: '#F59E0B' }}>{formatINR(item.refundsPaise ?? item.refunds_paise ?? 0)}</td>
                      <td style={{ padding: '0.75rem 1rem', color: '#8B5CF6' }}>{formatINR(item.reversalsPaise ?? item.reversals_paise ?? 0)}</td>
                      <td style={{ padding: '0.75rem 1rem', fontWeight: 700, color: '#111827' }}>{formatINR(item.netIntakePaise ?? item.net_intake_paise ?? 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Cash Drawer Shift Rollup */}
          <div style={{ background: '#FFFFFF', border: '1px solid #E5E7EB', borderRadius: '0.5rem', overflow: 'hidden', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' }}>
            <div style={{ padding: '1rem 1.25rem', borderBottom: '1px solid #E5E7EB', background: '#F9FAFB' }}>
              <h3 style={{ margin: 0, fontSize: '1rem', color: '#111827' }}>Cash Drawer Shifts Rollup</h3>
            </div>
            <div style={{ padding: '1rem 1.25rem', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '1rem', borderBottom: '1px solid #E5E7EB' }}>
              <div>
                <span style={{ fontSize: '0.75rem', color: '#6B7280' }}>Opening Float:</span>
                <div style={{ fontWeight: 600 }}>{formatINR(summary.cashDrawerSummary?.totalOpeningFloatPaise ?? summary.cash_drawer_summary?.total_opening_float_paise ?? 0)}</div>
              </div>
              <div>
                <span style={{ fontSize: '0.75rem', color: '#6B7280' }}>Cash Drops:</span>
                <div style={{ fontWeight: 600, color: '#EF4444' }}>{formatINR(summary.cashDrawerSummary?.totalCashDropsPaise ?? summary.cash_drawer_summary?.total_cash_drops_paise ?? 0)}</div>
              </div>
              <div>
                <span style={{ fontSize: '0.75rem', color: '#6B7280' }}>Cash Paid-Outs:</span>
                <div style={{ fontWeight: 600, color: '#EF4444' }}>{formatINR(summary.cashDrawerSummary?.totalCashPayoutsPaise ?? summary.cash_drawer_summary?.total_cash_payouts_paise ?? 0)}</div>
              </div>
              <div>
                <span style={{ fontSize: '0.75rem', color: '#6B7280' }}>Cash Additions:</span>
                <div style={{ fontWeight: 600, color: '#10B981' }}>{formatINR(summary.cashDrawerSummary?.totalCashAdditionsPaise ?? summary.cash_drawer_summary?.total_cash_additions_paise ?? 0)}</div>
              </div>
              <div>
                <span style={{ fontSize: '0.75rem', color: '#6B7280' }}>Expected Cash:</span>
                <div style={{ fontWeight: 600 }}>{formatINR(summary.cashDrawerSummary?.totalExpectedCashPaise ?? summary.cash_drawer_summary?.total_expected_cash_paise ?? 0)}</div>
              </div>
              <div>
                <span style={{ fontSize: '0.75rem', color: '#6B7280' }}>Physical Cash:</span>
                <div style={{ fontWeight: 600 }}>{formatINR(summary.cashDrawerSummary?.totalPhysicalCashPaise ?? summary.cash_drawer_summary?.total_physical_cash_paise ?? 0)}</div>
              </div>
            </div>

            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.875rem' }}>
                <thead>
                  <tr style={{ background: '#F9FAFB', borderBottom: '1px solid #E5E7EB', color: '#4B5563' }}>
                    <th style={{ padding: '0.75rem 1rem' }}>Drawer ID</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Status</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Opening Float</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Expected</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Physical</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Variance</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Escalation</th>
                  </tr>
                </thead>
                <tbody>
                  {shiftsList.map((s) => {
                    const shiftId = s.shiftId ?? s.shift_id ?? '—';
                    const drawerId = s.drawerId ?? s.drawer_id ?? '—';
                    const variance = s.cashVariancePaise ?? s.cash_variance_paise ?? 0;
                    const escStatus = s.escalationStatus ?? s.escalation_status ?? 'None';

                    return (
                      <tr key={shiftId} style={{ borderBottom: '1px solid #F3F4F6' }}>
                        <td style={{ padding: '0.75rem 1rem', fontWeight: 600 }}>{drawerId}</td>
                        <td style={{ padding: '0.75rem 1rem' }}>
                          <span style={{
                            display: 'inline-block',
                            padding: '0.2rem 0.5rem',
                            borderRadius: '0.25rem',
                            fontSize: '0.75rem',
                            fontWeight: 600,
                            background: s.status === 'Open' ? '#DBEAFE' : s.status === 'Closed' ? '#D1FAE5' : '#FEE2E2',
                            color: s.status === 'Open' ? '#1E40AF' : s.status === 'Closed' ? '#065F46' : '#991B1B',
                          }}>
                            {s.status}
                          </span>
                        </td>
                        <td style={{ padding: '0.75rem 1rem' }}>{formatINR(s.openingFloatPaise ?? s.opening_float_paise ?? 0)}</td>
                        <td style={{ padding: '0.75rem 1rem' }}>{formatINR(s.expectedCashPaise ?? s.expected_cash_paise ?? 0)}</td>
                        <td style={{ padding: '0.75rem 1rem' }}>{formatINR(s.physicalCashPaise ?? s.physical_cash_paise ?? 0)}</td>
                        <td style={{
                          padding: '0.75rem 1rem',
                          fontWeight: 600,
                          color: variance === 0 ? '#10B981' : '#EF4444'
                        }}>
                          {formatINR(variance)}
                        </td>
                        <td style={{ padding: '0.75rem 1rem' }}>
                          <span style={{
                            fontSize: '0.75rem',
                            padding: '0.15rem 0.4rem',
                            borderRadius: '0.2rem',
                            background: escStatus === 'Approved' ? '#D1FAE5' : escStatus === 'Pending' ? '#FEF3C7' : '#F3F4F6',
                            color: escStatus === 'Approved' ? '#065F46' : escStatus === 'Pending' ? '#92400E' : '#4B5563',
                          }}>
                            {escStatus}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                  {shiftsList.length === 0 && (
                    <tr>
                      <td colSpan={7} style={{ padding: '2rem', textAlign: 'center', color: '#9CA3AF' }}>
                        No cash drawer shifts recorded for this business date.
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
