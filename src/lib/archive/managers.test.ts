import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ notify: vi.fn(), youtubeSettings: vi.fn(), updateSettings: vi.fn() }));
vi.mock('@/lib/db', () => ({
  prisma: {
    archiveSettings: { update: mocks.updateSettings },
    user: {
      findMany: async () => [
        { id: 'admin', role: 'admin', template: 'admin', permissions: {} },
        { id: 'manager', role: 'member', template: 'member', permissions: { 'notify.twitch': true, 'twitch.manage': true, 'notify.youtube': true, 'youtube.manage': true } },
        { id: 'viewer', role: 'member', template: 'member', permissions: { 'notify.twitch': true, 'twitch.view': true, 'notify.youtube': true, 'youtube.view': true } },
      ],
    },
  },
}));
vi.mock('@/lib/polling/shared', () => ({ notifyAndLog: mocks.notify, errorMessage: String }));
vi.mock('@/lib/twitch/token-cipher', () => ({ decryptTwitchToken: () => null }));
vi.mock('@/lib/youtube/settings', () => ({ getYoutubeSettings: mocks.youtubeSettings }));
vi.mock('@/lib/archive/reconcile', () => ({ reconcileJobs: vi.fn(), checkToolsPaused: vi.fn() }));

import { canReceiveEvent } from '@/lib/capabilities';
import { checkStoredBrowserToken } from '@/lib/twitch/browser-token';
import { reconcileYoutubeJobs } from '@/lib/youtube/reconcile';

beforeEach(() => vi.clearAllMocks());

it('tells only those who can open the Twitch settings that the browser token stopped working', async () => {
  await checkStoredBrowserToken({ browserAuthToken: 'x', browserAuthTokenCheckedAt: null, browserAuthTokenValid: true }, new Date());
  expect(mocks.notify).toHaveBeenCalledTimes(1);
  expect(mocks.notify.mock.calls[0][0]).toMatchObject({ url: '/settings/twitch', userIds: ['admin', 'manager'] });
});

it('tells only those who can open the YouTube settings that the spare account needs signing in', async () => {
  mocks.youtubeSettings.mockResolvedValue({ cookies: 'x', cookiesValid: false });
  await reconcileYoutubeJobs(new Date());
  expect(mocks.notify).toHaveBeenCalledTimes(1);
  expect(mocks.notify.mock.calls[0][0]).toMatchObject({ url: '/settings/youtube/account', userIds: ['admin', 'manager'] });
});

it('offers the switches for the YouTube settings alerts only to those who get them', () => {
  for (const type of ['youtubeCookiesExpired', 'youtubeCleanupPaused'] as const) {
    expect(canReceiveEvent(type, false, (cap) => cap === 'notify.youtube')).toBe(false);
    expect(canReceiveEvent(type, false, (cap) => cap === 'notify.youtube' || cap === 'youtube.manage')).toBe(true);
  }
});
