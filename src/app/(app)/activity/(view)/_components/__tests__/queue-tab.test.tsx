// @vitest-environment jsdom

import type { ReactNode } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  canManage: true,
  denied: '',
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
  adjustBadge: vi.fn(),
}));
vi.mock('@/components/layout/navigation-provider', () => ({ useAppRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/components/permission-provider', () => ({
  useCan: (cap: string) => cap !== mocks.denied && (cap !== 'activity.manage' || mocks.canManage),
}));
vi.mock('@/components/layout/badge-provider', () => ({ useBadgeActions: () => ({ adjustBadge: mocks.adjustBadge }) }));
vi.mock('@/lib/client-refresh-settings', () => ({ getRefreshIntervalMs: vi.fn().mockResolvedValue(60_000) }));
vi.mock('sonner', () => ({ toast: mocks.toast }));
// The detail sheet's content renders only for a selected item, so a pass-through drawer shows it inline.
vi.mock('@/components/ui/drawer', () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return { Drawer: Pass, DrawerContent: Pass, DrawerHeader: Pass, DrawerTitle: Pass };
});

import { resetRouteViewStateForTests } from '@/lib/hooks/use-route-view-state';
import { QueueTab } from '../queue-tab';

const base = { size: 100, sizeleft: 50, trackedDownloadState: 'downloading', statusMessages: [] };
const QUEUE = [
  { ...base, id: 1, title: 'Show.S01E01', source: 'sonarr', instanceId: 'son-1', downloadId: 'a', status: 'downloading' },
  // A season pack: two records of one download.
  { ...base, id: 2, title: 'Show.S02', source: 'sonarr', instanceId: 'son-1', downloadId: 'p', status: 'downloading', seasonNumber: 2, episodeNumber: 1 },
  { ...base, id: 3, title: 'Show.S02', source: 'sonarr', instanceId: 'son-1', downloadId: 'p', status: 'downloading', seasonNumber: 2, episodeNumber: 2 },
  { ...base, id: 4, title: 'Movie.2026', source: 'radarr', instanceId: 'rad-1', downloadId: 'b', status: 'downloading' },
  // Held back by a delay profile: no download yet.
  { ...base, id: 5, title: 'Movie.Delayed', source: 'radarr', instanceId: 'rad-2', downloadId: '', status: 'delay', trackedDownloadState: undefined },
];

const defaultFetch = async (url: string, init?: RequestInit) => {
  void init;
  if (url.startsWith('/api/activity/queue?')) return Response.json({ records: QUEUE, totalRecords: QUEUE.length });
  return Response.json({ success: true });
};
const fetchMock = vi.fn(defaultFetch);

beforeEach(() => {
  mocks.canManage = true;
  mocks.denied = '';
  mocks.toast.success.mockClear();
  mocks.toast.error.mockClear();
  mocks.toast.warning.mockClear();
  mocks.adjustBadge.mockClear();
  fetchMock.mockClear().mockImplementation(defaultFetch);
  window.sessionStorage.clear();
  resetRouteViewStateForTests();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

function renderTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <QueueTab sortBy="title" sortDirection="asc" filterBy={[]} instanceFilter="all" />
    </QueryClientProvider>,
  );
}

const mutations = () => fetchMock.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET');

describe('Queue tab: grab now', () => {
  it('sends a delayed release to the download client on its own instance', async () => {
    renderTab();
    await userEvent.click(await screen.findByText('Movie.Delayed'));
    await userEvent.click(screen.getByRole('button', { name: 'Grab now' }));

    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith('Sent to the download client'));
    const [[url, init]] = mutations();
    expect(url).toBe('/api/activity/queue/5/grab');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ source: 'radarr', instanceId: 'rad-2' });
  });

  it('offers no grab for a download already in the client', async () => {
    renderTab();
    await userEvent.click(await screen.findByText('Movie.2026'));
    expect(screen.queryByRole('button', { name: 'Grab now' })).toBeNull();
  });
});

