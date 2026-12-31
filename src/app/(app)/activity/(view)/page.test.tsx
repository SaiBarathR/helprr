// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { TooltipProvider } from '@/components/ui/tooltip';

const mocks = vi.hoisted(() => ({ search: new URLSearchParams(), push: vi.fn(), phone: false, hidden: [] as string[] }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => mocks.search,
  usePathname: () => '/activity',
}));
vi.mock('@/components/layout/navigation-provider', () => ({ useAppRouter: () => ({ push: mocks.push, back: vi.fn() }) }));
vi.mock('@/components/permission-provider', () => ({ useCan: (cap: string) => !mocks.hidden.includes(cap) }));
vi.mock('@/components/layout/badge-provider', () => ({ useBadgeActions: () => ({ adjustBadge: vi.fn() }) }));
vi.mock('@/lib/client-refresh-settings', () => ({ getRefreshIntervalMs: vi.fn().mockResolvedValue(60_000) }));
// A real (unpersisted) zustand store with just the Activity slice, so the page
// re-renders on writes exactly as it does against the app store.
vi.mock('@/lib/store', async () => {
  const { create } = await import('zustand');
  const useUIStore = create<Record<string, unknown>>((set) => ({
    hasHydrated: true,
    activityTab: 'queue',
    setActivityTab: (activityTab: string) => set({ activityTab }),
    activitySortBy: 'progress',
    setActivitySortBy: (activitySortBy: string) => set({ activitySortBy }),
    activitySortDirection: 'desc',
    setActivitySortDirection: (activitySortDirection: string) => set({ activitySortDirection }),
    activityFilterBy: [],
    setActivityFilterBy: (activityFilterBy: string[]) => set({ activityFilterBy }),
    activityInstanceFilter: 'all',
    setActivityInstanceFilter: (activityInstanceFilter: string) => set({ activityInstanceFilter }),
    activityShowUnmonitored: false,
    setActivityShowUnmonitored: (activityShowUnmonitored: boolean) => set({ activityShowUnmonitored }),
  }));
  return { useUIStore };
});
import { useUIStore } from '@/lib/store';
import { resetPendingImportsForTests, trackManualImport } from '@/lib/manual-import-tracker';
import { classifyQueueIssue } from '@/lib/queue-state';
import { resetRouteViewStateForTests } from '@/lib/hooks/use-route-view-state';
import ActivityPage from './page';

const QUEUE = [
  { id: 1, title: 'Show.S01E01', source: 'sonarr', instanceId: 'son-1', downloadId: 'a', size: 100, sizeleft: 50, status: 'downloading', trackedDownloadState: 'downloading' },
  { id: 2, title: 'Movie.2026', source: 'radarr', instanceId: 'rad-1', downloadId: 'b', size: 100, sizeleft: 50, status: 'downloading', trackedDownloadState: 'downloading' },
];
// A TBA-titled episode Sonarr won't import on its own: it needs a manual import.
const BLOCKED = {
  id: 3, title: 'Show.S01E02', source: 'sonarr', instanceId: 'son-1', downloadId: 'c', size: 100, sizeleft: 0,
  status: 'completed', trackedDownloadState: 'importPending', trackedDownloadStatus: 'warning', seriesId: 9,
  statusMessages: [{ title: 'Show.S01E02.mkv', messages: ['Episode has a TBA title and recently aired'] }],
};
type QueueFixture = { trackedDownloadState?: string; trackedDownloadStatus?: string; [key: string]: unknown };
let queueRecords: QueueFixture[] = QUEUE;
// The Queue tab pages each instance's queue; the Needs import tab asks for the whole queue's stuck imports.
function queueResponse(url: string): Response | null {
  const params = new URL(url, 'http://localhost').searchParams;
  if (!url.startsWith('/api/activity/queue?')) return null;
  if (params.get('view') === 'needs-import') {
    return Response.json({ records: queueRecords.filter((r) => classifyQueueIssue(r.trackedDownloadState, r.trackedDownloadStatus) === 'import') });
  }
  const page = Number(params.get('page')), size = Number(params.get('pageSize'));
  return Response.json({ records: queueRecords.slice((page - 1) * size, page * size), totalRecords: queueRecords.length });
}
const INSTANCES = [
  { id: 'son-1', label: 'main', type: 'SONARR' },
  { id: 'rad-1', label: 'main', type: 'RADARR' },
];

