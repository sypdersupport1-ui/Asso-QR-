import { sql } from 'drizzle-orm';
import {
  withQrBootstrapTransaction,
  type AnyDrizzleDb,
  type QrBootstrapResult,
} from '../../../../packages/db/src/infra/transaction-context.ts';
import { DomainError } from '../plugins/error-handler.ts';
import type { ResolvedQrContext } from './types.ts';

/**
 * ASSO QR ORDER — QR Context Resolver
 *
 * Implements the minimal safe database-level QR resolution operation:
 * 1. Executes via `withQrBootstrapTransaction` (anonymous bootstrap with RLS).
 * 2. Matches exact opaque token where `is_revoked = false`.
 * 3. Binds verified `app.current_tenant_id` within the SAME transaction.
 * 4. Resolves business name, outlet details (including tax_enabled toggle), and service context.
 * 5. Queries whether an active open table session already exists for the context (does NOT create one).
 * 6. Never creates a table session, bill, or order.
 * 7. SP-11 Policy Gate: Guest session token issuance (lifetime & transport) is pending Product Owner
 *    approval and is NOT invented here.
 */
export async function resolveQrContext(
  db: AnyDrizzleDb,
  opaqueToken: string,
): Promise<ResolvedQrContext> {
  if (!opaqueToken || typeof opaqueToken !== 'string' || opaqueToken.trim() === '') {
    throw new DomainError('qr_token_invalid', 'A valid opaque QR token is required', 400);
  }

  const { context, result } = await withQrBootstrapTransaction(
    db,
    opaqueToken,
    async (tx, qrMeta: QrBootstrapResult) => {
      // At this point, app.current_tenant_id is verified and bound to the transaction!
      // Fetch business and outlet metadata
      const outletRes: any = await tx.execute(sql`
        SELECT 
          o."id" as outlet_id,
          o."name" as outlet_name,
          o."currency" as outlet_currency,
          o."tax_enabled" as outlet_tax_enabled,
          t."id" as tenant_id,
          t."name" as business_name
        FROM "outlets" o
        JOIN "tenants" t ON t."id" = o."tenant_id"
        WHERE o."id" = ${qrMeta.outletId}::uuid
          AND o."tenant_id" = ${qrMeta.tenantId}::uuid
          AND o."is_active" = true
        LIMIT 1
      `);

      const outletRows = outletRes.rows || outletRes;
      if (!outletRows || outletRows.length === 0) {
        throw new DomainError(
          'outlet_inactive',
          'The outlet associated with this QR code is inactive',
          404,
        );
      }
      const outletRow = outletRows[0];

      // Fetch service context metadata
      const contextRes: any = await tx.execute(sql`
        SELECT 
          "id",
          "label",
          "context_type",
          "context_generation",
          "is_active"
        FROM "service_contexts"
        WHERE "id" = ${qrMeta.contextId}::uuid
          AND "outlet_id" = ${qrMeta.outletId}::uuid
          AND "tenant_id" = ${qrMeta.tenantId}::uuid
        LIMIT 1
      `);

      const contextRows = contextRes.rows || contextRes;
      if (!contextRows || contextRows.length === 0 || !contextRows[0].is_active) {
        throw new DomainError(
          'service_context_inactive',
          'This service station or table is currently inactive',
          404,
        );
      }
      const scRow = contextRows[0];
      const contextGeneration = Number(scRow.context_generation);
      if (!Number.isInteger(contextGeneration) || contextGeneration <= 0) {
        throw new DomainError(
          'invalid_context_generation',
          'Service context has an invalid generation',
          500,
        );
      }

      // Check if an active open session exists (READ-ONLY inspection; strictly no session creation!)
      const sessionRes: any = await tx.execute(sql`
        SELECT "id", "context_id", "status"
        FROM "table_sessions"
        WHERE "tenant_id" = ${qrMeta.tenantId}::uuid
          AND "outlet_id" = ${qrMeta.outletId}::uuid
          AND "context_id" = ${qrMeta.contextId}::uuid
          AND "status" = 'Open'
        LIMIT 1
      `);
      const sessionRows = sessionRes.rows || sessionRes;
      const activeSession =
        sessionRows && sessionRows.length > 0
          ? {
              id: sessionRows[0].id,
              contextId: sessionRows[0].context_id,
              status: sessionRows[0].status,
            }
          : null;

      return {
        qrId: qrMeta.id,
        token: opaqueToken,
        business: {
          id: outletRow.tenant_id,
          name: outletRow.business_name,
        },
        outlet: {
          id: outletRow.outlet_id,
          name: outletRow.outlet_name,
          currency: outletRow.outlet_currency,
          taxEnabled: outletRow.outlet_tax_enabled,
        },
        serviceContext: {
          id: scRow.id,
          label: scRow.label,
          type: scRow.context_type as 'DineIn' | 'Counter' | 'Takeaway',
          contextGeneration,
        },
        activeSession,
      };
    },
  );

  if (!context || !result) {
    throw new DomainError('qr_token_not_found', 'QR token not found or has been revoked', 404);
  }

  return result;
}
