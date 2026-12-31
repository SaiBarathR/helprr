// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DiscoverItem, DiscoverSection } from '@/types';
import { SectionRow } from '../discover-cards';

vi.mock('@/components/permission-provider', () => ({ useCan: () => false, useMe: () => null, hasCapability: () => false }));
vi.mock('@/components/seerr/requested-media-provider', () => ({ useRequestedMedia: () => ({ isRequested: () => false, markRequested: vi.fn() }) }));
vi.mock('@/components/layout/navigation-provider', () => ({ useAppRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

const handlers = { onOpenItem: vi.fn(), onSeeAll: vi.fn(), onPickGenre: vi.fn(), onPickProvider: vi.fn() };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('SectionRow', () => {
  it('renders nothing for a rail whose source failed and came back empty', () => {
    const section: DiscoverSection = { key: 'trending_movies', title: 'Trending Movies', type: 'media', items: [] };
    const { container } = render(<SectionRow section={section} {...handlers} />);
    expect(container.innerHTML).toBe('');
    expect(screen.queryByText('See all')).toBeNull();
  });

  it('keeps its heading when it has items', () => {
    const section: DiscoverSection = { key: 'genres', title: 'Genres', type: 'genre', items: [{ id: 28, name: 'Action', type: 'movie' }] as DiscoverSection['items'] };
    render(<SectionRow section={section} {...handlers} />);
    expect(screen.getByRole('heading', { name: 'Genres' })).toBeTruthy();
    expect(screen.getByText('Action')).toBeTruthy();
  });

  it('mounts no poster until the rail nears the screen, then only those close to it', () => {
    let near: (entries: Array<{ isIntersecting: boolean }>) => void = () => {};
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: typeof near) { near = callback; }
      observe() {}
      disconnect() {}
    });
    // A phone 390 px wide, posters 110 px with a 10 px gap.
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(390);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(110);
    vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) {
      return Array.from(this.parentElement?.children ?? []).indexOf(this) * 120;
    });
    const items = Array.from({ length: 20 }, (_, i) => ({ id: `movie-${i}`, tmdbId: i + 1, mediaType: 'movie', title: `Film ${i}`, year: 2026, rating: 7, posterPath: null })) as unknown as DiscoverItem[];
    const { container } = render(<SectionRow section={{ key: 'popular', title: 'Popular', type: 'media', items }} {...handlers} />);

    // Every place is kept, so the rail scrolls and restores as if it were full.
    expect(container.querySelectorAll('[data-rail-slot]')).toHaveLength(20);
    expect(screen.queryByText('Film 0')).toBeNull();

    act(() => near([{ isIntersecting: true }]));
    expect(screen.getByText('Film 0')).toBeTruthy();
    expect(screen.queryByText('Film 19')).toBeNull();

    act(() => near([{ isIntersecting: false }]));
    expect(screen.queryByText('Film 0')).toBeNull();
  });
});
