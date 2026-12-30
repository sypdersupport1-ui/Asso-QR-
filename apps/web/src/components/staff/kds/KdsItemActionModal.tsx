/**
 * apps/web/src/components/staff/kds/KdsItemActionModal.tsx
 *
 * Detailed item action modal for KDS operations:
 * - Bump status: New -> Preparing -> Ready
 * - Partial or full Handover (quantity bounded by awaiting fulfillment)
 * - Six-Stage Cancellation & Waste Recording (Option B Q-091 explicit waste capture)
 * - Independent Culinary Re-Cook food waste logging
 *
 * Authority: SP-20.2, SP-20.3, Q-091, PO-DIR-2F-IMPLEMENTATION-01
 */

import { useState, type FC } from 'react';
import type { ApiClient } from '@asso/api-client';

export interface KdsItemData {
  id: string;
  orderLineId: string;
  orderId?: string | undefined;
  itemName: string;
  modifiersSnapshot?: unknown[] | undefined;
  orderedQuantity: number;
  awaitingFulfillmentQuantity: number;
  handedOverQuantity: number;
  cancelledQuantity: number;
  status: 'New' | 'Preparing' | 'Ready' | 'HandedOver' | 'Cancelled';
}

export interface KdsItemActionModalProps {
  apiClient: ApiClient;
  outletId: string;
  ticketId: string;
  item: KdsItemData;
  fulfillmentMode?: string | null | undefined;
  assignedDeliveryStaffId?: string | null | undefined;
  deliveryStaff?: Array<{ id: string; name: string; role: string }> | undefined;
  deviceToken?: string | undefined;
  staffSessionToken?: string | undefined;
  handoverMode?: 'EXPEDITER_CONTROLLED' | 'STATION_DIRECT' | undefined;
  userRole?: string | undefined;
  onSuccess: (updatedTicket?: unknown) => void;
  onClose: () => void;
}

