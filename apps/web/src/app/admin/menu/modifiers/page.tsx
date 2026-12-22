'use client';

import React from 'react';
import { useStaff } from '../../../../context/StaffContext';
import { MenuModifiersAdminView } from '../../../../components/admin';

export default function AdminMenuModifiersPage() {
  const { outletId, staffSessionToken, apiClient, userRole } = useStaff();

  return (
    <MenuModifiersAdminView
      outletId={outletId}
      staffSessionToken={staffSessionToken}
      apiClient={apiClient}
      userRole={userRole}
    />
  );
}
