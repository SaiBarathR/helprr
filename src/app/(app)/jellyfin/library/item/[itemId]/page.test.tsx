// @vitest-environment jsdom
// The watched and favourite buttons on a title's page: they used to be offered
// to someone the server refuses, and a failed press said nothing.
import { Suspense } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ canMark: true, status: 200, toast: { success: vi.fn(), error: vi.fn() } }));
const none = vi.hoisted(() => () => null);
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(), usePathname: () => '/' }));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('@/components/permission-provider', () => ({
  useCan: (cap: string) => cap !== 'jellyfin.watchedState' || mocks.canMark,
  useMe: () => null,
}));
vi.mock('@/lib/hooks/use-catalog-detail', () => ({
  useCatalogDetail: () => ({
    isPending: false, isError: false, refetch: vi.fn(),
    data: { linked: true, item: { Id: 'abc', Name: 'Dune', Type: 'Movie', UserData: { Played: false, IsFavorite: false } } },
  }),
}));
vi.mock('@/components/jellyfin-streaming/playback-provider', () => ({ useJellyfinPlaybackState: () => ({ playItem: vi.fn(), addToQueue: vi.fn(), status: 'idle' }) }));
vi.mock('@/lib/hooks/use-watch-skin', () => ({ useWatchSkin: () => 'classic' }));
vi.mock('@/lib/hooks/use-compact-viewport', () => ({ useCompactViewport: () => false }));
vi.mock('@/components/jellyfin-streaming/cinematic/use-preview-item', () => ({ usePreviewSource: () => ({ itemId: 'abc' }) }));
vi.mock('@/components/jellyfin-streaming/cinematic/preview-backdrop', () => ({ PreviewBackdrop: none }));
vi.mock('@/components/jellyfin-streaming/watch-top-bar', () => ({ WatchTopBar: none }));
vi.mock('@/components/recommendations/rate-control', () => ({ RateControl: none, RatingIcon: none }));
vi.mock('@/components/jellyfin-streaming/catalog-elsewhere', () => ({ CatalogElsewhere: none }));
vi.mock('@/components/jellyfin-streaming/catalog-ratings-strip', () => ({ CatalogRatingsStrip: none }));
vi.mock('@/components/jellyfin-streaming/catalog-trailer-rail', () => ({ CatalogTrailerRail: none }));
vi.mock('@/components/jellyfin-streaming/catalog-rail', () => ({ CatalogRail: none }));
vi.mock('@/components/jellyfin-streaming/media-rail', () => ({ MediaRail: none }));

import ItemPage from './page';

let client: QueryClient;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.canMark = true;
  mocks.status = 200;
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({}, { status: mocks.status })));
});
afterEach(() => vi.unstubAllGlobals());

async function renderPage() {
  await act(async () => {
    render(
      <QueryClientProvider client={client}>
        <Suspense><ItemPage params={Promise.resolve({ itemId: 'abc' })} /></Suspense>
      </QueryClientProvider>,
    );
  });
  await screen.findByRole('button', { name: 'Add to queue' });
}

describe('marking a title on its page', () => {
  it('is not offered to someone who may not mark titles', async () => {
    mocks.canMark = false;
    await renderPage();
    expect(screen.queryByRole('button', { name: 'Mark watched' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add to favorites' })).toBeNull();
  });

  it.each(['Mark watched', 'Add to favorites'])('says so when "%s" fails', async (name) => {
    mocks.status = 502;
    await renderPage();
    await userEvent.click(screen.getByRole('button', { name }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledOnce());
  });

  it('fills the heart before Jellyfin has answered', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    await renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Add to favorites' }));
    expect(screen.getByRole('button', { name: 'Remove from favorites' })).toBeTruthy();
  });

  it.each([
    ['keeps it when Jellyfin takes it', 200, 'Mark unwatched'],
    ['goes back when Jellyfin refuses', 502, 'Mark watched'],
  ])('shows the watched mark before Jellyfin has answered, and %s', async (_name, status, after) => {
    let answer: (response: Response) => void = () => {};
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; })));
    await renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Mark watched' }));
    await userEvent.click(screen.getByRole('button', { name: 'Mark unwatched' }));
    expect(fetch).toHaveBeenCalledOnce();
    await act(async () => answer(Response.json({}, { status })));
    expect(screen.getByRole('button', { name: after })).toBeTruthy();
    expect(mocks.toast.error).toHaveBeenCalledTimes(status === 200 ? 0 : 1);
  });

  it('refreshes the watched marks on the other pages', async () => {
    client.setQueryData(['jellyfin', 'watch-status', 'map'], { keys: {}, items: [] });
    await renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Mark watched' }));
    await waitFor(() => expect(client.getQueryState(['jellyfin', 'watch-status', 'map'])?.isInvalidated).toBe(true));
    expect(mocks.toast.error).not.toHaveBeenCalled();
  });
});
