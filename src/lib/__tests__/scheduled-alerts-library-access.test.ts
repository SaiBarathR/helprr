import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * An alert on a Sonarr series or a Radarr film reads that library, so its owner
 * must still be allowed to see it when it is refreshed and when it is due. One
 * saved from Discover, the watchlist or AniList is about the title itself.
 */

const mocks = vi.hoisted(() => ({
  sonarrCalendar: vi.fn(),
  getMovie: vi.fn(),
  alerts: [] as unknown[],
  due: [] as unknown[],
  occurrences: new Map<string, { id: string; targetKey: string; notifyAt: Date; status: string }>(),
  notifyEvent: vi.fn(),
  occUpdate: vi.fn(),
}));

vi.mock('@/lib/service-helpers', () => ({
  getSonarrClients: async () => [{ connection: { id: 'son-1', label: 'Sonarr' }, client: { getCalendar: mocks.sonarrCalendar } }],
  getRadarrClients: async () => [{ connection: { id: 'rad-1', label: 'Radarr' }, client: { getMovieById: mocks.getMovie } }],
  getLidarrClients: async () => [],
}));
vi.mock('@/lib/anilist-client', () => ({ getAnimeNextAiringEpisode: vi.fn() }));
vi.mock('@/lib/notification-service', () => ({ notifyEvent: mocks.notifyEvent }));
// Occurrences are kept, so a refresh sees what the one before it wrote.
vi.mock('@/lib/db', () => ({
  prisma: {
    scheduledAlert: { findMany: async () => mocks.alerts, updateMany: async () => ({ count: 1 }) },
    scheduledAlertOccurrence: {
      findMany: async ({ where }: { where: { alertId?: string; status: string } }) => (where.alertId
        ? [...mocks.occurrences.values()].filter((o) => o.status === where.status)
        : mocks.due),
      upsert: async ({ create, update }: { create: { targetKey: string; notifyAt: Date; status: string }; update: { status: string } }) => {
        const id = `${create.targetKey}|${create.notifyAt.toISOString()}`;
        mocks.occurrences.set(id, { ...create, ...mocks.occurrences.get(id), id, status: update.status });
      },
      // A refresh cancels a list of reminders; a due one is marked by its own id.
      updateMany: async (args: { where: { id: string | { in: string[] } }; data: { status: string } }) => {
        if (typeof args.where.id === 'string') return mocks.occUpdate(args);
        for (const id of args.where.id.in) mocks.occurrences.get(id)!.status = args.data.status;
      },
    },
  },
}));

import { checkScheduledAlerts, refreshScheduledAlertOccurrences } from '@/lib/scheduled-alerts/delivery';

const DAY = 24 * 60 * 60 * 1000;
const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const member = (...without: string[]) => ({ role: 'member', template: 'member', permissions: Object.fromEntries(without.map((cap) => [cap, false])) });
const alert = (source: string, mediaType: string, extra: Record<string, unknown> = {}) => ({
  id: 'a1', userId: 'm1', source, mediaType, externalId: '7', title: 'Title', subtitle: null, posterUrl: null, href: null, instanceId: null,
  metadata: {}, scheduleMode: 'release_relative', scope: mediaType === 'movie' ? 'movie' : 'series',
  releaseTypes: [mediaType === 'movie' ? 'digital' : 'episode'], offsetMinutes: 0, timeZone: 'UTC', updatedAt: new Date(0), ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.occurrences.clear();
  mocks.sonarrCalendar.mockResolvedValue([{ id: 70, seriesId: 7, seasonNumber: 1, episodeNumber: 2, title: 'Ep', airDateUtc: inDays(5), series: { title: 'Show' } }]);
  mocks.getMovie.mockResolvedValue({ id: 7, title: 'Film', year: 2027, digitalRelease: inDays(5) });
});

async function deliver(row: ReturnType<typeof alert>, user: ReturnType<typeof member>) {
  vi.clearAllMocks();
  mocks.due = [{ id: 'o1', alertId: 'a1', attempts: 0, metadata: null, title: 'Title', body: 'Body', releaseKind: 'custom', alert: { ...row, user } }];
  await checkScheduledAlerts();
  const { status } = mocks.occUpdate.mock.calls[0][0].data;
  return { sent: mocks.notifyEvent.mock.calls.length, status };
}

const DELIVERED = { sent: 1, status: 'sent' };
const CANCELLED = { sent: 0, status: 'cancelled' };

describe('a due alert', () => {
  it.each([
    ['SONARR', 'series', 'series.view', 'movies.view'],
    ['RADARR', 'movie', 'movies.view', 'series.view'],
  ])('of a %s %s needs %s, and nothing else', async (source, mediaType, needed, other) => {
    expect(await deliver(alert(source, mediaType), member(needed))).toEqual(CANCELLED);
    expect(await deliver(alert(source, mediaType, { scheduleMode: 'absolute' }), member(needed))).toEqual(CANCELLED);
    expect(await deliver(alert(source, mediaType), member(other, 'music.view'))).toEqual(DELIVERED);
    expect(await deliver(alert(source, mediaType), { ...member(needed), role: 'admin' })).toEqual(DELIVERED);
  });

  it('of a source and type that do not belong together, as the API accepts, needs both libraries it reads', async () => {
    for (const row of [alert('SONARR', 'movie'), alert('RADARR', 'series')]) {
      expect(await deliver(row, member('series.view'))).toEqual(CANCELLED);
      expect(await deliver(row, member('movies.view'))).toEqual(CANCELLED);
      expect(await deliver(row, member())).toEqual(DELIVERED);
    }
  });

  it.each([
    ['TMDB', 'movie'], ['TMDB', 'series'], ['TVDB', 'series'], ['ANILIST', 'anime'], ['ANILIST', 'movie'],
  ])('of a %s %s reaches an owner who may see no library, as before', async (source, mediaType) => {
    expect(await deliver(alert(source, mediaType), member('series.view', 'movies.view', 'music.view'))).toEqual(DELIVERED);
  });
});

describe('refreshing an alert whose owner loses the library and gets it back', () => {
  it.each([
    ['SONARR', 'series', 'series.view', () => mocks.sonarrCalendar],
    ['RADARR', 'movie', 'movies.view', () => mocks.getMovie],
    // Only the API makes this pair; the resolver looks its id up in Sonarr.
    ['ANILIST', 'series', 'series.view', () => mocks.sonarrCalendar],
  ] as const)('%s: cancels its reminders without asking the app, then brings them back', async (source, mediaType, needed, read) => {
    const refresh = async (user: ReturnType<typeof member>) => {
      vi.clearAllMocks();
      mocks.alerts = [{ ...alert(source, mediaType), user }];
      await refreshScheduledAlertOccurrences();
      return [...mocks.occurrences.values()].map((o) => o.status);
    };
    expect(await refresh(member())).toEqual(['pending']);

    expect(await refresh(member(needed))).toEqual(['cancelled']);
    expect(read()).not.toHaveBeenCalled();

    expect(await refresh(member())).toEqual(['pending']);
  });
});
