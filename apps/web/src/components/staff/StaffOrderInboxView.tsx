'use client';

/**
 * apps/web/src/components/staff/StaffOrderInboxView.tsx
 *
 * Staff POS Incoming Orders Inbox & Acceptance Switchboard.
 * Authority: Task 1.3 PO Directive, docs/openapi/staff-v1.yaml, AGENTS.md §2.1, §4, §5
 *
 * Capabilities:
 * - Lists incoming customer dine-in orders with real-time status badges.
 * - Allows staff (Cashier, Supervisor, Manager, Owner) to review items, customizations, and notes.
 * - Atomic order acceptance allocating sequential order numbers (#001) and binding bills & table sessions.
 * - Triggers immediate multi-station kitchen routing upon acceptance.
 * - Order rejection / cancellation with required reason modal.
 * - Integer paise financial totals display (₹ INR).
 * - Automatic 5-second polling for live queue synchronization.
 */

import React, { useState, useEffect, useCallback, type FC } from 'react';
import type { ApiClient, StaffOrderResponse } from '@asso/api-client';

import { formatPaiseINR } from '../../lib/customer-money';
import { StaffBillSettlementModal } from './StaffBillSettlementModal';

export interface StaffOrderInboxViewProps {
  apiClient: ApiClient;
  outletId: string;
  staffSessionToken: string;
  userRole?: string | undefined;
  staffUserId?: string | undefined;
  canWriteOff?: boolean | undefined;
  canManageDelivery?: boolean | undefined;
  canReceiveSeatDelivery?: boolean | undefined;
  onNavigateKds?: (() => void) | undefined;
}

