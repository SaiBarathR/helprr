'use client';

import { useCallback } from 'react';
import { useQuery } from '@tanstack/react-query';
import { appDisplayName, severalInstanceLabels } from '@/components/instance-filter';
import { jsonFetcher } from '@/lib/query-fetch';
import { queryKeys } from '@/lib/query-keys';

const selectSeveralInstanceLabels = (connections: unknown) =>
  severalInstanceLabels(Array.isArray(connections) ? connections : []);

/**
 * The names of the instances whose app has several, by id, for text that must say
 * which one it is about. Same list and cache as the page's instance filter.
 */
export function useSeveralInstanceLabels(): Map<string, string> | undefined {
  return useQuery({
    queryKey: queryKeys.arrInstances(),
    queryFn: jsonFetcher<Array<{ id: string; label: string; type: string }>>('/api/instances'),
    select: selectSeveralInstanceLabels,
    staleTime: 5 * 60_000,
  }).data;
}

/**
 * The text of a row's app chip: the instance's name when its app has several
 * instances (keyed on instanceId), else the app's name ("Radarr", written as
 * the instance chips write it).
 */
export function useSourceChipLabel(): (item: { source?: string; instanceId?: string }) => string | undefined {
  const labels = useSeveralInstanceLabels();
  return useCallback(
    (item) => (item.instanceId ? labels?.get(item.instanceId) : undefined)
      ?? (item.source ? appDisplayName(item.source) : undefined),
    [labels],
  );
}
