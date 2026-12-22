import type { FastifyPluginAsync } from 'fastify';

/**
 * Health check routes
 * Does not expose database connection strings, credentials, or internal topology.
 */
export const healthRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/health', async (_request, reply) => {
    return reply.status(200).send({
      status: 'ok',
      service: 'asso-api',
      timestamp: new Date().toISOString(),
    });
  });

  fastify.get('/healthz', async (_request, reply) => {
    return reply.status(200).send({
      status: 'ok',
      service: 'asso-api',
      timestamp: new Date().toISOString(),
    });
  });
};

export default healthRoutes;
