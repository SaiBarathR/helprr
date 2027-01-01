import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// A member without series.view or movies.view doesn't see those titles outside
// the library pages either: Activity, Recently added, badges, the random pick,
// search and watchlist links. Everyone else gets the same answer as before
// (music.view has its own file, music-view.route.test.ts).

const mocks = vi.hoisted(() => {
  const app = () => ({
    getHistory: vi.fn(), getWantedMissing: vi.fn(), getCutoffUnmet: vi.fn(), getBlocklist: vi.fn(),
    getSeriesBlocklist: vi.fn(), getMovieBlocklist: vi.fn(), deleteQueueItem: vi.fn(), deleteBlocklistItem: vi.fn(),
  });
  return {
    user: {} as Record<string, unknown>,
    getQueueCached: vi.fn(),
    setCachedJson: vi.fn(),
    getLibraryLookups: vi.fn(),
    fetchMoviePool: vi.fn(),
    fetchSeriesPool: vi.fn(),
    apps: { sonarr: app(), radarr: app(), lidarr: app() },
  };
});

vi.mock('@/lib/auth', () => ({ requireUserCapability: async () => ({ ok: true, user: mocks.user, session: {} }) }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (handler: unknown) => handler }));
vi.mock('@/lib/activity-queue', () => ({ getQueueCached: mocks.getQueueCached, bumpQueueCacheVersion: vi.fn() }));
vi.mock('@/lib/cache/json-cache', () => ({ getCachedJson: async () => null, setCachedJson: mocks.setCachedJson }));
vi.mock('@/lib/arr-instances', () => ({
  listConnections: async (type: string) => [{ id: `${type.toLowerCase()}-1`, label: type }], resolveConnection: vi.fn(),
}));
vi.mock('@/lib/file-audit', () => ({ runWithOperationAudit: async (_input: unknown, op: () => Promise<unknown>) => op(), recordOperationAudit: vi.fn() }));
vi.mock('@/lib/db', () => ({
  prisma: { watchlistItem: { findMany: async () => [
    { id: 'w1', source: 'TMDB', externalId: '98', mediaType: 'movie', title: 'Film', addedAt: new Date(0), tags: [] },
    { id: 'w2', source: 'TVDB', externalId: '99', mediaType: 'series', title: 'Show', addedAt: new Date(0), tags: [] },
  ] } },
}));
vi.mock('@/lib/watchlist-library-lookup', () => ({
  getLibraryLookups: mocks.getLibraryLookups,
  resolveHrefFromLookups: () => null,
}));
vi.mock('@/lib/random-watch-pool', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/random-watch-pool')>()),
  fetchMoviePool: mocks.fetchMoviePool,
  fetchSeriesPool: mocks.fetchSeriesPool,
}));
vi.mock('@/lib/service-helpers', () => {
  const one = (name: 'sonarr' | 'radarr' | 'lidarr') => async () => mocks.apps[name];
  const all = (name: 'sonarr' | 'radarr' | 'lidarr') => async () => [{ connection: { id: `${name}-1`, label: name }, client: mocks.apps[name] }];
  return {
    getSonarrClient: one('sonarr'), getRadarrClient: one('radarr'), getLidarrClient: one('lidarr'),
    getSonarrClients: all('sonarr'), getRadarrClients: all('radarr'), getLidarrClients: all('lidarr'),
  };
});

import { searchActivity } from '@/lib/search/providers/activity';
import { GET as getWatchlist } from '@/app/api/watchlist/route';
import { GET as getRandom } from '@/app/api/random-watch/route';
import { GET as getQueue } from './queue/route';
import { DELETE as removeQueueItem } from './queue/[id]/route';
import { GET as getHistory } from './history/route';
import { GET as getWanted } from './wanted/route';
import { GET as getRecent } from './recent/route';
import { DELETE as removeBlocklist, GET as getBlocklist } from './blocklist/route';
import { GET as getTitleBlocklist } from './blocklist/title/route';

