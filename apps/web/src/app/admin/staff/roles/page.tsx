'use client';

import React from 'react';
import { useStaff } from '../../../../context/StaffContext';
import { RolesPermissionsAdminView } from '../../../../components/admin';

export default function AdminRolesPage() {
  const { outletId, staffSessionToken, apiClient, userRole } = useStaff();

  return (
    <RolesPermissionsAdminView
      outletId={outletId}
      staffSessionToken={staffSessionToken}
      apiClient={apiClient}
      userRole={userRole}
    />
  );
}

