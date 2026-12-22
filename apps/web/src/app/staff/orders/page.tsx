'use client';

/**
 * apps/web/src/app/staff/orders/page.tsx
 *
 * Staff POS Incoming Orders Page.
 * Displays incoming dine-in orders and provides acceptance/cancellation workflows.
 * Authority: Task 1.3 PO Directive, docs/openapi/staff-v1.yaml, AGENTS.md §2.1
 */

import React from 'react';
import { useRouter } from 'next/navigation';
import { useStaff } from '../../../context/StaffContext';
import { StaffOrderInboxView } from '../../../components/staff';

export default function StaffOrdersPage() {
  const router = useRouter();
  const { outletId, staffSessionToken, userRole, apiClient } = useStaff();

  return (
    <StaffOrderInboxView
      apiClient={apiClient}
      outletId={outletId}
      staffSessionToken={staffSessionToken}
      userRole={userRole}
      onNavigateKds={() => {
        router.push('/staff/kds');
      }}
    />
  );
}
