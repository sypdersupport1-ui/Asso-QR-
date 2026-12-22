# ASSO QR ORDER — P0-06 Finance RBAC Security Remediation Report

**Document Status:** COMPLETE  
**Final Verdict:** **P0-06 COMPLETE**  
**Date:** 21 December 2026  
**Migration Reserved:** `0029_finance_rbac_permissions_seed.sql` *(Migration `0028` remains reserved for P0-03 staff auth; future SP-21 modifier migration must use `0030`+)*

> [!IMPORTANT]
> All **11** broken finance authorization call sites (plus `listPendingCashDrawerEscalationsOperation`) now enforce authoritative, transaction-bound dynamic RBAC via `assertAuthorized(tx, ...)`. All **4** workspace type checks return **0 errors**, and **922/922** isolated automated tests pass (`0` failed, `0` skipped).

---

## 1. All 11 Repaired Call Sites (+1 Escalation Queue Hardening)

| # | File | Function | Previous Defect | Repaired Enforcement |
|---:|---|---|---|---|
| 1 | `cash-drawer-service.ts` | `openCashDrawerShiftOperation` | 3-arg `authorize()` (failed open) | `assertAuthorized(tx, { principal, permission: 'pos.cash_drawer.open', tenantId, outletId })` |
| 2 | `cash-drawer-service.ts` | `recordCashDrawerMovementOperation` | 3-arg `authorize()` (failed open) | `pos.cash_drawer.payout` for `CASH_PAYOUT` (Supervisor+); `pos.cash_drawer.move` for `CASH_DROP` / `CASH_ADDITION` |
| 3 | `cash-drawer-service.ts` | `closeCashDrawerShiftOperation` | 3-arg `authorize()` (failed open) | `pos.cash_drawer.close` + **Cashier own-shift check** (`shift.opened_by_staff_id === principal.userId`, else `403 cashier_own_shift_only`) |
| 4 | `cash-drawer-service.ts` | `listFinancialEscalationNotificationsOperation` | 3-arg `authorize(..., 'pos.reports.view', ...)` (failed open) | `pos.notifications.manage` |
| 5 | `cash-drawer-service.ts` | `retryFinancialEscalationNotificationOperation` | 3-arg `authorize(..., 'pos.reports.view', ...)` (failed open) | `pos.notifications.manage` |
| 6 | `cash-drawer-service.ts` | `acknowledgeFinancialEscalationNotificationOperation` | 3-arg `authorize(..., 'pos.reports.view', ...)` (failed open) | **`pos.notifications.acknowledge`** (BusinessOwner only) |
| 7 | `reconciliation-service.ts` | `getDailyPosTenderSummary` | Hard-coded `principal.role` + broken 3-arg `authorize()` + public `isDayCloseExecution` param | Dynamic `pos.reports.view`; `isDayCloseExecution` **removed**; delegates to module-private `computeDailyPosTenderSummaryInternal()` |
| 8 | `reconciliation-service.ts` | `getVoidAndWriteOffAuditReport` | Hard-coded `principal.role` + broken 3-arg `authorize()` | Dynamic `pos.reports.view` |
| 9 | `reconciliation-service.ts` | `getUnallocatedReceiptAgingReport` | Hard-coded `principal.role` + broken 3-arg `authorize()` | Dynamic `pos.reports.view` |
| 10 | `reconciliation-service.ts` | `executeBusinessDayClose` | Hard-coded `principal.role` + broken 3-arg `authorize()` | Dynamic `pos.day_close.execute`; calls module-private `computeDailyPosTenderSummaryInternal()` |
| 11 | `reconciliation-service.ts` | `getBusinessDayCloseHistory` | Hard-coded `principal.role` + broken 3-arg `authorize()` | Dynamic `pos.reports.view` |
| + | `cash-drawer-service.ts` | `listPendingCashDrawerEscalationsOperation` *(bonus hardening)* | Hard-coded `principal.role` only | Dynamic `pos.cash_drawer.escalation_review` (distinct from `pos.cash_drawer.escalation_approve`) |

---

## 2. Final Approved Permission-to-Role Matrix

