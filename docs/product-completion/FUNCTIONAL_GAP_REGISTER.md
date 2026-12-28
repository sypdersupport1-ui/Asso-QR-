# ASSO QR ORDER — Functional Gap Register

Every functional, integration, API-client, and OpenAPI gap identified across `apps/web`, `packages/api-client`, `services/api`, and `docs/openapi`.

---

### `FUNC-001` — `ApiClient.revokeAdminStaffRole` Sends Wrong Request Payload (Breaks UI Role Revocation)
- **Affected route/module:** `packages/api-client/src/index.ts` (`lines 2736-2743`), `services/api/src/modules/staff/admin.routes.ts` (`line 726`), `StaffDirectoryAdminView.tsx`
- **Current implementation status:** Broken / mismatched contract
- **Evidence:** `ApiClient.revokeAdminStaffRole(staffUserId, { roleName, outletId })` sends `{ staff_user_id, role_name, outlet_id }`, whereas `POST /staff/v1/admin/staff/roles/revoke` in `admin.routes.ts:726` strictly expects `{ assignment_id }`.
- **Required correction:** Update `ApiClient.revokeAdminStaffRole` and `StaffDirectoryAdminView.tsx` to pass `{ assignment_id }` (or support `assignment_id` cleanly in `api-client` + UI) and add an automated contract test.
- **Dependencies:** None
- **Priority:** `P0`
- **Acceptance criteria:** Revoking a dynamic role assignment from `/admin/staff` succeeds with HTTP 200 and persists in PostgreSQL.
- **Regression risks:** Verify `StaffDirectoryAdminView.tsx` displays `assignment_id` from `listStaff()` response.

---

### `FUNC-002` — Bill Receipt Presentation, Download & Print Flow Missing
- **Affected route/module:** `services/api/src/modules/staff/staff.routes.ts`, `services/api/src/modules/customer/customer.routes.ts`, `packages/api-client/src/index.ts`, `StaffBillSettlementModal.tsx`, `OrderStatusTracker.tsx`
- **Current implementation status:** Missing entirely
- **Evidence:** No bill receipt endpoint (`/staff/v1/bills/:id/receipt` or `/customer/v1/orders/:id/receipt`) or printable/downloadable itemized receipt UI exists anywhere in the repo.
- **Required correction:** Implement a read-only receipt projection (itemized lines, modifiers, server-calculated totals, round-off, recorded payments by method, settlement status, destination, business/outlet header — respecting KG-04/B-01 by **not** inventing GST/tax invoice numbers until CA approval) and add a Print/View Receipt view in `StaffBillSettlementModal` and `OrderStatusTracker`.
- **Dependencies:** Respect `AGENTS.md` §4.5 & KG-04 (label as `"Order & Payment Receipt"` rather than statutory tax invoice while B-01 is open).
- **Priority:** `P0`
- **Acceptance criteria:** Both staff (from settled/paid bill modal) and customer (from order tracker) can view and print a clean itemized receipt matching server paise totals.
- **Regression risks:** Must never expose raw `delivered_by_staff_id`, payment gateway secrets, or statutory GST fields blocked by B-01.

---

### `FUNC-003` — Payment Void, Payment Refund, External-Receipt Refund & Bill Adjustment Endpoints Missing from `api-client` and POS UI
- **Affected route/module:** `services/api/src/modules/staff/staff.routes.ts` (`lines 1654, 1713, 1775, 1840, 2679`), `packages/api-client/src/index.ts`, `StaffBillSettlementModal.tsx`
- **Current implementation status:** Backend implemented; `api-client` and UI missing
- **Evidence:** `POST /staff/v1/bills/:billId/payments/:paymentId/void`, `POST /staff/v1/bills/:billId/payments/:paymentId/refund`, `POST /staff/v1/external-receipts/:id/refund`, `POST /staff/v1/bills/:id/adjustments`, and `POST /staff/v1/refunds/:id/confirm-cash-disbursement` exist in `staff.routes.ts` but have zero methods in `packages/api-client/src/index.ts` and zero UI triggers in `StaffBillSettlementModal.tsx`. *(Note: Cashier self-void remains blocked by KG-01; manager-approved/owner-gated controls must respect existing backend RBAC.)*
- **Required correction:** Add `api-client` methods for payment refund, external-receipt refund, discretionary/round-off adjustments, and cash disbursement confirmation; expose authorized controls in `StaffBillSettlementModal.tsx` and `ManagerResolutionInboxView.tsx` without bypassing KG-01.
- **Dependencies:** KG-01 (do not unlock cashier self-void without CA sign-off).
- **Priority:** `P1`
- **Acceptance criteria:** Authorized staff can apply `SystemRoundOff`, record refunds, and confirm cash disbursements from the UI with full idempotency and audit logging.
- **Regression risks:** Must preserve `T` and `N` derived payment status invariants.

