'use client';

/**
 * apps/web/src/context/CartContext.tsx
 *
 * Scoped customer cart state management with strict integer paise arithmetic
 * and sessionStorage persistence keyed per QR table session.
 * Authority: Task 1.2 Phase 3 §7, AGENTS.md §4 (Integer Paise Only)
 */

import type { PublishedMenuItem } from '@asso/api-client';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

import {
  calculateCartTotalsPaise,
  type CartItemEntry,
  type CartModifierSelection,
  type CartTotalsPaise,
  type SelectedModifierOptionEntry,
} from '../lib/customer-money';

interface PersistedCartPayload {
  items: CartItemEntry[];
  customerNotes: string;
}

export interface AddToCartInput {
  item: PublishedMenuItem;
  quantity: number;
  modifiers?: CartModifierSelection[];
  selectedModifiers?: SelectedModifierOptionEntry[];
  notes?: string;
}

interface CartContextValue {
  sessionScopeKey: string;
  items: CartItemEntry[];
  customerNotes: string;
  totals: CartTotalsPaise;
  setSessionScope: (scopeKey: string) => void;
  addItem: (input: AddToCartInput) => void;
  replaceCartItem: (oldCartKey: string, input: AddToCartInput) => void;
  removeItem: (cartKey: string) => void;
  updateQuantity: (cartKey: string, nextQuantity: number) => void;
  updateItemNotes: (cartKey: string, notes: string) => void;
  setCustomerNotes: (notes: string) => void;
  clearCart: () => void;
  getItemTotalQuantity: (itemId: string) => number;
}

const CART_STORAGE_PREFIX = 'asso_customer_cart:';

function buildCartKey(
  itemId: string,
  modifiers: CartModifierSelection[],
  selectedModifiers: SelectedModifierOptionEntry[],
  notes: string,
): string {
  const structKey = selectedModifiers
    .map((m) => `${m.modifier_group_id}:${m.option_id}x${String(m.quantity)}`)
    .sort()
    .join(',');
  const legacyKey = modifiers
    .map((m) => m.id)
    .sort()
    .join(',');
  return `${itemId}::${structKey || legacyKey}::${notes.trim().toLowerCase()}`;
}

function readPersistedCart(scopeKey: string): PersistedCartPayload {
  if (typeof window === 'undefined' || !scopeKey) {
    return { items: [], customerNotes: '' };
  }
  try {
    const raw = window.sessionStorage.getItem(`${CART_STORAGE_PREFIX}${scopeKey}`);
    if (!raw) return { items: [], customerNotes: '' };
    const parsed = JSON.parse(raw) as Partial<PersistedCartPayload>;
    return {
      items: Array.isArray(parsed.items) ? parsed.items : [],
      customerNotes: typeof parsed.customerNotes === 'string' ? parsed.customerNotes : '',
    };
  } catch {
    return { items: [], customerNotes: '' };
  }
}

