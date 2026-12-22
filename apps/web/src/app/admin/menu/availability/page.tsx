'use client';

import React from 'react';
import { useStaff } from '../../../../context/StaffContext';
import { MenuAvailabilityAdminView } from '../../../../components/admin';

export default function AdminMenuAvailabilityPage() {
  const { outletId, staffSessionToken, apiClient, userRole } = useStaff();

  return (
    <MenuAvailabilityAdminView
      outletId={outletId}
      staffSessionToken={staffSessionToken}
      apiClient={apiClient}
      userRole={userRole}
    />
  );
}

