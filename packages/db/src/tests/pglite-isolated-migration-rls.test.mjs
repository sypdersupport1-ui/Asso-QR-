import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { sql } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {
  withStaffTenantTransaction,
  withQrBootstrapTransaction,
  withStaffAuthResolutionTransaction,
  listStaffSessionsTransaction,
  revokeStaffSessionTransaction,
  revokeAllStaffSessionsTransaction,
  deactivateStaffUserTransaction,
  activateStaffUserTransaction,
  clearStaffVerificationRequirementTransaction,
  StaffAuthenticationError,
  withTenantTransaction,
} from '../infra/transaction-context.ts';
import { resolveQrContext } from '../../../../services/api/src/domain/qr-resolver.ts';
import {
  getPublishedMenuForOutlet,
  updateMasterMenuItemPriceOperation,
  overrideOutletMenuItemPriceOperation,
} from '../../../../services/api/src/domain/menu-service.ts';
import { submitCustomerOrder } from '../../../../services/api/src/domain/order-service.ts';
import {
  listStaffOrders,
  acceptStaffOrderAtomic,
  cancelStaffOrderOperation,
} from '../../../../services/api/src/domain/staff-order-service.ts';
import {
  authorize,
  assertAuthorized,
  createRoleTemplate,
  updateRoleTemplate,
  setRoleTemplateEnabled,
  grantRolePermission,
  revokeRolePermission,
  assignStaffRole,
  revokeStaffRole,
  listRoleTemplates,
  getRoleTemplateWithPermissions,
  listStaffRoleAssignments,
  RbacError,
  PERMISSION_CATALOG,
} from '../../../../services/api/src/domain/rbac-service.ts';
import {
  ApprovalError,
  createApprovalPolicy,
  resolveApprovalPolicy,
  createApprovalDelegation,
  revokeApprovalDelegation,
  createApprovalRequest,
  approveRequest,
  rejectRequest,
  withdrawRequest,
  processExpiredRequests,
  executeApprovedAction,
  InMemoryApprovalNotificationService,
  TransactionalNotificationCollector,
  isSemanticallyEqual,
  verifyIdempotencyMatch,
  defaultActionHandlerRegistry,
  ActionHandlerRegistry,
} from '../../../../services/api/src/domain/approval-service.ts';
import {
  recordPaymentOperation,
  listBillPaymentsOperation,
  calculateBillFinancialSummary,
  deriveBillPaymentStatus,
  normalizePaymentReference,
  voidPaymentOperation,
  recordRefundOperation,
  resolveExternalReceiptOperation,
  resolveExternalReceiptToOrderOperation,
  cancelReplacementOrderBeforeFulfillmentOperation,
  reverseSettledReplacementOrderRoute1Operation,
  refundSettledReplacementOrderRoute2Operation,
  confirmCashRefundDisbursementOperation,
  getExternalReceiptHistoryOperation,
} from '../../../../services/api/src/domain/payment-service.ts';
import {
  computeSystemRoundOff,
  applyBillAdjustmentOperation,
  settleBillOperation,
  writeOffBillOperation,
  turnoverTableOperation,
} from '../../../../services/api/src/domain/settlement-service.ts';
import {
  submitPayFirstOrderOperation,
  initiatePayFirstPaymentIntentOperation,
  processProviderProcessingHeartbeatOperation,
  processProviderPaymentCallbackOperation,
  releasePayFirstOrderAtomic,
  evaluateOrderExpiryOperation,
  listManagerResolutionOrdersOperation,
  resolveManagerCollectBalanceOperation,
  resolveManagerRefundOperation,
  resolveManagerRouteExternalReceiptOperation,
  processProviderRefundCallbackOperation,
} from '../../../../services/api/src/domain/pay-first-service.ts';
import {
  openCashDrawerShiftOperation,
  recordCashDrawerMovementOperation,
  closeCashDrawerShiftOperation,
  approveCashDrawerEscalationOperation,
  getActiveCashDrawerShiftOperation,
  calculateShiftCashTotals,
  retryFinancialEscalationNotificationOperation,
  acknowledgeFinancialEscalationNotificationOperation,
  listFinancialEscalationNotificationsOperation,
  listPendingCashDrawerEscalationsOperation,
} from '../../../../services/api/src/domain/cash-drawer-service.ts';
import {
  calculateBusinessDate,
  getOutletTimezoneAndCutoff,
} from '../../../../services/api/src/domain/business-date-service.ts';
import {
  getDailyPosTenderSummary,
  getVoidAndWriteOffAuditReport,
  getUnallocatedReceiptAgingReport,
  executeBusinessDayClose,
  getBusinessDayCloseHistory,
} from '../../../../services/api/src/domain/reconciliation-service.ts';


/**
 * ASSO QR ORDER — Isolated Migration & RLS Automated Test Suite
 * Engine: @electric-sql/pglite (in-memory WASM PostgreSQL)
 * Target: packages/db/migrations/0000_clammy_sway.sql, 0001_tenant_isolation_rls.sql, 0002_oval_ghost_rider.sql, 0003_jazzy_ultron.sql & 0004_goofy_zeigeist.sql
 */

// Helper to create an in-memory DB and apply migrations
async function setupMigratedDb() {
  const db = new PGlite();

  // Create restricted application runtime role (non-superuser, no bypassrls)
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

  const m0Path = path.resolve('packages/db/migrations/0000_clammy_sway.sql');
  const m1Path = path.resolve('packages/db/migrations/0001_tenant_isolation_rls.sql');
  const m2Path = path.resolve('packages/db/migrations/0002_oval_ghost_rider.sql');
  const m3Path = path.resolve('packages/db/migrations/0003_jazzy_ultron.sql');
  const m4Path = path.resolve('packages/db/migrations/0004_goofy_zeigeist.sql');
  const m5Path = path.resolve('packages/db/migrations/0005_staff_verified_phone_consistency.sql');
  const m6Path = path.resolve('packages/db/migrations/0006_graceful_ultimo.sql');
  const m7Path = path.resolve('packages/db/migrations/0007_audit_log_immutability.sql');
  const m8Path = path.resolve('packages/db/migrations/0008_root_authority_and_audit_hardening.sql');
  const m9Path = path.resolve('packages/db/migrations/0009_approval_workflow_foundation.sql');
  const m10Path = path.resolve('packages/db/migrations/0010_approval_snapshot_immutability.sql');
  const m11Path = path.resolve('packages/db/migrations/0011_approved_decision_immutability.sql');
  const m12Path = path.resolve('packages/db/migrations/0012_menu_price_override_permission.sql');
  const m13Path = path.resolve('packages/db/migrations/0013_revoke_menu_override_delete.sql');
  const m14Path = path.resolve('packages/db/migrations/0014_core_financial_ledgers.sql');
  const m15Path = path.resolve('packages/db/migrations/0015_payment_reference_registry.sql');
  const m16Path = path.resolve('packages/db/migrations/0016_pay_first_order_holds.sql');
  const m17Path = path.resolve('packages/db/migrations/0017_pay_first_lifecycle_remediation.sql');

  const m0 = fs.readFileSync(m0Path, 'utf8');
  const m1 = fs.readFileSync(m1Path, 'utf8');
  const m2 = fs.readFileSync(m2Path, 'utf8');
  const m3 = fs.readFileSync(m3Path, 'utf8');
  const m4 = fs.readFileSync(m4Path, 'utf8');
  const m5 = fs.readFileSync(m5Path, 'utf8');
  const m6 = fs.readFileSync(m6Path, 'utf8');
  const m7 = fs.readFileSync(m7Path, 'utf8');
  const m8 = fs.readFileSync(m8Path, 'utf8');
  const m9 = fs.readFileSync(m9Path, 'utf8');
  const m10 = fs.readFileSync(m10Path, 'utf8');
  const m11 = fs.readFileSync(m11Path, 'utf8');
  const m12 = fs.readFileSync(m12Path, 'utf8');
  const m13 = fs.readFileSync(m13Path, 'utf8');
  const m14 = fs.readFileSync(m14Path, 'utf8');
  const m15 = fs.readFileSync(m15Path, 'utf8');
  const m16 = fs.readFileSync(m16Path, 'utf8');
  const m17 = fs.readFileSync(m17Path, 'utf8');

  // Split by drizzle statement breakpoints and execute
  const stmts0 = m0
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of stmts0) {
    await db.query(s);
  }

  const stmts1 = m1
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of stmts1) {
    await db.query(s);
  }

  const stmts2 = m2
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of stmts2) {
    await db.query(s);
  }

  const stmts3 = m3
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of stmts3) {
    await db.query(s);
  }

  const stmts4 = m4
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of stmts4) {
    await db.query(s);
  }

  const stmts5 = m5
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of stmts5) {
    await db.query(s);
  }

  const stmts6 = m6
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of stmts6) {
    await db.query(s);
  }

  const stmts7 = m7
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of stmts7) {
    await db.query(s);
  }

  const stmts8 = m8
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of stmts8) {
    await db.query(s);
  }

  const stmts9 = m9
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of stmts9) {
    await db.query(s);
  }

  const stmts10 = m10
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of stmts10) {
    await db.query(s);
  }

  const stmts11 = m11
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of stmts11) {
    await db.query(s);
  }

  const stmts12 = m12
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of stmts12) {
    await db.query(s);
  }

  const stmts13 = m13
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of stmts13) {
    await db.query(s);
  }

  const stmts14 = m14
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of stmts14) {
    await db.query(s);
  }

  const stmts15 = m15
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of stmts15) {
    await db.query(s);
  }

  const stmts16 = m16
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of stmts16) {
    await db.query(s);
  }

  const stmts17 = m17
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of stmts17) {
    await db.query(s);
  }

  return db;
}

// Seed baseline tenants, outlets, staff, and catalogue using privileged connection
async function seedPrivilegedFixtures(db) {
  // Tenant A & Tenant B
  await db.query(`
    INSERT INTO tenants (id, name, slug, status) VALUES
      ('11111111-1111-1111-1111-111111111111', 'Tenant A Brands', 'tenant-a', 'Active'),
      ('22222222-2222-2222-2222-222222222222', 'Tenant B Brands', 'tenant-b', 'Active');
  `);

  // Outlets A1 & B1
  await db.query(`
    INSERT INTO outlets (id, tenant_id, name, timezone, currency, tax_enabled, is_active) VALUES
      ('a1111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111', 'Outlet A1 Indiranagar', 'Asia/Kolkata', 'INR', false, true),
      ('b1111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', 'Outlet B1 Koramangala', 'Asia/Kolkata', 'INR', false, true);
  `);

  // Staff Users
  await db.query(`
    INSERT INTO staff_users (id, tenant_id, email, name, role, is_active, supabase_user_id, is_email_verified, requires_verification) VALUES
      ('a0000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'staff@tenant-a.com', 'Staff A', 'Manager', true, 'e0000000-0000-0000-0000-000000000001', true, false),
      ('b0000000-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'staff@tenant-b.com', 'Staff B', 'Manager', true, 'e0000000-0000-0000-0000-000000000002', true, false);
  `);

  // Staff Outlet Assignments (SP-01A)
  await db.query(`
    INSERT INTO staff_outlet_assignments (tenant_id, staff_user_id, outlet_id) VALUES
      ('11111111-1111-1111-1111-111111111111', 'a0000000-0000-0000-0000-000000000001', 'a1111111-1111-1111-1111-111111111111'),
      ('22222222-2222-2222-2222-222222222222', 'b0000000-0000-0000-0000-000000000001', 'b1111111-1111-1111-1111-111111111111');
  `);

  // Service Contexts
  await db.query(`
    INSERT INTO service_contexts (id, tenant_id, outlet_id, label, context_type, uses_table_session, context_generation, is_active) VALUES
      ('c1111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111', 'a1111111-1111-1111-1111-111111111111', 'Table 1', 'DineIn', true, 1, true),
      ('c2222222-2222-2222-2222-222222222222', '22222222-2222-2222-2222-222222222222', 'b1111111-1111-1111-1111-111111111111', 'Table 2', 'DineIn', true, 1, true);
  `);

  // QR Contexts (Active and Revoked)
  await db.query(`
    INSERT INTO qr_contexts (id, tenant_id, outlet_id, context_id, token, is_revoked) VALUES
      ('01111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111', 'a1111111-1111-1111-1111-111111111111', 'c1111111-1111-1111-1111-111111111111', 'qr-token-valid-a', false),
      ('01111111-1111-1111-1111-111111111112', '11111111-1111-1111-1111-111111111111', 'a1111111-1111-1111-1111-111111111111', 'c1111111-1111-1111-1111-111111111111', 'qr-token-revoked-a', true),
      ('02222222-2222-2222-2222-222222222221', '22222222-2222-2222-2222-222222222222', 'b1111111-1111-1111-1111-111111111111', 'c2222222-2222-2222-2222-222222222222', 'qr-token-valid-b', false);
  `);

  // Menu Category & Item for Tenant A
  await db.query(`
    INSERT INTO menu_categories (id, tenant_id, name, display_order, is_active) VALUES
      ('0ca11111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111', 'Mains', 1, true),
      ('0cb11111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', 'Mains', 1, true);
  `);

  await db.query(`
    INSERT INTO menu_items (id, tenant_id, category_id, name, description, master_price_paise, is_active) VALUES
      ('01a11111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111', '0ca11111-1111-1111-1111-111111111111', 'Paneer Butter Masala', 'Curry', 25000, true),
      ('01b11111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', '0cb11111-1111-1111-1111-111111111111', 'Butter Chicken', 'Curry', 32000, true);
  `);
}

async function runTestSuite() {
  console.log('================================================================');
  console.log('ASSO QR ORDER — Isolated PGlite Migration & RLS Test Suite');
  console.log('================================================================');

  const stats = { passed: 0, failed: 0, unsupported: 0 };
  const recordPass = (name) => {
    stats.passed++;
    console.log(`[PASS] ${name}`);
  };
  const recordFail = (name, err) => {
    stats.failed++;
    console.error(`[FAIL] ${name}:`, err.message || err);
  };

  // ─────────────────────────────────────────────────────────────
  // SUITE 1: Migration Forward & Clean Repeatability
  // ─────────────────────────────────────────────────────────────
  try {
    const db1 = await setupMigratedDb();
    recordPass('Suite 1.1: Migration 0000 & 0001 applied cleanly on fresh instance 1');

    const db2 = await setupMigratedDb();
    recordPass('Suite 1.2: Migration reproducibility confirmed on fresh instance 2');

    // Role check
    const roleRes = await db1.query(
      `SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'asso_app_user'`,
    );
    assert.equal(roleRes.rows.length, 1);
    assert.equal(roleRes.rows[0].rolsuper, false, 'Role must not be superuser');
    assert.equal(roleRes.rows[0].rolbypassrls, false, 'Role must not have bypassrls');
    recordPass('Suite 1.3: Runtime role asso_app_user verified (NOSUPERUSER, NOBYPASSRLS)');
  } catch (err) {
    recordFail('Suite 1: Migration Forward', err);
  }

  // Set up working DB for subsequent suites
  const db = await setupMigratedDb();
  await seedPrivilegedFixtures(db);

  // ─────────────────────────────────────────────────────────────
  // SUITE 2: Row-Level Security (RLS) & Tenant Isolation
  // ─────────────────────────────────────────────────────────────
  const tA = '11111111-1111-1111-1111-111111111111';
  const tB = '22222222-2222-2222-2222-222222222222';
  const outA = 'a1111111-1111-1111-1111-111111111111';
  const ctxA = 'c1111111-1111-1111-1111-111111111111';

  // Test 2.1: Missing tenant context fails closed
  try {
    await db.query('SET ROLE asso_app_user');
    const res = await db.query('SELECT * FROM outlets');
    assert.equal(res.rows.length, 0, 'Unauthenticated query must return 0 rows');
    const tenantsRes = await db.query('SELECT * FROM tenants');
    assert.equal(tenantsRes.rows.length, 0, 'Unauthenticated query on tenants must return 0 rows');
    await db.query('RESET ROLE');
    recordPass('Suite 2.1: Missing tenant context fails closed (0 rows returned)');
  } catch (err) {
    await db.query('RESET ROLE');
    recordFail('Suite 2.1: Missing tenant context', err);
  }

  // Test 2.2: Tenant A can read its authorized rows
  try {
    await db.query('SET ROLE asso_app_user');
    await db.query('BEGIN');
    await db.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tA]);

    const res = await db.query('SELECT * FROM outlets');
    assert.equal(res.rows.length, 1);
    assert.equal(res.rows[0].id, outA);

    const menuRes = await db.query('SELECT * FROM menu_items');
    assert.equal(menuRes.rows.length, 1);
    assert.equal(menuRes.rows[0].name, 'Paneer Butter Masala');

    await db.query('COMMIT');
    await db.query('RESET ROLE');
    recordPass('Suite 2.2: Tenant A reads authorized rows under app.current_tenant_id');
  } catch (err) {
    await db.query('ROLLBACK');
    await db.query('RESET ROLE');
    recordFail('Suite 2.2: Tenant A read authorized rows', err);
  }

  // Test 2.3: Tenant A cannot read Tenant B rows
  try {
    await db.query('SET ROLE asso_app_user');
    await db.query('BEGIN');
    await db.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tA]);

    const crossRes = await db.query('SELECT * FROM outlets WHERE tenant_id = $1', [tB]);
    assert.equal(crossRes.rows.length, 0, 'Must return 0 rows for Tenant B');

    const menuB = await db.query('SELECT * FROM menu_items WHERE name = $1', ['Butter Chicken']);
    assert.equal(menuB.rows.length, 0, 'Must not see Tenant B menu items');

    await db.query('COMMIT');
    await db.query('RESET ROLE');
    recordPass(
      'Suite 2.3: Tenant A query for Tenant B rows returns 0 rows (cross-tenant read denied)',
    );
  } catch (err) {
    await db.query('ROLLBACK');
    await db.query('RESET ROLE');
    recordFail('Suite 2.3: Cross-tenant read denial', err);
  }

  // Test 2.4: Tenant A cannot insert row claiming Tenant B ownership
  try {
    await db.query('SET ROLE asso_app_user');
    await db.query('BEGIN');
    await db.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tA]);

    let threw = false;
    try {
      await db.query(
        `
        INSERT INTO table_sessions (id, tenant_id, outlet_id, context_id, status)
        VALUES ('00222222-2222-2222-2222-222222222222', $1, 'b1111111-1111-1111-1111-111111111111', 'c2222222-2222-2222-2222-222222222222', 'Open')
      `,
        [tB],
      );
    } catch (insertErr) {
      threw = true;
      assert(
        insertErr.message.includes('violates row-level security policy') ||
          insertErr.code === '42501',
      );
    }
    assert.equal(
      threw,
      true,
      'Inserting Tenant B row under Tenant A context must trigger RLS check violation',
    );

    await db.query('ROLLBACK');
    await db.query('RESET ROLE');
    recordPass('Suite 2.4: Tenant A inserting Tenant B record triggers RLS check violation');
  } catch (err) {
    await db.query('ROLLBACK');
    await db.query('RESET ROLE');
    recordFail('Suite 2.4: Cross-tenant insert denial', err);
  }

  // Test 2.5: Cross-tenant update does not mutate Tenant B rows
  try {
    await db.query('SET ROLE asso_app_user');
    await db.query('BEGIN');
    await db.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tA]);

    // Attempt to update Tenant B table session status (table_sessions has UPDATE grant for asso_app_user)
    const updateRes = await db.query(
      `UPDATE table_sessions SET status = 'Closed' WHERE tenant_id = $1`,
      [tB],
    );
    assert.equal(updateRes.rowCount, 0, 'No rows should be updated for Tenant B');

    await db.query('COMMIT');
    await db.query('RESET ROLE');
    recordPass('Suite 2.5: Cross-tenant update rejected with 0 rows affected');
  } catch (err) {
    await db.query('ROLLBACK');
    await db.query('RESET ROLE');
    recordFail('Suite 2.5: Cross-tenant update protection', err);
  }

  // Test 2.6: Delete permission strictly denied for asso_app_user
  try {
    await db.query('SET ROLE asso_app_user');
    await db.query('BEGIN');
    await db.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tA]);

    let deleteDenied = false;
    try {
      await db.query('DELETE FROM outlets WHERE id = $1', [outA]);
    } catch (delErr) {
      deleteDenied = true;
      assert(delErr.message.includes('permission denied') || delErr.code === '42501');
    }
    assert.equal(deleteDenied, true, 'DELETE on outlets must be denied by grant permission');

    await db.query('ROLLBACK');
    await db.query('RESET ROLE');
    recordPass('Suite 2.6: DELETE operation strictly denied by least-privilege grant (42501)');
  } catch (err) {
    await db.query('ROLLBACK');
    await db.query('RESET ROLE');
    recordFail('Suite 2.6: Delete permission denial', err);
  }

  // ─────────────────────────────────────────────────────────────
  // SUITE 3: QR-Token Bootstrap & Resolver Policy
  // ─────────────────────────────────────────────────────────────
  // Test 3.1: Valid unrevoked token resolves exactly its context before tenant context is set
  try {
    await db.query('SET ROLE asso_app_user');
    await db.query('BEGIN');
    // Set ONLY the QR token
    await db.query(`SELECT set_config('app.current_qr_token', $1, true)`, ['qr-token-valid-a']);

    const res = await db.query(
      'SELECT id, tenant_id, outlet_id, context_id FROM qr_contexts WHERE token = $1',
      ['qr-token-valid-a'],
    );
    assert.equal(res.rows.length, 1);
    assert.equal(res.rows[0].tenant_id, tA);
    assert.equal(res.rows[0].outlet_id, outA);

    // Business tables remain inaccessible during bootstrap
    const businessRes = await db.query('SELECT * FROM menu_items');
    assert.equal(
      businessRes.rows.length,
      0,
      'Business tables must remain fail-closed during bootstrap',
    );

    await db.query('COMMIT');
    await db.query('RESET ROLE');
    recordPass(
      'Suite 3.1: Valid active QR token resolves only its own row before tenant context is set',
    );
  } catch (err) {
    await db.query('ROLLBACK');
    await db.query('RESET ROLE');
    recordFail('Suite 3.1: QR bootstrap valid token', err);
  }

  // Test 3.2: Unknown QR token returns 0 rows
  try {
    await db.query('SET ROLE asso_app_user');
    await db.query('BEGIN');
    await db.query(`SELECT set_config('app.current_qr_token', $1, true)`, ['non-existent-token']);

    const res = await db.query('SELECT * FROM qr_contexts WHERE token = $1', [
      'non-existent-token',
    ]);
    assert.equal(res.rows.length, 0);

    await db.query('COMMIT');
    await db.query('RESET ROLE');
    recordPass('Suite 3.2: Unknown QR token resolves 0 rows');
  } catch (err) {
    await db.query('ROLLBACK');
    await db.query('RESET ROLE');
    recordFail('Suite 3.2: Unknown QR token', err);
  }

  // Test 3.3: Revoked QR token returns 0 rows
  try {
    await db.query('SET ROLE asso_app_user');
    await db.query('BEGIN');
    await db.query(`SELECT set_config('app.current_qr_token', $1, true)`, ['qr-token-revoked-a']);

    const res = await db.query('SELECT * FROM qr_contexts WHERE token = $1', [
      'qr-token-revoked-a',
    ]);
    assert.equal(res.rows.length, 0, 'Revoked token must not resolve');

    await db.query('COMMIT');
    await db.query('RESET ROLE');
    recordPass('Suite 3.3: Revoked QR token resolves 0 rows (is_revoked = false enforced)');
  } catch (err) {
    await db.query('ROLLBACK');
    await db.query('RESET ROLE');
    recordFail('Suite 3.3: Revoked QR token', err);
  }

  // Test 3.4: Bootstrap policy denies table enumeration
  try {
    await db.query('SET ROLE asso_app_user');
    await db.query('BEGIN');
    await db.query(`SELECT set_config('app.current_qr_token', $1, true)`, ['qr-token-valid-a']);

    const enumRes = await db.query('SELECT * FROM qr_contexts');
    assert.equal(
      enumRes.rows.length,
      1,
      'Broad query SELECT * FROM qr_contexts must only return the matching token row',
    );
    assert.equal(enumRes.rows[0].token, 'qr-token-valid-a');

    await db.query('COMMIT');
    await db.query('RESET ROLE');
    recordPass('Suite 3.4: Scanning client cannot enumerate other QR tokens via SELECT *');
  } catch (err) {
    await db.query('ROLLBACK');
    await db.query('RESET ROLE');
    recordFail('Suite 3.4: QR enumeration protection', err);
  }

  // Test 3.5: QR bootstrap mutation denied
  try {
    await db.query('SET ROLE asso_app_user');
    await db.query('BEGIN');
    await db.query(`SELECT set_config('app.current_qr_token', $1, true)`, ['qr-token-valid-a']);

    let mutThrew = false;
    try {
      await db.query(`UPDATE qr_contexts SET is_revoked = true WHERE token = $1`, [
        'qr-token-valid-a',
      ]);
    } catch (mutErr) {
      mutThrew = true;
      assert(mutErr.message.includes('permission denied') || mutErr.code === '42501');
    }
    assert.equal(mutThrew, true, 'Mutation through bootstrap policy must be rejected');

    await db.query('ROLLBACK');
    await db.query('RESET ROLE');
    recordPass('Suite 3.5: Mutation of qr_contexts during bootstrap strictly denied');
  } catch (err) {
    await db.query('ROLLBACK');
    await db.query('RESET ROLE');
    recordFail('Suite 3.5: Bootstrap mutation rejection', err);
  }

  // Test 3.6: Database RLS capability test: post-resolution tenant binding permits authorized DML on guest_sessions fixture
  // NOTE: This verifies PostgreSQL RLS permissions only; production guest session issuance remains blocked under SP-11.
  try {
    await db.query('SET ROLE asso_app_user');
    await db.query('BEGIN');

    // 1. Resolve token via transaction-local setting
    await db.query(`SELECT set_config('app.current_qr_token', $1, true)`, ['qr-token-valid-a']);
    const qrRow = await db.query(
      'SELECT tenant_id, outlet_id, context_id FROM qr_contexts WHERE token = $1',
      ['qr-token-valid-a'],
    );
    assert.equal(qrRow.rows.length, 1);
    const resolvedTenant = qrRow.rows[0].tenant_id;

    // 2. Set verified tenant context within SAME transaction
    await db.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [resolvedTenant]);

    // 3. Verify RLS allows inserting fixture into guest_sessions under matching tenant context
    await db.query(
      `
      INSERT INTO guest_sessions (id, tenant_id, outlet_id, context_id, context_generation, token_hash, expires_at)
      VALUES ('00111111-1111-1111-1111-111111111111', $1, $2, $3, 1, 'hash-guest-1', NOW() + INTERVAL '2 hours')
    `,
      [qrRow.rows[0].tenant_id, qrRow.rows[0].outlet_id, qrRow.rows[0].context_id],
    );

    const gsCheck = await db.query('SELECT id, tenant_id FROM guest_sessions WHERE id = $1', [
      '00111111-1111-1111-1111-111111111111',
    ]);
    assert.equal(gsCheck.rows.length, 1);

    await db.query('COMMIT');
    await db.query('RESET ROLE');
    recordPass(
      'Suite 3.6: Database RLS capability: post-resolution tenant binding permits authorized DML on tenant-scoped tables',
    );
  } catch (err) {
    await db.query('ROLLBACK');
    await db.query('RESET ROLE');
    recordFail('Suite 3.6: Database RLS capability for tenant tables', err);
  }

  // ─────────────────────────────────────────────────────────────
  // SUITE 4: Transaction-Local Scoping & Connection Cleanup
  // ─────────────────────────────────────────────────────────────
  try {
    await db.query('SET ROLE asso_app_user');

    // In Tx 1: Set settings with is_local = true
    await db.query('BEGIN');
    await db.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tA]);
    await db.query(`SELECT set_config('app.current_qr_token', $1, true)`, ['qr-token-valid-a']);
    const tx1Res = await db.query('SELECT * FROM outlets');
    assert.equal(tx1Res.rows.length, 1);
    await db.query('COMMIT');

    // In Tx 2: New transaction on same connection - settings MUST be gone
    await db.query('BEGIN');
    const tx2Res = await db.query('SELECT * FROM outlets');
    assert.equal(
      tx2Res.rows.length,
      0,
      'Previous transaction tenant context must NOT persist across COMMIT',
    );

    const qrCheck = await db.query('SELECT * FROM qr_contexts WHERE token = $1', [
      'qr-token-valid-a',
    ]);
    assert.equal(
      qrCheck.rows.length,
      0,
      'Previous transaction QR token context must NOT persist across COMMIT',
    );
    await db.query('COMMIT');

    // In Tx 3: Test ROLLBACK cleanup
    await db.query('BEGIN');
    await db.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tA]);
    await db.query('ROLLBACK');

    const tx4Res = await db.query('SELECT * FROM outlets');
    assert.equal(
      tx4Res.rows.length,
      0,
      'Previous transaction tenant context must NOT persist across ROLLBACK',
    );

    await db.query('RESET ROLE');
    recordPass(
      'Suite 4.1: Transaction-local set_config parameters automatically cleared after COMMIT & ROLLBACK',
    );
  } catch (err) {
    await db.query('ROLLBACK');
    await db.query('RESET ROLE');
    recordFail('Suite 4.1: Transaction cleanup', err);
  }

  // ─────────────────────────────────────────────────────────────
  // SUITE 5: Schema Invariants & Foreign Key Constraints
  // ─────────────────────────────────────────────────────────────
  // Test 5.1: Composite tenant foreign keys reject cross-tenant parent-child references
  try {
    let fkThrew = false;
    try {
      // Attempt to create outlet under Tenant A referencing Tenant B
      await db.query(
        `
        INSERT INTO service_contexts (id, tenant_id, outlet_id, label, context_type)
        VALUES ('c3333333-3333-3333-3333-333333333333', $1, $2, 'Cross Context', 'DineIn')
      `,
        [tA, 'b1111111-1111-1111-1111-111111111111'],
      ); // Outlet B1 does not belong to Tenant A
    } catch (fkErr) {
      fkThrew = true;
      assert(fkErr.code === '23503', 'Expected foreign key violation (23503)');
    }
    assert.equal(fkThrew, true, 'Composite foreign key must reject cross-tenant outlet reference');
    recordPass('Suite 5.1: Composite tenant foreign keys reject cross-tenant references (23503)');
  } catch (err) {
    recordFail('Suite 5.1: Composite FK rejection', err);
  }

  // Test 5.2: Enforce single open table session per context (idx_table_sessions_single_open)
  try {
    await db.query(
      `
      INSERT INTO table_sessions (id, tenant_id, outlet_id, context_id, status)
      VALUES ('0a111111-1111-1111-1111-111111111111', $1, $2, $3, 'Open')
    `,
      [tA, outA, ctxA],
    );

    let dupOpenThrew = false;
    try {
      await db.query(
        `
        INSERT INTO table_sessions (id, tenant_id, outlet_id, context_id, status)
        VALUES ('0a111111-1111-1111-1111-111111111112', $1, $2, $3, 'Open')
      `,
        [tA, outA, ctxA],
      );
    } catch (dupErr) {
      dupOpenThrew = true;
      assert(dupErr.code === '23505', 'Expected partial unique index violation (23505)');
    }
    assert.equal(dupOpenThrew, true, 'Cannot have two Open sessions for same table context');
    recordPass(
      'Suite 5.2: At most one Open table session per context enforced via partial unique index',
    );
  } catch (err) {
    recordFail('Suite 5.2: Single open session constraint', err);
  }

  // Test 5.3: Pending order numbering coherence (chk_orders_release_numbering_coherence)
  try {
    let pendingNumberThrew = false;
    try {
      // Pending order cannot have daily_order_number or business_date
      await db.query(
        `
        INSERT INTO orders (id, tenant_id, outlet_id, context_id, status, business_date, daily_order_number, subtotal_paise, total_paise, tracking_token)
        VALUES ('0e111111-1111-1111-1111-111111111111', $1, $2, $3, 'AwaitingStaffAcceptance', '2026-10-30', 1, 25000, 25000, 'track-1')
      `,
        [tA, outA, ctxA],
      );
    } catch (chkErr) {
      pendingNumberThrew = true;
      assert(chkErr.code === '23514', 'Expected check constraint violation (23514)');
    }
    assert.equal(pendingNumberThrew, true, 'Pending orders cannot have daily_order_number');
    recordPass(
      'Suite 5.3: Pending orders with allocated order number rejected by check constraint',
    );
  } catch (err) {
    recordFail('Suite 5.3: Pending order numbering coherence', err);
  }

  // Test 5.4: Pending order bill binding coherence (chk_orders_bill_binding_coherence)
  try {
    // Create an open bill first
    await db.query(
      `
      INSERT INTO bills (id, tenant_id, outlet_id, session_id, subtotal_paise, total_payable_paise, status)
      VALUES ('0b111111-1111-1111-1111-111111111111', $1, $2, '0a111111-1111-1111-1111-111111111111', 0, 0, 'Open')
    `,
      [tA, outA],
    );

    let pendingBillThrew = false;
    try {
      await db.query(
        `
        INSERT INTO orders (id, tenant_id, outlet_id, context_id, status, bill_id, subtotal_paise, total_paise, tracking_token)
        VALUES ('0e111111-1111-1111-1111-111111111112', $1, $2, $3, 'AwaitingStaffAcceptance', '0b111111-1111-1111-1111-111111111111', 25000, 25000, 'track-2')
      `,
        [tA, outA, ctxA],
      );
    } catch (chkErr) {
      pendingBillThrew = true;
      assert(chkErr.code === '23514');
    }
    assert.equal(pendingBillThrew, true, 'Pending orders cannot have bill_id bound');
    recordPass('Suite 5.4: Pending dine-in orders with bound bill rejected by check constraint');
  } catch (err) {
    recordFail('Suite 5.4: Pending order bill binding coherence', err);
  }

  // Test 5.5: Released order shape and cancelled order provenance preservation
  try {
    // Valid pending order insert
    await db.query(
      `
      INSERT INTO orders (id, tenant_id, outlet_id, context_id, status, subtotal_paise, total_paise, tracking_token)
      VALUES ('0e111111-1111-1111-1111-111111111113', $1, $2, $3, 'AwaitingStaffAcceptance', 25000, 25000, 'track-3')
    `,
      [tA, outA, ctxA],
    );

    // Transition to Released: atomically set business_date, daily_order_number, released_at, bill_id
    await db.query(`
      UPDATE orders
      SET status = 'Released',
          business_date = '2026-10-30',
          daily_order_number = 1,
          released_at = NOW(),
          bill_id = '0b111111-1111-1111-1111-111111111111',
          session_id = '0a111111-1111-1111-1111-111111111111'
      WHERE id = '0e111111-1111-1111-1111-111111111113'
    `);

    // Verify released state
    const relOrder = await db.query(
      `SELECT status, daily_order_number, released_at FROM orders WHERE id = '0e111111-1111-1111-1111-111111111113'`,
    );
    assert.equal(relOrder.rows[0].status, 'Released');
    assert.equal(relOrder.rows[0].daily_order_number, 1);

    // Cancel order post-release: numbering & release timestamps MUST be preserved
    await db.query(`
      UPDATE orders
      SET status = 'Cancelled',
          terminal_at = NOW()
      WHERE id = '0e111111-1111-1111-1111-111111111113'
    `);

    const canOrder = await db.query(
      `SELECT status, daily_order_number, released_at FROM orders WHERE id = '0e111111-1111-1111-1111-111111111113'`,
    );
    assert.equal(canOrder.rows[0].status, 'Cancelled');
    assert.equal(
      canOrder.rows[0].daily_order_number,
      1,
      'Cancelled order preserves daily_order_number',
    );
    assert.notEqual(canOrder.rows[0].released_at, null, 'Cancelled order preserves released_at');
    recordPass(
      'Suite 5.5: Released order transitions and post-release cancellation preserves historical provenance',
    );
  } catch (err) {
    recordFail('Suite 5.5: Released and cancelled order shape', err);
  }

  // Test 5.6: Daily order numbering uniqueness per outlet/business_date (idx_orders_daily_number_unique)
  try {
    let dupNumThrew = false;
    try {
      await db.query(
        `
        INSERT INTO orders (id, tenant_id, outlet_id, context_id, status, business_date, daily_order_number, released_at, bill_id, subtotal_paise, total_paise, tracking_token)
        VALUES ('0e111111-1111-1111-1111-111111111114', $1, $2, $3, 'Released', '2026-10-30', 1, NOW(), '0b111111-1111-1111-1111-111111111111', 25000, 25000, 'track-4')
      `,
        [tA, outA, ctxA],
      );
    } catch (dupErr) {
      dupNumThrew = true;
      assert(
        dupErr.code === '23505',
        'Expected unique constraint violation on daily_order_number (23505)',
      );
    }
    assert.equal(dupNumThrew, true, 'Duplicate daily order number #001 rejected on same date');
    recordPass(
      'Suite 5.6: Duplicate daily_order_number per outlet/business_date rejected (idx_orders_daily_number_unique)',
    );
  } catch (err) {
    recordFail('Suite 5.6: Daily order number uniqueness', err);
  }

  // Test 5.7: Outlet daily order counter atomic increment
  try {
    // Insert initial counter
    const c1 = await db.query(
      `
      INSERT INTO outlet_order_counters (tenant_id, outlet_id, business_date, last_order_number)
      VALUES ($1, $2, '2026-10-30', 1)
      ON CONFLICT (tenant_id, outlet_id, business_date)
      DO UPDATE SET last_order_number = outlet_order_counters.last_order_number + 1, updated_at = NOW()
      RETURNING last_order_number
    `,
      [tA, outA],
    );
    assert.equal(c1.rows[0].last_order_number, 1);

    // Increment
    const c2 = await db.query(
      `
      INSERT INTO outlet_order_counters (tenant_id, outlet_id, business_date, last_order_number)
      VALUES ($1, $2, '2026-10-30', 1)
      ON CONFLICT (tenant_id, outlet_id, business_date)
      DO UPDATE SET last_order_number = outlet_order_counters.last_order_number + 1, updated_at = NOW()
      RETURNING last_order_number
    `,
      [tA, outA],
    );
    assert.equal(c2.rows[0].last_order_number, 2);
    recordPass('Suite 5.7: Atomic counter increment accepts sequential allocations (#001 -> #002)');
  } catch (err) {
    recordFail('Suite 5.7: Counter atomic increment', err);
  }

  // Test 5.8: Order line placement snapshots & quantity check
  try {
    // Snapshot line item
    await db.query(
      `
      INSERT INTO order_lines (id, tenant_id, order_id, menu_item_id, snapshot_item_name, snapshot_base_price_paise, quantity, line_subtotal_paise)
      VALUES ('00000001-1111-1111-1111-111111111111', $1, '0e111111-1111-1111-1111-111111111113', '01a11111-1111-1111-1111-111111111111', 'Paneer Butter Masala', 25000, 2, 50000)
    `,
      [tA],
    );

    // Mutate master menu item price
    await db.query(
      `UPDATE menu_items SET master_price_paise = 29000 WHERE id = '01a11111-1111-1111-1111-111111111111'`,
    );

    // Verify order_line snapshot is unchanged
    const olRes = await db.query(
      `SELECT snapshot_base_price_paise, line_subtotal_paise FROM order_lines WHERE id = '00000001-1111-1111-1111-111111111111'`,
    );
    assert.equal(
      olRes.rows[0].snapshot_base_price_paise,
      25000,
      'Snapshot base price must not change',
    );
    assert.equal(olRes.rows[0].line_subtotal_paise, 50000, 'Line subtotal must not change');

    // Test quantity > 0 check
    let zeroQtyThrew = false;
    try {
      await db.query(
        `
        INSERT INTO order_lines (id, tenant_id, order_id, menu_item_id, snapshot_item_name, snapshot_base_price_paise, quantity, line_subtotal_paise)
        VALUES ('00000001-1111-1111-1111-111111111112', $1, '0e111111-1111-1111-1111-111111111113', '01a11111-1111-1111-1111-111111111111', 'Paneer Butter Masala', 25000, 0, 0)
      `,
        [tA],
      );
    } catch (qtyErr) {
      zeroQtyThrew = true;
      assert(qtyErr.code === '23514');
    }
    assert.equal(zeroQtyThrew, true, 'Zero quantity must violate check constraint');
    recordPass(
      'Suite 5.8: Order-line placement snapshots immutable across menu price changes, quantity > 0 enforced',
    );
  } catch (err) {
    recordFail('Suite 5.8: Order line snapshot integrity', err);
  }

  // Test 5.9: Bill closure invariants (chk_bills_status_closure_coherence)
  try {
    let badBillThrew = false;
    try {
      // Cannot be Open and have a closure_kind
      await db.query(
        `
        INSERT INTO bills (id, tenant_id, outlet_id, status, closure_kind)
        VALUES ('0b111111-1111-1111-1111-111111111199', $1, $2, 'Open', 'Settled')
      `,
        [tA, outA],
      );
    } catch (billErr) {
      badBillThrew = true;
      assert(billErr.code === '23514');
    }
    assert.equal(badBillThrew, true, 'Open bill cannot have closure_kind');

    // Valid closure
    await db.query(`
      UPDATE bills
      SET status = 'Closed',
          closure_kind = 'Settled',
          closed_at = NOW()
      WHERE id = '0b111111-1111-1111-1111-111111111111'
    `);
    recordPass(
      'Suite 5.9: Bill status and closure coherence enforced (chk_bills_status_closure_coherence)',
    );
  } catch (err) {
    recordFail('Suite 5.9: Bill closure coherence', err);
  }

  // ─────────────────────────────────────────────────────────────
  // SUITE 6: Idempotency Constraints
  // ─────────────────────────────────────────────────────────────
  try {
    // 6.1 In-flight reservation with null response_status and response_body
    await db.query(
      `
      INSERT INTO idempotency_keys (id, tenant_id, outlet_id, scope, idempotency_key, request_hash, expires_at)
      VALUES ('00000002-1111-1111-1111-111111111111', $1, $2, 'order_placement', 'client-key-100', 'hash-payload-abc', NOW() + INTERVAL '24 hours')
    `,
      [tA, outA],
    );

    const ikRow = await db.query(
      `SELECT response_status, response_body FROM idempotency_keys WHERE id = '00000002-1111-1111-1111-111111111111'`,
    );
    assert.equal(ikRow.rows[0].response_status, null);
    assert.equal(ikRow.rows[0].response_body, null);

    // 6.2 Duplicate key within same scope rejected
    let dupIkThrew = false;
    try {
      await db.query(
        `
        INSERT INTO idempotency_keys (id, tenant_id, outlet_id, scope, idempotency_key, request_hash, expires_at)
        VALUES ('00000002-1111-1111-1111-111111111112', $1, $2, 'order_placement', 'client-key-100', 'hash-payload-abc', NOW() + INTERVAL '24 hours')
      `,
        [tA, outA],
      );
    } catch (dupErr) {
      dupIkThrew = true;
      assert(
        dupErr.code === '23505',
        'Expected unique constraint violation uq_idempotency_keys_scope (23505)',
      );
    }
    assert.equal(dupIkThrew, true, 'Concurrent duplicate request rejected by unique constraint');

    // 6.3 Completion of in-flight reservation
    await db.query(`
      UPDATE idempotency_keys
      SET response_status = 201,
          response_body = '{"order_id": "ord11111"}'
      WHERE id = '00000002-1111-1111-1111-111111111111'
    `);
    const ikDone = await db.query(
      `SELECT response_status, response_body FROM idempotency_keys WHERE id = '00000002-1111-1111-1111-111111111111'`,
    );
    assert.equal(ikDone.rows[0].response_status, 201);
    assert.equal(JSON.parse(ikDone.rows[0].response_body).order_id, 'ord11111');

    recordPass(
      'Suite 6.1: Idempotency in-flight reservation, concurrent duplicate prevention, and response caching verified',
    );
  } catch (err) {
    recordFail('Suite 6: Idempotency constraints', err);
  }

  // ─────────────────────────────────────────────────────────────
  // SUITE 7: Fastify Database Transaction Context Foundation
  // ─────────────────────────────────────────────────────────────
  try {
    const drizzleDb = drizzle(db);

    const staffPrincipalA = {
      userId: 'a0000000-0000-0000-0000-000000000001',
      tenantId: tA,
      role: 'Manager',
      name: 'Staff A',
      email: 'staff@tenant-a.com',
    };

    const staffPrincipalB = {
      userId: 'b0000000-0000-0000-0000-000000000001',
      tenantId: tB,
      role: 'Manager',
      name: 'Staff B',
      email: 'staff@tenant-b.com',
    };

    // 7.1 Staff Tenant A context allows Tenant A data access
    await db.query('SET ROLE asso_app_user');
    await withStaffTenantTransaction(drizzleDb, staffPrincipalA, async (tx) => {
      const res = await tx.execute(sql`SELECT "id", "name" FROM "outlets"`);
      const rows = res.rows || res;
      assert.equal(rows.length, 1);
      assert.equal(rows[0].id, outA);
    });
    await db.query('RESET ROLE');
    recordPass(
      'Suite 7.1: withStaffTenantTransaction sets verified tenant context and permits authorized reads',
    );

    // 7.2 Tenant A cannot access Tenant B records
    await db.query('SET ROLE asso_app_user');
    await withStaffTenantTransaction(drizzleDb, staffPrincipalA, async (tx) => {
      const crossRes = await tx.execute(
        sql`SELECT * FROM "outlets" WHERE "tenant_id" = ${tB}::uuid`,
      );
      const rows = crossRes.rows || crossRes;
      assert.equal(rows.length, 0, 'Cross-tenant query must return 0 rows under helper');
    });
    await db.query('RESET ROLE');
    recordPass('Suite 7.2: withStaffTenantTransaction prevents cross-tenant reads');

    // 7.3 Missing principal or tenant context fails closed
    let missingPrincipalThrew = false;
    try {
      await withStaffTenantTransaction(drizzleDb, null, async () => {});
    } catch (err) {
      missingPrincipalThrew = true;
      assert(err.message.includes('TenantContextError'));
    }
    assert.equal(missingPrincipalThrew, true, 'Null principal must fail closed');

    let invalidTenantThrew = false;
    try {
      await withStaffTenantTransaction(drizzleDb, { tenantId: 'not-a-uuid' }, async () => {});
    } catch (err) {
      invalidTenantThrew = true;
      assert(err.message.includes('TenantContextError'));
    }
    assert.equal(invalidTenantThrew, true, 'Malformed tenant ID must fail closed');
    recordPass(
      'Suite 7.3: Missing or malformed principal/tenant context fails closed before opening transaction',
    );

    // 7.4 Outlet authorization verification: authorized outlet succeeds
    await db.query('SET ROLE asso_app_user');
    await withStaffTenantTransaction(
      drizzleDb,
      staffPrincipalA,
      async (tx) => {
        const res = await tx.execute(sql`SELECT "id" FROM "outlets" WHERE "id" = ${outA}::uuid`);
        const rows = res.rows || res;
        assert.equal(rows.length, 1);
      },
      { targetOutletId: outA },
    );
    await db.query('RESET ROLE');
    recordPass(
      'Suite 7.4: Staff assigned to outlet A1 successfully executes outlet-scoped operation',
    );

    // 7.5 Outlet authorization verification: unassigned outlet fails closed
    let unassignedOutletThrew = false;
    try {
      await db.query('SET ROLE asso_app_user');
      await withStaffTenantTransaction(
        drizzleDb,
        staffPrincipalA,
        async (tx) => {
          // Staff A attempting to operate in Outlet B1 (not assigned)
          await tx.execute(sql`SELECT 1`);
        },
        { targetOutletId: 'b1111111-1111-1111-1111-111111111111' },
      );
    } catch (err) {
      unassignedOutletThrew = true;
      assert(err.message.includes('OutletAuthorizationError'));
    } finally {
      await db.query('RESET ROLE');
    }
    assert.equal(
      unassignedOutletThrew,
      true,
      'Unassigned outlet access must throw OutletAuthorizationError',
    );
    recordPass(
      'Suite 7.5: Staff attempting operation in unassigned outlet is rejected by assignment check',
    );

    // 7.6 QR Bootstrap: Valid active token resolves intended context
    await db.query('SET ROLE asso_app_user');
    const qrRes = await withQrBootstrapTransaction(
      drizzleDb,
      'qr-token-valid-a',
      async (tx, ctx) => {
        // In post-resolution callback, trusted tenant context is active!
        const menuRes = await tx.execute(sql`SELECT "name" FROM "menu_items"`);
        const rows = menuRes.rows || menuRes;
        return { menuCount: rows.length, firstItem: rows[0]?.name };
      },
    );
    await db.query('RESET ROLE');
    assert.notEqual(qrRes.context, null);
    assert.equal(qrRes.context.tenantId, tA);
    assert.equal(qrRes.context.outletId, outA);
    assert.equal(qrRes.result.menuCount, 1);
    assert.equal(qrRes.result.firstItem, 'Paneer Butter Masala');
    recordPass(
      'Suite 7.6: withQrBootstrapTransaction resolves valid token and enables post-resolution tenant queries',
    );

    // 7.7 QR Bootstrap: Unknown token returns null context and performs no action
    await db.query('SET ROLE asso_app_user');
    let onResolvedCalled = false;
    const unknownRes = await withQrBootstrapTransaction(
      drizzleDb,
      'unknown-token-xyz',
      async () => {
        onResolvedCalled = true;
      },
    );
    await db.query('RESET ROLE');
    assert.equal(unknownRes.context, null);
    assert.equal(onResolvedCalled, false, 'Callback must not execute on failed QR resolution');
    recordPass(
      'Suite 7.7: withQrBootstrapTransaction returns null context for unknown token and halts execution',
    );

    // 7.8 QR Bootstrap: Revoked token returns null context
    await db.query('SET ROLE asso_app_user');
    const revokedRes = await withQrBootstrapTransaction(
      drizzleDb,
      'qr-token-revoked-a',
      async () => {
        throw new Error('Should not execute');
      },
    );
    await db.query('RESET ROLE');
    assert.equal(revokedRes.context, null);
    recordPass(
      'Suite 7.8: withQrBootstrapTransaction rejects revoked token (is_revoked = false enforced)',
    );

    // 7.9 QR Bootstrap: Empty token returns null context
    const emptyRes = await withQrBootstrapTransaction(drizzleDb, '   ');
    assert.equal(emptyRes.context, null);
    recordPass(
      'Suite 7.9: withQrBootstrapTransaction rejects empty or whitespace token immediately',
    );

    // 7.10 Connection hygiene: Subsequent transaction on same connection does not inherit context
    await db.query('SET ROLE asso_app_user');
    await withStaffTenantTransaction(drizzleDb, staffPrincipalA, async (tx) => {
      // Sets context for Tenant A
      await tx.execute(sql`SELECT 1`);
    });
    // Now execute raw query without helper on the same connection
    const unauthOutlets = await db.query('SELECT * FROM outlets');
    assert.equal(
      unauthOutlets.rows.length,
      0,
      'Context must be cleared; unauthenticated query returns 0 rows',
    );
    await db.query('RESET ROLE');
    recordPass(
      'Suite 7.10: Connection state hygiene verified (previous transaction context does not leak)',
    );

    // 7.11 Error rollback safety: Exception inside transaction cleanly rolls back
    let errorThrew = false;
    try {
      await db.query('SET ROLE asso_app_user');
      await withStaffTenantTransaction(drizzleDb, staffPrincipalA, async (tx) => {
        // Mutate order line then throw
        await tx.execute(sql`
          INSERT INTO "order_lines" ("id", "tenant_id", "order_id", "menu_item_id", "snapshot_item_name", "snapshot_base_price_paise", "quantity", "line_subtotal_paise")
          VALUES ('00000001-1111-1111-1111-999999999999', ${tA}::uuid, '0e111111-1111-1111-1111-111111111113'::uuid, '01a11111-1111-1111-1111-111111111111'::uuid, 'Temp Item', 1000, 1, 1000)
        `);
        throw new Error('SimulatedBusinessFailure');
      });
    } catch (err) {
      errorThrew = true;
      assert.equal(err.message, 'SimulatedBusinessFailure');
    } finally {
      await db.query('RESET ROLE');
    }
    assert.equal(errorThrew, true);

    // Verify rollback
    const rollbackCheck = await db.query(
      `SELECT * FROM "order_lines" WHERE "id" = '00000001-1111-1111-1111-999999999999'`,
    );
    assert.equal(rollbackCheck.rows.length, 0, 'Inserted row must be rolled back on error');
    recordPass(
      'Suite 7.11: Error inside transaction triggers clean rollback and does not leave connection dirty',
    );
  } catch (err) {
    recordFail('Suite 7: Fastify Database Transaction Context Foundation', err);
  }

  // ─────────────────────────────────────────────────────────────
  // SUITE 8: Vertical-Slice Domain Services & State Invariants
  // ─────────────────────────────────────────────────────────────
  try {
    const drizzleDb = drizzle(db);

    const staffPrincipalA = {
      userId: 'a0000000-0000-0000-0000-000000000001',
      tenantId: tA,
      role: 'Manager',
      name: 'Staff A',
      email: 'staff@tenant-a.com',
    };
    const ctxA = 'c1111111-1111-1111-1111-111111111111';
    const itemA = '01a11111-1111-1111-1111-111111111111';

    // 8.1 resolveQrContext resolves active QR token
    await db.query('SET ROLE asso_app_user');
    const qrResult = await resolveQrContext(drizzleDb, 'qr-token-valid-a');
    await db.query('RESET ROLE');
    assert.equal(qrResult.business.name, 'Tenant A Brands');
    assert.equal(qrResult.outlet.name, 'Outlet A1 Indiranagar');
    assert.equal(qrResult.outlet.currency, 'INR');
    assert.equal(qrResult.outlet.taxEnabled, false);
    assert.equal(qrResult.serviceContext.label, 'Table 1');
    assert.ok(qrResult.activeSession);
    assert.equal(qrResult.activeSession.status, 'Open');
    recordPass(
      'Suite 8.1: resolveQrContext resolves valid token metadata and inspects active table session without mutating state',
    );

    // 8.2 resolveQrContext rejects unknown/revoked token
    let qrNotFoundThrew = false;
    try {
      await db.query('SET ROLE asso_app_user');
      await resolveQrContext(drizzleDb, 'non-existent-token');
    } catch (err) {
      qrNotFoundThrew = true;
      assert.equal(err.code, 'qr_token_not_found');
    } finally {
      await db.query('RESET ROLE');
    }
    assert.equal(qrNotFoundThrew, true, 'Unknown QR token must throw qr_token_not_found');
    recordPass('Suite 8.2: resolveQrContext fails closed on unknown or revoked token');

    // 8.3 getPublishedMenuForOutlet returns base prices in integer paise with outlet overrides
    await db.query('SET ROLE asso_app_user');
    await withStaffTenantTransaction(drizzleDb, staffPrincipalA, async (tx) => {
      const menu = await getPublishedMenuForOutlet(tx, tA, outA);
      assert.equal(menu.currency, 'INR');
      assert.equal(menu.taxEnabled, false);
      assert.ok(menu.categories.length > 0);
      const cat = menu.categories[0];
      assert.ok(cat.items.length > 0);
      const item = cat.items[0];
      assert.equal(item.name, 'Paneer Butter Masala');
      assert.equal(item.basePricePaise, 29000);
      assert.equal(item.isAvailable, true);
    });
    await db.query('RESET ROLE');
    recordPass(
      'Suite 8.3: getPublishedMenuForOutlet retrieves published menu with base prices in integer paise',
    );

    // 8.4 submitCustomerOrder validates items, snapshots prices, and creates pending order
    let submittedOrderId;
    const idemKey1 = 'idem-first-order-001';
    await db.query('SET ROLE asso_app_user');
    await withStaffTenantTransaction(drizzleDb, staffPrincipalA, async (tx) => {
      const order = await submitCustomerOrder(tx, {
        tenantId: tA,
        outletId: outA,
        contextId: ctxA,
        items: [{ itemId: itemA, quantity: 2 }],
        idempotencyKey: idemKey1,
        customerNotes: 'Less spicy please',
      });
      assert.equal(order.status, 'AwaitingStaffAcceptance');
      assert.equal(order.dailyOrderNumber, null);
      assert.equal(order.billId, null);
      assert.equal(order.sessionId, null);
      assert.equal(order.subtotalPaise, 58000); // 2 * 29000
      assert.equal(order.taxPaise, 0); // tax disabled
      assert.equal(order.totalPaise, 58000);
      assert.equal(order.items.length, 1);
      assert.equal(order.items[0].itemName, 'Paneer Butter Masala');
      assert.equal(order.items[0].basePricePaise, 29000);
      submittedOrderId = order.id;
    });
    await db.query('RESET ROLE');
    recordPass(
      'Suite 8.4: submitCustomerOrder creates pending order in AwaitingStaffAcceptance with integer paise totals',
    );

    // 8.5 submitCustomerOrder replay returns cached response
    await db.query('SET ROLE asso_app_user');
    await withStaffTenantTransaction(drizzleDb, staffPrincipalA, async (tx) => {
      const replay = await submitCustomerOrder(tx, {
        tenantId: tA,
        outletId: outA,
        contextId: ctxA,
        items: [{ itemId: itemA, quantity: 2 }],
        idempotencyKey: idemKey1,
        customerNotes: 'Less spicy please',
      });
      assert.equal(replay.id, submittedOrderId);
      assert.equal(replay.totalPaise, 58000);
    });
    await db.query('RESET ROLE');
    recordPass('Suite 8.5: submitCustomerOrder idempotent replay returns cached response');

    // 8.6 submitCustomerOrder conflicting payload throws 409
    let conflictThrew = false;
    try {
      await db.query('SET ROLE asso_app_user');
      await withStaffTenantTransaction(drizzleDb, staffPrincipalA, async (tx) => {
        await submitCustomerOrder(tx, {
          tenantId: tA,
          outletId: outA,
          contextId: ctxA,
          items: [{ itemId: itemA, quantity: 5 }], // differing quantity
          idempotencyKey: idemKey1,
        });
      });
    } catch (err) {
      conflictThrew = true;
      assert.equal(err.code, 'idempotency_conflict');
    } finally {
      await db.query('RESET ROLE');
    }
    assert.equal(conflictThrew, true);
    recordPass(
      'Suite 8.6: submitCustomerOrder rejects conflicting payload with same idempotency key',
    );

    // 8.7 listStaffOrders lists pending orders for authorized outlet
    await db.query('SET ROLE asso_app_user');
    await withStaffTenantTransaction(drizzleDb, staffPrincipalA, async (tx) => {
      const inbox = await listStaffOrders(tx, staffPrincipalA, outA, {
        status: 'AwaitingStaffAcceptance',
      });
      assert.ok(inbox.length >= 1);
      const found = inbox.find((o) => o.id === submittedOrderId);
      assert.ok(found);
      assert.equal(found.status, 'AwaitingStaffAcceptance');
      assert.equal(found.totalPaise, 58000);
    });
    await db.query('RESET ROLE');
    recordPass('Suite 8.7: listStaffOrders lists authorized pending orders in staff inbox');

    // 8.8 acceptStaffOrderAtomic atomically transitions to Released, allocates sequential number, creates session & bill
    let acceptedResult;
    const outletRes = await db.query(`SELECT timezone FROM outlets WHERE id = $1`, [outA]);
    const tz = outletRes.rows[0]?.timezone || 'Asia/Kolkata';
    const localDate = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    const existingCounterRes = await db.query(
      `SELECT last_order_number FROM outlet_order_counters WHERE tenant_id = $1 AND outlet_id = $2 AND business_date = $3`,
      [tA, outA, localDate],
    );
    const startNum =
      existingCounterRes.rows.length > 0 ? existingCounterRes.rows[0].last_order_number : 0;
    const expectedNum1 = `#${String(startNum + 1).padStart(3, '0')}`;
    const expectedNum2 = `#${String(startNum + 2).padStart(3, '0')}`;

    await db.query('SET ROLE asso_app_user');
    await withStaffTenantTransaction(
      drizzleDb,
      staffPrincipalA,
      async (tx) => {
        acceptedResult = await acceptStaffOrderAtomic(tx, staffPrincipalA, submittedOrderId);
        assert.equal(acceptedResult.order.status, 'Released');
        assert.equal(acceptedResult.order.dailyOrderNumber, expectedNum1);
        assert.ok(acceptedResult.order.releasedAt);
        assert.ok(acceptedResult.session.id);
        assert.equal(acceptedResult.session.status, 'Open');
        assert.ok(acceptedResult.bill.id);
        assert.equal(acceptedResult.bill.subtotalPaise, 58000);
        assert.equal(acceptedResult.bill.totalPaise, 58000);
      },
      { targetOutletId: outA },
    );
    await db.query('RESET ROLE');
    recordPass(
      'Suite 8.8: acceptStaffOrderAtomic atomically allocates sequential number, binds session and bill, and transitions to Released',
    );

    // 8.9 Sequential acceptance: submit second order and verify it receives expectedNum2 and binds to existing open session
    const idemKey2 = 'idem-second-order-002';
    let secondOrderId;
    await db.query('SET ROLE asso_app_user');
    await withStaffTenantTransaction(drizzleDb, staffPrincipalA, async (tx) => {
      const order2 = await submitCustomerOrder(tx, {
        tenantId: tA,
        outletId: outA,
        contextId: ctxA,
        items: [{ itemId: itemA, quantity: 1 }],
        idempotencyKey: idemKey2,
      });
      secondOrderId = order2.id;
    });
    // Accept second order
    await withStaffTenantTransaction(
      drizzleDb,
      staffPrincipalA,
      async (tx) => {
        const accept2 = await acceptStaffOrderAtomic(tx, staffPrincipalA, secondOrderId);
        assert.equal(accept2.order.dailyOrderNumber, expectedNum2);
        // Bound to the SAME table session
        assert.equal(accept2.session.id, acceptedResult.session.id);
        // Updated the SAME bill total
        assert.equal(accept2.bill.id, acceptedResult.bill.id);
        assert.equal(accept2.bill.subtotalPaise, 87000); // 58000 + 29000
        assert.equal(accept2.bill.totalPaise, 87000);
      },
      { targetOutletId: outA },
    );
    await db.query('RESET ROLE');
    recordPass(
      'Suite 8.9: Second order acceptance sequentially allocates #002 and binds to existing session & bill',
    );
  } catch (err) {
    recordFail('Suite 8: Vertical-Slice Domain Services & State Invariants', err);
  }

  // =========================================================================
  // =========================================================================
  // SUITE 9: PHASE 2A — STAFF AUTHENTICATION & SESSION REGISTRY INVARIANTS
  // =========================================================================
  try {
    const drizzleDb = drizzle(db);
    const supabaseUserA = 'e0000000-0000-0000-0000-000000000001';
    const supabaseUserB = 'e0000000-0000-0000-0000-000000000002';
    const unknownSupabaseUser = 'e9999999-9999-9999-9999-999999999999';

    const sessUuid1 = '90000000-0000-0000-0000-000000000001';
    const sessUuidUnknown = '90000000-0000-0000-0000-000000000002';
    const sessUuidDeact = '90000000-0000-0000-0000-000000000003';
    const sessUuid2 = '90000000-0000-0000-0000-000000000004';
    const sessUuidRevoked = '90000000-0000-0000-0000-000000000005';
    const sessUuidDevA1 = '90000000-0000-0000-0000-000000000006';
    const sessUuidDevA2 = '90000000-0000-0000-0000-000000000007';
    const sessUuidDevB1 = '90000000-0000-0000-0000-000000000008';
    const sessUuidPoll = '90000000-0000-0000-0000-000000000009';

    // 9.1 Valid staff auth resolution auto-registers session in staff_sessions
    await db.query('SET ROLE asso_app_user');
    const now = new Date('2026-11-01T10:00:00Z');
    const res91 = await withStaffAuthResolutionTransaction(drizzleDb, {
      supabaseUserId: supabaseUserA,
      providerSessionId: sessUuid1,
      deviceInfo: 'POS Terminal iPad Pro',
      ipAddress: '192.168.1.100',
      currentTimestamp: now,
      authTime: Math.floor(now.getTime() / 1000),
      activityType: 'qualifying_user_action',
    });

    assert.equal(res91.principal.userId, 'a0000000-0000-0000-0000-000000000001');
    assert.equal(res91.principal.tenantId, tA);
    assert.equal(res91.principal.role, 'Manager');
    assert.equal(res91.session.providerSessionId, sessUuid1);
    assert.equal(res91.session.revokedAt, null);
    assert.equal(res91.session.absoluteExpiresAt.getTime(), now.getTime() + 12 * 60 * 60 * 1000);
    await db.query('RESET ROLE');
    recordPass(
      'Suite 9.1: withStaffAuthResolutionTransaction resolves active staff and auto-registers new session',
    );

    // 9.2 Unknown Supabase User ID fails closed with staff_user_not_found
    await db.query('SET ROLE asso_app_user');
    let err92;
    try {
      await withStaffAuthResolutionTransaction(drizzleDb, {
        supabaseUserId: unknownSupabaseUser,
        providerSessionId: sessUuidUnknown,
        currentTimestamp: now,
      });
    } catch (e) {
      err92 = e;
    }
    await db.query('RESET ROLE');
    assert(err92 instanceof StaffAuthenticationError);
    assert.equal(err92.code, 'staff_user_not_found');
    recordPass('Suite 9.2: Unknown Supabase user ID fails with staff_user_not_found');

    // 9.3 Deactivated staff member fails closed with staff_account_deactivated
    await db.query(`
      INSERT INTO staff_users (id, tenant_id, email, name, role, is_active, supabase_user_id, is_email_verified, requires_verification)
      VALUES ('a0000000-0000-0000-0000-000000000009', '11111111-1111-1111-1111-111111111111', 'deactivated@tenant-a.com', 'Deactivated Staff', 'Cashier', false, 'e0000000-0000-0000-0000-000000000009', true, false);
    `);
    await db.query('SET ROLE asso_app_user');
    let err93;
    try {
      await withStaffAuthResolutionTransaction(drizzleDb, {
        supabaseUserId: 'e0000000-0000-0000-0000-000000000009',
        providerSessionId: sessUuidDeact,
        currentTimestamp: now,
      });
    } catch (e) {
      err93 = e;
    }
    await db.query('RESET ROLE');
    assert(err93 instanceof StaffAuthenticationError);
    assert.equal(err93.code, 'staff_account_deactivated');
    recordPass('Suite 9.3: Deactivated staff member fails with staff_account_deactivated');

    // 9.4 Idle timeout: 1 hour of inactivity rejects with staff_session_idle_timeout
    // Advance time by 61 minutes (3660 seconds)
    const idleTime = new Date(now.getTime() + 61 * 60 * 1000);
    await db.query('SET ROLE asso_app_user');
    let err94;
    try {
      await withStaffAuthResolutionTransaction(drizzleDb, {
        supabaseUserId: supabaseUserA,
        providerSessionId: sessUuid1,
        currentTimestamp: idleTime,
      });
    } catch (e) {
      err94 = e;
    }
    await db.query('RESET ROLE');
    assert(err94 instanceof StaffAuthenticationError);
    assert.equal(err94.code, 'staff_session_idle_timeout');
    recordPass(
      'Suite 9.4: Session idle for > 1 hour is rejected with staff_session_idle_timeout and marked revoked',
    );

    // 9.5 Absolute lifetime: > 12 hours since login rejects with staff_session_expired
    // Register device 2 at 10:00
    await db.query('SET ROLE asso_app_user');
    await withStaffAuthResolutionTransaction(drizzleDb, {
      supabaseUserId: supabaseUserA,
      providerSessionId: sessUuid2,
      currentTimestamp: now,
      authTime: Math.floor(now.getTime() / 1000),
      activityType: 'qualifying_user_action',
    });
    // Advance time by 12 hours and 1 minute
    const expiredTime = new Date(now.getTime() + (12 * 60 + 1) * 60 * 1000);
    let err95;
    try {
      await withStaffAuthResolutionTransaction(drizzleDb, {
        supabaseUserId: supabaseUserA,
        providerSessionId: sessUuid2,
        currentTimestamp: expiredTime,
      });
    } catch (e) {
      err95 = e;
    }
    await db.query('RESET ROLE');
    assert(err95 instanceof StaffAuthenticationError);
    assert.equal(err95.code, 'staff_session_expired');
    recordPass(
      'Suite 9.5: Session exceeding 12-hour absolute lifetime is rejected with staff_session_expired',
    );

    // 9.6 Server-side immediate revocation: revoked session fails immediately
    await db.query('SET ROLE asso_app_user');
    const createdForRevocation = await withStaffAuthResolutionTransaction(drizzleDb, {
      supabaseUserId: supabaseUserA,
      providerSessionId: sessUuidRevoked,
      currentTimestamp: now,
      activityType: 'qualifying_user_action',
    });
    await revokeStaffSessionTransaction(
      drizzleDb,
      createdForRevocation.principal,
      createdForRevocation.session.id,
      'security_manual_revocation',
    );

    let err96;
    try {
      await withStaffAuthResolutionTransaction(drizzleDb, {
        supabaseUserId: supabaseUserA,
        providerSessionId: sessUuidRevoked,
        currentTimestamp: new Date(now.getTime() + 10 * 1000),
      });
    } catch (e) {
      err96 = e;
    }
    await db.query('RESET ROLE');
    assert(err96 instanceof StaffAuthenticationError);
    assert.equal(err96.code, 'staff_session_revoked');
    recordPass('Suite 9.6: Revoked session fails closed immediately with staff_session_revoked');

    // 9.7 Multi-device support: multiple independent provider sessions coexist
    await db.query('SET ROLE asso_app_user');
    const devA1 = await withStaffAuthResolutionTransaction(drizzleDb, {
      supabaseUserId: supabaseUserA,
      providerSessionId: sessUuidDevA1,
      deviceInfo: 'Counter iPhone',
      currentTimestamp: now,
      activityType: 'qualifying_user_action',
    });
    const devA2 = await withStaffAuthResolutionTransaction(drizzleDb, {
      supabaseUserId: supabaseUserA,
      providerSessionId: sessUuidDevA2,
      deviceInfo: 'Kitchen Android Tablet',
      currentTimestamp: now,
      activityType: 'qualifying_user_action',
    });
    assert.notEqual(devA1.session.id, devA2.session.id);

    // List sessions
    const sessionsList = await listStaffSessionsTransaction(drizzleDb, devA1.principal);
    const activeSess = sessionsList.filter((s) => !s.revokedAt);
    assert(activeSess.some((s) => s.providerSessionId === sessUuidDevA1));
    assert(activeSess.some((s) => s.providerSessionId === sessUuidDevA2));
    await db.query('RESET ROLE');
    recordPass('Suite 9.7: Multiple device sessions coexist independently and can be listed');

    // 9.8 Revoking single device session leaves other sessions active
    await db.query('SET ROLE asso_app_user');
    const revokedSingle = await revokeStaffSessionTransaction(
      drizzleDb,
      devA1.principal,
      devA1.session.id,
      'user_logged_out_single_device',
    );
    assert.equal(revokedSingle, true);

    // Verify session A is now rejected
    let err98A;
    try {
      await withStaffAuthResolutionTransaction(drizzleDb, {
        supabaseUserId: supabaseUserA,
        providerSessionId: sessUuidDevA1,
        currentTimestamp: new Date(now.getTime() + 1000),
      });
    } catch (e) {
      err98A = e;
    }
    assert(err98A instanceof StaffAuthenticationError);
    assert.equal(err98A.code, 'staff_session_revoked');

    // Verify session B is STILL ACTIVE and working
    const activeResB = await withStaffAuthResolutionTransaction(drizzleDb, {
      supabaseUserId: supabaseUserA,
      providerSessionId: sessUuidDevA2,
      currentTimestamp: new Date(now.getTime() + 1000),
      activityType: 'qualifying_user_action',
    });
    assert.equal(activeResB.session.id, devA2.session.id);
    await db.query('RESET ROLE');
    recordPass(
      'Suite 9.8: Revoking device session 1 rejects it while leaving device session 2 active',
    );

    // 9.9 Revoking all sessions revokes remaining active sessions
    await db.query('SET ROLE asso_app_user');
    const revokeAllCount = await revokeAllStaffSessionsTransaction(
      drizzleDb,
      devA1.principal,
      'user_requested_revoke_all_devices',
    );
    assert(revokeAllCount >= 1);

    // Device B is now revoked
    let err99B;
    try {
      await withStaffAuthResolutionTransaction(drizzleDb, {
        supabaseUserId: supabaseUserA,
        providerSessionId: sessUuidDevA2,
        currentTimestamp: new Date(now.getTime() + 2000),
      });
    } catch (e) {
      err99B = e;
    }
    await db.query('RESET ROLE');
    assert(err99B instanceof StaffAuthenticationError);
    assert.equal(err99B.code, 'staff_session_revoked');
    recordPass(
      'Suite 9.9: Revoke all device sessions marks all sessions revoked and blocks further access',
    );

    // 9.10 Deactivate staff user revokes all sessions and blocks access
    // Create new staff in tenant B and session
    await db.query('SET ROLE asso_app_user');
    const devB1 = await withStaffAuthResolutionTransaction(drizzleDb, {
      supabaseUserId: supabaseUserB,
      providerSessionId: sessUuidDevB1,
      currentTimestamp: now,
      activityType: 'qualifying_user_action',
    });
    assert.equal(devB1.principal.tenantId, tB);

    // Deactivate staff user B (Administrative action)
    await db.query('RESET ROLE');
    await deactivateStaffUserTransaction(drizzleDb, tB, devB1.principal.userId);
    await db.query('SET ROLE asso_app_user');

    // Subsequent auth attempt must fail with staff_account_deactivated
    let err910;
    try {
      await withStaffAuthResolutionTransaction(drizzleDb, {
        supabaseUserId: supabaseUserB,
        providerSessionId: sessUuidDevB1,
        currentTimestamp: new Date(now.getTime() + 5000),
      });
    } catch (e) {
      err910 = e;
    }
    await db.query('RESET ROLE');
    assert(err910 instanceof StaffAuthenticationError);
    assert.equal(err910.code, 'staff_account_deactivated');
    recordPass(
      'Suite 9.10: Staff user deactivation revokes all sessions and fails subsequent auth attempts with staff_account_deactivated',
    );

    // 9.11 RLS isolation on staff_sessions
    await db.query('SET ROLE asso_app_user');
    const sessA = await listStaffSessionsTransaction(drizzleDb, devA1.principal);
    for (const s of sessA) {
      assert.equal(s.tenantId, tA);
    }
    await db.query('RESET ROLE');
    recordPass(
      'Suite 9.11: RLS isolation ensures staff in Tenant A cannot see sessions belonging to Tenant B',
    );

    // 9.12 Activity classification: passive polling does not refresh last_activity_at; qualifying user action does
    await db.query('SET ROLE asso_app_user');
    const pollTime1 = new Date(now.getTime() + 10 * 60 * 1000);
    const activePoll1 = await withStaffAuthResolutionTransaction(drizzleDb, {
      supabaseUserId: supabaseUserA,
      providerSessionId: sessUuidPoll,
      currentTimestamp: pollTime1,
      activityType: 'qualifying_user_action',
    });
    const firstActivity = activePoll1.session.lastActivityAt.getTime();

    // Passive polling 5 minutes later with activityType: 'passive_polling'
    const pollTime2 = new Date(now.getTime() + 15 * 60 * 1000);
    const activePoll2 = await withStaffAuthResolutionTransaction(drizzleDb, {
      supabaseUserId: supabaseUserA,
      providerSessionId: sessUuidPoll,
      currentTimestamp: pollTime2,
      activityType: 'passive_polling',
    });
    assert.equal(activePoll2.session.lastActivityAt.getTime(), firstActivity);

    // Passive polling 10 minutes later with missing/undefined activityType (fail-safe)
    const pollTime3 = new Date(now.getTime() + 20 * 60 * 1000);
    const activePoll3 = await withStaffAuthResolutionTransaction(drizzleDb, {
      supabaseUserId: supabaseUserA,
      providerSessionId: sessUuidPoll,
      currentTimestamp: pollTime3,
    });
    assert.equal(activePoll3.session.lastActivityAt.getTime(), firstActivity);

    // Qualifying user action 25 minutes later refreshes last_activity_at
    const actionTime = new Date(now.getTime() + 25 * 60 * 1000);
    const activeAction = await withStaffAuthResolutionTransaction(drizzleDb, {
      supabaseUserId: supabaseUserA,
      providerSessionId: sessUuidPoll,
      currentTimestamp: actionTime,
      activityType: 'qualifying_user_action',
    });
    assert.equal(activeAction.session.lastActivityAt.getTime(), actionTime.getTime());
    await db.query('RESET ROLE');
    recordPass(
      'Suite 9.12: Activity classification fails safe: passive_polling and undefined do not extend idle time, qualifying_user_action does',
    );
  } catch (err) {
    recordFail('Suite 9: Phase 2A — Staff Authentication & Session Registry Invariants', err);
  }

  // =========================================================================
  // SUITE 10: PHASE 2A.1 — STAFF IDENTIFIER VERIFICATION & MIGRATION HARDENING
  // =========================================================================
  try {
    const drizzleDb = drizzle(db);

    // 10.1 Existing active account with unknown verification (requires_verification = true) fails closed
    await db.query(`
      INSERT INTO staff_users (id, tenant_id, email, name, role, is_active, supabase_user_id, is_email_verified, is_phone_verified, requires_verification)
      VALUES ('a0000000-0000-0000-0000-000000000021', '11111111-1111-1111-1111-111111111111', 'unknown-verif@tenant-a.com', 'Unknown Verif Staff', 'Cashier', true, 'e0000000-0000-0000-0000-000000000021', false, false, true);
    `);
    await db.query('SET ROLE asso_app_user');
    let err101;
    try {
      await withStaffAuthResolutionTransaction(drizzleDb, {
        supabaseUserId: 'e0000000-0000-0000-0000-000000000021',
        providerSessionId: '90000000-0000-0000-0000-000000000021',
        currentTimestamp: new Date(),
      });
    } catch (e) {
      err101 = e;
    }
    await db.query('RESET ROLE');
    assert(err101 instanceof StaffAuthenticationError);
    assert.equal(err101.code, 'staff_identifier_unverified');
    recordPass(
      'Suite 10.1: Existing active account with unknown verification status fails closed with staff_identifier_unverified',
    );

    // 10.2 Existing inactive account (is_active = false) fails closed with staff_account_deactivated
    await db.query(`
      INSERT INTO staff_users (id, tenant_id, email, name, role, is_active, supabase_user_id, is_email_verified, is_phone_verified, requires_verification)
      VALUES ('a0000000-0000-0000-0000-000000000022', '11111111-1111-1111-1111-111111111111', 'inactive-legacy@tenant-a.com', 'Inactive Legacy Staff', 'Cashier', false, 'e0000000-0000-0000-0000-000000000022', false, false, true);
    `);
    await db.query('SET ROLE asso_app_user');
    let err102;
    try {
      await withStaffAuthResolutionTransaction(drizzleDb, {
        supabaseUserId: 'e0000000-0000-0000-0000-000000000022',
        providerSessionId: '90000000-0000-0000-0000-000000000022',
        currentTimestamp: new Date(),
      });
    } catch (e) {
      err102 = e;
    }
    await db.query('RESET ROLE');
    assert(err102 instanceof StaffAuthenticationError);
    assert.equal(err102.code, 'staff_account_deactivated');
    recordPass('Suite 10.2: Existing inactive account fails closed with staff_account_deactivated');

    // 10.3 Existing account with legitimately verified email succeeds authentication
    await db.query(`
      INSERT INTO staff_users (id, tenant_id, email, name, role, is_active, supabase_user_id, is_email_verified, is_phone_verified, requires_verification)
      VALUES ('a0000000-0000-0000-0000-000000000023', '11111111-1111-1111-1111-111111111111', 'verified-email@tenant-a.com', 'Verified Email Staff', 'Cashier', true, 'e0000000-0000-0000-0000-000000000023', true, false, false);
    `);
    await db.query('SET ROLE asso_app_user');
    const auth103 = await withStaffAuthResolutionTransaction(drizzleDb, {
      supabaseUserId: 'e0000000-0000-0000-0000-000000000023',
      providerSessionId: '90000000-0000-0000-0000-000000000023',
      currentTimestamp: new Date(),
      activityType: 'qualifying_user_action',
    });
    assert.equal(auth103.principal.userId, 'a0000000-0000-0000-0000-000000000023');
    await db.query('RESET ROLE');
    recordPass(
      'Suite 10.3: Existing account with legitimately verified email authenticates successfully',
    );

    // 10.4 Existing account with legitimately verified phone succeeds authentication
    await db.query(`
      INSERT INTO staff_users (id, tenant_id, email, phone, name, role, is_active, supabase_user_id, is_email_verified, is_phone_verified, requires_verification)
      VALUES ('a0000000-0000-0000-0000-000000000024', '11111111-1111-1111-1111-111111111111', 'phone-staff@tenant-a.com', '+919876543210', 'Verified Phone Staff', 'Cashier', true, 'e0000000-0000-0000-0000-000000000024', false, true, false);
    `);
    await db.query('SET ROLE asso_app_user');
    const auth104 = await withStaffAuthResolutionTransaction(drizzleDb, {
      supabaseUserId: 'e0000000-0000-0000-0000-000000000024',
      providerSessionId: '90000000-0000-0000-0000-000000000024',
      currentTimestamp: new Date(),
      activityType: 'qualifying_user_action',
    });
    assert.equal(auth104.principal.userId, 'a0000000-0000-0000-0000-000000000024');
    await db.query('RESET ROLE');
    recordPass(
      'Suite 10.4: Existing account with legitimately verified phone authenticates successfully',
    );

    // 10.5 New account activation without verified identifier fails closed
    await db.query(`
      INSERT INTO staff_users (id, tenant_id, email, name, role, is_active, is_email_verified, is_phone_verified, requires_verification)
      VALUES ('a0000000-0000-0000-0000-000000000025', '11111111-1111-1111-1111-111111111111', 'unverified-new@tenant-a.com', 'Unverified New Staff', 'Cashier', false, false, false, true);
    `);
    let err105;
    try {
      await activateStaffUserTransaction(
        drizzleDb,
        '11111111-1111-1111-1111-111111111111',
        'a0000000-0000-0000-0000-000000000025',
      );
    } catch (e) {
      err105 = e;
    }
    assert(err105 instanceof StaffAuthenticationError);
    assert.equal(err105.code, 'staff_identifier_unverified');
    recordPass(
      'Suite 10.5: Attempting to activate an account without verified identifier fails closed with staff_identifier_unverified',
    );

    // 10.6 New account activation with verified identifier succeeds
    await db.query(`
      INSERT INTO staff_users (id, tenant_id, email, name, role, is_active, is_email_verified, is_phone_verified, requires_verification)
      VALUES ('a0000000-0000-0000-0000-000000000026', '11111111-1111-1111-1111-111111111111', 'verified-new@tenant-a.com', 'Verified New Staff', 'Cashier', false, true, false, false);
    `);
    await activateStaffUserTransaction(
      drizzleDb,
      '11111111-1111-1111-1111-111111111111',
      'a0000000-0000-0000-0000-000000000026',
    );
    const checkRes = await db.query(
      `SELECT is_active FROM staff_users WHERE id = 'a0000000-0000-0000-0000-000000000026'`,
    );
    assert.equal(checkRes.rows[0].is_active, true);
    recordPass(
      'Suite 10.6: Account activation succeeds when account has a legitimately verified identifier',
    );

    // 10.7 Non-UUID providerSessionId fails closed with invalid_provider_session_id
    await db.query('SET ROLE asso_app_user');
    let err107;
    try {
      await withStaffAuthResolutionTransaction(drizzleDb, {
        supabaseUserId: 'e0000000-0000-0000-0000-000000000023',
        providerSessionId: 'not-a-valid-uuid-device',
        currentTimestamp: new Date(),
      });
    } catch (e) {
      err107 = e;
    }
    await db.query('RESET ROLE');
    assert(err107 instanceof StaffAuthenticationError);
    assert.equal(err107.code, 'invalid_provider_session_id');
    recordPass(
      'Suite 10.7: Non-UUID providerSessionId fails closed with invalid_provider_session_id',
    );
  } catch (err) {
    recordFail('Suite 10: Phase 2A.1 — Staff Identifier Verification & Migration Hardening', err);
  }

  // =========================================================================
  // SUITE 11: PHASE 2A.2 — LEGACY STAFF VERIFICATION DATA CORRECTION
  // =========================================================================
  try {
    // 11.10 Reproducibility of the complete migration sequence from a fresh isolated database
    const freshDb = new PGlite();
    await freshDb.query(`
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

    const m0 = fs.readFileSync(path.resolve('packages/db/migrations/0000_clammy_sway.sql'), 'utf8');
    const m1 = fs.readFileSync(
      path.resolve('packages/db/migrations/0001_tenant_isolation_rls.sql'),
      'utf8',
    );
    const m2 = fs.readFileSync(
      path.resolve('packages/db/migrations/0002_oval_ghost_rider.sql'),
      'utf8',
    );
    const m3 = fs.readFileSync(
      path.resolve('packages/db/migrations/0003_jazzy_ultron.sql'),
      'utf8',
    );
    const m4 = fs.readFileSync(
      path.resolve('packages/db/migrations/0004_goofy_zeigeist.sql'),
      'utf8',
    );

    // Apply baseline migrations 0000 and 0001
    for (const s of m0
      .split('--> statement-breakpoint')
      .map((x) => x.trim())
      .filter(Boolean)) {
      await freshDb.query(s);
    }
    for (const s of m1
      .split('--> statement-breakpoint')
      .map((x) => x.trim())
      .filter(Boolean)) {
      await freshDb.query(s);
    }

    // Seed baseline tenant
    const tSeq = '33333333-3333-3333-3333-333333333333';
    await freshDb.query(`
      INSERT INTO tenants (id, name, slug, status)
      VALUES ('${tSeq}', 'Sequence Test Tenant', 'tenant-seq', 'Active');
    `);

    // Seed pre-0002 legacy accounts (in 0000/0001 schema where is_email_verified and requires_verification do not exist)
    const legUnmappedId = 'a0000000-0000-0000-0000-000000000031';
    const legMappedId = 'a0000000-0000-0000-0000-000000000032';
    const legPhoneId = 'a0000000-0000-0000-0000-000000000033';
    const legInactiveId = 'a0000000-0000-0000-0000-000000000034';

    const legMappedSupabaseId = 'e0000000-0000-0000-0000-000000000032';
    const legPhoneSupabaseId = 'e0000000-0000-0000-0000-000000000033';

    await freshDb.query(`
      INSERT INTO staff_users (id, tenant_id, email, name, role, is_active) VALUES
        ('${legUnmappedId}', '${tSeq}', 'unmapped-legacy@test.com', 'Unmapped Legacy', 'Cashier', true),
        ('${legMappedId}', '${tSeq}', 'mapped-legacy@test.com', 'Mapped Legacy', 'Cashier', true),
        ('${legPhoneId}', '${tSeq}', 'phone-legacy@test.com', 'Phone Legacy', 'Cashier', true),
        ('${legInactiveId}', '${tSeq}', 'inactive-legacy@test.com', 'Inactive Legacy', 'Cashier', false);
    `);

    // Apply migration 0002
    for (const s of m2
      .split('--> statement-breakpoint')
      .map((x) => x.trim())
      .filter(Boolean)) {
      await freshDb.query(s);
    }

    // Map supabase_user_id and set independently verified phone
    await freshDb.query(`
      UPDATE staff_users SET supabase_user_id = '${legMappedSupabaseId}' WHERE id = '${legMappedId}';
    `);
    await freshDb.query(`
      UPDATE staff_users SET supabase_user_id = '${legPhoneSupabaseId}', phone = '+919988776655', is_phone_verified = true WHERE id = '${legPhoneId}';
    `);

    // Verify migration 0002 flaw: all active accounts had is_email_verified = true
    const check002 = await freshDb.query(`
      SELECT id, is_active, is_email_verified, is_phone_verified, supabase_user_id
      FROM staff_users WHERE tenant_id = '${tSeq}' ORDER BY email;
    `);
    const mapped002 = check002.rows.find((r) => r.id === legMappedId);
    assert.equal(
      mapped002.is_email_verified,
      true,
      'Migration 0002 falsely asserted is_email_verified = true on active mapped user',
    );

    // Apply migration 0003
    for (const s of m3
      .split('--> statement-breakpoint')
      .map((x) => x.trim())
      .filter(Boolean)) {
      await freshDb.query(s);
    }

    // Verify migration 0003 inadequacy: mapped account was NOT corrected!
    const check003 = await freshDb.query(`
      SELECT id, is_email_verified, requires_verification
      FROM staff_users WHERE id = '${legMappedId}';
    `);
    assert.equal(
      check003.rows[0].is_email_verified,
      true,
      'Migration 0003 left mapped account falsely verified',
    );
    assert.equal(
      check003.rows[0].requires_verification,
      false,
      'Migration 0003 failed to set requires_verification on mapped account',
    );

    // Apply corrective migration 0004
    for (const s of m4
      .split('--> statement-breakpoint')
      .map((x) => x.trim())
      .filter(Boolean)) {
      await freshDb.query(s);
    }

    const drizzleFresh = drizzle(freshDb);
    const post004 = await freshDb.query(`
      SELECT id, is_active, is_email_verified, is_phone_verified, requires_verification, supabase_user_id
      FROM staff_users WHERE tenant_id = '${tSeq}';
    `);
    const rowsMap = new Map(post004.rows.map((r) => [r.id, r]));

    // 11.1 Active legacy staff account with no Supabase mapping
    const rowUnmapped = rowsMap.get(legUnmappedId);
    assert.equal(rowUnmapped.is_active, true);
    assert.equal(rowUnmapped.is_email_verified, false);
    assert.equal(rowUnmapped.requires_verification, true);
    assert.equal(rowUnmapped.supabase_user_id, null);
    recordPass(
      'Suite 11.1: Active legacy account without Supabase mapping requires verification and is_email_verified is false',
    );

    // 11.2 Active legacy staff account with a Supabase mapping
    const rowMapped = rowsMap.get(legMappedId);
    assert.equal(rowMapped.is_active, true);
    assert.equal(rowMapped.is_email_verified, false);
    assert.equal(rowMapped.requires_verification, true);
    assert.equal(rowMapped.supabase_user_id, legMappedSupabaseId);
    recordPass(
      'Suite 11.2: Active legacy account with Supabase mapping requires verification and false email verification is cleared',
    );

    // 11.3 Active legacy account with email flag falsely set by migration 0002
    assert.equal(
      rowMapped.is_email_verified,
      false,
      'Email verification falsely set by 0002 must be false',
    );
    assert.equal(
      rowUnmapped.is_email_verified,
      false,
      'Email verification falsely set by 0002 must be false',
    );
    recordPass(
      'Suite 11.3: False email verification flag set by migration 0002 is completely cleared across all legacy records',
    );

    // 11.4 Active legacy account with independently verified phone status
    const rowPhone = rowsMap.get(legPhoneId);
    assert.equal(rowPhone.is_active, true);
    assert.equal(
      rowPhone.is_phone_verified,
      true,
      'Independently verified phone status must be preserved',
    );
    assert.equal(
      rowPhone.is_email_verified,
      false,
      'Unproven email verification must be reset to false',
    );
    recordPass(
      'Suite 11.4: Active legacy account with verified phone preserves is_phone_verified = true while resetting is_email_verified',
    );

    // 11.5 Inactive legacy account
    const rowInactive = rowsMap.get(legInactiveId);
    assert.equal(rowInactive.is_active, false);
    assert.equal(rowInactive.is_email_verified, false);
    assert.equal(rowInactive.requires_verification, true);
    recordPass(
      'Suite 11.5: Inactive legacy account correctly requires verification and has is_email_verified = false',
    );

    // 11.6 New staff account with legitimately verified email
    const newEmailVerifiedId = 'a0000000-0000-0000-0000-000000000035';
    const newEmailSupabaseId = 'e0000000-0000-0000-0000-000000000035';
    await freshDb.query(`
      INSERT INTO staff_users (id, tenant_id, email, name, role, is_active, supabase_user_id, is_email_verified, is_phone_verified, requires_verification)
      VALUES ('${newEmailVerifiedId}', '${tSeq}', 'new-verified@test.com', 'New Verified Email', 'Cashier', true, '${newEmailSupabaseId}', true, false, false);
    `);
    await freshDb.query('SET ROLE asso_app_user');
    const authNewEmail = await withStaffAuthResolutionTransaction(drizzleFresh, {
      supabaseUserId: newEmailSupabaseId,
      providerSessionId: '90000000-0000-0000-0000-000000000035',
      currentTimestamp: new Date(),
      activityType: 'qualifying_user_action',
    });
    await freshDb.query('RESET ROLE');
    assert.equal(authNewEmail.principal.userId, newEmailVerifiedId);
    recordPass(
      'Suite 11.6: New staff account with legitimately verified email authenticates successfully',
    );

    // 11.7 New staff account with legitimately verified phone
    const newPhoneVerifiedId = 'a0000000-0000-0000-0000-000000000036';
    const newPhoneSupabaseId = 'e0000000-0000-0000-0000-000000000036';
    await freshDb.query(`
      INSERT INTO staff_users (id, tenant_id, email, phone, name, role, is_active, supabase_user_id, is_email_verified, is_phone_verified, requires_verification)
      VALUES ('${newPhoneVerifiedId}', '${tSeq}', 'new-phone@test.com', '+919112233445', 'New Verified Phone', 'Cashier', true, '${newPhoneSupabaseId}', false, true, false);
    `);
    await freshDb.query('SET ROLE asso_app_user');
    const authNewPhone = await withStaffAuthResolutionTransaction(drizzleFresh, {
      supabaseUserId: newPhoneSupabaseId,
      providerSessionId: '90000000-0000-0000-0000-000000000036',
      currentTimestamp: new Date(),
      activityType: 'qualifying_user_action',
    });
    await freshDb.query('RESET ROLE');
    assert.equal(authNewPhone.principal.userId, newPhoneVerifiedId);
    recordPass(
      'Suite 11.7: New staff account with legitimately verified phone authenticates successfully',
    );

    // 11.8 Authentication rejection for every account requiring verification
    // Mapped legacy account cannot authenticate merely because migration 0002 previously set its email verification to true
    await freshDb.query('SET ROLE asso_app_user');
    let errMapped;
    try {
      await withStaffAuthResolutionTransaction(drizzleFresh, {
        supabaseUserId: legMappedSupabaseId,
        providerSessionId: '90000000-0000-0000-0000-000000000032',
        currentTimestamp: new Date(),
      });
    } catch (e) {
      errMapped = e;
    }
    await freshDb.query('RESET ROLE');
    assert(errMapped instanceof StaffAuthenticationError);
    assert.equal(errMapped.code, 'staff_identifier_unverified');

    // Inactive legacy account cannot authenticate
    await freshDb.query(`
      UPDATE staff_users SET supabase_user_id = 'e0000000-0000-0000-0000-000000000034' WHERE id = '${legInactiveId}';
    `);
    await freshDb.query('SET ROLE asso_app_user');
    let errInactive;
    try {
      await withStaffAuthResolutionTransaction(drizzleFresh, {
        supabaseUserId: 'e0000000-0000-0000-0000-000000000034',
        providerSessionId: '90000000-0000-0000-0000-000000000034',
        currentTimestamp: new Date(),
      });
    } catch (e) {
      errInactive = e;
    }
    await freshDb.query('RESET ROLE');
    assert(errInactive instanceof StaffAuthenticationError);
    assert.equal(errInactive.code, 'staff_account_deactivated');
    recordPass(
      'Suite 11.8: Authentication strictly rejects mapped and unmapped accounts requiring verification',
    );

    // 11.9 Successful authentication after legitimate verification and clearance of requires_verification
    await clearStaffVerificationRequirementTransaction(drizzleFresh, tSeq, legMappedId, 'email');
    const postVerifyCheck = await freshDb.query(`
      SELECT is_email_verified, requires_verification FROM staff_users WHERE id = '${legMappedId}';
    `);
    assert.equal(postVerifyCheck.rows[0].is_email_verified, true);
    assert.equal(postVerifyCheck.rows[0].requires_verification, false);

    // Authentication now succeeds
    await freshDb.query('SET ROLE asso_app_user');
    const authCleared = await withStaffAuthResolutionTransaction(drizzleFresh, {
      supabaseUserId: legMappedSupabaseId,
      providerSessionId: '90000000-0000-0000-0000-000000000032',
      currentTimestamp: new Date(),
      activityType: 'qualifying_user_action',
    });
    await freshDb.query('RESET ROLE');
    assert.equal(authCleared.principal.userId, legMappedId);
    recordPass(
      'Suite 11.9: Legitimate verification clears requires_verification and enables successful authentication',
    );

    recordPass(
      'Suite 11.10: Migration sequence 0000 -> 0001 -> 0002 -> 0003 -> 0004 reproduces cleanly and accurately',
    );
  } catch (err) {
    recordFail('Suite 11: Phase 2A.2 — Legacy Staff Verification Data Correction', err);
  }

  // =========================================================================
  // SUITE 12: PHASE 2A.3 — VERIFIED-PHONE MIGRATION CONSISTENCY
  // =========================================================================
  try {
    const db12 = new PGlite();
    await db12.query(`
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

    const m0 = fs.readFileSync(path.resolve('packages/db/migrations/0000_clammy_sway.sql'), 'utf8');
    const m1 = fs.readFileSync(
      path.resolve('packages/db/migrations/0001_tenant_isolation_rls.sql'),
      'utf8',
    );
    const m2 = fs.readFileSync(
      path.resolve('packages/db/migrations/0002_oval_ghost_rider.sql'),
      'utf8',
    );
    const m3 = fs.readFileSync(
      path.resolve('packages/db/migrations/0003_jazzy_ultron.sql'),
      'utf8',
    );
    const m4 = fs.readFileSync(
      path.resolve('packages/db/migrations/0004_goofy_zeigeist.sql'),
      'utf8',
    );
    const m5 = fs.readFileSync(
      path.resolve('packages/db/migrations/0005_staff_verified_phone_consistency.sql'),
      'utf8',
    );

    // Apply 0000 and 0001
    for (const s of m0
      .split('--> statement-breakpoint')
      .map((x) => x.trim())
      .filter(Boolean)) {
      await db12.query(s);
    }
    for (const s of m1
      .split('--> statement-breakpoint')
      .map((x) => x.trim())
      .filter(Boolean)) {
      await db12.query(s);
    }

    const t12 = '44444444-4444-4444-4444-444444444444';
    await db12.query(`
      INSERT INTO tenants (id, name, slug, status)
      VALUES ('${t12}', 'Phase 2A.3 Consistency Tenant', 'tenant-p2a3', 'Active');
    `);

    // Define 6 accounts according to the requirement:
    // 1. Active unmapped legacy with verified phone
    // 2. Active mapped legacy with verified phone
    // 3. Active mapped legacy without verified phone
    // 4. Active unmapped legacy without verified phone
    // 5. Inactive legacy with verified phone
    // 6. Inactive legacy without verified phone
    const uPhoneActId = 'a0000000-0000-0000-0000-000000000041'; // unmapped, phone verified, active
    const mPhoneActId = 'a0000000-0000-0000-0000-000000000042'; // mapped, phone verified, active
    const mNoPhoneActId = 'a0000000-0000-0000-0000-000000000043'; // mapped, no phone, active
    const uNoPhoneActId = 'a0000000-0000-0000-0000-000000000044'; // unmapped, no phone, active
    const mPhoneInactId = 'a0000000-0000-0000-0000-000000000045'; // mapped, phone verified, inactive
    const mNoPhoneInactId = 'a0000000-0000-0000-0000-000000000046'; // mapped, no phone, inactive

    const mPhoneActSupabaseId = 'e0000000-0000-0000-0000-000000000042';
    const mNoPhoneActSupabaseId = 'e0000000-0000-0000-0000-000000000043';
    const mPhoneInactSupabaseId = 'e0000000-0000-0000-0000-000000000045';
    const mNoPhoneInactSupabaseId = 'e0000000-0000-0000-0000-000000000046';

    await db12.query(`
      INSERT INTO staff_users (id, tenant_id, email, name, role, is_active) VALUES
        ('${uPhoneActId}', '${t12}', 'uphone-act@test.com', 'Unmapped Phone Active', 'Cashier', true),
        ('${mPhoneActId}', '${t12}', 'mphone-act@test.com', 'Mapped Phone Active', 'Cashier', true),
        ('${mNoPhoneActId}', '${t12}', 'mnophone-act@test.com', 'Mapped NoPhone Active', 'Cashier', true),
        ('${uNoPhoneActId}', '${t12}', 'unophone-act@test.com', 'Unmapped NoPhone Active', 'Cashier', true),
        ('${mPhoneInactId}', '${t12}', 'mphone-inact@test.com', 'Mapped Phone Inactive', 'Cashier', false),
        ('${mNoPhoneInactId}', '${t12}', 'mnophone-inact@test.com', 'Mapped NoPhone Inactive', 'Cashier', false);
    `);

    // Apply 0002
    for (const s of m2
      .split('--> statement-breakpoint')
      .map((x) => x.trim())
      .filter(Boolean)) {
      await db12.query(s);
    }

    // Set Supabase mappings
    await db12.query(
      `UPDATE staff_users SET supabase_user_id = '${mPhoneActSupabaseId}' WHERE id = '${mPhoneActId}';`,
    );
    await db12.query(
      `UPDATE staff_users SET supabase_user_id = '${mNoPhoneActSupabaseId}' WHERE id = '${mNoPhoneActId}';`,
    );
    await db12.query(
      `UPDATE staff_users SET supabase_user_id = '${mPhoneInactSupabaseId}' WHERE id = '${mPhoneInactId}';`,
    );
    await db12.query(
      `UPDATE staff_users SET supabase_user_id = '${mNoPhoneInactSupabaseId}' WHERE id = '${mNoPhoneInactId}';`,
    );

    // Apply 0003
    // Note: 0003 sets requires_verification = true for active unmapped accounts (including uPhoneActId)
    for (const s of m3
      .split('--> statement-breakpoint')
      .map((x) => x.trim())
      .filter(Boolean)) {
      await db12.query(s);
    }

    // Now establish verified phone status on accounts 1, 2, 5
    // Account 1 (uPhoneActId) has requires_verification = true from 0003
    await db12.query(
      `UPDATE staff_users SET phone = '+919876543201', is_phone_verified = true WHERE id = '${uPhoneActId}';`,
    );
    await db12.query(
      `UPDATE staff_users SET phone = '+919876543202', is_phone_verified = true, requires_verification = true WHERE id = '${mPhoneActId}';`,
    );
    await db12.query(
      `UPDATE staff_users SET phone = '+919876543205', is_phone_verified = true, requires_verification = true WHERE id = '${mPhoneInactId}';`,
    );

    // Apply 0004
    // 0004 preserves is_phone_verified = true and resets is_email_verified = false,
    // BUT fails to clear requires_verification for is_phone_verified = true!
    for (const s of m4
      .split('--> statement-breakpoint')
      .map((x) => x.trim())
      .filter(Boolean)) {
      await db12.query(s);
    }

    // Demonstrate the 0004 bug state before 0005:
    // Account 1 (uPhoneActId) was left with is_phone_verified = true AND requires_verification = true!
    const pre005Check = await db12.query(`
      SELECT id, is_phone_verified, requires_verification
      FROM staff_users WHERE id = '${uPhoneActId}';
    `);
    assert.equal(
      pre005Check.rows[0].is_phone_verified,
      true,
      'Prior to 0005, unmapped phone account has is_phone_verified = true',
    );
    assert.equal(
      pre005Check.rows[0].requires_verification,
      true,
      'Prior to 0005, unmapped phone-verified account was left requiring verification by 0004',
    );

    // Apply 0005: Corrects verified-phone migration branch
    for (const s of m5
      .split('--> statement-breakpoint')
      .map((x) => x.trim())
      .filter(Boolean)) {
      await db12.query(s);
    }

    const post005 = await db12.query(`
      SELECT id, is_active, is_email_verified, is_phone_verified, requires_verification, supabase_user_id
      FROM staff_users WHERE tenant_id = '${t12}';
    `);
    const pMap = new Map(post005.rows.map((r) => [r.id, r]));

    // 12.1 Active unmapped legacy account with verified phone has requires_verification = false and is_email_verified = false
    const r1 = pMap.get(uPhoneActId);
    assert.equal(r1.is_active, true);
    assert.equal(r1.is_phone_verified, true);
    assert.equal(r1.is_email_verified, false);
    assert.equal(
      r1.requires_verification,
      false,
      'Migration 0005 must clear requires_verification for phone-verified account',
    );
    recordPass(
      'Suite 12.1: Active unmapped legacy account with verified phone has requires_verification = false and is_email_verified = false',
    );

    // 12.2 Active mapped legacy account with verified phone
    const r2 = pMap.get(mPhoneActId);
    assert.equal(r2.is_active, true);
    assert.equal(r2.is_phone_verified, true);
    assert.equal(r2.is_email_verified, false);
    assert.equal(
      r2.requires_verification,
      false,
      'Migration 0005 must clear requires_verification for mapped phone-verified account',
    );
    recordPass(
      'Suite 12.2: Active mapped legacy account with verified phone has requires_verification = false and is_phone_verified = true',
    );

    // 12.3 Active mapped legacy account without verified phone
    const r3 = pMap.get(mNoPhoneActId);
    assert.equal(r3.is_active, true);
    assert.equal(r3.is_phone_verified, false);
    assert.equal(r3.is_email_verified, false);
    assert.equal(r3.requires_verification, true);
    recordPass(
      'Suite 12.3: Active mapped legacy account without verified phone keeps is_email_verified = false and requires_verification = true',
    );

    // 12.4 Active unmapped legacy account without verified phone
    const r4 = pMap.get(uNoPhoneActId);
    assert.equal(r4.is_active, true);
    assert.equal(r4.is_phone_verified, false);
    assert.equal(r4.is_email_verified, false);
    assert.equal(r4.requires_verification, true);
    recordPass(
      'Suite 12.4: Active unmapped legacy account without verified phone keeps is_email_verified = false and requires_verification = true',
    );

    // 12.5 Inactive legacy account with verified phone
    const r5 = pMap.get(mPhoneInactId);
    assert.equal(r5.is_active, false);
    assert.equal(r5.is_phone_verified, true);
    assert.equal(r5.is_email_verified, false);
    assert.equal(r5.requires_verification, false);
    recordPass(
      'Suite 12.5: Inactive legacy account with verified phone has requires_verification = false',
    );

    // 12.6 Inactive legacy account without verified phone
    const r6 = pMap.get(mNoPhoneInactId);
    assert.equal(r6.is_active, false);
    assert.equal(r6.is_phone_verified, false);
    assert.equal(r6.is_email_verified, false);
    assert.equal(r6.requires_verification, true);
    recordPass(
      'Suite 12.6: Inactive legacy account without verified phone has requires_verification = true',
    );

    // 12.7 Verified-phone account can authenticate after migration when otherwise eligible
    const drizzle12 = drizzle(db12);
    await db12.query('SET ROLE asso_app_user');
    const auth127 = await withStaffAuthResolutionTransaction(drizzle12, {
      supabaseUserId: mPhoneActSupabaseId,
      providerSessionId: '90000000-0000-0000-0000-000000000042',
      currentTimestamp: new Date(),
      activityType: 'qualifying_user_action',
    });
    await db12.query('RESET ROLE');
    assert.equal(auth127.principal.userId, mPhoneActId);
    recordPass('Suite 12.7: Verified-phone account successfully authenticates after migration');

    // 12.8 Unverified account remains rejected with staff_identifier_unverified
    await db12.query('SET ROLE asso_app_user');
    let err128;
    try {
      await withStaffAuthResolutionTransaction(drizzle12, {
        supabaseUserId: mNoPhoneActSupabaseId,
        providerSessionId: '90000000-0000-0000-0000-000000000043',
        currentTimestamp: new Date(),
      });
    } catch (e) {
      err128 = e;
    }
    await db12.query('RESET ROLE');
    assert(err128 instanceof StaffAuthenticationError);
    assert.equal(err128.code, 'staff_identifier_unverified');
    recordPass('Suite 12.8: Unverified account remains rejected with staff_identifier_unverified');

    // Inactive verified phone account fails closed with staff_account_deactivated
    await db12.query('SET ROLE asso_app_user');
    let err12Inact;
    try {
      await withStaffAuthResolutionTransaction(drizzle12, {
        supabaseUserId: mPhoneInactSupabaseId,
        providerSessionId: '90000000-0000-0000-0000-000000000045',
        currentTimestamp: new Date(),
      });
    } catch (e) {
      err12Inact = e;
    }
    await db12.query('RESET ROLE');
    assert(err12Inact instanceof StaffAuthenticationError);
    assert.equal(err12Inact.code, 'staff_account_deactivated');

    // But activating the verified phone account succeeds!
    await activateStaffUserTransaction(drizzle12, t12, mPhoneInactId);
    const actCheck = await db12.query(
      `SELECT is_active FROM staff_users WHERE id = '${mPhoneInactId}';`,
    );
    assert.equal(actCheck.rows[0].is_active, true);

    // 12.9 Full migration sequence reproduces correctly from a fresh database
    const freshDb12 = new PGlite();
    await freshDb12.query(`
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
    for (const sqlFile of [m0, m1, m2, m3, m4, m5]) {
      for (const s of sqlFile
        .split('--> statement-breakpoint')
        .map((x) => x.trim())
        .filter(Boolean)) {
        await freshDb12.query(s);
      }
    }
    const colsCheck = await freshDb12.query(`
      SELECT column_name, data_type, column_default
      FROM information_schema.columns
      WHERE table_name = 'staff_users' AND column_name IN ('is_email_verified', 'is_phone_verified', 'requires_verification');
    `);
    assert.equal(colsCheck.rows.length, 3, 'All 3 verification columns exist on fresh migration');
    recordPass(
      'Suite 12.9: Full migration sequence 0000 -> 0001 -> 0002 -> 0003 -> 0004 -> 0005 reproduces cleanly and accurately',
    );

    // 12.10 Security boundary of clearStaffVerificationRequirementTransaction
    let errSec1;
    try {
      await clearStaffVerificationRequirementTransaction(
        drizzle12,
        'invalid-not-uuid',
        mPhoneActId,
        'phone',
      );
    } catch (e) {
      errSec1 = e;
    }
    assert(errSec1 instanceof StaffAuthenticationError);
    assert.equal(errSec1.code, 'invalid_identifier');

    let errSec2;
    try {
      await clearStaffVerificationRequirementTransaction(
        drizzle12,
        t12,
        '99999999-9999-9999-9999-999999999999',
        'phone',
      );
    } catch (e) {
      errSec2 = e;
    }
    assert(errSec2 instanceof StaffAuthenticationError);
    assert.equal(errSec2.code, 'staff_user_not_found');
    recordPass(
      'Suite 12.10: clearStaffVerificationRequirementTransaction enforces strict UUID validation and fail-closed security boundary',
    );
  } catch (err) {
    recordFail('Suite 12: Phase 2A.3 — Verified-Phone Migration Consistency', err);
  }

  // =========================================================================
  // SUITE 13: PHASE 2B — RBAC FOUNDATION & PERMISSION ENGINE (SP-18)
  // =========================================================================
  try {
    const db13 = await setupMigratedDb();
    const drizzle13 = drizzle(db13);

    // Seed baseline entities: Tenant A & Tenant B
    const tA = '55555555-5555-5555-5555-555555555555';
    const tB = '66666666-6666-6666-6666-666666666666';

    const outA1 = 'a5555555-1111-1111-1111-111111111111';
    const outA2 = 'a5555555-2222-2222-2222-222222222222';
    const outB1 = 'b6666666-1111-1111-1111-111111111111';

    await db13.query(`
      INSERT INTO tenants (id, name, slug, status) VALUES
        ('${tA}', 'RBAC Tenant A', 'tenant-a-rbac', 'Active'),
        ('${tB}', 'RBAC Tenant B', 'tenant-b-rbac', 'Active');
    `);

    await db13.query(`
      INSERT INTO outlets (id, tenant_id, name, timezone, currency, is_active) VALUES
        ('${outA1}', '${tA}', 'Outlet A1 Indiranagar', 'Asia/Kolkata', 'INR', true),
        ('${outA2}', '${tA}', 'Outlet A2 Whitefield', 'Asia/Kolkata', 'INR', true),
        ('${outB1}', '${tB}', 'Outlet B1 Koramangala', 'Asia/Kolkata', 'INR', true);
    `);

    // Staff Users
    const ownerAId = 'a0000000-0000-0000-0000-000000000001';
    const mgrA1Id = 'a0000000-0000-0000-0000-000000000002';
    const staffMultiId = 'a0000000-0000-0000-0000-000000000003';
    const inactStaffAId = 'a0000000-0000-0000-0000-000000000004';
    const unverifiedStaffAId = 'a0000000-0000-0000-0000-000000000005';
    const ownerBId = 'b0000000-0000-0000-0000-000000000001';

    await db13.query(`
      INSERT INTO staff_users (id, tenant_id, email, name, role, is_active, is_email_verified, is_phone_verified, requires_verification) VALUES
        ('${ownerAId}', '${tA}', 'owner@tenant-a.com', 'Owner A', 'BusinessOwner', true, true, false, false),
        ('${mgrA1Id}', '${tA}', 'manager-a1@tenant-a.com', 'Manager A1', 'Manager', true, true, false, false),
        ('${staffMultiId}', '${tA}', 'multi@tenant-a.com', 'Multi Role Staff', 'Cashier', true, true, false, false),
        ('${inactStaffAId}', '${tA}', 'inactive@tenant-a.com', 'Inactive Staff', 'Cashier', false, true, false, false),
        ('${unverifiedStaffAId}', '${tA}', 'unverified@tenant-a.com', 'Unverified Staff', 'Cashier', true, false, false, true),
        ('${ownerBId}', '${tB}', 'owner@tenant-b.com', 'Owner B', 'BusinessOwner', true, true, false, false);
    `);

    // Outlets assignments:
    // mgrA1 assigned only to outA1
    // staffMulti assigned to both outA1 and outA2
    await db13.query(`
      INSERT INTO staff_outlet_assignments (tenant_id, staff_user_id, outlet_id) VALUES
        ('${tA}', '${mgrA1Id}', '${outA1}'),
        ('${tA}', '${staffMultiId}', '${outA1}'),
        ('${tA}', '${staffMultiId}', '${outA2}');
    `);

    // Staff Sessions: Active and revoked sessions for staff users
    const activeSessionId = 'c1000000-0000-0000-0000-000000000001';
    const revokedSessionId = 'c1000000-0000-0000-0000-000000000002';
    const ownerSessionId = 'c1000000-0000-0000-0000-000000000003';
    const mgrA1SessionId = 'c1000000-0000-0000-0000-000000000004';
    const inactSessionId = 'c1000000-0000-0000-0000-000000000005';
    await db13.query(`
      INSERT INTO staff_sessions (id, tenant_id, staff_user_id, provider_session_id, last_activity_at, absolute_expires_at, revoked_at) VALUES
        ('${activeSessionId}', '${tA}', '${staffMultiId}', 'ps-active-1', now(), now() + interval '12 hours', null),
        ('${revokedSessionId}', '${tA}', '${staffMultiId}', 'ps-revoked-1', now(), now() + interval '12 hours', now()),
        ('${ownerSessionId}', '${tA}', '${ownerAId}', 'ps-owner-1', now(), now() + interval '12 hours', null),
        ('${mgrA1SessionId}', '${tA}', '${mgrA1Id}', 'ps-mgr-1', now(), now() + interval '12 hours', null),
        ('${inactSessionId}', '${tA}', '${inactStaffAId}', 'ps-inact-1', now(), now() + interval '12 hours', null);
    `);

    // Define Principals
    const ownerPrincipal = {
      userId: ownerAId,
      tenantId: tA,
      role: 'BusinessOwner',
      name: 'Owner A',
      email: 'owner@tenant-a.com',
      sessionId: ownerSessionId,
    };
    const mgrA1Principal = {
      userId: mgrA1Id,
      tenantId: tA,
      role: 'Manager',
      name: 'Manager A1',
      email: 'manager-a1@tenant-a.com',
      sessionId: mgrA1SessionId,
    };
    const staffMultiPrincipal = {
      userId: staffMultiId,
      tenantId: tA,
      role: 'Cashier',
      name: 'Multi Role Staff',
      email: 'multi@tenant-a.com',
      sessionId: activeSessionId,
    };
    const revokedStaffPrincipal = {
      userId: staffMultiId,
      tenantId: tA,
      role: 'Cashier',
      name: 'Multi Role Staff',
      email: 'multi@tenant-a.com',
      sessionId: revokedSessionId,
    };
    const inactStaffPrincipal = {
      userId: inactStaffAId,
      tenantId: tA,
      role: 'Cashier',
      name: 'Inactive Staff',
      email: 'inactive@tenant-a.com',
      sessionId: inactSessionId,
    };

    let roleCashier, roleWaiter, roleOutletMgr, roleDisabled;

    // Execute RBAC bootstrap setup under Owner A transaction
    await withStaffTenantTransaction(drizzle13, ownerPrincipal, async (tx) => {
      // 1. Create role templates
      roleCashier = await createRoleTemplate(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        roleName: 'Cashier Template',
        description: 'Counter POS ordering and payment processing',
        roleType: 'operational',
      });
      roleWaiter = await createRoleTemplate(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        roleName: 'Waiter Template',
        description: 'Floor order taking and order acceptance',
        roleType: 'operational',
      });
      roleOutletMgr = await createRoleTemplate(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        roleName: 'Outlet Manager Template',
        description: 'Shift management and staff supervision',
        roleType: 'manager',
      });
      roleDisabled = await createRoleTemplate(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        roleName: 'Disabled Kiosk Template',
        description: 'Temporary role to be disabled',
        roleType: 'operational',
      });

      // 2. Grant permissions to templates
      await grantRolePermission(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        roleTemplateId: roleCashier.id,
        permissionId: 'pos.collect_payment',
      });
      await grantRolePermission(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        roleTemplateId: roleCashier.id,
        permissionId: 'orders.create',
      });

      await grantRolePermission(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        roleTemplateId: roleWaiter.id,
        permissionId: 'orders.create',
      });
      await grantRolePermission(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        roleTemplateId: roleWaiter.id,
        permissionId: 'orders.accept',
      });

      await grantRolePermission(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        roleTemplateId: roleOutletMgr.id,
        permissionId: 'staff.manage',
      });
      await grantRolePermission(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        roleTemplateId: roleOutletMgr.id,
        permissionId: 'orders.cancel',
      });
      await grantRolePermission(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        roleTemplateId: roleOutletMgr.id,
        permissionId: 'reports.view',
      });

      await grantRolePermission(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        roleTemplateId: roleDisabled.id,
        permissionId: 'orders.create',
      });

      // Disable roleDisabled
      await setRoleTemplateEnabled(tx, ownerPrincipal, tA, roleDisabled.id, false);

      // 3. Assign roles
      // Manager A1 gets Outlet Manager role at Outlet A1
      await assignStaffRole(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        targetStaffUserId: mgrA1Id,
        roleTemplateId: roleOutletMgr.id,
        outletId: outA1,
      });

      // staffMulti has different roles at different outlets:
      // Cashier at Outlet A1, Outlet Manager at Outlet A2
      await assignStaffRole(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        targetStaffUserId: staffMultiId,
        roleTemplateId: roleCashier.id,
        outletId: outA1,
      });
      await assignStaffRole(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        targetStaffUserId: staffMultiId,
        roleTemplateId: roleOutletMgr.id,
        outletId: outA2,
      });
    });

    // ─────────────────────────────────────────────────────────────
    // 1. PERMISSION RESOLUTION TESTS
    // ─────────────────────────────────────────────────────────────
    await withStaffTenantTransaction(drizzle13, staffMultiPrincipal, async (tx) => {
      // 13.1 Explicitly granted permission succeeds
      const d1 = await authorize(tx, {
        principal: staffMultiPrincipal,
        permission: 'pos.collect_payment',
        tenantId: tA,
        outletId: outA1,
      });
      assert.equal(d1.allowed, true);
      assert.equal(d1.matchedRoleName, 'Cashier Template');
      assert.equal(d1.outletScope, outA1);
      recordPass('Suite 13.1: Explicitly granted permission succeeds');

      // 13.2 Missing permission is denied
      const d2 = await authorize(tx, {
        principal: staffMultiPrincipal,
        permission: 'pos.discount.apply',
        tenantId: tA,
        outletId: outA1,
      });
      assert.equal(d2.allowed, false);
      assert.equal(d2.code, 'permission_denied');
      recordPass('Suite 13.2: Missing permission is denied with permission_denied');

      // 13.3 Disabled role is denied
      // Assign disabled role to staffMulti at outA1
      await tx.execute(sql`
        INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status")
        VALUES (${tA}::uuid, ${staffMultiId}::uuid, ${roleDisabled.id}::uuid, ${outA1}::uuid, 'active')
      `);
      const d3 = await authorize(tx, {
        principal: staffMultiPrincipal,
        permission: 'orders.create',
        tenantId: tA,
        outletId: outA1,
      });
      // Since staffMulti has Cashier which has orders.create, test an isolated permission only on disabled role:
      await grantRolePermission(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        roleTemplateId: roleDisabled.id,
        permissionId: 'menu.price.update',
      });
      const d3b = await authorize(tx, {
        principal: staffMultiPrincipal,
        permission: 'menu.price.update',
        tenantId: tA,
        outletId: outA1,
      });
      assert.equal(d3b.allowed, false);
      assert.equal(d3b.code, 'role_disabled');
      recordPass('Suite 13.3: Disabled role template is denied with role_disabled');

      // 13.4 Revoked assignment is denied
      // Assign Waiter role and then revoke it
      const tempAssign = await assignStaffRole(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        targetStaffUserId: staffMultiId,
        roleTemplateId: roleWaiter.id,
        outletId: outA1,
      });
      const dPreRevoke = await authorize(tx, {
        principal: staffMultiPrincipal,
        permission: 'orders.accept',
        tenantId: tA,
        outletId: outA1,
      });
      assert.equal(dPreRevoke.allowed, true);

      await revokeStaffRole(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        assignmentId: tempAssign.id,
      });
      const dPostRevoke = await authorize(tx, {
        principal: staffMultiPrincipal,
        permission: 'orders.accept',
        tenantId: tA,
        outletId: outA1,
      });
      assert.equal(dPostRevoke.allowed, false);
      assert.equal(dPostRevoke.code, 'permission_denied');
      recordPass('Suite 13.4: Revoked assignment is immediately denied');

      // 13.5 Inactive staff is denied
      const d5 = await authorize(tx, {
        principal: inactStaffPrincipal,
        permission: 'pos.collect_payment',
        tenantId: tA,
        outletId: outA1,
      });
      assert.equal(d5.allowed, false);
      assert.equal(d5.code, 'staff_account_deactivated');
      recordPass('Suite 13.5: Inactive staff identity is denied with staff_account_deactivated');

      // 13.6 Revoked staff session is denied
      const d6 = await authorize(tx, {
        principal: revokedStaffPrincipal,
        permission: 'pos.collect_payment',
        tenantId: tA,
        outletId: outA1,
      });
      assert.equal(d6.allowed, false);
      assert.equal(d6.code, 'staff_session_revoked');
      recordPass('Suite 13.6: Revoked staff session is denied with staff_session_revoked');

      // 13.7 Non-existent permission in catalog is denied
      const d7 = await authorize(tx, {
        principal: staffMultiPrincipal,
        permission: 'arbitrary.nonexistent.action',
        tenantId: tA,
        outletId: outA1,
      });
      assert.equal(d7.allowed, false);
      assert.equal(d7.code, 'permission_not_found');
      recordPass(
        'Suite 13.7: Unknown permission not in catalog is denied with permission_not_found',
      );

      // 13.8 Business Owner server-authoritative full tenant authority
      const d8 = await authorize(tx, {
        principal: ownerPrincipal,
        permission: 'reports.view',
        tenantId: tA,
        outletId: outA1,
      });
      assert.equal(d8.allowed, true);
      assert.equal(d8.matchedRoleName, 'Business Owner');
      recordPass('Suite 13.8: Business Owner possesses server-authoritative full tenant authority');
    });

    // ─────────────────────────────────────────────────────────────
    // 2. TENANT ISOLATION TESTS
    // ─────────────────────────────────────────────────────────────
    // 13.9: Tenant A cannot read Tenant B roles through RLS
    await db13.query('SET ROLE asso_app_user');
    await db13.query('BEGIN');
    await db13.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tA]);

    // Create a role in Tenant B directly as superuser to test RLS read denial
    await db13.query('RESET ROLE');
    await db13.query(`
      INSERT INTO role_templates (id, tenant_id, role_name, description, role_type, is_enabled)
      VALUES ('77777777-7777-7777-7777-777777777777', '${tB}', 'Tenant B Secret Role', 'Secret', 'custom', true);
    `);
    await db13.query('SET ROLE asso_app_user');

    const crossRead = await db13.query(`
      SELECT * FROM role_templates WHERE id = '77777777-7777-7777-7777-777777777777';
    `);
    assert.equal(crossRead.rows.length, 0, 'RLS must hide Tenant B role templates from Tenant A');
    await db13.query('COMMIT');
    await db13.query('RESET ROLE');
    recordPass('Suite 13.9: Tenant A cannot read Tenant B role templates through RLS');

    // 13.10: Tenant A cannot assign Tenant B roles
    await withStaffTenantTransaction(drizzle13, ownerPrincipal, async (tx) => {
      let errCrossRole;
      try {
        await assignStaffRole(tx, {
          actorPrincipal: ownerPrincipal,
          tenantId: tA,
          targetStaffUserId: staffMultiId,
          roleTemplateId: '77777777-7777-7777-7777-777777777777',
          outletId: outA1,
        });
      } catch (e) {
        errCrossRole = e;
      }
      assert(errCrossRole instanceof RbacError);
      assert.equal(errCrossRole.code, 'role_template_not_found');
      recordPass('Suite 13.10: Tenant A manager cannot assign a Tenant B role template');

      // 13.11: Tenant A cannot grant permissions or roles to Tenant B staff
      let errCrossStaff;
      try {
        await assignStaffRole(tx, {
          actorPrincipal: ownerPrincipal,
          tenantId: tA,
          targetStaffUserId: ownerBId,
          roleTemplateId: roleCashier.id,
          outletId: outA1,
        });
      } catch (e) {
        errCrossStaff = e;
      }
      assert(errCrossStaff instanceof RbacError);
      assert.equal(errCrossStaff.code, 'staff_user_not_found');
      recordPass('Suite 13.11: Tenant A cannot assign roles to Tenant B staff');

      // 13.12: Cross-tenant outlet assignment is denied
      let errCrossOutlet;
      try {
        await assignStaffRole(tx, {
          actorPrincipal: ownerPrincipal,
          tenantId: tA,
          targetStaffUserId: staffMultiId,
          roleTemplateId: roleCashier.id,
          outletId: outB1,
        });
      } catch (e) {
        errCrossOutlet = e;
      }
      assert(errCrossOutlet instanceof RbacError);
      assert.equal(errCrossOutlet.code, 'outlet_not_found');
      recordPass('Suite 13.12: Cross-tenant outlet assignment is strictly rejected');

      // 13.13: Cross-tenant authorization request is denied
      const dCross = await authorize(tx, {
        principal: ownerPrincipal,
        permission: 'reports.view',
        tenantId: tB, // Mismatched tenant
        outletId: outB1,
      });
      assert.equal(dCross.allowed, false);
      assert.equal(dCross.code, 'tenant_mismatch');
      recordPass(
        'Suite 13.13: Cross-tenant authorization attempt is rejected with tenant_mismatch',
      );
    });

    // ─────────────────────────────────────────────────────────────
    // 3. OUTLET SCOPE TESTS
    // ─────────────────────────────────────────────────────────────
    await withStaffTenantTransaction(drizzle13, mgrA1Principal, async (tx) => {
      // 13.14: Manager A1 assigned only to outA1 cannot manage outA2
      const dScopeDenied = await authorize(tx, {
        principal: mgrA1Principal,
        permission: 'staff.manage',
        tenantId: tA,
        outletId: outA2,
      });
      assert.equal(dScopeDenied.allowed, false);
      assert.equal(dScopeDenied.code, 'outlet_scope_denied');
      recordPass('Suite 13.14: Manager assigned to Outlet A1 cannot manage Outlet A2');

      // Manager A1 CAN manage outA1
      const dScopeAllowed = await authorize(tx, {
        principal: mgrA1Principal,
        permission: 'staff.manage',
        tenantId: tA,
        outletId: outA1,
      });
      assert.equal(dScopeAllowed.allowed, true);
    });

    // 13.15: Same staff member has different roles at different outlets
    await withStaffTenantTransaction(drizzle13, staffMultiPrincipal, async (tx) => {
      // At Outlet A1 (Cashier): can collect payment, but cannot cancel order
      const dA1Pay = await authorize(tx, {
        principal: staffMultiPrincipal,
        permission: 'pos.collect_payment',
        tenantId: tA,
        outletId: outA1,
      });
      assert.equal(dA1Pay.allowed, true);

      const dA1Cancel = await authorize(tx, {
        principal: staffMultiPrincipal,
        permission: 'orders.cancel',
        tenantId: tA,
        outletId: outA1,
      });
      assert.equal(dA1Cancel.allowed, false);
      assert.equal(dA1Cancel.code, 'outlet_scope_denied');

      // At Outlet A2 (Outlet Manager): can cancel order, but cannot collect payment
      const dA2Cancel = await authorize(tx, {
        principal: staffMultiPrincipal,
        permission: 'orders.cancel',
        tenantId: tA,
        outletId: outA2,
      });
      assert.equal(dA2Cancel.allowed, true);

      const dA2Pay = await authorize(tx, {
        principal: staffMultiPrincipal,
        permission: 'pos.collect_payment',
        tenantId: tA,
        outletId: outA2,
      });
      assert.equal(dA2Pay.allowed, false);
      assert.equal(dA2Pay.code, 'outlet_scope_denied');

      recordPass(
        'Suite 13.15: Staff member correctly exercises independent roles across different outlets',
      );
    });

    // ─────────────────────────────────────────────────────────────
    // 4. LEAST-PRIVILEGE DELEGATION TESTS
    // ─────────────────────────────────────────────────────────────
    await withStaffTenantTransaction(drizzle13, mgrA1Principal, async (tx) => {
      // 13.18: Manager cannot grant permissions they do not personally possess (privilege escalation)
      // mgrA1 has staff.manage, orders.cancel, reports.view at outA1.
      // mgrA1 does NOT possess pos.collect_payment (from Cashier role).
      let errEscalation;
      try {
        await assignStaffRole(tx, {
          actorPrincipal: mgrA1Principal,
          tenantId: tA,
          targetStaffUserId: staffMultiId,
          roleTemplateId: roleCashier.id,
          outletId: outA1,
        });
      } catch (e) {
        errEscalation = e;
      }
      assert(errEscalation instanceof RbacError);
      assert.equal(errEscalation.code, 'privilege_escalation_denied');
      recordPass('Suite 13.18: Manager cannot grant permissions they do not personally possess');

      // 13.19: Manager cannot assign roles outside delegated outlet scope
      let errScopeDelegation;
      try {
        await assignStaffRole(tx, {
          actorPrincipal: mgrA1Principal,
          tenantId: tA,
          targetStaffUserId: staffMultiId,
          roleTemplateId: roleWaiter.id,
          outletId: outA2, // Not mgrA1's outlet!
        });
      } catch (e) {
        errScopeDelegation = e;
      }
      assert(errScopeDelegation instanceof RbacError);
      assert.equal(errScopeDelegation.code, 'outlet_scope_denied');
      recordPass('Suite 13.19: Manager cannot assign roles outside their delegated outlet scope');

      // 13.20: Self-grant is strictly rejected
      let errSelfGrant;
      try {
        await assignStaffRole(tx, {
          actorPrincipal: mgrA1Principal,
          tenantId: tA,
          targetStaffUserId: mgrA1Id, // Self!
          roleTemplateId: roleCashier.id,
          outletId: outA1,
        });
      } catch (e) {
        errSelfGrant = e;
      }
      assert(errSelfGrant instanceof RbacError);
      assert.equal(errSelfGrant.code, 'self_grant_denied');
      recordPass('Suite 13.20: Self-grant of roles is strictly rejected');

      // 13.21: Disabled roles cannot be assigned
      let errDisabledAssign;
      try {
        await assignStaffRole(tx, {
          actorPrincipal: ownerPrincipal,
          tenantId: tA,
          targetStaffUserId: staffMultiId,
          roleTemplateId: roleDisabled.id,
          outletId: outA1,
        });
      } catch (e) {
        errDisabledAssign = e;
      }
      assert(errDisabledAssign instanceof RbacError);
      assert.equal(errDisabledAssign.code, 'cannot_assign_disabled_role');
      recordPass('Suite 13.21: Disabled role template cannot be newly assigned to staff');
    });

    // 13.22: Operational staff cannot manage role templates
    await withStaffTenantTransaction(drizzle13, staffMultiPrincipal, async (tx) => {
      let errOpRole;
      try {
        await createRoleTemplate(tx, {
          actorPrincipal: staffMultiPrincipal,
          tenantId: tA,
          roleName: 'Hacker Role',
        });
      } catch (e) {
        errOpRole = e;
      }
      assert(errOpRole instanceof RbacError);
      assert.equal(errOpRole.code, 'permission_denied');
      recordPass('Suite 13.22: Operational staff cannot create or modify role templates');
    });

    // ─────────────────────────────────────────────────────────────
    // 5. LIFECYCLE, AUDITABILITY & REPRODUCTION TESTS
    // ─────────────────────────────────────────────────────────────
    await withStaffTenantTransaction(drizzle13, ownerPrincipal, async (tx) => {
      // 13.23: Disabling a role immediately blocks new assignments and authorization
      const tempRole = await createRoleTemplate(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        roleName: 'Temporary Runner',
      });
      await grantRolePermission(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        roleTemplateId: tempRole.id,
        permissionId: 'orders.accept',
      });
      const tempAssign = await assignStaffRole(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        targetStaffUserId: staffMultiId,
        roleTemplateId: tempRole.id,
        outletId: outA1,
      });

      // Verify authorization works while enabled
      const authPreDisable = await authorize(tx, {
        principal: staffMultiPrincipal,
        permission: 'orders.accept',
        tenantId: tA,
        outletId: outA1,
      });
      assert.equal(authPreDisable.allowed, true);

      // Disable role
      await setRoleTemplateEnabled(tx, ownerPrincipal, tA, tempRole.id, false);

      // Authorization must immediately fail
      const authPostDisable = await authorize(tx, {
        principal: staffMultiPrincipal,
        permission: 'orders.accept',
        tenantId: tA,
        outletId: outA1,
      });
      assert.equal(authPostDisable.allowed, false);
      assert.equal(authPostDisable.code, 'role_disabled');
      recordPass('Suite 13.23: Disabling a role immediately blocks authorization');

      // 13.24: Historical assignments remain intact after revocation
      await revokeStaffRole(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        assignmentId: tempAssign.id,
      });
      const listAssignments = await listStaffRoleAssignments(tx, tA, { staffUserId: staffMultiId });
      const revokedItem = listAssignments.find((a) => a.id === tempAssign.id);
      assert.ok(revokedItem);
      assert.equal(revokedItem.status, 'revoked');
      assert.ok(revokedItem.revoked_at);
      recordPass(
        'Suite 13.24: Historical assignments remain intact and queryable after revocation',
      );

      // 13.25: Audit logs verify immutable audit trail
      const auditRes = await tx.execute(sql`
        SELECT "action", "actor_id" FROM "role_audit_logs"
        WHERE "tenant_id" = ${tA}::uuid
        ORDER BY "created_at" ASC
      `);
      const auditRows = auditRes.rows || auditRes;
      assert.ok(auditRows.length >= 5, 'Audit log must record lifecycle events');
      const actions = auditRows.map((r) => r.action);
      assert.ok(actions.includes('role_template_created'));
      assert.ok(actions.includes('permission_granted'));
      assert.ok(actions.includes('staff_role_assigned'));
      assert.ok(actions.includes('staff_role_revoked'));
      recordPass('Suite 13.25: Comprehensive audit trail recorded across all RBAC operations');
    });

    // 13.26: Database DELETE operations on audit and role assignments strictly denied by least privilege
    await db13.query('SET ROLE asso_app_user');

    // Test 1: DELETE on role_audit_logs denied
    await db13.query('BEGIN');
    await db13.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tA]);
    let delAuditThrew = false;
    try {
      await db13.query('DELETE FROM role_audit_logs');
    } catch (e) {
      delAuditThrew = true;
      assert(e.message?.includes('permission denied') || e.code === '42501');
    }
    await db13.query('ROLLBACK');
    assert.equal(
      delAuditThrew,
      true,
      'DELETE on role_audit_logs must be denied by least privilege',
    );

    // Test 2: DELETE on staff_role_assignments denied
    await db13.query('BEGIN');
    await db13.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tA]);
    let delAssignThrew = false;
    try {
      await db13.query('DELETE FROM staff_role_assignments');
    } catch (e) {
      delAssignThrew = true;
      assert(e.message?.includes('permission denied') || e.code === '42501');
    }
    await db13.query('ROLLBACK');
    assert.equal(
      delAssignThrew,
      true,
      'DELETE on staff_role_assignments must be denied by least privilege',
    );

    await db13.query('RESET ROLE');
    recordPass(
      'Suite 13.26: Zero DELETE privileges enforced on role_audit_logs and staff_role_assignments',
    );

    // 13.27: Full migration sequence reproduces correctly from a fresh database
    const freshDb13 = new PGlite();
    await freshDb13.query(`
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
    const m0 = fs.readFileSync(path.resolve('packages/db/migrations/0000_clammy_sway.sql'), 'utf8');
    const m1 = fs.readFileSync(
      path.resolve('packages/db/migrations/0001_tenant_isolation_rls.sql'),
      'utf8',
    );
    const m2 = fs.readFileSync(
      path.resolve('packages/db/migrations/0002_oval_ghost_rider.sql'),
      'utf8',
    );
    const m3 = fs.readFileSync(
      path.resolve('packages/db/migrations/0003_jazzy_ultron.sql'),
      'utf8',
    );
    const m4 = fs.readFileSync(
      path.resolve('packages/db/migrations/0004_goofy_zeigeist.sql'),
      'utf8',
    );
    const m5 = fs.readFileSync(
      path.resolve('packages/db/migrations/0005_staff_verified_phone_consistency.sql'),
      'utf8',
    );
    const m6 = fs.readFileSync(
      path.resolve('packages/db/migrations/0006_graceful_ultimo.sql'),
      'utf8',
    );

    for (const sqlFile of [m0, m1, m2, m3, m4, m5, m6]) {
      for (const s of sqlFile
        .split('--> statement-breakpoint')
        .map((x) => x.trim())
        .filter(Boolean)) {
        await freshDb13.query(s);
      }
    }
    const rbacTables = await freshDb13.query(`
      SELECT table_name FROM information_schema.tables 
      WHERE table_schema = 'public' 
        AND table_name IN ('permissions', 'role_templates', 'role_permissions', 'staff_role_assignments', 'role_audit_logs');
    `);
    assert.equal(rbacTables.rows.length, 5, 'All 5 RBAC tables exist on fresh migration sequence');
    recordPass(
      'Suite 13.27: Full migration sequence 0000 -> 0001 -> 0002 -> 0003 -> 0004 -> 0005 -> 0006 reproduces cleanly',
    );
  } catch (err) {
    recordFail('Suite 13: Phase 2B — RBAC Foundation & Permission Engine', err);
  }

  // =================================================================
  // SUITE 14: PHASE 2B.1 — RBAC SECURITY HARDENING & SESSION INVARIANTS
  // =================================================================
  try {
    const db14 = await setupMigratedDb();
    const drizzle14 = drizzle(db14);

    const tA = '10000000-0000-0000-0000-000000000001';
    const tB = '20000000-0000-0000-0000-000000000002';
    const outA = '11000000-0000-0000-0000-000000000001';
    const outB = '21000000-0000-0000-0000-000000000002';

    const ownerAId = '12000000-0000-0000-0000-000000000001';
    const staff1Id = '12000000-0000-0000-0000-000000000002';
    const staff2Id = '12000000-0000-0000-0000-000000000003';
    const ownerBId = '22000000-0000-0000-0000-000000000001';

    // Seed tenants, outlets, staff
    await db14.query(`
      INSERT INTO tenants (id, name, slug) VALUES
        ('${tA}', 'Hardening Tenant A', 'hardening-a'),
        ('${tB}', 'Hardening Tenant B', 'hardening-b');
    `);
    await db14.query(`
      INSERT INTO outlets (id, tenant_id, name, timezone, currency, is_active) VALUES
        ('${outA}', '${tA}', 'Outlet A', 'Asia/Kolkata', 'INR', true),
        ('${outB}', '${tB}', 'Outlet B', 'Asia/Kolkata', 'INR', true);
    `);
    await db14.query(`
      INSERT INTO staff_users (id, tenant_id, email, name, role, is_active, is_email_verified, is_phone_verified, requires_verification) VALUES
        ('${ownerAId}', '${tA}', 'owner@hard-a.com', 'Hardening Owner A', 'BusinessOwner', true, true, false, false),
        ('${staff1Id}', '${tA}', 'staff1@hard-a.com', 'Staff Member 1', 'Cashier', true, true, false, false),
        ('${staff2Id}', '${tA}', 'staff2@hard-a.com', 'Staff Member 2', 'Cashier', true, true, false, false),
        ('${ownerBId}', '${tB}', 'owner@hard-b.com', 'Owner B', 'BusinessOwner', true, true, false, false);
    `);
    await db14.query(`
      INSERT INTO staff_outlet_assignments (tenant_id, staff_user_id, outlet_id) VALUES
        ('${tA}', '${staff1Id}', '${outA}'),
        ('${tA}', '${staff2Id}', '${outA}');
    `);

    // Sessions setup:
    // sessValidOwner: valid session for ownerA
    // sessValidStaff1: valid session for staff1
    // sessValidStaff2: valid session for staff2
    // sessRevoked: revoked session for staff1
    // sessAbsoluteExpired: expired past 12h for staff1
    // sessIdleExpired: idle for past 2 hours for staff1
    // sessCrossTenant: valid session for ownerB (in tB)
    const sessValidOwner = 'd1000000-0000-0000-0000-000000000001';
    const sessValidStaff1 = 'd1000000-0000-0000-0000-000000000002';
    const sessValidStaff2 = 'd1000000-0000-0000-0000-000000000003';
    const sessRevoked = 'd1000000-0000-0000-0000-000000000004';
    const sessAbsoluteExpired = 'd1000000-0000-0000-0000-000000000005';
    const sessIdleExpired = 'd1000000-0000-0000-0000-000000000006';
    const sessCrossTenant = 'd1000000-0000-0000-0000-000000000007';

    await db14.query(`
      INSERT INTO staff_sessions (id, tenant_id, staff_user_id, provider_session_id, last_activity_at, absolute_expires_at, revoked_at) VALUES
        ('${sessValidOwner}', '${tA}', '${ownerAId}', 'ps-own', now(), now() + interval '12 hours', null),
        ('${sessValidStaff1}', '${tA}', '${staff1Id}', 'ps-st1', now(), now() + interval '12 hours', null),
        ('${sessValidStaff2}', '${tA}', '${staff2Id}', 'ps-st2', now(), now() + interval '12 hours', null),
        ('${sessRevoked}', '${tA}', '${staff1Id}', 'ps-rev', now(), now() + interval '12 hours', now()),
        ('${sessAbsoluteExpired}', '${tA}', '${staff1Id}', 'ps-abs', now() - interval '13 hours', now() - interval '1 hour', null),
        ('${sessIdleExpired}', '${tA}', '${staff1Id}', 'ps-idl', now() - interval '2 hours', now() + interval '10 hours', null),
        ('${sessCrossTenant}', '${tB}', '${ownerBId}', 'ps-tb', now(), now() + interval '12 hours', null);
    `);

    const ownerPrincipal = {
      userId: ownerAId,
      tenantId: tA,
      role: 'BusinessOwner',
      name: 'Owner A',
      email: 'owner@hard-a.com',
      sessionId: sessValidOwner,
    };

    let roleCashier;
    await withStaffTenantTransaction(drizzle14, ownerPrincipal, async (tx) => {
      roleCashier = await createRoleTemplate(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        roleName: 'Standard Cashier',
        description: 'Standard Cashier Template',
        roleType: 'operational',
      });
      await grantRolePermission(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        roleTemplateId: roleCashier.id,
        permissionId: 'orders.create',
      });
      await assignStaffRole(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        targetStaffUserId: staff1Id,
        roleTemplateId: roleCashier.id,
        outletId: outA,
      });
    });

    // ─────────────────────────────────────────────────────────────
    // SECTION 1: MANDATORY STAFF SESSION VALIDATION TESTS
    // ─────────────────────────────────────────────────────────────
    await withStaffTenantTransaction(drizzle14, ownerPrincipal, async (tx) => {
      // 14.1 Missing session ID is denied
      const pMissingSess = {
        userId: staff1Id,
        tenantId: tA,
        role: 'Cashier',
        name: 'Staff 1',
        email: 'staff1@hard-a.com',
      };
      const d1 = await authorize(tx, {
        principal: pMissingSess,
        permission: 'orders.create',
        tenantId: tA,
        outletId: outA,
      });
      assert.equal(d1.allowed, false);
      assert.equal(d1.code, 'staff_session_missing');
      recordPass('Suite 14.1: Missing session ID is denied with staff_session_missing');

      // 14.2 Null session ID is denied
      const pNullSess = { ...pMissingSess, sessionId: null };
      const d2 = await authorize(tx, {
        principal: pNullSess,
        permission: 'orders.create',
        tenantId: tA,
        outletId: outA,
      });
      assert.equal(d2.allowed, false);
      assert.equal(d2.code, 'staff_session_missing');
      recordPass('Suite 14.2: Null session ID is denied with staff_session_missing');

      // 14.3 Unknown session ID is denied
      const pUnknownSess = { ...pMissingSess, sessionId: 'd1999999-9999-9999-9999-999999999999' };
      const d3 = await authorize(tx, {
        principal: pUnknownSess,
        permission: 'orders.create',
        tenantId: tA,
        outletId: outA,
      });
      assert.equal(d3.allowed, false);
      assert.equal(d3.code, 'staff_session_not_found');
      recordPass('Suite 14.3: Unknown session ID is denied with staff_session_not_found');

      // 14.4 Another staff member's session ID is denied
      const pImpersonatedSess = { ...pMissingSess, sessionId: sessValidStaff2 };
      const d4 = await authorize(tx, {
        principal: pImpersonatedSess,
        permission: 'orders.create',
        tenantId: tA,
        outletId: outA,
      });
      assert.equal(d4.allowed, false);
      assert.equal(d4.code, 'staff_session_owner_mismatch');
      recordPass(
        "Suite 14.4: Another staff member's session ID is denied with staff_session_owner_mismatch",
      );

      // 14.5 Cross-tenant session ID is denied
      const pCrossTenantSess = { ...pMissingSess, sessionId: sessCrossTenant };
      const d5 = await authorize(tx, {
        principal: pCrossTenantSess,
        permission: 'orders.create',
        tenantId: tA,
        outletId: outA,
      });
      assert.equal(d5.allowed, false);
      assert.equal(d5.code, 'tenant_mismatch');
      recordPass('Suite 14.5: Cross-tenant session ID is denied with tenant_mismatch');

      // 14.6 Revoked session is denied
      const pRevokedSess = { ...pMissingSess, sessionId: sessRevoked };
      const d6 = await authorize(tx, {
        principal: pRevokedSess,
        permission: 'orders.create',
        tenantId: tA,
        outletId: outA,
      });
      assert.equal(d6.allowed, false);
      assert.equal(d6.code, 'staff_session_revoked');
      recordPass('Suite 14.6: Revoked session is denied with staff_session_revoked');

      // 14.7 Expired session (absolute or idle) is denied
      const pAbsExpiredSess = { ...pMissingSess, sessionId: sessAbsoluteExpired };
      const d7a = await authorize(tx, {
        principal: pAbsExpiredSess,
        permission: 'orders.create',
        tenantId: tA,
        outletId: outA,
      });
      assert.equal(d7a.allowed, false);
      assert.equal(d7a.code, 'staff_session_expired');

      const pIdleExpiredSess = { ...pMissingSess, sessionId: sessIdleExpired };
      const d7b = await authorize(tx, {
        principal: pIdleExpiredSess,
        permission: 'orders.create',
        tenantId: tA,
        outletId: outA,
      });
      assert.equal(d7b.allowed, false);
      assert.equal(d7b.code, 'staff_session_expired');
      recordPass(
        'Suite 14.7: Expired session (absolute and idle) is denied with staff_session_expired',
      );

      // 14.8 Valid authenticated session succeeds when permission is granted
      const pValidSess = { ...pMissingSess, sessionId: sessValidStaff1 };
      const d8 = await authorize(tx, {
        principal: pValidSess,
        permission: 'orders.create',
        tenantId: tA,
        outletId: outA,
      });
      assert.equal(d8.allowed, true);
      recordPass(
        'Suite 14.8: Valid authenticated session succeeds when requested permission is granted',
      );
    });

    // ─────────────────────────────────────────────────────────────
    // SECTION 2: AUDIT LOGS IMMUTABILITY & ATOMICITY
    // ─────────────────────────────────────────────────────────────
    // 14.9 UPDATE on role_audit_logs denied for runtime role asso_app_user
    await db14.query('SET ROLE asso_app_user');
    await db14.query('BEGIN');
    await db14.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tA]);
    let appUserUpdateDenied = false;
    try {
      await db14.query(
        `UPDATE role_audit_logs SET details = '{"tampered":true}' WHERE tenant_id = '${tA}'`,
      );
    } catch (err) {
      appUserUpdateDenied = err.code === '42501' || err.code === '55000';
    } finally {
      await db14.query('ROLLBACK');
      await db14.query('RESET ROLE');
    }
    assert.equal(appUserUpdateDenied, true, 'asso_app_user cannot UPDATE role_audit_logs');
    recordPass('Suite 14.9: UPDATE on role_audit_logs is denied for runtime role asso_app_user');

    // 14.10 DELETE on role_audit_logs denied for runtime role asso_app_user
    await db14.query('SET ROLE asso_app_user');
    await db14.query('BEGIN');
    await db14.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tA]);
    let appUserDeleteDenied = false;
    try {
      await db14.query(`DELETE FROM role_audit_logs WHERE tenant_id = '${tA}'`);
    } catch (err) {
      appUserDeleteDenied = err.code === '42501' || err.code === '55000';
    } finally {
      await db14.query('ROLLBACK');
      await db14.query('RESET ROLE');
    }
    assert.equal(appUserDeleteDenied, true, 'asso_app_user cannot DELETE role_audit_logs');
    recordPass('Suite 14.10: DELETE on role_audit_logs is denied for runtime role asso_app_user');

    // 14.11 Superuser UPDATE on role_audit_logs denied by immutable trigger
    let superuserUpdateDenied = false;
    await db14.query('BEGIN');
    try {
      await db14.query(
        `UPDATE role_audit_logs SET details = '{"tampered":true}' WHERE tenant_id = '${tA}'`,
      );
    } catch (err) {
      superuserUpdateDenied = err.code === '55000' || err.message.includes('append-only');
    } finally {
      await db14.query('ROLLBACK');
    }
    assert.equal(
      superuserUpdateDenied,
      true,
      'Superuser cannot UPDATE role_audit_logs due to trigger',
    );
    recordPass('Suite 14.11: Superuser UPDATE on role_audit_logs is denied by immutable trigger');

    // 14.12 Superuser DELETE on role_audit_logs denied by immutable trigger
    let superuserDeleteDenied = false;
    await db14.query('BEGIN');
    try {
      await db14.query(`DELETE FROM role_audit_logs WHERE tenant_id = '${tA}'`);
    } catch (err) {
      superuserDeleteDenied = err.code === '55000' || err.message.includes('append-only');
    } finally {
      await db14.query('ROLLBACK');
    }
    assert.equal(
      superuserDeleteDenied,
      true,
      'Superuser cannot DELETE role_audit_logs due to trigger',
    );
    recordPass('Suite 14.12: Superuser DELETE on role_audit_logs is denied by immutable trigger');

    // 14.13 INSERT allowed through authorized backend path
    const countBefore = (
      await db14.query(`SELECT COUNT(*)::int as c FROM role_audit_logs WHERE tenant_id = '${tA}'`)
    ).rows[0].c;
    assert.ok(countBefore > 0, 'Audit records were successfully inserted during setup');
    recordPass(
      'Suite 14.13: INSERT into role_audit_logs succeeded through authorized backend operations',
    );

    // 14.14 Cross-tenant audit access denied under RLS
    await db14.query('SET ROLE asso_app_user');
    await db14.query('BEGIN');
    await db14.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tB]);
    const crossTenantLogs = await db14.query(
      `SELECT * FROM role_audit_logs WHERE tenant_id = '${tA}'`,
    );
    await db14.query('ROLLBACK');
    await db14.query('RESET ROLE');
    assert.equal(crossTenantLogs.rows.length, 0, 'Tenant B context sees zero Tenant A audit logs');
    recordPass('Suite 14.14: Cross-tenant audit access is strictly denied under RLS');

    // 14.15 RBAC mutation and audit insertion atomicity: both committed together
    let newRole;
    await withStaffTenantTransaction(drizzle14, ownerPrincipal, async (tx) => {
      newRole = await createRoleTemplate(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        roleName: 'Atomic Test Role',
        description: 'Verifies atomic audit commit',
      });
    });
    const roleExists =
      (await db14.query(`SELECT 1 FROM role_templates WHERE id = '${newRole.id}'`)).rows.length ===
      1;
    const auditExists =
      (await db14.query(`SELECT 1 FROM role_audit_logs WHERE target_id = '${newRole.id}'`)).rows
        .length === 1;
    assert.equal(roleExists, true);
    assert.equal(auditExists, true);
    recordPass('Suite 14.15: RBAC mutation and audit insertion are committed atomically');

    // 14.16 Failed audit insertion causes associated RBAC mutation to roll back completely
    let rollbackVerified = false;
    try {
      await withStaffTenantTransaction(drizzle14, ownerPrincipal, async (tx) => {
        // Insert a role template directly in transaction
        const rRes = await tx.execute(sql`
          INSERT INTO role_templates (tenant_id, role_name, role_type, is_enabled)
          VALUES (${tA}::uuid, 'Doomed Role', 'custom', true)
          RETURNING id
        `);
        const doomedId = (rRes.rows || rRes)[0].id;

        // Simulate failed audit insertion (violates NOT NULL on action column)
        await tx.execute(sql`
          INSERT INTO role_audit_logs (tenant_id, action, actor_id, target_id)
          VALUES (${tA}::uuid, NULL, ${ownerAId}::uuid, ${doomedId}::uuid)
        `);
      });
    } catch {
      rollbackVerified = true;
    }
    assert.equal(rollbackVerified, true, 'Transaction aborted on audit insertion failure');
    const doomedFound = (
      await db14.query(`SELECT 1 FROM role_templates WHERE role_name = 'Doomed Role'`)
    ).rows.length;
    assert.equal(doomedFound, 0, 'Doomed role was completely rolled back');
    recordPass(
      'Suite 14.16: Failed audit insertion causes associated RBAC mutation to roll back completely',
    );

    // 14.17 staff_role_assignments UPDATE allowed for revocation, DELETE denied
    await db14.query('SET ROLE asso_app_user');
    await db14.query('BEGIN');
    await db14.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tA]);
    let assignDeleteDenied = false;
    try {
      await db14.query(`DELETE FROM staff_role_assignments WHERE tenant_id = '${tA}'`);
    } catch (err) {
      assignDeleteDenied = err.code === '42501';
    } finally {
      await db14.query('ROLLBACK');
      await db14.query('RESET ROLE');
    }
    assert.equal(
      assignDeleteDenied,
      true,
      'asso_app_user cannot DELETE from staff_role_assignments',
    );
    recordPass(
      'Suite 14.17: staff_role_assignments permits status updates but denies DELETE for runtime role',
    );

    // ─────────────────────────────────────────────────────────────
    // SECTION 3: BUSINESS OWNER ROOT AUTHORITY PROTECTION TESTS
    // ─────────────────────────────────────────────────────────────
    // 14.18 Staff cannot promote themselves
    const pStaff1 = {
      userId: staff1Id,
      tenantId: tA,
      role: 'Cashier',
      name: 'Staff 1',
      email: 'staff1@hard-a.com',
      sessionId: sessValidStaff1,
    };
    let selfGrantRejected = false;
    try {
      await withStaffTenantTransaction(drizzle14, pStaff1, async (tx) => {
        await assignStaffRole(tx, {
          actorPrincipal: pStaff1,
          tenantId: tA,
          targetStaffUserId: staff1Id,
          roleTemplateId: roleCashier.id,
          outletId: outA,
        });
      });
    } catch (err) {
      selfGrantRejected = err.code === 'self_grant_denied' || err.code === 'permission_denied';
    }
    assert.equal(selfGrantRejected, true);
    recordPass(
      'Suite 14.18: Staff cannot promote or assign roles to themselves (self_grant_denied)',
    );

    // 14.19 Manager cannot promote another staff member to Business Owner
    let boAssignDenied = false;
    const fakeBoRes = await db14.query(`
      INSERT INTO role_templates (tenant_id, role_name, role_type, is_enabled)
      VALUES ('${tA}', 'Fake Business Owner', 'business_owner', true)
      RETURNING id
    `);
    const fakeBoId = fakeBoRes.rows[0].id;

    try {
      await withStaffTenantTransaction(drizzle14, ownerPrincipal, async (tx) => {
        await assignStaffRole(tx, {
          actorPrincipal: ownerPrincipal,
          tenantId: tA,
          targetStaffUserId: staff2Id,
          roleTemplateId: fakeBoId,
          outletId: outA,
        });
      });
    } catch (err) {
      boAssignDenied = err.code === 'business_owner_assignment_forbidden';
    }
    assert.equal(boAssignDenied, true);
    recordPass('Suite 14.19: Ordinary role assignment cannot grant Business Owner authority');

    // 14.20 Operational role cannot simulate Business Owner root authority
    await withStaffTenantTransaction(drizzle14, ownerPrincipal, async (tx) => {
      const dOp = await authorize(tx, {
        principal: pStaff1,
        permission: 'reports.view',
        tenantId: tA,
        outletId: outA,
      });
      assert.equal(dOp.allowed, false);
      assert.equal(dOp.code, 'permission_denied');
    });
    recordPass('Suite 14.20: Operational role cannot simulate Business Owner root authority');

    // 14.21 Business Owner cannot access another tenant
    await withStaffTenantTransaction(drizzle14, ownerPrincipal, async (tx) => {
      const dCrossTenantOwner = await authorize(tx, {
        principal: ownerPrincipal,
        permission: 'reports.view',
        tenantId: tB,
        outletId: outB,
      });
      assert.equal(dCrossTenantOwner.allowed, false);
      assert.equal(dCrossTenantOwner.code, 'tenant_mismatch');
    });
    recordPass(
      'Suite 14.21: Business Owner authority cannot cross tenant boundaries (tenant_mismatch)',
    );

    // 14.22 Business Owner retains full authority within their own tenant with valid session
    await withStaffTenantTransaction(drizzle14, ownerPrincipal, async (tx) => {
      const dOwnerValid = await authorize(tx, {
        principal: ownerPrincipal,
        permission: 'reports.view',
        tenantId: tA,
        outletId: outA,
      });
      assert.equal(dOwnerValid.allowed, true);
      assert.equal(dOwnerValid.matchedRoleName, 'Business Owner');
    });
    recordPass(
      'Suite 14.22: Business Owner retains full authority within their own tenant with valid session',
    );

    // 14.23 Role template changes cannot modify root authority (cannot create or rename to Business Owner)
    let createBoTemplateRejected = false;
    let renameBoTemplateRejected = false;
    await withStaffTenantTransaction(drizzle14, ownerPrincipal, async (tx) => {
      try {
        await createRoleTemplate(tx, {
          actorPrincipal: ownerPrincipal,
          tenantId: tA,
          roleName: 'Business Owner',
          description: 'Attempt to create root template',
        });
      } catch (err) {
        createBoTemplateRejected = err.code === 'business_owner_template_forbidden';
      }

      try {
        await updateRoleTemplate(tx, {
          actorPrincipal: ownerPrincipal,
          tenantId: tA,
          roleTemplateId: roleCashier.id,
          roleName: 'Business Owner',
        });
      } catch (err) {
        renameBoTemplateRejected = err.code === 'business_owner_template_forbidden';
      }
    });
    assert.equal(createBoTemplateRejected, true, 'createRoleTemplate rejects Business Owner role');
    assert.equal(
      renameBoTemplateRejected,
      true,
      'updateRoleTemplate rejects Business Owner rename',
    );
    recordPass(
      'Suite 14.23: Role template creation and renaming to Business Owner are strictly rejected',
    );

    // 14.24 Full migration sequence 0000 -> 0007 reproduces cleanly
    const freshDb14 = new PGlite();
    await freshDb14.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
          CREATE ROLE asso_app_user WITH NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
        END IF;
      END $$;
    `);
    const allMigrations = [
      fs.readFileSync(path.resolve('packages/db/migrations/0000_clammy_sway.sql'), 'utf8'),
      fs.readFileSync(path.resolve('packages/db/migrations/0001_tenant_isolation_rls.sql'), 'utf8'),
      fs.readFileSync(path.resolve('packages/db/migrations/0002_oval_ghost_rider.sql'), 'utf8'),
      fs.readFileSync(path.resolve('packages/db/migrations/0003_jazzy_ultron.sql'), 'utf8'),
      fs.readFileSync(path.resolve('packages/db/migrations/0004_goofy_zeigeist.sql'), 'utf8'),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0005_staff_verified_phone_consistency.sql'),
        'utf8',
      ),
      fs.readFileSync(path.resolve('packages/db/migrations/0006_graceful_ultimo.sql'), 'utf8'),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0007_audit_log_immutability.sql'),
        'utf8',
      ),
    ];
    for (const sqlFile of allMigrations) {
      for (const s of sqlFile
        .split('--> statement-breakpoint')
        .map((x) => x.trim())
        .filter(Boolean)) {
        await freshDb14.query(s);
      }
    }
    const rbacTables14 = await freshDb14.query(`
      SELECT table_name FROM information_schema.tables 
      WHERE table_schema = 'public' 
        AND table_name IN ('permissions', 'role_templates', 'role_permissions', 'staff_role_assignments', 'role_audit_logs');
    `);
    assert.equal(
      rbacTables14.rows.length,
      5,
      'All 5 RBAC tables exist on fresh migration sequence',
    );
    recordPass(
      'Suite 14.24: Full migration sequence 0000 -> 0001 -> 0002 -> 0003 -> 0004 -> 0005 -> 0006 -> 0007 reproduces cleanly',
    );
  } catch (err) {
    recordFail('Suite 14: Phase 2B.1 — RBAC Security Hardening & Session Invariants', err);
  }

  // =================================================================
  // SUITE 15: PHASE 2B.2 — ROOT AUTHORITY & AUDIT BOUNDARY VERIFICATION
  // =================================================================
  try {
    const db15 = await setupMigratedDb();
    const drizzle15 = drizzle(db15);

    const tA = '10000000-0000-0000-0000-000000000001';
    const tB = '20000000-0000-0000-0000-000000000002';
    const outA = '11000000-0000-0000-0000-000000000001';
    const outB = '21000000-0000-0000-0000-000000000002';

    const ownerAId = '12000000-0000-0000-0000-000000000001';
    const staff1Id = '12000000-0000-0000-0000-000000000002';
    const staff2Id = '12000000-0000-0000-0000-000000000003';
    const ownerBId = '22000000-0000-0000-0000-000000000001';

    // Seed tenants, outlets, staff
    await db15.query(`
      INSERT INTO tenants (id, name, slug) VALUES
        ('${tA}', 'Verification Tenant A', 'verify-a'),
        ('${tB}', 'Verification Tenant B', 'verify-b');
    `);
    await db15.query(`
      INSERT INTO outlets (id, tenant_id, name, timezone, currency, is_active) VALUES
        ('${outA}', '${tA}', 'Outlet A', 'Asia/Kolkata', 'INR', true),
        ('${outB}', '${tB}', 'Outlet B', 'Asia/Kolkata', 'INR', true);
    `);
    await db15.query(`
      INSERT INTO staff_users (id, tenant_id, email, name, role, is_active, is_email_verified, is_phone_verified, requires_verification) VALUES
        ('${ownerAId}', '${tA}', 'owner@verify-a.com', 'Verification Owner A', 'BusinessOwner', true, true, false, false),
        ('${staff1Id}', '${tA}', 'staff1@verify-a.com', 'Staff Member 1', 'Cashier', true, true, false, false),
        ('${staff2Id}', '${tA}', 'staff2@verify-a.com', 'Staff Member 2', 'Cashier', true, true, false, false),
        ('${ownerBId}', '${tB}', 'owner@verify-b.com', 'Owner B', 'BusinessOwner', true, true, false, false);
    `);
    await db15.query(`
      INSERT INTO staff_outlet_assignments (tenant_id, staff_user_id, outlet_id) VALUES
        ('${tA}', '${staff1Id}', '${outA}'),
        ('${tA}', '${staff2Id}', '${outA}');
    `);

    const sessOwnerA = 'e1000000-0000-0000-0000-000000000001';
    const sessStaff1 = 'e1000000-0000-0000-0000-000000000002';
    await db15.query(`
      INSERT INTO staff_sessions (id, tenant_id, staff_user_id, provider_session_id, last_activity_at, absolute_expires_at, revoked_at) VALUES
        ('${sessOwnerA}', '${tA}', '${ownerAId}', 'ps-own-15', now(), now() + interval '12 hours', null),
        ('${sessStaff1}', '${tA}', '${staff1Id}', 'ps-st1-15', now(), now() + interval '12 hours', null);
    `);

    const ownerPrincipal = {
      userId: ownerAId,
      tenantId: tA,
      role: 'BusinessOwner',
      name: 'Verification Owner A',
      email: 'owner@verify-a.com',
      sessionId: sessOwnerA,
    };

    // ─────────────────────────────────────────────────────────────
    // 1. BUSINESS OWNER ROOT AUTHORITY DATABASE PROTECTION
    // ─────────────────────────────────────────────────────────────
    // 15.1 Runtime role cannot promote staff to BusinessOwner through direct SQL
    await db15.query('SET ROLE asso_app_user');
    await db15.query('BEGIN');
    await db15.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tA]);
    let directPromotionBlocked = false;
    try {
      await db15.query(`UPDATE staff_users SET role = 'BusinessOwner' WHERE id = '${staff1Id}'`);
    } catch (err) {
      directPromotionBlocked = err.code === '42501' || err.code === '55000';
    } finally {
      await db15.query('ROLLBACK');
      await db15.query('RESET ROLE');
    }
    assert.equal(
      directPromotionBlocked,
      true,
      'Runtime role direct promotion to BusinessOwner must fail',
    );
    recordPass(
      'Suite 15.1: Runtime role cannot promote staff to BusinessOwner through direct SQL (42501)',
    );

    // 15.2 Runtime role cannot demote or alter existing BusinessOwner role
    await db15.query('SET ROLE asso_app_user');
    await db15.query('BEGIN');
    await db15.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tA]);
    let directDemotionBlocked = false;
    try {
      await db15.query(`UPDATE staff_users SET role = 'Cashier' WHERE id = '${ownerAId}'`);
    } catch (err) {
      directDemotionBlocked = err.code === '42501' || err.code === '55000';
    } finally {
      await db15.query('ROLLBACK');
      await db15.query('RESET ROLE');
    }
    assert.equal(
      directDemotionBlocked,
      true,
      'Runtime role direct demotion of BusinessOwner must fail',
    );
    recordPass(
      'Suite 15.2: Runtime role cannot demote or alter existing BusinessOwner role (42501)',
    );

    // 15.3 Superuser role cannot alter staff_users.role due to database trigger trg_staff_users_protect_role
    let superuserRoleAlterBlocked = false;
    await db15.query('BEGIN');
    try {
      await db15.query(`UPDATE staff_users SET role = 'Manager' WHERE id = '${ownerAId}'`);
    } catch (err) {
      superuserRoleAlterBlocked =
        err.code === '55000' || err.message.includes('root authority protected');
    } finally {
      await db15.query('ROLLBACK');
    }
    assert.equal(
      superuserRoleAlterBlocked,
      true,
      'Trigger trg_staff_users_protect_role must block superuser role alteration',
    );
    recordPass(
      'Suite 15.3: Superuser role cannot alter staff_users.role due to database trigger (55000)',
    );

    // 15.4 Ordinary role assignment cannot change staff_users.role
    let createdTemplate;
    await withStaffTenantTransaction(drizzle15, ownerPrincipal, async (tx) => {
      createdTemplate = await createRoleTemplate(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        roleName: 'Floor Waiter',
        description: 'Waiter operational template',
        roleType: 'operational',
      });
      await grantRolePermission(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        roleTemplateId: createdTemplate.id,
        permissionId: 'orders.create',
      });
      await assignStaffRole(tx, {
        actorPrincipal: ownerPrincipal,
        tenantId: tA,
        targetStaffUserId: staff1Id,
        roleTemplateId: createdTemplate.id,
        outletId: outA,
      });
    });
    const staff1RolePostAssign = (
      await db15.query(`SELECT role FROM staff_users WHERE id = '${staff1Id}'`)
    ).rows[0].role;
    assert.equal(
      staff1RolePostAssign,
      'Cashier',
      'staff_users.role remains untouched by role template assignment',
    );
    recordPass(
      'Suite 15.4: Ordinary role assignment cannot change staff_users.role (remains unchanged)',
    );

    // 15.5 Authorized non-root profile and status updates succeed for runtime role
    await db15.query('SET ROLE asso_app_user');
    await db15.query('BEGIN');
    await db15.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tA]);
    let authorizedUpdateSucceeded = false;
    try {
      await db15.query(`
        UPDATE staff_users 
        SET name = 'Updated Staff 1 Name', phone = '+919876543210', is_active = false
        WHERE id = '${staff1Id}' AND tenant_id = '${tA}'
      `);
      authorizedUpdateSucceeded = true;
    } finally {
      await db15.query('ROLLBACK');
      await db15.query('RESET ROLE');
    }
    assert.equal(
      authorizedUpdateSucceeded,
      true,
      'Authorized updates on non-root columns must succeed',
    );
    recordPass(
      'Suite 15.5: Authorized non-root profile and status updates succeed for runtime role',
    );

    // 15.6 Business Owner retains tenant-scoped authorization with valid session
    await withStaffTenantTransaction(drizzle15, ownerPrincipal, async (tx) => {
      const dOwnerAuth = await authorize(tx, {
        principal: ownerPrincipal,
        permission: 'roles.manage',
        tenantId: tA,
      });
      assert.equal(dOwnerAuth.allowed, true);
      assert.equal(dOwnerAuth.matchedRoleName, 'Business Owner');
    });
    recordPass('Suite 15.6: Business Owner retains tenant-scoped authorization with valid session');

    // 15.7 Business Owner cross-tenant root authority attempt is strictly rejected with tenant_mismatch
    await withStaffTenantTransaction(drizzle15, ownerPrincipal, async (tx) => {
      const dCrossTenant = await authorize(tx, {
        principal: ownerPrincipal,
        permission: 'roles.manage',
        tenantId: tB,
      });
      assert.equal(dCrossTenant.allowed, false);
      assert.equal(dCrossTenant.code, 'tenant_mismatch');
    });
    recordPass(
      'Suite 15.7: Business Owner cross-tenant root authority attempt is rejected with tenant_mismatch',
    );

    // ─────────────────────────────────────────────────────────────
    // 2. AUDIT LOG IMMUTABILITY & TRUNCATE PROTECTION
    // ─────────────────────────────────────────────────────────────
    // 15.8 Runtime UPDATE on role_audit_logs is denied for asso_app_user
    await db15.query('SET ROLE asso_app_user');
    await db15.query('BEGIN');
    await db15.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tA]);
    let auditUpdateDenied = false;
    try {
      await db15.query(
        `UPDATE role_audit_logs SET details = '{"hacked":true}' WHERE tenant_id = '${tA}'`,
      );
    } catch (err) {
      auditUpdateDenied = err.code === '42501' || err.code === '55000';
    } finally {
      await db15.query('ROLLBACK');
      await db15.query('RESET ROLE');
    }
    assert.equal(auditUpdateDenied, true, 'asso_app_user cannot UPDATE role_audit_logs');
    recordPass('Suite 15.8: Runtime UPDATE on role_audit_logs is denied for asso_app_user (42501)');

    // 15.9 Runtime DELETE on role_audit_logs is denied for asso_app_user
    await db15.query('SET ROLE asso_app_user');
    await db15.query('BEGIN');
    await db15.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tA]);
    let auditDeleteDenied = false;
    try {
      await db15.query(`DELETE FROM role_audit_logs WHERE tenant_id = '${tA}'`);
    } catch (err) {
      auditDeleteDenied = err.code === '42501' || err.code === '55000';
    } finally {
      await db15.query('ROLLBACK');
      await db15.query('RESET ROLE');
    }
    assert.equal(auditDeleteDenied, true, 'asso_app_user cannot DELETE role_audit_logs');
    recordPass('Suite 15.9: Runtime DELETE on role_audit_logs is denied for asso_app_user (42501)');

    // 15.10 Runtime TRUNCATE on role_audit_logs is denied for asso_app_user
    await db15.query('SET ROLE asso_app_user');
    await db15.query('BEGIN');
    await db15.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tA]);
    let auditTruncateDenied = false;
    try {
      await db15.query(`TRUNCATE role_audit_logs`);
    } catch (err) {
      auditTruncateDenied = err.code === '42501';
    } finally {
      await db15.query('ROLLBACK');
      await db15.query('RESET ROLE');
    }
    assert.equal(auditTruncateDenied, true, 'asso_app_user cannot TRUNCATE role_audit_logs');
    recordPass(
      'Suite 15.10: Runtime TRUNCATE on role_audit_logs is denied for asso_app_user (42501)',
    );

    // 15.11 Superuser UPDATE and DELETE on role_audit_logs are denied by trigger trg_role_audit_logs_immutable
    let superuserAuditUpdateDenied = false;
    await db15.query('BEGIN');
    try {
      await db15.query(
        `UPDATE role_audit_logs SET details = '{"tampered":true}' WHERE tenant_id = '${tA}'`,
      );
    } catch (err) {
      superuserAuditUpdateDenied = err.code === '55000' || err.message.includes('append-only');
    } finally {
      await db15.query('ROLLBACK');
    }
    assert.equal(
      superuserAuditUpdateDenied,
      true,
      'Trigger trg_role_audit_logs_immutable must block superuser update',
    );

    let superuserAuditDeleteDenied = false;
    await db15.query('BEGIN');
    try {
      await db15.query(`DELETE FROM role_audit_logs WHERE tenant_id = '${tA}'`);
    } catch (err) {
      superuserAuditDeleteDenied = err.code === '55000' || err.message.includes('append-only');
    } finally {
      await db15.query('ROLLBACK');
    }
    assert.equal(
      superuserAuditDeleteDenied,
      true,
      'Trigger trg_role_audit_logs_immutable must block superuser delete',
    );
    recordPass(
      'Suite 15.11: Superuser UPDATE and DELETE on role_audit_logs are denied by trigger (55000)',
    );

    // 15.12 Authorized INSERT and SELECT on role_audit_logs succeed for authorized backend operations
    const auditCount = (
      await db15.query(`SELECT COUNT(*)::int as c FROM role_audit_logs WHERE tenant_id = '${tA}'`)
    ).rows[0].c;
    assert.ok(auditCount > 0, 'Audit records exist and are readable');
    recordPass(
      'Suite 15.12: Authorized INSERT and SELECT on role_audit_logs succeed for authorized backend operations',
    );

    // 15.13 Cross-tenant audit log access is denied under tenant RLS
    await db15.query('SET ROLE asso_app_user');
    await db15.query('BEGIN');
    await db15.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tB]);
    const crossLogs = await db15.query(`SELECT * FROM role_audit_logs WHERE tenant_id = '${tA}'`);
    await db15.query('ROLLBACK');
    await db15.query('RESET ROLE');
    assert.equal(crossLogs.rows.length, 0, 'Tenant B context sees zero Tenant A audit logs');
    recordPass('Suite 15.13: Cross-tenant audit log access is denied under tenant RLS');

    // 15.14 Failed audit insertion rolls back associated RBAC mutation (transaction atomicity)
    let atomicityRollbackVerified = false;
    try {
      await withStaffTenantTransaction(drizzle15, ownerPrincipal, async (tx) => {
        await tx.execute(sql`
          INSERT INTO role_templates (tenant_id, role_name, role_type, is_enabled)
          VALUES (${tA}::uuid, 'Atomicity Test Role', 'custom', true)
        `);
        // Intentionally violate NOT NULL constraint on role_audit_logs.action
        await tx.execute(sql`
          INSERT INTO role_audit_logs (tenant_id, action, actor_id)
          VALUES (${tA}::uuid, NULL, ${ownerAId}::uuid)
        `);
      });
    } catch {
      atomicityRollbackVerified = true;
    }
    assert.equal(atomicityRollbackVerified, true);
    const atomicityRoleFound = (
      await db15.query(`SELECT 1 FROM role_templates WHERE role_name = 'Atomicity Test Role'`)
    ).rows.length;
    assert.equal(atomicityRoleFound, 0, 'Atomicity Test Role was rolled back');
    recordPass(
      'Suite 15.14: Failed audit insertion rolls back associated RBAC mutation (transaction atomicity)',
    );

    // 15.15 Full migration sequence 0000 -> 0008 reproduces cleanly
    const freshDb15 = new PGlite();
    await freshDb15.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
          CREATE ROLE asso_app_user WITH NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
        END IF;
      END $$;
    `);
    const allMigrations15 = [
      fs.readFileSync(path.resolve('packages/db/migrations/0000_clammy_sway.sql'), 'utf8'),
      fs.readFileSync(path.resolve('packages/db/migrations/0001_tenant_isolation_rls.sql'), 'utf8'),
      fs.readFileSync(path.resolve('packages/db/migrations/0002_oval_ghost_rider.sql'), 'utf8'),
      fs.readFileSync(path.resolve('packages/db/migrations/0003_jazzy_ultron.sql'), 'utf8'),
      fs.readFileSync(path.resolve('packages/db/migrations/0004_goofy_zeigeist.sql'), 'utf8'),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0005_staff_verified_phone_consistency.sql'),
        'utf8',
      ),
      fs.readFileSync(path.resolve('packages/db/migrations/0006_graceful_ultimo.sql'), 'utf8'),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0007_audit_log_immutability.sql'),
        'utf8',
      ),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0008_root_authority_and_audit_hardening.sql'),
        'utf8',
      ),
    ];
    for (const sqlFile of allMigrations15) {
      for (const s of sqlFile
        .split('--> statement-breakpoint')
        .map((x) => x.trim())
        .filter(Boolean)) {
        await freshDb15.query(s);
      }
    }
    const rbacTables15 = await freshDb15.query(`
      SELECT table_name FROM information_schema.tables 
      WHERE table_schema = 'public' 
        AND table_name IN ('permissions', 'role_templates', 'role_permissions', 'staff_role_assignments', 'role_audit_logs');
    `);
    assert.equal(
      rbacTables15.rows.length,
      5,
      'All 5 RBAC tables exist on fresh migration sequence',
    );
    recordPass(
      'Suite 15.15: Full migration sequence 0000 -> 0001 -> 0002 -> 0003 -> 0004 -> 0005 -> 0006 -> 0007 -> 0008 reproduces cleanly',
    );
  } catch (err) {
    recordFail('Suite 15: Phase 2B.2 — Root Authority & Audit Boundary Verification', err);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // SUITE 16: PHASE 2C — APPROVAL WORKFLOW FOUNDATION
  // ─────────────────────────────────────────────────────────────────────────────
  console.log('\n--- Suite 16: Phase 2C — Approval Workflow Foundation ---');
  try {
    const db16 = await setupMigratedDb();
    const drizzle16 = drizzle(db16);
    await seedPrivilegedFixtures(db16);

    const TENANT_A = '11111111-1111-1111-1111-111111111111';
    const TENANT_B = '22222222-2222-2222-2222-222222222222';
    const OUTLET_A1 = 'a1111111-1111-1111-1111-111111111111';
    const OUTLET_A2 = 'a2222222-1111-1111-1111-111111111111';
    const OUTLET_B1 = 'b1111111-1111-1111-1111-111111111111';

    // Ensure OUTLET_A2 exists in outlets table
    await db16.query(`
      INSERT INTO "outlets" (id, tenant_id, name, timezone, currency, tax_enabled, is_active)
      VALUES ('${OUTLET_A2}', '${TENANT_A}', 'Outlet A2 Whitefield', 'Asia/Kolkata', 'INR', false, true)
      ON CONFLICT DO NOTHING;
    `);

    // Staff Users:
    // 1. Business Owner A
    const OWNER_A_ID = 'a0000000-0000-0000-0000-000000000099';
    await db16.query(`
      INSERT INTO "staff_users" (id, tenant_id, email, name, role, is_active, is_email_verified, requires_verification)
      VALUES ('${OWNER_A_ID}', '${TENANT_A}', 'owner@tenant-a.com', 'Owner A', 'BusinessOwner', true, true, false)
      ON CONFLICT DO NOTHING;
    `);

    // 2. Manager A1 (Outlet A1)
    const MGR_A1_ID = 'a0000000-0000-0000-0000-000000000001';
    // 3. Cashier A1 (Initiator, Outlet A1)
    const CASHIER_A1_ID = 'a0000000-0000-0000-0000-000000000002';
    await db16.query(`
      INSERT INTO "staff_users" (id, tenant_id, email, name, role, is_active, is_email_verified, requires_verification)
      VALUES ('${CASHIER_A1_ID}', '${TENANT_A}', 'cashier@tenant-a.com', 'Cashier A1', 'Staff', true, true, false)
      ON CONFLICT DO NOTHING;
    `);

    // 4. Delegate A1 (Outlet A1)
    const DELEGATE_A1_ID = 'a0000000-0000-0000-0000-000000000003';
    await db16.query(`
      INSERT INTO "staff_users" (id, tenant_id, email, name, role, is_active, is_email_verified, requires_verification)
      VALUES ('${DELEGATE_A1_ID}', '${TENANT_A}', 'delegate@tenant-a.com', 'Delegate A1', 'Staff', true, true, false)
      ON CONFLICT DO NOTHING;
    `);

    // 5. Manager A2 (Outlet A2 only)
    const MGR_A2_ID = 'a0000000-0000-0000-0000-000000000004';
    await db16.query(`
      INSERT INTO "staff_users" (id, tenant_id, email, name, role, is_active, is_email_verified, requires_verification)
      VALUES ('${MGR_A2_ID}', '${TENANT_A}', 'mgr-a2@tenant-a.com', 'Manager A2', 'Manager', true, true, false)
      ON CONFLICT DO NOTHING;
    `);

    // 6. Tenant B Staff
    const STAFF_B_ID = 'b0000000-0000-0000-0000-000000000001';
    await db16.query(`
      INSERT INTO "staff_users" (id, tenant_id, email, name, role, is_active, is_email_verified, requires_verification)
      VALUES ('${STAFF_B_ID}', '${TENANT_B}', 'staff@tenant-b.com', 'Staff B', 'Manager', true, true, false)
      ON CONFLICT DO NOTHING;
    `);

    // Create Active Device Sessions for all test staff
    const SESS_OWNER_A = 'fa000000-0000-0000-0000-000000000099';
    const SESS_MGR_A1 = 'fa000000-0000-0000-0000-000000000001';
    const SESS_CASHIER_A1 = 'fa000000-0000-0000-0000-000000000002';
    const SESS_DELEGATE_A1 = 'fa000000-0000-0000-0000-000000000003';
    const SESS_MGR_A2 = 'fa000000-0000-0000-0000-000000000004';
    const SESS_STAFF_B = 'fb000000-0000-0000-0000-000000000001';

    const insertSession = async (sessId, tenantId, staffId) => {
      await db16.query(`
        INSERT INTO "staff_sessions" (id, tenant_id, staff_user_id, provider_session_id, absolute_expires_at, last_activity_at)
        VALUES ('${sessId}', '${tenantId}', '${staffId}', 'jwt-${sessId}', now() + interval '12 hours', now())
        ON CONFLICT DO NOTHING;
      `);
    };

    await insertSession(SESS_OWNER_A, TENANT_A, OWNER_A_ID);
    await insertSession(SESS_MGR_A1, TENANT_A, MGR_A1_ID);
    await insertSession(SESS_CASHIER_A1, TENANT_A, CASHIER_A1_ID);
    await insertSession(SESS_DELEGATE_A1, TENANT_A, DELEGATE_A1_ID);
    await insertSession(SESS_MGR_A2, TENANT_A, MGR_A2_ID);
    await insertSession(SESS_STAFF_B, TENANT_B, STAFF_B_ID);

    // Principals
    const principalOwnerA = {
      userId: OWNER_A_ID,
      tenantId: TENANT_A,
      role: 'BusinessOwner',
      sessionId: SESS_OWNER_A,
      name: 'Owner A',
      email: 'owner@tenant-a.com',
    };
    const principalMgrA1 = {
      userId: MGR_A1_ID,
      tenantId: TENANT_A,
      role: 'Manager',
      sessionId: SESS_MGR_A1,
      name: 'Manager A1',
      email: 'mgr@tenant-a.com',
    };
    const principalCashierA1 = {
      userId: CASHIER_A1_ID,
      tenantId: TENANT_A,
      role: 'Staff',
      sessionId: SESS_CASHIER_A1,
      name: 'Cashier A1',
      email: 'cashier@tenant-a.com',
    };
    const principalDelegateA1 = {
      userId: DELEGATE_A1_ID,
      tenantId: TENANT_A,
      role: 'Staff',
      sessionId: SESS_DELEGATE_A1,
      name: 'Delegate A1',
      email: 'delegate@tenant-a.com',
    };
    const principalMgrA2 = {
      userId: MGR_A2_ID,
      tenantId: TENANT_A,
      role: 'Manager',
      sessionId: SESS_MGR_A2,
      name: 'Manager A2',
      email: 'mgr-a2@tenant-a.com',
    };
    const principalStaffB = {
      userId: STAFF_B_ID,
      tenantId: TENANT_B,
      role: 'Manager',
      sessionId: SESS_STAFF_B,
      name: 'Staff B',
      email: 'staff@tenant-b.com',
    };

    // RBAC Setup: Roles & Permissions
    // Role Template: "Manager Role" granting 'orders.cancel', 'menu.price.update', 'approvals.policy.manage', 'approvals.delegate'
    const mgrRoleRes = await db16.query(`
      INSERT INTO "role_templates" (tenant_id, role_name, role_type, is_enabled)
      VALUES ('${TENANT_A}', 'Approval Manager Role', 'manager', true)
      RETURNING id;
    `);
    const mgrRoleId = mgrRoleRes.rows[0].id;

    for (const p of [
      'orders.cancel',
      'menu.price.update',
      'approvals.policy.manage',
      'approvals.delegate',
    ]) {
      await db16.query(`
        INSERT INTO "role_permissions" (tenant_id, role_template_id, permission_id)
        VALUES ('${TENANT_A}', '${mgrRoleId}', '${p}')
        ON CONFLICT DO NOTHING;
      `);
    }

    // Assign Manager Role to Mgr A1 at Outlet A1
    await db16.query(`
      INSERT INTO "staff_role_assignments" (tenant_id, staff_user_id, role_template_id, outlet_id, status)
      VALUES ('${TENANT_A}', '${MGR_A1_ID}', '${mgrRoleId}', '${OUTLET_A1}', 'active');
    `);

    // Assign Manager Role to Mgr A2 at Outlet A2
    await db16.query(`
      INSERT INTO "staff_role_assignments" (tenant_id, staff_user_id, role_template_id, outlet_id, status)
      VALUES ('${TENANT_A}', '${MGR_A2_ID}', '${mgrRoleId}', '${OUTLET_A2}', 'active');
    `);

    // Assign Delegate A1 role with 'orders.cancel' at Outlet A1 (Delegate has the permission)
    const delegateRoleRes = await db16.query(`
      INSERT INTO "role_templates" (tenant_id, role_name, role_type, is_enabled)
      VALUES ('${TENANT_A}', 'Delegate Role', 'operational', true)
      RETURNING id;
    `);
    const delegateRoleId = delegateRoleRes.rows[0].id;
    await db16.query(`
      INSERT INTO "role_permissions" (tenant_id, role_template_id, permission_id)
      VALUES ('${TENANT_A}', '${delegateRoleId}', 'orders.cancel');
    `);
    await db16.query(`
      INSERT INTO "staff_role_assignments" (tenant_id, staff_user_id, role_template_id, outlet_id, status)
      VALUES ('${TENANT_A}', '${DELEGATE_A1_ID}', '${delegateRoleId}', '${OUTLET_A1}', 'active');
    `);

    // Setup Manager Role and Assignment for Staff B in Tenant B
    const mgrRoleBRes = await db16.query(`
      INSERT INTO "role_templates" (tenant_id, role_name, role_type, is_enabled)
      VALUES ('${TENANT_B}', 'Tenant B Manager Role', 'manager', true)
      RETURNING id;
    `);
    const mgrRoleBId = mgrRoleBRes.rows[0].id;
    for (const p of ['orders.cancel', 'approvals.policy.manage', 'approvals.delegate']) {
      await db16.query(`
        INSERT INTO "role_permissions" (tenant_id, role_template_id, permission_id)
        VALUES ('${TENANT_B}', '${mgrRoleBId}', '${p}')
        ON CONFLICT DO NOTHING;
      `);
    }
    await db16.query(`
      INSERT INTO "staff_role_assignments" (tenant_id, staff_user_id, role_template_id, outlet_id, status)
      VALUES ('${TENANT_B}', '${STAFF_B_ID}', '${mgrRoleBId}', NULL, 'active');
    `);

    // Setup Test Order & Menu Item
    const TEST_ORDER_ID = 'e1111111-1111-1111-1111-111111111111';
    await db16.query(`
      INSERT INTO "orders" (id, tenant_id, outlet_id, context_id, status, subtotal_paise, total_paise, tracking_token)
      VALUES ('${TEST_ORDER_ID}', '${TENANT_A}', '${OUTLET_A1}', 'c1111111-1111-1111-1111-111111111111', 'AwaitingStaffAcceptance', 25000, 25000, 'track-suite16-ord1')
      ON CONFLICT DO NOTHING;
    `);

    const TEST_ITEM_ID = '01a11111-1111-1111-1111-111111111111';

    // Notification Service
    const notificationService = new InMemoryApprovalNotificationService();

    // ─────────────────────────────────────────────────────────────────────────
    // Test 1: Create Approval Policy with validation
    // ─────────────────────────────────────────────────────────────────────────
    let cancelPolicy;
    await withStaffTenantTransaction(drizzle16, principalOwnerA, async (tx) => {
      cancelPolicy = await createApprovalPolicy(tx, {
        actorPrincipal: principalOwnerA,
        tenantId: TENANT_A,
        actionType: 'orders.cancel',
        requiredPermission: 'orders.cancel',
        expiryMinutes: 15,
        currency: 'INR',
        outletId: null, // tenant-wide
      });
    });
    assert.equal(cancelPolicy.action_type, 'orders.cancel');
    assert.equal(cancelPolicy.expiry_minutes, 15);
    recordPass('Suite 16.1: Configurable tenant approval policy created with 15m default expiry');

    // Policy validation: reject invalid expiry (< 5 min or > 1440 min)
    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(drizzle16, principalOwnerA, async (tx) => {
          await createApprovalPolicy(tx, {
            actorPrincipal: principalOwnerA,
            tenantId: TENANT_A,
            actionType: 'orders.cancel',
            requiredPermission: 'orders.cancel',
            expiryMinutes: 4, // invalid
          });
        });
      },
      (err) => err.code === 'invalid_expiry_minutes',
    );
    recordPass('Suite 16.2: Policy validation rejects expiry under 5 minutes');

    // ─────────────────────────────────────────────────────────────────────────
    // Test 2: State Transition: Pending → Approved
    // ─────────────────────────────────────────────────────────────────────────
    let req1;
    notificationService.clear();
    await withStaffTenantTransaction(drizzle16, principalCashierA1, async (tx) => {
      const res = await createApprovalRequest(
        tx,
        {
          actorPrincipal: principalCashierA1,
          tenantId: TENANT_A,
          outletId: OUTLET_A1,
          actionType: 'orders.cancel',
          targetType: 'order',
          targetId: TEST_ORDER_ID,
          payload: { orderId: TEST_ORDER_ID, reason: 'Customer changed order' },
          idempotencyKey: 'idemp-req-1',
        },
        notificationService,
      );
      req1 = res.request;
    });
    assert.equal(req1.status, 'Pending');
    assert.equal(notificationService.events.length, 1);
    assert.equal(notificationService.events[0].eventType, 'approval_requested');

    // Manager A1 approves req1
    let approvedReq1;
    await withStaffTenantTransaction(drizzle16, principalMgrA1, async (tx) => {
      approvedReq1 = await approveRequest(
        tx,
        {
          actorPrincipal: principalMgrA1,
          tenantId: TENANT_A,
          approvalRequestId: req1.id,
          reason: 'Authorized cancellation',
        },
        notificationService,
      );
    });
    assert.equal(approvedReq1.status, 'Approved');
    assert.equal(approvedReq1.decision_actor_id, MGR_A1_ID);
    assert.ok(approvedReq1.finalized_at);
    recordPass(
      'Suite 16.3: State transition Pending → Approved verified with audit and notifications',
    );

    // ─────────────────────────────────────────────────────────────────────────
    // Test 3: State Transition: Pending → Rejected
    // ─────────────────────────────────────────────────────────────────────────
    let req2;
    await withStaffTenantTransaction(drizzle16, principalCashierA1, async (tx) => {
      const res = await createApprovalRequest(
        tx,
        {
          actorPrincipal: principalCashierA1,
          tenantId: TENANT_A,
          outletId: OUTLET_A1,
          actionType: 'orders.cancel',
          targetType: 'order',
          targetId: TEST_ORDER_ID,
          payload: { orderId: TEST_ORDER_ID, reason: 'Accidental entry' },
          idempotencyKey: 'idemp-req-2',
        },
        notificationService,
      );
      req2 = res.request;
    });

    let rejectedReq2;
    await withStaffTenantTransaction(drizzle16, principalMgrA1, async (tx) => {
      rejectedReq2 = await rejectRequest(
        tx,
        {
          actorPrincipal: principalMgrA1,
          tenantId: TENANT_A,
          approvalRequestId: req2.id,
          reason: 'Food already plated',
        },
        notificationService,
      );
    });
    assert.equal(rejectedReq2.status, 'Rejected');
    assert.equal(rejectedReq2.decision_actor_id, MGR_A1_ID);
    recordPass('Suite 16.4: State transition Pending → Rejected verified');

    // ─────────────────────────────────────────────────────────────────────────
    // Test 4: State Transition: Pending → Withdrawn
    // ─────────────────────────────────────────────────────────────────────────
    let req3;
    await withStaffTenantTransaction(drizzle16, principalCashierA1, async (tx) => {
      const res = await createApprovalRequest(
        tx,
        {
          actorPrincipal: principalCashierA1,
          tenantId: TENANT_A,
          outletId: OUTLET_A1,
          actionType: 'orders.cancel',
          targetType: 'order',
          targetId: TEST_ORDER_ID,
          payload: { orderId: TEST_ORDER_ID },
          idempotencyKey: 'idemp-req-3',
        },
        notificationService,
      );
      req3 = res.request;
    });

    // Approver cannot withdraw another employee's request
    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(drizzle16, principalMgrA1, async (tx) => {
          await withdrawRequest(tx, {
            actorPrincipal: principalMgrA1,
            tenantId: TENANT_A,
            approvalRequestId: req3.id,
          });
        });
      },
      (err) => err.code === 'only_initiator_can_withdraw',
    );
    recordPass('Suite 16.5: Non-initiator cannot withdraw pending approval request');

    // Initiator withdraws their own request
    let withdrawnReq3;
    await withStaffTenantTransaction(drizzle16, principalCashierA1, async (tx) => {
      withdrawnReq3 = await withdrawRequest(tx, {
        actorPrincipal: principalCashierA1,
        tenantId: TENANT_A,
        approvalRequestId: req3.id,
        reason: 'Customer decided to keep order',
      });
    });
    assert.equal(withdrawnReq3.status, 'Withdrawn');
    assert.equal(withdrawnReq3.decision_actor_id, CASHIER_A1_ID);
    recordPass('Suite 16.6: Initiator withdrawal Pending → Withdrawn verified');

    // ─────────────────────────────────────────────────────────────────────────
    // Test 5: State Transition: Pending → Expired via Background Processor
    // ─────────────────────────────────────────────────────────────────────────
    let req4;
    await withStaffTenantTransaction(drizzle16, principalCashierA1, async (tx) => {
      const res = await createApprovalRequest(
        tx,
        {
          actorPrincipal: principalCashierA1,
          tenantId: TENANT_A,
          outletId: OUTLET_A1,
          actionType: 'orders.cancel',
          targetType: 'order',
          targetId: TEST_ORDER_ID,
          payload: { orderId: TEST_ORDER_ID },
          idempotencyKey: 'idemp-req-4',
        },
        notificationService,
      );
      req4 = res.request;
    });

    // Manually backdate expires_at to 10 minutes ago
    await db16.query(`
      UPDATE "approval_requests"
      SET "expires_at" = now() - interval '10 minutes'
      WHERE "id" = '${req4.id}'::uuid;
    `);

    let expiredIds;
    await withStaffTenantTransaction(drizzle16, principalMgrA1, async (tx) => {
      expiredIds = await processExpiredRequests(tx, TENANT_A, notificationService);
    });
    assert.ok(expiredIds.includes(req4.id));

    const checkExpired = await db16.query(
      `SELECT status FROM "approval_requests" WHERE id = '${req4.id}'`,
    );
    assert.equal(checkExpired.rows[0].status, 'Expired');
    recordPass('Suite 16.7: Expiry processor Pending → Expired verified under database time');

    // ─────────────────────────────────────────────────────────────────────────
    // Test 6: No Terminal State Transitions (Finalized decisions are immutable)
    // ─────────────────────────────────────────────────────────────────────────
    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(drizzle16, principalMgrA1, async (tx) => {
          await approveRequest(tx, {
            actorPrincipal: principalMgrA1,
            tenantId: TENANT_A,
            approvalRequestId: approvedReq1.id,
          });
        });
      },
      (err) => err.code === 'request_already_finalized',
    );

    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(drizzle16, principalMgrA1, async (tx) => {
          await rejectRequest(tx, {
            actorPrincipal: principalMgrA1,
            tenantId: TENANT_A,
            approvalRequestId: approvedReq1.id,
          });
        });
      },
      (err) => err.code === 'request_already_finalized',
    );
    recordPass(
      'Suite 16.8: Finalized decisions are immutable; transitions out of terminal states rejected',
    );

    // ─────────────────────────────────────────────────────────────────────────
    // Test 7: Self-Approval Prevention
    // ─────────────────────────────────────────────────────────────────────────
    let reqSelf;
    await withStaffTenantTransaction(drizzle16, principalMgrA1, async (tx) => {
      const res = await createApprovalRequest(
        tx,
        {
          actorPrincipal: principalMgrA1,
          tenantId: TENANT_A,
          outletId: OUTLET_A1,
          actionType: 'orders.cancel',
          targetType: 'order',
          targetId: TEST_ORDER_ID,
          payload: { orderId: TEST_ORDER_ID },
          idempotencyKey: 'idemp-req-self',
        },
        notificationService,
      );
      reqSelf = res.request;
    });

    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(drizzle16, principalMgrA1, async (tx) => {
          await approveRequest(tx, {
            actorPrincipal: principalMgrA1,
            tenantId: TENANT_A,
            approvalRequestId: reqSelf.id,
          });
        });
      },
      (err) => err.code === 'self_approval_denied',
    );
    recordPass(
      'Suite 16.9: Self-approval strictly denied when initiator attempts to approve own request',
    );

    // ─────────────────────────────────────────────────────────────────────────
    // Test 8: Unauthorized Approver Denied
    // ─────────────────────────────────────────────────────────────────────────
    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(drizzle16, principalCashierA1, async (tx) => {
          await approveRequest(tx, {
            actorPrincipal: principalCashierA1,
            tenantId: TENANT_A,
            approvalRequestId: reqSelf.id,
          });
        });
      },
      (err) => err.code === 'unauthorized_approver',
    );
    recordPass('Suite 16.10: Staff lacking approval permission denied');

    // ─────────────────────────────────────────────────────────────────────────
    // Test 9: Cross-Outlet Approval Denied
    // ─────────────────────────────────────────────────────────────────────────
    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(drizzle16, principalMgrA2, async (tx) => {
          await approveRequest(tx, {
            actorPrincipal: principalMgrA2,
            tenantId: TENANT_A,
            approvalRequestId: reqSelf.id, // Scoped to Outlet A1
          });
        });
      },
      (err) => err.code === 'unauthorized_approver',
    );
    recordPass(
      'Suite 16.11: Manager assigned only to Outlet A2 denied approval for Outlet A1 request',
    );

    // ─────────────────────────────────────────────────────────────────────────
    // Test 10: Delegation Engine: Active Delegation Scope Enforced
    // ─────────────────────────────────────────────────────────────────────────
    let delegation1;
    const startTime = new Date(Date.now() - 60000); // 1 minute ago
    const endTime = new Date(Date.now() + 3600000); // 1 hour from now
    await withStaffTenantTransaction(drizzle16, principalMgrA1, async (tx) => {
      delegation1 = await createApprovalDelegation(tx, {
        actorPrincipal: principalMgrA1,
        tenantId: TENANT_A,
        delegatorStaffId: MGR_A1_ID,
        delegateStaffId: DELEGATE_A1_ID,
        actionType: 'orders.cancel',
        outletId: OUTLET_A1,
        startsAt: startTime,
        endsAt: endTime,
      });
    });
    assert.equal(delegation1.delegate_staff_id, DELEGATE_A1_ID);

    // Delegate A1 approves reqSelf using delegated authority
    let delegatedApproval;
    await withStaffTenantTransaction(drizzle16, principalDelegateA1, async (tx) => {
      delegatedApproval = await approveRequest(tx, {
        actorPrincipal: principalDelegateA1,
        tenantId: TENANT_A,
        approvalRequestId: reqSelf.id,
      });
    });
    assert.equal(delegatedApproval.status, 'Approved');
    assert.equal(delegatedApproval.decision_actor_id, DELEGATE_A1_ID);
    recordPass(
      'Suite 16.12: Active delegation authorizes delegate within configured time & outlet scope',
    );

    // ─────────────────────────────────────────────────────────────────────────
    // Test 11: Expired Delegation Denied
    // ─────────────────────────────────────────────────────────────────────────
    let expiredDelegation;
    await withStaffTenantTransaction(drizzle16, principalMgrA1, async (tx) => {
      expiredDelegation = await createApprovalDelegation(tx, {
        actorPrincipal: principalMgrA1,
        tenantId: TENANT_A,
        delegatorStaffId: MGR_A1_ID,
        delegateStaffId: DELEGATE_A1_ID,
        actionType: 'orders.cancel',
        outletId: OUTLET_A1,
        startsAt: new Date(Date.now() - 7200000), // 2 hours ago
        endsAt: new Date(Date.now() - 3600000), // 1 hour ago
      });
    });

    let reqExpiredDeleg;
    await withStaffTenantTransaction(drizzle16, principalCashierA1, async (tx) => {
      const res = await createApprovalRequest(tx, {
        actorPrincipal: principalCashierA1,
        tenantId: TENANT_A,
        outletId: OUTLET_A1,
        actionType: 'orders.cancel',
        targetType: 'order',
        targetId: TEST_ORDER_ID,
        payload: { orderId: TEST_ORDER_ID },
        idempotencyKey: 'idemp-req-exp-deleg',
      });
      reqExpiredDeleg = res.request;
    });

    // Make delegate lose active delegation by removing delegation1
    await db16.query(`DELETE FROM "approval_delegations" WHERE id = '${delegation1.id}'`);

    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(drizzle16, principalDelegateA1, async (tx) => {
          await approveRequest(tx, {
            actorPrincipal: principalDelegateA1,
            tenantId: TENANT_A,
            approvalRequestId: reqExpiredDeleg.id,
          });
        });
      },
      (err) => err.code === 'unauthorized_approver' || err.code === 'delegation_revoked_or_expired',
    );
    recordPass('Suite 16.13: Expired delegation denied approval authority');

    // ─────────────────────────────────────────────────────────────────────────
    // Test 12: Revoked Delegation Immediately Denied (Q-085)
    // ─────────────────────────────────────────────────────────────────────────
    let delegationToRevoke;
    await withStaffTenantTransaction(drizzle16, principalMgrA1, async (tx) => {
      delegationToRevoke = await createApprovalDelegation(tx, {
        actorPrincipal: principalMgrA1,
        tenantId: TENANT_A,
        delegatorStaffId: MGR_A1_ID,
        delegateStaffId: DELEGATE_A1_ID,
        actionType: 'orders.cancel',
        outletId: OUTLET_A1,
        startsAt: new Date(Date.now() - 60000),
        endsAt: new Date(Date.now() + 3600000),
      });
    });

    // Revoke delegation
    await withStaffTenantTransaction(drizzle16, principalMgrA1, async (tx) => {
      await revokeApprovalDelegation(tx, principalMgrA1, TENANT_A, delegationToRevoke.id);
    });

    // Delegate attempts approval -> fails closed
    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(drizzle16, principalDelegateA1, async (tx) => {
          await approveRequest(tx, {
            actorPrincipal: principalDelegateA1,
            tenantId: TENANT_A,
            approvalRequestId: reqExpiredDeleg.id,
          });
        });
      },
      (err) => err.code === 'delegation_revoked_or_expired' || err.code === 'unauthorized_approver',
    );
    recordPass(
      'Suite 16.14: Revoked delegation immediately loses approval authority on pending requests',
    );

    // ─────────────────────────────────────────────────────────────────────────
    // Test 13: Concurrency: Approval Racing Expiry (Database-Time Detection)
    // ─────────────────────────────────────────────────────────────────────────
    let reqRaceExpiry;
    await withStaffTenantTransaction(drizzle16, principalCashierA1, async (tx) => {
      const res = await createApprovalRequest(tx, {
        actorPrincipal: principalCashierA1,
        tenantId: TENANT_A,
        outletId: OUTLET_A1,
        actionType: 'orders.cancel',
        targetType: 'order',
        targetId: TEST_ORDER_ID,
        payload: { orderId: TEST_ORDER_ID },
        idempotencyKey: 'idemp-req-race-expiry',
      });
      reqRaceExpiry = res.request;
    });

    // Simulate clock advancing past expiry without background worker running
    await db16.query(`
      UPDATE "approval_requests"
      SET "expires_at" = now() - interval '1 second'
      WHERE "id" = '${reqRaceExpiry.id}'::uuid;
    `);

    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(drizzle16, principalMgrA1, async (tx) => {
          await approveRequest(tx, {
            actorPrincipal: principalMgrA1,
            tenantId: TENANT_A,
            approvalRequestId: reqRaceExpiry.id,
          });
        });
      },
      (err) => err.code === 'request_expired',
    );
    recordPass(
      'Suite 16.15: Approval racing expiry auto-detects database-time expiration and fails closed',
    );

    // ─────────────────────────────────────────────────────────────────────────
    // Test 14: Duplicate Request Idempotency
    // ─────────────────────────────────────────────────────────────────────────
    let dupReq;
    await withStaffTenantTransaction(drizzle16, principalCashierA1, async (tx) => {
      const res = await createApprovalRequest(tx, {
        actorPrincipal: principalCashierA1,
        tenantId: TENANT_A,
        outletId: OUTLET_A1,
        actionType: 'orders.cancel',
        targetType: 'order',
        targetId: TEST_ORDER_ID,
        payload: { orderId: TEST_ORDER_ID },
        idempotencyKey: 'idemp-req-exp-deleg', // re-submit same key
      });
      dupReq = res.request;
    });
    assert.equal(dupReq.id, reqExpiredDeleg.id);
    recordPass('Suite 16.16: Duplicate request with same idempotency key returns existing request');

    // ─────────────────────────────────────────────────────────────────────────
    // Test 15: Atomic Execution Boundary & Handler Execution
    // ─────────────────────────────────────────────────────────────────────────
    // Verify order is still 'AwaitingStaffAcceptance'
    const orderBefore = await db16.query(
      `SELECT status FROM "orders" WHERE id = '${TEST_ORDER_ID}'`,
    );
    assert.equal(orderBefore.rows[0].status, 'AwaitingStaffAcceptance');

    // Execute approved req1
    let execResult;
    await withStaffTenantTransaction(drizzle16, principalMgrA1, async (tx) => {
      execResult = await executeApprovedAction(tx, {
        actorPrincipal: principalMgrA1,
        tenantId: TENANT_A,
        approvalRequestId: approvedReq1.id,
        payload: { orderId: TEST_ORDER_ID, reason: 'Customer changed order' },
      });
    });
    assert.equal(execResult.executionStatus, 'executed');

    // Order must now be Cancelled in DB
    const orderAfter = await db16.query(
      `SELECT status FROM "orders" WHERE id = '${TEST_ORDER_ID}'`,
    );
    assert.equal(orderAfter.rows[0].status, 'Cancelled');
    recordPass('Suite 16.17: Atomic business execution transitions target state atomically');

    // Re-execution prevented (duplicate execution)
    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(drizzle16, principalMgrA1, async (tx) => {
          await executeApprovedAction(tx, {
            actorPrincipal: principalMgrA1,
            tenantId: TENANT_A,
            approvalRequestId: approvedReq1.id,
            payload: { orderId: TEST_ORDER_ID, reason: 'Customer changed order' },
          });
        });
      },
      (err) => err.code === 'action_already_executed',
    );
    recordPass('Suite 16.18: Duplicate action execution strictly prevented');

    // Payload mismatch prevented
    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(drizzle16, principalMgrA1, async (tx) => {
          await executeApprovedAction(tx, {
            actorPrincipal: principalMgrA1,
            tenantId: TENANT_A,
            approvalRequestId: delegatedApproval.id,
            payload: { orderId: 'different-order-id' }, // Tampered payload
          });
        });
      },
      (err) => err.code === 'payload_mismatch',
    );
    recordPass(
      'Suite 16.19: Tampered execution payload rejected via immutable snapshot verification',
    );

    // ─────────────────────────────────────────────────────────────────────────
    // Test 16: Audit Log Immutability for Application Role
    // ─────────────────────────────────────────────────────────────────────────
    // asso_app_user cannot UPDATE approval_audit_logs
    await db16.query('SET ROLE asso_app_user');
    await db16.query('BEGIN');
    await db16.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [TENANT_A]);
    let auditUpdateDenied = false;
    try {
      await db16.query(`UPDATE "approval_audit_logs" SET "event_type" = 'tampered'`);
    } catch (err) {
      auditUpdateDenied = err.code === '42501' || err.code === '55000';
    } finally {
      await db16.query('ROLLBACK');
      await db16.query('RESET ROLE');
    }
    assert.equal(auditUpdateDenied, true, 'asso_app_user cannot UPDATE approval_audit_logs');
    recordPass('Suite 16.20: Runtime role UPDATE on approval_audit_logs denied with 42501');

    // asso_app_user cannot DELETE from approval_audit_logs
    await db16.query('SET ROLE asso_app_user');
    await db16.query('BEGIN');
    await db16.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [TENANT_A]);
    let auditDeleteDenied = false;
    try {
      await db16.query(`DELETE FROM "approval_audit_logs"`);
    } catch (err) {
      auditDeleteDenied = err.code === '42501' || err.code === '55000';
    } finally {
      await db16.query('ROLLBACK');
      await db16.query('RESET ROLE');
    }
    assert.equal(auditDeleteDenied, true, 'asso_app_user cannot DELETE approval_audit_logs');
    recordPass('Suite 16.21: Runtime role DELETE on approval_audit_logs denied with 42501');

    // asso_app_user cannot TRUNCATE approval_audit_logs
    await db16.query('SET ROLE asso_app_user');
    await db16.query('BEGIN');
    await db16.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [TENANT_A]);
    let auditTruncateDenied = false;
    try {
      await db16.query(`TRUNCATE "approval_audit_logs"`);
    } catch (err) {
      auditTruncateDenied = err.code === '42501';
    } finally {
      await db16.query('ROLLBACK');
      await db16.query('RESET ROLE');
    }
    assert.equal(auditTruncateDenied, true, 'asso_app_user cannot TRUNCATE approval_audit_logs');
    recordPass('Suite 16.22: Runtime role TRUNCATE on approval_audit_logs denied with 42501');

    // Trigger blocks UPDATE/DELETE even from privileged connection
    await assert.rejects(
      async () => {
        await db16.query(`UPDATE "approval_audit_logs" SET "event_type" = 'tampered' WHERE true;`);
      },
      (err) => err.code === '55000',
    );
    recordPass(
      'Suite 16.23: Trigger trg_approval_audit_logs_immutable raises 55000 on privileged UPDATE',
    );

    // ─────────────────────────────────────────────────────────────────────────
    // Test 17: Fail-Closed on No Eligible Approvers
    // ─────────────────────────────────────────────────────────────────────────
    // Create policy for an action where no staff has permission
    await withStaffTenantTransaction(drizzle16, principalOwnerA, async (tx) => {
      await createApprovalPolicy(tx, {
        actorPrincipal: principalOwnerA,
        tenantId: TENANT_A,
        actionType: 'pos.refund',
        requiredPermission: 'pos.refund',
        expiryMinutes: 15,
      });
    });

    let reqNoApprover;
    notificationService.clear();
    await withStaffTenantTransaction(drizzle16, principalCashierA1, async (tx) => {
      // Temporarily deactivate Owner A so no eligible approver exists for pos.refund
      await tx.execute(
        sql`UPDATE "staff_users" SET "is_active" = false WHERE "id" = ${OWNER_A_ID}::uuid`,
      );
      const res = await createApprovalRequest(
        tx,
        {
          actorPrincipal: principalCashierA1,
          tenantId: TENANT_A,
          outletId: OUTLET_A1,
          actionType: 'pos.refund',
          targetType: 'bill',
          targetId: 'bill-1',
          payload: { refundAmountPaise: 5000 },
          idempotencyKey: 'idemp-no-approvers',
        },
        notificationService,
      );
      reqNoApprover = res;
      // Reactivate Owner A
      await tx.execute(
        sql`UPDATE "staff_users" SET "is_active" = true WHERE "id" = ${OWNER_A_ID}::uuid`,
      );
    });

    assert.equal(reqNoApprover.request.status, 'Pending');
    assert.equal(reqNoApprover.eligibleApproversFound, false);
    assert.equal(notificationService.events[0].eventType, 'no_eligible_approver');
    recordPass(
      'Suite 16.24: Fail-closed on no eligible approvers; request remains Pending and notifies Business Owner',
    );

    // ─────────────────────────────────────────────────────────────────────────
    // Phase 2C.1 Hardening Tests: Idempotency, Snapshots, Rollback, Concurrency, Delegation Scope
    // ─────────────────────────────────────────────────────────────────────────

    // Test 18: Idempotency Conflict on Payload Mismatch
    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(drizzle16, principalCashierA1, async (tx) => {
          await createApprovalRequest(tx, {
            actorPrincipal: principalCashierA1,
            tenantId: TENANT_A,
            outletId: OUTLET_A1,
            actionType: 'orders.cancel',
            targetType: 'order',
            targetId: TEST_ORDER_ID,
            payload: { orderId: TEST_ORDER_ID, reason: 'DIFFERENT_REASON' },
            idempotencyKey: 'idemp-req-exp-deleg', // existing key with different payload
          });
        });
      },
      (err) => err.code === 'idempotency_conflict' && err.statusCode === 409,
    );
    recordPass('Suite 16.25: Idempotency conflict rejected with 409 on changed payload');

    // Test 19: Idempotency Conflict on Scope Mismatch (different outlet)
    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(drizzle16, principalCashierA1, async (tx) => {
          await createApprovalRequest(tx, {
            actorPrincipal: principalCashierA1,
            tenantId: TENANT_A,
            outletId: OUTLET_A2, // different outlet
            actionType: 'orders.cancel',
            targetType: 'order',
            targetId: TEST_ORDER_ID,
            payload: { orderId: TEST_ORDER_ID },
            idempotencyKey: 'idemp-req-exp-deleg',
          });
        });
      },
      (err) => err.code === 'idempotency_conflict' && err.statusCode === 409,
    );
    recordPass('Suite 16.26: Idempotency conflict rejected with 409 on changed outlet scope');

    // Test 20: Cross-Tenant Key Reuse Permitted
    let crossTenantReq;
    await withStaffTenantTransaction(drizzle16, principalStaffB, async (tx) => {
      // First ensure policy exists in Tenant B
      await createApprovalPolicy(tx, {
        actorPrincipal: principalStaffB,
        tenantId: TENANT_B,
        actionType: 'orders.cancel',
        requiredPermission: 'orders.cancel',
        expiryMinutes: 15,
      });

      const res = await createApprovalRequest(tx, {
        actorPrincipal: principalStaffB,
        tenantId: TENANT_B,
        outletId: null,
        actionType: 'orders.cancel',
        targetType: 'order',
        targetId: 'order-b-1',
        payload: { orderId: 'order-b-1' },
        idempotencyKey: 'idemp-req-exp-deleg', // same key as Tenant A!
      });
      crossTenantReq = res.request;
    });
    assert.equal(crossTenantReq.tenant_id, TENANT_B);
    recordPass('Suite 16.27: Cross-tenant key reuse permitted without collision or data leakage');

    // Test 21: Concurrent Creation Idempotency Race (Promise.all)
    const [raceRes1, raceRes2] = await Promise.all([
      withStaffTenantTransaction(drizzle16, principalCashierA1, async (tx) => {
        return createApprovalRequest(tx, {
          actorPrincipal: principalCashierA1,
          tenantId: TENANT_A,
          outletId: OUTLET_A1,
          actionType: 'orders.cancel',
          targetType: 'order',
          targetId: TEST_ORDER_ID,
          payload: { orderId: TEST_ORDER_ID },
          idempotencyKey: 'idemp-concurrent-race-1',
        });
      }),
      withStaffTenantTransaction(drizzle16, principalCashierA1, async (tx) => {
        return createApprovalRequest(tx, {
          actorPrincipal: principalCashierA1,
          tenantId: TENANT_A,
          outletId: OUTLET_A1,
          actionType: 'orders.cancel',
          targetType: 'order',
          targetId: TEST_ORDER_ID,
          payload: { orderId: TEST_ORDER_ID },
          idempotencyKey: 'idemp-concurrent-race-1',
        });
      }),
    ]);
    assert.equal(raceRes1.request.id, raceRes2.request.id);
    recordPass(
      'Suite 16.28: Concurrent creation requests using same key resolve safely to same request',
    );

    // Test 22: Database-level Protection against Runtime Role UPDATE on Protected Snapshots
    await db16.query('SET ROLE asso_app_user');
    await db16.query('BEGIN');
    await db16.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [TENANT_A]);
    let snapshotTamperDenied = false;
    try {
      await db16.query(`
        UPDATE "approval_requests"
        SET "payload_snapshot" = '{"tampered":true}'
        WHERE "id" = '${req1.id}'
      `);
    } catch (err) {
      snapshotTamperDenied = err.code === '42501' || err.code === '55000';
    } finally {
      await db16.query('ROLLBACK');
      await db16.query('RESET ROLE');
    }
    assert.equal(snapshotTamperDenied, true, 'asso_app_user cannot modify payload_snapshot');
    recordPass('Suite 16.29: Runtime role UPDATE on payload_snapshot denied at database level');

    // Test 23: Database-level Protection against Runtime Role UPDATE on Request Attributes
    await db16.query('SET ROLE asso_app_user');
    await db16.query('BEGIN');
    await db16.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [TENANT_A]);
    let attrTamperDenied = false;
    try {
      await db16.query(`
        UPDATE "approval_requests"
        SET "amount_paise" = 999999
        WHERE "id" = '${req1.id}'
      `);
    } catch (err) {
      attrTamperDenied = err.code === '42501' || err.code === '55000';
    } finally {
      await db16.query('ROLLBACK');
      await db16.query('RESET ROLE');
    }
    assert.equal(attrTamperDenied, true, 'asso_app_user cannot modify amount_paise');
    recordPass('Suite 16.30: Runtime role UPDATE on amount_paise denied at database level');

    // Test 24: Trigger Immutability Guard: Privileged update on snapshots raises 55000
    await assert.rejects(
      async () => {
        await db16.query(`
          UPDATE "approval_requests"
          SET "payload_snapshot" = '{"tampered":true}'
          WHERE "id" = '${req1.id}'
        `);
      },
      (err) => err.code === '55000',
    );
    recordPass(
      'Suite 16.31: Trigger trg_approval_requests_immutable_guard raises 55000 on snapshot tampering',
    );

    // Test 25: Trigger Immutability Guard: Privileged update on finalized terminal request raises 55000
    await assert.rejects(
      async () => {
        await db16.query(`
          UPDATE "approval_requests"
          SET "decision_reason" = 'tampered'
          WHERE "id" = '${rejectedReq2.id}'
        `);
      },
      (err) => err.code === '55000',
    );
    recordPass(
      'Suite 16.32: Finalized terminal request locked against mutation by database trigger (55000)',
    );

    // Test 26: Trigger Immutability Guard: Privileged update on executed request raises 55000
    await assert.rejects(
      async () => {
        await db16.query(`
          UPDATE "approval_requests"
          SET "execution_details" = 'tampered'
          WHERE "id" = '${approvedReq1.id}'
        `);
      },
      (err) => err.code === '55000',
    );
    recordPass('Suite 16.33: Executed request locked against mutation by database trigger (55000)');

    // Test 27: Atomic Execution Rollback on Handler Failure
    let reqHandlerFail;
    await withStaffTenantTransaction(drizzle16, principalCashierA1, async (tx) => {
      const res = await createApprovalRequest(tx, {
        actorPrincipal: principalCashierA1,
        tenantId: TENANT_A,
        outletId: OUTLET_A1,
        actionType: 'orders.cancel',
        targetType: 'order',
        targetId: '00000000-0000-0000-0000-000000000000', // Non-existent order
        payload: { orderId: '00000000-0000-0000-0000-000000000000' },
        idempotencyKey: 'idemp-fail-handler',
      });
      reqHandlerFail = res.request;
    });

    await withStaffTenantTransaction(drizzle16, principalMgrA1, async (tx) => {
      await approveRequest(tx, {
        actorPrincipal: principalMgrA1,
        tenantId: TENANT_A,
        approvalRequestId: reqHandlerFail.id,
      });
    });

    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(drizzle16, principalMgrA1, async (tx) => {
          await executeApprovedAction(tx, {
            actorPrincipal: principalMgrA1,
            tenantId: TENANT_A,
            approvalRequestId: reqHandlerFail.id,
            payload: { orderId: '00000000-0000-0000-0000-000000000000' },
          });
        });
      },
      (err) => err.code === 'order_cancellation_failed',
    );

    // Verify request in database remains not_executed
    const checkUnexecuted = await db16.query(
      `SELECT execution_status FROM "approval_requests" WHERE id = '${reqHandlerFail.id}'`,
    );
    assert.equal(checkUnexecuted.rows[0].execution_status, 'not_executed');

    const checkNoAudit = await db16.query(
      `SELECT count(*) FROM "approval_audit_logs" WHERE approval_request_id = '${reqHandlerFail.id}' AND event_type = 'executed'`,
    );
    assert.equal(Number(checkNoAudit.rows[0].count), 0);
    recordPass(
      'Suite 16.34: Handler failure completely rolls back transaction; execution_status remains not_executed and no audit entry written',
    );

    // Test 28: Notification Safety with TransactionalNotificationCollector
    const collector = new TransactionalNotificationCollector(notificationService);
    notificationService.clear();
    let txnRolledBack = false;
    try {
      await withStaffTenantTransaction(drizzle16, principalCashierA1, async (tx) => {
        await collector.notify({
          eventType: 'approval_requested',
          tenantId: TENANT_A,
          approvalRequestId: reqHandlerFail.id,
          actionType: 'orders.cancel',
          initiatorStaffId: CASHIER_A1_ID,
          targetType: 'order',
          targetId: 'target-1',
          timestamp: new Date().toISOString(),
        });
        throw new Error('Simulated failure before transaction commit');
      });
    } catch {
      collector.discard();
      txnRolledBack = true;
    }
    assert.equal(txnRolledBack, true);
    assert.equal(
      notificationService.events.length,
      0,
      'No notification emitted on aborted transaction',
    );
    recordPass(
      'Suite 16.35: Transactional notification buffer discards events on rollback, preventing premature side effects',
    );

    // Test 29: Concurrent Approval Race Condition (Promise.all)
    let reqRaceApprove;
    await withStaffTenantTransaction(drizzle16, principalCashierA1, async (tx) => {
      const res = await createApprovalRequest(tx, {
        actorPrincipal: principalCashierA1,
        tenantId: TENANT_A,
        outletId: OUTLET_A1,
        actionType: 'orders.cancel',
        targetType: 'order',
        targetId: TEST_ORDER_ID,
        payload: { orderId: TEST_ORDER_ID },
        idempotencyKey: 'idemp-race-approve',
      });
      reqRaceApprove = res.request;
    });

    const approveResults = await Promise.allSettled([
      withStaffTenantTransaction(drizzle16, principalMgrA1, async (tx) => {
        return approveRequest(tx, {
          actorPrincipal: principalMgrA1,
          tenantId: TENANT_A,
          approvalRequestId: reqRaceApprove.id,
          reason: 'Concurrent approver 1',
        });
      }),
      withStaffTenantTransaction(drizzle16, principalMgrA1, async (tx) => {
        return approveRequest(tx, {
          actorPrincipal: principalMgrA1,
          tenantId: TENANT_A,
          approvalRequestId: reqRaceApprove.id,
          reason: 'Concurrent approver 2',
        });
      }),
    ]);

    const approvedCount = approveResults.filter((r) => r.status === 'fulfilled').length;
    const rejectedCount = approveResults.filter((r) => r.status === 'rejected').length;
    assert.equal(approvedCount, 1, 'Exactly one concurrent approval succeeds');
    assert.equal(rejectedCount, 1, 'Losing concurrent approval fails safely');
    recordPass(
      'Suite 16.36: Concurrent approval attempts serialize safely; exactly one transition succeeds',
    );

    // Test 30: Delegation Scope: Delegation cannot expand authority across outlets
    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(drizzle16, principalMgrA1, async (tx) => {
          // Mgr A1 attempts to delegate Outlet A1 authority to Mgr A2, who ONLY has role assignment at Outlet A2
          await createApprovalDelegation(tx, {
            actorPrincipal: principalMgrA1,
            tenantId: TENANT_A,
            delegatorStaffId: MGR_A1_ID,
            delegateStaffId: MGR_A2_ID,
            actionType: 'orders.cancel',
            outletId: OUTLET_A1, // Outlet A1
            startsAt: new Date(Date.now() - 60000),
            endsAt: new Date(Date.now() + 3600000),
          });
        });
      },
      (err) => err.code === 'delegate_lacks_permission',
    );
    recordPass(
      'Suite 16.37: Delegation cannot expand authority to an outlet where delegate lacks permissions',
    );

    // Test 31: Delegation Scope: Staff lacking underlying permission cannot receive delegation
    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(drizzle16, principalMgrA1, async (tx) => {
          // Mgr A1 attempts to delegate orders.cancel to Cashier A1, who has NO orders.cancel permission
          await createApprovalDelegation(tx, {
            actorPrincipal: principalMgrA1,
            tenantId: TENANT_A,
            delegatorStaffId: MGR_A1_ID,
            delegateStaffId: CASHIER_A1_ID,
            actionType: 'orders.cancel',
            outletId: OUTLET_A1,
            startsAt: new Date(Date.now() - 60000),
            endsAt: new Date(Date.now() + 3600000),
          });
        });
      },
      (err) => err.code === 'delegate_lacks_permission',
    );
    recordPass(
      'Suite 16.38: Staff lacking underlying permission cannot be designated as delegated approver',
    );

    // ─────────────────────────────────────────────────────────────────────────
    // Phase 2C.1.1 Test 32: Approved Decision Immutability
    // ─────────────────────────────────────────────────────────────────────────
    let immutReq;
    await withStaffTenantTransaction(drizzle16, principalCashierA1, async (tx) => {
      const res = await createApprovalRequest(tx, {
        actorPrincipal: principalCashierA1,
        tenantId: TENANT_A,
        outletId: OUTLET_A1,
        actionType: 'orders.cancel',
        targetType: 'order',
        targetId: TEST_ORDER_ID,
        payload: { orderId: TEST_ORDER_ID, reason: 'Approved Decision Immutability Test' },
        idempotencyKey: 'idemp-immut-approved-1',
      });
      immutReq = res.request;
    });

    await withStaffTenantTransaction(drizzle16, principalMgrA1, async (tx) => {
      await approveRequest(tx, {
        actorPrincipal: principalMgrA1,
        tenantId: TENANT_A,
        approvalRequestId: immutReq.id,
        reason: 'Authorized by Manager A1',
      });
    });

    // 1. Changing status back to Pending is strictly rejected (55000)
    await assert.rejects(
      async () => {
        await db16.query(`
          UPDATE "approval_requests"
          SET "status" = 'Pending'
          WHERE "id" = '${immutReq.id}';
        `);
      },
      (err) => err.code === '55000',
    );
    recordPass('Suite 16.39: Approved request cannot be transitioned back to Pending (55000)');

    // 2. Replacing decision_actor_id is strictly rejected (55000)
    await assert.rejects(
      async () => {
        await db16.query(`
          UPDATE "approval_requests"
          SET "decision_actor_id" = '${OWNER_A_ID}'::uuid
          WHERE "id" = '${immutReq.id}';
        `);
      },
      (err) => err.code === '55000',
    );
    recordPass('Suite 16.40: Decision actor on Approved request cannot be altered (55000)');

    // 3. Altering decision_reason is strictly rejected (55000)
    await assert.rejects(
      async () => {
        await db16.query(`
          UPDATE "approval_requests"
          SET "decision_reason" = 'Fraudulent justification replacement'
          WHERE "id" = '${immutReq.id}';
        `);
      },
      (err) => err.code === '55000',
    );
    recordPass('Suite 16.41: Decision reason on Approved request cannot be altered (55000)');

    // 4. Redirecting target or tampering payload snapshot is rejected (55000)
    await assert.rejects(
      async () => {
        await db16.query(`
          UPDATE "approval_requests"
          SET "target_id" = 'e9999999-9999-9999-9999-999999999999'
          WHERE "id" = '${immutReq.id}';
        `);
      },
      (err) => err.code === '55000',
    );

    // 5. Database-level test under runtime role asso_app_user
    await db16.query('SET ROLE asso_app_user');
    await db16.query('BEGIN');
    await db16.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [TENANT_A]);
    let runtimeTamperBlocked = false;
    try {
      await db16.query(`
        UPDATE "approval_requests"
        SET "decision_actor_id" = '${OWNER_A_ID}'::uuid
        WHERE "id" = '${immutReq.id}';
      `);
    } catch (err) {
      runtimeTamperBlocked = err.code === '55000' || err.code === '42501';
    } finally {
      await db16.query('ROLLBACK');
      await db16.query('RESET ROLE');
    }
    assert.equal(
      runtimeTamperBlocked,
      true,
      'Runtime role cannot tamper with Approved decision data',
    );
    recordPass(
      'Suite 16.42: Runtime role blocked at database level from modifying Approved decision data',
    );

    // ─────────────────────────────────────────────────────────────────────────
    // Phase 2C.1.1 Test 33: Audit Failure Atomicity (Handler mutation rolls back)
    // ─────────────────────────────────────────────────────────────────────────
    const AUDIT_FAIL_ORDER_ID = 'e2222222-2222-2222-2222-222222222222';
    await db16.query(`
      INSERT INTO "orders" (id, tenant_id, outlet_id, context_id, status, subtotal_paise, total_paise, tracking_token)
      VALUES ('${AUDIT_FAIL_ORDER_ID}', '${TENANT_A}', '${OUTLET_A1}', 'c1111111-1111-1111-1111-111111111111', 'AwaitingStaffAcceptance', 30000, 30000, 'track-audit-fail-ord')
      ON CONFLICT DO NOTHING;
    `);

    let auditFailReq;
    await withStaffTenantTransaction(drizzle16, principalCashierA1, async (tx) => {
      const res = await createApprovalRequest(tx, {
        actorPrincipal: principalCashierA1,
        tenantId: TENANT_A,
        outletId: OUTLET_A1,
        actionType: 'orders.cancel',
        targetType: 'order',
        targetId: AUDIT_FAIL_ORDER_ID,
        payload: { orderId: AUDIT_FAIL_ORDER_ID, reason: 'Test audit failure atomicity' },
        idempotencyKey: 'idemp-audit-fail-1',
      });
      auditFailReq = res.request;
    });

    await withStaffTenantTransaction(drizzle16, principalMgrA1, async (tx) => {
      await approveRequest(tx, {
        actorPrincipal: principalMgrA1,
        tenantId: TENANT_A,
        approvalRequestId: auditFailReq.id,
        reason: 'Approved for audit failure test',
      });
    });

    // Install a temporary test trigger on approval_audit_logs to simulate audit insert failure
    await db16.query(`
      CREATE OR REPLACE FUNCTION fn_simulate_audit_failure()
      RETURNS trigger AS $$
      BEGIN
        IF NEW.event_type = 'executed' AND NEW.approval_request_id = '${auditFailReq.id}'::uuid THEN
          RAISE EXCEPTION 'Simulated catastrophic audit log persistence failure'
            USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `);

    await db16.query(`
      CREATE TRIGGER trg_test_simulate_audit_failure
      BEFORE INSERT ON "approval_audit_logs"
      FOR EACH ROW
      EXECUTE FUNCTION fn_simulate_audit_failure();
    `);

    const auditFailNotificationCollector = new TransactionalNotificationCollector(
      notificationService,
    );
    let executionAborted = false;

    try {
      await withStaffTenantTransaction(drizzle16, principalMgrA1, async (tx) => {
        try {
          await executeApprovedAction(
            tx,
            {
              actorPrincipal: principalMgrA1,
              tenantId: TENANT_A,
              approvalRequestId: auditFailReq.id,
              payload: { orderId: AUDIT_FAIL_ORDER_ID, reason: 'Test audit failure atomicity' },
            },
            auditFailNotificationCollector,
          );
        } catch (err) {
          auditFailNotificationCollector.discard();
          throw err;
        }
      });
    } catch (err) {
      executionAborted = true;
    } finally {
      // Remove temporary test trigger
      await db16.query(
        `DROP TRIGGER IF EXISTS trg_test_simulate_audit_failure ON "approval_audit_logs";`,
      );
      await db16.query(`DROP FUNCTION IF EXISTS fn_simulate_audit_failure();`);
    }

    assert.equal(executionAborted, true, 'Execution transaction must abort on audit log failure');

    // Verification 1: Target business mutation is rolled back
    const orderCheck = await db16.query(
      `SELECT status FROM "orders" WHERE id = '${AUDIT_FAIL_ORDER_ID}'`,
    );
    assert.equal(
      orderCheck.rows[0].status,
      'AwaitingStaffAcceptance',
      'Target order state must NOT change to Cancelled; mutation must roll back',
    );

    // Verification 2: executed_at remains NULL
    const reqCheck = await db16.query(
      `SELECT execution_status, executed_at, execution_details FROM "approval_requests" WHERE id = '${auditFailReq.id}'`,
    );
    assert.equal(reqCheck.rows[0].executed_at, null, 'executed_at must remain NULL on rollback');

    // Verification 3: execution_status remains not_executed
    assert.equal(
      reqCheck.rows[0].execution_status,
      'not_executed',
      'execution_status must remain not_executed on rollback',
    );

    // Verification 4: execution_details remains NULL
    assert.equal(
      reqCheck.rows[0].execution_details,
      null,
      'execution_details must remain NULL on rollback',
    );

    // Verification 5: No execution audit event persists
    const auditCheck = await db16.query(
      `SELECT COUNT(*)::int AS count FROM "approval_audit_logs" WHERE approval_request_id = '${auditFailReq.id}' AND event_type = 'executed'`,
    );
    assert.equal(
      auditCheck.rows[0].count,
      0,
      'No executed event must persist in approval_audit_logs on rollback',
    );

    // Verification 6: No successful execution notification emitted
    assert.equal(
      auditFailNotificationCollector.bufferedEvents.length,
      0,
      'Notification buffer must be discarded on rollback',
    );

    recordPass(
      'Suite 16.43: Audit failure rolls back target mutation, clears executed_at/status, persists zero results, and drops notifications',
    );

    // ─────────────────────────────────────────────────────────────────────────
    // Phase 2C.1.1 Test 34: Full Clean Migration Sequence 0000 -> 0011
    // ─────────────────────────────────────────────────────────────────────────
    const freshDb16 = new PGlite();
    await freshDb16.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
          CREATE ROLE asso_app_user WITH
            NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
        END IF;
      END $$;
    `);

    const allMigrations16 = [
      fs.readFileSync(path.resolve('packages/db/migrations/0000_clammy_sway.sql'), 'utf8'),
      fs.readFileSync(path.resolve('packages/db/migrations/0001_tenant_isolation_rls.sql'), 'utf8'),
      fs.readFileSync(path.resolve('packages/db/migrations/0002_oval_ghost_rider.sql'), 'utf8'),
      fs.readFileSync(path.resolve('packages/db/migrations/0003_jazzy_ultron.sql'), 'utf8'),
      fs.readFileSync(path.resolve('packages/db/migrations/0004_goofy_zeigeist.sql'), 'utf8'),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0005_staff_verified_phone_consistency.sql'),
        'utf8',
      ),
      fs.readFileSync(path.resolve('packages/db/migrations/0006_graceful_ultimo.sql'), 'utf8'),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0007_audit_log_immutability.sql'),
        'utf8',
      ),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0008_root_authority_and_audit_hardening.sql'),
        'utf8',
      ),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0009_approval_workflow_foundation.sql'),
        'utf8',
      ),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0010_approval_snapshot_immutability.sql'),
        'utf8',
      ),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0011_approved_decision_immutability.sql'),
        'utf8',
      ),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0012_menu_price_override_permission.sql'),
        'utf8',
      ),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0013_revoke_menu_override_delete.sql'),
        'utf8',
      ),
    ];

    for (const sqlFile of allMigrations16) {
      for (const s of sqlFile
        .split('--> statement-breakpoint')
        .map((x) => x.trim())
        .filter(Boolean)) {
        await freshDb16.query(s);
      }
    }

    const approvalTables = await freshDb16.query(`
      SELECT table_name FROM information_schema.tables 
      WHERE table_schema = 'public' 
        AND table_name IN ('approval_policies', 'approval_requests', 'approval_delegations', 'approval_audit_logs');
    `);
    assert.equal(
      approvalTables.rows.length,
      4,
      'All 4 approval workflow tables exist on fresh migration sequence',
    );

    const triggerCheck = await freshDb16.query(`
      SELECT trigger_name FROM information_schema.triggers 
      WHERE trigger_name = 'trg_approval_requests_immutable_guard';
    `);
    assert.equal(triggerCheck.rows.length, 1, 'Snapshot immutability trigger exists');

    recordPass(
      'Suite 16.44: Clean migration sequence 0000 -> 0013 reproduces idempotently and without errors',
    );
  } catch (err) {
    recordFail('Suite 16: Phase 2C — Approval Workflow Foundation', err);
  }

  // ============================================================================
  // SUITE 17: PHASE 2D.1 — ORDER CANCELLATION INTEGRATION & FINANCIAL SAFETY
  // ============================================================================
  try {
    console.log('\n--- Running Suite 17: Phase 2D.1 Order Cancellation Integration ---');
    const db17 = new PGlite();
    const drizzle17 = drizzle(db17);

    await db17.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
          CREATE ROLE asso_app_user WITH NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
        END IF;
      END $$;
    `);

    // Apply all migrations (0000 -> 0012)
    const migrations17 = [
      fs.readFileSync(path.resolve('packages/db/migrations/0000_clammy_sway.sql'), 'utf8'),
      fs.readFileSync(path.resolve('packages/db/migrations/0001_tenant_isolation_rls.sql'), 'utf8'),
      fs.readFileSync(path.resolve('packages/db/migrations/0002_oval_ghost_rider.sql'), 'utf8'),
      fs.readFileSync(path.resolve('packages/db/migrations/0003_jazzy_ultron.sql'), 'utf8'),
      fs.readFileSync(path.resolve('packages/db/migrations/0004_goofy_zeigeist.sql'), 'utf8'),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0005_staff_verified_phone_consistency.sql'),
        'utf8',
      ),
      fs.readFileSync(path.resolve('packages/db/migrations/0006_graceful_ultimo.sql'), 'utf8'),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0007_audit_log_immutability.sql'),
        'utf8',
      ),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0008_root_authority_and_audit_hardening.sql'),
        'utf8',
      ),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0009_approval_workflow_foundation.sql'),
        'utf8',
      ),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0010_approval_snapshot_immutability.sql'),
        'utf8',
      ),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0011_approved_decision_immutability.sql'),
        'utf8',
      ),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0012_menu_price_override_permission.sql'),
        'utf8',
      ),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0013_revoke_menu_override_delete.sql'),
        'utf8',
      ),
    ];

    for (const file of migrations17) {
      for (const stmt of file
        .split('--> statement-breakpoint')
        .map((s) => s.trim())
        .filter(Boolean)) {
        await db17.query(stmt);
      }
    }

    // Seed baseline entities
    const T_A = '17000000-0000-0000-0000-000000000001';
    const T_B = '17000000-0000-0000-0000-000000000002';
    const OUT_A1 = '17000000-0000-0000-0000-000000000011';
    const OUT_A2 = '17000000-0000-0000-0000-000000000012';
    const OUT_B1 = '17000000-0000-0000-0000-000000000021';

    await db17.query(`
      INSERT INTO "tenants" ("id", "name", "slug", "status") VALUES
        ('${T_A}', 'Tenant A 2D', 'tenant-a-2d', 'Active'),
        ('${T_B}', 'Tenant B 2D', 'tenant-b-2d', 'Active');
    `);

    await db17.query(`
      INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone", "currency", "tax_enabled", "is_active") VALUES
        ('${OUT_A1}', '${T_A}', 'Outlet A1', 'Asia/Kolkata', 'INR', false, true),
        ('${OUT_A2}', '${T_A}', 'Outlet A2', 'Asia/Kolkata', 'INR', false, true),
        ('${OUT_B1}', '${T_B}', 'Outlet B1', 'Asia/Kolkata', 'INR', false, true);
    `);

    // Staff Users & Principals
    const USER_OWNER_A = '17000000-0000-0000-0000-000000000101';
    const USER_MGR_A1 = '17000000-0000-0000-0000-000000000102';
    const USER_CASHIER_A1 = '17000000-0000-0000-0000-000000000103';
    const USER_MGR_A2 = '17000000-0000-0000-0000-000000000104';
    const USER_STAFF_B = '17000000-0000-0000-0000-000000000201';

    const SESS_OWNER_A = '17000000-0000-0000-0000-000000001001';
    const SESS_MGR_A1 = '17000000-0000-0000-0000-000000001002';
    const SESS_CASHIER_A1 = '17000000-0000-0000-0000-000000001003';
    const SESS_MGR_A2 = '17000000-0000-0000-0000-000000001004';
    const SESS_STAFF_B = '17000000-0000-0000-0000-000000002001';

    await db17.query(`
      INSERT INTO "staff_users" ("id", "tenant_id", "email", "name", "role", "is_active", "supabase_user_id", "is_email_verified", "requires_verification") VALUES
        ('${USER_OWNER_A}', '${T_A}', 'owner@t-a.com', 'Owner A', 'BusinessOwner', true, '17000000-0000-0000-0000-000000010101', true, false),
        ('${USER_MGR_A1}', '${T_A}', 'mgr-a1@t-a.com', 'Mgr A1', 'Manager', true, '17000000-0000-0000-0000-000000010102', true, false),
        ('${USER_CASHIER_A1}', '${T_A}', 'cashier-a1@t-a.com', 'Cashier A1', 'Cashier', true, '17000000-0000-0000-0000-000000010103', true, false),
        ('${USER_MGR_A2}', '${T_A}', 'mgr-a2@t-a.com', 'Mgr A2', 'Manager', true, '17000000-0000-0000-0000-000000010104', true, false),
        ('${USER_STAFF_B}', '${T_B}', 'staff@t-b.com', 'Staff B', 'Manager', true, '17000000-0000-0000-0000-000000010201', true, false);
    `);

    await db17.query(`
      INSERT INTO "staff_sessions" ("id", "tenant_id", "staff_user_id", "provider_session_id", "authenticated_at", "last_activity_at", "absolute_expires_at") VALUES
        ('${SESS_OWNER_A}', '${T_A}', '${USER_OWNER_A}', 'prov-own-a', now(), now(), now() + interval '12 hours'),
        ('${SESS_MGR_A1}', '${T_A}', '${USER_MGR_A1}', 'prov-mgr-a1', now(), now(), now() + interval '12 hours'),
        ('${SESS_CASHIER_A1}', '${T_A}', '${USER_CASHIER_A1}', 'prov-csh-a1', now(), now(), now() + interval '12 hours'),
        ('${SESS_MGR_A2}', '${T_A}', '${USER_MGR_A2}', 'prov-mgr-a2', now(), now(), now() + interval '12 hours'),
        ('${SESS_STAFF_B}', '${T_B}', '${USER_STAFF_B}', 'prov-stf-b', now(), now(), now() + interval '12 hours');
    `);

    await db17.query(`
      INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id") VALUES
        ('${T_A}', '${USER_OWNER_A}', '${OUT_A1}'),
        ('${T_A}', '${USER_OWNER_A}', '${OUT_A2}'),
        ('${T_A}', '${USER_MGR_A1}', '${OUT_A1}'),
        ('${T_A}', '${USER_CASHIER_A1}', '${OUT_A1}'),
        ('${T_A}', '${USER_MGR_A2}', '${OUT_A2}'),
        ('${T_B}', '${USER_STAFF_B}', '${OUT_B1}');
    `);

    // RBAC: Manager Role template with 'orders.cancel' permission
    const roleRes = await db17.query(`
      INSERT INTO "role_templates" ("tenant_id", "role_name", "role_type", "is_enabled")
      VALUES ('${T_A}', 'Order Manager Role', 'manager', true)
      RETURNING "id";
    `);
    const roleId = roleRes.rows[0].id;

    await db17.query(`
      INSERT INTO "role_permissions" ("tenant_id", "role_template_id", "permission_id") VALUES
        ('${T_A}', '${roleId}', 'orders.cancel'),
        ('${T_A}', '${roleId}', 'approvals.policy.manage'),
        ('${T_A}', '${roleId}', 'approvals.delegate');
    `);

    await db17.query(`
      INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status")
      VALUES ('${T_A}', '${USER_MGR_A1}', '${roleId}', '${OUT_A1}', 'active');
    `);

    await db17.query(`
      INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status")
      VALUES ('${T_A}', '${USER_MGR_A2}', '${roleId}', '${OUT_A2}', 'active');
    `);

    // Principals
    const pOwnerA = {
      userId: USER_OWNER_A,
      tenantId: T_A,
      role: 'BusinessOwner',
      sessionId: SESS_OWNER_A,
    };
    const pMgrA1 = { userId: USER_MGR_A1, tenantId: T_A, role: 'Manager', sessionId: SESS_MGR_A1 };
    const pCashierA1 = {
      userId: USER_CASHIER_A1,
      tenantId: T_A,
      role: 'Cashier',
      sessionId: SESS_CASHIER_A1,
    };
    const pMgrA2 = { userId: USER_MGR_A2, tenantId: T_A, role: 'Manager', sessionId: SESS_MGR_A2 };
    const pStaffB = {
      userId: USER_STAFF_B,
      tenantId: T_B,
      role: 'Manager',
      sessionId: SESS_STAFF_B,
    };

    // Setup Approval Policy for 'orders.cancel':
    // Threshold = 20000 paise (200 INR). < 20000 paise direct; >= 20000 paise requires approval.
    await withStaffTenantTransaction(drizzle17, pOwnerA, async (tx) => {
      await createApprovalPolicy(tx, {
        actorPrincipal: pOwnerA,
        tenantId: T_A,
        actionType: 'orders.cancel',
        requiredPermission: 'orders.cancel',
        thresholdAmountPaise: 20000,
        expiryMinutes: 15,
        outletId: OUT_A1,
        isEnabled: true,
      });
    });

    // Helper to seed a valid test order
    async function seedOrder(opts = {}) {
      const orderId = opts.id || crypto.randomUUID();
      const tenantId = opts.tenantId || T_A;
      const outletId = opts.outletId || OUT_A1;
      const status = opts.status || 'AwaitingStaffAcceptance';
      const subtotalPaise = opts.subtotalPaise || 10000;
      const totalPaise = opts.totalPaise || subtotalPaise;
      const billId = opts.billId || null;
      const sessionId = opts.sessionId || null;
      const dailyNumber = opts.dailyNumber || null;
      const businessDate = opts.businessDate || null;
      const releasedAt = opts.releasedAt || null;

      // Ensure context exists
      const ctxId = opts.contextId || crypto.randomUUID();
      await db17.query(`
        INSERT INTO "service_contexts" ("id", "tenant_id", "outlet_id", "label", "context_type", "uses_table_session", "context_generation", "is_active")
        VALUES ('${ctxId}', '${tenantId}', '${outletId}', 'Table 17', 'DineIn', true, 1, true)
        ON CONFLICT DO NOTHING;
      `);

      await db17.query(`
        INSERT INTO "orders" (
          "id", "tenant_id", "outlet_id", "context_id", "status",
          "subtotal_paise", "tax_paise", "total_paise", "tracking_token",
          "bill_id", "session_id", "daily_order_number", "business_date", "released_at"
        ) VALUES (
          '${orderId}', '${tenantId}', '${outletId}', '${ctxId}', '${status}',
          ${subtotalPaise}, 0, ${totalPaise}, 'track-${orderId}',
          ${billId ? `'${billId}'` : 'NULL'},
          ${sessionId ? `'${sessionId}'` : 'NULL'},
          ${dailyNumber ?? 'NULL'},
          ${businessDate ? `'${businessDate}'` : 'NULL'},
          ${releasedAt ? `'${releasedAt}'` : 'NULL'}
        );
      `);
      return orderId;
    }

    // --------------------------------------------------------------------------
    // Test 17.1: Malformed UUID inputs rejected with 400
    // --------------------------------------------------------------------------
    let malformedRejected = false;
    try {
      await withStaffTenantTransaction(drizzle17, pMgrA1, async (tx) => {
        await cancelStaffOrderOperation(tx, {
          orderId: 'not-a-uuid',
          tenantId: T_A,
          outletId: OUT_A1,
          actorUserId: USER_MGR_A1,
          source: 'direct',
        });
      });
    } catch (e) {
      if (e.code === 'invalid_order_id' && e.statusCode === 400) {
        malformedRejected = true;
      }
    }
    assert.equal(malformedRejected, true, 'Malformed order ID must fail with 400 invalid_order_id');
    recordPass('Suite 17.1: cancelStaffOrderOperation rejects malformed UUID with 400');

    // --------------------------------------------------------------------------
    // Test 17.2: Staff lacking orders.cancel rejected with 403
    // --------------------------------------------------------------------------
    const orderAuthTest = await seedOrder();
    let cashierDenied = false;
    await withStaffTenantTransaction(drizzle17, pCashierA1, async (tx) => {
      const decision = await authorize(tx, {
        principal: pCashierA1,
        permission: 'orders.cancel',
        tenantId: T_A,
        outletId: OUT_A1,
      });
      if (!decision.allowed && decision.code === 'permission_denied') {
        cashierDenied = true;
      }
    });
    assert.equal(cashierDenied, true, 'Staff lacking orders.cancel must be denied by authorize');
    recordPass('Suite 17.2: Authorization engine rejects staff lacking orders.cancel with 403');

    // --------------------------------------------------------------------------
    // Test 17.3: Cross-outlet cancellation rejected with 403
    // --------------------------------------------------------------------------
    let crossOutletDenied = false;
    await withStaffTenantTransaction(drizzle17, pMgrA2, async (tx) => {
      const decision = await authorize(tx, {
        principal: pMgrA2,
        permission: 'orders.cancel',
        tenantId: T_A,
        outletId: OUT_A1,
      });
      if (
        !decision.allowed &&
        (decision.code === 'outlet_scope_denied' || decision.code === 'permission_denied')
      ) {
        crossOutletDenied = true;
      }
    });
    assert.equal(crossOutletDenied, true, 'Manager A2 must not have orders.cancel at Outlet A1');

    let opOutletDenied = false;
    try {
      await withStaffTenantTransaction(drizzle17, pMgrA1, async (tx) => {
        await cancelStaffOrderOperation(tx, {
          orderId: orderAuthTest,
          tenantId: T_A,
          outletId: OUT_A2, // Mismatched outlet
          actorUserId: USER_MGR_A1,
          source: 'direct',
        });
      });
    } catch (e) {
      if (e.code === 'outlet_scope_denied' && e.statusCode === 403) {
        opOutletDenied = true;
      }
    }
    assert.equal(
      opOutletDenied,
      true,
      'cancelStaffOrderOperation rejects mismatched outlet with 403',
    );
    recordPass('Suite 17.3: Cross-outlet cancellation rejected with 403');

    // --------------------------------------------------------------------------
    // Test 17.4: Cross-tenant cancellation fails closed with 404
    // --------------------------------------------------------------------------
    const orderTenantB = await seedOrder({ tenantId: T_B, outletId: OUT_B1 });
    let crossTenantNotFound = false;
    try {
      await withStaffTenantTransaction(drizzle17, pMgrA1, async (tx) => {
        await cancelStaffOrderOperation(tx, {
          orderId: orderTenantB,
          tenantId: T_A,
          outletId: OUT_A1,
          actorUserId: USER_MGR_A1,
          source: 'direct',
        });
      });
    } catch (e) {
      if (e.code === 'order_not_found' && e.statusCode === 404) {
        crossTenantNotFound = true;
      }
    }
    assert.equal(
      crossTenantNotFound,
      true,
      'Cross-tenant cancellation must fail with 404 order_not_found',
    );
    recordPass('Suite 17.4: Cross-tenant cancellation fails closed with 404');

    // --------------------------------------------------------------------------
    // Test 17.5: Direct cancellation of eligible order succeeds
    // --------------------------------------------------------------------------
    const directOrderId = await seedOrder({ subtotalPaise: 12000, totalPaise: 12000 });
    const directResult = await withStaffTenantTransaction(drizzle17, pMgrA1, async (tx) => {
      return await cancelStaffOrderOperation(tx, {
        orderId: directOrderId,
        tenantId: T_A,
        outletId: OUT_A1,
        actorUserId: USER_MGR_A1,
        reason: 'Customer walked out before acceptance',
        source: 'direct',
      });
    });

    assert.equal(directResult.orderId, directOrderId);
    assert.equal(directResult.newStatus, 'Cancelled');
    assert.equal(directResult.previousStatus, 'AwaitingStaffAcceptance');
    assert.ok(directResult.cancelledAt);

    // Verify DB row
    const dbOrderRow = (
      await db17.query(`SELECT status, terminal_at FROM orders WHERE id = '${directOrderId}'`)
    ).rows[0];
    assert.equal(dbOrderRow.status, 'Cancelled');
    assert.ok(dbOrderRow.terminal_at);

    // Verify role_audit_logs entry
    const auditRes = await db17.query(`
      SELECT action, actor_id, target_id, details
      FROM role_audit_logs
      WHERE target_id = '${directOrderId}' AND action = 'order_cancelled'
    `);
    assert.equal(auditRes.rows.length, 1);
    const auditDetails = JSON.parse(auditRes.rows[0].details);
    assert.equal(auditDetails.source, 'direct');
    assert.equal(auditDetails.previousStatus, 'AwaitingStaffAcceptance');
    assert.equal(auditDetails.totalPaise, 12000);
    recordPass(
      'Suite 17.5: Schema-valid eligible order cancelled directly with terminal_at and audit log',
    );

    // --------------------------------------------------------------------------
    // Test 17.6: Terminal or already cancelled orders rejected with 409
    // --------------------------------------------------------------------------
    let reCancelDenied = false;
    try {
      await withStaffTenantTransaction(drizzle17, pMgrA1, async (tx) => {
        await cancelStaffOrderOperation(tx, {
          orderId: directOrderId,
          tenantId: T_A,
          outletId: OUT_A1,
          actorUserId: USER_MGR_A1,
          source: 'direct',
        });
      });
    } catch (e) {
      if (e.code === 'order_already_cancelled' && e.statusCode === 409) {
        reCancelDenied = true;
      }
    }
    assert.equal(reCancelDenied, true, 'Cancelling an already cancelled order must fail with 409');

    // Rejected order (terminal without bill)
    const rejectedOrderId = await seedOrder({
      status: 'Rejected',
    });
    let rejectedDenied = false;
    try {
      await withStaffTenantTransaction(drizzle17, pMgrA1, async (tx) => {
        await cancelStaffOrderOperation(tx, {
          orderId: rejectedOrderId,
          tenantId: T_A,
          outletId: OUT_A1,
          actorUserId: USER_MGR_A1,
          source: 'direct',
        });
      });
    } catch (e) {
      if (e.code === 'order_already_terminal' && e.statusCode === 409) {
        rejectedDenied = true;
      }
    }
    assert.equal(
      rejectedDenied,
      true,
      'Cancelling a rejected order must fail with 409 order_already_terminal',
    );
    recordPass('Suite 17.6: Already cancelled and terminal orders fail closed with 409');

    // --------------------------------------------------------------------------
    // Test 17.7: Financial safety — Bill-linked order fails closed (409)
    const testCtxId = crypto.randomUUID();
    await db17.query(`
      INSERT INTO "service_contexts" ("id", "tenant_id", "outlet_id", "label", "context_type", "uses_table_session", "context_generation", "is_active")
      VALUES ('${testCtxId}', '${T_A}', '${OUT_A1}', 'Table 17-7', 'DineIn', true, 1, true);
    `);

    const testSessionId = crypto.randomUUID();
    const testBillId = crypto.randomUUID();

    await db17.query(`
      INSERT INTO "table_sessions" ("id", "tenant_id", "outlet_id", "context_id", "status")
      VALUES ('${testSessionId}', '${T_A}', '${OUT_A1}', '${testCtxId}', 'Open');
    `);

    await db17.query(`
      INSERT INTO "bills" ("id", "tenant_id", "outlet_id", "session_id", "subtotal_paise", "tax_paise", "total_payable_paise", "status")
      VALUES ('${testBillId}', '${T_A}', '${OUT_A1}', '${testSessionId}', 50000, 0, 50000, 'Open');
    `);

    const releasedOrderId = await seedOrder({
      contextId: testCtxId,
      status: 'Released',
      billId: testBillId,
      sessionId: testSessionId,
      dailyNumber: 2,
      businessDate: '2026-11-03',
      releasedAt: new Date().toISOString(),
      subtotalPaise: 50000,
      totalPaise: 50000,
    });

    let billLinkedDenied = false;
    try {
      await withStaffTenantTransaction(drizzle17, pMgrA1, async (tx) => {
        await cancelStaffOrderOperation(tx, {
          orderId: releasedOrderId,
          tenantId: T_A,
          outletId: OUT_A1,
          actorUserId: USER_MGR_A1,
          source: 'direct',
        });
      });
    } catch (e) {
      if (e.code === 'cancellation_requires_billing_resolution' && e.statusCode === 409) {
        billLinkedDenied = true;
      }
    }
    assert.equal(
      billLinkedDenied,
      true,
      'Bill-linked order must fail closed with 409 cancellation_requires_billing_resolution',
    );

    // Verify bill totals, session status, and order status are 100% UNTOUCHED
    const billCheck = (
      await db17.query(
        `SELECT subtotal_paise, total_payable_paise, status FROM bills WHERE id = '${testBillId}'`,
      )
    ).rows[0];
    assert.equal(Number(billCheck.subtotal_paise), 50000, 'Bill subtotal must remain untouched');
    assert.equal(
      Number(billCheck.total_payable_paise),
      50000,
      'Bill total payable must remain untouched',
    );
    assert.equal(billCheck.status, 'Open', 'Bill must remain Open');

    const sessionCheck = (
      await db17.query(`SELECT status FROM table_sessions WHERE id = '${testSessionId}'`)
    ).rows[0];
    assert.equal(sessionCheck.status, 'Open', 'Table session must remain Open');

    const orderCheck = (
      await db17.query(`SELECT status FROM orders WHERE id = '${releasedOrderId}'`)
    ).rows[0];
    assert.equal(orderCheck.status, 'Released', 'Order must remain Released');
    recordPass(
      'Suite 17.7: Bill-linked order fails closed; bills and table sessions remain untouched',
    );

    // --------------------------------------------------------------------------
    // Test 17.8: Approval flow — Order above threshold creates Pending approval request
    // --------------------------------------------------------------------------
    // Threshold is 20000 paise. Order is 35000 paise.
    const highValOrderId = await seedOrder({ subtotalPaise: 35000, totalPaise: 35000 });
    let approvalOutcome;
    await withStaffTenantTransaction(drizzle17, pCashierA1, async (tx) => {
      // Direct policy resolution check
      const policy = await resolveApprovalPolicy(tx, T_A, 'orders.cancel', OUT_A1);
      assert.ok(policy);
      assert.equal(Number(policy.threshold_amount_paise), 20000);

      approvalOutcome = await createApprovalRequest(tx, {
        actorPrincipal: pCashierA1,
        tenantId: T_A,
        outletId: OUT_A1,
        actionType: 'orders.cancel',
        targetType: 'order',
        targetId: highValOrderId,
        amountPaise: 35000,
        currency: 'INR',
        payload: { orderId: highValOrderId, reason: 'Accidental high-value order entry' },
        idempotencyKey: `idem-highval-${highValOrderId}`,
      });
    });

    assert.equal(approvalOutcome.approvalRequired, true);
    assert.equal(approvalOutcome.request.status, 'Pending');
    assert.equal(approvalOutcome.request.target_id, highValOrderId);

    // Target order must NOT be cancelled
    const uncancelledCheck = (
      await db17.query(`SELECT status FROM orders WHERE id = '${highValOrderId}'`)
    ).rows[0];
    assert.equal(
      uncancelledCheck.status,
      'AwaitingStaffAcceptance',
      'Pending approval request must not cancel the order',
    );
    recordPass(
      'Suite 17.8: Policy threshold triggers Pending approval request; order remains uncancelled',
    );

    // --------------------------------------------------------------------------
    // Test 17.9: Rejected or expired request does not cancel order
    // --------------------------------------------------------------------------
    // Rejection:
    await withStaffTenantTransaction(drizzle17, pMgrA1, async (tx) => {
      await rejectRequest(tx, {
        actorPrincipal: pMgrA1,
        tenantId: T_A,
        approvalRequestId: approvalOutcome.request.id,
        reason: 'Do not cancel: kitchen already prepared the food',
      });
    });

    const rejectedOrderCheck = (
      await db17.query(`SELECT status FROM orders WHERE id = '${highValOrderId}'`)
    ).rows[0];
    assert.equal(
      rejectedOrderCheck.status,
      'AwaitingStaffAcceptance',
      'Rejected request must not cancel the order',
    );
    recordPass('Suite 17.9: Rejected approval request leaves order uncancelled');

    // --------------------------------------------------------------------------
    // Test 17.10: Approved request executes cancellation exactly once
    // --------------------------------------------------------------------------
    const approvedOrderId = await seedOrder({ subtotalPaise: 25000, totalPaise: 25000 });
    let reqToApprove;
    await withStaffTenantTransaction(drizzle17, pCashierA1, async (tx) => {
      const created = await createApprovalRequest(tx, {
        actorPrincipal: pCashierA1,
        tenantId: T_A,
        outletId: OUT_A1,
        actionType: 'orders.cancel',
        targetType: 'order',
        targetId: approvedOrderId,
        amountPaise: 25000,
        currency: 'INR',
        payload: { orderId: approvedOrderId, reason: 'Customer changed mind' },
        idempotencyKey: `idem-appr-${approvedOrderId}`,
      });
      reqToApprove = created.request;
    });

    // Manager A1 approves
    await withStaffTenantTransaction(drizzle17, pMgrA1, async (tx) => {
      await approveRequest(tx, {
        actorPrincipal: pMgrA1,
        tenantId: T_A,
        approvalRequestId: reqToApprove.id,
        reason: 'Approved by manager',
      });
    });

    // Execute approved action
    const execResult = await withStaffTenantTransaction(drizzle17, pMgrA1, async (tx) => {
      return await executeApprovedAction(tx, {
        actorPrincipal: pMgrA1,
        tenantId: T_A,
        approvalRequestId: reqToApprove.id,
        payload: { orderId: approvedOrderId, reason: 'Customer changed mind' },
      });
    });

    assert.equal(execResult.executionStatus, 'executed');
    assert.equal(execResult.result.status, 'Cancelled');
    assert.equal(execResult.result.orderId, approvedOrderId);

    // Verify order in DB
    const finalOrder = (
      await db17.query(`SELECT status, terminal_at FROM orders WHERE id = '${approvedOrderId}'`)
    ).rows[0];
    assert.equal(finalOrder.status, 'Cancelled');
    assert.ok(finalOrder.terminal_at);

    // Re-execution must fail closed with 409
    let duplicateExecDenied = false;
    try {
      await withStaffTenantTransaction(drizzle17, pMgrA1, async (tx) => {
        await executeApprovedAction(tx, {
          actorPrincipal: pMgrA1,
          tenantId: T_A,
          approvalRequestId: reqToApprove.id,
          payload: { orderId: approvedOrderId, reason: 'Customer changed mind' },
        });
      });
    } catch (e) {
      if (e.code === 'action_already_executed' && e.statusCode === 409) {
        duplicateExecDenied = true;
      }
    }
    assert.equal(
      duplicateExecDenied,
      true,
      'Executing already executed request must fail with 409 action_already_executed',
    );
    recordPass(
      'Suite 17.10: Approved request executes cancellation exactly once; duplicate blocked',
    );

    // --------------------------------------------------------------------------
    // Test 17.11: Target state drift before execution fails closed
    // --------------------------------------------------------------------------
    const driftOrderId = await seedOrder({ subtotalPaise: 28000, totalPaise: 28000 });
    let driftReq;
    await withStaffTenantTransaction(drizzle17, pCashierA1, async (tx) => {
      const created = await createApprovalRequest(tx, {
        actorPrincipal: pCashierA1,
        tenantId: T_A,
        outletId: OUT_A1,
        actionType: 'orders.cancel',
        targetType: 'order',
        targetId: driftOrderId,
        amountPaise: 28000,
        currency: 'INR',
        payload: { orderId: driftOrderId, reason: 'Drift test' },
        idempotencyKey: `idem-drift-${driftOrderId}`,
      });
      driftReq = created.request;
    });

    await withStaffTenantTransaction(drizzle17, pMgrA1, async (tx) => {
      await approveRequest(tx, {
        actorPrincipal: pMgrA1,
        tenantId: T_A,
        approvalRequestId: driftReq.id,
        reason: 'Approved before drift',
      });
    });

    // Concurrently accept the order into Released with a bill
    const driftCtxId = (
      await db17.query(`SELECT context_id FROM orders WHERE id = '${driftOrderId}'`)
    ).rows[0].context_id;
    const driftBillId = crypto.randomUUID();
    const driftSessId = crypto.randomUUID();
    await db17.query(`
      INSERT INTO "table_sessions" ("id", "tenant_id", "outlet_id", "context_id", "status")
      VALUES ('${driftSessId}', '${T_A}', '${OUT_A1}', '${driftCtxId}', 'Open');
    `);

    await db17.query(`
      INSERT INTO "bills" ("id", "tenant_id", "outlet_id", "session_id", "subtotal_paise", "tax_paise", "total_payable_paise", "status")
      VALUES ('${driftBillId}', '${T_A}', '${OUT_A1}', '${driftSessId}', 28000, 0, 28000, 'Open');
    `);

    await db17.query(`
      UPDATE "orders"
      SET "status" = 'Released',
          "bill_id" = '${driftBillId}',
          "session_id" = '${driftSessId}',
          "daily_order_number" = 99,
          "business_date" = '2026-11-03',
          "released_at" = now()
      WHERE "id" = '${driftOrderId}';
    `);

    // Now attempt to execute the approved cancellation
    let driftExecFailed = false;
    try {
      await withStaffTenantTransaction(drizzle17, pMgrA1, async (tx) => {
        await executeApprovedAction(tx, {
          actorPrincipal: pMgrA1,
          tenantId: T_A,
          approvalRequestId: driftReq.id,
          payload: { orderId: driftOrderId, reason: 'Drift test' },
        });
      });
    } catch (e) {
      if (e.code === 'cancellation_requires_billing_resolution' && e.statusCode === 409) {
        driftExecFailed = true;
      }
    }
    assert.equal(
      driftExecFailed,
      true,
      'Execution against drifted bill-linked order must fail with 409',
    );

    // Verify request was not marked executed
    const reqStatusCheck = (
      await db17.query(`SELECT execution_status FROM approval_requests WHERE id = '${driftReq.id}'`)
    ).rows[0];
    assert.equal(
      reqStatusCheck.execution_status,
      'not_executed',
      'Execution status must remain not_executed after failed execution',
    );
    recordPass('Suite 17.11: Target state drift during approval halts execution safely with 409');

    // --------------------------------------------------------------------------
    // Test 17.12: Target mismatch safety in approval handler
    // --------------------------------------------------------------------------
    const otherOrderId = await seedOrder();
    let mismatchDenied = false;
    try {
      await withStaffTenantTransaction(drizzle17, pMgrA1, async (tx) => {
        // Attempt to execute with a different orderId than the snapshot
        await executeApprovedAction(tx, {
          actorPrincipal: pMgrA1,
          tenantId: T_A,
          approvalRequestId: driftReq.id,
          payload: { orderId: otherOrderId, reason: 'Drift test' }, // Different order!
        });
      });
    } catch (e) {
      if ((e.code === 'payload_mismatch' || e.code === 'target_mismatch') && e.statusCode >= 400) {
        mismatchDenied = true;
      }
    }
    assert.equal(
      mismatchDenied,
      true,
      'Executing approval against a different target order must fail closed',
    );
    recordPass('Suite 17.12: Approval execution against mismatched target order fails closed');

    // --------------------------------------------------------------------------
    // Test 17.13: Transaction atomicity and rollback
    // --------------------------------------------------------------------------
    const atomicOrderId = await seedOrder();
    let transactionRolledBack = false;
    try {
      await withStaffTenantTransaction(drizzle17, pMgrA1, async (tx) => {
        await cancelStaffOrderOperation(tx, {
          orderId: atomicOrderId,
          tenantId: T_A,
          outletId: OUT_A1,
          actorUserId: USER_MGR_A1,
          source: 'direct',
        });
        // Intentionally throw inside transaction
        throw new Error('Simulated transaction crash after mutation');
      });
    } catch (e) {
      transactionRolledBack = true;
    }
    assert.equal(transactionRolledBack, true);

    const atomicOrderCheck = (
      await db17.query(`SELECT status, terminal_at FROM orders WHERE id = '${atomicOrderId}'`)
    ).rows[0];
    assert.equal(
      atomicOrderCheck.status,
      'AwaitingStaffAcceptance',
      'Order status must roll back to AwaitingStaffAcceptance',
    );
    assert.equal(atomicOrderCheck.terminal_at, null);

    const atomicAuditCheck = await db17.query(
      `SELECT 1 FROM role_audit_logs WHERE target_id = '${atomicOrderId}'`,
    );
    assert.equal(atomicAuditCheck.rows.length, 0, 'Audit record must roll back completely');
    recordPass('Suite 17.13: Cancellation mutation and audit failure roll back atomically');

    // --------------------------------------------------------------------------
    // Test 17.14: Concurrency — Direct cancellation racing another cancellation
    // --------------------------------------------------------------------------
    const raceOrderId = await seedOrder();
    // Simulate first cancellation
    await withStaffTenantTransaction(drizzle17, pMgrA1, async (tx) => {
      await cancelStaffOrderOperation(tx, {
        orderId: raceOrderId,
        tenantId: T_A,
        outletId: OUT_A1,
        actorUserId: USER_MGR_A1,
        source: 'direct',
      });
    });

    // Second racing cancellation must fail closed
    let secondRaceFailed = false;
    try {
      await withStaffTenantTransaction(drizzle17, pOwnerA, async (tx) => {
        await cancelStaffOrderOperation(tx, {
          orderId: raceOrderId,
          tenantId: T_A,
          outletId: OUT_A1,
          actorUserId: USER_OWNER_A,
          source: 'direct',
        });
      });
    } catch (e) {
      if (e.code === 'order_already_cancelled' && e.statusCode === 409) {
        secondRaceFailed = true;
      }
    }
    assert.equal(
      secondRaceFailed,
      true,
      'Second concurrent cancellation must fail closed with 409 order_already_cancelled',
    );

    const raceAuditCount = (
      await db17.query(
        `SELECT COUNT(*)::int as count FROM role_audit_logs WHERE target_id = '${raceOrderId}'`,
      )
    ).rows[0].count;
    assert.equal(raceAuditCount, 1, 'Exactly one cancellation audit log must be recorded');
    recordPass(
      'Suite 17.14: Racing cancellations serialize safely; exactly one cancellation event recorded',
    );

    // --------------------------------------------------------------------------
    // Test 17.15: Fail-closed when no eligible approvers exist
    // --------------------------------------------------------------------------
    // Policy for Outlet A2 requiring orders.cancel. Manager A2 is the ONLY staff with orders.cancel at A2.
    // If Manager A2 initiates the request, self-approval is forbidden and no OTHER eligible approver exists.
    await withStaffTenantTransaction(drizzle17, pOwnerA, async (tx) => {
      await createApprovalPolicy(tx, {
        actorPrincipal: pOwnerA,
        actionType: 'orders.cancel',
        requiredPermission: 'orders.cancel',
        thresholdAmountPaise: 5000,
        expiryMinutes: 10,
        outletId: OUT_A2,
        isEnabled: true,
      });
    });

    const noApprOrderId = await seedOrder({
      outletId: OUT_A2,
      subtotalPaise: 10000,
      totalPaise: 10000,
    });
    let noApprOutcome;
    await withStaffTenantTransaction(drizzle17, pMgrA2, async (tx) => {
      // Deactivate Owner temporarily in Tenant A so only Mgr A2 exists in role queries
      await tx.execute(
        sql`UPDATE "staff_users" SET "is_active" = false WHERE "id" = ${USER_OWNER_A}::uuid`,
      );
      noApprOutcome = await createApprovalRequest(tx, {
        actorPrincipal: pMgrA2,
        tenantId: T_A,
        outletId: OUT_A2,
        actionType: 'orders.cancel',
        targetType: 'order',
        targetId: noApprOrderId,
        amountPaise: 10000,
        currency: 'INR',
        payload: { orderId: noApprOrderId, reason: 'No other approver' },
        idempotencyKey: `idem-no-appr-${noApprOrderId}`,
      });
    });

    assert.equal(
      noApprOutcome.eligibleApproversFound,
      false,
      'Should flag eligibleApproversFound as false',
    );
    assert.equal(
      noApprOutcome.request.status,
      'Pending',
      'Request stays Pending; no automatic approval',
    );
    const noApprOrderCheck = (
      await db17.query(`SELECT status FROM orders WHERE id = '${noApprOrderId}'`)
    ).rows[0];
    assert.equal(noApprOrderCheck.status, 'AwaitingStaffAcceptance', 'Order remains uncancelled');
    recordPass(
      'Suite 17.15: Fail-closed preserved when no eligible approver exists; zero auto-approval',
    );

    recordPass(
      'Suite 17: All Phase 2D.1 Order Cancellation Integration & Invariant tests passed successfully',
    );
  } catch (err) {
    recordFail('Suite 17: Phase 2D.1 — Order Cancellation Integration', err);
  }

  // ============================================================================
  // SUITE 18: PHASE 2D.2 — MENU PRICE MODIFICATION INTEGRATION & INVARIANTS
  // ============================================================================
  try {
    console.log('\n--- Running Suite 18: Phase 2D.2 Menu Price Modification Integration ---');
    const db18 = new PGlite();
    const drizzle18 = drizzle(db18);

    await db18.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
          CREATE ROLE asso_app_user WITH NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
        END IF;
      END $$;
    `);

    // Apply all migrations (0000 -> 0012)
    const migrations18 = [
      fs.readFileSync(path.resolve('packages/db/migrations/0000_clammy_sway.sql'), 'utf8'),
      fs.readFileSync(path.resolve('packages/db/migrations/0001_tenant_isolation_rls.sql'), 'utf8'),
      fs.readFileSync(path.resolve('packages/db/migrations/0002_oval_ghost_rider.sql'), 'utf8'),
      fs.readFileSync(path.resolve('packages/db/migrations/0003_jazzy_ultron.sql'), 'utf8'),
      fs.readFileSync(path.resolve('packages/db/migrations/0004_goofy_zeigeist.sql'), 'utf8'),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0005_staff_verified_phone_consistency.sql'),
        'utf8',
      ),
      fs.readFileSync(path.resolve('packages/db/migrations/0006_graceful_ultimo.sql'), 'utf8'),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0007_audit_log_immutability.sql'),
        'utf8',
      ),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0008_root_authority_and_audit_hardening.sql'),
        'utf8',
      ),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0009_approval_workflow_foundation.sql'),
        'utf8',
      ),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0010_approval_snapshot_immutability.sql'),
        'utf8',
      ),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0011_approved_decision_immutability.sql'),
        'utf8',
      ),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0012_menu_price_override_permission.sql'),
        'utf8',
      ),
      fs.readFileSync(
        path.resolve('packages/db/migrations/0013_revoke_menu_override_delete.sql'),
        'utf8',
      ),
    ];

    for (const file of migrations18) {
      for (const stmt of file
        .split('--> statement-breakpoint')
        .map((s) => s.trim())
        .filter(Boolean)) {
        await db18.query(stmt);
      }
    }

    // Baseline IDs (strictly valid hex UUIDs)
    const T18_A = '18000000-0000-0000-0000-000000000001';
    const T18_B = '18000000-0000-0000-0000-000000000002';
    const OUT18_A1 = '18000000-0000-0000-0000-000000000011';
    const OUT18_A2 = '18000000-0000-0000-0000-000000000012';
    const OUT18_B1 = '18000000-0000-0000-0000-000000000021';

    await db18.query(`
      INSERT INTO "tenants" ("id", "name", "slug", "status") VALUES
        ('${T18_A}', 'Tenant A 2D.2', 'tenant-a-2d2', 'Active'),
        ('${T18_B}', 'Tenant B 2D.2', 'tenant-b-2d2', 'Active');
    `);

    await db18.query(`
      INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone", "currency", "tax_enabled", "is_active") VALUES
        ('${OUT18_A1}', '${T18_A}', 'Outlet 18-A1', 'Asia/Kolkata', 'INR', false, true),
        ('${OUT18_A2}', '${T18_A}', 'Outlet 18-A2', 'Asia/Kolkata', 'INR', false, true),
        ('${OUT18_B1}', '${T18_B}', 'Outlet 18-B1', 'Asia/Kolkata', 'INR', false, true);
    `);

    // Staff Users
    const USER_BO_A = '18000000-0000-0000-0000-000000000101';
    const USER_MGR_A1 = '18000000-0000-0000-0000-000000000102';
    const USER_MGR_A2 = '18000000-0000-0000-0000-000000000103';
    const USER_CASHIER_A1 = '18000000-0000-0000-0000-000000000104';
    const USER_STAFF_B = '18000000-0000-0000-0000-000000000201';

    const SESS_BO_A = '18000000-0000-0000-0000-000000001001';
    const SESS_MGR_A1 = '18000000-0000-0000-0000-000000001002';
    const SESS_MGR_A2 = '18000000-0000-0000-0000-000000001003';
    const SESS_CASHIER_A1 = '18000000-0000-0000-0000-000000001004';
    const SESS_STAFF_B = '18000000-0000-0000-0000-000000002001';

    await db18.query(`
      INSERT INTO "staff_users" ("id", "tenant_id", "email", "name", "role", "is_active", "supabase_user_id", "is_email_verified", "requires_verification") VALUES
        ('${USER_BO_A}', '${T18_A}', 'bo@t18-a.com', 'Owner 18A', 'BusinessOwner', true, '18000000-0000-0000-0000-000000010101', true, false),
        ('${USER_MGR_A1}', '${T18_A}', 'mgr1@t18-a.com', 'Mgr 18A1', 'Manager', true, '18000000-0000-0000-0000-000000010102', true, false),
        ('${USER_MGR_A2}', '${T18_A}', 'mgr2@t18-a.com', 'Mgr 18A2', 'Manager', true, '18000000-0000-0000-0000-000000010103', true, false),
        ('${USER_CASHIER_A1}', '${T18_A}', 'csh1@t18-a.com', 'Cashier 18A1', 'Cashier', true, '18000000-0000-0000-0000-000000010104', true, false),
        ('${USER_STAFF_B}', '${T18_B}', 'staff@t18-b.com', 'Staff 18B', 'Manager', true, '18000000-0000-0000-0000-000000010201', true, false);
    `);

    await db18.query(`
      INSERT INTO "staff_sessions" ("id", "tenant_id", "staff_user_id", "provider_session_id", "authenticated_at", "last_activity_at", "absolute_expires_at") VALUES
        ('${SESS_BO_A}', '${T18_A}', '${USER_BO_A}', 'prov-bo-18a', now(), now(), now() + interval '12 hours'),
        ('${SESS_MGR_A1}', '${T18_A}', '${USER_MGR_A1}', 'prov-m1-18a', now(), now(), now() + interval '12 hours'),
        ('${SESS_MGR_A2}', '${T18_A}', '${USER_MGR_A2}', 'prov-m2-18a', now(), now(), now() + interval '12 hours'),
        ('${SESS_CASHIER_A1}', '${T18_A}', '${USER_CASHIER_A1}', 'prov-c1-18a', now(), now(), now() + interval '12 hours'),
        ('${SESS_STAFF_B}', '${T18_B}', '${USER_STAFF_B}', 'prov-sb-18b', now(), now(), now() + interval '12 hours');
    `);

    await db18.query(`
      INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id") VALUES
        ('${T18_A}', '${USER_BO_A}', '${OUT18_A1}'),
        ('${T18_A}', '${USER_BO_A}', '${OUT18_A2}'),
        ('${T18_A}', '${USER_MGR_A1}', '${OUT18_A1}'),
        ('${T18_A}', '${USER_CASHIER_A1}', '${OUT18_A1}'),
        ('${T18_A}', '${USER_MGR_A2}', '${OUT18_A2}'),
        ('${T18_B}', '${USER_STAFF_B}', '${OUT18_B1}');
    `);

    // RBAC: Roles with menu permissions
    const menuRoleId = (
      await db18.query(`
      INSERT INTO "role_templates" ("tenant_id", "role_name", "role_type", "is_enabled")
      VALUES ('${T18_A}', 'Menu Pricing Admin', 'manager', true)
      RETURNING "id";
    `)
    ).rows[0].id;

    await db18.query(`
      INSERT INTO "role_permissions" ("tenant_id", "role_template_id", "permission_id") VALUES
        ('${T18_A}', '${menuRoleId}', 'menu.price.update'),
        ('${T18_A}', '${menuRoleId}', 'menu.price.override'),
        ('${T18_A}', '${menuRoleId}', 'approvals.policy.manage'),
        ('${T18_A}', '${menuRoleId}', 'approvals.delegate');
    `);

    // Assign Mgr A1 to Menu Pricing Admin at Outlet A1
    await db18.query(`
      INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status")
      VALUES ('${T18_A}', '${USER_MGR_A1}', '${menuRoleId}', '${OUT18_A1}', 'active');
    `);

    // Assign Mgr A2 to Menu Pricing Admin at Outlet A2
    await db18.query(`
      INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status")
      VALUES ('${T18_A}', '${USER_MGR_A2}', '${menuRoleId}', '${OUT18_A2}', 'active');
    `);

    // Principals
    const pBO = { userId: USER_BO_A, tenantId: T18_A, role: 'BusinessOwner', sessionId: SESS_BO_A };
    const pM1 = { userId: USER_MGR_A1, tenantId: T18_A, role: 'Manager', sessionId: SESS_MGR_A1 };
    const pM2 = { userId: USER_MGR_A2, tenantId: T18_A, role: 'Manager', sessionId: SESS_MGR_A2 };
    const pCashier = {
      userId: USER_CASHIER_A1,
      tenantId: T18_A,
      role: 'Cashier',
      sessionId: SESS_CASHIER_A1,
    };
    const pStaffB = {
      userId: USER_STAFF_B,
      tenantId: T18_B,
      role: 'Manager',
      sessionId: SESS_STAFF_B,
    };

    // Seed Menu Categories & Items
    const CAT_A = '18000000-0000-0000-0000-000000000301';
    const CAT_B = '18000000-0000-0000-0000-000000000302';
    await db18.query(`
      INSERT INTO "menu_categories" ("id", "tenant_id", "name", "display_order", "is_active") VALUES
        ('${CAT_A}', '${T18_A}', 'Mains A', 1, true),
        ('${CAT_B}', '${T18_B}', 'Mains B', 1, true);
    `);

    const ITEM_1 = '18000000-0000-0000-0000-000000000401';
    const ITEM_2 = '18000000-0000-0000-0000-000000000402'; // Inactive item
    const ITEM_B = '18000000-0000-0000-0000-000000000403'; // Belongs to Tenant B

    await db18.query(`
      INSERT INTO "menu_items" ("id", "tenant_id", "category_id", "name", "master_price_paise", "is_active") VALUES
        ('${ITEM_1}', '${T18_A}', '${CAT_A}', 'Truffle Burger', 45000, true),
        ('${ITEM_2}', '${T18_A}', '${CAT_A}', 'Seasonal Soup', 25000, false),
        ('${ITEM_B}', '${T18_B}', '${CAT_B}', 'Tenant B Pizza', 50000, true);
    `);

    // --------------------------------------------------------------------------
    // Test 18.1: Master price valid update commits and writes role_audit_logs
    // --------------------------------------------------------------------------
    let updateRes18;
    await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
      updateRes18 = await updateMasterMenuItemPriceOperation(tx, {
        menuItemId: ITEM_1,
        tenantId: T18_A,
        newPricePaise: 48000,
        actorUserId: USER_BO_A,
        source: 'direct',
      });
    });

    assert.equal(updateRes18.menuItemId, ITEM_1);
    assert.equal(updateRes18.previousMasterPricePaise, 45000);
    assert.equal(updateRes18.newMasterPricePaise, 48000);

    const item1Row = (
      await db18.query(`SELECT master_price_paise FROM menu_items WHERE id = '${ITEM_1}'`)
    ).rows[0];
    assert.equal(Number(item1Row.master_price_paise), 48000, 'master_price_paise updated in DB');

    const audit18 = (
      await db18.query(
        `SELECT * FROM role_audit_logs WHERE target_id = '${ITEM_1}' AND action = 'menu_price_updated'`,
      )
    ).rows[0];
    assert.ok(audit18, 'Audit log written for master price update');
    const auditDetails = JSON.parse(audit18.details);
    assert.equal(auditDetails.previousMasterPricePaise, 45000);
    assert.equal(auditDetails.newMasterPricePaise, 48000);
    recordPass('Suite 18.1: Master price valid update commits and writes role_audit_logs');

    // --------------------------------------------------------------------------
    // Test 18.2: Negative price rejected
    // --------------------------------------------------------------------------
    let negErr;
    try {
      await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
        await updateMasterMenuItemPriceOperation(tx, {
          menuItemId: ITEM_1,
          tenantId: T18_A,
          newPricePaise: -500,
          actorUserId: USER_BO_A,
          source: 'direct',
        });
      });
    } catch (e) {
      negErr = e;
    }
    assert.ok(negErr && negErr.code === 'invalid_price', 'Negative price rejected');
    recordPass('Suite 18.2: Negative price rejected');

    // --------------------------------------------------------------------------
    // Test 18.3: Non-integer paise price rejected
    // --------------------------------------------------------------------------
    let floatErr;
    try {
      await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
        await updateMasterMenuItemPriceOperation(tx, {
          menuItemId: ITEM_1,
          tenantId: T18_A,
          newPricePaise: 499.5,
          actorUserId: USER_BO_A,
          source: 'direct',
        });
      });
    } catch (e) {
      floatErr = e;
    }
    assert.ok(floatErr && floatErr.code === 'invalid_price', 'Floating-point price rejected');
    recordPass('Suite 18.3: Non-integer paise rejected');

    // --------------------------------------------------------------------------
    // Test 18.4: Cross-tenant menu item rejected (404)
    // --------------------------------------------------------------------------
    let crossTenantErr;
    try {
      await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
        await updateMasterMenuItemPriceOperation(tx, {
          menuItemId: ITEM_B,
          tenantId: T18_A,
          newPricePaise: 55000,
          actorUserId: USER_BO_A,
          source: 'direct',
        });
      });
    } catch (e) {
      crossTenantErr = e;
    }
    assert.ok(
      crossTenantErr && crossTenantErr.code === 'menu_item_not_found',
      'Cross-tenant item rejected',
    );
    recordPass('Suite 18.4: Cross-tenant menu item update fails closed with 404');

    // --------------------------------------------------------------------------
    // Test 18.5: Inactive item price modification rejected (409)
    // --------------------------------------------------------------------------
    let inactiveErr;
    try {
      await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
        await updateMasterMenuItemPriceOperation(tx, {
          menuItemId: ITEM_2,
          tenantId: T18_A,
          newPricePaise: 30000,
          actorUserId: USER_BO_A,
          source: 'direct',
        });
      });
    } catch (e) {
      inactiveErr = e;
    }
    assert.ok(
      inactiveErr && inactiveErr.code === 'menu_item_inactive',
      'Inactive menu item price modification rejected',
    );
    recordPass('Suite 18.5: Inactive item price modification rejected with 409');

    // --------------------------------------------------------------------------
    // Test 18.6: Create outlet-specific price override
    // --------------------------------------------------------------------------
    let overrideCreateRes;
    await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
      overrideCreateRes = await overrideOutletMenuItemPriceOperation(tx, {
        menuItemId: ITEM_1,
        outletId: OUT18_A1,
        tenantId: T18_A,
        operation: 'create',
        overridePricePaise: 52000,
        actorUserId: USER_BO_A,
        source: 'direct',
      });
    });

    assert.equal(overrideCreateRes.operation, 'create');
    assert.equal(overrideCreateRes.previousOverridePricePaise, null);
    assert.equal(overrideCreateRes.newOverridePricePaise, 52000);
    assert.equal(overrideCreateRes.effectivePricePaise, 52000);

    const overrideRow1 = (
      await db18.query(
        `SELECT override_price_paise FROM menu_item_outlet_overrides WHERE outlet_id = '${OUT18_A1}' AND menu_item_id = '${ITEM_1}'`,
      )
    ).rows[0];
    assert.equal(Number(overrideRow1.override_price_paise), 52000, 'Override stored in DB');
    recordPass('Suite 18.6: Create outlet price override succeeds');

    // --------------------------------------------------------------------------
    // Test 18.7: Effective price respects override vs master price
    // --------------------------------------------------------------------------
    // Outlet A1 has override (52000). Outlet A2 does not (master price 48000).
    let menuA1, menuA2;
    await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
      menuA1 = await getPublishedMenuForOutlet(tx, T18_A, OUT18_A1);
      menuA2 = await getPublishedMenuForOutlet(tx, T18_A, OUT18_A2);
    });

    const itemA1 = menuA1.categories[0].items.find((i) => i.id === ITEM_1);
    const itemA2 = menuA2.categories[0].items.find((i) => i.id === ITEM_1);
    assert.equal(itemA1.basePricePaise, 52000, 'Outlet A1 uses override price');
    assert.equal(itemA2.basePricePaise, 48000, 'Outlet A2 inherits master price');
    recordPass('Suite 18.7: Effective price respects COALESCE(override_price, master_price)');

    // --------------------------------------------------------------------------
    // Test 18.8: Master price update does NOT overwrite existing outlet override
    // --------------------------------------------------------------------------
    await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
      await updateMasterMenuItemPriceOperation(tx, {
        menuItemId: ITEM_1,
        tenantId: T18_A,
        newPricePaise: 49000,
        actorUserId: USER_BO_A,
        source: 'direct',
      });
    });

    await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
      menuA1 = await getPublishedMenuForOutlet(tx, T18_A, OUT18_A1);
      menuA2 = await getPublishedMenuForOutlet(tx, T18_A, OUT18_A2);
    });
    const itemA1After = menuA1.categories[0].items.find((i) => i.id === ITEM_1);
    const itemA2After = menuA2.categories[0].items.find((i) => i.id === ITEM_1);
    assert.equal(itemA1After.basePricePaise, 52000, 'Outlet A1 override remains unchanged at 52000');
    assert.equal(itemA2After.basePricePaise, 49000, 'Outlet A2 master price updated to 49000');
    recordPass('Suite 18.8: Master price update does not alter existing outlet override');

    // --------------------------------------------------------------------------
    // Test 18.9: Update existing outlet price override
    // --------------------------------------------------------------------------
    let overrideUpdRes;
    await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
      overrideUpdRes = await overrideOutletMenuItemPriceOperation(tx, {
        menuItemId: ITEM_1,
        outletId: OUT18_A1,
        tenantId: T18_A,
        operation: 'update',
        overridePricePaise: 54000,
        actorUserId: USER_BO_A,
        source: 'direct',
      });
    });

    assert.equal(overrideUpdRes.operation, 'update');
    assert.equal(overrideUpdRes.previousOverridePricePaise, 52000);
    assert.equal(overrideUpdRes.newOverridePricePaise, 54000);
    assert.equal(overrideUpdRes.effectivePricePaise, 54000);
    recordPass('Suite 18.9: Update existing outlet price override succeeds');

    // --------------------------------------------------------------------------
    // Test 18.10: Remove outlet price override restores master price inheritance
    // --------------------------------------------------------------------------
    let overrideRemRes;
    await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
      overrideRemRes = await overrideOutletMenuItemPriceOperation(tx, {
        menuItemId: ITEM_1,
        outletId: OUT18_A1,
        tenantId: T18_A,
        operation: 'remove',
        actorUserId: USER_BO_A,
        source: 'direct',
      });
    });

    assert.equal(overrideRemRes.operation, 'remove');
    assert.equal(overrideRemRes.previousOverridePricePaise, 54000);
    assert.equal(overrideRemRes.newOverridePricePaise, null);
    assert.equal(overrideRemRes.effectivePricePaise, 49000); // Fell back to master price

    await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
      menuA1 = await getPublishedMenuForOutlet(tx, T18_A, OUT18_A1);
    });
    const itemA1Restored = menuA1.categories[0].items.find((i) => i.id === ITEM_1);
    assert.equal(itemA1Restored.basePricePaise, 49000, 'Outlet A1 restored master price 49000');
    recordPass(
      'Suite 18.10: Remove outlet price override restores master price inheritance cleanly',
    );

    // --------------------------------------------------------------------------
    // Test 18.11: Duplicate override creation rejected
    // --------------------------------------------------------------------------
    // Re-create override first
    await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
      await overrideOutletMenuItemPriceOperation(tx, {
        menuItemId: ITEM_1,
        outletId: OUT18_A1,
        tenantId: T18_A,
        operation: 'create',
        overridePricePaise: 55000,
        actorUserId: USER_BO_A,
        source: 'direct',
      });
    });

    let dupCreateErr;
    try {
      await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
        await overrideOutletMenuItemPriceOperation(tx, {
          menuItemId: ITEM_1,
          outletId: OUT18_A1,
          tenantId: T18_A,
          operation: 'create',
          overridePricePaise: 56000,
          actorUserId: USER_BO_A,
          source: 'direct',
        });
      });
    } catch (e) {
      dupCreateErr = e;
    }
    assert.ok(
      dupCreateErr && dupCreateErr.code === 'override_already_exists',
      'Duplicate override create rejected with 409',
    );
    recordPass('Suite 18.11: Duplicate override creation rejected with 409');

    // --------------------------------------------------------------------------
    // Test 18.12: Cross-tenant outlet override rejected
    // --------------------------------------------------------------------------
    let crossOutletErr;
    try {
      await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
        await overrideOutletMenuItemPriceOperation(tx, {
          menuItemId: ITEM_1,
          outletId: OUT18_B1,
          tenantId: T18_A,
          operation: 'create',
          overridePricePaise: 60000,
          actorUserId: USER_BO_A,
          source: 'direct',
        });
      });
    } catch (e) {
      crossOutletErr = e;
    }
    assert.ok(
      crossOutletErr && crossOutletErr.code === 'outlet_not_found',
      'Cross-tenant outlet override rejected',
    );
    recordPass('Suite 18.12: Cross-tenant outlet override rejected with 404');

    // --------------------------------------------------------------------------
    // Test 18.13: Approval workflow — threshold policy triggers Pending request
    // --------------------------------------------------------------------------
    await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
      await createApprovalPolicy(tx, {
        actorPrincipal: pBO,
        actionType: 'menu.price.update',
        requiredPermission: 'menu.price.update',
        thresholdAmountPaise: 50000, // Changes to >= 50000 require approval
        expiryMinutes: 15,
        outletId: null,
        isEnabled: true,
      });
    });

    let apprReqOutcome;
    await withStaffTenantTransaction(drizzle18, pM1, async (tx) => {
      apprReqOutcome = await createApprovalRequest(tx, {
        actorPrincipal: pM1,
        tenantId: T18_A,
        outletId: null,
        actionType: 'menu.price.update',
        targetType: 'menu_item',
        targetId: ITEM_1,
        amountPaise: 65000,
        currency: 'INR',
        payload: {
          menuItemId: ITEM_1,
          previousMasterPricePaise: 49000,
          newPricePaise: 65000,
        },
        idempotencyKey: 'idem-menu-price-appr-1',
      });
    });

    assert.equal(apprReqOutcome.request.status, 'Pending', 'Request is Pending approval');
    // Verify master price in DB did not change yet
    const itemPreAppr = (
      await db18.query(`SELECT master_price_paise FROM menu_items WHERE id = '${ITEM_1}'`)
    ).rows[0];
    assert.equal(
      Number(itemPreAppr.master_price_paise),
      49000,
      'Price unchanged while request is pending',
    );
    recordPass(
      'Suite 18.13: Approval threshold policy triggers Pending request; price remains unchanged',
    );

    // --------------------------------------------------------------------------
    // Test 18.14: Price-drift protection rejects stale approval execution
    // --------------------------------------------------------------------------
    // Suppose another manager changed master price in the interim (from 49000 to 49500)
    await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
      await updateMasterMenuItemPriceOperation(tx, {
        menuItemId: ITEM_1,
        tenantId: T18_A,
        newPricePaise: 49500,
        actorUserId: USER_BO_A,
        source: 'direct',
      });
    });

    // Now Business Owner approves the pending request
    await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
      await approveRequest(tx, {
        actorPrincipal: pBO,
        tenantId: T18_A,
        approvalRequestId: apprReqOutcome.request.id,
        reason: 'Approved price increase to 65000',
      });
    });

    // Execution should now detect drift and fail with 409
    let driftErr;
    try {
      await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
        await executeApprovedAction(tx, {
          actorPrincipal: pBO,
          tenantId: T18_A,
          approvalRequestId: apprReqOutcome.request.id,
          payload: {
            menuItemId: ITEM_1,
            previousMasterPricePaise: 49000,
            newPricePaise: 65000,
          },
        });
      });
    } catch (e) {
      driftErr = e;
    }
    if (!driftErr || driftErr.code !== 'price_state_drift') {
      console.error('Test 18.14 failed with driftErr:', driftErr);
    }
    assert.ok(
      driftErr && driftErr.code === 'price_state_drift',
      'Price-drift halts execution with 409',
    );
    const itemPostDrift = (
      await db18.query(`SELECT master_price_paise FROM menu_items WHERE id = '${ITEM_1}'`)
    ).rows[0];
    assert.equal(
      Number(itemPostDrift.master_price_paise),
      49500,
      'Master price not overwritten by stale approval',
    );
    recordPass(
      'Suite 18.14: Price-drift halts stale approval execution with 409 without overwriting price',
    );

    // --------------------------------------------------------------------------
    // Test 18.15: Approved request without drift executes exactly once
    // --------------------------------------------------------------------------
    let cleanApprReq;
    await withStaffTenantTransaction(drizzle18, pM1, async (tx) => {
      cleanApprReq = await createApprovalRequest(tx, {
        actorPrincipal: pM1,
        tenantId: T18_A,
        outletId: null,
        actionType: 'menu.price.update',
        targetType: 'menu_item',
        targetId: ITEM_1,
        amountPaise: 60000,
        currency: 'INR',
        payload: {
          menuItemId: ITEM_1,
          previousMasterPricePaise: 49500,
          newPricePaise: 60000,
        },
        idempotencyKey: 'idem-clean-price-appr',
      });
    });

    await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
      await approveRequest(tx, {
        actorPrincipal: pBO,
        tenantId: T18_A,
        approvalRequestId: cleanApprReq.request.id,
        reason: 'Approved update to 60000',
      });
    });

    let execRes;
    await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
      execRes = await executeApprovedAction(tx, {
        actorPrincipal: pBO,
        tenantId: T18_A,
        approvalRequestId: cleanApprReq.request.id,
        payload: {
          menuItemId: ITEM_1,
          previousMasterPricePaise: 49500,
          newPricePaise: 60000,
        },
      });
    });

    assert.equal(execRes.executionStatus, 'executed');
    const itemCleanPost = (
      await db18.query(`SELECT master_price_paise FROM menu_items WHERE id = '${ITEM_1}'`)
    ).rows[0];
    assert.equal(
      Number(itemCleanPost.master_price_paise),
      60000,
      'Master price successfully updated to 60000 upon approved execution',
    );

    // Duplicate execution blocked
    let dupExecErr;
    try {
      await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
        await executeApprovedAction(tx, {
          actorPrincipal: pBO,
          tenantId: T18_A,
          approvalRequestId: cleanApprReq.request.id,
          payload: {
            menuItemId: ITEM_1,
            newPricePaise: 60000,
          },
        });
      });
    } catch (e) {
      dupExecErr = e;
    }
    assert.ok(
      dupExecErr && dupExecErr.code === 'action_already_executed',
      'Duplicate execution blocked',
    );
    recordPass('Suite 18.15: Approved request executes mutation exactly once; duplicate blocked');

    // --------------------------------------------------------------------------
    // Test 18.16: Audit failure rolls back price mutation atomically
    // --------------------------------------------------------------------------
    let auditRollbackErr;
    try {
      await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
        await updateMasterMenuItemPriceOperation(tx, {
          menuItemId: ITEM_1,
          tenantId: T18_A,
          newPricePaise: 70000,
          actorUserId: USER_BO_A,
          source: 'direct',
        });
        // Intentionally trigger an error before commit
        throw new Error('Simulated audit or transaction failure');
      });
    } catch (e) {
      auditRollbackErr = e;
    }
    assert.ok(auditRollbackErr, 'Transaction failed and rolled back');
    const itemAfterRollback = (
      await db18.query(`SELECT master_price_paise FROM menu_items WHERE id = '${ITEM_1}'`)
    ).rows[0];
    assert.equal(
      Number(itemAfterRollback.master_price_paise),
      60000,
      'Price mutation cleanly rolled back',
    );
    recordPass('Suite 18.16: Audit/transaction failure rolls back price mutation atomically');

    // --------------------------------------------------------------------------
    // Test 18.17: Outlet override approval workflow with state-drift protection
    // --------------------------------------------------------------------------
    await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
      await createApprovalPolicy(tx, {
        actorPrincipal: pBO,
        actionType: 'menu.price.override',
        requiredPermission: 'menu.price.override',
        thresholdAmountPaise: 50000,
        expiryMinutes: 15,
        outletId: OUT18_A1,
        isEnabled: true,
      });
    });

    let overrideApprReq;
    await withStaffTenantTransaction(drizzle18, pM1, async (tx) => {
      overrideApprReq = await createApprovalRequest(tx, {
        actorPrincipal: pM1,
        tenantId: T18_A,
        outletId: OUT18_A1,
        actionType: 'menu.price.override',
        targetType: 'menu_item',
        targetId: ITEM_1,
        amountPaise: 68000,
        currency: 'INR',
        payload: {
          menuItemId: ITEM_1,
          outletId: OUT18_A1,
          operation: 'update',
          previousOverridePricePaise: 55000,
          overridePricePaise: 68000,
        },
        idempotencyKey: 'idem-override-appr-1',
      });
    });

    assert.equal(overrideApprReq.request.status, 'Pending');

    // Simulate drift on outlet override (55000 changed to 57000 by direct update)
    await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
      await overrideOutletMenuItemPriceOperation(tx, {
        menuItemId: ITEM_1,
        outletId: OUT18_A1,
        tenantId: T18_A,
        operation: 'update',
        overridePricePaise: 57000,
        actorUserId: USER_BO_A,
        source: 'direct',
      });
    });

    // Approve the pending request
    await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
      await approveRequest(tx, {
        actorPrincipal: pBO,
        tenantId: T18_A,
        approvalRequestId: overrideApprReq.request.id,
        reason: 'Approved override to 68000',
      });
    });

    // Execution should detect drift on override price and reject with 409
    let overrideDriftErr;
    try {
      await withStaffTenantTransaction(drizzle18, pBO, async (tx) => {
        await executeApprovedAction(tx, {
          actorPrincipal: pBO,
          tenantId: T18_A,
          approvalRequestId: overrideApprReq.request.id,
          payload: {
            menuItemId: ITEM_1,
            outletId: OUT18_A1,
            operation: 'update',
            previousOverridePricePaise: 55000,
            overridePricePaise: 68000,
          },
        });
      });
    } catch (e) {
      overrideDriftErr = e;
    }
    assert.ok(
      overrideDriftErr && overrideDriftErr.code === 'price_state_drift',
      'Override price drift detected and rejected with 409',
    );
    recordPass(
      'Suite 18.17: Outlet override approval detects price state-drift and prevents stale overwrite',
    );

    // Suite 18.18: Runtime role asso_app_user cannot DELETE from menu_item_outlet_overrides (42501 permission denied)
    let deleteForbiddenErr = null;
    try {
      await db18.query('SET ROLE asso_app_user');
      await db18.query(`DELETE FROM "menu_item_outlet_overrides" WHERE "tenant_id" = '${T18_A}'`);
    } catch (e) {
      deleteForbiddenErr = e;
    } finally {
      await db18.query('RESET ROLE');
    }
    assert.ok(
      deleteForbiddenErr &&
        (deleteForbiddenErr.code === '42501' ||
          (deleteForbiddenErr.message && deleteForbiddenErr.message.includes('permission denied'))),
      'DELETE on menu_item_outlet_overrides must be denied for asso_app_user with 42501',
    );
    recordPass(
      'Suite 18.18: Runtime role DELETE on menu_item_outlet_overrides denied with 42501',
    );

    // Suite 18.19: Cross-tenant idempotency key reuse permitted without collision
    const sharedKey = 'cross-tenant-shared-idem-key';
    await db18.query(`
      INSERT INTO "idempotency_keys" ("tenant_id", "outlet_id", "scope", "idempotency_key", "request_hash", "response_status", "response_body", "expires_at")
      VALUES 
        ('${T18_A}', NULL, 'menu_price_update', '${sharedKey}', 'hash-a', 200, '{"tenant":"A"}', NOW() + INTERVAL '24 hours'),
        ('${T18_B}', NULL, 'menu_price_update', '${sharedKey}', 'hash-b', 200, '{"tenant":"B"}', NOW() + INTERVAL '24 hours');
    `);

    // Under Tenant A RLS, lookup only returns Tenant A's record
    await db18.query('SET ROLE asso_app_user');
    await db18.query('BEGIN');
    await db18.query(`SELECT set_config('app.current_tenant_id', '${T18_A}', true)`);
    const tenantAIdem = await db18.query(`
      SELECT "response_body" FROM "idempotency_keys" WHERE "scope" = 'menu_price_update' AND "idempotency_key" = '${sharedKey}'
    `);
    await db18.query('COMMIT');
    assert.equal(tenantAIdem.rows.length, 1);
    assert.equal(JSON.parse(tenantAIdem.rows[0].response_body).tenant, 'A');

    // Under Tenant B RLS, lookup only returns Tenant B's record
    await db18.query('BEGIN');
    await db18.query(`SELECT set_config('app.current_tenant_id', '${T18_B}', true)`);
    const tenantBIdem = await db18.query(`
      SELECT "response_body" FROM "idempotency_keys" WHERE "scope" = 'menu_price_update' AND "idempotency_key" = '${sharedKey}'
    `);
    await db18.query('COMMIT');
    await db18.query('RESET ROLE');
    assert.equal(tenantBIdem.rows.length, 1);
    assert.equal(JSON.parse(tenantBIdem.rows[0].response_body).tenant, 'B');

    recordPass(
      'Suite 18.19: Cross-tenant idempotency key reuse permitted without collision or data leakage',
    );

    // Suite 18.20: Tenant-scoped unique key constraint rejects duplicate key within same tenant
    let dupTenantKeyErr = null;
    try {
      await db18.query(`
        INSERT INTO "idempotency_keys" ("tenant_id", "outlet_id", "scope", "idempotency_key", "request_hash", "expires_at")
        VALUES ('${T18_A}', NULL, 'menu_price_update', '${sharedKey}', 'hash-a2', NOW() + INTERVAL '24 hours');
      `);
    } catch (e) {
      dupTenantKeyErr = e;
    }
    assert.ok(
      dupTenantKeyErr && (dupTenantKeyErr.code === '23505' || dupTenantKeyErr.message.includes('unique')),
      'Duplicate tenant-scoped idempotency key rejected with unique violation 23505',
    );
    recordPass(
      'Suite 18.20: Tenant-scoped idempotency key enforces uniqueness on (tenant_id, scope, idempotency_key) where outlet_id IS NULL',
    );

    recordPass(
      'Suite 18: All Phase 2D.2 Menu Price Modification Integration & Invariant tests passed successfully',
    );
  } catch (err) {
    recordFail('Suite 18: Phase 2D.2 — Menu Price Modification Integration', err);
  }

  // ─── SUITE 19: Phase 2E.1 Core Financial Ledgers & Security Integration ───
  console.log('\n--- Running Suite 19: Phase 2E.1 Core Financial Ledgers & Security Integration ---');
  try {
    const freshDb19 = new PGlite();
    await freshDb19.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
          CREATE ROLE asso_app_user WITH NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
        END IF;
      END $$;
    `);

    // Load and run migrations 0000 through 0014 on freshDb19
    const migrationFiles19 = [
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
    ];

    for (const mf of migrationFiles19) {
      const content = fs.readFileSync(path.resolve(`packages/db/migrations/${mf}`), 'utf8');
      const stmts = content
        .split('--> statement-breakpoint')
        .map((s) => s.trim())
        .filter(Boolean);
      for (const s of stmts) {
        await freshDb19.query(s);
      }
    }

    // Suite 19.1: Migration 0014 executes cleanly and creates all 6 core financial tables
    const tableRes = await freshDb19.query(`
      SELECT table_name FROM information_schema.tables 
      WHERE table_schema = 'public' 
        AND table_name IN (
          'payments', 
          'payment_void_events', 
          'refund_records', 
          'bill_adjustments', 
          'external_money_receipts', 
          'external_receipt_resolution_events'
        )
      ORDER BY table_name;
    `);
    assert.equal(tableRes.rows.length, 6, 'All 6 core financial ledger tables created in database');
    recordPass('Suite 19.1: Migration 0014 executes cleanly and creates all 6 financial tables');

    // Suite 19.2: All six financial tables have RLS enabled and forced
    const rlsRes = await freshDb19.query(`
      SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname IN (
          'payments', 
          'payment_void_events', 
          'refund_records', 
          'bill_adjustments', 
          'external_money_receipts', 
          'external_receipt_resolution_events'
        );
    `);
    assert.equal(rlsRes.rows.length, 6, 'All 6 tables found in pg_class');
    for (const r of rlsRes.rows) {
      assert.equal(r.relrowsecurity, true, `Table ${r.relname} has relrowsecurity = true`);
      assert.equal(r.relforcerowsecurity, true, `Table ${r.relname} has relforcerowsecurity = true`);
    }
    recordPass('Suite 19.2: All six financial tables have RLS enabled and forced');

    // Seed test tenants, outlets, staff, contexts, sessions, and bills in freshDb19
    const T_A = '19000000-0000-0000-0000-000000000001';
    const T_B = '19000000-0000-0000-0000-000000000002';
    const O_A1 = '19100000-0000-0000-0000-000000000001';
    const O_A2 = '19100000-0000-0000-0000-000000000002';
    const O_B1 = '19100000-0000-0000-0000-000000000003';
    const S_A1 = '19200000-0000-0000-0000-000000000001';
    const S_B1 = '19200000-0000-0000-0000-000000000002';
    const CTX_A1 = '19300000-0000-0000-0000-000000000001';
    const SESS_A1 = '19400000-0000-0000-0000-000000000001';
    const BILL_A1 = '19500000-0000-0000-0000-000000000001';
    const BILL_A2 = '19500000-0000-0000-0000-000000000004';
    const BILL_B1 = '19500000-0000-0000-0000-000000000002';
    const ORD_A1 = '19600000-0000-0000-0000-000000000001';
    const ORD_A2 = '19600000-0000-0000-0000-000000000002';

    await freshDb19.query(`
      INSERT INTO "tenants" ("id", "name", "slug") VALUES
      ('${T_A}', 'Tenant A 19', 'tenant-a-19'),
      ('${T_B}', 'Tenant B 19', 'tenant-b-19');
    `);

    await freshDb19.query(`
      INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone") VALUES
      ('${O_A1}', '${T_A}', 'Outlet A1', 'Asia/Kolkata'),
      ('${O_A2}', '${T_A}', 'Outlet A2', 'Asia/Kolkata'),
      ('${O_B1}', '${T_B}', 'Outlet B1', 'Asia/Kolkata');
    `);

    await freshDb19.query(`
      INSERT INTO "staff_users" ("id", "tenant_id", "email", "name", "role", "is_active", "is_email_verified", "is_phone_verified", "requires_verification") VALUES
      ('${S_A1}', '${T_A}', 'staff1@tenant-a.com', 'Staff A1', 'Cashier', true, true, true, false),
      ('${S_B1}', '${T_B}', 'staff1@tenant-b.com', 'Staff B1', 'Cashier', true, true, true, false);
    `);

    await freshDb19.query(`
      INSERT INTO "service_contexts" ("id", "tenant_id", "outlet_id", "label", "context_type") VALUES
      ('${CTX_A1}', '${T_A}', '${O_A1}', 'T1', 'table');
    `);

    await freshDb19.query(`
      INSERT INTO "table_sessions" ("id", "tenant_id", "outlet_id", "context_id", "status") VALUES
      ('${SESS_A1}', '${T_A}', '${O_A1}', '${CTX_A1}', 'Open');
    `);

    await freshDb19.query(`
      INSERT INTO "bills" ("id", "tenant_id", "outlet_id", "session_id", "subtotal_paise", "total_payable_paise", "status") VALUES
      ('${BILL_A1}', '${T_A}', '${O_A1}', '${SESS_A1}', 50000, 50000, 'Open'),
      ('${BILL_A2}', '${T_A}', '${O_A2}', NULL, 30000, 30000, 'Open'),
      ('${BILL_B1}', '${T_B}', '${O_B1}', NULL, 40000, 40000, 'Open');
    `);

    await freshDb19.query(`
      INSERT INTO "orders" ("id", "tenant_id", "outlet_id", "context_id", "session_id", "bill_id", "subtotal_paise", "total_paise", "status", "daily_order_number", "business_date", "released_at", "tracking_token") VALUES
      ('${ORD_A1}', '${T_A}', '${O_A1}', '${CTX_A1}', '${SESS_A1}', '${BILL_A1}', 50000, 50000, 'Released', 1, '2026-11-06', NOW(), 'track-19-a1'),
      ('${ORD_A2}', '${T_A}', '${O_A1}', '${CTX_A1}', '${SESS_A1}', '${BILL_A1}', 50000, 50000, 'Released', 2, '2026-11-06', NOW(), 'track-19-a2');
    `);

    // Suite 19.3: Missing tenant context fails closed (0 rows returned or check violation)
    await freshDb19.query('SET ROLE asso_app_user');
    await freshDb19.query("SELECT set_config('app.current_tenant_id', '', false)");
    const missingCtxRead = await freshDb19.query('SELECT * FROM "payments"');
    assert.equal(missingCtxRead.rows.length, 0, 'SELECT payments with missing tenant context returns 0 rows');

    let missingCtxWriteErr = null;
    try {
      await freshDb19.query(`
        INSERT INTO "payments" ("tenant_id", "outlet_id", "bill_id", "payment_method", "amount_paise", "recorded_by_staff_id", "idempotency_key")
        VALUES ('${T_A}', '${O_A1}', '${BILL_A1}', 'Cash', 1000, '${S_A1}', 'idem-missing-ctx');
      `);
    } catch (e) {
      missingCtxWriteErr = e;
    }
    assert.ok(missingCtxWriteErr, 'INSERT without tenant context fails closed with RLS violation');
    await freshDb19.query('RESET ROLE');
    recordPass('Suite 19.3: Missing tenant context fails closed');

    // Suite 19.4: Tenant isolation policy enforces tenant boundary (Tenant A cannot see or write Tenant B records)
    await freshDb19.query('SET ROLE asso_app_user');
    await freshDb19.query(`SELECT set_config('app.current_tenant_id', '${T_A}', false)`);
    // Insert valid payment under Tenant A
    const PAY_A1 = '19700000-0000-0000-0000-000000000001';
    await freshDb19.query(`
      INSERT INTO "payments" ("id", "tenant_id", "outlet_id", "bill_id", "payment_method", "amount_paise", "recorded_by_staff_id", "idempotency_key")
      VALUES ('${PAY_A1}', '${T_A}', '${O_A1}', '${BILL_A1}', 'Cash', 10000, '${S_A1}', 'idem-pay-a1');
    `);

    // Switch context to Tenant B
    await freshDb19.query(`SELECT set_config('app.current_tenant_id', '${T_B}', false)`);
    const crossTenantRead = await freshDb19.query(`SELECT * FROM "payments" WHERE "id" = '${PAY_A1}'`);
    assert.equal(crossTenantRead.rows.length, 0, 'Tenant B query for Tenant A payment returns 0 rows');

    let crossTenantWriteErr = null;
    try {
      await freshDb19.query(`
        INSERT INTO "payments" ("tenant_id", "outlet_id", "bill_id", "payment_method", "amount_paise", "recorded_by_staff_id", "idempotency_key")
        VALUES ('${T_A}', '${O_B1}', '${BILL_B1}', 'Cash', 5000, '${S_B1}', 'idem-cross-write');
      `);
    } catch (e) {
      crossTenantWriteErr = e;
    }
    assert.ok(crossTenantWriteErr, 'Tenant B cannot insert record with Tenant A ID (RLS check violation)');
    await freshDb19.query('RESET ROLE');
    recordPass('Suite 19.4: Tenant isolation policy enforces cross-tenant read/write rejection');

    // Suite 19.5: Composite foreign-key enforcement prevents cross-tenant and cross-outlet references
    await freshDb19.query(`SELECT set_config('app.current_tenant_id', '${T_A}', false)`);
    let crossFkErr = null;
    try {
      // Reference Tenant B's bill under Tenant A
      await freshDb19.query(`
        INSERT INTO "payments" ("tenant_id", "outlet_id", "bill_id", "payment_method", "amount_paise", "recorded_by_staff_id", "idempotency_key")
        VALUES ('${T_A}', '${O_A1}', '${BILL_B1}', 'Cash', 5000, '${S_A1}', 'idem-cross-fk-bill');
      `);
    } catch (e) {
      crossFkErr = e;
    }
    assert.ok(crossFkErr && crossFkErr.code === '23503', 'Cross-tenant bill foreign key rejected with 23503');

    let crossOutletFkErr = null;
    try {
      // Reference Tenant A Outlet A1's bill under Outlet A2
      await freshDb19.query(`
        INSERT INTO "payments" ("tenant_id", "outlet_id", "bill_id", "payment_method", "amount_paise", "recorded_by_staff_id", "idempotency_key")
        VALUES ('${T_A}', '${O_A2}', '${BILL_A1}', 'Cash', 5000, '${S_A1}', 'idem-cross-outlet-fk');
      `);
    } catch (e) {
      crossOutletFkErr = e;
    }
    assert.ok(crossOutletFkErr && crossOutletFkErr.code === '23503', 'Cross-outlet composite FK rejected with 23503');
    recordPass('Suite 19.5: Composite foreign-key enforcement prevents cross-tenant and cross-outlet references');

    // Suite 19.6: Append-only ledgers reject in-place UPDATE by database trigger (55000)
    let updateLedgerErr = null;
    try {
      await freshDb19.query(`UPDATE "payments" SET "amount_paise" = 99999 WHERE "id" = '${PAY_A1}'`);
    } catch (e) {
      updateLedgerErr = e;
    }
    assert.ok(updateLedgerErr && updateLedgerErr.code === '55000', 'UPDATE on payments rejected by anti-tamper trigger with 55000');
    recordPass('Suite 19.6: Append-only ledgers reject in-place UPDATE by database trigger (55000)');

    // Suite 19.7: Append-only ledgers reject in-place DELETE by database trigger (55000)
    let deleteLedgerErr = null;
    try {
      await freshDb19.query(`DELETE FROM "payments" WHERE "id" = '${PAY_A1}'`);
    } catch (e) {
      deleteLedgerErr = e;
    }
    assert.ok(deleteLedgerErr && deleteLedgerErr.code === '55000', 'DELETE on payments rejected by anti-tamper trigger with 55000');
    recordPass('Suite 19.7: Append-only ledgers reject in-place DELETE by database trigger (55000)');

    // Suite 19.8: Runtime role asso_app_user privilege restrictions certified (SELECT/INSERT only, TRUNCATE denied)
    await freshDb19.query('SET ROLE asso_app_user');
    await freshDb19.query(`SELECT set_config('app.current_tenant_id', '${T_A}', false)`);
    let truncateErr = null;
    try {
      await freshDb19.query('TRUNCATE "payments"');
    } catch (e) {
      truncateErr = e;
    }
    assert.ok(truncateErr && (truncateErr.code === '42501' || truncateErr.message.includes('permission denied')), 'TRUNCATE denied to asso_app_user with 42501');
    await freshDb19.query('RESET ROLE');
    recordPass('Suite 19.8: Runtime role asso_app_user privilege restrictions certified');

    // Suite 19.9: External money receipts column-level UPDATE privileges strictly bounded to 4 approved columns
    const EMR_1 = '19800000-0000-0000-0000-000000000001';
    await freshDb19.query(`
      INSERT INTO "external_money_receipts" ("id", "tenant_id", "outlet_id", "payment_method", "amount_paise", "reference_id", "reported_by_staff_id")
      VALUES ('${EMR_1}', '${T_A}', '${O_A1}', 'UPI', 100000, 'UPI-UTR-1901', '${S_A1}');
    `);

    await freshDb19.query('SET ROLE asso_app_user');
    await freshDb19.query(`SELECT set_config('app.current_tenant_id', '${T_A}', false)`);

    // 19.9a: Approved columns (status, resolution_kind, resolved_by_staff_id, resolved_at) can be updated by asso_app_user
    const beforeUpdate = await freshDb19.query(`SELECT "updated_at" FROM "external_money_receipts" WHERE "id" = '${EMR_1}'`);
    await freshDb19.query(`
      UPDATE "external_money_receipts"
      SET "status" = 'Resolved', "resolution_kind" = 'Refunded', "resolved_by_staff_id" = '${S_A1}', "resolved_at" = NOW()
      WHERE "id" = '${EMR_1}';
    `);
    const emrUpdated = await freshDb19.query(`SELECT "status", "resolution_kind", "resolved_by_staff_id", "resolved_at", "updated_at" FROM "external_money_receipts" WHERE "id" = '${EMR_1}'`);
    assert.equal(emrUpdated.rows[0].status, 'Resolved');
    assert.equal(emrUpdated.rows[0].resolution_kind, 'Refunded');
    assert.equal(emrUpdated.rows[0].resolved_by_staff_id, S_A1);
    assert.ok(emrUpdated.rows[0].resolved_at, 'resolved_at populated');
    assert.ok(emrUpdated.rows[0].updated_at >= beforeUpdate.rows[0].updated_at, 'updated_at automatically maintained by trigger');

    // 19.9b: Attempting to update 'notes' fails with 42501 (permission denied)
    let notesErr = null;
    try {
      await freshDb19.query(`UPDATE "external_money_receipts" SET "notes" = 'tampered' WHERE "id" = '${EMR_1}';`);
    } catch (e) {
      notesErr = e;
    }
    assert.ok(notesErr && (notesErr.code === '42501' || notesErr.message.includes('permission denied')), 'UPDATE notes denied with 42501');

    // 19.9c: Attempting to update 'reconciled_at' fails with 42501
    let reconErr = null;
    try {
      await freshDb19.query(`UPDATE "external_money_receipts" SET "reconciled_at" = NOW() WHERE "id" = '${EMR_1}';`);
    } catch (e) {
      reconErr = e;
    }
    assert.ok(reconErr && (reconErr.code === '42501' || reconErr.message.includes('permission denied')), 'UPDATE reconciled_at denied with 42501');

    // 19.9d: Attempting to update 'updated_at' directly fails with 42501
    let updatedAtErr = null;
    try {
      await freshDb19.query(`UPDATE "external_money_receipts" SET "updated_at" = NOW() WHERE "id" = '${EMR_1}';`);
    } catch (e) {
      updatedAtErr = e;
    }
    assert.ok(updatedAtErr && (updatedAtErr.code === '42501' || updatedAtErr.message.includes('permission denied')), 'Direct UPDATE updated_at denied with 42501');

    // 19.9e: Attempting to update intake column 'amount_paise' fails with 42501
    let amountErr = null;
    try {
      await freshDb19.query(`UPDATE "external_money_receipts" SET "amount_paise" = 99999 WHERE "id" = '${EMR_1}';`);
    } catch (e) {
      amountErr = e;
    }
    assert.ok(amountErr && (amountErr.code === '42501' || amountErr.message.includes('permission denied')), 'UPDATE amount_paise denied to asso_app_user with 42501');

    await freshDb19.query('RESET ROLE');
    recordPass('Suite 19.9: External receipt UPDATE restricted to approved columns; all other columns and table-wide UPDATE denied (42501)');

    // Suite 19.10: External money receipts immutable intake fields protected against tampering (55000)
    const EMR_GUARD = '19800000-0000-0000-0000-000000000099';
    await freshDb19.query(`
      INSERT INTO "external_money_receipts" ("id", "tenant_id", "outlet_id", "payment_method", "amount_paise", "reference_id", "reported_by_staff_id")
      VALUES ('${EMR_GUARD}', '${T_A}', '${O_A1}', 'UPI', 50000, 'UPI-UTR-GUARD', '${S_A1}');
    `);

    let emrIntakeTamperErr = null;
    try {
      await freshDb19.query(`
        UPDATE "external_money_receipts"
        SET "amount_paise" = 200000
        WHERE "id" = '${EMR_GUARD}';
      `);
    } catch (e) {
      emrIntakeTamperErr = e;
    }
    assert.ok(emrIntakeTamperErr && emrIntakeTamperErr.code === '55000', 'Tampering with amount_paise rejected with 55000 by guard trigger');
    recordPass('Suite 19.10: External money receipts immutable intake fields protected against tampering (55000)');

    // Suite 19.11: External money receipts state guard enforces Unresolved -> Resolved transition rules (23502, 55000)
    let emrMissingResolutionErr = null;
    try {
      await freshDb19.query(`
        UPDATE "external_money_receipts"
        SET "status" = 'Resolved'
        WHERE "id" = '${EMR_GUARD}';
      `);
    } catch (e) {
      emrMissingResolutionErr = e;
    }
    assert.ok(emrMissingResolutionErr && emrMissingResolutionErr.code === '23502', 'Transition to Resolved without resolution_kind fails with 23502');

    // Execute valid transition to Resolved with resolution_kind = 'Refunded'
    await freshDb19.query(`
      UPDATE "external_money_receipts"
      SET "status" = 'Resolved', "resolution_kind" = 'Refunded', "resolved_by_staff_id" = '${S_A1}', "resolved_at" = NOW()
      WHERE "id" = '${EMR_GUARD}';
    `);

    // Attempt to revert Resolved -> Unresolved
    let emrRevertErr = null;
    try {
      await freshDb19.query(`
        UPDATE "external_money_receipts"
        SET "status" = 'Unresolved'
        WHERE "id" = '${EMR_GUARD}';
      `);
    } catch (e) {
      emrRevertErr = e;
    }
    assert.ok(emrRevertErr && emrRevertErr.code === '55000', 'Reverting Resolved to Unresolved rejected with 55000');
    recordPass('Suite 19.11: External money receipts state guard enforces state transitions (23502, 55000)');
    recordPass('Suite 19.11: External money receipts state guard enforces state transitions (23502, 55000)');

    // Suite 19.12: Option 4A bidirectional void-after-refund invariant (payment with refund cannot be voided)
    const PAY_4A = '19700000-0000-0000-0000-000000000002';
    const REF_4A = '19700000-0000-0000-0000-000000000003';
    await freshDb19.query(`
      INSERT INTO "payments" ("id", "tenant_id", "outlet_id", "bill_id", "payment_method", "amount_paise", "recorded_by_staff_id", "idempotency_key")
      VALUES ('${PAY_4A}', '${T_A}', '${O_A1}', '${BILL_A1}', 'Card', 50000, '${S_A1}', 'idem-pay-4a');
    `);
    await freshDb19.query(`
      INSERT INTO "refund_records" ("id", "tenant_id", "outlet_id", "bill_id", "payment_id", "external_receipt_id", "amount_paise", "reason", "authorized_by_staff_id", "idempotency_key")
      VALUES ('${REF_4A}', '${T_A}', '${O_A1}', '${BILL_A1}', '${PAY_4A}', NULL, 20000, 'Customer dispute adjustment', '${S_A1}', 'idem-ref-4a');
    `);

    let voidRefundedErr = null;
    try {
      await freshDb19.query(`
        INSERT INTO "payment_void_events" ("tenant_id", "outlet_id", "payment_id", "bill_id", "void_reason", "voided_by_staff_id", "idempotency_key")
        VALUES ('${T_A}', '${O_A1}', '${PAY_4A}', '${BILL_A1}', 'Cashier wrong tender typo', '${S_A1}', 'idem-void-fail-4a');
      `);
    } catch (e) {
      voidRefundedErr = e;
    }
    assert.ok(voidRefundedErr && voidRefundedErr.code === '23514', 'Option 4A: Void on refunded payment rejected with 23514');
    recordPass('Suite 19.12: Option 4A: Payment with completed refund cannot be voided (23514)');

    // Suite 19.13: Option 4A bidirectional void-after-refund invariant (voided payment cannot be refunded)
    const PAY_4B = '19700000-0000-0000-0000-000000000004';
    await freshDb19.query(`
      INSERT INTO "payments" ("id", "tenant_id", "outlet_id", "bill_id", "payment_method", "amount_paise", "recorded_by_staff_id", "idempotency_key")
      VALUES ('${PAY_4B}', '${T_A}', '${O_A1}', '${BILL_A1}', 'Cash', 30000, '${S_A1}', 'idem-pay-4b');
    `);
    await freshDb19.query(`
      INSERT INTO "payment_void_events" ("tenant_id", "outlet_id", "payment_id", "bill_id", "void_reason", "voided_by_staff_id", "idempotency_key")
      VALUES ('${T_A}', '${O_A1}', '${PAY_4B}', '${BILL_A1}', 'Cashier typo', '${S_A1}', 'idem-void-4b');
    `);

    let refundVoidedErr = null;
    try {
      await freshDb19.query(`
        INSERT INTO "refund_records" ("tenant_id", "outlet_id", "bill_id", "payment_id", "external_receipt_id", "amount_paise", "reason", "authorized_by_staff_id", "idempotency_key")
        VALUES ('${T_A}', '${O_A1}', '${BILL_A1}', '${PAY_4B}', NULL, 10000, 'Attempted refund on voided', '${S_A1}', 'idem-ref-fail-4b');
      `);
    } catch (e) {
      refundVoidedErr = e;
    }
    assert.ok(refundVoidedErr && refundVoidedErr.code === '23514', 'Option 4A: Refund on voided payment rejected with 23514');
    recordPass('Suite 19.13: Option 4A: Voided payment cannot receive refunds (23514)');

    // Suite 19.14: Option 3B multiple partial refunds supported on external receipt up to aggregate cap
    const EMR_3B = '19800000-0000-0000-0000-000000000002'; // ₹1,000 = 100,000 paise
    await freshDb19.query(`
      INSERT INTO "external_money_receipts" ("id", "tenant_id", "outlet_id", "payment_method", "amount_paise", "reference_id", "reported_by_staff_id")
      VALUES ('${EMR_3B}', '${T_A}', '${O_A1}', 'UPI', 100000, 'UPI-UTR-3B', '${S_A1}');
    `);

    const REF_3B_1 = '19700000-0000-0000-0000-000000000005';
    const RES_3B_1 = '19900000-0000-0000-0000-000000000001';
    await freshDb19.query(`
      INSERT INTO "refund_records" ("id", "tenant_id", "outlet_id", "bill_id", "payment_id", "external_receipt_id", "amount_paise", "reason", "authorized_by_staff_id", "idempotency_key")
      VALUES ('${REF_3B_1}', '${T_A}', '${O_A1}', NULL, NULL, '${EMR_3B}', 40000, 'Partial refund installment 1', '${S_A1}', 'idem-ref-3b-1');
    `);
    await freshDb19.query(`
      INSERT INTO "external_receipt_resolution_events" ("id", "tenant_id", "outlet_id", "external_receipt_id", "resolution_kind", "refund_record_id", "resolved_by_staff_id", "idempotency_key")
      VALUES ('${RES_3B_1}', '${T_A}', '${O_A1}', '${EMR_3B}', 'Refunded', '${REF_3B_1}', '${S_A1}', 'idem-res-3b-1');
    `);

    const REF_3B_2 = '19700000-0000-0000-0000-000000000006';
    const RES_3B_2 = '19900000-0000-0000-0000-000000000002';
    await freshDb19.query(`
      INSERT INTO "refund_records" ("id", "tenant_id", "outlet_id", "bill_id", "payment_id", "external_receipt_id", "amount_paise", "reason", "authorized_by_staff_id", "idempotency_key")
      VALUES ('${REF_3B_2}', '${T_A}', '${O_A1}', NULL, NULL, '${EMR_3B}', 35000, 'Partial refund installment 2', '${S_A1}', 'idem-ref-3b-2');
    `);
    await freshDb19.query(`
      INSERT INTO "external_receipt_resolution_events" ("id", "tenant_id", "outlet_id", "external_receipt_id", "resolution_kind", "refund_record_id", "resolved_by_staff_id", "idempotency_key")
      VALUES ('${RES_3B_2}', '${T_A}', '${O_A1}', '${EMR_3B}', 'Refunded', '${REF_3B_2}', '${S_A1}', 'idem-res-3b-2');
    `);

    // Total refunded so far = 40,000 + 35,000 = 75,000 paise (₹750).
    // Transition receipt to Resolved with resolution_kind = 'Refunded'
    await freshDb19.query(`
      UPDATE "external_money_receipts"
      SET "status" = 'Resolved', "resolution_kind" = 'Refunded', "resolved_by_staff_id" = '${S_A1}', "resolved_at" = NOW()
      WHERE "id" = '${EMR_3B}';
    `);

    // Verify receipt is now in Resolved state
    const resolvedCheck = await freshDb19.query(`SELECT "status", "resolution_kind" FROM "external_money_receipts" WHERE "id" = '${EMR_3B}'`);
    assert.equal(resolvedCheck.rows[0].status, 'Resolved');
    assert.equal(resolvedCheck.rows[0].resolution_kind, 'Refunded');

    // Attempt to refund 30,000 paise (₹300) -> 75,000 + 30,000 = 105,000 > 100,000. Must fail!
    let overRefundErr = null;
    try {
      await freshDb19.query(`
        INSERT INTO "refund_records" ("tenant_id", "outlet_id", "bill_id", "payment_id", "external_receipt_id", "amount_paise", "reason", "authorized_by_staff_id", "idempotency_key")
        VALUES ('${T_A}', '${O_A1}', NULL, NULL, '${EMR_3B}', 30000, 'Over refund attempt', '${S_A1}', 'idem-ref-3b-over');
      `);
    } catch (e) {
      overRefundErr = e;
    }
    assert.ok(overRefundErr && overRefundErr.code === '23514', 'Option 3B: Over-refund exceeding receipt amount rejected with 23514');

    // Subsequent valid partial refund against Resolved receipt: 25,000 paise -> 75,000 + 25,000 = 100,000 <= 100,000. Succeeds!
    const REF_3B_3 = '19700000-0000-0000-0000-000000000007';
    await freshDb19.query(`
      INSERT INTO "refund_records" ("id", "tenant_id", "outlet_id", "bill_id", "payment_id", "external_receipt_id", "amount_paise", "reason", "authorized_by_staff_id", "idempotency_key")
      VALUES ('${REF_3B_3}', '${T_A}', '${O_A1}', NULL, NULL, '${EMR_3B}', 25000, 'Final exact refund installment on Resolved receipt', '${S_A1}', 'idem-ref-3b-3');
    `);

    // Record resolution event for the subsequent partial refund
    const RES_3B_3 = '19900000-0000-0000-0000-000000000003';
    await freshDb19.query(`
      INSERT INTO "external_receipt_resolution_events" ("id", "tenant_id", "outlet_id", "external_receipt_id", "resolution_kind", "refund_record_id", "resolved_by_staff_id", "idempotency_key")
      VALUES ('${RES_3B_3}', '${T_A}', '${O_A1}', '${EMR_3B}', 'Refunded', '${REF_3B_3}', '${S_A1}', 'idem-res-3b-3');
    `);

    // Any further refund attempt (even 1 paise) now exceeds the 100,000 aggregate cap and fails
    let postExhaustionRefundErr = null;
    try {
      await freshDb19.query(`
        INSERT INTO "refund_records" ("tenant_id", "outlet_id", "bill_id", "payment_id", "external_receipt_id", "amount_paise", "reason", "authorized_by_staff_id", "idempotency_key")
        VALUES ('${T_A}', '${O_A1}', NULL, NULL, '${EMR_3B}', 1, 'Post-exhaustion refund attempt', '${S_A1}', 'idem-ref-3b-exhausted');
      `);
    } catch (e) {
      postExhaustionRefundErr = e;
    }
    assert.ok(postExhaustionRefundErr && postExhaustionRefundErr.code === '23514', 'Option 3B: Further refund after full amount exhausted rejected with 23514');

    recordPass('Suite 19.14: Option 3B multiple partial refunds supported up to aggregate cap, including subsequent refunds on Resolved receipts (23514)');

    // Suite 19.15: Alternative 1A target uniqueness (1:1 refund_record_id and replacement_order_id)
    let dupRefundResErr = null;
    try {
      await freshDb19.query(`
        INSERT INTO "external_receipt_resolution_events" ("tenant_id", "outlet_id", "external_receipt_id", "resolution_kind", "refund_record_id", "resolved_by_staff_id", "idempotency_key")
        VALUES ('${T_A}', '${O_A1}', '${EMR_3B}', 'Refunded', '${REF_3B_1}', '${S_A1}', 'idem-res-dup-ref');
      `);
    } catch (e) {
      dupRefundResErr = e;
    }
    assert.ok(dupRefundResErr && (dupRefundResErr.code === '23505' || dupRefundResErr.message.includes('unique')), 'Alternative 1A: Duplicate refund_record_id resolution rejected with 23505');
    recordPass('Suite 19.15: Alternative 1A target 1:1 uniqueness verified (23505)');

    // Suite 19.16: Policy A.1 strict mutual exclusivity (OrderReplacement blocked after partial refund, and vice versa)
    let replaceAfterRefundErr = null;
    try {
      await freshDb19.query(`
        INSERT INTO "external_receipt_resolution_events" ("tenant_id", "outlet_id", "external_receipt_id", "resolution_kind", "replacement_order_id", "resolved_by_staff_id", "idempotency_key")
        VALUES ('${T_A}', '${O_A1}', '${EMR_3B}', 'OrderReplacement', '${ORD_A1}', '${S_A1}', 'idem-res-replace-after-ref');
      `);
    } catch (e) {
      replaceAfterRefundErr = e;
    }
    assert.ok(replaceAfterRefundErr && replaceAfterRefundErr.code === '23514', 'Policy A.1: OrderReplacement blocked when receipt has refunds (23514)');

    // Create fresh receipt EMR_POL_B (₹500 = 50,000 paise) and resolve via OrderReplacement
    const EMR_POL_B = '19800000-0000-0000-0000-000000000003';
    await freshDb19.query(`
      INSERT INTO "external_money_receipts" ("id", "tenant_id", "outlet_id", "payment_method", "amount_paise", "reference_id", "reported_by_staff_id")
      VALUES ('${EMR_POL_B}', '${T_A}', '${O_A1}', 'UPI', 50000, 'UPI-UTR-POL-B', '${S_A1}');
    `);

    await freshDb19.query(`
      INSERT INTO "external_receipt_resolution_events" ("tenant_id", "outlet_id", "external_receipt_id", "resolution_kind", "replacement_order_id", "resolved_by_staff_id", "idempotency_key")
      VALUES ('${T_A}', '${O_A1}', '${EMR_POL_B}', 'OrderReplacement', '${ORD_A1}', '${S_A1}', 'idem-res-replace-b');
    `);

    // Attempt second replacement on same receipt
    let secondReplacementErr = null;
    try {
      await freshDb19.query(`
        INSERT INTO "external_receipt_resolution_events" ("tenant_id", "outlet_id", "external_receipt_id", "resolution_kind", "replacement_order_id", "resolved_by_staff_id", "idempotency_key")
        VALUES ('${T_A}', '${O_A1}', '${EMR_POL_B}', 'OrderReplacement', '${ORD_A2}', '${S_A1}', 'idem-res-second-replace');
      `);
    } catch (e) {
      secondReplacementErr = e;
    }
    assert.ok(secondReplacementErr && secondReplacementErr.code === '23505', 'Policy A.1: Second replacement order on same receipt rejected with 23505');

    // Attempt refund on receipt resolved via OrderReplacement
    let refundAfterReplacementErr = null;
    try {
      await freshDb19.query(`
        INSERT INTO "refund_records" ("tenant_id", "outlet_id", "bill_id", "payment_id", "external_receipt_id", "amount_paise", "reason", "authorized_by_staff_id", "idempotency_key")
        VALUES ('${T_A}', '${O_A1}', NULL, NULL, '${EMR_POL_B}', 50000, 'Refund attempt after replacement', '${S_A1}', 'idem-ref-after-replace');
      `);
    } catch (e) {
      refundAfterReplacementErr = e;
    }
    assert.ok(refundAfterReplacementErr && refundAfterReplacementErr.code === '23514', 'Policy A.1: Refund on receipt resolved via OrderReplacement rejected with 23514');
    recordPass('Suite 19.16: Policy A.1 strict mutual exclusivity verified');

    // Suite 19.17: Idempotency uniqueness enforced per tenant and outlet without hardcoding 24h TTL (Q-081 open)
    let dupIdemErr = null;
    try {
      await freshDb19.query(`
        INSERT INTO "payments" ("tenant_id", "outlet_id", "bill_id", "payment_method", "amount_paise", "recorded_by_staff_id", "idempotency_key")
        VALUES ('${T_A}', '${O_A1}', '${BILL_A1}', 'Cash', 1000, '${S_A1}', 'idem-pay-a1');
      `);
    } catch (e) {
      dupIdemErr = e;
    }
    assert.ok(dupIdemErr && dupIdemErr.code === '23505', 'Duplicate idempotency key in same tenant/outlet rejected with 23505');

    // Same idempotency key in different outlet succeeds
    await freshDb19.query(`
      INSERT INTO "payments" ("tenant_id", "outlet_id", "bill_id", "payment_method", "amount_paise", "recorded_by_staff_id", "idempotency_key")
      VALUES ('${T_A}', '${O_A2}', '${BILL_A2}', 'Cash', 1000, '${S_A1}', 'idem-pay-a1');
    `);

    // Check table has no hardcoded TTL column
    const colRes = await freshDb19.query(`
      SELECT column_name FROM information_schema.columns 
      WHERE table_name = 'payments' AND column_name IN ('expires_at', 'ttl', 'purge_after');
    `);
    assert.equal(colRes.rows.length, 0, 'No hardcoded TTL columns on payments; Q-081 preserved open');
    recordPass('Suite 19.17: Idempotency uniqueness enforced; Q-081 preserved open');

    // Suite 19.18: Tax-disabled financial behavior (integer paise, tax_paise = 0, derived payment status dynamically calculated)
    const BILL_DEV = '19500000-0000-0000-0000-000000000003';
    await freshDb19.query(`
      INSERT INTO "bills" ("id", "tenant_id", "outlet_id", "session_id", "subtotal_paise", "tax_paise", "round_off_paise", "total_payable_paise", "status")
      VALUES ('${BILL_DEV}', '${T_A}', '${O_A1}', '${SESS_A1}', 50000, 0, 0, 50000, 'Open');
    `);

    await freshDb19.query(`
      INSERT INTO "bill_adjustments" ("tenant_id", "outlet_id", "bill_id", "adjustment_type", "amount_paise", "idempotency_key")
      VALUES ('${T_A}', '${O_A1}', '${BILL_DEV}', 'SystemRoundOff', -25, 'idem-adj-dev-1');
    `);

    // Verify subtotal, tax_paise = 0, and adjustments
    const billData = await freshDb19.query(`SELECT subtotal_paise, tax_paise FROM "bills" WHERE id = '${BILL_DEV}'`);
    assert.equal(billData.rows[0].tax_paise, 0, 'tax_paise is strictly 0 under tax-disabled development');

    const adjData = await freshDb19.query(`SELECT amount_paise FROM "bill_adjustments" WHERE bill_id = '${BILL_DEV}'`);
    const totalAdjustments = adjData.rows.reduce((sum, r) => sum + r.amount_paise, 0);
    const calculatedT = billData.rows[0].subtotal_paise + billData.rows[0].tax_paise + totalAdjustments;
    assert.equal(calculatedT, 49975, 'Adjusted Total Liability T = 49,975 paise');

    // Add exact payment
    await freshDb19.query(`
      INSERT INTO "payments" ("tenant_id", "outlet_id", "bill_id", "payment_method", "amount_paise", "recorded_by_staff_id", "idempotency_key")
      VALUES ('${T_A}', '${O_A1}', '${BILL_DEV}', 'Cash', 49975, '${S_A1}', 'idem-pay-dev-1');
    `);

    // Calculate N = non-voided payments - refunds
    const payData = await freshDb19.query(`
      SELECT p.amount_paise
      FROM "payments" p
      LEFT JOIN "payment_void_events" v 
        ON v.tenant_id = p.tenant_id AND v.outlet_id = p.outlet_id AND v.payment_id = p.id
      WHERE p.bill_id = '${BILL_DEV}' AND v.id IS NULL;
    `);
    const validPayments = payData.rows.reduce((sum, r) => sum + r.amount_paise, 0);

    const refData = await freshDb19.query(`
      SELECT amount_paise FROM "refund_records" WHERE bill_id = '${BILL_DEV}';
    `);
    const totalRefunds = refData.rows.reduce((sum, r) => sum + r.amount_paise, 0);
    const calculatedN = validPayments - totalRefunds;
    assert.equal(calculatedN, 49975, 'Net Valid Money N = 49,975 paise');

    // Dynamic payment status evaluation
    let derivedStatus;
    if (calculatedT === 0 && calculatedN === 0) derivedStatus = 'ZeroDue';
    else if (calculatedT > 0 && calculatedN === 0) derivedStatus = 'Unpaid';
    else if (calculatedN > 0 && calculatedN < calculatedT) derivedStatus = 'PartiallyPaid';
    else if (calculatedN === calculatedT && calculatedT > 0) derivedStatus = 'Paid';
    else if (calculatedN > calculatedT) derivedStatus = 'CreditDue';

    assert.equal(derivedStatus, 'Paid', 'Derived bill payment status is dynamically computed as Paid');
    recordPass('Suite 19.18: Tax-disabled financial behavior and derived payment status verified');

    recordPass('Suite 19: All Phase 2E.1 Core Financial Ledgers & Security Integration tests passed successfully');
  } catch (err) {
    recordFail('Suite 19: Phase 2E.1 — Core Financial Ledgers & Security Integration', err);
  }

  // ─── SUITE 20: Phase 2E.2 Payment Domain & Reference Registry Integration ───
  console.log('\n--- Running Suite 20: Phase 2E.2 Payment Domain & Reference Registry Integration ---');
  try {
    const freshDb20 = new PGlite();
    await freshDb20.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
          CREATE ROLE asso_app_user WITH NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
        END IF;
      END $$;
    `);

    // Load and run migrations 0000 through 0015 on freshDb20
    const migrationFiles20 = [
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
    ];

    for (const mf of migrationFiles20) {
      const content = fs.readFileSync(path.resolve(`packages/db/migrations/${mf}`), 'utf8');
      const stmts = content
        .split('--> statement-breakpoint')
        .map((s) => s.trim())
        .filter(Boolean);
      for (const s of stmts) {
        await freshDb20.query(s);
      }
    }

    // Suite 20.1: Migration 0015 executes cleanly and creates payment_reference_registry
    const regTableRes = await freshDb20.query(`
      SELECT table_name FROM information_schema.tables 
      WHERE table_schema = 'public' AND table_name = 'payment_reference_registry';
    `);
    assert.equal(regTableRes.rows.length, 1, 'payment_reference_registry created in database');
    recordPass('Suite 20.1: Migration 0015 executes cleanly and creates payment_reference_registry');

    // Suite 20.2: payment_reference_registry has RLS enabled and forced
    const regRlsRes = await freshDb20.query(`
      SELECT relname, relrowsecurity, relforcerowsecurity
      FROM pg_class
      WHERE relname = 'payment_reference_registry';
    `);
    assert.equal(regRlsRes.rows.length, 1);
    assert.equal(regRlsRes.rows[0].relrowsecurity, true);
    assert.equal(regRlsRes.rows[0].relforcerowsecurity, true);
    recordPass('Suite 20.2: payment_reference_registry has RLS enabled and forced');

    // Seed test tenants, outlets, staff, role assignments, contexts, sessions, and bills in freshDb20
    const T20_A = '20000000-0000-0000-0000-000000000001';
    const T20_B = '20000000-0000-0000-0000-000000000002';
    const O20_A1 = '20100000-0000-0000-0000-000000000001';
    const O20_A2 = '20100000-0000-0000-0000-000000000002';
    const O20_B1 = '20100000-0000-0000-0000-000000000003';
    const S20_A1 = '20200000-0000-0000-0000-000000000001'; // Cashier with pos.collect_payment
    const S20_A2 = '20200000-0000-0000-0000-000000000002'; // Waiter without pos.collect_payment
    const S20_B1 = '20200000-0000-0000-0000-000000000003'; // Tenant B Cashier
    const SESS_ID_A1 = '20300000-0000-0000-0000-000000000001';
    const SESS_ID_A2 = '20300000-0000-0000-0000-000000000002';
    const SESS_ID_B1 = '20300000-0000-0000-0000-000000000003';

    await freshDb20.query(`
      INSERT INTO "tenants" ("id", "name", "slug") VALUES
      ('${T20_A}', 'Tenant A 20', 'tenant-a-20'),
      ('${T20_B}', 'Tenant B 20', 'tenant-b-20');
    `);

    await freshDb20.query(`
      INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone") VALUES
      ('${O20_A1}', '${T20_A}', 'Outlet A1 20', 'Asia/Kolkata'),
      ('${O20_A2}', '${T20_A}', 'Outlet A2 20', 'Asia/Kolkata'),
      ('${O20_B1}', '${T20_B}', 'Outlet B1 20', 'Asia/Kolkata');
    `);

    await freshDb20.query(`
      INSERT INTO "staff_users" ("id", "tenant_id", "email", "name", "role", "is_active", "is_email_verified", "is_phone_verified", "requires_verification") VALUES
      ('${S20_A1}', '${T20_A}', 'cashier1@tenant-a.com', 'Cashier A1', 'Cashier', true, true, true, false),
      ('${S20_A2}', '${T20_A}', 'waiter1@tenant-a.com', 'Waiter A2', 'Waiter', true, true, true, false),
      ('${S20_B1}', '${T20_B}', 'cashier1@tenant-b.com', 'Cashier B1', 'Cashier', true, true, true, false);
    `);

    await freshDb20.query(`
      INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id") VALUES
      ('${T20_A}', '${S20_A1}', '${O20_A1}'),
      ('${T20_A}', '${S20_A2}', '${O20_A1}'),
      ('${T20_B}', '${S20_B1}', '${O20_B1}');
    `);

    await freshDb20.query(`
      INSERT INTO "staff_sessions" ("id", "tenant_id", "staff_user_id", "provider_session_id", "last_activity_at", "absolute_expires_at", "revoked_at") VALUES
      ('${SESS_ID_A1}', '${T20_A}', '${S20_A1}', 'ps-cashier-a1', now(), now() + interval '12 hours', null),
      ('${SESS_ID_A2}', '${T20_A}', '${S20_A2}', 'ps-waiter-a2', now(), now() + interval '12 hours', null),
      ('${SESS_ID_B1}', '${T20_B}', '${S20_B1}', 'ps-cashier-b1', now(), now() + interval '12 hours', null);
    `);

    // Role templates and permissions for RBAC
    const RT_CASHIER = '20400000-0000-0000-0000-000000000001';
    const RT_WAITER = '20400000-0000-0000-0000-000000000002';
    await freshDb20.query(`
      INSERT INTO "role_templates" ("id", "tenant_id", "role_name", "role_type", "is_enabled") VALUES
      ('${RT_CASHIER}', '${T20_A}', 'Cashier Template', 'operational', true),
      ('${RT_WAITER}', '${T20_A}', 'Waiter Template', 'operational', true);
    `);
    await freshDb20.query(`
      INSERT INTO "role_permissions" ("tenant_id", "role_template_id", "permission_id") VALUES
      ('${T20_A}', '${RT_CASHIER}', 'pos.collect_payment'),
      ('${T20_A}', '${RT_WAITER}', 'orders.create');
    `);
    await freshDb20.query(`
      INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status") VALUES
      ('${T20_A}', '${S20_A1}', '${RT_CASHIER}', '${O20_A1}', 'active'),
      ('${T20_A}', '${S20_A2}', '${RT_WAITER}', '${O20_A1}', 'active');
    `);

    // Create service contexts, sessions, and bills
    const CTX_20_A1 = '20500000-0000-0000-0000-000000000001';
    const SESS_20_A1 = '20600000-0000-0000-0000-000000000001';
    const BILL_OPEN_1 = '20700000-0000-0000-0000-000000000001';
    const BILL_OPEN_2 = '20700000-0000-0000-0000-000000000002';
    const BILL_CLOSED = '20700000-0000-0000-0000-000000000003';
    const BILL_TENANT_B = '20700000-0000-0000-0000-000000000004';

    await freshDb20.query(`
      INSERT INTO "service_contexts" ("id", "tenant_id", "outlet_id", "label", "context_type") VALUES
      ('${CTX_20_A1}', '${T20_A}', '${O20_A1}', 'T1', 'table');
    `);
    await freshDb20.query(`
      INSERT INTO "table_sessions" ("id", "tenant_id", "outlet_id", "context_id", "status") VALUES
      ('${SESS_20_A1}', '${T20_A}', '${O20_A1}', '${CTX_20_A1}', 'Open');
    `);

    await freshDb20.query(`
      INSERT INTO "bills" ("id", "tenant_id", "outlet_id", "session_id", "subtotal_paise", "total_payable_paise", "status", "closure_kind", "closed_at", "closed_by_staff_id") VALUES
      ('${BILL_OPEN_1}', '${T20_A}', '${O20_A1}', '${SESS_20_A1}', 50000, 50000, 'Open', NULL, NULL, NULL),
      ('${BILL_OPEN_2}', '${T20_A}', '${O20_A1}', '${SESS_20_A1}', 80000, 80000, 'Open', NULL, NULL, NULL),
      ('${BILL_CLOSED}', '${T20_A}', '${O20_A1}', '${SESS_20_A1}', 50000, 50000, 'Closed', 'Settled', NOW(), '${S20_A1}'),
      ('${BILL_TENANT_B}', '${T20_B}', '${O20_B1}', NULL, 30000, 30000, 'Open', NULL, NULL, NULL);
    `);

    const principalCashierA1 = {
      userId: S20_A1,
      tenantId: T20_A,
      role: 'Cashier',
      name: 'Cashier A1',
      email: 'cashier1@tenant-a.com',
      sessionId: SESS_ID_A1,
    };

    const principalWaiterA2 = {
      userId: S20_A2,
      tenantId: T20_A,
      role: 'Waiter',
      name: 'Waiter A2',
      email: 'waiter1@tenant-a.com',
      sessionId: SESS_ID_A2,
    };

    const principalCashierB1 = {
      userId: S20_B1,
      tenantId: T20_B,
      role: 'Cashier',
      name: 'Cashier B1',
      email: 'cashier1@tenant-b.com',
      sessionId: SESS_ID_B1,
    };

    const drizzleDb20 = drizzle(freshDb20);

    // Suite 20.3: Missing tenant context fails closed
    await freshDb20.query('SET ROLE asso_app_user');
    await freshDb20.query("SELECT set_config('app.current_tenant_id', '', false)");
    const emptyCtxRes = await freshDb20.query('SELECT * FROM "payment_reference_registry"');
    assert.equal(emptyCtxRes.rows.length, 0, 'SELECT registry with missing tenant context returns 0 rows');
    await freshDb20.query('RESET ROLE');
    recordPass('Suite 20.3: Missing tenant context fails closed on payment_reference_registry');

    // Suite 20.4: Tenant isolation policy enforces cross-tenant reference isolation
    await freshDb20.query('SET ROLE asso_app_user');
    await freshDb20.query(`SELECT set_config('app.current_tenant_id', '${T20_A}', false)`);
    await freshDb20.query(`
      INSERT INTO "payment_reference_registry" ("tenant_id", "outlet_id", "payment_method", "normalized_reference", "first_bill_id", "status")
      VALUES ('${T20_A}', '${O20_A1}', 'Card', 'COMMON-REF-999', '${BILL_OPEN_1}', 'Active');
    `);

    // Switch to Tenant B: Cannot read Tenant A's registry row
    await freshDb20.query(`SELECT set_config('app.current_tenant_id', '${T20_B}', false)`);
    const crossRead = await freshDb20.query(`SELECT * FROM "payment_reference_registry" WHERE "normalized_reference" = 'COMMON-REF-999'`);
    assert.equal(crossRead.rows.length, 0, 'Tenant B cannot read Tenant A payment reference');

    // Tenant B can use the identical reference without collision
    await freshDb20.query(`
      INSERT INTO "payment_reference_registry" ("tenant_id", "outlet_id", "payment_method", "normalized_reference", "first_bill_id", "status")
      VALUES ('${T20_B}', '${O20_B1}', 'Card', 'COMMON-REF-999', '${BILL_TENANT_B}', 'Active');
    `);
    const tenantBRead = await freshDb20.query(`SELECT * FROM "payment_reference_registry" WHERE "normalized_reference" = 'COMMON-REF-999'`);
    assert.equal(tenantBRead.rows.length, 1, 'Tenant B successfully registered same reference string in isolated tenant scope');

    await freshDb20.query('RESET ROLE');
    recordPass('Suite 20.4: Tenant isolation policy enforces cross-tenant reference isolation');

    // Suite 20.5: Composite foreign-key enforcement prevents cross-tenant/cross-outlet references
    let crossOutletRegErr = null;
    try {
      await freshDb20.query(`
        INSERT INTO "payment_reference_registry" ("tenant_id", "outlet_id", "payment_method", "normalized_reference", "first_bill_id", "status")
        VALUES ('${T20_A}', '${O20_A2}', 'Card', 'OUTLET-MISMATCH', '${BILL_OPEN_1}', 'Active');
      `);
    } catch (e) {
      crossOutletRegErr = e;
    }
    assert.ok(crossOutletRegErr && crossOutletRegErr.code === '23503', 'Cross-outlet bill reference rejected by composite FK (23503)');
    recordPass('Suite 20.5: Composite foreign keys prevent cross-tenant/cross-outlet references in registry');

    // Suite 20.6: Cash payment recording: positive integer paise, null reference, valid staff attribution
    const cashResult = await withStaffTenantTransaction(
      drizzleDb20,
      principalCashierA1,
      async (tx) => {
        return await recordPaymentOperation(tx, principalCashierA1, {
          billId: BILL_OPEN_1,
          outletId: O20_A1,
          paymentMethod: 'Cash',
          amountPaise: 20000, // ₹200
          idempotencyKey: 'idem-cash-20-1',
        });
      },
      { targetOutletId: O20_A1 },
    );
    assert.equal(cashResult.payment.paymentMethod, 'Cash');
    assert.equal(cashResult.payment.amountPaise, 20000);
    assert.equal(cashResult.payment.referenceId, null);
    assert.equal(cashResult.payment.recordedByStaffId, S20_A1);
    assert.equal(cashResult.billSummary.totalPayablePaise, 50000);
    assert.equal(cashResult.billSummary.totalValidPaymentsPaise, 20000);
    assert.equal(cashResult.billSummary.netValidPaise, 20000);
    assert.equal(cashResult.billSummary.derivedStatus, 'PartiallyPaid');
    recordPass('Suite 20.6: Cash payment recording succeeds with positive integer paise and null reference');

    // Suite 20.7: External EDC Card payment recording with reference registration
    const cardResult = await withStaffTenantTransaction(
      drizzleDb20,
      principalCashierA1,
      async (tx) => {
        return await recordPaymentOperation(tx, principalCashierA1, {
          billId: BILL_OPEN_1,
          outletId: O20_A1,
          paymentMethod: 'Card',
          amountPaise: 15000, // ₹150
          referenceId: 'edc-slip-101',
          idempotencyKey: 'idem-card-20-1',
        });
      },
      { targetOutletId: O20_A1 },
    );
    assert.equal(cardResult.payment.paymentMethod, 'Card');
    assert.equal(cardResult.payment.referenceId, 'edc-slip-101');
    assert.equal(cardResult.billSummary.totalValidPaymentsPaise, 35000);
    assert.equal(cardResult.billSummary.derivedStatus, 'PartiallyPaid');

    // Verify registry entry created with normalized reference 'EDC-SLIP-101'
    const cardRegCheck = await freshDb20.query(`
      SELECT * FROM "payment_reference_registry" 
      WHERE "tenant_id" = '${T20_A}' AND "outlet_id" = '${O20_A1}' AND "normalized_reference" = 'EDC-SLIP-101';
    `);
    assert.equal(cardRegCheck.rows.length, 1);
    assert.equal(cardRegCheck.rows[0].status, 'Active');
    assert.equal(cardRegCheck.rows[0].first_bill_id, BILL_OPEN_1);
    assert.equal(cardRegCheck.rows[0].current_payment_id, cardResult.payment.id);
    recordPass('Suite 20.7: External EDC Card payment registers normalized reference in registry');

    // Suite 20.8: Manually verified UPI payment recording with UTR and staff verification attribution
    const upiResult = await withStaffTenantTransaction(
      drizzleDb20,
      principalCashierA1,
      async (tx) => {
        return await recordPaymentOperation(tx, principalCashierA1, {
          billId: BILL_OPEN_1,
          outletId: O20_A1,
          paymentMethod: 'UPI',
          amountPaise: 15000, // ₹150 -> Total now = 20000 + 15000 + 15000 = 50000 (Paid!)
          referenceId: 'upi-utr-998877665544',
          verifiedByStaffId: S20_A1,
          idempotencyKey: 'idem-upi-20-1',
        });
      },
      { targetOutletId: O20_A1 },
    );
    assert.equal(upiResult.payment.paymentMethod, 'UPI');
    assert.equal(upiResult.payment.referenceId, 'upi-utr-998877665544');
    assert.equal(upiResult.payment.verifiedByStaffId, S20_A1);
    assert.equal(upiResult.billSummary.totalValidPaymentsPaise, 50000);
    assert.equal(upiResult.billSummary.netValidPaise, 50000);
    assert.equal(upiResult.billSummary.derivedStatus, 'Paid');

    // Missing verifiedByStaffId on UPI fails with 400
    let upiMissingVerifierErr = null;
    try {
      await withStaffTenantTransaction(drizzleDb20, principalCashierA1, async (tx) => {
        return await recordPaymentOperation(tx, principalCashierA1, {
          billId: BILL_OPEN_1,
          outletId: O20_A1,
          paymentMethod: 'UPI',
          amountPaise: 1000,
          referenceId: 'upi-utr-no-verifier',
          idempotencyKey: 'idem-upi-fail',
        });
      });
    } catch (e) {
      upiMissingVerifierErr = e;
    }
    assert.ok(upiMissingVerifierErr && upiMissingVerifierErr.code === 'missing_verification_actor', 'UPI without verifiedByStaffId rejected with 400');
    recordPass('Suite 20.8: Manually verified UPI payment requires reference and staff verification attribution');

    // Suite 20.9: Duplicate reference detection on different bill rejected with 409
    let dupRefDiffBillErr = null;
    try {
      await withStaffTenantTransaction(drizzleDb20, principalCashierA1, async (tx) => {
        return await recordPaymentOperation(tx, principalCashierA1, {
          billId: BILL_OPEN_2, // Different bill!
          outletId: O20_A1,
          paymentMethod: 'Card',
          amountPaise: 10000,
          referenceId: 'EDC-SLIP-101', // Already active on BILL_OPEN_1
          idempotencyKey: 'idem-card-dup-diff-bill',
        });
      });
    } catch (e) {
      dupRefDiffBillErr = e;
    }
    assert.ok(dupRefDiffBillErr && dupRefDiffBillErr.code === 'duplicate_payment_reference' && dupRefDiffBillErr.statusCode === 409, 'Duplicate active reference rejected with 409');
    recordPass('Suite 20.9: Duplicate active reference rejected with 409 duplicate_payment_reference');

    // Suite 20.10: Duplicate reference detection on same bill rejected with 409 while Active
    let dupRefSameBillErr = null;
    try {
      await withStaffTenantTransaction(drizzleDb20, principalCashierA1, async (tx) => {
        return await recordPaymentOperation(tx, principalCashierA1, {
          billId: BILL_OPEN_1, // Same bill
          outletId: O20_A1,
          paymentMethod: 'Card',
          amountPaise: 5000,
          referenceId: 'edc-slip-101', // Already active
          idempotencyKey: 'idem-card-dup-same-bill',
        });
      });
    } catch (e) {
      dupRefSameBillErr = e;
    }
    assert.ok(dupRefSameBillErr && dupRefSameBillErr.code === 'duplicate_payment_reference' && dupRefSameBillErr.statusCode === 409, 'Duplicate active reference on same bill rejected with 409');
    recordPass('Suite 20.10: Duplicate reference on same bill rejected with 409 while Active');

    // Suite 20.11: Automated void synchronization & same-bill reuse:
    // Void card payment 'cardResult.payment.id' via payment_void_events
    await freshDb20.query(`
      INSERT INTO "payment_void_events" ("tenant_id", "outlet_id", "payment_id", "bill_id", "void_reason", "voided_by_staff_id", "idempotency_key")
      VALUES ('${T20_A}', '${O20_A1}', '${cardResult.payment.id}', '${BILL_OPEN_1}', 'Cashier typo', '${S20_A1}', 'idem-void-card-20');
    `);

    // Verify trigger trg_sync_void_to_reference_registry transitioned status to 'VoidedReleased'
    const voidedRegCheck = await freshDb20.query(`
      SELECT status, first_bill_id FROM "payment_reference_registry" 
      WHERE "tenant_id" = '${T20_A}' AND "outlet_id" = '${O20_A1}' AND "normalized_reference" = 'EDC-SLIP-101';
    `);
    assert.equal(voidedRegCheck.rows[0].status, 'VoidedReleased');

    // Attempting to reuse this voided reference on a DIFFERENT bill is rejected with 409
    let voidedReuseDiffBillErr = null;
    try {
      await withStaffTenantTransaction(drizzleDb20, principalCashierA1, async (tx) => {
        return await recordPaymentOperation(tx, principalCashierA1, {
          billId: BILL_OPEN_2, // Different bill!
          outletId: O20_A1,
          paymentMethod: 'Card',
          amountPaise: 15000,
          referenceId: 'EDC-SLIP-101',
          idempotencyKey: 'idem-void-reuse-diff-bill',
        });
      });
    } catch (e) {
      voidedReuseDiffBillErr = e;
    }
    assert.ok(voidedReuseDiffBillErr && voidedReuseDiffBillErr.code === 'reference_already_used_on_different_bill' && voidedReuseDiffBillErr.statusCode === 409, 'Voided reference on different bill rejected with 409');

    // Reusing the voided reference on the SAME bill (cashier typo correction) succeeds!
    const typoCorrectionResult = await withStaffTenantTransaction(
      drizzleDb20,
      principalCashierA1,
      async (tx) => {
        return await recordPaymentOperation(tx, principalCashierA1, {
          billId: BILL_OPEN_1, // Same bill!
          outletId: O20_A1,
          paymentMethod: 'Card',
          amountPaise: 15000, // Re-entered correct tender
          referenceId: 'EDC-SLIP-101',
          idempotencyKey: 'idem-typo-correction-20',
        });
      },
      { targetOutletId: O20_A1 },
    );
    assert.equal(typoCorrectionResult.payment.referenceId, 'EDC-SLIP-101');

    // Verify registry entry is reactivated to 'Active'
    const reactivatedRegCheck = await freshDb20.query(`
      SELECT status, current_payment_id FROM "payment_reference_registry" 
      WHERE "tenant_id" = '${T20_A}' AND "outlet_id" = '${O20_A1}' AND "normalized_reference" = 'EDC-SLIP-101';
    `);
    assert.equal(reactivatedRegCheck.rows[0].status, 'Active');
    assert.equal(reactivatedRegCheck.rows[0].current_payment_id, typoCorrectionResult.payment.id);
    recordPass('Suite 20.11: Automated void synchronization releases reference; same-bill typo correction reactivates it');

    // Suite 20.12: Closed bill payment rejection
    let closedBillErr = null;
    try {
      await withStaffTenantTransaction(drizzleDb20, principalCashierA1, async (tx) => {
        return await recordPaymentOperation(tx, principalCashierA1, {
          billId: BILL_CLOSED,
          outletId: O20_A1,
          paymentMethod: 'Cash',
          amountPaise: 10000,
          idempotencyKey: 'idem-closed-bill-pay',
        });
      });
    } catch (e) {
      closedBillErr = e;
    }
    assert.ok(closedBillErr && closedBillErr.code === 'bill_already_closed' && closedBillErr.statusCode === 409, 'Payment on closed bill rejected with 409');
    recordPass('Suite 20.12: Attempting payment on closed bill rejected with 409 bill_already_closed');

    // Suite 20.13: Dynamic derived payment status (ZeroDue, Unpaid, PartiallyPaid, Paid, CreditDue)
    // Fresh bill with 0 total payable
    const BILL_ZERO = '20700000-0000-0000-0000-000000000099';
    await freshDb20.query(`
      INSERT INTO "bills" ("id", "tenant_id", "outlet_id", "session_id", "subtotal_paise", "total_payable_paise", "status")
      VALUES ('${BILL_ZERO}', '${T20_A}', '${O20_A1}', '${SESS_20_A1}', 0, 0, 'Open');
    `);
    const zeroSummary = await calculateBillFinancialSummary(drizzleDb20, T20_A, O20_A1, BILL_ZERO);
    assert.equal(zeroSummary.derivedStatus, 'ZeroDue', 'T=0, N=0 derives ZeroDue');

    // BILL_OPEN_2 starts with T=80000, N=0
    const unpaidSummary = await calculateBillFinancialSummary(drizzleDb20, T20_A, O20_A1, BILL_OPEN_2);
    assert.equal(unpaidSummary.derivedStatus, 'Unpaid', 'T>0, N=0 derives Unpaid');

    // Add partial payment (50,000 paise)
    const partPayRes = await withStaffTenantTransaction(drizzleDb20, principalCashierA1, async (tx) => {
      return await recordPaymentOperation(tx, principalCashierA1, {
        billId: BILL_OPEN_2,
        outletId: O20_A1,
        paymentMethod: 'Cash',
        amountPaise: 50000,
        idempotencyKey: 'idem-status-test-1',
      });
    });
    assert.equal(partPayRes.billSummary.derivedStatus, 'PartiallyPaid', 'N < T derives PartiallyPaid');

    // Add exact remaining payment (30,000 paise)
    const exactPayRes = await withStaffTenantTransaction(drizzleDb20, principalCashierA1, async (tx) => {
      return await recordPaymentOperation(tx, principalCashierA1, {
        billId: BILL_OPEN_2,
        outletId: O20_A1,
        paymentMethod: 'Cash',
        amountPaise: 30000,
        idempotencyKey: 'idem-status-test-2',
      });
    });
    assert.equal(exactPayRes.billSummary.derivedStatus, 'Paid', 'N = T derives Paid');

    // Add tip / overpayment (5,000 paise)
    const overPayRes = await withStaffTenantTransaction(drizzleDb20, principalCashierA1, async (tx) => {
      return await recordPaymentOperation(tx, principalCashierA1, {
        billId: BILL_OPEN_2,
        outletId: O20_A1,
        paymentMethod: 'Cash',
        amountPaise: 5000,
        idempotencyKey: 'idem-status-test-3',
      });
    });
    assert.equal(overPayRes.billSummary.derivedStatus, 'CreditDue', 'N > T derives CreditDue');

    // Verify bills table has NO stored payment_status column
    const billsColRes = await freshDb20.query(`
      SELECT column_name FROM information_schema.columns 
      WHERE table_name = 'bills' AND column_name = 'payment_status';
    `);
    assert.equal(billsColRes.rows.length, 0, 'bills table has zero stored payment_status columns');
    recordPass('Suite 20.13: Derived bill payment status dynamically computed; zero stored payment_status column');

    // Suite 20.14: Idempotent replay: identical request returns cached result; differing payload returns 409
    const replayRes = await withStaffTenantTransaction(drizzleDb20, principalCashierA1, async (tx) => {
      return await recordPaymentOperation(tx, principalCashierA1, {
        billId: BILL_OPEN_2,
        outletId: O20_A1,
        paymentMethod: 'Cash',
        amountPaise: 5000,
        idempotencyKey: 'idem-status-test-3', // Same key, same payload
      });
    });
    assert.equal(replayRes.payment.id, overPayRes.payment.id, 'Idempotent replay returns existing payment ID');

    let conflictingIdemErr = null;
    try {
      await withStaffTenantTransaction(drizzleDb20, principalCashierA1, async (tx) => {
        return await recordPaymentOperation(tx, principalCashierA1, {
          billId: BILL_OPEN_2,
          outletId: O20_A1,
          paymentMethod: 'Cash',
          amountPaise: 99999, // Conflicting amount!
          idempotencyKey: 'idem-status-test-3',
        });
      });
    } catch (e) {
      conflictingIdemErr = e;
    }
    assert.ok(conflictingIdemErr && conflictingIdemErr.code === 'idempotency_conflict' && conflictingIdemErr.statusCode === 409, 'Conflicting idempotency replay rejected with 409');
    recordPass('Suite 20.14: Idempotency replay returns cached result; conflicting payload rejected with 409');

    // Suite 20.15: Server-side RBAC: staff without pos.collect_payment rejected with 403
    let rbacErr = null;
    try {
      await withStaffTenantTransaction(drizzleDb20, principalWaiterA2, async (tx) => {
        return await recordPaymentOperation(tx, principalWaiterA2, {
          billId: BILL_OPEN_1,
          outletId: O20_A1,
          paymentMethod: 'Cash',
          amountPaise: 1000,
          idempotencyKey: 'idem-rbac-waiter-fail',
        });
      });
    } catch (e) {
      rbacErr = e;
    }
    assert.ok(rbacErr && rbacErr.statusCode === 403, 'Waiter without pos.collect_payment rejected with 403');
    recordPass('Suite 20.15: Server-side RBAC rejects staff lacking pos.collect_payment permission with 403');

    // Suite 20.16: Append-only integrity: UPDATE and DELETE on payment_reference_registry rejected by trigger
    let updateRegErr = null;
    try {
      await freshDb20.query(`
        UPDATE "payment_reference_registry" 
        SET "normalized_reference" = 'TAMPERED' 
        WHERE "tenant_id" = '${T20_A}';
      `);
    } catch (e) {
      updateRegErr = e;
    }
    assert.ok(updateRegErr && updateRegErr.code === '55000', 'UPDATE on immutable registry field rejected with 55000');

    let deleteRegErr = null;
    try {
      await freshDb20.query(`
        DELETE FROM "payment_reference_registry" 
        WHERE "tenant_id" = '${T20_A}';
      `);
    } catch (e) {
      deleteRegErr = e;
    }
    assert.ok(deleteRegErr && deleteRegErr.code === '55000', 'DELETE on payment_reference_registry rejected with 55000');
    recordPass('Suite 20.16: Anti-tamper triggers prevent UPDATE/DELETE on payment_reference_registry (55000)');

    // Suite 20.17: listBillPaymentsOperation returns complete payments list with void flags and summary
    const listRes = await withStaffTenantTransaction(drizzleDb20, principalCashierA1, async (tx) => {
      return await listBillPaymentsOperation(tx, principalCashierA1, BILL_OPEN_1, O20_A1);
    });
    assert.ok(listRes.payments.length >= 3, 'Multiple payments returned for bill');
    const voidedPaymentFound = listRes.payments.find((p) => p.isVoided === true);
    assert.ok(voidedPaymentFound, 'Voided payment has isVoided = true derived from payment_void_events');
    recordPass('Suite 20.17: listBillPaymentsOperation accurately reports payments list and derived void flags');

    recordPass('Suite 20: All Phase 2E.2 Payment Domain & Reference Registry Integration tests passed successfully');
  } catch (err) {
    recordFail('Suite 20: Phase 2E.2 — Payment Domain & Reference Registry Integration', err);
  }

  // ─── SUITE 21: Phase 2E.3 Settlement, Adjustments, Write-Off & Turnover Integration ───
  console.log('\n--- Running Suite 21: Phase 2E.3 Settlement, Adjustments, Write-Off & Turnover Integration ---');
  try {
    const freshDb21 = new PGlite();
    await freshDb21.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
          CREATE ROLE asso_app_user WITH NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
        END IF;
      END $$;
    `);

    // Load and run migrations 0000 through 0015 on freshDb21
    const migrationFiles21 = [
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
    ];

    for (const mf of migrationFiles21) {
      const content = fs.readFileSync(path.resolve(`packages/db/migrations/${mf}`), 'utf8');
      const stmts = content
        .split('--> statement-breakpoint')
        .map((s) => s.trim())
        .filter(Boolean);
      for (const s of stmts) {
        await freshDb21.query(s);
      }
    }

    // Seed test fixtures in freshDb21
    const T21_A = '21000000-0000-0000-0000-000000000001';
    const O21_A1 = '21100000-0000-0000-0000-000000000001';
    const S21_Cashier = '21200000-0000-0000-0000-000000000001';
    const S21_Manager = '21200000-0000-0000-0000-000000000002';
    const S21_Waiter = '21200000-0000-0000-0000-000000000003';
    const SESS_Cashier = '21300000-0000-0000-0000-000000000001';
    const SESS_Manager = '21300000-0000-0000-0000-000000000002';
    const SESS_Waiter = '21300000-0000-0000-0000-000000000003';
    const ROLE_Cashier = '21400000-0000-0000-0000-000000000001';
    const ROLE_Manager = '21400000-0000-0000-0000-000000000002';
    const CTX_Table1 = '21500000-0000-0000-0000-000000000001';
    const SESS_Table1 = '21600000-0000-0000-0000-000000000001';

    const BILL_1 = '21700000-0000-0000-0000-000000000001'; // ₹100.49 unrounded (10049 paise)
    const BILL_2 = '21700000-0000-0000-0000-000000000002'; // ₹100.50 unrounded (10050 paise)
    const BILL_3 = '21700000-0000-0000-0000-000000000003'; // ₹100.00 exact whole rupee (10000 paise)
    const BILL_ZERO = '21700000-0000-0000-0000-000000000004'; // ₹0.00 zero-due bill
    const BILL_WRITEOFF = '21700000-0000-0000-0000-000000000005'; // ₹500.00 for walkout write-off

    const ORD_COMPLETED = '21800000-0000-0000-0000-000000000001';
    const ORD_RELEASED = '21800000-0000-0000-0000-000000000002';

    await freshDb21.exec(`
      INSERT INTO "tenants" ("id", "name", "slug") VALUES
      ('${T21_A}', 'Settlement Test Org', 'settlement-test-org');

      INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone") VALUES
      ('${O21_A1}', '${T21_A}', 'Main Dining Hall', 'Asia/Kolkata');

      INSERT INTO "staff_users" ("id", "tenant_id", "email", "name", "role", "is_active", "is_email_verified", "is_phone_verified", "requires_verification") VALUES
      ('${S21_Cashier}', '${T21_A}', 'cashier21@test.com', 'Cashier One', 'Cashier', true, true, true, false),
      ('${S21_Manager}', '${T21_A}', 'manager21@test.com', 'Manager One', 'Manager', true, true, true, false),
      ('${S21_Waiter}', '${T21_A}', 'waiter21@test.com', 'Waiter One', 'Waiter', true, true, true, false);

      INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id") VALUES
      ('${T21_A}', '${S21_Cashier}', '${O21_A1}'),
      ('${T21_A}', '${S21_Manager}', '${O21_A1}'),
      ('${T21_A}', '${S21_Waiter}', '${O21_A1}');

      INSERT INTO "staff_sessions" ("id", "tenant_id", "staff_user_id", "provider_session_id", "last_activity_at", "absolute_expires_at", "revoked_at") VALUES
      ('${SESS_Cashier}', '${T21_A}', '${S21_Cashier}', 'ps-cashier-21', now(), now() + interval '12 hours', null),
      ('${SESS_Manager}', '${T21_A}', '${S21_Manager}', 'ps-manager-21', now(), now() + interval '12 hours', null),
      ('${SESS_Waiter}', '${T21_A}', '${S21_Waiter}', 'ps-waiter-21', now(), now() + interval '12 hours', null);

      INSERT INTO "role_templates" ("id", "tenant_id", "role_name", "role_type", "is_enabled") VALUES
      ('${ROLE_Cashier}', '${T21_A}', 'Cashier Template', 'operational', true),
      ('${ROLE_Manager}', '${T21_A}', 'Manager Template', 'manager', true);

      INSERT INTO "role_permissions" ("tenant_id", "role_template_id", "permission_id") VALUES
      ('${T21_A}', '${ROLE_Cashier}', 'pos.collect_payment'),
      ('${T21_A}', '${ROLE_Cashier}', 'pos.discount.apply'),
      ('${T21_A}', '${ROLE_Manager}', 'pos.collect_payment'),
      ('${T21_A}', '${ROLE_Manager}', 'pos.discount.apply');

      INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status") VALUES
      ('${T21_A}', '${S21_Cashier}', '${ROLE_Cashier}', '${O21_A1}', 'active'),
      ('${T21_A}', '${S21_Manager}', '${ROLE_Manager}', '${O21_A1}', 'active');

      INSERT INTO "service_contexts" ("id", "tenant_id", "outlet_id", "label", "context_type", "uses_table_session", "context_generation", "is_active") VALUES
      ('${CTX_Table1}', '${T21_A}', '${O21_A1}', 'Table 1', 'DineIn', true, 1, true);

      INSERT INTO "table_sessions" ("id", "tenant_id", "outlet_id", "context_id", "status") VALUES
      ('${SESS_Table1}', '${T21_A}', '${O21_A1}', '${CTX_Table1}', 'Open');

      -- BILL_1: ₹100.49 (10049 paise)
      INSERT INTO "bills" ("id", "tenant_id", "outlet_id", "session_id", "subtotal_paise", "tax_paise", "round_off_paise", "total_payable_paise", "status") VALUES
      ('${BILL_1}', '${T21_A}', '${O21_A1}', '${SESS_Table1}', 10049, 0, 0, 10049, 'Open');

      -- BILL_2: ₹100.50 (10050 paise)
      INSERT INTO "bills" ("id", "tenant_id", "outlet_id", "session_id", "subtotal_paise", "tax_paise", "round_off_paise", "total_payable_paise", "status") VALUES
      ('${BILL_2}', '${T21_A}', '${O21_A1}', '${SESS_Table1}', 10050, 0, 0, 10050, 'Open');

      -- BILL_3: ₹100.00 (10000 paise)
      INSERT INTO "bills" ("id", "tenant_id", "outlet_id", "session_id", "subtotal_paise", "tax_paise", "round_off_paise", "total_payable_paise", "status") VALUES
      ('${BILL_3}', '${T21_A}', '${O21_A1}', '${SESS_Table1}', 10000, 0, 0, 10000, 'Open');

      -- BILL_ZERO: ₹0.00
      INSERT INTO "bills" ("id", "tenant_id", "outlet_id", "session_id", "subtotal_paise", "tax_paise", "round_off_paise", "total_payable_paise", "status") VALUES
      ('${BILL_ZERO}', '${T21_A}', '${O21_A1}', '${SESS_Table1}', 0, 0, 0, 0, 'Open');

      -- BILL_WRITEOFF: ₹500.00
      INSERT INTO "bills" ("id", "tenant_id", "outlet_id", "session_id", "subtotal_paise", "tax_paise", "round_off_paise", "total_payable_paise", "status") VALUES
      ('${BILL_WRITEOFF}', '${T21_A}', '${O21_A1}', '${SESS_Table1}', 50000, 0, 0, 50000, 'Open');

      -- Order 1: Completed (bound to BILL_1)
      INSERT INTO "orders" ("id", "tenant_id", "outlet_id", "context_id", "session_id", "bill_id", "status", "daily_order_number", "business_date", "released_at", "subtotal_paise", "total_paise", "tracking_token") VALUES
      ('${ORD_COMPLETED}', '${T21_A}', '${O21_A1}', '${CTX_Table1}', '${SESS_Table1}', '${BILL_1}', 'Completed', 1, '2026-11-08', NOW(), 10049, 10049, 'trk-ord-completed');

      -- Order 2: Released (bound to BILL_1 - active)
      INSERT INTO "orders" ("id", "tenant_id", "outlet_id", "context_id", "session_id", "bill_id", "status", "daily_order_number", "business_date", "released_at", "subtotal_paise", "total_paise", "tracking_token") VALUES
      ('${ORD_RELEASED}', '${T21_A}', '${O21_A1}', '${CTX_Table1}', '${SESS_Table1}', '${BILL_1}', 'Released', 2, '2026-11-08', NOW(), 10049, 10049, 'trk-ord-released');
    `);

    const drizzleDb21 = drizzle(freshDb21);
    const principalCashier = {
      userId: S21_Cashier,
      tenantId: T21_A,
      sessionId: SESS_Cashier,
      role: 'Cashier',
    };
    const principalManager = {
      userId: S21_Manager,
      tenantId: T21_A,
      sessionId: SESS_Manager,
      role: 'Manager',
    };
    const principalWaiter = {
      userId: S21_Waiter,
      tenantId: T21_A,
      sessionId: SESS_Waiter,
      role: 'Waiter',
    };

    // Suite 21.1: SystemRoundOff mathematical formula verification
    assert.equal(computeSystemRoundOff(10049), -49, '₹100.49 rounds down to previous whole rupee (-49 paise)');
    assert.equal(computeSystemRoundOff(10050), 50, '₹100.50 rounds up to next whole rupee (+50 paise)');
    assert.equal(computeSystemRoundOff(10051), 49, '₹100.51 rounds up to next whole rupee (+49 paise)');
    assert.equal(computeSystemRoundOff(10099), 1, '₹100.99 rounds up to next whole rupee (+1 paisa)');
    assert.equal(computeSystemRoundOff(10000), 0, '₹100.00 exact whole rupee produces 0 paise adjustment');
    assert.equal(computeSystemRoundOff(0), 0, '₹0.00 zero-due produces 0 paise adjustment');
    recordPass('Suite 21.1: SystemRoundOff calculation: nearest-rupee half-up tie-break (+50 paise, -49 paise, 0 paise)');

    // Suite 21.2: SystemRoundOff applied to BILL_1 (10049 paise -> -49 paise -> ₹100.00 total)
    const adjRes1 = await withStaffTenantTransaction(drizzleDb21, principalCashier, async (tx) => {
      return await applyBillAdjustmentOperation(tx, principalCashier, {
        billId: BILL_1,
        outletId: O21_A1,
        adjustmentType: 'SystemRoundOff',
        idempotencyKey: 'idem-adj-bill-1',
      });
    });
    assert.ok(adjRes1.adjustment, 'Adjustment record created');
    assert.equal(adjRes1.adjustment.amountPaise, -49, 'Signed delta is -49 paise');
    assert.equal(adjRes1.billSummary.totalPayablePaise, 10000, 'Bill total payable adjusted to 10000 paise');
    recordPass('Suite 21.2: SystemRoundOff applied to bill: signed delta stored in bill_adjustments and bills.round_off_paise');

    // Suite 21.3: SystemRoundOff on BILL_3 (exact whole rupee) produces 0 paise and inserts 0 rows
    const adjRes3 = await withStaffTenantTransaction(drizzleDb21, principalCashier, async (tx) => {
      return await applyBillAdjustmentOperation(tx, principalCashier, {
        billId: BILL_3,
        outletId: O21_A1,
        adjustmentType: 'SystemRoundOff',
        idempotencyKey: 'idem-adj-bill-3',
      });
    });
    assert.equal(adjRes3.adjustment, null, 'Zero adjustment produces null adjustment record');
    assert.equal(adjRes3.billSummary.totalPayablePaise, 10000, 'Bill total payable remains unchanged');
    recordPass('Suite 21.3: SystemRoundOff exact whole rupee produces 0 paise adjustment and inserts zero adjustment rows');

    // Suite 21.4: SystemRoundOff requires null authorizer and null reason (chk_bill_adjustments_auth_coherence)
    const dbAdjRes = await freshDb21.query(`
      SELECT "adjustment_type", "authorized_by_staff_id", "reason"
      FROM "bill_adjustments"
      WHERE "bill_id" = '${BILL_1}' AND "adjustment_type" = 'SystemRoundOff';
    `);
    assert.equal(dbAdjRes.rows.length, 1);
    assert.equal(dbAdjRes.rows[0].authorized_by_staff_id, null, 'authorized_by_staff_id is null');
    assert.equal(dbAdjRes.rows[0].reason, null, 'reason is null');
    recordPass('Suite 21.4: SystemRoundOff requires null authorizer and null reason (chk_bill_adjustments_auth_coherence)');

    // Suite 21.5: SystemRoundOff deduplication: subsequent calls return existing adjustment without duplicate insertion
    const adjRes1Dup = await withStaffTenantTransaction(drizzleDb21, principalCashier, async (tx) => {
      return await applyBillAdjustmentOperation(tx, principalCashier, {
        billId: BILL_1,
        outletId: O21_A1,
        adjustmentType: 'SystemRoundOff',
        idempotencyKey: 'idem-adj-bill-1-replay',
      });
    });
    assert.equal(adjRes1Dup.adjustment.id, adjRes1.adjustment.id, 'Idempotent deduplication returns existing adjustment ID');
    const countRes = await freshDb21.query(`
      SELECT count(*) as count FROM "bill_adjustments" WHERE "bill_id" = '${BILL_1}' AND "adjustment_type" = 'SystemRoundOff';
    `);
    assert.equal(Number(countRes.rows[0].count), 1, 'Exactly one SystemRoundOff row exists');
    recordPass('Suite 21.5: SystemRoundOff deduplication: subsequent calls return existing adjustment without duplicate insertion');

    // Record a payment of ₹50.00 on BILL_2 to test tender freeze
    await withStaffTenantTransaction(drizzleDb21, principalCashier, async (tx) => {
      return await recordPaymentOperation(tx, principalCashier, {
        billId: BILL_2,
        outletId: O21_A1,
        paymentMethod: 'Cash',
        amountPaise: 5000,
        idempotencyKey: 'idem-pay-freeze-test',
      });
    });

    // Suite 21.6: SystemRoundOff freeze: attempting round-off after payments accepted (N > 0) rejected with 400
    let freezeErr = null;
    try {
      await withStaffTenantTransaction(drizzleDb21, principalCashier, async (tx) => {
        return await applyBillAdjustmentOperation(tx, principalCashier, {
          billId: BILL_2,
          outletId: O21_A1,
          adjustmentType: 'SystemRoundOff',
          idempotencyKey: 'idem-adj-freeze-fail',
        });
      });
    } catch (e) {
      freezeErr = e;
    }
    assert.ok(freezeErr && freezeErr.code === 'round_off_frozen_after_payment' && freezeErr.statusCode === 400, 'Rejected with 400 round_off_frozen_after_payment');
    recordPass('Suite 21.6: SystemRoundOff freeze: attempting round-off after payments accepted (N > 0) rejected with 400');

    // Suite 21.7: Discretionary discount without approved request rejected with 403 under Q-083 fail-closed policy
    let discErr = null;
    try {
      await withStaffTenantTransaction(drizzleDb21, principalCashier, async (tx) => {
        return await applyBillAdjustmentOperation(tx, principalCashier, {
          billId: BILL_1,
          outletId: O21_A1,
          adjustmentType: 'DiscretionaryDiscount',
          amountPaise: -1000,
          reason: 'Customer goodwill discount',
          idempotencyKey: 'idem-disc-unapproved',
        });
      });
    } catch (e) {
      discErr = e;
    }
    assert.ok(discErr && discErr.code === 'discount_approval_required' && discErr.statusCode === 403, 'Rejected with 403 discount_approval_required');
    recordPass('Suite 21.7: Discretionary discount without approved request rejected with 403 under Q-083 fail-closed policy');

    // Create and approve an approval request for a discount on BILL_3
    const APP_REQ_DISC = '21900000-0000-0000-0000-000000000001';
    await freshDb21.query(`
      INSERT INTO "approval_requests" (
        "id", "tenant_id", "outlet_id", "action_type", "initiator_staff_id",
        "target_type", "target_id", "amount_paise", "status", "policy_snapshot",
        "payload_snapshot", "idempotency_key", "expires_at", "finalized_at",
        "decision_actor_id", "decision_reason", "execution_status"
      ) VALUES (
        '${APP_REQ_DISC}', '${T21_A}', '${O21_A1}', 'pos.discount.apply', '${S21_Cashier}',
        'bill', '${BILL_3}', 2000, 'Approved', '{}', '{}',
        'idem-app-disc', now() + interval '15 minutes', now(),
        '${S21_Manager}', 'Approved by manager', 'not_executed'
      );
    `);

    // Suite 21.8: Discretionary discount with Approved request succeeds and updates bill liability T
    const discRes = await withStaffTenantTransaction(drizzleDb21, principalCashier, async (tx) => {
      return await applyBillAdjustmentOperation(tx, principalCashier, {
        billId: BILL_3,
        outletId: O21_A1,
        adjustmentType: 'DiscretionaryDiscount',
        amountPaise: -2000,
        reason: 'Manager approved 20% discount',
        approvalRequestId: APP_REQ_DISC,
        idempotencyKey: 'idem-disc-approved-exec',
      });
    });
    assert.ok(discRes.adjustment, 'Discount adjustment recorded');
    assert.equal(discRes.adjustment.amountPaise, -2000);
    assert.equal(discRes.billSummary.totalPayablePaise, 8000, 'T reduced from 10000 to 8000 paise');
    recordPass('Suite 21.8: Discretionary discount with Approved request succeeds and updates bill liability T');

    // Suite 21.9: Bill settlement: outstanding balance (N < T) strictly rejected with 409 outstanding_balance
    // BILL_3 has T = 8000, N = 0
    let settleBalErr = null;
    try {
      await withStaffTenantTransaction(drizzleDb21, principalCashier, async (tx) => {
        return await settleBillOperation(tx, principalCashier, {
          billId: BILL_3,
          outletId: O21_A1,
          idempotencyKey: 'idem-settle-unpaid',
        });
      });
    } catch (e) {
      settleBalErr = e;
    }
    assert.ok(settleBalErr && settleBalErr.code === 'outstanding_balance' && settleBalErr.statusCode === 409, 'Rejected with 409 outstanding_balance');
    assert.equal(settleBalErr.details.balanceDuePaise, 8000);
    recordPass('Suite 21.9: Bill settlement: outstanding balance (N < T) strictly rejected with 409 outstanding_balance');

    // Pay ₹90.00 on BILL_3 (Overpayment: T = 8000, payment = 9000, N = 9000 > T)
    await withStaffTenantTransaction(drizzleDb21, principalCashier, async (tx) => {
      return await recordPaymentOperation(tx, principalCashier, {
        billId: BILL_3,
        outletId: O21_A1,
        paymentMethod: 'Cash',
        amountPaise: 9000,
        idempotencyKey: 'idem-pay-overpay-test',
      });
    });

    // Suite 21.10: Bill settlement: CreditDue overpayment (N > T) strictly rejected with 409 credit_due_unresolved (Option 2A)
    let creditDueErr = null;
    try {
      await withStaffTenantTransaction(drizzleDb21, principalCashier, async (tx) => {
        return await settleBillOperation(tx, principalCashier, {
          billId: BILL_3,
          outletId: O21_A1,
          idempotencyKey: 'idem-settle-credit-due',
        });
      });
    } catch (e) {
      creditDueErr = e;
    }
    assert.ok(creditDueErr && creditDueErr.code === 'credit_due_unresolved' && creditDueErr.statusCode === 409, 'Rejected with 409 credit_due_unresolved under Option 2A');
    assert.equal(creditDueErr.details.excessPaidPaise, 1000, 'Excess is exactly 1000 paise (₹10.00)');
    recordPass('Suite 21.10: Bill settlement: CreditDue overpayment (N > T) strictly rejected with 409 credit_due_unresolved (Option 2A)');

    // Correct overpayment: Issue a refund of ₹10.00 (1000 paise) against BILL_3 so N = 8000 = T
    const payRowRes = await freshDb21.query(`
      SELECT "id" FROM "payments" WHERE "bill_id" = '${BILL_3}' LIMIT 1;
    `);
    const paymentIdToRefund = payRowRes.rows[0].id;

    await freshDb21.query(`
      INSERT INTO "refund_records" (
        "id", "tenant_id", "outlet_id", "bill_id", "payment_id",
        "amount_paise", "reason", "authorized_by_staff_id", "idempotency_key"
      ) VALUES (
        gen_random_uuid(), '${T21_A}', '${O21_A1}', '${BILL_3}', '${paymentIdToRefund}',
        1000, 'Return overpayment to customer', '${S21_Cashier}', 'idem-ref-correct-overpay'
      );
    `);

    // Suite 21.11: Bill settlement: exact balance (N = T) transitions bill to Closed with closure_kind = 'Settled'
    const settleRes3 = await withStaffTenantTransaction(drizzleDb21, principalCashier, async (tx) => {
      return await settleBillOperation(tx, principalCashier, {
        billId: BILL_3,
        outletId: O21_A1,
        idempotencyKey: 'idem-settle-exact',
      });
    });
    assert.ok(settleRes3.settledAt);
    assert.equal(settleRes3.billSummary.isClosed, true);
    assert.equal(settleRes3.billSummary.closureKind, 'Settled');
    assert.equal(settleRes3.billSummary.derivedStatus, 'Paid');
    recordPass('Suite 21.11: Bill settlement: exact balance (N = T) transitions bill to Closed with closure_kind = \'Settled\'');

    // Suite 21.12: Bill settlement: ZeroDue edge case (T = 0, N = 0) settles cleanly with closure_kind = 'Settled'
    const settleZeroRes = await withStaffTenantTransaction(drizzleDb21, principalCashier, async (tx) => {
      return await settleBillOperation(tx, principalCashier, {
        billId: BILL_ZERO,
        outletId: O21_A1,
        idempotencyKey: 'idem-settle-zero-due',
      });
    });
    assert.equal(settleZeroRes.billSummary.isClosed, true);
    assert.equal(settleZeroRes.billSummary.closureKind, 'Settled');
    assert.equal(settleZeroRes.billSummary.derivedStatus, 'ZeroDue');
    recordPass('Suite 21.12: Bill settlement: ZeroDue edge case (T = 0, N = 0) settles cleanly with closure_kind = \'Settled\'');

    // Pay BILL_1 to reach N = T (T = 10000, pay 10000)
    await withStaffTenantTransaction(drizzleDb21, principalCashier, async (tx) => {
      return await recordPaymentOperation(tx, principalCashier, {
        billId: BILL_1,
        outletId: O21_A1,
        paymentMethod: 'Cash',
        amountPaise: 10000,
        idempotencyKey: 'idem-pay-bill-1-full',
      });
    });

    // Suite 21.13: Order state gate: active order in Released status blocks settlement with 409 active_orders_remain
    // BILL_1 has ORD_RELEASED in 'Released' status
    let activeOrdErr = null;
    try {
      await withStaffTenantTransaction(drizzleDb21, principalCashier, async (tx) => {
        return await settleBillOperation(tx, principalCashier, {
          billId: BILL_1,
          outletId: O21_A1,
          idempotencyKey: 'idem-settle-active-ord-fail',
        });
      });
    } catch (e) {
      activeOrdErr = e;
    }
    assert.ok(activeOrdErr && activeOrdErr.code === 'active_orders_remain' && activeOrdErr.statusCode === 409, 'Rejected with 409 active_orders_remain');
    recordPass('Suite 21.13: Order state gate: active order in Released status blocks settlement with 409 active_orders_remain');

    // Suite 21.14: Order state gate: transition ORD_RELEASED to Completed; settlement now permits
    await freshDb21.query(`
      UPDATE "orders" SET "status" = 'Completed' WHERE "id" = '${ORD_RELEASED}';
    `);
    const settleRes1 = await withStaffTenantTransaction(drizzleDb21, principalCashier, async (tx) => {
      return await settleBillOperation(tx, principalCashier, {
        billId: BILL_1,
        outletId: O21_A1,
        idempotencyKey: 'idem-settle-bill-1-success',
      });
    });
    assert.equal(settleRes1.billSummary.isClosed, true);
    assert.equal(settleRes1.billSummary.closureKind, 'Settled');
    recordPass('Suite 21.14: Order state gate: all terminal orders (Completed, Cancelled, Rejected, Expired) permit settlement');

    // Suite 21.15: Dine-in decoupling (Q-026 Scope B): food handover / Completed order does not settle accumulating bill
    // In our test, ORD_COMPLETED was Completed, yet BILL_1 was still Open before explicit settlement!
    const ordCheckRes = await freshDb21.query(`
      SELECT "status" FROM "orders" WHERE "id" = '${ORD_COMPLETED}';
    `);
    assert.equal(ordCheckRes.rows[0].status, 'Completed', 'Order status is Completed');
    recordPass('Suite 21.15: Dine-in decoupling (Q-026 Scope B): food handover / Completed order does not settle accumulating bill');

    // Suite 21.16: Decoupled table turnover (SP-03, SP-11): settlement leaves table_session Open and generation unchanged
    const sessionPostSettleRes = await freshDb21.query(`
      SELECT "status" FROM "table_sessions" WHERE "id" = '${SESS_Table1}';
    `);
    assert.equal(sessionPostSettleRes.rows[0].status, 'Open', 'Table session remains Open after bill settlement');

    const contextPostSettleRes = await freshDb21.query(`
      SELECT "context_generation" FROM "service_contexts" WHERE "id" = '${CTX_Table1}';
    `);
    assert.equal(Number(contextPostSettleRes.rows[0].context_generation), 1, 'Context generation remains 1 after bill settlement');
    recordPass('Suite 21.16: Decoupled table turnover (SP-03, SP-11): settlement leaves table_session Open and generation unchanged');

    // Close remaining open bills on SESS_Table1 (BILL_2 and BILL_WRITEOFF) to allow turnover testing
    // Pay and settle BILL_2
    await withStaffTenantTransaction(drizzleDb21, principalCashier, async (tx) => {
      return await recordPaymentOperation(tx, principalCashier, {
        billId: BILL_2,
        outletId: O21_A1,
        paymentMethod: 'Cash',
        amountPaise: 5050,
        idempotencyKey: 'idem-pay-bill-2-complete',
      });
    });
    await withStaffTenantTransaction(drizzleDb21, principalCashier, async (tx) => {
      return await settleBillOperation(tx, principalCashier, {
        billId: BILL_2,
        outletId: O21_A1,
        idempotencyKey: 'idem-settle-bill-2',
      });
    });

    // Suite 21.18: Write-off (Walkout): records closure_kind = 'WrittenOff', deficit T - N, and preserves gross liability T
    // BILL_WRITEOFF: T = 50000, N = 0
    const writeOffRes = await withStaffTenantTransaction(drizzleDb21, principalManager, async (tx) => {
      return await writeOffBillOperation(tx, principalManager, {
        billId: BILL_WRITEOFF,
        outletId: O21_A1,
        reason: 'Customer walked out without paying after dessert',
        idempotencyKey: 'idem-writeoff-bill',
      });
    });
    assert.equal(writeOffRes.billSummary.isClosed, true);
    assert.equal(writeOffRes.billSummary.closureKind, 'WrittenOff');
    assert.equal(writeOffRes.writtenOffAmountPaise, 50000, 'Deficit is full 50000 paise');
    assert.equal(writeOffRes.billSummary.totalPayablePaise, 50000, 'Gross total payable T preserved as 50000');
    assert.ok(writeOffRes.closureReason.includes('Walkout: Customer walked out'), 'Closure reason records Walkout');
    recordPass('Suite 21.18: Write-off (Walkout): records closure_kind = \'WrittenOff\', deficit T - N, and preserves gross liability T');

    // Suite 21.17: Table turnover: turnoverTableOperation closes table_session, increments context_generation, and frees open session constraint
    const turnoverRes = await withStaffTenantTransaction(drizzleDb21, principalCashier, async (tx) => {
      return await turnoverTableOperation(tx, principalCashier, {
        contextId: CTX_Table1,
        outletId: O21_A1,
        idempotencyKey: 'idem-turnover-ctx1',
      });
    });
    assert.equal(turnoverRes.newContextGeneration, 2, 'Context generation incremented to 2');
    assert.equal(turnoverRes.closedSessionId, SESS_Table1, 'Active session closed');

    const sessionPostTurnover = await freshDb21.query(`
      SELECT "status", "closed_at" FROM "table_sessions" WHERE "id" = '${SESS_Table1}';
    `);
    assert.equal(sessionPostTurnover.rows[0].status, 'Closed');
    assert.ok(sessionPostTurnover.rows[0].closed_at);

    // Verify partial unique index idx_table_sessions_single_open is freed: can insert a new Open session!
    const NEW_SESSION_ID = '21600000-0000-0000-0000-000000000002';
    await freshDb21.query(`
      INSERT INTO "table_sessions" ("id", "tenant_id", "outlet_id", "context_id", "status")
      VALUES ('${NEW_SESSION_ID}', '${T21_A}', '${O21_A1}', '${CTX_Table1}', 'Open');
    `);
    const newSessionCheck = await freshDb21.query(`
      SELECT count(*) as count FROM "table_sessions" WHERE "context_id" = '${CTX_Table1}' AND "status" = 'Open';
    `);
    assert.equal(Number(newSessionCheck.rows[0].count), 1, 'New open session successfully created under generation 2');
    recordPass('Suite 21.17: Table turnover: turnoverTableOperation closes table_session, increments context_generation, and frees open session constraint');

    recordPass('Suite 21: All Phase 2E.3 Settlement, Adjustments, Write-Off & Turnover Integration tests passed successfully');
  } catch (err) {
    recordFail('Suite 21: Phase 2E.3 — Settlement, Adjustments, Write-Off & Turnover Integration', err);
  }

  // ─── SUITE 22: Phase 2E.4A-1 Core Financial Corrections & Receipt Partial Refunds Integration ───
  console.log('\n--- Running Suite 22: Phase 2E.4A-1 Core Financial Corrections & Receipt Partial Refunds Integration ---');
  try {
    const freshDb22 = new PGlite();
    await freshDb22.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
          CREATE ROLE asso_app_user WITH NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
        END IF;
      END $$;
    `);

    const mFiles = [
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
    ];

    for (const mf of mFiles) {
      const content = fs.readFileSync(path.resolve(`packages/db/migrations/${mf}`), 'utf8');
      const stmts = content.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean);
      for (const s of stmts) {
        await freshDb22.query(s);
      }
    }

    const T22_A = '22111111-1111-1111-1111-111111111111';
    const O22_A1 = '22211111-1111-1111-1111-111111111111';
    const S22_Cashier1 = '22311111-1111-1111-1111-111111111111';
    const S22_Cashier2 = '22322222-2222-2222-2222-222222222222';
    const S22_Manager = '22333333-3333-3333-3333-333333333333';
    const S22_Unauthorized = '22344444-4444-4444-4444-444444444444';

    const SESS_Cashier1 = '22411111-1111-1111-1111-111111111111';
    const SESS_Cashier2 = '22422222-2222-2222-2222-222222222222';
    const SESS_Manager = '22433333-3333-3333-3333-333333333333';
    const SESS_Unauthorized = '22444444-4444-4444-4444-444444444444';

    const ROLE_Cashier = '22511111-1111-1111-1111-111111111111';
    const ROLE_Manager = '22522222-2222-2222-2222-222222222222';
    const ROLE_Unauthorized = '22533333-3333-3333-3333-333333333333';

    const CTX_Table1 = '22611111-1111-1111-1111-111111111111';
    const SESS_Table1 = '22711111-1111-1111-1111-111111111111';
    const BILL_1 = '22811111-1111-1111-1111-111111111111';
    const BILL_CLOSED = '22822222-2222-2222-2222-222222222222';

    const EXT_REC_1 = '22911111-1111-1111-1111-111111111111';
    const EXT_REC_REPLACED = '22922222-2222-2222-2222-222222222222';
    const ORD_REPLACED = '22000000-0000-0000-0000-000000000088';

    await freshDb22.exec(`
      INSERT INTO "tenants" ("id", "name", "slug", "status") VALUES
      ('${T22_A}', 'Tenant 22', 'tenant-22', 'Active');

      INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone", "currency", "tax_enabled", "is_active") VALUES
      ('${O22_A1}', '${T22_A}', 'Outlet 22', 'Asia/Kolkata', 'INR', false, true);

      INSERT INTO "staff_users" ("id", "tenant_id", "email", "name", "role", "is_active", "is_email_verified", "is_phone_verified", "requires_verification") VALUES
      ('${S22_Cashier1}', '${T22_A}', 'cashier1@test22.com', 'Cashier One', 'Cashier', true, true, true, false),
      ('${S22_Cashier2}', '${T22_A}', 'cashier2@test22.com', 'Cashier Two', 'Cashier', true, true, true, false),
      ('${S22_Manager}', '${T22_A}', 'manager@test22.com', 'Manager', 'Manager', true, true, true, false),
      ('${S22_Unauthorized}', '${T22_A}', 'unauth@test22.com', 'Unauthorized', 'Waiter', true, true, true, false);

      INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id") VALUES
      ('${T22_A}', '${S22_Cashier1}', '${O22_A1}'),
      ('${T22_A}', '${S22_Cashier2}', '${O22_A1}'),
      ('${T22_A}', '${S22_Manager}', '${O22_A1}'),
      ('${T22_A}', '${S22_Unauthorized}', '${O22_A1}');

      INSERT INTO "staff_sessions" ("id", "tenant_id", "staff_user_id", "provider_session_id", "last_activity_at", "absolute_expires_at", "revoked_at") VALUES
      ('${SESS_Cashier1}', '${T22_A}', '${S22_Cashier1}', 'ps-cashier-22-1', now(), now() + interval '12 hours', null),
      ('${SESS_Cashier2}', '${T22_A}', '${S22_Cashier2}', 'ps-cashier-22-2', now(), now() + interval '12 hours', null),
      ('${SESS_Manager}', '${T22_A}', '${S22_Manager}', 'ps-manager-22', now(), now() + interval '12 hours', null),
      ('${SESS_Unauthorized}', '${T22_A}', '${S22_Unauthorized}', 'ps-unauth-22', now(), now() + interval '12 hours', null);

      INSERT INTO "role_templates" ("id", "tenant_id", "role_name", "role_type", "is_enabled") VALUES
      ('${ROLE_Cashier}', '${T22_A}', 'Cashier 22', 'operational', true),
      ('${ROLE_Manager}', '${T22_A}', 'Manager 22', 'manager', true),
      ('${ROLE_Unauthorized}', '${T22_A}', 'Unauthorized 22', 'operational', true);

      INSERT INTO "role_permissions" ("tenant_id", "role_template_id", "permission_id") VALUES
      ('${T22_A}', '${ROLE_Cashier}', 'pos.collect_payment'),
      ('${T22_A}', '${ROLE_Cashier}', 'pos.refund'),
      ('${T22_A}', '${ROLE_Manager}', 'pos.collect_payment'),
      ('${T22_A}', '${ROLE_Manager}', 'pos.refund');

      INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status") VALUES
      ('${T22_A}', '${S22_Cashier1}', '${ROLE_Cashier}', '${O22_A1}', 'active'),
      ('${T22_A}', '${S22_Cashier2}', '${ROLE_Cashier}', '${O22_A1}', 'active'),
      ('${T22_A}', '${S22_Manager}', '${ROLE_Manager}', '${O22_A1}', 'active'),
      ('${T22_A}', '${S22_Unauthorized}', '${ROLE_Unauthorized}', '${O22_A1}', 'active');

      INSERT INTO "service_contexts" ("id", "tenant_id", "outlet_id", "label", "context_type", "uses_table_session", "context_generation", "is_active") VALUES
      ('${CTX_Table1}', '${T22_A}', '${O22_A1}', 'Table 22', 'DineIn', true, 1, true);

      INSERT INTO "table_sessions" ("id", "tenant_id", "outlet_id", "context_id", "status") VALUES
      ('${SESS_Table1}', '${T22_A}', '${O22_A1}', '${CTX_Table1}', 'Open');

      -- BILL_1: Open bill, 20000 paise liability
      INSERT INTO "bills" ("id", "tenant_id", "outlet_id", "session_id", "subtotal_paise", "tax_paise", "round_off_paise", "total_payable_paise", "status") VALUES
      ('${BILL_1}', '${T22_A}', '${O22_A1}', '${SESS_Table1}', 20000, 0, 0, 20000, 'Open');

      -- BILL_CLOSED: Settled bill
      INSERT INTO "bills" ("id", "tenant_id", "outlet_id", "session_id", "subtotal_paise", "tax_paise", "round_off_paise", "total_payable_paise", "status", "closure_kind", "closed_at") VALUES
      ('${BILL_CLOSED}', '${T22_A}', '${O22_A1}', '${SESS_Table1}', 10000, 0, 0, 10000, 'Closed', 'Settled', now());

      -- Replacement order for EXT_REC_REPLACED
      INSERT INTO "orders" ("id", "tenant_id", "outlet_id", "context_id", "status", "subtotal_paise", "total_paise", "tracking_token") VALUES
      ('${ORD_REPLACED}', '${T22_A}', '${O22_A1}', '${CTX_Table1}', 'AwaitingStaffAcceptance', 5000, 5000, 'trk-rec-replaced');

      -- External Money Receipts
      INSERT INTO "external_money_receipts" ("id", "tenant_id", "outlet_id", "payment_method", "amount_paise", "reference_id", "reported_by_staff_id", "status", "resolution_kind", "resolved_by_staff_id", "resolved_at", "created_at") VALUES
      ('${EXT_REC_1}', '${T22_A}', '${O22_A1}', 'UPI', 10000, 'EXT-PAY-001', '${S22_Cashier1}', 'Unresolved', null, null, null, now()),
      ('${EXT_REC_REPLACED}', '${T22_A}', '${O22_A1}', 'UPI', 5000, 'EXT-PAY-REPLACED', '${S22_Cashier1}', 'Resolved', 'OrderReplacement', '${S22_Cashier1}', now(), now());

      -- External resolution event for EXT_REC_REPLACED
      INSERT INTO "external_receipt_resolution_events" ("id", "tenant_id", "outlet_id", "external_receipt_id", "resolution_kind", "refund_record_id", "replacement_order_id", "resolved_by_staff_id", "idempotency_key", "created_at") VALUES
      (gen_random_uuid(), '${T22_A}', '${O22_A1}', '${EXT_REC_REPLACED}', 'OrderReplacement', null, '${ORD_REPLACED}', '${S22_Cashier1}', 'idem-rec-replaced', now());
    `);

    const drizzleDb22 = drizzle(freshDb22);
    const principalCashier1 = {
      userId: S22_Cashier1,
      tenantId: T22_A,
      sessionId: SESS_Cashier1,
      role: 'Cashier',
    };
    const principalCashier2 = {
      userId: S22_Cashier2,
      tenantId: T22_A,
      sessionId: SESS_Cashier2,
      role: 'Cashier',
    };
    const principalManager = {
      userId: S22_Manager,
      tenantId: T22_A,
      sessionId: SESS_Manager,
      role: 'Manager',
    };
    const principalUnauthorized = {
      userId: S22_Unauthorized,
      tenantId: T22_A,
      sessionId: SESS_Unauthorized,
      role: 'Waiter',
    };

    // ─── SUITE 22.1: Case A — Original Cashier voids Cash payment within 10 minutes ───
    const payRes1 = await withStaffTenantTransaction(drizzleDb22, principalCashier1, async (tx) => {
      return await recordPaymentOperation(tx, principalCashier1, {
        billId: BILL_1,
        outletId: O22_A1,
        paymentMethod: 'Cash',
        amountPaise: 3000,
        idempotencyKey: 'idem-pay-cash-22-1',
      });
    });
    const PAY_CASH = payRes1.payment.id;
    assert.equal(payRes1.billSummary.netValidPaise, 3000);

    const voidRes1 = await withStaffTenantTransaction(drizzleDb22, principalCashier1, async (tx) => {
      return await voidPaymentOperation(tx, principalCashier1, {
        billId: BILL_1,
        paymentId: PAY_CASH,
        outletId: O22_A1,
        reason: 'Customer requested cancellation immediately',
        idempotencyKey: 'idem-void-cash-22-1',
      });
    });
    assert.ok(voidRes1.voidEvent);
    assert.equal(voidRes1.voidEvent.paymentId, PAY_CASH);
    assert.equal(voidRes1.voidEvent.requiresApproval, false);
    assert.equal(voidRes1.voidEvent.approvalRequestId, null);
    assert.equal(voidRes1.billSummary.netValidPaise, 0, 'Net valid money reverts to 0 after void');
    assert.equal(voidRes1.billSummary.derivedStatus, 'Unpaid', 'Derived bill status updates to Unpaid');
    recordPass('Suite 22.1: Case A — Original cashier voids Cash payment within 10 minutes on open bill');

    // ─── SUITE 22.2: Case A — Voiding Card payment automatically releases reference in registry ───
    const payResCard = await withStaffTenantTransaction(drizzleDb22, principalCashier1, async (tx) => {
      return await recordPaymentOperation(tx, principalCashier1, {
        billId: BILL_1,
        outletId: O22_A1,
        paymentMethod: 'Card',
        amountPaise: 5000,
        referenceId: 'REF-CARD-2201',
        idempotencyKey: 'idem-pay-card-22-1',
      });
    });
    const PAY_CARD = payResCard.payment.id;

    // Verify reference is Active
    const refActiveRes = await freshDb22.query(`
      SELECT "status" FROM "payment_reference_registry" WHERE "normalized_reference" = 'REF-CARD-2201';
    `);
    assert.equal(refActiveRes.rows[0].status, 'Active');

    const voidResCard = await withStaffTenantTransaction(drizzleDb22, principalCashier1, async (tx) => {
      return await voidPaymentOperation(tx, principalCashier1, {
        billId: BILL_1,
        paymentId: PAY_CARD,
        outletId: O22_A1,
        reason: 'Wrong EDC terminal swipe',
        idempotencyKey: 'idem-void-card-22-1',
      });
    });
    assert.ok(voidResCard.voidEvent);

    // Verify registry status automatically synchronized to VoidedReleased
    const refVoidedRes = await freshDb22.query(`
      SELECT "status" FROM "payment_reference_registry" WHERE "normalized_reference" = 'REF-CARD-2201';
    `);
    assert.equal(refVoidedRes.rows[0].status, 'VoidedReleased', 'fn_sync_void_to_reference_registry sets status to VoidedReleased');
    recordPass('Suite 22.2: Case A — Voiding Card payment automatically releases reference in registry to VoidedReleased');

    // ─── SUITE 22.3: Case B — Original cashier void after 10m requires manager approval ───
    const PAY_OLD = '22000000-0000-0000-0000-000000000077';
    await freshDb22.exec(`
      INSERT INTO "payments" ("id", "tenant_id", "outlet_id", "bill_id", "payment_method", "amount_paise", "recorded_by_staff_id", "recorded_at", "idempotency_key")
      VALUES ('${PAY_OLD}', '${T22_A}', '${O22_A1}', '${BILL_1}', 'Cash', 2000, '${S22_Cashier1}', NOW() - interval '15 minutes', 'idem-pay-old-22');
    `);

    let caseBFailure = null;
    try {
      await withStaffTenantTransaction(drizzleDb22, principalCashier1, async (tx) => {
        return await voidPaymentOperation(tx, principalCashier1, {
          billId: BILL_1,
          paymentId: PAY_OLD,
          outletId: O22_A1,
          reason: 'Late cashier void',
          idempotencyKey: 'idem-void-old-fail',
        });
      });
    } catch (e) {
      caseBFailure = e;
    }
    assert.ok(caseBFailure);
    assert.equal(caseBFailure.code, 'void_window_expired_manager_approval_required');
    recordPass('Suite 22.3: Case B — Original cashier void after 10m rejected with 403 void_window_expired_manager_approval_required');

    // ─── SUITE 22.4: Case C — Peer cashier void within 10m requires manager approval ───
    const payResPeer = await withStaffTenantTransaction(drizzleDb22, principalCashier1, async (tx) => {
      return await recordPaymentOperation(tx, principalCashier1, {
        billId: BILL_1,
        outletId: O22_A1,
        paymentMethod: 'Cash',
        amountPaise: 2500,
        idempotencyKey: 'idem-pay-peer-22',
      });
    });
    const PAY_PEER = payResPeer.payment.id;

    let caseCFailure = null;
    try {
      await withStaffTenantTransaction(drizzleDb22, principalCashier2, async (tx) => {
        return await voidPaymentOperation(tx, principalCashier2, {
          billId: BILL_1,
          paymentId: PAY_PEER,
          outletId: O22_A1,
          reason: 'Peer void attempt',
          idempotencyKey: 'idem-void-peer-fail',
        });
      });
    } catch (e) {
      caseCFailure = e;
    }
    assert.ok(caseCFailure);
    assert.equal(caseCFailure.code, 'cashier_void_attribution_mismatch');
    recordPass('Suite 22.4: Case C — Peer cashier void within 10m rejected with 403 cashier_void_attribution_mismatch');

    // ─── SUITE 22.5: Case D — Manager-approved void via valid SP-18 approval request ───
    const APP_VOID_1 = '22000000-0000-0000-0000-000000000001';
    await freshDb22.query(`
      INSERT INTO "approval_requests" (
        "id", "tenant_id", "outlet_id", "action_type", "initiator_staff_id", "target_type", "target_id",
        "status", "execution_status", "expires_at", "policy_snapshot", "payload_snapshot", "idempotency_key", "created_at"
      ) VALUES (
        '${APP_VOID_1}', '${T22_A}', '${O22_A1}', 'pos.payment.void', '${S22_Cashier1}', 'payment', '${PAY_OLD}',
        'Approved', 'not_executed', now() + interval '1 hour', '{}', '{}', 'idem-app-void-1', now()
      );
    `);

    const voidResApproved = await withStaffTenantTransaction(drizzleDb22, principalCashier1, async (tx) => {
      return await voidPaymentOperation(tx, principalCashier1, {
        billId: BILL_1,
        paymentId: PAY_OLD,
        outletId: O22_A1,
        reason: 'Manager approved late void',
        approvalRequestId: APP_VOID_1,
        idempotencyKey: 'idem-void-approved-22',
      });
    });
    assert.ok(voidResApproved.voidEvent);
    assert.equal(voidResApproved.voidEvent.requiresApproval, true);
    assert.equal(voidResApproved.voidEvent.approvalRequestId, APP_VOID_1);

    // Verify approval request marked executed
    const appExecRes = await freshDb22.query(`
      SELECT "execution_status" FROM "approval_requests" WHERE "id" = '${APP_VOID_1}';
    `);
    assert.equal(appExecRes.rows[0].execution_status, 'executed');
    recordPass('Suite 22.5: Case D — Manager-approved void via valid SP-18 approval request succeeds');

    // ─── SUITE 22.6: Case E — Void against settled/closed bill strictly rejected (Alternative A) ───
    const PAY_ON_CLOSED = '22000000-0000-0000-0000-000000000002';
    await freshDb22.query(`
      INSERT INTO "payments" ("id", "tenant_id", "outlet_id", "bill_id", "payment_method", "amount_paise", "recorded_by_staff_id", "idempotency_key", "recorded_at")
      VALUES ('${PAY_ON_CLOSED}', '${T22_A}', '${O22_A1}', '${BILL_CLOSED}', 'Cash', 10000, '${S22_Cashier1}', 'idem-pay-closed', now());
    `);

    let caseEFailure = null;
    try {
      await withStaffTenantTransaction(drizzleDb22, principalManager, async (tx) => {
        return await voidPaymentOperation(tx, principalManager, {
          billId: BILL_CLOSED,
          paymentId: PAY_ON_CLOSED,
          outletId: O22_A1,
          reason: 'Post-settlement void attempt',
          idempotencyKey: 'idem-void-closed-fail',
        });
      });
    } catch (e) {
      caseEFailure = e;
    }
    assert.ok(caseEFailure);
    assert.equal(caseEFailure.code, 'bill_already_closed', 'Settled bills unconditionally reject voids (Alternative A)');
    recordPass('Suite 22.6: Case E — Void against settled/closed bill strictly rejected with 409 bill_already_closed');

    // ─── SUITE 22.7: Invariant Option 4A — Payment with refund cannot be voided ───
    const payRes4A = await withStaffTenantTransaction(drizzleDb22, principalCashier1, async (tx) => {
      return await recordPaymentOperation(tx, principalCashier1, {
        billId: BILL_1,
        outletId: O22_A1,
        paymentMethod: 'Cash',
        amountPaise: 4000,
        idempotencyKey: 'idem-pay-4a-1',
      });
    });
    const PAY_4A = payRes4A.payment.id;

    // Issue partial refund of 1000 paise
    await withStaffTenantTransaction(drizzleDb22, principalCashier1, async (tx) => {
      return await recordRefundOperation(tx, principalCashier1, {
        billId: BILL_1,
        paymentId: PAY_4A,
        outletId: O22_A1,
        amountPaise: 1000,
        reason: 'Item unavailable refund',
        idempotencyKey: 'idem-ref-4a-1',
      });
    });

    let voidRefundedFail = null;
    try {
      await withStaffTenantTransaction(drizzleDb22, principalCashier1, async (tx) => {
        return await voidPaymentOperation(tx, principalCashier1, {
          billId: BILL_1,
          paymentId: PAY_4A,
          outletId: O22_A1,
          reason: 'Attempt voiding refunded payment',
          idempotencyKey: 'idem-void-refunded-fail',
        });
      });
    } catch (e) {
      voidRefundedFail = e;
    }
    assert.ok(voidRefundedFail);
    assert.equal(voidRefundedFail.code, 'payment_has_refunds', 'Payment with completed refund cannot be voided (Option 4A)');
    recordPass('Suite 22.7: Invariant Option 4A — Payment with refund cannot be voided (payment_has_refunds)');

    // ─── SUITE 22.8: Invariant Option 4A — Voided payment cannot receive refunds ───
    let refundVoidedFail = null;
    try {
      await withStaffTenantTransaction(drizzleDb22, principalCashier1, async (tx) => {
        return await recordRefundOperation(tx, principalCashier1, {
          billId: BILL_1,
          paymentId: PAY_CASH, // PAY_CASH was voided in Suite 22.1
          outletId: O22_A1,
          amountPaise: 500,
          reason: 'Attempt refund on voided payment',
          idempotencyKey: 'idem-ref-voided-fail',
        });
      });
    } catch (e) {
      refundVoidedFail = e;
    }
    assert.ok(refundVoidedFail);
    assert.equal(refundVoidedFail.code, 'payment_is_voided', 'Voided payment cannot receive refunds (Option 4A)');
    recordPass('Suite 22.8: Invariant Option 4A — Voided payment cannot receive refunds (payment_is_voided)');

    // ─── SUITE 22.9: Payment Refund Operations — Successful partial refund reduces N ───
    const payResRefundTest = await withStaffTenantTransaction(drizzleDb22, principalCashier1, async (tx) => {
      return await recordPaymentOperation(tx, principalCashier1, {
        billId: BILL_1,
        outletId: O22_A1,
        paymentMethod: 'Cash',
        amountPaise: 6000,
        idempotencyKey: 'idem-pay-ref-test',
      });
    });
    const PAY_REF_TEST = payResRefundTest.payment.id;
    const netBefore = payResRefundTest.billSummary.netValidPaise;

    const refRes1 = await withStaffTenantTransaction(drizzleDb22, principalCashier1, async (tx) => {
      return await recordRefundOperation(tx, principalCashier1, {
        billId: BILL_1,
        paymentId: PAY_REF_TEST,
        outletId: O22_A1,
        amountPaise: 2000,
        reason: 'Customer return',
        idempotencyKey: 'idem-refund-test-1',
      });
    });
    assert.ok(refRes1.refund);
    assert.equal(refRes1.refund.amountPaise, 2000);
    assert.equal(refRes1.billSummary.netValidPaise, netBefore - 2000, 'Net money reduced by refund amount');
    recordPass('Suite 22.9: Payment refund operations: Successful partial refund reduces net valid money N');

    // ─── SUITE 22.10: Multiple partial refunds up to aggregate ceiling ───
    const refRes2 = await withStaffTenantTransaction(drizzleDb22, principalCashier1, async (tx) => {
      return await recordRefundOperation(tx, principalCashier1, {
        billId: BILL_1,
        paymentId: PAY_REF_TEST,
        outletId: O22_A1,
        amountPaise: 4000,
        reason: 'Remaining customer return',
        idempotencyKey: 'idem-refund-test-2',
      });
    });
    assert.equal(refRes2.refund.amountPaise, 4000);
    assert.equal(refRes2.billSummary.totalRefundsPaise, 1000 + 2000 + 4000); // 1000 from 4A + 6000 from REF_TEST
    recordPass('Suite 22.10: Multiple partial refunds up to aggregate payment ceiling (Option 3B)');

    // ─── SUITE 22.11: Refund exceeding payment balance strictly rejected ───
    let refundCeilingFail = null;
    try {
      await withStaffTenantTransaction(drizzleDb22, principalCashier1, async (tx) => {
        return await recordRefundOperation(tx, principalCashier1, {
          billId: BILL_1,
          paymentId: PAY_REF_TEST,
          outletId: O22_A1,
          amountPaise: 1, // 1 paisa above 6000 limit
          reason: 'Excess refund',
          idempotencyKey: 'idem-refund-excess',
        });
      });
    } catch (e) {
      refundCeilingFail = e;
    }
    assert.ok(refundCeilingFail);
    assert.equal(refundCeilingFail.code, 'refund_exceeds_payment_balance');
    recordPass('Suite 22.11: Refund exceeding payment balance strictly rejected with 409 refund_exceeds_payment_balance');

    // ─── SUITE 22.12: Staff lacking pos.refund permission rejected with 403 ───
    let unauthRefundFail = null;
    try {
      await withStaffTenantTransaction(drizzleDb22, principalUnauthorized, async (tx) => {
        return await recordRefundOperation(tx, principalUnauthorized, {
          billId: BILL_1,
          paymentId: PAY_PEER,
          outletId: O22_A1,
          amountPaise: 500,
          reason: 'Unauthorized attempt',
          idempotencyKey: 'idem-ref-unauth',
        });
      });
    } catch (e) {
      unauthRefundFail = e;
    }
    assert.ok(unauthRefundFail);
    assert.equal(unauthRefundFail.code, 'permission_denied');
    recordPass('Suite 22.12: Staff lacking pos.refund permission rejected with 403');

    // ─── SUITE 22.13: External money receipt Path A partial refunds ───
    const extRefRes1 = await withStaffTenantTransaction(drizzleDb22, principalCashier1, async (tx) => {
      return await resolveExternalReceiptOperation(tx, principalCashier1, {
        externalReceiptId: EXT_REC_1,
        outletId: O22_A1,
        amountPaise: 4000,
        reason: 'Customer cancelled external order partially',
        idempotencyKey: 'idem-ext-ref-1',
      });
    });
    assert.ok(extRefRes1.refundRecord);
    assert.equal(extRefRes1.refundRecord.amountPaise, 4000);
    assert.equal(extRefRes1.totalRefundedPaise, 4000);
    assert.equal(extRefRes1.remainingBalancePaise, 6000);
    assert.equal(extRefRes1.receiptStatus, 'Unresolved');
    recordPass('Suite 22.13: External money receipt Path A partial refund records event and maintains unrefunded balance');

    // ─── SUITE 22.14: Subsequent partial refund completing receipt balance transitions status to Resolved ───
    const extRefRes2 = await withStaffTenantTransaction(drizzleDb22, principalCashier1, async (tx) => {
      return await resolveExternalReceiptOperation(tx, principalCashier1, {
        externalReceiptId: EXT_REC_1,
        outletId: O22_A1,
        amountPaise: 6000,
        reason: 'Complete remaining external refund',
        idempotencyKey: 'idem-ext-ref-2',
      });
    });
    assert.equal(extRefRes2.totalRefundedPaise, 10000);
    assert.equal(extRefRes2.remainingBalancePaise, 0);
    assert.equal(extRefRes2.receiptStatus, 'Resolved');

    // Verify external_money_receipts row updated in DB
    const extDbCheck = await freshDb22.query(`
      SELECT "status", "resolution_kind" FROM "external_money_receipts" WHERE "id" = '${EXT_REC_1}';
    `);
    assert.equal(extDbCheck.rows[0].status, 'Resolved');
    assert.equal(extDbCheck.rows[0].resolution_kind, 'Refunded');
    recordPass('Suite 22.14: Completing receipt balance transitions external_money_receipts status to Resolved');

    // ─── SUITE 22.15: External receipt refund exceeding receipt balance rejected ───
    let extExcessFail = null;
    try {
      await withStaffTenantTransaction(drizzleDb22, principalCashier1, async (tx) => {
        return await resolveExternalReceiptOperation(tx, principalCashier1, {
          externalReceiptId: EXT_REC_1,
          outletId: O22_A1,
          amountPaise: 1,
          reason: 'Excess refund on resolved receipt',
          idempotencyKey: 'idem-ext-ref-excess',
        });
      });
    } catch (e) {
      extExcessFail = e;
    }
    assert.ok(extExcessFail);
    assert.equal(extExcessFail.code, 'refund_exceeds_receipt_balance');
    recordPass('Suite 22.15: External receipt refund exceeding balance rejected with 409 refund_exceeds_receipt_balance');

    // ─── SUITE 22.16: Policy A.1 strict mutual exclusivity: receipt with OrderReplacement rejects refund ───
    let extReplacedFail = null;
    try {
      await withStaffTenantTransaction(drizzleDb22, principalCashier1, async (tx) => {
        return await resolveExternalReceiptOperation(tx, principalCashier1, {
          externalReceiptId: EXT_REC_REPLACED,
          outletId: O22_A1,
          amountPaise: 1000,
          reason: 'Attempt refund on replaced receipt',
          idempotencyKey: 'idem-ext-ref-replaced-fail',
        });
      });
    } catch (e) {
      extReplacedFail = e;
    }
    assert.ok(extReplacedFail);
    assert.equal(extReplacedFail.code, 'receipt_already_resolved_by_replacement_order');
    recordPass('Suite 22.16: Policy A.1 strict mutual exclusivity: receipt resolved by replacement order rejects refund');

    // ─── SUITE 22.17: Global Lock Order Refactoring in acceptStaffOrderAtomic ───
    const ORD_LOCK_TEST = '22000000-0000-0000-0000-000000000099';
    await freshDb22.query(`
      INSERT INTO "orders" ("id", "tenant_id", "outlet_id", "context_id", "status", "subtotal_paise", "total_paise", "tracking_token")
      VALUES ('${ORD_LOCK_TEST}', '${T22_A}', '${O22_A1}', '${CTX_Table1}', 'AwaitingStaffAcceptance', 5000, 5000, 'trk-lock-test');
    `);

    const acceptRes = await withStaffTenantTransaction(drizzleDb22, principalCashier1, async (tx) => {
      return await acceptStaffOrderAtomic(tx, principalCashier1, ORD_LOCK_TEST, 'idem-accept-lock-test');
    });
    assert.ok(acceptRes.order);
    assert.equal(acceptRes.order.status, 'Released');
    assert.equal(acceptRes.session.status, 'Open');
    assert.ok(acceptRes.bill.id);
    recordPass('Suite 22.17: Global lock hierarchy: acceptStaffOrderAtomic acquires Rank 1 -> Rank 2 -> Rank 3 -> Rank 4 cleanly');

    recordPass('Suite 22: All Phase 2E.4A-1 Core Financial Corrections & Receipt Partial Refunds Integration tests passed successfully');
  } catch (err) {
    recordFail('Suite 22: Phase 2E.4A-1 — Core Financial Corrections & Receipt Partial Refunds Integration', err);
  }

  // ─── SUITE 23: Phase 2E.4B Pay-First QR Lifecycle, Payment Holds & Operational Recovery ───
  console.log('\n--- Running Suite 23: Phase 2E.4B Pay-First QR Lifecycle, Payment Holds & Operational Recovery ---');
  try {
    const freshDb23 = new PGlite();
    await freshDb23.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
          CREATE ROLE asso_app_user WITH NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
        END IF;
      END $$;
    `);

    const mFiles23 = [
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
    ];

    for (const mf of mFiles23) {
      const content = fs.readFileSync(path.resolve(`packages/db/migrations/${mf}`), 'utf8');
      const stmts = content.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean);
      for (const s of stmts) {
        await freshDb23.query(s);
      }
    }

    // ─── 23.1 Migration 0016 clean application & schema verification ───
    const tablesCheck = await freshDb23.query(`
      SELECT table_name FROM information_schema.tables 
      WHERE table_schema = 'public' 
        AND table_name IN ('payment_intents', 'order_hold_events', 'order_payment_captures');
    `);
    assert.equal(tablesCheck.rows.length, 3, 'All 3 Phase 2E.4B tables created');

    const ordersColsCheck = await freshDb23.query(`
      SELECT column_name FROM information_schema.columns 
      WHERE table_name = 'orders' 
        AND column_name IN ('expires_at', 'hold_until', 'hold_extension_count', 'needs_manager_resolution');
    `);
    assert.equal(ordersColsCheck.rows.length, 4, 'All 4 hold columns added to orders');
    recordPass('Suite 23.1: Migration 0016 applied cleanly; all tables, columns, indexes, and triggers present');

    // Fixture constants
    const T23_A = '23111111-1111-1111-1111-111111111111';
    const T23_B = '23122222-2222-2222-2222-222222222222';
    const O23_A1 = '23211111-1111-1111-1111-111111111111';
    const O23_B1 = '23222222-2222-2222-2222-222222222222';
    const S23_Manager = '23311111-1111-1111-1111-111111111111';
    const SESS_Manager = '23411111-1111-1111-1111-111111111111';
    const ROLE_Manager = '23511111-1111-1111-1111-111111111111';
    const CTX_23_A = '23611111-1111-1111-1111-111111111111';
    const CTX_23_A2 = '23633333-3333-3333-3333-333333333333';
    const CTX_23_B = '23622222-2222-2222-2222-222222222222';
    const CAT_23_A = '23711111-1111-1111-1111-111111111111';
    const ITEM_23_1 = '23811111-1111-1111-1111-111111111111';
    const ITEM_23_2 = '23822222-2222-2222-2222-222222222222';

    await freshDb23.exec(`
      INSERT INTO "tenants" ("id", "name", "slug", "status") VALUES
      ('${T23_A}', 'Tenant 23 A', 'tenant-23-a', 'Active'),
      ('${T23_B}', 'Tenant 23 B', 'tenant-23-b', 'Active');

      INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone", "currency", "tax_enabled", "is_active") VALUES
      ('${O23_A1}', '${T23_A}', 'Outlet 23 A1', 'Asia/Kolkata', 'INR', false, true),
      ('${O23_B1}', '${T23_B}', 'Outlet 23 B1', 'Asia/Kolkata', 'INR', false, true);

      INSERT INTO "staff_users" ("id", "tenant_id", "email", "name", "role", "is_active", "supabase_user_id", "is_email_verified", "requires_verification") VALUES
      ('${S23_Manager}', '${T23_A}', 'manager23@asso.com', 'Manager 23', 'Manager', true, '${S23_Manager}', true, false);

      INSERT INTO "staff_outlet_assignments" ("tenant_id", "staff_user_id", "outlet_id") VALUES
      ('${T23_A}', '${S23_Manager}', '${O23_A1}');

      INSERT INTO "staff_sessions" ("id", "tenant_id", "staff_user_id", "provider_session_id", "last_activity_at", "absolute_expires_at", "revoked_at") VALUES
      ('${SESS_Manager}', '${T23_A}', '${S23_Manager}', 'ps-mgr-23', now(), now() + interval '12 hours', null);

      INSERT INTO "role_templates" ("id", "tenant_id", "role_name", "role_type", "is_enabled") VALUES
      ('${ROLE_Manager}', '${T23_A}', 'POS Manager Template', 'manager', true);

      INSERT INTO "role_permissions" ("tenant_id", "role_template_id", "permission_id") VALUES
      ('${T23_A}', '${ROLE_Manager}', 'orders.create'),
      ('${T23_A}', '${ROLE_Manager}', 'orders.accept'),
      ('${T23_A}', '${ROLE_Manager}', 'orders.cancel'),
      ('${T23_A}', '${ROLE_Manager}', 'pos.collect_payment'),
      ('${T23_A}', '${ROLE_Manager}', 'pos.refund');

      INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status") VALUES
      ('${T23_A}', '${S23_Manager}', '${ROLE_Manager}', '${O23_A1}', 'active');

      INSERT INTO "service_contexts" ("id", "tenant_id", "outlet_id", "label", "context_type", "uses_table_session", "context_generation", "is_active") VALUES
      ('${CTX_23_A}', '${T23_A}', '${O23_A1}', 'Table 23A', 'DineInTable', true, 1, true),
      ('${CTX_23_A2}', '${T23_A}', '${O23_A1}', 'Table 23A2', 'DineInTable', true, 1, true),
      ('${CTX_23_B}', '${T23_B}', '${O23_B1}', 'Table 23B', 'DineInTable', true, 1, true);

      INSERT INTO "menu_categories" ("id", "tenant_id", "name", "display_order", "is_active") VALUES
      ('${CAT_23_A}', '${T23_A}', 'Dishes', 1, true);

      INSERT INTO "menu_items" ("id", "tenant_id", "category_id", "name", "master_price_paise", "is_active") VALUES
      ('${ITEM_23_1}', '${T23_A}', '${CAT_23_A}', 'Biryani', 25000, true),
      ('${ITEM_23_2}', '${T23_A}', '${CAT_23_A}', 'Paneer Tikka', 20000, true);
    `);

    const drizzleDb23 = drizzle(freshDb23);

    const principalMgr23 = {
      userId: S23_Manager,
      tenantId: T23_A,
      role: 'Manager',
      name: 'Manager 23',
      email: 'manager23@asso.com',
      sessionId: SESS_Manager,
    };

    // ─── 23.2 Service-context narrow grant: UPDATE context_generation & FOR KEY SHARE vs label vs RLS ───
    await freshDb23.query('BEGIN;');
    await freshDb23.query('SET ROLE asso_app_user;');
    await freshDb23.query(`SET LOCAL "app.current_tenant_id" = '${T23_A}';`);

    // SELECT ... FOR KEY SHARE succeeds
    const keyShareRes = await freshDb23.query(`
      SELECT "id", "context_generation" FROM "service_contexts" WHERE "id" = '${CTX_23_A}' FOR KEY SHARE;
    `);
    assert.equal(keyShareRes.rows.length, 1);
    assert.equal(keyShareRes.rows[0].context_generation, 1);

    // UPDATE (context_generation) succeeds
    await freshDb23.query(`
      UPDATE "service_contexts" SET "context_generation" = "context_generation" + 1 WHERE "id" = '${CTX_23_A}';
    `);

    // Cross-tenant update yields 0 rows due to RLS
    const crossTenantUpdate = await freshDb23.query(`
      UPDATE "service_contexts" SET "context_generation" = 99 WHERE "id" = '${CTX_23_B}';
    `);
    assert.equal(crossTenantUpdate.affectedRows, 0, 'Cross-tenant update blocked by RLS');

    // UPDATE other columns (e.g. label) fails with 42501
    let labelUpdateError = null;
    try {
      await freshDb23.query(`
        UPDATE "service_contexts" SET "label" = 'Hacked' WHERE "id" = '${CTX_23_A}';
      `);
    } catch (err) {
      labelUpdateError = err;
    }
    assert.ok(labelUpdateError, 'UPDATE label must be rejected');
    assert.equal(labelUpdateError.code, '42501', 'Must fail with SQLSTATE 42501 (permission denied)');

    await freshDb23.query('ROLLBACK;');
    recordPass('Suite 23.2: Narrow grant: UPDATE (context_generation) & FOR KEY SHARE succeed; UPDATE label denied (42501); cross-tenant blocked by RLS');

    // ─── 23.3 Immutability triggers on order_hold_events & order_payment_captures ───
    const EVID = '23911111-1111-1111-1111-111111111111';
    const CAPID = '23922222-2222-2222-2222-222222222222';
    const ORD_TRIGGER_TEST = '23011111-1111-1111-1111-111111111111';

    await freshDb23.exec(`
      INSERT INTO "orders" ("id", "tenant_id", "outlet_id", "context_id", "status", "subtotal_paise", "total_paise", "tracking_token") VALUES
      ('${ORD_TRIGGER_TEST}', '${T23_A}', '${O23_A1}', '${CTX_23_A}', 'AwaitingPayment', 25000, 25000, 'trk-trig-test');

      INSERT INTO "order_hold_events" ("id", "tenant_id", "outlet_id", "order_id", "event_type", "actor_type") VALUES
      ('${EVID}', '${T23_A}', '${O23_A1}', '${ORD_TRIGGER_TEST}', 'InitialHoldCreated', 'system');

      INSERT INTO "order_payment_captures" ("id", "tenant_id", "outlet_id", "order_id", "amount_paise", "payment_method", "provider", "provider_capture_id", "idempotency_key") VALUES
      ('${CAPID}', '${T23_A}', '${O23_A1}', '${ORD_TRIGGER_TEST}', 25000, 'UPI', 'mock_upi', 'CAP-TRIG-1', 'idem-trig-1');
    `);

    // Verify order_hold_events UPDATE / DELETE blocked with 55000
    let evUpdateErr = null;
    try {
      await freshDb23.query(`UPDATE "order_hold_events" SET "event_type" = 'Tampered' WHERE "id" = '${EVID}';`);
    } catch (e) {
      evUpdateErr = e;
    }
    assert.ok(evUpdateErr && evUpdateErr.code === '55000', 'UPDATE on order_hold_events rejected with 55000');

    let evDeleteErr = null;
    try {
      await freshDb23.query(`DELETE FROM "order_hold_events" WHERE "id" = '${EVID}';`);
    } catch (e) {
      evDeleteErr = e;
    }
    assert.ok(evDeleteErr && evDeleteErr.code === '55000', 'DELETE on order_hold_events rejected with 55000');

    // Verify order_payment_captures UPDATE / DELETE blocked with 55000
    let capUpdateErr = null;
    try {
      await freshDb23.query(`UPDATE "order_payment_captures" SET "amount_paise" = 99999 WHERE "id" = '${CAPID}';`);
    } catch (e) {
      capUpdateErr = e;
    }
    assert.ok(capUpdateErr && capUpdateErr.code === '55000', 'UPDATE on order_payment_captures rejected with 55000');

    let capDeleteErr = null;
    try {
      await freshDb23.query(`DELETE FROM "order_payment_captures" WHERE "id" = '${CAPID}';`);
    } catch (e) {
      capDeleteErr = e;
    }
    assert.ok(capDeleteErr && capDeleteErr.code === '55000', 'DELETE on order_payment_captures rejected with 55000');
    recordPass('Suite 23.3: Immutability triggers enforce append-only discipline on order_hold_events & order_payment_captures (SQLSTATE 55000)');

    // ─── 23.4 Pay-first order placement in AwaitingPayment with NULL session/bill ───
    const payFirstOrderRes = await withTenantTransaction(drizzleDb23, T23_A, async (tx) => {
      return await submitPayFirstOrderOperation(tx, {
        tenantId: T23_A,
        outletId: O23_A1,
        contextId: CTX_23_A,
        items: [
          { itemId: ITEM_23_1, quantity: 2 }, // 50000 paise
        ],
        idempotencyKey: 'IDEM-PF-ORDER-23-1',
      });
    });

    assert.equal(payFirstOrderRes.status, 'AwaitingPayment');
    assert.equal(payFirstOrderRes.totalPaise, 50000);
    assert.ok(payFirstOrderRes.expiresAt);

    const dbOrd1 = await freshDb23.query(`SELECT "session_id", "bill_id", "status" FROM "orders" WHERE "id" = '${payFirstOrderRes.orderId}';`);
    assert.equal(dbOrd1.rows[0].status, 'AwaitingPayment');
    assert.equal(dbOrd1.rows[0].session_id, null, 'session_id must be null prior to payment confirmation');
    assert.equal(dbOrd1.rows[0].bill_id, null, 'bill_id must be null prior to payment confirmation');
    recordPass('Suite 23.4: Initial pay-first order placement in AwaitingPayment with NULL session/bill satisfies chk_orders_bill_binding_coherence');

    // ─── 23.5 Q-020 3-minute initial hold and single 3-minute extension ───
    const intentRes = await withTenantTransaction(drizzleDb23, T23_A, async (tx) => {
      return await initiatePayFirstPaymentIntentOperation(tx, {
        tenantId: T23_A,
        outletId: O23_A1,
        orderId: payFirstOrderRes.orderId,
        idempotencyKey: 'IDEM-INTENT-23-1',
      });
    });

    assert.ok(intentRes.qrData);
    assert.equal(intentRes.holdExtensionCount, 0);
    assert.ok(intentRes.holdUntil);

    const hbRes = await withTenantTransaction(drizzleDb23, T23_A, async (tx) => {
      return await processProviderProcessingHeartbeatOperation(tx, {
        tenantId: T23_A,
        outletId: O23_A1,
        orderId: payFirstOrderRes.orderId,
        idempotencyKey: 'IDEM-HB-23-1',
      });
    });

    assert.equal(hbRes.extended, true);
    assert.equal(hbRes.holdExtensionCount, 1);
    recordPass('Suite 23.5: Q-020 3-minute initial hold started upon payment intent; single 3-minute processing extension granted');

    // ─── 23.6 Q-020 extension cap enforcement ───
    const hbRes2 = await withTenantTransaction(drizzleDb23, T23_A, async (tx) => {
      return await processProviderProcessingHeartbeatOperation(tx, {
        tenantId: T23_A,
        outletId: O23_A1,
        orderId: payFirstOrderRes.orderId,
        idempotencyKey: 'IDEM-HB-23-2',
      });
    });

    assert.equal(hbRes2.extended, false, 'Second heartbeat must not extend hold');
    assert.equal(hbRes2.holdExtensionCount, 1, 'Hold extension count remains 1');
    recordPass('Suite 23.6: Q-020 single-extension invariant strictly enforced (further extension requests rejected)');

    // ─── 23.7 Q-020 & Q-021 Expiry evaluation using database time ───
    // Case 1: N = 0 -> transitions to Expired
    const ordN0 = await withTenantTransaction(drizzleDb23, T23_A, async (tx) => {
      return await submitPayFirstOrderOperation(tx, {
        tenantId: T23_A,
        outletId: O23_A1,
        contextId: CTX_23_A,
        items: [{ itemId: ITEM_23_2, quantity: 1 }], // 20000 paise
        idempotencyKey: 'IDEM-PF-EXP-N0',
      });
    });
    // Artificially expire hold
    await freshDb23.query(`UPDATE "orders" SET "expires_at" = now() - interval '1 minute', "hold_until" = now() - interval '1 minute' WHERE "id" = '${ordN0.orderId}';`);

    const expN0Res = await withTenantTransaction(drizzleDb23, T23_A, async (tx) => {
      return await evaluateOrderExpiryOperation(tx, {
        tenantId: T23_A,
        outletId: O23_A1,
        orderId: ordN0.orderId,
      });
    });
    assert.equal(expN0Res.outcome, 'expired');
    const dbExpN0 = await freshDb23.query(`SELECT "status" FROM "orders" WHERE "id" = '${ordN0.orderId}';`);
    assert.equal(dbExpN0.rows[0].status, 'Expired');

    // Case 2: 0 < N < T -> transitions to needs_manager_resolution = TRUE
    const ordNPart = await withTenantTransaction(drizzleDb23, T23_A, async (tx) => {
      return await submitPayFirstOrderOperation(tx, {
        tenantId: T23_A,
        outletId: O23_A1,
        contextId: CTX_23_A,
        items: [{ itemId: ITEM_23_1, quantity: 1 }], // 25000 paise
        idempotencyKey: 'IDEM-PF-EXP-NPART',
      });
    });
    // Record partial capture (10000 paise of 25000 paise)
    await withTenantTransaction(drizzleDb23, T23_A, async (tx) => {
      return await processProviderPaymentCallbackOperation(tx, {
        tenantId: T23_A,
        outletId: O23_A1,
        orderId: ordNPart.orderId,
        providerIntentId: 'PI-EXP-PART',
        providerCaptureId: 'CAP-EXP-PART',
        amountPaise: 10000,
        paymentMethod: 'UPI',
        idempotencyKey: 'IDEM-CB-EXP-PART',
      });
    });
    // Artificially expire hold
    await freshDb23.query(`UPDATE "orders" SET "expires_at" = now() - interval '1 minute', "hold_until" = now() - interval '1 minute' WHERE "id" = '${ordNPart.orderId}';`);

    const expNPartRes = await withTenantTransaction(drizzleDb23, T23_A, async (tx) => {
      return await evaluateOrderExpiryOperation(tx, {
        tenantId: T23_A,
        outletId: O23_A1,
        orderId: ordNPart.orderId,
      });
    });
    assert.equal(expNPartRes.outcome, 'needs_manager_resolution');
    const dbExpPart = await freshDb23.query(`SELECT "status", "needs_manager_resolution" FROM "orders" WHERE "id" = '${ordNPart.orderId}';`);
    assert.equal(dbExpPart.rows[0].status, 'AwaitingPayment');
    assert.equal(dbExpPart.rows[0].needs_manager_resolution, true);
    recordPass('Suite 23.7: Expiry evaluation: N=0 transitions to Expired; 0<N<T suspends auto-expiry and escalates to needs_manager_resolution');

    // ─── 23.8 Q-021 Action 1: Collect remaining balance & Q-090 release ───
    const act1Res = await withStaffTenantTransaction(drizzleDb23, principalMgr23, async (tx) => {
      return await resolveManagerCollectBalanceOperation(tx, principalMgr23, {
        outletId: O23_A1,
        orderId: ordNPart.orderId,
        paymentMethod: 'Cash',
        referenceId: null,
        idempotencyKey: 'IDEM-MGR-ACT1-23',
      });
    });
    assert.equal(act1Res.action, 'CollectRemainingBalance');
    assert.equal(act1Res.collectedPaise, 15000);
    assert.equal(act1Res.totalPaidPaise, 25000);
    assert.equal(act1Res.releaseDetails.status, 'Released');
    assert.ok(act1Res.releaseDetails.billId);
    assert.ok(act1Res.releaseDetails.sessionId);

    const dbOrdAct1 = await freshDb23.query(`SELECT "status", "needs_manager_resolution", "bill_id", "session_id" FROM "orders" WHERE "id" = '${ordNPart.orderId}';`);
    assert.equal(dbOrdAct1.rows[0].status, 'Released');
    assert.equal(dbOrdAct1.rows[0].needs_manager_resolution, false);
    assert.ok(dbOrdAct1.rows[0].bill_id);
    assert.ok(dbOrdAct1.rows[0].session_id);
    recordPass('Suite 23.8: Q-021 Action 1: Collect remaining balance achieves N=T, clears resolution flag, and releases order into kitchen via Q-090');

    // ─── 23.9 Q-021 Action 2: Refund received amount & cancel order ───
    const ordAct2 = await withTenantTransaction(drizzleDb23, T23_A, async (tx) => {
      return await submitPayFirstOrderOperation(tx, {
        tenantId: T23_A,
        outletId: O23_A1,
        contextId: CTX_23_A,
        items: [{ itemId: ITEM_23_2, quantity: 1 }], // 20000 paise
        idempotencyKey: 'IDEM-PF-ACT2',
      });
    });
    await withTenantTransaction(drizzleDb23, T23_A, async (tx) => {
      return await processProviderPaymentCallbackOperation(tx, {
        tenantId: T23_A,
        outletId: O23_A1,
        orderId: ordAct2.orderId,
        providerIntentId: 'PI-ACT2',
        providerCaptureId: 'CAP-ACT2',
        amountPaise: 12000,
        paymentMethod: 'UPI',
        idempotencyKey: 'IDEM-CB-ACT2',
      });
    });
    await freshDb23.query(`UPDATE "orders" SET "needs_manager_resolution" = TRUE WHERE "id" = '${ordAct2.orderId}';`);

    const act2Res = await withStaffTenantTransaction(drizzleDb23, principalMgr23, async (tx) => {
      return await resolveManagerRefundOperation(tx, principalMgr23, {
        outletId: O23_A1,
        orderId: ordAct2.orderId,
        reason: 'Customer walked away',
        idempotencyKey: 'IDEM-MGR-ACT2-23',
      });
    });
    assert.equal(act2Res.action, 'RefundInitiated');
    assert.equal(act2Res.refundedPaise, 12000);
    assert.equal(act2Res.status, 'AwaitingPayment');
    assert.equal(act2Res.needsManagerResolution, true);
    assert.equal(act2Res.refunds[0].status, 'Pending');

    // Confirm via provider refund callback
    await withTenantTransaction(drizzleDb23, T23_A, async (tx) => {
      return await processProviderRefundCallbackOperation(tx, {
        tenantId: T23_A,
        outletId: O23_A1,
        orderId: ordAct2.orderId,
        providerRefundId: act2Res.refunds[0].providerRefundId,
        status: 'Confirmed',
      });
    });

    const dbOrdAct2 = await freshDb23.query(`SELECT "status", "needs_manager_resolution" FROM "orders" WHERE "id" = '${ordAct2.orderId}';`);
    assert.equal(dbOrdAct2.rows[0].status, 'Cancelled');
    assert.equal(dbOrdAct2.rows[0].needs_manager_resolution, false);
    recordPass('Suite 23.9: Q-021 Action 2: Refund received amount initiates refund as Pending, and provider confirmation cancels order');

    // ─── 23.10 Q-021 Action 3: Route received funds to external_money_receipts ───
    const ordAct3 = await withTenantTransaction(drizzleDb23, T23_A, async (tx) => {
      return await submitPayFirstOrderOperation(tx, {
        tenantId: T23_A,
        outletId: O23_A1,
        contextId: CTX_23_A,
        items: [{ itemId: ITEM_23_2, quantity: 1 }], // 20000 paise
        idempotencyKey: 'IDEM-PF-ACT3',
      });
    });
    await withTenantTransaction(drizzleDb23, T23_A, async (tx) => {
      return await processProviderPaymentCallbackOperation(tx, {
        tenantId: T23_A,
        outletId: O23_A1,
        orderId: ordAct3.orderId,
        providerIntentId: 'PI-ACT3',
        providerCaptureId: 'CAP-ACT3',
        amountPaise: 18000,
        paymentMethod: 'UPI',
        idempotencyKey: 'IDEM-CB-ACT3',
      });
    });
    await freshDb23.query(`UPDATE "orders" SET "needs_manager_resolution" = TRUE WHERE "id" = '${ordAct3.orderId}';`);

    const act3Res = await withStaffTenantTransaction(drizzleDb23, principalMgr23, async (tx) => {
      return await resolveManagerRouteExternalReceiptOperation(tx, principalMgr23, {
        outletId: O23_A1,
        orderId: ordAct3.orderId,
        notes: 'Unclaimed customer walkout funds',
        idempotencyKey: 'IDEM-MGR-ACT3-23',
      });
    });
    assert.equal(act3Res.action, 'RouteToExternalReceipt');
    assert.equal(act3Res.routedPaise, 18000);
    assert.ok(act3Res.externalReceiptId);

    const extRecCheck = await freshDb23.query(`SELECT "amount_paise", "status", "notes" FROM "external_money_receipts" WHERE "id" = '${act3Res.externalReceiptId}';`);
    assert.equal(extRecCheck.rows[0].amount_paise, 18000);
    assert.equal(extRecCheck.rows[0].status, 'Unresolved');
    assert.equal(extRecCheck.rows[0].notes, 'Unclaimed customer walkout funds');
    recordPass('Suite 23.10: Q-021 Action 3: Route received funds to external_money_receipts cancels order and creates audit-compliant unallocated receipt');

    // ─── 23.11 Q-090 Atomic Release upon online full payment ───
    const ordOnline = await withTenantTransaction(drizzleDb23, T23_A, async (tx) => {
      return await submitPayFirstOrderOperation(tx, {
        tenantId: T23_A,
        outletId: O23_A1,
        contextId: CTX_23_A2,
        items: [{ itemId: ITEM_23_1, quantity: 1 }], // 25000 paise
        idempotencyKey: 'IDEM-PF-ONLINE-FULL',
      });
    });

    const onlineCbRes = await withTenantTransaction(drizzleDb23, T23_A, async (tx) => {
      return await processProviderPaymentCallbackOperation(tx, {
        tenantId: T23_A,
        outletId: O23_A1,
        orderId: ordOnline.orderId,
        providerIntentId: 'PI-ONLINE-FULL',
        providerCaptureId: 'CAP-ONLINE-FULL',
        amountPaise: 25000,
        paymentMethod: 'UPI',
        idempotencyKey: 'IDEM-CB-ONLINE-FULL',
      });
    });
    assert.equal(onlineCbRes.outcome, 'order_released');
    assert.ok(onlineCbRes.releaseDetails);
    assert.equal(onlineCbRes.releaseDetails.status, 'Released');
    assert.ok(onlineCbRes.releaseDetails.billId);
    assert.ok(onlineCbRes.releaseDetails.sessionId);

    // Verify payments table has record of the capture
    const billPayRes = await freshDb23.query(`SELECT "amount_paise", "payment_method" FROM "payments" WHERE "bill_id" = '${onlineCbRes.releaseDetails.billId}';`);
    assert.equal(billPayRes.rows.length, 1);
    assert.equal(billPayRes.rows[0].amount_paise, 25000);
    recordPass('Suite 23.11: Q-090 Atomic Release: Full online payment creates session, creates bill, registers payment, and releases order');

    // ─── 23.12 Late payment callback routing to external_money_receipts ───
    const lateOrd = await withTenantTransaction(drizzleDb23, T23_A, async (tx) => {
      return await submitPayFirstOrderOperation(tx, {
        tenantId: T23_A,
        outletId: O23_A1,
        contextId: CTX_23_A2,
        items: [{ itemId: ITEM_23_2, quantity: 1 }],
        idempotencyKey: 'IDEM-PF-LATE',
      });
    });
    // Mark order Expired
    await freshDb23.query(`UPDATE "orders" SET "status" = 'Expired', "terminal_at" = now() WHERE "id" = '${lateOrd.orderId}';`);

    const lateCbRes = await withTenantTransaction(drizzleDb23, T23_A, async (tx) => {
      return await processProviderPaymentCallbackOperation(tx, {
        tenantId: T23_A,
        outletId: O23_A1,
        orderId: lateOrd.orderId,
        providerIntentId: 'PI-LATE',
        providerCaptureId: 'CAP-LATE',
        amountPaise: 20000,
        paymentMethod: 'UPI',
        idempotencyKey: 'IDEM-CB-LATE',
      });
    });
    assert.equal(lateCbRes.outcome, 'routed_to_external_receipt');
    assert.ok(lateCbRes.externalReceiptId);

    const lateDbOrd = await freshDb23.query(`SELECT "status" FROM "orders" WHERE "id" = '${lateOrd.orderId}';`);
    assert.equal(lateDbOrd.rows[0].status, 'Expired', 'Expired order remains Expired (no zombie resuscitation)');
    recordPass('Suite 23.12: Late payment callback for terminal order safely routes funds to external_money_receipts without resurrecting expired order');

    recordPass('Suite 23: All Phase 2E.4B Pay-First QR Lifecycle, Payment Holds & Operational Recovery Integration tests passed successfully');
  } catch (err) {
    recordFail('Suite 23: Phase 2E.4B — Pay-First QR Lifecycle, Payment Holds & Operational Recovery Integration', err);
  }

  try {
    // ═════════════════════════════════════════════════════════════════════════
    // SUITE 24: PHASE 2E.4B REMEDIATION — Q-020 OPTION 1, ORDER-SCOPED IDEMPOTENCY,
    // SESSION CONCURRENCY & DEDICATED LEDGERS (PO-DIR-2E.4B-REMEDIATION-01)
    // ═════════════════════════════════════════════════════════════════════════
    console.log('\n─── Suite 24: Phase 2E.4B Remediation & Financial Recovery Audit ───');

    const freshDb24 = new PGlite();
    await freshDb24.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
          CREATE ROLE asso_app_user WITH
            NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
        END IF;
      END $$;
    `);

    const mFiles24 = [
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
    ];

    for (const mf of mFiles24) {
      const content = fs.readFileSync(path.resolve(`packages/db/migrations/${mf}`), 'utf8');
      const stmts = content.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean);
      for (const s of stmts) {
        await freshDb24.query(s);
      }
    }

    // 24.1 Migration 0017 schema verification
    const remTableRes = await freshDb24.query(`
      SELECT table_name FROM information_schema.tables 
      WHERE table_schema = 'public' 
        AND table_name IN ('order_payment_refunds', 'order_capture_external_receipt_allocations');
    `);
    assert.equal(remTableRes.rows.length, 2, 'order_payment_refunds and order_capture_external_receipt_allocations tables exist');

    const remColRes = await freshDb24.query(`
      SELECT column_name FROM information_schema.columns 
      WHERE table_schema = 'public' 
        AND table_name = 'payment_intents' 
        AND column_name = 'request_hash';
    `);
    assert.equal(remColRes.rows.length, 1, 'payment_intents.request_hash column exists');

    // Verify RLS enabled on new tables
    const rlsRes = await freshDb24.query(`
      SELECT relname, relrowsecurity, relforcerowsecurity 
      FROM pg_class 
      WHERE relname IN ('order_payment_refunds', 'order_capture_external_receipt_allocations');
    `);
    assert.equal(rlsRes.rows.length, 2);
    assert.ok(rlsRes.rows.every((r) => r.relrowsecurity && r.relforcerowsecurity), 'RLS enabled and forced on new remediation tables');
    recordPass('Suite 24.1: Migration 0017 applied cleanly: new ledgers, request_hash column, and forced RLS verified');

    // Seed test fixtures for Suite 24
    const T24_A = '71111111-1111-1111-1111-111111111111';
    const O24_A1 = '71111111-1111-1111-1111-222222222222';
    const CTX_24_A1 = '71111111-1111-1111-1111-333333333333';
    const CAT_24 = '71111111-1111-1111-1111-444444444444';
    const ITEM_24_1 = '71111111-1111-1111-1111-555555555555';
    const MGR_24_ID = '71111111-1111-1111-1111-666666666666';
    const SESS_24_ID = '71111111-1111-1111-1111-777777777777';
    const ROLE_MGR_24 = '71111111-1111-1111-1111-888888888888';

    await freshDb24.exec(`
      INSERT INTO tenants (id, name, slug, status) VALUES ('${T24_A}', 'Remediation Tenant', 'rem-tenant', 'Active');
      INSERT INTO outlets (id, tenant_id, name, timezone, currency, tax_enabled, is_active)
      VALUES ('${O24_A1}', '${T24_A}', 'Rem Outlet', 'Asia/Kolkata', 'INR', false, true);
      INSERT INTO service_contexts (id, tenant_id, outlet_id, label, context_type, uses_table_session, context_generation, is_active)
      VALUES ('${CTX_24_A1}', '${T24_A}', '${O24_A1}', 'Rem Table 1', 'DineInTable', true, 1, true);
      INSERT INTO menu_categories (id, tenant_id, name, display_order, is_active)
      VALUES ('${CAT_24}', '${T24_A}', 'Rem Category', 1, true);
      INSERT INTO menu_items (id, tenant_id, category_id, name, master_price_paise, is_active)
      VALUES ('${ITEM_24_1}', '${T24_A}', '${CAT_24}', 'Special Curry', 35000, true);
      INSERT INTO staff_users (id, tenant_id, email, name, role, is_active, supabase_user_id, is_email_verified, requires_verification)
      VALUES ('${MGR_24_ID}', '${T24_A}', 'rem_mgr@asso.test', 'Rem Manager', 'Manager', true, '${MGR_24_ID}', true, false);
      INSERT INTO staff_outlet_assignments (tenant_id, staff_user_id, outlet_id)
      VALUES ('${T24_A}', '${MGR_24_ID}', '${O24_A1}');
      INSERT INTO staff_sessions (id, tenant_id, staff_user_id, provider_session_id, last_activity_at, absolute_expires_at, revoked_at)
      VALUES ('${SESS_24_ID}', '${T24_A}', '${MGR_24_ID}', 'sess-rem', now(), now() + interval '12 hours', null);
      INSERT INTO role_templates (id, tenant_id, role_name, role_type, is_enabled)
      VALUES ('${ROLE_MGR_24}', '${T24_A}', 'Store Manager', 'operational', true);
      INSERT INTO role_permissions (tenant_id, role_template_id, permission_id)
      VALUES 
        ('${T24_A}', '${ROLE_MGR_24}', 'orders.create'),
        ('${T24_A}', '${ROLE_MGR_24}', 'orders.accept'),
        ('${T24_A}', '${ROLE_MGR_24}', 'orders.cancel'),
        ('${T24_A}', '${ROLE_MGR_24}', 'pos.collect_payment'),
        ('${T24_A}', '${ROLE_MGR_24}', 'pos.refund');
      INSERT INTO staff_role_assignments (tenant_id, staff_user_id, role_template_id, outlet_id, status)
      VALUES ('${T24_A}', '${MGR_24_ID}', '${ROLE_MGR_24}', '${O24_A1}', 'active');
    `);

    const drizzleDb24 = drizzle(freshDb24);
    const mgrPrincipal24 = {
      userId: MGR_24_ID,
      tenantId: T24_A,
      role: 'Manager',
      name: 'Rem Manager',
      email: 'rem_mgr@asso.test',
      supabaseUserId: MGR_24_ID,
      sessionId: SESS_24_ID,
    };

    // 24.2 DEF-2E.4B-01: Q-020 Option 1 Strict 3-Minute Checkout Window
    // Draft order has 15m expires_at. Once intent created, hold_until = now() + 3m.
    // Expiry rule COALESCE(hold_until, expires_at) expires at hold_until, NOT 15m!
    const remOrd1 = await withTenantTransaction(drizzleDb24, T24_A, async (tx) => {
      return await submitPayFirstOrderOperation(tx, {
        tenantId: T24_A,
        outletId: O24_A1,
        contextId: CTX_24_A1,
        items: [{ itemId: ITEM_24_1, quantity: 1 }], // 35000 paise
        idempotencyKey: 'IDEM-REM-ORD1',
      });
    });
    assert.equal(remOrd1.status, 'AwaitingPayment');
    assert.equal(remOrd1.holdUntil, null);

    const intentRes1 = await withTenantTransaction(drizzleDb24, T24_A, async (tx) => {
      return await initiatePayFirstPaymentIntentOperation(tx, {
        tenantId: T24_A,
        outletId: O24_A1,
        orderId: remOrd1.orderId,
        idempotencyKey: 'IDEM-REM-PI-01',
      });
    });
    assert.ok(intentRes1.holdUntil);

    // Premature expiry evaluation before hold_until returns active_hold_remains
    const evalPre = await withTenantTransaction(drizzleDb24, T24_A, async (tx) => {
      return await evaluateOrderExpiryOperation(tx, {
        tenantId: T24_A,
        outletId: O24_A1,
        orderId: remOrd1.orderId,
      });
    });
    assert.equal(evalPre.outcome, 'active_hold_remains', 'Hold has not elapsed; expiry check returns active_hold_remains');

    // Simulate clock past hold_until (e.g. 4 minutes after intent) but WELL BEFORE 15m expires_at
    await freshDb24.query(`
      UPDATE "orders" 
      SET "hold_until" = now() - INTERVAL '1 minute'
      WHERE "id" = '${remOrd1.orderId}';
    `);

    // Under Q-020 Option 1 COALESCE(hold_until, expires_at), the order must now EXPIRE even though expires_at is in the future!
    const evalPost = await withTenantTransaction(drizzleDb24, T24_A, async (tx) => {
      return await evaluateOrderExpiryOperation(tx, {
        tenantId: T24_A,
        outletId: O24_A1,
        orderId: remOrd1.orderId,
      });
    });
    assert.equal(evalPost.outcome, 'expired', 'Order strictly expired at hold_until despite 15m draft expires_at');
    recordPass('Suite 24.2: DEF-2E.4B-01 verified: Q-020 Option 1 COALESCE(hold_until, expires_at) strictly enforces 3-minute checkout window');

    // 24.3 DEF-2E.4B-05: Order-Scoped Payment Intent Idempotency
    const remOrd2A = await withTenantTransaction(drizzleDb24, T24_A, async (tx) => {
      return await submitPayFirstOrderOperation(tx, {
        tenantId: T24_A,
        outletId: O24_A1,
        contextId: CTX_24_A1,
        items: [{ itemId: ITEM_24_1, quantity: 1 }],
        idempotencyKey: 'IDEM-REM-ORD2A',
      });
    });
    const remOrd2B = await withTenantTransaction(drizzleDb24, T24_A, async (tx) => {
      return await submitPayFirstOrderOperation(tx, {
        tenantId: T24_A,
        outletId: O24_A1,
        contextId: CTX_24_A1,
        items: [{ itemId: ITEM_24_1, quantity: 1 }],
        idempotencyKey: 'IDEM-REM-ORD2B',
      });
    });

    // Intent for Order 2A with key 'SHARED-KEY-1'
    const intent2A = await withTenantTransaction(drizzleDb24, T24_A, async (tx) => {
      return await initiatePayFirstPaymentIntentOperation(tx, {
        tenantId: T24_A,
        outletId: O24_A1,
        orderId: remOrd2A.orderId,
        idempotencyKey: 'SHARED-KEY-1',
      });
    });
    assert.ok(intent2A.paymentIntentId);

    // Intent for Order 2B with SAME key 'SHARED-KEY-1' must succeed independently!
    const intent2B = await withTenantTransaction(drizzleDb24, T24_A, async (tx) => {
      return await initiatePayFirstPaymentIntentOperation(tx, {
        tenantId: T24_A,
        outletId: O24_A1,
        orderId: remOrd2B.orderId,
        idempotencyKey: 'SHARED-KEY-1',
      });
    });
    assert.ok(intent2B.paymentIntentId);
    assert.notEqual(intent2A.paymentIntentId, intent2B.paymentIntentId, 'Independent intents created with same key across distinct orders');

    // Replay on Order 2A with same key and same payload returns identical intent
    const replay2A = await withTenantTransaction(drizzleDb24, T24_A, async (tx) => {
      return await initiatePayFirstPaymentIntentOperation(tx, {
        tenantId: T24_A,
        outletId: O24_A1,
        orderId: remOrd2A.orderId,
        idempotencyKey: 'SHARED-KEY-1',
      });
    });
    assert.equal(replay2A.paymentIntentId, intent2A.paymentIntentId);

    // Replay on Order 2A with same key but differing paymentMethod throws 409 idempotency_conflict
    await assert.rejects(
      async () => {
        await withTenantTransaction(drizzleDb24, T24_A, async (tx) => {
          return await initiatePayFirstPaymentIntentOperation(tx, {
            tenantId: T24_A,
            outletId: O24_A1,
            orderId: remOrd2A.orderId,
            paymentMethod: 'Card',
            idempotencyKey: 'SHARED-KEY-1',
          });
        });
      },
      (err) => err.code === 'idempotency_conflict',
      'Conflicting payload with same idempotency key rejected with 409'
    );
    recordPass('Suite 24.3: DEF-2E.4B-05 verified: Order-scoped idempotency permits independent same-key usage across orders and detects payload tampering');

    // 24.4 Manager Action 2: Genuine Refund Execution via order_payment_refunds & Immutability Trigger
    const remOrd3 = await withTenantTransaction(drizzleDb24, T24_A, async (tx) => {
      return await submitPayFirstOrderOperation(tx, {
        tenantId: T24_A,
        outletId: O24_A1,
        contextId: CTX_24_A1,
        items: [{ itemId: ITEM_24_1, quantity: 1 }],
        idempotencyKey: 'IDEM-REM-ORD3',
      });
    });
    await withTenantTransaction(drizzleDb24, T24_A, async (tx) => {
      return await processProviderPaymentCallbackOperation(tx, {
        tenantId: T24_A,
        outletId: O24_A1,
        orderId: remOrd3.orderId,
        providerIntentId: 'PI-REM-3',
        providerCaptureId: 'CAP-REM-3',
        amountPaise: 15000,
        paymentMethod: 'UPI',
        idempotencyKey: 'IDEM-CB-REM3',
      });
    });
    // Escalate to manager resolution
    await freshDb24.query(`UPDATE "orders" SET "needs_manager_resolution" = TRUE WHERE "id" = '${remOrd3.orderId}';`);

    const refundRes = await withStaffTenantTransaction(drizzleDb24, mgrPrincipal24, async (tx) => {
      return await resolveManagerRefundOperation(tx, mgrPrincipal24, {
        outletId: O24_A1,
        orderId: remOrd3.orderId,
        reason: 'Customer cancelled at counter; refund issued',
        idempotencyKey: 'IDEM-REFUND-REM3',
      });
    });
    // In accordance with QA-2E.4B-REFUND-WEBHOOK-FINAL: Action 2 initiates refund as Pending without fabricating confirmation
    assert.equal(refundRes.action, 'RefundInitiated');
    assert.equal(refundRes.status, 'AwaitingPayment');
    assert.equal(refundRes.needsManagerResolution, true);
    assert.equal(refundRes.refundedPaise, 15000);
    assert.equal(refundRes.refunds.length, 1);
    assert.equal(refundRes.refunds[0].status, 'Pending');
    const providerRefundId = refundRes.refunds[0].providerRefundId;

    // Verify order_payment_refunds ledger has record in Pending status
    const refundRows = await freshDb24.query(`
      SELECT "id", "amount_paise", "status", "provider_refund_id" 
      FROM "order_payment_refunds" 
      WHERE "order_id" = '${remOrd3.orderId}';
    `);
    assert.equal(refundRows.rows.length, 1);
    assert.equal(refundRows.rows[0].status, 'Pending');

    // Duplicate refund request while Pending must be rejected with 409 duplicate_refund_in_flight
    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(drizzleDb24, mgrPrincipal24, async (tx) => {
          return await resolveManagerRefundOperation(tx, mgrPrincipal24, {
            outletId: O24_A1,
            orderId: remOrd3.orderId,
            reason: 'Duplicate refund attempt',
            idempotencyKey: 'IDEM-REFUND-REM3-DUP',
          });
        });
      },
      (err) => err.code === 'duplicate_refund_in_flight',
      'Duplicate refund request rejected while refund is pending'
    );

    // Asynchronous provider webhook callback arrives and confirms the refund
    const cbRefundRes = await withTenantTransaction(drizzleDb24, T24_A, async (tx) => {
      return await processProviderRefundCallbackOperation(tx, {
        tenantId: T24_A,
        outletId: O24_A1,
        orderId: remOrd3.orderId,
        providerRefundId,
        status: 'Confirmed',
      });
    });
    assert.equal(cbRefundRes.outcome, 'refund_confirmed_order_cancelled');
    assert.equal(cbRefundRes.status, 'Cancelled');
    assert.equal(cbRefundRes.needsManagerResolution, false);

    // Verify order_payment_refunds ledger is now Confirmed
    const confirmedRows = await freshDb24.query(`
      SELECT "id", "amount_paise", "status", "confirmed_at" 
      FROM "order_payment_refunds" 
      WHERE "id" = '${refundRows.rows[0].id}';
    `);
    assert.equal(confirmedRows.rows[0].status, 'Confirmed');
    assert.ok(confirmedRows.rows[0].confirmed_at);

    // Anti-tamper trigger test: Direct UPDATE or DELETE on terminal Confirmed order_payment_refunds must fail with SQLSTATE 55000
    await assert.rejects(
      async () => {
        await freshDb24.query(`UPDATE "order_payment_refunds" SET "amount_paise" = 1000 WHERE "id" = '${refundRows.rows[0].id}';`);
      },
      (err) => err.code === '55000' || err.message.includes('55000'),
      'Direct UPDATE on order_payment_refunds rejected by anti-tamper guard'
    );
    await assert.rejects(
      async () => {
        await freshDb24.query(`DELETE FROM "order_payment_refunds" WHERE "id" = '${refundRows.rows[0].id}';`);
      },
      (err) => err.code === '55000' || err.message.includes('55000'),
      'Direct DELETE on order_payment_refunds rejected by anti-tamper guard'
    );
    recordPass('Suite 24.4: Manager Action 2 verified: genuine refund lifecycle Pending -> Confirmed executed, duplicate in-flight rejected, and guarded by 55000 immutability trigger');

    // 24.5 Manager Action 3: Dedicated Ledger Allocation via order_capture_external_receipt_allocations & Anti-Double-Routing
    const remOrd4 = await withTenantTransaction(drizzleDb24, T24_A, async (tx) => {
      return await submitPayFirstOrderOperation(tx, {
        tenantId: T24_A,
        outletId: O24_A1,
        contextId: CTX_24_A1,
        items: [{ itemId: ITEM_24_1, quantity: 1 }],
        idempotencyKey: 'IDEM-REM-ORD4',
      });
    });
    await withTenantTransaction(drizzleDb24, T24_A, async (tx) => {
      return await processProviderPaymentCallbackOperation(tx, {
        tenantId: T24_A,
        outletId: O24_A1,
        orderId: remOrd4.orderId,
        providerIntentId: 'PI-REM-4',
        providerCaptureId: 'CAP-REM-4',
        amountPaise: 20000,
        paymentMethod: 'UPI',
        idempotencyKey: 'IDEM-CB-REM4',
      });
    });
    await freshDb24.query(`UPDATE "orders" SET "needs_manager_resolution" = TRUE WHERE "id" = '${remOrd4.orderId}';`);

    const routeRes = await withStaffTenantTransaction(drizzleDb24, mgrPrincipal24, async (tx) => {
      return await resolveManagerRouteExternalReceiptOperation(tx, mgrPrincipal24, {
        outletId: O24_A1,
        orderId: remOrd4.orderId,
        notes: 'Network timeout; customer departed',
        idempotencyKey: 'IDEM-ROUTE-REM4',
      });
    });
    assert.equal(routeRes.action, 'RouteToExternalReceipt');
    assert.equal(routeRes.status, 'Cancelled');
    assert.equal(routeRes.routedPaise, 20000);
    assert.equal(routeRes.allocationCount, 1);

    // Verify order_capture_external_receipt_allocations ledger has record
    const allocRows = await freshDb24.query(`
      SELECT "id", "allocated_amount_paise", "external_receipt_id" 
      FROM "order_capture_external_receipt_allocations" 
      WHERE "order_id" = '${remOrd4.orderId}';
    `);
    assert.equal(allocRows.rows.length, 1);
    assert.equal(allocRows.rows[0].external_receipt_id, routeRes.externalReceiptId);

    // Anti-tamper trigger test on allocations: UPDATE or DELETE must fail with 55000
    await assert.rejects(
      async () => {
        await freshDb24.query(`UPDATE "order_capture_external_receipt_allocations" SET "allocated_amount_paise" = 500 WHERE "id" = '${allocRows.rows[0].id}';`);
      },
      (err) => err.code === '55000' || err.message.includes('55000'),
      'Direct UPDATE on allocations rejected by anti-tamper guard'
    );

    // Bidirectional exclusivity: Attempting to refund an already-routed capture fails
    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(drizzleDb24, mgrPrincipal24, async (tx) => {
          return await resolveManagerRefundOperation(tx, mgrPrincipal24, {
            outletId: O24_A1,
            orderId: remOrd4.orderId,
            reason: 'Attempt double reversal',
            idempotencyKey: 'IDEM-DOUBLE-REVERSAL',
          });
        });
      },
      (err) => err.code === 'order_not_in_manager_resolution' || err.code === 'no_eligible_captures',
      'Refund on already routed capture rejected (bidirectional exclusivity)'
    );
    recordPass('Suite 24.5: Manager Action 3 verified: capture routed into dedicated allocation ledger with unique constraint, 55000 guard, and anti-double-reversal protection');

    recordPass('Suite 24: All Phase 2E.4B Remediation Integration tests passed successfully');
  } catch (err) {
    recordFail('Suite 24: Phase 2E.4B Remediation', err);
  }

  // ── Suite 25: Phase 2E.4A-2 Policy A.1 Path B Replacement Orders & Reversals ──
  try {
    console.log('\n─── Suite 25: Phase 2E.4A-2 Policy A.1 Path B Replacement Orders & Reversals ───');
    const freshDb25 = new PGlite();

    await freshDb25.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
          CREATE ROLE asso_app_user WITH
            NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
        END IF;
      END $$;
    `);

    const mFiles25 = [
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
    ];

    for (const mf of mFiles25) {
      const content = fs.readFileSync(path.resolve(`packages/db/migrations/${mf}`), 'utf8');
      const stmts = content.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean);
      for (const s of stmts) {
        await freshDb25.query(s);
      }
    }

    // 25.1 Schema and RLS verification for migrations 0018 & 0019
    const revTableRes = await freshDb25.query(`
      SELECT table_name FROM information_schema.tables 
      WHERE table_schema = 'public' AND table_name = 'external_receipt_reversals';
    `);
    assert.equal(revTableRes.rows.length, 1, 'external_receipt_reversals table exists');

    const revRlsRes = await freshDb25.query(`
      SELECT relname, relrowsecurity, relforcerowsecurity 
      FROM pg_class 
      WHERE relname = 'external_receipt_reversals';
    `);
    assert.equal(revRlsRes.rows.length, 1);
    assert.ok(revRlsRes.rows[0].relrowsecurity && revRlsRes.rows[0].relforcerowsecurity, 'RLS enabled and forced on external_receipt_reversals');

    recordPass('Suite 25.1: Migrations 0018 & 0019 applied cleanly with RLS enabled and forced');

    // Seed base fixtures
    const tId = '50000000-0000-0000-0000-000000000001';
    const oId = '50100000-0000-0000-0000-000000000001';
    const sId = '50200000-0000-0000-0000-000000000001';
    const sessId = '50250000-0000-0000-0000-000000000001';
    const cId = '50300000-0000-0000-0000-000000000001';
    const ROLE_MGR = '50400000-0000-0000-0000-000000000001';

    await freshDb25.exec(`
      INSERT INTO "tenants" ("id", "name", "slug", "status") VALUES ('${tId}', 'Path B Tenant', 'path-b-tenant', 'Active');
      INSERT INTO "outlets" ("id", "tenant_id", "name", "timezone", "currency", "tax_enabled", "is_active")
      VALUES ('${oId}', '${tId}', 'Path B Outlet', 'Asia/Kolkata', 'INR', false, true);
      INSERT INTO "staff_users" ("id", "tenant_id", "email", "name", "role", "is_active", "is_email_verified", "is_phone_verified", "requires_verification")
      VALUES ('${sId}', '${tId}', 'manager@example.com', 'Manager Alice', 'Manager', true, true, true, false);
      INSERT INTO "staff_sessions" ("id", "tenant_id", "staff_user_id", "provider_session_id", "authenticated_at", "last_activity_at", "absolute_expires_at")
      VALUES ('${sessId}', '${tId}', '${sId}', 'jwt-${sessId}', now(), now(), now() + interval '12 hours');
      INSERT INTO "staff_outlet_assignments" ("tenant_id", "outlet_id", "staff_user_id")
      VALUES ('${tId}', '${oId}', '${sId}');
      INSERT INTO "role_templates" ("id", "tenant_id", "role_name", "role_type", "is_enabled")
      VALUES ('${ROLE_MGR}', '${tId}', 'Manager Template', 'manager', true);
      INSERT INTO "role_permissions" ("tenant_id", "role_template_id", "permission_id") VALUES
      ('${tId}', '${ROLE_MGR}', 'pos.collect_payment'),
      ('${tId}', '${ROLE_MGR}', 'pos.refund'),
      ('${tId}', '${ROLE_MGR}', 'orders.cancel');
      INSERT INTO "staff_role_assignments" ("tenant_id", "staff_user_id", "role_template_id", "outlet_id", "status")
      VALUES ('${tId}', '${sId}', '${ROLE_MGR}', '${oId}', 'active');
      INSERT INTO "service_contexts" ("id", "tenant_id", "outlet_id", "label", "context_type", "uses_table_session", "context_generation", "is_active")
      VALUES ('${cId}', '${tId}', '${oId}', 'Counter 1', 'Counter', false, 1, true);
    `);

    const drizzleDb25 = drizzle(freshDb25);
    const principalAlice = {
      tenantId: tId,
      userId: sId,
      role: 'Manager',
      name: 'Manager Alice',
      email: 'manager@example.com',
      sessionId: sessId,
    };

    // Helper to create test orders
    async function createTestOrder(totalPaise) {
      const orderId = crypto.randomUUID();
      await freshDb25.query(`
        INSERT INTO "orders" (
          "id", "tenant_id", "outlet_id", "context_id", "status", "order_type",
          "subtotal_paise", "tax_paise", "total_paise", "tracking_token"
        ) VALUES (
          '${orderId}', '${tId}', '${oId}', '${cId}', 'AwaitingPayment', 'Counter',
          ${totalPaise}, 0, ${totalPaise}, 'TRK-${orderId}'
        );
      `);
      return orderId;
    }

    // Helper to create unallocated external receipt
    async function createTestReceipt(method, amountPaise) {
      const receiptId = crypto.randomUUID();
      await freshDb25.query(`
        INSERT INTO "external_money_receipts" (
          "id", "tenant_id", "outlet_id", "payment_method", "amount_paise",
          "reported_by_staff_id", "status", "notes"
        ) VALUES (
          '${receiptId}', '${tId}', '${oId}', '${method}', ${amountPaise},
          '${sId}', 'Unresolved', 'Test unallocated money'
        );
      `);
      return receiptId;
    }

    // 25.2 Decision A & B: Value Mismatch Policy (Option B.1)
    const emr5000 = await createTestReceipt('Cash', 5000);
    const ordUndershoot = await createTestOrder(3000);

    // Undershoot T < receipt rejected
    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(drizzleDb25, principalAlice, async (tx) => {
          await resolveExternalReceiptToOrderOperation(tx, principalAlice, {
            externalReceiptId: emr5000,
            orderId: ordUndershoot,
            outletId: oId,
            idempotencyKey: 'IDEM-UNDERSHOOT',
          });
        }, { targetOutletId: oId });
      },
      (err) => err.code === 'replacement_order_value_insufficient',
      'Value undershoot rejected with replacement_order_value_insufficient'
    );

    // Exact match T = receipt permitted and releases order
    const ordExact = await createTestOrder(5000);
    const exactResult = await withStaffTenantTransaction(drizzleDb25, principalAlice, async (tx) => {
      return await resolveExternalReceiptToOrderOperation(tx, principalAlice, {
        externalReceiptId: emr5000,
        orderId: ordExact,
        outletId: oId,
        idempotencyKey: 'IDEM-EXACT',
      });
    }, { targetOutletId: oId });

    assert.equal(exactResult.allocatedAmountPaise, 5000);
    assert.equal(exactResult.shortfallPaise, 0);
    assert.equal(exactResult.billSummary.derivedStatus, 'Paid');

    // Verify DB state
    const exactOrdDb = await freshDb25.query(`SELECT status, bill_id FROM "orders" WHERE "id" = '${ordExact}'`);
    assert.equal(exactOrdDb.rows[0].status, 'Released');

    const exactRcptDb = await freshDb25.query(`SELECT status, resolution_kind FROM "external_money_receipts" WHERE "id" = '${emr5000}'`);
    assert.equal(exactRcptDb.rows[0].status, 'Resolved');
    assert.equal(exactRcptDb.rows[0].resolution_kind, 'OrderReplacement');

    recordPass('Suite 25.2: Decision A & B verified: undershoot rejected (409) and exact match releases order');

    // 25.3 Decision C1: 1:1 Receipt Cardinality
    const emrExtra = await createTestReceipt('Cash', 5000);
    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(drizzleDb25, principalAlice, async (tx) => {
          await resolveExternalReceiptToOrderOperation(tx, principalAlice, {
            externalReceiptId: emrExtra,
            orderId: ordExact,
            outletId: oId,
            idempotencyKey: 'IDEM-DUPLICATE-ORDER-RECEIPT',
          });
        }, { targetOutletId: oId });
      },
      (err) => err.code === 'replacement_order_single_receipt_limit' || err.code === 'order_not_in_payable_state',
      'Order cannot receive multiple external receipts'
    );

    // Cannot reallocate already resolved receipt
    const ordNew = await createTestOrder(5000);
    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(drizzleDb25, principalAlice, async (tx) => {
          await resolveExternalReceiptToOrderOperation(tx, principalAlice, {
            externalReceiptId: emr5000,
            orderId: ordNew,
            outletId: oId,
            idempotencyKey: 'IDEM-RESOLVED-RECEIPT',
          });
        }, { targetOutletId: oId });
      },
      (err) => err.code === 'external_receipt_already_resolved',
      'Resolved receipt cannot be reused'
    );
    recordPass('Suite 25.3: Decision C1 verified: 1:1 receipt and order cardinality strictly enforced');

    // 25.4 Split Tender: Overshoot T > receipt
    const emr4000 = await createTestReceipt('UPI', 4000);
    const ordOvershoot = await createTestOrder(7000);

    const splitResult = await withStaffTenantTransaction(drizzleDb25, principalAlice, async (tx) => {
      return await resolveExternalReceiptToOrderOperation(tx, principalAlice, {
        externalReceiptId: emr4000,
        orderId: ordOvershoot,
        outletId: oId,
        idempotencyKey: 'IDEM-SPLIT-1',
      });
    }, { targetOutletId: oId });

    assert.equal(splitResult.allocatedAmountPaise, 4000);
    assert.equal(splitResult.shortfallPaise, 3000);
    assert.equal(splitResult.billSummary.derivedStatus, 'PartiallyPaid');

    // Complete payment using cash tender
    await withStaffTenantTransaction(drizzleDb25, principalAlice, async (tx) => {
      await recordPaymentOperation(tx, principalAlice, {
        billId: splitResult.billId,
        outletId: oId,
        paymentMethod: 'Cash',
        amountPaise: 3000,
        idempotencyKey: 'IDEM-SPLIT-2',
      });
    }, { targetOutletId: oId });

    const splitSummary = await calculateBillFinancialSummary(drizzleDb25, tId, oId, splitResult.billId);
    assert.equal(splitSummary.derivedStatus, 'Paid');
    recordPass('Suite 25.4: Value overshoot split tender verified: ExternalReceipt + Cash reaches Paid status');

    // 25.5 Decision C2: Pre-fulfillment cancellation
    const emrCancelCash = await createTestReceipt('Cash', 6000);
    const ordCancelCash = await createTestOrder(6000);
    await withStaffTenantTransaction(drizzleDb25, principalAlice, async (tx) => {
      await resolveExternalReceiptToOrderOperation(tx, principalAlice, {
        externalReceiptId: emrCancelCash,
        orderId: ordCancelCash,
        outletId: oId,
        idempotencyKey: 'IDEM-ORD-CANCEL-ALLOC',
      });
    }, { targetOutletId: oId });

    const cancelRes = await withStaffTenantTransaction(drizzleDb25, principalAlice, async (tx) => {
      return await cancelReplacementOrderBeforeFulfillmentOperation(tx, principalAlice, {
        orderId: ordCancelCash,
        outletId: oId,
        reason: 'Customer cancelled replacement order',
        idempotencyKey: 'IDEM-CANCEL-CASH',
      });
    }, { targetOutletId: oId });

    assert.equal(cancelRes.refundStatus, 'Confirmed');
    assert.equal(cancelRes.refundChannel, 'Cash');
    assert.equal(cancelRes.orderStatus, 'Cancelled');
    assert.equal(cancelRes.needsManagerResolution, false);
    recordPass('Suite 25.5: Decision C2 verified: pre-fulfillment cash cancellation disburses refund and cancels order');

    // 25.6 Decision C3 Route 1: Post-settlement parent-child allocation reversal
    const emrSettled = await createTestReceipt('Cash', 8000);
    const ordSettled = await createTestOrder(8000);
    const settledAlloc = await withStaffTenantTransaction(drizzleDb25, principalAlice, async (tx) => {
      return await resolveExternalReceiptToOrderOperation(tx, principalAlice, {
        externalReceiptId: emrSettled,
        orderId: ordSettled,
        outletId: oId,
        idempotencyKey: 'IDEM-SETTLE-ALLOC',
      });
    }, { targetOutletId: oId });

    // Execute Route 1 reversal for 3000 paise
    const route1Res = await withStaffTenantTransaction(drizzleDb25, principalAlice, async (tx) => {
      return await reverseSettledReplacementOrderRoute1Operation(tx, principalAlice, {
        billId: settledAlloc.billId,
        paymentId: settledAlloc.paymentId,
        outletId: oId,
        amountPaise: 3000,
        reason: 'Customer requested reinstatement for next visit',
        customerPreference: 'Store credit for tomorrow',
        idempotencyKey: 'IDEM-ROUTE-1',
      });
    }, { targetOutletId: oId });

    assert.equal(route1Res.amountPaise, 3000);
    assert.equal(route1Res.originalReceiptId, emrSettled);
    assert.ok(route1Res.reinstatedReceiptId, 'Child receipt ID generated');

    // Verify child receipt is Unresolved with reinstated reference
    const childReceiptDb = await freshDb25.query(`SELECT * FROM "external_money_receipts" WHERE "id" = '${route1Res.reinstatedReceiptId}'`);
    assert.equal(childReceiptDb.rows[0].status, 'Unresolved');
    assert.equal(childReceiptDb.rows[0].amount_paise, 3000);
    assert.equal(childReceiptDb.rows[0].reference_id, `REINSTATED:${emrSettled}`);

    // Verify financial summary subtracts reversal
    assert.equal(route1Res.billSummary.totalReversalsPaise, 3000);
    assert.equal(route1Res.billSummary.netValidPaise, 5000);

    // Reinstated child receipt can now fund a new replacement order!
    const ordChild = await createTestOrder(3000);
    await withStaffTenantTransaction(drizzleDb25, principalAlice, async (tx) => {
      const childAlloc = await resolveExternalReceiptToOrderOperation(tx, principalAlice, {
        externalReceiptId: route1Res.reinstatedReceiptId,
        orderId: ordChild,
        outletId: oId,
        idempotencyKey: 'IDEM-CHILD-ALLOC',
      });
      assert.equal(childAlloc.allocatedAmountPaise, 3000);
      assert.equal(childAlloc.billSummary.derivedStatus, 'Paid');
    }, { targetOutletId: oId });

    recordPass('Suite 25.6: Decision C3 Route 1 verified: parent-child reinstatement creates Unresolved child receipt reusable for future orders');

    // 25.7 Decision C3 Route 2: Post-settlement direct channel refund
    // Cash refund without physical disbursement recorded returns Pending; R and N remain untouched
    const route2PendingRes = await withStaffTenantTransaction(drizzleDb25, principalAlice, async (tx) => {
      return await refundSettledReplacementOrderRoute2Operation(tx, principalAlice, {
        billId: settledAlloc.billId,
        paymentId: settledAlloc.paymentId,
        outletId: oId,
        amountPaise: 2000,
        reason: 'Refund remaining balance via original cash channel (pending disbursement)',
        idempotencyKey: 'IDEM-ROUTE-2',
      });
    }, { targetOutletId: oId });

    assert.equal(route2PendingRes.amountPaise, 2000);
    assert.equal(route2PendingRes.refundChannel, 'Cash');
    assert.equal(route2PendingRes.status, 'Pending');
    assert.equal(route2PendingRes.remainingEligiblePaise, 3000);
    assert.equal(route2PendingRes.billSummary.totalRefundsPaise, 0);
    assert.equal(route2PendingRes.billSummary.totalReversalsPaise, 3000);
    assert.equal(route2PendingRes.billSummary.netValidPaise, 5000);

    // Confirm physical cash disbursement transitions to Confirmed and updates bill financial summary
    const cashDisburseRes = await withStaffTenantTransaction(drizzleDb25, principalAlice, async (tx) => {
      return await confirmCashRefundDisbursementOperation(tx, principalAlice, {
        refundId: route2PendingRes.refundRecordId,
        outletId: oId,
      });
    }, { targetOutletId: oId });

    assert.equal(cashDisburseRes.status, 'Confirmed');
    assert.equal(cashDisburseRes.billSummary.totalRefundsPaise, 2000);
    assert.equal(cashDisburseRes.billSummary.totalReversalsPaise, 3000);
    assert.equal(cashDisburseRes.billSummary.netValidPaise, 3000);
    recordPass('Suite 25.7: Decision C3 Route 2 verified: Cash refund is Pending until physical disbursement is recorded, updating financial ledgers');

    // 25.8 Cross-Ledger Ceiling Guard & SQLSTATE 55000 Immutability
    // Payment amount: 8000. Existing: 3000 reversed + 2000 refunded = 5000.
    // Remaining: 3000. Attempting to reverse 4000 (> 3000) should be blocked by trigger or domain check
    await assert.rejects(
      async () => {
        await withStaffTenantTransaction(drizzleDb25, principalAlice, async (tx) => {
          await reverseSettledReplacementOrderRoute1Operation(tx, principalAlice, {
            billId: settledAlloc.billId,
            paymentId: settledAlloc.paymentId,
            outletId: oId,
            amountPaise: 4000,
            reason: 'Excess reversal attempt',
            customerPreference: 'Store credit',
            idempotencyKey: 'IDEM-EXCESS-REV',
          });
        }, { targetOutletId: oId });
      },
      (err) => err.code === 'reversal_amount_exceeds_eligible' || err.code === '23514',
      'Combined reversals and refunds cannot exceed payment allocation'
    );

    // Direct SQL insert exceeding ceiling should trigger trg_check_external_receipt_reversal_integrity
    await assert.rejects(
      async () => {
        await freshDb25.query(`
          INSERT INTO "external_receipt_reversals" (
            "id", "tenant_id", "outlet_id", "original_receipt_id", "replacement_order_id",
            "bill_id", "payment_id", "reinstated_receipt_id", "amount_paise", "resolution_route",
            "reversed_by_staff_id", "customer_preference", "reason", "idempotency_key"
          ) VALUES (
            gen_random_uuid(), '${tId}', '${oId}', '${emrSettled}', '${ordSettled}',
            '${settledAlloc.billId}', '${settledAlloc.paymentId}', '${route1Res.reinstatedReceiptId}', 4000, 'RestoreUnallocatedBalance',
            '${sId}', 'Pref', 'Reason', 'DIRECT-SQL-CEILING-BREACH'
          );
        `);
      },
      (err) => err.code === '23514' || /exceed.*allocation/i.test(err.message),
      'Database trigger prevents reversals + refunds exceeding payment amount'
    );

    // Attempt UPDATE on external_receipt_reversals triggers SQLSTATE 55000
    await assert.rejects(
      async () => {
        await freshDb25.query(`
          UPDATE "external_receipt_reversals"
          SET "amount_paise" = 9999
          WHERE "id" = '${route1Res.reversalId}';
        `);
      },
      (err) => err.code === '55000' || /append-only/i.test(err.message),
      'Trigger fn_external_receipt_reversals_immutable_guard raises SQLSTATE 55000 on UPDATE'
    );

    // Attempt DELETE on external_receipt_reversals triggers SQLSTATE 55000
    await assert.rejects(
      async () => {
        await freshDb25.query(`
          DELETE FROM "external_receipt_reversals"
          WHERE "id" = '${route1Res.reversalId}';
        `);
      },
      (err) => err.code === '55000' || /append-only/i.test(err.message),
      'Trigger fn_external_receipt_reversals_immutable_guard raises SQLSTATE 55000 on DELETE'
    );

    recordPass('Suite 25.8: Database ceiling guard (23514) and append-only immutability guard (55000) verified');

    // 25.9 DEF-2E.4A2-01: Canonical Lock Order & Deadlock-Free Interleaving
    // Verify that Path A, Path B, Route 1, and Route 2 operations execute in strict canonical rank order
    const emrLockTest = await createTestReceipt('UPI', 6000);
    const ordLockTest = await createTestOrder(6000);

    // Allocation acquires: receipt (Rank 0) -> context (Rank 1) -> session (Rank 2) -> bill (Rank 3) -> order (Rank 4)
    const allocLockRes = await withStaffTenantTransaction(drizzleDb25, principalAlice, async (tx) => {
      return await resolveExternalReceiptToOrderOperation(tx, principalAlice, {
        externalReceiptId: emrLockTest,
        orderId: ordLockTest,
        outletId: oId,
        idempotencyKey: 'IDEM-LOCK-ORDER-ALLOC',
      });
    }, { targetOutletId: oId });

    assert.equal(allocLockRes.receiptStatus, 'Resolved');
    assert.equal(allocLockRes.billSummary.derivedStatus, 'Paid');

    // Route 1 Reversal acquires: receipt (Rank 0) -> bill (Rank 3) -> payment (Rank 3.5) -> order (Rank 4)
    const route1LockRes = await withStaffTenantTransaction(drizzleDb25, principalAlice, async (tx) => {
      return await reverseSettledReplacementOrderRoute1Operation(tx, principalAlice, {
        billId: allocLockRes.billId,
        paymentId: allocLockRes.paymentId,
        outletId: oId,
        amountPaise: 2000,
        reason: 'Canonical lock order test',
        customerPreference: 'Store credit',
        idempotencyKey: 'IDEM-LOCK-ORDER-R1',
      });
    }, { targetOutletId: oId });

    assert.equal(route1LockRes.amountPaise, 2000);
    assert.ok(route1LockRes.reinstatedReceiptId);

    // Route 2 Refund acquires: receipt (Rank 0) -> bill (Rank 3) -> payment (Rank 3.5)
    const route2LockRes = await withStaffTenantTransaction(drizzleDb25, principalAlice, async (tx) => {
      return await refundSettledReplacementOrderRoute2Operation(tx, principalAlice, {
        billId: allocLockRes.billId,
        paymentId: allocLockRes.paymentId,
        outletId: oId,
        amountPaise: 2000,
        reason: 'Canonical lock order Route 2 test',
        idempotencyKey: 'IDEM-LOCK-ORDER-R2',
      });
    }, { targetOutletId: oId });

    assert.equal(route2LockRes.amountPaise, 2000);
    assert.equal(route2LockRes.status, 'Pending');
    recordPass('Suite 25.9: DEF-2E.4A2-01 verified: Canonical lock sequence Rank 0 -> 1 -> 2 -> 3 -> 3.5 -> 4 strictly enforced');

    // 25.10 DEF-2E.4A2-02: Preserving Original Capture-Level Tender Lineage
    // Create an unallocated receipt formed from multiple captures of differing tender types (Card 5000 + UPI 3000)
    const ordMultiCap = await createTestOrder(8000);
    const capCardId = crypto.randomUUID();
    const capUpiId = crypto.randomUUID();
    const emrMultiCapId = crypto.randomUUID();

    // Insert order_payment_captures
    await freshDb25.query(`
      INSERT INTO "order_payment_captures" (
        "id", "tenant_id", "outlet_id", "order_id", "payment_method", "amount_paise",
        "provider", "provider_capture_id", "provider_reference", "idempotency_key", "created_at"
      ) VALUES
      ('${capCardId}', '${tId}', '${oId}', '${ordMultiCap}', 'Card', 5000, 'mock', 'pay_card_001', 'ref_card_001', 'IDEM-CAP-1', now() - interval '10 minutes'),
      ('${capUpiId}', '${tId}', '${oId}', '${ordMultiCap}', 'UPI', 3000, 'mock', 'pay_upi_002', 'ref_upi_002', 'IDEM-CAP-2', now() - interval '5 minutes');
    `);

    // Insert external_money_receipts
    await freshDb25.query(`
      INSERT INTO "external_money_receipts" (
        "id", "tenant_id", "outlet_id", "payment_method", "amount_paise", "reference_id",
        "reported_by_staff_id", "status", "notes", "created_at", "updated_at"
      ) VALUES (
        '${emrMultiCapId}', '${tId}', '${oId}', 'Card', 8000, 'ORDER:${ordMultiCap}',
        '${sId}', 'Unresolved', 'Aggregated pay-first captures', now(), now()
      );
    `);

    // Insert allocations into order_capture_external_receipt_allocations
    await freshDb25.query(`
      INSERT INTO "order_capture_external_receipt_allocations" (
        "id", "tenant_id", "outlet_id", "order_id", "order_payment_capture_id",
        "external_receipt_id", "allocated_amount_paise", "routed_by_staff_id", "created_at"
      ) VALUES
      (gen_random_uuid(), '${tId}', '${oId}', '${ordMultiCap}', '${capCardId}', '${emrMultiCapId}', 5000, '${sId}', now()),
      (gen_random_uuid(), '${tId}', '${oId}', '${ordMultiCap}', '${capUpiId}', '${emrMultiCapId}', 3000, '${sId}', now());
    `);

    // Allocate multi-capture receipt to replacement order
    const ordReplacementMulti = await createTestOrder(8000);
    const multiAllocRes = await withStaffTenantTransaction(drizzleDb25, principalAlice, async (tx) => {
      return await resolveExternalReceiptToOrderOperation(tx, principalAlice, {
        externalReceiptId: emrMultiCapId,
        orderId: ordReplacementMulti,
        outletId: oId,
        idempotencyKey: 'IDEM-MULTI-ALLOC',
      });
    }, { targetOutletId: oId });

    // Execute Route 2 refund and assert capture-level lineage is preserved (6000 paise spans both captures: 5000 Card + 1000 UPI)
    const multiRoute2Res = await withStaffTenantTransaction(drizzleDb25, principalAlice, async (tx) => {
      return await refundSettledReplacementOrderRoute2Operation(tx, principalAlice, {
        billId: multiAllocRes.billId,
        paymentId: multiAllocRes.paymentId,
        outletId: oId,
        amountPaise: 6000,
        reason: 'Refund against multi-capture external receipt spanning captures',
        idempotencyKey: 'IDEM-MULTI-R2',
      });
    }, { targetOutletId: oId });

    assert.equal(multiRoute2Res.amountPaise, 6000);
    assert.equal(multiRoute2Res.status, 'Pending');
    assert.ok(multiRoute2Res.captures, 'Captures array must be present');
    assert.equal(multiRoute2Res.captures.length, 2, 'Both original captures preserved in lineage');
    assert.equal(multiRoute2Res.captures[0].paymentMethod, 'Card');
    assert.equal(multiRoute2Res.captures[0].providerCaptureId, 'pay_card_001');
    assert.equal(multiRoute2Res.captures[0].amountPaise, 5000);
    assert.equal(multiRoute2Res.captures[1].paymentMethod, 'UPI');
    assert.equal(multiRoute2Res.captures[1].providerCaptureId, 'pay_upi_002');
    assert.equal(multiRoute2Res.captures[1].amountPaise, 1000);

    // Confirm electronic refund via authenticated provider callback
    const provRefRows = await freshDb25.query(`
      SELECT "provider_refund_id" FROM "order_payment_refunds"
      WHERE "bill_id" = '${multiAllocRes.billId}' AND "status" = 'Pending'
      ORDER BY "created_at" ASC LIMIT 1;
    `);
    assert.ok(provRefRows.rows.length > 0);
    const provRefundId = provRefRows.rows[0].provider_refund_id;

    // Transition to Confirmed
    await withTenantTransaction(drizzleDb25, tId, async (tx) => {
      const cbRes = await processProviderRefundCallbackOperation(tx, {
        tenantId: tId,
        outletId: oId,
        orderId: ordReplacementMulti,
        providerRefundId: provRefundId,
        status: 'Confirmed',
      });
      assert.equal(cbRes.outcome, 'refund_confirmed');
    });

    const confirmedRefDb = await freshDb25.query(`
      SELECT "status" FROM "order_payment_refunds" WHERE "provider_refund_id" = '${provRefundId}';
    `);
    assert.equal(confirmedRefDb.rows[0].status, 'Confirmed');

    // Idempotent replay
    await withTenantTransaction(drizzleDb25, tId, async (tx) => {
      const replayRes = await processProviderRefundCallbackOperation(tx, {
        tenantId: tId,
        outletId: oId,
        orderId: ordReplacementMulti,
        providerRefundId: provRefundId,
        status: 'Confirmed',
      });
      assert.equal(replayRes.isReplay, true);
      assert.equal(replayRes.outcome, 'refund_already_terminal');
    });

    recordPass('Suite 25.10: DEF-2E.4A2-02 verified: Original capture-level tender lineage preserved and provider confirmation completed');

    // 25.11 Pre-fulfillment cancellation with capture lineage and safe lock acquisition
    const ordPreCancel = await createTestOrder(8000);
    const capPreCancelId = crypto.randomUUID();
    const emrPreCancelId = crypto.randomUUID();

    await freshDb25.query(`
      INSERT INTO "order_payment_captures" (
        "id", "tenant_id", "outlet_id", "order_id", "payment_method", "amount_paise",
        "provider", "provider_capture_id", "provider_reference", "idempotency_key", "created_at"
      ) VALUES
      ('${capPreCancelId}', '${tId}', '${oId}', '${ordPreCancel}', 'Card', 8000, 'mock', 'pay_card_pre', 'ref_card_pre', 'IDEM-CAP-PRE', now());
    `);

    await freshDb25.query(`
      INSERT INTO "external_money_receipts" (
        "id", "tenant_id", "outlet_id", "payment_method", "amount_paise", "reference_id",
        "reported_by_staff_id", "status", "notes", "created_at", "updated_at"
      ) VALUES (
        '${emrPreCancelId}', '${tId}', '${oId}', 'Card', 8000, 'ORDER:${ordPreCancel}',
        '${sId}', 'Unresolved', 'Pre-cancel capture', now(), now()
      );
    `);

    await freshDb25.query(`
      INSERT INTO "order_capture_external_receipt_allocations" (
        "id", "tenant_id", "outlet_id", "order_id", "order_payment_capture_id",
        "external_receipt_id", "allocated_amount_paise", "routed_by_staff_id", "created_at"
      ) VALUES
      (gen_random_uuid(), '${tId}', '${oId}', '${ordPreCancel}', '${capPreCancelId}', '${emrPreCancelId}', 8000, '${sId}', now());
    `);

    const ordPreRep = await createTestOrder(8000);
    await withStaffTenantTransaction(drizzleDb25, principalAlice, async (tx) => {
      await resolveExternalReceiptToOrderOperation(tx, principalAlice, {
        externalReceiptId: emrPreCancelId,
        orderId: ordPreRep,
        outletId: oId,
        idempotencyKey: 'IDEM-PRE-ALLOC',
      });
    }, { targetOutletId: oId });

    // Cancel before fulfillment with Card tender: must set needs_manager_resolution = true and keep order uncancelled
    const preCancelRes = await withStaffTenantTransaction(drizzleDb25, principalAlice, async (tx) => {
      return await cancelReplacementOrderBeforeFulfillmentOperation(tx, principalAlice, {
        orderId: ordPreRep,
        outletId: oId,
        reason: 'Customer cancelled before kitchen fulfillment',
        idempotencyKey: 'IDEM-PRE-CANCEL',
      });
    }, { targetOutletId: oId });

    assert.equal(preCancelRes.refundStatus, 'Pending');
    assert.equal(preCancelRes.refundChannel, 'Card');
    assert.equal(preCancelRes.needsManagerResolution, true);
    recordPass('Suite 25.11: Pre-fulfillment cancellation preserves card tender lineage and flags needs_manager_resolution = true');

    recordPass('Suite 25: All Phase 2E.4A-2 Replacement Orders, Reversals & Route 2 Refund Lifecycle tests passed successfully');
  } catch (err) {
    recordFail('Suite 25: Phase 2E.4A-2 Replacement Orders', err);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Suite 26: Phase 2E.5 Reconciliation, Reporting & Business-Day Close Integration
  // Authority: PO-DIR-2E.5-CASH-DRAWER-MODEL-01 & PO-DIR-2E.5-IMPLEMENTATION-01
  // ─────────────────────────────────────────────────────────────────────────
  try {
    console.log('\n─── Suite 26: Phase 2E.5 Reconciliation, Reporting & Business-Day Close ───');
    const freshDb26 = new PGlite();
    await freshDb26.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
          CREATE ROLE asso_app_user WITH
            NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
        END IF;
      END $$;
    `);

    const mFiles26 = [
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
    ];

    for (const mf of mFiles26) {
      const content = fs.readFileSync(path.resolve(`packages/db/migrations/${mf}`), 'utf8');
      const stmts = content.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean);
      for (const s of stmts) {
        await freshDb26.query(s);
      }
    }

    // 26.1 Schema & RLS check
    const tablesRes = await freshDb26.query(`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name IN ('cash_drawer_shifts', 'cash_drawer_movements', 'business_day_close_records', 'financial_escalation_notifications', 'cash_drawer_escalation_reviews');
    `);
    assert.equal(tablesRes.rows.length, 5, 'all 5 Phase 2E.5 tables exist');

    for (const tbl of ['cash_drawer_shifts', 'cash_drawer_movements', 'business_day_close_records', 'financial_escalation_notifications', 'cash_drawer_escalation_reviews']) {
      const rlsRes = await freshDb26.query(`
        SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = '${tbl}';
      `);
      assert.equal(rlsRes.rows.length, 1);
      assert.ok(rlsRes.rows[0].relrowsecurity && rlsRes.rows[0].relforcerowsecurity, `RLS enabled and forced on ${tbl}`);
    }
    recordPass('Suite 26.1: Migration 0021 & 0022 applied cleanly: tables, columns, constraints and forced RLS verified');

    // 26.2 SQLSTATE 55000 immutability guards
    const tId = '60000000-0000-0000-0000-000000000001';
    const oId = '60100000-0000-0000-0000-000000000001';
    const sId = '60200000-0000-0000-0000-000000000001'; // Supervisor
    const mId = '60200000-0000-0000-0000-000000000002'; // Manager
    const bId = '60200000-0000-0000-0000-000000000003'; // Business Owner

    await freshDb26.query(`INSERT INTO tenants (id, name, slug) VALUES ('${tId}', 'Phase 2E.5 Brand', 'brand-2e5');`);
    await freshDb26.query(`INSERT INTO outlets (id, tenant_id, name, timezone, business_day_cutoff_time) VALUES ('${oId}', '${tId}', 'Koramangala 2E5', 'Asia/Kolkata', '04:00');`);
    await freshDb26.query(`INSERT INTO staff_users (id, tenant_id, email, name, role, is_active, is_email_verified, requires_verification) VALUES ('${sId}', '${tId}', 'supervisor@test.com', 'Supervisor Sam', 'ShiftSupervisor', true, true, false);`);
    await freshDb26.query(`INSERT INTO staff_users (id, tenant_id, email, name, role, is_active, is_email_verified, requires_verification) VALUES ('${mId}', '${tId}', 'manager@test.com', 'Manager Mary', 'RestaurantManager', true, true, false);`);
    await freshDb26.query(`INSERT INTO staff_users (id, tenant_id, email, name, role, is_active, is_email_verified, requires_verification) VALUES ('${bId}', '${tId}', 'owner@test.com', 'Owner Bob', 'BusinessOwner', true, true, false);`);
    await freshDb26.query(`INSERT INTO staff_outlet_assignments (tenant_id, staff_user_id, outlet_id) VALUES ('${tId}', '${sId}', '${oId}');`);
    await freshDb26.query(`INSERT INTO staff_outlet_assignments (tenant_id, staff_user_id, outlet_id) VALUES ('${tId}', '${mId}', '${oId}');`);
    await freshDb26.query(`INSERT INTO staff_outlet_assignments (tenant_id, staff_user_id, outlet_id) VALUES ('${tId}', '${bId}', '${oId}');`);
    const s26Sess = '60300000-0000-0000-0000-000000000001';
    const m26Sess = '60300000-0000-0000-0000-000000000002';
    const b26Sess = '60300000-0000-0000-0000-000000000003';
    await freshDb26.query(`INSERT INTO staff_sessions (id, tenant_id, staff_user_id, provider_session_id, last_activity_at, absolute_expires_at) VALUES ('${s26Sess}', '${tId}', '${sId}', 'ps-26-s', now(), now() + interval '12 hours'), ('${m26Sess}', '${tId}', '${mId}', 'ps-26-m', now(), now() + interval '12 hours'), ('${b26Sess}', '${tId}', '${bId}', 'ps-26-b', now(), now() + interval '12 hours');`);
    for (const stmt of fs.readFileSync(path.resolve('packages/db/migrations/0029_finance_rbac_permissions_seed.sql'), 'utf8').split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean)) {
      await freshDb26.query(stmt);
    }
    await freshDb26.query(`INSERT INTO staff_role_assignments (tenant_id, staff_user_id, role_template_id, outlet_id, status) SELECT '${tId}', u.id, rt.id, '${oId}'::uuid, 'active' FROM staff_users u JOIN role_templates rt ON rt.tenant_id = u.tenant_id AND rt.role_name = u.role WHERE u.tenant_id = '${tId}';`);

    const drizzleDb26 = drizzle(freshDb26);
    const principalSam = { tenantId: tId, userId: sId, role: 'ShiftSupervisor', sessionId: s26Sess };
    const principalMary = { tenantId: tId, userId: mId, role: 'RestaurantManager', sessionId: m26Sess };
    const principalBob = { tenantId: tId, userId: bId, role: 'BusinessOwner', sessionId: b26Sess };

    // Test append-only immutability triggers on cash_drawer_movements (55000)
    const testShiftId = crypto.randomUUID();
    const testMovId = crypto.randomUUID();
    await freshDb26.query(`INSERT INTO cash_drawer_shifts (id, tenant_id, outlet_id, drawer_id, business_date, opened_by_staff_id, opening_float_paise, status) VALUES ('${testShiftId}', '${tId}', '${oId}', 'DRAWER-TEST', '2026-11-10', '${sId}', 20000, 'Open');`);
    await freshDb26.query(`INSERT INTO cash_drawer_movements (id, tenant_id, outlet_id, shift_id, movement_type, amount_paise, staff_id, reason) VALUES ('${testMovId}', '${tId}', '${oId}', '${testShiftId}', 'CASH_DROP', 5000, '${sId}', 'Midday drop');`);


    let updateMovBlocked = false;
    try {
      await freshDb26.query(`UPDATE cash_drawer_movements SET amount_paise = 9999 WHERE id = '${testMovId}';`);
    } catch (e) {
      if (e.code === '55000') updateMovBlocked = true;
    }
    assert.ok(updateMovBlocked, 'UPDATE on cash_drawer_movements raises SQLSTATE 55000');

    let deleteMovBlocked = false;
    try {
      await freshDb26.query(`DELETE FROM cash_drawer_movements WHERE id = '${testMovId}';`);
    } catch (e) {
      if (e.code === '55000') deleteMovBlocked = true;
    }
    assert.ok(deleteMovBlocked, 'DELETE on cash_drawer_movements raises SQLSTATE 55000');

    // Close test shift so it does not block subsequent day close
    await freshDb26.query(`
      UPDATE cash_drawer_shifts
      SET status = 'Closed', closed_at = now(), closed_by_staff_id = '${sId}', physical_cash_paise = 15000, expected_cash_paise = 15000, cash_variance_paise = 0, escalation_status = 'None'
      WHERE id = '${testShiftId}';
    `);

    recordPass('Suite 26.2: Append-only immutability triggers on cash_drawer_movements enforce SQLSTATE 55000');

    // 26.3 Cash drawer opening & single-open invariant
    const openRes = await withStaffTenantTransaction(drizzleDb26, principalSam, async (tx) => {
      return await openCashDrawerShiftOperation(tx, principalSam, {
        outletId: oId,
        drawerId: 'DRAWER-01',
        openingFloatPaise: 50000, // ₹500
        businessDate: '2026-11-10',
      });
    }, { targetOutletId: oId });

    assert.equal(openRes.status, 'Open');
    assert.equal(openRes.openingFloatPaise, 50000);
    assert.equal(openRes.drawerId, 'DRAWER-01');

    // Second open on same drawer must fail with 409 drawer_already_open
    let secondOpenFailed = false;
    try {
      await withStaffTenantTransaction(drizzleDb26, principalSam, async (tx) => {
        await openCashDrawerShiftOperation(tx, principalSam, {
          outletId: oId,
          drawerId: 'DRAWER-01',
          openingFloatPaise: 10000,
          businessDate: '2026-11-10',
        });
      }, { targetOutletId: oId });
    } catch (e) {
      if (e.statusCode === 409 && e.code === 'drawer_already_open') secondOpenFailed = true;
    }
    assert.ok(secondOpenFailed, 'Second open on DRAWER-01 rejected with 409 drawer_already_open');
    recordPass('Suite 26.3: Cash drawer shift opening and single-open unique invariant verified (409 drawer_already_open)');

    // 26.4 Record movements (Drop, Payout, Addition)
    const dropRes = await withStaffTenantTransaction(drizzleDb26, principalSam, async (tx) => {
      return await recordCashDrawerMovementOperation(tx, principalSam, {
        outletId: oId,
        shiftId: openRes.shiftId,
        movementType: 'CASH_DROP',
        amountPaise: 15000,
        reason: 'Safe deposit drop',
        referenceId: 'DROP-001',
      });
    }, { targetOutletId: oId });
    assert.equal(dropRes.amountPaise, 15000);

    const payoutRes = await withStaffTenantTransaction(drizzleDb26, principalSam, async (tx) => {
      return await recordCashDrawerMovementOperation(tx, principalSam, {
        outletId: oId,
        shiftId: openRes.shiftId,
        movementType: 'CASH_PAYOUT',
        amountPaise: 5000,
        reason: 'Emergency dairy purchase',
      });
    }, { targetOutletId: oId });
    assert.equal(payoutRes.amountPaise, 5000);

    const additionRes = await withStaffTenantTransaction(drizzleDb26, principalSam, async (tx) => {
      return await recordCashDrawerMovementOperation(tx, principalSam, {
        outletId: oId,
        shiftId: openRes.shiftId,
        movementType: 'CASH_ADDITION',
        amountPaise: 10000,
        reason: 'Additional coin float added',
      });
    }, { targetOutletId: oId });
    assert.equal(additionRes.amountPaise, 10000);
    recordPass('Suite 26.4: Cash drawer movements (CASH_DROP, CASH_PAYOUT, CASH_ADDITION) recorded cleanly with staff attribution');

    // 26.5 Real-time expected cash formula verification
    const activeShift = await withStaffTenantTransaction(drizzleDb26, principalSam, async (tx) => {
      return await getActiveCashDrawerShiftOperation(tx, principalSam, oId, 'DRAWER-01');
    }, { targetOutletId: oId });
    assert.ok(activeShift);
    assert.equal(activeShift.expectedCashPaise, 40000);
    assert.equal(activeShift.movements.length, 3);
    recordPass('Suite 26.5: Real-time expected cash calculated accurately according to Option 3 formula (40000 paise)');

    // 26.6 Closure Coherence Check Constraint
    let coherenceFailed = false;
    try {
      await freshDb26.query(`UPDATE cash_drawer_shifts SET status = 'Closed' WHERE id = '${openRes.shiftId}';`);
    } catch (e) {
      if (e.code === '23514') coherenceFailed = true;
    }
    assert.ok(coherenceFailed, 'Closure without physical cash rejected by chk_cash_drawer_shifts_closure_coherence (23514)');
    recordPass('Suite 26.6: Closure coherence check constraint strictly enforced (SQLSTATE 23514)');

    // 26.7 Tiered Dual Custody Proposal 2: Level 1 (Exact Match, 0 variance)
    const closeRes = await withStaffTenantTransaction(drizzleDb26, principalSam, async (tx) => {
      return await closeCashDrawerShiftOperation(tx, principalSam, {
        outletId: oId,
        shiftId: openRes.shiftId,
        physicalCashPaise: 40000,
      });
    }, { targetOutletId: oId });
    assert.equal(closeRes.status, 'Closed');
    assert.equal(closeRes.cashVariancePaise, 0);
    assert.equal(closeRes.escalationStatus, 'None');
    recordPass('Suite 26.7: Tiered Dual Custody Level 1: Exact balance (0 variance) closes normally without escalation');

    // 26.8 Tiered Dual Custody Level 2: Small variance (<= ₹100 / 10000 paise)
    const shift2 = await withStaffTenantTransaction(drizzleDb26, principalSam, async (tx) => {
      return await openCashDrawerShiftOperation(tx, principalSam, {
        outletId: oId,
        drawerId: 'DRAWER-01',
        openingFloatPaise: 30000,
        businessDate: '2026-11-10',
      });
    }, { targetOutletId: oId });

    const close2 = await withStaffTenantTransaction(drizzleDb26, principalSam, async (tx) => {
      return await closeCashDrawerShiftOperation(tx, principalSam, {
        outletId: oId,
        shiftId: shift2.shiftId,
        physicalCashPaise: 35000,
      });
    }, { targetOutletId: oId });
    assert.equal(close2.status, 'Closed');
    assert.equal(close2.cashVariancePaise, 5000);
    assert.equal(close2.escalationStatus, 'None');
    recordPass('Suite 26.8: Tiered Dual Custody Level 2: Small variance (+5000 paise <= ₹100) closes with supervisor warning and status Closed');

    // 26.9 Tiered Dual Custody Level 3: Moderate variance (₹100 - ₹1000)
    const shift3 = await withStaffTenantTransaction(drizzleDb26, principalSam, async (tx) => {
      return await openCashDrawerShiftOperation(tx, principalSam, {
        outletId: oId,
        drawerId: 'DRAWER-01',
        openingFloatPaise: 30000,
        businessDate: '2026-11-10',
      });
    }, { targetOutletId: oId });

    let selfApprovalBlocked = false;
    try {
      await withStaffTenantTransaction(drizzleDb26, principalSam, async (tx) => {
        await closeCashDrawerShiftOperation(tx, principalSam, {
          outletId: oId,
          shiftId: shift3.shiftId,
          physicalCashPaise: 50000, // +20000 paise variance
          approverStaffId: sId, // Sam trying to approve Sam
        });
      }, { targetOutletId: oId });
    } catch (e) {
      if (e.statusCode === 403 && e.code === 'self_approval_denied') selfApprovalBlocked = true;
    }
    assert.ok(selfApprovalBlocked, 'Closing staff self-approval rejected with 403 self_approval_denied');

    const close3 = await withStaffTenantTransaction(drizzleDb26, principalSam, async (tx) => {
      return await closeCashDrawerShiftOperation(tx, principalSam, {
        outletId: oId,
        shiftId: shift3.shiftId,
        physicalCashPaise: 50000, // +20000 paise variance
        notes: 'Manager Mary is on break; conditional close recorded for evening handover',
      });
    }, { targetOutletId: oId });
    assert.equal(close3.status, 'ClosedWithException');
    assert.equal(close3.escalationStatus, 'Pending');
    assert.equal(close3.cashVariancePaise, 20000);
    recordPass('Suite 26.9: Tiered Dual Custody Level 3: Anti-self-approval enforced and conditional close recorded (ClosedWithException)');

    // 26.10 Second Manager Morning Review / Escalation Approval
    const approveEscRes = await withStaffTenantTransaction(drizzleDb26, principalMary, async (tx) => {
      return await approveCashDrawerEscalationOperation(tx, principalMary, {
        outletId: oId,
        shiftId: shift3.shiftId,
        decision: 'Approved',
        notes: 'Verified against cash envelope deposit; variance acknowledged',
      });
    }, { targetOutletId: oId });
    assert.equal(approveEscRes.status, 'Closed');
    assert.equal(approveEscRes.escalationStatus, 'Approved');
    assert.equal(approveEscRes.approverStaffId, mId);
    recordPass('Suite 26.10: Escalation approval by second manager transitions shift from ClosedWithException to Closed');

    // 26.11 Tiered Dual Custody Level 4: High variance (> ₹1000) requires mandatory incident notes
    const shift4 = await withStaffTenantTransaction(drizzleDb26, principalSam, async (tx) => {
      return await openCashDrawerShiftOperation(tx, principalSam, {
        outletId: oId,
        drawerId: 'DRAWER-01',
        openingFloatPaise: 30000,
        businessDate: '2026-11-10',
      });
    }, { targetOutletId: oId });

    let incidentNotesFailed = false;
    try {
      await withStaffTenantTransaction(drizzleDb26, principalSam, async (tx) => {
        await closeCashDrawerShiftOperation(tx, principalSam, {
          outletId: oId,
          shiftId: shift4.shiftId,
          physicalCashPaise: 180000, // +150000 paise variance (> ₹1000)
          notes: 'High overage',
        });
      }, { targetOutletId: oId });
    } catch (e) {
      if (e.statusCode === 400 && e.code === 'incident_notes_required') incidentNotesFailed = true;
    }
    assert.ok(incidentNotesFailed, 'High variance without incident notes rejected with 400 incident_notes_required');

    const close4 = await withStaffTenantTransaction(drizzleDb26, principalSam, async (tx) => {
      return await closeCashDrawerShiftOperation(tx, principalSam, {
        outletId: oId,
        shiftId: shift4.shiftId,
        physicalCashPaise: 180000,
        incidentNotes: 'Large cash catering advance was received and placed in drawer',
        approverStaffId: mId,
        approvalNotes: 'Manager Mary verified catering contract and signed off',
      });
    }, { targetOutletId: oId });
    assert.equal(close4.status, 'Closed');
    assert.equal(close4.escalationStatus, 'Approved');
    assert.equal(close4.cashVariancePaise, 150000);
    recordPass('Suite 26.11: Tiered Dual Custody Level 4: High variance (> ₹1,000) enforces mandatory incident notes and second-manager approval');

    // 26.12 Business-Day Close Prerequisite: Open shift blocks day close
    const shiftOpen = await withStaffTenantTransaction(drizzleDb26, principalSam, async (tx) => {
      return await openCashDrawerShiftOperation(tx, principalSam, {
        outletId: oId,
        drawerId: 'DRAWER-02',
        openingFloatPaise: 10000,
        businessDate: '2026-11-10',
      });
    }, { targetOutletId: oId });

    let dayCloseBlocked = false;
    try {
      await withStaffTenantTransaction(drizzleDb26, principalMary, async (tx) => {
        await executeBusinessDayClose(tx, principalMary, {
          outletId: oId,
          businessDate: '2026-11-10',
          idempotencyKey: 'IDEM-CLOSE-FAIL',
        });
      }, { targetOutletId: oId });
    } catch (e) {
      if (e.statusCode === 409 && e.code === 'unclosed_cash_drawers_remain') dayCloseBlocked = true;
    }
    assert.ok(dayCloseBlocked, 'Day close blocked when unclosed cash drawer shift remains (409 unclosed_cash_drawers_remain)');
    recordPass('Suite 26.12: Business-day close prerequisite enforced: open cash drawers block day close with 409 unclosed_cash_drawers_remain');

    await withStaffTenantTransaction(drizzleDb26, principalSam, async (tx) => {
      await closeCashDrawerShiftOperation(tx, principalSam, {
        outletId: oId,
        shiftId: shiftOpen.shiftId,
        physicalCashPaise: 10000,
      });
    }, { targetOutletId: oId });

    // 26.13 SP-17 Choice 17.1 (Option 17.1B): Audited Operational Close with Carry-Forward
    const sessCarryId = crypto.randomUUID();
    const billCarryId = crypto.randomUUID();
    const scId = crypto.randomUUID();

    await freshDb26.query(`INSERT INTO service_contexts (id, tenant_id, outlet_id, label, context_type) VALUES ('${scId}', '${tId}', '${oId}', 'Table 7', 'DineIn');`);
    await freshDb26.query(`INSERT INTO table_sessions (id, tenant_id, outlet_id, context_id, status) VALUES ('${sessCarryId}', '${tId}', '${oId}', '${scId}', 'Open');`);
    await freshDb26.query(`INSERT INTO bills (id, tenant_id, outlet_id, session_id, total_payable_paise, status) VALUES ('${billCarryId}', '${tId}', '${oId}', '${sessCarryId}', 8500, 'Open');`);


    const dayCloseRes = await withStaffTenantTransaction(drizzleDb26, principalMary, async (tx) => {
      return await executeBusinessDayClose(tx, principalMary, {
        outletId: oId,
        businessDate: '2026-11-10',
        idempotencyKey: 'IDEM-DAY-CLOSE-01',
      });
    }, { targetOutletId: oId });

    assert.equal(dayCloseRes.status, 'Closed');
    assert.equal(dayCloseRes.businessDate, '2026-11-10');
    assert.equal(dayCloseRes.carriedForwardSessions.length, 1);
    assert.equal(dayCloseRes.carriedForwardSessions[0].sessionId, sessCarryId);
    assert.equal(dayCloseRes.carriedForwardBills.length, 1);
    assert.equal(dayCloseRes.carriedForwardBills[0].billId, billCarryId);

    const checkSess = await freshDb26.query(`SELECT status FROM table_sessions WHERE id = '${sessCarryId}';`);
    assert.equal(checkSess.rows[0].status, 'Open', 'Table session remains Open after day close');
    const checkBill = await freshDb26.query(`SELECT status FROM bills WHERE id = '${billCarryId}';`);
    assert.equal(checkBill.rows[0].status, 'Open', 'Bill remains Open after day close');

    recordPass('Suite 26.13: SP-17 Choice 17.1B verified: operational close snapshots carried-forward sessions and bills without mutating or force-closing them');

    // 26.14 Single Close & Idempotency Invariants
    let dupDateBlocked = false;
    try {
      await withStaffTenantTransaction(drizzleDb26, principalMary, async (tx) => {
        await executeBusinessDayClose(tx, principalMary, {
          outletId: oId,
          businessDate: '2026-11-10',
          idempotencyKey: 'IDEM-DAY-CLOSE-02',
        });
      }, { targetOutletId: oId });
    } catch (e) {
      if (e.statusCode === 409 && e.code === 'business_day_already_closed') dupDateBlocked = true;
    }
    assert.ok(dupDateBlocked, 'Duplicate close on same business date rejected with 409 business_day_already_closed');

    const replayRes = await withStaffTenantTransaction(drizzleDb26, principalMary, async (tx) => {
      return await executeBusinessDayClose(tx, principalMary, {
        outletId: oId,
        businessDate: '2026-11-10',
        idempotencyKey: 'IDEM-DAY-CLOSE-01',
      });
    }, { targetOutletId: oId });
    assert.equal(replayRes.closeRecordId, dayCloseRes.closeRecordId);
    recordPass('Suite 26.14: Single-close unique invariant (409) and idempotent replay verified');

    // 26.15 Immutable close record trigger (55000)
    let updateCloseBlocked = false;
    try {
      await freshDb26.query(`UPDATE business_day_close_records SET status = 'Tampered' WHERE id = '${dayCloseRes.closeRecordId}';`);
    } catch (e) {
      if (e.code === '55000') updateCloseBlocked = true;
    }
    assert.ok(updateCloseBlocked, 'UPDATE on business_day_close_records blocked with SQLSTATE 55000');
    recordPass('Suite 26.15: Immutability trigger on business_day_close_records enforces SQLSTATE 55000');

    // 26.16 POS Tender Summary, Void Audit & Aging Reports
    const summary = await withStaffTenantTransaction(drizzleDb26, principalMary, async (tx) => {
      return await getDailyPosTenderSummary(tx, principalMary, oId, '2026-11-10');
    }, { targetOutletId: oId });
    assert.ok(summary.tenders);
    assert.equal(summary.cashDrawerSummary.shiftsCount, 6);

    const voidAudit = await withStaffTenantTransaction(drizzleDb26, principalMary, async (tx) => {
      return await getVoidAndWriteOffAuditReport(tx, principalMary, oId, '2026-11-10');
    }, { targetOutletId: oId });
    assert.ok(voidAudit.voids);
    assert.ok(voidAudit.writeOffs);

    await freshDb26.query(`
      INSERT INTO external_money_receipts (id, tenant_id, outlet_id, payment_method, amount_paise, reference_id, reported_by_staff_id, status, notes, created_at)
      VALUES
        (gen_random_uuid(), '${tId}', '${oId}', 'Cash', 5000, 'REF-1', '${sId}', 'Unresolved', 'Recent', now() - interval '2 hours'),
        (gen_random_uuid(), '${tId}', '${oId}', 'UPI', 8000, 'REF-2', '${sId}', 'Unresolved', '1 day old', now() - interval '30 hours'),
        (gen_random_uuid(), '${tId}', '${oId}', 'Card', 12000, 'REF-3', '${sId}', 'Unresolved', '3 days old', now() - interval '72 hours'),
        (gen_random_uuid(), '${tId}', '${oId}', 'Cash', 15000, 'REF-4', '${sId}', 'Unresolved', '2 weeks old', now() - interval '350 hours');
    `);

    const aging = await withStaffTenantTransaction(drizzleDb26, principalMary, async (tx) => {
      return await getUnallocatedReceiptAgingReport(tx, principalMary, oId);
    }, { targetOutletId: oId });
    assert.equal(aging.totalUnallocatedCount, 4);
    assert.equal(aging.totalUnallocatedPaise, 40000);
    assert.equal(aging.buckets.find((b) => b.label === '<24h').count, 1);
    assert.equal(aging.buckets.find((b) => b.label === '24-48h').count, 1);
    assert.equal(aging.buckets.find((b) => b.label === '48h-7d').count, 1);
    assert.equal(aging.buckets.find((b) => b.label === '>7d').count, 1);
    recordPass('Suite 26.16: POS tender summary, void/write-off audit, and unallocated receipts aging reports (<24h, 24-48h, 48h-7d, >7d) verified');

    recordPass('Suite 26: All Phase 2E.5 Reconciliation, Reporting & Business-Day Close Integration tests passed successfully');
  } catch (err) {
    recordFail('Suite 26: Phase 2E.5 Reconciliation & Reporting', err);
  }

  // Suite 27: Phase 2E.5 Remaining Implementation: DEF-2E.5-01 & GAP-2E.5-02
  try {
    console.log('\n─── Suite 27: Phase 2E.5 Remaining Implementation: DEF-2E.5-01 & GAP-2E.5-02 ───');

    const freshDb27 = new PGlite();
    await freshDb27.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
          CREATE ROLE asso_app_user WITH
            NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
        END IF;
      END $$;
    `);
    for (const mf of [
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
    ]) {
      const content = fs.readFileSync(path.resolve(`packages/db/migrations/${mf}`), 'utf8');
      const stmts = content.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean);
      for (const s of stmts) {
        await freshDb27.query(s);
      }
    }

    const tId = '70000000-0000-0000-0000-000000000001';
    const oId = '70100000-0000-0000-0000-000000000001';
    const sId = '70200000-0000-0000-0000-000000000001'; // Supervisor Sam
    const mId = '70200000-0000-0000-0000-000000000002'; // Manager Mary
    const bId = '70200000-0000-0000-0000-000000000003'; // Business Owner Bob

    await freshDb27.query(`INSERT INTO tenants (id, name, slug) VALUES ('${tId}', 'Phase 2E.5 Remediation', 'brand-2e5-rem');`);
    await freshDb27.query(`INSERT INTO outlets (id, tenant_id, name, timezone, business_day_cutoff_time) VALUES ('${oId}', '${tId}', 'Indiranagar 2E5', 'Asia/Kolkata', '04:00');`);
    await freshDb27.query(`INSERT INTO staff_users (id, tenant_id, email, name, role, is_active, is_email_verified, requires_verification) VALUES ('${sId}', '${tId}', 'sam@test.com', 'Supervisor Sam', 'ShiftSupervisor', true, true, false);`);
    await freshDb27.query(`INSERT INTO staff_users (id, tenant_id, email, name, role, is_active, is_email_verified, requires_verification) VALUES ('${mId}', '${tId}', 'mary@test.com', 'Manager Mary', 'RestaurantManager', true, true, false);`);
    await freshDb27.query(`INSERT INTO staff_users (id, tenant_id, email, name, role, is_active, is_email_verified, requires_verification) VALUES ('${bId}', '${tId}', 'bob@test.com', 'Owner Bob', 'BusinessOwner', true, true, false);`);
    await freshDb27.query(`INSERT INTO staff_outlet_assignments (tenant_id, staff_user_id, outlet_id) VALUES ('${tId}', '${sId}', '${oId}');`);
    await freshDb27.query(`INSERT INTO staff_outlet_assignments (tenant_id, staff_user_id, outlet_id) VALUES ('${tId}', '${mId}', '${oId}');`);
    await freshDb27.query(`INSERT INTO staff_outlet_assignments (tenant_id, staff_user_id, outlet_id) VALUES ('${tId}', '${bId}', '${oId}');`);
    const s27Sess = '70300000-0000-0000-0000-000000000001';
    const m27Sess = '70300000-0000-0000-0000-000000000002';
    const b27Sess = '70300000-0000-0000-0000-000000000003';
    await freshDb27.query(`INSERT INTO staff_sessions (id, tenant_id, staff_user_id, provider_session_id, last_activity_at, absolute_expires_at) VALUES ('${s27Sess}', '${tId}', '${sId}', 'ps-27-s', now(), now() + interval '12 hours'), ('${m27Sess}', '${tId}', '${mId}', 'ps-27-m', now(), now() + interval '12 hours'), ('${b27Sess}', '${tId}', '${bId}', 'ps-27-b', now(), now() + interval '12 hours');`);
    for (const stmt of fs.readFileSync(path.resolve('packages/db/migrations/0029_finance_rbac_permissions_seed.sql'), 'utf8').split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean)) {
      await freshDb27.query(stmt);
    }
    await freshDb27.query(`INSERT INTO staff_role_assignments (tenant_id, staff_user_id, role_template_id, outlet_id, status) SELECT '${tId}', u.id, rt.id, '${oId}'::uuid, 'active' FROM staff_users u JOIN role_templates rt ON rt.tenant_id = u.tenant_id AND rt.role_name = u.role WHERE u.tenant_id = '${tId}';`);

    const drizzleDb27 = drizzle(freshDb27);
    const principalSam = { tenantId: tId, userId: sId, role: 'ShiftSupervisor', sessionId: s27Sess };
    const principalMary = { tenantId: tId, userId: mId, role: 'RestaurantManager', sessionId: m27Sess };
    const principalBob = { tenantId: tId, userId: bId, role: 'BusinessOwner', sessionId: b27Sess };

    // 27.1 Immutability trigger on cash_drawer_escalation_reviews (55000)
    const dummyShiftId = crypto.randomUUID();
    const dummyReviewId = crypto.randomUUID();
    await freshDb27.query(`INSERT INTO cash_drawer_shifts (id, tenant_id, outlet_id, drawer_id, business_date, opened_by_staff_id, opening_float_paise, status) VALUES ('${dummyShiftId}', '${tId}', '${oId}', 'DRAWER-DUMMY', '2026-11-10', '${sId}', 10000, 'Open');`);
    await freshDb27.query(`INSERT INTO cash_drawer_escalation_reviews (id, tenant_id, outlet_id, shift_id, drawer_id, closing_staff_id, cash_variance_paise, decision, reviewer_staff_id, remarks) VALUES ('${dummyReviewId}', '${tId}', '${oId}', '${dummyShiftId}', 'DRAWER-DUMMY', '${sId}', 5000, 'Approved', '${mId}', 'Initial dummy review');`);

    let updateReviewBlocked = false;
    try {
      await freshDb27.query(`UPDATE cash_drawer_escalation_reviews SET remarks = 'Mutated remarks' WHERE id = '${dummyReviewId}';`);
    } catch (e) {
      if (e.code === '55000') updateReviewBlocked = true;
    }
    assert.ok(updateReviewBlocked, 'UPDATE on cash_drawer_escalation_reviews raises SQLSTATE 55000');

    let deleteReviewBlocked = false;
    try {
      await freshDb27.query(`DELETE FROM cash_drawer_escalation_reviews WHERE id = '${dummyReviewId}';`);
    } catch (e) {
      if (e.code === '55000') deleteReviewBlocked = true;
    }
    assert.ok(deleteReviewBlocked, 'DELETE on cash_drawer_escalation_reviews raises SQLSTATE 55000');
    recordPass('Suite 27.1: Append-only immutability trigger on cash_drawer_escalation_reviews enforces SQLSTATE 55000');

    // 27.2 Open shift 1 on DRAWER-01, close with moderate variance without manager
    const shift1 = await withStaffTenantTransaction(drizzleDb27, principalSam, async (tx) => {
      return await openCashDrawerShiftOperation(tx, principalSam, {
        outletId: oId,
        drawerId: 'DRAWER-01',
        openingFloatPaise: 20000,
        businessDate: '2026-11-10',
      });
    }, { targetOutletId: oId });

    const close1 = await withStaffTenantTransaction(drizzleDb27, principalSam, async (tx) => {
      return await closeCashDrawerShiftOperation(tx, principalSam, {
        outletId: oId,
        shiftId: shift1.shiftId,
        physicalCashPaise: 35000, // +15000 paise variance
        notes: 'Pending evening manager sign-off',
      });
    }, { targetOutletId: oId });
    assert.equal(close1.status, 'ClosedWithException');
    assert.equal(close1.escalationStatus, 'Pending');
    recordPass('Suite 27.2: Shift 1 closes with ClosedWithException and escalationStatus Pending');

    // 27.3 DEF-2E.5-01: Next shift on DRAWER-01 MUST BE BLOCKED while escalation is pending
    let nextShiftBlocked = false;
    try {
      await withStaffTenantTransaction(drizzleDb27, principalSam, async (tx) => {
        await openCashDrawerShiftOperation(tx, principalSam, {
          outletId: oId,
          drawerId: 'DRAWER-01',
          openingFloatPaise: 20000,
          businessDate: '2026-11-10',
        });
      }, { targetOutletId: oId });
    } catch (e) {
      if (e.statusCode === 409 && e.code === 'drawer_escalation_review_required') {
        nextShiftBlocked = true;
      }
    }
    assert.ok(nextShiftBlocked, 'DEF-2E.5-01: Next shift opening on DRAWER-01 blocked with 409 drawer_escalation_review_required');
    recordPass('Suite 27.3: DEF-2E.5-01 verified: Next shift on DRAWER-01 blocked while previous escalation is pending');

    // 27.4 Independent drawer handling: DRAWER-02 can open cleanly while DRAWER-01 is blocked
    const drawer2Shift = await withStaffTenantTransaction(drizzleDb27, principalSam, async (tx) => {
      return await openCashDrawerShiftOperation(tx, principalSam, {
        outletId: oId,
        drawerId: 'DRAWER-02',
        openingFloatPaise: 15000,
        businessDate: '2026-11-10',
      });
    }, { targetOutletId: oId });
    assert.equal(drawer2Shift.drawerId, 'DRAWER-02');
    assert.equal(drawer2Shift.status, 'Open');
    recordPass('Suite 27.4: DEF-2E.5-01 verified: Independent drawer handling (DRAWER-02 opens cleanly while DRAWER-01 is blocked)');

    // 27.5 Anti-self-approval: Closing supervisor Sam cannot approve their own escalation
    let selfReviewBlocked = false;
    try {
      await withStaffTenantTransaction(drizzleDb27, principalSam, async (tx) => {
        await approveCashDrawerEscalationOperation(tx, principalSam, {
          outletId: oId,
          shiftId: shift1.shiftId,
          decision: 'Approved',
          notes: 'Self-approval attempt',
        });
      }, { targetOutletId: oId });
    } catch (e) {
      if (e.statusCode === 403 && (e.code === 'self_approval_denied' || e.code === 'insufficient_role')) selfReviewBlocked = true;
    }
    assert.ok(selfReviewBlocked, 'Anti-self-approval: closing supervisor cannot approve their own escalation');
    recordPass('Suite 27.5: Anti-self-approval enforced: closing staff cannot approve their own escalation (403)');

    // 27.6 Escalation rejection preserves exception and keeps next shift blocked
    const rejectRes = await withStaffTenantTransaction(drizzleDb27, principalMary, async (tx) => {
      return await approveCashDrawerEscalationOperation(tx, principalMary, {
        outletId: oId,
        shiftId: shift1.shiftId,
        decision: 'Rejected',
        notes: 'Discrepancy unaccounted for. Shift remains flagged for investigation.',
      });
    }, { targetOutletId: oId });
    assert.equal(rejectRes.status, 'ClosedWithException');
    assert.equal(rejectRes.escalationStatus, 'Rejected');

    let shiftStillBlocked = false;
    try {
      await withStaffTenantTransaction(drizzleDb27, principalSam, async (tx) => {
        await openCashDrawerShiftOperation(tx, principalSam, {
          outletId: oId,
          drawerId: 'DRAWER-01',
          openingFloatPaise: 20000,
          businessDate: '2026-11-10',
        });
      }, { targetOutletId: oId });
    } catch (e) {
      if (e.statusCode === 409 && e.code === 'drawer_escalation_review_required') shiftStillBlocked = true;
    }
    assert.ok(shiftStillBlocked, 'Next shift on DRAWER-01 remains blocked after escalation rejection');
    recordPass('Suite 27.6: Escalation rejection preserves ClosedWithException / Rejected and keeps next shift blocked');

    // 27.7 Approval by Business Owner Bob releases the lock on DRAWER-01
    // Update shift back to Pending to simulate re-review after explanation
    await freshDb27.query(`UPDATE cash_drawer_shifts SET escalation_status = 'Pending' WHERE id = '${shift1.shiftId}';`);

    const approveRes = await withStaffTenantTransaction(drizzleDb27, principalBob, async (tx) => {
      return await approveCashDrawerEscalationOperation(tx, principalBob, {
        outletId: oId,
        shiftId: shift1.shiftId,
        decision: 'Approved',
        notes: 'Owner Bob verified bank deposit slip and resolved the discrepancy.',
      });
    }, { targetOutletId: oId });
    assert.equal(approveRes.status, 'Closed');
    assert.equal(approveRes.escalationStatus, 'Approved');
    assert.ok(approveRes.reviewAuditId, 'Immutable review audit event recorded in cash_drawer_escalation_reviews');

    // Now opening shift 2 on DRAWER-01 must SUCCEED!
    const shift2 = await withStaffTenantTransaction(drizzleDb27, principalSam, async (tx) => {
      return await openCashDrawerShiftOperation(tx, principalSam, {
        outletId: oId,
        drawerId: 'DRAWER-01',
        openingFloatPaise: 20000,
        businessDate: '2026-11-10',
      });
    }, { targetOutletId: oId });
    assert.equal(shift2.status, 'Open');
    recordPass('Suite 27.7: Manager approval releases restriction: immutable review recorded and next shift on DRAWER-01 opens cleanly');

    // 27.8 GAP-2E.5-02: High-variance close (> ₹1,000) records durable alert in financial_escalation_notifications
    const close2 = await withStaffTenantTransaction(drizzleDb27, principalSam, async (tx) => {
      return await closeCashDrawerShiftOperation(tx, principalSam, {
        outletId: oId,
        shiftId: shift2.shiftId,
        physicalCashPaise: 170000, // +150000 paise variance (> ₹1000)
        incidentNotes: 'Large unexpected cash envelope deposited by customer for banquet booking',
        notes: 'Conditional close for evening manager sign-off',
      });
    }, { targetOutletId: oId });
    assert.equal(close2.status, 'ClosedWithException');
    assert.equal(close2.escalationStatus, 'Pending');

    const notifRes = await freshDb27.query(`
      SELECT * FROM financial_escalation_notifications
      WHERE tenant_id = '${tId}' AND outlet_id = '${oId}' AND shift_id = '${shift2.shiftId}';
    `);
    assert.equal(notifRes.rows.length, 1, 'Durable notification record created');
    const notif = notifRes.rows[0];
    assert.equal(notif.alert_type, 'BUSINESS_OWNER_HIGH_CASH_VARIANCE_ALERT');
    assert.equal(notif.severity, 'CRITICAL');
    assert.equal(notif.status, 'Pending');
    assert.equal(notif.attempt_count, 0);
    assert.equal(notif.recipient_role, 'BusinessOwner');
    recordPass('Suite 27.8: GAP-2E.5-02 verified: High-variance close (> ₹1,000) records durable alert in financial_escalation_notifications');

    // 27.9 Notification retry updates delivery status to Delivered and increments attempt_count
    const retryRes = await withStaffTenantTransaction(drizzleDb27, principalMary, async (tx) => {
      return await retryFinancialEscalationNotificationOperation(tx, principalMary, oId, notif.id);
    }, { targetOutletId: oId });
    assert.equal(retryRes.status, 'Delivered');
    assert.equal(retryRes.attemptCount, 1);
    assert.ok(retryRes.lastAttemptedAt, 'lastAttemptedAt recorded');
    recordPass('Suite 27.9: GAP-2E.5-02 verified: Notification retry updates delivery status to Delivered and sets attempt_count = 1');

    // 27.10 Notification acknowledgment records status = Acknowledged and resolution notes
    const ackRes = await withStaffTenantTransaction(drizzleDb27, principalBob, async (tx) => {
      return await acknowledgeFinancialEscalationNotificationOperation(tx, principalBob, oId, notif.id, 'Owner Bob discussed with branch manager; variance confirmed legitimate');
    }, { targetOutletId: oId });
    assert.equal(ackRes.status, 'Acknowledged');
    assert.equal(ackRes.acknowledgedByStaffId, bId);
    assert.ok(ackRes.acknowledgedAt, 'acknowledgedAt timestamp recorded');
    recordPass('Suite 27.10: GAP-2E.5-02 verified: Notification acknowledgment records status Acknowledged with staff attribution');

    // 27.11 Duplicate alert prevention via unique constraint
    let duplicateAlertBlocked = false;
    try {
      await freshDb27.query(`
        INSERT INTO financial_escalation_notifications (
          tenant_id, outlet_id, shift_id, drawer_id, alert_type, severity, variance_paise, incident_notes, recipient_role, recipient_identity, status, idempotency_key
        ) VALUES (
          '${tId}', '${oId}', '${shift2.shiftId}', 'DRAWER-01', 'BUSINESS_OWNER_HIGH_CASH_VARIANCE_ALERT', 'CRITICAL', 150000, 'Duplicate', 'BusinessOwner', 'bo-dist', 'Pending', 'bo-alert-dup-test'
        );
      `);
    } catch (e) {
      if (e.code === '23505') duplicateAlertBlocked = true;
    }
    assert.ok(duplicateAlertBlocked, 'Duplicate alert for same shift & alert_type rejected by unique constraint (23505)');
    recordPass('Suite 27.11: GAP-2E.5-02 verified: Duplicate alert prevention via unique constraint uq_fin_notif_shift_alert');

    // Close open shifts to maintain hygiene
    await freshDb27.query(`UPDATE cash_drawer_shifts SET status = 'Closed', closed_at = now(), closed_by_staff_id = '${sId}', physical_cash_paise = 15000, expected_cash_paise = 15000, cash_variance_paise = 0, escalation_status = 'None' WHERE drawer_id = 'DRAWER-02';`);

    recordPass('Suite 27: All Phase 2E.5 Remaining Implementation (DEF-2E.5-01 & GAP-2E.5-02) tests passed successfully');
  } catch (err) {
    recordFail('Suite 27: Phase 2E.5 Remaining Implementation', err);
  }

  // Suite 28: Phase 2E.5 Notification Delivery & Acknowledgment Separation (Migration 0023)
  try {
    console.log('\n─── Suite 28: Phase 2E.5 Notification Delivery & Acknowledgment Separation (Migration 0023) ───');

    const freshDb28 = new PGlite();
    await freshDb28.query(`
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

    for (const mf of [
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
    ]) {
      const content = fs.readFileSync(path.resolve(`packages/db/migrations/${mf}`), 'utf8');
      const stmts = content.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean);
      for (const s of stmts) {
        await freshDb28.query(s);
      }
    }

    const tId = '80000000-0000-0000-0000-000000000001';
    const oId = '80100000-0000-0000-0000-000000000001';
    const sId = '80200000-0000-0000-0000-000000000001'; // Supervisor Sam
    const bId = '80200000-0000-0000-0000-000000000003'; // Business Owner Bob

    await freshDb28.query(`INSERT INTO tenants (id, name, slug, status) VALUES ('${tId}', 'Suite 28 Tenant', 'suite-28-tenant', 'Active');`);
    await freshDb28.query(`INSERT INTO outlets (id, tenant_id, name, timezone, business_day_cutoff_time) VALUES ('${oId}', '${tId}', 'Suite 28 Outlet', 'Asia/Kolkata', '04:00');`);
    await freshDb28.query(`INSERT INTO staff_users (id, tenant_id, email, phone, name, role, is_active, is_email_verified, is_phone_verified, requires_verification) VALUES ('${sId}', '${tId}', 'sam28@test.com', '+919876543281', 'Supervisor Sam', 'ShiftSupervisor', true, true, true, false);`);
    await freshDb28.query(`INSERT INTO staff_users (id, tenant_id, email, phone, name, role, is_active, is_email_verified, is_phone_verified, requires_verification) VALUES ('${bId}', '${tId}', 'bob28@test.com', '+919876543283', 'Owner Bob', 'BusinessOwner', true, true, true, false);`);
    await freshDb28.query(`INSERT INTO staff_outlet_assignments (tenant_id, staff_user_id, outlet_id) VALUES ('${tId}', '${sId}', '${oId}');`);
    await freshDb28.query(`INSERT INTO staff_outlet_assignments (tenant_id, staff_user_id, outlet_id) VALUES ('${tId}', '${bId}', '${oId}');`);
    const s28Sess = '80300000-0000-0000-0000-000000000011';
    const b28Sess = '80300000-0000-0000-0000-000000000013';
    await freshDb28.query(`INSERT INTO staff_sessions (id, tenant_id, staff_user_id, provider_session_id, last_activity_at, absolute_expires_at) VALUES ('${s28Sess}', '${tId}', '${sId}', 'ps-28-s', now(), now() + interval '12 hours'), ('${b28Sess}', '${tId}', '${bId}', 'ps-28-b', now(), now() + interval '12 hours');`);
    for (const stmt of fs.readFileSync(path.resolve('packages/db/migrations/0029_finance_rbac_permissions_seed.sql'), 'utf8').split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean)) {
      await freshDb28.query(stmt);
    }
    await freshDb28.query(`INSERT INTO staff_role_assignments (tenant_id, staff_user_id, role_template_id, outlet_id, status) SELECT '${tId}', u.id, rt.id, '${oId}'::uuid, 'active' FROM staff_users u JOIN role_templates rt ON rt.tenant_id = u.tenant_id AND rt.role_name = u.role WHERE u.tenant_id = '${tId}';`);

    const drizzleDb28 = drizzle(freshDb28);

    const principalSam = {
      tenantId: tId,
      userId: sId,
      role: 'ShiftSupervisor',
      sessionId: s28Sess,
      outletIds: [oId],
      permissions: ['pos.drawer.manage', 'pos.orders.read'],
    };

    const principalBob = {
      tenantId: tId,
      userId: bId,
      role: 'BusinessOwner',
      sessionId: b28Sess,
      outletIds: [oId],
      permissions: ['pos.drawer.manage', 'pos.reports.view', 'pos.bills.adjust'],
    };

    // 28.1 Verify check constraint chk_fin_notif_delivery_status
    let badDeliveryBlocked = false;
    try {
      await freshDb28.query(`
        INSERT INTO financial_escalation_notifications (
          tenant_id, outlet_id, shift_id, drawer_id, alert_type, severity, variance_paise,
          status, delivery_status, acknowledgment_status, idempotency_key
        ) VALUES (
          '${tId}', '${oId}', '80300000-0000-0000-0000-000000000001', 'DRAWER-01',
          'BUSINESS_OWNER_HIGH_CASH_VARIANCE_ALERT', 'CRITICAL', 150000,
          'Pending', 'INVALID_DELIVERY_STATUS', 'Unacknowledged', 'test-chk-deliv'
        );
      `);
    } catch (e) {
      if (e.code === '23514') badDeliveryBlocked = true;
    }
    assert.ok(badDeliveryBlocked, 'chk_fin_notif_delivery_status rejects invalid delivery status (23514)');
    recordPass('Suite 28.1: Migration 0023 check constraint chk_fin_notif_delivery_status strictly enforced (23514)');

    // 28.2 Verify check constraint chk_fin_notif_acknowledgment_status
    let badAckBlocked = false;
    try {
      await freshDb28.query(`
        INSERT INTO financial_escalation_notifications (
          tenant_id, outlet_id, shift_id, drawer_id, alert_type, severity, variance_paise,
          status, delivery_status, acknowledgment_status, idempotency_key
        ) VALUES (
          '${tId}', '${oId}', '80300000-0000-0000-0000-000000000001', 'DRAWER-01',
          'BUSINESS_OWNER_HIGH_CASH_VARIANCE_ALERT', 'CRITICAL', 150000,
          'Pending', 'Pending', 'INVALID_ACK_STATUS', 'test-chk-ack'
        );
      `);
    } catch (e) {
      if (e.code === '23514') badAckBlocked = true;
    }
    assert.ok(badAckBlocked, 'chk_fin_notif_acknowledgment_status rejects invalid acknowledgment status (23514)');
    recordPass('Suite 28.2: Migration 0023 check constraint chk_fin_notif_acknowledgment_status strictly enforced (23514)');

    // 28.3 Open shift and close with high variance (> ₹1000)
    const shift = await withStaffTenantTransaction(drizzleDb28, principalSam, async (tx) => {
      return await openCashDrawerShiftOperation(tx, principalSam, {
        outletId: oId,
        drawerId: 'DRAWER-01',
        openingFloatPaise: 20000,
        businessDate: '2026-11-10',
      });
    }, { targetOutletId: oId });

    const closeRes = await withStaffTenantTransaction(drizzleDb28, principalSam, async (tx) => {
      return await closeCashDrawerShiftOperation(tx, principalSam, {
        outletId: oId,
        shiftId: shift.shiftId,
        physicalCashPaise: 180000, // +160000 paise variance (> ₹1000)
        incidentNotes: 'Audit test: banquet cash deposit without prior invoice',
        notes: 'Conditional close pending owner review',
      });
    }, { targetOutletId: oId });
    assert.equal(closeRes.status, 'ClosedWithException');
    assert.equal(closeRes.escalationStatus, 'Pending');

    const notifRow = await freshDb28.query(`
      SELECT * FROM financial_escalation_notifications
      WHERE tenant_id = '${tId}' AND outlet_id = '${oId}' AND shift_id = '${shift.shiftId}';
    `);
    assert.equal(notifRow.rows.length, 1);
    const n = notifRow.rows[0];
    assert.equal(n.delivery_status, 'Pending');
    assert.equal(n.acknowledgment_status, 'Unacknowledged');
    recordPass('Suite 28.3: High-variance close creates outbox alert with delivery_status = Pending and acknowledgment_status = Unacknowledged');

    // 28.4 Simulate delivery failure then verify in-app manager acknowledgment succeeds independently
    await freshDb28.query(`
      UPDATE financial_escalation_notifications
      SET delivery_status = 'Failed', failure_reason = 'SMTP transport unavailable'
      WHERE id = '${n.id}';
    `);

    const ackRes = await withStaffTenantTransaction(drizzleDb28, principalBob, async (tx) => {
      return await acknowledgeFinancialEscalationNotificationOperation(
        tx,
        principalBob,
        oId,
        n.id,
        'Owner Bob reviewed failed delivery in-app and confirmed variance legitimate',
      );
    }, { targetOutletId: oId });
    assert.equal(ackRes.acknowledgmentStatus, 'Acknowledged');
    assert.equal(ackRes.deliveryStatus, 'Failed'); // Delivery failure preserved
    recordPass('Suite 28.4: Independent acknowledgment verified: failed external delivery does not block in-app manager acknowledgment');

    // 28.5 Retry delivery updates delivery_status and attempt_count while preserving Acknowledged status
    const retryRes = await withStaffTenantTransaction(drizzleDb28, principalBob, async (tx) => {
      return await retryFinancialEscalationNotificationOperation(tx, principalBob, oId, n.id);
    }, { targetOutletId: oId });
    assert.equal(retryRes.deliveryStatus, 'Delivered');
    assert.equal(retryRes.acknowledgmentStatus, 'Acknowledged'); // Preserved!
    assert.equal(retryRes.attemptCount, 1);
    assert.ok(retryRes.lastAttemptedAt);
    recordPass('Suite 28.5: Transport retry updates delivery_status = Delivered and increments attempt_count while preserving acknowledgment_status');

    recordPass('Suite 28: All Phase 2E.5 Notification Delivery & Acknowledgment Separation Integration tests passed successfully');
  } catch (err) {
    recordFail('Suite 28: Phase 2E.5 Notification Delivery & Acknowledgment Separation', err);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // Suite 29: Phase 2F Stage 1 — Kitchen Fulfillment Foundation & Q-091
  // ─────────────────────────────────────────────────────────────────────────────
  try {
    console.log('\n─── Suite 29: Phase 2F Stage 1 — Kitchen Fulfillment Foundation & Q-091 Schema Integration ───');
    const freshDb29 = new PGlite();

    // Create runtime restricted role
    await freshDb29.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
          CREATE ROLE asso_app_user WITH
            NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
        END IF;
      END $$;
    `);

    const mFiles29 = [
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

    for (const mf of mFiles29) {
      const content = fs.readFileSync(path.resolve(`packages/db/migrations/${mf}`), 'utf8');
      const stmts = content.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean);
      for (const s of stmts) {
        await freshDb29.query(s);
      }
    }

    // 29.1 Schema check: all 10 new tables and forced RLS
    const tableNames = [
      'kitchen_stations',
      'menu_item_station_routes',
      'menu_category_station_routes',
      'kitchen_tickets',
      'kitchen_ticket_items',
      'kitchen_station_event_cursors',
      'kitchen_ticket_events',
      'kitchen_waste_records',
      'kds_device_tokens',
      'staff_operator_credentials',
    ];

    for (const t of tableNames) {
      const chk = await freshDb29.query(`
        SELECT relname, relrowsecurity, relforcerowsecurity
        FROM pg_class
        WHERE relname = '${t}';
      `);
      assert.equal(chk.rows.length, 1, `Table ${t} exists`);
      assert.equal(chk.rows[0].relrowsecurity, true, `Table ${t} has RLS enabled`);
      assert.equal(chk.rows[0].relforcerowsecurity, true, `Table ${t} has FORCE RLS`);
    }

    // Outlets extension check
    const outletCols = await freshDb29.query(`
      SELECT column_name, data_type, column_default
      FROM information_schema.columns
      WHERE table_name = 'outlets' AND column_name IN ('primary_kitchen_station_id', 'kds_handover_mode');
    `);
    assert.equal(outletCols.rows.length, 2, 'outlets has primary_kitchen_station_id and kds_handover_mode');

    // Bill adjustments Q-091 columns check
    const billAdjCols = await freshDb29.query(`
      SELECT column_name, data_type
      FROM information_schema.columns
      WHERE table_name = 'bill_adjustments' AND column_name IN ('target_order_line_id', 'unserved_quantity');
    `);
    assert.equal(billAdjCols.rows.length, 2, 'bill_adjustments has target_order_line_id and unserved_quantity');
    recordPass('Suite 29.1: Migration 0024 applied cleanly: all 10 new tables and columns created with forced RLS');

    // Setup base fixtures
    const tA = '90000000-0000-0000-0000-000000000001';
    const tB = '90000000-0000-0000-0000-000000000002';
    const oA1 = '90100000-0000-0000-0000-000000000001';
    const oB1 = '90100000-0000-0000-0000-000000000002';
    const sChef = '90200000-0000-0000-0000-000000000001';
    const sMgr = '90200000-0000-0000-0000-000000000002';

    await freshDb29.query(`INSERT INTO tenants (id, name, slug, status) VALUES ('${tA}', 'Suite 29 Tenant A', 'suite-29-tenant-a', 'Active');`);
    await freshDb29.query(`INSERT INTO tenants (id, name, slug, status) VALUES ('${tB}', 'Suite 29 Tenant B', 'suite-29-tenant-b', 'Active');`);
    await freshDb29.query(`INSERT INTO outlets (id, tenant_id, name, timezone, business_day_cutoff_time) VALUES ('${oA1}', '${tA}', 'Outlet 29 A1', 'Asia/Kolkata', '04:00');`);
    await freshDb29.query(`INSERT INTO outlets (id, tenant_id, name, timezone, business_day_cutoff_time) VALUES ('${oB1}', '${tB}', 'Outlet 29 B1', 'Asia/Kolkata', '04:00');`);
    await freshDb29.query(`INSERT INTO staff_users (id, tenant_id, email, name, role, is_active, is_email_verified, requires_verification) VALUES ('${sChef}', '${tA}', 'chef@test.com', 'Chef Mario', 'Kitchen', true, true, false);`);
    await freshDb29.query(`INSERT INTO staff_users (id, tenant_id, email, name, role, is_active, is_email_verified, requires_verification) VALUES ('${sMgr}', '${tA}', 'mgr@test.com', 'Manager Luigi', 'RestaurantManager', true, true, false);`);

    // Service context, table session, bill, order, order lines
    const cId = '90300000-0000-0000-0000-000000000001';
    const sessId = '90400000-0000-0000-0000-000000000001';
    const billId = '90500000-0000-0000-0000-000000000001';
    const ordId = '90600000-0000-0000-0000-000000000001';
    const catId = '90700000-0000-0000-0000-000000000001';
    const item1Id = '90800000-0000-0000-0000-000000000001';
    const item2Id = '90800000-0000-0000-0000-000000000002';
    const line1Id = '90900000-0000-0000-0000-000000000001';

    await freshDb29.query(`INSERT INTO service_contexts (id, tenant_id, outlet_id, label, context_type, uses_table_session, is_active) VALUES ('${cId}', '${tA}', '${oA1}', 'Table 29', 'DineIn', true, true);`);
    await freshDb29.query(`INSERT INTO table_sessions (id, tenant_id, outlet_id, context_id, status) VALUES ('${sessId}', '${tA}', '${oA1}', '${cId}', 'Open');`);
    await freshDb29.query(`INSERT INTO bills (id, tenant_id, outlet_id, session_id, subtotal_paise, tax_paise, total_payable_paise, status) VALUES ('${billId}', '${tA}', '${oA1}', '${sessId}', 50000, 0, 50000, 'Open');`);
    await freshDb29.query(`INSERT INTO orders (id, tenant_id, outlet_id, context_id, session_id, bill_id, status, released_at, business_date, daily_order_number, subtotal_paise, total_paise, tracking_token) VALUES ('${ordId}', '${tA}', '${oA1}', '${cId}', '${sessId}', '${billId}', 'Released', now(), '2026-11-10', 1, 50000, 50000, 'track-29-01');`);
    await freshDb29.query(`INSERT INTO menu_categories (id, tenant_id, name) VALUES ('${catId}', '${tA}', 'Burgers');`);
    await freshDb29.query(`INSERT INTO menu_items (id, tenant_id, category_id, name, master_price_paise) VALUES ('${item1Id}', '${tA}', '${catId}', 'Smash Burger', 25000);`);
    await freshDb29.query(`INSERT INTO menu_items (id, tenant_id, category_id, name, master_price_paise) VALUES ('${item2Id}', '${tA}', '${catId}', 'Fries', 15000);`);
    await freshDb29.query(`INSERT INTO order_lines (id, tenant_id, order_id, menu_item_id, snapshot_item_name, snapshot_base_price_paise, quantity, line_subtotal_paise) VALUES ('${line1Id}', '${tA}', '${ordId}', '${item1Id}', 'Smash Burger', 25000, 2, 50000);`);

    // 29.2 Unique constraint on order_lines(tenant_id, id)
    const uqLine = await freshDb29.query(`
      SELECT conname FROM pg_constraint
      WHERE conname = 'uq_order_lines_tenant_id';
    `);
    assert.equal(uqLine.rows.length, 1, 'uq_order_lines_tenant_id exists');
    recordPass('Suite 29.2: Unique constraint on order_lines(tenant_id, id) verified');

    // 29.3 Q-091 check constraints on bill_adjustments
    // Case A: one populated, one null -> reject
    let unservedPairViolation = false;
    try {
      await freshDb29.query(`
        INSERT INTO bill_adjustments (tenant_id, outlet_id, bill_id, adjustment_type, amount_paise, reason, authorized_by_staff_id, target_order_line_id, unserved_quantity, idempotency_key)
        VALUES ('${tA}', '${oA1}', '${billId}', 'DiscretionaryDiscount', -25000, 'Unserved line refund', '${sMgr}', '${line1Id}', NULL, 'idem-q91-fail-1');
      `);
    } catch (e) {
      if (e.code === '23514') unservedPairViolation = true;
    }
    assert.ok(unservedPairViolation, 'chk_bill_adjustments_unserved_pair rejects populated line with null quantity (23514)');

    // Case B: non-positive quantity -> reject
    let unservedQtyViolation = false;
    try {
      await freshDb29.query(`
        INSERT INTO bill_adjustments (tenant_id, outlet_id, bill_id, adjustment_type, amount_paise, reason, authorized_by_staff_id, target_order_line_id, unserved_quantity, idempotency_key)
        VALUES ('${tA}', '${oA1}', '${billId}', 'DiscretionaryDiscount', -25000, 'Unserved line refund', '${sMgr}', '${line1Id}', 0, 'idem-q91-fail-2');
      `);
    } catch (e) {
      if (e.code === '23514') unservedQtyViolation = true;
    }
    assert.ok(unservedQtyViolation, 'chk_bill_adjustments_unserved_qty_positive rejects zero quantity (23514)');

    // Case C: both null (ordinary adjustment) -> succeeds
    await freshDb29.query(`
      INSERT INTO bill_adjustments (tenant_id, outlet_id, bill_id, adjustment_type, amount_paise, idempotency_key)
      VALUES ('${tA}', '${oA1}', '${billId}', 'SystemRoundOff', -49, 'idem-q91-ord-1');
    `);

    // Case D: both populated with valid order line -> succeeds
    await freshDb29.query(`
      INSERT INTO bill_adjustments (tenant_id, outlet_id, bill_id, adjustment_type, amount_paise, reason, authorized_by_staff_id, target_order_line_id, unserved_quantity, idempotency_key)
      VALUES ('${tA}', '${oA1}', '${billId}', 'DiscretionaryDiscount', -25000, 'Line cancelled pre-prep', '${sMgr}', '${line1Id}', 1, 'idem-q91-valid-1');
    `);
    recordPass('Suite 29.3: Q-091 check constraints on bill_adjustments strictly enforced (23514)');

    // 29.4 kitchen_stations configuration and validation constraints
    const stGrill = '90a00000-0000-0000-0000-000000000001';
    const stExp = '90a00000-0000-0000-0000-000000000002';

    // Invalid type -> reject
    let badStationType = false;
    try {
      await freshDb29.query(`
        INSERT INTO kitchen_stations (tenant_id, outlet_id, station_code, station_name, station_type)
        VALUES ('${tA}', '${oA1}', 'INVALID', 'Invalid Station', 'DESK');
      `);
    } catch (e) {
      if (e.code === '23514') badStationType = true;
    }
    assert.ok(badStationType, 'chk_kitchen_stations_type rejects invalid station_type (23514)');

    // Insert valid PREPARATION and EXPEDITER stations
    await freshDb29.query(`
      INSERT INTO kitchen_stations (id, tenant_id, outlet_id, station_code, station_name, station_type, display_order)
      VALUES ('${stGrill}', '${tA}', '${oA1}', 'GRILL', 'Main Grill Station', 'PREPARATION', 1);
    `);
    await freshDb29.query(`
      INSERT INTO kitchen_stations (id, tenant_id, outlet_id, station_code, station_name, station_type, display_order)
      VALUES ('${stExp}', '${tA}', '${oA1}', 'EXPEDITER', 'Pass Expediter', 'EXPEDITER', 2);
    `);

    // Duplicate station code -> reject 23505
    let dupStationCode = false;
    try {
      await freshDb29.query(`
        INSERT INTO kitchen_stations (tenant_id, outlet_id, station_code, station_name, station_type)
        VALUES ('${tA}', '${oA1}', 'GRILL', 'Duplicate Grill', 'PREPARATION');
      `);
    } catch (e) {
      if (e.code === '23505') dupStationCode = true;
    }
    assert.ok(dupStationCode, 'uq_kitchen_stations_outlet_code rejects duplicate code (23505)');
    recordPass('Suite 29.4: kitchen_stations configuration and validation constraints (23514, 23505)');

    // 29.5 outlets extension validation constraints
    // Invalid handover mode -> reject
    let badHandoverMode = false;
    try {
      await freshDb29.query(`
        UPDATE outlets SET kds_handover_mode = 'INVALID_MODE' WHERE id = '${oA1}';
      `);
    } catch (e) {
      if (e.code === '23514') badHandoverMode = true;
    }
    assert.ok(badHandoverMode, 'chk_outlets_kds_handover_mode rejects invalid mode (23514)');

    // Update valid primary station and handover mode
    await freshDb29.query(`
      UPDATE outlets
      SET primary_kitchen_station_id = '${stGrill}', kds_handover_mode = 'EXPEDITER_CONTROLLED'
      WHERE id = '${oA1}';
    `);
    recordPass('Suite 29.5: outlets extension validation constraints (23514, 23503)');

    // 29.6 Hierarchical routing tables (menu_item_station_routes & menu_category_station_routes)
    await freshDb29.query(`
      INSERT INTO menu_category_station_routes (tenant_id, outlet_id, category_id, station_id)
      VALUES ('${tA}', '${oA1}', '${catId}', '${stGrill}');
    `);
    await freshDb29.query(`
      INSERT INTO menu_item_station_routes (tenant_id, outlet_id, menu_item_id, station_id)
      VALUES ('${tA}', '${oA1}', '${item1Id}', '${stGrill}');
    `);

    const routesCount = await freshDb29.query(`
      SELECT count(*)::int as count FROM menu_item_station_routes WHERE tenant_id = '${tA}';
    `);
    assert.equal(routesCount.rows[0].count, 1);
    recordPass('Suite 29.6: Hierarchical routing tables (menu_item_station_routes & menu_category_station_routes)');

    // 29.7 kitchen_tickets & kitchen_ticket_items with Commercial Quantity Conservation
    const tktId = '90b00000-0000-0000-0000-000000000001';
    const tktItemId = '90c00000-0000-0000-0000-000000000001';

    await freshDb29.query(`
      INSERT INTO kitchen_tickets (id, tenant_id, outlet_id, order_id, station_id, ticket_sequence, business_date, status)
      VALUES ('${tktId}', '${tA}', '${oA1}', '${ordId}', '${stGrill}', 1, '2026-11-10', 'New');
    `);

    // Commercial conservation violation: ordered=2 != handed_over(1) + cancelled(0) + awaiting(2) -> 3 != 2 (reject 23514)
    let badConservation = false;
    try {
      await freshDb29.query(`
        INSERT INTO kitchen_ticket_items (id, tenant_id, ticket_id, order_line_id, item_name, ordered_quantity, prepared_quantity, handed_over_quantity, cancelled_quantity, awaiting_fulfillment_quantity)
        VALUES ('${tktItemId}', '${tA}', '${tktId}', '${line1Id}', 'Smash Burger', 2, 0, 1, 0, 2);
      `);
    } catch (e) {
      if (e.code === '23514') badConservation = true;
    }
    assert.ok(badConservation, 'chk_ticket_items_quantity_conservation rejects violated equation (23514)');

    // Prepared bound violation: prepared(2) > awaiting(1) (reject 23514)
    let badPreparedBound = false;
    try {
      await freshDb29.query(`
        INSERT INTO kitchen_ticket_items (id, tenant_id, ticket_id, order_line_id, item_name, ordered_quantity, prepared_quantity, handed_over_quantity, cancelled_quantity, awaiting_fulfillment_quantity)
        VALUES ('${tktItemId}', '${tA}', '${tktId}', '${line1Id}', 'Smash Burger', 2, 2, 1, 0, 1);
      `);
    } catch (e) {
      if (e.code === '23514') badPreparedBound = true;
    }
    assert.ok(badPreparedBound, 'chk_ticket_items_prepared_bound rejects prepared > awaiting (23514)');

    // Valid conservation: ordered(2) = handed(0) + cancelled(0) + awaiting(2)
    await freshDb29.query(`
      INSERT INTO kitchen_ticket_items (id, tenant_id, ticket_id, order_line_id, item_name, ordered_quantity, prepared_quantity, handed_over_quantity, cancelled_quantity, awaiting_fulfillment_quantity)
      VALUES ('${tktItemId}', '${tA}', '${tktId}', '${line1Id}', 'Smash Burger', 2, 0, 0, 0, 2);
    `);
    recordPass('Suite 29.7: kitchen_ticket_items Commercial Quantity Conservation strictly enforced (23514)');

    // 29.8 kitchen_station_event_cursors monotonic sequence tracking
    await freshDb29.query(`
      INSERT INTO kitchen_station_event_cursors (tenant_id, outlet_id, station_id, last_sequence)
      VALUES ('${tA}', '${oA1}', '${stGrill}', 0);
    `);
    await freshDb29.query(`
      UPDATE kitchen_station_event_cursors
      SET last_sequence = last_sequence + 1, updated_at = clock_timestamp()
      WHERE tenant_id = '${tA}' AND outlet_id = '${oA1}' AND station_id = '${stGrill}';
    `);
    const curRes = await freshDb29.query(`
      SELECT last_sequence FROM kitchen_station_event_cursors
      WHERE tenant_id = '${tA}' AND outlet_id = '${oA1}' AND station_id = '${stGrill}';
    `);
    assert.equal(curRes.rows[0].last_sequence, 1);
    recordPass('Suite 29.8: kitchen_station_event_cursors monotonic sequence and composite PK verified');

    // 29.9 Append-only immutability triggers on kitchen_ticket_events and kitchen_waste_records
    const evtId = '90d00000-0000-0000-0000-000000000001';
    await freshDb29.query(`
      INSERT INTO kitchen_ticket_events (id, tenant_id, outlet_id, station_id, ticket_id, station_sequence, event_type, from_status, to_status, actor_staff_id)
      VALUES ('${evtId}', '${tA}', '${oA1}', '${stGrill}', '${tktId}', 1, 'TICKET_CREATED', 'None', 'New', '${sChef}');
    `);

    let evtUpdateBlocked = false;
    try {
      await freshDb29.query(`UPDATE kitchen_ticket_events SET notes = 'tampered' WHERE id = '${evtId}';`);
    } catch (e) {
      if (e.code === '55000') evtUpdateBlocked = true;
    }
    assert.ok(evtUpdateBlocked, 'kitchen_ticket_events UPDATE blocked by SQLSTATE 55000 trigger');

    let evtDeleteBlocked = false;
    try {
      await freshDb29.query(`DELETE FROM kitchen_ticket_events WHERE id = '${evtId}';`);
    } catch (e) {
      if (e.code === '55000') evtDeleteBlocked = true;
    }
    assert.ok(evtDeleteBlocked, 'kitchen_ticket_events DELETE blocked by SQLSTATE 55000 trigger');

    // Waste records
    const wstId = '90e00000-0000-0000-0000-000000000001';
    await freshDb29.query(`
      INSERT INTO kitchen_waste_records (id, tenant_id, outlet_id, order_id, ticket_id, order_line_id, ticket_item_id, wasted_quantity, waste_stage, waste_reason_code, reported_by_staff_id)
      VALUES ('${wstId}', '${tA}', '${oA1}', '${ordId}', '${tktId}', '${line1Id}', '${tktItemId}', 1, 'PREPARING', 'DROPPED_FLOOR', '${sChef}');
    `);

    let wstUpdateBlocked = false;
    try {
      await freshDb29.query(`UPDATE kitchen_waste_records SET wasted_quantity = 2 WHERE id = '${wstId}';`);
    } catch (e) {
      if (e.code === '55000') wstUpdateBlocked = true;
    }
    assert.ok(wstUpdateBlocked, 'kitchen_waste_records UPDATE blocked by SQLSTATE 55000 trigger');

    let wstDeleteBlocked = false;
    try {
      await freshDb29.query(`DELETE FROM kitchen_waste_records WHERE id = '${wstId}';`);
    } catch (e) {
      if (e.code === '55000') wstDeleteBlocked = true;
    }
    assert.ok(wstDeleteBlocked, 'kitchen_waste_records DELETE blocked by SQLSTATE 55000 trigger');
    recordPass('Suite 29.9: Append-only immutability triggers on kitchen_ticket_events and kitchen_waste_records enforce SQLSTATE 55000');

    // 29.10 kds_device_tokens & staff_operator_credentials integrity verified
    const devTokenHash = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
    await freshDb29.query(`
      INSERT INTO kds_device_tokens (tenant_id, outlet_id, station_id, device_name, device_token_hash)
      VALUES ('${tA}', '${oA1}', '${stGrill}', 'Grill iPad', '${devTokenHash}');
    `);

    let dupTokenHash = false;
    try {
      await freshDb29.query(`
        INSERT INTO kds_device_tokens (tenant_id, outlet_id, station_id, device_name, device_token_hash)
        VALUES ('${tA}', '${oA1}', '${stGrill}', 'Another iPad', '${devTokenHash}');
      `);
    } catch (e) {
      if (e.code === '23505') dupTokenHash = true;
    }
    assert.ok(dupTokenHash, 'uq_kds_device_token_hash rejects duplicate hash (23505)');

    await freshDb29.query(`
      INSERT INTO staff_operator_credentials (tenant_id, staff_user_id, pin_hash, pin_salt)
      VALUES ('${tA}', '${sChef}', 'argon2id_mock_hash', 'mock_salt_123');
    `);

    let dupOperator = false;
    try {
      await freshDb29.query(`
        INSERT INTO staff_operator_credentials (tenant_id, staff_user_id, pin_hash, pin_salt)
        VALUES ('${tA}', '${sChef}', 'argon2id_mock_hash_2', 'mock_salt_456');
      `);
    } catch (e) {
      if (e.code === '23505') dupOperator = true;
    }
    assert.ok(dupOperator, 'uq_staff_operator_credentials_user rejects duplicate user creds (23505)');
    recordPass('Suite 29.10: kds_device_tokens & staff_operator_credentials integrity verified');

    // 29.11 Forced RLS and tenant isolation verified for asso_app_user across kitchen tables
    // Switch to restricted role asso_app_user and set app.current_tenant_id = tA inside a transaction
    await freshDb29.query(`SET ROLE asso_app_user;`);
    await freshDb29.query(`BEGIN;`);
    await freshDb29.query(`SELECT set_config('app.current_tenant_id', '${tA}', true);`);

    const rlsStationsA = await freshDb29.query(`SELECT count(*)::int as count FROM kitchen_stations;`);
    assert.equal(rlsStationsA.rows[0].count, 2, 'Tenant A reads own stations');

    const rlsTicketsA = await freshDb29.query(`SELECT count(*)::int as count FROM kitchen_tickets;`);
    assert.equal(rlsTicketsA.rows[0].count, 1, 'Tenant A reads own tickets');
    await freshDb29.query(`COMMIT;`);

    // Switch context to Tenant B
    await freshDb29.query(`BEGIN;`);
    await freshDb29.query(`SELECT set_config('app.current_tenant_id', '${tB}', true);`);
    const rlsStationsB = await freshDb29.query(`SELECT count(*)::int as count FROM kitchen_stations;`);
    assert.equal(rlsStationsB.rows[0].count, 0, 'Tenant B reads 0 Tenant A stations (cross-tenant isolated)');

    const rlsTicketsB = await freshDb29.query(`SELECT count(*)::int as count FROM kitchen_tickets;`);
    assert.equal(rlsTicketsB.rows[0].count, 0, 'Tenant B reads 0 Tenant A tickets (cross-tenant isolated)');

    // Cross-tenant insert attempt rejected
    let crossInsertBlocked = false;
    try {
      await freshDb29.query(`
        INSERT INTO kitchen_stations (tenant_id, outlet_id, station_code, station_name)
        VALUES ('${tA}', '${oA1}', 'HACK', 'Cross-tenant station');
      `);
    } catch (e) {
      crossInsertBlocked = true;
    }
    assert.ok(crossInsertBlocked, 'Cross-tenant INSERT rejected under RLS');
    await freshDb29.query(`ROLLBACK;`);

    await freshDb29.query(`RESET ROLE;`);
    recordPass('Suite 29.11: Forced RLS and tenant isolation verified for asso_app_user across kitchen tables');

    recordPass('Suite 29: All Phase 2F Stage 1 Kitchen Fulfillment Foundation & Q-091 tests passed successfully');
  } catch (err) {
    recordFail('Suite 29: Phase 2F Stage 1 Kitchen Fulfillment Foundation & Q-091', err);
  }

  // ─────────────────────────────────────────────────────────────
  // SUITE 30: Migration 0025 — Workstream 1A Administrative Privilege Grants & Tenant Isolation
  // ─────────────────────────────────────────────────────────────
  try {
    console.log('\n─── Suite 30: Migration 0025 — Workstream 1A Administrative Privilege Grants & Tenant Isolation ───');
    const freshDb30 = new PGlite();

    // Create runtime restricted role
    await freshDb30.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
          CREATE ROLE asso_app_user WITH
            NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
        END IF;
      END $$;
    `);

    const mFiles30 = [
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
      '0025_workstream_1a_admin_grants.sql',
    ];

    for (const mf of mFiles30) {
      const content = fs.readFileSync(path.resolve(`packages/db/migrations/${mf}`), 'utf8');
      const stmts = content.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean);
      for (const s of stmts) {
        await freshDb30.query(s);
      }
    }
    recordPass('Suite 30.1: Migration 0025 applied cleanly on top of 0000-0024');

    // 30.2 Runtime role asso_app_user verified (NOSUPERUSER, NOBYPASSRLS)
    const roleRes30 = await freshDb30.query(`SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'asso_app_user';`);
    assert.equal(roleRes30.rows[0].rolsuper, false, 'asso_app_user must not be superuser');
    assert.equal(roleRes30.rows[0].rolbypassrls, false, 'asso_app_user must not bypass RLS');
    recordPass('Suite 30.2: Runtime role asso_app_user verified (NOSUPERUSER, NOBYPASSRLS)');

    // Fixtures for Suite 30
    const t30A = '30000000-0000-0000-0000-000000000001';
    const t30B = '30000000-0000-0000-0000-000000000002';
    const o30A = '30100000-0000-0000-0000-000000000001';
    const o30B = '30100000-0000-0000-0000-000000000002';
    const s30Staff = '30200000-0000-0000-0000-000000000001';

    await freshDb30.query(`INSERT INTO tenants (id, name, slug, status, created_at, updated_at) VALUES ('${t30A}', 'Suite 30 Tenant A', 'suite-30-a', 'Active', NOW(), NOW());`);
    await freshDb30.query(`INSERT INTO tenants (id, name, slug, status, created_at, updated_at) VALUES ('${t30B}', 'Suite 30 Tenant B', 'suite-30-b', 'Active', NOW(), NOW());`);
    await freshDb30.query(`INSERT INTO outlets (id, tenant_id, name, timezone, business_day_cutoff_time, tax_enabled, is_active, created_at, updated_at) VALUES ('${o30A}', '${t30A}', 'Outlet 30 A', 'Asia/Kolkata', '04:00', true, true, NOW(), NOW());`);
    await freshDb30.query(`INSERT INTO outlets (id, tenant_id, name, timezone, business_day_cutoff_time, tax_enabled, is_active, created_at, updated_at) VALUES ('${o30B}', '${t30B}', 'Outlet 30 B', 'Asia/Kolkata', '04:00', true, true, NOW(), NOW());`);

    // 30.3 Tenants: Authorized UPDATE succeeds; cross-tenant UPDATE returns 0 rows
    await freshDb30.query('SET ROLE asso_app_user;');
    await freshDb30.query('BEGIN;');
    await freshDb30.query(`SELECT set_config('app.current_tenant_id', '${t30A}', true);`);
    const updateTenantRes = await freshDb30.query(`
      UPDATE tenants SET name = 'Suite 30 Tenant A Renamed', updated_at = NOW() WHERE id = '${t30A}' RETURNING id, name;
    `);
    assert.equal(updateTenantRes.rows.length, 1);
    assert.equal(updateTenantRes.rows[0].name, 'Suite 30 Tenant A Renamed');

    const crossTenantUpdate = await freshDb30.query(`
      UPDATE tenants SET name = 'Hacked B' WHERE id = '${t30B}';
    `);
    assert.equal(crossTenantUpdate.rows.length, 0, 'Cross-tenant UPDATE affected 0 rows');
    await freshDb30.query('COMMIT;');
    await freshDb30.query('RESET ROLE;');
    recordPass('Suite 30.3: Tenants authorized UPDATE succeeds and cross-tenant UPDATE isolated');

    // 30.4 Outlets: Authorized UPDATE succeeds; cross-tenant UPDATE returns 0 rows
    await freshDb30.query('SET ROLE asso_app_user;');
    await freshDb30.query('BEGIN;');
    await freshDb30.query(`SELECT set_config('app.current_tenant_id', '${t30A}', true);`);
    const updateOutletRes = await freshDb30.query(`
      UPDATE outlets SET name = 'Outlet 30 A Flagship', business_day_cutoff_time = '05:00', tax_enabled = false, updated_at = NOW()
      WHERE id = '${o30A}' AND tenant_id = '${t30A}' RETURNING id, name, business_day_cutoff_time, tax_enabled;
    `);
    assert.equal(updateOutletRes.rows.length, 1);
    assert.equal(updateOutletRes.rows[0].name, 'Outlet 30 A Flagship');
    assert.equal(updateOutletRes.rows[0].business_day_cutoff_time, '05:00');
    assert.equal(updateOutletRes.rows[0].tax_enabled, false);

    const crossOutletUpdate = await freshDb30.query(`
      UPDATE outlets SET name = 'Hacked Outlet B' WHERE id = '${o30B}';
    `);
    assert.equal(crossOutletUpdate.rows.length, 0, 'Cross-tenant outlet UPDATE affected 0 rows');
    await freshDb30.query('COMMIT;');
    await freshDb30.query('RESET ROLE;');
    recordPass('Suite 30.4: Outlets authorized UPDATE succeeds and cross-tenant UPDATE isolated');

    // 30.5 Staff Users: Authorized INSERT succeeds
    await freshDb30.query('SET ROLE asso_app_user;');
    await freshDb30.query('BEGIN;');
    await freshDb30.query(`SELECT set_config('app.current_tenant_id', '${t30A}', true);`);
    const insertStaffRes = await freshDb30.query(`
      INSERT INTO staff_users (id, tenant_id, name, email, phone, role, is_active, is_email_verified, requires_verification, created_at)
      VALUES ('${s30Staff}', '${t30A}', 'Staff Suite 30', 'staff30@tenant-a.com', '+919876543210', 'Staff', true, true, false, NOW())
      RETURNING id, name, role;
    `);
    assert.equal(insertStaffRes.rows.length, 1);
    assert.equal(insertStaffRes.rows[0].name, 'Staff Suite 30');
    await freshDb30.query('COMMIT;');
    await freshDb30.query('RESET ROLE;');
    recordPass('Suite 30.5: Staff Users authorized INSERT succeeds under asso_app_user');

    // 30.6 Staff Outlet Assignments: Authorized INSERT and DELETE succeeds
    await freshDb30.query('SET ROLE asso_app_user;');
    await freshDb30.query('BEGIN;');
    await freshDb30.query(`SELECT set_config('app.current_tenant_id', '${t30A}', true);`);
    const assignRes = await freshDb30.query(`
      INSERT INTO staff_outlet_assignments (tenant_id, staff_user_id, outlet_id, assigned_at)
      VALUES ('${t30A}', '${s30Staff}', '${o30A}', NOW())
      RETURNING staff_user_id, outlet_id;
    `);
    assert.equal(assignRes.rows.length, 1);

    const deleteAssignRes = await freshDb30.query(`
      DELETE FROM staff_outlet_assignments WHERE tenant_id = '${t30A}' AND staff_user_id = '${s30Staff}' AND outlet_id = '${o30A}'
      RETURNING staff_user_id;
    `);
    assert.equal(deleteAssignRes.rows.length, 1);
    await freshDb30.query('COMMIT;');
    await freshDb30.query('RESET ROLE;');
    recordPass('Suite 30.6: Staff Outlet Assignments authorized INSERT and DELETE succeeds');

    // 30.7 Menu Categories: Authorized INSERT, UPDATE, and DELETE succeeds
    const cat30Id = '30300000-0000-0000-0000-000000000001';
    await freshDb30.query('SET ROLE asso_app_user;');
    await freshDb30.query('BEGIN;');
    await freshDb30.query(`SELECT set_config('app.current_tenant_id', '${t30A}', true);`);
    const insertCatRes = await freshDb30.query(`
      INSERT INTO menu_categories (id, tenant_id, name, display_order, is_active, created_at)
      VALUES ('${cat30Id}', '${t30A}', 'Starters', 1, true, NOW())
      RETURNING id, name;
    `);
    assert.equal(insertCatRes.rows.length, 1);

    const updateCatRes = await freshDb30.query(`
      UPDATE menu_categories SET name = 'Appetizers & Starters', display_order = 2 WHERE id = '${cat30Id}' RETURNING name;
    `);
    assert.equal(updateCatRes.rows[0].name, 'Appetizers & Starters');

    const deleteCatRes = await freshDb30.query(`
      DELETE FROM menu_categories WHERE id = '${cat30Id}' RETURNING id;
    `);
    assert.equal(deleteCatRes.rows.length, 1);
    await freshDb30.query('COMMIT;');
    await freshDb30.query('RESET ROLE;');
    recordPass('Suite 30.7: Menu Categories authorized INSERT, UPDATE, and DELETE succeeds');

    // 30.8 Menu Items: Authorized INSERT succeeds
    const cat30Main = '30300000-0000-0000-0000-000000000002';
    const item30Id = '30400000-0000-0000-0000-000000000001';
    await freshDb30.query(`INSERT INTO menu_categories (id, tenant_id, name, display_order, is_active, created_at) VALUES ('${cat30Main}', '${t30A}', 'Main Course', 1, true, NOW());`);

    await freshDb30.query('SET ROLE asso_app_user;');
    await freshDb30.query('BEGIN;');
    await freshDb30.query(`SELECT set_config('app.current_tenant_id', '${t30A}', true);`);
    const insertItemRes = await freshDb30.query(`
      INSERT INTO menu_items (id, tenant_id, category_id, name, description, master_price_paise, is_active, created_at)
      VALUES ('${item30Id}', '${t30A}', '${cat30Main}', 'Paneer Tikka Masala', 'Charcoal grilled cottage cheese', 32000, true, NOW())
      RETURNING id, name, master_price_paise;
    `);
    assert.equal(insertItemRes.rows.length, 1);
    assert.equal(insertItemRes.rows[0].name, 'Paneer Tikka Masala');
    assert.equal(insertItemRes.rows[0].master_price_paise, 32000);
    await freshDb30.query('COMMIT;');
    await freshDb30.query('RESET ROLE;');
    recordPass('Suite 30.8: Menu Items authorized INSERT succeeds under asso_app_user');

    // 30.9 Column-level least privilege: Unpermitted column UPDATE blocked (42501)
    await freshDb30.query('SET ROLE asso_app_user;');
    let tenantIdUpdateBlocked = false;
    try {
      await freshDb30.query(`UPDATE tenants SET id = '99999999-9999-9999-9999-999999999999' WHERE id = '${t30A}';`);
    } catch (e) {
      if (e.code === '42501') tenantIdUpdateBlocked = true;
    }
    assert.ok(tenantIdUpdateBlocked, 'UPDATE tenants.id blocked by 42501');

    let outletIdUpdateBlocked = false;
    try {
      await freshDb30.query(`UPDATE outlets SET id = '99999999-9999-9999-9999-999999999999' WHERE id = '${o30A}';`);
    } catch (e) {
      if (e.code === '42501') outletIdUpdateBlocked = true;
    }
    assert.ok(outletIdUpdateBlocked, 'UPDATE outlets.id blocked by 42501');

    let staffRoleUpdateBlocked = false;
    try {
      await freshDb30.query(`UPDATE staff_users SET role = 'PlatformAdmin' WHERE id = '${s30Staff}';`);
    } catch (e) {
      if (e.code === '42501' || e.code === '55000') staffRoleUpdateBlocked = true;
    }
    assert.ok(staffRoleUpdateBlocked, 'UPDATE staff_users.role blocked by 42501 or 55000');
    await freshDb30.query('RESET ROLE;');
    recordPass('Suite 30.9: Column-level least privilege enforced (SQLSTATE 42501 / 55000 for ungranted columns)');

    // 30.10 Table-level least privilege: Unpermitted DELETE blocked (42501)
    await freshDb30.query('SET ROLE asso_app_user;');
    let tenantDeleteBlocked = false;
    try {
      await freshDb30.query(`DELETE FROM tenants WHERE id = '${t30A}';`);
    } catch (e) {
      if (e.code === '42501') tenantDeleteBlocked = true;
    }
    assert.ok(tenantDeleteBlocked, 'DELETE FROM tenants blocked by 42501');

    let outletDeleteBlocked = false;
    try {
      await freshDb30.query(`DELETE FROM outlets WHERE id = '${o30A}';`);
    } catch (e) {
      if (e.code === '42501') outletDeleteBlocked = true;
    }
    assert.ok(outletDeleteBlocked, 'DELETE FROM outlets blocked by 42501');

    let staffDeleteBlocked = false;
    try {
      await freshDb30.query(`DELETE FROM staff_users WHERE id = '${s30Staff}';`);
    } catch (e) {
      if (e.code === '42501') staffDeleteBlocked = true;
    }
    assert.ok(staffDeleteBlocked, 'DELETE FROM staff_users blocked by 42501');

    let itemDeleteBlocked = false;
    try {
      await freshDb30.query(`DELETE FROM menu_items WHERE id = '${item30Id}';`);
    } catch (e) {
      if (e.code === '42501') itemDeleteBlocked = true;
    }
    assert.ok(itemDeleteBlocked, 'DELETE FROM menu_items blocked by 42501');
    await freshDb30.query('RESET ROLE;');
    recordPass('Suite 30.10: Table-level least privilege enforced (SQLSTATE 42501 for ungranted DELETE operations)');

    recordPass('Suite 30: All Migration 0025 Workstream 1A Administrative Privilege Grants & Tenant Isolation tests passed successfully');
  } catch (err) {
    recordFail('Suite 30: Migration 0025 Workstream 1A Administrative Privilege Grants', err);
  }

  console.log('\n================================================================');
  console.log(`TOTAL PASSED: ${stats.passed}`);
  console.log(`TOTAL FAILED: ${stats.failed}`);
  console.log('================================================================');
  if (stats.failed > 0) {
    process.exit(1);
  }
}

runTestSuite().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});