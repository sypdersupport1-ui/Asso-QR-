import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test, before, after } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ApiClient } from '../../../../packages/api-client/src/index.ts';
import {
  formatPaiseINR,
  isTerminalOrderStatus,
  mapOrderStatusToCustomerView,
} from '../lib/customer-money.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const webDir = path.resolve(__dirname, '..');

let mockServer;
let mockPort;
let apiClient;

const sampleOrders = [
  {
    id: 'ord-std-unpaid-01',
    outletId: '22222222-2222-2222-2222-222222222221',
    status: 'AwaitingStaffAcceptance',
    dailyOrderNumber: null,
    orderType: 'StandardDineIn',
    paymentStatus: 'Pending Payment',
    totalReceivedPaise: 0,
    remainingBalancePaise: 28000,
    serviceContext: { id: 'ctx-table-04', label: 'Table 4', type: 'DineIn' },
    billId: null,
    sessionId: null,
    subtotalPaise: 28000,
    taxPaise: 0,
    totalPaise: 28000,
    currency: 'INR',
    items: [
      {
        itemId: 'item-paneer-tikka',
        itemName: 'Paneer Tikka',
        basePricePaise: 28000,
        quantity: 1,
        lineSubtotalPaise: 28000,
        taxPaise: 0,
        notes: null,
      },
    ],
    createdAt: new Date().toISOString(),
  },
  {
    id: 'ord-std-paid-02',
    outletId: '22222222-2222-2222-2222-222222222221',
    status: 'AwaitingStaffAcceptance',
    dailyOrderNumber: null,
    orderType: 'StandardDineIn',
    paymentStatus: 'Paid in Full',
    totalReceivedPaise: 4000,
    remainingBalancePaise: 0,
    serviceContext: { id: 'ctx-table-04', label: 'Table 4', type: 'DineIn' },
    billId: null,
    sessionId: null,
    subtotalPaise: 4000,
    taxPaise: 0,
    totalPaise: 4000,
    currency: 'INR',
    items: [
      {
        itemId: 'item-masala-chai',
        itemName: 'Masala Chai',
        basePricePaise: 4000,
        quantity: 1,
        lineSubtotalPaise: 4000,
        taxPaise: 0,
        notes: null,
      },
    ],
    createdAt: new Date().toISOString(),
  },
  {
    id: 'ord-std-released-03',
    outletId: '22222222-2222-2222-2222-222222222221',
    status: 'Released',
    dailyOrderNumber: '#003',
    orderType: 'StandardDineIn',
    paymentStatus: 'Paid in Full',
    totalReceivedPaise: 26000,
    remainingBalancePaise: 0,
    serviceContext: { id: 'ctx-table-04', label: 'Table 4', type: 'DineIn' },
    billId: 'bill-003',
    sessionId: 'sess-003',
    subtotalPaise: 26000,
    taxPaise: 0,
    totalPaise: 26000,
    currency: 'INR',
    items: [
      {
        itemId: 'item-hara-bhara',
        itemName: 'Hara Bhara Kebab',
        basePricePaise: 22000,
        quantity: 1,
        lineSubtotalPaise: 22000,
        taxPaise: 0,
        notes: null,
      },
      {
        itemId: 'item-masala-chai',
        itemName: 'Masala Chai',
        basePricePaise: 4000,
        quantity: 1,
        lineSubtotalPaise: 4000,
        taxPaise: 0,
        notes: null,
      },
    ],
    createdAt: new Date().toISOString(),
    releasedAt: new Date().toISOString(),
  },
];

before(async () => {
  mockServer = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');

    const auth = req.headers.authorization;
    if (!auth || !auth.startsWith('Bearer ') || auth.slice(7).trim() === 'invalid-token') {
      res.writeHead(401);
      res.end(JSON.stringify({ error: { code: 'unauthorized', message: 'Unauthorized staff session' } }));
      return;
    }

    if (req.url?.startsWith('/staff/v1/orders?') || req.url === '/staff/v1/orders') {
      const url = new URL(req.url, `http://${req.headers.host}`);
      const statusParam = url.searchParams.get('status');
      const filtered = statusParam
        ? sampleOrders.filter((o) => o.status === statusParam)
        : sampleOrders;
      res.writeHead(200);
      res.end(JSON.stringify({ orders: filtered, next_cursor: null }));
      return;
    }

    const acceptMatch = req.url?.match(/^\/staff\/v1\/orders\/([^/]+)\/accept$/);
    if (acceptMatch && req.method === 'POST') {
      const orderId = acceptMatch[1];
      const match = sampleOrders.find((o) => o.id === orderId);
      if (!match) {
        res.writeHead(404);
        res.end(JSON.stringify({ error: { code: 'order_not_found', message: 'Order not found' } }));
        return;
      }
      if (match.status !== 'AwaitingStaffAcceptance') {
        res.writeHead(409);
        res.end(JSON.stringify({ error: { code: 'order_not_in_acceptance_state', message: `Cannot accept in ${match.status}` } }));
        return;
      }
      const released = {
        ...match,
        status: 'Released',
        dailyOrderNumber: '#004',
        releasedAt: new Date().toISOString(),
      };
      res.writeHead(200);
      res.end(
        JSON.stringify({
          order: released,
          session: { id: 'sess-004', contextId: match.serviceContext.id, status: 'Open' },
          bill: { id: 'bill-004', subtotalPaise: match.subtotalPaise, taxPaise: 0, totalPaise: match.totalPaise, currency: 'INR' },
        }),
      );
      return;
    }

    res.writeHead(404);
    res.end(JSON.stringify({ error: { code: 'not_found' } }));
  });

  await new Promise((resolve) => {
    mockServer.listen(0, '127.0.0.1', () => {
      mockPort = mockServer.address().port;
      apiClient = new ApiClient(`http://127.0.0.1:${String(mockPort)}`);
      resolve();
    });
  });
});

