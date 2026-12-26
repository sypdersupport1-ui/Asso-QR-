/**
 * apps/web/src/lib/customer-money.ts
 *
 * Pure customer-journey helpers for integer paise arithmetic, menu filtering,
 * and order-status timeline mapping.
 * Authority: Task 1.2 Phase 3, AGENTS.md §4 (Integer Paise Only)
 */

import type { PublishedMenuCategory, PublishedMenuItem } from '@asso/api-client';

export type DietaryFilter = 'ALL' | 'VEG' | 'NON_VEG';

export interface CartModifierSelection {
  id: string;
  name: string;
  price_paise: number;
}

export interface SelectedModifierOptionEntry {
  modifier_group_id: string;
  group_name: string;
  group_display_order: number;
  option_id: string;
  option_name: string;
  price_paise: number;
  quantity: number;
  option_display_order: number;
}

export interface CartItemEntry {
  cartKey: string;
  item_id: string;
  name: string;
  base_price_paise: number;
  quantity: number;
  is_veg?: boolean;
  modifiers: CartModifierSelection[];
  selectedModifiers?: SelectedModifierOptionEntry[] | undefined;
  notes: string;
}

export interface CartTotalsPaise {
  itemCount: number;
  subtotalPaise: number;
  modifiersEstimatePaise: number;
  taxPaise: number;
  totalPaise: number;
}

/**
 * Formats non-negative integer paise as INR currency string (e.g., 28000 -> "₹280.00").
 * Uses strictly integer arithmetic — never floating-point division.
 */
export function formatPaiseINR(paise: number): string {
  if (!Number.isInteger(paise)) {
    throw new Error(`Monetary amount must be integer paise, received: ${String(paise)}`);
  }
  const isNegative = paise < 0;
  const absPaise = isNegative ? -paise : paise;
  const remPaise = absPaise % 100;
  const rupees = (absPaise - remPaise) / 100;
  const formattedRupees = rupees.toLocaleString('en-IN');
  const sign = isNegative ? '-' : '';
  return `${sign}₹${formattedRupees}.${String(remPaise).padStart(2, '0')}`;
}

/**
 * Computes integer-paise modifier total for a cart line using SP-21 structured selections
 * (BigInt intermediate math: price_paise * option_quantity * item_quantity).
 */
export function calculateStructuredModifiersPaise(
  selectedModifiers: SelectedModifierOptionEntry[] | undefined,
  itemQuantity: number,
): number {
  if (!selectedModifiers || selectedModifiers.length === 0) return 0;
  let sum = 0n;
  for (const mod of selectedModifiers) {
    if (!Number.isInteger(mod.price_paise) || !Number.isInteger(mod.quantity)) {
      throw new Error('Structured modifier price and quantity must be integers');
    }
    sum += BigInt(mod.price_paise) * BigInt(mod.quantity) * BigInt(itemQuantity);
  }
  return Number(sum);
}

/**
 * Converts flat selected modifier entries into the canonical grouped API request payload.
 */
export function serializeModifiersToApiPayload(
  selectedModifiers: SelectedModifierOptionEntry[] | undefined,
): Array<{ modifier_group_id: string; options: Array<{ option_id: string; quantity: number }> }> {
  if (!selectedModifiers || selectedModifiers.length === 0) return [];
  const byGroup = new Map<string, Array<{ option_id: string; quantity: number }>>();
  for (const m of selectedModifiers) {
    const list = byGroup.get(m.modifier_group_id) ?? [];
    list.push({ option_id: m.option_id, quantity: m.quantity });
    byGroup.set(m.modifier_group_id, list);
  }
  return Array.from(byGroup.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([modifier_group_id, options]) => ({
      modifier_group_id,
      options: options.sort((a, b) => (a.option_id < b.option_id ? -1 : a.option_id > b.option_id ? 1 : 0)),
    }));
}

/**
 * Validates customer selections against SP-21 group rules using DISTINCT option IDs
 * (Binding PO Decisions #1, #4, #6, #7).
 */
