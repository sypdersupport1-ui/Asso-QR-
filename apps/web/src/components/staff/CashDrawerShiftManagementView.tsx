/**
 * apps/web/src/components/staff/CashDrawerShiftManagementView.tsx
 *
 * Interfaces 2, 3, 4, 5: Cash Drawer Shift Management
 * Authority: PO-DIR-2E.5-CASH-DRAWER-MODEL-01, PO-DIR-2E.5-REMAINING-IMPLEMENTATION-01
 *
 * Capabilities:
 * - Interface 2: Shift opening with initial float
 * - Interface 3: Shift closing with physical count entry & reconciliation
 * - Interface 4: Cash movement recording (Drops, Payouts, Additions)
 * - Interface 5: Real-time variance calculation and escalation status display
 * - Handles DEF-2E.5-01 next-shift opening block when prior escalation is pending
 */

import { useState, useEffect, type FC, type FormEvent } from 'react';
import type { ApiClient } from '@asso/api-client';

export interface CashDrawerMovementItem {
  movementId: string;
  movementType: 'CASH_DROP' | 'CASH_PAYOUT' | 'CASH_ADDITION';
  amountPaise: number;
  reason: string;
  referenceId?: string;
  created_at?: string;
}

export interface ActiveShiftDetails {
  shift: {
    id: string;
    drawerId: string;
    businessDate: string;
    openedAt: string;
    openingFloatPaise: number;
  };
  cashTendersPaise: number;
  cashVoidsPaise: number;
  cashRefundsPaise: number;
  cashDropsPaise: number;
  cashPayoutsPaise: number;
  cashAdditionsPaise: number;
  expectedCashPaise: number;
  movements?: CashDrawerMovementItem[];
}

export interface CashDrawerShiftManagementViewProps {
  outletId: string;
  staffSessionToken: string;
  apiClient: ApiClient;
  drawerId?: string;
  currentUserId?: string;
  userRole?: string;
}

