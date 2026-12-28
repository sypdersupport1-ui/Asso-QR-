# ASSO QR ORDER — Product Completion Roadmap

Prioritized implementation roadmap to take ASSO QR ORDER from its current verified core to a polished, client-demo-ready Ordering and Billing SaaS.

---

## Phase 1 — P0 Critical Fixes & Unblocking (Immediate)

1. **Unblock & Verify Hosted Vercel Preview (`DEPLOY-001`)**
   - Confirm Vercel **Root Directory** = `./`, **Preview** env vars (including `ASSO_DEPLOY_ENV=demo`, `SUPABASE_JWT_VERIFICATION_MODE=jwks` resolved, `CORS_ALLOWED_ORIGINS` = Preview URL), and configure Preview Deployment Protection bypass / demo access.
   - Verify live `GET /health`, `GET /customer/v1/universal/cinemas`, `GET /order`, `GET /staff/kds`, and `GET /staff/v1/orders` (`401`).
2. **Fix Staff Role Revocation Contract (`FUNC-001`)**
   - Fix `ApiClient.revokeAdminStaffRole` (`packages/api-client/src/index.ts:2736-2743`) and `StaffDirectoryAdminView.tsx` to pass `{ assignment_id }` matching `admin.routes.ts:726`.
3. **Implement Itemized Order & Payment Receipt (`FUNC-002`)**
   - Add read-only receipt endpoint(s) + printable/viewable receipt modal in `StaffBillSettlementModal` and `OrderStatusTracker` (respecting KG-04/B-01: non-statutory receipt until CA tax confirmation).
4. **Eliminate Hardcoded Fallbacks & Dev-Portal Root (`UI-001`, `UI-002`, `UI-003`)**
   - Replace `/` (`apps/web/src/app/page.tsx`) with a clean commercial SaaS entry page (removing `ord-mock-01` / `mock-track-token`).
   - Fix `ManagerResolutionInboxView.tsx` styling (remove unloaded Tailwind classes, add confirmation modal + tender selector).
   - Remove `'The Spice Pavilion'`, `'#003'`, and `'outlet-default'` fallbacks from `OrderStatusTracker.tsx`, `PayFirstCheckoutView.tsx`, and `TrackOrderModal.tsx`.

---

## Phase 2 — P1 Operational Polish, RBAC Nav & Missing POS Controls

1. **Role-Filtered Navigation & Clean Reconciliation Shell (`UI-004`, `UI-005`)**
   - Filter `STAFF_NAV_ITEMS` and `ADMIN_NAV_ITEMS` by `StaffContext` roles/permissions.
   - Remove duplicate `<header>`/`<nav>` from `StaffReconciliationDashboard.tsx` and display outlet name instead of raw UUID.
   - Add `/admin/menu/modifiers` and `/admin/staff/roles` cards to `AdminDashboardOverview.tsx`.
2. **Standalone Bills Lookup & Payment Adjustment/Refund UI (`FUNC-003`, `FUNC-004`)**
   - Add `GET /staff/v1/bills` and `GET /staff/v1/bills/:id` + Bills filter/tab in `/staff/orders`.
   - Wire `SystemRoundOff`, payment refund, external-receipt refund, and cash disbursement confirmation into `packages/api-client` and `StaffBillSettlementModal.tsx` (preserving KG-01).
3. **KDS Operator & Waste Fixes (`FUNC-006`)**
   - Fix `KdsItemActionModal.tsx:148` zero-UUID `orderId` fallback and populate `OperatorPinPad` staff selector in `/staff/kds/[stationId]`.
4. **Responsive Tables & Accessibility (`UI-008`)**
   - Add `role="dialog" aria-modal="true"` to all Admin/KDS modals, `overflowX: 'auto'` to all admin tables, mobile-stacking for `MenuModifiersAdminView`, and `htmlFor`/`id` label associations.
5. **OpenAPI Spec Synchronization (`FUNC-010`)**
   - Deduplicate `staff-v1.yaml` `modifier-groups` paths, add missing KDS/auth/pricing/universal-session routes across `staff-v1.yaml` and `customer-v1.yaml`.

---

## Phase 3 — P2 Commercial Completeness & UX Polish

1. **Pagination, Search & CSV Exports (`UI-006`)** — Add search/pagination to `/staff/orders`, `/admin/menu/items`, `/admin/staff`, `/staff/day-close`, and CSV export to `/staff/reports/*`.
2. **Replace Native Browser Dialogs (`UI-007`)** — Replace `window.confirm()` / `window.prompt()` with shared accessible modals.
3. **App Router Boundaries & React Key Cleanup (`UI-009`)** — Add `not-found.tsx`, `error.tsx`, `loading.tsx`, and remove `Math.random()` key in `BusinessDayCloseView.tsx`.
4. **Cash Drawer Label Flexibility (`FUNC-007`) & Staff Session Management UI (`FUNC-008`)** — Allow custom drawer IDs and expose `/staff/v1/sessions*` device session management.

---

## Phase 4 — P3 Post-Demo / Production Hardening (Requires Separate Approval)

1. **Separate Vercel Web & API Projects** (eliminate shared env var exposure before Production).
2. **Cloud KMS (`ASSO_QR_KMS_PROVIDER`) & Key Version Rotation (`V2`)** in `context-service.ts`.
3. **Live Payment Gateway (`FUNC-005`)** when merchant credentials and CA/legal approvals (B-01, KG-01–KG-06) are unlocked.
4. **Optional KDS SSE (`FUNC-009`)** on a long-lived Node host if sub-5s latency is required.
