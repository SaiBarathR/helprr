'use client';

import { useParams, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ManageMediaFlow } from '@/components/media/manage-media-flow';
import { usePinInstance } from '@/lib/hooks/use-pin-instance';
import { jsonFetcher } from '@/lib/query-fetch';
import { queryKeys } from '@/lib/query-keys';
import type { RadarrMovie } from '@/types';

export default function MovieManagePage() {
  const { id } = useParams<{ id: string }>();
  const sp = useSearchParams();
  const instance = sp.get('instance') ?? undefined;
  // Read only to learn which instance an address without one means.
  const movieQuery = useQuery({ queryKey: queryKeys.detail('radarr', Number(id), instance), queryFn: jsonFetcher<RadarrMovie>(`/api/radarr/${id}`), enabled: !instance });
  usePinInstance(instance, movieQuery.data?.instanceId, (pin) => queryKeys.detail('radarr', Number(id), pin));
  return (
    <ManageMediaFlow
      service="radarr"
      mediaId={Number(id)}
      mediaTitle={sp.get('title') ?? 'Movie'}
      instanceId={instance}
    />
  );
}