let root: Root;
let queryClient: QueryClient;
const initialStore = useUIStore.getState();

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.phone = false;
  mocks.hidden = [];
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() { return query === '(max-width: 767px)' && mocks.phone; },
    addEventListener() {},
    removeEventListener() {},
  }));
  useUIStore.setState(initialStore, true);
  mocks.search = new URLSearchParams();
  mocks.push.mockClear();
  queueRecords = QUEUE;
  resetPendingImportsForTests();
  // Load more is remembered per route; each test starts from the first page.
  window.sessionStorage.clear();
  resetRouteViewStateForTests();
  window.history.replaceState(null, '', '/activity');
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const queue = queueResponse(url);
    if (queue) return queue;
    if (url === '/api/instances') return Response.json(INSTANCES);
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
  await act(async () => root.render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider><ActivityPage /></TooltipProvider>
    </QueryClientProvider>,
  ));
}
const text = () => document.body.textContent ?? '';
async function waitForElement(find: () => Element | null) {
  let found: Element | null = null;
  await waitFor(() => { found = find(); expect(found).toBeTruthy(); });
  return found as unknown as Element;
}
const filterBar = () => document.querySelector('[aria-label="Active filters"]');
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name);

// A tab with a short label for narrow phones is named by its full label.
const tabName = (tab: Element | null | undefined) => tab?.getAttribute('aria-label') ?? tab?.textContent;

describe('Activity tab view', () => {
  const activeTab = () => tabName(document.querySelector('[role="tab"][aria-selected="true"]'));
  const selectTab = async (name: string) => {
    const tab = [...document.querySelectorAll('[role="tab"]')].find((t) => tabName(t)?.includes(name))!;
    await act(async () => tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })));
  };
  const visit = async (query: string) => {
    mocks.search = new URLSearchParams(query);
    window.history.replaceState(null, '', query ? `/activity?${query}` : '/activity');
    await renderPage();
  };

  it('shows Needs import as Import below 360px, keeping its full name', async () => {
    await visit('');
    const tab = [...document.querySelectorAll('[role="tab"]')].find((t) => tabName(t) === 'Needs import')!;
    const [full, short] = [...tab.querySelectorAll('span')];
    expect([full.textContent, full.className]).toEqual(['Needs import', 'max-[359px]:hidden']);
    expect([short.textContent, short.className]).toEqual(['Import', 'min-[360px]:hidden']);
  });

  it('restores the saved tab and filters when a link returns to plain Activity', async () => {
    useUIStore.setState({ activityTab: 'queue', activityFilterBy: ['radarr'] });
    await visit('tab=failed&source=sonarr');
    expect(activeTab()).toBe('Needs import');
    expect(filterBar()?.textContent).toContain('Sonarr');

    await visit('');
    expect(activeTab()).toBe('Queue');
    expect(filterBar()?.textContent).toContain('Radarr');
    expect(useUIStore.getState().activityTab).toBe('queue');
  });

  it('ignores a saved or linked filter on an app whose library the user may not see', async () => {
    mocks.hidden = ['movies.view'];
    useUIStore.setState({ activityFilterBy: ['radarr'], activityInstanceFilter: 'rad-1' });
    await visit('');
    expect(filterBar()).toBeNull();
    // Only one instance is left to choose from, so the saved pick of the other is dropped.
    await waitFor(() => expect(useUIStore.getState().activityInstanceFilter).toBe('all'));

    await visit('tab=failed&source=radarr');
    const asked = () => vi.mocked(fetch).mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith('/api/activity/history'));
    await waitFor(() => expect(asked().length).toBeGreaterThan(0));
    expect(asked().every((url) => url.includes('source=sonarr'))).toBe(true);
  });

  it('applies an explicit tab on client navigation without changing the saved tab', async () => {
    await visit('');
    expect(activeTab()).toBe('Queue');
    await visit('tab=failed&source=sonarr');
    expect(activeTab()).toBe('Needs import');
    expect(useUIStore.getState().activityTab).toBe('queue');
  });

  it.each(['source=sonarr', 'source=all'])('keeps a tab change temporary in a link view (%s)', async (source) => {
    await visit(`tab=queue&${source}`);
    await selectTab('Needs import');
    expect(activeTab()).toBe('Needs import');
    expect(new URLSearchParams(window.location.search).get('tab')).toBe('failed');
    expect(useUIStore.getState().activityTab).toBe('queue');

    await visit('');
    expect(activeTab()).toBe('Queue');
  });

  it('saves a tab change on a plain visit and resumes it on return', async () => {
    await visit('');
    await selectTab('Needs import');
    expect(activeTab()).toBe('Needs import');
    expect(useUIStore.getState().activityTab).toBe('failed');

    await visit('tab=queue&source=sonarr');
    expect(activeTab()).toBe('Queue');
    await visit('');
    expect(activeTab()).toBe('Needs import');
  });

  it('uses the saved tab when the URL tab is invalid', async () => {
    useUIStore.setState({ activityTab: 'failed' });
    await visit('tab=invalid');
    expect(activeTab()).toBe('Needs import');
    await visit('tab=queue');
    expect(activeTab()).toBe('Queue');
    await visit('tab=invalid');
    expect(activeTab()).toBe('Needs import');
  });

  it('waits for hydration before resuming the saved tab', async () => {
    useUIStore.setState({ hasHydrated: false, activityTab: 'failed' });
    await visit('');
    expect(activeTab()).toBe('Queue');
    await act(async () => useUIStore.setState({ hasHydrated: true }));
    expect(activeTab()).toBe('Needs import');
  });

  it('keeps an in-page tab change through late hydration', async () => {
    useUIStore.setState({ hasHydrated: false, activityTab: 'queue' });
    await visit('source=sonarr');
    await selectTab('Needs import');
    await act(async () => useUIStore.setState({ hasHydrated: true }));
    expect(activeTab()).toBe('Needs import');
    expect(useUIStore.getState().activityTab).toBe('queue');
  });
});

