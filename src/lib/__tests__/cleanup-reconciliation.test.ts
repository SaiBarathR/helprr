import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueueItem } from '@/types';
import type { CleanupTorrent, DownloadDecision, LinkedArr, QueueDecision, SeedingRuleShape } from '@/lib/cleanup/types';

const mocks = vi.hoisted(() => ({
  getQBittorrentClient: vi.fn(),
  getSonarrClient: vi.fn(),
  getRadarrClient: vi.fn(),
  cleanupStrikeDeleteMany: vi.fn(),
  cleanupHistoryCreate: vi.fn(),
  auditCreate: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    cleanupStrike: { deleteMany: mocks.cleanupStrikeDeleteMany },
    cleanupHistory: { create: mocks.cleanupHistoryCreate },
    fileOperationAudit: { create: mocks.auditCreate },
  },
}));
vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));
vi.mock('@/lib/notification-service', () => ({ notifyEvent: vi.fn() }));
vi.mock('@/lib/service-helpers', () => ({
  getQBittorrentClient: mocks.getQBittorrentClient,
  // One qBittorrent, the default: the cleaners list every instance.
  getQBittorrentClients: async () => [{ connection: { id: 'q1', label: 'qBittorrent' }, client: await mocks.getQBittorrentClient() }],
  getSonarrClient: mocks.getSonarrClient,
  getRadarrClient: mocks.getRadarrClient,
  getSonarrClients: vi.fn(),
  getRadarrClients: vi.fn(),
  getLidarrClient: vi.fn(),
  getLidarrClients: vi.fn(),
}));

import { executeDownloadCleanerRemoval } from '@/lib/cleanup/download-cleaner';
import { executeQueueCleanerRemoval } from '@/lib/cleanup/queue-cleaner';
import { logger } from '@/lib/logger';

const owner = { id: 'user-1', username: 'owner' };
const manual = (previewId: string) => ({ triggeredBy: 'manual' as const, actor: owner, previewId });
const auto = { triggeredBy: 'auto' as const, actor: { id: null, username: 'system:cleanup-scheduler' } };
const auditRows = () => mocks.auditCreate.mock.calls.map(([arg]) => arg.data);

function torrent(overrides: Partial<CleanupTorrent> = {}): CleanupTorrent {
  return {
    hash: 'ABC123',
    qbitInstanceId: 'q1',
    name: 'Example torrent',
    size: 1024,
    progress: 1,
    ratio: 2,
    private: false,
    ...overrides,
  } as CleanupTorrent;
}

function queueLink(instanceId: string, id: number, source: LinkedArr['source'] = 'sonarr'): LinkedArr {
  return {
    source,
    instanceId,
    instanceLabel: instanceId,
    queueItem: { id, downloadId: 'ABC123' } as QueueItem,
    contentId: 10,
    title: `Queue ${id}`,
  };
}

const seedingRule: SeedingRuleShape = {
  id: 'rule-1',
  name: 'Seed complete',
  enabled: true,
  priority: 1,
  categories: [],
  trackerPatterns: [],
  tagsAny: [],
  tagsAll: [],
  privacyType: 'both',
  maxRatio: 1,
  minSeedTimeHours: 0,
  maxSeedTimeHours: -1,
  deleteSourceFiles: false,
  requireImportedConfirmation: false,
  isSystem: false,
};

