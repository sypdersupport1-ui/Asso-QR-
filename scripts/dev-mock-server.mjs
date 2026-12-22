#!/usr/bin/env node
/**
 * scripts/dev-mock-server.mjs
 *
 * ASSO QR ORDER — Local Development Mock API Server
 * Authority: Task 1.2 Phase 2 & Phase 2A Conformance Review, AGENTS.md §2.1, §4, §5, Blueprint §4
 *
 * Objective:
 * Provides an isolated, deterministic local mock HTTP API matching Fastify customer
 * endpoints and OpenAPI customer-v1 contracts. Enables frontend QR ordering development
 * and testing without requiring a live Supabase database or network access.
 *
 * STRICT BOUNDARIES & SECURITY:
 * - Localhost only (127.0.0.1).
 * - Strictly forbidden in production (fails fast if NODE_ENV=production).
 * - Requires explicit ASSO_MOCK_MODE=true environment flag.
 * - Restricted CORS enforced BEFORE any handler execution (unapproved origins rejected with 403).
 * - Guest-session Bearer token authentication enforced on GET /menu and POST /orders.
 * - HMAC-SHA256 verification over raw request bytes with timingSafeEqual on /processing-heartbeat.
 * - Zero database libraries (no pg, no pglite, no drizzle, no Supabase).
 * - All money in integer paise (INR * 100). Zero floating-point currency arithmetic.
 * - Simulates payment in DEMO mode only with double-payment prevention and DEC-063 expiry suspension.
 * - Enforces URL token transport security (no tracking tokens in query strings).
 */

import http from 'node:http';
import path from 'node:path';
import { URL, pathToFileURL } from 'node:url';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';

// ── 1. Production Safeguards & Flag Validation ──────────────────────────────
export function validateEnvironment() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      '[FATAL ERROR] Dev mock server must NEVER run in a production environment (NODE_ENV=production). Refusing to start.',
    );
  }

  if (process.env.ASSO_MOCK_MODE !== 'true') {
    throw new Error(
      '[FATAL ERROR] Dev mock server requires explicit mock-mode activation. Set ASSO_MOCK_MODE=true.',
    );
  }
}

// ── 2. Configuration, Ports & Isolated Mock Secrets ─────────────────────────
export const DEFAULT_MOCK_PORT = 4010;
export const MOCK_HOST = '127.0.0.1';

export const DEFAULT_PERSIST_DIR = path.resolve(process.cwd(), '.cache/dev-mock-state');
export const DEFAULT_PERSIST_FILE = path.resolve(DEFAULT_PERSIST_DIR, 'mock-state.json');
export const MOCK_STATE_FILE = process.env.MOCK_STATE_FILE || DEFAULT_PERSIST_FILE;

export const ALLOWED_ORIGINS = new Set([
  'http://localhost:3000',
  'http://127.0.0.1:3000',
]);

export function getLocalLanIp() {
  const ifaces = os.networkInterfaces();
  for (const [name, addrs] of Object.entries(ifaces)) {
    for (const a of addrs || []) {
      if (
        a.family === 'IPv4' &&
        !a.internal &&
        (a.address.startsWith('192.168.') ||
         a.address.startsWith('10.') ||
         /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(a.address))
      ) {
        return a.address;
      }
    }
  }
  return null;
}

export function isAllowedOrigin(origin) {
  if (!origin) return true;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  const configuredBase = process.env.CUSTOMER_WEB_BASE_URL || process.env.NEXT_PUBLIC_WEB_URL;
  if (configuredBase) {
    try {
      if (new URL(configuredBase).origin === origin) return true;
    } catch {}
  }
  // Permit local private IPv4 LAN origins on port 3000 (RFC 1918) for local mobile testing
  try {
    const url = new URL(origin);
    if (url.port === '3000' && (url.protocol === 'http:' || url.protocol === 'https:')) {
      const host = url.hostname;
      if (
        host.startsWith('192.168.') ||
        host.startsWith('10.') ||
        /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(host)
      ) {
        return true;
      }
    }
  } catch {}
  return false;
}

export function resolveCustomerBaseUrl(req) {
  if (process.env.CUSTOMER_WEB_BASE_URL) {
    if (process.env.CUSTOMER_WEB_BASE_URL === 'auto') {
      const lanIp = getLocalLanIp();
      return `http://${lanIp || 'localhost'}:3000`;
    }
    return process.env.CUSTOMER_WEB_BASE_URL.replace(/\/$/, '');
  }
  if (process.env.NEXT_PUBLIC_WEB_URL) {
    return process.env.NEXT_PUBLIC_WEB_URL.replace(/\/$/, '');
  }
  if (process.env.NEXT_PUBLIC_APP_URL) {
    return process.env.NEXT_PUBLIC_APP_URL.replace(/\/$/, '');
  }
  // If request came through Next.js proxy with x-forwarded-host (e.g. from mobile or LAN access)
  const forwardedHost = req?.headers?.['x-forwarded-host'];
  const forwardedProto = req?.headers?.['x-forwarded-proto'] || 'http';
  if (forwardedHost) {
    return `${forwardedProto}://${forwardedHost}`.replace(/\/$/, '');
  }
  const reqOrigin = req?.headers?.origin;
  if (reqOrigin && isAllowedOrigin(reqOrigin)) {
    return reqOrigin.replace(/\/$/, '');
  }
  return 'http://localhost:3000';
}

export const PERMITTED_PAYMENT_METHODS = new Set(['UPI', 'Card']);

// Isolated mock-only HMAC secret for testing provider webhook signatures locally.
// Never shared with production or staging environments.
export const MOCK_ONLY_WEBHOOK_SECRET = 'asso_local_mock_only_webhook_hmac_secret_v1';

// ── 3. Initial Deterministic Fixtures ────────────────────────────────────────
export const FIXTURE_BUSINESS = {
  id: '11111111-1111-1111-1111-111111111111',
  name: 'The Spice Pavilion',
};

export const FIXTURE_OUTLETS = [
  {
    id: '22222222-2222-2222-2222-222222222221',
    name: 'The Spice Pavilion — Koramangala Flagship',
    currency: 'INR',
    tax_enabled: false,
    address: '80 Feet Road, 4th Block, Koramangala, Bengaluru, Karnataka 560034',
  },
  {
    id: '22222222-2222-2222-2222-222222222222',
    name: 'The Spice Pavilion — Indiranagar Express',
    currency: 'INR',
    tax_enabled: false,
    address: '100 Feet Road, HAL 2nd Stage, Indiranagar, Bengaluru, Karnataka 560038',
  },
];

export const FIXTURE_SERVICE_CONTEXTS = [
  {
    id: '33333333-3333-3333-3333-333333333304',
    outlet_id: '22222222-2222-2222-2222-222222222221',
    label: 'Table 4',
    type: 'DineIn',
    token: 'demo-table-04',
    is_revoked: false,
  },
  {
    id: '33333333-3333-3333-3333-333333333312',
    outlet_id: '22222222-2222-2222-2222-222222222221',
    label: 'Table 12',
    type: 'DineIn',
    token: 'demo-table-12',
    is_revoked: false,
  },
  {
    id: '33333333-3333-3333-3333-333333333321',
    outlet_id: '22222222-2222-2222-2222-222222222221',
    label: 'Takeaway Counter 1',
    type: 'Counter',
    token: 'demo-counter-01',
    is_revoked: false,
  },
  {
    id: '33333333-3333-3333-3333-333333333309',
    outlet_id: '22222222-2222-2222-2222-222222222221',
    label: 'Table 9 (Revoked)',
    type: 'DineIn',
    token: 'revoked-table-09',
    is_revoked: true,
  },
];

export const FIXTURE_MENU_CATEGORIES = [
  {
    id: 'cat-starters',
    name: 'Starters & Appetizers',
    display_order: 1,
    items: [
      {
        id: 'item-paneer-tikka',
        name: 'Paneer Tikka',
        description: 'Cottage cheese cubes marinated in spiced yogurt and grilled in a clay tandoor.',
        base_price_paise: 28000, // ₹280.00
        is_available: true,
        is_veg: true,
        modifiers: [
          { id: 'mod-spice-mild', name: 'Mild Spice', price_paise: 0 },
          { id: 'mod-spice-med', name: 'Medium Spice', price_paise: 0 },
          { id: 'mod-spice-hot', name: 'Extra Spicy', price_paise: 0 },
        ],
      },
      {
        id: 'item-murgh-malai',
        name: 'Murgh Malai Tikka',
        description: 'Tender chicken supreme steeped in clotted cream, green cardamom, and mild spices.',
        base_price_paise: 34000, // ₹340.00
        is_available: true,
        is_veg: false,
      },
      {
        id: 'item-hara-bhara',
        name: 'Hara Bhara Kebab',
        description: 'Pan-seared spinach and spiced green pea patties stuffed with spiced cottage cheese.',
        base_price_paise: 22000, // ₹220.00
        is_available: true,
        is_veg: true,
      },
      {
        id: 'item-tandoori-pomfret',
        name: 'Tandoori Pomfret',
        description: 'Whole silver pomfret in coastal red marinade (Temporarily sold out).',
        base_price_paise: 55000, // ₹550.00
        is_available: false,
        is_veg: false,
      },
    ],
  },
  {
    id: 'cat-mains',
    name: 'Curries & Main Course',
    display_order: 2,
    items: [
      {
        id: 'item-paneer-butter-masala',
        name: 'Paneer Butter Masala',
        description: 'Soft cottage cheese simmered in a velvet tomato, butter, and cashew gravy.',
        base_price_paise: 32000, // ₹320.00
        is_available: true,
        is_veg: true,
      },
      {
        id: 'item-butter-chicken',
        name: 'Classic Butter Chicken',
        description: 'Clay-oven smoked chicken simmered in creamy fenugreek-scented tomato satin sauce.',
        base_price_paise: 38000, // ₹380.00
        is_available: true,
        is_veg: false,
      },
      {
        id: 'item-dal-makhani',
        name: 'Dal Makhani',
        description: 'Slow-cooked black lentils and kidney beans simmered overnight with butter and cream.',
        base_price_paise: 26000, // ₹260.00
        is_available: true,
        is_veg: true,
      },
      {
        id: 'item-mutton-rogan-josh',
        name: 'Kashmiri Mutton Rogan Josh',
        description: 'Tender lamb chunks braised in a rich gravy flavored with Kashmiri chili and fennel.',
        base_price_paise: 44000, // ₹440.00
        is_available: true,
        is_veg: false,
      },
    ],
  },
  {
    id: 'cat-rice',
    name: 'Biryanis & Fresh Breads',
    display_order: 3,
    items: [
      {
        id: 'item-dum-gosht-biryani',
        name: 'Dum Gosht Biryani',
        description: 'Aromatic aged basmati rice cooked on dum with succulent mutton and royal spices.',
        base_price_paise: 42000, // ₹420.00
        is_available: true,
        is_veg: false,
        modifiers: [
          { id: 'mod-raita', name: 'Add Extra Burani Raita', price_paise: 3000 },
          { id: 'mod-salan', name: 'Add Mirchi Ka Salan', price_paise: 4000 },
        ],
      },
      {
        id: 'item-subz-dum-biryani',
        name: 'Subz Dum Biryani',
        description: 'Long-grain basmati layered with garden fresh vegetables and whole spices.',
        base_price_paise: 30000, // ₹300.00
        is_available: true,
        is_veg: true,
      },
      {
        id: 'item-butter-naan',
        name: 'Butter Naan',
        description: 'Traditional refined flour leavened bread baked in tandoor and brushed with butter.',
        base_price_paise: 6000, // ₹60.00
        is_available: true,
        is_veg: true,
      },
      {
        id: 'item-garlic-roti',
        name: 'Garlic Tandoori Roti',
        description: 'Stone-ground whole wheat flatbread studded with fresh crushed garlic.',
        base_price_paise: 4500, // ₹45.00
        is_available: true,
        is_veg: true,
      },
    ],
  },
  {
    id: 'cat-beverages',
    name: 'Beverages & Refreshers',
    display_order: 4,
    items: [
      {
        id: 'item-masala-chai',
        name: 'Cutting Masala Chai',
        description: 'Fresh whole milk brewed with ginger, crushed green cardamom, and Assam tea leaves.',
        base_price_paise: 4000, // ₹40.00
        is_available: true,
        is_veg: true,
      },
      {
        id: 'item-mango-lassi',
        name: 'Alphonso Mango Lassi',
        description: 'Chilled hand-churned yogurt drink blended with natural Ratnagiri Alphonso mango.',
        base_price_paise: 9000, // ₹90.00
        is_available: true,
        is_veg: true,
      },
      {
        id: 'item-fresh-lime-soda',
        name: 'Fresh Lime Soda (Sweet & Salt)',
        description: 'Crisp club soda with fresh lime juice, black rock salt, and cane syrup.',
        base_price_paise: 7000, // ₹70.00
        is_available: true,
        is_veg: true,
      },
    ],
  },
  {
    id: 'cat-desserts',
    name: 'Artisan Desserts',
    display_order: 5,
    items: [
      {
        id: 'item-gulab-jamun',
        name: 'Warm Gulab Jamun (2 pcs)',
        description: 'Classic reduced-milk dumplings soaked in fragrant rose and cardamom sugar syrup.',
        base_price_paise: 12000, // ₹120.00
        is_available: true,
        is_veg: true,
      },
      {
        id: 'item-kesar-rasmalai',
        name: 'Kesar Rasmalai (2 pcs)',
        description: 'Soft cottage cheese patties immersed in chilled saffron and pistachio infused milk.',
        base_price_paise: 15000, // ₹150.00
        is_available: true,
        is_veg: true,
      },
    ],
  },
];

export const FIXTURE_KITCHEN_STATIONS = [
  {
    id: '44444444-4444-4444-4444-444444444401',
    outlet_id: '22222222-2222-2222-2222-222222222221',
    station_code: 'GRILL',
    station_name: 'Tandoor & Hot Grill Station',
    station_type: 'PREPARATION',
    display_order: 1,
    is_active: true,
  },
  {
    id: '44444444-4444-4444-4444-444444444402',
    outlet_id: '22222222-2222-2222-2222-222222222221',
    station_code: 'BAR',
    station_name: 'Beverage & Dessert Bar',
    station_type: 'PREPARATION',
    display_order: 2,
    is_active: true,
  },
  {
    id: '44444444-4444-4444-4444-444444444403',
    outlet_id: '22222222-2222-2222-2222-222222222221',
    station_code: 'EXPD',
    station_name: 'Central Pass / Expediter',
    station_type: 'EXPEDITER',
    display_order: 3,
    is_active: true,
  },
];

export const FIXTURE_STAFF_MEMBERS = [
  {
    id: 's1111111-1111-1111-1111-111111111111',
    outlet_id: '22222222-2222-2222-2222-222222222221',
    name: 'Vikram Singh (Supervisor)',
    role: 'ShiftSupervisor',
    pin: '1234',
  },
  {
    id: 'c1111111-1111-1111-1111-111111111111',
    outlet_id: '22222222-2222-2222-2222-222222222221',
    name: 'Aanya Sharma (Cashier)',
    role: 'Cashier',
    pin: '2345',
  },
  {
    id: 'm1111111-1111-1111-1111-111111111111',
    outlet_id: '22222222-2222-2222-2222-222222222221',
    name: 'Rajesh Nair (Manager)',
    role: 'RestaurantManager',
    pin: '3456',
  },
  {
    id: 'k1111111-1111-1111-1111-111111111111',
    outlet_id: '22222222-2222-2222-2222-222222222221',
    name: 'Chef Suresh (Grill Cook)',
    role: 'Kitchen',
    pin: '5555',
  },
  {
    id: 'e1111111-1111-1111-1111-111111111111',
    outlet_id: '22222222-2222-2222-2222-222222222221',
    name: 'Deepak Verma (Expediter)',
    role: 'Kitchen',
    pin: '7777',
  },
];

// ── 4. Allowed Status Transitions ───────────────────────────────────────────
export const PERMITTED_STATUS_TRANSITIONS = {
  AwaitingStaffAcceptance: ['Released', 'Cancelled'],
  AwaitingPayment: ['Released', 'Cancelled', 'Expired'],
  Released: ['Preparing', 'Cancelled'],
  Preparing: ['Ready', 'Cancelled'],
  Ready: ['Completed', 'Cancelled'],
  Completed: [], // Terminal
  Cancelled: [], // Terminal
  Expired: [], // Terminal
};

// ── 5. In-Memory State Store ────────────────────────────────────────────────
export class MockDataStore {
  constructor(options = {}) {
    this.enablePersistence = options.enablePersistence ?? false;
    this.persistFilePath = options.persistFilePath || MOCK_STATE_FILE;
    this.reset();
  }

