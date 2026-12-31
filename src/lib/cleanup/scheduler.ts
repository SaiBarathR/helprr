import { logger } from '@/lib/logger';
import { systemAuditActor } from '@/lib/file-audit';
import { runOutsideRequestContext } from '@/lib/request-context';
import { runQueueCleanerCycle, loadQueueCleanerConfig } from './queue-cleaner';
import { runDownloadCleanerCycle, loadDownloadCleanerConfig } from './download-cleaner';
import type {
  AutoRunMode,
  DownloadEvaluationResult,
  QueueEvaluationResult,
} from './types';

const LOG = 'cleanup-scheduler';
// Scheduled cycles act for no user; their history and audit rows name this.
const SCHEDULER_ACTOR = systemAuditActor('cleanup-scheduler');

// Watchdog on a single cleanup cycle. Every upstream HTTP call carries its own
// 30s axios timeout, so a cycle always settles eventually; the watchdog only
// flags one that runs long. It must NOT abandon the cycle early — `inFlight`
// has to stay set until the cycle actually settles, or the next tick starts a
// second concurrent cycle that double-strikes/double-deletes the same torrents
// when the slow one finally returns.
const CYCLE_TIMEOUT_MS = 5 * 60_000;

async function runWithWatchdog<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const timer = setTimeout(() => {
    logger.error(`${label} cycle exceeded ${CYCLE_TIMEOUT_MS}ms watchdog — next cycle is blocked until it settles`, {}, { scope: LOG });
  }, CYCLE_TIMEOUT_MS);
  try {
    return await fn();
  } finally {
    clearTimeout(timer);
  }
}

// Summary of the most recent completed auto cycle. In-memory only — powers
// the dashboard's "last cycle" line so silent fail-safe aborts are visible.
export interface LastCycleSummary {
  finishedAt: number;
  decisions: number;
  succeeded: number;
  failed: number;
  warnings: string[];
  // True when the cycle threw instead of returning a result.
  errored: boolean;
}

interface JobState {
  timer: NodeJS.Timeout | null;
  intervalMinutes: number;
  inFlight: Promise<unknown> | null;
  // The slot is held by a preview, which removes nothing.
  inFlightIsPreview?: boolean;
  autoRunMode: AutoRunMode;
  // Epoch ms of the last tick (or restart). Drives the dashboard countdown.
  // In-memory only; resets across server restarts.
  lastRunAt: number | null;
  lastCycle: LastCycleSummary | null;
}

interface SchedulerState {
  queue: JobState;
  download: JobState;
}

// Survive Next.js dev hot-reload: stash state on globalThis so
// re-importing this module doesn't stack additional timers.
const GLOBAL_KEY = '__helprrCleanupScheduler';
const globalAny = globalThis as unknown as Record<string, unknown>;
function getState(): SchedulerState {
  let s = globalAny[GLOBAL_KEY] as SchedulerState | undefined;
  if (!s) {
    s = {
      queue: { timer: null, intervalMinutes: 0, inFlight: null, autoRunMode: 'disabled', lastRunAt: null, lastCycle: null },
      download: { timer: null, intervalMinutes: 0, inFlight: null, autoRunMode: 'disabled', lastRunAt: null, lastCycle: null },
    };
    globalAny[GLOBAL_KEY] = s;
  }
  return s;
}

// The API validators cap intervals at 7 days; clamp defensively for legacy
// rows so the stored interval, the dashboard countdown (nextRunAt), and the
// actual timer delay all agree — and stay far below the signed 32-bit
// setInterval limit (~24.8 days), where Node clamps the delay to ~1ms and an
// "every N months" config would become a continuous deletion loop.
const MAX_INTERVAL_MINUTES = 10_080;

function clampIntervalMinutes(intervalMinutes: number): number {
  return Math.min(Math.max(1, intervalMinutes), MAX_INTERVAL_MINUTES);
}

function clear(job: JobState) {
  if (job.timer) {
    clearInterval(job.timer);
    job.timer = null;
  }
}

