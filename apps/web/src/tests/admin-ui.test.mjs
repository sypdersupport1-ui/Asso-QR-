import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const monorepoRoot = path.resolve(__dirname, '../../../..');
const webSrcDir = path.resolve(__dirname, '..');
const adminComponentsDir = path.resolve(webSrcDir, 'components/admin');
const adminAppDir = path.resolve(webSrcDir, 'app/admin');
const apiClientPath = path.resolve(monorepoRoot, 'packages/api-client/src/index.ts');

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * Workstream 1A — Admin UI & Architecture Invariants Test Suite
 * Authority: PO-DIR-ASSO-WORKSTREAM-1A-IMPLEMENTATION-01
 * Scope: ADM-001, ADM-002, ADM-005, ADM-009, AGENTS.md §2.1 (Presentation Client Only)
 * ─────────────────────────────────────────────────────────────────────────────
 */

test('Workstream 1A Admin UI & Architecture Boundary Verification', async (t) => {
  // Helper to recursively collect files
  function getFiles(dir) {
    if (!fs.existsSync(dir)) return [];
    const subdirs = fs.readdirSync(dir);
    const files = subdirs.map((subdir) => {
      const res = path.resolve(dir, subdir);
      return fs.statSync(res).isDirectory() ? getFiles(res) : res;
    });
    return files.reduce((a, f) => a.concat(f), []);
  }

  const allAdminFiles = [
    ...getFiles(adminComponentsDir),
    ...getFiles(adminAppDir),
  ].filter((f) => f.endsWith('.ts') || f.endsWith('.tsx') || f.endsWith('.js'));

  await t.test('1. AGENTS.md §2.1 Invariant: Zero direct database access from Next.js Admin shell', () => {
    const forbiddenPatterns = [
      /from\s+['"]drizzle-orm/,
      /from\s+['"]pg['"]/,
      /from\s+['"]@electric-sql\/pglite/,
      /from\s+['"].*schema.*['"]/,
      /import\s+.*drizzle/,
    ];

    assert.ok(allAdminFiles.length > 0, 'Admin files must exist');

    for (const file of allAdminFiles) {
      const content = fs.readFileSync(file, 'utf8');
      for (const pattern of forbiddenPatterns) {
        assert.ok(
          !pattern.test(content),
          `Violation in ${path.relative(monorepoRoot, file)}: forbidden direct DB import matched ${pattern}`
        );
      }
    }
  });

  await t.test('2. All nine Workstream 1A Admin UI components exist and export valid components', () => {
    const requiredComponents = [
      'AdminDashboardOverview.tsx',
      'BusinessOutletsAdminView.tsx',
      'MenuCategoriesAdminView.tsx',
      'MenuItemsAdminView.tsx',
      'MenuPricingAdminView.tsx',
      'MenuAvailabilityAdminView.tsx',
      'StaffDirectoryAdminView.tsx',
      'RolesPermissionsAdminView.tsx',
      'ApprovalPoliciesAdminView.tsx',
      'TablesAdminView.tsx',
      'TableModal.tsx',
      'QrPreviewModal.tsx',
      'QrRotateDialog.tsx',
      'QrCodeSvg.tsx',
      'index.ts',
    ];

    for (const compName of requiredComponents) {
      const fullPath = path.resolve(adminComponentsDir, compName);
      assert.ok(fs.existsSync(fullPath), `Admin component missing: ${compName}`);
      const content = fs.readFileSync(fullPath, 'utf8');
      assert.ok(
        content.includes('export const') || content.includes('export default') || content.includes('export *'),
        `Component must export: ${compName}`
      );
    }
  });

  await t.test('3. Next.js App Router files exist for all 10 Workstream 1A administration endpoints (1 layout + 9 page routes)', () => {
    const requiredRoutes = [
      'apps/web/src/app/admin/layout.tsx',
      'apps/web/src/app/admin/page.tsx',
      'apps/web/src/app/admin/business/page.tsx',
      'apps/web/src/app/admin/menu/categories/page.tsx',
      'apps/web/src/app/admin/menu/items/page.tsx',
      'apps/web/src/app/admin/menu/pricing/page.tsx',
      'apps/web/src/app/admin/menu/availability/page.tsx',
      'apps/web/src/app/admin/staff/page.tsx',
      'apps/web/src/app/admin/staff/roles/page.tsx',
      'apps/web/src/app/admin/approval-policies/page.tsx',
      'apps/web/src/app/admin/tables/page.tsx',
      'apps/web/src/app/admin/tables/print/page.tsx',
    ];

    for (const routePath of requiredRoutes) {
      const fullPath = path.resolve(monorepoRoot, routePath);
      assert.ok(fs.existsSync(fullPath), `App Router page missing: ${routePath}`);
      const content = fs.readFileSync(fullPath, 'utf8');
      assert.ok(content.includes('export default'), `App Router page must have default export: ${routePath}`);
    }
  });

  await t.test('4. Root portal page (apps/web/src/app/page.tsx) exposes Workstream 1A Admin workflows', () => {
    const rootPagePath = path.resolve(webSrcDir, 'app/page.tsx');
    assert.ok(fs.existsSync(rootPagePath), 'Root landing page must exist');
    const content = fs.readFileSync(rootPagePath, 'utf8');
    assert.ok(content.includes('/admin'), 'Root page must link to admin shell');
    assert.ok(content.includes('/admin/business'), 'Root page must link to business admin');
    assert.ok(content.includes('/admin/menu/items'), 'Root page must link to menu items admin');
    assert.ok(content.includes('/admin/staff'), 'Root page must link to staff admin');
    assert.ok(content.includes('/admin/approval-policies'), 'Root page must link to approval policies admin');
  });

  await t.test('5. packages/api-client/src/index.ts exports all required Workstream 1A administration client methods', () => {
    assert.ok(fs.existsSync(apiClientPath), 'ApiClient source file must exist');
    const content = fs.readFileSync(apiClientPath, 'utf8');

    const requiredMethods = [
      'getAdminBusiness',
      'updateAdminBusiness',
      'listAdminOutlets',
      'getAdminOutlet',
      'updateAdminOutlet',
      'listAdminMenuCategories',
      'createAdminMenuCategory',
      'updateAdminMenuCategory',
      'deleteAdminMenuCategory',
      'listAdminMenuItems',
      'createAdminMenuItem',
      'updateAdminMenuItem',
      'updateMasterItemPrice',
      'setOutletItemPriceOverride',
      'removeOutletItemPriceOverride',
      'toggleAdminMenuItemAvailability',
      'listAdminStaff',
      'createAdminStaff',
      'updateAdminStaff',
      'listAdminRoles',
      'assignAdminStaffRole',
      'revokeAdminStaffRole',
      'listAdminApprovalPolicies',
      'updateAdminApprovalPolicy',
      'listAdminServiceContexts',
      'createAdminServiceContext',
      'updateAdminServiceContext',
      'rotateAdminServiceContextQr',
      'getAdminServiceContextQr',
    ];

    for (const methodName of requiredMethods) {
      assert.ok(
        content.includes(`${methodName}(`) || content.includes(`${methodName} =`),
        `ApiClient must implement method: ${methodName}`
      );
    }
  });

  await t.test('6. AGENTS.md §4 Invariant: Integer paise monetary calculations in admin components', () => {
    const pricingComponent = path.resolve(adminComponentsDir, 'MenuPricingAdminView.tsx');
    assert.ok(fs.existsSync(pricingComponent), 'MenuPricingAdminView must exist');
    const pricingContent = fs.readFileSync(pricingComponent, 'utf8');
    assert.ok(
      pricingContent.includes('paise') || pricingContent.includes('100'),
      'MenuPricingAdminView must handle integer paise conversion'
    );

    const policiesComponent = path.resolve(adminComponentsDir, 'ApprovalPoliciesAdminView.tsx');
    assert.ok(fs.existsSync(policiesComponent), 'ApprovalPoliciesAdminView must exist');
    const policiesContent = fs.readFileSync(policiesComponent, 'utf8');
    assert.ok(
      policiesContent.includes('paise') || policiesContent.includes('100'),
      'ApprovalPoliciesAdminView must handle integer paise threshold amounts'
    );
  });

  await t.test('7. Task 1.4 (ADM-003, KG-03 Option C): Service Contexts & QR Administration Invariants', () => {
    // 7.1 Verify vector QR generation does not perform network calls or external script imports
    const qrGenPath = path.resolve(webSrcDir, 'lib/qr-generator.ts');
    assert.ok(fs.existsSync(qrGenPath), 'QR generator must exist');
    const qrGenContent = fs.readFileSync(qrGenPath, 'utf8');
    assert.ok(!qrGenContent.includes('fetch('), 'QR generator must not fetch external resources');
    assert.ok(!qrGenContent.includes('api.qrserver.com') && !qrGenContent.includes('chart.googleapis.com'), 'Zero external QR service dependency');
    assert.ok(qrGenContent.includes('generateQrSvg') || qrGenContent.includes('generateQrMatrix'), 'Must export QR matrix/svg generator');

    // 7.2 Verify QrCodeSvg component renders inline SVG vector without external images
    const qrSvgPath = path.resolve(adminComponentsDir, 'QrCodeSvg.tsx');
    assert.ok(fs.existsSync(qrSvgPath), 'QrCodeSvg component must exist');
    const qrSvgContent = fs.readFileSync(qrSvgPath, 'utf8');
    assert.ok(qrSvgContent.includes('<svg'), 'QrCodeSvg must render native vector SVG');

    // 7.3 Verify manager rotate requires explicit confirmation input
    const qrRotatePath = path.resolve(adminComponentsDir, 'QrRotateDialog.tsx');
    assert.ok(fs.existsSync(qrRotatePath), 'QrRotateDialog component must exist');
    const qrRotateContent = fs.readFileSync(qrRotatePath, 'utf8');
    assert.ok(qrRotateContent.includes('confirmed') && qrRotateContent.includes('checkbox'), 'QrRotateDialog must require explicit checkbox acknowledgement');
    assert.ok(qrRotateContent.includes('rotateServiceContextQr') || qrRotateContent.includes('rotateAdminServiceContextQr'), 'Must call rotate service context QR API');
    assert.ok(qrRotateContent.includes('Revoke & Rotate QR'), 'Must display Revoke & Rotate action button');

    // 7.4 Verify printable sheet supports multi-table printing with print CSS
    const printPagePath = path.resolve(monorepoRoot, 'apps/web/src/app/admin/tables/print/page.tsx');
    assert.ok(fs.existsSync(printPagePath), 'Bulk print sheet page must exist');
    const printContent = fs.readFileSync(printPagePath, 'utf8');
    assert.ok(printContent.includes('@media print') || printContent.includes('print:'), 'Print page must include print styles');
    assert.ok(printContent.includes('window.print'), 'Print page must include trigger to window.print()');

    // 7.5 Verify QrCodeSvg uses approved 'qrcode' package
    assert.ok(qrSvgContent.includes('qrcode'), 'QrCodeSvg must import and use the approved qrcode package');

    // 7.6 Verify TableModal enforces trimmed label, max 50 chars, and duplicate label conflict handling
    const tableModalPath = path.resolve(adminComponentsDir, 'TableModal.tsx');
    assert.ok(fs.existsSync(tableModalPath), 'TableModal component must exist');
    const tableModalContent = fs.readFileSync(tableModalPath, 'utf8');
    assert.ok(tableModalContent.includes('trimmed.length > 50') || tableModalContent.includes('maxLength={50}'), 'TableModal must enforce max 50 characters');
    assert.ok(tableModalContent.includes('duplicate') || tableModalContent.includes('already exists'), 'TableModal must handle duplicate label conflicts');
    assert.ok(tableModalContent.includes('disabled={loading}'), 'TableModal must disable inputs and buttons while loading');

    // 7.7 Verify QrRotateDialog enforces manager authority, mandatory reason (min 5 chars), and explicit confirmation
    assert.ok(qrRotateContent.includes('userRole') || qrRotateContent.includes('isCashier'), 'QrRotateDialog must inspect user role');
    assert.ok(qrRotateContent.includes('5') && (qrRotateContent.includes('length < 5') || qrRotateContent.includes('length >= 5')), 'QrRotateDialog must require minimum 5 characters reason');

    // 7.8 Verify TablesAdminView supports status filter, selection checkboxes, and max 50 batch warning
    const tablesViewPath = path.resolve(adminComponentsDir, 'TablesAdminView.tsx');
    assert.ok(fs.existsSync(tablesViewPath), 'TablesAdminView component must exist');
    const tablesViewContent = fs.readFileSync(tablesViewPath, 'utf8');
    assert.ok(tablesViewContent.includes('statusFilter'), 'TablesAdminView must support status filtering (Active/Inactive/All)');
    assert.ok(tablesViewContent.includes('selectedContextIds'), 'TablesAdminView must support multi-context selection');
    assert.ok(tablesViewContent.includes('50'), 'TablesAdminView must check 50 contexts batch limit');

    // 7.9 Verify TablesPrintPage calls getAdminServiceContextsBulkQr and enforces max 50 batch cap
    assert.ok(printContent.includes('getAdminServiceContextsBulkQr'), 'Print page must call dedicated getAdminServiceContextsBulkQr');
    assert.ok(printContent.includes('50') && printContent.includes('Batch Limit Exceeded'), 'Print page must enforce 50 contexts batch cap');

    // 7.10 Security Invariant: Zero persistent browser storage in QR admin components
    const adminQrFiles = [qrSvgPath, qrRotatePath, tableModalPath, tablesViewPath, printPagePath, path.resolve(adminComponentsDir, 'QrPreviewModal.tsx')];
    for (const file of adminQrFiles) {
      const content = fs.readFileSync(file, 'utf8');
      const codeWithoutComments = content.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '');
      assert.ok(!codeWithoutComments.includes('localStorage'), `Zero localStorage allowed in ${path.basename(file)}`);
      assert.ok(!codeWithoutComments.includes('sessionStorage'), `Zero sessionStorage allowed in ${path.basename(file)}`);
      assert.ok(!codeWithoutComments.includes('indexedDB'), `Zero indexedDB allowed in ${path.basename(file)}`);
    }

    // 7.11 Phase 2.1 Invariant: Dynamic outlet context loading, zero hardcoded bistro names, and outlet synchronization
    const adminLayoutPath = path.resolve(adminAppDir, 'layout.tsx');
    assert.ok(fs.existsSync(adminLayoutPath), 'AdminLayout component must exist');
    const adminLayoutContent = fs.readFileSync(adminLayoutPath, 'utf8');
    assert.ok(!adminLayoutContent.includes('Downtown Bistro'), 'AdminLayout must not hardcode Downtown Bistro');
    assert.ok(!adminLayoutContent.includes('Uptown Cafe'), 'AdminLayout must not hardcode Uptown Cafe');
    assert.ok(adminLayoutContent.includes('assignedOutlets'), 'AdminLayout must populate outlets from server-sourced assignedOutlets');
    assert.ok(adminLayoutContent.includes('Verifying administrator session...'), 'AdminLayout must render loading state while verifying session');
    assert.ok(tablesViewContent.includes('currentOutletId !== selectedOutletId'), 'TablesAdminView must synchronize selectedOutletId when currentOutletId prop changes');

    // 7.12 Phase 2.2 Invariant: Individual Sticker Print Layout, Single Page Guarantee, and Print CSS Isolation
    const modalPath = path.resolve(adminComponentsDir, 'QrPreviewModal.tsx');
    const modalContent = fs.readFileSync(modalPath, 'utf8');
    assert.ok(modalContent.includes('createPortal'), 'QrPreviewModal must use createPortal for dedicated print portal');
    assert.ok(modalContent.includes('single-sticker-print-portal'), 'QrPreviewModal must define single-sticker-print-portal');
    assert.ok(modalContent.includes('admin-qr-preview-open'), 'QrPreviewModal must manage admin-qr-preview-open body class');
    assert.ok(modalContent.includes('body.admin-qr-preview-open > *:not(#single-sticker-print-portal)'), 'Print CSS must completely hide screen DOM tree');
    assert.ok(modalContent.includes('size: A4 portrait'), 'Print CSS must define A4 portrait page size');
    assert.ok(modalContent.includes('100mm'), 'Print CSS must specify 100mm sticker width');
    assert.ok(modalContent.includes('74mm'), 'Print CSS must specify 74mm QR sizing');
    assert.ok(modalContent.includes('page-break-inside: avoid') || modalContent.includes('break-inside: avoid'), 'Print CSS must avoid page break inside sticker');
    assert.ok(modalContent.includes('page-break-after: avoid') || modalContent.includes('break-after: avoid'), 'Print CSS must avoid page break after sticker');
  });
});
