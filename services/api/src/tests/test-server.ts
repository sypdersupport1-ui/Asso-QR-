import { buildServer, type BuildServerOptions } from '../server.ts';
import type { FastifyInstance } from 'fastify';
import type { StaffPrincipal } from '../../../../packages/db/src/infra/transaction-context.ts';

// Ensure test execution environment is set for test server builder
if (!process.env.NODE_ENV) {
  process.env.NODE_ENV = 'test';
}

export interface BuildTestServerOptions extends BuildServerOptions {
  testStaffPrincipal?: StaffPrincipal;
}

/**
 * Test-only server builder.
 *
 * Exclusively used by automated test suites to attach an in-memory testStaffPrincipal hook.
 * Production buildServer() and startServer() have zero knowledge of or access to this builder.
 * Cannot be activated through HTTP headers, cookies, query parameters, or client inputs.
 */
export async function buildTestServer(options?: BuildTestServerOptions): Promise<FastifyInstance> {
  const { testStaffPrincipal, ...serverOptions } = options || {};
  const server = await buildServer(serverOptions);

  if (testStaffPrincipal) {
    server.addHook('onRequest', async (request) => {
      request.staffPrincipal = testStaffPrincipal;
    });
  }

  return server;
}
