// @vitest-environment jsdom

import type { ReactNode } from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEERR_MEDIA_STATUS, type EnrichedSeerrRequest, type SeerrMediaInfo } from '@/types/seerr';

const mocks = vi.hoisted(() => ({
  me: null as { role: string; tmdbConfigured: boolean; seerrConfigured?: boolean; capabilities: Record<string, boolean> } | null,
  results: [] as unknown[],
  total: null as number | null,
  pendingApproval: false,
  sheet: vi.fn(),
}));

vi.mock('@/components/permission-provider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/permission-provider')>()),
  useMe: () => mocks.me,
  useCan: () => mocks.me?.role === 'admin',
}));
vi.mock('@/lib/widgets/use-widget-data', () => ({
  useWidgetData: () => ({
    data: { pageInfo: { page: 1, pages: 1, pageSize: 50, results: mocks.total ?? mocks.results.length }, results: mocks.results },
    loading: false,
    error: null,
    refresh: vi.fn(),
  }),
}));
vi.mock('@/lib/widgets/use-element-size', () => ({ useElementSize: () => ({ ref: { current: null }, height: 800 }) }));
vi.mock('@/lib/widgets/use-list-fetch-size', () => ({ useListFetchSize: () => ({ visibleCount: 10 }) }));
vi.mock('@/lib/hooks/use-external-urls', () => ({ useExternalUrls: () => ({}) }));
vi.mock('@/components/layout/badge-provider', () => ({ useBadgeActions: () => ({ adjustBadge: vi.fn() }) }));
vi.mock('@/components/seerr/pending-approval-section', async () => {
  const { useEffect } = await import('react');
  return {
    PendingApprovalSection: ({ onCountChange }: { onCountChange?: (count: number) => void }) => {
      useEffect(() => onCountChange?.(mocks.pendingApproval ? 1 : 0), [onCountChange]);
      return mocks.pendingApproval ? <section>Pending approval: Family movie</section> : null;
    },
  };
});
vi.mock('@/components/seerr/seerr-request-modal', () => ({ SeerrRequestModal: (props: unknown) => { mocks.sheet(props); return null; } }));
vi.mock('@/components/ui/app-link', () => ({ default: ({ children, ...props }: { children: ReactNode }) => <a {...props}>{children}</a> }));
vi.mock('@/components/media/fade-in-image', () => ({ FadeInImage: () => null }));

import { RequestsListWidget } from './requests-list-widget';
import { useSearchPalette } from '@/components/search/search-store';

function request(overrides: Partial<EnrichedSeerrRequest> & Pick<EnrichedSeerrRequest, 'id' | 'type'>, title: string, helprr: EnrichedSeerrRequest['enriched']['helprr'] = null) {
  return {
    status: 1,
    createdAt: '2026-10-20T00:00:00.000Z',
    requestedBy: { id: 1, displayName: 'Family' },
    media: { tmdbId: 1000 + overrides.id, status: 2 },
    ...overrides,
    enriched: { title, year: 2026, posterUrl: null, helprr },
  } as EnrichedSeerrRequest;
}

// Opens the row's ⋯ menu (always on screen, unlike the long-press menu, which
// needs two actions) and reads where its Open in Helprr goes.
async function openHrefs(title: string) {
  const user = userEvent.setup();
  const row = screen.getByText(title).closest('div.border') as HTMLElement;
  await user.click(within(row).getByRole('button', { name: `Actions for ${title}` }));
  const menu = await screen.findByRole('menu');
  const hrefs = within(menu).queryAllByRole('menuitem', { name: 'Open in Helprr' }).map((item) => item.getAttribute('href'));
  await user.keyboard('{Escape}');
  return hrefs;
}

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
beforeEach(() => {
  mocks.me = { role: 'admin', tmdbConfigured: true, capabilities: {} };
  mocks.pendingApproval = false;
  mocks.total = null;
  mocks.results = [
    request({ id: 1, type: 'movie' }, 'Whalefall'),
    request({ id: 2, type: 'tv' }, 'Pending Show'),
    request({ id: 3, type: 'movie' }, 'Tenzing', { type: 'movie', id: 42, instanceId: 'radarr-1' }),
    request({ id: 4, type: 'tv' }, 'Library Show', { type: 'series', id: 7, instanceId: 'sonarr-1' }),
    request({ id: 5, type: 'movie', media: undefined }, 'No Media'),
  ];
});
afterEach(cleanup);

