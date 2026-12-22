# ASSO QR Order — Secret Handling Rules

**Version:** Phase 0 foundation  
**Date:** 15 October 2026  
**Authority:** Blueprint v0.2 §11 ("do not add real secrets or credentials"); AGENTS.md §9

> [!CAUTION] Violating these rules can expose customer data, financial records, and multi-tenant business data. Treat
> every secret handling decision as a security decision.

---

## 1. What counts as a secret

Any value that grants access to a system, allows data to be read or modified, or enables impersonation of a user or
service. Examples:

| Category                     | Examples                                                  |
| ---------------------------- | --------------------------------------------------------- |
| Database credentials         | PostgreSQL passwords, Supabase service-role key           |
| JWT signing secrets          | `JWT_SECRET`, token signing keys                          |
| API keys                     | Third-party service API keys                              |
| Supabase service-role key    | `SUPABASE_SERVICE_ROLE_KEY` (bypasses RLS — highest risk) |
| Webhook verification secrets | Secrets used to verify incoming webhook payloads          |
| OAuth client secrets         | Client secrets for any OAuth provider                     |
| Sentry auth tokens           | Source map upload tokens                                  |
| Encryption keys              | At-rest encryption keys for sensitive data fields         |

---

## 2. Where secrets live

| Environment         | How secrets are provided                                                                             |
| ------------------- | ---------------------------------------------------------------------------------------------------- |
| Local development   | `.env.<service>` file (gitignored); copied from the corresponding template in `infra/env-templates/` |
| CI (GitHub Actions) | GitHub Actions Encrypted Secrets or GitHub Actions Environments; never in workflow YAML files        |
| Staging             | Hosting provider's secret/environment manager; injected at deploy time                               |
| Production          | Hosting provider's secret/environment manager; injected at deploy time; tighter access controls      |

---

## 3. Absolute rules

1. **Never commit any file containing a real secret.** This includes `.env`, `.env.local`, `.env.production`, and any
   variation. The `.gitignore` at the repository root already excludes `.env.*` patterns; do not override this.

2. **Template files only in the repository.** Files in `infra/env-templates/` contain placeholder values only
   (`CHANGE_ME`, `your-secret-here`, blank strings). They document which variables exist and what they are for. They
   must never contain real values.

3. **Never print secrets in CI logs.** GitHub Actions masks secrets defined in the repository/environment settings. Do
   not use `echo "$SECRET"` or equivalent in any workflow step. If a build step requires a secret as a command-line
   argument, use the relevant environment variable form (e.g.
   `SUPABASE_SERVICE_ROLE_KEY=${{ secrets.SUPABASE_SERVICE_ROLE_KEY }}` as an environment variable, not a positional
   argument).

4. **Never log secrets.** The observability baseline (`docs/observability/observability-baseline.md`) requires redaction
   middleware on the logger. Verify that the redaction configuration covers every secret environment variable name.

5. **Supabase service-role key:** This key bypasses RLS. Use it only for:
   - Database migrations (via the migration tool; not in application code paths).
   - Audited, administrative background operations where RLS would block legitimate queries. Never expose it in Next.js
     environment variables. Never pass it to client-side code.

6. **JWT signing secret rotation:** If `JWT_SECRET` or any signing secret is exposed, rotate it immediately. All
   existing tokens signed with the old secret become invalid. Document the rotation in the incident log and notify
   affected staff.

7. **Database connection role separation:** Always maintain two distinct database credentials:
   - `MIGRATION_DATABASE_URL`: Privileged credentials used exclusively by migration tools (`drizzle-kit`,
     `supabase migration`).
   - `APP_DATABASE_URL`: Least-privilege runtime role used by the Fastify backend API (`services/api`). It has DML
     permissions only (SELECT, INSERT, UPDATE, DELETE), cannot execute DDL (ALTER/DROP), and is bound to RLS policies.
     NEVER inject the privileged migration credential into the running application service.

---

## 4. Local development setup

