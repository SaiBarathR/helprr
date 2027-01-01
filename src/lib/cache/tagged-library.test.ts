import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getCachedJson: vi.fn(),
  setCachedJson: vi.fn(),
  deleteCachedJson: vi.fn(),
  deleteCachedLibraryGaps: vi.fn(),
}));

vi.mock('@/lib/cache/json-cache', () => ({
  getCachedJson: mocks.getCachedJson,
  setCachedJson: mocks.setCachedJson,
  deleteCachedJson: mocks.deleteCachedJson,
}));
vi.mock('@/lib/cache/library-gaps-cache', () => ({
  deleteCachedLibraryGaps: mocks.deleteCachedLibraryGaps,
}));

vi.mock('@/lib/cache/state', () => ({ getCacheGeneration: async () => 1 }));

import { getCachedTaggedLibrary } from './tagged-library';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getCachedJson.mockResolvedValue(null);
  mocks.setCachedJson.mockResolvedValue(undefined);
});

describe('getCachedTaggedLibrary', () => {
  it('performs no instance or upstream work on a warm cache hit', async () => {
    const cached = [{ id: 1, instanceId: 'r1', instanceLabel: 'Radarr' }];
    const getInstances = vi.fn();
    const fetchOne = vi.fn();
    mocks.getCachedJson.mockResolvedValue(cached);

    await expect(getCachedTaggedLibrary({
      scope: 'radarr',
      cacheKeySeed: 'all',
      getInstances,
      fetchOne,
    })).resolves.toEqual({ items: cached, cached: true, available: true, complete: true, failedInstanceIds: [] });

    expect(getInstances).not.toHaveBeenCalled();
    expect(fetchOne).not.toHaveBeenCalled();
  });

  it('returns a partial live result without caching it as complete', async () => {
    const getInstances = vi.fn().mockResolvedValue([
      { connection: { id: 'r1', label: 'Primary' }, client: { id: 'ok' } },
      { connection: { id: 'r2', label: 'Offline' }, client: { id: 'failed' } },
    ]);
    const fetchOne = vi.fn(async (client: { id: string }) => {
      if (client.id === 'failed') throw new Error('offline');
      return [{ id: 1 }];
    });

    await expect(getCachedTaggedLibrary({
      scope: 'radarr',
      cacheKeySeed: 'all',
      getInstances,
      fetchOne,
    })).resolves.toEqual({
      items: [{ id: 1, instanceId: 'r1', instanceLabel: 'Primary' }],
      cached: false,
      available: true,
      complete: false,
      // Named, so a caller can tell "not on that instance" from "that instance did not answer".
      failedInstanceIds: ['r2'],
    });

    expect(mocks.setCachedJson).not.toHaveBeenCalled();
  });
});

describe('shared fills and invalidation', () => {
  it('deduplicates concurrent cold reads and prevents a mutation from reviving their result', async () => {
    const { invalidateTaggedLibrary } = await import('./tagged-library');
    let release!: (value: Array<{ id: number }>) => void;
    const getInstances = vi.fn(async () => [{ connection: { id: 'test-race', label: 'Test' }, client: {} }]);
    const fetchOne = vi.fn(() => new Promise<Array<{ id: number }>>((resolve) => { release = resolve; }));
    const opts = { scope: 'test-race', cacheKeySeed: 'all', getInstances, fetchOne };
    const first = getCachedTaggedLibrary(opts);
    const second = getCachedTaggedLibrary(opts);
    await vi.waitFor(() => expect(fetchOne).toHaveBeenCalledOnce());
    await invalidateTaggedLibrary('test-race');
    release([{ id: 1 }]);
    await Promise.all([first, second]);
    expect(mocks.setCachedJson).not.toHaveBeenCalled();
  });
  it('serves a cached serialized response and ETag without deriving the collection again', async () => {
    const { getCachedTaggedLibraryJsonResponse } = await import('./tagged-library');
    const storage = new Map<string, unknown>();
    mocks.getCachedJson.mockImplementation(async (scope, seed) => storage.get(`${scope}:${seed}`) ?? null);
    mocks.setCachedJson.mockImplementation(async (scope, seed, value) => { storage.set(`${scope}:${seed}`, value); });
    const buildPayload = vi.fn(async () => ({ payload: [{ id: 1 }], itemCount: 1, cacheable: true }));
    const opts = { scope: 'projection-test', cacheKeySeed: 'all', projectionKey: 'list', buildPayload };
    const first = await getCachedTaggedLibraryJsonResponse({ headers: new Headers() }, {}, opts);
    const second = await getCachedTaggedLibraryJsonResponse({ headers: new Headers({ 'if-none-match': first.response.headers.get('etag')! }) }, {}, opts);
    expect(second.response.status).toBe(304);
    expect(buildPayload).toHaveBeenCalledOnce();
  });
  it('does not cache a partial projected library', async () => {
    const { getCachedTaggedLibraryJsonResponse } = await import('./tagged-library');
    await getCachedTaggedLibraryJsonResponse({ headers: new Headers() }, {}, { scope: 'partial-test', cacheKeySeed: 'all', projectionKey: 'list', buildPayload: async () => ({ payload: [], itemCount: 0, cacheable: false }) });
    expect(mocks.setCachedJson).not.toHaveBeenCalled();
  });
});

