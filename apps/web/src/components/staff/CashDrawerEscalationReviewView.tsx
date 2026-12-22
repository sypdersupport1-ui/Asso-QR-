/**
 * apps/web/src/components/staff/CashDrawerEscalationReviewView.tsx
 *
 * Interfaces 6 & 7: Manager Escalation Approval & Conditional-Close Morning Review
 * Authority: PO-DIR-2E.5-REMAINING-IMPLEMENTATION-01 (DEF-2E.5-01)
 *
 * Capabilities:
 * - Lists shifts closed with exceptions or pending escalation reviews.
 * - Enforces anti-self-approval: manager cannot approve their own shift close.
 * - Displays signed variance, closing supervisor, and incident notes.
 * - Records immutable review audit event into cash_drawer_escalation_reviews.
 * - Approval releases the next-shift opening lock on the drawer; Rejection preserves the lock.
 */

import { useState, useEffect, type FC, type FormEvent } from 'react';
import type { ApiClient } from '@asso/api-client';

export interface PendingDrawerEscalation {
  shiftId: string;
  drawerId?: string;
  businessDate?: string;
  closedByStaffId?: string;
  closedByStaffName?: string;
  cashVariancePaise?: number;
  expectedCashPaise?: number;
  physicalCashPaise?: number;
  approvalNotes?: string | null;
  incidentNotes?: string | null;
}

export interface CashDrawerEscalationReviewViewProps {
  outletId: string;
  staffSessionToken: string;
  apiClient: ApiClient;
  currentUserId?: string;
  userRole?: string;
}

