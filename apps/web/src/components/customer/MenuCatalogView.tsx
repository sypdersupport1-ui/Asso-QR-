'use client';

/**
 * apps/web/src/components/customer/MenuCatalogView.tsx
 *
 * Mobile-first Customer Menu Browser with search, dietary filters, category navigation,
 * item customization modal, and floating cart bar.
 * Authority: Task 1.2 Phase 3 §5, §6, §7, §10, AGENTS.md §2.1, §4
 */

import type { PublishedMenuItem, PublishedMenuResponse } from '@asso/api-client';
import { useCallback, useEffect, useMemo, useState, type FC } from 'react';

import { useCart } from '../../context/CartContext';
import { useCustomerSession } from '../../context/CustomerSessionContext';
import {
  filterMenuCategories,
  formatPaiseINR,
  type CartItemEntry,
  type DietaryFilter,
} from '../../lib/customer-money';

import { CartDrawer } from './CartDrawer';
import { ItemCustomizationModal } from './ItemCustomizationModal';
import { TrackOrderModal } from './TrackOrderModal';

export interface MenuCatalogViewProps {
  token: string;
  universalMode?: boolean;
  onChangeDestination?: () => void;
  onSessionExpired?: () => void;
}

export const MenuCatalogView: FC<MenuCatalogViewProps> = ({
  token,
  universalMode = false,
  onChangeDestination,
  onSessionExpired,
}) => {
  const { apiClient, session, resolveQrSession, recoverUniversalSession } = useCustomerSession();
  const { addItem, replaceCartItem, totals, setSessionScope, getItemTotalQuantity } = useCart();

  const [menu, setMenu] = useState<PublishedMenuResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [dietaryFilter, setDietaryFilter] = useState<DietaryFilter>('ALL');
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);

  const [customizingItem, setCustomizingItem] = useState<PublishedMenuItem | null>(null);
  const [editingCartEntry, setEditingCartEntry] = useState<CartItemEntry | null>(null);
  const [cartOpen, setCartOpen] = useState<boolean>(false);
  const [trackModalOpen, setTrackModalOpen] = useState<boolean>(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
  }, []);

  useEffect(() => {
    if (!toastMessage) return;
    const t = setTimeout(() => {
      setToastMessage(null);
    }, 2200);
    return () => {
      clearTimeout(t);
    };
  }, [toastMessage]);

  const loadContextAndMenu = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      let activeSession = session;
      if (universalMode) {
        if (!activeSession || activeSession.qrToken !== 'universal-cinema') {
          activeSession = await recoverUniversalSession();
        }
        if (!activeSession || !activeSession.cinemaDestination) {
          onSessionExpired?.();
          return;
        }
        const scopeKey = `universal-cinema:${activeSession.context.outlet.id}:${activeSession.cinemaDestination.screenId}:${activeSession.cinemaDestination.seatNumber}`;
        setSessionScope(scopeKey);
        const published = await apiClient.getPublishedMenu(
          undefined,
          activeSession.context.outlet.id,
        );
        setMenu(published);
      } else {
        activeSession =
          session?.qrToken === token ? session : await resolveQrSession(token);
        setSessionScope(token);
        const published = await apiClient.getPublishedMenu(
          undefined,
          activeSession.context.outlet.id,
        );
        setMenu(published);
      }
    } catch (err: unknown) {
      const statusCode = (err as any)?.statusCode;
      if (universalMode && (statusCode === 401 || statusCode === 404)) {
        onSessionExpired?.();
        return;
      }
      const msg = err instanceof Error ? err.message : 'Unable to load the restaurant menu.';
      setErrorMsg(msg);
    } finally {
      setLoading(false);
    }
  }, [
    apiClient,
    onSessionExpired,
    recoverUniversalSession,
    resolveQrSession,
    session,
    setSessionScope,
    token,
    universalMode,
  ]);

  useEffect(() => {
    void loadContextAndMenu();
  }, [loadContextAndMenu]);

  const sortedCategories = useMemo(() => {
    if (!menu) return [];
    return [...menu.categories].sort((a, b) => a.display_order - b.display_order);
  }, [menu]);

  const filteredCategories = useMemo(
    () => filterMenuCategories(sortedCategories, searchQuery, dietaryFilter, selectedCategoryId),
    [sortedCategories, searchQuery, dietaryFilter, selectedCategoryId],
  );

  const handleQuickAdd = (item: PublishedMenuItem) => {
    if (!item.is_available) return;
    if (
      (item.modifier_groups && item.modifier_groups.length > 0) ||
      (item.modifiers && item.modifiers.length > 0)
    ) {
      setEditingCartEntry(null);
      setCustomizingItem(item);
      return;
    }
    addItem({ item, quantity: 1 });
    showToast(`Added ${item.name} to cart`);
  };

  const findMenuItemById = (itemId: string): PublishedMenuItem | null => {
    for (const cat of sortedCategories) {
      const found = cat.items.find((i) => i.id === itemId);
      if (found) return found;
    }
    return null;
  };

  if (loading) {
    return (
      <div style={{ maxWidth: '920px', margin: '0 auto', padding: '20px 16px 100px' }}>
        <div
          style={{
            height: '84px',
            borderRadius: '16px',
            backgroundColor: '#E2E8F0',
            marginBottom: '16px',
          }}
        />
        <div
          style={{
            height: '44px',
            borderRadius: '12px',
            backgroundColor: '#E2E8F0',
            marginBottom: '16px',
          }}
        />
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
            gap: '14px',
          }}
        >
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <div
              key={n}
              style={{
                height: '132px',
                borderRadius: '16px',
                backgroundColor: '#FFFFFF',
                border: '1px solid #E2E8F0',
                padding: '16px',
              }}
            >
              <div style={{ height: '16px', width: '60%', backgroundColor: '#F1F5F9', borderRadius: '6px', marginBottom: '10px' }} />
              <div style={{ height: '12px', width: '90%', backgroundColor: '#F1F5F9', borderRadius: '6px', marginBottom: '8px' }} />
              <div style={{ height: '14px', width: '35%', backgroundColor: '#F1F5F9', borderRadius: '6px' }} />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (errorMsg || !menu) {
    return (
      <div style={{ maxWidth: '480px', margin: '56px auto', padding: '0 20px' }}>
        <div
          role="alert"
          style={{
            backgroundColor: '#FFFFFF',
            borderRadius: '18px',
            padding: '28px 24px',
            border: '1px solid #FECACA',
            textAlign: 'center',
            boxShadow: '0 8px 24px rgba(15, 23, 42, 0.06)',
          }}
        >
          <h1 style={{ fontSize: '20px', fontWeight: 700, color: '#991B1B', margin: '0 0 8px 0' }}>
            Unable to Load Menu
          </h1>
          <p style={{ fontSize: '14px', color: '#475569', margin: '0 0 20px 0' }}>
            {errorMsg ?? 'Please check your QR code or try again.'}
          </p>
          <button
            type="button"
            onClick={() => {
              void loadContextAndMenu();
            }}
            style={{
              padding: '12px 24px',
              borderRadius: '12px',
              border: 'none',
              backgroundColor: '#0F172A',
              color: '#FFFFFF',
              fontSize: '14px',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            Retry Loading Menu
          </button>
        </div>
      </div>
    );
  }

  const cinemaDest = session?.cinemaDestination;
  const businessName = session?.context.business.name ?? 'Restaurant Menu';
  const outletName = session?.context.outlet.name ?? '';
  const tableLabel = session?.context.service_context.label ?? '';
  const serviceType = session?.context.service_context.type ?? '';

  return (
    <div style={{ maxWidth: '960px', margin: '0 auto', paddingBottom: totals.itemCount > 0 ? '110px' : '40px' }}>
      {/* Sticky Header */}
      <header
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 30,
          backgroundColor: 'rgba(255, 255, 255, 0.96)',
          backdropFilter: 'blur(8px)',
          borderBottom: '1px solid #E2E8F0',
          padding: '14px 16px 12px',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: '12px',
            flexWrap: 'wrap',
          }}
        >
          <div>
            <h1 style={{ fontSize: '20px', fontWeight: 800, margin: 0, color: '#0F172A' }}>
              {businessName}
            </h1>
            <p style={{ fontSize: '12px', color: '#64748B', margin: '3px 0 0 0' }}>
              {outletName}
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <button
              type="button"
              data-testid="header-track-order-btn"
              onClick={() => {
                setTrackModalOpen(true);
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '6px 12px',
                borderRadius: '999px',
                backgroundColor: '#0F172A',
                color: '#FFFFFF',
                fontSize: '12px',
                fontWeight: 700,
                border: 'none',
                cursor: 'pointer',
                boxShadow: '0 2px 6px rgba(15, 23, 42, 0.12)',
              }}
            >
              <span>📍</span>
              <span>Track My Order</span>
            </button>

            {cinemaDest ? (
              <div
                data-testid="cinema-destination-banner"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '8px',
                  padding: '6px 12px',
                  borderRadius: '999px',
                  backgroundColor: '#EEF2FF',
                  border: '1px solid #A5B4FC',
                  color: '#3730A3',
                  fontSize: '12px',
                  fontWeight: 700,
                }}
              >
                <span>🎬 {cinemaDest.screenLabel} • Seat {cinemaDest.seatNumber}</span>
                {onChangeDestination && (
                  <button
                    type="button"
                    data-testid="change-cinema-seat-btn"
                    onClick={onChangeDestination}
                    style={{
                      border: 'none',
                      backgroundColor: '#4338CA',
                      color: '#FFFFFF',
                      borderRadius: '999px',
                      padding: '2px 8px',
                      fontSize: '11px',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Change
                  </button>
                )}
              </div>
            ) : (
              tableLabel && (
                <div
                  data-testid="table-context-pill"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '6px 12px',
                    borderRadius: '999px',
                    backgroundColor: '#FFF7ED',
                    border: '1px solid #FDBA74',
                    color: '#C2410C',
                    fontSize: '12px',
                    fontWeight: 700,
                  }}
                >
                  <span>{tableLabel}</span>
                  {serviceType && <span>• {serviceType}</span>}
                </div>
              )
            )}
          </div>
        </div>

        {/* Search & Dietary Filters */}
        <div
          style={{
            display: 'flex',
            gap: '10px',
            marginTop: '12px',
            flexWrap: 'wrap',
            alignItems: 'center',
          }}
        >
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
            }}
            placeholder="Search dishes, curries, biryanis..."
            aria-label="Search menu items"
            data-testid="menu-search-input"
            style={{
              flex: '1 1 220px',
              height: '40px',
              padding: '0 14px',
              borderRadius: '12px',
              border: '1px solid #CBD5E1',
              backgroundColor: '#F8FAFC',
              fontSize: '14px',
              color: '#0F172A',
            }}
          />

          <div
            role="group"
            aria-label="Dietary filter"
            style={{ display: 'inline-flex', gap: '6px' }}
          >
            {(
              [
                { id: 'ALL', label: 'All' },
                { id: 'VEG', label: '● Veg' },
                { id: 'NON_VEG', label: '● Non-Veg' },
              ] as const
            ).map((opt) => {
              const active = dietaryFilter === opt.id;
              const accent =
                opt.id === 'VEG' ? '#059669' : opt.id === 'NON_VEG' ? '#DC2626' : '#0F172A';
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`dietary-filter-${opt.id.toLowerCase()}`}
                  onClick={() => {
                    setDietaryFilter(opt.id);
                  }}
                  style={{
                    height: '38px',
                    padding: '0 12px',
                    borderRadius: '10px',
                    border: `1.5px solid ${active ? accent : '#CBD5E1'}`,
                    backgroundColor: active ? accent : '#FFFFFF',
                    color: active ? '#FFFFFF' : accent,
                    fontSize: '13px',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Category Pills */}
        <nav
          aria-label="Menu categories"
          style={{
            display: 'flex',
            gap: '8px',
            overflowX: 'auto',
            marginTop: '12px',
            paddingBottom: '2px',
          }}
        >
          <button
            type="button"
            data-testid="category-pill-all"
            onClick={() => {
              setSelectedCategoryId(null);
            }}
            style={{
              flexShrink: 0,
              padding: '7px 14px',
              borderRadius: '999px',
              border: 'none',
              backgroundColor: selectedCategoryId === null ? '#0F172A' : '#F1F5F9',
              color: selectedCategoryId === null ? '#FFFFFF' : '#334155',
              fontSize: '13px',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            All Categories
          </button>
          {sortedCategories.map((cat) => {
            const active = selectedCategoryId === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                data-testid={`category-pill-${cat.id}`}
                onClick={() => {
                  setSelectedCategoryId(cat.id);
                }}
                style={{
                  flexShrink: 0,
                  padding: '7px 14px',
                  borderRadius: '999px',
                  border: 'none',
                  backgroundColor: active ? '#EA580C' : '#F1F5F9',
                  color: active ? '#FFFFFF' : '#334155',
                  fontSize: '13px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {cat.name}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Menu Grid */}
      <div style={{ padding: '18px 16px' }}>
        {filteredCategories.length === 0 ? (
          <div
            data-testid="menu-empty-state"
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '18px',
              border: '1px solid #E2E8F0',
              padding: '44px 20px',
              textAlign: 'center',
              color: '#64748B',
            }}
          >
            <div style={{ fontSize: '32px', marginBottom: '10px' }}>🔍</div>
            <p style={{ fontSize: '16px', fontWeight: 700, color: '#334155', margin: '0 0 6px 0' }}>
              No matching dishes found
            </p>
            <p style={{ fontSize: '13px', margin: '0 0 16px 0' }}>
              Try clearing your search or switching dietary/category filters.
            </p>
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setDietaryFilter('ALL');
                setSelectedCategoryId(null);
              }}
              style={{
                padding: '10px 18px',
                borderRadius: '10px',
                border: '1px solid #CBD5E1',
                backgroundColor: '#F8FAFC',
                color: '#0F172A',
                fontSize: '13px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Reset Filters
            </button>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '28px' }}>
            {filteredCategories.map((category) => (
              <section key={category.id} aria-labelledby={`cat-heading-${category.id}`}>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'baseline',
                    marginBottom: '12px',
                  }}
                >
                  <h2
                    id={`cat-heading-${category.id}`}
                    style={{ fontSize: '18px', fontWeight: 800, color: '#0F172A', margin: 0 }}
                  >
                    {category.name}
                  </h2>
                  <span style={{ fontSize: '12px', color: '#64748B', fontWeight: 600 }}>
                    {category.items.length} {category.items.length === 1 ? 'item' : 'items'}
                  </span>
                </div>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))',
                    gap: '14px',
                  }}
                >
                  {category.items.map((item) => {
                    const inCartQty = getItemTotalQuantity(item.id);
                    const hasModifiers = Boolean(
                      (item.modifier_groups && item.modifier_groups.length > 0) ||
                        (item.modifiers && item.modifiers.length > 0),
                    );

                    return (
                      <article
                        key={item.id}
                        data-testid={`menu-item-${item.id}`}
                        style={{
                          backgroundColor: '#FFFFFF',
                          borderRadius: '16px',
                          border: `1px solid ${inCartQty > 0 ? '#FDBA74' : '#E2E8F0'}`,
                          padding: '16px',
                          display: 'flex',
                          flexDirection: 'column',
                          justifyContent: 'space-between',
                          gap: '12px',
                          opacity: item.is_available ? 1 : 0.68,
                          boxShadow: '0 2px 8px rgba(15, 23, 42, 0.04)',
                        }}
                      >
                        <div>
                          <div
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: '8px',
                              marginBottom: '6px',
                            }}
                          >
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                              {item.is_veg !== undefined && (
                                <span
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '4px',
                                    fontSize: '11px',
                                    fontWeight: 700,
                                    color: item.is_veg ? '#047857' : '#B91C1C',
                                  }}
                                >
                                  <span
                                    style={{
                                      width: '8px',
                                      height: '8px',
                                      borderRadius: '50%',
                                      backgroundColor: item.is_veg ? '#059669' : '#DC2626',
                                    }}
                                  />
                                  {item.is_veg ? 'Veg' : 'Non-Veg'}
                                </span>
                              )}
                              {hasModifiers && (
                                <span
                                  style={{
                                    fontSize: '11px',
                                    color: '#EA580C',
                                    backgroundColor: '#FFF7ED',
                                    padding: '2px 7px',
                                    borderRadius: '6px',
                                    fontWeight: 600,
                                  }}
                                >
                                  Customizable
                                </span>
                              )}
                            </div>

                            <span
                              style={{
                                fontSize: '11px',
                                fontWeight: 700,
                                padding: '2px 8px',
                                borderRadius: '6px',
                                backgroundColor: item.is_available ? '#ECFDF5' : '#F1F5F9',
                                color: item.is_available ? '#047857' : '#64748B',
                              }}
                            >
                              {item.is_available ? 'Available' : 'Sold Out'}
                            </span>
                          </div>

                          <h3
                            style={{
                              fontSize: '16px',
                              fontWeight: 700,
                              color: '#0F172A',
                              margin: '0 0 4px 0',
                            }}
                          >
                            {item.name}
                          </h3>

                          {item.description && (
                            <p
                              style={{
                                fontSize: '13px',
                                color: '#64748B',
                                lineHeight: 1.45,
                                margin: 0,
                              }}
                            >
                              {item.description}
                            </p>
                          )}
                        </div>

                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            paddingTop: '10px',
                            borderTop: '1px solid #F1F5F9',
                          }}
                        >
                          <span style={{ fontSize: '16px', fontWeight: 800, color: '#0F172A' }}>
                            {formatPaiseINR(item.base_price_paise)}
                          </span>

                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                            {item.is_available && (
                              <button
                                type="button"
                                data-testid={`customize-item-${item.id}`}
                                onClick={() => {
                                  setCustomizingItem(item);
                                }}
                                style={{
                                  padding: '8px 11px',
                                  borderRadius: '10px',
                                  border: '1px solid #CBD5E1',
                                  backgroundColor: '#FFFFFF',
                                  color: '#334155',
                                  fontSize: '12px',
                                  fontWeight: 600,
                                  cursor: 'pointer',
                                }}
                              >
                                Details
                              </button>
                            )}

                            <button
                              type="button"
                              data-testid={`add-item-${item.id}`}
                              disabled={!item.is_available}
                              onClick={() => {
                                handleQuickAdd(item);
                              }}
                              style={{
                                padding: '8px 16px',
                                borderRadius: '10px',
                                border: 'none',
                                backgroundColor: item.is_available ? '#EA580C' : '#E2E8F0',
                                color: item.is_available ? '#FFFFFF' : '#64748B',
                                fontSize: '13px',
                                fontWeight: 700,
                                cursor: item.is_available ? 'pointer' : 'not-allowed',
                              }}
                            >
                              {!item.is_available
                                ? 'Unavailable'
                                : inCartQty > 0
                                  ? `Add (${String(inCartQty)})`
                                  : '+ Add'}
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>

      {/* Toast confirmation */}
      {toastMessage && (
        <div
          role="status"
          style={{
            position: 'fixed',
            bottom: totals.itemCount > 0 ? '86px' : '24px',
            left: '50%',
            transform: 'translateX(-50%)',
            backgroundColor: '#0F172A',
            color: '#FFFFFF',
            padding: '10px 18px',
            borderRadius: '999px',
            fontSize: '13px',
            fontWeight: 600,
            boxShadow: '0 8px 24px rgba(15, 23, 42, 0.25)',
            zIndex: 50,
            whiteSpace: 'nowrap',
          }}
        >
          {toastMessage}
        </div>
      )}

      {/* Floating Bottom Cart Bar */}
      {totals.itemCount > 0 && (
        <div
          style={{
            position: 'fixed',
            bottom: '16px',
            left: '16px',
            right: '16px',
            maxWidth: '540px',
            margin: '0 auto',
            zIndex: 45,
          }}
        >
          <button
            type="button"
            data-testid="floating-cart-bar"
            onClick={() => {
              setCartOpen(true);
            }}
            style={{
              width: '100%',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '14px 20px',
              borderRadius: '16px',
              border: 'none',
              backgroundColor: '#0F172A',
              color: '#FFFFFF',
              boxShadow: '0 14px 32px rgba(15, 23, 42, 0.32)',
              cursor: 'pointer',
            }}
          >
            <div style={{ textAlign: 'left' }}>
              <div style={{ fontSize: '12px', color: '#94A3B8', fontWeight: 600 }}>
                {totals.itemCount} {totals.itemCount === 1 ? 'ITEM' : 'ITEMS'} IN CART
              </div>
              <div style={{ fontSize: '17px', fontWeight: 800 }}>
                {formatPaiseINR(totals.totalPaise)}
              </div>
            </div>
            <span
              style={{
                backgroundColor: '#EA580C',
                color: '#FFFFFF',
                padding: '8px 16px',
                borderRadius: '10px',
                fontSize: '14px',
                fontWeight: 700,
              }}
            >
              View Cart →
            </span>
          </button>
        </div>
      )}

      {/* Item Customization Modal */}
      {customizingItem && (
        <ItemCustomizationModal
          item={customizingItem}
          {...(editingCartEntry
            ? {
                initialQuantity: editingCartEntry.quantity,
                initialNotes: editingCartEntry.notes,
                ...(editingCartEntry.selectedModifiers
                  ? { initialSelectedModifiers: editingCartEntry.selectedModifiers }
                  : {}),
                submitLabel: 'Update Cart Item',
              }
            : {})}
          onClose={() => {
            setCustomizingItem(null);
            setEditingCartEntry(null);
          }}
          onAddToCart={(selection) => {
            if (editingCartEntry) {
              replaceCartItem(editingCartEntry.cartKey, selection);
              showToast(`Updated ${selection.item.name} in cart`);
              setEditingCartEntry(null);
              setCartOpen(true);
            } else {
              addItem(selection);
              showToast(`Added ${String(selection.quantity)} × ${selection.item.name}`);
            }
          }}
        />
      )}

      {/* Cart Drawer */}
      <CartDrawer
        open={cartOpen}
        onClose={() => {
          setCartOpen(false);
        }}
        qrToken={token}
        onEditItem={(entry) => {
          const found = findMenuItemById(entry.item_id);
          if (found) {
            setCartOpen(false);
            setEditingCartEntry(entry);
            setCustomizingItem(found);
          }
        }}
      />

      {/* Track My Order Modal */}
      <TrackOrderModal
        open={trackModalOpen}
        onClose={() => {
          setTrackModalOpen(false);
        }}
        currentQrToken={token}
      />
    </div>
  );
};
