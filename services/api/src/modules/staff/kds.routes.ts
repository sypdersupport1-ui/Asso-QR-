import type { FastifyPluginAsync, FastifyRequest, FastifyReply } from 'fastify';
import { DomainError } from '../../plugins/error-handler.ts';
import type { StaffPrincipal } from '../../../../../packages/db/src/infra/transaction-context.ts';
import {
  createKitchenStationOperation,
  updateKitchenStationOperation,
  listKitchenStationsOperation,
  setOutletPrimaryStationOperation,
  setOutletHandoverModeOperation,
  setMenuItemStationRouteOperation,
  setMenuCategoryStationRouteOperation,
  listStationRoutesOperation,
  registerKdsDeviceOperation,
  revokeKdsDeviceOperation,
  listKdsDevicesOperation,
  verifyKdsDeviceToken,
  setStaffOperatorPinOperation,
  verifyStaffOperatorPinOperation,
  listOutletDeliveryStaffOperation,
  listKitchenTicketsOperation,
  getKitchenTicketByIdAtomic,
  toggleKitchenTicketRushOperation,
  bumpKitchenTicketOperation,
  bumpKitchenTicketItemOperation,
  cancelKitchenTicketItemOperation,
  logKitchenWasteOperation,
  handoverKitchenTicketOperation,
  handoverKitchenTicketItemOperation,
  pollStationEventsOperation,
} from '../../domain/kitchen-service.ts';

