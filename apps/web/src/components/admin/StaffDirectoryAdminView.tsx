'use client';

import { useState, useEffect, type FC, type FormEvent } from 'react';
import type { ApiClient } from '@asso/api-client';

export interface StaffRoleAssignmentItem {
  id: string;
  roleTemplateId?: string;
  roleName: string;
  roleType?: string;
  outletId?: string | null;
  outletName?: string | null;
  status?: string;
}

export interface AdminStaffUser {
  id: string;
  fullName: string;
  name?: string;
  phoneNumber?: string;
  phone?: string;
  email?: string;
  isActive: boolean;
  roles?: string[];
  roleAssignments?: StaffRoleAssignmentItem[];
  assignedOutlets?: Array<string | { outletId: string; outletName?: string }>;
}

export interface StaffRoleItem {
  id?: string;
  name: string;
}

export interface StaffDirectoryAdminViewProps {
  outletId: string;
  staffSessionToken: string;
  apiClient: ApiClient;
  userRole?: string;
}

export const StaffDirectoryAdminView: FC<StaffDirectoryAdminViewProps> = ({
  outletId,
  staffSessionToken,
  apiClient,
}) => {
  const [staffList, setStaffList] = useState<AdminStaffUser[]>([]);
  const [roles, setRoles] = useState<StaffRoleItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Create staff modal state
  const [showCreateModal, setShowCreateModal] = useState<boolean>(false);
  const [newFullName, setNewFullName] = useState<string>('');
  const [newPhone, setNewPhone] = useState<string>('');
  const [newEmail, setNewEmail] = useState<string>('');
  const [newInitialRole, setNewInitialRole] = useState<string>('Cashier');

  // Role management modal state
  const [managingStaff, setManagingStaff] = useState<AdminStaffUser | null>(null);
  const [selectedRoleToAssign, setSelectedRoleToAssign] = useState<string>('');

  const loadData = async () => {
    try {
      setLoading(true);
      setError(null);
      const staffRes = (await apiClient.listStaff(staffSessionToken)) as any[];
      const rolesRes = (await apiClient.listRoleTemplates(staffSessionToken).catch(() => [])) as any[];
      const normalizedStaff: AdminStaffUser[] = (Array.isArray(staffRes) ? staffRes : []).map((s) => {
        const assignments: StaffRoleAssignmentItem[] = Array.isArray(s.roleAssignments)
          ? s.roleAssignments
          : [];
        const roleNames = Array.isArray(s.roles)
          ? s.roles
          : assignments.map((a) => a.roleName).filter(Boolean);
        return {
          ...s,
          fullName: s.fullName || s.name || s.email || 'Staff Member',
          isActive: s.isActive ?? s.is_active ?? true,
          roles: roleNames,
          roleAssignments: assignments,
        };
      });
      const normalizedRoles: StaffRoleItem[] = (Array.isArray(rolesRes) ? rolesRes : []).map((r) => ({
        id: r.id,
        name: r.name || r.roleName || r.role_name,
      }));
      setStaffList(normalizedStaff);
      setRoles(normalizedRoles);
      if (normalizedRoles.length > 0 && !selectedRoleToAssign) {
        setSelectedRoleToAssign(normalizedRoles[0]?.name ?? '');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load staff directory';
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, [staffSessionToken]);

  const handleCreateStaff = async (e: FormEvent) => {
    e.preventDefault();
    try {
      setError(null);
      setSuccess(null);
      await apiClient.createStaffMember(
        {
          fullName: newFullName,
          phone: newPhone.trim() || undefined,
          email: newEmail.trim() || undefined,
          initialRole: newInitialRole || undefined,
          outletId,
        },
        staffSessionToken
      );

      setSuccess(`Staff member "${newFullName}" added successfully with role "${newInitialRole}".`);
      setShowCreateModal(false);
      setNewFullName('');
      setNewPhone('');
      setNewEmail('');
      void loadData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to create staff member';
      setError(msg);
    }
  };

  const handleToggleActive = async (staff: AdminStaffUser) => {
    const nextState = !staff.isActive;
    const actionLabel = nextState ? 'reactivate' : 'deactivate';
    const warning = nextState
      ? `Reactivate account for ${staff.fullName}?`
      : `Deactivate ${staff.fullName}? Per DEC-025, all active sessions and refresh tokens will be immediately invalidated.`;

    if (!window.confirm(warning)) return;

    try {
      setError(null);
      setSuccess(null);
      await apiClient.updateStaffMember(
        staff.id,
        {
          isActive: nextState,
        },
        staffSessionToken
      );
      setSuccess(`Staff member ${staff.fullName} ${actionLabel}d successfully.`);
      void loadData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : `Failed to ${actionLabel} staff member`;
      setError(msg);
    }
  };

  const handleAssignRole = async (e: FormEvent) => {
    e.preventDefault();
    if (!managingStaff || !selectedRoleToAssign) return;
    try {
      setError(null);
      setSuccess(null);
      await apiClient.assignStaffRole(
        managingStaff.id,
        {
          roleName: selectedRoleToAssign,
          outletId,
        },
        staffSessionToken
      );
      setSuccess(`Role "${selectedRoleToAssign}" assigned to ${managingStaff.fullName}.`);
      void loadData();
      setManagingStaff(null);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to assign role';
      setError(msg);
    }
  };

  const handleRevokeRole = async (roleName: string, assignmentId?: string) => {
    if (!managingStaff) return;
    const resolvedAssignmentId =
      assignmentId ||
      managingStaff.roleAssignments?.find((ra) => ra.roleName === roleName)?.id;

    if (!resolvedAssignmentId) {
      setError(`Cannot revoke "${roleName}": no active dynamic assignment ID found for this user.`);
      return;
    }

    if (!window.confirm(`Revoke role "${roleName}" from ${managingStaff.fullName}?`)) return;
    try {
      setError(null);
      setSuccess(null);
      await apiClient.revokeStaffRole(resolvedAssignmentId, staffSessionToken);
      setSuccess(`Role "${roleName}" revoked from ${managingStaff.fullName}.`);
      void loadData();
      setManagingStaff(null);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to revoke role';
      setError(msg);
    }
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px' }}>
        <div>
          <h1 style={{ fontSize: '24px', fontWeight: 'bold', color: '#0F172A', margin: '0 0 6px 0' }}>
            Staff Directory & Role RBAC (ADM-005)
          </h1>
          <p style={{ fontSize: '14px', color: '#64748B', margin: 0 }}>
            Manage staff profiles, assign operational roles, and enforce immediate token revocation upon deactivation (DEC-025).
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setShowCreateModal(true);
          }}
          style={{
            padding: '8px 16px',
            backgroundColor: '#2563EB',
            color: '#FFFFFF',
            border: 'none',
            borderRadius: '6px',
            fontSize: '13px',
            fontWeight: '600',
            cursor: 'pointer',
          }}
        >
          + Add Staff Member
        </button>
      </div>

      {error && (
        <div
          style={{
            padding: '12px 16px',
            backgroundColor: '#FEF2F2',
            border: '1px solid #FCA5A5',
            borderRadius: '6px',
            color: '#B91C1C',
            marginBottom: '16px',
            fontSize: '13px',
          }}
        >
          {error}
        </div>
      )}

      {success && (
        <div
          style={{
            padding: '12px 16px',
            backgroundColor: '#F0FDF4',
            border: '1px solid #86EFAC',
            borderRadius: '6px',
            color: '#15803D',
            marginBottom: '16px',
            fontSize: '13px',
          }}
        >
          {success}
        </div>
      )}

      {loading ? (
        <div style={{ padding: '32px', textAlign: 'center', color: '#64748B' }}>Loading staff directory...</div>
      ) : (
        <div
          style={{
            backgroundColor: '#FFFFFF',
            borderRadius: '8px',
            border: '1px solid #E2E8F0',
            overflow: 'hidden',
            boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
          }}
        >
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '13px' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid #E2E8F0', backgroundColor: '#F8FAFC' }}>
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Staff Member</th>
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Contact</th>
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Assigned Roles</th>
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Status</th>
                <th style={{ padding: '12px 16px', color: '#475569', fontWeight: '600' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {staffList.map((staff) => (
                <tr key={staff.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                  <td style={{ padding: '12px 16px' }}>
                    <div style={{ fontWeight: '600', color: '#0F172A' }}>{staff.fullName}</div>
                    <div style={{ fontSize: '11px', color: '#94A3B8', fontFamily: 'monospace' }}>
                      ID: {staff.id.slice(0, 8)}...
                    </div>
                  </td>
                  <td style={{ padding: '12px 16px', color: '#64748B' }}>
                    <div>{staff.email ?? '—'}</div>
                    <div style={{ fontSize: '12px' }}>{staff.phoneNumber ?? staff.phone ?? '—'}</div>
                  </td>
                  <td style={{ padding: '12px 16px' }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                      {staff.roles && staff.roles.length > 0 ? (
                        staff.roles.map((r: string) => (
                          <span
                            key={r}
                            style={{
                              padding: '2px 8px',
                              borderRadius: '4px',
                              fontSize: '11px',
                              fontWeight: '600',
                              backgroundColor: '#EFF6FF',
                              color: '#1D4ED8',
                            }}
                          >
                            {r}
                          </span>
                        ))
                      ) : (
                        <span style={{ color: '#94A3B8', fontStyle: 'italic' }}>No roles assigned</span>
                      )}
                    </div>
                  </td>
                  <td style={{ padding: '12px 16px' }}>
                    <span
                      style={{
                        padding: '3px 8px',
                        borderRadius: '4px',
                        fontSize: '11px',
                        fontWeight: '600',
                        backgroundColor: staff.isActive ? '#DCFCE7' : '#FEE2E2',
                        color: staff.isActive ? '#15803D' : '#DC2626',
                      }}
                    >
                      {staff.isActive ? 'Active' : 'Deactivated'}
                    </span>
                  </td>
                  <td style={{ padding: '12px 16px', display: 'flex', gap: '8px' }}>
                    <button
                      type="button"
                      onClick={() => {
                        setManagingStaff(staff);
                      }}
                      style={{
                        padding: '4px 10px',
                        backgroundColor: '#F1F5F9',
                        color: '#0F172A',
                        border: '1px solid #CBD5E1',
                        borderRadius: '4px',
                        fontSize: '12px',
                        cursor: 'pointer',
                      }}
                    >
                      Manage Roles
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void handleToggleActive(staff);
                      }}
                      style={{
                        padding: '4px 10px',
                        backgroundColor: staff.isActive ? '#FEF2F2' : '#F0FDF4',
                        color: staff.isActive ? '#DC2626' : '#15803D',
                        border: `1px solid ${staff.isActive ? '#FECACA' : '#86EFAC'}`,
                        borderRadius: '4px',
                        fontSize: '12px',
                        cursor: 'pointer',
                      }}
                    >
                      {staff.isActive ? 'Deactivate' : 'Reactivate'}
                    </button>
                  </td>
                </tr>
              ))}
              {staffList.length === 0 && (
                <tr>
                  <td colSpan={5} style={{ padding: '24px', textAlign: 'center', color: '#64748B' }}>
                    No staff records found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Add Staff Modal */}
      {showCreateModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px',
            zIndex: 50,
          }}
        >
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '8px',
              maxWidth: '440px',
              width: '100%',
              padding: '24px',
              boxShadow: '0 10px 25px rgba(0,0,0,0.15)',
            }}
          >
            <h3 style={{ fontSize: '18px', fontWeight: 'bold', color: '#0F172A', margin: '0 0 16px 0' }}>
              Add New Staff Member
            </h3>
            <form
              onSubmit={(e) => {
                void handleCreateStaff(e);
              }}
              style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}
            >
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#334155', marginBottom: '4px' }}>
                  Full Name
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Alice Smith"
                  value={newFullName}
                  onChange={(e) => {
                    setNewFullName(e.target.value);
                  }}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    border: '1px solid #CBD5E1',
                    borderRadius: '6px',
                    fontSize: '14px',
                    boxSizing: 'border-box',
                  }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#334155', marginBottom: '4px' }}>
                  Email Address
                </label>
                <input
                  type="email"
                  placeholder="alice@restaurant.com"
                  value={newEmail}
                  onChange={(e) => {
                    setNewEmail(e.target.value);
                  }}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    border: '1px solid #CBD5E1',
                    borderRadius: '6px',
                    fontSize: '14px',
                    boxSizing: 'border-box',
                  }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#334155', marginBottom: '4px' }}>
                  Phone Number
                </label>
                <input
                  type="tel"
                  placeholder="+919876543210"
                  value={newPhone}
                  onChange={(e) => {
                    setNewPhone(e.target.value);
                  }}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    border: '1px solid #CBD5E1',
                    borderRadius: '6px',
                    fontSize: '14px',
                    boxSizing: 'border-box',
                  }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: '500', color: '#334155', marginBottom: '4px' }}>
                  Initial Assigned Role
                </label>
                <select
                  value={newInitialRole}
                  onChange={(e) => {
                    setNewInitialRole(e.target.value);
                  }}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    border: '1px solid #CBD5E1',
                    borderRadius: '6px',
                    fontSize: '14px',
                    boxSizing: 'border-box',
                  }}
                >
                  <option value="Cashier">Cashier</option>
                  <option value="ShiftSupervisor">Shift Supervisor</option>
                  <option value="RestaurantManager">Restaurant Manager</option>
                  <option value="BusinessOwner">Business Owner</option>
                  <option value="KitchenExpediter">Kitchen Expediter</option>
                  <option value="KitchenStationOperator">Kitchen Station Operator</option>
                </select>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '8px' }}>
                <button
                  type="button"
                  onClick={() => {
                    setShowCreateModal(false);
                  }}
                  style={{
                    padding: '8px 14px',
                    backgroundColor: '#F1F5F9',
                    color: '#475569',
                    border: '1px solid #CBD5E1',
                    borderRadius: '6px',
                    fontSize: '13px',
                    cursor: 'pointer',
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  style={{
                    padding: '8px 16px',
                    backgroundColor: '#2563EB',
                    color: '#FFFFFF',
                    border: 'none',
                    borderRadius: '6px',
                    fontSize: '13px',
                    fontWeight: '600',
                    cursor: 'pointer',
                  }}
                >
                  Create Member
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Manage Roles Modal */}
      {managingStaff && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px',
            zIndex: 50,
          }}
        >
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '8px',
              maxWidth: '460px',
              width: '100%',
              padding: '24px',
              boxShadow: '0 10px 25px rgba(0,0,0,0.15)',
            }}
          >
            <h3 style={{ fontSize: '18px', fontWeight: 'bold', color: '#0F172A', margin: '0 0 6px 0' }}>
              Manage Roles: {managingStaff.fullName}
            </h3>
            <p style={{ fontSize: '13px', color: '#64748B', margin: '0 0 16px 0' }}>
              Assign or revoke operational roles for this user.
            </p>

            <div style={{ marginBottom: '20px' }}>
              <div style={{ fontSize: '13px', fontWeight: '600', color: '#334155', marginBottom: '8px' }}>
                Currently Assigned Roles
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                {((managingStaff.roleAssignments && managingStaff.roleAssignments.length > 0)
                  ? managingStaff.roleAssignments.map((ra) => ({ key: ra.id, roleName: ra.roleName, assignmentId: ra.id }))
                  : (managingStaff.roles ?? []).map((r) => ({ key: r, roleName: r, assignmentId: undefined }))
                ).length > 0 ? (
                  ((managingStaff.roleAssignments && managingStaff.roleAssignments.length > 0)
                    ? managingStaff.roleAssignments.map((ra) => ({ key: ra.id, roleName: ra.roleName, assignmentId: ra.id }))
                    : (managingStaff.roles ?? []).map((r) => ({ key: r, roleName: r, assignmentId: undefined }))
                  ).map((item) => (
                    <span
                      key={item.key}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        padding: '4px 10px',
                        borderRadius: '4px',
                        fontSize: '12px',
                        fontWeight: '600',
                        backgroundColor: '#EFF6FF',
                        color: '#1D4ED8',
                      }}
                    >
                      {item.roleName}
                      <button
                        type="button"
                        onClick={() => {
                          void handleRevokeRole(item.roleName, item.assignmentId);
                        }}
                        style={{
                          background: 'none',
                          border: 'none',
                          color: '#DC2626',
                          cursor: 'pointer',
                          fontWeight: 'bold',
                          padding: 0,
                        }}
                      >
                        ×
                      </button>
                    </span>
                  ))
                ) : (
                  <span style={{ fontSize: '13px', color: '#94A3B8' }}>No roles assigned currently.</span>
                )}
              </div>
            </div>

            <form
              onSubmit={(e) => {
                void handleAssignRole(e);
              }}
              style={{ borderTop: '1px solid #E2E8F0', paddingTop: '16px' }}
            >
              <div style={{ fontSize: '13px', fontWeight: '600', color: '#334155', marginBottom: '8px' }}>
                Assign Additional Role
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <select
                  value={selectedRoleToAssign}
                  onChange={(e) => {
                    setSelectedRoleToAssign(e.target.value);
                  }}
                  style={{
                    flex: 1,
                    padding: '8px 12px',
                    border: '1px solid #CBD5E1',
                    borderRadius: '6px',
                    fontSize: '13px',
                  }}
                >
                  {roles
                    .filter((r) => !managingStaff.roles?.includes(r.name))
                    .map((r) => (
                      <option key={r.id ?? r.name} value={r.name}>
                        {r.name}
                      </option>
                    ))}
                </select>
                <button
                  type="submit"
                  disabled={!selectedRoleToAssign}
                  style={{
                    padding: '8px 14px',
                    backgroundColor: '#16A34A',
                    color: '#FFFFFF',
                    border: 'none',
                    borderRadius: '6px',
                    fontSize: '13px',
                    fontWeight: '600',
                    cursor: 'pointer',
                  }}
                >
                  Assign
                </button>
              </div>
            </form>

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '20px' }}>
              <button
                type="button"
                onClick={() => {
                  setManagingStaff(null);
                }}
                style={{
                  padding: '8px 16px',
                  backgroundColor: '#F1F5F9',
                  color: '#475569',
                  border: '1px solid #CBD5E1',
                  borderRadius: '6px',
                  fontSize: '13px',
                  cursor: 'pointer',
                }}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
