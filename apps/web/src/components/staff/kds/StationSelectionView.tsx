/**
 * apps/web/src/components/staff/kds/StationSelectionView.tsx
 *
 * Kitchen Stations Switchboard & Configuration View.
 * Authority: SP-20.1, PO-DIR-2F-IMPLEMENTATION-01
 *
 * Capabilities:
 * - Lists outlet preparation and expediter stations.
 * - Displays active station ticket counts & primary station badge.
 * - Allows line cooks & expediters to launch the station KDS display.
 * - Permits Manager / Supervisor to configure the primary outlet station or add new stations.
 */

import { useState, useEffect, useCallback, type FC, type FormEvent } from 'react';
import type { ApiClient } from '@asso/api-client';

export interface KdsStationItem {
  id: string;
  stationCode: string;
  stationName: string;
  stationType: 'PREPARATION' | 'EXPEDITER';
  displayOrder: number;
  isActive: boolean;
}

export interface StationSelectionViewProps {
  apiClient: ApiClient;
  outletId: string;
  staffSessionToken: string;
  userRole?: string | undefined;
  onSelectStation: (station: { id: string; stationCode: string; stationName: string; stationType: 'PREPARATION' | 'EXPEDITER' }) => void;
  onNavigateDevices?: (() => void) | undefined;
}

