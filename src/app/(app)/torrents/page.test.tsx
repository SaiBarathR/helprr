// @vitest-environment jsdom
// Characterization tests for the torrents page: what it lists and what it sends,
// with real queries over a stubbed fetch. Written before the page is split into
// smaller modules (Workstream 15).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  caps: new Set<string>(),
  me: null as { role: string } | null,
  mobile: true,
  detailTotalSize: 2 * 1024 ** 3,
  push: vi.fn(),
  adjustBadge: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
  sent: [] as Array<{ path: string; body: Record<string, unknown> }>,
  asked: [] as string[],
  categories: {} as Record<string, unknown>,
  summary: (() => new Response('{}')) as (url: URL) => Response | Promise<Response>,
  action: (() => Response.json({ success: true })) as (body: Record<string, unknown>) => Response,
}));
vi.mock('@/components/layout/navigation-provider', () => ({ useAppRouter: () => ({ push: mocks.push, replace: vi.fn(), back: vi.fn() }) }));
vi.mock('@/components/permission-provider', () => ({ useCan: (cap: string) => mocks.caps.has(cap), useMe: () => mocks.me }));
vi.mock('@/components/layout/badge-provider', () => ({ useBadgeActions: () => ({ adjustBadge: mocks.adjustBadge }) }));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('@/lib/client-refresh-settings', () => ({ getRefreshIntervalMs: vi.fn(async () => 60_000) }));
vi.mock('@/hooks/use-is-mobile', () => ({ useIsMobile: () => mocks.mobile }));
vi.mock('@/lib/hooks/use-search-history', () => ({ useSearchHistory: () => ({ recent: [], add: vi.fn(), remove: vi.fn() }) }));
vi.mock('@/components/ui/pull-to-refresh', () => ({ PullToRefresh: () => null }));
vi.mock('@/components/ui/swipe-row', () => ({ SwipeRow: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('@/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipContent: () => null,
}));
vi.mock('@/components/ui/drawer', () => ({
  Drawer: ({ open, children }: { open: boolean; children: React.ReactNode }) => (open ? <div role="dialog">{children}</div> : null),
  DrawerContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DrawerHeader: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DrawerTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  DrawerDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
  DrawerFooter: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DrawerClose: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
// Menus as plain buttons: the trigger's own button, then the items.
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => <div role="menu">{children}</div>,
  DropdownMenuItem: ({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) => <button type="button" role="menuitem" onClick={onClick}>{children}</button>,
  DropdownMenuCheckboxItem: ({ children, checked, onCheckedChange }: { children: React.ReactNode; checked?: boolean; onCheckedChange?: () => void }) => (
    <button type="button" role="menuitemcheckbox" aria-checked={!!checked} onClick={onCheckedChange}>{children}</button>
  ),
  DropdownMenuLabel: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  DropdownMenuSeparator: () => <hr />,
}));
// The sort and filter menus as the dropdown, whatever useIsMobile says above.
vi.mock('@/components/ui/responsive-menu', () => ({
  ResponsiveMenu: ({ trigger, children }: { trigger: React.ReactNode; children: React.ReactNode }) => <div>{trigger}<div role="menu">{children}</div></div>,
  ResponsiveMenuCheckboxItem: ({ children, checked, onCheckedChange }: { children: React.ReactNode; checked: boolean; onCheckedChange: () => void }) => (
    <button type="button" role="menuitemcheckbox" aria-checked={checked} onClick={onCheckedChange}>{children}</button>
  ),
  ResponsiveMenuLabel: ({ children }: { children: React.ReactNode }) => <div role="presentation">{children}</div>,
  ResponsiveMenuSeparator: () => <hr />,
  ResponsiveMenuActionItem: ({ children, onSelect }: { children: React.ReactNode; onSelect: () => void }) => (
    <button type="button" role="menuitem" onClick={onSelect}>{children}</button>
  ),
  ResponsiveMenuSortDirection: ({ value, onChange }: { value: 'asc' | 'desc'; onChange: (dir: 'asc' | 'desc') => void }) => (
    <div role="group" aria-label="Sort direction">
      <button type="button" aria-pressed={value === 'asc'} onClick={() => onChange('asc')}>Ascending</button>
      <button type="button" aria-pressed={value === 'desc'} onClick={() => onChange('desc')}>Descending</button>
    </div>
  ),
}));
type MockAction = { id: string; label: string; onSelect?: () => void };
vi.mock('@/components/ui/quick-context-menu', () => ({
  QuickContextMenu: ({ children, label, groups }: { children: React.ReactNode; label: string; groups?: Array<{ actions: MockAction[] }> }) => (
    <>
      {children}
      <div role="group" aria-label={label}>
        {(groups ?? []).flatMap((group) => group.actions).map((action) => (
          <button key={action.id} type="button" onClick={action.onSelect}>{action.label}</button>
        ))}
      </div>
    </>
  ),
}));
// The table as a plain table: sortable headers and each row's cells, wrapped as the page wraps them.
type MockColumn = { id: string; label: React.ReactNode; sortKey?: string; cell: (row: unknown) => React.ReactNode };
vi.mock('@/components/ui/data-table', () => ({
  DataTable: ({ columns, rows, rowKey, onSort, wrapRow }: {
    columns: MockColumn[]; rows: unknown[]; rowKey: (row: unknown) => string; onSort: (key: string) => void;
    wrapRow: (row: unknown, tr: React.ReactElement) => React.ReactNode;
  }) => (
    <table>
      <thead><tr>{columns.map((column) => <th key={column.id}>{column.sortKey ? <button type="button" onClick={() => onSort(column.sortKey!)}>{column.label}</button> : column.label}</th>)}</tr></thead>
      <tbody>{rows.map((row) => <tbody key={rowKey(row)}>{wrapRow(row, <tr>{columns.map((column) => <td key={column.id}>{column.cell(row)}</td>)}</tr>)}</tbody>)}</tbody>
    </table>
  ),
}));
// A real (unpersisted) zustand store with just the torrents slice.
vi.mock('@/lib/store', async (importActual) => {
  const { DEFAULT_TORRENTS_TABLE_COLUMNS, TORRENTS_TABLE_COLUMNS } = await importActual<typeof import('@/lib/store')>();
  const { create } = await import('zustand');
  const useUIStore = create<Record<string, unknown>>((set) => ({
    hasHydrated: true,
    torrentsFilter: [],
    setTorrentsFilter: (torrentsFilter: string[]) => set({ torrentsFilter }),
    torrentsCategoryFilter: [],
    setTorrentsCategoryFilter: (torrentsCategoryFilter: string[]) => set({ torrentsCategoryFilter }),
    torrentsTagFilter: [],
    setTorrentsTagFilter: (torrentsTagFilter: string[]) => set({ torrentsTagFilter }),
    torrentsTrackerFilter: [],
    setTorrentsTrackerFilter: (torrentsTrackerFilter: string[]) => set({ torrentsTrackerFilter }),
    torrentsSortKey: 'name',
    setTorrentsSortKey: (torrentsSortKey: string) => set({ torrentsSortKey }),
    torrentsSortDir: 'asc',
    setTorrentsSortDir: (torrentsSortDir: string) => set({ torrentsSortDir }),
    torrentsView: 'auto',
    torrentsTableColumns: DEFAULT_TORRENTS_TABLE_COLUMNS,
    setTorrentsTableColumns: (torrentsTableColumns: string[]) => set({ torrentsTableColumns }),
  }));
  return { useUIStore, DEFAULT_TORRENTS_TABLE_COLUMNS, TORRENTS_TABLE_COLUMNS };
});

import { DEFAULT_TORRENTS_TABLE_COLUMNS, useUIStore } from '@/lib/store';
import { resetOverlayHistoryForTests } from '@/lib/overlay-history';
import { resetRouteViewStateForTests } from '@/lib/hooks/use-route-view-state';
import TorrentsPage from './page';
import { getSpeedLimitTargets } from './_components/speed-limit-targets';
import { getOrganizeTargets } from './_components/organize-targets';

const torrent = (hash: string, name: string, extra: Record<string, unknown> = {}) => ({
  hash, name, size: 1024 ** 3, progress: 1, dlspeed: 0, upspeed: 0, num_seeds: 3, num_leechs: 1, state: 'stalledUP', eta: 8640000,
  category: '', tags: '', added_on: 100, completion_on: 200, save_path: '/data', ratio: 1.5, downloaded: 1024 ** 3, uploaded: 512,
  amount_left: 0, priority: 0, time_active: 10, seeding_time: 5, dl_limit: 0, up_limit: 0, availability: -1,
  downloaded_session: 0, uploaded_session: 0, seq_dl: false, f_l_piece_prio: false, auto_tmm: true,
  ...extra,
});
const ALPHA = torrent('aaa', 'Alpha.Movie', { state: 'downloading', progress: 0.5, dlspeed: 1024 * 1024, eta: 120, amount_left: 512 * 1024 ** 2, category: 'radarr', size: 2 * 1024 ** 3 });
const BRAVO = torrent('bbb', 'Bravo.Show', { ratio: 2.5, size: 3 * 1024 ** 3 });
const CHARLIE = torrent('ccc', 'Charlie', { state: 'stoppedDL', progress: 0.2, size: 1024 ** 2 });
const TRANSFER = { dl_info_speed: 2048, up_info_speed: 1024, dl_info_data: 0, up_info_data: 0, connection_status: 'connected' };
const full = (torrents: unknown[], speedLimitsMode = 0) => Response.json({
  cursor: `c${Math.random()}`, reset: true, changed: torrents, removed: [], order: (torrents as Array<{ hash: string }>).map((t) => t.hash),
  transferInfo: TRANSFER, speedLimitsMode,
});

class ResizeObserverStub { observe() {} disconnect() {} unobserve() {} }

beforeEach(() => {
  vi.clearAllMocks();
  mocks.caps = new Set(['torrents.manage', 'torrents.delete', 'torrents.bandwidth', 'torrents.add', 'activity.view']);
  mocks.me = null;
  mocks.mobile = true;
  mocks.detailTotalSize = 2 * 1024 ** 3;
  mocks.sent = [];
  mocks.asked = [];
  mocks.summary = () => full([ALPHA, BRAVO, CHARLIE]);
  mocks.action = () => Response.json({ success: true });
  mocks.categories = { tv: { name: 'tv', savePath: '/data/tv' }, radarr: { name: 'radarr', savePath: '' } };
  window.sessionStorage.clear();
  resetRouteViewStateForTests();
  resetOverlayHistoryForTests();
  useUIStore.setState({ torrentsFilter: [], torrentsCategoryFilter: [], torrentsTagFilter: [], torrentsTrackerFilter: [], torrentsSortKey: 'name', torrentsSortDir: 'asc', torrentsView: 'auto', torrentsTableColumns: [...DEFAULT_TORRENTS_TABLE_COLUMNS] });
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(String(input), 'http://helprr.test');
    const method = init?.method ?? 'GET';
    if (method === 'GET') mocks.asked.push(`${url.pathname}${url.search}`);
    else mocks.sent.push({ path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : {} });
    if (url.pathname === '/api/qbittorrent/summary') return mocks.summary(url);
    if (url.pathname === '/api/qbittorrent' && method === 'POST') return mocks.action(JSON.parse(String(init!.body)));
    if (url.pathname === '/api/qbittorrent/categories') return Response.json(mocks.categories);
    if (url.pathname === '/api/qbittorrent/transfer/limits') return Response.json({ success: true });
    if (url.pathname === '/api/qbittorrent/aaa/details') {
      return Response.json({
        properties: { total_size: mocks.detailTotalSize, total_downloaded: 1024 ** 3, total_uploaded: 0, share_ratio: 0.25, dl_speed: 1024 * 1024, up_speed: 0, dl_limit: 0, up_limit: 0,
          addition_date: 0, completion_date: 0, seeding_time: 0, time_elapsed: 3700, seeds: 4, seeds_total: 9, peers: 2, peers_total: 5, nb_connections: 6, total_wasted: 0, save_path: '/data/movies' },
        files: Array.from({ length: 6 }, (_, index) => ({ index, name: `Alpha.Movie/part${index + 1}.mkv`, size: 1024 ** 2, progress: 0.5 })),
        trackers: [
          { url: '** [DHT] **', status: 2, tier: -1, num_seeds: 0, num_leeches: 0, msg: '' },
          { url: 'http://tracker.example/announce', status: 2, tier: 0, num_seeds: 4, num_leeches: 2, msg: '' },
          { url: 'udp://tracker.example:1337/announce', status: 4, tier: 1, num_seeds: -1, num_leeches: -1, msg: 'Connection timed out' },
        ],
        magnet: 'magnet:?xt=urn:btih:aaa&dn=Alpha.Movie',
      });
    }
    return Response.json({});
  }));
});
// Unmount first: a poll that lands after the test would otherwise render the
// page again once its globals (ResizeObserver, fetch) are gone.
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const user = userEvent.setup();
  render(<QueryClientProvider client={client}><TorrentsPage /></QueryClientProvider>);
  return { user, client };
}
const names = () => screen.queryAllByRole('button', { name: /^(Alpha\.Movie|Bravo\.Show|Charlie)$/ }).map((button) => button.textContent);
const actionsFor = (name: string) => within(screen.getAllByRole('group', { name: `Actions for ${name}` })[0]);
const posted = () => mocks.sent.filter((sent) => sent.path === '/api/qbittorrent').map((sent) => sent.body);

