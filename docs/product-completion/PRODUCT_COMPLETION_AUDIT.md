# ASSO QR ORDER — Product Completion & UI Readiness Audit

**Authority:** Product Owner  
**Scope:** Ordering and Billing SaaS (Restaurant Dine-In, Takeaway/Counter, Cinema Seat-Delivery, POS, KDS, Billing & Reporting, Admin)  
**Branch Audited:** `preview/vercel-services-demo` (`3d5c5c1`)  
**Mode:** Read-Only Repository & Deployment Audit  

---

## 1. Executive Summary

ASSO QR ORDER has a **strong, security-hardened transactional backend** (481/481 API tests passing, strict tenant RLS, integer-paise financial correctness, idempotent order/payment/settlement primitives, SP-21 modifier validation, and verified Cinema Universal QR isolation) paired with **33 Next.js App Router pages** wired exclusively through `packages/api-client` (zero direct DB access from Next.js).

However, the application is **not yet client-demo-ready as a polished commercial SaaS** due to:
1. **Deployment blocker on Vercel Preview:** Vercel Authentication (`302` → `vercel.com/sso-api`) currently blocks public/mobile QR access to the Preview URL.
2. **Critical functional & contract bugs:**
   - `ApiClient.revokeAdminStaffRole` (`packages/api-client/src/index.ts:2736-2743`) sends `{ staff_user_id, role_name, outlet_id }` instead of `{ assignment_id }` expected by `POST /staff/v1/admin/staff/roles/revoke`, breaking UI role revocation.
   - **Bill Receipt Generation / Print** is completely missing (no backend endpoint, `api-client` method, or customer/POS receipt view).
   - **Live Payment Gateway** in Pay-First checkout defaults to `mock_upi` synthetic strings; `LivePaymentProviderAdapter` throws `'Live payment gateway HTTP dispatch not yet implemented'`.
   - **9 implemented backend endpoints** (payment void, payment refund, external-receipt refund, bill adjustments, cash disbursement confirmation, KDS SSE events, staff sessions list/revoke/revoke-all) are missing from `packages/api-client/src/index.ts`.
3. **UI/UX & Commercial Polish Gaps:**
   - Root `/` (`apps/web/src/app/page.tsx`) is a developer-portal link grid with a hardcoded mock checkout link (`token=mock-track-token`) and missing `/login`, `/order`, `/staff/orders`, `/staff/kds`.
   - `ManagerResolutionInboxView.tsx` uses Tailwind utility classes while `app/layout.tsx` imports no Tailwind stylesheet.
   - Hardcoded fallback strings (`The Spice Pavilion`, `#003`, `00000000-...`) leak into `OrderStatusTracker.tsx`, `PayFirstCheckoutView.tsx`, and `KdsItemActionModal.tsx`.
   - Staff & Admin navigation shells render all 10–11 tabs unconditionally without RBAC filtering; `StaffReconciliationDashboard.tsx` renders a duplicate header/nav inside `StaffLayout`.
   - Zero pagination on operational tables, inconsistent native `window.confirm()`/`window.prompt()` dialogs, missing `overflowX: 'auto'` on several admin tables, and missing `role="dialog"` / `htmlFor` accessibility attributes.

---

## 2. Screen-by-Screen Classification Matrix (All 33 Routes)

