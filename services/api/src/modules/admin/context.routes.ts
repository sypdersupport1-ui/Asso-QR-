/**
 * services/api/src/modules/admin/context.routes.ts
 *
 * Fastify Service Context & QR Administration Routes (Task 1.4, ADM-003, KG-03 Option C)
 *
 * Exposes:
 * - GET  /service-contexts            (List contexts, masked tokens by default, include_tokens with settings:write)
 * - GET  /service-contexts/:id        (Get context details & active token if authorized)
 * - POST /service-contexts            (Create context & generate 128-bit opaque token, generation = 1)
 * - PATCH /service-contexts/:id       (Update label, type, active status)
 * - POST /service-contexts/:id/rotate-qr (Manager Revoke & Rotate, sets is_revoked = true, increments generation)
 * - GET  /service-contexts/:id/qr     (Recover active token for single sticker print or preview)
 */

import type { FastifyPluginAsync, FastifyRequest, FastifyReply } from 'fastify';
import {
  listServiceContextsOperation,
  getServiceContextOperation,
  createServiceContextOperation,
  updateServiceContextOperation,
  rotateServiceContextQrOperation,
  getServiceContextQrOperation,
  getBulkServiceContextQrOperation,
} from '../../domain/context-service.ts';
import { DomainError } from '../../plugins/error-handler.ts';
import { authenticateStaffRequest } from '../../infra/staff-session-cookie.ts';

export const contextRoutes: FastifyPluginAsync = async (fastify) => {
  // Pre-handler hook verifying staff authentication (Bearer JWT or opaque HttpOnly session cookie)
  fastify.addHook('preHandler', async (request: FastifyRequest, reply: FastifyReply) => {
    await authenticateStaffRequest(fastify, request, reply, {
      allowDeviceToken: false,
      defaultActivityType: 'qualifying_user_action',
    });
  });
  // GET /service-contexts
  fastify.get(
    '/service-contexts',
    async (
      request: FastifyRequest<{
        Querystring: {
          outlet_id?: string;
          outletId?: string;
          include_tokens?: string | boolean;
          includeTokens?: string | boolean;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const outletId = request.query.outlet_id || request.query.outletId;
      const includeTokens =
        request.query.include_tokens === true ||
        request.query.include_tokens === 'true' ||
        request.query.includeTokens === true ||
        request.query.includeTokens === 'true';

      const serviceContexts = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return listServiceContextsOperation(tx, {
          tenantId: principal.tenantId,
          outletId,
          includeTokens,
          actorPrincipal: principal,
        });
      });

      return reply.status(200).send({
        service_contexts: serviceContexts,
        serviceContexts,
        contexts: serviceContexts,
      });
    },
  );

  // GET /service-contexts/:id
  fastify.get(
    '/service-contexts/:id',
    async (
      request: FastifyRequest<{
        Params: { id: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const serviceContext = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return getServiceContextOperation(tx, {
          tenantId: principal.tenantId,
          contextId: request.params.id,
          actorPrincipal: principal,
        });
      });

      return reply.status(200).send({
        service_context: serviceContext,
        serviceContext,
        context: serviceContext,
      });
    },
  );

  // POST /service-contexts
  fastify.post(
    '/service-contexts',
    async (
      request: FastifyRequest<{
        Body: {
          outlet_id?: string;
          outletId?: string;
          label: string;
          context_type?: 'DineIn' | 'Counter' | 'Takeaway';
          contextType?: 'DineIn' | 'Counter' | 'Takeaway';
          uses_table_session?: boolean;
          usesTableSession?: boolean;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const body = request.body || ({} as any);
      const outletId = body.outlet_id || body.outletId;
      if (!outletId) {
        throw new DomainError('invalid_parameter', 'outlet_id is required', 400);
      }

      const serviceContext = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return createServiceContextOperation(tx, {
          tenantId: principal.tenantId,
          outletId,
          label: body.label,
          contextType: body.context_type || body.contextType,
          usesTableSession: body.uses_table_session ?? body.usesTableSession,
          actorPrincipal: principal,
        });
      });

      return reply.status(201).send({
        service_context: serviceContext,
        serviceContext,
        context: serviceContext,
      });
    },
  );

  // PATCH /service-contexts/:id
  fastify.patch(
    '/service-contexts/:id',
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: {
          label?: string;
          context_type?: 'DineIn' | 'Counter' | 'Takeaway';
          contextType?: 'DineIn' | 'Counter' | 'Takeaway';
          is_active?: boolean;
          isActive?: boolean;
          uses_table_session?: boolean;
          usesTableSession?: boolean;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const body = request.body || ({} as any);
      const serviceContext = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return updateServiceContextOperation(tx, {
          tenantId: principal.tenantId,
          contextId: request.params.id,
          label: body.label,
          contextType: body.context_type || body.contextType,
          isActive: body.is_active ?? body.isActive,
          usesTableSession: body.uses_table_session ?? body.usesTableSession,
          actorPrincipal: principal,
        });
      });

      return reply.status(200).send({
        service_context: serviceContext,
        serviceContext,
        context: serviceContext,
      });
    },
  );

  // POST /service-contexts/:id/rotate-qr
  fastify.post(
    '/service-contexts/:id/rotate-qr',
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: {
          confirm: boolean;
          reason?: string;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const body = request.body || ({} as any);
      const result = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return rotateServiceContextQrOperation(tx, {
          tenantId: principal.tenantId,
          contextId: request.params.id,
          confirm: body.confirm,
          reason: body.reason,
          actorPrincipal: principal,
        });
      });

      return reply.status(200).send(result);
    },
  );

  // GET /service-contexts/:id/qr
  fastify.get(
    '/service-contexts/:id/qr',
    async (
      request: FastifyRequest<{
        Params: { id: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const details = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return getServiceContextQrOperation(tx, {
          tenantId: principal.tenantId,
          contextId: request.params.id,
          actorPrincipal: principal,
        });
      });

      return reply
        .header('Cache-Control', 'no-store')
        .header('Pragma', 'no-cache')
        .status(200)
        .send(details);
    },
  );

  // POST /service-contexts/bulk-qr (ADM-003, KG-03 Option C)
  fastify.post(
    '/service-contexts/bulk-qr',
    async (
      request: FastifyRequest<{
        Body: {
          context_ids?: string[];
          contextIds?: string[];
          outlet_id?: string;
          outletId?: string;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal;
      if (!principal) {
        throw new DomainError('unauthorized', 'Staff authentication required', 401);
      }

      const body = request.body || {};
      const contextIds = body.context_ids || body.contextIds;
      const outletId = body.outlet_id || body.outletId;

      const result = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return getBulkServiceContextQrOperation(tx, {
          tenantId: principal.tenantId,
          outletId,
          contextIds,
          actorPrincipal: principal,
        });
      });

      return reply
        .header('Cache-Control', 'no-store')
        .header('Pragma', 'no-cache')
        .status(200)
        .send(result);
    },
  );
};

export default contextRoutes;
