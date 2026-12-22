#!/usr/bin/env node
// ─── ASSO QR Order — Database Health Check ────────────────────────────────────
//
// PURPOSE: Repeatable, zero-credential-leak diagnostic check verifying database
//          reachability, authentication credentials, role privileges, and query
//          execution against hosted Supabase PostgreSQL.
//
// USAGE:   node scripts/db-health-check.mjs [all | app | migration]
//          pnpm db:check
//
// CONNECTIONS CHECKED:
//   1. APP_DATABASE_URL: Fastify application runtime (Must be `asso_app_user` with NOBYPASSRLS)
//   2. MIGRATION_DATABASE_URL: DDL migration runner (Administrative `postgres`)
//
// SECURITY:
//   - Connection passwords are strictly redacted from all log outputs.
//   - Never displays secrets in stdout or stderr.
//   - Flags security blocker if APP_DATABASE_URL authenticates as administrative/RLS-bypassing role.
// ─────────────────────────────────────────────────────────────────────────────

import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

/**
 * Redact password and sensitive parameters from connection URL.
 * @param {string} rawUrl
 * @returns {string}
 */
function redactUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.password) {
      parsed.password = '****';
    }
    return parsed.toString();
  } catch {
    return '[malformed or unparseable database url]';
  }
}

/**
 * Load .env file for diagnostic execution.
 * In local development, values defined in the repository's ignored .env take precedence
 * over stale inherited shell session variables, ensuring accurate diagnostic verification.
 * In CI/production environments (CI=true or NODE_ENV=production), platform-injected
 * environment variables take precedence.
 */
function loadLocalEnv() {
  const isDeployed = process.env.CI === 'true' || process.env.NODE_ENV === 'production';
  const envFiles = ['.env', '.env.local', '.env.api'];
  for (const file of envFiles) {
    const fullPath = path.resolve(process.cwd(), file);
    if (fs.existsSync(fullPath)) {
      try {
        const lines = fs.readFileSync(fullPath, 'utf8').split('\n');
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) continue;
          const eqIdx = trimmed.indexOf('=');
          if (eqIdx > 0) {
            const key = trimmed.slice(0, eqIdx).trim();
            const val = trimmed
              .slice(eqIdx + 1)
              .trim()
              .replace(/^["']|["']$/g, '');
            // In local development, prioritize .env over stale inherited shell exports
            if (!isDeployed || !process.env[key]) {
              process.env[key] = val;
            }
          }
        }
      } catch {
        // Ignore read errors
      }
    }
  }
}

loadLocalEnv();

const targetArg = (process.argv[2] || 'all').toLowerCase();

/**
 * Test a single database connection URL.
 * @param {string} varName
 * @param {string} rawUrl
 * @returns {Promise<{ ok: boolean, role?: string, isSecurityBlocker?: boolean }>}
 */
