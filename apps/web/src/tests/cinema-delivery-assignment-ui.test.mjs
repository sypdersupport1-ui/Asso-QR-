/**
 * apps/web/src/tests/cinema-delivery-assignment-ui.test.mjs
 *
 * PO-DIR-CINEMA-DELIVERY-ASSIGNMENT-FINALIZATION-01
 * Verifies UI contracts for:
 * 1. Assigned delivery employee display in StaffOrderInboxView.
 * 2. Manager-only Reassign Delivery action with mandatory reason & confirmation.
 * 3. Manager-only Override Delivery action with mandatory reason.
 * 4. Actual delivering employee attribution on Completed SeatDelivery orders.
 * 5. Manager controls hidden for non-manager roles (Cashier/Staff).
 * 6. KdsDisplayView & KdsItemActionModal SeatDelivery handover recipient selector + PIN.
 * 7. Restaurant DineIn / Takeaway workflow preservation.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC = path.resolve(__dirname, '..');

describe('Cinema Delivery Assignment UI Contracts', () => {
  const inboxSrc = fs.readFileSync(path.join(WEB_SRC, 'components/staff/StaffOrderInboxView.tsx'), 'utf8');
  const kdsDisplaySrc = fs.readFileSync(path.join(WEB_SRC, 'components/staff/kds/KdsDisplayView.tsx'), 'utf8');
  const kdsModalSrc = fs.readFileSync(path.join(WEB_SRC, 'components/staff/kds/KdsItemActionModal.tsx'), 'utf8');

  it('1. Displays assigned delivery employee and actual delivering employee attribution in StaffOrderInboxView', () => {
    assert.match(inboxSrc, /data-testid=\{`assigned-delivery-staff-\$\{order\.id\}`\}/);
    assert.match(inboxSrc, /Assigned Runner:/);
    assert.match(inboxSrc, /data-testid=\{`completed-delivery-attribution-\$\{order\.id\}`\}/);
    assert.match(inboxSrc, /order\.deliveredByStaffName \|\| order\.deliveredByStaffId/);
  });

  it('2. Provides manager-only Reassign Delivery modal with mandatory reason and confirmation', () => {
    assert.match(inboxSrc, /isDeliveryManager/);
    assert.match(inboxSrc, /data-testid=\{`reassign-delivery-btn-\$\{order\.id\}`\}/);
    assert.match(inboxSrc, /data-testid="reassign-delivery-modal"/);
    assert.match(inboxSrc, /data-testid="reassign-delivery-staff-select"/);
    assert.match(inboxSrc, /data-testid="reassign-delivery-reason-input"/);
    assert.match(inboxSrc, /A mandatory reassignment reason is required\./);
    assert.match(inboxSrc, /apiClient\.reassignSeatDelivery/);
    assert.match(inboxSrc, /Delivery reassigned for/);
  });

  it('3. Provides manager-only Override Delivery modal with mandatory reason and preserves DineIn/Takeaway', () => {
    assert.match(inboxSrc, /data-testid=\{`manager-override-deliver-btn-\$\{order\.id\}`\}/);
    assert.match(inboxSrc, /data-testid="manager-override-delivery-modal"/);
    assert.match(inboxSrc, /data-testid="manager-override-reason-input"/);
    assert.match(inboxSrc, /A mandatory override reason is required\./);
    assert.match(inboxSrc, /managerOverride:\s*true,\s*overrideReason/);
    // Preserves existing DineIn/Takeaway completion text
    assert.match(inboxSrc, /'Served ✓'/);
  });

  it('4. Hides manager-only reassignment and override controls when isDeliveryManager is false', () => {
    assert.match(inboxSrc, /\{isDeliveryManager && \(/);
    assert.match(inboxSrc, /\{reassigningOrder && isDeliveryManager && \(/);
    assert.match(inboxSrc, /\{overrideOrder && isDeliveryManager && \(/);
    assert.doesNotMatch(
      inboxSrc.match(/isDeliveryManager\s*=\s*\[([^\]]+)\]/)?.[1] ?? '',
      /'Cashier'|'Staff'|'Kitchen'/,
    );
  });

  it('5. KdsDisplayView & KdsItemActionModal enforce live delivery staff discovery, recipient PIN, and multi-ticket lock', () => {
    assert.match(kdsDisplaySrc, /apiClient\s*\.\s*kdsListDeliveryStaff/);
    assert.match(kdsDisplaySrc, /data-testid="ticket-handover-delivery-staff-select"/);
    assert.match(kdsDisplaySrc, /data-testid="ticket-handover-delivery-pin-input"/);
    assert.match(kdsDisplaySrc, /disabled=\{Boolean\(seatHandoverTicket\.assignedDeliveryStaffId\)\}/);
    assert.match(kdsModalSrc, /data-testid="handover-delivery-staff-select"/);
    assert.match(kdsModalSrc, /data-testid="handover-delivery-pin-input"/);
    assert.match(kdsModalSrc, /disabled=\{Boolean\(assignedDeliveryStaffId\)\}/);
  });
});