export const KdsItemActionModal: FC<KdsItemActionModalProps> = ({
  apiClient,
  outletId,
  ticketId,
  item,
  fulfillmentMode,
  assignedDeliveryStaffId,
  deliveryStaff = [],
  deviceToken,
  staffSessionToken,
  handoverMode = 'EXPEDITER_CONTROLLED',
  onSuccess,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<'bump' | 'handover' | 'cancel' | 'recook'>('bump');
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Handover state
  const [handoverQty, setHandoverQty] = useState<number>(item.awaitingFulfillmentQuantity || 1);
  const [receivingStaffId, setReceivingStaffId] = useState<string>(
    assignedDeliveryStaffId || deliveryStaff[0]?.id || '',
  );
  const [receivingStaffPin, setReceivingStaffPin] = useState<string>('');

  // Cancellation state
  const [cancelQty, setCancelQty] = useState<number>(1);
  const [wasteReason, setWasteReason] = useState<string>('CUSTOMER_CANCELLED');
  const [supervisorId, setSupervisorId] = useState<string>('');

  // Re-Cook waste state
  const [recookWasteQty, setRecookWasteQty] = useState<number>(1);
  const [recookWasteReason, setRecookWasteReason] = useState<string>('MISTAKE');
  const [recookStage, setRecookStage] = useState<'PREPARING' | 'READY'>('PREPARING');

  const handleBump = async (toStatus: 'Preparing' | 'Ready') => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = (await apiClient.kdsBumpItem(
        outletId,
        ticketId,
        item.id,
        { toStatus },
        { deviceToken, staffToken: staffSessionToken }
      )) as { ticket: unknown };
      onSuccess(res.ticket);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to bump item status.';
      setErrorMsg(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleHandover = async () => {
    if (fulfillmentMode === 'SeatDelivery') {
      if (!receivingStaffId) {
        setErrorMsg('Please select an eligible delivery employee.');
        return;
      }
      if (!receivingStaffPin.trim()) {
        setErrorMsg('Recipient staff PIN acknowledgement is required.');
        return;
      }
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = (await apiClient.kdsHandoverItem(
        outletId,
        ticketId,
        item.id,
        {
          handoverQuantity: handoverQty,
          ...(fulfillmentMode === 'SeatDelivery'
            ? { receivingStaffId, receivingStaffPin: receivingStaffPin.trim() }
            : {}),
        },
        { deviceToken, staffToken: staffSessionToken }
      )) as { ticket: unknown };
      onSuccess(res.ticket);
    } catch (err: unknown) {
      let code = '';
      let message = 'Handover failed.';
      if (typeof err === 'object' && err !== null) {
        const eObj = err as { code?: string; error?: { code?: string }; message?: string };
        code = eObj.error?.code ?? eObj.code ?? '';
        message = eObj.message ?? message;
      }
      if (code === 'expediter_handover_required') {
        setErrorMsg('Only Expediter or Manager may hand over items in EXPEDITER_CONTROLLED mode.');
      } else {
        setErrorMsg(message);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleCancelItem = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = (await apiClient.kdsCancelItem(
        outletId,
        ticketId,
        item.id,
        {
          cancelQuantity: cancelQty,
          wasteReasonCode: wasteReason,
          supervisorStaffId: supervisorId || undefined,
        },
        { deviceToken, staffToken: staffSessionToken }
      )) as { ticket: unknown };
      onSuccess(res.ticket);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Cancellation failed.';
      setErrorMsg(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleLogRecookWaste = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      await apiClient.kdsLogWaste(
        outletId,
        {
          orderId: item.orderId ?? '00000000-0000-0000-0000-000000000000',
          ticketId,
          orderLineId: item.orderLineId,
          ticketItemId: item.id,
          wastedQuantity: recookWasteQty,
          wasteStage: recookStage,
          wasteReasonCode: recookWasteReason,
          supervisorStaffId: supervisorId || undefined,
        },
        { deviceToken, staffToken: staffSessionToken }
      );
      onSuccess();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to log culinary waste record.';
      setErrorMsg(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="kds-action-title"
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(0, 0, 0, 0.75)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 50,
        padding: '16px',
      }}
    >
      <div
        style={{
          background: '#0f172a',
          color: '#f8fafc',
          borderRadius: '12px',
          width: '100%',
          maxWidth: '540px',
          border: '1px solid #334155',
          overflow: 'hidden',
          boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.7)',
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid #1e293b',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <div>
            <h3 id="kds-action-title" style={{ margin: 0, fontSize: '18px', fontWeight: 600 }}>
              {item.itemName}
            </h3>
            <div style={{ fontSize: '12px', color: '#94a3b8', marginTop: '2px' }}>
              Ordered: {String(item.orderedQuantity)} | Handed Over: {String(item.handedOverQuantity)} | Cancelled: {String(item.cancelledQuantity)} | Awaiting: <strong style={{ color: '#38bdf8' }}>{String(item.awaitingFulfillmentQuantity)}</strong>
            </div>
          </div>
          <button
            onClick={onClose}
            type="button"
            aria-label="Close modal"
            style={{
              background: 'transparent',
              border: 'none',
              color: '#94a3b8',
              fontSize: '22px',
              cursor: 'pointer',
            }}
          >
            ✕
          </button>
        </div>

        {/* Tab Navigation */}
        <div style={{ display: 'flex', borderBottom: '1px solid #1e293b', background: '#1e293b' }}>
          <button
            type="button"
            data-testid="tab-bump"
            onClick={() => { setActiveTab('bump'); }}
            style={{
              flex: 1,
              padding: '12px',
              border: 'none',
              background: activeTab === 'bump' ? '#0f172a' : 'transparent',
              color: activeTab === 'bump' ? '#38bdf8' : '#94a3b8',
              fontWeight: 600,
              cursor: 'pointer',
              borderBottom: activeTab === 'bump' ? '2px solid #38bdf8' : 'none',
            }}
          >
            Bump Stage
          </button>
          <button
            type="button"
            data-testid="tab-handover"
            onClick={() => { setActiveTab('handover'); }}
            style={{
              flex: 1,
              padding: '12px',
              border: 'none',
              background: activeTab === 'handover' ? '#0f172a' : 'transparent',
              color: activeTab === 'handover' ? '#38bdf8' : '#94a3b8',
              fontWeight: 600,
              cursor: 'pointer',
              borderBottom: activeTab === 'handover' ? '2px solid #38bdf8' : 'none',
            }}
          >
            Handover
          </button>
          <button
            type="button"
            data-testid="tab-cancel"
            onClick={() => { setActiveTab('cancel'); }}
            style={{
              flex: 1,
              padding: '12px',
              border: 'none',
              background: activeTab === 'cancel' ? '#0f172a' : 'transparent',
              color: activeTab === 'cancel' ? '#f87171' : '#94a3b8',
              fontWeight: 600,
              cursor: 'pointer',
              borderBottom: activeTab === 'cancel' ? '2px solid #f87171' : 'none',
            }}
          >
            Cancel / Waste
          </button>
          <button
            type="button"
            data-testid="tab-recook"
            onClick={() => { setActiveTab('recook'); }}
            style={{
              flex: 1,
              padding: '12px',
              border: 'none',
              background: activeTab === 'recook' ? '#0f172a' : 'transparent',
              color: activeTab === 'recook' ? '#f59e0b' : '#94a3b8',
              fontWeight: 600,
              cursor: 'pointer',
              borderBottom: activeTab === 'recook' ? '2px solid #f59e0b' : 'none',
            }}
          >
            Re-Cook Waste
          </button>
        </div>

        {errorMsg && (
          <div
            role="alert"
            style={{
              background: '#7f1d1d',
              color: '#fecaca',
              padding: '12px 20px',
              fontSize: '13px',
            }}
          >
            {errorMsg}
          </div>
        )}

        {/* Tab Body */}
        <div style={{ padding: '20px' }}>
          {activeTab === 'bump' && (
            <div>
              <p style={{ color: '#cbd5e1', fontSize: '14px', marginBottom: '16px' }}>
                Current Item Stage: <strong style={{ color: '#38bdf8' }}>{item.status}</strong>
              </p>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <button
                  type="button"
                  data-testid="bump-preparing-btn"
                  onClick={() => { void handleBump('Preparing'); }}
                  disabled={loading || item.status === 'Preparing' || item.status === 'Ready'}
                  style={{
                    padding: '14px',
                    borderRadius: '8px',
                    background: item.status === 'New' ? '#0284c7' : '#334155',
                    color: '#f8fafc',
                    border: 'none',
                    fontWeight: 600,
                    cursor: item.status === 'New' ? 'pointer' : 'not-allowed',
                  }}
                >
                  Start Preparing
                </button>
                <button
                  type="button"
                  data-testid="bump-ready-btn"
                  onClick={() => { void handleBump('Ready'); }}
                  disabled={loading || item.status === 'Ready'}
                  style={{
                    padding: '14px',
                    borderRadius: '8px',
                    background: item.status === 'Preparing' ? '#16a34a' : '#334155',
                    color: '#f8fafc',
                    border: 'none',
                    fontWeight: 600,
                    cursor: item.status === 'Preparing' ? 'pointer' : 'not-allowed',
                  }}
                >
                  Mark Ready
                </button>
              </div>
            </div>
          )}

          {activeTab === 'handover' && (
            <div>
              <div style={{ fontSize: '12px', color: '#94a3b8', marginBottom: '8px' }}>
                Outlet Mode: <strong>{handoverMode}</strong> (
                {handoverMode === 'EXPEDITER_CONTROLLED'
                  ? 'Expediter/Manager authority required'
                  : 'Direct line station handover permitted'}
                )
              </div>
              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', fontSize: '13px', color: '#cbd5e1', marginBottom: '6px' }}>
                  Handover Quantity (Max: {String(item.awaitingFulfillmentQuantity)})
                </label>
                <input
                  type="number"
                  min="1"
                  max={item.awaitingFulfillmentQuantity}
                  value={handoverQty}
                  onChange={(e) => { setHandoverQty(parseInt(e.target.value, 10) || 1); }}
                  data-testid="handover-qty-input"
                  style={{
                    width: '100%',
                    padding: '10px',
                    background: '#1e293b',
                    color: '#f8fafc',
                    border: '1px solid #334155',
                    borderRadius: '6px',
                  }}
                />
              </div>
              {fulfillmentMode === 'SeatDelivery' && (
                <>
                  <div style={{ marginBottom: '12px' }}>
                    <label style={{ display: 'block', fontSize: '13px', color: '#cbd5e1', marginBottom: '6px' }}>
                      Receiving Delivery Employee
                    </label>
                    <select
                      value={receivingStaffId}
                      onChange={(e) => { setReceivingStaffId(e.target.value); }}
                      disabled={Boolean(assignedDeliveryStaffId)}
                      data-testid="handover-delivery-staff-select"
                      style={{
                        width: '100%',
                        padding: '10px',
                        background: '#1e293b',
                        color: '#f8fafc',
                        border: '1px solid #334155',
                        borderRadius: '6px',
                      }}
                    >
                      <option value="">Select delivery employee...</option>
                      {deliveryStaff.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({s.role})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div style={{ marginBottom: '16px' }}>
                    <label style={{ display: 'block', fontSize: '13px', color: '#cbd5e1', marginBottom: '6px' }}>
                      Recipient Staff PIN Acknowledgement
                    </label>
                    <input
                      type="password"
                      inputMode="numeric"
                      value={receivingStaffPin}
                      onChange={(e) => { setReceivingStaffPin(e.target.value); }}
                      placeholder="Enter recipient 4-6 digit PIN"
                      data-testid="handover-delivery-pin-input"
                      style={{
                        width: '100%',
                        padding: '10px',
                        background: '#1e293b',
                        color: '#f8fafc',
                        border: '1px solid #334155',
                        borderRadius: '6px',
                      }}
                    />
                  </div>
                </>
              )}
              <button
                type="button"
                data-testid="submit-handover-btn"
                onClick={() => { void handleHandover(); }}
                disabled={loading || item.awaitingFulfillmentQuantity <= 0}
                style={{
                  width: '100%',
                  padding: '12px',
                  borderRadius: '8px',
                  background: '#059669',
                  color: '#f8fafc',
                  border: 'none',
                  fontWeight: 600,
                  cursor: item.awaitingFulfillmentQuantity > 0 ? 'pointer' : 'not-allowed',
                }}
              >
                {loading ? 'Processing Handover...' : `Confirm Handover (${String(handoverQty)})`}
              </button>
            </div>
          )}

          {activeTab === 'cancel' && (
            <div>
              <div style={{ fontSize: '12px', color: '#f87171', marginBottom: '12px' }}>
                {item.status === 'New'
                  ? 'Pre-Preparation stage: 0 culinary waste logged. Commercial quantity reduced.'
                  : 'In-Preparation/Ready stage: Culinary food waste record will be automatically generated.'}
              </div>
              <div style={{ marginBottom: '12px' }}>
                <label style={{ display: 'block', fontSize: '13px', color: '#cbd5e1', marginBottom: '6px' }}>
                  Cancel Quantity (Max: {String(item.awaitingFulfillmentQuantity)})
                </label>
                <input
                  type="number"
                  min="1"
                  max={item.awaitingFulfillmentQuantity}
                  value={cancelQty}
                  onChange={(e) => { setCancelQty(parseInt(e.target.value, 10) || 1); }}
                  data-testid="cancel-qty-input"
                  style={{
                    width: '100%',
                    padding: '10px',
                    background: '#1e293b',
                    color: '#f8fafc',
                    border: '1px solid #334155',
                    borderRadius: '6px',
                  }}
                />
              </div>
              <div style={{ marginBottom: '12px' }}>
                <label style={{ display: 'block', fontSize: '13px', color: '#cbd5e1', marginBottom: '6px' }}>
                  Waste / Cancellation Reason Code
                </label>
                <select
                  value={wasteReason}
                  onChange={(e) => { setWasteReason(e.target.value); }}
                  data-testid="cancel-reason-select"
                  style={{
                    width: '100%',
                    padding: '10px',
                    background: '#1e293b',
                    color: '#f8fafc',
                    border: '1px solid #334155',
                    borderRadius: '6px',
                  }}
                >
                  <option value="CUSTOMER_CANCELLED">CUSTOMER_CANCELLED — Guest withdrew item</option>
                  <option value="MISTAKE">MISTAKE — Cook preparation error</option>
                  <option value="DROPPED">DROPPED — Accidental floor drop</option>
                  <option value="SPOILED">SPOILED — Ingredient spoilage/off-taste</option>
                  <option value="WRONG_ORDER">WRONG_ORDER — Cooked wrong recipe/size</option>
                  <option value="OUT_OF_STOCK">OUT_OF_STOCK — Line ran out of ingredient</option>
                </select>
              </div>
              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', fontSize: '13px', color: '#cbd5e1', marginBottom: '6px' }}>
                  Supervisor Staff ID (Optional / Level 3 Dual-Custody)
                </label>
                <input
                  type="text"
                  value={supervisorId}
                  onChange={(e) => { setSupervisorId(e.target.value); }}
                  placeholder="Supervisor UUID (if required)"
                  data-testid="cancel-supervisor-input"
                  style={{
                    width: '100%',
                    padding: '10px',
                    background: '#1e293b',
                    color: '#f8fafc',
                    border: '1px solid #334155',
                    borderRadius: '6px',
                  }}
                />
              </div>
              <button
                type="button"
                data-testid="submit-cancel-btn"
                onClick={() => { void handleCancelItem(); }}
                disabled={loading || item.awaitingFulfillmentQuantity <= 0}
                style={{
                  width: '100%',
                  padding: '12px',
                  borderRadius: '8px',
                  background: '#dc2626',
                  color: '#f8fafc',
                  border: 'none',
                  fontWeight: 600,
                  cursor: item.awaitingFulfillmentQuantity > 0 ? 'pointer' : 'not-allowed',
                }}
              >
                {loading ? 'Cancelling Item...' : `Cancel & Log Waste (${String(cancelQty)})`}
              </button>
            </div>
          )}

          {activeTab === 'recook' && (
            <div>
              <div style={{ fontSize: '12px', color: '#f59e0b', marginBottom: '12px' }}>
                Culinary Re-Cook: Records physical food waste without reducing commercial customer order quantity.
              </div>
              <div style={{ marginBottom: '12px' }}>
                <label style={{ display: 'block', fontSize: '13px', color: '#cbd5e1', marginBottom: '6px' }}>
                  Wasted Physical Quantity
                </label>
                <input
                  type="number"
                  min="1"
                  value={recookWasteQty}
                  onChange={(e) => { setRecookWasteQty(parseInt(e.target.value, 10) || 1); }}
                  data-testid="recook-qty-input"
                  style={{
                    width: '100%',
                    padding: '10px',
                    background: '#1e293b',
                    color: '#f8fafc',
                    border: '1px solid #334155',
                    borderRadius: '6px',
                  }}
                />
              </div>
              <div style={{ marginBottom: '12px' }}>
                <label style={{ display: 'block', fontSize: '13px', color: '#cbd5e1', marginBottom: '6px' }}>
                  Waste Stage
                </label>
                <select
                  value={recookStage}
                  onChange={(e) => { setRecookStage(e.target.value === 'READY' ? 'READY' : 'PREPARING'); }}
                  data-testid="recook-stage-select"
                  style={{
                    width: '100%',
                    padding: '10px',
                    background: '#1e293b',
                    color: '#f8fafc',
                    border: '1px solid #334155',
                    borderRadius: '6px',
                  }}
                >
                  <option value="PREPARING">PREPARING (Burnt, spilled during cooking)</option>
                  <option value="READY">READY (Plated item damaged before pass)</option>
                </select>
              </div>
              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', fontSize: '13px', color: '#cbd5e1', marginBottom: '6px' }}>
                  Waste Reason Code
                </label>
                <select
                  value={recookWasteReason}
                  onChange={(e) => { setRecookWasteReason(e.target.value); }}
                  data-testid="recook-reason-select"
                  style={{
                    width: '100%',
                    padding: '10px',
                    background: '#1e293b',
                    color: '#f8fafc',
                    border: '1px solid #334155',
                    borderRadius: '6px',
                  }}
                >
                  <option value="MISTAKE">MISTAKE — Cooking error</option>
                  <option value="DROPPED">DROPPED — Dropped on kitchen floor</option>
                  <option value="SPOILED">SPOILED — Ingredient defect discovered</option>
                </select>
              </div>
              <button
                type="button"
                data-testid="submit-recook-btn"
                onClick={() => { void handleLogRecookWaste(); }}
                disabled={loading}
                style={{
                  width: '100%',
                  padding: '12px',
                  borderRadius: '8px',
                  background: '#d97706',
                  color: '#f8fafc',
                  border: 'none',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {loading ? 'Recording Waste...' : `Log Re-Cook Waste (${String(recookWasteQty)})`}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
