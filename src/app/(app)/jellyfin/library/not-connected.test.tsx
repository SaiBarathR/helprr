// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ kind: 'libraries', skin: 'classic' }));
vi.mock('next/navigation', () => ({
  notFound: () => { throw new Error('not found'); },
  useParams: () => ({ kind: nav.kind }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/jellyfin/library',
}));
vi.mock('@/components/layout/navigation-provider', () => ({ useAppRouter: () => ({ back: vi.fn(), refresh: vi.fn() }) }));
vi.mock('@/components/jellyfin-streaming/watch-top-bar', () => ({ WatchTopBar: () => <nav aria-label="Watch" /> }));
vi.mock('@/components/jellyfin-streaming/playback-provider', () => ({ useJellyfinPlaybackState: () => ({ playItem: vi.fn() }) }));
vi.mock('@/components/settings/jellyfin-connect-form', () => ({ JellyfinConnectForm: () => <button type="button">Connect Jellyfin account</button> }));
vi.mock('@/lib/hooks/use-watch-skin', () => ({ useWatchSkin: () => nav.skin }));
vi.mock('@/components/jellyfin-streaming/upcoming-rails', () => ({ UpcomingRails: () => <p>Coming from Radarr</p> }));
vi.mock('@/components/ui/pull-to-refresh', () => ({ PullToRefresh: () => null }));
vi.mock('@/components/ui/app-link', () => ({ default: ({ children }: { children: ReactNode }) => <a>{children}</a> }));
vi.mock('@/lib/hooks/use-route-view-state', async () => {
  const { useState } = await import('react');
  return { useRouteViewState: <T,>(_name: string, initial: T) => useState(initial) };
});

import BrowsePage from './browse/[kind]/page';
import FavoritesPage from './favorites/page';
import LiveTvPage from './live/page';
import WatchMoviesPage from './movies/page';
import NewPage from './new/page';
import SearchPage from './search/page';

const show = (Page: () => ReactNode, answer: object) => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(answer)));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Page /></QueryClientProvider>);
};
const empty = { items: [], total: 0, startIndex: 0, views: [], channels: [], programs: [], recordings: [], resume: [], nextUp: [], latest: [], spotlight: [], suggestions: [], upcoming: [], favorites: [] };

beforeEach(() => {
  nav.skin = 'classic';
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a member with no Jellyfin account connected', () => {
  it.each([
    ['Favorites', FavoritesPage, ''],
    ['Live TV', LiveTvPage, ''],
    ['Search', SearchPage, ''],
    ['Movies', WatchMoviesPage, ''],
    ['New & Popular', NewPage, ''],
    ['Libraries', BrowsePage, 'libraries'],
    ['Genres', BrowsePage, 'genres'],
  ])('is asked to connect on %s, not told the server has nothing', async (title, Page, kind) => {
    nav.kind = kind;
    show(Page, { ...empty, linked: false });
    expect(await screen.findByRole('button', { name: 'Connect Jellyfin account' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(title);
    expect(document.body.textContent).not.toMatch(/on this Jellyfin server/);
  });
});

it('keeps what Radarr and Sonarr have coming on New & Popular', async () => {
  show(NewPage, { ...empty, linked: false });
  expect(await screen.findByRole('button', { name: 'Connect Jellyfin account' })).toBeTruthy();
  expect(screen.getByText('Coming from Radarr')).toBeTruthy();
});

it('asks to connect under Everyone’s Watching in the cinematic New & Popular', async () => {
  nav.skin = 'cinematic';
  show(NewPage, { ...empty, linked: false });
  await userEvent.click(await screen.findByRole('button', { name: /Everyone.s Watching/ }));
  expect(screen.getByRole('button', { name: 'Connect Jellyfin account' })).toBeTruthy();
});

it('says so when there are no favorites yet', async () => {
  show(FavoritesPage, { ...empty, linked: true });
  await waitFor(() => expect(screen.getByText(/No favorites yet/)).toBeTruthy());
});
