import crypto from 'node:crypto';
import * as jose from 'jose';
import { DomainError } from '../plugins/error-handler.ts';

export type JwtVerificationMode = 'legacy_hs256' | 'static_rs256' | 'jwks';

export interface JwtVerifierOptions {
  mode?: JwtVerificationMode;
  secret?: string; // For HS256 HMAC signature verification
  publicKey?: string; // For RS256 RSA public key verification (PEM or JWK)
  algorithm?: 'HS256' | 'RS256';
  issuer?: string; // e.g. "https://<project-ref>.supabase.co/auth/v1"
  audience?: string | string[]; // e.g. "authenticated"
  clockToleranceSeconds?: number;
  // JWKS options
  projectRef?: string;
  jwksUri?: string;
  customFetch?: typeof fetch;
  jwksCacheMaxAgeMs?: number;
  jwksCooldownMs?: number;
}

export interface VerifiedSupabaseJwt {
  sub: string; // Authenticated Supabase User UUID
  email?: string;
  phone?: string;
  role?: string;
  sessionId: string; // Provider session UUID (claims.session_id)
  authTime?: number; // Provider authentication timestamp (seconds)
  iat: number;
  exp: number;
  rawClaims: Record<string, unknown>;
}

/**
 * Production-safe Supabase JWT verification adapter.
 *
 * Requirements (PO-DIR-ASSO-DEVELOPMENT-ENABLEMENT-SOURCE-ONLY-01 §4):
 * 1. Supports explicit modes: 'jwks', 'legacy_hs256', and 'static_rs256'.
 * 2. In JWKS mode:
 *    - Uses jose createRemoteJWKSet with key caching and automatic key refresh on unknown kid.
 *    - Validates asymmetric RS256 signature using public key matching JWT kid.
 *    - Strictly rejects 'none' and 'HS256' algorithms in JWKS mode.
 *    - Validates issuer, audience, expiration, and standard claims.
 * 3. Backward compatibility:
 *    - Preserves existing explicit legacy HS256 and static RS256 PEM verification modes without automatic fallback.
 * 4. Extracts stable provider session identifier (UUID) and user UUID.
 * 5. Never trusts unverified payload data for authorization.
 */
export class SupabaseJwtVerifier {
  public readonly mode: JwtVerificationMode;
  private secret: string | null;
  private publicKey: string | null;
  private algorithm: 'HS256' | 'RS256';
  private issuer?: string | undefined;
  private audience: string | string[];
  private clockToleranceSeconds: number;
  private jwksUri?: string | undefined;
  private remoteJwksSet?: jose.JWTVerifyGetKey | undefined;

  constructor(options?: JwtVerifierOptions) {
    // Determine explicit verification mode
    const explicitMode = options?.mode || (process.env.SUPABASE_JWT_VERIFICATION_MODE as JwtVerificationMode);
    if (explicitMode) {
      if (explicitMode !== 'jwks' && explicitMode !== 'legacy_hs256' && explicitMode !== 'static_rs256') {
        throw new DomainError('invalid_jwt_verifier_mode', `Unsupported JWT verifier mode: '${explicitMode}'`, 500);
      }
      this.mode = explicitMode;
    } else if (options?.algorithm === 'RS256' || process.env.SUPABASE_JWT_PUBLIC_KEY) {
      this.mode = 'static_rs256';
    } else {
      this.mode = 'legacy_hs256';
    }

    this.secret = options?.secret || process.env.SUPABASE_JWT_SECRET || null;
    this.publicKey = options?.publicKey || process.env.SUPABASE_JWT_PUBLIC_KEY || null;
    this.clockToleranceSeconds = options?.clockToleranceSeconds ?? 0;
    this.audience = options?.audience || process.env.SUPABASE_JWT_AUDIENCE || 'authenticated';

    const projectRef = options?.projectRef || process.env.SUPABASE_DEV_PROJECT_REF;

    if (this.mode === 'jwks') {
      this.algorithm = 'RS256';
      this.jwksUri = options?.jwksUri || process.env.SUPABASE_JWKS_URI;
      if (!this.jwksUri && projectRef) {
        this.jwksUri = `https://${projectRef}.supabase.co/auth/v1/.well-known/jwks.json`;
      }

      this.issuer = options?.issuer || process.env.SUPABASE_JWT_ISSUER;
      if (!this.issuer && projectRef) {
        this.issuer = `https://${projectRef}.supabase.co/auth/v1`;
      }

      if (!this.jwksUri) {
        throw new DomainError(
          'missing_jwks_config',
          'SUPABASE_JWKS_URI or SUPABASE_DEV_PROJECT_REF must be configured for JWKS mode',
          500,
        );
      }

      try {
        const jwksUrl = new URL(this.jwksUri);
        const remoteOptions: Record<string | symbol, unknown> = {};
        if (options?.customFetch) {
          remoteOptions[jose.customFetch] = options.customFetch;
        }
        if (options?.jwksCacheMaxAgeMs !== undefined) {
          remoteOptions.cacheMaxAge = options.jwksCacheMaxAgeMs;
        }
        if (options?.jwksCooldownMs !== undefined) {
          remoteOptions.cooldownDuration = options.jwksCooldownMs;
        }
        this.remoteJwksSet = jose.createRemoteJWKSet(jwksUrl, remoteOptions as any);
      } catch (err: any) {
        throw new DomainError(
          'malformed_jwks_uri',
          `Malformed JWKS URI: '${this.jwksUri}': ${err.message}`,
          500,
        );
      }
    } else {
      this.algorithm = this.mode === 'static_rs256' ? 'RS256' : 'HS256';
      this.issuer = options?.issuer || process.env.SUPABASE_JWT_ISSUER;

      // Fail closed if required cryptographic material or issuer is missing in production
      if (process.env.NODE_ENV === 'production') {
        if (!this.issuer) {
          throw new DomainError(
            'missing_jwt_issuer_config',
            'SUPABASE_JWT_ISSUER must be explicitly configured in production',
            500,
          );
        }
        if (this.mode === 'legacy_hs256' && !this.secret) {
          throw new DomainError(
            'missing_jwt_signing_config',
            'SUPABASE_JWT_SECRET must be explicitly configured for HS256 in production',
            500,
          );
        }
        if (this.mode === 'static_rs256' && !this.publicKey) {
          throw new DomainError(
            'missing_jwt_signing_config',
            'SUPABASE_JWT_PUBLIC_KEY must be explicitly configured for RS256 in production',
            500,
          );
        }
      }
    }
  }