type App = 'sonarr' | 'radarr' | 'lidarr';
const ALL: App[] = ['sonarr', 'radarr', 'lidarr'];
const get = (path: string) => new NextRequest(`http://localhost${path}`);
const page = <T,>(records: T[]) => ({ page: 1, pageSize: records.length, totalRecords: records.length, records });
const sources = (body: { records: Array<{ source: string }> }) => body.records.map((r) => r.source).sort();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getQueueCached.mockResolvedValue({ records: [], totalRecords: 0 });
  mocks.getLibraryLookups.mockResolvedValue({});
  ALL.forEach((name, i) => {
    const app = mocks.apps[name];
    const media = name === 'sonarr' ? { seriesId: 1, series: { title: 'Title' } } : name === 'radarr' ? { movieId: 1, movie: { title: 'Title' } } : { albumId: 1, artistId: 1 };
    app.getHistory.mockResolvedValue({
      records: [{ id: i + 1, eventType: name === 'lidarr' ? 'downloadImported' : 'downloadFolderImported', date: `2026-11-0${i + 1}T00:00:00Z`, sourceTitle: 'Title', ...media }],
      totalRecords: 1,
    });
    app.getWantedMissing.mockResolvedValue(page([{ id: 10 + i, artistId: 3 }]));
    app.getCutoffUnmet.mockResolvedValue(page([{ id: 20 + i, artistId: 3 }]));
    app.getBlocklist.mockResolvedValue(page([{ id: 30 + i, sourceTitle: name, date: '2026-11-01T00:00:00Z' }]));
    app.getSeriesBlocklist.mockResolvedValue(page([]));
    app.getMovieBlocklist.mockResolvedValue([]);
  });
  mocks.fetchMoviePool.mockResolvedValue([{ id: 1, instanceId: 'r', title: 'Film', hasFile: true, images: [], genres: ['Noir'] }]);
  mocks.fetchSeriesPool.mockResolvedValue([{ id: 2, instanceId: 's', title: 'Show', images: [], genres: ['Anime'], statistics: { episodeFileCount: 1 } }]);
});

const member = (permissions: Record<string, boolean>) => ({ id: 'm', role: 'member', template: 'member', permissions });

