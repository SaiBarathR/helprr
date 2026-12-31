import type { HistoryItem, QBittorrentTorrent, QueueItem } from '@/types';
import type { QBittorrentClient } from '@/lib/qbittorrent-client';
import type { SonarrClient } from '@/lib/sonarr-client';
import type { RadarrClient } from '@/lib/radarr-client';
import type {
  LinkedArr,
  PatternMode,
  PrivacyType,
  QueueDecision,
  SeedingRuleShape,
  SlowRuleShape,
  StallRuleShape,
} from './types';
import { fetchFullQueue } from './queue-pagination';

// Sonarr/Radarr v3 history eventType strings that represent a *successful*
// import. We require one of these (matched by downloadId == torrent hash) before
// the "Auto-remove imported" system rule will delete a torrent.
export const IMPORTED_HISTORY_EVENT_TYPES = new Set<string>([
  'downloadFolderImported',
  'episodeFileImported',
  'movieFileImported',
]);

// trackedDownloadState values that mean arr has finalized the import and the
// torrent files are safe to remove from the client. Anything else (importing,
// importPending, importBlocked, downloadFailed, importFailed, etc.) means arr
// is still working on it or has flagged a problem — do NOT delete from those
// states.
const IMPORTED_QUEUE_STATES = new Set<string>(['imported']);

export function isImportedQueueState(state: string | undefined | null): boolean {
  if (!state) return false;
  return IMPORTED_QUEUE_STATES.has(state);
}

