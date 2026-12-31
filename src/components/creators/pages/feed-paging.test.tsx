// @vitest-environment jsdom
import { useState, type ComponentProps } from 'react';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ view: 'list' }));
vi.mock('@/components/permission-provider', () => ({ useMe: () => ({}), hasCapability: () => false }));
vi.mock('@/components/ui/app-link', () => ({ default: (props: ComponentProps<'a'>) => <a {...props} /> }));
vi.mock('@/components/ui/pull-to-refresh', () => ({ PullToRefresh: () => null }));
vi.mock('@/lib/hooks/use-route-view-state', () => ({ useRouteViewState: <T,>(_name: string, initial: T) => useState(initial) }));
vi.mock('@/components/creators/toolbar', () => ({ CreatorToolbar: () => null, ToolbarButton: () => null, toolbarButtonClass: () => '' }));
vi.mock('@/components/creators/use-feed-view', () => ({ useFeedView: () => [mocks.view, vi.fn()] }));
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
import { CreatorFeedPage } from './feed-page';

afterEach(() => vi.unstubAllGlobals());

const video = (id: string) => ({ id, title: `Row ${id}`, creator: { id: 'c1' } });
const group = (id: string) => ({ creator: { id, displayName: `Row ${id}` }, total: 1, newCount: 0, videos: [video(id)] });

it.each(['list', 'grouped'])('shows a row once when something new moved it onto the next page: %s', async (view) => {
  mocks.view = view;
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private callback: (entries: Array<{ isIntersecting: boolean }>) => void) {}
    observe() { queueMicrotask(() => this.callback([{ isIntersecting: true }])); }
    disconnect() {}
  });
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    // One arrived after page 1 was read, so B, its last row, is also the first of page 2.
    const rows = /[?&]page=2/.test(input) ? ['B', 'C'] : ['A', 'B'];
    const paging = { total: 4, videoTotal: 4, page: rows[0] === 'B' ? 2 : 1, pageSize: 2 };
    if (input.includes('expiring') || !input.includes('/feed')) return Response.json({ subscriptions: [], videos: [], total: 0, page: 1, pageSize: 1 });
    return Response.json(input.includes('/groups') ? { groups: rows.map(group), ...paging } : { videos: rows.map(video), ...paging });
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CreatorPlatformProvider platform="youtube"><CreatorFeedPage /></CreatorPlatformProvider>
    </QueryClientProvider>,
  );
  await screen.findByText('Row C');
  expect(screen.getAllByText(/^Row /).map((row) => row.textContent)).toEqual(['Row A', 'Row B', 'Row C']);
});