describe('Queue tab: bulk remove', () => {
  it('puts Select in the task-count row, not a row of its own', async () => {
    renderTab();
    const select = await screen.findByRole('button', { name: /Select/ });
    expect(select.parentElement?.textContent).toMatch(/^\d+ Tasks?Select$/);
    expect(select.className).toContain('touch-target');
  });

  it('removes the selected downloads with one request per instance, a pack with every record', async () => {
    renderTab();
    await userEvent.click(await screen.findByRole('button', { name: /Select/ }));
    await userEvent.click(screen.getByText('Show.S01E01'));
    await userEvent.click(screen.getByText(/Season 2|Show\.S02/));
    await userEvent.click(screen.getByText('Movie.2026'));
    expect(screen.getByText('3 selected')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Are you sure you want to remove 3 downloads from the queue?')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));

    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith('Removed 3 downloads from queue'));
    const bodies = mutations().map(([url, init]) => {
      expect(url).toBe('/api/activity/queue');
      expect(init?.method).toBe('DELETE');
      return JSON.parse(String(init?.body));
    });
    const options = { removeFromClient: true, changeCategory: false, blocklist: false, skipRedownload: false };
    expect(bodies).toHaveLength(2);
    expect(bodies).toContainEqual({ source: 'sonarr', instanceId: 'son-1', ids: expect.arrayContaining([1, 2, 3]), ...options });
    expect(bodies).toContainEqual({ source: 'radarr', instanceId: 'rad-1', ids: [4], ...options });
    expect(bodies.find((b) => b.source === 'sonarr').ids).toHaveLength(3);
    expect(mocks.adjustBadge).toHaveBeenCalledWith('activity', -4, -0);
  });

  it('says when an instance could not remove its downloads and counts only the instance that did', async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/activity/queue?')) return Response.json({ records: QUEUE, totalRecords: QUEUE.length });
      if (init?.method === 'DELETE' && String(init.body).includes('rad-1')) return Response.json({ error: 'no' }, { status: 500 });
      return Response.json({ success: true });
    });
    renderTab();
    await userEvent.click(await screen.findByRole('button', { name: /Select/ }));
    await userEvent.click(screen.getByText('Show.S01E01'));
    await userEvent.click(screen.getByText('Movie.2026'));
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith(
      'Some downloads could not be removed. They may have been partly removed.',
    ));
    expect(mocks.adjustBadge).toHaveBeenCalledTimes(1);
    expect(mocks.adjustBadge).toHaveBeenCalledWith('activity', -1, -0);
  });
});

describe('Queue tab: bulk grab', () => {
  // Two more held-back releases, on two instances.
  const WITH_PENDING = [
    ...QUEUE,
    { ...base, id: 6, title: 'Show.Delayed', source: 'sonarr', instanceId: 'son-1', downloadId: '', status: 'delay', trackedDownloadState: undefined },
    { ...base, id: 7, title: 'Movie.NoClient', source: 'radarr', instanceId: 'rad-2', downloadId: '', status: 'downloadClientUnavailable', trackedDownloadState: undefined },
  ];
  function answer(grab: (body: { instanceId: string; ids: number[] }) => Response) {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/activity/queue?')) return Response.json({ records: WITH_PENDING, totalRecords: WITH_PENDING.length });
      if (url === '/api/activity/queue/grab') return grab(JSON.parse(String(init?.body)));
      return Response.json({ success: true });
    });
  }
  const grabBodies = () => mutations()
    .filter(([url]) => url === '/api/activity/queue/grab')
    .map(([, init]) => JSON.parse(String(init?.body)));

  it('offers Grab only while the selection holds a pending release', async () => {
    answer(() => Response.json({}));
    renderTab();
    await userEvent.click(await screen.findByRole('button', { name: /Select/ }));
    await userEvent.click(screen.getByText('Movie.2026'));
    expect(screen.queryByRole('button', { name: /^Grab/ })).toBeNull();
    await userEvent.click(screen.getByText('Movie.Delayed'));
    expect(screen.getByRole('button', { name: 'Grab 1 pending release now' })).toBeTruthy();
  });

  it('sends the pending ones, one request per instance, and counts the skipped ones', async () => {
    answer(({ ids }) => Response.json({ grabbed: ids, notGrabbed: [], unknown: [], skipped: [] }));
    renderTab();
    await userEvent.click(await screen.findByRole('button', { name: /Select/ }));
    for (const title of ['Movie.Delayed', 'Movie.NoClient', 'Show.Delayed', 'Movie.2026']) {
      await userEvent.click(screen.getByText(title));
    }
    await userEvent.click(screen.getByRole('button', { name: 'Grab 3 pending releases now' }));

    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith(
      'Sent 3 releases to the download client. 1 not pending, skipped.',
    ));
    const bodies = grabBodies();
    expect(bodies).toHaveLength(2);
    expect(bodies).toContainEqual({ source: 'radarr', instanceId: 'rad-2', ids: [5, 7] });
    expect(bodies).toContainEqual({ source: 'sonarr', instanceId: 'son-1', ids: [6] });
    // Nothing was removed on the way.
    expect(mutations().every(([, init]) => init?.method === 'POST')).toBe(true);
    // Done: selection mode ends.
    expect(screen.queryByText(/selected$/)).toBeNull();
  });

  it('says truthfully what each instance did', async () => {
    answer(({ instanceId, ids }) => (instanceId === 'son-1'
      ? Response.json({ error: 'down' }, { status: 502 })
      : Response.json({ grabbed: [ids[0]], notGrabbed: [], unknown: [], skipped: ids.slice(1) })));
    renderTab();
    await userEvent.click(await screen.findByRole('button', { name: /Select/ }));
    for (const title of ['Movie.Delayed', 'Movie.NoClient', 'Show.Delayed']) {
      await userEvent.click(screen.getByText(title));
    }
    await userEvent.click(screen.getByRole('button', { name: 'Grab 3 pending releases now' }));
    await waitFor(() => expect(mocks.toast.warning).toHaveBeenCalledWith(
      'Sent 1 of 2 releases. 1 could not be sent. 1 not pending, skipped.',
    ));
  });
});

