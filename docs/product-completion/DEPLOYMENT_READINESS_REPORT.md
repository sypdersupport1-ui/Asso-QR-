# ASSO QR ORDER — Deployment Readiness Report (Vercel Services Preview)

**Project:** `asso-qr`  
**Branch:** `preview/vercel-services-demo` (`3d5c5c1`)  
**Preview URL:** `https://asso-qr-git-preview-vercel-services-demo-sypdersupport1-ui.vercel.app`  
**Database Target:** Supabase Development `yznwzcouhqgnovwqcgla` (AWS Mumbai `ap-south-1`, Session Pooler port `5432`)

---

## 1. Architecture & Configuration Status

| Check | Status | Evidence |
|---|---|---|
| Root `vercel.json` Services schema | **PASS** | `web` → `apps/web` (Next.js), `api` → `services/api` (`src/server.ts`, `bom1`, `maxDuration: 30`, `includeFiles: "certs/**"`) |
| Rewrite precedence & path preservation | **PASS** | `/health`, `/healthz`, `/customer/v1/(.*)`, `/staff/v1/(.*)`, `/admin/v1/(.*)` → `api` before `/(.*)` → `web` |
| Next.js `rewrites()` conflict guard | **PASS** | `apps/web/next.config.mjs` skips proxy rewrites when `VERCEL === '1' && !INTERNAL_API_URL` |
| Supabase CA cert bundling (`rejectUnauthorized: true`) | **PASS** | `services/api/certs/supabase-ca.crt` bundled; `db.ts` strips `sslmode` after target guard so `pg` uses explicit CA |
| `NODE_ENV=production` + `ASSO_DEPLOY_ENV=demo` | **PASS** | `qr-crypto.ts` requires non-fallback 64-hex key in `demo` while preserving mandatory KMS in Production |
| Monorepo build, type-check & tests | **PASS** | `npm run build`, `npm run type-check` (4/4), `npm run test:build-prerender`, `npm run test:all` (481/481 API tests) all passed |
| Local `npx vercel@latest dev --local` routing | **PASS** | `/order` (200), `/staff/kds` (200), `/health` (200), `/customer/v1/universal/cinemas` (200), `/staff/v1/orders` unauth (401) |

---

## 2. Live Vercel Preview Probe Results (Read-Only)

Probed `https://asso-qr-git-preview-vercel-services-demo-sypdersupport1-ui.vercel.app`:

| Endpoint | Observed HTTP Status | Observed Response | Assessment |
|---|---|---|---|
| `GET /health` | `302` → `vercel.com/sso-api` | `Protected by Vercel Authentication` | **BLOCKED BY VERCEL AUTH** |
| `GET /customer/v1/universal/cinemas` | `302` → `vercel.com/sso-api` | `Protected by Vercel Authentication` | **BLOCKED BY VERCEL AUTH** |
| `GET /order` | `302` → `vercel.com/sso-api` | `Protected by Vercel Authentication` | **BLOCKED BY VERCEL AUTH** |
| `GET /staff/kds` | `302` → `vercel.com/sso-api` | `Protected by Vercel Authentication` | **BLOCKED BY VERCEL AUTH** |
| `GET /staff/v1/orders` | `302` → `vercel.com/sso-api` | `Protected by Vercel Authentication` | **BLOCKED BY VERCEL AUTH** |

**Assessment:**
- The Preview deployment exists and responds on Vercel's edge, **but Vercel Deployment Protection (Vercel Authentication) intercepts all unauthenticated traffic** before reaching Next.js or Fastify.
- Consequently, live hosted **API health, Supabase TLS connectivity from `bom1`, `Set-Cookie` headers, and browser console logs** on the hosted Preview URL are **NOT VERIFIED** until either:
  1. Preview Deployment Protection is disabled (or bypassed via Vercel Protection Bypass / shareable demo link) for client-demo testing, **or**
  2. Verified via `vercel curl` / authenticated browser session.

---

## 3. Environment & Security Posture

- **Shared Env Risk (WARNING):** Vercel Services shares project-level env vars across `web` and `api`. Although `apps/web` does not read `APP_DATABASE_URL` or `ASSO_QR_ENCRYPTION_KEY_V1`, separate Vercel projects remain recommended before Production.
- **Live Vercel Env Vars (NOT VERIFIED):** Local `vercel` CLI session is unauthenticated (`Couldn't refresh the saved login`), so live Vercel Preview env vars (`ASSO_DEPLOY_ENV=demo`, `CORS_ALLOWED_ORIGINS`, `SUPABASE_JWT_VERIFICATION_MODE=jwks`, `NEXT_PUBLIC_SUPABASE_*`, and Root Directory `./`) require dashboard confirmation.
- **Production Isolation:** Production settings and `release/demo-v1` / `main` were not modified.
