# ASSO QR ORDER — Finance Authorization Permission Matrix & Security Risk Review

**Document Status:** FOR PRODUCT OWNER APPROVAL — NO CODE, MIGRATION, OR PERMISSION CHANGES APPLIED  
**Execution Mode:** Read-Only Security & RBAC Analysis  
**Authoritative References:**
- `services/api/src/domain/rbac-service.ts` (`authorize()` line 79, `assertAuthorized()` line 359)
- `services/api/src/domain/cash-drawer-service.ts` (6 broken call sites: lines `224, 321, 404, 873, 920, 976`)
- `services/api/src/domain/reconciliation-service.ts` (5 broken call sites: lines `113, 306, 496, 608, 846`)
- `packages/db/migrations/0006_graceful_ultimo.sql` (lines 83–95)
- `packages/db/migrations/0021_cash_drawer_and_business_day_close.sql` (lines 291–299)
- `packages/db/migrations/0022_financial_escalation_notifications.sql` (lines 187–190)

---

## 1. Root Cause & Actual Runtime Security Risk

### 1.1 Signature & Contract Mismatch (The 11 `TS2554` Errors)

In `services/api/src/domain/rbac-service.ts`:
- **`authorize(tx, params)` (line 79)** accepts **2 arguments**: `(tx, { principal, permission, tenantId, outletId })`. It **never throws** — on denial it returns `{ allowed: false, code, reason }`.
- **`assertAuthorized(tx, params)` (line 359)** accepts the same **2 arguments**, calls `authorize()`, and **throws `RbacError` (`403`)** if `!decision.allowed`.

All 11 call sites in `cash-drawer-service.ts` and `reconciliation-service.ts` instead call:
```ts
await authorize(principal, '<permission>', outletId);
```
Because of this mismatch:
1. `tx` receives `principal` (not a DB transaction).
2. `params` receives a string (`'<permission>'`), so `params.principal` is `undefined`.
3. `authorize()` immediately hits line 83 (`if (!principal || !principal.userId || !principal.tenantId)`) and **returns `{ allowed: false, code: 'missing_auth_context' }` without querying the database or throwing**.
4. None of the 11 call sites inspect the return value — execution proceeds unconditionally!

### 1.2 Risk Classification: Fail-Open vs. Hard-Coded Bypass

| Service | Sites | Additional Guard Present? | Actual Runtime Risk |
|---|---|---|---|
| **`cash-drawer-service.ts`** | **6** (`224, 321, 404, 873, 920, 976`) | **NO `principal.role` check.** Only `assertStaffOutletAssignment(tx, principal, outletId)` runs. Route layer (`staff.routes.ts`) performs **no** role check either. | **CRITICAL — FAILS OPEN on role/permission.** Any authenticated staff member assigned to the outlet (including `KitchenStaff`, `Waiter`, or `Cashier`) can open/move/close cash drawers AND list/retry/acknowledge Business Owner financial escalation alerts. |
| **`reconciliation-service.ts`** | **5** (`113, 306, 496, 608, 846`) | **YES — hard-coded `principal.role` check** executes immediately before the broken `authorize()` call. | **MEDIUM — Bypasses dynamic RBAC.** Lower roles are blocked today by `principal.role`, so these 5 endpoints do **not** fail open for unauthorized roles. However, `staff_role_assignments` / `role_permissions` overrides, custom role templates, and revoked permissions are completely ignored. |

> [!NOTE]
> **Working RBAC checks found nearby (do not break):**
> - `cash-drawer-service.ts:460,487` calls `assertApproverAuthority(tx, principal.tenantId, input.outletId, input.approverStaffId, 'pos.cash_drawer.escalation_approve')` which correctly queries `staff_role_assignments` + `role_permissions` and enforces anti-self-approval (`self_approval_denied`).
> - `reconciliation-service.ts:76` queries `staff_role_assignments` + `role_permissions` directly for `pos.day_close.escalation_approve`.

---

## 2. Exact Permission Matrix for All 11 Call Sites (For Product Owner Approval)

