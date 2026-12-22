# ASSO QR ORDER — P0-03 Opaque Staff Session Cookie Bridge Implementation Report (Option A)

**Document Status:** LOCAL IMPLEMENTATION COMPLETE — REAL SUPABASE PROVIDER LOGIN NOT VERIFIED  
**Date:** 21 December 2026  
**Approved Architecture:** Product Owner Decision **OPTION A** (Supabase Auth IdP + opaque server-side HttpOnly cookie bridge backed by `staff_sessions.session_token_hash`)  
**Migration Reserved:** `0028_staff_session_cookie_bridge.sql` *(future SP-21 modifier migration must use `0029`+; not created)*

> [!IMPORTANT]
> **Implementation Verdict:** **IMPLEMENTED & AUTOMATED-TEST VERIFIED LOCALLY — REAL PROVIDER LOGIN NOT VERIFIED.**  
> No hosted Supabase project was accessed, created, or modified. End-to-end browser login against a live Supabase Auth project remains blocked on provisioning a dedicated development Auth instance and mapping test users to `staff_users.supabase_user_id`.

---

## 1. Files Created & Modified

### Database & Migrations (Local Artifacts Only — Never Run on Persistent/Hosted DB)
- **Created:** `packages/db/migrations/0028_staff_session_cookie_bridge.sql`
- **Modified:** `packages/db/src/schema/staff.ts` (`sessionTokenHash`, partial unique index, SHA-256 format check, 12h lifetime check)
- **Modified:** `packages/db/migrations/meta/_journal.json` (registered `0028_staff_session_cookie_bridge` at `idx: 28`, `when: 1793770000000`)
- **Modified:** `packages/db/src/infra/transaction-context.ts` (added `attachStaffSessionCookieTokenTransaction`, `withStaffCookieAuthResolutionTransaction`, `getStaffBootstrapProfileTransaction`)
- **Modified:** `packages/db/src/tests/migration-journal-consistency.test.mjs` (validates both `0027` and `0028` entries)
- **Created:** `packages/db/src/tests/migration-0028-staff-session-cookie-bridge.test.mjs` (8 tests)

### Fastify API (`services/api`)
- **Created:** `services/api/src/infra/staff-session-cookie.ts` (opaque token generation, cookie formatting/clearing, CSRF origin & custom-header checks, strict no-fallback `authenticateStaffRequest`)
- **Modified:** `services/api/src/modules/staff/staff.routes.ts` (added `POST /staff/v1/auth/session`, `GET /staff/v1/auth/me`, `POST /staff/v1/auth/logout`; updated `preHandler`)
- **Modified:** `services/api/src/modules/admin/context.routes.ts` (reuses shared `authenticateStaffRequest` so `/admin/v1/*` accepts opaque HttpOnly cookies and preserves Bearer compatibility)
- **Created:** `services/api/src/tests/staff-session-cookie-bridge.test.mjs` (11 integration tests)

### API Client & Web Frontend (`packages/api-client`, `apps/web`)
- **Modified:** `packages/api-client/src/index.ts` (added `StaffBootstrapProfile`, `createStaffSession`, `getCurrentStaff`, `logoutStaff`, `staffFetch` wrapper across 82 staff/admin fetch calls, optional `staffSessionToken` on `listAdminOutlets`)
- **Modified:** `apps/web/package.json` & `pnpm-lock.yaml` (installed `@supabase/supabase-js` in `apps/web` for browser Auth only)
- **Created:** `apps/web/src/lib/supabase-browser-auth.ts` (ephemeral Auth-only client + `sanitizePostLoginRedirect`)
- **Created:** `apps/web/src/app/login/page.tsx` (staff/admin login page)
- **Modified:** `apps/web/src/context/StaffContext.tsx` (server bootstrap from `GET /staff/v1/auth/me`, permission helper, expiry monitor, `logout()`, removed hardcoded `mock-staff-token` / UUID / role defaults)
- **Modified:** `apps/web/src/app/staff/layout.tsx` (protected shell, redirect to `/login`, server-sourced assigned outlets, real staff/role/permission display, Sign Out button, no role switcher)
- **Modified:** `apps/web/src/app/admin/layout.tsx` (same protected shell & removal of hardcoded tokens/outlets/role switcher)
- **Modified:** `apps/web/src/tests/admin-ui.test.mjs` (updated Phase 2.1 assertion for `assignedOutlets` + session verification loading state)
- **Created:** `apps/web/src/tests/staff-auth-bridge.test.mjs` (5 contract/security tests)

