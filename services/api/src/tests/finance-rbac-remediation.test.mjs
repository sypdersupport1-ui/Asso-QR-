/**
 * services/api/src/tests/finance-rbac-remediation.test.mjs
 *
 * Dedicated P0-06 Finance RBAC Security Remediation test suite.
 * Covers all 11 repaired authorization sites, CASH_PAYOUT separation,
 * Cashier own-shift close restriction, BusinessOwner-only alert acknowledgment,
 * internal-only day-close tender summary, dynamic grant/revocation,
 * Migration 0029 backfill idempotency, and future tenant provisioning.
 */

import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { sql } from 'drizzle-orm';
import {
  openCashDrawerShiftOperation,
  recordCashDrawerMovementOperation,
  closeCashDrawerShiftOperation,
  listPendingCashDrawerEscalationsOperation,
  listFinancialEscalationNotificationsOperation,
  retryFinancialEscalationNotificationOperation,
  acknowledgeFinancialEscalationNotificationOperation,
} from '../domain/cash-drawer-service.ts';
import {
  getDailyPosTenderSummary,
  getVoidAndWriteOffAuditReport,
  getUnallocatedReceiptAgingReport,
  executeBusinessDayClose,
  getBusinessDayCloseHistory,
} from '../domain/reconciliation-service.ts';
import { provisionDefaultFinanceRolePermissions } from '../domain/rbac-service.ts';

const MIGRATIONS_DIR = path.resolve('packages/db/migrations');
const JOURNAL_PATH = path.join(MIGRATIONS_DIR, 'meta', '_journal.json');

const TENANT_A = '90000000-0000-4000-8000-000000000001';
const TENANT_B = '90000000-0000-4000-8000-000000000002';
const TENANT_NEW = '90000000-0000-4000-8000-000000000003';

const OUTLET_A1 = '90100000-0000-4000-8000-000000000001';
const OUTLET_A2 = '90100000-0000-4000-8000-000000000002';
const OUTLET_B1 = '90100000-0000-4000-8000-000000000003';

const IDS = {
  kitchen: '90200000-0000-4000-8000-000000000001',
  waiter: '90200000-0000-4000-8000-000000000002',
  cashier: '90200000-0000-4000-8000-000000000003',
  supervisor: '90200000-0000-4000-8000-000000000004',
  manager: '90200000-0000-4000-8000-000000000005',
  owner: '90200000-0000-4000-8000-000000000006',
  unassignedMgr: '90200000-0000-4000-8000-000000000007',
  tenantBOwner: '90200000-0000-4000-8000-000000000008',
  noRoleUser: '90200000-0000-4000-8000-000000000009',
  customRoleUser: '90200000-0000-4000-8000-000000000010',
};

const SESS = Object.fromEntries(
  Object.keys(IDS).map((k, i) => [k, `90300000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`]),
);

const CUSTOM_ROLE_ID = '90400000-0000-4000-8000-000000000001';
const CUSTOM_NAMED_CASHIER_ID = '90400000-0000-4000-8000-000000000002';

async function expectForbidden(fn, label) {
  await assert.rejects(
    fn,
    (err) => err?.statusCode === 403,
    `Expected HTTP 403 for ${label}`,
  );
}

