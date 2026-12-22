/* eslint-disable */
import { defineConfig } from 'drizzle-kit';
import { validateDevelopmentDatabaseTarget } from './packages/db/src/infra/development-guard.ts';

/**
 * Drizzle Kit Configuration for ASSO QR Order
 *
 * MIGRATION AUTHORITY & HOSTED SUPABASE GOVERNANCE:
 * 1. Canonical Migration Authority: Drizzle Kit is the single migration authority for the monorepo.
 *    Supabase CLI migrations (supabase/migrations/) are disabled to prevent competing histories.
 * 2. Privileged Connection: Migration execution (`pnpm db:migrate`) connects strictly via
 *    `MIGRATION_DATABASE_URL` (direct PostgreSQL port 5432 in session mode; pooler port 6543 disallows DDL).
 * 3. Least-Privilege Application Separation: Fastify API runtime (`services/api`) uses `APP_DATABASE_URL`
 *    (restricted DML role, subject to RLS), NEVER `MIGRATION_DATABASE_URL`.
 * 4. Development Guard Gate: The fail-closed Development Target Guard executes before Drizzle Kit can
 *    connect to any hosted database.
 */

const migrationUrl =
  process.env.MIGRATION_DATABASE_URL ||
  process.env.DIRECT_URL ||
  process.env.DATABASE_URL ||
  '';

// Execute the fail-closed development target safety guard before connection
// whenever a non-localhost database URL or SUPABASE_DEV_PROJECT_REF is set.
let isLocalMigrationHost = false;
if (migrationUrl) {
  try {
    const parsedHost = new URL(migrationUrl).hostname;
    isLocalMigrationHost =
      parsedHost === 'localhost' || parsedHost === '127.0.0.1' || parsedHost === '::1';
  } catch {
    isLocalMigrationHost = false;
  }
}

if (migrationUrl && (!isLocalMigrationHost || process.env.SUPABASE_DEV_PROJECT_REF)) {
  validateDevelopmentDatabaseTarget({
    entryPoint: 'migration',
    connectionUrl: migrationUrl,
    supabaseUrl: process.env.SUPABASE_URL,
    nodeEnv: process.env.NODE_ENV || 'development',
    devProjectRef: process.env.SUPABASE_DEV_PROJECT_REF,
    allowLocalhost: true,
  });
}

export default defineConfig({
  schema: './packages/db/src/schema/index.ts',
  out: './packages/db/migrations',
  dialect: 'postgresql',
  dbCredentials: {
    url: migrationUrl,
  },
  strict: true,
  verbose: true,
});
