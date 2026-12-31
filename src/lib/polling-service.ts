import { prisma } from '@/lib/db';
import { getSonarrClients, getRadarrClients, getLidarrClients, getQBittorrentClients } from '@/lib/service-helpers';
import { getAggregatedDiskSpace, diskId } from '@/lib/disk-space';
import { initVapid } from '@/lib/notification-service';
import { getOrCreateAppSettings } from '@/lib/app-settings';
import { ensureSeriesAniListMapping } from '@/lib/anilist-series-mapping';
import { AniListRateLimitError } from '@/lib/anilist-client';
import { toZonedDate, getLocalDateKey } from '@/lib/timezone';
import { parseBandwidthSchedule } from '@/lib/bandwidth-scheduler/parse';
import { pickActiveRule } from '@/lib/bandwidth-scheduler/active-rule';
import { forgetAltLimits, loadSavedAltLimits, saveAltLimits, type SavedAltLimits } from '@/lib/bandwidth-scheduler/saved-alt';
import { logger, redact } from '@/lib/logger';
import { jobReports, noteJobFailure, noteJobSkipped, type JobReport } from '@/lib/polling-job-report';
import { arrInstanceBackoff, createPollingCycleContext, InstanceBackoff } from '@/lib/polling-cycle';
import { refreshScheduledAlertOccurrences, checkScheduledAlerts } from '@/lib/scheduled-alerts/delivery';
import { getCachedTaggedLibrary, type TaggedLibraryResult } from '@/lib/cache/tagged-library';
import { runRetentionSweep } from '@/lib/retention';
import { rebuildTasteProfile, PROFILE_MAX_AGE_MS } from '@/lib/recommendations/profile-store';
import { PROFILE_VERSION } from '@/lib/recommendations/profile-types';
import { can } from '@/lib/permissions';
import type { SonarrSeries } from '@/types';
import { reconcileManualDownloads } from '@/lib/manual-downloads/status';
import { errorMessage, type AppSettingsSnapshot, type CycleContext } from '@/lib/polling/shared';
import { pollSonarr as pollSonarrPoller } from '@/lib/polling/poll-sonarr';
import { pollRadarr as pollRadarrPoller } from '@/lib/polling/poll-radarr';
import { pollLidarr as pollLidarrPoller } from '@/lib/polling/poll-lidarr';
import { pollQBittorrent as pollQBittorrentPoller } from '@/lib/polling/poll-qbittorrent';
import { pollJellyfin as pollJellyfinPoller } from '@/lib/polling/poll-jellyfin';
import { pollSeerr as pollSeerrPoller } from '@/lib/polling/poll-seerr';
import { pollProwlarr as pollProwlarrPoller } from '@/lib/polling/poll-prowlarr';
import { pollServiceReachability as pollServiceReachabilityPoller } from '@/lib/polling/service-reachability';
import { pollTwitch } from '@/lib/polling/poll-twitch';
import { pollYoutube } from '@/lib/polling/poll-youtube';
import { markVideosWatchedInJellyfin } from '@/lib/archive/jellyfin-watched';
import { checkDiskSpace as checkDiskSpacePoller } from '@/lib/polling/disk-space-alerts';
import { checkUpcoming as checkUpcomingPoller } from '@/lib/polling/upcoming';
import { checkActivityDigest as checkActivityDigestPoller } from '@/lib/polling/activity-digest';
import { checkDatabaseBackup as checkDatabaseBackupPoller } from '@/lib/polling/database-backup';
import { checkUpdateAvailable, UPDATE_CHECK_INTERVAL_MS, UPDATE_CHECK_RETRY_MS } from '@/lib/polling/update-available';
import { notifyLibraryChanges } from '@/lib/polling/library-changes';
import { ARR_UPDATE_CHECK_INTERVAL_MS, ARR_UPDATE_RETRY_MS, checkArrUpdates } from '@/lib/polling/arr-updates';

// How long daily disk-usage snapshots are kept (the trend only needs ~7 days,
// but a longer tail makes the growth-rate fit more stable + survives gaps).
const DISK_SNAPSHOT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000; // 90 days

// Taste-profile background sweep: how often to look for stale profiles, which
// users qualify (a session seen inside the window = "active"), and how many
// rebuilds one sweep may run (each costs Jellyfin scans + AniList reads, so
// the tail drains over subsequent sweeps instead of spiking one).
const TASTE_PROFILE_SWEEP_INTERVAL_MS = 30 * 60 * 1000;
const TASTE_PROFILE_ACTIVE_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const TASTE_PROFILE_MAX_REBUILDS_PER_SWEEP = 5;

function localDateOnly(input: Date, timeZone: string): Date {
  return new Date(`${getLocalDateKey(input, timeZone)}T00:00:00.000Z`);
}

/** What the bandwidth schedule wrote to one qBittorrent. */
interface AppliedBandwidth {
  /** null: known only from the saved copy after a restart, so the next cycle writes again. */
  ruleId: string | null;
  downloadKbps: number;
  uploadKbps: number;
  /** Which limits hold the rule's values now. */
  limits: 'global' | 'alt';
  /** Whether the regular limits were written, so the release sets them back to unlimited. */
  wroteGlobal: boolean;
  /** The user's alternative limits from before a rule replaced them; set while `limits` is 'alt'. */
  savedAlt: SavedAltLimits | null;
}

type AnimeAutoMapRun = {
  startedAt: number;
  stop: boolean;
  processed: number;
  failed: number;
  queueTotal: number;
  currentTitle: string | null;
};

/**
 * Warm one library. The loader keeps going past an instance that fails (one bad
 * instance must not blank the rest), so a warm that read one is still a failure;
 * no configured instance at all is not.
 */