export function validateModifierGroupSelections(
  groups: NonNullable<PublishedMenuItem['modifier_groups']>,
  selectedByGroup: Record<string, Record<string, number>>,
): { valid: boolean; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  for (const group of groups) {
    const groupSelections = selectedByGroup[group.id] ?? {};
    const selectedEntries = Object.entries(groupSelections).filter(([, qty]) => qty > 0);
    const distinctCount = selectedEntries.length;

    if (group.is_required && distinctCount < group.min_selections) {
      errors[group.id] = `Select at least ${String(group.min_selections)} option${group.min_selections === 1 ? '' : 's'}.`;
      continue;
    }
    if (!group.is_required && distinctCount > 0 && distinctCount < group.min_selections) {
      errors[group.id] = `Select at least ${String(group.min_selections)} option${group.min_selections === 1 ? '' : 's'} or none.`;
      continue;
    }
    if (distinctCount > group.max_selections) {
      errors[group.id] = `Select at most ${String(group.max_selections)} option${group.max_selections === 1 ? '' : 's'}.`;
      continue;
    }
    for (const [optId, qty] of selectedEntries) {
      const opt = group.options.find((o) => o.id === optId);
      if (!opt) {
        errors[group.id] = 'One or more selected options are unavailable.';
        break;
      }
      if (!Number.isInteger(qty) || qty < 1 || qty > Math.min(20, opt.max_quantity_per_item)) {
        errors[group.id] = `"${opt.name}" allows up to ${String(Math.min(20, opt.max_quantity_per_item))} per item.`;
        break;
      }
    }
  }
  return { valid: Object.keys(errors).length === 0, errors };
}

/**
 * Computes unit base price * quantity plus structured SP-21 modifier pricing in integer paise.
 * Final authoritative pricing is always calculated server-side by Fastify.
 */
export function calculateCartLinePaise(item: CartItemEntry): number {
  if (!Number.isInteger(item.base_price_paise) || !Number.isInteger(item.quantity)) {
    throw new Error('Cart item price and quantity must be integers');
  }
  const basePaise = BigInt(item.base_price_paise) * BigInt(item.quantity);
  const modPaise = BigInt(calculateStructuredModifiersPaise(item.selectedModifiers, item.quantity));
  return Number(basePaise + modPaise);
}

export function calculateModifiersEstimatePaise(item: CartItemEntry): number {
  if (item.selectedModifiers && item.selectedModifiers.length > 0) {
    return calculateStructuredModifiersPaise(item.selectedModifiers, item.quantity);
  }
  let modSum = 0;
  for (const mod of item.modifiers) {
    if (!Number.isInteger(mod.price_paise)) {
      throw new Error('Modifier price must be integer paise');
    }
    modSum += mod.price_paise;
  }
  return modSum * item.quantity;
}

export function calculateCartTotalsPaise(items: CartItemEntry[]): CartTotalsPaise {
  let itemCount = 0;
  let subtotalPaise = 0;
  let modifiersEstimatePaise = 0;

  for (const item of items) {
    itemCount += item.quantity;
    subtotalPaise += calculateCartLinePaise(item);
    modifiersEstimatePaise += calculateModifiersEstimatePaise(item);
  }

  // Tax disabled in current development slice (B-01 / KG-04: tax_paise = 0)
  const taxPaise = 0;
  const totalPaise = subtotalPaise + taxPaise;

  return {
    itemCount,
    subtotalPaise,
    modifiersEstimatePaise,
    taxPaise,
    totalPaise,
  };
}

/**
 * Formats selected modifiers and customer special instructions into canonical line-item notes
 * (<= 250 chars per OpenAPI customer-v1.yaml).
 */
export function composeLineItemNotes(
  modifiers: CartModifierSelection[],
  specialInstructions: string,
): string | null {
  const parts: string[] = [];
  if (modifiers.length > 0) {
    parts.push(`Options: ${modifiers.map((m) => m.name).join(', ')}`);
  }
  const trimmed = specialInstructions.trim();
  if (trimmed.length > 0) {
    parts.push(trimmed);
  }
  if (parts.length === 0) return null;
  const combined = parts.join(' | ');
  return combined.length > 250 ? combined.slice(0, 250) : combined;
}

/**
 * Pure menu filtering by search query, dietary preference (ALL | VEG | NON_VEG),
 * and optional selected category ID.
 */
export function filterMenuCategories(
  categories: PublishedMenuCategory[],
  searchQuery: string,
  dietaryFilter: DietaryFilter,
  selectedCategoryId: string | null = null,
): PublishedMenuCategory[] {
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const matchesDietary = (item: PublishedMenuItem): boolean => {
    if (dietaryFilter === 'ALL') return true;
    if (dietaryFilter === 'VEG') return item.is_veg === true;
    return item.is_veg === false;
  };

  const matchesSearch = (item: PublishedMenuItem): boolean => {
    if (normalizedQuery.length === 0) return true;
    const nameMatch = item.name.toLowerCase().includes(normalizedQuery);
    const descMatch = (item.description ?? '').toLowerCase().includes(normalizedQuery);
    return nameMatch || descMatch;
  };

  const filtered: PublishedMenuCategory[] = [];
  for (const cat of categories) {
    if (selectedCategoryId && cat.id !== selectedCategoryId) {
      continue;
    }
    const matchedItems = cat.items.filter((item) => matchesDietary(item) && matchesSearch(item));
    if (matchedItems.length > 0) {
      filtered.push({
        ...cat,
        items: matchedItems,
      });
    }
  }
  return filtered;
}

