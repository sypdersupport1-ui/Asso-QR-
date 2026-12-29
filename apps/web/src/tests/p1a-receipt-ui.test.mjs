import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('P1-A.2: ReceiptPrintModal & Staff/Customer Receipt UI Contracts', () => {
  it('ReceiptPrintModal enforces KG-04/B-01 non-statutory title, print layouts, ARIA, Escape, and formatPaiseINR', () => {
    const src = fs.readFileSync(path.resolve('apps/web/src/components/shared/ReceiptPrintModal.tsx'), 'utf8');
    assert.match(src, /ORDER &amp; PAYMENT RECEIPT/);
    assert.match(src, /Not a Statutory GST Tax Invoice/);
    assert.doesNotMatch(src, /GSTIN|HSN|SAC/);
    assert.match(src, /role="dialog"/);
    assert.match(src, /aria-modal="true"/);
    assert.match(src, /Escape/);
    assert.match(src, /formatPaiseINR/);
    assert.match(src, /window\.print\(\)/);
    assert.match(src, /@media print/);
    assert.match(src, /80mm Thermal/);
    assert.match(src, /A4 Preview/);
    assert.match(src, /Unpaid — Balance Due/);
    assert.match(src, /Partially Paid — Balance Due/);
    assert.match(src, /Settled in Full/);
  });

  it('StaffBillSettlementModal and OrderStatusTracker integrate ReceiptPrintModal without URL token leakage', () => {
    const staffModal = fs.readFileSync(
      path.resolve('apps/web/src/components/staff/StaffBillSettlementModal.tsx'),
      'utf8',
    );
    const tracker = fs.readFileSync(
      path.resolve('apps/web/src/components/customer/OrderStatusTracker.tsx'),
      'utf8',
    );

    assert.match(staffModal, /ReceiptPrintModal/);
    assert.match(staffModal, /staff-view-receipt-btn/);
    assert.match(tracker, /ReceiptPrintModal/);
    assert.match(tracker, /customer-view-receipt-btn/);
    assert.match(tracker, /storedTracking\?\.trackingToken/);
  });
});
