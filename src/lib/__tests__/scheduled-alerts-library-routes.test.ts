import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * Previewing, saving or editing an alert answers with titles and dates read from
 * Sonarr or Radarr, so it needs that library's view, as delivering it does.
 */

const mocks = vi.hoisted(() => ({
  user: {} as Record<string, unknown>,
  existing: null as unknown,
  sonarrCalendar: vi.fn(),
  getMovie: vi.fn(),
  write: vi.fn(),
}));

vi.mock('@/lib/service-helpers', () => ({
  getSonarrClients: async () => [{ connection: { id: 'son-1', label: 'Sonarr' }, client: { getCalendar: mocks.sonarrCalendar } }],
  getRadarrClients: async () => [{ connection: { id: 'rad-1', label: 'Radarr' }, client: { getMovieById: mocks.getMovie } }],
  getLidarrClients: async () => [],
}));
vi.mock('@/lib/anilist-client', () => ({ getAnimeNextAiringEpisode: vi.fn() }));
vi.mock('@/lib/notification-service', () => ({ notifyEvent: vi.fn() }));
vi.mock('@/lib/auth', () => ({ requireUserCapability: async () => ({ ok: true, user: mocks.user }) }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (fn: unknown) => fn }));
vi.mock('@/lib/app-settings', async (importOriginal) => ({ ...(await importOriginal<object>()), getOrCreateAppSettings: async () => ({ timeZone: 'UTC' }) }));
vi.mock('@/lib/db', () => ({
  prisma: {
    userSettings: { findUnique: async () => null },
    scheduledAlert: { findFirst: async () => mocks.existing },
    $transaction: mocks.write,
  },
}));

import { POST as create } from '@/app/api/scheduled-alerts/route';
import { POST as preview } from '@/app/api/scheduled-alerts/preview/route';
import { PATCH as edit } from '@/app/api/scheduled-alerts/[id]/route';

const inDays = (days: number) => new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
const member = (...without: string[]) => ({ id: 'm1', role: 'member', template: 'member', permissions: Object.fromEntries(without.map((cap) => [cap, false])) });
const request = (method: string, body: unknown) => new NextRequest('http://helprr.test/api/scheduled-alerts', { method, body: JSON.stringify(body) });
const draft = (source: string, mediaType: string) => ({ source, mediaType, externalId: '7', title: 'Title' });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.write.mockRejectedValue(new Error('reached the database'));
  mocks.sonarrCalendar.mockResolvedValue([{ id: 70, seriesId: 7, seasonNumber: 1, episodeNumber: 2, title: 'Ep', airDateUtc: inDays(5), series: { title: 'Hidden show' } }]);
  mocks.getMovie.mockResolvedValue({ id: 7, title: 'Hidden film', year: 2027, digitalRelease: inDays(5) });
});

describe.each([
  ['SONARR', 'series', 'series.view', 'movies.view'],
  ['RADARR', 'movie', 'movies.view', 'series.view'],
  ['ANILIST', 'series', 'series.view', 'movies.view'],
])('an alert on a %s %s', (source, mediaType, needed, other) => {
  it(`is refused without ${needed}, and the app is not asked`, async () => {
    mocks.user = member(needed);
    mocks.existing = { ...draft(source, mediaType), id: 'a1', userId: 'm1', scheduleMode: 'release_relative', metadata: {} };
    const answers = [
      await preview(request('POST', { draft: draft(source, mediaType) })),
      await create(request('POST', { draft: draft(source, mediaType), scheduleMode: 'release_relative' })),
      await edit(request('PATCH', { offsetMinutes: 5 }), { params: Promise.resolve({ id: 'a1' }) }),
    ];
    expect(answers.map((res) => res.status)).toEqual([403, 403, 403]);
    expect(mocks.sonarrCalendar).not.toHaveBeenCalled();
    expect(mocks.getMovie).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it(`previews and saves with ${needed}, whatever else is off`, async () => {
    mocks.user = member(other, 'music.view');
    const res = await preview(request('POST', { draft: draft(source, mediaType), scheduleMode: 'release_relative' }));
    expect(res.status).toBe(200);
    expect(JSON.stringify(await res.json())).toMatch(/Hidden (show|film)/);
    await expect(create(request('POST', { draft: draft(source, mediaType), scheduleMode: 'release_relative' }))).rejects.toThrow('reached the database');
  });
});

it('a title from Discover needs no library', async () => {
  mocks.user = member('series.view', 'movies.view', 'music.view');
  const absoluteNotifyAt = inDays(2);
  await expect(create(request('POST', { draft: draft('TMDB', 'movie'), scheduleMode: 'absolute', absoluteNotifyAt }))).rejects.toThrow('reached the database');
});
