'use client';

/**
 * apps/web/src/components/admin/MenuModifiersAdminView.tsx
 *
 * SP-21 Relational Menu Modifier Administration View.
 * Authority: WS-MOD-01 Design v1.3.2, AGENTS.md §2.1, §4 (Integer Paise Only)
 *
 * Capabilities:
 * - Manage reusable tenant-wide Modifier Groups (SINGLE/MULTIPLE, min/max distinct options, display order, active/inactive).
 * - Manage Modifier Options inside each group (tenant-wide price_paise 0–1,000,000, max_quantity_per_item 1–20, display order, active/inactive).
 * - Soft-deactivate groups/options (no physical delete).
 * - Attach, reorder, and detach reusable modifier groups on individual Menu Items.
 */

import type {
  ApiClient,
  ModifierGroupAdmin,
  ModifierOptionAdmin,
} from '@asso/api-client';
import { useCallback, useEffect, useState, type FC, type FormEvent } from 'react';

interface AdminMenuItemSummary {
  id: string;
  name: string;
  categoryName?: string;
}

export interface MenuModifiersAdminViewProps {
  outletId: string;
  staffSessionToken: string;
  apiClient: ApiClient;
  userRole?: string;
}

function formatPaiseINR(paise: number): string {
  const safe = Math.max(0, Math.round(paise));
  const rem = safe % 100;
  const rupees = (safe - rem) / 100;
  return `₹${rupees.toLocaleString('en-IN')}.${String(rem).padStart(2, '0')}`;
}

