/**
 * services/api/src/infra/staff-session-cookie.ts
 *
 * Opaque HttpOnly Staff Session Cookie Bridge & CSRF Protection (P0-03 Option A)
 *
 * Security invariants:
 * - Production/staging cookie name: `__Host-asso_staff_session` (enforces Secure, Path=/, no Domain)
 * - Local HTTP dev/test cookie name: `asso_staff_session`
 * - Tokens are 32 cryptographically random bytes (base64url); DB stores SHA-256 hex digest only.
 * - Max-Age never exceeds remaining seconds until staff_sessions.absolute_expires_at (max 43200s / 12h).
 * - Unsafe HTTP methods authenticated via cookie require exact allowed Origin AND
 *   `X-ASSO-Requested-With: web-client`.
 * - No silent fallback from an invalid Bearer token or cookie to another credential.
 */

import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { DomainError } from '../plugins/error-handler.ts';
import {
  withStaffAuthResolutionTransaction,
  withStaffCookieAuthResolutionTransaction,
  StaffAuthenticationError,
  type StaffSessionActivityType,
} from '../../../../packages/db/src/infra/transaction-context.ts';

export const PROD_STAFF_SESSION_COOKIE_NAME = '__Host-asso_staff_session';
export const DEV_STAFF_SESSION_COOKIE_NAME = 'asso_staff_session';
export const STAFF_CSRF_HEADER_NAME = 'x-asso-requested-with';
export const STAFF_CSRF_HEADER_VALUE = 'web-client';
const MAX_STAFF_SESSION_SECONDS = 12 * 60 * 60; // 43200s (12 hours)
const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function isSecureDeploymentEnvironment(): boolean {
  const env = process.env.NODE_ENV;
  return env === 'production' || env === 'staging';
}

export function getStaffSessionCookieName(): string {
  return isSecureDeploymentEnvironment()
    ? PROD_STAFF_SESSION_COOKIE_NAME
    : DEV_STAFF_SESSION_COOKIE_NAME;
}

export function isStaffSessionCookieSecure(): boolean {
  if (isSecureDeploymentEnvironment()) {
    return true;
  }
  return process.env.STAFF_SESSION_COOKIE_SECURE === 'true';
}

export function generateOpaqueStaffSessionToken(): { rawToken: string; tokenHash: string } {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  return { rawToken, tokenHash };
}

export function parseCookieHeader(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key === name) {
      const value = part.slice(eqIdx + 1).trim();
      if (!value) return undefined;
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    }
  }
  return undefined;
}

export function extractStaffSessionCookie(request: FastifyRequest): string | undefined {
  return parseCookieHeader(request.headers.cookie, getStaffSessionCookieName());
}

export function formatStaffSessionSetCookie(
  rawToken: string,
  absoluteExpiresAt: Date,
  nowMs: number = Date.now(),
): string {
  const cookieName = getStaffSessionCookieName();
  const remainingSeconds = Math.max(
    0,
    Math.min(MAX_STAFF_SESSION_SECONDS, Math.floor((absoluteExpiresAt.getTime() - nowMs) / 1000)),
  );
  const segments = [
    `${cookieName}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${remainingSeconds}`,
  ];
  if (isStaffSessionCookieSecure()) {
    segments.push('Secure');
  }
  // Explicitly omit Domain attribute (required by __Host- prefix and prevents subdomain injection)
  return segments.join('; ');
}

