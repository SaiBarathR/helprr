// @vitest-environment jsdom
import { useState, type ComponentProps } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/permission-provider', () => ({ useMe: () => ({}), hasCapability: () => false }));
vi.mock('@/components/ui/app-link', () => ({ default: (props: ComponentProps<'a'>) => <a {...props} /> }));
vi.mock('@/components/ui/pull-to-refresh', () => ({ PullToRefresh: () => null }));
vi.mock('@/lib/hooks/use-route-view-state', () => ({ useRouteViewState: <T,>(_name: string, initial: T) => useState(initial) }));
vi.mock('@/components/creators/toolbar', () => ({ CreatorToolbar: () => null, ToolbarButton: () => null, toolbarButtonClass: () => '' }));
vi.mock('@/components/creators/use-feed-view', () => ({ useFeedView: () => ['list', vi.fn()] }));
vi.mock('@/components/creators/use-video-actions', () => ({ useVideoActions: () => ({ sheet: null }) }));
vi.mock('@/components/creators/use-video-selection', () => ({ useVideoSelection: () => ({ active: false, bar: null, selectionFor: () => undefined, startWith: () => undefined }) }));
vi.mock('@/components/creators/use-seen-on-scroll', () => ({ useSeenOnScroll: () => null, ScrolledVideo: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('@/components/creators/video-card', () => ({ CreatorVideoCard: ({ video }: { video: { title: string } }) => <p>{video.title}</p> }));
vi.mock('@/components/creators/video-list', () => ({
  CreatorVideoSkeleton: () => <p>Loading the feed</p>,
  CreatorVideoList: ({ videos, renderVideo }: { videos: { id: string }[]; renderVideo: (video: unknown) => React.ReactNode }) => videos.map((video) => <div key={video.id}>{renderVideo(video)}</div>),
}));

import { CreatorPlatformProvider } from '@/components/creators/platform';
import { CreatorFeedPage } from './feed-page';

let secondPage: () => Response;
const secondPageRequests = () => vi.mocked(fetch).mock.calls.filter(([url]) => /[?&]page=2/.test(String(url))).length;

beforeEach(() => {
  // The end of the list is always in view, as on a phone whose next page failed.
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private callback: (entries: Array<{ isIntersecting: boolean }>) => void) {}
    observe() { queueMicrotask(() => this.callback([{ isIntersecting: true }])); }
    disconnect() {}
  });
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    if (/[?&]page=2/.test(input)) return secondPage();
    if (/\/feed\?/.test(input) && /[?&]page=1/.test(input) && !input.includes('expiring')) {
      return Response.json({ videos: [{ id: 'v1', title: 'First video', creator: { id: 'c1' } }], total: 2, page: 1, pageSize: 1 });
    }
    return Response.json({ subscriptions: [], videos: [], total: 0, page: 1, pageSize: 1 });
  }));
});
afterEach(() => {
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
});

let client: QueryClient;
async function renderFeed() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    render(
      <QueryClientProvider client={client}>
        <CreatorPlatformProvider platform="youtube"><CreatorFeedPage /></CreatorPlatformProvider>
      </QueryClientProvider>,
    );
  });
}

it('keeps the feed when the next page fails, asks once, and loads it on a tap', async () => {
  secondPage = () => new Response('{}', { status: 502 });
  await renderFeed();
  const retry = await screen.findByRole('button', { name: 'Try again' });
  expect(screen.getByText('First video')).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toBe("Couldn't load more videos.");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });
  expect(secondPageRequests()).toBe(1);

  secondPage = () => Response.json({ videos: [{ id: 'v2', title: 'Second video', creator: { id: 'c1' } }], total: 2, page: 2, pageSize: 1 });
  await userEvent.click(retry);
  await waitFor(() => expect(screen.getByText('Second video')).toBeTruthy());
  expect(screen.queryByRole('alert')).toBeNull();
});

it('lets a refresh finish before it asks for the next page again', async () => {
  secondPage = () => new Response('{}', { status: 502 });
  await renderFeed();
  await screen.findByRole('button', { name: 'Try again' });
  const before = vi.mocked(fetch).getMockImplementation()!;
  const refreshed: Response[] = [];
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    init?.signal?.throwIfAborted();
    const response = await before(input, init);
    if (/[?&]page=1/.test(String(input)) && /\/feed\?/.test(String(input)) && !String(input).includes('expiring')) refreshed.push(response);
    return response;
  });
  await act(async () => { await client.invalidateQueries({ queryKey: ['youtube', 'feed'] }); });
  expect(refreshed).toHaveLength(1);
});

it('says why the next page waits when the connection is gone', async () => {
  secondPage = () => { onlineManager.setOnline(false); return new Response('{}', { status: 502 }); };
  await renderFeed();
  await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  expect(screen.getByText('First video')).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toBe("You're offline");
});

it('says it is offline rather than that there is nothing to see', async () => {
  onlineManager.setOnline(false);
  await renderFeed();
  expect(screen.getByRole('alert').textContent).toContain("You're offline");
});
