/**
 * apps/web/src/components/staff/StaffReconciliationDashboard.tsx
 *
 * Unified Staff Reconciliation, Reporting & Business-Day Close Dashboard
 * Authority: PO-DIR-2E.5-REMAINING-IMPLEMENTATION-01 (GAP-2E.5-UI)
 *
 * Provides a tabbed, role-partitioned operations console:
 * 1. Cashier Operations: Shift opening, active drawer, cash drops/payouts, and shift close.
 * 2. Supervisor Reconciliation: Daily POS tender summary & cash drawer rollups.
 * 3. Manager Approvals & Exceptions: DEF-2E.5-01 escalation review inbox, anti-self-approval, day-close execution.
 * 4. Business Owner Audit & Alerts: GAP-2E.5-02 durable alerts, void/write-off audit, and unallocated receipt aging.
 */

import { useState, type FC } from 'react';
import type { ApiClient } from '@asso/api-client';
import { DailyPosTenderSummaryView } from './DailyPosTenderSummaryView';
import { CashDrawerShiftManagementView } from './CashDrawerShiftManagementView';
import { CashDrawerEscalationReviewView } from './CashDrawerEscalationReviewView';
import { VoidAndWriteOffAuditView } from './VoidAndWriteOffAuditView';
import { UnallocatedReceiptAgingView } from './UnallocatedReceiptAgingView';
import { BusinessDayCloseView } from './BusinessDayCloseView';
import { BusinessOwnerEscalationAlertsView } from './BusinessOwnerEscalationAlertsView';

export type UserRole = 'Cashier' | 'ShiftSupervisor' | 'RestaurantManager' | 'BusinessOwner';

interface StaffReconciliationDashboardProps {
  outletId: string;
  staffSessionToken: string;
  apiClient: ApiClient;
  currentUserId: string;
  userRole?: UserRole;
}

