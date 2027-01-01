// Sonarr, every instance: queue arrivals and problems, history imports and health changes, as notifications; the activity badge.
import { prisma } from '@/lib/db';
import { getSonarrClients } from '@/lib/service-helpers';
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
import { sonarrUpgradeOf, upgradeBody } from './upgrade-imports';
import { notifyWatchlistArrivals, seriesArrivals } from './watchlist-available';
import { notifyWatchingEpisodes } from './watching-episodes';
import { importFailureBody, downloadFailureBody, buildTagMap, mediaFilterMeta, readQueueSnapshots, errorMessage, getPollingState, historyCursorFromState, fetchNewHistoryPages, advanceHistoryCursor, notifyAndLog, instanceTitle, wantedNotices, type CycleContext, type QueueSnapshot } from './shared';

export async function pollSonarr(context: CycleContext) {
  context.registerInstanceSource('sonarr');
  let instances;
  try {
    instances = await getSonarrClients();
  } catch (error) {
    context.markInstanceSourceReady('sonarr');
    noteJobFailure(error);
    logger.debug('Skipping Sonarr poll because clients are unavailable', { error }, { scope: 'polling' });
    return;
  }
  if (instances.length === 0) {
    context.markInstanceSourceReady('sonarr');
    return;
  }

  const n = instances.length;
  let groupingEnabled: boolean;
  try {
    groupingEnabled = (await context.getSettings()).notificationGroupingEnabled;
  } catch (error) {
    context.markInstanceSourceReady('sonarr');
    throw error;
  }
  const instanceTasks = instances.map(({ connection, client }) => {
    const counts = { total: 0, attention: 0 };
    const instanceId = connection.id;
    // Per-instance so a failed instance can't bleed its buffered events into
    // the next instance's flush (and re-fire next cycle as duplicates).
    const collector = new PollNotificationCollector();
    const instanceLabel = connection.label;
    return context.runInstance('sonarr', async () => {
      const { state, firstRun } = await getPollingState(instanceId);

      // Queue polling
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
          source: 'sonarr' as const,
          instanceId,
          instanceLabel,
          id: item.id,
          seriesId: item.seriesId,
          seasonNumber: item.seasonNumber ?? item.episode?.seasonNumber,
          episodeId: item.episodeId ?? item.episode?.id,
          ...mediaFilterMeta(item, tagMap),
        };
        const mediaHref = getMediaHrefFromIds(metadata);
        const queueHref = '/activity?tab=queue&source=sonarr';
        const failedTabHref = '/activity?tab=failed&source=sonarr';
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
          // Item is new in the queue this cycle.
          newQueueCount++;
          if (firstRun) continue; // baseline: pre-existing item, not new
          if (currentIssue === 'import') {
            importIssueCount++;
            const redirect = failedTabHref;
            collector.add({
              eventType: 'importFailed',
              title: instanceTitle('Manual Import Required', instanceLabel, n),
              body: importFailureBody(item),
              metadata: { ...metadata, redirect, state: item.trackedDownloadState },
              url: redirect,
            }, { service: 'sonarr', instanceId, reason: 'queue-import-blocked-new', itemId: item.id });
          } else if (currentIssue === 'download') {
            downloadFailedCount++;
            const redirect = downloadFailedHref;
            collector.add({
              eventType: 'downloadFailed',
              title: instanceTitle('Download Failed', instanceLabel, n),
              body: downloadFailureBody(item),
              metadata: { ...metadata, redirect, state: item.trackedDownloadState },
              url: redirect,
            }, { service: 'sonarr', instanceId, reason: 'queue-download-failed-new', itemId: item.id });
          } else {
            const redirect = mediaHref ?? queueHref;
            collector.add({
              eventType: 'grabbed',
              title: instanceTitle('Download Started', instanceLabel, n),
              body: item.title,
              metadata: { ...metadata, redirect },
              url: redirect,
            }, { service: 'sonarr', instanceId, reason: 'queue-new-item', itemId: item.id });
          }
        } else if (prev !== 'legacy' && currentIssue !== prevIssue) {
          // Transition into a problematic state — fire the matching notification.
          // Transitions back to normal are silent (success is announced by the
          // history "imported" event).
          if (currentIssue === 'import') {
            importIssueCount++;
            const redirect = failedTabHref;
            collector.add({
              eventType: 'importFailed',
              title: instanceTitle('Manual Import Required', instanceLabel, n),
              body: importFailureBody(item),
              metadata: { ...metadata, redirect, state: item.trackedDownloadState },
              url: redirect,
            }, { service: 'sonarr', instanceId, reason: 'queue-import-blocked-transition', itemId: item.id });
          } else if (currentIssue === 'download') {
            downloadFailedCount++;
            const redirect = downloadFailedHref;
            collector.add({
              eventType: 'downloadFailed',
              title: instanceTitle('Download Failed', instanceLabel, n),
              body: downloadFailureBody(item),
              metadata: { ...metadata, redirect, state: item.trackedDownloadState },
              url: redirect,
            }, { service: 'sonarr', instanceId, reason: 'queue-download-failed-transition', itemId: item.id });
          }
        }
      }

      logger.debug('Sonarr queue polled', {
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

      // History polling
      const historyCursorState = historyCursorFromState(state);
      const { allFetched: historyRecords, newRecords: newHistory } = await fetchNewHistoryPages(client, historyCursorState);
      logger.debug('Sonarr history polled', {
        instanceId,
        historyCount: historyRecords.length,
        lastHistoryDate: state.lastHistoryDate,
        newHistoryCount: newHistory.length,
      }, { scope: 'polling' });

      for (const item of newHistory) {
        if (item.eventType === 'downloadFolderImported' || item.eventType === 'episodeFileImported') {
          const metadata = {
            source: 'sonarr' as const,
            instanceId,
            instanceLabel,
            id: item.id,
            seriesId: item.seriesId,
            seasonNumber: item.episode?.seasonNumber,
            episodeId: item.episodeId ?? item.episode?.id,
            ...mediaFilterMeta(item, tagMap),
          };
          const redirect = getMediaHrefFromIds(metadata) ?? '/activity/history';

          // A better copy replacing the file it had is an upgrade, not a new
          // arrival: its own event, so a household can keep only new arrivals.
          const replaced = sonarrUpgradeOf(item, historyRecords);
          collector.add(replaced ? {
            eventType: 'upgraded',
            title: instanceTitle('Episode Upgraded', instanceLabel, n),
            body: upgradeBody(item, replaced),
            metadata: { ...metadata, redirect },
            url: redirect,
          } : {
            eventType: 'imported',
            title: instanceTitle('Episode Imported', instanceLabel, n),
            body: `${item.sourceTitle}`,
            metadata: { ...metadata, redirect },
            url: redirect,
          }, { service: 'sonarr', instanceId, reason: replaced ? 'history-upgraded' : 'history-imported', historyId: item.id });
        }
      }
      // A failed download has mostly left the queue by now; its history row stays.
      for (const notice of downloadFailureNotices(newHistory, { records: sentRecords, current: currentSnapshots, previous: prevMap }, { service: 'sonarr', instanceId, instanceLabel, instanceCount: n, tagMap })) {
        collector.add(notice.event, notice.context);
      }
      // Files deleted (not for an upgrade) or renamed, whoever did it: in the
      // arr itself, by Helprr or by the arr's own housekeeping.
      for (const notice of await wantedNotices(fileChangeNotices(newHistory, { service: 'sonarr', instanceId, instanceLabel, instanceCount: n }))) {
        collector.add(notice.event, notice.context);
      }

      // A new import means the library changed: bust the cached library here
      // so freshness doesn't depend on a browser polling the command status
      // to completion. warmCaches re-populates fresh data next cycle.
      if (newHistory.some((item) => item.eventType === 'downloadFolderImported' || item.eventType === 'episodeFileImported')) {
        await invalidateTaggedLibrary('sonarr', instanceId);
      } else {
        // A download for a title the cached library does not know: it was added elsewhere, as Seerr does.
        await invalidateLibraryWithout('sonarr', instanceId, sentRecords.flatMap((r) => (!prevMap.has(r.id) && r.seriesId ? [r.seriesId] : [])));
      }
      const arrivals = seriesArrivals(newHistory, historyRecords, instanceId, n === 1);
      await notifyWatchlistArrivals(arrivals);

      // Health check
      const health = await client.getHealth();
      const healthHash = crypto.createHash('md5').update(JSON.stringify(health)).digest('hex');
      logger.debug('Sonarr health polled', {
        instanceId,
        healthCount: health.length,
        changed: Boolean(state.lastHealthHash && healthHash !== unmarkedHealthHash(state.lastHealthHash)),
      }, { scope: 'polling' });
      const savedHealthHash = await notifyArrHealth({
        service: 'sonarr', instanceId, instanceLabel, instanceCount: n, state, health, healthHash,
      });

      // Collapse same-type bursts (e.g. a season pack) into one grouped
      // notification per (instance, eventType); below-threshold groups and
      // singletons send individually. No-op shape when grouping is disabled.
      await collector.flush({ enabled: groupingEnabled, notify: notifyAndLog });

      // Update state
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
      // After the import alerts and the cursor: Jellyfin lookups must never
      // delay them.
      await notifyWatchingEpisodes(arrivals, { groupingEnabled });
      logger.debug('Sonarr polling state updated', {
        instanceId,
        queueCount: currentSnapshots.length,
        lastHistoryDate: cursor.lastHistoryDate,
        healthHash,
      }, { scope: 'polling' });
      return counts;
    }, { id: instanceId, version: connection.updatedAt.getTime() }).catch((error) => {
      noteJobFailure(error);
      logger.warn('Sonarr instance poll failed', { instanceId, error: errorMessage(error) }, { scope: 'polling' });
      return counts;
    });
  });
  context.markInstanceSourceReady('sonarr');
  const instanceCounts = await Promise.all(instanceTasks);

  await writeBadgeSlice('activity', 'sonarr', {
    total: instanceCounts.reduce((sum, counts) => sum + counts.total, 0),
    attention: instanceCounts.reduce((sum, counts) => sum + counts.attention, 0),
  });
}
