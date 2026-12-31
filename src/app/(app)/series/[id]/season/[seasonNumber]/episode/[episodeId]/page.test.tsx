// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn() },
  push: vi.fn(),
  denied: '',
  search: '',
}));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: '7', seasonNumber: '4', episodeId: '101' }),
  useSearchParams: () => new URLSearchParams(mocks.search),
  usePathname: () => '/page',
}));
vi.mock('@/components/layout/navigation-provider', () => ({
  useAppRouter: () => ({ push: mocks.push, replace: vi.fn(), back: vi.fn() }),
}));
vi.mock('@/components/permission-provider', () => ({ useCan: (cap: string) => cap !== mocks.denied, useMe: () => null }));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('@/components/jellyfin/use-series-episode-watch', () => ({
  useSeriesEpisodeWatch: () => ({ episodes: {}, jellyfinSeriesId: null }),
}));
vi.mock('@/components/scheduled-alerts/scheduled-alert-dialog', () => ({ ScheduledAlertDialog: () => null }));
import EpisodeDetailPage from './page';

const SERIES = {
  id: 7, title: 'Ted Lasso', seriesType: 'anime', tmdbId: 0, tvdbId: 1,
  seasons: [{ seasonNumber: 4, monitored: true, statistics: { sizeOnDisk: 0 } }],
};
const EPISODES = [
  { id: 101, seriesId: 7, seasonNumber: 4, episodeNumber: 1, title: 'Home', monitored: true, hasFile: false, airDate: '2026-08-05' },
];

let root: Root;
let queryClient: QueryClient;
let commands: Record<string, unknown>[];
let commandResponse: () => Response;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mocks.denied = '';
  mocks.search = 'instance=son-1';
  commands = [];
  commandResponse = () => Response.json({ id: 1 });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      commands.push(JSON.parse(String(init.body)));
      return commandResponse();
    }
    if (url.startsWith('/api/sonarr/7/episodes')) return Response.json(EPISODES);
    if (url.startsWith('/api/sonarr/7')) return Response.json(SERIES);
    if (url.startsWith('/api/activity/history')) return Response.json({ records: [] });
    return Response.json({});
  }));
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root')!);
});
afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
  vi.unstubAllGlobals();
});

const wait = (ms: number) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
async function waitFor(check: () => void, timeout = 3000) {
  for (const start = Date.now(); ; await wait(10)) {
    try {
      check();
      return;
    } catch (error) {
      if (Date.now() - start > timeout) throw error;
    }
  }
}
async function clickButton(text: string) {
  await act(async () => root.render(<QueryClientProvider client={queryClient}><EpisodeDetailPage /></QueryClientProvider>));
  await waitFor(() => expect([...document.querySelectorAll('button')].some((b) => b.textContent === text)).toBe(true));
  const target = [...document.querySelectorAll('button')].find((b) => b.textContent === text)!;
  await act(async () => target.click());
}
const clickAutomatic = () => clickButton('Automatic');

describe('episode page automatic search', () => {
  it('confirms a search Sonarr accepted', async () => {
    await clickAutomatic();
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith('Episode search started'));
    expect(commands).toEqual([{ name: 'EpisodeSearch', episodeIds: [101] }]);
  });

  it('reports a rejected search instead of claiming it started', async () => {
    commandResponse = () => new Response('nope', { status: 500 });
    await clickAutomatic();
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('Search failed'));
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });
});

describe('episode page history', () => {
  it("asks only for the series' own Sonarr when the address names none", async () => {
    mocks.search = '';
    const base = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => (/^\/api\/sonarr\/7(\?|$)/.test(String(url)) ? Response.json({ ...SERIES, instanceId: 'son-2' }) : base(url, init)));
    await act(async () => root.render(<QueryClientProvider client={queryClient}><EpisodeDetailPage /></QueryClientProvider>));
    const asked = () => vi.mocked(fetch).mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith('/api/activity/history'));
    await waitFor(() => expect(asked()).toEqual(['/api/activity/history?episodeId=101&pageSize=50&instanceId=son-2']));
  });
});