export const MenuModifiersAdminView: FC<MenuModifiersAdminViewProps> = ({
  outletId,
  staffSessionToken,
  apiClient,
}) => {
  const [activeTab, setActiveTab] = useState<'groups' | 'assignments'>('groups');
  const [groups, setGroups] = useState<ModifierGroupAdmin[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string>('');
  const [menuItems, setMenuItems] = useState<AdminMenuItemSummary[]>([]);
  const [selectedItemId, setSelectedItemId] = useState<string>('');
  const [assignedGroupIds, setAssignedGroupIds] = useState<Array<{ modifier_group_id: string; display_order: number }>>([]);

  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Create Group form
  const [gName, setGName] = useState('');
  const [gDesc, setGDesc] = useState('');
  const [gMode, setGMode] = useState<'SINGLE' | 'MULTIPLE'>('SINGLE');
  const [gMin, setGMin] = useState<number>(1);
  const [gMax, setGMax] = useState<number>(1);
  const [gOrder, setGOrder] = useState<number>(0);

  // Create Option form
  const [oName, setOName] = useState('');
  const [oDesc, setODesc] = useState('');
  const [oPriceRupees, setOPriceRupees] = useState('0.00');
  const [oMaxQty, setOMaxQty] = useState<number>(1);
  const [oOrder, setOOrder] = useState<number>(0);

  // Edit Option price inline
  const [editingOptionId, setEditingOptionId] = useState<string | null>(null);
  const [editOptPriceRupees, setEditOptPriceRupees] = useState<string>('0.00');
  const [editOptMaxQty, setEditOptMaxQty] = useState<number>(1);

  const loadCatalogue = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const [groupList, itemList] = await Promise.all([
        apiClient.listModifierGroups(staffSessionToken, { includeInactive: true, includeOptions: true }),
        apiClient.listMenuItemsAdmin(outletId, staffSessionToken) as Promise<AdminMenuItemSummary[]>,
      ]);
      setGroups(groupList);
      setMenuItems(Array.isArray(itemList) ? itemList : []);
      if (groupList.length > 0 && !selectedGroupId) {
        setSelectedGroupId(groupList[0]!.id);
      }
      if (Array.isArray(itemList) && itemList.length > 0 && !selectedItemId) {
        setSelectedItemId(itemList[0]!.id);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load modifier catalogue');
    } finally {
      setLoading(false);
    }
  }, [apiClient, outletId, staffSessionToken, selectedGroupId, selectedItemId]);

  const loadItemAssignments = useCallback(async (itemId: string) => {
    if (!itemId) return;
    try {
      const list = await apiClient.listMenuItemModifierGroups(itemId, staffSessionToken);
      setAssignedGroupIds(
        list
          .sort((a, b) => a.display_order - b.display_order)
          .map((a, idx) => ({ modifier_group_id: a.modifier_group_id, display_order: idx })),
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load item modifier assignments');
    }
  }, [apiClient, staffSessionToken]);

  useEffect(() => {
    void loadCatalogue();
  }, [outletId, staffSessionToken]);

  useEffect(() => {
    if (activeTab === 'assignments' && selectedItemId) {
      void loadItemAssignments(selectedItemId);
    }
  }, [activeTab, selectedItemId, loadItemAssignments]);

  const selectedGroup = groups.find((g) => g.id === selectedGroupId) ?? null;

  const handleCreateGroup = async (e: FormEvent) => {
    e.preventDefault();
    try {
      setError(null);
      setSuccess(null);
      const effectiveMax = gMode === 'SINGLE' ? 1 : gMax;
      const created = await apiClient.createModifierGroup(
        {
          name: gName.trim(),
          description: gDesc.trim() || null,
          selection_mode: gMode,
          min_selections: gMin,
          max_selections: effectiveMax,
          display_order: gOrder,
        },
        staffSessionToken,
      );
      setSuccess(`Created modifier group "${created.name}".`);
      setGName('');
      setGDesc('');
      setSelectedGroupId(created.id);
      await loadCatalogue();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create modifier group');
    }
  };

  const handleToggleGroupActive = async (group: ModifierGroupAdmin) => {
    try {
      setError(null);
      setSuccess(null);
      if (group.is_active) {
        await apiClient.deactivateModifierGroup(group.id, staffSessionToken);
        setSuccess(`Deactivated group "${group.name}". Pending orders remain intact.`);
      } else {
        await apiClient.updateModifierGroup(group.id, { is_active: true }, staffSessionToken);
        setSuccess(`Reactivated group "${group.name}".`);
      }
      await loadCatalogue();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update group status');
    }
  };

  const handleCreateOption = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedGroup) return;
    try {
      setError(null);
      setSuccess(null);
      const pricePaise = Math.round(parseFloat(oPriceRupees || '0') * 100);
      if (!Number.isInteger(pricePaise) || pricePaise < 0 || pricePaise > 1_000_000) {
        setError('Option price must be between ₹0.00 and ₹10,000.00 (0–1,000,000 paise).');
        return;
      }
      if (!Number.isInteger(oMaxQty) || oMaxQty < 1 || oMaxQty > 20) {
        setError('Max quantity per item must be between 1 and 20.');
        return;
      }
      const created = await apiClient.createModifierOption(
        selectedGroup.id,
        {
          name: oName.trim(),
          description: oDesc.trim() || null,
          price_paise: pricePaise,
          max_quantity_per_item: oMaxQty,
          display_order: oOrder,
        },
        staffSessionToken,
      );
      setSuccess(`Added option "${created.name}" to "${selectedGroup.name}".`);
      setOName('');
      setODesc('');
      setOPriceRupees('0.00');
      setOMaxQty(1);
      await loadCatalogue();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create modifier option');
    }
  };

  const handleSaveOptionEdit = async (opt: ModifierOptionAdmin) => {
    try {
      setError(null);
      setSuccess(null);
      const pricePaise = Math.round(parseFloat(editOptPriceRupees || '0') * 100);
      if (!Number.isInteger(pricePaise) || pricePaise < 0 || pricePaise > 1_000_000) {
        setError('Option price must be between ₹0.00 and ₹10,000.00.');
        return;
      }
      if (!Number.isInteger(editOptMaxQty) || editOptMaxQty < 1 || editOptMaxQty > 20) {
        setError('Max quantity per item must be between 1 and 20.');
        return;
      }
      await apiClient.updateModifierOption(
        opt.modifier_group_id,
        opt.id,
        { price_paise: pricePaise, max_quantity_per_item: editOptMaxQty },
        staffSessionToken,
      );
      setEditingOptionId(null);
      setSuccess(`Updated option "${opt.name}".`);
      await loadCatalogue();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update modifier option');
    }
  };

  const handleToggleOptionActive = async (opt: ModifierOptionAdmin) => {
    try {
      setError(null);
      setSuccess(null);
      if (opt.is_active) {
        await apiClient.deactivateModifierOption(opt.modifier_group_id, opt.id, staffSessionToken);
        setSuccess(`Deactivated option "${opt.name}".`);
      } else {
        await apiClient.updateModifierOption(
          opt.modifier_group_id,
          opt.id,
          { is_active: true },
          staffSessionToken,
        );
        setSuccess(`Reactivated option "${opt.name}".`);
      }
      await loadCatalogue();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to toggle option status');
    }
  };

  const handleToggleAssignGroup = (groupId: string) => {
    setAssignedGroupIds((prev) => {
      const exists = prev.some((a) => a.modifier_group_id === groupId);
      if (exists) {
        return prev
          .filter((a) => a.modifier_group_id !== groupId)
          .map((a, idx) => ({ ...a, display_order: idx }));
      }
      return [...prev, { modifier_group_id: groupId, display_order: prev.length }];
    });
  };

  const handleMoveAssignment = (idx: number, direction: -1 | 1) => {
    setAssignedGroupIds((prev) => {
      const target = idx + direction;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const temp = copy[idx]!;
      copy[idx] = copy[target]!;
      copy[target] = temp;
      return copy.map((a, i) => ({ ...a, display_order: i }));
    });
  };

  const handleSaveAssignments = async () => {
    if (!selectedItemId) return;
    try {
      setError(null);
      setSuccess(null);
      await apiClient.replaceMenuItemModifierGroups(
        selectedItemId,
        assignedGroupIds,
        staffSessionToken,
      );
      setSuccess('Menu item modifier assignments saved.');
      await loadItemAssignments(selectedItemId);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save assignments');
    }
  };

  return (
    <div data-testid="menu-modifiers-admin-view">
      <div style={{ marginBottom: '20px', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h1 style={{ fontSize: '24px', fontWeight: 'bold', color: '#0F172A', margin: '0 0 6px 0' }}>
            Menu Modifiers (SP-21)
          </h1>
          <p style={{ fontSize: '14px', color: '#64748B', margin: 0 }}>
            Reusable tenant-wide modifier groups, integer-paise option pricing (₹0–₹10,000), max quantity limits (1–20), and menu-item assignments. Soft-deactivate only — no hard deletes.
          </p>
        </div>

        <div style={{ display: 'flex', gap: '8px' }}>
          <button
            type="button"
            data-testid="modifiers-tab-groups"
            onClick={() => setActiveTab('groups')}
            style={{
              padding: '8px 14px',
              borderRadius: '6px',
              border: '1px solid #CBD5E1',
              backgroundColor: activeTab === 'groups' ? '#2563EB' : '#FFFFFF',
              color: activeTab === 'groups' ? '#FFFFFF' : '#334155',
              fontSize: '13px',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Groups &amp; Options
          </button>
          <button
            type="button"
            data-testid="modifiers-tab-assignments"
            onClick={() => setActiveTab('assignments')}
            style={{
              padding: '8px 14px',
              borderRadius: '6px',
              border: '1px solid #CBD5E1',
              backgroundColor: activeTab === 'assignments' ? '#2563EB' : '#FFFFFF',
              color: activeTab === 'assignments' ? '#FFFFFF' : '#334155',
              fontSize: '13px',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Item Assignments
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" style={{ padding: '10px 14px', backgroundColor: '#FEF2F2', border: '1px solid #FECACA', color: '#991B1B', borderRadius: '6px', marginBottom: '16px', fontSize: '13px' }}>
          {error}
        </div>
      )}
      {success && (
        <div role="status" style={{ padding: '10px 14px', backgroundColor: '#ECFDF5', border: '1px solid #A7F3D0', color: '#065F46', borderRadius: '6px', marginBottom: '16px', fontSize: '13px' }}>
          {success}
        </div>
      )}

      {loading ? (
        <div style={{ padding: '32px', color: '#64748B', fontSize: '14px' }}>Loading modifier catalogue...</div>
      ) : activeTab === 'groups' ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(280px, 360px) 1fr', gap: '20px', alignItems: 'start' }}>
          {/* Left column: Groups list + Create form */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <section style={{ backgroundColor: '#FFFFFF', border: '1px solid #E2E8F0', borderRadius: '8px', padding: '16px' }}>
              <h2 style={{ fontSize: '15px', fontWeight: 700, margin: '0 0 12px 0', color: '#0F172A' }}>
                Modifier Groups ({groups.length})
              </h2>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {groups.length === 0 ? (
                  <p style={{ fontSize: '13px', color: '#64748B', margin: 0 }}>No modifier groups yet.</p>
                ) : (
                  groups.map((g) => (
                    <div
                      key={g.id}
                      onClick={() => setSelectedGroupId(g.id)}
                      style={{
                        padding: '10px 12px',
                        borderRadius: '6px',
                        border: `1.5px solid ${selectedGroupId === g.id ? '#2563EB' : '#E2E8F0'}`,
                        backgroundColor: selectedGroupId === g.id ? '#EFF6FF' : '#FFFFFF',
                        cursor: 'pointer',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                        <strong style={{ fontSize: '13px', color: '#0F172A' }}>{g.name}</strong>
                        <span
                          style={{
                            fontSize: '10px',
                            fontWeight: 700,
                            padding: '2px 6px',
                            borderRadius: '4px',
                            backgroundColor: g.is_active ? '#ECFDF5' : '#F1F5F9',
                            color: g.is_active ? '#047857' : '#64748B',
                          }}
                        >
                          {g.is_active ? 'Active' : 'Inactive'}
                        </span>
                      </div>
                      <div style={{ fontSize: '11px', color: '#64748B', marginTop: '4px' }}>
                        {g.selection_mode} · min {g.min_selections} / max {g.max_selections} · {g.is_required ? 'Required' : 'Optional'} · {(g.options ?? []).length} options
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>

            <section style={{ backgroundColor: '#FFFFFF', border: '1px solid #E2E8F0', borderRadius: '8px', padding: '16px' }}>
              <h2 style={{ fontSize: '15px', fontWeight: 700, margin: '0 0 12px 0', color: '#0F172A' }}>
                Create Modifier Group
              </h2>
              <form onSubmit={(e) => { void handleCreateGroup(e); }} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <input
                  type="text"
                  required
                  placeholder="Group name (e.g. Spice Level, Add-ons)"
                  value={gName}
                  onChange={(e) => setGName(e.target.value)}
                  style={{ padding: '8px 10px', border: '1px solid #CBD5E1', borderRadius: '6px', fontSize: '13px' }}
                />
                <input
                  type="text"
                  placeholder="Optional description"
                  value={gDesc}
                  onChange={(e) => setGDesc(e.target.value)}
                  style={{ padding: '8px 10px', border: '1px solid #CBD5E1', borderRadius: '6px', fontSize: '13px' }}
                />
                <select
                  value={gMode}
                  onChange={(e) => {
                    const mode = e.target.value === 'MULTIPLE' ? 'MULTIPLE' : 'SINGLE';
                    setGMode(mode);
                    if (mode === 'SINGLE') {
                      setGMax(1);
                      if (gMin > 1) setGMin(1);
                    } else if (gMax < 2) {
                      setGMax(3);
                    }
                  }}
                  style={{ padding: '8px 10px', border: '1px solid #CBD5E1', borderRadius: '6px', fontSize: '13px' }}
                >
                  <option value="SINGLE">SINGLE (max 1)</option>
                  <option value="MULTIPLE">MULTIPLE (distinct options)</option>
                </select>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '8px' }}>
                  <label style={{ fontSize: '11px', color: '#475569' }}>
                    Min
                    <input
                      type="number"
                      min={0}
                      max={gMode === 'SINGLE' ? 1 : gMax}
                      value={gMin}
                      onChange={(e) => setGMin(Number(e.target.value))}
                      style={{ width: '100%', boxSizing: 'border-box', padding: '6px', border: '1px solid #CBD5E1', borderRadius: '6px', fontSize: '13px' }}
                    />
                  </label>
                  <label style={{ fontSize: '11px', color: '#475569' }}>
                    Max
                    <input
                      type="number"
                      min={1}
                      disabled={gMode === 'SINGLE'}
                      value={gMode === 'SINGLE' ? 1 : gMax}
                      onChange={(e) => setGMax(Number(e.target.value))}
                      style={{ width: '100%', boxSizing: 'border-box', padding: '6px', border: '1px solid #CBD5E1', borderRadius: '6px', fontSize: '13px' }}
                    />
                  </label>
                  <label style={{ fontSize: '11px', color: '#475569' }}>
                    Order
                    <input
                      type="number"
                      value={gOrder}
                      onChange={(e) => setGOrder(Number(e.target.value))}
                      style={{ width: '100%', boxSizing: 'border-box', padding: '6px', border: '1px solid #CBD5E1', borderRadius: '6px', fontSize: '13px' }}
                    />
                  </label>
                </div>
                <button
                  type="submit"
                  data-testid="create-modifier-group-btn"
                  style={{ padding: '8px 14px', backgroundColor: '#2563EB', color: '#FFFFFF', border: 'none', borderRadius: '6px', fontSize: '13px', fontWeight: 600, cursor: 'pointer' }}
                >
                  + Create Group
                </button>
              </form>
            </section>
          </div>

          {/* Right column: Selected group options */}
          <section style={{ backgroundColor: '#FFFFFF', border: '1px solid #E2E8F0', borderRadius: '8px', padding: '18px' }}>
            {!selectedGroup ? (
              <p style={{ color: '#64748B', fontSize: '14px', margin: 0 }}>Select or create a modifier group to manage its options.</p>
            ) : (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', marginBottom: '16px', flexWrap: 'wrap' }}>
                  <div>
                    <h2 style={{ fontSize: '18px', fontWeight: 700, margin: '0 0 4px 0', color: '#0F172A' }}>
                      {selectedGroup.name}
                    </h2>
                    <div style={{ fontSize: '12px', color: '#64748B' }}>
                      Mode: <strong>{selectedGroup.selection_mode}</strong> · Distinct selections: <strong>{selectedGroup.min_selections}–{selectedGroup.max_selections}</strong> · {selectedGroup.is_required ? 'Required' : 'Optional'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => { void handleToggleGroupActive(selectedGroup); }}
                    style={{
                      padding: '6px 12px',
                      borderRadius: '6px',
                      border: '1px solid #CBD5E1',
                      backgroundColor: selectedGroup.is_active ? '#FEF2F2' : '#ECFDF5',
                      color: selectedGroup.is_active ? '#991B1B' : '#065F46',
                      fontSize: '12px',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {selectedGroup.is_active ? 'Soft Deactivate Group' : 'Reactivate Group'}
                  </button>
                </div>

                {/* Options table */}
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', marginBottom: '18px' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid #E2E8F0', textAlign: 'left', color: '#475569' }}>
                      <th style={{ padding: '8px 6px' }}>Option</th>
                      <th style={{ padding: '8px 6px' }}>Price</th>
                      <th style={{ padding: '8px 6px' }}>Max Qty/Item</th>
                      <th style={{ padding: '8px 6px' }}>Status</th>
                      <th style={{ padding: '8px 6px', textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(selectedGroup.options ?? []).map((opt) => (
                      <tr key={opt.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                        <td style={{ padding: '8px 6px', fontWeight: 500, color: '#0F172A' }}>{opt.name}</td>
                        <td style={{ padding: '8px 6px' }}>
                          {editingOptionId === opt.id ? (
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              max="10000"
                              value={editOptPriceRupees}
                              onChange={(e) => setEditOptPriceRupees(e.target.value)}
                              style={{ width: '90px', padding: '4px 6px', border: '1px solid #CBD5E1', borderRadius: '4px' }}
                            />
                          ) : (
                            formatPaiseINR(opt.price_paise)
                          )}
                        </td>
                        <td style={{ padding: '8px 6px' }}>
                          {editingOptionId === opt.id ? (
                            <input
                              type="number"
                              min={1}
                              max={20}
                              value={editOptMaxQty}
                              onChange={(e) => setEditOptMaxQty(Number(e.target.value))}
                              style={{ width: '60px', padding: '4px 6px', border: '1px solid #CBD5E1', borderRadius: '4px' }}
                            />
                          ) : (
                            opt.max_quantity_per_item
                          )}
                        </td>
                        <td style={{ padding: '8px 6px' }}>
                          <span style={{ fontSize: '11px', fontWeight: 600, color: opt.is_active ? '#047857' : '#64748B' }}>
                            {opt.is_active ? 'Active' : 'Inactive'}
                          </span>
                        </td>
                        <td style={{ padding: '8px 6px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                          {editingOptionId === opt.id ? (
                            <>
                              <button
                                type="button"
                                onClick={() => { void handleSaveOptionEdit(opt); }}
                                style={{ marginRight: '6px', padding: '4px 8px', backgroundColor: '#2563EB', color: '#FFFFFF', border: 'none', borderRadius: '4px', fontSize: '11px', cursor: 'pointer' }}
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingOptionId(null)}
                                style={{ padding: '4px 8px', backgroundColor: '#F1F5F9', color: '#475569', border: '1px solid #CBD5E1', borderRadius: '4px', fontSize: '11px', cursor: 'pointer' }}
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingOptionId(opt.id);
                                  setEditOptPriceRupees((opt.price_paise / 100).toFixed(2));
                                  setEditOptMaxQty(opt.max_quantity_per_item);
                                }}
                                style={{ marginRight: '6px', padding: '4px 8px', backgroundColor: '#F8FAFC', color: '#334155', border: '1px solid #CBD5E1', borderRadius: '4px', fontSize: '11px', cursor: 'pointer' }}
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => { void handleToggleOptionActive(opt); }}
                                style={{ padding: '4px 8px', backgroundColor: '#FFFFFF', color: opt.is_active ? '#991B1B' : '#065F46', border: '1px solid #CBD5E1', borderRadius: '4px', fontSize: '11px', cursor: 'pointer' }}
                              >
                                {opt.is_active ? 'Deactivate' : 'Reactivate'}
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                {/* Add option form */}
                <form onSubmit={(e) => { void handleCreateOption(e); }} style={{ borderTop: '1px solid #E2E8F0', paddingTop: '14px', display: 'grid', gridTemplateColumns: '2fr 1fr 1fr 1fr auto', gap: '8px', alignItems: 'end' }}>
                  <label style={{ fontSize: '11px', color: '#475569' }}>
                    Option Name
                    <input
                      type="text"
                      required
                      placeholder="e.g. Extra Cheese"
                      value={oName}
                      onChange={(e) => setOName(e.target.value)}
                      style={{ width: '100%', boxSizing: 'border-box', padding: '7px 10px', border: '1px solid #CBD5E1', borderRadius: '6px', fontSize: '13px' }}
                    />
                  </label>
                  <label style={{ fontSize: '11px', color: '#475569' }}>
                    Price (₹)
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      max="10000"
                      value={oPriceRupees}
                      onChange={(e) => setOPriceRupees(e.target.value)}
                      style={{ width: '100%', boxSizing: 'border-box', padding: '7px 10px', border: '1px solid #CBD5E1', borderRadius: '6px', fontSize: '13px' }}
                    />
                  </label>
                  <label style={{ fontSize: '11px', color: '#475569' }}>
                    Max Qty (1–20)
                    <input
                      type="number"
                      min={1}
                      max={20}
                      value={oMaxQty}
                      onChange={(e) => setOMaxQty(Number(e.target.value))}
                      style={{ width: '100%', boxSizing: 'border-box', padding: '7px 10px', border: '1px solid #CBD5E1', borderRadius: '6px', fontSize: '13px' }}
                    />
                  </label>
                  <label style={{ fontSize: '11px', color: '#475569' }}>
                    Order
                    <input
                      type="number"
                      value={oOrder}
                      onChange={(e) => setOOrder(Number(e.target.value))}
                      style={{ width: '100%', boxSizing: 'border-box', padding: '7px 10px', border: '1px solid #CBD5E1', borderRadius: '6px', fontSize: '13px' }}
                    />
                  </label>
                  <button
                    type="submit"
                    data-testid="create-modifier-option-btn"
                    style={{ padding: '8px 14px', backgroundColor: '#0F172A', color: '#FFFFFF', border: 'none', borderRadius: '6px', fontSize: '13px', fontWeight: 600, cursor: 'pointer', height: '34px' }}
                  >
                    + Add
                  </button>
                </form>
              </>
            )}
          </section>
        </div>
      ) : (
        /* Assignments Tab */
        <section style={{ backgroundColor: '#FFFFFF', border: '1px solid #E2E8F0', borderRadius: '8px', padding: '20px' }}>
          <div style={{ display: 'flex', gap: '12px', alignItems: 'center', marginBottom: '18px', flexWrap: 'wrap' }}>
            <label htmlFor="modifier-assign-item-select" style={{ fontSize: '13px', fontWeight: 600, color: '#334155' }}>
              Menu Item:
            </label>
            <select
              id="modifier-assign-item-select"
              value={selectedItemId}
              onChange={(e) => setSelectedItemId(e.target.value)}
              style={{ padding: '8px 12px', border: '1px solid #CBD5E1', borderRadius: '6px', fontSize: '13px', minWidth: '260px' }}
            >
              {menuItems.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              data-testid="save-item-modifiers-btn"
              disabled={!selectedItemId}
              onClick={() => { void handleSaveAssignments(); }}
              style={{ padding: '8px 16px', backgroundColor: '#2563EB', color: '#FFFFFF', border: 'none', borderRadius: '6px', fontSize: '13px', fontWeight: 600, cursor: 'pointer' }}
            >
              Save Assignments
            </button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '20px' }}>
            <div>
              <h3 style={{ fontSize: '14px', fontWeight: 700, margin: '0 0 10px 0', color: '#0F172A' }}>
                Available Reusable Groups
              </h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {groups.map((g) => {
                  const checked = assignedGroupIds.some((a) => a.modifier_group_id === g.id);
                  return (
                    <label
                      key={g.id}
                      style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 12px', border: '1px solid #E2E8F0', borderRadius: '6px', cursor: 'pointer' }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => handleToggleAssignGroup(g.id)}
                      />
                      <div>
                        <div style={{ fontSize: '13px', fontWeight: 600, color: '#0F172A' }}>
                          {g.name} {!g.is_active ? '(Inactive)' : ''}
                        </div>
                        <div style={{ fontSize: '11px', color: '#64748B' }}>
                          {g.selection_mode} · {g.min_selections}–{g.max_selections} distinct · {g.is_required ? 'Required' : 'Optional'}
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>

            <div>
              <h3 style={{ fontSize: '14px', fontWeight: 700, margin: '0 0 10px 0', color: '#0F172A' }}>
                Assigned Order ({assignedGroupIds.length})
              </h3>
              {assignedGroupIds.length === 0 ? (
                <p style={{ fontSize: '13px', color: '#64748B' }}>No modifier groups assigned to this item.</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {assignedGroupIds.map((a, idx) => {
                    const g = groups.find((gr) => gr.id === a.modifier_group_id);
                    return (
                      <div
                        key={a.modifier_group_id}
                        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 12px', border: '1px solid #CBD5E1', borderRadius: '6px', backgroundColor: '#F8FAFC' }}
                      >
                        <span style={{ fontSize: '13px', fontWeight: 600, color: '#0F172A' }}>
                          {idx + 1}. {g?.name ?? a.modifier_group_id}
                        </span>
                        <div style={{ display: 'flex', gap: '6px' }}>
                          <button type="button" disabled={idx === 0} onClick={() => handleMoveAssignment(idx, -1)} style={{ padding: '4px 8px', fontSize: '11px', cursor: idx === 0 ? 'not-allowed' : 'pointer' }}>↑</button>
                          <button type="button" disabled={idx === assignedGroupIds.length - 1} onClick={() => handleMoveAssignment(idx, 1)} style={{ padding: '4px 8px', fontSize: '11px', cursor: idx === assignedGroupIds.length - 1 ? 'not-allowed' : 'pointer' }}>↓</button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </section>
      )}
    </div>
  );
};