describe('Activity source filter', () => {
  it('shows every source with no filter bar when nothing is filtered', async () => {
    await renderPage();
    await waitFor(() => expect(text()).toContain('2 Tasks'));
    expect(filterBar()).toBeNull();
  });

  it('filters a ?source deep link for that visit without saving it', async () => {
    // Push notifications for a Sonarr grab open /activity?tab=queue&source=sonarr.
    mocks.search = new URLSearchParams('tab=queue&source=sonarr');
    window.history.replaceState(null, '', '/activity?tab=queue&source=sonarr');
    await renderPage();
    await waitFor(() => expect(text()).toContain('1 Task'));
    expect(filterBar()?.textContent).toContain('Sonarr');
    // The saved filter stays "All", so the next normal visit shows everything.
    expect(useUIStore.getState().activityFilterBy).toEqual([]);
  });

  it('clears a deep-link filter from the bar and drops it from the URL', async () => {
    mocks.search = new URLSearchParams('tab=queue&source=sonarr');
    window.history.replaceState(null, '', '/activity?tab=queue&source=sonarr');
    await renderPage();
    await waitFor(() => expect(text()).toContain('1 Task'));
    await act(async () => button('Remove Sonarr filter')!.click());
    await waitFor(() => expect(text()).toContain('2 Tasks'));
    expect(filterBar()).toBeNull();
    expect(window.location.search).toBe('?tab=queue');
  });

  it('falls back to the saved filter when a deep-link filter is dismissed', async () => {
    useUIStore.setState({ activityFilterBy: ['radarr'] });
    mocks.search = new URLSearchParams('tab=queue&source=sonarr');
    window.history.replaceState(null, '', '/activity?tab=queue&source=sonarr');
    await renderPage();
    await waitFor(() => expect(filterBar()?.textContent).toContain('Sonarr'));
    await act(async () => button('Remove Sonarr filter')!.click());
    await waitFor(() => expect(filterBar()?.textContent).toContain('Radarr'));
    expect(text()).toContain('1 Task');
    expect(useUIStore.getState().activityFilterBy).toEqual(['radarr']);
    expect(window.location.search).toBe('?tab=queue');
  });

  it("keeps changes made on a link's view with the link instead of saving them", async () => {
    mocks.search = new URLSearchParams('tab=queue&source=sonarr,radarr');
    window.history.replaceState(null, '', '/activity?tab=queue&source=sonarr,radarr');
    await renderPage();
    await waitFor(() => expect(text()).toContain('2 Tasks'));
    await act(async () => button('Remove Sonarr filter')!.click());
    await waitFor(() => expect(text()).toContain('1 Task'));
    expect(filterBar()?.textContent).toContain('Radarr');
    expect(new URLSearchParams(window.location.search).get('source')).toBe('radarr');
    expect(useUIStore.getState().activityFilterBy).toEqual([]);
  });

  it("tells the scroll restorer a link view's filter change is the same view", async () => {
    mocks.search = new URLSearchParams('tab=queue&source=sonarr,radarr');
    window.history.replaceState(null, '', '/activity?tab=queue&source=sonarr,radarr');
    const starts: unknown[] = [];
    const onStart = (event: Event) => starts.push((event as CustomEvent).detail);
    window.addEventListener('helprr:navigation-start', onStart);
    try {
      await renderPage();
      await waitFor(() => expect(text()).toContain('2 Tasks'));
      await act(async () => button('Remove Sonarr filter')!.click());
      await waitFor(() => expect(text()).toContain('1 Task'));
    } finally {
      window.removeEventListener('helprr:navigation-start', onStart);
    }
    // Sent before the URL changes, for the URL it changes to, keeping the scroll.
    expect(starts).toContainEqual({ kind: 'replace', href: '/activity?tab=queue&source=radarr', preserveScroll: true });
  });

  it('starts a link from every instance rather than the saved one', async () => {
    useUIStore.setState({ activityInstanceFilter: 'son-1' });
    mocks.search = new URLSearchParams('tab=queue&source=radarr');
    window.history.replaceState(null, '', '/activity?tab=queue&source=radarr');
    await renderPage();
    await waitFor(() => expect(text()).toContain('1 Task'));
    expect(filterBar()?.textContent).not.toContain('main');
    expect(useUIStore.getState().activityInstanceFilter).toBe('son-1');
  });

  it("clears a link's filters for the visit without touching the saved ones", async () => {
    useUIStore.setState({ activityFilterBy: ['radarr'], activityInstanceFilter: 'rad-1' });
    mocks.search = new URLSearchParams('tab=queue&source=sonarr,radarr&instance=son-1');
    window.history.replaceState(null, '', '/activity?tab=queue&source=sonarr,radarr&instance=son-1');
    await renderPage();
    await waitFor(() => expect(filterBar()?.textContent).toContain('main (Sonarr)'));
    await act(async () => button('Clear all')!.click());
    await waitFor(() => expect(text()).toContain('2 Tasks'));
    expect(filterBar()).toBeNull();
    expect(new URLSearchParams(window.location.search).get('source')).toBe('all');
    expect(useUIStore.getState().activityFilterBy).toEqual(['radarr']);
    expect(useUIStore.getState().activityInstanceFilter).toBe('rad-1');
  });

  it('keeps a link view change through a tab switch made right after it', async () => {
    mocks.search = new URLSearchParams('tab=queue&source=sonarr,radarr');
    window.history.replaceState(null, '', '/activity?tab=queue&source=sonarr,radarr');
    await renderPage();
    await waitFor(() => expect(text()).toContain('2 Tasks'));
    await act(async () => button('Remove Sonarr filter')!.click());
    // useSearchParams still holds the link as it was opened.
    const failedTab = [...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent?.includes('Needs import'))!;
    await act(async () => failedTab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })));
    const params = new URLSearchParams(window.location.search);
    expect(params.get('tab')).toBe('failed');
    expect(params.get('source')).toBe('radarr');
  });

  it('treats a link instance that no longer exists as every instance', async () => {
    mocks.search = new URLSearchParams('tab=queue&source=sonarr,radarr&instance=gone');
    window.history.replaceState(null, '', '/activity?tab=queue&source=sonarr,radarr&instance=gone');
    await renderPage();
    await waitFor(() => expect(text()).toContain('2 Tasks'));
    expect(filterBar()?.textContent).not.toContain('Instance');
  });

  it('drops a deep-link filter when the page navigates to plain /activity', async () => {
    mocks.search = new URLSearchParams('tab=queue&source=sonarr');
    window.history.replaceState(null, '', '/activity?tab=queue&source=sonarr');
    await renderPage();
    await waitFor(() => expect(text()).toContain('1 Task'));
    // A client navigation (e.g. the nav item) keeps the page mounted and only
    // changes the search params.
    mocks.search = new URLSearchParams();
    window.history.replaceState(null, '', '/activity');
    await renderPage();
    await waitFor(() => expect(text()).toContain('2 Tasks'));
    expect(filterBar()).toBeNull();
  });

  it('flags a saved source and instance filter and clears both at once', async () => {
    useUIStore.setState({ activityFilterBy: ['sonarr'], activityInstanceFilter: 'son-1' });
    await renderPage();
    await waitFor(() => expect(filterBar()?.textContent).toContain('main (Sonarr)'));
    expect(filterBar()?.textContent).toContain('Sonarr');
    expect(document.querySelector('[aria-label="Filter and sort (filters active)"]')).not.toBeNull();
    await act(async () => button('Clear all')!.click());
    await waitFor(() => expect(text()).toContain('2 Tasks'));
    expect(useUIStore.getState().activityFilterBy).toEqual([]);
    expect(useUIStore.getState().activityInstanceFilter).toBe('all');
    expect(filterBar()).toBeNull();
  });
});

