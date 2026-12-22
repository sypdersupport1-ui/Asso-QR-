import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import {
  initDatabase,
  closeDatabase,
  withStaffTenantTransaction,
  withTenantTransaction,
  withQrBootstrapTransaction,
  type DatabaseConfig,
  type StaffPrincipal,
  type QrBootstrapResult,
} from '../infra/db.ts';

/**
 * Fastify type augmentation for database decorators
 */
declare module 'fastify' {
  interface FastifyInstance {
    db: AnyDrizzleDb;
    withTenantTransaction: <T>(
      tenantId: string,
      callback: (tx: any) => Promise<T>,
    ) => Promise<T>;
    withStaffTenantTransaction: <T>(
      principal: StaffPrincipal,
      callback: (tx: any) => Promise<T>,
      options?: { targetOutletId?: string },
    ) => Promise<T>;
    withQrBootstrapTransaction: <T>(
      opaqueToken: string,
      onResolved?: (tx: any, context: QrBootstrapResult) => Promise<T>,
    ) => Promise<{ context: QrBootstrapResult | null; result?: T | undefined }>;
  }
}

import type { AnyDrizzleDb } from '../../../../packages/db/src/infra/transaction-context.ts';

export interface FastifyDatabasePluginOptions extends DatabaseConfig {
  db?: AnyDrizzleDb | undefined;
}

/**
 * Fastify Database Plugin
 *
 * Decorates Fastify with:
 * - `fastify.db`: The Drizzle ORM instance over the connection pool (or test database)
 * - `fastify.withStaffTenantTransaction`: Staff tenant transaction context helper
 * - `fastify.withQrBootstrapTransaction`: Customer QR bootstrap transaction context helper
 *
 * Automatically registers an `onClose` hook to gracefully drain the connection pool on server shutdown.
 */
export const databasePlugin: FastifyPluginAsync<FastifyDatabasePluginOptions> = async (
  fastify: FastifyInstance,
  options?: FastifyDatabasePluginOptions,
): Promise<void> => {
  const isCustomDb = Boolean(options?.db);
  const db = isCustomDb ? options!.db! : initDatabase(options).db;

  if (!fastify.hasDecorator('db')) {
    Object.defineProperty(fastify, 'db', {
      value: db,
      writable: false,
      enumerable: true,
      configurable: true,
    });
  }
  if (!fastify.hasDecorator('withTenantTransaction')) {
    fastify.decorate(
      'withTenantTransaction',
      (tenantId: string, callback: (tx: any) => Promise<any>) =>
        withTenantTransaction(db, tenantId, callback),
    );
  }
  if (!fastify.hasDecorator('withStaffTenantTransaction')) {
    fastify.decorate(
      'withStaffTenantTransaction',
      (
        principal: StaffPrincipal,
        callback: (tx: any) => Promise<any>,
        txOptions?: { targetOutletId?: string },
      ) => withStaffTenantTransaction(db, principal, callback, txOptions),
    );
  }
  if (!fastify.hasDecorator('withQrBootstrapTransaction')) {
    fastify.decorate(
      'withQrBootstrapTransaction',
      (opaqueToken: string, onResolved?: (tx: any, context: QrBootstrapResult) => Promise<any>) =>
        withQrBootstrapTransaction(db, opaqueToken, onResolved),
    );
  }

  if (!isCustomDb) {
    fastify.addHook('onClose', async () => {
      await closeDatabase();
    });
  }
};

// Fastify plugin convention: skip encapsulation so decorators are available across sibling plugins/routes
(databasePlugin as any)[Symbol.for('skip-override')] = true;

export default databasePlugin;
