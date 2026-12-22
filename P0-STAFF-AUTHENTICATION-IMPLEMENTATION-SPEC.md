# ASSO QR ORDER — P0-03 Staff & Admin Authentication Implementation Specification

**Document Status:** IMPLEMENTATION SPECIFICATION — AWAITING PRODUCT OWNER APPROVAL & DEDICATED DEV AUTH INSTANCE  
**Execution Mode:** Design Only (no authentication runtime changes made in this turn)  
**Authoritative References:**
- Decision `DEC-025` (Supabase Auth identity provider + ASSO `staff_sessions` revocation registry)
- Decision `SP-01A` (Single-tenant V1 staff membership; multi-outlet assignment)
- Existing code:
  - `services/api/src/infra/jwt-verifier.ts` (`SupabaseJwtVerifier`)
  - `packages/db/src/schema/staff.ts` (`staff_users`, `staff_outlet_assignments`, `staff_sessions`)
  - `packages/db/src/infra/transaction-context.ts` (`withStaffAuthResolutionTransaction`, `listStaffSessionsTransaction`, `revokeStaffSessionTransaction`, `revokeAllStaffSessionsTransaction`)
  - `services/api/src/modules/staff/staff.routes.ts` (current Bearer-only `preHandler` hook and `/sessions` endpoints)
  - `apps/web/src/app/staff/layout.tsx`, `apps/web/src/app/admin/layout.tsx`, `apps/web/src/context/StaffContext.tsx`

> [!IMPORTANT]
> **Real-login verification status:** **NOT VERIFIED.** No hosted Supabase Auth project was accessed, created, or modified during this execution. No `@supabase/supabase-js` SDK is installed in `apps/web`, and `/staff/v1/auth/session`, `/staff/v1/auth/me`, and `/staff/v1/auth/logout` do not yet exist in Fastify.

---

## 1. Architecture Overview (Approved in Principle)

| Layer | Responsibility | Authority |
|---|---|---|
| **Browser (`apps/web`)** | Authenticates staff user against Supabase Auth (email/password or configured SSO/OTP). Immediately exchanges the Supabase access token with Fastify and discards it from JS memory/storage. | Untrusted client |
| **Supabase Auth** | Identity provider (credential verification, MFA, password reset, signing RS256/ES256 JWTs with `sub`, `session_id`, `auth_time`, `exp`). | External IdP |
| **Fastify (`services/api`)** | Verifies Supabase JWT cryptographically (`SupabaseJwtVerifier`), resolves active `staff_users` row, enforces `staff_sessions` 1h idle / 12h absolute / revocation rules, issues secure HttpOnly cookie bridge, and serves `/staff/v1/auth/me`. | Authoritative backend |
| **PostgreSQL (`packages/db`)** | Stores `staff_users` (no `password_hash`), `staff_outlet_assignments`, `staff_sessions`, `staff_role_assignments`, and `role_permissions` under tenant RLS. | System of record |

**Explicit Non-Goals / Boundaries:**
- **KDS Operator PIN (`staff_operator_credentials`, Argon2id)** is **strictly** for fast station operator switching on already-paired KDS devices (`x-device-token`). It must **never** be used as staff web login.
- **No `password_hash` column** exists or should be added to `staff_users`.
- **No auth tokens in `localStorage`, `sessionStorage`, or `IndexedDB`.**
- **No hardcoded `mock-staff-token` or hardcoded outlet UUIDs** in production runtime paths.
- **No fallback to `user_metadata.role` or `app_metadata.role`** from Supabase JWTs for authorization (`jwt-verifier.ts:48` already forbids trusting unverified/metadata role claims).

---

## 2. Browser Supabase Auth Login Flow