async function warmLibrary<C, T extends object>(
  scope: string,
  getInstances: () => Promise<Array<{ connection: { id: string; label: string; updatedAt: Date; url: string; apiKey: string }; client: C }>>,
  fetchOne: (client: C) => Promise<T[]>,
  backoff: InstanceBackoff,
  // Reads the list this warm got (the library change alerts).
  onRead?: (instances: Array<{ connection: { id: string; label: string; updatedAt: Date; url: string; apiKey: string } }>, result: TaggedLibraryResult<T>) => Promise<void>,
): Promise<void> {
  // An instance the polls are skipping would only wait out its timeout, and a
  // load missing it is never cached, so this warm could not succeed anyway.
  const instances = await getInstances();
  const skipped = instances.filter(({ connection }) =>
    backoff.remainingMs({ id: connection.id, version: connection.updatedAt.getTime() }) > 0);
  if (skipped.length > 0) {
    // Title Added/Deleted still go out for the instances that answer, from a
    // read of just those (its own cache entry: 'all' must list every instance).
    const answering = instances.filter((instance) => !skipped.includes(instance));
    if (onRead && answering.length > 0) {
      const seed = `answering:${answering.map(({ connection }) => connection.id).sort().join(',')}`;
      const result = await getCachedTaggedLibrary({ scope, cacheKeySeed: seed, getInstances: async () => answering, fetchOne });
      await onRead(instances, { ...result, failedInstanceIds: [...result.failedInstanceIds, ...skipped.map(({ connection }) => connection.id)] });
    }
    throw new Error(`${scope}: ${skipped[0].connection.label} is skipped after repeated failures`);
  }
  const result = await getCachedTaggedLibrary({ scope, cacheKeySeed: 'all', getInstances, fetchOne });
  if (onRead) await onRead(instances, result);
  // Counted here: a load this warm joined (or a cache hit) never asks for them.
  if (!result.complete && instances.length > 0) {
    throw new Error(`${scope}: an instance did not answer`);
  }
}

const POLL_SOURCE_TIMEOUT_MS: Record<string, number> = {
  // Allow the shared two-slot limiter to rotate across all three Arr families.
  // The active-source marker remains until timed-out work actually settles, and
  // cache warming is suppressed while any such work is still in flight.
  pollSonarr: 180_000,
  pollRadarr: 180_000,
  pollLidarr: 180_000,
  pollQBittorrent: 45_000,
  pollJellyfin: 15_000,
  pollSeerr: 45_000,
  pollProwlarr: 45_000,
  pollManualDownloads: 60_000,
  pollTwitch: 25_000,
  pollYoutube: 25_000,
  pollServiceReachability: 15_000,
  checkDiskSpace: 30_000,
  snapshotDiskUsage: 30_000,
  checkUpcoming: 45_000,
  refreshScheduledAlertOccurrences: 60_000,
  checkScheduledAlerts: 30_000,
  checkActivityDigest: 30_000,
  // Only decides and starts: the backup itself runs outside the cycle.
  checkDatabaseBackup: 30_000,
  applyBandwidthSchedule: 15_000,
  checkRetention: 60_000,
  checkAnimeAutoMap: 15_000,
  sweepTasteProfiles: 120_000,
  warmCaches: 60_000,
};

/** One background job's latest outcome, for the admin status view. */
export interface PollingSourceHealth {
  source: string;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastError: string | null;
  /** Set while the job is running; a job far past its timeout is stuck. */
  runningSince: string | null;
}

export interface PollingHealth {
  running: boolean;
  intervalMs: number | null;
  cycleInProgress: boolean;
  lastCycle: { finishedAt: string; durationMs: number; failed: number } | null;
  sources: PollingSourceHealth[];
}

type SourceOutcome = { source: string; status: 'fulfilled' | 'rejected' | 'skipped'; error?: string };

/**
 * Fold one cycle's outcomes into the per-source record. A job skipped because
 * its previous run is still going is neither a success nor a failure, so a hung
 * job does not look healthy.
 */
export function nextSourceHealth(
  previous: ReadonlyMap<string, Omit<PollingSourceHealth, 'source' | 'runningSince'>>,
  outcomes: SourceOutcome[],
  at: string,
): Map<string, Omit<PollingSourceHealth, 'source' | 'runningSince'>> {
  const next = new Map(previous);
  for (const outcome of outcomes) {
    const entry = { ...(next.get(outcome.source) ?? { lastSuccessAt: null, lastFailureAt: null, lastError: null }) };
    if (outcome.status === 'fulfilled') entry.lastSuccessAt = at;
    if (outcome.status === 'rejected') {
      entry.lastFailureAt = at;
      // Shown to admins: redacted like log output.
      entry.lastError = String(redact(outcome.error ?? 'Unknown error')).slice(0, 300);
    }
    next.set(outcome.source, entry);
  }
  return next;
}

export class PollingService {
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private currentIntervalMs: number | null = null;
  private isPolling = false;
  private pollPending = false;
  // Handle on the running cycle so shutdown can drain it (bounded) instead of
  // killing DB/notification writes mid-flight.
  private currentPoll: Promise<void> | null = null;
  private activePollSources = new Set<string>();
  private sourceStartedAt = new Map<string, string>();
  private sourceHealth = new Map<string, Omit<PollingSourceHealth, 'source' | 'runningSince'>>();
  private lastCycle: PollingHealth['lastCycle'] = null;
  // Skips an Arr instance that keeps failing so it stops holding a shared slot.
  private instanceBackoff = arrInstanceBackoff;
  // Epoch ms of the last retention sweep. The poll loop runs every ~30s but
  // the sweep is throttled to once/day; 0 = run on first cycle.
  private lastRetentionPruneAt = 0;
  // Epoch ms the next update check is due (0 = on the first cycle).
  private nextUpdateCheckAt = 0;
  // Epoch ms the next Sonarr/Radarr/Lidarr/Prowlarr update check is due.
  private nextArrUpdateCheckAt = 0;
  // Tracks the bandwidth-schedule rule (and limits) we last pushed to each
  // qBittorrent (by instance id) so we only re-send on actual changes, and
  // what to put back. Process-restart loses this but for the saved alternative
  // limits (kept in Redis): the next cycle will re-apply once (idempotent).
  private appliedBandwidth = new Map<string, AppliedBandwidth>();
  private savedAltLoaded = false;
  // Nightly anime auto-map run. The whole run lives in this one in-memory
  // object so status can report real progress; a restart drops it on purpose —
  // the scheduled gate re-triggers (lastRunAt was never stamped) and the
  // rebuilt queue skips everything that already got a row. animeMapWake lets
  // Stop cut the loop's sleeps short. In dev, HMR can transiently double the
  // loop; the per-item row re-check bounds that to redundant idempotent work.
  private animeMapRun: AnimeAutoMapRun | null = null;
  private animeMapWake: (() => void) | null = null;

  start(intervalMs: number): void {
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
      throw new Error('Invalid polling interval');
    }

