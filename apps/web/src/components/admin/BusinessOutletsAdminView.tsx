'use client';

import { useState, useEffect, type FC, type FormEvent } from 'react';
import type { ApiClient } from '@asso/api-client';

export interface AdminBusinessProfile {
  id?: string;
  name: string;
  businessDayCutoff?: string;
  business_day_cutoff?: string;
  timezone?: string;
}

export interface AdminOutletItem {
  id: string;
  name: string;
  code?: string;
  handoverMode?: 'expediter_controlled' | 'station_direct';
  handover_mode?: string;
}

export interface BusinessOutletsAdminViewProps {
  outletId: string;
  staffSessionToken: string;
  apiClient: ApiClient;
  userRole?: string;
}

export const BusinessOutletsAdminView: FC<BusinessOutletsAdminViewProps> = ({
  outletId,
  staffSessionToken,
  apiClient,
}) => {
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [business, setBusiness] = useState<AdminBusinessProfile | null>(null);
  const [outlets, setOutlets] = useState<AdminOutletItem[]>([]);

  // Editing state for business
  const [isEditingBusiness, setIsEditingBusiness] = useState(false);
  const [bizName, setBizName] = useState('');
  const [bizCutoff, setBizCutoff] = useState('04:00');
  const [bizTimezone, setBizTimezone] = useState('Asia/Kolkata');

  // Editing state for outlet
  const [editingOutlet, setEditingOutlet] = useState<AdminOutletItem | null>(null);
  const [outletName, setOutletName] = useState('');
  const [outletHandover, setOutletHandover] = useState<'expediter_controlled' | 'station_direct'>('expediter_controlled');

  const loadData = async () => {
    try {
      setLoading(true);
      setError(null);
      const [biz, outletList] = (await Promise.all([
        apiClient.getBusiness(staffSessionToken),
        apiClient.listOutlets(staffSessionToken),
      ])) as [AdminBusinessProfile, AdminOutletItem[]];
      setBusiness(biz);
      setBizName(biz.name);
      setBizCutoff(biz.businessDayCutoff ?? biz.business_day_cutoff ?? '04:00');
      setBizTimezone(biz.timezone ?? 'Asia/Kolkata');
      setOutlets(outletList);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load business profile and outlets';
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, [outletId, staffSessionToken]);

  const handleSaveBusiness = async (e: FormEvent) => {
    e.preventDefault();
    try {
      setError(null);
      setSuccess(null);
      await apiClient.updateBusiness(
        {
          name: bizName,
          businessDayCutoff: bizCutoff,
          timezone: bizTimezone,
        },
        staffSessionToken
      );
      setSuccess('Business profile updated successfully');
      setIsEditingBusiness(false);
      void loadData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to update business profile';
      setError(msg);
    }
  };

  const handleSaveOutlet = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingOutlet) return;
    try {
      setError(null);
      setSuccess(null);
      await apiClient.updateOutlet(
        editingOutlet.id,
        {
          name: outletName,
          handoverMode: outletHandover,
        },
        staffSessionToken
      );
      setSuccess(`Outlet ${outletName} updated successfully`);
      setEditingOutlet(null);
      void loadData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to update outlet';
      setError(msg);
    }
  };

  return (
    <div>
      <div style={{ marginBottom: '24px' }}>
        <h1 style={{ fontSize: '24px', fontWeight: 'bold', color: '#0F172A', margin: '0 0 6px 0' }}>
          Business & Outlet Settings
        </h1>
        <p style={{ fontSize: '14px', color: '#64748B', margin: 0 }}>
          Manage business legal profile, daily operational cutoff (04:00 AM), and outlet fulfillment routing modes.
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
        <div style={{ padding: '32px', textAlign: 'center', color: '#64748B' }}>Loading settings...</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          {/* Business Profile Card */}
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '8px',
              border: '1px solid #E2E8F0',
              padding: '24px',
              boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h2 style={{ fontSize: '18px', fontWeight: '600', color: '#0F172A', margin: 0 }}>Business Profile</h2>
              {!isEditingBusiness ? (
                <button
                  type="button"
                  onClick={() => { setIsEditingBusiness(true); }}
                  style={{
                    padding: '6px 14px',
                    backgroundColor: '#2563EB',
                    color: '#FFFFFF',
                    border: 'none',
                    borderRadius: '6px',
                    fontSize: '13px',
                    fontWeight: '500',
                    cursor: 'pointer',
                  }}
                >
                  Edit Profile
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => { setIsEditingBusiness(false); }}
                  style={{
                    padding: '6px 14px',
                    backgroundColor: '#64748B',
                    color: '#FFFFFF',
                    border: 'none',
                    borderRadius: '6px',
                    fontSize: '13px',
                    fontWeight: '500',
                    cursor: 'pointer',
                  }}
                >
                  Cancel
                </button>
              )}
            </div>

            {!isEditingBusiness ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '16px' }}>
                <div>
                  <div style={{ fontSize: '12px', color: '#64748B', marginBottom: '4px' }}>Business Name</div>
                  <div style={{ fontSize: '15px', fontWeight: '600', color: '#0F172A' }}>{business?.name ?? '—'}</div>
                </div>
                <div>
                  <div style={{ fontSize: '12px', color: '#64748B', marginBottom: '4px' }}>Operating Cutoff Time</div>
                  <div style={{ fontSize: '15px', fontWeight: '600', color: '#0F172A' }}>
                    {business?.businessDayCutoff ?? business?.business_day_cutoff ?? '04:00'} (Option 17.1B)
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: '12px', color: '#64748B', marginBottom: '4px' }}>Timezone</div>
                  <div style={{ fontSize: '15px', fontWeight: '600', color: '#0F172A' }}>{business?.timezone ?? 'Asia/Kolkata'}</div>
                </div>
              </div>
            ) : (
              <form onSubmit={(e) => { void handleSaveBusiness(e); }} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '16px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#334155', marginBottom: '4px' }}>
                      Business Name
                    </label>
                    <input
                      type="text"
                      required
                      value={bizName}
                      onChange={(e) => { setBizName(e.target.value); }}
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
                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#334155', marginBottom: '4px' }}>
                      Operating Cutoff (HH:MM)
                    </label>
                    <input
                      type="text"
                      required
                      pattern="^([01]\d|2[0-3]):[0-5]\d$"
                      placeholder="04:00"
                      value={bizCutoff}
                      onChange={(e) => { setBizCutoff(e.target.value); }}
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
                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#334155', marginBottom: '4px' }}>
                      Timezone
                    </label>
                    <input
                      type="text"
                      required
                      value={bizTimezone}
                      onChange={(e) => { setBizTimezone(e.target.value); }}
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
                </div>
                <div>
                  <button
                    type="submit"
                    style={{
                      padding: '8px 18px',
                      backgroundColor: '#16A34A',
                      color: '#FFFFFF',
                      border: 'none',
                      borderRadius: '6px',
                      fontSize: '13px',
                      fontWeight: '600',
                      cursor: 'pointer',
                    }}
                  >
                    Save Business Changes
                  </button>
                </div>
              </form>
            )}
          </div>

          {/* Outlets List Card */}
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '8px',
              border: '1px solid #E2E8F0',
              padding: '24px',
              boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
            }}
          >
            <h2 style={{ fontSize: '18px', fontWeight: '600', color: '#0F172A', marginBottom: '16px' }}>Outlets & Locations</h2>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '13px' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid #E2E8F0', backgroundColor: '#F8FAFC' }}>
                    <th style={{ padding: '10px 12px', color: '#475569', fontWeight: '600' }}>Outlet Name</th>
                    <th style={{ padding: '10px 12px', color: '#475569', fontWeight: '600' }}>Code</th>
                    <th style={{ padding: '10px 12px', color: '#475569', fontWeight: '600' }}>Fulfillment Handover Mode</th>
                    <th style={{ padding: '10px 12px', color: '#475569', fontWeight: '600' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {outlets.map((o) => {
                    const handoverMode = o.handoverMode ?? (o.handover_mode === 'station_direct' ? 'station_direct' : 'expediter_controlled');
                    const isStationDirect = handoverMode === 'station_direct';
                    return (
                      <tr key={o.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                        <td style={{ padding: '12px', fontWeight: '600', color: '#0F172A' }}>{o.name}</td>
                        <td style={{ padding: '12px', color: '#64748B', fontFamily: 'monospace' }}>{o.code ?? '—'}</td>
                        <td style={{ padding: '12px' }}>
                          <span
                            style={{
                              padding: '3px 8px',
                              borderRadius: '4px',
                              fontSize: '11px',
                              fontWeight: '600',
                              backgroundColor: isStationDirect ? '#FEF3C7' : '#EFF6FF',
                              color: isStationDirect ? '#B45309' : '#1D4ED8',
                            }}
                          >
                            {isStationDirect ? 'Station Direct' : 'Expediter Controlled'}
                          </span>
                        </td>
                        <td style={{ padding: '12px' }}>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingOutlet(o);
                              setOutletName(o.name);
                              setOutletHandover(handoverMode);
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
                            Edit
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {outlets.length === 0 && (
                    <tr>
                      <td colSpan={4} style={{ padding: '24px', textAlign: 'center', color: '#64748B' }}>
                        No outlets found.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Edit Outlet Modal */}
          {editingOutlet && (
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
                  maxWidth: '480px',
                  width: '100%',
                  padding: '24px',
                  boxShadow: '0 10px 25px rgba(0,0,0,0.15)',
                }}
              >
                <h3 style={{ fontSize: '18px', fontWeight: 'bold', color: '#0F172A', margin: '0 0 16px 0' }}>
                  Edit Outlet: {editingOutlet.name}
                </h3>
                <form onSubmit={(e) => { void handleSaveOutlet(e); }} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#334155', marginBottom: '4px' }}>
                      Outlet Name
                    </label>
                    <input
                      type="text"
                      required
                      value={outletName}
                      onChange={(e) => { setOutletName(e.target.value); }}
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
                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#334155', marginBottom: '4px' }}>
                      Handover Mode (SP-20.2)
                    </label>
                    <select
                      value={outletHandover}
                      onChange={(e) => { setOutletHandover(e.target.value === 'station_direct' ? 'station_direct' : 'expediter_controlled'); }}
                      style={{
                        width: '100%',
                        padding: '8px 12px',
                        border: '1px solid #CBD5E1',
                        borderRadius: '6px',
                        fontSize: '14px',
                        boxSizing: 'border-box',
                      }}
                    >
                      <option value="expediter_controlled">Expediter Controlled (Default: Expediter marks handover)</option>
                      <option value="station_direct">Station Direct (Line stations mark handover directly)</option>
                    </select>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '8px' }}>
                    <button
                      type="button"
                      onClick={() => { setEditingOutlet(null); }}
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
                      Update Outlet
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