export interface OrderTimelineStep {
  key: 'placed' | 'accepted' | 'preparing' | 'ready' | 'completed';
  label: string;
  description: string;
}

export const ORDER_TIMELINE_STEPS: OrderTimelineStep[] = [
  { key: 'placed', label: 'Placed', description: 'Order received by restaurant' },
  { key: 'accepted', label: 'Accepted', description: 'Confirmed & sent to kitchen' },
  { key: 'preparing', label: 'Preparing', description: 'Chefs are cooking your dishes' },
  { key: 'ready', label: 'Ready', description: 'Fresh & ready to serve' },
  { key: 'completed', label: 'Completed', description: 'Served & completed' },
];

export interface CustomerOrderStatusView {
  label: string;
  subtitle: string;
  activeStepIndex: number; // 0..4, or -1 for terminal failure/expiry
  isTerminal: boolean;
  tone: 'info' | 'warning' | 'success' | 'danger';
}

export function isTerminalOrderStatus(status: string): boolean {
  return status === 'Completed' || status === 'Cancelled' || status === 'Expired' || status === 'Rejected';
}

export interface CustomerOrderStatusContext {
  fulfillmentMode?: string | null | undefined;
  kitchenHandoverCompleted?: boolean | undefined;
  screenLabel?: string | null | undefined;
  seatNumber?: string | null | undefined;
}

export function mapOrderStatusToCustomerView(
  status: string,
  context?: CustomerOrderStatusContext,
): CustomerOrderStatusView {
  const isSeatDelivery = context?.fulfillmentMode === 'SeatDelivery';
  const destinationLabel = [
    context?.screenLabel || null,
    context?.seatNumber ? `Seat ${context.seatNumber}` : null,
  ]
    .filter(Boolean)
    .join(', ');

  switch (status) {
    case 'AwaitingPayment':
      return {
        label: 'Awaiting Payment',
        subtitle: 'Complete payment to send your order to the kitchen.',
        activeStepIndex: 0,
        isTerminal: false,
        tone: 'warning',
      };
    case 'AwaitingStaffAcceptance':
      return {
        label: 'Order Placed',
        subtitle: 'Waiting for restaurant staff to confirm your order.',
        activeStepIndex: 0,
        isTerminal: false,
        tone: 'info',
      };
    case 'Released':
      if (isSeatDelivery && context?.kitchenHandoverCompleted) {
        return {
          label: 'Out for Delivery',
          subtitle: destinationLabel
            ? `Your order is on its way to ${destinationLabel}.`
            : 'Your order has left the kitchen and is out for seat delivery.',
          activeStepIndex: 3,
          isTerminal: false,
          tone: 'info',
        };
      }
      return {
        label: 'Order Accepted',
        subtitle: 'Confirmed! Your order has been sent to the kitchen.',
        activeStepIndex: 1,
        isTerminal: false,
        tone: 'info',
      };
    case 'Preparing':
      return {
        label: 'Preparing Your Order',
        subtitle: 'Our kitchen is freshly preparing your dishes.',
        activeStepIndex: 2,
        isTerminal: false,
        tone: 'info',
      };
    case 'Ready':
      return {
        label: 'Ready to Serve',
        subtitle: 'Your order is hot and ready for service.',
        activeStepIndex: 3,
        isTerminal: false,
        tone: 'success',
      };
    case 'Completed':
      if (isSeatDelivery) {
        return {
          label: 'Delivered to your seat',
          subtitle: destinationLabel
            ? `Delivered to ${destinationLabel}. Enjoy the show!`
            : 'Delivered to your seat. Enjoy the show!',
          activeStepIndex: 4,
          isTerminal: true,
          tone: 'success',
        };
      }
      return {
        label: 'Order Completed',
        subtitle: 'Thank you for dining with us! Enjoy your meal.',
        activeStepIndex: 4,
        isTerminal: true,
        tone: 'success',
      };
    case 'Cancelled':
      return {
        label: 'Order Cancelled',
        subtitle: 'This order was cancelled and will not be prepared.',
        activeStepIndex: -1,
        isTerminal: true,
        tone: 'danger',
      };
    case 'Rejected':
      return {
        label: 'Order Rejected',
        subtitle: 'This order was declined by the restaurant staff.',
        activeStepIndex: -1,
        isTerminal: true,
        tone: 'danger',
      };
    case 'Expired':
      return {
        label: 'Payment Window Expired',
        subtitle: 'The payment window elapsed before completion.',
        activeStepIndex: -1,
        isTerminal: true,
        tone: 'danger',
      };
    default:
      return {
        label: status,
        subtitle: 'Order status updated.',
        activeStepIndex: 0,
        isTerminal: false,
        tone: 'info',
      };
  }
}