1. Unauthenticated user navigates to `/staff/*` or `/admin/*`.
2. Next.js middleware/layout checks session via `GET /staff/v1/auth/me` (through the same-origin Next.js reverse proxy or configured API origin with `credentials: 'include'`).
3. On `401`, browser redirects to `/login?next=<safe-relative-path>` (validate `next` starts with `/staff` or `/admin` to prevent open redirects).
4. User submits credentials on `/login` using `@supabase/supabase-js` configured with `persistSession: false`, `autoRefreshToken: false`, `detectSessionInUrl: false` (so Supabase never writes access/refresh tokens into `localStorage`).
5. On successful `supabase.auth.signInWithPassword(...)`:
   - Browser reads the short-lived `data.session.access_token` in memory **once**.
   - Browser immediately calls `POST /staff/v1/auth/session` with `Authorization: Bearer <access_token>` and `credentials: 'include'`.
   - Browser discards the in-memory `access_token` and calls `supabase.auth.signOut({ scope: 'local' })` only after confirming the Fastify HttpOnly cookie is set (Wait: do **not** call global sign-out, because that would revoke `session_id` at the IdP!).
6. Fastify sets the HttpOnly session cookie and returns `200 OK` with the bootstrap profile (same payload as `GET /staff/v1/auth/me`).
7. Browser redirects to the validated `next` path (default: `/staff/orders` or `/admin` based on resolved permissions).

---

## 3. JWT Verification by Fastify

Reuse existing `SupabaseJwtVerifier` in `services/api/src/infra/jwt-verifier.ts` without weakening any check:

- **Production/Staging mode:** `SUPABASE_JWT_VERIFICATION_MODE=jwks` (asymmetric `RS256` / `ES256` via `jose.createRemoteJWKSet`). Strictly rejects `none` and `HS*` algorithms in JWKS mode.
- **Explicit legacy modes:** `static_rs256` and `legacy_hs256` remain allowed only when explicitly configured (no silent fallback from `jwks`).
- **Required claims verified:**
  - `sub` (Supabase user UUID)
  - `session_id` (valid UUID — `missing_provider_session_id` / `invalid_provider_session_id` rejected with `401`)
  - `auth_time` (numeric timestamp — `missing_jwt_auth_time` rejected with `401`)
  - `iss` (exact match to `SUPABASE_JWT_ISSUER` — mandatory when `NODE_ENV === 'production'`)
  - `aud` (matches `SUPABASE_JWT_AUDIENCE`, default `'authenticated'`)
  - `exp` / `nbf` (with configured `clockToleranceSeconds`, default `0`)
- **Account verification gate:** `withStaffAuthResolutionTransaction()` (`packages/db/src/infra/transaction-context.ts:281`) rejects:
  - Unknown `supabase_user_id` (`401 staff_user_not_found`)
  - Deactivated `staff_users.is_active = false` (`401 staff_account_deactivated`)
  - Unverified identifier `requires_verification = true` or neither `is_email_verified` nor `is_phone_verified` (`401 staff_identifier_unverified`)

---

## 4. Proposed Fastify Endpoint Contract

### 4.1 `POST /staff/v1/auth/session` (Bootstrap Cookie Exchange)

