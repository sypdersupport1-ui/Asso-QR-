'use client';

/**
 * apps/web/src/context/CustomerSessionContext.tsx
 *
 * Manages resolved QR table context and guest session state for the customer ordering journey.
 * Authority: Task 1.2 Phase 3 §4, AGENTS.md §2.1, §8
 */

import type { ApiClient, QrContextResponse } from '@asso/api-client';
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

import {
  clearCustomerRecentOrders,
  createCustomerApiClient,
  loadCustomerSession,
  saveCustomerSession,
  type StoredCustomerSession,
} from '../lib/customer-api';

interface CustomerSessionContextValue {
  apiClient: ApiClient;
  session: StoredCustomerSession | null;
  resolving: boolean;
  error: string | null;
  resolveQrSession: (token: string, forceRefresh?: boolean) => Promise<StoredCustomerSession>;
  clearError: () => void;
}

const CustomerSessionContext = createContext<CustomerSessionContextValue | null>(null);

export function CustomerSessionProvider({ children }: { children: ReactNode }) {
  const apiClient = useMemo(() => createCustomerApiClient(), []);
  const [session, setSession] = useState<StoredCustomerSession | null>(null);
  const [resolving, setResolving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const resolveQrSession = useCallback(
    async (token: string, forceRefresh = false): Promise<StoredCustomerSession> => {
      if (!forceRefresh) {
        const cached = loadCustomerSession(token);
        if (cached) {
          setSession(cached);
          setError(null);
          return cached;
        }
      }

      setResolving(true);
      setError(null);
      clearCustomerRecentOrders(token);
      try {
        const resolved: QrContextResponse = await apiClient.resolveQrToken(token);
        const stored = saveCustomerSession(token, resolved);
        setSession(stored);
        return stored;
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : 'Unable to verify this QR code.';
        setError(message);
        setSession(null);
        throw new Error(message);
      } finally {
        setResolving(false);
      }
    },
    [apiClient],
  );

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const value = useMemo<CustomerSessionContextValue>(
    () => ({
      apiClient,
      session,
      resolving,
      error,
      resolveQrSession,
      clearError,
    }),
    [apiClient, session, resolving, error, resolveQrSession, clearError],
  );

  return <CustomerSessionContext.Provider value={value}>{children}</CustomerSessionContext.Provider>;
}

export function useCustomerSession(): CustomerSessionContextValue {
  const ctx = useContext(CustomerSessionContext);
  if (!ctx) {
    throw new Error('useCustomerSession must be used within a CustomerSessionProvider');
  }
  return ctx;
}
