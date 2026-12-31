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
vi.mock('@/lib/cache/json-cache', () => ({ getCachedJson: async () => null, setCachedJson: async () => {} }));
vi.mock('@/lib/service-helpers', () => ({
  getRadarrClients: async () => mocks.radarr.map((client) => ({ client })),
  getSonarrClients: async () => mocks.sonarr.map((client) => ({ client })),
  getLidarrClients: async () => [],
}));

import { GET as library } from './route';
import { GET as downloads } from '../downloads/route';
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
