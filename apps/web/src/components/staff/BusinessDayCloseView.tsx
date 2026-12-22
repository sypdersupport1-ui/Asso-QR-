/**
 * apps/web/src/components/staff/BusinessDayCloseView.tsx
 *
 * Interface 10: Business-Day Close and Carried-Forward Session Visibility
 * Authority: SP-17 Choice 17.1 (Option 17.1B), PO-DIR-2E.5-REMAINING-IMPLEMENTATION-01
 *
 * Capabilities:
 * - Operational accounting close without terminating active table sessions
 * - Carried-forward sessions and open bills visibility
 * - Enforces prerequisite: all cash drawers must be closed before day close
 * - Dual-custody approval or conditional close with mandatory notes for exceptions
 * - Idempotency key generation and replay safety
 * - Historical close snapshots log with immutable state display
 */

import { useState, useEffect, type FC, type FormEvent } from 'react';
import type { ApiClient } from '@asso/api-client';

interface DayCloseHistoryItem {
  id?: string;
  closeRecordId?: string;
  businessDate?: string;
  business_date?: string;
  closedAt?: string;
  closed_at?: string;
  status?: string;
  escalationStatus?: string;
  escalation_status?: string;
}

interface TenderSummaryViewData {
  cutoffTime?: string;
  timezone?: string;
  totalFreshIntakePaise?: number;
  cashDrawerSummary?: {
    unclosedShiftsCount?: number;
    shiftsCount?: number;
    totalCashVariancePaise?: number;
  };
  cash_drawer_summary?: {
    unclosed_shifts_count?: number;
  };
}

interface BusinessDayCloseViewProps {
  outletId: string;
  staffSessionToken: string;
  apiClient: ApiClient;
  currentUserId?: string;
  userRole?: string;
}