describe('RequestsListWidget empty results', () => {
  it.each([false, true])('says "other" beside Helprr approvals, without naming Seerr (unbounded=%s)', (unbounded) => {
    mocks.results = [];
    mocks.pendingApproval = true;
    const { unmount } = render(<RequestsListWidget refreshInterval={0} filter="pending" unbounded={unbounded} />);
    expect(screen.getByText('Pending approval: Family movie')).toBeTruthy();
    expect(screen.getByText('No other pending requests')).toBeTruthy();
    expect(screen.queryByText('No pending requests', { exact: true })).toBeNull();
    unmount();

    render(<RequestsListWidget refreshInterval={0} filter="all" unbounded={unbounded} />);
    expect(screen.getByText('No other requests')).toBeTruthy();
    expect(screen.queryByText(/Seerr/)).toBeNull();
  });

  it.each([false, true])('says "No requests yet" when nothing waits for approval either (unbounded=%s)', (unbounded) => {
    mocks.results = [];
    const { unmount } = render(<RequestsListWidget refreshInterval={0} filter="all" unbounded={unbounded} />);
    expect(screen.getByText('No requests yet')).toBeTruthy();
    unmount();

    render(<RequestsListWidget refreshInterval={0} filter="pending" unbounded={unbounded} />);
    expect(screen.getByText('No pending requests')).toBeTruthy();
    expect(screen.queryByText(/Seerr/)).toBeNull();
  });
});

describe('RequestsListWidget 4K requests', () => {
  it('are marked, and show how far the 4K version is', () => {
    const media = { status: SEERR_MEDIA_STATUS.AVAILABLE, status4k: SEERR_MEDIA_STATUS.PROCESSING } as SeerrMediaInfo;
    mocks.results = [
      request({ id: 8, type: 'movie', is4k: false, status: 2, media }, 'Normal version'),
      request({ id: 9, type: 'movie', is4k: true, status: 2, media }, 'Other version'),
    ];
    render(<RequestsListWidget refreshInterval={0} unbounded />);
    const row = (title: string) => within(screen.getByText(title).closest('div.border') as HTMLElement);
    expect(row('Normal version').queryByText('4K')).toBeNull();
    expect(row('Normal version').getByText('Available')).toBeTruthy();
    expect(row('Other version').getByText('4K')).toBeTruthy();
    expect(row('Other version').queryByText('Available')).toBeNull();
  });
});

