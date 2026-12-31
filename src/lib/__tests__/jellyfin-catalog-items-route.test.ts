import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ getCatalogItems: vi.fn() }));
vi.mock('@/lib/auth', () => ({ requireUserCapability: async () => ({ ok: true, user: { id: 'member' } }) }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (handler: unknown) => handler }));
vi.mock('@/lib/jellyfin-playback/item-access', () => ({ withoutLiveTvItems: async (_user: unknown, items: unknown[]) => items }));
vi.mock('@/lib/service-helpers', () => ({
  JellyfinNotLinkedError: class extends Error {},
  getJellyfinClientForUser: async () => ({ withReadSignal: () => ({ getCatalogItems: mocks.getCatalogItems }) }),
}));

import { GET } from '@/app/api/jellyfin/catalog/items/route';

const list = (query: string) => GET(new NextRequest(`http://localhost/api/jellyfin/catalog/items?${query}`));

beforeEach(() => {
  mocks.getCatalogItems.mockReset().mockResolvedValue({ Items: [], TotalRecordCount: 0 });
});

describe('GET /api/jellyfin/catalog/items', () => {
  it('gives the player as many episodes of a show as its queue holds', async () => {
    await list('parentId=abc&limit=500');
    expect(mocks.getCatalogItems.mock.calls[0][0]).toMatchObject({ Limit: 500 });
    await list('parentId=abc&limit=9000');
    expect(mocks.getCatalogItems.mock.calls[1][0]).toMatchObject({ Limit: 500 });
  });

  it('passes on the own order of a playlist', async () => {
    await list('parentId=abc&recursive=false&sortBy=Default&collapseBoxSetItems=false');
    expect(mocks.getCatalogItems.mock.calls[0][0]).toMatchObject({ SortBy: 'Default', Recursive: false, CollapseBoxSetItems: false });
    await list('parentId=abc');
    expect(mocks.getCatalogItems.mock.calls[1][0]).not.toHaveProperty('CollapseBoxSetItems');
  });
});