  /**
   * Verifies and decodes a Supabase-issued Bearer JWT.
   */
  public async verify(token: string, overrideOptions?: JwtVerifierOptions): Promise<VerifiedSupabaseJwt> {
    if (!token || typeof token !== 'string') {
      throw new DomainError('malformed_jwt', 'Authorization token must be a non-empty string', 401);
    }

    const parts = token.trim().split('.');
    if (parts.length !== 3) {
      throw new DomainError(
        'malformed_jwt',
        'JWT token format is invalid (must have 3 dot-separated segments)',
        401,
      );
    }

    const [headerB64, payloadB64, signatureB64] = parts;
    if (!headerB64 || !payloadB64 || signatureB64 === undefined) {
      throw new DomainError('malformed_jwt', 'JWT token format is invalid (missing header or payload segment)', 401);
    }
    const signingInput = `${headerB64}.${payloadB64}`;

    // 1. Decode and validate header
    let header: { alg?: string; typ?: string; kid?: string };
    try {
      header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
    } catch {
      throw new DomainError('malformed_jwt', 'JWT header is not valid JSON', 401);
    }

    if (!header.alg || header.alg.toLowerCase() === 'none') {
      throw new DomainError(
        'unsupported_jwt_algorithm',
        "JWT signature algorithm 'none' is strictly rejected",
        401,
      );
    }

    // Handle JWKS mode verification
    if (this.mode === 'jwks') {
      if (header.alg === 'HS256' || header.alg.startsWith('HS')) {
        throw new DomainError(
          'unsupported_jwt_algorithm',
          `Symmetric algorithm '${header.alg}' is strictly rejected in JWKS verification mode`,
          401,
        );
      }

      if (header.alg !== 'RS256' && header.alg !== 'ES256') {
        throw new DomainError(
          'unsupported_jwt_algorithm',
          `Unsupported asymmetric JWT algorithm: '${header.alg}'. Expected 'RS256' or 'ES256'.`,
          401,
        );
      }

      if (!header.kid || typeof header.kid !== 'string' || header.kid.trim() === '') {
        throw new DomainError(
          'invalid_jwt_kid',
          'JWT header in JWKS mode must contain a valid non-empty key ID (kid)',
          401,
        );
      }

      const expectedAud = overrideOptions?.audience ?? this.audience;
      const expectedIss = overrideOptions?.issuer ?? this.issuer;
      const clockTol = overrideOptions?.clockToleranceSeconds ?? this.clockToleranceSeconds;

      let verifiedResult: jose.JWTVerifyResult;
      try {
        verifiedResult = await jose.jwtVerify(token, this.remoteJwksSet!, {
          ...(expectedIss !== undefined ? { issuer: expectedIss } : {}),
          audience: expectedAud,
          algorithms: ['RS256', 'ES256'],
          clockTolerance: clockTol,
        });
      } catch (err: any) {
        if (err instanceof DomainError) throw err;

        if (err.code === 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED') {
          throw new DomainError('invalid_jwt_signature', 'Invalid JWT signature', 401);
        }
        if (err.code === 'ERR_JWKS_NO_MATCHING_KEY') {
          throw new DomainError(
            'invalid_jwt_kid',
            `No matching key found in JWKS for kid '${header.kid}'`,
            401,
          );
        }
        if (err.code === 'ERR_JWT_EXPIRED') {
          const expSeconds = err.payload && typeof err.payload.exp === 'number' ? err.payload.exp : undefined;
          throw new DomainError('jwt_expired', 'JWT token has expired', 401, {
            expired_at: expSeconds ? new Date(expSeconds * 1000).toISOString() : undefined,
          });
        }
        if (err.code === 'ERR_JWT_CLAIM_VALIDATION_FAILED') {
          if (err.claim === 'iss') {
            throw new DomainError(
              'invalid_jwt_issuer',
              `JWT issuer mismatch: expected '${expectedIss}', got '${err.actual || (err.payload && err.payload.iss)}'`,
              401,
            );
          }
          if (err.claim === 'aud') {
            throw new DomainError(
              'invalid_jwt_audience',
              `JWT audience mismatch: expected '${expectedAud}', got '${err.actual || (err.payload && err.payload.aud)}'`,
              401,
            );
          }
          if (err.claim === 'nbf') {
            throw new DomainError('jwt_not_yet_valid', 'JWT token is not yet valid', 401);
          }
          throw new DomainError('invalid_jwt_claim', err.message, 401);
        }
        if (err.code === 'ERR_JOSE_ALG_NOT_ALLOWED') {
          throw new DomainError(
            'unsupported_jwt_algorithm',
            `JWT algorithm '${header.alg}' is not allowed in JWKS mode`,
            401,
          );
        }

        // Generic JWKS endpoint or network/parse failures
        throw new DomainError(
          'jwks_fetch_failed',
          `Failed to retrieve or parse JWKS from endpoint: ${err.message}`,
          500,
        );
      }

      return this.validateAssignedClaims(verifiedResult.payload as Record<string, any>, clockTol);
    }

    // Legacy verification mode (HS256 or static RS256)
    const expectedAlg = overrideOptions?.algorithm || this.algorithm;
    if (header.alg !== expectedAlg) {
      throw new DomainError(
        'unsupported_jwt_algorithm',
        `JWT algorithm mismatch: expected ${expectedAlg}, received ${header.alg}`,
        401,
      );
    }

    const secret = overrideOptions?.secret || this.secret;
    const publicKey = overrideOptions?.publicKey || this.publicKey;

    if (expectedAlg === 'HS256') {
      if (!secret) {
        throw new DomainError(
          'missing_jwt_signing_config',
          'SUPABASE_JWT_SECRET is not configured for HS256 verification',
          500,
        );
      }

      const expectedHmac = crypto.createHmac('sha256', secret).update(signingInput).digest();

      let providedSig: Buffer;
      try {
        providedSig = Buffer.from(signatureB64, 'base64url');
      } catch {
        throw new DomainError('invalid_jwt_signature', 'Invalid base64url signature encoding', 401);
      }

      if (
        expectedHmac.length !== providedSig.length ||
        !crypto.timingSafeEqual(expectedHmac, providedSig)
      ) {
        throw new DomainError('invalid_jwt_signature', 'Invalid JWT signature', 401);
      }
    } else if (expectedAlg === 'RS256') {
      if (!publicKey) {
        throw new DomainError(
          'missing_jwt_signing_config',
          'SUPABASE_JWT_PUBLIC_KEY is not configured for RS256 verification',
          500,
        );
      }

      let providedSig: Buffer;
      try {
        providedSig = Buffer.from(signatureB64, 'base64url');
      } catch {
        throw new DomainError('invalid_jwt_signature', 'Invalid base64url signature encoding', 401);
      }

      const verifier = crypto.createVerify('RSA-SHA256');
      verifier.update(signingInput);
      const isVerified = verifier.verify(publicKey, providedSig);
      if (!isVerified) {
        throw new DomainError('invalid_jwt_signature', 'Invalid RSA JWT signature', 401);
      }
    } else {
      throw new DomainError(
        'unsupported_jwt_algorithm',
        `Unsupported JWT algorithm: ${expectedAlg}`,
        401,
      );
    }

    // Decode and validate payload claims for legacy mode
    let claims: Record<string, any>;
    try {
      claims = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    } catch {
      throw new DomainError('malformed_jwt', 'JWT payload is not valid JSON', 401);
    }

    const nowSeconds = Math.floor(Date.now() / 1000);
    const tol = overrideOptions?.clockToleranceSeconds ?? this.clockToleranceSeconds;

    // exp check
    if (typeof claims.exp !== 'number') {
      throw new DomainError(
        'missing_jwt_expiration',
        'JWT missing numeric expiration (exp) claim',
        401,
      );
    }
    if (nowSeconds - tol >= claims.exp) {
      throw new DomainError('jwt_expired', 'JWT token has expired', 401, {
        expired_at: new Date(claims.exp * 1000).toISOString(),
      });
    }

    // nbf check
    if (typeof claims.nbf === 'number' && nowSeconds + tol < claims.nbf) {
      throw new DomainError('jwt_not_yet_valid', 'JWT token is not yet valid', 401, {
        not_before: new Date(claims.nbf * 1000).toISOString(),
      });
    }

    // aud check
    const expectedAud = overrideOptions?.audience ?? this.audience ?? 'authenticated';
    const allowedAudiences = Array.isArray(expectedAud) ? expectedAud : [expectedAud];
    const tokenAud = claims.aud;
    const isAudValid = Array.isArray(tokenAud)
      ? tokenAud.some((a) => allowedAudiences.includes(a))
      : allowedAudiences.includes(tokenAud);

    if (!isAudValid) {
      throw new DomainError(
        'invalid_jwt_audience',
        `JWT audience mismatch: expected one of [${allowedAudiences.join(', ')}], got ${JSON.stringify(tokenAud)}`,
        401,
      );
    }

    // iss check
    const expectedIss = overrideOptions?.issuer ?? this.issuer;
    if (!expectedIss) {
      if (process.env.NODE_ENV === 'production') {
        throw new DomainError(
          'missing_jwt_issuer_config',
          'SUPABASE_JWT_ISSUER is required in production',
          500,
        );
      }
    } else if (claims.iss !== expectedIss) {
      throw new DomainError(
        'invalid_jwt_issuer',
        `JWT issuer mismatch: expected ${expectedIss}, got ${claims.iss}`,
        401,
      );
    }

    return this.validateAssignedClaims(claims, tol);
  }

