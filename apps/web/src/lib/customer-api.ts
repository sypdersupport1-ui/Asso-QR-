/**
 * apps/web/src/lib/customer-api.ts
 *
 * Customer API Client factory, environment guard, and secure sessionStorage helpers.
 * Authority: Task 1.2 Phase 3, AGENTS.md §2.1, §8, §9
 *
 * Security Invariants:
 * - Exclusively wraps @asso/api-client (no duplicate client class, no DB imports).
 * - Mock mode can ONLY be enabled when NODE_ENV !== 'production' AND NEXT_PUBLIC_MOCK_API === 'true'.
 * - Guest session tokens and order tracking tokens are persisted only in sessionStorage
 *   and NEVER placed in URL query parameters or logged to console.
 */

import { ApiClient, type QrContextResponse } from '@asso/api-client';

export interface StoredCinemaDestination {
  screenId: string;
  screenLabel: string;
  seatNumber: string;
  fulfillmentMode: string;
}

export interface StoredCustomerSession {
  qrToken: string;
  context: QrContextResponse;
  cinemaDestination?: StoredCinemaDestination | undefined;
  resolvedAt: string;
}

export interface StoredOrderTrackingRecord {
  orderId: string;
  tenantId: string;
  outletId: string;
  trackingToken: string;
  qrToken?: string | undefined;
  dailyOrderNumber?: string | null | undefined;
  businessName?: string | undefined;
  outletName?: string | undefined;
  tableLabel?: string | undefined;
  screenLabel?: string | null | undefined;
  seatNumber?: string | null | undefined;
  fulfillmentMode?: string | null | undefined;
  createdAt: string;
}

const SESSION_PREFIX = 'asso_qr_session:';
const TRACKING_PREFIX = 'asso_order_tracking:';
const RECENT_ORDER_PREFIX = 'asso_recent_order:';
const LAST_QR_KEY = 'asso_last_qr_token';
const MOST_RECENT_ORDER_KEY = 'asso_most_recent_order';

/**
 * Returns true ONLY in local development when explicitly opted in via NEXT_PUBLIC_MOCK_API=true.
 * Guaranteed false in production builds (NODE_ENV === 'production').
 */
export function isLocalMockMode(): boolean {
  return process.env.NODE_ENV !== 'production' && process.env.NEXT_PUBLIC_MOCK_API === 'true';
}

export function getCustomerApiBaseUrl(): string {
  if (isLocalMockMode()) {
    // In browser, use same-origin proxy (window.location.origin) so mobile LAN requests
    // are proxied by Next.js server to 127.0.0.1:4010 without calling loopback directly.
    if (typeof window !== 'undefined' && window.location.origin) {
      return window.location.origin;
    }
    const fromUrl = process.env.NEXT_PUBLIC_API_URL?.trim();
    if (fromUrl && !fromUrl.includes(':3001')) {
      return fromUrl.replace(/\/$/, '');
    }
    const fromBase = process.env.NEXT_PUBLIC_API_BASE_URL?.trim();
    if (fromBase && !fromBase.includes(':3001')) {
      return fromBase.replace(/\/$/, '');
    }
    return 'http://127.0.0.1:4010';
  }

  const fromBase = process.env.NEXT_PUBLIC_API_BASE_URL?.trim();
  if (fromBase) {
    return fromBase.replace(/\/$/, '');
  }
  const fromUrl = process.env.NEXT_PUBLIC_API_URL?.trim();
  if (fromUrl) {
    return fromUrl.replace(/\/$/, '');
  }
  return 'http://localhost:3001';
}