export const CashDrawerEscalationReviewView: FC<CashDrawerEscalationReviewViewProps> = ({
  outletId,
  staffSessionToken,
  apiClient,
  currentUserId,
}) => {
  const [escalations, setEscalations] = useState<PendingDrawerEscalation[]>([]);
  const [selectedShift, setSelectedShift] = useState<PendingDrawerEscalation | null>(null);
  const [reviewDecision, setReviewDecision] = useState<'Approved' | 'Rejected'>('Approved');
  const [reviewNotes, setReviewNotes] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [actionLoading, setActionLoading] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const formatINR = (paise = 0) => {
    const isNegative = paise < 0;
    const absVal = Math.abs(paise) / 100;
    const formatted = absVal.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return isNegative ? `-₹${formatted}` : `₹${formatted}`;
  };

  const loadEscalations = async () => {
    try {
      setLoading(true);
      setStatusMessage(null);
      const res = (await apiClient.listPendingCashDrawerEscalations(outletId, staffSessionToken)) as { escalations?: PendingDrawerEscalation[] } | undefined;
      setEscalations(res?.escalations ?? []);
      setSelectedShift(null);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load pending escalations';
      setStatusMessage({ type: 'error', text: `Failed to load pending escalations: ${msg}` });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadEscalations();
  }, [outletId, staffSessionToken]);

  const handleReviewSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedShift) return;

    if (!reviewNotes.trim()) {
      setStatusMessage({ type: 'error', text: 'Mandatory review notes/remarks are required.' });
      return;
    }

    // Anti-self-approval check on client side for immediate feedback
    if (currentUserId && selectedShift.closedByStaffId === currentUserId) {
      setStatusMessage({
        type: 'error',
        text: 'ANTI-SELF-APPROVAL ENFORCED: You closed this shift. A different manager must review and approve this escalation.',
      });
      return;
    }

    try {
      setActionLoading(true);
      setStatusMessage(null);
      await apiClient.approveCashDrawerEscalation(
        selectedShift.shiftId,
        {
          outlet_id: outletId,
          decision: reviewDecision,
          notes: reviewNotes.trim(),
        },
        staffSessionToken
      );

      const decisionText = reviewDecision === 'Approved'
        ? 'Drawer restriction released; next shift can now open.'
        : 'Shift remains in exception status.';

      setStatusMessage({
        type: 'success',
        text: `Escalation for shift ${selectedShift.shiftId} successfully marked "${reviewDecision}". ${decisionText}`,
      });
      setReviewNotes('');
      await loadEscalations();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Review action failed';
      setStatusMessage({ type: 'error', text: `Review action failed: ${msg}` });
    } finally {
      setActionLoading(false);
    }
  };

  return (
    <div style={{ padding: '1.5rem', fontFamily: 'system-ui, sans-serif', maxWidth: '1200px', margin: '0 auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <h2 style={{ margin: 0, color: '#111827', fontSize: '1.5rem' }}>Cash Drawer Escalation Review</h2>
          <p style={{ margin: '0.25rem 0 0', color: '#6B7280', fontSize: '0.875rem' }}>
            Morning review inbox for conditional shift closes, cash overages, and shortages (DEF-2E.5-01).
          </p>
        </div>
        <button
          onClick={() => { void loadEscalations(); }}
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
          {loading ? 'Refreshing...' : 'Refresh Inbox'}
        </button>
      </div>

      {statusMessage && (
        <div style={{
          padding: '1rem',
          borderRadius: '0.5rem',
          marginBottom: '1.5rem',
          background: statusMessage.type === 'success' ? '#D1FAE5' : '#FEE2E2',
          color: statusMessage.type === 'success' ? '#065F46' : '#991B1B',
          border: `1px solid ${statusMessage.type === 'success' ? '#A7F3D0' : '#FECACA'}`,
        }}>
          {statusMessage.text}
        </div>
      )}

      {loading && escalations.length === 0 && (
        <div style={{ padding: '3rem', textAlign: 'center', color: '#6B7280' }}>Loading pending escalations...</div>
      )}

      {!loading && escalations.length === 0 && (
        <div style={{
          background: '#F9FAFB',
          border: '1px dashed #D1D5DB',
          borderRadius: '0.5rem',
          padding: '3rem',
          textAlign: 'center',
          color: '#4B5563',
        }}>
          <div style={{ fontSize: '2rem', marginBottom: '0.5rem' }}>✓</div>
          <div style={{ fontWeight: 600, fontSize: '1.125rem', color: '#111827' }}>No Pending Escalations</div>
          <p style={{ fontSize: '0.875rem', color: '#6B7280', margin: '0.25rem 0 0' }}>
            All cash drawer shifts are balanced or approved. All drawers are cleared for normal shift opening.
          </p>
        </div>
      )}

      {escalations.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: selectedShift ? '1fr 1fr' : '1fr', gap: '1.5rem' }}>
          {/* Escalations List */}
          <div style={{ background: '#FFFFFF', border: '1px solid #E5E7EB', borderRadius: '0.5rem', overflow: 'hidden', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' }}>
            <div style={{ padding: '0.875rem 1.25rem', background: '#F9FAFB', borderBottom: '1px solid #E5E7EB', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: '1rem', color: '#111827' }}>Pending Review Queue ({String(escalations.length)})</h3>
              <span style={{ fontSize: '0.75rem', background: '#FEE2E2', color: '#991B1B', padding: '0.2rem 0.5rem', borderRadius: '0.25rem', fontWeight: 600 }}>
                BLOCKING NEXT SHIFT
              </span>
            </div>

            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.875rem' }}>
                <thead>
                  <tr style={{ background: '#F9FAFB', borderBottom: '1px solid #E5E7EB', color: '#4B5563' }}>
                    <th style={{ padding: '0.75rem 1rem' }}>Drawer</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Business Date</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Variance</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Closed By</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {escalations.map((esc) => {
                    const isSelf = currentUserId && esc.closedByStaffId === currentUserId;
                    const isSelected = selectedShift?.shiftId === esc.shiftId;
                    const variance = esc.cashVariancePaise ?? 0;
                    return (
                      <tr key={esc.shiftId} style={{ borderBottom: '1px solid #F3F4F6', background: isSelected ? '#EFF6FF' : 'transparent' }}>
                        <td style={{ padding: '0.75rem 1rem', fontWeight: 600 }}>{esc.drawerId ?? '—'}</td>
                        <td style={{ padding: '0.75rem 1rem' }}>{esc.businessDate ?? '—'}</td>
                        <td style={{
                          padding: '0.75rem 1rem',
                          fontWeight: 700,
                          color: variance === 0 ? '#10B981' : '#EF4444',
                        }}>
                          {formatINR(variance)}
                        </td>
                        <td style={{ padding: '0.75rem 1rem' }}>
                          {esc.closedByStaffName ?? 'Staff'}
                          {isSelf && (
                            <span style={{ marginLeft: '0.25rem', fontSize: '0.7rem', color: '#EF4444', fontWeight: 600 }}>
                              (You)
                            </span>
                          )}
                        </td>
                        <td style={{ padding: '0.75rem 1rem' }}>
                          <button
                            onClick={() => { setSelectedShift(esc); }}
                            style={{
                              padding: '0.35rem 0.75rem',
                              background: isSelected ? '#1E40AF' : '#2563EB',
                              color: '#FFFFFF',
                              border: 'none',
                              borderRadius: '0.25rem',
                              fontSize: '0.75rem',
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            Review
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Selected Escalation Review Form */}
          {selectedShift && (
            <div style={{ background: '#FFFFFF', border: '1px solid #E5E7EB', borderRadius: '0.5rem', padding: '1.25rem', boxShadow: '0 1px 3px rgba(0,0,0,0.1)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', borderBottom: '1px solid #E5E7EB', paddingBottom: '0.5rem' }}>
                <h3 style={{ margin: 0, fontSize: '1.125rem', color: '#111827' }}>
                  Review Escalation: {selectedShift.drawerId ?? '—'}
                </h3>
                <button
                  onClick={() => { setSelectedShift(null); }}
                  style={{ background: 'none', border: 'none', color: '#6B7280', fontSize: '1.25rem', cursor: 'pointer' }}
                >
                  ×
                </button>
              </div>

              <div style={{ background: '#F9FAFB', padding: '0.875rem', borderRadius: '0.375rem', fontSize: '0.8125rem', marginBottom: '1rem', lineHeight: '1.6' }}>
                <div><strong>Shift ID:</strong> {selectedShift.shiftId}</div>
                <div><strong>Business Date:</strong> {selectedShift.businessDate ?? '—'}</div>
                <div><strong>Closed By:</strong> {selectedShift.closedByStaffName ?? 'Staff'} ({selectedShift.closedByStaffId ?? '—'})</div>
                <div><strong>Expected Cash:</strong> {formatINR(selectedShift.expectedCashPaise ?? 0)}</div>
                <div><strong>Physical Cash Count:</strong> {formatINR(selectedShift.physicalCashPaise ?? 0)}</div>
                <div style={{ marginTop: '0.25rem', fontSize: '0.875rem' }}>
                  <strong>Variance:</strong>{' '}
                  <span style={{ fontWeight: 700, color: (selectedShift.cashVariancePaise ?? 0) === 0 ? '#10B981' : '#EF4444' }}>
                    {formatINR(selectedShift.cashVariancePaise ?? 0)}
                  </span>
                </div>
                {selectedShift.approvalNotes && (
                  <div style={{ marginTop: '0.5rem', fontStyle: 'italic', color: '#4B5563' }}>
                    <strong>Supervisor Closing Notes:</strong> &quot;{selectedShift.approvalNotes}&quot;
                  </div>
                )}
                {selectedShift.incidentNotes && (
                  <div style={{ marginTop: '0.5rem', padding: '0.5rem', background: '#FEF2F2', borderRadius: '0.25rem', border: '1px solid #FECACA', color: '#991B1B' }}>
                    <strong>Incident Report Narrative:</strong>
                    <div>{selectedShift.incidentNotes}</div>
                  </div>
                )}
              </div>

              {currentUserId && selectedShift.closedByStaffId === currentUserId ? (
                <div style={{ padding: '1rem', background: '#FEE2E2', color: '#991B1B', borderRadius: '0.375rem', fontSize: '0.875rem', fontWeight: 500 }}>
                  ⚠️ Anti-Self-Approval Restriction: You recorded the close of this shift. Another authorized manager must review and sign off on this escalation.
                </div>
              ) : (
                <form onSubmit={(e) => { void handleReviewSubmit(e); }}>
                  <div style={{ marginBottom: '1rem' }}>
                    <label style={{ display: 'block', fontSize: '0.8125rem', fontWeight: 600, color: '#374151', marginBottom: '0.25rem' }}>
                      Review Decision:
                    </label>
                    <div style={{ display: 'flex', gap: '1rem' }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.875rem', cursor: 'pointer' }}>
                        <input
                          type="radio"
                          name="reviewDecision"
                          value="Approved"
                          checked={reviewDecision === 'Approved'}
                          onChange={() => { setReviewDecision('Approved'); }}
                        />
                        <span style={{ color: '#065F46', fontWeight: 600 }}>Approve & Clear Shift Lock</span>
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.875rem', cursor: 'pointer' }}>
                        <input
                          type="radio"
                          name="reviewDecision"
                          value="Rejected"
                          checked={reviewDecision === 'Rejected'}
                          onChange={() => { setReviewDecision('Rejected'); }}
                        />
                        <span style={{ color: '#991B1B', fontWeight: 600 }}>Reject (Keep Exception Active)</span>
                      </label>
                    </div>
                  </div>

                  <div style={{ marginBottom: '1.25rem' }}>
                    <label style={{ display: 'block', fontSize: '0.8125rem', fontWeight: 600, color: '#374151', marginBottom: '0.25rem' }}>
                      Manager Remarks / Resolution Notes (Mandatory):
                    </label>
                    <textarea
                      rows={3}
                      placeholder="e.g. Verified coin discrepancy against till tape. Discrepancy explained and resolved."
                      value={reviewNotes}
                      onChange={(e) => { setReviewNotes(e.target.value); }}
                      required
                      style={{ width: '100%', padding: '0.5rem', border: '1px solid #D1D5DB', borderRadius: '0.375rem', fontSize: '0.875rem', boxSizing: 'border-box' }}
                    />
                    <span style={{ fontSize: '0.75rem', color: '#6B7280' }}>
                      Recorded into immutable audit ledger cash_drawer_escalation_reviews.
                    </span>
                  </div>

                  <button
                    type="submit"
                    disabled={actionLoading}
                    style={{
                      width: '100%',
                      padding: '0.625rem',
                      background: reviewDecision === 'Approved' ? '#10B981' : '#DC2626',
                      color: '#FFFFFF',
                      border: 'none',
                      borderRadius: '0.375rem',
                      fontWeight: 600,
                      fontSize: '0.875rem',
                      cursor: actionLoading ? 'not-allowed' : 'pointer',
                    }}
                  >
                    {actionLoading ? 'Recording Review...' : `Submit Review (${reviewDecision})`}
                  </button>
                </form>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
