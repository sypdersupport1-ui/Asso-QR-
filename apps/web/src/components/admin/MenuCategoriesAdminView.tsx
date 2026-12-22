'use client';

import { useState, useEffect, type FC, type FormEvent } from 'react';
import type { ApiClient } from '@asso/api-client';

export interface AdminMenuCategoryItem {
  id: string;
  name: string;
  sortOrder: number;
  sort_order?: number;
  isActive: boolean;
  is_active?: boolean;
  itemCount?: number;
  item_count?: number;
}

export interface MenuCategoriesAdminViewProps {
  outletId: string;
  staffSessionToken: string;
  apiClient: ApiClient;
  userRole?: string;
}

export const MenuCategoriesAdminView: FC<MenuCategoriesAdminViewProps> = ({
  staffSessionToken,
  apiClient,
}) => {
  const [categories, setCategories] = useState<AdminMenuCategoryItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Create state
  const [showCreateModal, setShowCreateModal] = useState<boolean>(false);
  const [newName, setNewName] = useState<string>('');
  const [newSortOrder, setNewSortOrder] = useState<number>(0);

  // Edit state
  const [editingCategory, setEditingCategory] = useState<AdminMenuCategoryItem | null>(null);
  const [editName, setEditName] = useState<string>('');
  const [editSortOrder, setEditSortOrder] = useState<number>(0);
  const [editIsActive, setEditIsActive] = useState<boolean>(true);

  const loadCategories = async () => {
    try {
      setLoading(true);
      setError(null);
      const res = (await apiClient.listMenuCategories(staffSessionToken)) as AdminMenuCategoryItem[] | undefined;
      setCategories(res ?? []);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load menu categories';
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadCategories();
  }, [staffSessionToken]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    try {
      setError(null);
      setSuccess(null);
      await apiClient.createMenuCategory(
        {
          name: newName,
          sortOrder: newSortOrder,
        },
        staffSessionToken
      );
      setSuccess(`Category "${newName}" created successfully`);
      setShowCreateModal(false);
      setNewName('');
      setNewSortOrder(0);
      void loadCategories();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to create category';
      setError(msg);
    }
  };

  const handleEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingCategory) return;
    try {
      setError(null);
      setSuccess(null);
      await apiClient.updateMenuCategory(
        editingCategory.id,
        {
          name: editName,
          sortOrder: editSortOrder,
          isActive: editIsActive,
        },
        staffSessionToken
      );
      setSuccess(`Category "${editName}" updated successfully`);
      setEditingCategory(null);
      void loadCategories();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to update category';
      setError(msg);
    }
  };

  const handleDelete = async (cat: AdminMenuCategoryItem) => {
    const confirmPrompt = window.confirm(
      `Are you sure you want to remove category "${cat.name}"?\n\nIf it contains menu items, it will be safely deactivated to preserve historical integrity.`
    );
    if (!confirmPrompt) return;

    try {
      setError(null);
      setSuccess(null);
      const res = (await apiClient.deleteMenuCategory(cat.id, staffSessionToken)) as { message?: string } | undefined;
      setSuccess(res?.message ?? `Category "${cat.name}" removed successfully`);
      void loadCategories();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to remove category';
      setError(msg);
    }
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px' }}>
        <div>
          <h1 style={{ fontSize: '24px', fontWeight: 'bold', color: '#0F172A', margin: '0 0 6px 0' }}>
            Menu Categories
          </h1>
          <p style={{ fontSize: '14px', color: '#64748B', margin: 0 }}>
            Organize dishes into structured sections (Starters, Mains, Desserts, Beverages) and set display hierarchy.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setNewName('');
            setNewSortOrder(categories.length);
            setShowCreateModal(true);
          }}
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
          + Add Category
        </button>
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
        <div style={{ padding: '32px', textAlign: 'center', color: '#64748B' }}>Loading categories...</div>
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
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Sort Order</th>
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Category Name</th>
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Items Count</th>
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Status</th>
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {categories.map((c) => {
                const sortOrder = c.sortOrder;
                const isActive = c.isActive;
                const itemCount = c.itemCount ?? c.item_count ?? 0;
                return (
                  <tr key={c.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                    <td style={{ padding: '12px 16px', color: '#64748B', fontFamily: 'monospace' }}>{sortOrder}</td>
                    <td style={{ padding: '12px 16px', fontWeight: '600', color: '#0F172A' }}>{c.name}</td>
                    <td style={{ padding: '12px 16px', color: '#64748B' }}>{String(itemCount)} items</td>
                    <td style={{ padding: '12px 16px' }}>
                      <span
                        style={{
                          padding: '3px 8px',
                          borderRadius: '4px',
                          fontSize: '11px',
                          fontWeight: '600',
                          backgroundColor: isActive ? '#DCFCE7' : '#F1F5F9',
                          color: isActive ? '#15803D' : '#64748B',
                        }}
                      >
                        {isActive ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td style={{ padding: '12px 16px', display: 'flex', gap: '8px' }}>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingCategory(c);
                          setEditName(c.name);
                          setEditSortOrder(sortOrder);
                          setEditIsActive(isActive);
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
                      <button
                        type="button"
                        onClick={() => { void handleDelete(c); }}
                        style={{
                          padding: '4px 10px',
                          backgroundColor: '#FEF2F2',
                          color: '#DC2626',
                          border: '1px solid #FECACA',
                          borderRadius: '4px',
                          fontSize: '12px',
                          cursor: 'pointer',
                        }}
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                );
              })}
              {categories.length === 0 && (
                <tr>
                  <td colSpan={5} style={{ padding: '24px', textAlign: 'center', color: '#64748B' }}>
                    No menu categories configured. Click &quot;+ Add Category&quot; to create one.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Create Modal */}
      {showCreateModal && (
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
              Create Menu Category
            </h3>
            <form onSubmit={(e) => { void handleCreate(e); }} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#334155', marginBottom: '4px' }}>
                  Category Name
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Starters & Appetizers"
                  value={newName}
                  onChange={(e) => { setNewName(e.target.value); }}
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
                  Display Sort Order
                </label>
                <input
                  type="number"
                  min={0}
                  value={newSortOrder}
                  onChange={(e) => { setNewSortOrder(parseInt(e.target.value, 10) || 0); }}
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
                  onClick={() => { setShowCreateModal(false); }}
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
                  Create Category
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Modal */}
      {editingCategory && (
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
              Edit Category
            </h3>
            <form onSubmit={(e) => { void handleEdit(e); }} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#334155', marginBottom: '4px' }}>
                  Category Name
                </label>
                <input
                  type="text"
                  required
                  value={editName}
                  onChange={(e) => { setEditName(e.target.value); }}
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
                  Display Sort Order
                </label>
                <input
                  type="number"
                  min={0}
                  value={editSortOrder}
                  onChange={(e) => { setEditSortOrder(parseInt(e.target.value, 10) || 0); }}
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
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <input
                  type="checkbox"
                  id="editIsActive"
                  checked={editIsActive}
                  onChange={(e) => { setEditIsActive(e.target.checked); }}
                />
                <label htmlFor="editIsActive" style={{ fontSize: '13px', color: '#334155' }}>
                  Active (visible on published menus)
                </label>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '8px' }}>
                <button
                  type="button"
                  onClick={() => { setEditingCategory(null); }}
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
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