export const CashDrawerShiftManagementView: FC<CashDrawerShiftManagementViewProps> = ({
  outletId,
  staffSessionToken,
  apiClient,
  drawerId = 'DRAWER-01',
}) => {
  const [activeShift, setActiveShift] = useState<ActiveShiftDetails | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [actionLoading, setActionLoading] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error' | 'warning'; text: string } | null>(null);

  // Form states: Shift Opening
  const [openingFloatRupees, setOpeningFloatRupees] = useState<string>('500');
  const [selectedDrawerId, setSelectedDrawerId] = useState<string>(drawerId);

  // Form states: Movement Recording
  const [movementType, setMovementType] = useState<'CASH_DROP' | 'CASH_PAYOUT' | 'CASH_ADDITION'>('CASH_DROP');
  const [movementAmountRupees, setMovementAmountRupees] = useState<string>('');
  const [movementReason, setMovementReason] = useState<string>('');
  const [movementRef, setMovementRef] = useState<string>('');

  // Form states: Shift Closing
  const [physicalCashRupees, setPhysicalCashRupees] = useState<string>('');
  const [closingNotes, setClosingNotes] = useState<string>('');
  const [incidentNotes, setIncidentNotes] = useState<string>('');
  const [approverStaffId, setApproverStaffId] = useState<string>('');

  const formatINR = (paise = 0) => {
    const isNegative = paise < 0;
    const absVal = Math.abs(paise) / 100;
    const formatted = absVal.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return isNegative ? `-₹${formatted}` : `₹${formatted}`;
  };

  const loadActiveShift = async () => {
    try {
      setLoading(true);
      const res = (await apiClient.getActiveCashDrawerShift(outletId, selectedDrawerId, staffSessionToken)) as ActiveShiftDetails | null;
      setActiveShift(res);
      if (res) {
        setPhysicalCashRupees((res.expectedCashPaise / 100).toFixed(2));
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load active shift';
      setStatusMessage({ type: 'error', text: `Failed to load active shift: ${msg}` });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadActiveShift();
  }, [outletId, selectedDrawerId, staffSessionToken]);

  // Handle Shift Opening
  const handleOpenShift = async (e: FormEvent) => {
    e.preventDefault();
    const floatPaise = Math.round(parseFloat(openingFloatRupees || '0') * 100);
    if (isNaN(floatPaise) || floatPaise < 0) {
      setStatusMessage({ type: 'error', text: 'Opening float must be a non-negative amount.' });
      return;
    }

    try {
      setActionLoading(true);
      setStatusMessage(null);
      await apiClient.openCashDrawerShift(
        {
          outlet_id: outletId,
          drawer_id: selectedDrawerId,
          opening_float_paise: floatPaise,
        },
        staffSessionToken
      );
      setStatusMessage({ type: 'success', text: `Cash drawer ${selectedDrawerId} opened successfully!` });
      await loadActiveShift();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to open shift';
      if (msg.includes('drawer_escalation_review_required') || msg.includes('unresolved escalation')) {
        setStatusMessage({
          type: 'error',
          text: `BLOCKED BY ESCALATION (DEF-2E.5-01): The previous shift on ${selectedDrawerId} has an unresolved cash discrepancy. A manager must review and approve/resolve the prior escalation before opening a new shift.`,
        });
      } else {
        setStatusMessage({ type: 'error', text: `Failed to open shift: ${msg}` });
      }
    } finally {
      setActionLoading(false);
    }
  };

  // Handle Movement Recording
  const handleRecordMovement = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeShift?.shift.id) return;
    const amountPaise = Math.round(parseFloat(movementAmountRupees || '0') * 100);
    if (isNaN(amountPaise) || amountPaise <= 0) {
      setStatusMessage({ type: 'error', text: 'Movement amount must be greater than zero.' });
      return;
    }
    if (!movementReason.trim()) {
      setStatusMessage({ type: 'error', text: 'Movement reason is mandatory.' });
      return;
    }

    try {
      setActionLoading(true);
      setStatusMessage(null);
      await apiClient.recordCashDrawerMovement(
        activeShift.shift.id,
        {
          outlet_id: outletId,
          movement_type: movementType,
          amount_paise: amountPaise,
          reason: movementReason.trim(),
          reference_id: movementRef.trim() || undefined,
        },
        staffSessionToken
      );
      setStatusMessage({ type: 'success', text: `${movementType} of ${formatINR(amountPaise)} recorded successfully.` });
      setMovementAmountRupees('');
      setMovementReason('');
      setMovementRef('');
      await loadActiveShift();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Movement recording failed';
      setStatusMessage({ type: 'error', text: `Movement failed: ${msg}` });
    } finally {
      setActionLoading(false);
    }
  };

  // Real-time variance calculation
  const enteredPhysicalPaise = Math.round(parseFloat(physicalCashRupees || '0') * 100);
  const expectedPaise = activeShift?.expectedCashPaise ?? 0;
  const currentVariancePaise = enteredPhysicalPaise - expectedPaise;
  const absVariancePaise = Math.abs(currentVariancePaise);

  let escalationTierText = 'Normal Close (0 variance)';
  let escalationTierSeverity: 'success' | 'warning' | 'error' = 'success';
  if (absVariancePaise > 0 && absVariancePaise <= 10000) {
    escalationTierText = 'Minor Variance (≤ ₹100): Supervisor warning logged, closes directly.';
    escalationTierSeverity = 'warning';
  } else if (absVariancePaise > 10000 && absVariancePaise <= 100000) {
    escalationTierText = 'Moderate Variance (₹100–₹1,000): Manager dual sign-off required, or conditional close with mandatory explanation note.';
    escalationTierSeverity = 'warning';
  } else if (absVariancePaise > 100000) {
    escalationTierText = 'CRITICAL High Variance (> ₹1,000): Mandatory incident note, second manager approval, and durable Business Owner alert!';
    escalationTierSeverity = 'error';
  }

  // Handle Shift Closing
  const handleCloseShift = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeShift?.shift.id) return;
    if (isNaN(enteredPhysicalPaise) || enteredPhysicalPaise < 0) {
      setStatusMessage({ type: 'error', text: 'Physical counted cash must be a non-negative amount.' });
      return;
    }

    if (absVariancePaise > 100000 && !incidentNotes.trim()) {
      setStatusMessage({ type: 'error', text: 'Mandatory Incident Note is required for cash variance exceeding ₹1,000.' });
      return;
    }

    if (absVariancePaise > 10000 && !closingNotes.trim() && !approverStaffId.trim()) {
      setStatusMessage({ type: 'error', text: 'Explanation note is required for conditional close when a second manager is unavailable.' });
      return;
    }

    try {
      setActionLoading(true);
      setStatusMessage(null);
      const res = (await apiClient.closeCashDrawerShift(
        activeShift.shift.id,
        {
          outlet_id: outletId,
          physical_cash_paise: enteredPhysicalPaise,
          notes: closingNotes.trim() || undefined,
          incident_notes: incidentNotes.trim() || undefined,
          approver_staff_id: approverStaffId.trim() || undefined,
        },
        staffSessionToken
      )) as { shiftId: string; status: string; escalationStatus: string; cashVariancePaise?: number };

      const variance = res.cashVariancePaise ?? 0;
      const absVariance = Math.abs(variance);
      const isSmallVarianceWarning = absVariance > 0 && absVariance <= 10000;

      setStatusMessage({
        type: isSmallVarianceWarning ? 'warning' : 'success',
        text: isSmallVarianceWarning
          ? `Warning: Shift ${res.shiftId} closed with minor cash variance of ${formatINR(variance)} (within ₹100 threshold). Non-blocking supervisor warning recorded.`
          : `Shift ${res.shiftId} closed with status "${res.status}" (Escalation: ${res.escalationStatus}, Variance: ${formatINR(variance)}).`,
      });
      setActiveShift(null);
      setPhysicalCashRupees('');
      setClosingNotes('');
      setIncidentNotes('');
      setApproverStaffId('');
      await loadActiveShift();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Shift closure failed';
      setStatusMessage({ type: 'error', text: `Failed to close shift: ${msg}` });
    } finally {
      setActionLoading(false);
    }
  };

  return (
    <div style={{ padding: '1.5rem', fontFamily: 'system-ui, sans-serif', maxWidth: '1200px', margin: '0 auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <h2 style={{ margin: 0, color: '#111827', fontSize: '1.5rem' }}>Cash Drawer Operations</h2>
          <p style={{ margin: '0.25rem 0 0', color: '#6B7280', fontSize: '0.875rem' }}>
            Drawer shift opening, live cash balancing, drops, payouts, and closure reconciliation.
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <label style={{ fontSize: '0.875rem', fontWeight: 500, color: '#374151' }}>Drawer:</label>
          <select
            value={selectedDrawerId}
            onChange={(e) => { setSelectedDrawerId(e.target.value); }}
            disabled={activeShift !== null}
            style={{ padding: '0.5rem 0.75rem', border: '1px solid #D1D5DB', borderRadius: '0.375rem', fontSize: '0.875rem' }}
          >
            <option value="DRAWER-01">DRAWER-01 (Main POS)</option>
            <option value="DRAWER-02">DRAWER-02 (Bar / Patio)</option>
            <option value="DRAWER-POS-01">DRAWER-POS-01 (Express)</option>
          </select>
          <button
            onClick={() => { void loadActiveShift(); }}
            disabled={loading}
            style={{ padding: '0.5rem 0.75rem', background: '#F3F4F6', border: '1px solid #D1D5DB', borderRadius: '0.375rem', cursor: 'pointer' }}
          >
            Refresh
          </button>
        </div>
      </div>

      {statusMessage && (
        <div style={{
          padding: '1rem',
          borderRadius: '0.5rem',
          marginBottom: '1.5rem',
          background: statusMessage.type === 'success' ? '#D1FAE5' : statusMessage.type === 'warning' ? '#FEF3C7' : '#FEE2E2',
          color: statusMessage.type === 'success' ? '#065F46' : statusMessage.type === 'warning' ? '#92400E' : '#991B1B',
          border: `1px solid ${statusMessage.type === 'success' ? '#A7F3D0' : statusMessage.type === 'warning' ? '#FDE68A' : '#FECACA'}`,
        }}>
          {statusMessage.text}
        </div>
      )}

      {loading && !activeShift && (
        <div style={{ padding: '3rem', textAlign: 'center', color: '#6B7280' }}>Loading cash drawer status...</div>
      )}

      {/* STATE 1: NO ACTIVE SHIFT — OPENING FORM */}
      {!loading && !activeShift && (
        <div style={{ background: '#FFFFFF', border: '1px solid #E5E7EB', borderRadius: '0.5rem', padding: '1.5rem', maxWidth: '600px', margin: '0 auto', boxShadow: '0 1px 3px rgba(0,0,0,0.1)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '1rem' }}>
            <div style={{ width: '12px', height: '12px', borderRadius: '50%', background: '#9CA3AF' }} />
            <h3 style={{ margin: 0, fontSize: '1.25rem', color: '#111827' }}>Open Cash Drawer ({selectedDrawerId})</h3>
          </div>
          <p style={{ color: '#4B5563', fontSize: '0.875rem', marginBottom: '1.5rem' }}>
            No shift is currently open on this drawer. Count the physical cash in the drawer and enter the opening float to start operations.
          </p>

          <form onSubmit={(e) => { void handleOpenShift(e); }}>
            <div style={{ marginBottom: '1.25rem' }}>
              <label style={{ display: 'block', fontSize: '0.875rem', fontWeight: 600, color: '#374151', marginBottom: '0.5rem' }}>
                Opening Float (₹):
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={openingFloatRupees}
                onChange={(e) => { setOpeningFloatRupees(e.target.value); }}
                required
                style={{ width: '100%', padding: '0.625rem', border: '1px solid #D1D5DB', borderRadius: '0.375rem', fontSize: '1.125rem', boxSizing: 'border-box' }}
              />
              <span style={{ fontSize: '0.75rem', color: '#6B7280', marginTop: '0.25rem', display: 'block' }}>
                Stored strictly as integer paise ({String(Math.round(parseFloat(openingFloatRupees || '0') * 100))} paise).
              </span>
            </div>

            <button
              type="submit"
              disabled={actionLoading}
              style={{
                width: '100%',
                padding: '0.75rem',
                background: '#10B981',
                color: '#FFFFFF',
                border: 'none',
                borderRadius: '0.375rem',
                fontSize: '1rem',
                fontWeight: 600,
                cursor: actionLoading ? 'not-allowed' : 'pointer',
              }}
            >
              {actionLoading ? 'Opening Shift...' : 'Open Shift & Unlock Drawer'}
            </button>
          </form>
        </div>
      )}

      {/* STATE 2: ACTIVE SHIFT DASHBOARD & ACTIONS */}
      {!loading && activeShift && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: '1.5rem' }}>
          {/* Active Shift Card & Live Balance */}
          <div style={{ background: '#FFFFFF', border: '1px solid #E5E7EB', borderRadius: '0.5rem', padding: '1.25rem', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <div style={{ width: '10px', height: '10px', borderRadius: '50%', background: '#10B981' }} />
                <h3 style={{ margin: 0, fontSize: '1.125rem', color: '#111827' }}>Active Shift: {activeShift.shift.drawerId}</h3>
              </div>
              <span style={{ fontSize: '0.75rem', background: '#D1FAE5', color: '#065F46', padding: '0.2rem 0.5rem', borderRadius: '0.25rem', fontWeight: 600 }}>
                OPEN
              </span>
            </div>

            <div style={{ fontSize: '0.8125rem', color: '#6B7280', marginBottom: '1rem', lineHeight: '1.5' }}>
              <div><strong>Shift ID:</strong> {activeShift.shift.id}</div>
              <div><strong>Business Date:</strong> {activeShift.shift.businessDate}</div>
              <div><strong>Opened At:</strong> {new Date(activeShift.shift.openedAt).toLocaleTimeString()}</div>
            </div>

            <div style={{ background: '#F9FAFB', padding: '1rem', borderRadius: '0.375rem', marginBottom: '1.25rem' }}>
              <div style={{ fontSize: '0.8125rem', color: '#4B5563', marginBottom: '0.5rem', fontWeight: 600 }}>
                Real-Time Expected Cash Formula:
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem', fontSize: '0.8125rem' }}>
                <div>(+) Opening Float:</div>
                <div style={{ textAlign: 'right', fontWeight: 600 }}>{formatINR(activeShift.shift.openingFloatPaise)}</div>
                <div>(+) Accepted Cash Tenders:</div>
                <div style={{ textAlign: 'right', fontWeight: 600, color: '#10B981' }}>{formatINR(activeShift.cashTendersPaise)}</div>
                <div>(-) Voided Cash Tenders:</div>
                <div style={{ textAlign: 'right', color: '#EF4444' }}>{formatINR(activeShift.cashVoidsPaise)}</div>
                <div>(-) Confirmed Cash Refunds:</div>
                <div style={{ textAlign: 'right', color: '#F59E0B' }}>{formatINR(activeShift.cashRefundsPaise)}</div>
                <div>(-) Safe Cash Drops:</div>
                <div style={{ textAlign: 'right', color: '#EF4444' }}>{formatINR(activeShift.cashDropsPaise)}</div>
                <div>(-) Petty Cash Payouts:</div>
                <div style={{ textAlign: 'right', color: '#EF4444' }}>{formatINR(activeShift.cashPayoutsPaise)}</div>
                <div>(+) Cash Additions:</div>
                <div style={{ textAlign: 'right', color: '#10B981' }}>{formatINR(activeShift.cashAdditionsPaise)}</div>
              </div>
              <div style={{ borderTop: '1px solid #D1D5DB', marginTop: '0.75rem', paddingTop: '0.5rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontWeight: 700, color: '#111827' }}>Expected Cash in Drawer:</span>
                <span style={{ fontSize: '1.25rem', fontWeight: 700, color: '#2563EB' }}>{formatINR(activeShift.expectedCashPaise)}</span>
              </div>
            </div>

            {/* Shift Movements List */}
            <div>
              <h4 style={{ margin: '0 0 0.5rem', fontSize: '0.875rem', color: '#374151' }}>Recorded Shift Movements ({String(activeShift.movements?.length ?? 0)})</h4>
              {(!activeShift.movements || activeShift.movements.length === 0) ? (
                <div style={{ fontSize: '0.8125rem', color: '#9CA3AF', fontStyle: 'italic' }}>No drops or payouts recorded yet.</div>
              ) : (
                <div style={{ maxHeight: '160px', overflowY: 'auto', fontSize: '0.8125rem' }}>
                  {activeShift.movements.map((m) => (
                    <div key={m.movementId} style={{ display: 'flex', justifyContent: 'space-between', padding: '0.375rem 0', borderBottom: '1px solid #F3F4F6' }}>
                      <div>
                        <strong style={{ color: m.movementType === 'CASH_ADDITION' ? '#10B981' : '#EF4444' }}>{m.movementType}</strong>: {m.reason}
                      </div>
                      <div style={{ fontWeight: 600 }}>{formatINR(m.amountPaise)}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Record Movement Form */}
          <div style={{ background: '#FFFFFF', border: '1px solid #E5E7EB', borderRadius: '0.5rem', padding: '1.25rem', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' }}>
            <h3 style={{ margin: '0 0 1rem', fontSize: '1.125rem', color: '#111827' }}>Record Drawer Movement</h3>
            <form onSubmit={(e) => { void handleRecordMovement(e); }}>
              <div style={{ marginBottom: '1rem' }}>
                <label style={{ display: 'block', fontSize: '0.8125rem', fontWeight: 600, color: '#374151', marginBottom: '0.25rem' }}>Movement Type:</label>
                <select
                  value={movementType}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === 'CASH_DROP' || val === 'CASH_PAYOUT' || val === 'CASH_ADDITION') {
                      setMovementType(val);
                    }
                  }}
                  style={{ width: '100%', padding: '0.5rem', border: '1px solid #D1D5DB', borderRadius: '0.375rem', fontSize: '0.875rem' }}
                >
                  <option value="CASH_DROP">CASH_DROP (Transfer cash to safe)</option>
                  <option value="CASH_PAYOUT">CASH_PAYOUT (Petty cash expense)</option>
                  <option value="CASH_ADDITION">CASH_ADDITION (Float top-up)</option>
                </select>
              </div>

              <div style={{ marginBottom: '1rem' }}>
                <label style={{ display: 'block', fontSize: '0.8125rem', fontWeight: 600, color: '#374151', marginBottom: '0.25rem' }}>Amount (₹):</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  placeholder="e.g. 200.00"
                  value={movementAmountRupees}
                  onChange={(e) => { setMovementAmountRupees(e.target.value); }}
                  required
                  style={{ width: '100%', padding: '0.5rem', border: '1px solid #D1D5DB', borderRadius: '0.375rem', fontSize: '0.875rem', boxSizing: 'border-box' }}
                />
              </div>

              <div style={{ marginBottom: '1rem' }}>
                <label style={{ display: 'block', fontSize: '0.8125rem', fontWeight: 600, color: '#374151', marginBottom: '0.25rem' }}>Reason (Mandatory):</label>
                <input
                  type="text"
                  placeholder="e.g. Safe drop mid-shift, Milk purchase"
                  value={movementReason}
                  onChange={(e) => { setMovementReason(e.target.value); }}
                  required
                  style={{ width: '100%', padding: '0.5rem', border: '1px solid #D1D5DB', borderRadius: '0.375rem', fontSize: '0.875rem', boxSizing: 'border-box' }}
                />
              </div>

              <div style={{ marginBottom: '1.25rem' }}>
                <label style={{ display: 'block', fontSize: '0.8125rem', fontWeight: 600, color: '#374151', marginBottom: '0.25rem' }}>Reference / Receipt ID (Optional):</label>
                <input
                  type="text"
                  placeholder="e.g. SAFE-DROP-042"
                  value={movementRef}
                  onChange={(e) => { setMovementRef(e.target.value); }}
                  style={{ width: '100%', padding: '0.5rem', border: '1px solid #D1D5DB', borderRadius: '0.375rem', fontSize: '0.875rem', boxSizing: 'border-box' }}
                />
              </div>

              <button
                type="submit"
                disabled={actionLoading}
                style={{
                  width: '100%',
                  padding: '0.625rem',
                  background: '#2563EB',
                  color: '#FFFFFF',
                  border: 'none',
                  borderRadius: '0.375rem',
                  fontWeight: 600,
                  fontSize: '0.875rem',
                  cursor: actionLoading ? 'not-allowed' : 'pointer',
                }}
              >
                {actionLoading ? 'Recording...' : `Record ${movementType}`}
              </button>
            </form>
          </div>

          {/* Close Shift & Physical Count Form */}
          <div style={{ background: '#FFFFFF', border: '1px solid #E5E7EB', borderRadius: '0.5rem', padding: '1.25rem', boxShadow: '0 1px 2px rgba(0,0,0,0.05)', gridColumn: '1 / -1' }}>
            <h3 style={{ margin: '0 0 0.5rem', fontSize: '1.25rem', color: '#111827' }}>Shift Closure & Physical Cash Count</h3>
            <p style={{ margin: '0 0 1.25rem', color: '#6B7280', fontSize: '0.875rem' }}>
              Perform physical count of bills and coins in the drawer. The system compares physical cash with expected cash to derive variance.
            </p>

            <form onSubmit={(e) => { void handleCloseShift(e); }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '1rem', marginBottom: '1rem' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.875rem', fontWeight: 600, color: '#374151', marginBottom: '0.5rem' }}>
                    Physical Cash Counted (₹):
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={physicalCashRupees}
                    onChange={(e) => { setPhysicalCashRupees(e.target.value); }}
                    required
                    style={{ width: '100%', padding: '0.625rem', border: '1px solid #D1D5DB', borderRadius: '0.375rem', fontSize: '1.25rem', fontWeight: 700, boxSizing: 'border-box' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.875rem', fontWeight: 600, color: '#374151', marginBottom: '0.5rem' }}>
                    Derived Cash Variance:
                  </label>
                  <div style={{
                    padding: '0.625rem',
                    borderRadius: '0.375rem',
                    background: currentVariancePaise === 0 ? '#D1FAE5' : '#FEE2E2',
                    color: currentVariancePaise === 0 ? '#065F46' : '#991B1B',
                    fontSize: '1.25rem',
                    fontWeight: 700,
                  }}>
                    {formatINR(currentVariancePaise)}
                  </div>
                </div>
              </div>

              {/* Escalation Policy Alert Banner */}
              <div style={{
                padding: '0.75rem 1rem',
                borderRadius: '0.375rem',
                marginBottom: '1.25rem',
                fontSize: '0.875rem',
                background: escalationTierSeverity === 'success' ? '#F0FDF4' : escalationTierSeverity === 'warning' ? '#FEFCE8' : '#FEF2F2',
                color: escalationTierSeverity === 'success' ? '#166534' : escalationTierSeverity === 'warning' ? '#854D0E' : '#991B1B',
                border: `1px solid ${escalationTierSeverity === 'success' ? '#BBF7D0' : escalationTierSeverity === 'warning' ? '#FEF08A' : '#FECACA'}`,
              }}>
                <strong>Escalation Policy:</strong> {escalationTierText}
              </div>

              {/* Conditional Close Notes & Incident Notes */}
              {absVariancePaise > 0 && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '1rem', marginBottom: '1.25rem' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.8125rem', fontWeight: 600, color: '#374151', marginBottom: '0.25rem' }}>
                      Explanation / Close Notes {absVariancePaise > 10000 && !approverStaffId ? '(Mandatory for Conditional Close)' : '(Optional)'}:
                    </label>
                    <textarea
                      rows={2}
                      placeholder="e.g. Minor cash round-off discrepancy"
                      value={closingNotes}
                      onChange={(e) => { setClosingNotes(e.target.value); }}
                      style={{ width: '100%', padding: '0.5rem', border: '1px solid #D1D5DB', borderRadius: '0.375rem', fontSize: '0.875rem', boxSizing: 'border-box' }}
                    />
                  </div>

                  {absVariancePaise > 100000 && (
                    <div>
                      <label style={{ display: 'block', fontSize: '0.8125rem', fontWeight: 600, color: '#991B1B', marginBottom: '0.25rem' }}>
                        Mandatory Incident Notes (&gt; ₹1,000 Variance):
                      </label>
                      <textarea
                        rows={2}
                        placeholder="Detailed incident narrative explaining discrepancy for Business Owner review..."
                        value={incidentNotes}
                        onChange={(e) => { setIncidentNotes(e.target.value); }}
                        required
                        style={{ width: '100%', padding: '0.5rem', border: '1px solid #F87171', borderRadius: '0.375rem', fontSize: '0.875rem', boxSizing: 'border-box' }}
                      />
                    </div>
                  )}

                  {absVariancePaise > 10000 && (
                    <div>
                      <label style={{ display: 'block', fontSize: '0.8125rem', fontWeight: 600, color: '#374151', marginBottom: '0.25rem' }}>
                        Second Manager Approver UUID (Leave blank for Conditional Close):
                      </label>
                      <input
                        type="text"
                        placeholder="e.g. 550e8400-e29b-41d4-a716-446655440000"
                        value={approverStaffId}
                        onChange={(e) => { setApproverStaffId(e.target.value); }}
                        style={{ width: '100%', padding: '0.5rem', border: '1px solid #D1D5DB', borderRadius: '0.375rem', fontSize: '0.875rem', boxSizing: 'border-box' }}
                      />
                      <span style={{ fontSize: '0.75rem', color: '#6B7280' }}>
                        Anti-self-approval enforced: approver must not be the closing user.
                      </span>
                    </div>
                  )}
                </div>
              )}

              <button
                type="submit"
                disabled={actionLoading}
                style={{
                  padding: '0.75rem 1.5rem',
                  background: '#DC2626',
                  color: '#FFFFFF',
                  border: 'none',
                  borderRadius: '0.375rem',
                  fontWeight: 600,
                  fontSize: '1rem',
                  cursor: actionLoading ? 'not-allowed' : 'pointer',
                }}
              >
                {actionLoading ? 'Closing Shift...' : 'Reconcile & Close Shift'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
