import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/service-helpers', () => ({ getTMDBClient: vi.fn() }));
vi.mock('@/lib/anilist-client', () => ({ getTrending: vi.fn() }));
vi.mock('@/lib/jellyfin-watch-status-map', () => ({ fetchUserWatchStatusMap: async () => null, lookupWatchStatus: () => undefined }));
vi.mock('@/lib/cache/arr-library', () => ({
  loadCachedArrLibrary: async () => ({
    movies: [{ id: 5, instanceId: 'r1', tmdbId: 50, title: 'Film', hasFile: true }],
    series: [{ id: 7, instanceId: 's1', tmdbId: 70, title: 'Show', statistics: { episodeFileCount: 3 } }],
  }),
}));

import { buildLibraryCandidates } from '../candidates';

const titlesFor = async (role: 'admin' | 'member', permissions: Record<string, boolean>) => {
  const { candidates, libraryItemKeys } = await buildLibraryCandidates({ role, template: 'member', permissions, jellyfinUserId: null });
  // Everything owned stays known, or a hidden title would be offered as not on the server yet.
  expect([...libraryItemKeys]).toEqual(['tmdb:movie:50', 'tmdb:tv:70']);
  return candidates.map((candidate) => candidate.title);
};

describe('owned titles in recommendations', () => {
  it('come only from the libraries the user may see', async () => {
    expect(await titlesFor('admin', {})).toEqual(['Film', 'Show']);
    expect(await titlesFor('member', {})).toEqual(['Film', 'Show']);
    expect(await titlesFor('member', { 'movies.view': false })).toEqual(['Show']);
    expect(await titlesFor('member', { 'series.view': false })).toEqual(['Film']);
    expect(await titlesFor('member', { 'movies.view': false, 'series.view': false })).toEqual([]);
  });
});
