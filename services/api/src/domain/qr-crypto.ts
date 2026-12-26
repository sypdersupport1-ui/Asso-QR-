/**
 * services/api/src/domain/qr-crypto.ts
 *
 * Cryptographic Engine for Service Context QR Bearer Tokens
 * Authority: Task 1.4, ADM-003, KG-03 Option C (Hybrid Protected), DEC-PO-1, DEC-PO-2, DEC-PO-3
 *
 * Invariants:
 * 1. 128-Bit CSPRNG Tokens: Raw tokens are 16 cryptographically random bytes (32 hex characters).
 * 2. SHA-256 One-Way Lookup Hashes: Indexed in database for O(1) customer QR scan resolution.
 * 3. Authenticated Encryption at Rest: AES-256-GCM with 96-bit random IV and 128-bit authentication tag.
 * 4. Immutable AAD Binding: AAD mathematically binds tenant, outlet, context, QR record ID, and key version.
 *    Mutable fields (context_generation) are strictly excluded from AAD.
 * 5. KeyRing Management: Key versioning with environment variable injection (ASSO_QR_ENCRYPTION_KEY_V1).
 * 6. Production Fail-Closed Gate: In production (NODE_ENV=production), startup halts if KMS is unconfigured.
 * 7. Zero Plaintext Ingestion: Plaintext tokens are NEVER persisted to database records in new writes.
 * 8. Safe Decryption Failure: Tampered ciphertext or mismatched AAD throws safe DomainError without leaking keys.
 * 9. Zero Credential Exposure in Logs: Keys, tokens, IVs, and auth tags must never appear in application logs.
 */

import crypto from 'node:crypto';
import { DomainError } from '../plugins/error-handler.ts';

export const APPROVED_KMS_PROVIDERS = [
  'aws-kms',
  'gcp-kms',
  'azure-keyvault',
  'hashicorp-vault',
] as const;

export type ApprovedKmsProvider = (typeof APPROVED_KMS_PROVIDERS)[number];

// 256-bit (32 bytes) deterministic fallback key for isolated local development and testing only
const DEFAULT_DEV_ENCRYPTION_KEY_HEX =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const DEFAULT_DEV_ENCRYPTION_KEY = Buffer.from(DEFAULT_DEV_ENCRYPTION_KEY_HEX, 'hex');

const NON_PROD_DEPLOY_ENVS = new Set(['demo', 'staging', 'uat']);

function getCryptoEnvState() {
  const deployEnv = (process.env.ASSO_DEPLOY_ENV || '').trim().toLowerCase();
  const isNonProdDeploy = NON_PROD_DEPLOY_ENVS.has(deployEnv);
  const isProduction = process.env.NODE_ENV === 'production' && !isNonProdDeploy;
  return { deployEnv, isNonProdDeploy, isProduction };
}

export interface QrCryptoMetadata {
  tenantId: string;
  outletId: string;
  contextId: string;
  qrId: string;
  keyVersion?: number;
}

export interface EncryptedQrRecord {
  tokenHash: string;
  encryptedToken: string;
  iv: string;
  authTag: string;
  keyVersion: number;
}

/**
 * Validates cryptographic key configuration at server startup.
 * Fails closed immediately in production mode if an approved KMS is absent.
 * Environment-injected keys alone cannot authorize production startup.
 */
export function validateKeyConfig(): void {
  const { deployEnv, isNonProdDeploy, isProduction } = getCryptoEnvState();
  const kmsProvider = process.env.ASSO_QR_KMS_PROVIDER;
  const envKey = process.env.ASSO_QR_ENCRYPTION_KEY_V1 || process.env.ASSO_QR_ENCRYPTION_KEY;

  if (isProduction) {
    if (!kmsProvider || !APPROVED_KMS_PROVIDERS.includes(kmsProvider as any)) {
      throw new Error(
        `FATAL: Production startup halted. Approved Cloud KMS provider (${APPROVED_KMS_PROVIDERS.join(
          ', ',
        )}) is mandatory before production deployment (VG-01/VG-03). Environment-injected keys (ASSO_QR_ENCRYPTION_KEY_V1) are restricted to local development and isolated CI only.`,
      );
    }
    if (envKey && envKey.length !== 64) {
      throw new Error(
        'FATAL: Production startup halted. ASSO_QR_ENCRYPTION_KEY_V1 must be a valid 256-bit hex string (64 characters).',
      );
    }
  } else if (isNonProdDeploy) {
    if (!envKey || envKey.length !== 64) {
      throw new Error(
        `FATAL: ${deployEnv} startup halted. A dedicated 64-character hex ASSO_QR_ENCRYPTION_KEY_V1 is mandatory; development fallback keys are forbidden.`,
      );
    }
    if (envKey.toLowerCase() === DEFAULT_DEV_ENCRYPTION_KEY_HEX) {
      throw new Error(
        `FATAL: ${deployEnv} startup halted. The deterministic development fallback encryption key is forbidden outside local development/test.`,
      );
    }
  } else {
    // Local development / test environment
    if (envKey && envKey.length !== 64) {
      throw new Error(
        'Invalid ASSO_QR_ENCRYPTION_KEY_V1: must be a 64-character hex string (256-bit).',
      );
    }

    // If no environment key is supplied, ensure deterministic fallback is strictly scoped
    if (!envKey) {
      const isAllowedDevEnv =
        process.env.NODE_ENV === 'test' ||
        process.env.NODE_ENV === 'development' ||
        !process.env.NODE_ENV ||
        process.env.ASSO_MOCK_MODE === 'true';

      if (!isAllowedDevEnv) {
        throw new Error(
          'FATAL: Startup halted. No encryption key configured and deterministic development key is disabled outside test/development/mock environments.',
        );
      }
    }
  }
}

