import net from 'node:net';

export interface CorsSecurityConfig {
  allowedOrigins: string[];
}

export interface RouteRateLimitValues {
  max: number;
  timeWindow: number;
}

export interface RateLimitSecurityConfig {
  global: RouteRateLimitValues;
  qrResolve: RouteRateLimitValues;
  customerOrder: RouteRateLimitValues;
  payFirstOrder: RouteRateLimitValues;
  staffLogin: RouteRateLimitValues;
}

const DEPLOYED_ENV_NAMES = new Set(['production', 'staging', 'uat', 'demo']);

function isDeployedEnvironment(): boolean {
  const nodeEnv = (process.env.NODE_ENV || '').trim().toLowerCase();
  const deployEnv = (process.env.ASSO_DEPLOY_ENV || '').trim().toLowerCase();
  return DEPLOYED_ENV_NAMES.has(nodeEnv) || DEPLOYED_ENV_NAMES.has(deployEnv);
}

/**
 * Resolves and validates the explicit CORS origin allowlist from
 * `CORS_ALLOWED_ORIGINS` and `WEB_APP_ORIGIN`.
 *
 * - Rejects wildcard `*` when credentials are enabled.
 * - Normalizes origins via WHATWG `URL`.
 * - In deployed environments (production/staging/uat), fails closed if empty.
 * - In local development/test only, defaults to localhost:3000 & 127.0.0.1:3000 when unset.
 */
export function resolveAllowedCorsOrigins(overrideOrigins?: string[]): string[] {
  const rawEntries: string[] = [];

  if (overrideOrigins !== undefined) {
    rawEntries.push(...overrideOrigins);
  } else {
    for (const envVal of [process.env.CORS_ALLOWED_ORIGINS, process.env.WEB_APP_ORIGIN]) {
      if (envVal && envVal.trim().length > 0) {
        rawEntries.push(...envVal.split(','));
      }
    }
  }

  const trimmed = rawEntries.map((s) => s.trim()).filter(Boolean);

  if (trimmed.length === 0) {
    if (isDeployedEnvironment()) {
      throw new Error(
        'FATAL: CORS_ALLOWED_ORIGINS or WEB_APP_ORIGIN must be explicitly configured in staging/uat/production environments.',
      );
    }
    return ['http://localhost:3000', 'http://127.0.0.1:3000'];
  }

  const normalized = new Set<string>();
  for (const entry of trimmed) {
    if (entry === '*' || entry.includes('*')) {
      throw new Error('FATAL: Wildcard CORS origins (*) are forbidden when credentials are enabled.');
    }

    let parsed: URL;
    try {
      parsed = new URL(entry);
    } catch {
      throw new Error(`FATAL: Invalid CORS origin configured: "${entry}"`);
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`FATAL: Unsupported CORS origin protocol for "${entry}"`);
    }

    if ((parsed.pathname !== '/' && parsed.pathname !== '') || parsed.search || parsed.hash) {
      throw new Error(`FATAL: CORS origin must not include path, query, or hash: "${entry}"`);
    }

    normalized.add(parsed.origin);
  }

  return Array.from(normalized);
}

export type ResolvedTrustProxy = boolean | string[] | ((address: string, hop: number) => boolean);

/**
 * Resolves and validates Fastify `trustProxy` configuration from `TRUST_PROXY`.
 *
 * - Defaults to `false` (ignores spoofed X-Forwarded-For headers).
 * - Rejects unrestricted `true`.
 * - Accepts `'false'`, hop count integer `1..10`, or comma-separated IP/CIDR entries.
 */
