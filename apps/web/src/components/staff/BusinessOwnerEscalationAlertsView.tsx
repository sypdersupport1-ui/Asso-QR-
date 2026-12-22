/**
 * apps/web/src/components/staff/BusinessOwnerEscalationAlertsView.tsx
 *
 * Durable Business Owner Notification & Alert Management
 * Authority: PO-DIR-2E.5-REMAINING-IMPLEMENTATION-01 (GAP-2E.5-02)
 *
 * Displays high-variance alerts (> ₹1,000), delivery tracking status,
 * attempt counts, failure reasons, and provides retry and acknowledgment actions.
 */

import { useState, useEffect, type FC, type FormEvent } from 'react';
import type { ApiClient } from '@asso/api-client';

export interface EscalationAlert {
  id: string;
  alertType?: string;
  drawerId?: string;
  shiftId?: string;
  variancePaise?: number;
  status: string;
  attemptCount?: number;
  recipientRole?: string;
  recipientIdentity?: string;
  createdAt: string;
  lastAttemptedAt?: string | null;
  incidentNotes?: string | null;
  resolutionNotes?: string | null;
}

export interface BusinessOwnerEscalationAlertsViewProps {
  outletId: string;
  staffSessionToken: string;
  apiClient: ApiClient;
  userRole?: string;
}

