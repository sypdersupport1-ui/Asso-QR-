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
import { ApiClient } from '../../../../packages/api-client/src/index.ts';
import {
  resolveDeliveryManagerCapability,
  resolveSeatDeliveryReceiveCapability,
  resolveEffectiveStaffRole,
} from '../lib/staff-capabilities.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC = path.resolve(__dirname, '..');

describe('Cinema Delivery Assignment UI Contracts', () => {
  const inboxSrc = fs.readFileSync(path.join(WEB_SRC, 'components/staff/StaffOrderInboxView.tsx'), 'utf8');
  const kdsDisplaySrc = fs.readFileSync(path.join(WEB_SRC, 'components/staff/kds/KdsDisplayView.tsx'), 'utf8');
  const kdsModalSrc = fs.readFileSync(path.join(WEB_SRC, 'components/staff/kds/KdsItemActionModal.tsx'), 'utf8');

  it('1. Displays assigned delivery employee, custody state, Accept Handover, and actual delivering employee attribution in StaffOrderInboxView', () => {
    assert.match(inboxSrc, /data-testid="assigned-deliveries-section"/);
    assert.match(inboxSrc, /apiClient\.listAssignedDeliveries/);
    assert.match(inboxSrc, /assignedDeliveries\.map/);
    assert.match(inboxSrc, /data-testid=\{`accept-handover-btn-\$\{o\.id\}`\}/);
    assert.match(inboxSrc, /apiClient\.acceptSeatDeliveryHandover/);
    assert.match(inboxSrc, /Awaiting Acceptance/);
    assert.match(inboxSrc, /Accepted — In Custody/);
    assert.match(inboxSrc, /data-testid=\{`assigned-delivery-staff-\$\{order\.id\}`\}/);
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

  it('5. KdsDisplayView & KdsItemActionModal enforce live delivery staff discovery without recipient PIN and lock multi-ticket selector', () => {
    assert.match(kdsDisplaySrc, /apiClient\s*\.\s*kdsListDeliveryStaff/);
    assert.match(kdsDisplaySrc, /Assign Delivery Employee/);
    assert.match(kdsDisplaySrc, /data-testid="ticket-handover-delivery-staff-select"/);
    assert.doesNotMatch(kdsDisplaySrc, /ticket-handover-delivery-pin-input/);
    assert.match(kdsDisplaySrc, /disabled=\{Boolean\(seatHandoverTicket\.assignedDeliveryStaffId\)\}/);
    assert.match(kdsModalSrc, /Assign Delivery Employee/);
    assert.match(kdsModalSrc, /data-testid="handover-delivery-staff-select"/);
    assert.doesNotMatch(kdsModalSrc, /handover-delivery-pin-input/);
    assert.match(kdsModalSrc, /disabled=\{Boolean\(assignedDeliveryStaffId\)\}/);
  });

  it('6. KdsDisplayView loads delivery staff in HttpOnly cookie mode (empty staffSessionToken) and clears stale outlet state', () => {
    // Must not guard out when staffSessionToken is empty and deviceToken is undefined
    assert.doesNotMatch(kdsDisplaySrc, /\(!staffSessionToken\s*&&\s*!deviceToken\)/);
    assert.match(kdsDisplaySrc, /if\s*\(isLocalMockMode\(\)\s*\|\|\s*!outletId\)/);
    assert.match(kdsDisplaySrc, /setOutletDeliveryStaff\(\[\]\)/);
    assert.match(kdsDisplaySrc, /if\s*\(!cancelled\)/);
  });

  it('7. ApiClient.kdsListDeliveryStaff uses credentials: include in cookie mode and rejects 401/403 without populating', async () => {
    const originalFetch = globalThis.fetch;
    try {
      const calls = [];
      globalThis.fetch = async (url, init) => {
        calls.push({ url: String(url), init });
        return new Response(
          JSON.stringify({
            staff: [{ id: 'runner-1', name: 'Runner One', role: 'CinemaRunner', roles: ['CinemaRunner'] }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      };

      const client = new ApiClient('https://preview.example.test');
      const res = await client.kdsListDeliveryStaff('outlet-1', { deviceToken: undefined, staffToken: '' });
      assert.equal(res.staff.length, 1);
      assert.equal(res.staff[0].name, 'Runner One');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].init.credentials, 'include');
      const hdrs = new Headers(calls[0].init.headers);
      assert.equal(hdrs.get('Authorization'), null);
      assert.equal(hdrs.get('X-ASSO-Requested-With'), 'web-client');

      // 401/403 rejection throws cleanly
      globalThis.fetch = async () =>
        new Response(
          JSON.stringify({ error: { code: 'unauthorized', message: 'Staff authentication required' } }),
          { status: 403, headers: { 'content-type': 'application/json' } },
        );
      await assert.rejects(
        () => client.kdsListDeliveryStaff('outlet-2', { deviceToken: undefined, staffToken: '' }),
        /Staff authentication required/,
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('8. Dynamic manager & runner capability resolution for Bob, Charlie, Emma, and fail-closed negative cases', () => {
    const OUTLET_CINEMA = '22222222-2222-2222-2222-222222222222';
    const OTHER_OUTLET = '33333333-3333-3333-3333-333333333333';
    const ordersPageSrc = fs.readFileSync(path.join(WEB_SRC, 'app/staff/orders/page.tsx'), 'utf8');

    // Bob: legacy Manager + dynamic ShiftSupervisor, no seat_delivery.receive
    const bobRoles = [{ role_template_id: 'tpl-sup', role_name: 'ShiftSupervisor', outlet_id: OUTLET_CINEMA }];
    const bobPerms = [];
    assert.equal(resolveDeliveryManagerCapability(bobRoles, OUTLET_CINEMA), true);
    assert.equal(resolveEffectiveStaffRole('Manager', bobRoles, OUTLET_CINEMA), 'ShiftSupervisor');
    assert.equal(resolveSeatDeliveryReceiveCapability(bobPerms, OUTLET_CINEMA), false);

    // Charlie: legacy Cashier + dynamic CinemaRunner + seat_delivery.receive
    const charlieRoles = [{ role_template_id: 'tpl-run', role_name: 'CinemaRunner', outlet_id: OUTLET_CINEMA }];
    const charliePerms = [{ permission_id: 'seat_delivery.receive', outlet_ids: [OUTLET_CINEMA], tenant_wide: false }];
    assert.equal(resolveDeliveryManagerCapability(charlieRoles, OUTLET_CINEMA), false);
    assert.equal(resolveEffectiveStaffRole('Cashier', charlieRoles, OUTLET_CINEMA), 'Cashier');
    assert.equal(resolveSeatDeliveryReceiveCapability(charliePerms, OUTLET_CINEMA), true);

    // Emma: legacy Staff + dynamic Kitchen, no seat_delivery.receive
    const emmaRoles = [{ role_template_id: 'tpl-kit', role_name: 'Kitchen', outlet_id: OUTLET_CINEMA }];
    const emmaPerms = [];
    assert.equal(resolveDeliveryManagerCapability(emmaRoles, OUTLET_CINEMA), false);
    assert.equal(resolveEffectiveStaffRole('Staff', emmaRoles, OUTLET_CINEMA), 'Cashier');
    assert.equal(resolveSeatDeliveryReceiveCapability(emmaPerms, OUTLET_CINEMA), false);

    // Negative cases: legacy Manager without dynamic role, custom BusinessOwner without system template, malformed/other outlet
    assert.equal(resolveDeliveryManagerCapability([], OUTLET_CINEMA), false);
    assert.equal(resolveEffectiveStaffRole('Manager', [], OUTLET_CINEMA), 'Cashier');
    assert.equal(
      resolveDeliveryManagerCapability([{ role_template_id: 'tpl-bo', role_name: 'BusinessOwner', outlet_id: null }], OUTLET_CINEMA),
      false,
    );
    assert.equal(
      resolveDeliveryManagerCapability(
        [{ role_template_id: 'tpl-bo', role_name: 'BusinessOwner', outlet_id: null, is_system_template: true }],
        OUTLET_CINEMA,
      ),
      true,
    );
    assert.equal(resolveDeliveryManagerCapability(null, OUTLET_CINEMA), false);
    assert.equal(resolveDeliveryManagerCapability([{ bad: 123 }], OUTLET_CINEMA), false);
    assert.equal(resolveDeliveryManagerCapability(bobRoles, OTHER_OUTLET), false);
    assert.equal(resolveSeatDeliveryReceiveCapability(charliePerms, OTHER_OUTLET), false);

    // Wiring contracts: StaffOrdersPage passes canManageDelivery + canReceiveSeatDelivery; StaffOrderInboxView gates runner endpoint & drops legacy Manager fallback
    assert.match(ordersPageSrc, /canManageDelivery=\{canManageDelivery\}/);
    assert.match(ordersPageSrc, /canReceiveSeatDelivery=\{hasPermission\('seat_delivery\.receive', outletId\)\}/);
    assert.match(inboxSrc, /canReceiveSeatDelivery\s*&&\s*typeof apiClient\.listAssignedDeliveries === 'function'/);
    assert.doesNotMatch(inboxSrc, /isDeliveryManager[\s\S]*?'Manager'/);
  });
});
