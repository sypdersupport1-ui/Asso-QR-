import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import crypto from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import databasePlugin, { type FastifyDatabasePluginOptions } from './plugins/database.ts';
import { registerErrorHandler, DomainError } from './plugins/error-handler.ts';
import { SupabaseJwtVerifier, type JwtVerifierOptions } from './infra/jwt-verifier.ts';
import healthRoutes from './modules/health/health.routes.ts';
import customerRoutes from './modules/customer/customer.routes.ts';
import staffRoutes from './modules/staff/staff.routes.ts';
import { contextRoutes } from './modules/admin/context.routes.ts';
import { validateKeyConfig } from './domain/qr-crypto.ts';
import { sanitizeLogUrl, sanitizeLogString } from './infra/log-sanitizer.ts';
import {
  resolveAllowedCorsOrigins,
  resolveTrustProxy,
  resolveRateLimitConfig,
  type RateLimitSecurityConfig,
} from './infra/security-config.ts';

declare module 'fastify' {
  interface FastifyContextConfig {
    activityType?: string;
  }
  interface FastifyInstance {
    jwtVerifier: SupabaseJwtVerifier;
    rateLimitSecurityConfig: RateLimitSecurityConfig;
  }
}

export interface BuildServerOptions {
  fastifyOptions?: FastifyServerOptions;
  databaseOptions?: FastifyDatabasePluginOptions;
  skipDatabase?: boolean;
  jwtVerifierOptions?: JwtVerifierOptions;
  corsAllowedOrigins?: string[];
  trustProxy?: boolean | number | string | string[];
  rateLimitConfig?: Partial<RateLimitSecurityConfig>;
}

/**
 * Builds and configures the Fastify server instance.
 *
 * Requirements:
 * 1. Request logging with sensitive headers redacted (authorization, cookie, set-cookie, idempotency-key, guest-session-token).
 * 2. Correlation trace ID generated and attached to each request.
 * 3. OpenAPI-compliant global error formatting without database leakages.
 * 4. Database plugin registration with transaction-scoped RLS helpers.
 * 5. Route mounting preserving exact OpenAPI paths (/customer/v1 and /staff/v1).
 * 6. Graceful shutdown hooks.
 */
