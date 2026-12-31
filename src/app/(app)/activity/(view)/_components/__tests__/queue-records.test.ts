import { describe, expect, it } from 'vitest';
import {
  appNameFor,
  bulkGrabOutcome,
  canManualImport,
  downloadSiblings,
  episodeLabel,
  formatBytes,
  getQueueCustomFormats,
  getQueueItemQuality,
  getQueueMediaHref,
  groupQueueByDownload,
  isPendingRelease,
  manualImportHref,
  packNoun,
  queueRecordKey,
  QUEUE_REMOVAL_BATCH_SIZE,
  queueRemovalBatches,
  queueRemovalDelta,
  statusColor,
  statusLabel,
  uniqueQueueRecords,
  type QueueRecord,
  torrentHashes,
} from '../queue-records';

const record = (extra: Record<string, unknown> = {}) => ({
  id: 1, title: 'Release', status: 'downloading', trackedDownloadState: 'downloading', trackedDownloadStatus: 'ok',
  downloadId: 'HASH1', source: 'sonarr', size: 100, sizeleft: 50, ...extra,
}) as unknown as QueueRecord;

describe('queue record labels', () => {
  it('names an import problem or a failed download before the client status', () => {
    expect(statusLabel(record({ trackedDownloadState: 'importBlocked', status: 'paused' }))).toBe('MANUAL IMPORT');
    expect(statusLabel(record({ trackedDownloadState: 'importPending', trackedDownloadStatus: 'warning' }))).toBe('MANUAL IMPORT');
    expect(statusLabel(record({ trackedDownloadState: 'failedPending' }))).toBe('DOWNLOAD FAILED');
  });

  it('lets the client status win over a tracked state of downloading', () => {
    expect(statusLabel(record({ status: 'paused' }))).toBe('PAUSED');
    expect(statusLabel(record({ status: 'queued' }))).toBe('QUEUED');
    expect(statusLabel(record({ status: 'delay' }))).toBe('DELAYED');
    expect(statusLabel(record())).toBe('DOWNLOADING');
    expect(statusLabel(record({ trackedDownloadState: 'importPending' }))).toBe('IMPORT PENDING');
    expect(statusLabel(record({ trackedDownloadState: undefined, status: 'completed' }))).toBe('COMPLETED');
    expect(statusLabel(record({ trackedDownloadState: 'ignored', status: 'warning' }))).toBe('IGNORED');
    expect(statusLabel(record({ trackedDownloadState: undefined, status: undefined }))).toBe('UNKNOWN');
  });

  it('colours a badge by the tracked status first: a warning, then an error, then the client status', () => {
    expect(statusColor('failed', 'warning')).toContain('text-orange-500');
    expect(statusColor('completed', 'error')).toContain('text-red-500');
    expect(statusColor('warning')).toContain('text-orange-500');
    expect(statusColor('failed')).toContain('text-red-500');
    expect(statusColor('imported', 'ok')).toContain('text-green-500');
    expect(statusColor('downloading')).toContain('text-blue-500');
    expect(statusColor('delay')).toContain('text-yellow-500');
    expect(statusColor('paused')).toContain('text-muted-foreground');
  });

  it('names what a pack holds, and the app behind a record', () => {
    expect([packNoun('lidarr'), packNoun('sonarr'), packNoun('radarr'), packNoun(undefined)]).toEqual(['tracks', 'episodes', 'items', 'items']);
    expect([appNameFor('radarr'), appNameFor('lidarr'), appNameFor('sonarr'), appNameFor(undefined)]).toEqual(['Radarr', 'Lidarr', 'Sonarr', 'Sonarr']);
  });

  it('formats sizes, quality, custom formats and episode labels', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(5 * 1024 ** 3)).toBe('5 GB');
    expect(getQueueItemQuality(record({ quality: { quality: { name: 'WEBDL-1080p' } } }))).toBe('WEBDL-1080p');
    expect(getQueueItemQuality(record({ movie: { movieFile: { quality: { quality: { name: 'Bluray-2160p' } } } } }))).toBe('Bluray-2160p');
    expect(getQueueCustomFormats(record({ customFormats: [{ name: 'HDR' }, { name: '' }, { name: 'DV' }] }))).toBe('HDR, DV');
    expect(getQueueCustomFormats(record({ customFormats: [] }))).toBeUndefined();
    expect(episodeLabel(record({ episode: { seasonNumber: 2, episodeNumber: 5 } }))).toBe('S02E05');
    expect(episodeLabel(record({ seasonNumber: 0, episodeNumber: 3 }))).toBe('S00E03');
    expect(episodeLabel(record({ episodeNumber: 7 }))).toBe('E07');
    expect(episodeLabel(record())).toBe('');
  });
});