```bash
# For each service, copy the template and fill in local values:
cp infra/env-templates/.env.api.template .env.api
cp infra/env-templates/.env.web.template .env.web
cp infra/env-templates/.env.worker.template .env.worker

# For Next.js local dev, also create:
cp infra/env-templates/.env.web.template apps/web/.env.local

# Then open each file and replace CHANGE_ME placeholders with local dev values.
# NEVER use production credentials for local development.
```

Use a separate local PostgreSQL database for development. Use yet another separate database for integration tests
(configured via `DATABASE_URL_TEST`).

---

## 5. CI/CD secret injection

1. Define secrets in GitHub repository settings under **Settings → Secrets and variables → Actions**.
2. Reference them in workflow YAML using `${{ secrets.SECRET_NAME }}`.
3. Pass them to build steps via `env:` block, not as positional arguments.
4. Use **GitHub Actions Environments** to separate staging and production secrets.
5. Restrict production environment secrets to require a manual approval gate.

Example (workflow YAML fragment — do not put real values here):

```yaml
- name: Run database migrations
  env:
    DATABASE_URL: ${{ secrets.DATABASE_URL }}
    SUPABASE_SERVICE_ROLE_KEY: ${{ secrets.SUPABASE_SERVICE_ROLE_KEY }}
  run: pnpm --filter api db:migrate
```

---

## 6. Secret rotation procedures

| Secret                      | Rotation trigger                                                   | Rotation steps                                                                                                                                                                                         |
| --------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `JWT_SECRET`                | Suspected exposure, quarterly review                               | (1) Generate new secret (min 32 random bytes, base64). (2) Update in CI/CD secret store. (3) Deploy. (4) All existing tokens are immediately invalid; staff must re-authenticate.                      |
| `DATABASE_URL` (password)   | Suspected exposure, periodic rotation                              | (1) Create new database user or rotate password in Supabase/hosting provider. (2) Update in CI/CD secret store. (3) Restart API and worker. (4) Verify connectivity.                                   |
| `SUPABASE_SERVICE_ROLE_KEY` | Suspected exposure (treat as critical incident)                    | (1) Immediately invalidate in Supabase dashboard. (2) Generate new service-role key. (3) Update in CI/CD secret store. (4) Deploy API and worker. (5) Audit all recent requests that used the old key. |
| `SUPABASE_ANON_KEY`         | If RLS is misconfigured and anon key was used with elevated access | (1) Fix RLS rules first. (2) Rotate key in Supabase dashboard. (3) Update web and API environments.                                                                                                    |
| `PAYMENT_WEBHOOK_SECRET`    | Suspected exposure, gateway secret rotation, annual review         | (1) Generate new 32+ byte cryptographically secure random string. (2) Configure secondary/new secret in payment provider dashboard. (3) Update CI/CD secret store. (4) Deploy Fastify API. (5) Decommission old secret in payment provider. |

---

## 7. Secret audit checklist

Run this checklist before every production deployment:

- [ ] `git log --all --full-diff -p -- '**/.env*'` shows no real secrets in history.
- [ ] `git grep -r 'CHANGE_ME'` finds only template files (not implementation files).
- [ ] CI logs do not print secret environment variables.
- [ ] The logger redaction configuration covers all secret variable names.
- [ ] Supabase service-role key is not referenced in any `apps/web/` source file.
- [ ] No hardcoded credentials in any source file (search for suspicious base64, private key headers, etc.).
- [ ] All team members with access to production secrets are current employees.

---

## 8. Incident response

If a secret is suspected to be exposed (committed to the repository, logged, or leaked):

1. **Treat it as compromised immediately** — do not wait for confirmation.
2. Rotate the secret using the procedure in §6.
3. Check audit logs for the affected service for any unauthorized access during the exposure window.
4. If the exposed secret grants access to customer data, financial records, or multi-tenant data, treat it as a
   data-security incident and follow the incident response procedure (TBD — to be defined before production launch).
5. Update the incident log.
6. If the secret was committed to the repository, remove it using `git filter-branch` or BFG Repo-Cleaner, then
   force-push. Note: history rewriting requires coordination with all contributors and breaks existing clones.
