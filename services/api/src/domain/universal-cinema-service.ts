import { sql } from 'drizzle-orm';
import {
  reuseOrCreateGuestSessionTransaction,
  type AnyDrizzleDb,
} from '../../../../packages/db/src/infra/transaction-context.ts';
import { DomainError } from '../plugins/error-handler.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SEAT_NUMBER_REGEX = /^[A-Z]{1,3}-?[0-9]{1,3}$/;
const SHARED_CINEMA_CONTEXT_LABEL = 'Universal Cinema';

export interface PublicUniversalCinemaScreen {
  id: string;
  screenCode: string;
  screenLabel: string;
}

export interface PublicUniversalCinemaOutlet {
  tenantId: string;
  tenantName: string;
  outletId: string;
  outletName: string;
  currency: string;
  screens: PublicUniversalCinemaScreen[];
}

export interface CreateUniversalCinemaSessionInput {
  tenantId: string;
  outletId: string;
  screenId: string;
  seatNumber: string;
  candidateToken?: string | undefined;
}

export interface UniversalCinemaSessionResult {
  token: string;
  reused: boolean;
  businessId: string;
  tenantName: string;
  outletId: string;
  outletName: string;
  currency: string;
  serviceContextId: string;
  contextGeneration: number;
  contextType: string;
  usesTableSession: boolean;
  screenId: string;
  screenCode: string;
  screenLabel: string;
  seatNumber: string;
  fulfillmentMode: 'SeatDelivery';
}

/**
 * Normalizes and strictly validates a cinema seat identifier.
 * Accepted examples: A5, B12, AA-104 (max 10 chars after normalization).
 */
export function normalizeAndValidateSeatNumber(rawSeat: unknown): string {
  if (typeof rawSeat !== 'string') {
    throw new DomainError(
      'invalid_seat_number',
      'Seat number is required and must be a string (e.g. A5, B-12).',
      400,
    );
  }
  const normalized = rawSeat.trim().toUpperCase();
  if (
    normalized.length === 0 ||
    normalized.length > 10 ||
    !SEAT_NUMBER_REGEX.test(normalized)
  ) {
    throw new DomainError(
      'invalid_seat_number',
      'Invalid seat number format. Use 1-3 letters followed by 1-3 digits (e.g. A5, B-12).',
      400,
    );
  }
  return normalized;
}

/**
 * Lists active cinema outlets opted into universal QR ordering along with their active screens.
 */
export async function listPublicUniversalCinemas(
  db: AnyDrizzleDb,
): Promise<PublicUniversalCinemaOutlet[]> {
  return await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.universal_cinema_discovery', 'true', true)`);

    const outletsRes: any = await tx.execute(sql`
      SELECT
        t."id" AS "tenant_id",
        t."name" AS "tenant_name",
        o."id" AS "outlet_id",
        o."name" AS "outlet_name",
        o."currency" AS "currency"
      FROM "outlets" o
      JOIN "tenants" t ON t."id" = o."tenant_id"
      WHERE t."status" = 'Active'
        AND o."is_active" = true
        AND o."universal_cinema_enabled" = true
      ORDER BY t."name" ASC, o."name" ASC
    `);
    const outletRows = outletsRes.rows || outletsRes;
    if (!outletRows || outletRows.length === 0) {
      return [];
    }

    const screensRes: any = await tx.execute(sql`
      SELECT
        cs."id",
        cs."tenant_id",
        cs."outlet_id",
        cs."screen_code",
        cs."screen_label"
      FROM "cinema_screens" cs
      JOIN "outlets" o ON o."tenant_id" = cs."tenant_id" AND o."id" = cs."outlet_id"
      JOIN "tenants" t ON t."id" = o."tenant_id"
      WHERE t."status" = 'Active'
        AND o."is_active" = true
        AND o."universal_cinema_enabled" = true
        AND cs."is_active" = true
      ORDER BY cs."screen_label" ASC, cs."screen_code" ASC
    `);
    const screenRows = screensRes.rows || screensRes;

    const screensByOutlet = new Map<string, PublicUniversalCinemaScreen[]>();
    for (const row of screenRows || []) {
      const key = `${row.tenant_id}:${row.outlet_id}`;
      const list = screensByOutlet.get(key) || [];
      list.push({
        id: row.id,
        screenCode: row.screen_code,
        screenLabel: row.screen_label,
      });
      screensByOutlet.set(key, list);
    }

    return outletRows
      .map((o: any) => ({
        tenantId: o.tenant_id,
        tenantName: o.tenant_name,
        outletId: o.outlet_id,
        outletName: o.outlet_name,
        currency: o.currency,
        screens: screensByOutlet.get(`${o.tenant_id}:${o.outlet_id}`) || [],
      }))
      .filter((o: PublicUniversalCinemaOutlet) => o.screens.length > 0);
  });
}

