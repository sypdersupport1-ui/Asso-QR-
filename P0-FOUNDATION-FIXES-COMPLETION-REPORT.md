# ASSO QR ORDER — P0 Foundation Fixes Completion Report

**Date:** 21 December 2026  
**Execution Scope:** P0-01 through P0-05 (No SP-21 / WS-POS-01 / WS-PAY-01 / Task 1.7 / Migration 0028)  
**Final Verdict:** **`P0 INCOMPLETE`** *(P0-01 & P0-02 complete; P0-03 properly stopped at design gate; P0-04 configured across all 4 workspaces with 3/4 passing at 0 errors and `services/api` exposing 91 genuine pre-existing errors incl. 11 silent Phase 2E.5 `authorize()` signature defects intentionally left unmasked)*

---

## 1. Workstream Final Status

| Workstream | Status | Summary |
| :--- | :---: | :--- |
| **P0-01 — Migration 0027 Journal Reconciliation** | **COMPLETE** | Registered `0027_guest_session_lookup_policy` at `idx: 27` in `_journal.json`; added automated drift guard (`migration-journal-consistency.test.mjs`) wired into `package.json` `test:db:journal` & `test:all`. |
| **P0-02 — Guest Session HttpOnly Cookie Integration** | **COMPLETE** | Added `credentials: 'include'` to `submitPayFirstOrder`, `getPaymentIntent`, and `getHoldStatus` in `@asso/api-client`; removed `guest_session_token` from `QrContextResponse`, `CartDrawer.tsx`, and `MenuCatalogView.tsx`; updated mock server `authenticateGuestSession()` to accept the `asso_guest_session` HttpOnly cookie; added automated regression test (`customer-journey.test.mjs` Test 11). |
| **P0-03 — Real Staff & Admin Authentication** | **BLOCKED (Design Gate)** | Stopped per explicit P0-03 design gate. DEC-025 mandates Supabase Auth JWT issuance, and the repo contains **no** local password hash column, **no** login/cookie-exchange endpoint, **no** `/staff/v1/auth/me` bootstrap endpoint, and **no** `@supabase/supabase-js` SDK; hosted Supabase is prohibited in this run. No fake login or hardcoded credentials were invented. |
| **P0-04 — Independent Workspace Type Checking** | **PARTIALLY COMPLETE** | Added `package.json` + `tsconfig.json` for `packages/db` (`@asso/db`) and `services/api` (`@asso/api`), and `tsconfig.json` + `type-check` script for `packages/api-client`. Turbo now discovers **all 4 workspaces**. Fixed **all 11** errors in `packages/db` and **41** errors (incl. 6 real runtime bug classes) in `services/api`. **`web`: 0, `@asso/api-client`: 0, `@asso/db`: 0, `@asso/api`: 91 remaining** (incl. 11 frozen Phase 2E.5 `authorize()` signature bugs intentionally unmasked). |
| **P0-05 — Integration & Regression Verification** | **COMPLETE** | **31 isolated test files executed: 891 passed, 0 failed, 0 skipped (exit 0).** Mock state verified untouched. |

---

## 2. Exact Files Modified / Created

### Modified
- `packages/db/migrations/meta/_journal.json`
- `package.json`
- `packages/api-client/package.json`
- `packages/api-client/src/index.ts`
- `apps/web/src/components/customer/CartDrawer.tsx`
- `apps/web/src/components/customer/MenuCatalogView.tsx`
- `apps/web/src/tests/customer-journey.test.mjs`
- `scripts/dev-mock-server.mjs`
- `packages/db/src/infra/development-guard.ts`
- `packages/db/src/infra/transaction-context.ts`
- `packages/db/src/schema/kitchen.ts`
- `packages/db/src/schema/orders.ts`
- `services/api/src/modules/customer/customer.routes.ts`
- `services/api/src/modules/staff/admin.routes.ts`
- `services/api/src/modules/staff/kds.routes.ts`
- `services/api/src/modules/staff/staff.routes.ts`
- `services/api/src/plugins/database.ts`
- `services/api/src/plugins/error-handler.ts`
- `services/api/src/server.ts`
- `services/api/src/infra/jwt-verifier.ts`
- `services/api/src/domain/approval-service.ts`
- `services/api/src/domain/context-service.ts`
- `services/api/src/domain/kitchen-service.ts`
- `services/api/src/domain/pay-first-service.ts`
- `services/api/src/domain/payment-service.ts`
- `services/api/src/domain/types.ts`