describe('queue record links', () => {
  it('links the most specific page it knows, on the record\'s instance', () => {
    expect(getQueueMediaHref(record({ seriesId: 4, seasonNumber: 1, episodeId: 9, instanceId: 'i2' }))).toBe('/series/4/season/1/episode/9?instance=i2');
    expect(getQueueMediaHref(record({ series: { id: 4 }, episode: { seasonNumber: 2 } }))).toBe('/series/4/season/2');
    expect(getQueueMediaHref(record({ seriesId: 4, seasonNumber: 0, episodeId: 9 }))).toBe('/series/4/season/0/episode/9');
    expect(getQueueMediaHref(record({ series: { id: 4 }, episode: { seasonNumber: 0 } }))).toBe('/series/4/season/0');
    expect(getQueueMediaHref(record({ source: 'radarr', movie: { id: 12 } }))).toBe('/movies/12');
    expect(getQueueMediaHref(record({ source: 'lidarr', albumId: 3, artistId: 8 }))).toBe('/music/album/3');
    expect(getQueueMediaHref(record({ source: 'lidarr', artist: { id: 8 } }))).toBe('/music/8');
    expect(getQueueMediaHref(record())).toBeNull();
  });

  it('opens the manual import page for this download, and only for Sonarr or Radarr', () => {
    const href = manualImportHref(record({ source: 'radarr', title: 'Film (2024)', movieId: 12, instanceId: 'i2' }));
    expect(href.startsWith('/activity/import?')).toBe(true);
    expect(Object.fromEntries(new URLSearchParams(href.split('?')[1]))).toEqual({
      downloadId: 'HASH1', source: 'radarr', title: 'Film (2024)', movieId: '12', instanceId: 'i2',
    });
    expect(new URLSearchParams(manualImportHref(record({ source: undefined, seriesId: 4 })).split('?')[1]).get('source')).toBe('sonarr');
    const blocked = { trackedDownloadState: 'importBlocked' };
    expect(canManualImport(record(blocked))).toBe(true);
    expect(canManualImport(record({ ...blocked, source: 'radarr' }))).toBe(true);
    expect(canManualImport(record({ ...blocked, source: 'lidarr' }))).toBe(true);
    expect(canManualImport(record())).toBe(false);
  });
});

describe('queue record grouping', () => {
  it('groups a season pack by download on its own source and instance, in arrival order', () => {
    const items = [
      record({ id: 1, downloadId: 'PACK' }),
      record({ id: 2, downloadId: undefined }),
      record({ id: 3, downloadId: 'PACK' }),
      record({ id: 4, downloadId: 'PACK', instanceId: 'other' }),
      record({ id: 5, downloadId: 'PACK', source: 'radarr' }),
    ];
    const groups = groupQueueByDownload(items);
    expect(groups.map((g) => [g.items.map((i) => i.id), g.rep.id, g.isPack])).toEqual([
      [[1, 3], 1, true],
      [[2], 2, false],
      [[4], 4, false],
      [[5], 5, false],
    ]);
    expect(new Set(groups.map((g) => g.key)).size).toBe(groups.length);
    expect(downloadSiblings(items, items[2]).map((i) => i.id)).toEqual([1, 3]);
    expect(downloadSiblings(items, items[1]).map((i) => i.id)).toEqual([2]);
  });

  it('keys a record by source, instance and id, and drops repeats', () => {
    expect(queueRecordKey({ id: 7 })).toBe('||7');
    expect(queueRecordKey({ source: 'radarr', instanceId: 'i2', id: 7 })).toBe('radarr|i2|7');
    const records = [record({ id: 7 }), record({ id: 7, source: 'radarr' }), record({ id: 7 }), record({ id: 7, instanceId: 'i2' })];
    expect(uniqueQueueRecords(records)).toEqual([records[0], records[1], records[3]]);
  });

  it('counts the records a removal takes off the badge, and those needing attention', () => {
    expect(queueRemovalDelta([
      record(),
      record({ trackedDownloadState: 'importBlocked' }),
      record({ trackedDownloadState: 'failed' }),
      record({ trackedDownloadState: 'importPending', trackedDownloadStatus: 'ok' }),
    ])).toEqual({ count: 4, attention: 2 });
  });
});

