/**
 * scripts/seed-dev-supabase.ts
 *
 * Dedicated Hosted Supabase Development Seeder for ASSO QR Order.
 * Authority: PO-DIR-ASSO-DEVELOPMENT-ENABLEMENT-SOURCE-ONLY-01 Section 8
 *
 * Capabilities:
 * 1. Enforces fail-closed Development Target Safety Guard before connecting.
 * 2. Requires distinct privileged SEED_DATABASE_URL (administrative role 'postgres').
 * 3. Enforces Option B positive whitelist via APPROVED_DEV_PROJECT_REF (and rejects KNOWN_PRODUCTION_PROJECT_REF when configured).
 * 4. Populates deterministic synthetic demo fixtures (1 tenant, 2 outlets, 3 stations, 5 staff accounts, 8 menu dishes).
 * 5. 100% idempotent via ON CONFLICT clauses.
 * 6. Zero external gateway, SMS, or notification activation.
 *
 * NOTE: This process requires administrative credentials ('postgres') because root tenant
 * bootstrapping must create the tenant entity before a tenant context can exist in RLS.
 */

import { pathToFileURL } from 'node:url';
import { Client } from 'pg';
import { validateDevelopmentDatabaseTarget } from '../packages/db/src/infra/development-guard.ts';
import {
  hashPin,
  DEMO_TENANT_ID,
  OUTLET_FLAGSHIP_ID,
  OUTLET_EXPRESS_ID,
  STATION_TANDOOR_ID,
  STATION_CURRY_ID,
  STATION_EXPEDITER_ID,
  STAFF_ALICE_ID,
  STAFF_BOB_ID,
  STAFF_CHARLIE_ID,
  STAFF_DAVID_ID,
  STAFF_EMMA_ID,
} from './seed-localhost-demo.ts';

export interface SeedQueryClient {
  query(sql: string): Promise<unknown>;
}

export interface SeedDbClient extends SeedQueryClient {
  connect(): Promise<unknown>;
  end(): Promise<unknown>;
}

export interface RunDevSupabaseSeedOptions {
  clientFactory?: (config: {
    connectionString: string;
    ssl: { rejectUnauthorized: true };
  }) => SeedDbClient;
}

/**
 * Applies deterministic synthetic demo fixtures inside the caller's active transaction.
 * Preserves fixture IDs and ON CONFLICT idempotency.
 */
