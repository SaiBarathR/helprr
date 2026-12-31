import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ queryItems: vi.fn() }));
vi.mock('@/lib/auth', () => ({ requireUserCapability: async () => ({ ok: true, user: { id: 'u', role: 'admin' } }) }));
vi.mock('@/lib/permissions', () => ({ can: () => true }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (handler: unknown) => handler }));
vi.mock('@/lib/service-helpers', () => ({
  getJellyfinClient: async () => ({
    getVirtualFolders: async () => [
      { ItemId: 'films', Name: 'Films', CollectionType: 'movies' },
      { ItemId: 'shows', Name: 'Shows', CollectionType: 'tvshows' },
    ],
    queryItems: mocks.queryItems,
  }),
}));

import { GET } from './route';

beforeEach(() => { mocks.queryItems.mockReset(); });

it('fails when Jellyfin lists its libraries but refuses every count', async () => {
  mocks.queryItems.mockRejectedValue(new Error('403'));
  expect((await (GET as () => Promise<Response>)()).status).toBe(502);
});

it('leaves only the uncounted library without a number', async () => {
  mocks.queryItems.mockImplementation(async ({ ParentId }: { ParentId: string }) => {
    if (ParentId === 'shows') throw new Error('timeout');
    return { TotalRecordCount: 12 };
  });
  const body = await (await (GET as () => Promise<Response>)()).json();
  expect(body.totalItems).toBe(12);
  expect(body.libraries.map((lib: { name: string; itemCount: number | null; metrics: unknown[] }) => [lib.name, lib.itemCount, lib.metrics.length]))
    .toEqual([['Films', 12, 1], ['Shows', null, 0]]);
});
