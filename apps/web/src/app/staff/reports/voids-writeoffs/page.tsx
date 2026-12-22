'use client';

import React from 'react';
import { useStaff } from '../../../../context/StaffContext';
import { VoidAndWriteOffAuditView } from '../../../../components/staff/VoidAndWriteOffAuditView';

export default function VoidsWriteOffsPage() {
  const { outletId, staffSessionToken, apiClient } = useStaff();

  return (
    <div>
      <VoidAndWriteOffAuditView
        outletId={outletId}
        staffSessionToken={staffSessionToken}
        apiClient={apiClient}
      />
    </div>
  );
}

