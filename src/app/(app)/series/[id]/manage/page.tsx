'use client';

import { useParams, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ManageMediaFlow } from '@/components/media/manage-media-flow';
import { usePinInstance } from '@/lib/hooks/use-pin-instance';
import { jsonFetcher } from '@/lib/query-fetch';
import { queryKeys } from '@/lib/query-keys';
import type { SonarrSeries } from '@/types';

export default function SeriesManagePage() {
  const { id } = useParams<{ id: string }>();
  const sp = useSearchParams();
  const instance = sp.get('instance') ?? undefined;
  // Read only to learn which instance an address without one means.
  const seriesQuery = useQuery({ queryKey: queryKeys.detail('sonarr', Number(id), instance), queryFn: jsonFetcher<SonarrSeries>(`/api/sonarr/${id}`), enabled: !instance });
  usePinInstance(instance, seriesQuery.data?.instanceId, (pin) => queryKeys.detail('sonarr', Number(id), pin));
  return (
    <ManageMediaFlow
      service="sonarr"
      mediaId={Number(id)}
      mediaTitle={sp.get('title') ?? 'Series'}
      instanceId={instance}
    />
  );
}
