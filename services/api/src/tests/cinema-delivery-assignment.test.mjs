/**
 * services/api/src/tests/cinema-delivery-assignment.test.mjs
 *
 * PO-DIR-CINEMA-DELIVERY-ASSIGNMENT-IMPLEMENTATION-01
 * Verifies:
 *  1-5.   Outlet-scoped eligible delivery staff discovery, cross-tenant/cross-outlet/inactive/role isolation
 *  6-9.   Handover recipient acknowledgement (PIN verification), dual-identity audit, multi-ticket consistency
 *  10-11. Unauthorized vs authorized manager reassignment with audit
 *  12-14. Final delivery ownership, manager override with reason, delivered_by_staff_id attribution
 *  15-19. Duplicate handover protection, cinema session_id = NULL, DineIn regression, status projection & receipt auth
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { sql } from 'drizzle-orm';
import { buildTestServer } from './test-server.ts';
import { withStaffAuthResolutionTransaction } from '../../../../packages/db/src/infra/transaction-context.ts';

const MIGRATIONS_DIR = path.resolve('packages/db/migrations');
const JOURNAL_PATH = path.join(MIGRATIONS_DIR, 'meta', '_journal.json');

const TENANT_A = '94000000-0000-4000-8000-000000000001';
const TENANT_B = '94000000-0000-4000-8000-000000000002';

const OUTLET_CINEMA = '94100000-0000-4000-8000-000000000001';
const OUTLET_DINEIN = '94100000-0000-4000-8000-000000000002';
const OUTLET_B1 = '94100000-0000-4000-8000-000000000003';

const STATION_CINEMA_1 = '94150000-0000-4000-8000-000000000001';
const STATION_CINEMA_2 = '94150000-0000-4000-8000-000000000002';
const STATION_DINEIN = '94150000-0000-4000-8000-000000000003';

const SCREEN_1 = '94160000-0000-4000-8000-000000000001';
const CTX_CINEMA = '94180000-0000-4000-8000-000000000001';
const CTX_DINEIN = '94180000-0000-4000-8000-000000000002';

const MENU_CAT = '94170000-0000-4000-8000-000000000001';
const MENU_ITEM = '94170000-0000-4000-8000-000000000002';

const STAFF = {
  ALICE_BO: { id: '94200000-0000-4000-8000-000000000001', auth: '94300000-0000-4000-8000-000000000001' },
  RUNNER_1: { id: '94200000-0000-4000-8000-000000000002', auth: '94300000-0000-4000-8000-000000000002' },
  RUNNER_2: { id: '94200000-0000-4000-8000-000000000003', auth: '94300000-0000-4000-8000-000000000003' },
  GENERIC_CASHIER: { id: '94200000-0000-4000-8000-000000000008', auth: '94300000-0000-4000-8000-000000000008' },
  GENERIC_STAFF: { id: '94200000-0000-4000-8000-000000000009', auth: '94300000-0000-4000-8000-000000000009' },
  REST_MGR_NO_PERM: { id: '94200000-0000-4000-8000-000000000010', auth: '94300000-0000-4000-8000-000000000010' },
  SHIFT_SUP_NO_PERM: { id: '94200000-0000-4000-8000-000000000011', auth: '94300000-0000-4000-8000-000000000011' },
  MGR_WITH_PERM: { id: '94200000-0000-4000-8000-000000000012', auth: '94300000-0000-4000-8000-000000000012' },
  KITCHEN_COOK: { id: '94200000-0000-4000-8000-000000000004', auth: '94300000-0000-4000-8000-000000000004' },
  INACTIVE_RUNNER: { id: '94200000-0000-4000-8000-000000000005', auth: '94300000-0000-4000-8000-000000000005' },
  OTHER_OUTLET_RUNNER: { id: '94200000-0000-4000-8000-000000000006', auth: '94300000-0000-4000-8000-000000000006' },
  TENANT_B_RUNNER: { id: '94200000-0000-4000-8000-000000000007', auth: '94300000-0000-4000-8000-000000000007' },
};

describe('Cinema Delivery Staff Assignment & Dual-Identity Handover', () => {
  let pg;
  let db;
  let seq = 1;

  before(async () => {
    pg = new PGlite();
    db = drizzle(pg);

    await pg.exec(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'asso_app_user') THEN
          CREATE ROLE asso_app_user NOLOGIN;
        END IF;
      END $$;
    `);

    const journal = JSON.parse(fs.readFileSync(JOURNAL_PATH, 'utf8'));
    for (const entry of journal.entries) {
      const sqlContent = fs.readFileSync(path.join(MIGRATIONS_DIR, `${entry.tag}.sql`), 'utf8');
      const statements = sqlContent
        .split('--> statement-breakpoint')
        .map((s) => s.trim())
        .filter(Boolean);
      for (const stmt of statements) {
        await pg.exec(stmt);
      }
    }

    await db.execute(sql`
      INSERT INTO "tenants" ("id", "name", "slug", "status") VALUES
        (${TENANT_A}::uuid, 'Cinema A', 'cinema-a-da', 'Active'),
        (${TENANT_B}::uuid, 'Cinema B', 'cinema-b-da', 'Active')
    `);

    await db.execute(sql`
      INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone", "currency", "tax_enabled", "is_active", "kds_handover_mode", "universal_cinema_enabled") VALUES
        (${OUTLET_CINEMA}::uuid, ${TENANT_A}::uuid, 'Cinema Outlet', 'Asia/Kolkata', 'INR', false, true, 'EXPEDITER_CONTROLLED', true),
        (${OUTLET_DINEIN}::uuid, ${TENANT_A}::uuid, 'DineIn Outlet', 'Asia/Kolkata', 'INR', false, true, 'EXPEDITER_CONTROLLED', false),
        (${OUTLET_B1}::uuid, ${TENANT_B}::uuid, 'Tenant B Cinema', 'Asia/Kolkata', 'INR', false, true, 'EXPEDITER_CONTROLLED', true)
    `);

    await db.execute(sql`
      INSERT INTO "kitchen_stations" ("id", "tenant_id", "outlet_id", "station_code", "station_name", "station_type", "is_active") VALUES
        (${STATION_CINEMA_1}::uuid, ${TENANT_A}::uuid, ${OUTLET_CINEMA}::uuid, 'CIN-EXPO', 'Cinema Expediter', 'EXPEDITER', true),
        (${STATION_CINEMA_2}::uuid, ${TENANT_A}::uuid, ${OUTLET_CINEMA}::uuid, 'CIN-HOT', 'Cinema Hot Kitchen', 'PREPARATION', true),
        (${STATION_DINEIN}::uuid, ${TENANT_A}::uuid, ${OUTLET_DINEIN}::uuid, 'DIN-EXPO', 'DineIn Expediter', 'EXPEDITER', true)
    `);

    await db.execute(sql`
      INSERT INTO "cinema_screens" ("id", "tenant_id", "outlet_id", "screen_code", "screen_label", "is_active") VALUES
        (${SCREEN_1}::uuid, ${TENANT_A}::uuid, ${OUTLET_CINEMA}::uuid, 'SCR-1', 'Screen 1', true)
    `);

    await db.execute(sql`
      INSERT INTO "service_contexts" ("id", "tenant_id", "outlet_id", "label", "context_type", "uses_table_session", "context_generation", "is_active") VALUES
        (${CTX_CINEMA}::uuid, ${TENANT_A}::uuid, ${OUTLET_CINEMA}::uuid, 'Cinema Universal', 'Takeaway', false, 1, true),
        (${CTX_DINEIN}::uuid, ${TENANT_A}::uuid, ${OUTLET_DINEIN}::uuid, 'Table 5', 'DineIn', true, 1, true)
    `);

    await db.execute(sql`
      INSERT INTO "menu_categories" ("id", "tenant_id", "name", "display_order", "is_active") VALUES
        (${MENU_CAT}::uuid, ${TENANT_A}::uuid, 'Snacks', 1, true)
    `);
    await db.execute(sql`
      INSERT INTO "menu_items" ("id", "tenant_id", "category_id", "name", "master_price_paise", "is_active") VALUES
        (${MENU_ITEM}::uuid, ${TENANT_A}::uuid, ${MENU_CAT}::uuid, 'Popcorn Combo', 25000, true)
    `);

    await db.execute(sql`
      INSERT INTO "staff_users" ("id", "tenant_id", "name", "email", "role", "is_active", "supabase_user_id", "is_email_verified", "requires_verification") VALUES
        (${STAFF.ALICE_BO.id}::uuid, ${TENANT_A}::uuid, 'Alice Manager', 'alice@da.local', 'Manager', true, ${STAFF.ALICE_BO.auth}::uuid, true, false),
        (${STAFF.RUNNER_1.id}::uuid, ${TENANT_A}::uuid, 'Runner One', 'runner1@da.local', 'Staff', true, ${STAFF.RUNNER_1.auth}::uuid, true, false),
        (${STAFF.RUNNER_2.id}::uuid, ${TENANT_A}::uuid, 'Runner Two', 'runner2@da.local', 'Cashier', true, ${STAFF.RUNNER_2.auth}::uuid, true, false),
        (${STAFF.GENERIC_CASHIER.id}::uuid, ${TENANT_A}::uuid, 'Generic Cashier', 'gencash@da.local', 'Cashier', true, ${STAFF.GENERIC_CASHIER.auth}::uuid, true, false),
        (${STAFF.GENERIC_STAFF.id}::uuid, ${TENANT_A}::uuid, 'Generic Staff', 'genstaff@da.local', 'Staff', true, ${STAFF.GENERIC_STAFF.auth}::uuid, true, false),
        (${STAFF.REST_MGR_NO_PERM.id}::uuid, ${TENANT_A}::uuid, 'RestMgr NoPerm', 'rm.noperm@da.local', 'Manager', true, ${STAFF.REST_MGR_NO_PERM.auth}::uuid, true, false),
        (${STAFF.SHIFT_SUP_NO_PERM.id}::uuid, ${TENANT_A}::uuid, 'ShiftSup NoPerm', 'ss.noperm@da.local', 'Manager', true, ${STAFF.SHIFT_SUP_NO_PERM.auth}::uuid, true, false),
        (${STAFF.MGR_WITH_PERM.id}::uuid, ${TENANT_A}::uuid, 'Manager WithPerm', 'mgr.perm@da.local', 'Manager', true, ${STAFF.MGR_WITH_PERM.auth}::uuid, true, false),
        (${STAFF.KITCHEN_COOK.id}::uuid, ${TENANT_A}::uuid, 'Cook Ken', 'cook@da.local', 'Kitchen', true, ${STAFF.KITCHEN_COOK.auth}::uuid, true, false),
        (${STAFF.INACTIVE_RUNNER.id}::uuid, ${TENANT_A}::uuid, 'Inactive Runner', 'inactive@da.local', 'Staff', false, ${STAFF.INACTIVE_RUNNER.auth}::uuid, true, false),
        (${STAFF.OTHER_OUTLET_RUNNER.id}::uuid, ${TENANT_A}::uuid, 'DineIn Runner', 'other@da.local', 'Staff', true, ${STAFF.OTHER_OUTLET_RUNNER.auth}::uuid, true, false),
        (${STAFF.TENANT_B_RUNNER.id}::uuid, ${TENANT_B}::uuid, 'Tenant B Runner', 'tb@da.local', 'Staff', true, ${STAFF.TENANT_B_RUNNER.auth}::uuid, true, false)
    `);

    await db.execute(sql`
      INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id") VALUES
        (${TENANT_A}::uuid, ${STAFF.ALICE_BO.id}::uuid, ${OUTLET_CINEMA}::uuid),
        (${TENANT_A}::uuid, ${STAFF.ALICE_BO.id}::uuid, ${OUTLET_DINEIN}::uuid),
        (${TENANT_A}::uuid, ${STAFF.RUNNER_1.id}::uuid, ${OUTLET_CINEMA}::uuid),
        (${TENANT_A}::uuid, ${STAFF.RUNNER_2.id}::uuid, ${OUTLET_CINEMA}::uuid),
        (${TENANT_A}::uuid, ${STAFF.GENERIC_CASHIER.id}::uuid, ${OUTLET_CINEMA}::uuid),
        (${TENANT_A}::uuid, ${STAFF.GENERIC_STAFF.id}::uuid, ${OUTLET_CINEMA}::uuid),
        (${TENANT_A}::uuid, ${STAFF.REST_MGR_NO_PERM.id}::uuid, ${OUTLET_CINEMA}::uuid),
        (${TENANT_A}::uuid, ${STAFF.SHIFT_SUP_NO_PERM.id}::uuid, ${OUTLET_CINEMA}::uuid),
        (${TENANT_A}::uuid, ${STAFF.MGR_WITH_PERM.id}::uuid, ${OUTLET_CINEMA}::uuid),
        (${TENANT_A}::uuid, ${STAFF.KITCHEN_COOK.id}::uuid, ${OUTLET_CINEMA}::uuid),
        (${TENANT_A}::uuid, ${STAFF.INACTIVE_RUNNER.id}::uuid, ${OUTLET_CINEMA}::uuid),
        (${TENANT_A}::uuid, ${STAFF.OTHER_OUTLET_RUNNER.id}::uuid, ${OUTLET_DINEIN}::uuid),
        (${TENANT_B}::uuid, ${STAFF.TENANT_B_RUNNER.id}::uuid, ${OUTLET_B1}::uuid)
    `);

    const TPL_A_BO = '94400000-0000-4000-8000-000000000001';
    const TPL_A_RUNNER = '94400000-0000-4000-8000-000000000002';
    const TPL_A_CASHIER = '94400000-0000-4000-8000-000000000003';
    const TPL_A_KITCHEN = '94400000-0000-4000-8000-000000000004';
    const TPL_B_BO = '94400000-0000-4000-8000-000000000005';
    const TPL_A_GENERIC_STAFF = '94400000-0000-4000-8000-000000000006';
    const TPL_A_RM = '94400000-0000-4000-8000-000000000007';
    const TPL_A_SS = '94400000-0000-4000-8000-000000000008';
    const TPL_A_MGR_PERM = '94400000-0000-4000-8000-000000000009';
    await db.execute(sql`
      INSERT INTO "permissions" ("id", "name", "category", "description")
      VALUES ('seat_delivery.receive', 'Receive Seat Delivery', 'cinema', 'Receive cinema SeatDelivery handovers and confirm seat delivery')
      ON CONFLICT ("id") DO NOTHING
    `);
    await db.execute(sql`
      INSERT INTO "role_templates" ("id", "tenant_id", "role_name", "description", "role_type", "is_system_template", "is_enabled") VALUES
        (${TPL_A_BO}::uuid, ${TENANT_A}::uuid, 'BusinessOwner', 'System BO', 'system', true, true),
        (${TPL_A_RUNNER}::uuid, ${TENANT_A}::uuid, 'CinemaRunner', 'Authorized Cinema Runner', 'custom', false, true),
        (${TPL_A_CASHIER}::uuid, ${TENANT_A}::uuid, 'Cashier', 'Generic Cashier without delivery perm', 'system', true, true),
        (${TPL_A_GENERIC_STAFF}::uuid, ${TENANT_A}::uuid, 'Staff', 'Generic Staff without delivery perm', 'system', true, true),
        (${TPL_A_RM}::uuid, ${TENANT_A}::uuid, 'RestaurantManager', 'RM without delivery perm', 'system', true, true),
        (${TPL_A_SS}::uuid, ${TENANT_A}::uuid, 'ShiftSupervisor', 'SS without delivery perm', 'system', true, true),
        (${TPL_A_MGR_PERM}::uuid, ${TENANT_A}::uuid, 'CinemaDeliveryManager', 'Manager with delivery perm', 'custom', false, true),
        (${TPL_A_KITCHEN}::uuid, ${TENANT_A}::uuid, 'Kitchen', 'System Kitchen', 'system', true, true),
        (${TPL_B_BO}::uuid, ${TENANT_B}::uuid, 'BusinessOwner', 'Tenant B BO', 'system', true, true)
    `);
    await db.execute(sql`
      INSERT INTO "role_permissions" ("tenant_id", "role_template_id", "permission_id") VALUES
        (${TENANT_A}::uuid, ${TPL_A_RUNNER}::uuid, 'seat_delivery.receive'),
        (${TENANT_A}::uuid, ${TPL_A_MGR_PERM}::uuid, 'seat_delivery.receive')
    `);
    await db.execute(sql`
      INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status", "assigned_by") VALUES
        (${TENANT_A}::uuid, ${STAFF.ALICE_BO.id}::uuid, ${TPL_A_BO}::uuid, NULL, 'active', ${STAFF.ALICE_BO.id}::uuid),
        (${TENANT_A}::uuid, ${STAFF.RUNNER_1.id}::uuid, ${TPL_A_RUNNER}::uuid, ${OUTLET_CINEMA}::uuid, 'active', ${STAFF.ALICE_BO.id}::uuid),
        (${TENANT_A}::uuid, ${STAFF.RUNNER_2.id}::uuid, ${TPL_A_RUNNER}::uuid, ${OUTLET_CINEMA}::uuid, 'active', ${STAFF.ALICE_BO.id}::uuid),
        (${TENANT_A}::uuid, ${STAFF.GENERIC_CASHIER.id}::uuid, ${TPL_A_CASHIER}::uuid, ${OUTLET_CINEMA}::uuid, 'active', ${STAFF.ALICE_BO.id}::uuid),
        (${TENANT_A}::uuid, ${STAFF.GENERIC_STAFF.id}::uuid, ${TPL_A_GENERIC_STAFF}::uuid, ${OUTLET_CINEMA}::uuid, 'active', ${STAFF.ALICE_BO.id}::uuid),
        (${TENANT_A}::uuid, ${STAFF.REST_MGR_NO_PERM.id}::uuid, ${TPL_A_RM}::uuid, ${OUTLET_CINEMA}::uuid, 'active', ${STAFF.ALICE_BO.id}::uuid),
        (${TENANT_A}::uuid, ${STAFF.SHIFT_SUP_NO_PERM.id}::uuid, ${TPL_A_SS}::uuid, ${OUTLET_CINEMA}::uuid, 'active', ${STAFF.ALICE_BO.id}::uuid),
        (${TENANT_A}::uuid, ${STAFF.MGR_WITH_PERM.id}::uuid, ${TPL_A_MGR_PERM}::uuid, ${OUTLET_CINEMA}::uuid, 'active', ${STAFF.ALICE_BO.id}::uuid),
        (${TENANT_A}::uuid, ${STAFF.KITCHEN_COOK.id}::uuid, ${TPL_A_KITCHEN}::uuid, ${OUTLET_CINEMA}::uuid, 'active', ${STAFF.ALICE_BO.id}::uuid),
        (${TENANT_A}::uuid, ${STAFF.INACTIVE_RUNNER.id}::uuid, ${TPL_A_RUNNER}::uuid, ${OUTLET_CINEMA}::uuid, 'active', ${STAFF.ALICE_BO.id}::uuid),
        (${TENANT_A}::uuid, ${STAFF.OTHER_OUTLET_RUNNER.id}::uuid, ${TPL_A_RUNNER}::uuid, ${OUTLET_DINEIN}::uuid, 'active', ${STAFF.ALICE_BO.id}::uuid),
        (${TENANT_B}::uuid, ${STAFF.TENANT_B_RUNNER.id}::uuid, ${TPL_B_BO}::uuid, NULL, 'active', ${STAFF.TENANT_B_RUNNER.id}::uuid)
    `);

    const salt = 'da-pin-salt';
    const hash1 = crypto.scryptSync('1111', salt, 64).toString('hex');
    const hash2 = crypto.scryptSync('2222', salt, 64).toString('hex');
    const hashCook = crypto.scryptSync('3333', salt, 64).toString('hex');
    await db.execute(sql`
      INSERT INTO "staff_operator_credentials" ("tenant_id", "staff_user_id", "pin_hash", "pin_salt") VALUES
        (${TENANT_A}::uuid, ${STAFF.ALICE_BO.id}::uuid, ${hash1}, ${salt}),
        (${TENANT_A}::uuid, ${STAFF.RUNNER_1.id}::uuid, ${hash1}, ${salt}),
        (${TENANT_A}::uuid, ${STAFF.RUNNER_2.id}::uuid, ${hash2}, ${salt}),
        (${TENANT_A}::uuid, ${STAFF.GENERIC_CASHIER.id}::uuid, ${hash1}, ${salt}),
        (${TENANT_A}::uuid, ${STAFF.GENERIC_STAFF.id}::uuid, ${hash1}, ${salt}),
        (${TENANT_A}::uuid, ${STAFF.REST_MGR_NO_PERM.id}::uuid, ${hash1}, ${salt}),
        (${TENANT_A}::uuid, ${STAFF.SHIFT_SUP_NO_PERM.id}::uuid, ${hash1}, ${salt}),
        (${TENANT_A}::uuid, ${STAFF.MGR_WITH_PERM.id}::uuid, ${hash1}, ${salt}),
        (${TENANT_A}::uuid, ${STAFF.KITCHEN_COOK.id}::uuid, ${hashCook}, ${salt}),
        (${TENANT_A}::uuid, ${STAFF.INACTIVE_RUNNER.id}::uuid, ${hash1}, ${salt}),
        (${TENANT_A}::uuid, ${STAFF.OTHER_OUTLET_RUNNER.id}::uuid, ${hash1}, ${salt}),
        (${TENANT_B}::uuid, ${STAFF.TENANT_B_RUNNER.id}::uuid, ${hash1}, ${salt})
    `);
  });

  after(async () => {
    await pg.close();
  });

  async function resolvePrincipal(authId) {
    const { principal } = await withStaffAuthResolutionTransaction(db, {
      supabaseUserId: authId,
      providerSessionId: crypto.randomUUID(),
      activityType: 'qualifying_user_action',
      authTime: Math.floor(Date.now() / 1000),
    });
    return principal;
  }

  async function seedCinemaOrder({ seatNumber = 'D1', multiTicket = false, fulfillmentMode = 'SeatDelivery' } = {}) {
    const orderId = crypto.randomUUID();
    const billId = crypto.randomUUID();
    const lineId = crypto.randomUUID();
    const ticketId1 = crypto.randomUUID();
    const ticketItemId1 = crypto.randomUUID();
    const ticketId2 = multiTicket ? crypto.randomUUID() : null;
    const ticketItemId2 = multiTicket ? crypto.randomUUID() : null;
    const trackingToken = crypto.randomUUID();
    const isCinema = fulfillmentMode === 'SeatDelivery';
    const outletId = isCinema ? OUTLET_CINEMA : OUTLET_DINEIN;
    const ctxId = isCinema ? CTX_CINEMA : CTX_DINEIN;
    const station1 = isCinema ? STATION_CINEMA_1 : STATION_DINEIN;
    const dailyNum = seq++;

    await db.execute(sql`
      INSERT INTO "bills" ("id", "tenant_id", "outlet_id", "total_payable_paise", "round_off_paise")
      VALUES (${billId}::uuid, ${TENANT_A}::uuid, ${outletId}::uuid, 25000, 0)
    `);
    await db.execute(sql`
      INSERT INTO "orders" (
        "id", "tenant_id", "outlet_id", "context_id", "bill_id", "order_type", "status",
        "business_date", "daily_order_number", "subtotal_paise", "tax_paise", "total_paise",
        "released_at", "accepted_at", "tracking_token", "fulfillment_mode",
        "screen_id", "screen_label", "seat_number", "session_id"
      ) VALUES (
        ${orderId}::uuid, ${TENANT_A}::uuid, ${outletId}::uuid, ${ctxId}::uuid, ${billId}::uuid, ${isCinema ? 'Takeaway' : 'DineIn'}, 'Released',
        '2026-12-30', ${dailyNum}, 25000, 0, 25000,
        NOW(), NOW(), ${trackingToken}, ${fulfillmentMode},
        ${isCinema ? sql`${SCREEN_1}::uuid` : sql`NULL`},
        ${isCinema ? sql`'Screen 1'` : sql`NULL`},
        ${isCinema ? sql`${seatNumber}` : sql`NULL`},
        NULL
      )
    `);
    await db.execute(sql`
      INSERT INTO "order_lines" ("id", "tenant_id", "order_id", "menu_item_id", "snapshot_item_name", "snapshot_base_price_paise", "quantity", "line_subtotal_paise")
      VALUES (${lineId}::uuid, ${TENANT_A}::uuid, ${orderId}::uuid, ${MENU_ITEM}::uuid, 'Popcorn Combo', 25000, 1, 25000)
    `);
    await db.execute(sql`
      INSERT INTO "kitchen_tickets" ("id", "tenant_id", "outlet_id", "order_id", "station_id", "ticket_sequence", "business_date", "status")
      VALUES (${ticketId1}::uuid, ${TENANT_A}::uuid, ${outletId}::uuid, ${orderId}::uuid, ${station1}::uuid, ${dailyNum}, '2026-12-30', 'Ready')
    `);
    await db.execute(sql`
      INSERT INTO "kitchen_ticket_items" (
        "id", "tenant_id", "ticket_id", "order_line_id", "item_name",
        "status", "ordered_quantity", "prepared_quantity", "handed_over_quantity", "cancelled_quantity", "awaiting_fulfillment_quantity"
      ) VALUES (
        ${ticketItemId1}::uuid, ${TENANT_A}::uuid, ${ticketId1}::uuid, ${lineId}::uuid, 'Popcorn Combo',
        'Ready', 1, 1, 0, 0, 1
      )
    `);
    if (multiTicket && ticketId2 && ticketItemId2) {
      await db.execute(sql`
        INSERT INTO "kitchen_tickets" ("id", "tenant_id", "outlet_id", "order_id", "station_id", "ticket_sequence", "business_date", "status")
        VALUES (${ticketId2}::uuid, ${TENANT_A}::uuid, ${outletId}::uuid, ${orderId}::uuid, ${STATION_CINEMA_2}::uuid, ${dailyNum + 100}, '2026-12-30', 'Ready')
      `);
      await db.execute(sql`
        INSERT INTO "kitchen_ticket_items" (
          "id", "tenant_id", "ticket_id", "order_line_id", "item_name",
          "status", "ordered_quantity", "prepared_quantity", "handed_over_quantity", "cancelled_quantity", "awaiting_fulfillment_quantity"
        ) VALUES (
          ${ticketItemId2}::uuid, ${TENANT_A}::uuid, ${ticketId2}::uuid, ${lineId}::uuid, 'Popcorn Combo Part 2',
          'Ready', 1, 1, 0, 0, 1
        )
      `);
    }
    return { orderId, billId, ticketId1, ticketItemId1, ticketId2, ticketItemId2, trackingToken, outletId };
  }

  it('1-3. Lists only active, outlet-assigned, role-authorized delivery staff and isolates tenants & outlets without leaking secrets', async () => {
    const alice = await resolvePrincipal(STAFF.ALICE_BO.auth);
    const tb = await resolvePrincipal(STAFF.TENANT_B_RUNNER.auth);

    const server = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: alice });
    try {
      const res = await server.inject({ method: 'GET', url: `/staff/v1/outlets/${OUTLET_CINEMA}/kds/delivery-staff` });
      assert.equal(res.statusCode, 200);
      const body = JSON.parse(res.body);
      const ids = body.staff.map((s) => s.id);
      assert.equal(ids.includes(STAFF.RUNNER_1.id), true);
      assert.equal(ids.includes(STAFF.RUNNER_2.id), true);
      assert.equal(ids.includes(STAFF.MGR_WITH_PERM.id), true);
      // Excluded: managers without seat_delivery.receive, Kitchen role, generic Cashier/Staff without seat_delivery.receive, inactive, other-outlet, tenant B
      assert.equal(ids.includes(STAFF.ALICE_BO.id), false);
      assert.equal(ids.includes(STAFF.REST_MGR_NO_PERM.id), false);
      assert.equal(ids.includes(STAFF.SHIFT_SUP_NO_PERM.id), false);
      assert.equal(ids.includes(STAFF.KITCHEN_COOK.id), false);
      assert.equal(ids.includes(STAFF.GENERIC_CASHIER.id), false);
      assert.equal(ids.includes(STAFF.GENERIC_STAFF.id), false);
      assert.equal(ids.includes(STAFF.INACTIVE_RUNNER.id), false);
      assert.equal(ids.includes(STAFF.OTHER_OUTLET_RUNNER.id), false);
      assert.equal(ids.includes(STAFF.TENANT_B_RUNNER.id), false);
      // No secret/PII leakage
      for (const s of body.staff) {
        assert.equal('pin_hash' in s, false);
        assert.equal('pin_salt' in s, false);
        assert.equal('email' in s, false);
      }
    } finally {
      await server.close();
    }

    // Cross-tenant access denied
    const tbServer = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: tb });
    try {
      const crossRes = await tbServer.inject({ method: 'GET', url: `/staff/v1/outlets/${OUTLET_CINEMA}/kds/delivery-staff` });
      assert.equal(crossRes.statusCode, 403);
    } finally {
      await tbServer.close();
    }
  });

  it('4-7. Rejects inactive staff, unauthorized roles without seat_delivery.receive, and missing recipient on SeatDelivery assignment', async () => {
    const alice = await resolvePrincipal(STAFF.ALICE_BO.auth);
    const fx = await seedCinemaOrder({ seatNumber: 'D2' });
    const server = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: alice });
    try {
      // Missing recipient
      const rMissing = await server.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/kds/tickets/${fx.ticketId1}/handover`,
      });
      assert.equal(rMissing.statusCode, 400);
      assert.equal(JSON.parse(rMissing.body).error.code, 'receiving_staff_required');

      // Inactive staff
      const rInactive = await server.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/kds/tickets/${fx.ticketId1}/handover`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ receivingStaffId: STAFF.INACTIVE_RUNNER.id }),
      });
      assert.equal(rInactive.statusCode, 403);

      // Cross-outlet staff
      const rOtherOutlet = await server.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/kds/tickets/${fx.ticketId1}/handover`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ receivingStaffId: STAFF.OTHER_OUTLET_RUNNER.id }),
      });
      assert.equal(rOtherOutlet.statusCode, 403);

      // Unauthorized role (Kitchen)
      const rKitchen = await server.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/kds/tickets/${fx.ticketId1}/handover`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ receivingStaffId: STAFF.KITCHEN_COOK.id }),
      });
      assert.equal(rKitchen.statusCode, 403);
      assert.equal(JSON.parse(rKitchen.body).error.code, 'seat_delivery_unauthorized');

      // Generic Cashier, Generic Staff, and Managers WITHOUT seat_delivery.receive are rejected as recipients
      for (const unauthorizedRecipientId of [
        STAFF.GENERIC_CASHIER.id,
        STAFF.GENERIC_STAFF.id,
        STAFF.ALICE_BO.id,
        STAFF.REST_MGR_NO_PERM.id,
        STAFF.SHIFT_SUP_NO_PERM.id,
      ]) {
        const rGen = await server.inject({
          method: 'POST',
          url: `/staff/v1/outlets/${OUTLET_CINEMA}/kds/tickets/${fx.ticketId1}/handover`,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ receivingStaffId: unauthorizedRecipientId }),
        });
        assert.equal(rGen.statusCode, 403);
        assert.equal(JSON.parse(rGen.body).error.code, 'seat_delivery_unauthorized');
      }

      // Manager WITH explicit seat_delivery.receive IS allowed as recipient (without PIN)
      const rMgrWithPerm = await server.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/kds/tickets/${fx.ticketId1}/handover`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ receivingStaffId: STAFF.MGR_WITH_PERM.id }),
      });
      assert.equal(rMgrWithPerm.statusCode, 200);
      assert.equal(JSON.parse(rMgrWithPerm.body).ticket.deliveryAssignmentAcceptedAt, null);
    } finally {
      await server.close();
    }
  });

  it('8-9, 15. Assigns without PIN, records audit, enforces multi-ticket consistency, and blocks duplicate handover', async () => {
    const alice = await resolvePrincipal(STAFF.ALICE_BO.auth);
    const fx = await seedCinemaOrder({ seatNumber: 'D3', multiTicket: true });
    const server = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: alice });
    try {
      // First ticket assigned to RUNNER_1 WITHOUT PIN
      const ho1 = await server.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/kds/tickets/${fx.ticketId1}/items/${fx.ticketItemId1}/handover`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ handoverQuantity: 1, receivingStaffId: STAFF.RUNNER_1.id }),
      });
      assert.equal(ho1.statusCode, 200);
      assert.equal(JSON.parse(ho1.body).ticket.assignedDeliveryStaffId, STAFF.RUNNER_1.id);
      assert.equal(JSON.parse(ho1.body).ticket.deliveryAssignmentAcceptedAt, null);

      // Duplicate handover on already handed over ticket fails with 409
      const dupHo = await server.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/kds/tickets/${fx.ticketId1}/handover`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ receivingStaffId: STAFF.RUNNER_1.id }),
      });
      assert.equal(dupHo.statusCode, 409);

      // Second ticket with DIFFERENT runner fails with 409 delivery_staff_mismatch
      const ho2Mismatch = await server.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/kds/tickets/${fx.ticketId2}/handover`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ receivingStaffId: STAFF.RUNNER_2.id }),
      });
      assert.equal(ho2Mismatch.statusCode, 409);
      assert.equal(JSON.parse(ho2Mismatch.body).error.code, 'delivery_staff_mismatch');

      // Second ticket with SAME runner succeeds
      const ho2Ok = await server.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/kds/tickets/${fx.ticketId2}/handover`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ receivingStaffId: STAFF.RUNNER_1.id }),
      });
      assert.equal(ho2Ok.statusCode, 200);

      // Verify assignment audit in kitchen_ticket_events
      const evRes = await db.execute(sql`
        SELECT actor_staff_id, payload
        FROM kitchen_ticket_events
        WHERE ticket_id = ${fx.ticketId1}::uuid AND event_type = 'STATUS_CHANGED'
        ORDER BY created_at DESC LIMIT 1
      `);
      const ev = (evRes.rows || evRes)[0];
      assert.equal(ev.actor_staff_id, STAFF.ALICE_BO.id);
      const payload = typeof ev.payload === 'string' ? JSON.parse(ev.payload) : ev.payload;
      assert.equal(payload.receivingStaffId, STAFF.RUNNER_1.id);
      assert.equal(payload.receivingStaffName, 'Runner One');
      assert.equal(payload.assignmentState, 'AWAITING_ACCEPTANCE');
    } finally {
      await server.close();
    }
  });

  it('10-14, 16, 18-19. Enforces independent acceptance, delivery custody, reassignment resetting acceptance, manager override, and tracking/receipt auth', async () => {
    const alice = await resolvePrincipal(STAFF.ALICE_BO.auth);
    const runner1 = await resolvePrincipal(STAFF.RUNNER_1.auth);
    const runner2 = await resolvePrincipal(STAFF.RUNNER_2.auth);
    const cook = await resolvePrincipal(STAFF.KITCHEN_COOK.auth);
    const fx = await seedCinemaOrder({ seatNumber: 'D4' });

    const aliceSrv = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: alice });
    const r1Srv = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: runner1 });
    const r2Srv = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: runner2 });
    const cookSrv = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: cook });

    try {
      // Manager assigns RUNNER_1 without PIN
      const ho = await aliceSrv.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/kds/tickets/${fx.ticketId1}/handover`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ receivingStaffId: STAFF.RUNNER_1.id }),
      });
      assert.equal(ho.statusCode, 200);

      // Assigned recipient sees pending assignment in staff orders list
      const r1Orders = await r1Srv.inject({
        method: 'GET',
        url: `/staff/v1/orders?outlet_id=${OUTLET_CINEMA}&status=Released`,
      });
      assert.equal(r1Orders.statusCode, 200);
      const pendingOrder = JSON.parse(r1Orders.body).orders.find((o) => o.id === fx.orderId);
      assert.equal(pendingOrder.assignedDeliveryStaffId, STAFF.RUNNER_1.id);
      assert.equal(pendingOrder.deliveryAssignmentAcceptedAt, null);

      // Assigned-but-unaccepted RUNNER_1 CANNOT deliver -> 409 delivery_acceptance_required
      const unacceptedDeliver = await r1Srv.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx.orderId}/deliver`,
      });
      assert.equal(unacceptedDeliver.statusCode, 409);
      assert.equal(JSON.parse(unacceptedDeliver.body).error.code, 'delivery_acceptance_required');

      // Manager (Alice) CANNOT impersonate/accept on behalf of RUNNER_1 -> 403
      const mgrAcceptDenied = await aliceSrv.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx.orderId}/accept-delivery`,
      });
      assert.equal(mgrAcceptDenied.statusCode, 403);

      // Wrong employee (RUNNER_2) and Kitchen (Emma/Cook) CANNOT accept -> 403
      const r2AcceptDenied = await r2Srv.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx.orderId}/accept-delivery`,
      });
      assert.equal(r2AcceptDenied.statusCode, 403);
      const cookAcceptDenied = await cookSrv.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx.orderId}/accept-delivery`,
      });
      assert.equal(cookAcceptDenied.statusCode, 403);

      // Assigned employee RUNNER_1 accepts custody -> 200
      const r1AcceptOk = await r1Srv.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx.orderId}/accept-delivery`,
      });
      assert.equal(r1AcceptOk.statusCode, 200);
      assert.ok(JSON.parse(r1AcceptOk.body).acceptedAt);

      // Duplicate acceptance by same employee is idempotent -> 200 with identical acceptedAt and no duplicate audit event
      const r1AcceptFirstBody = JSON.parse(r1AcceptOk.body);
      assert.equal(r1AcceptFirstBody.idempotentReplay, false);
      const r1AcceptDup = await r1Srv.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx.orderId}/accept-delivery`,
      });
      assert.equal(r1AcceptDup.statusCode, 200);
      const r1AcceptDupBody = JSON.parse(r1AcceptDup.body);
      assert.equal(r1AcceptDupBody.idempotentReplay, true);
      assert.equal(r1AcceptDupBody.acceptedAt, r1AcceptFirstBody.acceptedAt);
      assert.equal(r1AcceptDupBody.assignedDeliveryStaffId, STAFF.RUNNER_1.id);

      // Customer tracking shows Out for Delivery before seat delivery
      const trackPre = await aliceSrv.inject({
        method: 'GET',
        url: `/customer/v1/orders/${fx.orderId}?tenant_id=${TENANT_A}`,
        headers: { 'x-tracking-token': fx.trackingToken },
      });
      assert.equal(trackPre.statusCode, 200);
      assert.equal(JSON.parse(trackPre.body).order.kitchen_handover_completed, true);

      // Customer receipt requires valid tracking token (missing -> 401)
      const recUnauth = await aliceSrv.inject({ method: 'GET', url: `/customer/v1/orders/${fx.orderId}/receipt?tenant_id=${TENANT_A}` });
      assert.equal(recUnauth.statusCode, 401);
      const recAuth = await aliceSrv.inject({
        method: 'GET',
        url: `/customer/v1/orders/${fx.orderId}/receipt?tenant_id=${TENANT_A}`,
        headers: { 'x-tracking-token': fx.trackingToken },
      });
      assert.equal(recAuth.statusCode, 200);

      // Unauthorized reassignment by non-manager (RUNNER_2) fails 403
      const unauthReassign = await r2Srv.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx.orderId}/reassign-delivery`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ newDeliveryStaffId: STAFF.RUNNER_2.id, reason: 'Shift change' }),
      });
      assert.equal(unauthReassign.statusCode, 403);

      // Another employee (RUNNER_2) cannot silently complete delivery -> 403
      const otherDeliver = await r2Srv.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx.orderId}/deliver`,
      });
      assert.equal(otherDeliver.statusCode, 403);
      assert.equal(JSON.parse(otherDeliver.body).error.code, 'delivery_assigned_to_other_staff');

      // Manager WITHOUT seat_delivery.receive cannot complete normal delivery without override -> 403 seat_delivery_unauthorized
      const mgrNoOverride = await aliceSrv.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx.orderId}/deliver`,
      });
      assert.equal(mgrNoOverride.statusCode, 403);
      assert.equal(JSON.parse(mgrNoOverride.body).error.code, 'seat_delivery_unauthorized');

      // Authorized manager reassignment to RUNNER_2 resets acceptance state and writes audit event
      const okReassign = await aliceSrv.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx.orderId}/reassign-delivery`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ newDeliveryStaffId: STAFF.RUNNER_2.id, reason: 'Runner 1 on break' }),
      });
      assert.equal(okReassign.statusCode, 200);
      assert.equal(JSON.parse(okReassign.body).assignedDeliveryStaffId, STAFF.RUNNER_2.id);

      // Acceptance was reset to NULL; previous RUNNER_1 lost delivery authority -> 403
      const r1Denied = await r1Srv.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx.orderId}/deliver`,
      });
      assert.equal(r1Denied.statusCode, 403);

      // New assignee RUNNER_2 cannot deliver until RUNNER_2 accepts -> 409 delivery_acceptance_required
      const r2UnacceptedDeliver = await r2Srv.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx.orderId}/deliver`,
      });
      assert.equal(r2UnacceptedDeliver.statusCode, 409);
      assert.equal(JSON.parse(r2UnacceptedDeliver.body).error.code, 'delivery_acceptance_required');

      // RUNNER_2 accepts custody and completes delivery -> 200
      const r2AcceptOk = await r2Srv.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx.orderId}/accept-delivery`,
      });
      assert.equal(r2AcceptOk.statusCode, 200);

      const r2DeliverOk = await r2Srv.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx.orderId}/deliver`,
      });
      assert.equal(r2DeliverOk.statusCode, 200);
      const deliveredOrder = JSON.parse(r2DeliverOk.body).order;
      assert.equal(deliveredOrder.status, 'Completed');
      assert.equal(deliveredOrder.deliveredByStaffId, STAFF.RUNNER_2.id);

      // Cinema session_id remains NULL and all audit events exist
      const dbOrder = (await db.execute(sql`SELECT session_id, assigned_delivery_staff_id, delivery_assignment_accepted_at, delivered_by_staff_id FROM orders WHERE id = ${fx.orderId}::uuid`)).rows[0];
      assert.equal(dbOrder.session_id, null);
      assert.equal(dbOrder.assigned_delivery_staff_id, STAFF.RUNNER_2.id);
      assert.ok(dbOrder.delivery_assignment_accepted_at);
      assert.equal(dbOrder.delivered_by_staff_id, STAFF.RUNNER_2.id);

      const auditEvents = (await db.execute(sql`
        SELECT event_type, tenant_id, outlet_id, order_id, actor_staff_id, recipient_staff_id, payload, created_at
        FROM order_events
        WHERE order_id = ${fx.orderId}::uuid
        ORDER BY created_at ASC
      `)).rows;
      const assignedEvents = auditEvents.filter((r) => r.event_type === 'DELIVERY_ASSIGNED');
      assert.equal(assignedEvents.length, 1);
      assert.equal(assignedEvents[0].tenant_id, TENANT_A);
      assert.equal(assignedEvents[0].outlet_id, OUTLET_CINEMA);
      assert.equal(assignedEvents[0].order_id, fx.orderId);
      assert.equal(assignedEvents[0].actor_staff_id, STAFF.ALICE_BO.id);
      assert.equal(assignedEvents[0].recipient_staff_id, STAFF.RUNNER_1.id);
      assert.equal(assignedEvents[0].payload.assignedDeliveryStaffId, STAFF.RUNNER_1.id);
      assert.equal(assignedEvents[0].payload.assignmentState, 'AWAITING_ACCEPTANCE');
      assert.ok(assignedEvents[0].created_at);

      assert.equal(auditEvents.filter((r) => r.event_type === 'DELIVERY_ASSIGNMENT_ACCEPTED').length, 2);
      assert.equal(auditEvents.some((r) => r.event_type === 'DELIVERY_REASSIGNED'), true);
      assert.equal(auditEvents.some((r) => r.event_type === 'DELIVERY_COMPLETED'), true);

      // Kitchen ticket events retain STATUS_CHANGED operational history without duplicating DELIVERY_ASSIGNED
      const kdsEvents = (await db.execute(sql`
        SELECT event_type FROM kitchen_ticket_events WHERE ticket_id IN (${fx.ticketId1}::uuid, ${fx.ticketId2}::uuid)
      `)).rows.map((r) => r.event_type);
      assert.equal(kdsEvents.includes('STATUS_CHANGED'), true);
      assert.equal(kdsEvents.includes('DELIVERY_ASSIGNED'), false);
    } finally {
      await aliceSrv.close();
      await r1Srv.close();
      await r2Srv.close();
      await cookSrv.close();
    }
  });

  it('20. Server-side assigned-deliveries isolation, general /orders redaction, and concurrent idempotent acceptance', async () => {
    const alice = await resolvePrincipal(STAFF.ALICE_BO.auth);
    const runner1 = await resolvePrincipal(STAFF.RUNNER_1.auth);
    const runner2 = await resolvePrincipal(STAFF.RUNNER_2.auth);
    const cook = await resolvePrincipal(STAFF.KITCHEN_COOK.auth);

    const fx1 = await seedCinemaOrder({ fulfillmentMode: 'SeatDelivery' });
    const fx2 = await seedCinemaOrder({ fulfillmentMode: 'SeatDelivery' });
    const fxUnassigned = await seedCinemaOrder({ fulfillmentMode: 'SeatDelivery' });

    const aliceSrv = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: alice });
    const r1Srv = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: runner1 });
    const r2Srv = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: runner2 });
    const cookSrv = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: cook });

    try {
      // Assign fx1 -> RUNNER_1, fx2 -> RUNNER_2, leave fxUnassigned unassigned
      const ho1 = await aliceSrv.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/kds/tickets/${fx1.ticketId1}/handover`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ receivingStaffId: STAFF.RUNNER_1.id }),
      });
      assert.equal(ho1.statusCode, 200);
      const ho2 = await aliceSrv.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/kds/tickets/${fx2.ticketId1}/handover`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ receivingStaffId: STAFF.RUNNER_2.id }),
      });
      assert.equal(ho2.statusCode, 200);

      // 1. Dedicated GET /assigned-deliveries returns ONLY own assigned orders
      const r1Assigned = await r1Srv.inject({
        method: 'GET',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/assigned-deliveries?staff_id=${STAFF.RUNNER_2.id}`,
      });
      assert.equal(r1Assigned.statusCode, 200);
      const r1Deliveries = JSON.parse(r1Assigned.body).deliveries;
      assert.equal(r1Deliveries.some((d) => d.id === fx1.orderId), true);
      assert.equal(r1Deliveries.some((d) => d.id === fx2.orderId), false);
      assert.equal(r1Deliveries.some((d) => d.id === fxUnassigned.orderId), false);

      const r2Assigned = await r2Srv.inject({
        method: 'GET',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/assigned-deliveries`,
      });
      assert.equal(r2Assigned.statusCode, 200);
      const r2Deliveries = JSON.parse(r2Assigned.body).deliveries;
      assert.equal(r2Deliveries.some((d) => d.id === fx2.orderId), true);
      assert.equal(r2Deliveries.some((d) => d.id === fx1.orderId), false);

      // Kitchen (without seat_delivery.receive) cannot access /assigned-deliveries -> 403
      const cookAssigned = await cookSrv.inject({
        method: 'GET',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/assigned-deliveries`,
      });
      assert.equal(cookAssigned.statusCode, 403);

      // Cross-outlet / cross-tenant denied -> 403
      const crossOutlet = await r1Srv.inject({
        method: 'GET',
        url: `/staff/v1/outlets/${OUTLET_DINEIN}/assigned-deliveries`,
      });
      assert.equal(crossOutlet.statusCode, 403);

      // 2. General GET /staff/v1/orders isolates other runners' SeatDelivery orders
      const r1Orders = await r1Srv.inject({
        method: 'GET',
        url: `/staff/v1/orders?outlet_id=${OUTLET_CINEMA}&status=Released&assigned_to_me=false&staff_id=${STAFF.RUNNER_2.id}`,
      });
      assert.equal(r1Orders.statusCode, 200);
      const r1OrderList = JSON.parse(r1Orders.body).orders;
      assert.equal(r1OrderList.some((o) => o.id === fx1.orderId), true);
      assert.equal(r1OrderList.some((o) => o.id === fx2.orderId), false);

      // Manager retains full visibility of both runners' orders
      const aliceOrders = await aliceSrv.inject({
        method: 'GET',
        url: `/staff/v1/orders?outlet_id=${OUTLET_CINEMA}&status=Released`,
      });
      assert.equal(aliceOrders.statusCode, 200);
      const aliceOrderList = JSON.parse(aliceOrders.body).orders;
      const aFx1 = aliceOrderList.find((o) => o.id === fx1.orderId);
      const aFx2 = aliceOrderList.find((o) => o.id === fx2.orderId);
      assert.equal(aFx1.assignedDeliveryStaffId, STAFF.RUNNER_1.id);
      assert.equal(aFx2.assignedDeliveryStaffId, STAFF.RUNNER_2.id);

      // Kitchen (non-manager, no seat_delivery.receive) retains order access with delivery assignment redacted
      const cookOrders = await cookSrv.inject({
        method: 'GET',
        url: `/staff/v1/orders?outlet_id=${OUTLET_CINEMA}&status=Released`,
      });
      assert.equal(cookOrders.statusCode, 200);
      const cFx2 = JSON.parse(cookOrders.body).orders.find((o) => o.id === fx2.orderId);
      assert.ok(cFx2);
      assert.equal(cFx2.assignedDeliveryStaffId, null);
      assert.equal(cFx2.assignedDeliveryStaffName, null);

      // 3. Concurrent acceptance by RUNNER_1 produces identical acceptedAt and single audit event
      const [conc1, conc2] = await Promise.all([
        r1Srv.inject({ method: 'POST', url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx1.orderId}/accept-delivery` }),
        r1Srv.inject({ method: 'POST', url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx1.orderId}/accept-delivery` }),
      ]);
      assert.equal(conc1.statusCode, 200);
      assert.equal(conc2.statusCode, 200);
      assert.equal(JSON.parse(conc1.body).acceptedAt, JSON.parse(conc2.body).acceptedAt);

      const fx1AcceptEvents = (await db.execute(sql`
        SELECT event_type FROM order_events
        WHERE order_id = ${fx1.orderId}::uuid AND event_type = 'DELIVERY_ASSIGNMENT_ACCEPTED'
      `)).rows;
      assert.equal(fx1AcceptEvents.length, 1);
    } finally {
      await aliceSrv.close();
      await r1Srv.close();
      await r2Srv.close();
      await cookSrv.close();
    }
  });

  it('21. order_events enforces multi-ticket single assignment, failed rollback, RLS isolation, and append-only immutability', async () => {
    const alice = await resolvePrincipal(STAFF.ALICE_BO.auth);
    const fx = await seedCinemaOrder({ seatNumber: 'E2', multiTicket: true });
    const fxFail = await seedCinemaOrder({ seatNumber: 'E3' });
    const aliceSrv = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: alice });

    try {
      // Failed assignment (unauthorized cook as recipient) leaves 0 order_events
      const badHo = await aliceSrv.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/kds/tickets/${fxFail.ticketId1}/handover`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ receivingStaffId: STAFF.KITCHEN_COOK.id }),
      });
      assert.equal(badHo.statusCode, 403);
      const failEvents = (await db.execute(sql`SELECT id FROM order_events WHERE order_id = ${fxFail.orderId}::uuid`)).rows;
      assert.equal(failEvents.length, 0);

      // Multi-ticket handover on fx creates exactly ONE DELIVERY_ASSIGNED event in order_events
      const ho1 = await aliceSrv.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/kds/tickets/${fx.ticketId1}/handover`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ receivingStaffId: STAFF.RUNNER_1.id }),
      });
      assert.equal(ho1.statusCode, 200);
      const ho2 = await aliceSrv.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/kds/tickets/${fx.ticketId2}/handover`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ receivingStaffId: STAFF.RUNNER_1.id }),
      });
      assert.equal(ho2.statusCode, 200);

      const multiTicketAssignEvents = (await db.execute(sql`
        SELECT event_type FROM order_events WHERE order_id = ${fx.orderId}::uuid AND event_type = 'DELIVERY_ASSIGNED'
      `)).rows;
      assert.equal(multiTicketAssignEvents.length, 1);

      // Manager override creates DELIVERY_MANAGER_OVERRIDE in order_events
      const ovRes = await aliceSrv.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_CINEMA}/orders/${fx.orderId}/deliver`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ managerOverride: true, overrideReason: 'Runner busy at Screen 2' }),
      });
      assert.equal(ovRes.statusCode, 200);
      const ovEvents = (await db.execute(sql`
        SELECT event_type, actor_staff_id, notes FROM order_events
        WHERE order_id = ${fx.orderId}::uuid AND event_type = 'DELIVERY_MANAGER_OVERRIDE'
      `)).rows;
      assert.equal(ovEvents.length, 1);
      assert.equal(ovEvents[0].actor_staff_id, STAFF.ALICE_BO.id);
      assert.equal(ovEvents[0].notes, 'Runner busy at Screen 2');

      // Cross-tenant RLS isolation under asso_app_user
      await db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL ROLE asso_app_user`);
        await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${TENANT_B}, true)`);

        const crossRead = await tx.execute(sql`SELECT id FROM order_events WHERE order_id = ${fx.orderId}::uuid`);
        assert.equal((crossRead.rows || crossRead).length, 0);

        await assert.rejects(
          async () => {
            await tx.execute(sql`
              INSERT INTO order_events (tenant_id, outlet_id, order_id, actor_staff_id, event_type, notes)
              VALUES (${TENANT_A}::uuid, ${OUTLET_CINEMA}::uuid, ${fx.orderId}::uuid, ${STAFF.ALICE_BO.id}::uuid, 'DELIVERY_ASSIGNED', 'tamper')
            `);
          },
          (err) => Boolean(err),
        );
      });

      // Append-only immutability: UPDATE and DELETE denied for asso_app_user and via trigger (SQLSTATE 55000)
      await db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL ROLE asso_app_user`);
        await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${TENANT_A}, true)`);

        await assert.rejects(
          async () => {
            await tx.execute(sql`UPDATE order_events SET notes = 'mutated' WHERE order_id = ${fx.orderId}::uuid`);
          },
          (err) => Boolean(err),
        );
        await assert.rejects(
          async () => {
            await tx.execute(sql`DELETE FROM order_events WHERE order_id = ${fx.orderId}::uuid`);
          },
          (err) => Boolean(err),
        );
      });

      await assert.rejects(
        async () => {
          await db.execute(sql`UPDATE order_events SET notes = 'mutated' WHERE order_id = ${fx.orderId}::uuid`);
        },
        (err) => {
          const pgErr = err?.cause ?? err;
          return pgErr?.code === '55000' || String(pgErr?.message).includes('append-only');
        },
      );
    } finally {
      await aliceSrv.close();
    }
  });

  it('17. Restaurant DineIn handover remains unaffected without recipient PIN and completes order', async () => {
    const alice = await resolvePrincipal(STAFF.ALICE_BO.auth);
    const fx = await seedCinemaOrder({ fulfillmentMode: 'DineIn' });
    const server = await buildTestServer({ databaseOptions: { db }, fastifyOptions: { logger: false }, testStaffPrincipal: alice });
    try {
      const ho = await server.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${OUTLET_DINEIN}/kds/tickets/${fx.ticketId1}/handover`,
      });
      assert.equal(ho.statusCode, 200);
      const dbOrder = (await db.execute(sql`SELECT status, assigned_delivery_staff_id FROM orders WHERE id = ${fx.orderId}::uuid`)).rows[0];
      assert.equal(dbOrder.status, 'Completed');
      assert.equal(dbOrder.assigned_delivery_staff_id, null);
    } finally {
      await server.close();
    }
  });
});