describe('Queue tab without activity.manage', () => {
  it('offers neither selection nor grab', async () => {
    mocks.canManage = false;
    renderTab();
    await userEvent.click(await screen.findByText('Movie.Delayed'));
    expect(screen.queryByRole('button', { name: /Select/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Grab now' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
  });
});

describe('Queue tab: instance chips', () => {
  it("names a download's instance when its app has several, and keeps the app chip otherwise", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/activity/queue?')) return Response.json({ records: QUEUE, totalRecords: QUEUE.length });
      if (url === '/api/instances') {
        return Response.json([
          { id: 'rad-1', label: 'main', type: 'RADARR' },
          { id: 'rad-2', label: 'radarr-anime', type: 'RADARR' },
          { id: 'son-1', label: 'SONARR', type: 'SONARR' },
        ]);
      }
      return Response.json({ success: true });
    });
    renderTab();
    const card = (title: string) => screen.getByText(title).parentElement as HTMLElement;
    await waitFor(() => expect(within(card('Movie.2026')).getByText('main (Radarr)')).toBeTruthy());
    expect(within(card('Movie.Delayed')).getByText('radarr-anime')).toBeTruthy();
    // Its app's name, written as the instance chips write it (not "sonarr").
    expect(within(card('Show.S01E01')).getByText('Sonarr')).toBeTruthy();
  });
});