export const StationSelectionView: FC<StationSelectionViewProps> = ({
  apiClient,
  outletId,
  staffSessionToken,
  userRole = 'Kitchen',
  onSelectStation,
  onNavigateDevices,
}) => {
  const [stations, setStations] = useState<KdsStationItem[]>([]);
  const [primaryStationId, setPrimaryStationId] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // New Station modal form
  const [showAddModal, setShowAddModal] = useState<boolean>(false);
  const [newCode, setNewCode] = useState<string>('');
  const [newName, setNewName] = useState<string>('');
  const [newType, setNewType] = useState<'PREPARATION' | 'EXPEDITER'>('PREPARATION');
  const [newOrder, setNewOrder] = useState<number>(1);
  const [creating, setCreating] = useState<boolean>(false);

  const fetchStations = useCallback(async () => {
    try {
      setLoading(true);
      setErrorMsg(null);
      const res = (await apiClient.kdsListStations(
        outletId,
        { includeInactive: true },
        { staffToken: staffSessionToken }
      )) as { stations?: KdsStationItem[] };
      setStations(res.stations ?? []);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load kitchen stations.';
      setErrorMsg(msg);
    } finally {
      setLoading(false);
    }
  }, [apiClient, outletId, staffSessionToken]);

  useEffect(() => {
    void fetchStations();
  }, [fetchStations]);

  const handleSetPrimary = async (stationId: string) => {
    try {
      await apiClient.kdsSetPrimaryStation(
        outletId,
        { stationId },
        { staffToken: staffSessionToken }
      );
      setPrimaryStationId(stationId);
      setStatusMsg('Primary station updated successfully.');
      void fetchStations();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to set primary station.';
      setErrorMsg(msg);
    }
  };

  const handleCreateStation = async (e: FormEvent) => {
    e.preventDefault();
    if (!newCode || !newName) {
      setErrorMsg('Station code and name are required.');
      return;
    }
    setCreating(true);
    setErrorMsg(null);
    try {
      await apiClient.kdsCreateStation(
        outletId,
        {
          stationCode: newCode.trim().toUpperCase(),
          stationName: newName.trim(),
          stationType: newType,
          displayOrder: newOrder,
        },
        { staffToken: staffSessionToken }
      );
      setShowAddModal(false);
      setNewCode('');
      setNewName('');
      setStatusMsg('Station created successfully.');
      void fetchStations();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to create kitchen station.';
      setErrorMsg(msg);
    } finally {
      setCreating(false);
    }
  };

  const canManageStations = userRole === 'RestaurantManager' || userRole === 'BusinessOwner' || userRole === 'ShiftSupervisor';

  return (
    <div
      style={{
        background: '#090d16',
        color: '#f8fafc',
        minHeight: '100vh',
        padding: '24px',
        fontFamily: 'system-ui, -apple-system, sans-serif',
      }}
    >
      <div style={{ maxWidth: '1100px', margin: '0 auto' }}>
        {/* Header */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: '24px',
            flexWrap: 'wrap',
            gap: '12px',
          }}
        >
          <div>
            <h1 style={{ margin: 0, fontSize: '24px', fontWeight: 700 }}>Kitchen Display Stations</h1>
            <p style={{ margin: '4px 0 0 0', color: '#94a3b8', fontSize: '13px' }}>
              Select a station to open the real-time preparation or expediter order board.
            </p>
          </div>

          <div style={{ display: 'flex', gap: '10px' }}>
            {onNavigateDevices && (
              <button
                type="button"
                data-testid="manage-devices-btn"
                onClick={onNavigateDevices}
                style={{
                  background: '#1e293b',
                  color: '#f8fafc',
                  border: '1px solid #334155',
                  padding: '10px 16px',
                  borderRadius: '8px',
                  fontSize: '13px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                📱 Display Devices
              </button>
            )}

            {canManageStations && (
              <button
                type="button"
                data-testid="add-station-btn"
                onClick={() => { setShowAddModal(true); }}
                style={{
                  background: '#0284c7',
                  color: '#ffffff',
                  border: 'none',
                  padding: '10px 16px',
                  borderRadius: '8px',
                  fontSize: '13px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                + New Station
              </button>
            )}
          </div>
        </div>

        {errorMsg && (
          <div
            role="alert"
            style={{
              background: '#7f1d1d',
              color: '#fecaca',
              padding: '12px 16px',
              borderRadius: '8px',
              marginBottom: '20px',
              fontSize: '13px',
            }}
          >
            {errorMsg}
          </div>
        )}

        {statusMsg && (
          <div
            role="status"
            style={{
              background: '#064e3b',
              color: '#a7f3d0',
              padding: '12px 16px',
              borderRadius: '8px',
              marginBottom: '20px',
              fontSize: '13px',
            }}
          >
            {statusMsg}
          </div>
        )}

        {loading ? (
          <div style={{ textAlign: 'center', padding: '60px', color: '#64748b' }}>
            Loading kitchen stations...
          </div>
        ) : stations.length === 0 ? (
          <div
            data-testid="no-stations-view"
            style={{
              textAlign: 'center',
              padding: '60px 20px',
              background: '#0f172a',
              borderRadius: '12px',
              border: '1px dashed #334155',
            }}
          >
            <div style={{ fontSize: '32px', marginBottom: '8px' }}>🍳</div>
            <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 600 }}>No Kitchen Stations Configured</h3>
            <p style={{ color: '#94a3b8', fontSize: '13px', marginTop: '4px' }}>
              Create an outlet preparation station (e.g., GRILL, BAR) to begin routing order items.
            </p>
          </div>
        ) : (
          <div
            data-testid="stations-grid"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))',
              gap: '16px',
            }}
          >
            {stations.map((st) => {
              const isPrimary = st.id === primaryStationId;
              const isExpo = st.stationType === 'EXPEDITER';

              return (
                <div
                  key={st.id}
                  data-testid={`station-card-${st.id}`}
                  style={{
                    background: '#0f172a',
                    borderRadius: '12px',
                    border: '1px solid #1e293b',
                    padding: '20px',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '12px' }}>
                      <span
                        style={{
                          background: isExpo ? '#7c3aed' : '#0284c7',
                          color: '#ffffff',
                          fontWeight: 800,
                          fontSize: '12px',
                          padding: '3px 8px',
                          borderRadius: '4px',
                          letterSpacing: '0.05em',
                        }}
                      >
                        {st.stationCode}
                      </span>

                      <div style={{ display: 'flex', gap: '6px' }}>
                        {isPrimary && (
                          <span
                            data-testid="primary-badge"
                            style={{
                              background: '#059669',
                              color: '#ffffff',
                              fontSize: '11px',
                              fontWeight: 700,
                              padding: '2px 6px',
                              borderRadius: '4px',
                            }}
                          >
                            PRIMARY
                          </span>
                        )}
                        <span
                          style={{
                            background: st.isActive ? '#065f46' : '#7f1d1d',
                            color: st.isActive ? '#a7f3d0' : '#fecaca',
                            fontSize: '11px',
                            padding: '2px 6px',
                            borderRadius: '4px',
                          }}
                        >
                          {st.isActive ? 'Active' : 'Inactive'}
                        </span>
                      </div>
                    </div>

                    <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 600, color: '#f8fafc' }}>
                      {st.stationName}
                    </h3>
                    <div style={{ fontSize: '12px', color: '#64748b', marginTop: '4px' }}>
                      Type: <strong>{st.stationType}</strong> | Order: {String(st.displayOrder)}
                    </div>
                  </div>

                  <div style={{ marginTop: '20px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <button
                      type="button"
                      data-testid={`open-station-btn-${st.id}`}
                      onClick={() => {
                        onSelectStation({
                          id: st.id,
                          stationCode: st.stationCode,
                          stationName: st.stationName,
                          stationType: st.stationType,
                        });
                      }}
                      style={{
                        width: '100%',
                        padding: '12px',
                        background: '#0284c7',
                        color: '#ffffff',
                        border: 'none',
                        borderRadius: '8px',
                        fontWeight: 700,
                        fontSize: '14px',
                        cursor: 'pointer',
                      }}
                    >
                      Open Station Screen →
                    </button>

                    {canManageStations && !isPrimary && st.isActive && (
                      <button
                        type="button"
                        data-testid={`set-primary-btn-${st.id}`}
                        onClick={() => { void handleSetPrimary(st.id); }}
                        style={{
                          background: 'transparent',
                          color: '#94a3b8',
                          border: '1px solid #334155',
                          padding: '6px',
                          borderRadius: '6px',
                          fontSize: '11px',
                          cursor: 'pointer',
                        }}
                      >
                        Set as Outlet Primary
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Add Station Modal */}
      {showAddModal && (
        <div
          role="dialog"
          aria-modal="true"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.8)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 50,
            padding: '16px',
          }}
        >
          <div
            style={{
              background: '#0f172a',
              borderRadius: '12px',
              padding: '24px',
              maxWidth: '440px',
              width: '100%',
              border: '1px solid #334155',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 600 }}>Create Kitchen Station</h3>
              <button
                type="button"
                onClick={() => { setShowAddModal(false); }}
                style={{ background: 'transparent', border: 'none', color: '#94a3b8', fontSize: '20px', cursor: 'pointer' }}
              >
                ✕
              </button>
            </div>

            <form onSubmit={(e) => { void handleCreateStation(e); }}>
              <div style={{ marginBottom: '12px' }}>
                <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '4px' }}>
                  Station Code (e.g. GRILL, BAR, EXPO)
                </label>
                <input
                  type="text"
                  value={newCode}
                  onChange={(e) => { setNewCode(e.target.value); }}
                  placeholder="GRILL"
                  required
                  data-testid="station-code-input"
                  style={{
                    width: '100%',
                    padding: '10px',
                    borderRadius: '6px',
                    background: '#1e293b',
                    color: '#f8fafc',
                    border: '1px solid #334155',
                  }}
                />
              </div>

              <div style={{ marginBottom: '12px' }}>
                <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '4px' }}>
                  Station Display Name
                </label>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => { setNewName(e.target.value); }}
                  placeholder="Hot Line Grill"
                  required
                  data-testid="station-name-input"
                  style={{
                    width: '100%',
                    padding: '10px',
                    borderRadius: '6px',
                    background: '#1e293b',
                    color: '#f8fafc',
                    border: '1px solid #334155',
                  }}
                />
              </div>

              <div style={{ marginBottom: '12px' }}>
                <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '4px' }}>
                  Station Type
                </label>
                <select
                  value={newType}
                  onChange={(e) => { setNewType(e.target.value === 'EXPEDITER' ? 'EXPEDITER' : 'PREPARATION'); }}
                  data-testid="station-type-select"
                  style={{
                    width: '100%',
                    padding: '10px',
                    borderRadius: '6px',
                    background: '#1e293b',
                    color: '#f8fafc',
                    border: '1px solid #334155',
                  }}
                >
                  <option value="PREPARATION">PREPARATION — Preparation station (cooks items)</option>
                  <option value="EXPEDITER">EXPEDITER — Expediter station (assembles/hands over)</option>
                </select>
              </div>

              <div style={{ marginBottom: '20px' }}>
                <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '4px' }}>
                  Display Sequence Order
                </label>
                <input
                  type="number"
                  min="1"
                  value={newOrder}
                  onChange={(e) => { setNewOrder(parseInt(e.target.value, 10) || 1); }}
                  data-testid="station-order-input"
                  style={{
                    width: '100%',
                    padding: '10px',
                    borderRadius: '6px',
                    background: '#1e293b',
                    color: '#f8fafc',
                    border: '1px solid #334155',
                  }}
                />
              </div>

              <button
                type="submit"
                disabled={creating}
                data-testid="submit-station-btn"
                style={{
                  width: '100%',
                  padding: '12px',
                  borderRadius: '8px',
                  background: '#0284c7',
                  color: '#ffffff',
                  border: 'none',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {creating ? 'Creating Station...' : 'Create Kitchen Station'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
