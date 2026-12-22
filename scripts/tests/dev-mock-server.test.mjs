/**
 * scripts/tests/dev-mock-server.test.mjs
 *
 * ASSO QR ORDER — Local Development Mock API & Canonical Customer Contract Test Suite
 * Authority: Task 1.2 Phase 2, Phase 2A & Phase 2B, AGENTS.md §2.1, §4, §5
 *
 * Verifies:
 * - QR bootstrap, invalid/revoked tokens
 * - Guest-session Bearer authentication (missing, malformed, invalid, valid) on /menu & /orders
 * - Flat snake_case PayFirstOrderResponse & strict request field names (context_id, items[].item_id)
 * - Payment-intent required fields, UPI & Card validation, idempotency & 409 conflict, flat PaymentIntentResponse
 * - Hold status canonical parity (db_now, is_hold_active, is_expired, integer paise, DEC-063 expiry suspension)
 * - Processing heartbeat HMAC-SHA256 verification (403 missing, 401 forged, 200 valid HMAC single-extension)
 * - Payment simulation consistency, natural hold deadline expiry & double-payment prevention
 * - Pre-handler CORS enforcement (403 for unapproved origins; protects /mock/* mutations)
 * - Integer paise arithmetic integrity (zero floating-point currency calculations)
 * - Production startup rejection & ASSO_MOCK_MODE enforcement
 * - Real ApiClient integration against the mock server (zero wrapper mismatches, no sendProcessingHeartbeat)
 * - OpenAPI customer-v1.yaml schema completeness & path prefix consistency
 * - Zero Supabase / database driver dependency invariant
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {
  createMockRequestHandler,
  validateEnvironment,
  computeMockWebhookSignature,
  formatPaiseToRupeesString,
  FIXTURE_BUSINESS,
  FIXTURE_OUTLETS,
  FIXTURE_SERVICE_CONTEXTS,
  mockStore,
  MockDataStore,
  seedLiveDemoOrders,
  generateMockKitchenTicketsForOrder,
  deriveOrderCompletionAtomic,
} from '../dev-mock-server.mjs';

const TEST_PORT = 4022;
let serverInstance;
let baseUrl;
let validGuestToken;

before(async () => {
  process.env.ASSO_MOCK_MODE = 'true';
  process.env.NODE_ENV = 'development';

  mockStore.reset();
  const handler = createMockRequestHandler(mockStore);
  serverInstance = http.createServer(handler);

  await new Promise((resolve) => {
    serverInstance.listen(TEST_PORT, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${TEST_PORT}`;
      resolve();
    });
  });

  const qrRes = await fetch(`${baseUrl}/customer/v1/qr/demo-table-04`);
  const qrData = await qrRes.json();
  validGuestToken = qrData.guest_session_token;
});

after(async () => {
  if (serverInstance) {
    await new Promise((resolve) => serverInstance.close(resolve));
  }
});

async function mockFetch(path, options = {}) {
  const url = `${baseUrl}${path}`;
  const res = await fetch(url, options);
  const data = await res.json().catch(() => null);
  return { status: res.status, headers: res.headers, data };
}

// ── 1–3. QR Token Bootstrap ─────────────────────────────────────────────────
test('1. Valid QR token resolves demonstration context and issues guest session', async () => {
  const { status, data } = await mockFetch('/customer/v1/qr/demo-table-04');
  assert.equal(status, 200);
  assert.ok(data.guest_session_token.startsWith('mock-gst-'));
  assert.equal(data.business.id, FIXTURE_BUSINESS.id);
  assert.equal(data.business.name, FIXTURE_BUSINESS.name);
  assert.equal(data.outlet.id, FIXTURE_OUTLETS[0].id);
  assert.equal(data.service_context.label, 'Table 4');
  assert.equal(data.service_context.type, 'DineIn');
  assert.equal(data.active_session, null);
});

test('2. Invalid QR token rejects with 404 and RFC 7807 error format', async () => {
  const { status, data } = await mockFetch('/customer/v1/qr/unknown-nonexistent-token');
  assert.equal(status, 404);
  assert.equal(data.error.code, 'qr_token_not_found');
  assert.ok(data.trace_id.startsWith('mock-'));
});

test('3. Revoked QR token rejects with 404 qr_token_not_found', async () => {
  const { status, data } = await mockFetch('/customer/v1/qr/revoked-table-09');
  assert.equal(status, 404);
  assert.equal(data.error.code, 'qr_token_not_found');
  assert.ok(data.error.message.includes('revoked'));
});

// ── 4–5. Menu & Guest-Session Authentication ────────────────────────────────
test('4. Menu retrieval returns published categories, items, and integer paise prices with valid guest session', async () => {
  const { status, data } = await mockFetch('/customer/v1/menu', {
    headers: { Authorization: `Bearer ${validGuestToken}` },
  });
  assert.equal(status, 200);
  assert.equal(data.outlet_id, FIXTURE_OUTLETS[0].id);
  assert.equal(data.currency, 'INR');
  assert.equal(data.tax_enabled, false);
  assert.ok(Array.isArray(data.categories));
  assert.ok(data.categories.length >= 5);
});

test('5. Guest-session authentication strictly rejects missing, malformed, and invalid tokens on /menu and /orders', async () => {
  const m1 = await mockFetch('/customer/v1/menu');
  assert.equal(m1.status, 401);
  assert.equal(m1.data.error.code, 'guest_session_unauthorized');

  const m2 = await mockFetch('/customer/v1/menu', {
    headers: { Authorization: 'Basic invalid-credentials' },
  });
  assert.equal(m2.status, 401);
  assert.equal(m2.data.error.code, 'guest_session_unauthorized');

  const m3 = await mockFetch('/customer/v1/menu', {
    headers: { Authorization: 'Bearer non-existent-guest-token' },
  });
  assert.equal(m3.status, 401);
  assert.equal(m3.data.error.code, 'guest_session_unauthorized');

  const o1 = await mockFetch('/customer/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-auth-missing-01',
    },
    body: JSON.stringify({ items: [{ item_id: 'item-paneer-tikka', quantity: 1 }] }),
  });
  assert.equal(o1.status, 401);
  assert.equal(o1.data.error.code, 'guest_session_unauthorized');

  const o2 = await mockFetch('/customer/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-auth-malformed-01',
      Authorization: 'Bearer   ',
    },
    body: JSON.stringify({ items: [{ item_id: 'item-paneer-tikka', quantity: 1 }] }),
  });
  assert.equal(o2.status, 401);
  assert.equal(o2.data.error.code, 'guest_session_unauthorized');

  const o3 = await mockFetch('/customer/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-auth-invalid-01',
      Authorization: 'Bearer forged-guest-session-token',
    },
    body: JSON.stringify({ items: [{ item_id: 'item-paneer-tikka', quantity: 1 }] }),
  });
  assert.equal(o3.status, 401);
  assert.equal(o3.data.error.code, 'guest_session_unauthorized');
});

// ── 6–11. Standard Customer Orders & Idempotency ────────────────────────────
test('6. Ordering an unavailable menu item is rejected with 422 item_unavailable', async () => {
  const { status, data } = await mockFetch('/customer/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-unavailable-test-01',
      Authorization: `Bearer ${validGuestToken}`,
    },
    body: JSON.stringify({
      items: [{ item_id: 'item-tandoori-pomfret', quantity: 1 }],
    }),
  });

  assert.equal(status, 422);
  assert.equal(data.error.code, 'item_unavailable');
  assert.ok(data.error.message.includes('Tandoori Pomfret'));
});

test('7. Standard customer order submission succeeds with integer paise totals when authenticated', async () => {
  const { status, data } = await mockFetch('/customer/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-valid-std-01',
      Authorization: `Bearer ${validGuestToken}`,
    },
    body: JSON.stringify({
      customer_notes: 'Medium spicy please',
      items: [
        { item_id: 'item-paneer-butter-masala', quantity: 2 }, // 32000 * 2 = 64000
        { item_id: 'item-butter-naan', quantity: 3 }, // 6000 * 3 = 18000
      ],
    }),
  });

  assert.equal(status, 201);
  assert.ok(data.id.startsWith('ord-'));
  assert.equal(data.status, 'AwaitingStaffAcceptance');
  assert.equal(data.subtotal_paise, 82000);
  assert.equal(data.total_paise, 82000);
  assert.ok(data.tracking_token);
});

test('8. Order submission validates quantity and rejects non-integer, zero, or >99 quantity', async () => {
  const res1 = await mockFetch('/customer/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-qty-zero-test',
      Authorization: `Bearer ${validGuestToken}`,
    },
    body: JSON.stringify({ items: [{ item_id: 'item-paneer-tikka', quantity: 0 }] }),
  });
  assert.equal(res1.status, 400);
  assert.equal(res1.data.error.code, 'invalid_quantity');

  const res2 = await mockFetch('/customer/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-qty-float-test',
      Authorization: `Bearer ${validGuestToken}`,
    },
    body: JSON.stringify({ items: [{ item_id: 'item-paneer-tikka', quantity: 2.5 }] }),
  });
  assert.equal(res2.status, 400);
  assert.equal(res2.data.error.code, 'invalid_quantity');
});

test('9. Missing Idempotency-Key header is rejected with 400 idempotency_key_required', async () => {
  const { status, data } = await mockFetch('/customer/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${validGuestToken}`,
    },
    body: JSON.stringify({ items: [{ item_id: 'item-paneer-tikka', quantity: 1 }] }),
  });
  assert.equal(status, 400);
  assert.equal(data.error.code, 'idempotency_key_required');
});

test('10. Duplicate idempotency key with identical request returns cached 201 response', async () => {
  const payload = {
    customer_notes: 'Identical replay test',
    items: [{ item_id: 'item-paneer-tikka', quantity: 1 }],
  };
  const key = 'idemp-replay-identical-01';

  const res1 = await mockFetch('/customer/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': key,
      Authorization: `Bearer ${validGuestToken}`,
    },
    body: JSON.stringify(payload),
  });
  assert.equal(res1.status, 201);
  const originalOrderId = res1.data.id;

  const res2 = await mockFetch('/customer/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': key,
      Authorization: `Bearer ${validGuestToken}`,
    },
    body: JSON.stringify(payload),
  });
  assert.equal(res2.status, 201);
  assert.equal(res2.data.id, originalOrderId);
});

test('11. Duplicate idempotency key with conflicting payload is rejected with 409 conflict', async () => {
  const key = 'idemp-conflict-test-01';

  const res1 = await mockFetch('/customer/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': key,
      Authorization: `Bearer ${validGuestToken}`,
    },
    body: JSON.stringify({ items: [{ item_id: 'item-paneer-tikka', quantity: 1 }] }),
  });
  assert.equal(res1.status, 201);

  const res2 = await mockFetch('/customer/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': key,
      Authorization: `Bearer ${validGuestToken}`,
    },
    body: JSON.stringify({ items: [{ item_id: 'item-butter-chicken', quantity: 3 }] }),
  });
  assert.equal(res2.status, 409);
  assert.equal(res2.data.error.code, 'idempotency_conflict');
});

// ── 12–13. Pay-First Order & Payment Intent Canonical Contracts ─────────────
test('12. Pay-first order creation enforces canonical request fields and returns flat snake_case PayFirstOrderResponse', async () => {
  // Legacy non-canonical service_context_id must be rejected with 400
  const legacyCtxRes = await mockFetch('/customer/v1/orders/pay-first', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-pf-legacy-ctx',
    },
    body: JSON.stringify({
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      service_context_id: FIXTURE_SERVICE_CONTEXTS[0].id,
      items: [{ item_id: 'item-paneer-tikka', quantity: 1 }],
    }),
  });
  assert.equal(legacyCtxRes.status, 400);
  assert.equal(legacyCtxRes.data.error.code, 'missing_required_fields');

  // Legacy non-canonical menu_item_id must be rejected with 400
  const legacyItemRes = await mockFetch('/customer/v1/orders/pay-first', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-pf-legacy-item',
    },
    body: JSON.stringify({
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      context_id: FIXTURE_SERVICE_CONTEXTS[0].id,
      items: [{ menu_item_id: 'item-paneer-tikka', quantity: 1 }],
    }),
  });
  assert.equal(legacyItemRes.status, 400);
  assert.equal(legacyItemRes.data.error.code, 'invalid_quantity');

  // Canonical request returns flat snake_case response without { order } envelope
  const { status, data } = await mockFetch('/customer/v1/orders/pay-first', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-payfirst-create-01',
    },
    body: JSON.stringify({
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      context_id: FIXTURE_SERVICE_CONTEXTS[0].id,
      items: [{ item_id: 'item-paneer-tikka', quantity: 1 }],
    }),
  });

  assert.equal(status, 201);
  assert.equal(data.order, undefined, 'Must be flat without { order } envelope');
  assert.ok(data.id);
  assert.equal(data.tenant_id, FIXTURE_BUSINESS.id);
  assert.equal(data.outlet_id, FIXTURE_OUTLETS[0].id);
  assert.equal(data.context_id, FIXTURE_SERVICE_CONTEXTS[0].id);
  assert.equal(data.status, 'AwaitingPayment');
  assert.equal(data.subtotal_paise, 28000);
  assert.equal(data.tax_paise, 0);
  assert.equal(data.total_paise, 28000);
  assert.equal(data.currency, 'INR');
  assert.equal(data.hold_until, null);
  assert.equal(data.needs_manager_resolution, false);
  assert.ok(data.expires_at);
  assert.ok(data.tracking_token);
  assert.ok(data.created_at);
});

test('13. Payment intent contract: validates required tenant_id/outlet_id, UPI & Card, idempotency & flat PaymentIntentResponse', async () => {
  const orderRes = await mockFetch('/customer/v1/orders/pay-first', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-intent-order-01',
    },
    body: JSON.stringify({
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      context_id: FIXTURE_SERVICE_CONTEXTS[0].id,
      items: [{ item_id: 'item-paneer-tikka', quantity: 1 }],
    }),
  });
  const orderId = orderRes.data.id;

  // 13a. Missing required tenant_id / outlet_id -> 400
  const missingBodyRes = await mockFetch(`/customer/v1/orders/${orderId}/payment-intent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-intent-missing-body',
    },
    body: JSON.stringify({}),
  });
  assert.equal(missingBodyRes.status, 400);
  assert.equal(missingBodyRes.data.error.code, 'missing_required_fields');

  // 13b. Unsupported payment_method -> 400
  const badMethodRes = await mockFetch(`/customer/v1/orders/${orderId}/payment-intent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-intent-bad-method',
    },
    body: JSON.stringify({
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      payment_method: 'Crypto',
    }),
  });
  assert.equal(badMethodRes.status, 400);
  assert.equal(badMethodRes.data.error.code, 'invalid_payment_method');

  // 13c. Valid UPI intent creation -> 200 OK flat canonical PaymentIntentResponse
  const validPayload = {
    tenant_id: FIXTURE_BUSINESS.id,
    outlet_id: FIXTURE_OUTLETS[0].id,
    payment_method: 'UPI',
    provider: 'mock_upi_demo',
  };
  const { status, data } = await mockFetch(`/customer/v1/orders/${orderId}/payment-intent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-intent-call-01',
    },
    body: JSON.stringify(validPayload),
  });

  assert.equal(status, 200);
  assert.ok(data.payment_intent_id);
  assert.equal(data.intent_id, undefined, 'Canonical field name is payment_intent_id');
  assert.ok(data.provider_intent_id);
  assert.equal(data.order_id, orderId);
  assert.equal(data.payment_method, 'UPI');
  assert.equal(data.amount_paise, 28000);
  assert.equal(data.amount_received_paise, 0);
  assert.equal(data.status, 'Created');
  assert.ok(data.qr_data.includes('am=280.00'));
  assert.ok(data.qr_data.includes('mode=DEMO'));
  assert.equal(data.hold_extension_count, 0);
  assert.ok(data.remaining_seconds >= 175 && data.remaining_seconds <= 180);
  assert.ok(data.created_at);
  assert.equal(data.is_demo, true);

  // 13d. Card payment_method is also accepted
  const cardRes = await mockFetch(`/customer/v1/orders/${orderId}/payment-intent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-intent-card-01',
    },
    body: JSON.stringify({
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      payment_method: 'Card',
    }),
  });
  assert.equal(cardRes.status, 200);
  assert.equal(cardRes.data.payment_method, 'Card');

  // 13e. Identical idempotency replay returns same payment_intent_id
  const replayRes = await mockFetch(`/customer/v1/orders/${orderId}/payment-intent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-intent-call-01',
    },
    body: JSON.stringify(validPayload),
  });
  assert.equal(replayRes.status, 200);
  assert.equal(replayRes.data.payment_intent_id, data.payment_intent_id);

  // 13f. Idempotency conflict with different payment_method -> 409
  const conflictRes = await mockFetch(`/customer/v1/orders/${orderId}/payment-intent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-intent-call-01',
    },
    body: JSON.stringify({ ...validPayload, payment_method: 'Card' }),
  });
  assert.equal(conflictRes.status, 409);
  assert.equal(conflictRes.data.error.code, 'idempotency_conflict');
});

// ── 14–16. Payment Simulation, Consistency, Expiry & Double-Payment Prevention
test('14. Successful payment simulation transitions order to Released and prevents double payment', async () => {
  const orderRes = await mockFetch('/customer/v1/orders/pay-first', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-sim-succ-01',
    },
    body: JSON.stringify({
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      context_id: FIXTURE_SERVICE_CONTEXTS[0].id,
      items: [{ item_id: 'item-masala-chai', quantity: 2 }], // 8000 paise
    }),
  });
  const orderId = orderRes.data.id;

  await mockFetch(`/customer/v1/orders/${orderId}/payment-intent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-sim-succ-intent-01',
    },
    body: JSON.stringify({
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      payment_method: 'UPI',
    }),
  });

  const pendingRes = await mockFetch(`/mock/orders/${orderId}/simulate-payment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ outcome: 'pending' }),
  });
  assert.equal(pendingRes.status, 200);
  assert.equal(pendingRes.data.order.status, 'AwaitingPayment');
  assert.equal(pendingRes.data.payment_intent.status, 'Processing');

  const { status, data } = await mockFetch(`/mock/orders/${orderId}/simulate-payment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ outcome: 'success' }),
  });
  assert.equal(status, 200);
  assert.equal(data.order.status, 'Released');
  assert.equal(data.order.total_received_paise, 8000);
  assert.equal(data.order.remaining_balance_paise, 0);
  assert.equal(data.payment_intent.status, 'Succeeded');
  assert.ok(data.order.daily_order_number.startsWith('#'));
  assert.equal(data.is_demo, true);

  const doublePayRes = await mockFetch(`/mock/orders/${orderId}/simulate-payment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ outcome: 'success' }),
  });
  assert.equal(doublePayRes.status, 409);
  assert.equal(doublePayRes.data.error.code, 'order_already_paid');
  assert.equal(mockStore.orders.get(orderId).total_received_paise, 8000);
});

test('15. Failed payment simulation sets order status to Cancelled and rejects subsequent simulation', async () => {
  const orderRes = await mockFetch('/customer/v1/orders/pay-first', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-sim-fail-01',
    },
    body: JSON.stringify({
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      context_id: FIXTURE_SERVICE_CONTEXTS[0].id,
      items: [{ item_id: 'item-gulab-jamun', quantity: 1 }],
    }),
  });
  const orderId = orderRes.data.id;

  const { status, data } = await mockFetch(`/mock/orders/${orderId}/simulate-payment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ outcome: 'failure' }),
  });
  assert.equal(status, 200);
  assert.equal(data.order.status, 'Cancelled');
  assert.equal(data.is_demo, true);

  const retryRes = await mockFetch(`/mock/orders/${orderId}/simulate-payment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ outcome: 'success' }),
  });
  assert.equal(retryRes.status, 409);
  assert.equal(retryRes.data.error.code, 'order_already_terminal');
});

test('16. Payment hold expiry: both simulated expire, natural hold deadline, and DEC-063 partial-payment suspension', async () => {
  // 16a. Simulated expiry
  const orderRes1 = await mockFetch('/customer/v1/orders/pay-first', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-sim-expire-01',
    },
    body: JSON.stringify({
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      context_id: FIXTURE_SERVICE_CONTEXTS[0].id,
      items: [{ item_id: 'item-gulab-jamun', quantity: 1 }],
    }),
  });
  const order1 = orderRes1.data;

  const expRes = await mockFetch(`/mock/orders/${order1.id}/simulate-payment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ outcome: 'expire' }),
  });
  assert.equal(expRes.status, 200);
  assert.equal(expRes.data.order.status, 'Expired');

  const hs1 = await mockFetch(
    `/customer/v1/orders/${order1.id}/hold-status?tenant_id=${FIXTURE_BUSINESS.id}&outlet_id=${FIXTURE_OUTLETS[0].id}`,
    { headers: { 'x-tracking-token': order1.tracking_token } },
  );
  assert.equal(hs1.status, 200);
  assert.equal(hs1.data.status, 'Expired');
  assert.equal(hs1.data.remaining_seconds, 0);
  assert.equal(hs1.data.is_hold_active, false);
  assert.equal(hs1.data.is_expired, true);

  // 16b. Natural expiry at actual hold deadline
  const orderRes2 = await mockFetch('/customer/v1/orders/pay-first', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-natural-expire-01',
    },
    body: JSON.stringify({
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      context_id: FIXTURE_SERVICE_CONTEXTS[0].id,
      items: [{ item_id: 'item-gulab-jamun', quantity: 1 }],
    }),
  });
  const order2 = orderRes2.data;
  await mockFetch(`/customer/v1/orders/${order2.id}/payment-intent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-natural-expire-intent',
    },
    body: JSON.stringify({
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
    }),
  });

  mockStore.orders.get(order2.id).hold_until = new Date(Date.now() - 2000).toISOString();

  const hs2 = await mockFetch(
    `/customer/v1/orders/${order2.id}/hold-status?tenant_id=${FIXTURE_BUSINESS.id}&outlet_id=${FIXTURE_OUTLETS[0].id}`,
    { headers: { 'x-tracking-token': order2.tracking_token } },
  );
  assert.equal(hs2.status, 200);
  assert.equal(hs2.data.status, 'Expired');
  assert.equal(hs2.data.remaining_seconds, 0);
  assert.equal(hs2.data.is_expired, true);
  assert.equal(mockStore.paymentIntents.get(order2.id).status, 'Expired');

  // 16c. DEC-063: Partial payment suspends expiry even past deadline
  const orderRes3 = await mockFetch('/customer/v1/orders/pay-first', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-partial-suspend-01',
    },
    body: JSON.stringify({
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      context_id: FIXTURE_SERVICE_CONTEXTS[0].id,
      items: [{ item_id: 'item-paneer-tikka', quantity: 1 }], // 28000 paise
    }),
  });
  const order3 = orderRes3.data;

  // Create initial payment intent so hold_until is set in the future (~3m)
  const intentRes3 = await mockFetch(`/customer/v1/orders/${order3.id}/payment-intent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-partial-intent-01',
    },
    body: JSON.stringify({
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      payment_method: 'UPI',
    }),
  });
  assert.equal(intentRes3.status, 200);
  const originalHoldUntil = intentRes3.data.hold_until;
  assert.ok(originalHoldUntil, 'Initial hold_until must be set');

  const partialRes = await mockFetch(`/mock/orders/${order3.id}/simulate-payment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ outcome: 'partial', amount_paise: 10000 }),
  });
  assert.equal(partialRes.status, 200);
  assert.equal(partialRes.data.order.needs_manager_resolution, true);
  assert.equal(partialRes.data.order.total_received_paise, 10000);
  assert.equal(partialRes.data.order.remaining_balance_paise, 18000);

  // During manager resolution (even while hold_until is still in the future):
  // hold_until is preserved for auditability, is_hold_active=false, remaining_seconds=0, is_expired=false
  const hsDuringMgr = await mockFetch(
    `/customer/v1/orders/${order3.id}/hold-status?tenant_id=${FIXTURE_BUSINESS.id}&outlet_id=${FIXTURE_OUTLETS[0].id}`,
    { headers: { 'x-tracking-token': order3.tracking_token } },
  );
  assert.equal(hsDuringMgr.status, 200);
  assert.equal(hsDuringMgr.data.status, 'AwaitingPayment');
  assert.equal(hsDuringMgr.data.needs_manager_resolution, true);
  assert.equal(hsDuringMgr.data.hold_until, originalHoldUntil);
  assert.equal(hsDuringMgr.data.is_hold_active, false);
  assert.equal(hsDuringMgr.data.remaining_seconds, 0);
  assert.equal(hsDuringMgr.data.is_expired, false);

  // Replacement customer payment intent strictly forbidden during manager resolution
  const blockedIntent = await mockFetch(`/customer/v1/orders/${order3.id}/payment-intent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-partial-intent-02',
    },
    body: JSON.stringify({
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      payment_method: 'UPI',
    }),
  });
  assert.equal(blockedIntent.status, 409);
  assert.equal(blockedIntent.data.error.code, 'order_needs_manager_resolution');

  // Customer payment simulation (success / partial / failure / expire) all blocked during manager resolution
  const blockedSuccess = await mockFetch(`/mock/orders/${order3.id}/simulate-payment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ outcome: 'success' }),
  });
  assert.equal(blockedSuccess.status, 409);
  assert.equal(blockedSuccess.data.error.code, 'manager_resolution_required');

  const blockedExpire = await mockFetch(`/mock/orders/${order3.id}/simulate-payment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ outcome: 'expire' }),
  });
  assert.equal(blockedExpire.status, 409);
  assert.equal(blockedExpire.data.error.code, 'expiry_suspended_partial_payment');

  mockStore.orders.get(order3.id).hold_until = new Date(Date.now() - 5000).toISOString();
  const hs3 = await mockFetch(
    `/customer/v1/orders/${order3.id}/hold-status?tenant_id=${FIXTURE_BUSINESS.id}&outlet_id=${FIXTURE_OUTLETS[0].id}`,
    { headers: { 'x-tracking-token': order3.tracking_token } },
  );
  assert.equal(hs3.status, 200);
  assert.equal(hs3.data.status, 'AwaitingPayment');
  assert.equal(hs3.data.needs_manager_resolution, true);
  assert.equal(hs3.data.is_hold_active, false);
  assert.equal(hs3.data.remaining_seconds, 0);
  assert.equal(hs3.data.is_expired, false);
});

// ── 17–20. Order Status Retrieval & State Machine ───────────────────────────
test('17. Order status retrieval authorizes lookup with full Order ID alone and enforces security invariants', async () => {
  const orderRes = await mockFetch('/customer/v1/orders/pay-first', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-get-order-01',
    },
    body: JSON.stringify({
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      context_id: FIXTURE_SERVICE_CONTEXTS[0].id,
      items: [{ item_id: 'item-paneer-tikka', quantity: 1 }],
    }),
  });
  const orderId = orderRes.data.id;
  const token = orderRes.data.tracking_token;

  // 1. Single-field capability lookup: valid Order ID alone returns order status (200)
  const directLookup = await mockFetch(`/customer/v1/orders/${orderId}`);
  assert.equal(directLookup.status, 200);
  assert.equal(directLookup.data.order.id, orderId);
  assert.equal(directLookup.data.order.status, 'AwaitingPayment');
  assert.equal(directLookup.data.order.is_simulated, true);

  // 2. Prohibit sequential daily order numbers (e.g. #005 or 005) -> 400 invalid_order_id_format
  const seqRes = await mockFetch('/customer/v1/orders/%23005');
  assert.equal(seqRes.status, 400);
  assert.equal(seqRes.data.error.code, 'invalid_order_id_format');

  const digitsRes = await mockFetch('/customer/v1/orders/005');
  assert.equal(digitsRes.status, 400);
  assert.equal(digitsRes.data.error.code, 'invalid_order_id_format');

  // 3. Prohibit token transport in query parameter -> 400 url_token_transport_prohibited
  const qTok = await mockFetch(`/customer/v1/orders/${orderId}?tracking_token=${token}`);
  assert.equal(qTok.status, 400);
  assert.equal(qTok.data.error.code, 'url_token_transport_prohibited');

  // 4. Unknown order ID returns 404 order_not_found
  const notFoundRes = await mockFetch('/customer/v1/orders/ord-non-existent-uuid');
  assert.equal(notFoundRes.status, 404);
  assert.equal(notFoundRes.data.error.code, 'order_not_found');

  // 5. Optional x-tracking-token header succeeds if valid
  const { status, data } = await mockFetch(`/customer/v1/orders/${orderId}`, {
    headers: { 'x-tracking-token': token },
  });
  assert.equal(status, 200);
  assert.equal(data.order.id, orderId);

  // 6. Invalid x-tracking-token header (when explicitly supplied) returns 401 invalid_tracking_token
  const invalidTokRes = await mockFetch(`/customer/v1/orders/${orderId}`, {
    headers: { 'x-tracking-token': 'bogus-token-xyz' },
  });
  assert.equal(invalidTokRes.status, 401);
  assert.equal(invalidTokRes.data.error.code, 'invalid_tracking_token');
});

test('18. Valid status transition progresses order (Released -> Preparing)', async () => {
  const orderId = 'ord-demo-payfirst-01';

  await mockFetch(`/mock/orders/${orderId}/simulate-payment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ outcome: 'success' }),
  });

  const { status, data } = await mockFetch(`/mock/orders/${orderId}/simulate-status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'Preparing' }),
  });

  assert.equal(status, 200);
  assert.equal(data.order.status, 'Preparing');
});

test('19. Invalid status transition is rejected with 400 invalid_status_transition', async () => {
  const orderId = 'ord-demo-payfirst-01';

  const { status, data } = await mockFetch(`/mock/orders/${orderId}/simulate-status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'AwaitingPayment' }),
  });

  assert.equal(status, 400);
  assert.equal(data.error.code, 'invalid_status_transition');
  assert.ok(data.error.message.includes('Cannot transition order'));
});

test('20. Unknown order ID returns 404 order_not_found', async () => {
  const { status, data } = await mockFetch('/customer/v1/orders/non-existent-order-id-404', {
    headers: { 'x-tracking-token': 'some-token' },
  });
  assert.equal(status, 404);
  assert.equal(data.error.code, 'order_not_found');
});

// ── 21–22. Tracking Token Security & Canonical Hold Status Parity ───────────
test('21. Tracking token passed through query string is strictly rejected with 400', async () => {
  const { status, data } = await mockFetch(
    `/customer/v1/orders/ord-demo-payfirst-01/hold-status?tenant_id=${FIXTURE_BUSINESS.id}&outlet_id=${FIXTURE_OUTLETS[0].id}&tracking_token=leak-in-url`,
  );
  assert.equal(status, 400);
  assert.equal(data.error.code, 'url_token_transport_prohibited');
  assert.ok(data.error.message.includes('URL query parameter is prohibited'));
});

test('22. Hold status enforces required query params, header token, and canonical OpenAPI HoldStatusResponse fields', async () => {
  const missingQs = await mockFetch('/customer/v1/orders/ord-demo-payfirst-01/hold-status', {
    headers: { 'x-tracking-token': 'track-demo-token-12345' },
  });
  assert.equal(missingQs.status, 400);
  assert.equal(missingQs.data.error.code, 'missing_query_params');

  const { status, data } = await mockFetch(
    `/customer/v1/orders/ord-demo-payfirst-01/hold-status?tenant_id=${FIXTURE_BUSINESS.id}&outlet_id=${FIXTURE_OUTLETS[0].id}`,
    {
      headers: { 'x-tracking-token': 'track-demo-token-12345' },
    },
  );
  assert.equal(status, 200);
  assert.equal(data.order_id, 'ord-demo-payfirst-01');
  assert.ok(typeof data.remaining_seconds === 'number');
  assert.ok(typeof data.is_hold_active === 'boolean');
  assert.ok(typeof data.is_expired === 'boolean');
  assert.ok(typeof data.hold_extension_count === 'number');
  assert.ok(data.db_now);
  assert.equal(data.server_time, undefined, 'Undocumented server_time alias must not be returned');
});

// ── 23. Integer Paise Integrity ─────────────────────────────────────────────
test('23. Integer paise integrity: zero floating-point currency calculations across menu, orders, and QR formatting', async () => {
  assert.equal(formatPaiseToRupeesString(0), '0.00');
  assert.equal(formatPaiseToRupeesString(5), '0.05');
  assert.equal(formatPaiseToRupeesString(99), '0.99');
  assert.equal(formatPaiseToRupeesString(4500), '45.00');
  assert.equal(formatPaiseToRupeesString(28000), '280.00');
  assert.equal(formatPaiseToRupeesString(12345), '123.45');
  assert.throws(() => formatPaiseToRupeesString(12.5), /Invalid integer paise/);

  const { status, data } = await mockFetch('/customer/v1/menu', {
    headers: { Authorization: `Bearer ${validGuestToken}` },
  });
  assert.equal(status, 200);
  for (const cat of data.categories) {
    for (const item of cat.items) {
      assert.ok(Number.isInteger(item.base_price_paise), `Item ${item.name} must be integer paise`);
    }
  }

  const ordersRes = await mockFetch('/mock/orders');
  assert.equal(ordersRes.status, 200);
  for (const order of ordersRes.data.orders) {
    assert.ok(Number.isInteger(order.subtotal_paise), 'subtotal_paise must be integer');
    assert.ok(Number.isInteger(order.total_paise), 'total_paise must be integer');
    assert.ok(Number.isInteger(order.tax_paise), 'tax_paise must be integer');
    assert.ok(Number.isInteger(order.total_received_paise), 'total_received_paise must be integer');
    assert.ok(Number.isInteger(order.remaining_balance_paise), 'remaining_balance_paise must be integer');
  }
});

// ── 24. Production-Mode Startup Rejection ───────────────────────────────────
test('24. Production-mode startup rejection: validateEnvironment throws if NODE_ENV=production or ASSO_MOCK_MODE is unset', () => {
  const origNodeEnv = process.env.NODE_ENV;
  const origMockMode = process.env.ASSO_MOCK_MODE;

  try {
    process.env.NODE_ENV = 'production';
    process.env.ASSO_MOCK_MODE = 'true';
    assert.throws(() => validateEnvironment(), /Dev mock server must NEVER run in a production environment/);

    process.env.NODE_ENV = 'development';
    delete process.env.ASSO_MOCK_MODE;
    assert.throws(() => validateEnvironment(), /Dev mock server requires explicit mock-mode activation/);
  } finally {
    process.env.NODE_ENV = origNodeEnv;
    process.env.ASSO_MOCK_MODE = origMockMode;
  }
});

// ── 25. Strict Pre-Handler CORS Enforcement ─────────────────────────────────
test('25. CORS enforcement: approved local origins work; unapproved origins get 403 and CANNOT mutate mock state', async () => {
  const resLocalhost = await mockFetch('/health', {
    headers: { Origin: 'http://localhost:3000' },
  });
  assert.equal(resLocalhost.status, 200);
  assert.equal(resLocalhost.headers.get('access-control-allow-origin'), 'http://localhost:3000');

  const resLoopback = await mockFetch('/health', {
    headers: { Origin: 'http://127.0.0.1:3000' },
  });
  assert.equal(resLoopback.status, 200);
  assert.equal(resLoopback.headers.get('access-control-allow-origin'), 'http://127.0.0.1:3000');

  const freshOrderRes = await mockFetch('/customer/v1/orders/pay-first', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-cors-guard-order-01',
    },
    body: JSON.stringify({
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      context_id: FIXTURE_SERVICE_CONTEXTS[0].id,
      items: [{ item_id: 'item-paneer-tikka', quantity: 1 }],
    }),
  });
  const targetOrderId = freshOrderRes.data.id;

  const evilGet = await mockFetch('/health', {
    headers: { Origin: 'http://unauthorized-attacker.com' },
  });
  assert.equal(evilGet.status, 403);
  assert.equal(evilGet.data.error.code, 'cors_origin_denied');
  assert.equal(evilGet.headers.get('access-control-allow-origin'), null);

  const evilOptions = await fetch(`${baseUrl}/mock/reset`, {
    method: 'OPTIONS',
    headers: { Origin: 'http://unauthorized-attacker.com' },
  });
  assert.equal(evilOptions.status, 403);
  assert.equal(evilOptions.headers.get('access-control-allow-origin'), null);

  const evilReset = await mockFetch('/mock/reset', {
    method: 'POST',
    headers: { Origin: 'http://unauthorized-attacker.com' },
  });
  assert.equal(evilReset.status, 403);
  assert.equal(evilReset.data.error.code, 'cors_origin_denied');
  assert.ok(mockStore.orders.has(targetOrderId), 'Unapproved origin MUST NOT reset mockStore');

  const evilPay = await mockFetch(`/mock/orders/${targetOrderId}/simulate-payment`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://unauthorized-attacker.com',
    },
    body: JSON.stringify({ outcome: 'success' }),
  });
  assert.equal(evilPay.status, 403);
  assert.equal(evilPay.data.error.code, 'cors_origin_denied');
  assert.equal(mockStore.orders.get(targetOrderId).status, 'AwaitingPayment');

  const evilStatus = await mockFetch(`/mock/orders/${targetOrderId}/simulate-status`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://unauthorized-attacker.com',
    },
    body: JSON.stringify({ status: 'Cancelled' }),
  });
  assert.equal(evilStatus.status, 403);
  assert.equal(evilStatus.data.error.code, 'cors_origin_denied');
  assert.equal(mockStore.orders.get(targetOrderId).status, 'AwaitingPayment');
});

// ── 26. Processing Heartbeat HMAC-SHA256 Security ───────────────────────────
test('26. Processing heartbeat rejects missing signature (403), bogus non-empty signature (401), and accepts valid HMAC-SHA256 once', async () => {
  const orderRes = await mockFetch('/customer/v1/orders/pay-first', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-hb-order-01',
    },
    body: JSON.stringify({
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      context_id: FIXTURE_SERVICE_CONTEXTS[0].id,
      items: [{ item_id: 'item-paneer-tikka', quantity: 1 }],
    }),
  });
  const orderId = orderRes.data.id;

  const intentRes = await mockFetch(`/customer/v1/orders/${orderId}/payment-intent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-hb-intent-01',
    },
    body: JSON.stringify({
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
    }),
  });
  const providerIntentId = intentRes.data.provider_intent_id;

  const hbPayload = JSON.stringify({
    tenant_id: FIXTURE_BUSINESS.id,
    outlet_id: FIXTURE_OUTLETS[0].id,
    provider_intent_id: providerIntentId,
  });

  const noSig = await mockFetch(`/customer/v1/orders/${orderId}/processing-heartbeat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-hb-nosig',
    },
    body: hbPayload,
  });
  assert.equal(noSig.status, 403);
  assert.equal(noSig.data.error.code, 'customer_heartbeat_unauthorized');

  const bogusSig = await mockFetch(`/customer/v1/orders/${orderId}/processing-heartbeat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-hb-bogus',
      'x-provider-signature': 'non-empty-forged-signature-header',
    },
    body: hbPayload,
  });
  assert.equal(bogusSig.status, 401);
  assert.equal(bogusSig.data.error.code, 'unauthorized_webhook_signature');

  const validSig = computeMockWebhookSignature(hbPayload);
  const authRes1 = await mockFetch(`/customer/v1/orders/${orderId}/processing-heartbeat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-hb-valid-1',
      'x-provider-signature': validSig,
    },
    body: hbPayload,
  });
  assert.equal(authRes1.status, 200);
  assert.equal(authRes1.data.order_id, orderId);
  assert.equal(authRes1.data.extended, true);
  assert.equal(authRes1.data.hold_extension_count, 1);
  assert.equal(authRes1.data.outcome, undefined, 'Must match canonical ProcessingHeartbeatResponse without undocumented fields');

  const authRes2 = await mockFetch(`/customer/v1/orders/${orderId}/processing-heartbeat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-hb-valid-2',
      'x-provider-signature': validSig,
    },
    body: hbPayload,
  });
  assert.equal(authRes2.status, 200);
  assert.equal(authRes2.data.extended, false);
  assert.equal(authRes2.data.hold_extension_count, 1);
});

// ── 27. Zero Hosted Database Isolation Invariant ────────────────────────────
test('27. Zero database connection invariant: zero hosted Supabase or DB driver references', () => {
  const code = fs.readFileSync('scripts/dev-mock-server.mjs', 'utf8');
  assert.equal(code.includes('require("pg")'), false);
  assert.equal(code.includes("from 'pg'"), false);
  assert.equal(code.includes('@supabase/supabase-js'), false);
  assert.equal(code.includes('drizzle-orm'), false);
  assert.equal(code.includes('aws-0-ap-south-1.pooler.supabase.com'), false);
});

// ── 28. Real ApiClient End-to-End Contract Compatibility Test ───────────────
test('28. Real ApiClient end-to-end compatibility: canonical serialization, flat responses, and webhook heartbeat removal', async () => {
  const { ApiClient } = await import('../../packages/api-client/src/index.ts');
  const client = new ApiClient(baseUrl);

  // Confirm forbidden customer heartbeat method is removed (DEF-2E.4B-02)
  assert.equal(
    typeof client.sendProcessingHeartbeat,
    'undefined',
    'Customer ApiClient must not expose webhook-only sendProcessingHeartbeat()',
  );

  // 1. Resolve QR token
  const qr = await client.resolveQrToken('demo-table-04');
  assert.equal(qr.service_context.label, 'Table 4');
  assert.ok(qr.guest_session_token);

  // 2. Fetch published menu using guest session
  const menu = await client.getPublishedMenu(qr.guest_session_token);
  assert.equal(menu.currency, 'INR');
  assert.ok(menu.categories.length >= 5);

  // 3. Submit standard dine-in order
  const stdOrder = await client.submitCustomerOrder(
    {
      customer_notes: 'ApiClient Phase 2B parity test',
      items: [{ item_id: 'item-paneer-tikka', quantity: 1 }],
    },
    'idemp-apiclient-2b-std',
    qr.guest_session_token,
  );
  assert.ok(stdOrder.id);
  assert.equal(stdOrder.status, 'AwaitingStaffAcceptance');
  assert.equal(stdOrder.total_paise, 28000);

  // 4. Submit pay-first order using canonical context_id and items[].item_id -> flat PayFirstOrderResponse
  const pfOrder = await client.submitPayFirstOrder(
    {
      tenant_id: qr.business.id,
      outlet_id: qr.outlet.id,
      context_id: qr.service_context.id,
      customer_notes: 'ApiClient pay-first parity',
      items: [{ item_id: 'item-paneer-butter-masala', quantity: 1 }],
    },
    'idemp-apiclient-2b-pf',
    qr.guest_session_token,
  );
  assert.ok(pfOrder.id);
  assert.equal(pfOrder.tenant_id, qr.business.id);
  assert.equal(pfOrder.outlet_id, qr.outlet.id);
  assert.equal(pfOrder.context_id, qr.service_context.id);
  assert.equal(pfOrder.status, 'AwaitingPayment');
  assert.equal(pfOrder.subtotal_paise, 32000);
  assert.equal(pfOrder.tax_paise, 0);
  assert.equal(pfOrder.total_paise, 32000);
  assert.equal(pfOrder.currency, 'INR');
  assert.ok(pfOrder.tracking_token);
  assert.ok(pfOrder.created_at);

  // 5. Create payment intent sending canonical JSON body { tenant_id, outlet_id, payment_method }
  const intent = await client.getPaymentIntent(
    pfOrder.id,
    {
      tenant_id: qr.business.id,
      outlet_id: qr.outlet.id,
      payment_method: 'UPI',
    },
    'idemp-apiclient-2b-intent',
    qr.guest_session_token,
  );
  assert.ok(intent.payment_intent_id);
  assert.ok(intent.provider_intent_id);
  assert.equal(intent.order_id, pfOrder.id);
  assert.equal(intent.payment_method, 'UPI');
  assert.equal(intent.amount_paise, 32000);
  assert.equal(intent.amount_received_paise, 0);
  assert.ok(intent.qr_data.startsWith('upi://pay?'));
  assert.ok(intent.remaining_seconds > 0);

  // 6. Query authoritative hold status via x-tracking-token header
  const hold = await client.getHoldStatus(pfOrder.id, {
    tenantId: qr.business.id,
    outletId: qr.outlet.id,
    trackingToken: pfOrder.tracking_token,
  });
  assert.equal(hold.order_id, pfOrder.id);
  assert.equal(hold.status, 'AwaitingPayment');
  assert.equal(hold.total_paise, 32000);
  assert.equal(hold.remaining_balance_paise, 32000);
  assert.equal(hold.is_hold_active, true);
  assert.equal(hold.is_expired, false);
  assert.ok(hold.db_now);

  // 7. Fetch order status
  const tracked = await client.getCustomerOrder(pfOrder.id, pfOrder.tracking_token);
  assert.equal(tracked.order.id, pfOrder.id);
  assert.equal(tracked.order.status, 'AwaitingPayment');
});

// ── 29. OpenAPI customer-v1.yaml Schema & Path Consistency Verification ─────
test('29. OpenAPI customer-v1.yaml defines all canonical schemas and normalized /customer/v1 paths', () => {
  const spec = fs.readFileSync('docs/openapi/customer-v1.yaml', 'utf8');

  // Verify explicit canonical response schemas exist
  for (const schemaName of [
    'PayFirstOrderResponse:',
    'PaymentIntentResponse:',
    'ProcessingHeartbeatResponse:',
    'HoldStatusResponse:',
  ]) {
    assert.ok(spec.includes(schemaName), `OpenAPI spec missing schema ${schemaName}`);
  }

  // Verify all paths consistently use /customer/v1/ prefix
  const pathLines = [...spec.matchAll(/^  (\/[^:]+):/gm)].map((m) => m[1]);
  assert.ok(pathLines.length >= 9, 'Expected at least 9 customer paths');
  for (const p of pathLines) {
    assert.ok(p.startsWith('/customer/v1/'), `OpenAPI path "${p}" must use consistent /customer/v1/ prefix`);
  }

  // Verify response $ref bindings are attached
  assert.ok(spec.includes('$ref: "#/components/schemas/PayFirstOrderResponse"'));
  assert.ok(spec.includes('$ref: "#/components/schemas/PaymentIntentResponse"'));
  assert.ok(spec.includes('$ref: "#/components/schemas/ProcessingHeartbeatResponse"'));
  assert.ok(spec.includes('$ref: "#/components/schemas/HoldStatusResponse"'));
});

// ── 30. Dedicated Mock-Only Manager Resolution Settlement (DEC-063 / Q-021) ─
test('30. Dedicated mock manager settlement enforces exact outstanding balance, preserves hold_until, and prevents double release', async () => {
  const orderRes = await mockFetch('/customer/v1/orders/pay-first', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-mgr-settle-order-01',
    },
    body: JSON.stringify({
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      context_id: FIXTURE_SERVICE_CONTEXTS[0].id,
      items: [{ item_id: 'item-dal-makhani', quantity: 1 }], // 26000 paise = ₹260.00
    }),
  });
  assert.equal(orderRes.status, 201);
  const order = orderRes.data;
  assert.equal(order.total_paise, 26000);

  // Rejects manager settlement before partial payment
  const preSettle = await mockFetch(`/mock/orders/${order.id}/simulate-manager-settlement`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount_paise: 26000 }),
  });
  assert.equal(preSettle.status, 409);
  assert.equal(preSettle.data.error.code, 'manager_resolution_not_required');

  // Create initial payment intent (sets hold_until and am=260.00)
  const intentRes = await mockFetch(`/customer/v1/orders/${order.id}/payment-intent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idemp-mgr-settle-intent-01',
    },
    body: JSON.stringify({
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      payment_method: 'UPI',
    }),
  });
  assert.equal(intentRes.status, 200);
  const auditedHoldUntil = intentRes.data.hold_until;
  const originalIntentId = intentRes.data.payment_intent_id;
  const originalQrData = intentRes.data.qr_data;
  assert.ok(originalQrData.includes('am=260.00'));

  // Simulate ₹130 partial payment
  const partialRes = await mockFetch(`/mock/orders/${order.id}/simulate-payment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ outcome: 'partial', amount_paise: 13000 }),
  });
  assert.equal(partialRes.status, 200);
  assert.equal(partialRes.data.order.needs_manager_resolution, true);
  assert.equal(partialRes.data.order.total_received_paise, 13000);
  assert.equal(partialRes.data.order.remaining_balance_paise, 13000);

  // Rejects mismatched amounts (underpayment, overpayment, floating point)
  for (const badAmount of [5000, 14000, 130.5, 0, -100]) {
    const mismatch = await mockFetch(`/mock/orders/${order.id}/simulate-manager-settlement`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount_paise: badAmount }),
    });
    assert.equal(mismatch.status, 400);
    assert.equal(mismatch.data.error.code, 'settlement_amount_mismatch');
  }

  // Exact outstanding balance (13000 paise) releases order without new payment intent or QR
  const settled = await mockFetch(`/mock/orders/${order.id}/simulate-manager-settlement`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount_paise: 13000, settlement_method: 'DEMO_COUNTER' }),
  });
  assert.equal(settled.status, 200);
  assert.equal(settled.data.is_demo, true);
  assert.equal(settled.data.simulated_outcome, 'manager_balance_settled');
  assert.equal(settled.data.settled_amount_paise, 13000);
  assert.equal(settled.data.order.status, 'Released');
  assert.equal(settled.data.order.needs_manager_resolution, false);
  assert.equal(settled.data.order.total_received_paise, 26000);
  assert.equal(settled.data.order.remaining_balance_paise, 0);
  assert.equal(settled.data.order.hold_until, auditedHoldUntil);
  assert.ok(settled.data.order.daily_order_number);

  // Confirm no replacement payment intent or new QR was generated
  const storedIntent = mockStore.paymentIntents.get(order.id);
  assert.equal(storedIntent.payment_intent_id, originalIntentId);
  assert.equal(storedIntent.qr_data, originalQrData);
  assert.equal(storedIntent.status, 'SettledByManager');

  // Duplicate manager settlement strictly blocked (anti-double-payment)
  const dupSettle = await mockFetch(`/mock/orders/${order.id}/simulate-manager-settlement`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount_paise: 13000 }),
  });
  assert.equal(dupSettle.status, 409);
  assert.equal(dupSettle.data.error.code, 'order_already_paid');
});

// ── 31–37. Staff POS & Kitchen Display System (KDS) Tests ────────────────────
test('31. GET /staff/v1/orders lists orders and filters by status & outlet', async () => {
  const orderRes = await mockFetch('/customer/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `idem-staff-order-${Date.now()}`,
      Authorization: `Bearer ${validGuestToken}`,
    },
    body: JSON.stringify({
      customer_notes: 'Table 4 staff test order',
      items: [{ item_id: 'item-paneer-tikka', quantity: 2, notes: 'Spicy' }],
    }),
  });
  assert.equal(orderRes.status, 201);
  const orderId = orderRes.data.id;

  const staffRes = await mockFetch(`/staff/v1/orders?outlet_id=${FIXTURE_OUTLETS[0].id}&status=AwaitingStaffAcceptance`, {
    headers: { Authorization: 'Bearer mock-staff-token' },
  });
  assert.equal(staffRes.status, 200);
  assert.ok(Array.isArray(staffRes.data.orders));
  const found = staffRes.data.orders.find((o) => o.id === orderId);
  assert.ok(found);
  assert.equal(found.status, 'AwaitingStaffAcceptance');
  assert.equal(found.totalPaise, 56000);
  assert.equal(found.items[0].quantity, 2);
});

test('32. POST /staff/v1/orders/:id/accept atomically releases order and generates kitchen tickets', async () => {
  const orderRes = await mockFetch('/customer/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `idem-staff-accept-${Date.now()}`,
      Authorization: `Bearer ${validGuestToken}`,
    },
    body: JSON.stringify({
      customer_notes: 'Acceptance test order',
      items: [
        { item_id: 'item-paneer-tikka', quantity: 1 },
        { item_id: 'item-masala-chai', quantity: 2 },
      ],
    }),
  });
  assert.equal(orderRes.status, 201);
  const orderId = orderRes.data.id;

  const acceptRes = await mockFetch(`/staff/v1/orders/${orderId}/accept`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `idem-accept-call-${Date.now()}`,
      Authorization: 'Bearer mock-staff-token',
    },
    body: JSON.stringify({ estimated_prep_minutes: 20 }),
  });
  assert.equal(acceptRes.status, 200);
  assert.equal(acceptRes.data.order.status, 'Released');
  assert.ok(acceptRes.data.order.dailyOrderNumber.startsWith('#'));
  assert.ok(acceptRes.data.order.billId);
  assert.ok(acceptRes.data.session.id);
  assert.equal(acceptRes.data.session.status, 'Open');
  assert.equal(acceptRes.data.bill.totalPaise, 36000);

  // Verify kitchen tickets were partitioned by station
  const ticketsRes = await mockFetch(`/staff/v1/outlets/${FIXTURE_OUTLETS[0].id}/kds/tickets`);
  assert.equal(ticketsRes.status, 200);
  const orderTickets = ticketsRes.data.tickets.filter((t) => t.orderId === orderId);
  assert.ok(orderTickets.length >= 2, 'Expected tickets across stations including Expediter');

  // Paneer Tikka on Grill
  const grillTicket = orderTickets.find((t) => t.stationCode === 'GRILL');
  assert.ok(grillTicket, 'Expected grill ticket');
  assert.equal(grillTicket.items[0].itemName, 'Paneer Tikka');

  // Masala Chai on Bar
  const barTicket = orderTickets.find((t) => t.stationCode === 'BAR');
  assert.ok(barTicket, 'Expected bar ticket');
  assert.ok(barTicket.items[0].itemName.includes('Chai'));
});

test('33. GET /staff/v1/outlets/:outletId/kds/stations lists stations with active ticket counts', async () => {
  const res = await mockFetch(`/staff/v1/outlets/${FIXTURE_OUTLETS[0].id}/kds/stations`);
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.data.stations));
  assert.ok(res.data.stations.length >= 3);
  const grill = res.data.stations.find((s) => s.stationCode === 'GRILL');
  assert.ok(grill);
  assert.equal(typeof grill.activeTicketCount, 'number');
});

test('34. Operator PIN verification enforces correct PIN and 5-attempt lockout', async () => {
  const staff = mockStore.staffMembers.get('k1111111-1111-1111-1111-111111111111'); // pin 5555
  assert.ok(staff);

  // 34.1 Display name rejected as identity (exact UUID required)
  const nameRes = await mockFetch('/staff/v1/kds/verify-operator', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ staffUserId: 'Chef Suresh', pin: '5555' }),
  });
  assert.equal(nameRes.status, 401);
  assert.equal(nameRes.data.error.code, 'invalid_operator_pin');

  // 34.2 Unknown UUID rejected
  const unknownRes = await mockFetch('/staff/v1/kds/verify-operator', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ staffUserId: '99999999-9999-9999-9999-999999999999', pin: '5555' }),
  });
  assert.equal(unknownRes.status, 401);
  assert.equal(unknownRes.data.error.code, 'invalid_operator_pin');

  // 34.3 Unauthorized operator role (Cashier cannot operate KDS line stations)
  const cashier = mockStore.staffMembers.get('c1111111-1111-1111-1111-111111111111');
  assert.ok(cashier);
  const cashierRes = await mockFetch('/staff/v1/kds/verify-operator', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ staffUserId: cashier.id, pin: cashier.pin }),
  });
  assert.equal(cashierRes.status, 403);
  assert.equal(cashierRes.data.error.code, 'unauthorized_operator_role');

  // 34.4 Unauthorized outlet / operator combination rejected
  const crossOutletRes = await mockFetch('/staff/v1/outlets/22222222-2222-2222-2222-222222222222/kds/operators/verify-pin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ staffUserId: staff.id, pin: '5555' }),
  });
  assert.equal(crossOutletRes.status, 403);
  assert.equal(crossOutletRes.data.error.code, 'unauthorized_outlet_operator');

  // 34.5 Wrong PIN -> 401 with remaining attempts
  const failRes = await mockFetch('/staff/v1/kds/verify-operator', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ staffUserId: staff.id, pin: '9999' }),
  });
  assert.equal(failRes.status, 401);
  assert.equal(failRes.data.error.code, 'invalid_operator_pin');
  assert.equal(failRes.data.error.details.attemptsRemaining, 4);

  // 34.6 Correct PIN -> 200 with staff role and zero PIN leakage
  const passRes = await mockFetch('/staff/v1/kds/verify-operator', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ staffUserId: staff.id, pin: '5555' }),
  });
  assert.equal(passRes.status, 200);
  assert.equal(passRes.data.staffUserId, staff.id);
  assert.equal(passRes.data.staffRole, 'Kitchen');
  assert.equal(passRes.data.pin, undefined, 'PIN must never leak into response payload');
  assert.equal(passRes.data.pin_hash, undefined, 'PIN hash must never leak into response payload');

  // 34.7 5-attempt PIN lockout invariant (DEC-044)
  // Register a temporary test staff member to verify 5-attempt lockout without affecting Chef Suresh
  const lockoutStaffId = 'k2222222-2222-2222-2222-222222222222';
  mockStore.staffMembers.set(lockoutStaffId, {
    id: lockoutStaffId,
    outlet_id: FIXTURE_OUTLETS[0].id,
    name: 'Test Kitchen Cook',
    role: 'Kitchen',
    pin: '7777',
  });

  for (let i = 1; i <= 4; i++) {
    const wrongRes = await mockFetch('/staff/v1/kds/verify-operator', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ staffUserId: lockoutStaffId, pin: '0000' }),
    });
    assert.equal(wrongRes.status, 401);
    assert.equal(wrongRes.data.error.details.attemptsRemaining, 5 - i);
  }

  // 5th failed attempt triggers 429 lockout
  const lockRes = await mockFetch('/staff/v1/kds/verify-operator', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ staffUserId: lockoutStaffId, pin: '0000' }),
  });
  assert.equal(lockRes.status, 429);
  assert.equal(lockRes.data.error.code, 'operator_pin_locked');
  assert.ok(lockRes.data.error.details.lockedUntil);

  // Subsequent attempt (even with correct PIN) is blocked by lockout
  const blockedRes = await mockFetch('/staff/v1/kds/verify-operator', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ staffUserId: lockoutStaffId, pin: '7777' }),
  });
  assert.equal(blockedRes.status, 429);
  assert.equal(blockedRes.data.error.code, 'operator_pin_locked');
});

test('35. KDS Rush toggle, item bump, and expediter handover derive order completion', async () => {
  const orderRes = await mockFetch('/customer/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `idem-kds-flow-${Date.now()}`,
      Authorization: `Bearer ${validGuestToken}`,
    },
    body: JSON.stringify({
      customer_notes: 'KDS flow order',
      items: [{ item_id: 'item-paneer-tikka', quantity: 1 }],
    }),
  });
  const orderId = orderRes.data.id;
  await mockFetch(`/staff/v1/orders/${orderId}/accept`, {
    method: 'POST',
    headers: {
      'Idempotency-Key': `idem-acc-${Date.now()}`,
      Authorization: 'Bearer mock-staff-token',
    },
  });

  const ticketsRes = await mockFetch(`/staff/v1/outlets/${FIXTURE_OUTLETS[0].id}/kds/tickets`);
  const ticket = ticketsRes.data.tickets.find((t) => t.orderId === orderId && t.stationCode === 'GRILL');
  assert.ok(ticket);
  const itemId = ticket.items[0].id;

  // Toggle Rush
  const rushRes = await mockFetch(`/staff/v1/outlets/${FIXTURE_OUTLETS[0].id}/kds/tickets/${ticket.id}/rush`, {
    method: 'POST',
  });
  assert.equal(rushRes.status, 200);
  assert.equal(rushRes.data.ticket.isRush, true);

  // Bump item to Preparing
  const bumpPrep = await mockFetch(`/staff/v1/outlets/${FIXTURE_OUTLETS[0].id}/kds/tickets/${ticket.id}/items/${itemId}/bump`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ toStatus: 'Preparing' }),
  });
  assert.equal(bumpPrep.status, 200);
  const updatedItem1 = bumpPrep.data.ticket.items.find((i) => i.id === itemId);
  assert.equal(updatedItem1.status, 'Preparing');

  // Verify order status moved to Preparing
  const orderCheck1 = await mockFetch(`/customer/v1/orders/${orderId}`, {
    headers: { 'x-tracking-token': mockStore.orders.get(orderId).tracking_token },
  });
  const status1 = orderCheck1.data.order ? orderCheck1.data.order.status : orderCheck1.data.status;
  assert.equal(status1, 'Preparing');

  // Bump item to Ready
  const bumpReady = await mockFetch(`/staff/v1/outlets/${FIXTURE_OUTLETS[0].id}/kds/tickets/${ticket.id}/items/${itemId}/bump`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ toStatus: 'Ready' }),
  });
  assert.equal(bumpReady.status, 200);
  const updatedItem2 = bumpReady.data.ticket.items.find((i) => i.id === itemId);
  assert.equal(updatedItem2.status, 'Ready');

  // Handover whole ticket
  const handoverRes = await mockFetch(`/staff/v1/outlets/${FIXTURE_OUTLETS[0].id}/kds/tickets/${ticket.id}/handover`, {
    method: 'POST',
  });
  assert.equal(handoverRes.status, 200);
  assert.equal(handoverRes.data.ticket.status, 'HandedOver');

  // Verify derived order completion!
  const orderCheck2 = await mockFetch(`/customer/v1/orders/${orderId}`, {
    headers: { 'x-tracking-token': mockStore.orders.get(orderId).tracking_token },
  });
  const status2 = orderCheck2.data.order ? orderCheck2.data.order.status : orderCheck2.data.status;
  assert.equal(status2, 'Completed');
});

test('36. Station event polling returns monotonic events since sequence cursor', async () => {
  const grillStationId = '44444444-4444-4444-4444-444444444401';
  const pollRes = await mockFetch(`/staff/v1/outlets/${FIXTURE_OUTLETS[0].id}/kds/stations/${grillStationId}/poll?since_sequence=0`);
  assert.equal(pollRes.status, 200);
  assert.ok(Array.isArray(pollRes.data.events));
  assert.ok(pollRes.data.events.length > 0);
  assert.ok(parseInt(pollRes.data.latestSequence, 10) >= pollRes.data.events.length);
});

test('37. Item cancellation logs culinary waste record and maintains quantity conservation', async () => {
  const orderRes = await mockFetch('/customer/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `idem-cancel-waste-${Date.now()}`,
      Authorization: `Bearer ${validGuestToken}`,
    },
    body: JSON.stringify({
      customer_notes: 'Waste test order',
      items: [{ item_id: 'item-paneer-tikka', quantity: 2 }],
    }),
  });
  const orderId = orderRes.data.id;
  await mockFetch(`/staff/v1/orders/${orderId}/accept`, {
    method: 'POST',
    headers: {
      'Idempotency-Key': `idem-acc-waste-${Date.now()}`,
      Authorization: 'Bearer mock-staff-token',
    },
  });

  const ticketsRes = await mockFetch(`/staff/v1/outlets/${FIXTURE_OUTLETS[0].id}/kds/tickets`);
  const ticket = ticketsRes.data.tickets.find((t) => t.orderId === orderId && t.stationCode === 'GRILL');
  assert.ok(ticket);
  const itemId = ticket.items[0].id;

  const cancelRes = await mockFetch(`/staff/v1/outlets/${FIXTURE_OUTLETS[0].id}/kds/tickets/${ticket.id}/items/${itemId}/cancel`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      cancelQuantity: 1,
      wasteReasonCode: 'OVERCOOKED',
      supervisorStaffId: 's1111111-1111-1111-1111-111111111111',
    }),
  });
  assert.equal(cancelRes.status, 200);
  const cancelledItem = cancelRes.data.ticket.items.find((i) => i.id === itemId);
  assert.equal(cancelledItem.cancelledQuantity, 1);
  assert.equal(cancelledItem.awaitingFulfillmentQuantity, 1);

  // Quantity conservation invariant: ordered = awaiting + handedOver + cancelled
  assert.equal(cancelledItem.orderedQuantity, cancelledItem.awaitingFulfillmentQuantity + cancelledItem.handedOverQuantity + cancelledItem.cancelledQuantity);
  assert.equal(cancelRes.data.wasteRecord.wasteReasonCode, 'OVERCOOKED');
});

test('38. Deterministic demonstration order #003 and kitchen ticket routing invariants (Task 1.3 Phase 1F)', async () => {
  // Reset store to verify fresh initialization state
  mockStore.reset();

  // 38.1 Demo order exists after fresh mock-store initialization
  const demoOrder = mockStore.orders.get('ord-demo-released-03');
  assert.ok(demoOrder, 'ord-demo-released-03 must exist after fresh store initialization');

  // 38.2 Demo order ID and daily number are correct
  assert.equal(demoOrder.id, 'ord-demo-released-03');
  assert.equal(demoOrder.daily_order_number, '#003');
  assert.equal(demoOrder.status, 'Released');

  // 38.3 Total ₹260 represented as 26000 integer paise
  assert.equal(demoOrder.subtotal_paise, 26000);
  assert.equal(demoOrder.tax_paise, 0);
  assert.equal(demoOrder.total_paise, 26000);

  // 38.4 Payment is fully settled
  assert.equal(demoOrder.total_received_paise, 26000);
  assert.equal(demoOrder.remaining_balance_paise, 0);
  assert.equal(demoOrder.needs_manager_resolution, false);
  const paymentIntent = mockStore.paymentIntents.get('ord-demo-released-03');
  assert.ok(paymentIntent, 'Payment intent must exist for released demo order');
  assert.equal(paymentIntent.status, 'Succeeded');
  assert.equal(paymentIntent.amount_received_paise, 26000);

  // 38.5 & 38.6 Station routing: Hara Bhara Kebab -> GRILL, Masala Chai -> BAR
  const tickets = Array.from(mockStore.kitchenTickets.values()).filter((t) => t.orderId === 'ord-demo-released-03');
  assert.equal(tickets.length, 3, 'Expected 3 tickets: GRILL line, BAR line, and EXPD pass');

  const grillTicket = tickets.find((t) => t.stationCode === 'GRILL');
  assert.ok(grillTicket, 'GRILL line ticket must exist');
  assert.equal(grillTicket.dailyOrderNumber, '#003');
  assert.equal(grillTicket.items.length, 1);
  assert.equal(grillTicket.items[0].itemName, 'Hara Bhara Kebab');

  const barTicket = tickets.find((t) => t.stationCode === 'BAR');
  assert.ok(barTicket, 'BAR line ticket must exist');
  assert.equal(barTicket.dailyOrderNumber, '#003');
  assert.equal(barTicket.items.length, 1);
  assert.equal(barTicket.items[0].itemName, 'Masala Chai');

  const expTicket = tickets.find((t) => t.stationCode === 'EXPD');
  assert.ok(expTicket, 'Expediter central pass ticket must exist');
  assert.equal(expTicket.items.length, 2);

  // 38.7 & 38.8 Ticket quantities and quantity conservation
  for (const t of [grillTicket, barTicket]) {
    assert.equal(t.status, 'New');
    const item = t.items[0];
    assert.equal(item.orderedQuantity, 1);
    assert.equal(item.awaitingFulfillmentQuantity, 1);
    assert.equal(item.preparedQuantity, 0);
    assert.equal(item.handedOverQuantity, 0);
    assert.equal(item.cancelledQuantity, 0);
    assert.equal(item.orderedQuantity, item.awaitingFulfillmentQuantity + item.preparedQuantity + item.handedOverQuantity + item.cancelledQuantity);
  }

  // 38.9 Ticket event sequences are initialized correctly
  const grillPoll = await mockFetch(`/staff/v1/outlets/${FIXTURE_OUTLETS[0].id}/kds/stations/${grillTicket.stationId}/poll?since_sequence=0`);
  assert.equal(grillPoll.status, 200);
  assert.ok(grillPoll.data.events.length >= 1, 'At least 1 ticket created event exists');
  assert.equal(grillPoll.data.events[0].eventType, 'TICKET_CREATED');

  // 38.10 Staff All Orders returns demo order
  const allOrdersRes = await mockFetch('/staff/v1/orders');
  assert.equal(allOrdersRes.status, 200);
  const foundInAll = allOrdersRes.data.orders.find((o) => o.id === 'ord-demo-released-03');
  assert.ok(foundInAll, 'Demo order #003 must be present in staff orders list');
  assert.equal(foundInAll.dailyOrderNumber, '#003');
  assert.equal(foundInAll.status, 'Released');

  // 38.11 In Kitchen filter returns demo order
  const releasedRes = await mockFetch('/staff/v1/orders?status=Released');
  assert.equal(releasedRes.status, 200);
  const foundInReleased = releasedRes.data.orders.find((o) => o.id === 'ord-demo-released-03');
  assert.ok(foundInReleased, 'Demo order #003 must match status=Released filter');

  // 38.12 Pending Acceptance filter excludes released order
  const pendingRes = await mockFetch('/staff/v1/orders?status=AwaitingStaffAcceptance');
  assert.equal(pendingRes.status, 200);
  const foundInPending = pendingRes.data.orders.find((o) => o.id === 'ord-demo-released-03');
  assert.equal(foundInPending, undefined, 'Demo order #003 must NOT appear in AwaitingStaffAcceptance');

  // 38.13 Customer tracking returns released order
  const trackRes = await mockFetch('/customer/v1/orders/ord-demo-released-03', {
    headers: { 'x-tracking-token': 'track-demo-released-03' },
  });
  assert.equal(trackRes.status, 200);
  const trackOrder = trackRes.data.order || trackRes.data;
  assert.equal(trackOrder.id, 'ord-demo-released-03');
  assert.equal(trackOrder.status, 'Released');
  assert.equal(trackOrder.daily_order_number, '#003');

  // 38.14 A new released order receives #004
  const nextNum = mockStore.nextDailyOrderNumber();
  assert.equal(nextNum, '#004', 'Next daily order number must be #004');
  const nextNum2 = mockStore.nextDailyOrderNumber();
  assert.equal(nextNum2, '#005', 'Subsequent order number must be #005');

  // 38.15 Repeated reset does not create duplicate tickets or orders
  mockStore.reset();
  mockStore.reset();
  assert.equal(mockStore.orders.size, 3, 'Exactly 3 orders in store after repeated resets');
  assert.equal(mockStore.kitchenTickets.size, 3, 'Exactly 3 tickets in store after repeated resets');
  assert.equal(mockStore.nextDailyOrderNumber(), '#004', 'Daily sequence resets cleanly to #004');
});

// ── 39. Standard Dine-In Staff Acceptance Gate & Pay-First Invariants ────────
test('39. Standard Dine-In Staff Acceptance Gate & Separation Invariants (Task Section 6)', async () => {
  // Resolve fresh guest session token following any previous mockStore.reset()
  const qrBoot = await mockFetch('/customer/v1/qr/demo-table-04');
  assert.equal(qrBoot.status, 200);
  const guestToken = qrBoot.data.guest_session_token;
  assert.ok(guestToken);

  // 39.1 Standard unpaid order appears in Pending Acceptance (Req 1)
  const orderRes1 = await mockFetch('/customer/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `idem-std-gate-01-${Date.now()}`,
      Authorization: `Bearer ${guestToken}`,
    },
    body: JSON.stringify({
      customer_notes: 'Standard dine-in gate test 1',
      items: [{ item_id: 'item-paneer-tikka', quantity: 1 }], // 28000 paise
    }),
  });
  assert.equal(orderRes1.status, 201);
  const ord1Id = orderRes1.data.id;
  assert.equal(orderRes1.data.status, 'AwaitingStaffAcceptance');

  // Verify in staff orders under AwaitingStaffAcceptance
  const staffInbox1 = await mockFetch(`/staff/v1/orders?outlet_id=${FIXTURE_OUTLETS[0].id}&status=AwaitingStaffAcceptance`, {
    headers: { Authorization: 'Bearer mock-staff-token' },
  });
  assert.equal(staffInbox1.status, 200);
  const found1 = staffInbox1.data.orders.find((o) => o.id === ord1Id);
  assert.ok(found1, 'Standard unpaid order must appear under Pending Acceptance');
  assert.equal(found1.status, 'AwaitingStaffAcceptance');
  assert.equal(found1.paymentStatus, 'Pending Payment');
  assert.equal(found1.totalReceivedPaise, 0);

  // 39.2 Standard paid order remains in Pending Acceptance (Req 2)
  const simPayRes = await mockFetch(`/mock/orders/${ord1Id}/simulate-payment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ outcome: 'success' }),
  });
  assert.equal(simPayRes.status, 200);
  const paidOrder = simPayRes.data.order;
  assert.equal(paidOrder.total_received_paise, 28000);
  assert.equal(paidOrder.remaining_balance_paise, 0);
  assert.equal(paidOrder.status, 'AwaitingStaffAcceptance', 'Standard order MUST NOT automatically release upon payment!');
  assert.equal(paidOrder.daily_order_number, null, 'Daily order number must remain null before staff acceptance');

  const staffInboxPaid = await mockFetch(`/staff/v1/orders?outlet_id=${FIXTURE_OUTLETS[0].id}&status=AwaitingStaffAcceptance`, {
    headers: { Authorization: 'Bearer mock-staff-token' },
  });
  const foundPaid = staffInboxPaid.data.orders.find((o) => o.id === ord1Id);
  assert.ok(foundPaid, 'Paid standard order must still appear in Pending Acceptance');
  assert.equal(foundPaid.status, 'AwaitingStaffAcceptance');
  assert.equal(foundPaid.paymentStatus, 'Paid in Full');
  assert.equal(foundPaid.totalReceivedPaise, 28000);

  // 39.3 Standard paid order does not generate kitchen tickets before acceptance (Req 3)
  const kdsTicketsBefore = await mockFetch(`/staff/v1/outlets/${FIXTURE_OUTLETS[0].id}/kds/tickets`);
  assert.equal(kdsTicketsBefore.status, 200);
  const matchingTicketsBefore = kdsTicketsBefore.data.tickets.filter((t) => t.orderId === ord1Id);
  assert.equal(matchingTicketsBefore.length, 0, 'Zero kitchen tickets may be generated before staff acceptance');

  // 39.4 Authorized staff acceptance releases a paid standard order (Req 4)
  const acceptPaidRes = await mockFetch(`/staff/v1/orders/${ord1Id}/accept`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `idem-accept-paid-${Date.now()}`,
      Authorization: 'Bearer mock-staff-token',
    },
    body: JSON.stringify({ estimated_prep_minutes: 15 }),
  });
  assert.equal(acceptPaidRes.status, 200);
  assert.equal(acceptPaidRes.data.order.status, 'Released');
  assert.ok(acceptPaidRes.data.order.dailyOrderNumber.startsWith('#'));
  assert.equal(acceptPaidRes.data.order.paymentStatus, 'Paid in Full');
  assert.equal(acceptPaidRes.data.session.status, 'Open');

  // Kitchen tickets are now generated
  const kdsTicketsAfterPaid = await mockFetch(`/staff/v1/outlets/${FIXTURE_OUTLETS[0].id}/kds/tickets`);
  const matchingTicketsAfterPaid = kdsTicketsAfterPaid.data.tickets.filter((t) => t.orderId === ord1Id);
  assert.ok(matchingTicketsAfterPaid.length > 0, 'Kitchen tickets must be generated upon staff acceptance');

  // 39.5 Authorized staff acceptance releases an eligible unpaid standard order (Req 5)
  const orderRes2 = await mockFetch('/customer/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `idem-std-gate-02-${Date.now()}`,
      Authorization: `Bearer ${guestToken}`,
    },
    body: JSON.stringify({
      customer_notes: 'Standard dine-in gate test 2 unpaid',
      items: [{ item_id: 'item-masala-chai', quantity: 2 }], // 8000 paise
    }),
  });
  assert.equal(orderRes2.status, 201);
  const ord2Id = orderRes2.data.id;

  const acceptUnpaidRes = await mockFetch(`/staff/v1/orders/${ord2Id}/accept`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `idem-accept-unpaid-${Date.now()}`,
      Authorization: 'Bearer mock-staff-token',
    },
    body: JSON.stringify({ estimated_prep_minutes: 10 }),
  });
  assert.equal(acceptUnpaidRes.status, 200);
  assert.equal(acceptUnpaidRes.data.order.status, 'Released');
  assert.equal(acceptUnpaidRes.data.order.paymentStatus, 'Pending Payment');
  assert.equal(acceptUnpaidRes.data.order.totalReceivedPaise, 0);

  // 39.6 Repeated acceptance is idempotent (Req 6)
  const replayAcceptRes = await mockFetch(`/staff/v1/orders/${ord2Id}/accept`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `idem-accept-unpaid-${Date.now()}`,
      Authorization: 'Bearer mock-staff-token',
    },
  });
  assert.equal(replayAcceptRes.status, 200);
  assert.equal(replayAcceptRes.data.order.id, ord2Id);
  assert.equal(replayAcceptRes.data.order.dailyOrderNumber, acceptUnpaidRes.data.order.dailyOrderNumber);

  // 39.7 Unauthorized acceptance is rejected (Req 7)
  const orderRes3 = await mockFetch('/customer/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `idem-std-gate-03-${Date.now()}`,
      Authorization: `Bearer ${guestToken}`,
    },
    body: JSON.stringify({
      items: [{ item_id: 'item-hara-bhara', quantity: 1 }],
    }),
  });
  assert.equal(orderRes3.status, 201);
  const ord3Id = orderRes3.data.id;

  // Missing Authorization
  const noAuthRes = await mockFetch(`/staff/v1/orders/${ord3Id}/accept`, {
    method: 'POST',
  });
  assert.equal(noAuthRes.status, 401);
  assert.equal(noAuthRes.data.error.code, 'unauthorized');

  // Invalid Token
  const badAuthRes = await mockFetch(`/staff/v1/orders/${ord3Id}/accept`, {
    method: 'POST',
    headers: { Authorization: 'Bearer invalid-token' },
  });
  assert.equal(badAuthRes.status, 401);

  // Cross-outlet authorization rejection
  const crossOutletRes = await mockFetch(`/staff/v1/orders/${ord3Id}/accept`, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer mock-staff-token',
      'x-outlet-id': '00000000-0000-0000-0000-000000000999',
    },
  });
  assert.equal(crossOutletRes.status, 403);
  assert.equal(crossOutletRes.data.error.code, 'outlet_access_denied');

  // 39.8 Rejected orders do not generate kitchen tickets (Req 8)
  const rejectRes = await mockFetch(`/staff/v1/orders/${ord3Id}/cancel`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer mock-staff-token',
    },
    body: JSON.stringify({ reason: 'Kitchen Capacity' }),
  });
  assert.equal(rejectRes.status, 200);
  assert.equal(rejectRes.data.status, 'Cancelled');

  const kdsAfterReject = await mockFetch(`/staff/v1/outlets/${FIXTURE_OUTLETS[0].id}/kds/tickets`);
  const ticketsForCancelled = kdsAfterReject.data.tickets.filter((t) => t.orderId === ord3Id);
  assert.equal(ticketsForCancelled.length, 0, 'Cancelled order must have zero active tickets');

  // Cannot accept terminal order
  const terminalAcceptRes = await mockFetch(`/staff/v1/orders/${ord3Id}/accept`, {
    method: 'POST',
    headers: { Authorization: 'Bearer mock-staff-token' },
  });
  assert.equal(terminalAcceptRes.status, 409);
  assert.equal(terminalAcceptRes.data.error.code, 'order_already_terminal');

  // 39.9 Pay-first successful payment preserves automatic release (Req 9)
  const pfOrderRes = await mockFetch('/customer/v1/orders/pay-first', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `idem-pf-gate-${Date.now()}`,
    },
    body: JSON.stringify({
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      context_id: FIXTURE_SERVICE_CONTEXTS[0].id,
      items: [{ item_id: 'item-masala-chai', quantity: 1 }], // 4000 paise
    }),
  });
  assert.equal(pfOrderRes.status, 201);
  const pfOrderId = pfOrderRes.data.id;
  assert.equal(pfOrderRes.data.status, 'AwaitingPayment');

  // Pay-first payment simulation -> automatic release
  const pfPayRes = await mockFetch(`/mock/orders/${pfOrderId}/simulate-payment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ outcome: 'success' }),
  });
  assert.equal(pfPayRes.status, 200);
  assert.equal(pfPayRes.data.order.status, 'Released', 'Pay-first order must automatically release upon successful payment');
  assert.ok(pfPayRes.data.order.daily_order_number.startsWith('#'));

  // 39.10 Pay-first and standard dine-in workflows cannot accidentally cross (Req 10)
  const pfCrossOrderRes = await mockFetch('/customer/v1/orders/pay-first', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `idem-pf-cross-${Date.now()}`,
    },
    body: JSON.stringify({
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      context_id: FIXTURE_SERVICE_CONTEXTS[0].id,
      items: [{ item_id: 'item-paneer-tikka', quantity: 1 }],
    }),
  });
  const pfCrossId = pfCrossOrderRes.data.id;

  // Staff attempts to accept pay-first order before payment
  const crossAcceptRes = await mockFetch(`/staff/v1/orders/${pfCrossId}/accept`, {
    method: 'POST',
    headers: { Authorization: 'Bearer mock-staff-token' },
  });
  assert.equal(crossAcceptRes.status, 409);
  assert.equal(crossAcceptRes.data.error.code, 'order_not_in_acceptance_state');
  assert.ok(crossAcceptRes.data.error.message.includes('AwaitingPayment'));

  // 39.11 Customer tracking reflects correct pre-acceptance and post-acceptance states (Req 11)
  const preTrackRes = await mockFetch(`/customer/v1/orders/${ord2Id}`, {
    headers: { 'x-tracking-token': orderRes2.data.tracking_token },
  });
  assert.equal(preTrackRes.status, 200);
  assert.equal(preTrackRes.data.order.status, 'Released'); // ord2Id was accepted in 39.5

  // 39.12 Financial and integer paise invariants (Req 12)
  assert.ok(Number.isInteger(acceptPaidRes.data.order.subtotalPaise));
  assert.ok(Number.isInteger(acceptPaidRes.data.order.totalPaise));
  assert.ok(Number.isInteger(acceptPaidRes.data.order.totalReceivedPaise));
  assert.ok(Number.isInteger(acceptPaidRes.data.order.remainingBalancePaise));
});

// ── 40. Standard Dine-In Payment Acceptance Gate Regression (Task 1.3 Bug Fix)
test('40. Standard Dine-In Payment Acceptance Gate Regression & Concurrency Invariants', async () => {
  // Fresh guest session
  const qrBoot = await mockFetch('/customer/v1/qr/demo-table-04');
  assert.equal(qrBoot.status, 200);
  const guestToken = qrBoot.data.guest_session_token;

  // 1. Standard dine-in + successful full payment -> AwaitingStaffAcceptance
  const stdOrderRes = await mockFetch('/customer/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `idem-t40-std-${Date.now()}`,
      Authorization: `Bearer ${guestToken}`,
    },
    body: JSON.stringify({
      customer_notes: 'T40 Standard Dine-In Order',
      items: [
        { item_id: 'item-paneer-tikka', quantity: 1 }, // 28000
        { item_id: 'item-masala-chai', quantity: 1 },  // 4000
      ], // total = 32000 paise
    }),
  });
  assert.equal(stdOrderRes.status, 201);
  const stdOrderId = stdOrderRes.data.id;
  assert.equal(stdOrderRes.data.status, 'AwaitingStaffAcceptance');
  assert.equal(stdOrderRes.data.daily_order_number, null);

  // Simulate full payment success
  const paySuccessRes = await mockFetch(`/mock/orders/${stdOrderId}/simulate-payment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ outcome: 'success' }),
  });
  assert.equal(paySuccessRes.status, 200);
  assert.equal(paySuccessRes.data.order.type, 'StandardDineIn');
  assert.equal(paySuccessRes.data.order.status, 'AwaitingStaffAcceptance', 'Must remain in AwaitingStaffAcceptance!');
  assert.equal(paySuccessRes.data.order.total_received_paise, 32000);
  assert.equal(paySuccessRes.data.order.remaining_balance_paise, 0);
  assert.equal(paySuccessRes.data.order.daily_order_number, null);

  // 2. Standard dine-in + successful full payment -> zero KDS tickets
  const kdsTicketsRes = await mockFetch(`/staff/v1/outlets/${FIXTURE_OUTLETS[0].id}/kds/tickets`);
  assert.equal(kdsTicketsRes.status, 200);
  const ticketsForStdOrder = kdsTicketsRes.data.tickets.filter((t) => t.orderId === stdOrderId);
  assert.equal(ticketsForStdOrder.length, 0, 'Zero KDS tickets must exist for paid standard dine-in order before staff acceptance');

  // 3. Standard dine-in + successful payment -> no premature kitchen-release event
  for (const station of mockStore.kitchenStations.values()) {
    const pollRes = await mockFetch(`/staff/v1/outlets/${FIXTURE_OUTLETS[0].id}/kds/stations/${station.id}/poll?since_seq=0`);
    assert.equal(pollRes.status, 200);
    const stationEventsForOrder = pollRes.data.events.filter((ev) => ev.payload?.orderId === stdOrderId);
    assert.equal(stationEventsForOrder.length, 0, `Zero events should exist on station ${station.station_code} for pre-acceptance order`);
  }

  // 4. Authorized staff acceptance -> Released and tickets generated exactly once
  const acceptRes = await mockFetch(`/staff/v1/orders/${stdOrderId}/accept`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `idem-t40-accept-${Date.now()}`,
      Authorization: 'Bearer mock-staff-token',
    },
    body: JSON.stringify({ estimated_prep_minutes: 20 }),
  });
  assert.equal(acceptRes.status, 200);
  assert.equal(acceptRes.data.order.status, 'Released');
  assert.ok(acceptRes.data.order.dailyOrderNumber.startsWith('#'));
  assert.equal(acceptRes.data.order.totalReceivedPaise, 32000);
  assert.equal(acceptRes.data.order.remainingBalancePaise, 0);
  assert.equal(acceptRes.data.order.paymentStatus, 'Paid in Full');

  // Verify tickets generated after acceptance
  const kdsAfterAccept = await mockFetch(`/staff/v1/outlets/${FIXTURE_OUTLETS[0].id}/kds/tickets`);
  const ticketsAfterAccept = kdsAfterAccept.data.tickets.filter((t) => t.orderId === stdOrderId);
  assert.equal(ticketsAfterAccept.length, 3, 'GRILL, BAR, and EXPD tickets must be generated upon staff acceptance');

  // Repeated acceptance returns 200 idempotently without duplicating tickets
  const repeatAccept = await mockFetch(`/staff/v1/orders/${stdOrderId}/accept`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `idem-t40-accept-${Date.now()}`,
      Authorization: 'Bearer mock-staff-token',
    },
  });
  assert.equal(repeatAccept.status, 200);
  const kdsAfterRepeat = await mockFetch(`/staff/v1/outlets/${FIXTURE_OUTLETS[0].id}/kds/tickets`);
  const ticketsAfterRepeat = kdsAfterRepeat.data.tickets.filter((t) => t.orderId === stdOrderId);
  assert.equal(ticketsAfterRepeat.length, 3, 'Repeated acceptance must not duplicate tickets');

  // 5. Repeated payment simulation does not release the order or duplicate payment records/tickets
  const secondStdOrderRes = await mockFetch('/customer/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `idem-t40-std-rep-${Date.now()}`,
      Authorization: `Bearer ${guestToken}`,
    },
    body: JSON.stringify({
      customer_notes: 'T40 Repeat Payment Simulation Test',
      items: [{ item_id: 'item-masala-chai', quantity: 1 }], // 4000
    }),
  });
  const secondStdId = secondStdOrderRes.data.id;
  const pay1Res = await mockFetch(`/mock/orders/${secondStdId}/simulate-payment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ outcome: 'success' }),
  });
  assert.equal(pay1Res.status, 200);
  assert.equal(pay1Res.data.order.status, 'AwaitingStaffAcceptance');

  // Repeated payment simulation -> rejected with 409 order_already_paid
  const repeatPayRes = await mockFetch(`/mock/orders/${secondStdId}/simulate-payment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ outcome: 'success' }),
  });
  assert.equal(repeatPayRes.status, 409);
  assert.equal(repeatPayRes.data.error.code, 'order_already_paid');

  // Order status must still be AwaitingStaffAcceptance, zero tickets
  const kdsSecondOrder = await mockFetch(`/staff/v1/outlets/${FIXTURE_OUTLETS[0].id}/kds/tickets`);
  const secondOrderTickets = kdsSecondOrder.data.tickets.filter((t) => t.orderId === secondStdId);
  assert.equal(secondOrderTickets.length, 0, 'No tickets may be generated by repeated payment attempts');

  // 6. Pay-first + successful payment -> still automatically releases and generates tickets
  const pfOrderRes = await mockFetch('/customer/v1/orders/pay-first', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `idem-t40-pf-${Date.now()}`,
    },
    body: JSON.stringify({
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      context_id: FIXTURE_SERVICE_CONTEXTS[0].id,
      items: [{ item_id: 'item-paneer-tikka', quantity: 1 }],
    }),
  });
  assert.equal(pfOrderRes.status, 201);
  const pfId = pfOrderRes.data.id;
  assert.equal(pfOrderRes.data.status, 'AwaitingPayment');

  const pfPayRes = await mockFetch(`/mock/orders/${pfId}/simulate-payment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ outcome: 'success' }),
  });
  assert.equal(pfPayRes.status, 200);
  assert.equal(pfPayRes.data.order.status, 'Released');
  assert.ok(pfPayRes.data.order.daily_order_number.startsWith('#'));

  const kdsPfTickets = await mockFetch(`/staff/v1/outlets/${FIXTURE_OUTLETS[0].id}/kds/tickets`);
  const pfMatchingTickets = kdsPfTickets.data.tickets.filter((t) => t.orderId === pfId);
  assert.ok(pfMatchingTickets.length > 0, 'Pay-first must automatically generate tickets upon successful payment');

  // 7. Failed payment does not release either order type
  // 7a. Standard Dine-In + failed payment
  const failStdRes = await mockFetch('/customer/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `idem-t40-fail-std-${Date.now()}`,
      Authorization: `Bearer ${guestToken}`,
    },
    body: JSON.stringify({
      customer_notes: 'Failed payment test standard',
      items: [{ item_id: 'item-masala-chai', quantity: 1 }],
    }),
  });
  const failStdId = failStdRes.data.id;
  const simFailStdRes = await mockFetch(`/mock/orders/${failStdId}/simulate-payment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ outcome: 'failed' }),
  });
  assert.equal(simFailStdRes.status, 200);
  assert.equal(simFailStdRes.data.order.status, 'AwaitingStaffAcceptance', 'Standard order must not release on failed payment');
  assert.equal(simFailStdRes.data.order.total_received_paise, 0);

  const kdsFailStd = await mockFetch(`/staff/v1/outlets/${FIXTURE_OUTLETS[0].id}/kds/tickets`);
  assert.equal(kdsFailStd.data.tickets.filter((t) => t.orderId === failStdId).length, 0);

  // 7b. Pay-First + failed payment
  const failPfRes = await mockFetch('/customer/v1/orders/pay-first', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `idem-t40-fail-pf-${Date.now()}`,
    },
    body: JSON.stringify({
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      context_id: FIXTURE_SERVICE_CONTEXTS[0].id,
      items: [{ item_id: 'item-masala-chai', quantity: 1 }],
    }),
  });
  const failPfId = failPfRes.data.id;
  const simFailPfRes = await mockFetch(`/mock/orders/${failPfId}/simulate-payment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ outcome: 'failed' }),
  });
  assert.equal(simFailPfRes.status, 200);
  assert.equal(simFailPfRes.data.order.status, 'Cancelled', 'Pay-first order cancels on failed payment');
  assert.notEqual(simFailPfRes.data.order.status, 'Released', 'Pay-first order must not release on failed payment');

  const kdsFailPf = await mockFetch(`/staff/v1/outlets/${FIXTURE_OUTLETS[0].id}/kds/tickets`);
  assert.equal(kdsFailPf.data.tickets.filter((t) => t.orderId === failPfId).length, 0);

  // 8. Verification of exact acceptance criterion scenario (ord-3f486e1a-5864-476c-957f-48187dea9f81)
  const qaOrderRes = await mockFetch('/customer/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `idem-t40-qa-exact-${Date.now()}`,
      Authorization: `Bearer ${guestToken}`,
    },
    body: JSON.stringify({
      customer_notes: 'Manual QA - paid standard dine-in',
      items: [
        { item_id: 'item-paneer-tikka', quantity: 1 }, // 28000
        { item_id: 'item-masala-chai', quantity: 1 },  // 4000
      ], // total = 32000
    }),
  });
  assert.equal(qaOrderRes.status, 201);
  const qaOrderId = qaOrderRes.data.id;

  const qaSimRes = await mockFetch(`/mock/orders/${qaOrderId}/simulate-payment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ outcome: 'success' }),
  });
  assert.equal(qaSimRes.status, 200);
  assert.equal(qaSimRes.data.order.type, 'StandardDineIn');
  assert.equal(qaSimRes.data.order.status, 'AwaitingStaffAcceptance');
  assert.equal(qaSimRes.data.order.total_received_paise, 32000);
  assert.equal(qaSimRes.data.order.remaining_balance_paise, 0);
  assert.equal(qaSimRes.data.order.daily_order_number, null);

  const kdsTicketsQa = Array.from(mockStore.kitchenTickets.values()).filter((t) => t.orderId === qaOrderId);
  assert.equal(kdsTicketsQa.length, 0, 'QA standard dine-in order must have zero kitchen tickets until staff acceptance');
});

// ── 41. Local Mock State Persistence & Restart Parity Invariants ────────────
test('41. Local Mock State Persistence & Restart Parity Invariants', async () => {
  const testStateFile = path.resolve(process.cwd(), '.cache/dev-mock-state/test-mock-state.json');
  if (fs.existsSync(testStateFile)) {
    fs.unlinkSync(testStateFile);
  }

  // 1. Instantiate test store with persistence enabled
  const store1 = new MockDataStore({
    enablePersistence: true,
    persistFilePath: testStateFile,
  });
  seedLiveDemoOrders(store1, false);

  // 2. Simulate standard dine-in payment and progress order #005 through acceptance, prep, ready, handover
  const order05Id = 'ord-3f486e1a-5864-476c-957f-48187dea9f81';
  const order05 = store1.orders.get(order05Id);
  assert.ok(order05);
  assert.equal(order05.status, 'AwaitingStaffAcceptance');

  // Accept order -> Released, allocate #005, generate tickets
  order05.status = 'Released';
  order05.daily_order_number = store1.nextDailyOrderNumber();
  assert.equal(order05.daily_order_number, '#005');
  order05.released_at = new Date().toISOString();
  order05.bill_id = `bill-${order05.id}`;
  order05.session_id = `sess-${order05.service_context_id}`;
  generateMockKitchenTicketsForOrder(order05, store1);

  const tickets = Array.from(store1.kitchenTickets.values()).filter((t) => t.orderId === order05Id);
  assert.equal(tickets.length, 3, 'Must have GRILL, BAR, and EXPD tickets');

  // Progress items to Ready
  for (const t of tickets) {
    t.status = 'Ready';
    for (const item of t.items) {
      item.status = 'Ready';
      item.preparedQuantity = item.orderedQuantity;
    }
  }
  deriveOrderCompletionAtomic(order05Id, store1);
  assert.equal(order05.status, 'Ready');

  // Complete Handover at Expediter station
  for (const t of tickets) {
    t.status = 'Completed';
    t.handedOverAt = new Date().toISOString();
    for (const item of t.items) {
      item.status = 'HandedOver';
      item.handedOverQuantity = item.orderedQuantity;
      item.awaitingFulfillmentQuantity = 0;
    }
  }
  deriveOrderCompletionAtomic(order05Id, store1);
  assert.equal(order05.status, 'Completed');

  // 3. Save state to disk
  store1.saveToDisk();
  assert.ok(fs.existsSync(testStateFile), 'State file must be written to disk');

  // 4. Simulate server restart: create a new fresh store instance and load state
  const store2 = new MockDataStore({
    enablePersistence: true,
    persistFilePath: testStateFile,
  });
  const loaded = store2.loadFromDisk();
  assert.equal(loaded, true, 'Disk state must load successfully');

  // 5. Run idempotent seeding on store2 (simulating startMockServer)
  seedLiveDemoOrders(store2, false);

  // 6. Verify that order #005 was NOT reverted!
  const reloaded05 = store2.orders.get(order05Id);
  assert.ok(reloaded05);
  assert.equal(reloaded05.status, 'Completed', 'Order #005 must remain Completed across server restart');
  assert.equal(reloaded05.daily_order_number, '#005', 'Daily order number must remain #005');
  assert.equal(reloaded05.total_received_paise, 32000);
  assert.equal(reloaded05.remaining_balance_paise, 0);

  // Tickets must be preserved
  const reloadedTickets = Array.from(store2.kitchenTickets.values()).filter((t) => t.orderId === order05Id);
  assert.equal(reloadedTickets.length, 3, 'All 3 tickets must be preserved across restart');
  assert.ok(reloadedTickets.every((t) => t.status === 'Completed' || t.status === 'HandedOver'));

  // Sequence must not be rewound to 5
  assert.ok(store2.dailyOrderSeq >= 6, 'dailyOrderSeq must be at least 6 so next order gets #006');
  assert.equal(store2.nextDailyOrderNumber(), '#006', 'Next order must receive #006, not #005');

  // 7. Deterministic initial fixtures (#001, #002, #003, #004) remain present and queryable
  assert.ok(store2.orders.has('ord-demo-payfirst-01'));
  assert.ok(store2.orders.has('ord-mock-01'));
  assert.ok(store2.orders.has('ord-demo-released-03'));
  assert.ok(store2.orders.has('ord-040d2594-16d7-4b66-9a16-a66ab8584a81'));

  // Clean up test file
  if (fs.existsSync(testStateFile)) {
    fs.unlinkSync(testStateFile);
  }
});

// ── 42–45. Task 1.4: Service Contexts & QR Token Administration (ADM-003, KG-03 Option C) ──

let t14ContextId = '';
let t14InitialToken = '';
let t14RotatedToken = '';

test('42. Admin Service Contexts API: List, create, duplicate rejection, and masked tokens (KG-03 Option C)', async () => {
  // 1. Create Table 15
  const createRes = await mockFetch('/staff/v1/admin/service-contexts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      outlet_id: FIXTURE_OUTLETS[0].id,
      label: 'Table 15',
      context_type: 'DineIn',
      uses_table_session: true,
    }),
  });
  assert.equal(createRes.status, 201);
  const createdCtx = createRes.data.service_context || createRes.data.context;
  assert.ok(createdCtx);
  assert.equal(createdCtx.label, 'Table 15');
  assert.equal(createdCtx.context_type, 'DineIn');
  assert.equal(createdCtx.context_generation, 1);
  assert.equal(createdCtx.is_active, true);
  assert.equal(createdCtx.has_active_qr, true);
  assert.equal(createdCtx.qr_token, null, 'POST response must mask qr_token (KG-03 Option C)');
  assert.equal(createdCtx.qr_url, null, 'POST response must mask qr_url');

  t14ContextId = createdCtx.id;

  // Recover raw token via dedicated single QR recovery endpoint
  const recoverInitial = await mockFetch(`/admin/v1/service-contexts/${t14ContextId}/qr`);
  assert.equal(recoverInitial.status, 200);
  assert.ok(recoverInitial.data.raw_token || recoverInitial.data.token);
  t14InitialToken = recoverInitial.data.raw_token || recoverInitial.data.token;
  assert.equal(t14InitialToken.length, 32, 'Must be 128-bit hex string');

  // 2. Duplicate rejection in same outlet (409)
  const dupRes = await mockFetch('/staff/v1/admin/service-contexts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      outlet_id: FIXTURE_OUTLETS[0].id,
      label: 'Table 15',
    }),
  });
  assert.equal(dupRes.status, 409);
  assert.equal(dupRes.data.error.code, 'duplicate_context_label');

  // 3. Ordinary list masks raw tokens (KG-03 Option C)
  const listRes = await mockFetch(`/staff/v1/admin/service-contexts?outlet_id=${FIXTURE_OUTLETS[0].id}`);
  assert.equal(listRes.status, 200);
  const list = listRes.data.service_contexts || listRes.data.contexts;
  const found = list.find((c) => c.id === t14ContextId);
  assert.ok(found);
  assert.equal(found.label, 'Table 15');
  assert.equal(found.qr_token, null, 'Ordinary list must mask raw tokens to prevent unauthorized scraping');

  // 4. include_tokens=true reveals tokens for authorized sticker printing
  const printListRes = await mockFetch(`/staff/v1/admin/service-contexts?outlet_id=${FIXTURE_OUTLETS[0].id}&include_tokens=true`);
  assert.equal(printListRes.status, 200);
  const printList = printListRes.data.service_contexts || printListRes.data.contexts;
  const printFound = printList.find((c) => c.id === t14ContextId);
  assert.ok(printFound);
  assert.equal(printFound.qr_token, t14InitialToken, 'include_tokens=true exposes raw token for printing');
});

test('43. Admin Service Contexts QR Reprint vs Manager Revoke & Rotate (KG-03 Option C)', async () => {
  assert.ok(t14ContextId, 'Context must be created in previous test');

  // 1. Standard Reprint: recovers active token without rotation
  const reprintRes = await mockFetch(`/staff/v1/admin/service-contexts/${t14ContextId}/qr`);
  assert.equal(reprintRes.status, 200);
  assert.equal(reprintRes.data.raw_token, t14InitialToken);
  assert.equal(reprintRes.data.generation, 1);
  assert.ok(reprintRes.data.qr_payload_url.includes(t14InitialToken));

  // 2. Unconfirmed rotation rejected with 400
  const unconfirmedRes = await mockFetch(`/staff/v1/admin/service-contexts/${t14ContextId}/rotate-qr`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm: false }),
  });
  assert.equal(unconfirmedRes.status, 400);

  // 3. Confirmed Manager Revoke & Rotate
  const rotateRes = await mockFetch(`/staff/v1/admin/service-contexts/${t14ContextId}/rotate-qr`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      confirm: true,
      reason: 'Physical sticker damaged on Table 15',
    }),
  });
  assert.equal(rotateRes.status, 200);
  assert.equal(rotateRes.data.context_id, t14ContextId);
  assert.equal(rotateRes.data.generation, 2, 'Generation must increment to 2');
  assert.equal(rotateRes.data.previous_token_revoked, true);
  assert.notEqual(rotateRes.data.raw_token, t14InitialToken, 'New token must differ from revoked token');
  assert.equal(rotateRes.data.raw_token.length, 32, 'New token must be 128-bit hex');

  t14RotatedToken = rotateRes.data.raw_token;

  // 4. Reprint now yields the rotated token and generation 2
  const postRotateReprint = await mockFetch(`/staff/v1/admin/service-contexts/${t14ContextId}/qr`);
  assert.equal(postRotateReprint.status, 200);
  assert.equal(postRotateReprint.data.raw_token, t14RotatedToken);
  assert.equal(postRotateReprint.data.generation, 2);
});

test('44. Customer QR Resolution after Revoke & Rotate: old token rejected, new token resolves', async () => {
  assert.ok(t14InitialToken && t14RotatedToken);

  // 1. Old revoked token must fail with 404 (or token_revoked)
  const oldRes = await mockFetch(`/customer/v1/qr/${t14InitialToken}`);
  assert.equal(oldRes.status, 404);

  // 2. New active token resolves Table 15 cleanly
  const newRes = await mockFetch(`/customer/v1/qr/${t14RotatedToken}`);
  assert.equal(newRes.status, 200);
  assert.equal(newRes.data.service_context.label, 'Table 15');
  assert.equal(newRes.data.service_context.type, 'DineIn');
  assert.ok(newRes.data.guest_session_token);
});

test('45. Service Contexts Persistence across mock server restart', async () => {
  const testStateFile = path.resolve(process.cwd(), '.cache/dev-mock-state/test-context-persistence.json');
  if (fs.existsSync(testStateFile)) {
    fs.unlinkSync(testStateFile);
  }

  // 1. Initialize store1 with persistence
  const store1 = new MockDataStore({
    enablePersistence: true,
    persistFilePath: testStateFile,
  });
  store1.reset();

  // Create Table 20 in store1
  const t20Id = 'ctx-test-table-20';
  const t20Token = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
  store1.serviceContexts.set(t20Id, {
    id: t20Id,
    tenant_id: FIXTURE_BUSINESS.id,
    outlet_id: FIXTURE_OUTLETS[0].id,
    label: 'Table 20',
    type: 'DineIn',
    context_type: 'DineIn',
    uses_table_session: true,
    context_generation: 2,
    is_active: true,
    token: t20Token,
    is_revoked: false,
    created_at: new Date().toISOString(),
  });

  // 2. Save store1 to disk
  store1.saveToDisk();
  assert.ok(fs.existsSync(testStateFile));

  // 3. Create store2 and load from disk
  const store2 = new MockDataStore({
    enablePersistence: true,
    persistFilePath: testStateFile,
  });
  const loaded = store2.loadFromDisk();
  assert.equal(loaded, true);

  // 4. Verify Table 20 is preserved with token and generation
  const reloadedCtx = store2.serviceContexts.get(t20Id);
  assert.ok(reloadedCtx);
  assert.equal(reloadedCtx.label, 'Table 20');
  assert.equal(reloadedCtx.token, t20Token);
  assert.equal(reloadedCtx.context_generation, 2);
  assert.equal(reloadedCtx.is_active, true);

  // Clean up test file
  if (fs.existsSync(testStateFile)) {
    fs.unlinkSync(testStateFile);
  }
});

test('46. Admin Service Contexts Bulk QR Export (Max 50) with Cache-Control: no-store', async () => {
  assert.ok(t14ContextId);
  const bulkRes = await mockFetch('/admin/v1/service-contexts/bulk-qr', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      context_ids: [t14ContextId],
    }),
  });
  assert.equal(bulkRes.status, 200);
  assert.equal(bulkRes.headers.get('cache-control'), 'no-store');
  assert.ok(bulkRes.data.batch_id);
  assert.equal(bulkRes.data.total_contexts, 1);
  assert.equal(bulkRes.data.contexts.length, 1);
  assert.equal(bulkRes.data.contexts[0].id, t14ContextId);
  assert.ok(bulkRes.data.contexts[0].token || bulkRes.data.contexts[0].raw_token);

  // Exceeding 50 rejected
  const excessive = Array.from({ length: 51 }, () => '00000000-0000-0000-0000-000000000001');
  const rejectRes = await mockFetch('/admin/v1/service-contexts/bulk-qr', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      context_ids: excessive,
    }),
  });
  assert.equal(rejectRes.status, 400);
  assert.equal(rejectRes.data.error.code, 'bulk_limit_exceeded');
});

test('47. Admin Outlets API: listing and lookup with staff authentication and tenant scoping', async () => {
  // 1. Missing Authorization header rejected with 401
  const unauthRes = await mockFetch('/staff/v1/admin/outlets');
  assert.equal(unauthRes.status, 401);
  assert.equal(unauthRes.data.error.code, 'unauthorized');

  // 2. Invalid staff token rejected with 401
  const invalidTokenRes = await mockFetch('/staff/v1/admin/outlets', {
    headers: { Authorization: 'Bearer invalid-token' },
  });
  assert.equal(invalidTokenRes.status, 401);

  // 3. Authorized listing via /staff/v1/admin/outlets returns 200 with outlets array
  const staffOutletsRes = await mockFetch('/staff/v1/admin/outlets', {
    headers: { Authorization: 'Bearer mock-staff-token' },
  });
  assert.equal(staffOutletsRes.status, 200);
  assert.ok(Array.isArray(staffOutletsRes.data.outlets));
  assert.equal(staffOutletsRes.data.outlets.length, FIXTURE_OUTLETS.length);
  assert.equal(staffOutletsRes.data.outlets[0].id, FIXTURE_OUTLETS[0].id);
  assert.equal(staffOutletsRes.data.outlets[0].name, FIXTURE_OUTLETS[0].name);
  assert.equal(staffOutletsRes.data.outlets[0].tenantId, FIXTURE_BUSINESS.id);

  // 4. Parity with direct /admin/v1/outlets
  const adminOutletsRes = await mockFetch('/admin/v1/outlets', {
    headers: { Authorization: 'Bearer mock-staff-token' },
  });
  assert.equal(adminOutletsRes.status, 200);
  assert.ok(Array.isArray(adminOutletsRes.data.outlets));
  assert.equal(adminOutletsRes.data.outlets.length, FIXTURE_OUTLETS.length);

  // 5. Individual outlet lookup by ID returns 200
  const singleRes = await mockFetch(`/staff/v1/admin/outlets/${FIXTURE_OUTLETS[0].id}`, {
    headers: { Authorization: 'Bearer mock-staff-token' },
  });
  assert.equal(singleRes.status, 200);
  assert.equal(singleRes.data.outlet.id, FIXTURE_OUTLETS[0].id);
  assert.equal(singleRes.data.outlet.name, FIXTURE_OUTLETS[0].name);

  // 6. Unknown outlet ID returns 404
  const notFoundRes = await mockFetch('/staff/v1/admin/outlets/00000000-0000-0000-0000-000000000000', {
    headers: { Authorization: 'Bearer mock-staff-token' },
  });
  assert.equal(notFoundRes.status, 404);
  assert.equal(notFoundRes.data.error.code, 'outlet_not_found');
});

test('48. Mobile LAN Development: environment-aware customer base URL and private LAN CORS permissions', async () => {
  const { isAllowedOrigin, resolveCustomerBaseUrl } = await import('../dev-mock-server.mjs');

  // 1. LAN IPv4 origins on port 3000 are permitted for local mobile testing
  assert.equal(isAllowedOrigin('http://192.168.0.106:3000'), true);
  assert.equal(isAllowedOrigin('http://192.168.1.50:3000'), true);
  assert.equal(isAllowedOrigin('http://10.0.0.5:3000'), true);
  assert.equal(isAllowedOrigin('http://172.16.0.12:3000'), true);

  // 2. Non-LAN origins or attackers are strictly rejected
  assert.equal(isAllowedOrigin('http://malicious-site.com:3000'), false);
  assert.equal(isAllowedOrigin('http://192.168.0.106:8080'), false); // Wrong port
  assert.equal(isAllowedOrigin('http://8.8.8.8:3000'), false); // Public IP

  // 3. Request from mobile phone with LAN origin receives CORS approval
  const lanReqRes = await mockFetch('/health', {
    headers: { Origin: 'http://192.168.0.106:3000' },
  });
  assert.equal(lanReqRes.status, 200);
  assert.equal(lanReqRes.headers.get('access-control-allow-origin'), 'http://192.168.0.106:3000');

  // 4. Configurable customer base URL via CUSTOMER_WEB_BASE_URL
  const origEnv = process.env.CUSTOMER_WEB_BASE_URL;
  try {
    process.env.CUSTOMER_WEB_BASE_URL = 'http://192.168.0.106:3000';
    assert.equal(resolveCustomerBaseUrl({}), 'http://192.168.0.106:3000');

    // Auto resolution finds local LAN IP
    process.env.CUSTOMER_WEB_BASE_URL = 'auto';
    const autoResolved = resolveCustomerBaseUrl({});
    assert.ok(autoResolved.startsWith('http://'));
    assert.ok(autoResolved.endsWith(':3000'));

    // Production explicit domain
    process.env.CUSTOMER_WEB_BASE_URL = 'https://order.assofood.com';
    assert.equal(resolveCustomerBaseUrl({}), 'https://order.assofood.com');
  } finally {
    process.env.CUSTOMER_WEB_BASE_URL = origEnv;
  }

  // 5. Proxy forwarding header resolution (x-forwarded-host)
  const proxiedReq = {
    headers: {
      'x-forwarded-host': '192.168.0.106:3000',
      'x-forwarded-proto': 'http',
    },
  };
  delete process.env.CUSTOMER_WEB_BASE_URL;
  assert.equal(resolveCustomerBaseUrl(proxiedReq), 'http://192.168.0.106:3000');
});
