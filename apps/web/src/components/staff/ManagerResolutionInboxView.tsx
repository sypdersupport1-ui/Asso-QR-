/**
 * apps/web/src/components/staff/ManagerResolutionInboxView.tsx
 *
 * POS Manager Partial-Payment Resolution Inbox
 * Authority: Blueprint §4, AGENTS.md §2.1, PO-DIR-2E.4B-IMPLEMENTATION §5, §8
 *
 * Architecture Boundary:
 * The frontend client does NOT mutate domain state directly. It invokes Fastify
 * manager endpoints (/collect-balance, /refund-partial, /route-external-receipt)
 * with mandatory Idempotency-Key and RBAC staff credentials.
 */

import { useState, useEffect, type FC } from 'react';
import type {
  ApiClient,
  ManagerResolutionOrderSummary,
  ManagerResolutionOrderDetail,
} from '@asso/api-client';

interface ManagerResolutionInboxProps {
  outletId: string;
  staffSessionToken: string;
  apiClient: ApiClient;
}

export const ManagerResolutionInboxView: FC<ManagerResolutionInboxProps> = ({
  outletId,
  staffSessionToken,
  apiClient,
}) => {
  const [orders, setOrders] = useState<ManagerResolutionOrderSummary[]>([]);
  const [selectedOrder, setSelectedOrder] = useState<ManagerResolutionOrderDetail | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [actionInProgress, setActionInProgress] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // Load orders requiring manager resolution
  const loadInbox = async () => {
    try {
      setLoading(true);
      const res = await apiClient.listManagerResolutionOrders(outletId, staffSessionToken);
      setOrders(res);
      setSelectedOrder(null);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusMessage(`Error loading inbox: ${msg}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadInbox();
  }, [outletId, staffSessionToken]);

  // Load order details
  const selectOrder = async (orderId: string) => {
    try {
      setLoading(true);
      const detail = await apiClient.getManagerResolutionOrderDetail(orderId, outletId, staffSessionToken);
      setSelectedOrder(detail);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusMessage(`Error loading order details: ${msg}`);
    } finally {
      setLoading(false);
    }
  };

  // Action 1: Collect remaining balance at POS
  const handleCollectBalance = async (paymentMethod: 'Cash' | 'Card') => {
    if (!selectedOrder) return;
    try {
      setActionInProgress(true);
      const idempotencyKey = `mgr-collect-${selectedOrder.order.id}-${String(Date.now())}`;
      await apiClient.resolveCollectBalance(
        selectedOrder.order.id,
        { outlet_id: outletId, payment_method: paymentMethod },
        idempotencyKey,
        staffSessionToken
      );
      setStatusMessage('Remaining balance collected. Order released to kitchen.');
      await loadInbox();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusMessage(`Collect failed: ${msg}`);
    } finally {
      setActionInProgress(false);
    }
  };

  // Action 2: Refund received partial amount
  const handleRefundPartial = async () => {
    if (!selectedOrder) return;
    try {
      setActionInProgress(true);
      const idempotencyKey = `mgr-refund-${selectedOrder.order.id}-${String(Date.now())}`;
      await apiClient.resolveRefundPartial(
        selectedOrder.order.id,
        { outlet_id: outletId, reason: 'Customer requested refund for incomplete payment' },
        idempotencyKey,
        staffSessionToken
      );
      setStatusMessage('Partial amount refunded. Order marked Cancelled.');
      await loadInbox();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusMessage(`Refund failed: ${msg}`);
    } finally {
      setActionInProgress(false);
    }
  };

  // Action 3: Route received funds to external receipt
  const handleRouteExternalReceipt = async () => {
    if (!selectedOrder) return;
    try {
      setActionInProgress(true);
      const idempotencyKey = `mgr-route-${selectedOrder.order.id}-${String(Date.now())}`;
      await apiClient.resolveRouteExternalReceipt(
        selectedOrder.order.id,
        { outlet_id: outletId, notes: 'Customer walked away; funds routed to unallocated receipt' },
        idempotencyKey,
        staffSessionToken
      );
      setStatusMessage('Funds routed to external receipt ledger. Order marked Cancelled.');
      await loadInbox();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusMessage(`Routing failed: ${msg}`);
    } finally {
      setActionInProgress(false);
    }
  };

  return (
    <div style={{ padding: '24px 16px', maxWidth: '1080px', margin: '0 auto', boxSizing: 'border-box' }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
          marginBottom: '24px',
        }}
      >
        <div>
          <h1 style={{ fontSize: '22px', fontWeight: 800, color: '#0F172A', margin: '0 0 4px 0' }}>
            POS Manager Resolution Inbox
          </h1>
          <p style={{ fontSize: '14px', color: '#64748B', margin: 0 }}>
            Orders requiring manual manager intervention due to partial payments (0 &lt; N &lt; T)
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            void loadInbox();
          }}
          disabled={loading}
          style={{
            padding: '10px 16px',
            backgroundColor: '#F1F5F9',
            border: '1px solid #CBD5E1',
            color: '#334155',
            fontSize: '13px',
            fontWeight: 600,
            borderRadius: '8px',
            cursor: loading ? 'not-allowed' : 'pointer',
          }}
        >
          Refresh Inbox
        </button>
      </div>

      {statusMessage && (
        <div
          role="status"
          style={{
            marginBottom: '16px',
            padding: '12px 14px',
            backgroundColor: '#EFF6FF',
            border: '1px solid #BFDBFE',
            color: '#1E40AF',
            fontSize: '13px',
            borderRadius: '10px',
          }}
        >
          {statusMessage}
        </div>
      )}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
          gap: '20px',
          alignItems: 'start',
        }}
      >
        {/* Left Column: Orders List */}
        <div
          style={{
            border: '1px solid #E2E8F0',
            borderRadius: '14px',
            padding: '16px',
            backgroundColor: '#FFFFFF',
            boxShadow: '0 1px 3px rgba(15, 23, 42, 0.06)',
          }}
        >
          <h2 style={{ fontSize: '15px', fontWeight: 700, color: '#0F172A', margin: '0 0 12px 0' }}>
            Pending Orders ({orders.length})
          </h2>
          {loading && orders.length === 0 ? (
            <p style={{ fontSize: '13px', color: '#64748B', margin: 0 }}>Loading...</p>
          ) : orders.length === 0 ? (
            <p style={{ fontSize: '13px', color: '#94A3B8', margin: 0 }}>
              No orders require manager resolution.
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {orders.map((o) => {
                const isSelected = selectedOrder?.order.id === o.id;
                return (
                  <button
                    key={o.id}
                    type="button"
                    onClick={() => {
                      void selectOrder(o.id);
                    }}
                    style={{
                      width: '100%',
                      textAlign: 'left',
                      padding: '12px',
                      borderRadius: '10px',
                      border: isSelected ? '2px solid #2563EB' : '1px solid #E2E8F0',
                      backgroundColor: isSelected ? '#EFF6FF' : '#FFFFFF',
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ fontFamily: 'monospace', fontSize: '12px', color: '#64748B' }}>
                      Order: {o.id.slice(0, 8)}...
                    </div>
                    <div style={{ fontSize: '14px', fontWeight: 700, color: '#0F172A', marginTop: '2px' }}>
                      Total: ₹{(o.total_paise / 100).toFixed(2)}
                    </div>
                    <div style={{ fontSize: '12px', color: '#DC2626', marginTop: '4px', fontWeight: 600 }}>
                      Requires Manager Action
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right Column: Order Detail & Resolution Actions */}
        <div
          style={{
            border: '1px solid #E2E8F0',
            borderRadius: '14px',
            padding: '20px',
            backgroundColor: '#FFFFFF',
            boxShadow: '0 1px 3px rgba(15, 23, 42, 0.06)',
          }}
        >
          {selectedOrder ? (
            <div>
              <h2 style={{ fontSize: '17px', fontWeight: 800, color: '#0F172A', margin: '0 0 14px 0' }}>
                Order Resolution Details
              </h2>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                  gap: '12px',
                  marginBottom: '18px',
                  fontSize: '13px',
                }}
              >
                <div>
                  <div style={{ color: '#64748B', marginBottom: '2px' }}>Order ID</div>
                  <div style={{ fontFamily: 'monospace', color: '#0F172A', wordBreak: 'break-all' }}>
                    {selectedOrder.order.id}
                  </div>
                </div>
                <div>
                  <div style={{ color: '#64748B', marginBottom: '2px' }}>Status</div>
                  <div style={{ fontWeight: 700, color: '#7E22CE' }}>{selectedOrder.order.status}</div>
                </div>
                <div>
                  <div style={{ color: '#64748B', marginBottom: '2px' }}>Total Payable (T)</div>
                  <div style={{ fontWeight: 700, color: '#0F172A' }}>
                    ₹{(selectedOrder.order.total_paise / 100).toFixed(2)}
                  </div>
                </div>
                <div>
                  <div style={{ color: '#64748B', marginBottom: '2px' }}>Captured (N)</div>
                  <div style={{ fontWeight: 700, color: '#15803D' }}>
                    ₹{(selectedOrder.total_captured_paise / 100).toFixed(2)}
                  </div>
                </div>
                <div>
                  <div style={{ color: '#64748B', marginBottom: '2px' }}>Remaining Balance (T - N)</div>
                  <div style={{ fontWeight: 700, color: '#DC2626' }}>
                    ₹{(selectedOrder.remaining_balance_paise / 100).toFixed(2)}
                  </div>
                </div>
              </div>

              {/* Captures breakdown */}
              <div style={{ marginBottom: '20px' }}>
                <h3 style={{ fontSize: '13px', fontWeight: 700, color: '#334155', margin: '0 0 8px 0' }}>
                  Recorded Captures
                </h3>
                <div style={{ border: '1px solid #E2E8F0', borderRadius: '10px', overflow: 'hidden' }}>
                  {selectedOrder.captures.map((c, idx) => (
                    <div
                      key={c.id}
                      style={{
                        padding: '10px 12px',
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: '12px',
                        borderTop: idx > 0 ? '1px solid #E2E8F0' : 'none',
                      }}
                    >
                      <span style={{ color: '#475569' }}>
                        {c.provider} ({c.id.slice(0, 8)}...)
                      </span>
                      <span style={{ fontWeight: 700, color: '#0F172A' }}>
                        ₹{(c.amount_paise / 100).toFixed(2)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Resolution Action Buttons */}
              <div style={{ borderTop: '1px solid #E2E8F0', paddingTop: '16px' }}>
                <h3 style={{ fontSize: '13px', fontWeight: 700, color: '#0F172A', margin: '0 0 12px 0' }}>
                  Choose Resolution Action:
                </h3>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
                    gap: '10px',
                  }}
                >
                  <button
                    type="button"
                    disabled={actionInProgress}
                    onClick={() => {
                      void handleCollectBalance('Cash');
                    }}
                    style={{
                      padding: '12px',
                      backgroundColor: '#16A34A',
                      color: '#FFFFFF',
                      border: 'none',
                      borderRadius: '10px',
                      fontSize: '13px',
                      fontWeight: 700,
                      cursor: actionInProgress ? 'not-allowed' : 'pointer',
                    }}
                  >
                    Action 1: Collect Balance (Cash) &amp; Release
                  </button>
                  <button
                    type="button"
                    disabled={actionInProgress}
                    onClick={() => {
                      void handleRefundPartial();
                    }}
                    style={{
                      padding: '12px',
                      backgroundColor: '#DC2626',
                      color: '#FFFFFF',
                      border: 'none',
                      borderRadius: '10px',
                      fontSize: '13px',
                      fontWeight: 700,
                      cursor: actionInProgress ? 'not-allowed' : 'pointer',
                    }}
                  >
                    Action 2: Disburse Full Refund &amp; Cancel
                  </button>
                  <button
                    type="button"
                    disabled={actionInProgress}
                    onClick={() => {
                      void handleRouteExternalReceipt();
                    }}
                    style={{
                      padding: '12px',
                      backgroundColor: '#334155',
                      color: '#FFFFFF',
                      border: 'none',
                      borderRadius: '10px',
                      fontSize: '13px',
                      fontWeight: 700,
                      cursor: actionInProgress ? 'not-allowed' : 'pointer',
                    }}
                  >
                    Action 3: Route to External Receipt &amp; Cancel
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div style={{ textAlign: 'center', padding: '48px 16px', color: '#94A3B8', fontSize: '14px' }}>
              Select an order from the list to review captures and take action.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
