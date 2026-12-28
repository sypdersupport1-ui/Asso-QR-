# ASSO QR ORDER — UI/UX Gap Register

Every UI/UX gap identified across `apps/web/src/app/**` and `apps/web/src/components/**`.

---

### `UI-001` — Root Page (`/`) Is a Raw Developer Portal With a Hardcoded Mock Tracking Link
- **Affected route/module:** `apps/web/src/app/page.tsx` (`HomePage`, line 232)
- **Current implementation status:** Implemented, visually incomplete / dev-portal placeholder
- **Evidence:** Renders heading `"Phase 2E.5 Reconciliation, Reporting & Business-Day Close Application"`, omits `/login`, `/order`, `/staff/orders`, `/staff/kds`, `/admin/tables`, `/admin/menu/modifiers`, and hardcodes `/customer/checkout?order_id=ord-mock-01&outlet_id=11111111-...&token=mock-track-token`.
- **Required correction:** Replace `/` with a clean commercial SaaS landing/entry hub linking to Customer Universal Ordering (`/order`), Staff Login (`/login`), Staff POS (`/staff/orders`), KDS (`/staff/kds`), and Admin (`/admin`), removing all `ord-mock-01` / `mock-track-token` links.
- **Dependencies:** None
- **Priority:** `P0`
- **Acceptance criteria:** `/` displays polished ASSO QR ORDER branding, clean role-based entry cards, and zero hardcoded mock IDs/tokens.
- **Regression risks:** Update any test asserting root `/` link text if applicable.

---

### `UI-002` — `ManagerResolutionInboxView` Uses Unloaded Tailwind Classes
- **Affected route/module:** `apps/web/src/components/staff/ManagerResolutionInboxView.tsx`, `apps/web/src/app/layout.tsx`
- **Current implementation status:** Implemented, visually broken styling
- **Evidence:** `ManagerResolutionInboxView.tsx` uses `className="p-6 max-w-5xl mx-auto ... grid-cols-1 md:grid-cols-3"`, while `apps/web/src/app/layout.tsx` imports no CSS/Tailwind stylesheet (rest of app uses inline styles). Also `Action 1` hardcodes `'Cash'` (`line 252`) and lacks a confirmation dialog.
- **Required correction:** Convert `ManagerResolutionInboxView.tsx` to match the shared design system (or configure global CSS consistently), add confirmation dialogs before Collect/Refund/Route actions, and allow selecting payment method.
- **Dependencies:** None
- **Priority:** `P0`
- **Acceptance criteria:** `/staff/resolutions` renders with proper spacing, cards, and responsive grid at desktop/tablet/mobile widths, and prompts for confirmation before mutating financial state.
- **Regression risks:** Low; isolated to `/staff/resolutions`.

---

### `UI-003` — Hardcoded Restaurant Fallbacks in Customer Tracking & Checkout
- **Affected route/module:** `apps/web/src/components/customer/OrderStatusTracker.tsx` (`lines 124-125, 373-375`), `PayFirstCheckoutView.tsx` (`line 409`), `TrackOrderModal.tsx` (`lines 90-91`)
- **Current implementation status:** Implemented with hardcoded fallback data
- **Evidence:** When `sessionStorage` metadata is absent, `OrderStatusTracker.tsx` renders `'The Spice Pavilion'`, `'The Spice Pavilion — Koramangala Flagship'`, and `'Table 4 • Dine In'`. `PayFirstCheckoutView.tsx:409` falls back to `'#003'`. `TrackOrderModal.tsx:90-91` saves `outletId: currentQrToken ?? 'outlet-default'`.
- **Required correction:** Render neutral/server-supplied outlet & destination labels (`fetchedOrder.outlet_name`, `screen_label`/`seat_number`, or generic `"Order Status"` / `"Pending assignment"`) instead of hardcoded restaurant strings or `#003`.
- **Dependencies:** Verify `GET /customer/v1/orders/:id` includes `outlet_name` or `service_context_label` if needed.
- **Priority:** `P0`
- **Acceptance criteria:** Opening `/customer/orders/[orderId]/track` in a fresh incognito tab never displays `'The Spice Pavilion'` or `'Table 4'` for a cinema or unrelated outlet order.
- **Regression risks:** Check `customer-journey.test.mjs` for any assertion on fallback text.

---

### `UI-004` — Duplicate Header & Navigation Bar in `/staff/reconciliation`
- **Affected route/module:** `apps/web/src/components/staff/StaffReconciliationDashboard.tsx` (`lines 56-234`), `apps/web/src/app/staff/layout.tsx`
- **Current implementation status:** Implemented, visually incomplete / redundant navigation
- **Evidence:** `StaffReconciliationDashboard.tsx` renders its own dark `<header>` and `<nav>` (plus raw `Outlet: <uuid>`) inside `StaffLayout`, producing two stacked top navigation bars.
- **Required correction:** Remove the redundant outer `<header>`/`<nav>` from `StaffReconciliationDashboard.tsx`, show the human-readable outlet name from `StaffContext`, and keep only sub-view tabs.
- **Dependencies:** None
- **Priority:** `P1`
- **Acceptance criteria:** `/staff/reconciliation` renders a single `StaffLayout` header and clean sub-tabs without raw UUID outlet labels.
- **Regression risks:** Low.

---

