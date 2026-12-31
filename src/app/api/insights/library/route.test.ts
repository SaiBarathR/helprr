import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ radarr: [] as unknown[], sonarr: [] as unknown[], history: vi.fn() }));
vi.mock('@/lib/auth', () => {
  const ok = async () => ({ ok: true, user: { id: 'u', role: 'admin' } });
  return { requireUserCapability: ok, requireUser: ok };
});
vi.mock('@/lib/permissions', () => ({ can: (_user: unknown, cap: string) => cap === 'movies.view' || cap === 'series.view' }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (handler: unknown) => handler }));
vi.mock('@/lib/app-settings', () => ({ getOrCreateAppSettings: async () => ({ timeZone: 'UTC' }) }));
vi.mock('@/lib/cache/json-cache', () => ({ getCachedJson: async () => null, setCachedJson: async () => {}, deleteCachedJson: async () => {} }));
vi.mock('@/lib/service-helpers', () => ({
  getRadarrClients: async () => mocks.radarr.map((client) => ({ client, connection: { id: 'r', label: 'Radarr' } })),
  getSonarrClients: async () => mocks.sonarr.map((client) => ({ client, connection: { id: 's', label: 'Sonarr' } })),
  getLidarrClients: async () => [],
}));

import { GET as library } from './route';
import { GET as downloads } from '../downloads/route';
import { GET as pipeline } from '../pipeline/route';
import { GET as storage } from '../storage/route';
import { GET as analysis } from '../media-analysis/route';
import { GET as files } from '../media-analysis/files/route';
import { GET as stats } from '../../services/stats/route';

const down = async () => { throw new Error('connect ECONNREFUSED'); };
const dead = { getMovies: down, getSeries: down, getHistory: down, getQueue: down, getDiskSpace: down };
const alive = {
  ...dead,
  getMovies: async () => [{ added: '2026-12-02T00:00:00Z' }],
  getSeries: async () => [{ added: '2026-12-02T00:00:00Z' }],
  getHistory: async () => ({ records: [{ eventType: 'grabbed', date: '2026-12-02T00:00:00Z' }] }),
  getQueue: async () => ({ totalRecords: 0 }),
  getDiskSpace: async () => [],
};
const request = () => new NextRequest('http://localhost/api/x?from=2026-12-01&to=2026-12-03');

beforeEach(() => { mocks.radarr = [dead]; mocks.sonarr = [dead]; });

it('fails when no app answers, instead of reporting an empty library or history', async () => {
  expect((await library(request())).status).toBe(502);
  expect((await downloads(request())).status).toBe(502);
  expect(await (await stats()).json()).toEqual({});
});

it('leaves out only the app that is down', async () => {
  mocks.sonarr = [alive];
  const growth = await (await library(request())).json();
  expect(growth.totals).toEqual({ movies: null, series: 1, music: null, total: 1 });
  expect((await (await downloads(request())).json()).totals).toEqual({ grabbed: 1, imported: 0, failed: 0 });
  expect(await (await stats()).json()).toEqual({ totalSeries: 1, activeDownloads: 0 });
});

it("sorts events into the days of the browser that asks, not the server's", async () => {
  // 1 December 20:00 in Los Angeles, already 2 December for the server (UTC).
  mocks.sonarr = [{ ...alive, getSeries: async () => [{ added: '2026-12-02T04:00:00Z' }], getHistory: async () => ({ records: [{ eventType: 'grabbed', date: '2026-12-02T04:00:00Z' }] }) }];
  const at = (tz: string) => new NextRequest(`http://localhost/api/x?from=2026-12-01&to=2026-12-01${tz}`);
  const la = '&tz=America%2FLos_Angeles';
  expect((await (await downloads(at(la))).json()).totals.grabbed).toBe(1);
  expect((await (await library(at(la))).json()).totals.series).toBe(1);
  const { hours } = await (await pipeline(at(la))).json();
  expect(hours[20]).toBe(1);
  // No zone, or none we know: the server's.
  expect((await (await downloads(at(''))).json()).totals.grabbed).toBe(0);
  expect((await (await downloads(at('&tz=Nowhere'))).json()).totals.grabbed).toBe(0);
});

it('says Storage and Analysis could not be loaded when no app answers', async () => {
  expect((await storage()).status).toBe(502);
  expect((await analysis(request())).status).toBe(502);
  expect((await files(request())).status).toBe(502);
  mocks.sonarr = [{ ...alive, getEpisodeFiles: async () => [] }];
  expect((await storage()).status).toBe(200);
  expect((await analysis(request())).status).toBe(200);
  // Only the one asked for is down.
  expect((await analysis(new NextRequest('http://localhost/api/x?kind=movie'))).status).toBe(502);
  // Never added: nothing to retry.
  mocks.sonarr = mocks.radarr = [];
  expect((await storage()).status).toBe(200);
  expect((await files(request())).status).toBe(200);
});

it('says so too when Sonarr stopped after its series list was kept', async () => {
  mocks.sonarr = [{ ...alive, getEpisodeFiles: down }];
  expect((await analysis(request())).status).toBe(502);
  expect((await files(request())).status).toBe(502);
  // One series that fails leaves the others.
  let calls = 0;
  mocks.sonarr = [{ ...alive, getSeries: async () => [{ id: 1 }, { id: 2 }], getEpisodeFiles: async () => { if (calls++) throw new Error('timeout'); return []; } }];
  expect((await analysis(request())).status).toBe(200);
});
