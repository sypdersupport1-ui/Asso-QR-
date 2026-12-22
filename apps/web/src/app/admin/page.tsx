'use client';

import React from 'react';
import { useStaff } from '../../context/StaffContext';
import { AdminDashboardOverview } from '../../components/admin';

export default function AdminOverviewPage() {
  const { outletId, staffSessionToken, apiClient, userRole } = useStaff();

  return (
    <AdminDashboardOverview
      outletId={outletId}
      staffSessionToken={staffSessionToken}
      apiClient={apiClient}
      userRole={userRole}
    />
  );
}

