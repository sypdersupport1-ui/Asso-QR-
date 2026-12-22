'use client';

import React from 'react';
import { useStaff } from '../../../context/StaffContext';
import { CashDrawerEscalationReviewView } from '../../../components/staff/CashDrawerEscalationReviewView';

export default function EscalationsPage() {
  const { outletId, staffSessionToken, currentUserId, userRole, apiClient } = useStaff();

  return (
    <div>
      <CashDrawerEscalationReviewView
        outletId={outletId}
        staffSessionToken={staffSessionToken}
        currentUserId={currentUserId}
        userRole={userRole}
        apiClient={apiClient}
      />
    </div>
  );
}