describe('episode page menu', () => {
  it.each(['', 'activity.manage'])('offers Automatic Search only to those who can start one (without "%s")', async (denied) => {
    mocks.denied = denied;
    await act(async () => root.render(<QueryClientProvider client={queryClient}><EpisodeDetailPage /></QueryClientProvider>));
    const menu = () => [...document.querySelectorAll<HTMLElement>('button')].find((b) => b.getAttribute('aria-haspopup') === 'menu');
    await waitFor(() => expect(menu()).toBeDefined());
    await act(async () => { menu()!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); menu()!.click(); });
    await waitFor(() => expect(document.querySelector('[role="menuitem"]')).not.toBeNull());
    const items = [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent?.trim());
    expect(items.includes('Automatic Search')).toBe(!denied);
  });
});

describe('episode page interactive search', () => {
  it('opens the interactive search page for the episode', async () => {
    await clickButton('Interactive');
    expect(mocks.push).toHaveBeenCalledWith('/series/7/season/4/episode/101/search?title=Ted+Lasso+-+S04E01+-+Home&instance=son-1');
  });
});

describe('episode page status badge', () => {
  const render = () => act(async () => root.render(<QueryClientProvider client={queryClient}><EpisodeDetailPage /></QueryClientProvider>));

  it('keeps MISSING for a monitored episode that has aired without a file', async () => {
    await render();
    await waitFor(() => expect(document.body.textContent).toContain('MISSING'));
    expect(document.body.textContent).not.toContain('NOT AIRED YET');
  });

  it('says a monitored episode still to air has not aired, rather than missing', async () => {
    const episode = EPISODES[0] as (typeof EPISODES)[number] & { airDateUtc?: string };
    const { airDate } = episode;
    episode.airDate = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    try {
      await render();
      await waitFor(() => expect(document.body.textContent).toContain('NOT AIRED YET'));
      expect(document.body.textContent).not.toContain('MISSING');
    } finally {
      episode.airDate = airDate;
    }
  });
});

describe('episode page file formats', () => {
  const render = () => act(async () => root.render(<QueryClientProvider client={queryClient}><EpisodeDetailPage /></QueryClientProvider>));
  const withFile = (file: Record<string, unknown>) => {
    const episode = EPISODES[0] as Record<string, unknown>;
    const saved = { hasFile: episode.hasFile, episodeFile: episode.episodeFile };
    Object.assign(episode, {
      hasFile: true,
      episodeFile: { id: 9, relativePath: 'Season 4/Ted Lasso - S04E01.mkv', path: '/tv/x.mkv', size: 1024, quality: { quality: { name: 'WEBDL-1080p' } }, ...file },
    });
    return () => Object.assign(episode, saved);
  };

  it('shows the custom formats the file matched next to its score', async () => {
    const restore = withFile({ customFormats: [{ id: 14, name: 'Anime LQ Groups' }, { id: 3, name: 'x265' }], customFormatScore: -10 });
    try {
      await render();
      await waitFor(() => expect(document.body.textContent).toContain('Custom Formats'));
      const row = [...document.querySelectorAll('span')].find((s) => s.textContent === 'Custom Formats')!.parentElement!;
      expect([...row.querySelectorAll('[data-slot="badge"]')].map((b) => b.textContent)).toEqual(['CF -10', 'Anime LQ Groups', 'x265']);
    } finally {
      restore();
    }
  });

  it('leaves the row out when the file matched no format', async () => {
    const restore = withFile({ customFormats: [], customFormatScore: 0 });
    try {
      await render();
      await waitFor(() => expect(document.body.textContent).toContain('WEBDL-1080p'));
      expect(document.body.textContent).not.toContain('Custom Formats');
    } finally {
      restore();
    }
  });
});
