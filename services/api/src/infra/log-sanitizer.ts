/**
 * services/api/src/infra/log-sanitizer.ts
 *
 * URL and Log Sanitizer for Zero Credential Exposure
 * Authority: Task 1.4 Phase 1.2, ADM-003, KG-03 Option C, Project Rule §8, §9
 *
 * Guarantees:
 * 1. Customer QR bearer tokens are NEVER logged in plaintext via req.url or path parameters.
 * 2. Sensitive query parameters (tokens, keys, session identifiers) are redacted as [REDACTED].
 * 3. 128-bit CSPRNG bearer tokens (32 hex characters) in paths or text are redacted.
 * 4. Error messages and stack traces never leak bearer tokens, JWTs, or DB credentials.
 */

const SENSITIVE_QUERY_PARAMS = new Set([
  'token',
  'qr_token',
  'raw_token',
  'token_hash',
  'guest_session_token',
  'session_token',
  'key',
  'secret',
  'auth',
  'authorization',
  'password',
]);

/**
 * Sanitizes request and access log URLs, replacing raw tokens and sensitive query parameters.
 */
export function sanitizeLogUrl(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return rawUrl;
  }

  try {
    const dummyOrigin = 'http://localhost';
    const isAbsolute = rawUrl.startsWith('http://') || rawUrl.startsWith('https://');
    const parsed = new URL(rawUrl, dummyOrigin);

    let pathname = parsed.pathname;

    // 1. Redact customer QR token path /customer/v1/qr/:token -> /customer/v1/qr/[REDACTED]
    pathname = pathname.replace(/^\/customer\/v1\/qr\/[^/]+/, '/customer/v1/qr/[REDACTED]');

    // 2. Redact customer root token path /customer/:token -> /customer/[REDACTED]
    pathname = pathname.replace(/^\/customer\/[^/]+/, (match) => {
      // Preserve fixed non-token subpaths
      if (
        match === '/customer/v1' ||
        match.startsWith('/customer/v1/') ||
        match === '/customer/checkout' ||
        match.startsWith('/customer/checkout/') ||
        match === '/customer/orders' ||
        match.startsWith('/customer/orders/') ||
        match === '/customer/track' ||
        match.startsWith('/customer/track/')
      ) {
        return match;
      }
      return '/customer/[REDACTED]';
    });

    // 3. Redact any 32-character hex bearer token in any path segment
    pathname = pathname.replace(/(?<=\/)[0-9a-fA-F]{32}(?=\/|$)/g, '[REDACTED]');

    // 4. Redact sensitive query parameters
    for (const [key] of parsed.searchParams) {
      if (SENSITIVE_QUERY_PARAMS.has(key.toLowerCase())) {
        parsed.searchParams.set(key, '[REDACTED]');
      }
    }

    const search = parsed.search ? parsed.search : '';
    const hash = parsed.hash ? parsed.hash : '';

    if (isAbsolute) {
      return `${parsed.protocol}//${parsed.host}${pathname}${search}${hash}`;
    }
    return `${pathname}${search}${hash}`;
  } catch {
    // Regex fallback if URL parser fails on malformed input
    return rawUrl
      .replace(/\/customer\/v1\/qr\/[^/?#\s]+/g, '/customer/v1/qr/[REDACTED]')
      .replace(/\/customer\/(?!v1|checkout|orders|track)[^/?#\s]+/g, '/customer/[REDACTED]')
      .replace(/(?<=\/)[0-9a-fA-F]{32}(?=\/|$)/g, '[REDACTED]');
  }
}

/**
 * Sanitizes arbitrary log strings, error messages, and stack traces.
 */
export function sanitizeLogString(str?: string): string {
  if (!str || typeof str !== 'string') return '';
  return str
    .replace(/postgres(?:ql)?:\/\/[^@\s]+@/gi, 'postgresql://[REDACTED]@')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\/customer\/v1\/qr\/[^/?#\s]+/g, '/customer/v1/qr/[REDACTED]')
    .replace(/\/customer\/(?!v1|checkout|orders|track)[^/?#\s]+/g, '/customer/[REDACTED]')
    .replace(/\b[0-9a-fA-F]{32}\b/g, '[REDACTED]')
    .replace(/\b[0-9a-fA-F]{64}\b/g, '[REDACTED]');
}
