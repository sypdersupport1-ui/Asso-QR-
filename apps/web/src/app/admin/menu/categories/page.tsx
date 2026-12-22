'use client';

import React from 'react';
import { useStaff } from '../../../../context/StaffContext';
import { MenuCategoriesAdminView } from '../../../../components/admin';

export default function AdminMenuCategoriesPage() {
  const { outletId, staffSessionToken, apiClient, userRole } = useStaff();

  return (
    <MenuCategoriesAdminView
      outletId={outletId}
      staffSessionToken={staffSessionToken}
      apiClient={apiClient}
      userRole={userRole}
    />
  );
}

