import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import fs from 'node:fs';
import path from 'node:path';
import { buildTestServer } from './test-server.ts';

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * Phase 2F — Kitchen Display System (KDS), Station Routing & Fulfillment API Test Suite
 * Authority: PO-DIR-2F-IMPLEMENTATION-01
 * ─────────────────────────────────────────────────────────────────────────────
 */

test('Phase 2F Fastify KDS, Station Routing & Fulfillment API Suite', async (t) => {
  const db = new PGlite();
  const drizzleDb = drizzle(db);

  await db.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
        CREATE ROLE asso_app_user WITH
          NOSUPERUSER
          NOCREATEDB
          NOCREATEROLE
          NOREPLICATION
          NOBYPASSRLS;
      END IF;
    END $$;
  `);

  // Run all migrations 0000 through 0024 in sequence
  const migrationFiles = [
    '0000_clammy_sway.sql',
    '0001_tenant_isolation_rls.sql',
    '0002_oval_ghost_rider.sql',
    '0003_jazzy_ultron.sql',
    '0004_goofy_zeigeist.sql',
    '0005_staff_verified_phone_consistency.sql',
    '0006_graceful_ultimo.sql',
    '0007_audit_log_immutability.sql',
    '0008_root_authority_and_audit_hardening.sql',
    '0009_approval_workflow_foundation.sql',
    '0010_approval_snapshot_immutability.sql',
    '0011_approved_decision_immutability.sql',
    '0012_menu_price_override_permission.sql',
    '0013_revoke_menu_override_delete.sql',
    '0014_core_financial_ledgers.sql',
    '0015_payment_reference_registry.sql',
    '0016_pay_first_order_holds.sql',
    '0017_pay_first_lifecycle_remediation.sql',
    '0018_external_receipt_payment_method.sql',
    '0019_external_receipt_reversals.sql',
    '0020_route2_refund_lifecycle.sql',
    '0021_cash_drawer_and_business_day_close.sql',
    '0022_financial_escalation_notifications.sql',
    '0023_notification_delivery_acknowledgment_separation.sql',
    '0024_kitchen_fulfillment_foundation.sql',
  ];

  for (const mf of migrationFiles) {
    const content = fs.readFileSync(path.resolve(`packages/db/migrations/${mf}`), 'utf8');
    const stmts = content
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const s of stmts) {
      await db.exec(s);
    }
  }

  // Seed baseline entities
  const tenantId = '70000000-0000-0000-0000-000000000001';
  const outletId = '70100000-0000-0000-0000-000000000001';
  const managerId = '70200000-0000-0000-0000-000000000001';
  const cookId = '70200000-0000-0000-0000-000000000002';
  const expediterId = '70200000-0000-0000-0000-000000000003';
  const contextId = '70300000-0000-0000-0000-000000000001';
  const catMainsId = '70400000-0000-0000-0000-000000000001';
  const catDrinksId = '70400000-0000-0000-0000-000000000002';
  const itemBurgerId = '70500000-0000-0000-0000-000000000001';
  const itemPizzaId = '70500000-0000-0000-0000-000000000002';
  const itemSodaId = '70500000-0000-0000-0000-000000000003';

  await db.exec(`
    INSERT INTO "tenants" ("id", "name", "slug") VALUES
    ('${tenantId}', 'Burger & Grill Co', 'burger-grill');

    INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone", "kds_handover_mode") VALUES
    ('${outletId}', '${tenantId}', 'Downtown Branch', 'Asia/Kolkata', 'EXPEDITER_CONTROLLED');

    INSERT INTO "staff_users" ("id", "tenant_id", "email", "name", "role", "is_active", "is_email_verified", "is_phone_verified", "requires_verification") VALUES
    ('${managerId}', '${tenantId}', 'manager@grill.com', 'Manager Alice', 'RestaurantManager', true, true, true, false),
    ('${cookId}', '${tenantId}', 'cook@grill.com', 'Cook Bob', 'Kitchen', true, true, true, false),
    ('${expediterId}', '${tenantId}', 'expediter@grill.com', 'Expediter Charlie', 'ShiftSupervisor', true, true, true, false);

    INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id") VALUES
    ('${tenantId}', '${managerId}', '${outletId}'),
    ('${tenantId}', '${cookId}', '${outletId}'),
    ('${tenantId}', '${expediterId}', '${outletId}');

    INSERT INTO "service_contexts" ("id", "tenant_id", "outlet_id", "label", "context_type", "uses_table_session", "context_generation", "is_active") VALUES
    ('${contextId}', '${tenantId}', '${outletId}', 'Table 5', 'DineIn', true, 1, true);

    INSERT INTO "menu_categories" ("id", "tenant_id", "name", "display_order", "is_active") VALUES
    ('${catMainsId}', '${tenantId}', 'Mains', 1, true),
    ('${catDrinksId}', '${tenantId}', 'Beverages', 2, true);

    INSERT INTO "menu_items" ("id", "tenant_id", "category_id", "name", "master_price_paise", "is_active") VALUES
    ('${itemBurgerId}', '${tenantId}', '${catMainsId}', 'Classic Burger', 35000, true),
    ('${itemPizzaId}', '${tenantId}', '${catMainsId}', 'Woodfired Pizza', 50000, true),
    ('${itemSodaId}', '${tenantId}', '${catDrinksId}', 'Craft Soda', 12000, true);
  `);

  const managerPrincipal = {
    userId: managerId,
    tenantId,
    role: 'RestaurantManager',
  };

  const cookPrincipal = {
    userId: cookId,
    tenantId,
    role: 'Kitchen',
  };

  const expediterPrincipal = {
    userId: expediterId,
    tenantId,
    role: 'ShiftSupervisor',
  };

  const server = await buildTestServer({
    databaseOptions: { db: drizzleDb },
    fastifyOptions: { logger: false },
    testStaffPrincipal: managerPrincipal,
  });

  t.after(async () => {
    await server.close();
  });

  let grillStationId;
  let barStationId;
  let expediterStationId;

  // ── Stage 2: Station Configuration & Routing ─────────────────────────────

  await t.test('1. Create Kitchen Stations (Grill, Bar, Expediter)', async () => {
    // 1.1 Create Grill preparation station
    const res1 = await server.inject({
      method: 'POST',
      url: `/staff/v1/outlets/${outletId}/kds/stations`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        stationCode: 'GRILL',
        stationName: 'Hot Grill Station',
        stationType: 'PREPARATION',
        displayOrder: 1,
      }),
    });
    assert.equal(res1.statusCode, 201);
    const body1 = JSON.parse(res1.body);
    assert.equal(body1.station.stationCode, 'GRILL');
    grillStationId = body1.station.id;

    // 1.2 Create Bar preparation station
    const res2 = await server.inject({
      method: 'POST',
      url: `/staff/v1/outlets/${outletId}/kds/stations`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        stationCode: 'BAR',
        stationName: 'Beverage Bar',
        stationType: 'PREPARATION',
        displayOrder: 2,
      }),
    });
    assert.equal(res2.statusCode, 201);
    barStationId = JSON.parse(res2.body).station.id;

    // 1.3 Create Expediter station
    const res3 = await server.inject({
      method: 'POST',
      url: `/staff/v1/outlets/${outletId}/kds/stations`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        stationCode: 'EXPO',
        stationName: 'Main Expediter',
        stationType: 'EXPEDITER',
        displayOrder: 3,
      }),
    });
    assert.equal(res3.statusCode, 201);
    expediterStationId = JSON.parse(res3.body).station.id;
  });

  await t.test('2. Configure Outlet Primary Station & Routing Hierarchy', async () => {
    // 2.1 Set Outlet Primary Kitchen Station -> Grill
    const resPrimary = await server.inject({
      method: 'PUT',
      url: `/staff/v1/outlets/${outletId}/kds/primary-station`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ stationId: grillStationId }),
    });
    assert.equal(resPrimary.statusCode, 200);

    // 2.2 Category Route: Beverages -> Bar
    const resCat = await server.inject({
      method: 'PUT',
      url: `/staff/v1/outlets/${outletId}/kds/routes/categories/${catDrinksId}`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ stationId: barStationId }),
    });
    assert.equal(resCat.statusCode, 200);

    // 2.3 Item Route Override: Woodfired Pizza -> Grill explicitly
    const resItem = await server.inject({
      method: 'PUT',
      url: `/staff/v1/outlets/${outletId}/kds/routes/items/${itemPizzaId}`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ stationId: grillStationId }),
    });
    assert.equal(resItem.statusCode, 200);

    // 2.4 Verify routing list
    const resRoutes = await server.inject({
      method: 'GET',
      url: `/staff/v1/outlets/${outletId}/kds/routes`,
    });
    assert.equal(resRoutes.statusCode, 200);
    const routesBody = JSON.parse(resRoutes.body);
    assert.equal(routesBody.outletPrimaryStationId, grillStationId);
    assert.equal(routesBody.categoryRoutes.length, 1);
    assert.equal(routesBody.itemRoutes.length, 1);
  });

  let testOrderId;
  let testOrderLineBurgerId;
  let testOrderLineSodaId;
  let grillTicketId;
  let barTicketId;
  let grillItemBurgerId;
  let barItemSodaId;

  await t.test('3. Order Release generates multi-station tickets with commercial conservation', async () => {
    // Seed order with 2 Burgers (Mains -> Outlet Primary Grill) and 3 Sodas (Beverages -> Bar)
    testOrderId = '70600000-0000-0000-0000-000000000001';
    testOrderLineBurgerId = '70700000-0000-0000-0000-000000000001';
    testOrderLineSodaId = '70700000-0000-0000-0000-000000000002';
    const billId = '70800000-0000-0000-0000-000000000001';
    const sessionId = '70900000-0000-0000-0000-000000000001';

    await db.exec(`
      INSERT INTO "table_sessions" ("id", "tenant_id", "outlet_id", "context_id", "status", "opened_at")
      VALUES ('${sessionId}', '${tenantId}', '${outletId}', '${contextId}', 'Open', NOW());

      INSERT INTO "bills" ("id", "tenant_id", "outlet_id", "session_id", "subtotal_paise", "total_payable_paise", "status")
      VALUES ('${billId}', '${tenantId}', '${outletId}', '${sessionId}', 106000, 106000, 'Open');

      INSERT INTO "orders" ("id", "tenant_id", "outlet_id", "context_id", "status", "order_type", "subtotal_paise", "tax_paise", "total_paise", "tracking_token")
      VALUES ('${testOrderId}', '${tenantId}', '${outletId}', '${contextId}', 'AwaitingStaffAcceptance', 'DineIn', 106000, 0, 106000, 'trk-706-001');

      INSERT INTO "order_lines" ("id", "tenant_id", "order_id", "menu_item_id", "snapshot_item_name", "snapshot_base_price_paise", "quantity", "line_subtotal_paise")
      VALUES
        ('${testOrderLineBurgerId}', '${tenantId}', '${testOrderId}', '${itemBurgerId}', 'Classic Burger', 35000, 2, 70000),
        ('${testOrderLineSodaId}', '${tenantId}', '${testOrderId}', '${itemSodaId}', 'Craft Soda', 12000, 3, 36000);
    `);

    // Accept and release order
    const acceptRes = await server.inject({
      method: 'POST',
      url: `/staff/v1/orders/${testOrderId}/accept`,
    });
    assert.equal(acceptRes.statusCode, 200);

    // Verify tickets created for GRILL and BAR
    const ticketsRes = await server.inject({
      method: 'GET',
      url: `/staff/v1/outlets/${outletId}/kds/tickets`,
    });
    assert.equal(ticketsRes.statusCode, 200);
    const tickets = JSON.parse(ticketsRes.body).tickets;
    assert.equal(tickets.length, 2);

    const grillTicket = tickets.find((t) => t.stationId === grillStationId);
    const barTicket = tickets.find((t) => t.stationId === barStationId);
    assert.ok(grillTicket);
    assert.ok(barTicket);

    grillTicketId = grillTicket.id;
    barTicketId = barTicket.id;

    assert.equal(grillTicket.status, 'New');
    assert.equal(grillTicket.items.length, 1);
    assert.equal(grillTicket.items[0].orderedQuantity, 2);
    assert.equal(grillTicket.items[0].awaitingFulfillmentQuantity, 2);
    grillItemBurgerId = grillTicket.items[0].id;

    assert.equal(barTicket.status, 'New');
    assert.equal(barTicket.items.length, 1);
    assert.equal(barTicket.items[0].orderedQuantity, 3);
    assert.equal(barTicket.items[0].awaitingFulfillmentQuantity, 3);
    barItemSodaId = barTicket.items[0].id;
  });

  // ── Stage 3: Device Pairing & Fast Operator PIN ──────────────────────────

  let rawDeviceToken;
  let registeredDeviceId;

  await t.test('4. Register KDS Display Device (SHA-256 Hash)', async () => {
    const res = await server.inject({
      method: 'POST',
      url: `/staff/v1/outlets/${outletId}/kds/devices`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        deviceName: 'Grill Line iPad #1',
        stationId: grillStationId,
      }),
    });
    assert.equal(res.statusCode, 201);
    const body = JSON.parse(res.body);
    assert.ok(body.rawDeviceToken);
    assert.ok(body.rawDeviceToken.startsWith('kds_dev_'));
    rawDeviceToken = body.rawDeviceToken;
    registeredDeviceId = body.device.id;
  });

  await t.test('5. Operator PIN Authentication, Lockout & Security Suite (Argon2id)', async (t5) => {
    // 5.1 Valid PIN configuration & verification with Argon2id + Zero secret leakage
    await t5.test('5.1 Valid PIN configuration & verification with Argon2id', async () => {
      const setPinRes = await server.inject({
        method: 'POST',
        url: `/staff/v1/staff-users/${cookId}/kds-pin`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pin: '1234' }),
      });
      assert.equal(setPinRes.statusCode, 200);
      const setPinBody = JSON.parse(setPinRes.body);
      assert.equal(setPinBody.staffUserId, cookId);
      assert.equal(setPinBody.pin_hash, undefined);
      assert.equal(setPinBody.pin_salt, undefined);

      // Verify Argon2id hash stored in database with OWASP minimum recommended parameters
      const dbCred = await db.query(`
        SELECT pin_hash, pin_salt, failed_attempts, locked_until
        FROM staff_operator_credentials
        WHERE staff_user_id = '${cookId}';
      `);
      assert.equal(dbCred.rows.length, 1);
      assert.ok(dbCred.rows[0].pin_hash.startsWith('$argon2id$v=19$m=19456,t=2,p=1$'), 'Hash must use OWASP minimum Argon2id parameters');
      assert.equal(dbCred.rows[0].pin_salt, 'argon2id');
      assert.equal(dbCred.rows[0].failed_attempts, 0);
      assert.equal(dbCred.rows[0].locked_until, null);

      // Verify correct PIN succeeds with HTTP 200
      const verifySuccessRes = await server.inject({
        method: 'POST',
        url: '/staff/v1/kds/verify-operator',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ staffUserId: cookId, pin: '1234' }),
      });
      assert.equal(verifySuccessRes.statusCode, 200);
      const verifyBody = JSON.parse(verifySuccessRes.body);
      assert.equal(verifyBody.staffUserId, cookId);
      assert.equal(verifyBody.staffName, 'Cook Bob');
      assert.equal(verifyBody.staffRole, 'Kitchen');
      assert.equal(verifyBody.pin_hash, undefined);
      assert.equal(verifyBody.pin_salt, undefined);
    });

    // 5.2 Invalid PIN verification (< 5 attempts returns 401 with remaining count)
    await t5.test('5.2 Invalid PIN verification (< 5 attempts returns 401 with remaining count)', async () => {
      const wrongPinRes = await server.inject({
        method: 'POST',
        url: '/staff/v1/kds/verify-operator',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ staffUserId: cookId, pin: '9999' }),
      });
      assert.equal(wrongPinRes.statusCode, 401);
      const wrongBody = JSON.parse(wrongPinRes.body);
      assert.equal(wrongBody.error.code, 'invalid_operator_pin');
      assert.equal(wrongBody.error.details.attemptsRemaining, 4);

      // Failed attempts counter updated in DB
      const dbCred = await db.query(`
        SELECT failed_attempts, locked_until FROM staff_operator_credentials WHERE staff_user_id = '${cookId}';
      `);
      assert.equal(dbCred.rows[0].failed_attempts, 1);
      assert.equal(dbCred.rows[0].locked_until, null);
    });

    // 5.3 5 consecutive failures triggers HTTP 429 operator_locked_out
    await t5.test('5.3 5 consecutive failures triggers HTTP 429 operator_locked_out', async () => {
      // 3 more failed attempts (taking failed attempts to 4)
      for (let i = 2; i <= 4; i++) {
        const res = await server.inject({
          method: 'POST',
          url: '/staff/v1/kds/verify-operator',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ staffUserId: cookId, pin: '9999' }),
        });
        assert.equal(res.statusCode, 401);
        assert.equal(JSON.parse(res.body).error.details.attemptsRemaining, 5 - i);
      }

      // 5th failed attempt triggers HTTP 429 operator_locked_out
      const fifthAttemptRes = await server.inject({
        method: 'POST',
        url: '/staff/v1/kds/verify-operator',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ staffUserId: cookId, pin: '9999' }),
      });
      assert.equal(fifthAttemptRes.statusCode, 429);
      const fifthBody = JSON.parse(fifthAttemptRes.body);
      assert.equal(fifthBody.error.code, 'operator_locked_out');
      assert.equal(fifthBody.error.details.attemptsRemaining, 0);
      assert.ok(fifthBody.error.details.lockedUntil, 'lockedUntil timestamp must be returned');

      const lockedDate = new Date(fifthBody.error.details.lockedUntil);
      assert.ok(lockedDate.getTime() > Date.now(), 'lockedUntil must be in the future (~15 mins)');
    });

    // 5.4 15-minute lockout enforcement rejects even correct PIN
    await t5.test('5.4 15-minute lockout enforcement rejects even correct PIN', async () => {
      const correctPinWhileLockedRes = await server.inject({
        method: 'POST',
        url: '/staff/v1/kds/verify-operator',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ staffUserId: cookId, pin: '1234' }),
      });
      assert.equal(correctPinWhileLockedRes.statusCode, 429);
      const lockedBody = JSON.parse(correctPinWhileLockedRes.body);
      assert.equal(lockedBody.error.code, 'operator_locked_out');
      assert.ok(lockedBody.error.details.lockedUntil);
    });

    // 5.5 Concurrent failed attempts serialized safely
    await t5.test('5.5 Concurrent failed attempts serialized safely', async () => {
      // Clear lockout temporarily to test concurrency serialization
      await db.exec(`
        UPDATE staff_operator_credentials
        SET failed_attempts = 0, locked_until = NULL
        WHERE staff_user_id = '${cookId}';
      `);

      // Fire 3 concurrent failed attempts
      const [res1, res2, res3] = await Promise.all([
        server.inject({
          method: 'POST',
          url: '/staff/v1/kds/verify-operator',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ staffUserId: cookId, pin: '8881' }),
        }),
        server.inject({
          method: 'POST',
          url: '/staff/v1/kds/verify-operator',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ staffUserId: cookId, pin: '8882' }),
        }),
        server.inject({
          method: 'POST',
          url: '/staff/v1/kds/verify-operator',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ staffUserId: cookId, pin: '8883' }),
        }),
      ]);

      assert.equal(res1.statusCode, 401);
      assert.equal(res2.statusCode, 401);
      assert.equal(res3.statusCode, 401);

      const dbCred = await db.query(`
        SELECT failed_attempts FROM staff_operator_credentials WHERE staff_user_id = '${cookId}';
      `);
      assert.equal(dbCred.rows[0].failed_attempts, 3, 'All 3 concurrent attempts serialized without count loss');
    });

    // 5.6 Expired lockout allows immediate login with valid PIN
    await t5.test('5.6 Expired lockout allows immediate login with valid PIN', async () => {
      // Lock the account with an expired timestamp (1 minute in the past)
      await db.exec(`
        UPDATE staff_operator_credentials
        SET failed_attempts = 5, locked_until = NOW() - INTERVAL '1 minute'
        WHERE staff_user_id = '${cookId}';
      `);

      // Valid PIN now succeeds immediately and clears failed attempts + lockout
      const loginRes = await server.inject({
        method: 'POST',
        url: '/staff/v1/kds/verify-operator',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ staffUserId: cookId, pin: '1234' }),
      });
      assert.equal(loginRes.statusCode, 200);
      assert.equal(JSON.parse(loginRes.body).staffName, 'Cook Bob');

      const dbCred = await db.query(`
        SELECT failed_attempts, locked_until FROM staff_operator_credentials WHERE staff_user_id = '${cookId}';
      `);
      assert.equal(dbCred.rows[0].failed_attempts, 0);
      assert.equal(dbCred.rows[0].locked_until, null);
    });

    // 5.7 PIN reset clears lockout and resets failed attempts
    await t5.test('5.7 PIN reset clears lockout and resets failed attempts', async () => {
      // Trigger lockout again (set failed_attempts = 5 and future locked_until)
      await db.exec(`
        UPDATE staff_operator_credentials
        SET failed_attempts = 5, locked_until = NOW() + INTERVAL '15 minutes'
        WHERE staff_user_id = '${cookId}';
      `);

      // Manager resets Cook Bob PIN to '5678'
      const resetRes = await server.inject({
        method: 'POST',
        url: `/staff/v1/staff-users/${cookId}/kds-pin`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pin: '5678' }),
      });
      assert.equal(resetRes.statusCode, 200);

      // Verify DB cleared lockout immediately
      const dbCred = await db.query(`
        SELECT failed_attempts, locked_until FROM staff_operator_credentials WHERE staff_user_id = '${cookId}';
      `);
      assert.equal(dbCred.rows[0].failed_attempts, 0);
      assert.equal(dbCred.rows[0].locked_until, null);

      // Cook can immediately log in with new PIN '5678'
      const loginNewPinRes = await server.inject({
        method: 'POST',
        url: '/staff/v1/kds/verify-operator',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ staffUserId: cookId, pin: '5678' }),
      });
      assert.equal(loginNewPinRes.statusCode, 200);

      // Old PIN '1234' is now invalid
      const oldPinRes = await server.inject({
        method: 'POST',
        url: '/staff/v1/kds/verify-operator',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ staffUserId: cookId, pin: '1234' }),
      });
      assert.equal(oldPinRes.statusCode, 401);

      // Restore PIN to '1234' for remaining workflow tests
      await server.inject({
        method: 'POST',
        url: `/staff/v1/staff-users/${cookId}/kds-pin`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pin: '1234' }),
      });
    });

    // 5.8 Device revocation prevents operator verification at revoked tablet
    await t5.test('5.8 Device revocation prevents operator verification at revoked tablet', async () => {
      // Register a dedicated station tablet
      const regDeviceRes = await server.inject({
        method: 'POST',
        url: `/staff/v1/outlets/${outletId}/kds/devices`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          deviceName: 'Hot Line Dedicated Tablet',
          stationId: grillStationId,
        }),
      });
      assert.equal(regDeviceRes.statusCode, 201);
      const regBody = JSON.parse(regDeviceRes.body);
      const dedicatedToken = regBody.rawDeviceToken;
      const dedicatedDeviceId = regBody.device.id;

      // Build an unauthenticated test server to verify device-token-header authentication
      const unauthServer = await buildTestServer({
        databaseOptions: { db: drizzleDb },
        fastifyOptions: { logger: false },
      });

      // Request with valid unrevoked device token + operator credentials succeeds
      const validDevReq = await unauthServer.inject({
        method: 'GET',
        url: `/staff/v1/outlets/${outletId}/kds/tickets`,
        headers: {
          'x-device-token': dedicatedToken,
          'x-operator-id': cookId,
          'x-operator-pin': '1234',
        },
      });
      assert.equal(validDevReq.statusCode, 200);

      // Revoke tablet device
      const revokeRes = await server.inject({
        method: 'DELETE',
        url: `/staff/v1/outlets/${outletId}/kds/devices/${dedicatedDeviceId}`,
      });
      assert.equal(revokeRes.statusCode, 200);

      // Access from revoked tablet is rejected with HTTP 401 invalid_device_token
      const revokedReq = await unauthServer.inject({
        method: 'GET',
        url: `/staff/v1/outlets/${outletId}/kds/tickets`,
        headers: { 'x-device-token': dedicatedToken },
      });
      assert.equal(revokedReq.statusCode, 401);
      assert.equal(JSON.parse(revokedReq.body).error.code, 'invalid_device_token');

      // Operator verification at revoked tablet is strictly rejected
      const revokedOpReq = await unauthServer.inject({
        method: 'POST',
        url: '/staff/v1/kds/verify-operator',
        headers: {
          'content-type': 'application/json',
          'x-device-token': dedicatedToken,
        },
        body: JSON.stringify({ staffUserId: cookId, pin: '1234' }),
      });
      assert.equal(revokedOpReq.statusCode, 401);
      assert.equal(JSON.parse(revokedOpReq.body).error.code, 'invalid_device_token');

      await unauthServer.close();
    });

    // 5.9 Transparent Scrypt-to-Argon2id upgrade upon successful verification
    await t5.test('5.9 Transparent Scrypt-to-Argon2id upgrade upon successful verification', async () => {
      // Manually seed a legacy Scrypt hash for Expediter Charlie ('4321')
      const legacySalt = '4a8f9c0e2b1d3f5a7c8e9d0b1a2c3d4e';
      const legacyHash = crypto.scryptSync('4321', legacySalt, 64).toString('hex');

      await db.exec(`
        INSERT INTO staff_operator_credentials (
          tenant_id, staff_user_id, pin_hash, pin_salt,
          failed_attempts, locked_until, created_at, updated_at
        ) VALUES (
          '${tenantId}', '${expediterId}', '${legacyHash}', '${legacySalt}',
          0, NULL, NOW(), NOW()
        )
        ON CONFLICT (tenant_id, staff_user_id) DO UPDATE SET
          pin_hash = '${legacyHash}',
          pin_salt = '${legacySalt}',
          failed_attempts = 0,
          locked_until = NULL;
      `);

      // Verify DB contains legacy Scrypt hash before authentication
      const preCheck = await db.query(`
        SELECT pin_hash, pin_salt FROM staff_operator_credentials WHERE staff_user_id = '${expediterId}';
      `);
      assert.equal(preCheck.rows[0].pin_salt, legacySalt);
      assert.equal(preCheck.rows[0].pin_hash, legacyHash);
      assert.ok(!preCheck.rows[0].pin_hash.startsWith('$argon2id$'), 'Must be legacy non-Argon2 hash');

      // Authenticate with valid legacy PIN '4321'
      const legacyAuthRes = await server.inject({
        method: 'POST',
        url: '/staff/v1/kds/verify-operator',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ staffUserId: expediterId, pin: '4321' }),
      });
      assert.equal(legacyAuthRes.statusCode, 200);
      assert.equal(JSON.parse(legacyAuthRes.body).staffName, 'Expediter Charlie');

      // Verify DB credentials have been transparently upgraded to Argon2id in-place!
      const postCheck = await db.query(`
        SELECT pin_hash, pin_salt FROM staff_operator_credentials WHERE staff_user_id = '${expediterId}';
      `);
      assert.equal(postCheck.rows[0].pin_salt, 'argon2id');
      assert.ok(
        postCheck.rows[0].pin_hash.startsWith('$argon2id$v=19$m=19456,t=2,p=1$'),
        'Hash must be transparently upgraded to OWASP minimum Argon2id',
      );

      // Verify subsequent authentication works cleanly with the upgraded Argon2id hash
      const upgradedAuthRes = await server.inject({
        method: 'POST',
        url: '/staff/v1/kds/verify-operator',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ staffUserId: expediterId, pin: '4321' }),
      });
      assert.equal(upgradedAuthRes.statusCode, 200);
      assert.equal(JSON.parse(upgradedAuthRes.body).staffName, 'Expediter Charlie');
    });

    // 5.10 Zero secret leakage verification across credentials endpoints
    await t5.test('5.10 Zero secret leakage on all responses', async () => {
      const endpointsToTest = [
        {
          method: 'POST',
          url: `/staff/v1/staff-users/${cookId}/kds-pin`,
          payload: { pin: '1234' },
        },
        {
          method: 'POST',
          url: '/staff/v1/kds/verify-operator',
          payload: { staffUserId: cookId, pin: '1234' },
        },
        {
          method: 'POST',
          url: '/staff/v1/kds/verify-operator',
          payload: { staffUserId: cookId, pin: '0000' },
        },
        {
          method: 'GET',
          url: `/staff/v1/outlets/${outletId}/kds/devices`,
        },
      ];

      for (const ep of endpointsToTest) {
        const res = await server.inject({
          method: ep.method,
          url: ep.url,
          headers: { 'content-type': 'application/json' },
          ...(ep.payload ? { body: JSON.stringify(ep.payload) } : {}),
        });
        const rawText = res.body;
        assert.ok(!rawText.includes('pin_hash'), `Endpoint ${ep.url} must never leak pin_hash`);
        assert.ok(!rawText.includes('pin_salt'), `Endpoint ${ep.url} must never leak pin_salt`);
        assert.ok(!rawText.includes('device_token_hash'), `Endpoint ${ep.url} must never leak device_token_hash`);
        assert.ok(!rawText.includes('$argon2id$'), `Endpoint ${ep.url} must never leak raw Argon2id string`);
      }
    });

    // Reset lockout and clean state for downstream tests
    await db.exec(`
      UPDATE staff_operator_credentials
      SET failed_attempts = 0, locked_until = NULL
      WHERE staff_user_id = '${cookId}';
    `);
  });

  // ── Stage 4: Bump Transitions, Six-Stage Cancellation & Waste ─────────────

  await t.test('6. Bump Ticket Items from New -> Preparing -> Ready', async () => {
    // 6.1 Bump burger to Preparing
    const bumpPrepRes = await server.inject({
      method: 'POST',
      url: `/staff/v1/outlets/${outletId}/kds/tickets/${grillTicketId}/items/${grillItemBurgerId}/bump`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ toStatus: 'Preparing' }),
    });
    assert.equal(bumpPrepRes.statusCode, 200);
    const grillAfterPrep = JSON.parse(bumpPrepRes.body).ticket;
    assert.equal(grillAfterPrep.status, 'Preparing');
    assert.ok(grillAfterPrep.prepStartedAt);

    // 6.2 Bump burger to Ready
    const bumpReadyRes = await server.inject({
      method: 'POST',
      url: `/staff/v1/outlets/${outletId}/kds/tickets/${grillTicketId}/items/${grillItemBurgerId}/bump`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ toStatus: 'Ready' }),
    });
    assert.equal(bumpReadyRes.statusCode, 200);
    const grillAfterReady = JSON.parse(bumpReadyRes.body).ticket;
    assert.equal(grillAfterReady.status, 'Ready');
    assert.ok(grillAfterReady.readyAt);
  });

  await t.test('7. Six-Stage Cancellation & Waste Recording', async () => {
    // 7.1 Cancel 1 Soda while in 'New' stage (Pre-prep: ZERO food waste recorded)
    const cancelNewRes = await server.inject({
      method: 'POST',
      url: `/staff/v1/outlets/${outletId}/kds/tickets/${barTicketId}/items/${barItemSodaId}/cancel`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        cancelQuantity: 1,
        wasteReasonCode: 'CUSTOMER_CANCELLED',
      }),
    });
    assert.equal(cancelNewRes.statusCode, 200);
    const cancelNewBody = JSON.parse(cancelNewRes.body);
    assert.equal(cancelNewBody.wasteRecordId, null); // Zero food waste for 'New' stage

    // Check quantity conservation: ordered(3) = handed_over(0) + cancelled(1) + awaiting(2)
    const sodaItem1 = cancelNewBody.ticket.items[0];
    assert.equal(sodaItem1.orderedQuantity, 3);
    assert.equal(sodaItem1.cancelledQuantity, 1);
    assert.equal(sodaItem1.awaitingFulfillmentQuantity, 2);

    // 7.2 Bump remaining 2 Sodas to 'Preparing'
    await server.inject({
      method: 'POST',
      url: `/staff/v1/outlets/${outletId}/kds/tickets/${barTicketId}/items/${barItemSodaId}/bump`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ toStatus: 'Preparing' }),
    });

    // 7.3 Cancel 1 Soda while in 'Preparing' stage (In-prep: Food waste MUST be logged)
    const cancelPrepRes = await server.inject({
      method: 'POST',
      url: `/staff/v1/outlets/${outletId}/kds/tickets/${barTicketId}/items/${barItemSodaId}/cancel`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        cancelQuantity: 1,
        wasteReasonCode: 'MISTAKE',
      }),
    });
    assert.equal(cancelPrepRes.statusCode, 200);
    const cancelPrepBody = JSON.parse(cancelPrepRes.body);
    assert.ok(cancelPrepBody.wasteRecordId); // Food waste record generated!

    const wasteCheck = await db.query(`
      SELECT * FROM kitchen_waste_records WHERE id = '${cancelPrepBody.wasteRecordId}'
    `);
    assert.equal(wasteCheck.rows[0].waste_stage, 'PREPARING');
    assert.equal(wasteCheck.rows[0].wasted_quantity, 1);
  });

  await t.test('8. Culinary Re-Cook: Independent Food Waste Logging', async () => {
    // Cook accidentally drops a burger during preparation, records waste, and re-cooks without reducing commercial bill
    const wasteRes = await server.inject({
      method: 'POST',
      url: `/staff/v1/outlets/${outletId}/kds/waste`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        orderId: testOrderId,
        ticketId: grillTicketId,
        orderLineId: testOrderLineBurgerId,
        ticketItemId: grillItemBurgerId,
        wastedQuantity: 1,
        wasteStage: 'PREPARING',
        wasteReasonCode: 'DROPPED_FLOOR',
      }),
    });
    assert.equal(wasteRes.statusCode, 201);
    const wasteBody = JSON.parse(wasteRes.body);
    assert.equal(wasteBody.wasteRecord.wasteReasonCode, 'DROPPED_FLOOR');
    assert.equal(wasteBody.wasteRecord.wastedQuantity, 1);
  });

  // ── Stage 5: Handover Authority & Derived Order Completion ────────────────

  await t.test('9. Handover Authority & Derived Order Completion', async () => {
    // 9.1 Line Cook attempting handover in EXPEDITER_CONTROLLED mode fails with 403
    const cookServer = await buildTestServer({
      databaseOptions: { db: drizzleDb },
      fastifyOptions: { logger: false },
      testStaffPrincipal: cookPrincipal,
    });

    const cookHandoverRes = await cookServer.inject({
      method: 'POST',
      url: `/staff/v1/outlets/${outletId}/kds/tickets/${grillTicketId}/items/${grillItemBurgerId}/handover`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ handoverQuantity: 2 }),
    });
    assert.equal(cookHandoverRes.statusCode, 403);
    assert.equal(JSON.parse(cookHandoverRes.body).error.code, 'expediter_handover_required');
    await cookServer.close();

    // 9.2 Expediter hands over 2 Burgers from Grill Ticket
    const expoServer = await buildTestServer({
      databaseOptions: { db: drizzleDb },
      fastifyOptions: { logger: false },
      testStaffPrincipal: expediterPrincipal,
    });

    const expoGrillRes = await expoServer.inject({
      method: 'POST',
      url: `/staff/v1/outlets/${outletId}/kds/tickets/${grillTicketId}/items/${grillItemBurgerId}/handover`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ handoverQuantity: 2 }),
    });
    assert.equal(expoGrillRes.statusCode, 200);
    const grillTicketDone = JSON.parse(expoGrillRes.body).ticket;
    assert.equal(grillTicketDone.status, 'HandedOver');

    // Order should STILL be 'Released' because Bar ticket still has 1 Soda awaiting fulfillment
    const orderCheck1 = await db.query(`SELECT status FROM orders WHERE id = '${testOrderId}'`);
    assert.equal(orderCheck1.rows[0].status, 'Released');

    // 9.3 Expediter hands over remaining 1 Soda from Bar Ticket
    const expoBarRes = await expoServer.inject({
      method: 'POST',
      url: `/staff/v1/outlets/${outletId}/kds/tickets/${barTicketId}/items/${barItemSodaId}/handover`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ handoverQuantity: 1 }),
    });
    assert.equal(expoBarRes.statusCode, 200);
    const barTicketDone = JSON.parse(expoBarRes.body).ticket;
    assert.equal(barTicketDone.status, 'HandedOver');

    // 9.4 Derived Order Completion: Now 100% of items are handed over or cancelled -> orders.status = 'Completed'
    const orderCheck2 = await db.query(`SELECT status, terminal_at FROM orders WHERE id = '${testOrderId}'`);
    assert.equal(orderCheck2.rows[0].status, 'Completed');
    assert.ok(orderCheck2.rows[0].terminal_at);

    // 9.5 Handed over items strictly reject cancellation with 409
    const lateCancelRes = await expoServer.inject({
      method: 'POST',
      url: `/staff/v1/outlets/${outletId}/kds/tickets/${grillTicketId}/items/${grillItemBurgerId}/cancel`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cancelQuantity: 1, wasteReasonCode: 'MISTAKE' }),
    });
    assert.equal(lateCancelRes.statusCode, 409);
    assert.equal(JSON.parse(lateCancelRes.body).error.code, 'item_already_handed_over');

    await expoServer.close();
  });

  await t.test('10. All-Waste Order Derives CANCELLED, NEVER Completed', async () => {
    // Create new order with 1 Burger
    const wastedOrderId = '70600000-0000-0000-0000-000000000002';
    const wastedLineId = '70700000-0000-0000-0000-000000000003';
    const wastedBillId = '70800000-0000-0000-0000-000000000002';

    await db.exec(`
      INSERT INTO "bills" ("id", "tenant_id", "outlet_id", "session_id", "subtotal_paise", "total_payable_paise", "status")
      VALUES ('${wastedBillId}', '${tenantId}', '${outletId}', '70900000-0000-0000-0000-000000000001', 35000, 35000, 'Open');

      INSERT INTO "orders" ("id", "tenant_id", "outlet_id", "context_id", "status", "order_type", "subtotal_paise", "tax_paise", "total_paise", "tracking_token")
      VALUES ('${wastedOrderId}', '${tenantId}', '${outletId}', '${contextId}', 'AwaitingStaffAcceptance', 'DineIn', 35000, 0, 35000, 'trk-706-002');

      INSERT INTO "order_lines" ("id", "tenant_id", "order_id", "menu_item_id", "snapshot_item_name", "snapshot_base_price_paise", "quantity", "line_subtotal_paise")
      VALUES ('${wastedLineId}', '${tenantId}', '${wastedOrderId}', '${itemBurgerId}', 'Classic Burger', 35000, 1, 35000);
    `);

    // Accept & Release
    await server.inject({
      method: 'POST',
      url: `/staff/v1/orders/${wastedOrderId}/accept`,
    });

    const tRes = await server.inject({
      method: 'GET',
      url: `/staff/v1/outlets/${outletId}/kds/tickets`,
    });
    const tickets = JSON.parse(tRes.body).tickets;
    const orderTicket = tickets.find((t) => t.orderId === wastedOrderId);
    assert.ok(orderTicket);

    // Cancel 100% of order quantity
    const cancelRes = await server.inject({
      method: 'POST',
      url: `/staff/v1/outlets/${outletId}/kds/tickets/${orderTicket.id}/items/${orderTicket.items[0].id}/cancel`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cancelQuantity: 1, wasteReasonCode: 'CUSTOMER_CANCELLED' }),
    });
    assert.equal(cancelRes.statusCode, 200);

    // Order status derives CANCELLED, NEVER Completed
    const ordCheck = await db.query(`SELECT status FROM orders WHERE id = '${wastedOrderId}'`);
    assert.equal(ordCheck.rows[0].status, 'Cancelled');
  });

  // ── Stage 6: Event Sourcing & Gapless Cursor Recovery ────────────────────

  await t.test('11. Monotonic Commit-Ordered SSE Sequence & Recovery Polling', async () => {
    // Poll all events from Grill Station starting at sequence 0
    const pollRes = await server.inject({
      method: 'GET',
      url: `/staff/v1/outlets/${outletId}/kds/stations/${grillStationId}/poll?since_sequence=0`,
    });
    assert.equal(pollRes.statusCode, 200);
    const pollBody = JSON.parse(pollRes.body);
    assert.ok(pollBody.events.length >= 3);
    assert.ok(pollBody.lastSequence >= 3);

    // Verify sequences are strictly contiguous and ascending: 1, 2, 3...
    for (let i = 0; i < pollBody.events.length; i++) {
      assert.equal(pollBody.events[i].stationSequence, i + 1);
    }
  });
});
