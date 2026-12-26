/**
 * services/api/src/domain/admin-service.ts
 *
 * ASSO QR ORDER — Business, Menu, Staff & Policy Administration Domain Service
 * Authority: PO-DIR-ASSO-WORKSTREAM-1A-IMPLEMENTATION-01
 * Requirements: ADM-001, ADM-002, ADM-005, ADM-009, AGENTS.md §2.2
 *
 * INVARIANTS:
 * 1. Server-Authoritative: Every mutation executes within an established tenant transaction (`tx`).
 * 2. Tenant Isolation: Every query enforces tenantId matching app.current_tenant_id under PostgreSQL RLS.
 * 3. Monetary Integrity: Base prices and thresholds stored and computed strictly as integer paise.
 * 4. Auditability: Sensitive changes are recorded atomically in role_audit_logs or approval_audit_trail.
 * 5. Least-Privilege RBAC: Staff role assignment enforces SP-18 delegation rules and anti-self-grant.
 */

import { sql } from 'drizzle-orm';
import { DomainError } from '../plugins/error-handler.ts';
import { assertAuthorized, assignStaffRole, hasBusinessOwnerAuthority } from './rbac-service.ts';
import type { StaffPrincipal } from '../../../../packages/db/src/infra/transaction-context.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validateUuid(val: string, fieldName: string): void {
  if (!val || typeof val !== 'string' || !UUID_REGEX.test(val)) {
    throw new DomainError('invalid_parameter', `${fieldName} must be a valid UUID`, 400);
  }
}

function getActorUserId(principal: StaffPrincipal): string {
  const id = principal.userId || (principal as any).staffUserId;
  if (!id || typeof id !== 'string' || !UUID_REGEX.test(id)) {
    throw new DomainError('unauthorized', 'Invalid or missing actor user ID', 401);
  }
  return id;
}

