import type { IncomingMessage, ServerResponse } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { buildServer, type BuildServerOptions } from './server.ts';

let serverPromise: Promise<FastifyInstance> | null = null;

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Lazily initializes and caches the Fastify instance for Vercel Functions.
 * Concurrent cold-start requests share the same promise; failed startups reset
 * the promise so subsequent invocations can retry cleanly.
 */
export function getVercelServer(options?: BuildServerOptions): Promise<FastifyInstance> {
  if (!serverPromise) {
    serverPromise = (async () => {
      const server = await buildServer({
        ...options,
        databaseOptions: {
          max: parsePositiveInt(process.env.PG_POOL_MAX, 3),
          idleTimeoutMillis: parsePositiveInt(process.env.PG_IDLE_TIMEOUT_MS, 10000),
          connectionTimeoutMillis: parsePositiveInt(process.env.PG_CONNECT_TIMEOUT_MS, 5000),
          ...options?.databaseOptions,
        },
      });
      await server.ready();
      return server;
    })().catch((err) => {
      serverPromise = null;
      throw err;
    });
  }

  return serverPromise;
}

/**
 * Resets the cached Fastify instance (intended for isolated automated tests).
 */
export async function resetVercelServerForTests(): Promise<void> {
  const existing = serverPromise;
  serverPromise = null;
  if (existing) {
    const server = await existing.catch(() => null);
    if (server) {
      await server.close();
    }
  }
}

/**
 * Vercel Node.js serverless handler delegating directly to Fastify's HTTP server
 * without calling server.listen().
 */
export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const server = await getVercelServer();
  server.server.emit('request', req, res);
}
