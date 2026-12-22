'use client';

import { useState, useEffect, type FC, type FormEvent } from 'react';
import type { ApiClient } from '@asso/api-client';

export interface AdminApprovalPolicy {
  actionType: string;
  thresholdAmount?: number | null;
  autoExpireMinutes?: number | null;
  isEnabled: boolean;
}

export interface ApprovalPoliciesAdminViewProps {
  outletId: string;
  staffSessionToken: string;
  apiClient: ApiClient;
  userRole?: string;
}

export const ApprovalPoliciesAdminView: FC<ApprovalPoliciesAdminViewProps> = ({
  outletId,
  staffSessionToken,
  apiClient,
}) => {
  const [policies, setPolicies] = useState<AdminApprovalPolicy[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Edit modal state
  const [editingPolicy, setEditingPolicy] = useState<AdminApprovalPolicy | null>(null);
  const [editThresholdRupees, setEditThresholdRupees] = useState<string>('500.00');
  const [editExpireMinutes, setEditExpireMinutes] = useState<number>(30);
  const [editIsEnabled, setEditIsEnabled] = useState<boolean>(true);

  const formatINR = (paise?: number | null) => {
    if (paise === null || paise === undefined) return 'No threshold (Always requires approval)';
    return `₹${(paise / 100).toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  };

  const loadData = async () => {
    try {
      setLoading(true);
      setError(null);
      const res = (await apiClient.listApprovalPolicies(outletId, staffSessionToken)) as AdminApprovalPolicy[];
      setPolicies(Array.isArray(res) ? res : []);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load approval policies';
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, [outletId, staffSessionToken]);

  const handleEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingPolicy) return;
    try {
      setError(null);
      setSuccess(null);
      const paise = editThresholdRupees ? Math.round(parseFloat(editThresholdRupees) * 100) : null;

      await apiClient.updateApprovalPolicy(
        editingPolicy.actionType,
        {
          thresholdAmount: paise,
          autoExpireMinutes: editExpireMinutes,
          isEnabled: editIsEnabled,
          outletId,
        },
        staffSessionToken
      );

      setSuccess(`Approval policy for "${editingPolicy.actionType}" updated successfully.`);
      setEditingPolicy(null);
      void loadData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to update approval policy';
      setError(msg);
    }
  };

  return (
    <div>
      <div style={{ marginBottom: '24px' }}>
        <h1 style={{ fontSize: '24px', fontWeight: 'bold', color: '#0F172A', margin: '0 0 6px 0' }}>
          Sensitive-Action Approval Policies (ADM-009)
        </h1>
        <p style={{ fontSize: '14px', color: '#64748B', margin: 0 }}>
          Configure monetary thresholds and auto-expiry windows that mandate dual-custody managerial authorization before execution.
        </p>
      </div>

      {error && (
        <div
          style={{
            padding: '12px 16px',
            backgroundColor: '#FEF2F2',
            border: '1px solid #FCA5A5',
            borderRadius: '6px',
            color: '#B91C1C',
            marginBottom: '16px',
            fontSize: '13px',
          }}
        >
          {error}
        </div>
      )}

      {success && (
        <div
          style={{
            padding: '12px 16px',
            backgroundColor: '#F0FDF4',
            border: '1px solid #86EFAC',
            borderRadius: '6px',
            color: '#15803D',
            marginBottom: '16px',
            fontSize: '13px',
          }}
        >
          {success}
        </div>
      )}

      {loading ? (
        <div style={{ padding: '32px', textAlign: 'center', color: '#64748B' }}>Loading approval policies...</div>
      ) : (
        <div
          style={{
            backgroundColor: '#FFFFFF',
            borderRadius: '8px',
            border: '1px solid #E2E8F0',
            overflow: 'hidden',
            boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
          }}
        >
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '13px' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid #E2E8F0', backgroundColor: '#F8FAFC' }}>
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Action Type</th>
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Approval Threshold</th>
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Auto-Expiry Window</th>
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Status</th>
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {policies.map((p) => (
                <tr key={p.actionType} style={{ borderBottom: '1px solid #F1F5F9' }}>
                  <td style={{ padding: '12px 16px', fontWeight: '600', color: '#0F172A', fontFamily: 'monospace' }}>
                    {p.actionType}
                  </td>
                  <td style={{ padding: '12px 16px', color: '#0F172A', fontFamily: 'monospace' }}>
                    {formatINR(p.thresholdAmount)}
                  </td>
                  <td style={{ padding: '12px 16px', color: '#475569' }}>
                    {p.autoExpireMinutes ? String(p.autoExpireMinutes) + ' minutes' : 'No auto-expiry'}
                  </td>
                  <td style={{ padding: '12px 16px' }}>
                    <span
                      style={{
                        padding: '3px 8px',
                        borderRadius: '4px',
                        fontSize: '11px',
                        fontWeight: '600',
                        backgroundColor: p.isEnabled ? '#DCFCE7' : '#F1F5F9',
                        color: p.isEnabled ? '#15803D' : '#64748B',
                      }}
                    >
                      {p.isEnabled ? 'Enforced' : 'Disabled'}
                    </span>
                  </td>
                  <td style={{ padding: '12px 16px' }}>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingPolicy(p);
                        setEditThresholdRupees(
                          p.thresholdAmount !== null && p.thresholdAmount !== undefined
                            ? (p.thresholdAmount / 100).toFixed(2)
                            : ''
                        );
                        setEditExpireMinutes(p.autoExpireMinutes ?? 30);
                        setEditIsEnabled(p.isEnabled);
                      }}
                      style={{
                        padding: '4px 10px',
                        backgroundColor: '#F1F5F9',
                        color: '#0F172A',
                        border: '1px solid #CBD5E1',
                        borderRadius: '4px',
                        fontSize: '12px',
                        cursor: 'pointer',
                      }}
                    >
                      Configure
                    </button>
                  </td>
                </tr>
              ))}
              {policies.length === 0 && (
                <tr>
                  <td colSpan={5} style={{ padding: '24px', textAlign: 'center', color: '#64748B' }}>
                    No approval policies configured.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Edit Modal */}
      {editingPolicy && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px',
            zIndex: 50,
          }}
        >
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '8px',
              maxWidth: '440px',
              width: '100%',
              padding: '24px',
              boxShadow: '0 10px 25px rgba(0,0,0,0.15)',
            }}
          >
            <h3 style={{ fontSize: '18px', fontWeight: 'bold', color: '#0F172A', margin: '0 0 16px 0' }}>
              Configure Policy: {editingPolicy.actionType}
            </h3>
            <form
              onSubmit={(e) => {
                void handleEdit(e);
              }}
              style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}
            >
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#334155', marginBottom: '4px' }}>
                  Approval Threshold Amount (₹ INR)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder="e.g. 500.00 (leave blank to require approval for any amount)"
                  value={editThresholdRupees}
                  onChange={(e) => {
                    setEditThresholdRupees(e.target.value);
                  }}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    border: '1px solid #CBD5E1',
                    borderRadius: '6px',
                    fontSize: '14px',
                    boxSizing: 'border-box',
                  }}
                />
                <span style={{ fontSize: '11px', color: '#64748B' }}>
                  Actions above this amount trigger HTTP 202 and require managerial approval.
                </span>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#334155', marginBottom: '4px' }}>
                  Auto-Expiry Window (Minutes)
                </label>
                <input
                  type="number"
                  min={1}
                  required
                  value={editExpireMinutes}
                  onChange={(e) => {
                    setEditExpireMinutes(parseInt(e.target.value, 10) || 30);
                  }}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    border: '1px solid #CBD5E1',
                    borderRadius: '6px',
                    fontSize: '14px',
                    boxSizing: 'border-box',
                  }}
                />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <input
                  type="checkbox"
                  id="editIsEnabled"
                  checked={editIsEnabled}
                  onChange={(e) => {
                    setEditIsEnabled(e.target.checked);
                  }}
                />
                <label htmlFor="editIsEnabled" style={{ fontSize: '13px', color: '#334155' }}>
                  Policy Enforced
                </label>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '8px' }}>
                <button
                  type="button"
                  onClick={() => {
                    setEditingPolicy(null);
                  }}
                  style={{
                    padding: '8px 14px',
                    backgroundColor: '#F1F5F9',
                    color: '#475569',
                    border: '1px solid #CBD5E1',
                    borderRadius: '6px',
                    fontSize: '13px',
                    cursor: 'pointer',
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  style={{
                    padding: '8px 16px',
                    backgroundColor: '#2563EB',
                    color: '#FFFFFF',
                    border: 'none',
                    borderRadius: '6px',
                    fontSize: '13px',
                    fontWeight: '600',
                    cursor: 'pointer',
                  }}
                >
                  Save Policy
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