export const StaffOrderInboxView: FC<StaffOrderInboxViewProps> = ({
  apiClient,
  outletId,
  staffSessionToken,
  userRole = 'Cashier',
  staffUserId,
  canWriteOff,
  canManageDelivery,
  canReceiveSeatDelivery = false,
  onNavigateKds,
}) => {
  const [orders, setOrders] = useState<StaffOrderResponse[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [filter, setFilter] = useState<'AwaitingStaffAcceptance' | 'ALL' | 'Released' | 'Completed' | 'Cancelled'>('AwaitingStaffAcceptance');

  // Accept modal state
  const [acceptingOrderId, setAcceptingOrderId] = useState<string | null>(null);
  const [prepMinutes, setPrepMinutes] = useState<number>(15);
  const [actionLoading, setActionLoading] = useState<boolean>(false);

  // Reject / Cancel modal state
  const [rejectingOrderId, setRejectingOrderId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState<string>('Item Out of Stock');

  // Bill & Settlement modal state
  const [settlingOrder, setSettlingOrder] = useState<StaffOrderResponse | null>(null);
  const effectiveCanWriteOff =
    canWriteOff ??
    ['Manager', 'BusinessOwner', 'RestaurantManager', 'GeneralManager', 'Admin'].includes(userRole);
  const isDeliveryManager =
    canManageDelivery ??
    ['BusinessOwner', 'Business Owner', 'RestaurantManager', 'ShiftSupervisor'].includes(userRole);

  // Cinema SeatDelivery reassignment & manager override modal state
  const [reassigningOrder, setReassigningOrder] = useState<StaffOrderResponse | null>(null);
  const [deliveryStaffOptions, setDeliveryStaffOptions] = useState<Array<{ id: string; name: string; role: string }>>([]);
  const [selectedDeliveryStaffId, setSelectedDeliveryStaffId] = useState<string>('');
  const [reassignReason, setReassignReason] = useState<string>('');
  const [overrideOrder, setOverrideOrder] = useState<StaffOrderResponse | null>(null);
  const [overrideReason, setOverrideReason] = useState<string>('');
  const [assignedDeliveries, setAssignedDeliveries] = useState<
    Array<{
      id: string;
      outletId: string;
      dailyOrderNumber: string | null;
      screenId: string | null;
      screenLabel: string | null;
      seatNumber: string | null;
      fulfillmentMode: 'SeatDelivery';
      status: string;
      kitchenHandoverCompleted: boolean;
      assignedDeliveryStaffId: string;
      deliveryAssignmentAcceptedAt: string | null;
      createdAt: string;
      releasedAt: string | null;
      items: Array<{
        itemId: string;
        itemName: string;
        quantity: number;
        notes: string | null;
        modifiersSnapshot: unknown[];
      }>;
    }>
  >([]);

  const fetchOrders = useCallback(async () => {
    try {
      setLoading(true);
      setErrorMsg(null);
      const options = filter === 'ALL' ? {} : { status: filter };
      const [res, assignedRes] = await Promise.all([
        apiClient.listStaffOrders(outletId, options, staffSessionToken),
        canReceiveSeatDelivery && typeof apiClient.listAssignedDeliveries === 'function'
          ? apiClient.listAssignedDeliveries(outletId, staffSessionToken).catch(() => ({ deliveries: [] }))
          : Promise.resolve({ deliveries: [] }),
      ]);
      setOrders(res.orders);
      setAssignedDeliveries(assignedRes.deliveries || []);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load staff orders.';
      setErrorMsg(msg);
    } finally {
      setLoading(false);
    }
  }, [apiClient, outletId, filter, staffSessionToken, canReceiveSeatDelivery]);

  useEffect(() => {
    void fetchOrders();
  }, [fetchOrders]);

  // Periodic polling every 5 seconds
  useEffect(() => {
    const interval = setInterval(() => {
      void fetchOrders();
    }, 5000);
    return () => { clearInterval(interval); };
  }, [fetchOrders]);

  const handleAcceptConfirm = async () => {
    if (!acceptingOrderId) return;
    setActionLoading(true);
    setStatusMsg(null);
    setErrorMsg(null);

    try {
      const res = await apiClient.acceptStaffOrder(
        acceptingOrderId,
        { estimated_prep_minutes: prepMinutes },
        undefined,
        staffSessionToken
      );
      setStatusMsg(`Order accepted successfully! Allocated ${res.order.dailyOrderNumber ?? '#001'} and routed to Kitchen.`);
      setAcceptingOrderId(null);
      void fetchOrders();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to accept order.';
      setErrorMsg(msg);
    } finally {
      setActionLoading(false);
    }
  };

  const handleRejectConfirm = async () => {
    if (!rejectingOrderId) return;
    setActionLoading(true);
    setStatusMsg(null);
    setErrorMsg(null);

    try {
      await apiClient.cancelStaffOrder(
        rejectingOrderId,
        { reason: rejectReason },
        undefined,
        staffSessionToken
      );
      setStatusMsg(`Order cancelled.`);
      setRejectingOrderId(null);
      void fetchOrders();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to cancel order.';
      setErrorMsg(msg);
    } finally {
      setActionLoading(false);
    }
  };

  const handleAcceptDeliveryHandover = async (order: {
    id: string;
    outletId: string;
    dailyOrderNumber?: string | null;
    screenLabel?: string | null;
    seatNumber?: string | null;
  }) => {
    setActionLoading(true);
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      await apiClient.acceptSeatDeliveryHandover(
        order.outletId || outletId,
        order.id,
        staffSessionToken,
      );
      setStatusMsg(
        `Handover accepted — Order ${order.dailyOrderNumber || order.id.slice(0, 8)} is now in your custody for ${order.screenLabel || 'Screen'} ${order.seatNumber || ''}.`,
      );
      void fetchOrders();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to accept delivery handover.';
      setErrorMsg(msg);
    } finally {
      setActionLoading(false);
    }
  };

  const handleDeliverSeatOrder = async (
    order: {
      id: string;
      outletId: string;
      dailyOrderNumber?: string | null;
      screenLabel?: string | null;
      seatNumber?: string | null;
      assignedDeliveryStaffId?: string | null;
    },
  ) => {
    if (
      isDeliveryManager &&
      order.assignedDeliveryStaffId &&
      staffUserId &&
      order.assignedDeliveryStaffId !== staffUserId &&
      'totalPaise' in order
    ) {
      setOverrideOrder(order as StaffOrderResponse);
      setOverrideReason('');
      return;
    }
    setActionLoading(true);
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      const res = await apiClient.deliverSeatOrder(
        order.outletId || outletId,
        order.id,
        undefined,
        staffSessionToken,
      );
      setStatusMsg(
        `Order ${order.dailyOrderNumber || order.id.slice(0, 8)} marked delivered to ${order.screenLabel || 'Screen'} ${order.seatNumber || ''} by ${res.order.deliveredByStaffId || staffUserId || 'staff'}.`,
      );
      void fetchOrders();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to confirm seat delivery.';
      setErrorMsg(msg);
    } finally {
      setActionLoading(false);
    }
  };

  const handleOpenReassignModal = async (order: StaffOrderResponse) => {
    if (!isDeliveryManager) return;
    setReassigningOrder(order);
    setSelectedDeliveryStaffId(order.assignedDeliveryStaffId || '');
    setReassignReason('');
    setErrorMsg(null);
    try {
      const res = await apiClient.kdsListDeliveryStaff(order.outletId || outletId, {
        staffToken: staffSessionToken,
      });
      setDeliveryStaffOptions(res.staff || []);
    } catch {
      setDeliveryStaffOptions([]);
    }
  };

  const handleConfirmReassign = async () => {
    if (!reassigningOrder || !isDeliveryManager) return;
    if (!selectedDeliveryStaffId) {
      setErrorMsg('Please select a new delivery employee.');
      return;
    }
    if (!reassignReason.trim()) {
      setErrorMsg('A mandatory reassignment reason is required.');
      return;
    }
    setActionLoading(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await apiClient.reassignSeatDelivery(
        reassigningOrder.outletId || outletId,
        reassigningOrder.id,
        { newDeliveryStaffId: selectedDeliveryStaffId, reason: reassignReason.trim() },
        staffSessionToken,
      );
      const chosen = deliveryStaffOptions.find((s) => s.id === selectedDeliveryStaffId);
      setStatusMsg(
        `Delivery reassigned for ${reassigningOrder.dailyOrderNumber || reassigningOrder.id.slice(0, 8)} to ${chosen?.name || selectedDeliveryStaffId} (${reassignReason.trim()}).`,
      );
      setReassigningOrder(null);
      setReassignReason('');
      void fetchOrders();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to reassign delivery staff.';
      setErrorMsg(msg);
    } finally {
      setActionLoading(false);
    }
  };

  const handleConfirmManagerOverride = async () => {
    if (!overrideOrder || !isDeliveryManager) return;
    if (!overrideReason.trim()) {
      setErrorMsg('A mandatory override reason is required.');
      return;
    }
    setActionLoading(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await apiClient.deliverSeatOrder(
        overrideOrder.outletId || outletId,
        overrideOrder.id,
        undefined,
        staffSessionToken,
        { managerOverride: true, overrideReason: overrideReason.trim() },
      );
      setStatusMsg(
        `Manager override delivery confirmed for ${overrideOrder.dailyOrderNumber || overrideOrder.id.slice(0, 8)} (${overrideReason.trim()}).`,
      );
      setOverrideOrder(null);
      setOverrideReason('');
      void fetchOrders();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Manager override delivery failed.';
      setErrorMsg(msg);
    } finally {
      setActionLoading(false);
    }
  };

  const filteredOrders = orders.filter((o) => {
    if (filter === 'ALL') return true;
    return o.status === filter;
  });

  const getStatusBadge = (order: StaffOrderResponse) => {
    const status = order.status;
    if (order.fulfillmentMode === 'SeatDelivery' && status === 'Released' && order.kitchenHandoverCompleted) {
      return { label: 'Ready for Seat Delivery', bg: '#FEF3C7', color: '#B45309', border: '#FDE68A' };
    }
    switch (status) {
      case 'AwaitingPayment':
        return { label: 'Pending Payment', bg: '#FEF3C7', color: '#B45309', border: '#FDE68A' };
      case 'AwaitingStaffAcceptance':
        return { label: 'Awaiting Acceptance', bg: '#FEF3C7', color: '#92400E', border: '#FDE68A' };
      case 'Released':
        return { label: 'In Kitchen (Released)', bg: '#DBEAFE', color: '#1E40AF', border: '#BFDBFE' };
      case 'Preparing':
        return { label: 'Preparing', bg: '#EDE9FE', color: '#5B21B6', border: '#DDD6FE' };
      case 'Ready':
        return { label: 'Ready for Service', bg: '#D1FAE5', color: '#065F46', border: '#A7F3D0' };
      case 'Completed':
        return { label: 'Completed', bg: '#ECFDF5', color: '#047857', border: '#A7F3D0' };
      case 'Cancelled':
      case 'Rejected':
        return { label: status, bg: '#FEE2E2', color: '#991B1B', border: '#FECACA' };
      default:
        return { label: status, bg: '#F1F5F9', color: '#475569', border: '#E2E8F0' };
    }
  };

  return (
    <div style={{ padding: '8px 0', fontFamily: 'system-ui, -apple-system, sans-serif' }}>
      {/* ── Header & Action Bar ── */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
          marginBottom: '20px',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <h1 style={{ fontSize: '22px', fontWeight: 700, margin: '0 0 4px 0', color: '#0F172A' }}>
              Incoming Orders Inbox
            </h1>
            <span
              data-testid="user-role-badge"
              style={{
                fontSize: '11px',
                padding: '2px 8px',
                borderRadius: '4px',
                backgroundColor: '#F1F5F9',
                color: '#475569',
                fontWeight: 600,
                border: '1px solid #CBD5E1',
              }}
            >
              Role: {userRole}
            </span>
          </div>
          <p style={{ fontSize: '13px', color: '#64748B', margin: 0 }}>
            Review, accept and route customer dine-in orders directly into the Kitchen Display System.
          </p>
        </div>

        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          {onNavigateKds && (
            <button
              type="button"
              onClick={onNavigateKds}
              data-testid="nav-kds-btn"
              style={{
                backgroundColor: '#1E293B',
                color: '#F8FAFC',
                border: '1px solid #334155',
                borderRadius: '6px',
                padding: '8px 14px',
                fontSize: '13px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Open Kitchen KDS →
            </button>
          )}

          <button
            type="button"
            onClick={() => void fetchOrders()}
            disabled={loading}
            data-testid="refresh-orders-btn"
            style={{
              backgroundColor: '#FFFFFF',
              color: '#334155',
              border: '1px solid #CBD5E1',
              borderRadius: '6px',
              padding: '8px 12px',
              fontSize: '13px',
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            {loading ? 'Refreshing...' : '🔄 Refresh'}
          </button>
        </div>
      </div>

      {/* ── Assigned Cinema Deliveries (Server-Filtered Delivery Employee Custody Section) ── */}
      {(() => {
        if (assignedDeliveries.length === 0) return null;
        return (
          <section
            data-testid="assigned-deliveries-section"
            style={{
              backgroundColor: '#EEF2FF',
              border: '1px solid #C7D2FE',
              borderRadius: '10px',
              padding: '14px 16px',
              marginBottom: '16px',
            }}
          >
            <h2 style={{ margin: '0 0 10px 0', fontSize: '14px', fontWeight: 700, color: '#312E81' }}>
              My Assigned Cinema Deliveries ({assignedDeliveries.length})
            </h2>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {assignedDeliveries.map((o) => {
                const isAccepted = Boolean(o.deliveryAssignmentAcceptedAt);
                return (
                  <div
                    key={o.id}
                    data-testid={`assigned-delivery-card-${o.id}`}
                    style={{
                      backgroundColor: '#FFFFFF',
                      border: '1px solid #E2E8F0',
                      borderRadius: '8px',
                      padding: '10px 12px',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: '8px',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: '13px', fontWeight: 700, color: '#0F172A' }}>
                        {o.dailyOrderNumber || `#${o.id.slice(0, 8)}`} • {o.screenLabel || 'Screen'} • Seat {o.seatNumber || '—'}
                      </div>
                      <div style={{ fontSize: '12px', color: '#475569' }}>
                        {o.items.map((it) => `${it.quantity}× ${it.itemName}`).join(', ')} •{' '}
                        <strong>{isAccepted ? 'Accepted — In Custody' : 'Assigned — Awaiting Acceptance'}</strong>
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: '8px' }}>
                      {!isAccepted ? (
                        <button
                          type="button"
                          data-testid={`accept-handover-btn-${o.id}`}
                          disabled={actionLoading}
                          onClick={() => { void handleAcceptDeliveryHandover(o); }}
                          style={{
                            backgroundColor: '#4F46E5',
                            color: '#FFFFFF',
                            border: 'none',
                            borderRadius: '6px',
                            padding: '6px 12px',
                            fontSize: '12px',
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          Accept Handover
                        </button>
                      ) : (
                        <button
                          type="button"
                          data-testid={`assigned-deliver-btn-${o.id}`}
                          disabled={actionLoading}
                          onClick={() => { void handleDeliverSeatOrder(o); }}
                          style={{
                            backgroundColor: '#059669',
                            color: '#FFFFFF',
                            border: 'none',
                            borderRadius: '6px',
                            padding: '6px 12px',
                            fontSize: '12px',
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          Mark Delivered to Seat
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })()}

      {/* ── Status Messages ── */}
      {statusMsg && (
        <div
          role="status"
          style={{
            backgroundColor: '#ECFDF5',
            color: '#065F46',
            border: '1px solid #A7F3D0',
            padding: '10px 16px',
            borderRadius: '6px',
            marginBottom: '16px',
            fontSize: '13px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <span>✓ {statusMsg}</span>
          <button
            onClick={() => { setStatusMsg(null); }}
            type="button"
            style={{ background: 'transparent', border: 'none', color: '#065F46', cursor: 'pointer' }}
          >
            ✕
          </button>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          style={{
            backgroundColor: '#FEF2F2',
            color: '#991B1B',
            border: '1px solid #FECACA',
            padding: '10px 16px',
            borderRadius: '6px',
            marginBottom: '16px',
            fontSize: '13px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <span>⚠️ {errorMsg}</span>
          <button
            onClick={() => { setErrorMsg(null); }}
            type="button"
            style={{ background: 'transparent', border: 'none', color: '#991B1B', cursor: 'pointer' }}
          >
            ✕
          </button>
        </div>
      )}

      {/* ── Filter Tabs ── */}
      <div style={{ display: 'flex', gap: '8px', marginBottom: '20px', borderBottom: '1px solid #E2E8F0', paddingBottom: '8px', overflowX: 'auto' }}>
        {(
          [
            { key: 'AwaitingStaffAcceptance', label: 'Pending Acceptance' },
            { key: 'Released', label: 'In Kitchen' },
            { key: 'Completed', label: 'Completed' },
            { key: 'Cancelled', label: 'Cancelled' },
            { key: 'ALL', label: 'All Orders' },
          ] as const
        ).map((tab) => {
          const isActive = filter === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              data-testid={`filter-${tab.key.toLowerCase()}`}
              onClick={() => { setFilter(tab.key); }}
              style={{
                backgroundColor: isActive ? '#2563EB' : '#F8FAFC',
                color: isActive ? '#FFFFFF' : '#475569',
                border: `1px solid ${isActive ? '#2563EB' : '#CBD5E1'}`,
                borderRadius: '6px',
                padding: '6px 14px',
                fontSize: '12px',
                fontWeight: isActive ? 600 : 500,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* ── Orders List / Grid ── */}
      {loading && filteredOrders.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '60px 20px', color: '#64748B' }}>
          Loading staff orders for outlet...
        </div>
      ) : filteredOrders.length === 0 ? (
        <div
          data-testid="empty-orders-view"
          style={{
            textAlign: 'center',
            padding: '60px 20px',
            backgroundColor: '#F8FAFC',
            borderRadius: '12px',
            border: '1px dashed #CBD5E1',
            margin: '20px 0',
          }}
        >
          <div style={{ fontSize: '32px', marginBottom: '8px' }}>📋</div>
          <h3 style={{ margin: '0 0 6px 0', fontSize: '16px', color: '#1E293B' }}>
            Zero Orders in &quot;{filter === 'ALL' ? 'All' : filter}&quot;
          </h3>
          <p style={{ margin: 0, fontSize: '13px', color: '#64748B' }}>
            When customers place orders at tables, they will appear here in real-time.
          </p>
        </div>
      ) : (
        <div
          data-testid="orders-grid"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))',
            gap: '16px',
          }}
        >
          {filteredOrders.map((order) => {
            const badge = getStatusBadge(order);
            const contextLabel = order.serviceContext.label;
            const isPaid = order.paymentStatus === 'Paid' ||
              order.paymentStatus === 'Paid in Full' ||
              (order.totalReceivedPaise !== undefined && order.totalReceivedPaise !== null && order.totalReceivedPaise >= order.totalPaise);
            const isPartial = !isPaid && (order.totalReceivedPaise !== undefined && order.totalReceivedPaise !== null && order.totalReceivedPaise > 0);
            const paymentBadge = isPaid
              ? { label: 'Paid in Full', bg: '#D1FAE5', color: '#065F46', border: '#A7F3D0' }
              : isPartial
              ? { label: 'Partially Paid', bg: '#FEF3C7', color: '#92400E', border: '#FDE68A' }
              : { label: 'Pending Payment', bg: '#F1F5F9', color: '#475569', border: '#CBD5E1' };

            const dailyNum = order.dailyOrderNumber ?? (
              order.status === 'AwaitingPayment'
                ? 'Pending Payment'
                : order.status === 'AwaitingStaffAcceptance'
                ? 'Awaiting Acceptance'
                : order.status === 'Released'
                ? 'In Kitchen'
                : order.status === 'Completed'
                ? 'Completed'
                : order.status === 'Cancelled' || order.status === 'Rejected'
                ? 'Cancelled'
                : 'Order'
            );
            const isPending = order.status === 'AwaitingStaffAcceptance';

            return (
              <div
                key={order.id}
                data-testid={`order-card-${order.id}`}
                style={{
                  backgroundColor: '#FFFFFF',
                  borderRadius: '10px',
                  border: isPending ? '2px solid #F59E0B' : '1px solid #E2E8F0',
                  boxShadow: isPending ? '0 4px 12px rgba(245, 158, 11, 0.1)' : '0 1px 3px rgba(0,0,0,0.05)',
                  overflow: 'hidden',
                  display: 'flex',
                  flexDirection: 'column',
                }}
              >
                {/* Order Header */}
                <div
                  style={{
                    backgroundColor: isPending ? '#FFFBEB' : '#F8FAFC',
                    padding: '12px 16px',
                    borderBottom: '1px solid #E2E8F0',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '8px',
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <span style={{ fontSize: '15px', fontWeight: 800, color: '#0F172A' }}>
                        {dailyNum}
                      </span>
                      {order.seatNumber ? (
                        <span
                          data-testid={`staff-order-cinema-destination-${order.id}`}
                          style={{
                            backgroundColor: '#312E81',
                            color: '#EEF2FF',
                            fontSize: '11px',
                            fontWeight: 700,
                            padding: '2px 8px',
                            borderRadius: '4px',
                          }}
                        >
                          🎬 {order.screenLabel ?? 'Screen'} • Seat {order.seatNumber}
                        </span>
                      ) : (
                        <span
                          style={{
                            backgroundColor: '#1E293B',
                            color: '#F8FAFC',
                            fontSize: '11px',
                            fontWeight: 700,
                            padding: '2px 8px',
                            borderRadius: '4px',
                          }}
                        >
                          {contextLabel}
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: '11px', color: '#64748B', marginTop: '2px' }}>
                      Placed: {new Date(order.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    {/* Separate Payment Status Display (Section 4) */}
                    <span
                      data-testid={`order-payment-status-${order.id}`}
                      style={{
                        backgroundColor: paymentBadge.bg,
                        color: paymentBadge.color,
                        border: `1px solid ${paymentBadge.border}`,
                        fontSize: '11px',
                        fontWeight: 700,
                        padding: '3px 8px',
                        borderRadius: '12px',
                      }}
                    >
                      {paymentBadge.label}
                    </span>

                    {/* Acceptance / Lifecycle Status Display (Section 4) */}
                    <span
                      data-testid={`order-status-${order.id}`}
                      style={{
                        backgroundColor: badge.bg,
                        color: badge.color,
                        border: `1px solid ${badge.border}`,
                        fontSize: '11px',
                        fontWeight: 700,
                        padding: '3px 8px',
                        borderRadius: '12px',
                      }}
                    >
                      {badge.label}
                    </span>
                  </div>
                </div>

                {/* Items List */}
                <div style={{ padding: '14px 16px', flex: 1 }}>
                  <div style={{ fontSize: '12px', fontWeight: 700, color: '#475569', marginBottom: '8px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    Order Items ({order.items.reduce((acc, i) => acc + i.quantity, 0)})
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {order.items.map((item, idx) => (
                      <div
                        key={`${item.itemId}-${String(idx)}`}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'flex-start',
                          fontSize: '13px',
                          paddingBottom: '6px',
                          borderBottom: '1px dashed #F1F5F9',
                        }}
                      >
                        <div>
                          <span style={{ fontWeight: 700, color: '#0F172A', marginRight: '6px' }}>
                            {item.quantity}×
                          </span>
                          <span style={{ color: '#1E293B', fontWeight: 500 }}>
                            {item.itemName}
                          </span>
                          {item.notes && (
                            <div style={{ fontSize: '11px', color: '#64748B', marginTop: '2px', fontStyle: 'italic' }}>
                              Note: {item.notes}
                            </div>
                          )}
                        </div>
                        <span style={{ fontWeight: 600, color: '#334155' }}>
                          {formatPaiseINR(item.lineSubtotalPaise)}
                        </span>
                      </div>
                    ))}
                  </div>

                  {order.customerNotes && (
                    <div
                      style={{
                        marginTop: '12px',
                        padding: '8px 10px',
                        backgroundColor: '#FEF3C7',
                        borderRadius: '6px',
                        fontSize: '12px',
                        color: '#92400E',
                        fontWeight: 500,
                      }}
                    >
                      💬 <strong>Customer Note:</strong> {order.customerNotes}
                    </div>
                  )}
                </div>

                {/* Order Footer & Actions */}
                <div
                  style={{
                    backgroundColor: '#F8FAFC',
                    padding: '12px 16px',
                    borderTop: '1px solid #E2E8F0',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}
                >
                  <div>
                    <div style={{ fontSize: '11px', color: '#64748B' }}>Total Payable</div>
                    <div style={{ fontSize: '16px', fontWeight: 800, color: '#0F172A' }}>
                      {formatPaiseINR(order.totalPaise)}
                    </div>
                  </div>

                  {isPending ? (
                    <div style={{ display: 'flex', gap: '8px' }}>
                      <button
                        type="button"
                        data-testid={`reject-order-${order.id}`}
                        onClick={() => { setRejectingOrderId(order.id); }}
                        disabled={actionLoading}
                        style={{
                          backgroundColor: '#FEE2E2',
                          color: '#991B1B',
                          border: '1px solid #FECACA',
                          borderRadius: '6px',
                          padding: '6px 12px',
                          fontSize: '12px',
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        Reject
                      </button>

                      <button
                        type="button"
                        data-testid={`accept-order-${order.id}`}
                        onClick={() => { setAcceptingOrderId(order.id); }}
                        disabled={actionLoading}
                        style={{
                          backgroundColor: '#059669',
                          color: '#FFFFFF',
                          border: 'none',
                          borderRadius: '6px',
                          padding: '6px 14px',
                          fontSize: '12px',
                          fontWeight: 700,
                          cursor: 'pointer',
                          boxShadow: '0 1px 2px rgba(0,0,0,0.1)',
                        }}
                      >
                        Accept Order ✓
                      </button>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      {order.status === 'Released' && !(order.fulfillmentMode === 'SeatDelivery' && order.kitchenHandoverCompleted) && (
                        <span style={{ fontSize: '12px', color: '#2563EB', fontWeight: 600 }}>
                          Cooking in Kitchen 👨‍🍳
                        </span>
                      )}
                      {order.status === 'Released' && order.fulfillmentMode === 'SeatDelivery' && order.kitchenHandoverCompleted && (
                        <>
                          <span
                            data-testid={`assigned-delivery-staff-${order.id}`}
                            style={{ fontSize: '12px', color: '#B45309', fontWeight: 700 }}
                          >
                            {order.assignedDeliveryStaffName || order.assignedDeliveryStaffId
                              ? `Assigned to ${order.assignedDeliveryStaffName || order.assignedDeliveryStaffId} — ${
                                  order.deliveryAssignmentAcceptedAt ? 'Accepted — In Custody' : 'Awaiting Acceptance'
                                }`
                              : 'Handed Over — Unassigned'}
                          </span>
                          {order.assignedDeliveryStaffId &&
                            staffUserId &&
                            order.assignedDeliveryStaffId === staffUserId &&
                            !order.deliveryAssignmentAcceptedAt && (
                              <button
                                type="button"
                                data-testid={`accept-handover-inline-${order.id}`}
                                onClick={() => { void handleAcceptDeliveryHandover(order); }}
                                disabled={actionLoading}
                                style={{
                                  backgroundColor: '#4F46E5',
                                  color: '#FFFFFF',
                                  border: 'none',
                                  borderRadius: '6px',
                                  padding: '6px 12px',
                                  fontSize: '12px',
                                  fontWeight: 700,
                                  cursor: 'pointer',
                                }}
                              >
                                Accept Handover
                              </button>
                            )}
                          {(!order.assignedDeliveryStaffId ||
                            (staffUserId &&
                              order.assignedDeliveryStaffId === staffUserId &&
                              Boolean(order.deliveryAssignmentAcceptedAt))) && (
                            <button
                              type="button"
                              data-testid={`deliver-seat-order-${order.id}`}
                              onClick={() => handleDeliverSeatOrder(order)}
                              disabled={actionLoading}
                              style={{
                                backgroundColor: '#059669',
                                color: '#FFFFFF',
                                border: 'none',
                                borderRadius: '6px',
                                padding: '6px 12px',
                                fontSize: '12px',
                                fontWeight: 700,
                                cursor: 'pointer',
                              }}
                            >
                              Mark Delivered to Seat
                            </button>
                          )}
                          {isDeliveryManager && (
                            <>
                              <button
                                type="button"
                                data-testid={`reassign-delivery-btn-${order.id}`}
                                onClick={() => { void handleOpenReassignModal(order); }}
                                disabled={actionLoading}
                                style={{
                                  backgroundColor: '#FFFFFF',
                                  color: '#1E293B',
                                  border: '1px solid #CBD5E1',
                                  borderRadius: '6px',
                                  padding: '6px 10px',
                                  fontSize: '12px',
                                  fontWeight: 600,
                                  cursor: 'pointer',
                                }}
                              >
                                Reassign Delivery
                              </button>
                              <button
                                type="button"
                                data-testid={`manager-override-deliver-btn-${order.id}`}
                                onClick={() => {
                                  setOverrideOrder(order);
                                  setOverrideReason('');
                                  setErrorMsg(null);
                                }}
                                disabled={actionLoading}
                                style={{
                                  backgroundColor: '#FEF3C7',
                                  color: '#92400E',
                                  border: '1px solid #FDE68A',
                                  borderRadius: '6px',
                                  padding: '6px 10px',
                                  fontSize: '12px',
                                  fontWeight: 600,
                                  cursor: 'pointer',
                                }}
                              >
                                Manager Override
                              </button>
                            </>
                          )}
                        </>
                      )}
                      {order.status === 'Completed' && (
                        <span
                          data-testid={`completed-delivery-attribution-${order.id}`}
                          style={{ fontSize: '12px', color: '#059669', fontWeight: 600 }}
                        >
                          {order.fulfillmentMode === 'SeatDelivery'
                            ? `Delivered to Seat ✓${order.deliveredByStaffName || order.deliveredByStaffId ? ` by ${order.deliveredByStaffName || order.deliveredByStaffId}` : ''}`
                            : 'Served ✓'}
                        </span>
                      )}
                      {(order.status === 'Cancelled' || order.status === 'Rejected') && (
                        <span style={{ fontSize: '12px', color: '#991B1B', fontWeight: 600 }}>
                          Cancelled / Rejected ✕
                        </span>
                      )}
                      {order.billId && (
                        <button
                          type="button"
                          data-testid={`open-bill-settlement-${order.id}`}
                          onClick={() => { setSettlingOrder(order); }}
                          style={{
                            backgroundColor: '#0F172A',
                            color: '#FFFFFF',
                            border: 'none',
                            borderRadius: '6px',
                            padding: '6px 12px',
                            fontSize: '12px',
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          Bill &amp; Payment
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ── Reassign Delivery Modal (Managers Only) ── */}
      {reassigningOrder && isDeliveryManager && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="reassign-delivery-modal"
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.6)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 50,
            padding: '16px',
          }}
        >
          <div style={{ backgroundColor: '#FFFFFF', borderRadius: '12px', maxWidth: '420px', width: '100%', padding: '24px' }}>
            <h2 style={{ margin: '0 0 8px 0', fontSize: '18px', fontWeight: 700, color: '#0F172A' }}>
              Reassign Delivery Employee
            </h2>
            <p style={{ margin: '0 0 14px 0', fontSize: '13px', color: '#64748B' }}>
              Order {reassigningOrder.dailyOrderNumber || reassigningOrder.id.slice(0, 8)} • {reassigningOrder.screenLabel || 'Screen'} {reassigningOrder.seatNumber || ''}
            </p>
            <div style={{ marginBottom: '12px' }}>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#334155', marginBottom: '4px' }}>
                New Delivery Employee
              </label>
              <select
                value={selectedDeliveryStaffId}
                onChange={(e) => { setSelectedDeliveryStaffId(e.target.value); }}
                data-testid="reassign-delivery-staff-select"
                style={{ width: '100%', padding: '8px 10px', border: '1px solid #CBD5E1', borderRadius: '6px', fontSize: '13px' }}
              >
                <option value="">Select eligible delivery employee...</option>
                {deliveryStaffOptions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.role})
                  </option>
                ))}
              </select>
            </div>
            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#334155', marginBottom: '4px' }}>
                Mandatory Reassignment Reason
              </label>
              <input
                type="text"
                value={reassignReason}
                onChange={(e) => { setReassignReason(e.target.value); }}
                placeholder="Enter reason for reassignment..."
                data-testid="reassign-delivery-reason-input"
                style={{ width: '100%', padding: '8px 10px', border: '1px solid #CBD5E1', borderRadius: '6px', fontSize: '13px' }}
              />
            </div>
            <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
              <button
                type="button"
                onClick={() => { setReassigningOrder(null); }}
                style={{ padding: '8px 14px', borderRadius: '6px', border: '1px solid #CBD5E1', backgroundColor: '#FFFFFF', cursor: 'pointer', fontSize: '13px' }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={actionLoading}
                data-testid="confirm-reassign-delivery-btn"
                onClick={() => { void handleConfirmReassign(); }}
                style={{ padding: '8px 14px', borderRadius: '6px', border: 'none', backgroundColor: '#0F172A', color: '#FFFFFF', fontWeight: 600, cursor: 'pointer', fontSize: '13px' }}
              >
                {actionLoading ? 'Reassigning...' : 'Confirm Reassignment'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Manager Override Delivery Modal (Managers Only) ── */}
      {overrideOrder && isDeliveryManager && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="manager-override-delivery-modal"
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.6)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 50,
            padding: '16px',
          }}
        >
          <div style={{ backgroundColor: '#FFFFFF', borderRadius: '12px', maxWidth: '420px', width: '100%', padding: '24px' }}>
            <h2 style={{ margin: '0 0 8px 0', fontSize: '18px', fontWeight: 700, color: '#0F172A' }}>
              Manager Override Seat Delivery
            </h2>
            <p style={{ margin: '0 0 14px 0', fontSize: '13px', color: '#64748B' }}>
              Assigned Runner: {overrideOrder.assignedDeliveryStaffName || overrideOrder.assignedDeliveryStaffId || 'Unknown'}
            </p>
            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#334155', marginBottom: '4px' }}>
                Mandatory Override Reason
              </label>
              <input
                type="text"
                value={overrideReason}
                onChange={(e) => { setOverrideReason(e.target.value); }}
                placeholder="Enter reason for manager override..."
                data-testid="manager-override-reason-input"
                style={{ width: '100%', padding: '8px 10px', border: '1px solid #CBD5E1', borderRadius: '6px', fontSize: '13px' }}
              />
            </div>
            <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
              <button
                type="button"
                onClick={() => { setOverrideOrder(null); }}
                style={{ padding: '8px 14px', borderRadius: '6px', border: '1px solid #CBD5E1', backgroundColor: '#FFFFFF', cursor: 'pointer', fontSize: '13px' }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={actionLoading}
                data-testid="confirm-manager-override-btn"
                onClick={() => { void handleConfirmManagerOverride(); }}
                style={{ padding: '8px 14px', borderRadius: '6px', border: 'none', backgroundColor: '#059669', color: '#FFFFFF', fontWeight: 600, cursor: 'pointer', fontSize: '13px' }}
              >
                {actionLoading ? 'Confirming...' : 'Confirm Override Delivery'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Accept Order Modal ── */}
      {acceptingOrderId && (
        <div
          role="dialog"
          aria-modal="true"
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.6)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 50,
            padding: '16px',
          }}
        >
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '12px',
              maxWidth: '440px',
              width: '100%',
              padding: '24px',
              boxShadow: '0 20px 25px -5px rgba(0,0,0,0.2)',
            }}
          >
            <h2 style={{ margin: '0 0 8px 0', fontSize: '18px', fontWeight: 700, color: '#0F172A' }}>
              Accept Customer Order
            </h2>
            <p style={{ margin: '0 0 16px 0', fontSize: '13px', color: '#64748B' }}>
              Accepting will allocate a daily sequential order number, bind the bill & table session, and release tickets to the Kitchen Display System (KDS).
            </p>

            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#334155', marginBottom: '6px' }}>
                Estimated Preparation Time (minutes):
              </label>
              <input
                type="number"
                min={5}
                max={90}
                value={prepMinutes}
                onChange={(e) => { setPrepMinutes(parseInt(e.target.value, 10) || 15); }}
                data-testid="prep-minutes-input"
                style={{
                  width: '100%',
                  padding: '8px 12px',
                  borderRadius: '6px',
                  border: '1px solid #CBD5E1',
                  fontSize: '14px',
                  boxSizing: 'border-box',
                }}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button
                type="button"
                onClick={() => { setAcceptingOrderId(null); }}
                disabled={actionLoading}
                style={{
                  backgroundColor: '#FFFFFF',
                  color: '#475569',
                  border: '1px solid #CBD5E1',
                  borderRadius: '6px',
                  padding: '8px 14px',
                  fontSize: '13px',
                  fontWeight: 500,
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>

              <button
                type="button"
                onClick={() => void handleAcceptConfirm()}
                disabled={actionLoading}
                data-testid="confirm-accept-btn"
                style={{
                  backgroundColor: '#059669',
                  color: '#FFFFFF',
                  border: 'none',
                  borderRadius: '6px',
                  padding: '8px 16px',
                  fontSize: '13px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {actionLoading ? 'Releasing...' : 'Confirm & Release to Kitchen'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Reject Order Modal ── */}
      {rejectingOrderId && (
        <div
          role="dialog"
          aria-modal="true"
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.6)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 50,
            padding: '16px',
          }}
        >
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '12px',
              maxWidth: '440px',
              width: '100%',
              padding: '24px',
              boxShadow: '0 20px 25px -5px rgba(0,0,0,0.2)',
            }}
          >
            <h2 style={{ margin: '0 0 8px 0', fontSize: '18px', fontWeight: 700, color: '#991B1B' }}>
              Reject / Cancel Order
            </h2>
            <p style={{ margin: '0 0 16px 0', fontSize: '13px', color: '#64748B' }}>
              Please specify the operational reason for rejecting this order.
            </p>

            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#334155', marginBottom: '6px' }}>
                Rejection Reason:
              </label>
              <select
                value={rejectReason}
                onChange={(e) => { setRejectReason(e.target.value); }}
                style={{
                  width: '100%',
                  padding: '8px 12px',
                  borderRadius: '6px',
                  border: '1px solid #CBD5E1',
                  fontSize: '14px',
                  boxSizing: 'border-box',
                }}
              >
                <option value="Item Out of Stock">Item Out of Stock</option>
                <option value="Kitchen at Capacity">Kitchen at Capacity</option>
                <option value="Customer Requested Cancellation">Customer Requested Cancellation</option>
                <option value="Closing Time Exceeded">Closing Time Exceeded</option>
                <option value="Other">Other Reason</option>
              </select>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button
                type="button"
                onClick={() => { setRejectingOrderId(null); }}
                disabled={actionLoading}
                style={{
                  backgroundColor: '#FFFFFF',
                  color: '#475569',
                  border: '1px solid #CBD5E1',
                  borderRadius: '6px',
                  padding: '8px 14px',
                  fontSize: '13px',
                  fontWeight: 500,
                  cursor: 'pointer',
                }}
              >
                Back
              </button>

              <button
                type="button"
                onClick={() => void handleRejectConfirm()}
                disabled={actionLoading}
                data-testid="confirm-reject-btn"
                style={{
                  backgroundColor: '#DC2626',
                  color: '#FFFFFF',
                  border: 'none',
                  borderRadius: '6px',
                  padding: '8px 16px',
                  fontSize: '13px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {actionLoading ? 'Cancelling...' : 'Confirm Rejection'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Bill Payment, Settlement, Write-Off & Turnover Modal ── */}
      {settlingOrder && (
        <StaffBillSettlementModal
          apiClient={apiClient}
          order={settlingOrder}
          outletId={outletId}
          staffSessionToken={staffSessionToken}
          staffUserId={staffUserId}
          canWriteOff={effectiveCanWriteOff}
          onClose={() => { setSettlingOrder(null); }}
          onUpdated={() => { void fetchOrders(); }}
        />
      )}
    </div>
  );
};
