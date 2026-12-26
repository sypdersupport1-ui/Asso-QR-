import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test, before, after } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ApiClient } from '../../../../packages/api-client/src/index.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const webDir = path.resolve(__dirname, '..');

let server;
let apiClient;
const OUTLET_ID = '11111111-1111-1111-1111-111111111111';
const BILL_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CONTEXT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const STAFF_ID = '11111111-0000-0000-0000-000000000001';

let lastRequest = null;

before(async () => {
  server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    const body = rawBody ? JSON.parse(rawBody) : null;
    lastRequest = {
      method: req.method,
      url: req.url,
      headers: req.headers,
      body,
    };

    res.setHeader('Content-Type', 'application/json');

    if (req.method === 'GET' && req.url?.startsWith(`/staff/v1/bills/${BILL_ID}/payments`)) {
      res.writeHead(200);
      res.end(
        JSON.stringify({
          bill_summary: {
            bill_id: BILL_ID,
            outlet_id: OUTLET_ID,
            status: 'Open',
            total_paise: 50000,
            total_valid_payments_paise: 20000,
            total_refunds_paise: 0,
            net_valid_payments_paise: 20000,
            remaining_balance_paise: 30000,
            payment_status: 'PartiallyPaid',
          },
          payments: [
            {
              id: 'pay-1',
              bill_id: BILL_ID,
              outlet_id: OUTLET_ID,
              payment_method: 'Cash',
              amount_paise: 20000,
              status: 'Valid',
              created_at: '2026-12-25T04:00:00Z',
            },
          ],
        }),
      );
      return;
    }

    if (req.method === 'POST' && req.url === `/staff/v1/bills/${BILL_ID}/payments`) {
      if (!req.headers['idempotency-key']) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: { code: 'missing_idempotency_key', message: 'Missing Idempotency-Key' } }));
        return;
      }
      res.writeHead(200);
      res.end(
        JSON.stringify({
          payment: {
            id: 'pay-2',
            bill_id: BILL_ID,
            outlet_id: OUTLET_ID,
            payment_method: body.payment_method,
            amount_paise: body.amount_paise,
            status: 'Valid',
            reference_id: body.reference_id ?? null,
            verified_by_staff_id: body.verified_by_staff_id ?? null,
            created_at: '2026-12-25T04:01:00Z',
          },
          bill_summary: {
            bill_id: BILL_ID,
            outlet_id: OUTLET_ID,
            status: 'Open',
            total_paise: 50000,
            total_valid_payments_paise: 50000,
            total_refunds_paise: 0,
            net_valid_payments_paise: 50000,
            remaining_balance_paise: 0,
            payment_status: 'Paid',
          },
        }),
      );
      return;
    }

    if (req.method === 'POST' && req.url === `/staff/v1/bills/${BILL_ID}/settle`) {
      if (body.outlet_id === 'fail-unpaid') {
        res.writeHead(409);
        res.end(JSON.stringify({ error: { code: 'insufficient_payment', message: 'Bill has unpaid balance' } }));
        return;
      }
      res.writeHead(200);
      res.end(
        JSON.stringify({
          bill_summary: {
            bill_id: BILL_ID,
            outlet_id: OUTLET_ID,
            status: 'Closed',
            closure_kind: 'Settled',
            total_paise: 50000,
            total_valid_payments_paise: 50000,
            total_refunds_paise: 0,
            net_valid_payments_paise: 50000,
            remaining_balance_paise: 0,
            payment_status: 'Paid',
          },
          settled_at: '2026-12-25T04:02:00Z',
        }),
      );
      return;
    }

    if (req.method === 'POST' && req.url === `/staff/v1/bills/${BILL_ID}/write-off`) {
      if (body.reason === 'DENY') {
        res.writeHead(403);
        res.end(JSON.stringify({ error: { code: 'permission_denied', message: 'Manager authority required' } }));
        return;
      }
      res.writeHead(200);
      res.end(
        JSON.stringify({
          bill_summary: {
            bill_id: BILL_ID,
            outlet_id: OUTLET_ID,
            status: 'Closed',
            closure_kind: 'WrittenOff',
            total_paise: 50000,
            total_valid_payments_paise: 20000,
            total_refunds_paise: 0,
            net_valid_payments_paise: 20000,
            remaining_balance_paise: 30000,
            payment_status: 'PartiallyPaid',
            written_off_amount_paise: 30000,
          },
          written_off_amount_paise: 30000,
          written_off_at: '2026-12-25T04:03:00Z',
          closure_reason: body.reason,
        }),
      );
      return;
    }

    if (req.method === 'POST' && req.url === `/staff/v1/service-contexts/${CONTEXT_ID}/turnover`) {
      if (body.outlet_id === 'open-bill') {
        res.writeHead(409);
        res.end(JSON.stringify({ error: { code: 'session_has_open_bills', message: 'Active bills remain open' } }));
        return;
      }
      res.writeHead(200);
      res.end(
        JSON.stringify({
          context_id: CONTEXT_ID,
          label: 'Table 4',
          closed_session_id: 'sess-1',
          new_context_generation: 2,
          turned_over_at: '2026-12-25T04:04:00Z',
        }),
      );
      return;
    }

    res.writeHead(404);
    res.end(JSON.stringify({ error: { code: 'not_found', message: 'Not found' } }));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  apiClient = new ApiClient(`http://127.0.0.1:${addr.port}`);
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

