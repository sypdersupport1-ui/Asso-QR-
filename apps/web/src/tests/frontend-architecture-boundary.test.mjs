import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const monorepoRoot = path.resolve(__dirname, '../../../..');
const webSrcDir = path.resolve(__dirname, '..');

test('Frontend Architecture Boundary: AGENTS.md §2.1 & Blueprint §4 Non-Negotiable Invariants', async (t) => {
  // Helper to recursively collect files
  function getFiles(dir) {
    const subdirs = fs.readdirSync(dir);
    const files = subdirs.map((subdir) => {
      const res = path.resolve(dir, subdir);
      return fs.statSync(res).isDirectory() ? getFiles(res) : res;
    });
    return files.reduce((a, f) => a.concat(f), []);
  }

  const allFiles = getFiles(webSrcDir).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx') || f.endsWith('.js'));

  await t.test('1. No direct database access from Next.js (apps/web)', () => {
    const forbiddenPatterns = [
      /from\s+['"]drizzle-orm/,
      /from\s+['"]pg['"]/,
      /from\s+['"]@electric-sql\/pglite/,
      /from\s+['"].*schema.*['"]/,
      /import\s+.*drizzle/,
    ];

    for (const file of allFiles) {
      const content = fs.readFileSync(file, 'utf8');
      for (const pattern of forbiddenPatterns) {
        assert.ok(
          !pattern.test(content),
          `Violation in ${path.relative(process.cwd(), file)}: forbidden DB import matched ${pattern}`
        );
      }
    }
  });

  await t.test('2. All ten Phase 2E.5 UI components exist and export valid functions', () => {
    const requiredComponents = [
      'apps/web/src/components/staff/StaffReconciliationDashboard.tsx',
      'apps/web/src/components/staff/DailyPosTenderSummaryView.tsx',
      'apps/web/src/components/staff/CashDrawerShiftManagementView.tsx',
      'apps/web/src/components/staff/CashDrawerEscalationReviewView.tsx',
      'apps/web/src/components/staff/VoidAndWriteOffAuditView.tsx',
      'apps/web/src/components/staff/UnallocatedReceiptAgingView.tsx',
      'apps/web/src/components/staff/BusinessDayCloseView.tsx',
      'apps/web/src/components/staff/BusinessOwnerEscalationAlertsView.tsx',
      'apps/web/src/components/staff/ManagerResolutionInboxView.tsx',
      'apps/web/src/components/customer/PayFirstCheckoutView.tsx',
    ];

    for (const compPath of requiredComponents) {
      const fullPath = path.resolve(monorepoRoot, compPath);
      assert.ok(fs.existsSync(fullPath), `Component missing: ${compPath}`);
      const content = fs.readFileSync(fullPath, 'utf8');
      assert.ok(content.includes('export const') || content.includes('export default'), `Component must export: ${compPath}`);
    }
  });

  await t.test('3. Next.js App Router routes exist for all operational workflows', () => {
    const requiredRoutes = [
      'apps/web/src/app/layout.tsx',
      'apps/web/src/app/page.tsx',
      'apps/web/src/app/staff/layout.tsx',
      'apps/web/src/app/staff/reconciliation/page.tsx',
      'apps/web/src/app/staff/cash-drawers/page.tsx',
      'apps/web/src/app/staff/escalations/page.tsx',
      'apps/web/src/app/staff/reports/voids-writeoffs/page.tsx',
      'apps/web/src/app/staff/reports/unallocated-receipts/page.tsx',
      'apps/web/src/app/staff/day-close/page.tsx',
      'apps/web/src/app/staff/alerts/page.tsx',
      'apps/web/src/app/staff/resolutions/page.tsx',
      'apps/web/src/app/customer/checkout/page.tsx',
    ];

    for (const routePath of requiredRoutes) {
      const fullPath = path.resolve(monorepoRoot, routePath);
      assert.ok(fs.existsSync(fullPath), `Route page missing: ${routePath}`);
    }
  });

  await t.test('4. Staff Context Provider and hook exist', () => {
    const ctxPath = path.resolve(monorepoRoot, 'apps/web/src/context/StaffContext.tsx');
    assert.ok(fs.existsSync(ctxPath), 'StaffContext.tsx must exist');
    const content = fs.readFileSync(ctxPath, 'utf8');
    assert.ok(content.includes('StaffProvider'), 'Must export StaffProvider');
    assert.ok(content.includes('useStaff'), 'Must export useStaff');
  });
});