describe('Activity Wanted: show unmonitored', () => {
  const wantedUrls = () => (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls
    .map(([url]) => String(url)).filter((url) => url.startsWith('/api/activity/wanted?'));
  const user = () => userEvent.setup({ pointerEventsCheck: 0 });
  const openFilters = async () => {
    await user().click(document.querySelector('[aria-label^="Filter and sort"]')!);
    await waitForElement(() => document.querySelector('[role="menu"]'));
  };
  const unmonitoredItem = () => [...document.querySelectorAll('[role="menuitemcheckbox"]')]
    .find((item) => item.textContent?.trim() === 'Unmonitored');

  it('is offered in the filter menu on Missing, remembered, and asks for the unmonitored list', async () => {
    useUIStore.setState({ activityTab: 'missing' });
    await renderPage();
    await waitFor(() => expect(wantedUrls().length).toBeGreaterThan(0));
    expect(wantedUrls().every((url) => !url.includes('unmonitored'))).toBe(true);

    await openFilters();
    await user().click(unmonitoredItem()!);
    expect(useUIStore.getState().activityShowUnmonitored).toBe(true);
    await waitFor(() => expect(wantedUrls().some((url) => url.includes('unmonitored=1'))).toBe(true));
    await waitFor(() => expect(filterBar()?.textContent).toContain('Unmonitored'));
    expect(document.querySelector('[aria-label="Filter and sort (filters active)"]')).not.toBeNull();
  });

  it('is not offered on the Queue, where the saved choice waits', async () => {
    useUIStore.setState({ activityShowUnmonitored: true });
    await renderPage();
    await waitFor(() => expect(text()).toContain('2 Tasks'));
    expect(filterBar()).toBeNull();
    await openFilters();
    expect(unmonitoredItem()).toBeUndefined();
    expect(useUIStore.getState().activityShowUnmonitored).toBe(true);
  });

  it('is cleared by Clear all on Cutoff', async () => {
    useUIStore.setState({ activityTab: 'cutoff', activityShowUnmonitored: true, activityFilterBy: ['sonarr'] });
    await renderPage();
    await waitFor(() => expect(filterBar()?.textContent).toContain('Unmonitored'));
    await act(async () => button('Clear all')!.click());
    expect(useUIStore.getState().activityShowUnmonitored).toBe(false);
    expect(useUIStore.getState().activityFilterBy).toEqual([]);
  });
});

// jsdom has no layout, so this pins the declarations that let a tall detail
// drawer scroll: the body is the drawer's flexible, scrollable child.
describe('Activity queue detail drawer', () => {
  it('scrolls its body so rows below the fold stay reachable', async () => {
    await renderPage();
    await waitFor(() => expect(text()).toContain('2 Tasks'));
    const row = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Show.S01E01'))!;
    await act(async () => row.click());
    await waitFor(() => expect(text()).toContain('Size Left'));
    const sizeLeft = [...document.querySelectorAll('span, p, div')].find((el) => el.textContent === 'Size Left')!;
    const body = sizeLeft.closest('.overflow-y-auto');
    expect(body?.className).toContain('min-h-0');
    expect(body?.className).toContain('flex-1');
  });
});

// jsdom has no layout, so this pins the declarations: the page scrolls, not a
// box around the list. That box had overflow but no height cap, so a row's 44px
// tap area poking past its bottom (the Load more button) made it a 4px scroller
// of its own, and a swipe that started on it moved only that box.
describe('Activity list scrolling', () => {
  it('leaves scrolling to the page instead of a box around the Cutoff list', async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const queue = fetchMock.getMockImplementation() as (url: string, init?: RequestInit) => Promise<Response>;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/activity/wanted?')) {
        return Response.json({ records: [{ id: 7, title: 'Low Res Film', year: 1999, mediaType: 'movie', source: 'radarr' }], totalRecords: 40 });
      }
      return queue(url, init);
    });
    await renderPage();
    const tab = [...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent?.includes('Cutoff'))!;
    await act(async () => tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })));
    const loadMore = await waitForElement(() => button('Load more') ?? null);
    const scrollers: string[] = [];
    for (let el = loadMore.parentElement; el && el.id !== 'root'; el = el.parentElement) {
      if (/\boverflow-(y-)?(auto|scroll)\b/.test(el.className)) scrollers.push(el.className);
    }
    expect(scrollers).toEqual([]);
  });
});