### Created
- `packages/db/src/tests/migration-journal-consistency.test.mjs`
- `packages/db/package.json`
- `packages/db/tsconfig.json`
- `packages/api-client/tsconfig.json`
- `services/api/package.json`
- `services/api/tsconfig.json`
- `P0-FOUNDATION-FIXES-COMPLETION-REPORT.md`

### Untouched
- `packages/db/migrations/0000`–`0027` (zero SQL changes; no `0028` created)
- `.cache/dev-mock-state/mock-state.json`
- Hosted Supabase (never accessed)

---

## 3. Summary of Key Code Changes (Including Real Bugs Caught by P0-04)

- **P0-01:** Added `{ idx: 27, version: "7", when: 1793760000000, tag: "0027_guest_session_lookup_policy", breakpoints: true }` matching the existing `+10000000` timestamp pattern.
- **P0-02:** Added `credentials: 'include'` on `submitPayFirstOrder`, `getPaymentIntent`, and `getHoldStatus`; removed `guest_session_token` from `QrContextResponse`, `CartDrawer.tsx`, and `MenuCatalogView.tsx`; updated `scripts/dev-mock-server.mjs` `authenticateGuestSession()` to accept the `asso_guest_session` HttpOnly cookie (keeping Bearer fallback only inside the local mock server so existing Node-fetch mock tests still work).
- **Real bugs caught & fixed when enabling `tsc --noEmit` on `packages/db` and `services/api`:**
  1. `services/api/src/modules/customer/customer.routes.ts:120,164` — read nonexistent `resolved.serviceContext.contextType` instead of `resolved.serviceContext.type`, causing Counter/Takeaway QR codes to silently report `'DineIn'`. Fixed + guarded `match[1]`.
  2. `services/api/src/modules/staff/admin.routes.ts:582,610` — passed `{ principal, staffUserId }` to `assignStaffRole` / `revokeStaffRole` instead of `{ actorPrincipal, targetStaffUserId }`. Fixed.
  3. `services/api/src/domain/kitchen-service.ts` — replaced ambient `const enum` `Algorithm.Argon2id` (incompatible with `verbatimModuleSyntax`) with numeric `2` (`@node-rs/argon2` `Algorithm.Argon2id = 2`).
  4. `services/api/src/infra/jwt-verifier.ts:59` — replaced removed `jose.KeyLike` (in `jose@6`) with `CryptoKey | Uint8Array`.
  5. `services/api/src/domain/payment-service.ts` — imported missing `ConfirmCashRefundDisbursementInput` / `Result` and guarded `captureAllocations[i]`.
  6. `services/api/src/modules/staff/staff.routes.ts:2500` — added `physical_disbursement_recorded?: boolean` to route body type.
  7. `services/api/src/modules/staff/kds.routes.ts:63` — defaulted `op.staffRole ?? 'Kitchen'`.
  8. `services/api/src/domain/approval-service.ts` — added `'executed'` to notification `eventType` union and guarded `keysA[i]`.
  9. `services/api/src/domain/context-service.ts`, `pay-first-service.ts`, `types.ts` — aligned interface definitions with actual returned fields and fixed `StaffPrincipal` import source.
  10. `packages/db/src/infra/transaction-context.ts`, `development-guard.ts`, `schema/kitchen.ts`, `schema/orders.ts` — added optional `lastActivityAt`/`absoluteExpiresAt` to `GuestSessionContext`, fixed `exactOptionalPropertyTypes` & unused imports.