- **Auth input:** `Authorization: Bearer <supabase_access_token>` (exempt from cookie check; strictly requires valid Bearer JWT).
- **Activity classification:** `qualifying_user_action` (creates or validates `staff_sessions` row).
- **Server-side steps:**
  1. Verify JWT via `fastify.jwtVerifier.verify(token)`.
  2. Call `withStaffAuthResolutionTransaction(...)` to resolve `staff_users` and insert/verify the `staff_sessions` row keyed by `(tenant_id, staff_user_id, provider_session_id)`.
  3. Generate a cryptographically random opaque session cookie token (`32 bytes` `crypto.randomBytes(32).toString('base64url')`), store **only** its SHA-256 hash (`session_token_hash`) in `staff_sessions` (requires a **future approved schema proposal** — see §5 & §13; do not add migrations without PO approval).
  4. Set the HttpOnly cookie (see §5).
  5. Return `200 OK` with `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, and the bootstrap payload (never return the raw cookie value or raw JWT in JSON).
- **Error responses:**
  - `401` for missing/malformed/expired/bad-signature JWT, missing `session_id`, unknown/deactivated/unverified staff user, or expired/revoked `staff_sessions` row.
  - `500` if `fastify.db` is unavailable.

### 4.2 `GET /staff/v1/auth/me` (Session Introspection & Layout Bootstrap)

- **Auth input:** Valid HttpOnly cookie (preferred for browsers) OR `Authorization: Bearer <supabase_jwt>` (for API/automation clients).
- **Activity classification:** `passive_polling` (does **not** extend the 1-hour idle timeout).
- **Headers:** `Cache-Control: no-store`, `Pragma: no-cache`, `Referrer-Policy: no-referrer`.
- **Response (`200 OK`):**
```json
{
  "staff_user": {
    "id": "uuid",
    "tenant_id": "uuid",
    "name": "string",
    "email": "string",
    "phone": "string | null",
    "role": "Cashier | ShiftSupervisor | RestaurantManager | BusinessOwner | KitchenStaff | Admin",
    "is_active": true
  },
  "session": {
    "id": "uuid",
    "authenticated_at": "ISO-8601 UTC",
    "last_activity_at": "ISO-8601 UTC",
    "idle_expires_at": "ISO-8601 UTC",
    "absolute_expires_at": "ISO-8601 UTC"
  },
  "assigned_outlets": [
    {
      "id": "uuid",
      "name": "string",
      "code": "string | null",
      "timezone": "string",
      "is_active": true
    }
  ],
  "role_assignments": [
    {
      "role_template_id": "uuid",
      "role_name": "string",
      "outlet_id": "uuid | null"
    }
  ],
  "permissions": [
    {
      "permission_id": "string",
      "outlet_ids": ["uuid"] ,
      "tenant_wide": false
    }
  ]
}
```
- **Error response:** `401` (and clears cookie with `Max-Age=0`) when cookie is missing, invalid, idle-expired, absolute-expired, revoked, or staff account is deactivated.

### 4.3 `POST /staff/v1/auth/logout` (Server-Side Session Revocation & Cookie Clear)

- **Auth input:** HttpOnly cookie (or Bearer JWT) + CSRF origin/header validation.
- **Activity classification:** `qualifying_user_action`.
- **Server-side steps:**
  1. Revoke the matching `staff_sessions` row using existing `revokeStaffSessionTransaction(fastify.db, principal, session.id, 'user_logout')`.
  2. Emit `Set-Cookie` clearing the session cookie (`Max-Age=0`, matching `Path`, `HttpOnly`, `SameSite`, `Secure` attributes).
  3. Return `200 OK` `{ "status": "logged_out" }` with `Cache-Control: no-store`.
- **Idempotency:** If the cookie is already invalid/revoked, still clear the cookie and return `200 OK` (fail-safe logout UX without leaking session existence).
- **Existing multi-device endpoints preserved:**
  - `GET /staff/v1/sessions` (`staff.routes.ts:1267`)
  - `POST /staff/v1/sessions/:id/revoke` (`staff.routes.ts:1297`)
  - `POST /staff/v1/sessions/revoke-all` (`staff.routes.ts:1329`)

---

## 5. Secure HttpOnly Cookie Bridge, Attributes & CSRF Protection

| Attribute | Value | Rationale |
|---|---|---|
| Name (prod/HTTPS) | `__Host-asso_staff_session` | Browser enforces `Secure`, `Path=/`, no `Domain` attribute (prevents subdomain cookie injection). |
| Name (local HTTP dev only) | `asso_staff_session` | Allows `http://localhost:3000` / LAN dev testing when `NODE_ENV !== 'production'`. |
| `HttpOnly` | `true` | Blocks JS/XSS access via `document.cookie`. |
| `Secure` | `true` in production/staging (`false` only on local HTTP loopback/LAN dev) | Prevents cleartext transmission. |
| `SameSite` | `Lax` | Blocks cross-site POST CSRF while allowing top-level navigation. |
| `Path` | `/` | Sent on `/staff/v1/*` and Next.js proxy paths. |
| `Max-Age` | Remaining seconds until `staff_sessions.absolute_expires_at` (capped at `43200` / 12h) | Cookie never outlives the server-side 12-hour absolute cap. |

