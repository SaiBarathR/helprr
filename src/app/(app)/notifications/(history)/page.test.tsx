// @vitest-environment jsdom

import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }) }));
vi.mock('@/components/ui/app-link', () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => <a href={href}>{children}</a>,
}));
const push = vi.hoisted(() => vi.fn());
vi.mock('@/components/layout/navigation-provider', () => ({ useAppRouter: () => ({ push, replace: vi.fn() }) }));
const me = vi.hoisted(() => ({ role: 'member' }));
vi.mock('@/components/permission-provider', () => ({
  useMe: () => ({ id: 'u1', role: me.role, capabilities: {} }),
  hasCapability: () => true,
}));
// How many pages were open is remembered per path, so each test gets its own.
const path = vi.hoisted(() => ({ n: 0 }));
vi.mock('next/navigation', () => ({ usePathname: () => `/notifications/${path.n}`, useSearchParams: () => new URLSearchParams() }));
const badge = vi.hoisted(() => ({ adjustBadge: vi.fn(), setBadge: vi.fn(), refreshBadges: vi.fn() }));
vi.mock('@/components/layout/badge-provider', () => ({ useBadgeActions: () => badge }));
// Each row's long-press menu, as plain buttons.
vi.mock('@/components/ui/quick-context-menu', () => ({
  QuickContextMenu: ({ children, groups }: { children: ReactNode; groups: { actions: { id: string; label: string; onSelect: () => void }[] }[] }) => (
    <div data-testid="row">{children}{groups.flatMap((g) => g.actions).map((a) => <button key={a.id} type="button" onClick={a.onSelect}>{a.label}</button>)}</div>
  ),
}));
vi.mock('@/components/ui/pull-to-refresh', () => ({ PullToRefresh: () => null }));

import { toast } from 'sonner';
import { useUIStore } from '@/lib/store';
import NotificationsPage from './page';

const page = (records: unknown[]) => Response.json({ records, totalRecords: records.length });
const fetchMock = vi.fn();

function renderPage(staleTime = 0) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime } } });
  return render(<QueryClientProvider client={client}><NotificationsPage /></QueryClientProvider>);
}

beforeEach(() => {
  path.n += 1;
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  useUIStore.setState({ hasHydrated: true });
});
afterEach(() => vi.unstubAllGlobals());

// The event-types lookup answers; only the list itself is under test.
function serveList(list: () => Promise<Response>) {
  fetchMock.mockImplementation((url: string) => (
    url.startsWith('/api/notifications?') ? list() : Promise.resolve(Response.json({ eventTypes: [] }))
  ));
}

describe('Notifications list that could not load', () => {
  it('says the device is offline, not that there are no notifications', async () => {
    serveList(() => Promise.reject(new TypeError('Failed to fetch')));
    renderPage();

    expect(await screen.findByText("You're offline")).toBeTruthy();
    expect(screen.queryByText('No notifications yet')).toBeNull();
  });

  it('offers Retry after a server error, and shows the list once it answers', async () => {
    serveList(() => Promise.resolve(Response.json({ error: 'boom' }, { status: 503 })));
    renderPage();

    expect(await screen.findByText("Couldn't load notifications")).toBeTruthy();
    expect(screen.queryByText('No notifications yet')).toBeNull();

    serveList(() => Promise.resolve(page([])));
    await userEvent.setup().click(screen.getByRole('button', { name: /Retry/ }));
    await waitFor(() => expect(screen.getByText('No notifications yet')).toBeTruthy());
  });

  it('has no Retry for a refusal, which asking again will not change', async () => {
    serveList(() => Promise.resolve(Response.json({ error: 'Forbidden' }, { status: 403 })));
    renderPage();

    expect(await screen.findByText("Couldn't load notifications")).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull();
  });

  it('still says there are none when the list loads empty', async () => {
    serveList(() => Promise.resolve(page([])));
    renderPage();
    expect(await screen.findByText('No notifications yet')).toBeTruthy();
  });
});

