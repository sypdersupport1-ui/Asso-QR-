import { Pool, type PoolConfig } from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  withStaffTenantTransaction,
  withTenantTransaction,
  withQrBootstrapTransaction,
  OutletAuthorizationError,
  type StaffPrincipal,
  type QrBootstrapResult,
} from '../../../../packages/db/src/infra/transaction-context.ts';
import { validateDevelopmentDatabaseTarget } from './development-guard.ts';

/**
 * ASSO QR ORDER — Fastify Database Runtime Initialization
 *
 * TRUST BOUNDARY:
 * 1. Fastify is the authoritative backend; browser clients NEVER connect directly to PostgreSQL.
 * 2. APP_DATABASE_URL connects using the least-privilege role `asso_app_user` (NOSUPERUSER, NOBYPASSRLS).
 * 3. Secrets and database URLs are NEVER logged.
 * 4. Transactions scoped with `set_config(..., true)` ensure strict tenant isolation and zero pool leakage.
 */

let pool: Pool | null = null;
let dbInstance: NodePgDatabase<any> | null = null;

export interface DatabaseConfig {
  connectionString?: string;
  max?: number;
  idleTimeoutMillis?: number;
  connectionTimeoutMillis?: number;
  ssl?: boolean | { rejectUnauthorized: boolean };
}

/**
 * Initializes the database connection pool using the provided config or APP_DATABASE_URL.
 * Fails closed if no database connection string is available.
 */
export function initDatabase(config?: DatabaseConfig): { pool: Pool; db: NodePgDatabase<any> } {
  if (dbInstance && pool) {
    return { pool, db: dbInstance };
  }

  const connectionString = config?.connectionString || process.env.APP_DATABASE_URL;

  if (!connectionString) {
    throw new Error(
      'DatabaseInitializationError: APP_DATABASE_URL environment variable is not defined. Failing closed.',
    );
  }

  let isLocal = false;
  try {
    const parsedHost = new URL(connectionString).hostname;
    isLocal = parsedHost === '127.0.0.1' || parsedHost === 'localhost' || parsedHost === '::1';
  } catch {
    isLocal = false;
  }

  // Enforce fail-closed Development safety guard on non-localhost connections or when dev ref is set
  if (!isLocal || process.env.SUPABASE_DEV_PROJECT_REF) {
    validateDevelopmentDatabaseTarget({
      entryPoint: 'runtime',
      connectionUrl: connectionString,
      allowLocalhost: isLocal,
    });
  }

  const poolConfig: PoolConfig = {
    connectionString,
    max: config?.max ?? 20,
    idleTimeoutMillis: config?.idleTimeoutMillis ?? 30000,
    connectionTimeoutMillis: config?.connectionTimeoutMillis ?? 5000,
    ssl: config?.ssl ?? (isLocal ? false : { rejectUnauthorized: true }),
  };

  try {
    const createdPool = new Pool(poolConfig);

    // Monitor unexpected idle client errors
    createdPool.on('error', (err) => {
      // Structured error without exposing credentials
      process.stderr.write(
        JSON.stringify({
          level: 'ERROR',
          timestamp: new Date().toISOString(),
          service: 'api',
          message: 'Unexpected error on idle database client in pool',
          error: err.message,
        }) + '\n',
      );
    });

    const createdDb = drizzle(createdPool);
    pool = createdPool;
    dbInstance = createdDb;
    return { pool, db: dbInstance };
  } catch (err) {
    if (pool) {
      pool.end().catch(() => {});
      pool = null;
    }
    dbInstance = null;
    throw err;
  }
}

/**
 * Returns the active Drizzle database instance, initializing it if necessary.
 */
export function getDb(): NodePgDatabase<any> {
  if (!dbInstance) {
    const { db } = initDatabase();
    return db;
  }
  return dbInstance;
}

/**
 * Gracefully shuts down the connection pool (for Fastify onClose hook or process termination).
 */
export async function closeDatabase(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
    dbInstance = null;
  }
}

// Re-export transaction helpers and types for api service consumers
export {
  withStaffTenantTransaction,
  withTenantTransaction,
  withQrBootstrapTransaction,
  OutletAuthorizationError,
  type StaffPrincipal,
  type QrBootstrapResult,
};