describe('RequestsListWidget next page', () => {
  it('asks again for a page that failed only on Retry', async () => {
    mocks.total = 6;
    // The end of the list is always in view, as on a tall screen.
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private callback: (entries: Array<{ isIntersecting: boolean }>) => void) {}
      observe() { setTimeout(() => this.callback([{ isIntersecting: true }]), 1); }
      disconnect() { this.callback = () => {}; }
    });
    const fetchMock = vi.fn(async () => Response.json({ error: 'Seerr is down' }, { status: 502 }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      render(<RequestsListWidget refreshInterval={0} filter="all" unbounded />);
      expect((await screen.findByRole('alert')).textContent).toContain("Couldn't load more requests.");
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Whalefall')).toBeTruthy();

      fetchMock.mockImplementation(async () => Response.json({ pageInfo: { results: 6 }, results: [request({ id: 6, type: 'movie' }, 'Sixth')] }));
      await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
      expect(await screen.findByText('Sixth')).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('RequestsListWidget empty state next step', () => {
  const member = (capabilities: Record<string, boolean>) => ({ role: 'member', tmdbConfigured: true, seerrConfigured: true, capabilities });

  it.each([false, true])('sends someone who can browse Discover there (unbounded=%s)', (unbounded) => {
    mocks.results = [];
    mocks.me = member({ 'requests.create': true, 'discover.view': true });
    render(<RequestsListWidget refreshInterval={0} filter="all" unbounded={unbounded} />);
    expect(screen.getByRole('link', { name: 'Find something to request' }).getAttribute('href')).toBe('/discover');
  });

  it.each([false, true])('opens search for a requester without Discover, never a Discover link (unbounded=%s)', async (unbounded) => {
    mocks.results = [];
    mocks.me = member({ 'requests.create': true, 'movies.view': true });
    useSearchPalette.setState({ open: false });
    render(<RequestsListWidget refreshInterval={0} filter="all" unbounded={unbounded} />);
    expect(screen.queryByRole('link', { name: 'Find something to request' })).toBeNull();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Find something to request' }));
    expect(useSearchPalette.getState().open).toBe(true);
  });

  it("leaves an approver's cleared Pending queue without it, but not a member's", () => {
    mocks.results = [];
    mocks.me = { ...member({}), role: 'admin' };
    const { unmount } = render(<RequestsListWidget refreshInterval={0} filter="pending" unbounded />);
    expect(screen.queryByText('Find something to request')).toBeNull();
    unmount();

    mocks.me = member({ 'requests.create': true, 'discover.view': true });
    render(<RequestsListWidget refreshInterval={0} filter="pending" unbounded />);
    expect(screen.getByRole('link', { name: 'Find something to request' })).toBeTruthy();
  });

  it('offers no next step to someone who cannot request, or has nowhere to find a title', () => {
    mocks.results = [];
    for (const me of [
      member({ 'discover.view': true }),
      member({ 'requests.create': true }),
      { ...member({ 'requests.create': true, 'discover.view': true }), seerrConfigured: false },
      { ...member({ 'requests.create': true, 'discover.view': true }), tmdbConfigured: false },
    ]) {
      mocks.me = me;
      const { unmount } = render(<RequestsListWidget refreshInterval={0} filter="all" unbounded />);
      expect(screen.getByText('No requests yet')).toBeTruthy();
      expect(screen.queryByText('Find something to request')).toBeNull();
      unmount();
    }
  });
});

describe('RequestsListWidget Open in Helprr', () => {
  it('opens a title that is not in the library on its Discover page', async () => {
    render(<RequestsListWidget refreshInterval={0} unbounded />);
    expect(await openHrefs('Whalefall')).toEqual(['/discover/movie/1001']);
    expect(await openHrefs('Pending Show')).toEqual(['/discover/tv/1002']);
  });

  it('still opens a library title on its library page', async () => {
    render(<RequestsListWidget refreshInterval={0} unbounded />);
    expect(await openHrefs('Tenzing')).toEqual(['/movies/42?instance=radarr-1']);
    expect(await openHrefs('Library Show')).toEqual(['/series/7?instance=sonarr-1']);
  });

  it('offers nothing when the request has no TMDB id', async () => {
    render(<RequestsListWidget refreshInterval={0} unbounded />);
    expect(await openHrefs('No Media')).toEqual([]);
  });

  it('offers no Discover page without a TMDB connection, but still the library page', async () => {
    mocks.me = { role: 'admin', tmdbConfigured: false, capabilities: {} };
    render(<RequestsListWidget refreshInterval={0} unbounded />);
    expect(await openHrefs('Whalefall')).toEqual([]);
    expect(await openHrefs('Tenzing')).toEqual(['/movies/42?instance=radarr-1']);
  });

  it('sends a member to the pages they may open: library, else Discover, else nothing', async () => {
    mocks.me = { role: 'member', tmdbConfigured: true, capabilities: { 'requests.view': true, 'movies.view': true, 'watchlist.view': true } };
    const first = render(<RequestsListWidget refreshInterval={0} unbounded />);
    expect(await openHrefs('Whalefall')).toEqual(['/discover/movie/1001']);
    expect(await openHrefs('Tenzing')).toEqual(['/movies/42?instance=radarr-1']);
    // No series.view: the library series opens on Discover instead.
    expect(await openHrefs('Library Show')).toEqual(['/discover/tv/1004']);
    first.unmount();

    mocks.me = { role: 'member', tmdbConfigured: true, capabilities: { 'requests.view': true } };
    render(<RequestsListWidget refreshInterval={0} unbounded />);
    expect(await openHrefs('Whalefall')).toEqual([]);
    expect(await openHrefs('Tenzing')).toEqual([]);
  });
});

describe('RequestsListWidget approve and edit sheet', () => {
  it('opens with the options of the request’s own server', async () => {
    mocks.me = { role: 'admin', tmdbConfigured: true, capabilities: {} };
    mocks.results = [request({ id: 7, type: 'movie', is4k: true, serverId: 3 }, 'Kept in 4K')];
    render(<RequestsListWidget refreshInterval={0} unbounded />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Approve Kept in 4K' }));
    expect(mocks.sheet).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'approve', requestId: 7, is4k: true, initialServerId: 3 }));
  });
});