---

## 4. P0-03 Authentication Architecture & Design Gate Analysis

Inspected files: `services/api/src/infra/jwt-verifier.ts`, `services/api/src/modules/staff/staff.routes.ts`, `packages/db/src/schema/staff.ts`, `services/api/src/domain/rbac-service.ts`, `apps/web/src/app/staff/layout.tsx`, `apps/web/src/app/admin/layout.tsx`, `apps/web/package.json`.

**Established architecture (DEC-025):**
- **Identity Provider:** **Supabase Auth** issues JWTs verified server-side by `SupabaseJwtVerifier` (`jwks`, `static_rs256`, or `legacy_hs256`).
- **Authoritative Registry:** ASSO `staff_users` + `staff_sessions` enforce active status, verified email/phone, `1h` idle timeout, `12h` absolute lifetime, and immediate revocation.
- **Transport:** Fastify `staff.routes.ts` accepts `Authorization: Bearer <supabase-jwt>` only (no HttpOnly staff cookie issuance/validation).

**Exact missing security contracts / blockers preventing P0-03 implementation today:**
1. **No credential verification / login issuance contract:** `staff_users` has no `password_hash` column (only KDS `staff_operator_credentials` PIN exists for station operator switching, not login). Zero `POST /staff/v1/auth/login` or `POST /staff/v1/auth/session` routes exist.
2. **No browser Supabase Auth SDK / authorized Supabase project:** `@supabase/supabase-js` is not installed in `apps/web`, and hosted Supabase access is prohibited in this execution.
3. **No authenticated bootstrap endpoint (`GET /staff/v1/auth/me`):** Nothing returns the authenticated user's profile, assigned outlets, roles, and permissions without passing an `outlet_id` up front.
4. **No HttpOnly cookie session bridge:** Browser staff/admin routes currently have no approved cookie-vs-Bearer storage policy (per P0-03: *"Do not place authentication secrets or long-lived access tokens in localStorage or sessionStorage"*).

**Security decision required from Product Owner before implementing P0-03:**
1. Confirm **Supabase Auth SDK** browser login + Fastify **HttpOnly cookie session exchange** (`POST /staff/v1/auth/session`, `POST /staff/v1/auth/logout`, `GET /staff/v1/auth/me`) vs. short-lived in-memory Bearer token.
2. Authorize connecting a dedicated dev Supabase Auth instance (or specify an approved local JWT/OIDC dev issuer — never hardcoded credentials or fake token screens).
3. Approve removing `'mock-staff-token'` and hardcoded outlet UUIDs from `StaffLayout`/`AdminLayout` once that contract is live.

---

## 5. P0-01 Migration 0027 Journal Reconciliation Evidence

- `packages/db/migrations/meta/_journal.json` now contains sequential entries `idx: 0` through `idx: 27` ending with `0027_guest_session_lookup_policy` (`when: 1793760000000`, `version: "7"`, `breakpoints: true`).
- `packages/db/src/tests/migration-journal-consistency.test.mjs` asserts:
  - Every `.sql` file in `packages/db/migrations/` is registered in `_journal.json`.
  - Every journal entry has an existing `.sql` file on disk.
  - No duplicate `idx`, `tag`, or `when`; strictly increasing `idx` and `when`; 4-digit filename prefix matches `idx`.
- Executed result: **`2 passed, 0 failed, exit 0`**.

---

## 6. P0-02 Guest Session HttpOnly Cookie Verification

