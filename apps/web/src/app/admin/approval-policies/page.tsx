'use client';

import React from 'react';
import { useStaff } from '../../../context/StaffContext';
import { ApprovalPoliciesAdminView } from '../../../components/admin';

export default function AdminApprovalPoliciesPage() {
  const { outletId, staffSessionToken, apiClient, userRole } = useStaff();

  return (
    <ApprovalPoliciesAdminView
      outletId={outletId}
      staffSessionToken={staffSessionToken}
      apiClient={apiClient}
      userRole={userRole}
    />
  );
}