### Environment Templates
- **Modified:** `infra/env-templates/.env.api.template` (placeholders for `SUPABASE_JWT_VERIFICATION_MODE`, `SUPABASE_DEV_PROJECT_REF`, `SUPABASE_JWKS_URI`, `SUPABASE_JWT_ISSUER`, `SUPABASE_JWT_AUDIENCE`, `SUPABASE_JWT_SECRET`, `SUPABASE_JWT_PUBLIC_KEY`, `WEB_APP_ORIGIN`, `STAFF_SESSION_COOKIE_SECURE`)
- **Modified:** `infra/env-templates/.env.web.template` (placeholders for `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, commented dev-only `NEXT_PUBLIC_MOCK_API`)

---

## 2. Migration `0028_staff_session_cookie_bridge.sql` Details

- Adds nullable `session_token_hash text` column to `staff_sessions`.
- Adds partial unique index `uq_staff_sessions_token_hash` on `("session_token_hash") WHERE "session_token_hash" IS NOT NULL`.
- Adds `chk_staff_sessions_token_hash_format`: `session_token_hash IS NULL OR session_token_hash ~ '^[0-9a-f]{64}$'` (enforces lowercase SHA-256 hex only).
- Adds `chk_staff_sessions_lifetime_bounds`: `absolute_expires_at >= authenticated_at AND absolute_expires_at <= authenticated_at + INTERVAL '12 hours'`.
- Applies `ALTER TABLE "staff_sessions" FORCE ROW LEVEL SECURITY`.
- Creates `staff_sessions_cookie_lookup_policy` (`AS PERMISSIVE FOR SELECT TO asso_app_user`) permitting lookup **only** when:
  - `NULLIF(current_setting('app.current_tenant_id', true), '') IS NULL`
  - `session_token_hash IS NOT NULL`
  - `session_token_hash = NULLIF(current_setting('app.current_staff_session_token_hash', true), '')`
  - `revoked_at IS NULL`
  - `absolute_expires_at > now()`
  - `last_activity_at + INTERVAL '1 hour' > now()`
- Revokes broad table-level `UPDATE` from `asso_app_user` and grants column-level `UPDATE ("last_activity_at", "revoked_at", "revocation_reason", "session_token_hash")` only.

---

## 3. Cookie Lifecycle, CSRF & Auth Precedence

| Property | Production / Staging | Local HTTP Dev / Test |
|---|---|---|
| Cookie name | `__Host-asso_staff_session` | `asso_staff_session` |
| `HttpOnly` | `true` | `true` |
| `Secure` | `true` (forced) | `false` (unless `STAFF_SESSION_COOKIE_SECURE=true`) |
| `SameSite` | `Lax` | `Lax` |
| `Path` | `/` | `/` |
| `Domain` | Omitted (required for `__Host-`) | Omitted |
| `Max-Age` | `clamp(0..43200, floor((absolute_expires_at - now)/1000))` | Same |

- **Token generation:** `crypto.randomBytes(32).toString('base64url')`; only its SHA-256 hex digest is stored in PostgreSQL; neither raw cookie token nor Supabase JWT is ever returned in JSON.
- **Endpoints:**
  - `POST /staff/v1/auth/session` — strictly requires `Authorization: Bearer <supabase_jwt>` (`qualifying_user_action`), attaches new token hash, sets HttpOnly cookie, returns bootstrap profile with `no-store` & `no-referrer`.
  - `GET /staff/v1/auth/me` — accepts cookie or Bearer (`passive_polling`, does **not** extend 1h idle timeout), returns staff user, session timestamps, assigned active outlets, active role assignments, and grouped dynamic permissions.
  - `POST /staff/v1/auth/logout` — enforces CSRF on cookie logout, revokes `staff_sessions` row (`user_logout`), clears cookie (`Max-Age=0`), idempotent (`200 { status: 'logged_out' }`).
- **CSRF protection:** Cookie-authenticated unsafe requests (`POST`, `PUT`, `PATCH`, `DELETE`) require exact allowlisted `Origin` (`WEB_APP_ORIGIN` / `CORS_ALLOWED_ORIGINS`; fails closed in staging/prod if unconfigured) **and** `X-ASSO-Requested-With: web-client`.
- **No silent fallback:** If an `Authorization` header is present and invalid, the request fails `401` immediately even if a valid cookie is also attached. Invalid/expired/revoked cookies always clear the cookie (`Max-Age=0`).
- **Browser Auth client:** `@supabase/supabase-js` is configured with `persistSession: false`, `autoRefreshToken: false`, `detectSessionInUrl: false`, immediately calls `POST /staff/v1/auth/session`, and then calls `signOut({ scope: 'local' })`. Zero tokens enter `localStorage`, `sessionStorage`, or `IndexedDB`.

---

## 4. Defect Caught & Fixed During Verification

During the initial run of `services/api/src/tests/staff-session-cookie-bridge.test.mjs`, real PGlite execution caught a column-name bug in `getStaffBootstrapProfileTransaction()` (`packages/db/src/infra/transaction-context.ts`): `role_templates` uses `role_name` and `is_enabled` (not `name` and `is_active`). Fixed immediately and re-verified (`11/11` pass).

---

## 5. Type-Check & Regression Results

### Workspace Type Checks
| Workspace | Command | Exit Code | Errors |
|---|---|---:|---:|
| `@asso/db` | `pnpm --filter @asso/db type-check` | `0` | `0` |
| `@asso/api-client` | `pnpm --filter @asso/api-client type-check` | `0` | `0` |
| `web` | `pnpm --filter web type-check` | `0` | `0` |
| `@asso/api` | `pnpm --filter @asso/api type-check` | `2` | `11` *(strictly the 11 untouched finance `TS2554` calls)* |

### Automated Test Results
| Suite | Pass | Fail | Skipped | Exit Code |
|---|---:|---:|---:|---:|
| `packages/db/src/tests/migration-journal-consistency.test.mjs` | **2** | 0 | 0 | `0` |
| `packages/db/src/tests/migration-0028-staff-session-cookie-bridge.test.mjs` | **8** | 0 | 0 | `0` |
| `packages/db/src/tests/pglite-isolated-migration-rls.test.mjs` | **394** | 0 | 0 | `0` |
| `packages/db/src/tests/migration-0025-privileges.test.mjs` | **14** | 0 | 0 | `0` |
| `packages/db/src/tests/migration-0026-service-contexts.test.mjs` | **16** | 0 | 0 | `0` |
| `packages/db/src/tests/migration-0027-guest-sessions.test.mjs` | **10** | 0 | 0 | `0` |
| `services/api/src/tests/*.test.mjs` (existing, `task-24742`) | **374** | 0 | 0 | `0` |
| `services/api/src/tests/staff-session-cookie-bridge.test.mjs` (post-fix run) | **11** | 0 | 0 | `0` |
| `apps/web/src/tests/*.test.mjs` (incl. 5/5 `staff-auth-bridge.test.mjs`) | **86** | 0 | 0 | `0` |
| **Total** | **915** | **0** | **0** | **`0`** |

*(Excluded per state-preservation policy: `scripts/tests/dev-mock-server.test.mjs` and `production-prerender-artifacts.test.mjs`. Mock state verified untouched: `persistedAt: '2026-11-22T19:35:01.464Z'`, `8` orders, `14` tickets.)*

---

## 6. Setup Instructions for Dedicated Development Supabase Auth (External Prerequisite)

Real browser login is **NOT VERIFIED** until a dedicated non-production Supabase Auth project is configured:

1. Create a **dedicated dev Supabase project** (do not reuse production).
2. Enable **Email/Password** Auth provider; confirm JWT signing uses asymmetric JWKS (`RS256`/`ES256`) and includes `sub`, `session_id` (UUID), `auth_time`, `iss`, `aud: "authenticated"`, `exp`.
3. Configure **`.env.api`** (gitignored) from `infra/env-templates/.env.api.template`:
   - `SUPABASE_JWT_VERIFICATION_MODE=jwks`
   - `SUPABASE_DEV_PROJECT_REF=<your-dev-ref>`
   - `SUPABASE_JWKS_URI=https://<your-dev-ref>.supabase.co/auth/v1/.well-known/jwks.json`
   - `SUPABASE_JWT_ISSUER=https://<your-dev-ref>.supabase.co/auth/v1`
   - `WEB_APP_ORIGIN=http://localhost:3000`
   - `STAFF_SESSION_COOKIE_SECURE=false` *(local HTTP only; `true` in staging/prod)*
4. Configure **`apps/web/.env.local`** (gitignored) from `infra/env-templates/.env.web.template`:
   - `NEXT_PUBLIC_SUPABASE_URL=https://<your-dev-ref>.supabase.co`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY=<dev-anon-key>`
   - `INTERNAL_API_URL=http://127.0.0.1:3001` *(or `NEXT_PUBLIC_API_BASE_URL`)*
   - `NEXT_PUBLIC_MOCK_API=false`
5. Create dev staff users in Supabase Auth, copy each `auth.users.id` UUID, and map it to `staff_users.supabase_user_id` in your dev database with `is_active = true`, `is_email_verified = true`, `requires_verification = false`, plus rows in `staff_outlet_assignments`, `staff_role_assignments`, and `role_permissions`.
6. Execute migration `0028` **only after separate authorization** on your dev database.
7. Run live browser verification: `/staff/orders` → redirect `/login` → sign in → confirm `__Host-asso_staff_session` / `asso_staff_session` HttpOnly cookie, zero tokens in `localStorage`/`sessionStorage`/`IndexedDB`, assigned outlets loaded, and Sign Out revoking the session.

---

## 7. Boundaries Confirmed
- Zero hosted Supabase access or changes; zero persistent DB migration execution.
- Zero changes to the 11 finance `authorize()` calls or `role_permissions` seeds.
- Zero commits, pushes, deployments, mock-state changes, SP-21 / WS-POS-01 / WS-PAY-01 / Task 1.7 work.
