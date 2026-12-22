'use client';

/**
 * apps/web/src/app/admin/tables/page.tsx
 *
 * Dining Tables & Service Contexts Administrative Page (ADM-003 & KG-03).
 */

import React from 'react';

import { TablesAdminView } from '../../../components/admin/TablesAdminView';
import { useStaff } from '../../../context/StaffContext';

export default function AdminTablesPage() {
  const { staffSessionToken, apiClient, userRole, outletId } = useStaff();

  return (
    <TablesAdminView
      apiClient={apiClient}
      staffSessionToken={staffSessionToken}
      userRole={userRole}
      currentOutletId={outletId}
    />
  );
}