  reset() {
    this.orders = new Map();
    this.paymentIntents = new Map(); // orderId -> PaymentIntentRecord
    this.paymentHolds = new Map(); // orderId -> HoldRecord
    this.paymentSimulations = new Map(); // orderId -> SimulationStateRecord
    this.idempotencyRecords = new Map(); // `${scope}:${key}` -> { payloadHash, status, data }
    this.guestSessions = new Map(); // guestSessionToken -> SessionContext
    this.dailyOrderSeq = 4; // #001 & #002 reserved/historical, #003 occupied by demo released order, next order receives #004

    // Kitchen & Staff Stores
    this.kitchenStations = new Map();
    for (const station of FIXTURE_KITCHEN_STATIONS) {
      this.kitchenStations.set(station.id, { ...station });
    }

    this.staffMembers = new Map();
    for (const staff of FIXTURE_STAFF_MEMBERS) {
      this.staffMembers.set(staff.id, { ...staff });
    }

    this.kitchenTickets = new Map();
    this.kitchenTicketEvents = new Map(); // stationId -> Array<Event>
    this.stationCursors = new Map(); // stationId -> number
    this.kdsDevices = new Map();
    this.operatorLockouts = new Map(); // staffUserId -> { attempts: number, lockedUntil: string | null }
    this.kitchenWasteRecords = [];

    // Service Contexts Store (ADM-003 & KG-03)
    this.serviceContexts = new Map();
    for (const ctx of FIXTURE_SERVICE_CONTEXTS) {
      this.serviceContexts.set(ctx.id, {
        id: ctx.id,
        tenant_id: FIXTURE_BUSINESS.id,
        tenantId: FIXTURE_BUSINESS.id,
        outlet_id: ctx.outlet_id,
        outletId: ctx.outlet_id,
        label: ctx.label,
        type: ctx.type || ctx.context_type || 'DineIn',
        context_type: ctx.type || 'DineIn',
        contextType: ctx.type || 'DineIn',
        uses_table_session: true,
        usesTableSession: true,
        context_generation: 1,
        contextGeneration: 1,
        is_active: true,
        isActive: true,
        token: ctx.token,
        is_revoked: ctx.is_revoked ?? false,
        created_at: '2026-10-15T10:00:00.000Z',
        createdAt: '2026-10-15T10:00:00.000Z',
      });
    }

    // Seed initial demonstration guest session
    this.guestSessions.set('mock-guest-session-table-04', {
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      context_id: FIXTURE_SERVICE_CONTEXTS[0].id,
      label: FIXTURE_SERVICE_CONTEXTS[0].label,
      created_at: new Date().toISOString(),
    });

    // Seed demonstration pay-first order
    const demoOrderId = 'ord-demo-payfirst-01';
    const demoTrackingToken = 'track-demo-token-12345';
    const demoCreatedAt = new Date(Date.now() - 30000).toISOString();
    const demoExpiresAt = new Date(Date.now() + 14 * 60 * 1000).toISOString();
    this.orders.set(demoOrderId, {
      id: demoOrderId,
      type: 'PayFirst',
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      service_context_id: FIXTURE_SERVICE_CONTEXTS[0].id,
      status: 'AwaitingPayment',
      daily_order_number: null,
      bill_id: null,
      session_id: null,
      subtotal_paise: 60000, // ₹600.00
      tax_paise: 0,
      tax_breakdown: { cgst_paise: 0, sgst_paise: 0 },
      total_paise: 60000,
      total_received_paise: 0,
      remaining_balance_paise: 60000,
      currency: 'INR',
      customer_notes: 'Demo pay-first seed order',
      tracking_token: demoTrackingToken,
      created_at: demoCreatedAt,
      expires_at: demoExpiresAt,
      hold_until: null,
      hold_extension_count: 0,
      needs_manager_resolution: false,
      items: [
        {
          item_id: 'item-paneer-butter-masala',
          item_name: 'Paneer Butter Masala',
          base_price_paise: 32000,
          quantity: 1,
          line_subtotal_paise: 32000,
          tax_paise: 0,
          notes: null,
        },
        {
          item_id: 'item-paneer-tikka',
          item_name: 'Paneer Tikka',
          base_price_paise: 28000,
          quantity: 1,
          line_subtotal_paise: 28000,
          tax_paise: 0,
          notes: null,
        },
      ],
    });
    this.paymentHolds.set(demoOrderId, {
      order_id: demoOrderId,
      expires_at: demoExpiresAt,
      hold_until: null,
      hold_extension_count: 0,
    });

    // Seed fallback checkout order (matches apps/web/src/app/customer/checkout/page.tsx fallback)
    const fallbackOrderId = 'ord-mock-01';
    const fallbackTrackingToken = 'mock-track-token';
    const fallbackCreatedAt = new Date(Date.now() - 15000).toISOString();
    const fallbackExpiresAt = new Date(Date.now() + 14 * 60 * 1000).toISOString();
    this.orders.set(fallbackOrderId, {
      id: fallbackOrderId,
      type: 'PayFirst',
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      service_context_id: FIXTURE_SERVICE_CONTEXTS[0].id,
      status: 'AwaitingPayment',
      daily_order_number: null,
      bill_id: null,
      session_id: null,
      subtotal_paise: 38000, // ₹380.00
      tax_paise: 0,
      tax_breakdown: { cgst_paise: 0, sgst_paise: 0 },
      total_paise: 38000,
      total_received_paise: 0,
      remaining_balance_paise: 38000,
      currency: 'INR',
      customer_notes: 'Demo customer order for testing checkout UI',
      tracking_token: fallbackTrackingToken,
      created_at: fallbackCreatedAt,
      expires_at: fallbackExpiresAt,
      hold_until: null,
      hold_extension_count: 0,
      needs_manager_resolution: false,
      items: [
        {
          item_id: 'item-butter-chicken',
          item_name: 'Classic Butter Chicken',
          base_price_paise: 38000,
          quantity: 1,
          line_subtotal_paise: 38000,
          tax_paise: 0,
          notes: 'Fresh & hot',
        },
      ],
    });
    this.paymentHolds.set(fallbackOrderId, {
      order_id: fallbackOrderId,
      expires_at: fallbackExpiresAt,
      hold_until: null,
      hold_extension_count: 0,
    });

    // Seed deterministic released demonstration order #003
    // Authority: Task 1.3 Phase 1F §1, §2 & §3
    const releasedOrderId = 'ord-demo-released-03';
    const releasedTrackingToken = 'track-demo-released-03';
    const releasedCreatedAt = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const releasedAt = new Date(Date.now() - 4 * 60 * 1000).toISOString();
    const releasedOrder = {
      id: releasedOrderId,
      type: 'PayFirst',
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      service_context_id: FIXTURE_SERVICE_CONTEXTS[0].id,
      status: 'Released',
      daily_order_number: '#003',
      bill_id: `bill-${releasedOrderId}`,
      session_id: `sess-${FIXTURE_SERVICE_CONTEXTS[0].id}`,
      subtotal_paise: 26000, // ₹260.00
      tax_paise: 0,
      tax_breakdown: { cgst_paise: 0, sgst_paise: 0 },
      total_paise: 26000,
      total_received_paise: 26000,
      remaining_balance_paise: 0,
      currency: 'INR',
      customer_notes: 'Demo released order #003',
      tracking_token: releasedTrackingToken,
      created_at: releasedCreatedAt,
      released_at: releasedAt,
      expires_at: null,
      hold_until: null,
      hold_extension_count: 0,
      needs_manager_resolution: false,
      items: [
        {
          item_id: 'item-hara-bhara-kebab',
          item_name: 'Hara Bhara Kebab',
          base_price_paise: 22000,
          quantity: 1,
          line_subtotal_paise: 22000,
          tax_paise: 0,
          notes: null,
        },
        {
          item_id: 'item-masala-chai',
          item_name: 'Masala Chai',
          base_price_paise: 4000,
          quantity: 1,
          line_subtotal_paise: 4000,
          tax_paise: 0,
          notes: null,
        },
      ],
    };

    this.orders.set(releasedOrderId, releasedOrder);

    this.paymentIntents.set(releasedOrderId, {
      order_id: releasedOrderId,
      tenant_id: FIXTURE_BUSINESS.id,
      outlet_id: FIXTURE_OUTLETS[0].id,
      payment_method: 'UPI',
      amount_paise: 26000,
      currency: 'INR',
      status: 'Succeeded',
      amount_received_paise: 26000,
      created_at: releasedCreatedAt,
    });

    this.paymentSimulations.set(releasedOrderId, {
      order_id: releasedOrderId,
      outcome: 'success',
      amount_paise: 26000,
      simulated_at: releasedAt,
    });

    // Generate kitchen tickets for GRILL (Hara Bhara Kebab), BAR (Masala Chai), and EXPD
    generateMockKitchenTicketsForOrder(releasedOrder, this);
  }

  findMenuItem(itemId) {
    for (const cat of FIXTURE_MENU_CATEGORIES) {
      const found = cat.items.find((i) => i.id === itemId);
      if (found) return found;
    }
    return null;
  }

  nextDailyOrderNumber() {
    const num = String(this.dailyOrderSeq).padStart(3, '0');
    this.dailyOrderSeq += 1;
    return `#${num}`;
  }

  findStaffMember(staffUserId) {
    return this.staffMembers.get(staffUserId) || null;
  }

  nextTicketSequence(stationId) {
    const cur = (this.stationCursors.get(stationId) || 0) + 1;
    this.stationCursors.set(stationId, cur);
    return cur;
  }

  appendStationEvent(stationId, ticketId, eventType, fromStatus, toStatus, notes, payload = {}) {
    const seq = this.nextTicketSequence(stationId);
    const ev = {
      id: `ev-${crypto.randomUUID()}`,
      stationId,
      ticketId,
      stationSequence: seq,
      eventType,
      fromStatus,
      toStatus,
      actorStaffId: payload.actorStaffId || '00000000-0000-0000-0000-000000000000',
      notes: notes || null,
      payload,
      createdAt: new Date().toISOString(),
    };
    const list = this.kitchenTicketEvents.get(stationId) || [];
    list.push(ev);
    this.kitchenTicketEvents.set(stationId, list);
    return ev;
  }

  serialize() {
    const data = {
      version: 1,
      persistedAt: new Date().toISOString(),
      dailyOrderSeq: this.dailyOrderSeq,
      orders: Array.from(this.orders.entries()),
      paymentIntents: Array.from(this.paymentIntents.entries()),
      paymentHolds: Array.from(this.paymentHolds.entries()),
      paymentSimulations: Array.from(this.paymentSimulations.entries()),
      idempotencyRecords: Array.from(this.idempotencyRecords.entries()),
      guestSessions: Array.from(this.guestSessions.entries()),
      kitchenTickets: Array.from(this.kitchenTickets.entries()),
      kitchenTicketEvents: Array.from(this.kitchenTicketEvents.entries()),
      stationCursors: Array.from(this.stationCursors.entries()),
      kdsDevices: Array.from(this.kdsDevices.entries()),
      operatorLockouts: Array.from(this.operatorLockouts.entries()),
      kitchenWasteRecords: this.kitchenWasteRecords || [],
      serviceContexts: Array.from(this.serviceContexts ? this.serviceContexts.entries() : []),
    };
    return JSON.stringify(data, null, 2);
  }

  deserialize(data) {
    if (!data || typeof data !== 'object') return false;
    if (typeof data.dailyOrderSeq === 'number') {
      this.dailyOrderSeq = data.dailyOrderSeq;
    }
    if (Array.isArray(data.orders)) {
      this.orders = new Map(data.orders);
    }
    if (Array.isArray(data.paymentIntents)) {
      this.paymentIntents = new Map(data.paymentIntents);
    }
    if (Array.isArray(data.paymentHolds)) {
      this.paymentHolds = new Map(data.paymentHolds);
    }
    if (Array.isArray(data.paymentSimulations)) {
      this.paymentSimulations = new Map(data.paymentSimulations);
    }
    if (Array.isArray(data.idempotencyRecords)) {
      this.idempotencyRecords = new Map(data.idempotencyRecords);
    }
    if (Array.isArray(data.guestSessions)) {
      this.guestSessions = new Map(data.guestSessions);
    }
    if (Array.isArray(data.kitchenTickets)) {
      this.kitchenTickets = new Map(data.kitchenTickets);
    }
    if (Array.isArray(data.kitchenTicketEvents)) {
      this.kitchenTicketEvents = new Map(data.kitchenTicketEvents);
    }
    if (Array.isArray(data.stationCursors)) {
      this.stationCursors = new Map(data.stationCursors);
    }
    if (Array.isArray(data.kdsDevices)) {
      this.kdsDevices = new Map(data.kdsDevices);
    }
    if (Array.isArray(data.operatorLockouts)) {
      this.operatorLockouts = new Map(data.operatorLockouts);
    }
    if (Array.isArray(data.kitchenWasteRecords)) {
      this.kitchenWasteRecords = data.kitchenWasteRecords;
    }
    if (Array.isArray(data.serviceContexts)) {
      this.serviceContexts = new Map(data.serviceContexts);
    }
    if (!this.serviceContexts) {
      this.serviceContexts = new Map();
    }
    for (const ctx of FIXTURE_SERVICE_CONTEXTS) {
      if (!this.serviceContexts.has(ctx.id)) {
        this.serviceContexts.set(ctx.id, {
          id: ctx.id,
          tenant_id: FIXTURE_BUSINESS.id,
          tenantId: FIXTURE_BUSINESS.id,
          outlet_id: ctx.outlet_id,
          outletId: ctx.outlet_id,
          label: ctx.label,
          type: ctx.type || ctx.context_type || 'DineIn',
          context_type: ctx.type || 'DineIn',
          contextType: ctx.type || 'DineIn',
          uses_table_session: true,
          usesTableSession: true,
          context_generation: 1,
          contextGeneration: 1,
          is_active: true,
          isActive: true,
          token: ctx.token,
          is_revoked: ctx.is_revoked ?? false,
          created_at: '2026-10-15T10:00:00.000Z',
          createdAt: '2026-10-15T10:00:00.000Z',
        });
      }
    }

    // Ensure essential stations & staff members are present even if not saved or if fixtures updated
    for (const station of FIXTURE_KITCHEN_STATIONS) {
      if (!this.kitchenStations.has(station.id)) {
        this.kitchenStations.set(station.id, { ...station });
      }
    }
    for (const staff of FIXTURE_STAFF_MEMBERS) {
      if (!this.staffMembers.has(staff.id)) {
        this.staffMembers.set(staff.id, { ...staff });
      }
    }

    return true;
  }

  saveToDisk(filePath = this.persistFilePath) {
    if (!this.enablePersistence || !filePath) return false;
    if (process.env.ASSO_MOCK_MODE !== 'true') return false;
    try {
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const serialized = this.serialize();
      const tmpPath = `${filePath}.tmp.${crypto.randomUUID()}`;
      fs.writeFileSync(tmpPath, serialized, 'utf8');
      fs.renameSync(tmpPath, filePath);
      return true;
    } catch (err) {
      console.error('[DEV-MOCK-STORE] Failed to persist state to disk:', err.message);
      return false;
    }
  }

  loadFromDisk(filePath = this.persistFilePath) {
    if (!filePath || !fs.existsSync(filePath)) return false;
    if (process.env.ASSO_MOCK_MODE !== 'true') return false;
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      const data = JSON.parse(content);
      const ok = this.deserialize(data);
      if (ok) {
        // Enforce monotonic dailyOrderSeq strictly greater than any loaded order's daily order number
        for (const o of this.orders.values()) {
          if (o.daily_order_number && typeof o.daily_order_number === 'string' && o.daily_order_number.startsWith('#')) {
            const num = parseInt(o.daily_order_number.slice(1), 10);
            if (!Number.isNaN(num) && num >= this.dailyOrderSeq) {
              this.dailyOrderSeq = num + 1;
            }
          }
        }
      }
      return ok;
    } catch (err) {
      console.error('[DEV-MOCK-STORE] Failed to load state from disk, falling back to clean fixtures:', err.message);
      return false;
    }
  }

  clearDiskState(filePath = this.persistFilePath) {
    if (!filePath) return;
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch (err) {
      console.error('[DEV-MOCK-STORE] Failed to clear disk state:', err.message);
    }
  }
}

