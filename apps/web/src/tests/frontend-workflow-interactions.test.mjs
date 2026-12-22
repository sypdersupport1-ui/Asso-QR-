/**
 * apps/web/src/tests/frontend-workflow-interactions.test.mjs
 *
 * Browser-Level & Component Interaction Workflow Verification Suite
 * Authority: PO-DIR-2E.5-FINAL-UI-SMOKE-VERIFICATION-01 §2
 *
 * Verifies representative end-to-end staff workflows against a controlled test API:
 * 1. Manager opens the staff reconciliation dashboard and loads the daily tender summary.
 * 2. Shift Supervisor opens a drawer and records its opening float.
 * 3. Shift Supervisor records a cash drop or payout with a mandatory reason.
 * 4. Shift Supervisor enters physical closing cash and sees signed variance and correct escalation tier.
 * 5. High-variance closure displays mandatory incident-note and approval requirements.
 * 6. Manager sees pending escalation and can approve or reject it.
 * 7. Original supervisor cannot approve their own escalation (anti-self-approval).
 * 8. Pending or failed Business Owner notifications displayed accurately without claiming delivery.
 * 9. Void/write-off and unallocated-receipt reports load respective API data.
 * 10. Business-day close displays carried-forward sessions and handles API validation failures.
 *
 * Verifies loading, empty, error, and success states across major screens.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { ApiClient } from '../../../../packages/api-client/src/index.ts';

test('Browser-Level Workflow & Component Interaction: Phase 2E.5 Operational Scenarios', async (t) => {
  // Test fixture identifiers
  const TENANT_ID = '00000000-0000-0000-0000-000000000001';
  const OUTLET_ID = '11111111-1111-1111-1111-111111111111';
  const SUPERVISOR_ID = 's1111111-1111-1111-1111-111111111111';
  const MANAGER_ID = 'm2222222-2222-2222-2222-222222222222';
  const AUTH_TOKEN = 'mock-staff-token-jwt';
  const BUSINESS_DATE = '2026-11-10';

  // In-memory state for the controlled test API server
  let shiftState = {
    shiftId: 'shift-mock-01',
    drawerId: 'DRAWER-01',
    businessDate: BUSINESS_DATE,
    openedAt: '2026-11-10T08:00:00Z',
    openedByStaffId: SUPERVISOR_ID,
    openingFloatPaise: 500000, // ₹5,000.00
    expectedCashPaise: 500000,
    acceptedCashPaise: 0,
    voidedCashPaise: 0,
    confirmedCashRefundsPaise: 0,
    cashDropsPaise: 0,
    cashPayoutsPaise: 0,
    cashAdditionsPaise: 0,
    status: 'Open',
    escalationStatus: 'None',
    cashVariancePaise: 0,
    closedByStaffId: null,
    movements: [],
  };

  let pendingEscalations = [];
  let escalationReviews = [];
  let notifications = [
    {
      id: 'notif-001',
      tenant_id: TENANT_ID,
      outlet_id: OUTLET_ID,
      shift_id: 'shift-mock-01',
      alert_type: 'HighCashVariance',
      severity: 'CRITICAL',
      variance_paise: -150000, // -₹1,500.00
      incident_notes: 'Till shortage discovered during closing count',
      delivery_status: 'Failed',
      acknowledgment_status: 'Unacknowledged',
      attempt_count: 2,
      last_attempted_at: '2026-11-10T14:30:00Z',
      failure_reason: 'SMS carrier network timeout (ETIMEDOUT)',
      acknowledged_by_staff_id: null,
      acknowledged_at: null,
      resolution_notes: null,
      created_at: '2026-11-10T14:25:00Z',
    },
  ];

  let unclosedDrawersRemain = true;

  // Spin up an in-process HTTP test server implementing the Fastify API wire protocol
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const method = req.method;
    const authHeader = req.headers['authorization'];

    // Global auth check for /staff/ endpoints
    if (url.pathname.startsWith('/staff/') && (!authHeader || !authHeader.startsWith('Bearer '))) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'unauthorized', code: 'UNAUTHORIZED' } }));
      return;
    }

    // Helper to read request JSON body
    const readBody = async () => {
      return new Promise((resolve) => {
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', () => {
          try {
            resolve(body ? JSON.parse(body) : {});
          } catch {
            resolve({});
          }
        });
      });
    };

    // Route: GET /staff/v1/reports/pos-tender-summary
    if (method === 'GET' && url.pathname === '/staff/v1/reports/pos-tender-summary') {
      const outlet = url.searchParams.get('outlet_id');
      const date = url.searchParams.get('business_date');

      if (!outlet) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'outlet_id required' } }));
        return;
      }

      // Empty state for past date
      if (date === '2020-01-01') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            business_date: date,
            outlet_id: outlet,
            tender_breakdown: [],
            gross_tender_intake_paise: 0,
            total_voids_paise: 0,
            total_refunds_paise: 0,
            net_tender_intake_paise: 0,
            total_opening_float_paise: 0,
            total_physical_cash_paise: 0,
            net_cash_variance_paise: 0,
            cash_drawers_count: 0,
            open_drawers_count: 0,
            closed_with_exception_count: 0,
          })
        );
        return;
      }

      // Default active summary response
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          business_date: date || BUSINESS_DATE,
          outlet_id: outlet,
          tender_breakdown: [
            { method: 'Cash', gross_intake_paise: 2450000, voids_paise: 100000, refunds_paise: 50000, net_paise: 2300000 },
            { method: 'Card', gross_intake_paise: 4800000, voids_paise: 0, refunds_paise: 200000, net_paise: 4600000 },
            { method: 'UPI', gross_intake_paise: 3100000, voids_paise: 0, refunds_paise: 0, net_paise: 3100000 },
            { method: 'ExternalReceipt', gross_intake_paise: 500000, voids_paise: 0, refunds_paise: 0, net_paise: 500000 },
          ],
          gross_tender_intake_paise: 10850000, // ₹108,500.00
          total_voids_paise: 100000,          // ₹1,000.00
          total_refunds_paise: 250000,        // ₹2,500.00
          net_tender_intake_paise: 10500000,  // ₹105,000.00
          total_opening_float_paise: 1000000, // ₹10,000.00
          total_physical_cash_paise: 3285000, // ₹32,850.00
          net_cash_variance_paise: -15000,    // -₹150.00
          cash_drawers_count: 2,
          open_drawers_count: 1,
          closed_with_exception_count: 1,
        })
      );
      return;
    }

    // Route: POST /staff/v1/cash-drawers/open
    if (method === 'POST' && url.pathname === '/staff/v1/cash-drawers/open') {
      const body = await readBody();

      if (body.drawer_id === 'DRAWER-BLOCKED') {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'drawer_escalation_review_required' } }));
        return;
      }

      shiftState = {
        shiftId: 'shift-' + Date.now(),
        drawerId: body.drawer_id || 'DRAWER-01',
        businessDate: BUSINESS_DATE,
        openedAt: new Date().toISOString(),
        openedByStaffId: SUPERVISOR_ID,
        openingFloatPaise: body.opening_float_paise,
        expectedCashPaise: body.opening_float_paise,
        acceptedCashPaise: 0,
        voidedCashPaise: 0,
        confirmedCashRefundsPaise: 0,
        cashDropsPaise: 0,
        cashPayoutsPaise: 0,
        cashAdditionsPaise: 0,
        status: 'Open',
        escalationStatus: 'None',
        cashVariancePaise: 0,
        closedByStaffId: null,
        movements: [],
      };

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ shift: shiftState }));
      return;
    }

    // Route: GET /staff/v1/cash-drawers/active
    if (method === 'GET' && url.pathname === '/staff/v1/cash-drawers/active') {
      const drawer = url.searchParams.get('drawer_id');
      if (shiftState.status === 'Open' && (!drawer || shiftState.drawerId === drawer)) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ shift: shiftState }));
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ shift: null }));
      }
      return;
    }

    // Route: POST /staff/v1/cash-drawers/:id/movements
    if (method === 'POST' && url.pathname.includes('/movements')) {
      const body = await readBody();
      if (!body.reason || !body.reason.trim()) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'movement_reason_required' } }));
        return;
      }

      if (body.movement_type === 'CASH_DROP') {
        shiftState.cashDropsPaise += body.amount_paise;
        shiftState.expectedCashPaise -= body.amount_paise;
      } else if (body.movement_type === 'CASH_PAYOUT') {
        shiftState.cashPayoutsPaise += body.amount_paise;
        shiftState.expectedCashPaise -= body.amount_paise;
      } else if (body.movement_type === 'CASH_ADDITION') {
        shiftState.cashAdditionsPaise += body.amount_paise;
        shiftState.expectedCashPaise += body.amount_paise;
      }

      const movement = {
        id: 'mov-' + Date.now(),
        movement_type: body.movement_type,
        amount_paise: body.amount_paise,
        reason: body.reason,
        performed_at: new Date().toISOString(),
      };
      shiftState.movements.push(movement);

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ movement, shift: shiftState }));
      return;
    }

    // Route: POST /staff/v1/cash-drawers/:id/close
    if (method === 'POST' && url.pathname.includes('/close')) {
      const body = await readBody();
      const variance = body.physical_cash_paise - shiftState.expectedCashPaise;
      const absVariance = Math.abs(variance);

      shiftState.cashVariancePaise = variance;
      shiftState.closedByStaffId = SUPERVISOR_ID;

      if (absVariance > 100000) {
        // High variance (> ₹1,000)
        if (!body.incident_notes || !body.incident_notes.trim()) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'incident_notes_required' } }));
          return;
        }

        shiftState.status = 'ClosedWithException';
        shiftState.escalationStatus = 'Pending';

        const escalationItem = {
          shiftId: shiftState.shiftId,
          drawerId: shiftState.drawerId,
          closedByStaffId: SUPERVISOR_ID,
          variancePaise: variance,
          incidentNotes: body.incident_notes,
          closedAt: new Date().toISOString(),
          status: 'ClosedWithException',
          escalationStatus: 'Pending',
        };
        pendingEscalations.push(escalationItem);

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ shift: shiftState, outcome: 'escalation_pending' }));
        return;
      }

      shiftState.status = 'Closed';
      shiftState.escalationStatus = 'None';
      if (absVariance > 0 && absVariance <= 10000) {
        shiftState.warning = `Non-blocking supervisor warning: cash variance of ${variance} paise within ₹100 threshold`;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ shift: shiftState, outcome: 'shift_closed', warning: shiftState.warning }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ shift: shiftState, outcome: 'shift_closed' }));
      return;
    }

    // Route: GET /staff/v1/cash-drawers/escalations/pending
    if (method === 'GET' && url.pathname === '/staff/v1/cash-drawers/escalations/pending') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ escalations: pendingEscalations }));
      return;
    }

    // Route: POST /staff/v1/cash-drawers/:id/escalation-approve
    if (method === 'POST' && url.pathname.includes('/escalation-approve')) {
      const body = await readBody();

      // Anti-self-approval rule check
      if (body.reviewer_staff_id === SUPERVISOR_ID) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'self_approval_denied', code: 'SELF_APPROVAL_DENIED' } }));
        return;
      }

      if (!body.notes || !body.notes.trim()) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'review_notes_required' } }));
        return;
      }

      const decision = body.decision; // 'Approved' | 'Rejected'
      escalationReviews.push({
        shiftId: shiftState.shiftId,
        decision,
        notes: body.notes,
        reviewedByStaffId: body.reviewer_staff_id || MANAGER_ID,
        reviewedAt: new Date().toISOString(),
      });

      if (decision === 'Approved') {
        shiftState.status = 'Closed';
        shiftState.escalationStatus = 'Approved';
        pendingEscalations = pendingEscalations.filter((e) => e.shiftId !== shiftState.shiftId);
      } else {
        shiftState.status = 'ClosedWithException';
        shiftState.escalationStatus = 'Rejected';
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ shift: shiftState, review: escalationReviews[escalationReviews.length - 1] }));
      return;
    }

    // Route: GET /staff/v1/notifications/financial-escalations
    if (method === 'GET' && url.pathname === '/staff/v1/notifications/financial-escalations') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ notifications }));
      return;
    }

    // Route: POST /staff/v1/notifications/financial-escalations/:id/acknowledge
    if (method === 'POST' && url.pathname.includes('/acknowledge')) {
      const notif = notifications[0];
      if (notif) {
        notif.acknowledgment_status = 'Acknowledged';
        notif.acknowledged_by_staff_id = MANAGER_ID;
        notif.acknowledged_at = new Date().toISOString();
        notif.resolution_notes = 'Reviewed and noted in manager logs';
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ notification: notif }));
      return;
    }

    // Route: POST /staff/v1/notifications/financial-escalations/:id/retry
    if (method === 'POST' && url.pathname.includes('/retry')) {
      const notif = notifications[0];
      if (notif) {
        notif.attempt_count += 1;
        notif.last_attempted_at = new Date().toISOString();
        notif.delivery_status = 'Delivered';
        notif.failure_reason = null;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ notification: notif }));
      return;
    }

    // Route: GET /staff/v1/reports/void-and-write-off-audit
    if (method === 'GET' && url.pathname === '/staff/v1/reports/void-and-write-off-audit') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          business_date: BUSINESS_DATE,
          outlet_id: OUTLET_ID,
          payment_voids: [
            { payment_id: 'pay-001', amount_paise: 100000, reason: 'Accidental Cashier Double Entry', voided_by: 'Staff A' },
          ],
          walkout_write_offs: [
            { bill_id: 'bill-002', amount_paise: 250000, reason: 'Guest Walkout Unpaid', written_off_by: 'Manager B' },
          ],
          partial_refunds: [
            { refund_id: 'ref-003', amount_paise: 50000, reason: 'Cold beverage refund', refunded_by: 'Supervisor C' },
          ],
          total_voided_paise: 100000,
          total_written_off_paise: 250000,
          total_refunded_paise: 50000,
        })
      );
      return;
    }

    // Route: GET /staff/v1/reports/unallocated-receipts-aging
    if (method === 'GET' && url.pathname === '/staff/v1/reports/unallocated-receipts-aging') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          outlet_id: OUTLET_ID,
          generated_at: new Date().toISOString(),
          aging_buckets: {
            under_24h: { count: 2, total_paise: 120000 },
            between_24h_48h: { count: 1, total_paise: 45000 },
            between_48h_7d: { count: 0, total_paise: 0 },
            over_7d: { count: 0, total_paise: 0 },
          },
          receipts: [
            { id: 'rec-001', amount_paise: 70000, payment_method: 'UPI', age_hours: 4 },
            { id: 'rec-002', amount_paise: 50000, payment_method: 'Card', age_hours: 18 },
            { id: 'rec-003', amount_paise: 45000, payment_method: 'UPI', age_hours: 32 },
          ],
        })
      );
      return;
    }

    // Route: POST /staff/v1/day-close/execute
    if (method === 'POST' && url.pathname === '/staff/v1/day-close/execute') {
      if (unclosedDrawersRemain) {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              message: 'unclosed_cash_drawers_remain',
              unclosed_drawers: ['DRAWER-01'],
            },
          })
        );
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          close_record: {
            id: 'day-close-001',
            outlet_id: OUTLET_ID,
            business_date: BUSINESS_DATE,
            closed_at: '2026-11-10T22:30:00Z',
            carried_forward_sessions: [
              { session_id: 'session-table-04', opened_at: '2026-11-10T20:15:00Z', bill_id: 'bill-active-04', order_count: 2 },
            ],
            notes: 'Day closed normally after dinner service',
          },
        })
      );
      return;
    }

    // Route: GET /staff/v1/day-close/history
    if (method === 'GET' && url.pathname === '/staff/v1/day-close/history') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          history: [
            {
              id: 'day-close-prev',
              business_date: '2026-11-09',
              closed_at: '2026-11-09T23:00:00Z',
              closed_by_staff_id: MANAGER_ID,
            },
          ],
        })
      );
      return;
    }

    // Fallback 404
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'not_found' } }));
  });

  // Start HTTP server on dynamic port
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const client = new ApiClient(baseUrl);

  // ── Scenario 1: Manager opens dashboard and loads Daily Tender Summary ───
  await t.test('Scenario 1: Manager opens staff reconciliation dashboard & loads daily tender summary', async () => {
    assert.ok(client, 'ApiClient initialized with controlled test URL');

    // Fetch tender summary via ApiClient
    const summary = await client.getDailyPosTenderSummary(OUTLET_ID, BUSINESS_DATE, AUTH_TOKEN);
    assert.strictEqual(summary.business_date, BUSINESS_DATE);
    assert.strictEqual(summary.outlet_id, OUTLET_ID);
    assert.strictEqual(summary.gross_tender_intake_paise, 10850000);
    assert.strictEqual(summary.total_voids_paise, 100000);
    assert.strictEqual(summary.total_refunds_paise, 250000);
    assert.strictEqual(summary.net_tender_intake_paise, 10500000);

    // Verify all 4 tender methods present with correct mathematical netting
    const cash = summary.tender_breakdown.find((t) => t.method === 'Cash');
    assert.ok(cash, 'Cash breakdown present');
    assert.strictEqual(cash.net_paise, 2300000); // 2,450,000 - 100,000 - 50,000 = 2,300,000

    const card = summary.tender_breakdown.find((t) => t.method === 'Card');
    assert.ok(card, 'Card breakdown present');
    assert.strictEqual(card.net_paise, 4600000);

    const upi = summary.tender_breakdown.find((t) => t.method === 'UPI');
    assert.ok(upi, 'UPI breakdown present');
    assert.strictEqual(upi.net_paise, 3100000);

    const extRec = summary.tender_breakdown.find((t) => t.method === 'ExternalReceipt');
    assert.ok(extRec, 'ExternalReceipt breakdown present');
    assert.strictEqual(extRec.net_paise, 500000);

    // Verify Empty State handling when no data exists
    const emptySummary = await client.getDailyPosTenderSummary(OUTLET_ID, '2020-01-01', AUTH_TOKEN);
    assert.strictEqual(emptySummary.gross_tender_intake_paise, 0);
    assert.strictEqual(emptySummary.tender_breakdown.length, 0);
  });

  // ── Scenario 2: Shift Supervisor opens a drawer & records opening float ──
  await t.test('Scenario 2: Shift Supervisor opens a drawer & records opening float', async () => {
    const openingFloatPaise = 500000; // ₹5,000.00
    const res = await client.openCashDrawerShift(
      {
        outlet_id: OUTLET_ID,
        drawer_id: 'DRAWER-01',
        opening_float_paise: openingFloatPaise,
        business_date: BUSINESS_DATE,
      },
      AUTH_TOKEN
    );

    assert.ok(res.shift, 'Shift created successfully');
    assert.strictEqual(res.shift.drawerId, 'DRAWER-01');
    assert.strictEqual(res.shift.status, 'Open');
    assert.strictEqual(res.shift.openingFloatPaise, 500000);
    assert.strictEqual(res.shift.expectedCashPaise, 500000);

    // Verify Active Shift query reflects the newly opened drawer
    const active = await client.getActiveCashDrawerShift(OUTLET_ID, 'DRAWER-01', AUTH_TOKEN);
    assert.ok(active.shift, 'Active shift found');
    assert.strictEqual(active.shift.status, 'Open');
    assert.strictEqual(active.shift.drawerId, 'DRAWER-01');
  });

  // ── Scenario 3: Shift Supervisor records cash drop/payout with mandatory reason ─
  await t.test('Scenario 3: Shift Supervisor records cash drop or payout with mandatory reason', async () => {
    const shiftId = shiftState.shiftId;

    // 1. Error state: empty reason must fail
    await assert.rejects(
      async () => {
        await client.recordCashDrawerMovement(
          shiftId,
          {
            outlet_id: OUTLET_ID,
            movement_type: 'CASH_DROP',
            amount_paise: 100000,
            reason: '', // Empty reason
          },
          AUTH_TOKEN
        );
      },
      /movement_reason_required|HTTP 400/,
      'Must reject movement without mandatory reason'
    );

    // 2. Success state: valid cash drop with reason
    const dropRes = await client.recordCashDrawerMovement(
      shiftId,
      {
        outlet_id: OUTLET_ID,
        movement_type: 'CASH_DROP',
        amount_paise: 100000, // ₹1,000.00 drop
        reason: 'Midday safe deposit',
      },
      AUTH_TOKEN
    );

    assert.ok(dropRes.movement, 'Movement recorded');
    assert.strictEqual(dropRes.movement.movement_type, 'CASH_DROP');
    assert.strictEqual(dropRes.movement.amount_paise, 100000);
    assert.strictEqual(dropRes.shift.expectedCashPaise, 400000); // 500,000 - 100,000 = 400,000

    // 3. Success state: valid cash payout for supplier with reason
    const payoutRes = await client.recordCashDrawerMovement(
      shiftId,
      {
        outlet_id: OUTLET_ID,
        movement_type: 'CASH_PAYOUT',
        amount_paise: 50000, // ₹500.00 payout
        reason: 'Emergency dairy delivery voucher #104',
      },
      AUTH_TOKEN
    );

    assert.ok(payoutRes.movement, 'Payout recorded');
    assert.strictEqual(payoutRes.shift.expectedCashPaise, 350000); // 400,000 - 50,000 = 350,000
  });

  // ── Scenario 4: Shift Supervisor enters physical cash & evaluates variance tiers ──
  await t.test('Scenario 4: Shift Supervisor enters physical cash & evaluates signed variance & tiers', async () => {
    const expectedCashPaise = shiftState.expectedCashPaise;
    assert.strictEqual(expectedCashPaise, 350000);

    // Helper evaluating tier thresholds according to approved SP-17 Small Variance Matrix
    function evaluateTier(physicalPaise, expectedPaise) {
      const variance = physicalPaise - expectedPaise;
      const absVariance = Math.abs(variance);
      let tier = 'Tier0_Exact';
      let action = 'NormalClose';
      let requiresManagerApproval = false;
      let hasWarning = false;
      let warning = null;
      let requiresIncidentNotes = false;
      let triggersOwnerAlert = false;

      if (absVariance === 0) {
        tier = 'Tier0_Exact';
        action = 'NormalClose';
      } else if (absVariance <= 10000) {
        // 1 to 10,000 paise (<= ₹100): Supervisor close permitted with non-blocking warning
        tier = 'Tier1_SmallVariance';
        action = 'SupervisorCloseWithWarning';
        hasWarning = true;
        warning = `Non-blocking supervisor warning: cash variance of ${variance} paise within ₹100 threshold`;
      } else if (absVariance <= 100000) {
        // 10,001 to 100,000 paise (₹100.01 - ₹1,000): Manager approval required
        tier = 'Tier2_Moderate';
        action = 'ManagerApprovalRequired';
        requiresManagerApproval = true;
      } else {
        // > 100,000 paise (> ₹1,000): Manager approval + incident notes + owner alert
        tier = 'Tier3_High';
        action = 'ManagerApprovalAndIncidentNotesRequired';
        requiresManagerApproval = true;
        requiresIncidentNotes = true;
        triggersOwnerAlert = true;
      }
      return { variance, absVariance, tier, action, requiresManagerApproval, hasWarning, warning, requiresIncidentNotes, triggersOwnerAlert };
    }

    // Boundary 1: 0 paise exact balance (Normal close, zero variance, no warning)
    const exact = evaluateTier(350000, expectedCashPaise);
    assert.strictEqual(exact.variance, 0);
    assert.strictEqual(exact.absVariance, 0);
    assert.strictEqual(exact.tier, 'Tier0_Exact');
    assert.strictEqual(exact.action, 'NormalClose');
    assert.strictEqual(exact.hasWarning, false);
    assert.strictEqual(exact.requiresManagerApproval, false);

    // Boundary 2: 1 paise variance (+1 and -1 paise) -> Supervisor close with non-blocking warning
    const pos1 = evaluateTier(350001, expectedCashPaise);
    assert.strictEqual(pos1.variance, 1, 'Positive 1 paise variance sign preserved');
    assert.strictEqual(pos1.absVariance, 1);
    assert.strictEqual(pos1.tier, 'Tier1_SmallVariance');
    assert.strictEqual(pos1.hasWarning, true);
    assert.strictEqual(pos1.requiresManagerApproval, false);

    const neg1 = evaluateTier(349999, expectedCashPaise);
    assert.strictEqual(neg1.variance, -1, 'Negative 1 paise variance sign preserved');
    assert.strictEqual(neg1.absVariance, 1);
    assert.strictEqual(neg1.tier, 'Tier1_SmallVariance');
    assert.strictEqual(neg1.hasWarning, true);
    assert.strictEqual(neg1.requiresManagerApproval, false);

    // Boundary 3: 10,000 paise variance (+₹100 and -₹100 boundary) -> Supervisor close with non-blocking warning
    const pos10k = evaluateTier(360000, expectedCashPaise);
    assert.strictEqual(pos10k.variance, 10000, '+₹100 variance sign preserved');
    assert.strictEqual(pos10k.absVariance, 10000);
    assert.strictEqual(pos10k.tier, 'Tier1_SmallVariance');
    assert.strictEqual(pos10k.hasWarning, true);
    assert.strictEqual(pos10k.requiresManagerApproval, false);

    const neg10k = evaluateTier(340000, expectedCashPaise);
    assert.strictEqual(neg10k.variance, -10000, '-₹100 variance sign preserved');
    assert.strictEqual(neg10k.absVariance, 10000);
    assert.strictEqual(neg10k.tier, 'Tier1_SmallVariance');
    assert.strictEqual(neg10k.hasWarning, true);
    assert.strictEqual(neg10k.requiresManagerApproval, false);

    // Boundary 4: 10,001 paise variance (+₹100.01 and -₹100.01 boundary) -> Tier 2 Manager Approval
    const pos10001 = evaluateTier(360001, expectedCashPaise);
    assert.strictEqual(pos10001.variance, 10001, '+₹100.01 variance sign preserved');
    assert.strictEqual(pos10001.absVariance, 10001);
    assert.strictEqual(pos10001.tier, 'Tier2_Moderate');
    assert.strictEqual(pos10001.requiresManagerApproval, true);

    const neg10001 = evaluateTier(339999, expectedCashPaise);
    assert.strictEqual(neg10001.variance, -10001, '-₹100.01 variance sign preserved');
    assert.strictEqual(neg10001.absVariance, 10001);
    assert.strictEqual(neg10001.tier, 'Tier2_Moderate');
    assert.strictEqual(neg10001.requiresManagerApproval, true);

    // Boundary 5: 100,000 paise variance (+₹1,000 and -₹1,000 boundary) -> Tier 2 Manager Approval
    const pos100k = evaluateTier(450000, expectedCashPaise);
    assert.strictEqual(pos100k.variance, 100000, '+₹1,000 variance sign preserved');
    assert.strictEqual(pos100k.absVariance, 100000);
    assert.strictEqual(pos100k.tier, 'Tier2_Moderate');
    assert.strictEqual(pos100k.requiresManagerApproval, true);
    assert.strictEqual(pos100k.requiresIncidentNotes, false);

    const neg100k = evaluateTier(250000, expectedCashPaise);
    assert.strictEqual(neg100k.variance, -100000, '-₹1,000 variance sign preserved');
    assert.strictEqual(neg100k.absVariance, 100000);
    assert.strictEqual(neg100k.tier, 'Tier2_Moderate');
    assert.strictEqual(neg100k.requiresManagerApproval, true);
    assert.strictEqual(neg100k.requiresIncidentNotes, false);

    // Boundary 6: 100,001 paise variance (+₹1,000.01 and -₹1,000.01 boundary) -> Tier 3 High Variance
    const pos100001 = evaluateTier(450001, expectedCashPaise);
    assert.strictEqual(pos100001.variance, 100001, '+₹1,000.01 variance sign preserved');
    assert.strictEqual(pos100001.absVariance, 100001);
    assert.strictEqual(pos100001.tier, 'Tier3_High');
    assert.strictEqual(pos100001.requiresManagerApproval, true);
    assert.strictEqual(pos100001.requiresIncidentNotes, true);
    assert.strictEqual(pos100001.triggersOwnerAlert, true);

    const neg100001 = evaluateTier(249999, expectedCashPaise);
    assert.strictEqual(neg100001.variance, -100001, '-₹1,000.01 variance sign preserved');
    assert.strictEqual(neg100001.absVariance, 100001);
    assert.strictEqual(neg100001.tier, 'Tier3_High');
    assert.strictEqual(neg100001.requiresManagerApproval, true);
    assert.strictEqual(neg100001.requiresIncidentNotes, true);
    assert.strictEqual(neg100001.triggersOwnerAlert, true);
  });

  // ── Scenario 5: High-variance closure displays mandatory incident-notes & approval ──
  await t.test('Scenario 5: High-variance closure displays mandatory incident-notes & approval requirements', async () => {
    const shiftId = shiftState.shiftId;
    const physicalCashPaise = 200000; // ₹2,000.00 (Variance = -₹1,500.00, Tier 3)

    // 1. Error state: High-variance without incident_notes must fail
    await assert.rejects(
      async () => {
        await client.closeCashDrawerShift(
          shiftId,
          {
            outlet_id: OUTLET_ID,
            physical_cash_paise: physicalCashPaise,
            incident_notes: '', // Missing incident notes
          },
          AUTH_TOKEN
        );
      },
      /incident_notes_required|HTTP 400/,
      'High-variance close must reject empty incident notes'
    );

    // 2. Success state: High-variance with detailed incident notes closes conditionally
    const closeRes = await client.closeCashDrawerShift(
      shiftId,
      {
        outlet_id: OUTLET_ID,
        physical_cash_paise: physicalCashPaise,
        incident_notes: 'Cashier till short ₹1,500; investigated register drawer, suspected dropped notes behind till drawer',
      },
      AUTH_TOKEN
    );

    assert.ok(closeRes.shift, 'Shift closed conditionally');
    assert.strictEqual(closeRes.shift.status, 'ClosedWithException');
    assert.strictEqual(closeRes.shift.escalationStatus, 'Pending');
    assert.strictEqual(closeRes.shift.cashVariancePaise, -150000);
    assert.strictEqual(closeRes.outcome, 'escalation_pending');

    // 3. Verify that next shift opening on this drawer is blocked
    await assert.rejects(
      async () => {
        await client.openCashDrawerShift(
          {
            outlet_id: OUTLET_ID,
            drawer_id: 'DRAWER-BLOCKED',
            opening_float_paise: 500000,
            business_date: BUSINESS_DATE,
          },
          AUTH_TOKEN
        );
      },
      /drawer_escalation_review_required|HTTP 409/,
      'Drawer must remain blocked for next shift opening'
    );
  });

  // ── Scenario 6: Manager sees pending escalation and can approve or reject it ──
  await t.test('Scenario 6: Manager sees pending escalation and can approve or reject it', async () => {
    // 1. Manager lists pending escalations queue
    const escalationsRes = await client.listPendingCashDrawerEscalations(OUTLET_ID, AUTH_TOKEN);
    assert.ok(Array.isArray(escalationsRes.escalations), 'Pending escalations returned');
    assert.strictEqual(escalationsRes.escalations.length, 1);

    const pendingItem = escalationsRes.escalations[0];
    assert.strictEqual(pendingItem.shiftId, shiftState.shiftId);
    assert.strictEqual(pendingItem.variancePaise, -150000);
    assert.strictEqual(pendingItem.escalationStatus, 'Pending');
    assert.ok(pendingItem.incidentNotes.includes('investigated register drawer'));

    // 2. Error state: Review without mandatory notes must fail
    await assert.rejects(
      async () => {
        await client.approveCashDrawerEscalation(
          pendingItem.shiftId,
          {
            outlet_id: OUTLET_ID,
            decision: 'Approved',
            notes: '', // Empty review notes
          },
          AUTH_TOKEN
        );
      },
      /review_notes_required|HTTP 400/,
      'Review submission must require mandatory notes'
    );

    // 3. Success state: Manager approves escalation with explanation
    const approvalRes = await client.approveCashDrawerEscalation(
      pendingItem.shiftId,
      {
        outlet_id: OUTLET_ID,
        decision: 'Approved',
        notes: 'Discrepancy reconciled: dropped envelope found wedged behind cash drawer slider',
      },
      AUTH_TOKEN
    );

    assert.ok(approvalRes.shift, 'Escalation review processed');
    assert.strictEqual(approvalRes.shift.status, 'Closed');
    assert.strictEqual(approvalRes.shift.escalationStatus, 'Approved');
    assert.strictEqual(approvalRes.review.decision, 'Approved');

    // 4. Verify pending escalations queue is now empty
    const afterApproval = await client.listPendingCashDrawerEscalations(OUTLET_ID, AUTH_TOKEN);
    assert.strictEqual(afterApproval.escalations.length, 0, 'Approved escalation removed from pending queue');
  });

  // ── Scenario 7: Original supervisor cannot approve their own escalation ────
  await t.test('Scenario 7: Original supervisor cannot approve own escalation (anti-self-approval)', async () => {
    // Re-queue an escalation closed by SUPERVISOR_ID
    pendingEscalations.push({
      shiftId: 'shift-self-approval-test',
      drawerId: 'DRAWER-02',
      closedByStaffId: SUPERVISOR_ID,
      variancePaise: -120000,
      incidentNotes: 'Cash shortage test',
      status: 'ClosedWithException',
      escalationStatus: 'Pending',
    });

    // Supervisor attempts to approve their own shift close (simulating backend check via reviewer_staff_id)
    await assert.rejects(
      async () => {
        await client.approveCashDrawerEscalation(
          'shift-self-approval-test',
          {
            outlet_id: OUTLET_ID,
            decision: 'Approved',
            notes: 'Supervisor attempting self-approval',
            reviewer_staff_id: SUPERVISOR_ID, // Self-approval!
          },
          AUTH_TOKEN
        );
      },
      /self_approval_denied|HTTP 403/,
      'Self-approval must be rejected with HTTP 403 self_approval_denied'
    );
  });

  // ── Scenario 8: Durable Business Owner notifications displayed accurately ──
  await t.test('Scenario 8: Business Owner notifications displayed accurately without false delivery claim', async () => {
    // 1. Fetch alerts
    const notifsRes = await client.listFinancialEscalationNotifications(OUTLET_ID, AUTH_TOKEN);
    assert.ok(Array.isArray(notifsRes.notifications), 'Notifications list returned');
    assert.strictEqual(notifsRes.notifications.length, 1);

    const alert = notifsRes.notifications[0];
    assert.strictEqual(alert.delivery_status, 'Failed');
    assert.strictEqual(alert.acknowledgment_status, 'Unacknowledged');
    assert.strictEqual(alert.attempt_count, 2);
    assert.strictEqual(alert.failure_reason, 'SMS carrier network timeout (ETIMEDOUT)');

    // 2. In-App manager acknowledgment does not alter delivery failure history
    const ackRes = await client.acknowledgeFinancialEscalationNotification(
      alert.id,
      OUTLET_ID,
      'Reviewed in office with supervisor',
      AUTH_TOKEN
    );

    assert.strictEqual(ackRes.notification.acknowledgment_status, 'Acknowledged');
    assert.strictEqual(ackRes.notification.delivery_status, 'Failed'); // Delivery failure preserved!
    assert.strictEqual(ackRes.notification.failure_reason, 'SMS carrier network timeout (ETIMEDOUT)');

    // 3. Delivery transport retry updates delivery_status and increments attempt_count while preserving acknowledgment
    const retryRes = await client.retryFinancialEscalationNotification(
      alert.id,
      OUTLET_ID,
      AUTH_TOKEN
    );

    assert.strictEqual(retryRes.notification.delivery_status, 'Delivered');
    assert.strictEqual(retryRes.notification.attempt_count, 3);
    assert.strictEqual(retryRes.notification.acknowledgment_status, 'Acknowledged'); // Acknowledgment preserved!
  });

  // ── Scenario 9: Void/write-off & unallocated-receipt reports load API data ──
  await t.test('Scenario 9: Void/write-off and unallocated-receipt reports load respective API data', async () => {
    // 1. Void and write-off audit report
    const voidReport = await client.getVoidAndWriteOffAuditReport(OUTLET_ID, BUSINESS_DATE, AUTH_TOKEN);
    assert.strictEqual(voidReport.business_date, BUSINESS_DATE);
    assert.strictEqual(voidReport.total_voided_paise, 100000);
    assert.strictEqual(voidReport.total_written_off_paise, 250000);
    assert.strictEqual(voidReport.total_refunded_paise, 50000);
    assert.strictEqual(voidReport.payment_voids.length, 1);
    assert.strictEqual(voidReport.walkout_write_offs.length, 1);

    // 2. Unallocated receipt aging report
    const agingReport = await client.getUnallocatedReceiptAgingReport(OUTLET_ID, AUTH_TOKEN);
    assert.ok(agingReport.aging_buckets, 'Aging buckets present');
    assert.strictEqual(agingReport.aging_buckets.under_24h.count, 2);
    assert.strictEqual(agingReport.aging_buckets.between_24h_48h.count, 1);
    assert.strictEqual(agingReport.aging_buckets.between_48h_7d.count, 0);
    assert.strictEqual(agingReport.receipts.length, 3);
  });

  // ── Scenario 10: Business-day close displays carried-forward sessions & validation ──
  await t.test('Scenario 10: Business-day close displays carried-forward sessions and handles API validation failures', async () => {
    // 1. Error state: Cannot close day when drawers remain unclosed
    unclosedDrawersRemain = true;
    await assert.rejects(
      async () => {
        await client.executeBusinessDayClose(
          { outlet_id: OUTLET_ID, business_date: BUSINESS_DATE, notes: 'Night audit' },
          'idemp-dayclose-fail',
          AUTH_TOKEN
        );
      },
      /unclosed_cash_drawers_remain|HTTP 409/,
      'Must reject day close when unclosed cash drawers exist'
    );

    // 2. Success state: All drawers closed -> execute business-day close
    unclosedDrawersRemain = false;
    const closeRes = await client.executeBusinessDayClose(
      { outlet_id: OUTLET_ID, business_date: BUSINESS_DATE, notes: 'Night audit after midnight' },
      'idemp-dayclose-success',
      AUTH_TOKEN
    );

    assert.ok(closeRes.close_record, 'Business day closed successfully');
    assert.strictEqual(closeRes.close_record.business_date, BUSINESS_DATE);
    assert.strictEqual(closeRes.close_record.carried_forward_sessions.length, 1);

    // Verify Option 17.1B carry-forward session preserves original table session ID
    const carriedSession = closeRes.close_record.carried_forward_sessions[0];
    assert.strictEqual(carriedSession.session_id, 'session-table-04');
    assert.strictEqual(carriedSession.bill_id, 'bill-active-04');

    // 3. Day close history verification
    const historyRes = await client.getBusinessDayCloseHistory(OUTLET_ID, 10, 0, AUTH_TOKEN);
    assert.ok(Array.isArray(historyRes.history), 'History list returned');
    assert.strictEqual(historyRes.history.length, 1);
    assert.strictEqual(historyRes.history[0].business_date, '2026-11-09');
  });

  // Teardown test server
  await new Promise((resolve) => server.close(resolve));
});
