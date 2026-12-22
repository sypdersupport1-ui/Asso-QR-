/**
 * apps/web/src/components/staff/kds/DevicePairingView.tsx
 *
 * KDS Display Device Pairing & Enrollment View.
 * Authority: SP-20.4, PO-DIR-2F-IMPLEMENTATION-01
 *
 * Capabilities:
 * - Lists paired KDS hardware tablets/displays.
 * - Registers new display device, outputting raw high-entropy bearer token (kds_dev_...) once.
 * - Displays active station binding and status.
 * - Revokes paired devices immediately when hardware is decommissioned.
 */

import type { ApiClient } from '@asso/api-client';
import { useState, useEffect, useCallback, type FC, type FormEvent } from 'react';

import type { KdsStationItem } from './StationSelectionView';

export interface PairedDeviceItem {
  id: string;
  deviceName: string;
  stationId?: string | null;
  stationCode?: string | null;
  isActive: boolean;
  createdAt: string;
}

export interface DevicePairingViewProps {
  apiClient: ApiClient;
  outletId: string;
  staffSessionToken: string;
  onNavigateBack?: (() => void) | undefined;
}

export const DevicePairingView: FC<DevicePairingViewProps> = ({
  apiClient,
  outletId,
  staffSessionToken,
  onNavigateBack,
}) => {
  const [devices, setDevices] = useState<PairedDeviceItem[]>([]);
  const [stations, setStations] = useState<KdsStationItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Enrollment Form
  const [deviceName, setDeviceName] = useState<string>('');
  const [selectedStationId, setSelectedStationId] = useState<string>('');
  const [enrolling, setEnrolling] = useState<boolean>(false);

  // Newly enrolled token modal / callout
  const [newlyIssuedToken, setNewlyIssuedToken] = useState<{
    deviceName: string;
    rawToken: string;
  } | null>(null);
  const [copied, setCopied] = useState<boolean>(false);

  const fetchDevicesAndStations = useCallback(async () => {
    try {
      setLoading(true);
      setErrorMsg(null);
      const [devRes, stRes] = (await Promise.all([
        apiClient.kdsListDevices(outletId, { staffToken: staffSessionToken }),
        apiClient.kdsListStations(outletId, { includeInactive: false }, { staffToken: staffSessionToken }),
      ])) as [{ devices?: PairedDeviceItem[] }, { stations?: KdsStationItem[] }];
      setDevices(devRes.devices ?? []);
      const stationList = stRes.stations ?? [];
      setStations(stationList);
      if (stationList.length > 0 && !selectedStationId) {
        const first = stationList[0];
        if (first) {
          setSelectedStationId(first.id);
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load devices or stations.';
      setErrorMsg(msg);
    } finally {
      setLoading(false);
    }
  }, [apiClient, outletId, staffSessionToken, selectedStationId]);

  useEffect(() => {
    void fetchDevicesAndStations();
  }, [fetchDevicesAndStations]);

  const handleEnrollDevice = async (e: FormEvent) => {
    e.preventDefault();
    if (!deviceName.trim()) {
      setErrorMsg('Device name is required.');
      return;
    }
    setEnrolling(true);
    setErrorMsg(null);

    try {
      const res = (await apiClient.kdsRegisterDevice(
        outletId,
        {
          deviceName: deviceName.trim(),
          stationId: selectedStationId || undefined,
        },
        { staffToken: staffSessionToken }
      )) as { device: { deviceName: string }; rawDeviceToken: string };
      setNewlyIssuedToken({
        deviceName: res.device.deviceName,
        rawToken: res.rawDeviceToken,
      });
      setDeviceName('');
      void fetchDevicesAndStations();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Device registration failed.';
      setErrorMsg(msg);
    } finally {
      setEnrolling(false);
    }
  };

  const handleRevokeDevice = async (deviceId: string) => {
    if (!window.confirm('Are you sure you want to revoke this display device? The tablet will immediately lose access.')) {
      return;
    }
    try {
      await apiClient.kdsRevokeDevice(outletId, deviceId, { staffToken: staffSessionToken });
      void fetchDevicesAndStations();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to revoke device.';
      setErrorMsg(msg);
    }
  };

  const handleCopyToken = () => {
    if (newlyIssuedToken?.rawToken) {
      void navigator.clipboard.writeText(newlyIssuedToken.rawToken);
      setCopied(true);
      setTimeout(() => { setCopied(false); }, 2000);
    }
  };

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
      <div style={{ maxWidth: '960px', margin: '0 auto' }}>
        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px' }}>
          <div>
            <h1 style={{ margin: 0, fontSize: '24px', fontWeight: 700 }}>KDS Display Tablets</h1>
            <p style={{ margin: '4px 0 0 0', color: '#94a3b8', fontSize: '13px' }}>
              Pair kitchen tablets and hardware displays using secure SHA-256 hashed device tokens.
            </p>
          </div>
          {onNavigateBack && (
            <button
              type="button"
              data-testid="back-to-stations-btn"
              onClick={onNavigateBack}
              style={{
                background: '#1e293b',
                color: '#f8fafc',
                border: '1px solid #334155',
                padding: '8px 16px',
                borderRadius: '8px',
                fontSize: '13px',
                cursor: 'pointer',
              }}
            >
              ← Back to Stations
            </button>
          )}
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

        {/* Newly Issued Token Security Banner */}
        {newlyIssuedToken && (
          <div
            role="region"
            aria-label="New Device Token"
            data-testid="token-issued-banner"
            style={{
              background: '#064e3b',
              border: '1px solid #059669',
              borderRadius: '12px',
              padding: '20px',
              marginBottom: '24px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 700, color: '#34d399' }}>
                  Device Enrolled: {newlyIssuedToken.deviceName}
                </h3>
                <p style={{ margin: '4px 0 12px 0', fontSize: '12px', color: '#a7f3d0' }}>
                  Copy this device token now. For security, only the SHA-256 hash is stored on the server and it will never be displayed again.
                </p>
              </div>
              <button
                type="button"
                onClick={() => { setNewlyIssuedToken(null); }}
                style={{ background: 'transparent', border: 'none', color: '#a7f3d0', fontSize: '18px', cursor: 'pointer' }}
              >
                ✕
              </button>
            </div>

            <div
              style={{
                display: 'flex',
                gap: '8px',
                background: '#022c22',
                padding: '10px 14px',
                borderRadius: '8px',
                border: '1px solid #065f46',
                alignItems: 'center',
              }}
            >
              <code
                data-testid="issued-raw-token"
                style={{
                  flex: 1,
                  fontFamily: 'monospace',
                  fontSize: '13px',
                  color: '#6ee7b7',
                  wordBreak: 'break-all',
                }}
              >
                {newlyIssuedToken.rawToken}
              </code>
              <button
                type="button"
                data-testid="copy-token-btn"
                onClick={() => { handleCopyToken(); }}
                style={{
                  background: '#059669',
                  color: '#ffffff',
                  border: 'none',
                  padding: '8px 14px',
                  borderRadius: '6px',
                  fontSize: '12px',
                  fontWeight: 600,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                {copied ? '✔ Copied' : 'Copy Token'}
              </button>
            </div>
          </div>
        )}

        {/* Enrollment Form */}
        <div
          style={{
            background: '#0f172a',
            borderRadius: '12px',
            padding: '20px',
            border: '1px solid #1e293b',
            marginBottom: '24px',
          }}
        >
          <h3 style={{ margin: '0 0 16px 0', fontSize: '16px', fontWeight: 600 }}>Enroll New Kitchen Tablet</h3>
          <form onSubmit={(e) => { void handleEnrollDevice(e); }} style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'flex-end' }}>
            <div style={{ flex: '2 1 200px' }}>
              <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '4px' }}>
                Device Display Name
              </label>
              <input
                type="text"
                value={deviceName}
                onChange={(e) => { setDeviceName(e.target.value); }}
                placeholder="e.g., Grill Station iPad Mini #1"
                required
                data-testid="enroll-device-name-input"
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

            <div style={{ flex: '1 1 180px' }}>
              <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '4px' }}>
                Assigned Station
              </label>
              <select
                value={selectedStationId}
                onChange={(e) => { setSelectedStationId(e.target.value); }}
                data-testid="enroll-station-select"
                style={{
                  width: '100%',
                  padding: '10px',
                  borderRadius: '6px',
                  background: '#1e293b',
                  color: '#f8fafc',
                  border: '1px solid #334155',
                }}
              >
                <option value="">Unassigned (Floating Display)</option>
                {stations.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.stationCode} — {st.stationName}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="submit"
              disabled={enrolling}
              data-testid="submit-enroll-device-btn"
              style={{
                padding: '10px 20px',
                borderRadius: '6px',
                background: '#0284c7',
                color: '#ffffff',
                border: 'none',
                fontWeight: 600,
                fontSize: '14px',
                cursor: 'pointer',
                height: '42px',
              }}
            >
              {enrolling ? 'Enrolling...' : 'Enroll Tablet'}
            </button>
          </form>
        </div>

        {/* Paired Devices List */}
        <div style={{ background: '#0f172a', borderRadius: '12px', border: '1px solid #1e293b', overflow: 'hidden' }}>
          <div style={{ padding: '16px 20px', borderBottom: '1px solid #1e293b' }}>
            <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 600 }}>Active Paired Devices ({String(devices.length)})</h3>
          </div>

          {loading ? (
            <div style={{ padding: '40px', textAlign: 'center', color: '#64748b' }}>Loading paired devices...</div>
          ) : devices.length === 0 ? (
            <div data-testid="no-devices-view" style={{ padding: '40px', textAlign: 'center', color: '#94a3b8' }}>
              Zero devices paired for this outlet.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              {devices.map((dev) => (
                <div
                  key={dev.id}
                  data-testid={`device-row-${dev.id}`}
                  style={{
                    padding: '16px 20px',
                    borderBottom: '1px solid #1e293b',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '12px',
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span style={{ fontSize: '15px', fontWeight: 600, color: '#f8fafc' }}>
                        {dev.deviceName}
                      </span>
                      <span
                        style={{
                          background: dev.isActive ? '#065f46' : '#7f1d1d',
                          color: dev.isActive ? '#a7f3d0' : '#fecaca',
                          fontSize: '11px',
                          padding: '2px 6px',
                          borderRadius: '4px',
                        }}
                      >
                        {dev.isActive ? 'Active' : 'Revoked'}
                      </span>
                    </div>
                    <div style={{ fontSize: '12px', color: '#64748b', marginTop: '4px' }}>
                      Station: <strong>{dev.stationCode ?? 'Floating'}</strong> | Enrolled:{' '}
                      {new Date(dev.createdAt).toLocaleDateString()}
                    </div>
                  </div>

                  {dev.isActive && (
                    <button
                      type="button"
                      data-testid={`revoke-device-btn-${dev.id}`}
                      onClick={() => { void handleRevokeDevice(dev.id); }}
                      style={{
                        background: '#7f1d1d',
                        color: '#fecaca',
                        border: '1px solid #991b1b',
                        padding: '6px 12px',
                        borderRadius: '6px',
                        fontSize: '12px',
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      Revoke Device
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