    if (this.intervalId) {
      if (this.currentIntervalMs !== intervalMs) {
        this.restart(intervalMs);
      }
      return;
    }
    initVapid();
    logger.info('Polling service starting', { intervalMs }, { scope: 'polling' });
    this.currentIntervalMs = intervalMs;
    this.intervalId = setInterval(() => this.startPoll(), intervalMs);
    this.startPoll();
  }

  /** While a cycle runs, poll() only queues the next one; the running one stays the one shutdown waits for. */
  private startPoll(): void {
    const running = this.isPolling;
    const poll = this.poll();
    if (!running) this.currentPoll = poll;
  }

  restart(intervalMs: number): void {
    this.stop();
    this.start(intervalMs);
  }

  stop(): void {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
      this.currentIntervalMs = null;
      logger.info('Polling service stopped', {}, { scope: 'polling' });
    }
  }

  private async runPollSource(source: string, fn: () => Promise<void>, report?: JobReport): Promise<void> {
    if (this.activePollSources.has(source)) {
      logger.warn('Polling source skipped: previous run still active', { source }, { scope: 'polling' });
      if (report) report.skipped = true;
      return;
    }
    this.activePollSources.add(source);
    this.sourceStartedAt.set(source, new Date().toISOString());
    const timeoutMs = source in POLL_SOURCE_TIMEOUT_MS
      ? POLL_SOURCE_TIMEOUT_MS[source]
      : 45_000;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const task = (report ? jobReports.run(report, fn) : fn()).finally(() => {
      this.activePollSources.delete(source);
      this.sourceStartedAt.delete(source);
      if (timer) clearTimeout(timer);
    });
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        logger.warn('Polling source timed out', { source, timeoutMs }, { scope: 'polling' });
        reject(new Error(`Polling source timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    });
    await Promise.race([task, timeout]);
  }

  private async poll(): Promise<void> {
    if (this.isPolling) {
      this.pollPending = true;
      logger.warn('Polling cycle skipped: previous cycle still running', {}, { scope: 'polling' });
      return;
    }
    this.isPolling = true;
    try {
      const startedAt = performance.now();
      const context = createPollingCycleContext(getOrCreateAppSettings, {
        instanceConcurrency: 2,
        backoff: this.instanceBackoff,
      });
      const reports = new Map<string, JobReport>();
      const sourceTask = (
        source: string,
        run: () => Promise<void>,
      ): { source: string; run: () => Promise<void> } => {
        const report: JobReport = { failure: null, skipped: false };
        reports.set(source, report);
        return {
          source,
          run: () => context.runSource(
            source,
            () => this.runPollSource(source, run, report),
          ),
        };
      };
      const pollTasks: Array<{ source: string; run: () => Promise<void> }> = [
        sourceTask('pollSonarr', () => this.pollSonarr(context)),
        sourceTask('pollRadarr', () => this.pollRadarr(context)),
        sourceTask('pollLidarr', () => this.pollLidarr(context)),
        sourceTask('pollQBittorrent', () => this.pollQBittorrent(context)),
        sourceTask('pollJellyfin', () => this.pollJellyfin()),
        sourceTask('pollSeerr', () => this.pollSeerr()),
        sourceTask('pollProwlarr', () => this.pollProwlarr()),
        sourceTask('pollManualDownloads', () => this.pollManualDownloads()),
        sourceTask('pollTwitch', () => pollTwitch()),
        sourceTask('pollYoutube', () => pollYoutube()),
        sourceTask('checkWatchedVideos', () => markVideosWatchedInJellyfin()),
        sourceTask('pollServiceReachability', () => this.pollServiceReachability(context)),
        sourceTask('checkDiskSpace', () => this.checkDiskSpace(context)),
        sourceTask('snapshotDiskUsage', async () => {
          if (await this.shouldSnapshotDiskUsage(context)) {
            await this.snapshotDiskUsage(context);
          } else {
            noteJobSkipped();
          }
        }),
      ];
      pollTasks.push(
        sourceTask('checkUpcoming', () => this.checkUpcoming(context)),
        sourceTask('refreshScheduledAlertOccurrences', () => refreshScheduledAlertOccurrences()),
        sourceTask('checkScheduledAlerts', () => checkScheduledAlerts()),
        sourceTask('checkActivityDigest', () => this.checkActivityDigest(context)),
        sourceTask('checkDatabaseBackup', () => this.checkDatabaseBackup(context)),
        sourceTask('checkUpdateAvailable', () => this.checkUpdateAvailable(context)),
        sourceTask('checkArrUpdates', () => this.checkArrUpdates(context)),
        sourceTask('applyBandwidthSchedule', () => this.applyBandwidthSchedule(context)),
        sourceTask('checkRetention', () => this.checkRetention(context)),
        sourceTask('checkAnimeAutoMap', () => this.checkAnimeAutoMap(context)),
        sourceTask('sweepTasteProfiles', () => this.sweepTasteProfiles()),
      );
      const pollSources = pollTasks.map((task) => task.source);
      // Still running from an earlier cycle: runPollSource skips these.
      const skipped = new Set(pollSources.filter((source) => this.activePollSources.has(source)));
      logger.debug('Polling cycle started', {
        cycleId: context.id,
        sources: pollSources,
      }, { scope: 'polling' });
      const results = await Promise.allSettled(pollTasks.map((task) => task.run()));

      // Warm AFTER the polls: pollSonarr/Radarr/Lidarr invalidate the library
      // cache when they observe an import, and a warm fetch racing them could
      // write a pre-import snapshot back over that invalidation for the TTL.
      const activeArrSources = ['pollSonarr', 'pollRadarr', 'pollLidarr']
        .filter((source) => this.activePollSources.has(source));
      const warmReport: JobReport = { failure: null, skipped: false };
      reports.set('warmCaches', warmReport);
      if (activeArrSources.length === 0) {
        await context.runSource(
          'warmCaches',
          () => this.runPollSource('warmCaches', () => this.warmCaches(context), warmReport),
        ).catch((e) => {
          warmReport.failure ??= errorMessage(e);
          logger.error('Cache warming failed', e, { scope: 'polling' });
        });
      } else {
        warmReport.skipped = true;
        logger.warn('Cache warming skipped: Arr polling still active', {
          sources: activeArrSources,
        }, { scope: 'polling' });
      }

      const rejected = results.flatMap((result, index) => {
        if (result.status !== 'rejected') return [];
        return [{ source: pollSources[index], reason: errorMessage(result.reason) }];
      });
      const durationMs = Math.round((performance.now() - startedAt) * 10) / 10;
      const finishedAt = new Date().toISOString();
      // A job counts as failed if it threw or logged a failure and carried on.
      const outcomes: SourceOutcome[] = results.map((result, index) => {
        const source = pollSources[index];
        const report = reports.get(source);
        if (skipped.has(source)) return { source, status: 'skipped' };
        if (result.status === 'rejected') return { source, status: 'rejected', error: errorMessage(result.reason) };
        if (report?.failure) return { source, status: 'rejected', error: report.failure };
        return { source, status: report?.skipped ? 'skipped' : 'fulfilled' };
      });
      outcomes.push(warmReport.failure
        ? { source: 'warmCaches', status: 'rejected', error: warmReport.failure }
        : { source: 'warmCaches', status: warmReport.skipped ? 'skipped' : 'fulfilled' });
      this.sourceHealth = nextSourceHealth(this.sourceHealth, outcomes, finishedAt);
      this.lastCycle = { finishedAt, durationMs, failed: outcomes.filter((outcome) => outcome.status === 'rejected').length };
      const cycleMetrics = context.getMetrics();
      logger.debug('Polling cycle completed', {
        cycleId: context.id,
        durationMs,
        settingsReadCount: cycleMetrics.settingsReadCount,
        maxInstanceConcurrency: cycleMetrics.maxInstanceConcurrency,
        instanceFailures: cycleMetrics.instanceFailures,
        sourceDurationsMs: cycleMetrics.sourceDurationsMs,
        sources: results.map((result, index) => ({
          source: pollSources[index],
          status: result.status,
          reason: result.status === 'rejected' ? errorMessage(result.reason) : undefined,
        })),
        failures: rejected,
      }, { scope: 'polling' });
      if (rejected.length > 0) {
        logger.error('Polling source failures', { failures: rejected }, { scope: 'polling' });
      }
    } catch (e) {
      logger.error('Polling cycle failed', e, { scope: 'polling' });
    } finally {
      this.isPolling = false;
      if (this.pollPending) {
        this.pollPending = false;
        // Only re-run while the service is still running — after stop() this
        // would start a fresh cycle mid-shutdown.
        if (this.intervalId) {
          this.currentPoll = this.poll();
        }
      }
    }
  }

  /** Await the in-flight polling cycle, if any. Never rejects — poll() logs its own failures. */
  async awaitInFlightPoll(): Promise<void> {
    if (this.currentPoll) {
      try {
        await this.currentPoll;
      } catch {
        /* logged inside poll() */
      }
    }
  }

  /** Whether polling runs and how each background job last went, for administrators. */
  getHealth(): PollingHealth {
    const names = new Set([...this.sourceHealth.keys(), ...this.sourceStartedAt.keys()]);
    return {
      running: this.intervalId !== null,
      intervalMs: this.currentIntervalMs,
      cycleInProgress: this.isPolling,
      lastCycle: this.lastCycle,
      sources: [...names].sort().map((source) => ({
        source,
        ...(this.sourceHealth.get(source) ?? { lastSuccessAt: null, lastFailureAt: null, lastError: null }),
        runningSince: this.sourceStartedAt.get(source) ?? null,
      })),
    };
  }

  /** Snapshot of the in-flight auto-map run for the status endpoint. */
  getAnimeAutoMapState(): {
    running: boolean;
    run: { processed: number; queueTotal: number; failed: number; currentTitle: string | null } | null;
  } {
    const run = this.animeMapRun;
    return {
      running: run !== null,
      run: run
        ? {
            processed: run.processed,
            queueTotal: run.queueTotal,
            failed: run.failed,
            currentTitle: run.currentTitle,
          }
        : null,
    };
  }

  /**
   * Signal the run loop to stop after the current item; the loop's exit path
   * stamps "done today". Returns false (and stamps nothing) when idle, so a
   * stray Stop can't suppress tonight's scheduled run.
   */
  requestAnimeAutoMapStop(): boolean {
    if (!this.animeMapRun) return false;
    this.animeMapRun.stop = true;
    this.animeMapWake?.();
    return true;
  }

  /** Stamp "ran today" so the scheduled gate stays closed until tomorrow. */
  private async stampAnimeAutoMapDone(): Promise<void> {
    try {
      await prisma.appSettings.update({
        where: { id: 'singleton' },
        data: { animeAutoMapLastRunAt: new Date() },
      });
    } catch (error) {
      noteJobFailure(error);
      logger.error('Anime auto-map could not stamp its run date', {
        error: errorMessage(error),
      }, { scope: 'polling' });
    }
  }

  /**
   * Sleep that requestAnimeAutoMapStop() can cut short. The run loop is
   * sequential, so at most one sleep is ever pending — one wake slot suffices.
   */
  private interruptibleSleep(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.animeMapWake = null;
        resolve();
      }, ms);
      this.animeMapWake = () => {
        clearTimeout(timer);
        this.animeMapWake = null;
        resolve();
      };
    });
  }

  /**
   * Start an anime auto-map run unless one is already active. Builds the queue
   * of Sonarr anime that have never been mapped (no AniListSeriesMapping row —
   * existing auto/manual mappings are never touched), then drains it on a
   * detached loop at one series per minute. Never throws.
   */
  async startAnimeAutoMapRun(
    reason: 'manual' | 'scheduled',
    cycleSettings?: AppSettingsSnapshot,
  ): Promise<{ started: boolean; queued?: number; reason?: string }> {
    // Claim synchronously before any await so a poll-tick scheduled start and
    // a manual Run-now in the same tick can't both spin up loops.
    if (this.animeMapRun) return { started: false, reason: 'already-running' };
    const run: AnimeAutoMapRun = {
      startedAt: Date.now(),
      stop: false,
      processed: 0,
      failed: 0,
      queueTotal: 0,
      currentTitle: null,
    };
    this.animeMapRun = run;

    let queue: Array<{ instanceId: string; series: SonarrSeries }>;
    try {
      const settings = cycleSettings ?? await getOrCreateAppSettings();
      // The toggle governs the nightly schedule only — a manual Run-now is
      // always allowed. (checkAnimeAutoMap already gates scheduled starts;
      // this is defense-in-depth.)
      if (!settings.animeAutoMapEnabled && reason === 'scheduled') {
        this.animeMapRun = null;
        return { started: false, reason: 'disabled' };
      }

      // Fan out per Sonarr instance: each series id is only "already mapped" within
      // its own instance, so scope the lookup by sonarrInstanceId and queue per instance.
      queue = [];
      for (const { connection, client } of await getSonarrClients()) {
        const anime = (await client.getSeries()).filter((s) => s.seriesType === 'anime');
        const rows = await prisma.aniListSeriesMapping.findMany({
          where: { sonarrInstanceId: connection.id, sonarrSeriesId: { in: anime.map((s) => s.id) } },
          select: { sonarrSeriesId: true },
        });
        const mappedIds = new Set(rows.map((row) => row.sonarrSeriesId));
        for (const s of anime) {
          if (!mappedIds.has(s.id)) queue.push({ instanceId: connection.id, series: s });
        }
      }
    } catch (error) {
      // Sonarr/DB unavailable — release the claim WITHOUT stamping, so being
      // down at the scheduled hour doesn't consume the day; a later poll retries.
      this.animeMapRun = null;
      noteJobFailure(error);
      logger.debug('Anime auto-map skipped: could not build its queue', {
        error: errorMessage(error),
      }, { scope: 'polling' });
      return { started: false, reason: 'sonarr-unavailable' };
    }

    if (queue.length === 0) {
      // Every anime already has a row — stamp "done today" so the scheduled
      // gate stays closed instead of rebuilding this queue every poll cycle.
      this.animeMapRun = null;
      await this.stampAnimeAutoMapDone();
      return { started: false, reason: 'nothing-to-map', queued: 0 };
    }

    run.queueTotal = queue.length;
    logger.info('Anime auto-map run started', { reason, queued: queue.length }, { scope: 'polling' });
    void this.runAnimeAutoMapLoop(queue);
    return { started: true, queued: queue.length };
  }

  /**
   * Detached drain: one never-mapped series per minute until the queue is done
   * or Stop is requested. ensureSeriesAniListMapping() persists AUTO_MATCH
   * (with season siblings auto-linked) or AUTO_UNMATCHED, so every handled
   * series permanently leaves the backlog. A rate-limit error sleeps the
   * window out and retries the same series (429s are global); any other error
   * skips that series so one bad item can't wedge the queue. The exit path
   * always stamps "done today" — including Stop ("done for tonight"; Run-now
   * can override) — and a run that crosses midnight stamps the day it
   * finishes, intentionally consuming that day's slot.
   */
  private async runAnimeAutoMapLoop(queue: Array<{ instanceId: string; series: SonarrSeries }>): Promise<void> {
    const run = this.animeMapRun;
    if (!run) return;
    try {
      for (let i = 0; i < queue.length; i++) {
        if (run.stop) break;
        const { instanceId, series } = queue[i];
        run.currentTitle = series.title;

        // A row may have appeared since the queue was built (manual map, page
        // visit, doubled dev loop) — never re-touch an existing mapping.
        const existing = await prisma.aniListSeriesMapping.findUnique({
          where: { sonarrInstanceId_sonarrSeriesId: { sonarrInstanceId: instanceId, sonarrSeriesId: series.id } },
          select: { id: true },
        });
        if (existing) {
          run.processed += 1;
          logger.debug('Anime auto-map skipped already-mapped series', {
            seriesId: series.id,
            title: series.title,
          }, { scope: 'polling' });
          continue;
        }

        let done = false;
        const attemptStartedMs = Date.now();
        while (!done && !run.stop) {
          try {
            await ensureSeriesAniListMapping(series, instanceId);
            run.processed += 1;
            done = true;
            logger.debug('Anime auto-map resolved one series', {
              seriesId: series.id,
              title: series.title,
              processed: run.processed,
              queueTotal: run.queueTotal,
            }, { scope: 'polling' });
          } catch (error) {
            if (error instanceof AniListRateLimitError) {
              // Global cooldown — wait it out, then retry this same series.
              logger.debug('Anime auto-map rate-limited; backing off', {
                seriesId: series.id,
                retryAfterSeconds: error.retryAfterSeconds,
              }, { scope: 'polling' });
              await this.interruptibleSleep(Math.max(error.retryAfterSeconds, 60) * 1000);
            } else {
              run.processed += 1;
              run.failed += 1;
              done = true;
              logger.warn('Anime auto-map item failed; skipping it', {
                seriesId: series.id,
                title: series.title,
                error: errorMessage(error),
              }, { scope: 'polling' });
            }
          }
        }
        // Pace distinct items to ~one per minute. The shared AniList limiter's
        // own waits are inside the elapsed time, so the two never stack.
        if (done && i < queue.length - 1) {
          await this.interruptibleSleep(Math.max(60_000 - (Date.now() - attemptStartedMs), 0));
        }
      }
    } catch (error) {
      logger.error('Anime auto-map run crashed', { error: errorMessage(error) }, { scope: 'polling' });
    } finally {
      logger.info('Anime auto-map run finished', {
        processed: run.processed,
        failed: run.failed,
        queueTotal: run.queueTotal,
        stopped: run.stop,
      }, { scope: 'polling' });
      await this.stampAnimeAutoMapDone();
      this.animeMapRun = null;
      this.animeMapWake = null;
    }
  }

  // Keep the hot library caches warm so a user opening the app hits Redis
  // instead of a live *arr fan-out. These are the exact loaders (scope + seed)
  // the /api/{sonarr,radarr,lidarr} library routes use, so a warm entry serves
  // them directly; when already warm each is one Redis GET. The activity queue
  // is deliberately NOT warmed: its 5s TTL expires long before the next 30s
  // cycle, so warming it would cost a full fan-out for a mostly-dead entry.
  // Keeps recently-active users' taste profiles warm so /recommendations is a
  // cache hit instead of a multi-service scan on first open. Self-throttled;
  // rebuilds run sequentially and are capped per sweep (the tail drains over
  // subsequent sweeps). Lazy rebuild on read remains the correctness backstop —
  // this is purely a latency optimization.
  private lastTasteProfileSweepAt = 0;
  private async sweepTasteProfiles(): Promise<void> {
    const now = Date.now();
    if (now - this.lastTasteProfileSweepAt < TASTE_PROFILE_SWEEP_INTERVAL_MS) { noteJobSkipped(); return; }
    this.lastTasteProfileSweepAt = now;

    const activeCutoff = new Date(now - TASTE_PROFILE_ACTIVE_WINDOW_MS);
    const staleBefore = new Date(now - PROFILE_MAX_AGE_MS);
    const users = await prisma.user.findMany({
      where: {
        status: 'active',
        sessions: { some: { lastSeenAt: { gte: activeCutoff }, revokedAt: null } },
      },
      select: {
        id: true,
        role: true,
        template: true,
        permissions: true,
        jellyfinUserId: true,
        tasteProfile: { select: { builtAt: true, version: true } },
      },
    });

    const due = users
      // Only users who can actually see recommendations — rebuilding a
      // profile nobody can read wastes Jellyfin/AniList calls every sweep.
      .filter((user) => can(user, 'recommendations.view'))
      .filter((user) =>
        !user.tasteProfile
        || user.tasteProfile.version !== PROFILE_VERSION
        || user.tasteProfile.builtAt < staleBefore
      )
      .slice(0, TASTE_PROFILE_MAX_REBUILDS_PER_SWEEP);

    for (const user of due) {
      try {
        await rebuildTasteProfile(user);
      } catch (error) {
        noteJobFailure(error);
        logger.warn('Taste profile rebuild failed', {
          userId: user.id,
          reason: errorMessage(error),
        }, { scope: 'polling' });
      }
    }
  }

  private async warmCaches(context: CycleContext): Promise<void> {
    const grouping = async () => (await context.getSettings()).notificationGroupingEnabled;
    // allSettled + per-scope logging: one failing scope must not abort or mask
    // the other warmups.
    const warms = [
      { scope: 'sonarr', run: () => warmLibrary('sonarr', getSonarrClients, (c) => c.getSeries(), this.instanceBackoff, (instances, result) => notifyLibraryChanges('sonarr', instances, result, grouping)) },
      { scope: 'radarr', run: () => warmLibrary('radarr', getRadarrClients, (c) => c.getMovies(), this.instanceBackoff, (instances, result) => notifyLibraryChanges('radarr', instances, result, grouping)) },
      { scope: 'lidarr', run: () => warmLibrary('lidarr', getLidarrClients, (c) => c.getArtists(), this.instanceBackoff) },
    ] as const;
    const results = await Promise.allSettled(warms.map((w) => w.run()));
    results.forEach((result, i) => {
      if (result.status === 'rejected') {
        noteJobFailure(result.reason);
        logger.warn('Cache warm failed', { scope: warms[i].scope, reason: errorMessage(result.reason) }, { scope: 'polling' });
      }
    });
  }

  // Daily anime auto-map scheduling gate. The run itself lives on a detached
  // loop (startAnimeAutoMapRun); this only decides "is it time tonight?" —
  // first poll at/after the configured local hour, once per local calendar
  // day. Catch-up style: a server that was off at the hour still runs on its
  // next poll that day. Toggling the setting off prevents the next scheduled
  // run but doesn't kill an in-flight one (Stop is the halt control).
  private async checkAnimeAutoMap(context: CycleContext): Promise<void> {
    if (this.animeMapRun) return;
    const settings = await context.getSettings();
    if (!settings.animeAutoMapEnabled) return;

    const timeZone = settings.timeZone;
    const now = new Date(context.startedAtMs);
    // Not due yet, or already run today: nothing to do this cycle.
    if (toZonedDate(now, timeZone).getHours() < settings.animeAutoMapHour) { noteJobSkipped(); return; }
    const lastRun = settings.animeAutoMapLastRunAt;
    if (lastRun && getLocalDateKey(lastRun, timeZone) === getLocalDateKey(now, timeZone)) { noteJobSkipped(); return; }

    // Awaited: building the queue is this job's work (and its failure); the
    // mapping loop it starts runs on detached.
    await this.startAnimeAutoMapRun('scheduled', settings).catch((error) => {
      noteJobFailure(error);
      logger.error('Anime auto-map scheduled start failed', {
        error: errorMessage(error),
      }, { scope: 'polling' });
    });
  }

  private pollServiceReachability(context: CycleContext) {
    return pollServiceReachabilityPoller(context);
  }

  private checkDiskSpace(context: CycleContext) {
    return checkDiskSpacePoller(context);
  }

  private async shouldSnapshotDiskUsage(context: CycleContext): Promise<boolean> {
    const settings = await context.getSettings();
    const capturedDate = localDateOnly(new Date(context.startedAtMs), settings.timeZone);
    const existing = await prisma.diskUsageSnapshot.findFirst({
      where: { capturedDate },
      select: { id: true },
    });
    return existing === null;
  }

  // Daily disk-usage history powering the storage widget's trend + days-until-full.
  // The poll cycle gates this before external disk API calls once today's snapshot exists.
  // Independent of checkDiskSpace (which early-returns when no thresholds are set).
  private async snapshotDiskUsage(context: CycleContext): Promise<void> {
    const now = new Date(context.startedAtMs);
    let disks;
    try {
      disks = await getAggregatedDiskSpace();
    } catch (error) {
      noteJobFailure(error);
      logger.debug('Disk-usage snapshot skipped: could not read disk space', {
        error: errorMessage(error),
      }, { scope: 'polling' });
      return;
    }
    if (disks.length === 0) return;

    const settings = await context.getSettings();
    const capturedDate = localDateOnly(now, settings.timeZone);

    const todays = await prisma.diskUsageSnapshot.findMany({
      where: { capturedDate },
      select: { diskId: true },
    });
    const capturedToday = new Set(todays.map((row) => row.diskId));

    const pending = disks.filter((disk) => !capturedToday.has(diskId(disk)));
    if (pending.length > 0) {
      await prisma.diskUsageSnapshot.createMany({
        data: pending.map((disk) => ({
          diskId: diskId(disk),
          label: disk.label || null,
          path: disk.path,
          totalSpace: BigInt(Math.round(disk.totalSpace)),
          freeSpace: BigInt(Math.round(disk.freeSpace)),
          capturedAt: now,
          capturedDate,
        })),
        skipDuplicates: true,
      });

      const cutoff = new Date(context.startedAtMs - DISK_SNAPSHOT_RETENTION_MS);
      await prisma.diskUsageSnapshot.deleteMany({ where: { capturedAt: { lt: cutoff } } });
    }
  }

  private pollSonarr(context: CycleContext) {
    return pollSonarrPoller(context);
  }

  private pollRadarr(context: CycleContext) {
    return pollRadarrPoller(context);
  }

  private pollLidarr(context: CycleContext) {
    return pollLidarrPoller(context);
  }

  private pollQBittorrent(context: CycleContext) {
    return pollQBittorrentPoller(context);
  }

  private pollJellyfin() {
    return pollJellyfinPoller();
  }

  /** Manual downloads after their grab: Arr's queue, history and files decide (see manual-downloads/status). */
  private async pollManualDownloads() {
    await reconcileManualDownloads();
  }

  private pollSeerr() {
    return pollSeerrPoller();
  }

  private pollProwlarr() {
    return pollProwlarrPoller();
  }

  private checkUpcoming(context: CycleContext) {
    return checkUpcomingPoller(context);
  }

  // Every six hours; an hour after a check that could not reach GitHub. Off
  // (Settings → Status) means no release check at all.
  private async checkUpdateAvailable(context: CycleContext): Promise<void> {
    const now = context.startedAtMs;
    if (now < this.nextUpdateCheckAt || !(await context.getSettings()).updateCheckEnabled) { noteJobSkipped(); return; }
    // Set first, so a slow or failing check is not retried every cycle.
    this.nextUpdateCheckAt = now + UPDATE_CHECK_RETRY_MS;
    if (await checkUpdateAvailable()) this.nextUpdateCheckAt = now + UPDATE_CHECK_INTERVAL_MS;
  }

  // The apps' own update lists, once a day (hourly while nobody takes the push, or after a failure).
  private async checkArrUpdates(context: CycleContext): Promise<void> {
    const now = context.startedAtMs;
    if (now < this.nextArrUpdateCheckAt) { noteJobSkipped(); return; }
    // Set first, so a slow or failing check is not retried every cycle.
    this.nextArrUpdateCheckAt = now + ARR_UPDATE_RETRY_MS;
    if (await checkArrUpdates()) this.nextArrUpdateCheckAt = now + ARR_UPDATE_CHECK_INTERVAL_MS;
  }

  // Run bounded database and image-cache retention once/day. Database errors
  // leave the throttle untouched so a later poll retries; image cleanup fails
  // independently so Redis/filesystem trouble cannot block database pruning.
  private async checkRetention(context: CycleContext): Promise<void> {
    const now = context.startedAtMs;
    if (now - this.lastRetentionPruneAt < 86_400_000) { noteJobSkipped(); return; }

    const settings = await context.getSettings();
    const result = await runRetentionSweep({
      notificationRetentionDays: settings.notificationHistoryRetentionDays,
      nowMs: now,
    });

    // Advance the throttle only after a successful sweep, so a transient DB
    // error retries on the next cycle instead of being skipped for a full day.
    this.lastRetentionPruneAt = now;

    if (result.imageCache.status === 'failed') {
      noteJobFailure(result.imageCache.message);
      logger.warn('Image-cache retention failed', {
        message: result.imageCache.message,
      }, { scope: 'polling' });
    }

    const databaseDeleted = Object.values(result.counts).reduce((sum, count) => sum + count, 0);
    const imageDeleted = result.imageCache.status === 'completed'
      ? result.imageCache.deletedFiles
      : 0;
    if (databaseDeleted > 0 || imageDeleted > 0) {
      logger.info('Pruned expired runtime data', {
        ...result.counts,
        notificationRetentionDays: result.notificationRetentionDays,
        imageFiles: imageDeleted,
        imageBytes: result.imageCache.status === 'completed'
          ? result.imageCache.deletedBytes
          : 0,
        imageGenerations: result.imageCache.status === 'completed'
          ? result.imageCache.deletedGenerations
          : 0,
      }, { scope: 'polling' });
    }
  }

  private checkActivityDigest(context: CycleContext) {
    return checkActivityDigestPoller(context);
  }

  private checkDatabaseBackup(context: CycleContext) {
    return checkDatabaseBackupPoller(context);
  }

  // Put back what the schedule changed, if — and only if — it changed
  // something: the regular limits go back to unlimited (0), and alternative
  // limits a rule replaced go back to the user's own. This lifts the throttle
  // when a rule's window ends or when the user deletes all rules. When we never
  // applied one, it's a no-op, preserving the strict-additive promise of leaving
  // the user's manual limits alone. Tracking is held until the restore succeeds
  // so a transient qBit outage retries next poll rather than silently dropping
  // the release. Per qBittorrent: each is restored on its own, and one that is
  // no longer connected is let go.
  private async releaseAppliedBandwidth(context: string): Promise<void> {
    if (this.appliedBandwidth.size === 0) return;

    let instances;
    try {
      instances = await getQBittorrentClients();
    } catch (error) {
      noteJobFailure(error);
      logger.debug('Bandwidth schedule: release deferred, qBittorrent unavailable; will retry', { context, error }, { scope: 'polling' });
      return;
    }
    const clients = new Map(instances.map(({ connection, client }) => [connection.id, client]));

    for (const [instanceId, previous] of [...this.appliedBandwidth]) {
      const client = clients.get(instanceId);
      if (!client) {
        await this.forgetAppliedBandwidth(instanceId);
        continue;
      }
      try {
        // Only what the rule wrote: the user's alternative limits stay theirs.
        await client.setSpeedLimits({
          ...(previous.wroteGlobal ? { dl_limit: 0, up_limit: 0 } : {}),
          ...previous.savedAlt,
        });
        logger.info('Bandwidth schedule: restored', {
          context,
          instanceId,
          previousRuleId: previous.ruleId,
          restoredAlternative: previous.savedAlt !== null,
        }, { scope: 'polling' });
        await this.forgetAppliedBandwidth(instanceId);
      } catch (error) {
        noteJobFailure(error);
        logger.warn('Failed to restore bandwidth', {
          context,
          instanceId,
          previousRuleId: previous.ruleId,
          error,
        }, { scope: 'polling' });
      }
    }
  }

  private async forgetAppliedBandwidth(instanceId: string): Promise<void> {
    const previous = this.appliedBandwidth.get(instanceId);
    this.appliedBandwidth.delete(instanceId);
    if (!previous) return;
    try {
      await forgetAltLimits(instanceId);
    } catch (error) {
      // The limits are back already. A stale copy would only be written back
      // over the same values after a restart, unless the user changed them since.
      logger.warn('Bandwidth schedule: could not drop the saved limits', { instanceId, error }, { scope: 'polling' });
    }
  }

  // After a restart, what a rule still holds is known only from the copy kept
  // in Redis. Until it has been read, nothing is written or
  // released: a rule would otherwise save its own values as the user's.
  private async loadSavedAltBandwidth(): Promise<boolean> {
    if (this.savedAltLoaded) return true;
    let saved;
    try {
      saved = await loadSavedAltLimits();
    } catch (error) {
      noteJobFailure(error);
      logger.warn('Bandwidth schedule: deferred, could not read the saved limits', { error }, { scope: 'polling' });
      return false;
    }
    for (const [instanceId, { savedAlt, wroteGlobal }] of saved) {
      if (this.appliedBandwidth.has(instanceId)) continue;
      // No rule: the next cycle writes the active rule again, or restores.
      this.appliedBandwidth.set(instanceId, {
        ruleId: null, downloadKbps: 0, uploadKbps: 0, limits: savedAlt ? 'alt' : 'global', wroteGlobal, savedAlt,
      });
    }
    this.savedAltLoaded = true;
    return true;
  }

  private async applyBandwidthSchedule(context: CycleContext): Promise<void> {
    if (!(await this.loadSavedAltBandwidth())) return;
    const settings = await context.getSettings();
    const schedule = parseBandwidthSchedule(settings.qbtBandwidthSchedule);
    if (schedule.rules.length === 0) {
      // No rules (or all deleted). Release any throttle we applied so the limit
      // lifts; if we never applied one, this leaves the user's settings alone.
      await this.releaseAppliedBandwidth('schedule-empty');
      return;
    }

    const active = pickActiveRule(
      schedule.rules,
      new Date(context.startedAtMs),
      settings.timeZone,
    );

    // No active rule — the window has ended. Release the throttle we applied.
    if (!active) {
      await this.releaseAppliedBandwidth('rule-ended');
      return;
    }

    let instances;
    try {
      instances = await getQBittorrentClients();
    } catch (error) {
      noteJobFailure(error);
      logger.debug('Skipping bandwidth schedule because qBittorrent is unavailable', { error }, { scope: 'polling' });
      return;
    }
    // The schedule is for the whole link, so it applies to every qBittorrent.
    const live = new Set(instances.map(({ connection }) => connection.id));
    for (const instanceId of [...this.appliedBandwidth.keys()]) if (!live.has(instanceId)) await this.forgetAppliedBandwidth(instanceId);

    // qBittorrent's limits are bytes/sec; UI/DB use KB/s.
    const downloadBytes = active.downloadLimitKbps * 1024;
    const uploadBytes = active.uploadLimitKbps * 1024;

    for (const { connection, client } of instances) {
      const instanceId = connection.id;
      const applied = this.appliedBandwidth.get(instanceId);
      try {
        // A "global limits" rule never reads the mode: it sets the regular
        // limits, which wait while alternative speed mode is on.
        const limits = active.target === 'active' && (await client.getSpeedLimitsMode()) === 1 ? 'alt' : 'global';
        const unchanged = applied?.ruleId === active.id &&
          applied.limits === limits &&
          applied.downloadKbps === active.downloadLimitKbps &&
          applied.uploadKbps === active.uploadLimitKbps;
        if (unchanged && limits === 'global') continue;

        if (limits === 'alt') {
          // The user's own alternative limits, saved (in Redis, before they are
          // replaced) so they can be put back when the rule ends. Read every
          // cycle while held: values other than the rule's mean the user set
          // new ones (here or in qBittorrent), which are theirs from now on.
          // Never after a restart (ruleId null): those are a rule's values.
          const wroteGlobal = applied?.wroteGlobal ?? false;
          let savedAlt = applied?.savedAlt ?? null;
          const current = await client.getSpeedLimits();
          const changedByUser = applied?.limits === 'alt' && applied.ruleId !== null && (
            current.alt_dl_limit !== applied.downloadKbps * 1024 || current.alt_up_limit !== applied.uploadKbps * 1024
          );
          if (unchanged && !changedByUser) continue;
          if (!savedAlt || changedByUser) {
            // Per limit: one still at the rule's value is not one the user
            // changed, so its saved value stays (else the rule's value would be
            // put back as theirs when the rule ends).
            const theirs = (field: 'alt_dl_limit' | 'alt_up_limit', ruleBytes: number) =>
              savedAlt && changedByUser && current[field] === ruleBytes ? savedAlt[field] : current[field];
            savedAlt = {
              alt_dl_limit: theirs('alt_dl_limit', (applied?.downloadKbps ?? 0) * 1024),
              alt_up_limit: theirs('alt_up_limit', (applied?.uploadKbps ?? 0) * 1024),
            };
            await saveAltLimits(instanceId, { savedAlt, wroteGlobal });
            // Held before the write: if qBittorrent takes it but the answer is
            // lost, the next cycle must not save the rule's values as the user's.
            this.appliedBandwidth.set(instanceId, {
              ruleId: null, downloadKbps: 0, uploadKbps: 0, limits, wroteGlobal, savedAlt,
            });
          }
          await client.setSpeedLimits({ alt_dl_limit: downloadBytes, alt_up_limit: uploadBytes });
          this.appliedBandwidth.set(instanceId, {
            ruleId: active.id,
            downloadKbps: active.downloadLimitKbps,
            uploadKbps: active.uploadLimitKbps,
            limits,
            wroteGlobal,
            savedAlt,
          });
        } else {
          // The regular limits, through preferences: transfer/setDownloadLimit
          // would write the alternative ones while alternative speed mode is on.
          // Alternative limits an earlier rule (or the other mode) held go back
          // in the same write: this rule doesn't set them.
          await client.setSpeedLimits({ dl_limit: downloadBytes, up_limit: uploadBytes, ...applied?.savedAlt });
          this.appliedBandwidth.set(instanceId, {
            ruleId: active.id,
            downloadKbps: active.downloadLimitKbps,
            uploadKbps: active.uploadLimitKbps,
            limits,
            wroteGlobal: true,
            savedAlt: null,
          });
          // So a restart after the rule has ended still lifts them.
          await saveAltLimits(instanceId, { savedAlt: null, wroteGlobal: true }).catch((error: unknown) => {
            logger.warn('Bandwidth schedule: could not save what the rule changed', { instanceId, error }, { scope: 'polling' });
          });
        }
        logger.info('Bandwidth schedule applied', {
          instanceId,
          ruleId: active.id,
          ruleName: active.name,
          limits,
          downloadKbps: active.downloadLimitKbps,
          uploadKbps: active.uploadLimitKbps,
        }, { scope: 'polling' });
      } catch (error) {
        noteJobFailure(error);
        logger.warn('Failed to apply bandwidth schedule', { instanceId, ruleId: active.id, error }, { scope: 'polling' });
      }
    }
  }
}

// Stash the singleton on globalThis (same pattern as the cleanup scheduler):
// instrumentation (which runs the poll loop and the anime auto-map run) and
// API route handlers (which trigger/inspect/stop that run) are compiled into
// separate bundles in dev, so a bare module-level instance would give routes
// a blind duplicate that never sees the live run.
const globalForPolling = globalThis as unknown as { __helprrPollingService?: PollingService };
export const pollingService = globalForPolling.__helprrPollingService ?? new PollingService();
globalForPolling.__helprrPollingService = pollingService;
