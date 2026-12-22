'use client';

/**
 * apps/web/src/components/admin/QrRotateDialog.tsx
 *
 * Manager Revoke & Rotate Confirmation Dialog (KG-03 Option C).
 * Atomically revokes existing active token, increments generation, and generates a new 128-bit token.
 * Requires: Manager role, reason (min 5 chars), and explicit acknowledgement checkbox.
 */

import type { ApiClient, ServiceContextItem, RotateQrTokenResponse } from '@asso/api-client';
import React, { useState } from 'react';

export interface QrRotateDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (result: RotateQrTokenResponse) => void;
  context: ServiceContextItem | null;
  apiClient: ApiClient;
  staffSessionToken: string;
  userRole?: string;
}

export const QrRotateDialog: React.FC<QrRotateDialogProps> = ({
  isOpen,
  onClose,
  onSuccess,
  context,
  apiClient,
  staffSessionToken,
  userRole,
}) => {
  const [confirmed, setConfirmed] = useState(false);
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  if (!isOpen || !context) return null;

  const isCashier = userRole === 'Cashier';

  const handleRotate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isCashier) {
      setErrorMessage('Manager authority required to revoke and rotate QR codes. Cashiers cannot perform this action.');
      return;
    }
    const trimmedReason = reason.trim();
    if (!trimmedReason || trimmedReason.length < 5) {
      setErrorMessage('Please provide a specific reason for rotation (minimum 5 characters).');
      return;
    }
    if (!confirmed) {
      setErrorMessage('Please confirm that you acknowledge the invalidation of existing physical stickers.');
      return;
    }

    setLoading(true);
    setErrorMessage(null);

    try {
      const res = await apiClient.rotateServiceContextQr(
        context.id,
        {
          confirm: true,
          reason: trimmedReason,
        },
        staffSessionToken,
      );
      onSuccess(res);
      onClose();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to rotate QR token';
      setErrorMessage(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1000,
        padding: '16px',
      }}
    >
      <div
        style={{
          backgroundColor: '#ffffff',
          borderRadius: '12px',
          width: '100%',
          maxWidth: '480px',
          boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            padding: '18px 24px',
            borderBottom: '1px solid #fee2e2',
            backgroundColor: '#fff5f5',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontSize: '20px' }}>⚠️</span>
            <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 600, color: '#991b1b' }}>
              Revoke & Rotate QR Token
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            style={{
              background: 'none',
              border: 'none',
              fontSize: '20px',
              cursor: loading ? 'not-allowed' : 'pointer',
              color: '#991b1b',
            }}
          >
            ×
          </button>
        </div>

        <form
          onSubmit={(e) => {
            void handleRotate(e);
          }}
          style={{ padding: '24px' }}
        >
          {isCashier && (
            <div
              style={{
                marginBottom: '16px',
                padding: '12px',
                backgroundColor: '#fef3c7',
                border: '1px solid #fcd34d',
                borderRadius: '6px',
                color: '#92400e',
                fontSize: '13px',
                lineHeight: '1.4',
              }}
            >
              <strong>Manager Authority Required:</strong> Your role is registered as <em>Cashier</em>. Revoking and rotating QR tokens requires manager authorization (Business Owner, Restaurant Manager, or Supervisor).
            </div>
          )}

          {errorMessage && (
            <div
              style={{
                marginBottom: '16px',
                padding: '12px',
                backgroundColor: '#fef2f2',
                border: '1px solid #f87171',
                borderRadius: '6px',
                color: '#b91c1c',
                fontSize: '14px',
              }}
            >
              {errorMessage}
            </div>
          )}

          <div
            style={{
              padding: '14px',
              backgroundColor: '#fef2f2',
              border: '1px solid #fecaca',
              borderRadius: '8px',
              marginBottom: '18px',
              fontSize: '13px',
              color: '#991b1b',
              lineHeight: '1.5',
            }}
          >
            <strong>Critical Security Action (KG-03 Option C):</strong>
            <p style={{ margin: '6px 0 0 0' }}>
              Rotating the QR code for <strong>{context.label}</strong> will immediately and permanently revoke the current QR token.
            </p>
            <ul style={{ margin: '6px 0 0 0', paddingLeft: '20px' }}>
              <li>All previously printed physical stickers for this table will stop working.</li>
              <li>Customers scanning the old sticker will be rejected with an invalid QR error.</li>
              <li>
                Table generation will increment from {String(context.context_generation)} to {String(context.context_generation + 1)}.
              </li>
              <li>You must print and affix the new replacement sticker immediately.</li>
            </ul>
          </div>

          <div style={{ marginBottom: '16px' }}>
            <label
              style={{
                display: 'block',
                fontSize: '13px',
                fontWeight: 600,
                color: '#374151',
                marginBottom: '6px',
              }}
            >
              Reason for Rotation (Required, min 5 characters) *
            </label>
            <input
              type="text"
              value={reason}
              disabled={loading || isCashier}
              onChange={(e) => {
                setReason(e.target.value);
              }}
              placeholder="e.g. Sticker compromised, printed replacement sticker"
              required
              minLength={5}
              style={{
                width: '100%',
                padding: '9px 12px',
                fontSize: '14px',
                border: '1px solid #d1d5db',
                borderRadius: '6px',
                boxSizing: 'border-box',
                backgroundColor: isCashier ? '#f9fafb' : '#ffffff',
              }}
            />
          </div>

          <div style={{ marginBottom: '20px' }}>
            <label
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: '10px',
                fontSize: '13px',
                fontWeight: 600,
                color: '#111827',
                cursor: isCashier ? 'not-allowed' : 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={confirmed}
                disabled={loading || isCashier}
                onChange={(e) => {
                  setConfirmed(e.target.checked);
                }}
                style={{ marginTop: '2px' }}
              />
              <span>
                I acknowledge that existing physical stickers for {context.label} will be permanently invalidated and cannot be recovered.
              </span>
            </label>
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'flex-end',
              gap: '12px',
              borderTop: '1px solid #e5e7eb',
              paddingTop: '18px',
            }}
          >
            <button
              type="button"
              onClick={onClose}
              disabled={loading}
              style={{
                padding: '8px 16px',
                fontSize: '14px',
                fontWeight: 500,
                color: '#374151',
                backgroundColor: '#f3f4f6',
                border: '1px solid #d1d5db',
                borderRadius: '6px',
                cursor: loading ? 'not-allowed' : 'pointer',
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading || !confirmed || isCashier || reason.trim().length < 5}
              style={{
                padding: '8px 18px',
                fontSize: '14px',
                fontWeight: 600,
                color: '#ffffff',
                backgroundColor: '#dc2626',
                border: 'none',
                borderRadius: '6px',
                cursor: loading || !confirmed || isCashier || reason.trim().length < 5 ? 'not-allowed' : 'pointer',
                opacity: loading || !confirmed || isCashier || reason.trim().length < 5 ? 0.6 : 1,
              }}
            >
              {loading ? 'Rotating...' : 'Revoke & Rotate QR'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