  /**
   * Validates ASSO QR Order mandatory claims (sub, session_id, auth_time or amr).
   */
  private validateAssignedClaims(
    claims: Record<string, any>,
    clockToleranceSeconds: number = this.clockToleranceSeconds,
  ): VerifiedSupabaseJwt {
    const nowSeconds = Math.floor(Date.now() / 1000);

    // sub (Subject) check
    if (!claims.sub || typeof claims.sub !== 'string' || claims.sub.trim() === '') {
      throw new DomainError('missing_jwt_subject', 'JWT missing valid subject (sub) claim', 401);
    }

    // Provider session ID (UUID) check
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (
      !claims.session_id ||
      typeof claims.session_id !== 'string' ||
      claims.session_id.trim() === ''
    ) {
      throw new DomainError(
        'missing_provider_session_id',
        'JWT missing required Supabase session_id claim',
        401,
      );
    }

    if (!uuidRegex.test(claims.session_id)) {
      throw new DomainError(
        'invalid_provider_session_id',
        'JWT session_id claim is not a valid UUID',
        401,
      );
    }

    const authTime = this.resolveAuthenticationTime(claims, nowSeconds, clockToleranceSeconds);

    return {
      sub: claims.sub,
      email: claims.email,
      phone: claims.phone,
      role: claims.role,
      sessionId: claims.session_id,
      authTime,
      iat: Number(claims.iat || nowSeconds),
      exp: Number(claims.exp),
      rawClaims: claims,
    };
  }