describe('cleanup result reconciliation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.cleanupHistoryCreate.mockResolvedValue({});
    mocks.cleanupStrikeDeleteMany.mockResolvedValue({ count: 1 });
    mocks.auditCreate.mockResolvedValue({});
  });

  it('continues across Arr targets and records the observed partial result', async () => {
    const first = {
      deleteQueueItem: vi.fn().mockResolvedValue(undefined),
      getQueue: vi.fn().mockResolvedValue({ records: [], totalRecords: 0 }),
    };
    const second = {
      deleteQueueItem: vi.fn().mockRejectedValue(new Error('second Arr rejected deletion')),
      getQueue: vi.fn().mockResolvedValue({ records: [{ id: 202 }], totalRecords: 1 }),
    };
    mocks.getSonarrClient.mockResolvedValue(first);
    mocks.getRadarrClient.mockResolvedValue(second);
    mocks.getQBittorrentClient.mockResolvedValue({
      getTorrents: vi.fn().mockResolvedValue([]),
    });

    const links = [queueLink('sonarr-1', 101), queueLink('radarr-2', 202, 'radarr')];
    const decision: QueueDecision = {
      torrent: torrent(),
      strikeType: 'stall',
      ruleId: 'stall-1',
      ruleName: 'Stalled',
      strikeCount: 3,
      maxStrikes: 3,
      reason: 'Stalled for three cycles',
      linked: links[0],
      linkedAll: links,
      options: { changeCategory: false, deletePrivate: false, reSearch: false },
    };

    const outcome = await executeQueueCleanerRemoval(decision, manual('preview-1'));

    expect(first.deleteQueueItem).toHaveBeenCalledWith(101, { removeFromClient: true, blocklist: false, changeCategory: false });
    expect(second.deleteQueueItem).toHaveBeenCalledWith(202, { removeFromClient: false, blocklist: false, changeCategory: false });
    expect(outcome).toMatchObject({
      kind: 'failure',
      status: 'partial',
      action: 'removedFromClient',
      filesDeleted: true,
    });
    expect(outcome.targets).toEqual(expect.arrayContaining([
      expect.objectContaining({ instanceId: 'sonarr-1', after: 'absent' }),
      expect.objectContaining({ instanceId: 'radarr-2', after: 'present' }),
      expect.objectContaining({ target: 'qbittorrent', after: 'absent' }),
    ]));
    expect(mocks.cleanupHistoryCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        previewId: 'preview-1',
        outcomeStatus: 'partial',
        action: 'removedFromClient',
        actorUserId: 'user-1',
        actorUsername: 'owner',
      }),
    }));
    // One audit row per Arr removal call, each with its own observed result.
    // The torrent went with the first call, so that row carries qBittorrent's state.
    const rows = auditRows();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      userId: 'user-1', username: 'owner', service: 'SONARR', instanceId: 'sonarr-1', operation: 'REMOVE_QUEUE',
      mediaType: 'queue', mediaId: 101, mediaTitle: 'Example torrent', fileCount: 1, filesDeleted: true,
      success: true, errorMessage: null,
      details: {
        cleaner: 'queue', triggeredBy: 'manual', previewId: 'preview-1', hash: 'abc123',
        rule: { id: 'stall-1', name: 'Stalled', strikeType: 'stall' }, queueItemId: 101,
        removeFromClient: true, blocklist: false, changeCategory: false,
        before: 'present', after: 'absent', clientAfter: 'absent', callError: null,
      },
    });
    expect(rows[1]).toMatchObject({
      userId: 'user-1', service: 'RADARR', instanceId: 'radarr-2', operation: 'REMOVE_QUEUE', mediaId: 202,
      filesDeleted: false, success: false, errorMessage: 'second Arr rejected deletion',
      details: { queueItemId: 202, removeFromClient: false, after: 'present', clientAfter: null, callError: 'second Arr rejected deletion' },
    });
    for (const row of rows) expect(row.startedAt).toBeInstanceOf(Date);
  });

  it('audits a queue removal without an Arr link as a qBittorrent deletion', async () => {
    mocks.getQBittorrentClient.mockResolvedValue({
      deleteTorrent: vi.fn().mockResolvedValue(undefined),
      getTorrents: vi.fn().mockResolvedValue([{ hash: 'ABC123' }]),
    });
    const decision: QueueDecision = {
      torrent: torrent(),
      strikeType: 'downloadingMetadata',
      ruleId: null,
      ruleName: null,
      strikeCount: 3,
      maxStrikes: 3,
      reason: 'Stuck on metadata',
      linked: null,
      options: { changeCategory: false, deletePrivate: false, reSearch: false },
    };

    const outcome = await executeQueueCleanerRemoval(decision, auto);

    expect(outcome).toMatchObject({ kind: 'failure', status: 'failed' });
    expect(auditRows()).toEqual([expect.objectContaining({
      userId: null, username: 'system:cleanup-scheduler', service: 'QBITTORRENT', instanceId: 'q1',
      operation: 'DELETE_TORRENT', mediaType: 'torrent', filesDeleted: true, success: false,
      errorMessage: 'qBittorrent still reports the torrent after deletion',
      details: expect.objectContaining({ triggeredBy: 'auto', previewId: null, hash: 'abc123', deleteFiles: true, after: 'present', callError: null }),
    })]);
  });

  it('says in the audit and the history why a magnet of unknown privacy was removed', async () => {
    let listed = [{ hash: 'ABC123', state: 'metaDL', private: null }];
    mocks.getQBittorrentClient.mockResolvedValue({ deleteTorrent: vi.fn(async () => { listed = []; }), getTorrents: vi.fn(async () => listed) });
    const reason = "Stuck on metadata. qBittorrent can't tell yet whether it is private; settings allow removing it.";
    const outcome = await executeQueueCleanerRemoval({
      torrent: { ...torrent(), private: null } as unknown as QueueDecision['torrent'],
      strikeType: 'downloadingMetadata', ruleId: null, ruleName: null, strikeCount: 3, maxStrikes: 3, reason, linked: null,
      options: { changeCategory: false, deletePrivate: false, deleteUnknownPrivacy: true, reSearch: false },
    }, auto);
    expect(outcome.status).toBe('succeeded');
    expect(auditRows()[0]).toMatchObject({ operation: 'DELETE_TORRENT', success: true, details: { reason, private: null } });
  });

  it('asks no second app to delete a magnet that turned out private after the first call', async () => {
    let isPrivate: boolean | null = null;
    mocks.getQBittorrentClient.mockResolvedValue({ deleteTorrent: vi.fn(), getTorrents: vi.fn(async () => [{ hash: 'ABC123', state: 'metaDL', private: isPrivate }]) });
    const first = vi.fn(async () => { isPrivate = true; throw new Error('timeout'); });
    const second = vi.fn(async () => {});
    mocks.getSonarrClient.mockResolvedValue({ deleteQueueItem: first, getQueue: vi.fn().mockResolvedValue({ records: [], totalRecords: 0 }) });
    mocks.getRadarrClient.mockResolvedValue({ deleteQueueItem: second, getQueue: vi.fn().mockResolvedValue({ records: [{ id: 2 }], totalRecords: 1 }) });
    const links = [queueLink('s1', 1), queueLink('r1', 2, 'radarr')];
    const outcome = await executeQueueCleanerRemoval({
      torrent: { ...torrent(), private: null } as unknown as QueueDecision['torrent'],
      strikeType: 'downloadingMetadata', ruleId: null, ruleName: null, strikeCount: 3, maxStrikes: 3, reason: 'Stuck', linked: links[0], linkedAll: links,
      options: { changeCategory: false, deletePrivate: false, deleteUnknownPrivacy: true, reSearch: false },
    }, auto);
    expect(first).toHaveBeenCalledWith(1, expect.objectContaining({ removeFromClient: true }));
    // Not even without "remove from client": an app with Remove Failed on may delete what it blocklists.
    expect(second).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ status: 'partial', filesDeleted: false });
    expect(outcome.targets).toContainEqual(expect.objectContaining({ target: 'radarr', attempted: false, after: 'present' }));
  });

  describe('the last look at a magnet only the unknown-privacy setting unlocks', () => {
    const emptyQueue = () => vi.fn().mockResolvedValue({ records: [], totalRecords: 0 });
    const stuck = { hash: 'ABC123', state: 'metaDL', private: null };
    const remove = (links: LinkedArr[]) => executeQueueCleanerRemoval({
      torrent: { ...torrent(), private: null } as unknown as QueueDecision['torrent'],
      strikeType: 'downloadingMetadata', ruleId: null, ruleName: null, strikeCount: 3, maxStrikes: 3, reason: 'Stuck', linked: links[0] ?? null, linkedAll: links,
      options: { changeCategory: false, deletePrivate: false, deleteUnknownPrivacy: true, reSearch: false },
    }, auto);

    it.each([
      ['is private now', async () => [{ ...stuck, private: true }]],
      ['has its metadata now', async () => [{ ...stuck, state: 'downloading', private: false }]],
      ['is gone', async () => []],
      ['cannot be read', async () => { throw new Error('offline'); }],
    ])('asks nobody to delete one that %s', async (_, getTorrents) => {
      const deleteTorrent = vi.fn();
      const deleteQueueItem = vi.fn();
      mocks.getQBittorrentClient.mockResolvedValue({ deleteTorrent, getTorrents: vi.fn(getTorrents) });
      mocks.getSonarrClient.mockResolvedValue({ deleteQueueItem, getQueue: emptyQueue() });
      for (const links of [[], [queueLink('s1', 1)]]) expect((await remove(links)).status).toBe('stale');
      expect(deleteTorrent).not.toHaveBeenCalled();
      expect(deleteQueueItem).not.toHaveBeenCalled();
    });

    /** The first app's call, then qBittorrent answers `reads` in turn, the last one from then on. */
    function setReads(reads: Array<unknown[] | Error>) {
      mocks.getQBittorrentClient.mockResolvedValue({ getTorrents: vi.fn(async () => {
        const read = reads.length > 1 ? reads.shift()! : reads[0];
        if (read instanceof Error) throw read;
        return read;
      }) });
    }

    it('still clears the second app\'s queue when the first call removed the torrent', async () => {
      setReads([[stuck], new Error('offline'), []]);
      const second = vi.fn(async () => {});
      mocks.getSonarrClient.mockResolvedValue({ deleteQueueItem: vi.fn(), getQueue: emptyQueue() });
      mocks.getRadarrClient.mockResolvedValue({ deleteQueueItem: second, getQueue: emptyQueue() });
      await remove([queueLink('s1', 1), queueLink('r1', 2, 'radarr')]);
      expect(second).toHaveBeenCalledTimes(1);
    });

    it('reads the queue of an app it did not ask, so a removal that worked is not called partial', async () => {
      setReads([[stuck], new Error('offline'), new Error('offline'), []]);
      const deleteQueueItem = vi.fn();
      mocks.getSonarrClient.mockResolvedValue({ deleteQueueItem, getQueue: emptyQueue() });
      const outcome = await remove([queueLink('s1', 1), queueLink('s1', 2)]);
      expect(deleteQueueItem).toHaveBeenCalledTimes(1);
      expect(outcome.targets).toContainEqual(expect.objectContaining({ queueItemId: 2, attempted: false, after: 'absent' }));
      expect(outcome.status).toBe('succeeded');
    });
  });

  it('says a skipped torrent of unknown privacy is not known to be private', async () => {
    const outcome = await executeQueueCleanerRemoval({
      torrent: { ...torrent(), private: null } as unknown as QueueDecision['torrent'],
      strikeType: 'downloadingMetadata', ruleId: null, ruleName: null, strikeCount: 3, maxStrikes: 3, reason: 'Stuck', linked: null,
      options: { changeCategory: false, deletePrivate: false, reSearch: false },
    }, auto);
    expect(outcome).toMatchObject({ status: 'skipped', message: "Skipped: qBittorrent hasn't said whether this torrent is private" });
  });

  it('marks a qBittorrent deletion partial when its final state cannot be read', async () => {
    const qbit = {
      deleteTorrent: vi.fn().mockRejectedValue(new Error('delete timed out')),
      getTorrents: vi.fn().mockRejectedValue(new Error('inspection unavailable')),
    };
    mocks.getQBittorrentClient.mockResolvedValue(qbit);
    const decision: DownloadDecision = {
      torrent: torrent(),
      rule: seedingRule,
      reason: 'Ratio reached',
      seedingHours: 4,
      removalKind: 'seeding',
    };

    const outcome = await executeDownloadCleanerRemoval(decision, manual('preview-2'));

    expect(outcome).toMatchObject({ kind: 'failure', status: 'partial', action: 'failed', filesDeleted: false });
    expect(auditRows()).toEqual([expect.objectContaining({
      userId: 'user-1', service: 'QBITTORRENT', operation: 'DELETE_TORRENT', filesDeleted: false, success: false,
      errorMessage: 'delete timed out; inspection unavailable',
      details: expect.objectContaining({ previewId: 'preview-2', hash: 'abc123', after: 'unknown', callError: 'delete timed out' }),
    })]);
    expect(mocks.cleanupStrikeDeleteMany).not.toHaveBeenCalled();
    expect(mocks.cleanupHistoryCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ previewId: 'preview-2', outcomeStatus: 'partial', action: 'failed' }),
    }));
  });

  it('treats an upstream timeout as success when absence is independently confirmed', async () => {
    const qbit = {
      deleteTorrent: vi.fn().mockRejectedValue(new Error('response timed out')),
      getTorrents: vi.fn().mockResolvedValue([]),
    };
    mocks.getQBittorrentClient.mockResolvedValue(qbit);
    const decision: DownloadDecision = {
      torrent: torrent(),
      rule: seedingRule,
      reason: 'Ratio reached',
      seedingHours: 4,
      removalKind: 'seeding',
    };

    const outcome = await executeDownloadCleanerRemoval(decision, manual('preview-3'));

    expect(outcome).toMatchObject({ kind: 'success', status: 'succeeded', action: 'removedFromClient' });
    expect(mocks.cleanupStrikeDeleteMany).toHaveBeenCalledWith({ where: { hash: 'abc123' } });
    // The torrent is gone, so the row says so, and keeps the error the call returned.
    expect(auditRows()).toEqual([expect.objectContaining({
      success: true, errorMessage: null,
      details: expect.objectContaining({ after: 'absent', callError: 'response timed out' }),
    })]);
  });

  // By the time the history row is written the torrent is gone. Letting the
  // write's failure escape made the cycle report the removal as failed, with no
  // files deleted, and send a failure notification for it.
  describe('when the history row cannot be written', () => {
    beforeEach(() => {
      mocks.cleanupHistoryCreate.mockRejectedValue(new Error('database unavailable'));
    });

    it('still reports a download removal that happened', async () => {
      mocks.getQBittorrentClient.mockResolvedValue({
        deleteTorrent: vi.fn().mockResolvedValue(undefined),
        getTorrents: vi.fn().mockResolvedValue([]),
      });
      const decision: DownloadDecision = {
        torrent: torrent(),
        rule: { ...seedingRule, deleteSourceFiles: true },
        reason: 'Ratio reached',
        seedingHours: 4,
        removalKind: 'seeding',
      };

      const outcome = await executeDownloadCleanerRemoval(decision, auto);

      expect(outcome).toMatchObject({ kind: 'success', status: 'succeeded', action: 'removedFromClient', filesDeleted: true });
      expect(logger.error).toHaveBeenCalledWith(
        'Cleanup history write failed',
        expect.objectContaining({ hash: 'abc123', action: 'removedFromClient' }),
        expect.anything(),
      );
    });

    it('still reports a queue removal that happened', async () => {
      const sonarr = {
        deleteQueueItem: vi.fn().mockResolvedValue(undefined),
        getQueue: vi.fn().mockResolvedValue({ records: [], totalRecords: 0 }),
      };
      mocks.getSonarrClient.mockResolvedValue(sonarr);
      mocks.getQBittorrentClient.mockResolvedValue({ getTorrents: vi.fn().mockResolvedValue([]) });
      const link = queueLink('sonarr-1', 101);
      const decision: QueueDecision = {
        torrent: torrent(),
        strikeType: 'stall',
        ruleId: 'stall-1',
        ruleName: 'Stalled',
        strikeCount: 3,
        maxStrikes: 3,
        reason: 'Stalled for three cycles',
        linked: link,
        linkedAll: [link],
        options: { changeCategory: false, deletePrivate: false, reSearch: false },
      };

      const outcome = await executeQueueCleanerRemoval(decision, auto);

      expect(sonarr.deleteQueueItem).toHaveBeenCalledOnce();
      expect(outcome).toMatchObject({ kind: 'success', status: 'succeeded', action: 'removedFromClient' });
      expect(logger.error).toHaveBeenCalledWith(
        'Cleanup history write failed',
        expect.objectContaining({ hash: 'abc123', action: 'removedFromClient' }),
        expect.anything(),
      );
    });
  });

  it('audits a confirmed deletion even when strike cleanup then fails', async () => {
    mocks.cleanupStrikeDeleteMany.mockRejectedValue(new Error('database unavailable'));
    mocks.getQBittorrentClient.mockResolvedValue({
      deleteTorrent: vi.fn().mockResolvedValue(undefined),
      getTorrents: vi.fn().mockResolvedValue([]),
    });
    const decision: DownloadDecision = {
      torrent: torrent(),
      rule: seedingRule,
      reason: 'Ratio reached',
      seedingHours: 4,
      removalKind: 'seeding',
    };

    await executeDownloadCleanerRemoval(decision, manual('preview-5')).catch(() => {});

    expect(auditRows()).toEqual([expect.objectContaining({ userId: 'user-1', success: true })]);
  });

  describe('when strike cleanup fails after a confirmed deletion', () => {
    beforeEach(() => {
      mocks.cleanupStrikeDeleteMany.mockRejectedValue(new Error('database unavailable'));
    });

    it('still reports and records a download removal', async () => {
      mocks.getQBittorrentClient.mockResolvedValue({
        deleteTorrent: vi.fn().mockResolvedValue(undefined),
        getTorrents: vi.fn().mockResolvedValue([]),
      });
      const decision: DownloadDecision = {
        torrent: torrent(),
        rule: seedingRule,
        reason: 'Ratio reached',
        seedingHours: 4,
        removalKind: 'seeding',
      };

      const outcome = await executeDownloadCleanerRemoval(decision, auto);

      expect(outcome).toMatchObject({ kind: 'success', status: 'succeeded', action: 'removedFromClient' });
      expect(mocks.cleanupHistoryCreate).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ outcomeStatus: 'succeeded' }),
      }));
      expect(logger.warn).toHaveBeenCalledWith(
        'Could not clear strikes after a removal',
        expect.objectContaining({ hash: 'abc123' }),
        expect.anything(),
      );
    });

    it('still reports and records a queue removal', async () => {
      mocks.getSonarrClient.mockResolvedValue({
        deleteQueueItem: vi.fn().mockResolvedValue(undefined),
        getQueue: vi.fn().mockResolvedValue({ records: [], totalRecords: 0 }),
      });
      mocks.getQBittorrentClient.mockResolvedValue({ getTorrents: vi.fn().mockResolvedValue([]) });
      const link = queueLink('sonarr-1', 101);
      const decision: QueueDecision = {
        torrent: torrent(),
        strikeType: 'stall',
        ruleId: 'stall-1',
        ruleName: 'Stalled',
        strikeCount: 3,
        maxStrikes: 3,
        reason: 'Stalled for three cycles',
        linked: link,
        linkedAll: [link],
        options: { changeCategory: false, deletePrivate: false, reSearch: false },
      };

      const outcome = await executeQueueCleanerRemoval(decision, auto);

      expect(outcome).toMatchObject({ kind: 'success', status: 'succeeded', action: 'removedFromClient' });
      expect(mocks.cleanupHistoryCreate).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ outcomeStatus: 'succeeded' }),
      }));
      expect(logger.warn).toHaveBeenCalledWith(
        'Could not clear strikes after a removal',
        expect.objectContaining({ hash: 'abc123' }),
        expect.anything(),
      );
    });
  });

  describe('when the audit row cannot be written', () => {
    it('logs it and still reports the removal that happened', async () => {
      mocks.auditCreate.mockRejectedValue(new Error('database unavailable'));
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      mocks.getQBittorrentClient.mockResolvedValue({
        deleteTorrent: vi.fn().mockResolvedValue(undefined),
        getTorrents: vi.fn().mockResolvedValue([]),
      });
      const decision: DownloadDecision = {
        torrent: torrent(),
        rule: { ...seedingRule, deleteSourceFiles: true },
        reason: 'Ratio reached',
        seedingHours: 4,
        removalKind: 'seeding',
      };

      const outcome = await executeDownloadCleanerRemoval(decision, manual('preview-4'));

      expect(outcome).toMatchObject({ kind: 'success', status: 'succeeded', action: 'removedFromClient', filesDeleted: true });
      expect(consoleError).toHaveBeenCalledWith('[FileAudit] Failed to write audit row:', expect.any(Error));
      expect(mocks.cleanupHistoryCreate).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ outcomeStatus: 'succeeded', actorUsername: 'owner' }),
      }));
      consoleError.mockRestore();
    });
  });

  describe('a stalled torrent whose files another torrent uses', () => {
    const shared = (links: LinkedArr[]): QueueDecision => ({
      torrent: torrent(), strikeType: 'stall', ruleId: 'stall-1', ruleName: 'Stalled', strikeCount: 3, maxStrikes: 3,
      reason: 'Stalled for three cycles', linked: links[0] ?? null, linkedAll: links, sharedWith: 'Other torrent',
      options: { changeCategory: false, deletePrivate: false, reSearch: false },
    });
    function setQbit() {
      let present = true;
      const deleteTorrent = vi.fn(async () => { present = false; });
      mocks.getQBittorrentClient.mockResolvedValue({ deleteTorrent, getTorrents: vi.fn(async () => (present ? [torrent()] : [])) });
      return deleteTorrent;
    }

    it('is removed without its files', async () => {
      const deleteTorrent = setQbit();
      const outcome = await executeQueueCleanerRemoval(shared([]), manual('preview-1'));
      expect(deleteTorrent).toHaveBeenCalledWith('ABC123', false);
      expect(outcome).toMatchObject({ status: 'succeeded', action: 'removedFromClient', filesDeleted: false, message: expect.stringContaining('the files stay') });
      expect(auditRows()).toMatchObject([{ operation: 'DELETE_TORRENT', filesDeleted: false, details: { deleteFiles: false, filesSharedWith: 'Other torrent' } }]);
    });

    it('is left alone when it was only unlocked by the unknown-privacy setting and turns out private', async () => {
      const deleteTorrent = vi.fn();
      const deleteQueueItem = vi.fn();
      mocks.getQBittorrentClient.mockResolvedValue({ deleteTorrent, getTorrents: vi.fn(async () => [{ hash: 'ABC123', state: 'metaDL', private: true }]) });
      mocks.getSonarrClient.mockResolvedValue({ deleteQueueItem });
      for (const links of [[], [queueLink('sonarr-1', 101)]]) {
        const decision = shared(links);
        const outcome = await executeQueueCleanerRemoval({
          ...decision, strikeType: 'downloadingMetadata', torrent: { ...decision.torrent, private: null } as unknown as QueueDecision['torrent'],
          options: { ...decision.options, deleteUnknownPrivacy: true },
        }, manual('preview-1'));
        expect(outcome.status).toBe('stale');
      }
      expect(deleteTorrent).not.toHaveBeenCalled();
      expect(deleteQueueItem).not.toHaveBeenCalled();
    });

    it('never goes through an Arr\'s "remove from client", which deletes the files', async () => {
      const deleteTorrent = setQbit();
      const deleteQueueItem = vi.fn().mockResolvedValue(undefined);
      mocks.getSonarrClient.mockResolvedValue({ deleteQueueItem, getQueue: vi.fn().mockResolvedValue({ records: [], totalRecords: 0 }) });
      const outcome = await executeQueueCleanerRemoval(shared([queueLink('sonarr-1', 101)]), manual('preview-1'));
      expect(deleteQueueItem).toHaveBeenCalledWith(101, { removeFromClient: false, blocklist: false, changeCategory: false });
      expect(deleteTorrent).toHaveBeenCalledWith('ABC123', false);
      expect(outcome).toMatchObject({ status: 'succeeded', action: 'removedFromClient', filesDeleted: false });
      expect(auditRows().map((row) => [row.operation, row.filesDeleted])).toEqual([['DELETE_TORRENT', false], ['REMOVE_QUEUE', false]]);
      expect(deleteTorrent.mock.invocationCallOrder[0]).toBeLessThan(deleteQueueItem.mock.invocationCallOrder[0]);
    });

    it('leaves the Arr alone while the torrent is still there, or its "Remove Failed" could take the files', async () => {
      const deleteQueueItem = vi.fn();
      mocks.getQBittorrentClient.mockResolvedValue({
        deleteTorrent: vi.fn().mockRejectedValue(new Error('refused')),
        getTorrents: vi.fn(async () => [torrent()]),
      });
      mocks.getSonarrClient.mockResolvedValue({ deleteQueueItem, getQueue: vi.fn().mockResolvedValue({ records: [{ id: 101 }], totalRecords: 1 }) });
      const outcome = await executeQueueCleanerRemoval(shared([queueLink('sonarr-1', 101)]), manual('preview-1'));
      expect(deleteQueueItem).not.toHaveBeenCalled();
      expect(outcome).toMatchObject({ kind: 'failure', status: 'failed', action: 'failed', filesDeleted: false });
    });

    it('is removed for a season pack, where the first episode\'s delete takes the others out of the queue', async () => {
      const deleteTorrent = setQbit();
      const deleteQueueItem = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValue(new Error('404'));
      mocks.getSonarrClient.mockResolvedValue({ deleteQueueItem, getQueue: vi.fn().mockResolvedValue({ records: [], totalRecords: 0 }) });
      const outcome = await executeQueueCleanerRemoval(shared([queueLink('sonarr-1', 101), queueLink('sonarr-1', 102)]), manual('preview-1'));
      expect(deleteTorrent).toHaveBeenCalledExactlyOnceWith('ABC123', false);
      expect(outcome).toMatchObject({ status: 'succeeded', action: 'removedFromClient', filesDeleted: false });
    });
  });
});
