/**
 * apps/web/src/lib/mock-dev-controls.ts
 *
 * Development-only DEMO simulation helpers calling /mock/* endpoints on the local mock server.
 * Authority: Task 1.2 Phase 3 §11
 *
 * Strictly guarded by isLocalMockMode() (NODE_ENV !== 'production' && NEXT_PUBLIC_MOCK_API === 'true').
 * Never active in production builds and never contacts any real payment gateway.
 */

import { getCustomerApiBaseUrl, isLocalMockMode } from './customer-api';

export type MockPaymentOutcome = 'success' | 'failure' | 'pending' | 'partial' | 'expire';
export type MockOrderTargetStatus = 'Released' | 'Preparing' | 'Ready' | 'Completed' | 'Cancelled';

export interface MockKdsOperator {
  id: string;
  name: string;
  role: string;
  outletId: string;
}

/**
 * Authorized primary kitchen operators for local development mock mode.
 * Strictly reflects mock fixture identities with authorized 'Kitchen' role.
 */
export const MOCK_KDS_OPERATORS: MockKdsOperator[] = [
  {
    id: 'k1111111-1111-1111-1111-111111111111',
    name: 'Chef Suresh',
    role: 'Kitchen',
    outletId: '22222222-2222-2222-2222-222222222221',
  },
  {
    id: 'e1111111-1111-1111-1111-111111111111',
    name: 'Deepak Verma',
    role: 'Kitchen',
    outletId: '22222222-2222-2222-2222-222222222221',
  },
];

/**
 * Returns authorized kitchen station operators for an outlet in local mock mode.
 * Returns an empty array outside mock mode to enforce strict production lookup.
 */
export function getMockKdsOperators(outletId: string): MockKdsOperator[] {
  if (!isLocalMockMode()) return [];
  const normalizedOutletId =
    !outletId || outletId === '11111111-1111-1111-1111-111111111111'
      ? '22222222-2222-2222-2222-222222222221'
      : outletId;
  return MOCK_KDS_OPERATORS.filter((op) => op.outletId === normalizedOutletId);
}

interface MockErrorPayload {
  error?: {
    code?: string;
    message?: string;
  };
}

export interface MockSimulationResult {
  is_demo: boolean;
  simulated_outcome?: string;
  settled_amount_paise?: number;
  settlement_method?: string;
  order?: {
    id: string;
    status: string;
    daily_order_number: string | null;
    total_paise: number;
    total_received_paise?: number;
    remaining_balance_paise?: number;
    needs_manager_resolution?: boolean;
  };
}

export async function simulateMockPayment(
  orderId: string,
  outcome: MockPaymentOutcome,
  amountPaise?: number,
): Promise<MockSimulationResult> {
  if (!isLocalMockMode()) {
    throw new Error('DEMO payment simulation is disabled outside local mock mode.');
  }

  const baseUrl = getCustomerApiBaseUrl();
  const body: { outcome: MockPaymentOutcome; amount_paise?: number } = { outcome };
  if (amountPaise !== undefined) {
    body.amount_paise = amountPaise;
  }

  const res = await fetch(`${baseUrl}/mock/orders/${encodeURIComponent(orderId)}/simulate-payment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as MockErrorPayload;
    throw new Error(err.error?.message ?? `DEMO payment simulation failed: HTTP ${String(res.status)}`);
  }

  return (await res.json()) as MockSimulationResult;
}

export async function simulateMockOrderStatus(
  orderId: string,
  status: MockOrderTargetStatus,
): Promise<MockSimulationResult> {
  if (!isLocalMockMode()) {
    throw new Error('DEMO order status simulation is disabled outside local mock mode.');
  }

  const baseUrl = getCustomerApiBaseUrl();
  const res = await fetch(`${baseUrl}/mock/orders/${encodeURIComponent(orderId)}/simulate-status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status }),
  });

  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as MockErrorPayload;
    throw new Error(err.error?.message ?? `DEMO status update failed: HTTP ${String(res.status)}`);
  }

  return (await res.json()) as MockSimulationResult;
}

/**
 * Dedicated mock-only manager resolution settlement trigger (DEC-063 / Q-021).
 * Never calls customer payment-intent creation, never generates another UPI QR,
 * and requires the exact outstanding balance in integer paise.
 */
export async function simulateMockManagerSettlement(
  orderId: string,
  amountPaise: number,
  settlementMethod = 'DEMO_COUNTER',
): Promise<MockSimulationResult> {
  if (!isLocalMockMode()) {
    throw new Error('DEMO manager settlement simulation is disabled outside local mock mode.');
  }
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
    throw new Error('Outstanding settlement amount must be a positive integer in paise.');
  }

  const baseUrl = getCustomerApiBaseUrl();
  const res = await fetch(
    `${baseUrl}/mock/orders/${encodeURIComponent(orderId)}/simulate-manager-settlement`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amount_paise: amountPaise,
        settlement_method: settlementMethod,
      }),
    },
  );

  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as MockErrorPayload;
    throw new Error(
      err.error?.message ?? `DEMO manager settlement failed: HTTP ${String(res.status)}`,
    );
  }

  return (await res.json()) as MockSimulationResult;
}
