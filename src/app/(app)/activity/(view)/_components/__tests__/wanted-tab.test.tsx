// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  canManage: true,
  search: new URLSearchParams(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
  radarrAnswer: { id: 1 } as unknown,
}));
vi.mock('next/navigation', () => ({ useSearchParams: () => mocks.search, usePathname: () => '/activity' }));
vi.mock('@/components/layout/navigation-provider', () => ({ useAppRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/components/permission-provider', () => ({
  useCan: (cap: string) => cap !== 'activity.manage' || mocks.canManage,
}));
vi.mock('sonner', () => ({ toast: mocks.toast }));

import { WantedTab } from '../wanted-tab';

const YEAR = 365 * 24 * 60 * 60 * 1000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const ahead = (ms: number) => new Date(Date.now() + ms).toISOString();

const RECORDS = [
  { id: 11, source: 'sonarr', mediaType: 'episode', instanceId: 'son-1', seriesId: 5, seasonNumber: 1, episodeNumber: 8, title: 'Ep 8', series: { id: 5, title: 'Classroom' }, airDateUtc: ago(9 * YEAR) },
  { id: 12, source: 'sonarr', mediaType: 'episode', instanceId: 'son-2', seriesId: 6, seasonNumber: 2, episodeNumber: 1, title: 'Ep 1', series: { id: 6, title: 'Other Show' }, airDateUtc: ago(YEAR) },
  { id: 21, source: 'radarr', mediaType: 'movie', instanceId: 'rad-1', title: 'Out Film', year: 2024, isAvailable: true, digitalRelease: ago(2 * YEAR), added: ago(YEAR / 4) },
  // Minimum availability "announced": Radarr says available though it is a year out.
  { id: 22, source: 'radarr', mediaType: 'movie', instanceId: 'rad-1', title: 'Secret Wars', year: 2027, status: 'announced', minimumAvailability: 'announced', isAvailable: true, inCinemas: ahead(YEAR), added: ago(YEAR) },
  // In cinemas, home release still to come: Radarr says unavailable, but it is out.
  { id: 23, source: 'radarr', mediaType: 'movie', instanceId: 'rad-1', title: 'Cinema Film', year: 2026, status: 'inCinemas', minimumAvailability: 'released', isAvailable: false, inCinemas: ago(YEAR / 4), added: ago(YEAR / 2) },
];
const INSTANCES = [
  { id: 'son-1', label: 'main', type: 'SONARR' },
  { id: 'son-2', label: 'anime', type: 'SONARR' },
  { id: 'rad-1', label: 'main', type: 'RADARR' },
  { id: 'jf-1', label: 'jf', type: 'JELLYFIN' },
];

let posts: Array<{ url: string; body: unknown }>;
const defaultFetch = async (url: string, init?: RequestInit) => {
  if (init?.method === 'POST') {
    posts.push({ url, body: JSON.parse(String(init.body)) });
    return Response.json(url.startsWith('/api/radarr/') ? mocks.radarrAnswer : { id: 1 });
  }
  if (url === '/api/instances') return Response.json(INSTANCES);
  if (url.startsWith('/api/activity/wanted?')) return Response.json({ records: RECORDS, totalRecords: 42 });
  return Response.json({});
};
const fetchMock = vi.fn(defaultFetch);

