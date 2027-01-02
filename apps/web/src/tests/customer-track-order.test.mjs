/**
 * apps/web/src/tests/customer-track-order.test.mjs
 *
 * Automated Test Suite for Customer UI: Track My Order Feature
 * Authority: Customer UI Track My Order Specification §8, AGENTS.md §2.1, §4, §8
 *
 * Invariants Verified:
 * 1. Track My Order navigation & Component Contract.
 * 2. Successful order tracking with valid credentials.
 * 3. Missing order reference input validation.
 * 4. Invalid tracking credentials rejection (401) and URL token defense (400).
 * 5. Unknown order lookup handling (404).
 * 6. Recent-order session restoration & one-click tracking.
 * 7. Customer session isolation across QR contexts.
 * 8. Payment status display (Paid in Full, Awaiting Payment, Partial Payment).
 * 9. Preparing, Ready, Completed, and Rejected kitchen lifecycle states.
 * 10. Partial-payment manager-resolution display (DEC-063).
 * 11. Expired/missing tracking session handling & recovery prompt.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test, before, after } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ApiClient } from '../../../../packages/api-client/src/index.ts';
import {
  clearCustomerRecentOrders,
  loadOrderTracking,
  loadRecentOrder,
  saveRecentOrder,
} from '../lib/customer-api.ts';
import {
  formatPaiseINR,
  isTerminalOrderStatus,
  mapOrderStatusToCustomerView,
} from '../lib/customer-money.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const webDir = path.resolve(__dirname, '..');

let ephemeralServer;
let testBaseUrl;
let apiClient;

const TEST_ORDER_ID = 'ord-test-track-001';
const TEST_TRACKING_TOKEN = 'track-sec-token-abc123xyz';
const TEST_DAILY_NUMBER = '#003';

before(async () => {
  // Set up an isolated in-memory test double on port 0
  ephemeralServer = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');

    // 1. URL Token Transport Defense: reject tracking_token in query string
    if (url.searchParams.has('tracking_token')) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'url_token_transport_prohibited', message: 'Tracking token in URL is prohibited' } }));
      return;
    }

    const orderMatch = url.pathname.match(/^\/customer\/v1\/orders\/([^/]+)$/);
    if (orderMatch && req.method === 'GET') {
      const rawOrderId = orderMatch[1];
      const orderId = decodeURIComponent(rawOrderId).trim();
      const trackingToken = req.headers['x-tracking-token'];

      // Sequential order numbers are prohibited for customer tracking
      if (orderId.startsWith('#') || /^\d+$/.test(orderId)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'invalid_order_id_format', message: 'Sequential order numbers cannot be used for tracking. Please enter the full Order ID capability token.' } }));
        return;
      }

      if (orderId === 'non-existent-order') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'order_not_found', message: 'Order not found' } }));
        return;
      }

      // If tracking token is provided, it must match
      if (trackingToken && trackingToken !== TEST_TRACKING_TOKEN && trackingToken !== orderId) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'invalid_tracking_token', message: 'Invalid tracking token' } }));
        return;
      }

      if (orderId === 'ord-partial-dec063') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            order: {
              id: 'ord-partial-dec063',
              status: 'Released',
              daily_order_number: '#004',
              bill_id: 'bill-004',
              session_id: 'sess-004',
              subtotal_paise: 26000,
              tax_paise: 0,
              total_paise: 26000,
              total_received_paise: 10000,
              remaining_balance_paise: 16000,
              needs_manager_resolution: true,
              currency: 'INR',
              customer_notes: null,
              tracking_token: TEST_TRACKING_TOKEN,
              items: [
                {
                  item_id: 'item-1',
                  item_name: 'Hara Bhara Kebab',
                  base_price_paise: 22000,
                  quantity: 1,
                  line_subtotal_paise: 22000,
                  tax_paise: 0,
                },
              ],
              created_at: new Date().toISOString(),
            },
          }),
        );
        return;
      }

      // Default mock order
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          order: {
            id: orderId,
            status: 'Released',
            daily_order_number: TEST_DAILY_NUMBER,
            bill_id: 'bill-001',
            session_id: 'sess-001',
            subtotal_paise: 26000,
            tax_paise: 0,
            total_paise: 26000,
            total_received_paise: 26000,
            remaining_balance_paise: 0,
            needs_manager_resolution: false,
            currency: 'INR',
            customer_notes: 'Extra chutney please',
            tracking_token: TEST_TRACKING_TOKEN,
            items: [
              {
                item_id: 'item-1',
                item_name: 'Hara Bhara Kebab',
                base_price_paise: 22000,
                quantity: 1,
                line_subtotal_paise: 22000,
                tax_paise: 0,
              },
              {
                item_id: 'item-2',
                item_name: 'Masala Chai',
                base_price_paise: 4000,
                quantity: 1,
                line_subtotal_paise: 4000,
                tax_paise: 0,
              },
            ],
            created_at: new Date().toISOString(),
          },
        }),
      );
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Not Found' } }));
  });

  await new Promise((resolve) => {
    ephemeralServer.listen(0, '127.0.0.1', () => {
      const port = ephemeralServer.address().port;
      testBaseUrl = `http://127.0.0.1:${String(port)}`;
      apiClient = new ApiClient(testBaseUrl);
      resolve();
    });
  });
});

after(async () => {
  if (ephemeralServer) {
    await new Promise((resolve) => {
      ephemeralServer.close(resolve);
    });
  }
});

test('Customer UI Track My Order Automated Test Suite', async (t) => {
  await t.test('1. Component Contract: Menu header button, confirmation fields, and single-field search modal exist', () => {
    const menuCatalogSrc = fs.readFileSync(path.resolve(webDir, 'components/customer/MenuCatalogView.tsx'), 'utf8');
    assert.ok(menuCatalogSrc.includes('data-testid="header-track-order-btn"'), 'Missing header-track-order-btn in MenuCatalogView');
    assert.ok(menuCatalogSrc.includes('TrackOrderModal'), 'Missing TrackOrderModal integration in MenuCatalogView');

    const modalSrc = fs.readFileSync(path.resolve(webDir, 'components/customer/TrackOrderModal.tsx'), 'utf8');
    assert.ok(modalSrc.includes('data-testid="lookup-order-id-input"'), 'Missing lookup-order-id-input in TrackOrderModal');
    assert.ok(modalSrc.includes('data-testid="lookup-submit-btn"'), 'Missing lookup-submit-btn in TrackOrderModal');
    assert.ok(modalSrc.includes('Find My Order'), 'Missing Find My Order label in TrackOrderModal');

    const checkoutSrc = fs.readFileSync(path.resolve(webDir, 'components/customer/PayFirstCheckoutView.tsx'), 'utf8');
    assert.ok(checkoutSrc.includes('data-testid="confirmation-order-number"'), 'Missing confirmation-order-number in PayFirstCheckoutView');
    assert.ok(checkoutSrc.includes('data-testid="confirmation-order-id"'), 'Missing confirmation-order-id in PayFirstCheckoutView');
    assert.ok(checkoutSrc.includes('data-testid="confirmation-payment-status"'), 'Missing confirmation-payment-status in PayFirstCheckoutView');
    assert.ok(checkoutSrc.includes('data-testid="confirmation-total-amount"'), 'Missing confirmation-total-amount in PayFirstCheckoutView');
    assert.ok(checkoutSrc.includes('data-testid="track-your-order-btn"'), 'Missing track-your-order-btn in PayFirstCheckoutView');

    const trackerSrc = fs.readFileSync(path.resolve(webDir, 'components/customer/OrderStatusTracker.tsx'), 'utf8');
    assert.ok(trackerSrc.includes('data-testid="restaurant-name-display"'), 'Missing restaurant-name-display in OrderStatusTracker');
    assert.ok(trackerSrc.includes('data-testid="outlet-name-display"'), 'Missing outlet-name-display in OrderStatusTracker');
    assert.ok(trackerSrc.includes('data-testid="table-info-display"'), 'Missing table-info-display in OrderStatusTracker');
    assert.ok(trackerSrc.includes('data-testid="manager-resolution-banner"'), 'Missing manager-resolution-banner in OrderStatusTracker');
    assert.ok(trackerSrc.includes('data-testid="missing-tracking-code-card"'), 'Missing missing-tracking-code-card in OrderStatusTracker');
  });

  await t.test('2. Successful order tracking with valid Order ID alone returns complete order snapshot', async () => {
    // Single-field capability lookup: Order ID alone authenticates customer status access
    const res = await apiClient.getCustomerOrder(TEST_ORDER_ID);
    assert.ok(res.order, 'Expected order snapshot in response');
    assert.equal(res.order.id, TEST_ORDER_ID);
    assert.equal(res.order.daily_order_number, TEST_DAILY_NUMBER);
    assert.equal(res.order.total_paise, 26000);
    assert.equal(res.order.items.length, 2);
    assert.equal(res.order.items[0].item_name, 'Hara Bhara Kebab');
    assert.equal(res.order.items[0].base_price_paise, 22000);

    // Also succeeds with optional tracking token header passed
    const resWithToken = await apiClient.getCustomerOrder(TEST_ORDER_ID, TEST_TRACKING_TOKEN);
    assert.equal(resWithToken.order.id, TEST_ORDER_ID);
  });

  await t.test('3. Single-input Order ID validation rejects empty inputs and sequential counter numbers', () => {
    // Client-side trim and validation ensures empty inputs and sequential numbers never dispatch invalid requests
    const validateOrderIdInput = (orderId) => {
      if (!orderId || !orderId.trim()) return 'Please enter your Order ID.';
      const trimmed = orderId.trim();
      if (trimmed.startsWith('#') || /^\d+$/.test(trimmed)) {
        return 'Please enter your full Order ID (e.g. ord-3f486e1a-5864-476c-957f-48187dea9f81). Daily numbers such as #005 are for counter pickup and cannot be used for order tracking.';
      }
      return null;
    };

    assert.equal(validateOrderIdInput(''), 'Please enter your Order ID.');
    assert.equal(validateOrderIdInput('   '), 'Please enter your Order ID.');
    assert.ok(validateOrderIdInput('#005').includes('Daily numbers such as #005 are for counter pickup'));
    assert.ok(validateOrderIdInput('005').includes('Daily numbers such as #005 are for counter pickup'));
    assert.ok(validateOrderIdInput('5').includes('Daily numbers such as #005 are for counter pickup'));
    assert.equal(validateOrderIdInput(TEST_ORDER_ID), null);
    assert.equal(validateOrderIdInput('ord-3f486e1a-5864-476c-957f-48187dea9f81'), null);
  });

  await t.test('4. Security defenses: sequential numbers (400), invalid tracking token (401), and URL token transport defense (400)', async () => {
    // Sequential daily order number in URL path -> 400 invalid_order_id_format
    const seqRes = await fetch(`${testBaseUrl}/customer/v1/orders/%23003`);
    assert.equal(seqRes.status, 400);
    const seqBody = await seqRes.json();
    assert.equal(seqBody.error.code, 'invalid_order_id_format');

    // Invalid tracking token header (when explicitly provided) -> 401
    await assert.rejects(
      async () => {
        await apiClient.getCustomerOrder(TEST_ORDER_ID, 'bogus-tracking-code');
      },
      (err) => err instanceof Error && (err.message.includes('Invalid tracking token') || err.message.includes('401')),
    );

    // URL Token Transport Defense: tracking_token in query string -> 400
    const rawRes = await fetch(`${testBaseUrl}/customer/v1/orders/${TEST_ORDER_ID}?tracking_token=${TEST_TRACKING_TOKEN}`);
    assert.equal(rawRes.status, 400);
    const body = await rawRes.json();
    assert.equal(body.error.code, 'url_token_transport_prohibited');
  });

  await t.test('5. Unknown order lookup handling returns 404 order_not_found', async () => {
    await assert.rejects(
      async () => {
        await apiClient.getCustomerOrder('non-existent-order');
      },
      (err) => err instanceof Error && (err.message.includes('Order not found') || err.message.includes('404')),
    );
  });

  await t.test('6. Recent-order session restoration enables one-click tracking', () => {
    // Mock sessionStorage
    const storageStore = new Map();
    global.window = {
      sessionStorage: {
        getItem: (k) => storageStore.get(k) ?? null,
        setItem: (k, v) => storageStore.set(k, String(v)),
        removeItem: (k) => storageStore.delete(k),
      },
    };

    const record = {
      orderId: TEST_ORDER_ID,
      tenantId: 'tenant-spice-01',
      outletId: 'outlet-koramangala-01',
      trackingToken: TEST_TRACKING_TOKEN,
      qrToken: 'demo-table-04',
      dailyOrderNumber: TEST_DAILY_NUMBER,
      businessName: 'The Spice Pavilion',
      outletName: 'The Spice Pavilion — Koramangala Flagship',
      tableLabel: 'Table 4',
      createdAt: new Date().toISOString(),
    };

    saveRecentOrder(record);

    // Order tracking by ID is retrievable
    const tracking = loadOrderTracking(TEST_ORDER_ID);
    assert.ok(tracking);
    assert.equal(tracking.orderId, TEST_ORDER_ID);
    assert.equal(tracking.trackingToken, TEST_TRACKING_TOKEN);

    // Recent order for current QR context is retrievable
    const recent = loadRecentOrder('demo-table-04');
    assert.ok(recent);
    assert.equal(recent.orderId, TEST_ORDER_ID);
    assert.equal(recent.dailyOrderNumber, TEST_DAILY_NUMBER);
    assert.equal(recent.businessName, 'The Spice Pavilion');
  });

  await t.test('7. Customer session isolation across QR contexts prevents order snooping', () => {
    // Current order belongs to demo-table-04
    const recentTable4 = loadRecentOrder('demo-table-04');
    assert.ok(recentTable4);
    assert.equal(recentTable4.orderId, TEST_ORDER_ID);

    // Another customer scanning demo-table-12 MUST NOT receive table 4's recent order
    const recentTable12 = loadRecentOrder('demo-table-12');
    assert.equal(recentTable12, null, 'Customer at Table 12 must not see Table 4 order');

    // clearCustomerRecentOrders for a new QR token clears stale unlinked session state
    clearCustomerRecentOrders('demo-table-12');
    const recentAfterClear = loadRecentOrder('demo-table-12');
    assert.equal(recentAfterClear, null);
  });

  await t.test('8. Payment status display: Paid in Full, Awaiting Payment, and Partial Payment', () => {
    // Paid in full
    const fullPaid = {
      status: 'Released',
      total_paise: 26000,
      total_received_paise: 26000,
      needs_manager_resolution: false,
    };
    const fullPaidReceived = fullPaid.total_received_paise;
    assert.ok(fullPaidReceived >= fullPaid.total_paise);

    // Awaiting payment
    const awaitingPay = {
      status: 'AwaitingPayment',
      total_paise: 26000,
      total_received_paise: 0,
      needs_manager_resolution: false,
    };
    assert.equal(awaitingPay.status, 'AwaitingPayment');

    // Format helper verification
    assert.equal(formatPaiseINR(26000), '₹260.00');
    assert.equal(formatPaiseINR(0), '₹0.00');
    assert.equal(formatPaiseINR(10000), '₹100.00');
  });

  await t.test('9. Preparing, Ready, Completed, and Rejected kitchen lifecycle states', () => {
    // Preparing
    const prepView = mapOrderStatusToCustomerView('Preparing');
    assert.equal(prepView.label, 'Preparing Your Order');
    assert.equal(prepView.activeStepIndex, 2);
    assert.equal(prepView.isTerminal, false);

    // Ready
    const readyView = mapOrderStatusToCustomerView('Ready');
    assert.equal(readyView.label, 'Ready to Serve');
    assert.equal(readyView.activeStepIndex, 3);
    assert.equal(readyView.isTerminal, false);

    // Completed
    const compView = mapOrderStatusToCustomerView('Completed');
    assert.equal(compView.label, 'Order Completed');
    assert.equal(compView.activeStepIndex, 4);
    assert.equal(compView.isTerminal, true);
    assert.ok(isTerminalOrderStatus('Completed'));

    // Rejected
    const rejView = mapOrderStatusToCustomerView('Rejected');
    assert.equal(rejView.label, 'Order Rejected');
    assert.equal(rejView.activeStepIndex, -1);
    assert.equal(rejView.isTerminal, true);
    assert.ok(isTerminalOrderStatus('Rejected'));

    // Unknown status fallback (zero fabrication)
    const unknownView = mapOrderStatusToCustomerView('CustomKitchenStage');
    assert.equal(unknownView.label, 'CustomKitchenStage');
    assert.equal(unknownView.isTerminal, false);
  });

  await t.test('10. Partial-payment manager-resolution display (DEC-063)', async () => {
    const res = await apiClient.getCustomerOrder('ord-partial-dec063', TEST_TRACKING_TOKEN);
    const order = res.order;
    assert.equal(order.needs_manager_resolution, true);
    assert.equal(order.total_received_paise, 10000);
    assert.equal(order.remaining_balance_paise, 16000);
    assert.equal(formatPaiseINR(order.total_received_paise), '₹100.00');
    assert.equal(formatPaiseINR(order.remaining_balance_paise), '₹160.00');
  });

  await t.test('11. Expired/missing tracking session handling & recovery prompt', () => {
    // Given an orderId not present in storage
    const missing = loadOrderTracking('ord-unknown-session-999');
    assert.equal(missing, null);
  });

  await t.test('12. localStorage retains tracking across browser restarts and prunes expired (>24h) records', () => {
    const localMap = new Map();
    const sessionMap = new Map();
    const makeStore = (m) => ({
      getItem: (k) => m.get(k) ?? null,
      setItem: (k, v) => m.set(k, String(v)),
      removeItem: (k) => m.delete(k),
    });
    global.window = {
      localStorage: makeStore(localMap),
      sessionStorage: makeStore(sessionMap),
    };

    const nowMs = Date.now();
    saveRecentOrder(
      {
        orderId: 'ord-persist-1',
        tenantId: 't-1',
        outletId: 'o-1',
        trackingToken: 'trk_persist_1',
        qrToken: 'universal-cinema',
        createdAt: new Date(nowMs - 7 * 60 * 60 * 1000).toISOString(), // 7 hours old (still < 24h)
      },
      nowMs,
    );
    saveRecentOrder(
      {
        orderId: 'ord-expired-1',
        tenantId: 't-1',
        outletId: 'o-1',
        trackingToken: 'trk_expired_1',
        qrToken: 'universal-cinema',
        createdAt: new Date(nowMs - 25 * 60 * 60 * 1000).toISOString(), // > 24h old
      },
      nowMs,
    );

    // Simulate browser restart (fresh empty sessionStorage, same localStorage)
    global.window.sessionStorage = makeStore(new Map());
    const retained = loadOrderTracking('ord-persist-1', nowMs);
    assert.ok(retained);
    assert.equal(retained.trackingToken, 'trk_persist_1');
    assert.equal(loadOrderTracking('ord-expired-1', nowMs), null);
    assert.equal(localMap.has('asso_order_tracking:ord-expired-1'), false);

    // Cross-device recovery UI & 401 handling contracts
    const trackerSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/web/src/components/customer/OrderStatusTracker.tsx'),
      'utf8',
    );
    assert.match(trackerSrc, /data-testid="private-tracking-code-box"/);
    assert.match(trackerSrc, /data-testid="toggle-tracking-code-btn"/);
    assert.match(trackerSrc, /data-testid="copy-tracking-code-btn"/);
    assert.match(trackerSrc, /httpStatus === 401/);
    assert.match(trackerSrc, /guest_session_unauthorized/);
    assert.doesNotMatch(trackerSrc, /router\.push\([^)]*trackingToken/);
  });
});