export async function buildServer(options?: BuildServerOptions): Promise<FastifyInstance> {
  // Validate cryptographic key configuration, CORS allowlist, trusted proxy, and rate limits at build time
  validateKeyConfig();
  const allowedOrigins = resolveAllowedCorsOrigins(options?.corsAllowedOrigins);
  const trustProxy = resolveTrustProxy(options?.trustProxy);
  const rateLimitConfig = resolveRateLimitConfig(options?.rateLimitConfig);

  const { logger: userLoggerOpt, ...otherFastifyOptions } = options?.fastifyOptions || {};
  const userLogger = typeof userLoggerOpt === 'object' ? userLoggerOpt : {};

  const fastify = Fastify({
    ...otherFastifyOptions,
    trustProxy,
    genReqId: () => `req_${crypto.randomBytes(12).toString('hex')}`,
    logger:
      userLoggerOpt === false
        ? false
        : {
          level: process.env.LOG_LEVEL || 'info',
          serializers: {
            req(req: any) {
              return {
                method: req.method,
                url: sanitizeLogUrl(req.url),
                version: req.headers && req.headers['accept-version'],
                hostname: req.hostname,
                remoteAddress: req.ip,
                remotePort: req.socket ? req.socket.remotePort : undefined,
              };
            },
            err(err: any) {
              return {
                type: err.name,
                message: sanitizeLogString(err.message),
                stack: sanitizeLogString(err.stack),
              };
            },
            ...((userLogger as any).serializers || {}),
          },
          redact: {
            paths: [
              'req.headers.authorization',
              'req.headers.cookie',
              'req.headers["set-cookie"]',
              'req.headers["idempotency-key"]',
              'req.headers["x-idempotency-key"]',
              'req.headers["guest-session-token"]',
              'req.headers["x-guest-session-token"]',
              'res.headers["set-cookie"]',
              'headers.authorization',
              'headers.cookie',
              'headers["set-cookie"]',
              'headers["idempotency-key"]',
              'headers["x-idempotency-key"]',
              'headers["guest-session-token"]',
              'headers["x-guest-session-token"]',
              'req.body.token',
              'req.body.qr_token',
              'req.body.raw_token',
              'req.body.encrypted_token',
              'req.body.auth_tag',
              'body.token',
              'body.qr_token',
              'body.raw_token',
              'body.encrypted_token',
              'body.auth_tag',
            ],
            censor: '[REDACTED]',
            ...((userLogger as any).redact || {}),
          },
          ...userLogger,
        },
  });

  // Attach traceId to request context and eliminate non-test principal injection
  fastify.addHook('onRequest', async (request) => {
    (request as any).traceId = request.id;
    if (process.env.NODE_ENV !== 'test') {
      delete (request as any).staffPrincipal;
      delete (request as any).staffSession;
    }
  });

  // Content type parser preserving exact raw body buffer for cryptographic signature verification
  fastify.addContentTypeParser(
    'application/json',
    { parseAs: 'buffer' },
    (req, body: Buffer, done) => {
      try {
        (req as any).rawBody = body;
        if (!body || body.length === 0) {
          done(null, {});
          return;
        }
        const json = JSON.parse(body.toString('utf-8'));
        done(null, json);
      } catch (err: any) {
        err.statusCode = 400;
        done(err, undefined);
      }
    },
  );

  // Global OpenAPI-compliant error handler
  registerErrorHandler(fastify);

  // Explicit CORS origin allowlist (never wildcard with credentials)
  await fastify.register(cors, {
    origin: (origin, cb) => {
      if (!origin) {
        cb(null, false);
        return;
      }
      cb(null, allowedOrigins.includes(origin));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'Idempotency-Key',
      'X-Idempotency-Key',
      'x-tracking-token',
      'X-ASSO-Requested-With',
    ],
    exposedHeaders: ['Retry-After'],
  });

  // Process-local in-memory rate limiting (resets on restart; not shared across instances)
  fastify.decorate('rateLimitSecurityConfig', rateLimitConfig);
  await fastify.register(rateLimit, {
    global: true,
    max: rateLimitConfig.global.max,
    timeWindow: rateLimitConfig.global.timeWindow,
    keyGenerator: (request) => request.ip,
    addHeadersOnExceeding: {
      'x-ratelimit-limit': true,
      'x-ratelimit-remaining': true,
      'x-ratelimit-reset': true,
    },
    addHeaders: {
      'x-ratelimit-limit': true,
      'x-ratelimit-remaining': true,
      'x-ratelimit-reset': true,
      'retry-after': true,
    },
    errorResponseBuilder: () =>
      new DomainError(
        'rate_limit_exceeded',
        'Too many requests. Please try again shortly.',
        429,
      ),
  });

  // Decorate Supabase JWT Verifier
  fastify.decorate('jwtVerifier', new SupabaseJwtVerifier(options?.jwtVerifierOptions));

  // Register database plugin (unless explicitly skipped for pure unit tests)
  if (!options?.skipDatabase) {
    await fastify.register(databasePlugin, options?.databaseOptions ?? {});
  }

  // Register route modules matching exact OpenAPI paths
  await fastify.register(healthRoutes);
  await fastify.register(customerRoutes, { prefix: '/customer/v1' });
  await fastify.register(staffRoutes, { prefix: '/staff/v1' });
  await fastify.register(contextRoutes, { prefix: '/admin/v1' });

  return fastify;
}

/**
 * Starts the standalone server process if run directly.
 */
export async function startServer(
  port: number = 3001,
  host: string = '0.0.0.0',
): Promise<FastifyInstance> {
  try {
    const server = await buildServer();

    // Graceful shutdown handlers
    const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM'];
    for (const signal of signals) {
      process.on(signal, async () => {
        server.log.info({ signal }, 'Received termination signal, draining connections...');
        try {
          await server.close();
          server.log.info('Server and database pool closed cleanly.');
          process.exit(0);
        } catch (err) {
          server.log.error({ err }, 'Error during graceful shutdown');
          process.exit(1);
        }
      });
    }

    await server.listen({ port, host });
    server.log.info({ port, host }, `ASSO QR Order API Server listening on http://${host}:${port}`);
    return server;
  } catch (err) {
    process.stderr.write(`Fatal server startup error: ${(err as Error).message}\n`);
    process.exit(1);
  }
}

export { default } from './vercel.ts';

// Direct invocation check (safe with relative paths and spaces in workspace path)
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const port = parseInt(process.env.PORT || '3001', 10);
  startServer(port);
}
