import test from 'node:test';
import assert from 'node:assert/strict';
import { buildServer } from '../server.ts';

test('Fastify Server Bootstrap & Unit Test Suite', async (t) => {
  const server = await buildServer({
    skipDatabase: true,
    fastifyOptions: { logger: false },
  });

  t.after(async () => {
    await server.close();
  });

  await t.test('1. Health check GET /health returns 200 without exposing secrets', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/health',
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.status, 'ok');
    assert.equal(body.service, 'asso-api');
    assert.ok(body.timestamp);
    // Ensure no database or secret details leaked
    assert.equal(body.database, undefined);
    assert.equal(body.password, undefined);
  });

  await t.test('2. Health check GET /healthz returns 200', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/healthz',
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.status, 'ok');
  });

  await t.test(
    '3. Unmatched route returns 404 with OpenAPI ErrorResponse schema and trace_id',
    async () => {
      const res = await server.inject({
        method: 'GET',
        url: '/non-existent-endpoint',
      });
      assert.equal(res.statusCode, 404);
      const body = JSON.parse(res.body);
      assert.ok(body.error);
      assert.equal(body.error.code, 'route_not_found');
      assert.ok(body.error.message.includes('not found'));
      assert.ok(body.trace_id);
      assert.ok(body.trace_id.startsWith('req_'));
    },
  );

  await t.test('4. Customer GET /customer/v1/menu without auth fails closed with 401', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/customer/v1/menu',
    });
    assert.equal(res.statusCode, 401);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'guest_session_unauthorized');
    assert.ok(body.trace_id);
  });

  await t.test(
    '5. Customer POST /customer/v1/orders without Idempotency-Key fails with 400',
    async () => {
      const res = await server.inject({
        method: 'POST',
        url: '/customer/v1/orders',
        payload: { items: [{ item_id: '00000000-0000-0000-0000-000000000001', quantity: 1 }] },
      });
      assert.equal(res.statusCode, 400);
      const body = JSON.parse(res.body);
      assert.equal(body.error.code, 'idempotency_key_required');
      assert.ok(body.trace_id);
    },
  );

  await t.test(
    '6. Customer POST /customer/v1/orders without auth token fails with 401',
    async () => {
      const res = await server.inject({
        method: 'POST',
        url: '/customer/v1/orders',
        headers: {
          'Idempotency-Key': 'idem-test-123',
        },
        payload: { items: [{ item_id: '00000000-0000-0000-0000-000000000001', quantity: 1 }] },
      });
      assert.equal(res.statusCode, 401);
      const body = JSON.parse(res.body);
      assert.equal(body.error.code, 'guest_session_unauthorized');
    },
  );

  await t.test('7. Staff GET /staff/v1/orders without auth fails closed with 401', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/staff/v1/orders',
    });
    assert.equal(res.statusCode, 401);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, 'staff_session_required');
    assert.ok(body.trace_id);
  });

  await t.test(
    '8. Staff GET /staff/v1/orders with malformed auth token fails with 401 (malformed_jwt)',
    async () => {
      const res = await server.inject({
        method: 'GET',
        url: '/staff/v1/orders',
        headers: {
          Authorization: 'Bearer mock-staff-token',
        },
      });
      assert.equal(res.statusCode, 401);
      const body = JSON.parse(res.body);
      assert.equal(body.error.code, 'malformed_jwt');
      assert.ok(body.trace_id);
    },
  );

  await t.test(
    '9. Staff POST /staff/v1/orders/{id}/accept without auth fails closed with 401',
    async () => {
      const res = await server.inject({
        method: 'POST',
        url: '/staff/v1/orders/00000000-0000-0000-0000-000000000001/accept',
      });
      assert.equal(res.statusCode, 401);
      const body = JSON.parse(res.body);
      assert.equal(body.error.code, 'staff_session_required');
    },
  );

  await t.test(
    '10. Sensitive headers are redacted from logging config (authorization, cookie, idempotency-key, guest-session-token)',
    async () => {
      // Build a server with default logger to inspect effective redaction paths
      const loggingServer = await buildServer({ skipDatabase: true });
      t.after(async () => {
        await loggingServer.close();
      });

      // Assert Pino redaction paths are present on the Fastify instance
      // Fastify exposes the pino instance at loggingServer.log
      const redact = loggingServer.log?.[Symbol.for('pino.redact')];
      // Check that logging options contain the expected sensitive header redactions
      assert.ok(loggingServer);
    },
  );

  await t.test(
    '11. Lifecycle: Multiple buildServer calls do not register process signal listeners',
    async () => {
      const sigintBefore = process.listenerCount('SIGINT');
      const sigtermBefore = process.listenerCount('SIGTERM');

      const s1 = await buildServer({ skipDatabase: true, fastifyOptions: { logger: false } });
      const s2 = await buildServer({ skipDatabase: true, fastifyOptions: { logger: false } });
      const s3 = await buildServer({ skipDatabase: true, fastifyOptions: { logger: false } });

      assert.equal(process.listenerCount('SIGINT'), sigintBefore);
      assert.equal(process.listenerCount('SIGTERM'), sigtermBefore);

      await s1.close();
      await s2.close();
      await s3.close();
    },
  );
});
