'use client';

/**
 * apps/web/src/components/customer/CartDrawer.tsx
 *
 * Customer Cart Drawer & Canonical Pay-First Order Submission Bridge.
 * Authority: Task 1.2 Phase 3 §7, §8, AGENTS.md §2.1, §4 (Integer Paise Only)
 *
 * Security Invariants:
 * - Calls ApiClient.submitPayFirstOrder() with canonical flat snake_case contract.
 * - Stores tracking_token exclusively in sessionStorage (never in URL query string or console logs).
 * - All monetary values strictly integer paise.
 */

import { useRouter } from 'next/navigation';
import { useState, type FC } from 'react';

import { useCart } from '../../context/CartContext';
import { useCustomerSession } from '../../context/CustomerSessionContext';
import {
  generateIdempotencyKey,
  isLocalMockMode,
  saveRecentOrder,
} from '../../lib/customer-api';
import {
  calculateCartLinePaise,
  composeLineItemNotes,
  formatPaiseINR,
  serializeModifiersToApiPayload,
  type CartItemEntry,
} from '../../lib/customer-money';

export interface CartDrawerProps {
  open: boolean;
  onClose: () => void;
  qrToken: string;
  onEditItem?: (entry: CartItemEntry) => void;
}

export const CartDrawer: FC<CartDrawerProps> = ({ open, onClose, qrToken, onEditItem }) => {
  const router = useRouter();
  const { apiClient, session } = useCustomerSession();
  const {
    items,
    customerNotes,
    totals,
    updateQuantity,
    removeItem,
    updateItemNotes,
    setCustomerNotes,
    clearCart,
  } = useCart();

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const mockMode = isLocalMockMode();

  if (!open) return null;

  const handleCheckout = async () => {
    if (!session || items.length === 0 || submitting) return;

    setSubmitting(true);
    setSubmitError(null);

    try {
      const idempotencyKey = generateIdempotencyKey('pf-order');
      const { business, outlet, service_context: serviceContext } = session.context;

      const orderItems = items.map((entry) => {
        const hasStructured = Boolean(entry.selectedModifiers && entry.selectedModifiers.length > 0);
        if (hasStructured) {
          const trimmedNote = entry.notes.trim();
          return {
            item_id: entry.item_id,
            quantity: entry.quantity,
            ...(trimmedNote ? { notes: trimmedNote } : {}),
            modifiers: serializeModifiersToApiPayload(entry.selectedModifiers),
          };
        }
        const mergedNotes = composeLineItemNotes(entry.modifiers, entry.notes);
        return {
          item_id: entry.item_id,
          quantity: entry.quantity,
          ...(mergedNotes ? { notes: mergedNotes } : {}),
        };
      });

      if (session.cinemaDestination) {
        const orderResponse = await apiClient.submitCustomerOrder(
          {
            ...(customerNotes.trim().length > 0 ? { customer_notes: customerNotes.trim() } : {}),
            items: orderItems,
          },
          idempotencyKey,
        );

        saveRecentOrder({
          orderId: orderResponse.id,
          tenantId: business.id,
          outletId: outlet.id,
          trackingToken: orderResponse.tracking_token ?? '',
          qrToken,
          businessName: business.name,
          outletName: outlet.name,
          tableLabel: serviceContext.label,
          screenLabel: orderResponse.screen_label ?? session.cinemaDestination.screenLabel,
          seatNumber: orderResponse.seat_number ?? session.cinemaDestination.seatNumber,
          fulfillmentMode:
            orderResponse.fulfillment_mode ?? session.cinemaDestination.fulfillmentMode,
          createdAt: orderResponse.created_at,
        });

        clearCart();
        onClose();
        router.push(`/customer/orders/${encodeURIComponent(orderResponse.id)}/track`);
        return;
      }

      const orderResponse = await apiClient.submitPayFirstOrder(
        {
          tenant_id: business.id,
          outlet_id: outlet.id,
          context_id: serviceContext.id,
          ...(customerNotes.trim().length > 0 ? { customer_notes: customerNotes.trim() } : {}),
          items: orderItems,
        },
        idempotencyKey,
      );

      // Persist tracking token securely in sessionStorage — NEVER put in URL query parameters
      saveRecentOrder({
        orderId: orderResponse.id,
        tenantId: orderResponse.tenant_id,
        outletId: orderResponse.outlet_id,
        trackingToken: orderResponse.tracking_token,
        qrToken,
        businessName: business.name,
        outletName: outlet.name,
        tableLabel: serviceContext.label,
        screenLabel: orderResponse.screen_label ?? null,
        seatNumber: orderResponse.seat_number ?? null,
        fulfillmentMode: orderResponse.fulfillment_mode ?? null,
        createdAt: orderResponse.created_at,
      });

      clearCart();
      onClose();
      router.push(`/customer/checkout?order_id=${encodeURIComponent(orderResponse.id)}`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to submit order. Please try again.';
      setSubmitError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Your Order Cart"
      data-testid="cart-drawer"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) {
          onClose();
        }
      }}
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(15, 23, 42, 0.55)',
        display: 'flex',
        justifyContent: 'flex-end',
        zIndex: 70,
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '460px',
          height: '100%',
          backgroundColor: '#FFFFFF',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: '-12px 0 40px rgba(15, 23, 42, 0.2)',
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '18px 20px',
            borderBottom: '1px solid #E2E8F0',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <div>
            <h2 style={{ fontSize: '18px', fontWeight: 800, margin: 0, color: '#0F172A' }}>
              Your Cart ({totals.itemCount})
            </h2>
            {session && (
              <p style={{ fontSize: '12px', color: '#64748B', margin: '3px 0 0 0' }}>
                {session.context.business.name} • {session.context.service_context.label}
              </p>
            )}
            {session?.cinemaDestination && (
              <div
                data-testid="cart-cinema-destination"
                style={{
                  marginTop: '6px',
                  display: 'inline-block',
                  fontSize: '11px',
                  fontWeight: 700,
                  color: '#3730A3',
                  backgroundColor: '#EEF2FF',
                  border: '1px solid #C7D2FE',
                  borderRadius: '6px',
                  padding: '3px 8px',
                }}
              >
                Seat Delivery: {session.context.outlet.name} • {session.cinemaDestination.screenLabel} • Seat{' '}
                {session.cinemaDestination.seatNumber}
              </div>
            )}
          </div>
          <button
            type="button"
            aria-label="Close cart drawer"
            disabled={submitting}
            onClick={() => {
              onClose();
            }}
            style={{
              width: '34px',
              height: '34px',
              borderRadius: '50%',
              border: '1px solid #E2E8F0',
              backgroundColor: '#F8FAFC',
              color: '#475569',
              fontSize: '18px',
              cursor: 'pointer',
            }}
          >
            ×
          </button>
        </div>

        {/* Body */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '16px 20px' }}>
          {items.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '48px 12px', color: '#64748B' }}>
              <div style={{ fontSize: '36px', marginBottom: '10px' }}>🛒</div>
              <p style={{ fontSize: '15px', fontWeight: 600, color: '#334155', margin: '0 0 6px 0' }}>
                Your cart is empty
              </p>
              <p style={{ fontSize: '13px', margin: 0 }}>
                Browse the menu and add your favorite dishes to get started.
              </p>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {items.map((entry) => {
                const linePaise = calculateCartLinePaise(entry);
                return (
                  <div
                    key={entry.cartKey}
                    data-testid={`cart-item-${entry.item_id}`}
                    style={{
                      border: '1px solid #E2E8F0',
                      borderRadius: '14px',
                      padding: '14px',
                      backgroundColor: '#FFFFFF',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'flex-start',
                        gap: '10px',
                      }}
                    >
                      <div style={{ flex: 1 }}>
                        <div style={{ fontSize: '15px', fontWeight: 700, color: '#0F172A' }}>
                          {entry.name}
                        </div>
                        <div style={{ fontSize: '12px', color: '#64748B', marginTop: '2px' }}>
                          {formatPaiseINR(entry.base_price_paise)} each
                        </div>
                        {entry.selectedModifiers && entry.selectedModifiers.length > 0 ? (
                          <div style={{ fontSize: '12px', color: '#475569', marginTop: '6px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
                            {entry.selectedModifiers.map((m) => (
                              <div key={`${m.modifier_group_id}-${m.option_id}`}>
                                <span style={{ color: '#64748B' }}>{m.group_name}:</span>{' '}
                                <strong style={{ color: '#EA580C' }}>
                                  {m.option_name}{m.quantity > 1 ? ` × ${String(m.quantity)}` : ''}
                                </strong>
                                {m.price_paise > 0 && (
                                  <span style={{ color: '#64748B' }}>
                                    {' '}(+{formatPaiseINR(m.price_paise * m.quantity)}/item)
                                  </span>
                                )}
                              </div>
                            ))}
                          </div>
                        ) : entry.modifiers.length > 0 ? (
                          <div style={{ fontSize: '12px', color: '#EA580C', marginTop: '4px', fontWeight: 500 }}>
                            Options: {entry.modifiers.map((m) => m.name).join(', ')}
                          </div>
                        ) : null}
                      </div>
                      <div style={{ fontSize: '15px', fontWeight: 700, color: '#0F172A' }}>
                        {formatPaiseINR(linePaise)}
                      </div>
                    </div>

                    {/* Item notes input */}
                    <input
                      type="text"
                      value={entry.notes}
                      maxLength={200}
                      placeholder="Add cooking note for this dish..."
                      aria-label={`Notes for ${entry.name}`}
                      onChange={(e) => {
                        updateItemNotes(entry.cartKey, e.target.value);
                      }}
                      style={{
                        width: '100%',
                        boxSizing: 'border-box',
                        marginTop: '10px',
                        padding: '7px 10px',
                        borderRadius: '8px',
                        border: '1px solid #E2E8F0',
                        fontSize: '12px',
                        color: '#334155',
                        backgroundColor: '#F8FAFC',
                      }}
                    />

                    {/* Quantity stepper & remove */}
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        marginTop: '10px',
                      }}
                    >
                      <div
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          border: '1px solid #CBD5E1',
                          borderRadius: '10px',
                          overflow: 'hidden',
                        }}
                      >
                        <button
                          type="button"
                          aria-label={`Decrease quantity of ${entry.name}`}
                          onClick={() => {
                            updateQuantity(entry.cartKey, entry.quantity - 1);
                          }}
                          style={{
                            width: '32px',
                            height: '32px',
                            border: 'none',
                            backgroundColor: '#F8FAFC',
                            fontWeight: 700,
                            fontSize: '16px',
                            cursor: 'pointer',
                          }}
                        >
                          −
                        </button>
                        <span
                          style={{
                            minWidth: '30px',
                            textAlign: 'center',
                            fontSize: '14px',
                            fontWeight: 700,
                          }}
                        >
                          {entry.quantity}
                        </span>
                        <button
                          type="button"
                          aria-label={`Increase quantity of ${entry.name}`}
                          onClick={() => {
                            updateQuantity(entry.cartKey, entry.quantity + 1);
                          }}
                          style={{
                            width: '32px',
                            height: '32px',
                            border: 'none',
                            backgroundColor: '#F8FAFC',
                            fontWeight: 700,
                            fontSize: '16px',
                            cursor: 'pointer',
                          }}
                        >
                          +
                        </button>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                        {onEditItem && (
                          <button
                            type="button"
                            data-testid={`edit-cart-item-${entry.item_id}`}
                            onClick={() => {
                              onEditItem(entry);
                            }}
                            style={{
                              border: 'none',
                              background: 'transparent',
                              color: '#2563EB',
                              fontSize: '12px',
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            Edit
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            removeItem(entry.cartKey);
                          }}
                          style={{
                            border: 'none',
                            background: 'transparent',
                            color: '#DC2626',
                            fontSize: '12px',
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}

              {/* Order-level customer notes */}
              <div style={{ marginTop: '4px' }}>
                <label
                  htmlFor="order-customer-notes"
                  style={{
                    display: 'block',
                    fontSize: '13px',
                    fontWeight: 700,
                    color: '#334155',
                    marginBottom: '6px',
                  }}
                >
                  Order Notes (optional)
                </label>
                <textarea
                  id="order-customer-notes"
                  rows={2}
                  maxLength={500}
                  value={customerNotes}
                  onChange={(e) => {
                    setCustomerNotes(e.target.value);
                  }}
                  placeholder="Allergy info, cutlery preferences, serve together..."
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: '1px solid #CBD5E1',
                    fontSize: '13px',
                    fontFamily: 'inherit',
                    resize: 'none',
                  }}
                />
              </div>
            </div>
          )}
        </div>

        {/* Footer Totals & Checkout CTA */}
        {items.length > 0 && (
          <div
            style={{
              padding: '16px 20px 22px',
              borderTop: '1px solid #E2E8F0',
              backgroundColor: '#F8FAFC',
            }}
          >
            {submitError && (
              <div
                role="alert"
                style={{
                  backgroundColor: '#FEF2F2',
                  border: '1px solid #FECACA',
                  color: '#B91C1C',
                  borderRadius: '10px',
                  padding: '10px 12px',
                  fontSize: '13px',
                  marginBottom: '12px',
                }}
              >
                {submitError}
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '14px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '14px', color: '#475569' }}>
                <span>Item Subtotal</span>
                <span data-testid="cart-subtotal">{formatPaiseINR(totals.subtotalPaise)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: '#64748B' }}>
                <span>Estimated Taxes</span>
                <span>
                  {session?.context.outlet.tax_enabled
                    ? formatPaiseINR(totals.taxPaise)
                    : `${formatPaiseINR(0)} (Not applicable)`}
                </span>
              </div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: '17px',
                  fontWeight: 800,
                  color: '#0F172A',
                  borderTop: '1px dashed #CBD5E1',
                  paddingTop: '8px',
                  marginTop: '4px',
                }}
              >
                <span>Total Payable</span>
                <span data-testid="cart-total">{formatPaiseINR(totals.totalPaise)}</span>
              </div>
              <p style={{ fontSize: '11px', color: '#64748B', margin: '2px 0 0 0' }}>
                Final order pricing is verified and calculated by the restaurant server.
              </p>
            </div>

            <button
              type="button"
              data-testid="cart-checkout-btn"
              disabled={submitting || !session}
              onClick={() => {
                void handleCheckout();
              }}
              style={{
                width: '100%',
                height: '48px',
                borderRadius: '12px',
                border: 'none',
                backgroundColor: submitting ? '#94A3B8' : '#EA580C',
                color: '#FFFFFF',
                fontSize: '16px',
                fontWeight: 700,
                cursor: submitting ? 'wait' : 'pointer',
              }}
            >
              {submitting
                ? 'Placing Order...'
                : session?.cinemaDestination
                  ? `Place Order • ${formatPaiseINR(totals.totalPaise)}`
                  : mockMode
                    ? `Proceed to DEMO Checkout • ${formatPaiseINR(totals.totalPaise)}`
                    : `Proceed to Checkout • ${formatPaiseINR(totals.totalPaise)}`}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