export function formatCountdownMMSS(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const remSec = safe % 60;
  const mins = (safe - remSec) / 60;
  return `${String(mins).padStart(2, '0')}:${String(remSec).padStart(2, '0')}`;
}

export interface HoldStatusSnapshot {
  status: string;
  total_paise: number;
  total_received_paise: number;
  remaining_balance_paise: number;
  needs_manager_resolution: boolean;
  remaining_seconds: number;
  is_hold_active: boolean;
  is_expired: boolean;
  hold_until: string | null;
}

export interface PaymentIntentSnapshot {
  amount_paise: number;
  amount_received_paise: number;
  remaining_seconds: number;
  qr_data?: string | null;
}

export type CheckoutTimerMode = 'active' | 'paused_manager_resolution' | 'inactive';

export interface CheckoutPresentationState {
  currentStatus: string;
  totalPaise: number;
  receivedPaise: number;
  remainingBalancePaise: number;
  needsManagerResolution: boolean;
  hasPartialPayment: boolean;
  isQrWithdrawn: boolean;
  shouldShowUpiQr: boolean;
  timerMode: CheckoutTimerMode;
  remainingSeconds: number;
}

/**
 * Authoritative guard for whether the checkout screen may initiate/retrieve a
 * customer payment intent on mount/refresh.
 * - Never initiates when order is already Released, Cancelled, or Expired.
 * - Never initiates when needs_manager_resolution is true or any partial payment
 *   has already been captured (DEC-063 / Q-021 / Q-090).
 */
export function shouldInitiatePaymentIntent(holdStatus: HoldStatusSnapshot): boolean {
  return (
    holdStatus.status === 'AwaitingPayment' &&
    !holdStatus.needs_manager_resolution &&
    holdStatus.total_received_paise === 0
  );
}

/**
 * Pure presentation derivation for PayFirstCheckoutView.
 * Ensures:
 * - Order Total, Amount Received, and Remaining Balance are tracked separately in integer paise.
 * - Stale full-amount UPI QR is withdrawn whenever needs_manager_resolution is true or any partial amount is received.
 * - Active countdown timer is replaced with a clear paused/auto-expiry-suspended state under DEC-063.
 */
export function deriveCheckoutPresentationState(
  holdStatus: HoldStatusSnapshot | null,
  intent: PaymentIntentSnapshot | null,
): CheckoutPresentationState {
  const currentStatus = holdStatus?.status ?? 'AwaitingPayment';
  const totalPaise = holdStatus?.total_paise ?? intent?.amount_paise ?? 0;
  const receivedPaise = holdStatus?.total_received_paise ?? intent?.amount_received_paise ?? 0;
  const remainingBalancePaise =
    holdStatus?.remaining_balance_paise ?? Math.max(0, totalPaise - receivedPaise);
  const needsManagerResolution = Boolean(holdStatus?.needs_manager_resolution);
  const hasPartialPayment = receivedPaise > 0 && remainingBalancePaise > 0;
  const isQrWithdrawn =
    needsManagerResolution || receivedPaise > 0 || currentStatus !== 'AwaitingPayment';
  const shouldShowUpiQr = !isQrWithdrawn && Boolean(intent?.qr_data);

  let timerMode: CheckoutTimerMode = 'inactive';
  if (currentStatus === 'AwaitingPayment') {
    if (needsManagerResolution) {
      timerMode = 'paused_manager_resolution';
    } else if (holdStatus === null || holdStatus.is_hold_active || holdStatus.remaining_seconds > 0) {
      timerMode = 'active';
    }
  }

  const remainingSeconds =
    timerMode === 'active'
      ? (holdStatus?.remaining_seconds ?? intent?.remaining_seconds ?? 0)
      : 0;

  return {
    currentStatus,
    totalPaise,
    receivedPaise,
    remainingBalancePaise,
    needsManagerResolution,
    hasPartialPayment,
    isQrWithdrawn,
    shouldShowUpiQr,
    timerMode,
    remainingSeconds,
  };
}