export async function applyDevSupabaseFixtures(
  client: SeedQueryClient,
  pinHashes: readonly string[],
): Promise<void> {
  // 1. Business Profile (tenants)
  await client.query(`
    INSERT INTO tenants (id, name, slug, status, created_at, updated_at)
    VALUES (
      '${DEMO_TENANT_ID}',
      'The Grand Bistro',
      'the-grand-bistro',
      'Active',
      NOW(), NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      status = EXCLUDED.status,
      updated_at = NOW();
  `);

  // 2. Outlets (outlets)
  await client.query(`
    INSERT INTO outlets (id, tenant_id, name, timezone, currency, tax_enabled, business_day_cutoff_time, is_active, created_at, updated_at)
    VALUES
      ('${OUTLET_FLAGSHIP_ID}', '${DEMO_TENANT_ID}', 'Downtown Flagship', 'Asia/Kolkata', 'INR', true, '04:00', true, NOW(), NOW()),
      ('${OUTLET_EXPRESS_ID}', '${DEMO_TENANT_ID}', 'Uptown Express', 'Asia/Kolkata', 'INR', false, '04:00', true, NOW(), NOW())
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      timezone = EXCLUDED.timezone,
      currency = EXCLUDED.currency,
      tax_enabled = EXCLUDED.tax_enabled,
      business_day_cutoff_time = EXCLUDED.business_day_cutoff_time,
      is_active = EXCLUDED.is_active,
      updated_at = NOW();
  `);

  // 3. Kitchen Stations (kitchen_stations)
  await client.query(`
    INSERT INTO kitchen_stations (id, tenant_id, outlet_id, station_code, station_name, station_type, display_order, is_active, created_at, updated_at)
    VALUES
      ('${STATION_TANDOOR_ID}', '${DEMO_TENANT_ID}', '${OUTLET_FLAGSHIP_ID}', 'TANDOOR', 'Tandoor & Clay Oven', 'PREPARATION', 10, true, NOW(), NOW()),
      ('${STATION_CURRY_ID}', '${DEMO_TENANT_ID}', '${OUTLET_FLAGSHIP_ID}', 'CURRY', 'Curry & Gravy Station', 'PREPARATION', 20, true, NOW(), NOW()),
      ('${STATION_EXPEDITER_ID}', '${DEMO_TENANT_ID}', '${OUTLET_FLAGSHIP_ID}', 'EXPO', 'Central Expediter & Assembly', 'EXPEDITER', 30, true, NOW(), NOW())
    ON CONFLICT (id) DO UPDATE SET
      station_name = EXCLUDED.station_name,
      station_type = EXCLUDED.station_type,
      display_order = EXCLUDED.display_order,
      is_active = EXCLUDED.is_active,
      updated_at = NOW();
  `);

  // 4. Staff Accounts (staff_users)
  await client.query(`
    INSERT INTO staff_users (id, tenant_id, email, name, role, phone, is_active, is_email_verified, is_phone_verified, requires_verification, created_at)
    VALUES
      ('${STAFF_ALICE_ID}', '${DEMO_TENANT_ID}', 'alice@bistro.local', 'Alice Johnson (Owner)', 'Manager', '+919876543210', true, true, true, false, NOW()),
      ('${STAFF_BOB_ID}', '${DEMO_TENANT_ID}', 'bob@bistro.local', 'Bob Supervisor (Lead)', 'Manager', '+919876543211', true, true, true, false, NOW()),
      ('${STAFF_CHARLIE_ID}', '${DEMO_TENANT_ID}', 'charlie@bistro.local', 'Charlie Cashier (POS)', 'Cashier', '+919876543212', true, true, true, false, NOW()),
      ('${STAFF_DAVID_ID}', '${DEMO_TENANT_ID}', 'david@bistro.local', 'David Expediter (Expo)', 'Staff', '+919876543213', true, true, true, false, NOW()),
      ('${STAFF_EMMA_ID}', '${DEMO_TENANT_ID}', 'emma@bistro.local', 'Emma Station (Cook)', 'Staff', '+919876543214', true, true, true, false, NOW())
    ON CONFLICT (tenant_id, email) DO UPDATE SET
      name = EXCLUDED.name,
      role = EXCLUDED.role,
      phone = EXCLUDED.phone,
      is_active = EXCLUDED.is_active,
      is_email_verified = EXCLUDED.is_email_verified,
      is_phone_verified = EXCLUDED.is_phone_verified,
      requires_verification = EXCLUDED.requires_verification;
  `);

  // 5. Staff Outlet Assignments
  await client.query(`
    INSERT INTO staff_outlet_assignments (tenant_id, staff_user_id, outlet_id, assigned_at)
    VALUES
      ('${DEMO_TENANT_ID}', '${STAFF_ALICE_ID}', '${OUTLET_FLAGSHIP_ID}', NOW()),
      ('${DEMO_TENANT_ID}', '${STAFF_ALICE_ID}', '${OUTLET_EXPRESS_ID}', NOW()),
      ('${DEMO_TENANT_ID}', '${STAFF_BOB_ID}', '${OUTLET_FLAGSHIP_ID}', NOW()),
      ('${DEMO_TENANT_ID}', '${STAFF_CHARLIE_ID}', '${OUTLET_FLAGSHIP_ID}', NOW()),
      ('${DEMO_TENANT_ID}', '${STAFF_DAVID_ID}', '${OUTLET_FLAGSHIP_ID}', NOW()),
      ('${DEMO_TENANT_ID}', '${STAFF_EMMA_ID}', '${OUTLET_FLAGSHIP_ID}', NOW())
    ON CONFLICT DO NOTHING;
  `);

  // 6. Operator Credentials (PINs: 1234, 2345, 3456, 4567, 5678)
  await client.query(`
    INSERT INTO staff_operator_credentials (tenant_id, staff_user_id, pin_hash, pin_salt, failed_attempts, locked_until, created_at, updated_at)
    VALUES
      ('${DEMO_TENANT_ID}', '${STAFF_ALICE_ID}', '${pinHashes[0]}', 'argon2id', 0, NULL, NOW(), NOW()),
      ('${DEMO_TENANT_ID}', '${STAFF_BOB_ID}', '${pinHashes[1]}', 'argon2id', 0, NULL, NOW(), NOW()),
      ('${DEMO_TENANT_ID}', '${STAFF_CHARLIE_ID}', '${pinHashes[2]}', 'argon2id', 0, NULL, NOW(), NOW()),
      ('${DEMO_TENANT_ID}', '${STAFF_DAVID_ID}', '${pinHashes[3]}', 'argon2id', 0, NULL, NOW(), NOW()),
      ('${DEMO_TENANT_ID}', '${STAFF_EMMA_ID}', '${pinHashes[4]}', 'argon2id', 0, NULL, NOW(), NOW())
    ON CONFLICT (tenant_id, staff_user_id) DO UPDATE SET
      pin_hash = EXCLUDED.pin_hash,
      failed_attempts = 0,
      locked_until = NULL,
      updated_at = NOW();
  `);

  // 7. Menu Categories
  const CAT_STARTERS_ID = '30000000-0000-0000-0000-000000000001';
  const CAT_MAINS_ID = '30000000-0000-0000-0000-000000000002';
  const CAT_BREADS_ID = '30000000-0000-0000-0000-000000000003';
  const CAT_DESSERTS_ID = '30000000-0000-0000-0000-000000000004';
  const CAT_BEVERAGES_ID = '30000000-0000-0000-0000-000000000005';

  await client.query(`
    INSERT INTO menu_categories (id, tenant_id, name, display_order, is_active, created_at)
    VALUES
      ('${CAT_STARTERS_ID}', '${DEMO_TENANT_ID}', 'Starters & Appetizers', 1, true, NOW()),
      ('${CAT_MAINS_ID}', '${DEMO_TENANT_ID}', 'Main Courses & Curries', 2, true, NOW()),
      ('${CAT_BREADS_ID}', '${DEMO_TENANT_ID}', 'Breads & Rice', 3, true, NOW()),
      ('${CAT_DESSERTS_ID}', '${DEMO_TENANT_ID}', 'Desserts', 4, true, NOW()),
      ('${CAT_BEVERAGES_ID}', '${DEMO_TENANT_ID}', 'Beverages', 5, true, NOW())
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      display_order = EXCLUDED.display_order,
      is_active = EXCLUDED.is_active;
  `);

  // 8. Base Menu Dishes (8 items in integer paise)
  await client.query(`
    INSERT INTO menu_items (id, tenant_id, category_id, name, description, master_price_paise, is_active, created_at)
    VALUES
      ('40000000-0000-0000-0000-000000000001', '${DEMO_TENANT_ID}', '${CAT_STARTERS_ID}', 'Paneer Tikka', 'Charcoal-grilled cottage cheese with bell peppers', 32000, true, NOW()),
      ('40000000-0000-0000-0000-000000000002', '${DEMO_TENANT_ID}', '${CAT_MAINS_ID}', 'Butter Chicken', 'Tender chicken in rich tomato butter gravy', 42000, true, NOW()),
      ('40000000-0000-0000-0000-000000000003', '${DEMO_TENANT_ID}', '${CAT_MAINS_ID}', 'Dal Makhani', 'Slow-cooked black lentils simmered with cream', 28000, true, NOW()),
      ('40000000-0000-0000-0000-000000000004', '${DEMO_TENANT_ID}', '${CAT_BREADS_ID}', 'Garlic Butter Naan', 'Freshly baked leavened bread with roasted garlic', 8000, true, NOW()),
      ('40000000-0000-0000-0000-000000000005', '${DEMO_TENANT_ID}', '${CAT_BREADS_ID}', 'Dum Biryani', 'Fragrant basmati rice layered with spiced vegetables', 35000, true, NOW()),
      ('40000000-0000-0000-0000-000000000006', '${DEMO_TENANT_ID}', '${CAT_BEVERAGES_ID}', 'Mango Lassi', 'Chilled churned yogurt shake with sweet mango pulp', 12000, true, NOW()),
      ('40000000-0000-0000-0000-000000000007', '${DEMO_TENANT_ID}', '${CAT_DESSERTS_ID}', 'Gulab Jamun (2 pcs)', 'Warm milk-solid dumplings in saffron sugar syrup', 15000, true, NOW()),
      ('40000000-0000-0000-0000-000000000008', '${DEMO_TENANT_ID}', '${CAT_BEVERAGES_ID}', 'Masala Chai', 'Cardamom & ginger infused hot spiced milk tea', 6000, true, NOW())
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      description = EXCLUDED.description,
      master_price_paise = EXCLUDED.master_price_paise,
      is_active = EXCLUDED.is_active;
  `);

  // 9. Station Routes
  await client.query(`
    INSERT INTO menu_category_station_routes (tenant_id, outlet_id, category_id, station_id, created_at)
    VALUES
      ('${DEMO_TENANT_ID}', '${OUTLET_FLAGSHIP_ID}', '${CAT_STARTERS_ID}', '${STATION_TANDOOR_ID}', NOW()),
      ('${DEMO_TENANT_ID}', '${OUTLET_FLAGSHIP_ID}', '${CAT_BREADS_ID}', '${STATION_TANDOOR_ID}', NOW()),
      ('${DEMO_TENANT_ID}', '${OUTLET_FLAGSHIP_ID}', '${CAT_MAINS_ID}', '${STATION_CURRY_ID}', NOW())
    ON CONFLICT ("tenant_id", "outlet_id", "category_id") DO UPDATE SET
      station_id = EXCLUDED.station_id;
  `);
}