describe('Event type filter', () => {
  afterEach(() => { me.role = 'member'; });

  it.each([['member', false], ['admin', true]])('for a %s offers admin-only events: %s', async (role, offered) => {
    me.role = role;
    serveList(() => Promise.resolve(page([])));
    renderPage();
    await userEvent.setup().click(await screen.findByRole('button', { name: /filter/i }));

    expect(await screen.findByRole('button', { name: 'Now in Your Library' })).toBeTruthy();
    for (const label of ['Playback Started', 'Security Alert']) {
      expect(Boolean(screen.queryByRole('button', { name: label }))).toBe(offered);
    }
  });
});

describe('Notification history against a server', () => {
  type Row = { id: string; eventType: string; title: string; body: string; read: boolean; createdAt: string; metadata: object };
  let rows: Row[];
  let requests: string[];
  // A test can hold or fail the writes.
  let write: (() => Promise<Response>) | null;
  // Set to hold the next list answer, built from the rows as they are when asked.
  let hold: Promise<void> | null;

  const row = (n: number, read = false): Row => ({
    id: `t${path.n}-${n}`, eventType: 'imported', title: `Row ${n}`, body: '', read, createdAt: '2026-12-31T10:00:00.000Z', metadata: { redirect: `/item/${n}` },
  });
  const titles = () => screen.queryAllByTestId('row').map((r) => r.querySelector('button span.block')!.textContent);
  const rowMenu = (title: string) => within(screen.getByText(title).closest('[data-testid="row"]') as HTMLElement);
  const deleteRow = (title: string) => userEvent.setup().click(rowMenu(title).getByRole('button', { name: 'Delete' }));
  // By text: working out the role and name of every button on the page took most of the test's time.
  const loadMore = async () => userEvent.setup().click(screen.getByText('Load more', { selector: 'button' }));
  const lastToast = () => vi.mocked(toast).mock.calls.at(-1)![1] as unknown as { action: { onClick: () => void }; onAutoClose: () => void };

  beforeEach(() => {
    vi.clearAllMocks();
    useUIStore.getState().resetNotificationsFilters();
    rows = Array.from({ length: 70 }, (_, i) => row(i + 1));
    requests = [];
    write = null;
    hold = null;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const { pathname, searchParams } = new URL(url, 'http://helprr.test');
      if (method !== 'GET') {
        requests.push(`${method} ${pathname}${init?.keepalive ? ' keepalive' : ''}`);
        if (write) return write();
        const id = pathname.split('/').at(-1);
        if (method === 'DELETE') rows = rows.filter((r) => r.id !== id);
        else rows = rows.map((r) => (r.id === id || pathname.endsWith('read-all') ? { ...r, read: true } : r));
        return Response.json({});
      }
      if (pathname !== '/api/notifications') return Response.json({ eventTypes: [] });
      requests.push(url);
      const read = searchParams.get('read');
      const matching = rows.filter((r) => read === null || String(r.read) === read);
      const from = (Number(searchParams.get('page')) - 1) * 30;
      const answer = Response.json({ records: matching.slice(from, from + 30), totalRecords: matching.length });
      const held = hold;
      hold = null;
      if (held) await held;
      return answer;
    });
  });
  // Deleted rows stay hidden after the page is gone, on purpose: ids differ per test.
  afterEach(async () => {
    for (const [, options] of vi.mocked(toast).mock.calls) await act(async () => (options as unknown as { onAutoClose: () => void }).onAutoClose());
    cleanup();
  });

  it('skips no row on Load more after some were deleted', async () => {
    renderPage();
    await screen.findByText('Row 1');
    for (const n of [1, 2, 3, 4]) {
      await deleteRow(`Row ${n}`);
      await act(async () => lastToast().onAutoClose());
    }
    await loadMore();
    await waitFor(() => expect(titles()).toHaveLength(30));
    await loadMore();
    await waitFor(() => expect(titles()).toHaveLength(60));
    await loadMore();
    await waitFor(() => expect(titles()).toEqual(rows.map((r) => r.title)));
    expect(screen.queryByText('Load more')).toBeNull();
  });

  it('shows each row once when new ones arrived before Load more', async () => {
    renderPage();
    await screen.findByText('Row 1');
    rows = [row(101), row(102), ...rows];
    await loadMore();
    await waitFor(() => expect(titles()).toHaveLength(58));
    expect(new Set(titles()).size).toBe(58);
  });

  it('keeps a deleted row hidden through a refetch, and brings it back on Undo without one', async () => {
    renderPage();
    await screen.findByText('Row 1');
    await deleteRow('Row 1');
    expect(titles()).not.toContain('Row 1');

    // Leaving and coming back loads the list again; the server still has the row.
    cleanup();
    renderPage();
    await screen.findByText('Row 2');
    expect(titles()).not.toContain('Row 1');

    const before = requests.length;
    await act(async () => lastToast().action.onClick());
    expect(titles()[0]).toBe('Row 1');
    expect(requests).toHaveLength(before);
    expect(badge.adjustBadge.mock.calls).toEqual([['notifications', -1, -1], ['notifications', 1, 1]]);
  });

  it('sends a pending delete when the app closes, and only once', async () => {
    renderPage();
    await screen.findByText('Row 1');
    await deleteRow('Row 1');
    expect(requests.filter((r) => r.startsWith('DELETE'))).toEqual([]);

    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    await act(async () => lastToast().onAutoClose());
    expect(requests.filter((r) => r.startsWith('DELETE'))).toEqual([`DELETE /api/notifications/t${path.n}-1 keepalive`]);
    // Too late to undo.
    expect(toast.dismiss).toHaveBeenCalled();
  });

  it('brings the row and its badge back when the delete fails', async () => {
    renderPage();
    await screen.findByText('Row 1');
    write = async () => Response.json({}, { status: 500 });
    await deleteRow('Row 1');
    await act(async () => lastToast().onAutoClose());
    await waitFor(() => expect(titles()[0]).toBe('Row 1'));
    expect(toast.error).toHaveBeenCalledWith('Failed to delete notification');
    expect(badge.adjustBadge).toHaveBeenLastCalledWith('notifications', 1, 1);
  });

  it('opens an unread notification without waiting for the server to mark it read', async () => {
    write = () => new Promise(() => {});
    renderPage();
    await userEvent.setup().click(await screen.findByText('Row 1'));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/item/1'));
    expect(rowMenu('Row 1').queryByRole('button', { name: 'Mark as read' })).toBeNull();
  });

  it('gives each row two buttons side by side, named after it, and says it is unread', async () => {
    renderPage();
    const details = await screen.findByRole('button', { name: 'View details of Row 1' });
    // A screen reader can't reach a button inside a button.
    expect(details.parentElement!.closest('button, [role="button"]')).toBeNull();
    expect(screen.getByRole('button', { name: /^Unread\. ?Row 1$/ })).toBeTruthy();
    await userEvent.setup().click(details);
    expect(push).not.toHaveBeenCalled();
  });

  it('makes it unread again when marking it read fails', async () => {
    renderPage();
    await screen.findByText('Row 1');
    write = async () => Response.json({}, { status: 500 });
    await userEvent.setup().click(rowMenu('Row 1').getByRole('button', { name: 'Mark as read' }));
    await waitFor(() => expect(rowMenu('Row 1').getByRole('button', { name: 'Mark as read' })).toBeTruthy());
    expect(toast.error).toHaveBeenCalledWith('Could not mark it as read');
    expect(badge.adjustBadge).toHaveBeenLastCalledWith('notifications', 1, 1);
  });

  it('keeps a row read when a list asked for before it answers after it', async () => {
    renderPage();
    await screen.findByText('Row 1');
    let release = () => {};
    hold = new Promise<void>((resolve) => { release = resolve; });
    await loadMore();
    await userEvent.setup().click(rowMenu('Row 1').getByRole('button', { name: 'Mark as read' }));
    await act(async () => release());
    await waitFor(() => expect(rows[0].read).toBe(true));
    await waitFor(() => expect(rowMenu('Row 1').queryByRole('button', { name: 'Mark as read' })).toBeNull());
  });

  it('keeps a deleted row away when a list asked for before it answers after it', async () => {
    renderPage();
    await screen.findByText('Row 1');
    let release = () => {};
    hold = new Promise<void>((resolve) => { release = resolve; });
    await loadMore();
    await deleteRow('Row 1');
    await act(async () => lastToast().onAutoClose());
    await act(async () => release());
    await waitFor(() => expect(requests.filter((r) => r.startsWith('/')).length).toBeGreaterThan(2));
    expect(titles()).not.toContain('Row 1');
    expect(titles()).toContain('Row 31');
  });

  it('asks what is there when the answer to a delete was lost', async () => {
    renderPage();
    await screen.findByText('Row 1');
    write = async () => { rows = rows.slice(1); throw new TypeError('Failed to fetch'); };
    await deleteRow('Row 1');
    await act(async () => lastToast().onAutoClose());
    await waitFor(() => expect(titles()[0]).toBe('Row 2'));
    expect(badge.refreshBadges).toHaveBeenCalled();
  });

  it('shows the row unread again when offline', async () => {
    renderPage();
    await screen.findByText('Row 1');
    fetchMock.mockImplementation(async () => { throw new TypeError('Failed to fetch'); });
    await userEvent.setup().click(rowMenu('Row 1').getByRole('button', { name: 'Mark as read' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await waitFor(() => expect(rowMenu('Row 1').getByRole('button', { name: 'Mark as read' })).toBeTruthy());
  });

  it('lists a new arrival above the older rows when Unread asks again', async () => {
    useUIStore.getState().setNotificationsReadState('unread');
    renderPage();
    await screen.findByText('Row 1');
    await userEvent.setup().click(rowMenu('Row 1').getByRole('button', { name: 'Mark as read' }));
    rows = [{ ...row(101), createdAt: '2026-12-31T11:00:00.000Z' }, ...rows];
    await loadMore();
    await waitFor(() => expect(titles()[0]).toBe('Row 101'));
  });

  it('loads the next unread rows once every loaded one is read', async () => {
    rows = rows.slice(0, 32).map((r, i) => ({ ...r, read: i > 0 && i < 30 }));
    useUIStore.getState().setNotificationsReadState('unread');
    const all = rows;
    // One row on the first page, two more behind it.
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') { rows = all.slice(30); return Response.json({}); }
      if (!url.startsWith('/api/notifications?')) return Response.json({ eventTypes: [] });
      return rows === all
        ? Response.json({ records: [all[0]], totalRecords: 33 })
        : Response.json({ records: rows, totalRecords: rows.length });
    });
    renderPage();
    await screen.findByText('Row 1');
    await userEvent.setup().click(rowMenu('Row 1').getByRole('button', { name: 'Mark as read' }));
    await waitFor(() => expect(titles()).toEqual(['Row 31', 'Row 32']));
  });

  it('does not show the old rows under another filter after Mark all as read', async () => {
    // As in the app: a list cached moments ago is shown without asking again.
    renderPage(30_000);
    await screen.findByText('Row 1');
    act(() => useUIStore.getState().setNotificationsReadState('unread'));
    await waitFor(() => expect(requests.at(-1)).toContain('read=false'));
    act(() => useUIStore.getState().setNotificationsReadState('all'));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Mark all as read' }));
    await waitFor(() => expect(badge.setBadge).toHaveBeenCalled());

    act(() => useUIStore.getState().setNotificationsReadState('unread'));
    expect(await screen.findByText('No notifications match your filters')).toBeTruthy();
  });

  it("asks for the picked days as this device's days", async () => {
    useUIStore.getState().setNotificationsDateRange('2026-12-25', '2026-12-31');
    renderPage();
    await screen.findByText('Row 1');
    const params = new URL(requests[0], 'http://helprr.test').searchParams;
    expect(params.get('dateFrom')).toBe(new Date(2026, 11, 25).toISOString());
    expect(params.get('dateTo')).toBe(new Date(2026, 11, 31, 23, 59, 59, 999).toISOString());
  });
});
