'use client';

import { useState, useEffect, type FC } from 'react';
import Link from 'next/link';
import type { ApiClient } from '@asso/api-client';

export interface AdminDashboardOverviewProps {
  outletId: string;
  staffSessionToken: string;
  apiClient: ApiClient;
  userRole?: string;
}

export const AdminDashboardOverview: FC<AdminDashboardOverviewProps> = ({
  outletId,
  staffSessionToken,
  apiClient,
}) => {
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<{
    businessName: string;
    outletsCount: number;
    categoriesCount: number;
    itemsCount: number;
    staffCount: number;
    activePoliciesCount: number;
  }>({
    businessName: '',
    outletsCount: 0,
    categoriesCount: 0,
    itemsCount: 0,
    staffCount: 0,
    activePoliciesCount: 0,
  });

  useEffect(() => {
    let isMounted = true;
    async function loadData() {
      try {
        setLoading(true);
        setError(null);

        const biz = (await apiClient.getBusiness(staffSessionToken).catch(() => null)) as { name?: string } | null;
        const outlets = (await apiClient.listOutlets(staffSessionToken).catch(() => [])) as unknown[];
        const cats = (await apiClient.listMenuCategories(staffSessionToken).catch(() => [])) as unknown[];
        const items = (await apiClient.listMenuItemsAdmin(outletId, staffSessionToken).catch(() => [])) as unknown[];
        const staff = (await apiClient.listStaff(staffSessionToken).catch(() => [])) as unknown[];
        const policies = (await apiClient.listApprovalPolicies(outletId, staffSessionToken).catch(() => [])) as unknown[];

        if (isMounted) {
          const outletArr = Array.isArray(outlets) ? outlets : [];
          const catArr = Array.isArray(cats) ? cats : [];
          const itemArr = Array.isArray(items) ? items : [];
          const staffArr = Array.isArray(staff) ? staff : [];
          const policyArr = Array.isArray(policies) ? policies : [];

          setStats({
            businessName: biz?.name ?? 'ASSO Food Group',
            outletsCount: outletArr.length,
            categoriesCount: catArr.length,
            itemsCount: itemArr.length,
            staffCount: staffArr.length,
            activePoliciesCount: policyArr.filter((p: unknown) => {
              if (typeof p === 'object' && p !== null) {
                const pol = p as { isEnabled?: boolean; is_active?: boolean };
                return pol.isEnabled ?? pol.is_active ?? false;
              }
              return false;
            }).length,
          });
        }
      } catch (err: unknown) {
        if (isMounted) {
          const msg = err instanceof Error ? err.message : 'Failed to load administration overview';
          setError(msg);
        }
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    }

    void loadData();
    return () => {
      isMounted = false;
    };
  }, [outletId, staffSessionToken, apiClient]);

  const cards = [
    {
      title: 'Business & Outlets',
      count: String(stats.outletsCount) + ' Outlets',
      desc: 'Business profile, operating cutoff hours, and kitchen handover mode',
      href: '/admin/business',
      color: '#3B82F6',
    },
    {
      title: 'Tables & QR Codes',
      count: 'ADM-003 & KG-03',
      desc: 'Physical dining tables, counter contexts, printable QR sheets & token rotation',
      href: '/admin/tables',
      color: '#6366F1',
    },
    {
      title: 'Menu Categories',
      count: String(stats.categoriesCount) + ' Categories',
      desc: 'Menu grouping, display hierarchy, and visual ordering',
      href: '/admin/menu/categories',
      color: '#10B981',
    },
    {
      title: 'Menu Items',
      count: String(stats.itemsCount) + ' Dishes',
      desc: 'Base menu dishes, dietary classification, and master prices',
      href: '/admin/menu/items',
      color: '#8B5CF6',
    },
    {
      title: 'Pricing & Overrides',
      count: 'Multi-Outlet',
      desc: 'Outlet-specific price overrides and threshold approval triggers',
      href: '/admin/menu/pricing',
      color: '#F59E0B',
    },
    {
      title: 'Item Availability (86ing)',
      count: 'Real-Time',
      desc: 'Immediate out-of-stock 86ing toggle for live restaurant operations',
      href: '/admin/menu/availability',
      color: '#EF4444',
    },
    {
      title: 'Staff & Roles',
      count: String(stats.staffCount) + ' Active Staff',
      desc: 'Staff directory, RBAC role assignment, and permission boundaries',
      href: '/admin/staff',
      color: '#06B6D4',
    },
    {
      title: 'Approval Policies',
      count: String(stats.activePoliciesCount) + ' Enforced',
      desc: 'Dual-custody limits, price override caps, and cashier void thresholds',
      href: '/admin/approval-policies',
      color: '#EC4899',
    },
  ];

  return (
    <div>
      <div style={{ marginBottom: '24px' }}>
        <h1 style={{ fontSize: '24px', fontWeight: 'bold', color: '#0F172A', margin: '0 0 6px 0' }}>
          Administration Control Center
        </h1>
        <p style={{ fontSize: '14px', color: '#64748B', margin: 0 }}>
          Manage business parameters, menus, pricing, staff directory, and governance controls.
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
            marginBottom: '20px',
            fontSize: '13px',
          }}
        >
          {error}
        </div>
      )}

      {loading ? (
        <div style={{ padding: '32px', textAlign: 'center', color: '#64748B', fontSize: '14px' }}>
          Loading administration metrics...
        </div>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
            gap: '16px',
          }}
        >
          {cards.map((card) => (
            <Link
              key={card.href}
              href={card.href}
              style={{
                display: 'block',
                textDecoration: 'none',
                backgroundColor: '#FFFFFF',
                borderRadius: '8px',
                border: '1px solid #E2E8F0',
                padding: '20px',
                boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
                transition: 'transform 0.15s, box-shadow 0.15s',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                <span style={{ fontSize: '15px', fontWeight: '600', color: '#0F172A' }}>{card.title}</span>
                <span
                  style={{
                    fontSize: '12px',
                    fontWeight: 'bold',
                    padding: '2px 8px',
                    borderRadius: '12px',
                    backgroundColor: `${card.color}15`,
                    color: card.color,
                  }}
                >
                  {card.count}
                </span>
              </div>
              <p style={{ fontSize: '13px', color: '#64748B', margin: 0, lineHeight: '1.4' }}>{card.desc}</p>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
};