| Route | Classification | API Connected | Key Evidence / Gaps |
|---|---|---|---|
| `/` | Implemented, visually incomplete (dev portal) | No | Dev portal heading; hardcoded mock checkout URL (`page.tsx:232`); omits `/login`, `/order`, `/staff/orders`, `/staff/kds` |
| `/login` | Implemented & functional | Yes (`POST /staff/v1/auth/session`) | Clean Supabase login + session exchange; no forgot-password flow |
| `/order` | Implemented & functional | Yes (`GET/POST /customer/v1/universal/*`) | Complete 4-step cinema wizard; inline styles only |
| `/customer` | Implemented & functional | Yes (redirects to `/customer/[token]`) | Clean QR scan prompt fallback |
| `/customer/[token]` | Implemented & functional | Yes (`GET /customer/v1/qr/:token`) | Skeleton + error retry + auto-redirect |
| `/customer/[token]/menu` | Implemented, minor fallback gaps | Yes (`GET /customer/v1/menu`, `POST /orders*`) | Full SP-21 modifiers & dual checkout; `TrackOrderModal.tsx:90-91` stores fallback IDs on manual lookup |
| `/customer/checkout` | Implemented, mock payment gateway | Yes (`getHoldStatus`, `getPaymentIntent`) | `PayFirstCheckoutView.tsx:409` falls back to `#003`; synthetic `mock_upi` intent |
| `/customer/orders/[orderId]/track` | Implemented, minor fallback & missing receipt | Yes (`GET /customer/v1/orders/:id`) | `OrderStatusTracker.tsx:373-375` falls back to `'The Spice Pavilion'`; no receipt download/print |
| `/staff/orders` | Implemented, missing receipt & pagination | Yes (`listStaffOrders`, `accept`, `deliver`, `recordPayment`, `settle`, `writeOff`, `turnover`) | Full POS payment/settlement modal; no pagination/search; no receipt view; `<label>` missing `htmlFor` |
| `/staff/kds` | Implemented & functional | Yes (`kdsListStations`, `kdsCreateStation`, `kdsSetPrimaryStation`) | Dark KDS UI; `+ New Station` modal lacks `role="dialog"` |
| `/staff/kds/[stationId]` | Implemented, minor fallback gaps | Yes (`kdsListTickets`, `kdsPollEvents`, bump/rush/handover/waste) | `KdsItemActionModal.tsx:148` falls back to zero UUID for `orderId`; `OperatorPinPad` falls back to manual UUID input if `availableStaff` empty |
| `/staff/kds/devices` | Implemented, minor UI inconsistency | Yes (`kdsListDevices`, `kdsRegisterDevice`, `kdsRevokeDevice`) | Uses `window.confirm()` (`line 108`) |
| `/staff/cash-drawers` | Implemented, minor hardcoded drawer list | Yes (`getActiveCashDrawerShift`, `open`, `movement`, `close`) | Hardcoded `DRAWER-01/02/POS-01` (`lines 257-259`); labels lack `htmlFor` |
| `/staff/reconciliation` | Implemented, visually/nav duplicated | Yes (`getDailyPosTenderSummary`) | Renders duplicate `<header>` + `<nav>` inside `StaffLayout` (`lines 56-234`) |
| `/staff/day-close` | Implemented, minor UI gaps | Yes (`getDailyPosTenderSummary`, `getBusinessDayCloseHistory`, `executeBusinessDayClose`) | Hardcoded `limit: 20`; `Math.random()` React key fallback (`line 318`) |
| `/staff/escalations` | Implemented & functional | Yes (`listPendingCashDrawerEscalations`, `approveCashDrawerEscalation`) | Anti-self-approval check intact |
| `/staff/alerts` | Implemented & functional | Yes (`listFinancialEscalationNotifications`, `retry`, `acknowledge`) | Master-detail ledger working |
| `/staff/resolutions` | Implemented, visually broken styling | Yes (`listManagerResolutionOrders`, `resolve*`) | Uses Tailwind classes without Tailwind CSS loaded in `app/layout.tsx`; no confirm dialog; hardcodes `'Cash'` on `Action 1` |
| `/staff/reports/unallocated-receipts` | Implemented, missing export/pagination | Yes (`getUnallocatedReceiptAgingReport`) | No pagination or CSV export |
| `/staff/reports/voids-writeoffs` | Implemented, missing export/pagination | Yes (`getVoidAndWriteOffAuditReport`) | No pagination or CSV export |
| `/admin` | Implemented, minor nav omission | Yes (multiple admin `list*` calls) | Omits `/admin/menu/modifiers` and `/admin/staff/roles` overview cards |
| `/admin/business` | Implemented, minor a11y gaps | Yes (`getBusiness`, `updateBusiness`, `listOutlets`, `updateOutlet`, `screens*`) | Outlet modal lacks `role="dialog" aria-modal="true"` |
| `/admin/approval-policies` | Implemented, minor responsive/a11y gaps | Yes (`listApprovalPolicies`, `updateApprovalPolicy`) | Table lacks `overflowX: 'auto'`; modal lacks `role="dialog"` |
| `/admin/menu/categories` | Implemented, minor UI/a11y gaps | Yes (`list/create/update/deleteMenuCategory`) | Uses `window.confirm()`; table lacks `overflowX: 'auto'`; modals lack `role="dialog"` |
| `/admin/menu/items` | Implemented, minor UI/a11y gaps | Yes (`list/create/updateMenuItem`) | No pagination; table lacks `overflowX: 'auto'`; modals lack `role="dialog"` |
| `/admin/menu/modifiers` | Implemented, minor responsive gap | Yes (full modifier groups/options/item assignment CRUD) | Options table lacks `overflowX: 'auto'`; fixed 2-col grid on mobile |
| `/admin/menu/pricing` | Implemented, minor UI/a11y gaps | Yes (`setMenuItemPrice`, `set/deleteOutletMenuItemOverridePrice`) | Uses `window.confirm()`; table lacks `overflowX: 'auto'`; no pagination |
| `/admin/menu/availability` | Implemented, minor UI/a11y gaps | Yes (`setMenuItemAvailability`) | Uses `window.prompt()`; table lacks `overflowX: 'auto'` |
| `/admin/staff` | Implemented with **broken role revoke** | Yes (`list/create/updateStaff`, `assign/revokeStaffRole`) | `revokeAdminStaffRole` sends wrong payload (`assignment_id` mismatch); uses `window.confirm()`; no pagination |
| `/admin/staff/roles` | Implemented & functional | Yes (`listRoleTemplates`) | Read-only RBAC role & permission matrix |
| `/admin/tables` | Implemented, minor a11y gaps | Yes (`list/create/updateServiceContext`, `get/rotateQr`) | Polished filters & print modal; modals lack `role="dialog"` |
| `/admin/tables/print` | Implemented & functional | Yes (`getAdminServiceContextsBulkQr`) | Dedicated A4 print sheet engine |

---

## 3. Domain & Cross-Cutting Summary

- **Customer Experience:** Restaurant QR (`GET /customer/v1/qr/:token`), Universal Cinema QR (`GET/POST /customer/v1/universal/*`), SP-21 modifiers, cart, standard order (`POST /customer/v1/orders`), and tracking work end-to-end. Pay-First uses synthetic `mock_upi` intents until a live gateway is approved/wired.
- **Staff & Billing:** Order inbox, accept, cancel, seat-delivery handover, KDS prep/handover, Cash/Card/UPI payment recording, partial/full settlement, write-offs, cash drawers, reconciliation, and day-close work end-to-end. Receipt generation/printing, payment void/refund UI, and standalone bills lookup are missing.
- **Admin:** Business, outlet, cinema screen, KDS station/routing, categories, items, modifiers, pricing, availability, and QR context management work end-to-end. Staff role revocation fails due to `api-client` payload mismatch.
- **OpenAPI Drift:** `staff-v1.yaml` is missing `/staff/v1/auth/*`, `/staff/v1/sessions*`, pricing routes, and all 22 KDS routes, and has duplicate YAML keys for `modifier-groups`.
