'use client';

import React from 'react';
import { useStaff } from '../../../context/StaffContext';
import { ManagerResolutionInboxView } from '../../../components/staff/ManagerResolutionInboxView';

export default function ResolutionsPage() {
  const { outletId, staffSessionToken, apiClient } = useStaff();

  return (
    <div>
      <ManagerResolutionInboxView
        outletId={outletId}
        staffSessionToken={staffSessionToken}
        apiClient={apiClient}
      />
    </div>
  );
}

