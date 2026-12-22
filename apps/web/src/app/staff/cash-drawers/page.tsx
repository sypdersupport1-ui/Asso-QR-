'use client';

import React from 'react';
import { useStaff } from '../../../context/StaffContext';
import { CashDrawerShiftManagementView } from '../../../components/staff/CashDrawerShiftManagementView';

export default function CashDrawersPage() {
  const { outletId, staffSessionToken, currentUserId, userRole, apiClient } = useStaff();

  return (
    <div>
      <CashDrawerShiftManagementView
        outletId={outletId}
        staffSessionToken={staffSessionToken}
        currentUserId={currentUserId}
        userRole={userRole}
        apiClient={apiClient}
      />
    </div>
  );
}

