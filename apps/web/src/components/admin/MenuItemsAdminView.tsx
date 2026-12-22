'use client';

import { useState, useEffect, type FC, type FormEvent } from 'react';
import type { ApiClient } from '@asso/api-client';

export interface AdminCategoryItem {
  id: string;
  name: string;
}

export interface AdminMenuItem {
  id: string;
  categoryId: string;
  category_id?: string;
  name: string;
  description?: string | null;
  basePrice?: number;
  base_price_paise?: number;
  isVeg?: boolean;
  is_veg?: boolean;
  isActive?: boolean;
  is_active?: boolean;
}

export interface MenuItemsAdminViewProps {
  outletId: string;
  staffSessionToken: string;
  apiClient: ApiClient;
  userRole?: string;
}

export const MenuItemsAdminView: FC<MenuItemsAdminViewProps> = ({
  outletId,
  staffSessionToken,
  apiClient,
}) => {
  const [items, setItems] = useState<AdminMenuItem[]>([]);
  const [categories, setCategories] = useState<AdminCategoryItem[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Create state
  const [showCreateModal, setShowCreateModal] = useState<boolean>(false);
  const [newName, setNewName] = useState<string>('');
  const [newDescription, setNewDescription] = useState<string>('');
  const [newCategoryId, setNewCategoryId] = useState<string>('');
  const [newPriceRupees, setNewPriceRupees] = useState<string>('250.00');
  const [newIsVeg, setNewIsVeg] = useState<boolean>(true);

  // Edit state
  const [editingItem, setEditingItem] = useState<AdminMenuItem | null>(null);
  const [editName, setEditName] = useState<string>('');
  const [editDescription, setEditDescription] = useState<string>('');
  const [editCategoryId, setEditCategoryId] = useState<string>('');
  const [editIsVeg, setEditIsVeg] = useState<boolean>(true);
  const [editIsActive, setEditIsActive] = useState<boolean>(true);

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
      const [cats, itemList] = (await Promise.all([
        apiClient.listMenuCategories(staffSessionToken),
        apiClient.listMenuItemsAdmin(outletId, staffSessionToken),
      ])) as [AdminCategoryItem[], AdminMenuItem[]];
      setCategories(cats);
      setItems(itemList);
      if (cats.length > 0 && !newCategoryId) {
        const firstCat = cats[0];
        if (firstCat) {
          setNewCategoryId(firstCat.id);
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load menu items';
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, [outletId, staffSessionToken]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    try {
      setError(null);
      setSuccess(null);
      const paise = Math.round(parseFloat(newPriceRupees) * 100);
      if (isNaN(paise) || paise <= 0) {
        setError('Price must be a positive amount');
        return;
      }

      await apiClient.createMenuItem(
        {
          categoryId: newCategoryId,
          name: newName,
          description: newDescription,
          basePrice: paise,
          isVeg: newIsVeg,
          isActive: true,
        },
        staffSessionToken
      );

      setSuccess(`Menu item "${newName}" created successfully`);
      setShowCreateModal(false);
      setNewName('');
      setNewDescription('');
      setNewPriceRupees('250.00');
      void loadData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to create menu item';
      setError(msg);
    }
  };

  const handleEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingItem) return;
    try {
      setError(null);
      setSuccess(null);
      await apiClient.updateMenuItem(
        editingItem.id,
        {
          categoryId: editCategoryId,
          name: editName,
          description: editDescription,
          isVeg: editIsVeg,
          isActive: editIsActive,
        },
        staffSessionToken
      );
      setSuccess(`Menu item "${editName}" updated successfully`);
      setEditingItem(null);
      void loadData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to update menu item';
      setError(msg);
    }
  };

  const filteredItems = items.filter((item) => {
    const itemCatId = item.categoryId || item.category_id;
    const matchesCat = selectedCategory === 'all' || itemCatId === selectedCategory;
    const desc = item.description ?? '';
    const matchesSearch =
      !searchQuery ||
      item.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      desc.toLowerCase().includes(searchQuery.toLowerCase());
    return matchesCat && matchesSearch;
  });

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px' }}>
        <div>
          <h1 style={{ fontSize: '24px', fontWeight: 'bold', color: '#0F172A', margin: '0 0 6px 0' }}>
            Base Menu Items
          </h1>
          <p style={{ fontSize: '14px', color: '#64748B', margin: 0 }}>
            Master culinary catalog, descriptions, dietary classification, and base selling prices (integer paise).
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            const firstCat = categories[0];
            if (firstCat) setNewCategoryId(firstCat.id);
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
          + Add Menu Item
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

      {/* Filters Bar */}
      <div
        style={{
          display: 'flex',
          gap: '12px',
          alignItems: 'center',
          marginBottom: '20px',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ flex: '1', minWidth: '220px' }}>
          <input
            type="text"
            placeholder="Search items by name or description..."
            value={searchQuery}
            onChange={(e) => { setSearchQuery(e.target.value); }}
            style={{
              width: '100%',
              padding: '8px 12px',
              border: '1px solid #CBD5E1',
              borderRadius: '6px',
              fontSize: '13px',
              boxSizing: 'border-box',
            }}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <label style={{ fontSize: '13px', color: '#64748B', fontWeight: '500' }}>Category:</label>
          <select
            value={selectedCategory}
            onChange={(e) => { setSelectedCategory(e.target.value); }}
            style={{
              padding: '8px 12px',
              border: '1px solid #CBD5E1',
              borderRadius: '6px',
              fontSize: '13px',
              backgroundColor: '#FFFFFF',
            }}
          >
            <option value="all">All Categories ({String(items.length)})</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {loading ? (
        <div style={{ padding: '32px', textAlign: 'center', color: '#64748B' }}>Loading menu items...</div>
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
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Dietary</th>
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Item Name & Details</th>
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Category</th>
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Base Price</th>
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Status</th>
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredItems.map((item) => {
                const itemCatId = item.categoryId || item.category_id;
                const isVeg = item.isVeg ?? item.is_veg ?? true;
                const isActive = item.isActive ?? item.is_active ?? true;
                const baseP = item.basePrice ?? item.base_price_paise ?? 0;
                const cat = categories.find((c) => c.id === itemCatId);

                return (
                  <tr key={item.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                    <td style={{ padding: '12px 16px' }}>
                      <span
                        style={{
                          display: 'inline-block',
                          width: '12px',
                          height: '12px',
                          borderRadius: '2px',
                          border: `2px solid ${isVeg ? '#16A34A' : '#DC2626'}`,
                          position: 'relative',
                        }}
                      >
                        <span
                          style={{
                            display: 'block',
                            width: '6px',
                            height: '6px',
                            borderRadius: '50%',
                            backgroundColor: isVeg ? '#16A34A' : '#DC2626',
                            margin: '1px auto',
                          }}
                        />
                      </span>
                    </td>
                    <td style={{ padding: '12px 16px' }}>
                      <div style={{ fontWeight: '600', color: '#0F172A' }}>{item.name}</div>
                      {item.description && (
                        <div style={{ fontSize: '12px', color: '#64748B', marginTop: '2px' }}>{item.description}</div>
                      )}
                    </td>
                    <td style={{ padding: '12px 16px', color: '#475569' }}>
                      {cat?.name ?? '—'}
                    </td>
                    <td style={{ padding: '12px 16px', fontWeight: '600', color: '#0F172A', fontFamily: 'monospace' }}>
                      {formatINR(baseP)}
                    </td>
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
                    <td style={{ padding: '12px 16px' }}>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingItem(item);
                          setEditName(item.name);
                          setEditDescription(item.description ?? '');
                          setEditCategoryId(itemCatId ?? '');
                          setEditIsVeg(isVeg);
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
                    </td>
                  </tr>
                );
              })}
              {filteredItems.length === 0 && (
                <tr>
                  <td colSpan={6} style={{ padding: '24px', textAlign: 'center', color: '#64748B' }}>
                    No menu items found matching filter criteria.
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
              maxWidth: '480px',
              width: '100%',
              padding: '24px',
              boxShadow: '0 10px 25px rgba(0,0,0,0.15)',
            }}
          >
            <h3 style={{ fontSize: '18px', fontWeight: 'bold', color: '#0F172A', margin: '0 0 16px 0' }}>
              Create Base Menu Item
            </h3>
            <form onSubmit={(e) => { void handleCreate(e); }} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#334155', marginBottom: '4px' }}>
                  Category
                </label>
                <select
                  required
                  value={newCategoryId}
                  onChange={(e) => { setNewCategoryId(e.target.value); }}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    border: '1px solid #CBD5E1',
                    borderRadius: '6px',
                    fontSize: '14px',
                    boxSizing: 'border-box',
                  }}
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#334155', marginBottom: '4px' }}>
                  Item Name
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Paneer Butter Masala"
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
                  Description
                </label>
                <textarea
                  rows={2}
                  placeholder="Culinary description, spices, allergens..."
                  value={newDescription}
                  onChange={(e) => { setNewDescription(e.target.value); }}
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
                  Base Master Price (₹ INR)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={newPriceRupees}
                  onChange={(e) => { setNewPriceRupees(e.target.value); }}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    border: '1px solid #CBD5E1',
                    borderRadius: '6px',
                    fontSize: '14px',
                    boxSizing: 'border-box',
                  }}
                />
                <span style={{ fontSize: '11px', color: '#64748B' }}>
                  Stored in backend as integer paise ({String(Math.round(parseFloat(newPriceRupees || '0') * 100))} paise)
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <input
                  type="checkbox"
                  id="newIsVeg"
                  checked={newIsVeg}
                  onChange={(e) => { setNewIsVeg(e.target.checked); }}
                />
                <label htmlFor="newIsVeg" style={{ fontSize: '13px', color: '#334155' }}>
                  Vegetarian Dish
                </label>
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
                  Create Item
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Modal */}
      {editingItem && (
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
              Edit Menu Item
            </h3>
            <form onSubmit={(e) => { void handleEdit(e); }} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#334155', marginBottom: '4px' }}>
                  Category
                </label>
                <select
                  required
                  value={editCategoryId}
                  onChange={(e) => { setEditCategoryId(e.target.value); }}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    border: '1px solid #CBD5E1',
                    borderRadius: '6px',
                    fontSize: '14px',
                    boxSizing: 'border-box',
                  }}
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#334155', marginBottom: '4px' }}>
                  Item Name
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
                  Description
                </label>
                <textarea
                  rows={2}
                  value={editDescription}
                  onChange={(e) => { setEditDescription(e.target.value); }}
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
              <div style={{ display: 'flex', gap: '16px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <input
                    type="checkbox"
                    id="editIsVeg"
                    checked={editIsVeg}
                    onChange={(e) => { setEditIsVeg(e.target.checked); }}
                  />
                  <label htmlFor="editIsVeg" style={{ fontSize: '13px', color: '#334155' }}>
                    Vegetarian
                  </label>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <input
                    type="checkbox"
                    id="editIsActive"
                    checked={editIsActive}
                    onChange={(e) => { setEditIsActive(e.target.checked); }}
                  />
                  <label htmlFor="editIsActive" style={{ fontSize: '13px', color: '#334155' }}>
                    Active
                  </label>
                </div>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '8px' }}>
                <button
                  type="button"
                  onClick={() => { setEditingItem(null); }}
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