describe('Activity manual import from the queue', () => {
  it('offers Import on a queue item that needs a manual import', async () => {
    queueRecords = [...QUEUE, BLOCKED];
    await renderPage();
    await waitFor(() => expect(text()).toContain('MANUAL IMPORT'));
    expect(text()).toContain('Episode has a TBA title and recently aired');

    await act(async () => button('Import')!.click());
    const href = mocks.push.mock.calls[0]?.[0] as string;
    expect(href.startsWith('/activity/import?')).toBe(true);
    expect(new URLSearchParams(href.split('?')[1]).get('downloadId')).toBe('c');
  });

  it('lists a download the arr could not match to a series and offers Import for it', async () => {
    // What Sonarr returns for a torrent added by hand into its category: no series, no episode.
    const unmatched = {
      id: 4, title: '[grp] Some Show 3rd Season (BD 1080p)', source: 'sonarr', instanceId: 'son-1', downloadId: 'D', size: 100, sizeleft: 0,
      status: 'completed', trackedDownloadState: 'importBlocked', trackedDownloadStatus: 'warning',
      seriesId: null, episodeId: null, seasonNumber: null, series: null, episode: null, indexer: null,
      statusMessages: [{ title: '[grp] Some Show 3rd Season (BD 1080p)', messages: ['Series title mismatch; automatic import is not possible.'] }],
    };
    queueRecords = [...QUEUE, unmatched];
    await renderPage();
    await waitFor(() => expect(text()).toContain('[grp] Some Show 3rd Season (BD 1080p)'));
    expect(text()).toContain('MANUAL IMPORT');
    expect(text()).toContain('Series title mismatch');

    await act(async () => button('Import')!.click());
    const params = new URLSearchParams((mocks.push.mock.calls[0]?.[0] as string).split('?')[1]);
    expect(params.get('downloadId')).toBe('D');
    expect(params.get('instanceId')).toBe('son-1');
    // No series on the queue record: the import page takes it from the files instead.
    expect(params.has('seriesId')).toBe(false);
  });

  it('does not repeat a download\'s own name in its Needs import reason', async () => {
    const name = '[grp] Some Show 3rd Season (BD 1080p)';
    queueRecords = [{
      id: 4, title: name, source: 'sonarr', instanceId: 'son-1', downloadId: 'D', size: 100, sizeleft: 0,
      status: 'completed', trackedDownloadState: 'importBlocked', trackedDownloadStatus: 'warning', seriesId: null,
      // Sonarr titles a download-level message with the download's name, a file-level one with the file's.
      statusMessages: [
        { title: name, messages: ['Series title mismatch; automatic import is not possible.'] },
        { title: 'Some Show - 01.mkv', messages: ['Not an upgrade'] },
      ],
    }];
    useUIStore.setState({ activityTab: 'failed' });
    await renderPage();
    await waitFor(() => expect(text()).toContain('Series title mismatch'));
    expect(text()).toContain('Some Show - 01.mkv: Not an upgrade');
    expect(text().split(name)).toHaveLength(2);
  });

  it('offers Import for a Lidarr download, on its own instance', async () => {
    queueRecords = [...QUEUE, { ...BLOCKED, source: 'lidarr', instanceId: 'lid-1', title: 'Album.2026' }];
    await renderPage();
    await waitFor(() => expect(text()).toContain('Album.2026'));

    await act(async () => button('Import')!.click());
    const params = new URLSearchParams((mocks.push.mock.calls[0]?.[0] as string).split('?')[1]);
    expect(params.get('source')).toBe('lidarr');
    expect(params.get('instanceId')).toBe('lid-1');
    expect(params.get('downloadId')).toBe('c');
  });

  it('shows an import in progress as importing until the queue drops it', async () => {
    queueRecords = [...QUEUE, BLOCKED];
    let finish: ((value: Response) => void) | null = null;
    const fetchMock = vi.mocked(fetch);
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url, init) => {
      // The import command's status poll: held until the test finishes it.
      if (String(url).startsWith('/api/sonarr/command/5')) return new Promise<Response>((done) => { finish = done; });
      return base(url as string, init);
    });
    await renderPage();
    await waitFor(() => expect(text()).toContain('MANUAL IMPORT'));

    void trackManualImport(queryClient, { service: 'sonarr', instanceId: 'son-1', downloadId: 'c', commandId: 5, title: 'Show.S01E02' });
    await waitFor(() => expect(text()).toContain('IMPORTING'));
    expect(button('Import')).toBeUndefined();

    // pollCommand waits 1.5s before asking for the command's status.
    await waitFor(() => expect(finish).not.toBeNull(), 4000);
    await act(async () => finish!(Response.json({ status: 'completed' })));
    // Until the *arr's refresh lands, its queue still lists the download.
    await act(async () => queryClient.invalidateQueries({ queryKey: ['activity', 'queue'] }));
    expect(text()).toContain('IMPORTING');
    expect(button('Import')).toBeUndefined();

    queueRecords = QUEUE;
    await act(async () => queryClient.invalidateQueries({ queryKey: ['activity', 'queue'] }));
    await waitFor(() => expect(text()).not.toContain('Show.S01E02'));
    expect(text()).toContain('2 Tasks');
  }, 10_000);
});

