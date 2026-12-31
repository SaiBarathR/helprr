import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Adding a title puts it in a root folder the *arr knows. A `path` of its own
 * would put it in any folder the *arr can write (which deleting it with its files
 * then removes), so only an admin may send one, as when editing.
 */

const mocks = vi.hoisted(() => ({ user: {} as Record<string, unknown>, add: vi.fn() }));

vi.mock('@/lib/auth', () => ({ requireUserCapability: async () => ({ ok: true, user: mocks.user }) }));
vi.mock('@/lib/api-logger', () => ({ withApiLogging: (fn: unknown) => fn }));
vi.mock('@/lib/cache/tagged-library', () => ({ invalidateTaggedLibrary: vi.fn() }));
vi.mock('@/lib/service-helpers', () => ({
  getSonarrClient: async () => ({ addSeries: mocks.add }),
  getRadarrClient: async () => ({ addMovie: mocks.add }),
  getLidarrClient: async () => ({ addArtist: mocks.add }),
}));

import { POST as addSeries } from '@/app/api/sonarr/route';
import { POST as addMovie } from '@/app/api/radarr/route';
import { POST as addArtist } from '@/app/api/lidarr/route';

const request = (body: unknown) => new Request('http://helprr.test/api/sonarr', { method: 'POST', body: JSON.stringify(body) });
const fields = { title: 'New', qualityProfileId: 1, rootFolderPath: '/media' };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.user = { id: 'm1', role: 'member' };
  mocks.add.mockResolvedValue({ id: 1 });
});

describe.each([['Sonarr', addSeries], ['Radarr', addMovie], ['Lidarr', addArtist]])('adding to %s', (_app, add) => {
  // The *arrs read JSON names in any letter case.
  it.each(['path', 'Path', 'PATH'])('refuses a member who sends %s, beside a real root folder too', async (key) => {
    const res = await add(request({ ...fields, [key]: '/downloads/someone else' }));
    expect(res.status).toBe(400);
    expect(mocks.add).not.toHaveBeenCalled();
  });

  it('takes a member’s root folder, and an admin’s path', async () => {
    expect((await add(request(fields))).status).toBe(200);
    expect(mocks.add).toHaveBeenLastCalledWith(fields);

    mocks.user = { id: 'a1', role: 'admin' };
    expect((await add(request({ ...fields, path: '/elsewhere/New' }))).status).toBe(200);
    expect(mocks.add).toHaveBeenLastCalledWith({ ...fields, path: '/elsewhere/New' });
  });
});
