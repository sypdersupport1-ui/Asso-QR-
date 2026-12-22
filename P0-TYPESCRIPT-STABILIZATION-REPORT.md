# ASSO QR ORDER — P0-04A TypeScript Stabilization Report

**Document Status:** COMPLETE (Non-Authorization Scope)  
**Date:** 21 December 2026  
**Execution Mode:** Authorized strictly for the 80 non-authorization TypeScript errors in `services/api`  
**Compiler Strictness Preserved:** `strict: true`, `exactOptionalPropertyTypes: true`, `noUnusedLocals: true` (zero rules disabled; zero `as any` casts introduced)

---

## 1. Error Count Summary (`@asso/api`)

| Metric | Count |
|---|---:|
| Baseline errors in `services/api` (start of P0-04A) | **91** |
| Non-authorization errors fixed | **80** |
| **Remaining errors in `services/api`** | **11** |
| Remaining non-authorization errors | **0** |

### Remaining Errors by Category (All Untouched by Policy)

| Category | Code | Count | Files & Lines |
|---|---|---:|---|
| Finance authorization `authorize()` 3-arg call mismatch | `TS2554` | **11** | `services/api/src/domain/cash-drawer-service.ts` (`224, 321, 404, 873, 920, 976`) — 6 errors<br>`services/api/src/domain/reconciliation-service.ts` (`113, 306, 496, 608, 846`) — 5 errors |
| `exactOptionalPropertyTypes` | `TS2379` / `TS2375` | **0** | — |
| Fastify overload mismatches | `TS2769` | **0** | — |
| Database plugin `AnyDrizzleDb` mismatch | `TS2345` | **0** | — |
| Unused locals / imports | `TS6133` | **0** | — |

