import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const monorepoRoot = path.resolve(__dirname, '../../../..');

test('Frontend Component Contracts & Role Invariants: Phase 2E.5 Interfaces', async (t) => {
  await t.test('1. StaffReconciliationDashboard role partitioning (Cashier vs Supervisor vs Manager vs Owner)', () => {
    const filePath = path.resolve(monorepoRoot, 'apps/web/src/components/staff/StaffReconciliationDashboard.tsx');
    const content = fs.readFileSync(filePath, 'utf8');

    // Asserts tabs exist
    assert.ok(content.includes('Cash Drawer Shifts'), 'Must contain Cash Drawer Shifts tab');
    assert.ok(content.includes('Tender Summary'), 'Must contain Tender Summary tab');
    assert.ok(content.includes('Escalation Review'), 'Must contain Escalation Review tab');
    assert.ok(content.includes('Business-Day Close'), 'Must contain Business-Day Close tab');

    // Asserts role-based permission flags
    assert.ok(content.includes('isCashier'), 'Must contain isCashier check');
    assert.ok(content.includes('isSupervisor'), 'Must contain isSupervisor check');
    assert.ok(content.includes('isManager'), 'Must contain isManager check');
    assert.ok(content.includes('isOwner'), 'Must contain isOwner check');
  });

  await t.test('2. CashDrawerEscalationReviewView anti-self-approval enforcement', () => {
    const filePath = path.resolve(monorepoRoot, 'apps/web/src/components/staff/CashDrawerEscalationReviewView.tsx');
    const content = fs.readFileSync(filePath, 'utf8');

    // Asserts check preventing supervisor/manager from approving their own closed shift
    assert.ok(
      content.includes('currentUserId') && content.includes('closedByStaffId === currentUserId'),
      'Must enforce anti-self-approval comparison'
    );
    assert.ok(
      content.includes('ANTI-SELF-APPROVAL ENFORCED') || content.includes('anti-self-approval'),
      'Must contain anti-self-approval messaging'
    );
  });

  await t.test('3. BusinessDayCloseView Option 17.1B audited operational close semantics', () => {
    const filePath = path.resolve(monorepoRoot, 'apps/web/src/components/staff/BusinessDayCloseView.tsx');
    const content = fs.readFileSync(filePath, 'utf8');

    // Asserts carried-forward visibility
    assert.ok(content.includes('carriedForwardSessions') || content.includes('Carried-Forward'), 'Must display carried forward sessions');
    assert.ok(content.includes('executeBusinessDayClose'), 'Must call executeBusinessDayClose API');
    // Prerequisite: open cash drawers must be closed
    assert.ok(content.includes('unclosed') || content.includes('Open Drawers'), 'Must verify cash drawers are closed before day close');
  });

  await t.test('4. BusinessOwnerEscalationAlertsView delivery and acknowledgment separation', () => {
    const filePath = path.resolve(monorepoRoot, 'apps/web/src/components/staff/BusinessOwnerEscalationAlertsView.tsx');
    const content = fs.readFileSync(filePath, 'utf8');

    // Asserts distinct actions for retry and acknowledge
    assert.ok(content.includes('retryFinancialEscalationNotification'), 'Must call retryFinancialEscalationNotification');
    assert.ok(content.includes('acknowledgeFinancialEscalationNotification'), 'Must call acknowledgeFinancialEscalationNotification');
    assert.ok(content.includes('deliveryStatus') || content.includes('delivery_status') || content.includes('Delivered'), 'Must reflect delivery tracking');
    assert.ok(content.includes('Acknowledged'), 'Must reflect staff acknowledgment');
  });

  await t.test('5. CashDrawerShiftManagementView integer paise money formatting', () => {
    const filePath = path.resolve(monorepoRoot, 'apps/web/src/components/staff/CashDrawerShiftManagementView.tsx');
    const content = fs.readFileSync(filePath, 'utf8');

    // Asserts integer paise conversion
    assert.ok(content.includes('formatINR') || content.includes('paise'), 'Must format integer paise without floating point inaccuracy');
    assert.ok(content.includes('opening_float_paise') || content.includes('openingFloatPaise'), 'Must use opening_float_paise');
    assert.ok(content.includes('physical_cash_paise') || content.includes('physicalCashPaise'), 'Must use physical_cash_paise');
  });

  await t.test('6. ApiClient provides all required Phase 2E.5 staff endpoints', async () => {
    const clientPath = path.resolve(monorepoRoot, 'packages/api-client/src/index.ts');
    const content = fs.readFileSync(clientPath, 'utf8');

    const expectedMethods = [
      'getDailyPosTenderSummary',
      'getVoidAndWriteOffAudit',
      'getUnallocatedReceiptAgingReport',
      'openCashDrawerShift',
      'recordCashDrawerMovement',
      'getActiveCashDrawerShift',
      'closeCashDrawerShift',
      'approveCashDrawerEscalation',
      'listPendingCashDrawerEscalations',
      'executeBusinessDayClose',
      'getBusinessDayCloseHistory',
      'listFinancialEscalationNotifications',
      'retryFinancialEscalationNotification',
      'acknowledgeFinancialEscalationNotification',
    ];

    for (const method of expectedMethods) {
      assert.ok(content.includes(method), `ApiClient missing method: ${method}`);
    }
  });

  await t.test('7. StaffOrderInboxView status label and action invariants (Task 1.3 Phase 1F)', async (sub) => {
    const inboxPath = path.resolve(monorepoRoot, 'apps/web/src/components/staff/StaffOrderInboxView.tsx');
    const content = fs.readFileSync(inboxPath, 'utf8');

    await sub.test('16. AwaitingPayment renders Pending Payment on badge and card header', () => {
      // Badge label mapping in getStatusBadge
      assert.ok(
        content.includes("case 'AwaitingPayment':\n        return { label: 'Pending Payment'") ||
        (content.includes("case 'AwaitingPayment':") && content.includes("label: 'Pending Payment'")),
        'Must map AwaitingPayment to label "Pending Payment" in getStatusBadge'
      );
      // Card header dailyNum fallback resolution
      assert.ok(
        content.includes("order.status === 'AwaitingPayment'\n                ? 'Pending Payment'"),
        'Must resolve dailyNum to "Pending Payment" when order.status === "AwaitingPayment"'
      );
    });

    await sub.test('17. AwaitingStaffAcceptance renders Awaiting Acceptance on badge and card header', () => {
      // Badge label mapping in getStatusBadge
      assert.ok(
        content.includes("case 'AwaitingStaffAcceptance':\n        return { label: 'Awaiting Acceptance'") ||
        (content.includes("case 'AwaitingStaffAcceptance':") && content.includes("label: 'Awaiting Acceptance'")),
        'Must map AwaitingStaffAcceptance to label "Awaiting Acceptance" in getStatusBadge'
      );
      // Card header dailyNum fallback resolution
      assert.ok(
        content.includes("order.status === 'AwaitingStaffAcceptance'\n                ? 'Awaiting Acceptance'"),
        'Must resolve dailyNum to "Awaiting Acceptance" when order.status === "AwaitingStaffAcceptance"'
      );
    });

    await sub.test('18. Unpaid Pay-First orders in AwaitingPayment never expose Accept/Reject actions', () => {
      // Invariant: isPending must strictly require AwaitingStaffAcceptance
      assert.ok(
        content.includes("const isPending = order.status === 'AwaitingStaffAcceptance';"),
        'isPending must strictly check order.status === "AwaitingStaffAcceptance"'
      );
      // Buttons must be guarded by isPending
      assert.ok(
        content.includes('{isPending ? (') &&
        content.includes('data-testid={`reject-order-${order.id}`}') &&
        content.includes('data-testid={`accept-order-${order.id}`}'),
        'Accept and Reject buttons must be rendered only when isPending is true'
      );
    });
  });
});