describe('invalidateLibraryWithout', () => {
  // Redis, by scope and seed, as the real cache keeps it.
  const storage = new Map<string, unknown>();
  let upstream: Array<{ id: number }>;
  const fetchOne = vi.fn(async () => upstream);
  const instances = [{ connection: { id: 'r1', label: 'One' }, client: {} }];
  beforeEach(() => {
    storage.clear();
    upstream = [{ id: 1 }];
    mocks.getCachedJson.mockImplementation(async (scope, seed) => storage.get(`${scope}:${seed}`) ?? null);
    mocks.setCachedJson.mockImplementation(async (scope, seed, value) => { storage.set(`${scope}:${seed}`, value); });
  });
  const library = () => getCachedTaggedLibrary({ scope: 'radarr', cacheKeySeed: 'all', getInstances: async () => instances, fetchOne });
  /** The ids the Movies page gets. */
  const page = async () => {
    const { getCachedTaggedLibraryJsonResponse } = await import('./tagged-library');
    const { response } = await getCachedTaggedLibraryJsonResponse({ headers: new Headers() }, {}, {
      scope: 'radarr', cacheKeySeed: 'all', projectionKey: 'list',
      buildPayload: async () => { const { items } = await library(); return { payload: items, itemCount: items.length }; },
    });
    return ((await response.json()) as Array<{ id: number }>).map((item) => item.id);
  };

  it('shows a title added elsewhere at once, and keeps the cache for one it knows', async () => {
    const { invalidateLibraryWithout } = await import('./tagged-library');
    expect(await page()).toEqual([1]);
    upstream = [{ id: 1 }, { id: 2 }];
    await invalidateLibraryWithout('radarr', 'r1', []);
    await invalidateLibraryWithout('radarr', 'r1', [1]);
    expect(await page()).toEqual([1]);
    await invalidateLibraryWithout('radarr', 'r1', [1, 2]);
    expect(await page()).toEqual([1, 2]);
    // Known now: the next download of it reads nothing again.
    fetchOne.mockClear();
    await invalidateLibraryWithout('radarr', 'r1', [2]);
    await page();
    expect(fetchOne).not.toHaveBeenCalled();
  });

  it('looks at the list the page gets too, which can be older than the library behind it', async () => {
    const { invalidateLibraryWithout } = await import('./tagged-library');
    await page();
    upstream = [{ id: 1 }, { id: 2 }];
    for (const key of storage.keys()) if (key.startsWith('radarr:')) storage.delete(key);
    await library();
    expect(await page()).toEqual([1]);
    await invalidateLibraryWithout('radarr', 'r1', [2]);
    expect(await page()).toEqual([1, 2]);
  });

  it('does not take the same number on another instance for the title', async () => {
    const { invalidateLibraryWithout } = await import('./tagged-library');
    await page();
    upstream = [{ id: 1 }, { id: 2 }];
    await invalidateLibraryWithout('radarr', 'r2', [1]);
    expect(await page()).toEqual([1, 2]);
  });
});

describe('collections invalidation', () => {
  it('makes the next collections read miss after a Radarr write', async () => {
    const { invalidateTaggedLibrary } = await import('./tagged-library');
    const store = new Map<string, unknown>();
    mocks.getCachedJson.mockImplementation(async (scope: string, seed: string) => store.get(`${scope}|${seed}`) ?? null);
    mocks.setCachedJson.mockImplementation(async (scope: string, seed: string, value: unknown) => {
      store.set(`${scope}|${seed}`, value);
    });
    let qualityProfileId = 1;
    const read = () => getCachedTaggedLibrary({
      scope: 'radarr-collections',
      cacheKeySeed: 'col-1',
      getInstances: async () => [{ connection: { id: 'col-1', label: 'Radarr' }, client: {} }],
      fetchOne: async () => [{ id: 84, qualityProfileId }],
    });

    expect((await read()).items[0].qualityProfileId).toBe(1);
    expect((await read()).cached).toBe(true);

    qualityProfileId = 4;
    await invalidateTaggedLibrary('radarr', 'col-1');

    const fresh = await read();
    expect(fresh.cached).toBe(false);
    expect(fresh.items[0].qualityProfileId).toBe(4);
  });
});