test('1. ApiClient.listBillPayments calls GET /staff/v1/bills/:id/payments and maps summary & payments', async () => {
  const res = await apiClient.listBillPayments(BILL_ID, OUTLET_ID, 'tok-123');
  assert.equal(lastRequest.method, 'GET');
  assert.equal(lastRequest.url, `/staff/v1/bills/${BILL_ID}/payments?outlet_id=${OUTLET_ID}`);
  assert.equal(lastRequest.headers.authorization, 'Bearer tok-123');
  assert.equal(res.bill_summary.remainingBalancePaise, 30000);
  assert.equal(res.payments.length, 1);
  assert.equal(res.payments[0].paymentMethod, 'Cash');
});

test('2. ApiClient.recordBillPayment sends Idempotency-Key and UPI verification attribution', async () => {
  const res = await apiClient.recordBillPayment(
    BILL_ID,
    {
      outlet_id: OUTLET_ID,
      payment_method: 'UPI',
      amount_paise: 30000,
      reference_id: 'UTR-998877',
      verified_by_staff_id: STAFF_ID,
    },
    'idem-pay-1',
    'tok-123',
  );
  assert.equal(lastRequest.method, 'POST');
  assert.equal(lastRequest.headers['idempotency-key'], 'idem-pay-1');
  assert.equal(lastRequest.body.payment_method, 'UPI');
  assert.equal(lastRequest.body.verified_by_staff_id, STAFF_ID);
  assert.equal(res.bill_summary.remainingBalancePaise, 0);
});

test('3. ApiClient.settleBill sends Idempotency-Key and propagates 409 insufficient_payment', async () => {
  const settled = await apiClient.settleBill(BILL_ID, { outlet_id: OUTLET_ID }, 'idem-settle-1', 'tok-123');
  assert.equal(lastRequest.headers['idempotency-key'], 'idem-settle-1');
  assert.equal(settled.bill_summary.status, 'Closed');
  assert.equal(settled.bill_summary.closureKind, 'Settled');

  await assert.rejects(
    async () => await apiClient.settleBill(BILL_ID, { outlet_id: 'fail-unpaid' }, 'idem-settle-2', 'tok-123'),
    (err) => err?.message?.includes('unpaid') || err?.statusCode === 409,
  );
});

test('4. ApiClient.writeOffBill sends reason and propagates 403 permission_denied', async () => {
  const res = await apiClient.writeOffBill(
    BILL_ID,
    { outlet_id: OUTLET_ID, reason: 'Guest walkout' },
    'idem-wo-1',
    'tok-123',
  );
  assert.equal(lastRequest.headers['idempotency-key'], 'idem-wo-1');
  assert.equal(res.written_off_amount_paise, 30000);
  assert.equal(res.bill_summary.closureKind, 'WrittenOff');

  await assert.rejects(
    async () =>
      await apiClient.writeOffBill(BILL_ID, { outlet_id: OUTLET_ID, reason: 'DENY' }, 'idem-wo-2', 'tok-123'),
    (err) => err?.statusCode === 403 || err?.message?.includes('Manager'),
  );
});

test('5. ApiClient.turnoverServiceContext sends Idempotency-Key and outlet_id and propagates 409', async () => {
  const res = await apiClient.turnoverServiceContext(CONTEXT_ID, { outlet_id: OUTLET_ID }, 'idem-turn-1', 'tok-123');
  assert.equal(lastRequest.method, 'POST');
  assert.equal(lastRequest.headers['idempotency-key'], 'idem-turn-1');
  assert.equal(lastRequest.body.outlet_id, OUTLET_ID);
  assert.equal(res.new_context_generation, 2);

  await assert.rejects(
    async () =>
      await apiClient.turnoverServiceContext(CONTEXT_ID, { outlet_id: 'open-bill' }, 'idem-turn-2', 'tok-123'),
    (err) => err?.statusCode === 409 || err?.message?.includes('open'),
  );
});

test('6. Frontend StaffBillSettlementModal & StaffOrderInboxView enforce validation, confirmations, idempotency, and RBAC visibility', () => {
  const modalSrc = fs.readFileSync(path.join(webDir, 'components/staff/StaffBillSettlementModal.tsx'), 'utf8');
  const inboxSrc = fs.readFileSync(path.join(webDir, 'components/staff/StaffOrderInboxView.tsx'), 'utf8');
  const pageSrc = fs.readFileSync(path.join(webDir, 'app/staff/orders/page.tsx'), 'utf8');

  // Payment validation & duplicate submission prevention
  assert.match(modalSrc, /Cash payments must not include an external reference ID/);
  assert.match(modalSrc, /Reference ID is required for/);
  assert.match(modalSrc, /Confirm UPI soundbox\/terminal verification/);
  assert.match(modalSrc, /paymentIdempotencyKey/);
  assert.match(modalSrc, /if \(submitting \|\| !billId\) return/);

  // Settlement, write-off permission gating, and table turnover precondition
  assert.match(modalSrc, /canSettle = Boolean\(isBillOpen && remainingPaise <= 0\)/);
  assert.match(modalSrc, /isBillOpen && canWriteOff/);
  assert.match(modalSrc, /Turnover unavailable while bill is Open/);
  assert.match(modalSrc, /confirm-turnover-btn/);

  // Inbox & page wiring
  assert.match(inboxSrc, /StaffBillSettlementModal/);
  assert.match(inboxSrc, /open-bill-settlement-/);
  assert.match(pageSrc, /staffUserId=\{currentUserId\}/);
  assert.match(pageSrc, /canWriteOff=\{canWriteOff\}/);
});