export function torrentTags(t: QBittorrentTorrent): string[] {
  return (t.tags || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Tri-state privacy: qBittorrent only exposes `private` on 5.0+; on older
 * versions the field is absent. Destructive decisions must fail closed on
 * `null` (unknown), never assume public.
 */
export function isTorrentPrivate(t: QBittorrentTorrent): boolean | null {
  return typeof t.private === 'boolean' ? t.private : null;
}

/**
 * Whether the torrent's privacy lets a removal delete it. Unknown privacy counts as private unless this decision's own rule
 * was allowed to remove such a torrent.
 */
export function mayDeleteTorrent({ torrent, options }: Pick<QueueDecision, 'torrent' | 'options'>): boolean {
  const isPrivate = isTorrentPrivate(torrent);
  return isPrivate === false || options.deletePrivate || (isPrivate === null && options.deleteUnknownPrivacy === true);
}

/**
 * What a run does with a decision. The one rule: the preview shows it, the
 * shared-files check asks it, and executeQueueCleanerRemoval acts on it.
 */
export function plannedAction(d: Pick<QueueDecision, 'torrent' | 'options' | 'linked' | 'linkedAll'>): 'delete' | 'removeFromQueue' | 'changeCategory' | 'skip' {
  const mayDelete = mayDeleteTorrent(d);
  const queued = (d.linkedAll ?? (d.linked ? [d.linked] : [])).length > 0;
  if (!queued && (!mayDelete || d.options.changeCategory)) return 'skip';
  if (d.options.changeCategory) return 'changeCategory';
  return mayDelete ? 'delete' : 'removeFromQueue';
}

export function matchesPrivacy(t: QBittorrentTorrent, type: PrivacyType): boolean {
  const priv = isTorrentPrivate(t);
  switch (type) {
    case 'public':
      return priv === false;
    case 'private':
      return priv === true;
    case 'both':
    default:
      return true;
  }
}

export function inCompletionRange(
  percent: number,
  rule: { minCompletionPercentage: number; maxCompletionPercentage: number },
): boolean {
  // Lower bound is asymmetric on purpose: when min=0 we include zero-progress
  // torrents (`>= 0`), but a non-zero min is strictly-greater so the boundary
  // value itself doesn't match. Upper bound is inclusive.
  const lower =
    rule.minCompletionPercentage === 0
      ? percent >= 0
      : percent > rule.minCompletionPercentage;
  const upper = percent <= rule.maxCompletionPercentage;
  return lower && upper;
}

export function matchesIgnoredPatterns(
  t: QBittorrentTorrent,
  trackerDomains: string[],
  patterns: string[],
): boolean {
  if (!patterns || patterns.length === 0) return false;
  const hash = t.hash.toLowerCase();
  const category = (t.category || '').toLowerCase();
  const tags = torrentTags(t).map((s) => s.toLowerCase());
  const trackers = trackerDomains.map((s) => s.toLowerCase());
  for (const raw of patterns) {
    const p = (raw || '').trim().toLowerCase();
    if (!p) continue;
    if (hash === p) return true;
    if (category === p) return true;
    if (tags.includes(p)) return true;
    if (trackers.some((dom) => matchesTrackerDomain(dom, p))) return true;
  }
  return false;
}

/**
 * Suffix-match a tracker hostname against a user pattern with a dot boundary:
 * "example.org" matches "example.org" and "tracker.example.org" but NOT
 * "notexample.org". A leading dot on the pattern is tolerated.
 */
export function matchesTrackerDomain(domain: string, pattern: string): boolean {
  const p = pattern.toLowerCase().replace(/^\.+/, '');
  if (!p) return false;
  const dom = domain.toLowerCase();
  return dom === p || dom.endsWith(`.${p}`);
}

export function matchesPatterns(
  messages: string[],
  patterns: string[],
  mode: PatternMode,
): boolean {
  const all = messages.map((m) => (m || '').toLowerCase());
  if (mode === 'include') {
    if (patterns.length === 0) return false;
    return patterns.some((p) => {
      const lc = p.toLowerCase();
      return all.some((m) => m.includes(lc));
    });
  }
  // exclude mode: match unless any message contains an excluded pattern
  return !patterns.some((p) => {
    const lc = p.toLowerCase();
    return all.some((m) => m.includes(lc));
  });
}

export function collectStatusMessages(item: QueueItem): string[] {
  const out: string[] = [];
  if (item.errorMessage) out.push(item.errorMessage);
  if (Array.isArray(item.statusMessages)) {
    for (const sm of item.statusMessages) {
      if (sm.title) out.push(sm.title);
      if (Array.isArray(sm.messages)) {
        for (const m of sm.messages) out.push(m);
      }
    }
  }
  return out;
}

export function progressedEnough(
  currentBytes: number,
  lastBytes: number | null | undefined,
  minBytes: number | null,
): boolean {
  const last = lastBytes ?? 0;
  const delta = currentBytes - last;
  if (delta <= 0) return false;
  if (minBytes == null || minBytes <= 0) return delta > 0;
  return delta >= minBytes;
}

export function hoursSinceAdded(t: QBittorrentTorrent): number {
  if (!t.added_on || t.added_on <= 0) return 0;
  return (Date.now() / 1000 - t.added_on) / 3600;
}

/**
 * Hours the torrent has actively been downloading/seeding, ignoring time
 * spent paused. Preferred over hoursSinceAdded for slow-rule age checks so
 * a torrent that was paused for a week doesn't get flagged the moment it
 * resumes. qBit exposes time_active in seconds; fall back to hoursSinceAdded
 * if the field is unavailable.
 */
export function activeHours(t: QBittorrentTorrent): number {
  // A present numeric value is authoritative — 0 means "not active yet", not
  // "unknown". Falling back on 0 would count paused wall-clock age as active
  // time, contradicting the UI's "pause time is excluded".
  if (typeof t.time_active === 'number') {
    return Math.max(0, t.time_active) / 3600;
  }
  return hoursSinceAdded(t);
}

export function seedingHours(t: QBittorrentTorrent): number {
  // Prefer qBittorrent's actual seeding_time (seconds spent seeding); a
  // torrent stopped right after completion has seeding_time 0 and must not
  // satisfy "seeded ≥ N hours" just because it completed long ago.
  if (typeof t.seeding_time === 'number') {
    return Math.max(0, t.seeding_time) / 3600;
  }
  if (!t.completion_on || t.completion_on <= 0) return 0;
  return (Date.now() / 1000 - t.completion_on) / 3600;
}

export function shortHash(hash: string): string {
  return hash.slice(0, 8).toLowerCase();
}

export function trackerHostFromUrl(url: string): string | null {
  try {
    const u = new URL(url);
    return u.hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Fetch tracker hostnames per torrent. A failed lookup stores `null` (NOT an
 * empty list): tracker domains feed ignore-list and tracker-pattern matching,
 * and substituting [] would silently disable a protection the user configured.
 * Callers must fail closed (skip the torrent) when domains are null and any
 * tracker-based pattern is in play.
 */
export async function batchFetchTrackerDomains(
  qbit: QBittorrentClient,
  torrents: QBittorrentTorrent[],
  concurrency: number = 6,
): Promise<Map<string, string[] | null>> {
  const map = new Map<string, string[] | null>();
  const queue = [...torrents];
  async function worker() {
    while (queue.length > 0) {
      const t = queue.shift();
      if (!t) return;
      try {
        const trackers = await qbit.getTorrentTrackers(t.hash);
        const domains: string[] = [];
        for (const tr of trackers) {
          const host = trackerHostFromUrl(tr.url);
          if (host && !domains.includes(host)) domains.push(host);
        }
        map.set(t.hash.toLowerCase(), domains);
      } catch {
        map.set(t.hash.toLowerCase(), null);
      }
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, torrents.length) }, () => worker());
  await Promise.all(workers);
  return map;
}

export interface CorrelationIndex {
  // A hash can appear in multiple instances (cross-seed, or an HD + a 4K instance
  // both grabbing the same release), so each maps to a list of links.
  byHash: Map<string, LinkedArr[]>;
  sonarrPresent: boolean;
  radarrPresent: boolean;
  lidarrPresent: boolean;
}

export function buildCorrelationIndex(
  sonarr: Array<{ instanceId: string; instanceLabel: string; queue: QueueItem[] }>,
  radarr: Array<{ instanceId: string; instanceLabel: string; queue: QueueItem[] }>,
  lidarr: Array<{ instanceId: string; instanceLabel: string; queue: QueueItem[] }>,
): CorrelationIndex {
  const byHash = new Map<string, LinkedArr[]>();
  const add = (link: LinkedArr) => {
    const key = (link.queueItem.downloadId || '').toLowerCase();
    if (!key) return;
    const arr = byHash.get(key) ?? [];
    arr.push(link);
    byHash.set(key, arr);
  };
  for (const inst of sonarr) {
    for (const item of inst.queue) {
      add({
        source: 'sonarr',
        instanceId: inst.instanceId,
        instanceLabel: inst.instanceLabel,
        queueItem: { ...item, source: 'sonarr' },
        contentId: item.seriesId ?? null,
        title: item.series?.title ?? item.title ?? '',
      });
    }
  }
  for (const inst of radarr) {
    for (const item of inst.queue) {
      add({
        source: 'radarr',
        instanceId: inst.instanceId,
        instanceLabel: inst.instanceLabel,
        queueItem: { ...item, source: 'radarr' },
        contentId: item.movieId ?? null,
        title: item.movie?.title ?? item.title ?? '',
      });
    }
  }
  for (const inst of lidarr) {
    for (const item of inst.queue) {
      add({
        source: 'lidarr',
        instanceId: inst.instanceId,
        instanceLabel: inst.instanceLabel,
        queueItem: { ...item, source: 'lidarr' },
        // The album is what Lidarr searches for again after a removal.
        contentId: item.albumId ?? item.album?.id ?? null,
        title: item.album?.title ?? item.title ?? '',
      });
    }
  }
  return {
    byHash,
    sonarrPresent: sonarr.length > 0,
    radarrPresent: radarr.length > 0,
    lidarrPresent: lidarr.length > 0,
  };
}

export function buildStallReason(
  rule: StallRuleShape,
  count: number,
): string {
  return `Stall rule '${rule.name}' — ${count}/${rule.maxStrikes} strikes`;
}

export function buildSlowReason(
  rule: SlowRuleShape,
  t: QBittorrentTorrent,
  count: number,
): string {
  const parts: string[] = [];
  if (rule.minSpeedKbps != null && t.dlspeed < rule.minSpeedKbps * 1024) {
    const kbps = Math.round(t.dlspeed / 1024);
    parts.push(`speed ${kbps}KB/s < ${rule.minSpeedKbps}KB/s`);
  }
  if (rule.maxTimeHours != null && rule.maxTimeHours > 0 && activeHours(t) > rule.maxTimeHours) {
    parts.push(`active ${activeHours(t).toFixed(1)}h > ${rule.maxTimeHours}h`);
  }
  const detail = parts.length > 0 ? ` (${parts.join('; ')})` : '';
  return `Slow rule '${rule.name}' — ${count}/${rule.maxStrikes} strikes${detail}`;
}

export function buildSeedingReason(
  rule: SeedingRuleShape,
  t: QBittorrentTorrent,
  seedingH: number,
): string {
  const parts: string[] = [];
  if (rule.maxRatio >= 0 && t.ratio >= rule.maxRatio) {
    parts.push(`ratio ${t.ratio.toFixed(2)} ≥ ${rule.maxRatio}`);
  }
  if (rule.maxSeedTimeHours >= 0 && seedingH >= rule.maxSeedTimeHours) {
    parts.push(`seeded ${seedingH.toFixed(1)}h ≥ ${rule.maxSeedTimeHours}h`);
  }
  if (rule.minSeedTimeHours > 0 && seedingH >= rule.minSeedTimeHours) {
    parts.push(`min seed ${seedingH.toFixed(1)}h ≥ ${rule.minSeedTimeHours}h`);
  }
  const detail = parts.length > 0 ? ` (${parts.join('; ')})` : '';
  return `Seeding rule '${rule.name}'${detail}`;
}

export function buildMetadataReason(count: number, max: number, unknownPrivacyAllowed = false): string {
  const reason = `Downloading-metadata strike — ${count}/${max}`;
  return unknownPrivacyAllowed ? `${reason}. qBittorrent can't tell yet whether it is private; settings allow removing it.` : reason;
}

export function buildFailedImportReason(count: number, max: number): string {
  return `Failed-import strike — ${count}/${max}`;
}

export function formatError(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

export type ImportConfirmationSource = 'sonarr' | 'radarr';

// Clock-skew allowance between qBittorrent (added_on) and arr history dates.
const IMPORT_EVENT_SKEW_SECONDS = 300;

export type ImportConfirmation =
  | { status: 'imported'; source: ImportConfirmationSource; eventType: string }
  | { status: 'unconfirmed' } // an arr reports it unfinished, or all were read and none reports a complete import
  | { status: 'unreachable' }; // no arrs configured, or one could not be read

export type ImportConfirmer = (hash: string, addedOnEpochSeconds?: number) => Promise<ImportConfirmation>;

/**
 * Download ids (lower-cased) an arr still lists in its queue in a non-imported
 * state: downloading, import pending, import blocked on the user, importing.
 * Returns null when the queue could not be read completely.
 */
async function fetchUnfinishedQueueIds(client: SonarrClient | RadarrClient): Promise<Set<string> | null> {
  try {
    const records = await fetchFullQueue((page, pageSize) => client.getQueue(page, pageSize));
    if (records === null) return null;
    return new Set(
      records
        .filter((item) => !isImportedQueueState(item.trackedDownloadState))
        .map((item) => (item.downloadId || '').toLowerCase()),
    );
  } catch {
    return null;
  }
}

type ImportHistoryVerdict =
  | { status: 'complete'; eventType: string } // this arr finished importing the download
  | { status: 'pending' } // this arr grabbed the current torrent and has not finished importing it
  | { status: 'none' }; // nothing in this arr's history speaks for or against it

/**
 * Read ONE arr's complete history for a download (newest first).
 *
 * `complete` follows the per-episode history check Sonarr itself falls back
 * on (TrackedDownloadAlreadyImported): the arr grabbed the download, and every
 * episode/movie in its history for this downloadId has an import as its newest
 * event. One imported episode of a ten-episode season pack is NOT an import of
 * the pack — the other nine may be held back for a manual decision, and
 * deleting the torrent then destroys them. A newer failed or ignored event
 * (the user dismissed it from the arr queue) likewise leaves it unfinished.
 *
 * A download the arr never grabbed (torrent added by hand into its category,
 * then imported) is never `complete`: without grabs history cannot say what
 * the torrent should have delivered, and the arr's queue cannot stand in for
 * that — it is just as empty right after the arr starts, or while the arr
 * cannot reach the download client, as when the arr is finished.
 *
 * Events only count as belonging to the current torrent when dated at/after
 * `minEventEpochMs`: a re-added infohash still has its months-old grab and
 * import under this downloadId. Unparseable dates fail closed both ways — an
 * import is not current, a grab is not stale. Rows without an episode/movie id
 * are accounted together as one unit rather than skipped.
 */
function readImportHistory(
  records: HistoryItem[],
  source: ImportConfirmationSource,
  minEventEpochMs: number | null,
): ImportHistoryVerdict {
  const isCurrentImport = (r: HistoryItem): boolean =>
    IMPORTED_HISTORY_EVENT_TYPES.has(r.eventType)
    && (minEventEpochMs === null || Date.parse(r.date) >= minEventEpochMs);
  const isStale = (r: HistoryItem): boolean => minEventEpochMs !== null && Date.parse(r.date) < minEventEpochMs;

  const newestById = new Map<number | undefined, HistoryItem>();
  let grabbed = false;
  let grabbedCurrentTorrent = false;
  for (const r of records) {
    const id = source === 'sonarr' ? r.episodeId : r.movieId;
    if (!newestById.has(id)) newestById.set(id, r);
    if (r.eventType === 'grabbed') {
      grabbed = true;
      if (!isStale(r)) grabbedCurrentTorrent = true;
    }
  }

  const newest = [...newestById.values()];
  if (grabbed && newest.every(isCurrentImport)) return { status: 'complete', eventType: newest[0].eventType };
  return { status: grabbedCurrentTorrent ? 'pending' : 'none' };
}

/**
 * Build the import check used by rules that require Sonarr/Radarr import
 * confirmation. Every configured arr gets a veto; a torrent is `imported`
 * only when ALL hold:
 *
 *  1. No arr queue still lists it in a non-imported state. The arr keeps a
 *     partially imported or import-blocked download there until it is done
 *     with it, so a listed download is never finished. (The reverse does not
 *     hold: an unlisted download is not thereby finished.)
 *  2. No arr that grabbed this torrent has an incomplete import of it.
 *  3. Some arr grabbed it and its history shows a complete import (see
 *     `readImportHistory`).
 *  4. Every arr's queue and history could be read completely. An arr that
 *     cannot be read might be the one still working on the download.
 *
 * Otherwise: `unconfirmed` when an arr positively reports the download as
 * unfinished, or all were read and none reports a complete import;
 * `unreachable` when an arr could not be read (or none is configured), so an
 * outage is surfaced instead of staying silent.
 *
 * One confirmer serves one evaluation pass: each arr queue is read once, on
 * first use, and shared by every torrent checked. That snapshot ages, so the
 * pre-delete revalidation builds a fresh confirmer per removal instead of
 * reusing one. History is read per torrent,
 * filtered to its downloadId and paged to the end — a truncated read would
 * drop the oldest rows, which are exactly the grabbed rows being accounted
 * against.
 *
 * Sonarr/Radarr's qBittorrent download client persists History.DownloadId as
 * torrent.Hash.ToUpper(); the /api/v3/history filter is a case-sensitive SQL
 * equality, so we must send uppercase even though qBit returns lowercase.
 */
export function createImportConfirmer(
  arrs: { sonarr: SonarrClient[]; radarr: RadarrClient[] },
): ImportConfirmer {
  // Tag each client with its source up front so we don't have to recover it
  // from the client object.
  const instances: Array<{ source: ImportConfirmationSource; client: SonarrClient | RadarrClient }> = [
    ...arrs.sonarr.map((client) => ({ source: 'sonarr' as const, client })),
    ...arrs.radarr.map((client) => ({ source: 'radarr' as const, client })),
  ];
  let unfinishedQueueIds: Promise<Array<Set<string> | null>> | null = null;

  return async (hash, addedOnEpochSeconds) => {
    if (instances.length === 0) return { status: 'unreachable' };
    const minEventEpochMs =
      typeof addedOnEpochSeconds === 'number' && addedOnEpochSeconds > 0
        ? (addedOnEpochSeconds - IMPORT_EVENT_SKEW_SECONDS) * 1000
        : null;

    unfinishedQueueIds ??= Promise.all(instances.map(({ client }) => fetchUnfinishedQueueIds(client)));
    const unfinished = await unfinishedQueueIds;
    if (unfinished.some((ids) => ids?.has(hash.toLowerCase()))) return { status: 'unconfirmed' };
    if (unfinished.includes(null)) return { status: 'unreachable' };

    const downloadId = hash.toUpperCase();
    let confirmed: { source: ImportConfirmationSource; eventType: string } | null = null;
    let anyUnreadable = false;
    for (const { source, client } of instances) {
      let records: HistoryItem[] | null = null;
      try {
        records = await fetchFullQueue((page, pageSize) =>
          client.getHistory(page, pageSize, 'date', 'descending', { downloadId }));
      } catch {
        // unreachable for this instance
      }
      if (records === null) {
        anyUnreadable = true;
        continue;
      }
      const verdict = readImportHistory(records, source, minEventEpochMs);
      if (verdict.status === 'pending') return { status: 'unconfirmed' };
      if (verdict.status === 'complete') confirmed ??= { source, eventType: verdict.eventType };
    }
    if (anyUnreadable) return { status: 'unreachable' };
    return confirmed ? { status: 'imported', ...confirmed } : { status: 'unconfirmed' };
  };
}
