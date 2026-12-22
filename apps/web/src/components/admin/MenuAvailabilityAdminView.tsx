'use client';

import { useState, useEffect, type FC } from 'react';
import type { ApiClient } from '@asso/api-client';

export interface AdminMenuItemAvailability {
  id: string;
  name: string;
  categoryName?: string;
  category_name?: string;
  isAvailable?: boolean;
  is_available?: boolean;
}

export interface MenuAvailabilityAdminViewProps {
  outletId: string;
  staffSessionToken: string;
  apiClient: ApiClient;
  userRole?: string;
}

export const MenuAvailabilityAdminView: FC<MenuAvailabilityAdminViewProps> = ({
  outletId,
  staffSessionToken,
  apiClient,
}) => {
  const [items, setItems] = useState<AdminMenuItemAvailability[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [togglingItemId, setTogglingItemId] = useState<string | null>(null);

  const loadData = async () => {
    try {
      setLoading(true);
      setError(null);
      const itemList = (await apiClient.listMenuItemsAdmin(outletId, staffSessionToken)) as AdminMenuItemAvailability[] | undefined;
      setItems(itemList ?? []);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load menu items for availability';
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, [outletId, staffSessionToken]);

  const handleToggle = async (item: AdminMenuItemAvailability) => {
    try {
      setTogglingItemId(item.id);
      setError(null);
      setSuccess(null);

      const currentAvailable = item.isAvailable ?? item.is_available ?? false;
      const targetAvailability = !currentAvailable;
      let reason: string | undefined = undefined;

      if (!targetAvailability) {
        const inputReason = window.prompt(`Enter reason for 86ing "${item.name}":`, 'Out of ingredients');
        if (inputReason === null) {
          setTogglingItemId(null);
          return;
        }
        reason = inputReason.trim() || 'Kitchen 86';
      }

      await apiClient.setMenuItemAvailability(
        outletId,
        item.id,
        {
          isAvailable: targetAvailability,
          reason,
        },
        staffSessionToken
      );

      setSuccess(
        targetAvailability
          ? `Restocked: "${item.name}" is now Available for ordering.`
          : `86'd: "${item.name}" is now marked Unavailable.`
      );

      void loadData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to toggle item availability';
      setError(msg);
    } finally {
      setTogglingItemId(null);
    }
  };

  const filteredItems = items.filter((item) => {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    const catName = item.categoryName ?? item.category_name ?? '';
    return item.name.toLowerCase().includes(q) || catName.toLowerCase().includes(q);
  });

  return (
    <div>
      <div style={{ marginBottom: '24px' }}>
        <h1 style={{ fontSize: '24px', fontWeight: 'bold', color: '#0F172A', margin: '0 0 6px 0' }}>
          Menu Availability & Immediate 86ing (ADM-008)
        </h1>
        <p style={{ fontSize: '14px', color: '#64748B', margin: 0 }}>
          Immediately disable sold-out dishes from QR customer ordering and POS counters to prevent unfulfillable orders.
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

      <div style={{ marginBottom: '20px' }}>
        <input
          type="text"
          placeholder="Filter dishes by name or category..."
          value={searchQuery}
          onChange={(e) => { setSearchQuery(e.target.value); }}
          style={{
            width: '100%',
            maxWidth: '380px',
            padding: '8px 12px',
            border: '1px solid #CBD5E1',
            borderRadius: '6px',
            fontSize: '13px',
            boxSizing: 'border-box',
          }}
        />
      </div>

      {loading ? (
        <div style={{ padding: '32px', textAlign: 'center', color: '#64748B' }}>Loading item availability...</div>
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
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Item Name</th>
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Category</th>
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Current Availability</th>
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {filteredItems.map((item) => {
                const isAvailable = item.isAvailable ?? item.is_available ?? false;
                const isToggling = togglingItemId === item.id;
                const catName = item.categoryName ?? item.category_name ?? '—';
                return (
                  <tr
                    key={item.id}
                    style={{
                      borderBottom: '1px solid #F1F5F9',
                      backgroundColor: isAvailable ? 'transparent' : '#FFF7ED',
                    }}
                  >
                    <td style={{ padding: '12px 16px', fontWeight: '600', color: '#0F172A' }}>{item.name}</td>
                    <td style={{ padding: '12px 16px', color: '#64748B' }}>{catName}</td>
                    <td style={{ padding: '12px 16px' }}>
                      <span
                        style={{
                          padding: '4px 10px',
                          borderRadius: '12px',
                          fontSize: '12px',
                          fontWeight: 'bold',
                          backgroundColor: isAvailable ? '#DCFCE7' : '#FEE2E2',
                          color: isAvailable ? '#15803D' : '#DC2626',
                        }}
                      >
                        {isAvailable ? 'In Stock (Available)' : "86'd (Unavailable)"}
                      </span>
                    </td>
                    <td style={{ padding: '12px 16px' }}>
                      <button
                        type="button"
                        disabled={isToggling}
                        onClick={() => { void handleToggle(item); }}
                        style={{
                          padding: '6px 14px',
                          borderRadius: '6px',
                          fontSize: '12px',
                          fontWeight: '600',
                          cursor: isToggling ? 'not-allowed' : 'pointer',
                          backgroundColor: isAvailable ? '#FEF2F2' : '#EFF6FF',
                          color: isAvailable ? '#DC2626' : '#2563EB',
                          border: `1px solid ${isAvailable ? '#FECACA' : '#BFDBFE'}`,
                        }}
                      >
                        {isToggling ? 'Updating...' : isAvailable ? "86 Item (Mark Unavailable)" : 'Restock Item (Mark Available)'}
                      </button>
                    </td>
                  </tr>
                );
              })}
              {filteredItems.length === 0 && (
                <tr>
                  <td colSpan={4} style={{ padding: '24px', textAlign: 'center', color: '#64748B' }}>
                    No menu items match the filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
