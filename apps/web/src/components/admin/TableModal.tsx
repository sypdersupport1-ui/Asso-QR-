'use client';

/**
 * apps/web/src/components/admin/TableModal.tsx
 *
 * Add & Edit Service Context Modal (ADM-003).
 * Validates label length (trimmed, 1-50 chars), required outlet selection,
 * duplicate submission prevention, and reports duplicate label conflicts cleanly.
 */

import type { ApiClient, ServiceContextItem } from '@asso/api-client';
import React, { useState, useEffect } from 'react';

export interface TableModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  context?: ServiceContextItem | null;
  outlets: { id: string; name: string }[];
  currentOutletId?: string;
  apiClient: ApiClient;
  staffSessionToken: string;
}

export const TableModal: React.FC<TableModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  context,
  outlets,
  currentOutletId,
  apiClient,
  staffSessionToken,
}) => {
  const isEditing = Boolean(context);

  const [label, setLabel] = useState('');
  const [contextType, setContextType] = useState<'DineIn' | 'Counter' | 'Takeaway'>('DineIn');
  const [outletId, setOutletId] = useState('');
  const [usesTableSession, setUsesTableSession] = useState(true);
  const [isActive, setIsActive] = useState(true);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (context) {
      setLabel(context.label);
      setContextType(context.context_type);
      setOutletId(context.outlet_id);
      setUsesTableSession(context.uses_table_session);
      setIsActive(context.is_active);
    } else {
      setLabel('');
      setContextType('DineIn');
      setOutletId(currentOutletId ?? outlets[0]?.id ?? '');
      setUsesTableSession(true);
      setIsActive(true);
    }
    setErrorMessage(null);
  }, [context, currentOutletId, outlets, isOpen]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = label.trim();
    if (!trimmed) {
      setErrorMessage('Please enter a context label (e.g. Table 15, Counter 2)');
      return;
    }
    if (trimmed.length > 50) {
      setErrorMessage('Label must be 50 characters or less');
      return;
    }
    if (!outletId) {
      setErrorMessage('Please select an outlet');
      return;
    }

    setLoading(true);
    setErrorMessage(null);

    try {
      if (isEditing && context) {
        await apiClient.updateServiceContext(
          context.id,
          {
            label: trimmed,
            contextType,
            usesTableSession,
            isActive,
          },
          staffSessionToken,
        );
      } else {
        await apiClient.createServiceContext(
          {
            outletId,
            label: trimmed,
            contextType,
            usesTableSession,
          },
          staffSessionToken,
        );
      }
      onSuccess();
      onClose();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to save service context';
      const lower = msg.toLowerCase();
      if (
        lower.includes('duplicate') ||
        lower.includes('already exists') ||
        lower.includes('conflict') ||
        lower.includes('409') ||
        lower.includes('unique constraint')
      ) {
        setErrorMessage('A table or counter with this label already exists in this outlet. Labels must be unique (case-insensitive).');
      } else {
        setErrorMessage(msg);
      }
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
            borderBottom: '1px solid #e5e7eb',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 600, color: '#111827' }}>
            {isEditing ? 'Edit Service Context' : 'Add Service Context'}
          </h3>
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            style={{
              background: 'none',
              border: 'none',
              fontSize: '20px',
              cursor: loading ? 'not-allowed' : 'pointer',
              color: '#6b7280',
            }}
          >
            ×
          </button>
        </div>

        <form
          onSubmit={(e) => {
            void handleSubmit(e);
          }}
          style={{ padding: '24px' }}
        >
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
                lineHeight: '1.4',
              }}
            >
              {errorMessage}
            </div>
          )}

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
              Label / Table Number *
            </label>
            <input
              type="text"
              value={label}
              disabled={loading}
              onChange={(e) => {
                setLabel(e.target.value);
              }}
              placeholder="e.g. Table 15 or Counter 2"
              required
              maxLength={50}
              style={{
                width: '100%',
                padding: '9px 12px',
                fontSize: '14px',
                border: '1px solid #d1d5db',
                borderRadius: '6px',
                boxSizing: 'border-box',
                backgroundColor: loading ? '#f9fafb' : '#ffffff',
              }}
            />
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
              Context Type
            </label>
            <select
              value={contextType}
              disabled={loading}
              onChange={(e) => {
                const val = e.target.value;
                setContextType(val === 'Counter' ? 'Counter' : val === 'Takeaway' ? 'Takeaway' : 'DineIn');
              }}
              style={{
                width: '100%',
                padding: '9px 12px',
                fontSize: '14px',
                border: '1px solid #d1d5db',
                borderRadius: '6px',
                backgroundColor: loading ? '#f9fafb' : '#ffffff',
                boxSizing: 'border-box',
              }}
            >
              <option value="DineIn">Dine In (Table)</option>
              <option value="Counter">Counter / Pickup Point</option>
              <option value="Takeaway">Takeaway Station</option>
            </select>
          </div>

          {!isEditing && (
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
                Outlet
              </label>
              <select
                value={outletId}
                disabled={loading}
                onChange={(e) => {
                  setOutletId(e.target.value);
                }}
                style={{
                  width: '100%',
                  padding: '9px 12px',
                  fontSize: '14px',
                  border: '1px solid #d1d5db',
                  borderRadius: '6px',
                  backgroundColor: loading ? '#f9fafb' : '#ffffff',
                  boxSizing: 'border-box',
                }}
              >
                {outlets.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div style={{ marginBottom: '16px' }}>
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                fontSize: '13px',
                fontWeight: 500,
                color: '#374151',
                cursor: loading ? 'not-allowed' : 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={usesTableSession}
                disabled={loading}
                onChange={(e) => {
                  setUsesTableSession(e.target.checked);
                }}
              />
              Uses Table Session (Recommended for Dine-In)
            </label>
          </div>

          {isEditing && (
            <div style={{ marginBottom: '20px' }}>
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  fontSize: '13px',
                  fontWeight: 500,
                  color: '#374151',
                  cursor: loading ? 'not-allowed' : 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={isActive}
                  disabled={loading}
                  onChange={(e) => {
                    setIsActive(e.target.checked);
                  }}
                />
                Active (Context accepts orders)
              </label>
              {!isActive && (
                <p style={{ margin: '4px 0 0 24px', fontSize: '12px', color: '#dc2626' }}>
                  Deactivating this context immediately blocks customer QR scans.
                </p>
              )}
            </div>
          )}

          <div
            style={{
              display: 'flex',
              justifyContent: 'flex-end',
              gap: '12px',
              marginTop: '24px',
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
              disabled={loading}
              style={{
                padding: '8px 18px',
                fontSize: '14px',
                fontWeight: 600,
                color: '#ffffff',
                backgroundColor: '#1f2937',
                border: 'none',
                borderRadius: '6px',
                cursor: loading ? 'not-allowed' : 'pointer',
                opacity: loading ? 0.7 : 1,
              }}
            >
              {loading ? 'Saving...' : isEditing ? 'Save Changes' : 'Create Context'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