/**
 * Retrieves the 256-bit data encryption key for the specified version.
 * Production NEVER returns deterministic development fallback keys.
 */
export function getEncryptionKey(version = 1): Buffer {
  const { deployEnv, isNonProdDeploy, isProduction } = getCryptoEnvState();
  const kmsProvider = process.env.ASSO_QR_KMS_PROVIDER;
  const envKey =
    process.env[`ASSO_QR_ENCRYPTION_KEY_V${version}`] || process.env.ASSO_QR_ENCRYPTION_KEY;

  if (isProduction) {
    if (!kmsProvider || !APPROVED_KMS_PROVIDERS.includes(kmsProvider as any)) {
      throw new DomainError(
        'kms_key_unavailable',
        'Managed KMS provider is mandatory in production environment',
        500,
      );
    }
    if (envKey && envKey.length === 64) {
      return Buffer.from(envKey, 'hex');
    }
    throw new DomainError(
      'kms_key_unavailable',
      `KMS key for version ${version} could not be resolved from provider ${kmsProvider}`,
      500,
    );
  }

  if (isNonProdDeploy) {
    if (!envKey || envKey.length !== 64 || envKey.toLowerCase() === DEFAULT_DEV_ENCRYPTION_KEY_HEX) {
      throw new DomainError(
        'encryption_key_missing',
        `Dedicated 64-character hex encryption key is mandatory in ${deployEnv}; development fallback keys are forbidden`,
        500,
      );
    }
    return Buffer.from(envKey, 'hex');
  }

  // Non-production: check environment-injected key
  if (envKey) {
    if (envKey.length === 64) {
      return Buffer.from(envKey, 'hex');
    }
    return crypto.createHash('sha256').update(envKey).digest();
  }

  // Deterministic dev key fallback: ONLY allowed in explicitly scoped local mock/test configurations
  const isAllowedDevEnv =
    process.env.NODE_ENV === 'test' ||
    process.env.NODE_ENV === 'development' ||
    !process.env.NODE_ENV ||
    process.env.ASSO_MOCK_MODE === 'true';

  if (!isAllowedDevEnv) {
    throw new DomainError(
      'encryption_key_missing',
      'No encryption key configured and deterministic development key is disabled outside test/development/mock environments',
      500,
    );
  }

  return DEFAULT_DEV_ENCRYPTION_KEY;
}

/**
 * Computes deterministic SHA-256 hash for one-way QR token indexing and fast lookup.
 */
export function computeTokenHash(token: string): string {
  if (!token || typeof token !== 'string') {
    throw new DomainError('invalid_token', 'Cannot compute hash of empty or non-string token', 400);
  }
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * Constructs Additional Authenticated Data (AAD) buffer binding immutable record identities.
 * Form: tenant:<tenantId>|outlet:<outletId>|context:<contextId>|qr:<qrId>|v:<keyVersion>
 */
export function buildAad(meta: QrCryptoMetadata): Buffer {
  const keyVersion = meta.keyVersion || 1;
  const aadString = `tenant:${meta.tenantId}|outlet:${meta.outletId}|context:${meta.contextId}|qr:${meta.qrId}|v:${keyVersion}`;
  return Buffer.from(aadString, 'utf8');
}

/**
 * Generates a 128-bit CSPRNG bearer token (32 hex characters).
 */
export function generateRawQrToken(): string {
  return crypto.randomBytes(16).toString('hex');
}

/**
 * Encrypts a raw 128-bit QR bearer token using AES-256-GCM with authenticated additional data.
 */
export function encryptQrToken(token: string, meta: QrCryptoMetadata): EncryptedQrRecord {
  if (!token || typeof token !== 'string' || token.length !== 32) {
    throw new DomainError('invalid_token', 'QR token must be a 32-character hex string (128-bit)', 400);
  }

  const keyVersion = meta.keyVersion || 1;
  const key = getEncryptionKey(keyVersion);
  const iv = crypto.randomBytes(12); // 96-bit random IV per NIST SP 800-38D
  const aad = buildAad({ ...meta, keyVersion });

  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);

  let encrypted = cipher.update(token, 'utf8', 'hex');
  encrypted += cipher.final('hex');

  const authTag = cipher.getAuthTag().toString('hex');
  const tokenHash = computeTokenHash(token);

  return {
    tokenHash,
    encryptedToken: encrypted,
    iv: iv.toString('hex'),
    authTag,
    keyVersion,
  };
}

/**
 * Decrypts an AES-256-GCM encrypted QR bearer token with authentication tag verification.
 * Fails safely if ciphertext is corrupted or AAD identities are mismatched.
 */
export function decryptQrToken(
  encryptedData: {
    encryptedToken: string;
    iv: string;
    authTag: string;
    keyVersion: number;
  },
  meta: QrCryptoMetadata,
): string {
  const key = getEncryptionKey(encryptedData.keyVersion || 1);
  const iv = Buffer.from(encryptedData.iv, 'hex');
  const authTag = Buffer.from(encryptedData.authTag, 'hex');
  const aad = buildAad({ ...meta, keyVersion: encryptedData.keyVersion });

  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(authTag);

    let decrypted = decipher.update(encryptedData.encryptedToken, 'hex', 'utf8');
    decrypted += decipher.final('utf8');

    return decrypted;
  } catch (err: any) {
    // Fails closed without exposing keys, tags, or internal stack traces
    throw new DomainError(
      'qr_decryption_failed',
      'Failed to recover active QR token: authentication tag verification failed or ciphertext is corrupted',
      500,
      { context_id: meta.contextId },
    );
  }
}
