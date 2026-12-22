import type { FastifyPluginAsync, FastifyRequest, FastifyReply } from 'fastify';
import { sql } from 'drizzle-orm';
import crypto from 'node:crypto';
import { resolveQrContext } from '../../domain/qr-resolver.ts';
import { getPublishedMenuForOutlet } from '../../domain/menu-service.ts';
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

      // Session Reuse / Repeated scan handling (DECISION Q-SP11A)
      const candidateToken = extractGuestSessionToken(request);
      const guestSession = await reuseOrCreateGuestSessionTransaction(
        fastify.db,
        {
          tenantId: resolved.business.id,
          outletId: resolved.outlet.id,
          contextId: resolved.serviceContext.id,
          contextGeneration: (resolved.serviceContext as any).contextGeneration || 1,
        },
        candidateToken,
      );

      // HttpOnly Cookie Transport (DECISION Q-SP11A)
      reply.header(
        'Set-Cookie',
        `asso_guest_session=${guestSession.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=7200${process.env.NODE_ENV === 'production' ? '; Secure' : ''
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
      const menu = await withGuestSessionTransaction(fastify.db, guestToken, async (tx, session) => {
        return await getPublishedMenuForOutlet(tx, session.tenantId, session.outletId);
      });

      return reply.status(200).send({
        outlet_id: menu.outletId,
        currency: menu.currency,
        tax_enabled: menu.taxEnabled,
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
  fastify.post('/orders', async (request: FastifyRequest, reply: FastifyReply) => {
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
      if (!tenant_id || !outlet_id || !context_id) {
        throw new DomainError('missing_required_fields', 'tenant_id, outlet_id, and context_id are required', 400);
      }

      const result = await fastify.withTenantTransaction(tenant_id, async (tx: any) => {
        return await submitPayFirstOrderOperation(tx, {
          tenantId: tenant_id,
          outletId: outlet_id,
          contextId: context_id,
          guestSessionId: guest_session_id ?? null,
          customerNotes: customer_notes ?? null,
          items: (items || []).map((i) => ({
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

      const { result, dbNow } = await fastify.withTenantTransaction(tenant_id, async (tx: any) => {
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
      });

      const holdUntilMs = new Date(result.holdUntil).getTime();
      const remainingSeconds = Math.max(0, Math.floor((holdUntilMs - dbNow.getTime()) / 1000));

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
      if ((request.query as any)?.tracking_token) {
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

      // Query order directly by UUID
      const orderRes: any = await fastify.db.execute(sql`
        SELECT 
          o."id",
          o."tenant_id",
          o."outlet_id",
          o."context_id",
          o."session_id",
          o."bill_id",
          o."guest_session_id",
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

      // Optional tracking token header validation (if explicitly provided)
      if (
        trackingToken &&
        trackingToken !== order.tracking_token &&
        trackingToken !== order.id &&
        trackingToken !== orderId
      ) {
        throw new DomainError('invalid_tracking_token', 'Invalid tracking token for this order', 401);
      }

      // Query snapshot order lines (include modifier snapshot columns when Migration 0030 exists)
      const modColRes: any = await fastify.db.execute(sql`
        SELECT COUNT(*)::int AS cnt
        FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'order_lines'
          AND column_name IN ('modifier_subtotal_paise', 'modifier_selection_snapshot')
      `);
      const hasModCols = Number(((modColRes.rows || modColRes)[0]?.cnt) ?? 0) === 2;
      const linesRes: any = hasModCols
        ? await fastify.db.execute(sql`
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
        : await fastify.db.execute(sql`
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

      return reply.status(200).send({
        order: {
          id: order.id,
          status: order.status,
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
          tracking_token: order.tracking_token,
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
      if ((request.query as any)?.tracking_token) {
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
