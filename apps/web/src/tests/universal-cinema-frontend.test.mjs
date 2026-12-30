/**
 * apps/web/src/tests/universal-cinema-frontend.test.mjs
 *
 * PO-DIR-ASSO-DEV-DAY-2-CINEMA-UNIVERSAL-QR-FRONTEND-01
 * Verifies:
 * 1. Permanent /order route, layout, and .well-known app-link preparation exist.
 * 2. Seat input normalization and validation rules match backend invariants.
 * 3. ApiClient universal cinema & admin screen methods use credentialed fetch and handle 401 expiry.
 * 4. Customer, Staff Inbox, KDS, and Admin UI components preserve restaurant workflows while
 *    rendering cinema destination badges and admin screen controls.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ApiClient } from '../../../../packages/api-client/src/index.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const monorepoRoot = path.resolve(__dirname, '../../../..');

describe('Day 2 Universal Cinema QR Frontend Contracts & ApiClient', () => {
  it('provides permanent /order route, layout, and app-link documentation', () => {
    const pagePath = path.resolve(monorepoRoot, 'apps/web/src/app/order/page.tsx');
    const layoutPath = path.resolve(monorepoRoot, 'apps/web/src/app/order/layout.tsx');
    const readmePath = path.resolve(monorepoRoot, 'apps/web/public/.well-known/README.md');

    assert.ok(fs.existsSync(pagePath), '/order/page.tsx must exist');
    assert.ok(fs.existsSync(layoutPath), '/order/layout.tsx must exist');
    assert.ok(fs.existsSync(readmePath), '.well-known/README.md must exist');

    const pageSrc = fs.readFileSync(pagePath, 'utf8');
    assert.ok(pageSrc.includes('UniversalCinemaOrderView'));
    const layoutSrc = fs.readFileSync(layoutPath, 'utf8');
    assert.ok(layoutSrc.includes('CustomerSessionProvider'));
    assert.ok(layoutSrc.includes('CartProvider'));
  });

  it('implements cinema discovery, screen selection, seat validation, and server-side session recovery in UniversalCinemaOrderView', () => {
    const viewSrc = fs.readFileSync(
      path.resolve(monorepoRoot, 'apps/web/src/components/customer/UniversalCinemaOrderView.tsx'),
      'utf8',
    );

    assert.ok(viewSrc.includes('listUniversalCinemas'));
    assert.ok(viewSrc.includes('establishUniversalSession'));
    assert.ok(viewSrc.includes('recoverUniversalSession'));
    assert.ok(viewSrc.includes('/^[A-Z]{1,3}-?[0-9]{1,3}$/'));
    assert.ok(viewSrc.includes('universal-session-expired-alert'));
    assert.ok(viewSrc.includes('destination-review-card'));
    assert.ok(viewSrc.includes('MenuCatalogView'));
  });

  it('calls credentialed universal cinema and admin screen endpoints via ApiClient', async () => {
    const calls = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith('/customer/v1/universal/cinemas')) {
        return new Response(
          JSON.stringify({
            cinemas: [
              {
                tenant_id: 't1',
                tenant_name: 'Starlight',
                outlet_id: 'o1',
                outlet_name: 'Starlight IMAX',
                currency: 'INR',
                screens: [{ id: 's1', screen_code: 'SCR-1', screen_label: 'Screen 1' }],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (String(url).endsWith('/customer/v1/universal/session') && init.method === 'POST') {
        return new Response(
          JSON.stringify({
            business: { id: 't1', name: 'Starlight' },
            outlet: { id: 'o1', name: 'Starlight IMAX', currency: 'INR' },
            service_context: { id: 'c1', type: 'Takeaway', uses_table_session: false, context_generation: 1 },
            destination: {
              screen_id: 's1',
              screen_code: 'SCR-1',
              screen_label: 'Screen 1',
              seat_number: 'A5',
              fulfillment_mode: 'SeatDelivery',
            },
            session_reused: false,
          }),
          { status: 200 },
        );
      }
      if (String(url).endsWith('/customer/v1/universal/session') && (!init.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({ error: { code: 'guest_session_unauthorized', message: 'Expired' } }),
          { status: 401 },
        );
      }
      if (String(url).includes('/staff/v1/admin/outlets/o1/screens')) {
        return new Response(
          JSON.stringify({
            screens: [{ id: 's1', tenantId: 't1', outletId: 'o1', screenCode: 'SCR-1', screenLabel: 'Screen 1', isActive: true }],
            screen: { id: 's1', tenantId: 't1', outletId: 'o1', screenCode: 'SCR-1', screenLabel: 'Screen 1', isActive: true },
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    };

    try {
      const client = new ApiClient('http://localhost:3001');
      const discovery = await client.listUniversalCinemas();
      assert.equal(discovery.cinemas.length, 1);
      assert.equal(calls[0].init.credentials, 'include');

      const created = await client.createUniversalSession({
        tenant_id: 't1',
        outlet_id: 'o1',
        screen_id: 's1',
        seat_number: 'A5',
      });
      assert.equal(created.destination.seat_number, 'A5');
      assert.equal(calls[1].init.credentials, 'include');

      await assert.rejects(() => client.getUniversalSession(), (err) => err.statusCode === 401);
      assert.equal(calls[2].init.credentials, 'include');

      const screens = await client.listAdminCinemaScreens('o1', 'staff-jwt');
      assert.equal(screens.length, 1);
      const createdScreen = await client.createAdminCinemaScreen('o1', { screenCode: 'SCR-1', screenLabel: 'Screen 1' }, 'staff-jwt');
      assert.equal(createdScreen.screenCode, 'SCR-1');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('preserves destination in MenuCatalogView, CartDrawer, and OrderStatusTracker without exposing tokens', () => {
    const menuSrc = fs.readFileSync(
      path.resolve(monorepoRoot, 'apps/web/src/components/customer/MenuCatalogView.tsx'),
      'utf8',
    );
    const cartSrc = fs.readFileSync(
      path.resolve(monorepoRoot, 'apps/web/src/components/customer/CartDrawer.tsx'),
      'utf8',
    );
    const trackerSrc = fs.readFileSync(
      path.resolve(monorepoRoot, 'apps/web/src/components/customer/OrderStatusTracker.tsx'),
      'utf8',
    );

    assert.ok(menuSrc.includes('cinema-destination-banner'));
    assert.ok(menuSrc.includes('table-context-pill'));
    assert.ok(cartSrc.includes('cart-cinema-destination'));
    assert.ok(cartSrc.includes('if (session.cinemaDestination)'));
    assert.ok(cartSrc.includes('apiClient.submitCustomerOrder('));
    assert.ok(cartSrc.includes('/customer/orders/${encodeURIComponent(orderResponse.id)}/track'));
    assert.ok(cartSrc.includes('apiClient.submitPayFirstOrder('));
    assert.ok(cartSrc.includes('/customer/checkout?order_id='));
    assert.ok(cartSrc.includes('disabled={submitting || !session}'));
    assert.ok(cartSrc.includes('setSubmitError(msg)'));
    assert.ok(cartSrc.includes("qrToken === 'universal-cinema'") || cartSrc.includes('screenLabel'));
    assert.ok(trackerSrc.includes('cinema-order-destination'));
    assert.ok(trackerSrc.includes('table-info-display'));
    assert.ok(!trackerSrc.includes('{order.tracking_token}'));
  });

  it('submits standard cinema order via ApiClient.submitCustomerOrder with Idempotency-Key and handles errors', async () => {
    const calls = [];
    const origFetch = globalThis.fetch;
    let shouldFail = false;
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url: String(url), init });
      if (shouldFail) {
        return new Response(JSON.stringify({ error: { code: 'order_failed', message: 'Temporary error' } }), { status: 500 });
      }
      return new Response(
        JSON.stringify({
          id: 'ord-123',
          status: 'AwaitingStaffAcceptance',
          daily_order_number: null,
          bill_id: null,
          session_id: null,
          subtotal_paise: 32000,
          tax_paise: 0,
          tax_breakdown: { cgst_paise: 0, sgst_paise: 0 },
          total_paise: 32000,
          currency: 'INR',
          customer_notes: null,
          screen_id: 's1',
          screen_label: 'Screen 1',
          seat_number: 'A5',
          fulfillment_mode: 'SeatDelivery',
          tracking_token: 'trk_abc',
          items: [],
          created_at: new Date().toISOString(),
        }),
        { status: 201 },
      );
    };

    try {
      const client = new ApiClient('http://localhost:3001');
      const res = await client.submitCustomerOrder(
        { items: [{ item_id: 'i1', quantity: 1 }] },
        'idem-cinema-1',
      );
      assert.equal(res.id, 'ord-123');
      assert.equal(res.status, 'AwaitingStaffAcceptance');
      assert.equal(res.seat_number, 'A5');
      assert.equal(calls[0].url, 'http://localhost:3001/customer/v1/orders');
      assert.equal(calls[0].init.credentials, 'include');
      assert.equal(calls[0].init.headers['Idempotency-Key'], 'idem-cinema-1');

      shouldFail = true;
      await assert.rejects(
        () => client.submitCustomerOrder({ items: [{ item_id: 'i1', quantity: 1 }] }, 'idem-cinema-2'),
        /Temporary error/,
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('renders cinema destination badges in StaffOrderInboxView, KdsDisplayView, and screen management in BusinessOutletsAdminView', () => {
    const staffSrc = fs.readFileSync(
      path.resolve(monorepoRoot, 'apps/web/src/components/staff/StaffOrderInboxView.tsx'),
      'utf8',
    );
    const kdsSrc = fs.readFileSync(
      path.resolve(monorepoRoot, 'apps/web/src/components/staff/kds/KdsDisplayView.tsx'),
      'utf8',
    );
    const adminSrc = fs.readFileSync(
      path.resolve(monorepoRoot, 'apps/web/src/components/admin/BusinessOutletsAdminView.tsx'),
      'utf8',
    );

    assert.ok(staffSrc.includes('staff-order-cinema-destination-'));
    assert.ok(kdsSrc.includes('kds-ticket-cinema-destination-'));
    assert.ok(adminSrc.includes('admin-cinema-screens-panel'));
    assert.ok(adminSrc.includes('toggle-universal-cinema-btn'));
    assert.ok(adminSrc.includes('createAdminCinemaScreen'));
    assert.ok(adminSrc.includes('updateAdminCinemaScreen'));
  });

  it('shows Out for Delivery after kitchen handover and Delivered to your seat after seat delivery', async () => {
    const moneyMod = await import('../lib/customer-money.ts');
    const trackerSrc = fs.readFileSync(
      path.resolve(monorepoRoot, 'apps/web/src/components/customer/OrderStatusTracker.tsx'),
      'utf8',
    );
    const staffSrc = fs.readFileSync(
      path.resolve(monorepoRoot, 'apps/web/src/components/staff/StaffOrderInboxView.tsx'),
      'utf8',
    );

    const outForDelivery = moneyMod.mapOrderStatusToCustomerView('Released', {
      fulfillmentMode: 'SeatDelivery',
      kitchenHandoverCompleted: true,
      screenLabel: 'Screen 1',
      seatNumber: 'C1',
    });
    assert.equal(outForDelivery.label, 'Out for Delivery');
    assert.equal(outForDelivery.isTerminal, false);
    assert.ok(outForDelivery.subtitle.includes('Screen 1'));
    assert.ok(outForDelivery.subtitle.includes('Seat C1'));

    const delivered = moneyMod.mapOrderStatusToCustomerView('Completed', {
      fulfillmentMode: 'SeatDelivery',
      kitchenHandoverCompleted: true,
      screenLabel: 'Screen 1',
      seatNumber: 'C1',
    });
    assert.equal(delivered.label, 'Delivered to your seat');
    assert.equal(delivered.isTerminal, true);

    // Restaurant DineIn remains unchanged
    const dineInCompleted = moneyMod.mapOrderStatusToCustomerView('Completed');
    assert.equal(dineInCompleted.label, 'Order Completed');

    assert.ok(trackerSrc.includes('kitchen_handover_completed'));
    assert.ok(staffSrc.includes('Ready for Seat Delivery'));
    assert.ok(staffSrc.includes('Awaiting Acceptance') && staffSrc.includes('Accepted — In Custody'));
    assert.ok(staffSrc.includes('Mark Delivered to Seat'));
    assert.ok(staffSrc.includes('Delivered to Seat ✓'));
  });
});
