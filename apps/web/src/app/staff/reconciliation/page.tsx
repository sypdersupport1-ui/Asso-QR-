'use client';

import React from 'react';
import { useStaff } from '../../../context/StaffContext';
import { StaffReconciliationDashboard } from '../../../components/staff/StaffReconciliationDashboard';

export default function ReconciliationPage() {
  const { outletId, staffSessionToken, currentUserId, userRole, apiClient } = useStaff();

  return (
    <div>
      <StaffReconciliationDashboard
        outletId={outletId}
        staffSessionToken={staffSessionToken}
        currentUserId={currentUserId}
        userRole={userRole}
        apiClient={apiClient}
      />
    </div>
  );
}