export function getStaffApiBaseUrl(): string {
  if (isLocalMockMode()) {
    // In browser, use same-origin proxy (window.location.origin) so mobile LAN requests
    // are proxied by Next.js server to 127.0.0.1:4010 without calling loopback directly.
    if (typeof window !== 'undefined' && window.location.origin) {
      return window.location.origin;
    }
    const fromUrl = process.env.NEXT_PUBLIC_API_URL?.trim();
    if (fromUrl && !fromUrl.includes(':3001')) {
      return fromUrl.replace(/\/$/, '');
    }
    const fromBase = process.env.NEXT_PUBLIC_API_BASE_URL?.trim();
    if (fromBase && !fromBase.includes(':3001')) {
      return fromBase.replace(/\/$/, '');
    }
    return 'http://127.0.0.1:4010';
  }

  const fromUrl = typeof process !== 'undefined' ? process.env.NEXT_PUBLIC_API_URL?.trim() : undefined;
  if (fromUrl) {
    return fromUrl.replace(/\/$/, '');
  }
  const fromBase = typeof process !== 'undefined' ? process.env.NEXT_PUBLIC_API_BASE_URL?.trim() : undefined;
  if (fromBase) {
    return fromBase.replace(/\/$/, '');
  }
  return 'http://localhost:3001';
}

export function createCustomerApiClient(): ApiClient {
  return new ApiClient(getCustomerApiBaseUrl());
}

function getSafeSessionStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function saveCustomerSession(qrToken: string, context: QrContextResponse): StoredCustomerSession {
  const record: StoredCustomerSession = {
    qrToken,
    context,
    resolvedAt: new Date().toISOString(),
  };
  const storage = getSafeSessionStorage();
  if (storage) {
    storage.setItem(`${SESSION_PREFIX}${qrToken}`, JSON.stringify(record));
    storage.setItem(LAST_QR_KEY, qrToken);
  }
  return record;
}

export function loadCustomerSession(qrToken: string): StoredCustomerSession | null {
  const storage = getSafeSessionStorage();
  if (!storage) return null;
  const raw = storage.getItem(`${SESSION_PREFIX}${qrToken}`);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as StoredCustomerSession;
  } catch {
    return null;
  }
}

export function loadLastQrToken(): string | null {
  const storage = getSafeSessionStorage();
  if (!storage) return null;
  return storage.getItem(LAST_QR_KEY);
}

export function saveOrderTracking(record: StoredOrderTrackingRecord): void {
  const storage = getSafeSessionStorage();
  if (!storage) return;
  storage.setItem(`${TRACKING_PREFIX}${record.orderId}`, JSON.stringify(record));
}

export function saveRecentOrder(record: StoredOrderTrackingRecord): void {
  saveOrderTracking(record);
  const storage = getSafeSessionStorage();
  if (!storage) return;
  if (record.qrToken) {
    storage.setItem(`${RECENT_ORDER_PREFIX}${record.qrToken}`, JSON.stringify(record));
  }
  storage.setItem(MOST_RECENT_ORDER_KEY, JSON.stringify(record));
}

export function loadOrderTracking(orderId: string): StoredOrderTrackingRecord | null {
  const storage = getSafeSessionStorage();
  if (!storage) return null;
  const raw = storage.getItem(`${TRACKING_PREFIX}${orderId}`);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as StoredOrderTrackingRecord;
  } catch {
    return null;
  }
}

export function loadRecentOrder(currentQrToken?: string): StoredOrderTrackingRecord | null {
  const storage = getSafeSessionStorage();
  if (!storage) return null;

  if (currentQrToken) {
    const scopedRaw = storage.getItem(`${RECENT_ORDER_PREFIX}${currentQrToken}`);
    if (scopedRaw) {
      try {
        return JSON.parse(scopedRaw) as StoredOrderTrackingRecord;
      } catch {
        return null;
      }
    }
  }

  const raw = storage.getItem(MOST_RECENT_ORDER_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as StoredOrderTrackingRecord;
    // Customer Session Isolation: do not leak previous order if QR context differs
    if (currentQrToken && parsed.qrToken && parsed.qrToken !== currentQrToken) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearCustomerRecentOrders(newQrToken?: string): void {
  const storage = getSafeSessionStorage();
  if (!storage) return;
  const raw = storage.getItem(MOST_RECENT_ORDER_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as StoredOrderTrackingRecord;
      if (newQrToken && parsed.qrToken && parsed.qrToken !== newQrToken) {
        storage.removeItem(MOST_RECENT_ORDER_KEY);
      }
    } catch {
      storage.removeItem(MOST_RECENT_ORDER_KEY);
    }
  }
}

export function generateIdempotencyKey(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${String(Date.now())}-${String(Math.floor(Math.random() * 1e9))}`;
}
