// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  caps: new Set<string>(),
  push: vi.fn(),
  replace: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: '7', seasonNumber: '4' }),
  useSearchParams: () => new URLSearchParams('instance=son-1'),
  usePathname: () => '/page',
}));
// The real goBackOr, which goes Back only when this tab has an earlier in-app page.
vi.mock('@/components/layout/navigation-provider', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/components/layout/navigation-provider')>(),
  useAppRouter: () => ({ push: mocks.push, replace: mocks.replace, back: vi.fn() }),
}));
vi.mock('@/components/permission-provider', () => ({ useCan: (cap: string) => mocks.caps.has(cap), useMe: () => null }));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('@/components/jellyfin/use-series-episode-watch', () => ({ useSeriesEpisodeWatch: () => ({ episodes: {} }) }));
vi.mock('@/components/scheduled-alerts/scheduled-alert-dialog', () => ({ ScheduledAlertDialog: () => null }));
import SeasonDetailPage from './page';

const SERIES = {
  id: 7, title: 'Ted Lasso', seriesType: 'anime', tmdbId: 0, tvdbId: 1,
  seasons: [{ seasonNumber: 4, monitored: true, statistics: { sizeOnDisk: 0 } }],
};
const EPISODES = [
  { id: 101, seriesId: 7, seasonNumber: 4, episodeNumber: 1, title: 'Home', monitored: true, hasFile: false, airDate: '2026-08-05' },
  { id: 102, seriesId: 7, seasonNumber: 4, episodeNumber: 2, title: 'Curiouser and Curiouser!', monitored: true, hasFile: false, airDate: '2026-08-12' },
];

let root: Root;
let queryClient: QueryClient;
let commands: { url: string; body: Record<string, unknown> }[];
let commandResponse: () => Response;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mocks.caps = new Set(['activity.manage', 'series.editMonitoring']);
  commands = [];
  commandResponse = () => Response.json({ id: 1 });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      commands.push({ url, body: JSON.parse(String(init.body)) });
      return commandResponse();
    }
    if (url.startsWith('/api/sonarr/7/episodes')) return Response.json(EPISODES);
    if (url.startsWith('/api/sonarr/7')) return Response.json(SERIES);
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
async function renderPage() {
  await act(async () => root.render(<QueryClientProvider client={queryClient}><SeasonDetailPage /></QueryClientProvider>));
  await waitFor(() => expect(document.body.textContent).toContain('Curiouser and Curiouser!'));
}
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === name);

