import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sanitizeLogUrl, sanitizeLogString } from '../infra/log-sanitizer.ts';

/**
 * Domain error base class allowing domain services to throw structured errors
 * with standard HTTP status codes and machine-readable error codes.
 */
export class DomainError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details?: Record<string, any> | undefined;

  constructor(
    code: string,
    message: string,
    statusCode: number = 400,
    details?: Record<string, any>,
  ) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

/**
 * OpenAPI-compliant Global Error Handler
 *
 * Ensures all error responses strictly follow the OpenAPI schema:
 * {
 *   "error": {
 *     "code": "machine_readable_code",
 *     "message": "Human readable message",
 *     "details": { ... }
 *   },
 *   "trace_id": "req-xxx"
 * }
 *
 * Internal database details (SQL queries, column names, connection strings)
 * are NEVER leaked to the caller.
 */
export function registerErrorHandler(fastify: FastifyInstance): void {
  fastify.setErrorHandler(
    (error: FastifyError | DomainError | Error, request: FastifyRequest, reply: FastifyReply) => {
      const traceId = (request as any).traceId || request.id || 'unknown';

      // 1. Domain errors (explicit business rule rejections)
      if (error instanceof DomainError) {
        if (error.code === 'guest_session_unauthorized') {
          reply.header(
            'Set-Cookie',
            `asso_guest_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${
              process.env.NODE_ENV === 'production' ? '; Secure' : ''
            }`,
          );
        }
        return reply.status(error.statusCode).send({
          error: {
            code: error.code,
            message: error.message,
            ...(error.details ? { details: error.details } : {}),
          },
          trace_id: traceId,
        });
      }

      // 2. Outlet authorization rejections (unassigned outlet access)
      if (
        (error as any).name === 'OutletAuthorizationError' ||
        error.message?.includes('OutletAuthorizationError') ||
        (error as any).code === 'outlet_access_denied'
      ) {
        return reply.status(403).send({
          error: {
            code: 'outlet_access_denied',
            message: 'Staff member is not authorized for this outlet',
          },
          trace_id: traceId,
        });
      }

      // 2b. Guest session authentication rejections (invalid, expired, turnover generation mismatch)
      if (
        (error as any).name === 'GuestSessionAuthenticationError' ||
        (error as any).code === 'guest_session_unauthorized'
      ) {
        reply.header(
          'Set-Cookie',
          `asso_guest_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${
            process.env.NODE_ENV === 'production' ? '; Secure' : ''
          }`,
        );
        return reply.status(401).send({
          error: {
            code: 'guest_session_unauthorized',
            message: error.message || 'Invalid or expired guest session token.',
          },
          trace_id: traceId,
        });
      }

      // 3. Fastify schema validation errors
      if ((error as FastifyError).validation) {
        return reply.status(400).send({
          error: {
            code: 'validation_error',
            message: 'Request payload validation failed',
            details: { validation: (error as FastifyError).validation },
          },
          trace_id: traceId,
        });
      }

      // 4. Known Fastify HTTP status errors (e.g. 404 Not Found, 405 Method Not Allowed)
      const statusCode = (error as FastifyError).statusCode || 500;
      if (statusCode < 500) {
        return reply.status(statusCode).send({
          error: {
            code: (error as any).code?.toLowerCase() || 'client_error',
            message: error.message || 'Client error occurred',
          },
          trace_id: traceId,
        });
      }

      // 5. Unexpected server / database errors (500) — sanitized completely
      request.log.error(
        {
          trace_id: traceId,
          error_name: error.name,
          error_message: sanitizeLogString(error.message),
          stack: sanitizeLogString(error.stack),
        },
        'Unhandled internal server error',
      );

      return reply.status(500).send({
        error: {
          code: 'internal_server_error',
          message:
            'An unexpected internal error occurred. Please contact support with the trace ID.',
        },
        trace_id: traceId,
      });
    },
  );

  // Default 404 handler for unmatched routes
  fastify.setNotFoundHandler((request: FastifyRequest, reply: FastifyReply) => {
    const traceId = (request as any).traceId || request.id || 'unknown';
    return reply.status(404).send({
      error: {
        code: 'route_not_found',
        message: `Route ${request.method} ${sanitizeLogUrl(request.url)} not found`,
      },
      trace_id: traceId,
    });
  });
}
