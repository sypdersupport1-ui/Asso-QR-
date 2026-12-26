/**
 * apps/web/src/tests/build-verification/production-prerender-artifacts.test.mjs
 *
 * Dedicated Production Prerender Artifact Verification Suite
 * Authority: Task 1.3 Phase 1H Directive §1B
 *
 * Verifies that the Next.js production build emits all nine approved route static HTML
 * prerender artifacts in an isolated verification directory (.next-verification)
 * without relying on stale outputs or disturbing the active development server.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const webRootDir = path.resolve(__dirname, '../../..');

const distDirName = process.env.NEXT_DIST_DIR || '.next-verification';
const verificationServerAppDir = path.resolve(webRootDir, distDirName, 'server/app');

test('Production Prerender Artifacts & Static Secret Boundary Verification (Isolated)', async (t) => {
  const approvedRoutes = [
    { route: '/staff/reconciliation', staticHtml: 'staff/reconciliation.html' },
    { route: '/staff/cash-drawers', staticHtml: 'staff/cash-drawers.html' },
    { route: '/staff/escalations', staticHtml: 'staff/escalations.html' },
    { route: '/staff/reports/voids-writeoffs', staticHtml: 'staff/reports/voids-writeoffs.html' },
    { route: '/staff/reports/unallocated-receipts', staticHtml: 'staff/reports/unallocated-receipts.html' },
    { route: '/staff/day-close', staticHtml: 'staff/day-close.html' },
    { route: '/staff/alerts', staticHtml: 'staff/alerts.html' },
    { route: '/staff/resolutions', staticHtml: 'staff/resolutions.html' },
    { route: '/customer/checkout', staticHtml: 'customer/checkout.html' },
  ];

  await t.test('1. Production build output directory exists', () => {
    assert.ok(
      fs.existsSync(verificationServerAppDir),
      `Verification build directory must exist: ${verificationServerAppDir}`
    );
  });

  await t.test('2. All nine approved route static prerender HTML files exist', () => {
    for (const item of approvedRoutes) {
      const htmlPath = path.join(verificationServerAppDir, item.staticHtml);
      assert.ok(
        fs.existsSync(htmlPath),
        `Required production prerender HTML artifact missing: ${item.staticHtml} at ${htmlPath}`
      );
    }
  });

  await t.test('3. Zero private tenant secrets or credentials in static prerender HTML artifacts', () => {
    const forbiddenSensitiveKeywords = [
      /password/i,
      /service_role_key/i,
      /supabase_secret/i,
      /private_key/i,
      /database_url/i,
      /postgresql:\/\//i,
      /bearer\s+ey/i,
    ];

    for (const item of approvedRoutes) {
      const fullPath = path.join(verificationServerAppDir, item.staticHtml);
      assert.ok(fs.existsSync(fullPath), `Artifact file must exist: ${item.staticHtml}`);
      const content = fs.readFileSync(fullPath, 'utf8');

      for (const pattern of forbiddenSensitiveKeywords) {
        assert.ok(
          !pattern.test(content),
          `Security boundary violated in ${item.staticHtml}: matched sensitive pattern ${pattern}`
        );
      }

      // Verify safe initial rendering state
      assert.ok(
        content.includes('Loading') ||
        content.includes('Phase 2E.5 Staff Console') ||
        content.includes('ASSO QR Order') ||
        content.includes('Checkout') ||
        content.includes('orders'),
        `${item.staticHtml} must render safe initial shell or loading state`
      );
    }
  });
});