describe('Activity queue beyond its first page', () => {
  const download = (n: number) => ({ id: 100 + n, title: `Film.${n}`, source: 'radarr', instanceId: 'rad-1', downloadId: `d${n}`, size: 100, sizeleft: 50, status: 'downloading', trackedDownloadState: 'downloading' });

  it('says how much of the queue is loaded and loads more on request', async () => {
    queueRecords = Array.from({ length: 120 }, (_, n) => download(n));
    await renderPage();
    await waitFor(() => expect(text()).toContain('50 of 120 queue items loaded'));

    await act(async () => button('Load more')!.click());
    await waitFor(() => expect(text()).toContain('100 of 120 queue items loaded'));
    await act(async () => button('Load more')!.click());
    await waitFor(() => expect(text()).toContain('120 Tasks'));
    expect(text()).not.toContain('queue items loaded');
    expect(button('Load more')).toBeUndefined();
  });

  it('finds a stuck import on the Needs import tab however far down the queue it is', async () => {
    queueRecords = [...Array.from({ length: 80 }, (_, n) => download(n)), BLOCKED];
    await renderPage();
    await waitFor(() => expect(text()).toContain('50 of 81 queue items loaded'));
    expect(text()).not.toContain('Show.S01E02');

    const failedTab = [...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent?.includes('Needs import'))!;
    await act(async () => failedTab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })));
    await waitFor(() => expect(text()).toContain('Episode has a TBA title and recently aired'));
  });
});

