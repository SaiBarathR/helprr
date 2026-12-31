import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ context: vi.fn(), getUser: vi.fn(), twitch: vi.fn(), youtube: vi.fn() }));
vi.mock('@/lib/service-helpers', () => ({ getJellyfinUserContext: mocks.context }));
vi.mock('@/lib/twitch/settings', () => ({ getTwitchSettings: mocks.twitch }));
vi.mock('@/lib/youtube/settings', () => ({ getYoutubeSettings: mocks.youtube }));

import { libraryHiddenFrom } from './library-access';

const user = { role: 'member' as const, jellyfinUserId: 'viewer' };

describe('libraryHiddenFrom', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.context.mockResolvedValue({ client: { getUser: mocks.getUser }, jellyfinUserId: 'viewer' });
    mocks.twitch.mockResolvedValue({ jellyfinLibraryItemId: 'aa-11' });
    mocks.youtube.mockResolvedValue({ jellyfinLibraryItemId: 'bb22' });
  });

  it.each([
    ['every folder is open', { EnableAllFolders: true, EnabledFolders: [] }, false],
    ['this folder is open', { EnableAllFolders: false, EnabledFolders: ['AA11'] }, false],
    ['only another folder is open', { EnableAllFolders: false, EnabledFolders: ['bb22'] }, true],
    ['no folder is open', { EnableAllFolders: false, EnabledFolders: [] }, true],
    ['Jellyfin sends no policy', undefined, false],
  ])('when %s', async (_name, Policy, hidden) => {
    mocks.getUser.mockResolvedValue({ Policy });
    expect(await libraryHiddenFrom(user, 'TWITCH')).toBe(hidden);
  });

  it('looks at the library of the platform asked about', async () => {
    mocks.getUser.mockResolvedValue({ Policy: { EnableAllFolders: false, EnabledFolders: ['bb22'] } });
    expect(await libraryHiddenFrom(user, 'YOUTUBE')).toBe(false);
  });

  it('hides nothing when Jellyfin does not answer, or no library is set up', async () => {
    mocks.getUser.mockRejectedValue(new Error('ECONNREFUSED'));
    expect(await libraryHiddenFrom(user, 'TWITCH')).toBe(false);
    mocks.twitch.mockResolvedValue({ jellyfinLibraryItemId: null });
    mocks.context.mockClear();
    expect(await libraryHiddenFrom(user, 'TWITCH')).toBe(false);
    expect(mocks.context).not.toHaveBeenCalled();
  });
});
