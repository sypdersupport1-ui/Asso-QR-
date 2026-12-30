/**
 * apps/web/src/components/staff/kds/KdsDisplayView.tsx
 *
 * Main Kitchen Display System (KDS) Screen for Station Operators & Expediters.
 * Authority: SP-20.1, SP-20.2, SP-20.3, SP-20.4, PO-DIR-2F-IMPLEMENTATION-01
 *
 * Capabilities:
 * - Station header with operator switch pad modal & pairing token status.
 * - Live ticket cards grid with elapsed timer & RUSH priority badges.
 * - Single-tap quick item bumping (New -> Preparing -> Ready).
 * - Expediter / Line Handover authority enforcement.
 * - Item-level Action Modal for Partial Handover, 6-Stage Cancellation, and Re-Cook Waste.
 * - Commit-ordered sequence polling recovery.
 */

import type { ApiClient } from '@asso/api-client';
import { useState, useEffect, useCallback, useMemo, useRef, type FC } from 'react';

import { isLocalMockMode } from '../../../lib/customer-api';
import { getMockKdsOperators } from '../../../lib/mock-dev-controls';
import { KdsItemActionModal, type KdsItemData } from './KdsItemActionModal';
import { OperatorPinPad } from './OperatorPinPad';

export interface KdsTicketItemModifier {
  name?: string | undefined;
  modifierGroupId?: string | undefined;
  modifierOptionId?: string | undefined;
  groupNameSnapshot?: string | undefined;
  optionNameSnapshot?: string | undefined;
  selectedQuantity?: number | undefined;
  groupDisplayOrder?: number | undefined;
  optionDisplayOrder?: number | undefined;
}

export interface KdsTicketItem {
  id: string;
  orderLineId: string;
  orderId?: string | undefined;
  itemName: string;
  modifiersSnapshot?: KdsTicketItemModifier[] | undefined;
  orderedQuantity: number;
  awaitingFulfillmentQuantity: number;
  handedOverQuantity: number;
  cancelledQuantity: number;
  status: 'New' | 'Preparing' | 'Ready' | 'HandedOver' | 'Cancelled';
}

export interface KdsTicket {
  id: string;
  dailyOrderNumber?: number | string;
  contextLabel?: string;
  screenLabel?: string | null;
  seatNumber?: string | null;
  fulfillmentMode?: string | null;
  assignedDeliveryStaffId?: string | null;
  isRush?: boolean;
  status: 'New' | 'Preparing' | 'Ready' | 'HandedOver' | 'Cancelled';
  createdAt: string;
  customerNotes?: string | null;
  items?: KdsTicketItem[];
}

export interface KdsDisplayViewProps {
  apiClient: ApiClient;
  outletId: string;
  stationId: string;
  stationName?: string | undefined;
  stationCode?: string | undefined;
  stationType?: ('PREPARATION' | 'EXPEDITER') | undefined;
  deviceToken?: string | undefined;
  staffSessionToken?: string | undefined;
  userRole?: string | undefined;
  availableStaff?: { id: string; name: string; role: string }[] | undefined;
  handoverMode?: ('EXPEDITER_CONTROLLED' | 'STATION_DIRECT') | undefined;
  onNavigateStations?: (() => void) | undefined;
}