**CSRF Protections (mandatory for cookie-authenticated mutations):**
1. Reject state-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) authenticated via cookie unless:
   - `Origin` header (or `Referer` origin fallback) strictly matches the allowlisted web origin (`WEB_APP_ORIGIN`), **AND**
   - Custom header `X-ASSO-Requested-With: web-client` is present (prevents HTML form submission CSRF).
2. Enforce strict CORS allowlist (never `*` with `Access-Control-Allow-Credentials: true`).
3. Do **not** accept cookie tokens in URL query strings or request bodies.

**Cookie Storage vs. `staff_sessions` Association (Two Implementation Options for PO Decision):**

- **Option A (Recommended — Opaque Server-Side Cookie Token):** Add nullable unique column `session_token_hash TEXT` (SHA-256 hex) to `staff_sessions` via a **separate approved migration**. Store only the hash in DB; the cookie carries only the random opaque token (never the Supabase JWT). Enables instant revocation, zero JWT expiry mismatch over 12h shifts, and smaller cookie size. Requires an anonymous hash-lookup RLS policy mirroring Migration 0027 (`guest_sessions`).
- **Option B (Stateless Bridge Wrapping Supabase JWT — Zero Schema Change):** Store the Supabase access token inside the HttpOnly cookie and reuse existing `preHandler` verification. Downside: standard Supabase access tokens expire in 1 hour, so Fastify cannot sustain a 12-hour shift without also storing a refresh token cookie and implementing silent refresh.

> **Recommendation:** Adopt **Option A** once the Product Owner approves a dedicated migration.

---

## 6. Session Lifecycle: Idle Timeout, Absolute Expiry & Revocation

Reuses existing invariants in `packages/db/src/infra/transaction-context.ts:422-495`:

| Rule | Current Enforcement | Source |
|---|---|---|
| **Absolute lifetime** | **12 hours** from `authenticated_at` (derived from JWT `auth_time`). On breach, sets `revoked_at = now()`, `revocation_reason = 'absolute_lifetime_expired'`, throws `401 staff_session_expired`. | `transaction-context.ts:423-435,466-475` |
| **Idle timeout** | **1 hour (3,600 s)** since `last_activity_at`. On breach, sets `revoked_at = now()`, `revocation_reason = 'idle_timeout_expired'`, throws `401 staff_session_idle_timeout`. | `transaction-context.ts:438-452` |
| **Qualifying vs. passive polling** | `last_activity_at` updates **only** when route `config.activityType === 'qualifying_user_action'`. `GET /staff/v1/orders`, `GET /staff/v1/sessions`, and `GET /staff/v1/auth/me` are `passive_polling` and **cannot** keep an idle session alive. | `transaction-context.ts:455-463` |
| **Multi-device** | Multiple simultaneous `staff_sessions` rows per staff member are permitted (`uq_staff_sessions_tenant_provider` on `(tenant_id, staff_user_id, provider_session_id)`). | `packages/db/src/schema/staff.ts:99-103` |
| **Immediate revocation** | `revoked_at IS NOT NULL` or `staff_users.is_active = false` fails closed immediately at Fastify boundary. | `transaction-context.ts:420+`, `staff.routes.ts:1297,1329` |

---

## 7. `preHandler` Resolution Precedence

Update the `preHandler` hook in `services/api/src/modules/staff/staff.routes.ts:107` (and mirror in `context.routes.ts`):
1. If `process.env.NODE_ENV === 'test' && request.staffPrincipal`: preserve test harness injection (unchanged).
2. If `request.headers['x-device-token']`: allow KDS device-token auth **only** on explicitly tagged KDS routes (`kds.routes.ts`).
3. If route is `POST /staff/v1/auth/session`: require `Authorization: Bearer <supabase_jwt>` only.
4. Otherwise:
   - Check `Authorization: Bearer <jwt>` first (for non-browser API clients & existing automated tests — **100% backward compatible**).
   - Else check `__Host-asso_staff_session` / `asso_staff_session` HttpOnly cookie (and run CSRF Origin + header check on unsafe HTTP methods).
   - If neither is present: throw `401 staff_session_required`.
