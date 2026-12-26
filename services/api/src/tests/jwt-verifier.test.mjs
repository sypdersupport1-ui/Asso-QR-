import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { SupabaseJwtVerifier, createTestSupabaseJwt } from '../infra/jwt-verifier.ts';
import { DomainError } from '../plugins/error-handler.ts';

describe('SupabaseJwtVerifier Unit Test Suite', () => {
  const defaultSecret = 'test_supabase_jwt_secret_32_characters_minimum_length!';
  const validSub = 'e0000000-0000-0000-0000-000000000001';
  const validSessionId = 'c0000000-0000-0000-0000-000000000001';

  it('successfully verifies a valid HS256 Supabase JWT with default claims', async () => {
    const verifier = new SupabaseJwtVerifier({
      secret: defaultSecret,
      algorithm: 'HS256',
      audience: 'authenticated',
    });

    const token = createTestSupabaseJwt(
      {
        sub: validSub,
        email: 'staff@example.com',
        session_id: validSessionId,
      },
      { secret: defaultSecret },
    );

    const verified = await verifier.verify(token);
    assert.equal(verified.sub, validSub);
    assert.equal(verified.sessionId, validSessionId);
    assert.equal(verified.email, 'staff@example.com');
    assert.ok(verified.exp > Math.floor(Date.now() / 1000));
  });

  it('rejects an expired JWT', async () => {
    const verifier = new SupabaseJwtVerifier({
      secret: defaultSecret,
      algorithm: 'HS256',
    });

    const nowSeconds = Math.floor(Date.now() / 1000);
    const expiredToken = createTestSupabaseJwt(
      {
        sub: validSub,
        exp: nowSeconds - 100, // Expired 100 seconds ago
      },
      { secret: defaultSecret },
    );

    await assert.rejects(
      async () => await verifier.verify(expiredToken),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'jwt_expired');
        assert.match(err.message, /expired/i);
        return true;
      },
    );
  });

  it('rejects a JWT with invalid signature (tampered payload or wrong secret)', async () => {
    const verifier = new SupabaseJwtVerifier({
      secret: defaultSecret,
      algorithm: 'HS256',
    });

    const tokenWithWrongSecret = createTestSupabaseJwt(
      { sub: validSub },
      { secret: 'wrong_secret_that_does_not_match_at_all!' },
    );

    await assert.rejects(
      async () => await verifier.verify(tokenWithWrongSecret),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'invalid_jwt_signature');
        assert.match(err.message, /invalid jwt signature/i);
        return true;
      },
    );
  });

  it('rejects a JWT with wrong issuer when issuer check is configured', async () => {
    const verifier = new SupabaseJwtVerifier({
      secret: defaultSecret,
      algorithm: 'HS256',
      issuer: 'https://actual-project.supabase.co/auth/v1',
    });

    const tokenWithWrongIssuer = createTestSupabaseJwt(
      {
        sub: validSub,
        iss: 'https://imposter-project.supabase.co/auth/v1',
      },
      { secret: defaultSecret },
    );

    await assert.rejects(
      async () => await verifier.verify(tokenWithWrongIssuer),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'invalid_jwt_issuer');
        assert.match(err.message, /issuer mismatch/i);
        return true;
      },
    );
  });

  it('rejects a JWT with wrong audience', async () => {
    const verifier = new SupabaseJwtVerifier({
      secret: defaultSecret,
      algorithm: 'HS256',
      audience: 'authenticated',
    });

    const tokenWithWrongAudience = createTestSupabaseJwt(
      {
        sub: validSub,
        aud: 'anon', // public anon token presented on protected staff endpoint
      },
      { secret: defaultSecret },
    );

    await assert.rejects(
      async () => await verifier.verify(tokenWithWrongAudience),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'invalid_jwt_audience');
        assert.match(err.message, /audience mismatch/i);
        return true;
      },
    );
  });

  it('rejects a JWT missing subject claim', async () => {
    const verifier = new SupabaseJwtVerifier({
      secret: defaultSecret,
      algorithm: 'HS256',
    });

    const tokenMissingSub = createTestSupabaseJwt(
      { sub: '' }, // empty subject
      { secret: defaultSecret },
    );

    await assert.rejects(
      async () => await verifier.verify(tokenMissingSub),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'missing_jwt_subject');
        assert.match(err.message, /subject/i);
        return true;
      },
    );
  });

  it('strictly rejects tokens with alg: none', async () => {
    const verifier = new SupabaseJwtVerifier({
      secret: defaultSecret,
      algorithm: 'HS256',
    });

    const noneToken = createTestSupabaseJwt({ sub: validSub }, { algorithm: 'none' });

    await assert.rejects(
      async () => await verifier.verify(noneToken),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'unsupported_jwt_algorithm');
        assert.match(err.message, /none.*rejected/i);
        return true;
      },
    );
  });

  it('strictly rejects tokens with algorithm mismatch (e.g. HS384 when HS256 expected)', async () => {
    const verifier = new SupabaseJwtVerifier({
      secret: defaultSecret,
      algorithm: 'HS256',
    });

    const header = Buffer.from(JSON.stringify({ alg: 'HS384', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({ sub: validSub, exp: Math.floor(Date.now() / 1000) + 3600 }),
    ).toString('base64url');
    const signature = crypto
      .createHmac('sha384', defaultSecret)
      .update(`${header}.${payload}`)
      .digest('base64url');
    const token = `${header}.${payload}.${signature}`;

    await assert.rejects(
      async () => await verifier.verify(token),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'unsupported_jwt_algorithm');
        assert.match(err.message, /algorithm mismatch/i);
        return true;
      },
    );
  });

  it('strictly rejects malformed tokens (wrong segment count or garbage string)', async () => {
    const verifier = new SupabaseJwtVerifier({
      secret: defaultSecret,
      algorithm: 'HS256',
    });

    await assert.rejects(
      async () => await verifier.verify('not.a.valid.jwt.four.parts'),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'malformed_jwt');
        return true;
      },
    );

    await assert.rejects(
      async () => await verifier.verify('garbage_token_without_dots'),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'malformed_jwt');
        return true;
      },
    );
  });

  it('rejects tokens where nbf (not before) is in the future', async () => {
    const verifier = new SupabaseJwtVerifier({
      secret: defaultSecret,
      algorithm: 'HS256',
    });

    const futureSeconds = Math.floor(Date.now() / 1000) + 1200;
    const token = createTestSupabaseJwt(
      {
        sub: validSub,
        nbf: futureSeconds,
      },
      { secret: defaultSecret },
    );

    await assert.rejects(
      async () => await verifier.verify(token),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'jwt_not_yet_valid');
        assert.match(err.message, /not yet valid/i);
        return true;
      },
    );
  });

  it('successfully verifies RS256 token with RSA public/private keypair', async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    const verifier = new SupabaseJwtVerifier({
      publicKey,
      algorithm: 'RS256',
      audience: 'authenticated',
    });

    const rsToken = createTestSupabaseJwt(
      {
        sub: validSub,
        session_id: validSessionId,
      },
      {
        algorithm: 'RS256',
        privateKey,
      },
    );

    const verified = await verifier.verify(rsToken);
    assert.equal(verified.sub, validSub);
    assert.equal(verified.sessionId, validSessionId);
  });

  it('never trusts user_metadata or client-supplied role for authorization', async () => {
    const verifier = new SupabaseJwtVerifier({
      secret: defaultSecret,
      algorithm: 'HS256',
    });

    const token = createTestSupabaseJwt(
      {
        sub: validSub,
        user_metadata: { role: 'SuperAdmin', tenant_id: 'forged-tenant' },
        app_metadata: { role: 'Owner' },
      },
      { secret: defaultSecret },
    );

    const verified = await verifier.verify(token);
    // Verified result exposes verified identity claims (sub, sessionId),
    // and does NOT set authorization roles based on user_metadata.
    assert.equal(verified.sub, validSub);
    assert.equal(verified.role, 'authenticated'); // provider JWT role, not ASSO role
    // rawClaims contains user_metadata but ASSO authorization ignores it
    assert.equal(verified.rawClaims.user_metadata.role, 'SuperAdmin');
  });

  it('rejects a JWT missing session_id claim with 401 missing_provider_session_id', async () => {
    const verifier = new SupabaseJwtVerifier({
      secret: defaultSecret,
      algorithm: 'HS256',
    });

    const token = createTestSupabaseJwt(
      {
        sub: validSub,
        session_id: '',
      },
      { secret: defaultSecret },
    );

    await assert.rejects(
      async () => await verifier.verify(token),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'missing_provider_session_id');
        return true;
      },
    );
  });

  it('rejects a JWT with non-UUID session_id claim with 401 invalid_provider_session_id', async () => {
    const verifier = new SupabaseJwtVerifier({
      secret: defaultSecret,
      algorithm: 'HS256',
    });

    const token = createTestSupabaseJwt(
      {
        sub: validSub,
        session_id: 'not-a-valid-uuid-session-id',
      },
      { secret: defaultSecret },
    );

    await assert.rejects(
      async () => await verifier.verify(token),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'invalid_provider_session_id');
        return true;
      },
    );
  });

  it('rejects a JWT missing auth_time claim with 401 missing_jwt_auth_time', async () => {
    const verifier = new SupabaseJwtVerifier({
      secret: defaultSecret,
      algorithm: 'HS256',
    });

    const token = createTestSupabaseJwt(
      {
        sub: validSub,
        session_id: validSessionId,
        auth_time: null,
      },
      { secret: defaultSecret },
    );

    await assert.rejects(
      async () => await verifier.verify(token),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'missing_jwt_auth_time');
        return true;
      },
    );
  });

  it('fails closed in production environment if SUPABASE_JWT_ISSUER is missing', async () => {
    const prevEnv = process.env.NODE_ENV;
    const prevIssuer = process.env.SUPABASE_JWT_ISSUER;
    process.env.NODE_ENV = 'production';
    delete process.env.SUPABASE_JWT_ISSUER;

    try {
      assert.throws(
        () =>
          new SupabaseJwtVerifier({
            secret: defaultSecret,
            algorithm: 'HS256',
          }),
        (err) => {
          assert(err instanceof DomainError);
          assert.equal(err.code, 'missing_jwt_issuer_config');
          assert.equal(err.statusCode, 500);
          return true;
        },
      );
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevIssuer !== undefined) {
        process.env.SUPABASE_JWT_ISSUER = prevIssuer;
      }
    }
  });

  it('fails closed in production environment if signing secret is missing', async () => {
    const prevEnv = process.env.NODE_ENV;
    const prevSecret = process.env.SUPABASE_JWT_SECRET;
    process.env.NODE_ENV = 'production';
    delete process.env.SUPABASE_JWT_SECRET;

    try {
      assert.throws(
        () =>
          new SupabaseJwtVerifier({
            issuer: 'https://actual-project.supabase.co/auth/v1',
            algorithm: 'HS256',
          }),
        (err) => {
          assert(err instanceof DomainError);
          assert.equal(err.code, 'missing_jwt_signing_config');
          assert.equal(err.statusCode, 500);
          return true;
        },
      );
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevSecret !== undefined) {
        process.env.SUPABASE_JWT_SECRET = prevSecret;
      }
    }
  });

  it('fails closed at verify time if signing secret or public key is completely missing', async () => {
    const verifier = new SupabaseJwtVerifier({
      secret: '',
      algorithm: 'HS256',
    });

    const token = createTestSupabaseJwt(
      { sub: validSub, session_id: validSessionId },
      { secret: defaultSecret },
    );

    await assert.rejects(
      async () => await verifier.verify(token),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'missing_jwt_signing_config');
        assert.equal(err.statusCode, 500);
        return true;
      },
    );
  });
});

