import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { buildTestServer } from './test-server.ts';

/**
 * Phase 2E.5 Fastify Staff Reports, Reconciliation & Business-Day Close API Test Suite
 *
 * Directive: PO-DIR-2E.5-CASH-DRAWER-MODEL-01 & PO-DIR-2E.5-IMPLEMENTATION-01
 * Scope: Option 3 Cash Drawer Shift & Float Management Ledger, Tiered Dual Custody,
 * Daily POS Tender Summary, Void & Write-Off Audit, Unallocated Receipts Aging,
 * and SP-17 Choice 17.1B Audited Operational Close with Carry-Forward.
 */
async function setupReconciliationTestDb() {
  const db = new PGlite();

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
    '0029_finance_rbac_permissions_seed.sql',
  ];

  for (const mf of migrationFiles) {
    const content = fs.readFileSync(path.resolve(`packages/db/migrations/${mf}`), 'utf8');
    const stmts = content
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const s of stmts) {
      await db.query(s);
    }
  }

  const tenantId = '60000000-0000-0000-0000-000000000001';
  const outletId = '60100000-0000-0000-0000-000000000001';

  const supervisorId = '60200000-0000-0000-0000-000000000001';
  const managerId = '60200000-0000-0000-0000-000000000002';
  const ownerId = '60200000-0000-0000-0000-000000000003';
  const cashierId = '60200000-0000-0000-0000-000000000004';
  const unassignedSupervisorId = '60200000-0000-0000-0000-000000000005';
  const otherOutletId = '60100000-0000-0000-0000-000000000002';

  const supervisorSessionId = '60300000-0000-0000-0000-000000000001';
  const managerSessionId = '60300000-0000-0000-0000-000000000002';
  const ownerSessionId = '60300000-0000-0000-0000-000000000003';
  const cashierSessionId = '60300000-0000-0000-0000-000000000004';
  const unassignedSupervisorSessionId = '60300000-0000-0000-0000-000000000005';

  await db.exec(`
    INSERT INTO "tenants" ("id", "name", "slug") VALUES
    ('${tenantId}', 'Phase 2E.5 Reconciliation Tenant', 'phase-2e5-recon-tenant');

    INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone", "business_day_cutoff_time") VALUES
    ('${outletId}', '${tenantId}', 'Main Indiranagar Outlet', 'Asia/Kolkata', '04:00'),
    ('${otherOutletId}', '${tenantId}', 'Secondary Whitefield Outlet', 'Asia/Kolkata', '04:00');

    INSERT INTO "staff_users" ("id", "tenant_id", "email", "name", "role", "is_active", "is_email_verified", "is_phone_verified", "requires_verification") VALUES
    ('${supervisorId}', '${tenantId}', 'supervisor@example.com', 'Supervisor Sam', 'ShiftSupervisor', true, true, true, false),
    ('${managerId}', '${tenantId}', 'manager@example.com', 'Manager Mary', 'RestaurantManager', true, true, true, false),
    ('${ownerId}', '${tenantId}', 'owner@example.com', 'Owner Bob', 'BusinessOwner', true, true, true, false),
    ('${cashierId}', '${tenantId}', 'cashier@example.com', 'Cashier Charlie', 'Cashier', true, true, true, false),
    ('${unassignedSupervisorId}', '${tenantId}', 'unassigned@example.com', 'Supervisor Uma', 'ShiftSupervisor', true, true, true, false);

    INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id") VALUES
    ('${tenantId}', '${supervisorId}', '${outletId}'),
    ('${tenantId}', '${managerId}', '${outletId}'),
    ('${tenantId}', '${ownerId}', '${outletId}'),
    ('${tenantId}', '${cashierId}', '${outletId}'),
    ('${tenantId}', '${unassignedSupervisorId}', '${otherOutletId}');

    INSERT INTO "staff_sessions" ("id", "tenant_id", "staff_user_id", "provider_session_id", "last_activity_at", "absolute_expires_at") VALUES
    ('${supervisorSessionId}', '${tenantId}', '${supervisorId}', 'ps-supervisor', now(), now() + interval '12 hours'),
    ('${managerSessionId}', '${tenantId}', '${managerId}', 'ps-manager', now(), now() + interval '12 hours'),
    ('${ownerSessionId}', '${tenantId}', '${ownerId}', 'ps-owner', now(), now() + interval '12 hours'),
    ('${cashierSessionId}', '${tenantId}', '${cashierId}', 'ps-cashier', now(), now() + interval '12 hours'),
    ('${unassignedSupervisorSessionId}', '${tenantId}', '${unassignedSupervisorId}', 'ps-unassigned', now(), now() + interval '12 hours');
  `);

  // Provision canonical P0-06 finance role templates and permissions for test tenant, then assign staff
  const seedSql = fs.readFileSync(
    path.resolve('packages/db/migrations/0029_finance_rbac_permissions_seed.sql'),
    'utf8',
  );
  for (const stmt of seedSql.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean)) {
    await db.query(stmt);
  }
  await db.exec(`
    INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status")
    SELECT '${tenantId}', u."id", rt."id",
      CASE WHEN u."id" = '${unassignedSupervisorId}' THEN '${otherOutletId}'::uuid ELSE '${outletId}'::uuid END,
      'active'
    FROM "staff_users" u
    JOIN "role_templates" rt ON rt."tenant_id" = u."tenant_id" AND rt."role_name" = u."role"
    WHERE u."tenant_id" = '${tenantId}';
  `);

  const drizzleDb = drizzle(db);

  const supervisorPrincipal = {
    userId: supervisorId,
    tenantId,
    role: 'ShiftSupervisor',
    name: 'Supervisor Sam',
    email: 'supervisor@example.com',
    sessionId: supervisorSessionId,
  };

  const managerPrincipal = {
    userId: managerId,
    tenantId,
    role: 'RestaurantManager',
    name: 'Manager Mary',
    email: 'manager@example.com',
    sessionId: managerSessionId,
  };

  const ownerPrincipal = {
    userId: ownerId,
    tenantId,
    role: 'BusinessOwner',
    name: 'Owner Bob',
    email: 'owner@example.com',
    sessionId: ownerSessionId,
  };

  const cashierPrincipal = {
    userId: cashierId,
    tenantId,
    role: 'Cashier',
    name: 'Cashier Charlie',
    email: 'cashier@example.com',
    sessionId: cashierSessionId,
  };

  const unassignedSupervisorPrincipal = {
    userId: unassignedSupervisorId,
    tenantId,
    role: 'ShiftSupervisor',
    name: 'Supervisor Uma',
    email: 'unassigned@example.com',
    sessionId: unassignedSupervisorSessionId,
  };

  return {
    db,
    drizzleDb,
    tenantId,
    outletId,
    otherOutletId,
    supervisorId,
    managerId,
    ownerId,
    cashierId,
    unassignedSupervisorId,
    supervisorPrincipal,
    managerPrincipal,
    ownerPrincipal,
    cashierPrincipal,
    unassignedSupervisorPrincipal,
  };
}