function writePersistedCart(scopeKey: string, payload: PersistedCartPayload): void {
  if (typeof window === 'undefined' || !scopeKey) return;
  try {
    window.sessionStorage.setItem(`${CART_STORAGE_PREFIX}${scopeKey}`, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors gracefully
  }
}

const CartContext = createContext<CartContextValue | null>(null);

export function CartProvider({ children }: { children: ReactNode }) {
  const [sessionScopeKey, setSessionScopeKey] = useState<string>('default');
  const [items, setItems] = useState<CartItemEntry[]>([]);
  const [customerNotes, setCustomerNotesState] = useState<string>('');

  const setSessionScope = useCallback((scopeKey: string) => {
    const normalized = scopeKey.trim() || 'default';
    setSessionScopeKey((prev) => {
      if (prev === normalized) return prev;
      const loaded = readPersistedCart(normalized);
      setItems(loaded.items);
      setCustomerNotesState(loaded.customerNotes);
      return normalized;
    });
  }, []);

  useEffect(() => {
    const loaded = readPersistedCart(sessionScopeKey);
    setItems(loaded.items);
    setCustomerNotesState(loaded.customerNotes);
  }, [sessionScopeKey]);

  const persist = useCallback(
    (nextItems: CartItemEntry[], nextNotes: string) => {
      writePersistedCart(sessionScopeKey, { items: nextItems, customerNotes: nextNotes });
    },
    [sessionScopeKey],
  );

  const addItem = useCallback(
    ({ item, quantity, modifiers = [], selectedModifiers = [], notes = '' }: AddToCartInput) => {
      if (!item.is_available) {
        throw new Error(`Item "${item.name}" is currently unavailable and cannot be added to the cart.`);
      }
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
        throw new Error('Quantity must be an integer between 1 and 99.');
      }

      const trimmedNotes = notes.trim();
      const cartKey = buildCartKey(item.id, modifiers, selectedModifiers, trimmedNotes);

      setItems((prev) => {
        const existingIdx = prev.findIndex((entry) => entry.cartKey === cartKey);
        let next: CartItemEntry[];
        if (existingIdx >= 0) {
          next = prev.map((entry, idx) =>
            idx === existingIdx
              ? { ...entry, quantity: Math.min(99, entry.quantity + quantity) }
              : entry,
          );
        } else {
          const entry: CartItemEntry = {
            cartKey,
            item_id: item.id,
            name: item.name,
            base_price_paise: item.base_price_paise,
            quantity,
            modifiers,
            ...(selectedModifiers.length > 0 ? { selectedModifiers } : {}),
            notes: trimmedNotes,
            ...(item.is_veg !== undefined ? { is_veg: item.is_veg } : {}),
          };
          next = [...prev, entry];
        }
        persist(next, customerNotes);
        return next;
      });
    },
    [customerNotes, persist],
  );

  const replaceCartItem = useCallback(
    (
      oldCartKey: string,
      { item, quantity, modifiers = [], selectedModifiers = [], notes = '' }: AddToCartInput,
    ) => {
      if (!item.is_available) {
        throw new Error(`Item "${item.name}" is currently unavailable.`);
      }
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
        throw new Error('Quantity must be an integer between 1 and 99.');
      }
      const trimmedNotes = notes.trim();
      const newCartKey = buildCartKey(item.id, modifiers, selectedModifiers, trimmedNotes);
      setItems((prev) => {
        const replacement: CartItemEntry = {
          cartKey: newCartKey,
          item_id: item.id,
          name: item.name,
          base_price_paise: item.base_price_paise,
          quantity,
          modifiers,
          ...(selectedModifiers.length > 0 ? { selectedModifiers } : {}),
          notes: trimmedNotes,
          ...(item.is_veg !== undefined ? { is_veg: item.is_veg } : {}),
        };
        const next: CartItemEntry[] = [];
        let merged = false;
        for (const entry of prev) {
          if (entry.cartKey === oldCartKey) {
            if (!merged) {
              const dupIdx = next.findIndex((e) => e.cartKey === newCartKey);
              if (dupIdx >= 0) {
                const existing = next[dupIdx]!;
                next[dupIdx] = {
                  ...existing,
                  quantity: Math.min(99, existing.quantity + replacement.quantity),
                };
              } else {
                next.push(replacement);
              }
              merged = true;
            }
          } else if (entry.cartKey === newCartKey && merged) {
            const idx = next.findIndex((e) => e.cartKey === newCartKey);
            if (idx >= 0) {
              const existing = next[idx]!;
              next[idx] = {
                ...existing,
                quantity: Math.min(99, existing.quantity + entry.quantity),
              };
            }
          } else {
            next.push(entry);
          }
        }
        if (!merged) next.push(replacement);
        persist(next, customerNotes);
        return next;
      });
    },
    [customerNotes, persist],
  );

  const removeItem = useCallback(
    (cartKey: string) => {
      setItems((prev) => {
        const next = prev.filter((entry) => entry.cartKey !== cartKey);
        persist(next, customerNotes);
        return next;
      });
    },
    [customerNotes, persist],
  );

  const updateQuantity = useCallback(
    (cartKey: string, nextQuantity: number) => {
      if (!Number.isInteger(nextQuantity)) return;
      setItems((prev) => {
        const next =
          nextQuantity <= 0
            ? prev.filter((entry) => entry.cartKey !== cartKey)
            : prev.map((entry) =>
                entry.cartKey === cartKey
                  ? { ...entry, quantity: Math.min(99, nextQuantity) }
                  : entry,
              );
        persist(next, customerNotes);
        return next;
      });
    },
    [customerNotes, persist],
  );

  const updateItemNotes = useCallback(
    (cartKey: string, notes: string) => {
      setItems((prev) => {
        const next = prev.map((entry) =>
          entry.cartKey === cartKey ? { ...entry, notes: notes.slice(0, 200) } : entry,
        );
        persist(next, customerNotes);
        return next;
      });
    },
    [customerNotes, persist],
  );

  const setCustomerNotes = useCallback(
    (notes: string) => {
      const clamped = notes.slice(0, 500);
      setCustomerNotesState(clamped);
      persist(items, clamped);
    },
    [items, persist],
  );

  const clearCart = useCallback(() => {
    setItems([]);
    setCustomerNotesState('');
    persist([], '');
  }, [persist]);

  const getItemTotalQuantity = useCallback(
    (itemId: string): number => {
      let total = 0;
      for (const entry of items) {
        if (entry.item_id === itemId) {
          total += entry.quantity;
        }
      }
      return total;
    },
    [items],
  );

  const totals = useMemo<CartTotalsPaise>(() => calculateCartTotalsPaise(items), [items]);

  const value = useMemo<CartContextValue>(
    () => ({
      sessionScopeKey,
      items,
      customerNotes,
      totals,
      setSessionScope,
      addItem,
      replaceCartItem,
      removeItem,
      updateQuantity,
      updateItemNotes,
      setCustomerNotes,
      clearCart,
      getItemTotalQuantity,
    }),
    [
      sessionScopeKey,
      items,
      customerNotes,
      totals,
      setSessionScope,
      addItem,
      replaceCartItem,
      removeItem,
      updateQuantity,
      updateItemNotes,
      setCustomerNotes,
      clearCart,
      getItemTotalQuantity,
    ],
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartContextValue {
  const ctx = useContext(CartContext);
  if (!ctx) {
    throw new Error('useCart must be used within a CartProvider');
  }
  return ctx;
}
