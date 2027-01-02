import type { FastifyPluginAsync, FastifyRequest, FastifyReply } from 'fastify';
import { sql } from 'drizzle-orm';
import crypto from 'node:crypto';
import { resolveQrContext } from '../../domain/qr-resolver.ts';
import {
  listPublicUniversalCinemas,
  createUniversalCinemaSession,
} from '../../domain/universal-cinema-service.ts';
import { getPublishedMenuForOutlet } from '../../domain/menu-service.ts';
import { getCustomerOrderReceiptOperation } from '../../domain/payment-service.ts';
import { submitCustomerOrder } from '../../domain/order-service.ts';
import {
  submitPayFirstOrderOperation,
  initiatePayFirstPaymentIntentOperation,
  processProviderProcessingHeartbeatOperation,
  processProviderPaymentCallbackOperation,
  processProviderRefundCallbackOperation,
} from '../../domain/pay-first-service.ts';
import {
  reuseOrCreateGuestSessionTransaction,
  withGuestSessionTransaction,
  GuestSessionAuthenticationError,
} from '../../../../../packages/db/src/infra/transaction-context.ts';
import { DomainError } from '../../plugins/error-handler.ts';

/**
 * Customer v1 Routes
 *
 * Mounted exactly at prefix: `/customer/v1`
 * Matching OpenAPI specification paths:
 * - GET  /customer/v1/qr/{token}
 * - GET  /customer/v1/menu
 * - POST /customer/v1/orders
 * - GET  /customer/v1/orders/{id}
 * - POST /customer/v1/orders/pay-first
 * - POST /customer/v1/orders/{id}/payment-intent
 * - POST /customer/v1/orders/{id}/processing-heartbeat
 * - GET  /customer/v1/orders/{id}/hold-status
 * - POST /customer/v1/payments/callback
 * - POST /customer/v1/payments/refund-callback
 *
 * POLICY GATE ENFORCEMENT:
 * - SP-11 Guest Session Token Lifetime & Transport are implemented with approved 2h/6h dual-transport parameters.
 * - By default, handlers maintain the fail-closed 501 gate unless explicitly unlocked via SP11_GUEST_SESSION_ENABLED=true
 *   or approved runtime configuration, strictly adhering to AGENTS.md §3.1 and Decision Register v0.7.
 */