export const BusinessOwnerEscalationAlertsView: FC<BusinessOwnerEscalationAlertsViewProps> = ({
  outletId,
  staffSessionToken,
  apiClient,
}) => {
  const [alerts, setAlerts] = useState<EscalationAlert[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [actionLoading, setActionLoading] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [selectedAlert, setSelectedAlert] = useState<EscalationAlert | null>(null);
  const [ackNotes, setAckNotes] = useState<string>('');

  const formatINR = (paise = 0) => {
    const isNegative = paise < 0;
    const absVal = Math.abs(paise) / 100;
    const formatted = absVal.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return isNegative ? `-₹${formatted}` : `₹${formatted}`;
  };

  const loadAlerts = async () => {
    try {
      setLoading(true);
      const res = (await apiClient.listFinancialEscalationNotifications(outletId, staffSessionToken)) as { notifications?: EscalationAlert[] } | undefined;
      setAlerts(res?.notifications ?? []);
      setSelectedAlert(null);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load alerts';
      setStatusMessage({ type: 'error', text: `Failed to load alerts: ${msg}` });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAlerts();
  }, [outletId, staffSessionToken]);

  const handleRetry = async (notificationId: string) => {
    try {
      setActionLoading(true);
      setStatusMessage(null);
      await apiClient.retryFinancialEscalationNotification(notificationId, outletId, staffSessionToken);
      setStatusMessage({ type: 'success', text: `Alert delivery retried successfully.` });
      await loadAlerts();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Retry failed';
      setStatusMessage({ type: 'error', text: `Retry failed: ${msg}` });
    } finally {
      setActionLoading(false);
    }
  };

  const handleAcknowledge = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedAlert) return;

    try {
      setActionLoading(true);
      setStatusMessage(null);
      await apiClient.acknowledgeFinancialEscalationNotification(
        selectedAlert.id,
        outletId,
        ackNotes.trim() || undefined,
        staffSessionToken
      );
      setStatusMessage({ type: 'success', text: `Alert acknowledged by Business Owner.` });
      setAckNotes('');
      await loadAlerts();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Acknowledgment failed';
      setStatusMessage({ type: 'error', text: `Acknowledgment failed: ${msg}` });
    } finally {
      setActionLoading(false);
    }
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'Acknowledged':
        return { bg: '#D1FAE5', text: '#065F46' };
      case 'Delivered':
        return { bg: '#DBEAFE', text: '#1E40AF' };
      case 'Pending':
        return { bg: '#FEF3C7', text: '#92400E' };
      case 'Failed':
        return { bg: '#FEE2E2', text: '#991B1B' };
      default:
        return { bg: '#F3F4F6', text: '#4B5563' };
    }
  };

  return (
    <div style={{ padding: '1.5rem', fontFamily: 'system-ui, sans-serif', maxWidth: '1200px', margin: '0 auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <h2 style={{ margin: 0, color: '#111827', fontSize: '1.5rem' }}>Business Owner Escalation Alerts</h2>
          <p style={{ margin: '0.25rem 0 0', color: '#6B7280', fontSize: '0.875rem' }}>
            Durable financial escalation ledger for critical drawer variances (&gt; ₹1,000) and dispatch tracking.
          </p>
        </div>
        <button
          onClick={() => { void loadAlerts(); }}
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
          {loading ? 'Refreshing...' : 'Refresh Alerts'}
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

      {loading && alerts.length === 0 && (
        <div style={{ padding: '3rem', textAlign: 'center', color: '#6B7280' }}>Loading escalation alerts...</div>
      )}

      {!loading && alerts.length === 0 && (
        <div style={{
          background: '#F9FAFB',
          border: '1px dashed #D1D5DB',
          borderRadius: '0.5rem',
          padding: '3rem',
          textAlign: 'center',
          color: '#4B5563',
        }}>
          <div style={{ fontSize: '2rem', marginBottom: '0.5rem' }}>🛡️</div>
          <div style={{ fontWeight: 600, fontSize: '1.125rem', color: '#111827' }}>No Critical Alerts Recorded</div>
          <p style={{ fontSize: '0.875rem', color: '#6B7280', margin: '0.25rem 0 0' }}>
            No high-variance cash drawer events exceeding ₹1,000 have been logged for this outlet.
          </p>
        </div>
      )}

      {alerts.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: selectedAlert ? '1fr 1fr' : '1fr', gap: '1.5rem' }}>
          {/* Alerts List */}
          <div style={{ background: '#FFFFFF', border: '1px solid #E5E7EB', borderRadius: '0.5rem', overflow: 'hidden', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' }}>
            <div style={{ padding: '0.875rem 1.25rem', background: '#F9FAFB', borderBottom: '1px solid #E5E7EB', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: '1rem', color: '#111827' }}>Critical Alerts Ledger ({String(alerts.length)})</h3>
              <span style={{ fontSize: '0.75rem', background: '#FEE2E2', color: '#991B1B', padding: '0.2rem 0.5rem', borderRadius: '0.25rem', fontWeight: 600 }}>
                SEVERITY: CRITICAL
              </span>
            </div>

            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.875rem' }}>
                <thead>
                  <tr style={{ background: '#F9FAFB', borderBottom: '1px solid #E5E7EB', color: '#4B5563' }}>
                    <th style={{ padding: '0.75rem 1rem' }}>Drawer</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Variance</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Status</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Attempts</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Logged At</th>
                    <th style={{ padding: '0.75rem 1rem' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {alerts.map((al) => {
                    const badge = getStatusBadge(al.status);
                    const isSelected = selectedAlert?.id === al.id;
                    const drawerName = al.drawerId ?? '—';
                    const attempts = al.attemptCount ?? 0;
                    return (
                      <tr key={al.id} style={{ borderBottom: '1px solid #F3F4F6', background: isSelected ? '#EFF6FF' : 'transparent' }}>
                        <td style={{ padding: '0.75rem 1rem', fontWeight: 600 }}>{drawerName}</td>
                        <td style={{ padding: '0.75rem 1rem', fontWeight: 700, color: '#EF4444' }}>
                          {formatINR(al.variancePaise ?? 0)}
                        </td>
                        <td style={{ padding: '0.75rem 1rem' }}>
                          <span style={{
                            display: 'inline-block',
                            padding: '0.2rem 0.5rem',
                            borderRadius: '0.25rem',
                            fontSize: '0.75rem',
                            fontWeight: 600,
                            background: badge.bg,
                            color: badge.text,
                          }}>
                            {al.status}
                          </span>
                        </td>
                        <td style={{ padding: '0.75rem 1rem' }}>{String(attempts)}</td>
                        <td style={{ padding: '0.75rem 1rem', fontSize: '0.8125rem' }}>{new Date(al.createdAt).toLocaleString()}</td>
                        <td style={{ padding: '0.75rem 1rem', display: 'flex', gap: '0.5rem' }}>
                          <button
                            onClick={() => { setSelectedAlert(al); }}
                            style={{
                              padding: '0.3rem 0.6rem',
                              background: isSelected ? '#1E40AF' : '#2563EB',
                              color: '#FFFFFF',
                              border: 'none',
                              borderRadius: '0.25rem',
                              fontSize: '0.75rem',
                              cursor: 'pointer',
                            }}
                          >
                            Details
                          </button>
                          {al.status !== 'Acknowledged' && (
                            <button
                              onClick={() => { void handleRetry(al.id); }}
                              disabled={actionLoading}
                              style={{
                                padding: '0.3rem 0.6rem',
                                background: '#F3F4F6',
                                border: '1px solid #D1D5DB',
                                borderRadius: '0.25rem',
                                fontSize: '0.75rem',
                                cursor: 'pointer',
                              }}
                            >
                              Retry
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Alert Detail & Acknowledgment Panel */}
          {selectedAlert && (
            <div style={{ background: '#FFFFFF', border: '1px solid #E5E7EB', borderRadius: '0.5rem', padding: '1.25rem', boxShadow: '0 1px 3px rgba(0,0,0,0.1)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', borderBottom: '1px solid #E5E7EB', paddingBottom: '0.5rem' }}>
                <h3 style={{ margin: 0, fontSize: '1.125rem', color: '#111827' }}>Alert Details: {selectedAlert.id}</h3>
                <button
                  onClick={() => { setSelectedAlert(null); }}
                  style={{ background: 'none', border: 'none', color: '#6B7280', fontSize: '1.25rem', cursor: 'pointer' }}
                >
                  ×
                </button>
              </div>

              <div style={{ background: '#F9FAFB', padding: '0.875rem', borderRadius: '0.375rem', fontSize: '0.8125rem', marginBottom: '1rem', lineHeight: '1.6' }}>
                <div><strong>Alert Type:</strong> {selectedAlert.alertType ?? 'High Cash Variance'}</div>
                <div><strong>Shift ID:</strong> {selectedAlert.shiftId ?? '—'} ({selectedAlert.drawerId ?? '—'})</div>
                <div><strong>Cash Variance:</strong> <span style={{ color: '#EF4444', fontWeight: 700 }}>{formatINR(selectedAlert.variancePaise ?? 0)}</span></div>
                <div><strong>Delivery Status:</strong> {selectedAlert.status} (Attempts: {String(selectedAlert.attemptCount ?? 0)})</div>
                <div><strong>Target Recipient:</strong> {selectedAlert.recipientRole ?? 'BusinessOwner'} ({selectedAlert.recipientIdentity ?? '—'})</div>
                {selectedAlert.lastAttemptedAt && (
                  <div><strong>Last Attempted:</strong> {new Date(selectedAlert.lastAttemptedAt).toLocaleString()}</div>
                )}
                {selectedAlert.incidentNotes && (
                  <div style={{ marginTop: '0.5rem', padding: '0.5rem', background: '#FEF2F2', borderRadius: '0.25rem', border: '1px solid #FECACA', color: '#991B1B' }}>
                    <strong>Cashier/Supervisor Incident Note:</strong>
                    <div>{selectedAlert.incidentNotes}</div>
                  </div>
                )}
                {selectedAlert.resolutionNotes && (
                  <div style={{ marginTop: '0.5rem', padding: '0.5rem', background: '#ECFDF5', borderRadius: '0.25rem', border: '1px solid #A7F3D0', color: '#065F46' }}>
                    <strong>Resolution Record:</strong>
                    <div>{selectedAlert.resolutionNotes}</div>
                  </div>
                )}
              </div>

              {selectedAlert.status !== 'Acknowledged' && (
                <form onSubmit={(e) => { void handleAcknowledge(e); }}>
                  <div style={{ marginBottom: '1rem' }}>
                    <label style={{ display: 'block', fontSize: '0.8125rem', fontWeight: 600, color: '#374151', marginBottom: '0.25rem' }}>
                      Business Owner Acknowledgment Remarks:
                    </label>
                    <textarea
                      rows={3}
                      placeholder="e.g. Noted. Discussed with branch supervisor. Till investigation initiated."
                      value={ackNotes}
                      onChange={(e) => { setAckNotes(e.target.value); }}
                      style={{ width: '100%', padding: '0.5rem', border: '1px solid #D1D5DB', borderRadius: '0.375rem', fontSize: '0.875rem', boxSizing: 'border-box' }}
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={actionLoading}
                    style={{
                      width: '100%',
                      padding: '0.625rem',
                      background: '#10B981',
                      color: '#FFFFFF',
                      border: 'none',
                      borderRadius: '0.375rem',
                      fontWeight: 600,
                      fontSize: '0.875rem',
                      cursor: actionLoading ? 'not-allowed' : 'pointer',
                    }}
                  >
                    {actionLoading ? 'Recording...' : 'Acknowledge Alert'}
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