describe('isPendingRelease', () => {
  it('is a release the *arr holds back, as its own queue offers Grab for', () => {
    expect(isPendingRelease({ status: 'delay' } as QueueRecord)).toBe(true);
    expect(isPendingRelease({ status: 'downloadClientUnavailable' } as QueueRecord)).toBe(true);
    expect(isPendingRelease({ status: 'fallback' } as QueueRecord)).toBe(true);
    expect(isPendingRelease({ status: 'downloading' } as QueueRecord)).toBe(false);
    expect(isPendingRelease({ status: 'queued' } as QueueRecord)).toBe(false);
  });
});

describe('queueRemovalBatches', () => {
  const rec = (id: number, source: string, instanceId: string) => ({ id, source, instanceId }) as QueueRecord;
  const ids = (chunk: QueueRecord[]) => chunk.map((item) => item.id);

  it('groups records per source and instance', () => {
    const batches = queueRemovalBatches([rec(1, 'sonarr', 's1'), rec(2, 'radarr', 'r1'), rec(3, 'sonarr', 's1'), rec(1, 'sonarr', 's2')]);
    expect(batches.map((batch) => [batch.source, batch.instanceId, batch.chunks.map(ids)])).toEqual([
      ['sonarr', 's1', [[1, 3]]],
      ['radarr', 'r1', [[2]]],
      ['sonarr', 's2', [[1]]],
    ]);
  });

  it('splits an instance with more than the route accepts into chunks of 1000', () => {
    const many = Array.from({ length: 2001 }, (_, i) => rec(i, 'sonarr', 's1'));
    const batches = queueRemovalBatches([...many, rec(7, 'radarr', 'r1')]);
    expect(QUEUE_REMOVAL_BATCH_SIZE).toBe(1000);
    expect(batches.map((batch) => [batch.instanceId, batch.chunks.map((chunk) => chunk.length)])).toEqual([
      ['s1', [1000, 1000, 1]], ['r1', [1]],
    ]);
    expect(batches[0].chunks.flatMap(ids)).toEqual(many.map((item) => item.id));
  });
});

describe('groupQueueByDownload: records without a download id', () => {
  it('keeps the same queue id on two instances apart, so one selection never removes both', () => {
    const pending = (instanceId: string) => ({ id: 77, source: 'radarr', instanceId, downloadId: '' }) as QueueRecord;
    const groups = groupQueueByDownload([pending('rad-1080'), pending('rad-4k')]);
    expect(groups).toHaveLength(2);
    expect(groups.map((group) => group.items.length)).toEqual([1, 1]);
  });
});

describe('bulkGrabOutcome', () => {
  it.each([
    [{ grabbed: 1, notGrabbed: 0, unknown: 0, skipped: 0 }, 'success', 'Sent 1 release to the download client.'],
    [{ grabbed: 2, notGrabbed: 0, unknown: 0, skipped: 3 }, 'success', 'Sent 2 releases to the download client. 3 not pending, skipped.'],
    [{ grabbed: 0, notGrabbed: 0, unknown: 0, skipped: 1 }, 'warning', 'Nothing sent: the release is no longer pending.'],
    [{ grabbed: 0, notGrabbed: 0, unknown: 0, skipped: 2 }, 'warning', 'Nothing sent: the 2 releases are no longer pending.'],
    [{ grabbed: 0, notGrabbed: 2, unknown: 0, skipped: 0 }, 'error', 'Failed to grab 2 releases.'],
    [{ grabbed: 1, notGrabbed: 1, unknown: 1, skipped: 0 }, 'warning', 'Sent 1 of 3 releases. 1 could not be sent. 1 may not have been sent: check the queue.'],
    [{ grabbed: 0, notGrabbed: 0, unknown: 2, skipped: 0 }, 'warning', '2 may not have been sent: check the queue.'],
  ] as const)('%o → %s', (tally, tone, message) => {
    expect(bulkGrabOutcome(tally)).toEqual({ tone, message });
  });
});

it('names the torrents of a selection once each, in the same order however the queue is sorted', () => {
  const record = (id: number, hash: string, protocol = 'torrent') => ({ id, downloadId: hash, protocol }) as QueueRecord;
  const items = [record(1, 'b'.repeat(40)), record(2, 'a'.repeat(40)), record(3, 'b'.repeat(40)), record(4, 'nzo_1', 'usenet'), record(5, '')];
  expect(torrentHashes(items)).toEqual(['a'.repeat(40), 'b'.repeat(40)]);
  expect(torrentHashes(items.toReversed())).toEqual(torrentHashes(items));
});
