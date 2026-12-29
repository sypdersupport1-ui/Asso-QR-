import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateDevelopmentDatabaseTarget,
  validateEnvironmentProjectConsistency,
  assertProductionConfigurationValid,
  DevelopmentTargetSafetyError,
  APPROVED_DEV_PROJECT_REF,
} from '../infra/development-guard.ts';

describe('Development Target Safety Guard Test Suite (Option B: Positive Whitelist)', () => {
  const validDevRef = APPROVED_DEV_PROJECT_REF; // 'yznwzcouhqgnovwqcgla'
  const knownProdRef = 'prodprojectreference01'; // Distinct simulated production project
  const unknownDevRef = 'unknownproject999999';

  const validDirectRuntimeUrl = `postgresql://asso_app_user:secret_pass@db.${validDevRef}.supabase.co:5432/postgres?sslmode=require`;
  const validDirectAdminUrl = `postgresql://postgres:secret_pass@db.${validDevRef}.supabase.co:5432/postgres?sslmode=require`;
  const validPoolerRuntimeUrl = `postgresql://asso_app_user.${validDevRef}:secret_pass@aws-0-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require`;
  const validPoolerAdminUrl = `postgresql://postgres.${validDevRef}:secret_pass@aws-0-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require`;
  const validSupabaseUrl = `https://${validDevRef}.supabase.co`;

  // ─── 1. DEVELOPMENT PROJECT ACCEPTED WITHOUT PRODUCTION REFERENCE ──────────

  it('1. Development project accepted without production reference (Option B Core)', () => {
    const originalEnv = process.env.KNOWN_PRODUCTION_PROJECT_REF;
    delete process.env.KNOWN_PRODUCTION_PROJECT_REF;

    try {
      const validated = validateDevelopmentDatabaseTarget({
        entryPoint: 'runtime',
        connectionUrl: validPoolerRuntimeUrl,
        supabaseUrl: validSupabaseUrl,
        devProjectRef: validDevRef,
        nodeEnv: 'development',
        // knownProductionProjectRef intentionally omitted
      });

      assert.equal(validated.devProjectRef, APPROVED_DEV_PROJECT_REF);
      assert.equal(validated.connectionMode, 'session_pooler');
      assert.equal(validated.role, `asso_app_user.${validDevRef}`);
      assert.equal(validated.port, 5432);
      assert.equal(validated.sslRequired, true);
    } finally {
      if (originalEnv) process.env.KNOWN_PRODUCTION_PROJECT_REF = originalEnv;
    }
  });

  it('2. assertProductionConfigurationValid returns undefined when absent or whitespace', () => {
    assert.equal(assertProductionConfigurationValid(undefined), undefined);
    assert.equal(assertProductionConfigurationValid(''), undefined);
    assert.equal(assertProductionConfigurationValid('   '), undefined);
  });

  // ─── 2. DEVELOPMENT PROJECT ACCEPTED WITH VALID PRODUCTION REFERENCE ───────

  it('3. Development project accepted with a valid distinct production reference', () => {
    const validated = validateDevelopmentDatabaseTarget({
      entryPoint: 'runtime',
      connectionUrl: validPoolerRuntimeUrl,
      supabaseUrl: validSupabaseUrl,
      devProjectRef: validDevRef,
      knownProductionProjectRef: knownProdRef,
      nodeEnv: 'development',
    });

    assert.equal(validated.devProjectRef, APPROVED_DEV_PROJECT_REF);
    assert.equal(validated.connectionMode, 'session_pooler');
    assert.equal(validated.role, `asso_app_user.${validDevRef}`);
  });

  // ─── 3. UNKNOWN PROJECTS REJECTED ──────────────────────────────────────────

  it('4. Unknown project references are strictly rejected (positive whitelist enforcement)', () => {
    assert.throws(
      () =>
        validateDevelopmentDatabaseTarget({
          entryPoint: 'runtime',
          connectionUrl: `postgresql://asso_app_user.${unknownDevRef}:secret@aws-0-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require`,
          devProjectRef: unknownDevRef,
          nodeEnv: 'development',
        }),
      (err) => {
        assert(err instanceof DevelopmentTargetSafetyError);
        assert.equal(err.code, 'UNKNOWN_DEV_PROJECT_REF');
        return true;
      },
    );
  });

  // ─── 4. PRODUCTION TARGETS REJECTED WHEN CONFIGURED ────────────────────────

  it('5. Production targets rejected when production reference is configured', () => {
    // Attempting to supply connection URL containing the configured production reference
    assert.throws(
      () =>
        validateDevelopmentDatabaseTarget({
          entryPoint: 'runtime',
          connectionUrl: `postgresql://asso_app_user:secret@db.${knownProdRef}.supabase.co:5432/postgres?sslmode=require`,
          devProjectRef: validDevRef,
          knownProductionProjectRef: knownProdRef,
          nodeEnv: 'development',
        }),
      (err) => {
        assert(err instanceof DevelopmentTargetSafetyError);
        assert.equal(err.code, 'PRODUCTION_TARGET_REJECTED');
        return true;
      },
    );

    // Supplying Supabase URL containing production reference
    assert.throws(
      () =>
        validateDevelopmentDatabaseTarget({
          entryPoint: 'runtime',
          connectionUrl: validPoolerRuntimeUrl,
          supabaseUrl: `https://${knownProdRef}.supabase.co`,
          devProjectRef: validDevRef,
          knownProductionProjectRef: knownProdRef,
          nodeEnv: 'development',
        }),
      (err) => {
        assert(err instanceof DevelopmentTargetSafetyError);
        assert.equal(err.code, 'PRODUCTION_TARGET_REJECTED');
        return true;
      },
    );
  });

  // ─── 5. PRODUCTION REFERENCE COLLISION REJECTED ────────────────────────────

  it('6. Production reference collision rejected (cannot be identical to Development)', () => {
    assert.throws(
      () =>
        validateDevelopmentDatabaseTarget({
          entryPoint: 'runtime',
          connectionUrl: validPoolerRuntimeUrl,
          devProjectRef: validDevRef,
          knownProductionProjectRef: APPROVED_DEV_PROJECT_REF, // Collision
          nodeEnv: 'development',
        }),
      (err) => {
        assert(err instanceof DevelopmentTargetSafetyError);
        assert.equal(err.code, 'INVALID_PRODUCTION_CONFIG');
        return true;
      },
    );
  });

  // ─── 6. INVALID HOSTNAME AND POOLER USERNAME REJECTED ──────────────────────

  it('7. Invalid hostname rejected (not direct dev host and not pooler)', () => {
    assert.throws(
      () =>
        validateDevelopmentDatabaseTarget({
          entryPoint: 'runtime',
          connectionUrl: `postgresql://asso_app_user:pass@arbitrary-host.com:5432/postgres?sslmode=require`,
          devProjectRef: validDevRef,
          nodeEnv: 'development',
        }),
      (err) => {
        assert(err instanceof DevelopmentTargetSafetyError);
        assert.equal(err.code, 'UNKNOWN_TARGET_HOST');
        return true;
      },
    );
  });

  it('8. Invalid pooler username rejected on session pooler', () => {
    // Missing project ref suffix in pooler username
    assert.throws(
      () =>
        validateDevelopmentDatabaseTarget({
          entryPoint: 'runtime',
          connectionUrl: `postgresql://asso_app_user:pass@aws-0-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require`,
          devProjectRef: validDevRef,
          nodeEnv: 'development',
        }),
      (err) => {
        assert(err instanceof DevelopmentTargetSafetyError);
        assert.equal(err.code, 'INVALID_POOLER_USERNAME');
        return true;
      },
    );

    // Mismatched project ref suffix in pooler username
    assert.throws(
      () =>
        validateDevelopmentDatabaseTarget({
          entryPoint: 'runtime',
          connectionUrl: `postgresql://asso_app_user.otherref:pass@aws-0-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require`,
          devProjectRef: validDevRef,
          nodeEnv: 'development',
        }),
      (err) => {
        assert(err instanceof DevelopmentTargetSafetyError);
        assert.equal(err.code, 'INVALID_POOLER_USERNAME');
        return true;
      },
    );
  });

  // ─── 7. TRANSACTION POOLER REJECTED ────────────────────────────────────────

  it('9. Strictly rejects Transaction Pooler (port 6543)', () => {
    const txPoolerUrl = `postgresql://asso_app_user.${validDevRef}:pass@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?sslmode=require`;
    assert.throws(
      () =>
        validateDevelopmentDatabaseTarget({
          entryPoint: 'runtime',
          connectionUrl: txPoolerUrl,
          devProjectRef: validDevRef,
          nodeEnv: 'development',
        }),
      (err) => {
        assert(err instanceof DevelopmentTargetSafetyError);
        assert.equal(err.code, 'TRANSACTION_POOLER_REJECTED');
        return true;
      },
    );
  });

  // ─── 8. MISSING DEVELOPMENT REFERENCE REJECTED ─────────────────────────────

  it('10. Rejects missing or empty SUPABASE_DEV_PROJECT_REF', () => {
    assert.throws(
      () =>
        validateDevelopmentDatabaseTarget({
          entryPoint: 'runtime',
          connectionUrl: validPoolerRuntimeUrl,
          devProjectRef: '',
          nodeEnv: 'development',
        }),
      (err) => {
        assert(err instanceof DevelopmentTargetSafetyError);
        assert.equal(err.code, 'MISSING_DEV_PROJECT_REF');
        return true;
      },
    );
  });

  // ─── 9. SSL AND ROLE RESTRICTIONS PRESERVED ────────────────────────────────

  it('11. Rejects remote connection without explicit SSL', () => {
    const nonSslUrl = `postgresql://asso_app_user.${validDevRef}:pass@aws-0-ap-south-1.pooler.supabase.com:5432/postgres`;
    assert.throws(
      () =>
        validateDevelopmentDatabaseTarget({
          entryPoint: 'runtime',
          connectionUrl: nonSslUrl,
          devProjectRef: validDevRef,
          nodeEnv: 'development',
        }),
      (err) => {
        assert(err instanceof DevelopmentTargetSafetyError);
        assert.equal(err.code, 'SSL_REQUIRED');
        return true;
      },
    );
  });

  it('12. Rejects administrative user postgres for Fastify API runtime on Session Pooler', () => {
    assert.throws(
      () =>
        validateDevelopmentDatabaseTarget({
          entryPoint: 'runtime',
          connectionUrl: validPoolerAdminUrl,
          devProjectRef: validDevRef,
          nodeEnv: 'development',
        }),
      (err) => {
        assert(err instanceof DevelopmentTargetSafetyError);
        assert.equal(err.code, 'INVALID_RUNTIME_ROLE');
        return true;
      },
    );
  });

  it('13. Rejects application user asso_app_user for migration or seed entry points on Session Pooler', () => {
    for (const entryPoint of ['migration', 'seed']) {
      assert.throws(
        () =>
          validateDevelopmentDatabaseTarget({
            entryPoint,
            connectionUrl: validPoolerRuntimeUrl,
            devProjectRef: validDevRef,
            nodeEnv: 'development',
          }),
        (err) => {
          assert(err instanceof DevelopmentTargetSafetyError);
          assert.equal(err.code, 'INVALID_POOLER_USERNAME');
          return true;
        },
      );
    }
  });

  // ─── 10. CROSS-PROJECT URLS REJECTED ───────────────────────────────────────

  it('14. Cross-project database URLs are rejected (split-brain detection)', () => {
    const mismatchedMigrationUrl = `postgresql://postgres.otherproject999:secret@aws-0-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require`;
    assert.throws(
      () => {
        validateEnvironmentProjectConsistency({
          NODE_ENV: 'development',
          SUPABASE_DEV_PROJECT_REF: validDevRef,
          SUPABASE_URL: validSupabaseUrl,
          APP_DATABASE_URL: validPoolerRuntimeUrl,
          MIGRATION_DATABASE_URL: mismatchedMigrationUrl,
        });
      },
      (err) => {
        assert(err instanceof DevelopmentTargetSafetyError);
        assert.equal(err.code, 'INVALID_POOLER_USERNAME');
        return true;
      },
    );
  });

  it('15. Environment consistency succeeds without production reference', () => {
    assert.doesNotThrow(() => {
      validateEnvironmentProjectConsistency({
        NODE_ENV: 'development',
        SUPABASE_DEV_PROJECT_REF: validDevRef,
        SUPABASE_URL: validSupabaseUrl,
        APP_DATABASE_URL: validPoolerRuntimeUrl,
        MIGRATION_DATABASE_URL: validPoolerAdminUrl,
      });
    });
  });

  // ─── 11. ADDITIONAL SECURITY & PROTOCOL INVARIANTS ─────────────────────────

  it('16. Rejects Direct database hostname (db.<ref>.supabase.co) on port 5432 for runtime, migration, and seed', () => {
    for (const [entryPoint, url] of [
      ['runtime', validDirectRuntimeUrl],
      ['migration', validDirectAdminUrl],
      ['seed', validDirectAdminUrl],
    ]) {
      assert.throws(
        () =>
          validateDevelopmentDatabaseTarget({
            entryPoint,
            connectionUrl: url,
            supabaseUrl: validSupabaseUrl,
            devProjectRef: validDevRef,
            nodeEnv: 'development',
          }),
        (err) => {
          assert(err instanceof DevelopmentTargetSafetyError);
          assert.equal(err.code, 'DIRECT_CONNECTION_REJECTED');
          return true;
        },
      );
    }
  });

  it('17. Successfully validates Session Pooler (port 5432) for runtime, migration, and seed', () => {
    const runtimeTarget = validateDevelopmentDatabaseTarget({
      entryPoint: 'runtime',
      connectionUrl: validPoolerRuntimeUrl,
      supabaseUrl: validSupabaseUrl,
      devProjectRef: validDevRef,
      nodeEnv: 'development',
    });
    assert.equal(runtimeTarget.connectionMode, 'session_pooler');
    assert.equal(runtimeTarget.role, `asso_app_user.${validDevRef}`);
    assert.equal(runtimeTarget.port, 5432);

    const migrationTarget = validateDevelopmentDatabaseTarget({
      entryPoint: 'migration',
      connectionUrl: validPoolerAdminUrl,
      devProjectRef: validDevRef,
      nodeEnv: 'development',
    });
    assert.equal(migrationTarget.connectionMode, 'session_pooler');
    assert.equal(migrationTarget.role, `postgres.${validDevRef}`);
    assert.equal(migrationTarget.port, 5432);
  });

  it('18. Successfully validates Session Pooler Connection for seeding process', () => {
    const validated = validateDevelopmentDatabaseTarget({
      entryPoint: 'seed',
      connectionUrl: validPoolerAdminUrl,
      devProjectRef: validDevRef,
      nodeEnv: 'development',
    });

    assert.equal(validated.devProjectRef, APPROVED_DEV_PROJECT_REF);
    assert.equal(validated.connectionMode, 'session_pooler');
    assert.equal(validated.role, `postgres.${validDevRef}`);
  });

  it('19. Rejects invalid database name on Session Pooler', () => {
    const wrongDbUrl = `postgresql://asso_app_user.${validDevRef}:pass@aws-0-ap-south-1.pooler.supabase.com:5432/my_custom_db?sslmode=require`;
    assert.throws(
      () =>
        validateDevelopmentDatabaseTarget({
          entryPoint: 'runtime',
          connectionUrl: wrongDbUrl,
          devProjectRef: validDevRef,
          nodeEnv: 'development',
        }),
      (err) => {
        assert(err instanceof DevelopmentTargetSafetyError);
        assert.equal(err.code, 'INVALID_DATABASE_NAME');
        return true;
      },
    );
  });

  it('20. Redacts password from error message when validation fails', () => {
    const sensitiveUrl = `postgresql://malicious_role:SUPER_SECRET_PASSWORD_123@aws-0-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require`;
    try {
      validateDevelopmentDatabaseTarget({
        entryPoint: 'runtime',
        connectionUrl: sensitiveUrl,
        devProjectRef: validDevRef,
        nodeEnv: 'development',
      });
      assert.fail('Should have thrown');
    } catch (err) {
      assert(err instanceof DevelopmentTargetSafetyError);
      assert.ok(!err.message.includes('SUPER_SECRET_PASSWORD_123'));
    }
  });

  it('21. Rejects execution when NODE_ENV is production', () => {
    assert.throws(
      () =>
        validateDevelopmentDatabaseTarget({
          entryPoint: 'runtime',
          connectionUrl: validPoolerRuntimeUrl,
          devProjectRef: validDevRef,
          nodeEnv: 'production',
        }),
      (err) => {
        assert(err instanceof DevelopmentTargetSafetyError);
        assert.equal(err.code, 'INVALID_NODE_ENV');
        return true;
      },
    );
  });

  it('22. Rejects spoofed pooler hostnames (suffix/subdomain bypass attempts)', () => {
    for (const spoofHost of ['pooler.supabase.com.evil.com', 'evil-pooler.supabase.com']) {
      assert.throws(
        () =>
          validateDevelopmentDatabaseTarget({
            entryPoint: 'runtime',
            connectionUrl: `postgresql://asso_app_user.${validDevRef}:pass@${spoofHost}:5432/postgres?sslmode=require`,
            devProjectRef: validDevRef,
            nodeEnv: 'development',
          }),
        (err) => {
          assert(err instanceof DevelopmentTargetSafetyError);
          assert.equal(err.code, 'UNKNOWN_TARGET_HOST');
          return true;
        },
      );
    }
  });

  it('23. Rejects spoofed SUPABASE_URL hostnames containing devProjectRef as substring', () => {
    for (const spoofUrl of [
      `https://${validDevRef}.supabase.co.evil.com`,
      `https://evil-${validDevRef}.supabase.co`,
    ]) {
      assert.throws(
        () =>
          validateDevelopmentDatabaseTarget({
            entryPoint: 'runtime',
            connectionUrl: validPoolerRuntimeUrl,
            supabaseUrl: spoofUrl,
            devProjectRef: validDevRef,
            nodeEnv: 'development',
          }),
        (err) => {
          assert(err instanceof DevelopmentTargetSafetyError);
          assert.equal(err.code, 'SUPABASE_URL_MISMATCH');
          return true;
        },
      );
    }
  });

  it('24. Rejects Transaction Pooler (port 6543) across runtime, migration, and seed', () => {
    for (const [entryPoint, url] of [
      ['runtime', `postgresql://asso_app_user.${validDevRef}:pass@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?sslmode=require`],
      ['migration', `postgresql://postgres.${validDevRef}:pass@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?sslmode=require`],
      ['seed', `postgresql://postgres.${validDevRef}:pass@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?sslmode=require`],
    ]) {
      assert.throws(
        () =>
          validateDevelopmentDatabaseTarget({
            entryPoint,
            connectionUrl: url,
            devProjectRef: validDevRef,
            nodeEnv: 'development',
          }),
        (err) => {
          assert(err instanceof DevelopmentTargetSafetyError);
          assert.equal(err.code, 'TRANSACTION_POOLER_REJECTED');
          return true;
        },
      );
    }
  });

  it('25. Rejects DIRECT_URL or DATABASE_URL fallback pointing to direct host in consistency check', () => {
    assert.throws(
      () =>
        validateEnvironmentProjectConsistency({
          NODE_ENV: 'development',
          SUPABASE_DEV_PROJECT_REF: validDevRef,
          DIRECT_URL: validDirectAdminUrl,
        }),
      (err) => {
        assert(err instanceof DevelopmentTargetSafetyError);
        assert.equal(err.code, 'DIRECT_CONNECTION_REJECTED');
        return true;
      },
    );
  });

  // PO-DIR-VERCEL-PREVIEW-DEVELOPMENT-GUARD-FIX-01: 10-case Environment Classification Test Matrix
  it('26. Environment Classification Matrix: Vercel Preview Demo PASS vs Production/Mismatch/Unknown/Local-Prod BLOCKED', () => {
    const validSupabaseUrl = `https://${validDevRef}.supabase.co`;

    // Case 1: Local development + authorized dev DB -> PASS
    const localDev = validateDevelopmentDatabaseTarget({
      entryPoint: 'runtime',
      connectionUrl: validPoolerRuntimeUrl,
      supabaseUrl: validSupabaseUrl,
      devProjectRef: validDevRef,
      nodeEnv: 'development',
      vercelEnv: '',
      deployEnv: '',
    });
    assert.equal(localDev.deploymentClassification, 'local_development');

    // Case 2: Test environment -> PASS
    const testEnv = validateDevelopmentDatabaseTarget({
      entryPoint: 'runtime',
      connectionUrl: validPoolerRuntimeUrl,
      devProjectRef: validDevRef,
      nodeEnv: 'test',
      vercelEnv: '',
      deployEnv: '',
    });
    assert.equal(testEnv.deploymentClassification, 'test');

    // Case 3: Vercel Preview + NODE_ENV=production + VERCEL=1 + correct demo configuration -> PASS
    const previewEnv = validateDevelopmentDatabaseTarget({
      entryPoint: 'runtime',
      connectionUrl: validPoolerRuntimeUrl,
      supabaseUrl: validSupabaseUrl,
      devProjectRef: validDevRef,
      nodeEnv: 'production',
      vercelMarker: '1',
      vercelEnv: 'preview',
      deployEnv: 'demo',
    });
    assert.equal(previewEnv.deploymentClassification, 'vercel_preview_demo');
    assert.equal(previewEnv.sslRequired, true);
    assert.equal(previewEnv.role, `asso_app_user.${validDevRef}`);

    // Case 4: Vercel Production + development Supabase -> BLOCKED
    assert.throws(
      () =>
        validateDevelopmentDatabaseTarget({
          entryPoint: 'runtime',
          connectionUrl: validPoolerRuntimeUrl,
          supabaseUrl: validSupabaseUrl,
          devProjectRef: validDevRef,
          nodeEnv: 'production',
          vercelEnv: 'production',
          deployEnv: 'demo',
        }),
      (err) => err instanceof DevelopmentTargetSafetyError && err.code === 'PRODUCTION_DEPLOYMENT_REJECTED',
    );

    // Case 5: Vercel Preview + incorrect project reference -> BLOCKED
    assert.throws(
      () =>
        validateDevelopmentDatabaseTarget({
          entryPoint: 'runtime',
          connectionUrl: validPoolerRuntimeUrl,
          supabaseUrl: validSupabaseUrl,
          devProjectRef: 'wrongprojectref12345',
          nodeEnv: 'production',
          vercelMarker: '1',
          vercelEnv: 'preview',
          deployEnv: 'demo',
        }),
      (err) => err instanceof DevelopmentTargetSafetyError && err.code === 'UNKNOWN_DEV_PROJECT_REF',
    );

    // Case 6: Vercel Preview + missing ASSO_DEPLOY_ENV -> BLOCKED
    assert.throws(
      () =>
        validateDevelopmentDatabaseTarget({
          entryPoint: 'runtime',
          connectionUrl: validPoolerRuntimeUrl,
          supabaseUrl: validSupabaseUrl,
          devProjectRef: validDevRef,
          nodeEnv: 'production',
          vercelMarker: '1',
          vercelEnv: 'preview',
          deployEnv: '',
        }),
      (err) => err instanceof DevelopmentTargetSafetyError && err.code === 'INVALID_NODE_ENV',
    );

    // Case 7: Vercel Preview + incorrect SUPABASE_URL project -> BLOCKED
    assert.throws(
      () =>
        validateDevelopmentDatabaseTarget({
          entryPoint: 'runtime',
          connectionUrl: validPoolerRuntimeUrl,
          supabaseUrl: 'https://otherprojectref12345.supabase.co',
          devProjectRef: validDevRef,
          nodeEnv: 'production',
          vercelMarker: '1',
          vercelEnv: 'preview',
          deployEnv: 'demo',
        }),
      (err) => err instanceof DevelopmentTargetSafetyError && err.code === 'SUPABASE_URL_MISMATCH',
    );

    // Case 8: Missing or unknown VERCEL_ENV in a hosted deployment -> BLOCKED
    const origVercel = process.env.VERCEL;
    process.env.VERCEL = '1';
    try {
      assert.throws(
        () =>
          validateDevelopmentDatabaseTarget({
            entryPoint: 'runtime',
            connectionUrl: validPoolerRuntimeUrl,
            supabaseUrl: validSupabaseUrl,
            devProjectRef: validDevRef,
            nodeEnv: 'production',
            vercelEnv: '',
            deployEnv: 'demo',
          }),
        (err) => err instanceof DevelopmentTargetSafetyError && err.code === 'INVALID_DEPLOYMENT_ENV',
      );
      assert.throws(
        () =>
          validateDevelopmentDatabaseTarget({
            entryPoint: 'runtime',
            connectionUrl: validPoolerRuntimeUrl,
            supabaseUrl: validSupabaseUrl,
            devProjectRef: validDevRef,
            nodeEnv: 'development',
            vercelEnv: 'staging',
            deployEnv: 'demo',
          }),
        (err) => err instanceof DevelopmentTargetSafetyError && err.code === 'INVALID_DEPLOYMENT_ENV',
      );
    } finally {
      if (origVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = origVercel;
    }

    // Case 9: Local NODE_ENV=production without an approved deployment context -> BLOCKED
    assert.throws(
      () =>
        validateDevelopmentDatabaseTarget({
          entryPoint: 'runtime',
          connectionUrl: validPoolerRuntimeUrl,
          supabaseUrl: validSupabaseUrl,
          devProjectRef: validDevRef,
          nodeEnv: 'production',
          vercelEnv: '',
          deployEnv: '',
        }),
      (err) => err instanceof DevelopmentTargetSafetyError && err.code === 'INVALID_NODE_ENV',
    );

    // Case 10: Existing TLS verification requirements remain enforced in Vercel Preview
    assert.throws(
      () =>
        validateDevelopmentDatabaseTarget({
          entryPoint: 'runtime',
          connectionUrl: `postgresql://asso_app_user.${validDevRef}:pass@aws-0-ap-south-1.pooler.supabase.com:5432/postgres`,
          supabaseUrl: validSupabaseUrl,
          devProjectRef: validDevRef,
          nodeEnv: 'production',
          vercelMarker: '1',
          vercelEnv: 'preview',
          deployEnv: 'demo',
        }),
      (err) => err instanceof DevelopmentTargetSafetyError && err.code === 'SSL_REQUIRED',
    );
  });

  // PO-DIR-PREVIEW-GUARD-VERCEL-IDENTITY-HARDENING-01: Explicit VERCEL=1 & EntryPoint/SUPABASE_URL Hardening
  it('27. Requires VERCEL=1, entryPoint=runtime, and explicit SUPABASE_URL for vercel_preview_demo', () => {
    const validSupabaseUrl = `https://${validDevRef}.supabase.co`;

    // 1. Valid Preview configuration with VERCEL=1 -> PASS
    const ok = validateDevelopmentDatabaseTarget({
      entryPoint: 'runtime',
      connectionUrl: validPoolerRuntimeUrl,
      supabaseUrl: validSupabaseUrl,
      devProjectRef: validDevRef,
      nodeEnv: 'production',
      vercelMarker: '1',
      vercelEnv: 'preview',
      deployEnv: 'demo',
    });
    assert.equal(ok.deploymentClassification, 'vercel_preview_demo');

    // 2. Preview configuration without VERCEL -> BLOCKED
    assert.throws(
      () =>
        validateDevelopmentDatabaseTarget({
          entryPoint: 'runtime',
          connectionUrl: validPoolerRuntimeUrl,
          supabaseUrl: validSupabaseUrl,
          devProjectRef: validDevRef,
          nodeEnv: 'production',
          vercelMarker: '',
          vercelEnv: 'preview',
          deployEnv: 'demo',
        }),
      (err) => err instanceof DevelopmentTargetSafetyError && err.code === 'INVALID_NODE_ENV',
    );

    // 3. Preview configuration with incorrect VERCEL value -> BLOCKED
    for (const badMarker of ['0', 'true', 'local']) {
      assert.throws(
        () =>
          validateDevelopmentDatabaseTarget({
            entryPoint: 'runtime',
            connectionUrl: validPoolerRuntimeUrl,
            supabaseUrl: validSupabaseUrl,
            devProjectRef: validDevRef,
            nodeEnv: 'production',
            vercelMarker: badMarker,
            vercelEnv: 'preview',
            deployEnv: 'demo',
          }),
        (err) => err instanceof DevelopmentTargetSafetyError && err.code === 'INVALID_NODE_ENV',
      );
    }

    // 4. Preview migration entry point -> BLOCKED
    assert.throws(
      () =>
        validateDevelopmentDatabaseTarget({
          entryPoint: 'migration',
          connectionUrl: `postgresql://postgres.${validDevRef}:pass@aws-0-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require`,
          supabaseUrl: validSupabaseUrl,
          devProjectRef: validDevRef,
          nodeEnv: 'production',
          vercelMarker: '1',
          vercelEnv: 'preview',
          deployEnv: 'demo',
        }),
      (err) => err instanceof DevelopmentTargetSafetyError && err.code === 'INVALID_NODE_ENV',
    );

    // 5. Preview seed entry point -> BLOCKED
    assert.throws(
      () =>
        validateDevelopmentDatabaseTarget({
          entryPoint: 'seed',
          connectionUrl: `postgresql://postgres.${validDevRef}:pass@aws-0-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require`,
          supabaseUrl: validSupabaseUrl,
          devProjectRef: validDevRef,
          nodeEnv: 'production',
          vercelMarker: '1',
          vercelEnv: 'preview',
          deployEnv: 'demo',
        }),
      (err) => err instanceof DevelopmentTargetSafetyError && err.code === 'INVALID_NODE_ENV',
    );

    // 6. Preview configuration with missing SUPABASE_URL -> BLOCKED
    assert.throws(
      () =>
        validateDevelopmentDatabaseTarget({
          entryPoint: 'runtime',
          connectionUrl: validPoolerRuntimeUrl,
          supabaseUrl: '',
          devProjectRef: validDevRef,
          nodeEnv: 'production',
          vercelMarker: '1',
          vercelEnv: 'preview',
          deployEnv: 'demo',
        }),
      (err) => err instanceof DevelopmentTargetSafetyError && err.code === 'MISSING_SUPABASE_URL',
    );
  });
});