describe('Activity: wanted tabs, sorting and refresh', () => {
  const fetchMock = () => globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
  const posts = () => fetchMock().mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST');
  const selectTab = async (name: string) => {
    const tab = [...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent?.includes(name))!;
    await act(async () => tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })));
  };

  it('lists a missing film and starts a search for it on its own instance', async () => {
    const queue = fetchMock().getMockImplementation() as (url: string, init?: RequestInit) => Promise<Response>;
    fetchMock().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/activity/wanted?')) {
        expect(new URL(url, 'http://localhost').searchParams.get('type')).toBe('missing');
        return Response.json({ records: [{ id: 42, title: 'Lost Film', year: 2001, mediaType: 'movie', source: 'radarr', instanceId: 'rad-1' }], totalRecords: 1 });
      }
      return queue(url, init);
    });
    await renderPage();
    await selectTab('Missing');
    await waitFor(() => expect(text()).toContain('Lost Film (2001)'));

    await act(async () => (document.querySelector('button[aria-label^="Search for a release"]') as HTMLButtonElement).click());

    await waitFor(() => expect(posts()).toHaveLength(1));
    const [url, init] = posts()[0];
    expect(url).toBe('/api/radarr/command?instanceId=rad-1');
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({ name: 'MoviesSearch', movieIds: [42] });
  });

  it('sorts the queue by a chosen key, and reverses it with the direction control at the top of the sort section', async () => {
    queueRecords = [
      { ...QUEUE[0], title: 'Small.Show.S01E01', size: 100 },
      { ...QUEUE[1], title: 'Big.Movie.2026', size: 900 },
    ];
    await renderPage();
    await waitFor(() => expect(text()).toContain('2 Tasks'));
    const trigger = document.querySelector('[aria-label^="Filter and sort"]') as HTMLButtonElement;
    await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    const sizeItem = () => [...document.querySelectorAll('[role="menuitemcheckbox"]')].find((item) => item.textContent?.trim() === 'Size') as HTMLElement;
    await waitFor(() => expect(sizeItem()).toBeTruthy());
    const order = () => ['Small.Show', 'Big.Movie'].sort((a, b) => text().indexOf(a) - text().indexOf(b));

    await act(async () => sizeItem().click());
    expect(useUIStore.getState().activitySortBy).toBe('size');
    const first = useUIStore.getState().activitySortDirection;
    await waitFor(() => expect(order()).toEqual(first === 'desc' ? ['Big.Movie', 'Small.Show'] : ['Small.Show', 'Big.Movie']));

    // Choosing the key again keeps the direction; the segmented control reverses it.
    await act(async () => sizeItem().click());
    expect(useUIStore.getState().activitySortDirection).toBe(first);
    const reverse = [...document.querySelectorAll('[role="group"][aria-label="Sort direction"] [role="menuitemradio"]')]
      .find((item) => item.textContent?.trim() === (first === 'desc' ? 'Ascending' : 'Descending')) as HTMLElement;
    await act(async () => reverse.click());
    expect(useUIStore.getState().activitySortDirection).toBe(first === 'desc' ? 'asc' : 'desc');
    await waitFor(() => expect(order()).toEqual(first === 'desc' ? ['Small.Show', 'Big.Movie'] : ['Big.Movie', 'Small.Show']));
  });

  it('asks every Sonarr and Radarr instance to refresh its downloads', async () => {
    await renderPage();
    await waitFor(() => expect(text()).toContain('2 Tasks'));
    await waitFor(() => expect(fetchMock().mock.calls.some(([url]) => url === '/api/instances')).toBe(true));
    await wait(20);

    await act(async () => button('Refresh')!.click());

    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts().map(([url]) => url).sort()).toEqual(['/api/radarr/command?instanceId=rad-1', '/api/sonarr/command?instanceId=son-1']);
    for (const [, init] of posts()) expect(JSON.parse((init as RequestInit).body as string)).toEqual({ name: 'RefreshMonitoredDownloads' });
  });

  it('points an empty queue at recent history', async () => {
    queueRecords = [];
    await renderPage();
    await waitFor(() => expect(text()).toContain('No items in queue'));
    const link = [...document.querySelectorAll('a')].find((a) => a.textContent === 'See recent history');
    expect(link?.getAttribute('href')).toBe('/activity/history');
  });
});