describe.each<[string, Record<string, unknown>, App[]]>([
  ['an admin', { id: 'a', role: 'admin', template: 'admin', permissions: {} }, ALL],
  ['a default member', member({}), ALL],
  ['a member without series.view', member({ 'series.view': false }), ['radarr', 'lidarr']],
  ['a member without movies.view', member({ 'movies.view': false }), ['sonarr', 'lidarr']],
  ['a member without either', member({ 'series.view': false, 'movies.view': false }), ['lidarr']],
])('titles outside the library pages for %s', (_label, user, visible) => {
  beforeEach(() => { mocks.user = user; });
  const hidden = ALL.filter((app) => !visible.includes(app));
  const sorted = [...visible].sort();

  it('reads the queue of the visible apps', async () => {
    await getQueue(get('/api/activity/queue?page=1&pageSize=50'));
    expect(mocks.getQueueCached).toHaveBeenCalledExactlyOnceWith(1, 50, { sources: visible });
  });

  it('lists and counts the history of the visible apps, asking no other', async () => {
    const body = await (await getHistory(get('/api/activity/history'))).json();
    expect(sources(body)).toEqual(sorted);
    expect(body.totalRecords).toBe(visible.length);
    for (const app of hidden) {
      const only = await (await getHistory(get(`/api/activity/history?source=${app}`))).json();
      expect(only).toMatchObject({ records: [], totalRecords: 0 });
      const byInstance = await (await getHistory(get(`/api/activity/history?instanceId=${app}-1`))).json();
      expect(byInstance).toMatchObject({ records: [], totalRecords: 0 });
      expect(mocks.apps[app].getHistory).not.toHaveBeenCalled();
    }
  });

  it('lists and counts the wanted items of the visible apps', async () => {
    expect(await (await getWanted(get('/api/activity/wanted'))).json())
      .toEqual({ missingTotal: visible.length, cutoffTotal: visible.length });
    const missing = await (await getWanted(get('/api/activity/wanted?type=missing'))).json();
    expect(sources(missing)).toEqual(sorted);
    expect(missing.totalRecords).toBe(visible.length);
    for (const app of hidden) {
      const only = await (await getWanted(get(`/api/activity/wanted?type=missing&sources=${app}`))).json();
      expect(only).toMatchObject({ records: [], totalRecords: 0 });
      expect(mocks.apps[app].getWantedMissing).not.toHaveBeenCalled();
    }
  });

  it('lists the blocklist of the visible apps, and one title’s only when visible', async () => {
    const body = await (await getBlocklist(get('/api/activity/blocklist'))).json();
    expect(sources(body)).toEqual(sorted);
    expect(body).toMatchObject({ totalRecords: visible.length, partial: false });
    const series = await getTitleBlocklist(get('/api/activity/blocklist/title?source=sonarr&seriesId=1&instanceId=sonarr-1'));
    const movie = await getTitleBlocklist(get('/api/activity/blocklist/title?source=radarr&movieId=1&instanceId=radarr-1'));
    expect(series.status).toBe(visible.includes('sonarr') ? 200 : 403);
    expect(movie.status).toBe(visible.includes('radarr') ? 200 : 403);
  });

  it('removes queue items and blocklist entries of the visible apps only', async () => {
    for (const app of ALL) {
      const status = visible.includes(app) ? 200 : 403;
      const removed = await removeQueueItem(
        new NextRequest(`http://localhost/api/activity/queue/5?source=${app}&instanceId=${app}-1`, { method: 'DELETE' }),
        { params: Promise.resolve({ id: '5' }) },
      );
      const unblocked = await removeBlocklist(new NextRequest('http://localhost/api/activity/blocklist', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: app, instanceId: `${app}-1`, ids: [41] }),
      }));
      expect([removed.status, unblocked.status]).toEqual([status, status]);
      expect(mocks.apps[app].deleteQueueItem).toHaveBeenCalledTimes(visible.includes(app) ? 1 : 0);
    }
  });

  it('shows the recent imports of the visible apps, cached apart', async () => {
    await getRecent(get('/api/activity/recent'));
    for (const app of ALL) expect(mocks.apps[app].getHistory.mock.calls.length > 0).toBe(visible.includes(app));
    expect(mocks.setCachedJson.mock.calls[0][1]).toBe(`imports${hidden.map((app) => `:no-${app}`).join('')}`);
  });

  it('rolls, and lists genres, only from the visible libraries', async () => {
    const roll = async (type: string) => (await getRandom(get(`/api/random-watch?type=${type}&watch=all`))).json();
    const movies = visible.includes('radarr');
    const series = visible.includes('sonarr');
    expect(await roll('any')).toMatchObject({
      poolSize: Number(movies) + Number(series),
      genres: [...(series ? ['Anime'] : []), ...(movies ? ['Noir'] : [])],
    });
    expect((await roll('movie')).poolSize).toBe(movies ? 1 : 0);
    expect((await roll('series')).poolSize).toBe(series ? 1 : 0);
    if (!movies) expect(mocks.fetchMoviePool).not.toHaveBeenCalled();
    if (!series) expect(mocks.fetchSeriesPool).not.toHaveBeenCalled();
  });

  it('finds past activity of the visible apps in global search', async () => {
    const { results } = await searchActivity({ user, query: 'title', limit: 10, signal: new AbortController().signal } as never);
    // Search never covered Lidarr's history.
    const searched = visible.filter((app) => app !== 'lidarr');
    expect(results.map((r) => r.id.split(':')[1]).sort()).toEqual([...searched].sort());
    for (const app of hidden) expect(mocks.apps[app].getHistory).not.toHaveBeenCalled();
  });

  it('links a watchlist title to the library only where the viewer can open it', async () => {
    await getWatchlist(get('/api/watchlist'));
    const movies = visible.includes('radarr');
    const series = visible.includes('sonarr');
    if (movies || series) {
      expect(mocks.getLibraryLookups).toHaveBeenCalledExactlyOnceWith({ tmdbMovie: movies, tvdbSeries: series, tmdbSeries: false });
    } else expect(mocks.getLibraryLookups).not.toHaveBeenCalled();
  });
});

it('Missing and Cutoff say when an instance did not answer, with and without a filter on it', async () => {
  mocks.user = { id: 'a', role: 'admin', template: 'admin', permissions: {} };
  const wanted = async (query: string) => {
    const res = await getWanted(get(`/api/activity/wanted?type=missing${query}`));
    const body = await res.json();
    return [body.partial, body.totalRecords, res.headers.get('Cache-Control')];
  };
  expect(await wanted('')).toEqual([undefined, 3, expect.stringContaining('max-age=60')]);
  mocks.apps.radarr.getWantedMissing.mockRejectedValue(new Error('down'));
  expect(await wanted('')).toEqual([true, 2, 'private, no-cache']);
  expect(await wanted('&instanceId=radarr-1')).toEqual([true, 0, 'private, no-cache']);
  expect((await wanted('&instanceId=sonarr-1'))[0]).toBeUndefined();
});