5. Never fall back silently from an invalid cookie/header to another credential.

---

## 8. Outlet, Role & Permission Resolution

Inside `GET /staff/v1/auth/me` (and `POST /staff/v1/auth/session`), query strictly within `withStaffTenantTransaction`:
- **Assigned outlets:** Join `staff_outlet_assignments` → `outlets` where `tenant_id = principal.tenantId AND staff_user_id = principal.userId AND outlets.is_active = true`.
- **Active role assignments:** Join `staff_role_assignments` → `role_templates` where `status = 'active'` and `tenant_id = principal.tenantId AND staff_user_id = principal.userId`.
- **Effective permissions:** Join `role_permissions` on active `role_template_id` rows, grouping by `permission_id` with `tenant_wide` (`outlet_id IS NULL`) vs. specific `outlet_ids`.
- **Fallback caveat:** Until Finance RBAC remediation (see `P0-FINANCE-AUTHORIZATION-PERMISSION-MATRIX.md`) completes, expose `staff_users.role` alongside dynamic `permissions` so the UI knows both legacy and dynamic grants without widening backend authority.

---

## 9. `StaffLayout`, `AdminLayout` & `StaffContext` Integration

Changes required once backend auth endpoints and dev Supabase Auth are approved:
1. **`apps/web/src/context/StaffContext.tsx`:**
   - Remove default `initialToken = 'mock-staff-token'`, `initialUserId = 'm1111111-...'`, and `initialRole = 'RestaurantManager'`.
   - Remove `staffSessionToken` exposure to client components (or keep optional test-only prop isolated from runtime).
   - Store server-verified `staffUser`, `assignedOutlets`, `permissions`, `activeOutletId`, `sessionExpiry`, and `logout()` helper.
2. **`apps/web/src/app/staff/layout.tsx`:**
   - Remove hardcoded `outletId = '22222222-...'`, hardcoded `<option>` list, `staffUserId`, `userRole` switcher, and `staffToken = 'mock-staff-token'`.
   - Populate outlet dropdown strictly from `assigned_outlets` returned by `/staff/v1/auth/me`.
   - Show authenticated staff name/role + Sign Out button calling `POST /staff/v1/auth/logout`.
   - Gate rendering behind authenticated state; redirect to `/login?next=...` on `401`.
3. **`apps/web/src/app/admin/layout.tsx`:**
   - Remove `staffToken = 'mock-staff-token'`, `staffUserId`, and client-side `userRole` switcher.
   - Populate outlets from `/staff/v1/auth/me` (or `client.listOutlets()` authenticated via cookie `credentials: 'include'`).
   - Hide navigation items the user lacks permission for (UX only — backend remains authoritative).
4. **`packages/api-client/src/index.ts`:**
   - Add `credentials: 'include'` and optional `X-ASSO-Requested-With: web-client` on all staff/admin methods when called without an explicit Bearer token.
   - Add `createStaffSession(accessToken)`, `getCurrentStaff()`, and `logoutStaff()`.
5. **Local mock-mode continuity:** Preserve an explicit, strictly gated `NEXT_PUBLIC_MOCK_API=true` dev-only mode warning banner; **never** enable mock fallback when `NODE_ENV === 'production'`.

---

## 10. Required Environment Variables & Secret Handling

Add placeholder entries only to `infra/env-templates/` (never commit real secrets):

