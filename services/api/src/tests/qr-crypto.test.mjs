import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateKeyConfig,
  getEncryptionKey,
  generateRawQrToken,
  computeTokenHash,
  buildAad,
  encryptQrToken,
  decryptQrToken,
  APPROVED_KMS_PROVIDERS,
} from '../domain/qr-crypto.ts';
import { DomainError } from '../plugins/error-handler.ts';

test('QR Cryptographic Engine & KMS Policy Enforcement Suite', async (t) => {
  const originalEnv = { ...process.env };

  t.afterEach(() => {
    // Restore process.env after each subtest
    process.env = { ...originalEnv };
  });

  await t.test('1. Production KMS Enforcement: NODE_ENV=production without KMS provider always halts startup', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.ASSO_QR_KMS_PROVIDER;
    delete process.env.ASSO_QR_ENCRYPTION_KEY_V1;
    delete process.env.ASSO_QR_ENCRYPTION_KEY;

    assert.throws(
      () => validateKeyConfig(),
      /FATAL: Production startup halted.*Approved Cloud KMS provider/i,
    );
  });

  await t.test('2. Production KMS Enforcement: Valid ASSO_QR_ENCRYPTION_KEY_V1 alone CANNOT authorize production startup', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.ASSO_QR_KMS_PROVIDER;
    process.env.ASSO_QR_ENCRYPTION_KEY_V1 =
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    assert.throws(
      () => validateKeyConfig(),
      /FATAL: Production startup halted.*Approved Cloud KMS provider/i,
    );
  });

  await t.test('3. Production KMS Enforcement: Unapproved KMS provider rejected in production', () => {
    process.env.NODE_ENV = 'production';
    process.env.ASSO_QR_KMS_PROVIDER = 'unapproved-custom-vault';

    assert.throws(
      () => validateKeyConfig(),
      /FATAL: Production startup halted.*Approved Cloud KMS provider/i,
    );
  });

  await t.test('4. Production KMS Enforcement: Approved KMS provider authorizes production startup', () => {
    process.env.NODE_ENV = 'production';
    process.env.ASSO_QR_KMS_PROVIDER = 'aws-kms';
    process.env.ASSO_QR_ENCRYPTION_KEY_V1 =
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    // Must not throw
    assert.doesNotThrow(() => validateKeyConfig());
  });

  await t.test('5. Production KMS Enforcement: Production getEncryptionKey NEVER returns fallback dev key', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.ASSO_QR_KMS_PROVIDER;
    delete process.env.ASSO_QR_ENCRYPTION_KEY_V1;
    delete process.env.ASSO_QR_ENCRYPTION_KEY;

    assert.throws(
      () => getEncryptionKey(1),
      (err) => err instanceof DomainError && err.code === 'kms_key_unavailable',
    );
  });

  await t.test('6. Non-production CI: Environment key format validation', () => {
    process.env.NODE_ENV = 'test';
    delete process.env.ASSO_QR_KMS_PROVIDER;
    process.env.ASSO_QR_ENCRYPTION_KEY_V1 = 'short_invalid_key';

    assert.throws(
      () => validateKeyConfig(),
      /Invalid ASSO_QR_ENCRYPTION_KEY_V1.*must be a 64-character hex string/i,
    );
  });

  await t.test('7. Local dev/test/mock: Deterministic fallback key permitted in test mode', () => {
    process.env.NODE_ENV = 'test';
    delete process.env.ASSO_QR_KMS_PROVIDER;
    delete process.env.ASSO_QR_ENCRYPTION_KEY_V1;
    delete process.env.ASSO_QR_ENCRYPTION_KEY;

    assert.doesNotThrow(() => validateKeyConfig());
    const key = getEncryptionKey(1);
    assert.strictEqual(key.length, 32);
    assert.strictEqual(
      key.toString('hex'),
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    );
  });

  await t.test('8. Local dev/test/mock: Deterministic fallback key disabled outside test/dev/mock', () => {
    process.env.NODE_ENV = 'staging';
    delete process.env.ASSO_MOCK_MODE;
    delete process.env.ASSO_QR_KMS_PROVIDER;
    delete process.env.ASSO_QR_ENCRYPTION_KEY_V1;
    delete process.env.ASSO_QR_ENCRYPTION_KEY;

    assert.throws(
      () => validateKeyConfig(),
      /No encryption key configured and deterministic development key is disabled/i,
    );
    assert.throws(
      () => getEncryptionKey(1),
      (err) => err instanceof DomainError && err.code === 'encryption_key_missing',
    );
  });

  await t.test('9. Cryptographic Invariants: 128-bit CSPRNG token & SHA-256 hash', () => {
    const rawToken = generateRawQrToken();
    assert.strictEqual(rawToken.length, 32); // 16 bytes = 32 hex chars
    assert.match(rawToken, /^[0-9a-f]{32}$/);

    const hash = computeTokenHash(rawToken);
    assert.strictEqual(hash.length, 64); // 32 bytes = 64 hex chars
    assert.match(hash, /^[0-9a-f]{64}$/);

    // Deterministic hashing
    assert.strictEqual(computeTokenHash(rawToken), hash);
  });

  await t.test('10. Cryptographic Invariants: Authenticated encryption roundtrip with AAD binding', () => {
    process.env.NODE_ENV = 'test';
    const rawToken = generateRawQrToken();
    const meta = {
      tenantId: '80000000-0000-0000-0000-000000000001',
      outletId: '80100000-0000-0000-0000-000000000001',
      contextId: '80300000-0000-0000-0000-000000000001',
      qrId: '80400000-0000-0000-0000-000000000001',
      keyVersion: 1,
    };

    const encrypted = encryptQrToken(rawToken, meta);
    assert.strictEqual(encrypted.encryptedToken.length, 64);
    assert.strictEqual(encrypted.iv.length, 24); // 96-bit IV = 12 bytes = 24 hex chars
    assert.strictEqual(encrypted.authTag.length, 32); // 128-bit auth tag = 16 bytes = 32 hex chars
    assert.strictEqual(encrypted.keyVersion, 1);
    assert.strictEqual(encrypted.tokenHash, computeTokenHash(rawToken));

    // Successful decryption
    const recovered = decryptQrToken(encrypted, meta);
    assert.strictEqual(recovered, rawToken);

    // Mismatched tenantId in AAD must fail decryption
    assert.throws(
      () =>
        decryptQrToken(encrypted, {
          ...meta,
          tenantId: '80000000-0000-0000-0000-000000000002',
        }),
      (err) => err instanceof DomainError && err.code === 'qr_decryption_failed',
    );

    // Mismatched contextId in AAD must fail decryption
    assert.throws(
      () =>
        decryptQrToken(encrypted, {
          ...meta,
          contextId: '80300000-0000-0000-0000-000000000002',
        }),
      (err) => err instanceof DomainError && err.code === 'qr_decryption_failed',
    );

    // Tampered ciphertext must fail authentication
    const tamperedCiphertext =
      encrypted.encryptedToken.slice(0, -2) + (encrypted.encryptedToken.endsWith('0') ? '1' : '0');
    assert.throws(
      () =>
        decryptQrToken(
          {
            ...encrypted,
            encryptedToken: tamperedCiphertext,
          },
          meta,
        ),
      (err) => err instanceof DomainError && err.code === 'qr_decryption_failed',
    );
  });
});