function recordLastCycle(job: JobState, result: QueueEvaluationResult | DownloadEvaluationResult | null): void {
  job.lastCycle = result
    ? {
        finishedAt: Date.now(),
        decisions: result.decisions.length,
        succeeded: result.succeeded,
        failed: result.failed,
        warnings: result.warnings,
        errored: false,
      }
    : { finishedAt: Date.now(), decisions: 0, succeeded: 0, failed: 0, warnings: [], errored: true };
}

async function safeRunQueue(): Promise<QueueEvaluationResult | null> {
  const job = getState().queue;
  // dryRun mode runs the cycle without actually deleting; the cycle itself
  // writes dryRunPreview history rows so users can see what would happen.
  const dryRun = job.autoRunMode === 'dryRun';
  try {
    const result = await runWithWatchdog('Queue cleaner', () => runQueueCleanerCycle({ dryRun, triggeredBy: 'auto', actor: SCHEDULER_ACTOR }));
    recordLastCycle(job, result);
    return result;
  } catch (err) {
    logger.error('Queue cleaner cycle threw', { err: String(err) }, { scope: LOG });
    recordLastCycle(job, null);
    return null;
  }
}

async function safeRunDownload(): Promise<DownloadEvaluationResult | null> {
  const job = getState().download;
  const dryRun = job.autoRunMode === 'dryRun';
  try {
    const result = await runWithWatchdog('Download cleaner', () => runDownloadCleanerCycle({ dryRun, triggeredBy: 'auto', actor: SCHEDULER_ACTOR }));
    recordLastCycle(job, result);
    return result;
  } catch (err) {
    logger.error('Download cleaner cycle threw', { err: String(err) }, { scope: LOG });
    recordLastCycle(job, null);
    return null;
  }
}

export async function awaitInFlightQueue(): Promise<void> {
  const s = getState();
  if (s.queue.inFlight) {
    try {
      await s.queue.inFlight;
    } catch {
      /* swallowed */
    }
  }
}

export async function awaitInFlightDownload(): Promise<void> {
  const s = getState();
  if (s.download.inFlight) {
    try {
      await s.download.inFlight;
    } catch {
      /* swallowed */
    }
  }
}

export interface ExclusiveOptions {
  /** Only looks at what a run would do: a scheduled run waits for it instead of being skipped. */
  preview?: boolean;
}

async function settled(run: Promise<unknown>): Promise<void> {
  try {
    await run;
  } catch {
    /* the slot is still released in the owner's finally */
  }
}

async function runExclusive<T>(kind: 'queue' | 'download', fn: () => Promise<T>, preview = false): Promise<T> {
  const job = getState()[kind];
  // Wait/recheck in a loop: two manual callers can arrive while a scheduled
  // cycle is settling. Only the first caller to observe the empty slot claims
  // it; later callers then wait on that new promise.
  while (job.inFlight) await settled(job.inFlight);

  const promise = fn();
  job.inFlight = promise;
  job.inFlightIsPreview = preview;
  try {
    return await promise;
  } finally {
    if (job.inFlight === promise) job.inFlight = null;
  }
}

/** Register manual preview/execution in the same slot used by the scheduler. */
export function runQueueCleanerExclusive<T>(fn: () => Promise<T>, { preview }: ExclusiveOptions = {}): Promise<T> {
  return runExclusive('queue', fn, preview);
}

/** Register manual preview/execution in the same slot used by the scheduler. */
export function runDownloadCleanerExclusive<T>(fn: () => Promise<T>, { preview }: ExclusiveOptions = {}): Promise<T> {
  return runExclusive('download', fn, preview);
}

async function tick(kind: 'queue' | 'download', run: () => Promise<unknown>): Promise<void> {
  const job = getState()[kind];
  if (job.autoRunMode === 'disabled') return; // safety: should not be scheduled, but double-check
  // Also for a run that waits or is skipped: the timer's next tick is one interval from now.
  job.lastRunAt = Date.now();
  const { timer } = job;
  while (job.inFlight && job.inFlightIsPreview) await settled(job.inFlight);
  if (job.inFlight) return; // skip overlapping
  if (job.timer !== timer) return; // stopped or rescheduled while waiting
  await runExclusive(kind, run);
}

function tickQueue(): void {
  void tick('queue', safeRunQueue);
}

function tickDownload(): void {
  void tick('download', safeRunDownload);
}

