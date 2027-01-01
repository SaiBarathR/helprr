// Radarr, every instance: queue arrivals and problems, history imports and health changes, as notifications; the activity badge.
import { prisma } from '@/lib/db';
import { getRadarrClients } from '@/lib/service-helpers';
import { logger } from '@/lib/logger';
import { noteJobFailure } from '@/lib/polling-job-report';
import { classifyQueueIssue, isHeldRelease } from '@/lib/queue-state';
import { writeBadgeSlice } from '@/lib/cache/badge-counts';
import { invalidateLibraryWithout, invalidateTaggedLibrary } from '@/lib/cache/tagged-library';
import { PollNotificationCollector } from '@/lib/notification-grouping';
import { fetchAllQueueRecords } from '@/lib/activity-queue';
import { getMediaHrefFromIds } from '@/lib/media-href';
import crypto from 'crypto';
import { notifyArrHealth, unmarkedHealthHash } from './health-transition';
import { downloadFailureNotices, failedDownload } from './download-failures';
import { withHeldQueueItems } from './list-gap';
import { fileChangeNotices } from './file-changes';
import { radarrUpgradeOf, upgradeBody } from './upgrade-imports';
import { movieArrivals, notifyWatchlistArrivals } from './watchlist-available';
import { importFailureBody, downloadFailureBody, buildTagMap, mediaFilterMeta, readQueueSnapshots, errorMessage, getPollingState, historyCursorFromState, fetchNewHistoryPages, advanceHistoryCursor, notifyAndLog, instanceTitle, wantedNotices, type CycleContext, type QueueSnapshot } from './shared';

