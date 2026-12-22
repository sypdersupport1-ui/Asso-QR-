'use client';

import React from 'react';
import { useStaff } from '../../../../context/StaffContext';
import { MenuPricingAdminView } from '../../../../components/admin';

export default function AdminMenuPricingPage() {
  const { outletId, staffSessionToken, apiClient, userRole } = useStaff();

  return (
    <MenuPricingAdminView
      outletId={outletId}
      staffSessionToken={staffSessionToken}
      apiClient={apiClient}
      userRole={userRole}
    />
  );
}