export function formatStaffSessionClearCookie(): string {
  const cookieName = getStaffSessionCookieName();
  const segments = [`${cookieName}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (isStaffSessionCookieSecure()) {
    segments.push('Secure');
  }
  return segments.join('; ');
}

export function appendSetCookieHeader(reply: FastifyReply, cookieValue: string): void {
  const existing = reply.getHeader('Set-Cookie');
  if (!existing) {
    reply.header('Set-Cookie', cookieValue);
  } else if (Array.isArray(existing)) {
    reply.header('Set-Cookie', [...existing, cookieValue]);
  } else {
    reply.header('Set-Cookie', [String(existing), cookieValue]);
  }
}

export function setNoStoreSecurityHeaders(reply: FastifyReply): void {
  reply.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  reply.header('Pragma', 'no-cache');
  reply.header('Referrer-Policy', 'no-referrer');
}

export function getAllowedWebOrigins(): string[] {
  const configured: string[] = [];
  if (process.env.WEB_APP_ORIGIN) {
    configured.push(
      ...process.env.WEB_APP_ORIGIN.split(',')
        .map((o) => o.trim().replace(/\/$/, ''))
        .filter(Boolean),
    );
  }
  if (process.env.CORS_ALLOWED_ORIGINS) {
    configured.push(
      ...process.env.CORS_ALLOWED_ORIGINS.split(',')
        .map((o) => o.trim().replace(/\/$/, ''))
        .filter(Boolean),
    );
  }
  if (configured.length > 0) {
    return Array.from(new Set(configured));
  }
  if (isSecureDeploymentEnvironment()) {
    return [];
  }
  return ['http://localhost:3000', 'http://127.0.0.1:3000'];
}

export function assertStaffCookieCsrf(request: FastifyRequest): void {
  const method = request.method.toUpperCase();
  if (!UNSAFE_METHODS.has(method)) {
    return;
  }

  const csrfHeader = request.headers[STAFF_CSRF_HEADER_NAME];
  if (csrfHeader !== STAFF_CSRF_HEADER_VALUE) {
    throw new DomainError(
      'csrf_header_required',
      `Cookie-authenticated mutations require header '${STAFF_CSRF_HEADER_NAME}: ${STAFF_CSRF_HEADER_VALUE}'`,
      403,
    );
  }

  const allowedOrigins = getAllowedWebOrigins();
  if (allowedOrigins.length === 0) {
    throw new DomainError(
      'csrf_origin_unconfigured',
      'WEB_APP_ORIGIN or CORS_ALLOWED_ORIGINS must be configured for cookie-authenticated mutations',
      403,
    );
  }

  let requestOrigin: string | undefined;
  const originHeader = request.headers.origin;
  if (typeof originHeader === 'string' && originHeader.trim() !== '') {
    requestOrigin = originHeader.trim().replace(/\/$/, '');
  } else if (typeof request.headers.referer === 'string' && request.headers.referer.trim() !== '') {
    try {
      requestOrigin = new URL(request.headers.referer).origin;
    } catch {
      requestOrigin = undefined;
    }
  }

  if (!requestOrigin || !allowedOrigins.includes(requestOrigin)) {
    throw new DomainError(
      'csrf_origin_rejected',
      'Request origin is missing or not permitted for cookie-authenticated mutation',
      403,
    );
  }
}

export interface ResolveStaffAuthOptions {
  allowDeviceToken?: boolean;
  defaultActivityType?: StaffSessionActivityType;
  requireBearerOnly?: boolean;
}

/**
 * Shared staff request authenticator supporting:
 * - Authorization: Bearer <supabase_jwt> (API compatibility)
 * - Opaque HttpOnly session cookie (browser session bridge, with CSRF protection on mutations)
 *
 * Strictly NO silent fallback between invalid credentials.
 */
export async function authenticateStaffRequest(
  fastify: FastifyInstance,
  request: FastifyRequest,
  reply: FastifyReply,
  options?: ResolveStaffAuthOptions,
): Promise<void> {
  // Restrict test harness principal injection strictly to test execution
  if (process.env.NODE_ENV === 'test' && request.staffPrincipal) {
    return;
  }

  // In non-test environments, ensure pre-existing properties cannot bypass authentication
  if (process.env.NODE_ENV !== 'test') {
    delete (request as any).staffPrincipal;
    delete (request as any).staffSession;
    delete (request as any).staffAuthMethod;
  }

  // Allow KDS device token authentication only where explicitly permitted
  if (options?.allowDeviceToken && request.headers['x-device-token']) {
    return;
  }

  const authHeader = request.headers.authorization;
  const hasAuthorizationHeader = authHeader !== undefined;
  const cookieToken = extractStaffSessionCookie(request);
  const rawActivityType = (request.routeOptions.config as any)?.activityType;
  const activityType: StaffSessionActivityType | undefined =
    rawActivityType === 'qualifying_user_action' || rawActivityType === 'passive_polling'
      ? rawActivityType
      : options?.defaultActivityType;

  // Path 1: Bearer JWT (never falls back to cookie if header is present & invalid)
  if (hasAuthorizationHeader || options?.requireBearerOnly) {
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new DomainError(
        'staff_session_required',
        'Missing or invalid staff session token',
        401,
      );
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      throw new DomainError('staff_session_required', 'Missing or empty Bearer token', 401);
    }

    const verifiedJwt = await fastify.jwtVerifier.verify(token);

    if (!fastify.db) {
      throw new DomainError(
        'database_unavailable',
        'Database connection unavailable for staff identity resolution',
        500,
      );
    }

    try {
      const { principal, session } = await withStaffAuthResolutionTransaction(fastify.db, {
        supabaseUserId: verifiedJwt.sub,
        providerSessionId: verifiedJwt.sessionId,
        activityType,
        deviceInfo: request.headers['user-agent'] as string | undefined,
        ipAddress: request.ip,
        authTime: verifiedJwt.authTime,
      });

      request.staffPrincipal = principal;
      request.staffSession = session;
      (request as any).staffAuthMethod = 'bearer';
      return;
    } catch (err: any) {
      if (err instanceof StaffAuthenticationError) {
        throw new DomainError(err.code, err.message, err.statusCode, err.details);
      }
      throw err;
    }
  }

  // Path 2: Opaque HttpOnly Session Cookie (never falls back if invalid)
  if (cookieToken !== undefined) {
    assertStaffCookieCsrf(request);

    if (!fastify.db) {
      throw new DomainError(
        'database_unavailable',
        'Database connection unavailable for staff session resolution',
        500,
      );
    }

    try {
      const { principal, session } = await withStaffCookieAuthResolutionTransaction(fastify.db, {
        rawSessionToken: cookieToken,
        activityType,
      });

      request.staffPrincipal = principal;
      request.staffSession = session;
      (request as any).staffAuthMethod = 'cookie';
      return;
    } catch (err: any) {
      if (err instanceof StaffAuthenticationError) {
        appendSetCookieHeader(reply, formatStaffSessionClearCookie());
        setNoStoreSecurityHeaders(reply);
        throw new DomainError(err.code, err.message, err.statusCode, err.details);
      }
      throw err;
    }
  }

  // Neither Bearer nor Cookie present
  throw new DomainError(
    'staff_session_required',
    'Missing or invalid staff session token',
    401,
  );
}