export async function pollRadarr(context: CycleContext) {
  context.registerInstanceSource('radarr');
  let instances;
  try {
    instances = await getRadarrClients();
  } catch (error) {
    context.markInstanceSourceReady('radarr');
    noteJobFailure(error);
    logger.debug('Skipping Radarr poll because clients are unavailable', { error }, { scope: 'polling' });
    return;
  }
  if (instances.length === 0) {
    context.markInstanceSourceReady('radarr');
    return;
  }

  const n = instances.length;
  let groupingEnabled: boolean;
  try {
    groupingEnabled = (await context.getSettings()).notificationGroupingEnabled;
  } catch (error) {
    context.markInstanceSourceReady('radarr');
    throw error;
  }
  const instanceTasks = instances.map(({ connection, client }) => {
    const counts = { total: 0, attention: 0 };
    const instanceId = connection.id;
    // Per-instance so a failed instance can't bleed its buffered events into
    // the next instance's flush (and re-fire next cycle as duplicates).
    const collector = new PollNotificationCollector();
    const instanceLabel = connection.label;
    return context.runInstance('radarr', async () => {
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
      let newQueueCount = 0;
      let importIssueCount = 0;
      let downloadFailedCount = 0;

      for (const item of sentRecords) {
        const metadata = {
          source: 'radarr' as const,
          instanceId,
          instanceLabel,
          id: item.id,
          movieId: item.movieId,
          ...mediaFilterMeta(item, tagMap),
        };
        const mediaHref = getMediaHrefFromIds(metadata);
        const queueHref = '/activity?tab=queue&source=radarr';
        const failedTabHref = '/activity?tab=failed&source=radarr';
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
          newQueueCount++;
          if (firstRun) continue; // baseline: pre-existing item, not new
          if (currentIssue === 'import') {
            importIssueCount++;
            const redirect = failedTabHref;
            collector.add({
              eventType: 'importFailed',
              title: instanceTitle('Movie Manual Import Required', instanceLabel, n),
              body: importFailureBody(item),
              metadata: { ...metadata, redirect, state: item.trackedDownloadState },
              url: redirect,
            }, { service: 'radarr', instanceId, reason: 'queue-import-blocked-new', itemId: item.id });
          } else if (currentIssue === 'download') {
            downloadFailedCount++;
            const redirect = downloadFailedHref;
            collector.add({
              eventType: 'downloadFailed',
              title: instanceTitle('Movie Download Failed', instanceLabel, n),
              body: downloadFailureBody(item),
              metadata: { ...metadata, redirect, state: item.trackedDownloadState },
              url: redirect,
            }, { service: 'radarr', instanceId, reason: 'queue-download-failed-new', itemId: item.id });
          } else {
            const redirect = mediaHref ?? queueHref;
            collector.add({
              eventType: 'grabbed',
              title: instanceTitle('Movie Download Started', instanceLabel, n),
              body: item.title,
              metadata: { ...metadata, redirect },
              url: redirect,
            }, { service: 'radarr', instanceId, reason: 'queue-new-item', itemId: item.id });
          }
        } else if (prev !== 'legacy' && currentIssue !== prevIssue) {
          if (currentIssue === 'import') {
            importIssueCount++;
            const redirect = failedTabHref;
            collector.add({
              eventType: 'importFailed',
              title: instanceTitle('Movie Manual Import Required', instanceLabel, n),
              body: importFailureBody(item),
              metadata: { ...metadata, redirect, state: item.trackedDownloadState },
              url: redirect,
            }, { service: 'radarr', instanceId, reason: 'queue-import-blocked-transition', itemId: item.id });
          } else if (currentIssue === 'download') {
            downloadFailedCount++;
            const redirect = downloadFailedHref;
            collector.add({
              eventType: 'downloadFailed',
              title: instanceTitle('Movie Download Failed', instanceLabel, n),
              body: downloadFailureBody(item),
              metadata: { ...metadata, redirect, state: item.trackedDownloadState },
              url: redirect,
            }, { service: 'radarr', instanceId, reason: 'queue-download-failed-transition', itemId: item.id });
          }
        }
      }

      logger.debug('Radarr queue polled', {
        instanceId,
        queueCount: queue.records.length,
        previousQueueCount: prevMap.size,
        newQueueCount,
        importIssueCount,
        downloadFailedCount,
      }, { scope: 'polling' });

      // Keep badge counts isolated so concurrent workers aggregate deterministically.
      counts.total = queue.totalRecords;
      counts.attention = queue.records.filter(
        (r) => classifyQueueIssue(r.trackedDownloadState, r.trackedDownloadStatus) !== null,
      ).length;

      const historyCursorState = historyCursorFromState(state);
      const { allFetched: historyRecords, newRecords: newHistory } = await fetchNewHistoryPages(client, historyCursorState);
      logger.debug('Radarr history polled', {
        instanceId,
        historyCount: historyRecords.length,
        lastHistoryDate: state.lastHistoryDate,
        newHistoryCount: newHistory.length,
      }, { scope: 'polling' });

      for (const item of newHistory) {
        if (item.eventType === 'downloadFolderImported' || item.eventType === 'movieFileImported') {
          const metadata = {
            source: 'radarr' as const,
            instanceId,
            instanceLabel,
            id: item.id,
            movieId: item.movieId,
            ...mediaFilterMeta(item, tagMap),
          };
          const redirect = getMediaHrefFromIds(metadata) ?? '/activity/history';

          // A better copy replacing the file it had is an upgrade, not a new
          // arrival: its own event, so a household can keep only new arrivals.
          const replaced = radarrUpgradeOf(item, historyRecords);
          collector.add(replaced ? {
            eventType: 'upgraded',
            title: instanceTitle('Movie Upgraded', instanceLabel, n),
            body: upgradeBody(item, replaced),
            metadata: { ...metadata, redirect },
            url: redirect,
          } : {
            eventType: 'imported',
            title: instanceTitle('Movie Imported', instanceLabel, n),
            body: `${item.sourceTitle}`,
            metadata: { ...metadata, redirect },
            url: redirect,
          }, { service: 'radarr', instanceId, reason: replaced ? 'history-upgraded' : 'history-imported', historyId: item.id });
        }
      }
      // A failed download has mostly left the queue by now; its history row stays.
      for (const notice of downloadFailureNotices(newHistory, { records: sentRecords, current: currentSnapshots, previous: prevMap }, { service: 'radarr', instanceId, instanceLabel, instanceCount: n, tagMap })) {
        collector.add(notice.event, notice.context);
      }
      // Files deleted (not for an upgrade) or renamed, whoever did it: in the
      // arr itself, by Helprr or by the arr's own housekeeping.
      for (const notice of await wantedNotices(fileChangeNotices(newHistory, { service: 'radarr', instanceId, instanceLabel, instanceCount: n }))) {
        collector.add(notice.event, notice.context);
      }

      // A new import means the library changed: bust the cached library here
      // so freshness doesn't depend on a browser polling the command status
      // to completion. warmCaches re-populates fresh data next cycle.
      if (newHistory.some((item) => item.eventType === 'downloadFolderImported' || item.eventType === 'movieFileImported')) {
        await invalidateTaggedLibrary('radarr', instanceId);
      } else {
        // A download for a title the cached library does not know: it was added elsewhere, as Seerr does.
        await invalidateLibraryWithout('radarr', instanceId, sentRecords.flatMap((r) => (!prevMap.has(r.id) && r.movieId ? [r.movieId] : [])));
      }
      await notifyWatchlistArrivals(movieArrivals(newHistory, historyRecords, instanceId, n === 1));

      const health = await client.getHealth();
      const healthHash = crypto.createHash('md5').update(JSON.stringify(health)).digest('hex');
      logger.debug('Radarr health polled', {
        instanceId,
        healthCount: health.length,
        changed: Boolean(state.lastHealthHash && healthHash !== unmarkedHealthHash(state.lastHealthHash)),
      }, { scope: 'polling' });
      const savedHealthHash = await notifyArrHealth({
        service: 'radarr', instanceId, instanceLabel, instanceCount: n, state, health, healthHash,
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
      logger.debug('Radarr polling state updated', {
        instanceId,
        queueCount: currentSnapshots.length,
        lastHistoryDate: cursor.lastHistoryDate,
        healthHash,
      }, { scope: 'polling' });
      return counts;
    }, { id: instanceId, version: connection.updatedAt.getTime() }).catch((error) => {
      noteJobFailure(error);
      logger.warn('Radarr instance poll failed', { instanceId, error: errorMessage(error) }, { scope: 'polling' });
      return counts;
    });
  });
  context.markInstanceSourceReady('radarr');
  const instanceCounts = await Promise.all(instanceTasks);

  await writeBadgeSlice('activity', 'radarr', {
    total: instanceCounts.reduce((sum, counts) => sum + counts.total, 0),
    attention: instanceCounts.reduce((sum, counts) => sum + counts.attention, 0),
  });
}
