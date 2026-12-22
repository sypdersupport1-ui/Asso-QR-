'use client';

import React from 'react';
import { useStaff } from '../../../../context/StaffContext';
import { MenuItemsAdminView } from '../../../../components/admin';

export default function AdminMenuItemsPage() {
  const { outletId, staffSessionToken, apiClient, userRole } = useStaff();

  return (
    <MenuItemsAdminView
      outletId={outletId}
      staffSessionToken={staffSessionToken}
      apiClient={apiClient}
      userRole={userRole}
    />
  );
}