async function assertAdminPermission(
  tx: any,
  params: {
    principal: StaffPrincipal;
    permission: string;
    tenantId: string;
    outletId?: string | undefined;
  },
): Promise<void> {
  // BusinessOwner has root administrative authority over their tenant (DEC-002, Blueprint §4)
  if (hasBusinessOwnerAuthority(params.principal, params.tenantId, params.outletId)) {
    return;
  }

  await assertAuthorized(tx, {
    principal: params.principal,
    permission: params.permission,
    tenantId: params.tenantId,
    outletId: params.outletId,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// ADM-001: Business & Outlet Administration
// ─────────────────────────────────────────────────────────────────────────────

export interface BusinessView {
  id: string;
  name: string;
  slug: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface OutletView {
  id: string;
  tenantId: string;
  name: string;
  timezone: string;
  currency: string;
  taxEnabled: boolean;
  businessDayCutoffTime: string;
  primaryKitchenStationId: string | null;
  primaryKitchenStationName?: string | null;
  kdsHandoverMode: string;
  universalCinemaEnabled?: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export async function getBusinessOperation(
  tx: any,
  params: { tenantId: string },
): Promise<BusinessView> {
  validateUuid(params.tenantId, 'tenantId');

  const res: any = await tx.execute(sql`
    SELECT "id", "name", "slug", "status", "created_at", "updated_at"
    FROM "tenants"
    WHERE "id" = ${params.tenantId}::uuid
    LIMIT 1
  `);

  const rows = res.rows || res;
  if (!rows || rows.length === 0) {
    throw new DomainError('business_not_found', 'Business entity not found', 404);
  }

  const row = rows[0];
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    status: row.status,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export async function updateBusinessOperation(
  tx: any,
  params: { tenantId: string; name: string; actorPrincipal: StaffPrincipal },
): Promise<BusinessView> {
  validateUuid(params.tenantId, 'tenantId');

  if (!params.name || typeof params.name !== 'string' || params.name.trim() === '') {
    throw new DomainError('invalid_name', 'Business name is required', 400);
  }

  const trimmedName = params.name.trim();

  // Verify actor has roles.manage or is Business Owner
  await assertAdminPermission(tx, {
    principal: params.actorPrincipal,
    permission: 'roles.manage',
    tenantId: params.tenantId,
  });

  const prevRes: any = await tx.execute(sql`
    SELECT "name" FROM "tenants"
    WHERE "id" = ${params.tenantId}::uuid
    FOR UPDATE
  `);
  const prevRows = prevRes.rows || prevRes;
  if (!prevRows || prevRows.length === 0) {
    throw new DomainError('business_not_found', 'Business entity not found', 404);
  }
  const previousName = prevRows[0].name;

  const res: any = await tx.execute(sql`
    UPDATE "tenants"
    SET "name" = ${trimmedName}, "updated_at" = NOW()
    WHERE "id" = ${params.tenantId}::uuid
    RETURNING "id", "name", "slug", "status", "created_at", "updated_at"
  `);

  const row = (res.rows || res)[0];

  // Record audit log
  await tx.execute(sql`
    INSERT INTO "role_audit_logs" (
      "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
    ) VALUES (
      ${params.tenantId}::uuid,
      NULL,
      'business_settings_updated',
      ${getActorUserId(params.actorPrincipal)}::uuid,
      ${params.tenantId}::uuid,
      ${JSON.stringify({
    action: 'business.update',
    previousName,
    newName: trimmedName,
  })}
    )
  `);

  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    status: row.status,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export async function listOutletsOperation(
  tx: any,
  params: { tenantId: string },
): Promise<OutletView[]> {
  validateUuid(params.tenantId, 'tenantId');

  const colRes: any = await tx.execute(sql`
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'outlets'::regclass AND attname = 'universal_cinema_enabled' AND NOT attisdropped
  `);
  const hasCinemaCol = (colRes.rows || colRes).length > 0;

  const res: any = await tx.execute(sql`
    SELECT 
      o."id",
      o."tenant_id",
      o."name",
      o."timezone",
      o."currency",
      o."tax_enabled",
      o."business_day_cutoff_time",
      o."primary_kitchen_station_id",
      ks."station_name" AS "primary_kitchen_station_name",
      o."kds_handover_mode",
      ${hasCinemaCol ? sql`o."universal_cinema_enabled",` : sql`false AS "universal_cinema_enabled",`}
      o."is_active",
      o."created_at",
      o."updated_at"
    FROM "outlets" o
    LEFT JOIN "kitchen_stations" ks ON ks."id" = o."primary_kitchen_station_id"
    WHERE o."tenant_id" = ${params.tenantId}::uuid
    ORDER BY o."name" ASC
  `);

  const rows = res.rows || res;
  return rows.map((r: any) => ({
    id: r.id,
    tenantId: r.tenant_id,
    name: r.name,
    timezone: r.timezone,
    currency: r.currency,
    taxEnabled: Boolean(r.tax_enabled),
    businessDayCutoffTime: r.business_day_cutoff_time,
    primaryKitchenStationId: r.primary_kitchen_station_id,
    primaryKitchenStationName: r.primary_kitchen_station_name || null,
    kdsHandoverMode: r.kds_handover_mode,
    universalCinemaEnabled: Boolean(r.universal_cinema_enabled),
    isActive: Boolean(r.is_active),
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  }));
}

export async function getOutletOperation(
  tx: any,
  params: { tenantId: string; outletId: string },
): Promise<OutletView> {
  validateUuid(params.tenantId, 'tenantId');
  validateUuid(params.outletId, 'outletId');

  const colRes: any = await tx.execute(sql`
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'outlets'::regclass AND attname = 'universal_cinema_enabled' AND NOT attisdropped
  `);
  const hasCinemaCol = (colRes.rows || colRes).length > 0;

  const res: any = await tx.execute(sql`
    SELECT 
      o."id",
      o."tenant_id",
      o."name",
      o."timezone",
      o."currency",
      o."tax_enabled",
      o."business_day_cutoff_time",
      o."primary_kitchen_station_id",
      ks."station_name" AS "primary_kitchen_station_name",
      o."kds_handover_mode",
      ${hasCinemaCol ? sql`o."universal_cinema_enabled",` : sql`false AS "universal_cinema_enabled",`}
      o."is_active",
      o."created_at",
      o."updated_at"
    FROM "outlets" o
    LEFT JOIN "kitchen_stations" ks ON ks."id" = o."primary_kitchen_station_id"
    WHERE o."tenant_id" = ${params.tenantId}::uuid
      AND o."id" = ${params.outletId}::uuid
    LIMIT 1
  `);

  const rows = res.rows || res;
  if (!rows || rows.length === 0) {
    throw new DomainError('outlet_not_found', 'Outlet not found in this tenant', 404);
  }

  const r = rows[0];
  return {
    id: r.id,
    tenantId: r.tenant_id,
    name: r.name,
    timezone: r.timezone,
    currency: r.currency,
    taxEnabled: Boolean(r.tax_enabled),
    businessDayCutoffTime: r.business_day_cutoff_time,
    primaryKitchenStationId: r.primary_kitchen_station_id,
    primaryKitchenStationName: r.primary_kitchen_station_name || null,
    kdsHandoverMode: r.kds_handover_mode,
    universalCinemaEnabled: Boolean(r.universal_cinema_enabled),
    isActive: Boolean(r.is_active),
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

export async function updateOutletOperation(
  tx: any,
  params: {
    tenantId: string;
    outletId: string;
    name?: string | undefined;
    timezone?: string | undefined;
    businessDayCutoffTime?: string | undefined;
    primaryKitchenStationId?: string | null | undefined;
    kdsHandoverMode?: 'EXPEDITER_CONTROLLED' | 'STATION_DIRECT' | undefined;
    universalCinemaEnabled?: boolean | undefined;
    isActive?: boolean | undefined;
    actorPrincipal: StaffPrincipal;
  },
): Promise<OutletView> {
  validateUuid(params.tenantId, 'tenantId');
  validateUuid(params.outletId, 'outletId');

  await assertAdminPermission(tx, {
    principal: params.actorPrincipal,
    permission: 'roles.manage',
    tenantId: params.tenantId,
    outletId: params.outletId,
  });

  const existingRes: any = await tx.execute(sql`
    SELECT * FROM "outlets"
    WHERE "id" = ${params.outletId}::uuid
      AND "tenant_id" = ${params.tenantId}::uuid
    FOR UPDATE
  `);
  const existingRows = existingRes.rows || existingRes;
  if (!existingRows || existingRows.length === 0) {
    throw new DomainError('outlet_not_found', 'Outlet not found in this tenant', 404);
  }
  const existing = existingRows[0];

  const newName = params.name !== undefined ? params.name.trim() : existing.name;
  if (!newName) {
    throw new DomainError('invalid_name', 'Outlet name cannot be empty', 400);
  }

  const newTimezone = params.timezone !== undefined ? params.timezone.trim() : existing.timezone;
  const newCutoff = params.businessDayCutoffTime !== undefined
    ? params.businessDayCutoffTime.trim()
    : existing.business_day_cutoff_time;

  // Validate cutoff time format HH:MM
  if (!/^\d{2}:\d{2}$/.test(newCutoff)) {
    throw new DomainError('invalid_cutoff_time', 'Cutoff time must be in HH:MM format', 400);
  }

  let newPrimaryStationId = existing.primary_kitchen_station_id;
  if (params.primaryKitchenStationId !== undefined) {
    if (params.primaryKitchenStationId !== null) {
      validateUuid(params.primaryKitchenStationId, 'primaryKitchenStationId');
      // Verify station belongs to this outlet
      const stationCheck: any = await tx.execute(sql`
        SELECT "id" FROM "kitchen_stations"
        WHERE "id" = ${params.primaryKitchenStationId}::uuid
          AND "outlet_id" = ${params.outletId}::uuid
          AND "tenant_id" = ${params.tenantId}::uuid
      `);
      if (!(stationCheck.rows || stationCheck).length) {
        throw new DomainError('invalid_primary_station', 'Primary station does not belong to this outlet', 400);
      }
      newPrimaryStationId = params.primaryKitchenStationId;
    } else {
      newPrimaryStationId = null;
    }
  }

  let newHandoverMode = existing.kds_handover_mode;
  if (params.kdsHandoverMode !== undefined) {
    if (params.kdsHandoverMode !== 'EXPEDITER_CONTROLLED' && params.kdsHandoverMode !== 'STATION_DIRECT') {
      throw new DomainError('invalid_handover_mode', 'Handover mode must be EXPEDITER_CONTROLLED or STATION_DIRECT', 400);
    }
    newHandoverMode = params.kdsHandoverMode;
  }

  const newIsActive = params.isActive !== undefined ? Boolean(params.isActive) : existing.is_active;

  const colRes: any = await tx.execute(sql`
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'outlets'::regclass AND attname = 'universal_cinema_enabled' AND NOT attisdropped
  `);
  const hasCinemaCol = (colRes.rows || colRes).length > 0;
  const newUniversalCinemaEnabled =
    params.universalCinemaEnabled !== undefined
      ? Boolean(params.universalCinemaEnabled)
      : Boolean(existing.universal_cinema_enabled);

  if (hasCinemaCol) {
    await tx.execute(sql`
      UPDATE "outlets"
      SET 
        "name" = ${newName},
        "timezone" = ${newTimezone},
        "business_day_cutoff_time" = ${newCutoff},
        "primary_kitchen_station_id" = ${newPrimaryStationId ? sql`${newPrimaryStationId}::uuid` : sql`NULL`},
        "kds_handover_mode" = ${newHandoverMode},
        "universal_cinema_enabled" = ${newUniversalCinemaEnabled},
        "is_active" = ${newIsActive},
        "updated_at" = NOW()
      WHERE "id" = ${params.outletId}::uuid
        AND "tenant_id" = ${params.tenantId}::uuid
    `);
  } else {
    await tx.execute(sql`
      UPDATE "outlets"
      SET 
        "name" = ${newName},
        "timezone" = ${newTimezone},
        "business_day_cutoff_time" = ${newCutoff},
        "primary_kitchen_station_id" = ${newPrimaryStationId ? sql`${newPrimaryStationId}::uuid` : sql`NULL`},
        "kds_handover_mode" = ${newHandoverMode},
        "is_active" = ${newIsActive},
        "updated_at" = NOW()
      WHERE "id" = ${params.outletId}::uuid
        AND "tenant_id" = ${params.tenantId}::uuid
    `);
  }

  // Record audit log
  await tx.execute(sql`
    INSERT INTO "role_audit_logs" (
      "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
    ) VALUES (
      ${params.tenantId}::uuid,
      ${params.outletId}::uuid,
      'outlet_settings_updated',
      ${getActorUserId(params.actorPrincipal)}::uuid,
      ${params.outletId}::uuid,
      ${JSON.stringify({
    action: 'outlet.update',
    previous: {
      name: existing.name,
      timezone: existing.timezone,
      cutoff: existing.business_day_cutoff_time,
      primaryStationId: existing.primary_kitchen_station_id,
      handoverMode: existing.kds_handover_mode,
      isActive: existing.is_active,
    },
    current: {
      name: newName,
      timezone: newTimezone,
      cutoff: newCutoff,
      primaryStationId: newPrimaryStationId,
      handoverMode: newHandoverMode,
      isActive: newIsActive,
    },
  })}
    )
  `);

  return getOutletOperation(tx, { tenantId: params.tenantId, outletId: params.outletId });
}

export interface CinemaScreenAdminView {
  id: string;
  tenantId: string;
  outletId: string;
  screenCode: string;
  screenLabel: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export async function listCinemaScreensOperation(
  tx: any,
  params: { tenantId: string; outletId: string },
): Promise<CinemaScreenAdminView[]> {
  validateUuid(params.tenantId, 'tenantId');
  validateUuid(params.outletId, 'outletId');

  const res: any = await tx.execute(sql`
    SELECT "id", "tenant_id", "outlet_id", "screen_code", "screen_label", "is_active", "created_at", "updated_at"
    FROM "cinema_screens"
    WHERE "tenant_id" = ${params.tenantId}::uuid
      AND "outlet_id" = ${params.outletId}::uuid
    ORDER BY "screen_label" ASC, "screen_code" ASC
  `);
  const rows = res.rows || res;
  return rows.map((r: any) => ({
    id: r.id,
    tenantId: r.tenant_id,
    outletId: r.outlet_id,
    screenCode: r.screen_code,
    screenLabel: r.screen_label,
    isActive: Boolean(r.is_active),
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  }));
}

export async function createCinemaScreenOperation(
  tx: any,
  params: {
    tenantId: string;
    outletId: string;
    screenCode: string;
    screenLabel: string;
    isActive?: boolean | undefined;
    actorPrincipal: StaffPrincipal;
  },
): Promise<CinemaScreenAdminView> {
  validateUuid(params.tenantId, 'tenantId');
  validateUuid(params.outletId, 'outletId');

  await assertAdminPermission(tx, {
    principal: params.actorPrincipal,
    permission: 'roles.manage',
    tenantId: params.tenantId,
    outletId: params.outletId,
  });

  const screenCode = (params.screenCode || '').trim();
  const screenLabel = (params.screenLabel || '').trim();
  if (!screenCode || screenCode.length > 32) {
    throw new DomainError('invalid_screen_code', 'Screen code is required (max 32 characters).', 400);
  }
  if (!screenLabel || screenLabel.length > 64) {
    throw new DomainError('invalid_screen_label', 'Screen label is required (max 64 characters).', 400);
  }

  const dupCheck: any = await tx.execute(sql`
    SELECT "id" FROM "cinema_screens"
    WHERE "tenant_id" = ${params.tenantId}::uuid
      AND "outlet_id" = ${params.outletId}::uuid
      AND lower(trim("screen_code")) = lower(trim(${screenCode}))
    LIMIT 1
  `);
  if ((dupCheck.rows || dupCheck).length > 0) {
    throw new DomainError('screen_code_conflict', 'A screen with this code already exists in this outlet.', 409);
  }

  const isActive = params.isActive !== undefined ? Boolean(params.isActive) : true;
  const insertRes: any = await tx.execute(sql`
    INSERT INTO "cinema_screens" (
      "tenant_id", "outlet_id", "screen_code", "screen_label", "is_active"
    ) VALUES (
      ${params.tenantId}::uuid,
      ${params.outletId}::uuid,
      ${screenCode},
      ${screenLabel},
      ${isActive}
    )
    RETURNING "id", "tenant_id", "outlet_id", "screen_code", "screen_label", "is_active", "created_at", "updated_at"
  `);
  const r = (insertRes.rows || insertRes)[0];

  await tx.execute(sql`
    INSERT INTO "role_audit_logs" (
      "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
    ) VALUES (
      ${params.tenantId}::uuid,
      ${params.outletId}::uuid,
      'cinema_screen_created',
      ${getActorUserId(params.actorPrincipal)}::uuid,
      ${r.id}::uuid,
      ${JSON.stringify({ screenCode, screenLabel, isActive })}
    )
  `);

  return {
    id: r.id,
    tenantId: r.tenant_id,
    outletId: r.outlet_id,
    screenCode: r.screen_code,
    screenLabel: r.screen_label,
    isActive: Boolean(r.is_active),
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

export async function updateCinemaScreenOperation(
  tx: any,
  params: {
    tenantId: string;
    outletId: string;
    screenId: string;
    screenCode?: string | undefined;
    screenLabel?: string | undefined;
    isActive?: boolean | undefined;
    actorPrincipal: StaffPrincipal;
  },
): Promise<CinemaScreenAdminView> {
  validateUuid(params.tenantId, 'tenantId');
  validateUuid(params.outletId, 'outletId');
  validateUuid(params.screenId, 'screenId');

  await assertAdminPermission(tx, {
    principal: params.actorPrincipal,
    permission: 'roles.manage',
    tenantId: params.tenantId,
    outletId: params.outletId,
  });

  const existingRes: any = await tx.execute(sql`
    SELECT "id", "tenant_id", "outlet_id", "screen_code", "screen_label", "is_active"
    FROM "cinema_screens"
    WHERE "tenant_id" = ${params.tenantId}::uuid
      AND "outlet_id" = ${params.outletId}::uuid
      AND "id" = ${params.screenId}::uuid
    FOR UPDATE
  `);
  const existing = (existingRes.rows || existingRes)[0];
  if (!existing) {
    throw new DomainError('screen_not_found', 'Cinema screen not found in this outlet.', 404);
  }

  const nextCode = params.screenCode !== undefined ? params.screenCode.trim() : existing.screen_code;
  const nextLabel = params.screenLabel !== undefined ? params.screenLabel.trim() : existing.screen_label;
  const nextActive = params.isActive !== undefined ? Boolean(params.isActive) : Boolean(existing.is_active);

  if (!nextCode || nextCode.length > 32) {
    throw new DomainError('invalid_screen_code', 'Screen code is required (max 32 characters).', 400);
  }
  if (!nextLabel || nextLabel.length > 64) {
    throw new DomainError('invalid_screen_label', 'Screen label is required (max 64 characters).', 400);
  }

  const dupCheck: any = await tx.execute(sql`
    SELECT "id" FROM "cinema_screens"
    WHERE "tenant_id" = ${params.tenantId}::uuid
      AND "outlet_id" = ${params.outletId}::uuid
      AND "id" <> ${params.screenId}::uuid
      AND lower(trim("screen_code")) = lower(trim(${nextCode}))
    LIMIT 1
  `);
  if ((dupCheck.rows || dupCheck).length > 0) {
    throw new DomainError('screen_code_conflict', 'Another screen with this code already exists in this outlet.', 409);
  }

  const updateRes: any = await tx.execute(sql`
    UPDATE "cinema_screens"
    SET "screen_code" = ${nextCode},
        "screen_label" = ${nextLabel},
        "is_active" = ${nextActive},
        "updated_at" = NOW()
    WHERE "tenant_id" = ${params.tenantId}::uuid
      AND "outlet_id" = ${params.outletId}::uuid
      AND "id" = ${params.screenId}::uuid
    RETURNING "id", "tenant_id", "outlet_id", "screen_code", "screen_label", "is_active", "created_at", "updated_at"
  `);
  const r = (updateRes.rows || updateRes)[0];

  await tx.execute(sql`
    INSERT INTO "role_audit_logs" (
      "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
    ) VALUES (
      ${params.tenantId}::uuid,
      ${params.outletId}::uuid,
      'cinema_screen_updated',
      ${getActorUserId(params.actorPrincipal)}::uuid,
      ${r.id}::uuid,
      ${JSON.stringify({
    previous: { screenCode: existing.screen_code, screenLabel: existing.screen_label, isActive: existing.is_active },
    current: { screenCode: nextCode, screenLabel: nextLabel, isActive: nextActive },
  })}
    )
  `);

  return {
    id: r.id,
    tenantId: r.tenant_id,
    outletId: r.outlet_id,
    screenCode: r.screen_code,
    screenLabel: r.screen_label,
    isActive: Boolean(r.is_active),
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// ADM-002: Menu Categories & Base Menu Items
// ─────────────────────────────────────────────────────────────────────────────

export interface MenuCategoryAdminView {
  id: string;
  tenantId: string;
  name: string;
  displayOrder: number;
  isActive: boolean;
  itemCount: number;
  createdAt: string;
}

export async function listMenuCategoriesOperation(
  tx: any,
  params: { tenantId: string; activeOnly?: boolean },
): Promise<MenuCategoryAdminView[]> {
  validateUuid(params.tenantId, 'tenantId');

  const filterClause = params.activeOnly ? sql`AND c."is_active" = true` : sql``;

  const res: any = await tx.execute(sql`
    SELECT 
      c."id",
      c."tenant_id",
      c."name",
      c."display_order",
      c."is_active",
      c."created_at",
      COUNT(m."id")::int AS "item_count"
    FROM "menu_categories" c
    LEFT JOIN "menu_items" m ON m."category_id" = c."id" AND m."tenant_id" = c."tenant_id"
    WHERE c."tenant_id" = ${params.tenantId}::uuid
      ${filterClause}
    GROUP BY c."id", c."tenant_id", c."name", c."display_order", c."is_active", c."created_at"
    ORDER BY c."display_order" ASC, c."name" ASC
  `);

  const rows = res.rows || res;
  return rows.map((r: any) => ({
    id: r.id,
    tenantId: r.tenant_id,
    name: r.name,
    displayOrder: Number(r.display_order),
    isActive: Boolean(r.is_active),
    itemCount: Number(r.item_count || 0),
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

export async function createMenuCategoryOperation(
  tx: any,
  params: {
    tenantId: string;
    name: string;
    displayOrder?: number | undefined;
    isActive?: boolean | undefined;
    actorPrincipal: StaffPrincipal;
  },
): Promise<MenuCategoryAdminView> {
  validateUuid(params.tenantId, 'tenantId');

  if (!params.name || typeof params.name !== 'string' || params.name.trim() === '') {
    throw new DomainError('invalid_name', 'Category name is required', 400);
  }

  await assertAdminPermission(tx, {
    principal: params.actorPrincipal,
    permission: 'menu.price.update',
    tenantId: params.tenantId,
  });

  const trimmedName = params.name.trim();
  const displayOrder = params.displayOrder !== undefined ? Math.max(0, Math.floor(params.displayOrder)) : 0;
  const isActive = params.isActive !== undefined ? Boolean(params.isActive) : true;

  const res: any = await tx.execute(sql`
    INSERT INTO "menu_categories" (
      "tenant_id", "name", "display_order", "is_active", "created_at"
    ) VALUES (
      ${params.tenantId}::uuid,
      ${trimmedName},
      ${displayOrder},
      ${isActive},
      NOW()
    )
    RETURNING "id", "tenant_id", "name", "display_order", "is_active", "created_at"
  `);

  const row = (res.rows || res)[0];

  // Record audit
  await tx.execute(sql`
    INSERT INTO "role_audit_logs" (
      "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
    ) VALUES (
      ${params.tenantId}::uuid,
      NULL,
      'menu_category_created',
      ${getActorUserId(params.actorPrincipal)}::uuid,
      ${row.id}::uuid,
      ${JSON.stringify({
    action: 'category.create',
    name: trimmedName,
    displayOrder,
  })}
    )
  `);

  return {
    id: row.id,
    tenantId: row.tenant_id,
    name: row.name,
    displayOrder: Number(row.display_order),
    isActive: Boolean(row.is_active),
    itemCount: 0,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export async function updateMenuCategoryOperation(
  tx: any,
  params: {
    tenantId: string;
    categoryId: string;
    name?: string | undefined;
    displayOrder?: number | undefined;
    isActive?: boolean | undefined;
    actorPrincipal: StaffPrincipal;
  },
): Promise<MenuCategoryAdminView> {
  validateUuid(params.tenantId, 'tenantId');
  validateUuid(params.categoryId, 'categoryId');

  await assertAdminPermission(tx, {
    principal: params.actorPrincipal,
    permission: 'menu.price.update',
    tenantId: params.tenantId,
  });

  const existingRes: any = await tx.execute(sql`
    SELECT * FROM "menu_categories"
    WHERE "id" = ${params.categoryId}::uuid
      AND "tenant_id" = ${params.tenantId}::uuid
    FOR UPDATE
  `);
  const existingRows = existingRes.rows || existingRes;
  if (!existingRows || existingRows.length === 0) {
    throw new DomainError('category_not_found', 'Menu category not found', 404);
  }
  const existing = existingRows[0];

  const newName = params.name !== undefined ? params.name.trim() : existing.name;
  if (!newName) {
    throw new DomainError('invalid_name', 'Category name cannot be empty', 400);
  }

  const newOrder = params.displayOrder !== undefined ? Math.max(0, Math.floor(params.displayOrder)) : existing.display_order;
  const newActive = params.isActive !== undefined ? Boolean(params.isActive) : existing.is_active;

  await tx.execute(sql`
    UPDATE "menu_categories"
    SET 
      "name" = ${newName},
      "display_order" = ${newOrder},
      "is_active" = ${newActive}
    WHERE "id" = ${params.categoryId}::uuid
      AND "tenant_id" = ${params.tenantId}::uuid
  `);

  await tx.execute(sql`
    INSERT INTO "role_audit_logs" (
      "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
    ) VALUES (
      ${params.tenantId}::uuid,
      NULL,
      'menu_category_updated',
      ${getActorUserId(params.actorPrincipal)}::uuid,
      ${params.categoryId}::uuid,
      ${JSON.stringify({
    action: 'category.update',
    previous: { name: existing.name, displayOrder: existing.display_order, isActive: existing.is_active },
    current: { name: newName, displayOrder: newOrder, isActive: newActive },
  })}
    )
  `);

  const countRes: any = await tx.execute(sql`
    SELECT COUNT("id")::int AS "cnt" FROM "menu_items"
    WHERE "category_id" = ${params.categoryId}::uuid
      AND "tenant_id" = ${params.tenantId}::uuid
  `);
  const itemCount = Number((countRes.rows || countRes)[0]?.cnt || 0);

  return {
    id: existing.id,
    tenantId: existing.tenant_id,
    name: newName,
    displayOrder: newOrder,
    isActive: newActive,
    itemCount,
    createdAt: new Date(existing.created_at).toISOString(),
  };
}

export async function deleteMenuCategoryOperation(
  tx: any,
  params: {
    tenantId: string;
    categoryId: string;
    actorPrincipal: StaffPrincipal;
  },
): Promise<{ success: boolean; categoryId: string; action: 'deactivated' | 'deleted' }> {
  validateUuid(params.tenantId, 'tenantId');
  validateUuid(params.categoryId, 'categoryId');

  await assertAdminPermission(tx, {
    principal: params.actorPrincipal,
    permission: 'menu.price.update',
    tenantId: params.tenantId,
  });

  const countRes: any = await tx.execute(sql`
    SELECT COUNT("id")::int AS "cnt" FROM "menu_items"
    WHERE "category_id" = ${params.categoryId}::uuid
      AND "tenant_id" = ${params.tenantId}::uuid
  `);
  const itemCount = Number((countRes.rows || countRes)[0]?.cnt || 0);

  if (itemCount > 0) {
    // Has items: Soft-deactivate to prevent breaking referential integrity
    await tx.execute(sql`
      UPDATE "menu_categories"
      SET "is_active" = false
      WHERE "id" = ${params.categoryId}::uuid
        AND "tenant_id" = ${params.tenantId}::uuid
    `);

    await tx.execute(sql`
      INSERT INTO "role_audit_logs" (
        "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
      ) VALUES (
        ${params.tenantId}::uuid,
        NULL,
        'menu_category_deactivated',
        ${getActorUserId(params.actorPrincipal)}::uuid,
        ${params.categoryId}::uuid,
        ${JSON.stringify({ action: 'category.delete_deactivated', reason: 'Contains active or historical items' })}
      )
    `);

    return { success: true, categoryId: params.categoryId, action: 'deactivated' };
  } else {
    // 0 items: Can be safely deleted
    await tx.execute(sql`
      DELETE FROM "menu_categories"
      WHERE "id" = ${params.categoryId}::uuid
        AND "tenant_id" = ${params.tenantId}::uuid
    `);

    await tx.execute(sql`
      INSERT INTO "role_audit_logs" (
        "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
      ) VALUES (
        ${params.tenantId}::uuid,
        NULL,
        'menu_category_deleted',
        ${getActorUserId(params.actorPrincipal)}::uuid,
        ${params.categoryId}::uuid,
        ${JSON.stringify({ action: 'category.delete_hard' })}
      )
    `);

    return { success: true, categoryId: params.categoryId, action: 'deleted' };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Menu Items & Outlet Overrides (ADM-002, ADM-008 Manual 86ing)
// ─────────────────────────────────────────────────────────────────────────────

export interface MenuItemAdminView {
  id: string;
  tenantId: string;
  categoryId: string;
  categoryName: string;
  name: string;
  description: string | null;
  masterPricePaise: number;
  isActive: boolean;
  isAvailable: boolean; // Merged outlet availability (ADM-008 86ing)
  overridePricePaise: number | null; // Outlet override price if set
  effectivePricePaise: number; // Effective price for outlet
  stationId: string | null; // Item-level station routing override (SP-20.1)
  stationName: string | null;
  createdAt: string;
}

export async function listMenuItemsAdminOperation(
  tx: any,
  params: {
    tenantId: string;
    outletId?: string | undefined;
    categoryId?: string | undefined;
  },
): Promise<MenuItemAdminView[]> {
  validateUuid(params.tenantId, 'tenantId');
  if (params.outletId) validateUuid(params.outletId, 'outletId');
  if (params.categoryId) validateUuid(params.categoryId, 'categoryId');

  const categoryFilter = params.categoryId ? sql`AND m."category_id" = ${params.categoryId}::uuid` : sql``;

  let query;
  if (params.outletId) {
    query = sql`
      SELECT 
        m."id",
        m."tenant_id",
        m."category_id",
        c."name" AS "category_name",
        m."name",
        m."description",
        m."master_price_paise",
        m."is_active",
        COALESCE(o."is_available", true) AS "is_available",
        o."override_price_paise",
        COALESCE(o."override_price_paise", m."master_price_paise") AS "effective_price_paise",
        sr."station_id",
        ks."station_name",
        m."created_at"
      FROM "menu_items" m
      JOIN "menu_categories" c ON c."id" = m."category_id" AND c."tenant_id" = m."tenant_id"
      LEFT JOIN "menu_item_outlet_overrides" o 
        ON o."menu_item_id" = m."id" 
        AND o."outlet_id" = ${params.outletId}::uuid
        AND o."tenant_id" = m."tenant_id"
      LEFT JOIN "menu_item_station_routes" sr
        ON sr."menu_item_id" = m."id"
        AND sr."outlet_id" = ${params.outletId}::uuid
        AND sr."tenant_id" = m."tenant_id"
      LEFT JOIN "kitchen_stations" ks ON ks."id" = sr."station_id"
      WHERE m."tenant_id" = ${params.tenantId}::uuid
        ${categoryFilter}
      ORDER BY c."display_order" ASC, m."name" ASC
    `;
  } else {
    query = sql`
      SELECT 
        m."id",
        m."tenant_id",
        m."category_id",
        c."name" AS "category_name",
        m."name",
        m."description",
        m."master_price_paise",
        m."is_active",
        true AS "is_available",
        NULL::int AS "override_price_paise",
        m."master_price_paise" AS "effective_price_paise",
        NULL::uuid AS "station_id",
        NULL::text AS "station_name",
        m."created_at"
      FROM "menu_items" m
      JOIN "menu_categories" c ON c."id" = m."category_id" AND c."tenant_id" = m."tenant_id"
      WHERE m."tenant_id" = ${params.tenantId}::uuid
        ${categoryFilter}
      ORDER BY c."display_order" ASC, m."name" ASC
    `;
  }

  const res: any = await tx.execute(query);
  const rows = res.rows || res;

  return rows.map((r: any) => ({
    id: r.id,
    tenantId: r.tenant_id,
    categoryId: r.category_id,
    categoryName: r.category_name,
    name: r.name,
    description: r.description || null,
    masterPricePaise: Number(r.master_price_paise),
    isActive: Boolean(r.is_active),
    isAvailable: Boolean(r.is_available),
    overridePricePaise: r.override_price_paise !== null && r.override_price_paise !== undefined ? Number(r.override_price_paise) : null,
    effectivePricePaise: Number(r.effective_price_paise),
    stationId: r.station_id || null,
    stationName: r.station_name || null,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

export async function createMenuItemOperation(
  tx: any,
  params: {
    tenantId: string;
    categoryId: string;
    name: string;
    description?: string | undefined;
    masterPricePaise: number;
    isActive?: boolean | undefined;
    outletId?: string | undefined; // Optional: for setting initial outlet-level station routing
    defaultStationId?: string | null | undefined;
    actorPrincipal: StaffPrincipal;
  },
): Promise<MenuItemAdminView> {
  validateUuid(params.tenantId, 'tenantId');
  validateUuid(params.categoryId, 'categoryId');

  if (!params.name || typeof params.name !== 'string' || params.name.trim() === '') {
    throw new DomainError('invalid_name', 'Menu item name is required', 400);
  }

  if (
    typeof params.masterPricePaise !== 'number' ||
    !Number.isInteger(params.masterPricePaise) ||
    params.masterPricePaise < 0
  ) {
    throw new DomainError('invalid_price', 'Price must be a non-negative integer in paise', 400);
  }

  await assertAdminPermission(tx, {
    principal: params.actorPrincipal,
    permission: 'menu.price.update',
    tenantId: params.tenantId,
  });

  // Verify category belongs to tenant
  const catCheck: any = await tx.execute(sql`
    SELECT "id", "name" FROM "menu_categories"
    WHERE "id" = ${params.categoryId}::uuid
      AND "tenant_id" = ${params.tenantId}::uuid
  `);
  const catRows = catCheck.rows || catCheck;
  if (!catRows || catRows.length === 0) {
    throw new DomainError('category_not_found', 'Category not found in this tenant', 404);
  }
  const categoryName = catRows[0].name;

  const trimmedName = params.name.trim();
  const description = params.description ? params.description.trim() : null;
  const isActive = params.isActive !== undefined ? Boolean(params.isActive) : true;

  const insertRes: any = await tx.execute(sql`
    INSERT INTO "menu_items" (
      "tenant_id", "category_id", "name", "description", "master_price_paise", "is_active", "created_at"
    ) VALUES (
      ${params.tenantId}::uuid,
      ${params.categoryId}::uuid,
      ${trimmedName},
      ${description},
      ${params.masterPricePaise},
      ${isActive},
      NOW()
    )
    RETURNING "id", "tenant_id", "category_id", "name", "description", "master_price_paise", "is_active", "created_at"
  `);
  const row = (insertRes.rows || insertRes)[0];

  // Optional: Set station route if provided
  let stationName: string | null = null;
  if (params.outletId && params.defaultStationId) {
    validateUuid(params.outletId, 'outletId');
    validateUuid(params.defaultStationId, 'defaultStationId');

    const stRes: any = await tx.execute(sql`
      SELECT "station_name" FROM "kitchen_stations"
      WHERE "id" = ${params.defaultStationId}::uuid
        AND "outlet_id" = ${params.outletId}::uuid
        AND "tenant_id" = ${params.tenantId}::uuid
    `);
    const stRows = stRes.rows || stRes;
    if (stRows && stRows.length > 0) {
      stationName = stRows[0].station_name;
      await tx.execute(sql`
        INSERT INTO "menu_item_station_routes" (
          "tenant_id", "outlet_id", "menu_item_id", "station_id", "created_at"
        ) VALUES (
          ${params.tenantId}::uuid,
          ${params.outletId}::uuid,
          ${row.id}::uuid,
          ${params.defaultStationId}::uuid,
          NOW()
        )
        ON CONFLICT ("tenant_id", "outlet_id", "menu_item_id")
        DO UPDATE SET "station_id" = EXCLUDED."station_id"
      `);
    }
  }

  // Record audit log
  await tx.execute(sql`
    INSERT INTO "role_audit_logs" (
      "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
    ) VALUES (
      ${params.tenantId}::uuid,
      ${params.outletId ? sql`${params.outletId}::uuid` : sql`NULL`},
      'menu_item_created',
      ${getActorUserId(params.actorPrincipal)}::uuid,
      ${row.id}::uuid,
      ${JSON.stringify({
    action: 'item.create',
    name: trimmedName,
    masterPricePaise: params.masterPricePaise,
    categoryId: params.categoryId,
    defaultStationId: params.defaultStationId || null,
  })}
    )
  `);

  return {
    id: row.id,
    tenantId: row.tenant_id,
    categoryId: row.category_id,
    categoryName,
    name: row.name,
    description: row.description,
    masterPricePaise: Number(row.master_price_paise),
    isActive: Boolean(row.is_active),
    isAvailable: true,
    overridePricePaise: null,
    effectivePricePaise: Number(row.master_price_paise),
    stationId: params.defaultStationId || null,
    stationName,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export async function updateMenuItemOperation(
  tx: any,
  params: {
    tenantId: string;
    menuItemId: string;
    categoryId?: string | undefined;
    name?: string | undefined;
    description?: string | undefined;
    masterPricePaise?: number | undefined;
    isActive?: boolean | undefined;
    actorPrincipal: StaffPrincipal;
  },
): Promise<MenuItemAdminView> {
  validateUuid(params.tenantId, 'tenantId');
  validateUuid(params.menuItemId, 'menuItemId');

  await assertAdminPermission(tx, {
    principal: params.actorPrincipal,
    permission: 'menu.price.update',
    tenantId: params.tenantId,
  });

  const existingRes: any = await tx.execute(sql`
    SELECT * FROM "menu_items"
    WHERE "id" = ${params.menuItemId}::uuid
      AND "tenant_id" = ${params.tenantId}::uuid
    FOR UPDATE
  `);
  const existingRows = existingRes.rows || existingRes;
  if (!existingRows || existingRows.length === 0) {
    throw new DomainError('menu_item_not_found', 'Menu item not found in this tenant', 404);
  }
  const existing = existingRows[0];

  let newCategoryId = existing.category_id;
  if (params.categoryId !== undefined) {
    validateUuid(params.categoryId, 'categoryId');
    const catCheck: any = await tx.execute(sql`
      SELECT "id" FROM "menu_categories"
      WHERE "id" = ${params.categoryId}::uuid
        AND "tenant_id" = ${params.tenantId}::uuid
    `);
    if (!(catCheck.rows || catCheck).length) {
      throw new DomainError('category_not_found', 'Target category not found in this tenant', 404);
    }
    newCategoryId = params.categoryId;
  }

  const newName = params.name !== undefined ? params.name.trim() : existing.name;
  if (!newName) {
    throw new DomainError('invalid_name', 'Menu item name cannot be empty', 400);
  }

  const newDescription = params.description !== undefined ? params.description.trim() : existing.description;
  const newActive = params.isActive !== undefined ? Boolean(params.isActive) : existing.is_active;

  let newMasterPricePaise = Number(existing.master_price_paise);
  if (params.masterPricePaise !== undefined) {
    if (
      typeof params.masterPricePaise !== 'number' ||
      !Number.isInteger(params.masterPricePaise) ||
      params.masterPricePaise < 0
    ) {
      throw new DomainError('invalid_price', 'Price must be a non-negative integer in paise', 400);
    }
    newMasterPricePaise = params.masterPricePaise;
  }

  await tx.execute(sql`
    UPDATE "menu_items"
    SET 
      "category_id" = ${newCategoryId}::uuid,
      "name" = ${newName},
      "description" = ${newDescription},
      "master_price_paise" = ${newMasterPricePaise},
      "is_active" = ${newActive}
    WHERE "id" = ${params.menuItemId}::uuid
      AND "tenant_id" = ${params.tenantId}::uuid
  `);

  await tx.execute(sql`
    INSERT INTO "role_audit_logs" (
      "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
    ) VALUES (
      ${params.tenantId}::uuid,
      NULL,
      'menu_item_updated',
      ${getActorUserId(params.actorPrincipal)}::uuid,
      ${params.menuItemId}::uuid,
      ${JSON.stringify({
    action: 'item.update',
    previous: { name: existing.name, masterPricePaise: existing.master_price_paise, isActive: existing.is_active },
    current: { name: newName, masterPricePaise: newMasterPricePaise, isActive: newActive },
  })}
    )
  `);

  const catRes: any = await tx.execute(sql`
    SELECT "name" FROM "menu_categories" WHERE "id" = ${newCategoryId}::uuid
  `);
  const categoryName = (catRes.rows || catRes)[0]?.name || '';

  return {
    id: existing.id,
    tenantId: existing.tenant_id,
    categoryId: newCategoryId,
    categoryName,
    name: newName,
    description: newDescription,
    masterPricePaise: newMasterPricePaise,
    isActive: newActive,
    isAvailable: true,
    overridePricePaise: null,
    effectivePricePaise: newMasterPricePaise,
    stationId: null,
    stationName: null,
    createdAt: new Date(existing.created_at).toISOString(),
  };
}

/**
 * ADM-008 Manual Availability Toggle (86ing)
 */
export async function setMenuItemAvailabilityOperation(
  tx: any,
  params: {
    tenantId: string;
    outletId: string;
    menuItemId: string;
    isAvailable: boolean;
    actorPrincipal: StaffPrincipal;
  },
): Promise<{ menuItemId: string; outletId: string; isAvailable: boolean }> {
  validateUuid(params.tenantId, 'tenantId');
  validateUuid(params.outletId, 'outletId');
  validateUuid(params.menuItemId, 'menuItemId');

  await assertAdminPermission(tx, {
    principal: params.actorPrincipal,
    permission: 'menu.price.update',
    tenantId: params.tenantId,
    outletId: params.outletId,
  });

  // Lock L1 menu_items FOR UPDATE to serialize against concurrent order placement (SP-21 Design v1.3.2)
  const itemRes: any = await tx.execute(sql`
    SELECT "id", "name" FROM "menu_items"
    WHERE "id" = ${params.menuItemId}::uuid
      AND "tenant_id" = ${params.tenantId}::uuid
    FOR UPDATE
  `);
  const itemRows = itemRes.rows || itemRes;
  if (!itemRows || itemRows.length === 0) {
    throw new DomainError('menu_item_not_found', 'Menu item not found in this tenant', 404);
  }
  const itemName = itemRows[0].name;

  const isAvailable = Boolean(params.isAvailable);

  await tx.execute(sql`
    INSERT INTO "menu_item_outlet_overrides" (
      "tenant_id", "outlet_id", "menu_item_id", "is_available", "override_price_paise", "updated_at"
    ) VALUES (
      ${params.tenantId}::uuid,
      ${params.outletId}::uuid,
      ${params.menuItemId}::uuid,
      ${isAvailable},
      NULL,
      NOW()
    )
    ON CONFLICT ("tenant_id", "outlet_id", "menu_item_id")
    DO UPDATE SET 
      "is_available" = ${isAvailable},
      "updated_at" = NOW()
  `);

  await tx.execute(sql`
    INSERT INTO "role_audit_logs" (
      "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
    ) VALUES (
      ${params.tenantId}::uuid,
      ${params.outletId}::uuid,
      'menu_item_availability_toggled',
      ${getActorUserId(params.actorPrincipal)}::uuid,
      ${params.menuItemId}::uuid,
      ${JSON.stringify({
    action: 'item.availability_toggle',
    itemName,
    isAvailable,
  })}
    )
  `);

  return {
    menuItemId: params.menuItemId,
    outletId: params.outletId,
    isAvailable,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// ADM-005: Staff Directory & RBAC Administration
// ─────────────────────────────────────────────────────────────────────────────

export interface StaffAdminView {
  id: string;
  tenantId: string;
  name: string;
  email: string;
  phone: string | null;
  role: string;
  isActive: boolean;
  isEmailVerified: boolean;
  isPhoneVerified: boolean;
  assignedOutlets: Array<{ outletId: string; outletName: string }>;
  roleAssignments: Array<{
    id: string;
    roleTemplateId: string;
    roleName: string;
    roleType: string;
    outletId: string | null;
    outletName: string | null;
    status: string;
  }>;
  createdAt: string;
}

export async function listStaffOperation(
  tx: any,
  params: { tenantId: string; outletId?: string | undefined },
): Promise<StaffAdminView[]> {
  validateUuid(params.tenantId, 'tenantId');
  if (params.outletId) validateUuid(params.outletId, 'outletId');

  const outletFilter = params.outletId
    ? sql`AND (
        soa."outlet_id" = ${params.outletId}::uuid
        OR EXISTS (
          SELECT 1 FROM "staff_role_assignments" sra
          WHERE sra."staff_user_id" = u."id"
            AND sra."tenant_id" = u."tenant_id"
            AND sra."status" = 'active'
            AND (sra."outlet_id" = ${params.outletId}::uuid OR sra."outlet_id" IS NULL)
        )
      )`
    : sql``;

  const usersRes: any = await tx.execute(sql`
    SELECT 
      u."id",
      u."tenant_id",
      u."name",
      u."email",
      u."phone",
      u."role",
      u."is_active",
      u."is_email_verified",
      u."is_phone_verified",
      u."created_at"
    FROM "staff_users" u
    WHERE u."tenant_id" = ${params.tenantId}::uuid
      ${outletFilter}
    ORDER BY u."name" ASC
  `);

  const users = usersRes.rows || usersRes;
  const staffViews: StaffAdminView[] = [];

  for (const u of users) {
    // Fetch assigned outlets
    const outRes: any = await tx.execute(sql`
      SELECT soa."outlet_id", o."name" AS "outlet_name"
      FROM "staff_outlet_assignments" soa
      JOIN "outlets" o ON o."id" = soa."outlet_id"
      WHERE soa."staff_user_id" = ${u.id}::uuid
        AND soa."tenant_id" = ${params.tenantId}::uuid
    `);
    const assignedOutlets = (outRes.rows || outRes).map((r: any) => ({
      outletId: r.outlet_id,
      outletName: r.outlet_name,
    }));

    // Fetch active role assignments
    const roleRes: any = await tx.execute(sql`
      SELECT 
        sra."id",
        sra."role_template_id",
        rt."role_name",
        rt."role_type",
        sra."outlet_id",
        o."name" AS "outlet_name",
        sra."status"
      FROM "staff_role_assignments" sra
      JOIN "role_templates" rt ON rt."id" = sra."role_template_id"
      LEFT JOIN "outlets" o ON o."id" = sra."outlet_id"
      WHERE sra."staff_user_id" = ${u.id}::uuid
        AND sra."tenant_id" = ${params.tenantId}::uuid
        AND sra."status" = 'active'
      ORDER BY rt."role_name" ASC
    `);
    const roleAssignments = (roleRes.rows || roleRes).map((r: any) => ({
      id: r.id,
      roleTemplateId: r.role_template_id,
      roleName: r.role_name,
      roleType: r.role_type,
      outletId: r.outlet_id || null,
      outletName: r.outlet_name || null,
      status: r.status,
    }));

    staffViews.push({
      id: u.id,
      tenantId: u.tenant_id,
      name: u.name,
      email: u.email,
      phone: u.phone || null,
      role: u.role,
      isActive: Boolean(u.is_active),
      isEmailVerified: Boolean(u.is_email_verified),
      isPhoneVerified: Boolean(u.is_phone_verified),
      assignedOutlets,
      roleAssignments,
      createdAt: new Date(u.created_at).toISOString(),
    });
  }

  return staffViews;
}

export async function createStaffMemberOperation(
  tx: any,
  params: {
    tenantId: string;
    name: string;
    email: string;
    phone?: string | undefined;
    initialRoleTemplateId?: string | undefined;
    outletId?: string | undefined;
    actorPrincipal: StaffPrincipal;
  },
): Promise<StaffAdminView> {
  validateUuid(params.tenantId, 'tenantId');

  await assertAdminPermission(tx, {
    principal: params.actorPrincipal,
    permission: 'staff.manage',
    tenantId: params.tenantId,
    outletId: params.outletId,
  });

  if (!params.name || !params.email) {
    throw new DomainError('invalid_parameter', 'Name and email are required', 400);
  }

  const name = params.name.trim();
  const email = params.email.trim().toLowerCase();
  const phone = params.phone ? params.phone.trim() : null;

  // Check unique email in tenant
  const dupCheck: any = await tx.execute(sql`
    SELECT "id" FROM "staff_users"
    WHERE "tenant_id" = ${params.tenantId}::uuid
      AND "email" = ${email}
  `);
  if ((dupCheck.rows || dupCheck).length > 0) {
    throw new DomainError('email_in_use', 'A staff member with this email already exists', 409);
  }

  const insertRes: any = await tx.execute(sql`
    INSERT INTO "staff_users" (
      "tenant_id", "name", "email", "phone", "role", "is_active", "is_email_verified", "requires_verification", "created_at"
    ) VALUES (
      ${params.tenantId}::uuid,
      ${name},
      ${email},
      ${phone},
      'Staff',
      true,
      true,
      false,
      NOW()
    )
    RETURNING "id", "tenant_id", "name", "email", "phone", "role", "is_active", "is_email_verified", "is_phone_verified", "created_at"
  `);

  const staffUser = (insertRes.rows || insertRes)[0];

  // Optional: assign outlet
  if (params.outletId) {
    validateUuid(params.outletId, 'outletId');
    await tx.execute(sql`
      INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id", "assigned_at")
      VALUES (${params.tenantId}::uuid, ${staffUser.id}::uuid, ${params.outletId}::uuid, NOW())
      ON CONFLICT DO NOTHING
    `);
  }

  // Optional: assign initial role template using SP-18 assignment engine
  if (params.initialRoleTemplateId) {
    let resolvedRoleTemplateId = params.initialRoleTemplateId;
    if (!UUID_REGEX.test(resolvedRoleTemplateId)) {
      const tmplRes: any = await tx.execute(sql`
        SELECT "id" FROM "role_templates"
        WHERE "role_name" = ${resolvedRoleTemplateId}
          AND ("tenant_id" = ${params.tenantId}::uuid OR "is_system_template" = true)
        LIMIT 1
      `);
      const tmplRows = tmplRes.rows || tmplRes;
      if (tmplRows && tmplRows.length > 0) {
        resolvedRoleTemplateId = tmplRows[0].id;
      }
    }

    if (UUID_REGEX.test(resolvedRoleTemplateId)) {
      await assignStaffRole(tx, {
        actorPrincipal: params.actorPrincipal,
        tenantId: params.tenantId,
        targetStaffUserId: staffUser.id,
        roleTemplateId: resolvedRoleTemplateId,
        outletId: params.outletId || null,
      });
    }
  }

  await tx.execute(sql`
    INSERT INTO "role_audit_logs" (
      "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
    ) VALUES (
      ${params.tenantId}::uuid,
      ${params.outletId ? sql`${params.outletId}::uuid` : sql`NULL`},
      'staff_member_created',
      ${getActorUserId(params.actorPrincipal)}::uuid,
      ${staffUser.id}::uuid,
      ${JSON.stringify({
    action: 'staff.create',
    name,
    email,
    phone,
    initialRoleTemplateId: params.initialRoleTemplateId || null,
  })}
    )
  `);

  const list = await listStaffOperation(tx, { tenantId: params.tenantId });
  const created = list.find((s) => s.id === staffUser.id);
  if (!created) {
    throw new DomainError('staff_creation_failed', 'Failed to retrieve newly created staff member', 500);
  }
  return created;
}

export async function updateStaffMemberOperation(
  tx: any,
  params: {
    tenantId: string;
    staffUserId: string;
    name?: string | undefined;
    phone?: string | undefined;
    isActive?: boolean | undefined;
    actorPrincipal: StaffPrincipal;
  },
): Promise<StaffAdminView> {
  validateUuid(params.tenantId, 'tenantId');
  validateUuid(params.staffUserId, 'staffUserId');

  await assertAdminPermission(tx, {
    principal: params.actorPrincipal,
    permission: 'staff.manage',
    tenantId: params.tenantId,
  });

  const existingRes: any = await tx.execute(sql`
    SELECT * FROM "staff_users"
    WHERE "id" = ${params.staffUserId}::uuid
      AND "tenant_id" = ${params.tenantId}::uuid
    FOR UPDATE
  `);
  const existingRows = existingRes.rows || existingRes;
  if (!existingRows || existingRows.length === 0) {
    throw new DomainError('staff_not_found', 'Staff member not found in this tenant', 404);
  }
  const existing = existingRows[0];

  const newName = params.name !== undefined ? params.name.trim() : existing.name;
  const newPhone = params.phone !== undefined ? params.phone.trim() : existing.phone;
  const newActive = params.isActive !== undefined ? Boolean(params.isActive) : existing.is_active;

  // Deactivation check: If deactivating, immediately revoke all active sessions! (DEC-025 Invariant)
  if (existing.is_active && !newActive) {
    await tx.execute(sql`
      UPDATE "staff_sessions"
      SET "revoked_at" = NOW(), "revocation_reason" = 'staff_deactivated'
      WHERE "staff_user_id" = ${params.staffUserId}::uuid
        AND "tenant_id" = ${params.tenantId}::uuid
        AND "revoked_at" IS NULL
    `);
  }

  await tx.execute(sql`
    UPDATE "staff_users"
    SET 
      "name" = ${newName},
      "phone" = ${newPhone},
      "is_active" = ${newActive}
    WHERE "id" = ${params.staffUserId}::uuid
      AND "tenant_id" = ${params.tenantId}::uuid
  `);

  await tx.execute(sql`
    INSERT INTO "role_audit_logs" (
      "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
    ) VALUES (
      ${params.tenantId}::uuid,
      NULL,
      'staff_member_updated',
      ${getActorUserId(params.actorPrincipal)}::uuid,
      ${params.staffUserId}::uuid,
      ${JSON.stringify({
    action: 'staff.update',
    previous: { name: existing.name, phone: existing.phone, isActive: existing.is_active },
    current: { name: newName, phone: newPhone, isActive: newActive },
  })}
    )
  `);

  const list = await listStaffOperation(tx, { tenantId: params.tenantId });
  const updated = list.find((s) => s.id === params.staffUserId);
  if (!updated) {
    throw new DomainError('staff_not_found', 'Staff member not found after update', 404);
  }
  return updated;
}

// ─────────────────────────────────────────────────────────────────────────────
// ADM-009: Sensitive-Action Approval Policies Administration
// ─────────────────────────────────────────────────────────────────────────────

export interface ApprovalPolicyAdminView {
  id: string;
  tenantId: string;
  outletId: string | null;
  outletName: string | null;
  actionType: string;
  isEnabled: boolean;
  thresholdAmountPaise: number | null;
  thresholdAmount?: number | null;
  currency: string;
  expiryMinutes: number;
  autoExpireMinutes?: number;
  requiredPermission: string;
  createdAt: string;
  updatedAt: string;
}

export async function listApprovalPoliciesOperation(
  tx: any,
  params: { tenantId: string; outletId?: string | undefined },
): Promise<ApprovalPolicyAdminView[]> {
  validateUuid(params.tenantId, 'tenantId');
  if (params.outletId) validateUuid(params.outletId, 'outletId');

  const outletFilter = params.outletId
    ? sql`AND (p."outlet_id" = ${params.outletId}::uuid OR p."outlet_id" IS NULL)`
    : sql``;

  const res: any = await tx.execute(sql`
    SELECT 
      p."id",
      p."tenant_id",
      p."outlet_id",
      o."name" AS "outlet_name",
      p."action_type",
      p."is_enabled",
      p."threshold_amount_paise",
      p."currency",
      p."expiry_minutes",
      p."required_permission",
      p."created_at",
      p."updated_at"
    FROM "approval_policies" p
    LEFT JOIN "outlets" o ON o."id" = p."outlet_id"
    WHERE p."tenant_id" = ${params.tenantId}::uuid
      ${outletFilter}
    ORDER BY p."action_type" ASC, p."outlet_id" ASC NULLS FIRST
  `);

  const rows = res.rows || res;
  return rows.map((r: any) => {
    const threshold =
      r.threshold_amount_paise !== null && r.threshold_amount_paise !== undefined
        ? Number(r.threshold_amount_paise)
        : null;
    const expiry = Number(r.expiry_minutes);
    return {
      id: r.id,
      tenantId: r.tenant_id,
      outletId: r.outlet_id || null,
      outletName: r.outlet_name || null,
      actionType: r.action_type,
      isEnabled: Boolean(r.is_enabled),
      thresholdAmountPaise: threshold,
      thresholdAmount: threshold,
      currency: r.currency,
      expiryMinutes: expiry,
      autoExpireMinutes: expiry,
      requiredPermission: r.required_permission,
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    };
  });
}

export async function updateApprovalPolicyOperation(
  tx: any,
  params: {
    tenantId: string;
    policyId: string;
    isEnabled?: boolean | undefined;
    thresholdAmountPaise?: number | null | undefined;
    expiryMinutes?: number | undefined;
    requiredPermission?: string | undefined;
    actorPrincipal: StaffPrincipal;
  },
): Promise<ApprovalPolicyAdminView> {
  validateUuid(params.tenantId, 'tenantId');

  await assertAdminPermission(tx, {
    principal: params.actorPrincipal,
    permission: 'approvals.policy.manage',
    tenantId: params.tenantId,
  });

  const isUuid = UUID_REGEX.test(params.policyId);

  const existingRes: any = await tx.execute(
    isUuid
      ? sql`
          SELECT * FROM "approval_policies"
          WHERE "id" = ${params.policyId}::uuid
            AND "tenant_id" = ${params.tenantId}::uuid
          FOR UPDATE
        `
      : sql`
          SELECT * FROM "approval_policies"
          WHERE "action_type" = ${params.policyId}
            AND "tenant_id" = ${params.tenantId}::uuid
          ORDER BY "outlet_id" ASC NULLS FIRST
          LIMIT 1
          FOR UPDATE
        `
  );
  const existingRows = existingRes.rows || existingRes;
  if (!existingRows || existingRows.length === 0) {
    throw new DomainError('policy_not_found', 'Approval policy not found in this tenant', 404);
  }
  const existing = existingRows[0];
  const actualPolicyId = existing.id;

  const newEnabled = params.isEnabled !== undefined ? Boolean(params.isEnabled) : existing.is_enabled;

  let newThresholdPaise = existing.threshold_amount_paise !== null ? Number(existing.threshold_amount_paise) : null;
  if (params.thresholdAmountPaise !== undefined) {
    if (params.thresholdAmountPaise !== null) {
      if (
        typeof params.thresholdAmountPaise !== 'number' ||
        !Number.isInteger(params.thresholdAmountPaise) ||
        params.thresholdAmountPaise < 0
      ) {
        throw new DomainError('invalid_threshold', 'Threshold must be a non-negative integer in paise', 400);
      }
      newThresholdPaise = params.thresholdAmountPaise;
    } else {
      newThresholdPaise = null;
    }
  }

  let newExpiryMinutes = Number(existing.expiry_minutes);
  if (params.expiryMinutes !== undefined) {
    if (
      typeof params.expiryMinutes !== 'number' ||
      !Number.isInteger(params.expiryMinutes) ||
      params.expiryMinutes < 5 ||
      params.expiryMinutes > 1440
    ) {
      throw new DomainError('invalid_expiry', 'Expiry minutes must be an integer between 5 and 1440 (24h)', 400);
    }
    newExpiryMinutes = params.expiryMinutes;
  }

  let newPermission = existing.required_permission;
  if (params.requiredPermission !== undefined) {
    if (!params.requiredPermission || typeof params.requiredPermission !== 'string') {
      throw new DomainError('invalid_permission', 'Required permission must be a valid identifier', 400);
    }
    newPermission = params.requiredPermission.trim();
  }

  await tx.execute(sql`
    UPDATE "approval_policies"
    SET 
      "is_enabled" = ${newEnabled},
      "threshold_amount_paise" = ${newThresholdPaise !== null ? sql`${newThresholdPaise}::bigint` : sql`NULL`},
      "expiry_minutes" = ${newExpiryMinutes},
      "required_permission" = ${newPermission},
      "updated_by" = ${getActorUserId(params.actorPrincipal)}::uuid,
      "updated_at" = NOW()
    WHERE "id" = ${actualPolicyId}::uuid
      AND "tenant_id" = ${params.tenantId}::uuid
  `);

  await tx.execute(sql`
    INSERT INTO "role_audit_logs" (
      "tenant_id", "outlet_id", "action", "actor_id", "target_id", "details"
    ) VALUES (
      ${params.tenantId}::uuid,
      ${existing.outlet_id ? sql`${existing.outlet_id}::uuid` : sql`NULL`},
      'approval_policy_updated',
      ${getActorUserId(params.actorPrincipal)}::uuid,
      ${actualPolicyId}::uuid,
      ${JSON.stringify({
    action: 'policy.update',
    actionType: existing.action_type,
    previous: {
      isEnabled: existing.is_enabled,
      thresholdAmountPaise: existing.threshold_amount_paise,
      expiryMinutes: existing.expiry_minutes,
    },
    current: {
      isEnabled: newEnabled,
      thresholdAmountPaise: newThresholdPaise,
      expiryMinutes: newExpiryMinutes,
    },
  })}
    )
  `);

  const list = await listApprovalPoliciesOperation(tx, { tenantId: params.tenantId });
  const updated = list.find((p) => p.id === actualPolicyId);
  if (!updated) {
    throw new DomainError('policy_not_found', 'Approval policy not found after update', 404);
  }
  return updated;
}