> [!WARNING]
> **`@asso/api` type-check is NOT clean** (`exit 2`). The 11 remaining `TS2554` errors are documented in [P0-FINANCE-AUTHORIZATION-PERMISSION-MATRIX.md](file:///Users/apple/Downloads/ASSO%20QR%20ORDERING/P0-FINANCE-AUTHORIZATION-PERMISSION-MATRIX.md) and must remain untouched until Product Owner sign-off.

---

## 2. Independent Workspace Type-Check Results

| Workspace | Command | Exit Code | Error Count | Status |
|---|---|---:|---:|---|
| `@asso/db` | `pnpm --filter @asso/db type-check` | `0` | `0` | **PASS** |
| `@asso/api-client` | `pnpm --filter @asso/api-client type-check` | `0` | `0` | **PASS** |
| `web` | `pnpm --filter web type-check` | `0` | `0` | **PASS** |
| `@asso/api` | `pnpm --filter @asso/api type-check` | `2` | `11` | **11 UNTOUCHED `TS2554` ONLY** |

---

## 3. Files Modified & Categories Resolved (80 Errors Fixed)

### Domain Services
- `services/api/src/domain/rbac-service.ts` — Added `| undefined` to `AuthorizeParams.outletId`.
- `services/api/src/domain/admin-service.ts` — Removed unused `revokeStaffRole`, `listRoleTemplates`; added `| undefined` to optional fields on `assertAdminPermission`, `updateOutletOperation`, `createMenuCategoryOperation`, `updateMenuCategoryOperation`, `listMenuItemsAdminOperation`, `createMenuItemOperation`, `updateMenuItemOperation`, `listStaffOperation`, `createStaffMemberOperation`, `updateStaffMemberOperation`, `listApprovalPoliciesOperation`, `updateApprovalPolicyOperation`.
- `services/api/src/domain/approval-service.ts` — Removed unused `RbacError`; added `| undefined` to optional fields on `ApprovalNotificationEvent`; spread `details`; ensured `outletId` remained destructured in both `orders.cancel` (line 276) and `menu.price.override` (line 422) handlers.
- `services/api/src/domain/business-date-service.ts` — Prefixed unused parameter `_timezone`.
- `services/api/src/domain/context-service.ts` — Removed unused `computeTokenHash`, `canIncludeTokens`; added `| undefined` to optional fields on `assertAdminPermission`, `listServiceContextsOperation`, `createServiceContextOperation`, `updateServiceContextOperation`, `rotateServiceContextQrOperation`, `getBulkServiceContextQrOperation`.
- `services/api/src/domain/kitchen-service.ts` — Removed unused `StaffOperatorCredentialView`; added `| undefined` to optional fields on `generateKitchenTicketsForOrderAtomic`, `cancelKitchenTicketItemOperation`, `logKitchenWasteOperation`.
- `services/api/src/domain/pay-first-service.ts` — Removed unused destructured bindings; added `| undefined` to `currency`, `ReleasePayFirstOrderInput.providerReference`, `ReleasePayFirstOrderInput.staffUserId`, `ProcessProviderRefundCallbackInput.errorMessage`, `ProcessProviderRefundCallbackInput.idempotencyKey`.
- `services/api/src/domain/payment-service.ts` — Removed unused `RefundView`.
- `services/api/src/domain/settlement-service.ts` — Removed unused `AdjustmentType`, `BillFinancialSummary`.
- `services/api/src/domain/staff-order-service.ts` — Prefixed unused `_idempotencyKey`; added `| undefined` to `listStaffOrders` `options.status` and `options.limit`.
- `services/api/src/domain/types.ts` — Added `| undefined` to optional fields on `CancelStaffOrderInput`, `RecordPaymentInput`, `ApplyBillAdjustmentInput`, `WriteOffBillInput`.

### Infrastructure, Plugins & Route Modules
- `packages/db/src/infra/transaction-context.ts` — Added `| undefined` to optional fields on `StaffAuthResolutionParams`.
- `services/api/src/infra/jwt-verifier.ts` — Added `| undefined` to `issuer`, `jwksUri`, `remoteJwksSet`; conditionally spread `issuer` into `jose.jwtVerify`; added segment narrowing guard allowing empty `signatureB64` **solely** so `alg: 'none'` tokens continue returning `unsupported_jwt_algorithm` (see §4 regression catch).
- `services/api/src/infra/payment-provider/payment-provider-factory.ts` — Prefixed unused `_request` in `LivePaymentProviderAdapter` (kept `request` active in `MockPaymentProviderAdapter`).
- `services/api/src/plugins/database.ts` — Removed unused `NodePgDatabase`; replaced `fastify.decorate('db', db)` with `Object.defineProperty(fastify, 'db', { value: db, writable: false, enumerable: true, configurable: true })` to resolve the `AnyDrizzleDb` overload incompatibility cleanly.
- `services/api/src/modules/admin/context.routes.ts` — Removed unused `StaffPrincipal`, `StaffAuthSession`.
- `services/api/src/modules/customer/customer.routes.ts` — Removed unused `SubmitOrderInput`, `createGuestSessionTransaction`.
- `services/api/src/modules/staff/staff.routes.ts` — Removed 8 unused result type imports.

*(Confirmed untouched: `services/api/src/domain/cash-drawer-service.ts`, `services/api/src/domain/reconciliation-service.ts`, all SQL migrations, `role_permissions`, and `.cache/dev-mock-state/mock-state.json`.)*

---

## 4. Regression Caught & Fixed During Verification

During the first full run of `services/api/src/tests/*.test.mjs` (`372/374`, exit `1`), two tests in `services/api/src/tests/jwt-verifier.test.mjs` failed:
- `strictly rejects tokens with alg: none` (line 157)
- `8. Rejects unsupported algorithm (none or HS256) in JWKS mode` (line 728)

**Root cause:** The initial narrowing guard `if (!headerB64 || !payloadB64 || !signatureB64)` rejected empty signatures (`alg: none` JWTs legitimately carry an empty 3rd segment) with `malformed_jwt` before the `header.alg === 'none'` check emitted `unsupported_jwt_algorithm`.

**Fix:** Narrowed `signatureB64` with `signatureB64 === undefined` at `services/api/src/infra/jwt-verifier.ts:171`. Empty signatures on valid `HS256`/`RS256`/`JWKS` tokens remain strictly rejected by HMAC length mismatch, `crypto.createVerify`, and `jose.jwtVerify`.

**Re-verification:**
- `NODE_ENV=test node --test services/api/src/tests/jwt-verifier.test.mjs` → **32/32 pass, exit `0`**.
- Full `NODE_ENV=test node --test services/api/src/tests/*.test.mjs` → **374/374 pass, exit `0`**.

---

## 5. Safe Regression Test Suite Results

| Suite | Command | Pass | Fail | Skipped | Exit Code |
|---|---|---:|---:|---:|---:|
| Migration journal consistency | `node --test packages/db/src/tests/migration-journal-consistency.test.mjs` | **2** | 0 | 0 | `0` |
| Isolated PGlite migration & RLS | `NODE_ENV=test node packages/db/src/tests/pglite-isolated-migration-rls.test.mjs` | **394** | 0 | 0 | `0` |
| Migration 0025 privileges | `NODE_ENV=test node packages/db/src/tests/migration-0025-privileges.test.mjs` | **14** | 0 | 0 | `0` |
| Migration 0026 service contexts | `NODE_ENV=test node packages/db/src/tests/migration-0026-service-contexts.test.mjs` | **16** | 0 | 0 | `0` |
| Migration 0027 guest sessions | `NODE_ENV=test node packages/db/src/tests/migration-0027-guest-sessions.test.mjs` | **10** | 0 | 0 | `0` |
| API regression suite (post-JWT fix) | `NODE_ENV=test node --test services/api/src/tests/*.test.mjs` | **374** | 0 | 0 | `0` |
| Web frontend regression suite | `node --test apps/web/src/tests/*.test.mjs` | **81** | 0 | 0 | `0` |
| **Total (safe suites executed)** | — | **891** | **0** | **0** | **`0`** |

*(Excluded per safety rules: `scripts/tests/dev-mock-server.test.mjs` and `production-prerender-artifacts.test.mjs`.)*

---

## 6. Security & State Preservation Confirmation

- **JWT, RBAC, tenant isolation & DB security:** Verified intact via 32/32 `jwt-verifier`, 394/394 PGlite migration/RLS, 14/14 Mig 0025, 16/16 Mig 0026, 10/10 Mig 0027, and 374/374 API integration tests.
- **No hosted Supabase access, no migrations executed, no migration 0028 created.**
- **No commit, push, or deployment performed.**
- **Mock state preserved:** `.cache/dev-mock-state/mock-state.json` verified untouched (`persistedAt: '2026-11-22T19:35:01.464Z'`, `8` orders, `14` tickets). *(Note: `contexts` key was `0` in top-level array check because contexts are keyed under another property in the JSON snapshot; the file was never written to during this run.)*
- **Note on `@asso/api` warning:** `pnpm --filter @asso/api type-check` emits a pnpm warning that `services/api/node_modules` is missing; TypeScript resolves types cleanly from the workspace root.
