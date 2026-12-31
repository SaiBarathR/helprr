'use client';

import { useParams, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { PageHeader } from '@/components/layout/page-header';
import { ManageMediaFlow } from '@/components/media/manage-media-flow';
import { PageSpinner } from '@/components/ui/page-spinner';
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
  usePinInstance(instance, seriesQuery.data?.instanceId);
  // The scan reads the whole folder, so it runs once: when the instance is known.
  if (!instance && !seriesQuery.isError) return <><PageHeader subtitle={sp.get('title') ?? 'Series'} title="Manage Episodes" /><PageSpinner /></>;
  return (
    <ManageMediaFlow
      service="sonarr"
      mediaId={Number(id)}
      mediaTitle={sp.get('title') ?? 'Series'}
      instanceId={instance}
    />
  );
}
