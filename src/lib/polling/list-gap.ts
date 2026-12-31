// A queue or torrent list that is empty only for a moment. An arr that just
// restarted, or whose download client does not answer, gives an empty queue,
// and a qBittorrent still loading its torrents an empty list. What was in it is
// remembered for a while, so it is not announced as new (or as removed) when it
// comes back, all at once or in parts.
import type { QueueSnapshot } from './shared';

// For an arr nothing is announced when an item leaves the queue, so waiting
// longer delays no push: long enough for a download client it asks only every few
// minutes while that is failing. Not longer: the same release grabbed again
// inside it, after the queue really emptied, is not announced.
const QUEUE_GAP_HOLD_MS = 10 * 60 * 1000;
/** Also how long "Torrent Removed" waits when the list became empty. */
export const TORRENT_GAP_HOLD_MS = 2 * 60 * 1000;

/**
 * Splits the entries a list no longer has. An entry is held from the poll that
 * found the list empty until it is back or `holdMs` has passed; `missingSince`
 * is saved with it. One that leaves a list with others still in it is gone at once.
 */
export function splitMissing<T extends { missingSince?: number }>(
  missing: T[],
  options: { listEmpty: boolean; holdMs: number; now: number },
): { held: T[]; gone: T[] } {
  const { listEmpty, holdMs, now } = options;
  const held: T[] = [];
  const gone: T[] = [];
  for (const entry of missing) {
    const since = entry.missingSince ?? (listEmpty ? now : null);
    if (since !== null && now - since < holdMs) held.push({ ...entry, missingSince: since });
    else gone.push(entry);
  }
  return { held, gone };
}

/** The queue snapshot an arr's poll saves: what is in the queue now, and what is held. */
export function withHeldQueueItems(
  current: QueueSnapshot[],
  previous: Map<number, QueueSnapshot | 'legacy'>,
): QueueSnapshot[] {
  const listed = new Set(current.map((entry) => entry.id));
  const missing = [...previous.values()].filter((entry): entry is QueueSnapshot => entry !== 'legacy' && !listed.has(entry.id));
  const { held } = splitMissing(missing, { listEmpty: current.length === 0, holdMs: QUEUE_GAP_HOLD_MS, now: Date.now() });
  return [...current, ...held];
}