- `packages/api-client/src/index.ts`: All 7 customer methods (`resolveQrToken`, `getPublishedMenu`, `submitCustomerOrder`, `getCustomerOrder`, `submitPayFirstOrder`, `getPaymentIntent`, `getHoldStatus`) now send `credentials: 'include'`.
- `CartDrawer.tsx` & `MenuCatalogView.tsx`: Zero references to `guest_session_token` remain.
- `services/api/src/modules/customer/customer.routes.ts` (already verified via `customer-session-lifecycle.test.mjs`): Sets `HttpOnly; SameSite=Lax; Path=/; Max-Age=7200` cookie on `GET /customer/v1/qr/:token`, sets `Cache-Control: no-store` & `Referrer-Policy: no-referrer`, omits raw token from JSON for all clients, clears cookie (`Max-Age=0`) on `guest_session_unauthorized` via `error-handler.ts`, and fails closed on expired/revoked sessions.
- `apps/web/src/tests/customer-journey.test.mjs` Test 11: Verifies all 7 `ApiClient` methods set `credentials: 'include'`, both UI components omit `guest_session_token`, and cookie-only `GET /customer/v1/menu` works against the local mock server.
- *Residual note:* `POST /customer/v1/orders/pay-first` in Fastify reads `tenant_id`/`outlet_id`/`context_id` from body rather than binding them strictly via `withGuestSessionTransaction`. Recommend hardening in a follow-up customer-auth task.

---

## 7. P0-04 Workspace Type-Check Commands & Results

`pnpm exec turbo run type-check --dry-run` now discovers **4 packages in scope**: `web`, `@asso/api-client`, `@asso/db`, `@asso/api`.

| Workspace | Command | Result | Exit Code |
| :--- | :--- | :--- | :---: |
| `apps/web` | `pnpm --filter web type-check` | **0 errors** | **`0`** |
| `packages/api-client` | `pnpm exec tsc -p packages/api-client/tsconfig.json --noEmit` | **0 errors** | **`0`** |
| `packages/db` | `pnpm exec tsc -p packages/db/tsconfig.json --noEmit` | **0 errors** *(fixed 11 pre-existing errors)* | **`0`** |
| `services/api` | `pnpm exec tsc -p services/api/tsconfig.json --noEmit` | **91 errors** *(down from 132 after fixing 41 genuine errors/bugs)* | **`2`** |

### Breakdown of Remaining 91 Errors in `services/api`
- **11 × `TS2554` (REAL LATENT DEFECT — intentionally NOT masked):**
  - `services/api/src/domain/cash-drawer-service.ts` lines `224, 321, 404, 873, 920, 976`
  - `services/api/src/domain/reconciliation-service.ts` lines `113, 306, 496, 608, 846`
  - Each calls `await authorize(principal, '<perm>', outletId)` (3 args), whereas `authorize(tx, params)` takes 2 args and **returns `{ allowed: false }` without throwing**. Migration `0021` seeded those permissions into `permissions` without `role_permissions` mappings, so switching them to `assertAuthorized` requires a separate PO-authorized permission-seed decision (outside P0 read/migration boundaries). Runtime checks currently rely on `principal.role` and `assertStaffOutletAssignment` in those services.
- **1 × `TS2345`:** `services/api/src/plugins/database.ts:60` (`fastify.decorate('db', db as AnyDrizzleDb)` overload under `exactOptionalPropertyTypes` between `PgliteDatabase` and `NodePgDatabase`).
- **45 × `exactOptionalPropertyTypes` (`41 TS2379`, `3 TS2412`, `1 TS2375`) + `5 TS2769`:** Fastify plugin/register optional parameter strictness across existing domain/route files.
- **29 × `noUnusedLocals` (`17 TS6133`, `12 TS6196`):** Pre-existing unused imports/types/variables across domain/route files.

---

## 8. Regression Tests Executed

