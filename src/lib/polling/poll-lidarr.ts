// Lidarr, every instance: queue arrivals and problems, history imports and health changes, as notifications; the activity badge.
import { prisma } from '@/lib/db';
import { getLidarrClients } from '@/lib/service-helpers';
import { logger } from '@/lib/logger';
import { noteJobFailure } from '@/lib/polling-job-report';
import { classifyQueueIssue, isHeldRelease } from '@/lib/queue-state';
import { writeBadgeSlice } from '@/lib/cache/badge-counts';
import { invalidateLibraryWithout, invalidateTaggedLibrary } from '@/lib/cache/tagged-library';
import { PollNotificationCollector } from '@/lib/notification-grouping';
import { fetchAllQueueRecords } from '@/lib/activity-queue';
import { getMediaHrefFromIds } from '@/lib/media-href';
import type { HistoryItem } from '@/types';
import crypto from 'crypto';
import { notifyArrHealth } from './health-transition';
import { downloadFailureNotices, failedDownload } from './download-failures';
import { withHeldQueueItems } from './list-gap';
import { importFailureBody, downloadFailureBody, buildTagMap, mediaFilterMeta, readQueueSnapshots, errorMessage, getPollingState, historyCursorFromState, fetchNewHistoryPages, advanceHistoryCursor, notifyAndLog, instanceTitle, type CycleContext, type QueueSnapshot } from './shared';

const isImport = (item: HistoryItem) => item.eventType === 'downloadImported' || item.eventType === 'trackFileImported';

/**
 * The new imports, one per album. Lidarr writes a history row for every track and one more
 * for the finished download, so an album of ten tracks has eleven. An album whose tracks an
 * earlier poll already read is not told again.
 */
function albumImports(newRecords: HistoryItem[], allFetched: HistoryItem[]): HistoryItem[] {
  const key = (item: HistoryItem) => (item.albumId ? `${item.downloadId ?? ''}:${item.albumId}` : `row:${item.id}`);
  const newIds = new Set(newRecords.map((item) => item.id));
  // Without a download id an older row can be another import of the same album.
  const told = new Set(allFetched.filter((item) => isImport(item) && item.downloadId && !newIds.has(item.id)).map(key));
  const albums = new Map<string, HistoryItem>();
  for (const item of newRecords.filter(isImport)) {
    const id = key(item);
    if (!told.has(id) && !albums.has(id)) albums.set(id, item);
  }
  return [...albums.values()];
}

/** A track's row is named after its file, and a download of several albums after them all. */
function importedAlbumName(item: HistoryItem): string {
  if (!item.album?.title) return item.sourceTitle;
  return item.artist?.artistName ? `${item.artist.artistName} — ${item.album.title}` : item.album.title;
}

