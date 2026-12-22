'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { StaffProvider, useStaff } from '../../context/StaffContext';

const STAFF_NAV_ITEMS = [
  { label: 'Incoming Orders', href: '/staff/orders' },
  { label: 'Kitchen KDS', href: '/staff/kds' },
  { label: 'Reconciliation', href: '/staff/reconciliation' },
  { label: 'Cash Drawers', href: '/staff/cash-drawers' },
  { label: 'Escalations', href: '/staff/escalations' },
  { label: 'Voids & Write-offs', href: '/staff/reports/voids-writeoffs' },
  { label: 'Aging Receipts', href: '/staff/reports/unallocated-receipts' },
  { label: 'Day Close', href: '/staff/day-close' },
  { label: 'Owner Alerts', href: '/staff/alerts' },
  { label: 'Resolutions', href: '/staff/resolutions' },
];

function StaffShell({ children }: { children: ReactNode }) {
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
    logout,
  } = useStaff();

  useEffect(() => {
    if (authStatus === 'unauthenticated') {
      const next = encodeURIComponent(pathname || '/staff/orders');
      const reason = authError ? '&reason=expired' : '';
      router.replace(`/login?next=${next}${reason}`);
    }
  }, [authError, authStatus, pathname, router]);

  if (authStatus === 'loading') {
    return (
      <div style={{ padding: '48px', textAlign: 'center', color: '#475569', fontSize: '14px' }}>
        Verifying staff session...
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
        <Link href="/login" style={{ color: '#2563EB', fontSize: '14px', fontWeight: 600 }}>
          Go to Sign In
        </Link>
      </div>
    );
  }

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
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
          backgroundColor: '#1E293B',
          color: '#F8FAFC',
          padding: '12px 24px',
          borderBottom: '1px solid #334155',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          <Link
            href="/"
            style={{
              color: '#F8FAFC',
              textDecoration: 'none',
              fontWeight: 'bold',
              fontSize: '18px',
              letterSpacing: '-0.025em',
            }}
          >
            ASSO Operations
          </Link>
          <span
            style={{
              fontSize: '12px',
              padding: '2px 8px',
              borderRadius: '4px',
              backgroundColor: '#334155',
              color: '#94A3B8',
            }}
          >
            Staff Console
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          {/* Assigned Outlet Selector (server-sourced) */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <label htmlFor="staff-outlet-select" style={{ fontSize: '12px', color: '#94A3B8' }}>
              Outlet:
            </label>
            <select
              id="staff-outlet-select"
              value={outletId}
              onChange={(e) => setOutletId(e.target.value)}
              disabled={assignedOutlets.length === 0}
              style={{
                backgroundColor: '#0F172A',
                color: '#F8FAFC',
                border: '1px solid #475569',
                borderRadius: '4px',
                padding: '4px 8px',
                fontSize: '12px',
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

          {/* Real authenticated role & permission summary (no client-side role switcher) */}
          {staffUser && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span
                style={{
                  fontSize: '12px',
                  padding: '3px 8px',
                  borderRadius: '4px',
                  backgroundColor: '#0F172A',
                  border: '1px solid #475569',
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
          gap: '8px',
          overflowX: 'auto',
        }}
      >
        {STAFF_NAV_ITEMS.map((item) => {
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
          maxWidth: '1200px',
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

export default function StaffLayout({ children }: { children: ReactNode }) {
  return (
    <StaffProvider bootstrapFromServer={true}>
      <StaffShell>{children}</StaffShell>
    </StaffProvider>
  );
}