describe('torrents page (characterization)', () => {
  it.each(['metaDL', 'forcedMetaDL', 'stoppedDL'].flatMap((state) => [true, false].map((mobile) => ({ state, mobile }))))(
    'shows unknown size for $state (mobile: $mobile)', async ({ state, mobile }) => {
      mocks.mobile = mobile;
      mocks.summary = () => full([torrent('aaa', 'Alpha.Movie', { state, size: 0, total_size: -1, amount_left: 0, progress: 0 })]);
      renderPage();
      const name = await screen.findByRole('button', { name: 'Alpha.Movie' });
      if (mobile) {
        const row = within(name.closest('.px-3')! as HTMLElement);
        expect(row.getByText('—')).toBeTruthy();
        expect(row.getByText('Rem: —')).toBeTruthy();
        expect(row.queryByText('0 B')).toBeNull();
      } else {
        expect(within(name.closest('tr')!).getAllByRole('cell')[4].textContent).toBe('—');
      }
    },
  );

  it.each([true, false])('preserves known zero and selected-file sizes (mobile: %s)', async (mobile) => {
    mocks.mobile = mobile;
    mocks.summary = () => full([
      torrent('aaa', 'Alpha.Movie', { size: 0, total_size: 0 }),
      torrent('bbb', 'Bravo.Show', { size: 1024, total_size: 2048 }),
    ]);
    renderPage();
    const alpha = await screen.findByRole('button', { name: 'Alpha.Movie' });
    const bravo = screen.getByRole('button', { name: 'Bravo.Show' });
    if (mobile) {
      expect(within(alpha.closest('.px-3')! as HTMLElement).getByText('0 B')).toBeTruthy();
      expect(within(bravo.closest('.px-3')! as HTMLElement).getByText('1 KB')).toBeTruthy();
    } else {
      expect(within(alpha.closest('tr')!).getAllByRole('cell')[4].textContent).toBe('0 B');
      expect(within(bravo.closest('tr')!).getAllByRole('cell')[4].textContent).toBe('1 KB');
    }
  });

  it.each(['metaDL', 'forcedMetaDL', 'stoppedDL'])('shows unknown Remaining in the drawer for %s', async (state) => {
    mocks.detailTotalSize = -1;
    mocks.summary = () => full([torrent('aaa', 'Alpha.Movie', { state, size: 0, total_size: -1, amount_left: 0, progress: 0 })]);
    const { user } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Alpha.Movie' }));
    const drawer = within(screen.getByRole('dialog'));
    await waitFor(() => expect(drawer.getByText('Total Size').nextElementSibling?.textContent).toBe('—'));
    expect(drawer.getByText('Remaining').nextElementSibling?.textContent).toBe('—');
    expect(drawer.getByText('Downloaded').nextElementSibling?.textContent).toBe('1 GB');
  });

  it('uses detail metadata availability when total_size is absent from the list', async () => {
    mocks.detailTotalSize = -1;
    mocks.summary = () => full([torrent('aaa', 'Alpha.Movie', { size: 0, amount_left: 0, progress: 0 })]);
    const { user } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Alpha.Movie' }));
    const drawer = within(screen.getByRole('dialog'));
    await waitFor(() => expect(drawer.getByText('Remaining').nextElementSibling?.textContent).toBe('—'));
  });

  it.each([1280, 820])('publishes the actual toolbar height for table view at width %i', async (width) => {
    mocks.mobile = width < 1024;
    useUIStore.setState({ torrentsView: 'table' });
    let height = 144;
    let notifyResize = () => {};
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: () => void) {}
      observe(element: Element) {
        if (element.classList.contains('page-toolbar')) notifyResize = this.callback;
      }
      disconnect() {}
      unobserve() {}
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return { top: 0, width, height: this.classList.contains('page-toolbar') ? height : 0 } as DOMRect;
    });
    renderPage();
    await screen.findByRole('table');
    const toolbar = document.querySelector<HTMLElement>('.page-toolbar')!;
    expect(toolbar.parentElement?.style.getPropertyValue('--page-toolbar-height')).toBe('144px');
    height = 184;
    act(() => notifyResize());
    expect(toolbar.parentElement?.style.getPropertyValue('--page-toolbar-height')).toBe('184px');
  });

  it('lists the torrents with their state, size, progress, speeds and the totals', async () => {
    renderPage();
    await waitFor(() => expect(names()).toEqual(['Alpha.Movie', 'Bravo.Show', 'Charlie']));
    expect(screen.getByText('3 torrents')).toBeTruthy();
    const alpha = screen.getByRole('button', { name: 'Alpha.Movie' }).closest('.px-3')! as HTMLElement;
    for (const text of ['Downloading', '2 GB', 'radarr', '50.0%', 'ETA: 2m 0s', 'Seeds: 3', 'Peers: 1', 'Ratio: 1.50', 'Rem: 512 MB']) {
      expect(within(alpha).getByText((_, node) => node?.textContent === text || node?.textContent?.trim() === text)).toBeTruthy();
    }
    expect(within(alpha).getByText(/1 MB\/s/)).toBeTruthy();
    expect(screen.getAllByText('Seeding').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Stopped').length).toBeGreaterThan(0);
    expect(screen.getByText('2 KB/s')).toBeTruthy();
    expect(screen.getByText('1 KB/s')).toBeTruthy();
    expect(mocks.asked[0]).toBe('/api/qbittorrent/summary?view=delta');
  });

  it('keeps the page title for screen readers and names every icon in its toolbar', async () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Torrents' }).className).toContain('sr-only');
    const toolbar = document.querySelector<HTMLElement>('.page-toolbar')!;
    const icons = [...toolbar.querySelectorAll('button')].filter((b) => !b.textContent?.trim());
    expect(icons.length).toBeGreaterThan(0);
    for (const icon of icons) expect(icon.getAttribute('aria-label')).toBeTruthy();
  });

  it('filters by state and by search, and says so when nothing matches', async () => {
    const { user } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Downloading' }));
    await waitFor(() => expect(names()).toEqual(['Alpha.Movie']));
    expect(mocks.asked.some((path) => path === '/api/qbittorrent/summary?filter=downloading&view=delta')).toBe(true);
    expect(screen.getByRole('button', { name: /^Filter: Downloading/ })).toBeTruthy();

    await user.type(screen.getByPlaceholderText('Search torrents…'), 'zzz');
    expect(await screen.findByText('No torrents match your search and filters.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Clear search & filters' }));
    await waitFor(() => expect(names()).toHaveLength(3));
    expect(useUIStore.getState().torrentsFilter).toEqual([]);
  });

  it('filters by category, tag and tracker, names each pick, and keeps it in the store', async () => {
    mocks.summary = () => full([
      { ...ALPHA, tags: 'hevc, private', tracker_host: 'tracker.one.invalid' },
      { ...BRAVO, category: 'tv', tags: 'hevc', tracker_host: 'tracker.two.invalid' },
      { ...CHARLIE, tracker_host: '' },
    ]);
    const { user } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    const menu = screen.getAllByRole('menu')[0];
    // Each group lists what the torrents have, "none" first.
    expect(within(menu).getAllByRole('menuitemcheckbox').map((item) => item.textContent)).toEqual(expect.arrayContaining([
      'No category', 'radarr', 'tv', 'No tag', 'hevc', 'private', 'No tracker', 'tracker.one.invalid', 'tracker.two.invalid',
    ]));

    await user.click(within(menu).getByRole('menuitemcheckbox', { name: 'hevc' }));
    await waitFor(() => expect(names()).toEqual(['Alpha.Movie', 'Bravo.Show']));
    await user.click(within(menu).getByRole('menuitemcheckbox', { name: 'tracker.two.invalid' }));
    await waitFor(() => expect(names()).toEqual(['Bravo.Show']));
    expect(useUIStore.getState()).toEqual(expect.objectContaining({
      torrentsTagFilter: ['hevc'], torrentsTrackerFilter: ['tracker.two.invalid'], torrentsCategoryFilter: [],
    }));
    const active = screen.getByRole('region', { name: 'Active filters' });
    expect(within(active).getByText('Tag: hevc')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Filter: Tag: hevc, Tracker: tracker\.two\.invalid/ })).toBeTruthy();
    // Category, tag and tracker filter the loaded list; only a status goes to qBittorrent.
    expect(mocks.asked.every((path) => !/tag|tracker|category/.test(path))).toBe(true);

    await user.click(within(active).getByRole('button', { name: 'Remove Tracker: tracker.two.invalid filter' }));
    await waitFor(() => expect(names()).toEqual(['Alpha.Movie', 'Bravo.Show']));
    await user.click(within(menu).getByRole('menuitemcheckbox', { name: 'No category' }));
    expect(await screen.findByText('No torrents match the active filters.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Clear search & filters' }));
    await waitFor(() => expect(names()).toHaveLength(3));
    expect(useUIStore.getState()).toEqual(expect.objectContaining({
      torrentsTagFilter: [], torrentsTrackerFilter: [], torrentsCategoryFilter: [],
    }));
  });

  it('offers the stalled, errored, checking, moving, inactive and running filters', async () => {
    mocks.summary = () => full([ALPHA, { ...BRAVO, state: 'missingFiles' }, { ...CHARLIE, state: 'stalledDL' }]);
    const { user } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    for (const label of ['Running', 'Inactive', 'Checking', 'Moving']) {
      expect(screen.getByRole('menuitemcheckbox', { name: label })).toBeTruthy();
    }
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Errored' }));
    await waitFor(() => expect(names()).toEqual(['Bravo.Show']));
    expect(mocks.asked).toContain('/api/qbittorrent/summary?filter=errored&view=delta');
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Stalled' }));
    await waitFor(() => expect(names()).toEqual(['Bravo.Show', 'Charlie']));
  });

  it('sorts from the menu: a new key takes its natural direction, and the direction control reverses it', async () => {
    const { user } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Size' }));
    await waitFor(() => expect(names()).toEqual(['Bravo.Show', 'Alpha.Movie', 'Charlie']));
    expect(useUIStore.getState()).toEqual(expect.objectContaining({ torrentsSortKey: 'size', torrentsSortDir: 'desc' }));
    // Picking the active key again keeps its direction.
    await user.click(screen.getByRole('menuitemcheckbox', { name: /^Size/ }));
    expect(useUIStore.getState().torrentsSortDir).toBe('desc');
    const direction = screen.getByRole('group', { name: 'Sort direction' });
    expect(within(direction).getByRole('button', { name: 'Descending' }).getAttribute('aria-pressed')).toBe('true');
    await user.click(within(direction).getByRole('button', { name: 'Ascending' }));
    await waitFor(() => expect(names()).toEqual(['Charlie', 'Alpha.Movie', 'Bravo.Show']));
  });

  it('starts a torrent at once, and holds that against a poll that still reports it stopped', async () => {
    const { user, client } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    await user.click(actionsFor('Charlie').getByRole('button', { name: 'Start' }));
    expect(posted()).toEqual([{ hash: 'ccc', action: 'start' }]);
    const charlie = () => screen.getByRole('button', { name: 'Charlie' }).closest('.px-3')! as HTMLElement;
    await waitFor(() => expect(within(charlie()).getByText('Downloading')).toBeTruthy());
    expect(mocks.toast.success).toHaveBeenCalledWith('Started');

    await act(() => client.refetchQueries({ queryKey: ['torrents'] }));
    expect(within(charlie()).getByText('Downloading')).toBeTruthy();
  });

  it('puts the row back when qBittorrent refuses the action', async () => {
    mocks.action = () => Response.json({ error: 'qBittorrent said no' }, { status: 500 });
    const { user } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    await user.click(actionsFor('Charlie').getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('qBittorrent said no'));
    expect(within(screen.getByRole('button', { name: 'Charlie' }).closest('.px-3')! as HTMLElement).getByText('Stopped')).toBeTruthy();
  });

  it('selects torrents and acts on them together', async () => {
    const { user } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    await user.click(screen.getByRole('checkbox', { name: 'Select Alpha.Movie' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Bravo.Show' }));
    const bulk = screen.getByText('2').parentElement!;
    await user.click(within(bulk).getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(posted()).toEqual([{ hash: 'aaa|bbb', action: 'stop' }]));
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith('Stopped 2 torrents'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull());

    await user.click(screen.getByRole('checkbox', { name: 'Select all' }));
    expect(screen.getByText('3')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Speed & Share Limits' }));
    expect(mocks.push).toHaveBeenCalledWith('/torrents/speed-limits');
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
  });

  it('clears the selection on the first Back and leaves the page on the next', async () => {
    window.history.pushState({ __NA: true }, '', '/dashboard');
    window.history.pushState({ __NA: true }, '', '/torrents');
    const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)); });
    const back = async () => {
      act(() => window.history.back());
      await settle();
    };
    const { user } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    await user.click(screen.getByRole('checkbox', { name: 'Select Alpha.Movie' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Bravo.Show' }));
    await settle();
    await back();
    expect(window.location.pathname).toBe('/torrents');
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();

    // Unticking the last one by hand leaves nothing for Back to clear.
    await user.click(screen.getByRole('checkbox', { name: 'Select Alpha.Movie' }));
    await settle();
    await user.click(screen.getByRole('checkbox', { name: 'Select Alpha.Movie' }));
    await settle();
    await back();
    expect(window.location.pathname).toBe('/dashboard');
  });

  it('says before a delete how many of the selected torrents the search hides', async () => {
    const { user } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    await user.click(screen.getByRole('checkbox', { name: 'Select Alpha.Movie' }));
    await user.type(screen.getByPlaceholderText('Search torrents…'), 'bravo');
    await waitFor(() => expect(names()).toEqual(['Bravo.Show']));
    // One selected and one listed, but not the same one.
    const all = screen.getByRole('checkbox', { name: 'Select all' }) as HTMLInputElement;
    expect(all.checked).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.getByRole('dialog').textContent).toContain("The list doesn't show what you selected: it is hidden by the search or a filter.");
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));

    // Select all adds the listed ones to the selection, and takes only those out again.
    await user.click(all);
    expect(all.checked).toBe(true);
    expect(screen.getByText('2')).toBeTruthy();
    await user.click(screen.getAllByRole('button', { name: 'Delete' })[0]);
    expect(screen.getByRole('dialog').textContent).toContain("Your selection includes 1 the list doesn't show");
    await user.click(all);
    expect(screen.getByText('1')).toBeTruthy();
  });

  it('rechecks, reannounces and sets the category of the selection at once', async () => {
    const { user } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    const select = async () => {
      await user.click(screen.getByRole('checkbox', { name: 'Select Alpha.Movie' }));
      await user.click(screen.getByRole('checkbox', { name: 'Select Charlie' }));
    };
    const more = () => screen.getByRole('button', { name: 'More actions' }).nextElementSibling as HTMLElement;

    await select();
    await user.click(within(more()).getByRole('menuitem', { name: 'Recheck' }));
    await waitFor(() => expect(posted()).toEqual([{ hash: 'aaa|ccc', action: 'recheck' }]));
    expect(mocks.toast.success).toHaveBeenCalledWith('Rechecking 2 torrents');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull());

    await select();
    await user.click(within(more()).getByRole('menuitem', { name: 'Reannounce' }));
    await waitFor(() => expect(posted()).toContainEqual({ hash: 'aaa|ccc', action: 'reannounce' }));
    expect(mocks.toast.success).toHaveBeenCalledWith('Reannounced 2 torrents');

    await select();
    await user.click(within(more()).getByRole('menuitem', { name: 'Set Category' }));
    const drawer = screen.getByRole('dialog');
    expect(within(drawer).getByRole('heading', { name: 'Set Category for 2 torrents' })).toBeTruthy();
    await user.click(await within(drawer).findByRole('button', { name: /^tv/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posted()).toContainEqual({ hash: 'aaa|ccc', action: 'setCategory', category: 'tv' });
    expect(mocks.toast.success).toHaveBeenCalledWith('Set category for 2 torrents');
    expect(mocks.toast.success).not.toHaveBeenCalledWith('Category set');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull());
    for (const name of ['Alpha.Movie', 'Charlie']) {
      expect(within(screen.getByRole('button', { name }).closest('.px-3')! as HTMLElement).getByText('tv')).toBeTruthy();
    }
  });

  it('sets the category of the torrents the drawer opened on, even when a poll drops one from the selection', async () => {
    const { user, client } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    await user.click(screen.getByRole('checkbox', { name: 'Select Alpha.Movie' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Charlie' }));
    await user.click(within(screen.getByRole('button', { name: 'More actions' }).nextElementSibling as HTMLElement)
      .getByRole('menuitem', { name: 'Set Category' }));
    const drawer = screen.getByRole('dialog');
    expect(within(drawer).getByRole('heading', { name: 'Set Category for 2 torrents' })).toBeTruthy();
    mocks.summary = () => full([ALPHA, BRAVO]);
    await act(() => client.refetchQueries({ queryKey: ['torrents'] }));
    await waitFor(() => expect(names()).toEqual(['Alpha.Movie', 'Bravo.Show']));
    await user.click(await within(drawer).findByRole('button', { name: /^tv/ }));
    await waitFor(() => expect(posted()).toEqual([{ hash: 'aaa|ccc', action: 'setCategory', category: 'tv' }]));
    expect(mocks.toast.success).toHaveBeenCalledWith('Set category for 2 torrents');
  });

  it('keeps the selection and says so when a bulk action fails', async () => {
    mocks.action = () => Response.json({ error: 'qBittorrent said no' }, { status: 502 });
    const { user } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    await user.click(screen.getByRole('checkbox', { name: 'Select Bravo.Show' }));
    await user.click(within(screen.getByRole('button', { name: 'More actions' }).nextElementSibling as HTMLElement)
      .getByRole('menuitem', { name: 'Reannounce' }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('Failed to reannounce 1 torrent'));
    expect(screen.getByRole('button', { name: 'Clear' })).toBeTruthy();
  });

  it('offers the more bulk actions only to those who may manage torrents', async () => {
    mocks.caps = new Set(['torrents.delete']);
    const { user } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    await user.click(screen.getByRole('checkbox', { name: 'Select Bravo.Show' }));
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
  });

  it('hands the selection to the location, tags and queue page', async () => {
    const { user } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    await user.click(screen.getByRole('checkbox', { name: 'Select Bravo.Show' }));
    await user.click(screen.getByRole('button', { name: 'Location, Tags & Queue' }));

    expect(mocks.push).toHaveBeenCalledWith('/torrents/organize');
    expect(getOrganizeTargets()).toEqual([{ hash: 'bbb', name: 'Bravo.Show', save_path: '/data', tags: '', priority: 0 }]);
  });

  it('offers location, tags and queue only to those who may manage torrents', async () => {
    mocks.caps = new Set(['torrents.delete']);
    const { user } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    await user.click(screen.getByRole('checkbox', { name: 'Select Bravo.Show' }));

    expect(screen.queryByRole('button', { name: 'Location, Tags & Queue' })).toBeNull();
  });

  it('deletes through the drawer, with the files only when asked, and takes the row off the badge', async () => {
    const { user } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    await user.click(actionsFor('Alpha.Movie').getByRole('button', { name: 'Delete (keep files)' }));
    const drawer = screen.getByRole('dialog');
    expect(within(drawer).getByRole('heading', { name: 'Delete Torrent' })).toBeTruthy();
    expect(within(drawer).getByText('Are you sure you want to delete “Alpha.Movie”?')).toBeTruthy();
    expect(within(drawer).queryByText(/permanently delete/)).toBeNull();
    await user.click(within(drawer).getByRole('checkbox'));
    expect(within(drawer).getByText('Warning: This will permanently delete the downloaded files from disk.')).toBeTruthy();
    await user.click(within(drawer).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posted()).toEqual([{ hash: 'aaa', action: 'delete', deleteFiles: true }]);
    expect(names()).toEqual(['Bravo.Show', 'Charlie']);
    expect(mocks.adjustBadge).toHaveBeenCalledWith('downloads', -1, -0);

    // Several selected: the drawer names how many.
    await user.click(screen.getByRole('checkbox', { name: 'Select Bravo.Show' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Charlie' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(within(screen.getByRole('dialog')).getByText('Are you sure you want to delete “2 torrents”?')).toBeTruthy();
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mocks.toast.success).toHaveBeenLastCalledWith('Deleted 2 torrents'));
  });

  it('sets a category from the picker', async () => {
    const { user } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    await user.click(actionsFor('Bravo.Show').getByRole('button', { name: 'Set Category' }));
    const drawer = screen.getByRole('dialog');
    expect(await within(drawer).findByText('/data/tv')).toBeTruthy();
    expect(within(drawer).getByText('None')).toBeTruthy();
    await user.click(within(drawer).getByRole('button', { name: /^tv/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posted()).toEqual([{ hash: 'bbb', action: 'setCategory', category: 'tv' }]);
    expect(within(screen.getByRole('button', { name: 'Bravo.Show' }).closest('.px-3')! as HTMLElement).getByText('tv')).toBeTruthy();
  });

  it("shows a torrent's details, with links to its settings and files", async () => {
    const { user } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Alpha.Movie' }));
    const drawer = screen.getByRole('dialog');
    expect(within(drawer).getByRole('heading', { name: 'Alpha.Movie' })).toBeTruthy();
    const row = (label: string) => within(drawer).getByText(label).nextElementSibling?.textContent;
    await waitFor(() => expect(row('Total Size')).toBe('2 GB'));
    expect(row('Remaining')).toBe('512 MB');
    expect(row('Ratio')).toBe('0.25');
    expect(row('Availability')).toBe('—');
    expect(row('DL Speed')).toBe('1 MB/s');
    expect(row('Time Elapsed')).toBe('1h 1m');
    expect(row('ETA')).toBe('2m 0s');
    expect(row('Seeds')).toBe('4 (9 total)');
    expect(row('Save Path')).toBe('/data/movies');
    expect(row('Auto Torrent Management')).toBe('On');
    expect(within(drawer).getByText('Files (6)')).toBeTruthy();
    expect(within(drawer).getByText('+1 more files')).toBeTruthy();
    expect(within(drawer).getByText('Trackers (2)')).toBeTruthy();
    expect(within(drawer).queryByText('** [DHT] **')).toBeNull();
    expect(within(drawer).getByText('http://tracker.example/announce').nextElementSibling?.textContent).toBe('Working · Tier 0 · Seeds: 4 · Leechers: 2');
    expect(within(drawer).getByText('udp://tracker.example:1337/announce').nextElementSibling?.textContent)
      .toBe('Not working · Tier 1 · Seeds: N/A · Leechers: N/A · Connection timed out');
    // The magnet is the one the details route built for this user, not one from the list.
    await user.click(within(drawer).getByRole('button', { name: 'Copy Magnet URI' }));
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith('Magnet URI copied'));
    expect(await navigator.clipboard.readText()).toBe('magnet:?xt=urn:btih:aaa&dn=Alpha.Movie');

    await user.click(within(drawer).getByRole('button', { name: 'Manage Files' }));
    expect(mocks.push).toHaveBeenCalledWith('/torrents/aaa/files?name=Alpha.Movie');
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Alpha.Movie' }));
    await user.click(await within(screen.getByRole('dialog')).findByRole('button', { name: 'Edit Settings' }));
    expect(mocks.push).toHaveBeenCalledWith('/torrents/aaa/settings');
  });

  it('toggles alternative speed limits, and goes to rename, settings, linked downloads and add', async () => {
    const { user } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    const altSpeed = screen.getByRole('button', { name: 'Alternative Speed Limits' });
    expect(altSpeed.getAttribute('aria-pressed')).toBe('false');
    await user.click(altSpeed);
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith('Alternative speed mode toggled'));
    expect(altSpeed.getAttribute('aria-pressed')).toBe('true');
    expect(mocks.sent.find((sent) => sent.path === '/api/qbittorrent/transfer/limits')?.body).toEqual({ action: 'toggleSpeedLimitsMode' });

    await user.click(actionsFor('Alpha.Movie').getByRole('button', { name: 'Rename' }));
    await user.click(screen.getByRole('button', { name: 'qBittorrent settings' }));
    await user.click(screen.getByRole('button', { name: 'Linked downloads' }));
    await user.click(screen.getByRole('button', { name: 'Add Torrent' }));
    expect(mocks.push.mock.calls.map(([path]) => path)).toEqual(['/torrents/aaa/rename', '/torrents/settings', '/torrents/linked', '/torrents/add']);
  });

  it('points an empty client at Add, only for someone who may add', async () => {
    mocks.summary = () => full([]);
    const { user } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Add torrent' }));
    expect(mocks.push).toHaveBeenCalledWith('/torrents/add');
    cleanup();

    mocks.caps = new Set();
    renderPage();
    await screen.findByText('No torrents yet.');
    expect(screen.queryByRole('button', { name: 'Add torrent' })).toBeNull();
  });

  it('offers no actions to someone who may only look', async () => {
    mocks.caps = new Set();
    const { user } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    expect(actionsFor('Alpha.Movie').queryByRole('button', { name: 'Start' })).toBeNull();
    expect(actionsFor('Alpha.Movie').queryByRole('button', { name: /Delete/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Torrent actions' })).toBeNull();
    for (const name of ['Alternative Speed Limits', 'qBittorrent settings', 'Linked downloads', 'Add Torrent']) expect(screen.queryByRole('button', { name })).toBeNull();
    // No bulk action, so nothing to select for: no checkboxes, no Select in the row menu, no bar with only Clear.
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(actionsFor('Alpha.Movie').queryByRole('button', { name: 'Select' })).toBeNull();
    expect(actionsFor('Alpha.Movie').getByRole('button', { name: 'View details' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
    void user;
  });

  it('offers selection on the wide-screen table only with a bulk action', async () => {
    mocks.mobile = false;
    mocks.caps = new Set(['torrents.bandwidth']);
    renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    expect(screen.getByRole('checkbox', { name: 'Select all' })).toBeTruthy();
    cleanup();

    mocks.caps = new Set();
    renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getAllByRole('columnheader')[0].textContent).toBe('Name');
  });

  it('drops a brought-back selection whose torrents are gone, even when none are left', async () => {
    mocks.me = { role: 'admin' };
    const { user } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    await user.click(screen.getByRole('checkbox', { name: 'Select Alpha.Movie' }));
    await user.click(within(screen.getByRole('button', { name: 'More actions' }).nextElementSibling as HTMLElement).getByRole('menuitem', { name: 'Set Category' }));
    await user.click(await within(screen.getByRole('dialog')).findByRole('button', { name: 'New category' }));
    cleanup();

    mocks.summary = () => full([]);
    renderPage();
    await screen.findByText('No torrents yet.');
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
  });

  it('comes back from New category to the drawer, with the selection it was opened for', async () => {
    mocks.me = { role: 'admin' };
    const { user } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    await user.click(screen.getByRole('checkbox', { name: 'Select Alpha.Movie' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Charlie' }));
    await user.click(within(screen.getByRole('button', { name: 'More actions' }).nextElementSibling as HTMLElement).getByRole('menuitem', { name: 'Set Category' }));
    await user.click(await within(screen.getByRole('dialog')).findByRole('button', { name: 'New category' }));
    expect(mocks.push).toHaveBeenCalledWith('/torrents/categories/new');
    cleanup();

    // Back on Torrents after Create: the same drawer, its categories read again (so the new one is listed), the two still selected.
    mocks.asked = [];
    const again = renderPage();
    await waitFor(() => expect(mocks.asked).toContain('/api/qbittorrent/categories'));
    const drawer = screen.getByRole('dialog');
    expect(within(drawer).getByRole('heading', { name: 'Set Category for 2 torrents' })).toBeTruthy();
    await waitFor(() => expect(names()).toHaveLength(3));
    expect((screen.getByRole('checkbox', { name: 'Select Alpha.Movie' }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('checkbox', { name: 'Select Charlie' }) as HTMLInputElement).checked).toBe(true);
    await again.user.click(await within(drawer).findByRole('button', { name: /^tv/ }));
    await waitFor(() => expect(posted()).toContainEqual({ hash: 'aaa|ccc', action: 'setCategory', category: 'tv' }));
    cleanup();

    // Once: a later visit opens nothing.
    renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows a table with sortable headers on a wide screen', async () => {
    mocks.mobile = false;
    const { user } = renderPage();
    await waitFor(() => expect(names()).toEqual(['Alpha.Movie', 'Bravo.Show', 'Charlie']));
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual(['', 'Name', 'Status', 'Progress', 'Size', 'DL', 'UL', 'ETA', 'Seeds', 'Peers', 'Ratio', '']);
    await user.click(screen.getByRole('button', { name: 'Size' }));
    await waitFor(() => expect(names()).toEqual(['Bravo.Show', 'Alpha.Movie', 'Charlie']));
    await user.click(actionsFor('Charlie').getByRole('button', { name: 'Stop' }));
    expect(posted()).toEqual([{ hash: 'ccc', action: 'stop' }]);
  });

  it('shows and hides table columns from the picker, and keeps the choice in the store', async () => {
    mocks.mobile = false;
    mocks.summary = () => full([
      { ...ALPHA, tags: 'hevc, private, keep', tracker_host: 'tracker.one.invalid', save_path: '/downloads/movies' },
      BRAVO,
      CHARLIE,
    ]);
    const { user } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    const picker = within(screen.getByRole('button', { name: 'Columns' }).nextElementSibling as HTMLElement);
    await user.click(picker.getByRole('menuitemcheckbox', { name: 'Tags' }));
    await user.click(picker.getByRole('menuitemcheckbox', { name: 'Tracker' }));
    await user.click(picker.getByRole('menuitemcheckbox', { name: 'Peers' }));
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual(['', 'Name', 'Status', 'Progress', 'Size', 'DL', 'UL', 'ETA', 'Seeds', 'Ratio', 'Tags', 'Tracker', '']);
    expect(useUIStore.getState().torrentsTableColumns).toEqual(['state', 'progress', 'size', 'dlspeed', 'upspeed', 'eta', 'num_seeds', 'ratio', 'tags', 'tracker_host']);
    const chips = screen.getByText('Tags: hevc, private, keep').parentElement!;
    expect([...chips.querySelectorAll('[aria-hidden]')].map((chip) => chip.textContent)).toEqual(['hevc', 'private', '+1']);
    expect(screen.getAllByRole('cell').some((cell) => cell.textContent === 'tracker.one.invalid')).toBe(true);
  });

  it('names share limits in the table as the drawer does', async () => {
    mocks.mobile = false;
    mocks.summary = () => full([
      // On the global limits, which are none; the table said "None" where the drawer says "Global (Unlimited)".
      { ...ALPHA, ratio_limit: -2, max_ratio: -1, seeding_time_limit: -2, max_seeding_time: -1 },
      { ...BRAVO, ratio_limit: 2, max_ratio: 2, seeding_time_limit: -1, max_seeding_time: -1 },
      { ...CHARLIE, ratio_limit: -2, max_ratio: 1.5, seeding_time_limit: -2, max_seeding_time: 1500 },
    ]);
    const { user } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    const picker = within(screen.getByRole('button', { name: 'Columns' }).nextElementSibling as HTMLElement);
    await user.click(picker.getByRole('menuitemcheckbox', { name: 'Ratio limit' }));
    await user.click(picker.getByRole('menuitemcheckbox', { name: 'Seeding limit' }));
    const limits = (name: string) => [...screen.getByRole('button', { name }).closest('tr')!.querySelectorAll('td')].slice(-3, -1).map((cell) => cell.textContent);
    expect(limits('Alpha.Movie')).toEqual(['Global (Unlimited)', 'Global (Unlimited)']);
    expect(limits('Bravo.Show')).toEqual(['2', 'Unlimited']);
    expect(limits('Charlie')).toEqual(['Global (1.5)', 'Global (1 d 1 h)']);
  });

  it("names a limit the torrent's category sets as the category's, in the table and the drawer", async () => {
    mocks.mobile = false;
    mocks.categories = {
      tv: { name: 'tv', savePath: '', ratio_limit: 7, seeding_time_limit: -2 },
      // A subcategory without its own limit takes its parent's, as in qBittorrent.
      'tv/hd': { name: 'tv/hd', savePath: '', ratio_limit: -2, seeding_time_limit: 60 },
      radarr: { name: 'radarr', savePath: '', ratio_limit: -2, seeding_time_limit: -2 },
    };
    const newer = { share_limit_action: 'Default', ratio_limit: -2, seeding_time_limit: -2, max_seeding_time: -1 };
    mocks.summary = () => full([
      { ...ALPHA, ...newer, category: 'tv/hd', max_ratio: 7, max_seeding_time: 60 },
      { ...BRAVO, ...newer, category: 'radarr', max_ratio: 3 },
      { ...CHARLIE, ...newer, category: 'tv', ratio_limit: 2, max_ratio: 2 },
    ]);
    const { user } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    // Nothing shows a limit yet, so nothing asks for the categories.
    expect(mocks.asked.filter((path) => path.startsWith('/api/qbittorrent/categories'))).toEqual([]);
    const picker = within(screen.getByRole('button', { name: 'Columns' }).nextElementSibling as HTMLElement);
    await user.click(picker.getByRole('menuitemcheckbox', { name: 'Ratio limit' }));
    await user.click(picker.getByRole('menuitemcheckbox', { name: 'Seeding limit' }));
    const limits = (name: string) => [...screen.getByRole('button', { name }).closest('tr')!.querySelectorAll('td')].slice(-3, -1).map((cell) => cell.textContent);
    await waitFor(() => expect(limits('Alpha.Movie')).toEqual(['Category (7)', 'Category (1 h)']));
    expect(limits('Bravo.Show')).toEqual(['Global (3)', 'Global (Unlimited)']);
    expect(limits('Charlie')).toEqual(['2', 'Global (Unlimited)']);
    await user.click(screen.getByRole('button', { name: 'Alpha.Movie' }));
    await waitFor(() => expect(within(screen.getByRole('dialog')).getByText('Ratio Limit').nextElementSibling?.textContent).toBe('Category (7)'));
  });

  it('shows the picker only with the table', async () => {
    renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    expect(screen.queryByRole('button', { name: 'Columns' })).toBeNull();
  });

  it('shows a torrent\'s tags on its card', async () => {
    mocks.summary = () => full([{ ...ALPHA, tags: 'hevc, private' }, BRAVO, CHARLIE]);
    renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    // One chip and a count on phones, two from sm up (CSS picks; both render here).
    const [phone, wider] = screen.getAllByText('Tags: hevc, private').map((spoken) => spoken.parentElement!);
    expect(phone.className).toContain('sm:hidden');
    expect([...phone.querySelectorAll('[aria-hidden]')].map((chip) => chip.textContent)).toEqual(['hevc', '+1']);
    expect(wider.className).toContain('max-sm:hidden');
    expect([...wider.querySelectorAll('[aria-hidden]')].map((chip) => chip.textContent)).toEqual(['hevc', 'private']);
  });

  it('takes in what a later poll changes: a new state, a new torrent, one gone (and its selection)', async () => {
    let rows = [ALPHA, BRAVO, CHARLIE];
    mocks.summary = () => full(rows);
    const { user, client } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    await user.click(screen.getByRole('checkbox', { name: 'Select Charlie' }));
    expect(screen.getByRole('button', { name: 'Clear' })).toBeTruthy();

    rows = [{ ...ALPHA, state: 'stalledDL', dlspeed: 0 }, BRAVO, torrent('ddd', 'Delta')];
    await act(() => client.refetchQueries({ queryKey: ['torrents'] }));
    // Still 3 torrents before the poll lands, so wait for what it adds.
    expect(await screen.findByRole('button', { name: 'Delta' })).toBeTruthy();
    expect(screen.getByText('3 torrents')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Charlie' })).toBeNull();
    expect(within(screen.getByRole('button', { name: 'Alpha.Movie' }).closest('.px-3')! as HTMLElement).getByText('Stalled')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull());
  });

  it('keeps a deleted torrent hidden from a poll that still reports it, and brings it back when the delete fails', async () => {
    const { user, client } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    await user.click(actionsFor('Alpha.Movie').getByRole('button', { name: 'Delete (keep files)' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(names()).toEqual(['Bravo.Show', 'Charlie']));
    await act(() => client.refetchQueries({ queryKey: ['torrents'] }));
    expect(names()).toEqual(['Bravo.Show', 'Charlie']);

    mocks.action = () => Response.json({ error: 'qBittorrent did not confirm the delete. Check the torrent list.' }, { status: 502 });
    await user.click(actionsFor('Charlie').getByRole('button', { name: 'Delete (keep files)' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('qBittorrent did not confirm the delete. Check the torrent list.'));
    expect(names()).toEqual(['Bravo.Show', 'Charlie']);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('holds the alternative speed mode it turned on against a poll that still reports it off', async () => {
    const { user, client } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    const toggle = () => screen.getByRole('button', { name: 'Alternative Speed Limits' });
    expect(toggle().className).not.toContain('bg-yellow-500/20');
    await user.click(toggle());
    expect(toggle().className).toContain('bg-yellow-500/20');
    await act(() => client.refetchQueries({ queryKey: ['torrents'] }));
    expect(toggle().className).toContain('bg-yellow-500/20');
  });

  it('hands the selected torrents and their limits to the speed limits page', async () => {
    const { user } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    await user.click(screen.getByRole('checkbox', { name: 'Select Alpha.Movie' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Charlie' }));
    await user.click(screen.getByRole('button', { name: 'Speed & Share Limits' }));
    expect(getSpeedLimitTargets()).toEqual([
      { hash: 'aaa', name: 'Alpha.Movie', category: 'radarr', dl_limit: 0, up_limit: 0 },
      { hash: 'ccc', name: 'Charlie', category: '', dl_limit: 0, up_limit: 0 },
    ]);
  });

  it('keeps the list on a failed poll with a banner, and explains a list it could not load', async () => {
    let fail = false;
    mocks.summary = () => (fail ? Response.json({ error: 'qBittorrent is not reachable' }, { status: 502 }) : full([ALPHA]));
    const { client, user } = renderPage();
    await waitFor(() => expect(names()).toEqual(['Alpha.Movie']));
    fail = true;
    await act(() => client.refetchQueries({ queryKey: ['torrents'] }));
    expect(await screen.findByText("Couldn't refresh the torrents. Showing the last loaded list.")).toBeTruthy();
    expect(names()).toEqual(['Alpha.Movie']);
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByText(/Showing the last loaded list/)).toBeNull());
  });

  it('says the list is out of date while qBittorrent leaves a refresh unanswered, until it answers', async () => {
    const { client } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    const answers: Array<() => void> = [];
    mocks.summary = () => new Promise((resolve) => { answers.push(() => resolve(full([ALPHA]))); });
    vi.useFakeTimers();
    try {
      act(() => { void client.refetchQueries({ queryKey: ['torrents'] }); });
      await act(() => vi.advanceTimersByTimeAsync(9_000));
      expect(screen.queryByText(/Showing the last loaded list/)).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(2_000));
      expect(screen.getByText(/Showing the last loaded list/)).toBeTruthy();
      expect(names()).toHaveLength(3);
      // Retry asks again at once instead of waiting for the request that hangs.
      const lists = () => mocks.asked.filter((path) => path.startsWith('/api/qbittorrent/summary')).length;
      const asked = lists();
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      // Read at once: a refresh an earlier test left pending may ask too, a moment later.
      expect(lists()).toBe(asked + 1);
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(screen.getByText(/Showing the last loaded list/)).toBeTruthy();
      answers.forEach((answer) => answer());
      await act(() => vi.advanceTimersByTimeAsync(100));
      expect(screen.queryByText(/Showing the last loaded list/)).toBeNull();
      expect(names()).toEqual(['Alpha.Movie']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says the device is offline over the last list when a filter picked offline cannot load', async () => {
    renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    onlineManager.setOnline(false);
    try {
      act(() => useUIStore.getState().setTorrentsFilter(['downloading']));
      expect(await screen.findByText("You're offline")).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('says the device is offline over a loaded list whose refresh waits for a connection', async () => {
    const { client } = renderPage();
    await waitFor(() => expect(names()).toHaveLength(3));
    onlineManager.setOnline(false);
    try {
      act(() => { void client.refetchQueries({ queryKey: ['torrents'] }); });
      expect(await screen.findByText("You're offline")).toBeTruthy();
      expect(names()).toHaveLength(3);
    } finally {
      onlineManager.setOnline(true);
    }
    await waitFor(() => expect(screen.queryByText("You're offline")).toBeNull());
  });

  it('says what to check when the first load fails', async () => {
    mocks.summary = () => Response.json({ error: 'down' }, { status: 502 });
    renderPage();
    expect(await screen.findByText('Make sure qBittorrent is configured in Settings.')).toBeTruthy();
    expect(screen.getByText('Failed to fetch')).toBeTruthy();
  });

  it('says the device is offline, not to check Settings, when the request never reached the server', async () => {
    mocks.summary = () => { throw new TypeError('Failed to fetch'); };
    renderPage();
    expect(await screen.findByText("You're offline")).toBeTruthy();
    expect(screen.getByText('Torrents load again when the connection returns.')).toBeTruthy();
    expect(screen.queryByText('Make sure qBittorrent is configured in Settings.')).toBeNull();
  });

  it('says the device is offline, not "No torrents yet", while the first load is paused offline', async () => {
    onlineManager.setOnline(false);
    try {
      const { client } = renderPage();
      expect(await screen.findByText("You're offline")).toBeTruthy();
      expect(screen.getByText('Torrents load again when the connection returns.')).toBeTruthy();
      expect(screen.queryByText(/No torrents/)).toBeNull();
      expect(mocks.asked.some((path) => path.startsWith('/api/qbittorrent/summary'))).toBe(false);
      client.clear();
    } finally {
      onlineManager.setOnline(true);
    }
  });
});