| Permission | Cashier | ShiftSupervisor | RestaurantManager | BusinessOwner | KitchenStaff / Waiter |
|---|:---:|:---:|:---:|:---:|:---:|
| `pos.cash_drawer.open` | ✅ | ✅ | ✅ | ✅ | ❌ |
| `pos.cash_drawer.move` *(drops / additions)* | ✅ | ✅ | ✅ | ✅ | ❌ |
| `pos.cash_drawer.payout` *(NEW — outgoing payouts)* | ❌ | ✅ | ✅ | ✅ | ❌ |
| `pos.cash_drawer.close` *(Cashier: own shift only)* | ✅ | ✅ | ✅ | ✅ | ❌ |
| `pos.day_close.execute` | ❌ | ✅ | ✅ | ✅ | ❌ |
| `pos.cash_drawer.escalation_review` *(queue visibility)* | ❌ | ❌ | ✅ | ✅ | ❌ |
| `pos.cash_drawer.escalation_approve` *(non-self approval)* | ❌ | ❌ | ✅ | ✅ | ❌ |
| `pos.day_close.escalation_approve` *(non-self approval)* | ❌ | ❌ | ✅ | ✅ | ❌ |
| `pos.reports.view` *(all 4 financial reports & history)* | ❌ | ❌ | ✅ | ✅ | ❌ |
| `pos.notifications.manage` *(view & retry alerts)* | ❌ | ❌ | ✅ | ✅ | ❌ |
| `pos.notifications.acknowledge` *(NEW — owner ack)* | ❌ | ❌ | ❌ | ✅ | ❌ |

