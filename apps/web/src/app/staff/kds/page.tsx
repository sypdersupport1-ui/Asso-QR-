'use client';

import React from 'react';
import { useRouter } from 'next/navigation';
import { useStaff } from '../../../context/StaffContext';
import { StationSelectionView } from '../../../components/staff/kds';

export default function StaffKdsStationsPage() {
  const router = useRouter();
  const { outletId, staffSessionToken, userRole, apiClient } = useStaff();

  return (
    <StationSelectionView
      apiClient={apiClient}
      outletId={outletId}
      staffSessionToken={staffSessionToken}
      userRole={userRole}
      onSelectStation={(station) => {
        router.push(`/staff/kds/${station.id}?code=${station.stationCode}&name=${encodeURIComponent(station.stationName)}&type=${station.stationType}`);
      }}
      onNavigateDevices={() => {
        router.push('/staff/kds/devices');
      }}
    />
  );
}