| Variable | Service | Purpose | Secret? |
|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | `apps/web` | Dedicated dev/staging/prod Supabase project URL | Public |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | `apps/web` | Public anon key for `signInWithPassword` | Public (RLS-gated) |
| `SUPABASE_JWT_VERIFICATION_MODE` | `services/api` | `jwks` (recommended), `static_rs256`, or `legacy_hs256` | Config |
| `SUPABASE_DEV_PROJECT_REF` | `services/api` | Derives JWKS URI & issuer when unset | Config |
| `SUPABASE_JWKS_URI` | `services/api` | Explicit `https://<ref>.supabase.co/auth/v1/.well-known/jwks.json` | Config |
| `SUPABASE_JWT_ISSUER` | `services/api` | Mandatory in production: `https://<ref>.supabase.co/auth/v1` | Config |
| `SUPABASE_JWT_AUDIENCE` | `services/api` | Expected `aud` claim (default `authenticated`) | Config |
| `SUPABASE_JWT_SECRET` | `services/api` | Legacy HS256 only (never use in JWKS mode) | **SECRET** |
| `SUPABASE_JWT_PUBLIC_KEY` | `services/api` | Static RS256 PEM only | Config |
| `WEB_APP_ORIGIN` | `services/api` | Exact allowlisted browser origin for CORS & CSRF `Origin` checks | Config |
| `STAFF_SESSION_COOKIE_SECURE` | `services/api` | `true` in staging/prod; `false` only on local HTTP dev | Config |

**Rules (`AGENTS.md §9`):**
- Never log raw JWTs, cookie values, `session_token_hash`, or `SUPABASE_JWT_SECRET`.
- Never put `SUPABASE_SERVICE_ROLE_KEY` in `apps/web` or use it for normal staff request auth.

---

## 11. Required Automated Tests

| Layer | Test Cases |
|---|---|
| **Unit (`jwt-verifier.test.mjs`)** | Already passing (**32/32**): RS256/ES256 JWKS, key rotation, `alg: none` & HS256 downgrade rejection, missing/non-UUID `session_id`, missing `auth_time`, wrong `iss`/`aud`, expired JWT, production fail-closed config. |
| **DB / PGlite Integration** | Anonymous `session_token_hash` lookup (Option A) with tenant context unset; cross-tenant rejection after binding `app.current_tenant_id`; `revoked_at`, 1h idle, and 12h absolute expiry; `passive_polling` never refreshes `last_activity_at`. |
| **Fastify API Integration** | `POST /staff/v1/auth/session` sets `HttpOnly` cookie with `no-store` and never leaks token in JSON; rejects invalid/expired/unverified JWT; `GET /staff/v1/auth/me` returns server-resolved outlets, roles, permissions, and clears cookie on invalid session; CSRF check rejects missing `X-ASSO-Requested-With` or wrong `Origin` on cookie-authenticated mutations; `POST /staff/v1/auth/logout` revokes `staff_sessions` row and subsequent requests return `401`. |
| **Frontend / Browser E2E** | Unauthenticated redirect `/staff/orders` → `/login?next=/staff/orders`; valid login loads assigned outlets without `mock-staff-token`; `localStorage` and `sessionStorage` contain zero tokens; logout clears session and returns to `/login`; expired session redirects cleanly; role switcher absent. |

---

## 12. External Prerequisites & Open Decisions (Before Implementation)

1. **Product Owner Decision — Option A vs. Option B (§5):** Approve whether to add `session_token_hash` + anonymous lookup RLS policy on `staff_sessions` (recommended Option A) via a new migration.
2. **Dedicated Dev Supabase Auth Project:** Provision a separate non-production Supabase project (outside this task), enable Email/Password (and MFA policy as required), configure JWT expiry and `session_id`/`auth_time` claims, and supply `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_JWKS_URI`, `SUPABASE_JWT_ISSUER`.
3. **Seeded Dev Staff Accounts:** Provision test staff records in Supabase Auth mapped to `staff_users.supabase_user_id` with verified email/phone (`requires_verification = false`) and active `staff_outlet_assignments` / `staff_role_assignments`.
4. **Package Dependency Approval:** Install `@supabase/supabase-js` in `apps/web` (browser Auth client only — zero direct DB queries, preserving `AGENTS.md §2.1`).
5. **Next.js Proxy Header Forwarding:** Confirm the Next.js reverse proxy forwards `Set-Cookie`, `Cookie`, `Origin`, `User-Agent`, and `X-ASSO-Requested-With` headers cleanly between browser and Fastify.
6. **Finance RBAC Remediation:** Coordinate with `P0-FINANCE-AUTHORIZATION-PERMISSION-MATRIX.md` so dynamic `permissions` returned by `/auth/me` accurately reflect backend enforcement.