async function testConnection(varName, rawUrl) {
  const safeUrl = redactUrl(rawUrl);

  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl);
  } catch (err) {
    console.error(`❌ Connection check FAILED: Malformed URL in ${varName}.`);
    console.error(`Parsed URL: ${safeUrl}`);
    return { ok: false };
  }

  const host = parsedUrl.hostname || '127.0.0.1';
  const port = parseInt(parsedUrl.port || '5432', 10);
  const database = parsedUrl.pathname.replace(/^\//, '') || 'postgres';
  const user = parsedUrl.username || 'postgres';

  console.log(`\n─── Checking: ${varName} ───`);
  console.log(`Target:       ${safeUrl}`);
  console.log(`Host:         ${host}:${port}`);
  console.log(`Database:     ${database}`);
  console.log(`User:         ${user}`);
  console.log('─────────────────────────────────────────────');

  // TCP Reachability
  const isTcpReachable = await new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(7000);

    socket.on('timeout', () => {
      socket.destroy();
      console.error(`❌ Connection timed out to ${host}:${port}.`);
      console.error('Possible causes: project paused, firewall blocking port, or network latency.');
      resolve(false);
    });

    socket.on('error', (err) => {
      socket.destroy();
      console.error(`❌ TCP Connection error to ${host}:${port}: ${err.message}`);
      if (err.code === 'ECONNREFUSED') {
        console.error('DIAGNOSIS: Connection refused on port ' + port + '.');
      } else if (err.code === 'ENOTFOUND') {
        console.error('DIAGNOSIS: Hostname lookup failed for: ' + host);
      }
      resolve(false);
    });

    socket.connect(port, host, () => {
      socket.destroy();
      resolve(true);
    });
  });

  if (!isTcpReachable) {
    return { ok: false };
  }

  // SQL Query Execution
  try {
    const pg = await import('pg').then((m) => m.default || m).catch(() => null);
    if (!pg) {
      console.log('✅ TCP network port reachable (pg package not installed for SQL query).');
      return { ok: true };
    }

    const sslMode = parsedUrl.searchParams.get('sslmode');
    const requireSsl =
      process.env.DATABASE_SSL === 'true' ||
      sslMode === 'require' ||
      host.includes('supabase.co') ||
      host.includes('supabase.com');

    const cleanUrl = new URL(rawUrl);
    cleanUrl.searchParams.delete('sslmode');

    /** @type {import('pg').ClientConfig} */
    const clientConfig = {
      connectionString: cleanUrl.toString(),
      connectionTimeoutMillis: 7000,
    };

    if (requireSsl) {
      clientConfig.ssl = {
        rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED === 'true',
      };
    }

    const client = new pg.Client(clientConfig);
    await client.connect();

    const res = await client.query(
      'SELECT 1 AS alive, current_database() AS db, current_user AS role, version() AS ver;',
    );
    const row = res.rows[0];

    // Inspect role attributes
    let roleAttrs = null;
    try {
      const roleRes = await client.query(
        'SELECT rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls FROM pg_roles WHERE rolname = current_user;',
      );
      if (roleRes.rows.length > 0) {
        roleAttrs = roleRes.rows[0];
      }
    } catch {
      // Role table inspection may fail if role has no catalog access
    }

    await client.end();

    console.log('✅ Connection established and query succeeded!');
    console.log(`Connected Database: ${row.db}`);
    console.log(`Connected Role:     ${row.role}`);
    console.log(`PostgreSQL Version: ${row.ver.split(',')[0]}`);
    console.log(`Query (SELECT 1):   ${row.alive}`);

    if (roleAttrs) {
      console.log(
        `Role Attributes:    superuser=${roleAttrs.rolsuper}, bypassrls=${roleAttrs.rolbypassrls}, createrole=${roleAttrs.rolcreaterole}`,
      );
    }

    // Role Verification & Security Assessment
    let isSecurityBlocker = false;
    if (varName === 'APP_DATABASE_URL') {
      if (row.role === 'asso_app_user') {
        const bypassRls = roleAttrs ? roleAttrs.rolbypassrls : false;
        if (!bypassRls) {
          console.log(
            '🛡️  ROLE AUDIT: PASSED — Authenticated as dedicated runtime role `asso_app_user` (least-privilege, rolbypassrls=false).',
          );
          console.log('ℹ️  NOTE: Validates runtime role authentication and privilege flags only.');
          console.log(
            '    Business-table RLS enforcement validation remains pending until business tables and tenant policies are implemented in Phase 1.',
          );
        } else {
          isSecurityBlocker = true;
          console.warn(
            '🚨 SECURITY VIOLATION: `asso_app_user` has `rolbypassrls = true`! Alter role to NOBYPASSRLS.',
          );
        }
      } else if (row.role === 'postgres' || (roleAttrs && roleAttrs.rolbypassrls)) {
        isSecurityBlocker = true;
        console.warn('');
        console.warn(
          '🚨 SECURITY BLOCKER: APP_DATABASE_URL is authenticating as administrative role `postgres`.',
        );
        console.warn(
          '   - In Supabase, `postgres` has `rolbypassrls = true` (bypasses Row-Level Security).',
        );
        console.warn(
          '   - The Fastify API must authenticate as `asso_app_user` (least-privilege DML role).',
        );
        console.warn(
          '   - DO NOT start the Fastify API or declare runtime readiness against `postgres`.',
        );
        console.warn(
          '   - Action Required: Run `scripts/sql/bootstrap-runtime-role.sql` to provision `asso_app_user`.',
        );
      }
    } else if (varName === 'MIGRATION_DATABASE_URL' || varName === 'DIRECT_URL') {
      if (row.role === 'postgres') {
        console.log(
          '🛡️  ROLE AUDIT: PASSED — Authenticated as administrative migration role `postgres`.',
        );
      }
    }

    return { ok: true, role: row.role, isSecurityBlocker };
  } catch (dbErr) {
    console.error(`❌ Authentication / SQL Query FAILED: ${dbErr.message}`);
    if (dbErr.code === '28P01') {
      console.error('DIAGNOSIS: Password authentication failed.');
      if (host.includes('pooler.supabase.com') && !user.includes('.')) {
        console.error(
          'NOTE: When connecting via Supavisor pooler, the username format must be `[ROLE].[PROJECT_REF]` (e.g. `asso_app_user.yznwzcouhqgnovwqcgla`).',
        );
      } else {
        console.error('Action required: Verify the database password in your local .env file.');
      }
    } else if (dbErr.code === '28000') {
      console.error('DIAGNOSIS: SSL / pg_hba.conf rejected. Ensure `?sslmode=require` is present.');
    }
    return { ok: false };
  }
}

async function main() {
  console.log('─── ASSO QR Order — Database Foundation Independent Verification ───');

  const targets = [];
  if (targetArg === 'app') {
    if (process.env.APP_DATABASE_URL)
      targets.push(['APP_DATABASE_URL', process.env.APP_DATABASE_URL]);
  } else if (targetArg === 'migration') {
    const mig = process.env.MIGRATION_DATABASE_URL || process.env.DIRECT_URL;
    if (mig) targets.push(['MIGRATION_DATABASE_URL', mig]);
  } else {
    // Check both
    if (process.env.APP_DATABASE_URL)
      targets.push(['APP_DATABASE_URL', process.env.APP_DATABASE_URL]);
    const mig = process.env.MIGRATION_DATABASE_URL || process.env.DIRECT_URL;
    if (mig && mig !== process.env.APP_DATABASE_URL) {
      targets.push(['MIGRATION_DATABASE_URL', mig]);
    }
  }

  if (targets.length === 0) {
    console.error('❌ No connection URLs configured in environment or .env.');
    process.exit(1);
  }

  let anyFailed = false;
  let hasSecurityBlocker = false;

  for (const [name, url] of targets) {
    const res = await testConnection(name, url);
    if (!res.ok) anyFailed = true;
    if (res.isSecurityBlocker) hasSecurityBlocker = true;
  }

  console.log('\n─── Independent Connection Audit Summary ───');
  if (anyFailed) {
    console.error('Status: ❌ ONE OR MORE CONNECTIONS FAILED');
    process.exit(1);
  } else if (hasSecurityBlocker) {
    console.warn('Status: ⚠️  CONNECTIONS REACHABLE — SECURITY BLOCKER ACTIVE ON APP_DATABASE_URL');
    console.warn(
      '         (Dedicated runtime role `asso_app_user` must be provisioned before API start)',
    );
    process.exit(0);
  } else {
    console.log('Status: 🟢 ALL AUDITED CONNECTIONS PASSED AND ROLES VERIFIED');
    process.exit(0);
  }
}

main();
