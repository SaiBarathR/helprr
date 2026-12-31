'use client';

import { useMemo } from 'react';
import { useCan } from '@/components/permission-provider';
import { ARR_VIEW_CAPABILITY } from '@/lib/arr-visibility';

/**
 * The apps ('sonarr', 'radarr', 'lidarr') whose titles this user may see: each
 * needs its library's view. The server leaves the others out of Activity and
 * Calendar (see lib/arr-visibility.ts), so they aren't offered as filters either.
 */
export function useVisibleArr(): ReadonlySet<string> {
  const sonarr = useCan(ARR_VIEW_CAPABILITY.sonarr);
  const radarr = useCan(ARR_VIEW_CAPABILITY.radarr);
  const lidarr = useCan(ARR_VIEW_CAPABILITY.lidarr);
  return useMemo(
    () => new Set([sonarr && 'sonarr', radarr && 'radarr', lidarr && 'lidarr'].filter((app) => app !== false)),
    [sonarr, radarr, lidarr],
  );
}

/** The apps this user may send a manual download to: a library they may see and add to. */
export function useManualDownloadApps(): { movies: boolean; series: boolean } {
  const visible = useVisibleArr();
  const movies = useCan('movies.add');
  const series = useCan('series.add');
  return { movies: movies && visible.has('radarr'), series: series && visible.has('sonarr') };
}