beforeEach(() => {
  mocks.canManage = true;
  posts = [];
  fetchMock.mockClear().mockImplementation(defaultFetch);
  mocks.toast.success.mockClear();
  mocks.toast.error.mockClear();
  mocks.toast.info.mockClear();
  mocks.toast.warning.mockClear();
  mocks.radarrAnswer = { id: 1 };
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

function renderTab(props: Partial<{ type: 'missing' | 'cutoff'; filterBy: string[]; instanceFilter: string; showUnmonitored: boolean }> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <WantedTab type="missing" filterBy={[]} instanceFilter="all" {...props} />
    </QueryClientProvider>,
  );
}

describe('WantedTab', () => {
  it('labels each row\'s date by what it means', async () => {
    renderTab();
    expect(await screen.findByText(/Classroom - S01E08/)).toBeTruthy();
    expect(screen.getByText(/^Aired .*9 years ago$/)).toBeTruthy();
    expect(screen.getByText(/^Digital release .*2 years ago$/)).toBeTruthy();
  });

  it('folds films that are not released yet into their own group on Missing', async () => {
    renderTab();
    await screen.findByText(/Classroom - S01E08/);
    expect(screen.queryByText('Secret Wars (2027)')).toBeNull();
    expect(screen.getByText('Cinema Film (2026)')).toBeTruthy();
    expect(screen.getByText(/^In cinemas 3 months ago$/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Not released yet (1)' }));
    expect(screen.getByText('Secret Wars (2027)')).toBeTruthy();
    expect(screen.getByText(/^In cinemas in /)).toBeTruthy();
  });

  it('keeps every film in the main list on Cutoff Unmet', async () => {
    renderTab({ type: 'cutoff' });
    expect(await screen.findByText('Secret Wars (2027)')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Not released yet/ })).toBeNull();
  });

  it('searches a selection with one command per app and instance', async () => {
    renderTab();
    await screen.findByText(/Classroom - S01E08/);
    await userEvent.click(screen.getByRole('button', { name: 'Select' }));
    await userEvent.click(screen.getByText(/Classroom - S01E08/));
    await userEvent.click(screen.getByText(/Other Show - S02E01/));
    await userEvent.click(screen.getByText('Out Film (2024)'));
    expect(screen.getByText('3 selected')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Search selected' }));
    await waitFor(() => expect(posts).toHaveLength(3));
    expect(posts).toEqual(expect.arrayContaining([
      { url: '/api/sonarr/command?instanceId=son-1', body: { name: 'EpisodeSearch', episodeIds: [11] } },
      { url: '/api/sonarr/command?instanceId=son-2', body: { name: 'EpisodeSearch', episodeIds: [12] } },
      { url: '/api/radarr/command?instanceId=rad-1', body: { name: 'MoviesSearch', movieIds: [21] } },
    ]));
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith('Search started for 3 items'));
  });

  it('searches all only after a confirm that shows the count, on each covered instance', async () => {
    renderTab({ filterBy: ['sonarr'] });
    await screen.findByText(/Classroom - S01E08/);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Search all' }) as HTMLButtonElement).disabled).toBe(false));
    await userEvent.click(screen.getByRole('button', { name: 'Search all' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Search for all 42 missing items?')).toBeTruthy();
    expect(within(dialog).queryByText(/Radarr searches only/)).toBeNull();
    expect(posts).toEqual([]);

    await userEvent.click(within(dialog).getByRole('button', { name: 'Search all' }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts).toEqual([
      { url: '/api/sonarr/command?instanceId=son-1', body: { name: 'MissingEpisodeSearch' } },
      { url: '/api/sonarr/command?instanceId=son-2', body: { name: 'MissingEpisodeSearch' } },
    ]);
  });

  it('says Radarr skips films not released yet when Search all covers Radarr', async () => {
    renderTab();
    await screen.findByText(/Classroom - S01E08/);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Search all' }) as HTMLButtonElement).disabled).toBe(false));
    await userEvent.click(screen.getByRole('button', { name: 'Search all' }));
    expect(within(await screen.findByRole('alertdialog')).getByText(/Radarr searches only the films that are out: those not released yet are skipped/)).toBeTruthy();
  });

  it.each([
    [{ movieCount: 0, queued: 0, notQueued: 0, commands: [], message: 'No released films are missing' }, 'info', 'No released films are missing.'],
    [{ movieCount: 250, queued: 150, notQueued: 100, commands: [] }, 'warning', 'Searching 150 films; 100 could not be queued.'],
  ] as const)('tells what Radarr\'s Search all did (%#)', async (answer, tone, message) => {
    mocks.radarrAnswer = answer;
    renderTab({ filterBy: ['radarr'] });
    await screen.findByText('Out Film (2024)');
    await waitFor(() => expect((screen.getByRole('button', { name: 'Search all' }) as HTMLButtonElement).disabled).toBe(false));
    await userEvent.click(screen.getByRole('button', { name: 'Search all' }));
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Search all' }));

    await waitFor(() => expect(mocks.toast[tone]).toHaveBeenCalledWith(message));
    expect(posts).toEqual([{ url: '/api/radarr/command?instanceId=rad-1', body: { name: 'MissingMoviesSearch' } }]);
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it('drops the selection when the filters change', async () => {
    const view = renderTab();
    await screen.findByText(/Classroom - S01E08/);
    await userEvent.click(screen.getByRole('button', { name: 'Select' }));
    await userEvent.click(screen.getByText(/Classroom - S01E08/));
    expect(screen.getByText('1 selected')).toBeTruthy();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    view.rerender(
      <QueryClientProvider client={client}>
        <WantedTab type="missing" filterBy={['sonarr']} instanceFilter="all" />
      </QueryClientProvider>,
    );
    await screen.findByText(/Classroom - S01E08/);
    expect(screen.queryByText('1 selected')).toBeNull();
  });

  it('searches all cutoff unmet on the one filtered instance', async () => {
    renderTab({ type: 'cutoff', instanceFilter: 'rad-1' });
    await screen.findByText('Out Film (2024)');
    await waitFor(() => expect((screen.getByRole('button', { name: 'Search all' }) as HTMLButtonElement).disabled).toBe(false));
    await userEvent.click(screen.getByRole('button', { name: 'Search all' }));
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Search all' }));
    await waitFor(() => expect(posts).toEqual([
      { url: '/api/radarr/command?instanceId=rad-1', body: { name: 'CutoffUnmetMoviesSearch' } },
    ]));
  });

  it('shows no search or select actions without activity.manage', async () => {
    mocks.canManage = false;
    renderTab();
    await screen.findByText(/Classroom - S01E08/);
    expect(screen.queryByRole('button', { name: 'Select' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Search all' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Search for a release/ })).toBeNull();
    // The instance list is still read, to name each row's instance on its app
    // chip; the page's instance filter loads the same cached list for everyone.
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/command')).length).toBe(0);
  });

  describe('with unmonitored items shown', () => {
    const UNMONITORED = { id: 31, source: 'sonarr', mediaType: 'episode', instanceId: 'son-1', seriesId: 9, seasonNumber: 1, episodeNumber: 2, title: 'Ep 2', series: { id: 9, title: 'Paused Show' }, airDateUtc: ago(YEAR), unmonitored: true };
    beforeEach(() => {
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          posts.push({ url, body: JSON.parse(String(init.body)) });
          return Response.json({ id: 1 });
        }
        if (url === '/api/instances') return Response.json(INSTANCES);
        if (url.startsWith('/api/activity/wanted?')) {
          const shown = new URL(url, 'http://x').searchParams.get('unmonitored') === '1';
          return Response.json(shown
            ? { records: [...RECORDS, UNMONITORED], totalRecords: 43, unmonitoredTotal: 1 }
            : { records: RECORDS, totalRecords: 42 });
        }
        return Response.json({});
      });
    });

    it('asks for them only when shown, and dims their rows', async () => {
      renderTab();
      await screen.findByText(/Classroom - S01E08/);
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('unmonitored'))).toBe(false);
      expect(screen.queryByText(/Paused Show/)).toBeNull();
    });

    it('lists them dimmed after the others, and Search all still counts and searches the monitored ones', async () => {
      renderTab({ filterBy: ['sonarr'], showUnmonitored: true });
      const row = (await screen.findByText(/Paused Show - S01E02/)).closest('.opacity-50');
      expect(row).toBeTruthy();
      expect(within(row as HTMLElement).getByText('Unmonitored')).toBeTruthy();
      expect(screen.getByText(/Classroom - S01E08/).closest('.opacity-50')).toBeNull();
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('unmonitored=1'))).toBe(true);

      await waitFor(() => expect((screen.getByRole('button', { name: 'Search all' }) as HTMLButtonElement).disabled).toBe(false));
      await userEvent.click(screen.getByRole('button', { name: 'Search all' }));
      const dialog = await screen.findByRole('alertdialog');
      expect(within(dialog).getByText('Search for all 42 missing items?')).toBeTruthy();
      expect(within(dialog).getByText(/Unmonitored items are not searched; select them to search them/)).toBeTruthy();
      await userEvent.click(within(dialog).getByRole('button', { name: 'Search all' }));
      await waitFor(() => expect(posts).toHaveLength(2));
      // The whole-list commands, which search monitored items only.
      expect(posts.map((p) => p.body)).toEqual([{ name: 'MissingEpisodeSearch' }, { name: 'MissingEpisodeSearch' }]);
    });

    it('searches an unmonitored item only when it is picked', async () => {
      renderTab({ showUnmonitored: true });
      await userEvent.click(await screen.findByRole('button', { name: 'Select' }));
      await userEvent.click(screen.getByText(/Paused Show - S01E02/));
      await userEvent.click(screen.getByRole('button', { name: 'Search selected' }));
      await waitFor(() => expect(posts).toEqual([
        { url: '/api/sonarr/command?instanceId=son-1', body: { name: 'EpisodeSearch', episodeIds: [31] } },
      ]));
    });

    it('turns Search all off when every listed item is unmonitored', async () => {
      fetchMock.mockImplementation(async (url: string) => {
        if (url === '/api/instances') return Response.json(INSTANCES);
        if (url.startsWith('/api/activity/wanted?')) return Response.json({ records: [UNMONITORED], totalRecords: 1, unmonitoredTotal: 1 });
        return Response.json({});
      });
      renderTab({ showUnmonitored: true });
      await screen.findByText(/Paused Show - S01E02/);
      await new Promise((r) => setTimeout(r, 50));
      expect((screen.getByRole('button', { name: 'Search all' }) as HTMLButtonElement).disabled).toBe(true);
    });
  });
});

it('says that an instance did not answer, also when nothing else is missing', async () => {
  for (const records of [RECORDS, []]) {
    fetchMock.mockImplementation(async (url: string) => (url === '/api/instances'
      ? Response.json(INSTANCES)
      : Response.json({ records, totalRecords: records.length, partial: true })));
    const { unmount } = renderTab();
    expect(await screen.findByText('Some instances could not be reached; their entries are missing.')).toBeTruthy();
    unmount();
  }
});
