'use client';

import { useMemo } from 'react';
import { useWatchSkin } from '@/lib/hooks/use-watch-skin';
import { useCompactViewport } from '@/lib/hooks/use-compact-viewport';
import { cinematicCardLayout } from '@/components/jellyfin-streaming/cinematic/card-layout';
import { useQuery } from '@tanstack/react-query';
import { jsonFetcher } from '@/lib/query-fetch';
import { useCan } from '@/components/permission-provider';
import { MediaRail } from '@/components/jellyfin-streaming/media-rail';
import { MediaTile } from '@/components/jellyfin-streaming/media-tile';
import { toCachedImageSrc, type ImageServiceHint } from '@/lib/image';
import type { CalendarEvent } from '@/types';
import { formatDateTime } from '@/lib/date-format';
import { calendarEventDate, isReleaseDayEvent, mergeFilmReleaseDays } from '@/lib/release-day';
import { getDeviceTimeZone } from '@/lib/timezone';

const DAY_MS = 86_400_000;
const EPISODE_WINDOW_DAYS = 7;
const MONTHS_AHEAD = 3;

/** Season premieres are the signal for "a new season is coming". */
const PREMIERE_RE = /^S(\d+)E0*1\b/i;

function hintFor(event: CalendarEvent): ImageServiceHint {
  return event.type === 'movie' ? 'radarr' : event.type === 'album' ? 'lidarr' : 'sonarr';
}

function posterFor(event: CalendarEvent): string | null {
  const image = event.images?.find((i) => i.coverType === 'poster')
    ?? event.images?.find((i) => i.coverType === 'cover')
    ?? event.images?.find((i) => i.coverType === 'fanart');
  return toCachedImageSrc(image?.remoteUrl || image?.url || null, hintFor(event));
}

/**
 * Arr's 16:9 art is `fanart`; screenshots are the episode-level equivalent.
 * Deliberately not `banner` — arr banners are about 5:1, so covering a 16:9
 * frame with one magnifies a thin slice. Returning null instead lets the tile
 * fall back to the poster, which crops far better.
 */
function backdropFor(event: CalendarEvent): string | null {
  const image = event.images?.find((i) => i.coverType === 'fanart')
    ?? event.images?.find((i) => i.coverType === 'screenshot');
  return toCachedImageSrc(image?.remoteUrl || image?.url || null, hintFor(event));
}

/**
 * Airtimes come from Sonarr/Radarr with real precision, so show them. Midnight
 * usually means "date only" upstream rather than an actual 00:00 broadcast; a
 * film's release is its day (release-day.ts), at local midnight here.
 */
export function airsAt(event: CalendarEvent): string | null {
  const date = calendarEventDate(event);
  if (Number.isNaN(date.getTime())) return null;
  // A release is dated by its kind, not a midnight hour: where that midnight
  // does not exist (a DST start, as in Santiago) local midnight reads 01:00.
  const dateOnly = isReleaseDayEvent(event) || (date.getHours() === 0 && date.getMinutes() === 0);
  return formatDateTime(date, {
    day: 'numeric',
    month: 'short',
    ...(dateOnly ? {} : { hour: 'numeric', minute: '2-digit' }),
  });
}

function countdown(event: CalendarEvent): string {
  const days = Math.ceil((calendarEventDate(event).getTime() - Date.now()) / DAY_MS);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days < 30) return `${days} days`;
  const months = Math.round(days / 30);
  return months <= 1 ? '1 month' : `${months} months`;
}

/**
 * Upcoming rails sourced from the arr calendar rather than Jellyfin.
 *
 * Jellyfin's `/Shows/Upcoming` only knows about episodes, and only within its
 * own window. The owner wants three distinct horizons — movies and new seasons
 * three months out, episodes one week out — which is exactly what Sonarr and
 * Radarr already publish through Helprr's calendar endpoint. One request covers
 * all three; the rails are derived client-side.
 */
export function UpcomingRails({ only }: {
  /**
   * Restrict the rails to one medium. The Movies and TV hubs each want only
   * their own half of the calendar — "Airing this week" has no business on a
   * Movies page — while the Watch home wants all three.
   */
  only?: 'movie' | 'episode';
} = {}) {
  const cinematic = useWatchSkin() === 'cinematic';
  const compact = useCompactViewport();
  const canSeeCalendar = useCan('calendar.view');
  const range = useMemo(() => {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setMonth(end.getMonth() + MONTHS_AHEAD);
    return { start: start.toISOString(), end: end.toISOString(), startMs: start.getTime() };
  }, []);

  const query = useQuery({
    // The zone in the key too: a device that changed zones must not reuse days matched in the old one.
    queryKey: ['jellyfin', 'catalog', 'upcoming-calendar', range.start, range.end, getDeviceTimeZone()],
    // Release days matched on this device's days, as Calendar does (same URL as New & Hot's, which shares this key).
    queryFn: jsonFetcher<CalendarEvent[]>(`/api/calendar?start=${range.start}&end=${range.end}&tz=${encodeURIComponent(getDeviceTimeZone())}`),
    enabled: canSeeCalendar,
    staleTime: 5 * 60_000,
  });

  const rails = useMemo(() => {
    const events = query.data ?? [];
    const future = events.filter((event) => calendarEventDate(event).getTime() >= range.startMs);
    const weekEnd = range.startMs + EPISODE_WINDOW_DAYS * DAY_MS;

    return [
      {
        key: 'movies',
        medium: 'movie' as const,
        title: `Movies in the next ${MONTHS_AHEAD} months`,
        // These tiles don't name the release type, so a film's digital and physical day in one read as doubles.
        items: mergeFilmReleaseDays(future.filter((event) => event.type === 'movie')),
      },
      {
        key: 'seasons',
        medium: 'episode' as const,
        title: `New seasons in the next ${MONTHS_AHEAD} months`,
        items: future.filter((event) => event.type === 'episode' && PREMIERE_RE.test(event.subtitle ?? '')),
      },
      {
        key: 'episodes',
        medium: 'episode' as const,
        title: 'Airing this week',
        items: future.filter((event) => event.type === 'episode' && new Date(event.date).getTime() <= weekEnd),
      },
    ]
      .filter((rail) => (only ? rail.medium === only : true))
      .filter((rail) => rail.items.length > 0);
  }, [only, query.data, range.startMs]);

  if (!canSeeCalendar || rails.length === 0) return null;

  return (
    <>
      {rails.map((rail) => (
        <MediaRail
          key={rail.key}
          title={rail.title}
          count={rail.items.length}
          tileClassName={cinematic ? cinematicCardLayout('landscape', compact) : undefined}
        >
          {rail.items.map((event) => (
            <MediaTile
              key={event.id}
              title={event.title}
              // Arr art comes through Helprr's own image proxy, which
              // next/image will not optimize.
              imageUrl={posterFor(event)}
              landscapeUrl={backdropFor(event)}
              lines={[event.subtitle, airsAt(event)]}
              topLeftBadge={{ label: countdown(event), tone: 'green' }}
            />
          ))}
        </MediaRail>
      ))}
    </>
  );
}
