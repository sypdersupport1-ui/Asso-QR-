'use client';

import { ApiClient, type StaffBootstrapProfile } from '@asso/api-client';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type FC,
  type ReactNode,
} from 'react';
import { getStaffApiBaseUrl, isLocalMockMode } from '../lib/customer-api';
import {
  type StaffRole,
  type StaffRoleAssignmentSummary,
  type StaffPermissionGrant,
  resolveDeliveryManagerCapability,
  resolveSeatDeliveryReceiveCapability,
  resolveEffectiveStaffRole,
} from '../lib/staff-capabilities';

export {
  getStaffApiBaseUrl,
  isLocalMockMode,
  type StaffRole,
  type StaffRoleAssignmentSummary,
  type StaffPermissionGrant,
  resolveDeliveryManagerCapability,
  resolveSeatDeliveryReceiveCapability,
  resolveEffectiveStaffRole,
};

export type StaffAuthStatus = 'loading' | 'authenticated' | 'unauthenticated' | 'error';

export interface AssignedOutletSummary {
  id: string;
  name: string;
  timezone: string;
  is_active: boolean;
}

export interface StaffUserProfile {
  id: string;
  tenant_id: string;
  name: string;
  email: string;
  phone: string | null;
  role: string;
  is_active: boolean;
}

export interface StaffSessionMetadata {
  id: string;
  authenticated_at: string;
  last_activity_at: string;
  idle_expires_at: string;
  absolute_expires_at: string;
}

export interface StaffContextValue {
  outletId: string;
  setOutletId: (id: string) => void;
  /** Empty string in browser HttpOnly cookie mode; non-empty only when injected in tests. */
  staffSessionToken: string;
  setStaffSessionToken: (token: string) => void;
  currentUserId: string;
  setCurrentUserId: (id: string) => void;
  userRole: StaffRole;
  setUserRole: (role: StaffRole) => void;
  staffUser: StaffUserProfile | null;
  session: StaffSessionMetadata | null;
  assignedOutlets: AssignedOutletSummary[];
  roleAssignments: StaffRoleAssignmentSummary[];
  permissions: StaffPermissionGrant[];
  hasPermission: (permissionId: string, targetOutletId?: string | null) => boolean;
  canManageDelivery: boolean;
  authStatus: StaffAuthStatus;
  authError: string | null;
  isMockMode: boolean;
  refreshSession: () => Promise<void>;
  logout: () => Promise<void>;
  apiClient: ApiClient;
}

const defaultApiClient = new ApiClient(getStaffApiBaseUrl());

export const StaffContext = createContext<StaffContextValue | null>(null);

export interface StaffProviderProps {
  children: ReactNode;
  initialOutletId?: string;
  initialRole?: StaffRole;
  initialUserId?: string;
  initialToken?: string;
  apiClient?: ApiClient;
  /** Set true by StaffLayout / AdminLayout to bootstrap from GET /staff/v1/auth/me. */
  bootstrapFromServer?: boolean;
}

