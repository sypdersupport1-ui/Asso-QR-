import type { FastifyPluginAsync, FastifyRequest, FastifyReply } from 'fastify';
import { sql } from 'drizzle-orm';
import crypto from 'node:crypto';
import { kdsRoutes } from './kds.routes.ts';
import { adminRoutes } from './admin.routes.ts';
import {
  listStaffOrders,
  listAssignedDeliveriesOperation,
  acceptStaffOrderAtomic,
  acceptSeatDeliveryHandoverOperation,
  cancelStaffOrderOperation,
  deliverSeatOrderOperation,
  reassignSeatDeliveryStaffOperation,
} from '../../domain/staff-order-service.ts';
import {
  updateMasterMenuItemPriceOperation,
  overrideOutletMenuItemPriceOperation,
} from '../../domain/menu-service.ts';
import {
  recordPaymentOperation,
  listBillPaymentsOperation,
  getStaffBillReceiptOperation,
  voidPaymentOperation,
  recordRefundOperation,
  resolveExternalReceiptOperation,
  listUnallocatedExternalReceiptsOperation,
  resolveExternalReceiptToOrderOperation,
  cancelReplacementOrderBeforeFulfillmentOperation,
  reverseSettledReplacementOrderRoute1Operation,
  refundSettledReplacementOrderRoute2Operation,
  confirmCashRefundDisbursementOperation,
  getExternalReceiptHistoryOperation,
} from '../../domain/payment-service.ts';
import {
  applyBillAdjustmentOperation,
  settleBillOperation,
  writeOffBillOperation,
  turnoverTableOperation,
} from '../../domain/settlement-service.ts';
import {
  listManagerResolutionOrdersOperation,
  resolveManagerCollectBalanceOperation,
  resolveManagerRefundOperation,
  resolveManagerRouteExternalReceiptOperation,
} from '../../domain/pay-first-service.ts';
import {
  openCashDrawerShiftOperation,
  recordCashDrawerMovementOperation,
  closeCashDrawerShiftOperation,
  approveCashDrawerEscalationOperation,
  getActiveCashDrawerShiftOperation,
  listPendingCashDrawerEscalationsOperation,
  listFinancialEscalationNotificationsOperation,
  retryFinancialEscalationNotificationOperation,
  acknowledgeFinancialEscalationNotificationOperation,
} from '../../domain/cash-drawer-service.ts';
import {
  getDailyPosTenderSummary,
  getVoidAndWriteOffAuditReport,
  getUnallocatedReceiptAgingReport,
  executeBusinessDayClose,
  getBusinessDayCloseHistory,
} from '../../domain/reconciliation-service.ts';
import type {
  PaymentView,
  BillFinancialSummary,
  PaymentMethod,
  AdjustmentType,
  BillAdjustmentView,
  RefundView,
} from '../../domain/types.ts';
import { authorize } from '../../domain/rbac-service.ts';
import { resolveApprovalPolicy, createApprovalRequest } from '../../domain/approval-service.ts';
import { DomainError } from '../../plugins/error-handler.ts';
import {
  type StaffPrincipal,
  type StaffAuthSession,
  attachStaffSessionCookieTokenTransaction,
  withStaffCookieAuthResolutionTransaction,
  getStaffBootstrapProfileTransaction,
  listStaffSessionsTransaction,
  revokeStaffSessionTransaction,
  revokeAllStaffSessionsTransaction,
  StaffAuthenticationError,
} from '../../../../../packages/db/src/infra/transaction-context.ts';
import {
  authenticateStaffRequest,
  assertStaffCookieCsrf,
  extractStaffSessionCookie,
  generateOpaqueStaffSessionToken,
  formatStaffSessionSetCookie,
  formatStaffSessionClearCookie,
  appendSetCookieHeader,
  setNoStoreSecurityHeaders,
} from '../../infra/staff-session-cookie.ts';

declare module 'fastify' {
  interface FastifyRequest {
    staffPrincipal?: StaffPrincipal;
    staffSession?: StaffAuthSession;
    staffAuthMethod?: 'bearer' | 'cookie';
  }
}

/**
 * Staff v1 Routes
 *
 * Mounted exactly at prefix: `/staff/v1`
 * Matching OpenAPI specification paths:
 * - GET  /staff/v1/orders
 * - POST /staff/v1/orders/{id}/accept
 * - POST /staff/v1/orders/{id}/cancel
 * - GET  /staff/v1/sessions
 * - POST /staff/v1/sessions/{id}/revoke
 * - POST /staff/v1/sessions/revoke-all
 *
 * AUTHENTICATION PREREQUISITE (DEC-025 Approved Baseline):
 * 1. Verifies Bearer JWT signature, issuer, audience, and claims via SupabaseJwtVerifier.
 * 2. Resolves Supabase User ID to active ASSO staff account via transaction-context.
 * 3. Enforces 1h idle timeout, 12h absolute session lifetime, and immediate revocation.
 * 4. Fails closed on any signature mismatch, deactivated account, or expired/revoked session.
 */
