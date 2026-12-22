'use client';

import React from 'react';
import { useStaff } from '../../../context/StaffContext';
import { StaffDirectoryAdminView } from '../../../components/admin';

export default function AdminStaffPage() {
  const { outletId, staffSessionToken, apiClient, userRole } = useStaff();

  return (
    <StaffDirectoryAdminView
      outletId={outletId}
      staffSessionToken={staffSessionToken}
      apiClient={apiClient}
      userRole={userRole}
    />
  );
}

