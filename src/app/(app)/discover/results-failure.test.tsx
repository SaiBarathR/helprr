// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams('sortBy=popular'), usePathname: () => '/discover' }));
vi.mock('@/components/layout/navigation-provider', () => ({ useAppRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock('@/components/permission-provider', () => ({ useCan: () => false, useMe: () => null, hasCapability: () => false }));
vi.mock('@/components/ui/pull-to-refresh', () => ({ PullToRefresh: () => null }));
vi.mock('./_components/discover-toolbar', () => ({ DiscoverToolbar: () => null }));
vi.mock('./_components/discover-cards', async (importOriginal) => ({
  ...await importOriginal<typeof import('./_components/discover-cards')>(),
  MediaPoster: ({ item }: { item: { title: string } }) => <p>{item.title}</p>,
}));

import { resetRouteViewStateForTests } from '@/lib/hooks/use-route-view-state';
import DiscoverHome from './discover-home';

const pages: string[] = [];
let answer: (page: string) => Response;
const item = (tmdbId: number, title: string) => ({ tmdbId, mediaType: 'movie', title });
const failed = () => Response.json({ error: 'Failed to load discover data' }, { status: 500 });

beforeEach(() => {
  pages.length = 0;
  resetRouteViewStateForTests();
  // The end of the results is always in view, as on a tall screen.
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private callback: (entries: Array<{ isIntersecting: boolean }>) => void) {}
    observe() { queueMicrotask(() => this.callback([{ isIntersecting: true }])); }
    disconnect() {}
  });
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const url = new URL(input, 'http://localhost');
    if (url.pathname === '/api/discover/filters') return Response.json({ genres: [], providers: [], networks: [], regions: [], languages: [], releaseStates: [] });
    if (url.pathname !== '/api/discover' || url.searchParams.get('mode') === 'sections') return Response.json({});
    pages.push(url.searchParams.get('page') ?? '1');
    return answer(pages.at(-1)!);
  }));
});
afterEach(() => vi.unstubAllGlobals());

const renderResults = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><DiscoverHome /></QueryClientProvider>,
);

it('says the results failed, and Retry loads them', async () => {
  answer = failed;
  renderResults();
  expect((await screen.findByRole('alert')).textContent).toContain("Couldn't load the results.");
  expect(screen.queryByText('No matches found')).toBeNull();

  answer = () => Response.json({ items: [item(1, 'Alpha')], page: 1, totalPages: 1 });
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('Alpha')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps the results when the next page fails, and asks for it again only on Retry', async () => {
  answer = (page) => (page === '1' ? Response.json({ items: [item(1, 'Alpha')], page: 1, totalPages: 2 }) : failed());
  renderResults();
  expect((await screen.findByRole('alert')).textContent).toContain("Couldn't load more results.");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(pages).toEqual(['1', '2']);
  expect(screen.getByText('Alpha')).toBeTruthy();

  answer = () => Response.json({ items: [item(2, 'Bravo')], page: 2, totalPages: 2 });
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('Bravo')).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
});
