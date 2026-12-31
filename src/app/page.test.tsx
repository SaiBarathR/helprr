import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ user: null as unknown, redirect: vi.fn((href: string) => { throw new Error(`redirect ${href}`); }) }));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: async () => mocks.user }));
vi.mock('@/lib/app-shell-services', () => ({ getAppShellServiceFlags: async () => ({ twitchConfigured: false, youtubeConfigured: false }) }));
vi.mock('./home-redirect', () => ({ HomeRedirect: () => null }));

import Home from './page';

beforeEach(() => vi.clearAllMocks());

it('hands the entry redirect only the sections this person may open', async () => {
  mocks.user = { role: 'member', template: 'custom', permissions: { 'dashboard.view': true, 'calendar.view': true, 'movies.view': false } };
  const element = await Home();
  expect(element.props.allowedNavItems).toContain('calendar');
  expect(element.props.allowedNavItems).not.toContain('movies');
  // Not connected on this server, so its page has nothing to open.
  expect(element.props.allowedNavItems).not.toContain('twitch');
});

it('sends a revoked session to sign in', async () => {
  mocks.user = null;
  await expect(Home()).rejects.toThrow('redirect /login');
});