after(async () => {
  if (mockServer) {
    await new Promise((resolve) => { mockServer.close(resolve); });
  }
});

test('1. StaffOrderInboxView source component contracts enforce acceptance and payment status separation', () => {
  const inboxSrc = fs.readFileSync(path.join(webDir, 'components/staff/StaffOrderInboxView.tsx'), 'utf8');

  // Must have separate testids for acceptance status and payment status (Section 4)
  assert.ok(inboxSrc.includes('data-testid={`order-payment-status-${order.id}`}'), 'Must contain order-payment-status testid');
  assert.ok(inboxSrc.includes('data-testid={`order-status-${order.id}`}'), 'Must contain order-status testid');
  assert.ok(inboxSrc.includes('Paid in Full'), 'Must display Paid in Full for paid orders');
  assert.ok(inboxSrc.includes('Pending Payment'), 'Must display Pending Payment for unpaid orders');
  assert.ok(inboxSrc.includes('AwaitingStaffAcceptance'), 'Must support AwaitingStaffAcceptance filtering');

  // Accept and Reject controls only for AwaitingStaffAcceptance
  assert.ok(inboxSrc.includes('accept-order-'), 'Must contain accept-order button testid');
  assert.ok(inboxSrc.includes('reject-order-'), 'Must contain reject-order button testid');
  assert.ok(inboxSrc.includes('isPending'), 'Must gate controls via isPending');
});

test('2. Staff inbox returns both paid and unpaid standard orders under Pending Acceptance', async () => {
  const res = await apiClient.listStaffOrders(
    '22222222-2222-2222-2222-222222222221',
    { status: 'AwaitingStaffAcceptance' },
    'valid-staff-token',
  );

  assert.equal(res.orders.length, 2, 'Pending Acceptance must contain both unpaid and paid standard orders');
  const unpaid = res.orders.find((o) => o.id === 'ord-std-unpaid-01');
  const paid = res.orders.find((o) => o.id === 'ord-std-paid-02');

  assert.ok(unpaid);
  assert.equal(unpaid.paymentStatus, 'Pending Payment');
  assert.equal(unpaid.status, 'AwaitingStaffAcceptance');

  assert.ok(paid);
  assert.equal(paid.paymentStatus, 'Paid in Full');
  assert.equal(paid.status, 'AwaitingStaffAcceptance');
  assert.equal(paid.dailyOrderNumber, null, 'Daily order number must remain null before acceptance');
});

test('3. Staff acceptance releases standard order and transitions state', async () => {
  const acceptRes = await apiClient.acceptStaffOrder(
    'ord-std-paid-02',
    { estimated_prep_minutes: 20 },
    undefined,
    'valid-staff-token',
  );

  assert.equal(acceptRes.order.id, 'ord-std-paid-02');
  assert.equal(acceptRes.order.status, 'Released');
  assert.equal(acceptRes.order.dailyOrderNumber, '#004');
  assert.equal(acceptRes.session.status, 'Open');
  assert.equal(acceptRes.bill.totalPaise, 4000);
});

test('4. Unauthorized staff acceptance fails closed with 401', async () => {
  await assert.rejects(
    async () => {
      await apiClient.acceptStaffOrder(
        'ord-std-unpaid-01',
        { estimated_prep_minutes: 15 },
        undefined,
        'invalid-token',
      );
    },
    /unauthorized/i,
  );
});

test('5. Customer tracking pre-acceptance and post-acceptance status mapping contracts', () => {
  // Pre-acceptance: AwaitingStaffAcceptance
  const preAcceptance = mapOrderStatusToCustomerView('AwaitingStaffAcceptance');
  assert.equal(preAcceptance.label, 'Order Placed');
  assert.equal(preAcceptance.activeStepIndex, 0);
  assert.equal(preAcceptance.isTerminal, false);
  assert.equal(preAcceptance.tone, 'info');

  // Post-acceptance: Released
  const postAcceptance = mapOrderStatusToCustomerView('Released');
  assert.equal(postAcceptance.label, 'Order Accepted');
  assert.equal(postAcceptance.activeStepIndex, 1);
  assert.equal(postAcceptance.isTerminal, false);
  assert.equal(postAcceptance.tone, 'info');

  // Terminal states
  assert.equal(isTerminalOrderStatus('AwaitingStaffAcceptance'), false);
  assert.equal(isTerminalOrderStatus('Released'), false);
  assert.equal(isTerminalOrderStatus('Cancelled'), true);
  assert.equal(isTerminalOrderStatus('Rejected'), true);
  assert.equal(isTerminalOrderStatus('Completed'), true);
});

test('6. Monetary values strictly conform to integer paise and format without floating-point error', () => {
  assert.equal(formatPaiseINR(28000), '₹280.00');
  assert.equal(formatPaiseINR(4000), '₹40.00');
  assert.equal(formatPaiseINR(26000), '₹260.00');
  assert.equal(formatPaiseINR(0), '₹0.00');
  assert.throws(() => formatPaiseINR(280.5), /Monetary amount must be integer paise/);
});
