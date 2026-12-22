'use client';

import { useState, useEffect, type FC, type FormEvent } from 'react';
import type { ApiClient } from '@asso/api-client';

export interface AdminMenuPricingItem {
  id: string;
  name: string;
  categoryName?: string;
  category_name?: string;
  basePrice?: number;
  base_price_paise?: number;
  overridePrice?: number | null;
  override_price_paise?: number | null;
  effectivePrice?: number;
  effective_price_paise?: number;
}

export interface MenuPricingAdminViewProps {
  outletId: string;
  staffSessionToken: string;
  apiClient: ApiClient;
  userRole?: string;
}

export const MenuPricingAdminView: FC<MenuPricingAdminViewProps> = ({
  outletId,
  staffSessionToken,
  apiClient,
}) => {
  const [items, setItems] = useState<AdminMenuPricingItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Master price editing
  const [editingMasterItem, setEditingMasterItem] = useState<AdminMenuPricingItem | null>(null);
  const [masterPriceRupees, setMasterPriceRupees] = useState<string>('');
  const [masterPriceReason, setMasterPriceReason] = useState<string>('Standard price revision');

  // Override price editing
  const [editingOverrideItem, setEditingOverrideItem] = useState<AdminMenuPricingItem | null>(null);
  const [overridePriceRupees, setOverridePriceRupees] = useState<string>('');
  const [overridePriceReason, setOverridePriceReason] = useState<string>('Local outlet seasonal adjustment');

  const formatINR = (paise = 0) => {
    return `₹${(paise / 100).toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  };

  const loadData = async () => {
    try {
      setLoading(true);
      setError(null);
      const itemList = (await apiClient.listMenuItemsAdmin(outletId, staffSessionToken)) as AdminMenuPricingItem[] | undefined;
      setItems(itemList ?? []);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load menu pricing';
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, [outletId, staffSessionToken]);

  const handleUpdateMasterPrice = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingMasterItem) return;
    try {
      setError(null);
      setSuccess(null);
      const paise = Math.round(parseFloat(masterPriceRupees) * 100);
      if (isNaN(paise) || paise <= 0) {
        setError('Price must be a valid positive amount');
        return;
      }

      const res = (await apiClient.setMenuItemPrice(
        editingMasterItem.id,
        {
          price: paise,
          reason: masterPriceReason,
        },
        staffSessionToken
      )) as { status?: string; approvalRequestId?: string } | undefined;

      if (res?.status === 'approval_required') {
        const reqId = res.approvalRequestId ? res.approvalRequestId.slice(0, 8) : 'pending';
        setSuccess(
          `Master price change of ${formatINR(paise)} exceeds sensitive threshold. Approval request #${reqId} created for Manager review.`
        );
      } else {
        setSuccess(`Master price for "${editingMasterItem.name}" updated to ${formatINR(paise)}`);
      }

      setEditingMasterItem(null);
      void loadData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to update master price';
      setError(msg);
    }
  };

  const handleUpdateOverridePrice = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingOverrideItem) return;
    try {
      setError(null);
      setSuccess(null);
      const paise = Math.round(parseFloat(overridePriceRupees) * 100);
      if (isNaN(paise) || paise <= 0) {
        setError('Override price must be a valid positive amount');
        return;
      }

      const res = (await apiClient.setOutletMenuItemOverridePrice(
        outletId,
        editingOverrideItem.id,
        {
          price: paise,
          reason: overridePriceReason,
        },
        staffSessionToken
      )) as { status?: string; approvalRequestId?: string } | undefined;

      if (res?.status === 'approval_required') {
        const reqId = res.approvalRequestId ? res.approvalRequestId.slice(0, 8) : 'pending';
        setSuccess(
          `Outlet override price change of ${formatINR(paise)} exceeds sensitive threshold. Approval request #${reqId} created for Manager review.`
        );
      } else {
        setSuccess(`Outlet override price for "${editingOverrideItem.name}" updated to ${formatINR(paise)}`);
      }

      setEditingOverrideItem(null);
      void loadData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to update outlet override price';
      setError(msg);
    }
  };

  const handleRemoveOverride = async (item: AdminMenuPricingItem) => {
    const baseP = item.basePrice ?? item.base_price_paise ?? 0;
    if (!window.confirm(`Revert "${item.name}" at this outlet back to base master price (${formatINR(baseP)})?`)) {
      return;
    }
    try {
      setError(null);
      setSuccess(null);
      await apiClient.deleteOutletMenuItemOverridePrice(outletId, item.id, staffSessionToken);
      setSuccess(`Outlet price override removed for "${item.name}". Reverted to master base price.`);
      void loadData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to remove outlet override';
      setError(msg);
    }
  };

  return (
    <div>
      <div style={{ marginBottom: '24px' }}>
        <h1 style={{ fontSize: '24px', fontWeight: 'bold', color: '#0F172A', margin: '0 0 6px 0' }}>
          Pricing & Multi-Outlet Overrides
        </h1>
        <p style={{ fontSize: '14px', color: '#64748B', margin: 0 }}>
          Manage base master catalog pricing and location-specific price overrides. Changes above sensitive thresholds trigger 202 Accepted approval requests.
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
        <div style={{ padding: '32px', textAlign: 'center', color: '#64748B' }}>Loading pricing catalog...</div>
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
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Master Base Price</th>
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Outlet Override Price</th>
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Effective Selling Price</th>
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const baseP = item.basePrice ?? item.base_price_paise ?? 0;
                const overrideP = item.overridePrice ?? item.override_price_paise;
                const hasOverride = overrideP !== null && overrideP !== undefined;
                const effectiveP = item.effectivePrice ?? item.effective_price_paise ?? (hasOverride ? overrideP : baseP);
                const catName = item.categoryName ?? item.category_name ?? '—';

                return (
                  <tr key={item.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                    <td style={{ padding: '12px 16px', fontWeight: '600', color: '#0F172A' }}>{item.name}</td>
                    <td style={{ padding: '12px 16px', color: '#64748B' }}>{catName}</td>
                    <td style={{ padding: '12px 16px', fontFamily: 'monospace', color: '#0F172A' }}>
                      {formatINR(baseP)}
                    </td>
                    <td style={{ padding: '12px 16px', fontFamily: 'monospace' }}>
                      {hasOverride ? (
                        <span style={{ color: '#D97706', fontWeight: '600' }}>{formatINR(overrideP)}</span>
                      ) : (
                        <span style={{ color: '#94A3B8' }}>None (Using Base)</span>
                      )}
                    </td>
                    <td style={{ padding: '12px 16px', fontFamily: 'monospace', fontWeight: 'bold', color: '#16A34A' }}>
                      {formatINR(effectiveP)}
                    </td>
                    <td style={{ padding: '12px 16px', display: 'flex', gap: '8px' }}>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingMasterItem(item);
                          setMasterPriceRupees((baseP / 100).toFixed(2));
                          setMasterPriceReason('Standard price update');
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
                        Edit Master
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingOverrideItem(item);
                          setOverridePriceRupees(
                            hasOverride
                              ? (overrideP / 100).toFixed(2)
                              : (baseP / 100).toFixed(2)
                          );
                          setOverridePriceReason('Outlet location pricing adjustment');
                        }}
                        style={{
                          padding: '4px 10px',
                          backgroundColor: '#EFF6FF',
                          color: '#2563EB',
                          border: '1px solid #BFDBFE',
                          borderRadius: '4px',
                          fontSize: '12px',
                          cursor: 'pointer',
                        }}
                      >
                        {hasOverride ? 'Edit Override' : 'Add Override'}
                      </button>
                      {hasOverride && (
                        <button
                          type="button"
                          onClick={() => { void handleRemoveOverride(item); }}
                          style={{
                            padding: '4px 8px',
                            backgroundColor: '#FEF2F2',
                            color: '#DC2626',
                            border: '1px solid #FECACA',
                            borderRadius: '4px',
                            fontSize: '12px',
                            cursor: 'pointer',
                          }}
                        >
                          Revert
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {items.length === 0 && (
                <tr>
                  <td colSpan={6} style={{ padding: '24px', textAlign: 'center', color: '#64748B' }}>
                    No menu items available for pricing.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Edit Master Price Modal */}
      {editingMasterItem && (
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
              Edit Master Base Price: {editingMasterItem.name}
            </h3>
            <form onSubmit={(e) => { void handleUpdateMasterPrice(e); }} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#334155', marginBottom: '4px' }}>
                  New Master Base Price (₹ INR)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={masterPriceRupees}
                  onChange={(e) => { setMasterPriceRupees(e.target.value); }}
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
                  Reason for Revision
                </label>
                <input
                  type="text"
                  required
                  value={masterPriceReason}
                  onChange={(e) => { setMasterPriceReason(e.target.value); }}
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
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '8px' }}>
                <button
                  type="button"
                  onClick={() => { setEditingMasterItem(null); }}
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
                  Save Master Price
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Override Price Modal */}
      {editingOverrideItem && (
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
              Set Outlet Override Price: {editingOverrideItem.name}
            </h3>
            <p style={{ fontSize: '13px', color: '#64748B', margin: '0 0 16px 0' }}>
              Base master price is {formatINR(editingOverrideItem.basePrice ?? editingOverrideItem.base_price_paise ?? 0)}. This override applies exclusively to this outlet.
            </p>
            <form onSubmit={(e) => { void handleUpdateOverridePrice(e); }} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#334155', marginBottom: '4px' }}>
                  Outlet Override Price (₹ INR)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={overridePriceRupees}
                  onChange={(e) => { setOverridePriceRupees(e.target.value); }}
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
                  Reason for Override
                </label>
                <input
                  type="text"
                  required
                  value={overridePriceReason}
                  onChange={(e) => { setOverridePriceReason(e.target.value); }}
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
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '8px' }}>
                <button
                  type="button"
                  onClick={() => { setEditingOverrideItem(null); }}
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
                  Apply Override
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
