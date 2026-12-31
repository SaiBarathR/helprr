import { describe, expect, it, vi } from 'vitest';

const { assertPageCapability, assertPageAnyCapability, assertPageAdmin } = vi.hoisted(() => ({
  assertPageCapability: vi.fn(), assertPageAnyCapability: vi.fn(), assertPageAdmin: vi.fn(),
}));
vi.mock('@/lib/page-guard', () => ({ assertPageCapability, assertPageAnyCapability, assertPageAdmin }));
// The Watch layout's chrome brings the whole player with it, which took seconds to load.
vi.mock('@/components/jellyfin-streaming/cinematic/watch-modal', () => ({ WatchModalProvider: () => null }));
vi.mock('@/components/jellyfin-streaming/cinematic/cinematic-header', () => ({ CinematicHeader: () => null, CinematicPageHeading: () => null }));

// The pages' API routes are the boundary; these guards give a member without
// the capability a 404 instead of a page of failed requests.
describe('section page guards', () => {
  // /activity and /activity/history sit in the (view) group; the import page
  // has its own guard, matching its API (activity.manage, not activity.view).
  it.each([
    ['activity/(view)', 'activity.view'],
    ['activity/import', 'activity.manage'],
    ['calendar', 'calendar.view'],
    ['insights', 'insights.view'],
    ['torrents/linked', 'activity.view'],
    ['torrents/add', 'torrents.add'],
    ['movies/[id]/manage', 'movies.manageFiles'],
    ['series/[id]/manage', 'series.manageFiles'],
    ['twitch', 'twitch.view'],
    ['settings/twitch', 'twitch.manage'],
    // Only the lists: a title page says itself which access is missing.
    ['movies/(list)', 'movies.view'],
    ['series/(list)', 'series.view'],
    ['music/(list)', 'music.view'],
    ['watchlist', 'watchlist.view'],
    ['requests', 'requests.view'],
    ['jellyfin/library', 'jellyfin.view'],
    ['settings/notifications/devices', 'settings.notifications'],
    ['settings/notifications/channels', 'settings.notifications'],
  ])('/%s requires %s', async (section, capability) => {
    const { default: Layout } = await import(`./${section}/layout`);
    await Layout({ children: null });
    expect(assertPageCapability).toHaveBeenLastCalledWith(capability);
  });

  it.each(['movies', 'series', 'music'])('/%s/[id]/edit requires one of the rights that show Edit', async (section) => {
    const { default: Layout } = await import(`./${section}/[id]/edit/layout`);
    await Layout({ children: null });
    expect(assertPageAnyCapability).toHaveBeenLastCalledWith([`${section}.editMonitoring`, `${section}.editTags`, `${section}.changePath`]);
  });

  it('/library-gaps requires both series.view and movies.view, as its API does', async () => {
    assertPageCapability.mockClear();
    const { default: Layout } = await import('./library-gaps/layout');
    await Layout({ children: null });
    expect(assertPageCapability.mock.calls).toEqual([['series.view'], ['movies.view']]);
  });

  it('/recommendations opens with either of its two modes', async () => {
    const { default: Layout } = await import('./recommendations/layout');
    await Layout({ children: null });
    expect(assertPageAnyCapability).toHaveBeenLastCalledWith(['recommendations.view', 'random.view']);
  });

  it('/jellyfin opens with any of the parts it shows', async () => {
    const { default: Layout } = await import('./jellyfin/layout');
    await Layout({ children: null });
    expect(assertPageAnyCapability).toHaveBeenLastCalledWith(['jellyfin.view', 'jellyfin.sessions', 'jellyfin.stats']);
  });

  it('/settings/file-audit is for admins, as its API is', async () => {
    const { default: Layout } = await import('./settings/file-audit/layout');
    await Layout({ children: null });
    expect(assertPageAdmin).toHaveBeenCalledTimes(1);
  });

  it('/torrents/log is for admins, as its API is', async () => {
    assertPageAdmin.mockClear();
    const { default: Layout } = await import('./torrents/log/layout');
    await Layout({ children: null });
    expect(assertPageAdmin).toHaveBeenCalledTimes(1);
  });
});