export const StaffProvider: FC<StaffProviderProps> = ({
  children,
  initialOutletId = '',
  initialRole = 'Cashier',
  initialUserId = '',
  initialToken = '',
  apiClient = defaultApiClient,
  bootstrapFromServer = false,
}) => {
  const mockMode = isLocalMockMode();

  const [outletId, setOutletId] = useState<string>(initialOutletId);
  const [userRole, setUserRole] = useState<StaffRole>(initialRole);
  const [currentUserId, setCurrentUserId] = useState<string>(initialUserId);
  const [staffSessionToken, setStaffSessionToken] = useState<string>(initialToken);
  const [staffUser, setStaffUser] = useState<StaffUserProfile | null>(null);
  const [session, setSession] = useState<StaffSessionMetadata | null>(null);
  const [assignedOutlets, setAssignedOutlets] = useState<AssignedOutletSummary[]>([]);
  const [roleAssignments, setRoleAssignments] = useState<StaffRoleAssignmentSummary[]>([]);
  const [permissions, setPermissions] = useState<StaffPermissionGrant[]>([]);
  const [authStatus, setAuthStatus] = useState<StaffAuthStatus>(
    bootstrapFromServer && !mockMode ? 'loading' : 'authenticated',
  );
  const [authError, setAuthError] = useState<string | null>(null);

  const applyProfile = useCallback((profile: StaffBootstrapProfile) => {
    const resolvedOutletId =
      outletId && profile.assigned_outlets.some((o) => o.id === outletId)
        ? outletId
        : (profile.assigned_outlets[0]?.id ?? '');
    setStaffUser(profile.staff_user);
    setSession(profile.session);
    setCurrentUserId(profile.staff_user.id);
    setUserRole(
      resolveEffectiveStaffRole(
        profile.staff_user.role,
        profile.role_assignments,
        resolvedOutletId,
      ),
    );
    setStaffSessionToken(''); // Browser auth uses HttpOnly cookie only; never hold bearer token in state
    setAssignedOutlets(profile.assigned_outlets);
    setRoleAssignments(profile.role_assignments);
    setPermissions(profile.permissions);

    setOutletId((prev) => {
      if (prev && profile.assigned_outlets.some((o) => o.id === prev)) {
        return prev;
      }
      return profile.assigned_outlets[0]?.id ?? '';
    });
    setAuthStatus('authenticated');
    setAuthError(null);
  }, [outletId]);

  const clearAuthState = useCallback((nextStatus: StaffAuthStatus, errorMessage: string | null) => {
    setStaffUser(null);
    setSession(null);
    setCurrentUserId('');
    setUserRole('Cashier');
    setStaffSessionToken('');
    setAssignedOutlets([]);
    setRoleAssignments([]);
    setPermissions([]);
    setOutletId('');
    setAuthStatus(nextStatus);
    setAuthError(errorMessage);
  }, []);

  const refreshSession = useCallback(async () => {
    if (mockMode) {
      // Development-only explicit mock mode (strictly disabled in production builds)
      try {
        const res: unknown = await apiClient.listOutlets();
        const list: Array<{ id: string; name: string; timezone?: string; is_active?: boolean }> =
          Array.isArray(res)
            ? (res as Array<{ id: string; name: string; timezone?: string; is_active?: boolean }>)
            : ((res as { outlets?: Array<{ id: string; name: string; timezone?: string; is_active?: boolean }> }).outlets ?? []);
        const normalized: AssignedOutletSummary[] = list.map((o) => ({
          id: o.id,
          name: o.name,
          timezone: o.timezone ?? 'Asia/Kolkata',
          is_active: o.is_active ?? true,
        }));
        setAssignedOutlets(normalized);
        setOutletId((prev) => (prev && normalized.some((o) => o.id === prev) ? prev : (normalized[0]?.id ?? '')));
      } catch {
        // Leave outlet list empty if mock server is offline
      }
      setAuthStatus('authenticated');
      setAuthError(null);
      return;
    }

    setAuthStatus('loading');
    setAuthError(null);
    try {
      const profile = await apiClient.getCurrentStaff();
      applyProfile(profile);
    } catch (err: unknown) {
      const status = (err as { status?: number; statusCode?: number })?.status ??
        (err as { status?: number; statusCode?: number })?.statusCode;
      if (status === 401 || (err instanceof Error && /401|unauthorized|expired|revoked|session/i.test(err.message))) {
        clearAuthState('unauthenticated', err instanceof Error ? err.message : 'Session expired');
      } else {
        clearAuthState('error', err instanceof Error ? err.message : 'Failed to verify staff session');
      }
    }
  }, [apiClient, applyProfile, clearAuthState, mockMode]);

  const logout = useCallback(async () => {
    if (!mockMode) {
      try {
        await apiClient.logoutStaff();
      } catch {
        // Proceed with clearing client state even if server already revoked the session
      }
    }
    clearAuthState('unauthenticated', null);
  }, [apiClient, clearAuthState, mockMode]);

  useEffect(() => {
    if (bootstrapFromServer) {
      void refreshSession();
    }
  }, [bootstrapFromServer, refreshSession]);

  // Monitor session absolute & idle expiry timestamps on client for prompt redirect UX
  useEffect(() => {
    if (mockMode || authStatus !== 'authenticated' || !session) return;
    const idleMs = new Date(session.idle_expires_at).getTime();
    const absMs = new Date(session.absolute_expires_at).getTime();
    const earliestExpiryMs = Math.min(idleMs, absMs);
    const delayMs = earliestExpiryMs - Date.now();

    if (delayMs <= 0) {
      clearAuthState('unauthenticated', 'Your session has expired.');
      return;
    }
    const timer = window.setTimeout(() => {
      clearAuthState('unauthenticated', 'Your session has expired.');
    }, Math.min(delayMs, 2147483647));

    return () => window.clearTimeout(timer);
  }, [authStatus, clearAuthState, mockMode, session]);

  const hasPermission = useCallback(
    (permissionId: string, targetOutletId?: string | null): boolean => {
      if (mockMode) return true;
      const grant = permissions.find((p) => p.permission_id === permissionId);
      if (!grant) return false;
      if (grant.tenant_wide) return true;
      if (!targetOutletId) return grant.outlet_ids.length > 0;
      return grant.outlet_ids.includes(targetOutletId);
    },
    [mockMode, permissions],
  );

  const canManageDelivery = useMemo(
    () => (mockMode ? true : resolveDeliveryManagerCapability(roleAssignments, outletId)),
    [mockMode, roleAssignments, outletId],
  );

  const value = useMemo<StaffContextValue>(
    () => ({
      outletId,
      setOutletId,
      staffSessionToken,
      setStaffSessionToken,
      currentUserId,
      setCurrentUserId,
      userRole,
      setUserRole,
      staffUser,
      session,
      assignedOutlets,
      roleAssignments,
      permissions,
      hasPermission,
      canManageDelivery,
      authStatus,
      authError,
      isMockMode: mockMode,
      refreshSession,
      logout,
      apiClient,
    }),
    [
      outletId,
      staffSessionToken,
      currentUserId,
      userRole,
      staffUser,
      session,
      assignedOutlets,
      roleAssignments,
      permissions,
      hasPermission,
      canManageDelivery,
      authStatus,
      authError,
      mockMode,
      refreshSession,
      logout,
      apiClient,
    ],
  );

  return <StaffContext.Provider value={value}>{children}</StaffContext.Provider>;
};

export function useStaff(): StaffContextValue {
  const ctx = useContext(StaffContext);
  if (!ctx) {
    throw new Error('useStaff must be used within a StaffProvider');
  }
  return ctx;
}
