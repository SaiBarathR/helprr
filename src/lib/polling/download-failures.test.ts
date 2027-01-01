import { beforeEach, describe, expect, it, vi } from 'vitest';

// A real Sonarr or Radarr removes a failed torrent from its client and its
// queue in the same moment, so between two polls it is simply gone. Only the
// "downloadFailed" history row is left to tell of it.

const mocks = vi.hoisted(() => ({
  queue: [] as unknown[],
  history: [] as Array<{ id: number }>,
  state: {} as Record<string, unknown>,
  sent: [] as Array<{ eventType: string; body: string; url: string; metadata: Record<string, unknown> }>,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    pollingState: {
      findUnique: vi.fn(async () => mocks.state),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => { mocks.state = { ...mocks.state, ...data }; }),
    },
  },
}));
vi.mock('@/lib/notification-service', () => ({
  notifyEvent: vi.fn(async (event: (typeof mocks.sent)[number]) => { mocks.sent.push(event); return 1; }),
  usersWhoCouldReceive: vi.fn(async () => []),
}));
vi.mock('@/lib/service-helpers', () => {
  const clients = vi.fn(async () => [{
    connection: { id: 'i1', label: 'Main', isDefault: true, updatedAt: new Date(0) },
    client: {
      getTags: async () => [{ id: 4, label: 'kids' }],
      getHistory: async (page: number) => ({ records: page === 1 ? [...mocks.history].sort((a, b) => b.id - a.id) : [] }),
      getHealth: async () => [],
    },
  }]);
  return { getSonarrClients: clients, getRadarrClients: clients, getLidarrClients: clients };
});
vi.mock('@/lib/activity-queue', () => ({
  fetchAllQueueRecords: vi.fn(async () => ({ totalRecords: mocks.queue.length, records: mocks.queue })),
}));
vi.mock('@/lib/cache/badge-counts', () => ({ writeBadgeSlice: vi.fn() }));
vi.mock('@/lib/cache/tagged-library', () => ({ invalidateTaggedLibrary: vi.fn(), invalidateLibraryWithout: vi.fn() }));
vi.mock('@/lib/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('./watchlist-available', () => ({ notifyWatchlistArrivals: vi.fn(), seriesArrivals: () => [], movieArrivals: () => [] }));
vi.mock('./watching-episodes', () => ({ notifyWatchingEpisodes: vi.fn() }));

import { pollSonarr } from './poll-sonarr';
import { pollRadarr } from './poll-radarr';
import { pollLidarr } from './poll-lidarr';
import type { CycleContext } from './shared';

const START = Date.parse('2027-01-01T10:00:00Z');
const context = {
  registerInstanceSource: () => {},
  markInstanceSourceReady: () => {},
  runInstance: (_source: string, task: () => Promise<unknown>) => task(),
  getSettings: async () => ({ notificationGroupingEnabled: false }),
} as unknown as CycleContext;

const queued = (state: string) => ({ id: 1, title: 'Release.A', status: 'downloading', trackedDownloadState: state, trackedDownloadStatus: 'ok', downloadId: 'AAAA' });
const failed = (id: number, extra: Record<string, unknown> = {}) => ({
  id, sourceTitle: 'Release.A', eventType: 'downloadFailed', date: new Date(START + id * 1000).toISOString(), downloadId: 'AAAA',
  data: { message: 'Failed download detected' }, series: { tags: [4] }, movie: { tags: [4] }, artist: { tags: [4] }, ...extra,
});

describe.each([
  ['sonarr', pollSonarr],
  ['radarr', pollRadarr],
  ['lidarr', pollLidarr],
] as const)('%s: a failed download', (service, pollService) => {
  async function poll(queue: unknown[], history: Array<{ id: number }>) {
    mocks.queue = queue;
    mocks.history = history;
    mocks.sent = [];
    await pollService(context);
    return mocks.sent.filter((event) => event.eventType === 'downloadFailed');
  }

  beforeEach(() => {
    mocks.state = { lastQueueIds: [], lastHistoryDate: new Date(START), lastHistoryId: null, lastHistorySeenIds: [], lastHealthHash: null };
  });

  it('is announced once when it left the queue between two polls', async () => {
    expect(await poll([queued('downloading')], [])).toEqual([]);
    const sent = await poll([], [failed(1)]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      body: 'Release.A — Failed download detected',
      url: `/activity?tab=failed&source=${service}&focus=AAAA`,
      metadata: { source: service, instanceId: 'i1', tags: ['kids'] },
    });
    expect(await poll([], [failed(1)])).toEqual([]);
  });

  it('is announced once when the queue still lists it as failed', async () => {
    await poll([queued('downloading')], []);
    expect(await poll([queued('failed')], [failed(1)])).toHaveLength(1);
    expect(await poll([queued('failed')], [failed(1)])).toEqual([]);
  });

  it('is announced once when it was seen as failed before the arr took it out', async () => {
    await poll([queued('downloading')], []);
    expect(await poll([queued('failedPending')], [])).toHaveLength(1);
    expect(await poll([], [failed(1)])).toEqual([]);
  });

  it('is announced once when the arr failed it between reading the queue and the history', async () => {
    expect(await poll([queued('downloading')], [failed(1)])).toHaveLength(1);
    expect(await poll([queued('failedPending')], [failed(1), failed(2)])).toEqual([]);
    expect(await poll([], [failed(1), failed(2), failed(3)])).toEqual([]);
  });

  it('is one notification for a pack, and none when somebody marked it as failed', async () => {
    expect(await poll([], [failed(1), failed(2), failed(3, { downloadId: 'BBBB', data: { message: 'Manually marked as failed' } })])).toHaveLength(1);
  });
});
