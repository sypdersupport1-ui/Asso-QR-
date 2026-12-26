'use client';

import { useState, useEffect, type FC, type FormEvent } from 'react';
import type { ApiClient, CinemaScreenAdminItem } from '@asso/api-client';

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
  universalCinemaEnabled?: boolean;
  universal_cinema_enabled?: boolean;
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
  const [outletUniversalCinema, setOutletUniversalCinema] = useState<boolean>(false);

  // Universal Cinema Screens state (for active outletId)
  const [screens, setScreens] = useState<CinemaScreenAdminItem[]>([]);
  const [loadingScreens, setLoadingScreens] = useState<boolean>(false);
  const [newScreenCode, setNewScreenCode] = useState<string>('');
  const [newScreenLabel, setNewScreenLabel] = useState<string>('');
  const [editingScreen, setEditingScreen] = useState<CinemaScreenAdminItem | null>(null);
  const [editScreenCode, setEditScreenCode] = useState<string>('');
  const [editScreenLabel, setEditScreenLabel] = useState<string>('');

  const loadScreens = async () => {
    if (!outletId || typeof (apiClient as any).listAdminCinemaScreens !== 'function') return;
    try {
      setLoadingScreens(true);
      const list = await apiClient.listAdminCinemaScreens(outletId, staffSessionToken);
      setScreens(list);
    } catch {
      // Non-fatal if outlet has no cinema screens yet or mock mode omits endpoint
    } finally {
      setLoadingScreens(false);
    }
  };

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
      await loadScreens();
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
          universalCinemaEnabled: outletUniversalCinema,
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

  const handleToggleOutletUniversalCinema = async (outlet: AdminOutletItem) => {
    const current = Boolean(outlet.universalCinemaEnabled ?? outlet.universal_cinema_enabled);
    try {
      setError(null);
      setSuccess(null);
      await apiClient.updateOutlet(
        outlet.id,
        { universalCinemaEnabled: !current },
        staffSessionToken,
      );
      setSuccess(`Universal Cinema Ordering ${!current ? 'enabled' : 'disabled'} for ${outlet.name}`);
      void loadData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to update cinema flag';
      setError(msg);
    }
  };

  const handleCreateScreen = async (e: FormEvent) => {
    e.preventDefault();
    if (!newScreenCode.trim() || !newScreenLabel.trim()) return;
    try {
      setError(null);
      setSuccess(null);
      await apiClient.createAdminCinemaScreen(
        outletId,
        { screenCode: newScreenCode.trim(), screenLabel: newScreenLabel.trim() },
        staffSessionToken,
      );
      setNewScreenCode('');
      setNewScreenLabel('');
      setSuccess('Cinema screen created successfully');
      void loadScreens();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to create cinema screen';
      setError(msg);
    }
  };

  const handleSaveScreenEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingScreen) return;
    try {
      setError(null);
      setSuccess(null);
      await apiClient.updateAdminCinemaScreen(
        outletId,
        editingScreen.id,
        { screenCode: editScreenCode.trim(), screenLabel: editScreenLabel.trim() },
        staffSessionToken,
      );
      setEditingScreen(null);
      setSuccess('Cinema screen updated successfully');
      void loadScreens();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to update cinema screen';
      setError(msg);
    }
  };

  const handleToggleScreenActive = async (screen: CinemaScreenAdminItem) => {
    try {
      setError(null);
      setSuccess(null);
      await apiClient.updateAdminCinemaScreen(
        outletId,
        screen.id,
        { isActive: !screen.isActive },
        staffSessionToken,
      );
      setSuccess(`Screen ${screen.screenLabel} ${!screen.isActive ? 'activated' : 'deactivated'}`);
      void loadScreens();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to toggle cinema screen';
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
                              setOutletUniversalCinema(Boolean(o.universalCinemaEnabled ?? o.universal_cinema_enabled));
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
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: '#334155', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={outletUniversalCinema}
                      onChange={(e) => { setOutletUniversalCinema(e.target.checked); }}
                    />
                    <span>Enable Universal Cinema Ordering (/order)</span>
                  </label>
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
          {/* Cinema Screens Management Card */}
          <div
            data-testid="admin-cinema-screens-panel"
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '8px',
              border: '1px solid #E2E8F0',
              padding: '24px',
              boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '16px' }}>
              <div>
                <h2 style={{ fontSize: '18px', fontWeight: '600', color: '#0F172A', margin: 0 }}>
                  Universal Cinema Ordering &amp; Screens
                </h2>
                <p style={{ fontSize: '13px', color: '#64748B', margin: '4px 0 0 0' }}>
                  Configure outlet opt-in for /order and manage active cinema screens.
                </p>
              </div>
              {outlets.map((o) => {
                if (o.id !== outletId) return null;
                const enabled = Boolean(o.universalCinemaEnabled ?? o.universal_cinema_enabled);
                return (
                  <button
                    key={o.id}
                    type="button"
                    data-testid="toggle-universal-cinema-btn"
                    onClick={() => { void handleToggleOutletUniversalCinema(o); }}
                    style={{
                      padding: '8px 14px',
                      borderRadius: '6px',
                      border: '1px solid #CBD5E1',
                      backgroundColor: enabled ? '#DCFCE7' : '#F1F5F9',
                      color: enabled ? '#166534' : '#334155',
                      fontSize: '13px',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {enabled ? 'Universal Cinema: Enabled' : 'Universal Cinema: Disabled'}
                  </button>
                );
              })}
            </div>

            <form
              onSubmit={(e) => { void handleCreateScreen(e); }}
              style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '16px' }}
            >
              <input
                type="text"
                data-testid="new-screen-code-input"
                placeholder="Screen Code (e.g. SCR-1)"
                value={newScreenCode}
                onChange={(e) => { setNewScreenCode(e.target.value); }}
                required
                style={{ padding: '8px 12px', border: '1px solid #CBD5E1', borderRadius: '6px', fontSize: '13px' }}
              />
              <input
                type="text"
                data-testid="new-screen-label-input"
                placeholder="Display Label (e.g. Screen 1 IMAX)"
                value={newScreenLabel}
                onChange={(e) => { setNewScreenLabel(e.target.value); }}
                required
                style={{ flex: 1, minWidth: '180px', padding: '8px 12px', border: '1px solid #CBD5E1', borderRadius: '6px', fontSize: '13px' }}
              />
              <button
                type="submit"
                data-testid="create-screen-btn"
                style={{
                  padding: '8px 16px',
                  backgroundColor: '#2563EB',
                  color: '#FFFFFF',
                  border: 'none',
                  borderRadius: '6px',
                  fontSize: '13px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Add Screen
              </button>
            </form>

            {loadingScreens ? (
              <div style={{ fontSize: '13px', color: '#64748B' }}>Loading screens...</div>
            ) : screens.length === 0 ? (
              <div style={{ fontSize: '13px', color: '#64748B' }}>No cinema screens configured for this outlet yet.</div>
            ) : (
              <div style={{ display: 'grid', gap: '8px' }}>
                {screens.map((scr) => (
                  <div
                    key={scr.id}
                    data-testid={`admin-screen-row-${scr.id}`}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '10px',
                      padding: '10px 12px',
                      border: '1px solid #E2E8F0',
                      borderRadius: '6px',
                    }}
                  >
                    {editingScreen?.id === scr.id ? (
                      <form
                        onSubmit={(e) => { void handleSaveScreenEdit(e); }}
                        style={{ display: 'flex', gap: '8px', flex: 1, flexWrap: 'wrap' }}
                      >
                        <input
                          type="text"
                          value={editScreenCode}
                          onChange={(e) => { setEditScreenCode(e.target.value); }}
                          required
                          style={{ padding: '6px 10px', border: '1px solid #CBD5E1', borderRadius: '6px', fontSize: '13px' }}
                        />
                        <input
                          type="text"
                          value={editScreenLabel}
                          onChange={(e) => { setEditScreenLabel(e.target.value); }}
                          required
                          style={{ flex: 1, padding: '6px 10px', border: '1px solid #CBD5E1', borderRadius: '6px', fontSize: '13px' }}
                        />
                        <button type="submit" style={{ padding: '6px 12px', backgroundColor: '#2563EB', color: '#FFF', border: 'none', borderRadius: '6px', fontSize: '12px', fontWeight: 600 }}>
                          Save
                        </button>
                        <button type="button" onClick={() => { setEditingScreen(null); }} style={{ padding: '6px 10px', backgroundColor: '#F1F5F9', border: '1px solid #CBD5E1', borderRadius: '6px', fontSize: '12px' }}>
                          Cancel
                        </button>
                      </form>
                    ) : (
                      <>
                        <div>
                          <span style={{ fontSize: '14px', fontWeight: 600, color: '#0F172A' }}>
                            {scr.screenLabel}
                          </span>
                          <span style={{ marginLeft: '8px', fontSize: '12px', color: '#64748B' }}>
                            ({scr.screenCode})
                          </span>
                        </div>
                        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingScreen(scr);
                              setEditScreenCode(scr.screenCode);
                              setEditScreenLabel(scr.screenLabel);
                            }}
                            style={{ padding: '4px 10px', border: '1px solid #CBD5E1', borderRadius: '6px', backgroundColor: '#FFF', fontSize: '12px', cursor: 'pointer' }}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            data-testid={`toggle-screen-active-${scr.id}`}
                            onClick={() => { void handleToggleScreenActive(scr); }}
                            style={{
                              padding: '4px 10px',
                              border: '1px solid #CBD5E1',
                              borderRadius: '6px',
                              backgroundColor: scr.isActive ? '#DCFCE7' : '#FEE2E2',
                              color: scr.isActive ? '#166534' : '#991B1B',
                              fontSize: '12px',
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            {scr.isActive ? 'Active' : 'Inactive'}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
