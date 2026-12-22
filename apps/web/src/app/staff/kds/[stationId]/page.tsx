'use client';

import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useStaff } from '../../../../context/StaffContext';
import { KdsDisplayView } from '../../../../components/staff/kds';

export default function StationKdsPage() {
  const params = useParams();
  const searchParams = useSearchParams();
  const router = useRouter();
  const { outletId, staffSessionToken, userRole, apiClient } = useStaff();

  const rawStationId = params.stationId;
  const stationId = typeof rawStationId === 'string' ? rawStationId : (Array.isArray(rawStationId) ? (rawStationId[0] ?? '') : '');
  const stationCode = searchParams.get('code') ?? 'STATION';
  const stationName = searchParams.get('name') ?? 'Kitchen Station';
  const stationType = (searchParams.get('type') ?? 'PREPARATION') as 'PREPARATION' | 'EXPEDITER';

  return (
    <KdsDisplayView
      apiClient={apiClient}
      outletId={outletId}
      stationId={stationId}
      stationCode={stationCode}
      stationName={stationName}
      stationType={stationType}
      staffSessionToken={staffSessionToken}
      userRole={userRole}
      onNavigateStations={() => {
        router.push('/staff/kds');
      }}
    />
  );
}

