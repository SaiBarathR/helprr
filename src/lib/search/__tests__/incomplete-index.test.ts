import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ radarr: [] as unknown[], cache: new Map<string, unknown>(), ttl: 0 }));
vi.mock('@/lib/auth', () => ({ requireUser: async () => ({ ok: true, user: { id: 'u' } }) }));
vi.mock('@/lib/permissions', () => ({ can: (_user: unknown, cap: string) => cap === 'movies.view' }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (handler: unknown) => handler }));
vi.mock('@/lib/cache/json-cache', () => ({
  getCachedJson: async (_scope: string, key: string) => mocks.cache.get(key) ?? null,
  setCachedJson: async (_scope: string, key: string, value: unknown, ttl: number) => { mocks.cache.set(key, value); mocks.ttl = ttl; },
}));
vi.mock('@/lib/cache/state', () => ({ tryAcquireCacheLock: async () => 'token', releaseCacheLock: async () => {} }));
vi.mock('@/lib/service-helpers', () => ({
  getRadarrClients: async () => mocks.radarr,
  getSonarrClients: async () => [],
  getLidarrClients: async () => [],
}));

import { GET } from '@/app/api/search/route';

const instance = (id: string, getMovies: () => Promise<unknown[]>) => ({ connection: { id, label: id }, client: { getMovies } });
const up = instance('main', async () => [{ id: 1, title: 'Alien', year: 1979, images: [] }]);
const down = instance('anime', async () => { throw new Error('connect ECONNREFUSED'); });
const search = async () => (await GET(new NextRequest('http://localhost/api/search?q=alien'))).json();

beforeEach(() => { mocks.cache.clear(); mocks.ttl = 0; });

it('says a library could not be searched when its app is down', async () => {
  mocks.radarr = [down];
  expect(await search()).toMatchObject({ results: [], degraded: ['movies'] });
  expect(mocks.cache.size).toBe(0);
});

it('searches what answered, says something is missing, and does not keep that for long', async () => {
  mocks.radarr = [up, down];
  expect((await search()).degraded).toEqual(['movies']);
  const partialTtl = mocks.ttl;
  // From the cache it is still known to be partial.
  const again = await search();
  expect(again.results).toHaveLength(1);
  expect(again.degraded).toEqual(['movies']);

  mocks.cache.clear();
  mocks.radarr = [up];
  expect((await search()).degraded).toEqual([]);
  expect(partialTtl).toBeLessThan(mocks.ttl / 5);
});