export function resolveTrustProxy(overrideValue?: string | number | boolean | string[]): ResolvedTrustProxy {
  if (overrideValue !== undefined) {
    if (overrideValue === true) {
      throw new Error('FATAL: Unrestricted trustProxy=true is forbidden. Specify a hop count or trusted IP/CIDR list.');
    }
    if (overrideValue === false) return false;
    if (typeof overrideValue === 'number') {
      if (!Number.isInteger(overrideValue) || overrideValue < 0 || overrideValue > 10) {
        throw new Error(`FATAL: Invalid trustProxy hop count: ${overrideValue}`);
      }
      return overrideValue === 0 ? false : (_address: string, hop: number) => hop < overrideValue;
    }
    if (Array.isArray(overrideValue)) {
      return validateProxyIpList(overrideValue);
    }
  }

  const raw = (overrideValue !== undefined ? String(overrideValue) : process.env.TRUST_PROXY || '').trim();
  if (!raw || raw.toLowerCase() === 'false') {
    return false;
  }

  if (raw.toLowerCase() === 'true') {
    throw new Error('FATAL: Unrestricted TRUST_PROXY=true is forbidden. Specify a hop count or trusted IP/CIDR list.');
  }

  if (/^-?\d+$/.test(raw)) {
    const hops = Number(raw);
    if (!Number.isInteger(hops) || hops < 0 || hops > 10) {
      throw new Error(`FATAL: Invalid TRUST_PROXY hop count "${raw}". Expected integer 0..10.`);
    }
    return hops === 0 ? false : (_address: string, hop: number) => hop < hops;
  }

  const entries = raw.split(',').map((s) => s.trim()).filter(Boolean);
  if (entries.length === 0) {
    return false;
  }
  return validateProxyIpList(entries);
}

function validateProxyIpList(entries: string[]): string[] {
  for (const entry of entries) {
    const [ipPart, prefixPart, ...rest] = entry.split('/');
    if (rest.length > 0 || !ipPart) {
      throw new Error(`FATAL: Malformed TRUST_PROXY IP/CIDR entry: "${entry}"`);
    }
    const ipVersion = net.isIP(ipPart);
    if (ipVersion === 0) {
      throw new Error(`FATAL: Invalid TRUST_PROXY IP address: "${entry}"`);
    }
    if (prefixPart !== undefined) {
      if (!/^\d+$/.test(prefixPart)) {
        throw new Error(`FATAL: Invalid TRUST_PROXY CIDR prefix: "${entry}"`);
      }
      const prefix = Number(prefixPart);
      const maxPrefix = ipVersion === 4 ? 32 : 128;
      if (prefix < 0 || prefix > maxPrefix) {
        throw new Error(`FATAL: Out-of-range TRUST_PROXY CIDR prefix: "${entry}"`);
      }
    }
  }
  return entries;
}

function parsePositiveIntEnv(name: string, defaultValue: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') {
    return defaultValue;
  }
  const parsed = Number(raw.trim());
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`FATAL: Environment variable ${name} must be a positive integer, received "${raw}"`);
  }
  return parsed;
}

/**
 * Resolves process-local in-memory rate-limit thresholds from environment variables.
 *
 * NOTE: Rate limiting uses Fastify's process-local in-memory store. Limits reset on
 * process restart and are NOT shared across horizontally scaled API instances.
 */
export function resolveRateLimitConfig(
  overrides?: Partial<RateLimitSecurityConfig>,
): RateLimitSecurityConfig {
  return {
    global: overrides?.global ?? {
      max: parsePositiveIntEnv('RATE_LIMIT_MAX', 100),
      timeWindow: parsePositiveIntEnv('RATE_LIMIT_WINDOW_MS', 60_000),
    },
    qrResolve: overrides?.qrResolve ?? {
      max: parsePositiveIntEnv('RATE_LIMIT_QR_MAX', 60),
      timeWindow: parsePositiveIntEnv('RATE_LIMIT_QR_WINDOW_MS', 60_000),
    },
    customerOrder: overrides?.customerOrder ?? {
      max: parsePositiveIntEnv('RATE_LIMIT_CUSTOMER_ORDER_MAX', 20),
      timeWindow: parsePositiveIntEnv('RATE_LIMIT_CUSTOMER_ORDER_WINDOW_MS', 60_000),
    },
    payFirstOrder: overrides?.payFirstOrder ?? {
      max: parsePositiveIntEnv('RATE_LIMIT_PAY_FIRST_MAX', 10),
      timeWindow: parsePositiveIntEnv('RATE_LIMIT_PAY_FIRST_WINDOW_MS', 60_000),
    },
    staffLogin: overrides?.staffLogin ?? {
      max: parsePositiveIntEnv('RATE_LIMIT_STAFF_LOGIN_MAX', 10),
      timeWindow: parsePositiveIntEnv('RATE_LIMIT_STAFF_LOGIN_WINDOW_MS', 60_000),
    },
  };
}
