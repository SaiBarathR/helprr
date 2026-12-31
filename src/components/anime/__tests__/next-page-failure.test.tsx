// @vitest-environment jsdom
import type { ReactElement } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useParams: () => ({ id: '7' }), useSearchParams: () => new URLSearchParams(), usePathname: () => '/anime' }));
vi.mock('@/components/layout/page-header', () => ({ PageHeader: () => null }));
vi.mock('@/components/ui/app-link', () => ({ default: ({ children }: React.ComponentProps<'a'>) => <a>{children}</a> }));
vi.mock('@/components/media/fade-in-image', () => ({ FadeInImage: () => null }));
vi.mock('@/components/permission-provider', () => ({ useCan: () => false }));
vi.mock('@/components/anime/anime-card', () => ({ AnimeCard: ({ item }: { item: { title: string } }) => <p>{item.title}</p> }));

import StudioPage from '@/app/(app)/anime/studio/[id]/page';
import CharacterPage from '@/app/(app)/anime/character/[id]/page';
import StaffPage from '@/app/(app)/anime/staff/[id]/page';
import { AnimeSearchOverlay } from '@/components/anime/anime-search-overlay';
import { RecFeed } from '@/components/recommendations/rec-feed';
import { resetOverlayHistoryForTests } from '@/lib/overlay-history';
import { resetRouteViewStateForTests } from '@/lib/hooks/use-route-view-state';

const node = (id: number, title: string) => ({ id, title, type: 'ANIME', format: 'TV', coverImage: null });
const info = (page: number) => ({ currentPage: page, hasNextPage: page === 1 });
const person = { name: 'Name', nameNative: null, nameAlternative: [], nameSpoiler: [], favourites: 1, yearsActive: [], primaryOccupations: [] };
const tracker = { impression: vi.fn(), event: vi.fn(), flush: vi.fn(async () => {}) };

const lists: Array<[string, ReactElement, (page: number, title: string) => unknown]> = [
  ['studio', <StudioPage key="s" />, (page, title) => ({ name: 'Studio', favourites: 1, media: [node(page, title)], mediaPageInfo: info(page) })],
  ['character', <CharacterPage key="c" />, (page, title) => ({ ...person, media: [{ node: node(page, title), voiceActors: [], characterRole: 'MAIN' }], mediaPageInfo: info(page) })],
  ['staff', <StaffPage key="p" />, (page, title) => {
    const edges = [{ node: node(page, title), staffRole: 'Director' }];
    return { ...person, animeMedia: edges, animePageInfo: info(page), mangaMedia: [], mangaPageInfo: null, voiceActingMedia: [], voiceActingPageInfo: null, edges, pageInfo: info(page) };
  }],
  ['anime search', <AnimeSearchOverlay key="a" />, (page, title) => ({ mode: 'search', items: [node(page, title)], pageInfo: info(page) })],
  ['recommendations feed', <RecFeed key="r" tracker={tracker} />, (page, title) => ({
    items: [{ itemKey: `tmdb:tv:${page}`, mediaType: 'tv', tmdbId: page, title, genres: [], href: '/x' }], nextCursor: page === 1 ? '2' : null,
  })],
];

const pages: number[] = [];
let failing: number[] = [];

beforeEach(() => {
  pages.length = 0;
  resetRouteViewStateForTests();
  resetOverlayHistoryForTests();
  // The end of the list is always in view, as on a tall screen.
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private callback: (entries: Array<{ isIntersecting: boolean }>) => void) {}
    observe() { setTimeout(() => this.callback([{ isIntersecting: true }]), 1); }
    disconnect() { this.callback = () => {}; }
  });
});
afterEach(() => vi.unstubAllGlobals());

async function open(ui: ReactElement, answer: (page: number, title: string) => unknown) {
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const params = new URL(input, 'http://localhost').searchParams;
    const page = Number(params.get('page') ?? params.get('cursor') ?? 1);
    pages.push(page);
    return failing.includes(page)
      ? Response.json({ error: 'AniList is down' }, { status: 500 })
      : Response.json(answer(page, page === 1 ? 'Alpha' : 'Bravo'));
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
  const search = screen.queryByRole('textbox', { name: 'Search anime' });
  if (search) await userEvent.type(search, 'alpha');
}

describe('a next page that fails', () => {
  it.each(lists)('keeps the %s list and is asked for again only on Retry', async (_name, ui, answer) => {
    failing = [2];
    await open(ui, answer);
    expect((await screen.findByRole('alert')).textContent).toContain("Couldn't load more");
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(pages).toEqual([1, 2]);
    expect(screen.getAllByText('Alpha').length).toBeGreaterThan(0);

    failing = [];
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect((await screen.findAllByText('Bravo')).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(pages).toEqual([1, 2, 2]);
  });
});

describe('a first page that fails', () => {
  it.each(lists.slice(3))('says so on the %s list instead of calling it empty', async (_name, ui, answer) => {
    failing = [1];
    await open(ui, answer);
    expect((await screen.findByRole('alert')).textContent).toContain("Couldn't load");

    failing = [];
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect((await screen.findAllByText('Alpha')).length).toBeGreaterThan(0);
  });
});
