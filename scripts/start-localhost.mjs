#!/usr/bin/env node
/**
 * scripts/start-localhost.mjs
 *
 * ASSO QR ORDER — Unified Localhost Deployment & Development Runner
 *
 * Orchestrates the full local application stack:
 * 1. Automatically detects the active local LAN IPv4 interface (e.g. 192.168.0.x).
 * 2. Starts the backend API server (Dev Mock API on 127.0.0.1:4010 or Fastify PGlite on 127.0.0.1:3001).
 * 3. Awaits health check confirmation before starting the frontend.
 * 4. Starts the Next.js web application on 0.0.0.0:3000 (accessible via localhost and mobile LAN).
 * 5. Displays clear endpoints and direct demo URLs.
 * 6. Handles process lifecycle and clean teardown on SIGINT/SIGTERM.
 */

import { spawn } from 'node:child_process';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

// ── 1. Argument Parsing ─────────────────────────────────────────────────────
const args = process.argv.slice(2);
const isProd = args.includes('--prod');
const usePglite = args.includes('--pglite');

function getArgValue(flag, defaultValue) {
  const index = args.indexOf(flag);
  if (index !== -1 && args[index + 1]) {
    return args[index + 1];
  }
  return defaultValue;
}

const webPort = parseInt(process.env.PORT || getArgValue('--port', '3000'), 10);
const defaultApiPort = usePglite ? 3001 : 4010;
const apiPort = parseInt(process.env.API_PORT || getArgValue('--api-port', String(defaultApiPort)), 10);

// ── 2. Local LAN IPv4 Detection ─────────────────────────────────────────────
function detectLanIp() {
  const ifaces = os.networkInterfaces();
  // Prioritize Wi-Fi and Ethernet interfaces
  for (const name of Object.keys(ifaces)) {
    for (const net of ifaces[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        // Skip link-local addresses
        if (!net.address.startsWith('169.254.')) {
          return net.address;
        }
      }
    }
  }
  return '127.0.0.1';
}

const lanIp = detectLanIp();

// ── 3. Health Check Poller ──────────────────────────────────────────────────
async function waitForHealth(port, maxAttempts = 50, intervalMs = 200) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const isReady = await new Promise((resolve) => {
      const req = http.get(
        {
          host: '127.0.0.1',
          port,
          path: '/health',
          timeout: 1000,
        },
        (res) => {
          resolve(res.statusCode === 200);
        }
      );
      req.on('error', () => resolve(false));
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
    });

    if (isReady) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}

// ── 4. Process Management ───────────────────────────────────────────────────
let backendProc = null;
let webProc = null;
let isShuttingDown = false;

function cleanExit(code = 0) {
  if (isShuttingDown) return;
  isShuttingDown = true;

  console.log('\n🛑 Shutting down ASSO QR ORDER localhost stack...');

  const killProcess = (proc, name) => {
    if (proc && !proc.killed) {
      try {
        proc.kill('SIGTERM');
      } catch (e) {
        // ignore
      }
    }
  };

  killProcess(webProc, 'Web');
  killProcess(backendProc, 'Backend');

  // Hard kill fallback after 3 seconds
  setTimeout(() => {
    if (webProc && !webProc.killed) {
      try { proc.kill('SIGKILL'); } catch (e) {}
    }
    if (backendProc && !backendProc.killed) {
      try { backendProc.kill('SIGKILL'); } catch (e) {}
    }
    process.exit(code);
  }, 3000).unref();

  process.exit(code);
}

process.on('SIGINT', () => cleanExit(0));
process.on('SIGTERM', () => cleanExit(0));
process.on('exit', () => cleanExit(0));

