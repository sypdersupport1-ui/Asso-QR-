/**
 * apps/web/src/tests/customer-journey.test.mjs
 *
 * Phase 3 Customer QR Ordering Frontend Integration Test Suite
 * Authority: Task 1.2 Phase 3 §12, §13, §15, AGENTS.md §2.1, §4, §8
 *
 * Tests the complete customer journey against the actual local mock server
 * (scripts/dev-mock-server.mjs) using canonical @asso/api-client contracts.
 * Zero hosted Supabase connections.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test, before, after } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ApiClient } from '../../../../packages/api-client/src/index.ts';
import {
  createMockRequestHandler,
  mockStore,
} from '../../../../scripts/dev-mock-server.mjs';
import {
  calculateCartLinePaise,
  calculateCartTotalsPaise,
  composeLineItemNotes,
  deriveCheckoutPresentationState,
  filterMenuCategories,
  formatCountdownMMSS,
  formatPaiseINR,
  isTerminalOrderStatus,
  mapOrderStatusToCustomerView,
  shouldInitiatePaymentIntent,
} from '../lib/customer-money.ts';
import {
  getCustomerApiBaseUrl,
  getStaffApiBaseUrl,
} from '../lib/customer-api.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const monorepoRoot = path.resolve(__dirname, '../../../..');

const TEST_PORT = 4025;
let mockServer;
let baseUrl;
let apiClient;

before(async () => {
  process.env.ASSO_MOCK_MODE = 'true';
  process.env.NODE_ENV = 'development';
  mockStore.reset();
  mockServer = http.createServer(createMockRequestHandler(mockStore));
  await new Promise((resolve) => {
    mockServer.listen(TEST_PORT, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${String(TEST_PORT)}`;
      apiClient = new ApiClient(baseUrl);
      resolve();
    });
  });
});

after(async () => {
  if (mockServer) {
    await new Promise((resolve) => {
      mockServer.close(resolve);
    });
  }
});

test('Phase 3 Customer Frontend Integration & Contract Suite', async (t) => {
  await t.test('1. All Phase 3 customer routes, contexts, helpers, and components exist', () => {
    const requiredFiles = [
      'apps/web/src/lib/customer-money.ts',
      'apps/web/src/lib/customer-api.ts',
      'apps/web/src/lib/mock-dev-controls.ts',
      'apps/web/src/context/CustomerSessionContext.tsx',
      'apps/web/src/context/CartContext.tsx',
      'apps/web/src/app/customer/layout.tsx',
      'apps/web/src/app/customer/[token]/page.tsx',
      'apps/web/src/app/customer/[token]/menu/page.tsx',
      'apps/web/src/app/customer/checkout/page.tsx',
      'apps/web/src/app/customer/orders/[orderId]/track/page.tsx',
      'apps/web/src/components/customer/QrBootstrapView.tsx',
      'apps/web/src/components/customer/MenuCatalogView.tsx',
      'apps/web/src/components/customer/ItemCustomizationModal.tsx',
      'apps/web/src/components/customer/CartDrawer.tsx',
      'apps/web/src/components/customer/PayFirstCheckoutView.tsx',
      'apps/web/src/components/customer/OrderStatusTracker.tsx',
    ];

    for (const rel of requiredFiles) {
      const full = path.resolve(monorepoRoot, rel);
      assert.ok(fs.existsSync(full), `Missing required Phase 3 file: ${rel}`);
    }
  });

  await t.test('2. Mock environment configuration targets 127.0.0.1:4010 and preserves production guards', () => {
    const rootPkg = JSON.parse(fs.readFileSync(path.resolve(monorepoRoot, 'package.json'), 'utf8'));
    const webPkg = JSON.parse(fs.readFileSync(path.resolve(monorepoRoot, 'apps/web/package.json'), 'utf8'));

    assert.ok(rootPkg.scripts['dev:mock-api'].includes('ASSO_MOCK_MODE=true'));
    assert.ok(rootPkg.scripts['dev:web:mock'].includes('http://127.0.0.1:4010'));
    assert.ok(webPkg.scripts['dev:mock'].includes('http://127.0.0.1:4010'));

    // Production guard in customer-api.ts
    const customerApiSrc = fs.readFileSync(
      path.resolve(monorepoRoot, 'apps/web/src/lib/customer-api.ts'),
      'utf8',
    );
    assert.ok(
      customerApiSrc.includes("process.env.NODE_ENV !== 'production'") &&
        customerApiSrc.includes("process.env.NEXT_PUBLIC_MOCK_API === 'true'"),
      'isLocalMockMode must require non-production NODE_ENV and explicit NEXT_PUBLIC_MOCK_API=true',
    );
  });

  await t.test('3. Security invariants: zero URL token leakage, zero token console.log, gated DEMO controls', () => {
    const customerFiles = [
      'apps/web/src/components/customer/QrBootstrapView.tsx',
      'apps/web/src/components/customer/MenuCatalogView.tsx',
      'apps/web/src/components/customer/CartDrawer.tsx',
      'apps/web/src/components/customer/PayFirstCheckoutView.tsx',
      'apps/web/src/components/customer/OrderStatusTracker.tsx',
      'apps/web/src/app/customer/checkout/page.tsx',
      'apps/web/src/context/CustomerSessionContext.tsx',
    ];

    for (const rel of customerFiles) {
      const src = fs.readFileSync(path.resolve(monorepoRoot, rel), 'utf8');
      assert.equal(src.includes('console.log('), false, `Must not use console.log in ${rel}`);
      assert.equal(src.includes('?tracking_token='), false, `Must not pass tracking_token in URL in ${rel}`);
      assert.equal(src.includes('&token='), false, `Must not pass token in URL query string in ${rel}`);
      assert.equal(src.includes('?guest_session_token='), false, `Must not pass guest_session_token in URL in ${rel}`);
    }

    // Confirm responsive mobile-first grid & max-width layouts exist
    const menuSrc = fs.readFileSync(
      path.resolve(monorepoRoot, 'apps/web/src/components/customer/MenuCatalogView.tsx'),
      'utf8',
    );
    assert.ok(menuSrc.includes('repeat(auto-fill, minmax('), 'MenuCatalogView must use responsive CSS grid');
  });

  await t.test('4. Integer paise money calculations, formatting, and customization notes', () => {
    assert.equal(formatPaiseINR(0), '₹0.00');
    assert.equal(formatPaiseINR(4500), '₹45.00');
    assert.equal(formatPaiseINR(28000), '₹280.00');
    assert.equal(formatPaiseINR(123456), '₹1,234.56');
    assert.throws(() => formatPaiseINR(19.99), /integer paise/);

    const cartItems = [
      {
        cartKey: 'item-1',
        item_id: 'item-paneer-tikka',
        name: 'Paneer Tikka',
        base_price_paise: 28000,
        quantity: 2,
        is_veg: true,
        modifiers: [{ id: 'mod-spice-hot', name: 'Extra Spicy', price_paise: 0 }],
        notes: 'Extra mint chutney',
      },
      {
        cartKey: 'item-2',
        item_id: 'item-butter-naan',
        name: 'Butter Naan',
        base_price_paise: 6000,
        quantity: 3,
        is_veg: true,
        modifiers: [],
        notes: '',
      },
    ];

    assert.equal(calculateCartLinePaise(cartItems[0]), 56000);
    assert.equal(calculateCartLinePaise(cartItems[1]), 18000);

    const totals = calculateCartTotalsPaise(cartItems);
    assert.equal(totals.itemCount, 5);
    assert.equal(totals.subtotalPaise, 74000);
    assert.equal(totals.taxPaise, 0);
    assert.equal(totals.totalPaise, 74000);

    const composedNotes = composeLineItemNotes(cartItems[0].modifiers, cartItems[0].notes);
    assert.equal(composedNotes, 'Options: Extra Spicy | Extra mint chutney');
    assert.equal(formatCountdownMMSS(180), '03:00');
    assert.equal(formatCountdownMMSS(65), '01:05');
  });

  await t.test('5. Live QR bootstrap success and failure against mock API', async () => {
    const ok = await apiClient.resolveQrToken('demo-table-04');
    assert.equal(ok.business.name, 'The Spice Pavilion');
    assert.equal(ok.service_context.label, 'Table 4');
    assert.ok(ok.guest_session_token);

    await assert.rejects(
      () => apiClient.resolveQrToken('revoked-table-09'),
      /revoked|inactive/i,
    );
    await assert.rejects(
      () => apiClient.resolveQrToken('non-existent-qr-xyz'),
      /not found/i,
    );
  });

  await t.test('6. Live menu loading, category filtering, search, veg/non-veg filters, and unavailable items', async () => {
    const qr = await apiClient.resolveQrToken('demo-table-04');
    const menu = await apiClient.getPublishedMenu(qr.guest_session_token, qr.outlet.id);
    assert.equal(menu.currency, 'INR');
    assert.ok(menu.categories.length >= 5);

    // Category filter
    const startersOnly = filterMenuCategories(menu.categories, '', 'ALL', 'cat-starters');
    assert.equal(startersOnly.length, 1);
    assert.equal(startersOnly[0].id, 'cat-starters');

    // Search filter
    const biryaniSearch = filterMenuCategories(menu.categories, 'biryani', 'ALL', null);
    assert.equal(biryaniSearch.length, 1);
    assert.ok(biryaniSearch[0].items.every((i) => i.name.toLowerCase().includes('biryani')));

    // Veg filter
    const vegOnly = filterMenuCategories(menu.categories, '', 'VEG', null);
    assert.ok(vegOnly.length > 0);
    for (const cat of vegOnly) {
      assert.ok(cat.items.every((i) => i.is_veg === true));
    }

    // Non-Veg filter
    const nonVegOnly = filterMenuCategories(menu.categories, '', 'NON_VEG', null);
    assert.ok(nonVegOnly.length > 0);
    for (const cat of nonVegOnly) {
      assert.ok(cat.items.every((i) => i.is_veg === false));
    }

    // Verify unavailable item exists in fixture and backend rejects ordering it
    const pomfret = startersOnly[0].items.find((i) => i.id === 'item-tandoori-pomfret');
    assert.ok(pomfret);
    assert.equal(pomfret.is_available, false);

    await assert.rejects(
      () =>
        apiClient.submitPayFirstOrder(
          {
            tenant_id: qr.business.id,
            outlet_id: qr.outlet.id,
            context_id: qr.service_context.id,
            items: [{ item_id: 'item-tandoori-pomfret', quantity: 1 }],
          },
          'idemp-web-unavailable-01',
          qr.guest_session_token,
        ),
      /unavailable/i,
    );
  });

  await t.test('7. Full end-to-end checkout, payment intent, hold countdown, DEMO success & live order tracking progression', async () => {
    const qr = await apiClient.resolveQrToken('demo-table-04');

    // Submit pay-first order via canonical ApiClient
    const order = await apiClient.submitPayFirstOrder(
      {
        tenant_id: qr.business.id,
        outlet_id: qr.outlet.id,
        context_id: qr.service_context.id,
        customer_notes: 'Serve starters first',
        items: [
          {
            item_id: 'item-paneer-tikka',
            quantity: 2,
            notes: composeLineItemNotes(
              [{ id: 'mod-spice-med', name: 'Medium Spice', price_paise: 0 }],
              'Less oil',
            ),
          },
          { item_id: 'item-butter-naan', quantity: 2 },
        ],
      },
      'idemp-e2e-journey-01',
      qr.guest_session_token,
    );

    assert.ok(order.id);
    assert.equal(order.status, 'AwaitingPayment');
    assert.equal(order.total_paise, 28000 * 2 + 6000 * 2); // 68000 paise = ₹680.00
    assert.ok(order.tracking_token);

    // Create payment intent sending canonical JSON body
    const intent = await apiClient.getPaymentIntent(
      order.id,
      {
        tenant_id: qr.business.id,
        outlet_id: qr.outlet.id,
        payment_method: 'UPI',
      },
      'idemp-e2e-intent-01',
      qr.guest_session_token,
    );
    assert.ok(intent.payment_intent_id);
    assert.equal(intent.payment_method, 'UPI');
    assert.equal(intent.amount_paise, 68000);
    assert.ok(intent.qr_data.includes('am=680.00'));
    assert.ok(intent.remaining_seconds > 0 && intent.remaining_seconds <= 180);

    // Poll hold status via header token
    const holdBefore = await apiClient.getHoldStatus(order.id, {
      tenantId: qr.business.id,
      outletId: qr.outlet.id,
      trackingToken: order.tracking_token,
    });
    assert.equal(holdBefore.status, 'AwaitingPayment');
    assert.equal(holdBefore.is_hold_active, true);
    assert.equal(holdBefore.remaining_balance_paise, 68000);

    // Simulate DEMO payment success
    const paySim = await fetch(`${baseUrl}/mock/orders/${order.id}/simulate-payment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ outcome: 'success' }),
    });
    assert.equal(paySim.status, 200);

    const holdAfter = await apiClient.getHoldStatus(order.id, {
      tenantId: qr.business.id,
      outletId: qr.outlet.id,
      trackingToken: order.tracking_token,
    });
    assert.equal(holdAfter.status, 'Released');
    assert.equal(holdAfter.total_received_paise, 68000);
    assert.equal(holdAfter.remaining_balance_paise, 0);

    // Track order & step through kitchen progression: Released -> Preparing -> Ready -> Completed
    const tracked1 = await apiClient.getCustomerOrder(order.id, order.tracking_token);
    assert.equal(tracked1.order.status, 'Released');
    assert.ok(tracked1.order.daily_order_number?.startsWith('#'));
    assert.equal(mapOrderStatusToCustomerView(tracked1.order.status).activeStepIndex, 1);
    assert.equal(isTerminalOrderStatus(tracked1.order.status), false);

    for (const [nextStatus, expectedStep, expectedTerminal] of [
      ['Preparing', 2, false],
      ['Ready', 3, false],
      ['Completed', 4, true],
    ]) {
      const stepRes = await fetch(`${baseUrl}/mock/orders/${order.id}/simulate-status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      });
      assert.equal(stepRes.status, 200);

      const polled = await apiClient.getCustomerOrder(order.id, order.tracking_token);
      assert.equal(polled.order.status, nextStatus);
      assert.equal(mapOrderStatusToCustomerView(polled.order.status).activeStepIndex, expectedStep);
      assert.equal(isTerminalOrderStatus(polled.order.status), expectedTerminal);
    }
  });

  await t.test('8. Payment failure and hold expiry states map to terminal customer views', async () => {
    const qr = await apiClient.resolveQrToken('demo-table-12');

    // Failed payment flow
    const failOrder = await apiClient.submitPayFirstOrder(
      {
        tenant_id: qr.business.id,
        outlet_id: qr.outlet.id,
        context_id: qr.service_context.id,
        items: [{ item_id: 'item-masala-chai', quantity: 1 }],
      },
      'idemp-e2e-fail-01',
      qr.guest_session_token,
    );

    await fetch(`${baseUrl}/mock/orders/${failOrder.id}/simulate-payment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ outcome: 'failure' }),
    });

    const failHold = await apiClient.getHoldStatus(failOrder.id, {
      tenantId: qr.business.id,
      outletId: qr.outlet.id,
      trackingToken: failOrder.tracking_token,
    });
    assert.equal(failHold.status, 'Cancelled');
    assert.equal(isTerminalOrderStatus(failHold.status), true);
    assert.equal(mapOrderStatusToCustomerView(failHold.status).tone, 'danger');

    // Expired hold flow
    const expOrder = await apiClient.submitPayFirstOrder(
      {
        tenant_id: qr.business.id,
        outlet_id: qr.outlet.id,
        context_id: qr.service_context.id,
        items: [{ item_id: 'item-mango-lassi', quantity: 1 }],
      },
      'idemp-e2e-expire-01',
      qr.guest_session_token,
    );

    await fetch(`${baseUrl}/mock/orders/${expOrder.id}/simulate-payment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ outcome: 'expire' }),
    });

    const expHold = await apiClient.getHoldStatus(expOrder.id, {
      tenantId: qr.business.id,
      outletId: qr.outlet.id,
      trackingToken: expOrder.tracking_token,
    });
    assert.equal(expHold.status, 'Expired');
    assert.equal(expHold.is_expired, true);
    assert.equal(expHold.remaining_seconds, 0);
    assert.equal(isTerminalOrderStatus(expHold.status), true);
  });

  await t.test('9. Partial payment withdraws stale UPI QR, pauses countdown (DEC-063), handles page reloads without re-creating intents, and settles via dedicated DEMO manager resolution', async () => {
    // 9a. Pure checkout presentation & page-reload intent guards across all states
    const staleFullIntent = {
      amount_paise: 22000,
      amount_received_paise: 0,
      remaining_seconds: 177,
      qr_data: 'upi://pay?pa=demo@okhdfcbank&am=220.00&cu=INR&tr=PI-TEST&mode=DEMO',
    };

    const freshHold = {
      status: 'AwaitingPayment',
      total_paise: 22000,
      total_received_paise: 0,
      remaining_balance_paise: 22000,
      needs_manager_resolution: false,
      remaining_seconds: 177,
      is_hold_active: true,
      is_expired: false,
      hold_until: new Date(Date.now() + 177_000).toISOString(),
    };
    assert.equal(shouldInitiatePaymentIntent(freshHold), true);
    const freshView = deriveCheckoutPresentationState(freshHold, staleFullIntent);
    assert.equal(freshView.shouldShowUpiQr, true);
    assert.equal(freshView.isQrWithdrawn, false);
    assert.equal(freshView.timerMode, 'active');
    assert.equal(freshView.remainingSeconds, 177);
    assert.equal(freshView.totalPaise, 22000);
    assert.equal(freshView.receivedPaise, 0);
    assert.equal(freshView.remainingBalancePaise, 22000);

    // Partial payment + manager resolution (even if stale intent & non-zero remaining_seconds were present)
    const mgrHold = {
      ...freshHold,
      total_received_paise: 11000,
      remaining_balance_paise: 11000,
      needs_manager_resolution: true,
      remaining_seconds: 177, // even against unmodified production route
      is_hold_active: false,
      is_expired: false,
    };
    assert.equal(shouldInitiatePaymentIntent(mgrHold), false);
    const mgrView = deriveCheckoutPresentationState(mgrHold, staleFullIntent);
    assert.equal(mgrView.shouldShowUpiQr, false);
    assert.equal(mgrView.isQrWithdrawn, true);
    assert.equal(mgrView.timerMode, 'paused_manager_resolution');
    assert.equal(mgrView.remainingSeconds, 0);
    assert.equal(mgrView.totalPaise, 22000);
    assert.equal(mgrView.receivedPaise, 11000);
    assert.equal(mgrView.remainingBalancePaise, 11000);

    // Partial amount captured even before needs_manager_resolution flips must still withdraw stale QR
    const preFlagPartial = {
      ...freshHold,
      total_received_paise: 11000,
      remaining_balance_paise: 11000,
      needs_manager_resolution: false,
    };
    assert.equal(shouldInitiatePaymentIntent(preFlagPartial), false);
    const preFlagView = deriveCheckoutPresentationState(preFlagPartial, staleFullIntent);
    assert.equal(preFlagView.shouldShowUpiQr, false);
    assert.equal(preFlagView.isQrWithdrawn, true);

    // Page reload on Released, Cancelled, Expired must never attempt payment-intent creation or show QR
    for (const terminalStatus of ['Released', 'Cancelled', 'Expired']) {
      const terminalHold = {
        ...freshHold,
        status: terminalStatus,
        is_hold_active: false,
        remaining_seconds: 0,
        is_expired: terminalStatus === 'Expired',
      };
      assert.equal(shouldInitiatePaymentIntent(terminalHold), false);
      const terminalView = deriveCheckoutPresentationState(terminalHold, staleFullIntent);
      assert.equal(terminalView.shouldShowUpiQr, false);
      assert.equal(terminalView.timerMode, 'inactive');
    }

    // 9b. Component source-contract verification (hold-status-first bootstrap, separate amounts, gated DEMO control)
    const checkoutSrc = fs.readFileSync(
      path.resolve(monorepoRoot, 'apps/web/src/components/customer/PayFirstCheckoutView.tsx'),
      'utf8',
    );
    const holdCallIdx = checkoutSrc.indexOf('apiClient.getHoldStatus(');
    const intentCallIdx = checkoutSrc.indexOf('apiClient.getPaymentIntent(');
    assert.ok(holdCallIdx > 0 && intentCallIdx > holdCallIdx, 'Must fetch hold status before payment intent');
    const intentCallSlice = checkoutSrc.slice(intentCallIdx, intentCallIdx + 260);
    assert.match(intentCallSlice, /idempotencyKey,\s*trackingToken\s*,?/, 'Must pass trackingToken to getPaymentIntent for cookie-absent fallback');
    assert.ok(checkoutSrc.includes('data-testid="checkout-order-total"'));
    assert.ok(checkoutSrc.includes('data-testid="checkout-amount-received"'));
    assert.ok(checkoutSrc.includes('data-testid="checkout-timer-paused"'));
    assert.ok(checkoutSrc.includes('data-testid="checkout-qr-withdrawn-panel"'));
    assert.ok(checkoutSrc.includes('shouldShowUpiQr && intent?.qr_data'));
    assert.ok(checkoutSrc.includes('simulateMockManagerSettlement'));
    assert.ok(checkoutSrc.includes('mockMode && needsManagerResolution'));

    const mockCtrlSrc = fs.readFileSync(
      path.resolve(monorepoRoot, 'apps/web/src/lib/mock-dev-controls.ts'),
      'utf8',
    );
    assert.ok(mockCtrlSrc.includes('/simulate-manager-settlement'));

    // 9c. Live end-to-end partial payment -> page reload -> exact manager settlement against mock server
    const qr = await apiClient.resolveQrToken('demo-table-04');
    const order = await apiClient.submitPayFirstOrder(
      {
        tenant_id: qr.business.id,
        outlet_id: qr.outlet.id,
        context_id: qr.service_context.id,
        items: [{ item_id: 'item-dal-makhani', quantity: 1 }], // 26000 paise = ₹260.00
      },
      'idemp-web-partial-qa-01',
      qr.guest_session_token,
    );
    assert.equal(order.total_paise, 26000);

    // Initial page load: fetch hold status first -> eligible -> create payment intent
    const initHold = await apiClient.getHoldStatus(order.id, {
      tenantId: qr.business.id,
      outletId: qr.outlet.id,
      trackingToken: order.tracking_token,
    });
    assert.equal(shouldInitiatePaymentIntent(initHold), true);

    const intent = await apiClient.getPaymentIntent(
      order.id,
      {
        tenant_id: qr.business.id,
        outlet_id: qr.outlet.id,
        payment_method: 'UPI',
      },
      `intent-${order.id}`,
    );
    assert.ok(intent.qr_data.includes('am=260.00'));
    const auditedHoldUntil = intent.hold_until;

    // Trigger ₹130 partial payment
    const partialRes = await fetch(`${baseUrl}/mock/orders/${order.id}/simulate-payment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ outcome: 'partial', amount_paise: 13000 }),
    });
    assert.equal(partialRes.status, 200);

    // Simulated page reload: fetch hold status first -> must NOT call getPaymentIntent
    const reloadHold = await apiClient.getHoldStatus(order.id, {
      tenantId: qr.business.id,
      outletId: qr.outlet.id,
      trackingToken: order.tracking_token,
    });
    assert.equal(reloadHold.status, 'AwaitingPayment');
    assert.equal(reloadHold.needs_manager_resolution, true);
    assert.equal(reloadHold.total_paise, 26000);
    assert.equal(reloadHold.total_received_paise, 13000);
    assert.equal(reloadHold.remaining_balance_paise, 13000);
    assert.equal(reloadHold.is_hold_active, false);
    assert.equal(reloadHold.remaining_seconds, 0);
    assert.equal(reloadHold.is_expired, false);
    assert.equal(reloadHold.hold_until, auditedHoldUntil);
    assert.equal(shouldInitiatePaymentIntent(reloadHold), false);

    // Confirm UI state withdraws stale QR and pauses timer
    const reloadPresentation = deriveCheckoutPresentationState(reloadHold, null);
    assert.equal(reloadPresentation.shouldShowUpiQr, false);
    assert.equal(reloadPresentation.isQrWithdrawn, true);
    assert.equal(reloadPresentation.timerMode, 'paused_manager_resolution');

    // Direct replacement payment-intent attempt is strictly rejected with 409
    await assert.rejects(
      () =>
        apiClient.getPaymentIntent(
          order.id,
          { tenant_id: qr.business.id, outlet_id: qr.outlet.id, payment_method: 'UPI' },
          `intent-retry-${order.id}`,
        ),
      /manager resolution/i,
    );

    // Dedicated DEMO manager settlement: wrong balance rejected, exact balance releases order
    const badSettle = await fetch(`${baseUrl}/mock/orders/${order.id}/simulate-manager-settlement`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount_paise: 5000 }),
    });
    assert.equal(badSettle.status, 400);

    const okSettle = await fetch(`${baseUrl}/mock/orders/${order.id}/simulate-manager-settlement`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount_paise: 13000, settlement_method: 'DEMO_COUNTER' }),
    });
    assert.equal(okSettle.status, 200);

    // Simulated page reload after Released: hold status is Released, hold_until unchanged, no new intent needed
    const finalHold = await apiClient.getHoldStatus(order.id, {
      tenantId: qr.business.id,
      outletId: qr.outlet.id,
      trackingToken: order.tracking_token,
    });
    assert.equal(finalHold.status, 'Released');
    assert.equal(finalHold.needs_manager_resolution, false);
    assert.equal(finalHold.total_received_paise, 26000);
    assert.equal(finalHold.remaining_balance_paise, 0);
    assert.equal(finalHold.hold_until, auditedHoldUntil);
    assert.equal(shouldInitiatePaymentIntent(finalHold), false);
  });

  await t.test('10. Mock API Base URL resolution in mock vs production modes (customer & staff API clients)', () => {
    const origEnv = { ...process.env };
    try {
      // 10a. Explicit mock mode with port 4010
      process.env.NODE_ENV = 'development';
      process.env.NEXT_PUBLIC_MOCK_API = 'true';
      process.env.NEXT_PUBLIC_API_URL = 'http://127.0.0.1:4010';
      delete process.env.NEXT_PUBLIC_API_BASE_URL;
      assert.equal(getCustomerApiBaseUrl(), 'http://127.0.0.1:4010');
      assert.equal(getStaffApiBaseUrl(), 'http://127.0.0.1:4010');

      // 10b. Mock mode when stale .env.local has NEXT_PUBLIC_API_BASE_URL=http://localhost:3001
      process.env.NEXT_PUBLIC_API_BASE_URL = 'http://localhost:3001';
      delete process.env.NEXT_PUBLIC_API_URL;
      // Stale :3001 must be ignored in mock mode and default cleanly to 4010
      assert.equal(getCustomerApiBaseUrl(), 'http://127.0.0.1:4010');
      assert.equal(getStaffApiBaseUrl(), 'http://127.0.0.1:4010');

      // 10c. Mock mode with clean custom mock URL (e.g. custom host/port)
      process.env.NEXT_PUBLIC_API_URL = 'http://127.0.0.1:4050';
      delete process.env.NEXT_PUBLIC_API_BASE_URL;
      assert.equal(getCustomerApiBaseUrl(), 'http://127.0.0.1:4050');
      assert.equal(getStaffApiBaseUrl(), 'http://127.0.0.1:4050');

      // 10d. Non-mock / Production mode: NEXT_PUBLIC_MOCK_API is unset or false
      process.env.NEXT_PUBLIC_MOCK_API = 'false';
      process.env.NEXT_PUBLIC_API_BASE_URL = 'https://api.assofood.com';
      delete process.env.NEXT_PUBLIC_API_URL;
      assert.equal(getCustomerApiBaseUrl(), 'https://api.assofood.com');
      assert.equal(getStaffApiBaseUrl(), 'https://api.assofood.com');

      // 10e. Non-mock fallback to default port 3001
      delete process.env.NEXT_PUBLIC_API_BASE_URL;
      delete process.env.NEXT_PUBLIC_API_URL;
      assert.equal(getCustomerApiBaseUrl(), 'http://localhost:3001');
      assert.equal(getStaffApiBaseUrl(), 'http://localhost:3001');
    } finally {
      process.env = origEnv;
    }
  });

  await t.test('11. P0-02 HttpOnly guest session cookie integration across ApiClient and customer components', async () => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
    const apiClientSrc = fs.readFileSync(
      path.resolve(repoRoot, 'packages/api-client/src/index.ts'),
      'utf8',
    );

    // Every customer request must include credentials: 'include' for HttpOnly cookie transport
    for (const methodName of [
      'resolveQrToken',
      'getPublishedMenu',
      'submitCustomerOrder',
      'getCustomerOrder',
      'submitPayFirstOrder',
      'getPaymentIntent',
      'getHoldStatus',
    ]) {
      const start = apiClientSrc.indexOf(`async ${methodName}(`);
      assert.ok(start !== -1, `ApiClient.${methodName} must exist`);
      const nextMethod = apiClientSrc.indexOf('\n  async ', start + 1);
      const body = apiClientSrc.slice(start, nextMethod === -1 ? undefined : nextMethod);
      assert.ok(
        body.includes("credentials: 'include'"),
        `ApiClient.${methodName} must pass credentials: 'include'`,
      );
    }

    // Customer UI components must not read guest_session_token from JSON responses
    for (const rel of [
      'apps/web/src/components/customer/CartDrawer.tsx',
      'apps/web/src/components/customer/MenuCatalogView.tsx',
    ]) {
      const src = fs.readFileSync(path.resolve(repoRoot, rel), 'utf8');
      assert.equal(
        src.includes('guest_session_token'),
        false,
        `${rel} must not depend on guest_session_token in JSON responses`,
      );
    }

    // Mock server accepts HttpOnly cookie on /customer/v1/menu (matching Fastify Q-SP11A contract)
    const qrRes = await fetch(`${baseUrl}/customer/v1/qr/demo-table-04`);
    assert.equal(qrRes.status, 200);
    const setCookie = qrRes.headers.get('set-cookie') || '';
    assert.ok(setCookie.includes('asso_guest_session='), 'QR bootstrap must set asso_guest_session cookie');
    assert.ok(/HttpOnly/i.test(setCookie), 'Guest session cookie must be HttpOnly');
    const cookiePair = setCookie.split(';')[0];

    const menuRes = await fetch(`${baseUrl}/customer/v1/menu`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(menuRes.status, 200, 'GET /customer/v1/menu must authenticate via HttpOnly cookie');
  });
});