---

### `FUNC-004` — Standalone Bills List / Detail Lookup Endpoint Missing
- **Affected route/module:** `services/api/src/modules/staff/staff.routes.ts`, `packages/api-client/src/index.ts`, `StaffOrderInboxView.tsx`
- **Current implementation status:** Partially implemented (only accessible via `bill_id` on an order)
- **Evidence:** No `GET /staff/v1/bills` or `GET /staff/v1/bills/:id` endpoint exists; staff can only inspect a bill via `GET /staff/v1/bills/:id/payments` after finding `bill_id` on an order in `/staff/orders`.
- **Required correction:** Add `GET /staff/v1/bills` (outlet-scoped, filterable by `is_closed` / `derived_status`) and `GET /staff/v1/bills/:id`, wire to `api-client`, and provide a Bills tab/filter in `/staff/orders`.
- **Dependencies:** None
- **Priority:** `P1`
- **Acceptance criteria:** Cashiers/Managers can view all Open/Unpaid/Paid/Settled bills for an outlet even after orders are completed.
- **Regression risks:** Enforce outlet-scoped RBAC and tenant RLS.

---

### `FUNC-005` — Customer Pay-First Uses Synthetic `mock_upi`; Live Payment Gateway Not Implemented
- **Affected route/module:** `services/api/src/domain/pay-first-service.ts`, `services/api/src/infra/payment-provider/payment-provider-factory.ts`
- **Current implementation status:** Connected to mock/synthetic provider adapter
- **Evidence:** `initiatePayFirstPaymentIntentOperation` defaults `provider = 'mock_upi'` (`upi://pay?pa=merchant@asso...`), and `LivePaymentProviderAdapter` throws `'Live payment gateway HTTP dispatch not yet implemented'`.
- **Required correction:** Keep `NEXT_PUBLIC_FEATURE_ONLINE_PAYMENTS=false` for Demo V1 (per PO release scope freeze) and clearly surface Pay-at-Counter / Staff-Recorded Cash/Card/UPI as the primary demo checkout unless a real payment gateway integration is separately authorized.
- **Dependencies:** Product Owner payment gateway authorization & credentials
- **Priority:** `P2` (Explicitly excluded from Demo V1 unless separately approved)
- **Acceptance criteria:** Customer flows never imply a live real-money payment succeeded via `mock_upi` in Demo/Production.
- **Regression risks:** Preserve existing `pay-first-api.test.mjs` suite.

---

### `FUNC-006` — `KdsItemActionModal` Waste Fallback UUID & `OperatorPinPad` Manual UUID Input
- **Affected route/module:** `apps/web/src/components/staff/kds/KdsItemActionModal.tsx:148`, `apps/web/src/components/staff/kds/OperatorPinPad.tsx:206-226`, `apps/web/src/app/staff/kds/[stationId]/page.tsx`
- **Current implementation status:** Implemented with fallback gap
- **Evidence:** `KdsItemActionModal.tsx:148` falls back to `'00000000-0000-0000-0000-000000000000'` for `orderId` in `kdsLogWaste`; `/staff/kds/[stationId]/page.tsx` does not pass `availableStaff` to `OperatorPinPad`, forcing non-mock mode to show a raw UUID text input for Operator ID.
- **Required correction:** Ensure `kdsListTickets` / `KdsTicket` always supplies `orderId` (fail closed in UI if missing), and load outlet staff list via `apiClient.listStaff()` in `/staff/kds/[stationId]` for `OperatorPinPad`.
- **Dependencies:** None
- **Priority:** `P1`
- **Acceptance criteria:** KDS waste logging sends the real `orderId`, and `OperatorPinPad` shows a staff dropdown instead of requiring a manual UUID in live mode.
- **Regression risks:** Ensure staff lacking `admin.staff.read` can still enter or select their own `StaffContext.userId`.