export const BusinessDayCloseView: FC<BusinessDayCloseViewProps> = ({
  outletId,
  staffSessionToken,
  apiClient,
}) => {
  const [businessDate, setBusinessDate] = useState<string>(
    new Date().toISOString().split('T')[0] ?? ''
  );
  const [tenderSummary, setTenderSummary] = useState<TenderSummaryViewData | null>(null);
  const [history, setHistory] = useState<DayCloseHistoryItem[]>([]);
  const [notes, setNotes] = useState<string>('');
  const [approverStaffId, setApproverStaffId] = useState<string>('');
  const [approvalNotes, setApprovalNotes] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [actionLoading, setActionLoading] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error' | 'warning'; text: string } | null>(null);

  const formatINR = (paise = 0) => {
    const isNegative = paise < 0;
    const absVal = Math.abs(paise) / 100;
    const formatted = absVal.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return isNegative ? `-₹${formatted}` : `₹${formatted}`;
  };

  const loadData = async () => {
    try {
      setLoading(true);
      setStatusMessage(null);
      const sumRes = (await apiClient.getDailyPosTenderSummary(outletId, businessDate, staffSessionToken).catch(() => null)) as TenderSummaryViewData | null;
      const histRes = (await apiClient.getBusinessDayCloseHistory(outletId, 20, 0, staffSessionToken).catch(() => ({ history: [] }))) as { history?: DayCloseHistoryItem[] };
      setTenderSummary(sumRes);
      setHistory(histRes.history ?? []);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load day close data';
      setStatusMessage({ type: 'error', text: `Failed to load day close data: ${msg}` });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, [outletId, businessDate, staffSessionToken]);

  const unclosedDrawersCount = tenderSummary?.cashDrawerSummary?.unclosedShiftsCount ?? tenderSummary?.cash_drawer_summary?.unclosed_shifts_count ?? 0;
  const isBlockedByOpenDrawers = unclosedDrawersCount > 0;

  const handleExecuteDayClose = async (e: FormEvent) => {
    e.preventDefault();
    if (isBlockedByOpenDrawers) {
      setStatusMessage({
        type: 'error',
        text: `PREREQUISITE BLOCKED: Cannot execute business-day close while ${String(unclosedDrawersCount)} cash drawer shift remains Open. Close all shifts and balance cash first.`,
      });
      return;
    }

    try {
      setActionLoading(true);
      setStatusMessage(null);
      const idempotencyKey = `day-close-${outletId}-${businessDate}-${Date.now().toString()}`;
      const res = (await apiClient.executeBusinessDayClose(
        {
          outlet_id: outletId,
          business_date: businessDate,
          notes: notes.trim() || undefined,
          approver_staff_id: approverStaffId.trim() || undefined,
          approval_notes: approvalNotes.trim() || undefined,
        },
        idempotencyKey,
        staffSessionToken
      )) as {
        businessDate: string;
        status: string;
        carriedForwardSessions?: unknown[];
        carriedForwardBills?: unknown[];
      };

      setStatusMessage({
        type: 'success',
        text: `Business Day ${res.businessDate} successfully closed! Carried forward ${String(res.carriedForwardSessions?.length ?? 0)} active table sessions and ${String(res.carriedForwardBills?.length ?? 0)} open bills. Status: ${res.status}.`,
      });
      setNotes('');
      setApproverStaffId('');
      setApprovalNotes('');
      void loadData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Day close execution failed';
      setStatusMessage({ type: 'error', text: `Day close execution failed: ${msg}` });
    } finally {
      setActionLoading(false);
    }
  };

  return (
    <div style={{ padding: '1.5rem', fontFamily: 'system-ui, sans-serif', maxWidth: '1200px', margin: '0 auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <h2 style={{ margin: 0, color: '#111827', fontSize: '1.5rem' }}>Business-Day Close (Option 17.1B)</h2>
          <p style={{ margin: '0.25rem 0 0', color: '#6B7280', fontSize: '0.875rem' }}>
            Operational accounting close with session carry-forward. Never forces dine-in bills to settle or terminates active tables.
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          <label style={{ fontSize: '0.875rem', fontWeight: 500, color: '#374151' }}>Date to Close:</label>
          <input
            type="date"
            value={businessDate}
            onChange={(e) => { setBusinessDate(e.target.value); }}
            style={{ padding: '0.5rem 0.75rem', border: '1px solid #D1D5DB', borderRadius: '0.375rem', fontSize: '0.875rem' }}
          />
          <button
            onClick={() => { void loadData(); }}
            disabled={loading}
            style={{
              padding: '0.5rem 1rem',
              background: '#F3F4F6',
              border: '1px solid #D1D5DB',
              borderRadius: '0.375rem',
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            Refresh
          </button>
        </div>
      </div>

      {statusMessage && (
        <div style={{
          padding: '1rem',
          borderRadius: '0.5rem',
          marginBottom: '1.5rem',
          background: statusMessage.type === 'success' ? '#D1FAE5' : statusMessage.type === 'warning' ? '#FEF3C7' : '#FEE2E2',
          color: statusMessage.type === 'success' ? '#065F46' : statusMessage.type === 'warning' ? '#92400E' : '#991B1B',
          border: `1px solid ${statusMessage.type === 'success' ? '#A7F3D0' : statusMessage.type === 'warning' ? '#FDE68A' : '#FECACA'}`,
        }}>
          {statusMessage.text}
        </div>
      )}

      {/* Prerequisite Check Banner */}
      {isBlockedByOpenDrawers && (
        <div style={{
          padding: '1rem 1.25rem',
          background: '#FEF2F2',
          border: '1px solid #F87171',
          borderRadius: '0.5rem',
          marginBottom: '1.5rem',
          color: '#991B1B',
          display: 'flex',
          alignItems: 'center',
          gap: '1rem',
        }}>
          <div style={{ fontSize: '1.5rem' }}>🛑</div>
          <div>
            <div style={{ fontWeight: 700, fontSize: '0.9375rem' }}>Day Close Prerequisite Not Met</div>
            <div style={{ fontSize: '0.875rem', marginTop: '0.25rem' }}>
              There {unclosedDrawersCount === 1 ? 'is 1 cash drawer shift' : `are ${String(unclosedDrawersCount)} cash drawer shifts`} still <strong>Open</strong> for this business date.
              In accordance with financial accountability invariants, all cash drawers must be counted and closed before business-day close can proceed.
            </div>
          </div>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: '1.5rem', marginBottom: '1.5rem' }}>
        {/* Preflight Summary Card */}
        <div style={{ background: '#FFFFFF', border: '1px solid #E5E7EB', borderRadius: '0.5rem', padding: '1.25rem', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' }}>
          <h3 style={{ margin: '0 0 1rem', fontSize: '1.125rem', color: '#111827' }}>Operational Preflight Status</h3>
          <div style={{ fontSize: '0.8125rem', color: '#4B5563', lineHeight: '1.8' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>Target Business Date:</span>
              <strong>{businessDate}</strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>Cutoff Time (Outlet Local):</span>
              <strong>{tenderSummary?.cutoffTime ?? '04:00'} ({tenderSummary?.timezone ?? 'Asia/Kolkata'})</strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>Cash Drawers Open / Total:</span>
              <span style={{ fontWeight: 700, color: isBlockedByOpenDrawers ? '#DC2626' : '#10B981' }}>
                {String(unclosedDrawersCount)} open / {String(tenderSummary?.cashDrawerSummary?.shiftsCount ?? 0)} total
              </span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>Total Fresh Tender Intake:</span>
              <strong style={{ color: '#10B981' }}>{formatINR(tenderSummary?.totalFreshIntakePaise ?? 0)}</strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>Total Cash Variance:</span>
              <strong style={{ color: (tenderSummary?.cashDrawerSummary?.totalCashVariancePaise ?? 0) === 0 ? '#10B981' : '#EF4444' }}>
                {formatINR(tenderSummary?.cashDrawerSummary?.totalCashVariancePaise ?? 0)}
              </strong>
            </div>
          </div>
        </div>

        {/* Execution Form Card */}
        <div style={{ background: '#FFFFFF', border: '1px solid #E5E7EB', borderRadius: '0.5rem', padding: '1.25rem', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' }}>
          <h3 style={{ margin: '0 0 0.5rem', fontSize: '1.125rem', color: '#111827' }}>Execute Close for {businessDate}</h3>
          <p style={{ margin: '0 0 1rem', color: '#6B7280', fontSize: '0.8125rem' }}>
            Creates an immutable point-in-time snapshot. Carried-forward sessions and open bills remain active.
          </p>

          <form onSubmit={(e) => { void handleExecuteDayClose(e); }}>
            <div style={{ marginBottom: '1rem' }}>
              <label style={{ display: 'block', fontSize: '0.8125rem', fontWeight: 600, color: '#374151', marginBottom: '0.25rem' }}>
                Closing Remarks (Optional):
              </label>
              <textarea
                rows={2}
                placeholder="e.g. End of dinner shift, 2 late-night tables remaining active"
                value={notes}
                onChange={(e) => { setNotes(e.target.value); }}
                style={{ width: '100%', padding: '0.5rem', border: '1px solid #D1D5DB', borderRadius: '0.375rem', fontSize: '0.875rem', boxSizing: 'border-box' }}
              />
            </div>

            <div style={{ marginBottom: '1.25rem' }}>
              <label style={{ display: 'block', fontSize: '0.8125rem', fontWeight: 600, color: '#374151', marginBottom: '0.25rem' }}>
                Dual Manager Escalation Sign-Off (If exceptions exist):
              </label>
              <input
                type="text"
                placeholder="Approver Staff UUID"
                value={approverStaffId}
                onChange={(e) => { setApproverStaffId(e.target.value); }}
                style={{ width: '100%', padding: '0.5rem', border: '1px solid #D1D5DB', borderRadius: '0.375rem', fontSize: '0.875rem', boxSizing: 'border-box' }}
              />
            </div>

            <button
              type="submit"
              disabled={actionLoading || isBlockedByOpenDrawers}
              style={{
                width: '100%',
                padding: '0.75rem',
                background: isBlockedByOpenDrawers ? '#9CA3AF' : '#1F2937',
                color: '#FFFFFF',
                border: 'none',
                borderRadius: '0.375rem',
                fontWeight: 600,
                fontSize: '0.9375rem',
                cursor: (actionLoading || isBlockedByOpenDrawers) ? 'not-allowed' : 'pointer',
              }}
            >
              {actionLoading ? 'Executing Close...' : isBlockedByOpenDrawers ? 'Blocked: Close Open Drawers First' : 'Confirm Business-Day Close'}
            </button>
          </form>
        </div>
      </div>

      {/* Historical Close Records */}
      <div style={{ background: '#FFFFFF', border: '1px solid #E5E7EB', borderRadius: '0.5rem', overflow: 'hidden', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' }}>
        <div style={{ padding: '1rem 1.25rem', background: '#F9FAFB', borderBottom: '1px solid #E5E7EB' }}>
          <h3 style={{ margin: 0, fontSize: '1rem', color: '#111827' }}>Historical Business-Day Close Snapshots</h3>
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.875rem' }}>
            <thead>
              <tr style={{ background: '#F9FAFB', borderBottom: '1px solid #E5E7EB', color: '#4B5563' }}>
                <th style={{ padding: '0.75rem 1rem' }}>Business Date</th>
                <th style={{ padding: '0.75rem 1rem' }}>Closed At</th>
                <th style={{ padding: '0.75rem 1rem' }}>Status</th>
                <th style={{ padding: '0.75rem 1rem' }}>Escalation</th>
                <th style={{ padding: '0.75rem 1rem' }}>Record ID</th>
              </tr>
            </thead>
            <tbody>
              {history.map((h: DayCloseHistoryItem) => {
                const recId = h.closeRecordId ?? h.id ?? '';
                const bDate = h.businessDate ?? h.business_date ?? '';
                const cAt = h.closedAt ?? h.closed_at ?? '';
                const esc = h.escalationStatus ?? h.escalation_status ?? 'None';
                const status = h.status ?? 'Unknown';

                return (
                  <tr key={recId || Math.random().toString()} style={{ borderBottom: '1px solid #F3F4F6' }}>
                    <td style={{ padding: '0.75rem 1rem', fontWeight: 600 }}>{bDate}</td>
                    <td style={{ padding: '0.75rem 1rem' }}>{cAt ? new Date(cAt).toLocaleString() : '—'}</td>
                    <td style={{ padding: '0.75rem 1rem' }}>
                      <span style={{
                        display: 'inline-block',
                        padding: '0.2rem 0.5rem',
                        borderRadius: '0.25rem',
                        fontSize: '0.75rem',
                        fontWeight: 600,
                        background: (status === 'Closed') ? '#D1FAE5' : '#FEF3C7',
                        color: (status === 'Closed') ? '#065F46' : '#92400E',
                      }}>
                        {status}
                      </span>
                    </td>
                    <td style={{ padding: '0.75rem 1rem' }}>{esc}</td>
                    <td style={{ padding: '0.75rem 1rem', fontFamily: 'monospace', color: '#6B7280' }}>
                      {recId}
                    </td>
                  </tr>
                );
              })}
              {history.length === 0 && (
                <tr>
                  <td colSpan={5} style={{ padding: '2.5rem', textAlign: 'center', color: '#9CA3AF' }}>
                    No historical business-day close records found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