export async function restartQueueCleaner(): Promise<void> {
  const s = getState();
  const cfg = await loadQueueCleanerConfig();
  clear(s.queue);
  const intervalMinutes = clampIntervalMinutes(cfg.intervalMinutes);
  s.queue.intervalMinutes = intervalMinutes;
  s.queue.autoRunMode = cfg.autoRunMode;
  s.queue.lastRunAt = null;
  if (!cfg.enabled || cfg.autoRunMode === 'disabled') {
    logger.info('Queue cleaner auto-run disabled; timer cleared', {
      enabled: cfg.enabled,
      autoRunMode: cfg.autoRunMode,
    }, { scope: LOG });
    return;
  }
  // Anchor the countdown at the moment the timer is installed so the dashboard
  // can show "next run in N min" honestly until the first tick fires.
  s.queue.lastRunAt = Date.now();
  // A settings save restarts the timer from inside its API request; scheduled
  // cycles must not inherit that request's id.
  s.queue.timer = runOutsideRequestContext(() => setInterval(tickQueue, intervalMinutes * 60_000));
  logger.info('Queue cleaner timer started', {
    intervalMinutes,
    autoRunMode: cfg.autoRunMode,
  }, { scope: LOG });
}

export async function restartDownloadCleaner(): Promise<void> {
  const s = getState();
  const cfg = await loadDownloadCleanerConfig();
  clear(s.download);
  const intervalMinutes = clampIntervalMinutes(cfg.intervalMinutes);
  s.download.intervalMinutes = intervalMinutes;
  s.download.autoRunMode = cfg.autoRunMode;
  s.download.lastRunAt = null;
  if (!cfg.enabled || cfg.autoRunMode === 'disabled') {
    logger.info('Download cleaner auto-run disabled; timer cleared', {
      enabled: cfg.enabled,
      autoRunMode: cfg.autoRunMode,
    }, { scope: LOG });
    return;
  }
  s.download.lastRunAt = Date.now();
  s.download.timer = runOutsideRequestContext(() => setInterval(tickDownload, intervalMinutes * 60_000));
  logger.info('Download cleaner timer started', {
    intervalMinutes,
    autoRunMode: cfg.autoRunMode,
  }, { scope: LOG });
}

export async function startCleanupJobs(): Promise<void> {
  await Promise.all([startOrRetry('Queue', restartQueueCleaner), startOrRetry('Download', restartDownloadCleaner)]);
}

const START_RETRY_MS = 60_000;

/** A cleaner whose settings could not be read is tried again: nothing else would start it before a restart. */
async function startOrRetry(name: string, restart: () => Promise<void>): Promise<void> {
  try {
    await restart();
  } catch (error) {
    logger.warn(`${name} cleaner could not start, trying again in a minute`, { error }, { scope: LOG });
    setTimeout(() => void startOrRetry(name, restart), START_RETRY_MS).unref();
  }
}

/** Clear both timers so no new cycles start (shutdown). In-flight cycles keep
 *  running — drain them with awaitInFlightQueue/awaitInFlightDownload. */
export function stopCleanupJobs(): void {
  const s = getState();
  clear(s.queue);
  clear(s.download);
}

export interface CleanerSchedulerStatus {
  autoRunMode: AutoRunMode;
  intervalMinutes: number;
  lastRunAt: number | null;
  nextRunAt: number | null;
  running: boolean;
  lastCycle: LastCycleSummary | null;
}

export interface SchedulerStatusSnapshot {
  queue: CleanerSchedulerStatus;
  download: CleanerSchedulerStatus;
}

function snapshotJob(j: JobState): CleanerSchedulerStatus {
  const nextRunAt =
    j.timer && j.lastRunAt != null && j.intervalMinutes > 0
      ? j.lastRunAt + j.intervalMinutes * 60_000
      : null;
  return {
    autoRunMode: j.autoRunMode,
    intervalMinutes: j.intervalMinutes,
    lastRunAt: j.lastRunAt,
    nextRunAt,
    running: j.inFlight != null,
    lastCycle: j.lastCycle,
  };
}

export function getSchedulerStatus(): SchedulerStatusSnapshot {
  const s = getState();
  return {
    queue: snapshotJob(s.queue),
    download: snapshotJob(s.download),
  };
}
