import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('P0: Customer UI & ManagerResolutionInboxView hygiene', () => {
  it('root page.tsx has no hardcoded mock order links or Phase 2E.5 dev portal text', () => {
    const src = fs.readFileSync(path.resolve('apps/web/src/app/page.tsx'), 'utf8');
    assert.doesNotMatch(src, /ord-mock-01/);
    assert.doesNotMatch(src, /mock-track-token/);
    assert.doesNotMatch(src, /Phase 2E\.5/);
    assert.match(src, /href="\/order"/);
    assert.match(src, /href="\/customer"/);
    assert.match(src, /href="\/login"/);
  });

  it('customer tracking & checkout components contain no hardcoded restaurant/table/order fallbacks', () => {
    const tracker = fs.readFileSync(path.resolve('apps/web/src/components/customer/OrderStatusTracker.tsx'), 'utf8');
    const checkout = fs.readFileSync(path.resolve('apps/web/src/components/customer/PayFirstCheckoutView.tsx'), 'utf8');
    const modal = fs.readFileSync(path.resolve('apps/web/src/components/customer/TrackOrderModal.tsx'), 'utf8');

    assert.doesNotMatch(tracker, /The Spice Pavilion/);
    assert.doesNotMatch(tracker, /Table 4 • Dine In/);
    assert.doesNotMatch(tracker, /outlet-default/);
    assert.doesNotMatch(checkout, /#003/);
    assert.doesNotMatch(modal, /outlet-default/);
  });

  it('ManagerResolutionInboxView.tsx uses inline styles instead of unloaded Tailwind classes', () => {
    const src = fs.readFileSync(path.resolve('apps/web/src/components/staff/ManagerResolutionInboxView.tsx'), 'utf8');
    assert.doesNotMatch(src, /className=/);
    assert.match(src, /repeat\(auto-fit/);
  });
});
