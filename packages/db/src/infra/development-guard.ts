/**
 * packages/db/src/infra/development-guard.ts
 *
 * Reusable Fail-Closed Development Target Guard.
 * Authority: PO-DIR-ASSO-DEVELOPMENT-ENABLEMENT-SOURCE-ONLY-01 Section 5
 *
 * Guarantees:
 * 1. Authoritative positive whitelist pinned to approved Development project reference 'yznwzcouhqgnovwqcgla'.
 * 2. If configured, strictly verifies KNOWN_PRODUCTION_PROJECT_REF and rejects collisions or production targets.
 * 3. Requires NODE_ENV=development (or 'test').
 * 4. Requires explicit, non-empty SUPABASE_DEV_PROJECT_REF matching APPROVED_DEV_PROJECT_REF.
 * 5. Verifies database target hostname, port, and username against approved Development reference.
 * 6. Strictly enforces Connection Mode rules (PO-DIR-ASSO-DEV-CONNECTION-MODE-01):
 *    - Session Pooler ONLY: *.pooler.supabase.com:5432 (IPv4/IPv6).
 *    - Rejects Direct database hostname (db.<ref>.supabase.co).
 *    - Rejects Transaction Pooler (port 6543).
 * 7. Strictly enforces Process Role Scoping:
 *    - runtime (Fastify API): Must use 'asso_app_user' (or 'asso_app_user.<ref>' on pooler).
 *      Rejects administrative user 'postgres'.
 *    - migration: Must use administrative migration role ('postgres' or 'postgres.<ref>').
 *    - seed: Must use administrative role ('postgres' or 'postgres.<ref>').
 * 8. Requires SSL for remote connections.
 * 9. Redacts all passwords and secrets from error logs.
 */

export const APPROVED_DEV_PROJECT_REF = 'yznwzcouhqgnovwqcgla';

export type TargetEntryPoint = 'runtime' | 'migration' | 'seed';

export interface DevelopmentTargetValidationParams {
  entryPoint: TargetEntryPoint;
  connectionUrl?: string;
  supabaseUrl?: string;
  nodeEnv?: string;
  vercelMarker?: string;
  vercelEnv?: string;
  deployEnv?: string;
  devProjectRef?: string;
  allowLocalhost?: boolean;
  knownProductionProjectRef?: string;
}

export interface ValidatedDevelopmentTarget {
  entryPoint: TargetEntryPoint;
  devProjectRef: string;
  deploymentClassification: 'local_development' | 'test' | 'vercel_preview_demo';
  connectionMode: 'direct' | 'session_pooler' | 'localhost';
  host: string;
  port: number;
  database: string;
  role: string;
  sslRequired: boolean;
}

export class DevelopmentTargetSafetyError extends Error {
  readonly code: string;
  readonly category: string;

  constructor(category: string, message: string) {
    super(`DevelopmentTargetSafetyError [${category}]: ${message}`);
    this.name = 'DevelopmentTargetSafetyError';
    this.code = category;
    this.category = category;
  }
}

/**
 * Validates production reference configuration if supplied.
 * PO Architecture Decision (Option B: Strict Positive Whitelist):
 * - If absent or empty, returns undefined (positive whitelist enforces strict single-target security).
 * - If provided, strictly validates that it is non-empty and NOT identical to APPROVED_DEV_PROJECT_REF.
 * - Prevents collision where production reference is erroneously configured as the development project.
 */
export function assertProductionConfigurationValid(productionRef: string | undefined): string | undefined {
  if (productionRef === undefined || productionRef === null) {
    return undefined;
  }
  const trimmed = productionRef.trim();
  if (!trimmed) {
    return undefined;
  }

  if (trimmed === APPROVED_DEV_PROJECT_REF) {
    throw new DevelopmentTargetSafetyError(
      'INVALID_PRODUCTION_CONFIG',
      `Critical safety violation: Production project reference cannot be identical to approved Development project ('${APPROVED_DEV_PROJECT_REF}').`,
    );
  }

  return trimmed;
}

/**
 * Validates that database target and environment strictly match approved Development parameters.
 * Fails closed before any network connection is initiated.
 */
