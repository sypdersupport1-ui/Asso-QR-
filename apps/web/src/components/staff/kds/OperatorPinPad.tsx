/**
 * apps/web/src/components/staff/kds/OperatorPinPad.tsx
 *
 * Fast individual operator PIN entry modal / component for KDS line stations.
 * Authority: SP-20.4, PO-DIR-2F-IMPLEMENTATION-01
 *
 * Capabilities:
 * - 4-6 digit numeric keypad with masked digit display.
 * - Authenticates line cook / expediter identity at paired station display.
 * - Handles 5-attempt / 15-minute lockout indicator with remaining attempt feedback.
 * - Emits onOperatorAuthenticated callback upon successful PIN verification.
 */

import { useState, useEffect, type FC, type FormEvent } from 'react';
import type { ApiClient } from '@asso/api-client';

export interface OperatorPinPadProps {
  apiClient: ApiClient;
  outletId: string;
  deviceToken?: string | undefined;
  staffSessionToken?: string | undefined;
  availableStaff?: { id: string; name: string; role: string }[] | undefined;
  onAuthenticated: (operator: { staffUserId: string; staffName: string; staffRole: string }) => void;
  onCancel?: (() => void) | undefined;
}

export const OperatorPinPad: FC<OperatorPinPadProps> = ({
  apiClient,
  outletId,
  deviceToken,
  staffSessionToken,
  availableStaff = [],
  onAuthenticated,
  onCancel,
}) => {
  const [selectedStaffId, setSelectedStaffId] = useState<string>(() => availableStaff[0]?.id ?? '');
  const [pinDigits, setPinDigits] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [attemptsRemaining, setAttemptsRemaining] = useState<number | null>(null);
  const [lockedUntil, setLockedUntil] = useState<string | null>(null);

  // Synchronize controlled selection with availableStaff and active outlet lifecycle
  useEffect(() => {
    setSelectedStaffId((prevSelected) => {
      if (availableStaff.length > 0) {
        const isCurrentValid = availableStaff.some((s) => s.id === prevSelected);
        return isCurrentValid ? prevSelected : (availableStaff[0]?.id ?? '');
      }
      return '';
    });
  }, [availableStaff, outletId]);

  const handleDigit = (digit: string) => {
    if (pinDigits.length < 6) {
      setPinDigits((prev) => prev + digit);
      setErrorMsg(null);
    }
  };

  const handleBackspace = () => {
    setPinDigits((prev) => prev.slice(0, -1));
    setErrorMsg(null);
  };

  const handleClear = () => {
    setPinDigits('');
    setErrorMsg(null);
  };

  const handleSubmit = async (e?: FormEvent) => {
    if (e) e.preventDefault();
    setErrorMsg(null);

    if (selectedStaffId.trim() === '') {
      setErrorMsg(
        availableStaff.length > 0
          ? 'Please select a staff operator.'
          : 'Please enter a valid Staff UUID.'
      );
      return;
    }

    const trimmedId = selectedStaffId.trim();

    // 8-4-4-4-12 UUID format validation:
    // Supports RFC 4122 hex UUIDs as well as mock fixture alphanumeric UUIDs (e.g. k1111111-1111-1111-1111-111111111111)
    // Strictly rejects display names like "Chef Suresh", non-UUID strings, or labels.
    const UUID_REGEX = /^[0-9a-z]{8}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{12}$/i;
    if (!UUID_REGEX.test(trimmedId)) {
      setErrorMsg('Operator identity must be a valid Staff UUID.');
      return;
    }

    // Confirm the selected UUID matches an authorized operator for this station when availableStaff is populated
    if (availableStaff.length > 0) {
      const isAuthorized = availableStaff.some((s) => s.id === trimmedId);
      if (!isAuthorized) {
        setErrorMsg('Selected operator is not authorized for this station.');
        return;
      }
    }

    if (pinDigits.length < 4) {
      setErrorMsg('PIN must be at least 4 digits.');
      return;
    }

    setLoading(true);

    try {
      const res = (await apiClient.kdsVerifyOperator(
        { staffUserId: trimmedId, pin: pinDigits },
        { deviceToken, staffToken: staffSessionToken }
      )) as { staffUserId: string; staffName: string; staffRole: string };
      setAttemptsRemaining(null);
      setLockedUntil(null);
      onAuthenticated({
        staffUserId: res.staffUserId,
        staffName: res.staffName,
        staffRole: res.staffRole,
      });
    } catch (err: unknown) {
      let code = '';
      let details: Record<string, unknown> | undefined;
      let message = 'Operator verification failed.';

      if (typeof err === 'object' && err !== null) {
        const errorObj = err as {
          code?: string;
          message?: string;
          details?: Record<string, unknown>;
          error?: { code?: string; details?: Record<string, unknown> };
        };
        code = errorObj.error?.code ?? errorObj.code ?? '';
        details = errorObj.error?.details ?? errorObj.details;
        message = errorObj.message ?? message;
      }

      if (code === 'operator_locked_out' || code === 'operator_account_locked') {
        setErrorMsg('Operator account is locked due to 5 failed PIN attempts (15-min cooldown).');
        const lockedUntilStr = typeof details?.lockedUntil === 'string' ? details.lockedUntil : new Date(Date.now() + 15 * 60000).toISOString();
        setLockedUntil(lockedUntilStr);
      } else if (code === 'invalid_operator_pin') {
        const remaining = typeof details?.attemptsRemaining === 'number' ? details.attemptsRemaining : null;
        setAttemptsRemaining(remaining);
        setErrorMsg(`Invalid operator PIN. ${remaining !== null ? `${String(remaining)} attempt(s) remaining.` : ''}`);
      } else {
        setErrorMsg(message);
      }
      setPinDigits('');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-label="Operator PIN Authentication"
      style={{
        background: '#1e293b',
        color: '#f8fafc',
        borderRadius: '12px',
        padding: '24px',
        maxWidth: '380px',
        margin: '0 auto',
        boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.5), 0 8px 10px -6px rgba(0, 0, 0, 0.5)',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
        <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 600 }}>Station Operator Switch</h3>
        {onCancel && (
          <button
            onClick={onCancel}
            type="button"
            aria-label="Close"
            style={{
              background: 'transparent',
              border: 'none',
              color: '#94a3b8',
              fontSize: '20px',
              cursor: 'pointer',
            }}
          >
            ✕
          </button>
        )}
      </div>

      {availableStaff.length > 0 ? (
        <div style={{ marginBottom: '16px' }}>
          <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '4px' }}>
            Select Operator
          </label>
          <select
            value={selectedStaffId}
            onChange={(e) => {
              setSelectedStaffId(e.target.value);
              setPinDigits('');
              setErrorMsg(null);
            }}
            data-testid="operator-select"
            style={{
              width: '100%',
              padding: '10px',
              borderRadius: '6px',
              background: '#0f172a',
              color: '#f8fafc',
              border: '1px solid #334155',
              fontSize: '14px',
            }}
          >
            {availableStaff.map((staff) => (
              <option key={staff.id} value={staff.id}>
                {staff.name} ({staff.role})
              </option>
            ))}
          </select>
        </div>
      ) : (
        <div style={{ marginBottom: '16px' }}>
          <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '4px' }}>
            Staff UUID
          </label>
          <input
            type="text"
            value={selectedStaffId}
            onChange={(e) => {
              setSelectedStaffId(e.target.value);
              setErrorMsg(null);
            }}
            placeholder="Staff UUID (e.g. k1111111-1111-1111-1111-111111111111)"
            data-testid="operator-id-input"
            style={{
              width: '100%',
              padding: '10px',
              borderRadius: '6px',
              background: '#0f172a',
              color: '#f8fafc',
              border: '1px solid #334155',
              fontSize: '14px',
            }}
          />
          <div data-testid="empty-staff-warning" style={{ fontSize: '12px', color: '#f59e0b', marginTop: '4px' }}>
            No predefined operators found for this outlet. Please enter a valid Staff UUID manually.
          </div>
        </div>
      )}

      {/* Masked PIN Display */}
      <div
        data-testid="pin-display"
        style={{
          display: 'flex',
          justifyContent: 'center',
          gap: '12px',
          padding: '16px',
          background: '#0f172a',
          borderRadius: '8px',
          marginBottom: '16px',
          border: '1px solid #334155',
        }}
      >
        {[0, 1, 2, 3, 4, 5].map((idx) => (
          <div
            key={idx}
            style={{
              width: '16px',
              height: '16px',
              borderRadius: '50%',
              background: idx < pinDigits.length ? '#38bdf8' : '#334155',
              transition: 'all 0.15s ease',
            }}
          />
        ))}
      </div>

      {errorMsg && (
        <div
          role="alert"
          style={{
            background: '#7f1d1d',
            color: '#fecaca',
            padding: '10px',
            borderRadius: '6px',
            fontSize: '13px',
            marginBottom: '16px',
            textAlign: 'center',
          }}
        >
          {errorMsg}
          {attemptsRemaining !== null && (
            <div style={{ fontSize: '11px', marginTop: '2px', opacity: 0.9 }}>
              Remaining: {attemptsRemaining} attempt(s)
            </div>
          )}
          {lockedUntil && (
            <div style={{ fontSize: '11px', marginTop: '4px', opacity: 0.9 }}>
              Locked until: {new Date(lockedUntil).toLocaleTimeString()}
            </div>
          )}
        </div>
      )}

      {/* Numeric Keypad Grid */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, 1fr)',
          gap: '10px',
          marginBottom: '16px',
        }}
      >
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', '⌫'].map((btn) => (
          <button
            key={btn}
            type="button"
            data-testid={`pin-btn-${btn === '⌫' ? 'backspace' : btn === 'C' ? 'clear' : btn}`}
            onClick={() => {
              if (btn === 'C') {
                handleClear();
              } else if (btn === '⌫') {
                handleBackspace();
              } else {
                handleDigit(btn);
              }
            }}
            disabled={loading}
            style={{
              padding: '14px',
              fontSize: '18px',
              fontWeight: 600,
              borderRadius: '8px',
              background: btn === 'C' || btn === '⌫' ? '#334155' : '#1e293b',
              color: '#f8fafc',
              border: '1px solid #475569',
              cursor: 'pointer',
              transition: 'background 0.1s',
            }}
          >
            {btn}
          </button>
        ))}
      </div>

      <button
        type="button"
        data-testid="pin-submit-btn"
        onClick={() => {
          void handleSubmit();
        }}
        disabled={loading || pinDigits.length < 4}
        style={{
          width: '100%',
          padding: '12px',
          fontSize: '15px',
          fontWeight: 600,
          borderRadius: '8px',
          background: pinDigits.length >= 4 ? '#0284c7' : '#334155',
          color: '#f8fafc',
          border: 'none',
          cursor: pinDigits.length >= 4 ? 'pointer' : 'not-allowed',
        }}
      >
        {loading ? 'Verifying PIN...' : 'Verify & Switch Operator'}
      </button>
    </div>
  );
};
