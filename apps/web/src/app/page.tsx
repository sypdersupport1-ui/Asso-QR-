import React from 'react';
import Link from 'next/link';

export default function HomePage() {
  const adminRoutes = [
    {
      title: 'Business & Outlet Settings',
      href: '/admin/business',
      description: 'Business profile, operating cutoff (04:00 AM), and kitchen fulfillment handover mode.',
      badge: 'ADM-001',
    },
    {
      title: 'Menu Categories & Hierarchy',
      href: '/admin/menu/categories',
      description: 'Master category taxonomy, display sorting, and activation management.',
      badge: 'ADM-002',
    },
    {
      title: 'Base Menu Items Catalog',
      href: '/admin/menu/items',
      description: 'Master dish catalog, descriptions, dietary classification, and integer paise base pricing.',
      badge: 'ADM-002',
    },
    {
      title: 'Pricing & Outlet Overrides',
      href: '/admin/menu/pricing',
      description: 'Location-specific price overrides and sensitive-action threshold approval routing.',
      badge: 'ADM-002',
    },
    {
      title: 'Item Availability & 86ing',
      href: '/admin/menu/availability',
      description: 'Instant out-of-stock 86ing toggle for live dining operations and customer QR menus.',
      badge: 'ADM-008',
    },
    {
      title: 'Staff Directory & RBAC',
      href: '/admin/staff',
      description: 'Staff profiles, operational roles, and immediate token revocation on deactivation.',
      badge: 'ADM-005',
    },
    {
      title: 'Sensitive-Action Approval Policies',
      href: '/admin/approval-policies',
      description: 'Monetary thresholds, expiry timeouts, and dual-custody managerial authorization.',
      badge: 'ADM-009',
    },
  ];

  const staffRoutes = [
    {
      title: 'Reconciliation & Dashboard',
      href: '/staff/reconciliation',
      description: 'Unified operational console, daily POS tender summaries, and drawer rollups.',
      badge: 'All Roles',
    },
    {
      title: 'Cash Drawer Shift Management',
      href: '/staff/cash-drawers',
      description: 'Open shift floats, record cash movements (drops/payouts), and physical count closing.',
      badge: 'Cashier / Supervisor',
    },
    {
      title: 'Manager Escalation Reviews',
      href: '/staff/escalations',
      description: 'Review conditional shift closes, anti-self-approval enforcement, and unblock next shift.',
      badge: 'Manager / Owner',
    },
    {
      title: 'Voids & Write-Offs Audit',
      href: '/staff/reports/voids-writeoffs',
      description: 'Statutory audit logs for cashier payment voids, walkout write-offs, and refunds.',
      badge: 'Audit / Manager',
    },
    {
      title: 'Unallocated Receipts Aging',
      href: '/staff/reports/unallocated-receipts',
      description: 'Aging brackets (<24h, 24-48h, 48h-7d, >7d) for external customer payments.',
      badge: 'Manager / Owner',
    },
    {
      title: 'Business-Day Close (04:00 AM)',
      href: '/staff/day-close',
      description: 'Audited operational close (Option 17.1B) with carried-forward open sessions visibility.',
      badge: 'Dual Custody',
    },
    {
      title: 'Business Owner Outbox Alerts',
      href: '/staff/alerts',
      description: 'GAP-2E.5-02 durable outbox notifications for high cash variances (> ₹1,000).',
      badge: 'Owner Only',
    },
    {
      title: 'Manager Partial-Payment Resolutions',
      href: '/staff/resolutions',
      description: 'Resolve expired or stalled pay-first orders with captured customer funds.',
      badge: 'Manager',
    },
  ];

  return (
    <div style={{ maxWidth: '1100px', margin: '40px auto', padding: '0 20px' }}>
      <header style={{ marginBottom: '32px' }}>
        <h1 style={{ fontSize: '28px', fontWeight: 'bold', color: '#111827', margin: '0 0 8px 0' }}>
          ASSO QR Order — Staff Operations Portal
        </h1>
        <p style={{ fontSize: '15px', color: '#4B5563', margin: 0 }}>
          Phase 2E.5 Reconciliation, Reporting & Business-Day Close Application
        </p>
      </header>

      <section style={{ marginBottom: '32px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
          <h2 style={{ fontSize: '18px', fontWeight: '600', color: '#1E293B', margin: 0 }}>
            Workstream 1A — Administration & Menu Control Center
          </h2>
          <Link
            href="/admin"
            style={{ fontSize: '13px', color: '#2563EB', fontWeight: '600', textDecoration: 'none' }}
          >
            Open Admin Dashboard →
          </Link>
        </div>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))',
            gap: '16px',
          }}
        >
          {adminRoutes.map((route) => (
            <Link
              key={route.href}
              href={route.href}
              style={{
                textDecoration: 'none',
                display: 'block',
                backgroundColor: '#FFFFFF',
                borderRadius: '8px',
                padding: '20px',
                border: '1px solid #E2E8F0',
                boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
                transition: 'border-color 0.15s, box-shadow 0.15s',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                <h3 style={{ fontSize: '16px', fontWeight: '600', color: '#0F172A', margin: 0 }}>
                  {route.title}
                </h3>
                <span
                  style={{
                    fontSize: '11px',
                    fontWeight: '600',
                    padding: '2px 8px',
                    borderRadius: '12px',
                    backgroundColor: '#F0FDF4',
                    color: '#16A34A',
                  }}
                >
                  {route.badge}
                </span>
              </div>
              <p style={{ fontSize: '13px', color: '#64748B', margin: 0, lineHeight: '1.4' }}>
                {route.description}
              </p>
            </Link>
          ))}
        </div>
      </section>

      <section style={{ marginBottom: '32px' }}>
        <h2 style={{ fontSize: '18px', fontWeight: '600', color: '#374151', marginBottom: '16px' }}>
          Operational Staff Interfaces
        </h2>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))',
            gap: '16px',
          }}
        >
          {staffRoutes.map((route) => (
            <Link
              key={route.href}
              href={route.href}
              style={{
                textDecoration: 'none',
                display: 'block',
                backgroundColor: '#FFFFFF',
                borderRadius: '8px',
                padding: '20px',
                border: '1px solid #E5E7EB',
                boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
                transition: 'border-color 0.15s, box-shadow 0.15s',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                <h3 style={{ fontSize: '16px', fontWeight: '600', color: '#111827', margin: 0 }}>
                  {route.title}
                </h3>
                <span
                  style={{
                    fontSize: '11px',
                    fontWeight: '600',
                    padding: '2px 8px',
                    borderRadius: '12px',
                    backgroundColor: '#EFF6FF',
                    color: '#1D4ED8',
                  }}
                >
                  {route.badge}
                </span>
              </div>
              <p style={{ fontSize: '13px', color: '#6B7280', margin: 0, lineHeight: '1.4' }}>
                {route.description}
              </p>
            </Link>
          ))}
        </div>
      </section>

      <section style={{ borderTop: '1px solid #E5E7EB', paddingTop: '24px' }}>
        <h2 style={{ fontSize: '18px', fontWeight: '600', color: '#374151', marginBottom: '16px' }}>
          Customer Ordering Interface
        </h2>
        <Link
          href="/customer/checkout?order_id=ord-mock-01&outlet_id=11111111-1111-1111-1111-111111111111&tenant_id=11111111-1111-1111-1111-111111111111&token=mock-track-token"
          style={{
            textDecoration: 'none',
            display: 'inline-block',
            backgroundColor: '#FFFFFF',
            borderRadius: '8px',
            padding: '16px 20px',
            border: '1px solid #E5E7EB',
            boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
          }}
        >
          <h3 style={{ fontSize: '15px', fontWeight: '600', color: '#111827', margin: '0 0 4px 0' }}>
            Customer Pay-First Checkout View
          </h3>
          <p style={{ fontSize: '13px', color: '#6B7280', margin: 0 }}>
            Pay-first QR ordering status, hold timer, payment initiation, and expiry handling.
          </p>
        </Link>
      </section>
    </div>
  );
}