describe('Queue tab: open detail sheet', () => {
  it('follows the download as the queue refreshes, and stays when it leaves the queue', async () => {
    let records: object[] = QUEUE;
    fetchMock.mockImplementation(async () => Response.json({ records, totalRecords: records.length }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><QueueTab sortBy="title" sortDirection="asc" filterBy={[]} instanceFilter="all" /></QueryClientProvider>);
    await userEvent.click(await screen.findByText('Movie.2026'));
    expect(screen.getByText('50.0%')).toBeTruthy();
    records = QUEUE.map((item) => (item.id === 4 ? { ...item, sizeleft: 25 } : item));
    await client.refetchQueries();
    expect(await screen.findByText('75.0%')).toBeTruthy();
    records = QUEUE.filter((item) => item.id !== 4);
    await client.refetchQueries();
    await waitFor(() => expect(screen.getAllByText('Movie.2026')).toHaveLength(1));
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
  });
});

describe('Queue tab: files other torrents use', () => {
  const hash = (digit: string) => digit.repeat(40);
  const TORRENTS = [
    { ...base, id: 1, title: 'Movie.One', source: 'radarr', instanceId: 'rad-1', downloadId: hash('A'), protocol: 'torrent', status: 'downloading' },
    { ...base, id: 2, title: 'Movie.Two', source: 'radarr', instanceId: 'rad-1', downloadId: hash('B'), protocol: 'torrent', status: 'downloading' },
    { ...base, id: 3, title: 'Movie.Usenet', source: 'radarr', instanceId: 'rad-1', downloadId: 'SABnzbd_nzo_1', protocol: 'usenet', status: 'downloading' },
  ];
  const checks = () => fetchMock.mock.calls.filter(([url]) => url.startsWith('/api/qbittorrent/shared-files'));
  let answer: () => Response | Promise<Response>;
  beforeEach(() => {
    answer = () => Response.json({ names: ['Movie.One.CrossSeed'], complete: true });
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/activity/queue?')) return Response.json({ records: TORRENTS, totalRecords: TORRENTS.length });
      if (url.startsWith('/api/qbittorrent/shared-files')) return answer();
      return Response.json({ success: true });
    });
  });
  async function openDialog(title: string) {
    renderTab();
    await userEvent.click(await screen.findByText(title));
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    return screen.findByRole('dialog');
  }

  it('names them before a download and its files are removed, and waits for the check', async () => {
    let done: (response: Response) => void = () => {};
    answer = () => new Promise<Response>((resolve) => { done = resolve; });
    const dialog = await openDialog('Movie.One');
    expect(within(dialog).getByText(/^Checking whether other torrents/)).toBeTruthy();
    const remove = within(dialog).getByRole('button', { name: 'Remove' }) as HTMLButtonElement;
    expect(remove.disabled).toBe(true);
    done(Response.json({ names: ['Movie.One.CrossSeed'], complete: true }));
    expect(await within(dialog).findByText('Movie.One.CrossSeed')).toBeTruthy();
    expect(remove.disabled).toBe(false);
    const [[url, init]] = checks();
    expect(url).toBe('/api/qbittorrent/shared-files?instanceId=all');
    expect(JSON.parse(String(init?.body))).toEqual({ hashes: [hash('A')] });
  });

  it('asks about every torrent of a bulk removal at once', async () => {
    renderTab();
    await userEvent.click(await screen.findByRole('button', { name: /Select/ }));
    for (const { title } of [...TORRENTS].reverse()) await userEvent.click(screen.getByText(title));
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(await within(await screen.findByRole('dialog')).findByText('Movie.One.CrossSeed')).toBeTruthy();
    expect(checks().map(([, init]) => JSON.parse(String(init?.body)))).toEqual([{ hashes: [hash('A'), hash('B')] }]);
  });

  it('says it could not check, without asking, for a user who may not delete torrents', async () => {
    mocks.denied = 'torrents.delete';
    const dialog = await openDialog('Movie.One');
    expect(within(dialog).getByText(/couldn't check whether other torrents use these files/)).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'Remove' }) as HTMLButtonElement).disabled).toBe(false);
    expect(checks()).toHaveLength(0);
  });

  it('stays quiet about a usenet download', async () => {
    const dialog = await openDialog('Movie.Usenet');
    expect(within(dialog).queryByText(/other torrents/)).toBeNull();
    expect(checks()).toHaveLength(0);
  });
});

describe('Queue tab: a blocklist that keeps the data', () => {
  const both = { removeCompletedDownloads: true, removeFailedDownloads: true };
  const torrent = { ...base, protocol: 'torrent', status: 'downloading' };
  const TORRENTS = [
    { ...torrent, id: 1, title: 'Movie.One', source: 'radarr', instanceId: 'rad-1', instanceLabel: 'HD', downloadId: 'A'.repeat(40), downloadClient: 'qbit' },
    { ...torrent, id: 2, title: 'Movie.Two', source: 'radarr', instanceId: 'rad-2', instanceLabel: '4K', downloadId: 'B'.repeat(40), downloadClient: 'qbit' },
    { ...torrent, id: 3, title: 'Show.One', source: 'sonarr', instanceId: 'son-1', downloadId: 'C'.repeat(40), downloadClient: 'qbit' },
    { ...torrent, id: 4, title: 'Album.One', source: 'lidarr', instanceId: 'lid-1', downloadId: 'D'.repeat(40), downloadClient: 'qbit' },
  ];
  const settingsReads = () => fetchMock.mock.calls.map(([url]) => url).filter((url) => url.includes('/downloadclient')).sort();
  let settings: Record<string, object | null>;
  beforeEach(() => {
    // What Radix's Select calls and jsdom lacks.
    Object.assign(Element.prototype, { hasPointerCapture: () => false, scrollIntoView: () => {} });
    settings = { 'rad-1': both, 'rad-2': both, 'son-1': { ...both, removeFailedDownloads: false }, 'lid-1': both };
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/activity/queue?')) return Response.json({ records: TORRENTS, totalRecords: TORRENTS.length });
      if (url.startsWith('/api/qbittorrent/shared-files')) return Response.json({ names: [], complete: true });
      const instance = /downloadclient\?instanceId=(.*)$/.exec(url)?.[1];
      if (instance) return settings[instance] ? Response.json([{ id: 1, name: 'qbit', ...settings[instance] }]) : new Response('{}', { status: 500 });
      return Response.json({ success: true });
    });
  });
  async function choose(dialog: HTMLElement, field: string, option: string) {
    await userEvent.click(within(dialog).getByRole('combobox', { name: field }));
    await userEvent.click(await screen.findByRole('option', { name: option }));
  }
  async function openFor(...titles: string[]) {
    renderTab();
    if (titles.length > 1) await userEvent.click(await screen.findByRole('button', { name: /Select/ }));
    for (const title of titles) await userEvent.click(await screen.findByText(title));
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    const dialog = await screen.findByRole('dialog');
    await choose(dialog, 'Removal Method', 'Ignore Download');
    expect(settingsReads()).toEqual([]);
    await choose(dialog, 'Blocklist Release', 'Blocklist Only');
    await waitFor(() => expect((within(dialog).getByRole('button', { name: 'Remove' }) as HTMLButtonElement).disabled).toBe(false));
    return dialog;
  }

  it('warns that Radarr deletes it by itself, and still sends what was chosen', async () => {
    const dialog = await openFor('Movie.One');
    expect(within(dialog).getByRole('alert').textContent).toBe('If the torrent has finished seeding, Radarr deletes it and its data when it blocklists the release: Remove Completed and Remove Failed are both on for qbit.');
    expect(settingsReads()).toEqual(['/api/radarr/downloadclient?instanceId=rad-1']);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(fetchMock.mock.calls.find(([, init]) => init?.method === 'DELETE')?.[0]).toMatch(/removeFromClient=false&blocklist=true/));
  });

  it('is quiet when one of the settings is off, and once the data is not kept', async () => {
    const dialog = await openFor('Show.One');
    expect(within(dialog).queryByRole('alert')).toBeNull();
    expect(within(dialog).queryByText(/couldn't check/)).toBeNull();
    settings['son-1'] = both;
    await choose(dialog, 'Removal Method', 'Remove from Download Client');
    expect(within(dialog).queryByRole('alert')).toBeNull();
    await choose(dialog, 'Removal Method', 'Ignore Download');
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
  });

  it('says which instance it is about when two call their clients the same', async () => {
    settings['rad-2'] = { ...both, removeCompletedDownloads: false };
    const dialog = await openFor('Movie.One', 'Movie.Two');
    expect(within(dialog).getByRole('alert').textContent).toMatch(/are both on for qbit \(HD\)\.$/);
  });

  it('warns for Lidarr too', async () => {
    const dialog = await openFor('Album.One');
    expect(settingsReads()).toEqual(['/api/lidarr/downloadclient?instanceId=lid-1']);
    expect(within(dialog).getByRole('alert').textContent).toMatch(/^If the torrent has finished seeding, Lidarr deletes it and its data .* both on for qbit\.$/);
  });

  it('covers every torrent of a bulk removal, and says which settings it could not read', async () => {
    settings['son-1'] = null;
    settings['lid-1'] = { ...both, removeFailedDownloads: false };
    const dialog = await openFor('Movie.One', 'Movie.Two', 'Show.One', 'Album.One');
    expect(settingsReads()).toEqual(['/api/lidarr/downloadclient?instanceId=lid-1', '/api/radarr/downloadclient?instanceId=rad-1', '/api/radarr/downloadclient?instanceId=rad-2', '/api/sonarr/downloadclient?instanceId=son-1']);
    expect(within(dialog).getByRole('alert').textContent).toMatch(/^If a torrent has finished seeding, Radarr deletes .* both on for (qbit \(HD\) and qbit \(4K\)|qbit \(4K\) and qbit \(HD\))\.$/);
    expect(within(dialog).getByText(/couldn't check whether Sonarr deletes the data itself/)).toBeTruthy();
  });
});

it('says that an instance did not answer, also when nothing else is queued', async () => {
  for (const records of [QUEUE, []]) {
    fetchMock.mockImplementation(async () => Response.json({ records, totalRecords: records.length, partial: true }));
    const { unmount } = renderTab();
    expect(await screen.findByText('Some instances could not be reached; their entries are missing.')).toBeTruthy();
    unmount();
  }
});