test('Phase 2E.5 Fastify Staff Reports, Reconciliation & Business-Day Close API Test Suite', async (t) => {
  const fixture = await setupReconciliationTestDb();

  const supervisorServer = await buildTestServer({
    databaseOptions: { db: fixture.drizzleDb },
    fastifyOptions: { logger: false },
    testStaffPrincipal: fixture.supervisorPrincipal,
  });

  const managerServer = await buildTestServer({
    databaseOptions: { db: fixture.drizzleDb },
    fastifyOptions: { logger: false },
    testStaffPrincipal: fixture.managerPrincipal,
  });

  const ownerServer = await buildTestServer({
    databaseOptions: { db: fixture.drizzleDb },
    fastifyOptions: { logger: false },
    testStaffPrincipal: fixture.ownerPrincipal,
  });

  const cashierServer = await buildTestServer({
    databaseOptions: { db: fixture.drizzleDb },
    fastifyOptions: { logger: false },
    testStaffPrincipal: fixture.cashierPrincipal,
  });

  const unassignedSupervisorServer = await buildTestServer({
    databaseOptions: { db: fixture.drizzleDb },
    fastifyOptions: { logger: false },
    testStaffPrincipal: fixture.unassignedSupervisorPrincipal,
  });

  t.after(async () => {
    await supervisorServer.close();
    await managerServer.close();
    await ownerServer.close();
    await cashierServer.close();
    await unassignedSupervisorServer.close();
  });

  let activeShiftId;

  // ─────────────────────────────────────────────────────────────────────────────
  // 1. POST /staff/v1/cash-drawers/open (Option 3 Float Ledger & Opening)
  // ─────────────────────────────────────────────────────────────────────────────
  await t.test('1.1 Open cash drawer shift creates active shift with opening float (201 Created)', async () => {
    const res = await supervisorServer.inject({
      method: 'POST',
      url: '/staff/v1/cash-drawers/open',
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        drawerId: 'DRAWER-POS-01',
        openingFloatPaise: 50000, // ₹500.00
        businessDate: '2026-11-10',
      },
    });

    assert.equal(res.statusCode, 201);
    const body = JSON.parse(res.payload);
    assert.ok(body.shiftId);
    assert.equal(body.drawerId, 'DRAWER-POS-01');
    assert.equal(body.openingFloatPaise, 50000);
    assert.equal(body.status, 'Open');
    activeShiftId = body.shiftId;
  });

  await t.test('1.2 Second open on already open cash drawer fails closed (409 drawer_already_open)', async () => {
    const res = await supervisorServer.inject({
      method: 'POST',
      url: '/staff/v1/cash-drawers/open',
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        drawerId: 'DRAWER-POS-01',
        openingFloatPaise: 20000,
        businessDate: '2026-11-10',
      },
    });

    assert.equal(res.statusCode, 409);
    const body = JSON.parse(res.payload);
    assert.equal(body.error?.code || body.code, 'drawer_already_open');
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 2. POST /staff/v1/cash-drawers/:shiftId/movements (Drop, Payout, Addition)
  // ─────────────────────────────────────────────────────────────────────────────
  await t.test('2.1 Record CASH_DROP movement (201 Created)', async () => {
    const res = await supervisorServer.inject({
      method: 'POST',
      url: `/staff/v1/cash-drawers/${activeShiftId}/movements`,
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        movementType: 'CASH_DROP',
        amountPaise: 15000, // ₹150.00 drop into drop-safe
        reason: 'Midday safe deposit drop',
        referenceId: 'DROP-ENV-01',
      },
    });

    assert.equal(res.statusCode, 201);
    const body = JSON.parse(res.payload);
    assert.ok(body.movementId);
    assert.equal(body.movementType, 'CASH_DROP');
    assert.equal(body.amountPaise, 15000);
    assert.equal(body.staffId, fixture.supervisorId);
  });

  await t.test('2.2 Record CASH_PAYOUT movement (201 Created)', async () => {
    const res = await supervisorServer.inject({
      method: 'POST',
      url: `/staff/v1/cash-drawers/${activeShiftId}/movements`,
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        movementType: 'CASH_PAYOUT',
        amountPaise: 5000, // ₹50.00 emergency milk payout
        reason: 'Emergency dairy purchase with voucher',
      },
    });

    assert.equal(res.statusCode, 201);
    const body = JSON.parse(res.payload);
    assert.equal(body.movementType, 'CASH_PAYOUT');
    assert.equal(body.amountPaise, 5000);
  });

  await t.test('2.3 Record CASH_ADDITION movement (201 Created)', async () => {
    const res = await supervisorServer.inject({
      method: 'POST',
      url: `/staff/v1/cash-drawers/${activeShiftId}/movements`,
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        movementType: 'CASH_ADDITION',
        amountPaise: 10000, // ₹100.00 additional coin roll added
        reason: 'Coin roll replenishment from office safe',
      },
    });

    assert.equal(res.statusCode, 201);
    const body = JSON.parse(res.payload);
    assert.equal(body.movementType, 'CASH_ADDITION');
    assert.equal(body.amountPaise, 10000);
  });

  await t.test('2.4 Invalid movement with non-positive amount rejected (400 Bad Request)', async () => {
    const res = await supervisorServer.inject({
      method: 'POST',
      url: `/staff/v1/cash-drawers/${activeShiftId}/movements`,
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        movementType: 'CASH_DROP',
        amountPaise: 0,
        reason: 'Invalid zero drop',
      },
    });

    assert.equal(res.statusCode, 400);
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 3. GET /staff/v1/cash-drawers/active (Real-time Expected Cash Calculation)
  // ─────────────────────────────────────────────────────────────────────────────
  await t.test('3.1 Get active cash drawer shift returns accurate expected cash formula (200 OK)', async () => {
    // Expected Cash = Opening Float (50000) - Drops (15000) - Payouts (5000) + Additions (10000) = 40000 paise (₹400.00)
    const res = await supervisorServer.inject({
      method: 'GET',
      url: `/staff/v1/cash-drawers/active?outletId=${fixture.outletId}&drawerId=DRAWER-POS-01`,
      headers: { 'x-outlet-id': fixture.outletId },
    });

    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.equal(body.shiftId, activeShiftId);
    assert.equal(body.status, 'Open');
    assert.equal(body.openingFloatPaise, 50000);
    assert.equal(body.expectedCashPaise, 40000);
    assert.equal(body.movements.length, 3);
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 4. POST /staff/v1/cash-drawers/:shiftId/close (Tier 1: Exact Balance)
  // ─────────────────────────────────────────────────────────────────────────────
  await t.test('4.1 Close cash drawer with exact physical cash matches expected (200 OK, Closed, None)', async () => {
    const res = await supervisorServer.inject({
      method: 'POST',
      url: `/staff/v1/cash-drawers/${activeShiftId}/close`,
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        physicalCashPaise: 40000, // Exact match
      },
    });

    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.equal(body.status, 'Closed');
    assert.equal(body.escalationStatus, 'None');
    assert.equal(body.cashVariancePaise, 0);
    assert.equal(body.warning, null);
  });

  await t.test('4.2 Small positive variance (+5000 paise <= ₹100) returns non-blocking supervisor warning (200 OK)', async () => {
    // Open a temporary shift on DRAWER-POS-02
    const openRes = await supervisorServer.inject({
      method: 'POST',
      url: '/staff/v1/cash-drawers/open',
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        drawerId: 'DRAWER-POS-02',
        openingFloatPaise: 20000,
        businessDate: '2026-11-10',
      },
    });
    assert.equal(openRes.statusCode, 201);
    const tempShiftId = JSON.parse(openRes.payload).shiftId;

    const closeRes = await supervisorServer.inject({
      method: 'POST',
      url: `/staff/v1/cash-drawers/${tempShiftId}/close`,
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        physicalCashPaise: 25000, // +5000 paise (+₹50.00 <= ₹100 threshold)
      },
    });

    assert.equal(closeRes.statusCode, 200);
    const body = JSON.parse(closeRes.payload);
    assert.equal(body.status, 'Closed');
    assert.equal(body.escalationStatus, 'None');
    assert.equal(body.cashVariancePaise, 5000);
    assert.ok(body.warning && body.warning.includes('Non-blocking supervisor warning'), 'Warning returned for small variance');
  });

  await t.test('4.3 Small negative variance (-5000 paise >= -₹100) preserves signed negative variance and returns warning (200 OK)', async () => {
    // Open another temporary shift on DRAWER-POS-02
    const openRes = await supervisorServer.inject({
      method: 'POST',
      url: '/staff/v1/cash-drawers/open',
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        drawerId: 'DRAWER-POS-02',
        openingFloatPaise: 20000,
        businessDate: '2026-11-10',
      },
    });
    assert.equal(openRes.statusCode, 201);
    const tempShiftId = JSON.parse(openRes.payload).shiftId;

    const closeRes = await supervisorServer.inject({
      method: 'POST',
      url: `/staff/v1/cash-drawers/${tempShiftId}/close`,
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        physicalCashPaise: 15000, // -5000 paise (-₹50.00 >= -₹100 threshold)
      },
    });

    assert.equal(closeRes.statusCode, 200);
    const body = JSON.parse(closeRes.payload);
    assert.equal(body.status, 'Closed');
    assert.equal(body.escalationStatus, 'None');
    assert.equal(body.cashVariancePaise, -5000);
    assert.ok(body.warning && body.warning.includes('Non-blocking supervisor warning'), 'Warning returned for small negative variance');
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 5. Tiered Dual Custody: Level 3 Moderate Variance & Anti-Self-Approval
  // ─────────────────────────────────────────────────────────────────────────────
  let modShiftId;
  await t.test('5.1 Open second shift for moderate variance testing', async () => {
    const res = await supervisorServer.inject({
      method: 'POST',
      url: '/staff/v1/cash-drawers/open',
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        drawerId: 'DRAWER-POS-01',
        openingFloatPaise: 30000,
        businessDate: '2026-11-10',
      },
    });

    assert.equal(res.statusCode, 201);
    modShiftId = JSON.parse(res.payload).shiftId;
  });

  await t.test('5.2 Self-approval attempt on closing variance is rejected (403 self_approval_denied)', async () => {
    const res = await supervisorServer.inject({
      method: 'POST',
      url: `/staff/v1/cash-drawers/${modShiftId}/close`,
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        physicalCashPaise: 50000, // +20000 paise variance (₹200 overage)
        approverStaffId: fixture.supervisorId, // Supervisor Sam attempting self-approval!
      },
    });

    assert.equal(res.statusCode, 403);
    const body = JSON.parse(res.payload);
    assert.equal(body.error?.code || body.code, 'self_approval_denied');
  });

  await t.test('5.3 Close with moderate variance without manager records ClosedWithException & Pending (200 OK)', async () => {
    const res = await supervisorServer.inject({
      method: 'POST',
      url: `/staff/v1/cash-drawers/${modShiftId}/close`,
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        physicalCashPaise: 50000, // +20000 paise variance
        notes: 'Manager is off-site; conditional close recorded for morning audit review',
      },
    });

    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.equal(body.status, 'ClosedWithException');
    assert.equal(body.escalationStatus, 'Pending');
    assert.equal(body.cashVariancePaise, 20000);
  });

  await t.test('5.4 DEF-2E.5-01: Next-shift opening on DRAWER-POS-01 blocked while previous shift has pending escalation (409 drawer_escalation_review_required)', async () => {
    const res = await supervisorServer.inject({
      method: 'POST',
      url: '/staff/v1/cash-drawers/open',
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        drawerId: 'DRAWER-POS-01',
        openingFloatPaise: 25000,
        businessDate: '2026-11-10',
      },
    });

    assert.equal(res.statusCode, 409);
    const body = JSON.parse(res.payload);
    assert.equal(body.error?.code || body.code, 'drawer_escalation_review_required');
  });

  await t.test('5.5 DEF-2E.5-01: Independent drawer handling - DRAWER-POS-03 opens cleanly while DRAWER-POS-01 is blocked', async () => {
    const res = await supervisorServer.inject({
      method: 'POST',
      url: '/staff/v1/cash-drawers/open',
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        drawerId: 'DRAWER-POS-03',
        openingFloatPaise: 15000,
        businessDate: '2026-11-10',
      },
    });

    assert.equal(res.statusCode, 201);
    const body = JSON.parse(res.payload);
    assert.equal(body.drawerId, 'DRAWER-POS-03');
    assert.equal(body.status, 'Open');

    // Close DRAWER-POS-03 to leave state clean
    const closeRes = await supervisorServer.inject({
      method: 'POST',
      url: `/staff/v1/cash-drawers/${body.shiftId}/close`,
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        physicalCashPaise: 15000,
      },
    });
    assert.equal(closeRes.statusCode, 200);
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 6. POST /staff/v1/cash-drawers/:shiftId/escalation-approve (Dual Custody Escalation)
  // ─────────────────────────────────────────────────────────────────────────────
  await t.test('6.1 Non-manager cannot approve drawer escalation (403 insufficient_role)', async () => {
    const res = await supervisorServer.inject({
      method: 'POST',
      url: `/staff/v1/cash-drawers/${modShiftId}/escalation-approve`,
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        decision: 'Approved',
        notes: 'Supervisor trying to approve own escalation',
      },
    });

    assert.equal(res.statusCode, 403);
    const body = JSON.parse(res.payload);
    assert.ok(['insufficient_role', 'self_approval_denied'].includes(body.error?.code || body.code));
  });

  await t.test('6.2 Manager escalation rejection preserves ClosedWithException / Rejected and keeps next shift blocked', async () => {
    const res = await managerServer.inject({
      method: 'POST',
      url: `/staff/v1/cash-drawers/${modShiftId}/escalation-approve`,
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        decision: 'Rejected',
        notes: 'Cash count discrepancies unverified. Audit investigation opened.',
      },
    });

    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.equal(body.status, 'ClosedWithException');
    assert.equal(body.escalationStatus, 'Rejected');

    // Verify next shift on DRAWER-POS-01 is STILL blocked!
    const openRes = await supervisorServer.inject({
      method: 'POST',
      url: '/staff/v1/cash-drawers/open',
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        drawerId: 'DRAWER-POS-01',
        openingFloatPaise: 25000,
        businessDate: '2026-11-10',
      },
    });
    assert.equal(openRes.statusCode, 409);
    assert.equal(JSON.parse(openRes.payload).error?.code || JSON.parse(openRes.payload).code, 'drawer_escalation_review_required');
  });

  await t.test('6.3 Restaurant Manager approves escalation, transitioning shift to Closed and releasing block (200 OK)', async () => {
    const res = await managerServer.inject({
      method: 'POST',
      url: `/staff/v1/cash-drawers/${modShiftId}/escalation-approve`,
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        decision: 'Approved',
        notes: 'Manager Mary audited cash envelope count; variance accepted',
      },
    });

    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.equal(body.status, 'Closed');
    assert.equal(body.escalationStatus, 'Approved');
    assert.equal(body.approverStaffId, fixture.managerId);
    assert.ok(body.reviewAuditId);

    // Verify next shift on DRAWER-POS-01 now opens cleanly!
    const openRes = await supervisorServer.inject({
      method: 'POST',
      url: '/staff/v1/cash-drawers/open',
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        drawerId: 'DRAWER-POS-01',
        openingFloatPaise: 25000,
        businessDate: '2026-11-10',
      },
    });
    assert.equal(openRes.statusCode, 201);
    const openedShift = JSON.parse(openRes.payload);

    // Close it so drawer is free
    const closeRes = await supervisorServer.inject({
      method: 'POST',
      url: `/staff/v1/cash-drawers/${openedShift.shiftId}/close`,
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        physicalCashPaise: 25000,
      },
    });
    assert.equal(closeRes.statusCode, 200);
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 7. Tiered Dual Custody Level 4: High Variance (> ₹1,000) Mandatory Incident Notes
  // ─────────────────────────────────────────────────────────────────────────────
  let highShiftId;
  await t.test('7.1 Open shift for high variance test', async () => {
    const res = await supervisorServer.inject({
      method: 'POST',
      url: '/staff/v1/cash-drawers/open',
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        drawerId: 'DRAWER-POS-01',
        openingFloatPaise: 30000,
        businessDate: '2026-11-10',
      },
    });

    assert.equal(res.statusCode, 201);
    highShiftId = JSON.parse(res.payload).shiftId;
  });

  await t.test('7.2 High variance (> ₹1000) without incident notes rejected (400 incident_notes_required)', async () => {
    const res = await supervisorServer.inject({
      method: 'POST',
      url: `/staff/v1/cash-drawers/${highShiftId}/close`,
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        physicalCashPaise: 180000, // +150000 paise variance (₹1,500 overage)
        notes: 'High overage without incident details',
      },
    });

    assert.equal(res.statusCode, 400);
    const body = JSON.parse(res.payload);
    assert.equal(body.error?.code || body.code, 'incident_notes_required');
  });

  await t.test('7.3 High variance with incident notes and manager sign-off closes shift (200 OK)', async () => {
    const res = await supervisorServer.inject({
      method: 'POST',
      url: `/staff/v1/cash-drawers/${highShiftId}/close`,
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        physicalCashPaise: 180000,
        incidentNotes: 'Large cash advance collected for banquet catering contract',
        approverStaffId: fixture.managerId,
        approvalNotes: 'Manager Mary verified signed catering agreement and approved intake',
      },
    });

    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.equal(body.status, 'Closed');
    assert.equal(body.escalationStatus, 'Approved');
    assert.equal(body.cashVariancePaise, 150000);
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 8. Business-Day Close: Prerequisites, Carry-Forward & Idempotency
  // ─────────────────────────────────────────────────────────────────────────────
  await t.test('8.1 Business-day close blocked if an open cash drawer remains (409 unclosed_cash_drawers_remain)', async () => {
    // Open a drawer on DRAWER-POS-02
    await supervisorServer.inject({
      method: 'POST',
      url: '/staff/v1/cash-drawers/open',
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        drawerId: 'DRAWER-POS-02',
        openingFloatPaise: 10000,
        businessDate: '2026-11-10',
      },
    });

    const res = await managerServer.inject({
      method: 'POST',
      url: '/staff/v1/day-close/execute',
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        businessDate: '2026-11-10',
        idempotencyKey: 'IDEM-CLOSE-FAIL-01',
      },
    });

    assert.equal(res.statusCode, 409);
    const body = JSON.parse(res.payload);
    assert.equal(body.error?.code || body.code, 'unclosed_cash_drawers_remain');
  });

  await t.test('8.2 Close DRAWER-POS-02 to unblock business-day close', async () => {
    const active = await supervisorServer.inject({
      method: 'GET',
      url: `/staff/v1/cash-drawers/active?outletId=${fixture.outletId}&drawerId=DRAWER-POS-02`,
      headers: { 'x-outlet-id': fixture.outletId },
    });
    const shift = JSON.parse(active.payload);

    const close = await supervisorServer.inject({
      method: 'POST',
      url: `/staff/v1/cash-drawers/${shift.shiftId}/close`,
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        physicalCashPaise: 10000,
      },
    });
    assert.equal(close.statusCode, 200);
  });

  await t.test('8.3 SP-17 Choice 17.1B: Business-day close executes with carried-forward open sessions & bills (200 OK)', async () => {
    // Insert an active dine-in table session and open accumulating bill across cutoff
    const scId = crypto.randomUUID();
    const sessId = crypto.randomUUID();
    const billId = crypto.randomUUID();

    await fixture.db.exec(`
      INSERT INTO service_contexts (id, tenant_id, outlet_id, label, context_type, uses_table_session, context_generation, is_active)
      VALUES ('${scId}', '${fixture.tenantId}', '${fixture.outletId}', 'Table 14', 'DineIn', true, 1, true);

      INSERT INTO table_sessions (id, tenant_id, outlet_id, context_id, status)
      VALUES ('${sessId}', '${fixture.tenantId}', '${fixture.outletId}', '${scId}', 'Open');

      INSERT INTO bills (id, tenant_id, outlet_id, session_id, total_payable_paise, status)
      VALUES ('${billId}', '${fixture.tenantId}', '${fixture.outletId}', '${sessId}', 12500, 'Open');
    `);

    const res = await managerServer.inject({
      method: 'POST',
      url: '/staff/v1/day-close/execute',
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        businessDate: '2026-11-10',
        idempotencyKey: 'IDEM-DAY-CLOSE-EXEC-01',
      },
    });

    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.equal(body.status, 'Closed');
    assert.equal(body.businessDate, '2026-11-10');
    assert.equal(body.carriedForwardSessions.length, 1);
    assert.equal(body.carriedForwardSessions[0].sessionId, sessId);
    assert.equal(body.carriedForwardBills.length, 1);
    assert.equal(body.carriedForwardBills[0].billId, billId);

    // Verify Option 17.1B core invariant: underlying table session and bill remain OPEN (zero forced settlements)
    const sessCheck = await fixture.db.query(`SELECT status FROM table_sessions WHERE id = '${sessId}';`);
    assert.equal(sessCheck.rows[0].status, 'Open');
    const billCheck = await fixture.db.query(`SELECT status FROM bills WHERE id = '${billId}';`);
    assert.equal(billCheck.rows[0].status, 'Open');
  });

  await t.test('8.4 Duplicate business-day close on same date rejected (409 business_day_already_closed)', async () => {
    const res = await managerServer.inject({
      method: 'POST',
      url: '/staff/v1/day-close/execute',
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        businessDate: '2026-11-10',
        idempotencyKey: 'IDEM-DAY-CLOSE-EXEC-DIFF-KEY',
      },
    });

    assert.equal(res.statusCode, 409);
    const body = JSON.parse(res.payload);
    assert.equal(body.error?.code || body.code, 'business_day_already_closed');
  });

  await t.test('8.5 Replay business-day close with identical idempotency key returns cached record', async () => {
    const res = await managerServer.inject({
      method: 'POST',
      url: '/staff/v1/day-close/execute',
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        businessDate: '2026-11-10',
        idempotencyKey: 'IDEM-DAY-CLOSE-EXEC-01',
      },
    });

    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.equal(body.businessDate, '2026-11-10');
    assert.equal(body.status, 'Closed');
  });

  await t.test('8.6 Q-025: Valid assigned Shift Supervisor successfully executes business-day close (200 OK)', async () => {
    const res = await supervisorServer.inject({
      method: 'POST',
      url: '/staff/v1/day-close/execute',
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        businessDate: '2026-11-11',
        idempotencyKey: 'IDEM-DAY-CLOSE-SUPERVISOR-01',
      },
    });

    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.equal(body.businessDate, '2026-11-11');
    assert.equal(body.status, 'Closed');
    assert.equal(body.closedByStaffId, fixture.supervisorId);
  });

  await t.test('8.7 Unassigned supervisor attempting business-day close is rejected (403 outlet_access_denied)', async () => {
    const res = await unassignedSupervisorServer.inject({
      method: 'POST',
      url: '/staff/v1/day-close/execute',
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        businessDate: '2026-11-12',
        idempotencyKey: 'IDEM-DAY-CLOSE-UNASSIGNED-FAIL',
      },
    });

    assert.equal(res.statusCode, 403);
    const body = JSON.parse(res.payload);
    assert.equal(body.error?.code || body.code, 'outlet_access_denied');
  });

  await t.test('8.8 Cashier attempting business-day close is rejected (403 permission_denied)', async () => {
    const res = await cashierServer.inject({
      method: 'POST',
      url: '/staff/v1/day-close/execute',
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        businessDate: '2026-11-12',
        idempotencyKey: 'IDEM-DAY-CLOSE-CASHIER-FAIL',
      },
    });

    assert.equal(res.statusCode, 403);
    const body = JSON.parse(res.payload);
    assert.equal(body.error?.code || body.code, 'permission_denied');
  });

  let excShiftId;
  await t.test('8.9 Shift Supervisor attempting day-close escalation self-approval is rejected (403 self_approval_denied)', async () => {
    // Seed an exception shift on date 2026-11-12
    excShiftId = crypto.randomUUID();
    await fixture.db.query(`
      INSERT INTO cash_drawer_shifts (id, tenant_id, outlet_id, drawer_id, business_date, opened_by_staff_id, closed_by_staff_id, opening_float_paise, physical_cash_paise, expected_cash_paise, cash_variance_paise, status, escalation_status, escalation_reason, opened_at, closed_at)
      VALUES ('${excShiftId}', '${fixture.tenantId}', '${fixture.outletId}', 'DRAWER-EXC-01', '2026-11-12', '${fixture.supervisorId}', '${fixture.supervisorId}', 10000, 30000, 10000, 20000, 'ClosedWithException', 'Pending', 'Unapproved variance', now(), now());
    `);

    const res = await supervisorServer.inject({
      method: 'POST',
      url: '/staff/v1/day-close/execute',
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        businessDate: '2026-11-12',
        idempotencyKey: 'IDEM-DAY-CLOSE-SELF-APPROVE-FAIL',
        approverStaffId: fixture.supervisorId, // Supervisor attempting self-approval
        approvalNotes: 'Self approved',
      },
    });

    assert.equal(res.statusCode, 403);
    const body = JSON.parse(res.payload);
    assert.equal(body.error?.code || body.code, 'self_approval_denied');
  });

  await t.test('8.10 Shift Supervisor attempting day-close escalation approval as approver is rejected (403 approver_lacks_permission)', async () => {
    const res = await managerServer.inject({
      method: 'POST',
      url: '/staff/v1/day-close/execute',
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        businessDate: '2026-11-12',
        idempotencyKey: 'IDEM-DAY-CLOSE-SUPERVISOR-APPROVER-FAIL',
        approverStaffId: fixture.supervisorId, // Supervisor has no escalation approval authority
        approvalNotes: 'Manager Mary designating Supervisor Sam as approver',
      },
    });

    assert.equal(res.statusCode, 403);
    const body = JSON.parse(res.payload);
    assert.equal(body.error?.code || body.code, 'approver_lacks_permission');
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 9. GET /staff/v1/day-close/history (History Retrieval)
  // ─────────────────────────────────────────────────────────────────────────────
  await t.test('9.1 Get business-day close history returns closed snapshots (200 OK)', async () => {
    const res = await managerServer.inject({
      method: 'GET',
      url: `/staff/v1/day-close/history?outletId=${fixture.outletId}`,
      headers: { 'x-outlet-id': fixture.outletId },
    });

    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.equal(body.totalRecords, 2);
    assert.ok(body.history.some((h) => h.businessDate === '2026-11-10' && h.status === 'Closed'));
    assert.ok(body.history.some((h) => h.businessDate === '2026-11-11' && h.status === 'Closed'));
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 10. Reports: POS Tender Summary, Void Audit & Aging
  // ─────────────────────────────────────────────────────────────────────────────
  await t.test('10.1 GET /staff/v1/reports/pos-tender-summary returns tender breakdown & drawer summary (200 OK)', async () => {
    const res = await managerServer.inject({
      method: 'GET',
      url: `/staff/v1/reports/pos-tender-summary?outletId=${fixture.outletId}&businessDate=2026-11-10`,
      headers: { 'x-outlet-id': fixture.outletId },
    });

    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.equal(body.businessDate, '2026-11-10');
    assert.ok(body.tenders);
    assert.ok(body.tenders.Cash);
    assert.ok(body.tenders.Card);
    assert.ok(body.tenders.UPI);
    assert.ok(body.tenders.ExternalReceipt);
    assert.ok(body.cashDrawerSummary);
    assert.ok(body.cashDrawerSummary.shiftsCount >= 4);
  });

  await t.test('10.2 GET /staff/v1/reports/void-and-write-off-audit returns audit logs (200 OK)', async () => {
    const res = await managerServer.inject({
      method: 'GET',
      url: `/staff/v1/reports/void-and-write-off-audit?outletId=${fixture.outletId}&businessDate=2026-11-10`,
      headers: { 'x-outlet-id': fixture.outletId },
    });

    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.equal(body.businessDate, '2026-11-10');
    assert.ok(Array.isArray(body.voids));
    assert.ok(Array.isArray(body.writeOffs));
  });

  await t.test('10.3 GET /staff/v1/reports/unallocated-receipts-aging returns aging buckets (200 OK)', async () => {
    // Seed external receipts across different age brackets
    await fixture.db.query(`
      INSERT INTO external_money_receipts (id, tenant_id, outlet_id, payment_method, amount_paise, reference_id, reported_by_staff_id, status, notes, created_at)
      VALUES
        (gen_random_uuid(), '${fixture.tenantId}', '${fixture.outletId}', 'Cash', 5000, 'REF-API-1', '${fixture.supervisorId}', 'Unresolved', '1 hour old', now() - interval '1 hour'),
        (gen_random_uuid(), '${fixture.tenantId}', '${fixture.outletId}', 'UPI', 10000, 'REF-API-2', '${fixture.supervisorId}', 'Unresolved', '36 hours old', now() - interval '36 hours'),
        (gen_random_uuid(), '${fixture.tenantId}', '${fixture.outletId}', 'Card', 15000, 'REF-API-3', '${fixture.supervisorId}', 'Unresolved', '4 days old', now() - interval '96 hours'),
        (gen_random_uuid(), '${fixture.tenantId}', '${fixture.outletId}', 'Cash', 20000, 'REF-API-4', '${fixture.supervisorId}', 'Unresolved', '10 days old', now() - interval '240 hours');
    `);

    const res = await managerServer.inject({
      method: 'GET',
      url: `/staff/v1/reports/unallocated-receipts-aging?outletId=${fixture.outletId}`,
      headers: { 'x-outlet-id': fixture.outletId },
    });

    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.equal(body.totalUnallocatedCount, 4);
    assert.equal(body.totalUnallocatedPaise, 50000);
    assert.equal(body.buckets.find((b) => b.label === '<24h').count, 1);
    assert.equal(body.buckets.find((b) => b.label === '24-48h').count, 1);
    assert.equal(body.buckets.find((b) => b.label === '48h-7d').count, 1);
    assert.equal(body.buckets.find((b) => b.label === '>7d').count, 1);
  });

  await t.test('10.4 Q-025: Shift Supervisor attempting to view financial reports is rejected (403 permission_denied)', async () => {
    // POS tender summary
    const resTender = await supervisorServer.inject({
      method: 'GET',
      url: `/staff/v1/reports/pos-tender-summary?outletId=${fixture.outletId}&businessDate=2026-11-10`,
      headers: { 'x-outlet-id': fixture.outletId },
    });
    assert.equal(resTender.statusCode, 403, 'Supervisor cannot view tender summary');
    assert.equal(JSON.parse(resTender.payload).error?.code || JSON.parse(resTender.payload).code, 'permission_denied');

    // Void and write-off audit
    const resVoid = await supervisorServer.inject({
      method: 'GET',
      url: `/staff/v1/reports/void-and-write-off-audit?outletId=${fixture.outletId}&businessDate=2026-11-10`,
      headers: { 'x-outlet-id': fixture.outletId },
    });
    assert.equal(resVoid.statusCode, 403, 'Supervisor cannot view void audit report');
    assert.equal(JSON.parse(resVoid.payload).error?.code || JSON.parse(resVoid.payload).code, 'permission_denied');

    // Unallocated receipts aging
    const resAging = await supervisorServer.inject({
      method: 'GET',
      url: `/staff/v1/reports/unallocated-receipts-aging?outletId=${fixture.outletId}`,
      headers: { 'x-outlet-id': fixture.outletId },
    });
    assert.equal(resAging.statusCode, 403, 'Supervisor cannot view unallocated aging report');
    assert.equal(JSON.parse(resAging.payload).error?.code || JSON.parse(resAging.payload).code, 'permission_denied');

    // Day close history
    const resHistory = await supervisorServer.inject({
      method: 'GET',
      url: `/staff/v1/day-close/history?outletId=${fixture.outletId}`,
      headers: { 'x-outlet-id': fixture.outletId },
    });
    assert.equal(resHistory.statusCode, 403, 'Supervisor cannot view day close history');
    assert.equal(JSON.parse(resHistory.payload).error?.code || JSON.parse(resHistory.payload).code, 'permission_denied');
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 11. GET /staff/v1/cash-drawers/escalations/pending (Manager Morning Review Queue)
  // ─────────────────────────────────────────────────────────────────────────────
  await t.test('11.1 Non-manager cannot view pending escalations queue (403 insufficient_role)', async () => {
    const res = await supervisorServer.inject({
      method: 'GET',
      url: `/staff/v1/cash-drawers/escalations/pending?outletId=${fixture.outletId}`,
      headers: { 'x-outlet-id': fixture.outletId },
    });

    assert.equal(res.statusCode, 403);
  });

  await t.test('11.2 Restaurant Manager views pending escalations queue (200 OK)', async () => {
    const res = await managerServer.inject({
      method: 'GET',
      url: `/staff/v1/cash-drawers/escalations/pending?outletId=${fixture.outletId}`,
      headers: { 'x-outlet-id': fixture.outletId },
    });

    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.ok(Array.isArray(body.escalations));
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 12. GAP-2E.5-02 Durable Financial Escalation Notifications
  // ─────────────────────────────────────────────────────────────────────────────
  let alertNotificationId;
  await t.test('12.1 GET /staff/v1/notifications/financial-escalations returns high-variance alert (200 OK)', async () => {
    const res = await managerServer.inject({
      method: 'GET',
      url: `/staff/v1/notifications/financial-escalations?outletId=${fixture.outletId}`,
      headers: { 'x-outlet-id': fixture.outletId },
    });

    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.ok(Array.isArray(body.notifications));
    assert.ok(body.notifications.length >= 1, 'At least one durable notification recorded');

    const highAlert = body.notifications.find((n) => n.shiftId === highShiftId);
    assert.ok(highAlert, 'High variance alert found for highShiftId');
    assert.equal(highAlert.severity, 'CRITICAL');
    assert.equal(highAlert.alertType, 'BUSINESS_OWNER_HIGH_CASH_VARIANCE_ALERT');
    assert.equal(highAlert.variancePaise, 150000);
    assert.equal(highAlert.status, 'Pending');
    alertNotificationId = highAlert.id;
  });

  await t.test('12.2 POST /staff/v1/notifications/financial-escalations/:id/retry triggers delivery retry (200 OK)', async () => {
    const res = await managerServer.inject({
      method: 'POST',
      url: `/staff/v1/notifications/financial-escalations/${alertNotificationId}/retry`,
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
      },
    });

    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.equal(body.id, alertNotificationId);
    assert.equal(body.status, 'Delivered');
    assert.equal(body.deliveryStatus, 'Delivered');
    assert.equal(body.attemptCount, 1);
    assert.ok(body.lastAttemptedAt);
  });

  await t.test('12.3 POST /staff/v1/notifications/financial-escalations/:id/acknowledge is BusinessOwner-only (Manager 403, Owner 200)', async () => {
    const managerRes = await managerServer.inject({
      method: 'POST',
      url: `/staff/v1/notifications/financial-escalations/${alertNotificationId}/acknowledge`,
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        resolutionNotes: 'Manager attempting BusinessOwner-only acknowledgment.',
      },
    });
    assert.equal(managerRes.statusCode, 403, 'RestaurantManager must NOT acknowledge BusinessOwner alert');
    assert.equal(JSON.parse(managerRes.payload).error?.code || JSON.parse(managerRes.payload).code, 'permission_denied');

    const res = await ownerServer.inject({
      method: 'POST',
      url: `/staff/v1/notifications/financial-escalations/${alertNotificationId}/acknowledge`,
      headers: { 'x-outlet-id': fixture.outletId },
      payload: {
        outletId: fixture.outletId,
        resolutionNotes: 'Business Owner Bob acknowledged large catering cash variance on morning review call.',
      },
    });

    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.payload);
    assert.equal(body.id, alertNotificationId);
    assert.equal(body.status, 'Acknowledged');
    assert.equal(body.acknowledgmentStatus, 'Acknowledged');
    assert.equal(body.acknowledgedByStaffId, fixture.ownerId);
    assert.ok(body.acknowledgedAt);
  });
});