---

### `FUNC-007` — Hardcoded Cash Drawer IDs in `/staff/cash-drawers`
- **Affected route/module:** `apps/web/src/components/staff/CashDrawerShiftManagementView.tsx:257-259`
- **Current implementation status:** Implemented with hardcoded drawer options
- **Evidence:** Drawer selector hardcodes `DRAWER-01`, `DRAWER-02`, `DRAWER-POS-01`.
- **Required correction:** Allow custom drawer identifier entry or outlet-configured drawer list while retaining `DRAWER-01` as a quick preset.
- **Dependencies:** None
- **Priority:** `P2`
- **Acceptance criteria:** Staff can open shifts for any outlet drawer label cleanly.
- **Regression risks:** Low.

---

### `FUNC-008` — Missing `POST /staff/v1/orders/:id/reject` & Staff Session Management in `api-client`
- **Affected route/module:** `services/api/src/modules/staff/staff.routes.ts:1386,1416,1448`, `packages/api-client/src/index.ts`
- **Current implementation status:** Backend partial (`cancel` exists, `reject` absent; `/sessions*` missing from `api-client`)
- **Evidence:** `Rejected` status exists in `staff-order-service.ts` guards, but only `POST /staff/v1/orders/:id/cancel` is exposed; `GET /staff/v1/sessions`, `POST /staff/v1/sessions/:id/revoke`, and `POST /staff/v1/sessions/revoke-all` lack `api-client` wrappers and UI.
- **Required correction:** Either expose `reject` cleanly (or document `cancel` as the canonical staff rejection action in `StaffOrderInboxView`) and add `/staff/v1/sessions*` to `api-client` + user profile/session security view.
- **Dependencies:** None
- **Priority:** `P2`
- **Acceptance criteria:** Staff can view and revoke active device sessions from the UI.
- **Regression risks:** Low.

---

### `FUNC-009` — KDS SSE Real-Time Stream Unused by Frontend & Missing from `api-client`
- **Affected route/module:** `services/api/src/modules/staff/kds.routes.ts:768`, `packages/api-client/src/index.ts`, `KdsDisplayView.tsx`
- **Current implementation status:** Backend SSE implemented; frontend uses 5s polling
- **Evidence:** `GET /staff/v1/outlets/:outletId/kds/stations/:stationId/events` exists in `kds.routes.ts:768` (note: long-lived SSE streams are subject to Vercel 30s `maxDuration`), while `KdsDisplayView.tsx` uses 5s `kdsPollEvents()` polling.
- **Required correction:** Keep 5s monotonic polling as the primary Vercel-safe transport and document SSE as optional for long-lived Node hosts.
- **Dependencies:** Vercel `maxDuration: 30`
- **Priority:** `P3`
- **Acceptance criteria:** KDS continues reliable 5s updates on Vercel without 504 SSE timeouts.
- **Regression risks:** None.

---

### `FUNC-010` — OpenAPI Specification Drift (`staff-v1.yaml`, `customer-v1.yaml`, `platform-v1.yaml`)
- **Affected route/module:** `docs/openapi/staff-v1.yaml`, `docs/openapi/customer-v1.yaml`, `docs/openapi/platform-v1.yaml`
- **Current implementation status:** Out of sync with implemented routes
- **Evidence:** `staff-v1.yaml` omits `/staff/v1/auth/*`, `/staff/v1/sessions*`, pricing routes, `confirm-cash-disbursement`, and all 22 `/kds/` routes, and has 4 duplicate `modifier-groups` path keys (`lines 3832, 4014, 4192, 4409`); `customer-v1.yaml` omits `GET /customer/v1/universal/session`; `platform-v1.yaml` has zero paths.
- **Required correction:** Deduplicate `staff-v1.yaml` paths, document all live customer/staff/KDS endpoints, and validate all 3 OpenAPI specs with an OpenAPI linter.
- **Dependencies:** None
- **Priority:** `P1`
- **Acceptance criteria:** Zero duplicate YAML keys and 100% route parity between Fastify routes and OpenAPI specs.
- **Regression risks:** None.