export const StaffReconciliationDashboard: FC<StaffReconciliationDashboardProps> = ({
  outletId,
  staffSessionToken,
  apiClient,
  currentUserId,
  userRole = 'RestaurantManager',
}) => {
  // Determine available tabs based on staff role
  const isCashier = userRole === 'Cashier';
  const isSupervisor = userRole === 'ShiftSupervisor' || userRole === 'RestaurantManager' || userRole === 'BusinessOwner';
  const isManager = userRole === 'RestaurantManager' || userRole === 'BusinessOwner';
  const isOwner = userRole === 'BusinessOwner';

  const [activeTab, setActiveTab] = useState<string>(isCashier ? 'drawer' : 'summary');

  return (
    <div style={{ minHeight: '100vh', background: '#F3F4F6', fontFamily: 'system-ui, sans-serif' }}>
      {/* Top Header */}
      <header style={{ background: '#1F2937', color: '#FFFFFF', padding: '1rem 1.5rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <span style={{ fontSize: '1.25rem', fontWeight: 700, letterSpacing: '-0.025em' }}>ASSO POS</span>
            <span style={{ fontSize: '0.75rem', background: '#374151', padding: '0.2rem 0.5rem', borderRadius: '0.25rem', color: '#9CA3AF' }}>
              Phase 2E.5 Financial Console
            </span>
          </div>
          <div style={{ fontSize: '0.8125rem', color: '#9CA3AF', marginTop: '0.25rem' }}>
            Outlet: <span style={{ fontFamily: 'monospace', color: '#E5E7EB' }}>{outletId}</span>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
          <div style={{ textAlign: 'right', fontSize: '0.8125rem' }}>
            <div style={{ fontWeight: 600, color: '#F9FAFB' }}>Role: {userRole}</div>
            <div style={{ color: '#9CA3AF', fontSize: '0.75rem' }}>User: {currentUserId.slice(0, 8)}...</div>
          </div>
        </div>
      </header>

      {/* Navigation Sub-Header */}
      <nav style={{ background: '#FFFFFF', borderBottom: '1px solid #E5E7EB', padding: '0 1.5rem', display: 'flex', gap: '0.5rem', overflowX: 'auto' }}>
        {/* Tab 1: Cashier Operations (Always Available) */}
        <button
          onClick={() => {
            setActiveTab('drawer');
          }}
          style={{
            padding: '0.875rem 1rem',
            background: 'none',
            border: 'none',
            borderBottom: activeTab === 'drawer' ? '2px solid #2563EB' : '2px solid transparent',
            color: activeTab === 'drawer' ? '#2563EB' : '#4B5563',
            fontWeight: activeTab === 'drawer' ? 600 : 500,
            cursor: 'pointer',
            fontSize: '0.875rem',
            whiteSpace: 'nowrap',
          }}
        >
          💵 Cash Drawer Shifts
        </button>

        {/* Tab 2: Tender Summary (Supervisor+) */}
        {isSupervisor && (
          <button
            onClick={() => {
              setActiveTab('summary');
            }}
            style={{
              padding: '0.875rem 1rem',
              background: 'none',
              border: 'none',
              borderBottom: activeTab === 'summary' ? '2px solid #2563EB' : '2px solid transparent',
              color: activeTab === 'summary' ? '#2563EB' : '#4B5563',
              fontWeight: activeTab === 'summary' ? 600 : 500,
              cursor: 'pointer',
              fontSize: '0.875rem',
              whiteSpace: 'nowrap',
            }}
          >
            📊 Tender Summary
          </button>
        )}

        {/* Tab 3: Escalation Reviews (Manager+) */}
        {isManager && (
          <button
            onClick={() => {
              setActiveTab('escalations');
            }}
            style={{
              padding: '0.875rem 1rem',
              background: 'none',
              border: 'none',
              borderBottom: activeTab === 'escalations' ? '2px solid #2563EB' : '2px solid transparent',
              color: activeTab === 'escalations' ? '#2563EB' : '#4B5563',
              fontWeight: activeTab === 'escalations' ? 600 : 500,
              cursor: 'pointer',
              fontSize: '0.875rem',
              whiteSpace: 'nowrap',
            }}
          >
            ⚖️ Escalation Reviews (DEF-2E.5-01)
          </button>
        )}

        {/* Tab 4: Day Close (Manager+) */}
        {isManager && (
          <button
            onClick={() => {
              setActiveTab('dayClose');
            }}
            style={{
              padding: '0.875rem 1rem',
              background: 'none',
              border: 'none',
              borderBottom: activeTab === 'dayClose' ? '2px solid #2563EB' : '2px solid transparent',
              color: activeTab === 'dayClose' ? '#2563EB' : '#4B5563',
              fontWeight: activeTab === 'dayClose' ? 600 : 500,
              cursor: 'pointer',
              fontSize: '0.875rem',
              whiteSpace: 'nowrap',
            }}
          >
            🌙 Business-Day Close
          </button>
        )}

        {/* Tab 5: Voids & Write-Offs Audit (Supervisor+) */}
        {isSupervisor && (
          <button
            onClick={() => {
              setActiveTab('audit');
            }}
            style={{
              padding: '0.875rem 1rem',
              background: 'none',
              border: 'none',
              borderBottom: activeTab === 'audit' ? '2px solid #2563EB' : '2px solid transparent',
              color: activeTab === 'audit' ? '#2563EB' : '#4B5563',
              fontWeight: activeTab === 'audit' ? 600 : 500,
              cursor: 'pointer',
              fontSize: '0.875rem',
              whiteSpace: 'nowrap',
            }}
          >
            📝 Voids & Write-Offs
          </button>
        )}

        {/* Tab 6: Unallocated Receipts Aging (Manager+) */}
        {isManager && (
          <button
            onClick={() => {
              setActiveTab('aging');
            }}
            style={{
              padding: '0.875rem 1rem',
              background: 'none',
              border: 'none',
              borderBottom: activeTab === 'aging' ? '2px solid #2563EB' : '2px solid transparent',
              color: activeTab === 'aging' ? '#2563EB' : '#4B5563',
              fontWeight: activeTab === 'aging' ? 600 : 500,
              cursor: 'pointer',
              fontSize: '0.875rem',
              whiteSpace: 'nowrap',
            }}
          >
            ⏳ Unallocated Receipts
          </button>
        )}

        {/* Tab 7: Business Owner Alerts (Manager/Owner) */}
        {(isManager || isOwner) && (
          <button
            onClick={() => {
              setActiveTab('alerts');
            }}
            style={{
              padding: '0.875rem 1rem',
              background: 'none',
              border: 'none',
              borderBottom: activeTab === 'alerts' ? '2px solid #2563EB' : '2px solid transparent',
              color: activeTab === 'alerts' ? '#2563EB' : '#4B5563',
              fontWeight: activeTab === 'alerts' ? 600 : 500,
              cursor: 'pointer',
              fontSize: '0.875rem',
              whiteSpace: 'nowrap',
            }}
          >
            🚨 High-Variance Alerts (GAP-2E.5-02)
          </button>
        )}
      </nav>

      {/* Main Content Area */}
      <main style={{ padding: '1.5rem 0' }}>
        {activeTab === 'drawer' && (
          <CashDrawerShiftManagementView
            outletId={outletId}
            staffSessionToken={staffSessionToken}
            apiClient={apiClient}
            currentUserId={currentUserId}
            userRole={userRole}
          />
        )}

        {activeTab === 'summary' && isSupervisor && (
          <DailyPosTenderSummaryView
            outletId={outletId}
            staffSessionToken={staffSessionToken}
            apiClient={apiClient}
            userRole={userRole}
          />
        )}

        {activeTab === 'escalations' && isManager && (
          <CashDrawerEscalationReviewView
            outletId={outletId}
            staffSessionToken={staffSessionToken}
            apiClient={apiClient}
            currentUserId={currentUserId}
            userRole={userRole}
          />
        )}

        {activeTab === 'dayClose' && isManager && (
          <BusinessDayCloseView
            outletId={outletId}
            staffSessionToken={staffSessionToken}
            apiClient={apiClient}
            currentUserId={currentUserId}
            userRole={userRole}
          />
        )}

        {activeTab === 'audit' && isSupervisor && (
          <VoidAndWriteOffAuditView
            outletId={outletId}
            staffSessionToken={staffSessionToken}
            apiClient={apiClient}
          />
        )}

        {activeTab === 'aging' && isManager && (
          <UnallocatedReceiptAgingView
            outletId={outletId}
            staffSessionToken={staffSessionToken}
            apiClient={apiClient}
          />
        )}

        {activeTab === 'alerts' && isManager && (
          <BusinessOwnerEscalationAlertsView
            outletId={outletId}
            staffSessionToken={staffSessionToken}
            apiClient={apiClient}
            userRole={userRole}
          />
        )}
      </main>
    </div>
  );
};