// ── 5. Main Execution Flow ──────────────────────────────────────────────────
async function main() {
  console.log('='.repeat(80));
  console.log('  ASSO QR ORDER — Localhost Deployment Initializing');
  console.log('='.repeat(80));
  console.log(`  Mode:           ${isProd ? 'Production' : 'Development'}`);
  console.log(`  Backend Engine: ${usePglite ? 'Fastify + PGlite DB (Port ' + apiPort + ')' : 'Dev Mock API (Port ' + apiPort + ')'}`);
  console.log(`  Web Server:     Port ${webPort} (Listening on 0.0.0.0)`);
  console.log(`  LAN IP:         ${lanIp}`);
  console.log('='.repeat(80));

  // Step 1: Start Backend Process
  const backendScript = usePglite ? 'scripts/dev-server.mjs' : 'scripts/dev-mock-server.mjs';
  const backendEnv = {
    ...process.env,
    PORT: String(apiPort),
    MOCK_PORT: String(apiPort),
    ASSO_MOCK_MODE: usePglite ? 'false' : 'true',
    CUSTOMER_WEB_BASE_URL: `http://${lanIp}:${webPort}`,
    NODE_ENV: isProd ? 'production' : 'development',
  };

  // If mock mode, validate ASSO_MOCK_MODE is true and NODE_ENV is development
  if (!usePglite) {
    backendEnv.NODE_ENV = 'development';
    backendEnv.ASSO_MOCK_MODE = 'true';
  }

  console.log(`\n⏳ [1/3] Starting backend service (${backendScript})...`);
  backendProc = spawn('node', [path.join(rootDir, backendScript)], {
    env: backendEnv,
    cwd: rootDir,
    stdio: ['inherit', 'pipe', 'pipe'],
  });

  backendProc.stdout.on('data', (chunk) => {
    const text = chunk.toString();
    // Filter noise if desired or stream with [api] prefix
    for (const line of text.split('\n')) {
      if (line.trim()) console.log(`\x1b[34m[api]\x1b[0m ${line}`);
    }
  });

  backendProc.stderr.on('data', (chunk) => {
    const text = chunk.toString();
    for (const line of text.split('\n')) {
      if (line.trim()) console.error(`\x1b[31m[api-err]\x1b[0m ${line}`);
    }
  });

  backendProc.on('exit', (code) => {
    if (!isShuttingDown) {
      console.error(`❌ Backend process exited unexpectedly with code ${code}`);
      cleanExit(code || 1);
    }
  });

  // Step 2: Await Backend Health Check
  console.log(`⏳ [2/3] Waiting for backend health check on http://127.0.0.1:${apiPort}/health...`);
  const healthy = await waitForHealth(apiPort);
  if (!healthy) {
    console.error(`❌ Backend failed to become healthy within timeout.`);
    cleanExit(1);
    return;
  }
  console.log(`✅ Backend is healthy on port ${apiPort}.`);

  // Step 3: Start Web Frontend
  console.log(`⏳ [3/3] Starting Next.js frontend on port ${webPort}...`);
  const webEnv = {
    ...process.env,
    PORT: String(webPort),
    NEXT_PUBLIC_MOCK_API: usePglite ? 'false' : 'true',
    NEXT_PUBLIC_API_URL: `http://127.0.0.1:${apiPort}`,
    NEXT_PUBLIC_API_BASE_URL: `http://127.0.0.1:${apiPort}`,
    INTERNAL_API_URL: `http://127.0.0.1:${apiPort}`,
    NEXT_PUBLIC_WEB_URL: `http://${lanIp}:${webPort}`,
    CUSTOMER_WEB_BASE_URL: `http://${lanIp}:${webPort}`,
  };

  const webCommand = 'pnpm';
  const webArgs = isProd
    ? ['--filter', 'web', 'start']
    : ['--filter', 'web', 'dev'];

  webProc = spawn(webCommand, webArgs, {
    env: webEnv,
    cwd: rootDir,
    stdio: ['inherit', 'pipe', 'pipe'],
  });

  webProc.stdout.on('data', (chunk) => {
    const text = chunk.toString();
    for (const line of text.split('\n')) {
      if (line.trim()) console.log(`\x1b[32m[web]\x1b[0m ${line}`);
    }
  });

  webProc.stderr.on('data', (chunk) => {
    const text = chunk.toString();
    for (const line of text.split('\n')) {
      if (line.trim()) console.error(`\x1b[31m[web-err]\x1b[0m ${line}`);
    }
  });

  webProc.on('exit', (code) => {
    if (!isShuttingDown) {
      console.error(`❌ Web process exited unexpectedly with code ${code}`);
      cleanExit(code || 1);
    }
  });

  // Wait briefly for Next.js to bind
  await new Promise((r) => setTimeout(r, 2000));

  console.log('\n' + '='.repeat(80));
  console.log('  🎉 ASSO QR ORDER — Localhost Deployment Online');
  console.log('='.repeat(80));
  console.log(`  🖥️  Desktop Web:       http://localhost:${webPort}`);
  console.log(`  📱 Mobile LAN Web:    http://${lanIp}:${webPort}`);
  console.log(`  📋 Admin Tables:      http://localhost:${webPort}/admin/tables`);
  console.log(`  🍽️  Table 16 Demo QR:  http://localhost:${webPort}/customer/0ba4bcf64c147a5b9e3426127c1932a4`);
  console.log(`  🔒 Backend API:       http://127.0.0.1:${apiPort} (Loopback only)`);
  console.log(`  🩺 API Health:        http://127.0.0.1:${apiPort}/health`);
  console.log('='.repeat(80));
  console.log('  Press Ctrl+C to terminate the localhost stack.\n');
}

main().catch((err) => {
  console.error('Fatal deployment error:', err);
  cleanExit(1);
});
