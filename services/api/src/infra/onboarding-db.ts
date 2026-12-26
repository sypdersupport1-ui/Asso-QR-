import type { AnyDrizzleDb } from '../../../../packages/db/src/infra/transaction-context.ts';
import { DomainError } from '../plugins/error-handler.ts';

const FORBIDDEN_ONBOARDING_ROLES = new Set([
  'asso_app_user',
  'postgres',
  'supabase_admin',
  'service_role',
]);

export interface OnboardingDatabaseConfig {
  connectionString: string;
  roleName: string;
  host: string;
  port: string;
}

/**
 * Validates and resolves the dedicated least-privileged onboarding database connection
 * from `ONBOARDING_DATABASE_URL`.
 *
 * Security invariants:
 * - Fails closed if `ONBOARDING_DATABASE_URL` is unset or malformed.
 * - Never falls back to `APP_DATABASE_URL`, `DATABASE_URL`, or `MIGRATION_DATABASE_URL`.
 * - Explicitly rejects `asso_app_user`, `postgres`, `supabase_admin`, and `service_role`.
 */
export function resolveOnboardingDatabaseConfig(
  rawUrl: string | undefined = process.env.ONBOARDING_DATABASE_URL,
): OnboardingDatabaseConfig {
  if (!rawUrl || rawUrl.trim().length === 0) {
    throw new DomainError(
      'onboarding_db_unavailable',
      'Dedicated ONBOARDING_DATABASE_URL is not configured; onboarding fails closed without fallback.',
      503,
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new DomainError(
      'onboarding_db_invalid',
      'ONBOARDING_DATABASE_URL is not a valid PostgreSQL connection URL.',
      500,
    );
  }

  const username = decodeURIComponent(parsed.username || '').trim();
  const baseRole = username.split('.')[0]?.toLowerCase() || '';

  if (!baseRole || FORBIDDEN_ONBOARDING_ROLES.has(baseRole)) {
    throw new DomainError(
      'onboarding_db_forbidden_role',
      `Onboarding connection must use a dedicated onboarding role, never '${baseRole || 'empty'}'.`,
      500,
    );
  }

  return {
    connectionString: rawUrl.trim(),
    roleName: username,
    host: parsed.hostname,
    port: parsed.port || '5432',
  };
}

/**
 * Executes an onboarding operation inside a single atomic transaction on the
 * dedicated onboarding database connection.
 */
export async function withOnboardingTransaction<T>(
  onboardingDb: AnyDrizzleDb | undefined,
  callback: (tx: any) => Promise<T>,
): Promise<T> {
  if (!onboardingDb) {
    throw new DomainError(
      'onboarding_db_unavailable',
      'Dedicated onboarding database connection is unavailable.',
      503,
    );
  }

  return await onboardingDb.transaction(async (tx: any) => {
    return await callback(tx);
  });
}
