'use client';

import React from 'react';
import { useStaff } from '../../../context/StaffContext';
import { BusinessOwnerEscalationAlertsView } from '../../../components/staff/BusinessOwnerEscalationAlertsView';

export default function AlertsPage() {
  const { outletId, staffSessionToken, userRole, apiClient } = useStaff();

  return (
    <div>
      <BusinessOwnerEscalationAlertsView
        outletId={outletId}
        staffSessionToken={staffSessionToken}
        userRole={userRole}
        apiClient={apiClient}
      />
    </div>
  );
}

