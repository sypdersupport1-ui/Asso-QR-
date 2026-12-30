export type StaffRole = 'Cashier' | 'ShiftSupervisor' | 'RestaurantManager' | 'BusinessOwner';

export interface StaffRoleAssignmentSummary {
  role_template_id: string;
  role_name: string;
  outlet_id: string | null;
  is_system_template?: boolean;
}

export interface StaffPermissionGrant {
  permission_id: string;
  outlet_ids: string[];
  tenant_wide: boolean;
}

/**
 * Resolves Cinema SeatDelivery manager capability strictly from validated dynamic
 * role assignments scoped to the active outlet. Legacy `staff_users.role = 'Manager'`
 * alone never grants manager capability, and unknown/malformed inputs fail closed.
 */
export function resolveDeliveryManagerCapability(
  roleAssignments: unknown,
  outletId: string,
): boolean {
  if (!Array.isArray(roleAssignments) || !outletId) return false;
  return roleAssignments.some((entry) => {
    if (!entry || typeof entry !== 'object') return false;
    const a = entry as Partial<StaffRoleAssignmentSummary>;
    if (typeof a.role_name !== 'string') return false;
    if (a.outlet_id !== null && a.outlet_id !== outletId) return false;
    if (a.role_name === 'ShiftSupervisor' || a.role_name === 'RestaurantManager') {
      return true;
    }
    if (a.role_name === 'BusinessOwner' || a.role_name === 'Business Owner') {
      return a.is_system_template === true;
    }
    return false;
  });
}

/**
 * Resolves `seat_delivery.receive` capability from server-authoritative permissions.
 */
export function resolveSeatDeliveryReceiveCapability(
  permissions: unknown,
  outletId: string,
  mockMode = false,
): boolean {
  if (mockMode) return true;
  if (!Array.isArray(permissions) || !outletId) return false;
  const grant = permissions.find(
    (p): p is StaffPermissionGrant =>
      Boolean(p) &&
      typeof p === 'object' &&
      (p as Partial<StaffPermissionGrant>).permission_id === 'seat_delivery.receive',
  );
  if (!grant) return false;
  if (grant.tenant_wide === true) return true;
  return Array.isArray(grant.outlet_ids) && grant.outlet_ids.includes(outletId);
}

/**
 * Resolves effective StaffRole, preferring validated dynamic manager roles
 * and never promoting legacy `Manager` without a matching dynamic role assignment.
 */
export function resolveEffectiveStaffRole(
  legacyRole: string | undefined,
  roleAssignments: unknown,
  outletId: string,
): StaffRole {
  if (Array.isArray(roleAssignments) && outletId) {
    const scoped = roleAssignments.filter((entry): entry is StaffRoleAssignmentSummary => {
      if (!entry || typeof entry !== 'object') return false;
      const a = entry as Partial<StaffRoleAssignmentSummary>;
      return typeof a.role_name === 'string' && (a.outlet_id === null || a.outlet_id === outletId);
    });
    if (
      scoped.some(
        (a) =>
          (a.role_name === 'BusinessOwner' || a.role_name === 'Business Owner') &&
          a.is_system_template === true,
      )
    ) {
      return 'BusinessOwner';
    }
    if (scoped.some((a) => a.role_name === 'RestaurantManager')) {
      return 'RestaurantManager';
    }
    if (scoped.some((a) => a.role_name === 'ShiftSupervisor')) {
      return 'ShiftSupervisor';
    }
  }
  if (
    legacyRole === 'Cashier' ||
    legacyRole === 'ShiftSupervisor' ||
    legacyRole === 'RestaurantManager' ||
    legacyRole === 'BusinessOwner'
  ) {
    return legacyRole;
  }
  return 'Cashier';
}