describe('Activity toolbar', () => {
  it('keeps the page title for screen readers, then the section tabs, then named actions', async () => {
    await renderPage();
    const title = document.querySelector('h1')!;
    expect(title.textContent).toBe('Activity');
    expect(title.className).toContain('sr-only');

    const toolbar = document.querySelector('.page-toolbar')!;
    const tablist = toolbar.querySelector<HTMLElement>('[role="tablist"]')!;
    expect(tablist.dataset.variant).toBe('segmented');
    const actions = [...toolbar.querySelectorAll('button:not([role="tab"])')];
    // Phones get a ⋯ menu; from md up History and Blocklist show their words
    // (no tooltips on touch) and the icon-only ones are labelled.
    expect(actions.map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim())).toEqual(['Filter and sort', 'More actions', 'History', 'Blocklist', 'Refresh']);
    expect(actions.filter((b) => !b.getAttribute('aria-label')).map((b) => b.textContent?.trim())).toEqual(['History', 'Blocklist']);
    for (const action of actions) {
      expect(tablist.compareDocumentPosition(action) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('opens the ⋯ menu as a phone sheet, like the filter, and closes it on an action', async () => {
    HTMLElement.prototype.setPointerCapture ??= () => {};
    HTMLElement.prototype.releasePointerCapture ??= () => {};
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    mocks.phone = true;
    window.history.replaceState(null, '', '/activity');
    await renderPage();
    const user = userEvent.setup();
    await user.click(button('More actions')!);
    const sheet = await waitForElement(() => document.querySelector('[role="dialog"]'));
    expect(sheet.textContent).toContain('More actions');
    const history = [...sheet.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'History')!;
    await user.click(history);
    expect(mocks.push).toHaveBeenLastCalledWith('/activity/history');
    await waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  });

  it('keeps History, Blocklist and Refresh one tap behind the phone ⋯ menu', async () => {
    window.history.replaceState(null, '', '/activity');
    await renderPage();
    const user = userEvent.setup();
    const menuItem = async (name: string) => {
      await user.click(button('More actions')!);
      return [...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent?.trim() === name) as HTMLElement;
    };

    await user.click(await menuItem('History'));
    expect(mocks.push).toHaveBeenLastCalledWith('/activity/history');
    await user.click(await menuItem('Blocklist'));
    expect(mocks.push).toHaveBeenLastCalledWith('/activity/blocklist');
    await user.click(await menuItem('Refresh'));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url, init]) =>
      String(url).startsWith('/api/sonarr/command') && String(init?.body).includes('RefreshMonitoredDownloads'))).toBe(true));
    // The last test: a spinner still running when the file ends fails the whole run.
    await waitFor(() => expect((button('Refresh') as HTMLButtonElement).disabled).toBe(false));
  });
});