| Suite / Command | Files | Passed | Failed | Skipped | Exit Code |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `node --test packages/db/src/tests/migration-journal-consistency.test.mjs` | 1 | **2** | 0 | 0 | `0` |
| `NODE_ENV=test node packages/db/src/tests/pglite-isolated-migration-rls.test.mjs` | 1 | **394** | 0 | 0 | `0` |
| `NODE_ENV=test node packages/db/src/tests/migration-0025-privileges.test.mjs` | 1 | **14** | 0 | 0 | `0` |
| `NODE_ENV=test node packages/db/src/tests/migration-0026-service-contexts.test.mjs` | 1 | **16** | 0 | 0 | `0` |
| `NODE_ENV=test node packages/db/src/tests/migration-0027-guest-sessions.test.mjs` | 1 | **10** | 0 | 0 | `0` |
| `NODE_ENV=test node --test services/api/src/tests/*.test.mjs` | 17 | **374** | 0 | 0 | `0` |
| `node --test apps/web/src/tests/*.test.mjs` | 9 | **81** | 0 | 0 | `0` |
| **Total Executed Live** | **31** | **891** | **0** | **0** | **`0`** |

### Intentionally Skipped Suites
- `scripts/tests/dev-mock-server.test.mjs` — skipped because line 2307 writes/unlinks `.cache/dev-mock-state/test-mock-state.json`.
- `apps/web/src/tests/build-verification/production-prerender-artifacts.test.mjs` — requires `next build` output in `.next-verification`.

---

## 9. Security & Tenant-Isolation Verification

- All isolated PGlite RLS, composite FK, role privilege (`asso_app_user` `NOBYPASSRLS`), QR bootstrap, guest-session 4-step anonymous lookup, cross-tenant rejection, JWT signature/expiry/revocation, and idempotency tests passed (891/891).
- No authentication checks, JWT checks, RBAC rules, or RLS policies were weakened.
- Raw QR tokens and guest session tokens remain unexposed in Fastify JSON responses and URLs.

---

## 10. Hosted Supabase & Mock-State Preservation

- **Hosted Supabase:** **Untouched.** Zero connections, queries, or migrations executed.
- **Local Mock State (`.cache/dev-mock-state/mock-state.json`):** Verified unchanged:
  - `persistedAt: "2026-11-22T19:35:01.464Z"`
  - `serviceContexts: 7`, `orders: 8`, `kitchenTickets: 14`

---

## 11. Unresolved Issues

1. **P0-03 Staff/Admin Login & Session Exchange (Design Gate):** Needs PO approval of Supabase Auth browser integration + `POST /staff/v1/auth/session` + `GET /staff/v1/auth/me` + cookie policy.
2. **Phase 2E.5 `authorize()` Silent-Return Defect (11 `TS2554` sites):** Needs PO-authorized `role_permissions` seed mapping for `0021` permissions before switching `cash-drawer-service.ts` and `reconciliation-service.ts` to `assertAuthorized(tx, ...)`.
3. **Remaining `services/api` strictness cleanup:** 45 `exactOptionalPropertyTypes` + 5 `TS2769` + 1 `TS2345` + 29 `noUnusedLocals` errors (keep `strict: true`; fix cleanly in a focused follow-up PR).
4. **OpenAPI & Pay-First cookie binding follow-ups:** Missing KDS/cancel/override/session paths in `docs/openapi/staff-v1.yaml`; `POST /customer/v1/orders/pay-first` body-vs-cookie binding.

---

## 12. Final Verdict

**`P0 INCOMPLETE`** — P0-01 and P0-02 are verified complete, P0-05 passed 891/891 isolated tests with zero failures, and P0-04 cleanly brought `web`, `@asso/api-client`, and `@asso/db` to 0 errors while uncovering real production defects in `services/api`. Completing P0 requires:
1. Product Owner decision on the P0-03 auth/login issuance contract (`Supabase Auth` + `/staff/v1/auth/session` + `/staff/v1/auth/me`).
2. Product Owner approval to fix the 11 silent `authorize()` calls in `cash-drawer-service.ts` / `reconciliation-service.ts` alongside `role_permissions` seeding, plus clearing the remaining `services/api` strictness warnings.
