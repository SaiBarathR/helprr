import type { ActivityHistorySource } from '@/lib/activity-history';
import type { Capability } from '@/lib/capabilities';
import { can, type PermissionUser } from '@/lib/permissions';

export type ArrSource = ActivityHistorySource;

/** Each app's titles are its library's, seen only with that library's view. */
export const ARR_VIEW_CAPABILITY: Readonly<Record<ArrSource, Capability>> = {
  sonarr: 'series.view',
  radarr: 'movies.view',
  lidarr: 'music.view',
};
/** The app each type of calendar event comes from. */
export const CALENDAR_EVENT_SOURCE = { episode: 'sonarr', movie: 'radarr', album: 'lidarr' } as const;

const ALL_SOURCES = Object.keys(ARR_VIEW_CAPABILITY) as ArrSource[];

/**
 * The apps whose titles this user may see outside the library pages (Activity,
 * Calendar, random pick, search), always in the same order.
 */
export function visibleArrSources(user: PermissionUser): ArrSource[] {
  return ALL_SOURCES.filter((source) => can(user, ARR_VIEW_CAPABILITY[source]));
}

/** Same rule for a record that names its app by service type ('SONARR'). */
export function maySeeArrService(user: PermissionUser, service: string): boolean {
  return visibleArrSources(user).some((source) => source.toUpperCase() === service);
}

/**
 * What a cache key must add for an answer built from only these apps: nothing
 * for all of them, so viewers who may see everything share one entry.
 */
export function hiddenArrKey(sources: readonly ArrSource[]): string {
  return ALL_SOURCES.filter((source) => !sources.includes(source)).map((source) => `:no-${source}`).join('');
}