  /**
   * Resolves the authoritative authentication timestamp (in Unix seconds) from
   * either top-level `auth_time` or Supabase `amr` authentication entries.
   *
   * Never falls back to `iat`, and explicitly excludes `token_refresh`.
   */
  private resolveAuthenticationTime(
    claims: Record<string, any>,
    nowSeconds: number,
    clockToleranceSeconds: number,
  ): number {
    const maxAllowedTimestamp = nowSeconds + Math.max(0, clockToleranceSeconds);

    if (claims.auth_time !== undefined && claims.auth_time !== null) {
      if (
        typeof claims.auth_time !== 'number' ||
        !Number.isFinite(claims.auth_time) ||
        claims.auth_time <= 0
      ) {
        throw new DomainError(
          'invalid_jwt_auth_time',
          'JWT auth_time claim must be a positive finite number',
          401,
        );
      }

      if (claims.auth_time > maxAllowedTimestamp) {
        throw new DomainError(
          'invalid_jwt_auth_time',
          'JWT auth_time claim cannot be in the future',
          401,
        );
      }

      return claims.auth_time;
    }

    if (claims.amr === undefined || claims.amr === null) {
      throw new DomainError(
        'missing_jwt_auth_time',
        'JWT missing numeric authentication time (auth_time) or amr claim',
        401,
      );
    }

    if (!Array.isArray(claims.amr) || claims.amr.length === 0) {
      throw new DomainError(
        'invalid_jwt_auth_time',
        'JWT amr claim must be a non-empty array',
        401,
      );
    }

    const allowedAuthMethods = new Set([
      'password',
      'oauth',
      'otp',
      'totp',
      'magiclink',
      'email/otp',
      'phone/otp',
      'webauthn',
      'sso/saml',
      'sso/oidc',
      'mfa/totp',
      'recovery',
      'invite',
    ]);

    const validAuthTimestamps: number[] = [];

    for (const entry of claims.amr) {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
        throw new DomainError(
          'invalid_jwt_auth_time',
          'JWT amr entry must be an object with method and timestamp',
          401,
        );
      }

      const method = (entry as Record<string, unknown>).method;
      const timestamp = (entry as Record<string, unknown>).timestamp;

      if (typeof method !== 'string' || method.trim() === '') {
        throw new DomainError(
          'invalid_jwt_auth_time',
          'JWT amr entry missing valid method string',
          401,
        );
      }

      if (
        typeof timestamp !== 'number' ||
        !Number.isFinite(timestamp) ||
        timestamp <= 0
      ) {
        throw new DomainError(
          'invalid_jwt_auth_time',
          'JWT amr entry timestamp must be a positive finite number',
          401,
        );
      }

      if (timestamp > maxAllowedTimestamp) {
        throw new DomainError(
          'invalid_jwt_auth_time',
          'JWT amr entry timestamp cannot be in the future',
          401,
        );
      }

      const normalizedMethod = method.trim().toLowerCase();
      if (normalizedMethod === 'token_refresh') {
        continue;
      }

      if (allowedAuthMethods.has(normalizedMethod)) {
        validAuthTimestamps.push(timestamp);
      }
    }

