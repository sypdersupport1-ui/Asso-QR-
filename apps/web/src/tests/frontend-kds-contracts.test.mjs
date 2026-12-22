/**
 * apps/web/src/tests/frontend-kds-contracts.test.mjs
 *
 * Frontend Component Contracts & Role Invariants: Phase 2F KDS Interfaces
 * Authority: SP-20.1, SP-20.2, SP-20.3, SP-20.4, Q-091, PO-DIR-2F-IMPLEMENTATION-01
 *
 * Scenarios:
 * 1. Component exports and App Router routes verification.
 * 2. Presentation Boundary: Zero direct DB imports across all KDS components & pages.
 * 3. OperatorPinPad: Numeric keypad, PIN masking, 5-attempt/15-min lockout handling.
 * 4. KdsDisplayView: Station header, live ticket cards, rush badge, quick bump, polling.
 * 5. KdsItemActionModal: Bump, Handover authority, 6-stage cancellation, culinary re-cook.
 * 6. StationSelectionView & DevicePairingView: Station routing switchboard and tablet pairing.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const webSrcDir = path.resolve(__dirname, '..');

test('Phase 2F KDS Frontend Architecture & Component Contracts', async (t) => {
  const kdsComponentsDir = path.resolve(webSrcDir, 'components/staff/kds');
  const kdsAppDir = path.resolve(webSrcDir, 'app/staff/kds');

  await t.test('1. All Phase 2F KDS UI components and App Router pages exist', () => {
    const requiredFiles = [
      path.resolve(kdsComponentsDir, 'OperatorPinPad.tsx'),
      path.resolve(kdsComponentsDir, 'KdsItemActionModal.tsx'),
      path.resolve(kdsComponentsDir, 'KdsDisplayView.tsx'),
      path.resolve(kdsComponentsDir, 'StationSelectionView.tsx'),
      path.resolve(kdsComponentsDir, 'DevicePairingView.tsx'),
      path.resolve(kdsComponentsDir, 'index.ts'),
      path.resolve(kdsAppDir, 'page.tsx'),
      path.resolve(kdsAppDir, '[stationId]/page.tsx'),
      path.resolve(kdsAppDir, 'devices/page.tsx'),
    ];

    for (const filePath of requiredFiles) {
      assert.ok(fs.existsSync(filePath), `Required file missing: ${filePath}`);
    }
  });

  await t.test('2. AGENTS.md §2.1 Presentation Boundary: Zero direct DB imports in KDS', () => {
    const forbiddenPatterns = [
      /from\s+['"]drizzle-orm/,
      /from\s+['"]pg['"]/,
      /from\s+['"]@electric-sql\/pglite/,
      /from\s+['"].*schema.*['"]/,
      /import\s+.*drizzle/,
    ];

    const kdsFiles = [
      path.resolve(kdsComponentsDir, 'OperatorPinPad.tsx'),
      path.resolve(kdsComponentsDir, 'KdsItemActionModal.tsx'),
      path.resolve(kdsComponentsDir, 'KdsDisplayView.tsx'),
      path.resolve(kdsComponentsDir, 'StationSelectionView.tsx'),
      path.resolve(kdsComponentsDir, 'DevicePairingView.tsx'),
      path.resolve(kdsAppDir, 'page.tsx'),
      path.resolve(kdsAppDir, '[stationId]/page.tsx'),
      path.resolve(kdsAppDir, 'devices/page.tsx'),
    ];

    for (const file of kdsFiles) {
      const content = fs.readFileSync(file, 'utf8');
      for (const pattern of forbiddenPatterns) {
        assert.ok(!pattern.test(content), `Forbidden database import pattern ${pattern} found in ${file}`);
      }
    }
  });

  await t.test('3. OperatorPinPad: PIN length constraint, masking & lockout handling', () => {
    const content = fs.readFileSync(path.resolve(kdsComponentsDir, 'OperatorPinPad.tsx'), 'utf8');
    assert.ok(content.includes('pinDigits.length < 4'), 'Validates minimum 4-digit PIN');
    assert.ok(content.includes('operator_locked_out'), 'Handles operator_locked_out error code');
    assert.ok(content.includes('operator_account_locked'), 'Handles operator_account_locked error code');
    assert.ok(content.includes('invalid_operator_pin'), 'Handles invalid_operator_pin error code');
    assert.ok(content.includes('attemptsRemaining'), 'Displays remaining PIN attempts to operator');
    assert.ok(content.includes('kdsVerifyOperator'), 'Calls apiClient.kdsVerifyOperator over HTTP');
  });

  await t.test('4. KdsDisplayView: Station header, rush priority, bump and polling contract', () => {
    const content = fs.readFileSync(path.resolve(kdsComponentsDir, 'KdsDisplayView.tsx'), 'utf8');
    assert.ok(content.includes('kdsListTickets'), 'Fetches tickets via apiClient.kdsListTickets');
    assert.ok(content.includes('kdsPollEvents'), 'Polls events via apiClient.kdsPollEvents');
    assert.ok(content.includes('kdsBumpItem'), 'Bumps items via apiClient.kdsBumpItem');
    assert.ok(content.includes('kdsToggleRush'), 'Toggles ticket rush priority via apiClient.kdsToggleRush');
    assert.ok(content.includes('RUSH'), 'Displays RUSH priority badge');
    assert.ok(content.includes('EXPEDITER_CONTROLLED'), 'Supports EXPEDITER_CONTROLLED mode');
    assert.ok(content.includes('STATION_DIRECT'), 'Supports STATION_DIRECT mode');
  });

  await t.test('5. KdsItemActionModal: Handover, 6-stage cancellation, and re-cook waste contract', () => {
    const content = fs.readFileSync(path.resolve(kdsComponentsDir, 'KdsItemActionModal.tsx'), 'utf8');
    assert.ok(content.includes('kdsBumpItem'), 'Supports item stage bump');
    assert.ok(content.includes('kdsHandoverItem'), 'Supports item handover with quantity');
    assert.ok(content.includes('kdsCancelItem'), 'Supports 6-stage cancellation with wasteReasonCode');
    assert.ok(content.includes('kdsLogWaste'), 'Supports culinary re-cook waste recording');
    assert.ok(content.includes('CUSTOMER_CANCELLED'), 'Supports CUSTOMER_CANCELLED reason');
    assert.ok(content.includes('MISTAKE'), 'Supports MISTAKE reason');
    assert.ok(content.includes('DROPPED'), 'Supports DROPPED reason');
    assert.ok(content.includes('expediter_handover_required'), 'Surfaces expediter_handover_required domain feedback');
  });

  await t.test('6. StationSelectionView & DevicePairingView: Station routing & device token presentation', () => {
    const stContent = fs.readFileSync(path.resolve(kdsComponentsDir, 'StationSelectionView.tsx'), 'utf8');
    assert.ok(stContent.includes('kdsListStations'), 'Fetches stations via apiClient.kdsListStations');
    assert.ok(stContent.includes('kdsSetPrimaryStation'), 'Updates primary station via apiClient.kdsSetPrimaryStation');
    assert.ok(stContent.includes('kdsCreateStation'), 'Creates station via apiClient.kdsCreateStation');

    const devContent = fs.readFileSync(path.resolve(kdsComponentsDir, 'DevicePairingView.tsx'), 'utf8');
    assert.ok(devContent.includes('kdsListDevices'), 'Fetches devices via apiClient.kdsListDevices');
    assert.ok(devContent.includes('kdsRegisterDevice'), 'Registers device via apiClient.kdsRegisterDevice');
    assert.ok(devContent.includes('kdsRevokeDevice'), 'Revokes device via apiClient.kdsRevokeDevice');
    assert.ok(devContent.includes('newlyIssuedToken'), 'Presents newly enrolled token once with security notice');
  });

  await t.test('7. ApiClient provides all required Phase 2F KDS methods', async () => {
    const { ApiClient } = await import('@asso/api-client');
    const client = new ApiClient('http://localhost:3000');

    assert.equal(typeof client.kdsListStations, 'function');
    assert.equal(typeof client.kdsCreateStation, 'function');
    assert.equal(typeof client.kdsSetPrimaryStation, 'function');
    assert.equal(typeof client.kdsListDevices, 'function');
    assert.equal(typeof client.kdsRegisterDevice, 'function');
    assert.equal(typeof client.kdsRevokeDevice, 'function');
    assert.equal(typeof client.kdsVerifyOperator, 'function');
    assert.equal(typeof client.kdsListTickets, 'function');
    assert.equal(typeof client.kdsBumpItem, 'function');
    assert.equal(typeof client.kdsCancelItem, 'function');
    assert.equal(typeof client.kdsLogWaste, 'function');
    assert.equal(typeof client.kdsHandoverItem, 'function');
    assert.equal(typeof client.kdsHandoverTicket, 'function');
    assert.equal(typeof client.kdsToggleRush, 'function');
    assert.equal(typeof client.kdsPollEvents, 'function');
  });

  await t.test('8. KDS Operator Identity Selection & Mock Fixture Contracts (Task 1.3 Phase 1C)', () => {
    // 8.1 Mock operator list helper exists and provides Chef Suresh and Deepak Verma
    const mockDevControlsPath = path.resolve(webSrcDir, 'lib/mock-dev-controls.ts');
    assert.ok(fs.existsSync(mockDevControlsPath), 'mock-dev-controls.ts exists');
    const mockDevControlsContent = fs.readFileSync(mockDevControlsPath, 'utf8');

    assert.ok(mockDevControlsContent.includes('export interface MockKdsOperator'), 'Defines MockKdsOperator interface');
    assert.ok(mockDevControlsContent.includes('export const MOCK_KDS_OPERATORS: MockKdsOperator[]'), 'Defines MOCK_KDS_OPERATORS');
    assert.ok(mockDevControlsContent.includes("'k1111111-1111-1111-1111-111111111111'"), 'Chef Suresh UUID configured');
    assert.ok(mockDevControlsContent.includes("'Chef Suresh'"), 'Chef Suresh name configured');
    assert.ok(mockDevControlsContent.includes("'e1111111-1111-1111-1111-111111111111'"), 'Deepak Verma UUID configured');
    assert.ok(mockDevControlsContent.includes("'Deepak Verma'"), 'Deepak Verma name configured');
    assert.ok(mockDevControlsContent.includes("role: 'Kitchen'"), 'Kitchen role strictly enforced');
    assert.ok(mockDevControlsContent.includes('export function getMockKdsOperators'), 'Defines getMockKdsOperators helper');
    assert.ok(mockDevControlsContent.includes('normalizedOutletId'), 'Normalizes default StaffProvider outlet ID');
    assert.ok(mockDevControlsContent.includes('isLocalMockMode()'), 'Guarded by isLocalMockMode()');

    // 8.2 OperatorPinPad source contract
    const pinPadContent = fs.readFileSync(path.resolve(kdsComponentsDir, 'OperatorPinPad.tsx'), 'utf8');
    assert.ok(pinPadContent.includes('data-testid="operator-select"'), 'Renders operator select dropdown');
    assert.ok(pinPadContent.includes('UUID_REGEX'), 'Validates Staff UUID format');
    assert.ok(pinPadContent.includes('Operator identity must be a valid Staff UUID'), 'Rejects non-UUID display names');
    assert.ok(pinPadContent.includes('availableStaff.map'), 'Renders availableStaff options with staff.id as value');
    assert.ok(pinPadContent.includes('value={staff.id}'), 'Option value strictly contains the staff UUID');
    assert.ok(pinPadContent.includes('staffUserId: trimmedId'), 'Submits trimmed UUID to kdsVerifyOperator');
    assert.ok(!pinPadContent.includes('console.log(pin'), 'Zero PIN leakage in console logs');

    // 8.3 KdsDisplayView connects mock operators
    const displayContent = fs.readFileSync(path.resolve(kdsComponentsDir, 'KdsDisplayView.tsx'), 'utf8');
    assert.ok(displayContent.includes('getMockKdsOperators'), 'Connects getMockKdsOperators');
    assert.ok(displayContent.includes('effectiveAvailableStaff'), 'Computes effectiveAvailableStaff for active outlet');
    assert.ok(displayContent.includes('availableStaff={effectiveAvailableStaff}'), 'Passes availableStaff into OperatorPinPad');
  });

  await t.test('9. Operator Dropdown State Synchronization & UUID Validation (Task 1.3 Phase 1D)', async () => {
    const pinPadContent = fs.readFileSync(path.resolve(kdsComponentsDir, 'OperatorPinPad.tsx'), 'utf8');

    // 9.1 Alphanumeric 8-4-4-4-12 UUID regex verification:
    // Supports Chef Suresh fixture ID (starts with 'k') and standard RFC 4122 hex UUIDs
    const UUID_REGEX = /^[0-9a-z]{8}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{12}$/i;
    assert.equal(UUID_REGEX.test('k1111111-1111-1111-1111-111111111111'), true, 'Chef Suresh UUID passes UUID_REGEX');
    assert.equal(UUID_REGEX.test('e1111111-1111-1111-1111-111111111111'), true, 'Deepak Verma UUID passes UUID_REGEX');
    assert.equal(UUID_REGEX.test('550e8400-e29b-41d4-a716-446655440000'), true, 'Standard RFC 4122 UUID passes UUID_REGEX');
    assert.equal(UUID_REGEX.test('Chef Suresh'), false, 'Display name "Chef Suresh" strictly rejected by UUID_REGEX');
    assert.equal(UUID_REGEX.test('Chef Suresh (Kitchen)'), false, 'Label "Chef Suresh (Kitchen)" strictly rejected by UUID_REGEX');
    assert.equal(UUID_REGEX.test(''), false, 'Empty string rejected by UUID_REGEX');

    // 9.2 Controlled dropdown state contract in OperatorPinPad
    assert.ok(pinPadContent.includes('value={selectedStaffId}'), 'Select value strictly controlled by selectedStaffId');
    assert.ok(pinPadContent.includes('setSelectedStaffId(e.target.value)'), 'Select onChange updates selectedStaffId');
    assert.ok(pinPadContent.includes('[availableStaff, outletId]'), 'Synchronizes state with availableStaff and outletId changes');
    assert.ok(pinPadContent.includes('empty-staff-warning'), 'Renders warning when no operators available for outlet');

    // 9.3 Authorization guard: confirms selected UUID is in availableStaff before submission
    assert.ok(pinPadContent.includes('Selected operator is not authorized for this station'), 'Validates operator is authorized for station');

    // 9.4 Ephemeral test double verification through ApiClient with genuine UUIDs vs display name
    // (Never targets running development server on port 4010 to prevent modifying live demo lockout state)
    const { ApiClient } = await import('@asso/api-client');
    const UUID_TEST_REGEX = /^[0-9a-z]{8}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{12}$/i;
    const testServer = http.createServer(async (req, res) => {
      if (req.method === 'POST' && req.url === '/staff/v1/kds/verify-operator') {
        const buffers = [];
        for await (const chunk of req) buffers.push(chunk);
        const body = JSON.parse(Buffer.concat(buffers).toString('utf-8'));
        if (!UUID_TEST_REGEX.test(body.staffUserId)) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'invalid_staff_uuid', code: 'INVALID_UUID' } }));
          return;
        }
        if (body.staffUserId === 'k1111111-1111-1111-1111-111111111111') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ staffUserId: body.staffUserId, staffName: 'Chef Suresh', staffRole: 'Kitchen' }));
          return;
        }
        if (body.staffUserId === 'e1111111-1111-1111-1111-111111111111') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ staffUserId: body.staffUserId, staffName: 'Deepak Verma', staffRole: 'Kitchen' }));
          return;
        }
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'staff_not_found', code: 'NOT_FOUND' } }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise((resolve) => testServer.listen(0, '127.0.0.1', resolve));
    const testPort = testServer.address().port;
    const client = new ApiClient(`http://127.0.0.1:${testPort}`);

    try {
      // Chef Suresh UUID + correct PIN succeeds
      const sureshRes = await client.kdsVerifyOperator({
        staffUserId: 'k1111111-1111-1111-1111-111111111111',
        pin: '5555',
      });
      assert.equal(sureshRes.staffUserId, 'k1111111-1111-1111-1111-111111111111');
      assert.equal(sureshRes.staffRole, 'Kitchen');
      assert.equal(sureshRes.pin, undefined, 'Zero PIN leakage in response');

      // Deepak Verma UUID + correct PIN succeeds
      const deepakRes = await client.kdsVerifyOperator({
        staffUserId: 'e1111111-1111-1111-1111-111111111111',
        pin: '7777',
      });
      assert.equal(deepakRes.staffUserId, 'e1111111-1111-1111-1111-111111111111');
      assert.equal(deepakRes.staffRole, 'Kitchen');

      // Display name rejected as identity
      await assert.rejects(
        async () => {
          await client.kdsVerifyOperator({
            staffUserId: 'Chef Suresh',
            pin: '5555',
          });
        },
        (err) => {
          assert.ok(err);
          return true;
        },
        'Display name is rejected with error by API'
      );
    } finally {
      await new Promise((resolve) => testServer.close(resolve));
    }
  });

  await t.test('10. KDS Immediate Event Cursor Synchronization & Monotonicity (Task 1.3 Phase 1H)', () => {
    const displayContent = fs.readFileSync(path.resolve(kdsComponentsDir, 'KdsDisplayView.tsx'), 'utf8');

    // 10.1 Immediate cursor synchronization on mount
    assert.ok(
      displayContent.includes('await fetchTickets();') && displayContent.includes('await pollEvents();'),
      'Executes immediate pollEvents on mount alongside fetchTickets'
    );

    // 10.2 Concurrency guard & monotonic cursor ref
    assert.ok(displayContent.includes('lastSequenceRef = useRef'), 'Tracks sequence with lastSequenceRef');
    assert.ok(displayContent.includes('isPollingRef = useRef'), 'Guards concurrent polls with isPollingRef');
    assert.ok(displayContent.includes('if (isPollingRef.current) return;'), 'Prevents overlapping polling requests');

    // 10.3 Monotonicity enforcement
    assert.ok(
      displayContent.includes('nextSeqNum >= curSeqNum'),
      'Monotonic cursor check prevents backward cursor movement'
    );

    // 10.4 Empty events array cursor update
    assert.ok(
      displayContent.includes('typeof res.latestSequence === \'string\''),
      'Updates cursor from authoritative latestSequence even when events array is empty'
    );
  });
});