| # | File, Line & Operation | Currently Passed Permission | Existing Role Mapping (in Code / DB) | Proposed Authorized Roles (Least-Privilege) | Rationale |
|---:|---|---|---|---|---|
| 1 | `cash-drawer-service.ts:224` — `openCashDrawerShiftOperation` | `pos.cash_drawer.open` | **None enforced** (fails open to any outlet-assigned staff; 0 `role_permissions` rows seeded in migrations) | **Cashier**, **ShiftSupervisor**, **RestaurantManager**, **BusinessOwner** | Cashiers open their assigned register/drawer with a starting float at shift start. Supervisors/Managers/Owners may open drawers during coverage or audits. Kitchen/Waiter must be denied. |
| 2 | `cash-drawer-service.ts:321` — `recordCashDrawerMovementOperation` | `pos.cash_drawer.move` | **None enforced** (fails open to any outlet-assigned staff) | **Cashier**, **ShiftSupervisor**, **RestaurantManager**, **BusinessOwner** *(PO option: restrict `CASH_PAYOUT` above a threshold to Supervisor+)* | Safe drops and petty cash additions are normal drawer operations for Cashiers/Supervisors, with mandatory reason logging. Payouts carry higher shrinkage risk and should be reviewed at close (or gated by threshold). |
| 3 | `cash-drawer-service.ts:404` — `closeCashDrawerShiftOperation` | `pos.cash_drawer.close` | **None enforced** (fails open to any outlet-assigned staff; variance > ₹100 separately enforces `pos.cash_drawer.escalation_approve` via `assertApproverAuthority`) | **Cashier**, **ShiftSupervisor**, **RestaurantManager**, **BusinessOwner** *(note: variance tiers ₹100–₹1,000 and > ₹1,000 already require second-person `pos.cash_drawer.escalation_approve`)* | Cashiers count and close their own shift drawer; the existing dual-custody tiering (`cash-drawer-service.ts:447-500`) already prevents self-approval on variances > ₹100. |
| 4 | `cash-drawer-service.ts:873` — `listFinancialEscalationNotificationsOperation` | `pos.reports.view` *(consider switching to `pos.notifications.manage` — see §4)* | **None enforced** (fails open to any outlet-assigned staff) | **RestaurantManager**, **BusinessOwner** *(optionally read-only for ShiftSupervisor? **Recommend Manager+ only**)* | High-variance (> ₹1,000) escalation alerts expose suspected cash discrepancy incidents intended for management/owner oversight, not front-line cashiers or kitchen staff. |
| 5 | `cash-drawer-service.ts:920` — `retryFinancialEscalationNotificationOperation` | `pos.reports.view` *(recommend `pos.notifications.manage`)* | **None enforced** (fails open to any outlet-assigned staff) | **RestaurantManager**, **BusinessOwner** *(plus **System-only** automated retry worker)* | Retrying outbound alert delivery is an alert-management action, not a reporting view. Should not share a read-only report permission. |
| 6 | `cash-drawer-service.ts:976` — `acknowledgeFinancialEscalationNotificationOperation` | `pos.reports.view` *(recommend `pos.notifications.manage`)* | **None enforced** (fails open to any outlet-assigned staff) | **BusinessOwner** *(and optionally **RestaurantManager** only with non-self-acknowledgment rule — **PO decision needed**)* | Acknowledging an owner alert closes the incident-notification loop; a manager who approved or triggered the variance should not be able to silently dismiss the Business Owner's alert. |
| 7 | `reconciliation-service.ts:113` — `getDailyPosTenderSummary` | `pos.reports.view` | Hard-coded `BusinessOwner`, `RestaurantManager` (or skipped if `isDayCloseExecution === true`) | **RestaurantManager**, **BusinessOwner** + **System-only internal call** (`isDayCloseExecution = true` invoked inside `executeBusinessDayClose`) | Exposes full daily revenue/tender breakdown across all shifts. Cashiers should only see their own drawer counts. Note: the internal `isDayCloseExecution` bypass must remain unexposed on HTTP routes. |
| 8 | `reconciliation-service.ts:306` — `getVoidAndWriteOffAuditReport` | `pos.reports.view` | Hard-coded `BusinessOwner`, `RestaurantManager` | **RestaurantManager**, **BusinessOwner** | Void/write-off/refund audit trails are fraud-detection controls; restricting to Manager+ preserves separation of duties from front-line cashiers and supervisors. |
| 9 | `reconciliation-service.ts:496` — `getUnallocatedReceiptAgingReport` | `pos.reports.view` | Hard-coded `BusinessOwner`, `RestaurantManager` | **RestaurantManager**, **BusinessOwner** | Unallocated external receipts involve exception-resolution liability and customer refund exposure. |
| 10 | `reconciliation-service.ts:608` — `executeBusinessDayClose` | `pos.day_close.execute` | Hard-coded `BusinessOwner`, `RestaurantManager`, `ShiftSupervisor` | **ShiftSupervisor**, **RestaurantManager**, **BusinessOwner** *(escalated day close already requires `pos.day_close.escalation_approve`)* | Shift supervisors routinely perform end-of-night closeout when the manager is off-site; exceptions still escalate for Manager/Owner approval. |
| 11 | `reconciliation-service.ts:846` — `getBusinessDayCloseHistory` | `pos.reports.view` | Hard-coded `BusinessOwner`, `RestaurantManager` | **RestaurantManager**, **BusinessOwner** *(consider read-only **ShiftSupervisor** if supervisors verify prior night's close)* | Historical day-close records contain aggregate financial totals and variance audit notes. Least-privilege default is Manager+; confirm if Supervisors need historical read access. |

---

## 3. Role-Tier Separation of Duties Summary

| Tier | Recommended Finance Permissions | Explicitly Denied |
|---|---|---|
| **Cashier** (operational) | `pos.cash_drawer.open`, `pos.cash_drawer.move` *(drops/additions; payout limit TBD)*, `pos.cash_drawer.close` *(own shift; no self-approval > ₹100)* | `pos.reports.view`, `pos.day_close.execute`, `pos.cash_drawer.escalation_approve`, `pos.day_close.escalation_approve`, `pos.notifications.manage`, void/write-off audit reports |
| **ShiftSupervisor** (shift oversight & closeout) | All Cashier drawer ops + `pos.day_close.execute` + *(optional PO choice)* `pos.cash_drawer.escalation_review` (read-only) | `pos.cash_drawer.escalation_approve`, `pos.day_close.escalation_approve`, `pos.notifications.manage`, full financial audit reports *(unless PO explicitly grants read-only day-close history)* |
| **RestaurantManager** (approval & reporting) | All drawer & day-close ops + `pos.reports.view` + `pos.cash_drawer.escalation_approve` *(non-self)* + `pos.day_close.escalation_approve` *(non-self)* + `pos.notifications.manage` *(list/retry; ack subject to PO decision)* | Self-approval of own drawer variance or own day-close exception |
| **BusinessOwner** (full oversight) | All Manager permissions + alert acknowledgment (`pos.notifications.manage`) + tenant-wide financial reports & escalation history | Self-approval of own variance where anti-self-approval rule applies |
| **KitchenStaff / Waiter** | **None** | All 11 finance/drawer/reporting/day-close/alert operations |
| **System-only (internal)** | `isDayCloseExecution` path inside `getDailyPosTenderSummary` (never exposed as HTTP parameter); background retry worker for `financial_escalation_notifications` | Direct external client invocation |

---

## 4. Database Permission Seed & Naming Overlaps Found

### 4.1 Missing `role_permissions` Seeds
Across **all** migrations (`0000`–`0027`), **zero `role_permissions` rows are seeded** (`role_templates` and `role_permissions` are tenant-scoped and provisioned per tenant during onboarding). Before replacing the hard-coded role checks in `reconciliation-service.ts` with `assertAuthorized()`, tenant onboarding / provisioning **and** all existing test fixtures must ensure the appropriate `role_permissions` rows exist — otherwise legitimate Managers/Supervisors/Cashiers will be denied with `403`.

### 4.2 Permission Catalog Overlaps (`permissions` table)

| Earlier Permission | Migration | Overlapping Later Permission | Migration | Recommendation |
|---|---|---|---|---|
| `reports.view` | `0006_graceful_ultimo.sql:94` | `pos.reports.view` | `0021_cash_drawer_and_business_day_close.sql:296` | Standardize on `pos.reports.view` for POS financial/audit reports; clarify whether `reports.view` is reserved for general operational analytics or deprecated. |
| `pos.cash_drawer.escalation_approve` | `0021_cash_drawer_and_business_day_close.sql:295` | `pos.cash_drawer.escalation_review` | `0022_financial_escalation_notifications.sql:188` | Document distinction: `review` = inspect pending queue (`listPendingCashDrawerEscalationsOperation`), `approve` = approve/reject decision (`assertApproverAuthority`). Do not conflate them. |
| *(misused `pos.reports.view` in `cash-drawer-service.ts:873,920,976`)* | `0021` | **`pos.notifications.manage`** | `0022_financial_escalation_notifications.sql:189` | **`pos.notifications.manage` already exists in the catalog** with description *"View, retry, and acknowledge durable financial escalation alerts"* — switch sites #4, #5, and #6 from `pos.reports.view` to `pos.notifications.manage` (or split read vs. ack if PO wants Owner-only acknowledgment). |

---

## 5. Recommended Remediation Sequence (Awaiting PO Sign-Off)

1. **Product Owner approves** the role-to-permission matrix in §2 and resolves:
   - Whether `CASH_PAYOUT` requires Supervisor+ (or amount threshold).
   - Whether `acknowledgeFinancialEscalationNotificationOperation` is **BusinessOwner-only** or **RestaurantManager + BusinessOwner** (with anti-self-ack).
   - Whether sites #4–#6 should move from `pos.reports.view` to `pos.notifications.manage`.
   - Whether `ShiftSupervisor` gets read-only access to `getBusinessDayCloseHistory`.
2. **In a separate authorized implementation task:**
   - Replace all 11 broken `await authorize(principal, perm, outletId)` calls with `await assertAuthorized(tx, { principal, permission, tenantId: principal.tenantId, outletId })`.
   - Guard the `isDayCloseExecution` path in `reconciliation-service.ts` by extracting an internal helper so no HTTP route can pass `isDayCloseExecution = true`.
   - Decide whether to keep hard-coded `principal.role` checks as defense-in-depth alongside `assertAuthorized()` or remove them once tenant provisioning seeds `role_permissions` consistently.
   - Add negative RBAC integration tests proving: `KitchenStaff`/`Waiter` receive `403` on all 11 operations; `Cashier` receives `403` on reports/day-close/alerts; cross-tenant/unassigned-outlet calls receive `403`/`404`; removing a `role_permissions` grant dynamically revokes access.
   - Re-run `pnpm --filter @asso/api type-check` → target **0 errors** across all 4 workspaces.