describe('P0-06 Finance RBAC Security Remediation Suite', () => {
  let pg;
  let db;
  let supervisorShiftId;
  let cashierShiftId;
  let notifId;

  const principal = (key, role, tenantId = TENANT_A) => ({
    tenantId,
    userId: IDS[key],
    role,
    name: key,
    email: `${key}@p006.local`,
    sessionId: SESS[key],
  });

  async function runTx(p, fn) {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${p.tenantId}, true)`);
      return await fn(tx);
    });
  }

  before(async () => {
    pg = new PGlite();
    await pg.exec(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
          CREATE ROLE asso_app_user NOLOGIN NOSUPERUSER NOBYPASSRLS;
        END IF;
      END $$;
    `);

    const journal = JSON.parse(fs.readFileSync(JOURNAL_PATH, 'utf8'));
    for (const entry of journal.entries) {
      if (entry.tag === '0029_finance_rbac_permissions_seed') continue; // apply AFTER seeding tenants to test backfill!
      const sqlContent = fs.readFileSync(path.join(MIGRATIONS_DIR, `${entry.tag}.sql`), 'utf8');
      for (const stmt of sqlContent.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean)) {
        await pg.query(stmt);
      }
    }

    // Seed Tenant A (with a custom role template) and Tenant B BEFORE applying 0029
    await pg.exec(`
      INSERT INTO "tenants" ("id", "name", "slug") VALUES
        ('${TENANT_A}', 'Tenant A Finance', 'p006-tenant-a'),
        ('${TENANT_B}', 'Tenant B Finance', 'p006-tenant-b');

      INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone", "business_day_cutoff_time") VALUES
        ('${OUTLET_A1}', '${TENANT_A}', 'Main A1', 'Asia/Kolkata', '04:00'),
        ('${OUTLET_A2}', '${TENANT_A}', 'Branch A2', 'Asia/Kolkata', '04:00'),
        ('${OUTLET_B1}', '${TENANT_B}', 'Main B1', 'Asia/Kolkata', '04:00');

      INSERT INTO "role_templates" ("id", "tenant_id", "role_name", "role_type", "is_system_template", "is_enabled") VALUES
        ('${CUSTOM_ROLE_ID}', '${TENANT_A}', 'Night Auditor', 'custom', false, true),
        ('${CUSTOM_NAMED_CASHIER_ID}', '${TENANT_B}', 'Cashier', 'custom', false, true);

      INSERT INTO "staff_users" ("id", "tenant_id", "email", "name", "role", "is_active", "is_email_verified", "requires_verification") VALUES
        ('${IDS.kitchen}', '${TENANT_A}', 'kitchen@p006.local', 'Kitchen', 'KitchenStaff', true, true, false),
        ('${IDS.waiter}', '${TENANT_A}', 'waiter@p006.local', 'Waiter', 'Waiter', true, true, false),
        ('${IDS.cashier}', '${TENANT_A}', 'cashier@p006.local', 'Cashier', 'Cashier', true, true, false),
        ('${IDS.supervisor}', '${TENANT_A}', 'supervisor@p006.local', 'Supervisor', 'ShiftSupervisor', true, true, false),
        ('${IDS.manager}', '${TENANT_A}', 'manager@p006.local', 'Manager', 'RestaurantManager', true, true, false),
        ('${IDS.owner}', '${TENANT_A}', 'owner@p006.local', 'Owner', 'BusinessOwner', true, true, false),
        ('${IDS.unassignedMgr}', '${TENANT_A}', 'unassigned@p006.local', 'Unassigned', 'RestaurantManager', true, true, false),
        ('${IDS.noRoleUser}', '${TENANT_A}', 'norole@p006.local', 'NoRole', 'Cashier', true, true, false),
        ('${IDS.customRoleUser}', '${TENANT_A}', 'custom@p006.local', 'Custom', 'Custom', true, true, false),
        ('${IDS.tenantBOwner}', '${TENANT_B}', 'ownerb@p006.local', 'OwnerB', 'BusinessOwner', true, true, false);

      INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id") VALUES
        ('${TENANT_A}', '${IDS.kitchen}', '${OUTLET_A1}'),
        ('${TENANT_A}', '${IDS.waiter}', '${OUTLET_A1}'),
        ('${TENANT_A}', '${IDS.cashier}', '${OUTLET_A1}'),
        ('${TENANT_A}', '${IDS.supervisor}', '${OUTLET_A1}'),
        ('${TENANT_A}', '${IDS.manager}', '${OUTLET_A1}'),
        ('${TENANT_A}', '${IDS.owner}', '${OUTLET_A1}'),
        ('${TENANT_A}', '${IDS.unassignedMgr}', '${OUTLET_A2}'),
        ('${TENANT_A}', '${IDS.noRoleUser}', '${OUTLET_A1}'),
        ('${TENANT_A}', '${IDS.customRoleUser}', '${OUTLET_A1}'),
        ('${TENANT_B}', '${IDS.tenantBOwner}', '${OUTLET_B1}');
    `);

    for (const [k, uid] of Object.entries(IDS)) {
      const tid = k === 'tenantBOwner' ? TENANT_B : TENANT_A;
      await pg.query(
        `INSERT INTO "staff_sessions" ("id", "tenant_id", "staff_user_id", "provider_session_id", "last_activity_at", "absolute_expires_at")
         VALUES ($1, $2, $3, $4, now(), now() + interval '12 hours')`,
        [SESS[k], tid, uid, `ps-p006-${k}`],
      );
    }

    // Apply Migration 0029 TWICE to verify backfill + idempotency
    const mig0029 = fs.readFileSync(path.join(MIGRATIONS_DIR, '0029_finance_rbac_permissions_seed.sql'), 'utf8');
    const stmts29 = mig0029.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean);
    for (const s of stmts29) await pg.query(s);
    for (const s of stmts29) await pg.query(s);

    // Assign canonical role templates (leave noRoleUser unassigned and customRoleUser on custom template)
    await pg.exec(`
      INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status")
      SELECT u."tenant_id", u."id", rt."id", '${OUTLET_A1}'::uuid, 'active'
      FROM "staff_users" u
      JOIN "role_templates" rt ON rt."tenant_id" = u."tenant_id" AND rt."role_name" = u."role"
      WHERE u."tenant_id" = '${TENANT_A}'
        AND u."id" IN ('${IDS.cashier}', '${IDS.supervisor}', '${IDS.manager}', '${IDS.owner}', '${IDS.unassignedMgr}');

      INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status")
      VALUES ('${TENANT_A}', '${IDS.customRoleUser}', '${CUSTOM_ROLE_ID}', '${OUTLET_A1}', 'active');
    `);

    db = drizzle(pg);

    // Seed a supervisor-owned shift and a high-variance alert for negative tests
    const sup = principal('supervisor', 'ShiftSupervisor');
    const opened = await runTx(sup, (tx) =>
      openCashDrawerShiftOperation(tx, sup, {
        outletId: OUTLET_A1,
        drawerId: 'DRAWER-SUP-01',
        openingFloatPaise: 50000,
        businessDate: '2026-12-21',
      }),
    );
    supervisorShiftId = opened.shiftId;

    const notifRes = await pg.query(`
      INSERT INTO "financial_escalation_notifications" (
        "tenant_id", "outlet_id", "shift_id", "drawer_id", "alert_type", "severity",
        "variance_paise", "status", "delivery_status", "acknowledgment_status", "idempotency_key"
      ) VALUES (
        '${TENANT_A}', '${OUTLET_A1}', '${supervisorShiftId}', 'DRAWER-SUP-01',
        'BUSINESS_OWNER_HIGH_CASH_VARIANCE_ALERT', 'CRITICAL', 150000, 'Pending', 'Pending', 'Unacknowledged', 'p006-notif-1'
      ) RETURNING id
    `);
    notifId = notifRes.rows[0].id;
  });

  after(async () => {
    await pg?.close();
  });

  test('1. Migration 0029 backfills canonical templates idempotently and never escalates custom templates', async () => {
    const customPerms = await pg.query(
      `SELECT permission_id FROM role_permissions WHERE role_template_id IN ($1, $2)`,
      [CUSTOM_ROLE_ID, CUSTOM_NAMED_CASHIER_ID],
    );
    assert.equal(customPerms.rows.length, 0, 'Custom templates (even named Cashier) must receive 0 permissions');

    const mgrAck = await pg.query(`
      SELECT 1 FROM role_permissions rp
      JOIN role_templates rt ON rt.id = rp.role_template_id
      WHERE rt.tenant_id = $1 AND rt.role_name = 'RestaurantManager' AND rp.permission_id = 'pos.notifications.acknowledge'
    `, [TENANT_A]);
    assert.equal(mgrAck.rows.length, 0, 'RestaurantManager must NOT have pos.notifications.acknowledge');

    const cashierPayout = await pg.query(`
      SELECT 1 FROM role_permissions rp
      JOIN role_templates rt ON rt.id = rp.role_template_id
      WHERE rt.tenant_id = $1 AND rt.role_name = 'Cashier' AND rp.permission_id = 'pos.cash_drawer.payout'
    `, [TENANT_A]);
    assert.equal(cashierPayout.rows.length, 0, 'Cashier must NOT have pos.cash_drawer.payout');
  });

  test('2. Future tenant provisioning helper seeds canonical finance defaults idempotently', async () => {
    await pg.query(`INSERT INTO "tenants" ("id", "name", "slug") VALUES ($1, 'New Tenant', 'p006-tenant-new')`, [TENANT_NEW]);
    const res1 = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${TENANT_NEW}, true)`);
      return await provisionDefaultFinanceRolePermissions(tx, TENANT_NEW);
    });
    assert.equal(res1.templatesEnsured, 4);
    assert.ok(res1.grantsInserted > 0);

    // Second run is strictly idempotent
    const res2 = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${TENANT_NEW}, true)`);
      return await provisionDefaultFinanceRolePermissions(tx, TENANT_NEW);
    });
    assert.equal(res2.templatesEnsured, 0);
    assert.equal(res2.grantsInserted, 0);
  });

  test('3. KitchenStaff and Waiter are denied ALL 11 finance operations (403)', async () => {
    for (const [key, role] of [['kitchen', 'KitchenStaff'], ['waiter', 'Waiter']]) {
      const p = principal(key, role);
      await expectForbidden(() => runTx(p, (tx) => openCashDrawerShiftOperation(tx, p, { outletId: OUTLET_A1, drawerId: `D-${key}`, openingFloatPaise: 1000 })), `${role} open`);
      await expectForbidden(() => runTx(p, (tx) => recordCashDrawerMovementOperation(tx, p, { outletId: OUTLET_A1, shiftId: supervisorShiftId, movementType: 'CASH_DROP', amountPaise: 500, reason: 'Drop' })), `${role} move`);
      await expectForbidden(() => runTx(p, (tx) => recordCashDrawerMovementOperation(tx, p, { outletId: OUTLET_A1, shiftId: supervisorShiftId, movementType: 'CASH_PAYOUT', amountPaise: 500, reason: 'Payout' })), `${role} payout`);
      await expectForbidden(() => runTx(p, (tx) => closeCashDrawerShiftOperation(tx, p, { outletId: OUTLET_A1, shiftId: supervisorShiftId, physicalCashPaise: 50000 })), `${role} close`);
      await expectForbidden(() => runTx(p, (tx) => listPendingCashDrawerEscalationsOperation(tx, p, OUTLET_A1)), `${role} pending escalations`);
      await expectForbidden(() => runTx(p, (tx) => listFinancialEscalationNotificationsOperation(tx, p, OUTLET_A1)), `${role} list alerts`);
      await expectForbidden(() => runTx(p, (tx) => retryFinancialEscalationNotificationOperation(tx, p, OUTLET_A1, notifId)), `${role} retry alert`);
      await expectForbidden(() => runTx(p, (tx) => acknowledgeFinancialEscalationNotificationOperation(tx, p, OUTLET_A1, notifId, 'ack')), `${role} ack alert`);
      await expectForbidden(() => runTx(p, (tx) => getDailyPosTenderSummary(tx, p, OUTLET_A1, '2026-12-21')), `${role} tender summary`);
      await expectForbidden(() => runTx(p, (tx) => getVoidAndWriteOffAuditReport(tx, p, OUTLET_A1, '2026-12-21')), `${role} void report`);
      await expectForbidden(() => runTx(p, (tx) => getUnallocatedReceiptAgingReport(tx, p, OUTLET_A1)), `${role} aging report`);
      await expectForbidden(() => runTx(p, (tx) => executeBusinessDayClose(tx, p, { outletId: OUTLET_A1, businessDate: '2026-12-21', idempotencyKey: `dc-${key}` })), `${role} day close`);
      await expectForbidden(() => runTx(p, (tx) => getBusinessDayCloseHistory(tx, p, OUTLET_A1)), `${role} day close history`);
    }
  });

  test('4. Cashier allowed own drawer open/normal-move/close; denied CASH_PAYOUT, other shift close, reports, day-close, alerts', async () => {
    const c = principal('cashier', 'Cashier');
    const opened = await runTx(c, (tx) =>
      openCashDrawerShiftOperation(tx, c, {
        outletId: OUTLET_A1,
        drawerId: 'DRAWER-CASHIER-01',
        openingFloatPaise: 20000,
        businessDate: '2026-12-21',
      }),
    );
    cashierShiftId = opened.shiftId;

    // Normal cash drop permitted
    await runTx(c, (tx) =>
      recordCashDrawerMovementOperation(tx, c, {
        outletId: OUTLET_A1,
        shiftId: cashierShiftId,
        movementType: 'CASH_DROP',
        amountPaise: 5000,
        reason: 'Safe drop',
      }),
    );

    // CASH_PAYOUT strictly denied
    await expectForbidden(
      () => runTx(c, (tx) =>
        recordCashDrawerMovementOperation(tx, c, {
          outletId: OUTLET_A1,
          shiftId: cashierShiftId,
          movementType: 'CASH_PAYOUT',
          amountPaise: 1000,
          reason: 'Vendor payout',
        }),
      ),
      'Cashier CASH_PAYOUT',
    );

    // Closing supervisor's shift strictly denied (own-shift only)
    await assert.rejects(
      () => runTx(c, (tx) =>
        closeCashDrawerShiftOperation(tx, c, {
          outletId: OUTLET_A1,
          shiftId: supervisorShiftId,
          physicalCashPaise: 50000,
        }),
      ),
      (err) => err.statusCode === 403 && err.code === 'cashier_own_shift_only',
    );

    // Closing own shift permitted
    const closed = await runTx(c, (tx) =>
      closeCashDrawerShiftOperation(tx, c, {
        outletId: OUTLET_A1,
        shiftId: cashierShiftId,
        physicalCashPaise: 15000,
      }),
    );
    assert.equal(closed.status, 'Closed');

    // Denied reports, day close, alerts
    await expectForbidden(() => runTx(c, (tx) => getDailyPosTenderSummary(tx, c, OUTLET_A1, '2026-12-21')), 'Cashier tender summary');
    await expectForbidden(() => runTx(c, (tx) => getVoidAndWriteOffAuditReport(tx, c, OUTLET_A1, '2026-12-21')), 'Cashier void report');
    await expectForbidden(() => runTx(c, (tx) => getUnallocatedReceiptAgingReport(tx, c, OUTLET_A1)), 'Cashier aging report');
    await expectForbidden(() => runTx(c, (tx) => getBusinessDayCloseHistory(tx, c, OUTLET_A1)), 'Cashier day close history');
    await expectForbidden(() => runTx(c, (tx) => executeBusinessDayClose(tx, c, { outletId: OUTLET_A1, businessDate: '2026-12-21', idempotencyKey: 'c-dc' })), 'Cashier day close');
    await expectForbidden(() => runTx(c, (tx) => listFinancialEscalationNotificationsOperation(tx, c, OUTLET_A1)), 'Cashier list alerts');
    await expectForbidden(() => runTx(c, (tx) => retryFinancialEscalationNotificationOperation(tx, c, OUTLET_A1, notifId)), 'Cashier retry alert');
    await expectForbidden(() => runTx(c, (tx) => acknowledgeFinancialEscalationNotificationOperation(tx, c, OUTLET_A1, notifId, 'ack')), 'Cashier ack alert');
  });

  test('5. Supervisor allowed CASH_PAYOUT & day-close; Manager allowed reports/view/retry but DENIED ack; Owner allowed ack', async () => {
    const sup = principal('supervisor', 'ShiftSupervisor');
    const mgr = principal('manager', 'RestaurantManager');
    const own = principal('owner', 'BusinessOwner');

    // Supervisor CASH_PAYOUT succeeds
    await runTx(sup, (tx) =>
      recordCashDrawerMovementOperation(tx, sup, {
        outletId: OUTLET_A1,
        shiftId: supervisorShiftId,
        movementType: 'CASH_PAYOUT',
        amountPaise: 2000,
        reason: 'Milk purchase',
      }),
    );

    // Close supervisor shift so day close can proceed
    await runTx(sup, (tx) =>
      closeCashDrawerShiftOperation(tx, sup, {
        outletId: OUTLET_A1,
        shiftId: supervisorShiftId,
        physicalCashPaise: 48000,
      }),
    );

    // Supervisor executes day close (internal tender summary runs cleanly)
    const dc = await runTx(sup, (tx) =>
      executeBusinessDayClose(tx, sup, {
        outletId: OUTLET_A1,
        businessDate: '2026-12-21',
        idempotencyKey: 'p006-sup-day-close',
      }),
    );
    assert.equal(dc.status, 'Closed');

    // Manager accesses reports, views alerts, retries alert — but DENIED acknowledge
    await runTx(mgr, (tx) => getDailyPosTenderSummary(tx, mgr, OUTLET_A1, '2026-12-21'));
    await runTx(mgr, (tx) => getVoidAndWriteOffAuditReport(tx, mgr, OUTLET_A1, '2026-12-21'));
    await runTx(mgr, (tx) => getUnallocatedReceiptAgingReport(tx, mgr, OUTLET_A1));
    await runTx(mgr, (tx) => getBusinessDayCloseHistory(tx, mgr, OUTLET_A1));
    await runTx(mgr, (tx) => listFinancialEscalationNotificationsOperation(tx, mgr, OUTLET_A1));
    await runTx(mgr, (tx) => retryFinancialEscalationNotificationOperation(tx, mgr, OUTLET_A1, notifId));
    await expectForbidden(
      () => runTx(mgr, (tx) => acknowledgeFinancialEscalationNotificationOperation(tx, mgr, OUTLET_A1, notifId, 'nope')),
      'Manager acknowledge alert',
    );

    // BusinessOwner acknowledges alert successfully
    const ack = await runTx(own, (tx) =>
      acknowledgeFinancialEscalationNotificationOperation(tx, own, OUTLET_A1, notifId, 'Owner reviewed'),
    );
    assert.equal(ack.acknowledgmentStatus, 'Acknowledged');
    assert.equal(ack.acknowledgedByStaffId, IDS.owner);
  });

  test('6. Unassigned outlet, cross-tenant, and missing-role principals fail closed', async () => {
    const unassigned = principal('unassignedMgr', 'RestaurantManager');
    await expectForbidden(() => runTx(unassigned, (tx) => getDailyPosTenderSummary(tx, unassigned, OUTLET_A1, '2026-12-21')), 'unassigned outlet');

    const tenantB = principal('tenantBOwner', 'BusinessOwner', TENANT_B);
    await expectForbidden(() => runTx(tenantB, (tx) => getDailyPosTenderSummary(tx, tenantB, OUTLET_A1, '2026-12-21')), 'cross-tenant');

    const noRole = principal('noRoleUser', 'Cashier');
    await expectForbidden(() => runTx(noRole, (tx) => openCashDrawerShiftOperation(tx, noRole, { outletId: OUTLET_A1, drawerId: 'D-NR', openingFloatPaise: 1000 })), 'missing role assignment');
  });

  test('7. Dynamic RBAC grant and immediate revocation work; public getDailyPosTenderSummary has no bypass arg', async () => {
    const custom = principal('customRoleUser', 'Custom');
    // Initially denied
    await expectForbidden(() => runTx(custom, (tx) => getDailyPosTenderSummary(tx, custom, OUTLET_A1, '2026-12-21')), 'custom before grant');

    // Grant pos.reports.view dynamically -> immediately allowed
    await pg.query(
      `INSERT INTO "role_permissions" ("tenant_id", "role_template_id", "permission_id") VALUES ($1, $2, 'pos.reports.view')`,
      [TENANT_A, CUSTOM_ROLE_ID],
    );
    const report = await runTx(custom, (tx) => getDailyPosTenderSummary(tx, custom, OUTLET_A1, '2026-12-21'));
    assert.equal(report.outletId, OUTLET_A1);

    // Revoke grant -> immediately denied
    await pg.query(
      `DELETE FROM "role_permissions" WHERE "tenant_id" = $1 AND "role_template_id" = $2 AND "permission_id" = 'pos.reports.view'`,
      [TENANT_A, CUSTOM_ROLE_ID],
    );
    await expectForbidden(() => runTx(custom, (tx) => getDailyPosTenderSummary(tx, custom, OUTLET_A1, '2026-12-21')), 'custom after revoke');

    // Confirm public wrapper accepts at most 4 arguments (no isDayCloseExecution bypass flag)
    assert.equal(getDailyPosTenderSummary.length, 4);
  });
});