export async function pollLidarr(context: CycleContext) {
  context.registerInstanceSource('lidarr');
  let instances;
  try {
    instances = await getLidarrClients();
  } catch (error) {
    context.markInstanceSourceReady('lidarr');
    noteJobFailure(error);
    logger.debug('Skipping Lidarr poll because clients are unavailable', { error }, { scope: 'polling' });
    return;
  }
  if (instances.length === 0) {
    context.markInstanceSourceReady('lidarr');
    return;
  }

  const n = instances.length;
  let groupingEnabled: boolean;
  try {
    groupingEnabled = (await context.getSettings()).notificationGroupingEnabled;
  } catch (error) {
    context.markInstanceSourceReady('lidarr');
    throw error;
  }
  const instanceTasks = instances.map(({ connection, client }) => {
    const counts = { total: 0, attention: 0 };
    const instanceId = connection.id;
    // Per-instance so a failed instance can't bleed its buffered events into
    // the next instance's flush (and re-fire next cycle as duplicates).
    const collector = new PollNotificationCollector();
    const instanceLabel = connection.label;
    return context.runInstance('lidarr', async () => {
      const { state, firstRun } = await getPollingState(instanceId);

      const tagMap = await buildTagMap(client);
      const queue = await fetchAllQueueRecords(client, true);
      const prevMap = readQueueSnapshots(state.lastQueueIds);
      // Held releases are left out (not remembered either), so a release only
      // counts as new once it has really been sent to the download client.
      const sentRecords = queue.records.filter((r) => !isHeldRelease(r.status));
      const currentSnapshots: QueueSnapshot[] = sentRecords.map((r) => ({
        id: r.id,
        state: r.trackedDownloadState ?? '',
        status: r.trackedDownloadStatus ?? '',
        ...failedDownload(r),
      }));

      for (const item of sentRecords) {
        const metadata = {
          source: 'lidarr' as const,
          instanceId,
          instanceLabel,
          id: item.id,
          artistId: item.artistId,
          albumId: item.albumId,
          ...mediaFilterMeta(item, tagMap),
        };
        const mediaHref = getMediaHrefFromIds(metadata);
        const queueHref = '/activity?tab=queue&source=lidarr';
        const failedTabHref = '/activity?tab=failed&source=lidarr';
        // A failed download leaves the queue once the arr handles it; its History
        // row stays, listed under Recent failures and opened by ?focus=.
        const downloadFailedHref = item.downloadId
          ? `${failedTabHref}&focus=${encodeURIComponent(item.downloadId)}`
          : failedTabHref;

        const prev = prevMap.get(item.id);
        const currentIssue = classifyQueueIssue(item.trackedDownloadState, item.trackedDownloadStatus);
        const prevIssue =
          prev && prev !== 'legacy'
            ? classifyQueueIssue(prev.state, prev.status)
            : null;

        if (!prev) {
          if (firstRun) continue; // baseline: pre-existing item, not new
          if (currentIssue === 'import') {
            collector.add({
              eventType: 'importFailed',
              title: instanceTitle('Album Manual Import Required', instanceLabel, n),
              body: importFailureBody(item),
              metadata: { ...metadata, redirect: failedTabHref, state: item.trackedDownloadState },
              url: failedTabHref,
            }, { service: 'lidarr', instanceId, reason: 'queue-import-blocked-new', itemId: item.id });
          } else if (currentIssue === 'download') {
            collector.add({
              eventType: 'downloadFailed',
              title: instanceTitle('Album Download Failed', instanceLabel, n),
              body: downloadFailureBody(item),
              metadata: { ...metadata, redirect: downloadFailedHref, state: item.trackedDownloadState },
              url: downloadFailedHref,
            }, { service: 'lidarr', instanceId, reason: 'queue-download-failed-new', itemId: item.id });
          } else {
            const redirect = mediaHref ?? queueHref;
            collector.add({
              eventType: 'grabbed',
              title: instanceTitle('Album Download Started', instanceLabel, n),
              body: item.title,
              metadata: { ...metadata, redirect },
              url: redirect,
            }, { service: 'lidarr', instanceId, reason: 'queue-new-item', itemId: item.id });
          }
        } else if (prev !== 'legacy' && currentIssue !== prevIssue) {
          if (currentIssue === 'import') {
            collector.add({
              eventType: 'importFailed',
              title: instanceTitle('Album Manual Import Required', instanceLabel, n),
              body: importFailureBody(item),
              metadata: { ...metadata, redirect: failedTabHref, state: item.trackedDownloadState },
              url: failedTabHref,
            }, { service: 'lidarr', instanceId, reason: 'queue-import-blocked-transition', itemId: item.id });
          } else if (currentIssue === 'download') {
            collector.add({
              eventType: 'downloadFailed',
              title: instanceTitle('Album Download Failed', instanceLabel, n),
              body: downloadFailureBody(item),
              metadata: { ...metadata, redirect: downloadFailedHref, state: item.trackedDownloadState },
              url: downloadFailedHref,
            }, { service: 'lidarr', instanceId, reason: 'queue-download-failed-transition', itemId: item.id });
          }
        }
      }

      // Keep badge counts isolated so concurrent workers aggregate deterministically.
      counts.total = queue.totalRecords;
      counts.attention = queue.records.filter(
        (r) => classifyQueueIssue(r.trackedDownloadState, r.trackedDownloadStatus) !== null,
      ).length;

      const historyCursorState = historyCursorFromState(state);
      const { allFetched: historyRecords, newRecords: newHistory } = await fetchNewHistoryPages(client, historyCursorState);

      for (const item of albumImports(newHistory, historyRecords)) {
        const metadata = {
          source: 'lidarr' as const,
          instanceId,
          instanceLabel,
          id: item.id,
          artistId: item.artistId,
          albumId: item.albumId,
          ...mediaFilterMeta(item, tagMap),
        };
        const redirect = getMediaHrefFromIds(metadata) ?? '/activity/history';
        collector.add({
          eventType: 'imported',
          title: instanceTitle('Album Imported', instanceLabel, n),
          body: importedAlbumName(item),
          metadata: { ...metadata, redirect },
          url: redirect,
        }, { service: 'lidarr', instanceId, reason: 'history-imported', historyId: item.id });
      }
      // A failed download has mostly left the queue by now; its history row stays.
      for (const notice of downloadFailureNotices(newHistory, { records: sentRecords, current: currentSnapshots, previous: prevMap }, { service: 'lidarr', instanceId, instanceLabel, instanceCount: n, tagMap })) {
        collector.add(notice.event, notice.context);
      }

      // A new import means the library changed: bust the cached library here
      // so freshness doesn't depend on a browser polling the command status
      // to completion. warmCaches re-populates fresh data next cycle.
      if (newHistory.some(isImport)) {
        await invalidateTaggedLibrary('lidarr', instanceId);
      } else {
        // A download for a title the cached library does not know: it was added elsewhere, as Seerr does.
        await invalidateLibraryWithout('lidarr', instanceId, sentRecords.flatMap((r) => (!prevMap.has(r.id) && r.artistId ? [r.artistId] : [])));
      }

      const health = await client.getHealth();
      const healthHash = crypto.createHash('md5').update(JSON.stringify(health)).digest('hex');
      // Warning and Restored as for Sonarr and Radarr. Tagged source 'lidarr' like
      // Lidarr's other events, so the music.view rule (push and the digest
      // without Lidarr) applies: a health message can name an artist.
      const savedHealthHash = await notifyArrHealth({
        service: 'lidarr', instanceId, instanceLabel, instanceCount: n, state, health, healthHash,
      });

      await collector.flush({ enabled: groupingEnabled, notify: notifyAndLog });

      const cursor = advanceHistoryCursor(newHistory, historyRecords, historyCursorState);
      await prisma.pollingState.update({
        where: { serviceConnectionId: instanceId },
        data: {
          lastQueueIds: withHeldQueueItems(currentSnapshots, prevMap) as unknown as object,
          lastHistoryDate: cursor.lastHistoryDate,
          lastHistoryId: cursor.lastHistoryId,
          lastHistorySeenIds: cursor.lastHistorySeenIds,
          lastHealthHash: savedHealthHash,
        },
      });
      logger.debug('Lidarr polling state updated', {
        instanceId,
        queueCount: currentSnapshots.length,
      }, { scope: 'polling' });
      return counts;
    }, { id: instanceId, version: connection.updatedAt.getTime() }).catch((error) => {
      noteJobFailure(error);
      logger.warn('Lidarr instance poll failed', { instanceId, error: errorMessage(error) }, { scope: 'polling' });
      return counts;
    });
  });
  context.markInstanceSourceReady('lidarr');
  const instanceCounts = await Promise.all(instanceTasks);

  await writeBadgeSlice('activity', 'lidarr', {
    total: instanceCounts.reduce((sum, counts) => sum + counts.total, 0),
    attention: instanceCounts.reduce((sum, counts) => sum + counts.attention, 0),
  });
}
