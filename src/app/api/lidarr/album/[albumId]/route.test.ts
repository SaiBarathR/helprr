import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ getAlbumById: vi.fn(), updateAlbum: vi.fn() }));
vi.mock('@/lib/auth', () => ({ requireUserCapability: async () => ({ ok: true, user: { id: 'u1' } }) }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (handler: unknown) => handler }));
vi.mock('@/lib/file-audit', () => ({ runWithOperationAudit: vi.fn() }));
vi.mock('@/lib/cache/tagged-library', () => ({ invalidateTaggedLibrary: vi.fn() }));
vi.mock('@/lib/arr-instances', () => ({ resolveConnection: async (_type: string, id?: string | null) => ({ id: id || 'lid-1' }) }));
vi.mock('@/lib/service-helpers', () => ({ getLidarrClient: async () => mocks }));

import { PUT } from './route';

const ALBUM = {
  id: 4, title: 'Dummy', foreignAlbumId: 'mb-1', artistId: 1, monitored: true, anyReleaseOk: true,
  releases: [
    { id: 11, title: 'CD', foreignReleaseId: 'r-11', monitored: true },
    { id: 12, title: 'Vinyl', foreignReleaseId: 'r-12', monitored: false },
  ],
};
const put = (body: unknown) => PUT(
  new NextRequest('http://helprr.test/api/lidarr/album/4', { method: 'PUT', body: JSON.stringify(body) }),
  { params: Promise.resolve({ albumId: '4' }) },
);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getAlbumById.mockResolvedValue(ALBUM);
  mocks.updateAlbum.mockImplementation(async (album: unknown) => album);
});

it('picks the release the album page chose', async () => {
  const chosen = { ...ALBUM, anyReleaseOk: false, releases: ALBUM.releases.map((r) => ({ ...r, monitored: r.id === 12 })) };
  expect((await put(chosen)).status).toBe(200);
  expect(mocks.updateAlbum).toHaveBeenCalledExactlyOnceWith(chosen);
});

it('changes nothing but monitoring: not the MusicBrainz album followed, nor its releases', async () => {
  await put({
    id: 4, title: 'Other', foreignAlbumId: 'mb-2', artistId: 9, monitored: false, anyReleaseOk: 'yes',
    releases: [{ id: 11, title: 'Renamed', foreignReleaseId: 'r-99', monitored: false }, { id: 77, title: 'Added', monitored: true }],
  });
  expect(mocks.updateAlbum).toHaveBeenCalledExactlyOnceWith({
    ...ALBUM, monitored: false, releases: [{ ...ALBUM.releases[0], monitored: false }, ALBUM.releases[1]],
  });
});

it('keeps the releases when the request names none', async () => {
  await put({ monitored: false });
  expect(mocks.updateAlbum).toHaveBeenCalledExactlyOnceWith({ ...ALBUM, monitored: false });
});
