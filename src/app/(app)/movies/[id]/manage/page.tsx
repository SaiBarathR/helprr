'use client';

import { useParams, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { PageHeader } from '@/components/layout/page-header';
import { ManageMediaFlow } from '@/components/media/manage-media-flow';
import { PageSpinner } from '@/components/ui/page-spinner';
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
  usePinInstance(instance, movieQuery.data?.instanceId);
  // The scan reads the whole folder, so it runs once: when the instance is known.
  if (!instance && !movieQuery.isError) return <><PageHeader subtitle={sp.get('title') ?? 'Movie'} title="Manage Files" /><PageSpinner /></>;
  return (
    <ManageMediaFlow
      service="radarr"
      mediaId={Number(id)}
      mediaTitle={sp.get('title') ?? 'Movie'}
      instanceId={instance}
    />
  );
}
