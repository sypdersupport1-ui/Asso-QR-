'use client';

/**
 * apps/web/src/context/CustomerSessionContext.tsx
 *
 * Manages resolved QR table context and guest session state for the customer ordering journey.
 * Authority: Task 1.2 Phase 3 §4, AGENTS.md §2.1, §8
 */

import type {
  ApiClient,
  CreateUniversalCinemaSessionPayload,
  QrContextResponse,
} from '@asso/api-client';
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
  establishUniversalSession: (
    payload: CreateUniversalCinemaSessionPayload,
  ) => Promise<StoredCustomerSession>;
  recoverUniversalSession: () => Promise<StoredCustomerSession | null>;
  clearSession: () => void;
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

  const establishUniversalSession = useCallback(
    async (payload: CreateUniversalCinemaSessionPayload): Promise<StoredCustomerSession> => {
      setResolving(true);
      setError(null);
      try {
        const res = await apiClient.createUniversalSession(payload);
        const stored: StoredCustomerSession = {
          qrToken: 'universal-cinema',
          context: {
            business: res.business,
            outlet: {
              id: res.outlet.id,
              name: res.outlet.name,
              currency: res.outlet.currency,
              tax_enabled: false,
            },
            service_context: {
              id: res.service_context.id,
              label: `${res.destination.screen_label} • Seat ${res.destination.seat_number}`,
              type: (res.service_context.type as 'DineIn' | 'Counter' | 'Takeaway') || 'Takeaway',
            },
            active_session: null,
          },
          cinemaDestination: {
            screenId: res.destination.screen_id,
            screenLabel: res.destination.screen_label,
            seatNumber: res.destination.seat_number,
            fulfillmentMode: res.destination.fulfillment_mode,
          },
          resolvedAt: new Date().toISOString(),
        };
        setSession(stored);
        return stored;
      } catch (err: unknown) {
        const message =
          err instanceof Error ? err.message : 'Unable to establish universal cinema session.';
        setError(message);
        throw new Error(message);
      } finally {
        setResolving(false);
      }
    },
    [apiClient],
  );

  const recoverUniversalSession = useCallback(async (): Promise<StoredCustomerSession | null> => {
    setResolving(true);
    setError(null);
    try {
      const res = await apiClient.getUniversalSession();
      if (!res.destination) {
        setSession(null);
        return null;
      }
      const stored: StoredCustomerSession = {
        qrToken: 'universal-cinema',
        context: {
          business: res.business,
          outlet: {
            id: res.outlet.id,
            name: res.outlet.name,
            currency: res.outlet.currency,
            tax_enabled: Boolean(res.outlet.tax_enabled),
          },
          service_context: {
            id: res.service_context.id,
            label: `${res.destination.screen_label ?? 'Screen'} • Seat ${res.destination.seat_number ?? ''}`,
            type: (res.service_context.type as 'DineIn' | 'Counter' | 'Takeaway') || 'Takeaway',
          },
          active_session: null,
        },
        cinemaDestination: {
          screenId: res.destination.screen_id,
          screenLabel: res.destination.screen_label ?? 'Screen',
          seatNumber: res.destination.seat_number ?? '',
          fulfillmentMode: res.destination.fulfillment_mode,
        },
        resolvedAt: new Date().toISOString(),
      };
      setSession(stored);
      return stored;
    } catch {
      setSession(null);
      return null;
    } finally {
      setResolving(false);
    }
  }, [apiClient]);

  const clearSession = useCallback(() => {
    setSession(null);
  }, []);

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
      establishUniversalSession,
      recoverUniversalSession,
      clearSession,
      clearError,
    }),
    [
      apiClient,
      session,
      resolving,
      error,
      resolveQrSession,
      establishUniversalSession,
      recoverUniversalSession,
      clearSession,
      clearError,
    ],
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