export const kdsRoutes: FastifyPluginAsync = async (fastify) => {
  // Helper to extract or resolve staff principal from request or KDS device headers
  async function resolveKdsPrincipal(
    request: FastifyRequest,
    targetOutletId?: string,
  ): Promise<StaffPrincipal> {
    if (request.staffPrincipal) {
      return request.staffPrincipal;
    }

    // Check device token header
    const deviceToken = request.headers['x-device-token'] as string | undefined;
    const operatorId = request.headers['x-operator-id'] as string | undefined;
    const operatorPin = request.headers['x-operator-pin'] as string | undefined;

    if (!deviceToken) {
      throw new DomainError('unauthorized', 'Staff authentication or KDS device token required', 401);
    }

    // Verify device
    return await (fastify as any).db.transaction(async (tx: any) => {
      const dev = await verifyKdsDeviceToken(tx, deviceToken);
      if (targetOutletId && dev.outletId !== targetOutletId) {
        throw new DomainError('outlet_access_denied', 'KDS device does not belong to target outlet', 403);
      }

      let staffRole = 'Kitchen';
      let staffUserId = '00000000-0000-0000-0000-000000000000';

      if (operatorId && operatorPin) {
        const op = await verifyStaffOperatorPinOperation(tx, dev.tenantId, operatorId, operatorPin);
        staffUserId = op.staffUserId;
        staffRole = op.staffRole ?? 'Kitchen';
      }

      return {
        userId: staffUserId,
        tenantId: dev.tenantId,
        role: staffRole,
      } as StaffPrincipal;
    });
  }

  /**
   * ─────────────────────────────────────────────────────────────────────────────
   * 1. Kitchen Stations & Routing Configuration
   * ─────────────────────────────────────────────────────────────────────────────
   */

  // POST /outlets/:outletId/kds/stations
  fastify.post(
    '/outlets/:outletId/kds/stations',
    async (
      request: FastifyRequest<{
        Params: { outletId: string };
        Body: {
          stationCode: string;
          stationName: string;
          stationType?: 'PREPARATION' | 'EXPEDITER';
          displayOrder?: number;
          isActive?: boolean;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = await resolveKdsPrincipal(request, request.params.outletId);
      const outletId = request.params.outletId;

      const station = await (fastify as any).withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await createKitchenStationOperation(tx, principal, outletId, request.body);
        },
        { targetOutletId: outletId },
      );

      return reply.status(201).send({ station });
    },
  );

  // GET /outlets/:outletId/kds/stations
  fastify.get(
    '/outlets/:outletId/kds/stations',
    async (
      request: FastifyRequest<{
        Params: { outletId: string };
        Querystring: { includeInactive?: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = await resolveKdsPrincipal(request, request.params.outletId);
      const outletId = request.params.outletId;
      const includeInactive = request.query.includeInactive === 'true';

      const stations = await (fastify as any).withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await listKitchenStationsOperation(tx, principal, outletId, { includeInactive });
        },
        { targetOutletId: outletId },
      );

      return reply.status(200).send({ stations });
    },
  );

  // PUT /outlets/:outletId/kds/stations/:stationId
  fastify.put(
    '/outlets/:outletId/kds/stations/:stationId',
    async (
      request: FastifyRequest<{
        Params: { outletId: string; stationId: string };
        Body: {
          stationName?: string;
          displayOrder?: number;
          isActive?: boolean;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = await resolveKdsPrincipal(request, request.params.outletId);
      const { outletId, stationId } = request.params;

      const station = await (fastify as any).withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await updateKitchenStationOperation(tx, principal, outletId, stationId, request.body);
        },
        { targetOutletId: outletId },
      );

      return reply.status(200).send({ station });
    },
  );

  // PUT /outlets/:outletId/kds/primary-station
  fastify.put(
    '/outlets/:outletId/kds/primary-station',
    async (
      request: FastifyRequest<{
        Params: { outletId: string };
        Body: { stationId: string | null };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = await resolveKdsPrincipal(request, request.params.outletId);
      const outletId = request.params.outletId;

      const result = await (fastify as any).withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await setOutletPrimaryStationOperation(tx, principal, outletId, request.body.stationId);
        },
        { targetOutletId: outletId },
      );

      return reply.status(200).send(result);
    },
  );

  // PUT /outlets/:outletId/kds/handover-mode
  fastify.put(
    '/outlets/:outletId/kds/handover-mode',
    async (
      request: FastifyRequest<{
        Params: { outletId: string };
        Body: { mode: 'EXPEDITER_CONTROLLED' | 'STATION_DIRECT' };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = await resolveKdsPrincipal(request, request.params.outletId);
      const outletId = request.params.outletId;

      const result = await (fastify as any).withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await setOutletHandoverModeOperation(tx, principal, outletId, request.body.mode);
        },
        { targetOutletId: outletId },
      );

      return reply.status(200).send(result);
    },
  );

  // GET /outlets/:outletId/kds/routes
  fastify.get(
    '/outlets/:outletId/kds/routes',
    async (
      request: FastifyRequest<{
        Params: { outletId: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = await resolveKdsPrincipal(request, request.params.outletId);
      const outletId = request.params.outletId;

      const routes = await (fastify as any).withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await listStationRoutesOperation(tx, principal, outletId);
        },
        { targetOutletId: outletId },
      );

      return reply.status(200).send(routes);
    },
  );

  // PUT /outlets/:outletId/kds/routes/items/:menuItemId
  fastify.put(
    '/outlets/:outletId/kds/routes/items/:menuItemId',
    async (
      request: FastifyRequest<{
        Params: { outletId: string; menuItemId: string };
        Body: { stationId: string | null };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = await resolveKdsPrincipal(request, request.params.outletId);
      const { outletId, menuItemId } = request.params;

      const result = await (fastify as any).withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await setMenuItemStationRouteOperation(tx, principal, outletId, menuItemId, request.body.stationId);
        },
        { targetOutletId: outletId },
      );

      return reply.status(200).send(result);
    },
  );

  // PUT /outlets/:outletId/kds/routes/categories/:categoryId
  fastify.put(
    '/outlets/:outletId/kds/routes/categories/:categoryId',
    async (
      request: FastifyRequest<{
        Params: { outletId: string; categoryId: string };
        Body: { stationId: string | null };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = await resolveKdsPrincipal(request, request.params.outletId);
      const { outletId, categoryId } = request.params;

      const result = await (fastify as any).withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await setMenuCategoryStationRouteOperation(tx, principal, outletId, categoryId, request.body.stationId);
        },
        { targetOutletId: outletId },
      );

      return reply.status(200).send(result);
    },
  );

  /**
   * ─────────────────────────────────────────────────────────────────────────────
   * 2. Device Pairing & Operator PIN (Stage 3)
   * ─────────────────────────────────────────────────────────────────────────────
   */

  // POST /outlets/:outletId/kds/devices
  fastify.post(
    '/outlets/:outletId/kds/devices',
    async (
      request: FastifyRequest<{
        Params: { outletId: string };
        Body: {
          deviceName: string;
          stationId?: string | null;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = await resolveKdsPrincipal(request, request.params.outletId);
      const outletId = request.params.outletId;

      const result = await (fastify as any).withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await registerKdsDeviceOperation(tx, principal, outletId, request.body);
        },
        { targetOutletId: outletId },
      );

      return reply.status(201).send(result);
    },
  );

  // GET /outlets/:outletId/kds/devices
  fastify.get(
    '/outlets/:outletId/kds/devices',
    async (
      request: FastifyRequest<{
        Params: { outletId: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = await resolveKdsPrincipal(request, request.params.outletId);
      const outletId = request.params.outletId;

      const devices = await (fastify as any).withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await listKdsDevicesOperation(tx, principal, outletId);
        },
        { targetOutletId: outletId },
      );

      return reply.status(200).send({ devices });
    },
  );

  // DELETE /outlets/:outletId/kds/devices/:deviceId
  fastify.delete(
    '/outlets/:outletId/kds/devices/:deviceId',
    async (
      request: FastifyRequest<{
        Params: { outletId: string; deviceId: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = await resolveKdsPrincipal(request, request.params.outletId);
      const { outletId, deviceId } = request.params;

      const result = await (fastify as any).withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await revokeKdsDeviceOperation(tx, principal, outletId, deviceId);
        },
        { targetOutletId: outletId },
      );

      return reply.status(200).send(result);
    },
  );

  // POST /staff-users/:staffUserId/kds-pin
  fastify.post(
    '/staff-users/:staffUserId/kds-pin',
    async (
      request: FastifyRequest<{
        Params: { staffUserId: string };
        Body: { pin: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = await resolveKdsPrincipal(request);
      const { staffUserId } = request.params;

      const result = await (fastify as any).withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await setStaffOperatorPinOperation(tx, principal, staffUserId, request.body?.pin);
        },
      );

      return reply.status(200).send(result);
    },
  );

  // POST /kds/verify-operator
  fastify.post(
    '/kds/verify-operator',
    async (
      request: FastifyRequest<{
        Body: { staffUserId: string; pin: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = await resolveKdsPrincipal(request);
      const { staffUserId, pin } = request.body || {};

      const outcome = await (fastify as any).withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await verifyStaffOperatorPinOperation(tx, principal.tenantId, staffUserId, pin, false);
        },
      );

      if (outcome.error) {
        throw outcome.error;
      }

      return reply.status(200).send({
        staffUserId: outcome.staffUserId,
        staffName: outcome.staffName,
        staffRole: outcome.staffRole,
      });
    },
  );

  // GET /outlets/:outletId/kds/delivery-staff
  fastify.get(
    '/outlets/:outletId/kds/delivery-staff',
    async (
      request: FastifyRequest<{
        Params: { outletId: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = await resolveKdsPrincipal(request, request.params.outletId);
      const { outletId } = request.params;

      const staff = await (fastify as any).withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await listOutletDeliveryStaffOperation(tx, principal, outletId);
        },
        { targetOutletId: outletId },
      );

      return reply.status(200).send({ staff });
    },
  );

  /**
   * ─────────────────────────────────────────────────────────────────────────────
   * 3. Kitchen Tickets & Preparation (Stage 4 & 5)
   * ─────────────────────────────────────────────────────────────────────────────
   */

  // GET /outlets/:outletId/kds/tickets
  fastify.get(
    '/outlets/:outletId/kds/tickets',
    async (
      request: FastifyRequest<{
        Params: { outletId: string };
        Querystring: {
          stationId?: string;
          status?: string;
          businessDate?: string;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = await resolveKdsPrincipal(request, request.params.outletId);
      const outletId = request.params.outletId;

      const tickets = await (fastify as any).withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await listKitchenTicketsOperation(tx, principal, outletId, request.query);
        },
        { targetOutletId: outletId },
      );

      return reply.status(200).send({ tickets });
    },
  );

  // GET /outlets/:outletId/kds/tickets/:ticketId
  fastify.get(
    '/outlets/:outletId/kds/tickets/:ticketId',
    async (
      request: FastifyRequest<{
        Params: { outletId: string; ticketId: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = await resolveKdsPrincipal(request, request.params.outletId);
      const { outletId, ticketId } = request.params;

      const ticket = await (fastify as any).withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await getKitchenTicketByIdAtomic(tx, principal.tenantId, outletId, ticketId);
        },
        { targetOutletId: outletId },
      );

      return reply.status(200).send({ ticket });
    },
  );

  // POST /outlets/:outletId/kds/tickets/:ticketId/rush
  fastify.post(
    '/outlets/:outletId/kds/tickets/:ticketId/rush',
    async (
      request: FastifyRequest<{
        Params: { outletId: string; ticketId: string };
        Body: { isRush: boolean };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = await resolveKdsPrincipal(request, request.params.outletId);
      const { outletId, ticketId } = request.params;

      const ticket = await (fastify as any).withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await toggleKitchenTicketRushOperation(tx, principal, outletId, ticketId, request.body?.isRush);
        },
        { targetOutletId: outletId },
      );

      return reply.status(200).send({ ticket });
    },
  );

  // POST /outlets/:outletId/kds/tickets/:ticketId/bump
  fastify.post(
    '/outlets/:outletId/kds/tickets/:ticketId/bump',
    async (
      request: FastifyRequest<{
        Params: { outletId: string; ticketId: string };
        Body: { toStatus: 'Preparing' | 'Ready' };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = await resolveKdsPrincipal(request, request.params.outletId);
      const { outletId, ticketId } = request.params;

      const ticket = await (fastify as any).withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await bumpKitchenTicketOperation(tx, {
            tenantId: principal.tenantId,
            outletId,
            ticketId,
            toStatus: request.body.toStatus,
            actorStaffId: principal.userId,
          });
        },
        { targetOutletId: outletId },
      );

      return reply.status(200).send({ ticket });
    },
  );

  // POST /outlets/:outletId/kds/tickets/:ticketId/items/:itemId/bump
  fastify.post(
    '/outlets/:outletId/kds/tickets/:ticketId/items/:itemId/bump',
    async (
      request: FastifyRequest<{
        Params: { outletId: string; ticketId: string; itemId: string };
        Body: { toStatus: 'Preparing' | 'Ready' };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = await resolveKdsPrincipal(request, request.params.outletId);
      const { outletId, ticketId, itemId } = request.params;

      const ticket = await (fastify as any).withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await bumpKitchenTicketItemOperation(tx, {
            tenantId: principal.tenantId,
            outletId,
            ticketId,
            ticketItemId: itemId,
            toStatus: request.body.toStatus,
            actorStaffId: principal.userId,
          });
        },
        { targetOutletId: outletId },
      );

      return reply.status(200).send({ ticket });
    },
  );

  // POST /outlets/:outletId/kds/tickets/:ticketId/items/:itemId/cancel
  fastify.post(
    '/outlets/:outletId/kds/tickets/:ticketId/items/:itemId/cancel',
    async (
      request: FastifyRequest<{
        Params: { outletId: string; ticketId: string; itemId: string };
        Body: {
          cancelQuantity: number;
          wasteReasonCode: string;
          supervisorStaffId?: string;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = await resolveKdsPrincipal(request, request.params.outletId);
      const { outletId, ticketId, itemId } = request.params;

      const result = await (fastify as any).withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await cancelKitchenTicketItemOperation(tx, {
            tenantId: principal.tenantId,
            outletId,
            ticketId,
            ticketItemId: itemId,
            cancelQuantity: request.body.cancelQuantity,
            wasteReasonCode: request.body.wasteReasonCode,
            actorStaffId: principal.userId,
            supervisorStaffId: request.body.supervisorStaffId,
          });
        },
        { targetOutletId: outletId },
      );

      return reply.status(200).send(result);
    },
  );

  // POST /outlets/:outletId/kds/waste
  fastify.post(
    '/outlets/:outletId/kds/waste',
    async (
      request: FastifyRequest<{
        Params: { outletId: string };
        Body: {
          orderId: string;
          ticketId: string;
          orderLineId: string;
          ticketItemId?: string;
          wastedQuantity: number;
          wasteStage: 'PREPARING' | 'READY';
          wasteReasonCode: string;
          supervisorStaffId?: string;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = await resolveKdsPrincipal(request, request.params.outletId);
      const outletId = request.params.outletId;

      const record = await (fastify as any).withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await logKitchenWasteOperation(tx, {
            tenantId: principal.tenantId,
            outletId,
            orderId: request.body.orderId,
            ticketId: request.body.ticketId,
            orderLineId: request.body.orderLineId,
            ticketItemId: request.body.ticketItemId,
            wastedQuantity: request.body.wastedQuantity,
            wasteStage: request.body.wasteStage,
            wasteReasonCode: request.body.wasteReasonCode,
            actorStaffId: principal.userId,
            supervisorStaffId: request.body.supervisorStaffId,
          });
        },
        { targetOutletId: outletId },
      );

      return reply.status(201).send({ wasteRecord: record });
    },
  );

  // POST /outlets/:outletId/kds/tickets/:ticketId/items/:itemId/handover
  fastify.post(
    '/outlets/:outletId/kds/tickets/:ticketId/items/:itemId/handover',
    async (
      request: FastifyRequest<{
        Params: { outletId: string; ticketId: string; itemId: string };
        Body: {
          handoverQuantity: number;
          receivingStaffId?: string;
          receivingStaffPin?: string;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = await resolveKdsPrincipal(request, request.params.outletId);
      const { outletId, ticketId, itemId } = request.params;

      const ticket = await (fastify as any).withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await handoverKitchenTicketItemOperation(tx, {
            tenantId: principal.tenantId,
            outletId,
            ticketId,
            ticketItemId: itemId,
            handoverQuantity: request.body.handoverQuantity,
            actorStaffId: principal.userId,
            receivingStaffId: request.body?.receivingStaffId,
            receivingStaffPin: request.body?.receivingStaffPin,
            actorTenantId: principal.tenantId,
            actorRole: principal.role,
            actorRoles: principal.roles,
            dynamicRoleAssignments: principal.dynamicRoleAssignments,
          });
        },
        { targetOutletId: outletId },
      );

      return reply.status(200).send({ ticket });
    },
  );

  // POST /outlets/:outletId/kds/tickets/:ticketId/handover
  fastify.post(
    '/outlets/:outletId/kds/tickets/:ticketId/handover',
    async (
      request: FastifyRequest<{
        Params: { outletId: string; ticketId: string };
        Body?: {
          receivingStaffId?: string;
          receivingStaffPin?: string;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = await resolveKdsPrincipal(request, request.params.outletId);
      const { outletId, ticketId } = request.params;

      const ticket = await (fastify as any).withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await handoverKitchenTicketOperation(tx, {
            tenantId: principal.tenantId,
            outletId,
            ticketId,
            actorStaffId: principal.userId,
            receivingStaffId: request.body?.receivingStaffId,
            receivingStaffPin: request.body?.receivingStaffPin,
            actorTenantId: principal.tenantId,
            actorRole: principal.role,
            actorRoles: principal.roles,
            dynamicRoleAssignments: principal.dynamicRoleAssignments,
          });
        },
        { targetOutletId: outletId },
      );

      return reply.status(200).send({ ticket });
    },
  );

  /**
   * ─────────────────────────────────────────────────────────────────────────────
   * 4. Stage 6: Real-time Event Streaming & Symmetrical Polling Fallback
   * ─────────────────────────────────────────────────────────────────────────────
   */

  // GET /outlets/:outletId/kds/stations/:stationId/poll
  fastify.get(
    '/outlets/:outletId/kds/stations/:stationId/poll',
    async (
      request: FastifyRequest<{
        Params: { outletId: string; stationId: string };
        Querystring: { since_sequence?: string; limit?: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = await resolveKdsPrincipal(request, request.params.outletId);
      const { outletId, stationId } = request.params;
      const sinceSeq = parseInt(request.query.since_sequence || '0', 10);
      const limit = parseInt(request.query.limit || '50', 10);

      const result = await (fastify as any).withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await pollStationEventsOperation(
            tx,
            principal.tenantId,
            outletId,
            stationId,
            isNaN(sinceSeq) ? 0 : sinceSeq,
            isNaN(limit) ? 50 : limit,
          );
        },
        { targetOutletId: outletId },
      );

      return reply.status(200).send(result);
    },
  );

  // GET /outlets/:outletId/kds/stations/:stationId/events (Authenticated SSE Stream)
  fastify.get(
    '/outlets/:outletId/kds/stations/:stationId/events',
    async (
      request: FastifyRequest<{
        Params: { outletId: string; stationId: string };
        Querystring: { since_sequence?: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = await resolveKdsPrincipal(request, request.params.outletId);
      const { outletId, stationId } = request.params;
      const sinceSeq = parseInt(request.query.since_sequence || '0', 10);

      // Set SSE headers
      reply.raw.setHeader('Content-Type', 'text/event-stream');
      reply.raw.setHeader('Cache-Control', 'no-cache, no-transform');
      reply.raw.setHeader('Connection', 'keep-alive');
      reply.raw.setHeader('X-Accel-Buffering', 'no');

      // Fetch initial backlog
      const initial = await (fastify as any).withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await pollStationEventsOperation(
            tx,
            principal.tenantId,
            outletId,
            stationId,
            isNaN(sinceSeq) ? 0 : sinceSeq,
            100,
          );
        },
        { targetOutletId: outletId },
      );

      // Send initial backlog events
      for (const event of initial.events) {
        reply.raw.write(`event: kitchen_event\nid: ${event.stationSequence}\ndata: ${JSON.stringify(event)}\n\n`);
      }

      // Keepalive comment
      reply.raw.write(': keepalive\n\n');

      // Setup periodic polling interval within SSE stream
      let currentSeq = initial.lastSequence;
      const interval = setInterval(async () => {
        try {
          if (reply.raw.destroyed) {
            clearInterval(interval);
            return;
          }

          const fresh = await (fastify as any).withStaffTenantTransaction(
            principal,
            async (tx: any) => {
              return await pollStationEventsOperation(
                tx,
                principal.tenantId,
                outletId,
                stationId,
                currentSeq,
                50,
              );
            },
            { targetOutletId: outletId },
          );

          for (const ev of fresh.events) {
            reply.raw.write(`event: kitchen_event\nid: ${ev.stationSequence}\ndata: ${JSON.stringify(ev)}\n\n`);
          }
          currentSeq = fresh.lastSequence;
          reply.raw.write(': keepalive\n\n');
        } catch (err) {
          clearInterval(interval);
          reply.raw.end();
        }
      }, 3000);

      request.raw.on('close', () => {
        clearInterval(interval);
      });
    },
  );
};

export default kdsRoutes;
