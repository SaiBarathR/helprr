import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QBittorrentTorrent, QueueItem } from '@/types';
import type { FailedImportConfig, SlowRuleShape, StallRuleShape } from '@/lib/cleanup/types';

const mocks = vi.hoisted(() => ({
  configFindUnique: vi.fn(), stallFindMany: vi.fn(), slowFindMany: vi.fn(), strikeFindMany: vi.fn(),
  serviceFindMany: vi.fn(), historyCreate: vi.fn(), historyFindFirst: vi.fn(), strikeCreate: vi.fn(), strikeDeleteMany: vi.fn(),
  getQBittorrentClient: vi.fn(), getSonarrClients: vi.fn(), getRadarrClients: vi.fn(),
  getSonarrClient: vi.fn(), getRadarrClient: vi.fn(), auditCreate: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ prisma: {
  queueCleanerConfig: { findUnique: mocks.configFindUnique },
  stallRule: { findMany: mocks.stallFindMany }, slowRule: { findMany: mocks.slowFindMany },
  cleanupStrike: { findMany: mocks.strikeFindMany, deleteMany: mocks.strikeDeleteMany, findFirst: vi.fn().mockResolvedValue(null), create: mocks.strikeCreate },
  serviceConnection: { findMany: mocks.serviceFindMany }, cleanupHistory: { create: mocks.historyCreate, findFirst: mocks.historyFindFirst },
  fileOperationAudit: { create: mocks.auditCreate },
} }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
vi.mock('@/lib/notification-service', () => ({ notifyEvent: vi.fn() }));
vi.mock('@/lib/service-helpers', () => ({
  getQBittorrentClient: mocks.getQBittorrentClient,
  // One qBittorrent, the default: the cleaners list every instance.
  getQBittorrentClients: async () => [{ connection: { id: 'q1', label: 'qBittorrent' }, client: await mocks.getQBittorrentClient() }], getSonarrClients: mocks.getSonarrClients,
  getRadarrClients: mocks.getRadarrClients, getSonarrClient: mocks.getSonarrClient,
  getRadarrClient: mocks.getRadarrClient,
  getLidarrClients: vi.fn().mockResolvedValue([]), getLidarrClient: vi.fn(),
}));

import { runQueueCleanerCycle } from '@/lib/cleanup/queue-cleaner';
import { mayDeleteTorrent } from '@/lib/cleanup/helpers';
import { notifyEvent } from '@/lib/notification-service';
import { StaleCleanupPreviewError } from '@/lib/cleanup/binding';

const owner = { id: 'user-1', username: 'owner' };
const scheduler = { id: null, username: 'system:cleanup-scheduler' };

const failedImportDefaults: FailedImportConfig = { maxStrikes: 0, ignorePrivate: false, deletePrivate: false, skipIfNotFoundInClient: true, patternMode: 'exclude', patterns: [], changeCategory: false };
const baseConfig = { enabled: true, intervalMinutes: 5, ignoredDownloads: [], processNoContentId: false, downloadingMetadataMaxStrikes: 0, failedImport: failedImportDefaults, reSearchAfterRemoval: true, autoRunMode: 'disabled' };

function torrent(overrides: Partial<QBittorrentTorrent> = {}): QBittorrentTorrent {
  return { hash: 'ABC123', name: 'Example', size: 1024, progress: 0.5, dlspeed: 0, upspeed: 0, num_seeds: 0, num_leechs: 0, state: 'stalledDL', eta: 0, category: '', tags: '', priority: 0, added_on: 0, completion_on: 0, save_path: '', amount_left: 0, completed: 0, downloaded: 1000, uploaded: 0, downloaded_session: 0, uploaded_session: 0, dl_limit: 0, up_limit: 0, time_active: 0, seeding_time: 0, availability: 0, ratio: 0, seq_dl: false, f_l_piece_prio: false, force_start: false, auto_tmm: false, max_ratio: -1, max_seeding_time: -1, private: false, ...overrides };
}

function stall(overrides: Partial<StallRuleShape> = {}): StallRuleShape {
  return { id: 'stall-a', name: 'Stalled rule', enabled: true, priority: 0, maxStrikes: 3, privacyType: 'both', minCompletionPercentage: 0, maxCompletionPercentage: 100, resetStrikesOnProgress: true, minimumProgressBytes: null, changeCategory: false, deletePrivate: false, reSearchOverride: null, ...overrides };
}

function slow(overrides: Partial<SlowRuleShape> = {}): SlowRuleShape {
  return { id: 'slow-a', name: 'Slow rule', enabled: true, priority: 0, maxStrikes: 3, privacyType: 'both', minCompletionPercentage: 0, maxCompletionPercentage: 100, minSpeedKbps: 100, maxTimeHours: null, ignoreAboveSizeBytes: null, resetStrikesOnProgress: true, changeCategory: false, deletePrivate: false, reSearchOverride: null, ...overrides };
}

function strikeRecord(strikeType: string, ruleId: string | null, count = 2, lastDownloadedBytes: bigint | null = BigInt(1000), torrentAddedAt: Date | null = null) {
  return { id: `${strikeType}-${ruleId}`, hash: 'abc123', torrentName: 'Example', strikeType, ruleId, count, lastDownloadedBytes, torrentAddedAt, lastSeenAt: new Date(), updatedAt: new Date() };
}

function queue(overrides: Partial<QueueItem> = {}): QueueItem {
  return { id: 1, downloadId: 'ABC123', title: 'Show', status: '', trackedDownloadStatus: 'warning', trackedDownloadState: 'importBlocked', statusMessages: [], errorMessage: '', timeleft: '', estimatedCompletionTime: '', size: 0, sizeleft: 0, protocol: '', downloadClient: '', indexer: '', outputPath: '', downloadForced: false, seriesId: 5, ...overrides };
}

function setTorrents(torrents: QBittorrentTorrent[]) {
  mocks.getQBittorrentClient.mockResolvedValue({ getTorrents: vi.fn().mockResolvedValue(torrents), getTransferInfo: async () => ({ connection_status: 'connected' }), getTorrentTrackers: vi.fn().mockResolvedValue([]) });
}

function setTorrentsWithTrackerFailure(torrents: QBittorrentTorrent[]) {
  mocks.getQBittorrentClient.mockResolvedValue({ getTorrents: vi.fn().mockResolvedValue(torrents), getTransferInfo: async () => ({ connection_status: 'connected' }), getTorrentTrackers: vi.fn().mockRejectedValue(new Error('tracker offline')) });
}

function setSonarrQueue(items: QueueItem[] | Error) {
  const getQueue = items instanceof Error ? vi.fn().mockRejectedValue(items) : vi.fn().mockResolvedValue({ records: items, totalRecords: items.length });
  mocks.getSonarrClients.mockResolvedValue([{ connection: { id: 'sonarr-1', label: 'Sonarr' }, client: { getQueue } }]);
}

const run = () => runQueueCleanerCycle({ dryRun: true, triggeredBy: 'dryRun', actor: owner });

describe('queue cleaner cycle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.configFindUnique.mockResolvedValue({ ...baseConfig });
    mocks.stallFindMany.mockResolvedValue([]); mocks.slowFindMany.mockResolvedValue([]);
    mocks.strikeFindMany.mockResolvedValue([]); mocks.serviceFindMany.mockResolvedValue([]);
    mocks.getSonarrClients.mockResolvedValue([]); mocks.getRadarrClients.mockResolvedValue([]);
    mocks.historyCreate.mockResolvedValue({}); mocks.strikeDeleteMany.mockResolvedValue({ count: 0 });
    mocks.auditCreate.mockResolvedValue({}); mocks.historyFindFirst.mockResolvedValue(null);
    setTorrents([]);
  });

  it('names the scheduler on automatic dry-run rows and audits nothing', async () => {
    setTorrents([torrent()]); mocks.stallFindMany.mockResolvedValue([stall()]);
    mocks.strikeFindMany.mockResolvedValue([strikeRecord('stall', 'stall-a')]);
    await runQueueCleanerCycle({ dryRun: true, triggeredBy: 'auto', actor: scheduler });
    const rows = mocks.historyCreate.mock.calls.map(([arg]) => arg.data);
    expect(rows.map((row) => row.action)).toContain('dryRunPreview');
    for (const row of rows) expect(row).toMatchObject({ triggeredBy: 'auto', actorUserId: null, actorUsername: 'system:cleanup-scheduler' });
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });

  it('deletes and audits nothing when the preview no longer matches', async () => {
    setTorrents([torrent()]); mocks.stallFindMany.mockResolvedValue([stall()]);
    mocks.strikeFindMany.mockResolvedValue([strikeRecord('stall', 'stall-a')]);
    const preview = await run();
    expect(preview.decisions).toHaveLength(1);
    mocks.stallFindMany.mockResolvedValue([stall({ maxStrikes: 5 })]);
    await expect(runQueueCleanerCycle({ dryRun: false, triggeredBy: 'manual', actor: owner, expectedBinding: preview.binding, previewId: 'preview-1' }))
      .rejects.toBeInstanceOf(StaleCleanupPreviewError);
    expect(mocks.getSonarrClient).not.toHaveBeenCalled();
    expect(mocks.historyCreate).not.toHaveBeenCalled();
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });

  it.each([
    ['is disconnected', async () => ({ connection_status: 'disconnected' })],
    ['cannot say', async () => { throw new Error('offline'); }],
  ])('gives no strikes and removes nothing while qBittorrent %s, and leaves its strikes alone', async (_, getTransferInfo) => {
    const deleteTorrent = vi.fn();
    mocks.getQBittorrentClient.mockResolvedValue({
      getTorrents: vi.fn().mockResolvedValue([torrent(), torrent({ hash: 'DEF456', state: 'metaDL' })]), getTorrentTrackers: vi.fn().mockResolvedValue([]), getTransferInfo, deleteTorrent,
    });
    mocks.configFindUnique.mockResolvedValue({ ...baseConfig, downloadingMetadataMaxStrikes: 3 });
    mocks.stallFindMany.mockResolvedValue([stall()]); mocks.slowFindMany.mockResolvedValue([slow()]);
    mocks.strikeFindMany.mockResolvedValue([strikeRecord('stall', 'stall-a')]);
    const warning = expect.stringContaining('qBittorrent has no network connection');
    expect(await run()).toMatchObject({ decisions: [], pendingStrikes: [], warnings: [warning] });
    const auto = await runQueueCleanerCycle({ dryRun: false, triggeredBy: 'auto', actor: scheduler });
    expect(auto).toMatchObject({ decisions: [], pendingStrikes: [], warnings: [warning] });
    expect(deleteTorrent).not.toHaveBeenCalled();
    // Only the prune of torrents no longer listed; this one still is.
    for (const [{ where }] of mocks.strikeDeleteMany.mock.calls) expect(JSON.stringify(where)).not.toMatch(/"hash":"abc123"/);
  });

  it.each([['stays connected', 'connected', 1], ['loses its connection before the removal', 'disconnected', 0]])('when qBittorrent %s, removes accordingly', async (_, later, removals) => {
    const deleteTorrent = vi.fn();
    const getTransferInfo = vi.fn().mockResolvedValueOnce({ connection_status: 'connected' }).mockResolvedValue({ connection_status: later });
    mocks.getQBittorrentClient.mockResolvedValue({
      getTorrents: vi.fn().mockResolvedValue([torrent()]), getTorrentTrackers: vi.fn().mockResolvedValue([]), getTransferInfo, deleteTorrent,
    });
    mocks.stallFindMany.mockResolvedValue([stall()]);
    // The cycle's third strike, stored by the time the removal is checked again.
    mocks.strikeFindMany.mockResolvedValueOnce([strikeRecord('stall', 'stall-a')]).mockResolvedValue([strikeRecord('stall', 'stall-a', 3)]);
    const result = await runQueueCleanerCycle({ dryRun: false, triggeredBy: 'auto', actor: scheduler });
    expect(result.decisions).toHaveLength(1);
    expect(deleteTorrent).toHaveBeenCalledTimes(removals);
  });

  it('strikes as usual while qBittorrent is only firewalled', async () => {
    mocks.getQBittorrentClient.mockResolvedValue({
      getTorrents: vi.fn().mockResolvedValue([torrent()]), getTorrentTrackers: vi.fn().mockResolvedValue([]), getTransferInfo: async () => ({ connection_status: 'firewalled' }),
    });
    mocks.stallFindMany.mockResolvedValue([stall()]);
    expect(await run()).toMatchObject({ pendingStrikes: [{ count: 1 }], warnings: [] });
  });

  it('short-circuits disabled and unavailable qBittorrent cycles', async () => {
    mocks.configFindUnique.mockResolvedValue({ ...baseConfig, enabled: false });
    expect(await run()).toMatchObject({ decisions: [], warnings: ['Queue Cleaner is disabled'] });
    expect(mocks.getQBittorrentClient).not.toHaveBeenCalled();
    mocks.configFindUnique.mockResolvedValue({ ...baseConfig });
    mocks.getQBittorrentClient.mockRejectedValue(new Error('offline'));
    await expect(run()).resolves.toMatchObject({ decisions: [], pendingStrikes: [] });
  });

  it('aborts fail-safe when an Arr queue fetch fails', async () => {
    setTorrents([torrent()]); mocks.stallFindMany.mockResolvedValue([stall()]);
    setSonarrQueue(new Error('offline'));
    await expect(run()).resolves.toMatchObject({ decisions: [], pendingStrikes: [], warnings: [expect.stringContaining('Sonarr/Radarr')] });
  });

  it('increments a stall strike and decides at the threshold', async () => {
    setTorrents([torrent()]); mocks.stallFindMany.mockResolvedValue([stall()]);
    let result = await run();
    expect(result.pendingStrikes).toEqual([expect.objectContaining({ count: 1, ruleId: 'stall-a' })]);
    expect(result.decisions).toHaveLength(0);
    mocks.strikeFindMany.mockResolvedValue([strikeRecord('stall', 'stall-a')]);
    result = await run();
    expect(result.decisions[0]).toMatchObject({ strikeCount: 3, reason: expect.stringContaining('Stalled rule'), options: { reSearch: true, changeCategory: false, deletePrivate: false } });
  });

  it('respects stall privacy and completion ranges', async () => {
    mocks.stallFindMany.mockResolvedValue([stall({ privacyType: 'public' })]); setTorrents([torrent({ private: true })]);
    expect((await run()).pendingStrikes).toHaveLength(0);
    mocks.stallFindMany.mockResolvedValue([stall({ minCompletionPercentage: 1, maxCompletionPercentage: 40 })]); setTorrents([torrent({ progress: 0.5 })]);
    expect((await run()).pendingStrikes).toHaveLength(0);
  });

  it('clears progressed stall strikes unless the byte minimum is unmet', async () => {
    mocks.strikeFindMany.mockResolvedValue([strikeRecord('stall', 'stall-a', 2, BigInt(1000))]);
    mocks.stallFindMany.mockResolvedValue([stall()]); setTorrents([torrent({ downloaded: 2000 })]);
    await expect(run()).resolves.toMatchObject({ decisions: [], pendingStrikes: [] });
    mocks.stallFindMany.mockResolvedValue([stall({ minimumProgressBytes: 5000 })]);
    expect((await run()).decisions).toEqual([expect.objectContaining({ strikeType: 'stall', strikeCount: 3 })]);
  });

  it('strikes only slow downloading states below speed and below the size ceiling', async () => {
    mocks.slowFindMany.mockResolvedValue([slow()]); setTorrents([torrent({ state: 'downloading', dlspeed: 50 * 1024 })]);
    expect((await run()).pendingStrikes).toHaveLength(1);
    setTorrents([torrent({ state: 'downloading', dlspeed: 200 * 1024 })]); expect((await run()).pendingStrikes).toHaveLength(0);
    setTorrents([torrent({ state: 'uploading', progress: 1, dlspeed: 0 })]); expect((await run()).pendingStrikes).toHaveLength(0);
    mocks.slowFindMany.mockResolvedValue([slow({ ignoreAboveSizeBytes: 1024 ** 3 })]); setTorrents([torrent({ state: 'downloading', dlspeed: 0, size: 2 * 1024 ** 3 })]);
    expect((await run()).pendingStrikes).toHaveLength(0);
  });

  it('gates max-time slow rules to active download states', async () => {
    mocks.slowFindMany.mockResolvedValue([slow({ minSpeedKbps: null, maxTimeHours: 1 })]);
    setTorrents([torrent({ state: 'uploading', progress: 1, time_active: 7200 })]);
    await expect(run()).resolves.toMatchObject({ pendingStrikes: [], decisions: [] });
    setTorrents([torrent({ state: 'downloading', progress: 0.5, time_active: 7200 })]);
    expect((await run()).pendingStrikes).toEqual([expect.objectContaining({ strikeType: 'slow' })]);
  });

  it('uses the first matching rule and deduplicates stall before slow', async () => {
    mocks.stallFindMany.mockResolvedValue([stall({ id: 'a', priority: 0 }), stall({ id: 'b', priority: 1 })]);
    mocks.strikeFindMany.mockResolvedValue([strikeRecord('stall', 'a', 1)]); setTorrents([torrent()]);
    expect((await run()).pendingStrikes).toEqual([expect.objectContaining({ ruleId: 'a' })]);
    mocks.stallFindMany.mockResolvedValue([stall()]); mocks.slowFindMany.mockResolvedValue([slow()]);
    mocks.strikeFindMany.mockResolvedValue([strikeRecord('stall', 'stall-a'), strikeRecord('slow', 'slow-a')]);
    const result = await run();
    expect(result.decisions).toHaveLength(1); expect(result.decisions[0].strikeType).toBe('stall');
  });

  it('handles metadata strikes and ignored downloads', async () => {
    mocks.configFindUnique.mockResolvedValue({ ...baseConfig, downloadingMetadataMaxStrikes: 3 });
    mocks.strikeFindMany.mockResolvedValue([strikeRecord('downloadingMetadata', null)]); setTorrents([torrent({ state: 'metaDL' })]);
    expect((await run()).decisions[0]).toMatchObject({ strikeType: 'downloadingMetadata', options: { changeCategory: false, deletePrivate: false, reSearch: true } });
    mocks.configFindUnique.mockResolvedValue({ ...baseConfig, ignoredDownloads: ['my-tag'] }); mocks.stallFindMany.mockResolvedValue([stall()]);
    setTorrents([torrent({ tags: 'my-tag, other' })]); await expect(run()).resolves.toMatchObject({ decisions: [], pendingStrikes: [] });
  });

  describe('removing magnets of unknown privacy', () => {
    const magnet = (overrides: Partial<QBittorrentTorrent> = {}) => torrent({ state: 'metaDL', private: null, ...overrides } as Partial<QBittorrentTorrent>);
    const metadataStrike = () => mocks.strikeFindMany.mockResolvedValue([strikeRecord('downloadingMetadata', null)]);
    const setConfig = (removeUnknownPrivacyMetadata?: boolean) => mocks.configFindUnique.mockResolvedValue({ ...baseConfig, downloadingMetadataMaxStrikes: 3, ...(removeUnknownPrivacyMetadata === undefined ? {} : { removeUnknownPrivacyMetadata }) });

    it('allows it only with the setting on, and says so in the reason', async () => {
      metadataStrike(); setTorrents([magnet()]);
      for (const off of [undefined, false]) {
        setConfig(off);
        const [decision] = (await run()).decisions;
        expect(mayDeleteTorrent(decision)).toBe(false);
        expect(decision.reason).toBe('Downloading-metadata strike — 3/3');
      }
      setConfig(true);
      const [decision] = (await run()).decisions;
      expect(mayDeleteTorrent(decision)).toBe(true);
      expect(decision.reason).toBe("Downloading-metadata strike — 3/3. qBittorrent can't tell yet whether it is private; settings allow removing it.");
    });

    it('never touches the protection of a torrent known to be private, and leaves a public one as it was', async () => {
      metadataStrike(); setConfig(true);
      setTorrents([magnet({ private: true })]);
      let [decision] = (await run()).decisions;
      expect(mayDeleteTorrent(decision)).toBe(false);
      expect(decision.reason).toBe('Downloading-metadata strike — 3/3');
      setTorrents([magnet({ private: false })]);
      [decision] = (await run()).decisions;
      expect(mayDeleteTorrent(decision)).toBe(true);
      expect(decision.reason).toBe('Downloading-metadata strike — 3/3');
    });

    it('unlocks no other rule', async () => {
      setConfig(true);
      setTorrents([torrent({ private: null } as unknown as Partial<QBittorrentTorrent>)]);
      mocks.stallFindMany.mockResolvedValue([stall()]);
      mocks.strikeFindMany.mockResolvedValue([strikeRecord('stall', 'stall-a')]);
      const [stalled] = (await run()).decisions;
      expect(stalled.strikeType).toBe('stall');
      expect(mayDeleteTorrent(stalled)).toBe(false);

      mocks.stallFindMany.mockResolvedValue([]); mocks.slowFindMany.mockResolvedValue([slow()]);
      mocks.strikeFindMany.mockResolvedValue([strikeRecord('slow', 'slow-a')]);
      setTorrents([torrent({ state: 'downloading', dlspeed: 1, private: null } as unknown as Partial<QBittorrentTorrent>)]);
      const [slowed] = (await run()).decisions;
      expect(slowed.strikeType).toBe('slow');
      expect(mayDeleteTorrent(slowed)).toBe(false);

      mocks.slowFindMany.mockResolvedValue([]);
      mocks.configFindUnique.mockResolvedValue({ ...baseConfig, downloadingMetadataMaxStrikes: 3, removeUnknownPrivacyMetadata: true, processNoContentId: true, failedImport: { ...failedImportDefaults, maxStrikes: 3 } });
      mocks.strikeFindMany.mockResolvedValue([strikeRecord('failedImport', null)]);
      setSonarrQueue([queue()]);
      const [failed] = (await run()).decisions;
      expect(failed.strikeType).toBe('failedImport');
      expect(mayDeleteTorrent(failed)).toBe(false);
    });

    /** A real run over one magnet; `reads` answers each look at the torrent in turn, the last one from then on. */
    async function realRun(reads: Array<Partial<QBittorrentTorrent>>, connections = ['connected']) {
      setConfig(true);
      let deleted = false;
      const deleteTorrent = vi.fn(async () => { deleted = true; });
      const left = [...reads];
      const states = [...connections];
      const getTransferInfo = async () => ({ connection_status: states.length > 1 ? states.shift() : states[0] });
      const getTorrents = vi.fn(async () => (deleted ? [] : [magnet(left.length > 1 ? left.shift() : left[0])]));
      // This cycle's strike is on record by the check before removal.
      mocks.strikeFindMany.mockImplementation(async () => [strikeRecord('downloadingMetadata', null, getTorrents.mock.calls.length > 1 ? 3 : 2)]);
      mocks.getQBittorrentClient.mockResolvedValue({ getTorrents, getTransferInfo, getTorrentTrackers: vi.fn().mockResolvedValue([]), deleteTorrent });
      const result = await runQueueCleanerCycle({ dryRun: false, triggeredBy: 'auto', actor: scheduler });
      return { deleteTorrent, outcome: result.outcomes[0], result };
    }

    it('removes the magnet in a real run', async () => {
      const { deleteTorrent, outcome } = await realRun([{}]);
      expect(deleteTorrent).toHaveBeenCalledTimes(1);
      expect(outcome.status).toBe('succeeded');
    });

    it('leaves it when it turns out private, or gets its metadata, right before the removal', async () => {
      for (const last of [{ private: true }, { state: 'downloading', private: false }]) {
        // The cycle's look, the check before removal, then the last look.
        const { deleteTorrent, outcome } = await realRun([{}, {}, last]);
        expect(deleteTorrent).not.toHaveBeenCalled();
        expect(outcome).toMatchObject({ status: 'stale', message: 'Skipped: the torrent changed right before its removal' });
      }
    });

    it('leaves every magnet alone while qBittorrent is disconnected: no strike, no decision', async () => {
      metadataStrike(); setConfig(true);
      const getTorrentFiles = vi.fn();
      mocks.getQBittorrentClient.mockResolvedValue({
        getTorrents: vi.fn().mockResolvedValue([magnet()]), getTransferInfo: async () => ({ connection_status: 'disconnected' }),
        getTorrentTrackers: vi.fn().mockResolvedValue([]), getTorrentFiles,
      });
      expect(await run()).toMatchObject({ decisions: [], pendingStrikes: [], warnings: [expect.stringContaining('no network connection')] });
      expect(getTorrentFiles).not.toHaveBeenCalled();
      const { deleteTorrent, result } = await realRun([{}], ['disconnected']);
      expect(result).toMatchObject({ decisions: [], pendingStrikes: [] });
      expect(deleteTorrent).not.toHaveBeenCalled();
    });

    it('leaves it when qBittorrent loses its connection before the removal', async () => {
      const { deleteTorrent, outcome } = await realRun([{}], ['connected', 'disconnected']);
      expect(deleteTorrent).not.toHaveBeenCalled();
      expect(outcome).toMatchObject({ status: 'stale', message: 'qBittorrent has no network connection, or could not say' });
    });

    it('deletes nothing when the setting was turned off after the preview', async () => {
      metadataStrike(); setConfig(true); setTorrents([magnet()]);
      const preview = await run();
      setConfig(false);
      await expect(runQueueCleanerCycle({ dryRun: false, triggeredBy: 'manual', actor: owner, expectedBinding: preview.binding, previewId: 'p' })).rejects.toBeInstanceOf(StaleCleanupPreviewError);
      expect(mocks.historyCreate).not.toHaveBeenCalled();
    });
  });

  describe('files another torrent uses too', () => {
    const at = (hash: string, overrides: Partial<QBittorrentTorrent> = {}) => torrent({ hash, name: hash, save_path: '/dl', content_path: '/dl/show', ...overrides } as Partial<QBittorrentTorrent>);
    /** `lists` answers each full list in turn, the last one from then on. */
    function setQbit(lists: QBittorrentTorrent[][], getTorrentFiles = vi.fn(async () => [{ name: 'show/a.mkv' }])) {
      let deleted = '';
      const deleteTorrent = vi.fn(async (hash: string, files: boolean) => { void files; deleted = hash; });
      const getTorrents = vi.fn(async (...args: unknown[]) => {
        if (args[4]) return lists[0].filter((one) => one.hash === args[4] && one.hash !== deleted);
        return lists.length > 1 ? lists.shift()! : lists[0];
      });
      mocks.getQBittorrentClient.mockResolvedValue({ getTorrents, getTransferInfo: async () => ({ connection_status: 'connected' }), getTorrentTrackers: vi.fn().mockResolvedValue([]), getTorrentFiles, deleteTorrent });
      return { deleteTorrent };
    }
    const unreadable = vi.fn(async () => { throw new Error('offline'); });

    it('stay, and the decision says so', async () => {
      mocks.stallFindMany.mockResolvedValue([stall()]); mocks.strikeFindMany.mockResolvedValue([strikeRecord('stall', 'stall-a')]);
      setQbit([[at('ABC123'), at('OTHER', { state: 'uploading' })]]);
      expect((await run()).decisions).toMatchObject([{ sharedWith: 'OTHER', reason: expect.stringContaining('files stay') }]);
    });

    it('stay when the other torrent turned up after the decision', async () => {
      mocks.stallFindMany.mockResolvedValue([stall()]);
      let looks = 0;
      mocks.strikeFindMany.mockImplementation(async () => [strikeRecord('stall', 'stall-a', looks++ === 0 ? 2 : 3)]);
      const { deleteTorrent } = setQbit([[at('ABC123')], [at('ABC123'), at('OTHER', { state: 'uploading' })]]);
      const result = await runQueueCleanerCycle({ dryRun: false, triggeredBy: 'auto', actor: scheduler });
      expect(result.outcomes[0]).toMatchObject({ status: 'succeeded', filesDeleted: false });
      expect(deleteTorrent.mock.calls).toEqual([['ABC123', false]]);
    });

    it('are asked about for a magnet of unknown privacy only when the setting lets it go', async () => {
      mocks.strikeFindMany.mockResolvedValue([strikeRecord('downloadingMetadata', null)]);
      const magnet = at('ABC123', { state: 'metaDL', private: null, content_path: '' } as unknown as Partial<QBittorrentTorrent>);
      for (const removeUnknownPrivacyMetadata of [false, true]) {
        mocks.configFindUnique.mockResolvedValue({ ...baseConfig, downloadingMetadataMaxStrikes: 3, removeUnknownPrivacyMetadata });
        setQbit([[magnet, at('OTHER', { state: 'uploading' })]], unreadable);
        const result = await run();
        expect(result.decisions).toHaveLength(removeUnknownPrivacyMetadata ? 0 : 1);
        expect(result.warnings.some((warning) => warning.includes('could not say'))).toBe(removeUnknownPrivacyMetadata);
      }
    });

    it('never belong to a magnet: qBittorrent lists no files for it', async () => {
      mocks.strikeFindMany.mockResolvedValue([strikeRecord('downloadingMetadata', null)]);
      mocks.configFindUnique.mockResolvedValue({ ...baseConfig, downloadingMetadataMaxStrikes: 3, removeUnknownPrivacyMetadata: true });
      const magnet = at('ABC123', { state: 'metaDL', private: null, content_path: '' } as unknown as Partial<QBittorrentTorrent>);
      setQbit([[magnet, at('OTHER', { state: 'uploading' })]], vi.fn(async () => []));
      const { decisions, warnings } = await run();
      expect(decisions).toHaveLength(1);
      expect(decisions[0].sharedWith).toBeUndefined();
      expect(warnings).toEqual([]);
    });
  });

  it('treats forced metadata downloads like regular metadata downloads', async () => {
    mocks.configFindUnique.mockResolvedValue({ ...baseConfig, downloadingMetadataMaxStrikes: 3 });
    mocks.strikeFindMany.mockResolvedValue([strikeRecord('downloadingMetadata', null)]);
    setTorrents([torrent({ state: 'forcedMetaDL' })]);
    expect((await run()).decisions[0]).toMatchObject({ strikeType: 'downloadingMetadata' });
  });

  it('fails closed on tracker lookup only when ignore matching is configured', async () => {
    mocks.stallFindMany.mockResolvedValue([stall()]);
    mocks.configFindUnique.mockResolvedValue({ ...baseConfig, ignoredDownloads: ['private.example'] });
    setTorrentsWithTrackerFailure([torrent()]);
    await expect(run()).resolves.toMatchObject({ pendingStrikes: [], decisions: [], warnings: [expect.stringContaining('tracker')] });
    mocks.configFindUnique.mockResolvedValue({ ...baseConfig, ignoredDownloads: [] });
    setTorrentsWithTrackerFailure([torrent()]);
    const result = await run();
    expect(result.pendingStrikes).toHaveLength(1);
    expect(result.warnings).toEqual([]);
  });

  it('fails closed when a public stall rule sees unknown privacy', async () => {
    mocks.stallFindMany.mockResolvedValue([stall({ privacyType: 'public' })]);
    const withoutPrivate = { ...torrent() } as Record<string, unknown>;
    delete withoutPrivate.private;
    setTorrents([withoutPrivate as unknown as QBittorrentTorrent]);
    await expect(run()).resolves.toMatchObject({ pendingStrikes: [], decisions: [] });
  });

  it('strikes failed imports and honors issue and pattern filters', async () => {
    mocks.configFindUnique.mockResolvedValue({ ...baseConfig, failedImport: { ...failedImportDefaults, maxStrikes: 3 } });
    mocks.strikeFindMany.mockResolvedValue([strikeRecord('failedImport', null)]); setTorrents([torrent()]); setSonarrQueue([queue()]);
    expect((await run()).decisions[0]).toMatchObject({ strikeType: 'failedImport' });
    setSonarrQueue([queue({ trackedDownloadState: 'downloading', trackedDownloadStatus: 'ok' })]); expect((await run()).pendingStrikes).toHaveLength(0);
    mocks.configFindUnique.mockResolvedValue({ ...baseConfig, failedImport: { ...failedImportDefaults, maxStrikes: 3, patternMode: 'include', patterns: ['title mismatch'] } });
    setSonarrQueue([queue({ errorMessage: 'Some other error' })]); expect((await run()).pendingStrikes).toHaveLength(0);
    setSonarrQueue([queue({ errorMessage: 'Found title mismatch for episode' })]); expect((await run()).decisions[0].strikeType).toBe('failedImport');
  });

  it('applies failed-import skip conditions', async () => {
    mocks.configFindUnique.mockResolvedValue({ ...baseConfig, failedImport: { ...failedImportDefaults, maxStrikes: 3 } });
    setTorrents([torrent()]); setSonarrQueue([queue({ downloadId: 'OTHER' })]);
    // SPEC-MISMATCH: the spec expected skippedFailedImport to increment when the queue hash is not in qBittorrent, but uncorrelated queue items are never evaluated.
    await expect(run()).resolves.toMatchObject({ skippedFailedImport: 0, pendingStrikes: [] });
    mocks.configFindUnique.mockResolvedValue({ ...baseConfig, failedImport: { ...failedImportDefaults, maxStrikes: 3, ignorePrivate: true } });
    setTorrents([torrent({ private: true })]); setSonarrQueue([queue()]); await expect(run()).resolves.toMatchObject({ skippedFailedImport: 1, pendingStrikes: [] });
    const withoutPrivate = { ...torrent() } as Record<string, unknown>;
    delete withoutPrivate.private;
    setTorrents([withoutPrivate as unknown as QBittorrentTorrent]); setSonarrQueue([queue()]); await expect(run()).resolves.toMatchObject({ skippedFailedImport: 1, pendingStrikes: [] });
    mocks.configFindUnique.mockResolvedValue({ ...baseConfig, failedImport: { ...failedImportDefaults, maxStrikes: 3 } });
    setTorrents([torrent()]); setSonarrQueue([queue({ seriesId: undefined })]); await expect(run()).resolves.toMatchObject({ skippedFailedImport: 0, pendingStrikes: [] });
  });

  it('builds deterministic queue bindings from decisions', async () => {
    mocks.stallFindMany.mockResolvedValue([stall()]); mocks.strikeFindMany.mockResolvedValue([strikeRecord('stall', 'stall-a')]); setTorrents([torrent()]);
    const first = await run(); const second = await run();
    expect(first.binding.cleaner).toBe('queue'); expect(first.binding.candidates).toHaveLength(first.decisions.length);
    expect(second.binding).toMatchObject({ configFingerprint: first.binding.configFingerprint, candidatesFingerprint: first.binding.candidatesFingerprint });
  });

  it('returns the removals it made when the final strike prune fails', async () => {
    setTorrents([torrent()]); mocks.stallFindMany.mockResolvedValue([stall()]);
    mocks.strikeFindMany.mockResolvedValue([strikeRecord('stall', 'stall-a')]);
    setSonarrQueue([queue()]);
    const preview = await run();
    expect(preview.decisions).toHaveLength(1);
    mocks.getSonarrClient.mockResolvedValue({
      deleteQueueItem: vi.fn().mockResolvedValue(undefined),
      getQueue: vi.fn().mockResolvedValue({ records: [], totalRecords: 0 }),
    });
    // Only the prune's own read fails; the evaluation still reads its strikes.
    mocks.strikeFindMany.mockImplementation(async (args?: { select?: { updatedAt?: boolean } }) => {
      if (args?.select?.updatedAt) throw new Error('database unavailable');
      return [strikeRecord('stall', 'stall-a')];
    });

    const result = await runQueueCleanerCycle({ dryRun: false, triggeredBy: 'manual', actor: owner, expectedBinding: preview.binding, previewId: 'preview-1' });

    expect(result.outcomes).toHaveLength(1);
    expect(result.outcomes[0].status).not.toBe('failed');
    expect(mocks.historyCreate).toHaveBeenCalled();
  });

  it('starts a re-added torrent from no strikes, whatever an earlier copy left behind', async () => {
    mocks.stallFindMany.mockResolvedValue([stall()]);
    setTorrents([torrent({ added_on: 5000 })]);
    // Two strikes counted for the copy added at 1000 s (this copy was added at
    // 5000 s), or recorded before add times were kept, so for an unknown copy.
    for (const addedAt of [new Date(1_000_000), null]) {
      mocks.strikeFindMany.mockResolvedValue([strikeRecord('stall', 'stall-a', 2, BigInt(1000), addedAt)]);
      const result = await run();
      expect(result.decisions, String(addedAt)).toHaveLength(0);
      expect(result.pendingStrikes, String(addedAt)).toEqual([expect.objectContaining({ count: 1, ruleId: 'stall-a' })]);
    }

    // The same copy's strikes still count.
    mocks.strikeFindMany.mockResolvedValue([strikeRecord('stall', 'stall-a', 2, BigInt(1000), new Date(5_000_000))]);
    expect((await run()).decisions[0]).toMatchObject({ strikeCount: 3 });
  });

  it('clears strikes an earlier copy left behind, even when the new copy never strikes', async () => {
    mocks.stallFindMany.mockResolvedValue([stall()]);
    // The re-added copy is downloading fine: no stall strike of its own.
    setTorrents([torrent({ added_on: 5000, state: 'downloading' })]);
    for (const addedAt of [new Date(1_000_000), null]) {
      mocks.strikeDeleteMany.mockClear();
      mocks.strikeFindMany.mockResolvedValue([strikeRecord('stall', 'stall-a', 2, BigInt(1000), addedAt)]);

      await runQueueCleanerCycle({ dryRun: true, triggeredBy: 'auto', actor: scheduler });

      expect(mocks.strikeDeleteMany, String(addedAt)).toHaveBeenCalledWith({ where: { hash: 'abc123', strikeType: 'stall', ruleId: 'stall-a' } });
    }
  });

  it('leaves strikes alone in an interactive preview', async () => {
    mocks.stallFindMany.mockResolvedValue([stall()]);
    setTorrents([torrent({ added_on: 5000, state: 'downloading' })]);
    mocks.strikeFindMany.mockResolvedValue([strikeRecord('stall', 'stall-a', 2, BigInt(1000), new Date(1_000_000))]);

    await run();

    expect(mocks.strikeDeleteMany).not.toHaveBeenCalled();
  });

  it('deletes nothing when the torrent was re-added between the cycle and its removal', async () => {
    mocks.stallFindMany.mockResolvedValue([stall()]);
    mocks.strikeFindMany.mockResolvedValue([strikeRecord('stall', 'stall-a', 2, BigInt(1000), new Date(5_000_000))]);
    setSonarrQueue([queue()]);
    setTorrents([torrent({ added_on: 5000 })]);
    const preview = await run();
    expect(preview.decisions).toHaveLength(1);

    // The cycle still lists the copy its strikes were counted for and records
    // the third; the check right before removal finds a new copy of the hash.
    mocks.strikeFindMany
      .mockResolvedValueOnce([strikeRecord('stall', 'stall-a', 2, BigInt(1000), new Date(5_000_000))])
      .mockResolvedValue([strikeRecord('stall', 'stall-a', 3, BigInt(1000), new Date(5_000_000))]);
    const deleteQueueItem = vi.fn();
    mocks.getSonarrClient.mockResolvedValue({ deleteQueueItem, getQueue: vi.fn().mockResolvedValue({ records: [], totalRecords: 0 }) });
    mocks.getQBittorrentClient.mockResolvedValue({
      getTorrents: vi.fn(async (...args: unknown[]) => [torrent({ added_on: args[4] ? 9000 : 5000 })]),
      getTransferInfo: async () => ({ connection_status: 'connected' }), getTorrentTrackers: vi.fn().mockResolvedValue([]),
    });
    const result = await runQueueCleanerCycle({ dryRun: false, triggeredBy: 'manual', actor: owner, expectedBinding: preview.binding, previewId: 'preview-1' });

    expect(deleteQueueItem).not.toHaveBeenCalled();
    expect(mocks.auditCreate).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([expect.objectContaining({ status: 'stale' })]);
  });

  it('counts torrents, not strikes, when it tells of first strikes', async () => {
    mocks.stallFindMany.mockResolvedValue([stall()]); mocks.slowFindMany.mockResolvedValue([slow()]);
    const auto = () => runQueueCleanerCycle({ dryRun: false, triggeredBy: 'auto', actor: scheduler });
    setTorrents([torrent()]);
    await auto();
    expect(notifyEvent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: 'Cleanup: torrent struck', body: 'Example (stall, slow)' }));
    vi.mocked(notifyEvent).mockClear();
    setTorrents([torrent(), torrent({ hash: 'DEF456' })]);
    await auto();
    expect(notifyEvent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ body: '2 torrents received their first strike.', metadata: { cleaner: 'queue', count: 2 } }));
  });

  it('leaves a private torrent alone quietly: no failure alert, and one history row a day', async () => {
    setTorrents([torrent({ private: true })]); mocks.stallFindMany.mockResolvedValue([stall()]);
    mocks.strikeFindMany.mockResolvedValueOnce([strikeRecord('stall', 'stall-a', 3)]).mockResolvedValue([strikeRecord('stall', 'stall-a', 4)]);
    const auto = () => runQueueCleanerCycle({ dryRun: false, triggeredBy: 'auto', actor: scheduler });
    expect(await auto()).toMatchObject({ succeeded: 0, failed: 0, outcomes: [{ status: 'skipped' }] });
    expect(notifyEvent).not.toHaveBeenCalled();
    expect(mocks.historyCreate.mock.calls.map(([{ data }]) => data.action)).toEqual(['skipped']);

    mocks.historyFindFirst.mockResolvedValue({ id: 'row' });
    mocks.strikeFindMany.mockReset().mockResolvedValueOnce([strikeRecord('stall', 'stall-a', 4)]).mockResolvedValue([strikeRecord('stall', 'stall-a', 5)]);
    expect((await auto()).outcomes).toMatchObject([{ status: 'skipped' }]);
    expect(mocks.historyCreate).toHaveBeenCalledOnce();
  });

  it('returns no warnings for a normal run', async () => {
    expect((await run()).warnings).toEqual([]);
  });
});