describe('Supabase JWKS Asymmetric Verification Suite (PO-DIR-ASSO-DEVELOPMENT-ENABLEMENT-SOURCE-ONLY-01 §4)', async () => {
  const jose = await import('jose');
  const validSub = 'e0000000-0000-0000-0000-000000000001';
  const validSessionId = 'c0000000-0000-0000-0000-000000000001';
  const devProjectRef = 'testdevref1234567890';
  const issuer = `https://${devProjectRef}.supabase.co/auth/v1`;
  const jwksUri = `${issuer}/.well-known/jwks.json`;

  // Generate test key pairs
  const keyPair1 = await jose.generateKeyPair('RS256');
  const jwk1 = await jose.exportJWK(keyPair1.publicKey);
  jwk1.kid = 'dev-key-1';
  jwk1.alg = 'RS256';
  jwk1.use = 'sig';

  const keyPair2 = await jose.generateKeyPair('RS256');
  const jwk2 = await jose.exportJWK(keyPair2.publicKey);
  jwk2.kid = 'dev-key-2';
  jwk2.alg = 'RS256';
  jwk2.use = 'sig';

  const esKeyPair = await jose.generateKeyPair('ES256');
  const esJwk = await jose.exportJWK(esKeyPair.publicKey);
  esJwk.kid = 'dev-es-key-1';
  esJwk.alg = 'ES256';
  esJwk.use = 'sig';

  // Helper to generate JWKS-compatible token using jose
  async function signJwksToken(claims = {}, headerOverrides = {}, key = keyPair1.privateKey) {
    const now = Math.floor(Date.now() / 1000);
    const builder = new jose.SignJWT({
      sub: validSub,
      session_id: validSessionId,
      auth_time: now,
      role: 'authenticated',
      ...claims,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'dev-key-1', typ: 'JWT', ...headerOverrides })
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .setAudience('authenticated')
      .setIssuer(issuer);

    return await builder.sign(key);
  }

  it('1. Successfully verifies a valid JWT with recognized kid from JWKS', async () => {
    let fetchCalled = false;
    const customFetch = async () => {
      fetchCalled = true;
      return new Response(JSON.stringify({ keys: [jwk1] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const verifier = new SupabaseJwtVerifier({
      mode: 'jwks',
      projectRef: devProjectRef,
      customFetch,
    });

    const token = await signJwksToken({ email: 'staff@test.com' });
    const verified = await verifier.verify(token);

    assert.equal(verified.sub, validSub);
    assert.equal(verified.sessionId, validSessionId);
    assert.equal(verified.email, 'staff@test.com');
    assert.ok(fetchCalled, 'JWKS fetch must be invoked');
  });

  it('2. Rejects JWT with invalid cryptographic signature', async () => {
    const customFetch = async () =>
      new Response(JSON.stringify({ keys: [jwk1] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });

    const verifier = new SupabaseJwtVerifier({
      mode: 'jwks',
      projectRef: devProjectRef,
      customFetch,
    });

    // Sign with keyPair2 but claim kid: dev-key-1
    const tamperedToken = await signJwksToken({}, { kid: 'dev-key-1' }, keyPair2.privateKey);

    await assert.rejects(
      async () => await verifier.verify(tamperedToken),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'invalid_jwt_signature');
        assert.equal(err.statusCode, 401);
        return true;
      },
    );
  });

  it('3. Rejects JWT with unknown kid not in JWKS', async () => {
    const customFetch = async () =>
      new Response(JSON.stringify({ keys: [jwk1] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });

    const verifier = new SupabaseJwtVerifier({
      mode: 'jwks',
      projectRef: devProjectRef,
      customFetch,
      jwksCooldownMs: 0,
    });

    const unknownKidToken = await signJwksToken({}, { kid: 'non-existent-kid' });

    await assert.rejects(
      async () => await verifier.verify(unknownKidToken),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'invalid_jwt_kid');
        assert.equal(err.statusCode, 401);
        return true;
      },
    );
  });

  it('4. Successfully handles key rotation and refreshed JWKS on new kid', async () => {
    let fetchCount = 0;
    let currentKeys = [jwk1];

    const customFetch = async () => {
      fetchCount++;
      return new Response(JSON.stringify({ keys: currentKeys }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const verifier = new SupabaseJwtVerifier({
      mode: 'jwks',
      projectRef: devProjectRef,
      customFetch,
      jwksCooldownMs: 0,
    });

    // First verification with key 1
    const token1 = await signJwksToken({ email: 'key1@test.com' }, { kid: 'dev-key-1' }, keyPair1.privateKey);
    const verified1 = await verifier.verify(token1);
    assert.equal(verified1.email, 'key1@test.com');
    assert.equal(fetchCount, 1);

    // Key rotation occurs in Supabase Auth: key 2 added to JWKS
    currentKeys = [jwk1, jwk2];

    // Token signed with rotated key 2
    const token2 = await signJwksToken({ email: 'key2@test.com' }, { kid: 'dev-key-2' }, keyPair2.privateKey);
    const verified2 = await verifier.verify(token2);
    assert.equal(verified2.email, 'key2@test.com');
    assert.equal(fetchCount, 2, 'JWKS cache must reload when unknown kid is encountered');
  });

  it('5. Rejects expired JWT in JWKS mode', async () => {
    const customFetch = async () =>
      new Response(JSON.stringify({ keys: [jwk1] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });

    const verifier = new SupabaseJwtVerifier({
      mode: 'jwks',
      projectRef: devProjectRef,
      customFetch,
    });

    const now = Math.floor(Date.now() / 1000);
    const expiredToken = await new jose.SignJWT({
      sub: validSub,
      session_id: validSessionId,
      auth_time: now - 3600,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'dev-key-1' })
      .setIssuedAt(now - 3600)
      .setExpirationTime(now - 100)
      .setAudience('authenticated')
      .setIssuer(issuer)
      .sign(keyPair1.privateKey);

    await assert.rejects(
      async () => await verifier.verify(expiredToken),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'jwt_expired');
        assert.equal(err.statusCode, 401);
        return true;
      },
    );
  });

  it('6. Rejects JWT with wrong issuer in JWKS mode', async () => {
    const customFetch = async () =>
      new Response(JSON.stringify({ keys: [jwk1] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });

    const verifier = new SupabaseJwtVerifier({
      mode: 'jwks',
      projectRef: devProjectRef,
      customFetch,
    });

    const token = await new jose.SignJWT({
      sub: validSub,
      session_id: validSessionId,
      auth_time: Math.floor(Date.now() / 1000),
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'dev-key-1' })
      .setIssuedAt()
      .setExpirationTime('1h')
      .setAudience('authenticated')
      .setIssuer('https://malicious-issuer.supabase.co/auth/v1')
      .sign(keyPair1.privateKey);

    await assert.rejects(
      async () => await verifier.verify(token),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'invalid_jwt_issuer');
        assert.equal(err.statusCode, 401);
        return true;
      },
    );
  });

  it('7. Rejects JWT with wrong audience in JWKS mode', async () => {
    const customFetch = async () =>
      new Response(JSON.stringify({ keys: [jwk1] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });

    const verifier = new SupabaseJwtVerifier({
      mode: 'jwks',
      projectRef: devProjectRef,
      customFetch,
    });

    const token = await new jose.SignJWT({
      sub: validSub,
      session_id: validSessionId,
      auth_time: Math.floor(Date.now() / 1000),
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'dev-key-1' })
      .setIssuedAt()
      .setExpirationTime('1h')
      .setAudience('anon_public_client')
      .setIssuer(issuer)
      .sign(keyPair1.privateKey);

    await assert.rejects(
      async () => await verifier.verify(token),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'invalid_jwt_audience');
        assert.equal(err.statusCode, 401);
        return true;
      },
    );
  });

  it('8. Rejects unsupported algorithm (none or HS256) in JWKS mode', async () => {
    const customFetch = async () =>
      new Response(JSON.stringify({ keys: [jwk1] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });

    const verifier = new SupabaseJwtVerifier({
      mode: 'jwks',
      projectRef: devProjectRef,
      customFetch,
    });

    // Attempt HS256 token in JWKS mode
    const hsToken = createTestSupabaseJwt(
      { sub: validSub, session_id: validSessionId },
      { secret: 'some_random_secret_32_characters_minimum!' },
    );

    await assert.rejects(
      async () => await verifier.verify(hsToken),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'unsupported_jwt_algorithm');
        assert.equal(err.statusCode, 401);
        return true;
      },
    );

    // Attempt none algorithm
    const noneToken = createTestSupabaseJwt(
      { sub: validSub, session_id: validSessionId },
      { algorithm: 'none' },
    );

    await assert.rejects(
      async () => await verifier.verify(noneToken),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'unsupported_jwt_algorithm');
        assert.equal(err.statusCode, 401);
        return true;
      },
    );
  });

  it('9. Rejects and fails closed on malformed JWKS response', async () => {
    const customFetch = async () =>
      new Response('Invalid non-json or corrupt payload', {
        status: 200,
        headers: { 'content-type': 'text/plain' },
      });

    const verifier = new SupabaseJwtVerifier({
      mode: 'jwks',
      projectRef: devProjectRef,
      customFetch,
    });

    const token = await signJwksToken();

    await assert.rejects(
      async () => await verifier.verify(token),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'jwks_fetch_failed');
        assert.equal(err.statusCode, 500);
        return true;
      },
    );
  });

  it('10. Rejects and fails closed on JWKS endpoint network failure', async () => {
    const customFetch = async () => {
      throw new Error('ECONNREFUSED / network timeout');
    };

    const verifier = new SupabaseJwtVerifier({
      mode: 'jwks',
      projectRef: devProjectRef,
      customFetch,
    });

    const token = await signJwksToken();

    await assert.rejects(
      async () => await verifier.verify(token),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'jwks_fetch_failed');
        assert.equal(err.statusCode, 500);
        return true;
      },
    );
  });

  it('11. Preserves explicitly configured legacy verification modes (legacy_hs256 and static_rs256)', async () => {
    // 11.1 Explicit legacy HS256 mode
    const hsSecret = 'legacy_secret_minimum_32_characters_length!';
    const hsVerifier = new SupabaseJwtVerifier({
      mode: 'legacy_hs256',
      secret: hsSecret,
    });

    const hsToken = createTestSupabaseJwt(
      { sub: validSub, session_id: validSessionId },
      { secret: hsSecret },
    );

    const hsVerified = await hsVerifier.verify(hsToken);
    assert.equal(hsVerified.sub, validSub);
    assert.equal(hsVerifier.mode, 'legacy_hs256');

    // 11.2 Explicit static RS256 mode using PEM public key
    const spkiPem = await jose.exportSPKI(keyPair1.publicKey);
    const rsVerifier = new SupabaseJwtVerifier({
      mode: 'static_rs256',
      publicKey: spkiPem,
    });

    const rsToken = await signJwksToken({}, { kid: 'static-key' }, keyPair1.privateKey);
    const rsVerified = await rsVerifier.verify(rsToken);
    assert.equal(rsVerified.sub, validSub);
    assert.equal(rsVerifier.mode, 'static_rs256');
  });

  it('12. In JWKS mode, never falls back to HS256 even when secret is configured', async () => {
    const customFetch = async () =>
      new Response(JSON.stringify({ keys: [jwk1] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });

    const fallbackSecret = 'configured_fallback_attempt_secret_32_chars!';
    const verifier = new SupabaseJwtVerifier({
      mode: 'jwks',
      projectRef: devProjectRef,
      secret: fallbackSecret,
      customFetch,
    });

    // An invalid RS256 token (signed with keyPair2 but claiming kid: dev-key-1)
    const badToken = await signJwksToken({}, { kid: 'dev-key-1' }, keyPair2.privateKey);

    await assert.rejects(
      async () => await verifier.verify(badToken),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'invalid_jwt_signature');
        assert.equal(err.statusCode, 401);
        return true;
      },
    );

    // Symmetric HS256 token signed with configured secret must still be rejected
    const hsToken = createTestSupabaseJwt(
      { sub: validSub, session_id: validSessionId },
      { secret: fallbackSecret },
    );

    await assert.rejects(
      async () => await verifier.verify(hsToken),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'unsupported_jwt_algorithm');
        assert.match(err.message, /Symmetric algorithm 'HS256' is strictly rejected in JWKS/);
        return true;
      },
    );
  });

  it('13. Rejects token with missing key ID (kid) in JWKS mode', async () => {
    const customFetch = async () =>
      new Response(JSON.stringify({ keys: [jwk1] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });

    const verifier = new SupabaseJwtVerifier({
      mode: 'jwks',
      projectRef: devProjectRef,
      customFetch,
    });

    // Create a token without kid in protected header
    const tokenWithoutKid = await new jose.SignJWT({
      sub: validSub,
      session_id: validSessionId,
      auth_time: Math.floor(Date.now() / 1000),
    })
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuedAt()
      .setExpirationTime('1h')
      .setAudience('authenticated')
      .setIssuer(issuer)
      .sign(keyPair1.privateKey);

    await assert.rejects(
      async () => await verifier.verify(tokenWithoutKid),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'invalid_jwt_kid');
        assert.match(err.message, /must contain a valid non-empty key ID/);
        return true;
      },
    );
  });

  it('14. Successfully verifies a valid ES256 (ECDSA P-256) token matching JWKS', async () => {
    const customFetch = async () =>
      new Response(JSON.stringify({ keys: [esJwk] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });

    const verifier = new SupabaseJwtVerifier({
      mode: 'jwks',
      projectRef: devProjectRef,
      customFetch,
    });

    const now = Math.floor(Date.now() / 1000);
    const esToken = await new jose.SignJWT({
      sub: validSub,
      session_id: validSessionId,
      email: 'es256-user@test.com',
      auth_time: now,
    })
      .setProtectedHeader({ alg: 'ES256', kid: 'dev-es-key-1' })
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .setAudience('authenticated')
      .setIssuer(issuer)
      .sign(esKeyPair.privateKey);

    const verified = await verifier.verify(esToken);
    assert.equal(verified.sub, validSub);
    assert.equal(verified.email, 'es256-user@test.com');
  });

  it('15. Rejects JWT with future nbf (not before) claim in JWKS mode', async () => {
    const customFetch = async () =>
      new Response(JSON.stringify({ keys: [jwk1] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });

    const verifier = new SupabaseJwtVerifier({
      mode: 'jwks',
      projectRef: devProjectRef,
      customFetch,
    });

    const now = Math.floor(Date.now() / 1000);
    const futureNbfToken = await new jose.SignJWT({
      sub: validSub,
      session_id: validSessionId,
      auth_time: now,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'dev-key-1' })
      .setIssuedAt(now)
      .setNotBefore(now + 1200)
      .setExpirationTime(now + 3600)
      .setAudience('authenticated')
      .setIssuer(issuer)
      .sign(keyPair1.privateKey);

    await assert.rejects(
      async () => await verifier.verify(futureNbfToken),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'jwt_not_yet_valid');
        assert.equal(err.statusCode, 401);
        return true;
      },
    );
  });

  it('16. Reuses cached JWKS without refetching for repeated valid kid requests', async () => {
    let fetchCount = 0;
    const customFetch = async () => {
      fetchCount++;
      return new Response(JSON.stringify({ keys: [jwk1] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const verifier = new SupabaseJwtVerifier({
      mode: 'jwks',
      projectRef: devProjectRef,
      customFetch,
      jwksCacheMaxAgeMs: 60_000,
    });

    const token = await signJwksToken({ email: 'cache@test.com' });
    const v1 = await verifier.verify(token);
    const v2 = await verifier.verify(token);

    assert.equal(v1.email, 'cache@test.com');
    assert.equal(v2.email, 'cache@test.com');
    assert.equal(fetchCount, 1, 'JWKS endpoint must be fetched once and served from cache thereafter');
  });
});

describe('SupabaseJwtVerifier Auth-Time & AMR Compatibility Suite', () => {
  const defaultSecret = 'test_supabase_jwt_secret_32_characters_minimum_length!';
  const validSub = 'e0000000-0000-0000-0000-000000000001';
  const validSessionId = 'c0000000-0000-0000-0000-000000000001';

  const makeVerifier = (clockToleranceSeconds = 0) =>
    new SupabaseJwtVerifier({
      secret: defaultSecret,
      algorithm: 'HS256',
      audience: 'authenticated',
      clockToleranceSeconds,
    });

  it('1. accepts a valid numeric top-level auth_time', async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = createTestSupabaseJwt(
      {
        sub: validSub,
        session_id: validSessionId,
        auth_time: now - 30,
      },
      { secret: defaultSecret },
    );

    const verified = await makeVerifier().verify(token);
    assert.equal(verified.authTime, now - 30);
  });

  it('2. accepts missing auth_time when amr has valid password authentication', async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = createTestSupabaseJwt(
      {
        sub: validSub,
        session_id: validSessionId,
        auth_time: null,
        amr: [{ method: 'password', timestamp: now - 45 }],
      },
      { secret: defaultSecret },
    );

    const verified = await makeVerifier().verify(token);
    assert.equal(verified.authTime, now - 45);
  });

  it('3. accepts missing auth_time when amr has valid oauth authentication', async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = createTestSupabaseJwt(
      {
        sub: validSub,
        session_id: validSessionId,
        auth_time: null,
        amr: [{ method: 'oauth', timestamp: now - 60 }],
      },
      { secret: defaultSecret },
    );

    const verified = await makeVerifier().verify(token);
    assert.equal(verified.authTime, now - 60);
  });

  it('4. accepts missing auth_time when amr has valid otp or totp authentication', async () => {
    const now = Math.floor(Date.now() / 1000);
    for (const method of ['otp', 'totp']) {
      const token = createTestSupabaseJwt(
        {
          sub: validSub,
          session_id: validSessionId,
          auth_time: null,
          amr: [{ method, timestamp: now - 20 }],
        },
        { secret: defaultSecret },
      );

      const verified = await makeVerifier().verify(token);
      assert.equal(verified.authTime, now - 20);
    }
  });

  it('5. resolves multiple legitimate MFA amr factors to latest completion timestamp', async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = createTestSupabaseJwt(
      {
        sub: validSub,
        session_id: validSessionId,
        auth_time: null,
        amr: [
          { method: 'password', timestamp: now - 120 },
          { method: 'totp', timestamp: now - 90 },
        ],
      },
      { secret: defaultSecret },
    );

    const verified = await makeVerifier().verify(token);
    assert.equal(verified.authTime, now - 90);
  });

  it('6. rejects amr containing only token_refresh with 401', async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = createTestSupabaseJwt(
      {
        sub: validSub,
        session_id: validSessionId,
        auth_time: null,
        amr: [{ method: 'token_refresh', timestamp: now - 10 }],
      },
      { secret: defaultSecret },
    );

    await assert.rejects(
      async () => await makeVerifier().verify(token),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'invalid_jwt_auth_time');
        assert.equal(err.statusCode, 401);
        return true;
      },
    );
  });

  it('7. excludes token_refresh when paired with password in amr', async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = createTestSupabaseJwt(
      {
        sub: validSub,
        session_id: validSessionId,
        auth_time: null,
        amr: [
          { method: 'password', timestamp: now - 3600 },
          { method: 'token_refresh', timestamp: now - 5 },
        ],
      },
      { secret: defaultSecret },
    );

    const verified = await makeVerifier().verify(token);
    assert.equal(verified.authTime, now - 3600);
  });

  it('8. rejects missing auth_time and missing amr even when iat is present (never substitutes iat)', async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = createTestSupabaseJwt(
      {
        sub: validSub,
        session_id: validSessionId,
        auth_time: null,
        iat: now - 15,
      },
      { secret: defaultSecret },
    );

    await assert.rejects(
      async () => await makeVerifier().verify(token),
      (err) => {
        assert(err instanceof DomainError);
        assert.equal(err.code, 'missing_jwt_auth_time');
        assert.equal(err.statusCode, 401);
        return true;
      },
    );
  });

  it('9. rejects empty or non-array amr claim with 401', async () => {
    for (const badAmr of [[], {}, 'password', 123]) {
      const token = createTestSupabaseJwt(
        {
          sub: validSub,
          session_id: validSessionId,
          auth_time: null,
          amr: badAmr,
        },
        { secret: defaultSecret },
      );

      await assert.rejects(
        async () => await makeVerifier().verify(token),
        (err) => {
          assert(err instanceof DomainError);
          assert.equal(err.code, 'invalid_jwt_auth_time');
          assert.equal(err.statusCode, 401);
          return true;
        },
      );
    }
  });

  it('10. rejects malformed amr entries with 401', async () => {
    const now = Math.floor(Date.now() / 1000);
    for (const badEntry of [null, 'password', [], { timestamp: now }, { method: '   ', timestamp: now }]) {
      const token = createTestSupabaseJwt(
        {
          sub: validSub,
          session_id: validSessionId,
          auth_time: null,
          amr: [badEntry],
        },
        { secret: defaultSecret },
      );

      await assert.rejects(
        async () => await makeVerifier().verify(token),
        (err) => {
          assert(err instanceof DomainError);
          assert.equal(err.code, 'invalid_jwt_auth_time');
          assert.equal(err.statusCode, 401);
          return true;
        },
      );
    }
  });

  it('11. rejects non-numeric or non-positive auth_time and amr timestamps with 401', async () => {
    const now = Math.floor(Date.now() / 1000);
    const badValues = [String(now), 0, -100, null];
    for (const badVal of badValues) {
      if (badVal !== null) {
        const tokenAuthTime = createTestSupabaseJwt(
          {
            sub: validSub,
            session_id: validSessionId,
            auth_time: badVal,
          },
          { secret: defaultSecret },
        );
        await assert.rejects(
          async () => await makeVerifier().verify(tokenAuthTime),
          (err) => err instanceof DomainError && err.code === 'invalid_jwt_auth_time' && err.statusCode === 401,
        );
      }

      const tokenAmr = createTestSupabaseJwt(
        {
          sub: validSub,
          session_id: validSessionId,
          auth_time: null,
          amr: [{ method: 'password', timestamp: badVal }],
        },
        { secret: defaultSecret },
      );
      await assert.rejects(
        async () => await makeVerifier().verify(tokenAmr),
        (err) => err instanceof DomainError && err.code === 'invalid_jwt_auth_time' && err.statusCode === 401,
      );
    }
  });

  it('12. rejects future auth_time and future amr timestamps beyond clock tolerance', async () => {
    const now = Math.floor(Date.now() / 1000);

    const futureAuthTimeToken = createTestSupabaseJwt(
      {
        sub: validSub,
        session_id: validSessionId,
        auth_time: now + 300,
      },
      { secret: defaultSecret },
    );

    await assert.rejects(
      async () => await makeVerifier(5).verify(futureAuthTimeToken),
      (err) => err instanceof DomainError && err.code === 'invalid_jwt_auth_time' && err.statusCode === 401,
    );

    const futureAmrToken = createTestSupabaseJwt(
      {
        sub: validSub,
        session_id: validSessionId,
        auth_time: null,
        amr: [{ method: 'password', timestamp: now + 300 }],
      },
      { secret: defaultSecret },
    );

    await assert.rejects(
      async () => await makeVerifier(5).verify(futureAmrToken),
      (err) => err instanceof DomainError && err.code === 'invalid_jwt_auth_time' && err.statusCode === 401,
    );
  });

  it('13. preserves exp, iss, aud, and session_id validations when amr is valid', async () => {
    const now = Math.floor(Date.now() / 1000);
    const verifier = new SupabaseJwtVerifier({
      secret: defaultSecret,
      algorithm: 'HS256',
      audience: 'authenticated',
      issuer: 'https://yznwzcouhqgnovwqcgla.supabase.co/auth/v1',
    });

    const expiredAmrToken = createTestSupabaseJwt(
      {
        sub: validSub,
        session_id: validSessionId,
        auth_time: null,
        amr: [{ method: 'password', timestamp: now - 30 }],
        exp: now - 10,
        iss: 'https://yznwzcouhqgnovwqcgla.supabase.co/auth/v1',
      },
      { secret: defaultSecret },
    );
    await assert.rejects(
      async () => await verifier.verify(expiredAmrToken),
      (err) => err instanceof DomainError && err.code === 'jwt_expired' && err.statusCode === 401,
    );

    const badIssAmrToken = createTestSupabaseJwt(
      {
        sub: validSub,
        session_id: validSessionId,
        auth_time: null,
        amr: [{ method: 'password', timestamp: now - 30 }],
        iss: 'https://wrong-project.supabase.co/auth/v1',
      },
      { secret: defaultSecret },
    );
    await assert.rejects(
      async () => await verifier.verify(badIssAmrToken),
      (err) => err instanceof DomainError && err.code === 'invalid_jwt_issuer' && err.statusCode === 401,
    );

    const badSessionIdAmrToken = createTestSupabaseJwt(
      {
        sub: validSub,
        session_id: 'not-a-uuid',
        auth_time: null,
        amr: [{ method: 'password', timestamp: now - 30 }],
        iss: 'https://yznwzcouhqgnovwqcgla.supabase.co/auth/v1',
      },
      { secret: defaultSecret },
    );
    await assert.rejects(
      async () => await verifier.verify(badSessionIdAmrToken),
      (err) => err instanceof DomainError && err.code === 'invalid_provider_session_id' && err.statusCode === 401,
    );
  });
});


