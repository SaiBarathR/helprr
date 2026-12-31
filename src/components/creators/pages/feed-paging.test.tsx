// @vitest-environment jsdom
import { useState, type ComponentProps } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ view: 'list' }));
vi.mock('@/components/permission-provider', () => ({ useMe: () => ({}), hasCapability: () => false }));
vi.mock('@/components/ui/app-link', () => ({ default: (props: ComponentProps<'a'>) => <a {...props} /> }));
vi.mock('@/components/ui/pull-to-refresh', () => ({ PullToRefresh: () => null }));
vi.mock('@/components/layout/page-header', () => ({ PageHeader: () => null }));
vi.mock('@/lib/hooks/use-route-view-state', () => ({ useRouteViewState: <T,>(_name: string, initial: T) => useState(initial) }));
vi.mock('@/components/creators/toolbar', () => ({ CreatorToolbar: () => null, ToolbarButton: () => null, toolbarButtonClass: () => '' }));
vi.mock('@/components/creators/use-feed-view', () => ({ useFeedView: () => [mocks.view, vi.fn()], useFeedLayout: () => 'list' }));
vi.mock('@/components/creators/use-video-actions', () => ({ useVideoActions: () => ({ sheet: null }) }));
vi.mock('@/components/creators/use-video-selection', () => ({ useVideoSelection: () => ({ active: false, bar: null, selectionFor: () => undefined, startWith: () => undefined }) }));
vi.mock('@/components/creators/use-seen-on-scroll', () => ({ useSeenOnScroll: () => null, ScrolledVideo: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('@/components/creators/video-card', () => ({ CreatorVideoCard: ({ video }: { video: { title: string } }) => <p>{video.title}</p> }));
vi.mock('@/components/creators/video-list', () => ({
  CreatorVideoSkeleton: () => null,
  CreatorVideoList: ({ videos }: { videos: Array<{ title: string }> }) => videos.map((video, index) => <p key={index}>{video.title}</p>),
}));
vi.mock('@/components/creators/feed-groups', () => ({
  FeedGroupsSkeleton: () => null,
  whileGroupsDownloading: () => false,
  FeedGroups: ({ groups }: { groups: Array<{ creator: { displayName: string } }> }) => groups.map(({ creator }, index) => <p key={index}>{creator.displayName}</p>),
}));

import { CreatorPlatformProvider } from '@/components/creators/platform';
import YoutubePlaylistPage from '@/app/(app)/youtube/playlists/[id]/page';
import { CreatorPage } from './creator-page';
import { CreatorFeedPage } from './feed-page';

afterEach(() => vi.unstubAllGlobals());

const video = (id: string) => ({ id, title: `Row ${id}`, creator: { id: 'c1' } });
const group = (id: string) => ({ creator: { id, displayName: `Row ${id}` }, total: 1, newCount: 0, videos: [video(id)] });

const pageOf = (rows: string[]) => ({ total: 4, videoTotal: 4, page: rows[0] === 'B' ? 2 : 1, pageSize: 2 });
// Already settled, as React marks a resolved promise, so `use` reads it without suspending.
const params = Object.assign(Promise.resolve({ id: 'c1' }), { status: 'fulfilled', value: { id: 'c1' } });

/** One arrived after page 1 was read, so B, its last row, is also the first of page 2. */
async function showsEachRowOnce(platform: 'twitch' | 'youtube', page: React.ReactNode, answer: (input: string, rows: string[]) => unknown, button?: string) {
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private callback: (entries: Array<{ isIntersecting: boolean }>) => void) {}
    observe() { queueMicrotask(() => this.callback([{ isIntersecting: true }])); }
    disconnect() {}
  });
  vi.stubGlobal('fetch', vi.fn(async (input: string) => Response.json(answer(input, /[?&]page=2/.test(input) ? ['B', 'C'] : ['A', 'B']))));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CreatorPlatformProvider platform={platform}>{page}</CreatorPlatformProvider>
    </QueryClientProvider>,
  );
  // The feed pages load the next page on scroll, the other two on a tap.
  if (button) fireEvent.click(await screen.findByRole('button', { name: button }));
  await screen.findByText('Row C');
  expect(screen.getAllByText(/^Row /).map((row) => row.textContent)).toEqual(['Row A', 'Row B', 'Row C']);
}

it.each(['list', 'grouped'])('shows a row once when something new moved it onto the next page: %s', async (view) => {
  mocks.view = view;
  await showsEachRowOnce('youtube', <CreatorFeedPage />, (input, rows) => {
    if (input.includes('expiring') || !input.includes('/feed')) return { subscriptions: [], videos: [], total: 0, page: 1, pageSize: 1 };
    return input.includes('/groups') ? { groups: rows.map(group), ...pageOf(rows) } : { videos: rows.map(video), ...pageOf(rows) };
  });
});

it.each(['twitch', 'youtube'] as const)('shows a video once on a %s channel page too', async (platform) => {
  await showsEachRowOnce(platform, <CreatorPage params={params} />, (input, rows) => (input.includes('/videos?')
    ? { videos: rows.map(video), ...pageOf(rows) }
    : { id: 'c1', login: 'c1', displayName: 'Channel', description: null, subscription: null, isLive: false }), 'Load more');
});

it('shows a video once on a YouTube playlist page too', async () => {
  await showsEachRowOnce('youtube', <YoutubePlaylistPage params={params} />, (input, rows) => (input.includes('/videos?')
    ? { videos: rows.map(video), ...pageOf(rows) }
    : { id: 'c1', externalId: 'PL1', title: 'Playlist', ownerName: null, description: null, itemCount: 4, subscription: null }), 'Load more');
});