describe('season page episode search buttons', () => {
  it('starts an automatic search for just that episode without opening it', async () => {
    await renderPage();
    await act(async () => button('Automatic search: Curiouser and Curiouser!')!.click());
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith('Episode 2 search started'));
    expect(commands).toEqual([{
      url: '/api/sonarr/command?instanceId=son-1',
      body: { name: 'EpisodeSearch', episodeIds: [102] },
    }]);
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('keeps the row controls outside the episode link', async () => {
    await renderPage();
    const link = document.querySelector('a[href="/series/7/season/4/episode/102?instance=son-1"]');
    expect(link).not.toBeNull();
    // Buttons inside a link are invalid HTML and leak into the link's accessible name.
    expect(link!.querySelector('button')).toBeNull();
    expect(button('Automatic search: Curiouser and Curiouser!')!.closest('a')).toBeNull();
    expect(button('Interactive search: Curiouser and Curiouser!')!.closest('a')).toBeNull();
  });

  // jsdom has no hit testing, so this pins the declarations that keep the rest of the
  // button line on the link's stretched ::after: only the buttons are positioned above
  // it, and a disabled Automatic still takes its own taps instead of passing them through.
  it('lets taps beside the search buttons reach the episode link', async () => {
    await renderPage();
    const automatic = button('Automatic search: Home')!;
    const interactive = button('Interactive search: Home')!;
    expect(automatic.parentElement!.className.split(/\s+/)).not.toContain('relative');
    expect(automatic.className.split(/\s+/)).toContain('relative');
    expect(interactive.className.split(/\s+/)).toContain('relative');
    expect(automatic.className.split(/\s+/)).toContain('disabled:pointer-events-auto');
    expect(automatic.className.split(/\s+/)).not.toContain('disabled:pointer-events-none');
  });

  it('opens the episode quick-actions menu from the row link', async () => {
    await renderPage();
    const link = document.querySelector<HTMLAnchorElement>('a[href="/series/7/season/4/episode/102?instance=son-1"]')!;
    await act(async () => {
      link.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
    });
    await waitFor(() => expect(document.body.textContent).toContain('Open episode'));
  });

  it('names the episode on each monitor toggle', async () => {
    await renderPage();
    expect(button('Unmonitor episode: Home')).toBeDefined();
    expect(button('Unmonitor episode: Curiouser and Curiouser!')).toBeDefined();
  });

  it('disables Automatic while that episode search is in flight', async () => {
    let release!: () => void;
    commandResponse = () => Response.json({ id: 1 });
    const pending = new Promise<void>((done) => { release = done; });
    const fetchMock = vi.mocked(fetch);
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url, init) => {
      if (init?.method === 'POST') await pending;
      return base(url, init);
    });
    await renderPage();
    const automatic = button('Automatic search: Home')!;
    await act(async () => automatic.click());
    await waitFor(() => expect(automatic.disabled).toBe(true));
    await act(async () => release());
    await waitFor(() => expect(automatic.disabled).toBe(false));
    expect(commands).toHaveLength(1);
  });

  it('reports a rejected search instead of claiming it started', async () => {
    commandResponse = () => new Response('nope', { status: 500 });
    await renderPage();
    await act(async () => button('Automatic search: Home')!.click());
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('Episode 1 search failed'));
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it('opens the interactive search page for that episode', async () => {
    await renderPage();
    await act(async () => button('Interactive search: Home')!.click());
    expect(mocks.push).toHaveBeenCalledWith('/series/7/season/4/episode/101/search?title=Ted+Lasso+-+Season+4+-+Home&instance=son-1');
  });

  it('opens the interactive search page for the whole season', async () => {
    await renderPage();
    const seasonInteractive = [...document.querySelectorAll('button')]
      .find((b) => !b.hasAttribute('aria-label') && b.textContent === 'Interactive')!;
    await act(async () => seasonInteractive.click());
    expect(mocks.push).toHaveBeenCalledWith('/series/7/season/4/search?title=Ted+Lasso+-+Season+4&instance=son-1');
  });

  it('reports a rejected season search instead of claiming it started', async () => {
    commandResponse = () => new Response('nope', { status: 500 });
    await renderPage();
    const seasonSearch = [...document.querySelectorAll('button')]
      .find((b) => !b.hasAttribute('aria-label') && b.textContent === 'Automatic')!;
    await act(async () => seasonSearch.click());
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('Search failed'));
    expect(commands[0].body).toEqual({ name: 'SeasonSearch', seriesId: 7, seasonNumber: 4 });
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it('does not say the season is unmonitored when Sonarr refused that half', async () => {
    mocks.caps = new Set(['series.editMonitoring', 'series.delete']);
    const base = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (init?.method !== 'PUT') return base(url, init);
      return String(url).startsWith('/api/sonarr/7') ? new Response('{}', { status: 502 }) : Response.json({});
    });
    await renderPage();
    const byText = (text: string) => [...document.querySelectorAll<HTMLElement>('button, [role="menuitem"]')].find((b) => b.textContent?.trim() === text);
    const facts = [...document.querySelectorAll('span')].find((span) => span.textContent === '|')!.parentElement!;
    await act(async () => { facts.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 })); });
    await waitFor(() => expect(byText('Unmonitor Season…')).toBeDefined());
    await act(async () => byText('Unmonitor Season…')!.click());
    await waitFor(() => expect(byText('Unmonitor Season')).toBeDefined());
    await act(async () => byText('Unmonitor Season')!.click());
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('Its episodes are unmonitored, but the season still is not. Try again.'));
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it('goes to the series after unmonitoring a season opened from a link', async () => {
    mocks.caps = new Set(['series.delete']);
    await renderPage();
    const byText = (text: string) => [...document.querySelectorAll<HTMLElement>('button, [role="menuitem"]')].find((b) => b.textContent?.trim() === text);
    await act(async () => { const menu = button('More actions')!; menu.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); menu.click(); });
    await waitFor(() => expect(byText('Unmonitor Season')).toBeDefined());
    await act(async () => byText('Unmonitor Season')!.click());
    await waitFor(() => expect([...document.querySelectorAll('button')].some((b) => b.textContent === 'Unmonitor Season')).toBe(true));
    await act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Unmonitor Season')!.click());
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith('/series/7?instance=son-1'));
  });

  it('hides the buttons from users who cannot manage downloads', async () => {
    mocks.caps = new Set(['series.editMonitoring']);
    await renderPage();
    expect(button('Automatic search: Home')).toBeUndefined();
    expect(button('Interactive search: Home')).toBeUndefined();
  });

  it.each([
    [['activity.manage'], ['Refresh', 'Automatic Search']],
    [['scheduledAlerts.edit'], ['Schedule alert…']],
    [['series.editMonitoring'], null],
  ])('puts only what a user with %j can do in the menu', async (caps, expected) => {
    mocks.caps = new Set(caps);
    await renderPage();
    const menu = button('More actions');
    expect(!!menu).toBe(!!expected);
    if (!menu) return;
    await act(async () => { menu.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); menu.click(); });
    await waitFor(() => expect(document.querySelector('[role="menuitem"]')).not.toBeNull());
    expect([...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent?.trim())).toEqual(expected);
  });
});

describe('season page finale label', () => {
  async function finales(episodes: object[], series: object = {}) {
    const base = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).startsWith('/api/sonarr/7/episodes')) return Response.json(episodes);
      if (String(url).startsWith('/api/sonarr/7')) return Response.json({ ...SERIES, ...series });
      return base(url, init);
    });
    await renderPage();
    return [...document.querySelectorAll('span')].filter((el) => /^(Midseason )?Finale$/.test(el.textContent ?? '')).map((el) => el.textContent);
  }

  it('calls the last known episode of a running season no finale', async () => {
    expect(await finales(EPISODES, { status: 'continuing' })).toEqual([]);
  });

  it('labels it once the season is over', async () => {
    expect(await finales(EPISODES, { status: 'ended' })).toEqual(['Finale']);
  });

  it("follows Sonarr's own mark over the last episode", async () => {
    const marked = [{ ...EPISODES[0], finaleType: 'season' }, EPISODES[1]];
    expect(await finales(marked, { status: 'ended' })).toEqual(['Finale']);
    expect(document.querySelector('a[href*="/episode/101"]')!.closest('div')!.parentElement!.textContent).toContain('Finale');
  });

  it('names a midseason finale as one', async () => {
    expect(await finales([{ ...EPISODES[0], finaleType: 'midseason' }, EPISODES[1]], { status: 'continuing' })).toEqual(['Midseason Finale']);
  });
});
