/**
 * scripts/seed-localhost-demo.ts
 *
 * Deterministic Localhost Demo Seed Fixtures for ASSO QR Order Monorepo.
 * Authority: PO-DIR-ASSO-WORKSTREAM-1A-IMPLEMENTATION-01 Section 3.1
 * Acceptance Strategy: Manual Localhost Browser Testing
 */

import { hash as argon2Hash, Algorithm } from '@node-rs/argon2';

export const DEMO_TENANT_ID = '11111111-1111-1111-1111-111111111111';
export const OUTLET_FLAGSHIP_ID = '11111111-1111-1111-1111-111111111111';
export const OUTLET_EXPRESS_ID = '22222222-2222-2222-2222-222222222222';

export const STATION_TANDOOR_ID = '10000000-0000-0000-0000-000000000001';
export const STATION_CURRY_ID = '10000000-0000-0000-0000-000000000002';
export const STATION_EXPEDITER_ID = '10000000-0000-0000-0000-000000000003';

export const STAFF_ALICE_ID = '11111111-0000-0000-0000-000000000001';
export const STAFF_BOB_ID = '11111111-0000-0000-0000-000000000002';
export const STAFF_CHARLIE_ID = '11111111-0000-0000-0000-000000000003';
export const STAFF_DAVID_ID = '11111111-0000-0000-0000-000000000004';
export const STAFF_EMMA_ID = '11111111-0000-0000-0000-000000000005';

export async function hashPin(pin: string): Promise<string> {
  return argon2Hash(pin, {
    algorithm: Algorithm.Argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
    outputLen: 32,
  });
}

