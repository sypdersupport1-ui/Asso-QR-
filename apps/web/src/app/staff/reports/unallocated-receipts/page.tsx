'use client';

import React from 'react';
import { useStaff } from '../../../../context/StaffContext';
import { UnallocatedReceiptAgingView } from '../../../../components/staff/UnallocatedReceiptAgingView';

export default function UnallocatedReceiptsPage() {
  const { outletId, staffSessionToken, apiClient } = useStaff();

  return (
    <div>
      <UnallocatedReceiptAgingView
        outletId={outletId}
        staffSessionToken={staffSessionToken}
        apiClient={apiClient}
      />
    </div>
  );
}

