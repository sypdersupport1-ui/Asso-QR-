'use client';

import React from 'react';
import { useStaff } from '../../../context/StaffContext';
import { BusinessDayCloseView } from '../../../components/staff/BusinessDayCloseView';

export default function DayClosePage() {
  const { outletId, staffSessionToken, currentUserId, userRole, apiClient } = useStaff();

  return (
    <div>
      <BusinessDayCloseView
        outletId={outletId}
        staffSessionToken={staffSessionToken}
        currentUserId={currentUserId}
        userRole={userRole}
        apiClient={apiClient}
      />
    </div>
  );
}