export const staffRoutes: FastifyPluginAsync = async (fastify) => {
  // Pre-handler hook verifying staff authentication (Bearer JWT or opaque HttpOnly session cookie)
  fastify.addHook('preHandler', async (request: FastifyRequest, reply: FastifyReply) => {
    const routeUrl = request.routeOptions?.url || request.url.split('?')[0] || '';

    // Logout handles CSRF, best-effort revocation, and unconditional cookie clearing itself
    if (request.method === 'POST' && (routeUrl === '/staff/v1/auth/logout' || routeUrl === '/auth/logout')) {
      return;
    }

    // Session exchange strictly requires Supabase Bearer JWT (never cookie)
    if (request.method === 'POST' && (routeUrl === '/staff/v1/auth/session' || routeUrl === '/auth/session')) {
      await authenticateStaffRequest(fastify, request, reply, {
        requireBearerOnly: true,
        defaultActivityType: 'qualifying_user_action',
      });
      return;
    }

    await authenticateStaffRequest(fastify, request, reply, {
      allowDeviceToken: true,
    });
  });

  /**
   * POST /staff/v1/auth/session
   * Exchanges a verified Supabase Bearer JWT for an opaque HttpOnly staff session cookie (P0-03 Option A).
   * - Generates 32 random bytes; persists SHA-256 hex digest only in staff_sessions.session_token_hash.
   * - Never returns the raw session token or Supabase JWT in JSON.
   * CLASSIFICATION: qualifying_user_action.
   */
  fastify.post(
    '/auth/session',
    {
      config: {
        activityType: 'qualifying_user_action',
        rateLimit: (fastify as any).rateLimitSecurityConfig?.staffLogin ?? {
          max: 10,
          timeWindow: 60_000,
        },
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const principal = request.staffPrincipal!;
      const session = request.staffSession!;

      const { rawToken, tokenHash } = generateOpaqueStaffSessionToken();
      const attached = await attachStaffSessionCookieTokenTransaction(
        fastify.db,
        principal.tenantId,
        session.id,
        tokenHash,
      );
      if (!attached) {
        appendSetCookieHeader(reply, formatStaffSessionClearCookie());
        setNoStoreSecurityHeaders(reply);
        throw new DomainError(
          'staff_session_expired',
          'Staff session is revoked or expired and cannot be exchanged',
          401,
        );
      }

      const profile = await getStaffBootstrapProfileTransaction(fastify.db, principal, session);

      setNoStoreSecurityHeaders(reply);
      appendSetCookieHeader(reply, formatStaffSessionSetCookie(rawToken, session.absoluteExpiresAt));
      return reply.status(200).send(profile);
    },
  );

  /**
   * GET /staff/v1/auth/me
   * Returns server-authoritative staff profile, assigned outlets, active role assignments,
   * and dynamic permissions for the authenticated session (cookie or Bearer).
   * CLASSIFICATION: passive_polling (never extends the 1-hour idle timeout).
   */
  fastify.get(
    '/auth/me',
    { config: { activityType: 'passive_polling' } },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const principal = request.staffPrincipal!;
      const session = request.staffSession!;

      const profile = await getStaffBootstrapProfileTransaction(fastify.db, principal, session);
      setNoStoreSecurityHeaders(reply);
      return reply.status(200).send(profile);
    },
  );

  /**
   * POST /staff/v1/auth/logout
   * Revokes the current server-side staff session and clears the HttpOnly session cookie.
   * Idempotent: always clears the cookie and returns 200 OK even if the session is already expired/revoked.
   * Enforces CSRF Origin + custom header checks when authenticated via cookie.
   * CLASSIFICATION: qualifying_user_action.
   */
  fastify.post(
    '/auth/logout',
    { config: { activityType: 'qualifying_user_action' } },
    async (request: FastifyRequest, reply: FastifyReply) => {
      setNoStoreSecurityHeaders(reply);

      const authHeader = request.headers.authorization;
      const cookieToken = extractStaffSessionCookie(request);

      if (authHeader !== undefined) {
        // Explicit Bearer logout
        await authenticateStaffRequest(fastify, request, reply, {
          requireBearerOnly: true,
          defaultActivityType: 'qualifying_user_action',
        });
        if (request.staffPrincipal && request.staffSession) {
          await revokeStaffSessionTransaction(
            fastify.db,
            request.staffPrincipal,
            request.staffSession.id,
            'user_logout',
          );
        }
      } else if (cookieToken !== undefined) {
        // Enforce CSRF before mutating server-side session state via cookie
        assertStaffCookieCsrf(request);
        if (fastify.db) {
          try {
            const { principal, session } = await withStaffCookieAuthResolutionTransaction(fastify.db, {
              rawSessionToken: cookieToken,
              activityType: 'qualifying_user_action',
            });
            await revokeStaffSessionTransaction(fastify.db, principal, session.id, 'user_logout');
          } catch (err: any) {
            if (!(err instanceof StaffAuthenticationError)) {
              throw err;
            }
            // Already invalid/expired/revoked — proceed to clear cookie idempotently
          }
        }
      }

      appendSetCookieHeader(reply, formatStaffSessionClearCookie());
      return reply.status(200).send({ status: 'logged_out' });
    },
  );

  /**
   * GET /staff/v1/orders
   * Retrieves pending orders for the staff member's assigned outlet.
   * CLASSIFICATION: passive_polling (read query; does not extend idle timeout).
   */
  fastify.get(
    '/orders',
    { config: { activityType: 'passive_polling' } },
    async (
      request: FastifyRequest<{
        Querystring: { status?: string; outlet_id?: string; limit?: number };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const outletId = request.query.outlet_id;

      if (!outletId) {
        throw new DomainError('outlet_id_required', 'outlet_id query parameter is required', 400);
      }

      const orders = await fastify.withStaffTenantTransaction(
        principal,
        async (tx) => {
          return await listStaffOrders(tx, principal, outletId, {
            status: request.query.status,
            limit: request.query.limit,
          });
        },
        { targetOutletId: outletId },
      );

      return reply.status(200).send({
        orders,
        next_cursor: null,
      });
    },
  );

  /**
   * GET /staff/v1/outlets/:outletId/assigned-deliveries
   * Lists Cinema SeatDelivery orders assigned strictly to the authenticated StaffPrincipal.
   */
  fastify.get(
    '/outlets/:outletId/assigned-deliveries',
    async (
      request: FastifyRequest<{
        Params: { outletId: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { outletId } = request.params;

      const deliveries = await fastify.withStaffTenantTransaction(
        principal,
        async (tx) => {
          return await listAssignedDeliveriesOperation(tx, principal, outletId);
        },
        { targetOutletId: outletId },
      );

      return reply.status(200).send({ deliveries });
    },
  );

  /**
   * POST /staff/v1/orders/{id}/accept
   * Accepts a pending order and performs atomic release transition.
   * CLASSIFICATION: qualifying_user_action (deliberate staff operation; refreshes idle clock).
   */
  fastify.post(
    '/orders/:id/accept',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { id: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { id: orderId } = request.params;
      const idempotencyKey = request.headers['idempotency-key'] as string;

      const result = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        return await acceptStaffOrderAtomic(tx, principal, orderId, idempotencyKey);
      });

      return reply.status(200).send(result);
    },
  );

  /**
   * POST /staff/v1/outlets/:outletId/orders/:orderId/deliver
   * Confirms customer seat delivery for a cinema SeatDelivery order after kitchen handover.
   */
  fastify.post(
    '/outlets/:outletId/orders/:orderId/deliver',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { outletId: string; orderId: string };
        Body?: { managerOverride?: boolean; overrideReason?: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { outletId, orderId } = request.params;
      const idempotencyKey = request.headers['idempotency-key'] as string | undefined;

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx) => {
          return await deliverSeatOrderOperation(tx, principal, outletId, orderId, idempotencyKey, {
            managerOverride: request.body?.managerOverride,
            overrideReason: request.body?.overrideReason,
          });
        },
        { targetOutletId: outletId },
      );

      return reply.status(200).send(result);
    },
  );

  /**
   * POST /staff/v1/outlets/:outletId/orders/:orderId/accept-delivery
   * Independent recipient acceptance of an assigned Cinema SeatDelivery handover.
   */
  fastify.post(
    '/outlets/:outletId/orders/:orderId/accept-delivery',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { outletId: string; orderId: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { outletId, orderId } = request.params;

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx) => {
          return await acceptSeatDeliveryHandoverOperation(tx, principal, outletId, orderId);
        },
        { targetOutletId: outletId },
      );

      return reply.status(200).send(result);
    },
  );

  /**
   * POST /staff/v1/outlets/:outletId/orders/:orderId/reassign-delivery
   * Reassigns the delivery employee for a Cinema SeatDelivery order (manager only).
   */
  fastify.post(
    '/outlets/:outletId/orders/:orderId/reassign-delivery',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { outletId: string; orderId: string };
        Body: { newDeliveryStaffId: string; reason: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { outletId, orderId } = request.params;

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx) => {
          return await reassignSeatDeliveryStaffOperation(tx, principal, outletId, orderId, {
            newDeliveryStaffId: request.body?.newDeliveryStaffId,
            reason: request.body?.reason,
          });
        },
        { targetOutletId: outletId },
      );

      return reply.status(200).send(result);
    },
  );

  /**
   * POST /staff/v1/orders/{id}/cancel
   * Cancels a pending order with approval policy interception.
   * CLASSIFICATION: qualifying_user_action (deliberate staff operation; refreshes idle clock).
   */
  fastify.post(
    '/orders/:id/cancel',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body?: { reason?: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { id: orderId } = request.params;
      const rawIdempotencyKey = (request.headers['idempotency-key'] ||
        request.headers['x-idempotency-key']) as string | undefined;

      const result = await fastify.withStaffTenantTransaction(principal, async (tx) => {
        // 1. UUID validation
        const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        if (!uuidRegex.test(orderId)) {
          throw new DomainError('invalid_order_id', 'Order ID must be a valid UUID', 400);
        }

        // 2. Lock and load target order
        const orderRes: any = await tx.execute(sql`
          SELECT 
            "id",
            "tenant_id",
            "outlet_id",
            "status",
            "subtotal_paise",
            "tax_paise",
            "total_paise",
            "daily_order_number",
            "bill_id",
            "session_id",
            "terminal_at"
          FROM "orders"
          WHERE "id" = ${orderId}::uuid
            AND "tenant_id" = ${principal.tenantId}::uuid
          FOR UPDATE
        `);
        const orderRows = orderRes.rows || orderRes;
        if (!orderRows || orderRows.length === 0) {
          throw new DomainError('order_not_found', 'Order not found in this tenant', 404);
        }
        const order = orderRows[0];

        // 3. RBAC Authorization: check 'orders.cancel' permission in target outlet scope
        const authDecision = await authorize(tx, {
          principal,
          permission: 'orders.cancel',
          tenantId: principal.tenantId,
          outletId: order.outlet_id,
        });
        if (!authDecision.allowed) {
          throw new DomainError(
            authDecision.code || 'permission_denied',
            authDecision.reason || 'Staff member does not have permission to cancel orders',
            403,
          );
        }

        const reason = request.body?.reason;
        const normalizedPayload = JSON.stringify({
          orderId: order.id,
          reason: reason ?? null,
        });
        const requestHash = crypto.createHash('sha256').update(normalizedPayload).digest('hex');

        // Idempotency cache check (must precede lifecycle check so identical retries succeed)
        if (rawIdempotencyKey) {
          const idemRes: any = await tx.execute(sql`
            SELECT "id", "request_hash", "response_status", "response_body"
            FROM "idempotency_keys"
            WHERE "tenant_id" = ${principal.tenantId}::uuid
              AND "outlet_id" = ${order.outlet_id}::uuid
              AND "scope" = 'staff_order_cancellation'
              AND "idempotency_key" = ${rawIdempotencyKey}
            LIMIT 1
          `);
          const idemRows = idemRes.rows || idemRes;
          if (idemRows && idemRows.length > 0) {
            const existing = idemRows[0];
            if (existing.request_hash !== requestHash) {
              throw new DomainError(
                'idempotency_conflict',
                'Idempotency key reuse with differing payload',
                409,
              );
            }
            if (existing.response_status && existing.response_body) {
              return {
                statusCode: existing.response_status,
                body: JSON.parse(existing.response_body),
              };
            }
            throw new DomainError(
              'idempotency_in_flight',
              'A request with this idempotency key is currently processing',
              409,
            );
          }
        }

        // 4. Financial safety pre-check
        if (order.bill_id !== null || order.session_id !== null) {
          throw new DomainError(
            'cancellation_requires_billing_resolution',
            'Orders linked to an active bill or table session cannot be cancelled without billing reconciliation',
            409,
          );
        }

        // 5. Lifecycle pre-checks
        if (order.status === 'Cancelled') {
          throw new DomainError('order_already_cancelled', 'Order is already cancelled', 409);
        }
        if (['Completed', 'Rejected', 'Expired'].includes(order.status)) {
          throw new DomainError(
            'order_already_terminal',
            `Cannot cancel order in terminal '${order.status}' status`,
            409,
          );
        }
        if (order.status !== 'AwaitingStaffAcceptance') {
          throw new DomainError(
            'order_ineligible_for_cancellation',
            `Cannot cancel order in '${order.status}' status; only 'AwaitingStaffAcceptance' orders are eligible in Phase 2D.1`,
            409,
          );
        }

        // 6. Approval Policy Resolution
        const policy = await resolveApprovalPolicy(
          tx,
          principal.tenantId,
          'orders.cancel',
          order.outlet_id,
        );
        if (!policy || !policy.is_enabled) {
          throw new DomainError(
            'approval_policy_not_found',
            'No enabled approval policy configured for sensitive action orders.cancel',
            403,
          );
        }

        let approvalRequired = true;
        if (policy.threshold_amount_paise !== null && policy.threshold_amount_paise !== undefined) {
          if (Number(order.total_paise) < Number(policy.threshold_amount_paise)) {
            approvalRequired = false;
          }
        }

        // Path A: Approval required -> create approval request (HTTP 202)
        if (approvalRequired) {
          const reqIdempotencyKey =
            rawIdempotencyKey ||
            `cancel_${order.id}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

          const approvalOutcome = await createApprovalRequest(tx, {
            actorPrincipal: principal,
            tenantId: principal.tenantId,
            outletId: order.outlet_id,
            actionType: 'orders.cancel',
            targetType: 'order',
            targetId: order.id,
            amountPaise: Number(order.total_paise),
            currency: 'INR',
            payload: {
              orderId: order.id,
              reason: reason || 'Staff order cancellation',
            },
            idempotencyKey: reqIdempotencyKey,
          });

          const approvalPayload = {
            status: 'approval_required',
            approval_request_id: approvalOutcome.request.id,
            action_type: 'orders.cancel',
            target_id: order.id,
            target_type: 'order',
            expires_at: approvalOutcome.request.expires_at,
            request: approvalOutcome.request,
          };

          if (rawIdempotencyKey) {
            await tx.execute(sql`
              INSERT INTO "idempotency_keys" (
                "tenant_id", "outlet_id", "scope", "idempotency_key", "request_hash", "response_status", "response_body", "expires_at"
              ) VALUES (
                ${principal.tenantId}::uuid, ${order.outlet_id}::uuid, 'staff_order_cancellation',
                ${rawIdempotencyKey}, ${requestHash}, 202, ${JSON.stringify(approvalPayload)}, NOW() + INTERVAL '24 hours'
              )
              ON CONFLICT ("tenant_id", "outlet_id", "scope", "idempotency_key")
              DO UPDATE SET "response_status" = 202, "response_body" = ${JSON.stringify(approvalPayload)}
            `);
          }

          return {
            statusCode: 202,
            body: approvalPayload,
          };
        }

        // Path B: Direct execution authorized (HTTP 200)
        if (rawIdempotencyKey) {
          // Reserve in-flight
          await tx.execute(sql`
            INSERT INTO "idempotency_keys" (
              "tenant_id", "outlet_id", "scope", "idempotency_key", "request_hash", "expires_at"
            ) VALUES (
              ${principal.tenantId}::uuid, ${order.outlet_id}::uuid, 'staff_order_cancellation',
              ${rawIdempotencyKey}, ${requestHash}, NOW() + INTERVAL '24 hours'
            )
          `);
        }

        const cancelResult = await cancelStaffOrderOperation(tx, {
          orderId: order.id,
          tenantId: principal.tenantId,
          outletId: order.outlet_id,
          actorUserId: principal.userId,
          reason,
          source: 'direct',
        });

        const responsePayload = {
          status: 'cancelled',
          order_id: cancelResult.orderId,
          outlet_id: cancelResult.outletId,
          daily_order_number: cancelResult.dailyOrderNumber,
          previous_status: cancelResult.previousStatus,
          terminal_at: cancelResult.cancelledAt,
          reason: cancelResult.reason,
        };

        if (rawIdempotencyKey) {
          await tx.execute(sql`
            UPDATE "idempotency_keys"
            SET "response_status" = 200,
                "response_body" = ${JSON.stringify(responsePayload)}
            WHERE "tenant_id" = ${principal.tenantId}::uuid
              AND "outlet_id" = ${order.outlet_id}::uuid
              AND "scope" = 'staff_order_cancellation'
              AND "idempotency_key" = ${rawIdempotencyKey}
          `);
        }

        return {
          statusCode: 200,
          body: responsePayload,
        };
      });

      return reply.status(result.statusCode).send(result.body);
    },
  );

  /**
   * PUT /staff/v1/menu/items/:id/price
   * Updates tenant's master menu item price.
   * Action: 'menu.price.update'
   * Permission: 'menu.price.update'
   * Scope: Tenant-wide
   */
  fastify.put(
    '/menu/items/:id/price',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: { new_price_paise: number };
        Headers: { 'idempotency-key'?: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const menuItemId = request.params.id;
      const { new_price_paise: newPricePaise } = request.body || {};
      const rawIdempotencyKey = request.headers['idempotency-key'] as string | undefined;

      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (!uuidRegex.test(menuItemId)) {
        throw new DomainError('invalid_menu_item_id', 'Menu item ID must be a valid UUID', 400);
      }

      if (
        typeof newPricePaise !== 'number' ||
        !Number.isInteger(newPricePaise) ||
        newPricePaise < 0 ||
        !Number.isFinite(newPricePaise)
      ) {
        throw new DomainError(
          'invalid_price',
          'new_price_paise must be a non-negative integer in paise',
          400,
        );
      }

      const requestHash = crypto
        .createHash('sha256')
        .update(JSON.stringify({ menuItemId, newPricePaise }))
        .digest('hex');

      const result = await fastify.withStaffTenantTransaction(principal, async (tx: any) => {
        // 1. RBAC authorization check for 'menu.price.update'
        const auth = await authorize(tx, {
          principal,
          permission: 'menu.price.update',
          tenantId: principal.tenantId,
        });

        if (!auth.allowed) {
          throw new DomainError(
            auth.code || 'unauthorized',
            auth.reason || 'Staff is not authorized to update menu prices',
            403,
          );
        }

        // 2. Idempotency replay check
        if (rawIdempotencyKey) {
          const idemRes: any = await tx.execute(sql`
            SELECT "request_hash", "response_status", "response_body", "expires_at"
            FROM "idempotency_keys"
            WHERE "tenant_id" = ${principal.tenantId}::uuid
              AND "outlet_id" IS NULL
              AND "scope" = 'menu_price_update'
              AND "idempotency_key" = ${rawIdempotencyKey}
            LIMIT 1
          `);
          const idemRows = idemRes.rows || idemRes;
          if (idemRows && idemRows.length > 0) {
            const keyRecord = idemRows[0];
            if (keyRecord.request_hash !== requestHash) {
              throw new DomainError(
                'idempotency_conflict',
                'Idempotency key reuse with differing request payload',
                409,
              );
            }
            if (keyRecord.response_status && keyRecord.response_body) {
              return {
                statusCode: keyRecord.response_status,
                body:
                  typeof keyRecord.response_body === 'string'
                    ? JSON.parse(keyRecord.response_body)
                    : keyRecord.response_body,
              };
            }
            throw new DomainError(
              'request_in_flight',
              'A request with this idempotency key is currently being processed',
              409,
            );
          }
        }

        // 3. Inspect target menu item row (lock FOR UPDATE)
        const itemRes: any = await tx.execute(sql`
          SELECT "id", "name", "master_price_paise", "is_active"
          FROM "menu_items"
          WHERE "id" = ${menuItemId}::uuid
            AND "tenant_id" = ${principal.tenantId}::uuid
          FOR UPDATE
        `);
        const itemRows = itemRes.rows || itemRes;
        if (!itemRows || itemRows.length === 0) {
          throw new DomainError('menu_item_not_found', 'Menu item not found in this tenant', 404);
        }
        const item = itemRows[0];
        if (!item.is_active) {
          throw new DomainError('menu_item_inactive', 'Cannot modify price of inactive menu item', 409);
        }

        const previousMasterPricePaise = Number(item.master_price_paise);

        // 4. Approval Policy Resolution
        const policy = await resolveApprovalPolicy(
          tx,
          principal.tenantId,
          'menu.price.update',
          null, // master menu is tenant-wide
        );

        let approvalRequired = false;
        if (policy && policy.is_enabled) {
          approvalRequired = true;
          if (policy.threshold_amount_paise !== null && policy.threshold_amount_paise !== undefined) {
            if (newPricePaise < Number(policy.threshold_amount_paise)) {
              approvalRequired = false;
            }
          }
        }

        // Path A: Approval required -> create approval request (HTTP 202)
        if (approvalRequired) {
          const reqIdempotencyKey =
            rawIdempotencyKey ||
            `price_upd_${menuItemId}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

          const approvalOutcome = await createApprovalRequest(tx, {
            actorPrincipal: principal,
            tenantId: principal.tenantId,
            outletId: null,
            actionType: 'menu.price.update',
            targetType: 'menu_item',
            targetId: menuItemId,
            amountPaise: newPricePaise,
            currency: 'INR',
            payload: {
              menuItemId,
              previousMasterPricePaise,
              newPricePaise,
            },
            idempotencyKey: reqIdempotencyKey,
          });

          const approvalPayload = {
            status: 'approval_required',
            approval_request_id: approvalOutcome.request.id,
            action_type: 'menu.price.update',
            target_id: menuItemId,
            target_type: 'menu_item',
            expires_at: approvalOutcome.request.expires_at,
            request: approvalOutcome.request,
          };

          if (rawIdempotencyKey) {
            await tx.execute(sql`
              INSERT INTO "idempotency_keys" (
                "tenant_id", "outlet_id", "scope", "idempotency_key", "request_hash", "response_status", "response_body", "expires_at"
              ) VALUES (
                ${principal.tenantId}::uuid, NULL, 'menu_price_update',
                ${rawIdempotencyKey}, ${requestHash}, 202, ${JSON.stringify(approvalPayload)}, NOW() + INTERVAL '24 hours'
              )
              ON CONFLICT ("tenant_id", "scope", "idempotency_key") WHERE "outlet_id" IS NULL
              DO UPDATE SET "response_status" = 202, "response_body" = ${JSON.stringify(approvalPayload)}
            `);
          }

          return {
            statusCode: 202,
            body: approvalPayload,
          };
        }

        // Path B: Direct execution authorized (HTTP 200)
        if (rawIdempotencyKey) {
          await tx.execute(sql`
            INSERT INTO "idempotency_keys" (
              "tenant_id", "outlet_id", "scope", "idempotency_key", "request_hash", "expires_at"
            ) VALUES (
              ${principal.tenantId}::uuid, NULL, 'menu_price_update',
              ${rawIdempotencyKey}, ${requestHash}, NOW() + INTERVAL '24 hours'
            )
            ON CONFLICT ("tenant_id", "scope", "idempotency_key") WHERE "outlet_id" IS NULL
            DO NOTHING
          `);
        }

        const updateResult = await updateMasterMenuItemPriceOperation(tx, {
          menuItemId,
          tenantId: principal.tenantId,
          newPricePaise,
          actorUserId: principal.userId,
          source: 'direct',
        });

        const responsePayload = {
          status: 'updated',
          menu_item_id: updateResult.menuItemId,
          name: updateResult.name,
          previous_master_price_paise: updateResult.previousMasterPricePaise,
          new_master_price_paise: updateResult.newMasterPricePaise,
          updated_at: updateResult.updatedAt,
        };

        if (rawIdempotencyKey) {
          await tx.execute(sql`
            UPDATE "idempotency_keys"
            SET "response_status" = 200,
                "response_body" = ${JSON.stringify(responsePayload)}
            WHERE "tenant_id" = ${principal.tenantId}::uuid
              AND "outlet_id" IS NULL
              AND "scope" = 'menu_price_update'
              AND "idempotency_key" = ${rawIdempotencyKey}
          `);
        }

        return {
          statusCode: 200,
          body: responsePayload,
        };
      });

      return reply.status(result.statusCode).send(result.body);
    },
  );

  /**
   * PUT /staff/v1/outlets/:outletId/menu/items/:id/override-price
   * Creates or updates an outlet-specific price override.
   * Action: 'menu.price.override'
   * Permission: 'menu.price.override'
   * Scope: Outlet-scoped
   */
  fastify.put(
    '/outlets/:outletId/menu/items/:id/override-price',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { outletId: string; id: string };
        Body: { override_price_paise: number };
        Headers: { 'idempotency-key'?: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { outletId, id: menuItemId } = request.params;
      const { override_price_paise: overridePricePaise } = request.body || {};
      const rawIdempotencyKey = request.headers['idempotency-key'] as string | undefined;

      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (!uuidRegex.test(outletId)) {
        throw new DomainError('invalid_outlet_id', 'Outlet ID must be a valid UUID', 400);
      }
      if (!uuidRegex.test(menuItemId)) {
        throw new DomainError('invalid_menu_item_id', 'Menu item ID must be a valid UUID', 400);
      }

      if (
        typeof overridePricePaise !== 'number' ||
        !Number.isInteger(overridePricePaise) ||
        overridePricePaise < 0 ||
        !Number.isFinite(overridePricePaise)
      ) {
        throw new DomainError(
          'invalid_price',
          'override_price_paise must be a non-negative integer in paise',
          400,
        );
      }

      const requestHash = crypto
        .createHash('sha256')
        .update(JSON.stringify({ outletId, menuItemId, overridePricePaise }))
        .digest('hex');

      const result = await fastify.withStaffTenantTransaction(principal, async (tx: any) => {
        // 1. RBAC authorization check for 'menu.price.override' at outlet
        const auth = await authorize(tx, {
          principal,
          permission: 'menu.price.override',
          tenantId: principal.tenantId,
          outletId,
        });

        if (!auth.allowed) {
          throw new DomainError(
            auth.code || 'unauthorized',
            auth.reason || 'Staff is not authorized to override menu prices at this outlet',
            403,
          );
        }

        // 2. Idempotency replay check
        if (rawIdempotencyKey) {
          const idemRes: any = await tx.execute(sql`
            SELECT "request_hash", "response_status", "response_body", "expires_at"
            FROM "idempotency_keys"
            WHERE "tenant_id" = ${principal.tenantId}::uuid
              AND "outlet_id" = ${outletId}::uuid
              AND "scope" = 'menu_price_override'
              AND "idempotency_key" = ${rawIdempotencyKey}
            LIMIT 1
          `);
          const idemRows = idemRes.rows || idemRes;
          if (idemRows && idemRows.length > 0) {
            const keyRecord = idemRows[0];
            if (keyRecord.request_hash !== requestHash) {
              throw new DomainError(
                'idempotency_conflict',
                'Idempotency key reuse with differing request payload',
                409,
              );
            }
            if (keyRecord.response_status && keyRecord.response_body) {
              return {
                statusCode: keyRecord.response_status,
                body:
                  typeof keyRecord.response_body === 'string'
                    ? JSON.parse(keyRecord.response_body)
                    : keyRecord.response_body,
              };
            }
            throw new DomainError(
              'request_in_flight',
              'A request with this idempotency key is currently being processed',
              409,
            );
          }
        }

        // 3. Inspect outlet, item, and current override
        const outletRes: any = await tx.execute(sql`
          SELECT "id", "currency", "is_active"
          FROM "outlets"
          WHERE "id" = ${outletId}::uuid
            AND "tenant_id" = ${principal.tenantId}::uuid
          LIMIT 1
        `);
        const outletRows = outletRes.rows || outletRes;
        if (!outletRows || outletRows.length === 0 || !outletRows[0].is_active) {
          throw new DomainError('outlet_not_found', 'Outlet not found or inactive in this tenant', 404);
        }

        const itemRes: any = await tx.execute(sql`
          SELECT "id", "name", "master_price_paise", "is_active"
          FROM "menu_items"
          WHERE "id" = ${menuItemId}::uuid
            AND "tenant_id" = ${principal.tenantId}::uuid
          FOR UPDATE
        `);
        const itemRows = itemRes.rows || itemRes;
        if (!itemRows || itemRows.length === 0) {
          throw new DomainError('menu_item_not_found', 'Menu item not found in this tenant', 404);
        }
        const item = itemRows[0];
        if (!item.is_active) {
          throw new DomainError('menu_item_inactive', 'Cannot override price of inactive menu item', 409);
        }

        const overrideRes: any = await tx.execute(sql`
          SELECT "is_available", "override_price_paise"
          FROM "menu_item_outlet_overrides"
          WHERE "tenant_id" = ${principal.tenantId}::uuid
            AND "outlet_id" = ${outletId}::uuid
            AND "menu_item_id" = ${menuItemId}::uuid
          FOR UPDATE
        `);
        const overrideRows = overrideRes.rows || overrideRes;
        const existingOverride = overrideRows && overrideRows.length > 0 ? overrideRows[0] : null;
        const previousOverridePricePaise =
          existingOverride && existingOverride.override_price_paise !== null
            ? Number(existingOverride.override_price_paise)
            : null;

        const operation = previousOverridePricePaise === null ? 'create' : 'update';

        // 4. Approval Policy Resolution
        const policy = await resolveApprovalPolicy(
          tx,
          principal.tenantId,
          'menu.price.override',
          outletId,
        );

        let approvalRequired = false;
        if (policy && policy.is_enabled) {
          approvalRequired = true;
          if (policy.threshold_amount_paise !== null && policy.threshold_amount_paise !== undefined) {
            if (overridePricePaise < Number(policy.threshold_amount_paise)) {
              approvalRequired = false;
            }
          }
        }

        // Path A: Approval required (HTTP 202)
        if (approvalRequired) {
          const reqIdempotencyKey =
            rawIdempotencyKey ||
            `override_${outletId}_${menuItemId}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

          const approvalOutcome = await createApprovalRequest(tx, {
            actorPrincipal: principal,
            tenantId: principal.tenantId,
            outletId,
            actionType: 'menu.price.override',
            targetType: 'menu_item',
            targetId: menuItemId,
            amountPaise: overridePricePaise,
            currency: 'INR',
            payload: {
              menuItemId,
              outletId,
              operation,
              previousOverridePricePaise,
              overridePricePaise,
            },
            idempotencyKey: reqIdempotencyKey,
          });

          const approvalPayload = {
            status: 'approval_required',
            approval_request_id: approvalOutcome.request.id,
            action_type: 'menu.price.override',
            target_id: menuItemId,
            target_type: 'menu_item',
            outlet_id: outletId,
            expires_at: approvalOutcome.request.expires_at,
            request: approvalOutcome.request,
          };

          if (rawIdempotencyKey) {
            await tx.execute(sql`
              INSERT INTO "idempotency_keys" (
                "tenant_id", "outlet_id", "scope", "idempotency_key", "request_hash", "response_status", "response_body", "expires_at"
              ) VALUES (
                ${principal.tenantId}::uuid, ${outletId}::uuid, 'menu_price_override',
                ${rawIdempotencyKey}, ${requestHash}, 202, ${JSON.stringify(approvalPayload)}, NOW() + INTERVAL '24 hours'
              )
              ON CONFLICT ("tenant_id", "outlet_id", "scope", "idempotency_key")
              DO UPDATE SET "response_status" = 202, "response_body" = ${JSON.stringify(approvalPayload)}
            `);
          }

          return {
            statusCode: 202,
            body: approvalPayload,
          };
        }

        // Path B: Direct execution (HTTP 200)
        if (rawIdempotencyKey) {
          await tx.execute(sql`
            INSERT INTO "idempotency_keys" (
              "tenant_id", "outlet_id", "scope", "idempotency_key", "request_hash", "expires_at"
            ) VALUES (
              ${principal.tenantId}::uuid, ${outletId}::uuid, 'menu_price_override',
              ${rawIdempotencyKey}, ${requestHash}, NOW() + INTERVAL '24 hours'
            )
          `);
        }

        const overrideResult = await overrideOutletMenuItemPriceOperation(tx, {
          menuItemId,
          outletId,
          tenantId: principal.tenantId,
          operation,
          overridePricePaise,
          actorUserId: principal.userId,
          source: 'direct',
        });

        const responsePayload = {
          status: 'overridden',
          menu_item_id: overrideResult.menuItemId,
          outlet_id: overrideResult.outletId,
          name: overrideResult.name,
          operation: overrideResult.operation,
          previous_override_price_paise: overrideResult.previousOverridePricePaise,
          new_override_price_paise: overrideResult.newOverridePricePaise,
          master_price_paise: overrideResult.masterPricePaise,
          effective_price_paise: overrideResult.effectivePricePaise,
          updated_at: overrideResult.updatedAt,
        };

        if (rawIdempotencyKey) {
          await tx.execute(sql`
            UPDATE "idempotency_keys"
            SET "response_status" = 200,
                "response_body" = ${JSON.stringify(responsePayload)}
            WHERE "tenant_id" = ${principal.tenantId}::uuid
              AND "outlet_id" = ${outletId}::uuid
              AND "scope" = 'menu_price_override'
              AND "idempotency_key" = ${rawIdempotencyKey}
          `);
        }

        return {
          statusCode: 200,
          body: responsePayload,
        };
      });

      return reply.status(result.statusCode).send(result.body);
    },
  );

  /**
   * DELETE /staff/v1/outlets/:outletId/menu/items/:id/override-price
   * Removes an outlet-specific price override and restores master price inheritance.
   * Action: 'menu.price.override'
   * Permission: 'menu.price.override'
   * Scope: Outlet-scoped
   */
  fastify.delete(
    '/outlets/:outletId/menu/items/:id/override-price',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { outletId: string; id: string };
        Headers: { 'idempotency-key'?: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { outletId, id: menuItemId } = request.params;
      const rawIdempotencyKey = request.headers['idempotency-key'] as string | undefined;

      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (!uuidRegex.test(outletId)) {
        throw new DomainError('invalid_outlet_id', 'Outlet ID must be a valid UUID', 400);
      }
      if (!uuidRegex.test(menuItemId)) {
        throw new DomainError('invalid_menu_item_id', 'Menu item ID must be a valid UUID', 400);
      }

      const requestHash = crypto
        .createHash('sha256')
        .update(JSON.stringify({ outletId, menuItemId, operation: 'remove' }))
        .digest('hex');

      const result = await fastify.withStaffTenantTransaction(principal, async (tx: any) => {
        // 1. RBAC authorization check for 'menu.price.override' at outlet
        const auth = await authorize(tx, {
          principal,
          permission: 'menu.price.override',
          tenantId: principal.tenantId,
          outletId,
        });

        if (!auth.allowed) {
          throw new DomainError(
            auth.code || 'unauthorized',
            auth.reason || 'Staff is not authorized to override menu prices at this outlet',
            403,
          );
        }

        // 2. Idempotency replay check
        if (rawIdempotencyKey) {
          const idemRes: any = await tx.execute(sql`
            SELECT "request_hash", "response_status", "response_body", "expires_at"
            FROM "idempotency_keys"
            WHERE "tenant_id" = ${principal.tenantId}::uuid
              AND "outlet_id" = ${outletId}::uuid
              AND "scope" = 'menu_price_override_remove'
              AND "idempotency_key" = ${rawIdempotencyKey}
            LIMIT 1
          `);
          const idemRows = idemRes.rows || idemRes;
          if (idemRows && idemRows.length > 0) {
            const keyRecord = idemRows[0];
            if (keyRecord.request_hash !== requestHash) {
              throw new DomainError(
                'idempotency_conflict',
                'Idempotency key reuse with differing request payload',
                409,
              );
            }
            if (keyRecord.response_status && keyRecord.response_body) {
              return {
                statusCode: keyRecord.response_status,
                body:
                  typeof keyRecord.response_body === 'string'
                    ? JSON.parse(keyRecord.response_body)
                    : keyRecord.response_body,
              };
            }
            throw new DomainError(
              'request_in_flight',
              'A request with this idempotency key is currently being processed',
              409,
            );
          }
        }

        // 3. Inspect target override
        const overrideRes: any = await tx.execute(sql`
          SELECT "override_price_paise"
          FROM "menu_item_outlet_overrides"
          WHERE "tenant_id" = ${principal.tenantId}::uuid
            AND "outlet_id" = ${outletId}::uuid
            AND "menu_item_id" = ${menuItemId}::uuid
          FOR UPDATE
        `);
        const overrideRows = overrideRes.rows || overrideRes;
        const existingOverride = overrideRows && overrideRows.length > 0 ? overrideRows[0] : null;
        if (!existingOverride || existingOverride.override_price_paise === null) {
          throw new DomainError(
            'override_not_found',
            'No existing outlet price override to remove',
            404,
          );
        }
        const previousOverridePricePaise = Number(existingOverride.override_price_paise);

        // 4. Approval Policy Resolution (removing override is an override action)
        const policy = await resolveApprovalPolicy(
          tx,
          principal.tenantId,
          'menu.price.override',
          outletId,
        );

        let approvalRequired = false;
        if (policy && policy.is_enabled) {
          approvalRequired = true;
          // For remove operations, if a threshold is configured, removal affects previousOverridePricePaise
          if (policy.threshold_amount_paise !== null && policy.threshold_amount_paise !== undefined) {
            if (previousOverridePricePaise < Number(policy.threshold_amount_paise)) {
              approvalRequired = false;
            }
          }
        }

        // Path A: Approval required (HTTP 202)
        if (approvalRequired) {
          const reqIdempotencyKey =
            rawIdempotencyKey ||
            `override_rem_${outletId}_${menuItemId}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

          const approvalOutcome = await createApprovalRequest(tx, {
            actorPrincipal: principal,
            tenantId: principal.tenantId,
            outletId,
            actionType: 'menu.price.override',
            targetType: 'menu_item',
            targetId: menuItemId,
            amountPaise: previousOverridePricePaise,
            currency: 'INR',
            payload: {
              menuItemId,
              outletId,
              operation: 'remove',
              previousOverridePricePaise,
            },
            idempotencyKey: reqIdempotencyKey,
          });

          const approvalPayload = {
            status: 'approval_required',
            approval_request_id: approvalOutcome.request.id,
            action_type: 'menu.price.override',
            target_id: menuItemId,
            target_type: 'menu_item',
            outlet_id: outletId,
            expires_at: approvalOutcome.request.expires_at,
            request: approvalOutcome.request,
          };

          if (rawIdempotencyKey) {
            await tx.execute(sql`
              INSERT INTO "idempotency_keys" (
                "tenant_id", "outlet_id", "scope", "idempotency_key", "request_hash", "response_status", "response_body", "expires_at"
              ) VALUES (
                ${principal.tenantId}::uuid, ${outletId}::uuid, 'menu_price_override_remove',
                ${rawIdempotencyKey}, ${requestHash}, 202, ${JSON.stringify(approvalPayload)}, NOW() + INTERVAL '24 hours'
              )
              ON CONFLICT ("tenant_id", "outlet_id", "scope", "idempotency_key")
              DO UPDATE SET "response_status" = 202, "response_body" = ${JSON.stringify(approvalPayload)}
            `);
          }

          return {
            statusCode: 202,
            body: approvalPayload,
          };
        }

        // Path B: Direct execution (HTTP 200)
        if (rawIdempotencyKey) {
          await tx.execute(sql`
            INSERT INTO "idempotency_keys" (
              "tenant_id", "outlet_id", "scope", "idempotency_key", "request_hash", "expires_at"
            ) VALUES (
              ${principal.tenantId}::uuid, ${outletId}::uuid, 'menu_price_override_remove',
              ${rawIdempotencyKey}, ${requestHash}, NOW() + INTERVAL '24 hours'
            )
          `);
        }

        const overrideResult = await overrideOutletMenuItemPriceOperation(tx, {
          menuItemId,
          outletId,
          tenantId: principal.tenantId,
          operation: 'remove',
          actorUserId: principal.userId,
          source: 'direct',
        });

        const responsePayload = {
          status: 'override_removed',
          menu_item_id: overrideResult.menuItemId,
          outlet_id: overrideResult.outletId,
          name: overrideResult.name,
          operation: 'remove',
          previous_override_price_paise: overrideResult.previousOverridePricePaise,
          new_override_price_paise: null,
          master_price_paise: overrideResult.masterPricePaise,
          effective_price_paise: overrideResult.effectivePricePaise,
          updated_at: overrideResult.updatedAt,
        };

        if (rawIdempotencyKey) {
          await tx.execute(sql`
            UPDATE "idempotency_keys"
            SET "response_status" = 200,
                "response_body" = ${JSON.stringify(responsePayload)}
            WHERE "tenant_id" = ${principal.tenantId}::uuid
              AND "outlet_id" = ${outletId}::uuid
              AND "scope" = 'menu_price_override_remove'
              AND "idempotency_key" = ${rawIdempotencyKey}
          `);
        }

        return {
          statusCode: 200,
          body: responsePayload,
        };
      });

      return reply.status(result.statusCode).send(result.body);
    },
  );

  /**
   * GET /staff/v1/sessions
   * Lists the authenticated staff member's device sessions.
   * CLASSIFICATION: passive_polling (read query; does not extend idle timeout).
   */
  fastify.get(
    '/sessions',
    { config: { activityType: 'passive_polling' } },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const principal = request.staffPrincipal!;
      const currentSession = request.staffSession;

      const sessions = await listStaffSessionsTransaction(fastify.db, principal);

      return reply.status(200).send({
        sessions: sessions.map((s) => ({
          id: s.id,
          provider_session_id: s.providerSessionId,
          authenticated_at: s.authenticatedAt.toISOString(),
          last_activity_at: s.lastActivityAt.toISOString(),
          absolute_expires_at: s.absoluteExpiresAt.toISOString(),
          is_active: s.revokedAt === null,
          is_current: currentSession ? s.id === currentSession.id : false,
          device_info: s.deviceInfo,
          revoked_at: s.revokedAt ? s.revokedAt.toISOString() : null,
        })),
      });
    },
  );

  /**
   * POST /staff/v1/sessions/:id/revoke
   * Revokes an individual device session belonging to the staff member.
   * CLASSIFICATION: qualifying_user_action (security intervention; refreshes idle clock).
   */
  fastify.post(
    '/sessions/:id/revoke',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body?: { reason?: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { id: sessionId } = request.params;
      const reason = request.body?.reason || 'user_logout';

      const revoked = await revokeStaffSessionTransaction(fastify.db, principal, sessionId, reason);

      if (!revoked) {
        throw new DomainError('session_not_found', 'Session not found or already revoked', 404);
      }

      return reply.status(200).send({
        status: 'revoked',
        session_id: sessionId,
      });
    },
  );

  /**
   * POST /staff/v1/sessions/revoke-all
   * Revokes all active device sessions belonging to the staff member.
   * CLASSIFICATION: qualifying_user_action (security intervention; refreshes idle clock).
   */
  fastify.post(
    '/sessions/revoke-all',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Body?: { reason?: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const reason = request.body?.reason || 'logout_all_devices';

      const count = await revokeAllStaffSessionsTransaction(fastify.db, principal, reason);

      return reply.status(200).send({
        status: 'all_sessions_revoked',
        revoked_count: count,
      });
    },
  );

  // ─── Helpers for Payment Response Formatting ─────────────────────────────
  function formatPaymentResponse(p: PaymentView) {
    return {
      id: p.id,
      tenant_id: p.tenantId,
      outlet_id: p.outletId,
      bill_id: p.billId,
      payment_method: p.paymentMethod,
      amount_paise: p.amountPaise,
      reference_id: p.referenceId,
      recorded_by_staff_id: p.recordedByStaffId,
      verified_by_staff_id: p.verifiedByStaffId,
      idempotency_key: p.idempotencyKey,
      is_voided: p.isVoided,
      recorded_at: p.recordedAt,
    };
  }

  function formatBillAdjustmentResponse(a: BillAdjustmentView | null) {
    if (!a) return null;
    return {
      id: a.id,
      tenant_id: a.tenantId,
      outlet_id: a.outletId,
      bill_id: a.billId,
      adjustment_type: a.adjustmentType,
      amount_paise: a.amountPaise,
      reason: a.reason,
      authorized_by_staff_id: a.authorizedByStaffId,
      approval_request_id: a.approvalRequestId,
      idempotency_key: a.idempotencyKey,
      created_at: a.createdAt,
    };
  }

  function formatBillSummaryResponse(s: BillFinancialSummary) {
    return {
      bill_id: s.billId,
      subtotal_paise: s.subtotalPaise,
      tax_paise: s.taxPaise,
      total_payable_paise: s.totalPayablePaise,
      total_valid_payments_paise: s.totalValidPaymentsPaise,
      total_refunds_paise: s.totalRefundsPaise,
      total_reversals_paise: s.totalReversalsPaise || 0,
      net_valid_paise: s.netValidPaise,
      derived_status: s.derivedStatus,
      is_closed: s.isClosed,
      closure_kind: s.closureKind,
    };
  }

  function formatVoidEventResponse(v: any) {
    return {
      id: v.id,
      tenant_id: v.tenantId,
      outlet_id: v.outletId,
      bill_id: v.billId,
      payment_id: v.paymentId,
      void_reason: v.voidReason,
      voided_by_staff_id: v.voidedByStaffId,
      requires_approval: v.requiresApproval,
      approval_request_id: v.approvalRequestId,
      idempotency_key: v.idempotencyKey,
      created_at: v.createdAt,
    };
  }

  function formatRefundResponse(r: RefundView) {
    return {
      id: r.id,
      tenant_id: r.tenantId,
      outlet_id: r.outletId,
      bill_id: r.billId,
      payment_id: r.paymentId,
      external_receipt_id: r.externalReceiptId,
      amount_paise: r.amountPaise,
      reason: r.reason,
      authorized_by_staff_id: r.authorizedByStaffId,
      idempotency_key: r.idempotencyKey,
      recorded_at: r.recordedAt,
    };
  }

  /**
   * POST /staff/v1/bills/:id/payments
   * Records an append-only payment tender (Cash, Card, UPI) against an Open bill.
   * CLASSIFICATION: qualifying_user_action (financial transaction; refreshes idle clock).
   */
  fastify.post(
    '/bills/:id/payments',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: {
          outlet_id: string;
          payment_method: PaymentMethod;
          amount_paise: number;
          reference_id?: string | null;
          verified_by_staff_id?: string | null;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { id: billId } = request.params;
      const idempotencyKey = (request.headers['idempotency-key'] ||
        request.headers['x-idempotency-key']) as string | undefined;

      if (!idempotencyKey || idempotencyKey.trim().length === 0) {
        throw new DomainError('missing_idempotency_key', 'Idempotency-Key header is required', 400);
      }

      const { outlet_id, payment_method, amount_paise, reference_id, verified_by_staff_id } = request.body || {};

      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required in request body', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await recordPaymentOperation(tx, principal, {
            billId,
            outletId: outlet_id,
            paymentMethod: payment_method,
            amountPaise: amount_paise,
            referenceId: reference_id,
            verifiedByStaffId: verified_by_staff_id,
            idempotencyKey,
          });
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send({
        payment: formatPaymentResponse(result.payment),
        bill_summary: formatBillSummaryResponse(result.billSummary),
      });
    },
  );

  /**
   * GET /staff/v1/bills/:id/payments
   * Lists all recorded payments and dynamically derived financial status for a bill.
   * CLASSIFICATION: passive (read-only query).
   */
  fastify.get(
    '/bills/:id/payments',
    { config: { activityType: 'passive' } },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Querystring: { outlet_id?: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { id: billId } = request.params;
      const outletId = request.query.outlet_id;

      if (!outletId) {
        throw new DomainError('missing_outlet_id', 'outlet_id query parameter is required', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await listBillPaymentsOperation(tx, principal, billId, outletId);
        },
        { targetOutletId: outletId },
      );

      return reply.status(200).send({
        bill_summary: formatBillSummaryResponse(result.billSummary),
        payments: result.payments.map(formatPaymentResponse),
      });
    },
  );

  /**
   * GET /staff/v1/bills/:id/receipt
   * Returns a read-only itemized Order & Payment Receipt for an outlet bill.
   * CLASSIFICATION: passive (read-only query).
   */
  fastify.get(
    '/bills/:id/receipt',
    { config: { activityType: 'passive' } },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Querystring: { outlet_id?: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { id: billId } = request.params;
      const outletId = request.query.outlet_id;

      if (!outletId) {
        throw new DomainError('missing_outlet_id', 'outlet_id query parameter is required', 400);
      }

      const receipt = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await getStaffBillReceiptOperation(tx, principal, billId, outletId);
        },
        { targetOutletId: outletId },
      );

      return reply.status(200).send({
        receipt_type: receipt.receiptType,
        business_name: receipt.businessName,
        outlet_name: receipt.outletName,
        receipt_timestamp: receipt.receiptTimestamp,
        bill_id: receipt.billId,
        session_id: receipt.sessionId,
        order_id: receipt.orderId,
        daily_order_number: receipt.dailyOrderNumber,
        destination: {
          fulfillment_mode: receipt.destination.fulfillmentMode,
          context_label: receipt.destination.contextLabel,
          screen_label: receipt.destination.screenLabel,
          seat_number: receipt.destination.seatNumber,
        },
        items: receipt.items.map((item) => ({
          item_id: item.itemId,
          item_name: item.itemName,
          quantity: item.quantity,
          base_price_paise: item.basePricePaise,
          modifier_subtotal_paise: item.modifierSubtotalPaise,
          line_subtotal_paise: item.lineSubtotalPaise,
          tax_paise: item.taxPaise,
          notes: item.notes,
          modifiers: item.modifiers,
        })),
        subtotal_paise: receipt.subtotalPaise,
        tax_paise: receipt.taxPaise,
        round_off_paise: receipt.roundOffPaise,
        adjustments: receipt.adjustments.map((adj) => ({
          id: adj.id,
          adjustment_type: adj.adjustmentType,
          amount_paise: adj.amountPaise,
          reason: adj.reason,
          created_at: adj.createdAt,
        })),
        total_payable_paise: receipt.totalPayablePaise,
        net_valid_paise: receipt.netValidPaise,
        remaining_balance_paise: receipt.remainingBalancePaise,
        derived_status: receipt.derivedStatus,
        is_closed: receipt.isClosed,
        closure_kind: receipt.closureKind,
        closed_at: receipt.closedAt,
        payments: receipt.payments.map((p) => ({
          id: p.id,
          payment_method: p.paymentMethod,
          amount_paise: p.amountPaise,
          reference_id: p.referenceId,
          is_voided: p.isVoided,
          recorded_at: p.recordedAt,
        })),
      });
    },
  );

  /**
   * POST /staff/v1/bills/:billId/payments/:paymentId/void
   * Voids an append-only payment record under approved Q-024 Alternative A rules.
   * CLASSIFICATION: qualifying_user_action (financial correction; refreshes idle clock).
   */
  fastify.post(
    '/bills/:billId/payments/:paymentId/void',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { billId: string; paymentId: string };
        Body: {
          outlet_id: string;
          reason: string;
          approval_request_id?: string | null;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { billId, paymentId } = request.params;
      const idempotencyKey = (request.headers['idempotency-key'] ||
        request.headers['x-idempotency-key']) as string | undefined;

      if (!idempotencyKey || idempotencyKey.trim().length === 0) {
        throw new DomainError('missing_idempotency_key', 'Idempotency-Key header is required', 400);
      }

      const { outlet_id, reason, approval_request_id } = request.body || {};

      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required in request body', 400);
      }
      if (!reason || typeof reason !== 'string' || reason.trim().length === 0) {
        throw new DomainError('missing_void_reason', 'reason is required in request body', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await voidPaymentOperation(tx, principal, {
            billId,
            paymentId,
            outletId: outlet_id,
            reason: reason.trim(),
            approvalRequestId: approval_request_id || null,
            idempotencyKey,
          });
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send({
        void_event: formatVoidEventResponse(result.voidEvent),
        bill_summary: formatBillSummaryResponse(result.billSummary),
      });
    },
  );

  /**
   * POST /staff/v1/bills/:billId/payments/:paymentId/refund
   * Issues a partial or full monetary refund against an append-only payment record.
   * CLASSIFICATION: qualifying_user_action (financial transaction; refreshes idle clock).
   */
  fastify.post(
    '/bills/:billId/payments/:paymentId/refund',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { billId: string; paymentId: string };
        Body: {
          outlet_id: string;
          amount_paise: number;
          reason: string;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { billId, paymentId } = request.params;
      const idempotencyKey = (request.headers['idempotency-key'] ||
        request.headers['x-idempotency-key']) as string | undefined;

      if (!idempotencyKey || idempotencyKey.trim().length === 0) {
        throw new DomainError('missing_idempotency_key', 'Idempotency-Key header is required', 400);
      }

      const { outlet_id, amount_paise, reason } = request.body || {};

      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required in request body', 400);
      }
      if (!amount_paise || typeof amount_paise !== 'number' || !Number.isInteger(amount_paise) || amount_paise <= 0) {
        throw new DomainError('invalid_refund_amount', 'amount_paise must be a positive integer in paise', 400);
      }
      if (!reason || typeof reason !== 'string' || reason.trim().length === 0) {
        throw new DomainError('missing_refund_reason', 'reason is required in request body', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await recordRefundOperation(tx, principal, {
            billId,
            paymentId,
            outletId: outlet_id,
            amountPaise: amount_paise,
            reason: reason.trim(),
            idempotencyKey,
          });
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send({
        refund: formatRefundResponse(result.refund),
        bill_summary: formatBillSummaryResponse(result.billSummary),
      });
    },
  );

  /**
   * POST /staff/v1/external-receipts/:id/refund
   * Issues a partial or full refund for an external money receipt (Path A resolution).
   * CLASSIFICATION: qualifying_user_action (financial transaction; refreshes idle clock).
   */
  fastify.post(
    '/external-receipts/:id/refund',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: {
          outlet_id: string;
          amount_paise: number;
          reason: string;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { id: externalReceiptId } = request.params;
      const idempotencyKey = (request.headers['idempotency-key'] ||
        request.headers['x-idempotency-key']) as string | undefined;

      if (!idempotencyKey || idempotencyKey.trim().length === 0) {
        throw new DomainError('missing_idempotency_key', 'Idempotency-Key header is required', 400);
      }

      const { outlet_id, amount_paise, reason } = request.body || {};

      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required in request body', 400);
      }
      if (!amount_paise || typeof amount_paise !== 'number' || !Number.isInteger(amount_paise) || amount_paise <= 0) {
        throw new DomainError('invalid_refund_amount', 'amount_paise must be a positive integer in paise', 400);
      }
      if (!reason || typeof reason !== 'string' || reason.trim().length === 0) {
        throw new DomainError('missing_refund_reason', 'reason is required in request body', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await resolveExternalReceiptOperation(tx, principal, {
            externalReceiptId,
            outletId: outlet_id,
            amountPaise: amount_paise,
            reason: reason.trim(),
            idempotencyKey,
          });
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send({
        external_receipt_id: result.externalReceiptId,
        refund: formatRefundResponse(result.refundRecord),
        resolution_event_id: result.resolutionEventId,
        total_refunded_paise: result.totalRefundedPaise,
        remaining_balance_paise: result.remainingBalancePaise,
        receipt_status: result.receiptStatus,
      });
    },
  );

  /**
   * POST /staff/v1/bills/:id/adjustments
   * Applies an immutable adjustment (SystemRoundOff, DiscretionaryDiscount, GoodwillCorrection) to a bill.
   * CLASSIFICATION: qualifying_user_action (financial transaction; refreshes idle clock).
   */
  fastify.post(
    '/bills/:id/adjustments',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: {
          outlet_id: string;
          adjustment_type: AdjustmentType;
          amount_paise?: number;
          reason?: string | null;
          approval_request_id?: string | null;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { id: billId } = request.params;
      const idempotencyKey = (request.headers['idempotency-key'] ||
        request.headers['x-idempotency-key']) as string | undefined;

      if (!idempotencyKey || idempotencyKey.trim().length === 0) {
        throw new DomainError('missing_idempotency_key', 'Idempotency-Key header is required', 400);
      }

      const { outlet_id, adjustment_type, amount_paise, reason, approval_request_id } = request.body || {};

      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required in request body', 400);
      }
      if (!adjustment_type) {
        throw new DomainError('missing_adjustment_type', 'adjustment_type is required in request body', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await applyBillAdjustmentOperation(tx, principal, {
            billId,
            outletId: outlet_id,
            adjustmentType: adjustment_type,
            amountPaise: amount_paise,
            reason,
            approvalRequestId: approval_request_id,
            idempotencyKey,
          });
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send({
        adjustment: formatBillAdjustmentResponse(result.adjustment),
        bill_summary: formatBillSummaryResponse(result.billSummary),
      });
    },
  );

  /**
   * POST /staff/v1/bills/:id/settle
   * Atomically settles and closes an Open bill under CreditDue Option 2A (N = T).
   * CLASSIFICATION: qualifying_user_action (financial transaction; refreshes idle clock).
   */
  fastify.post(
    '/bills/:id/settle',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: {
          outlet_id: string;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { id: billId } = request.params;
      const idempotencyKey = (request.headers['idempotency-key'] ||
        request.headers['x-idempotency-key']) as string | undefined;

      if (!idempotencyKey || idempotencyKey.trim().length === 0) {
        throw new DomainError('missing_idempotency_key', 'Idempotency-Key header is required', 400);
      }

      const { outlet_id } = request.body || {};

      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required in request body', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await settleBillOperation(tx, principal, {
            billId,
            outletId: outlet_id,
            idempotencyKey,
          });
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send({
        bill_summary: formatBillSummaryResponse(result.billSummary),
        settled_at: result.settledAt,
      });
    },
  );

  /**
   * POST /staff/v1/bills/:id/write-off
   * Atomically closes an unpaid bill as WrittenOff (Walkout).
   * CLASSIFICATION: qualifying_user_action (financial transaction; refreshes idle clock).
   */
  fastify.post(
    '/bills/:id/write-off',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: {
          outlet_id: string;
          reason: string;
          approval_request_id?: string | null;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { id: billId } = request.params;
      const idempotencyKey = (request.headers['idempotency-key'] ||
        request.headers['x-idempotency-key']) as string | undefined;

      if (!idempotencyKey || idempotencyKey.trim().length === 0) {
        throw new DomainError('missing_idempotency_key', 'Idempotency-Key header is required', 400);
      }

      const { outlet_id, reason, approval_request_id } = request.body || {};

      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required in request body', 400);
      }
      if (!reason || reason.trim().length === 0) {
        throw new DomainError('missing_reason', 'reason is required in request body', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await writeOffBillOperation(tx, principal, {
            billId,
            outletId: outlet_id,
            reason,
            approvalRequestId: approval_request_id,
            idempotencyKey,
          });
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send({
        bill_summary: formatBillSummaryResponse(result.billSummary),
        written_off_amount_paise: result.writtenOffAmountPaise,
        written_off_at: result.writtenOffAt,
        closure_reason: result.closureReason,
      });
    },
  );

  /**
   * POST /staff/v1/service-contexts/:id/turnover
   * Staff explicitly marks a physical table context Ready, closes current session,
   * and increments context_generation to invalidate lingering guest sessions.
   * CLASSIFICATION: qualifying_user_action.
   */
  fastify.post(
    '/service-contexts/:id/turnover',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: {
          outlet_id: string;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { id: contextId } = request.params;
      const idempotencyKey = (request.headers['idempotency-key'] ||
        request.headers['x-idempotency-key']) as string | undefined;

      if (!idempotencyKey || idempotencyKey.trim().length === 0) {
        throw new DomainError('missing_idempotency_key', 'Idempotency-Key header is required', 400);
      }

      const { outlet_id } = request.body || {};

      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required in request body', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await turnoverTableOperation(tx, principal, {
            contextId,
            outletId: outlet_id,
            idempotencyKey,
          });
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send({
        context_id: result.contextId,
        label: result.label,
        closed_session_id: result.closedSessionId,
        new_context_generation: result.newContextGeneration,
        turned_over_at: result.turnedOverAt,
      });
    },
  );

  /**
   * ─────────────────────────────────────────────────────────────────────────────
   * Q-021 POS Manager Resolution Endpoints (Phase 2E.4B)
   * ─────────────────────────────────────────────────────────────────────────────
   */

  /**
   * GET /staff/v1/manager/inbox/partial-payments
   * Lists orders requiring manager resolution in the target outlet.
   */
  fastify.get(
    '/manager/inbox/partial-payments',
    async (
      request: FastifyRequest<{
        Querystring: { outlet_id: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { outlet_id } = request.query || {};

      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id query parameter is required', 400);
      }

      const orders = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await listManagerResolutionOrdersOperation(tx, principal, outlet_id);
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send(orders);
    },
  );

  /**
   * GET /staff/v1/manager/inbox/partial-payments/:orderId
   * Retrieves full details, payment captures, and history for a manager resolution order.
   */
  fastify.get(
    '/manager/inbox/partial-payments/:orderId',
    async (
      request: FastifyRequest<{
        Params: { orderId: string };
        Querystring: { outlet_id: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { orderId } = request.params;
      const { outlet_id } = request.query || {};

      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id query parameter is required', 400);
      }

      const details = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          const orders = await listManagerResolutionOrdersOperation(tx, principal, outlet_id);
          const found = orders.find((o) => o.orderId === orderId);
          if (!found) {
            throw new DomainError('order_not_found', 'Manager resolution order not found', 404);
          }

          const capturesRes: any = await tx.execute(sql`
            SELECT "id", "amount_paise", "payment_method", "provider", "provider_capture_id",
                   "provider_reference", "captured_at"
            FROM "order_payment_captures"
            WHERE "tenant_id" = ${principal.tenantId}::uuid
              AND "outlet_id" = ${outlet_id}::uuid
              AND "order_id" = ${orderId}::uuid
            ORDER BY "captured_at" ASC
          `);

          const eventsRes: any = await tx.execute(sql`
            SELECT "id", "event_type", "provider_intent_id", "actor_type", "payload", "created_at"
            FROM "order_hold_events"
            WHERE "tenant_id" = ${principal.tenantId}::uuid
              AND "outlet_id" = ${outlet_id}::uuid
              AND "order_id" = ${orderId}::uuid
            ORDER BY "created_at" ASC
          `);

          return {
            order: found,
            captures: capturesRes.rows || capturesRes,
            hold_events: eventsRes.rows || eventsRes,
          };
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send(details);
    },
  );

  /**
   * POST /staff/v1/manager/orders/:orderId/collect-balance
   * Action 1: Cashier/Manager tenders remaining balance (T - N), reaching exact equality N = T
   * and releasing the order to the kitchen.
   */
  fastify.post(
    '/manager/orders/:orderId/collect-balance',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { orderId: string };
        Body: {
          outlet_id: string;
          payment_method: 'Cash' | 'Card' | 'UPI';
          reference_id?: string | null;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { orderId } = request.params;
      const idempotencyKey = (request.headers['idempotency-key'] ||
        request.headers['x-idempotency-key']) as string | undefined;

      if (!idempotencyKey) {
        throw new DomainError('missing_idempotency_key', 'Idempotency-Key header is required', 400);
      }

      const { outlet_id, payment_method, reference_id } = request.body || {};
      if (!outlet_id || !payment_method) {
        throw new DomainError('missing_required_fields', 'outlet_id and payment_method are required', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await resolveManagerCollectBalanceOperation(tx, principal, {
            outletId: outlet_id,
            orderId,
            paymentMethod: payment_method,
            referenceId: reference_id ?? null,
            idempotencyKey,
          });
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send(result);
    },
  );

  /**
   * POST /staff/v1/manager/orders/:orderId/refund-partial
   * Action 2: Manager disburses a full refund of received amount N and cancels the order.
   */
  fastify.post(
    '/manager/orders/:orderId/refund-partial',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { orderId: string };
        Body: {
          outlet_id: string;
          reason: string;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { orderId } = request.params;
      const idempotencyKey = (request.headers['idempotency-key'] ||
        request.headers['x-idempotency-key']) as string | undefined;

      if (!idempotencyKey) {
        throw new DomainError('missing_idempotency_key', 'Idempotency-Key header is required', 400);
      }

      const { outlet_id, reason } = request.body || {};
      if (!outlet_id || !reason || reason.trim().length === 0) {
        throw new DomainError('missing_required_fields', 'outlet_id and non-empty reason are required', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await resolveManagerRefundOperation(tx, principal, {
            outletId: outlet_id,
            orderId,
            reason: reason.trim(),
            idempotencyKey,
          });
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send(result);
    },
  );

  /**
   * POST /staff/v1/manager/orders/:orderId/route-external-receipt
   * Action 3: Manager routes received funds N to external_money_receipts as unallocated money
   * and cancels the order.
   */
  fastify.post(
    '/manager/orders/:orderId/route-external-receipt',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { orderId: string };
        Body: {
          outlet_id: string;
          notes?: string | null;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { orderId } = request.params;
      const idempotencyKey = (request.headers['idempotency-key'] ||
        request.headers['x-idempotency-key']) as string | undefined;

      if (!idempotencyKey) {
        throw new DomainError('missing_idempotency_key', 'Idempotency-Key header is required', 400);
      }

      const { outlet_id, notes } = request.body || {};
      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required in request body', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await resolveManagerRouteExternalReceiptOperation(tx, principal, {
            outletId: outlet_id,
            orderId,
            notes: notes ?? null,
            idempotencyKey,
          });
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send(result);
    },
  );

  // ─────────────────────────────────────────────────────────────────────────
  // Phase 2E.4A-2 Policy A.1 Path B Replacement Order Staff Routes
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * GET /staff/v1/external-receipts
   * Lists all unallocated external money receipts for an outlet.
   */
  fastify.get(
    '/external-receipts',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Querystring: { outlet_id?: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { outlet_id } = request.query || {};

      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id query parameter is required', 400);
      }

      const list = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await listUnallocatedExternalReceiptsOperation(tx, principal, outlet_id);
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send({
        external_receipts: list.map((r: any) => ({
          id: r.id,
          tenant_id: r.tenantId,
          outlet_id: r.outletId,
          payment_method: r.paymentMethod,
          amount_paise: r.amountPaise,
          total_refunded_paise: r.totalRefundedPaise,
          remaining_balance_paise: r.remainingBalancePaise,
          reference_id: r.referenceId,
          reported_by_staff_id: r.reportedByStaffId,
          status: r.status,
          notes: r.notes,
          created_at: r.createdAt,
        })),
      });
    },
  );

  /**
   * POST /staff/v1/external-receipts/:id/resolve-order
   * Resolves an unallocated external money receipt to fund a replacement order (Policy A.1 Path B).
   */
  fastify.post(
    '/external-receipts/:id/resolve-order',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: {
          outlet_id: string;
          order_id: string;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { id: externalReceiptId } = request.params;
      const idempotencyKey = (request.headers['idempotency-key'] ||
        request.headers['x-idempotency-key']) as string | undefined;

      if (!idempotencyKey || idempotencyKey.trim().length === 0) {
        throw new DomainError('missing_idempotency_key', 'Idempotency-Key header is required', 400);
      }

      const { outlet_id, order_id } = request.body || {};
      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required in request body', 400);
      }
      if (!order_id) {
        throw new DomainError('missing_order_id', 'order_id is required in request body', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await resolveExternalReceiptToOrderOperation(tx, principal, {
            externalReceiptId,
            orderId: order_id,
            outletId: outlet_id,
            idempotencyKey,
          });
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send({
        external_receipt_id: result.externalReceiptId,
        order_id: result.orderId,
        bill_id: result.billId,
        payment_id: result.paymentId,
        allocated_amount_paise: result.allocatedAmountPaise,
        order_total_payable_paise: result.orderTotalPayablePaise,
        shortfall_paise: result.shortfallPaise,
        receipt_status: result.receiptStatus,
        resolution_event_id: result.resolutionEventId,
        bill_summary: formatBillSummaryResponse(result.billSummary),
      });
    },
  );

  /**
   * GET /staff/v1/external-receipts/:id/history
   * Fetches full audit lineage and resolution history for an external receipt.
   */
  fastify.get(
    '/external-receipts/:id/history',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Querystring: { outlet_id?: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { id: externalReceiptId } = request.params;
      const { outlet_id } = request.query || {};

      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id query parameter is required', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await getExternalReceiptHistoryOperation(tx, principal, {
            externalReceiptId,
            outletId: outlet_id,
          });
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send({
        receipt: result.receipt,
        resolution_events: result.resolutionEvents,
        refunds: result.refunds,
        reversals: result.reversals,
        captures: result.captures,
        child_receipts: result.childReceipts,
      });
    },
  );

  /**
   * POST /staff/v1/replacement-orders/:id/cancel-refund
   * Decision C2: Cancels a replacement order before fulfillment, routing refunds through original channel.
   */
  fastify.post(
    '/replacement-orders/:id/cancel-refund',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: {
          outlet_id: string;
          reason: string;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { id: orderId } = request.params;
      const idempotencyKey = (request.headers['idempotency-key'] ||
        request.headers['x-idempotency-key']) as string | undefined;

      if (!idempotencyKey || idempotencyKey.trim().length === 0) {
        throw new DomainError('missing_idempotency_key', 'Idempotency-Key header is required', 400);
      }

      const { outlet_id, reason } = request.body || {};
      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required in request body', 400);
      }
      if (!reason || typeof reason !== 'string' || reason.trim().length === 0) {
        throw new DomainError('missing_cancel_reason', 'reason is required in request body', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await cancelReplacementOrderBeforeFulfillmentOperation(tx, principal, {
            orderId,
            outletId: outlet_id,
            reason: reason.trim(),
            idempotencyKey,
          });
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send({
        order_id: result.orderId,
        bill_id: result.billId,
        refund_status: result.refundStatus,
        refund_id: result.refundId,
        refund_channel: result.refundChannel,
        refund_amount_paise: result.refundAmountPaise,
        needs_manager_resolution: result.needsManagerResolution,
        order_status: result.orderStatus,
      });
    },
  );

  /**
   * POST /staff/v1/bills/:id/reversal-route-1
   * Decision C3 Route 1: Post-settlement allocation reversal restoring unallocated balance to child receipt.
   */
  fastify.post(
    '/bills/:id/reversal-route-1',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: {
          outlet_id: string;
          payment_id: string;
          amount_paise: number;
          reason: string;
          customer_preference: string;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { id: billId } = request.params;
      const idempotencyKey = (request.headers['idempotency-key'] ||
        request.headers['x-idempotency-key']) as string | undefined;

      if (!idempotencyKey || idempotencyKey.trim().length === 0) {
        throw new DomainError('missing_idempotency_key', 'Idempotency-Key header is required', 400);
      }

      const { outlet_id, payment_id, amount_paise, reason, customer_preference } = request.body || {};
      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required in request body', 400);
      }
      if (!payment_id) {
        throw new DomainError('missing_payment_id', 'payment_id is required in request body', 400);
      }
      if (!amount_paise || typeof amount_paise !== 'number' || !Number.isInteger(amount_paise) || amount_paise <= 0) {
        throw new DomainError('invalid_amount', 'amount_paise must be a positive integer in paise', 400);
      }
      if (!reason || typeof reason !== 'string' || reason.trim().length === 0) {
        throw new DomainError('missing_reason', 'reason is required in request body', 400);
      }
      if (!customer_preference || typeof customer_preference !== 'string' || customer_preference.trim().length === 0) {
        throw new DomainError('missing_customer_preference', 'customer_preference is required in request body', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await reverseSettledReplacementOrderRoute1Operation(tx, principal, {
            billId,
            paymentId: payment_id,
            outletId: outlet_id,
            amountPaise: amount_paise,
            reason: reason.trim(),
            customerPreference: customer_preference.trim(),
            idempotencyKey,
          });
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send({
        reversal_id: result.reversalId,
        original_receipt_id: result.originalReceiptId,
        reinstated_receipt_id: result.reinstatedReceiptId,
        amount_paise: result.amountPaise,
        bill_id: result.billId,
        payment_id: result.paymentId,
        remaining_eligible_paise: result.remainingEligiblePaise,
        bill_summary: formatBillSummaryResponse(result.billSummary),
      });
    },
  );

  /**
   * POST /staff/v1/bills/:id/refund-route-2
   * Decision C3 Route 2: Post-settlement refund through original payment channel.
   */
  fastify.post(
    '/bills/:id/refund-route-2',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: {
          outlet_id: string;
          payment_id: string;
          amount_paise: number;
          reason: string;
          physical_disbursement_recorded?: boolean;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { id: billId } = request.params;
      const idempotencyKey = (request.headers['idempotency-key'] ||
        request.headers['x-idempotency-key']) as string | undefined;

      if (!idempotencyKey || idempotencyKey.trim().length === 0) {
        throw new DomainError('missing_idempotency_key', 'Idempotency-Key header is required', 400);
      }

      const { outlet_id, payment_id, amount_paise, reason, physical_disbursement_recorded } = request.body || {};
      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required in request body', 400);
      }
      if (!payment_id) {
        throw new DomainError('missing_payment_id', 'payment_id is required in request body', 400);
      }
      if (!amount_paise || typeof amount_paise !== 'number' || !Number.isInteger(amount_paise) || amount_paise <= 0) {
        throw new DomainError('invalid_amount', 'amount_paise must be a positive integer in paise', 400);
      }
      if (!reason || typeof reason !== 'string' || reason.trim().length === 0) {
        throw new DomainError('missing_reason', 'reason is required in request body', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await refundSettledReplacementOrderRoute2Operation(tx, principal, {
            billId,
            paymentId: payment_id,
            outletId: outlet_id,
            amountPaise: amount_paise,
            reason: reason.trim(),
            idempotencyKey,
            physicalDisbursementRecorded: physical_disbursement_recorded === true,
          });
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send({
        refund_record_id: result.refundRecordId,
        amount_paise: result.amountPaise,
        refund_channel: result.refundChannel,
        status: result.status,
        remaining_eligible_paise: result.remainingEligiblePaise,
        captures: (result.captures || []).map((c) => ({
          capture_id: c.captureId,
          payment_method: c.paymentMethod,
          provider_capture_id: c.providerCaptureId,
          provider_reference: c.providerReference,
          amount_paise: c.amountPaise,
        })),
        bill_summary: formatBillSummaryResponse(result.billSummary),
      });
    },
  );

  fastify.post(
    '/refunds/:id/confirm-cash-disbursement',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: { outlet_id: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const refundId = request.params.id;
      const { outlet_id } = request.body || {};
      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required in request body', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await confirmCashRefundDisbursementOperation(tx, principal, {
            refundId,
            outletId: outlet_id,
          });
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send({
        refund_record_id: result.refundRecordId,
        amount_paise: result.amountPaise,
        refund_channel: result.refundChannel,
        status: result.status,
        bill_summary: result.billSummary ? formatBillSummaryResponse(result.billSummary) : undefined,
      });
    },
  );

  /**
   * ─────────────────────────────────────────────────────────────────────────────
   * Phase 2E.5 Cash Drawer & Business-Day Close Endpoints
   * Authority: PO-DIR-2E.5-CASH-DRAWER-MODEL-01 & PO-DIR-2E.5-IMPLEMENTATION-01
   * ─────────────────────────────────────────────────────────────────────────────
   */

  // 1. POST /cash-drawers/open
  fastify.post(
    '/cash-drawers/open',
    { config: { activityType: 'qualifying_user_action' } },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const principal = request.staffPrincipal!;
      const b = (request.body || {}) as any;
      const outlet_id = b.outlet_id || b.outletId;
      const drawer_id = b.drawer_id || b.drawerId;
      const opening_float_paise = b.opening_float_paise ?? b.openingFloatPaise;
      const business_date = b.business_date || b.businessDate;

      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required', 400);
      }
      if (typeof opening_float_paise !== 'number') {
        throw new DomainError('invalid_opening_float', 'opening_float_paise must be a number', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await openCashDrawerShiftOperation(tx, principal, {
            outletId: outlet_id,
            drawerId: drawer_id,
            openingFloatPaise: opening_float_paise,
            businessDate: business_date,
          });
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(201).send({
        shiftId: result.shiftId,
        shift_id: result.shiftId,
        tenantId: result.tenantId,
        tenant_id: result.tenantId,
        outletId: result.outletId,
        outlet_id: result.outletId,
        drawerId: result.drawerId,
        drawer_id: result.drawerId,
        businessDate: result.businessDate,
        business_date: result.businessDate,
        openedByStaffId: result.openedByStaffId,
        opened_by_staff_id: result.openedByStaffId,
        openedAt: result.openedAt,
        opened_at: result.openedAt,
        openingFloatPaise: result.openingFloatPaise,
        opening_float_paise: result.openingFloatPaise,
        status: result.status,
      });
    },
  );

  // 2. POST /cash-drawers/:shiftId/movements
  fastify.post(
    '/cash-drawers/:shiftId/movements',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { shiftId: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { shiftId } = request.params;
      const b = (request.body || {}) as any;
      const outlet_id = b.outlet_id || b.outletId;
      const movement_type = b.movement_type || b.movementType;
      const amount_paise = b.amount_paise ?? b.amountPaise;
      const reason = b.reason;
      const reference_id = b.reference_id || b.referenceId;
      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required', 400);
      }
      if (typeof amount_paise !== 'number' || amount_paise <= 0) {
        throw new DomainError('invalid_amount', 'amount_paise must be a positive integer', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await recordCashDrawerMovementOperation(tx, principal, {
            outletId: outlet_id,
            shiftId,
            movementType: movement_type,
            amountPaise: amount_paise,
            reason,
            referenceId: reference_id,
          });
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(201).send({
        movementId: result.movementId,
        movement_id: result.movementId,
        shiftId: result.shiftId,
        shift_id: result.shiftId,
        movementType: result.movementType,
        movement_type: result.movementType,
        amountPaise: result.amountPaise,
        amount_paise: result.amountPaise,
        staffId: result.staffId,
        staff_id: result.staffId,
        reason: result.reason,
        referenceId: result.referenceId,
        reference_id: result.referenceId,
        recordedAt: result.recordedAt,
        recorded_at: result.recordedAt,
      });
    },
  );

  // 3. POST /cash-drawers/:shiftId/close
  fastify.post(
    '/cash-drawers/:shiftId/close',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { shiftId: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { shiftId } = request.params;
      const b = (request.body || {}) as any;
      const outlet_id = b.outlet_id || b.outletId;
      const physical_cash_paise = b.physical_cash_paise ?? b.physicalCashPaise;
      const notes = b.notes;
      const approver_staff_id = b.approver_staff_id || b.approverStaffId;
      const approval_notes = b.approval_notes || b.approvalNotes;
      const incident_notes = b.incident_notes || b.incidentNotes;

      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required', 400);
      }
      if (typeof physical_cash_paise !== 'number') {
        throw new DomainError('invalid_physical_cash', 'physical_cash_paise must be a number', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await closeCashDrawerShiftOperation(tx, principal, {
            outletId: outlet_id,
            shiftId,
            physicalCashPaise: physical_cash_paise,
            notes,
            approverStaffId: approver_staff_id,
            approvalNotes: approval_notes,
            incidentNotes: incident_notes,
          });
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send({
        shiftId: result.shiftId,
        shift_id: result.shiftId,
        tenantId: result.tenantId,
        tenant_id: result.tenantId,
        outletId: result.outletId,
        outlet_id: result.outletId,
        drawerId: result.drawerId,
        drawer_id: result.drawerId,
        businessDate: result.businessDate,
        business_date: result.businessDate,
        openedByStaffId: result.openedByStaffId,
        opened_by_staff_id: result.openedByStaffId,
        openedAt: result.openedAt,
        opened_at: result.openedAt,
        closedByStaffId: result.closedByStaffId,
        closed_by_staff_id: result.closedByStaffId,
        closedAt: result.closedAt,
        closed_at: result.closedAt,
        openingFloatPaise: result.openingFloatPaise,
        opening_float_paise: result.openingFloatPaise,
        physicalCashPaise: result.physicalCashPaise,
        physical_cash_paise: result.physicalCashPaise,
        expectedCashPaise: result.expectedCashPaise,
        expected_cash_paise: result.expectedCashPaise,
        cashVariancePaise: result.cashVariancePaise,
        cash_variance_paise: result.cashVariancePaise,
        warning: result.warning || null,
        status: result.status,
        escalationStatus: result.escalationStatus,
        escalation_status: result.escalationStatus,
        escalationReason: result.escalationReason,
        escalation_reason: result.escalationReason,
        approverStaffId: result.approverStaffId,
        approver_staff_id: result.approverStaffId,
        approvedAt: result.approvedAt,
        approved_at: result.approvedAt,
        approvalNotes: result.approvalNotes,
        approval_notes: result.approvalNotes,
        incidentNotes: result.incidentNotes,
        incident_notes: result.incidentNotes,
      });
    },
  );

  // 4. POST /cash-drawers/:shiftId/escalation-approve
  fastify.post(
    '/cash-drawers/:shiftId/escalation-approve',
    { config: { activityType: 'qualifying_user_action' } },
    async (
      request: FastifyRequest<{
        Params: { shiftId: string };
      }>,
      reply: FastifyReply,
    ) => {
      const principal = request.staffPrincipal!;
      const { shiftId } = request.params;
      const b = (request.body || {}) as any;
      const outlet_id = b.outlet_id || b.outletId;
      const decision = b.decision;
      const notes = b.notes;
      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await approveCashDrawerEscalationOperation(tx, principal, {
            outletId: outlet_id,
            shiftId,
            decision,
            notes,
          });
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send({
        shiftId: result.shiftId,
        shift_id: result.shiftId,
        status: result.status,
        escalationStatus: result.escalationStatus,
        escalation_status: result.escalationStatus,
        approverStaffId: result.approverStaffId,
        approver_staff_id: result.approverStaffId,
        approvedAt: result.approvedAt,
        approved_at: result.approvedAt,
        approvalNotes: result.approvalNotes,
        approval_notes: result.approvalNotes,
        reviewAuditId: result.reviewAuditId,
        review_audit_id: result.reviewAuditId,
      });
    },
  );

  // 5. GET /cash-drawers/active
  fastify.get(
    '/cash-drawers/active',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const principal = request.staffPrincipal!;
      const q = (request.query || {}) as any;
      const outlet_id = q.outlet_id || q.outletId;
      const drawer_id = q.drawer_id || q.drawerId;
      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await getActiveCashDrawerShiftOperation(tx, principal, outlet_id, drawer_id);
        },
        { targetOutletId: outlet_id },
      );

      if (!result) {
        return reply.status(200).send({ active: false, shift: null });
      }

      return reply.status(200).send({
        active: true,
        shiftId: result.shift.id,
        shift_id: result.shift.id,
        status: result.shift.status,
        openingFloatPaise: result.shift.openingFloatPaise,
        opening_float_paise: result.shift.openingFloatPaise,
        expectedCashPaise: result.expectedCashPaise,
        expected_cash_paise: result.expectedCashPaise,
        shift: {
          shiftId: result.shift.id,
          shift_id: result.shift.id,
          drawerId: result.shift.drawerId,
          drawer_id: result.shift.drawerId,
          businessDate: result.shift.businessDate,
          business_date: result.shift.businessDate,
          openedByStaffId: result.shift.openedByStaffId,
          opened_by_staff_id: result.shift.openedByStaffId,
          openedAt: result.shift.openedAt,
          opened_at: result.shift.openedAt,
          openingFloatPaise: result.shift.openingFloatPaise,
          opening_float_paise: result.shift.openingFloatPaise,
          status: result.shift.status,
        },
        cashTendersPaise: result.cashTendersPaise,
        cash_tenders_paise: result.cashTendersPaise,
        cashVoidsPaise: result.cashVoidsPaise,
        cash_voids_paise: result.cashVoidsPaise,
        cashRefundsPaise: result.cashRefundsPaise,
        cash_refunds_paise: result.cashRefundsPaise,
        cashDropsPaise: result.cashDropsPaise,
        cash_drops_paise: result.cashDropsPaise,
        cashPayoutsPaise: result.cashPayoutsPaise,
        cash_payouts_paise: result.cashPayoutsPaise,
        cashAdditionsPaise: result.cashAdditionsPaise,
        cash_additions_paise: result.cashAdditionsPaise,
        movements: result.movements.map((m) => ({
          movementId: m.movementId,
          movement_id: m.movementId,
          shiftId: m.shiftId,
          shift_id: m.shiftId,
          movementType: m.movementType,
          movement_type: m.movementType,
          amountPaise: m.amountPaise,
          amount_paise: m.amountPaise,
          staffId: m.staffId,
          staff_id: m.staffId,
          reason: m.reason,
          referenceId: m.referenceId,
          reference_id: m.referenceId,
          recordedAt: m.recordedAt,
          recorded_at: m.recordedAt,
        })),
      });
    },
  );

  // 6. GET /reports/pos-tender-summary
  fastify.get(
    '/reports/pos-tender-summary',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const principal = request.staffPrincipal!;
      const q = (request.query || {}) as any;
      const outlet_id = q.outlet_id || q.outletId;
      const business_date = q.business_date || q.businessDate;
      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await getDailyPosTenderSummary(tx, principal, outlet_id, business_date);
        },
        { targetOutletId: outlet_id },
      );

      const tendersFormatted = result.tenders.map((t) => ({
        method: t.method,
        intakePaise: t.intakePaise,
        intake_paise: t.intakePaise,
        voidsPaise: t.voidsPaise,
        voids_paise: t.voidsPaise,
        refundsPaise: t.refundsPaise,
        refunds_paise: t.refundsPaise,
        reversalsPaise: t.reversalsPaise,
        reversals_paise: t.reversalsPaise,
        netIntakePaise: t.netIntakePaise,
        net_intake_paise: t.netIntakePaise,
      }));
      const tendersByMethod: Record<string, any> = {};
      for (const t of tendersFormatted) {
        tendersByMethod[t.method] = t;
      }

      return reply.status(200).send({
        tenantId: result.tenantId,
        tenant_id: result.tenantId,
        outletId: result.outletId,
        outlet_id: result.outletId,
        businessDate: result.businessDate,
        business_date: result.businessDate,
        timezone: result.timezone,
        cutoffTime: result.cutoffTime,
        cutoff_time: result.cutoffTime,
        tenders: tendersByMethod,
        tendersList: tendersFormatted,
        totalFreshIntakePaise: result.totalFreshIntakePaise,
        total_fresh_intake_paise: result.totalFreshIntakePaise,
        totalExternalReceiptAllocatedPaise: result.totalExternalReceiptAllocatedPaise,
        total_external_receipt_allocated_paise: result.totalExternalReceiptAllocatedPaise,
        cashDrawerSummary: {
          totalOpeningFloatPaise: result.cashDrawerSummary.totalOpeningFloatPaise,
          total_opening_float_paise: result.cashDrawerSummary.totalOpeningFloatPaise,
          totalCashDropsPaise: result.cashDrawerSummary.totalCashDropsPaise,
          total_cash_drops_paise: result.cashDrawerSummary.totalCashDropsPaise,
          totalCashPayoutsPaise: result.cashDrawerSummary.totalCashPayoutsPaise,
          total_cash_payouts_paise: result.cashDrawerSummary.totalCashPayoutsPaise,
          totalCashAdditionsPaise: result.cashDrawerSummary.totalCashAdditionsPaise,
          total_cash_additions_paise: result.cashDrawerSummary.totalCashAdditionsPaise,
          totalPhysicalCashPaise: result.cashDrawerSummary.totalPhysicalCashPaise,
          total_physical_cash_paise: result.cashDrawerSummary.totalPhysicalCashPaise,
          totalExpectedCashPaise: result.cashDrawerSummary.totalExpectedCashPaise,
          total_expected_cash_paise: result.cashDrawerSummary.totalExpectedCashPaise,
          totalCashVariancePaise: result.cashDrawerSummary.totalCashVariancePaise,
          total_cash_variance_paise: result.cashDrawerSummary.totalCashVariancePaise,
          shiftsCount: result.cashDrawerSummary.shiftsCount,
          shifts_count: result.cashDrawerSummary.shiftsCount,
          unclosedShiftsCount: result.cashDrawerSummary.unclosedShiftsCount,
          unclosed_shifts_count: result.cashDrawerSummary.unclosedShiftsCount,
          shifts: result.cashDrawerSummary.shifts.map((s) => ({
            shiftId: s.shiftId,
            shift_id: s.shiftId,
            drawerId: s.drawerId,
            drawer_id: s.drawerId,
            status: s.status,
            openingFloatPaise: s.openingFloatPaise,
            opening_float_paise: s.openingFloatPaise,
            physicalCashPaise: s.physicalCashPaise,
            physical_cash_paise: s.physicalCashPaise,
            expectedCashPaise: s.expectedCashPaise,
            expected_cash_paise: s.expectedCashPaise,
            cashVariancePaise: s.cashVariancePaise,
            cash_variance_paise: s.cashVariancePaise,
            escalationStatus: s.escalationStatus,
            escalation_status: s.escalationStatus,
          })),
        },
        cash_drawer_summary: {
          totalOpeningFloatPaise: result.cashDrawerSummary.totalOpeningFloatPaise,
          total_opening_float_paise: result.cashDrawerSummary.totalOpeningFloatPaise,
          totalCashDropsPaise: result.cashDrawerSummary.totalCashDropsPaise,
          total_cash_drops_paise: result.cashDrawerSummary.totalCashDropsPaise,
          totalCashPayoutsPaise: result.cashDrawerSummary.totalCashPayoutsPaise,
          total_cash_payouts_paise: result.cashDrawerSummary.totalCashPayoutsPaise,
          totalCashAdditionsPaise: result.cashDrawerSummary.totalCashAdditionsPaise,
          total_cash_additions_paise: result.cashDrawerSummary.totalCashAdditionsPaise,
          totalPhysicalCashPaise: result.cashDrawerSummary.totalPhysicalCashPaise,
          total_physical_cash_paise: result.cashDrawerSummary.totalPhysicalCashPaise,
          totalExpectedCashPaise: result.cashDrawerSummary.totalExpectedCashPaise,
          total_expected_cash_paise: result.cashDrawerSummary.totalExpectedCashPaise,
          totalCashVariancePaise: result.cashDrawerSummary.totalCashVariancePaise,
          total_cash_variance_paise: result.cashDrawerSummary.totalCashVariancePaise,
          shiftsCount: result.cashDrawerSummary.shiftsCount,
          shifts_count: result.cashDrawerSummary.shiftsCount,
          unclosedShiftsCount: result.cashDrawerSummary.unclosedShiftsCount,
          unclosed_shifts_count: result.cashDrawerSummary.unclosedShiftsCount,
          shifts: result.cashDrawerSummary.shifts.map((s) => ({
            shiftId: s.shiftId,
            shift_id: s.shiftId,
            drawerId: s.drawerId,
            drawer_id: s.drawerId,
            status: s.status,
            openingFloatPaise: s.openingFloatPaise,
            opening_float_paise: s.openingFloatPaise,
            physicalCashPaise: s.physicalCashPaise,
            physical_cash_paise: s.physicalCashPaise,
            expectedCashPaise: s.expectedCashPaise,
            expected_cash_paise: s.expectedCashPaise,
            cashVariancePaise: s.cashVariancePaise,
            cash_variance_paise: s.cashVariancePaise,
            escalationStatus: s.escalationStatus,
            escalation_status: s.escalationStatus,
          })),
        },
      });
    },
  );

  // 7. GET /reports/void-and-write-off-audit
  fastify.get(
    '/reports/void-and-write-off-audit',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const principal = request.staffPrincipal!;
      const q = (request.query || {}) as any;
      const outlet_id = q.outlet_id || q.outletId;
      const business_date = q.business_date || q.businessDate;
      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await getVoidAndWriteOffAuditReport(tx, principal, outlet_id, business_date);
        },
        { targetOutletId: outlet_id },
      );

      const voidsList = result.voids.items.map((v) => ({
        voidId: v.voidId,
        void_id: v.voidId,
        paymentId: v.paymentId,
        payment_id: v.paymentId,
        billId: v.billId,
        bill_id: v.billId,
        paymentMethod: v.paymentMethod,
        payment_method: v.paymentMethod,
        amountPaise: v.amountPaise,
        amount_paise: v.amountPaise,
        referenceId: v.referenceId,
        reference_id: v.referenceId,
        reason: v.reason,
        voidedByStaffId: v.voidedByStaffId,
        voided_by_staff_id: v.voidedByStaffId,
        voidedAt: v.voidedAt,
        voided_at: v.voidedAt,
      }));

      const writeOffsList = result.writeOffs.items.map((w) => ({
        billId: w.billId,
        bill_id: w.billId,
        sessionId: w.sessionId,
        session_id: w.sessionId,
        grossLiabilityPaise: w.grossLiabilityPaise,
        gross_liability_paise: w.grossLiabilityPaise,
        netPaidPaise: w.netPaidPaise,
        net_paid_paise: w.netPaidPaise,
        writtenOffDeficitPaise: w.writtenOffDeficitPaise,
        written_off_deficit_paise: w.writtenOffDeficitPaise,
        reason: w.reason,
        writtenOffByStaffId: w.writtenOffByStaffId,
        written_off_by_staff_id: w.writtenOffByStaffId,
        writtenOffAt: w.writtenOffAt,
        written_off_at: w.writtenOffAt,
      }));

      return reply.status(200).send({
        tenantId: result.tenantId,
        tenant_id: result.tenantId,
        outletId: result.outletId,
        outlet_id: result.outletId,
        businessDate: result.businessDate,
        business_date: result.businessDate,
        voids: voidsList,
        voidsSummary: {
          items: voidsList,
          totalCount: result.voids.totalCount,
          total_count: result.voids.totalCount,
          totalPaise: result.voids.totalPaise,
          total_paise: result.voids.totalPaise,
        },
        writeOffs: writeOffsList,
        write_offs: writeOffsList,
        writeOffsSummary: {
          items: writeOffsList,
          totalCount: result.writeOffs.totalCount,
          total_count: result.writeOffs.totalCount,
          totalPaise: result.writeOffs.totalPaise,
          total_paise: result.writeOffs.totalPaise,
        },
        refunds: result.refunds.items,
        cancellations: result.cancellations.items,
      });
    },
  );

  // 8. GET /reports/unallocated-receipts-aging
  fastify.get(
    '/reports/unallocated-receipts-aging',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const principal = request.staffPrincipal!;
      const q = (request.query || {}) as any;
      const outlet_id = q.outlet_id || q.outletId;
      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await getUnallocatedReceiptAgingReport(tx, principal, outlet_id);
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send({
        tenantId: result.tenantId,
        tenant_id: result.tenantId,
        outletId: result.outletId,
        outlet_id: result.outletId,
        generatedAt: result.generatedAt,
        generated_at: result.generatedAt,
        buckets: result.buckets.map((b) => ({
          label: b.label,
          count: b.count,
          totalPaise: b.totalPaise,
          total_paise: b.totalPaise,
        })),
        totalUnallocatedCount: result.totalUnallocatedCount,
        total_unallocated_count: result.totalUnallocatedCount,
        totalUnallocatedPaise: result.totalUnallocatedPaise,
        total_unallocated_paise: result.totalUnallocatedPaise,
        receipts: result.receipts.map((r) => ({
          receiptId: r.receiptId,
          receipt_id: r.receiptId,
          receiptNumber: r.receiptNumber,
          receipt_number: r.receiptNumber,
          originalMethod: r.originalMethod,
          original_method: r.originalMethod,
          receivedAt: r.receivedAt,
          received_at: r.receivedAt,
          amountPaise: r.amountPaise,
          amount_paise: r.amountPaise,
          allocatedPaise: r.allocatedPaise,
          allocated_paise: r.allocatedPaise,
          remainingPaise: r.remainingPaise,
          remaining_paise: r.remainingPaise,
          ageHours: r.ageHours,
          age_hours: r.ageHours,
        })),
      });
    },
  );

  // 9. POST /day-close/execute
  fastify.post(
    '/day-close/execute',
    { config: { activityType: 'qualifying_user_action' } },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const principal = request.staffPrincipal!;
      const b = (request.body || {}) as any;
      const idempotencyKey = (request.headers['idempotency-key'] as string) || b.idempotency_key || b.idempotencyKey;
      if (!idempotencyKey) {
        throw new DomainError('missing_idempotency_key', 'Idempotency key is required in header or body', 400);
      }
      const outlet_id = b.outlet_id || b.outletId;
      const business_date = b.business_date || b.businessDate;
      const notes = b.notes;
      const approver_staff_id = b.approver_staff_id || b.approverStaffId;
      const approval_notes = b.approval_notes || b.approvalNotes;

      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required', 400);
      }
      if (!business_date) {
        throw new DomainError('missing_business_date', 'business_date is required', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await executeBusinessDayClose(tx, principal, {
            outletId: outlet_id,
            businessDate: business_date,
            idempotencyKey,
            notes,
            approverStaffId: approver_staff_id,
            approvalNotes: approval_notes,
          });
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send({
        closeRecordId: result.closeRecordId,
        close_record_id: result.closeRecordId,
        tenantId: result.tenantId,
        tenant_id: result.tenantId,
        outletId: result.outletId,
        outlet_id: result.outletId,
        businessDate: result.businessDate,
        business_date: result.businessDate,
        closedByStaffId: result.closedByStaffId,
        closed_by_staff_id: result.closedByStaffId,
        closedAt: result.closedAt,
        closed_at: result.closedAt,
        cutoffTime: result.cutoffTime,
        cutoff_time: result.cutoffTime,
        outletTimezone: result.outletTimezone,
        outlet_timezone: result.outletTimezone,
        tenderSummary: result.tenderSummary,
        tender_summary: result.tenderSummary,
        cashDrawerSummary: result.cashDrawerSummary,
        cash_drawer_summary: result.cashDrawerSummary,
        carriedForwardSessions: result.carriedForwardSessions,
        carried_forward_sessions: result.carriedForwardSessions,
        carriedForwardBills: result.carriedForwardBills,
        carried_forward_bills: result.carriedForwardBills,
        exceptionsSummary: result.exceptionsSummary,
        exceptions_summary: result.exceptionsSummary,
        status: result.status,
        escalationStatus: result.escalationStatus,
        escalation_status: result.escalationStatus,
        approverStaffId: result.approverStaffId,
        approver_staff_id: result.approverStaffId,
        approvedAt: result.approvedAt,
        approved_at: result.approvedAt,
        notes: result.notes,
        idempotencyKey: result.idempotencyKey,
        idempotency_key: result.idempotencyKey,
      });
    },
  );

  // 10. GET /day-close/history
  fastify.get(
    '/day-close/history',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const principal = request.staffPrincipal!;
      const q = (request.query || {}) as any;
      const outlet_id = q.outlet_id || q.outletId;
      const limit = q.limit;
      const offset = q.offset;
      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required', 400);
      }

      const limitNum = limit ? parseInt(limit, 10) : 30;
      const offsetNum = offset ? parseInt(offset, 10) : 0;

      const results = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await getBusinessDayCloseHistory(tx, principal, outlet_id, limitNum, offsetNum);
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send({
        totalRecords: results.length,
        total_records: results.length,
        history: results.map((r) => ({
          closeRecordId: r.id,
          close_record_id: r.id,
          tenantId: r.tenantId,
          tenant_id: r.tenantId,
          outletId: r.outletId,
          outlet_id: r.outletId,
          businessDate: r.businessDate,
          business_date: r.businessDate,
          status: r.status,
          escalationStatus: r.escalationStatus,
          escalation_status: r.escalationStatus,
          closedAt: r.closedAt,
          closed_at: r.closedAt,
        })),
      });
    },
  );

  // 11. GET /cash-drawers/escalations/pending
  fastify.get(
    '/cash-drawers/escalations/pending',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const principal = request.staffPrincipal!;
      const q = (request.query || {}) as any;
      const outlet_id = q.outlet_id || q.outletId;
      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required', 400);
      }

      const results = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await listPendingCashDrawerEscalationsOperation(tx, principal, outlet_id);
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send({
        total: results.length,
        escalations: results,
      });
    },
  );

  // 12. GET /notifications/financial-escalations
  fastify.get(
    '/notifications/financial-escalations',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const principal = request.staffPrincipal!;
      const q = (request.query || {}) as any;
      const outlet_id = q.outlet_id || q.outletId;
      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required', 400);
      }

      const results = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await listFinancialEscalationNotificationsOperation(tx, principal, outlet_id);
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send({
        total: results.length,
        notifications: results,
      });
    },
  );

  // 13. POST /notifications/financial-escalations/:id/retry
  fastify.post(
    '/notifications/financial-escalations/:id/retry',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const principal = request.staffPrincipal!;
      const params = request.params as any;
      const body = (request.body || {}) as any;
      const query = (request.query || {}) as any;
      const outlet_id = body.outlet_id || body.outletId || query.outlet_id || query.outletId || (request.headers['x-outlet-id'] as string);
      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await retryFinancialEscalationNotificationOperation(tx, principal, outlet_id, params.id);
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send(result);
    },
  );

  // 14. POST /notifications/financial-escalations/:id/acknowledge
  fastify.post(
    '/notifications/financial-escalations/:id/acknowledge',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const principal = request.staffPrincipal!;
      const params = request.params as any;
      const body = (request.body || {}) as any;
      const query = (request.query || {}) as any;
      const outlet_id = body.outlet_id || body.outletId || query.outlet_id || query.outletId || (request.headers['x-outlet-id'] as string);
      const notes = body.notes || body.resolution_notes || body.resolutionNotes;
      if (!outlet_id) {
        throw new DomainError('missing_outlet_id', 'outlet_id is required', 400);
      }

      const result = await fastify.withStaffTenantTransaction(
        principal,
        async (tx: any) => {
          return await acknowledgeFinancialEscalationNotificationOperation(tx, principal, outlet_id, params.id, notes);
        },
        { targetOutletId: outlet_id },
      );

      return reply.status(200).send(result);
    },
  );

  // Mount Phase 2F KDS routes
  await fastify.register(kdsRoutes);

  // Mount Workstream 1A Administration routes (ADM-001, ADM-002, ADM-005, ADM-009)
  await fastify.register(adminRoutes);
};

export default staffRoutes;
