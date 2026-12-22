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
      setStatusMessage(`Remaining balance collected. Order released to kitchen.`);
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
      setStatusMessage(`Partial amount refunded. Order marked Cancelled.`);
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
      setStatusMessage(`Funds routed to external receipt ledger. Order marked Cancelled.`);
      await loadInbox();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusMessage(`Routing failed: ${msg}`);
    } finally {
      setActionInProgress(false);
    }
  };

  return (
    <div className="p-6 max-w-5xl mx-auto">
      <div className="flex justify-between items-center mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">POS Manager Resolution Inbox</h1>
          <p className="text-sm text-gray-500">
            Orders requiring manual manager intervention due to partial payments ($0 &lt; N &lt; T$)
          </p>
        </div>
        <button
          onClick={() => {
            void loadInbox();
          }}
          disabled={loading}
          className="px-4 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 text-sm font-medium rounded"
        >
          Refresh Inbox
        </button>
      </div>

      {statusMessage && (
        <div className="mb-4 p-3 bg-blue-50 border border-blue-200 text-blue-800 text-sm rounded">
          {statusMessage}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {/* Left Column: Orders List */}
        <div className="md:col-span-1 border rounded-lg p-4 bg-white shadow-sm">
          <h2 className="text-base font-semibold mb-3">Pending Orders ({orders.length})</h2>
          {loading && orders.length === 0 ? (
            <p className="text-sm text-gray-500">Loading...</p>
          ) : orders.length === 0 ? (
            <p className="text-sm text-gray-400">No orders require manager resolution.</p>
          ) : (
            <div className="space-y-2">
              {orders.map((o) => (
                <div
                  key={o.id}
                  onClick={() => {
                    void selectOrder(o.id);
                  }}
                  className={`p-3 border rounded cursor-pointer transition ${
                    selectedOrder?.order.id === o.id
                      ? 'border-blue-500 bg-blue-50'
                      : 'border-gray-200 hover:bg-gray-50'
                  }`}
                >
                  <div className="font-mono text-xs text-gray-500">Order: {o.id.slice(0, 8)}...</div>
                  <div className="text-sm font-bold text-gray-800">
                    Total: ₹{(o.total_paise / 100).toFixed(2)}
                  </div>
                  <div className="text-xs text-red-600 mt-1">Requires Manager Action</div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Right Column: Order Detail & Resolution Actions */}
        <div className="md:col-span-2 border rounded-lg p-6 bg-white shadow-sm">
          {selectedOrder ? (
            <div>
              <h2 className="text-lg font-bold text-gray-900 mb-2">Order Resolution Details</h2>
              <div className="grid grid-cols-2 gap-4 mb-4 text-sm">
                <div>
                  <span className="text-gray-500">Order ID:</span>
                  <div className="font-mono">{selectedOrder.order.id}</div>
                </div>
                <div>
                  <span className="text-gray-500">Status:</span>
                  <div className="font-semibold text-purple-700">{selectedOrder.order.status}</div>
                </div>
                <div>
                  <span className="text-gray-500">Total Payable (T):</span>
                  <div className="font-bold">₹{(selectedOrder.order.total_paise / 100).toFixed(2)}</div>
                </div>
                <div>
                  <span className="text-gray-500">Captured (N):</span>
                  <div className="font-bold text-green-700">
                    ₹{(selectedOrder.total_captured_paise / 100).toFixed(2)}
                  </div>
                </div>
                <div>
                  <span className="text-gray-500">Remaining Balance (T - N):</span>
                  <div className="font-bold text-red-600">
                    ₹{(selectedOrder.remaining_balance_paise / 100).toFixed(2)}
                  </div>
                </div>
              </div>

              {/* Captures breakdown */}
              <div className="mb-6">
                <h3 className="text-sm font-semibold text-gray-700 mb-2">Recorded Captures</h3>
                <div className="border rounded divide-y text-xs">
                  {selectedOrder.captures.map((c) => (
                    <div key={c.id} className="p-2 flex justify-between">
                      <span>
                        {c.provider} ({c.id.slice(0, 8)}...)
                      </span>
                      <span className="font-bold">₹{(c.amount_paise / 100).toFixed(2)}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Resolution Action Buttons */}
              <div className="border-t pt-4">
                <h3 className="text-sm font-semibold text-gray-800 mb-3">Choose Resolution Action:</h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <button
                    disabled={actionInProgress}
                    onClick={() => {
                      void handleCollectBalance('Cash');
                    }}
                    className="p-3 bg-green-600 hover:bg-green-700 text-white rounded text-sm font-semibold text-center"
                  >
                    Action 1: Collect Balance (Cash) &amp; Release
                  </button>
                  <button
                    disabled={actionInProgress}
                    onClick={() => {
                      void handleRefundPartial();
                    }}
                    className="p-3 bg-red-600 hover:bg-red-700 text-white rounded text-sm font-semibold text-center"
                  >
                    Action 2: Disburse Full Refund &amp; Cancel
                  </button>
                  <button
                    disabled={actionInProgress}
                    onClick={() => {
                      void handleRouteExternalReceipt();
                    }}
                    className="p-3 bg-gray-700 hover:bg-gray-800 text-white rounded text-sm font-semibold text-center"
                  >
                    Action 3: Route to External Receipt &amp; Cancel
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="text-center py-12 text-gray-400">
              Select an order from the list on the left to review captures and take action.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