export async function seedDemoData(client: any): Promise<void> {
  // Safety Guard: Refuse execution against production or remote/hosted cloud environments
  if (
    process.env.NODE_ENV === 'production' ||
    process.env.SUPABASE_URL ||
    process.env.DATABASE_URL?.includes('supabase.co') ||
    process.env.DATABASE_URL?.includes('aws.') ||
    process.env.DATABASE_URL?.includes('pooler.')
  ) {
    throw new Error('SAFETY VIOLATION: seedDemoData cannot run against production or hosted cloud environments!');
  }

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

  // 2. Outlets
  await client.query(`
    INSERT INTO outlets (
      id, tenant_id, name, timezone, currency, tax_enabled, is_active,
      business_day_cutoff_time, kds_handover_mode, created_at, updated_at
    ) VALUES
    (
      '${OUTLET_FLAGSHIP_ID}',
      '${DEMO_TENANT_ID}',
      'Downtown Flagship',
      'Asia/Kolkata',
      'INR',
      false,
      true,
      '04:00',
      'EXPEDITER_CONTROLLED',
      NOW(), NOW()
    ),
    (
      '${OUTLET_EXPRESS_ID}',
      '${DEMO_TENANT_ID}',
      'Uptown Express',
      'Asia/Kolkata',
      'INR',
      false,
      true,
      '04:00',
      'STATION_DIRECT',
      NOW(), NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      business_day_cutoff_time = EXCLUDED.business_day_cutoff_time,
      kds_handover_mode = EXCLUDED.kds_handover_mode,
      updated_at = NOW();
  `);

  // 3. Kitchen Stations
  await client.query(`
    INSERT INTO kitchen_stations (
      id, tenant_id, outlet_id, station_code, station_name, station_type, display_order, is_active, created_at, updated_at
    ) VALUES
    (
      '${STATION_TANDOOR_ID}',
      '${DEMO_TENANT_ID}',
      '${OUTLET_FLAGSHIP_ID}',
      'TANDOOR',
      'Tandoor & Grill',
      'PREPARATION',
      1,
      true,
      NOW(), NOW()
    ),
    (
      '${STATION_CURRY_ID}',
      '${DEMO_TENANT_ID}',
      '${OUTLET_FLAGSHIP_ID}',
      'CURRY',
      'Curry & Mains',
      'PREPARATION',
      2,
      true,
      NOW(), NOW()
    ),
    (
      '${STATION_EXPEDITER_ID}',
      '${DEMO_TENANT_ID}',
      '${OUTLET_FLAGSHIP_ID}',
      'EXPEDITER',
      'Expediter Central',
      'EXPEDITER',
      3,
      true,
      NOW(), NOW()
    )
    ON CONFLICT (tenant_id, outlet_id, station_code) DO NOTHING;
  `);

  await client.query(`
    UPDATE outlets
    SET primary_kitchen_station_id = '${STATION_EXPEDITER_ID}'
    WHERE id = '${OUTLET_FLAGSHIP_ID}';
  `);

  // 4. Staff Users
  await client.query(`
    INSERT INTO staff_users (
      id, tenant_id, name, email, role, phone, is_email_verified, is_phone_verified,
      requires_verification, is_active, created_at
    ) VALUES
    ('${STAFF_ALICE_ID}', '${DEMO_TENANT_ID}', 'Alice Johnson', 'alice@bistro.local', 'BusinessOwner', '+919876543210', true, true, false, true, NOW()),
    ('${STAFF_BOB_ID}', '${DEMO_TENANT_ID}', 'Bob Supervisor', 'bob@bistro.local', 'ShiftSupervisor', '+919876543211', true, true, false, true, NOW()),
    ('${STAFF_CHARLIE_ID}', '${DEMO_TENANT_ID}', 'Charlie Cashier', 'charlie@bistro.local', 'Cashier', '+919876543212', true, true, false, true, NOW()),
    ('${STAFF_DAVID_ID}', '${DEMO_TENANT_ID}', 'David Expediter', 'david@bistro.local', 'KitchenExpediter', '+919876543213', true, true, false, true, NOW()),
    ('${STAFF_EMMA_ID}', '${DEMO_TENANT_ID}', 'Emma Station', 'emma@bistro.local', 'KitchenStationOperator', '+919876543214', true, true, false, true, NOW())
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      email = EXCLUDED.email,
      phone = EXCLUDED.phone,
      is_active = true;
  `);

  // Outlet assignments
  for (const staffId of [STAFF_ALICE_ID, STAFF_BOB_ID, STAFF_CHARLIE_ID, STAFF_DAVID_ID, STAFF_EMMA_ID]) {
    await client.query(`
      INSERT INTO staff_outlet_assignments (tenant_id, staff_user_id, outlet_id, assigned_at)
      VALUES
        ('${DEMO_TENANT_ID}', '${staffId}', '${OUTLET_FLAGSHIP_ID}', NOW()),
        ('${DEMO_TENANT_ID}', '${staffId}', '${OUTLET_EXPRESS_ID}', NOW())
      ON CONFLICT DO NOTHING;
    `);
  }

  // Staff Roles
  const rolesRes = await client.query(`SELECT id, role_name FROM role_templates;`);
  const roleMap = new Map((rolesRes.rows || rolesRes).map((r: any) => [r.role_name, r.id]));

  const staffRoleMap = [
    { staffId: STAFF_ALICE_ID, role: 'BusinessOwner' },
    { staffId: STAFF_ALICE_ID, role: 'RestaurantManager' },
    { staffId: STAFF_BOB_ID, role: 'ShiftSupervisor' },
    { staffId: STAFF_CHARLIE_ID, role: 'Cashier' },
    { staffId: STAFF_DAVID_ID, role: 'KitchenExpediter' },
    { staffId: STAFF_EMMA_ID, role: 'KitchenStationOperator' },
  ];

  for (const item of staffRoleMap) {
    const templateId = roleMap.get(item.role);
    if (templateId) {
      await client.query(`
        INSERT INTO staff_role_assignments (
          tenant_id, staff_user_id, role_template_id, outlet_id, created_at
        ) VALUES (
          '${DEMO_TENANT_ID}', '${item.staffId}', '${templateId}', NULL, NOW()
        )
        ON CONFLICT DO NOTHING;
      `);
    }
  }

  // Operator PINs (Argon2id)
  const pinCreds = [
    { staffId: STAFF_ALICE_ID, pin: '1234' },
    { staffId: STAFF_BOB_ID, pin: '2345' },
    { staffId: STAFF_CHARLIE_ID, pin: '3456' },
    { staffId: STAFF_DAVID_ID, pin: '4567' },
    { staffId: STAFF_EMMA_ID, pin: '5678' },
  ];

  for (const c of pinCreds) {
    const hash = await hashPin(c.pin);
    await client.query(`
      INSERT INTO staff_operator_credentials (
        tenant_id, staff_user_id, pin_hash, pin_salt,
        failed_attempts, locked_until, created_at, updated_at
      ) VALUES (
        '${DEMO_TENANT_ID}', '${c.staffId}',
        '${hash}', 'argon2id',
        0, NULL, NOW(), NOW()
      )
      ON CONFLICT (tenant_id, staff_user_id) DO UPDATE SET
        pin_hash = EXCLUDED.pin_hash,
        pin_salt = 'argon2id',
        failed_attempts = 0,
        locked_until = NULL,
        updated_at = NOW();
    `);
  }

  // 5. Menu Categories
  const CAT_STARTERS = '20000000-0000-0000-0000-000000000001';
  const CAT_MAINS = '20000000-0000-0000-0000-000000000002';
  const CAT_BREADS = '20000000-0000-0000-0000-000000000003';
  const CAT_DESSERTS = '20000000-0000-0000-0000-000000000004';

  await client.query(`
    INSERT INTO menu_categories (
      id, tenant_id, name, display_order, is_active, created_at
    ) VALUES
    ('${CAT_STARTERS}', '${DEMO_TENANT_ID}', 'Starters & Appetizers', 1, true, NOW()),
    ('${CAT_MAINS}', '${DEMO_TENANT_ID}', 'Mains & Curries', 2, true, NOW()),
    ('${CAT_BREADS}', '${DEMO_TENANT_ID}', 'Breads & Rice', 3, true, NOW()),
    ('${CAT_DESSERTS}', '${DEMO_TENANT_ID}', 'Desserts & Drinks', 4, true, NOW())
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      display_order = EXCLUDED.display_order,
      is_active = true;
  `);

  // 6. Base Menu Items
  const items = [
    {
      id: '30000000-0000-0000-0000-000000000001',
      cat: CAT_STARTERS,
      name: 'Paneer Tikka',
      desc: 'Cottage cheese marinated in tandoori spices and grilled to perfection.',
      price: 28000,
      station: STATION_TANDOOR_ID,
      isVeg: true,
    },
    {
      id: '30000000-0000-0000-0000-000000000002',
      cat: CAT_STARTERS,
      name: 'Chicken Tikka',
      desc: 'Boneless chicken chunks marinated in yogurt and charred in charcoal tandoor.',
      price: 36000,
      station: STATION_TANDOOR_ID,
      isVeg: false,
    },
    {
      id: '30000000-0000-0000-0000-000000000003',
      cat: CAT_MAINS,
      name: 'Butter Chicken',
      desc: 'Classic smoked chicken simmered in rich buttery tomato satin gravy.',
      price: 45000,
      station: STATION_CURRY_ID,
      isVeg: false,
    },
    {
      id: '30000000-0000-0000-0000-000000000004',
      cat: CAT_MAINS,
      name: 'Dal Makhani',
      desc: 'Slow-cooked black lentils with fresh cream, butter, and gentle aromatics.',
      price: 32000,
      station: STATION_CURRY_ID,
      isVeg: true,
    },
    {
      id: '30000000-0000-0000-0000-000000000005',
      cat: CAT_BREADS,
      name: 'Garlic Naan',
      desc: 'Leavened flatbread brushed with garlic butter and fresh coriander.',
      price: 9000,
      station: STATION_TANDOOR_ID,
      isVeg: true,
    },
    {
      id: '30000000-0000-0000-0000-000000000006',
      cat: CAT_BREADS,
      name: 'Steamed Basmati Rice',
      desc: 'Fragrant long-grain steamed rice with mild whole spices.',
      price: 15000,
      station: STATION_CURRY_ID,
      isVeg: true,
    },
    {
      id: '30000000-0000-0000-0000-000000000007',
      cat: CAT_DESSERTS,
      name: 'Gulab Jamun',
      desc: 'Golden warm milk dumplings soaked in fragrant cardamom rose syrup.',
      price: 12000,
      station: STATION_CURRY_ID,
      isVeg: true,
    },
    {
      id: '30000000-0000-0000-0000-000000000008',
      cat: CAT_DESSERTS,
      name: 'Masala Chai',
      desc: 'Traditional slow-brewed Indian spiced tea with ginger and cardamom.',
      price: 6000,
      station: STATION_CURRY_ID,
      isVeg: true,
    },
  ];

  for (const it of items) {
    await client.query(`
      INSERT INTO menu_items (
        id, tenant_id, category_id, name, description, master_price_paise,
        is_active, created_at
      ) VALUES (
        '${it.id}', '${DEMO_TENANT_ID}', '${it.cat}', '${it.name}', '${it.desc}',
        ${it.price}, true, NOW()
      )
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        description = EXCLUDED.description,
        master_price_paise = EXCLUDED.master_price_paise,
        is_active = true;
    `);

    await client.query(`
      INSERT INTO menu_item_station_routes (
        tenant_id, outlet_id, menu_item_id, station_id, created_at
      ) VALUES (
        '${DEMO_TENANT_ID}', '${OUTLET_FLAGSHIP_ID}', '${it.id}', '${it.station}', NOW()
      )
      ON CONFLICT (tenant_id, outlet_id, menu_item_id) DO NOTHING;
    `);
  }

  // 7. Multi-Outlet Overrides (Uptown Express)
  // Butter Chicken: ₹480 (48000 paise), Garlic Naan: ₹100 (10000 paise)
  await client.query(`
    INSERT INTO menu_item_outlet_overrides (
      tenant_id, outlet_id, menu_item_id, override_price_paise, is_available, updated_at
    ) VALUES
    ('${DEMO_TENANT_ID}', '${OUTLET_EXPRESS_ID}', '30000000-0000-0000-0000-000000000003', 48000, true, NOW()),
    ('${DEMO_TENANT_ID}', '${OUTLET_EXPRESS_ID}', '30000000-0000-0000-0000-000000000005', 10000, true, NOW())
    ON CONFLICT (tenant_id, outlet_id, menu_item_id) DO UPDATE SET
      override_price_paise = EXCLUDED.override_price_paise,
      is_available = EXCLUDED.is_available,
      updated_at = NOW();
  `);

  // 8. Cash Drawer Shift (Open Drawer for Charlie Cashier)
  const todayStr = new Date().toISOString().split('T')[0];
  await client.query(`
    INSERT INTO cash_drawer_shifts (
      id, tenant_id, outlet_id, drawer_id, business_date, opened_by_staff_id,
      opening_float_paise, status, escalation_status, created_at, updated_at
    ) VALUES (
      '40000000-0000-0000-0000-000000000001',
      '${DEMO_TENANT_ID}',
      '${OUTLET_FLAGSHIP_ID}',
      'DRAWER-01',
      '${todayStr}',
      '${STAFF_CHARLIE_ID}',
      500000,
      'Open',
      'None',
      NOW(), NOW()
    )
    ON CONFLICT (id) DO NOTHING;
  `);

  // 9. Sensitive-Action Approval Policies (Deterministic UUIDs for idempotency)
  const policies = [
    { id: '40100000-0000-0000-0000-000000000001', action: 'price_override', threshold: 50000, expire: 30, perm: 'menu.price.override' },
    { id: '40100000-0000-0000-0000-000000000002', action: 'menu_price_change', threshold: 100000, expire: 60, perm: 'menu.price.update' },
    { id: '40100000-0000-0000-0000-000000000003', action: 'cashier_void', threshold: 50000, expire: 30, perm: 'pos.refund' },
    { id: '40100000-0000-0000-0000-000000000004', action: 'complimentary_item', threshold: 25000, expire: 15, perm: 'pos.discount.apply' },
  ];

  for (const pol of policies) {
    await client.query(`
      INSERT INTO approval_policies (
        id, tenant_id, action_type, is_enabled, threshold_amount_paise,
        currency, expiry_minutes, outlet_id, required_permission, created_at, updated_at
      ) VALUES (
        '${pol.id}',
        '${DEMO_TENANT_ID}',
        '${pol.action}',
        true,
        ${pol.threshold},
        'INR',
        ${pol.expire},
        NULL,
        '${pol.perm}',
        NOW(), NOW()
      )
      ON CONFLICT (id) DO UPDATE SET
        action_type = EXCLUDED.action_type,
        threshold_amount_paise = EXCLUDED.threshold_amount_paise,
        expiry_minutes = EXCLUDED.expiry_minutes,
        required_permission = EXCLUDED.required_permission,
        updated_at = NOW();
    `);
  }

  console.log('✅ Demo seed completed successfully for "The Grand Bistro"');
}
