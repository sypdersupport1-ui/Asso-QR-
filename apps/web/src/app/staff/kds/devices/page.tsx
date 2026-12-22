'use client';

import React from 'react';
import { useRouter } from 'next/navigation';
import { useStaff } from '../../../../context/StaffContext';
import { DevicePairingView } from '../../../../components/staff/kds';

export default function KdsDevicesPage() {
  const router = useRouter();
  const { outletId, staffSessionToken, apiClient } = useStaff();

  return (
    <DevicePairingView
      apiClient={apiClient}
      outletId={outletId}
      staffSessionToken={staffSessionToken}
      onNavigateBack={() => {
        router.push('/staff/kds');
      }}
    />
  );
}

