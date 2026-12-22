'use client';

import { useState, useEffect, type FC } from 'react';
import type { ApiClient } from '@asso/api-client';

export interface RoleTemplate {
  id?: string;
  name: string;
  level?: number;
  description?: string;
  permissions?: string[];
}

export interface RolesPermissionsAdminViewProps {
  outletId: string;
  staffSessionToken: string;
  apiClient: ApiClient;
  userRole?: string;
}

export const RolesPermissionsAdminView: FC<RolesPermissionsAdminViewProps> = ({
  staffSessionToken,
  apiClient,
}) => {
  const [roles, setRoles] = useState<RoleTemplate[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = async () => {
    try {
      setLoading(true);
      setError(null);
      const res = (await apiClient.listRoleTemplates(staffSessionToken)) as RoleTemplate[];
      setRoles(Array.isArray(res) ? res : []);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to load role templates';
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, [staffSessionToken]);

  return (
    <div>
      <div style={{ marginBottom: '24px' }}>
        <h1 style={{ fontSize: '24px', fontWeight: 'bold', color: '#0F172A', margin: '0 0 6px 0' }}>
          Role Templates & Permission Matrix
        </h1>
        <p style={{ fontSize: '14px', color: '#64748B', margin: 0 }}>
          Canonical system role definitions and granular capabilities enforced by backend RBAC middleware.
        </p>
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

      {loading ? (
        <div style={{ padding: '32px', textAlign: 'center', color: '#64748B' }}>Loading roles & permissions...</div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: '16px' }}>
          {roles.map((role) => (
            <div
              key={role.id ?? role.name}
              style={{
                backgroundColor: '#FFFFFF',
                borderRadius: '8px',
                border: '1px solid #E2E8F0',
                padding: '20px',
                boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                <h3 style={{ fontSize: '16px', fontWeight: 'bold', color: '#0F172A', margin: 0 }}>{role.name}</h3>
                <span
                  style={{
                    padding: '2px 8px',
                    borderRadius: '12px',
                    fontSize: '11px',
                    fontWeight: '600',
                    backgroundColor: '#F1F5F9',
                    color: '#475569',
                  }}
                >
                  Level {String(role.level ?? 1)}
                </span>
              </div>
              <p style={{ fontSize: '13px', color: '#64748B', margin: '0 0 16px 0', minHeight: '36px' }}>
                {role.description ?? 'System defined operational role'}
              </p>

              <div>
                <div style={{ fontSize: '12px', fontWeight: '600', color: '#475569', marginBottom: '6px' }}>
                  Granted Permissions ({String(role.permissions?.length ?? 0)})
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                  {role.permissions && role.permissions.length > 0 ? (
                    role.permissions.map((p: string) => (
                      <span
                        key={p}
                        style={{
                          padding: '2px 6px',
                          borderRadius: '4px',
                          fontSize: '11px',
                          fontFamily: 'monospace',
                          backgroundColor: '#F8FAFC',
                          border: '1px solid #E2E8F0',
                          color: '#334155',
                        }}
                      >
                        {p}
                      </span>
                    ))
                  ) : (
                    <span style={{ fontSize: '12px', color: '#94A3B8', fontStyle: 'italic' }}>Standard capabilities</span>
                  )}
                </div>
              </div>
            </div>
          ))}
          {roles.length === 0 && (
            <div style={{ padding: '24px', textAlign: 'center', color: '#64748B' }}>No role templates found.</div>
          )}
        </div>
      )}
    </div>
  );
};