    if (validAuthTimestamps.length === 0) {
      throw new DomainError(
        'invalid_jwt_auth_time',
        'JWT amr claim contains no valid authentication event timestamp',
        401,
      );
    }

    return Math.max(...validAuthTimestamps);
  }
}

/**
 * Test helper for generating deterministic signed JWTs.
 */
export function createTestSupabaseJwt(
  claims: {
    sub: string;
    email?: string;
    phone?: string;
    role?: string;
    session_id?: string;
    auth_time?: number;
    iat?: number;
    exp?: number;
    nbf?: number;
    aud?: string | string[];
    iss?: string;
    [key: string]: unknown;
  },
  options: {
    secret?: string;
    privateKey?: string;
    algorithm?: 'HS256' | 'RS256' | 'none';
    kid?: string;
    headerOverrides?: Record<string, unknown>;
  } = {},
): string {
  const alg = options.algorithm || 'HS256';
  const header: Record<string, unknown> = {
    alg,
    typ: 'JWT',
    ...options.headerOverrides,
  };

  if (options.kid) {
    header.kid = options.kid;
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  const payload = {
    aud: 'authenticated',
    role: 'authenticated',
    iat: nowSeconds,
    exp: nowSeconds + 3600,
    auth_time: nowSeconds,
    session_id: crypto.randomUUID(),
    ...claims,
  };

  const headerB64 = Buffer.from(JSON.stringify(header)).toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signingInput = `${headerB64}.${payloadB64}`;

  if (alg === 'none') {
    return `${signingInput}.`;
  }

  if (alg === 'HS256') {
    const secret = options.secret || 'test_supabase_jwt_secret_32_characters_minimum_length!';
    const signature = crypto.createHmac('sha256', secret).update(signingInput).digest('base64url');
    return `${signingInput}.${signature}`;
  }

  if (alg === 'RS256') {
    if (!options.privateKey) {
      throw new Error('RS256 requires privateKey in createTestSupabaseJwt');
    }
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(signingInput);
    const signature = signer.sign(options.privateKey, 'base64url');
    return `${signingInput}.${signature}`;
  }

  throw new Error(`Unsupported test algorithm: ${alg}`);
}