export const customerRoutes: FastifyPluginAsync = async (fastify) => {
  /**
   * Helper to extract guest session token from Authorization Bearer header or HttpOnly cookie
   */
  function extractGuestSessionToken(request: FastifyRequest): string | undefined {
    const authHeader = request.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim();
      if (token) return token;
    }
    if (request.headers.cookie) {
      const match = request.headers.cookie.match(/asso_guest_session=([^;]+)/);
      if (match && match[1]) {
        return decodeURIComponent(match[1]).trim();
      }
    }
    return undefined;
  }

  /**
   * GET /customer/v1/qr/{token}
   * Resolves opaque QR token via RLS bootstrap transaction.
   * Under DECISION Q-SP11A (Option 1):
   * - Sets guest session in an HttpOnly cookie.
   * - Does NOT return raw guest-session bearer token in browser JSON responses.
   * - Cache-Control: no-store, no-cache, must-revalidate, private
   * - Referrer-Policy: no-referrer
   * - Defends against browser prefetch.
   * - Safely reuses existing valid guest session on repeated scan.
   */
  fastify.get(
    '/qr/:token',
    {
      config: {
        rateLimit: (fastify as any).rateLimitSecurityConfig?.qrResolve ?? {
          max: 60,
          timeWindow: 60_000,
        },
      },
    },
    async (request: FastifyRequest<{ Params: { token: string } }>, reply: FastifyReply) => {
      const { token } = request.params;
      const resolved = await resolveQrContext(fastify.db, token);

      const isSp11Enabled = process.env.SP11_GUEST_SESSION_ENABLED === 'true';
      if (!isSp11Enabled) {
        // Per user instructions & AGENTS.md §3.1: SP-11 guest-session policy gate remains fail-closed
        // by default until explicitly unlocked by Product Owner approval.
        throw new DomainError(
          'guest_session_policy_unresolved',
          'SP-11 guest session token issuance (lifetime & transport) is pending Product Owner approval. Opaque token resolved successfully, but guest session issuance is blocked.',
          501,
          {
            resolved_context_id: resolved.serviceContext.id,
            policy_dependency: 'SP-11',
          },
        );
      }

      // Mandatory Security Headers (DECISION Q-SP11A)
      reply.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      reply.header('Pragma', 'no-cache');
      reply.header('Referrer-Policy', 'no-referrer');

      // Prefetch Defense: Prevent speculative browser/framework prefetching from issuing sessions
      const isPrefetch =
        request.headers['purpose'] === 'prefetch' ||
        request.headers['sec-purpose'] === 'prefetch' ||
        request.headers['x-purpose'] === 'preview';

      if (isPrefetch) {
        return reply.status(200).send({
          business: {
            id: resolved.business.id,
            name: resolved.business.name,
          },
          outlet: {
            id: resolved.outlet.id,
            name: resolved.outlet.name,
            currency: resolved.outlet.currency,
            tax_enabled: resolved.outlet.taxEnabled,
          },
          service_context: {
            id: resolved.serviceContext.id,
            label: resolved.serviceContext.label,
            type: resolved.serviceContext.type || 'DineIn',
          },
          active_session: resolved.activeSession,
        });
      }

      const contextGeneration = resolved.serviceContext.contextGeneration;
      if (!Number.isInteger(contextGeneration) || contextGeneration <= 0) {
        throw new DomainError(
          'invalid_context_generation',
          'Resolved service context has an invalid generation',
          500,
        );
      }

      // Session Reuse / Repeated scan handling (DECISION Q-SP11A)
      const candidateToken = extractGuestSessionToken(request);
      const guestSession = await reuseOrCreateGuestSessionTransaction(
        fastify.db,
        {
          tenantId: resolved.business.id,
          outletId: resolved.outlet.id,
          contextId: resolved.serviceContext.id,
          contextGeneration,
        },
        candidateToken,
      );

      // HttpOnly Cookie Transport (DECISION Q-SP11A)
      const isGuestCookieSecure =
        process.env.GUEST_SESSION_COOKIE_SECURE === 'true' ||
        (process.env.GUEST_SESSION_COOKIE_SECURE !== 'false' &&
          process.env.NODE_ENV === 'production');
      reply.header(
        'Set-Cookie',
        `asso_guest_session=${guestSession.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=7200${
          isGuestCookieSecure ? '; Secure' : ''
        }`,
      );

      // Response JSON: strictly omit raw token for all clients (Task 1.6.1 / DECISION Q-SP11A)
      // Browser guest sessions are transported exclusively via HttpOnly cookies.
      // Separate authenticated native mobile client contract is documented as future work.
      const responsePayload = {
        business: {
          id: resolved.business.id,
          name: resolved.business.name,
        },
        outlet: {
          id: resolved.outlet.id,
          name: resolved.outlet.name,
          currency: resolved.outlet.currency,
          tax_enabled: resolved.outlet.taxEnabled,
        },
        service_context: {
          id: resolved.serviceContext.id,
          label: resolved.serviceContext.label,
          type: resolved.serviceContext.type || 'DineIn',
        },
        active_session: resolved.activeSession,
      };

      return reply.status(200).send(responsePayload);
    },
  );

  /**
   * GET /customer/v1/universal/cinemas
   * Public discovery endpoint returning active cinema outlets opted into universal QR ordering
   * along with their active screens.
   */
  fastify.get(
    '/universal/cinemas',
    {
      config: {
        rateLimit: (fastify as any).rateLimitSecurityConfig?.qrResolve ?? {
          max: 30,
          timeWindow: 60_000,
        },
      },
    },
    async (_request: FastifyRequest, reply: FastifyReply) => {
      const cinemas = await listPublicUniversalCinemas(fastify.db);
      return reply.status(200).send({
        cinemas: cinemas.map((c) => ({
          tenant_id: c.tenantId,
          tenant_name: c.tenantName,
          outlet_id: c.outletId,
          outlet_name: c.outletName,
          currency: c.currency,
          screens: c.screens.map((s) => ({
            id: s.id,
            screen_code: s.screenCode,
            screen_label: s.screenLabel,
          })),
        })),
      });
    },
  );

  /**
   * POST /customer/v1/universal/session
   * Validates selected cinema outlet, screen, and seat number, and issues an HttpOnly
   * destination-bound guest session cookie.
   */
  fastify.post(
    '/universal/session',
    {
      config: {
        rateLimit: (fastify as any).rateLimitSecurityConfig?.qrResolve ?? {
          max: 30,
          timeWindow: 60_000,
        },
      },
    },
    async (
      request: FastifyRequest<{
        Body: {
          tenant_id?: string;
          outlet_id?: string;
          screen_id?: string;
          seat_number?: string;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const isSp11Enabled = process.env.SP11_GUEST_SESSION_ENABLED === 'true';
      if (!isSp11Enabled) {
        throw new DomainError(
          'guest_session_policy_unresolved',
          'Universal cinema guest session issuance is blocked pending SP-11 guest session policy approval.',
          501,
          { policy_dependency: 'SP-11' },
        );
      }

      const { tenant_id, outlet_id, screen_id, seat_number } = request.body || {};
      const candidateToken = extractGuestSessionToken(request);

      const sessionResult = await createUniversalCinemaSession(fastify.db, {
        tenantId: tenant_id || '',
        outletId: outlet_id || '',
        screenId: screen_id || '',
        seatNumber: seat_number || '',
        candidateToken,
      });

      reply.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      reply.header('Pragma', 'no-cache');
      reply.header('Referrer-Policy', 'no-referrer');
      const isGuestCookieSecure =
        process.env.GUEST_SESSION_COOKIE_SECURE === 'true' ||
        (process.env.GUEST_SESSION_COOKIE_SECURE !== 'false' &&
          process.env.NODE_ENV === 'production');
      reply.header(
        'Set-Cookie',
        `asso_guest_session=${sessionResult.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=7200${
          isGuestCookieSecure ? '; Secure' : ''
        }`,
      );

      return reply.status(200).send({
        business: {
          id: sessionResult.businessId,
          name: sessionResult.tenantName,
        },
        outlet: {
          id: sessionResult.outletId,
          name: sessionResult.outletName,
          currency: sessionResult.currency,
        },
        service_context: {
          id: sessionResult.serviceContextId,
          type: sessionResult.contextType,
          uses_table_session: sessionResult.usesTableSession,
          context_generation: sessionResult.contextGeneration,
        },
        destination: {
          screen_id: sessionResult.screenId,
          screen_code: sessionResult.screenCode,
          screen_label: sessionResult.screenLabel,
          seat_number: sessionResult.seatNumber,
          fulfillment_mode: sessionResult.fulfillmentMode,
        },
        session_reused: sessionResult.reused,
      });
    },
  );

  /**
   * GET /customer/v1/universal/session
   * Recovers the server-authoritative guest session and cinema destination from the HttpOnly cookie.
   */
  fastify.get('/universal/session', async (request: FastifyRequest, reply: FastifyReply) => {
    const guestToken = extractGuestSessionToken(request);
    if (!guestToken) {
      throw new DomainError(
        'guest_session_unauthorized',
        'Missing guest session token. Please scan the QR code and select your cinema, screen, and seat.',
        401,
      );
    }

    const isSp11Enabled = process.env.SP11_GUEST_SESSION_ENABLED === 'true';
    if (!isSp11Enabled) {
      throw new DomainError(
        'guest_session_policy_unresolved',
        'Universal cinema guest session verification is blocked pending SP-11 guest session policy approval.',
        501,
        { policy_dependency: 'SP-11' },
      );
    }

    try {
      const recovered = await withGuestSessionTransaction(fastify.db, guestToken, async (tx, session) => {
        const metaRes: any = await tx.execute(sql`
          SELECT
            t."name" AS "tenant_name",
            o."name" AS "outlet_name",
            o."currency" AS "currency",
            o."tax_enabled" AS "tax_enabled",
            sc."uses_table_session" AS "uses_table_session"
          FROM "outlets" o
          JOIN "tenants" t ON t."id" = o."tenant_id"
          JOIN "service_contexts" sc ON sc."tenant_id" = o."tenant_id" AND sc."outlet_id" = o."id" AND sc."id" = ${session.contextId}::uuid
          WHERE o."tenant_id" = ${session.tenantId}::uuid
            AND o."id" = ${session.outletId}::uuid
          LIMIT 1
        `);
        const meta = (metaRes.rows || metaRes)[0] || {};
        return { session, meta };
      });

      const { session, meta } = recovered;
      reply.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      reply.header('Pragma', 'no-cache');
      reply.header('Referrer-Policy', 'no-referrer');

      return reply.status(200).send({
        business: {
          id: session.tenantId,
          name: meta.tenant_name || 'ASSO Cinema',
        },
        outlet: {
          id: session.outletId,
          name: meta.outlet_name || 'Outlet',
          currency: meta.currency || 'INR',
          tax_enabled: Boolean(meta.tax_enabled),
        },
        service_context: {
          id: session.contextId,
          label: session.contextLabel,
          type: session.contextType,
          uses_table_session: Boolean(meta.uses_table_session),
          context_generation: session.contextGeneration,
        },
        destination: session.screenId
          ? {
              screen_id: session.screenId,
              screen_label: session.screenLabel ?? null,
              seat_number: session.seatNumber ?? null,
              fulfillment_mode: session.fulfillmentMode ?? 'SeatDelivery',
            }
          : null,
      });
    } catch (err: any) {
      if (err instanceof GuestSessionAuthenticationError) {
        throw new DomainError(err.code, err.message, err.statusCode, err.details);
      }
      throw err;
    }
  });

  /**
   * GET /customer/v1/menu
   * Protected route requiring authenticated guest session.
   */
  fastify.get('/menu', async (request: FastifyRequest, reply: FastifyReply) => {
    const guestToken = extractGuestSessionToken(request);
    if (!guestToken) {
      throw new DomainError(
        'guest_session_unauthorized',
        'Missing guest session token. Guest session authentication is pending SP-11 approval.',
        401,
      );
    }

    const isSp11Enabled = process.env.SP11_GUEST_SESSION_ENABLED === 'true';
    if (!isSp11Enabled) {
      throw new DomainError(
        'guest_session_policy_unresolved',
        'SP-11 guest session verification mechanism is pending Product Owner approval.',
        501,
        { policy_dependency: 'SP-11' },
      );
    }

    try {
      const { menu, sessionContext } = await withGuestSessionTransaction(fastify.db, guestToken, async (tx, session) => {
        const published = await getPublishedMenuForOutlet(tx, session.tenantId, session.outletId);
        const metaRes: any = await tx.execute(sql`
          SELECT t."name" AS "tenant_name", o."name" AS "outlet_name"
          FROM "outlets" o
          JOIN "tenants" t ON t."id" = o."tenant_id"
          WHERE o."tenant_id" = ${session.tenantId}::uuid
            AND o."id" = ${session.outletId}::uuid
          LIMIT 1
        `);
        const meta = (metaRes.rows || metaRes)[0] || {};
        return {
          menu: published,
          sessionContext: {
            tenant_id: session.tenantId,
            tenant_name: meta.tenant_name || null,
            outlet_id: session.outletId,
            outlet_name: meta.outlet_name || null,
            service_context_id: session.contextId,
            context_label: session.contextLabel,
            context_type: session.contextType,
            screen_id: session.screenId ?? null,
            screen_label: session.screenLabel ?? null,
            seat_number: session.seatNumber ?? null,
            fulfillment_mode: session.fulfillmentMode ?? null,
          },
        };
      });

      return reply.status(200).send({
        outlet_id: menu.outletId,
        currency: menu.currency,
        tax_enabled: menu.taxEnabled,
        session_context: sessionContext,
        categories: menu.categories.map((cat) => ({
          id: cat.id,
          name: cat.name,
          display_order: cat.displayOrder,
          items: cat.items.map((item) => ({
            id: item.id,
            name: item.name,
            description: item.description,
            base_price_paise: item.basePricePaise,
            is_available: item.isAvailable,
            modifier_groups: (item.modifierGroups ?? []).map((g) => ({
              id: g.id,
              name: g.name,
              description: g.description,
              selection_mode: g.selectionMode,
              min_selections: g.minSelections,
              max_selections: g.maxSelections,
              is_required: g.isRequired,
              display_order: g.displayOrder,
              options: g.options.map((o) => ({
                id: o.id,
                name: o.name,
                description: o.description,
                price_paise: o.pricePaise,
                max_quantity_per_item: o.maxQuantityPerItem,
                display_order: o.displayOrder,
              })),
            })),
          })),
        })),
      });
    } catch (err: any) {
      if (err instanceof GuestSessionAuthenticationError) {
        throw new DomainError(err.code, err.message, err.statusCode, err.details);
      }
      throw err;
    }
  });

  /**
   * POST /customer/v1/orders
   * Protected route requiring authenticated guest session and Idempotency-Key.
   */
  fastify.post(
    '/orders',
    {
      config: {
        rateLimit: (fastify as any).rateLimitSecurityConfig?.customerOrder ?? {
          max: 20,
          timeWindow: 60_000,
        },
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
    const idempotencyKey = (request.headers['idempotency-key'] ||
      request.headers['x-idempotency-key']) as string | undefined;
    if (!idempotencyKey || typeof idempotencyKey !== 'string' || idempotencyKey.trim() === '') {
      throw new DomainError(
        'idempotency_key_required',
        'An Idempotency-Key header is required',
        400,
      );
    }

    const guestToken = extractGuestSessionToken(request);
    if (!guestToken) {
      throw new DomainError(
        'guest_session_unauthorized',
        'Missing guest session token. Guest session authentication is pending SP-11 approval.',
        401,
      );
    }

    const isSp11Enabled = process.env.SP11_GUEST_SESSION_ENABLED === 'true';
    if (!isSp11Enabled) {
      throw new DomainError(
        'guest_session_policy_unresolved',
        'Customer order submission is blocked pending SP-11 guest session policy approval.',
        501,
        { policy_dependency: 'SP-11' },
      );
    }

    const { customer_notes, items } = (request.body as any) || {};

    try {
      const result = await withGuestSessionTransaction(fastify.db, guestToken, async (tx, session) => {
        return await submitCustomerOrder(tx, {
          tenantId: session.tenantId,
          outletId: session.outletId,
          contextId: session.contextId,
          guestSessionId: session.id,
          screenId: session.screenId ?? null,
          screenLabel: session.screenLabel ?? null,
          seatNumber: session.seatNumber ?? null,
          fulfillmentMode: session.fulfillmentMode ?? null,
          customerNotes: customer_notes ?? null,
          items: (items || []).map((i: any) => ({
            itemId: i.item_id,
            quantity: i.quantity,
            notes: i.notes ?? null,
            modifiers: Array.isArray(i.modifiers)
              ? i.modifiers.map((g: any) => ({
                  modifierGroupId: g?.modifier_group_id ?? g?.modifierGroupId,
                  options: Array.isArray(g?.options)
                    ? g.options.map((o: any) => ({
                        optionId: o?.option_id ?? o?.optionId,
                        quantity: o?.quantity,
                      }))
                    : [],
                }))
              : [],
          })),
          idempotencyKey,
        });
      });

      return reply.status(201).send({
        id: result.id,
        status: result.status,
        daily_order_number: result.dailyOrderNumber,
        bill_id: result.billId,
        session_id: result.sessionId,
        subtotal_paise: result.subtotalPaise,
        tax_paise: result.taxPaise,
        tax_breakdown: result.taxBreakdown,
        total_paise: result.totalPaise,
        currency: result.currency,
        items: result.items.map((line) => ({
          item_id: line.itemId,
          item_name: line.itemName,
          base_price_paise: line.basePricePaise,
          quantity: line.quantity,
          modifier_subtotal_paise: line.modifierSubtotalPaise ?? 0,
          line_subtotal_paise: line.lineSubtotalPaise,
          tax_paise: line.taxPaise,
          notes: line.notes,
          modifiers_snapshot: (line.modifiersSnapshot ?? []).map((m) => ({
            modifier_group_id: m.modifierGroupId,
            modifier_option_id: m.modifierOptionId,
            group_name_snapshot: m.groupNameSnapshot,
            option_name_snapshot: m.optionNameSnapshot,
            price_paise_snapshot: m.pricePaiseSnapshot,
            selected_quantity: m.selectedQuantity,
            line_total_paise_snapshot: m.lineTotalPaiseSnapshot,
            group_display_order: m.groupDisplayOrder,
            option_display_order: m.optionDisplayOrder,
          })),
        })),
        customer_notes: result.customerNotes,
        screen_id: result.screenId ?? null,
        screen_label: result.screenLabel ?? null,
        seat_number: result.seatNumber ?? null,
        fulfillment_mode: result.fulfillmentMode ?? null,
        tracking_token: result.trackingToken,
        created_at: result.createdAt,
      });
    } catch (err: any) {
      if (err instanceof GuestSessionAuthenticationError) {
        throw new DomainError(err.code, err.message, err.statusCode, err.details);
      }
      throw err;
    }
  });

  /**
   * POST /customer/v1/orders/pay-first
   * Places a customer pay-first QR order with status AwaitingPayment.
   */
  fastify.post(
    '/orders/pay-first',
    {
      config: {
        rateLimit: (fastify as any).rateLimitSecurityConfig?.payFirstOrder ?? {
          max: 10,
          timeWindow: 60_000,
        },
      },
    },
    async (
      request: FastifyRequest<{
        Body: {
          tenant_id: string;
          outlet_id: string;
          context_id: string;
          guest_session_id?: string | null;
          customer_notes?: string | null;
          items: Array<{
            item_id: string;
            quantity: number;
            notes?: string | null;
            modifiers?: Array<{
              modifier_group_id: string;
              options: Array<{ option_id: string; quantity?: number }>;
            }> | null;
          }>;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const idempotencyKey = (request.headers['idempotency-key'] ||
        request.headers['x-idempotency-key']) as string | undefined;

      if (!idempotencyKey) {
        throw new DomainError('idempotency_key_required', 'An Idempotency-Key header is required', 400);
      }

      const { tenant_id, outlet_id, context_id, guest_session_id, customer_notes, items } = request.body || {};
      const guestToken = extractGuestSessionToken(request);

      const mappedItems = (items || []).map((i) => ({
        itemId: i.item_id,
        quantity: i.quantity,
        notes: i.notes ?? null,
        modifiers: Array.isArray(i.modifiers)
          ? i.modifiers.map((g: any) => ({
              modifierGroupId: g?.modifier_group_id ?? g?.modifierGroupId,
              options: Array.isArray(g?.options)
                ? g.options.map((o: any) => ({
                    optionId: o?.option_id ?? o?.optionId,
                    quantity: o?.quantity,
                  }))
                : [],
            }))
          : [],
      }));

      let result;
      if (guestToken && process.env.SP11_GUEST_SESSION_ENABLED === 'true') {
        try {
          result = await withGuestSessionTransaction(fastify.db, guestToken, async (tx, session) => {
            return await submitPayFirstOrderOperation(tx, {
              tenantId: session.tenantId,
              outletId: session.outletId,
              contextId: session.contextId,
              guestSessionId: session.id,
              screenId: session.screenId ?? null,
              screenLabel: session.screenLabel ?? null,
              seatNumber: session.seatNumber ?? null,
              fulfillmentMode: session.fulfillmentMode ?? null,
              customerNotes: customer_notes ?? null,
              items: mappedItems,
              idempotencyKey,
            });
          });
        } catch (err: any) {
          if (err instanceof GuestSessionAuthenticationError) {
            throw new DomainError(err.code, err.message, err.statusCode, err.details);
          }
          throw err;
        }
      } else {
        if (!tenant_id || !outlet_id || !context_id) {
          throw new DomainError('missing_required_fields', 'tenant_id, outlet_id, and context_id are required', 400);
        }

        result = await fastify.withTenantTransaction(tenant_id, async (tx: any) => {
          return await submitPayFirstOrderOperation(tx, {
            tenantId: tenant_id,
            outletId: outlet_id,
            contextId: context_id,
            guestSessionId: guest_session_id ?? null,
            customerNotes: customer_notes ?? null,
            items: mappedItems,
            idempotencyKey,
          });
        });
      }

      return reply.status(201).send({
        id: result.orderId,
        tenant_id: result.tenantId,
        outlet_id: result.outletId,
        context_id: result.contextId,
        status: result.status,
        subtotal_paise: result.subtotalPaise,
        tax_paise: result.taxPaise,
        total_paise: result.totalPaise,
        currency: 'INR',
        expires_at: result.expiresAt,
        hold_until: result.holdUntil,
        needs_manager_resolution: result.needsManagerResolution,
        screen_id: result.screenId ?? null,
        screen_label: result.screenLabel ?? null,
        seat_number: result.seatNumber ?? null,
        fulfillment_mode: result.fulfillmentMode ?? null,
        tracking_token: result.trackingToken,
        created_at: result.createdAt,
      });
    },
  );

  /**
   * POST /customer/v1/orders/:id/payment-intent
   * Generates or retrieves payment intent and UPI QR, initiating Q-020 3-minute payment hold.
   */
  fastify.post(
    '/orders/:id/payment-intent',
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: {
          tenant_id: string;
          outlet_id: string;
          payment_method?: 'UPI' | 'Card';
          provider?: string;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const { id: orderId } = request.params;
      const rawQuery = (request.query as Record<string, unknown>) || {};
      if (rawQuery.tracking_token !== undefined || rawQuery.token !== undefined) {
        throw new DomainError(
          'url_token_transport_prohibited',
          'Tracking token in URL query parameter is prohibited. Pass token in x-tracking-token or Authorization Bearer header.',
          400,
        );
      }

      const authHeader = request.headers.authorization;
      let trackingToken = request.headers['x-tracking-token'] as string | undefined;
      if (!trackingToken && authHeader && authHeader.startsWith('Bearer ')) {
        trackingToken = authHeader.slice(7).trim();
      }
      const cookieMatch = request.headers.cookie?.match(/asso_guest_session=([^;]+)/);
      const guestToken = cookieMatch?.[1] ? decodeURIComponent(cookieMatch[1]).trim() : undefined;

      if (!guestToken && !trackingToken) {
        throw new DomainError(
          'invalid_tracking_token',
          'Authorization required: provide a valid x-tracking-token header, Authorization Bearer token, or guest session cookie.',
          401,
        );
      }

      const idempotencyKey = (request.headers['idempotency-key'] ||
        request.headers['x-idempotency-key']) as string | undefined;

      if (!idempotencyKey) {
        throw new DomainError('idempotency_key_required', 'An Idempotency-Key header is required', 400);
      }

      const { tenant_id, outlet_id, payment_method, provider } = request.body || {};
      if (!tenant_id || !outlet_id) {
        throw new DomainError('missing_required_fields', 'tenant_id and outlet_id are required in body', 400);
      }

      const resolvedPaymentMethod = payment_method ?? 'UPI';
      if (resolvedPaymentMethod !== 'UPI' && resolvedPaymentMethod !== 'Card') {
        throw new DomainError(
          'invalid_payment_method',
          `Unsupported payment_method '${String(resolvedPaymentMethod)}'. Permitted values: UPI, Card.`,
          400,
        );
      }

      const executeAuthorizedPaymentIntent = async (tx: any, sessionGuestId?: string) => {
        if (!orderId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId)) {
          throw new DomainError('invalid_order_id', 'Order ID must be a valid UUID', 400);
        }

        const authOrderRes: any = await tx.execute(sql`
          SELECT "id", "tenant_id", "outlet_id", "tracking_token", "guest_session_id"
          FROM "orders"
          WHERE "id" = ${orderId}::uuid
            AND "tenant_id" = ${tenant_id}::uuid
          LIMIT 1
        `);
        const authOrder = (authOrderRes.rows || authOrderRes)[0];
        if (!authOrder) {
          throw new DomainError('order_not_found', 'Order not found in this tenant', 404);
        }

        if (trackingToken) {
          if (!authOrder.tracking_token || trackingToken !== authOrder.tracking_token) {
            throw new DomainError('invalid_tracking_token', 'Invalid tracking token for this order', 401);
          }
        } else if (!sessionGuestId || authOrder.guest_session_id !== sessionGuestId) {
          throw new DomainError('invalid_tracking_token', 'Order does not belong to this guest session', 401);
        }

        const intentResult = await initiatePayFirstPaymentIntentOperation(tx, {
          tenantId: tenant_id,
          outletId: outlet_id,
          orderId,
          paymentMethod: resolvedPaymentMethod,
          provider: provider || 'mock_upi',
          idempotencyKey,
        });
        const nowRes: any = await tx.execute(sql`SELECT clock_timestamp() AS "db_now"`);
        const nowRow = (nowRes.rows || nowRes)[0];
        return { result: intentResult, dbNow: new Date(nowRow.db_now) };
      };

      const { result, dbNow } = guestToken
        ? await withGuestSessionTransaction(fastify.db, guestToken, async (tx, session) =>
            executeAuthorizedPaymentIntent(tx, session.id),
          )
        : await fastify.withTenantTransaction(tenant_id, async (tx: any) =>
            executeAuthorizedPaymentIntent(tx),
          );

      const holdUntilMs = new Date(result.holdUntil).getTime();
      const remainingSeconds = Math.max(0, Math.floor((holdUntilMs - dbNow.getTime()) / 1000));

      reply.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      reply.header('Referrer-Policy', 'no-referrer');

      return reply.status(200).send({
        payment_intent_id: result.paymentIntentId,
        order_id: result.orderId,
        provider: result.provider,
        provider_intent_id: result.providerIntentId,
        payment_method: result.paymentMethod,
        amount_paise: result.amountPaise,
        amount_received_paise: result.amountReceivedPaise,
        status: result.status,
        qr_data: result.qrData,
        expires_at: result.expiresAt,
        hold_until: result.holdUntil,
        hold_extension_count: result.holdExtensionCount,
        remaining_seconds: remainingSeconds,
        created_at: result.createdAt,
      });
    },
  );

  /**
   * Helper to retrieve approved webhook secret with strict fail-closed production defense
   */
  function getWebhookSecret(): string {
    const isProduction = process.env.NODE_ENV === 'production';
    const secret = process.env.PAYMENT_WEBHOOK_SECRET;

    if (isProduction) {
      if (!secret || secret.trim() === '') {
        throw new DomainError(
          'webhook_secret_unconfigured',
          'PAYMENT_WEBHOOK_SECRET environment variable is missing in production environment. Webhook authentication fails closed.',
          500,
        );
      }
      if (secret === 'dev_payment_webhook_secret_key') {
        throw new DomainError(
          'webhook_secret_insecure',
          'Insecure development default webhook secret is rejected in production environment.',
          500,
        );
      }
      return secret;
    }

    // Non-production (development/test) fallback
    return secret || 'dev_payment_webhook_secret_key';
  }

  /**
   * Helper to authenticate external payment provider webhooks via HMAC-SHA256 signature
   * Computes signature over exact raw request body buffer using timingSafeEqual.
   */
  function verifyProviderWebhookSignature(
    headers: Record<string, any>,
    body: any,
    rawBuffer?: Buffer,
  ): void {
    const signatureHeader = (
      headers['x-provider-signature'] ||
      headers['x-signature'] ||
      headers['x-razorpay-signature']
    ) as string | undefined;

    if (!signatureHeader || typeof signatureHeader !== 'string' || signatureHeader.trim() === '') {
      throw new DomainError('unauthorized_webhook_signature', 'Missing or invalid provider webhook signature header', 401);
    }

    const webhookSecret = getWebhookSecret();

    // Use rawBuffer if available, otherwise raw string/buffer from request, or fallback to serialized body
    let payloadBytes: Buffer;
    if (Buffer.isBuffer(rawBuffer)) {
      payloadBytes = rawBuffer;
    } else if (Buffer.isBuffer(body)) {
      payloadBytes = body;
    } else if (typeof body === 'string') {
      payloadBytes = Buffer.from(body, 'utf-8');
    } else {
      payloadBytes = Buffer.from(JSON.stringify(body), 'utf-8');
    }

    const expectedHmac = crypto.createHmac('sha256', webhookSecret).update(payloadBytes).digest();

    let providedHmac: Buffer;
    try {
      const cleanSig = signatureHeader.trim();
      if (/^[0-9a-f]{64}$/i.test(cleanSig)) {
        providedHmac = Buffer.from(cleanSig, 'hex');
      } else {
        providedHmac = Buffer.from(cleanSig, 'base64');
      }
    } catch {
      throw new DomainError('unauthorized_webhook_signature', 'Malformed webhook signature encoding', 401);
    }

    if (expectedHmac.length !== providedHmac.length || !crypto.timingSafeEqual(expectedHmac, providedHmac)) {
      throw new DomainError('unauthorized_webhook_signature', 'Invalid provider webhook signature', 401);
    }
  }

  /**
   * POST /customer/v1/orders/:id/processing-heartbeat
   * External payment provider confirms processing; grants single Q-020 3-minute extension.
   * Customer-initiated heartbeat is rejected with 403 (DEF-2E.4B-02).
   */
  fastify.post(
    '/orders/:id/processing-heartbeat',
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: {
          tenant_id: string;
          outlet_id: string;
          provider_intent_id: string;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const signatureHeader = (
        request.headers['x-provider-signature'] ||
        request.headers['x-signature'] ||
        request.headers['x-razorpay-signature']
      ) as string | undefined;

      if (!signatureHeader || typeof signatureHeader !== 'string' || signatureHeader.trim() === '') {
        throw new DomainError(
          'customer_heartbeat_unauthorized',
          'Processing heartbeat is restricted to verified provider webhooks. Customer-initiated extension is prohibited.',
          403,
        );
      }
      verifyProviderWebhookSignature(request.headers, request.body, (request as any).rawBody);

      const { id: orderId } = request.params;
      const idempotencyKey = (request.headers['idempotency-key'] ||
        request.headers['x-idempotency-key']) as string | undefined;

      if (!idempotencyKey) {
        throw new DomainError('idempotency_key_required', 'An Idempotency-Key header is required', 400);
      }

      const { tenant_id, outlet_id, provider_intent_id } = request.body || {};
      if (!tenant_id || !outlet_id || !provider_intent_id) {
        throw new DomainError('missing_required_fields', 'tenant_id, outlet_id, and provider_intent_id are required', 400);
      }

      const result = await fastify.withTenantTransaction(tenant_id, async (tx: any) => {
        return await processProviderProcessingHeartbeatOperation(tx, {
          tenantId: tenant_id,
          outletId: outlet_id,
          orderId,
          providerIntentId: provider_intent_id,
          idempotencyKey,
        });
      });

      return reply.status(200).send({
        order_id: result.orderId,
        status: result.status,
        hold_until: result.holdUntil,
        hold_extension_count: result.holdExtensionCount,
        extended: result.extended,
      });
    },
  );

  /**
   * GET /customer/v1/orders/:id/receipt
   * Returns a read-only itemized Order & Payment Receipt for an authorized customer order.
   * Requires either a valid asso_guest_session cookie or a valid x-tracking-token header.
   * Tracking tokens in URL query parameters are strictly rejected.
   */
  fastify.get('/orders/:id/receipt', async (request: FastifyRequest, reply: FastifyReply) => {
    const { id: orderId } = request.params as { id: string };
    const query = (request.query as Record<string, unknown>) || {};

    if (query.token !== undefined || query.tracking_token !== undefined) {
      throw new DomainError(
        'url_token_transport_forbidden',
        'Order tracking tokens are not permitted in URL query parameters. Supply tracking token via x-tracking-token header.',
        400,
      );
    }

    const normalizedOrderId = orderId.startsWith('ord-') ? orderId.slice(4) : orderId;
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(normalizedOrderId)) {
      throw new DomainError(
        'invalid_order_id_format',
        'Invalid Order ID format. Expected a valid capability UUID.',
        400,
      );
    }

    const authHeader = request.headers.authorization;
    let trackingToken = request.headers['x-tracking-token'] as string | undefined;
    if (!trackingToken && authHeader && authHeader.startsWith('Bearer ')) {
      trackingToken = authHeader.slice(7).trim();
    }
    const cookieMatch = request.headers.cookie?.match(/asso_guest_session=([^;]+)/);
    const guestToken = cookieMatch?.[1] ? decodeURIComponent(cookieMatch[1]).trim() : undefined;

    if (!guestToken && !trackingToken) {
      throw new DomainError(
        'invalid_tracking_token',
        'Authorization required: provide a valid x-tracking-token header or guest session cookie.',
        401,
      );
    }

    const runReceiptLookup = async (executor: any, sessionGuestId?: string) => {
      const orderRes: any = await executor.execute(sql`
        SELECT "id", "tenant_id", "outlet_id", "bill_id", "guest_session_id", "tracking_token"
        FROM "orders"
        WHERE "id" = ${normalizedOrderId}::uuid
        LIMIT 1
      `);
      const orderRow = (orderRes.rows || orderRes)[0];
      if (!orderRow) {
        throw new DomainError('order_not_found', 'Order not found', 404);
      }

      if (trackingToken) {
        if (!orderRow.tracking_token || trackingToken !== orderRow.tracking_token) {
          throw new DomainError('invalid_tracking_token', 'Invalid tracking token for this order', 401);
        }
      } else if (sessionGuestId && orderRow.guest_session_id !== sessionGuestId) {
        throw new DomainError('invalid_tracking_token', 'Order does not belong to this guest session', 401);
      }

      return getCustomerOrderReceiptOperation(executor, {
        tenantId: orderRow.tenant_id,
        outletId: orderRow.outlet_id,
        orderId: orderRow.id,
        billId: orderRow.bill_id ?? null,
      });
    };

    const receipt =
      !trackingToken && guestToken
        ? await withGuestSessionTransaction(fastify.db, guestToken, async (tx, session) =>
            runReceiptLookup(tx, session.id),
          )
        : await runReceiptLookup(fastify.db);

    reply.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    reply.header('Referrer-Policy', 'no-referrer');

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
  });

  /**
   * GET /customer/v1/orders/:id
   * Customer order status retrieval and live kitchen tracking.
   * Matches OpenAPI customer-v1.yaml §/customer/v1/orders/{id}.
   * Security Invariants:
   * 1. Requires cryptographically unguessable Order ID capability token (UUIDv4).
   * 2. Rejects sequential order numbers (e.g. #005 or numeric-only) with 400 invalid_order_id_format.
   * 3. Prohibits tracking token in URL query parameter with 400 url_token_transport_prohibited.
   * 4. Validates optional tracking token passed in x-tracking-token or Authorization Bearer header.
   */
  fastify.get(
    '/orders/:id',
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Querystring: {
          tenant_id?: string;
          outlet_id?: string;
        };
      }>,
      reply: FastifyReply,
    ) => {
      // Security defense: Reject tracking tokens in URL query string to prevent leakage in logs, browser history, and referrers
      const rawQuery = (request.query as Record<string, unknown>) || {};
      if (rawQuery.tracking_token !== undefined || rawQuery.token !== undefined) {
        throw new DomainError(
          'url_token_transport_prohibited',
          'Tracking token in URL query parameter is prohibited. Pass token in x-tracking-token or Authorization Bearer header.',
          400,
        );
      }

      const { id: rawOrderId } = request.params;
      const orderId = decodeURIComponent(rawOrderId || '').trim();

      // Security defense: Sequential daily numbers (e.g. #005 or 005) cannot authenticate order tracking
      if (orderId.startsWith('#') || /^\d+$/.test(orderId)) {
        throw new DomainError(
          'invalid_order_id_format',
          'Sequential order numbers cannot be used for tracking. Please enter the full Order ID capability token (e.g. ord-...).',
          400,
        );
      }

      const normalizedOrderId = orderId.startsWith('ord-') ? orderId.slice(4) : orderId;
      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (!uuidRegex.test(normalizedOrderId)) {
        throw new DomainError(
          'invalid_order_id_format',
          'Invalid Order ID format. Expected a valid capability UUID.',
          400,
        );
      }

      const authHeader = request.headers.authorization;
      let trackingToken = request.headers['x-tracking-token'] as string | undefined;
      if (!trackingToken && authHeader && authHeader.startsWith('Bearer ')) {
        trackingToken = authHeader.slice(7).trim();
      }

      const cookieMatch = request.headers.cookie?.match(/asso_guest_session=([^;]+)/);
      const guestToken = cookieMatch?.[1] ? decodeURIComponent(cookieMatch[1]).trim() : undefined;

      if (!guestToken && !trackingToken) {
        throw new DomainError(
          'invalid_tracking_token',
          'Authorization required: provide a valid x-tracking-token header, Authorization Bearer token, or guest session cookie.',
          401,
        );
      }

      const runOrderLookup = async (executor: any, sessionGuestId?: string) => {
        const cinemaColRes: any = await executor.execute(sql`
          SELECT COUNT(*)::int AS cnt
          FROM pg_attribute
          WHERE attrelid = 'orders'::regclass
            AND attname IN ('screen_id', 'screen_label', 'seat_number', 'fulfillment_mode')
            AND NOT attisdropped
        `);
        const hasCinemaCols = Number((cinemaColRes.rows || cinemaColRes)[0]?.cnt ?? 0) === 4;

        const delColRes: any = await executor.execute(sql`
          SELECT COUNT(*)::int AS cnt
          FROM pg_attribute
          WHERE attrelid = 'orders'::regclass
            AND attname = 'delivered_at'
            AND NOT attisdropped
        `);
        const hasDeliveredAtCol = Number((delColRes.rows || delColRes)[0]?.cnt ?? 0) === 1;

        // Query order directly by UUID
        const orderRes: any = await executor.execute(sql`
          SELECT 
            o."id",
            o."tenant_id",
            o."outlet_id",
            o."context_id",
            o."session_id",
            o."bill_id",
            o."guest_session_id",
            ${hasCinemaCols ? sql`o."screen_id", o."screen_label", o."seat_number", o."fulfillment_mode",` : sql``}
            ${hasDeliveredAtCol ? sql`o."delivered_at",` : sql``}
            o."status",
            o."daily_order_number",
            o."subtotal_paise",
            o."tax_paise",
            o."total_paise",
            o."customer_notes",
            o."tracking_token",
            o."expires_at",
            o."hold_until",
            o."needs_manager_resolution",
            o."created_at"
          FROM "orders" o
          WHERE o."id" = ${normalizedOrderId}::uuid
          LIMIT 1
        `);

        const orderRows = orderRes.rows || orderRes;
        if (!orderRows || orderRows.length === 0) {
          throw new DomainError('order_not_found', 'Order not found', 404);
        }

        const order = orderRows[0];

        // Capability / guest-session ownership check: never accept ordinary order UUID as tracking credential
        if (trackingToken) {
          if (!order.tracking_token || trackingToken !== order.tracking_token) {
            throw new DomainError('invalid_tracking_token', 'Invalid tracking token for this order', 401);
          }
        } else if (!sessionGuestId || order.guest_session_id !== sessionGuestId) {
          throw new DomainError('invalid_tracking_token', 'Order does not belong to this guest session', 401);
        }

        // Query snapshot order lines (include modifier snapshot columns when Migration 0030 exists)
        const modColRes: any = await executor.execute(sql`
          SELECT COUNT(*)::int AS cnt
          FROM information_schema.columns
          WHERE table_schema = current_schema()
            AND table_name = 'order_lines'
            AND column_name IN ('modifier_subtotal_paise', 'modifier_selection_snapshot')
        `);
        const hasModCols = Number(((modColRes.rows || modColRes)[0]?.cnt) ?? 0) === 2;
        const linesRes: any = hasModCols
          ? await executor.execute(sql`
              SELECT 
                ol."menu_item_id" as "item_id",
                ol."snapshot_item_name" as "name",
                ol."snapshot_base_price_paise" as "base_price_paise",
                ol."quantity",
                ol."modifier_subtotal_paise",
                ol."line_subtotal_paise",
                ol."tax_paise",
                ol."notes",
                ol."modifier_selection_snapshot"
              FROM "order_lines" ol
              WHERE ol."order_id" = ${normalizedOrderId}::uuid
              ORDER BY ol."created_at" ASC
            `)
          : await executor.execute(sql`
              SELECT 
                ol."menu_item_id" as "item_id",
                ol."snapshot_item_name" as "name",
                ol."snapshot_base_price_paise" as "base_price_paise",
                ol."quantity",
                ol."line_subtotal_paise",
                ol."tax_paise",
                ol."notes"
              FROM "order_lines" ol
              WHERE ol."order_id" = ${normalizedOrderId}::uuid
              ORDER BY ol."created_at" ASC
            `);
        const lineRows = linesRes.rows || linesRes;

        let kitchenHandoverCompleted = false;
        let projectedStatus = order.status;
        const ktRegRes: any = await executor.execute(sql`SELECT to_regclass('kitchen_tickets') AS reg`);
        if (Boolean((ktRegRes.rows || ktRegRes)[0]?.reg)) {
          const ktAggRes: any = await executor.execute(sql`
            SELECT
              COUNT(*)::int AS total_tickets,
              COUNT(*) FILTER (WHERE "status" = 'HandedOver')::int AS handed_over_tickets,
              COUNT(*) FILTER (WHERE "status" NOT IN ('HandedOver', 'Cancelled'))::int AS pending_tickets,
              COUNT(*) FILTER (WHERE "status" IN ('Preparing', 'Ready', 'HandedOver'))::int AS started_tickets,
              COUNT(*) FILTER (WHERE "status" IN ('Ready', 'HandedOver'))::int AS ready_tickets,
              COUNT(*) FILTER (WHERE "status" <> 'Cancelled')::int AS active_tickets
            FROM "kitchen_tickets"
            WHERE "tenant_id" = ${order.tenant_id}::uuid
              AND "order_id" = ${normalizedOrderId}::uuid
          `);
          const ktAgg = (ktAggRes.rows || ktAggRes)[0];
          const totalTickets = Number(ktAgg?.total_tickets ?? 0);
          const handedOverTickets = Number(ktAgg?.handed_over_tickets ?? 0);
          const pendingTickets = Number(ktAgg?.pending_tickets ?? 0);
          kitchenHandoverCompleted =
            totalTickets > 0 && handedOverTickets > 0 && pendingTickets === 0;

          if (order.status === 'Released' && !kitchenHandoverCompleted && totalTickets > 0) {
            const ktiRegRes: any = await executor.execute(sql`SELECT to_regclass('kitchen_ticket_items') AS reg`);
            if (Boolean((ktiRegRes.rows || ktiRegRes)[0]?.reg)) {
              const ktiAggRes: any = await executor.execute(sql`
                SELECT
                  COUNT(*) FILTER (WHERE kt."status" <> 'Cancelled' AND kti."status" <> 'Cancelled' AND kti."ordered_quantity" > 0)::int AS active_items,
                  COUNT(*) FILTER (WHERE kt."status" <> 'Cancelled' AND kti."status" <> 'Cancelled' AND kti."ordered_quantity" > 0 AND kti."status" IN ('Preparing', 'Ready', 'HandedOver'))::int AS started_items,
                  COUNT(*) FILTER (WHERE kt."status" <> 'Cancelled' AND kti."status" <> 'Cancelled' AND kti."ordered_quantity" > 0 AND kti."status" IN ('Ready', 'HandedOver'))::int AS ready_items
                FROM "kitchen_ticket_items" kti
                JOIN "kitchen_tickets" kt
                  ON kt."tenant_id" = kti."tenant_id"
                 AND kt."id" = kti."ticket_id"
                WHERE kt."tenant_id" = ${order.tenant_id}::uuid
                  AND kt."order_id" = ${normalizedOrderId}::uuid
              `);
              const ktiAgg = (ktiAggRes.rows || ktiAggRes)[0];
              const activeItems = Number(ktiAgg?.active_items ?? 0);
              const startedItems = Number(ktiAgg?.started_items ?? 0);
              const readyItems = Number(ktiAgg?.ready_items ?? 0);

              if (activeItems > 0 && readyItems === activeItems) {
                projectedStatus = 'Ready';
              } else if (startedItems > 0) {
                projectedStatus = 'Preparing';
              }
            } else {
              const activeTickets = Number(ktAgg?.active_tickets ?? 0);
              const startedTickets = Number(ktAgg?.started_tickets ?? 0);
              const readyTickets = Number(ktAgg?.ready_tickets ?? 0);
              if (activeTickets > 0 && readyTickets === activeTickets) {
                projectedStatus = 'Ready';
              } else if (startedTickets > 0) {
                projectedStatus = 'Preparing';
              }
            }
          }
        }

        return { order, lineRows, kitchenHandoverCompleted, projectedStatus };
      };

      const { order, lineRows, kitchenHandoverCompleted, projectedStatus } =
        !trackingToken && guestToken
          ? await withGuestSessionTransaction(fastify.db, guestToken, async (tx, session) =>
              await runOrderLookup(tx, session.id),
            )
          : await runOrderLookup(fastify.db);

      reply.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      reply.header('Referrer-Policy', 'no-referrer');

      return reply.status(200).send({
        order: {
          id: order.id,
          tenant_id: order.tenant_id,
          outlet_id: order.outlet_id,
          status: projectedStatus,
          daily_order_number:
            order.daily_order_number != null
              ? `#${String(order.daily_order_number).padStart(3, '0')}`
              : null,
          bill_id: order.bill_id,
          session_id: order.session_id,
          subtotal_paise: Number(order.subtotal_paise),
          tax_paise: Number(order.tax_paise || 0),
          tax_breakdown: {
            cgst_paise: 0,
            sgst_paise: 0,
          },
          total_paise: Number(order.total_paise),
          currency: 'INR',
          items: (lineRows || []).map((l: any) => ({
            item_id: l.item_id,
            name: l.name,
            base_price_paise: Number(l.base_price_paise),
            quantity: Number(l.quantity),
            modifier_subtotal_paise: Number(l.modifier_subtotal_paise ?? 0),
            line_subtotal_paise: Number(l.line_subtotal_paise),
            tax_paise: Number(l.tax_paise || 0),
            notes: l.notes || null,
            modifiers_snapshot: Array.isArray(l.modifier_selection_snapshot)
              ? l.modifier_selection_snapshot
              : typeof l.modifier_selection_snapshot === 'string'
                ? JSON.parse(l.modifier_selection_snapshot)
                : [],
          })),
          customer_notes: order.customer_notes,
          screen_id: order.screen_id ?? null,
          screen_label: order.screen_label ?? null,
          seat_number: order.seat_number ?? null,
          fulfillment_mode: order.fulfillment_mode ?? null,
          kitchen_handover_completed: kitchenHandoverCompleted,
          delivered_at: order.delivered_at ? new Date(order.delivered_at).toISOString() : null,
          created_at: new Date(order.created_at).toISOString(),
        },
      });
    },
  );

  /**
   * GET /customer/v1/orders/:id/hold-status
   * Reads authoritative order hold timer, expiry, and payment state using database time.
   * Enforces tracking_token verification strictly via HTTP headers to prevent URL leakage (QA-2E.4B-REFUND-WEBHOOK-FINAL §4).
   */
  fastify.get(
    '/orders/:id/hold-status',
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Querystring: {
          tenant_id: string;
          outlet_id: string;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const { id: orderId } = request.params;
      const { tenant_id, outlet_id } = request.query || {};

      if (!tenant_id || !outlet_id) {
        throw new DomainError('missing_query_params', 'tenant_id and outlet_id query parameters are required', 400);
      }

      // Security defense: Reject tracking tokens in URL query string to prevent leakage in logs, browser history, and referrers
      const rawHoldQuery = (request.query as Record<string, unknown>) || {};
      if (rawHoldQuery.tracking_token !== undefined || rawHoldQuery.token !== undefined) {
        throw new DomainError(
          'url_token_transport_prohibited',
          'Tracking token in URL query parameter is prohibited to prevent credential leakage in access logs and referrer headers. Pass token in x-tracking-token or Authorization Bearer header.',
          400,
        );
      }

      const authHeader = request.headers.authorization;
      let trackingToken = request.headers['x-tracking-token'] as string | undefined;
      if (!trackingToken && authHeader && authHeader.startsWith('Bearer ')) {
        trackingToken = authHeader.slice(7).trim();
      }

      if (!trackingToken || typeof trackingToken !== 'string' || trackingToken.trim() === '') {
        throw new DomainError(
          'missing_tracking_token',
          'A tracking_token header (x-tracking-token) or Authorization Bearer header is required to access order hold status',
          401,
        );
      }

      const statusRes = await fastify.withTenantTransaction(tenant_id, async (tx: any) => {
        const orderRes: any = await tx.execute(sql`
          SELECT 
            o."id",
            o."status",
            o."subtotal_paise",
            o."tax_paise",
            o."total_paise",
            o."expires_at",
            o."hold_until",
            o."hold_extension_count",
            o."needs_manager_resolution",
            o."tracking_token",
            o."created_at",
            clock_timestamp() AS "db_now",
            COALESCE(SUM(cap."amount_paise"), 0) AS "total_received_paise"
          FROM "orders" o
          LEFT JOIN "order_payment_captures" cap
            ON cap."tenant_id" = o."tenant_id" AND cap."outlet_id" = o."outlet_id" AND cap."order_id" = o."id"
          WHERE o."id" = ${orderId}::uuid
            AND o."tenant_id" = ${tenant_id}::uuid
            AND o."outlet_id" = ${outlet_id}::uuid
          GROUP BY o."id"
        `);
        const rows = orderRes.rows || orderRes;
        if (!rows || rows.length === 0) {
          throw new DomainError('order_not_found', 'Order not found', 404);
        }
        return rows[0];
      });

      if (statusRes.tracking_token !== trackingToken) {
        throw new DomainError('invalid_tracking_token', 'Invalid tracking token for this order', 401);
      }

      const dbNow = new Date(statusRes.db_now);
      // Q-020 Option 1: Effective expiry is COALESCE(hold_until, expires_at)
      const effectiveExpiry = statusRes.hold_until
        ? new Date(statusRes.hold_until)
        : new Date(statusRes.expires_at);
      const isAwaitingPayment = statusRes.status === 'AwaitingPayment';
      const needsManagerResolution = Boolean(statusRes.needs_manager_resolution);
      const rawRemainingSeconds = Math.max(0, Math.floor((effectiveExpiry.getTime() - dbNow.getTime()) / 1000));
      const remainingSeconds = isAwaitingPayment ? rawRemainingSeconds : 0;
      const isHoldActive = Boolean(statusRes.hold_until && remainingSeconds > 0 && isAwaitingPayment);
      // DEC-063: Expiry is suspended when partial payment triggers manager resolution
      const isExpired = !needsManagerResolution && remainingSeconds === 0 && isAwaitingPayment;

      reply.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      reply.header('Referrer-Policy', 'no-referrer');

      return reply.status(200).send({
        order_id: statusRes.id,
        status: statusRes.status,
        subtotal_paise: Number(statusRes.subtotal_paise),
        tax_paise: Number(statusRes.tax_paise),
        total_paise: Number(statusRes.total_paise),
        total_received_paise: Number(statusRes.total_received_paise),
        remaining_balance_paise: Math.max(0, Number(statusRes.total_paise) - Number(statusRes.total_received_paise)),
        expires_at: new Date(statusRes.expires_at).toISOString(),
        hold_until: statusRes.hold_until ? new Date(statusRes.hold_until).toISOString() : null,
        hold_extension_count: Number(statusRes.hold_extension_count),
        needs_manager_resolution: needsManagerResolution,
        db_now: dbNow.toISOString(),
        remaining_seconds: remainingSeconds,
        is_hold_active: isHoldActive,
        is_expired: isExpired,
      });
    },
  );

  /**
   * POST /customer/v1/payments/callback
   * Authenticated payment provider webhook callback for captured money.
   * Enforces HMAC-SHA256 signature verification over raw request body (DEF-2E.4B-04).
   */
  fastify.post(
    '/payments/callback',
    async (
      request: FastifyRequest<{
        Body: {
          tenant_id: string;
          outlet_id: string;
          order_id: string;
          provider_intent_id: string;
          provider_capture_id: string;
          provider_reference?: string | null;
          amount_paise: number;
          currency?: string;
          payment_method: 'UPI' | 'Card' | 'Cash';
        };
      }>,
      reply: FastifyReply,
    ) => {
      // DEF-2E.4B-04: HMAC signature verification over raw body bytes
      verifyProviderWebhookSignature(request.headers, request.body, (request as any).rawBody);

      const idempotencyKey = (request.headers['idempotency-key'] ||
        request.headers['x-idempotency-key']) as string | undefined;

      if (!idempotencyKey) {
        throw new DomainError('idempotency_key_required', 'An Idempotency-Key header is required', 400);
      }

      const {
        tenant_id,
        outlet_id,
        order_id,
        provider_intent_id,
        provider_capture_id,
        provider_reference,
        amount_paise,
        currency,
        payment_method,
      } = request.body || {};

      if (!tenant_id || !outlet_id || !order_id || !provider_intent_id || !provider_capture_id) {
        throw new DomainError('missing_required_fields', 'tenant_id, outlet_id, order_id, provider_intent_id, and provider_capture_id are required', 400);
      }

      const result = await fastify.withTenantTransaction(tenant_id, async (tx: any) => {
        return await processProviderPaymentCallbackOperation(tx, {
          tenantId: tenant_id,
          outletId: outlet_id,
          orderId: order_id,
          providerIntentId: provider_intent_id,
          providerCaptureId: provider_capture_id,
          providerReference: provider_reference ?? null,
          amountPaise: amount_paise,
          currency,
          paymentMethod: payment_method || 'UPI',
          idempotencyKey,
        });
      });

      return reply.status(200).send(result);
    },
  );

  /**
   * POST /customer/v1/payments/refund-callback
   * Authenticated payment provider webhook callback for asynchronous refund confirmation or failure.
   * Enforces HMAC-SHA256 signature verification over raw request body.
   */
  fastify.post(
    '/payments/refund-callback',
    async (
      request: FastifyRequest<{
        Body: {
          tenant_id: string;
          outlet_id: string;
          order_id: string;
          provider_refund_id: string;
          status: 'Confirmed' | 'Failed';
          error_message?: string;
        };
      }>,
      reply: FastifyReply,
    ) => {
      verifyProviderWebhookSignature(request.headers, request.body, (request as any).rawBody);

      const idempotencyKey = (request.headers['idempotency-key'] ||
        request.headers['x-idempotency-key']) as string | undefined;

      const {
        tenant_id,
        outlet_id,
        order_id,
        provider_refund_id,
        status,
        error_message,
      } = request.body || {};

      if (!tenant_id || !outlet_id || !order_id || !provider_refund_id || !status) {
        throw new DomainError('missing_required_fields', 'tenant_id, outlet_id, order_id, provider_refund_id, and status are required', 400);
      }

      if (status !== 'Confirmed' && status !== 'Failed') {
        throw new DomainError('invalid_refund_status', 'status must be either Confirmed or Failed', 400);
      }

      const result = await fastify.withTenantTransaction(tenant_id, async (tx: any) => {
        return await processProviderRefundCallbackOperation(tx, {
          tenantId: tenant_id,
          outletId: outlet_id,
          orderId: order_id,
          providerRefundId: provider_refund_id,
          status,
          errorMessage: error_message,
          idempotencyKey,
        });
      });

      return reply.status(200).send(result);
    },
  );
};

export default customerRoutes;
