/**
 * scripts/dev-server-pglite.ts
 *
 * Localhost In-Memory / PGlite Development API Server for ASSO QR Order.
 * Authority: PO-DIR-ASSO-WORKSTREAM-1A-IMPLEMENTATION-01 Section 3.2
 * Acceptance Strategy: Manual Localhost Browser Testing
 *
 * Capabilities:
 * 1. Boots an isolated PGlite database instance (PostgreSQL engine in WASM/Node).
 * 2. Executes migrations 0000_clammy_sway.sql through 0024_kitchen_fulfillment_foundation.sql in strict chronological order.
 * 3. Seeds deterministic demo data (The Grand Bistro, 2 outlets, 3 stations, 5 staff accounts, menus, overrides, cash drawer).
 * 4. Configures Fastify with database transaction decorators and CORS headers.
 * 5. Provides mock token authentication resolving valid StaffPrincipal for seamless localhost browser interaction.
 * 6. Starts on http://127.0.0.1:3001.
 */

import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { buildServer } from '../services/api/src/server.ts';
import {
  seedDemoData,
  DEMO_TENANT_ID,
  OUTLET_FLAGSHIP_ID,
  OUTLET_EXPRESS_ID,
  STAFF_ALICE_ID,
  STAFF_BOB_ID,
  STAFF_CHARLIE_ID,
  STAFF_DAVID_ID,
  STAFF_EMMA_ID,
} from './seed-localhost-demo.ts';

if (process.env.NODE_ENV === 'production') {
  throw new Error('SAFETY VIOLATION: dev-server-pglite cannot run in production mode!');
}

const PORT = parseInt(process.env.PORT || '3001', 10);
// Bound strictly to loopback interface 127.0.0.1 (never 0.0.0.0 or external network)
const HOST = '127.0.0.1';

async function bootstrapDatabase() {
  console.log('📦 Initializing isolated PGlite PostgreSQL database...');
  const db = new PGlite();

  // Create restricted application runtime role (non-superuser, no bypassrls)
  await db.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'asso_app_user') THEN
        CREATE ROLE asso_app_user WITH
          NOSUPERUSER
          NOCREATEDB
          NOCREATEROLE
          NOREPLICATION
          NOBYPASSRLS;
      END IF;
    END $$;
  `);

  console.log('⚡ Applying migrations 0000 through 0024 in sequence...');
  const migrationsDir = path.resolve('packages/db/migrations');
  const migrationFiles = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  for (const file of migrationFiles) {
    const fullPath = path.join(migrationsDir, file);
    const content = fs.readFileSync(fullPath, 'utf8');
    const statements = content
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    for (const stmt of statements) {
      try {
        await db.query(stmt);
      } catch (err: any) {
        console.error(`❌ Migration failed on ${file}: ${err.message}`);
        throw err;
      }
    }
  }
  console.log(`✅ Applied ${migrationFiles.length} database migrations cleanly.`);

  console.log('🌱 Seeding deterministic demo fixtures for "The Grand Bistro"...');
  await seedDemoData(db);

  return db;
}

async function startDevServer() {
  const pgliteDb = await bootstrapDatabase();
  const drizzleDb = drizzle(pgliteDb);

  console.log('🚀 Building Fastify API application...');
  const server = await buildServer({
    databaseOptions: { db: drizzleDb },
  });

  // Attach CORS and Localhost Development Authentication Hook
  server.addHook('onRequest', async (request, reply) => {
    // 1. CORS Headers
    reply.header('Access-Control-Allow-Origin', '*');
    reply.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    reply.header(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, x-device-token, x-operator-pin, x-staff-user-id, x-outlet-id, idempotency-key'
    );

    if (request.method === 'OPTIONS') {
      reply.status(204).send();
      return;
    }

    // 2. Development Mock Staff Authentication for /staff/v1 routes
    if (request.url.startsWith('/staff/v1')) {
      // Determine staff user from header or default to Alice (Manager/Owner)
      const requestedStaffUserId =
        (request.headers['x-staff-user-id'] as string) || STAFF_ALICE_ID;

      let role = 'RestaurantManager';
      if (requestedStaffUserId === STAFF_BOB_ID) role = 'ShiftSupervisor';
      else if (requestedStaffUserId === STAFF_CHARLIE_ID) role = 'Cashier';
      else if (requestedStaffUserId === STAFF_DAVID_ID) role = 'KitchenExpediter';
      else if (requestedStaffUserId === STAFF_EMMA_ID) role = 'KitchenStationOperator';
      else if (requestedStaffUserId === STAFF_ALICE_ID) role = 'BusinessOwner';

      request.staffPrincipal = {
        staffUserId: requestedStaffUserId,
        tenantId: DEMO_TENANT_ID,
        outletIds: [OUTLET_FLAGSHIP_ID, OUTLET_EXPRESS_ID],
        roles: role === 'BusinessOwner' ? ['BusinessOwner', 'RestaurantManager'] : [role],
        role: role as any,
        permissions: [
          'settings:read',
          'settings:write',
          'menu:read',
          'menu:write',
          'menu:price_override',
          'staff:read',
          'staff:write',
          'roles:read',
          'roles:write',
          'approvals:read',
          'approvals:write',
          'approvals:execute',
          'orders:read',
          'orders:accept',
          'orders:reject',
          'orders:cancel',
          'drawers:open',
          'drawers:close',
          'drawers:movement',
          'reports:read',
          'bills:read',
          'bills:settle',
          'bills:void',
          'bills:writeoff',
          'dayclose:read',
          'dayclose:execute',
        ],
        assignedOutletIds: [OUTLET_FLAGSHIP_ID, OUTLET_EXPRESS_ID],
        token: 'mock-staff-token',
        authMethod: 'session_token',
      };
    }
  });

  try {
    await server.listen({ port: PORT, host: HOST });
    console.log(`
================================================================================
  ASSO QR Order — Localhost Development Server Online
================================================================================
  Fastify API:   http://${HOST}:${PORT}
  API Docs:      http://${HOST}:${PORT}/health

  Next.js UI:    http://localhost:3000
  Run UI:        pnpm --filter web dev

  Demo Tenant:   The Grand Bistro (${DEMO_TENANT_ID})
  Outlets:
    1. Downtown Flagship  (#01): ${OUTLET_FLAGSHIP_ID} (Expediter Controlled)
    2. Uptown Express     (#02): ${OUTLET_EXPRESS_ID} (Station Direct)

  Staff Accounts & Operator PINs (Argon2id):
    - Alice Johnson   (Owner / Manager):  PIN 1234  [ID: ${STAFF_ALICE_ID}]
    - Bob Supervisor  (Shift Supervisor): PIN 2345  [ID: ${STAFF_BOB_ID}]
    - Charlie Cashier (Cashier):          PIN 3456  [ID: ${STAFF_CHARLIE_ID}]
    - David Expediter (Expediter):        PIN 4567  [ID: ${STAFF_DAVID_ID}]
    - Emma Station    (Station Operator): PIN 5678  [ID: ${STAFF_EMMA_ID}]

  Press Ctrl+C to terminate the local development server.
================================================================================
`);
  } catch (err) {
    console.error('Failed to start dev server:', err);
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startDevServer();
}

export { startDevServer, bootstrapDatabase };