### `UI-005` — Unfiltered Staff & Admin Navigation Shells Regardless of RBAC Role
- **Affected route/module:** `apps/web/src/app/staff/layout.tsx` (`lines 8-19`), `apps/web/src/app/admin/layout.tsx` (`lines 8-20`), `apps/web/src/components/admin/AdminDashboardOverview.tsx`
- **Current implementation status:** Implemented with missing permission gating
- **Evidence:** `STAFF_NAV_ITEMS` (10 items) and `ADMIN_NAV_ITEMS` (11 items) render for all authenticated staff regardless of `roles`/`permissions`. `AdminDashboardOverview.tsx` also omits cards for `/admin/menu/modifiers` and `/admin/staff/roles`.
- **Required correction:** Filter nav items using `hasPermission` / `roles` from `StaffContext` (while keeping backend RBAC authoritative) and add `/admin/menu/modifiers` + `/admin/staff/roles` cards to `AdminDashboardOverview.tsx`.
- **Dependencies:** `StaffContext` (`permissions`, `roles`)
- **Priority:** `P1`
- **Acceptance criteria:** Cashiers/KDS staff only see authorized navigation tabs; BusinessOwner/Manager sees full tabs; `/admin` overview links to all admin modules.
- **Regression risks:** Ensure fallback if permissions array is loading.

---

### `UI-006` — Missing Pagination, Search & Export on Operational Tables
- **Affected route/module:** `StaffOrderInboxView.tsx`, `MenuItemsAdminView.tsx`, `MenuPricingAdminView.tsx`, `StaffDirectoryAdminView.tsx`, `BusinessDayCloseView.tsx`, `UnallocatedReceiptAgingView.tsx`, `VoidAndWriteOffAuditView.tsx`
- **Current implementation status:** Implemented with missing table controls
- **Evidence:** Zero pagination controls across all staff/admin tables (`BusinessDayCloseView` hardcodes `limit: 20`; `StaffOrderInboxView` and `StaffDirectoryAdminView` lack search/pagination; report pages lack CSV export).
- **Required correction:** Add client/server pagination controls, search inputs on `/staff/orders` and `/admin/staff`, and CSV export on financial reports.
- **Dependencies:** Backend pagination query params where list size grows
- **Priority:** `P2`
- **Acceptance criteria:** Tables handle >50 rows cleanly with page controls and search filtering.
- **Regression risks:** Keep default page sizes backward-compatible with existing tests.

---

### `UI-007` — Native `window.confirm()` / `window.prompt()` Instead of Styled Modals
- **Affected route/module:** `DevicePairingView.tsx:108`, `MenuCategoriesAdminView.tsx:105`, `MenuPricingAdminView.tsx:148`, `StaffDirectoryAdminView.tsx:96,144`, `MenuAvailabilityAdminView.tsx:61`
- **Current implementation status:** Implemented, visually inconsistent
- **Evidence:** Uses browser-blocking `window.confirm()` and `window.prompt()` dialogs while `StaffOrderInboxView` and `TablesAdminView` use styled confirmation modals.
- **Required correction:** Replace all `window.confirm()` / `window.prompt()` calls with a shared accessible confirmation/input modal component.
- **Dependencies:** None
- **Priority:** `P2`
- **Acceptance criteria:** Zero `window.confirm` or `window.prompt` calls remain in `apps/web/src/components/`.
- **Regression risks:** Update any component tests if they stub `window.confirm`.

---

### `UI-008` — Missing `role="dialog"`, `aria-modal`, `htmlFor`, and Mobile Table Overflow
- **Affected route/module:** `BusinessOutletsAdminView.tsx:457`, `ApprovalPoliciesAdminView.tsx:138,222`, `MenuCategoriesAdminView.tsx:190,266`, `MenuItemsAdminView.tsx:258,359`, `MenuModifiersAdminView.tsx:310,475,622`, `MenuPricingAdminView.tsx:205`, `MenuAvailabilityAdminView.tsx:161`, `StaffDirectoryAdminView.tsx:221,333`, `TableModal.tsx:115`, `QrPreviewModal.tsx:287`, `QrRotateDialog.tsx:76`, `StationSelectionView.tsx`, `DailyPosTenderSummaryView.tsx:144`, `CashDrawerShiftManagementView.tsx:251`, `StaffBillSettlementModal.tsx:396`, `StaffOrderInboxView.tsx:766`
- **Current implementation status:** Implemented with accessibility & responsive layout gaps
- **Evidence:** Admin/KDS modals omit `role="dialog" aria-modal="true"`; 6 admin tables omit `overflowX: 'auto'`; `MenuModifiersAdminView` uses fixed 2-col grids on mobile; financial/settlement `<label>` elements omit `htmlFor`/`id`.
- **Required correction:** Add `role="dialog" aria-modal="true"` + Escape-to-close on all modals, wrap all tables in `overflowX: 'auto'`, make 2-column admin grids collapse to 1 column under `768px`, and associate all `<label htmlFor>` with input `id`s.
- **Dependencies:** None
- **Priority:** `P1`
- **Acceptance criteria:** Zero horizontal page overflow at `390px` width; all modals pass keyboard/ARIA checks; all form labels focus their inputs.
- **Regression risks:** Low.

---

### `UI-009` — Missing Next.js Route Error, Loading & Not-Found Boundaries + `Math.random()` Key
- **Affected route/module:** `apps/web/src/app/` (global), `BusinessDayCloseView.tsx:318`
- **Current implementation status:** Missing entirely / minor React anti-pattern
- **Evidence:** No `loading.tsx`, `error.tsx`, or `not-found.tsx` files exist in `apps/web/src/app/`. `BusinessDayCloseView.tsx:318` uses `key={recId || Math.random().toString()}`.
- **Required correction:** Add `app/not-found.tsx`, `app/error.tsx`, and route-group `loading.tsx` skeletons; replace `Math.random()` key with deterministic index/ID.
- **Dependencies:** None
- **Priority:** `P2`
- **Acceptance criteria:** Navigating to unknown routes renders a branded 404 page with a safe return link; runtime errors render a recoverable error boundary.
- **Regression risks:** Low.
