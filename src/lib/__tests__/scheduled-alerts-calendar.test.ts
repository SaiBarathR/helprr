import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ findMany: vi.fn() }));
vi.mock('@/lib/db', () => ({ prisma: { scheduledAlertOccurrence: { findMany: mocks.findMany } } }));

import { fetchScheduledCalendarEvents } from '@/lib/scheduled-alerts/calendar';

const occurrence = (source: string, mediaType: string) => ({
  id: `${source}-${mediaType}`, title: `${source} ${mediaType}`, body: null, releaseAt: new Date('2026-11-20T00:00:00Z'),
  notifyAt: new Date('2026-11-20T09:00:00Z'), releaseKind: null,
  alert: { id: `a-${source}`, source, mediaType, externalId: '7', timeZone: 'UTC', subtitle: null, posterUrl: null, href: null, instanceId: null },
});
const ALERTS = [
  occurrence('SONARR', 'series'), occurrence('RADARR', 'movie'), occurrence('LIDARR', 'music'),
  occurrence('TMDB', 'movie'), occurrence('TVDB', 'series'), occurrence('ANILIST', 'anime'),
];

describe('fetchScheduledCalendarEvents', () => {
  it.each([
    [{}, ['SONARR series', 'RADARR movie', 'LIDARR music', 'TMDB movie', 'TVDB series', 'ANILIST anime']],
    [{ 'movies.view': false }, ['SONARR series', 'LIDARR music', 'TMDB movie', 'TVDB series', 'ANILIST anime']],
    [{ 'series.view': false }, ['RADARR movie', 'LIDARR music', 'TMDB movie', 'TVDB series', 'ANILIST anime']],
    [{ 'music.view': false }, ['SONARR series', 'RADARR movie', 'TMDB movie', 'TVDB series', 'ANILIST anime']],
  ])('with %o keeps the reminders that are not about a hidden library', async (permissions, titles) => {
    mocks.findMany.mockResolvedValue(ALERTS);
    const user = { id: 'u1', role: 'member', template: 'member', permissions } as never;
    const events = await fetchScheduledCalendarEvents({ user, start: new Date(0), end: new Date() });
    expect(events.map((event) => event.title)).toEqual(titles);
  });
});
