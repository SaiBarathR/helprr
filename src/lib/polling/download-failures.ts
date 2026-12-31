// Downloads an arr has failed, read from its history. The arr takes a failed
// torrent out of its client and its queue in the same moment (its "Remove
// Failed" setting), so a poll of the queue almost never sees it; the history
// row stays. Read from real Sonarr 4.0 and Radarr 7.0 (2027-01-01):
// "downloadFailed" with data.message, one row for each episode of a pack.
import type { HistoryItem } from '@/types';
import type { NotificationEventInput, PollNotificationContext } from '@/lib/notification-grouping';
import { classifyQueueIssue } from '@/lib/queue-state';
import { instanceTitle, mediaFilterMeta, type QueueSnapshot } from './shared';

// What the arr writes when somebody marks a release as failed, or removes and
// blocks it: their own doing (or the Queue Cleaner's, which says so itself).
const MARKED_BY_HAND = 'Manually marked as failed';

const TITLES = { sonarr: 'Download Failed', radarr: 'Movie Download Failed', lidarr: 'Album Download Failed' };

interface Instance {
  service: 'sonarr' | 'radarr' | 'lidarr';
  instanceId: string;
  instanceLabel: string;
  instanceCount: number;
  tagMap: Map<number, string>;
}

/** This poll's queue records with their snapshots (same order), and the last poll's snapshots. */
interface Queue {
  records: { downloadId?: string }[];
  current: QueueSnapshot[];
  previous: Map<number, QueueSnapshot | 'legacy'>;
}

/**
 * One "Download Failed" for each download among the new history rows. Not for one
 * the queue lists as failed, now or at the last poll (a busy arr takes it out
 * later): that was announced from there. One announced here is saved as failed in
 * its snapshot, so the next poll does not announce it from the queue.
 */
export function downloadFailureNotices(
  newHistory: HistoryItem[],
  queue: Queue,
  { service, instanceId, instanceLabel, instanceCount, tagMap }: Instance,
): { event: NotificationEventInput; context: PollNotificationContext }[] {
  const seen = new Set([...queue.current, ...queue.previous.values()].flatMap((entry) => (entry !== 'legacy' && entry.failedDownload ? [entry.failedDownload] : [])));
  return newHistory.flatMap((item) => {
    if (item.eventType !== 'downloadFailed' || item.data?.message === MARKED_BY_HAND) return [];
    const download = item.downloadId || `history-${item.id}`;
    if (seen.has(download)) return [];
    seen.add(download);
    queue.records.forEach((record, i) => {
      if (record.downloadId === download) Object.assign(queue.current[i], { state: 'failed', failedDownload: download });
    });
    const failedTab = `/activity?tab=failed&source=${service}`;
    const url = item.downloadId ? `${failedTab}&focus=${encodeURIComponent(item.downloadId)}` : failedTab;
    const reason = item.data?.message?.trim();
    const metadata = {
      source: service,
      instanceId,
      instanceLabel,
      id: item.id,
      ...(service === 'sonarr' && { seriesId: item.seriesId, seasonNumber: item.episode?.seasonNumber, episodeId: item.episodeId ?? item.episode?.id }),
      ...(service === 'radarr' && { movieId: item.movieId }),
      ...(service === 'lidarr' && { artistId: item.artistId, albumId: item.albumId }),
      ...mediaFilterMeta(item, tagMap),
      redirect: url,
    };
    return [{
      event: {
        eventType: 'downloadFailed',
        title: instanceTitle(TITLES[service], instanceLabel, instanceCount),
        body: reason ? `${item.sourceTitle} — ${reason}` : item.sourceTitle,
        metadata,
        url,
      },
      context: { service, instanceId, reason: 'history-download-failed', historyId: item.id },
    }];
  });
}

/** For the queue snapshot: the download id of an item the queue lists as failed. */
export function failedDownload(r: { downloadId?: string; trackedDownloadState?: string; trackedDownloadStatus?: string }): { failedDownload?: string } {
  return r.downloadId && classifyQueueIssue(r.trackedDownloadState, r.trackedDownloadStatus) === 'download' ? { failedDownload: r.downloadId } : {};
}
