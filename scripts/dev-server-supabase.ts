/**
 * scripts/dev-server-supabase.ts
 *
 * Dedicated Hosted Supabase Fastify Development Runner for ASSO QR Order.
 * Authority: PO-DIR-ASSO-DEVELOPMENT-ENABLEMENT-SOURCE-ONLY-01 Section 6
 *
 * Capabilities:
 * 1. Requires explicit Development configuration (rejects missing credentials before connecting).
 * 2. Executes the fail-closed Development Target Safety Guard before opening any connection.
 * 3. Enforces least-privilege runtime role 'asso_app_user' (rejects 'postgres').
 * 4. Binds strictly to IPv4 loopback 127.0.0.1 on port 3001 (or process.env.PORT).
 * 5. Uses bounded connection pool (default max: 10) with SSL required.
 * 6. Configures JWKS verification mode for Supabase Auth.
 * 7. Never loads migration or seed credentials.
 */

import fs from 'node:fs';
import path from 'node:path';
import { buildServer } from '../services/api/src/server.ts';
import { validateDevelopmentDatabaseTarget } from '../packages/db/src/infra/development-guard.ts';

/**
 * Load .env.api file explicitly to ensure development runtime configuration
 * takes precedence over stale or unrelated inherited shell variables.
 */
function loadApiEnv(): void {
  const envPath = path.resolve(process.cwd(), '.env.api');
  if (fs.existsSync(envPath)) {
    try {
      const lines = fs.readFileSync(envPath, 'utf8').split('\n');
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx > 0) {
          const key = trimmed.slice(0, eqIdx).trim();
          const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
          process.env[key] = val;
        }
      }
    } catch {
      // Ignore read errors; guard will validate required variables below
    }
  }
}

export async function startSupabaseDevServer(): Promise<void> {
  // Ensure .env.api is explicitly loaded before inspecting process.env
  loadApiEnv();

  const nodeEnv = process.env.NODE_ENV || 'development';
  if (nodeEnv === 'production') {
    throw new Error('SAFETY VIOLATION: dev-server-supabase cannot run in production mode!');
  }

  const port = parseInt(process.env.PORT || '3001', 10);
  const host = '127.0.0.1'; // Bounded strictly to loopback interface

  const appDatabaseUrl = process.env.APP_DATABASE_URL;
  if (!appDatabaseUrl) {
    throw new Error(
      'MissingConfigurationError: APP_DATABASE_URL must be defined to start the Supabase-backed API server. Failing closed.',
    );
  }

  const devProjectRef = process.env.SUPABASE_DEV_PROJECT_REF;
  if (!devProjectRef) {
    throw new Error(
      'MissingConfigurationError: SUPABASE_DEV_PROJECT_REF must be defined. Positive development project identification is mandatory.',
    );
  }

  // 1. Execute Development Target Safety Guard before attempting any database connection
  const validatedTarget = validateDevelopmentDatabaseTarget({
    entryPoint: 'runtime',
    connectionUrl: appDatabaseUrl,
    supabaseUrl: process.env.SUPABASE_URL,
    nodeEnv,
    devProjectRef,
    allowLocalhost: false, // Hosted runner disallows unvetted local connections
  });

  console.log(`🔒 Development Target Guard Passed:`);
  console.log(`   Project Ref: ${validatedTarget.devProjectRef}`);
  console.log(`   Connection Mode: ${validatedTarget.connectionMode}`);
  console.log(`   Role: ${validatedTarget.role}`);
  console.log(`   Host: ${validatedTarget.host}:${validatedTarget.port}`);

  // 2. Initialize Fastify Server
  const maxConnections = parseInt(process.env.DATABASE_MAX_CONNECTIONS || '10', 10);

  const server = await buildServer({
    fastifyOptions: {
      logger: {
        level: process.env.LOG_LEVEL || 'info',
      },
    },
    databaseOptions: {
      connectionString: appDatabaseUrl,
      max: maxConnections,
      ssl: { rejectUnauthorized: true },
    },
    jwtVerifierOptions: {
      mode: 'jwks',
      projectRef: devProjectRef,
      issuer: process.env.SUPABASE_JWT_ISSUER || `https://${devProjectRef}.supabase.co/auth/v1`,
      audience: process.env.SUPABASE_JWT_AUDIENCE || 'authenticated',
    },
  });

  // 3. Start listening on loopback
  await server.listen({ port, host });
  console.log(`🚀 Fastify Supabase Development API listening on http://${host}:${port}`);
}

// Direct execution entry point
if (import.meta.url === `file://${process.argv[1]}`) {
  startSupabaseDevServer().catch((err) => {
    console.error('Fatal error starting Supabase development server:', err.message);
    process.exit(1);
  });
}