export function validateDevelopmentDatabaseTarget(
  params: DevelopmentTargetValidationParams,
): ValidatedDevelopmentTarget {
  const { entryPoint, allowLocalhost = false } = params;

  // 1. Environment & Deployment Classification Check
  // Separate runtime mode (NODE_ENV) from deployment classification (VERCEL_ENV + ASSO_DEPLOY_ENV).
  const nodeEnv = (params.nodeEnv ?? process.env.NODE_ENV)?.trim();
  const vercelMarker = (params.vercelMarker ?? process.env.VERCEL)?.trim();
  const vercelEnv = (params.vercelEnv ?? process.env.VERCEL_ENV)?.trim();
  const deployEnv = (params.deployEnv ?? process.env.ASSO_DEPLOY_ENV)?.trim();
  const isHostedVercel = Boolean(
    vercelEnv || vercelMarker === '1' || vercelMarker === 'true',
  );

  // Never allow Production deployment context to use the Development target guard
  if (vercelEnv === 'production' || deployEnv === 'production') {
    throw new DevelopmentTargetSafetyError(
      'PRODUCTION_DEPLOYMENT_REJECTED',
      `Development target guard cannot execute in Production deployment context (VERCEL_ENV='${vercelEnv || 'undefined'}', ASSO_DEPLOY_ENV='${deployEnv || 'undefined'}').`,
    );
  }

  // In a hosted Vercel deployment, VERCEL_ENV must be explicitly 'preview'
  if (isHostedVercel && vercelEnv !== 'preview') {
    throw new DevelopmentTargetSafetyError(
      'INVALID_DEPLOYMENT_ENV',
      `Hosted Vercel deployment requires VERCEL_ENV='preview' for Development/Demo target access. Received VERCEL_ENV='${vercelEnv || 'undefined'}'.`,
    );
  }

  let deploymentClassification: 'local_development' | 'test' | 'vercel_preview_demo';
  if (nodeEnv === 'development') {
    deploymentClassification = 'local_development';
  } else if (nodeEnv === 'test') {
    deploymentClassification = 'test';
  } else if (nodeEnv === 'production') {
    // NODE_ENV=production is permitted ONLY for verified Vercel Preview Demo runtime
    if (
      vercelMarker !== '1' ||
      vercelEnv !== 'preview' ||
      deployEnv !== 'demo' ||
      entryPoint !== 'runtime'
    ) {
      throw new DevelopmentTargetSafetyError(
        'INVALID_NODE_ENV',
        `NODE_ENV='production' is strictly forbidden outside verified Vercel Preview Demo runtime (VERCEL='1', VERCEL_ENV='preview', ASSO_DEPLOY_ENV='demo', entryPoint='runtime'). Received VERCEL='${vercelMarker || 'undefined'}', VERCEL_ENV='${vercelEnv || 'undefined'}', ASSO_DEPLOY_ENV='${deployEnv || 'undefined'}', entryPoint='${entryPoint}'.`,
      );
    }
    deploymentClassification = 'vercel_preview_demo';
  } else {
    throw new DevelopmentTargetSafetyError(
      'INVALID_NODE_ENV',
      `NODE_ENV must be 'development', 'test', or verified Vercel Preview Demo 'production'. Received: '${nodeEnv || 'undefined'}'.`,
    );
  }

  // 2. Production Configuration Check (Optional defense-in-depth per PO Decision Option B)
  // If configured, validated strictly against collisions.
  // If absent, logs an informational audit event and relies on authoritative positive whitelist.
  const rawProductionRef = params.knownProductionProjectRef ?? process.env.KNOWN_PRODUCTION_PROJECT_REF;
  const productionRefToReject = assertProductionConfigurationValid(rawProductionRef);
  if (!productionRefToReject) {
    if (process.env.NODE_ENV !== 'test' && process.env.LOG_LEVEL !== 'silent') {
      console.info(
        `[AUDIT] KNOWN_PRODUCTION_PROJECT_REF not configured. Enforcing strict positive whitelist on '${APPROVED_DEV_PROJECT_REF}'.`,
      );
    }
  }

  // 3. Development Project Reference Check
  const devProjectRef = (params.devProjectRef ?? process.env.SUPABASE_DEV_PROJECT_REF)?.trim();
  if (!devProjectRef) {
    throw new DevelopmentTargetSafetyError(
      'MISSING_DEV_PROJECT_REF',
      'SUPABASE_DEV_PROJECT_REF must be explicitly defined and non-empty.',
    );
  }

  // 4. Positive Whitelist Verification: Authoritative restriction
  // Only the verified Development project ('yznwzcouhqgnovwqcgla') is permitted.
  if (devProjectRef !== APPROVED_DEV_PROJECT_REF) {
    throw new DevelopmentTargetSafetyError(
      'UNKNOWN_DEV_PROJECT_REF',
      `Target project reference '${devProjectRef}' is not approved. Only the verified Development project ('${APPROVED_DEV_PROJECT_REF}') is permitted.`,
    );
  }

  // 5. Production Reference Collision & Rejection Check (when configured)
  if (productionRefToReject) {
    if (devProjectRef === productionRefToReject) {
      throw new DevelopmentTargetSafetyError(
        'PRODUCTION_TARGET_REJECTED',
        `Critical safety violation: Detected Production project reference ('${productionRefToReject}'). Local development cannot connect to Production.`,
      );
    }
  }

  // 6. Supabase URL Verification (mandatory in Vercel Preview Demo; validated whenever provided)
  const supabaseUrl = (params.supabaseUrl ?? process.env.SUPABASE_URL)?.trim();
  if (deploymentClassification === 'vercel_preview_demo' && !supabaseUrl) {
    throw new DevelopmentTargetSafetyError(
      'MISSING_SUPABASE_URL',
      'SUPABASE_URL is required in Vercel Preview Demo deployments to verify target project consistency.',
    );
  }
  if (supabaseUrl) {
    if (productionRefToReject && supabaseUrl.includes(productionRefToReject)) {
      throw new DevelopmentTargetSafetyError(
        'PRODUCTION_TARGET_REJECTED',
        `Critical safety violation: Supabase URL contains Production project reference ('${productionRefToReject}').`,
      );
    }

    try {
      const parsedSupabaseUrl = new URL(supabaseUrl);
      if (parsedSupabaseUrl.hostname !== `${devProjectRef}.supabase.co`) {
        throw new DevelopmentTargetSafetyError(
          'SUPABASE_URL_MISMATCH',
          `Supabase URL hostname ('${parsedSupabaseUrl.hostname}') does not match approved '${devProjectRef}.supabase.co'.`,
        );
      }
    } catch (err: any) {
      if (err instanceof DevelopmentTargetSafetyError) throw err;
      throw new DevelopmentTargetSafetyError(
        'MALFORMED_SUPABASE_URL',
        'Supabase URL is not a valid absolute URL.',
      );
    }
  }

  // 7. Database Connection URL Verification
  const connectionUrl = (params.connectionUrl ?? process.env.DATABASE_URL)?.trim();
  if (!connectionUrl) {
    throw new DevelopmentTargetSafetyError(
      'MISSING_CONNECTION_URL',
      `Database connection URL is required for entryPoint '${entryPoint}'.`,
    );
  }

  if (productionRefToReject && connectionUrl.includes(productionRefToReject)) {
    throw new DevelopmentTargetSafetyError(
      'PRODUCTION_TARGET_REJECTED',
      `Critical safety violation: Connection URL contains Production project reference ('${productionRefToReject}').`,
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(connectionUrl);
  } catch {
    throw new DevelopmentTargetSafetyError(
      'MALFORMED_CONNECTION_URL',
      'Database connection URL cannot be parsed.',
    );
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new DevelopmentTargetSafetyError(
      'INVALID_PROTOCOL',
      `Database connection URL protocol must be 'postgresql:' or 'postgres:'. Received: '${parsed.protocol}'.`,
    );
  }

  const host = parsed.hostname;
  const port = parsed.port ? parseInt(parsed.port, 10) : 5432;
  const rawUsername = decodeURIComponent(parsed.username || '');
  const databaseName = parsed.pathname.replace(/^\//, '');
  const isSslExplicit = parsed.searchParams.get('sslmode') === 'require' || process.env.DATABASE_SSL === 'true';

  // 5. Hostname & Connection Mode Resolution
  const isLocalhost = host === 'localhost' || host === '127.0.0.1' || host === '::1';

  if (isLocalhost) {
    if (!allowLocalhost) {
      throw new DevelopmentTargetSafetyError(
        'LOCALHOST_DISALLOWED',
        'Localhost database target is only permitted when allowLocalhost is explicitly configured.',
      );
    }

    return {
      entryPoint,
      devProjectRef,
      deploymentClassification,
      connectionMode: 'localhost',
      host,
      port,
      database: databaseName,
      role: rawUsername,
      sslRequired: false,
    };
  }

  // Remote hosted Supabase checks
  if (!isSslExplicit) {
    throw new DevelopmentTargetSafetyError(
      'SSL_REQUIRED',
      'Remote hosted Supabase connections must specify sslmode=require (or DATABASE_SSL=true).',
    );
  }

  if (databaseName !== 'postgres') {
    throw new DevelopmentTargetSafetyError(
      'INVALID_DATABASE_NAME',
      `Hosted Supabase database name must be 'postgres'. Received: '${databaseName}'.`,
    );
  }

  // Identify connection mode (Session Pooler ONLY for hosted Supabase Development)
  const isDirectConnection = host === `db.${devProjectRef}.supabase.co`;
  const isPoolerConnection = host.endsWith('.pooler.supabase.com');

  if (isDirectConnection) {
    throw new DevelopmentTargetSafetyError(
      'DIRECT_CONNECTION_REJECTED',
      `Direct database hostname ('${host}') is not permitted for hosted Development. Use the Supabase shared Session Pooler ('*.pooler.supabase.com:5432').`,
    );
  }

  if (!isPoolerConnection) {
    throw new DevelopmentTargetSafetyError(
      'UNKNOWN_TARGET_HOST',
      `Target host ('${host}') is not a Supabase shared Session Pooler hostname ending in '.pooler.supabase.com'.`,
    );
  }

  // Shared Session Pooler Mode
  if (isPoolerConnection) {
    if (port === 6543) {
      throw new DevelopmentTargetSafetyError(
        'TRANSACTION_POOLER_REJECTED',
        'Transaction Pooler (port 6543) is not permitted. Use Session Pooler (port 5432).',
      );
    }

    if (port !== 5432) {
      throw new DevelopmentTargetSafetyError(
        'INVALID_POOLER_PORT',
        `Session Pooler must use port 5432. Received: ${port}.`,
      );
    }

    // On Supavisor session pooler, username must be '<role>.<devProjectRef>'
    const expectedRuntimeUsername = `asso_app_user.${devProjectRef}`;
    const expectedAdminUsername = `postgres.${devProjectRef}`;

    if (entryPoint === 'runtime') {
      if (rawUsername.startsWith('postgres')) {
        throw new DevelopmentTargetSafetyError(
          'INVALID_RUNTIME_ROLE',
          `Fastify API runtime cannot use administrative user '${rawUsername}'. Must use '${expectedRuntimeUsername}'.`,
        );
      }

      if (rawUsername !== expectedRuntimeUsername) {
        throw new DevelopmentTargetSafetyError(
          'INVALID_POOLER_USERNAME',
          `Session pooler runtime username must be formatted as '${expectedRuntimeUsername}'. Received: '${rawUsername}'.`,
        );
      }
    } else {
      // migration or seed
      if (rawUsername !== expectedAdminUsername) {
        throw new DevelopmentTargetSafetyError(
          'INVALID_POOLER_USERNAME',
          `Session pooler administrative username must be formatted as '${expectedAdminUsername}'. Received: '${rawUsername}'.`,
        );
      }
    }

    return {
      entryPoint,
      devProjectRef,
      deploymentClassification,
      connectionMode: 'session_pooler',
      host,
      port,
      database: databaseName,
      role: rawUsername,
      sslRequired: true,
    };
  }

  throw new DevelopmentTargetSafetyError('UNKNOWN_ERROR', 'Unexpected validation state.');
}

/**
 * Cross-checks that all defined environment URLs point to the approved project reference.
 * Prevents split-brain environments where APP_DATABASE_URL, MIGRATION_DATABASE_URL,
 * SEED_DATABASE_URL, and SUPABASE_URL point to different projects.
 */
export function validateEnvironmentProjectConsistency(env: Record<string, string | undefined>): void {
  const devProjectRef = env.SUPABASE_DEV_PROJECT_REF?.trim();
  if (!devProjectRef) {
    throw new DevelopmentTargetSafetyError(
      'MISSING_DEV_PROJECT_REF',
      'SUPABASE_DEV_PROJECT_REF must be explicitly defined for environment project consistency validation.',
    );
  }

  const urlKeys: Array<{ key: string; entryPoint: TargetEntryPoint }> = [
    { key: 'APP_DATABASE_URL', entryPoint: 'runtime' },
    { key: 'MIGRATION_DATABASE_URL', entryPoint: 'migration' },
    { key: 'DIRECT_URL', entryPoint: 'migration' },
    { key: 'DATABASE_URL', entryPoint: 'migration' },
    { key: 'SEED_DATABASE_URL', entryPoint: 'seed' },
  ];

  for (const { key, entryPoint } of urlKeys) {
    const rawUrl = env[key]?.trim();
    if (rawUrl) {
      const knownProdRef = env.KNOWN_PRODUCTION_PROJECT_REF || env.PRODUCTION_PROJECT_REF;
      validateDevelopmentDatabaseTarget({
        entryPoint,
        connectionUrl: rawUrl,
        ...(env.SUPABASE_URL !== undefined ? { supabaseUrl: env.SUPABASE_URL } : {}),
        nodeEnv: env.NODE_ENV || 'development',
        ...(env.VERCEL !== undefined ? { vercelMarker: env.VERCEL } : {}),
        ...(env.VERCEL_ENV !== undefined ? { vercelEnv: env.VERCEL_ENV } : {}),
        ...(env.ASSO_DEPLOY_ENV !== undefined ? { deployEnv: env.ASSO_DEPLOY_ENV } : {}),
        devProjectRef,
        allowLocalhost: false,
        ...(knownProdRef !== undefined ? { knownProductionProjectRef: knownProdRef } : {}),
      });
    }
  }
}


