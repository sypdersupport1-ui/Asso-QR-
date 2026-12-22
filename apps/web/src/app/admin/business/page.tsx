'use client';

import React from 'react';
import { useStaff } from '../../../context/StaffContext';
import { BusinessOutletsAdminView } from '../../../components/admin';

export default function AdminBusinessPage() {
  const { outletId, staffSessionToken, apiClient, userRole } = useStaff();

  return (
    <BusinessOutletsAdminView
      outletId={outletId}
      staffSessionToken={staffSessionToken}
      apiClient={apiClient}
      userRole={userRole}
    />
  );
}

