/**
 * apps/web/src/tests/staff-auth-bridge.test.mjs
 *
 * Contract & security verification for P0-03 Option A browser auth integration.
 */

import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const WEB_ROOT = path.resolve('apps/web/src');
const read = (rel) => fs.readFileSync(path.join(WEB_ROOT, rel), 'utf8');

describe('P0-03 Browser Staff Auth & Protected Layout Contract Suite', () => {
  test('1. Supabase browser auth client disables persistence, auto-refresh, and URL detection', () => {
    const src = read('lib/supabase-browser-auth.ts');
    assert.match(src, /persistSession:\s*false/);
    assert.match(src, /autoRefreshToken:\s*false/);
    assert.match(src, /detectSessionInUrl:\s*false/);
    assert.match(src, /signOut\(\{\s*scope:\s*'local'\s*\}\)/);
    assert.doesNotMatch(src, /\.from\(/, 'Browser Supabase client must never query database tables');
    assert.doesNotMatch(src, /\.rpc\(/, 'Browser Supabase client must never invoke DB RPCs');
    assert.doesNotMatch(src, /SUPABASE_SERVICE_ROLE_KEY/);
  });

  test('2. Login page exchanges token immediately and never persists tokens in browser storage', () => {
    const src = read('app/login/page.tsx');
    assert.match(src, /createStaffSession\(/);
    assert.match(src, /clearLocalClientSession\(/);
    assert.doesNotMatch(src, /localStorage/);
    assert.doesNotMatch(src, /sessionStorage/);
    assert.doesNotMatch(src, /indexedDB/);
    assert.doesNotMatch(src, /mock-staff-token/);
  });

  test('3. StaffContext, StaffLayout, and AdminLayout remove mock-staff-token, hardcoded outlets, and role switchers', () => {
    for (const rel of ['context/StaffContext.tsx', 'app/staff/layout.tsx', 'app/admin/layout.tsx']) {
      const src = read(rel);
      assert.doesNotMatch(src, /mock-staff-token/, `${rel} must not contain mock-staff-token`);
      assert.doesNotMatch(src, /22222222-2222-2222-2222-222222222221/, `${rel} must not hardcode outlet UUID`);
      assert.doesNotMatch(src, /m1111111-1111-1111-1111-111111111111/, `${rel} must not hardcode staff UUID`);
      assert.doesNotMatch(src, /Role Switcher/, `${rel} must not expose client-side role switcher`);
      assert.doesNotMatch(src, /localStorage/);
      assert.doesNotMatch(src, /sessionStorage/);
    }

    const staffLayout = read('app/staff/layout.tsx');
    const adminLayout = read('app/admin/layout.tsx');
    assert.match(staffLayout, /bootstrapFromServer=\{true\}/);
    assert.match(adminLayout, /bootstrapFromServer=\{true\}/);
    assert.match(staffLayout, /router\.replace\(`\/login\?next=/);
    assert.match(adminLayout, /router\.replace\(`\/login\?next=/);
    assert.match(staffLayout, /Sign Out/);
    assert.match(adminLayout, /Sign Out/);
  });

  test('4. sanitizePostLoginRedirect blocks open redirects', async () => {
    const { sanitizePostLoginRedirect } = await import('../lib/supabase-browser-auth.ts');
    assert.equal(sanitizePostLoginRedirect('/staff/orders'), '/staff/orders');
    assert.equal(sanitizePostLoginRedirect('/admin/tables'), '/admin/tables');
    assert.equal(sanitizePostLoginRedirect('https://evil.example/staff'), '/staff/orders');
    assert.equal(sanitizePostLoginRedirect('//evil.example/admin'), '/staff/orders');
    assert.equal(sanitizePostLoginRedirect('/customer/abc'), '/staff/orders');
    assert.equal(sanitizePostLoginRedirect(null), '/staff/orders');
  });

  test('5. isLocalMockMode is guaranteed false when NODE_ENV=production', async () => {
    const { isLocalMockMode } = await import('../lib/customer-api.ts');
    const prevEnv = process.env.NODE_ENV;
    const prevFlag = process.env.NEXT_PUBLIC_MOCK_API;
    try {
      process.env.NODE_ENV = 'production';
      process.env.NEXT_PUBLIC_MOCK_API = 'true';
      assert.equal(isLocalMockMode(), false);
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevFlag === undefined) delete process.env.NEXT_PUBLIC_MOCK_API;
      else process.env.NEXT_PUBLIC_MOCK_API = prevFlag;
    }
  });
});
