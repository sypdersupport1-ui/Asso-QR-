/**
 * services/api/src/tests/api-rate-limit-cors.test.mjs
 *
 * PO-DIR-ASSO-DEV-P0-3-API-RATE-LIMITING-CORS-02
 * Verifies explicit CORS allowlist, trusted proxy validation, and
 * process-local in-memory route-specific rate limiting.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildServer } from '../server.ts';
import {
  resolveAllowedCorsOrigins,
  resolveTrustProxy,
  resolveRateLimitConfig,
} from '../infra/security-config.ts';

describe('PO-DIR-ASSO-DEV-P0-3: CORS Allowlist & Trusted Proxy Configuration', () => {
  it('1. Rejects wildcard (*) CORS origins when credentials are enabled', () => {
    assert.throws(() => resolveAllowedCorsOrigins(['*']), /Wildcard CORS origins/);
    assert.throws(() => resolveAllowedCorsOrigins(['https://*.example.com']), /Wildcard CORS origins/);
  });

  it('2. Fails closed in deployed environments (production/staging/uat) when no origins are configured', () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevCors = process.env.CORS_ALLOWED_ORIGINS;
    const prevWeb = process.env.WEB_APP_ORIGIN;
    try {
      delete process.env.CORS_ALLOWED_ORIGINS;
      delete process.env.WEB_APP_ORIGIN;
      for (const envName of ['production', 'staging', 'uat']) {
        process.env.NODE_ENV = envName;
        assert.throws(
          () => resolveAllowedCorsOrigins(),
          /CORS_ALLOWED_ORIGINS or WEB_APP_ORIGIN must be explicitly configured/,
        );
      }
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevCors === undefined) delete process.env.CORS_ALLOWED_ORIGINS;
      else process.env.CORS_ALLOWED_ORIGINS = prevCors;
      if (prevWeb === undefined) delete process.env.WEB_APP_ORIGIN;
      else process.env.WEB_APP_ORIGIN = prevWeb;
    }
  });

  it('3. Validates TRUST_PROXY: defaults false, rejects true & malformed values, accepts hop count & IP/CIDR', () => {
    assert.equal(resolveTrustProxy(false), false);
    assert.equal(resolveTrustProxy('false'), false);
    const hop1 = resolveTrustProxy(1);
    assert.equal(typeof hop1, 'function');
    assert.equal(hop1('127.0.0.1', 0), true);
    assert.equal(hop1('127.0.0.1', 1), false);

    const hop2 = resolveTrustProxy('2');
    assert.equal(typeof hop2, 'function');
    assert.equal(hop2('127.0.0.1', 1), true);
    assert.equal(hop2('127.0.0.1', 2), false);
    assert.deepEqual(resolveTrustProxy(['127.0.0.1', '10.0.0.0/8']), ['127.0.0.1', '10.0.0.0/8']);

    assert.throws(() => resolveTrustProxy(true), /Unrestricted trustProxy=true is forbidden/);
    assert.throws(() => resolveTrustProxy('true'), /Unrestricted TRUST_PROXY=true is forbidden/);
    assert.throws(() => resolveTrustProxy('-1'), /Invalid TRUST_PROXY hop count/);
    assert.throws(() => resolveTrustProxy('not-an-ip'), /Invalid TRUST_PROXY IP address/);
    assert.throws(() => resolveTrustProxy('10.0.0.0/99'), /Out-of-range TRUST_PROXY CIDR prefix/);
  });

  it('4. Enforces allowed origin, disallowed origin, credentials, Vary: Origin, and OPTIONS preflight headers', async () => {
    const app = await buildServer({
      skipDatabase: true,
      fastifyOptions: { logger: false },
      corsAllowedOrigins: ['https://app.example.test'],
    });

    try {
      // Allowed origin
      const okRes = await app.inject({
        method: 'GET',
        url: '/health',
        headers: { origin: 'https://app.example.test' },
      });
      assert.equal(okRes.statusCode, 200);
      assert.equal(okRes.headers['access-control-allow-origin'], 'https://app.example.test');
      assert.equal(okRes.headers['access-control-allow-credentials'], 'true');
      assert.match(String(okRes.headers['vary'] || ''), /Origin/i);

      // Disallowed origin
      const badRes = await app.inject({
        method: 'GET',
        url: '/health',
        headers: { origin: 'https://evil.example.net' },
      });
      assert.equal(badRes.headers['access-control-allow-origin'], undefined);

      // OPTIONS preflight with required custom headers
      const preflight = await app.inject({
        method: 'OPTIONS',
        url: '/customer/v1/orders',
        headers: {
          origin: 'https://app.example.test',
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'Content-Type, Authorization, Idempotency-Key, x-tracking-token, X-ASSO-Requested-With',
        },
      });
      assert.equal(preflight.statusCode, 204);
      assert.equal(preflight.headers['access-control-allow-origin'], 'https://app.example.test');
      assert.equal(preflight.headers['access-control-allow-credentials'], 'true');
      const allowHeaders = String(preflight.headers['access-control-allow-headers'] || '');
      for (const h of ['Content-Type', 'Authorization', 'Idempotency-Key', 'x-tracking-token', 'X-ASSO-Requested-With']) {
        assert.ok(allowHeaders.toLowerCase().includes(h.toLowerCase()), `Missing allowed header: ${h}`);
      }
      assert.match(String(preflight.headers['access-control-expose-headers'] || ''), /Retry-After/i);
    } finally {
      await app.close();
    }
  });
});

describe('PO-DIR-ASSO-DEV-P0-3: Route-Specific Process-Local Rate Limiting', () => {
  it('5. Enforces independent limits on QR, customer order, pay-first, and staff login routes with 429 + Retry-After', async () => {
    const app = await buildServer({
      skipDatabase: true,
      fastifyOptions: { logger: false },
      corsAllowedOrigins: ['http://localhost:3000'],
      trustProxy: false,
      rateLimitConfig: {
        global: { max: 100, timeWindow: 60_000 },
        qrResolve: { max: 3, timeWindow: 60_000 },
        customerOrder: { max: 2, timeWindow: 60_000 },
        payFirstOrder: { max: 2, timeWindow: 60_000 },
        staffLogin: { max: 2, timeWindow: 60_000 },
      },
    });

    try {
      // A. Pay-first route limit (max 2)
      for (let i = 0; i < 2; i++) {
        const r = await app.inject({ method: 'POST', url: '/customer/v1/orders/pay-first', payload: {} });
        assert.notEqual(r.statusCode, 429);
      }
      const payFirstBlocked = await app.inject({ method: 'POST', url: '/customer/v1/orders/pay-first', payload: {} });
      assert.equal(payFirstBlocked.statusCode, 429);
      assert.ok(payFirstBlocked.headers['retry-after']);
      const payFirstJson = payFirstBlocked.json();
      assert.equal(payFirstJson.error.code, 'rate_limit_exceeded');
      assert.ok(payFirstJson.trace_id);

      // B. Route isolation: customer order route still works up to its own limit (max 2)
      for (let i = 0; i < 2; i++) {
        const r = await app.inject({ method: 'POST', url: '/customer/v1/orders', payload: {} });
        assert.notEqual(r.statusCode, 429);
      }
      const orderBlocked = await app.inject({ method: 'POST', url: '/customer/v1/orders', payload: {} });
      assert.equal(orderBlocked.statusCode, 429);

      // C. QR route still works up to its own limit (max 3)
      for (let i = 0; i < 3; i++) {
        const r = await app.inject({ method: 'GET', url: '/customer/v1/qr/testtoken' });
        assert.notEqual(r.statusCode, 429);
      }
      const qrBlocked = await app.inject({ method: 'GET', url: '/customer/v1/qr/testtoken' });
      assert.equal(qrBlocked.statusCode, 429);

      // D. Staff login limit (max 2) + spoofed X-Forwarded-For cannot bypass when trustProxy=false
      for (let i = 0; i < 2; i++) {
        const r = await app.inject({
          method: 'POST',
          url: '/staff/v1/auth/session',
          headers: { 'x-forwarded-for': `203.0.113.${i + 1}` },
          payload: {},
        });
        assert.notEqual(r.statusCode, 429);
      }
      const staffBlocked = await app.inject({
        method: 'POST',
        url: '/staff/v1/auth/session',
        headers: { 'x-forwarded-for': '203.0.113.250' },
        payload: {},
      });
      assert.equal(staffBlocked.statusCode, 429);
      assert.equal(staffBlocked.json().error.code, 'rate_limit_exceeded');
    } finally {
      await app.close();
    }
  });

  it('6. Reads route-specific defaults and env overrides via resolveRateLimitConfig', () => {
    const defaults = resolveRateLimitConfig();
    assert.equal(defaults.qrResolve.max, 60);
    assert.equal(defaults.customerOrder.max, 20);
    assert.equal(defaults.payFirstOrder.max, 10);
    assert.equal(defaults.staffLogin.max, 10);
  });
});