export const KdsDisplayView: FC<KdsDisplayViewProps> = ({
  apiClient,
  outletId,
  stationId,
  stationName = 'Kitchen Station',
  stationCode = 'LINE',
  stationType = 'PREPARATION',
  deviceToken,
  staffSessionToken,
  userRole = 'Kitchen',
  availableStaff: propAvailableStaff,
  handoverMode = 'EXPEDITER_CONTROLLED',
  onNavigateStations,
}) => {
  const stationMeta = {
    code: stationCode,
    name: stationName,
  };

  const [outletDeliveryStaff, setOutletDeliveryStaff] = useState<Array<{ id: string; name: string; role: string }>>([]);

  // Authorized station operators:
  // In mock mode, provide authorized kitchen operators belonging to the active outlet;
  // in live mode, use propAvailableStaff or outlet-scoped delivery staff fetched from the API.
  const effectiveAvailableStaff = useMemo(() => {
    if (propAvailableStaff && propAvailableStaff.length > 0) {
      return propAvailableStaff;
    }
    if (isLocalMockMode()) {
      return getMockKdsOperators(outletId).map(({ id, name, role }) => ({ id, name, role }));
    }
    return outletDeliveryStaff;
  }, [propAvailableStaff, outletId, outletDeliveryStaff]);
  const [tickets, setTickets] = useState<KdsTicket[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedFilter, setSelectedFilter] = useState<'ALL' | 'NEW' | 'PREPARING' | 'READY'>('ALL');

  // Active Operator State
  const [currentOperator, setCurrentOperator] = useState<{
    staffUserId: string;
    staffName: string;
    staffRole: string;
  } | null>(null);
  const [showPinPad, setShowPinPad] = useState<boolean>(false);

  // Selected item modal state
  const [selectedItemAction, setSelectedItemAction] = useState<{
    ticketId: string;
    fulfillmentMode?: string | null | undefined;
    assignedDeliveryStaffId?: string | null | undefined;
    item: KdsItemData;
  } | null>(null);

  // Whole-ticket SeatDelivery handover modal state
  const [seatHandoverTicket, setSeatHandoverTicket] = useState<KdsTicket | null>(null);
  const [seatReceivingStaffId, setSeatReceivingStaffId] = useState<string>('');
  const [seatReceivingPin, setSeatReceivingPin] = useState<string>('');
  const [seatHandoverSubmitting, setSeatHandoverSubmitting] = useState<boolean>(false);

  // Fetch outlet-scoped eligible delivery staff in live mode (supports HttpOnly cookie bridge via credentials: 'include')
  useEffect(() => {
    if (isLocalMockMode() || !outletId) {
      setOutletDeliveryStaff([]);
      return;
    }
    let cancelled = false;
    setOutletDeliveryStaff([]);
    void apiClient
      .kdsListDeliveryStaff(outletId, { deviceToken, staffToken: staffSessionToken })
      .then((res) => {
        if (!cancelled) {
          setOutletDeliveryStaff(Array.isArray(res?.staff) ? res.staff : []);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setOutletDeliveryStaff([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [apiClient, outletId, deviceToken, staffSessionToken]);

  // Sequence tracking for SSE / polling
  const [lastSequence, setLastSequence] = useState<string>('0');
  const lastSequenceRef = useRef<string>('0');
  const isPollingRef = useRef<boolean>(false);

  // Fetch initial station tickets
  const fetchTickets = useCallback(async () => {
    try {
      setLoading(true);
      setErrorMsg(null);
      const res = (await apiClient.kdsListTickets(
        outletId,
        { stationId },
        { deviceToken, staffToken: staffSessionToken }
      )) as { tickets?: KdsTicket[] };
      setTickets(res.tickets ?? []);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load station kitchen tickets.';
      setErrorMsg(msg);
    } finally {
      setLoading(false);
    }
  }, [apiClient, outletId, stationId, deviceToken, staffSessionToken]);

  // Periodic polling for events with monotonic cursor management
  const pollEvents = useCallback(async () => {
    if (isPollingRef.current) return;
    isPollingRef.current = true;

    try {
      const currentCursor = lastSequenceRef.current;
      const res = (await apiClient.kdsPollEvents(
        outletId,
        stationId,
        { sinceSequence: currentCursor, limit: 50 },
        { deviceToken, staffToken: staffSessionToken }
      )) as { events?: unknown[]; latestSequence: string };

      // Update cursor monotonically from authoritative latestSequence
      if (typeof res.latestSequence === 'string') {
        const nextSeqNum = parseInt(res.latestSequence, 10);
        const curSeqNum = parseInt(lastSequenceRef.current, 10) || 0;
        if (!Number.isNaN(nextSeqNum) && nextSeqNum >= curSeqNum) {
          lastSequenceRef.current = String(nextSeqNum);
          setLastSequence(String(nextSeqNum));
        }
      }

      // Refresh ticket board only when new events were returned
      if (res.events && res.events.length > 0) {
        const tRes = (await apiClient.kdsListTickets(
          outletId,
          { stationId },
          { deviceToken, staffToken: staffSessionToken }
        )) as { tickets?: KdsTicket[] };
        setTickets(tRes.tickets ?? []);
      }
    } catch {
      // Background poll silently fails without disrupting screen
    } finally {
      isPollingRef.current = false;
    }
  }, [apiClient, outletId, stationId, deviceToken, staffSessionToken]);

  // Initial station load: fetch tickets, immediately synchronize cursor, and start polling
  useEffect(() => {
    let isMounted = true;
    const initializeStation = async () => {
      await fetchTickets();
      if (isMounted) {
        await pollEvents();
      }
    };
    void initializeStation();

    const interval = setInterval(() => {
      void pollEvents();
    }, 5000);

    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [fetchTickets, pollEvents]);

  // Elapsed time renderer (minutes:seconds)
  const renderElapsedTime = (createdAt: string) => {
    const elapsedSec = Math.max(0, Math.floor((Date.now() - new Date(createdAt).getTime()) / 1000));
    const mins = Math.floor(elapsedSec / 60);
    const secs = elapsedSec % 60;
    const isOverdue = mins >= 15;
    return (
      <span
        style={{
          color: isOverdue ? '#ef4444' : mins >= 8 ? '#f59e0b' : '#38bdf8',
          fontWeight: 700,
          fontSize: '13px',
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        ⏱ {String(mins)}:{secs < 10 ? `0${String(secs)}` : String(secs)}
      </span>
    );
  };

  // Quick bump
  const handleQuickBumpItem = async (ticketId: string, itemId: string, currentStatus: string) => {
    const nextStatus = currentStatus === 'New' ? 'Preparing' : 'Ready';
    try {
      await apiClient.kdsBumpItem(
        outletId,
        ticketId,
        itemId,
        { toStatus: nextStatus },
        { deviceToken, staffToken: staffSessionToken }
      );
      void fetchTickets();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Quick bump failed.';
      setErrorMsg(msg);
    }
  };

  // Quick Rush toggle
  const handleToggleRush = async (ticketId: string) => {
    try {
      await apiClient.kdsToggleRush(
        outletId,
        ticketId,
        { deviceToken, staffToken: staffSessionToken }
      );
      void fetchTickets();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to toggle rush.';
      setErrorMsg(msg);
    }
  };

  // Quick Expediter Handover for entire ticket
  const handleQuickTicketHandover = async (ticket: KdsTicket) => {
    if (ticket.fulfillmentMode === 'SeatDelivery') {
      setSeatHandoverTicket(ticket);
      setSeatReceivingStaffId(ticket.assignedDeliveryStaffId || effectiveAvailableStaff[0]?.id || '');
      setSeatReceivingPin('');
      return;
    }
    try {
      await apiClient.kdsHandoverTicket(
        outletId,
        ticket.id,
        { deviceToken, staffToken: staffSessionToken }
      );
      void fetchTickets();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Whole-ticket handover failed.';
      setErrorMsg(msg);
    }
  };

  const handleConfirmSeatTicketHandover = async () => {
    if (!seatHandoverTicket) return;
    if (!seatReceivingStaffId || !seatReceivingPin.trim()) {
      setErrorMsg('Delivery employee selection and recipient PIN acknowledgement are required.');
      return;
    }
    try {
      setSeatHandoverSubmitting(true);
      setErrorMsg(null);
      await apiClient.kdsHandoverTicket(
        outletId,
        seatHandoverTicket.id,
        { deviceToken, staffToken: staffSessionToken },
        { receivingStaffId: seatReceivingStaffId, receivingStaffPin: seatReceivingPin.trim() },
      );
      setSeatHandoverTicket(null);
      setSeatReceivingPin('');
      void fetchTickets();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'SeatDelivery handover failed.';
      setErrorMsg(msg);
    } finally {
      setSeatHandoverSubmitting(false);
    }
  };

  // Filter tickets
  const filteredTickets = tickets.filter((t) => {
    if (selectedFilter === 'ALL') return t.status !== 'HandedOver' && t.status !== 'Cancelled';
    if (selectedFilter === 'NEW') return t.status === 'New';
    if (selectedFilter === 'PREPARING') return t.status === 'Preparing';
    return t.status === 'Ready';
  });

  return (
    <div
      style={{
        background: '#090d16',
        color: '#f8fafc',
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        fontFamily: 'system-ui, -apple-system, sans-serif',
      }}
    >
      {/* ── Top Bar ───────────────────────────────────────────────────────── */}
      <header
        style={{
          background: '#0f172a',
          borderBottom: '1px solid #1e293b',
          padding: '12px 20px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          {onNavigateStations && (
            <button
              onClick={onNavigateStations}
              type="button"
              data-testid="stations-nav-btn"
              style={{
                background: '#1e293b',
                color: '#f8fafc',
                border: '1px solid #334155',
                padding: '8px 12px',
                borderRadius: '6px',
                fontSize: '13px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              ← Stations
            </button>
          )}
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span
                style={{
                  background: stationType === 'EXPEDITER' ? '#7c3aed' : '#0284c7',
                  color: '#ffffff',
                  fontSize: '11px',
                  fontWeight: 800,
                  padding: '2px 8px',
                  borderRadius: '4px',
                  letterSpacing: '0.05em',
                }}
              >
                {stationMeta.code}
              </span>
              <h1 style={{ margin: 0, fontSize: '18px', fontWeight: 700 }}>
                {stationMeta.name}
              </h1>
            </div>
            <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
              Handover Mode: <strong>{handoverMode}</strong> | Sequence: {lastSequence}
            </div>
          </div>
        </div>

        {/* Filter Pills */}
        <div style={{ display: 'flex', background: '#1e293b', padding: '4px', borderRadius: '8px', gap: '4px' }}>
          {(['ALL', 'NEW', 'PREPARING', 'READY'] as const).map((filter) => (
            <button
              key={filter}
              type="button"
              data-testid={`filter-${filter.toLowerCase()}`}
              onClick={() => { setSelectedFilter(filter); }}
              style={{
                background: selectedFilter === filter ? '#0284c7' : 'transparent',
                color: selectedFilter === filter ? '#ffffff' : '#94a3b8',
                border: 'none',
                padding: '6px 12px',
                borderRadius: '6px',
                fontSize: '12px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {filter}
            </button>
          ))}
        </div>

        {/* Operator Badge & Switch */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <div
            data-testid="current-operator-pill"
            style={{
              background: currentOperator ? '#065f46' : '#1e293b',
              color: currentOperator ? '#a7f3d0' : '#94a3b8',
              border: `1px solid ${currentOperator ? '#059669' : '#334155'}`,
              padding: '6px 12px',
              borderRadius: '6px',
              fontSize: '12px',
              fontWeight: 600,
            }}
          >
            👤 {currentOperator ? `${currentOperator.staffName} (${currentOperator.staffRole})` : 'Unassigned Operator'}
          </div>

          <button
            type="button"
            data-testid="open-pin-pad-btn"
            onClick={() => { setShowPinPad(true); }}
            style={{
              background: '#0284c7',
              color: '#ffffff',
              border: 'none',
              padding: '8px 14px',
              borderRadius: '6px',
              fontSize: '12px',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            Switch Operator PIN
          </button>
        </div>
      </header>

      {errorMsg && (
        <div
          role="alert"
          style={{
            background: '#7f1d1d',
            color: '#fecaca',
            padding: '10px 20px',
            fontSize: '13px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <span>{errorMsg}</span>
          <button
            onClick={() => { setErrorMsg(null); }}
            type="button"
            style={{ background: 'transparent', border: 'none', color: '#fecaca', cursor: 'pointer' }}
          >
            ✕
          </button>
        </div>
      )}

      {/* ── Main Ticket Board ─────────────────────────────────────────────── */}
      <main style={{ flex: 1, padding: '20px', overflowX: 'auto' }}>
        {loading && tickets.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '60px', color: '#64748b' }}>
            Loading tickets for station {stationMeta.code}...
          </div>
        ) : filteredTickets.length === 0 ? (
          <div
            data-testid="empty-tickets-view"
            style={{
              textAlign: 'center',
              padding: '80px 20px',
              background: '#0f172a',
              borderRadius: '12px',
              border: '1px dashed #334155',
              maxWidth: '500px',
              margin: '40px auto',
            }}
          >
            <div style={{ fontSize: '36px', marginBottom: '12px' }}>🍽️</div>
            <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 600 }}>All Caught Up!</h3>
            <p style={{ color: '#94a3b8', fontSize: '13px', marginTop: '6px' }}>
              Zero pending tickets for {stationMeta.name} matching current filter.
            </p>
          </div>
        ) : (
          <div
            data-testid="kds-ticket-grid"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))',
              gap: '16px',
              alignItems: 'start',
            }}
          >
            {filteredTickets.map((ticket) => {
              const isRush = ticket.isRush ?? false;
              const orderNum = ticket.dailyOrderNumber !== undefined ? String(ticket.dailyOrderNumber) : '---';
              const ticketItems = ticket.items ?? [];

              return (
                <div
                  key={ticket.id}
                  data-testid={`kds-ticket-card-${ticket.id}`}
                  style={{
                    background: '#0f172a',
                    borderRadius: '10px',
                    border: isRush ? '2px solid #ef4444' : '1px solid #1e293b',
                    overflow: 'hidden',
                    display: 'flex',
                    flexDirection: 'column',
                    boxShadow: isRush ? '0 0 15px rgba(239, 68, 68, 0.25)' : 'none',
                  }}
                >
                  {/* Card Header */}
                  <div
                    style={{
                      background: isRush ? '#450a0a' : '#1e293b',
                      padding: '10px 14px',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      borderBottom: '1px solid #334155',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <span style={{ fontSize: '16px', fontWeight: 800, color: '#f8fafc' }}>
                        #{orderNum}
                      </span>
                      {ticket.seatNumber ? (
                        <span
                          data-testid={`kds-ticket-cinema-destination-${ticket.id}`}
                          style={{
                            background: '#3730a3',
                            color: '#e0e7ff',
                            fontSize: '11px',
                            fontWeight: 800,
                            padding: '2px 8px',
                            borderRadius: '4px',
                          }}
                        >
                          🎬 {ticket.screenLabel ?? 'Screen'} • Seat {ticket.seatNumber}
                        </span>
                      ) : (
                        <span style={{ fontSize: '12px', color: '#94a3b8' }}>
                          {ticket.contextLabel ?? 'Table'}
                        </span>
                      )}
                      {isRush && (
                        <span
                          data-testid="rush-badge"
                          style={{
                            background: '#dc2626',
                            color: '#ffffff',
                            fontSize: '10px',
                            fontWeight: 900,
                            padding: '1px 6px',
                            borderRadius: '4px',
                            letterSpacing: '0.05em',
                          }}
                        >
                          RUSH
                        </span>
                      )}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      {renderElapsedTime(ticket.createdAt)}
                      <button
                        type="button"
                        data-testid={`toggle-rush-btn-${ticket.id}`}
                        onClick={() => { void handleToggleRush(ticket.id); }}
                        title="Toggle Rush Priority"
                        style={{
                          background: 'transparent',
                          border: '1px solid #475569',
                          color: isRush ? '#ef4444' : '#94a3b8',
                          padding: '2px 6px',
                          borderRadius: '4px',
                          fontSize: '11px',
                          cursor: 'pointer',
                        }}
                      >
                        ⚡
                      </button>
                    </div>
                  </div>

                  {/* Customer Notes */}
                  {ticket.customerNotes && (
                    <div
                      style={{
                        background: '#1e1b4b',
                        color: '#c7d2fe',
                        padding: '6px 12px',
                        fontSize: '11px',
                        fontStyle: 'italic',
                        borderBottom: '1px solid #312e81',
                      }}
                    >
                      Note: &quot;{ticket.customerNotes}&quot;
                    </div>
                  )}

                  {/* Items List */}
                  <div style={{ padding: '12px', display: 'flex', flexDirection: 'column', gap: '8px', flex: 1 }}>
                    {ticketItems.map((item) => {
                      const modifiers = item.modifiersSnapshot ?? [];

                      return (
                        <div
                          key={item.id}
                          data-testid={`kds-item-row-${item.id}`}
                          style={{
                            padding: '8px 10px',
                            background: '#1e293b',
                            borderRadius: '6px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '6px',
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                              <span
                                style={{
                                  background: '#334155',
                                  color: '#38bdf8',
                                  fontWeight: 800,
                                  fontSize: '13px',
                                  padding: '2px 7px',
                                  borderRadius: '4px',
                                }}
                              >
                                {String(item.awaitingFulfillmentQuantity)}x
                              </span>
                              <span style={{ fontSize: '14px', fontWeight: 600, color: '#f8fafc' }}>
                                {item.itemName}
                              </span>
                            </div>
                            <span
                              style={{
                                fontSize: '11px',
                                fontWeight: 700,
                                color:
                                  item.status === 'Ready'
                                    ? '#4ade80'
                                    : item.status === 'Preparing'
                                    ? '#fbbf24'
                                    : '#94a3b8',
                              }}
                            >
                              {item.status}
                            </span>
                          </div>

                          {/* SP-21 Modifiers Snapshot (grouped & ordered deterministically, read-only) */}
                          {modifiers.length > 0 && (
                            <div
                              data-testid={`kds-item-modifiers-${item.id}`}
                              style={{ fontSize: '12px', color: '#CBD5E1', paddingLeft: '28px', display: 'flex', flexDirection: 'column', gap: '2px' }}
                            >
                              {[...modifiers]
                                .sort((a, b) => {
                                  const gd = (a.groupDisplayOrder ?? 0) - (b.groupDisplayOrder ?? 0);
                                  if (gd !== 0) return gd;
                                  return (a.optionDisplayOrder ?? 0) - (b.optionDisplayOrder ?? 0);
                                })
                                .map((mod, mIdx) => {
                                  const optLabel = mod.optionNameSnapshot ?? mod.name ?? 'Modifier';
                                  const qty = mod.selectedQuantity ?? 1;
                                  const grpLabel = mod.groupNameSnapshot;
                                  return (
                                    <div key={mod.modifierOptionId ?? mIdx}>
                                      {grpLabel ? (
                                        <span style={{ color: '#94A3B8' }}>{grpLabel}: </span>
                                      ) : null}
                                      <strong style={{ color: '#38BDF8' }}>
                                        {optLabel}
                                        {qty > 1 ? ` × ${String(qty)}` : ''}
                                      </strong>
                                    </div>
                                  );
                                })}
                            </div>
                          )}

                          {/* Item Action Buttons */}
                          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '6px', marginTop: '4px' }}>
                            {item.status !== 'Ready' && (
                              <button
                                type="button"
                                data-testid={`quick-bump-btn-${item.id}`}
                                onClick={() => { void handleQuickBumpItem(ticket.id, item.id, item.status); }}
                                style={{
                                  background: item.status === 'New' ? '#0284c7' : '#16a34a',
                                  color: '#ffffff',
                                  border: 'none',
                                  padding: '4px 10px',
                                  borderRadius: '4px',
                                  fontSize: '11px',
                                  fontWeight: 700,
                                  cursor: 'pointer',
                                }}
                              >
                                {item.status === 'New' ? '▶ Cook' : '✔ Ready'}
                              </button>
                            )}

                            <button
                              type="button"
                              data-testid={`open-item-action-btn-${item.id}`}
                              onClick={() => {
                                setSelectedItemAction({
                                  ticketId: ticket.id,
                                  fulfillmentMode: ticket.fulfillmentMode,
                                  assignedDeliveryStaffId: ticket.assignedDeliveryStaffId,
                                  item,
                                });
                              }}
                              style={{
                                background: '#334155',
                                color: '#cbd5e1',
                                border: '1px solid #475569',
                                padding: '4px 8px',
                                borderRadius: '4px',
                                fontSize: '11px',
                                cursor: 'pointer',
                              }}
                            >
                              Actions ⚙
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Card Footer: Expediter Handover Action */}
                  {stationType === 'EXPEDITER' && (
                    <div style={{ padding: '8px 12px', background: '#1e293b', borderTop: '1px solid #334155' }}>
                      <button
                        type="button"
                        data-testid={`ticket-handover-btn-${ticket.id}`}
                        onClick={() => { void handleQuickTicketHandover(ticket); }}
                        style={{
                          width: '100%',
                          background: '#059669',
                          color: '#ffffff',
                          border: 'none',
                          padding: '8px',
                          borderRadius: '6px',
                          fontSize: '12px',
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        Complete Handover (Whole Ticket)
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </main>

      {/* ── Operator PIN Pad Modal ────────────────────────────────────────── */}
      {showPinPad && (
        <div
          role="dialog"
          aria-modal="true"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.8)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 60,
            padding: '16px',
          }}
        >
          <OperatorPinPad
            apiClient={apiClient}
            outletId={outletId}
            deviceToken={deviceToken}
            staffSessionToken={staffSessionToken}
            availableStaff={effectiveAvailableStaff}
            onAuthenticated={(op) => {
              setCurrentOperator(op);
              setShowPinPad(false);
            }}
            onCancel={() => { setShowPinPad(false); }}
          />
        </div>
      )}

      {/* ── Item Action Modal (Handover / Cancel / Waste / Re-Cook) ───────── */}
      {selectedItemAction && (
        <KdsItemActionModal
          apiClient={apiClient}
          outletId={outletId}
          ticketId={selectedItemAction.ticketId}
          item={selectedItemAction.item}
          fulfillmentMode={selectedItemAction.fulfillmentMode}
          assignedDeliveryStaffId={selectedItemAction.assignedDeliveryStaffId}
          deliveryStaff={effectiveAvailableStaff}
          deviceToken={deviceToken}
          staffSessionToken={staffSessionToken}
          handoverMode={handoverMode}
          userRole={userRole}
          onSuccess={() => {
            setSelectedItemAction(null);
            void fetchTickets();
          }}
          onClose={() => { setSelectedItemAction(null); }}
        />
      )}

      {/* ── SeatDelivery Whole-Ticket Handover Modal ──────────────────────── */}
      {seatHandoverTicket && (
        <div
          role="dialog"
          aria-modal="true"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(2, 6, 23, 0.85)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 60,
            padding: '16px',
          }}
        >
          <div style={{ background: '#0f172a', border: '1px solid #334155', borderRadius: '12px', padding: '20px', maxWidth: '420px', width: '100%' }}>
            <h3 style={{ margin: '0 0 8px 0', fontSize: '16px', fontWeight: 700, color: '#f8fafc' }}>
              SeatDelivery Handover Acknowledgement
            </h3>
            <p style={{ margin: '0 0 14px 0', fontSize: '12px', color: '#94a3b8' }}>
              {seatHandoverTicket.screenLabel || 'Screen'} • Seat {seatHandoverTicket.seatNumber || '—'}
            </p>
            <div style={{ marginBottom: '12px' }}>
              <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '4px' }}>
                Receiving Delivery Employee
              </label>
              <select
                value={seatReceivingStaffId}
                onChange={(e) => { setSeatReceivingStaffId(e.target.value); }}
                disabled={Boolean(seatHandoverTicket.assignedDeliveryStaffId)}
                data-testid="ticket-handover-delivery-staff-select"
                style={{ width: '100%', padding: '10px', background: '#1e293b', color: '#f8fafc', border: '1px solid #334155', borderRadius: '6px' }}
              >
                <option value="">Select delivery employee...</option>
                {effectiveAvailableStaff.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.role})
                  </option>
                ))}
              </select>
            </div>
            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '4px' }}>
                Recipient Staff PIN
              </label>
              <input
                type="password"
                inputMode="numeric"
                value={seatReceivingPin}
                onChange={(e) => { setSeatReceivingPin(e.target.value); }}
                placeholder="Enter recipient 4-6 digit PIN"
                data-testid="ticket-handover-delivery-pin-input"
                style={{ width: '100%', padding: '10px', background: '#1e293b', color: '#f8fafc', border: '1px solid #334155', borderRadius: '6px' }}
              />
            </div>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button
                type="button"
                onClick={() => { setSeatHandoverTicket(null); }}
                style={{ flex: 1, padding: '10px', background: '#1e293b', color: '#cbd5e1', border: '1px solid #334155', borderRadius: '6px', cursor: 'pointer' }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={seatHandoverSubmitting}
                data-testid="ticket-handover-confirm-btn"
                onClick={() => { void handleConfirmSeatTicketHandover(); }}
                style={{ flex: 1, padding: '10px', background: '#059669', color: '#ffffff', border: 'none', borderRadius: '6px', fontWeight: 700, cursor: 'pointer' }}
              >
                {seatHandoverSubmitting ? 'Handing over...' : 'Confirm Handover'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
