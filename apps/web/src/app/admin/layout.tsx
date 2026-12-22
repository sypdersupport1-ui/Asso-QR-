'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import React, { useEffect } from 'react';
import { StaffProvider, useStaff } from '../../context/StaffContext';

const ADMIN_NAV_ITEMS = [
  { label: 'Overview', href: '/admin' },
  { label: 'Business & Outlets', href: '/admin/business' },
  { label: 'Tables & QR Codes', href: '/admin/tables' },
  { label: 'Categories', href: '/admin/menu/categories' },
  { label: 'Menu Items', href: '/admin/menu/items' },
  { label: 'Modifiers', href: '/admin/menu/modifiers' },
  { label: 'Pricing & Overrides', href: '/admin/menu/pricing' },
  { label: 'Item Availability (86ing)', href: '/admin/menu/availability' },
  { label: 'Staff Directory', href: '/admin/staff' },
  { label: 'Roles & Permissions', href: '/admin/staff/roles' },
  { label: 'Approval Policies', href: '/admin/approval-policies' },
];

function AdminShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const {
    outletId,
    setOutletId,
    assignedOutlets,
    staffUser,
    userRole,
    permissions,
    authStatus,
    authError,
    isMockMode,
    refreshSession,
    logout,
  } = useStaff();

  useEffect(() => {
    if (authStatus === 'unauthenticated') {
      const next = encodeURIComponent(pathname || '/admin');
      const reason = authError ? '&reason=expired' : '';
      router.replace(`/login?next=${next}${reason}`);
    }
  }, [authError, authStatus, pathname, router]);

  if (authStatus === 'loading') {
    return (
      <div style={{ padding: '48px', textAlign: 'center', color: '#475569', fontSize: '14px' }}>
        Verifying administrator session...
      </div>
    );
  }

  if (authStatus === 'unauthenticated') {
    return (
      <div style={{ padding: '48px', textAlign: 'center', color: '#475569', fontSize: '14px' }}>
        Redirecting to sign in...
      </div>
    );
  }

  if (authStatus === 'error') {
    return (
      <div style={{ padding: '48px', maxWidth: '480px', margin: '0 auto', textAlign: 'center' }}>
        <h2 style={{ color: '#991B1B', fontSize: '18px', marginBottom: '8px' }}>
          Unable to verify session
        </h2>
        <p style={{ color: '#475569', fontSize: '14px', marginBottom: '16px' }}>
          {authError || 'The authentication service could not be reached.'}
        </p>
        <div style={{ display: 'flex', justifyContent: 'center', gap: '12px' }}>
          <button
            type="button"
            onClick={() => void refreshSession()}
            style={{
              padding: '8px 14px',
              borderRadius: '6px',
              border: '1px solid #CBD5E1',
              backgroundColor: '#FFFFFF',
              cursor: 'pointer',
              fontSize: '13px',
            }}
          >
            Retry
          </button>
          <Link href="/login" style={{ padding: '8px 14px', color: '#2563EB', fontSize: '14px', fontWeight: 600 }}>
            Sign In
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', backgroundColor: '#F8FAFC' }}>
      {isMockMode && (
        <div
          style={{
            backgroundColor: '#FEF08A',
            color: '#854D0E',
            padding: '6px 24px',
            fontSize: '12px',
            fontWeight: 600,
            borderBottom: '1px solid #EAB308',
          }}
        >
          DEV MOCK MODE ONLY (NEXT_PUBLIC_MOCK_API=true) — Disabled in production builds.
        </div>
      )}

      {/* Top Header Bar */}
      <header
        style={{
          backgroundColor: '#0F172A',
          color: '#F8FAFC',
          padding: '12px 24px',
          borderBottom: '1px solid #1E293B',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          <Link
            href="/admin"
            style={{
              color: '#F8FAFC',
              textDecoration: 'none',
              fontWeight: 'bold',
              fontSize: '18px',
              letterSpacing: '-0.025em',
            }}
          >
            ASSO Administration
          </Link>
          <span
            style={{
              fontSize: '11px',
              padding: '2px 8px',
              borderRadius: '4px',
              backgroundColor: '#1E293B',
              color: '#94A3B8',
              border: '1px solid #334155',
            }}
          >
            Control Center
          </span>
          <Link
            href="/staff/reconciliation"
            style={{
              fontSize: '12px',
              color: '#60A5FA',
              textDecoration: 'none',
              marginLeft: '8px',
            }}
          >
            ← Staff Operations
          </Link>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          {/* Assigned Outlet Selector (server-sourced) */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <label htmlFor="admin-outlet-select" style={{ fontSize: '12px', color: '#94A3B8' }}>
              Outlet Context:
            </label>
            <select
              id="admin-outlet-select"
              value={outletId}
              onChange={(e) => setOutletId(e.target.value)}
              disabled={assignedOutlets.length === 0}
              style={{
                backgroundColor: '#1E293B',
                color: '#F8FAFC',
                border: '1px solid #334155',
                borderRadius: '4px',
                padding: '4px 8px',
                fontSize: '12px',
                maxWidth: '260px',
              }}
            >
              {assignedOutlets.length === 0 ? (
                <option value="">No assigned outlets</option>
              ) : (
                assignedOutlets.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))
              )}
            </select>
          </div>

          {/* Authenticated identity & permissions badge (no client-side role switcher) */}
          {staffUser && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span
                style={{
                  fontSize: '12px',
                  padding: '3px 8px',
                  borderRadius: '4px',
                  backgroundColor: '#1E293B',
                  border: '1px solid #334155',
                  color: '#E2E8F0',
                }}
                title={`Permissions: ${permissions.map((p) => p.permission_id).join(', ') || 'none'}`}
              >
                {staffUser.name} · {staffUser.role || userRole || 'Staff'} ({permissions.length} perms)
              </span>
              <button
                type="button"
                onClick={() => void logout()}
                style={{
                  backgroundColor: '#334155',
                  color: '#F8FAFC',
                  border: '1px solid #475569',
                  borderRadius: '4px',
                  padding: '4px 10px',
                  fontSize: '12px',
                  cursor: 'pointer',
                }}
              >
                Sign Out
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Navigation Tabs Subheader */}
      <nav
        style={{
          backgroundColor: '#FFFFFF',
          borderBottom: '1px solid #E2E8F0',
          padding: '0 24px',
          display: 'flex',
          gap: '4px',
          overflowX: 'auto',
        }}
      >
        {ADMIN_NAV_ITEMS.map((item) => {
          const isActive = pathname === item.href;
          return (
            <Link
              key={item.href}
              href={item.href}
              style={{
                padding: '12px 14px',
                fontSize: '13px',
                fontWeight: isActive ? '600' : '500',
                color: isActive ? '#2563EB' : '#64748B',
                textDecoration: 'none',
                borderBottom: isActive ? '2px solid #2563EB' : '2px solid transparent',
                whiteSpace: 'nowrap',
                transition: 'color 0.15s, border-color 0.15s',
              }}
            >
              {item.label}
            </Link>
          );
        })}
      </nav>

      {/* Main Content Viewport */}
      <main
        style={{
          flex: 1,
          padding: '24px',
          maxWidth: '1240px',
          width: '100%',
          margin: '0 auto',
          boxSizing: 'border-box',
        }}
      >
        {children}
      </main>
    </div>
  );
}

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <StaffProvider bootstrapFromServer={true}>
      <AdminShell>{children}</AdminShell>
    </StaffProvider>
  );
}
