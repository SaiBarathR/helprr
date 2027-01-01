import { beforeEach, describe, expect, it, vi } from 'vitest';

// A Sonarr, Radarr or Lidarr that restarts, or whose download client does not
// answer for a moment, answers 200 with an empty queue. What was in it is not
// new when it comes back.

const mocks = vi.hoisted(() => ({
  records: [] as unknown[],
  state: {} as Record<string, unknown>,
  sent: [] as Array<{ eventType: string; body: string }>,
  lookedFor: [] as unknown[],
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    pollingState: {
      findUnique: vi.fn(async () => mocks.state),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => { mocks.state = { ...mocks.state, ...JSON.parse(JSON.stringify({ lastQueueIds: data.lastQueueIds })) }; }),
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
    client: { getTags: async () => [], getHistory: async () => ({ records: [] }), getHealth: async () => [] },
  }]);
  return { getSonarrClients: clients, getRadarrClients: clients, getLidarrClients: clients };
});
vi.mock('@/lib/activity-queue', () => ({
  fetchAllQueueRecords: vi.fn(async () => ({ totalRecords: mocks.records.length, records: mocks.records })),
}));
vi.mock('@/lib/cache/badge-counts', () => ({ writeBadgeSlice: vi.fn() }));
vi.mock('@/lib/cache/tagged-library', () => ({
  invalidateTaggedLibrary: vi.fn(),
  invalidateLibraryWithout: async (...args: unknown[]) => { mocks.lookedFor.push(args); },
}));
vi.mock('@/lib/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('./watchlist-available', () => ({ notifyWatchlistArrivals: vi.fn(), seriesArrivals: () => [], movieArrivals: () => [] }));
vi.mock('./watching-episodes', () => ({ notifyWatchingEpisodes: vi.fn() }));

import { pollSonarr } from './poll-sonarr';
import { pollRadarr } from './poll-radarr';
import { pollLidarr } from './poll-lidarr';
import type { CycleContext } from './shared';

const START = Date.parse('2026-12-31T10:00:00Z');
const context = {
  registerInstanceSource: () => {},
  markInstanceSourceReady: () => {},
  runInstance: (_source: string, task: () => Promise<unknown>) => task(),
  getSettings: async () => ({ notificationGroupingEnabled: false }),
} as unknown as CycleContext;

const item = (id: number, extra: Record<string, unknown> = {}) => ({
  id, title: `Release.${id}`, status: 'downloading', trackedDownloadState: 'downloading', trackedDownloadStatus: 'ok', ...extra,
});
const blocked = { trackedDownloadState: 'importBlocked', trackedDownloadStatus: 'warning' };
const held = { id: 99, title: 'Held', status: 'delay' };

describe.each([
  ['pollSonarr', pollSonarr],
  ['pollRadarr', pollRadarr],
  ['pollLidarr', pollLidarr],
] as const)('%s: a queue that is empty for a moment', (name, pollService) => {
  async function poll(minute: number, records: unknown[]) {
    vi.setSystemTime(START + minute * 60_000);
    mocks.records = records;
    mocks.sent = [];
    await pollService(context);
    return mocks.sent.map((event) => `${event.eventType}:${event.body}`);
  }

  beforeEach(() => {
    vi.useFakeTimers({ now: START, toFake: ['Date'] });
    mocks.state = { lastQueueIds: [], lastHistoryDate: new Date(START), lastHistoryId: null, lastHistorySeenIds: [], lastHealthHash: null };
  });

  it('announces nothing again when the same downloads come back, but does announce a new one', async () => {
    expect(await poll(0, [item(1), item(2, blocked)])).toEqual(['grabbed:Release.1', 'importFailed:Release.2']);
    expect(await poll(1, [])).toEqual([]);
    expect(await poll(2, [item(1), item(2, blocked), item(3)])).toEqual(['grabbed:Release.3']);
  });

  it('covers a queue that stays empty for some polls and fills up in parts', async () => {
    await poll(0, [item(1), item(2), item(3)]);
    await poll(1, []);
    await poll(2, []);
    expect(await poll(3, [item(1)])).toEqual([]);
    expect(await poll(4, [item(1), item(2), item(3)])).toEqual([]);
  });

  it('counts a queue with only held releases left as empty', async () => {
    await poll(0, [item(1), held]);
    await poll(1, [held]);
    expect(await poll(2, [item(1), held])).toEqual([]);
  });

  it('still tells a problem that started while the queue was empty', async () => {
    await poll(0, [item(1)]);
    await poll(1, []);
    expect(await poll(2, [item(1, blocked)])).toEqual(['importFailed:Release.1']);
    expect(await poll(3, [item(1, blocked)])).toEqual([]);
  });

  it('covers one empty poll however far apart the polls are', async () => {
    await poll(0, [item(1)]);
    await poll(60, []);
    expect(await poll(120, [item(1)])).toEqual([]);
  });

  it('forgets a queue that really emptied: a later download is new, even under the same id', async () => {
    await poll(0, [item(1)]);
    for (let minute = 1; minute <= 20; minute += 1) expect(await poll(minute, [])).toEqual([]);
    expect(mocks.state.lastQueueIds).toEqual([]);
    expect(await poll(21, [item(1), item(4)])).toEqual(['grabbed:Release.1', 'grabbed:Release.4']);
  });

  it('forgets one download that leaves while others stay, as before', async () => {
    await poll(0, [item(1), item(2)]);
    await poll(1, [item(2)]);
    expect(await poll(2, [item(1), item(2)])).toEqual(['grabbed:Release.1']);
  });

  it('looks for the title of a new download in the cached library, once', async () => {
    const title = { seriesId: 7, movieId: 7, artistId: 7 };
    const app = name.slice('poll'.length).toLowerCase();
    mocks.lookedFor = [];
    await poll(0, [item(1, title), item(2), { ...held, ...title }]);
    await poll(1, [item(1, title), item(2)]);
    await poll(2, [item(1, title), item(3, title)]);
    expect(mocks.lookedFor).toEqual([[app, 'i1', [7]], [app, 'i1', []], [app, 'i1', [7]]]);
  });
});