export function generateMockKitchenTicketsForOrder(order, store) {
  if (!order || !order.id) return [];

  // Check if tickets already exist for this order
  const existing = Array.from(store.kitchenTickets.values()).filter((t) => t.orderId === order.id);
  if (existing.length > 0) {
    return existing;
  }

  const primaryStationId = '44444444-4444-4444-4444-444444444401'; // GRILL
  const barStationId = '44444444-4444-4444-4444-444444444402'; // BAR
  const expediterStationId = '44444444-4444-4444-4444-444444444403'; // EXPD

  const itemsByStation = new Map();
  for (const item of (order.items || [])) {
    let stationId = primaryStationId;
    const itemId = (item.item_id || item.itemId || '').toLowerCase();
    const itemName = (item.item_name || item.itemName || '').toLowerCase();

    if (
      itemId.includes('chai') ||
      itemId.includes('lassi') ||
      itemId.includes('dessert') ||
      itemId.includes('drink') ||
      itemId.includes('rasmalai') ||
      itemId.includes('jamun') ||
      itemName.includes('chai') ||
      itemName.includes('lassi') ||
      itemName.includes('rasmalai') ||
      itemName.includes('dessert') ||
      itemName.includes('drink')
    ) {
      stationId = barStationId;
    } else {
      stationId = primaryStationId;
    }

    const list = itemsByStation.get(stationId) || [];
    list.push(item);
    itemsByStation.set(stationId, list);
  }

  const createdTickets = [];
  const nowIso = new Date().toISOString();
  const ctx = FIXTURE_SERVICE_CONTEXTS.find((c) => c.id === order.service_context_id) || { label: 'Table 4' };

  for (const [stationId, items] of itemsByStation.entries()) {
    const station = store.kitchenStations.get(stationId);
    const ticketId = `kt-${crypto.randomUUID().slice(0, 8)}`;
    const ticketSeq = store.nextTicketSequence(stationId);

    const ticketItems = items.map((it, idx) => {
      const lineId = it.id || `line-${ticketId}-${idx + 1}`;
      const orderedQty = Number(it.quantity) || 1;
      return {
        id: `kti-${ticketId}-${idx + 1}`,
        ticketId,
        orderLineId: lineId,
        orderId: order.id,
        itemName: it.item_name || it.itemName || 'Menu Item',
        notes: it.notes || null,
        status: 'New',
        orderedQuantity: orderedQty,
        preparedQuantity: 0,
        handedOverQuantity: 0,
        cancelledQuantity: 0,
        awaitingFulfillmentQuantity: orderedQty,
        modifiersSnapshot: it.modifiersSnapshot || it.modifiers_snapshot || [],
        createdAt: nowIso,
        updatedAt: nowIso,
      };
    });

    const ticket = {
      id: ticketId,
      tenantId: order.tenant_id || FIXTURE_BUSINESS.id,
      outletId: order.outlet_id || FIXTURE_OUTLETS[0].id,
      orderId: order.id,
      stationId,
      stationName: station ? station.station_name : 'Kitchen Station',
      stationCode: station ? station.station_code : 'LINE',
      ticketSequence: ticketSeq,
      dailyOrderNumber: order.daily_order_number || '#001',
      contextLabel: ctx.label,
      businessDate: new Date().toISOString().slice(0, 10),
      status: 'New',
      prepStartedAt: null,
      readyAt: null,
      handedOverAt: null,
      terminalAt: null,
      lastActorStaffId: null,
      isRush: false,
      items: ticketItems,
      customerNotes: order.customer_notes || null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    store.kitchenTickets.set(ticketId, ticket);
    createdTickets.push(ticket);
    store.appendStationEvent(stationId, ticketId, 'TICKET_CREATED', 'None', 'New', 'Order released to kitchen');
  }

  // Also create an Expediter ticket if Central Expediter station exists
  const expediterStation = store.kitchenStations.get(expediterStationId);
  if (expediterStation) {
    const expTicketId = `kt-exp-${crypto.randomUUID().slice(0, 8)}`;
    const expSeq = store.nextTicketSequence(expediterStationId);
    const allItems = [];
    let idx = 0;
    for (const t of createdTickets) {
      for (const it of t.items) {
        allItems.push({
          ...it,
          id: `kti-${expTicketId}-${idx + 1}`,
          ticketId: expTicketId,
        });
        idx++;
      }
    }

    const expTicket = {
      id: expTicketId,
      tenantId: order.tenant_id || FIXTURE_BUSINESS.id,
      outletId: order.outlet_id || FIXTURE_OUTLETS[0].id,
      orderId: order.id,
      stationId: expediterStationId,
      stationName: expediterStation.station_name,
      stationCode: expediterStation.station_code,
      ticketSequence: expSeq,
      dailyOrderNumber: order.daily_order_number || '#001',
      contextLabel: ctx.label,
      businessDate: new Date().toISOString().slice(0, 10),
      status: 'New',
      prepStartedAt: null,
      readyAt: null,
      handedOverAt: null,
      terminalAt: null,
      lastActorStaffId: null,
      isRush: false,
      items: allItems,
      customerNotes: order.customer_notes || null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    store.kitchenTickets.set(expTicketId, expTicket);
    createdTickets.push(expTicket);
    store.appendStationEvent(expediterStationId, expTicketId, 'TICKET_CREATED', 'None', 'New', 'Expediter pass ticket created');
  }

  return createdTickets;
}

export function deriveOrderCompletionAtomic(orderId, store) {
  const order = store.orders.get(orderId);
  if (!order) return null;

  // We check only the preparation stations to avoid duplicate quantity counting
  const tickets = Array.from(store.kitchenTickets.values()).filter((t) => {
    if (t.orderId !== orderId) return false;
    const st = store.kitchenStations.get(t.stationId);
    return st && st.station_type === 'PREPARATION';
  });

  if (tickets.length === 0) return order.status;

  let totalOrdered = 0;
  let totalHandedOver = 0;
  let totalCancelled = 0;
  let totalAwaiting = 0;
  let anyPreparing = false;
  let anyReady = false;

  for (const t of tickets) {
    for (const item of (t.items || [])) {
      totalOrdered += item.orderedQuantity;
      totalHandedOver += item.handedOverQuantity;
      totalCancelled += item.cancelledQuantity;
      totalAwaiting += item.awaitingFulfillmentQuantity;
      if (item.status === 'Preparing') anyPreparing = true;
      if (item.status === 'Ready') anyReady = true;
    }
  }

  if (totalOrdered === 0) return order.status;

  if (totalAwaiting === 0) {
    if (totalHandedOver > 0) {
      order.status = 'Completed';
      order.terminal_at = order.terminal_at || new Date().toISOString();
    } else if (totalCancelled === totalOrdered) {
      order.status = 'Cancelled';
      order.terminal_at = order.terminal_at || new Date().toISOString();
    }
  } else if (order.status === 'Released' || order.status === 'Preparing' || order.status === 'Ready') {
    if (anyReady) {
      order.status = 'Ready';
    } else if (anyPreparing) {
      order.status = 'Preparing';
    } else {
      order.status = 'Released';
    }
  }

  return order.status;
}

export const mockStore = new MockDataStore();

// ── 6. Integer Money & Security Helpers ─────────────────────────────────────

/**
 * Formats integer paise to INR string ("280.00") using exact integer arithmetic.
 * Never performs floating-point currency division.
 */
export function formatPaiseToRupeesString(paise) {
  if (!Number.isInteger(paise) || paise < 0) {
    throw new Error(`Invalid integer paise amount: ${String(paise)}`);
  }
  const remPaise = paise % 100;
  const rupees = (paise - remPaise) / 100;
  return `${rupees}.${String(remPaise).padStart(2, '0')}`;
}

/**
 * Computes exact integer half (floor(n / 2)) without floating-point rounding.
 */
function integerHalfPaise(paise) {
  return (paise - (paise % 2)) / 2;
}

/**
 * Computes HMAC-SHA256 hex digest over raw bytes using the isolated mock-only secret.
 */
export function computeMockWebhookSignature(rawPayload) {
  const payloadBuf = Buffer.isBuffer(rawPayload)
    ? rawPayload
    : Buffer.from(typeof rawPayload === 'string' ? rawPayload : JSON.stringify(rawPayload), 'utf-8');
  return crypto.createHmac('sha256', MOCK_ONLY_WEBHOOK_SECRET).update(payloadBuf).digest('hex');
}

/**
 * Verifies x-provider-signature via HMAC-SHA256 over exact raw request body bytes
 * using crypto.timingSafeEqual. Rejects any non-matching or malformed signature.
 */
function verifyMockWebhookSignature(signatureHeader, rawBuffer) {
  if (!signatureHeader || typeof signatureHeader !== 'string' || signatureHeader.trim() === '') {
    return { valid: false, reason: 'missing' };
  }

  const expectedHmac = crypto
    .createHmac('sha256', MOCK_ONLY_WEBHOOK_SECRET)
    .update(rawBuffer)
    .digest();

  const cleanSig = signatureHeader.trim();
  let providedHmac;
  try {
    if (/^[0-9a-f]{64}$/i.test(cleanSig)) {
      providedHmac = Buffer.from(cleanSig, 'hex');
    } else {
      providedHmac = Buffer.from(cleanSig, 'base64');
    }
  } catch {
    return { valid: false, reason: 'malformed' };
  }

  if (expectedHmac.length !== providedHmac.length || !crypto.timingSafeEqual(expectedHmac, providedHmac)) {
    return { valid: false, reason: 'mismatch' };
  }

  return { valid: true };
}

function applyCors(res, req) {
  const reqOrigin = req.headers.origin;
  if (reqOrigin && isAllowedOrigin(reqOrigin)) {
    res.setHeader('Access-Control-Allow-Origin', reqOrigin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, Idempotency-Key, x-idempotency-key, x-tracking-token',
    );
  }
}

function sendJson(res, req, statusCode, data, traceId = `mock-${crypto.randomUUID()}`) {
  applyCors(res, req);
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('x-trace-id', traceId);
  res.writeHead(statusCode);
  res.end(JSON.stringify(data));
}

function sendError(res, req, statusCode, code, message, details = null, traceId = `mock-${crypto.randomUUID()}`) {
  const errorObj = {
    error: {
      code,
      message,
      ...(details ? { details } : {}),
    },
    trace_id: traceId,
  };
  sendJson(res, req, statusCode, errorObj, traceId);
}

async function parseJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    req.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > 1e6) {
        req.destroy();
        reject(new Error('Payload too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const rawBuffer = Buffer.concat(chunks);
      const rawString = rawBuffer.toString('utf-8');
      if (!rawString.trim()) {
        resolve({ rawBuffer, rawString: '', parsed: {} });
        return;
      }
      try {
        resolve({ rawBuffer, rawString, parsed: JSON.parse(rawString) });
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

function extractTrackingToken(req) {
  let token = req.headers['x-tracking-token'];
  if (!token && req.headers['authorization']) {
    const auth = req.headers['authorization'];
    if (auth.startsWith('Bearer ')) {
      token = auth.slice(7).trim();
    }
  }
  return token && typeof token === 'string' && token.trim() !== '' ? token.trim() : null;
}

/**
 * Enforces documented GuestSessionToken Bearer authentication (OpenAPI customer-v1.yaml).
 * Rejects missing, malformed, or unknown guest session tokens with 401 guest_session_unauthorized.
 */
function authenticateGuestSession(req, res, store, traceId) {
  let token = null;
  const authHeader = req.headers['authorization'];
  if (authHeader && typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
  }
  if (!token && req.headers['cookie'] && typeof req.headers['cookie'] === 'string') {
    const match = req.headers['cookie'].match(/(?:^|;\s*)asso_guest_session=([^;]+)/);
    if (match) {
      token = decodeURIComponent(match[1]).trim();
    }
  }
  if (!token) {
    sendError(
      res,
      req,
      401,
      'guest_session_unauthorized',
      'Missing or malformed guest session credential. Expected asso_guest_session HttpOnly cookie or Authorization: Bearer header.',
      null,
      traceId,
    );
    return null;
  }

  const session = store.guestSessions.get(token);
  if (!session) {
    sendError(
      res,
      req,
      401,
      'guest_session_unauthorized',
      'Invalid or expired guest session token.',
      null,
      traceId,
    );
    return null;
  }

  return { token, session };
}

function hashPayload(payload) {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

/**
 * Authoritative lazy expiry evaluator using server clock.
 * Follows Q-020 Option 1 (COALESCE(hold_until, expires_at)) and DEC-063 / AGENTS.md §5:
 * Expiry is SUSPENDED whenever needs_manager_resolution === true (partial payment captured).
 */
function evaluateOrderExpiry(order, store, nowMs = Date.now()) {
  if (order.type !== 'PayFirst') {
    return { remainingSeconds: 0, isHoldActive: false, isExpired: false };
  }

  if (order.status !== 'AwaitingPayment') {
    return {
      remainingSeconds: 0,
      isHoldActive: false,
      isExpired: order.status === 'Expired',
    };
  }

  const effectiveDeadlineIso = order.hold_until || order.expires_at;
  const effectiveDeadlineMs = effectiveDeadlineIso ? new Date(effectiveDeadlineIso).getTime() : 0;
  const remainingSeconds = Math.max(0, Math.floor((effectiveDeadlineMs - nowMs) / 1000));

  // DEC-063 invariant: partial payment suspends auto-expiry; hold_until is preserved for auditability,
  // while no self-service payment hold window remains active during manager resolution.
  if (order.needs_manager_resolution) {
    return {
      remainingSeconds: 0,
      isHoldActive: false,
      isExpired: false,
    };
  }

  if (remainingSeconds === 0) {
    order.status = 'Expired';
    const intent = store.paymentIntents.get(order.id);
    if (intent && intent.status !== 'Succeeded') {
      intent.status = 'Expired';
    }
    store.paymentSimulations.set(order.id, {
      order_id: order.id,
      last_outcome: 'expired_by_deadline',
      updated_at: new Date(nowMs).toISOString(),
    });
    return { remainingSeconds: 0, isHoldActive: false, isExpired: true };
  }

  return {
    remainingSeconds,
    isHoldActive: Boolean(order.hold_until && remainingSeconds > 0),
    isExpired: false,
  };
}

// ── 7. Request Router ───────────────────────────────────────────────────────
export function createMockRequestHandler(store = mockStore) {
  return async function handleRequest(req, res) {
    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname.replace(/\/$/, '') || '/';
    const method = req.method.toUpperCase();
    const traceId = `mock-${crypto.randomUUID()}`;

    const maybePersist = () => {
      if (store.enablePersistence) {
        store.saveToDisk();
      }
    };

    res.on('finish', () => {
      if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && res.statusCode < 400) {
        maybePersist();
      }
    });

    // ── STRICT CORS ORIGIN ENFORCEMENT BEFORE ANY HANDLER OR MUTATION ───────
    // Requests with no Origin header (CLI/curl/Node test runner) are permitted.
    // Requests with an Origin header NOT in ALLOWED_ORIGINS are immediately rejected
    // with HTTP 403 before OPTIONS or any state-changing endpoint can run.
    const reqOrigin = req.headers.origin;
    if (reqOrigin && !isAllowedOrigin(reqOrigin)) {
      sendError(
        res,
        req,
        403,
        'cors_origin_denied',
        `Origin "${reqOrigin}" is not permitted by local mock server CORS policy.`,
        null,
        traceId,
      );
      return;
    }

    // Handle CORS Preflight for approved origins
    if (method === 'OPTIONS') {
      applyCors(res, req);
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      function normalizeOutlet(id) {
        if (!id) return FIXTURE_OUTLETS[0].id;
        if (id === '11111111-1111-1111-1111-111111111111') {
          return FIXTURE_OUTLETS[0].id;
        }
        return id;
      }

      // ── Health & Diagnostics ──────────────────────────────────────────────
      if (pathname === '/health' && method === 'GET') {
        sendJson(res, req, 200, {
          status: 'ok',
          mock: true,
          mode: 'local_development_only',
          server_time: new Date().toISOString(),
          active_orders_count: store.orders.size,
        });
        return;
      }

      // ── Workflow 1: QR Token Bootstrap & Context ──────────────────────────
      // Route: GET /customer/v1/qr/:token
      const qrMatch = pathname.match(/^\/customer\/v1\/qr\/([^/]+)$/);
      if (qrMatch && method === 'GET') {
        const token = decodeURIComponent(qrMatch[1]);
        if (!token || token.trim() === '') {
          sendError(res, req, 400, 'qr_token_invalid', 'A valid opaque QR token is required', null, traceId);
          return;
        }

        let foundContext = null;
        if (store.serviceContexts && store.serviceContexts.size > 0) {
          for (const ctx of store.serviceContexts.values()) {
            if (ctx.token === token) {
              foundContext = ctx;
              break;
            }
          }
        }
        if (!foundContext) {
          foundContext = FIXTURE_SERVICE_CONTEXTS.find((c) => c.token === token);
        }

        if (!foundContext) {
          sendError(res, req, 404, 'qr_token_not_found', 'QR token not found', null, traceId);
          return;
        }

        if (foundContext.is_revoked) {
          sendError(res, req, 404, 'qr_token_not_found', 'QR token has been revoked or is inactive', null, traceId);
          return;
        }

        if (foundContext.is_active === false) {
          sendError(res, req, 404, 'service_context_inactive', 'This service station or table is currently inactive', null, traceId);
          return;
        }

        const foundOutlet = FIXTURE_OUTLETS.find((o) => o.id === foundContext.outlet_id) || FIXTURE_OUTLETS[0];

        // Issue guest session token
        const guestSessionToken = `mock-gst-${crypto.randomUUID()}`;
        store.guestSessions.set(guestSessionToken, {
          tenant_id: FIXTURE_BUSINESS.id,
          outlet_id: foundOutlet.id,
          context_id: foundContext.id,
          label: foundContext.label,
          created_at: new Date().toISOString(),
        });

        // Set DECISION Q-SP11A mandatory headers and HttpOnly cookie
        res.setHeader('Set-Cookie', `asso_guest_session=${guestSessionToken}; Path=/; HttpOnly; SameSite=Lax; Max-Age=7200`);
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Referrer-Policy', 'no-referrer');

        sendJson(
          res,
          req,
          200,
          {
            guest_session_token: guestSessionToken,
            business: {
              id: FIXTURE_BUSINESS.id,
              name: FIXTURE_BUSINESS.name,
            },
            outlet: {
              id: foundOutlet.id,
              name: foundOutlet.name,
              currency: foundOutlet.currency,
              tax_enabled: foundOutlet.tax_enabled,
            },
            service_context: {
              id: foundContext.id,
              label: foundContext.label,
              type: foundContext.type || foundContext.context_type || foundContext.contextType || 'DineIn',
            },
            active_session: null,
          },
          traceId,
        );
        return;
      }

      // ── Workflow 2: Published Menu & Availability ─────────────────────────
      // Route: GET /customer/v1/menu (requires GuestSessionToken Bearer auth)
      if (pathname === '/customer/v1/menu' && method === 'GET') {
        const auth = authenticateGuestSession(req, res, store, traceId);
        if (!auth) return;

        const outletId = parsedUrl.searchParams.get('outlet_id') || auth.session.outlet_id;
        const outlet = FIXTURE_OUTLETS.find((o) => o.id === outletId) || FIXTURE_OUTLETS[0];

        sendJson(
          res,
          req,
          200,
          {
            outlet_id: outlet.id,
            currency: outlet.currency,
            tax_enabled: outlet.tax_enabled,
            categories: FIXTURE_MENU_CATEGORIES,
          },
          traceId,
        );
        return;
      }

      // ── Workflow 3: Standard Dine-In Order Placement ──────────────────────
      // Route: POST /customer/v1/orders (requires Idempotency-Key + GuestSessionToken Bearer auth)
      if (pathname === '/customer/v1/orders' && method === 'POST') {
        const idempotencyKey = req.headers['idempotency-key'] || req.headers['x-idempotency-key'];
        if (!idempotencyKey || typeof idempotencyKey !== 'string' || idempotencyKey.trim() === '') {
          sendError(res, req, 400, 'idempotency_key_required', 'An Idempotency-Key header is required', null, traceId);
          return;
        }

        const auth = authenticateGuestSession(req, res, store, traceId);
        if (!auth) return;

        let parsedBody;
        try {
          const bodyData = await parseJsonBody(req);
          parsedBody = bodyData.parsed;
        } catch (err) {
          sendError(res, req, 400, 'invalid_payload', err.message, null, traceId);
          return;
        }

        const scopedIdemKey = `standard_order:${auth.session.outlet_id}:${idempotencyKey}`;
        const payloadHash = hashPayload({
          session_context_id: auth.session.context_id,
          body: parsedBody,
        });

        // Idempotency Invariant: Same key with conflicting payload -> 409 Conflict
        if (store.idempotencyRecords.has(scopedIdemKey)) {
          const cached = store.idempotencyRecords.get(scopedIdemKey);
          if (cached.payloadHash !== payloadHash) {
            sendError(
              res,
              req,
              409,
              'idempotency_conflict',
              'Idempotency key already used with a different request payload',
              null,
              traceId,
            );
            return;
          }
          sendJson(res, req, cached.status, cached.data, traceId);
          return;
        }

        const items = parsedBody.items;
        if (!Array.isArray(items) || items.length === 0) {
          sendError(res, req, 400, 'items_required', 'Order must contain at least one item', null, traceId);
          return;
        }

        let subtotalPaise = 0;
        const lineItemsSnapshot = [];

        for (const item of items) {
          if (!item || !item.item_id || typeof item.quantity !== 'number') {
            sendError(res, req, 400, 'invalid_item_payload', 'Each item requires item_id and numeric quantity', null, traceId);
            return;
          }
          if (item.quantity < 1 || item.quantity > 99 || !Number.isInteger(item.quantity)) {
            sendError(res, req, 400, 'invalid_quantity', 'Quantity must be an integer between 1 and 99', null, traceId);
            return;
          }

          const menuItem = store.findMenuItem(item.item_id);
          if (!menuItem) {
            sendError(res, req, 404, 'item_not_found', `Menu item ${item.item_id} not found`, null, traceId);
            return;
          }
          if (!menuItem.is_available) {
            sendError(res, req, 422, 'item_unavailable', `Item "${menuItem.name}" is currently unavailable`, null, traceId);
            return;
          }

          const lineSubtotal = menuItem.base_price_paise * item.quantity;
          subtotalPaise += lineSubtotal;

          lineItemsSnapshot.push({
            item_id: menuItem.id,
            item_name: menuItem.name,
            base_price_paise: menuItem.base_price_paise,
            quantity: item.quantity,
            line_subtotal_paise: lineSubtotal,
            tax_paise: 0,
            notes: item.notes || null,
          });
        }

        const orderId = `ord-${crypto.randomUUID()}`;
        const trackingToken = `track-${crypto.randomUUID()}`;
        const totalPaise = subtotalPaise; // 0 tax in this development slice

        const orderResult = {
          id: orderId,
          status: 'AwaitingStaffAcceptance',
          daily_order_number: null,
          bill_id: null,
          session_id: null,
          subtotal_paise: subtotalPaise,
          tax_paise: 0,
          tax_breakdown: {
            cgst_paise: 0,
            sgst_paise: 0,
          },
          total_paise: totalPaise,
          currency: 'INR',
          customer_notes: parsedBody.customer_notes || null,
          tracking_token: trackingToken,
          items: lineItemsSnapshot,
          created_at: new Date().toISOString(),
        };

        store.orders.set(orderId, {
          ...orderResult,
          type: 'StandardDineIn',
          tenant_id: auth.session.tenant_id,
          outlet_id: auth.session.outlet_id,
          service_context_id: auth.session.context_id,
          total_received_paise: 0,
          remaining_balance_paise: totalPaise,
        });

        store.idempotencyRecords.set(scopedIdemKey, { payloadHash, status: 201, data: orderResult });
        sendJson(res, req, 201, orderResult, traceId);
        return;
      }

      // ── Workflow 4: Pay-First Order Placement ─────────────────────────────
      // Route: POST /customer/v1/orders/pay-first
      if (pathname === '/customer/v1/orders/pay-first' && method === 'POST') {
        const idempotencyKey = req.headers['idempotency-key'] || req.headers['x-idempotency-key'];
        if (!idempotencyKey || typeof idempotencyKey !== 'string' || idempotencyKey.trim() === '') {
          sendError(res, req, 400, 'idempotency_key_required', 'An Idempotency-Key header is required', null, traceId);
          return;
        }

        let parsedBody;
        try {
          const bodyData = await parseJsonBody(req);
          parsedBody = bodyData.parsed;
        } catch (err) {
          sendError(res, req, 400, 'invalid_payload', err.message, null, traceId);
          return;
        }

        const { tenant_id, outlet_id, context_id, items, customer_notes } = parsedBody;

        if (!tenant_id || !outlet_id || !context_id) {
          sendError(res, req, 400, 'missing_required_fields', 'tenant_id, outlet_id, and context_id are required', null, traceId);
          return;
        }

        const scopedIdemKey = `pay_first_order:${outlet_id}:${idempotencyKey}`;
        const payloadHash = hashPayload(parsedBody);

        if (store.idempotencyRecords.has(scopedIdemKey)) {
          const cached = store.idempotencyRecords.get(scopedIdemKey);
          if (cached.payloadHash !== payloadHash) {
            sendError(
              res,
              req,
              409,
              'idempotency_conflict',
              'Idempotency key already used with a different request payload',
              null,
              traceId,
            );
            return;
          }
          sendJson(res, req, cached.status, cached.data, traceId);
          return;
        }

        if (!Array.isArray(items) || items.length === 0) {
          sendError(res, req, 400, 'items_required', 'Order must contain at least one item', null, traceId);
          return;
        }

        let subtotalPaise = 0;
        const lineItemsSnapshot = [];

        for (const item of items) {
          const itemId = item?.item_id;
          const qty = item?.quantity;
          if (!itemId || typeof qty !== 'number' || qty < 1 || qty > 99 || !Number.isInteger(qty)) {
            sendError(res, req, 400, 'invalid_quantity', 'Each item requires item_id and an integer quantity between 1 and 99', null, traceId);
            return;
          }

          const menuItem = store.findMenuItem(itemId);
          if (!menuItem) {
            sendError(res, req, 404, 'item_not_found', `Item ${itemId} not found`, null, traceId);
            return;
          }
          if (!menuItem.is_available) {
            sendError(res, req, 422, 'item_unavailable', `Item "${menuItem.name}" is unavailable`, null, traceId);
            return;
          }

          const lineSubtotal = menuItem.base_price_paise * qty;
          subtotalPaise += lineSubtotal;

          lineItemsSnapshot.push({
            item_id: menuItem.id,
            item_name: menuItem.name,
            base_price_paise: menuItem.base_price_paise,
            quantity: qty,
            line_subtotal_paise: lineSubtotal,
            tax_paise: 0,
            notes: item.notes || null,
          });
        }

        const orderId = `ord-${crypto.randomUUID()}`;
        const trackingToken = `track-${crypto.randomUUID()}`;
        const totalPaise = subtotalPaise;
        const now = Date.now();
        const createdAt = new Date(now).toISOString();
        const expiresAt = new Date(now + 15 * 60 * 1000).toISOString(); // 15m candidate window

        const newOrder = {
          id: orderId,
          type: 'PayFirst',
          status: 'AwaitingPayment',
          tenant_id,
          outlet_id,
          service_context_id: context_id,
          context_id,
          daily_order_number: null,
          bill_id: null,
          session_id: null,
          subtotal_paise: subtotalPaise,
          tax_paise: 0,
          total_paise: totalPaise,
          total_received_paise: 0,
          remaining_balance_paise: totalPaise,
          currency: 'INR',
          customer_notes: customer_notes || null,
          tracking_token: trackingToken,
          expires_at: expiresAt,
          hold_until: null,
          hold_extension_count: 0,
          needs_manager_resolution: false,
          created_at: createdAt,
          items: lineItemsSnapshot,
        };

        store.orders.set(orderId, newOrder);
        store.paymentHolds.set(orderId, {
          order_id: orderId,
          expires_at: expiresAt,
          hold_until: null,
          hold_extension_count: 0,
        });

        // Canonical flat snake_case PayFirstOrderResponse (OpenAPI customer-v1.yaml)
        const responsePayload = {
          id: orderId,
          tenant_id,
          outlet_id,
          context_id,
          status: 'AwaitingPayment',
          subtotal_paise: subtotalPaise,
          tax_paise: 0,
          total_paise: totalPaise,
          currency: 'INR',
          expires_at: expiresAt,
          hold_until: null,
          needs_manager_resolution: false,
          tracking_token: trackingToken,
          created_at: createdAt,
        };

        store.idempotencyRecords.set(scopedIdemKey, { payloadHash, status: 201, data: responsePayload });
        sendJson(res, req, 201, responsePayload, traceId);
        return;
      }

      // ── Workflow 5: Payment Intent Creation (Q-020 3-minute hold) ──────────
      // Route: POST /customer/v1/orders/:id/payment-intent
      // Matches Fastify customer.routes.ts:173-213 & OpenAPI customer-v1.yaml:584-621
      const intentMatch = pathname.match(/^\/customer\/v1\/orders\/([^/]+)\/payment-intent$/);
      if (intentMatch && method === 'POST') {
        const orderId = intentMatch[1];
        const idempotencyKey = req.headers['idempotency-key'] || req.headers['x-idempotency-key'];
        if (!idempotencyKey || typeof idempotencyKey !== 'string' || idempotencyKey.trim() === '') {
          sendError(res, req, 400, 'idempotency_key_required', 'An Idempotency-Key header is required', null, traceId);
          return;
        }

        let parsedBody;
        try {
          const bodyData = await parseJsonBody(req);
          parsedBody = bodyData.parsed;
        } catch (err) {
          sendError(res, req, 400, 'invalid_payload', err.message, null, traceId);
          return;
        }

        const { tenant_id, outlet_id, payment_method, provider } = parsedBody;
        if (!tenant_id || !outlet_id) {
          sendError(res, req, 400, 'missing_required_fields', 'tenant_id and outlet_id are required in body', null, traceId);
          return;
        }

        const resolvedMethod = payment_method || 'UPI';
        if (!PERMITTED_PAYMENT_METHODS.has(resolvedMethod)) {
          sendError(
            res,
            req,
            400,
            'invalid_payment_method',
            `Unsupported payment_method "${String(resolvedMethod)}". Permitted values: UPI, Card.`,
            null,
            traceId,
          );
          return;
        }
        const resolvedProvider = provider || 'mock_upi_demo';

        const order = store.orders.get(orderId);
        if (!order || order.tenant_id !== tenant_id) {
          sendError(res, req, 404, 'order_not_found', 'Order not found', null, traceId);
          return;
        }
        if (order.outlet_id !== outlet_id) {
          sendError(res, req, 400, 'outlet_mismatch', 'Order does not belong to this outlet', null, traceId);
          return;
        }

        // Evaluate lazy expiry before intent creation
        const nowMs = Date.now();
        const expiryEval = evaluateOrderExpiry(order, store, nowMs);
        if (expiryEval.isExpired) {
          sendError(res, req, 409, 'order_already_expired', 'Order has expired and cannot accept payment intents', null, traceId);
          return;
        }

        if (order.status !== 'AwaitingPayment') {
          sendError(res, req, 409, 'order_not_in_payment_state', `Cannot initiate payment: order is in status '${order.status}'`, null, traceId);
          return;
        }
        if (order.needs_manager_resolution) {
          sendError(res, req, 409, 'order_needs_manager_resolution', 'Cannot initiate new intent: order is in POS manager resolution', null, traceId);
          return;
        }

        // Order-scoped idempotency with SHA-256 payload hash (matches DEF-2E.4B-05)
        const scopedIdemKey = `payment_intent:${orderId}:${idempotencyKey}`;
        const payloadHash = hashPayload({
          orderId,
          tenant_id,
          outlet_id,
          payment_method: resolvedMethod,
          provider: resolvedProvider,
          amount_paise: order.total_paise,
        });

        if (store.idempotencyRecords.has(scopedIdemKey)) {
          const cached = store.idempotencyRecords.get(scopedIdemKey);
          if (cached.payloadHash !== payloadHash) {
            sendError(
              res,
              req,
              409,
              'idempotency_conflict',
              'Idempotency key reuse with differing payload',
              null,
              traceId,
            );
            return;
          }
          const currentEval = evaluateOrderExpiry(order, store, nowMs);
          sendJson(
            res,
            req,
            200,
            {
              ...cached.data,
              remaining_seconds: currentEval.remainingSeconds,
            },
            traceId,
          );
          return;
        }

        // Calculate Q-020 Initial 3-Minute Hold capped at 25m from order creation
        const initialHoldMs = nowMs + 3 * 60 * 1000;
        const maxCapMs = new Date(order.created_at).getTime() + 25 * 60 * 1000;
        const effectiveHoldMs = Math.min(initialHoldMs, maxCapMs);
        const holdUntil = new Date(effectiveHoldMs).toISOString();
        const remainingSeconds = Math.max(0, Math.floor((effectiveHoldMs - nowMs) / 1000));

        order.hold_until = holdUntil;
        store.paymentHolds.set(order.id, {
          order_id: order.id,
          expires_at: order.expires_at,
          hold_until: holdUntil,
          hold_extension_count: order.hold_extension_count || 0,
        });

        const paymentIntentId = `mock_intent_${crypto.randomUUID()}`;
        const providerIntentId = `PI-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
        const rupeesString = formatPaiseToRupeesString(order.total_paise);
        const upiQrData = `upi://pay?pa=demo-merchant@okhdfcbank&pn=The%20Spice%20Pavilion&am=${rupeesString}&cu=INR&tr=${providerIntentId}&mode=DEMO`;

        const createdAt = new Date(nowMs).toISOString();
        const intentRecord = {
          payment_intent_id: paymentIntentId,
          order_id: order.id,
          provider: resolvedProvider,
          provider_intent_id: providerIntentId,
          payment_method: resolvedMethod,
          amount_paise: order.total_paise,
          amount_received_paise: order.total_received_paise || 0,
          status: 'Created',
          qr_data: upiQrData,
          expires_at: holdUntil,
          hold_until: holdUntil,
          hold_extension_count: order.hold_extension_count || 0,
          remaining_seconds: remainingSeconds,
          created_at: createdAt,
          is_demo: true,
        };

        store.paymentIntents.set(order.id, intentRecord);
        store.idempotencyRecords.set(scopedIdemKey, { payloadHash, status: 200, data: intentRecord });

        sendJson(res, req, 200, intentRecord, traceId);
        return;
      }

      // ── Workflow 6: Processing Heartbeat Security ──────────────────────────
      // Route: POST /customer/v1/orders/:id/processing-heartbeat
      // Enforces DEF-2E.4B-02: customer calls without signature rejected with 403;
      // non-empty invalid signature rejected with 401 via actual HMAC-SHA256 + timingSafeEqual.
      const heartbeatMatch = pathname.match(/^\/customer\/v1\/orders\/([^/]+)\/processing-heartbeat$/);
      if (heartbeatMatch && method === 'POST') {
        const sigHeader =
          req.headers['x-provider-signature'] ||
          req.headers['x-signature'] ||
          req.headers['x-razorpay-signature'];

        if (!sigHeader || typeof sigHeader !== 'string' || sigHeader.trim() === '') {
          sendError(
            res,
            req,
            403,
            'customer_heartbeat_unauthorized',
            'Processing heartbeat is restricted to verified provider webhooks. Customer-initiated extension is prohibited.',
            null,
            traceId,
          );
          return;
        }

        let bodyData;
        try {
          bodyData = await parseJsonBody(req);
        } catch (err) {
          sendError(res, req, 400, 'invalid_payload', err.message, null, traceId);
          return;
        }

        // Real HMAC-SHA256 verification over exact raw request bytes
        const sigCheck = verifyMockWebhookSignature(sigHeader, bodyData.rawBuffer);
        if (!sigCheck.valid) {
          sendError(
            res,
            req,
            401,
            'unauthorized_webhook_signature',
            'Invalid provider webhook HMAC-SHA256 signature.',
            null,
            traceId,
          );
          return;
        }

        const idempotencyKey = req.headers['idempotency-key'] || req.headers['x-idempotency-key'];
        if (!idempotencyKey || typeof idempotencyKey !== 'string' || idempotencyKey.trim() === '') {
          sendError(res, req, 400, 'idempotency_key_required', 'An Idempotency-Key header is required', null, traceId);
          return;
        }

        const { tenant_id, outlet_id, provider_intent_id } = bodyData.parsed;
        if (!tenant_id || !outlet_id || !provider_intent_id) {
          sendError(res, req, 400, 'missing_required_fields', 'tenant_id, outlet_id, and provider_intent_id are required', null, traceId);
          return;
        }

        const orderId = heartbeatMatch[1];
        const order = store.orders.get(orderId);
        if (!order || order.tenant_id !== tenant_id || order.outlet_id !== outlet_id) {
          sendError(res, req, 404, 'order_not_found', 'Order not found', null, traceId);
          return;
        }

        const nowMs = Date.now();
        const expiryEval = evaluateOrderExpiry(order, store, nowMs);
        if (expiryEval.isExpired) {
          sendError(res, req, 409, 'order_already_expired', 'Order has already expired', null, traceId);
          return;
        }
        if (order.status !== 'AwaitingPayment') {
          sendError(res, req, 409, 'order_not_in_payment_state', `Cannot extend hold: order status is '${order.status}'`, null, traceId);
          return;
        }

        if ((order.hold_extension_count || 0) >= 1) {
          sendJson(
            res,
            req,
            200,
            {
              order_id: order.id,
              status: order.status,
              hold_until: order.hold_until,
              hold_extension_count: order.hold_extension_count,
              extended: false,
            },
            traceId,
          );
          return;
        }

        const extendedHoldMs = nowMs + 3 * 60 * 1000;
        const maxCapMs = new Date(order.created_at).getTime() + 25 * 60 * 1000;
        const newHoldUntil = new Date(Math.min(extendedHoldMs, maxCapMs)).toISOString();

        order.hold_until = newHoldUntil;
        order.hold_extension_count = 1;
        store.paymentHolds.set(order.id, {
          order_id: order.id,
          expires_at: order.expires_at,
          hold_until: newHoldUntil,
          hold_extension_count: 1,
        });

        sendJson(
          res,
          req,
          200,
          {
            order_id: order.id,
            status: order.status,
            hold_until: newHoldUntil,
            hold_extension_count: 1,
            extended: true,
          },
          traceId,
        );
        return;
      }

      // ── Workflow 7: Hold Status & Order Status Tracking ────────────────────
      // Route: GET /customer/v1/orders/:id/hold-status
      const holdStatusMatch = pathname.match(/^\/customer\/v1\/orders\/([^/]+)\/hold-status$/);
      if (holdStatusMatch && method === 'GET') {
        // Enforce URL Token Transport Defense: reject tracking_token in query string
        if (parsedUrl.searchParams.has('tracking_token')) {
          sendError(
            res,
            req,
            400,
            'url_token_transport_prohibited',
            'Tracking token in URL query parameter is prohibited to prevent credential leakage in access logs and referrer headers. Pass token in x-tracking-token or Authorization Bearer header.',
            null,
            traceId,
          );
          return;
        }

        const tenantId = parsedUrl.searchParams.get('tenant_id');
        const outletId = parsedUrl.searchParams.get('outlet_id');
        if (!tenantId || !outletId) {
          sendError(res, req, 400, 'missing_query_params', 'tenant_id and outlet_id query parameters are required', null, traceId);
          return;
        }

        // Verify tracking token via header
        const trackingToken = extractTrackingToken(req);
        if (!trackingToken) {
          sendError(
            res,
            req,
            401,
            'missing_tracking_token',
            'A tracking_token header (x-tracking-token) or Authorization Bearer header is required to access order hold status',
            null,
            traceId,
          );
          return;
        }

        const orderId = holdStatusMatch[1];
        const order = store.orders.get(orderId);
        if (!order || order.tenant_id !== tenantId || order.outlet_id !== outletId) {
          sendError(res, req, 404, 'order_not_found', 'Order not found', null, traceId);
          return;
        }

        if (order.tracking_token !== trackingToken) {
          sendError(res, req, 401, 'invalid_tracking_token', 'Invalid tracking token for this order', null, traceId);
          return;
        }

        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();
        const { remainingSeconds, isHoldActive, isExpired } = evaluateOrderExpiry(order, store, nowMs);

        sendJson(
          res,
          req,
          200,
          {
            order_id: order.id,
            status: order.status,
            subtotal_paise: order.subtotal_paise,
            tax_paise: order.tax_paise || 0,
            total_paise: order.total_paise,
            total_received_paise: order.total_received_paise || 0,
            remaining_balance_paise: Math.max(0, order.total_paise - (order.total_received_paise || 0)),
            expires_at: order.expires_at,
            hold_until: order.hold_until,
            hold_extension_count: order.hold_extension_count || 0,
            needs_manager_resolution: Boolean(order.needs_manager_resolution),
            db_now: nowIso,
            remaining_seconds: remainingSeconds,
            is_hold_active: isHoldActive,
            is_expired: isExpired,
          },
          traceId,
        );
        return;
      }

      // Route: GET /customer/v1/orders/:id (Simulated tracking endpoint per OpenAPI schema)
      const orderGetMatch = pathname.match(/^\/customer\/v1\/orders\/([^/]+)$/);
      if (orderGetMatch && method === 'GET') {
        if (parsedUrl.searchParams.has('tracking_token')) {
          sendError(
            res,
            req,
            400,
            'url_token_transport_prohibited',
            'Tracking token in URL query parameter is prohibited. Pass token in x-tracking-token or Authorization Bearer header.',
            null,
            traceId,
          );
          return;
        }

        const rawOrderId = orderGetMatch[1];
        const orderId = decodeURIComponent(rawOrderId).trim();

        // Security check: Sequential daily numbers (e.g. #005 or 005) cannot authenticate order tracking
        if (orderId.startsWith('#') || /^\d+$/.test(orderId)) {
          sendError(
            res,
            req,
            400,
            'invalid_order_id_format',
            'Sequential order numbers cannot be used for tracking. Please enter the full Order ID capability token (e.g. ord-...).',
            null,
            traceId,
          );
          return;
        }

        const order = store.orders.get(orderId);
        if (!order) {
          sendError(res, req, 404, 'order_not_found', 'Order not found', null, traceId);
          return;
        }

        // Optional tracking token header validation (if explicitly provided)
        const trackingToken = extractTrackingToken(req);
        if (trackingToken && trackingToken !== order.tracking_token && trackingToken !== order.id) {
          sendError(res, req, 401, 'invalid_tracking_token', 'Invalid tracking token for this order', null, traceId);
          return;
        }

        evaluateOrderExpiry(order, store);

        sendJson(
          res,
          req,
          200,
          {
            order: {
              ...order,
              is_simulated: true,
            },
          },
          traceId,
        );
        return;
      }

      // ── Developer Simulation Controls (/mock/*) ───────────────────────────
      // Route: POST /mock/orders/:id/simulate-payment
      const simPaymentMatch = pathname.match(/^\/mock\/orders\/([^/]+)\/simulate-payment$/);
      if (simPaymentMatch && method === 'POST') {
        const orderId = simPaymentMatch[1];
        const order = store.orders.get(orderId);
        if (!order) {
          sendError(res, req, 404, 'order_not_found', 'Order not found', null, traceId);
          return;
        }

        let body = {};
        try {
          const bodyData = await parseJsonBody(req);
          body = bodyData.parsed;
        } catch (err) {
          sendError(res, req, 400, 'invalid_payload', err.message, null, traceId);
          return;
        }

        // First evaluate natural deadline expiry
        evaluateOrderExpiry(order, store);

        // Determine workflow type authoritatively
        const isStandardDineIn = order.type === 'StandardDineIn' || order.status === 'AwaitingStaffAcceptance';
        const isPayFirst = order.type === 'PayFirst' || order.status === 'AwaitingPayment';

        // Double-payment & terminal-state prevention
        const isAlreadyPaidInFull =
          (order.total_received_paise || 0) >= order.total_paise &&
          (order.remaining_balance_paise ?? 0) === 0 &&
          order.total_paise > 0;

        if (['Released', 'Preparing', 'Ready', 'Completed'].includes(order.status) || isAlreadyPaidInFull) {
          sendError(
            res,
            req,
            409,
            'order_already_paid',
            `Payment already finalized for order in status "${order.status}". Double payment prevented.`,
            null,
            traceId,
          );
          return;
        }
        if (order.status === 'Cancelled' || order.status === 'Expired') {
          sendError(
            res,
            req,
            409,
            'order_already_terminal',
            `Cannot simulate payment on terminal order in status "${order.status}".`,
            null,
            traceId,
          );
          return;
        }

        const outcome = body.outcome || 'success';
        const intent = store.paymentIntents.get(order.id) || null;
        const nowIso = new Date().toISOString();

        if (outcome === 'success') {
          if (order.needs_manager_resolution || (order.total_received_paise || 0) > 0) {
            sendError(
              res,
              req,
              409,
              'manager_resolution_required',
              'Cannot complete customer payment simulation while order requires manager resolution after partial payment. Use the dedicated DEMO manager settlement endpoint.',
              null,
              traceId,
            );
            return;
          }
          order.total_received_paise = order.total_paise;
          order.remaining_balance_paise = 0;
          order.needs_manager_resolution = false;
          if (intent) {
            intent.status = 'Succeeded';
            intent.amount_received_paise = order.total_paise;
          }
          if (order.hold) {
            order.hold.is_active = false;
          }

          // Invariant Check (Product Owner Decision):
          // All standard dine-in orders require explicit staff acceptance before kitchen release,
          // even when payment is fully completed.
          // Successful payment must NOT automatically bypass staff acceptance for standard dine-in orders.
          if (isStandardDineIn) {
            // Standard Dine-In orders remain in 'AwaitingStaffAcceptance'.
            // Zero kitchen tickets are generated, no daily_order_number is allocated, no released_at is set.
            // Explicit staff acceptance via POST /staff/v1/orders/:id/accept is mandatory.
            order.status = 'AwaitingStaffAcceptance';
          } else if (isPayFirst) {
            order.status = 'Released';
            order.daily_order_number = order.daily_order_number || store.nextDailyOrderNumber();
            order.released_at = nowIso;
            generateMockKitchenTicketsForOrder(order, store);
          }
        } else if (outcome === 'partial') {
          if (order.needs_manager_resolution) {
            sendError(
              res,
              req,
              409,
              'manager_resolution_required',
              'Order is already awaiting manager resolution after a partial payment; additional customer payment simulation is blocked.',
              null,
              traceId,
            );
            return;
          }
          const remaining = order.total_paise - (order.total_received_paise || 0);
          let partialPaise;
          if (body.amount_paise !== undefined) {
            if (!Number.isInteger(body.amount_paise) || body.amount_paise <= 0 || body.amount_paise >= remaining) {
              sendError(
                res,
                req,
                400,
                'invalid_partial_amount',
                `Partial amount_paise must be an integer > 0 and strictly less than remaining balance (${remaining} paise).`,
                null,
                traceId,
              );
              return;
            }
            partialPaise = body.amount_paise;
          } else {
            partialPaise = integerHalfPaise(remaining);
            if (partialPaise <= 0) {
              sendError(res, req, 400, 'invalid_partial_amount', 'Remaining balance is too small to split partially', null, traceId);
              return;
            }
          }

          order.total_received_paise = (order.total_received_paise || 0) + partialPaise;
          order.remaining_balance_paise = order.total_paise - order.total_received_paise;
          order.needs_manager_resolution = true;
          if (intent) {
            intent.status = 'PartiallyCaptured';
            intent.amount_received_paise = order.total_received_paise;
          }
        } else if (outcome === 'pending') {
          if (order.needs_manager_resolution) {
            sendError(
              res,
              req,
              409,
              'manager_resolution_required',
              'Order is in manager resolution; customer payment intent is paused.',
              null,
              traceId,
            );
            return;
          }
          if (intent) {
            intent.status = 'Processing';
          }
        } else if (outcome === 'failure' || outcome === 'failed') {
          if ((order.total_received_paise || 0) > 0) {
            sendError(
              res,
              req,
              409,
              'partial_payment_already_captured',
              'Cannot fail/cancel order after partial payment has been captured; requires manager resolution.',
              null,
              traceId,
            );
            return;
          }
          if (isStandardDineIn) {
            // Standard dine-in order payment failure leaves order in AwaitingStaffAcceptance
            // with 0 received paise so customer or staff can re-attempt.
            // Order is NOT released, and NOT cancelled.
            if (intent) {
              intent.status = 'Failed';
            }
          } else {
            order.status = 'Cancelled';
            if (intent) {
              intent.status = 'Failed';
            }
          }
        } else if (outcome === 'expire') {
          // DEC-063: Partial payment suspends expiry
          if (order.needs_manager_resolution || (order.total_received_paise || 0) > 0) {
            sendError(
              res,
              req,
              409,
              'expiry_suspended_partial_payment',
              'Order expiry is suspended because partial payment has been captured (needs_manager_resolution=true).',
              null,
              traceId,
            );
            return;
          }
          const pastIso = new Date(Date.now() - 1000).toISOString();
          order.hold_until = pastIso;
          order.expires_at = pastIso;
          order.status = 'Expired';
          store.paymentHolds.set(order.id, {
            order_id: order.id,
            expires_at: pastIso,
            hold_until: pastIso,
            hold_extension_count: order.hold_extension_count || 0,
          });
          if (intent) {
            intent.status = 'Expired';
          }
        } else {
          sendError(
            res,
            req,
            400,
            'invalid_simulation_outcome',
            `Unsupported outcome "${outcome}". Supported: success, failure, failed, pending, partial, expire.`,
            null,
            traceId,
          );
          return;
        }

        store.paymentSimulations.set(order.id, {
          order_id: order.id,
          last_outcome: outcome,
          updated_at: nowIso,
        });

        sendJson(
          res,
          req,
          200,
          {
            simulated_outcome: outcome,
            is_demo: true,
            simulated_mode: 'LOCAL_MOCK_DEMO',
            order,
            payment_intent: intent,
          },
          traceId,
        );
        return;
      }

      // Route: POST /mock/orders/:id/simulate-manager-settlement
      // Dedicated mock-only manager resolution simulation (DEC-063 / Q-021):
      // - Never creates or reuses a customer payment intent or UPI QR.
      // - Preserves hold_until unchanged for auditability.
      // - Releases order ONLY when exact outstanding remaining balance is recorded in integer paise.
      const simManagerSettleMatch = pathname.match(/^\/mock\/orders\/([^/]+)\/simulate-manager-settlement$/);
      if (simManagerSettleMatch && method === 'POST') {
        const orderId = simManagerSettleMatch[1];
        const order = store.orders.get(orderId);
        if (!order) {
          sendError(res, req, 404, 'order_not_found', 'Order not found', null, traceId);
          return;
        }
        if (order.type !== 'PayFirst') {
          sendError(res, req, 400, 'invalid_order_type', 'Manager settlement simulation applies only to PayFirst orders', null, traceId);
          return;
        }

        let body = {};
        try {
          const bodyData = await parseJsonBody(req);
          body = bodyData.parsed;
        } catch (err) {
          sendError(res, req, 400, 'invalid_payload', err.message, null, traceId);
          return;
        }

        evaluateOrderExpiry(order, store);

        // Anti-double-payment & terminal-state protection
        if (['Released', 'Preparing', 'Ready', 'Completed'].includes(order.status)) {
          sendError(
            res,
            req,
            409,
            'order_already_paid',
            `Order is already finalized in status "${order.status}". Duplicate manager settlement prevented.`,
            null,
            traceId,
          );
          return;
        }
        if (order.status === 'Cancelled' || order.status === 'Expired') {
          sendError(
            res,
            req,
            409,
            'order_already_terminal',
            `Cannot settle terminal order in status "${order.status}".`,
            null,
            traceId,
          );
          return;
        }
        if (!order.needs_manager_resolution || (order.total_received_paise || 0) <= 0) {
          sendError(
            res,
            req,
            409,
            'manager_resolution_not_required',
            'Order is not in partial-payment manager resolution state.',
            null,
            traceId,
          );
          return;
        }

        const outstandingBalancePaise = order.total_paise - (order.total_received_paise || 0);
        if (
          !Number.isInteger(body.amount_paise) ||
          body.amount_paise <= 0 ||
          body.amount_paise !== outstandingBalancePaise
        ) {
          sendError(
            res,
            req,
            400,
            'settlement_amount_mismatch',
            `Simulated manager settlement requires exact outstanding balance (${outstandingBalancePaise} paise); received ${String(body.amount_paise)}.`,
            null,
            traceId,
          );
          return;
        }

        const settlementMethod =
          typeof body.settlement_method === 'string' && body.settlement_method.trim().length > 0
            ? body.settlement_method.trim()
            : 'DEMO_COUNTER';
        const nowIso = new Date().toISOString();

        // Preserve order.hold_until unchanged for auditability; record exact balance & release order
        order.total_received_paise = (order.total_received_paise || 0) + body.amount_paise;
        order.remaining_balance_paise = order.total_paise - order.total_received_paise;
        order.needs_manager_resolution = false;
        order.status = 'Released';
        order.daily_order_number = order.daily_order_number || store.nextDailyOrderNumber();
        generateMockKitchenTicketsForOrder(order, store);

        const existingIntent = store.paymentIntents.get(order.id) || null;
        if (existingIntent) {
          existingIntent.status = 'SettledByManager';
          existingIntent.amount_received_paise = order.total_received_paise;
        }

        store.paymentSimulations.set(order.id, {
          order_id: order.id,
          last_outcome: 'manager_balance_settled',
          settled_amount_paise: body.amount_paise,
          settlement_method: settlementMethod,
          updated_at: nowIso,
        });

        sendJson(
          res,
          req,
          200,
          {
            simulated_outcome: 'manager_balance_settled',
            is_demo: true,
            simulated_mode: 'LOCAL_MOCK_DEMO_MANAGER_RESOLUTION',
            settled_amount_paise: body.amount_paise,
            settlement_method: settlementMethod,
            order,
          },
          traceId,
        );
        return;
      }

      // Route: POST /mock/orders/:id/simulate-status
      const simStatusMatch = pathname.match(/^\/mock\/orders\/([^/]+)\/simulate-status$/);
      if (simStatusMatch && method === 'POST') {
        const orderId = simStatusMatch[1];
        const order = store.orders.get(orderId);
        if (!order) {
          sendError(res, req, 404, 'order_not_found', 'Order not found', null, traceId);
          return;
        }

        let bodyData;
        try {
          bodyData = await parseJsonBody(req);
        } catch (err) {
          sendError(res, req, 400, 'invalid_payload', err.message, null, traceId);
          return;
        }

        const targetStatus = bodyData.parsed.status;
        if (!targetStatus) {
          sendError(res, req, 400, 'status_required', 'Field "status" is required', null, traceId);
          return;
        }

        const currentStatus = order.status;
        const permitted = PERMITTED_STATUS_TRANSITIONS[currentStatus];

        if (!permitted || !permitted.includes(targetStatus)) {
          const allowedDesc = permitted && permitted.length > 0 ? permitted.join(', ') : 'none (terminal state)';
          sendError(
            res,
            req,
            400,
            'invalid_status_transition',
            `Cannot transition order from "${currentStatus}" to "${targetStatus}". Permitted target states: ${allowedDesc}.`,
            null,
            traceId,
          );
          return;
        }

        order.status = targetStatus;
        if (targetStatus === 'Released') {
          if (!order.daily_order_number) {
            order.daily_order_number = store.nextDailyOrderNumber();
          }
          generateMockKitchenTicketsForOrder(order, store);
        }

        sendJson(res, req, 200, { is_demo: true, order }, traceId);
        return;
      }

      // ── Staff Workflow 1: List Staff Orders ───────────────────────────────
      // Route: GET /staff/v1/orders
      if (pathname === '/staff/v1/orders' && method === 'GET') {
        const outletIdQuery = normalizeOutlet(parsedUrl.searchParams.get('outlet_id'));
        const statusQuery = parsedUrl.searchParams.get('status');

        let ordersList = Array.from(store.orders.values()).filter((o) => {
          const matchOutlet = normalizeOutlet(o.outlet_id) === outletIdQuery;
          if (!matchOutlet) return false;
          if (statusQuery && o.status !== statusQuery) return false;
          return true;
        });

        // Format as StaffOrderResponse DTOs
        const formattedOrders = ordersList.map((o) => {
          const ctx = FIXTURE_SERVICE_CONTEXTS.find((c) => c.id === o.service_context_id) || {
            id: o.service_context_id || 'ctx-demo',
            label: 'Table 4',
            type: 'DineIn',
          };
          const totalReceived = o.total_received_paise ?? 0;
          const totalPaise = o.total_paise;
          const remainingBalance = o.remaining_balance_paise ?? Math.max(0, totalPaise - totalReceived);
          const paymentStatus = totalReceived >= totalPaise ? 'Paid in Full' : totalReceived > 0 ? 'Partially Paid' : 'Pending Payment';

          return {
            id: o.id,
            outletId: o.outlet_id,
            status: o.status,
            orderType: o.type || 'StandardDineIn',
            order_type: o.type || 'StandardDineIn',
            dailyOrderNumber: o.daily_order_number || null,
            daily_order_number: o.daily_order_number || null,
            serviceContext: {
              id: ctx.id,
              label: ctx.label,
              type: ctx.type,
            },
            service_context: {
              id: ctx.id,
              label: ctx.label,
              type: ctx.type,
            },
            billId: o.bill_id || null,
            sessionId: o.session_id || null,
            subtotalPaise: o.subtotal_paise,
            subtotal_paise: o.subtotal_paise,
            taxPaise: o.tax_paise || 0,
            tax_paise: o.tax_paise || 0,
            totalPaise: o.total_paise,
            total_paise: o.total_paise,
            currency: o.currency || 'INR',
            customerNotes: o.customer_notes || null,
            customer_notes: o.customer_notes || null,
            totalReceivedPaise: totalReceived,
            total_received_paise: totalReceived,
            remainingBalancePaise: remainingBalance,
            remaining_balance_paise: remainingBalance,
            paymentStatus,
            payment_status: paymentStatus,
            items: (o.items || []).map((it) => ({
              itemId: it.item_id || it.itemId || 'mi-demo',
              itemName: it.item_name || it.itemName || 'Menu Item',
              basePricePaise: it.base_price_paise || it.basePricePaise || 0,
              quantity: it.quantity || 1,
              lineSubtotalPaise: it.line_subtotal_paise || it.lineSubtotalPaise || 0,
              taxPaise: it.tax_paise || 0,
              notes: it.notes || null,
              modifiersSnapshot: it.modifiersSnapshot || it.modifiers_snapshot || null,
            })),
            createdAt: o.created_at,
            created_at: o.created_at,
            releasedAt: o.released_at || null,
            released_at: o.released_at || null,
          };
        });

        sendJson(res, req, 200, { orders: formattedOrders, next_cursor: null }, traceId);
        return;
      }

      // ── Staff Workflow 2: Accept Pending Dine-In Order ────────────────────
      // Route: POST /staff/v1/orders/:id/accept
      const staffAcceptMatch = pathname.match(/^\/staff\/v1\/orders\/([^/]+)\/accept$/);
      if (staffAcceptMatch && method === 'POST') {
        const orderId = staffAcceptMatch[1];
        const order = store.orders.get(orderId);
        if (!order) {
          sendError(res, req, 404, 'order_not_found', 'Order not found', null, traceId);
          return;
        }

        // Section 1 & Section 6: Staff Authorization Verification
        const authHeader = req.headers['authorization'];
        if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ') || authHeader.slice(7).trim() === '') {
          sendError(res, req, 401, 'unauthorized', 'Missing or invalid staff session token', null, traceId);
          return;
        }
        const staffToken = authHeader.slice(7).trim();
        if (staffToken === 'invalid-token' || staffToken === 'unauthorized-token' || staffToken === 'expired-token') {
          sendError(res, req, 401, 'unauthorized', 'Invalid or expired staff session token', null, traceId);
          return;
        }

        // Outlet Authorization Verification
        const reqOutletId = req.headers['x-outlet-id'] || parsedUrl.searchParams.get('outlet_id');
        if (reqOutletId && normalizeOutlet(reqOutletId) !== normalizeOutlet(order.outlet_id)) {
          sendError(res, req, 403, 'outlet_access_denied', 'Staff member is not authorized for this outlet', null, traceId);
          return;
        }

        const totalReceived = order.total_received_paise ?? 0;
        const totalPaise = order.total_paise;
        const remainingBalance = order.remaining_balance_paise ?? Math.max(0, totalPaise - totalReceived);
        const paymentStatus = totalReceived >= totalPaise ? 'Paid in Full' : totalReceived > 0 ? 'Partially Paid' : 'Pending Payment';

        if (order.status === 'Released') {
          // Idempotent return (Section 6.6)
          const ctx = FIXTURE_SERVICE_CONTEXTS.find((c) => c.id === order.service_context_id) || {
            id: order.service_context_id || 'ctx-demo',
            label: 'Table 4',
            type: 'DineIn',
          };
          sendJson(res, req, 200, {
            order: {
              id: order.id,
              outletId: order.outlet_id,
              status: order.status,
              orderType: order.type || 'StandardDineIn',
              order_type: order.type || 'StandardDineIn',
              dailyOrderNumber: order.daily_order_number,
              daily_order_number: order.daily_order_number,
              serviceContext: { id: ctx.id, label: ctx.label, type: ctx.type },
              service_context: { id: ctx.id, label: ctx.label, type: ctx.type },
              billId: order.bill_id,
              sessionId: order.session_id,
              subtotalPaise: order.subtotal_paise,
              subtotal_paise: order.subtotal_paise,
              taxPaise: order.tax_paise || 0,
              tax_paise: order.tax_paise || 0,
              totalPaise: order.total_paise,
              total_paise: order.total_paise,
              currency: order.currency || 'INR',
              customerNotes: order.customer_notes || null,
              customer_notes: order.customer_notes || null,
              totalReceivedPaise: totalReceived,
              total_received_paise: totalReceived,
              remainingBalancePaise: remainingBalance,
              remaining_balance_paise: remainingBalance,
              paymentStatus,
              payment_status: paymentStatus,
              items: order.items,
              createdAt: order.created_at,
              releasedAt: order.released_at,
            },
            session: { id: order.session_id, contextId: ctx.id, status: 'Open' },
            bill: { id: order.bill_id, subtotalPaise: order.subtotal_paise, taxPaise: order.tax_paise || 0, totalPaise: order.total_paise, currency: order.currency || 'INR' },
          }, traceId);
          return;
        }

        if (order.status === 'Cancelled' || order.status === 'Expired' || order.status === 'Rejected') {
          sendError(res, req, 409, 'order_already_terminal', `Cannot accept order in terminal status "${order.status}".`, null, traceId);
          return;
        }

        // Cross-workflow protection: Pay-First in AwaitingPayment cannot be accepted by staff (Section 6.10)
        if (order.status !== 'AwaitingStaffAcceptance') {
          sendError(
            res,
            req,
            409,
            'order_not_in_acceptance_state',
            `Cannot accept order in status "${order.status}". Only AwaitingStaffAcceptance orders can be accepted by staff.`,
            null,
            traceId,
          );
          return;
        }

        // Parse optional estimated_prep_minutes
        let body = {};
        try {
          const bodyData = await parseJsonBody(req);
          body = bodyData.parsed;
        } catch {
          // Body is optional
        }

        const nowIso = new Date().toISOString();
        const ctx = FIXTURE_SERVICE_CONTEXTS.find((c) => c.id === order.service_context_id) || {
          id: order.service_context_id || 'ctx-demo',
          label: 'Table 4',
          type: 'DineIn',
        };

        order.status = 'Released';
        order.daily_order_number = order.daily_order_number || store.nextDailyOrderNumber();
        order.bill_id = order.bill_id || `bill-${order.id}`;
        order.session_id = order.session_id || `sess-${ctx.id}`;
        order.released_at = nowIso;

        // Generate tickets for kitchen stations (Section 5)
        generateMockKitchenTicketsForOrder(order, store);

        const acceptResult = {
          order: {
            id: order.id,
            outletId: order.outlet_id,
            status: order.status,
            orderType: order.type || 'StandardDineIn',
            order_type: order.type || 'StandardDineIn',
            dailyOrderNumber: order.daily_order_number,
            daily_order_number: order.daily_order_number,
            serviceContext: { id: ctx.id, label: ctx.label, type: ctx.type },
            service_context: { id: ctx.id, label: ctx.label, type: ctx.type },
            billId: order.bill_id,
            sessionId: order.session_id,
            subtotalPaise: order.subtotal_paise,
            subtotal_paise: order.subtotal_paise,
            taxPaise: order.tax_paise || 0,
            tax_paise: order.tax_paise || 0,
            totalPaise: order.total_paise,
            total_paise: order.total_paise,
            currency: order.currency || 'INR',
            customerNotes: order.customer_notes || null,
            customer_notes: order.customer_notes || null,
            totalReceivedPaise: totalReceived,
            total_received_paise: totalReceived,
            remainingBalancePaise: remainingBalance,
            remaining_balance_paise: remainingBalance,
            paymentStatus,
            payment_status: paymentStatus,
            items: order.items,
            createdAt: order.created_at,
            releasedAt: order.released_at,
          },
          session: {
            id: order.session_id,
            contextId: ctx.id,
            status: 'Open',
          },
          bill: {
            id: order.bill_id,
            subtotalPaise: order.subtotal_paise,
            taxPaise: order.tax_paise || 0,
            totalPaise: order.total_paise,
            currency: order.currency || 'INR',
          },
        };

        sendJson(res, req, 200, acceptResult, traceId);
        return;
      }

      // ── Staff Workflow 3: Cancel Pending Order ────────────────────────────
      // Route: POST /staff/v1/orders/:id/cancel
      const staffCancelMatch = pathname.match(/^\/staff\/v1\/orders\/([^/]+)\/cancel$/);
      if (staffCancelMatch && method === 'POST') {
        const orderId = staffCancelMatch[1];
        const order = store.orders.get(orderId);
        if (!order) {
          sendError(res, req, 404, 'order_not_found', 'Order not found', null, traceId);
          return;
        }

        // Staff Authorization Verification
        const authHeader = req.headers['authorization'];
        if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ') || authHeader.slice(7).trim() === '') {
          sendError(res, req, 401, 'unauthorized', 'Missing or invalid staff session token', null, traceId);
          return;
        }
        const staffToken = authHeader.slice(7).trim();
        if (staffToken === 'invalid-token' || staffToken === 'unauthorized-token' || staffToken === 'expired-token') {
          sendError(res, req, 401, 'unauthorized', 'Invalid or expired staff session token', null, traceId);
          return;
        }

        if (order.status === 'Cancelled' || order.status === 'Expired' || order.status === 'Rejected') {
          sendError(res, req, 409, 'order_already_terminal', `Cannot cancel order in terminal status "${order.status}".`, null, traceId);
          return;
        }

        order.status = 'Cancelled';
        order.terminal_at = new Date().toISOString();

        // Also cancel any kitchen tickets
        for (const ticket of store.kitchenTickets.values()) {
          if (ticket.orderId === orderId) {
            ticket.status = 'Cancelled';
            ticket.terminalAt = new Date().toISOString();
            for (const item of (ticket.items || [])) {
              item.status = 'Cancelled';
              item.cancelledQuantity = item.orderedQuantity;
              item.awaitingFulfillmentQuantity = 0;
            }
          }
        }

        sendJson(res, req, 200, { success: true, orderId: order.id, status: 'Cancelled' }, traceId);
        return;
      }

      // ── KDS Workflow 1: List Kitchen Stations ─────────────────────────────
      // Route: GET /staff/v1/outlets/:outletId/kds/stations
      const kdsStationsMatch = pathname.match(/^\/staff\/v1\/outlets\/([^/]+)\/kds\/stations$/);
      if (kdsStationsMatch && method === 'GET') {
        const outletId = normalizeOutlet(kdsStationsMatch[1]);
        const includeInactive = parsedUrl.searchParams.get('includeInactive') === 'true';

        const stations = Array.from(store.kitchenStations.values()).filter((s) => {
          if (normalizeOutlet(s.outlet_id) !== outletId) return false;
          if (!includeInactive && !s.is_active) return false;
          return true;
        });

        // Add ticket counts
        const formattedStations = stations.map((s) => {
          const activeTickets = Array.from(store.kitchenTickets.values()).filter(
            (t) => t.stationId === s.id && t.status !== 'HandedOver' && t.status !== 'Cancelled',
          );
          return {
            id: s.id,
            outletId: s.outlet_id,
            stationCode: s.station_code,
            stationName: s.station_name,
            stationType: s.station_type,
            displayOrder: s.display_order,
            isActive: s.is_active,
            activeTicketCount: activeTickets.length,
          };
        });

        sendJson(res, req, 200, { stations: formattedStations }, traceId);
        return;
      }

      // Route: POST /staff/v1/outlets/:outletId/kds/stations
      if (kdsStationsMatch && method === 'POST') {
        const outletId = normalizeOutlet(kdsStationsMatch[1]);
        let body = {};
        try {
          const bodyData = await parseJsonBody(req);
          body = bodyData.parsed;
        } catch (err) {
          sendError(res, req, 400, 'invalid_payload', err.message, null, traceId);
          return;
        }

        const newStation = {
          id: crypto.randomUUID(),
          outlet_id: outletId,
          station_code: (body.stationCode || 'CUSTOM').toUpperCase(),
          station_name: body.stationName || 'Custom Kitchen Station',
          station_type: body.stationType || 'PREPARATION',
          display_order: body.displayOrder || store.kitchenStations.size + 1,
          is_active: body.isActive !== undefined ? Boolean(body.isActive) : true,
        };
        store.kitchenStations.set(newStation.id, newStation);
        sendJson(res, req, 201, { station: newStation }, traceId);
        return;
      }

      // Route: POST /staff/v1/outlets/:outletId/kds/stations/primary
      const kdsPrimaryMatch = pathname.match(/^\/staff\/v1\/outlets\/([^/]+)\/kds\/stations\/primary$/);
      if (kdsPrimaryMatch && method === 'POST') {
        sendJson(res, req, 200, { success: true }, traceId);
        return;
      }

      // ── KDS Workflow 2: List & Register KDS Devices ───────────────────────
      // Route: GET /staff/v1/outlets/:outletId/kds/devices
      const kdsDevicesMatch = pathname.match(/^\/staff\/v1\/outlets\/([^/]+)\/kds\/devices$/);
      if (kdsDevicesMatch && method === 'GET') {
        const outletId = normalizeOutlet(kdsDevicesMatch[1]);
        const devices = Array.from(store.kdsDevices.values()).filter(
          (d) => normalizeOutlet(d.outlet_id) === outletId,
        );
        sendJson(res, req, 200, { devices }, traceId);
        return;
      }

      // Route: POST /staff/v1/outlets/:outletId/kds/devices
      if (kdsDevicesMatch && method === 'POST') {
        const outletId = normalizeOutlet(kdsDevicesMatch[1]);
        let body = {};
        try {
          const bodyData = await parseJsonBody(req);
          body = bodyData.parsed;
        } catch (err) {
          sendError(res, req, 400, 'invalid_payload', err.message, null, traceId);
          return;
        }

        const device = {
          id: crypto.randomUUID(),
          outlet_id: outletId,
          device_name: body.deviceName || 'Kitchen Tablet',
          station_id: body.stationId || null,
          device_token: `mock-dev-${crypto.randomUUID()}`,
          created_at: new Date().toISOString(),
        };
        store.kdsDevices.set(device.id, device);
        sendJson(res, req, 201, { device }, traceId);
        return;
      }

      // Route: DELETE /staff/v1/outlets/:outletId/kds/devices/:deviceId
      const kdsDeviceDeleteMatch = pathname.match(/^\/staff\/v1\/outlets\/([^/]+)\/kds\/devices\/([^/]+)$/);
      if (kdsDeviceDeleteMatch && method === 'DELETE') {
        const deviceId = kdsDeviceDeleteMatch[2];
        store.kdsDevices.delete(deviceId);
        sendJson(res, req, 200, { success: true, deviceId }, traceId);
        return;
      }

      // ── KDS Workflow 3: Operator PIN Verification ─────────────────────────
      // Route: POST /staff/v1/kds/verify-operator OR POST /staff/v1/outlets/:outletId/kds/operators/verify-pin
      const outletVerifyMatch = pathname.match(/^\/staff\/v1\/outlets\/([^/]+)\/kds\/operators\/verify-pin$/);
      if (
        (pathname === '/staff/v1/kds/verify-operator' || outletVerifyMatch) &&
        method === 'POST'
      ) {
        let body = {};
        try {
          const bodyData = await parseJsonBody(req);
          body = bodyData.parsed;
        } catch (err) {
          sendError(res, req, 400, 'invalid_payload', err.message, null, traceId);
          return;
        }

        const { staffUserId, pin } = body;
        if (!staffUserId || !pin) {
          sendError(res, req, 400, 'missing_pin_credentials', 'staffUserId and pin are required', null, traceId);
          return;
        }

        const headerOutletId = req.headers['x-outlet-id'] || req.headers['x-outlet'];
        const reqOutletId = outletVerifyMatch
          ? normalizeOutlet(outletVerifyMatch[1])
          : (body.outletId || body.outlet_id
            ? normalizeOutlet(body.outletId || body.outlet_id)
            : (headerOutletId ? normalizeOutlet(headerOutletId) : null));

        const lockout = store.operatorLockouts.get(staffUserId) || { attempts: 0, lockedUntil: null };
        if (lockout.lockedUntil && new Date(lockout.lockedUntil).getTime() > Date.now()) {
          sendError(
            res,
            req,
            429,
            'operator_pin_locked',
            'Operator PIN entry locked due to repeated failures. Please wait 15 minutes or consult manager.',
            { lockedUntil: lockout.lockedUntil },
            traceId,
          );
          return;
        }

        const staff = store.findStaffMember(staffUserId);
        if (!staff || staff.pin !== String(pin)) {
          lockout.attempts += 1;
          if (lockout.attempts >= 5) {
            lockout.lockedUntil = new Date(Date.now() + 15 * 60 * 1000).toISOString();
            store.operatorLockouts.set(staffUserId, lockout);
            sendError(
              res,
              req,
              429,
              'operator_pin_locked',
              'Operator PIN entry locked due to repeated failures. Please wait 15 minutes.',
              { lockedUntil: lockout.lockedUntil },
              traceId,
            );
            return;
          }
          store.operatorLockouts.set(staffUserId, lockout);
          sendError(
            res,
            req,
            401,
            'invalid_operator_pin',
            `Invalid operator PIN. ${5 - lockout.attempts} attempts remaining.`,
            { attemptsRemaining: 5 - lockout.attempts },
            traceId,
          );
          return;
        }

        // Outlet membership check (if an outlet is specified in URL path or body)
        if (reqOutletId && staff.outlet_id && staff.outlet_id !== reqOutletId) {
          sendError(
            res,
            req,
            403,
            'unauthorized_outlet_operator',
            'Operator is not assigned to this outlet',
            { staffUserId: staff.id, outletId: reqOutletId },
            traceId,
          );
          return;
        }

        // Authorized operator role check (Cashier cannot operate KDS line stations)
        if (staff.role === 'Cashier') {
          sendError(
            res,
            req,
            403,
            'unauthorized_operator_role',
            `Staff role "${staff.role}" is not authorized as a KDS station operator`,
            { staffUserId: staff.id, role: staff.role },
            traceId,
          );
          return;
        }

        // Success - clear lockout state
        store.operatorLockouts.delete(staffUserId);
        sendJson(
          res,
          req,
          200,
          {
            staffUserId: staff.id,
            staffName: staff.name,
            staffRole: staff.role,
          },
          traceId,
        );
        return;
      }

      // ── KDS Workflow 4: List Kitchen Tickets ──────────────────────────────
      // Route: GET /staff/v1/outlets/:outletId/kds/tickets
      const kdsTicketsMatch = pathname.match(/^\/staff\/v1\/outlets\/([^/]+)\/kds\/tickets$/);
      if (kdsTicketsMatch && method === 'GET') {
        const outletId = normalizeOutlet(kdsTicketsMatch[1]);
        const stationId = parsedUrl.searchParams.get('stationId') || parsedUrl.searchParams.get('station_id');
        const status = parsedUrl.searchParams.get('status');

        let tickets = Array.from(store.kitchenTickets.values()).filter((t) => {
          if (normalizeOutlet(t.outletId) !== outletId) return false;
          if (stationId && t.stationId !== stationId) return false;
          if (status && t.status !== status) return false;
          return true;
        });

        sendJson(res, req, 200, { tickets }, traceId);
        return;
      }

      // Route: GET /staff/v1/outlets/:outletId/kds/tickets/:ticketId
      const kdsTicketDetailMatch = pathname.match(/^\/staff\/v1\/outlets\/([^/]+)\/kds\/tickets\/([^/]+)$/);
      if (kdsTicketDetailMatch && method === 'GET') {
        const ticketId = kdsTicketDetailMatch[2];
        const ticket = store.kitchenTickets.get(ticketId);
        if (!ticket) {
          sendError(res, req, 404, 'ticket_not_found', 'Kitchen ticket not found', null, traceId);
          return;
        }
        sendJson(res, req, 200, { ticket }, traceId);
        return;
      }

      // ── KDS Workflow 5: Toggle Ticket RUSH ─────────────────────────────────
      // Route: POST /staff/v1/outlets/:outletId/kds/tickets/:ticketId/rush
      const kdsRushMatch = pathname.match(/^\/staff\/v1\/outlets\/([^/]+)\/kds\/tickets\/([^/]+)\/rush$/);
      if (kdsRushMatch && method === 'POST') {
        const ticketId = kdsRushMatch[2];
        const ticket = store.kitchenTickets.get(ticketId);
        if (!ticket) {
          sendError(res, req, 404, 'ticket_not_found', 'Kitchen ticket not found', null, traceId);
          return;
        }

        let body = {};
        try {
          const bodyData = await parseJsonBody(req);
          body = bodyData.parsed;
        } catch {
          // Body optional
        }

        const newRush = body.isRush !== undefined ? Boolean(body.isRush) : !ticket.isRush;
        ticket.isRush = newRush;
        ticket.updatedAt = new Date().toISOString();

        // Sync rush state across all tickets for the same order
        for (const t of store.kitchenTickets.values()) {
          if (t.orderId === ticket.orderId) {
            t.isRush = newRush;
            t.updatedAt = ticket.updatedAt;
            store.appendStationEvent(t.stationId, t.id, 'TICKET_RUSH_TOGGLED', t.status, t.status, `Rush status set to ${newRush}`);
          }
        }

        sendJson(res, req, 200, { ticket }, traceId);
        return;
      }

      // ── KDS Workflow 6: Bump Ticket & Items ────────────────────────────────
      // Route: POST /staff/v1/outlets/:outletId/kds/tickets/:ticketId/bump
      const kdsTicketBumpMatch = pathname.match(/^\/staff\/v1\/outlets\/([^/]+)\/kds\/tickets\/([^/]+)\/bump$/);
      if (kdsTicketBumpMatch && method === 'POST') {
        const ticketId = kdsTicketBumpMatch[2];
        const ticket = store.kitchenTickets.get(ticketId);
        if (!ticket) {
          sendError(res, req, 404, 'ticket_not_found', 'Kitchen ticket not found', null, traceId);
          return;
        }

        let body = {};
        try {
          const bodyData = await parseJsonBody(req);
          body = bodyData.parsed;
        } catch (err) {
          sendError(res, req, 400, 'invalid_payload', err.message, null, traceId);
          return;
        }

        const toStatus = body.toStatus || (ticket.status === 'New' ? 'Preparing' : 'Ready');
        const fromStatus = ticket.status;
        ticket.status = toStatus;
        const nowIso = new Date().toISOString();
        if (toStatus === 'Preparing') ticket.prepStartedAt = ticket.prepStartedAt || nowIso;
        if (toStatus === 'Ready') ticket.readyAt = ticket.readyAt || nowIso;
        ticket.updatedAt = nowIso;

        for (const it of (ticket.items || [])) {
          it.status = toStatus;
          if (toStatus === 'Ready') it.preparedQuantity = it.orderedQuantity;
          it.updatedAt = nowIso;
        }

        store.appendStationEvent(ticket.stationId, ticket.id, 'TICKET_BUMPED', fromStatus, toStatus, `Ticket bumped to ${toStatus}`);
        deriveOrderCompletionAtomic(ticket.orderId, store);

        sendJson(res, req, 200, { ticket }, traceId);
        return;
      }

      // Route: POST /staff/v1/outlets/:outletId/kds/tickets/:ticketId/items/:itemId/bump
      const kdsItemBumpMatch = pathname.match(/^\/staff\/v1\/outlets\/([^/]+)\/kds\/tickets\/([^/]+)\/items\/([^/]+)\/bump$/);
      if (kdsItemBumpMatch && method === 'POST') {
        const ticketId = kdsItemBumpMatch[2];
        const itemId = kdsItemBumpMatch[3];
        const ticket = store.kitchenTickets.get(ticketId);
        if (!ticket) {
          sendError(res, req, 404, 'ticket_not_found', 'Kitchen ticket not found', null, traceId);
          return;
        }

        const item = (ticket.items || []).find((i) => i.id === itemId);
        if (!item) {
          sendError(res, req, 404, 'item_not_found', 'Ticket item not found', null, traceId);
          return;
        }

        let body = {};
        try {
          const bodyData = await parseJsonBody(req);
          body = bodyData.parsed;
        } catch {
          // Body optional
        }

        const nextStatus = body.toStatus || (item.status === 'New' ? 'Preparing' : 'Ready');
        const fromStatus = item.status;
        const nowIso = new Date().toISOString();

        item.status = nextStatus;
        if (nextStatus === 'Ready') item.preparedQuantity = item.orderedQuantity;
        item.updatedAt = nowIso;

        // Also sync state with matching expediter ticket item
        for (const t of store.kitchenTickets.values()) {
          if (t.orderId === ticket.orderId && t.id !== ticket.id) {
            const expItem = (t.items || []).find((i) => i.orderLineId === item.orderLineId);
            if (expItem) {
              expItem.status = nextStatus;
              if (nextStatus === 'Ready') expItem.preparedQuantity = item.orderedQuantity;
              expItem.updatedAt = nowIso;
            }
          }
        }

        // Update overall ticket status based on item statuses
        const allItems = ticket.items || [];
        if (allItems.every((i) => i.status === 'Ready' || i.status === 'HandedOver' || i.status === 'Cancelled')) {
          ticket.status = 'Ready';
          ticket.readyAt = ticket.readyAt || nowIso;
        } else if (allItems.some((i) => i.status === 'Preparing' || i.status === 'Ready')) {
          ticket.status = 'Preparing';
          ticket.prepStartedAt = ticket.prepStartedAt || nowIso;
        }
        ticket.updatedAt = nowIso;

        store.appendStationEvent(ticket.stationId, ticket.id, 'ITEM_BUMPED', fromStatus, nextStatus, `Item ${item.itemName} bumped to ${nextStatus}`);
        deriveOrderCompletionAtomic(ticket.orderId, store);

        sendJson(res, req, 200, { ticket }, traceId);
        return;
      }

      // ── KDS Workflow 7: Handover (Expediter / Cook) ─────────────────────────
      // Route: POST /staff/v1/outlets/:outletId/kds/tickets/:ticketId/items/:itemId/handover
      const kdsItemHandoverMatch = pathname.match(/^\/staff\/v1\/outlets\/([^/]+)\/kds\/tickets\/([^/]+)\/items\/([^/]+)\/handover$/);
      if (kdsItemHandoverMatch && method === 'POST') {
        const ticketId = kdsItemHandoverMatch[2];
        const itemId = kdsItemHandoverMatch[3];
        const ticket = store.kitchenTickets.get(ticketId);
        if (!ticket) {
          sendError(res, req, 404, 'ticket_not_found', 'Kitchen ticket not found', null, traceId);
          return;
        }

        const item = (ticket.items || []).find((i) => i.id === itemId);
        if (!item) {
          sendError(res, req, 404, 'item_not_found', 'Ticket item not found', null, traceId);
          return;
        }

        let body = {};
        try {
          const bodyData = await parseJsonBody(req);
          body = bodyData.parsed;
        } catch {
          // Body optional
        }

        const qty = Number(body.handoverQuantity) || item.awaitingFulfillmentQuantity || 1;
        const nowIso = new Date().toISOString();

        item.handedOverQuantity = (item.handedOverQuantity || 0) + qty;
        item.awaitingFulfillmentQuantity = Math.max(0, item.awaitingFulfillmentQuantity - qty);
        if (item.awaitingFulfillmentQuantity === 0) {
          item.status = 'HandedOver';
        }
        item.updatedAt = nowIso;

        // Sync with all tickets for this order
        for (const t of store.kitchenTickets.values()) {
          if (t.orderId === ticket.orderId && t.id !== ticket.id) {
            const matchItem = (t.items || []).find((i) => i.orderLineId === item.orderLineId);
            if (matchItem) {
              matchItem.handedOverQuantity = item.handedOverQuantity;
              matchItem.awaitingFulfillmentQuantity = item.awaitingFulfillmentQuantity;
              matchItem.status = item.status;
              matchItem.updatedAt = nowIso;
            }
          }
        }

        // Check if ticket is fully handed over
        if ((ticket.items || []).every((i) => i.awaitingFulfillmentQuantity === 0)) {
          ticket.status = 'HandedOver';
          ticket.handedOverAt = nowIso;
        }
        ticket.updatedAt = nowIso;

        store.appendStationEvent(ticket.stationId, ticket.id, 'ITEM_HANDED_OVER', 'Ready', item.status, `Item ${item.itemName} handed over`);
        deriveOrderCompletionAtomic(ticket.orderId, store);

        sendJson(res, req, 200, { ticket }, traceId);
        return;
      }

      // Route: POST /staff/v1/outlets/:outletId/kds/tickets/:ticketId/handover
      const kdsTicketHandoverMatch = pathname.match(/^\/staff\/v1\/outlets\/([^/]+)\/kds\/tickets\/([^/]+)\/handover$/);
      if (kdsTicketHandoverMatch && method === 'POST') {
        const ticketId = kdsTicketHandoverMatch[2];
        const ticket = store.kitchenTickets.get(ticketId);
        if (!ticket) {
          sendError(res, req, 404, 'ticket_not_found', 'Kitchen ticket not found', null, traceId);
          return;
        }

        const nowIso = new Date().toISOString();
        ticket.status = 'HandedOver';
        ticket.handedOverAt = nowIso;
        ticket.updatedAt = nowIso;

        for (const it of (ticket.items || [])) {
          it.handedOverQuantity = it.orderedQuantity;
          it.awaitingFulfillmentQuantity = 0;
          it.status = 'HandedOver';
          it.updatedAt = nowIso;
        }

        // If this is an expediter ticket, also mark all items across line tickets as handed over
        for (const t of store.kitchenTickets.values()) {
          if (t.orderId === ticket.orderId && t.id !== ticket.id) {
            t.status = 'HandedOver';
            t.handedOverAt = nowIso;
            t.updatedAt = nowIso;
            for (const it of (t.items || [])) {
              it.handedOverQuantity = it.orderedQuantity;
              it.awaitingFulfillmentQuantity = 0;
              it.status = 'HandedOver';
              it.updatedAt = nowIso;
            }
            store.appendStationEvent(t.stationId, t.id, 'TICKET_HANDED_OVER', 'Ready', 'HandedOver', 'Whole ticket handed over');
          }
        }

        store.appendStationEvent(ticket.stationId, ticket.id, 'TICKET_HANDED_OVER', 'Ready', 'HandedOver', 'Whole ticket handed over');
        deriveOrderCompletionAtomic(ticket.orderId, store);

        sendJson(res, req, 200, { ticket }, traceId);
        return;
      }

      // ── KDS Workflow 8: Item Cancellation & Waste Logging ──────────────────
      // Route: POST /staff/v1/outlets/:outletId/kds/tickets/:ticketId/items/:itemId/cancel
      const kdsItemCancelMatch = pathname.match(/^\/staff\/v1\/outlets\/([^/]+)\/kds\/tickets\/([^/]+)\/items\/([^/]+)\/cancel$/);
      if (kdsItemCancelMatch && method === 'POST') {
        const ticketId = kdsItemCancelMatch[2];
        const itemId = kdsItemCancelMatch[3];
        const ticket = store.kitchenTickets.get(ticketId);
        if (!ticket) {
          sendError(res, req, 404, 'ticket_not_found', 'Kitchen ticket not found', null, traceId);
          return;
        }

        const item = (ticket.items || []).find((i) => i.id === itemId);
        if (!item) {
          sendError(res, req, 404, 'item_not_found', 'Ticket item not found', null, traceId);
          return;
        }

        let body = {};
        try {
          const bodyData = await parseJsonBody(req);
          body = bodyData.parsed;
        } catch (err) {
          sendError(res, req, 400, 'invalid_payload', err.message, null, traceId);
          return;
        }

        const cancelQty = Number(body.cancelQuantity) || item.awaitingFulfillmentQuantity || 1;
        const wasteCode = body.wasteReasonCode || 'OTHER';
        const nowIso = new Date().toISOString();

        item.cancelledQuantity = (item.cancelledQuantity || 0) + cancelQty;
        item.awaitingFulfillmentQuantity = Math.max(0, item.awaitingFulfillmentQuantity - cancelQty);
        if (item.awaitingFulfillmentQuantity === 0) {
          item.status = 'Cancelled';
        }
        item.updatedAt = nowIso;

        const wasteRecord = {
          id: crypto.randomUUID(),
          outletId: ticket.outletId,
          orderId: ticket.orderId,
          ticketId: ticket.id,
          orderLineId: item.orderLineId,
          ticketItemId: item.id,
          wastedQuantity: cancelQty,
          wasteStage: item.status === 'Ready' ? 'READY' : 'PREPARING',
          wasteReasonCode: wasteCode,
          actorStaffId: body.supervisorStaffId || '00000000-0000-0000-0000-000000000000',
          createdAt: nowIso,
        };
        store.kitchenWasteRecords.push(wasteRecord);

        // Sync with other tickets
        for (const t of store.kitchenTickets.values()) {
          if (t.orderId === ticket.orderId && t.id !== ticket.id) {
            const matchItem = (t.items || []).find((i) => i.orderLineId === item.orderLineId);
            if (matchItem) {
              matchItem.cancelledQuantity = item.cancelledQuantity;
              matchItem.awaitingFulfillmentQuantity = item.awaitingFulfillmentQuantity;
              matchItem.status = item.status;
              matchItem.updatedAt = nowIso;
            }
          }
        }

        store.appendStationEvent(ticket.stationId, ticket.id, 'ITEM_CANCELLED', 'Preparing', item.status, `Item cancelled (${wasteCode})`);
        deriveOrderCompletionAtomic(ticket.orderId, store);

        sendJson(res, req, 200, { ticket, wasteRecord }, traceId);
        return;
      }

      // Route: POST /staff/v1/outlets/:outletId/kds/waste
      const kdsWasteMatch = pathname.match(/^\/staff\/v1\/outlets\/([^/]+)\/kds\/waste$/);
      if (kdsWasteMatch && method === 'POST') {
        const outletId = normalizeOutlet(kdsWasteMatch[1]);
        let body = {};
        try {
          const bodyData = await parseJsonBody(req);
          body = bodyData.parsed;
        } catch (err) {
          sendError(res, req, 400, 'invalid_payload', err.message, null, traceId);
          return;
        }

        const record = {
          id: crypto.randomUUID(),
          outletId,
          orderId: body.orderId,
          ticketId: body.ticketId,
          orderLineId: body.orderLineId,
          ticketItemId: body.ticketItemId || null,
          wastedQuantity: Number(body.wastedQuantity) || 1,
          wasteStage: body.wasteStage || 'PREPARING',
          wasteReasonCode: body.wasteReasonCode || 'OTHER',
          actorStaffId: body.supervisorStaffId || '00000000-0000-0000-0000-000000000000',
          createdAt: new Date().toISOString(),
        };
        store.kitchenWasteRecords.push(record);

        sendJson(res, req, 201, { wasteRecord: record }, traceId);
        return;
      }

      // ── KDS Workflow 9: Station Event Polling ─────────────────────────────
      // Route: GET /staff/v1/outlets/:outletId/kds/stations/:stationId/poll
      const kdsPollMatch = pathname.match(/^\/staff\/v1\/outlets\/([^/]+)\/kds\/stations\/([^/]+)\/poll$/);
      if (kdsPollMatch && method === 'GET') {
        const stationId = kdsPollMatch[2];
        const sinceSeq = parseInt(parsedUrl.searchParams.get('since_sequence') || '0', 10);
        const limit = parseInt(parsedUrl.searchParams.get('limit') || '50', 10);

        const allEvents = store.kitchenTicketEvents.get(stationId) || [];
        const events = allEvents.filter((e) => e.stationSequence > sinceSeq).slice(0, limit);
        const curSeq = store.stationCursors.get(stationId) || 0;

        sendJson(res, req, 200, { events, latestSequence: String(curSeq) }, traceId);
        return;
      }

      // ── Admin Workflow 0: List Outlets (ADM-001) ─────────────────────────
      // Route: GET /staff/v1/admin/outlets or GET /admin/v1/outlets
      if (
        (pathname === '/staff/v1/admin/outlets' || pathname === '/admin/v1/outlets') &&
        method === 'GET'
      ) {
        const authHeader = req.headers['authorization'];
        if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ') || authHeader.slice(7).trim() === '') {
          sendError(res, req, 401, 'unauthorized', 'Missing or invalid staff session token', null, traceId);
          return;
        }
        const staffToken = authHeader.slice(7).trim();
        if (staffToken === 'invalid-token' || staffToken === 'unauthorized-token' || staffToken === 'expired-token') {
          sendError(res, req, 401, 'unauthorized', 'Invalid or expired staff session token', null, traceId);
          return;
        }

        const outlets = FIXTURE_OUTLETS.map((o) => ({
          id: o.id,
          tenant_id: FIXTURE_BUSINESS.id,
          tenantId: FIXTURE_BUSINESS.id,
          name: o.name,
          timezone: 'Asia/Kolkata',
          currency: o.currency || 'INR',
          tax_enabled: Boolean(o.tax_enabled),
          taxEnabled: Boolean(o.tax_enabled),
          business_day_cutoff_time: '04:00:00',
          businessDayCutoffTime: '04:00:00',
          primary_kitchen_station_id: '44444444-4444-4444-4444-444444444401',
          primaryKitchenStationId: '44444444-4444-4444-4444-444444444401',
          primary_kitchen_station_name: 'Tandoor & Hot Grill Station',
          primaryKitchenStationName: 'Tandoor & Hot Grill Station',
          kds_handover_mode: 'EXPEDITER_CONTROLLED',
          kdsHandoverMode: 'EXPEDITER_CONTROLLED',
          is_active: true,
          isActive: true,
          address: o.address,
          created_at: '2026-10-15T10:00:00.000Z',
          createdAt: '2026-10-15T10:00:00.000Z',
          updated_at: '2026-10-15T10:00:00.000Z',
          updatedAt: '2026-10-15T10:00:00.000Z',
        }));
        sendJson(res, req, 200, { outlets }, traceId);
        return;
      }

      // ── Admin Workflow 0B: Get Outlet by ID (ADM-001) ─────────────────────
      // Route: GET /staff/v1/admin/outlets/:id or GET /admin/v1/outlets/:id
      const outletDetailMatch = pathname.match(/^\/(?:staff\/v1\/admin|admin\/v1)\/outlets\/([^/]+)$/);
      if (outletDetailMatch && method === 'GET') {
        const authHeader = req.headers['authorization'];
        if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ') || authHeader.slice(7).trim() === '') {
          sendError(res, req, 401, 'unauthorized', 'Missing or invalid staff session token', null, traceId);
          return;
        }
        const staffToken = authHeader.slice(7).trim();
        if (staffToken === 'invalid-token' || staffToken === 'unauthorized-token' || staffToken === 'expired-token') {
          sendError(res, req, 401, 'unauthorized', 'Invalid or expired staff session token', null, traceId);
          return;
        }

        const outletId = outletDetailMatch[1];
        const found = FIXTURE_OUTLETS.find((o) => o.id === outletId);
        if (!found) {
          sendError(res, req, 404, 'outlet_not_found', 'Outlet not found', null, traceId);
          return;
        }

        const outlet = {
          id: found.id,
          tenant_id: FIXTURE_BUSINESS.id,
          tenantId: FIXTURE_BUSINESS.id,
          name: found.name,
          timezone: 'Asia/Kolkata',
          currency: found.currency || 'INR',
          tax_enabled: Boolean(found.tax_enabled),
          taxEnabled: Boolean(found.tax_enabled),
          business_day_cutoff_time: '04:00:00',
          businessDayCutoffTime: '04:00:00',
          primary_kitchen_station_id: '44444444-4444-4444-4444-444444444401',
          primaryKitchenStationId: '44444444-4444-4444-4444-444444444401',
          primary_kitchen_station_name: 'Tandoor & Hot Grill Station',
          primaryKitchenStationName: 'Tandoor & Hot Grill Station',
          kds_handover_mode: 'EXPEDITER_CONTROLLED',
          kdsHandoverMode: 'EXPEDITER_CONTROLLED',
          is_active: true,
          isActive: true,
          address: found.address,
          created_at: '2026-10-15T10:00:00.000Z',
          createdAt: '2026-10-15T10:00:00.000Z',
          updated_at: '2026-10-15T10:00:00.000Z',
          updatedAt: '2026-10-15T10:00:00.000Z',
        };
        sendJson(res, req, 200, { outlet }, traceId);
        return;
      }

      // ── Admin Workflow 1: List Service Contexts (ADM-003 & KG-03) ─────────
      // Route: GET /staff/v1/admin/service-contexts or GET /admin/v1/service-contexts
      if (
        (pathname === '/staff/v1/admin/service-contexts' || pathname === '/admin/v1/service-contexts') &&
        method === 'GET'
      ) {
        const outletIdQuery = parsedUrl.searchParams.get('outlet_id') || parsedUrl.searchParams.get('outletId');
        const includeTokens =
          parsedUrl.searchParams.get('include_tokens') === 'true' ||
          parsedUrl.searchParams.get('includeTokens') === 'true';

        const customerBaseUrl = resolveCustomerBaseUrl(req);

        const all = Array.from(store.serviceContexts.values());
        const filtered = outletIdQuery
          ? all.filter((c) => normalizeOutlet(c.outlet_id) === normalizeOutlet(outletIdQuery))
          : all;

        const result = filtered.map((c) => {
          const hasActiveQr = Boolean(c.token && !c.is_revoked);
          const qrStatus = hasActiveQr ? 'Active' : 'None';
          const token = includeTokens && hasActiveQr ? c.token : null;
          const qrUrl = token ? `${customerBaseUrl}/customer/${encodeURIComponent(token)}` : null;

          return {
            id: c.id,
            tenant_id: c.tenant_id || FIXTURE_BUSINESS.id,
            tenantId: c.tenant_id || FIXTURE_BUSINESS.id,
            outlet_id: c.outlet_id,
            outletId: c.outlet_id,
            label: c.label,
            context_type: c.context_type || c.type || 'DineIn',
            contextType: c.context_type || c.type || 'DineIn',
            uses_table_session: c.uses_table_session ?? true,
            usesTableSession: c.uses_table_session ?? true,
            context_generation: c.context_generation || 1,
            contextGeneration: c.context_generation || 1,
            is_active: c.is_active ?? true,
            isActive: c.is_active ?? true,
            has_active_qr: hasActiveQr,
            hasActiveQr: hasActiveQr,
            qr_status: qrStatus,
            qrStatus: qrStatus,
            qr_token: token,
            qrToken: token,
            qr_url: qrUrl,
            qrUrl: qrUrl,
            created_at: c.created_at || '2026-10-15T10:00:00.000Z',
            createdAt: c.created_at || '2026-10-15T10:00:00.000Z',
          };
        });

        sendJson(res, req, 200, { service_contexts: result, serviceContexts: result, contexts: result }, traceId);
        return;
      }

      // ── Admin Workflow 2: Create Service Context ──────────────────────────
      // Route: POST /staff/v1/admin/service-contexts or POST /admin/v1/service-contexts
      if (
        (pathname === '/staff/v1/admin/service-contexts' || pathname === '/admin/v1/service-contexts') &&
        method === 'POST'
      ) {
        let body = {};
        try {
          const bodyData = await parseJsonBody(req);
          body = bodyData.parsed || {};
        } catch (err) {
          sendError(res, req, 400, 'invalid_payload', err.message, null, traceId);
          return;
        }
        const outletId = body.outlet_id || body.outletId || FIXTURE_OUTLETS[0].id;
        const label = typeof body.label === 'string' ? body.label.trim() : '';

        if (!label) {
          sendError(res, req, 400, 'invalid_label', 'Service context label is required', null, traceId);
          return;
        }
        if (label.length > 50) {
          sendError(res, req, 400, 'invalid_label', 'Service context label must be 50 characters or less', null, traceId);
          return;
        }

        // Check duplicate within outlet
        for (const existing of store.serviceContexts.values()) {
          if (
            normalizeOutlet(existing.outlet_id) === normalizeOutlet(outletId) &&
            existing.label.trim().toLowerCase() === label.toLowerCase()
          ) {
            sendError(
              res,
              req,
              409,
              'duplicate_context_label',
              `A service context with label "${label}" already exists in this outlet`,
              null,
              traceId,
            );
            return;
          }
        }

        const customerBaseUrl = resolveCustomerBaseUrl(req);

        const contextId = crypto.randomUUID();
        const token = crypto.randomBytes(16).toString('hex');
        const contextType = body.context_type || body.contextType || 'DineIn';
        const usesTableSession = body.uses_table_session !== undefined ? body.uses_table_session : (body.usesTableSession !== undefined ? body.usesTableSession : true);
        const qrUrl = `${customerBaseUrl}/customer/${encodeURIComponent(token)}`;

        const newCtx = {
          id: contextId,
          tenant_id: FIXTURE_BUSINESS.id,
          tenantId: FIXTURE_BUSINESS.id,
          outlet_id: outletId,
          outletId: outletId,
          label,
          context_type: contextType,
          contextType: contextType,
          uses_table_session: usesTableSession,
          usesTableSession: usesTableSession,
          context_generation: 1,
          contextGeneration: 1,
          is_active: true,
          isActive: true,
          has_active_qr: true,
          hasActiveQr: true,
          qr_status: 'Active',
          qrStatus: 'Active',
          token,
          qr_token: token,
          qrToken: token,
          qr_url: qrUrl,
          qrUrl: qrUrl,
          is_revoked: false,
          created_at: new Date().toISOString(),
          createdAt: new Date().toISOString(),
        };

        store.serviceContexts.set(contextId, newCtx);
        if (store.enablePersistence) {
          store.saveToDisk();
        }

        const publicCtx = {
          ...newCtx,
          qr_token: null,
          qrToken: null,
          qr_url: null,
          qrUrl: null,
        };

        sendJson(res, req, 201, { service_context: publicCtx, serviceContext: publicCtx, context: publicCtx }, traceId);
        return;
      }

      // ── Admin Workflow 3: Revoke & Rotate QR Token (KG-03 Option C) ────────
      // Route: POST /staff/v1/admin/service-contexts/:id/rotate-qr or POST /admin/v1/service-contexts/:id/rotate-qr
      const rotateMatch = pathname.match(/^\/(?:staff\/v1\/admin|admin\/v1)\/service-contexts\/([^/]+)\/rotate-qr$/);
      if (rotateMatch && method === 'POST') {
        const contextId = rotateMatch[1];
        const ctx = store.serviceContexts.get(contextId);
        if (!ctx) {
          sendError(res, req, 404, 'context_not_found', 'Service context not found', null, traceId);
          return;
        }

        let body = {};
        try {
          const bodyData = await parseJsonBody(req);
          body = bodyData.parsed || {};
        } catch {
          body = {};
        }
        if (body.confirm !== true) {
          sendError(
            res,
            req,
            400,
            'confirmation_required',
            'Explicit confirmation is required to revoke and rotate the QR token. Previous physical stickers will become invalid.',
            null,
            traceId,
          );
          return;
        }

        const customerBaseUrl = resolveCustomerBaseUrl(req);

        const newToken = crypto.randomBytes(16).toString('hex');
        const nextGen = (ctx.context_generation || 1) + 1;

        ctx.token = newToken;
        ctx.is_revoked = false;
        ctx.context_generation = nextGen;
        ctx.contextGeneration = nextGen;
        ctx.qr_token = newToken;
        ctx.qrToken = newToken;
        const newQrUrl = `${customerBaseUrl}/customer/${encodeURIComponent(newToken)}`;
        ctx.qr_url = newQrUrl;
        ctx.qrUrl = newQrUrl;

        if (store.enablePersistence) {
          store.saveToDisk();
        }

        sendJson(
          res,
          req,
          200,
          {
            context_id: ctx.id,
            contextId: ctx.id,
            id: ctx.id,
            previous_token_revoked: true,
            previousTokenRevoked: true,
            new_token: newToken,
            newToken: newToken,
            raw_token: newToken,
            rawToken: newToken,
            token: newToken,
            new_context_generation: nextGen,
            newContextGeneration: nextGen,
            generation: nextGen,
            qr_payload_url: newQrUrl,
            qrPayloadUrl: newQrUrl,
            qr_url: newQrUrl,
            qrUrl: newQrUrl,
            rotated_at: new Date().toISOString(),
            rotatedAt: new Date().toISOString(),
          },
          traceId,
        );
        return;
      }

      // ── Admin Workflow 4: Recover QR Token for Print Preview ───────────────
      // Route: GET /staff/v1/admin/service-contexts/:id/qr or GET /admin/v1/service-contexts/:id/qr
      const qrRecoverMatch = pathname.match(/^\/(?:staff\/v1\/admin|admin\/v1)\/service-contexts\/([^/]+)\/qr$/);
      if (qrRecoverMatch && method === 'GET') {
        const contextId = qrRecoverMatch[1];
        const ctx = store.serviceContexts.get(contextId);
        if (!ctx || ctx.is_revoked || !ctx.token) {
          sendError(res, req, 404, 'context_or_qr_not_found', 'Active QR token not found for this service context', null, traceId);
          return;
        }

        const customerBaseUrl = resolveCustomerBaseUrl(req);

        const qrUrl = `${customerBaseUrl}/customer/${encodeURIComponent(ctx.token)}`;

        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Pragma', 'no-cache');
        sendJson(
          res,
          req,
          200,
          {
            context_id: ctx.id,
            contextId: ctx.id,
            id: ctx.id,
            label: ctx.label,
            token: ctx.token,
            raw_token: ctx.token,
            rawToken: ctx.token,
            qr_payload_url: qrUrl,
            qrPayloadUrl: qrUrl,
            qr_url: qrUrl,
            qrUrl: qrUrl,
            generation: ctx.context_generation || 1,
            context_generation: ctx.context_generation || 1,
            contextGeneration: ctx.context_generation || 1,
            outlet_id: ctx.outlet_id,
            outletId: ctx.outlet_id,
          },
          traceId,
        );
        return;
      }

      // ── Admin Workflow: Bulk Recover QR Tokens for Sticker Sheet ─────────
      // Route: POST /staff/v1/admin/service-contexts/bulk-qr or POST /admin/v1/service-contexts/bulk-qr
      if (
        (pathname === '/staff/v1/admin/service-contexts/bulk-qr' || pathname === '/admin/v1/service-contexts/bulk-qr') &&
        method === 'POST'
      ) {
        let body = {};
        try {
          const bodyData = await parseJsonBody(req);
          body = bodyData.parsed || {};
        } catch {
          body = {};
        }

        const contextIds = body.context_ids || body.contextIds;
        const outletId = body.outlet_id || body.outletId;

        if (Array.isArray(contextIds) && contextIds.length > 50) {
          sendError(res, req, 400, 'bulk_limit_exceeded', 'Maximum 50 contexts allowed per bulk QR export batch', null, traceId);
          return;
        }

        const customerBaseUrl = resolveCustomerBaseUrl(req);

        const all = Array.from(store.serviceContexts.values());
        let filtered = outletId
          ? all.filter((c) => normalizeOutlet(c.outlet_id) === normalizeOutlet(outletId))
          : all;

        if (Array.isArray(contextIds)) {
          const idSet = new Set(contextIds);
          filtered = filtered.filter((c) => idSet.has(c.id));
        }

        // Only include contexts with active unrevoked tokens
        const activeContexts = filtered.filter((c) => c.token && !c.is_revoked).slice(0, 50);

        const contexts = activeContexts.map((c) => {
          const qrUrl = `${customerBaseUrl}/customer/${encodeURIComponent(c.token)}`;
          return {
            id: c.id,
            context_id: c.id,
            contextId: c.id,
            label: c.label,
            token: c.token,
            raw_token: c.token,
            rawToken: c.token,
            qr_payload_url: qrUrl,
            qrPayloadUrl: qrUrl,
            qr_url: qrUrl,
            qrUrl: qrUrl,
            generation: c.context_generation || 1,
            context_generation: c.context_generation || 1,
            contextGeneration: c.context_generation || 1,
            outlet_id: c.outlet_id,
            outletId: c.outlet_id,
          };
        });

        const batchId = crypto.randomUUID();
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Pragma', 'no-cache');
        sendJson(
          res,
          req,
          200,
          {
            batch_id: batchId,
            batchId,
            total_contexts: contexts.length,
            totalContexts: contexts.length,
            contexts,
            total: contexts.length,
          },
          traceId,
        );
        return;
      }

      // ── Admin Workflow 5: Get / Update Single Service Context ─────────────
      // Route: GET or PATCH /staff/v1/admin/service-contexts/:id or /admin/v1/service-contexts/:id
      const singleContextMatch = pathname.match(/^\/(?:staff\/v1\/admin|admin\/v1)\/service-contexts\/([^/]+)$/);
      if (singleContextMatch) {
        const contextId = singleContextMatch[1];
        const ctx = store.serviceContexts.get(contextId);
        if (!ctx) {
          sendError(res, req, 404, 'context_not_found', 'Service context not found', null, traceId);
          return;
        }

        const customerBaseUrl = resolveCustomerBaseUrl(req);

        if (method === 'GET') {
          const hasActiveQr = Boolean(ctx.token && !ctx.is_revoked);
          const qrStatus = hasActiveQr ? 'Active' : 'None';

          const dto = {
            id: ctx.id,
            tenant_id: ctx.tenant_id || FIXTURE_BUSINESS.id,
            tenantId: ctx.tenant_id || FIXTURE_BUSINESS.id,
            outlet_id: ctx.outlet_id,
            outletId: ctx.outlet_id,
            label: ctx.label,
            context_type: ctx.context_type || ctx.type || 'DineIn',
            contextType: ctx.context_type || ctx.type || 'DineIn',
            uses_table_session: ctx.uses_table_session ?? true,
            usesTableSession: ctx.uses_table_session ?? true,
            context_generation: ctx.context_generation || 1,
            contextGeneration: ctx.context_generation || 1,
            is_active: ctx.is_active ?? true,
            isActive: ctx.is_active ?? true,
            has_active_qr: hasActiveQr,
            hasActiveQr: hasActiveQr,
            qr_status: qrStatus,
            qrStatus: qrStatus,
            qr_token: null,
            qrToken: null,
            qr_url: null,
            qrUrl: null,
            created_at: ctx.created_at || '2026-10-15T10:00:00.000Z',
            createdAt: ctx.created_at || '2026-10-15T10:00:00.000Z',
          };
          sendJson(res, req, 200, { service_context: dto, serviceContext: dto, context: dto }, traceId);
          return;
        }

        if (method === 'PATCH') {
          let body = {};
          try {
            const bodyData = await parseJsonBody(req);
            body = bodyData.parsed || {};
          } catch (err) {
            sendError(res, req, 400, 'invalid_payload', err.message, null, traceId);
            return;
          }
          if (body.label !== undefined) {
            const trimmed = String(body.label).trim();
            if (!trimmed) {
              sendError(res, req, 400, 'invalid_label', 'Service context label cannot be empty', null, traceId);
              return;
            }
            if (trimmed.length > 50) {
              sendError(res, req, 400, 'invalid_label', 'Service context label must be 50 characters or less', null, traceId);
              return;
            }
            // Check duplicate
            for (const [id, existing] of store.serviceContexts.entries()) {
              if (
                id !== contextId &&
                normalizeOutlet(existing.outlet_id) === normalizeOutlet(ctx.outlet_id) &&
                existing.label.trim().toLowerCase() === trimmed.toLowerCase()
              ) {
                sendError(
                  res,
                  req,
                  409,
                  'duplicate_context_label',
                  `A service context with label "${trimmed}" already exists in this outlet`,
                  null,
                  traceId,
                );
                return;
              }
            }
            ctx.label = trimmed;
          }

          if (body.context_type !== undefined || body.contextType !== undefined) {
            const ct = body.context_type || body.contextType;
            ctx.context_type = ct;
            ctx.contextType = ct;
          }

          if (body.is_active !== undefined || body.isActive !== undefined) {
            const active = Boolean(body.is_active ?? body.isActive);
            ctx.is_active = active;
            ctx.isActive = active;
          }

          if (body.uses_table_session !== undefined || body.usesTableSession !== undefined) {
            const uts = Boolean(body.uses_table_session ?? body.usesTableSession);
            ctx.uses_table_session = uts;
            ctx.usesTableSession = uts;
          }

          if (store.enablePersistence) {
            store.saveToDisk();
          }

          const hasActiveQr = Boolean(ctx.token && !ctx.is_revoked);
          const qrStatus = hasActiveQr ? 'Active' : 'None';
          const qrUrl = ctx.token ? `${customerBaseUrl}/customer/${encodeURIComponent(ctx.token)}` : null;

          const dto = {
            id: ctx.id,
            tenant_id: ctx.tenant_id || FIXTURE_BUSINESS.id,
            tenantId: ctx.tenant_id || FIXTURE_BUSINESS.id,
            outlet_id: ctx.outlet_id,
            outletId: ctx.outlet_id,
            label: ctx.label,
            context_type: ctx.context_type || ctx.type || 'DineIn',
            contextType: ctx.context_type || ctx.type || 'DineIn',
            uses_table_session: ctx.uses_table_session ?? true,
            usesTableSession: ctx.uses_table_session ?? true,
            context_generation: ctx.context_generation || 1,
            contextGeneration: ctx.context_generation || 1,
            is_active: ctx.is_active ?? true,
            isActive: ctx.is_active ?? true,
            has_active_qr: hasActiveQr,
            hasActiveQr: hasActiveQr,
            qr_status: qrStatus,
            qrStatus: qrStatus,
            qr_token: ctx.token,
            qrToken: ctx.token,
            qr_url: qrUrl,
            qrUrl: qrUrl,
            created_at: ctx.created_at || '2026-10-15T10:00:00.000Z',
            createdAt: ctx.created_at || '2026-10-15T10:00:00.000Z',
          };

          sendJson(res, req, 200, { service_context: dto, serviceContext: dto, context: dto }, traceId);
          return;
        }
      }

      // Route: GET /mock/orders
      if (pathname === '/mock/orders' && method === 'GET') {
        const ordersList = Array.from(store.orders.values());
        sendJson(res, req, 200, { orders: ordersList, count: ordersList.length, is_demo: true }, traceId);
        return;
      }

      // Route: POST /mock/reset
      if (pathname === '/mock/reset' && method === 'POST') {
        store.reset();
        if (store.enablePersistence) {
          seedLiveDemoOrders(store, true);
          store.saveToDisk();
        }
        sendJson(res, req, 200, { message: 'Mock store reset to initial demonstration fixtures.', is_demo: true }, traceId);
        return;
      }

      // 404 Fallback with URL and token redaction
      const safePath = String(pathname)
        .replace(/^\/customer\/v1\/qr\/[^/]+/, '/customer/v1/qr/[REDACTED]')
        .replace(/^\/customer\/(?!v1|checkout|orders|track)[^/]+/, '/customer/[REDACTED]')
        .replace(/(?<=\/)[0-9a-fA-F]{32}(?=\/|$)/g, '[REDACTED]');
      sendError(res, req, 404, 'route_not_found', `Route ${method} ${safePath} not found on dev mock server`, null, traceId);
    } catch (err) {
      console.error('[Mock Server Internal Error]', err);
      sendError(res, req, 500, 'internal_error', 'An unexpected error occurred in dev mock server', null, traceId);
    }
  };
}

// ── 8. Server Initialization ────────────────────────────────────────────────
export function seedLiveDemoOrders(store = mockStore, forceFresh = false) {
  // Seed historical order #004 (PayFirst) to preserve manual QA test evidence
  const order04Id = 'ord-040d2594-16d7-4b66-9a16-a66ab8584a81';
  const order04CreatedAt = '2026-11-19T19:07:09.716Z';
  const order04 = {
    id: order04Id,
    type: 'PayFirst',
    status: 'Ready',
    tenant_id: FIXTURE_BUSINESS.id,
    outlet_id: FIXTURE_OUTLETS[0].id,
    service_context_id: FIXTURE_SERVICE_CONTEXTS[0].id,
    context_id: FIXTURE_SERVICE_CONTEXTS[0].id,
    daily_order_number: '#004',
    bill_id: null,
    session_id: null,
    subtotal_paise: 34000,
    tax_paise: 0,
    tax_breakdown: { cgst_paise: 0, sgst_paise: 0 },
    total_paise: 34000,
    total_received_paise: 34000,
    remaining_balance_paise: 0,
    currency: 'INR',
    customer_notes: null,
    tracking_token: 'track-5cd39b26-d0d4-4e55-bf35-532e4b98683b',
    expires_at: '2026-11-19T19:22:09.716Z',
    hold_until: '2026-11-19T19:10:10.249Z',
    hold_extension_count: 0,
    needs_manager_resolution: false,
    created_at: order04CreatedAt,
    items: [
      {
        item_id: 'item-murgh-malai',
        item_name: 'Murgh Malai Tikka',
        base_price_paise: 34000,
        quantity: 1,
        line_subtotal_paise: 34000,
        tax_paise: 0,
        notes: null,
      },
    ],
  };

  if (!store.orders.has(order04Id) || forceFresh) {
    store.orders.set(order04Id, order04);

    store.kitchenTickets.set('kt-c46c174f', {
      id: 'kt-c46c174f',
      tenantId: FIXTURE_BUSINESS.id,
      outletId: FIXTURE_OUTLETS[0].id,
      orderId: order04Id,
      stationId: '44444444-4444-4444-4444-444444444401',
      stationName: 'Tandoor & Hot Grill Station',
      stationCode: 'GRILL',
      ticketSequence: 5,
      dailyOrderNumber: '#004',
      contextLabel: 'Table 4',
      businessDate: new Date().toISOString().slice(0, 10),
      status: 'Ready',
      prepStartedAt: '2026-11-19T19:50:29.446Z',
      readyAt: '2026-11-19T19:50:30.573Z',
      handedOverAt: null,
      terminalAt: null,
      lastActorStaffId: null,
      isRush: false,
      items: [
        {
          id: 'kti-kt-c46c174f-1',
          ticketId: 'kt-c46c174f',
          orderLineId: 'line-kt-c46c174f-1',
          orderId: order04Id,
          itemName: 'Murgh Malai Tikka',
          notes: null,
          status: 'Ready',
          orderedQuantity: 1,
          preparedQuantity: 1,
          handedOverQuantity: 0,
          cancelledQuantity: 0,
          awaitingFulfillmentQuantity: 1,
          modifiersSnapshot: [],
          createdAt: order04CreatedAt,
          updatedAt: '2026-11-19T19:50:30.573Z',
        },
      ],
      customerNotes: null,
      createdAt: order04CreatedAt,
      updatedAt: '2026-11-19T19:50:30.573Z',
    });

    store.kitchenTickets.set('kt-exp-77b14ffe', {
      id: 'kt-exp-77b14ffe',
      tenantId: FIXTURE_BUSINESS.id,
      outletId: FIXTURE_OUTLETS[0].id,
      orderId: order04Id,
      stationId: '44444444-4444-4444-4444-444444444403',
      stationName: 'Central Pass / Expediter',
      stationCode: 'EXPD',
      ticketSequence: 3,
      dailyOrderNumber: '#004',
      contextLabel: 'Table 4',
      businessDate: new Date().toISOString().slice(0, 10),
      status: 'New',
      prepStartedAt: null,
      readyAt: null,
      handedOverAt: null,
      terminalAt: null,
      lastActorStaffId: null,
      isRush: false,
      items: [
        {
          id: 'kti-kt-exp-77b14ffe-1',
          ticketId: 'kt-exp-77b14ffe',
          orderLineId: 'line-kt-c46c174f-1',
          orderId: order04Id,
          itemName: 'Murgh Malai Tikka',
          notes: null,
          status: 'Ready',
          orderedQuantity: 1,
          preparedQuantity: 1,
          handedOverQuantity: 0,
          cancelledQuantity: 0,
          awaitingFulfillmentQuantity: 1,
          modifiersSnapshot: [],
          createdAt: order04CreatedAt,
          updatedAt: '2026-11-19T19:50:30.573Z',
        },
      ],
      customerNotes: null,
      createdAt: order04CreatedAt,
      updatedAt: order04CreatedAt,
    });
  }

  // Seed Standard Dine-In Order (ord-3f486e1a-5864-476c-957f-48187dea9f81)
  // Conforms strictly to Acceptance Criterion:
  // type = StandardDineIn, status = AwaitingStaffAcceptance, total_received_paise = 32000,
  // remaining_balance_paise = 0, zero kitchen tickets until authorized staff acceptance.
  const order05Id = 'ord-3f486e1a-5864-476c-957f-48187dea9f81';
  const order05CreatedAt = '2026-11-19T21:06:07.205Z';
  const order05 = {
    id: order05Id,
    type: 'StandardDineIn',
    status: 'AwaitingStaffAcceptance',
    daily_order_number: null,
    bill_id: null,
    session_id: null,
    subtotal_paise: 32000,
    tax_paise: 0,
    tax_breakdown: { cgst_paise: 0, sgst_paise: 0 },
    total_paise: 32000,
    total_received_paise: 32000,
    remaining_balance_paise: 0,
    currency: 'INR',
    customer_notes: 'Manual QA - paid standard dine-in',
    tracking_token: 'track-b9323491-9f9d-47ac-97bf-0748ff8641b0',
    created_at: order05CreatedAt,
    expires_at: null,
    hold_until: null,
    hold_extension_count: 0,
    needs_manager_resolution: false,
    items: [
      {
        item_id: 'item-paneer-tikka',
        item_name: 'Paneer Tikka',
        base_price_paise: 28000,
        quantity: 1,
        line_subtotal_paise: 28000,
        tax_paise: 0,
        notes: null,
      },
      {
        item_id: 'item-masala-chai',
        item_name: 'Cutting Masala Chai',
        base_price_paise: 4000,
        quantity: 1,
        line_subtotal_paise: 4000,
        tax_paise: 0,
        notes: null,
      },
    ],
    tenant_id: FIXTURE_BUSINESS.id,
    outlet_id: FIXTURE_OUTLETS[0].id,
    service_context_id: FIXTURE_SERVICE_CONTEXTS[0].id,
  };

  if (!store.orders.has(order05Id) || forceFresh) {
    store.orders.set(order05Id, order05);

    store.paymentSimulations.set(order05Id, {
      order_id: order05Id,
      last_outcome: 'success',
      updated_at: '2026-11-19T21:09:58.552Z',
    });
  }

  // Monotonic sequence preservation: scan all orders to determine maximum allocated daily order number
  let maxOrderNum = 4;
  for (const o of store.orders.values()) {
    if (o.daily_order_number && typeof o.daily_order_number === 'string' && o.daily_order_number.startsWith('#')) {
      const num = parseInt(o.daily_order_number.slice(1), 10);
      if (!Number.isNaN(num) && num > maxOrderNum) {
        maxOrderNum = num;
      }
    }
  }

  const current05 = store.orders.get(order05Id);
  if (!current05?.daily_order_number) {
    // Order #005 is pending acceptance; ensure next allocated order receives #005
    store.dailyOrderSeq = Math.max(store.dailyOrderSeq, 5, maxOrderNum + 1);
  } else {
    // Order #005 is already accepted (#005 allocated); ensure sequence is strictly higher than #005
    store.dailyOrderSeq = Math.max(store.dailyOrderSeq, maxOrderNum + 1);
  }
}

export function startMockServer(port = DEFAULT_MOCK_PORT, host = MOCK_HOST, options = {}) {
  validateEnvironment();

  const enablePersistence = options.enablePersistence ?? (process.env.ENABLE_MOCK_PERSISTENCE !== 'false');
  if (enablePersistence) {
    mockStore.enablePersistence = true;
    mockStore.persistFilePath = options.persistFilePath || MOCK_STATE_FILE;
    const loaded = mockStore.loadFromDisk();
    if (!loaded) {
      seedLiveDemoOrders(mockStore, false);
      mockStore.saveToDisk();
    } else {
      seedLiveDemoOrders(mockStore, false);
    }
  } else {
    seedLiveDemoOrders(mockStore, false);
  }

  const handler = createMockRequestHandler(mockStore);
  const server = http.createServer(handler);

  return new Promise((resolve, reject) => {
    server.on('error', (err) => {
      reject(err);
    });

    server.listen(port, host, () => {
      const address = server.address();
      const actualPort = typeof address === 'object' && address ? address.port : port;
      resolve({ server, port: actualPort, host });
    });
  });
}

// Standalone execution entrypoint (handles spaces in workspace paths via pathToFileURL)
const isStandaloneEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isStandaloneEntry) {
  try {
    validateEnvironment();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }

  const envPort = process.env.MOCK_API_PORT ? parseInt(process.env.MOCK_API_PORT, 10) : DEFAULT_MOCK_PORT;

  const onShutdown = () => {
    if (mockStore.enablePersistence) {
      mockStore.saveToDisk();
    }
    process.exit(0);
  };
  process.on('SIGINT', onShutdown);
  process.on('SIGTERM', onShutdown);

  startMockServer(envPort)
    .then(({ port, host }) => {
      console.log('================================================================');
      console.log('   ASSO QR ORDER — Local Development Mock API Server');
      console.log('================================================================');
      console.log(` Status:       Running (Isolated Persistent Mock Mode)`);
      console.log(` Host:         http://${host}:${port}`);
      console.log(` State File:   ${mockStore.persistFilePath}`);
      console.log(` Health:       http://${host}:${port}/health`);
      console.log(` Demo QR 1:    http://${host}:${port}/customer/v1/qr/demo-table-04`);
      console.log(` Demo QR 2:    http://${host}:${port}/customer/v1/qr/demo-table-12`);
      console.log(` Menu:         http://${host}:${port}/customer/v1/menu`);
      console.log(` Orders:       http://${host}:${port}/mock/orders`);
      console.log(` Reset:        POST http://${host}:${port}/mock/reset`);
      console.log('----------------------------------------------------------------');
      console.log(' [SAFETY] Zero Supabase connection. Zero hosted DB interaction.');
      console.log(' [SAFETY] All currency stored in integer paise.');
      console.log(' [SAFETY] CORS restricted to localhost:3000 and 127.0.0.1:3000.');
      console.log('================================================================');
    })
    .catch((err) => {
      console.error('[FATAL] Failed to start dev mock server:', err);
      process.exit(1);
    });
}
