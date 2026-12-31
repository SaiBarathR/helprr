import { fetchOrOffline } from '@/lib/network-error';
import { ApiError } from '@/lib/query-fetch';
import type { Release } from '@/types';

/** Names the instance an interactive search ran on, for a page opened without one. */
export const SEARCHED_INSTANCE_HEADER = 'X-Helprr-Instance';

export interface ReleaseSearch {
  releases: Release[];
  instanceId?: string;
}

export async function searchReleases(url: string, signal?: AbortSignal): Promise<ReleaseSearch> {
  const res = await fetchOrOffline(url, { signal });
  if (!res.ok) throw new ApiError(res.status, 'The search failed');
  return { releases: (await res.json()) as Release[], instanceId: res.headers.get(SEARCHED_INSTANCE_HEADER) ?? undefined };
}