/**
 * Executes all seed writes atomically inside a single PostgreSQL transaction.
 * Rolls back only if BEGIN succeeded, so connection/BEGIN failures never issue an invalid ROLLBACK.
 */
export async function executeDevSupabaseSeedTransaction(client: SeedQueryClient): Promise<void> {
  // Compute Argon2id hashes before opening the database transaction to minimize lock/tx duration
  const pinHashes = await Promise.all([
    hashPin('1234'),
    hashPin('2345'),
    hashPin('3456'),
    hashPin('4567'),
    hashPin('5678'),
  ]);

  let inTransaction = false;
  try {
    await client.query('BEGIN');
    inTransaction = true;

    console.log('🌱 Applying deterministic demo fixtures to hosted Development database...');
    await applyDevSupabaseFixtures(client, pinHashes);

    await client.query('COMMIT');
    inTransaction = false;
    console.log('✅ Hosted Development demo fixtures successfully populated.');
  } catch (err) {
    if (inTransaction) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackErr) {
        console.error(
          'Rollback failed during hosted Development seeding:',
          rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr),
        );
      }
    }
    throw err;
  }
}

export async function runDevSupabaseSeed(options?: RunDevSupabaseSeedOptions): Promise<void> {
  const nodeEnv = process.env.NODE_ENV || 'development';
  if (nodeEnv === 'production') {
    throw new Error('SAFETY VIOLATION: seed-dev-supabase cannot run in production mode!');
  }

  const seedDatabaseUrl = process.env.SEED_DATABASE_URL;
  if (!seedDatabaseUrl) {
    throw new Error(
      'MissingConfigurationError: SEED_DATABASE_URL environment variable must be defined for Development seeding.',
    );
  }

  const devProjectRef = process.env.SUPABASE_DEV_PROJECT_REF;
  if (!devProjectRef) {
    throw new Error(
      'MissingConfigurationError: SUPABASE_DEV_PROJECT_REF must be defined. Positive development project identification is mandatory.',
    );
  }

  // 1. Enforce Development Target Safety Guard before opening database connection
  const validatedTarget = validateDevelopmentDatabaseTarget({
    entryPoint: 'seed',
    connectionUrl: seedDatabaseUrl,
    supabaseUrl: process.env.SUPABASE_URL,
    nodeEnv,
    devProjectRef,
    allowLocalhost: false,
  });

  console.log(`🔒 Development Target Guard Verified for Seeding:`);
  console.log(`   Project Ref: ${validatedTarget.devProjectRef}`);
  console.log(`   Host: ${validatedTarget.host}:${validatedTarget.port}`);
  console.log(`   Administrative Role: ${validatedTarget.role}`);

  const clientFactory =
    options?.clientFactory ??
    ((config: { connectionString: string; ssl: { rejectUnauthorized: true } }) =>
      new Client(config));

  const client = clientFactory({
    connectionString: seedDatabaseUrl,
    ssl: { rejectUnauthorized: true },
  });

  try {
    await client.connect();
    await executeDevSupabaseSeedTransaction(client);
  } finally {
    await client.end().catch(() => {});
  }
}

// Direct execution entry point
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runDevSupabaseSeed().catch((err) => {
    console.error('Fatal error during hosted Development seeding:', err.message);
    process.exit(1);
  });
}