*(Note: SP-18's explicit `staffUser.role === 'BusinessOwner'` authority gate inside `rbac-service.ts` remains preserved for tenant-wide owner oversight, while all non-Owner roles resolve strictly through `staff_role_assignments` + `role_permissions`.)*

---

## 3. Migration `0029` & Future Tenant Provisioning

- **Migration artifact (local only):** `packages/db/migrations/0029_finance_rbac_permissions_seed.sql` (registered in `packages/db/migrations/meta/_journal.json` at `idx: 29`, `when: 1793780000000`; Migration `0028` was **not** modified).
  - Seeds `pos.cash_drawer.payout` and `pos.notifications.acknowledge` idempotently (`ON CONFLICT ("id") DO NOTHING`).
  - Clarifies `pos.notifications.manage` description (view/retry only).
  - Creates canonical system `role_templates` (`Cashier`, `ShiftSupervisor`, `RestaurantManager`, `BusinessOwner`) with `role_type = 'system'`, `is_system_template = true` for all existing tenants (`ON CONFLICT DO NOTHING`).
  - Backfills `role_permissions` strictly onto canonical system templates (`WHERE rt."role_type" = 'system' AND rt."is_system_template" = true`). Never touches custom templates (even if named `'Cashier'`), `KitchenStaff`, or `Waiter`.
- **Future tenant provisioning:** Exported `DEFAULT_FINANCE_ROLE_PERMISSIONS` and idempotent `provisionDefaultFinanceRolePermissions(tx, tenantId)` in `services/api/src/domain/rbac-service.ts` (also updated `PERMISSION_CATALOG`). No tenant-creation endpoint currently exists in `services/api/src/domain/`, so onboarding workflows must invoke `provisionDefaultFinanceRolePermissions(tx, tenantId)` inside the tenant-creation transaction.

---

## 4. Notification Separation & Internal Day-Close Protection

- **Notification separation:** `listFinancialEscalationNotificationsOperation` and `retryFinancialEscalationNotificationOperation` enforce `pos.notifications.manage` (Manager + Owner). `acknowledgeFinancialEscalationNotificationOperation` independently enforces `pos.notifications.acknowledge` (**BusinessOwner only** — `RestaurantManager` receives `403 permission_denied`).
- **Escalation review vs. approval preserved:** `pos.cash_drawer.escalation_review` controls queue visibility; `pos.cash_drawer.escalation_approve` controls dual-custody approval inside `assertApproverAuthority()` (anti-self-approval intact).
- **Internal day-close execution:** Extracted module-private `computeDailyPosTenderSummaryInternal(tx, tenantId, outletId, businessDateInput?)` in `reconciliation-service.ts` and removed the `isDayCloseExecution` parameter from `getDailyPosTenderSummary`. Public report callers strictly require `pos.reports.view`; `executeBusinessDayClose` calls the internal helper only after verifying `pos.day_close.execute`.

---

## 5. Type-Check Results (All Four Workspaces Green)

Compiler strictness preserved: `strict: true`, `exactOptionalPropertyTypes: true`, `noUnusedLocals: true` (zero `as any` casts added).

| Workspace | Command | Exit Code | Errors |
|---|---|---:|---:|
| `@asso/db` | `pnpm --filter @asso/db type-check` | `0` | **`0`** |
| `@asso/api-client` | `pnpm --filter @asso/api-client type-check` | `0` | **`0`** |
| `web` | `pnpm --filter web type-check` | `0` | **`0`** |
| `@asso/api` | `pnpm --filter @asso/api type-check` | `0` | **`0`** |

*(Progression for `@asso/api`: `132` → `91` → `11` → **`0`**.)*

---

## 6. Test Evidence & Regression Results

### New Suite: `services/api/src/tests/finance-rbac-remediation.test.mjs` (`7/7` pass)
1. Migration `0029` backfills canonical templates idempotently and never escalates custom templates (including a custom template named `'Cashier'`); verifies Manager lacks `pos.notifications.acknowledge` and Cashier lacks `pos.cash_drawer.payout`.
2. `provisionDefaultFinanceRolePermissions` provisions future tenants idempotently (`4` templates created on run 1, `0` duplicates on run 2).
3. `KitchenStaff` and `Waiter` denied **all 11** finance operations + `CASH_PAYOUT` + pending escalations (`403`).
4. `Cashier` allowed own drawer open, `CASH_DROP`, and own close; denied `CASH_PAYOUT`, closing supervisor's shift (`403 cashier_own_shift_only`), all 4 reports, day-close, and alerts.
5. `ShiftSupervisor` allowed `CASH_PAYOUT` and business-day close; `RestaurantManager` allowed all 4 reports, alert view, and alert retry, **denied** alert acknowledge (`403`); `BusinessOwner` allowed alert acknowledge.
6. Unassigned outlet, cross-tenant, and missing-role principals fail closed (`403`).
7. Dynamic `role_permissions` grant permits immediately; revoking immediately denies (`403`); `getDailyPosTenderSummary.length === 4` (no `isDayCloseExecution` bypass parameter).

### Full Regression Execution Summary
| Suite | Pass | Fail | Skipped | Exit Code |
|---|---:|---:|---:|---:|
| `packages/db/src/tests/migration-journal-consistency.test.mjs` | **2** | 0 | 0 | `0` |
| `packages/db/src/tests/migration-0028-staff-session-cookie-bridge.test.mjs` | **8** | 0 | 0 | `0` |
| `packages/db/src/tests/pglite-isolated-migration-rls.test.mjs` *(Suites 26/27/28 updated for 0029 + sessions)* | **394** | 0 | 0 | `0` |
| `packages/db/src/tests/migration-0025-privileges.test.mjs` | **14** | 0 | 0 | `0` |
| `packages/db/src/tests/migration-0026-service-contexts.test.mjs` | **16** | 0 | 0 | `0` |
| `packages/db/src/tests/migration-0027-guest-sessions.test.mjs` | **10** | 0 | 0 | `0` |
| `services/api/src/tests/*.test.mjs` *(incl. updated `staff-reports-reconciliation-api.test.mjs`, `staff-session-cookie-bridge.test.mjs` 11/11, and `finance-rbac-remediation.test.mjs` 7/7)* | **392** | 0 | 0 | `0` |
| `apps/web/src/tests/*.test.mjs` | **86** | 0 | 0 | `0` |
| **Total** | **922** | **0** | **0** | **`0`** |

*(Excluded per state-preservation policy: `scripts/tests/dev-mock-server.test.mjs` and `production-prerender-artifacts.test.mjs`.)*

---

## 7. Security Controls Preserved & Boundaries Confirmed

- **Preserved:** Dual-custody variance tiers (`₹100` / `₹1,000`), anti-self-approval (`self_approval_denied`), `assertStaffOutletAssignment()`, tenant RLS (`FORCE ROW LEVEL SECURITY`), Migration `0028` unchanged, P0-03 cookie bridge & CSRF intact.
- **Untouched:** Hosted Supabase (never accessed), persistent/shared databases (no migration executed), `.cache/dev-mock-state/mock-state.json` (`persistedAt: '2026-11-22T19:35:01.464Z'`, `8` orders, `14` tickets), no commits/pushes/deploys, no SP-21 / WS-POS-01 / WS-PAY-01 / Task 1.7 work.
- **Note for future onboarding:** Wire `provisionDefaultFinanceRolePermissions(tx, tenantId)` into the future tenant-provisioning service once implemented.