/**
 * Validates a customer's selected cinema destination (tenant, outlet, screen, seat),
 * resolves/creates the outlet's shared non-table cinema service context, and issues
 * a destination-bound guest session.
 */
export async function createUniversalCinemaSession(
  db: AnyDrizzleDb,
  input: CreateUniversalCinemaSessionInput,
): Promise<UniversalCinemaSessionResult> {
  const { tenantId, outletId, screenId, seatNumber: rawSeat, candidateToken } = input;

  if (
    !tenantId ||
    !outletId ||
    !screenId ||
    !UUID_REGEX.test(tenantId) ||
    !UUID_REGEX.test(outletId) ||
    !UUID_REGEX.test(screenId)
  ) {
    throw new DomainError(
      'invalid_cinema_destination',
      'Valid tenant_id, outlet_id, and screen_id UUIDs are required.',
      400,
    );
  }

  const seatNumber = normalizeAndValidateSeatNumber(rawSeat);

  // Step 1: Validate active tenant, opted-in active outlet, and active screen belonging to that outlet
  const destination = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.universal_cinema_discovery', 'true', true)`);

    const destRes: any = await tx.execute(sql`
      SELECT
        t."id" AS "tenant_id",
        t."name" AS "tenant_name",
        o."id" AS "outlet_id",
        o."name" AS "outlet_name",
        o."currency" AS "currency",
        cs."id" AS "screen_id",
        cs."screen_code" AS "screen_code",
        cs."screen_label" AS "screen_label"
      FROM "cinema_screens" cs
      JOIN "outlets" o ON o."tenant_id" = cs."tenant_id" AND o."id" = cs."outlet_id"
      JOIN "tenants" t ON t."id" = o."tenant_id"
      WHERE t."id" = ${tenantId}::uuid
        AND t."status" = 'Active'
        AND o."id" = ${outletId}::uuid
        AND o."is_active" = true
        AND o."universal_cinema_enabled" = true
        AND cs."id" = ${screenId}::uuid
        AND cs."is_active" = true
      LIMIT 1
    `);
    const rows = destRes.rows || destRes;
    return rows && rows.length > 0 ? rows[0] : null;
  });

  if (!destination) {
    throw new DomainError(
      'universal_cinema_destination_unavailable',
      'Selected cinema location or screen is unavailable or inactive.',
      404,
    );
  }

  // Step 2: Concurrency-safe lookup or creation of the shared cinema service context
  const serviceContext = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`);

    await tx.execute(sql`
      INSERT INTO "service_contexts" (
        "tenant_id", "outlet_id", "label", "context_type", "uses_table_session", "is_active"
      ) VALUES (
        ${tenantId}::uuid,
        ${outletId}::uuid,
        ${SHARED_CINEMA_CONTEXT_LABEL},
        'Takeaway',
        false,
        true
      )
      ON CONFLICT ("tenant_id", "outlet_id", lower(trim("label"))) DO NOTHING
    `);

    const scRes: any = await tx.execute(sql`
      SELECT
        "id",
        "label",
        "context_type",
        "uses_table_session",
        "context_generation",
        "is_active"
      FROM "service_contexts"
      WHERE "tenant_id" = ${tenantId}::uuid
        AND "outlet_id" = ${outletId}::uuid
        AND lower(trim("label")) = lower(trim(${SHARED_CINEMA_CONTEXT_LABEL}))
      LIMIT 1
    `);
    const scRows = scRes.rows || scRes;
    return scRows && scRows.length > 0 ? scRows[0] : null;
  });

  if (!serviceContext || !serviceContext.is_active) {
    throw new DomainError(
      'service_context_inactive',
      'Cinema ordering service context is currently inactive.',
      404,
    );
  }

  // Step 3: Create or reuse destination-bound guest session
  const sessionResult = await reuseOrCreateGuestSessionTransaction(
    db,
    {
      tenantId,
      outletId,
      contextId: serviceContext.id,
      contextGeneration: Number(serviceContext.context_generation),
      screenId: destination.screen_id,
      screenLabel: destination.screen_label,
      seatNumber,
      fulfillmentMode: 'SeatDelivery',
    },
    candidateToken,
  );

  return {
    token: sessionResult.token,
    reused: Boolean(sessionResult.reused),
    businessId: destination.tenant_id,
    tenantName: destination.tenant_name,
    outletId: destination.outlet_id,
    outletName: destination.outlet_name,
    currency: destination.currency,
    serviceContextId: serviceContext.id,
    contextGeneration: Number(serviceContext.context_generation),
    contextType: serviceContext.context_type,
    usesTableSession: Boolean(serviceContext.uses_table_session),
    screenId: destination.screen_id,
    screenCode: destination.screen_code,
    screenLabel: destination.screen_label,
    seatNumber,
    fulfillmentMode: 'SeatDelivery',
  };
}
